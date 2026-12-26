import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, Download, MoreHorizontal, Plus, Search, SlidersHorizontal, Upload, X } from "lucide-react";
import { useData, useMonth, useAct } from "../data";
import { useNav } from "../nav";
import { Button, EmptyState, Sheet, TextButton, AmountField, parseAmountInput, csvCell, downloadText, useToast } from "../ui";
import { AccountPicker, CategoryPicker, kindSortIndex } from "../pickers";
import { CatTile, NoRateNotice, OutlineButton, Pill, PrimaryButton, ShopCircle } from "../design";
import { formatMoney, formatMoneyCcy, toCents } from "../money";
import { allTxns, isUncategorized, kindOf, mainCurrencyOf, type ServerCategory, type ServerTxn } from "../adapter";
import { addMonths, monthLabel, whenText } from "../say";
import { patchAddTxn, patchCategorize, patchTxn } from "../optimistic";
import { filterTransactions, type TxnFilterState } from "../groupa";
import { transactionsListWidth, transactionsTier, useMeasuredWidth } from "../layout";
import { TransferGoalSection, isTransferTxn } from "./TransferGoal";
import { MakeRuleButton, WhyCategoryLine } from "./Rules";
import { api } from "../api";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "@space/server/actions";
const FIELDS = actionFields<typeof Actions>();

type Filter = "all" | "uncategorized" | "large" | "income";

/** C81: the search and filters live outside the component, so they are
 *  still set when the person comes back from a purchase — this screen
 *  unmounts on the way there and back. They last for the visit. */
let savedTxnFilters: TxnFilterState = {
  mode: "month", from: "", to: "", q: "", filter: "all", accountId: "", categoryId: "",
};

export function txnLabel(t: ServerTxn): string {
  return t.merchant || t.description || "Purchase";
}

/** Signed display for a transaction, in its account's OWN currency
 *  (C103): money out reads −$96.00, money in +$96.00 — the design's
 *  convention, shared with Home's recent list. */
function signedAmount(t: ServerTxn, currency: string): string {
  const cents = -toCents(t.amount);
  const body = formatMoneyCcy(Math.abs(cents), currency, { cents: true });
  if (cents < 0) return `−${body}`;
  return cents > 0 ? `+${body}` : body;
}

function amountClass(t: ServerTxn): string {
  if (t.amount === 0) return "text-on-surface-subtle";
  if (t.amount < 0) return "text-primary";
  return "text-on-surface";
}

/** One purchase's date inside a month-grouped row (C118.6): "Dec 5",
 *  with the year when it is not this year — "Dec 5, 2025". */
function rowDateLabel(date: string, today: string): string {
  const d = new Date(`${date}T12:00:00`);
  const md = d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  return date.slice(0, 4) === today.slice(0, 4) ? md : `${md}, ${date.slice(0, 4)}`;
}

/** "Today · Dec 25", "Yesterday · Dec 24", otherwise "Dec 23". */
function dayLabel(date: string, today: string): string {
  const d = new Date(`${date}T12:00:00`);
  const md = d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  if (date === today) return `Today · ${md}`;
  const y = new Date(`${today}T12:00:00`);
  y.setDate(y.getDate() - 1);
  const yIso = `${y.getFullYear()}-${String(y.getMonth() + 1).padStart(2, "0")}-${String(y.getDate()).padStart(2, "0")}`;
  if (date === yIso) return `Yesterday · ${md}`;
  return md;
}

