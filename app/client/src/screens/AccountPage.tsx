import { useMemo, useState } from "react";
import { ArrowLeft, Upload } from "lucide-react";
import { useData, useMonth, useAct } from "../data";
import { useNav } from "../nav";
import { useElementWidth } from "../ui";
import { OutlineButton, PrimaryButton } from "../design";
import { formatMoney, formatMoneyCcy, toCents } from "../money";
import { shortDate, whenText } from "../say";
import { ChartFrame, type Readout } from "../chart-readout";
import { accountGroupOf, balanceAsOfDate, mainCurrencyOf, shareOf } from "../adapter";
import { patchRemoveSnapshot, patchSetEnded } from "../optimistic";
import { api } from "../api";
import { txnLabel } from "./Transactions";
import { UpdateValueSheet } from "./AccountForms";

export function AccountPage({ id }: { id: string }) {
  const data = useData();
  const { today } = useMonth();
  const nav = useNav();
  const act = useAct();
  const [balanceOpen, setBalanceOpen] = useState(false);
  const [correctLine, setCorrectLine] = useState<{ date: string; cents: number; note: string } | null>(null);
  const [endedDate, setEndedDate] = useState(today);
  const a = data.accounts.find((x) => x.accountId === id);
  const recent = useMemo(
    () => data.transactions.filter((t) => t.accountId === id && !t.deletedAt).sort((x, y) => y.date.localeCompare(x.date)).slice(0, 15),
    [data, id],
  );
  const history = useMemo(
    () => data.balanceSnapshots.filter((s) => s.accountId === id).sort((x, y) => y.date.localeCompare(x.date)).slice(0, 12),
    [data, id],
  );
  // The balance chart's points (C70): every snapshot, oldest first,
  // with today's balance as the last point when it is newer than the
  // newest snapshot.
  const chartPoints = useMemo(() => {
    const asc = data.balanceSnapshots
      .filter((s) => s.accountId === id)
      .sort((x, y) => x.date.localeCompare(y.date))
      .map((s) => ({ date: s.date, cents: toCents(s.balance) }));
    if (a?.currentBalance != null) {
      const nowCents = toCents(a.currentBalance);
      const lastPt = asc[asc.length - 1];
      if (!lastPt || lastPt.date < today) asc.push({ date: today, cents: nowCents });
      else if (lastPt.date === today) lastPt.cents = nowCents;
    }
    return asc;
  }, [data, id, a, today]);
  const heldGoals = useMemo(
    () => data.goalAccounts.filter((l) => l.accountId === id)
      .map((l) => ({ link: l, goal: data.goals.find((g) => g.goalId === l.goalId) }))
      .filter((x) => x.goal),
    [data, id],
  );

  if (!a) {
    return (
      <>
        <button type="button" onClick={nav.back} className="t-label inline-flex min-h-9 items-center gap-1 rounded-control border border-outline-variant bg-surface px-2.5 py-1.5 text-on-surface-muted transition-colors hover:bg-surface-subtle hover:text-on-surface">
          <ArrowLeft size={17} aria-hidden /> Accounts
        </button>
        <p className="t-body mt-6 text-on-surface">That account isn&apos;t here.</p>
      </>
    );
  }

  const isThing = ["property", "vehicles", "gold", "valuables"].includes(accountGroupOf(a));
  const loanOnIt = a.loanLinkId ? data.accounts.find((x) => x.accountId === a.loanLinkId) : undefined;

  const removeLine = async (date: string) => {
    await act(() => api.removeBalanceSnapshot({ accountId: id, date }), {
      optimistic: (d) => patchRemoveSnapshot(d, { accountId: id, date }),
      undoToast: `Removed the ${whenText(date, today)} value from ${a.name}.`,
    });
  };

  const setEnded = async (endedOn: string) => {
    await act(() => api.setAccountEnded({ accountId: id, endedOn }), {
      optimistic: (d) => patchSetEnded(d, { accountId: id, endedOn }),
      undoToast: endedOn ? `${a.name} leaves net worth from ${whenText(endedOn, today)}.` : `${a.name} is back.`,
    });
  };

  const subtitle = [
    a.institution,
    a.last4 ? `••${a.last4}` : "",
    a.acctType,
    a.ingestionMode === "plaid" ? "updates on its own" : "updated by hand or by statement",
  ].filter(Boolean).join(" · ");
  const balanceCents = a.currentBalance != null ? toCents(a.currentBalance) : null;

  return (
    <>
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <button type="button" onClick={nav.back} className="t-label inline-flex min-h-9 shrink-0 items-center gap-1 rounded-control border border-outline-variant bg-surface px-2.5 py-1.5 text-on-surface-muted transition-colors hover:bg-surface-subtle hover:text-on-surface">
            <ArrowLeft size={17} aria-hidden /> Accounts
          </button>
          <h1 className="t-headline-lg min-w-0 truncate text-on-surface">{a.name}</h1>
        </div>
        {a.ingestionMode !== "plaid" && (
          <PrimaryButton onClick={() => { setCorrectLine(null); setBalanceOpen(true); }}>{isThing ? "Update value" : "Update balance"}</PrimaryButton>
        )}
      </header>
      <p className="t-body-sm mt-1 truncate text-on-surface-subtle">{subtitle}</p>

      {/* Balance headline */}
      <article className="card mt-4 flex flex-col gap-1 p-4 min-[900px]:mt-5 min-[900px]:p-5">
        <p className="t-body text-on-surface-muted">Balance</p>
        <span className={`t-display num ${balanceCents === null || balanceCents === 0 ? "text-on-surface-subtle" : "text-on-surface"}`}>
          {balanceCents != null ? formatMoneyCcy(balanceCents, a.currency || mainCurrencyOf(data)) : "No balance yet"}
        </span>
        <p className="t-body-sm text-on-surface-muted">
          {balanceAsOfDate(a) ? `Balance as of ${whenText(balanceAsOfDate(a), today)}.` : ""}
          {a.creditLimit != null ? ` Limit ${formatMoneyCcy(toCents(a.creditLimit), a.currency || mainCurrencyOf(data))}.` : ""}
          {a.endedOn ? ` Gone from ${whenText(a.endedOn, today)} — it no longer counts in net worth.` : ""}
        </p>
      </article>

      <div className="mt-3 flex flex-col gap-3 min-[900px]:mt-5 min-[900px]:grid min-[900px]:grid-cols-12 min-[900px]:items-start min-[900px]:gap-5">
        <div className="flex min-w-0 flex-col gap-3 min-[900px]:col-span-7 min-[900px]:gap-5">
          {/* Recent activity */}
          <article className="card flex flex-col gap-3 p-4 min-[900px]:p-5">
            <h2 className="t-title text-on-surface">Recent activity</h2>
            {recent.length === 0 ? (
              <p className="t-body text-on-surface-muted">Nothing yet.</p>
            ) : (
              <div className="divide-y divide-outline-variant">
                {recent.map((t) => {
                  const cents = toCents(t.amount);
                  return (
                    <button
                      key={t.txnId}
                      type="button"
                      onClick={() => nav.go({ page: "transaction", id: t.txnId })}
                      className="-mx-2 flex min-h-12 w-[calc(100%+1rem)] items-center gap-3 rounded-control px-2 py-2 text-left transition-colors hover:bg-surface-subtle"
                    >
                      <span className="t-body-strong min-w-0 flex-1 truncate text-on-surface">{txnLabel(t)}</span>
                      <span className="t-body-sm min-w-0 max-w-[52%] truncate text-on-surface-muted">
                        {shortDate(t.date)} · {t.category || "No category yet"}
                      </span>
                      <span className={`t-body-strong num shrink-0 ${cents === 0 ? "text-on-surface-subtle" : "text-on-surface"}`}>
                        {formatMoney(-cents, { plus: true, cents: true })}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </article>

          {history.length > 0 && (
            <article className="card flex flex-col gap-3 p-4 min-[900px]:p-5">
              <h2 className="t-title text-on-surface">Balance history</h2>
              {chartPoints.length >= 2 && <AccountBalanceChart points={chartPoints} currency={a.currency || mainCurrencyOf(data)} />}
              <div className="divide-y divide-outline-variant">
                {history.map((s) => {
                  const cents = toCents(s.balance);
                  const ccy = a.currency || mainCurrencyOf(data);
                  return (
                    <div key={s.date} className="flex min-h-11 flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2">
                      <span className="min-w-0">
                        <span className="t-body block text-on-surface">{whenText(s.date, today)}</span>
                        {s.note && <span className="t-body-sm block truncate text-on-surface-muted">{s.note}</span>}
                      </span>
                      <span className="flex shrink-0 items-center gap-2">
                        <span className={`t-body num ${cents === 0 ? "text-on-surface-subtle" : "text-on-surface"}`}>{formatMoneyCcy(cents, ccy)}</span>
                        <button
                          type="button"
                          aria-label={`Correct the ${whenText(s.date, today)} value`}
                          onClick={() => { setCorrectLine({ date: s.date, cents, note: s.note }); setBalanceOpen(true); }}
                          className="t-label-sm min-h-9 rounded-control px-2 text-primary hover:underline"
                        >
                          Correct
                        </button>
                        <button
                          type="button"
                          aria-label={`Remove the ${whenText(s.date, today)} value`}
                          onClick={() => void removeLine(s.date)}
                          className="t-label-sm min-h-9 rounded-control px-2 text-error hover:underline"
                        >
                          Remove
                        </button>
                      </span>
                    </div>
                  );
                })}
              </div>
            </article>
          )}
        </div>

        <div className="flex min-w-0 flex-col gap-3 min-[900px]:col-span-5 min-[900px]:gap-5">
          {/* Details (C133): where it is, whose share, the loan on it,
              what was paid. The country is what the person said —
              never guessed from the currency. */}
          <article className="card flex flex-col p-4 min-[900px]:p-5">
            <h2 className="t-title text-on-surface">Details</h2>
            <dl className="flex flex-col divide-y divide-outline-variant">
              <div className="flex min-h-10 items-center justify-between gap-3 py-1.5">
                <dt className="t-body text-on-surface-muted">Where it is</dt>
                <dd className="t-body text-on-surface">{a.country || "Not set"}</dd>
              </div>
              <div className="flex min-h-10 items-center justify-between gap-3 py-1.5">
                <dt className="t-body text-on-surface-muted">Currency</dt>
                <dd className="t-body text-on-surface">{a.currency || mainCurrencyOf(data)}</dd>
              </div>
              {a.owner && (
                <div className="flex min-h-10 items-center justify-between gap-3 py-1.5">
                  <dt className="t-body text-on-surface-muted">Whose it is</dt>
                  <dd className="t-body text-on-surface">{a.owner}</dd>
                </div>
              )}
              {shareOf(a) < 1 && (
                <div className="flex min-h-10 items-center justify-between gap-3 py-1.5">
                  <dt className="t-body text-on-surface-muted">Your share</dt>
                  <dd className="t-body num text-on-surface">{Math.round(shareOf(a) * 100)}%</dd>
                </div>
              )}
              {loanOnIt && (
                <div className="flex min-h-10 items-center justify-between gap-3 py-1.5">
                  <dt className="t-body text-on-surface-muted">Loan on it</dt>
                  <dd className="t-body text-on-surface">{loanOnIt.name}</dd>
                </div>
              )}
              {a.paidAmount != null && (
                <div className="flex min-h-10 items-center justify-between gap-3 py-1.5">
                  <dt className="t-body text-on-surface-muted">Paid</dt>
                  <dd className="t-body num text-on-surface">
                    {formatMoneyCcy(toCents(a.paidAmount), a.currency || mainCurrencyOf(data))}
                    {a.paidDate ? ` · ${whenText(a.paidDate, today)}` : ""}
                  </dd>
                </div>
              )}
            </dl>
          </article>

          {/* In the budget: the two switches. Things you own are never
              in the budget (C133 point 9), so they get no switch. */}
          <article className="card flex flex-col p-4 min-[900px]:p-5">
            <h2 className="t-title text-on-surface">In the budget</h2>
            {isThing ? (
              <p className="t-body pt-2 text-on-surface-muted">Things you own are never in the budget — they only count in net worth.</p>
            ) : (
            <label className="flex min-h-12 items-center justify-between gap-3 pt-2">
              <span className="t-body text-on-surface">
                Show in budget
                <span className="t-body-sm block font-normal text-on-surface-muted">
                  {a.showInBudget ? "Purchases here count in the budget." : "Purchases here don't count in the budget."}
                </span>
              </span>
              <input
                type="checkbox"
                checked={a.showInBudget}
                onChange={(e) => void act(() => api.setAccountBudget({ accountId: id, show: e.target.checked }), {
                  toast: e.target.checked ? `${a.name} is in the budget.` : `${a.name} is out of the budget.`,
                })}
                className="size-6 shrink-0"
              />
            </label>
            )}
            <label className="flex min-h-12 items-center justify-between gap-3 border-t border-outline-variant pt-2">
              <span className="t-body text-on-surface">
                Count in net worth
                <span className="t-body-sm block font-normal text-on-surface-muted">
                  {a.hideFromNetWorth ? "Left out of the net worth total." : "Counts in the net worth total."}
                </span>
              </span>
              <input
                type="checkbox"
                checked={!a.hideFromNetWorth}
                onChange={(e) => void act(() => api.setAccountNetWorth({ accountId: id, include: e.target.checked }), {
                  toast: e.target.checked ? `${a.name} counts in net worth.` : `${a.name} is out of net worth.`,
                })}
                className="size-6 shrink-0"
              />
            </label>
          </article>

          {/* Sold or gone (C133 point 3): leaves net worth from the
              date; its past stays. */}
          <article className="card flex flex-col gap-3 p-4 min-[900px]:p-5">
            <h2 className="t-title text-on-surface">{isThing ? "No longer have this" : "Closed or gone"}</h2>
            {a.endedOn ? (
              <>
                <p className="t-body text-on-surface-muted">
                  {a.name} left net worth on {whenText(a.endedOn, today)}. Its earlier values still count in the past.
                </p>
                <div>
                  <OutlineButton onClick={() => void setEnded("")}>Bring it back</OutlineButton>
                </div>
              </>
            ) : (
              <>
                <p className="t-body text-on-surface-muted">
                  Sold it, closed it, or it&apos;s gone? Say from when — it leaves net worth from that date, and its past stays.
                </p>
                <div className="flex flex-wrap items-end gap-2.5">
                  <label className="block">
                    <span className="t-label text-on-surface">Gone from</span>
                    <input
                      aria-label="Gone from date"
                      type="date"
                      max={today}
                      value={endedDate}
                      onChange={(e) => setEndedDate(e.target.value)}
                      className="t-body mt-1 min-h-11 rounded-control border border-outline-variant bg-surface px-2 text-on-surface outline-none focus:border-primary"
                    />
                  </label>
                  <OutlineButton onClick={() => { if (endedDate && endedDate <= today) void setEnded(endedDate); }}>
                    I no longer have this
                  </OutlineButton>
                </div>
              </>
            )}
          </article>

          {a.ingestionMode !== "plaid" && (
            <article className="card flex flex-col gap-3 p-4 min-[900px]:p-5">
              <h2 className="t-title text-on-surface">Update the balance</h2>
              <p className="t-body text-on-surface-muted">Bring in a statement and let it set the balance for you — or type the balance with “Update balance” at the top.</p>
              <div className="flex flex-wrap gap-2.5">
                <OutlineButton onClick={() => nav.go({ page: "import" })}>
                  <Upload size={18} aria-hidden className="text-on-surface-muted" />
                  Bring in a statement
                </OutlineButton>
              </div>
            </article>
          )}

          {heldGoals.length > 0 && (
            <article className="card flex flex-col gap-3 p-4 min-[900px]:p-5">
              <h2 className="t-title text-on-surface">Goals held here</h2>
              <div className="divide-y divide-outline-variant">
                {heldGoals.map(({ link, goal }) => (
                  <button
                    key={link.goalId}
                    type="button"
                    onClick={() => nav.go({ page: "goal", id: link.goalId })}
                    className="-mx-2 flex min-h-12 w-[calc(100%+1rem)] items-center justify-between gap-3 rounded-control px-2 py-2.5 text-left transition-colors hover:bg-surface-subtle"
                  >
                    <span className="t-body-strong text-on-surface">{goal!.name}</span>
                    <span className="t-body-sm text-on-surface-muted">{link.mode === "whole" ? "whole balance" : "part of the balance"}</span>
                  </button>
                ))}
              </div>
            </article>
          )}
        </div>
      </div>

      <UpdateValueSheet
        account={a}
        open={balanceOpen}
        onClose={() => { setBalanceOpen(false); setCorrectLine(null); }}
        preset={correctLine}
      />
    </>
  );
}

/** The account's balance over time (C70): one point per balance
 *  snapshot, plus today's balance. Drawn for the width it gets so the
 *  date labels stay 11px at every size (the C52 rule). */
function AccountBalanceChart({ points, currency }: { points: { date: string; cents: number }[]; currency: string }) {
  const [wrapRef, width] = useElementWidth<HTMLDivElement>(360);
  const W = width, H = 92, base = 74;
  const values = points.map((p) => p.cents);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = Math.max(1, max - min);
  const x = (i: number) => (points.length > 1 ? (i / (points.length - 1)) * W : 0);
  const yv = (v: number) => 8 + (1 - (v - min) / span) * (base - 14);
  const line = points.map((p, i) => `${i === 0 ? "M" : "L"} ${x(i).toFixed(1)} ${yv(p.cents).toFixed(1)}`).join(" ");
  const first = points[0]!;
  const last = points[points.length - 1]!;
  // C130: the shared readout — the balance on that day and its change
  // from the point before, in the account's own currency.
  const readouts: Readout[] = points.map((p, i) => {
    const prev = i > 0 ? points[i - 1] : undefined;
    const diff = prev ? p.cents - prev.cents : 0;
    return {
      title: `${shortDate(p.date)}, ${p.date.slice(0, 4)}`,
      lines: [{
        label: "Balance",
        value: formatMoneyCcy(p.cents, currency),
        sub: !prev ? undefined : diff === 0 ? "no change" : `${diff > 0 ? "+" : "−"}${formatMoneyCcy(Math.abs(diff), currency)}`,
      }],
    };
  });
  return (
    <div ref={wrapRef}>
      <ChartFrame readouts={readouts} label="Account balance over time">
        {(active) => (
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="block h-auto w-full overflow-visible"
        role="img"
        aria-label={`Balance over time: ${formatMoneyCcy(first.cents, currency)} on ${shortDate(first.date)}, ${formatMoneyCcy(last.cents, currency)} on ${shortDate(last.date)}`}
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
        <text x="0" y="90" fill="#73736E" fontSize="11" fontFamily="Lato, sans-serif">{shortDate(first.date)}</text>
        <text x={W} y="90" textAnchor="end" fill="#73736E" fontSize="11" fontFamily="Lato, sans-serif">{shortDate(last.date)}</text>
      </svg>
        )}
      </ChartFrame>
    </div>
  );
}
