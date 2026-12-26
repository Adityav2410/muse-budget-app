import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, Plus, Trash2 } from "lucide-react";
import { useData, useMonth, useAct } from "../data";
import { useNav } from "../nav";
import { PageHeader, Pill, PrimaryButton } from "../design";
import { Button, Sheet } from "../ui";
import { formatMoney, formatMoneyCcy, toCents } from "../money";
import { incomeSources, kindOf, type AppData } from "../adapter";
import { monthLabel, shortDate } from "../say";
import { addMonths } from "../say";
import { api } from "../api";
import { patchSetting } from "../optimistic";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "@space/server/actions";
const FIELDS = actionFields<typeof Actions>();
import {
  PAYSLIP_TYPES, costCategorizedCents, countSavingOn, countedVsArrived, evenedPreview, extraMonthsInYear, isEvenedOut, matchDeposits,
  monthIncome, paydaysBetween, paydaysInYear, placementOutcomes, payslipProblem, payslipTypeOf,
  savingLinesCents, savingPerPaycheckCents, scheduleSentence, takeHomeCents, yearIncome,
  type Deposit, type IncomeSource, type PaySchedule, type PayslipCounts, type Payer,
} from "../paychecks";

// Income (C95–C102, C105; screens from the Stitch "Income", "Paycheck
// setup" and "Income (Phone)" drawings, with the C101 corrections).
// Everything on this page reads the ONE shared paycheck function
// (paychecks.ts) — the same figures Budget, Bills, the forecast and
// Reports use.

/** Deposits that belong to the sources: bank rows of money in whose
 *  shop or category names the source. The demo's bank rows are the
 *  monthly lump sums, which matchDeposits' group rule handles. */
export function depositsForSources(data: AppData, sources: IncomeSource[]): Deposit[] {
  const catName = new Map(data.categories.map((c) => [c.categoryId, c.name]));
  const out: Deposit[] = [];
  for (const t of data.transactions) {
    if (t.deletedAt || t.isTransfer || t.amount >= 0) continue;
    const name = catName.get(t.categoryId) || t.merchant;
    const src = sources.find((s) => s.name === name || s.name === t.merchant);
    if (!src) continue;
    out.push({ id: t.txnId, date: t.date, amountCents: -toCents(t.amount), sourceId: src.id });
  }
  return out;
}

const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const diffText = (cents: number | null): string =>
  cents == null ? "not in yet" : cents === 0 ? "as planned" : `${formatMoney(Math.abs(cents))} ${cents > 0 ? "more" : "less"} than planned`;

async function saveSources(act: ReturnType<typeof useAct>, sources: IncomeSource[], toastText: string) {
  const value = JSON.stringify(sources);
  return act(() => api.saveSetting({ key: "paycheck_sources", value }), {
    optimistic: (d) => patchSetting(d, "paycheck_sources", value),
    undoToast: toastText,
    failText: "The paycheck setup",
  });
}

/** One source's month: planned, received and the difference, opening
 *  to its paydays (C99). Used on the Income page; Budget Month's
 *  Income group is the same figures in IncomeGroupCard below. */
