// How often a recurring charge comes back (C135, test copy only).
//
// A charge used to store only a day of the month, so nothing could say
// whether it was weekly, monthly or yearly. A Rhythm says it plainly:
// the frequency, the day(s) it lands on, the next date it lands (the
// anchor every occurrence is counted from), and an optional end date.
//
// Storage: the rhythm serializes into the RECURRING tab's existing
// `cadence` text — plain words for the rhythms that already existed
// ("monthly", "weekly", "biweekly", "yearly", so old rows and old code
// read exactly as before), and a compact JSON spec for the rest
// (twice a month, every 3 months, last-day-of-month, an end date, …).
// An old charge with only a day reads as monthly (point 6): nothing
// else about it changes. Items (C131) store the same serialized spec
// in their own `rhythm` column.
//
// All functions are pure and work in whole cents where money is
// involved, so the checks (parta.test.ts) prove the exact words and
// figures the screens show.
import { formatMoney } from "./money";

export type RhythmKind =
  | "weekly" | "biweekly" | "semimonthly" | "monthly"
  | "quarterly" | "semiannual" | "yearly" | "everyN";

export interface Rhythm {
  kind: RhythmKind;
  /** everyN only: how many units between charges. */
  everyN: number;
  /** everyN only: the unit those are counted in. */
  unit: "weeks" | "months";
  /** The day of the month the charge lands on (monthly, quarterly,
   *  semiannual, yearly, every-N-months, and twice-a-month's first
   *  day). Null = the LAST day of the month. For weekly rhythms it is
   *  unused — the weekday comes from the anchor date. */
  day: number | null;
  /** Twice a month only: the second day, or "last" for month-end. */
  day2: number | "last" | null;
  /** The next date the charge lands (YYYY-MM-DD) — the anchor every
   *  occurrence is counted from. "" when no date is known yet. */
  anchor: string;
  /** Optional last date the charge lands on (YYYY-MM-DD), "" = runs on. */
  endsOn: string;
}

export const defaultRhythm = (anchor = ""): Rhythm => ({
  kind: "monthly", everyN: 3, unit: "months", day: null, day2: null, anchor, endsOn: "",
});

const KINDS: RhythmKind[] = ["weekly", "biweekly", "semimonthly", "monthly", "quarterly", "semiannual", "yearly", "everyN"];

/** Reads a stored cadence back into a rhythm. Legacy plain words map
 *  to the rhythm they always meant; a JSON spec parses as itself; an
 *  empty or unknown cadence with only a due day is monthly (point 6). */
export function parseRhythm(cadence: string, dueDay: number | null, nextDate: string): Rhythm {
  const raw = (cadence ?? "").trim();
  if (raw.startsWith("{")) {
    try {
      const j = JSON.parse(raw) as Partial<Rhythm>;
      if (j && KINDS.includes(j.kind as RhythmKind)) {
        return {
          kind: j.kind as RhythmKind,
          everyN: Math.max(2, Math.min(52, Math.round(Number(j.everyN) || 3))),
          unit: j.unit === "weeks" ? "weeks" : "months",
          day: j.day == null ? null : Math.max(1, Math.min(31, Math.round(Number(j.day)))),
          day2: j.day2 === "last" ? "last" : j.day2 == null ? null : Math.max(1, Math.min(31, Math.round(Number(j.day2)))),
          anchor: typeof j.anchor === "string" && /^\d{4}-\d{2}-\d{2}$/.test(j.anchor) ? j.anchor : (nextDate || ""),
          endsOn: typeof j.endsOn === "string" && /^\d{4}-\d{2}-\d{2}$/.test(j.endsOn) ? j.endsOn : "",
        };
      }
    } catch { /* fall through to the legacy reading */ }
  }
  const base = defaultRhythm(nextDate || "");
  switch (raw) {
    case "weekly": return { ...base, kind: "weekly" };
    case "biweekly": return { ...base, kind: "biweekly" };
    case "yearly": case "annual": return { ...base, kind: "yearly", day: dueDay ?? (nextDate ? Number(nextDate.slice(8, 10)) : null) };
    case "quarterly": return { ...base, kind: "quarterly", day: dueDay };
    case "semiannual": return { ...base, kind: "semiannual", day: dueDay };
    case "semimonthly": return { ...base, kind: "semimonthly", day: dueDay };
    default: return { ...base, kind: "monthly", day: dueDay };
  }
}

/** The rhythm of one stored recurring row. */
export function rhythmOfRow(row: { cadence: string; dueDay: number | null; nextExpectedDate: string }): Rhythm {
  return parseRhythm(row.cadence, row.dueDay, row.nextExpectedDate);
}

/** What to store for a rhythm: the plain legacy word when the rhythm
 *  is exactly one of them (so nothing downstream changes), else the
 *  JSON spec. Monthly with a plain day and no end date stays "monthly". */
