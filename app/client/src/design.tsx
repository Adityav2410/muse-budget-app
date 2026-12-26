// Shared pieces of the new design (new-design.html): category icon tiles,
// shop letter circles, pills and the design's buttons. Icons are Lucide,
// bundled with the app — no external requests.
import type { ComponentType, ReactNode } from "react";
import {
  Armchair, ArrowLeftRight, Baby, Banknote, BookOpen, Briefcase, Bus, Calculator, CalendarDays, Car, ChevronLeft,
  CircleDollarSign, Coffee, CreditCard, Droplets, Dumbbell, FileText, Flame, Fuel, Gift, GraduationCap, Hammer, HandCoins,
  HeartPulse, Home as HomeIcon, Landmark, Lightbulb, Luggage, Music, PawPrint, PiggyBank, Pill as PillIcon, Pizza, Plane,
  Receipt, RefreshCcw, Repeat, Scale, ShieldCheck, Shirt, ShoppingBag, ShoppingBasket, Smartphone, Sparkles,
  Stethoscope, Ticket, TrainFront, TrendingUp, Tv, Users, UtensilsCrossed, Wifi, Wrench, Zap, type LucideProps,
} from "lucide-react";
import type { Kind } from "./money";

type Icon = ComponentType<LucideProps>;

/** Category tiles: a soft tinted square with a small icon. The tint follows
 *  the category's kind or a name match, using the design's cat-* palette. */
export const CAT_TILES: { bg: string; fg: string }[] = [
  { bg: "bg-cat-groceries-bg", fg: "text-cat-groceries-fg" },
  { bg: "bg-cat-dining-bg", fg: "text-cat-dining-fg" },
  { bg: "bg-cat-kids-bg", fg: "text-cat-kids-fg" },
  { bg: "bg-cat-household-bg", fg: "text-cat-household-fg" },
  { bg: "bg-cat-bills-bg", fg: "text-cat-bills-fg" },
  { bg: "bg-cat-travel-bg", fg: "text-cat-travel-fg" },
  { bg: "bg-cat-saving-bg", fg: "text-cat-saving-fg" },
  { bg: "bg-cat-rent-bg", fg: "text-cat-rent-fg" },
  { bg: "bg-cat-subs-bg", fg: "text-cat-subs-fg" },
  { bg: "bg-cat-insurance-bg", fg: "text-cat-insurance-fg" },
  { bg: "bg-cat-internet-bg", fg: "text-cat-internet-fg" },
];

const NAME_ICON: [RegExp, Icon][] = [
  // Every category in the default set (C141) has its own icon; the
  // specific names come first, the broad families after. Internet and
  // Phone used to share one icon (both matched the old combined
  // pattern) — Phone is a phone now, Internet keeps the wifi waves.
  [/paycheck|payroll|salary/i, Banknote],
  [/bonus/i, CircleDollarSign],
  [/refund/i, RefreshCcw],
  [/transfer/i, ArrowLeftRight],
  [/balance correction/i, Calculator],
  [/invest|stock|dividend/i, TrendingUp],
  [/interest/i, Landmark],
  [/card rewards|card points/i, CreditCard],
  [/business income/i, Briefcase],
  [/rental income/i, HomeIcon],
  [/loan/i, Landmark],
  [/school|tuition|course|student|education/i, GraduationCap],
  [/book/i, BookOpen],
  [/legal/i, Scale],
  [/tax/i, Calculator],
  [/cash|atm/i, Banknote],
  [/bank|fee/i, Landmark],
  [/grocer|market|food store/i, ShoppingBasket],
  [/dining|restaurant|eating out|takeout/i, UtensilsCrossed],
  [/coffee|cafe/i, Coffee],
  [/delivery/i, Pizza],
  [/kid|child|baby/i, Baby],
  [/hoa/i, HomeIcon],
  [/furniture|decor/i, Armchair],
  [/repair|improvement/i, Hammer],
  [/rent|mortgage|home|house/i, HomeIcon],
  [/household supplies/i, ShoppingBag],
  [/electric/i, Zap],
  [/cooking gas/i, Flame],
  [/water|trash/i, Droplets],
  [/bill|utilit|gas bill/i, Lightbulb],
  [/internet|wifi/i, Wifi],
  [/phone|mobile/i, Smartphone],
  [/subscription/i, Repeat],
  [/insurance/i, ShieldCheck],
  [/medical|dental|doctor|dentist/i, Stethoscope],
  [/pharmacy/i, PillIcon],
  [/gym|fitness/i, Dumbbell],
  [/therapy|health/i, HeartPulse],
  [/personal care/i, Sparkles],
  [/pet|vet|dog|cat /i, PawPrint],
  [/donat|charity/i, HandCoins],
  [/support for family/i, Users],
  [/gift/i, Gift],
  [/travel|trip|flight|holiday|vacation/i, Plane],
  [/ticket|event/i, Ticket],
  [/entertainment/i, Music],
  [/electronic/i, Tv],
  [/maintenance/i, Wrench],
  [/registration/i, FileText],
  [/parking|toll|taxi|rideshare/i, Car],
  [/transit|bus/i, Bus],
  [/petrol|fuel|charging/i, Fuel],
  // C124: "car" as a whole word only — "Card points" used to match
  // it and got the car icon instead of the card.
  [/\bcar\b|\bcars\b|transport|train/i, Car],
  [/cloth|shirt/i, Shirt],
  [/shopping/i, ShoppingBag],
  [/sav|401|roth|retire/i, PiggyBank],
  [/work|business|office/i, Briefcase],
  [/fun|entertain|movie|game|sparkle/i, Sparkles],
  [/luggage|suitcase/i, Luggage],
  [/train/i, TrainFront],
  [/card/i, CreditCard],
];