function SourceMonthRows({ source, month }: { source: IncomeSource; month: string }) {
  const data = useData();
  const [open, setOpen] = useState(false);
  const [placeKind, setPlaceKind] = useState<Record<string, string>>({});
  const act = useAct();
  const sources = useMemo(() => incomeSources(data), [data]);
  const fig = useMemo(() => monthIncome([source], month), [source, month]);
  const f = fig.perSource[0]!;
  const matches = useMemo(() => {
    const checks = paydaysBetween(source, `${month}-01`, `${month}-31`);
    return matchDeposits(checks, depositsForSources(data, [source]));
  }, [data, source, month]);
  const received = matches.reduce((s, m) => s + (m.receivedCents ?? 0), 0);
  const planned = f.budgetCents - f.savingCents;
  const goals = data.goals.filter((g) => g.active);
  const annualCats = data.categories.filter((c) => c.active && kindOf(c) === "annual");
  // C120: where each of this source's placements stands — planned,
  // arrived, short or missing — from the one shared outcome function,
  // so this page and the goal totals always agree.
  const outcomes = useMemo(() => {
    const all = placementOutcomes(sources, depositsForSources(data, sources), data.today);
    return new Map(all.filter((o) => o.sourceId === source.id).map((o) => [o.date, o]));
  }, [data, sources, source]);

  const givePlace = async (date: string) => {
    const choice = placeKind[date] ?? "budget";
    const [kind, targetId] = choice.split(":") as ["goal" | "category" | "budget", string];
    const targetName = kind === "goal" ? goals.find((g) => g.goalId === targetId)?.name ?? ""
      : kind === "category" ? annualCats.find((c) => c.categoryId === targetId)?.name ?? "" : "";
    const paycheck = matches.find((m) => m.paycheck.date === date)?.paycheck;
    const amount = paycheck?.takeHomeCents ?? 0;
    const next = sources.map((s) => s.id !== source.id ? s : {
      ...s, placements: { ...s.placements, [date]: { kind, targetId: targetId ?? "", targetName, amountCents: amount } },
    });
    // One save, one Undo: the placement IS the move — the amount is
    // planned for the goal in that month, or added to that month's
    // budget for the category, from this same stored placement (the
    // calc layer reads it), so taking the placement back takes the
    // whole move back.
    const where = kind === "budget" ? "this month's budget" : targetName;
    const monthName = paycheck ? monthLabel(paycheck.budgetMonth) : monthLabel(month);
    await saveSources(act, next, `Planned ${formatMoney(amount)} for ${where} in ${monthName}.`);
  };

  const removePlace = async (date: string) => {
    const next = sources.map((s) => s.id !== source.id ? s : {
      ...s,
      placements: Object.fromEntries(Object.entries(s.placements).filter(([d]) => d !== date)),
    });
    await saveSources(act, next, `The extra paycheck's place was taken back.`);
  };

  const adjustPlace = async (date: string, cents: number) => {
    const current = source.placements[date];
    if (!current) return;
    const next = sources.map((s) => s.id !== source.id ? s : {
      ...s, placements: { ...s.placements, [date]: { ...current, amountCents: cents } },
    });
    await saveSources(act, next, `The plan now matches what arrived: ${formatMoney(cents)}.`);
  };

  return (
    <div className="border-t border-outline-variant first:border-t-0">
      <button
        type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)}
        aria-label={`${source.name} in ${monthLabel(month)}: planned ${formatMoney(planned)}, received ${formatMoney(received)}. ${open ? "Hide" : "Show"} the paydays`}
        className="flex min-h-12 w-full items-center justify-between gap-3 py-2 text-left"
      >
        <span className="flex min-w-0 items-center gap-2">
          {open ? <ChevronDown size={16} aria-hidden className="shrink-0 text-on-surface-muted" /> : <ChevronRight size={16} aria-hidden className="shrink-0 text-on-surface-muted" />}
          <span className="min-w-0">
            <span className="t-body-strong block truncate text-on-surface">{source.name}</span>
            <span className="t-body-sm block text-on-surface-muted">{scheduleSentence(source)} · {formatMoneyCcy(takeHomeCents(source), source.currency, { cents: true })} a paycheck</span>
          </span>
        </span>
        <span className="shrink-0 text-right">
          <span className="t-body num block text-on-surface">{formatMoney(planned)}</span>
          <span className="t-body-sm num block text-on-surface-muted">
            {received > 0 ? `received ${formatMoney(received)} · ${diffText(received - planned)}` : "nothing received yet"}
          </span>
        </span>
      </button>
      {open && (
        <div className="flex flex-col gap-1 pb-3 pl-6">
          {matches.map((m) => (
            <div key={m.paycheck.date} className="flex flex-col gap-1">
              <div className="flex min-h-7 items-center justify-between gap-3">
                <span className="t-body-sm text-on-surface">
                  {shortDate(m.paycheck.date)}
                  {m.paycheck.isExtra && <span className="ml-2"><Pill tone="warning">Extra paycheck</Pill></span>}
                  {m.paycheck.budgetMonth !== m.paycheck.date.slice(0, 7) && (
                    <span className="text-on-surface-muted"> · counts for {monthLabel(m.paycheck.budgetMonth)}</span>
                  )}
                </span>
                <span className="t-body-sm num text-on-surface">
                  {formatMoney(m.paycheck.takeHomeCents)}
                  {m.receivedCents != null && (
                    <span className="text-on-surface-muted"> · received {formatMoney(m.receivedCents)} · {diffText(m.differenceCents)}</span>
                  )}
                </span>
              </div>
              {m.paycheck.isExtra && source.extraMode === "separate" && (
                <div className="flex flex-wrap items-center gap-2 pb-1">
                  {source.placements[m.paycheck.date] ? (
                    (() => {
                      // C120: the placement did the move — and it
                      // stays a plan until the paycheck arrives.
                      const o = outcomes.get(m.paycheck.date);
                      const placement = source.placements[m.paycheck.date]!;
                      const where = placement.kind === "budget" ? "this month's budget" : placement.targetName;
                      const plannedCents = o?.plannedCents ?? placement.amountCents ?? m.paycheck.takeHomeCents;
                      if (!o || o.status === "planned") {
                        return (
                          <>
                            <p className="t-body-sm text-on-surface-muted">
                              Planned: {formatMoney(plannedCents)} for {where} in {monthLabel(m.paycheck.budgetMonth)}.
                              It counts once the paycheck arrives on {shortDate(m.paycheck.date)}.
                            </p>
                            <Button onClick={() => void removePlace(m.paycheck.date)}>Take it back</Button>
                          </>
                        );
                      }
                      if (o.status === "arrived") {
                        return (
                          <p className="t-body-sm text-on-surface-muted">
                            Arrived {shortDate(m.paycheck.date)} — {formatMoney(o.receivedCents ?? plannedCents)} counted once for {where}.
                          </p>
                        );
                      }
                      if (o.status === "short") {
                        return (
                          <>
                            <p className="t-body-sm text-on-surface" role="alert">
                              This paycheck came in {formatMoney(o.receivedCents ?? 0)} — {formatMoney(plannedCents - (o.receivedCents ?? 0))} less
                              than the {formatMoney(plannedCents)} planned for {where}. Only {formatMoney(o.receivedCents ?? 0)} can go there.
                              Plan that instead, or take the plan back?
                            </p>
                            <Button onClick={() => void adjustPlace(m.paycheck.date, o.receivedCents ?? 0)}>Plan {formatMoney(o.receivedCents ?? 0)} instead</Button>
                            <Button onClick={() => void removePlace(m.paycheck.date)}>Take the plan back</Button>
                          </>
                        );
                      }
                      return (
                        <>
                          <p className="t-body-sm text-on-surface" role="alert">
                            This paycheck hasn&apos;t arrived — {formatMoney(plannedCents)} is planned for {where}, but money that
                            didn&apos;t arrive isn&apos;t counted there. If it is still on its way, leave the plan here;
                            if it isn&apos;t coming, take the plan back.
                          </p>
                          <Button onClick={() => void removePlace(m.paycheck.date)}>Take the plan back</Button>
                        </>
                      );
                    })()
                  ) : (
                    <>
                      <span className="t-body-sm text-on-surface-muted">Extra paycheck, {formatMoney(m.paycheck.takeHomeCents)} on {shortDate(m.paycheck.date)} — give it a place and the amount is planned there at once:</span>
                      <select
                        aria-label={`Give the extra paycheck on ${shortDate(m.paycheck.date)} a place`}
                        value={placeKind[m.paycheck.date] ?? "budget"}
                        onChange={(e) => setPlaceKind((p) => ({ ...p, [m.paycheck.date]: e.target.value }))}
                        className="t-body-sm min-h-9 rounded-control border border-outline bg-surface px-2 text-on-surface"
                      >
                        <option value="budget">This month's budget</option>
                        {goals.map((g) => <option key={g.goalId} value={`goal:${g.goalId}`}>Goal: {g.name}</option>)}
                        {annualCats.map((c) => <option key={c.categoryId} value={`category:${c.categoryId}`}>{c.name} (Non-Monthly/Annual)</option>)}
                      </select>
                      <Button onClick={() => void givePlace(m.paycheck.date)}>Give it a place</Button>
                    </>
                  )}
                </div>
              )}
            </div>
          ))}
          {matches.length === 0 && <p className="t-body-sm text-on-surface-muted">No paydays this month — this source is paid on a schedule that skips it, or it varies.</p>}
        </div>
      )}
    </div>
  );
}