export function serializeRhythm(r: Rhythm): string {
  const plain =
    (r.kind === "weekly" || r.kind === "biweekly") && !r.endsOn ? r.kind
    : r.kind === "monthly" && r.day != null && !r.endsOn ? "monthly"
    : r.kind === "yearly" && !r.endsOn ? "yearly"
    : null;
  if (plain) return plain;
  return JSON.stringify({
    kind: r.kind, everyN: r.everyN, unit: r.unit, day: r.day, day2: r.day2,
    anchor: r.anchor, endsOn: r.endsOn,
  });
}

/** The full JSON spec, always — for storage slots that have no
 *  separate next-date column to carry the anchor (items, C135). */
export function serializeRhythmFull(r: Rhythm): string {
  return JSON.stringify({
    kind: r.kind, everyN: r.everyN, unit: r.unit, day: r.day, day2: r.day2,
    anchor: r.anchor, endsOn: r.endsOn,
  });
}

/** The primary due day to keep in the stored due_day column: the
 *  monthly day, twice-a-month's first day, else the anchor's day. */
export function rhythmDueDay(r: Rhythm): number | null {
  if (r.day != null) return r.day;
  if (r.anchor) return Number(r.anchor.slice(8, 10)) || null;
  return null;
}

// ---- Words ------------------------------------------------------------------

export const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export const weekdayOf = (date: string): string =>
  WEEKDAY_NAMES[new Date(`${date}T12:00:00Z`).getUTCDay()] ?? "";

export const ordinal = (n: number): string =>
  n === 1 ? "1st" : n === 2 ? "2nd" : n === 3 ? "3rd" : `${n}th`;

/** "every week", "every 2 weeks", "twice a month", "every month", … */
export function rhythmLabel(r: Rhythm): string {
  switch (r.kind) {
    case "weekly": return "every week";
    case "biweekly": return "every 2 weeks";
    case "semimonthly": return "twice a month";
    case "monthly": return "every month";
    case "quarterly": return "every 3 months";
    case "semiannual": return "every 6 months";
    case "yearly": return "every year";
    case "everyN": return `every ${r.everyN} ${r.unit}`;
  }
}

/** The landing detail: "on Friday", "on the 15th", "on the 1st and
 *  15th", "on the last day of the month". */
export function rhythmDetail(r: Rhythm): string {
  switch (r.kind) {
    case "weekly": case "biweekly":
      return r.anchor ? `on ${weekdayOf(r.anchor)}` : "";
    case "everyN":
      return r.unit === "weeks"
        ? (r.anchor ? `on ${weekdayOf(r.anchor)}` : "")
        : (r.day == null ? "on the last day of the month" : `on the ${ordinal(r.day)}`);
    case "semimonthly": {
      const a = r.day == null ? "the last day" : `the ${ordinal(r.day)}`;
      const b = r.day2 === "last" ? "the last day" : r.day2 != null ? `the ${ordinal(r.day2)}` : "";
      return b ? `on ${a} and ${b}` : `on ${a}`;
    }
    default:
      return r.day == null ? "on the last day of the month" : `on the ${ordinal(r.day)}`;
  }
}

