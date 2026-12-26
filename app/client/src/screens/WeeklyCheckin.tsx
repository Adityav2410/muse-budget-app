import { PageHeader } from "../design";
import { useData, useAct, useMonth } from "../data";
import { api } from "../api";
import { useNav } from "../nav";
import { Section } from "../ui";
import { shortDate } from "../say";
import { staleValueAccounts } from "../adapter";

export const CHECKIN_STEPS = [
  { id: "sort", label: "Sort the new purchases", hint: "Anything that arrived this week and isn't filed yet" },
  { id: "bills", label: "Look at the recurring charges coming up", hint: "What's due before the next paycheck" },
  { id: "goals", label: "Move money to goals", hint: "Set aside this week's goal money, then move it in your bank app" },
  { id: "month", label: "Look at the month together", hint: "What's left, and whether anything needs to move" },
] as const;

/** Monday of the week containing a date (YYYY-MM-DD). */
export function weekStartOf(date: string): string {
  const d = new Date(`${date}T12:00:00`);
  const monday = new Date(d);
  monday.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return `${monday.getFullYear()}-${String(monday.getMonth() + 1).padStart(2, "0")}-${String(monday.getDate()).padStart(2, "0")}`;
}

/** The weekly check-in (design Part 5): four steps, shared through the
 *  CHECKINS tab so both people see the same progress. */
export function WeeklyCheckin() {
  const data = useData();
  const { today } = useMonth();
  const nav = useNav();
  const act = useAct();
  const weekStart = weekStartOf(today);
  const doneCount = CHECKIN_STEPS.filter((s) => data.checkins.some((c) => c.weekStart === weekStart && c.step === s.id && c.doneBy)).length;

  return (
    <>
      <PageHeader onBack={nav.back}>Weekly check-in</PageHeader>
      <p className="mt-2 text-[var(--ink-2)]">
        Four steps for the week of {shortDate(weekStart)}. Whoever does a step ticks it, and both of you see it.
      </p>
      <p className="mt-3 font-semibold">{doneCount} of {CHECKIN_STEPS.length} done</p>
      {/* C133 point 4: the same quiet staleness line as Accounts. */}
      {(() => {
        const stale = staleValueAccounts(data, today);
        return stale.length > 0 ? (
          <p className="mt-2 text-[var(--ink-2)]">
            {stale.length} {stale.length === 1 ? "value is" : "values are"} more than a year old (bank and investment balances kept by hand: more than 3 months) — Accounts has an Update values list.
          </p>
        ) : null;
      })()}

      <Section title="The four steps">
        {CHECKIN_STEPS.map((step, i) => {
          const record = data.checkins.find((c) => c.weekStart === weekStart && c.step === step.id);
          const done = Boolean(record?.doneBy);
          return (
            <label key={step.id} className="flex min-h-14 items-center gap-3 border-b border-[var(--rule)] py-2">
              <input
                type="checkbox"
                checked={done}
                aria-label={step.label}
                onChange={(e) => void act(
                  () => api.saveCheckinStep({ weekStart, step: step.id, done: e.target.checked }),
                  { toast: e.target.checked ? `${step.label} — done.` : `${step.label} reopened.` },
                )}
                className="size-6 shrink-0"
              />
              <span>
                <span className={`block font-semibold ${done ? "text-[var(--ink-2)] line-through" : ""}`}>{i + 1}. {step.label}</span>
                <span className="block text-sm text-[var(--ink-2)]">
                  {done ? `Done by ${record?.doneBy}` : step.hint}
                </span>
              </span>
            </label>
          );
        })}
      </Section>
      <p className="mt-4 text-[var(--ink-2)]">Next week starts with a fresh set of steps. Past weeks stay in the sheet.</p>
    </>
  );
}

