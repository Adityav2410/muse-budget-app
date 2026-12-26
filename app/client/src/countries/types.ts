// Country files (C106, test copy only).
//
// One small data file per country — everything the app needs to know
// about a country lives in its file, and NO screen code names a
// country: screens read the chosen country's file through this module
// and render whatever it says. Adding a country later means adding
// one file here (plus its test), nothing else.
//
// A country file carries: the country's name, its main currency, the
// number and date style (locales — digit grouping and date wording
// follow them), the first day of the week, the usual pay schedule,
// the payslip type a new income source starts with, the usual account
// types, and a few starting category names for a new household.

export type PayScheduleKind = "weekly" | "biweekly" | "semimonthly" | "monthly" | "varies";
export type CountryPayslipType = "us" | "india" | "simple";

export interface CountryFile {
  id: string;
  name: string;
  /** The currency a household in this country starts with. */
  mainCurrency: string;
  /** Locale for numbers (digit grouping): en-IN groups 12,34,567. */
  numberLocale: string;
  /** Locale for dates. Each person can still see dates in their own
   *  style — this is the household's starting style. */
  dateLocale: string;
  /** 0 = Sunday … 6 = Saturday. */
  firstDayOfWeek: 0 | 1 | 2 | 3 | 4 | 5 | 6;
  /** The usual pay schedule in this country. */
  payScheduleKind: PayScheduleKind;
  /** The same schedule, the way a person says it. */
  payScheduleLabel: string;
  /** The payslip type (paychecks.ts PAYSLIP_TYPES) new income
   *  sources start with for this country. */
  payslipType: CountryPayslipType;
  /** The account types a household here usually has. */
  accountTypes: string[];
  /** A few starting category names for a new household. */
  starterCategories: string[];
}
