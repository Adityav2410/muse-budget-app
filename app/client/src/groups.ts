// Category groups (C141): what a category is ABOUT — Housing, Food,
// Car and transport — kept separate from its budget TYPE (how it is
// planned: Everyday, Monthly bills, Non-Monthly/Annual, Saving). A
// category has exactly one group and one type, and a group can hold
// categories of different types. Groups are the household's own list:
// the defaults below are only the starting point — Settings renames,
// recolours, reorders and removes them, and the result is stored in
// the `category_groups` setting as JSON. A category's group lives in
// its own stored group_id (an appended CATEGORIES column), so renaming
// a group or a category never breaks rules, items, history or the
// learned shops — those all follow the hidden ids, never the names.
//
// Totals: totalsByType and totalsByGroup fold the SAME month lines
// (adapter.monthCategories) two ways with the same arithmetic —
// budget = planned + carried in, spent, left = budget − spent — so
// the two views agree to the cent by construction.

import { useState } from "react";
import type { AppData, ServerCategory } from "./adapter";
import type { CategoryLine, Kind } from "./money";
import { countryById } from "./countries";

export type ViewBy = "type" | "group";

export interface GroupDef {
  id: string;
  name: string;
  /** The group's one colour (hex); its categories use shades of it. */
  color: string;
  /** Shown at first. An off group and its categories are hidden from
   *  the lists but stay findable by typing in the picker, and their
   *  history is kept. */
  on: boolean;
  /** "Budget the group as one amount": the group carries one budget
   *  and its categories show spent only. Off by default. */
  budgetAsOne: boolean;
  /** The group's one monthly budget, in cents, when budgetAsOne. */
  budgetCents: number | null;
}

export const GROUPS_SETTING_KEY = "category_groups";

/** The default groups, in the order a new household meets them. */
export const DEFAULT_GROUPS: GroupDef[] = [
  { id: "income", name: "Income", color: "#1F7A4D", on: true, budgetAsOne: false, budgetCents: null },
  { id: "housing", name: "Housing", color: "#9C2B5E", on: true, budgetAsOne: false, budgetCents: null },
  { id: "bills", name: "Bills and utilities", color: "#4D4B8C", on: true, budgetAsOne: false, budgetCents: null },
  { id: "food", name: "Food", color: "#B8432A", on: true, budgetAsOne: false, budgetCents: null },
  { id: "car", name: "Car and transport", color: "#285E61", on: true, budgetAsOne: false, budgetCents: null },
  { id: "kids", name: "Kids", color: "#2D5BA9", on: true, budgetAsOne: false, budgetCents: null },
  { id: "health", name: "Health and personal", color: "#C05621", on: true, budgetAsOne: false, budgetCents: null },
  { id: "shopping", name: "Shopping", color: "#8A6220", on: true, budgetAsOne: false, budgetCents: null },
  { id: "travel", name: "Travel and fun", color: "#1B6E7D", on: true, budgetAsOne: false, budgetCents: null },
  { id: "gifts", name: "Gifts and giving", color: "#B7791F", on: true, budgetAsOne: false, budgetCents: null },
  { id: "education", name: "Education", color: "#553C9A", on: true, budgetAsOne: false, budgetCents: null },
  { id: "money", name: "Money and legal", color: "#4A5568", on: true, budgetAsOne: false, budgetCents: null },
  { id: "pets", name: "Pets", color: "#744210", on: false, budgetAsOne: false, budgetCents: null },
  { id: "other", name: "Other", color: "#73736E", on: true, budgetAsOne: false, budgetCents: null },
  { id: "saving", name: "Saving", color: "#0F6B4F", on: true, budgetAsOne: false, budgetCents: null },
  { id: "outside", name: "Outside the budget", color: "#9AA0A6", on: true, budgetAsOne: false, budgetCents: null },
];

/** How a default category is planned: E = Everyday, M = Monthly bills,
 *  N = Non-Monthly/Annual, S = Saving, I = Income, T = outside the
 *  budget (a transfer kind). */
