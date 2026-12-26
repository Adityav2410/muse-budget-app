// Demo as-of date (C120, this test copy only).
//
// The demo's dataset is fixed at its own today (Dec 23, 2026), so
// time-based notices that belong to other dates — Home's "Extra
// paycheck coming", which names an extra paycheck inside the next
// two weeks — can never be seen in it: no extra paycheck falls in
// December's window. The as-of date lets a person look at the demo
// AS OF another date (Mar 20, 2027, say, ten days before Alex's
// Mar 30 extra paycheck) so those screens can be checked on screen.
//
// It is a view tool only, and demo-only: it lives on this device,
// changes nothing in the dataset and nothing on any server, and the
// DataProvider applies it only while the data is the demo's. The
// date the brief names is offered as a one-tap preset in the shell.

export const DEMO_ASOF_KEY = "budget-demo-asof";
/** The date from the brief: ten days before the Mar 30, 2027 extra. */
export const DEMO_ASOF_PRESET = "2027-03-20";

const DATE_SHAPE = /^\d{4}-\d{2}-\d{2}$/;

/** A stored as-of value, or null when there is none (or it is not a
 *  real calendar date). */
export function parseDemoAsOf(raw: string | null | undefined): string | null {
  if (!raw || !DATE_SHAPE.test(raw)) return null;
  const d = new Date(`${raw}T12:00:00`);
  if (Number.isNaN(d.getTime())) return null;
  // Reject rolled-over dates like 2027-02-31.
  const back = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  return back === raw ? raw : null;
}

export function readDemoAsOf(): string | null {
  try {
    return parseDemoAsOf(localStorage.getItem(DEMO_ASOF_KEY));
  } catch {
    return null;
  }
}

export function writeDemoAsOf(value: string | null): void {
  try {
    if (value) localStorage.setItem(DEMO_ASOF_KEY, value);
    else localStorage.removeItem(DEMO_ASOF_KEY);
  } catch {
    // Storage unavailable: the choice still applies for this visit.
  }
}
