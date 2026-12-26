import { createContext, useContext, useEffect, useRef, useState, type ReactNode, type TouchEvent as ReactTouchEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Banknote, BarChart3, CalendarDays, ClipboardCheck, Flag, Home as HomeIcon, Landmark, Leaf, MoreHorizontal,
  PanelLeftClose, PanelLeftOpen, ReceiptText, Settings as SettingsIcon, Wallet,
} from "lucide-react";
import { pageUsesFullWidth, sidebarStartFolded } from "./layout";
import { api } from "./api";
import { getAmountsHidden, setAmountsHidden } from "./money";
import { readDemoHousehold, writeDemoHousehold, type DemoHousehold } from "./demo-household";
import { Sheet } from "./ui";
import { useData, useMonth } from "./data";
import { DEMO_ASOF_PRESET } from "./demo-date";
import {
  EDGE_PX, TAB_ORDER, hasUnsavedChanges, isBlockedSwipeTarget, isClearSideways,
  isMainTabPage, isSubPage, tabIndexForRoute, targetTabIndex,
} from "./swipe";

export type Tab = "home" | "budget" | "transactions" | "accounts";
export type Route =
  | { page: Tab }
  | { page: "review" } | { page: "bills" } | { page: "reports"; tab?: "spending" | "cashflow" | "trends" | "year" | "networth" } | { page: "close-month" } | { page: "annual" }
  | { page: "income"; setup?: boolean }
  | { page: "planner"; tab: "budget" | "income"; year: number }
  | { page: "country-setup" }
  | { page: "goals" } | { page: "owed" }
  | { page: "sheet" } | { page: "checkin" } | { page: "builder" } | { page: "how-goals-work" }
  | { page: "category"; id: string; month?: string }
  | { page: "merchant"; name: string; month?: string }
  | { page: "transaction"; id: string }
  | { page: "goal"; id: string }
  | { page: "account"; id: string }
  | { page: "import" }
  | { page: "settings"; section?: "categories" | "rules" | "household" | "connections" | "backup" | "activity" };

/** Which sidebar/bottom-bar section a route belongs to, for highlighting. */
export type Section = Tab | "goals" | "bills" | "reports" | "settings" | null;
const SECTION: Partial<Record<Route["page"], Section>> = {
  home: "home",
  budget: "budget", category: "budget", builder: "budget", "close-month": "budget", annual: "budget", income: "budget", planner: "budget",
  transactions: "transactions", transaction: "transactions", merchant: "transactions", review: "transactions", import: "transactions",
  accounts: "accounts", account: "accounts",
  goals: "goals", goal: "goals", "how-goals-work": "goals",
  bills: "bills",
  reports: "reports",
  settings: "settings", sheet: "settings", "country-setup": "settings",
  // checkin and owed belong to the sidebar's More group (C72); they
  // highlight there, not under Settings.
};
export const sectionOf = (r: Route): Section => SECTION[r.page] ?? null;
/** Kept for older imports: the primary tab a route sits under. */
export const tabOf = (r: Route): Tab => {
  const s = sectionOf(r);
  return s === "home" || s === "budget" || s === "transactions" || s === "accounts" ? s : "home";
};

interface Nav { route: Route; go: (r: Route) => void; back: () => void }
const NavContext = createContext<Nav | null>(null);
export const useNav = () => {
  const nav = useContext(NavContext);
  if (!nav) throw new Error("useNav needs NavProvider");
  return nav;
};

/** Uses browser history so the phone's back gesture works. The URL is left
 *  alone because Muse passes its own settings in the hash. The app opens
 *  on Home. */
/** C125: each main tab keeps its own scroll place. The map lives for
 *  the visit; the month is shared state in data.tsx (never reset by
 *  navigation) and Transactions keeps its filters in its module, so
 *  swiping or tapping between tabs returns to each tab as it was. */
const tabScroll = new Map<string, number>();
export function savedScrollFor(page: string): number {
  return tabScroll.get(page) ?? 0;
}

