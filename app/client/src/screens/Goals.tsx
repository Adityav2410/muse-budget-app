import { useMemo, useState } from "react";
import { Plus } from "lucide-react";
import { useData, useMonth, useAct } from "../data";
import { useNav } from "../nav";
import { Button, EmptyState, Sheet, TextButton, AmountField, parseAmountInput } from "../ui";
import { CatTile, NoRateNotice, Pill, PrimaryButton } from "../design";
import { AccountPicker, CurrencySelect } from "../pickers";
import { accountFree, formatMoney, formatMoneyCcy, goalPlan, goalProgress, goalSaved, toCents } from "../money";
import { patchGoalStatus, patchSaveGoal } from "../optimistic";
import { accountBalancesMain, goalCurrencyOf, goalEntries, goalEntriesMain, goalLinks, goalMonthlyCents, goalObjects, mainCurrencyOf, unpricedGoalEntries, type AppData, type ServerGoal } from "../adapter";
import { monthName } from "../say";
import { api } from "../api";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "@space/server/actions";
const FIELDS = actionFields<typeof Actions>();

export interface GoalView {
  goal: ServerGoal;
  /** The target converted into the main currency (C119b) — progress
   *  and percentages are worked out against this, while the target
   *  itself is shown in the goal's own currency. */
  targetMain: number;
  saved: number;
  progress: number;
  plan: ReturnType<typeof goalPlan>;
  monthly: number;
  staleAccounts: { name: string; asOf: string }[];
  debt: boolean;
  debtPaid: number;
}

export function goalView(data: AppData, g: ServerGoal, today: string): GoalView {
  const goal = goalObjects(data).get(g.goalId)!;
  const entries = goalEntriesMain(data);
  const links = goalLinks(data);
  const balances = accountBalancesMain(data, today.slice(0, 7));
  const saved = goalSaved(g.goalId, entries, links, balances);
  const progress = goalProgress(goal, saved, entries);
  const monthly = goalMonthlyCents(data, g, today.slice(0, 7));
  const plan = goalPlan(goal, progress, monthly, today);
  const byId = new Map(data.accounts.map((a) => [a.accountId, a]));
  const staleAccounts = links
    .filter((l) => l.goalId === g.goalId)
    .map((l) => byId.get(l.accountId))
    .filter((a) => a && a.balanceAsOf && (Date.parse(today) - Date.parse(a.balanceAsOf)) / 86_400_000 > 14)
    .map((a) => ({ name: a!.name, asOf: a!.balanceAsOf }));
  const targetMain = goal.target;
  const debtAccount = g.debtAccountId ? byId.get(g.debtAccountId) : undefined;
  const isDebt = g.goalType === "pay_down" || g.goalType === "debt";
  const debtPaid = isDebt && debtAccount?.currentBalance != null && g.startingDebt != null
    ? toCents(g.startingDebt - Math.abs(debtAccount.currentBalance))
    : 0;
  return { goal: g, targetMain, saved, progress, plan, monthly, staleAccounts, debt: isDebt, debtPaid };
}

