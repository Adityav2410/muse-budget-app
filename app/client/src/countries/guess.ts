// The first guess (C107, test copy only).
//
// On FIRST setup only, the app guesses the household's country from
// the device itself: the time zone first, the browser language second
// (many phones in India are set to US English, so the time zone comes
// first and wins). Nothing is asked for — no location permission, no
// internet-address lookup — and nothing is sent anywhere: this runs
// entirely on the device, and the guess only fills in the "Country
// and money" screen for the person to confirm or change.
//
//   an India time zone → the India file and INR
//   a US time zone     → the United States file and USD
//   another known zone → that zone's currency, with the Simple file
//   nothing fits       → no guess at all (null): the screen asks,
//                        with nothing filled in.
//
// The answer the person confirms is saved in the household's sheet
// (the `country`, `currency` and `second_currency` settings) and wins
// from then on: traveling, a new phone or a partner in another
// country never changes it, and a household that already exists is
// never asked again. resolveCountryChoice is that rule: a saved
// choice beats any guess, always.

export interface CountryGuess {
  countryId: string;
  currency: string;
}

/** A choice as saved (in the household's settings, or held on the
 *  device until the household's sheet exists). */
export interface CountryChoice {
  countryId: string;
  currency: string;
  secondCurrency: string;
}

const INDIA_ZONES = new Set(["Asia/Kolkata", "Asia/Calcutta"]);

const US_ZONES = new Set([
  "America/New_York", "America/Detroit",
  "America/Chicago",
  "America/Denver", "America/Boise", "America/Phoenix",
  "America/Los_Angeles", "America/Anchorage", "America/Juneau",
  "America/Sitka", "America/Nome", "Pacific/Honolulu",
  "America/Indiana/Indianapolis", "America/Indiana/Knox", "America/Indiana/Marengo",
  "America/Indiana/Petersburg", "America/Indiana/Tell_City", "America/Indiana/Vevay",
  "America/Indiana/Vincennes", "America/Indiana/Winamac",
  "America/Kentucky/Louisville", "America/Kentucky/Monticello",
  "America/North_Dakota/Beulah", "America/North_Dakota/Center", "America/North_Dakota/New_Salem",
  "America/Menominee",
  "US/Eastern", "US/Central", "US/Mountain", "US/Pacific", "US/Alaska", "US/Hawaii", "US/Arizona",
]);

/** Other zones whose currency is known: the guess is the Simple file
 *  with that zone's currency. */
const ZONE_CURRENCY: Record<string, string> = {
  "Europe/Berlin": "EUR", "Europe/Munich": "EUR", "Europe/Paris": "EUR",
  "Europe/Madrid": "EUR", "Europe/Rome": "EUR", "Europe/Amsterdam": "EUR",
  "Europe/Brussels": "EUR", "Europe/Vienna": "EUR", "Europe/Dublin": "EUR",
  "Europe/Lisbon": "EUR", "Europe/Helsinki": "EUR", "Europe/Athens": "EUR",
  "Europe/London": "GBP",
  "Europe/Zurich": "CHF", "Europe/Stockholm": "SEK", "Europe/Oslo": "NOK",
  "Europe/Copenhagen": "DKK", "Europe/Warsaw": "PLN", "Europe/Prague": "CZK",
  "Europe/Budapest": "HUF", "Europe/Moscow": "RUB", "Europe/Istanbul": "TRY",
  "Asia/Tokyo": "JPY", "Asia/Seoul": "KRW", "Asia/Shanghai": "CNY",
  "Asia/Hong_Kong": "HKD", "Asia/Taipei": "TWD", "Asia/Singapore": "SGD",
  "Asia/Bangkok": "THB", "Asia/Jakarta": "IDR", "Asia/Manila": "PHP",
  "Asia/Ho_Chi_Minh": "VND", "Asia/Kuala_Lumpur": "MYR", "Asia/Dubai": "AED",
  "Asia/Qatar": "QAR", "Asia/Riyadh": "SAR", "Asia/Kuwait": "KWD",
  "Asia/Karachi": "PKR", "Asia/Dhaka": "BDT", "Asia/Kathmandu": "NPR",
  "Asia/Colombo": "LKR", "Asia/Jerusalem": "ILS", "Asia/Tel_Aviv": "ILS",
  "Australia/Sydney": "AUD", "Australia/Melbourne": "AUD", "Australia/Brisbane": "AUD",
  "Australia/Perth": "AUD", "Australia/Adelaide": "AUD", "Pacific/Auckland": "NZD",
  "America/Toronto": "CAD", "America/Vancouver": "CAD", "America/Winnipeg": "CAD",
  "America/Montreal": "CAD", "America/Mexico_City": "MXN", "America/Sao_Paulo": "BRL",
  "America/Santiago": "CLP", "America/Bogota": "COP", "America/Lima": "PEN",
  "America/Argentina/Buenos_Aires": "ARS",
  "Africa/Johannesburg": "ZAR", "Africa/Lagos": "NGN", "Africa/Cairo": "EGP",
  "Africa/Nairobi": "KES",
};