export type DefaultType = "E" | "M" | "N" | "S" | "I" | "T";
export const KIND_OF_TYPE: Record<DefaultType, Kind> = {
  E: "everyday", M: "bill", N: "irregular", S: "saving", I: "income", T: "transfer",
};

export interface DefaultCategory { name: string; group: string; type: DefaultType; on: boolean }

const dc = (name: string, group: string, type: DefaultType, on = true): DefaultCategory => ({ name, group, type, on });

/** The default category set for a new household (C141 point 6). "On"
 *  is shown at first; the rest are there but off, and are found when
 *  typed in the picker. */
export const DEFAULT_CATEGORIES: DefaultCategory[] = [
  // Income
  dc("Paychecks", "income", "I"), dc("Bonus", "income", "I"), dc("Stock sold", "income", "I"),
  dc("Interest and dividends", "income", "I"), dc("Card rewards", "income", "I"), dc("Refunds", "income", "I"),
  dc("Other income", "income", "I"),
  dc("Business income", "income", "I", false), dc("Rental income", "income", "I", false), dc("Gifts received", "income", "I", false),
  // Housing
  dc("Rent or mortgage", "housing", "M"), dc("Home or renters insurance", "housing", "M"),
  dc("Repairs and improvements", "housing", "N"), dc("Furniture and decor", "housing", "N"),
  dc("Property tax", "housing", "N", false), dc("HOA fees", "housing", "M", false),
  // Bills and utilities
  dc("Electricity and gas", "bills", "M"), dc("Water and trash", "bills", "M"), dc("Internet", "bills", "M"),
  dc("Phone", "bills", "M"), dc("Subscriptions", "bills", "M"),
  // Food
  dc("Groceries", "food", "E"), dc("Restaurants", "food", "E"),
  dc("Coffee", "food", "E", false), dc("Food delivery", "food", "E", false),
  // Car and transport
  dc("Car payment", "car", "M"), dc("Car insurance", "car", "M"), dc("Gas and charging", "car", "E"),
  dc("Parking and tolls", "car", "E"), dc("Taxi and rideshare", "car", "E"), dc("Car maintenance", "car", "N"),
  dc("Registration", "car", "N", false), dc("Public transit", "car", "E", false),
  // Kids
  dc("Childcare", "kids", "M"), dc("Baby and kids supplies", "kids", "E"),
  dc("Activities and toys", "kids", "E", false), dc("School", "kids", "N", false),
  // Health and personal
  dc("Medical and dental", "health", "N"), dc("Fitness", "health", "E"), dc("Personal care", "health", "E"),
  dc("Pharmacy", "health", "E", false), dc("Health insurance", "health", "M", false), dc("Therapy", "health", "N", false),
  // C150 point 1: off at first, like the other now-and-then costs.
  dc("Sports equipment", "health", "N", false),
  // Shopping
  dc("Household supplies", "shopping", "E"), dc("Clothes", "shopping", "N"), dc("General shopping", "shopping", "N"),
  dc("Electronics", "shopping", "N", false),
  // C150 point 1: off at first (the India set spells it "Jewellery").
  dc("Jewelry", "shopping", "N", false),
  // Travel and fun
  dc("Travel", "travel", "N"), dc("Entertainment", "travel", "E"),
  dc("Hobbies", "travel", "N", false), dc("Events and tickets", "travel", "N", false),
  // Gifts and giving
  dc("Gifts", "gifts", "N"), dc("Donations", "gifts", "N"),
  dc("Support for family", "gifts", "M", false),
  // Education
  dc("Courses and books", "education", "N"),
  dc("Tuition", "education", "N", false), dc("Student loan", "education", "M", false),
  // Money and legal
  dc("Taxes", "money", "N"), dc("Legal and financial services", "money", "N"),
  dc("Bank fees", "money", "E", false), dc("Loan payment", "money", "M", false), dc("Cash withdrawn", "money", "E", false),
  // Pets — off as a group
  dc("Pet food and supplies", "pets", "E", false), dc("Vet", "pets", "N", false),
  // Other
  dc("Miscellaneous", "other", "E"),
  // Saving
  dc("Retirement", "saving", "S"), dc("Investments", "saving", "S"), dc("Goals", "saving", "S"),
  // Outside the budget
  dc("Transfer between accounts", "outside", "T"), dc("Credit card payment", "outside", "T"), dc("Balance correction", "outside", "T"),
];