const shortDate = (date: string): string =>
  new Date(`${date}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" });

/** How many times the charge lands in a year: 52 weeks, 26 two-week
 *  periods, 24 twice-a-month landings, and so on. */
export function perYearCount(r: Rhythm): number {
  switch (r.kind) {
    case "weekly": return 52;
    case "biweekly": return 26;
    case "semimonthly": return 24;
    case "monthly": return 12;
    case "quarterly": return 4;
    case "semiannual": return 2;
    case "yearly": return 1;
    case "everyN": return r.unit === "weeks" ? 52 / r.everyN : 12 / r.everyN;
  }
}

export const yearlyTotalCents = (cents: number, r: Rhythm): number =>
  Math.round(cents * perYearCount(r));
export const monthlyAverageCents = (cents: number, r: Rhythm): number =>
  Math.round((cents * perYearCount(r)) / 12);

/** The sentence that says the charge back (point 3):
 *  "$25 every 2 weeks on Friday, next Jan 8. About $54 a month, $650 a year." */
export function rhythmSentence(cents: number, r: Rhythm): string {
  const detail = rhythmDetail(r);
  const head = `${formatMoney(Math.abs(cents))} ${rhythmLabel(r)}${detail ? ` ${detail}` : ""}`;
  const next = r.anchor ? `, next ${shortDate(r.anchor)}` : "";
  const avg = monthlyAverageCents(cents, r);
  const yr = yearlyTotalCents(cents, r);
  const tail = r.kind === "monthly"
    ? ` About ${formatMoney(avg)} a month, ${formatMoney(yr)} a year.`
    : r.kind === "yearly"
      ? ` About ${formatMoney(avg)} a month.`
      : ` About ${formatMoney(avg)} a month, ${formatMoney(yr)} a year.`;
  return `${head}${next}.${tail}`;
}

/** The kind a rhythm suggests for its category (point 4): yearly
 *  charges suggest Non-Monthly/Annual; everything else Monthly bills. */
export const suggestedKindLabel = (r: Rhythm): string =>
  r.kind === "yearly" ? "Non-Monthly/Annual" : "Monthly bills";

// ---- Dates ------------------------------------------------------------------

const pad2 = (n: number): string => String(n).padStart(2, "0");
export const daysInMonthOf = (month: string): number => {
  const [y = 1970, m = 1] = month.split("-").map(Number);
  return new Date(y, m, 0).getDate();
};
const clampDate = (month: string, day: number): string =>
  `${month}-${pad2(Math.min(Math.max(1, day), daysInMonthOf(month)))}`;
const lastDayDate = (month: string): string => `${month}-${pad2(daysInMonthOf(month))}`;

export function addDaysTo(date: string, days: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

const monthIndex = (month: string): number => {
  const [y = 1970, m = 1] = month.split("-").map(Number);
  return y * 12 + (m - 1);
};
const monthOfIndex = (idx: number): string =>
  `${Math.floor(idx / 12)}-${pad2((idx % 12) + 1)}`;

const stepDaysOf = (r: Rhythm): number =>
  r.kind === "weekly" ? 7 : r.kind === "biweekly" ? 14 : r.kind === "everyN" && r.unit === "weeks" ? 7 * r.everyN : 0;

const monthIntervalOf = (r: Rhythm): number =>
  r.kind === "monthly" ? 1 : r.kind === "quarterly" ? 3 : r.kind === "semiannual" ? 6
  : r.kind === "yearly" ? 12 : r.kind === "everyN" && r.unit === "months" ? r.everyN : 0;

/** Every date the charge lands on in one month (YYYY-MM), from the
 *  rhythm's real calendar — a weekly charge lands 4 or 5 times, a
 *  two-week charge 2 or 3 (three Fridays in a month plan three),
 *  a 31st charge clamps to the month's last day, a Feb 29 yearly
 *  charge lands on Feb 28 in a non-leap year. Dates after the
 *  optional end date never land. */
export function occurrencesInMonth(r: Rhythm, month: string): string[] {
  const out: string[] = [];
  const step = stepDaysOf(r);
  if (step > 0) {
    if (!r.anchor) return [];
    // Walk from the anchor to this month's landings, both ways: the
    // anchor is the NEXT landing, and this month may hold landings
    // before it as well as after it.
    let d = r.anchor;
    while (d.slice(0, 7) > month) d = addDaysTo(d, -step);
    while (d.slice(0, 7) < month) d = addDaysTo(d, step);
    while (d.slice(0, 7) === month) { out.push(d); d = addDaysTo(d, step); }
  } else if (r.kind === "semimonthly") {
    const d1 = r.day == null ? lastDayDate(month) : clampDate(month, r.day);
    const d2 = r.day2 === "last" ? lastDayDate(month) : r.day2 != null ? clampDate(month, r.day2) : null;
    out.push(d1);
    if (d2 && d2 !== d1) out.push(d2);
    out.sort();
  } else {
    const interval = monthIntervalOf(r);
    if (interval === 0 || !r.anchor) {
      // No anchor to phase from: a plain monthly day still lands.
      if (r.kind === "monthly") out.push(r.day == null ? lastDayDate(month) : clampDate(month, r.day));
    } else if ((monthIndex(month) - monthIndex(r.anchor.slice(0, 7))) % interval === 0) {
      const day = r.day ?? Number(r.anchor.slice(8, 10));
      out.push(r.day == null && r.kind === "monthly" ? lastDayDate(month) : clampDate(month, day || 1));
    }
  }
  return r.endsOn ? out.filter((d) => d <= r.endsOn) : out;
}

/** A monthly charge's next landing on or after `from`: its day this
 *  month (clamped), or next month's when that has passed; the last
 *  day of the month when day is null. */
export function monthlyNextDate(day: number | null, from: string): string {
  const month = from.slice(0, 7);
  const candidate = day == null ? lastDayDate(month) : clampDate(month, day);
  if (candidate >= from) return candidate;
  const nm = monthOfIndex(monthIndex(month) + 1);
  return day == null ? lastDayDate(nm) : clampDate(nm, day);
}

/** The first landing on or after `from`, or "" when the charge has
 *  ended by then. */
export function nextOnOrAfter(r: Rhythm, from: string): string {
  let month = from.slice(0, 7);
  for (let i = 0; i < 36; i++) {
    for (const d of occurrencesInMonth(r, month)) {
      if (d >= from) return d;
    }
    month = monthOfIndex(monthIndex(month) + 1);
  }
  return "";
}

/** The landing right after `date` (a rhythm change mid-year starts a
 *  new anchor; past landings are never recomputed — point 6). */
export const stepAfter = (r: Rhythm, date: string): string =>
  nextOnOrAfter(r, addDaysTo(date, 1));

/** What the charge costs in one month, on its real dates (point 3):
 *  the amount times the number of landings that month. */
export const monthlyCostCents = (cents: number, r: Rhythm, month: string): number =>
  Math.abs(cents) * occurrencesInMonth(r, month).length;
