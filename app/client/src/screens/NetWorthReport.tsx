import { useMemo, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { useData, useMonth } from "../data";
import { useElementWidth } from "../ui";
import { formatMoney, formatMoneyCcy, toCents } from "../money";
import {
  ACCOUNT_GROUPS, accountCounted, accountEndedBy, accountGroupOf, convertBetweenCents, convertCents,
  isDebtAccount, mainCurrencyOf, netWorthChangeBreakdown, netWorthForMonth, netWorthHistory,
  secondCurrencyOf, shareOf, type AppData, type ServerAccount,
} from "../adapter";
import { monthLabel } from "../say";
import { ChartFrame, type Readout } from "../chart-readout";

// ---------------------------------------------------------------------------
// Net worth (C133 point 5): the fifth Reports tab. Everything reads
// netWorthHistory — each thing's last dated value on or before the
// month, nothing guessed between values — so the year table and the
// chart always agree, and a month where a thing joins is marked
// ("House added") instead of looking like growth.
// ---------------------------------------------------------------------------

type NwRange = "1Y" | "3Y" | "5Y" | "All";
const RANGE_MONTHS: Record<NwRange, number | null> = { "1Y": 12, "3Y": 36, "5Y": 60, All: null };
type ComposeBy = "kind" | "country" | "currency" | "person";
const COMPOSE_LABEL: Record<ComposeBy, string> = { kind: "By kind", country: "By country", currency: "By currency", person: "By person" };

interface ComposeRow {
  key: string;
  label: string;
  /** Signed total in the main currency (debts negative). */
  cents: number;
  items: { account: ServerAccount; cents: number }[];
}

function composeRows(data: AppData, month: string, by: ComposeBy): ComposeRow[] {
  const main = mainCurrencyOf(data);
  const map = new Map<string, ComposeRow>();
  for (const a of data.accounts) {
    if (!a.active || !accountCounted(a) || a.currentBalance == null) continue;
    if (accountEndedBy(a, data.today)) continue;
    const converted = convertCents(data, toCents(a.currentBalance), a.currency || main, month);
    if (converted == null) continue;
    const shared = Math.round(converted * shareOf(a));
    const signed = isDebtAccount(a) ? -Math.abs(shared) : shared;
    let key = "";
    let label = "";
    if (by === "kind") {
      const g = ACCOUNT_GROUPS.find((x) => x.key === accountGroupOf(a))!;
      key = g.key; label = g.title;
    } else if (by === "country") {
      key = a.country || "not-set"; label = a.country || "Not set";
    } else if (by === "currency") {
      key = a.currency || main; label = key;
    } else {
      key = a.owner || "not-set"; label = a.owner || "Not set";
    }
    const row = map.get(key) ?? { key, label, cents: 0, items: [] };
    row.cents += signed;
    row.items.push({ account: a, cents: signed });
    map.set(key, row);
  }
  return [...map.values()].sort((x, y) => Math.abs(y.cents) - Math.abs(x.cents));
}

export function NetWorthReport() {
  const data = useData();
  const { month, today } = useMonth();
  const [range, setRange] = useState<NwRange>("All");
  const [by, setBy] = useState<ComposeBy>("kind");
  const [openRow, setOpenRow] = useState<string | null>(null);

  const main = mainCurrencyOf(data);
  const second = secondCurrencyOf(data);
  const nw = useMemo(() => netWorthForMonth(data, month), [data, month]);
  const totalCents = toCents(nw.total);
  const totalSecond = second ? convertBetweenCents(data, totalCents, main, second, month) : null;

  const history = useMemo(() => netWorthHistory(data, month), [data, month]);
  const rangePoints = useMemo(() => {
    const n = RANGE_MONTHS[range];
    if (n == null || history.length === 0) return history;
    const last = history[history.length - 1]!;
    const cutoffIdx = history.length - 1 - n;
    return history.filter((p, i) => i >= Math.max(0, cutoffIdx) || p === last);
  }, [history, range]);
  const first = rangePoints[0];
  const last = rangePoints[rangePoints.length - 1];
  const change = first && last && rangePoints.length > 1 ? last.totalCents - first.totalCents : null;
  const changePct = change != null && first && first.totalCents !== 0
    ? (change / Math.abs(first.totalCents)) * 100
    : null;
  const shorterThanRange = RANGE_MONTHS[range] != null && history.length > 0 && history.length - 1 < (RANGE_MONTHS[range] ?? 0);

  // The exchange-rate part of the change, from the saved monthly
  // rates (netWorthChangeBreakdown). No breakdown — a needed rate
  // missing, or only one currency in use — and the line stays out.
  const currenciesInUse = useMemo(
    () => new Set(data.accounts.filter((a) => a.active && a.currentBalance != null).map((a) => (a.currency || main).toUpperCase())),
    [data, main],
  );
  const fxLine = useMemo(() => {
    if (currenciesInUse.size < 2 || !first || !last || rangePoints.length < 2) return null;
    const bd = netWorthChangeBreakdown(data, month, { date: first.date }, { date: last.date });
    if (!bd || bd.fx === 0) return null;
    return bd.fx;
  }, [data, month, first, last, rangePoints, currenciesInUse]);

  const yearRows = useMemo(() => {
    const byYear = new Map<string, (typeof history)[number]>();
    for (const p of history) byYear.set(p.month.slice(0, 4), p);
    const rows = [...byYear.entries()].sort((a, b) => a[0].localeCompare(b[0]));
    return rows.map(([y, p], i) => {
      const prev = i > 0 ? rows[i - 1]![1] : undefined;
      const ch = prev ? p.totalCents - prev.totalCents : null;
      return {
        year: y, point: p, change: ch,
        pct: ch != null && prev && prev.totalCents !== 0 ? (ch / Math.abs(prev.totalCents)) * 100 : null,
        current: y === today.slice(0, 4),
      };
    });
  }, [history, today]);

  const composeOptions = useMemo(() => {
    const opts: ComposeBy[] = [];
    for (const b of ["kind", "country", "currency", "person"] as ComposeBy[]) {
      if (composeRows(data, month, b).length > 1) opts.push(b);
    }
    return opts;
  }, [data, month]);
  const effectiveBy = composeOptions.includes(by) ? by : (composeOptions[0] ?? "kind");
  const rows = useMemo(() => composeRows(data, month, effectiveBy), [data, month, effectiveBy]);

  const segCls = (active: boolean) =>
    `t-label-sm rounded-sm px-2.5 py-1.5 transition-colors ${active ? "bg-surface font-bold text-on-surface shadow-[0_1px_2px_rgba(24,24,23,0.04)]" : "text-on-surface-muted hover:text-on-surface"}`;

  return (
    <section className="card mt-4 flex flex-col gap-4 p-4 min-[900px]:mt-5 min-[900px]:p-5" aria-label="Net worth">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="t-body text-on-surface-muted">Net worth</p>
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <span className="t-display num text-on-surface">{formatMoneyCcy(totalCents, main)}</span>
            {second !== "" && totalSecond != null && (
              <span className="t-body num text-on-surface-muted">{formatMoneyCcy(totalSecond, second)} in {second}</span>
            )}
          </div>
          {change != null && (
            <p className="t-body-sm num mt-1 text-on-surface-muted">
              {formatMoney(change, { plus: true })}
              {changePct != null ? ` (${changePct >= 0 ? "+" : "−"}${Math.abs(changePct).toFixed(1)}%)` : ""} over the time shown
            </p>
          )}
          {fxLine != null && change != null && (
            <p className="t-body-sm num mt-1 text-on-surface-muted">
              Of this change, {formatMoney(fxLine, { plus: true })} came from exchange rates.
            </p>
          )}
          {nw.unpriced.map((u) => (
            <p key={u.currency} className="t-body-sm mt-1 text-on-surface-muted">
              {formatMoneyCcy(u.cents, u.currency)} in {u.currency} is not in the total — there is no exchange rate for {u.currency}.
            </p>
          ))}
        </div>
        <div className="inline-flex items-center rounded-control border border-outline-variant bg-surface-muted p-0.5" role="group" aria-label="Time range">
          {(Object.keys(RANGE_MONTHS) as NwRange[]).map((r) => (
            <button key={r} type="button" aria-pressed={range === r} onClick={() => setRange(r)} className={segCls(range === r)}>{r}</button>
          ))}
        </div>
      </header>

      {shorterThanRange && first && (
        <p className="t-body-sm text-on-surface-muted">History starts {monthLabel(first.month)} — there is less of it than the {range} range.</p>
      )}

      {rangePoints.length >= 2 ? (
        <NetWorthLine points={rangePoints} today={today} />
      ) : (
        <p className="t-body text-on-surface-muted">Not enough dated values yet to draw the line.</p>
      )}

      {yearRows.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[30rem] border-collapse" aria-label="Net worth by year">
            <thead>
              <tr className="border-b border-outline-variant text-left">
                {["Year", "Assets", "Debts", "Net worth", "Change", "%"].map((h, i) => (
                  <th key={h} scope="col" className={`t-label-sm py-1.5 pr-2 text-on-surface-muted ${i > 0 ? "text-right" : ""}`}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {yearRows.map((r) => (
                <tr key={r.year} className="border-b border-outline-variant last:border-b-0">
                  <td className="t-body py-2 pr-2 text-on-surface">{r.year}{r.current ? " (so far)" : ""}</td>
                  <td className="t-body num py-2 pr-2 text-right text-on-surface">{formatMoney(r.point.assetsCents)}</td>
                  <td className="t-body num py-2 pr-2 text-right text-on-surface">{r.point.debtsCents === 0 ? formatMoney(0) : `−${formatMoney(r.point.debtsCents)}`}</td>
                  <td className="t-body num py-2 pr-2 text-right font-bold text-on-surface">{formatMoney(r.point.totalCents)}</td>
                  <td className="t-body num py-2 pr-2 text-right text-on-surface">{r.change == null ? "—" : formatMoney(r.change, { plus: true })}</td>
                  <td className="t-body num py-2 text-right text-on-surface">{r.pct == null ? "—" : `${r.pct >= 0 ? "+" : "−"}${Math.abs(r.pct).toFixed(1)}%`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="flex flex-col gap-2 border-t border-outline-variant pt-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="t-title text-on-surface">What it is made of</h3>
          {composeOptions.length > 1 && (
            <div className="inline-flex items-center rounded-control border border-outline-variant bg-surface-muted p-0.5" role="group" aria-label="Group net worth by">
              {composeOptions.map((b) => (
                <button key={b} type="button" aria-pressed={effectiveBy === b} onClick={() => setBy(b)} className={segCls(effectiveBy === b)}>{COMPOSE_LABEL[b]}</button>
              ))}
            </div>
          )}
        </div>
        <div className="divide-y divide-outline-variant">
          {rows.map((r) => {
            const sharePct = totalCents !== 0 ? Math.round((r.cents / totalCents) * 100) : 0;
            const open = openRow === r.key;
            return (
              <div key={r.key}>
                <button
                  type="button"
                  aria-expanded={open}
                  onClick={() => setOpenRow(open ? null : r.key)}
                  className="flex min-h-11 w-full items-center justify-between gap-3 py-2 text-left"
                >
                  <span className="t-body flex min-w-0 items-center gap-1.5 text-on-surface">
                    {open ? <ChevronDown size={16} aria-hidden className="shrink-0 text-on-surface-muted" /> : <ChevronRight size={16} aria-hidden className="shrink-0 text-on-surface-muted" />}
                    <span className="truncate">{r.label}</span>
                  </span>
                  <span className="t-body num shrink-0 text-on-surface">
                    {effectiveBy === "currency" && r.key !== main
                      ? formatMoneyCcy(r.items.reduce((s, i) => s + Math.round(toCents(i.account.currentBalance ?? 0) * shareOf(i.account)) * (isDebtAccount(i.account) ? -1 : 1), 0), r.key)
                      : formatMoney(r.cents)}
                    <span className="text-on-surface-subtle"> · {sharePct}%</span>
                  </span>
                </button>
                {open && (
                  <div className="pb-2 pl-6">
                    {r.items.map(({ account: a, cents }) => (
                      <div key={a.accountId} className="flex min-h-9 items-center justify-between gap-3 py-1">
                        <span className="t-body-sm min-w-0 truncate text-on-surface-muted">{a.name}</span>
                        <span className="t-body-sm num shrink-0 text-on-surface">
                          {formatMoneyCcy(Math.round(toCents(a.currentBalance ?? 0) * shareOf(a)), a.currency || main)}
                          {(a.currency || main) !== main && <span className="text-on-surface-subtle"> ({formatMoney(cents)})</span>}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
          {rows.length === 0 && <p className="t-body py-2 text-on-surface-muted">Nothing counted yet.</p>}
        </div>
      </div>
    </section>
  );
}

/** The history line with the C130 readout: total, assets, debts and
 *  the change from the point before, from the same history the year
 *  table reads — so the two always agree. A month where a thing
 *  joined says so in its readout ("House added"). */
function NetWorthLine({ points, today }: { points: ReturnType<typeof netWorthHistory>; today: string }) {
  const [wrapRef, width] = useElementWidth<HTMLDivElement>(720);
  const W = width, H = 170, base = 142, top = 12;
  const min = Math.min(...points.map((p) => p.totalCents));
  const max = Math.max(...points.map((p) => p.totalCents));
  const span = Math.max(1, max - min);
  const x = (i: number) => (points.length > 1 ? (i / (points.length - 1)) * W : 0);
  const y = (v: number) => top + (1 - (v - min) / span) * (base - top - 6);
  const line = points.map((p, i) => `${i === 0 ? "M" : "L"} ${x(i).toFixed(1)} ${y(p.totalCents).toFixed(1)}`).join(" ");
  const first = points[0]!;
  const last = points[points.length - 1]!;
  const ownedGroups = new Set(["property", "vehicles", "gold", "valuables"]);
  void ownedGroups;
  const readouts: Readout[] = points.map((p, i) => {
    const prev = i > 0 ? points[i - 1] : undefined;
    const diff = prev ? p.totalCents - prev.totalCents : 0;
    return {
      title: monthLabel(p.month),
      lines: [
        { label: "Net worth", value: formatMoney(p.totalCents), sub: !prev ? undefined : diff === 0 ? "no change" : `${diff > 0 ? "+" : "−"}${formatMoney(Math.abs(diff))}`, bold: true },
        { label: "Assets", value: formatMoney(p.assetsCents) },
        { label: "Debts", value: p.debtsCents === 0 ? formatMoney(0) : `−${formatMoney(p.debtsCents)}` },
      ],
      note: p.added.length > 0 ? p.added.map((a) => a.label).join(", ") : (p.month === today.slice(0, 7) ? "so far" : undefined),
    };
  });
  const labelIdx = [...new Set([0, Math.round((points.length - 1) / 2), points.length - 1])];
  return (
    <div ref={wrapRef}>
      <ChartFrame readouts={readouts} label="Net worth by month">
        {(active) => (
          <svg
            viewBox={`0 0 ${W} ${H}`}
            className="block h-auto w-full overflow-visible"
            role="img"
            aria-label={`Net worth from ${formatMoney(first.totalCents)} in ${monthLabel(first.month)} to ${formatMoney(last.totalCents)} in ${monthLabel(last.month)}`}
          >
            {[24, 82, 142].map((yy) => <line key={yy} x1="0" y1={yy} x2={W} y2={yy} stroke="#E6E6E2" strokeWidth="1" />)}
            <path d={`${line} L ${W} ${base} L 0 ${base} Z`} fill="#E6F2ED" stroke="none" />
            <path d={line} fill="none" stroke="#0F6B4F" strokeWidth="2.25" strokeLinecap="round" strokeLinejoin="round" />
            {points.map((p, i) => p.added.length > 0 && i > 0 ? (
              <g key={p.month}>
                <line x1={x(i)} y1={top} x2={x(i)} y2={base} stroke="#B45309" strokeWidth="1.5" strokeDasharray="4 3" />
                <text x={x(i)} y={Math.max(11, y(p.totalCents) - 10)} fill="#92400E" fontSize="11" fontWeight="700" fontFamily="Lato, sans-serif" textAnchor="middle">
                  {p.added[0]!.label}
                </text>
              </g>
            ) : null)}
            {active !== null && points[active] && (
              <>
                <line x1={x(active)} y1={top} x2={x(active)} y2={base} stroke="#0F6B4F" strokeWidth="1" opacity="0.45" />
                <circle cx={x(active)} cy={y(points[active]!.totalCents)} r="6" fill="#0F6B4F" stroke="#FFFFFF" strokeWidth="2" />
              </>
            )}
            <circle cx={x(points.length - 1)} cy={y(last.totalCents)} r="4.5" fill="#0F6B4F" stroke="#FFFFFF" strokeWidth="2" />
            {labelIdx.map((i) => {
              const p = points[i]!;
              return (
                <text key={p.month} x={x(i)} y="162" fill="#73736E" fontSize="11" fontFamily="Lato, sans-serif" textAnchor={i === 0 ? "start" : i === points.length - 1 ? "end" : "middle"}>
                  {monthLabel(p.month)}
                </text>
              );
            })}
          </svg>
        )}
      </ChartFrame>
    </div>
  );
}