/** Country additions (C141 point 8): extra default categories a
 *  country file carries, off by default, and names that follow the
 *  country (India says Petrol, not Gas and charging). Keyed by the
 *  country file's id, so no screen names a country. */
export const COUNTRY_CATEGORY_EXTRAS: Record<string, DefaultCategory[]> = {
  india: [
    dc("Domestic help", "housing", "M", false),
    dc("Cooking gas", "bills", "M", false),
    dc("Society maintenance", "housing", "M", false),
    dc("Two-wheeler", "car", "N", false),
    dc("Festivals", "travel", "N", false),
  ],
};
export const COUNTRY_CATEGORY_RENAMES: Record<string, Record<string, string>> = {
  india: { "Gas and charging": "Petrol", "Jewelry": "Jewellery" },
};

/** The default set for a household in the given country: the shared
 *  set, with the country's own names and extra categories folded in. */
export function defaultCategoriesFor(countryId: string | null | undefined): DefaultCategory[] {
  const renames = (countryId && COUNTRY_CATEGORY_RENAMES[countryId]) || {};
  const base = DEFAULT_CATEGORIES.map((c) => (renames[c.name] ? { ...c, name: renames[c.name]! } : c));
  const extras = (countryId && COUNTRY_CATEGORY_EXTRAS[countryId]) || [];
  return [...base, ...extras];
}

/** The household's group list: the stored `category_groups` setting
 *  when there is one (Settings wrote it), else the defaults. A stored
 *  list replaces the defaults wholesale — order included — but a
 *  group id the stored list somehow lacks falls back to its default
 *  so a category never points at nothing. */
export function groupsOf(data: AppData): GroupDef[] {
  return parseGroupsSetting(data.settings[GROUPS_SETTING_KEY]);
}

/** groupsOf over the raw setting value alone — the server resolves
 *  the same list from its settings rows, so both sides agree. */
export function parseGroupsSetting(raw: string | undefined | null): GroupDef[] {
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) {
        const list: GroupDef[] = [];
        for (const g of parsed) {
          if (!g || typeof g !== "object") continue;
          const r = g as Record<string, unknown>;
          if (typeof r.id !== "string" || typeof r.name !== "string") continue;
          list.push({
            id: r.id,
            name: r.name,
            color: typeof r.color === "string" && /^#[0-9a-fA-F]{6}$/.test(r.color) ? r.color : "#73736E",
            on: r.on !== false,
            budgetAsOne: r.budgetAsOne === true,
            budgetCents: typeof r.budgetCents === "number" && Number.isFinite(r.budgetCents) ? Math.round(r.budgetCents) : null,
          });
        }
        if (list.length > 0) {
          const have = new Set(list.map((g) => g.id));
          for (const d of DEFAULT_GROUPS) if (!have.has(d.id)) list.push(d);
          return list;
        }
      }
    } catch { /* a stored list that does not read falls back to the defaults */ }
  }
  return DEFAULT_GROUPS;
}

export const serializeGroups = (groups: GroupDef[]): string => JSON.stringify(groups);

const normName = (s: string): string => s.toLowerCase().trim().replace(/\s+/g, " ");

/** Name → default group, for a category that carries no stored
 *  group_id yet (every category saved before groups existed). The
 *  country's own set is used when the household has picked a country,
 *  so an Indian household's Petrol lands in Car and transport too. */
