import { PageHeader } from "../design";
import { useEffect, useMemo, useState } from "react";
import { useData, useMonth, useAct } from "../data";
import { useNav } from "../nav";
import { Button, Section, TextButton } from "../ui";
import { formatMoney, freeToMoveLines, summarizeMonth, toCents } from "../money";
import { allTxns, monthCategories, plannedIncomeCents } from "../adapter";
import { monthName, shortDate } from "../say";
import { patchMarkBillPaid, patchMoves, patchSetting } from "../optimistic";
import { readDemoHousehold } from "../demo-household";
import { api } from "../api";

type Check = Awaited<ReturnType<typeof api.closeMonthCheck>>;

export const STEPS = ["Move what's left", "Check transfers", "Goals", "Recurring", "Done"];

export const CLOSE_STEP_KEY = (month: string) => `budget-close-step-${month}`;

/** Where the close-month flow starts (C93). A finished month opens on
 *  its last step; otherwise the step kept on this device — except in
 *  the demo, where the step is kept nowhere: it lives in this page's
 *  memory only, so a reload always starts the flow over, and a step an
 *  earlier visit left advanced on this device (the fault C93 names)
 *  is ignored rather than picked up. */
export function initialCloseStep(args: { closedOn: string; stored: number | null; isDemo: boolean }): number {
  if (args.closedOn) return STEPS.length - 1;
  if (args.isDemo) return 0;
  const s = args.stored;
  return s != null && Number.isInteger(s) && s >= 0 && s < STEPS.length ? s : 0;
}

/** Keeping the step as the flow moves (C93): on a real budget it is
 *  kept on this device per month, resumable as before. In the demo
 *  nothing is written — memory only — so the flow cannot survive a
 *  reload and no storage write happens either. */
export function persistCloseStep(
  storage: { setItem: (key: string, value: string) => void },
  month: string, step: number, isDemo: boolean,
): void {
  if (isDemo) return;
  try { storage.setItem(CLOSE_STEP_KEY(month), String(step)); } catch { /* private mode */ }
}