export function NavProvider({ children }: { children: ReactNode }) {
  const [route, setRoute] = useState<Route>(() => (history.state?.route as Route) ?? { page: "home" });
  const routeRef = useRef(route);
  routeRef.current = route;
  useEffect(() => {
    try { history.scrollRestoration = "manual"; } catch { /* older hosts */ }
    if (!history.state?.route) history.replaceState({ route, depth: 0 }, "");
    const onPop = (e: PopStateEvent) => {
      tabScroll.set(routeRef.current.page, window.scrollY);
      const next = (e.state?.route as Route) ?? { page: "home" };
      setRoute(next);
      requestAnimationFrame(() => {
        scrollTo(0, isMainTabPage(next.page) ? savedScrollFor(next.page) : 0);
      });
    };
    addEventListener("popstate", onPop);
    return () => removeEventListener("popstate", onPop);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const go = (next: Route) => {
    tabScroll.set(routeRef.current.page, window.scrollY);
    history.pushState({ route: next, depth: (history.state?.depth ?? 0) + 1 }, "");
    setRoute(next);
    requestAnimationFrame(() => {
      scrollTo(0, isMainTabPage(next.page) ? savedScrollFor(next.page) : 0);
    });
  };
  const back = () => ((history.state?.depth ?? 0) > 0 ? history.back() : go({ page: tabOf(route) }));
  return <NavContext value={{ route, go, back }}>{children}</NavContext>;
}

// ---- Look (Light / Dark) ----------------------------------------------------
// The new design has exactly two looks that work in it: Light and Dark.
// (The old Blue/White/Gray/Purple choices belonged to the retired
// themes; a stored one now reads as Light.) The choice is remembered
// on this device; Dark restyles the same design tokens.
export const LOOKS = [
  { id: "light", name: "Light" },
  { id: "dark", name: "Dark" },
] as const;
export type Look = (typeof LOOKS)[number]["id"];
const LOOK_KEY = "budget-look";
export function savedLook(): Look {
  try {
    return localStorage.getItem(LOOK_KEY) === "dark" ? "dark" : "light";
  } catch {
    return "light";
  }
}
export function applyLook(look: Look) {
  document.documentElement.dataset.look = look;
  try {
    localStorage.setItem(LOOK_KEY, look);
  } catch { /* the choice still applies for this visit */ }
}

// ---- Sidebar fold (C136) ------------------------------------------------------
// The desktop sidebar folds to icons only (about 56px). The choice is
// a display choice for this device only, so it lives in local storage
// like the look above — never in the sheet. A page may ask to START
// folded by passing `startFolded` to Shell; the Planner page does not
// exist yet, and when it is built it should pass startFolded so it
// opens folded. A stored choice always wins over a page's request
// (sidebarStartFolded in layout.ts).
const SIDEBAR_KEY = "budget-sidebar-folded";
export function storedSidebarFolded(): boolean | null {
  try {
    const v = localStorage.getItem(SIDEBAR_KEY);
    return v === null ? null : v === "Yes";
  } catch {
    return null;
  }
}
export function saveSidebarFolded(folded: boolean) {
  try {
    localStorage.setItem(SIDEBAR_KEY, folded ? "Yes" : "No");
  } catch { /* the choice still applies for this visit */ }
}

// ---- Hide amounts -----------------------------------------------------------
const HideContext = createContext<{ hidden: boolean; setHidden: (v: boolean) => void }>({ hidden: false, setHidden: () => {} });
export const useHideAmounts = () => useContext(HideContext);

const SIDEBAR_MAIN: { label: string; section: Section; route: Route; icon: typeof HomeIcon }[] = [
  { label: "Home", section: "home", route: { page: "home" }, icon: HomeIcon },
  { label: "Budget", section: "budget", route: { page: "budget" }, icon: Wallet },
  { label: "Transactions", section: "transactions", route: { page: "transactions" }, icon: ReceiptText },
  { label: "Accounts", section: "accounts", route: { page: "accounts" }, icon: Landmark },
  { label: "Goals", section: "goals", route: { page: "goals" }, icon: Flag },
  { label: "Recurring", section: "bills", route: { page: "bills" }, icon: CalendarDays },
  { label: "Reports", section: "reports", route: { page: "reports" }, icon: BarChart3 },
];

/** The sidebar's More group (C72): pages the phone reaches from its
 *  More menu. On desktop they used to be unreachable — the sidebar had
 *  no route to them at all. */
const SIDEBAR_MORE: { label: string; page: Route["page"]; route: Route; icon: typeof HomeIcon }[] = [
  { label: "Income", page: "income", route: { page: "income" }, icon: Banknote },
  { label: "Weekly check-in", page: "checkin", route: { page: "checkin" }, icon: ClipboardCheck },
  { label: "Owed to you", page: "owed", route: { page: "owed" }, icon: Banknote },
];

const BOTTOM_TABS: { label: string; section: Section; route: Route; icon: typeof HomeIcon }[] = [
  { label: "Home", section: "home", route: { page: "home" }, icon: HomeIcon },
  { label: "Budget", section: "budget", route: { page: "budget" }, icon: Wallet },
  { label: "Transactions", section: "transactions", route: { page: "transactions" }, icon: ReceiptText },
  { label: "Accounts", section: "accounts", route: { page: "accounts" }, icon: Landmark },
];

/** Everything reachable from More (phone) — the design's drawer list plus
 *  the pages that are not in the design file, with all their functions. */
const MORE_LINKS: { label: string; hint: string; route: Route }[] = [
  { label: "Income", hint: "Paydays, extra paychecks and what comes out of each paycheck", route: { page: "income" } },
  { label: "Goals", hint: "What you're saving for, and what's set aside", route: { page: "goals" } },
  { label: "Recurring", hint: "What's coming up, and whether Checking covers it", route: { page: "bills" } },
  { label: "Reports", hint: "Spending, income and net worth over time", route: { page: "reports" } },
  { label: "Review", hint: "Purchases that still need sorting", route: { page: "review" } },
  { label: "Weekly check-in", hint: "Four steps, shared with your partner", route: { page: "checkin" } },
  { label: "Budget year", hint: "The whole year, tap any amount to change it", route: { page: "builder" } },
  { label: "Non-Monthly/Annual", hint: "Costs planned by the month or the year, in one group", route: { page: "annual" } },
  { label: "Google Sheet", hint: "What's saved, what's waiting, past batches", route: { page: "sheet" } },
  { label: "Owed to you", hint: "Who will pay you back, and refunds coming", route: { page: "owed" } },
  { label: "Close a month", hint: "Four checks to finish a month", route: { page: "close-month" } },
  { label: "Bring in a statement", hint: "Add purchases from a bank statement", route: { page: "import" } },
  { label: "Settings", hint: "Categories, rules, how it looks, your data", route: { page: "settings" } },
];

/** The demo's as-of control (C120, demo only): look at the made-up
 *  household as of another date, so date-based screens — Home's
 *  "Extra paycheck coming" above all — can be checked on screen. The
 *  demo's own today is Dec 23, 2026; Mar 20, 2027 (the preset) sits
 *  ten days before Alex's extra paycheck on Mar 30. View-only: it
 *  changes no data, and a real budget never shows it. */
function DemoAsOfBar() {
  const data = useData();
  const { demoAsOf, setDemoAsOf } = useMonth();
  // The as-of control belongs to the US household (its preset points
  // at Alex's extra paycheck); the India household has no use for it.
  if (readDemoHousehold() !== "us") return null;
  const fmt = (iso: string) =>
    new Date(`${iso}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  return (
    <div className="mb-3 flex flex-wrap items-center gap-2 rounded-control border border-outline-variant bg-surface-subtle px-3 py-2">
      <span className="t-label text-on-surface">
        {demoAsOf ? <>Viewing the demo as of {fmt(demoAsOf)}</> : <>Demo date: {fmt(data.today)}</>}
      </span>
      <label className="t-body-sm flex items-center gap-1.5 text-on-surface-muted">
        Look as of
        <input
          type="date"
          aria-label="Look at the demo as of this date"
          value={demoAsOf ?? ""}
          onChange={(e) => setDemoAsOf(e.target.value || null)}
          className="t-body-sm min-h-8 rounded-control border border-outline bg-surface px-2 text-on-surface"
        />
      </label>
      <button
        type="button"
        onClick={() => setDemoAsOf(DEMO_ASOF_PRESET)}
        className="t-label-sm min-h-8 rounded-full border border-outline-variant bg-surface px-3 text-primary"
      >
        Mar 20, 2027
      </button>
      {demoAsOf && (
        <button
          type="button"
          onClick={() => setDemoAsOf(null)}
          className="t-label-sm min-h-8 rounded-full border border-outline-variant bg-surface px-3 text-on-surface-muted"
        >
          Back to {fmt(data.today)}
        </button>
      )}
    </div>
  );
}

/** The demo household switch (C108, demo only): the made-up US
 *  household (Alex and Sam, plus its one rupee account) or the
 *  made-up India household (Ravi — main currency INR, one monthly
 *  paycheck, US dollars as the second currency, at a fixed demo rate
 *  of 90). Switching only changes which made-up dataset the demo
 *  serves; nothing is saved anywhere, and a real budget never shows
 *  this. */
function DemoHouseholdBar() {
  const qc = useQueryClient();
  const [household, setHousehold] = useState<DemoHousehold>(() => readDemoHousehold());
  const pick = (h: DemoHousehold) => {
    if (h === household) return;
    writeDemoHousehold(h);
    setHousehold(h);
    void qc.invalidateQueries({ queryKey: ["data"] });
    void qc.invalidateQueries({ queryKey: ["daily-message"] });
  };
  return (
    <div className="mb-3 flex flex-wrap items-center gap-2 rounded-control border border-outline-variant bg-surface-subtle px-3 py-2">
      <span className="t-label text-on-surface">Example household</span>
      <div className="inline-flex items-center rounded-control border border-outline-variant bg-surface p-0.5" role="group" aria-label="Example household">
        {([["us", "Example: living in the US"], ["india", "Example: living in India"]] as [DemoHousehold, string][]).map(([h, label]) => (
          <button
            key={h}
            type="button"
            aria-pressed={household === h}
            onClick={() => pick(h)}
            className={`t-label-sm min-h-8 rounded-sm px-3 ${household === h ? "bg-primary-container text-on-primary-container" : "text-on-surface-muted"}`}
          >
            {label}
          </button>
        ))}
      </div>
      <span className="t-body-sm text-on-surface-muted">
        {household === "india" ? "Ravi's household — rupees, one monthly paycheck, dollars as the second currency." : "Alex and Sam's household — dollars, plus one rupee account."}
      </span>
    </div>
  );
}

export function Shell({ children, reviewCount, startFolded }: { children: ReactNode; reviewCount: number; startFolded?: boolean }) {
  const { route, go, back } = useNav();
  // ---- C125 swipe navigation + C128 swipe feel (phone, touch only) --
  // C128 choice: INSTANT change on finger lift — no slide at all.
  // Why: a true one-strip slide needs the current and next pages side
  // by side, each at its own saved scroll place, moving 1:1. This
  // shell scrolls the window (one shared scrollY) and renders only
  // the current route, so the neighbour cannot be pre-drawn at its
  // own scroll offset without a jump, a reload, or a second heavy
  // render of charts/lists inside the Muse webview — the C125
  // drag-the-single-page version is exactly what looked strange
  // (page sliding over empty background, then snapping). Per the
  // brief's point 6, quiet beats strange: nothing moves while the
  // finger drags — no transform, no marker slide, no bounce — and
  // the page changes at once when the finger lifts, exactly like a
  // tab tap. All C125 rules are unchanged: thresholds (60px, 2:1),
  // 24px edge exclusion, blocked targets (charts/tables/sheets/
  // inputs/Review card), no wrap at the ends, sub-page swipe-right
  // goes back, and the unsaved-changes guard still asks first.
  // Reduced motion needs no special case: there is no motion.
  const [leavePrompt, setLeavePrompt] = useState<{ run: () => void } | null>(null);
  const touchRef = useRef<{ x: number; y: number; blocked: boolean; dx: number; dy: number } | null>(null);

  const runOrAsk = (run: () => void) => {
    if (hasUnsavedChanges()) setLeavePrompt({ run });
    else run();
  };

  const onSwipeStart = (e: ReactTouchEvent) => {
    if (e.touches.length !== 1) { touchRef.current = null; return; }
    const t = e.touches[0];
    if (!t) { touchRef.current = null; return; }
    // Phone only: the desktop sidebar layout (900px+) never swipes.
    if (typeof window !== "undefined" && window.innerWidth >= 900) { touchRef.current = { x: t.clientX, y: t.clientY, blocked: true, dx: 0, dy: 0 }; return; }
    // Leave the first 24px at each edge to the phone's own gestures.
    const atEdge = t.clientX < EDGE_PX || t.clientX > window.innerWidth - EDGE_PX;
    const blocked = atEdge || isBlockedSwipeTarget(e.target);
    touchRef.current = { x: t.clientX, y: t.clientY, blocked, dx: 0, dy: 0 };
  };
  const onSwipeMove = (e: ReactTouchEvent) => {
    const s = touchRef.current;
    if (!s || s.blocked) return;
    const t = e.touches[0];
    if (!t) return;
    s.dx = t.clientX - s.x;
    s.dy = t.clientY - s.y;
    // A mostly-vertical move is a scroll, not a swipe: cancel the
    // gesture so lifting the finger after a scroll changes nothing.
    // Nothing is drawn or moved here (C128: no drag-follow at all).
    if (Math.abs(s.dy) > 12 && Math.abs(s.dy) >= Math.abs(s.dx)) {
      s.blocked = true;
      return;
    }
  };
  const onSwipeEnd = (e: ReactTouchEvent) => {
    const s = touchRef.current;
    touchRef.current = null;
    if (!s || s.blocked) return;
    const t = e.changedTouches[0];
    if (!t) return;
    const dx = t.clientX - s.x;
    const dy = t.clientY - s.y;
    if (!isClearSideways(dx, dy)) return;
    const idx = tabIndexForRoute(route);
    if (idx >= 0) {
      const target = targetTabIndex(idx, dx);
      if (target === null) return; // end of the tabs: nothing happens
      const tab = TAB_ORDER[target];
      if (!tab) return;
      runOrAsk(() => go({ page: tab }));
      return;
    }
    // A page opened from a tab: swiping right goes back one page,
    // instantly on lift, the same single movement as a tab swipe.
    if (isSubPage(route) && dx > 0) runOrAsk(() => back());
  };
  // Demo mode (test copy only): the server says so in the bootstrap, and
  // the shell carries a plain note on every screen while it is on.
  const bootQ = useQuery({ queryKey: ["bootstrap"], queryFn: () => api.getBootstrap({}) });
  const demo = bootQ.data?.demo === true;
  const active = sectionOf(route);
  const [menuOpen, setMenuOpen] = useState(false);
  const [hidden, setHiddenState] = useState<boolean>(() => {
    try {
      return localStorage.getItem("budget-hide-amounts") === "Yes";
    } catch {
      return getAmountsHidden();
    }
  });
  const setHidden = (v: boolean) => {
    setHiddenState(v);
    setAmountsHidden(v);
    try {
      localStorage.setItem("budget-hide-amounts", v ? "Yes" : "No");
    } catch { /* applies for this visit */ }
  };
  useEffect(() => { setAmountsHidden(hidden); }, [hidden]);

  // C136: the sidebar fold — starts from the stored device choice,
  // or from this page's request when nothing is stored yet.
  const [sidebarFolded, setSidebarFolded] = useState<boolean>(() =>
    sidebarStartFolded(storedSidebarFolded(), startFolded ?? false));
  // A page that asks to START folded (the Planner, C134/C136) folds
  // the sidebar when it opens — unless the person has stored their
  // own choice, which always wins.
  useEffect(() => {
    if (startFolded && storedSidebarFolded() === null) setSidebarFolded(true);
  }, [startFolded]);
  const toggleSidebar = () => {
    const next = !sidebarFolded;
    setSidebarFolded(next);
    saveSidebarFolded(next);
  };
  // Ctrl/Cmd+B folds or opens the sidebar — only where that shortcut
  // is free: not when another handler has already claimed the event,
  // and not inside rich text (contentEditable), where Ctrl/Cmd+B is
  // Bold. Plain inputs and textareas do not use Ctrl/Cmd+B, so the
  // shortcut still works while a normal field has focus. The sidebar
  // itself only exists at 900px and wider, so the shortcut does
  // nothing on a phone-width window.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
      if (e.key.toLowerCase() !== "b") return;
      if (typeof window !== "undefined" && window.innerWidth < 900) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || t.closest("[contenteditable]"))) return;
      e.preventDefault();
      toggleSidebar();
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
    // toggleSidebar reads the current fold state; rebind each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sidebarFolded]);

  const badge = reviewCount > 0 && (
    <span className="t-label-sm num ml-auto inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-surface-muted px-1.5 text-on-surface-muted" aria-label={`${reviewCount} to review`}>
      {reviewCount > 99 ? "99+" : reviewCount}
    </span>
  );
  // C136: folded, the review count becomes a small dot on the icon —
  // the number itself stays in the aria-label.
  const foldedBadge = reviewCount > 0 && (
    <span className="t-label-sm num absolute -top-0.5 -right-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-error px-1 text-white" aria-label={`${reviewCount} to review`}>
      {reviewCount > 99 ? "99+" : reviewCount}
    </span>
  );

  const activeTabIdx = (() => {
    const s = sectionOf(route);
    const i = (TAB_ORDER as string[]).indexOf(s ?? "");
    return i >= 0 ? i : tabIndexForRoute(route);
  })();

  return (
    <HideContext value={{ hidden, setHidden }}>
      <div
        className={`min-h-dvh ${sidebarFolded ? "min-[900px]:pl-14" : "min-[900px]:pl-52"}`}
        data-swipe-nav="true"
        onTouchStart={onSwipeStart}
        onTouchMove={onSwipeMove}
        onTouchEnd={onSwipeEnd}
        onTouchCancel={() => { touchRef.current = null; }}
      >
        {/* Phone (below 900px): the navigation sits at the TOP. It used
            to be a bottom bar, but inside the Muse page the host's own
            bottom bar covers the app's last ~52px and the app cannot
            detect that overlap — with the bar at the bottom there was
            no way to change screens in a narrow window. At the top it
            is always reachable. */}
        <nav aria-label="Main" className="sticky top-0 z-20 border-b border-outline-variant bg-surface pt-safe min-[900px]:hidden">
          <ul className="relative mx-auto grid max-w-md grid-cols-5 px-1">
            {/* C128: the tab bar never moves and the marker never
                slides — it sits under the active tab and jumps with
                the page change (tab tap or swipe lift), no transition. */}
            {activeTabIdx >= 0 && (
              <span
                aria-hidden
                data-swipe-marker="true"
                className="pointer-events-none absolute bottom-0 left-0 h-[3px] w-1/5 rounded-full bg-primary"
                style={{
                  transform: `translateX(${activeTabIdx * 100}%)`,
                  transition: "none",
                }}
              />
            )}
            {BOTTOM_TABS.map((item) => {
              const Icon = item.icon;
              const isActive = active === item.section;
              return (
                <li key={item.label} className="min-w-0">
                  <button
                    type="button"
                    aria-current={isActive ? "page" : undefined}
                    onClick={() => go(item.route)}
                    className={`relative flex min-h-14 w-full flex-col items-center justify-center gap-0.5 py-1.5 ${isActive ? "text-primary" : "text-on-surface-muted"}`}
                  >
                    <Icon size={21} aria-hidden />
                    <span className="t-label-sm">{item.label}</span>
                    {item.section === "transactions" && reviewCount > 0 && (
                      <span className="t-label-sm num absolute top-1 left-1/2 ml-2 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-error px-1 text-white" aria-label={`${reviewCount} to review`}>
                        {reviewCount > 99 ? "99+" : reviewCount}
                      </span>
                    )}
                  </button>
                </li>
              );
            })}
            <li className="min-w-0">
              <button
                type="button"
                aria-label="More"
                aria-expanded={menuOpen}
                onClick={() => setMenuOpen(true)}
                className="flex min-h-14 w-full flex-col items-center justify-center gap-0.5 py-1.5 text-on-surface-muted"
              >
                <MoreHorizontal size={21} aria-hidden />
                <span className="t-label-sm">More</span>
              </button>
            </li>
          </ul>
        </nav>

        {/* C124: extra room at the end of every page on a phone — the
            host's bottom bar inside the Muse page covers the app's
            last ~52px, so the page's last control must be able to
            scroll clear of it. */}
        <main
          data-swipe-page="true"
          className={`mx-auto w-full ${pageUsesFullWidth(route.page) ? "max-w-none" : "max-w-[1200px]"} px-4 pt-4 pb-28 min-[900px]:px-6 min-[900px]:pt-6 min-[900px]:pb-10`}
        >
          {demo && <p className="t-label mb-3 text-on-surface-muted">Made-up numbers — demo</p>}
          {demo && <DemoHouseholdBar />}
          {demo && <DemoAsOfBar />}
          {children}
        </main>

        {/* Desktop (900px and wider): the design's left sidebar.
            C136: it folds to icons only (w-14, about 56px) from the
            button at its top; folded, each page's name shows on hover
            (the button's title) and to assistive tech (aria-label). */}
        <aside className={`fixed inset-y-0 left-0 z-20 hidden flex-col justify-between border-r border-outline-variant bg-surface py-5 min-[900px]:flex ${sidebarFolded ? "w-14 px-1.5" : "w-52 px-3"}`}>
          <div className="flex flex-col gap-6">
            <div className={`flex py-1 ${sidebarFolded ? "flex-col items-center gap-2" : "items-center gap-2.5 px-2.5"}`}>
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-control bg-primary text-white">
                <Leaf size={18} aria-hidden />
              </span>
              {!sidebarFolded && <span className="t-title text-on-surface">Budget</span>}
              <button
                type="button"
                onClick={toggleSidebar}
                aria-expanded={!sidebarFolded}
                aria-label={sidebarFolded ? "Open the sidebar" : "Fold the sidebar"}
                title={sidebarFolded ? "Open the sidebar (Ctrl/Cmd+B)" : "Fold the sidebar (Ctrl/Cmd+B)"}
                className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-control text-on-surface-muted transition-colors hover:bg-surface-subtle hover:text-on-surface ${sidebarFolded ? "" : "ml-auto"}`}
              >
                {sidebarFolded ? <PanelLeftOpen size={18} aria-hidden /> : <PanelLeftClose size={18} aria-hidden />}
              </button>
            </div>
            <nav aria-label="Primary" className="flex flex-col gap-1">
              {SIDEBAR_MAIN.map((item) => {
                const Icon = item.icon;
                const isActive = active === item.section;
                return (
                  <button
                    key={item.label}
                    type="button"
                    aria-current={isActive ? "page" : undefined}
                    aria-label={sidebarFolded ? item.label : undefined}
                    title={sidebarFolded ? item.label : undefined}
                    onClick={() => go(item.route)}
                    className={`relative flex min-h-9 items-center gap-2.5 rounded-control py-2 transition-colors ${sidebarFolded ? "justify-center px-0" : "px-2.5 text-left"} ${
                      isActive ? "t-label bg-primary-container text-primary" : "t-body text-on-surface-muted hover:bg-surface-subtle hover:text-on-surface"
                    }`}
                  >
                    {/* One icon style for every item, selected or not:
                        outline only. Filling the selected icon turned
                        some glyphs (Transactions) into a solid block. */}
                    <Icon size={19} aria-hidden />
                    {!sidebarFolded && item.label}
                    {!sidebarFolded && item.section === "transactions" && badge}
                    {sidebarFolded && item.section === "transactions" && foldedBadge}
                  </button>
                );
              })}
            </nav>
            <nav aria-label="More" className="flex flex-col gap-1">
              {sidebarFolded
                ? <p className="sr-only">More</p>
                : <p className="t-label-sm px-2.5 pb-0.5 text-on-surface-subtle">More</p>}
              {SIDEBAR_MORE.map((item) => {
                const Icon = item.icon;
                const isActive = route.page === item.page;
                return (
                  <button
                    key={item.label}
                    type="button"
                    aria-current={isActive ? "page" : undefined}
                    aria-label={sidebarFolded ? item.label : undefined}
                    title={sidebarFolded ? item.label : undefined}
                    onClick={() => go(item.route)}
                    className={`flex min-h-9 items-center gap-2.5 rounded-control py-2 transition-colors ${sidebarFolded ? "justify-center px-0" : "px-2.5 text-left"} ${
                      isActive ? "t-label bg-primary-container text-primary" : "t-body text-on-surface-muted hover:bg-surface-subtle hover:text-on-surface"
                    }`}
                  >
                    <Icon size={19} aria-hidden />
                    {!sidebarFolded && item.label}
                  </button>
                );
              })}
            </nav>
          </div>
          <div className="flex flex-col gap-2 border-t border-outline-variant pt-3">
            <button
              type="button"
              aria-current={active === "settings" ? "page" : undefined}
              aria-label={sidebarFolded ? "Settings" : undefined}
              title={sidebarFolded ? "Settings" : undefined}
              onClick={() => go({ page: "settings" })}
              className={`flex min-h-9 items-center gap-2.5 rounded-control py-2 transition-colors ${sidebarFolded ? "justify-center px-0" : "px-2.5 text-left"} ${
                active === "settings" ? "t-label bg-primary-container text-primary" : "t-body text-on-surface-muted hover:bg-surface-subtle hover:text-on-surface"
              }`}
            >
              <SettingsIcon size={19} aria-hidden />
              {!sidebarFolded && "Settings"}
            </button>
            <div
              className={`flex items-center gap-2.5 rounded-control bg-surface-subtle py-2 ${sidebarFolded ? "justify-center px-0" : "px-2.5"}`}
              title={sidebarFolded ? "Household — Your budget" : undefined}
            >
              <span aria-hidden className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary-container text-on-primary-container">
                <Leaf size={13} />
              </span>
              {!sidebarFolded && (
                <div className="min-w-0">
                  <p className="t-label leading-tight text-on-surface">Household</p>
                  <p className="t-label-sm leading-tight text-on-surface-subtle">Your budget</p>
                </div>
              )}
            </div>
            <label className={`flex min-h-9 items-center gap-3 ${sidebarFolded ? "justify-center px-0" : "justify-between px-2.5"}`} title={sidebarFolded ? "Hide amounts" : undefined}>
              {!sidebarFolded && <span className="t-body text-on-surface-muted">Hide amounts</span>}
              <input type="checkbox" aria-label="Hide amounts" checked={hidden} onChange={(e) => setHidden(e.target.checked)} className="size-5" />
            </label>
          </div>
        </aside>

        <Sheet title="More" open={menuOpen} onClose={() => setMenuOpen(false)}>
          {demo && <p className="t-label mb-2 text-on-surface-muted">Made-up numbers — demo</p>}
          {MORE_LINKS.map((item) => (
            <button
              key={item.label}
              type="button"
              onClick={() => { setMenuOpen(false); go(item.route); }}
              className="flex min-h-14 w-full items-center justify-between gap-3 border-b border-outline-variant text-left"
            >
              <span>
                <span className="t-body-strong block">{item.label}</span>
                <span className="t-body-sm block text-on-surface-muted">{item.hint}</span>
              </span>
              <span aria-hidden className="text-xl text-on-surface-muted">›</span>
            </button>
          ))}
          <label className="flex min-h-14 items-center justify-between gap-3">
            <span>
              <span className="t-body-strong block">Hide amounts</span>
              <span className="t-body-sm block text-on-surface-muted">Show dots instead of numbers, everywhere in the app</span>
            </span>
            <input type="checkbox" aria-label="Hide amounts" checked={hidden} onChange={(e) => setHidden(e.target.checked)} className="size-6 shrink-0" />
          </label>
          {/* Room at the end of the menu (C53): the sheet's own safe-area
              padding reads 0 where the host draws its bar over the page,
              so without this the last item can sit underneath it. */}
          <div aria-hidden className="h-16" />
        </Sheet>

        {/* C125: a swipe never loses typed text — with unsaved
            changes it asks first, and nothing is saved or deleted
            by the swipe itself either way. */}
        <Sheet title="Leave without saving?" open={leavePrompt !== null} onClose={() => setLeavePrompt(null)}>
          <p className="t-body text-on-surface-muted">
            You have changes that haven&apos;t been saved. Leaving this page will lose what you typed.
          </p>
          <div className="mt-5 flex flex-col gap-2.5">
            <button
              type="button"
              className="t-label inline-flex min-h-11 w-full items-center justify-center rounded-control bg-primary px-4 py-2 text-white"
              onClick={() => setLeavePrompt(null)}
            >
              Stay on this page
            </button>
            <button
              type="button"
              className="t-label inline-flex min-h-11 w-full items-center justify-center rounded-control border border-outline-variant bg-surface px-4 py-2 text-on-surface"
              onClick={() => { const p = leavePrompt; setLeavePrompt(null); p?.run(); }}
            >
              Leave without saving
            </button>
          </div>
        </Sheet>
      </div>
    </HideContext>
  );
}