function defaultGroupByName(countryId: string | null): Map<string, string> {
  const map = new Map<string, string>();
  for (const c of defaultCategoriesFor(countryId)) map.set(normName(c.name), c.group);
  return map;
}

const KIND_FALLBACK_GROUP: Record<Kind, string> = {
  income: "income", saving: "saving", transfer: "outside",
  bill: "bills", everyday: "other", irregular: "other", annual: "other",
};

/** The group a category belongs to: its stored group_id first (the
 *  truth Settings writes), then a name match against the default set,
 *  then its type's home group. Never null — "other" always exists.
 *  Split out from groupIdOf so the server resolves a category's group
 *  from its snapshot rows by exactly the same steps. */
export function resolveGroupId(
  groups: GroupDef[],
  countryId: string | null,
  cat: { groupId?: string | null; name: string; kind: string },
): string {
  const stored = (cat.groupId ?? "").trim();
  if (stored && groups.some((g) => g.id === stored)) return stored;
  const byName = defaultGroupByName(countryId).get(normName(cat.name));
  if (byName && groups.some((g) => g.id === byName)) return byName;
  const kind = (cat.kind in KIND_FALLBACK_GROUP ? cat.kind : "everyday") as Kind;
  const fb = KIND_FALLBACK_GROUP[kind] ?? "other";
  return groups.some((g) => g.id === fb) ? fb : (groups[groups.length - 1]?.id ?? "other");
}

export function groupIdOf(data: AppData, cat: ServerCategory): string {
  return resolveGroupId(groupsOf(data), data.settings["country"] || null, cat);
}

export function groupOf(data: AppData, cat: ServerCategory): GroupDef {
  const id = groupIdOf(data, cat);
  return groupsOf(data).find((g) => g.id === id) ?? DEFAULT_GROUPS[DEFAULT_GROUPS.length - 1]!;
}

/** One bucket's figures, the same arithmetic in both views:
 *  budget = planned + carried in, left = budget − spent, percent =
 *  spent of budget (null when there is no budget to take a percent
 *  of). */
export interface BucketTotals { budget: number; spent: number; left: number; pct: number | null }

export function bucketTotals(lines: CategoryLine[]): BucketTotals {
  let budget = 0;
  let spent = 0;
  for (const l of lines) { budget += l.planned + l.carried; spent += l.spent; }
  return { budget, spent, left: budget - spent, pct: budget > 0 ? spent / budget : null };
}

/** The month's lines folded by TYPE (the budget kinds, with Annual
 *  and Non-monthly read as the one merged kind the screens show). */
export function totalsByType(lines: CategoryLine[]): Map<string, BucketTotals & { lines: CategoryLine[] }> {
  const by = new Map<string, CategoryLine[]>();
  for (const l of lines) {
    const key = l.kind === "annual" || l.kind === "irregular" ? "nonmonthly" : l.kind;
    const list = by.get(key) ?? [];
    list.push(l);
    by.set(key, list);
  }
  const out = new Map<string, BucketTotals & { lines: CategoryLine[] }>();
  for (const [k, ls] of by) out.set(k, { ...bucketTotals(ls), lines: ls });
  return out;
}

/** The month's lines folded by GROUP. A group budgeted as one amount
 *  reports that amount as its budget (its categories then show spent
 *  only); every other group sums its lines exactly as the type view
 *  does, so the two views' totals are the same to the cent. */