export function CloseMonth() {
  const data = useData();
  const { month, today } = useMonth();
  const nav = useNav();
  const act = useAct();
  // Part 5.7: closing is resumable — the step is kept on this device per
  // month — and finished months are recorded in the workbook settings.
  // Demo (C93): the step is kept in memory only and the finished mark
  // goes through useAct like every other demo change (tab-local, with
  // Undo) — never to storage, never straight to the server — so a
  // reload starts the flow over from the untouched demo numbers.
  const isDemo = data.writerId === "demo";
  const closedOn = data.settings[`closed:${month}`] ?? "";
  const [step, setStepState] = useState(() => {
    let stored: number | null = null;
    try {
      const raw = localStorage.getItem(CLOSE_STEP_KEY(month));
      stored = raw == null ? null : Number(raw);
    } catch { /* private mode */ }
    return initialCloseStep({ closedOn, stored, isDemo });
  });
  // The C93 fault, cleared at the source: a step an earlier demo visit
  // left on this device is removed, so it can never be picked up again.
  useEffect(() => {
    if (!isDemo) return;
    try { localStorage.removeItem(CLOSE_STEP_KEY(month)); } catch { /* private mode */ }
  }, [isDemo, month]);
  const setStep = (next: number) => {
    setStepState(next);
    persistCloseStep(localStorage, month, next, isDemo);
    if (next === STEPS.length - 1 && !closedOn) {
      void act(() => api.saveSetting({ key: `closed:${month}`, value: today }), {
        undoToast: `${monthName(month)} is closed.`,
        optimistic: (d) => patchSetting(d, `closed:${month}`, today),
      });
    }
  };
  const [check, setCheck] = useState<Check | null>(null);
  const [checking, setChecking] = useState(false);

  const txns = useMemo(() => allTxns(data), [data]);
  const cats = useMemo(() => monthCategories(data, month, txns), [data, month, txns]);
  const summary = useMemo(
    () => summarizeMonth(cats, txns, plannedIncomeCents(data, month), month, today),
    [data, cats, txns, month, today],
  );
  const overspent = summary.lines.filter((l) => l.left < 0);
  const goalLines = summary.lines.filter((l) => l.kind === "saving");
  // A bill is still due when nothing has paid it and its next expected
  // date falls in (or before) the month being closed (C68). The old
  // test — last payment inside this month — missed every unpaid bill,
  // whose last payment is by definition in an earlier month.
  const unpaidBills = data.recurring.filter((r) => r.status === "active" && !r.isIncome && !r.paidTxnId && r.nextExpectedDate !== "" && r.nextExpectedDate.slice(0, 7) <= month);
  // Only truly free money is offered for moving (C68): everyday money
  // left over, and bill money left once the bill is paid. Bills still
  // due, yearly items' set-aside, build-up categories (Travel, Car
  // repairs, the Annual lines) and goal money (Family trip) all stay
  // where they are.
  const freeLines = useMemo(
    () => freeToMoveLines(summary.lines, {
      billDueCategoryIds: new Set(unpaidBills.map((r) => r.categoryId).filter((id) => id !== "")),
      yearlyItemCategoryIds: new Set((data.items ?? []).filter((i) => i.period === "yearly").map((i) => i.categoryId)),
    }),
    [summary, unpaidBills, data],
  );
  const freeTotal = freeLines.reduce((s, l) => s + l.left, 0);
  const [picked, setPicked] = useState<ReadonlySet<string> | null>(null);
  const pickedIds = picked ?? new Set(freeLines.map((l) => l.id));
  const pickedLines = freeLines.filter((l) => pickedIds.has(l.id));
  const pickedTotal = pickedLines.reduce((s, l) => s + l.left, 0);
  const [destId, setDestId] = useState("");
  const dest = goalLines.find((g) => g.id === destId) ?? goalLines[0];
  const togglePicked = (id: string, on: boolean) => {
    const next = new Set(pickedIds);
    if (on) next.add(id); else next.delete(id);
    setPicked(next);
  };
  const dueLabel = (date: string): string =>
    new Date(`${date}T00:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" });

  const runCheck = async () => {
    setChecking(true);
    try {
      setCheck(await api.closeMonthCheck({ month, household: readDemoHousehold() }));
    } catch {
      setCheck(null);
    } finally {
      setChecking(false);
    }
  };

  // One move for everything ticked, to the one chosen place (C68).
  const movePicked = async () => {
    if (!dest || pickedLines.length === 0) return;
    const moves = pickedLines.map((l) => ({ from: l.id, to: dest.id, cents: l.left }));
    const r = await act(() => api.moveBudget({ month, moves }), {
      undoToast: `Moved ${formatMoney(pickedTotal)} to ${dest.name}.`,
      optimistic: (d) => patchMoves(d, month, moves),
    });
    if (r) setPicked(new Set());
  };

  return (
    <>
      <PageHeader onBack={nav.back}>Close {monthName(month)}</PageHeader>
      {closedOn && step === 4 && (
        <p className="mt-2 text-[var(--ink-2)]">You closed this month on {shortDate(closedOn)}. It isn't locked — anything can still change, and changes are written down.</p>
      )}
      {step > 0 && step < 4 && (
        <p className="mt-2 text-[var(--ink-2)]">You left off at step {step + 1} — pick up where you stopped.</p>
      )}
      <ol className="mt-4 flex flex-wrap gap-x-4 gap-y-1" aria-label="Steps">
        {STEPS.map((s, i) => (
          <li key={s} aria-current={i === step ? "step" : undefined} className={`text-sm font-semibold ${i === step ? "underline decoration-2 underline-offset-4" : "text-[var(--ink-2)]"}`}>
            {i + 1}. {s}
          </li>
        ))}
      </ol>

      {step === 0 && (
        <Section title="Move what's left">
          {freeLines.length === 0 && overspent.length === 0 && unpaidBills.length === 0 && (
            <p className="py-2">Every category landed exactly on its plan. Nothing to move.</p>
          )}
          {(freeLines.length > 0 || unpaidBills.length > 0) && (
            <p className="py-2">
              {freeLines.length > 0
                ? <><strong className="num">{formatMoney(freeTotal)} is free to move.</strong> Everything else with money left stays where it is — it is still needed, building up for later, or already in a goal.</>
                : <>Nothing is free to move — every dollar left is still needed, building up for later, or already in a goal.</>}
              {unpaidBills.length > 0 && (
                <> Still due: {unpaidBills.map((b) => `${b.merchant} ${formatMoney(toCents(b.typicalAmount))} on ${dueLabel(b.nextExpectedDate)}`).join(", ")} — that money stays put.</>
              )}
            </p>
          )}
          {freeLines.map((l) => (
            <label key={l.id} className="flex min-h-14 items-center gap-3 border-b border-[var(--rule)] py-2">
              <input
                type="checkbox"
                aria-label={`Move what's left of ${l.name}`}
                checked={pickedIds.has(l.id)}
                onChange={(e) => togglePicked(l.id, e.target.checked)}
                className="size-6 shrink-0"
              />
              <span><strong>{l.name}</strong> has <span className="num">{formatMoney(l.left)}</span> left.</span>
            </label>
          ))}
          {freeLines.length > 0 && (dest ? (
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <label className="flex min-h-11 items-center gap-2">
                <span className="font-semibold">Send it to</span>
                <select
                  aria-label="Send the money to"
                  value={dest.id}
                  onChange={(e) => setDestId(e.target.value)}
                  className="min-h-11 rounded-lg bg-[var(--wash)] px-2"
                >
                  {goalLines.map((g) => (
                    <option key={g.id} value={g.id}>{g.name}</option>
                  ))}
                </select>
              </label>
              <Button look="main" disabled={pickedTotal <= 0} onClick={() => void movePicked()}>
                Move {formatMoney(pickedTotal)} to {dest.name}
              </Button>
            </div>
          ) : (
            <p className="mt-3 text-[var(--ink-2)]">There is no saving category to send it to, so it stays where it is.</p>
          ))}
          {overspent.map((l) => (
            <p key={l.id} className="border-b border-[var(--rule)] py-3">
              <strong>{l.name}</strong> went {formatMoney(-l.left)} over. Next month's plan already knows — no change is needed unless you want to cover it from the category page.
            </p>
          ))}
          <Button look="main" className="mt-5" onClick={() => { setStep(1); void runCheck(); }}>Continue</Button>
        </Section>
      )}

      {step === 1 && (
        <Section title="Check transfers">
          {checking && <p className="py-2">Checking every transfer pair…</p>}
          {check && check.problems.length === 0 && (
            <p className="py-2">Every transfer has both sides, and the pairs add up to zero across the months they span.</p>
          )}
          {check && check.problems.length > 0 && (
            <ul>
              {check.problems.map((problem) => (
                <li key={problem.pairId} className="border-b border-[var(--rule)] py-3">
                  <p className="text-[var(--over)]">{problem.reason}</p>
                  {problem.legs.map((leg) => (
                    <button key={leg.txnId} type="button" className="mt-1 block min-h-11 text-left" onClick={() => nav.go({ page: "transaction", id: leg.txnId })}>
                      <span className="font-semibold">{leg.merchant || "Transfer"}</span>{" "}
                      <span className="num">{formatMoney(leg.amountCents)}</span>
                      <span className="block text-sm text-[var(--ink-2)]">{shortDate(leg.date)} · {leg.accountName}</span>
                    </button>
                  ))}
                </li>
              ))}
            </ul>
          )}
          <Button look="main" className="mt-5" onClick={() => setStep(2)}>Continue</Button>
        </Section>
      )}

      {step === 2 && (
        <Section title="Goals">
          {goalLines.length === 0 && <p className="py-2">No saving categories this month.</p>}
          {goalLines.map((l) => (
            <div key={l.id} className="flex min-h-12 items-center justify-between border-b border-[var(--rule)]">
              <span>{l.name}</span>
              <span className="num">{formatMoney(l.spent)} saved of {formatMoney(l.available)} planned</span>
            </div>
          ))}
          <p className="mt-2 text-[var(--ink-2)]">If a saving line is short, the goal's own page shows the choices: save more, move the date, or add a lump sum.</p>
          <Button look="main" className="mt-5" onClick={() => setStep(3)}>Continue</Button>
        </Section>
      )}

      {step === 3 && (
        <Section title="Recurring">
          {unpaidBills.length === 0 && <p className="py-2">Every tracked recurring charge is marked paid or has a payment recorded.</p>}
          {unpaidBills.map((r) => (
            <div key={r.recurringId} className="flex min-h-12 items-center justify-between gap-3 border-b border-[var(--rule)]">
              <span>{r.merchant}</span>
              <Button onClick={() => void act(() => api.markBillPaid({ billId: r.recurringId }), { undoToast: `${r.merchant} marked as paid.`, optimistic: (d) => patchMarkBillPaid(d, r.recurringId, today) })}>Mark paid</Button>
            </div>
          ))}
          <Button look="main" className="mt-5" onClick={() => setStep(4)}>Continue</Button>
        </Section>
      )}

      {step === 4 && (
        <Section title={`${monthName(month)} is closed`}>
          <p>
            Nothing is locked — you can still change {monthName(month)} later, and every change is written down in Settings, under Activity.
            Money left in a category with rollover on is already counted in next month.
          </p>
          <p className="num mt-3">
            Moves recorded this month: {data.moves.filter((mv) => mv.effectiveMonth === month && mv.status === "applied").length}.
            Net moved: {formatMoney(data.moves.filter((mv) => mv.effectiveMonth === month && mv.status === "applied").reduce((s, mv) => s + Math.abs(toCents(mv.amount)), 0))}.
          </p>
          <div className="mt-5 flex gap-3">
            <Button look="main" onClick={() => nav.go({ page: "budget" })}>Back to the budget</Button>
            <TextButton onClick={() => nav.go({ page: "reports" })}>See the reports</TextButton>
          </div>
        </Section>
      )}
    </>
  );
}
