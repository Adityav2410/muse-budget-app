import { Fragment, useMemo, useState } from "react";
import { ChevronDown, ChevronLeft, Plus } from "lucide-react";
import { useData, useMonth, useAct } from "../data";
import { useNav } from "../nav";
import { AmountField, Button, Sheet, parseAmountInput } from "../ui";
import { CatTile, Pill, PrimaryButton, ViewBySwitch } from "../design";
import { groupIdOf, groupsOf, useViewBy } from "../groups";
import { formatMoney, isOver, summarizeMonth, toCents, type CategoryLine } from "../money";
import {
  allTxns, annualFigures, annualGroupYearCents, annualInfoOf, annualSuggestionExclusions, basePlannedCents,
  kindOf, monthCategories, plannedIncomeCents, spentByMonthCents,
} from "../adapter";
import {
  annualAutomaticSetAside, annualCatchUpNote, annualSchedule, annualSetAsideWarning, annualYearStats,
  findAnnualSuggestions, monthNameOf, type AnnualSuggestion,
} from "../annual";
import { itemDueState, toItem, type Item } from "../items";
import { patchNewCategory } from "../optimistic";
import { ItemListPanel } from "./ItemList";
import { api } from "../api";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "@space/server/actions";
const FIELDS = actionFields<typeof Actions>();

const STORED_KINDS = ["bill", "everyday", "irregular", "saving", "income", "transfer"] as const;
type StoredKind = (typeof STORED_KINDS)[number];
const storedKindOf = (kind: string): StoredKind =>
  STORED_KINDS.find((k) => k === kind) ?? "irregular";

/** The Non-Monthly/Annual page (phase 3; Annual and Non-monthly merged
 *  into this one group in C78). For a paid-once item, money set aside
 *  is NOT spent — Spent stays $0 until the bill is actually paid, the
 *  row reads "$500 of $1,000 saved" with a NEUTRAL "$500 to go" pill,
 *  and the group totals keep saved and spent as separate figures,
 *  never summed. Every category here is planned by the year or by the
 *  month (C75) and can hold a list of lines (C76), each line with its
 *  own due month and its own savings. */
