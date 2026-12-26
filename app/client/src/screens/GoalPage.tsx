import { BackButton, NoRateNotice, PageHeader } from "../design";
import { useMemo, useState } from "react";
import { useData, useMonth, useAct } from "../data";
import { useNav } from "../nav";
import { Button, Section, Sheet, TextButton, AmountField, parseAmountInput, useElementWidth } from "../ui";
import { AccountPicker } from "../pickers";
import { accountFree, formatMoney, formatMoneyCcy, toCents } from "../money";
import { accountBalancesMain, goalCurrencyOf, goalEntriesMain, goalLinks, unpricedGoalEntries } from "../adapter";
import { spendingAccount } from "../forecast";
import { patchAddGoalMoney, patchGoalEntryMoved, patchUseGoalMoney } from "../optimistic";
import { addMonths, monthLabel, monthYearOf, shortDate, whenText } from "../say";
import { ChartFrame, type Readout } from "../chart-readout";
import { api } from "../api";
import { goalView, GoalForm } from "./Goals";

export function GoalPage({ id }: { id: string }) {
  const data = useData();
  const { today } = useMonth();
  const nav = useNav();
  const act = useAct();
  const [addOpen, setAddOpen] = useState(false);
  const [useOpen, setUseOpen] = useState(false);
  const [backOpen, setBackOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [amountText, setAmountText] = useState("");
  const [accountId, setAccountId] = useState("");
  const [error, setError] = useState("");
  const [useTxnId, setUseTxnId] = useState("");
  const [useQuery, setUseQuery] = useState("");
  const [sourceTxnId, setSourceTxnId] = useState("");
  const [entryDate, setEntryDate] = useState("");
  const [showAllHistory, setShowAllHistory] = useState(false);

  const g = data.goals.find((x) => x.goalId === id);
  const view = useMemo(() => (g ? goalView(data, g, today) : null), [data, g, today]);
  const history = useMemo(
    () => data.goalEntries.filter((e) => e.goalId === id).sort((a, b) => b.date.localeCompare(a.date)),
    [data, id],
  );
  // The balance over time (C70): the running total of this goal's
  // entries at each month end, over the last 12 months (or since the
  // first entry, if that is shorter ago than a year).
  const balancePoints = useMemo(() => {
    const mine = goalEntriesMain(data).filter((e) => e.goalId === id && e.date);
    if (mine.length === 0) return [];
    const firstMonth = mine.reduce((min, e) => (e.date.slice(0, 7) < min ? e.date.slice(0, 7) : min), mine[0]!.date.slice(0, 7));
    const start = firstMonth > addMonths(today.slice(0, 7), -11) ? firstMonth : addMonths(today.slice(0, 7), -11);
    const points: { month: string; cents: number }[] = [];
    for (let m = start; m <= today.slice(0, 7); m = addMonths(m, 1)) {
      const cents = mine
        .filter((e) => e.date.slice(0, 7) <= m)
        .reduce((s, e) => s + e.amount, 0);
      points.push({ month: m, cents });
    }
    return points;
  }, [data, id, today]);
  const links = useMemo(() => goalLinks(data), [data]);
  const entries = useMemo(() => goalEntriesMain(data), [data]);
  const balances = useMemo(() => accountBalancesMain(data, today.slice(0, 7)), [data, today]);
  const linkedAccounts = data.accounts.filter((a) => links.some((l) => l.goalId === id && l.accountId === a.accountId));
  const chosenAccount = accountId || linkedAccounts[0]?.accountId || data.accounts.find((a) => a.active)?.accountId || "";
  const free = chosenAccount ? accountFree(chosenAccount, balances.get(chosenAccount) ?? 0, entries, links) : 0;
  // Set aside for a goal that IS this whole account works differently
  // (Part 4.3): the entry adds on top of the balance until the transfer
  // arrives, so the account's "free" money is not the limit — the money
  // leaves the spending account, not this one.
  const wholeForGoal = links.some((l) => l.goalId === id && l.accountId === chosenAccount && l.mode === "whole");
  const spentFromGoal = useMemo(
    () => data.transactions.filter((t) => t.paidFromGoalId === id && !t.deletedAt).sort((a, b) => b.date.localeCompare(a.date)),
    [data, id],
  );
  // Q11: the picker is searchable — with a query it looks through every
  // unfiled purchase, not just the last ten.
  const recentUnfiled = useMemo(() => {
    const all = data.transactions
      .filter((t) => !t.deletedAt && !t.paidFromGoalId && !t.splitParentId && t.amount > 0)
      .sort((a, b) => b.date.localeCompare(a.date));
    const needle = useQuery.trim().toLowerCase();
    if (!needle) return all.slice(0, 10);
    return all
      .filter((t) => (t.merchant || "").toLowerCase().includes(needle) || (t.note || "").toLowerCase().includes(needle) || (t.category || "").toLowerCase().includes(needle))
      .slice(0, 50);
  }, [data, useQuery]);
  // Money that already moved into the chosen account can count toward the
  // goal (Part 5.2): transfers in that no goal fully counts yet.
  const countableTransfers = useMemo(() => {
    const usedBy = new Map<string, number>();
    for (const e of data.goalEntries) {
      if (e.txnId) usedBy.set(e.txnId, (usedBy.get(e.txnId) ?? 0) + Math.round(e.amount * 100));
    }
    return data.transactions
      .filter((t) => !t.deletedAt && t.accountId === chosenAccount && t.amount < 0)
      .map((t) => ({ t, remaining: Math.round(Math.abs(t.amount) * 100) - (usedBy.get(t.txnId) ?? 0) }))
      .filter((x) => x.remaining > 0)
      .sort((a, b) => b.t.date.localeCompare(a.t.date))
      .slice(0, 6);
  }, [data, chosenAccount]);

  if (!g || !view) {
    return (
      <>
        <BackButton onClick={nav.back} />
        <p className="mt-6">That goal isn't here.</p>
      </>
    );
  }

  const cents = parseAmountInput(amountText);
  const doAdd = async () => {
    if (cents === null || cents <= 0) { setError("Enter an amount."); return; }
    if (!sourceTxnId && !wholeForGoal && cents > free) {
      setError(`That account only has ${formatMoney(free)} that isn't promised to a goal. Add that much, or pick another account.`);
      return;
    }
    const isSetAside = sourceTxnId === "";
    const fromName = spendingAccount(data)?.name ?? "your spending account";
    const toName = data.accounts.find((a) => a.accountId === chosenAccount)?.name ?? "that account";
    const r = await act(() => api.addGoalMoney({
      goalId: id, accountId: chosenAccount, cents, sourceTxnId,
      date: entryDate, state: isSetAside ? "set_aside" : "moved",
    }), {
      undoToast: isSetAside
        ? `Set aside ${formatMoney(cents)} for ${g.name}. To do in your bank app: move ${formatMoney(cents)} from ${fromName} to ${toName}.`
        : `Added ${formatMoney(cents)} to ${g.name}.`,
      optimistic: (d) => patchAddGoalMoney(d, {
        goalId: id, accountId: chosenAccount, cents, sourceTxnId,
        date: entryDate || d.today, state: isSetAside ? "set_aside" : "moved",
      }),
    });
    if (r) { setAddOpen(false); setAmountText(""); setError(""); setSourceTxnId(""); setEntryDate(""); }
  };

  const doTakeBack = async () => {
    if (cents === null || cents <= 0) { setError("Enter an amount."); return; }
    const held = entries.filter((e) => e.goalId === id && e.accountId === chosenAccount).reduce((s, e) => s + e.amount, 0);
    if (cents > held) {
      setError(`Only ${formatMoney(held)} of ${g.name} is in that account. Take back that much, or less.`);
      return;
    }
    const r = await act(() => api.useGoalMoney({ goalId: id, accountId: chosenAccount, cents, purchaseTxnId: "" }), {
      undoToast: `Took ${formatMoney(cents)} back out of ${g.name}.`,
      optimistic: (d) => patchUseGoalMoney(d, { goalId: id, accountId: chosenAccount, cents, purchaseTxnId: "", today: d.today }),
    });
    if (r) { setBackOpen(false); setAmountText(""); setError(""); }
  };

  const undoEntry = async (entryId: string) => {
    const log = data.actionLog.find((l) => l.entryId === entryId && l.canUndo);
    if (!log) return;
    await act(() => api.undo({ actionId: log.actionId }), { toast: "Taken back." });
  };

  const doUse = async () => {
    if (!useTxnId) { setError("Pick the purchase this goal paid for."); return; }
    const txn = data.transactions.find((t) => t.txnId === useTxnId);
    if (!txn) { setError("That purchase isn't here anymore."); return; }
    const useAccountId = linkedAccounts[0]?.accountId ?? txn.accountId;
    const r = await act(() => api.useGoalMoney({
      // The money comes out of the goal's account, whatever card paid the shop.
      goalId: id, accountId: useAccountId, cents: toCents(txn.amount), purchaseTxnId: useTxnId,
    }), {
      undoToast: "Marked as paid from this goal.",
      optimistic: (d) => patchUseGoalMoney(d, { goalId: id, accountId: useAccountId, cents: toCents(txn.amount), purchaseTxnId: useTxnId, today: d.today }),
    });
    if (r) { setUseOpen(false); setError(""); }
  };

  return (
    <>
      <PageHeader onBack={nav.back} backLabel="Goals">{g.name}</PageHeader>
      <p className="num mt-3 text-2xl">
        <span className="mark font-bold">{formatMoney(view.debt ? Math.max(0, view.debtPaid) : view.progress)}</span>
        <span className="text-[var(--ink-2)]"> of {formatMoneyCcy(toCents(g.targetAmount), goalCurrencyOf(g))}</span>
      </p>
      <p className="mt-1 text-[var(--ink-2)]">
        {view.debt
          ? "Paid off so far, worked out from the account balance."
          : view.plan.status === "done"
            ? "Done. The money is there."
            : view.plan.status === "behind"
              ? `At ${formatMoney(view.monthly)} a month it lands late. It needs ${formatMoney(view.plan.needed)} a month${g.targetDate ? ` to arrive by ${monthYearOf(g.targetDate)}` : ""}.`
              : view.plan.status === "on-track"
                ? `On track at ${formatMoney(view.monthly)} a month${g.targetDate ? `, arriving by ${monthYearOf(g.targetDate)}` : ""}.`
                : g.targetDate
                  ? `Wanted by ${monthYearOf(g.targetDate)}.`
                  : "No date set."}
      </p>
      {view.staleAccounts.map((a) => (
        <p key={a.name} className="mt-1 text-[var(--ink-2)]">
          {a.name} hasn't reported since {whenText(a.asOf, today)}. <span className="font-semibold">Waiting for new balance.</span>
        </p>
      ))}
      <NoRateNotice count={unpricedGoalEntries(data, id).length} noun="entries" onAddRate={() => nav.go({ page: "settings" })} />

      {/* The progress bar (C70), with the target date named by month
          and year — "by June 2030", never "by June 1". */}
      {toCents(g.targetAmount) > 0 && (
        <div className="mt-4">
          <div
            className="h-2.5 w-full overflow-hidden rounded-full bg-surface-muted"
            role="progressbar"
            aria-valuenow={Math.min(100, Math.max(0, Math.round(((view.debt ? Math.max(0, view.debtPaid) : view.progress) / view.targetMain) * 100)))}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label={`Progress toward ${formatMoneyCcy(toCents(g.targetAmount), goalCurrencyOf(g))}`}
          >
            <div
              className={`h-full rounded-full ${!view.debt && view.plan.status === "behind" ? "bg-warning" : "bg-primary"}`}
              style={{ width: `${Math.min(100, Math.max(0, ((view.debt ? Math.max(0, view.debtPaid) : view.progress) / view.targetMain) * 100))}%` }}
            />
          </div>
          <p className="t-body-sm num mt-1.5 text-on-surface-muted">
            {Math.min(100, Math.max(0, Math.round(((view.debt ? Math.max(0, view.debtPaid) : view.progress) / view.targetMain) * 100)))}% {view.debt ? "paid off" : "saved"}
            {g.targetDate ? ` · wanted by ${monthYearOf(g.targetDate)}` : ""}
          </p>
        </div>
      )}

      <div className="mt-5 flex flex-wrap gap-3">
        <Button look="main" onClick={() => { setAddOpen(true); setError(""); }}>Set aside money</Button>
        <Button onClick={() => { setUseOpen(true); setError(""); setUseQuery(""); }}>Use money</Button>
        <Button onClick={() => { setBackOpen(true); setError(""); setAmountText(""); }}>Take money back</Button>
        <Button onClick={() => setEditOpen(true)}>Change the goal</Button>
      </div>

      {view.plan.status === "behind" && (
        <Section title="Sort it out">
          <p>Three ways to fix the gap of {formatMoney(view.plan.short)} a month:</p>
          <ul className="mt-2 list-disc pl-6">
            <li>Save {formatMoney(view.plan.needed)} a month instead — change it under “Change the goal”.</li>
            <li>Move the date back — also under “Change the goal”.</li>
            <li>Add a lump sum now with “Add money”.</li>
          </ul>
        </Section>
      )}

      <Section title="Where the money is">
        {linkedAccounts.length === 0 && <p className="py-2 text-[var(--ink-2)]">No account is linked yet. Add money to link one.</p>}
        <ul>
          {linkedAccounts.map((a) => {
            const link = links.find((l) => l.goalId === id && l.accountId === a.accountId);
            const held = entries.filter((e) => e.goalId === id && e.accountId === a.accountId).reduce((s, e) => s + e.amount, 0);
            return (
              <li key={a.accountId} className="flex min-h-12 items-center justify-between gap-3 border-b border-[var(--rule)]">
                <span>{a.name}</span>
                <span className="num font-semibold">
                  {link?.mode === "whole" ? formatMoney(balances.get(a.accountId) ?? 0) : formatMoney(held)}
                  {link?.mode === "whole" ? <span className="block text-sm font-normal text-[var(--ink-2)]">the whole balance counts</span> : null}
                </span>
              </li>
            );
          })}
        </ul>
      </Section>

      {balancePoints.length >= 2 && (
        <Section title="Balance over time">
          <GoalBalanceChart points={balancePoints} />
        </Section>
      )}

      {spentFromGoal.length > 0 && (
        <Section title="Spent from this goal">
          <ul>
            {spentFromGoal.map((t) => (
              <li key={t.txnId}>
                <button type="button" onClick={() => nav.go({ page: "transaction", id: t.txnId })} className="flex min-h-12 w-full items-center justify-between gap-3 border-b border-[var(--rule)] text-left">
                  <span className="min-w-0 truncate">{t.merchant || "Purchase"} <span className="text-sm text-[var(--ink-2)]">· {whenText(t.date, today)}</span></span>
                  <span className="num shrink-0 font-semibold">{formatMoney(toCents(t.amount), { cents: true })}</span>
                </button>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {/* History (C70): compact one-line rows — what happened, the
          day, the amount — the last six first, with "Show all". */}
      <Section title="History">
        {history.length === 0 && <p className="py-2 text-[var(--ink-2)]">Nothing yet.</p>}
        <ul>
          {(showAllHistory ? history : history.slice(0, 6)).map((e) => {
            const undoable = data.actionLog.some((l) => l.entryId === e.entryId && l.canUndo);
            return (
              <li key={e.entryId} className="flex min-h-11 items-center gap-3 border-b border-[var(--rule)] py-1.5">
                <span className="min-w-0 flex-1 truncate">
                  {e.kind === "opening" ? "Starting amount" : e.kind === "spend" ? "Spent" : e.kind === "withdrawal" ? "Taken out" : e.kind === "adjustment" ? "Put right" : "Added"}
                  <span className="text-on-surface-muted">
                    {" "}· {shortDate(e.date)}
                    {e.state === "set_aside" ? " · set aside, not moved yet" : ""}
                    {e.note ? ` · ${e.note}` : ""}
                  </span>
                </span>
                <span className="num shrink-0 font-semibold">{formatMoney(toCents(e.amount))}</span>
                {e.state === "set_aside" && (
                  <button
                    type="button"
                    className="t-label shrink-0 text-primary hover:underline"
                    onClick={() => void act(() => api.markGoalEntryMoved({ entryId: e.entryId, txnId: e.matchTxnId ?? "" }), { undoToast: "Marked as moved.", optimistic: (d) => patchGoalEntryMoved(d, e.entryId, e.matchTxnId ?? "") })}
                  >
                    Mark as moved
                  </button>
                )}
                {undoable && (
                  <button type="button" className="t-label shrink-0 text-primary hover:underline" onClick={() => void undoEntry(e.entryId)}>
                    Undo
                  </button>
                )}
              </li>
            );
          })}
        </ul>
        {history.length > 6 && (
          <div>
            <TextButton onClick={() => setShowAllHistory((v) => !v)}>
              {showAllHistory ? "Show less" : `Show all ${history.length}`}
            </TextButton>
          </div>
        )}
      </Section>

      <Sheet title={`Set money aside for ${g.name}`} open={addOpen} onClose={() => setAddOpen(false)}>
        <AmountField id="goal-add" label="Amount" value={amountText} onChange={(v) => { setAmountText(v); setError(""); }} />
        <label className="mt-4 block">
          <span className="font-semibold">Date</span>
          <input
            aria-label="Date of this entry"
            type="date"
            value={entryDate || today}
            onChange={(e) => setEntryDate(e.target.value)}
            className="mt-1 min-h-12 w-full border-b-2 border-[var(--ink)] bg-transparent text-base outline-none"
          />
        </label>
        {entryDate && entryDate.slice(0, 7) < today.slice(0, 7) && (
          <p className="mt-1 text-sm text-[var(--ink-2)]">That date is in an earlier month, so this uses that month's budget.</p>
        )}
        {sourceTxnId === "" && cents !== null && cents > 0 && (
          <p className="mt-3">
            To do in your bank app: move {formatMoney(cents)} from {spendingAccount(data)?.name ?? "your spending account"} to {data.accounts.find((a) => a.accountId === chosenAccount)?.name ?? "the chosen account"}.
            When the transfer arrives, this entry marks itself moved.
          </p>
        )}
        <p className="mt-1 text-sm text-[var(--ink-2)]">
          {wholeForGoal
            ? "This goal is the whole account, so money you set aside counts on top of its balance until the transfer arrives."
            : `${formatMoney(free)} in the chosen account isn't promised to any goal.`}
        </p>
        <div className="mt-4">
          <AccountPicker value={chosenAccount} onPick={(picked) => { setAccountId(picked); setSourceTxnId(""); }} />
        </div>
        {countableTransfers.length > 0 && (
          <>
            <p className="mt-5 font-semibold">Already moved into that account?</p>
            <p className="text-sm text-[var(--ink-2)]">Count a transfer that is already there, instead of pretending the money just arrived.</p>
            <ul className="mt-2">
              <li>
                <label className="flex min-h-12 items-center gap-3">
                  <input type="radio" name="source-txn" checked={sourceTxnId === ""} onChange={() => setSourceTxnId("")} className="size-5" />
                  <span>No — this is new money</span>
                </label>
              </li>
              {countableTransfers.map(({ t, remaining }) => (
                <li key={t.txnId}>
                  <label className="flex min-h-12 items-center gap-3">
                    <input
                      type="radio" name="source-txn" checked={sourceTxnId === t.txnId}
                      onChange={() => { setSourceTxnId(t.txnId); setAmountText(String(remaining / 100)); }}
                      className="size-5"
                    />
                    <span className="min-w-0 flex-1 truncate">{t.merchant || "Transfer in"} <span className="text-sm text-[var(--ink-2)]">· {whenText(t.date, today)}</span></span>
                    <span className="num font-semibold">{formatMoney(remaining)}</span>
                  </label>
                </li>
              ))}
            </ul>
          </>
        )}
        {error && <p role="alert" className="mt-2 text-[var(--over)]">{error}</p>}
        <Button look="main" className="mt-5 w-full" onClick={() => void doAdd()}>Add it</Button>
        <p className="mt-3 text-sm text-[var(--ink-2)]">This writes down that the money is for {g.name}. It doesn't move money in the bank — do that in your banking app.</p>
      </Sheet>

      <Sheet title={`Take money back from ${g.name}`} open={backOpen} onClose={() => setBackOpen(false)}>
        <p className="text-[var(--ink-2)]">The money stops being promised to {g.name} and becomes ordinary money in the account again. Nothing moves in the bank.</p>
        <div className="mt-4">
          <AmountField id="goal-back" label="Amount" value={amountText} onChange={(v) => { setAmountText(v); setError(""); }} />
        </div>
        <div className="mt-4">
          <AccountPicker value={chosenAccount} onPick={setAccountId} />
        </div>
        {error && <p role="alert" className="mt-2 text-[var(--over)]">{error}</p>}
        <Button look="main" className="mt-5 w-full" onClick={() => void doTakeBack()}>Take it back</Button>
      </Sheet>

      <Sheet title={`Use money from ${g.name}`} open={useOpen} onClose={() => setUseOpen(false)}>
        <p className="text-[var(--ink-2)]">Pick the purchase this goal paid for. It stops counting against the monthly budget.</p>
        <label className="mt-3 block">
          <span className="sr-only">Search purchases</span>
          <input
            value={useQuery}
            onChange={(e) => setUseQuery(e.target.value)}
            placeholder="Search every purchase…"
            className="min-h-12 w-full border-b border-[var(--rule)] bg-transparent outline-none placeholder:text-[var(--ink-2)]"
          />
        </label>
        <ul className="mt-3">
          {recentUnfiled.map((t) => (
            <li key={t.txnId}>
              <label className="flex min-h-12 items-center gap-3">
                <input type="radio" name="use-txn" checked={useTxnId === t.txnId} onChange={() => setUseTxnId(t.txnId)} className="size-5" />
                <span className="min-w-0 flex-1 truncate">{t.merchant || "Purchase"} <span className="text-sm text-[var(--ink-2)]">· {whenText(t.date, today)}</span></span>
                <span className="num font-semibold">{formatMoney(toCents(t.amount))}</span>
              </label>
            </li>
          ))}
        </ul>
        {error && <p role="alert" className="mt-2 text-[var(--over)]">{error}</p>}
        <Button look="main" className="mt-4 w-full" onClick={() => void doUse()}>That's the one</Button>
      </Sheet>

      <GoalForm open={editOpen} onClose={() => setEditOpen(false)} goal={g} />
    </>
  );
}

/** The goal's balance at each month end (C70), drawn for the width it
 *  gets so the month labels stay 11px at every size (the C52 rule). */
function GoalBalanceChart({ points }: { points: { month: string; cents: number }[] }) {
  const [wrapRef, width] = useElementWidth<HTMLDivElement>(360);
  const W = width, H = 92, base = 74;
  const values = points.map((p) => p.cents);
  const min = Math.min(0, ...values);
  const max = Math.max(...values);
  const span = Math.max(1, max - min);
  const x = (i: number) => (points.length > 1 ? (i / (points.length - 1)) * W : 0);
  const yv = (v: number) => 8 + (1 - (v - min) / span) * (base - 14);
  const line = points.map((p, i) => `${i === 0 ? "M" : "L"} ${x(i).toFixed(1)} ${yv(p.cents).toFixed(1)}`).join(" ");
  const label = (m: string) => new Date(`${m}-02T12:00:00`).toLocaleDateString("en-US", { month: "short" });
  const first = points[0]!;
  const last = points[points.length - 1]!;
  // C130: the shared readout — the balance that month and its change
  // from the month before, from the same points the line draws.
  const readouts: Readout[] = points.map((p, i) => {
    const prev = i > 0 ? points[i - 1] : undefined;
    const diff = prev ? p.cents - prev.cents : 0;
    return {
      title: monthLabel(p.month),
      lines: [{
        label: "Saved",
        value: formatMoney(p.cents),
        sub: !prev ? undefined : diff === 0 ? "no change" : `${diff > 0 ? "+" : "−"}${formatMoney(Math.abs(diff))}`,
      }],
    };
  });
  return (
    <div ref={wrapRef}>
      <ChartFrame readouts={readouts} label="Goal balance by month">
        {(active) => (
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="block h-auto w-full overflow-visible"
        role="img"
        aria-label={`Balance over time: ${formatMoney(first.cents)} in ${label(first.month)}, ${formatMoney(last.cents)} in ${label(last.month)}`}
      >
        <path d={`${line} L ${x(points.length - 1).toFixed(1)} ${base} L 0 ${base} Z`} fill="#E6F2ED" stroke="none" />
        <path d={line} fill="none" stroke="#0F6B4F" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        {active !== null && points[active] && (
          <>
            <line x1={x(active)} y1={6} x2={x(active)} y2={base} stroke="#0F6B4F" strokeWidth="1" opacity="0.45" />
            <circle cx={x(active)} cy={yv(points[active]!.cents)} r="5" fill="#0F6B4F" stroke="#FFFFFF" strokeWidth="1.5" />
          </>
        )}
        <circle cx={x(points.length - 1)} cy={yv(last.cents)} r="3.5" fill="#0F6B4F" stroke="#FFFFFF" strokeWidth="1.5" />
        <text x="0" y="90" fill="#73736E" fontSize="11" fontFamily="Lato, sans-serif">{label(first.month)}</text>
        <text x={W} y="90" textAnchor="end" fill="#73736E" fontSize="11" fontFamily="Lato, sans-serif">{label(last.month)}</text>
      </svg>
        )}
      </ChartFrame>
    </div>
  );
}
