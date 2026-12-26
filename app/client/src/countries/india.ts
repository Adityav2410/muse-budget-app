import type { CountryFile } from "./types";

/** The India country file (C106). */
export const INDIA: CountryFile = {
  id: "india",
  name: "India",
  mainCurrency: "INR",
  numberLocale: "en-IN",
  dateLocale: "en-IN",
  firstDayOfWeek: 0,
  payScheduleKind: "monthly",
  payScheduleLabel: "Once a month",
  payslipType: "india",
  accountTypes: ["savings", "fixed deposit", "EPF", "PPF", "NPS", "mutual funds"],
  // C141: the India set uses the country names (Petrol, not Gas) and
  // adds Domestic help, Cooking gas, Society maintenance, Two-wheeler
  // and Festivals — those five start switched off (see groups.ts).
  starterCategories: ["Rent or mortgage", "Groceries", "Restaurants", "Petrol", "Electricity and gas", "Cooking gas", "Phone", "Subscriptions", "Domestic help", "Society maintenance", "Two-wheeler", "Festivals"],
};