export function Annual() {
  const data = useData();
  const { month, today } = useMonth();
  const nav = useNav();
  const act = useAct();
  const [addOpen, setAddOpen] = useState(false);
  const [ignored, setIgnored] = useState<Set<string>>(new Set());
  const [emailNote, setEmailNote] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  // C141: the Planner's categories by Type (as always) or by Group.
  const [viewBy, setViewBy] = useViewBy("planner");
  const monthNum = Number(month.slice(5, 7));
  const [selMonthNum, setSelMonthNum] = useState(monthNum);

  const txns = useMemo(() => allTxns(data), [data]);
  const year = month.slice(0, 4);

  // The month's category lines, for the in-place item lists (C76).
  const linesById = useMemo(() => {
    const cats = monthCategories(data, month, txns);
    const summary = summarizeMonth(cats, txns, plannedIncomeCents(data, month), month, today);
    return new Map<string, CategoryLine>(summary.lines.map((l) => [l.id, l]));
  }, [data, month, txns, today]);

  const allItems = useMemo(() => (data.items ?? []).map(toItem), [data]);
  const itemsByCategory = useMemo(() => {
    const map = new Map<string, Item[]>();
    for (const item of allItems) {
      const list = map.get(item.categoryId) ?? [];
      list.push(item);
      map.set(item.categoryId, list);
    }
    return map;
  }, [allItems]);

  /** A category's purchases in the shape the item maths reads. */
  const catTxns = useMemo(() => {
    const map = new Map<string, { merchant: string; amount: number; date: string }[]>();
    for (const t of data.transactions) {
      if (!t.categoryId || t.deletedAt) continue;
      const list = map.get(t.categoryId) ?? [];
      list.push({ merchant: t.merchant, amount: toCents(t.amount), date: t.date });
      map.set(t.categoryId, list);
    }
    return map;
  }, [data]);

  // The year-planned categories: figures from the one shared
  // annualFigures (C75), so a month-entered category's year is the sum
  // of its months here exactly as everywhere else.
  const items = useMemo(() => data.categories
    .filter((c) => c.active && annualInfoOf(c))
    .map((c) => {
      const fig = annualFigures(data, c, year, txns)!;
      const spentByMonth = spentByMonthCents(data, c.categoryId, year, txns);
      const stats = annualYearStats(fig.info, spentByMonth, monthNum);
      const catchUp = annualCatchUpNote(fig.info, spentByMonth, monthNum, (c2) => formatMoney(c2));
      const warning = annualSetAsideWarning(fig.info, spentByMonth, (c2) => formatMoney(c2));
      return { cat: c, info: fig.info, stats, plan: fig.plan, spentByMonth, catchUp, warning };
    })
    .sort((a, b) => (a.info.dueMonth ?? 99) - (b.info.dueMonth ?? 99) || a.cat.name.localeCompare(b.cat.name)),
  [data, txns, year, monthNum]);

  // The month-planned categories of the merged group (the old
  // Non-monthly): planned by the month, with the year shown as the sum
  // of the 12 months.
  const monthlyRows = useMemo(() => data.categories
    .filter((c) => c.active && !annualInfoOf(c) && kindOf(c) === "irregular")
    .map((c) => {
      const spentByMonth = spentByMonthCents(data, c.categoryId, year, txns);
      const months = Array.from({ length: 12 }, (_, i) => basePlannedCents(data, c.categoryId, `${year}-${String(i + 1).padStart(2, "0")}`));
      const yearlyCents = months.reduce((s, v) => s + v, 0);
      const spentYtd = spentByMonth.reduce((s, v) => s + v, 0);
      return {
        cat: c,
        monthlyCents: months[monthNum - 1] ?? 0,
        yearlyCents,
        spentYtd,
        leftForYear: yearlyCents - spentYtd,
        // C118.2: the months are uneven when they are not all the same
        // — then a single "/ mo" figure misleads, and the row leads
        // with the year instead.
        varies: months.some((v) => v !== months[0]),
      };
    })
    .sort((a, b) => a.cat.name.localeCompare(b.cat.name)),
  [data, txns, year, monthNum]);

  const groupCatIds = useMemo(
    () => new Set([...items.map((i) => i.cat.categoryId), ...monthlyRows.map((r) => r.cat.categoryId)]),
    [items, monthlyRows],
  );

  // C118.1: the group's year total comes from the ONE shared
  // function (adapter.annualGroupYearCents) the Budget Year view also
  // uses — the two pages can never disagree again.
  const totalYearly = useMemo(() => annualGroupYearCents(data, year, txns).total, [data, year, txns]);
  const totalMonthly = items.reduce((s, i) => s + (i.plan.allocations[monthNum - 1] ?? 0), 0)
    + monthlyRows.reduce((s, r) => s + r.monthlyCents, 0);
  // Separate totals, never added together (the owner's correction).
  // C123: the saved total also counts each due-month LINE's own
  // set-aside (itemDueState, from the one shared due-bill plan) when
  // its category is not itself a paid-once category — a line inside a
  // spent-through category like Car costs keeps its own savings
  // exactly as a standalone bill does, and the group's saved figure
  // says so. (Since C126 both follow the same twelve twelfths, so a
  // paid bill's set-aside rebuilds to $0 by December in both places.)
  const lineSaved = allItems.reduce((s, item) => {
    if (item.period !== "yearly" || item.dueMonth == null || !groupCatIds.has(item.categoryId)) return s;
    const host = items.find((i) => i.cat.categoryId === item.categoryId);
    if (host?.info.annualType === "once") return s;
    const st = itemDueState(item, catTxns.get(item.categoryId) ?? [], month);
    return s + (st?.savedCents ?? 0);
  }, 0);
  const totalSaved = items.filter((i) => i.info.annualType === "once").reduce((s, i) => s + i.stats.saved, 0) + lineSaved;
  const totalSpent = items.reduce((s, i) => s + i.stats.spentYtd, 0)
    + monthlyRows.reduce((s, r) => s + r.spentYtd, 0);
  const rowCount = items.length + monthlyRows.length;

  /** What's due in one month of the year: paid-once categories due
   *  then, and every list line with that due month (C76) — each with
   *  its own state, its savings kept separate from every other line's. */
  const dueInMonth = (m: number) => {
    const out: { key: string; name: string; detail: string; cents: number; state: string }[] = [];
    for (const { cat, info, spentByMonth } of items) {
      if (info.annualType !== "once" || info.dueMonth !== m) continue;
      const stats = annualYearStats(info, spentByMonth, Math.min(m, monthNum));
      const paidCents = spentByMonth[m - 1] ?? 0;
      out.push({
        key: `cat-${cat.categoryId}`,
        name: cat.name,
        detail: "Paid once a year",
        cents: info.yearlyCents,
        state: paidCents >= info.yearlyCents && info.yearlyCents > 0
          ? "Paid"
          : `${formatMoney(stats.saved)} of ${formatMoney(info.yearlyCents)} saved`,
      });
    }
    for (const item of allItems) {
      if (item.period !== "yearly" || item.dueMonth !== m || !groupCatIds.has(item.categoryId)) continue;
      const st = itemDueState(item, catTxns.get(item.categoryId) ?? [], month);
      if (!st) continue;
      const catName = data.categories.find((c) => c.categoryId === item.categoryId)?.name ?? "";
      out.push({
        key: `item-${item.itemId}`,
        name: item.name,
        detail: catName,
        cents: item.amountCents,
        state: st.paid ? "Paid" : `${formatMoney(st.savedCents)} of ${formatMoney(item.amountCents)} saved`,
      });
    }
    return out;
  };

  // "Found for you" (C66): only a shop that charged about once a year —
  // never one that charged in other months, and never something that is
  // already a bill, an item or an Annual category.
  const exclusions = useMemo(() => annualSuggestionExclusions(data), [data]);
  const suggestions = useMemo(
    () => findAnnualSuggestions(
      data.transactions.filter((t) => !t.deletedAt).map((t) => ({
        date: t.date, merchant: t.merchant, amount: toCents(t.amount), categoryId: t.categoryId || null,
      })),
      exclusions.categoryIds,
      exclusions.names,
    ).filter((s) => !ignored.has(s.merchant.toLowerCase())),
    [data, exclusions, ignored],
  );

  const addSuggestion = async (s: AnnualSuggestion) => {
    const cat = data.categories.find((c) => c.categoryId === s.categoryId);
    if (!cat) return;
    const r = await act(() => api.saveCategory({
      id: cat.categoryId, name: cat.name, kind: storedKindOf(cat.kind), group: cat.grp,
      yearlyCents: s.yearlyCents, annualType: "once", dueMonth: s.dueMonth, entryBasis: "year",
    }), { undoToast: `${cat.name} is now planned by the year.` });
    if (r) setIgnored((prev) => new Set(prev).add(s.merchant.toLowerCase()));
  };

  const throughNames = items.filter((i) => i.info.annualType === "through")
    .map((i) => `${i.cat.name} (${formatMoney(i.info.yearlyCents)} / yr) is spent through the year`);

  /** The lines due in a category, each with its own set-aside state —
   *  shown when the category opens in place (C76). */
  const dueLines = (catId: string) => (itemsByCategory.get(catId) ?? [])
    .filter((item) => item.period === "yearly" && item.dueMonth != null)
    .flatMap((item) => {
      const state = itemDueState(item, catTxns.get(catId) ?? [], month);
      return state ? [{ item, state }] : [];
    });

  const expandButton = (catId: string, name: string) => {
    const has = (itemsByCategory.get(catId) ?? []).length > 0;
    if (!has) return null;
    const open = expandedId === catId;
  
  return (
      <button
        type="button"
        aria-expanded={open}
        aria-label={open ? `Hide the list in ${name}` : `Show the list in ${name}`}
        onClick={() => setExpandedId(open ? null : catId)}
        className="t-label inline-flex min-h-9 items-center gap-1 rounded-control border border-outline-variant px-2.5 py-1 text-on-surface-muted transition-colors hover:text-on-surface"
      >
        List <ChevronDown size={15} aria-hidden className={open ? "rotate-180 transition-transform" : "transition-transform"} />
      </button>
    );
  };

  const expandedBlock = (catId: string) => {
    if (expandedId !== catId) return null;
    const line = linesById.get(catId);
    const dues = dueLines(catId);
    return (
      <div className="rounded-control border border-outline-variant bg-surface-subtle p-3">
        {line
          ? <ItemListPanel line={line} month={month} today={today} />
          : <p className="t-body-sm text-on-surface-muted">This category isn't in this month's budget.</p>}
        {dues.length > 0 && (
          <ul className="mt-3 flex flex-col gap-1 border-t border-outline-variant pt-3">
            {dues.map(({ item, state }) => (
              <li key={item.itemId} className="t-body-sm num flex flex-wrap items-center justify-between gap-2 text-on-surface-muted">
                <span className="text-on-surface">{item.name}</span>
                <span>
                  {state.paid
                    ? "Paid"
                    : `${formatMoney(state.savedCents)} of ${formatMoney(item.amountCents)} saved`}
                  {" "}· Due {monthNameOf(item.dueMonth ?? 1)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  };

  const selDue = dueInMonth(selMonthNum);

  // C124: the year's paid-once total, categories and list lines
  // together — the figure the one rule is about (see the note under
  // the header).
  const paidOnceYearly = items.filter((i) => i.info.annualType === "once").reduce((s, i) => s + i.info.yearlyCents, 0)
    + allItems.filter((item) => item.period === "yearly" && item.dueMonth != null && groupCatIds.has(item.categoryId)
      && items.find((i) => i.cat.categoryId === item.categoryId)?.info.annualType !== "once")
      .reduce((s, item) => s + item.amountCents, 0);

  /** A spent-through category's own lines, summed up for its row
   *  (C124): "3 items, next: Registration, March" — the next due
   *  line counting forward from this month, wrapping into next
   *  year — instead of "No due date" while its lines have due
   *  months. Null when the category has no list at all. */
  const itemsSummary = (catId: string): string | null => {
    const list = itemsByCategory.get(catId) ?? [];
    if (list.length === 0) return null;
    const due = list.filter((i) => i.period === "yearly" && i.dueMonth != null);
    if (due.length === 0) return `${list.length} item${list.length === 1 ? "" : "s"}`;
    const next = [...due].sort((a, b) =>
      ((a.dueMonth! - monthNum + 12) % 12) - ((b.dueMonth! - monthNum + 12) % 12))[0]!;
    return `${list.length} item${list.length === 1 ? "" : "s"}, next: ${next.name}, ${monthNameOf(next.dueMonth!)}`;
  };

  // C141: the two row shapes render from local functions so one
  // combined list can order them — by due month in the Type view (as
  // always), or folded under their GROUP headings in the Group view.
  const renderAnnualRow = ({ cat, info, stats, plan, catchUp, warning }: (typeof items)[number]) => {

              const monthly = plan.allocations[monthNum - 1] ?? 0;
              const byMonth = (info.entryBasis ?? "year") === "month";
              const pct = info.yearlyCents > 0
                ? Math.min(100, Math.max(0, ((info.annualType === "once" ? stats.saved : stats.spentYtd) / info.yearlyCents) * 100))
                : 0;
              return (
                <div key={cat.categoryId} className="flex flex-col gap-3 p-5">
                  <div className="flex items-start justify-between gap-4">
                    <button
                      type="button"
                      onClick={() => nav.go({ page: "category", id: cat.categoryId, month })}
                      className="flex min-h-11 min-w-0 items-center gap-3 text-left"
                      aria-label={`Open ${cat.name}`}
                    >
                      <CatTile name={cat.name} kind="annual" size={36} iconSize={19} />
                      <span className="min-w-0">
                        <span className="t-body-strong block truncate text-on-surface">{cat.name}</span>
                        <span className="t-body-sm block text-on-surface-muted">
                          {info.annualType === "once" ? `Paid once a year · Due ${monthNameOf(info.dueMonth ?? 1)}` : itemsSummary(cat.categoryId) ?? "Spent through the year · No due date"}
                        </span>
                      </span>
                    </button>
                    <div className="shrink-0 text-right">
                      {byMonth && plan.allocations.some((v) => v !== plan.allocations[0]) ? (
                        <>
                          {/* C118.2: uneven months lead with the year. */}
                          <p className="t-body-strong num text-on-surface">{formatMoney(info.yearlyCents)} a year</p>
                          <p className="t-body-sm num text-on-surface-muted">varies, {formatMoney(monthly)} this month</p>
                        </>
                      ) : byMonth ? (
                        <>
                          <p className="t-body-strong num text-on-surface">{formatMoney(monthly)} / mo</p>
                          <p className="t-body-sm num text-on-surface-muted">{formatMoney(info.yearlyCents)} / yr</p>
                        </>
                      ) : (
                        <>
                          <p className="t-body-strong num text-on-surface">{formatMoney(info.yearlyCents)} / yr</p>
                          <p className="t-body-sm num text-on-surface-muted">
                            {catchUp ?? `${formatMoney(annualSchedule(info.yearlyCents)[monthNum - 1] ?? monthly)} a month`}
                          </p>
                        </>
                      )}
                    </div>
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <div className="h-2 overflow-hidden rounded-full bg-surface-muted" role="img" aria-label={info.annualType === "once" ? `${formatMoney(stats.saved)} of ${formatMoney(info.yearlyCents)} saved` : `${formatMoney(stats.spentYtd)} spent of ${formatMoney(info.yearlyCents)} this year`}>
                      {/* C118.3: a spent-through row that is over for the
                          year gets a red bar, as on Budget — a green bar
                          on an overspent row reads as "fine". */}
                      <div className={`h-full rounded-full ${info.annualType === "through" && isOver(stats.leftForYear) ? "bg-error" : "bg-primary"}`} style={{ width: `${pct}%` }} />
                    </div>
                    {info.annualType === "once" ? (
                      <div className="flex items-center justify-between gap-3">
                        <span className="t-body-sm num text-on-surface-muted">{formatMoney(stats.saved)} of {formatMoney(info.yearlyCents)} saved</span>
                        <Pill tone="muted">{formatMoney(stats.toGo)} to go</Pill>
                      </div>
                    ) : (
                      <div className="flex items-center justify-between gap-3">
                        <span className="t-body-sm num text-on-surface-muted">{formatMoney(stats.spentYtd)} spent this year</span>
                        <Pill tone={stats.leftForYear < 0 ? "error" : "primary"}>
                          {stats.leftForYear < 0 ? `${formatMoney(-stats.leftForYear)} over` : `${formatMoney(stats.leftForYear)} left`}
                        </Pill>
                      </div>
                    )}
                    {info.annualType === "once" && (
                      <p className="t-body-sm num text-on-surface-muted">
                        Set aside {formatMoney(info.setAsideCents ?? annualAutomaticSetAside(info.yearlyCents))} a month
                        {info.setAsideCents != null ? " — your amount" : " — Automatic"}
                        {stats.spentYtd > 0 && <> · Paid {formatMoney(stats.spentYtd)} this year</>}
                      </p>
                    )}
                    {warning && <p className="t-body-sm font-semibold text-on-surface">{warning}</p>}
                  </div>
                  {expandButton(cat.categoryId, cat.name)}
                  {expandedBlock(cat.categoryId)}
                </div>
              );
  };
  const renderMonthlyRow = ({ cat, monthlyCents, yearlyCents, spentYtd, leftForYear, varies }: (typeof monthlyRows)[number]) => {

              const pct = yearlyCents > 0 ? Math.min(100, Math.max(0, (spentYtd / yearlyCents) * 100)) : 0;
              return (
                <div key={cat.categoryId} className="flex flex-col gap-3 p-5">
                  <div className="flex items-start justify-between gap-4">
                    <button
                      type="button"
                      onClick={() => nav.go({ page: "category", id: cat.categoryId, month })}
                      className="flex min-h-11 min-w-0 items-center gap-3 text-left"
                      aria-label={`Open ${cat.name}`}
                    >
                      <CatTile name={cat.name} kind="irregular" size={36} iconSize={19} />
                      <span className="min-w-0">
                        <span className="t-body-strong block truncate text-on-surface">{cat.name}</span>
                        <span className="t-body-sm block text-on-surface-muted">Planned by the month · Builds up for irregular costs</span>
                      </span>
                    </button>
                    <div className="shrink-0 text-right">
                      {varies ? (
                        <>
                          {/* C118.2: uneven months — lead with the year,
                              never a single misleading "/ mo". */}
                          <p className="t-body-strong num text-on-surface">{formatMoney(yearlyCents)} a year</p>
                          <p className="t-body-sm num text-on-surface-muted">varies, {formatMoney(monthlyCents)} this month</p>
                        </>
                      ) : (
                        <>
                          <p className="t-body-strong num text-on-surface">{formatMoney(monthlyCents)} / mo</p>
                          <p className="t-body-sm num text-on-surface-muted">{formatMoney(yearlyCents)} / yr</p>
                        </>
                      )}
                    </div>
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <div className="h-2 overflow-hidden rounded-full bg-surface-muted" role="img" aria-label={`${formatMoney(spentYtd)} spent of ${formatMoney(yearlyCents)} this year`}>
                      {/* C118.3: red when the year is over, as on Budget. */}
                      <div className={`h-full rounded-full ${isOver(leftForYear) ? "bg-error" : "bg-primary"}`} style={{ width: `${pct}%` }} />
                    </div>
                    <div className="flex items-center justify-between gap-3">
                      <span className="t-body-sm num text-on-surface-muted">{formatMoney(spentYtd)} spent this year</span>
                      <Pill tone={leftForYear < 0 ? "error" : "primary"}>
                        {leftForYear < 0 ? `${formatMoney(-leftForYear)} over` : `${formatMoney(leftForYear)} left`}
                      </Pill>
                    </div>
                  </div>
                  {expandButton(cat.categoryId, cat.name)}
                  {expandedBlock(cat.categoryId)}
                </div>
              );
  };

  type PlannerRow = { kind: "annual"; item: (typeof items)[number] } | { kind: "monthly"; row: (typeof monthlyRows)[number] };
  const combinedRows: PlannerRow[] = [
    ...items.map((item) => ({ kind: "annual", item }) as PlannerRow),
    ...monthlyRows.map((row) => ({ kind: "monthly", row }) as PlannerRow),
  ];
  const orderedCombined: PlannerRow[] = viewBy === "group"
    ? groupsOf(data).flatMap((g) => combinedRows.filter((e) => groupIdOf(data, e.kind === "annual" ? e.item.cat : e.row.cat) === g.id))
    : combinedRows;
  const headingBefore = new Map<string, { name: string; color: string }>();
  if (viewBy === "group") {
    let last = "";
    for (const e of orderedCombined) {
      const cat = e.kind === "annual" ? e.item.cat : e.row.cat;
      const gid = groupIdOf(data, cat);
      if (gid !== last) {
        const g = groupsOf(data).find((x) => x.id === gid);
        if (g) headingBefore.set(cat.categoryId, { name: g.name, color: g.color });
        last = gid;
      }
    }
  }

  return (
    <>
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => nav.go({ page: "budget" })}
            className="t-label inline-flex min-h-9 items-center gap-1 rounded-control border border-outline-variant bg-surface px-2.5 py-1.5 text-on-surface-muted transition-colors hover:text-on-surface"
          >
            <ChevronLeft size={17} aria-hidden /> Budget
          </button>
          <h1 className="t-headline-lg whitespace-nowrap text-on-surface">Non-Monthly/Annual</h1>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-4 rounded-control border border-outline-variant bg-surface px-4 py-2 shadow-[0_1px_2px_rgba(24,24,23,0.04)]">
            <div>
              <span className="t-label-sm block text-on-surface-muted">Total per year</span>
              <span className="t-title num text-on-surface">{formatMoney(totalYearly)}</span>
            </div>
            <div className="h-7 w-px bg-outline-variant" />
            <div>
              <span className="t-label-sm block text-on-surface-muted">Planned this month</span>
              <span className="t-title num text-primary">{formatMoney(totalMonthly)} / mo</span>
            </div>
          </div>
          <PrimaryButton onClick={() => setAddOpen(true)}>
            <Plus size={18} aria-hidden /> Add
          </PrimaryButton>
        </div>
      </header>

      {paidOnceYearly > 0 && (
        <p className="t-body-sm mt-3 text-on-surface-muted">
          Paid-once charges come to {formatMoney(paidOnceYearly)} a year. Each one costs the year exactly its
          yearly amount — as its own category or as a line in a list. One twelfth is set aside every month;
          the payment comes out of what was set aside, and the twelfths keep going after it is paid, building
          next year&apos;s charge out of the same twelve months.
        </p>
      )}

      {/* 12-month timeline: tap a month to see its lines (C76). */}
      <section className="card mt-4 p-4 min-[900px]:mt-5 min-[900px]:p-5" aria-label="12-month timeline">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="t-title text-on-surface">12-month timeline</h2>
          {throughNames.length > 0 && (
            <span className="t-body-sm text-on-surface-muted">{throughNames.join(" · ")}</span>
          )}
        </div>
        <div className="grid grid-cols-4 gap-2 min-[900px]:grid-cols-12">
          {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => {
            const due = dueInMonth(m);
            const isCurrent = `${year}-${String(m).padStart(2, "0")}` === today.slice(0, 7);
            const selected = selMonthNum === m;
            return (
              <button
                key={m}
                type="button"
                aria-pressed={selected}
                aria-label={`${monthNameOf(m)}: ${due.length === 0 ? "nothing due" : due.map((d) => `${d.name} ${formatMoney(d.cents)}`).join(", ")}`}
                onClick={() => setSelMonthNum(m)}
                className={`flex min-h-[76px] flex-col justify-between rounded-control border p-2.5 text-left ${
                  selected
                    ? "border-primary bg-primary-container"
                    : due.length > 0 ? "border-primary/30 bg-primary-container/60" : "border-outline-variant bg-surface-subtle"
                }`}
              >
                <span className={`t-label-sm ${due.length > 0 || isCurrent || selected ? "text-primary" : "text-on-surface-muted"}`}>
                  {monthNameOf(m).slice(0, 3)}
                </span>
                {due.length > 0 ? (
                  <span>
                    {due.slice(0, 2).map((d) => (
                      <span key={d.key} className="block">
                        <span className="t-label-sm block truncate text-on-surface">{d.name}</span>
                        <span className="t-label-sm num text-primary">{formatMoney(d.cents)}</span>
                      </span>
                    ))}
                    {due.length > 2 && <span className="t-label-sm text-on-surface-muted">+{due.length - 2} more</span>}
                  </span>
                ) : (
                  <span className="t-label-sm text-on-surface-subtle">—</span>
                )}
              </button>
            );
          })}
        </div>
        <div className="mt-3 border-t border-outline-variant pt-3" aria-live="polite">
          <h3 className="t-label text-on-surface">Due in {monthNameOf(selMonthNum)}</h3>
          {selDue.length === 0 ? (
            <p className="t-body-sm mt-1 text-on-surface-muted">Nothing is due in {monthNameOf(selMonthNum)}.</p>
          ) : (
            <ul className="mt-1 divide-y divide-outline-variant">
              {selDue.map((d) => (
                <li key={d.key} className="flex min-h-10 flex-wrap items-center justify-between gap-2 py-1.5">
                  <span className="min-w-0">
                    <span className="t-body-strong block truncate text-on-surface">{d.name}</span>
                    <span className="t-body-sm block text-on-surface-muted">{d.detail}</span>
                  </span>
                  <span className="t-body-sm num shrink-0 text-on-surface-muted">
                    {d.state} · <span className="text-on-surface">{formatMoney(d.cents)}</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      <div className="mt-4 flex flex-col gap-4 min-[900px]:mt-5 min-[900px]:grid min-[900px]:grid-cols-12 min-[900px]:items-start min-[900px]:gap-5">
        {/* The merged group's categories */}
        <section className="card overflow-hidden min-[900px]:col-span-8" aria-label="Non-Monthly/Annual categories">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-outline-variant bg-surface-subtle px-5 py-3.5">
            <h2 className="t-title text-on-surface">Categories</h2>
            <ViewBySwitch value={viewBy} onChange={setViewBy} />
            <span className="t-body-sm num text-on-surface-muted">
              {rowCount} categor{rowCount === 1 ? "y" : "ies"} · {formatMoney(totalYearly)} / yr
              {rowCount > 0 && <> · <span className="text-on-surface">{formatMoney(totalSaved)} saved</span> · <span className="text-on-surface">{formatMoney(totalSpent)} spent</span></>}
            </span>
          </div>
          {rowCount === 0 && (
            <p className="t-body px-5 py-6 text-on-surface-muted">
              Nothing is in this group yet. Add one here, or switch a category to Non-Monthly/Annual from its category page.
            </p>
          )}
          <div className="divide-y divide-outline-variant">
            {orderedCombined.map((entry) => {
              const cat = entry.kind === "annual" ? entry.item.cat : entry.row.cat;
              const heading = headingBefore.get(cat.categoryId);
              return (
                <Fragment key={cat.categoryId}>
                  {heading && (
                    <div className="flex items-center gap-2 bg-surface-subtle px-5 py-2">
                      <span aria-hidden className="size-3 shrink-0 rounded-full" style={{ backgroundColor: heading.color }} />
                      <span className="t-label text-on-surface">{heading.name}</span>
                    </div>
                  )}
                  {entry.kind === "annual" ? renderAnnualRow(entry.item) : renderMonthlyRow(entry.row)}
                </Fragment>
              );
            })}
          </div>
        </section>

        {/* Found for you — the whole card hides when nothing qualifies
            (C66): no yearly charges spotted, no card. */}
        {suggestions.length > 0 && (
        <aside className="flex flex-col gap-4 min-[900px]:col-span-4 min-[900px]:gap-5">
          <article className="card flex flex-col gap-4 p-4 min-[900px]:p-5">
            <div className="flex items-center justify-between">
              <h2 className="t-title text-on-surface">Found for you</h2>
              <Pill tone="primary">{suggestions.length} found</Pill>
            </div>
            <p className="t-body-sm text-on-surface-muted">Yearly charges spotted in your past transactions.</p>
            <div className="divide-y divide-outline-variant">
                {suggestions.map((s) => (
                  <div key={s.merchant.toLowerCase()} className="flex flex-col gap-3 py-3.5 first:pt-0 last:pb-0">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="t-body-strong truncate text-on-surface">{s.name}</p>
                        <p className="t-body-sm num text-on-surface-muted">
                          Every {monthNameOf(s.dueMonth)} · {formatMoney(Math.round(s.yearlyCents / 12))} / mo
                        </p>
                      </div>
                      <span className="t-body-strong num shrink-0 text-on-surface">{formatMoney(s.yearlyCents)} / yr</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void addSuggestion(s)}
                        className="t-label min-h-9 flex-1 rounded-control bg-primary px-3 py-1.5 text-white transition-colors hover:bg-primary-hover"
                      >
                        Add
                      </button>
                      <button
                        type="button"
                        onClick={() => setIgnored((prev) => new Set(prev).add(s.merchant.toLowerCase()))}
                        className="t-label min-h-9 flex-1 rounded-control border border-outline-variant bg-surface px-3 py-1.5 text-on-surface-muted transition-colors hover:bg-surface-subtle"
                      >
                        Ignore
                      </button>
                    </div>
                  </div>
                ))}
            </div>
            <div className="border-t border-outline-variant pt-3">
              <label className="flex min-h-11 items-center justify-between gap-3">
                <span>
                  <span className="t-body-strong block text-on-surface">Search email for renewals</span>
                  <span className="t-body-sm block text-on-surface-muted">Also look for premiums and renewals in email</span>
                </span>
                <input
                  type="checkbox"
                  aria-label="Search email for renewals and premiums"
                  checked={false}
                  onChange={() => setEmailNote(true)}
                  className="size-6 shrink-0"
                />
              </label>
              {emailNote && (
                <p className="t-body-sm mt-1 text-on-surface-muted">Email search stays off for now — nothing was searched and no email was read.</p>
              )}
            </div>
          </article>
        </aside>
        )}
      </div>

      {addOpen && <AddSheet onClose={() => setAddOpen(false)} />}
    </>
  );
}

/** Adding to the merged group (C78): only the name, the amount and
 *  "a month / a year". "Paid once a year" with a due month is an
 *  optional extra on a year amount, and can be added later from the
 *  category page. A month amount joins the group as a month-planned
 *  category; a year amount is stored by the year. */
function AddSheet({ onClose }: { onClose: () => void }) {
  const act = useAct();
  const [name, setName] = useState("");
  const [text, setText] = useState("");
  const [basis, setBasis] = useState<"year" | "month">("year");
  const [paidOnce, setPaidOnce] = useState(false);
  const [dueMonth, setDueMonth] = useState(6);
  const [error, setError] = useState("");
  const cents = parseAmountInput(text);

  const save = async () => {
    if (!name.trim()) { setError("Give it a name."); return; }
    if (cents === null || cents <= 0) { setError(basis === "year" ? "Enter the amount for the year." : "Enter the amount for the month."); return; }
    // C124: the save carries its local picture (patchNewCategory), so
    // it lands at once — in the demo too — and a refusal says why
    // HERE, in the sheet, not only in a message at the bottom of the
    // screen.
    const r = basis === "month"
      ? await act(() => api.saveCategory({
          id: "", name: name.trim(), kind: "irregular", group: "", monthlyCents: cents,
        }), {
          undoToast: `${name.trim()} added at ${formatMoney(cents)} a month.`,
          optimistic: (d) => patchNewCategory(d, { name: name.trim(), kind: "irregular", group: "", monthlyCents: cents }),
          failText: `${name.trim()}'s first save`,
        })
      : await act(() => api.saveCategory({
          id: "", name: name.trim(), kind: paidOnce ? "bill" : "irregular", group: "Annual",
          yearlyCents: cents, annualType: paidOnce ? "once" : "through",
          dueMonth: paidOnce ? dueMonth : null, entryBasis: "year",
        }), {
          undoToast: `${name.trim()} added at ${formatMoney(cents)} a year.`,
          optimistic: (d) => patchNewCategory(d, {
            name: name.trim(), kind: paidOnce ? "bill" : "irregular", group: "Annual",
            yearlyCents: cents, annualType: paidOnce ? "once" : "through",
            dueMonth: paidOnce ? dueMonth : null, entryBasis: "year",
          }),
          failText: `${name.trim()}'s first save`,
        });
    if (r) onClose();
    else setError("That didn't save — the message at the bottom of the screen says why. Nothing was added; try again.");
  };

  return (
    <Sheet title="Add to Non-Monthly/Annual" open onClose={onClose}>
      <label className="block">
        <span className="font-semibold">Name</span>
        <input
          {...FIELDS.saveCategory.name}
          aria-label="Name"
          value={name}
          onChange={(e) => { setName(e.target.value); setError(""); }}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void save(); } }}
          placeholder="e.g. Car insurance, Travel"
          className="mt-1 min-h-12 w-full border-b-2 border-[var(--ink)] bg-transparent outline-none"
        />
      </label>
      <div className="mt-4 flex items-end gap-3">
        <div className="min-w-0 flex-1">
          <AmountField
            id="add-nm-amount"
            label={basis === "year" ? "Amount per year" : "Amount per month"}
            value={text}
            onChange={(v) => { setText(v); setError(""); }}
            onEnter={() => void save()}
          />
        </div>
        <div className="flex shrink-0 items-center gap-1 pb-1" role="group" aria-label="Enter the amount by">
          {(["year", "month"] as const).map((b) => (
            <button
              key={b}
              type="button"
              aria-pressed={basis === b}
              onClick={() => {
                if (basis === b) return;
                if (cents !== null && cents > 0) {
                  setText(String(((b === "month" ? Math.round(cents / 12) : cents * 12) / 100) || ""));
                }
                setBasis(b);
                setError("");
              }}
              className={`min-h-9 rounded-full px-3 text-sm ${basis === b ? "bg-[var(--acc)] font-semibold text-white" : "border border-[var(--rule)]"}`}
            >
              {b === "year" ? "a year" : "a month"}
            </button>
          ))}
        </div>
      </div>
      {basis === "year" && (
        <>
          <label className="mt-4 flex min-h-11 cursor-pointer items-center gap-3">
            <input
              type="checkbox"
              checked={paidOnce}
              onChange={(e) => setPaidOnce(e.target.checked)}
              className="size-5 shrink-0 accent-[var(--primary)]"
            />
            <span>
              <span className="block font-semibold">Paid once a year</span>
              <span className="block text-sm text-[var(--ink-2)]">One charge, once a year — money is set aside for it each month. It can be added later instead.</span>
            </span>
          </label>
          {paidOnce && (
            <label className="mt-3 block">
              <span className="font-semibold">Due month</span>
              <select aria-label="Due month" value={dueMonth} onChange={(e) => setDueMonth(Number(e.target.value))} className="mt-1 min-h-12 w-full rounded-lg bg-[var(--wash)] px-2">
                {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => (
                  <option key={m} value={m}>{monthNameOf(m)}</option>
                ))}
              </select>
            </label>
          )}
        </>
      )}
      <div className="mt-4 flex items-center justify-between rounded-lg bg-[var(--wash)] px-4 py-3">
        <span className="text-[var(--ink-2)]">{basis === "year" ? "Monthly budget" : "Per year"}</span>
        <span className="num font-bold text-[var(--acc)]">
          {basis === "year"
            ? `Set aside ${formatMoney(cents != null && cents > 0 ? Math.round(cents / 12) : 0)} a month`
            : `${formatMoney(cents != null && cents > 0 ? cents * 12 : 0)} a year`}
        </span>
      </div>
      {error && <p role="alert" className="mt-2 text-[var(--over)]">{error}</p>}
      <div className="mt-5 flex gap-3">
        <Button look="main" onClick={() => void save()}>Add</Button>
        <Button onClick={onClose}>Cancel</Button>
      </div>
    </Sheet>
  );
}