/** Budget Month's Income group (C99): one line per source — planned,
 *  received, difference — opening to its paydays. Rendered at the top
 *  of the Budget screen when income sources are set up. */
export function IncomeGroupCard({ month }: { month: string }) {
  const data = useData();
  const nav = useNav();
  const { today } = useMonth();
  const sources = useMemo(() => incomeSources(data), [data]);
  if (sources.length === 0) return null;
  const fig = monthIncome(sources, month);
  // C139: an evened-out paycheck's counting runs ahead of or behind
  // the real paydays — say so plainly, on Budget as on Home.
  const evenedLines = sources.filter((s) => isEvenedOut(s)).map((s) => ({ s, diff: countedVsArrived(s, today) }));
  return (
    <section className="card px-4 py-3 min-[900px]:px-5" aria-label={`Income in ${monthLabel(month)}`}>
      <div className="flex items-center justify-between gap-3">
        <h2 className="t-title text-on-surface">Income</h2>
        <button type="button" onClick={() => nav.go({ page: "income", setup: true })} className="t-label text-primary hover:underline">
          Paycheck setup
        </button>
      </div>
      <p className="t-body-sm text-on-surface-muted">
        {/* C124: the saving is ON TOP of the take-home, not part of
            it — the sentence adds up: total = take-home + saved. */}
        {formatMoney(fig.budgetCents)} income: {formatMoney(fig.takeHomeCents)} take-home
        {fig.savingCents > 0 && <> + {formatMoney(fig.savingCents)} saved from paychecks</>}
        {" "}· {formatMoney(fig.arrivingCents)} really arrives in the bank.
      </p>
      {evenedLines.map(({ s, diff }) => (
        <p key={s.id} className="t-body-sm text-on-surface-muted">
          {s.name}&apos;s pay is evened out over the year — so far the budget is {diff === 0 ? "exactly even with the real paydays" : `${formatMoney(Math.abs(diff))} ${diff > 0 ? "ahead of" : "behind"} the real paydays`}.
        </p>
      ))}
      <div className="mt-1 flex flex-col">
        {sources.map((s) => <SourceMonthRows key={s.id} source={s} month={month} />)}
      </div>
    </section>
  );
}

/** "By month" (C101, corrected): the normal part of every month's bar
 *  is the same height for the same pay — the extra paycheck sits ON
 *  TOP of March's and August's bars, never inside them. */
function ByMonthChart({ sources, year }: { sources: IncomeSource[]; year: number }) {
  const rows = useMemo(() => Array.from({ length: 12 }, (_, i) => {
    const month = `${year}-${String(i + 1).padStart(2, "0")}`;
    let normal = 0;
    let extra = 0;
    for (const s of sources) {
      for (const p of paydaysInYear(s, year).filter((x) => x.date.startsWith(month))) {
        if (p.isExtra) extra += p.takeHomeCents; else normal += p.takeHomeCents;
      }
    }
    return { month, normal, extra };
  }), [sources, year]);
  const max = Math.max(1, ...rows.map((r) => r.normal + r.extra));
  return (
    <section className="card px-4 py-3 min-[900px]:px-5" aria-label={`Pay by month in ${year}`}>
      <h2 className="t-title text-on-surface">By month — {year}</h2>
      <p className="t-body-sm text-on-surface-muted">Money really arriving. In a month with an extra paycheck, the normal pay is the lower part and the extra paycheck sits on top.</p>
      <div className="mt-3 flex h-36 items-end gap-1.5" role="img" aria-label={rows.map((r) => `${MONTH_SHORT[Number(r.month.slice(5, 7)) - 1]}: ${formatMoney(r.normal + r.extra)}${r.extra ? `, including an extra paycheck of ${formatMoney(r.extra)}` : ""}`).join("; ")}>
        {rows.map((r) => (
          <div key={r.month} className="flex min-w-0 flex-1 flex-col items-center gap-1">
            <span className="t-label-sm num hidden text-on-surface-muted min-[900px]:block">{formatMoney(r.normal + r.extra)}</span>
            <div className="flex w-full flex-col justify-end" style={{ height: "96px" }}>
              {r.extra > 0 && <div className="w-full rounded-t-sm bg-warning" style={{ height: `${Math.max(4, (r.extra / max) * 96)}px` }} />}
              <div className={`w-full bg-primary ${r.extra ? "" : "rounded-t-sm"}`} style={{ height: `${Math.max(4, (r.normal / max) * 96)}px` }} />
            </div>
            <span className="t-label-sm text-on-surface-subtle">{MONTH_SHORT[Number(r.month.slice(5, 7)) - 1]}</span>
          </div>
        ))}
      </div>
    </section>
  );
}

/** Saving's "From paychecks" (C105): the saving lines by their payslip
 *  names, and the C98 switch per source (on by default once amounts
 *  are filled in — C102). */
