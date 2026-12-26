// The one shared chart readout (C130): every chart in the app shows
// its numbers the same way. The readout follows the nearest month or
// day — the whole column is the target, never just the dot or bar —
// with the month (or day) on top, one line per series, and the same
// calculated numbers the table under the chart shows (each chart
// passes its readouts in from the figures it already computed; the
// readout itself works nothing out again).
//
// Mouse: moving over the chart picks the nearest point. Touch: a tap
// picks it and it stays until a tap elsewhere (a swipe that starts on
// the chart is left alone — nothing here calls preventDefault on
// touch movement, so the page swipe still works). Keyboard: the chart
// can be focused, Left/Right move by point, Escape closes, and a
// screen reader hears the same words through the live region. The box
// flips side near the right edge so it never leaves the chart card,
// and it appears at once — no sliding or fading.
import { useEffect, useRef, useState, type ReactNode } from "react";

export interface ReadoutLine {
  /** The series colour dot (charts with coloured lines). */
  color?: string;
  label: string;
  /** The main figure, in the page's current unit. */
  value: string;
  /** The other unit, or a change figure, in small gray text. */
  sub?: string;
  /** The line nearest the pointer (Trends) reads bold. */
  bold?: boolean;
}

export interface Readout {
  /** The month and year (or the day) on top. */
  title: string;
  lines: ReadoutLine[];
  /** e.g. "so far" for a month still running. */
  note?: string;
}

/** The readout's words as one sentence — what a screen reader hears,
 *  and what the checks compare against the tables. */
export function readoutText(r: Readout): string {
  const parts = [r.title, ...r.lines.map((l) => `${l.label} ${l.value}${l.sub ? ` (${l.sub})` : ""}`)];
  if (r.note) parts.push(r.note);
  return parts.join(" · ");
}

/** Which point of `count` the pointer at `frac` (0–1 across the plot)
 *  is nearest to. Points are spread evenly, first to last. */
export function nearestIndex(frac: number, count: number): number {
  if (count <= 1) return 0;
  const f = Math.min(1, Math.max(0, frac));
  return Math.min(count - 1, Math.max(0, Math.round(f * (count - 1))));
}

/** The change from the month before, for the Trends readout (C140):
 *  dollars, and a percent only when the percent says something.
 *  Short form: "+$1,000 vs May" — "vs" plus the month before's short
 *  name when the caller knows it, else "vs last month" — never the
 *  long "from last month". NO percent when the month before was $0,
 *  when it was under $50, or when the change is over 300%: a percent
 *  off a tiny base (e.g. "+$1,000 (5000%)") says nothing, so those
 *  cases show money only. Amounts are cents, so $50 is 5000. */
export function changeText(
  current: number,
  previous: number | null,
  format: (cents: number) => string,
  prevMonthLabel?: string,
): string {
  if (previous === null) return "first month shown";
  const vs = prevMonthLabel ? `vs ${prevMonthLabel}` : "vs last month";
  const diff = current - previous;
  if (diff === 0) return `no change ${vs}`;
  const signed = `${diff > 0 ? "+" : "−"}${format(Math.abs(diff))}`;
  if (previous === 0) return `${signed} ${vs}`;
  if (Math.abs(previous) < 5000) return `${signed} ${vs}`;
  const pct = Math.abs(Math.round((diff / Math.abs(previous)) * 100));
  if (pct > 300) return `${signed} ${vs}`;
  return `${signed} (${pct}%) ${vs}`;
}

/** The readout box itself: an absolutely positioned card inside the
 *  chart's own card. `xPct` is the active point's position across the
 *  plot (0–100); past 55% the box flips to the point's left so it
 *  never leaves the card or covers the point it describes. C140: the
 *  box is w-max — as wide as its longest line — with no width cap;
 *  the old max-w-[240px] cap let nowrap lines such as "from last
 *  month" and "75% of money in" run outside the white box. */