/** The language hint, used only when the time zone says nothing:
 *  a region in the browser language (en-IN, de-DE) points at that
 *  region's country file when one exists, else its currency with the
 *  Simple file. */
const REGION_COUNTRY: Record<string, CountryGuess> = {
  IN: { countryId: "india", currency: "INR" },
  US: { countryId: "united-states", currency: "USD" },
};
const REGION_CURRENCY: Record<string, string> = {
  DE: "EUR", FR: "EUR", ES: "EUR", IT: "EUR", NL: "EUR", BE: "EUR", AT: "EUR",
  IE: "EUR", PT: "EUR", FI: "EUR", GR: "EUR",
  GB: "GBP", CH: "CHF", SE: "SEK", NO: "NOK", DK: "DKK", PL: "PLN",
  CZ: "CZK", HU: "HUF", RU: "RUB", TR: "TRY",
  JP: "JPY", KR: "KRW", CN: "CNY", HK: "HKD", TW: "TWD", SG: "SGD",
  TH: "THB", ID: "IDR", PH: "PHP", VN: "VND", MY: "MYR", AE: "AED",
  QA: "QAR", SA: "SAR", KW: "KWD", PK: "PKR", BD: "BDT", NP: "NPR", LK: "LKR",
  IL: "ILS", AU: "AUD", NZ: "NZD", CA: "CAD", MX: "MXN", BR: "BRL",
  CL: "CLP", CO: "COP", PE: "PEN", AR: "ARS", ZA: "ZAR", NG: "NGN",
  EG: "EGP", KE: "KES",
};

/** The region subtag of a BCP-47 language ("en-IN" → "IN",
 *  "zh-Hans-CN" → "CN", "en" → ""). */
function regionOf(language: string): string {
  const parts = (language ?? "").split(/[-_]/);
  for (let i = 1; i < parts.length; i++) {
    const p = parts[i]!;
    if (/^[A-Za-z]{2}$/.test(p)) return p.toUpperCase();
    if (/^\d{3}$/.test(p)) return p; // a UN M.49 region — no file uses one
  }
  return "";
}

/** The guess for a device with this time zone and browser language.
 *  Pure — the device values are passed in, so every case is testable.
 *  Null when nothing fits: the setup screen then asks, with no guess
 *  filled in. */
export function guessCountry(timeZone: string, language: string): CountryGuess | null {
  const tz = (timeZone ?? "").trim();
  if (INDIA_ZONES.has(tz)) return { countryId: "india", currency: "INR" };
  if (US_ZONES.has(tz)) return { countryId: "united-states", currency: "USD" };
  const zoneCurrency = ZONE_CURRENCY[tz];
  if (zoneCurrency) return { countryId: "simple", currency: zoneCurrency };
  const region = regionOf(language ?? "");
  if (region) {
    const byRegion = REGION_COUNTRY[region];
    if (byRegion) return byRegion;
    const currency = REGION_CURRENCY[region];
    if (currency) return { countryId: "simple", currency };
  }
  return null;
}

/** The guess for THIS device, read from the device itself — the time
 *  zone and the browser language, nothing else. Never a location
 *  request, never a network call. */
export function deviceGuess(): CountryGuess | null {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone ?? "";
    const language = typeof navigator !== "undefined" ? (navigator.language ?? "") : "";
    return guessCountry(tz, language);
  } catch {
    return null;
  }
}

/** The rule that makes a saved answer win (C107): when the household
 *  already has a choice saved, that is the choice — the device guess
 *  is not even consulted. Only a household with nothing saved gets
 *  the guess, and only a guess of nothing gets an empty screen. */
export function resolveCountryChoice(
  saved: CountryChoice | null,
  guess: CountryGuess | null,
): CountryChoice | null {
  if (saved && saved.countryId) return saved;
  if (guess) return { countryId: guess.countryId, currency: guess.currency, secondCurrency: "" };
  return null;
}
