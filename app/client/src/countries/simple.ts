import type { CountryFile } from "./types";

/** The Simple country file (C106): for every country without its own
 *  file. Its main currency is only a fallback — a first guess (C107)
 *  or the person supplies the real one, and the "Country and money"
 *  screen shows it for confirmation like any other. */
export const SIMPLE: CountryFile = {
  id: "simple",
  name: "Simple",
  mainCurrency: "USD",
  numberLocale: "en-US",
  dateLocale: "en-GB",
  firstDayOfWeek: 1,
  payScheduleKind: "monthly",
  payScheduleLabel: "Once a month",
  payslipType: "simple",
  accountTypes: ["checking", "savings"],
  starterCategories: ["Housing", "Food", "Transport", "Utilities"],
};
