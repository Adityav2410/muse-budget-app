// The "How often" choice (C135): one shared control for the recurring
// charge form and the item form, so both ask the same questions in the
// same words. Only the question that fits the chosen rhythm is shown,
// and a sentence underneath says the charge back with its real
// monthly and yearly cost.
import {
  rhythmSentence, weekdayOf, type Rhythm, type RhythmKind,
} from "./rhythm";

const inputCls = "t-body mt-1 min-h-11 w-full rounded-control border border-outline-variant bg-surface px-3 py-2 text-on-surface outline-none placeholder:text-on-surface-subtle focus:border-primary";
const numCls = "t-body mt-1 min-h-11 w-24 rounded-control border border-outline-variant bg-surface px-3 py-2 text-on-surface outline-none focus:border-primary";

export const RHYTHM_OPTIONS: { value: string; label: string }[] = [
  { value: "weekly", label: "Every week" },
  { value: "biweekly", label: "Every 2 weeks" },
  { value: "semimonthly", label: "Twice a month" },
  { value: "monthly", label: "Every month" },
  { value: "quarterly", label: "Every 3 months" },
  { value: "semiannual", label: "Every 6 months" },
  { value: "yearly", label: "Every year" },
  { value: "everyN", label: "Other" },
];

export function RhythmFields({ rhythm, onChange, cents }: {
  rhythm: Rhythm;
  onChange: (r: Rhythm) => void;
  /** The charge's amount in cents, for the say-it-back sentence. */
  cents: number;
}) {
  const set = (patch: Partial<Rhythm>) => onChange({ ...rhythm, ...patch });
  const kind = rhythm.kind;
  const dayText = rhythm.day == null ? "" : String(rhythm.day);
  const setDay = (v: string) => {
    const n = Number(v);
    set({ day: v === "" ? null : Number.isInteger(n) && n >= 1 && n <= 31 ? n : rhythm.day, anchor: rhythm.anchor });
  };
  return (
    <div>
      <label className="block">
        <span className="t-label text-on-surface">How often</span>
        <select
          aria-label="How often"
          value={kind}
          onChange={(e) => set({ kind: e.target.value as RhythmKind })}
          className={inputCls}
        >
          {RHYTHM_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      </label>

      {kind === "everyN" && (
        <div className="mt-3 flex flex-wrap items-end gap-3">
          <label className="block">
            <span className="t-label text-on-surface">Every</span>
            <input
              aria-label="Every how many"
              inputMode="numeric"
              value={String(rhythm.everyN)}
              onChange={(e) => {
                const n = Number(e.target.value.replace(/[^0-9]/g, ""));
                if (Number.isInteger(n) && n >= 2 && n <= 52) set({ everyN: n });
                else if (e.target.value === "") set({ everyN: 2 });
              }}
              className={numCls}
            />
          </label>
          <label className="block">
            <span className="t-label text-on-surface">Weeks or months</span>
            <select
              aria-label="Weeks or months"
              value={rhythm.unit}
              onChange={(e) => set({ unit: e.target.value as "weeks" | "months" })}
              className="t-body mt-1 min-h-11 rounded-control border border-outline-variant bg-surface px-3 py-2 text-on-surface"
            >
              <option value="weeks">weeks</option>
              <option value="months">months</option>
            </select>
          </label>
        </div>
      )}

      {(kind === "weekly" || kind === "biweekly" || (kind === "everyN" && rhythm.unit === "weeks")) && (
        <label className="mt-3 block">
          <span className="t-label text-on-surface">Next date{rhythm.anchor ? ` — a ${weekdayOf(rhythm.anchor)}` : ""}</span>
          <input
            type="date" aria-label="Next date" value={rhythm.anchor}
            onChange={(e) => set({ anchor: e.target.value })}
            className={inputCls}
          />
          <span className="t-body-sm mt-1 block text-on-surface-muted">The day of the week comes from this date.</span>
        </label>
      )}

      {kind === "semimonthly" && (
        <div className="mt-3 flex flex-wrap gap-3">
          <label className="block">
            <span className="t-label text-on-surface">First day</span>
            <input aria-label="First day" inputMode="numeric" value={dayText}
              onChange={(e) => setDay(e.target.value.replace(/[^0-9]/g, "").slice(0, 2))} placeholder="1" className={numCls} />
          </label>
          <label className="block">
            <span className="t-label text-on-surface">Second day</span>
            <select
              aria-label="Second day"
              value={rhythm.day2 === "last" ? "last" : rhythm.day2 == null ? "" : String(rhythm.day2)}
              onChange={(e) => set({ day2: e.target.value === "last" ? "last" : e.target.value === "" ? null : Number(e.target.value) })}
              className="t-body mt-1 min-h-11 rounded-control border border-outline-variant bg-surface px-3 py-2 text-on-surface"
            >
              <option value="">Pick a day…</option>
              {Array.from({ length: 31 }, (_, i) => i + 1).map((d) => <option key={d} value={d}>{d}</option>)}
              <option value="last">Last day of the month</option>
            </select>
          </label>
        </div>
      )}

      {kind === "monthly" && (
        <div className="mt-3 flex flex-wrap items-end gap-3">
          <label className="flex flex-col gap-1">
            <span className="t-label text-on-surface">Day of the month</span>
            <input aria-label="Day of the month" inputMode="numeric" value={dayText}
              disabled={rhythm.day == null}
              onChange={(e) => setDay(e.target.value.replace(/[^0-9]/g, "").slice(0, 2))} placeholder="15" className={numCls} />
          </label>
          <label className="flex min-h-11 items-center gap-2">
            <input
              type="checkbox" aria-label="Last day of the month"
              checked={rhythm.day == null}
              onChange={(e) => set({ day: e.target.checked ? null : 15 })}
              className="size-5 accent-[var(--acc)]"
            />
            <span className="t-body text-on-surface">Last day of the month</span>
          </label>
        </div>
      )}

      {(kind === "quarterly" || kind === "semiannual" || kind === "yearly" || (kind === "everyN" && rhythm.unit === "months")) && (
        <label className="mt-3 block">
          <span className="t-label text-on-surface">Next date</span>
          <input
            type="date" aria-label="Next date" value={rhythm.anchor}
            onChange={(e) => set({ anchor: e.target.value, day: e.target.value ? Number(e.target.value.slice(8, 10)) || rhythm.day : rhythm.day })}
            className={inputCls}
          />
        </label>
      )}

      <label className="mt-3 block">
        <span className="t-label text-on-surface">Ends on <span className="font-normal text-on-surface-muted">(if it ends)</span></span>
        <input
          type="date" aria-label="Ends on" value={rhythm.endsOn}
          onChange={(e) => set({ endsOn: e.target.value })}
          className={inputCls}
        />
      </label>

      {cents > 0 && rhythm.anchor && (
        <p aria-live="polite" className="t-body-sm mt-3 text-on-surface-muted">{rhythmSentence(cents, rhythm)}</p>
      )}
    </div>
  );
}
