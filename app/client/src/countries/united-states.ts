import type { CountryFile } from "./types";

/** The United States country file (C106). */
export const UNITED_STATES: CountryFile = {
  id: "united-states",
  name: "United States",
  mainCurrency: "USD",
  numberLocale: "en-US",
  dateLocale: "en-US",
  firstDayOfWeek: 0,
  payScheduleKind: "biweekly",
  payScheduleLabel: "Every 2 weeks",
  payslipType: "us",
  accountTypes: ["checking", "savings", "401(k)", "IRA", "HSA", "brokerage"],
  // C141: the default set's names (groups.ts carries the full set).
  starterCategories: ["Rent or mortgage", "Groceries", "Restaurants", "Gas and charging", "Electricity and gas", "Internet", "Phone", "Subscriptions"],
};