export function totalsByGroup(data: AppData, lines: CategoryLine[]): Map<string, BucketTotals & { lines: CategoryLine[]; group: GroupDef }> {
  const catById = new Map(data.categories.map((c) => [c.categoryId, c]));
  const by = new Map<string, CategoryLine[]>();
  for (const l of lines) {
    const cat = catById.get(l.id);
    const gid = cat ? groupIdOf(data, cat) : "other";
    const list = by.get(gid) ?? [];
    list.push(l);
    by.set(gid, list);
  }
  const out = new Map<string, BucketTotals & { lines: CategoryLine[]; group: GroupDef }>();
  for (const g of groupsOf(data)) {
    const ls = by.get(g.id) ?? [];
    if (ls.length === 0) continue;
    const t = bucketTotals(ls);
    if (g.budgetAsOne && g.budgetCents != null) {
      out.set(g.id, { budget: g.budgetCents, spent: t.spent, left: g.budgetCents - t.spent, pct: g.budgetCents > 0 ? t.spent / g.budgetCents : null, lines: ls, group: g });
    } else {
      out.set(g.id, { ...t, lines: ls, group: g });
    }
  }
  return out;
}

/** The grand totals over a set of buckets — the number both views
 *  must agree on. */
export function grandTotals(buckets: Iterable<BucketTotals>): BucketTotals {
  let budget = 0;
  let spent = 0;
  for (const b of buckets) { budget += b.budget; spent += b.spent; }
  return { budget, spent, left: budget - spent, pct: budget > 0 ? spent / budget : null };
}

// ---------------------------------------------------------------------------
// The "View by: Type / Group" choice, remembered per surface.
// ---------------------------------------------------------------------------

export type ViewSurface = "budget" | "year" | "planner" | "spending" | "year-report" | "trends" | "picker" | "settings";

/** Where each surface starts (C141 point 1): Budget on Type, as now;
 *  Reports and the picker on Group. */
export const VIEW_DEFAULTS: Record<ViewSurface, ViewBy> = {
  budget: "type", year: "type", planner: "type", settings: "group",
  spending: "group", "year-report": "group", trends: "group", picker: "group",
};

export function readViewBy(surface: ViewSurface): ViewBy {
  try {
    const v = localStorage.getItem(`budget-viewby-${surface}`);
    if (v === "type" || v === "group") return v;
  } catch { /* no storage — the default applies */ }
  return VIEW_DEFAULTS[surface];
}

export function useViewBy(surface: ViewSurface): [ViewBy, (v: ViewBy) => void] {
  const [view, setViewState] = useState<ViewBy>(() => readViewBy(surface));
  const setView = (v: ViewBy) => {
    setViewState(v);
    try { localStorage.setItem(`budget-viewby-${surface}`, v); } catch { /* the choice lasts for this visit */ }
  };
  return [view, setView];
}

// ---------------------------------------------------------------------------
// First setup's four quick questions (C141 point 6): rent or own, a
// car, kids, pets. The answers switch the right default categories
// (and the Pets group) on or off — nothing else is asked.
// ---------------------------------------------------------------------------

export interface SetupAnswers { home: "rent" | "own" | null; car: boolean | null; kids: boolean | null; pets: boolean | null }

export const EMPTY_SETUP_ANSWERS: SetupAnswers = { home: null, car: null, kids: null, pets: null };

/** Apply the four answers to a default category set: returns the set
 *  with each category's on flag settled, plus the Pets group's on
 *  flag. Unanswered questions change nothing. */
export function applySetupAnswers(cats: DefaultCategory[], answers: SetupAnswers): { cats: DefaultCategory[]; petsOn: boolean } {
  let petsOn = false;
  const out = cats.map((c) => {
    let on = c.on;
    if (answers.home === "rent") {
      if (c.name === "Rent or mortgage") on = true;
      if (c.name === "Property tax" || c.name === "HOA fees") on = false;
    } else if (answers.home === "own") {
      if (c.name === "Property tax") on = true;
    }
    if (answers.car === false && c.group === "car") on = false;
    if (answers.kids === false && c.group === "kids") on = false;
    if (answers.pets === true && c.group === "pets") on = true;
    if (c.group === "pets" && on) petsOn = true;
    return { ...c, on };
  });
  return { cats: out, petsOn };
}

/** The country a household picked, for the screens that need its
 *  default set (setup, Settings' add-the-usual-set). */
export function householdCountryId(data: AppData): string | null {
  return countryById(data.settings["country"])?.id ?? null;
}
