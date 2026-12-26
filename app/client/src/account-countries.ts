// Countries an account or a thing you own can be in (C133 point 6):
// nobody sets up a list of countries — each account or thing simply
// says where it is, and the app adds up from there. This list is
// only the picker's choices for the "where it is" field, with the
// first-guess currency for each: the guess fills the currency field
// and can always be changed. The household's own country (Settings'
// "Where you live") is NOT this list and is never read from here.

export interface AccountCountry { name: string; currency: string }

export const ACCOUNT_COUNTRIES: AccountCountry[] = [
  { name: "United States", currency: "USD" },
  { name: "India", currency: "INR" },
  { name: "United Kingdom", currency: "GBP" },
  { name: "Canada", currency: "CAD" },
  { name: "Australia", currency: "AUD" },
  { name: "United Arab Emirates", currency: "AED" },
  { name: "Singapore", currency: "SGD" },
  { name: "Germany", currency: "EUR" },
  { name: "France", currency: "EUR" },
  { name: "Ireland", currency: "EUR" },
  { name: "Netherlands", currency: "EUR" },
  { name: "Spain", currency: "EUR" },
  { name: "Italy", currency: "EUR" },
  { name: "Switzerland", currency: "CHF" },
  { name: "Norway", currency: "NOK" },
  { name: "Sweden", currency: "SEK" },
  { name: "Denmark", currency: "DKK" },
  { name: "Japan", currency: "JPY" },
  { name: "China", currency: "CNY" },
  { name: "Hong Kong", currency: "HKD" },
  { name: "New Zealand", currency: "NZD" },
  { name: "Pakistan", currency: "PKR" },
  { name: "Bangladesh", currency: "BDT" },
  { name: "Nepal", currency: "NPR" },
  { name: "Sri Lanka", currency: "LKR" },
  { name: "Malaysia", currency: "MYR" },
  { name: "Thailand", currency: "THB" },
  { name: "South Korea", currency: "KRW" },
  { name: "Brazil", currency: "BRL" },
  { name: "Mexico", currency: "MXN" },
  { name: "South Africa", currency: "ZAR" },
  { name: "Saudi Arabia", currency: "SAR" },
  { name: "Qatar", currency: "QAR" },
  { name: "Kuwait", currency: "KWD" },
  { name: "Philippines", currency: "PHP" },
  { name: "Indonesia", currency: "IDR" },
  { name: "Poland", currency: "PLN" },
  { name: "Turkey", currency: "TRY" },
];

/** The first-guess currency for a country name ("" when unknown). */
export function currencyGuessForCountry(name: string): string {
  return ACCOUNT_COUNTRIES.find((c) => c.name === name)?.currency ?? "";
}
