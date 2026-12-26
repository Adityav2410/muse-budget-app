// Currencies (C103/C104, test copy only).
//
// One place decides everything about a currency: whether a code is a
// real ISO 4217 code, how many decimal places it uses (the yen has
// none, the Kuwaiti dinar has three), which locale groups its digits
// (India groups ₹12,34,567; most others group 1,234,567), and how an
// amount in it is written. Amounts are always STORED in their own
// currency and never overwritten by a converted figure — conversion
// happens only inside the one shared convert function (adapter.ts:
// convertCents / convertBetweenCents), and formatting only here and in
// money.ts's formatMoney / formatMoneyCcy, which delegate to this file.
//
// The app's internal unit is hundredths of the major unit ("cents")
// for every currency, as it has always been; the number of decimals a
// currency DISPLAYS is its own (currencyDecimals), so a yen amount
// shows no decimals even though it is carried in hundredths.

/** Every standard currency code this runtime knows (ISO 4217 via
 *  Intl), sorted. Any of them can be chosen — not only USD and INR. */
export const CURRENCY_CODES: string[] = (() => {
  try {
    const supported = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("currency");
    if (supported && supported.length > 50) return [...supported].sort();
  } catch { /* fall through to the built-in list */ }
  return [
    "AED", "AUD", "BDT", "BRL", "CAD", "CHF", "CNY", "CZK", "DKK", "EUR",
    "GBP", "HKD", "HUF", "IDR", "ILS", "INR", "JPY", "KRW", "KWD", "LKR",
    "MXN", "MYR", "NGN", "NOK", "NPR", "NZD", "PHP", "PKR", "PLN", "QAR",
    "RUB", "SAR", "SEK", "SGD", "THB", "TRY", "TWD", "USD", "VND", "ZAR",
  ];
})();

/** Every currency the exchange-rate source (Frankfurter) offers —
 *  read from https://api.frankfurter.dev/v1/currencies on
 *  2026-12-26: 30 codes. The currency lists in the app must hold
 *  EVERY one of these (C121.3) — a list that stops early leaves a
 *  household unable to pick a currency its rates exist for. The
 *  server's getFxCurrencies action re-reads this list from
 *  Frankfurter itself, so a currency the source adds later joins
 *  the list without an app update; this constant is the offline /
 *  demo fallback and the floor the live list is checked against. */
export const RATE_SOURCE_CURRENCIES: string[] = [
  "AUD", "BRL", "CAD", "CHF", "CNY", "CZK", "DKK", "EUR", "GBP", "HKD",
  "HUF", "IDR", "ILS", "INR", "ISK", "JPY", "KRW", "MXN", "MYR", "NOK",
  "NZD", "PHP", "PLN", "RON", "SEK", "SGD", "THB", "TRY", "USD", "ZAR",
];

/** The common currencies shown at the top of every currency list
 *  (C121.3), before the alphabetical rest. The household's own main
 *  currency joins them at the top wherever a list is built. */
export const COMMON_CURRENCIES: string[] = ["USD", "EUR", "INR", "GBP"];

/** Every code a currency list may show: the standard codes this
 *  runtime knows PLUS every code the rate source offers, so a code
 *  the source prices is never missing from a list. */
export const ALL_CURRENCY_CODES: string[] = [...new Set([...CURRENCY_CODES, ...RATE_SOURCE_CURRENCIES])].sort();

/** A currency list in display order (C121.3): the common ones first
 *  (USD, EUR, INR, GBP, then the household's own main currency and
 *  any others the caller names as common — held currencies, say),
 *  then every remaining code alphabetically. No truncation: the
 *  full list is always there, and the search box filters it. */
export function orderedCurrencyCodes(mainCurrency: string, extraCommon: string[] = []): string[] {
  const head: string[] = [];
  const push = (raw: string) => {
    const c = (raw ?? "").trim().toUpperCase();
    if (/^[A-Z]{3}$/.test(c) && !head.includes(c)) head.push(c);
  };
  for (const c of COMMON_CURRENCIES) push(c);
  push(mainCurrency);
  for (const c of extraCommon) push(c);
  const rest = ALL_CURRENCY_CODES.filter((c) => !head.includes(c));
  return [...head, ...rest];
}

const CODE_SET = new Set(ALL_CURRENCY_CODES);

/** A code is usable when it is a standard three-letter currency code. */
export const isCurrencyCode = (code: string): boolean =>
  /^[A-Z]{3}$/.test(code) && CODE_SET.has(code);

/** Normalizes anything stored or typed into a currency code; an empty
 *  or unreadable value means the main currency, which the caller
 *  supplies ("" is how older rows say "never set"). */
export const asCurrencyCode = (code: string | null | undefined, fallback: string): string => {
  const c = (code ?? "").trim().toUpperCase();
  return isCurrencyCode(c) ? c : fallback;
};

/** How many decimal places a currency uses: USD/INR 2, JPY/KRW 0,
 *  KWD/BHD 3. Read from Intl so every code is right, not just the
 *  common ones. */
export function currencyDecimals(code: string): number {
  const ccy = (code || "USD").toUpperCase();
  try {
    const opts = new Intl.NumberFormat("en-US", { style: "currency", currency: ccy }).resolvedOptions();
    return opts.maximumFractionDigits ?? 2;
  } catch {
    return 2;
  }
}

/** How many decimal places an amount is SHOWN with (C119c): at most
 *  two, whatever the currency's own count is. Amounts are carried in
 *  hundredths inside, which is exact for two-decimal currencies; a
 *  three-decimal currency (the Kuwaiti or Bahraini dinar) is therefore
 *  shown rounded to two decimals — the third decimal is never shown,
 *  and a typed third decimal does not survive a save. That limit is
 *  deliberate and recorded here and in DATA-PLAN.md. */