export function Goals() {
  const data = useData();
  const { today } = useMonth();
  const nav = useNav();
  const [newOpen, setNewOpen] = useState(false);
  const views = useMemo(
    () => data.goals.filter((g) => g.active && g.status !== "complete" && g.status !== "done").map((g) => goalView(data, g, today)),
    [data, today],
  );
  const entries = useMemo(() => goalEntries(data), [data]);
  const links = useMemo(() => goalLinks(data), [data]);
  // C121.2: goal entries whose month has no exchange rate are LEFT
  // OUT of the saved figures above — named here, never silent.
  const unpricedCount = useMemo(() => unpricedGoalEntries(data).length, [data]);

  // "Where the money is": accounts holding goal money, with what's free.
  const holders = useMemo(() => {
    const ids = new Set(links.map((l) => l.accountId));
    return data.accounts
      .filter((a) => ids.has(a.accountId) && a.currentBalance != null)
      .map((a) => ({
        account: a,
        free: accountFree(a.accountId, toCents(a.currentBalance ?? 0), entries, links),
        held: entries.filter((e) => e.accountId === a.accountId).reduce((s, e) => s + e.amount, 0),
      }));
  }, [data, entries, links]);
  const freeTotal = holders.reduce((s, h) => s + Math.max(0, h.free), 0);
  const accountName = (id: string) => data.accounts.find((a) => a.accountId === id)?.name ?? "";

  return (
    <>
      <header className="flex items-center justify-between gap-3">
        <h1 className="t-headline-lg text-on-surface">Goals</h1>
        <PrimaryButton onClick={() => setNewOpen(true)}>
          <Plus size={18} aria-hidden /> New goal
        </PrimaryButton>
      </header>

      <NoRateNotice count={unpricedCount} noun="entries" onAddRate={() => nav.go({ page: "settings" })} />

      {views.length === 0 ? (
        <div className="card mt-4 px-5 min-[900px]:mt-5">
          <EmptyState
            title="No goals yet."
            body="A goal is money with a job: a trip, a deposit, a debt to clear."
            action={<TextButton onClick={() => nav.go({ page: "how-goals-work" })}>How goals work</TextButton>}
          />
        </div>
      ) : (
        <>
          <p className="mt-2">
            <TextButton onClick={() => nav.go({ page: "how-goals-work" })}>How goals work</TextButton>
          </p>
          <div className="mt-3 flex flex-col gap-3 min-[900px]:mt-4 min-[900px]:grid min-[900px]:grid-cols-12 min-[900px]:items-start min-[900px]:gap-5">
            <div className="flex min-w-0 flex-col gap-3 min-[900px]:col-span-8 min-[900px]:gap-4">
              {views.map((v) => {
                const target = v.targetMain;
                const targetNative = toCents(v.goal.targetAmount);
                const shown = v.debt ? Math.max(0, v.debtPaid) : v.progress;
                const pct = target > 0 ? Math.min(100, Math.max(0, Math.round((shown / target) * 100))) : 0;
                const behind = !v.debt && v.plan.status === "behind";
                const heldIn = [...new Set(links.filter((l) => l.goalId === v.goal.goalId).map((l) => accountName(l.accountId)).filter(Boolean))];
                const subtitle = v.debt
                  ? "Paid off so far, from the account balance."
                  : [
                      heldIn.length > 0 ? `Held in ${heldIn.join(" & ")}` : "",
                      v.goal.targetDate ? `Target ${monthName(v.goal.targetDate.slice(0, 7))} ${v.goal.targetDate.slice(0, 4)}` : "No date set",
                      v.staleAccounts.length > 0 ? "Waiting for new balance" : "",
                    ].filter(Boolean).join(" · ");
                return (
                  <button
                    key={v.goal.goalId}
                    type="button"
                    onClick={() => nav.go({ page: "goal", id: v.goal.goalId })}
                    className="card flex w-full flex-col gap-4 p-4 text-left transition-colors hover:bg-surface-subtle min-[900px]:p-5"
                    aria-label={`${v.goal.name}: ${formatMoney(shown)} of ${formatMoneyCcy(targetNative, goalCurrencyOf(v.goal))}${behind ? ", behind" : ""}`}
                  >
                    <span className="flex items-start justify-between gap-4">
                      <span className="flex min-w-0 items-center gap-3">
                        <CatTile name={v.goal.name} kind="saving" size={40} iconSize={21} />
                        <span className="min-w-0">
                          <span className="flex flex-wrap items-center gap-2.5">
                            <span className="t-title text-on-surface">{v.goal.name}</span>
                            {!v.debt && v.plan.status === "done" && <Pill tone="primary">Done</Pill>}
                            {!v.debt && v.plan.status === "on-track" && <Pill tone="primary">On track</Pill>}
                            {behind && <Pill tone="warning">Behind</Pill>}
                          </span>
                          <span className="t-body-sm mt-0.5 block truncate text-on-surface-subtle">{subtitle}</span>
                        </span>
                      </span>
                      <span className="num shrink-0 text-right">
                        <span className="t-headline-md block text-on-surface">{formatMoney(shown)}</span>
                        <span className="t-body-sm block text-on-surface-muted">of {formatMoneyCcy(targetNative, goalCurrencyOf(v.goal))}</span>
                      </span>
                    </span>
                    <span className="h-2.5 w-full overflow-hidden rounded-full bg-surface-muted" aria-hidden>
                      <span className={`block h-full rounded-full ${behind ? "bg-warning" : "bg-primary"}`} style={{ width: `${pct}%` }} />
                    </span>
                    <span className="flex items-center justify-between gap-3 border-t border-outline-variant pt-2.5">
                      <span className="t-body-sm num text-on-surface-muted">
                        {v.debt
                          ? "Paid off so far"
                          : behind
                            ? <>{formatMoney(v.monthly)} / month · Needs {formatMoney(v.plan.needed)} / mo to catch up</>
                            : v.monthly > 0
                              ? <>{formatMoney(v.monthly)} / month</>
                              : "No monthly amount set"}
                      </span>
                      <span className={`t-label num ${behind ? "text-warning" : "text-primary"}`}>{pct}% saved</span>
                    </span>
                  </button>
                );
              })}
            </div>

            {holders.length > 0 && (
              <aside className="min-w-0 min-[900px]:col-span-4">
                <article className="card flex flex-col gap-4 p-4 min-[900px]:p-5" aria-label="Where the money is">
                  <div className="flex flex-col gap-1 border-b border-outline-variant pb-3">
                    <span className="t-display num text-primary">{formatMoney(freeTotal)}</span>
                    <p className="t-body text-on-surface-muted">In cash accounts, not yet given to a goal</p>
                  </div>
                  <div className="flex flex-col gap-3">
                    {holders.map((h) => (
                      <div key={h.account.accountId}>
                        {h.free < 0 ? (
                          <p className="t-body text-on-surface">
                            {h.account.name} has {formatMoney(-h.free)} less than your goals count on.{" "}
                            <button type="button" onClick={() => nav.go({ page: "account", id: h.account.accountId })} className="t-label text-primary hover:underline">Sort it out</button>
                          </p>
                        ) : (
                          <div className="flex items-center justify-between gap-3">
                            <span className="min-w-0">
                              <span className="t-body-strong block truncate text-on-surface">{h.account.name}</span>
                              <span className="t-label-sm num block text-on-surface-subtle">{formatMoney(h.held)} in goals</span>
                            </span>
                            <span className="t-body-strong num shrink-0 text-on-surface">{formatMoney(h.free)}</span>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </article>
              </aside>
            )}
          </div>
        </>
      )}

      <GoalForm open={newOpen} onClose={() => setNewOpen(false)} />
    </>
  );
}

export function GoalForm({ open, onClose, goal }: { open: boolean; onClose: () => void; goal?: ServerGoal }) {
  const data = useData();
  const act = useAct();
  const nav = useNav();
  const [name, setName] = useState(goal?.name ?? "");
  const [target, setTarget] = useState(goal ? String(goal.targetAmount) : "");
  // C119b: the target's own currency. An existing goal's is the one
  // it was saved with (a codeless goal reads as USD — its era); a new
  // goal starts in the household's main currency of the day.
  const [currency, setCurrency] = useState(goal ? goalCurrencyOf(goal) : mainCurrencyOf(data));
  const [date, setDate] = useState(goal?.targetDate ?? "");
  const [monthly, setMonthly] = useState(goal ? String(goalMonthlyCents(data, goal, new Date().toISOString().slice(0, 7)) / 100) : "");
  const [error, setError] = useState("");
  const firstAccount = data.accounts.find((a) => a.active)?.accountId ?? "";
  // Part 5.2: a goal can be a debt to pay down, can sit in more than one
  // account, and can take a whole account. The accounts list starts from
  // the goal's real links, so editing details never loses them (P1).
  const [goalType, setGoalType] = useState<"save_up" | "pay_down">(
    goal && (goal.goalType === "pay_down" || goal.goalType === "debt") ? "pay_down" : "save_up",
  );
  const [debtAccountId, setDebtAccountId] = useState(goal?.debtAccountId ?? "");
  const [startingDebt, setStartingDebt] = useState(goal?.startingDebt != null ? String(goal.startingDebt) : "");
  const [links, setLinks] = useState<{ accountId: string; mode: "whole" | "part" }[]>(() => {
    const existing = goal ? goalLinks(data).filter((l) => l.goalId === goal.goalId) : [];
    if (existing.length > 0) return existing.map((l) => ({ accountId: l.accountId, mode: l.mode }));
    return firstAccount ? [{ accountId: firstAccount, mode: "part" as const }] : [];
  });
  const [confirming, setConfirming] = useState<"complete" | "archived" | null>(null);

  const save = async () => {
    if (!name.trim()) { setError("Give the goal a name."); return; }
    const targetCents = parseAmountInput(target);
    if (targetCents === null || targetCents <= 0) { setError("Enter what it costs."); return; }
    const monthlyCents = monthly.trim() === "" ? null : parseAmountInput(monthly);
    if (monthlyCents === null && monthly.trim() !== "") { setError("The monthly amount doesn't read as a number."); return; }
    let debt = { debtAccountId: "", startingDebtCents: null as number | null };
    if (goalType === "pay_down") {
      const acct = debtAccountId || firstAccount;
      if (!acct) { setError("Pick the account this debt sits in."); return; }
      const startCents = startingDebt.trim() === "" ? null : parseAmountInput(startingDebt);
      if (startCents === null && startingDebt.trim() !== "") { setError("The starting debt doesn't read as a number."); return; }
      debt = { debtAccountId: acct, startingDebtCents: startCents };
    }
    const goalArgs = {
      id: goal?.goalId ?? "",
      name: name.trim(),
      goalType,
      targetCents,
      targetDate: date,
      monthlyCents,
      planCategoryId: goal?.planCategoryId ?? "",
      spendingReducesProgress: goal?.spendingReducesProgress ?? false,
      debtAccountId: debt.debtAccountId,
      startingDebtCents: debt.startingDebtCents,
      currency,
      // A debt goal's progress comes from the debt account's balance; its
      // account links stay untouched.
      accounts: goalType === "pay_down" ? undefined : links.map((l) => ({ accountId: l.accountId, mode: l.mode })),
    };
    const r = await act(() => api.saveGoal(goalArgs), {
      undoToast: goal ? "Goal updated." : `Goal started: ${name.trim()}.`,
      optimistic: (d) => patchSaveGoal(d, { ...goalArgs, today: d.today }),
    });
    if (r) onClose();
  };

  const setStatus = async (status: "complete" | "archived") => {
    if (!goal) return;
    const r = await act(() => api.setGoalStatus({ goalId: goal.goalId, status }), {
      undoToast: status === "complete" ? `${goal.name} is finished.` : `${goal.name} is archived.`,
      optimistic: (d) => patchGoalStatus(d, goal.goalId, status),
    });
    if (r) { setConfirming(null); onClose(); nav.go({ page: "goals" }); }
  };

  return (
    <Sheet title={goal ? `Change ${goal.name}` : "New goal"} open={open} onClose={onClose}>
      <label className="block">
        <span className="t-label text-on-surface">What is it for?</span>
        <input {...FIELDS.saveGoal.name} value={name} onChange={(e) => setName(e.target.value)} className="t-body mt-1 min-h-11 w-full rounded-control border border-outline-variant bg-surface px-3 py-2 text-on-surface outline-none focus:border-primary" />
      </label>
      <fieldset className="mt-4">
        <legend className="t-label text-on-surface">Which kind?</legend>
        <label className="mt-2 flex min-h-12 items-center gap-3">
          <input type="radio" name="goal-kind" checked={goalType === "save_up"} onChange={() => setGoalType("save_up")} className="size-5" />
          Save up for something
        </label>
        <label className="flex min-h-12 items-center gap-3">
          <input type="radio" name="goal-kind" checked={goalType === "pay_down"} onChange={() => setGoalType("pay_down")} className="size-5" />
          Pay down a debt
        </label>
      </fieldset>
      <div className="mt-4">
        <AmountField id="goal-target" label={goalType === "pay_down" ? "How much is owed, in all?" : "What does it cost?"} value={target} onChange={setTarget} currency={currency} />
      </div>
      <label className="mt-3 block">
        <span className="t-label text-on-surface">The target is in</span>
        <span className="t-body-sm block font-normal text-on-surface-muted">
          The goal keeps its own currency: changing the household&apos;s main currency later never rewrites this target.
        </span>
        <CurrencySelect
          ariaLabel="Currency the goal's target is in"
          value={currency}
          onChange={setCurrency}
          className="t-body mt-1 min-h-11 w-full rounded-control border border-outline-variant bg-surface px-3 py-2 text-on-surface outline-none focus:border-primary"
        />
      </label>
      {goalType === "pay_down" && (
        <>
          <div className="mt-4">
            <AccountPicker value={debtAccountId || firstAccount} onPick={setDebtAccountId} />
            <p className="t-body-sm mt-1 text-on-surface-muted">The account the debt sits in. Progress is worked out from its balance.</p>
          </div>
          <div className="mt-4">
            <AmountField id="goal-starting-debt" label="What was owed at the start? (optional)" value={startingDebt} onChange={setStartingDebt} help="Leave blank and we'll take it as what's owed now." />
          </div>
        </>
      )}
      <label className="mt-4 block">
        <span className="t-label text-on-surface">When do you want it? (optional)</span>
        <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="t-body mt-1 min-h-11 w-full rounded-control border border-outline-variant bg-surface px-3 py-2 text-on-surface outline-none focus:border-primary" />
      </label>
      <div className="mt-4">
        <AmountField id="goal-monthly" label="Save each month (optional)" value={monthly} onChange={setMonthly} help="It gets its own line in the budget, under Saving." />
      </div>
      {goalType === "save_up" && (
        <div className="mt-4">
          <p className="t-label text-on-surface">Where does the money sit?</p>
          <ul className="mt-2">
            {links.map((l, i) => (
              <li key={`${l.accountId}-${i}`} className="border-b border-outline-variant py-2">
                <AccountPicker
                  value={l.accountId}
                  onPick={(picked) => setLinks((xs) => xs.map((x, j) => (j === i ? { ...x, accountId: picked } : x)))}
                />
                <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1">
                  <label className="flex min-h-11 items-center gap-2">
                    <input type="radio" name={`link-mode-${i}`} checked={l.mode === "part"} onChange={() => setLinks((xs) => xs.map((x, j) => (j === i ? { ...x, mode: "part" as const } : x)))} className="size-5" />
                    Part of it
                  </label>
                  <label className="flex min-h-11 items-center gap-2">
                    <input type="radio" name={`link-mode-${i}`} checked={l.mode === "whole"} onChange={() => setLinks((xs) => xs.map((x, j) => (j === i ? { ...x, mode: "whole" as const } : x)))} className="size-5" />
                    The whole account counts
                  </label>
                  {links.length > 1 && (
                    <TextButton onClick={() => setLinks((xs) => xs.filter((_, j) => j !== i))}>Take off</TextButton>
                  )}
                </div>
              </li>
            ))}
          </ul>
          {links.length < 3 && (
            <div className="mt-2">
              <TextButton onClick={() => setLinks((xs) => [...xs, { accountId: firstAccount, mode: "part" as const }])}>
                Add another account
              </TextButton>
            </div>
          )}
        </div>
      )}
      {error && <p role="alert" className="mt-2 text-error">{error}</p>}
      <PrimaryButton className="mt-5 w-full" onClick={() => void save()}>{goal ? "Save" : "Start the goal"}</PrimaryButton>

      {goal && (
        <div className="mt-8 border-t border-outline-variant pt-4">
          {confirming === null ? (
            <div className="flex flex-wrap gap-x-4 gap-y-2">
              <TextButton onClick={() => setConfirming("complete")}>Finish this goal</TextButton>
              <TextButton onClick={() => setConfirming("archived")}>Archive it</TextButton>
            </div>
          ) : (
            <div>
              <p>
                {confirming === "complete"
                  ? `Finish ${goal.name}? It stays in your books as done, and its money stops being promised to it.`
                  : `Archive ${goal.name}? It leaves the lists, but nothing is deleted and it can come back.`}
              </p>
              <div className="mt-3 flex gap-3">
                <Button look="main" onClick={() => void setStatus(confirming)}>
                  {confirming === "complete" ? "Finish it" : "Archive it"}
                </Button>
                <Button onClick={() => setConfirming(null)}>Not now</Button>
              </div>
            </div>
          )}
        </div>
      )}
    </Sheet>
  );
}
