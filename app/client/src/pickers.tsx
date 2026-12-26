import { useMemo, useState } from "react";
import { useData } from "./data";
import { kindOf, type ServerCategory } from "./adapter";
import { currencyName, orderedCurrencyCodes } from "./currency";
import { getMainCurrency } from "./money";
import { GroupTile, ViewBySwitch } from "./design";
import { groupIdOf, groupsOf, useViewBy } from "./groups";

const KIND_LABEL: Record<string, string> = {
  bill: "Monthly bills", everyday: "Everyday spending", irregular: "Non-Monthly/Annual", annual: "Non-Monthly/Annual", saving: "Saving", income: "Income", transfer: "Transfers",
};
export const KIND_ORDER = ["bill", "everyday", "irregular", "saving", "income", "transfer"] as const;

/** Sort position for a display kind (Annual sits between Bills and
 *  Non-monthly). KIND_ORDER stays the stored-kind list — Annual is an
 *  attribute, never a stored kind. */
const KIND_SORT: string[] = ["bill", "everyday", "annual", "irregular", "saving", "income", "transfer"];
export const kindSortIndex = (kind: string): number => {
  const i = KIND_SORT.indexOf(kind);
  return i === -1 ? 99 : i;
};

export function CategoryPicker({ value, onPick, autoFocus = true }: {
  value: string | null; onPick: (c: ServerCategory) => void; autoFocus?: boolean;
}) {
  const data = useData();
  const [q, setQ] = useState("");
  // C141: the picker starts on Group (what a category is about); the
  // switch is remembered like every other surface's.
  const [viewBy, setViewBy] = useViewBy("picker");
  const searching = q.trim() !== "";
  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    // C141 point 6: a category switched off is hidden — until it is
    // typed for, when it is found and marked Off (picking it files
    // the purchase; the category itself stays off).
    const pool = data.categories.filter((c) => c.categoryId && (c.active || needle !== ""));
    const hits = pool.filter((c) => !needle || c.name.toLowerCase().includes(needle));
    if (viewBy === "group") {
      const order = new Map(groupsOf(data).map((g, i) => [g.id, i]));
      return hits.sort((a, b) =>
        (order.get(groupIdOf(data, a)) ?? 99) - (order.get(groupIdOf(data, b)) ?? 99)
        || a.name.localeCompare(b.name));
    }
    return hits.sort((a, b) => kindSortIndex(kindOf(a)) - kindSortIndex(kindOf(b)) || a.name.localeCompare(b.name));
  }, [data, q, viewBy]);
  const groups = useMemo(() => groupsOf(data), [data]);
  const headingOf = (c: ServerCategory): string =>
    viewBy === "group"
      ? (groups.find((g) => g.id === groupIdOf(data, c))?.name ?? "Other")
      : (KIND_LABEL[kindOf(c)] ?? "");
  return (
    // C124: the picker holds its height while typing — the sheet used
    // to shrink to whatever the filtered list left, dropping the box
    // and its results to the bottom edge of the screen, out of sight.
    // The results sit directly under the box, and Enter takes the
    // first one.
    <div className="flex min-h-[50dvh] flex-col">
      <label className="block">
        <span className="sr-only">Find a category</span>
        <input
          autoFocus={autoFocus}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              const first = shown[0];
              if (first) onPick(first);
            }
          }}
          placeholder="Type to find one…"
          className="min-h-12 w-full border-b border-[var(--rule)] bg-transparent outline-none placeholder:text-[var(--ink-2)]"
        />
      </label>
      <div className="mt-2 flex justify-end">
        <ViewBySwitch value={viewBy} onChange={setViewBy} />
      </div>
      <ul className="flex-1">
        {shown.map((c, i) => {
          const kind = kindOf(c);
          // Annual and Non-monthly are one group now (C78) — one heading
          // covers both, so the heading turns on the LABEL changing.
          const header = i === 0 || headingOf(shown[i - 1]!) !== headingOf(c);
          const group = groups.find((g) => g.id === groupIdOf(data, c));
          const shade = group ? data.categories.filter((x) => x.active && groupIdOf(data, x) === group.id).findIndex((x) => x.categoryId === c.categoryId) : 0;
          return (
            <li key={c.categoryId}>
              {header && <p className="mt-3 text-sm font-semibold text-[var(--ink-2)]">{headingOf(c)}</p>}
              <button
                type="button"
                aria-pressed={value === c.categoryId}
                onClick={() => onPick(c)}
                className="flex min-h-12 w-full items-center gap-2 text-left"
              >
                {viewBy === "group" && group
                  ? <GroupTile name={c.name} kind={kind} color={group.color} shadeIndex={Math.max(0, shade)} />
                  : null}
                <span className={`flex-1 ${value === c.categoryId ? "font-bold" : ""} ${!c.active ? "text-[var(--ink-2)]" : ""}`}>{c.name}</span>
                {!c.active && <span className="text-xs font-semibold text-[var(--ink-2)]">Off</span>}
                {value === c.categoryId && <span aria-hidden>✓</span>}
              </button>
            </li>
          );
        })}
      </ul>
      {shown.length === 0 && <p className="mt-3 text-[var(--ink-2)]">No category matches that.</p>}
      {searching && shown.some((c) => !c.active) && (
        <p className="mt-2 text-sm text-[var(--ink-2)]">Categories marked Off are switched off in Settings — picking one still files the purchase under it.</p>
      )}
    </div>
  );
}