function FromPaychecks({ sources, month }: { sources: IncomeSource[]; month: string }) {
  const data = useData();
  const act = useAct();
  const all = useMemo(() => incomeSources(data), [data]);
  const withSaving = sources.filter((s) => s.lines.some((l) => l.counts === "saving"));
  if (withSaving.length === 0) return null;
  // C123: the linked account is named from THIS household's own
  // payslip — the first saving line's name ("401(k)" on a US payslip,
  // "Provident Fund (EPF)" on Ravi's) — never a hard-coded US name,
  // which told the India household about a 401(k) it does not have.
  const linkedName = withSaving
    .flatMap((s) => s.lines.filter((l) => l.counts === "saving").map((l) => l.name))[0] ?? "paycheck saving";
  const toggle = async (s: IncomeSource, on: boolean) => {
    const next = all.map((x) => x.id === s.id ? { ...x, countSaving: on } : x);
    await saveSources(act, next, on ? "Paycheck saving counts as income and as saving." : "Paycheck saving no longer counts in the budget.");
  };
  return (
    <section className="card px-4 py-3 min-[900px]:px-5" aria-label="From paychecks">
      <h2 className="t-title text-on-surface">From paychecks</h2>
      <p className="t-body-sm text-on-surface-muted">
        Saving taken out of the paycheck before it arrives. Counted as income and as saving, the same amount on both
        sides, so Left to assign does not change. It is never shown as arriving in Checking,
        {` and a linked ${linkedName} account's own balance is never counted twice.`}
      </p>
      <div className="mt-2 flex flex-col gap-3">
        {withSaving.map((s) => {
          const on = countSavingOn(s);
          const perMonth = monthIncome([s], month).savingCents;
          return (
            <div key={s.id} className="border-t border-outline-variant pt-2 first:border-t-0 first:pt-0">
              <div className="flex items-center justify-between gap-3">
                <span className="t-body-strong text-on-surface">{s.name}</span>
                <label className="flex items-center gap-2">
                  <span className="t-body-sm text-on-surface-muted">Count as income and as saving</span>
                  <input
                    type="checkbox" role="switch" aria-checked={on}
                    aria-label={`Count ${s.name}'s paycheck saving as income and as saving`}
                    checked={on} onChange={(e) => void toggle(s, e.target.checked)} className="size-5"
                  />
                </label>
              </div>
              <div className="mt-1 flex flex-col">
                {s.lines.filter((l) => l.counts === "saving").map((l) => (
                  <div key={l.id} className="flex min-h-7 items-center justify-between gap-3">
                    <span className="t-body-sm min-w-0 text-on-surface">{l.name}{l.payer === "employer" ? <span className="text-on-surface-muted"> · employer</span> : null}</span>
                    <span className="t-body-sm num shrink-0 whitespace-nowrap text-on-surface">{formatMoneyCcy(l.amountCents, s.currency, { cents: true })} a paycheck</span>
                  </div>
                ))}
              </div>
              <p className="t-body-sm text-on-surface-muted">
                {on ? `${formatMoney(perMonth)} this month, on both sides.` : `Off — ${formatMoney(savingLinesCents(s))} a paycheck stays out of the budget.`}
              </p>
            </div>
          );
        })}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Paycheck setup (C101): the panel updates its preview — number of
// paychecks, months with three, and the monthly figure for each extra
// choice — as soon as the schedule, date or amount changes.
// ---------------------------------------------------------------------------

const CURRENCIES = ["USD", "INR", "EUR", "GBP", "CAD", "AUD", "JPY"];
const COUNTS_LABEL: Record<PayslipCounts, string> = {
  tax: "Tax — not in the budget",
  saving: "Saving — income and saving",
  cost: "Cost — out of the paycheck",
  none: "Not counted — for the record",
};
/** The short word on a payslip line's chip (C124). */
const CHIP_LABEL: Record<PayslipCounts, string> = {
  tax: "Tax", saving: "Saving", cost: "Cost", none: "Not counted",
};
const CHIP_CLS: Record<PayslipCounts, string> = {
  tax: "bg-surface-muted text-on-surface-muted",
  saving: "bg-primary-container text-on-primary-container",
  cost: "bg-warning-container text-on-warning-container",
  none: "bg-surface-muted text-on-surface-subtle",
};

function SourceEditor({ source, year, onChange }: { source: IncomeSource; year: number; onChange: (s: IncomeSource) => void }) {
  const data = useData();
  const sch = source.schedule;
  const problem = payslipProblem(source);
  const preview = useMemo(() => {
    const checks = paydaysInYear(source, year);
    const extras = extraMonthsInYear(source, year);
    return { count: checks.length, extras };
  }, [source, year]);

  const setSchedule = (s: PaySchedule) => onChange({ ...source, schedule: s });
  const setLine = (id: string, patch: Partial<IncomeSource["lines"][number]>) =>
    onChange({ ...source, lines: source.lines.map((l) => l.id === id ? { ...l, ...patch } : l) });
  const applyType = (typeId: IncomeSource["payslipType"]) => {
    const t = payslipTypeOf(typeId);
    const byName = new Map(source.lines.map((l) => [l.name, l.amountCents]));
    onChange({
      ...source, payslipType: typeId,
      lines: t.lines.map((l) => ({ ...l, amountCents: byName.get(l.name) ?? 0 })),
    });
  };
  const expenseCats = data.categories.filter((c) => c.active && kindOf(c) !== "income" && kindOf(c) !== "transfer" && kindOf(c) !== "saving");
  // C124: a payslip line is one row (name, chip, amount); tapping it
  // opens its details here, in place of the list.
  const [editLineId, setEditLineId] = useState<string | null>(null);
  const editingLine = source.lines.find((l) => l.id === editLineId) ?? null;

  return (
    <div className="flex flex-col gap-3">
      <div className="grid gap-3 min-[900px]:grid-cols-2">
        <label className="flex flex-col gap-1">
          <span className="t-label text-on-surface">Name</span>
          <input {...FIELDS.saveCategory.name} aria-label="Source name" value={source.name} onChange={(e) => onChange({ ...source, name: e.target.value })} className="t-body min-h-11 rounded-control border border-outline bg-surface px-3 text-on-surface" />
        </label>
        <label className="flex flex-col gap-1">
          <span className="t-label text-on-surface">Paid by</span>
          <input aria-label="Employer" value={source.employer} onChange={(e) => onChange({ ...source, employer: e.target.value })} className="t-body min-h-11 rounded-control border border-outline bg-surface px-3 text-on-surface" />
        </label>
        <div className="flex flex-col gap-1">
          <span className="t-label text-on-surface">Payslip type</span>
          {/* The types as chips, as the setup screens draw them. The
              type only fills in the usual lines — it never works out
              tax (C105). */}
          <div role="group" aria-label="Payslip type" className="flex flex-wrap gap-1.5">
            {PAYSLIP_TYPES.map((t) => (
              <button
                key={t.id}
                type="button"
                aria-pressed={source.payslipType === t.id}
                onClick={() => applyType(t.id)}
                className={`t-label-sm min-h-9 rounded-full border px-3.5 ${source.payslipType === t.id ? "border-primary bg-primary-container text-on-primary-container" : "border-outline-variant bg-surface text-on-surface-muted"}`}
              >
                {t.name}
              </button>
            ))}
          </div>
        </div>
        <label className="flex flex-col gap-1">
          <span className="t-label text-on-surface">Currency</span>
          <select aria-label="Currency" value={source.currency} onChange={(e) => onChange({ ...source, currency: e.target.value })} className="t-body min-h-11 rounded-control border border-outline bg-surface px-3 text-on-surface">
            {CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="t-label text-on-surface">Gross pay (a paycheck)</span>
          <input aria-label="Gross pay per paycheck" inputMode="decimal" value={source.grossCents / 100} onChange={(e) => onChange({ ...source, grossCents: Math.round((Number(e.target.value) || 0) * 100) })} className="t-body num min-h-11 rounded-control border border-outline bg-surface px-3 text-on-surface" />
        </label>
        <p className="t-body flex items-end pb-1 text-on-surface">
          Take-home: <span className="num ml-1 font-bold">{formatMoneyCcy(takeHomeCents(source), source.currency, { cents: true })}</span>
          <span className="t-body-sm ml-2 text-on-surface-muted">gross minus the lines you pay</span>
        </p>
      </div>
      {problem && <p className="t-body-sm rounded-control bg-error-container px-3 py-2 text-on-error-container">{problem}</p>}

      <fieldset className="flex flex-col gap-2">
        <legend className="t-label text-on-surface">How often</legend>
        <select
          aria-label="Pay schedule" value={sch.kind}
          onChange={(e) => {
            const k = e.target.value;
            if (k === "weekly") setSchedule({ kind: "weekly", anchorDate: "2026-12-25" });
            else if (k === "biweekly") setSchedule({ kind: "biweekly", lastPayday: "2026-12-22" });
            else if (k === "semimonthly") setSchedule({ kind: "semimonthly", day1: 15, day2: "last", weekendToFriday: true });
            else if (k === "monthly") setSchedule({ kind: "monthly", day: "last", weekendToFriday: true });
            else setSchedule({ kind: "varies" });
          }}
          className="t-body min-h-11 rounded-control border border-outline bg-surface px-3 text-on-surface"
        >
          <option value="weekly">Every week</option>
          <option value="biweekly">Every 2 weeks</option>
          <option value="semimonthly">Twice a month</option>
          <option value="monthly">Once a month</option>
          <option value="varies">It varies</option>
        </select>
        {sch.kind === "weekly" && (
          <label className="flex flex-col gap-1">
            <span className="t-label text-on-surface">A payday you know</span>
            <input type="date" aria-label="A known payday" value={sch.anchorDate} onChange={(e) => setSchedule({ kind: "weekly", anchorDate: e.target.value })} className="t-body min-h-11 rounded-control border border-outline bg-surface px-3 text-on-surface" />
          </label>
        )}
        {sch.kind === "biweekly" && (
          <label className="flex flex-col gap-1">
            <span className="t-label text-on-surface">Last payday</span>
            <input type="date" aria-label="Last payday" value={sch.lastPayday} onChange={(e) => setSchedule({ kind: "biweekly", lastPayday: e.target.value })} className="t-body min-h-11 rounded-control border border-outline bg-surface px-3 text-on-surface" />
          </label>
        )}
        {sch.kind === "semimonthly" && (
          <div className="flex flex-wrap items-end gap-3">
            <label className="flex flex-col gap-1">
              <span className="t-label text-on-surface">First day</span>
              <input type="number" min={1} max={31} aria-label="First payday of the month" value={sch.day1} onChange={(e) => setSchedule({ ...sch, day1: Math.min(31, Math.max(1, Number(e.target.value) || 1)) })} className="t-body num min-h-11 w-24 rounded-control border border-outline bg-surface px-3 text-on-surface" />
            </label>
            <label className="flex flex-col gap-1">
              <span className="t-label text-on-surface">Second day (31 = last day)</span>
              <input type="number" min={1} max={31} aria-label="Second payday of the month" value={sch.day2 === "last" ? 31 : sch.day2} onChange={(e) => { const v = Number(e.target.value) || 31; setSchedule({ ...sch, day2: v >= 31 ? "last" : v }); }} className="t-body num min-h-11 w-24 rounded-control border border-outline bg-surface px-3 text-on-surface" />
            </label>
            <label className="flex min-h-11 items-center gap-2">
              <input type="checkbox" aria-label="Move a weekend payday to the Friday before" checked={sch.weekendToFriday} onChange={(e) => setSchedule({ ...sch, weekendToFriday: e.target.checked })} className="size-5" />
              <span className="t-body text-on-surface">A payday on a weekend moves to the Friday before</span>
            </label>
          </div>
        )}
        {sch.kind === "monthly" && (
          <div className="flex flex-wrap items-end gap-3">
            <label className="flex flex-col gap-1">
              <span className="t-label text-on-surface">Day (31 = last day)</span>
              <input type="number" min={1} max={31} aria-label="Payday of the month" value={sch.day === "last" ? 31 : sch.day} onChange={(e) => { const v = Number(e.target.value) || 31; setSchedule({ ...sch, day: v >= 31 ? "last" : v }); }} className="t-body num min-h-11 w-24 rounded-control border border-outline bg-surface px-3 text-on-surface" />
            </label>
            <label className="flex min-h-11 items-center gap-2">
              <input type="checkbox" aria-label="Move a weekend payday to the Friday before" checked={sch.weekendToFriday} onChange={(e) => setSchedule({ ...sch, weekendToFriday: e.target.checked })} className="size-5" />
              <span className="t-body text-on-surface">A payday on a weekend moves to the Friday before</span>
            </label>
          </div>
        )}
      </fieldset>

      {/* C139: the even-out choice lives here, per paycheck — and only
          for weekly / every-2-weeks pay, the schedules that have an
          extra paycheck at all. The figures under each choice come
          from the amount just typed and the year's REAL paydays. */}
      {(sch.kind === "weekly" || sch.kind === "biweekly") && (() => {
        const ev = evenedPreview(source, year);
        const evened = isEvenedOut(source);
        return (
          <fieldset className="flex flex-col gap-2">
            <legend className="t-label text-on-surface">How should this pay count in your budget?</legend>
            <label className="flex min-h-11 items-start gap-2">
              <input type="radio" name={`budget-mode-${source.id}`} aria-label="Keep the extra paycheck separate" checked={!evened}
                onChange={() => onChange({ ...source, budgetMode: "separate", extraMode: "separate" })} className="mt-1 size-5" />
              <span>
                <span className="t-body-strong block text-on-surface">Keep the extra paycheck separate</span>
                <span className="t-body-sm block text-on-surface-muted">
                  {formatMoneyCcy(ev.normalCents, source.currency, { cents: true })} in normal months
                  {ev.extraMonths.length > 0 && <>, {formatMoneyCcy(ev.extraMonthCents, source.currency, { cents: true })} in {ev.extraMonths.length} {ev.extraMonths.length === 1 ? "month" : "months"} of {year} — shown as an extra paycheck.</>}
                </span>
              </span>
            </label>
            <label className="flex min-h-11 items-start gap-2">
              <input type="radio" name={`budget-mode-${source.id}`} aria-label="Even it out over the year" checked={evened}
                onChange={() => onChange({ ...source, budgetMode: "evened", evenFromMonth: source.evenFromMonth ?? `${year}-${String(new Date().getMonth() + 1).padStart(2, "0")}`, extraMode: "spread" })} className="mt-1 size-5" />
              <span>
                <span className="t-body-strong block text-on-surface">Even it out over the year</span>
                <span className="t-body-sm block text-on-surface-muted">
                  {formatMoneyCcy(ev.evenedCents, source.currency, { cents: true })} every month — the year&apos;s {ev.paychecks} real paychecks shared over 12 months. The 401(k), Roth and HSA in the paycheck follow the same choice.
                </span>
              </span>
            </label>
          </fieldset>
        );
      })()}

      <div className="rounded-control bg-surface-subtle px-3 py-2" aria-live="polite">
        <p className="t-body text-on-surface">
          <span className="font-bold">{preview.count} paychecks in {year}</span>
          {preview.extras.length > 0 && <> · three paychecks in {preview.extras.map((m) => MONTH_SHORT[Number(m.slice(5, 7)) - 1]).join(" and ")}</>}
        </p>
        <p className="t-body-sm text-on-surface-muted">
          A normal month counts {formatMoneyCcy(monthIncome([{ ...source, budgetMode: "separate", extraMode: "separate" }], `${year}-02`).takeHomeCents, source.currency, { cents: true })} of take-home.
          {isEvenedOut(source) && <> Evened out, every month counts {formatMoneyCcy(evenedPreview(source, year).evenedCents, source.currency, { cents: true })}.</>}
        </p>
      </div>

      <fieldset className="flex flex-col gap-2">
        <legend className="t-label text-on-surface">What comes out of the paycheck</legend>
        <p className="t-body-sm text-on-surface-muted">The lines from the payslip — type the amounts from the payslip itself. Nothing here works out tax.</p>
        {editingLine ? (
          <div className="flex flex-col gap-3 rounded-control border border-outline-variant p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="t-label text-on-surface">{editingLine.name || "Line"}</span>
              <Button onClick={() => setEditLineId(null)}>Done</Button>
            </div>
            <label className="flex flex-col gap-1">
              <span className="t-label text-on-surface">Name</span>
              <input {...FIELDS.saveCategory.name} aria-label="Line name" value={editingLine.name} onChange={(e) => setLine(editingLine.id, { name: e.target.value })} className="t-body min-h-11 rounded-control border border-outline bg-surface px-3 text-on-surface" />
            </label>
            <label className="flex flex-col gap-1">
              <span className="t-label text-on-surface">Amount (a paycheck)</span>
              <input aria-label={`Amount for ${editingLine.name}`} inputMode="decimal" value={editingLine.amountCents / 100} onChange={(e) => setLine(editingLine.id, { amountCents: Math.round((Number(e.target.value) || 0) * 100) })} className="t-body num min-h-11 rounded-control border border-outline bg-surface px-3 text-on-surface" />
            </label>
            <label className="flex flex-col gap-1">
              <span className="t-label text-on-surface">Who pays it</span>
              <select aria-label={`Who pays ${editingLine.name}`} value={editingLine.payer} onChange={(e) => setLine(editingLine.id, { payer: e.target.value as Payer })} className="t-body min-h-11 rounded-control border border-outline bg-surface px-3 text-on-surface">
                <option value="you">You pay it</option>
                <option value="employer">Employer pays it</option>
              </select>
            </label>
            <label className="flex flex-col gap-1">
              <span className="t-label text-on-surface">How it counts</span>
              <select aria-label={`How ${editingLine.name} counts`} value={editingLine.counts} onChange={(e) => setLine(editingLine.id, { counts: e.target.value as PayslipCounts })} className="t-body min-h-11 rounded-control border border-outline bg-surface px-3 text-on-surface">
                {(Object.keys(COUNTS_LABEL) as PayslipCounts[]).map((k) => <option key={k} value={k}>{COUNTS_LABEL[k]}</option>)}
              </select>
            </label>
            {editingLine.counts === "cost" && (
              <label className="flex flex-col gap-1">
                <span className="t-label text-on-surface">Spending category</span>
                <select aria-label={`Spending category for ${editingLine.name}`} value={editingLine.categoryId ?? ""} onChange={(e) => setLine(editingLine.id, { categoryId: e.target.value || null })} className="t-body min-h-11 rounded-control border border-outline bg-surface px-3 text-on-surface">
                  <option value="">Not in the budget</option>
                  {expenseCats.map((c) => <option key={c.categoryId} value={c.categoryId}>{c.name}</option>)}
                </select>
              </label>
            )}
            <div>
              <Button
                look="danger"
                onClick={() => { onChange({ ...source, lines: source.lines.filter((x) => x.id !== editingLine.id) }); setEditLineId(null); }}
              >
                <Trash2 size={16} aria-hidden /> Remove this line
              </Button>
            </div>
          </div>
        ) : (
          <>
            {/* The setup screens group the lines the way a payslip
                does: what is taken out of your pay, then what your
                employer adds on top (C110). Each line is ONE row —
                name, a small chip for how it counts, the amount —
                and tapping it opens its details (C124). */}
            {([["you", "Taken out"], ["employer", "Added by employer"]] as [Payer, string][]).map(([payer, heading]) => {
              const group = source.lines.filter((l) => l.payer === payer);
              if (group.length === 0) return null;
              return (
                <div key={payer} className="flex flex-col">
                  <h3 className="t-label-sm mt-1 text-on-surface-muted">{heading}</h3>
                  {group.map((l) => (
                    <button
                      key={l.id}
                      type="button"
                      aria-label={`Edit the ${l.name} line`}
                      onClick={() => setEditLineId(l.id)}
                      className="flex min-h-11 w-full items-center gap-2 rounded-control px-1.5 text-left transition-colors hover:bg-surface-subtle"
                    >
                      <span className="t-body min-w-0 flex-1 truncate text-on-surface">{l.name}</span>
                      <span className={`t-label-sm shrink-0 rounded-full px-2 py-0.5 ${CHIP_CLS[l.counts]}`}>{CHIP_LABEL[l.counts]}</span>
                      <span className="t-body num shrink-0 whitespace-nowrap text-on-surface">{formatMoneyCcy(l.amountCents, source.currency, { cents: true })}</span>
                      <ChevronRight size={16} aria-hidden className="shrink-0 text-on-surface-muted" />
                    </button>
                  ))}
                </div>
              );
            })}
            <div className="flex flex-wrap items-center gap-2">
              <Button onClick={() => { const id = `line_${Date.now()}`; onChange({ ...source, lines: [...source.lines, { id, name: "New line", amountCents: 0, payer: "you", counts: "cost", categoryId: null }] }); setEditLineId(id); }}>
                <Plus size={16} aria-hidden /> Add a line
              </Button>
              {payslipTypeOf(source.payslipType).suggestions.map((name) => (
                <button
                  key={name} type="button"
                  aria-label={`Add the suggested line ${name}`}
                  onClick={() => onChange({ ...source, lines: [...source.lines, { id: `line_${Date.now()}_${name}`, name, amountCents: 0, payer: "you", counts: name === "FSA" || name === "Stock purchase plan" ? "saving" : "cost", categoryId: null }] })}
                  className="t-label-sm min-h-9 rounded-full border border-outline-variant bg-surface px-3 text-on-surface-muted"
                >
                  {name}
                </button>
              ))}
            </div>
          </>
        )}
      </fieldset>

      {/* The setup screens' three summary rows (C110): what lands in
          the bank, what the budget counts as income, and how much of
          the paycheck is saving — the same figures monthIncome gives
          every other screen, per paycheck, in the source's own
          currency. */}
      <div className="flex flex-col divide-y divide-outline-variant rounded-control border border-outline-variant" aria-label="Paycheck summary">
        {[
          ["Take-home", takeHomeCents(source)],
          ["Income in your budget", takeHomeCents(source) + savingPerPaycheckCents(source) + costCategorizedCents(source)],
          ["Saving from paycheck", savingPerPaycheckCents(source)],
        ].map(([label, cents]) => (
          <div key={label as string} className="flex min-h-10 items-center justify-between gap-3 px-3 py-1.5">
            <span className="t-body text-on-surface-muted">{label}</span>
            <span className="t-body-strong num text-on-surface">{formatMoneyCcy(cents as number, source.currency, { cents: true })}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function PaycheckSetup({ sources, year, setup }: { sources: IncomeSource[]; year: number; setup?: boolean }) {
  const act = useAct();
  const [draft, setDraft] = useState<IncomeSource[]>(sources);
  // C126: Budget's "Paycheck setup" link lands on THIS section, not
  // the top of the Income page — scroll it into view on arrival.
  const sectionRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (setup) sectionRef.current?.scrollIntoView({ block: "start" });
  }, [setup]);
  // C124: the Income page shows ONE ROW PER PERSON; tapping it opens
  // that person's setup as a sheet (the Stitch shape) — the long
  // form no longer lives inside the page.
  const [sheetId, setSheetId] = useState<string | null>(null);
  // C123: when the sources are a DIFFERENT household's (the demo
  // household switch swaps Alex+Sam for Ravi), the draft and any open
  // setup sheet belong to the old household — close the sheet and
  // start from the new household's sources, instead of leaving the
  // old household's setup open on screen. A save under the SAME
  // household keeps the same source ids, so it never triggers this.
  const sig = sources.map((s) => s.id).join("|");
  const [draftSig, setDraftSig] = useState(sig);
  if (sig !== draftSig) {
    setDraftSig(sig);
    setDraft(sources);
    setSheetId(null);
  }
  const dirty = JSON.stringify(draft) !== JSON.stringify(sources);
  const sheetSource = draft.find((s) => s.id === sheetId) ?? null;
  return (
    <section ref={sectionRef} className="card scroll-mt-4 px-4 py-3 min-[900px]:px-5" aria-label="Paycheck setup">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="t-title text-on-surface">Paycheck setup</h2>
        <div className="flex gap-2">
          <Button
            onClick={() => {
              const id = `src_${Date.now()}`;
              setDraft((d) => [...d, {
                id, name: "New income", employer: "", currency: "USD", payslipType: "takehome",
                grossCents: 0, lines: [], schedule: { kind: "varies" }, extraMode: "separate",
                countSaving: null, changes: [], placements: {},
              }]);
              setSheetId(id);
            }}
          >
            <Plus size={16} aria-hidden /> Add an income source
          </Button>
        </div>
      </div>
      <div className="mt-2 flex flex-col">
        {draft.map((s) => (
          <button
            key={s.id}
            type="button"
            aria-label={`Open ${s.name}'s paycheck setup`}
            onClick={() => setSheetId(s.id)}
            className="flex min-h-12 w-full items-center justify-between gap-3 border-t border-outline-variant py-2 text-left first:border-t-0"
          >
            <span className="min-w-0">
              <span className="t-body-strong block truncate text-on-surface">{s.name}</span>
              <span className="t-body-sm block text-on-surface-muted">{scheduleSentence(s)} · {formatMoneyCcy(takeHomeCents(s), s.currency, { cents: true })} take-home</span>
            </span>
            <ChevronRight size={17} aria-hidden className="shrink-0 text-on-surface-muted" />
          </button>
        ))}
        {draft.length === 0 && <p className="t-body text-on-surface-muted">No income sources yet. Add one to plan paydays, extra paychecks and what comes out of each paycheck.</p>}
      </div>
      <Sheet title={sheetSource ? `${sheetSource.name} — paycheck setup` : "Paycheck setup"} open={sheetSource !== null} onClose={() => setSheetId(null)}>
        {sheetSource && (
          <>
            <SourceEditor source={sheetSource} year={year} onChange={(next) => setDraft((d) => d.map((x) => x.id === sheetSource.id ? next : x))} />
            {/* C126: Save lives HERE, in the sheet where the editing
                happens, always visible at the bottom — it used to sit
                on the page behind the sheet, so a change could be made
                with no way to save it in sight. */}
            <div className="sticky bottom-0 -mx-1 mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-outline-variant bg-surface px-1 pt-3 pb-1">
              <p className="t-body-sm text-on-surface-muted" role="status">
                {dirty ? "Changes not saved yet — they count once you save." : "Everything here is saved."}
              </p>
              <PrimaryButton disabled={!dirty} onClick={() => void saveSources(act, draft, "Paycheck setup saved.")}>
                Save setup
              </PrimaryButton>
            </div>
          </>
        )}
      </Sheet>
    </section>
  );
}

export function Income({ setup }: { setup?: boolean }) {
  const data = useData();
  const nav = useNav();
  const { month, setMonth } = useMonth();
  const sources = useMemo(() => incomeSources(data), [data]);
  const year = Number(month.slice(0, 4));
  const fig = useMemo(() => monthIncome(sources, month), [sources, month]);
  const deposits = useMemo(() => depositsForSources(data, sources), [data, sources]);
  const allChecks = useMemo(() => sources.flatMap((s) => paydaysBetween(s, `${month}-01`, `${month}-31`)), [sources, month]);
  const received = useMemo(() => matchDeposits(allChecks, deposits).reduce((s, m) => s + (m.receivedCents ?? 0), 0), [allChecks, deposits]);
  const yearArriving = useMemo(() => sources.reduce((sum, s) => sum + yearIncome(s, year).arrivingCents, 0), [sources, year]);

  return (
    <>
      <PageHeader onBack={nav.back} right={
        // C134: the Planner's Income tab — plan the year like a sheet.
        <button type="button" onClick={() => nav.go({ page: "planner", tab: "income", year })}
          className="t-label inline-flex min-h-9 items-center gap-1.5 rounded-control border border-outline-variant bg-surface px-3 py-1.5 text-on-surface transition-colors hover:bg-surface-subtle">
          Plan income
        </button>
      }>
        Income
      </PageHeader>
      <div className="mt-4 flex flex-col gap-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="inline-flex items-center gap-1 rounded-control border border-outline-variant bg-surface px-1.5 py-1">
            <button type="button" aria-label="Previous month" onClick={() => setMonth(addMonths(month, -1))} className="flex h-7 w-7 items-center justify-center rounded-sm text-on-surface-muted hover:bg-surface-subtle">
              <ChevronLeft size={18} aria-hidden />
            </button>
            <span className="t-label num px-2 text-on-surface">{monthLabel(month)}</span>
            <button type="button" aria-label="Next month" onClick={() => setMonth(addMonths(month, 1))} className="flex h-7 w-7 items-center justify-center rounded-sm text-on-surface-muted hover:bg-surface-subtle">
              <ChevronRight size={18} aria-hidden />
            </button>
          </div>
          {sources.length > 0 && (
            <p className="t-body text-on-surface-muted">
              {/* C124: the same adding-up sentence as Budget's —
                  total income = take-home + saved from paychecks. */}
              {formatMoney(fig.budgetCents)} income: {formatMoney(fig.takeHomeCents)} take-home
              {fig.savingCents > 0 && <> + {formatMoney(fig.savingCents)} saved from paychecks</>}
              {" "}· {formatMoney(received)} received · {formatMoney(yearArriving)} arrives in {year}
            </p>
          )}
        </div>

        {sources.length === 0 ? (
          <section className="card px-4 py-4 min-[900px]:px-5">
            <h2 className="t-title text-on-surface">No income sources yet</h2>
            <p className="t-body mt-1 text-on-surface-muted">Set up a paycheck below and the budget will plan from its real paydays — every 2 weeks counted from the date, extra paychecks named instead of hidden.</p>
          </section>
        ) : (
          <>
            <section className="card px-4 py-3 min-[900px]:px-5" aria-label={`Income in ${monthLabel(month)}`}>
              <h2 className="t-title text-on-surface">{monthLabel(month)}</h2>
              <div className="mt-1 flex flex-col">
                {sources.map((s) => <SourceMonthRows key={s.id} source={s} month={month} />)}
              </div>
            </section>
            <ByMonthChart sources={sources} year={year} />
            <FromPaychecks sources={sources} month={month} />
          </>
        )}
        <PaycheckSetup sources={sources} year={year} setup={setup} />
      </div>
    </>
  );
}