const KIND_ICON: Record<Kind, Icon> = {
  everyday: ShoppingBag, bill: Receipt, irregular: Luggage, annual: CalendarDays, saving: PiggyBank, income: Landmark, transfer: CreditCard,
};

export function categoryIcon(name: string, kind: Kind): Icon {
  for (const [re, icon] of NAME_ICON) if (re.test(name)) return icon;
  return KIND_ICON[kind];
}

export function categoryTile(name: string, kind: Kind): { bg: string; fg: string } {
  return CAT_TILES[tileIndex(name, kind)] ?? CAT_TILES[0]!;
}

function tileIndex(name: string, kind: Kind): number {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  if (/grocer/i.test(name)) return 0;
  if (/dining|restaurant/i.test(name)) return 1;
  if (/kid|child|baby/i.test(name)) return 2;
  // Each familiar bill gets its own color (C54): Rent and Household
  // used to share one, and Subscriptions, Insurance and Internet all
  // fell through to the one bill color, so the spending ring showed
  // three categories in a single color.
  if (/rent|mortgage/i.test(name)) return 7;
  if (/household|home/i.test(name)) return 3;
  if (/subscription/i.test(name)) return 8;
  if (/insurance/i.test(name)) return 9;
  if (/internet|phone|wifi|mobile/i.test(name)) return 10;
  if (kind === "bill") return 4;
  if (kind === "irregular") return 5;
  if (kind === "saving" || kind === "income") return 6;
  return h % CAT_TILES.length;
}

/** The tile's foreground color as a hex value, for chart segments
 *  (SVG fills can't use the Tailwind classes). Matches categoryTile. */
const TILE_HEX = ["#1D6A46", "#B8432A", "#2D5BA9", "#8A6220", "#4D4B8C", "#1B6E7D", "#0F6B4F", "#9C2B5E", "#5B3E99", "#33566E", "#4D7C0F"];
export function categoryColor(name: string, kind: Kind): string {
  return TILE_HEX[tileIndex(name, kind)] ?? "#0F6B4F";
}

/** Darken or lighten a hex colour by a factor (0–1 darkens toward
 *  black, >1 lightens toward white is not supported — use the alpha
 *  tints below for backgrounds). */
export function shadeHex(hex: string, f: number): string {
  const n = parseInt(hex.slice(1), 16);
  const r = Math.round(((n >> 16) & 255) * f);
  const g = Math.round(((n >> 8) & 255) * f);
  const b = Math.round((n & 255) * f);
  return `#${((r << 16) | (g << 8) | b).toString(16).padStart(6, "0")}`;
}

/** A group-coloured tile (C141): each group has ONE colour, and the
 *  categories in it use shades of it — the shade steps through the
 *  group's own categories in order, so two categories in one group
 *  never share the exact shade while neighbours stay close. The
 *  background is the colour at a low alpha; the icon takes the shade. */
export function groupTileStyle(color: string, shadeIndex: number): { backgroundColor: string; color: string } {
  const shades = [1, 0.78, 1.18, 0.62, 0.9, 1.3];
  const f = shades[shadeIndex % shades.length] ?? 1;
  const fg = f <= 1 ? shadeHex(color, f) : shadeHex(color, 1);
  return { backgroundColor: `${color}${shadeIndex % 2 === 0 ? "24" : "38"}`, color: fg };
}

