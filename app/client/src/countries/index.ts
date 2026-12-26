// The country registry (C106): the one place the country files are
// gathered. Screens import from here — never a country file directly,
// and never a country name.

import type { CountryFile } from "./types";
import { UNITED_STATES } from "./united-states";
import { INDIA } from "./india";
import { SIMPLE } from "./simple";

export type { CountryFile, PayScheduleKind, CountryPayslipType } from "./types";

export const COUNTRIES: CountryFile[] = [UNITED_STATES, INDIA, SIMPLE];

export const countryById = (id: string | null | undefined): CountryFile | null =>
  COUNTRIES.find((c) => c.id === (id ?? "")) ?? null;

/** The country whose own file a currency belongs to, when one exists
 *  (USD → the United States file, INR → the India file). */
export const countryForCurrency = (currency: string): CountryFile | null =>
  COUNTRIES.find((c) => c.id !== "simple" && c.mainCurrency === (currency ?? "").toUpperCase()) ?? null;

/** How a big round amount looks in this country, in the given
 *  currency — the "Numbers look like" sample on the setup screen
 *  (₹12,34,567 under India's grouping, $1,234,567 under the US one).
 *  The grouping is the country file's number locale — the same style
 *  currency.ts writes amounts in for these currencies. */
export function sampleNumber(country: CountryFile, currency: string): string {
  try {
    return new Intl.NumberFormat(country.numberLocale, {
      style: "currency", currency: currency.toUpperCase(),
      minimumFractionDigits: 0, maximumFractionDigits: 0,
    }).format(1234567);
  } catch {
    return "1,234,567";
  }
}

/** How a date looks in this country's style — the "Dates look like"
 *  sample on the setup screen. */
export function sampleDate(country: CountryFile): string {
  try {
    return new Intl.DateTimeFormat(country.dateLocale, {
      day: "numeric", month: "short", year: "numeric",
    }).format(new Date(2026, 11, 25));
  } catch {
    return "25 Dec 2026";
  }
}