export function displayDecimals(code: string): number {
  return Math.min(currencyDecimals(code), 2);
}

/** The locale whose digit grouping the currency uses. India groups
 *  12,34,567; every other currency here uses its Intl rules under
 *  en-US, which also disambiguates shared signs (CAD → CA$, AUD → A$,
 *  HKD → HK$) so two currencies that share a sign are never confused. */
export const currencyLocale = (code: string): string =>
  (code || "").toUpperCase() === "INR" ? "en-IN" : "en-US";

/** Formats an amount carried in hundredths, in its own currency, with
 *  that currency's own decimals and grouping. `cents: true` shows the
 *  currency's full decimal places; otherwise whole units (0 decimals
 *  for two-decimal currencies, and still 0 for the yen, whose own
 *  decimal count is 0 either way). */
export function formatCcy(cents: number, code: string, opts: { cents?: boolean } = {}): string {
  const ccy = (code || "USD").toUpperCase();
  const digits = opts.cents ? displayDecimals(ccy) : 0;
  try {
    const abs = new Intl.NumberFormat(currencyLocale(ccy), {
      style: "currency", currency: ccy,
      minimumFractionDigits: digits, maximumFractionDigits: digits,
    }).format(Math.abs(cents) / 100);
    return cents < 0 ? `−${abs}` : abs;
  } catch {
    // An unknown code still renders as a number with the code named —
    // never a guessed sign.
    const abs = (Math.abs(cents) / 100).toFixed(digits);
    return cents < 0 ? `−${ccy} ${abs}` : `${ccy} ${abs}`;
  }
}

/** The sign a currency is written with ("$", "₹", "CA$"): the sign
 *  Intl itself chooses, so currencies sharing a plain "$" are shown
 *  apart (CA$, A$, …) with no sign written into a screen by hand.
 *  Used only for compact labels; amounts go through formatCcy. */
export function currencySymbol(code: string): string {
  const ccy = (code || "").trim().toUpperCase();
  if (!isCurrencyCode(ccy)) return ccy;
  try {
    const parts = new Intl.NumberFormat(currencyLocale(ccy), {
      style: "currency",
      currency: ccy,
    }).formatToParts(0);
    return parts.find((p) => p.type === "currency")?.value ?? ccy;
  } catch {
    return ccy;
  }
}

/** A rate spoken the way a person says it (C119a): "1 USD = ₹94" —
 *  the main currency against the other one, in the direction whose
 *  number is the larger one, so the number typed is almost always
 *  above 1 and never a long decimal. Stored rates stay "units of the
 *  currency per 1 USD" inside (the pivot); this quote is only how a
 *  rate is asked for and shown, and storedRateFromQuote converts a
 *  typed answer back to the stored pivot rate for the OTHER currency.
 *  Rates here are per-USD rates for the two currencies (USD's own is
 *  1); a missing rate (null) makes the direction a best guess from the
 *  side that is known — once a rate exists the quote is exact. */
export interface RateQuote {
  /** "1 {from} = {value} {to}" — the currency whose unit is worth more. */
  from: string;
  to: string;
  /** Units of `to` per 1 `from`, always >= 1 when both rates are known. */
  value: number;
}

export function rateQuote(
  main: string,
  other: string,
  rateMainPerUsd: number | null,
  rateOtherPerUsd: number | null,
): RateQuote {
  const rm = rateMainPerUsd != null && rateMainPerUsd > 0 ? rateMainPerUsd : null;
  const ro = rateOtherPerUsd != null && rateOtherPerUsd > 0 ? rateOtherPerUsd : null;
  if (rm != null && ro != null) {
    const perMain = ro / rm; // units of other per 1 main
    if (perMain >= 1) return { from: main, to: other, value: perMain };
    return { from: other, to: main, value: rm / ro };
  }
  // One side unknown: quote from the currency whose unit is worth
  // more per the side we know (fewer units per USD = worth more);
  // the unknown side counts as worth less, which is the common case
  // (a person usually fixes a rate for a currency with many units
  // per dollar). The typed value still converts exactly on save.
  const mainUnits = rm ?? Number.POSITIVE_INFINITY;
  const otherUnits = ro ?? Number.POSITIVE_INFINITY;
  if (mainUnits <= otherUnits) {
    return { from: main, to: other, value: rm != null && ro != null ? ro / rm : 0 };
  }
  return { from: other, to: main, value: rm != null && ro != null ? rm / ro : 0 };
}

/** The stored pivot rate (units of `other` per 1 USD) for a value the
 *  person typed against a quote: "1 {quote.from} = typed {quote.to}".
 *  Needs the main currency's own per-USD rate (1 when the main
 *  currency is USD); returns null when that is unknown, so a rate is
 *  never saved on a guess. */
export function storedRateFromQuote(
  quote: Pick<RateQuote, "from" | "to">,
  main: string,
  other: string,
  typed: number,
  rateMainPerUsd: number | null,
): number | null {
  if (!Number.isFinite(typed) || typed <= 0) return null;
  if (rateMainPerUsd == null || rateMainPerUsd <= 0) return null;
  // typed: 1 from = typed to. rate(to)/rate(from) = typed, rates per USD.
  if (quote.from === main && quote.to === other) return typed * rateMainPerUsd;
  if (quote.from === other && quote.to === main) return rateMainPerUsd / typed;
  return null;
}

/** The display name of a currency ("Indian Rupee"). */
export function currencyName(code: string): string {
  const ccy = (code || "").toUpperCase();
  try {
    return new Intl.DisplayNames(["en-US"], { type: "currency" }).of(ccy) ?? ccy;
  } catch {
    return ccy;
  }
}