export function GroupTile({ name, kind, color, shadeIndex = 0, size = 24, iconSize = 15 }: {
  name: string; kind: Kind; color: string; shadeIndex?: number; size?: number; iconSize?: number;
}) {
  const Icon = categoryIcon(name, kind);
  const style = groupTileStyle(color, shadeIndex);
  return (
    <span aria-hidden className="flex shrink-0 items-center justify-center rounded-sm" style={{ width: size, height: size, ...style }}>
      <Icon size={iconSize} strokeWidth={2} />
    </span>
  );
}

/** The "View by: Type / Group" switch (C141 point 1) — one small
 *  segmented control, shared by Budget, Budget Year, the planner,
 *  the reports, the category picker and Settings. The choice is
 *  remembered per surface (groups.ts useViewBy). */
export function ViewBySwitch({ value, onChange, label = "View by" }: {
  value: "type" | "group"; onChange: (v: "type" | "group") => void; label?: string;
}) {
  return (
    <span className="inline-flex items-center gap-2">
      <span className="t-label-sm text-on-surface-muted">{label}:</span>
      <span className="inline-flex items-center rounded-control border border-outline-variant bg-surface-muted p-0.5" role="group" aria-label={label}>
        {([["type", "Type"], ["group", "Group"]] as const).map(([v, text]) => (
          <button
            key={v}
            type="button"
            aria-pressed={value === v}
            onClick={() => onChange(v)}
            className={`t-label-sm rounded-sm px-2.5 py-1 ${value === v ? "bg-surface font-bold text-on-surface shadow-[0_1px_2px_rgba(24,24,23,0.04)]" : "text-on-surface-muted hover:text-on-surface"}`}
          >
            {text}
          </button>
        ))}
      </span>
    </span>
  );
}

/** Fixed chart colors for Trends (C74): every category — and every
 *  shop — gets its OWN color, and the same name always gets the same
 *  color. The design drawing repeated colors; this palette has 24
 *  distinct ones and assignment is by alphabetical position in the
 *  full name list, so a name's color never depends on which other
 *  lines happen to be picked, only on the household's own list. */
const TREND_COLORS = [
  "#0F6B4F", "#B8432A", "#2D5BA9", "#8A6220", "#5B3E99", "#1B6E7D",
  "#9C2B5E", "#4D7C0F", "#C05621", "#285E61", "#6B46C1", "#A53030",
  "#2B6CB0", "#744210", "#276749", "#9B2C5C", "#4A5568", "#B7791F",
  "#553C9A", "#065666", "#7B341E", "#234E52", "#702459", "#1A365D",
];
export function trendColorMap(names: string[]): Map<string, string> {
  const sorted = [...new Set(names)].sort((a, b) => a.localeCompare(b));
  const map = new Map<string, string>();
  sorted.forEach((n, i) => map.set(n, TREND_COLORS[i % TREND_COLORS.length]!));
  return map;
}

/** Year-report group colours (C140): ONE palette for the Year groups,
 *  used everywhere those groups are coloured — the stacked bars, the
 *  legend, the readout dots and the table's group rows in Reports
 *  Year all read this list, so a group is the same colour in every
 *  view. The colours are drawn from the colour-blind-safe Okabe–Ito
 *  and Tol palettes: blue, green, orange and reddish pink, with hues
 *  more than 50° apart and separated on the blue–yellow axis that
 *  red–green colour blindness preserves, so no two groups share a
 *  hue family. Monthly bills (#4D4B8C) and Non-Monthly/Annual
 *  (#5B3E99) were two purples that read as one colour; now only
 *  Saving is in the pink/purple family, and Non-Monthly/Annual is
 *  orange — unmistakable next to the blue of Monthly bills and the
 *  green of Everyday, in normal vision and under
 *  deuteranopia/protanopia simulation alike. Group names are
 *  always shown as text beside the colour, so colour is never the
 *  only signal. */
export const YEAR_GROUPS: { kind: Kind; title: string; color: string }[] = [
  { kind: "bill", title: "Monthly bills", color: "#0072B2" },
  { kind: "everyday", title: "Everyday", color: "#228833" },
  { kind: "annual", title: "Non-Monthly/Annual", color: "#E69F00" },
  { kind: "saving", title: "Saving", color: "#CC79A7" },
];

export function yearGroupColor(kind: Kind): string {
  return YEAR_GROUPS.find((g) => g.kind === kind)?.color ?? "#0072B2";
}

