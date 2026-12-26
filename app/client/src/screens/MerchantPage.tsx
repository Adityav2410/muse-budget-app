import { useMemo, useState } from "react";
import { PageHeader, ShopCircle } from "../design";
import { useData, useMonth, useAct } from "../data";
import { useNav } from "../nav";
import { Button, Section } from "../ui";
import { CategoryPicker } from "../pickers";
import { Sheet } from "../ui";
import { formatMoney, toCents } from "../money";
import { addMonths, monthLabel } from "../say";
import { ChartFrame } from "../chart-readout";
import { api } from "../api";
import { txnLabel } from "./Transactions";

const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** A shop's page (C63, from the Stitch "Shop page"): this month,
 *  the monthly average and this year up top; a 12-month bar chart;
 *  and the purchases of the selected month first — clicking a bar
 *  changes the month, and "Show all months" shows everything.
 *  Months are written out in full ("December 2026"). The same layout
 *  serves a category page. */
export function MerchantPage({ name, month: monthProp }: { name: string; month?: string }) {
  const data = useData();
  const { month: globalMonth, today } = useMonth();
  const nav = useNav();
  const act = useAct();
  const [pickOpen, setPickOpen] = useState(false);
  const anchor = monthProp ?? globalMonth;
  const [selected, setSelected] = useState(anchor);
  const [showAll, setShowAll] = useState(false);

  const rows = useMemo(
    () => data.transactions
      .filter((t) => t.merchant.toLowerCase() === name.toLowerCase() && !t.deletedAt)
      .sort((a, b) => b.date.localeCompare(a.date)),
    [data, name],
  );
  const spentRows = useMemo(() => rows.filter((t) => t.amount > 0), [rows]);

  // The 12 months ending at the anchor month.
  const months12 = useMemo(() => {
    const out: string[] = [];
    for (let i = 11; i >= 0; i--) out.push(addMonths(anchor, -i));
    return out;
  }, [anchor]);
  const byMonth = useMemo(() => {
    const map = new Map<string, { cents: number; count: number }>();
    for (const t of spentRows) {
      const m = t.date.slice(0, 7);
      const cur = map.get(m) ?? { cents: 0, count: 0 };
      cur.cents += toCents(t.amount);
      cur.count += 1;
      map.set(m, cur);
    }
    return map;
  }, [spentRows]);
  const windowTotal = months12.reduce((s, m) => s + (byMonth.get(m)?.cents ?? 0), 0);
  const monthlyAvg = Math.round(windowTotal / 12);
  const yearTotal = spentRows
    .filter((t) => t.date.slice(0, 4) === anchor.slice(0, 4))
    .reduce((s, t) => s + toCents(t.amount), 0);
  const sel = byMonth.get(selected) ?? { cents: 0, count: 0 };
  const maxBar = Math.max(1, ...months12.map((m) => byMonth.get(m)?.cents ?? 0));

  const mapping = data.merchants.find((m) => m.merchant.toLowerCase() === name.toLowerCase());
  const defaultName = mapping?.defaultCategory || null;

  const shown = showAll ? spentRows : spentRows.filter((t) => t.date.slice(0, 7) === selected);
  const dayText = (date: string) =>
    new Date(`${date}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" });

  return (
    <>
      <PageHeader onBack={nav.back}>
        <span className="flex min-w-0 items-center gap-3">
          <ShopCircle name={name} size={40} />
          <span className="truncate">{name}</span>
        </span>
      </PageHeader>

      <section className="card mt-4 p-4 min-[900px]:mt-5 min-[900px]:p-5" aria-label={`Spending at ${name}`}>
        <div className="grid grid-cols-3 gap-3">
          <div>
            <p className="t-label-sm text-on-surface-muted">{selected === today.slice(0, 7) ? "This month" : monthLabel(selected)}</p>
            <p className="t-headline-md num text-on-surface">{formatMoney(sel.cents)}</p>
            <p className="t-body-sm text-on-surface-subtle">{sel.count} {sel.count === 1 ? "purchase" : "purchases"}</p>
          </div>
          <div>
            <p className="t-label-sm text-on-surface-muted">Monthly average</p>
            <p className="t-headline-md num text-on-surface">{formatMoney(monthlyAvg)}</p>
            <p className="t-body-sm text-on-surface-subtle">last 12 months</p>
          </div>
          <div>
            <p className="t-label-sm text-on-surface-muted">This year</p>
            <p className="t-headline-md num text-on-surface">{formatMoney(yearTotal)}</p>
            <p className="t-body-sm text-on-surface-subtle">{anchor.slice(0, 4)}</p>
          </div>
        </div>

        <div className="mt-4">
          <div className="flex items-baseline justify-between gap-2">
            <h2 className="t-title text-on-surface">Spending by month</h2>
            <span className="t-body-sm num text-on-surface-muted">Average {formatMoney(monthlyAvg)} / mo</span>
          </div>
          <div className="relative mt-2">
            {/* C130: the shared readout — what was spent that month,
                how many purchases, and how it compares with the
                monthly average the dashed line draws. A shop has no
                budget of its own, so the average is its yardstick. */}
            <ChartFrame
              readouts={months12.map((m) => {
                const v = byMonth.get(m)?.cents ?? 0;
                const count = byMonth.get(m)?.count ?? 0;
                const diff = v - monthlyAvg;
                return {
                  title: monthLabel(m),
                  lines: [
                    { label: "Spent", value: formatMoney(v), bold: true },
                    { label: "Purchases", value: String(count) },
                    { label: "Monthly average", value: formatMoney(monthlyAvg), sub: v === 0 ? undefined : diff === 0 ? "the same" : diff > 0 ? `${formatMoney(diff)} over` : `${formatMoney(-diff)} under` },
                  ],
                  note: m === today.slice(0, 7) ? "so far" : undefined,
                };
              })}
              label={`Spending at ${name} by month`}
              xPctFor={(i) => ((i + 0.5) / 12) * 100}
            >
              {(active) => (
              <>
            {/* The average, drawn across the bars as a dashed line. */}
            <span
              aria-hidden
              className="absolute right-0 left-0 border-t border-dashed border-on-surface-subtle"
              style={{ bottom: `${(monthlyAvg / maxBar) * 100}%`, height: 0 }}
            />
            <div className="flex h-32 items-end gap-1.5" role="group" aria-label={`Spending at ${name} by month`}>
              {months12.map((m, mi) => {
                const v = byMonth.get(m)?.cents ?? 0;
                const isSel = m === selected;
                return (
                  <button
                    key={m}
                    type="button"
                    onClick={() => { setSelected(m); setShowAll(false); }}
                    aria-pressed={isSel}
                    aria-label={`${monthLabel(m)}: ${formatMoney(v)}${isSel ? ", selected" : ""}`}
                    className="flex min-w-0 flex-1 flex-col items-center gap-1"
                  >
                    <span className="t-label-sm num text-on-surface-muted">{v > 0 ? formatMoney(v) : ""}</span>
                    <span
                      className={`block w-full rounded-t-sm ${isSel ? "bg-primary" : "bg-primary/45 hover:bg-primary/70"}`}
                      style={{ height: `${Math.max(2, (v / maxBar) * 84)}px`, outline: active === mi ? "2px solid var(--primary)" : undefined, outlineOffset: 1 }}
                    />
                    <span className={`t-label-sm ${isSel ? "font-bold text-on-surface" : "text-on-surface-subtle"}`}>
                      {MONTH_SHORT[Number(m.slice(5, 7)) - 1]}
                    </span>
                  </button>
                );
              })}
            </div>
              </>
              )}
            </ChartFrame>
          </div>
        </div>
      </section>

      <section className="card mt-4 p-4 min-[900px]:p-5" aria-label="Purchases">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="t-title text-on-surface">
            {showAll ? "All purchases" : `${monthLabel(selected)}, ${sel.count} ${sel.count === 1 ? "purchase" : "purchases"}`}
          </h2>
          <Button onClick={() => setShowAll((v) => !v)}>{showAll ? "Show one month" : "Show all months"}</Button>
        </div>
        {shown.length === 0 ? (
          <p className="t-body py-3 text-on-surface-muted">Nothing from {name} in {monthLabel(selected)}.</p>
        ) : (
          <div className="mt-1 divide-y divide-outline-variant">
            {shown.slice(0, 60).map((t) => (
              <button
                key={t.txnId}
                type="button"
                onClick={() => nav.go({ page: "transaction", id: t.txnId })}
                className="flex min-h-12 w-full items-center justify-between gap-3 py-2 text-left"
              >
                <span className="min-w-0">
                  <span className="t-body block truncate text-on-surface">{t.category || txnLabel(t)}</span>
                  <span className="t-body-sm block text-on-surface-muted">{dayText(t.date)} · {t.accountName}</span>
                </span>
                <span className="num t-body shrink-0 font-semibold text-on-surface">{formatMoney(toCents(t.amount), { cents: true })}</span>
              </button>
            ))}
          </div>
        )}
        {shown.length > 60 && <p className="t-body-sm mt-2 text-on-surface-muted">Showing the newest 60 of {shown.length}.</p>}
      </section>

      <Section title="Usual category">
        <div className="flex min-h-12 items-center justify-between gap-3">
          <span>{defaultName ? <>Filed under <strong>{defaultName}</strong> by default.</> : "No usual category set."}</span>
          <Button onClick={() => setPickOpen(true)}>{defaultName ? "Change" : "Set one"}</Button>
        </div>
        {defaultName && (
          <Button
            look="danger"
            onClick={() => void act(() => api.forgetMerchant({ merchant: name }), { toast: `No usual category for ${name} anymore.` })}
          >
            Forget it
          </Button>
        )}
      </Section>

      <Sheet title={`Usual category for ${name}`} open={pickOpen} onClose={() => setPickOpen(false)}>
        <CategoryPicker
          value={mapping?.defaultCategory ? data.categories.find((c) => c.name === mapping.defaultCategory)?.categoryId ?? null : null}
          onPick={(c) => {
            void act(() => api.saveMerchantDefault({ merchant: name, categoryId: c.categoryId }), {
              toast: `${name} will be filed under ${c.name}.`,
            }).then((r) => { if (r) setPickOpen(false); });
          }}
        />
      </Sheet>
    </>
  );
}