export function ChartReadoutBox({ readout, xPct }: { readout: Readout; xPct: number }) {
  const flip = xPct > 55;
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute top-1 z-10 w-max max-w-none rounded-control border border-outline bg-surface px-3 py-2 shadow-[0_4px_16px_rgba(24,24,23,0.14)]"
      style={flip ? { right: `calc(${100 - xPct}% + 10px)` } : { left: `calc(${xPct}% + 10px)` }}
    >
      <p className="t-label text-on-surface">
        {readout.title}
        {readout.note ? <span className="font-normal text-on-surface-muted"> · {readout.note}</span> : null}
      </p>
      <div className="mt-0.5 flex flex-col gap-0.5">
        {readout.lines.map((l, i) => (
          <p key={i} className={`t-body-sm num flex items-baseline gap-1.5 whitespace-nowrap ${l.bold ? "font-bold text-on-surface" : "text-on-surface"}`}>
            {l.color ? <span aria-hidden className="size-2 shrink-0 translate-y-[-1px] rounded-full" style={{ background: l.color }} /> : null}
            <span className={l.bold ? "" : "text-on-surface-muted"}>{l.label}</span>
            <span className="ml-auto pl-2">{l.value}</span>
            {l.sub ? <span className="text-on-surface-subtle">{l.sub}</span> : null}
          </p>
        ))}
      </div>
    </div>
  );
}

/** Wraps a chart and gives it the shared readout behaviour. `children`
 *  is a render function receiving the active index (null = no readout)
 *  so the chart itself can draw the marker line and grow its dots.
 *  `xPctFor` maps an index to its position across the plot for the
 *  readout box; the default spreads the points evenly. */
export function ChartFrame({
  readouts,
  label,
  children,
  xPctFor,
  onNearest,
  className = "",
}: {
  readouts: Readout[];
  label: string;
  children: (active: number | null) => ReactNode;
  xPctFor?: (index: number) => number;
  /** Extra pointer detail (Trends bolding the nearest line): the
   *  pointer's vertical position, 0 at the top of the plot. */
  onNearest?: (fracY: number) => void;
  className?: string;
}) {
  const [active, setActive] = useState<number | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const count = readouts.length;

  // A tap's readout stays until a tap elsewhere (phone rule).
  useEffect(() => {
    if (active === null) return;
    const onDown = (e: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setActive(null);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [active]);

  const fromPointer = (clientX: number, clientY: number) => {
    const el = wrapRef.current;
    if (!el || count === 0) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    setActive(nearestIndex((clientX - rect.left) / rect.width, count));
    if (onNearest && rect.height > 0) onNearest((clientY - rect.top) / rect.height);
  };

  const current = active !== null ? readouts[active] : undefined;
  const xPct = active !== null
    ? (xPctFor ? xPctFor(active) : count > 1 ? (active / (count - 1)) * 100 : 50)
    : 0;

  return (
    <div
      ref={wrapRef}
      className={`relative ${className}`}
      role="figure"
      aria-label={label}
      tabIndex={0}
      onPointerMove={(e) => { if (e.pointerType !== "touch") fromPointer(e.clientX, e.clientY); }}
      onPointerDown={(e) => fromPointer(e.clientX, e.clientY)}
      onPointerLeave={(e) => { if (e.pointerType !== "touch") setActive(null); }}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setActive(null); }}
      onKeyDown={(e) => {
        if (count === 0) return;
        if (e.key === "Escape") { setActive(null); return; }
        if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
          e.preventDefault();
          setActive((a) => {
            const next = a === null ? (e.key === "ArrowRight" ? 0 : count - 1) : a + (e.key === "ArrowRight" ? 1 : -1);
            return Math.min(count - 1, Math.max(0, next));
          });
        }
        if (e.key === "Home") { e.preventDefault(); setActive(0); }
        if (e.key === "End") { e.preventDefault(); setActive(count - 1); }
      }}
    >
      {children(active)}
      {current && <ChartReadoutBox readout={current} xPct={xPct} />}
      <span aria-live="polite" className="sr-only">
        {current ? readoutText(current) : ""}
      </span>
    </div>
  );
}