export function Transactions() {
  // Windowed rendering: only the rows near the screen are drawn, however
  // many years the search covers. The window grows as you scroll.
  const [visibleCount, setVisibleCount] = useState(120);
  const sentinelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = sentinelRef.current;
    if (!el) return;
    const obs = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) setVisibleCount((c) => c + 120);
    }, { rootMargin: "600px" });
    obs.observe(el);
    return () => obs.disconnect();
  }, [visibleCount]);
  const data = useData();
  const { month, setMonth, today } = useMonth();
  const nav = useNav();
  const act = useAct();
  const toast = useToast();
  const [q, setQ] = useState(savedTxnFilters.q);
  const [filter, setFilter] = useState<Filter>(savedTxnFilters.filter);
  const [accountFilter, setAccountFilter] = useState(savedTxnFilters.accountId);
  const [categoryFilter, setCategoryFilter] = useState(savedTxnFilters.categoryId);
  // C81: the month control's mode — one month, every month, or a date
  // range of the person's choosing.
  const [mode, setMode] = useState(savedTxnFilters.mode);
  const [fromDate, setFromDate] = useState(savedTxnFilters.from);
  const [toDate, setToDate] = useState(savedTxnFilters.to);
  useEffect(() => {
    savedTxnFilters = { mode, from: fromDate, to: toDate, q, filter, accountId: accountFilter, categoryId: categoryFilter };
  }, [mode, fromDate, toDate, q, filter, accountFilter, categoryFilter]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [selectMode, setSelectMode] = useState(false);
  // C118.5: on the phone the filters fold behind one "Filters" button
  // (the search box stays out), and Select several / Bring in a
  // statement live in the header's small menu.
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  // C64: the purchase whose category is being changed right in its row.
  const [catEditId, setCatEditId] = useState<string | null>(null);
  const largeThreshold = Number(data.settings.large_transaction_alert_usd ?? "1000") || 1000;
  const searching = q.trim() !== "";

  // The month can be changed right here; a search looks in every month,
  // not just this one; and the list can be narrowed to one account or one
  // category.
  useEffect(() => { setVisibleCount(120); }, [q, filter, accountFilter, categoryFilter, month, mode, fromDate, toDate]);
  // One filter for the list and the export alike (C81): what is
  // exported is what is on screen.
  const rows = useMemo(
    () => filterTransactions(data, { mode, from: fromDate, to: toDate, q, filter, accountId: accountFilter, categoryId: categoryFilter }, month, largeThreshold, txnLabel),
    [data, month, q, filter, largeThreshold, mode, fromDate, toDate, accountFilter, categoryFilter],
  );

  // Split children per parent, for the "Split (3)" row note.
  const childCount = useMemo(() => {
    const map = new Map<string, number>();
    for (const t of data.transactions) {
      if (t.splitParentId && !t.deletedAt) map.set(t.splitParentId, (map.get(t.splitParentId) ?? 0) + 1);
    }
    return map;
  }, [data]);

  // Each account's currency, for showing every purchase in its own
  // currency; and each purchase's amount converted to the main
  // currency, for the day totals (the stored rows never change).
  const accountCcy = useMemo(
    () => new Map(data.accounts.map((a) => [a.accountId, a.currency || mainCurrencyOf(data)])),
    [data],
  );
  const mainCents = useMemo(
    () => new Map(allTxns(data).map((t) => [t.id, t.amount])),
    [data],
  );

  // Grouped by day, newest first, each day with its own total — the
  // total is in the main currency, converted purchase by purchase.
  const groups = useMemo(() => {
    const vis = rows.slice(0, visibleCount);
    const map = new Map<string, ServerTxn[]>();
    for (const t of vis) {
      const arr = map.get(t.date);
      if (arr) arr.push(t); else map.set(t.date, [t]);
    }
    return [...map.entries()].map(([date, items]) => ({
      date,
      items,
      total: items.reduce((s, t) => s + (mainCents.get(t.txnId) ?? toCents(t.amount)), 0),
    }));
  }, [rows, visibleCount, mainCents]);

  // C118.6: with All months or a date range, a card per DAY makes a
  // very tall list — group by month instead, one line per purchase.
  // (A search still looks through every month and keeps the day
  // groups, so a found purchase keeps its day context.)
  const monthGrouped = !searching && (mode === "all" || mode === "range");
  const monthGroups = useMemo(() => {
    if (!monthGrouped) return [];
    const vis = rows.slice(0, visibleCount);
    const map = new Map<string, ServerTxn[]>();
    for (const t of vis) {
      const key = t.date.slice(0, 7);
      const arr = map.get(key);
      if (arr) arr.push(t); else map.set(key, [t]);
    }
    return [...map.entries()].map(([key, items]) => ({
      key,
      items,
      total: items.reduce((s, t) => s + (mainCents.get(t.txnId) ?? toCents(t.amount)), 0),
    }));
  }, [monthGrouped, rows, visibleCount, mainCents]);
  const foundTotal = useMemo(
    () => rows.reduce((s, t) => s + (mainCents.get(t.txnId) ?? toCents(t.amount)), 0),
    [rows, mainCents],
  );
  // C118.5: how many filters are on — the count on the Filters button.
  const activeFilterCount = (filter !== "all" ? 1 : 0)
    + (accountFilter ? 1 : 0)
    + (categoryFilter ? 1 : 0)
    + (mode !== "month" ? 1 : 0);

  const openTxn = openId ? data.transactions.find((t) => t.txnId === openId && !t.deletedAt) : undefined;
  // C127 point 2: the list + details layout is decided by the measured
  // width of this screen's own grid (the app's width where it lands),
  // never by the screen. With no purchase chosen there is no details
  // panel at all — the list takes the full width; choosing one opens
  // the panel beside it and the list's columns adapt to the narrower
  // width they actually get (see transactionsTier in layout.ts).
  const { ref: gridRef, width: gridW } = useMeasuredWidth<HTMLDivElement>();
  const tier = transactionsTier(transactionsListWidth(gridW, openTxn != null));

  const toggle = (id: string) => setSelected((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const bulkCategorize = async (categoryId: string) => {
    const ids = [...selected];
    // One action for the whole pile, with one Undo. The filing shows at
    // once (optimistic); if it fails the purchases come back unfiled.
    const r = await act(() => api.categorize({ txnIds: ids, categoryId }), {
      optimistic: (d) => patchCategorize(d, ids, categoryId),
    });
    if (!r) return;
    setBulkOpen(false);
    setSelected(new Set());
    toast(`Filed ${ids.length} ${ids.length === 1 ? "purchase" : "purchases"}.`);
  };

  const exportCsv = () => {
    const lines = [["Date", "Merchant", "Category", "Account", "Amount", "Note"].join(",")];
    for (const t of rows) {
      lines.push([t.date, csvCell(txnLabel(t)), csvCell(t.category), csvCell(t.accountName), (t.amount).toFixed(2), csvCell(t.note)].join(","));
    }
    const span = searching || mode === "all" ? "all-months" : mode === "range" ? `${fromDate || "start"}-to-${toDate || "end"}` : month;
    downloadText(`transactions-${span}.csv`, lines.join("\n"));
  };

  const reviewCount = data.reviewItems.filter((r) => r.status === "open").length;
  // C121.2: purchases on an account whose currency has no rate for
  // their month are left out of every total — named here too.
  const unpricedCount = useMemo(() => allTxns(data).filter((t) => t.unpriced).length, [data]);
  const catOf = (t: ServerTxn) => data.categories.find((c) => c.categoryId === t.categoryId);

  const chipCls = (active: boolean) =>
    `t-label-sm inline-flex min-h-8 shrink-0 items-center rounded-full px-3 transition-colors ${
      active ? "bg-primary-container text-on-primary-container" : "border border-outline-variant bg-surface text-on-surface-muted hover:text-on-surface"
    }`;

  return (
    <>
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="t-headline-lg text-on-surface">Transactions</h1>
        <div className="flex items-center gap-2.5">
          <OutlineButton onClick={exportCsv}>
            <Download size={18} aria-hidden className="text-on-surface-muted" />
            Export
          </OutlineButton>
          <PrimaryButton onClick={() => setAddOpen(true)}>
            <Plus size={18} aria-hidden />
            Add
          </PrimaryButton>
          {/* C118.5: Select several and Bring in a statement live in
              this small menu, not in their own row of controls. */}
          <div className="relative">
            <button
              type="button"
              aria-label="More actions"
              aria-expanded={menuOpen}
              aria-haspopup="menu"
              onClick={() => setMenuOpen((v) => !v)}
              className="inline-flex min-h-11 w-11 items-center justify-center rounded-control border border-outline-variant bg-surface text-on-surface-muted transition-colors hover:text-on-surface"
            >
              <MoreHorizontal size={19} aria-hidden />
            </button>
            {menuOpen && (
              <div role="menu" aria-label="More actions" className="absolute right-0 z-20 mt-1.5 flex w-56 flex-col rounded-card border border-outline-variant bg-surface p-1.5 shadow-[0_8px_24px_rgba(24,24,23,0.12)]">
                <button
                  type="button"
                  role="menuitem"
                  aria-pressed={selectMode}
                  onClick={() => { setMenuOpen(false); setSelectMode((v) => !v); setSelected(new Set()); }}
                  className="t-body min-h-11 rounded-control px-3 py-2 text-left text-on-surface transition-colors hover:bg-surface-subtle"
                >
                  {selectMode ? "Done selecting" : "Select several"}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => { setMenuOpen(false); nav.go({ page: "import" }); }}
                  className="t-body flex min-h-11 items-center gap-2 rounded-control px-3 py-2 text-left text-on-surface transition-colors hover:bg-surface-subtle"
                >
                  <Upload size={17} aria-hidden className="text-on-surface-muted" />
                  Bring in a statement
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {reviewCount > 0 && (
        <button
          type="button"
          onClick={() => nav.go({ page: "review" })}
          className="card mt-4 flex min-h-12 w-full items-center justify-between gap-3 px-4 py-2.5 text-left"
        >
          <span className="t-body text-on-surface">
            {reviewCount === 1 ? "One purchase needs a category." : `${reviewCount} purchases need a category.`}
          </span>
          <span className="t-label shrink-0 text-primary underline decoration-2 underline-offset-4">Review</span>
        </button>
      )}

      <NoRateNotice count={unpricedCount} noun="purchases" onAddRate={() => nav.go({ page: "settings" })} />

      {/* Search & filters, per the design's bar. C118.5: the search
          box stays out on its own row with the phone's Filters
          button; everything else folds into the panel below, which
          the phone hides until Filters is tapped (on desktop the
          whole bar shows, as designed). */}
      <div className="mt-4 flex items-center gap-2.5">
        <label className="relative flex min-w-0 flex-1 items-center min-[900px]:max-w-md">
          <span className="sr-only">Search transactions</span>
          <Search size={18} aria-hidden className="pointer-events-none absolute left-3 text-on-surface-subtle" />
          <input
            type="search"
            value={q} onChange={(e) => setQ(e.target.value)}
            placeholder="Search shops, notes, tags"
            className="t-body min-h-11 w-full rounded-control border border-outline-variant bg-surface py-2 pr-3 pl-9 text-on-surface outline-none placeholder:text-on-surface-subtle focus:border-primary"
          />
        </label>
        <button
          type="button"
          aria-expanded={filtersOpen}
          onClick={() => setFiltersOpen((v) => !v)}
          className="t-label inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-control border border-outline-variant bg-surface px-3.5 text-on-surface min-[900px]:hidden"
        >
          <SlidersHorizontal size={17} aria-hidden className="text-on-surface-muted" />
          Filters
          {activeFilterCount > 0 && (
            <span className="num inline-flex min-w-5 items-center justify-center rounded-full bg-primary px-1 text-[11px] font-bold text-white" aria-label={`${activeFilterCount} on`}>
              {activeFilterCount}
            </span>
          )}
          <ChevronDown size={15} aria-hidden className={`text-on-surface-muted transition-transform ${filtersOpen ? "rotate-180" : ""}`} />
        </button>
      </div>
      <div className={`mt-2.5 flex-wrap items-center gap-2.5 min-[900px]:mt-4 min-[900px]:flex ${filtersOpen ? "flex" : "hidden"}`}>
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filter transactions">
          {([["all", "All"], ["uncategorized", "No category"], ["large", "Large"], ["income", "Money in"]] as [Filter, string][]).map(([f, label]) => (
            <button key={f} type="button" aria-pressed={filter === f} onClick={() => setFilter(f)} className={chipCls(filter === f)}>
              {label}
            </button>
          ))}
        </div>
        <label className="flex min-w-0 flex-1 basis-40 items-center gap-2 min-[500px]:flex-none min-[500px]:basis-auto">
          <span className="sr-only">Account</span>
          <select value={accountFilter} onChange={(e) => setAccountFilter(e.target.value)} className="t-body min-h-11 w-full min-w-0 rounded-control border border-outline-variant bg-surface px-2.5 py-2 text-on-surface min-[500px]:w-auto min-[500px]:max-w-44">
            <option value="">Every account</option>
            {data.accounts.filter((a) => a.active).map((a) => (
              <option key={a.accountId} value={a.accountId}>{a.name}</option>
            ))}
          </select>
        </label>
        <label className="flex min-w-0 flex-1 basis-40 items-center gap-2 min-[500px]:flex-none min-[500px]:basis-auto">
          <span className="sr-only">Category</span>
          <select value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)} className="t-body min-h-11 w-full min-w-0 rounded-control border border-outline-variant bg-surface px-2.5 py-2 text-on-surface min-[500px]:w-auto min-[500px]:max-w-44">
            <option value="">Every category</option>
            {data.categories.filter((c) => c.active).map((c) => (
              <option key={c.categoryId} value={c.categoryId}>{c.name}</option>
            ))}
          </select>
        </label>
        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          {/* C81: the month control — one month, all months, or a range. */}
          <div className="inline-flex items-center rounded-control border border-outline-variant bg-surface-muted p-0.5" role="group" aria-label="Which months to show">
            {([["month", "Month"], ["all", "All months"], ["range", "Date range"]] as const).map(([m, label]) => (
              <button
                key={m}
                type="button"
                aria-pressed={mode === m}
                onClick={() => setMode(m)}
                className={`t-label-sm rounded-sm px-2 py-1 ${mode === m ? "bg-surface font-bold text-on-surface shadow-[0_1px_2px_rgba(24,24,23,0.04)]" : "text-on-surface-muted"}`}
              >
                {label}
              </button>
            ))}
          </div>
          {mode === "month" && (
            <span className="flex items-center gap-1">
              <button type="button" aria-label="Previous month" onClick={() => setMonth(addMonths(month, -1))} className="flex h-8 w-8 items-center justify-center rounded-sm text-on-surface-muted transition-colors hover:bg-surface-subtle hover:text-on-surface">
                <ChevronLeft size={18} aria-hidden />
              </button>
              <span className="t-body-sm num px-1 text-on-surface-muted">{searching ? "Every month" : monthLabel(month)}</span>
              <button type="button" aria-label="Next month" onClick={() => setMonth(addMonths(month, 1))} className="flex h-8 w-8 items-center justify-center rounded-sm text-on-surface-muted transition-colors hover:bg-surface-subtle hover:text-on-surface">
                <ChevronRight size={18} aria-hidden />
              </button>
            </span>
          )}
          {mode === "range" && (
            <span className="flex flex-wrap items-center gap-1.5">
              <label className="flex items-center gap-1.5">
                <span className="t-body-sm text-on-surface-muted">From</span>
                <input type="date" aria-label="From date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} className="t-body min-h-9 rounded-control border border-outline-variant bg-surface px-2 py-1 text-on-surface" />
              </label>
              <label className="flex items-center gap-1.5">
                <span className="t-body-sm text-on-surface-muted">To</span>
                <input type="date" aria-label="To date" value={toDate} onChange={(e) => setToDate(e.target.value)} className="t-body min-h-9 rounded-control border border-outline-variant bg-surface px-2 py-1 text-on-surface" />
              </label>
            </span>
          )}
        </div>
      </div>
      {searching && <p className="t-body-sm mt-2 text-on-surface-muted">Searching looks through every month, not just this one.</p>}
      {!searching && mode === "all" && <p className="t-body-sm mt-2 text-on-surface-muted">Showing purchases from every month.</p>}
      {!searching && mode === "range" && <p className="t-body-sm mt-2 text-on-surface-muted">Showing purchases in the date range.</p>}

      {selectMode && selected.size > 0 && (
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <p className="t-body-strong">{selected.size} chosen</p>
          <Button onClick={() => setBulkOpen(true)}>File them together</Button>
          <TextButton onClick={() => setSelected(new Set())}>Clear</TextButton>
        </div>
      )}

      {/* Day-grouped list + details panel. Below 900px the panel becomes a
          bottom sheet over the list; at 900px and up it sits on the right.
          C127 point 2: the panel — placeholder included — exists only
          when a purchase is chosen; before that the list uses the
          full width, so shop and category names are not squeezed. */}
      <div ref={gridRef} className={`mt-4 grid items-start gap-5 ${openTxn ? "min-[900px]:grid-cols-12" : ""}`}>
        <div className={`min-w-0 ${openTxn ? "min-[900px]:col-span-8" : ""}`}>
          {rows.length === 0 ? (
            <div className="card px-5">
              <EmptyState title="Nothing matches." body="Try a different search, a different month above, or clear the account and category filters." />
            </div>
          ) : monthGrouped ? (
            /* C118.6: All months / a date range — grouped by month,
               one line per purchase, the date in the row, and the
               number found and the total at the top. */
            <div className="flex flex-col gap-3">
              <p className="t-body num text-on-surface-muted" aria-live="polite">
                {rows.length} {rows.length === 1 ? "purchase" : "purchases"} found · {formatMoney(-foundTotal, { plus: true, cents: true })}
              </p>
              {monthGroups.map((g) => (
                <section
                  key={g.key}
                  className="overflow-hidden rounded-card border border-outline-variant bg-surface shadow-[0_1px_2px_rgba(24,24,23,0.04)]"
                  aria-label={monthLabel(g.key)}
                >
                  <div className="flex min-h-12 items-center justify-between gap-3 border-b border-outline-variant bg-surface-subtle px-4 py-2 min-[900px]:px-5">
                    <span className="t-label text-on-surface">{monthLabel(g.key)}</span>
                    <span className={`t-body-sm num font-bold ${g.total === 0 ? "text-on-surface-subtle" : "text-on-surface"}`}>
                      {formatMoney(-g.total, { plus: true, cents: true })}
                    </span>
                  </div>
                  <div className="divide-y divide-outline-variant">
                    {g.items.map((t) => {
                      const uncat = isUncategorized(t);
                      const isOpen = openId === t.txnId;
                      const openDetails = () => (selectMode ? toggle(t.txnId) : setOpenId(isOpen ? null : t.txnId));
                      return (
                        <div key={t.txnId} className={isOpen ? "bg-primary-container/40" : ""}>
                          <div className="flex items-stretch">
                            {selectMode && (
                              <label className="flex min-w-11 items-center justify-center">
                                <span className="sr-only">Choose {txnLabel(t)}</span>
                                <input type="checkbox" checked={selected.has(t.txnId)} onChange={() => toggle(t.txnId)} className="size-5" />
                              </label>
                            )}
                            <div
                              role="button"
                              tabIndex={0}
                              aria-current={isOpen ? "true" : undefined}
                              aria-label={`${txnLabel(t)}, ${signedAmount(t, accountCcy.get(t.accountId) ?? mainCurrencyOf(data))} — see details`}
                              onClick={openDetails}
                              onKeyDown={(e) => {
                                if (e.target !== e.currentTarget) return;
                                if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openDetails(); }
                              }}
                              className={`flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-3 px-4 py-2 text-left transition-colors hover:bg-surface-subtle min-[900px]:px-5 ${tier === "wide" ? "" : "flex-wrap"}`}
                            >
                              <span className="t-body-sm num w-24 shrink-0 text-on-surface-muted">{rowDateLabel(t.date, today)}</span>
                              {/* C127 point 2: below the wide tier the
                                  shop and category names wrap instead
                                  of being cut off with "…". */}
                              <span className={`min-w-0 flex-1 ${tier === "wide" ? "truncate" : "break-words"} ${isOpen ? "t-body-strong" : "t-body"} text-on-surface`}>{txnLabel(t)}</span>
                              <span className={`t-body-sm ${tier === "compact" ? "block w-full pl-[6.75rem]" : tier === "mid" ? "block max-w-64 break-words" : "hidden max-w-40 truncate min-[500px]:block"} ${uncat ? "font-semibold text-warning" : "text-on-surface-muted"}`}>
                                {uncat ? "No category yet" : t.category}
                              </span>
                              <span className={`t-body num shrink-0 text-right font-medium ${amountClass(t)}`}>
                                {signedAmount(t, accountCcy.get(t.accountId) ?? mainCurrencyOf(data))}
                              </span>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
              ))}
            </div>
          ) : (
            <div className="flex flex-col gap-3 min-[900px]:gap-0 min-[900px]:overflow-hidden min-[900px]:rounded-card min-[900px]:border min-[900px]:border-outline-variant min-[900px]:bg-surface min-[900px]:shadow-[0_1px_2px_rgba(24,24,23,0.04)]">
              {/* Table header, desktop only. The Amount column has a fixed
                  width (not auto) so Category and Account sit in exactly
                  the same place in every day group, all down the page. */}
              <div
                className={`${tier === "compact" ? "hidden" : "grid"} gap-3 bg-surface-subtle px-5 py-2.5`}
                style={{ gridTemplateColumns: tier === "wide" ? "minmax(0,5fr) minmax(0,3fr) minmax(0,3fr) 7rem" : "minmax(0,5fr) minmax(0,3fr) 7rem" }}
                aria-hidden
              >
                <span className="t-label text-on-surface-muted">Shop</span>
                <span className="t-label text-on-surface-muted">Category</span>
                {tier === "wide" && <span className="t-label text-on-surface-muted">Account</span>}
                <span className="t-label text-right text-on-surface-muted">Amount</span>
              </div>
              {groups.map((g, gi) => (
                <section
                  key={g.date}
                  className={`overflow-hidden rounded-card border border-outline-variant bg-surface shadow-[0_1px_2px_rgba(24,24,23,0.04)] min-[900px]:rounded-none min-[900px]:border-x-0 min-[900px]:border-t-0 min-[900px]:shadow-none ${gi === groups.length - 1 ? "min-[900px]:border-b-0" : ""}`}
                >
                  <div className="flex min-h-12 items-center justify-between gap-3 border-b border-outline-variant bg-surface-subtle px-4 py-2 min-[900px]:px-5">
                    <span className="t-label text-on-surface min-[900px]:text-on-surface-muted">{dayLabel(g.date, today)}</span>
                    <span className={`t-body-sm num min-[900px]:font-bold ${g.total === 0 ? "text-on-surface-subtle" : "text-on-surface-muted min-[900px]:text-on-surface"}`}>
                      {formatMoney(-g.total, { plus: true, cents: true })}
                    </span>
                  </div>
                  <div className="divide-y divide-outline-variant">
                    {g.items.map((t) => {
                      const cat = catOf(t);
                      const uncat = isUncategorized(t);
                      const splits = childCount.get(t.txnId) ?? 0;
                      const isOpen = openId === t.txnId;
                      const openDetails = () => (selectMode ? toggle(t.txnId) : setOpenId(isOpen ? null : t.txnId));
                      // C64: clicking the category opens the inline
                      // picker in the row — never the details panel.
                      const openCatPicker = (e: { stopPropagation: () => void }) => {
                        e.stopPropagation();
                        setCatEditId(catEditId === t.txnId ? null : t.txnId);
                      };
                      // C63: clicking the shop's name opens its page.
                      const openShop = (e: { stopPropagation: () => void }) => {
                        e.stopPropagation();
                        if (t.merchant) nav.go({ page: "merchant", name: t.merchant });
                      };
                      return (
                        <div key={t.txnId} className={isOpen ? "bg-primary-container/40" : ""}>
                          <div className="flex items-stretch">
                          {selectMode && (
                            <label className="flex min-w-11 items-center justify-center">
                              <span className="sr-only">Choose {txnLabel(t)}</span>
                              <input type="checkbox" checked={selected.has(t.txnId)} onChange={() => toggle(t.txnId)} className="size-5" />
                            </label>
                          )}
                          <div
                            role="button"
                            tabIndex={0}
                            aria-current={isOpen ? "true" : undefined}
                            aria-label={`${txnLabel(t)}, ${signedAmount(t, accountCcy.get(t.accountId) ?? mainCurrencyOf(data))} — see details`}
                            onClick={openDetails}
                            onKeyDown={(e) => {
                              if (e.target !== e.currentTarget) return;
                              if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openDetails(); }
                            }}
                            style={{ gridTemplateColumns: tier === "wide" ? "minmax(0,5fr) minmax(0,3fr) minmax(0,3fr) 7rem" : tier === "mid" ? "minmax(0,5fr) minmax(0,3fr) 7rem" : "minmax(0,1fr) auto" }}
                            className="grid min-h-14 min-w-0 flex-1 cursor-pointer items-center gap-3 px-4 py-2.5 text-left transition-colors hover:bg-surface-subtle min-[900px]:px-5"
                          >
                            <span className="flex min-w-0 items-center gap-2.5">
                              <ShopCircle name={txnLabel(t)} size={28} />
                              <span className="min-w-0">
                                {t.merchant ? (
                                  <button
                                    type="button"
                                    onClick={openShop}
                                    aria-label={`See everything from ${t.merchant}`}
                                    className={`block max-w-full truncate text-left hover:underline ${isOpen ? "t-body-strong" : "t-body"} text-on-surface`}
                                  >
                                    {txnLabel(t)}
                                  </button>
                                ) : (
                                  <span className={`block truncate ${isOpen ? "t-body-strong" : "t-body"} text-on-surface`}>{txnLabel(t)}</span>
                                )}
                                {/* C127 point 2: under the shop's name,
                                    the compact tier carries category ·
                                    account (its columns are gone) and
                                    the mid tier carries the account
                                    alone (its column is gone) — shown
                                    by the measured tier, not the screen. */}
                                <span className={`t-body-sm truncate text-on-surface-muted ${tier === "wide" ? "hidden" : "block"}`}>
                                  {tier === "mid" ? (
                                    <>{t.accountName}{splits > 0 ? ` · Split (${splits})` : ""}{t.pending ? " · still clearing" : ""}</>
                                  ) : splits > 0 ? (
                                    <>Split ({splits}) · {t.accountName}</>
                                  ) : (
                                    <>
                                      <button
                                        type="button"
                                        onClick={openCatPicker}
                                        aria-label={`Change the category for ${txnLabel(t)}`}
                                        className={uncat ? "font-semibold text-warning" : "text-on-surface-muted underline-offset-2 hover:underline"}
                                      >
                                        {uncat ? "No category yet" : t.category}
                                      </button>
                                      {` · ${t.accountName}`}
                                    </>
                                  )}
                                  {tier === "compact" && t.pending ? " · still clearing" : ""}
                                </span>
                              </span>
                            </span>
                            <span className={`${tier === "compact" ? "hidden" : "flex"} min-w-0 items-center gap-1.5 overflow-hidden`}>
                              {/* One label only: a purchase with no category
                                  says just that (it is also the one to
                                  check); a filed purchase that still
                                  needs a look gets its category plus the
                                  "To check" pill. Neither wraps. The
                                  label is the C64 picker trigger. */}
                              {uncat ? (
                                <button
                                  type="button"
                                  onClick={openCatPicker}
                                  aria-label={`Give ${txnLabel(t)} a category`}
                                  className="t-body-sm font-semibold whitespace-nowrap text-warning hover:underline"
                                >
                                  No category yet
                                </button>
                              ) : (
                                <>
                                  {cat && <CatTile name={cat.name} kind={kindOf(cat)} size={20} iconSize={13} />}
                                  <button
                                    type="button"
                                    onClick={openCatPicker}
                                    aria-label={`Change the category for ${txnLabel(t)}`}
                                    className="t-body-sm min-w-0 truncate text-left text-on-surface hover:underline"
                                  >
                                    {t.category}
                                  </button>
                                  {t.needsReview && <span className="shrink-0"><Pill tone="warning">To check</Pill></span>}
                                </>
                              )}
                            </span>
                            <span className={`t-body-sm truncate text-on-surface-muted ${tier === "wide" ? "block" : "hidden"}`}>
                              {t.accountName}
                              {t.pending ? " · still clearing" : ""}
                              {t.splitParentId ? " · part of a split" : ""}
                            </span>
                            <span className={`t-body num shrink-0 text-right font-medium ${amountClass(t)}`}>
                              {signedAmount(t, accountCcy.get(t.accountId) ?? mainCurrencyOf(data))}
                            </span>
                          </div>
                          </div>
                          {catEditId === t.txnId && (
                            <InlineCategoryPicker txn={t} onClose={() => setCatEditId(null)} />
                          )}
                        </div>
                      );
                    })}
                  </div>
                </section>
              ))}
            </div>
          )}
          {rows.length > visibleCount && (
            <div ref={sentinelRef} className="py-4 text-center">
              <Button onClick={() => setVisibleCount((c) => c + 120)}>Show more purchases</Button>
              <p className="t-body-sm mt-1 text-on-surface-muted">Showing {Math.min(visibleCount, rows.length)} of {rows.length}</p>
            </div>
          )}
        </div>

        {/* Desktop: the details panel on the right — only while a
            purchase is chosen (C127 point 2). There is no placeholder
            panel: before a choice, the list above has the full width. */}
        {openTxn ? (
          <div data-no-swipe="true" className="fixed inset-0 z-40 flex items-end justify-center bg-[rgb(24_24_23/0.25)] min-[900px]:static min-[900px]:z-auto min-[900px]:col-span-4 min-[900px]:block min-[900px]:bg-transparent">
            <button type="button" aria-label="Close details" onClick={() => setOpenId(null)} className="absolute inset-0 min-[900px]:hidden" />
            <aside className="card relative max-h-[88dvh] w-full overflow-y-auto rounded-b-none p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] min-[900px]:sticky min-[900px]:top-6 min-[900px]:max-h-none min-[900px]:overflow-visible min-[900px]:rounded-b-card min-[900px]:pb-5">
              <TxnDetails key={openTxn.txnId} id={openTxn.txnId} onClose={() => setOpenId(null)} />
            </aside>
          </div>
        ) : null}
      </div>

      <Sheet title="File them together" open={bulkOpen} onClose={() => setBulkOpen(false)}>
        <p className="mb-3 text-[var(--ink-2)]">Every chosen purchase gets this category.</p>
        <CategoryPicker value={null} onPick={(c) => void bulkCategorize(c.categoryId)} />
      </Sheet>

      <AddTransaction open={addOpen} onClose={() => setAddOpen(false)} />
    </>
  );
}

/** C64: change a purchase's category right in its row. Clicking the
 *  category opens this searchable list under the row — the details
 *  panel never opens. Choosing a category saves at once, with Undo,
 *  and the list offers "Always use this for {shop}" (the same
 *  always-file rule the details panel sets). Keyboard: the arrows
 *  move, Enter chooses, Escape closes. A purchase whose month is
 *  closed asks before it changes, like everywhere else. */
function InlineCategoryPicker({ txn, onClose }: { txn: ServerTxn; onClose: () => void }) {
  const data = useData();
  const act = useAct();
  const [q, setQ] = useState("");
  const [highlight, setHighlight] = useState(0);
  const [always, setAlways] = useState(false);
  const [confirmClosed, setConfirmClosed] = useState<ServerCategory | null>(null);
  const txnMonth = txn.date.slice(0, 7);
  const closedOn = data.settings[`closed:${txnMonth}`] ?? "";

  const cats = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return data.categories
      .filter((c) => c.active && c.categoryId && (!needle || c.name.toLowerCase().includes(needle)))
      .sort((a, b) => kindSortIndex(kindOf(a)) - kindSortIndex(kindOf(b)) || a.name.localeCompare(b.name));
  }, [data, q]);
  useEffect(() => { setHighlight(0); }, [q]);

  const save = async (c: ServerCategory) => {
    const r = await act(() => api.categorize({ txnIds: [txn.txnId], categoryId: c.categoryId, always }), {
      undoToast: `Filed under ${c.name}.`,
      optimistic: (d) => patchCategorize(d, [txn.txnId], c.categoryId),
    });
    if (r) onClose();
  };
  const pick = (c: ServerCategory) => {
    if (closedOn) { setConfirmClosed(c); return; }
    void save(c);
  };
  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (e.key === "Escape") { e.preventDefault(); onClose(); }
    else if (e.key === "ArrowDown") { e.preventDefault(); setHighlight((h) => Math.min(Math.max(0, cats.length - 1), h + 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setHighlight((h) => Math.max(0, h - 1)); }
    else if (e.key === "Enter") { e.preventDefault(); const c = cats[highlight]; if (c) pick(c); }
  };

  return (
    <div
      className="border-t border-outline-variant bg-surface-subtle/70 px-4 py-3 min-[900px]:px-5"
      onKeyDown={onKeyDown}
      role="group"
      aria-label={`Change the category for ${txnLabel(txn)}`}
    >
      {confirmClosed ? (
        <div>
          <p className="t-body text-on-surface">
            {monthLabel(txnMonth)} is closed. Change this purchase&apos;s category to {confirmClosed.name} anyway?
          </p>
          <div className="mt-2.5 flex flex-wrap gap-2.5">
            <PrimaryButton onClick={() => void save(confirmClosed)}>Change it</PrimaryButton>
            <OutlineButton onClick={() => setConfirmClosed(null)}>Cancel</OutlineButton>
          </div>
        </div>
      ) : (
        <>
          <label className="relative flex items-center">
            <span className="sr-only">Find a category for {txnLabel(txn)}</span>
            <Search size={16} aria-hidden className="pointer-events-none absolute left-2.5 text-on-surface-subtle" />
            <input
              type="search"
              autoFocus
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Type to find one…"
              className="t-body min-h-10 w-full rounded-control border border-outline-variant bg-surface py-1.5 pr-3 pl-8 text-on-surface outline-none placeholder:text-on-surface-subtle focus:border-primary"
            />
          </label>
          <div className="mt-1.5 max-h-56 overflow-y-auto">
            {cats.map((c, i) => (
              <button
                key={c.categoryId}
                type="button"
                onMouseEnter={() => setHighlight(i)}
                onClick={() => pick(c)}
                aria-current={txn.categoryId === c.categoryId ? "true" : undefined}
                className={`flex min-h-10 w-full items-center gap-2.5 rounded-sm px-2 py-1.5 text-left ${i === highlight ? "bg-primary-container" : ""}`}
              >
                <CatTile name={c.name} kind={kindOf(c)} size={22} iconSize={14} />
                <span className={`t-body min-w-0 flex-1 truncate ${txn.categoryId === c.categoryId ? "font-bold text-on-surface" : "text-on-surface"}`}>{c.name}</span>
                {txn.categoryId === c.categoryId && <span aria-hidden className="text-primary">✓</span>}
              </button>
            ))}
            {cats.length === 0 && <p className="t-body py-2 text-on-surface-muted">No category matches that.</p>}
          </div>
          {txn.merchant && (
            <label className="mt-2 flex min-h-10 items-center gap-2.5 border-t border-outline-variant pt-2">
              <input type="checkbox" checked={always} onChange={(e) => setAlways(e.target.checked)} className="size-5 shrink-0" />
              <span className="t-body text-on-surface">Always use this for {txn.merchant}</span>
            </label>
          )}
        </>
      )}
    </div>
  );
}

/** The transaction details panel: everything the old transaction page did —
 *  change category (with the always-file rule), split across categories,
 *  note, tags, exclude from reports, merchant history, paid-from-goal —
 *  with the same actions, confirmations and undo. */
function TxnDetails({ id, onClose }: { id: string; onClose: () => void }) {
  const data = useData();
  const { today } = useMonth();
  const nav = useNav();
  const act = useAct();
  const [catOpen, setCatOpen] = useState(false);
  const [always, setAlways] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [tags, setTags] = useState<string | null>(null);
  const [splitOpen, setSplitOpen] = useState(false);
  const [parts, setParts] = useState<{ categoryId: string | null; name: string; text: string }[]>([
    { categoryId: null, name: "", text: "" },
    { categoryId: null, name: "", text: "" },
  ]);
  const [splitError, setSplitError] = useState("");
  const [pickPart, setPickPart] = useState<number | null>(null);

  const t = data.transactions.find((x) => x.txnId === id);
  const children = useMemo(
    () => data.transactions.filter((x) => x.splitParentId === id && !x.deletedAt),
    [data, id],
  );
  const goal = t?.paidFromGoalId ? data.goals.find((g) => g.goalId === t.paidFromGoalId) : undefined;
  const mapping = t ? data.merchants.find((m) => m.merchant.toLowerCase() === t.merchant.toLowerCase()) : undefined;
  const account = t ? data.accounts.find((a) => a.accountId === t.accountId) : undefined;
  const cat = t ? data.categories.find((c) => c.categoryId === t.categoryId) : undefined;

  if (!t) {
    return <p className="t-body text-on-surface-muted">That purchase isn't here anymore.</p>;
  }

  const uncat = isUncategorized(t);
  const catName = uncat ? "No category yet" : t.category;
  const noteValue = note ?? t.note;
  const tagsValue = tags ?? t.tags;
  const tagList = tagsValue.split(",").map((s) => s.trim()).filter(Boolean);
  const when = whenText(t.date, today);
  const whenCap = when.charAt(0).toUpperCase() + when.slice(1);

  const saveNote = async () => {
    if (note === null || note === t.note) return;
    await act(() => api.setTxnNote({ txnId: id, note }), { toast: "Note saved.", optimistic: (d) => patchTxn(d, id, { note }) });
  };
  const saveTags = async () => {
    if (tags === null || tags === t.tags) return;
    await act(() => api.setTxnTags({ txnIds: [id], tags }), { toast: "Tags saved.", optimistic: (d) => patchTxn(d, id, { tags }) });
  };

  const doSplit = async () => {
    const filled = parts.filter((p) => p.text.trim() !== "");
    if (filled.length < 2) { setSplitError("Give at least two parts amounts."); return; }
    if (filled.some((p) => !p.categoryId)) { setSplitError("Pick a category for each part."); return; }
    const parsed = filled.map((p) => ({ categoryId: p.categoryId!, amountCents: parseAmountInput(p.text) ?? NaN, note: "" }));
    if (parsed.some((p) => !Number.isFinite(p.amountCents) || p.amountCents <= 0)) { setSplitError("Each part needs an amount over zero."); return; }
    const total = parsed.reduce((s, p) => s + p.amountCents, 0);
    if (total !== toCents(t.amount)) {
      setSplitError(`The parts add up to ${formatMoneyCcy(total, account?.currency || mainCurrencyOf(data))}, but the purchase is ${formatMoneyCcy(toCents(t.amount), account?.currency || mainCurrencyOf(data))}. They have to match.`);
      return;
    }
    const r = await act(() => api.splitTransaction({ txnId: id, parts: parsed }), { undoToast: "Split into parts." });
    if (r) setSplitOpen(false);
  };

  const labelCls = "t-label text-on-surface-muted";

  return (
    <>
      <header className="flex items-start justify-between gap-3 border-b border-outline-variant pb-4">
        <div className="flex min-w-0 items-center gap-3">
          <ShopCircle name={txnLabel(t)} size={40} />
          <div className="min-w-0">
            <h2 className="t-title truncate text-on-surface">{txnLabel(t)}</h2>
            <p className="t-body-sm truncate text-on-surface-subtle">
              {whenCap} · {t.accountName}
              {t.pending ? " · still clearing" : ""}
            </p>
          </div>
        </div>
        <div className="flex shrink-0 items-start gap-1">
          <span className={`t-headline-md num ${amountClass(t)}`}>{signedAmount(t, account?.currency || mainCurrencyOf(data))}</span>
          <button type="button" aria-label="Close details" onClick={onClose} className="-mr-2 -mt-1 flex size-10 items-center justify-center text-on-surface-muted">
            <X size={20} aria-hidden />
          </button>
        </div>
      </header>

      {t.description && t.description !== txnLabel(t) && (
        <p className="t-body-sm mt-3 text-on-surface-subtle">On the statement: {t.description}</p>
      )}
      {goal && <p className="t-body mt-3 text-on-surface">Paid from the goal “{goal.name}”, so it doesn't count against this month's budget.</p>}
      {(uncat || t.needsReview) && (
        <p className="mt-3"><Pill tone="warning">{uncat ? "No category yet" : "To check"}</Pill></p>
      )}
      {/* C63: the way to the shop's page sits near the top of the
          details now, not as a small link at the bottom. */}
      {t.merchant && (
        <div className="mt-4">
          <OutlineButton onClick={() => { onClose(); nav.go({ page: "merchant", name: t.merchant }); }}>
            See all from {t.merchant}
          </OutlineButton>
        </div>
      )}

      {/* Category */}
      <div className="mt-5 flex flex-col gap-1.5">
        <span className={labelCls}>Category</span>
        <button
          type="button"
          onClick={() => setCatOpen(true)}
          className="flex min-h-11 w-full items-center justify-between rounded-control border border-outline-variant bg-surface-subtle px-3 py-2 transition-colors hover:border-outline"
        >
          <span className="inline-flex min-w-0 items-center gap-2">
            {cat && <CatTile name={cat.name} kind={kindOf(cat)} size={24} iconSize={15} />}
            <span className={`t-body truncate ${uncat ? "font-semibold text-warning" : "text-on-surface"}`}>{catName}</span>
          </span>
          <ChevronDown size={18} aria-hidden className="shrink-0 text-on-surface-subtle" />
        </button>
        {mapping?.defaultCategory && (
          <p className="t-body-sm text-on-surface-muted">{t.merchant} is usually filed under {mapping.defaultCategory}.</p>
        )}
        <WhyCategoryLine txnId={id} />
        <span>
          <MakeRuleButton txnId={id} />
        </span>
      </div>

      {/* Account */}
      <div className="mt-4 flex items-center justify-between gap-3">
        <span className={labelCls}>Account</span>
        <span className="t-body num text-on-surface">{t.accountName}{account?.last4 ? ` ••${account.last4}` : ""}</span>
      </div>

      {/* Split across categories */}
      <div className="mt-5 flex flex-col gap-2 border-t border-outline-variant pt-4">
        <div className="flex items-center justify-between gap-2">
          <span className={labelCls}>Split across categories</span>
          {children.length > 0 && <span className="t-label-sm text-primary">{children.length} categories</span>}
        </div>
        {children.length > 0 ? (
          <>
            <div className="flex flex-col gap-1.5">
              {children.map((c) => {
                const cc = data.categories.find((x) => x.categoryId === c.categoryId);
                return (
                  <div key={c.txnId} className="flex items-center justify-between rounded-control border border-outline-variant bg-surface-subtle px-3 py-2">
                    <span className="inline-flex min-w-0 items-center gap-2">
                      {cc && <CatTile name={cc.name} kind={kindOf(cc)} size={20} iconSize={13} />}
                      <span className="t-body-sm truncate text-on-surface">{c.category || "No category"}</span>
                    </span>
                    <span className="t-body-sm num text-on-surface">{formatMoneyCcy(toCents(c.amount), account?.currency || mainCurrencyOf(data), { cents: true })}</span>
                  </div>
                );
              })}
            </div>
            <OutlineButton
              onClick={() => void act(() => api.unsplitTransaction({ txnId: id }), { undoToast: "Back to one purchase. The note is unchanged." })}
            >
              Put it back together
            </OutlineButton>
          </>
        ) : t.splitParentId ? (
          <p className="t-body-sm text-on-surface-muted">This is one part of a split purchase.</p>
        ) : (
          <OutlineButton onClick={() => setSplitOpen(true)}>Split this purchase</OutlineButton>
        )}
      </div>

      {/* C83: counting a transfer toward a goal. */}
      {isTransferTxn(data, t) && <TransferGoalSection txn={t} />}

      {/* Note */}
      <label className="mt-5 flex flex-col gap-1.5">
        <span className={labelCls}>Note</span>
        <input
          {...FIELDS.setTxnNote.note}
          type="text"
          value={noteValue}
          onChange={(e) => setNote(e.target.value)}
          onBlur={() => void saveNote()}
          placeholder="Anything worth remembering"
          className="t-body min-h-11 w-full rounded-control border border-outline-variant bg-surface px-3 py-2 text-on-surface outline-none placeholder:text-on-surface-subtle focus:border-primary"
        />
      </label>
      <p className="t-body-sm mt-1 text-on-surface-muted">A note never files the purchase or clears it from Review.</p>

      {/* Tags */}
      <div className="mt-4 flex flex-col gap-1.5">
        <span className={labelCls}>Tags</span>
        {tagList.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            {tagList.map((tag) => (
              <span key={tag} className="t-label-sm inline-flex items-center rounded-full bg-surface-muted px-2.5 py-1 text-on-surface">#{tag}</span>
            ))}
          </div>
        )}
        <label className="block">
          <span className="sr-only">Tags, separated by commas</span>
          <input
            {...FIELDS.setTxnTags.tags}
            type="text"
            value={tagsValue}
            onChange={(e) => setTags(e.target.value)}
            onBlur={() => void saveTags()}
            placeholder="trip, gift, work…"
            className="t-body min-h-11 w-full rounded-control border border-outline-variant bg-surface px-3 py-2 text-on-surface outline-none placeholder:text-on-surface-subtle focus:border-primary"
          />
        </label>
      </div>

      {/* More */}
      <div className="mt-5 border-t border-outline-variant pt-3">
        <label className="flex min-h-11 items-center justify-between gap-3">
          <span className="t-body text-on-surface">Leave this out of the budget</span>
          <input
            type="checkbox"
            checked={t.excludeFromReports && !uncat}
            disabled={uncat}
            onChange={(e) => void act(() => api.setTxnExcluded({ txnId: id, excluded: e.target.checked }), { toast: e.target.checked ? "Left out of the budget." : "Back in the budget.", optimistic: (d) => patchTxn(d, id, { excludeFromReports: e.target.checked }) })}
            className="size-5 shrink-0"
          />
        </label>
      </div>

      <Sheet title="Change category" open={catOpen} onClose={() => setCatOpen(false)}>
        <CategoryPicker
          value={t.categoryId || null}
          onPick={(c) => {
            void act(() => api.categorize({ txnIds: [id], categoryId: c.categoryId, always }), {
              undoToast: `Filed under ${c.name}.`,
              optimistic: (d) => patchCategorize(d, [id], c.categoryId),
            }).then((r) => { if (r) setCatOpen(false); });
          }}
        />
        {t.merchant && (
          <label className="mt-4 flex min-h-12 items-center gap-3 border-t border-[var(--rule)] pt-3">
            <input type="checkbox" checked={always} onChange={(e) => setAlways(e.target.checked)} className="size-5" />
            Always file {t.merchant} this way
          </label>
        )}
      </Sheet>

      <Sheet title="Split this purchase" open={splitOpen} onClose={() => setSplitOpen(false)}>
        <p className="text-[var(--ink-2)]">The parts have to add up to {formatMoneyCcy(toCents(t.amount), account?.currency || mainCurrencyOf(data), { cents: true })}.</p>
        {parts.map((p, i) => (
          <div key={i} className="mt-4 border-b border-[var(--rule)] pb-3">
            <AmountField id={`split-${id}-${i}`} label={`Part ${i + 1}`} value={p.text} onChange={(v) => setParts((prev) => prev.map((x, j) => (j === i ? { ...x, text: v } : x)))} />
            <button type="button" className="mt-1 min-h-11 font-semibold underline decoration-2 underline-offset-4" onClick={() => setPickPart(i)}>
              {p.name || "Pick a category"}
            </button>
          </div>
        ))}
        <TextButton onClick={() => setParts((prev) => [...prev, { categoryId: null, name: "", text: "" }])}>Add another part</TextButton>
        {splitError && <p role="alert" className="mt-2 text-[var(--over)]">{splitError}</p>}
        <Button look="main" className="mt-4 w-full" onClick={() => void doSplit()}>Split it</Button>
      </Sheet>

      <Sheet title="Pick a category" open={pickPart !== null} onClose={() => setPickPart(null)}>
        <CategoryPicker
          value={null}
          onPick={(c) => {
            if (pickPart !== null) setParts((prev) => prev.map((x, j) => (j === pickPart ? { ...x, categoryId: c.categoryId, name: c.name } : x)));
            setPickPart(null);
          }}
        />
      </Sheet>
    </>
  );
}

function AddTransaction({ open, onClose }: { open: boolean; onClose: () => void }) {
  const data = useData();
  const act = useAct();
  const [merchant, setMerchant] = useState("");
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(() => data.today);
  const [accountId, setAccountId] = useState("");
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [error, setError] = useState("");
  // Every opening starts fresh — today's date in the household's time
  // zone, nothing carried over from the last add.
  useEffect(() => {
    if (open) {
      setDate(data.today);
      setMerchant("");
      setAmount("");
      setCategoryId(null);
      setError("");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open ]);
  const firstAccount = data.accounts.find((a) => a.active)?.accountId ?? "";
  const acct = accountId || firstAccount;

  const save = async () => {
    const value = Number(amount.replace(/[$,]/g, ""));
    if (!merchant.trim()) { setError("Give it a name — the shop, or what it was."); return; }
    if (!Number.isFinite(value) || value === 0) { setError("Enter an amount. Use a minus sign for money coming in."); return; }
    if (!acct) { setError("Pick an account first."); return; }
    const r = await act(() => api.addTransaction({
      merchant: merchant.trim(),
      amountCents: Math.round(Math.abs(value) * 100),
      direction: value < 0 ? "received" : "spent",
      date, accountId: acct, categoryId: categoryId ?? "",
    }), {
      undoToast: "Added.",
      optimistic: (d) => patchAddTxn(d, {
        merchant: merchant.trim(), amountCents: Math.round(Math.abs(value) * 100),
        direction: value < 0 ? "received" : "spent", date, accountId: acct, categoryId: categoryId ?? "",
      }),
    });
    if (r) { setMerchant(""); setAmount(""); setCategoryId(null); onClose(); }
  };

  const inputCls = "t-body mt-1 min-h-11 w-full rounded-control border border-outline-variant bg-surface px-3 py-2 text-on-surface outline-none placeholder:text-on-surface-subtle focus:border-primary";

  return (
    <Sheet title="Add a purchase" open={open} onClose={onClose}>
      <label className="block">
        <span className="t-label text-on-surface">What was it?</span>
        <input {...FIELDS.addTransaction.merchant} value={merchant} onChange={(e) => setMerchant(e.target.value)} className={inputCls} />
      </label>
      <label className="mt-4 block">
        <span className="t-label text-on-surface">Amount</span>
        <input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" placeholder="24.50, or -1200 for money in" className={inputCls} />
      </label>
      <label className="mt-4 block">
        <span className="t-label text-on-surface">Date</span>
        <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={inputCls} />
      </label>
      <div className="mt-4">
        <AccountPicker value={acct} onPick={setAccountId} />
      </div>
      <p className="t-label mt-4 text-on-surface">Category</p>
      <CategoryPicker value={categoryId} autoFocus={false} onPick={(c) => setCategoryId(c.categoryId)} />
      {error && <p role="alert" className="mt-2 text-[var(--over)]">{error}</p>}
      <PrimaryButton className="mt-5 w-full" onClick={() => void save()}>Add it</PrimaryButton>
    </Sheet>
  );
}