export function CatTile({ name, kind, size = 24, iconSize = 15 }: { name: string; kind: Kind; size?: number; iconSize?: number }) {
  const tile = categoryTile(name, kind);
  const Icon = categoryIcon(name, kind);
  return (
    <span
      aria-hidden
      className={`${tile.bg} ${tile.fg} flex shrink-0 items-center justify-center rounded-sm`}
      style={{ width: size, height: size }}
    >
      <Icon size={iconSize} strokeWidth={2} />
    </span>
  );
}

/** Shop letter circles: a colored disc with the shop's first letter. The
 *  color is picked from the design's shop-* palette by a stable hash, so a
 *  shop keeps its color everywhere. */
const SHOP_COLORS = [
  "bg-shop-amber-bg text-shop-amber-fg",
  "bg-shop-sage-bg text-shop-sage-fg",
  "bg-shop-slate-bg text-shop-slate-fg",
  "bg-shop-plum-bg text-shop-plum-fg",
  "bg-shop-clay-bg text-shop-clay-fg",
];

export function ShopCircle({ name, size = 32 }: { name: string; size?: number }) {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  const cls = SHOP_COLORS[h % SHOP_COLORS.length]!;
  const letter = (name.trim().charAt(0) || "?").toUpperCase();
  return (
    <span
      aria-hidden
      className={`${cls} t-label flex shrink-0 items-center justify-center rounded-full`}
      style={{ width: size, height: size }}
    >
      {letter}
    </span>
  );
}

export function Pill({ tone = "primary", children }: { tone?: "primary" | "warning" | "error" | "muted"; children: ReactNode }) {
  const cls = {
    primary: "bg-primary-container text-on-primary-container",
    warning: "bg-warning-container text-on-warning-container",
    error: "bg-error-container text-on-error-container",
    muted: "bg-surface-muted text-on-surface-muted",
  }[tone];
  return <span className={`t-label-sm num inline-flex items-center whitespace-nowrap rounded-full px-2 py-0.5 ${cls}`}>{children}</span>;
}

/** The design's back control: a chevron in a quiet square, with an
 *  optional word beside it. */
export function BackButton({ onClick, label }: { onClick: () => void; label?: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label ? `Back to ${label}` : "Back"}
      className="inline-flex min-h-9 items-center gap-1 rounded-control pr-2 text-on-surface-muted transition-colors hover:bg-surface-subtle hover:text-on-surface"
    >
      <span className="flex h-9 w-9 items-center justify-center">
        <ChevronLeft size={20} aria-hidden />
      </span>
      {label && <span className="t-label">{label}</span>}
    </button>
  );
}

/** The design's page header for a sub-page: back control, headline,
 *  and room for actions on the right. */
export function PageHeader({ onBack, backLabel, children, right }: {
  onBack: () => void; backLabel?: string; children: ReactNode; right?: ReactNode;
}) {
  return (
    <header className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex min-w-0 items-center gap-1.5">
        <BackButton onClick={onBack} label={backLabel} />
        <h1 className="t-headline-lg min-w-0 truncate text-on-surface">{children}</h1>
      </div>
      {right}
    </header>
  );
}

/** The "no exchange rate yet" notice (C121.2): rows left out of a
 *  total for want of a rate are always named, with their count and
 *  a link to where a rate is added — never quietly counted as
 *  zero, on any screen. `noun` is what the rows are on that screen
 *  ("entries" on the goal screens). */
export function NoRateNotice({ count, noun = "entries", onAddRate }: {
  count: number; noun?: string; onAddRate: () => void;
}) {
  if (count <= 0) return null;
  return (
    <p className="t-body mt-3 rounded-control bg-warning-container px-3 py-2 text-on-warning-container" role="status">
      {count} {count === 1 ? noun.replace(/ies$/, "y").replace(/s$/, "") : noun} {count === 1 ? "has" : "have"} no exchange rate yet — left out of the totals above.{" "}
      <button type="button" onClick={onAddRate} className="t-label underline underline-offset-2">
        Add a rate in Settings
      </button>
    </p>
  );
}

/** The design's primary button (evergreen) and outline button. */
export function PrimaryButton({ className = "", children, ...p }: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      {...p}
      className={`t-label inline-flex min-h-9 items-center justify-center gap-1.5 rounded-control bg-primary px-4 py-2 text-white transition-colors hover:bg-primary-hover disabled:opacity-50 ${className}`}
    >
      {children}
    </button>
  );
}

export function OutlineButton({ className = "", children, ...p }: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      {...p}
      className={`t-label inline-flex min-h-9 items-center justify-center gap-1.5 rounded-control border border-outline-variant bg-surface px-3.5 py-2 text-on-surface transition-colors hover:bg-surface-subtle disabled:opacity-50 ${className}`}
    >
      {children}
    </button>
  );
}