/** A currency choice with a search box (C121.3): the list holds
 *  EVERY currency — the common ones (USD, EUR, INR, GBP and the
 *  household's own) at the top, the rest alphabetical — and typing
 *  in the search box narrows it by code or name. It stays a real
 *  <select> underneath, so it works with a keyboard, a screen
 *  reader and the phone's own picker exactly as before; the search
 *  box only filters which options the select offers. The current
 *  value is always offered, even while a search hides it. */
export function CurrencySelect({ value, onChange, ariaLabel, exclude = [], includeBlankLabel, className = "", common = [], extraCodes = [] }: {
  value: string;
  onChange: (code: string) => void;
  ariaLabel: string;
  exclude?: string[];
  /** When set, a blank option with this label comes first. */
  includeBlankLabel?: string;
  className?: string;
  /** Extra codes to lift into the common group at the top. */
  common?: string[];
  /** Codes from the rate source's own live list (getFxCurrencies):
   *  any it offers that the built-in list somehow lacks are added,
   *  so the picker always holds every currency the source offers. */
  extraCodes?: string[];
}) {
  const [q, setQ] = useState("");
  // The household's own currency for the common group: the module
  // flag the data layer keeps (this picker is also used on the
  // setup screen, before any household data exists).
  const main = getMainCurrency();
  const options = useMemo(() => {
    const base = orderedCurrencyCodes(main, common);
    const extra = extraCodes.map((c) => c.trim().toUpperCase()).filter((c) => /^[A-Z]{3}$/.test(c) && !base.includes(c)).sort();
    const all = [...base, ...extra].filter((c) => !exclude.includes(c));
    const needle = q.trim().toLowerCase();
    if (!needle) return all;
    return all.filter((c) => c.toLowerCase().includes(needle) || currencyName(c).toLowerCase().includes(needle));
  }, [main, common, exclude, q, extraCodes]);
  const shown = value && !options.includes(value) && !exclude.includes(value) ? [value, ...options] : options;
  return (
    <span className="block">
      <label className="block">
        <span className="sr-only">Search currencies for {ariaLabel}</span>
        <input
          type="search"
          aria-label={`Search currencies for ${ariaLabel}`}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search currencies…"
          className="t-body-sm mb-1 min-h-9 w-full rounded-control border border-outline-variant bg-transparent px-2 text-on-surface outline-none placeholder:text-on-surface-subtle focus:border-primary"
        />
      </label>
      <select
        aria-label={ariaLabel}
        className={className || "t-body min-h-11 w-full rounded-control border border-outline-variant bg-surface px-3 py-2 text-on-surface outline-none focus:border-primary"}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      >
        {includeBlankLabel != null && <option value="">{includeBlankLabel}</option>}
        {shown.map((c) => <option key={c} value={c}>{c} — {currencyName(c)}</option>)}
      </select>
      {options.length === 0 && <span className="t-body-sm mt-1 block text-on-surface-muted">No currency matches that search.</span>}
    </span>
  );
}

export function AccountPicker({ value, onPick }: { value: string; onPick: (accountId: string) => void }) {
  const data = useData();
  const accounts = data.accounts.filter((a) => a.active);
  return (
    <div>
      <label className="block text-sm font-semibold" htmlFor="account-picker">Account</label>
      <select
        id="account-picker"
        value={value}
        onChange={(e) => onPick(e.target.value)}
        className="mt-1 min-h-12 w-full border-b-2 border-[var(--ink)] bg-transparent"
      >
        {accounts.map((a) => (
          <option key={a.accountId} value={a.accountId}>{a.name}{a.last4 ? ` ····${a.last4}` : ""}</option>
        ))}
      </select>
    </div>
  );
}
