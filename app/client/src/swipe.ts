import { useEffect } from "react";
import type { Route, Tab } from "./nav";

/** C125 — Swipe left and right (phone, touch only).
 *  Pure logic + DOM guards, shared by the shell's touch handlers and
 *  the Review card, so one gesture never means two things and the
 *  thresholds are the same everywhere.
 *  C128 — Swipe feel: no slide at all. Nothing moves while the finger
 *  drags; the page changes instantly when the finger lifts (see the
 *  Shell comment in nav.tsx for why the one-strip slide was not
 *  used). prefersReducedMotion stays exported for compatibility;
 *  with no motion anywhere it needs no special case. */

export const TAB_ORDER: Tab[] = ["home", "budget", "transactions", "accounts"];
export const EDGE_PX = 24;
export const MIN_SWIPE_PX = 60;
export const SWIPE_RATIO = 2;

export function prefersReducedMotion(): boolean {
  try {
    return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

/** Only a clearly sideways move counts: at least 60px and at least
 *  twice as wide as it is high. */
export function isClearSideways(dx: number, dy: number): boolean {
  const ax = Math.abs(dx);
  const ay = Math.abs(dy);
  return ax >= MIN_SWIPE_PX && ax >= SWIPE_RATIO * ay;
}

export function isMainTabPage(page: Route["page"]): page is Tab {
  return (TAB_ORDER as string[]).includes(page);
}

/** The tab a route sits in for swipe purposes. Review sits in
 *  Transactions (its section), so swiping outside its card moves
 *  between tabs from there. Other sub-pages return -1. */
export function tabIndexForRoute(route: Route): number {
  if (isMainTabPage(route.page)) return TAB_ORDER.indexOf(route.page as Tab);
  if (route.page === "review") return TAB_ORDER.indexOf("transactions");
  return -1;
}

export function isSubPage(route: Route): boolean {
  return !isMainTabPage(route.page) && route.page !== "review";
}

/** Next tab for a swipe, or null at the ends (no wrap — a bounce). */
export function targetTabIndex(currentIndex: number, dx: number): number | null {
  if (currentIndex < 0) return null;
  const next = dx < 0 ? currentIndex + 1 : currentIndex - 1;
  return next >= 0 && next < TAB_ORDER.length ? next : null;
}

function isScrollableX(el: Element): boolean {
  let node: Element | null = el;
  while (node && node !== document.body) {
    const he = node as HTMLElement;
    if (he.scrollWidth > he.clientWidth + 1) {
      try {
        const cs = getComputedStyle(he);
        if (cs.overflowX === "auto" || cs.overflowX === "scroll") return true;
      } catch { /* keep walking */ }
      if (he.className && typeof he.className === "string" && he.className.includes("overflow-x-auto")) return true;
    }
    node = node.parentElement;
  }
  return false;
}

/** True when a touch starting on `target` must never become a page
 *  swipe: a chart, a table or sideways-scrolling row, a slider, a
 *  text box, an open sheet/dialog, the Review purchase card, a
 *  draggable rule row, or anything marked data-no-swipe. */
export function isBlockedSwipeTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (document.querySelector("dialog[open]")) return true;
  if (target.closest("dialog")) return true;
  if (target.closest("[data-no-swipe], [data-review-card], [data-swipe-block]")) return true;
  if (target.closest("input, textarea, select, [contenteditable='true'], [contenteditable='']")) return true;
  if (target.closest("[role='slider'], [role='scrollbar']")) return true;
  if (target.closest("table")) return true;
  // Charts are SVGs labelled as images; small lucide icons inside
  // buttons are not charts and must not block a swipe.
  if (target.closest("svg[role='img']")) return true;
  if (target.closest("[data-chart]")) return true;
  if (document.body?.dataset.rulesDragging === "true") return true;
  if (target.closest("[data-rules-dragging='true']")) return true;
  if (isScrollableX(target)) return true;
  return false;
}

// ---- Unsaved-changes guard -------------------------------------------------
// A swipe never saves, deletes or loses typed text. Screens register
// a checker while they hold an unsaved edit (Budget's inline amount
// editor does); the DOM heuristic below also catches a focused
// editable field whose value has been changed.

const dirtyCheckers = new Set<() => boolean>();
export function registerDirtyChecker(fn: () => boolean): () => void {
  dirtyCheckers.add(fn);
  return () => { dirtyCheckers.delete(fn); };
}
export function hasRegisteredDirty(): boolean {
  for (const fn of dirtyCheckers) {
    try { if (fn()) return true; } catch { /* a broken checker never blocks */ }
  }
  return false;
}

/** React hook: register `dirty` for as long as it is true. */
export function useSwipeDirty(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return;
    return registerDirtyChecker(() => true);
  }, [dirty]);
}

export function hasUnsavedChanges(): boolean {
  if (hasRegisteredDirty()) return true;
  if (document.querySelector("[data-unsaved='true']")) return true;
  const active = document.activeElement;
  if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) {
    const type = active instanceof HTMLInputElement ? active.type : "textarea";
    if (!["checkbox", "radio", "hidden", "search", "button", "submit"].includes(type)) {
      // Search / filter boxes keep their text across tabs (Transactions
      // saves its filters), so they are not unsaved work.
      const label = `${active.getAttribute("aria-label") ?? ""} ${active.getAttribute("placeholder") ?? ""}`.toLowerCase();
      const isSearch = label.includes("search");
      if (!isSearch && active.value !== active.defaultValue && active.value.trim() !== "") return true;
      // A focused editable field inside an inline editor is unsaved
      // work even before its value diverges from the default (the
      // Budget amount box opens pre-filled and selected).
      if (!isSearch && active.closest("[data-inline-editor]")) return true;
    }
  }
  if (document.querySelector("[data-inline-editor] input, [data-inline-editor] textarea")) {
    // An open inline editor anywhere on the page holds typed text.
    const el = document.querySelector("[data-inline-editor] input, [data-inline-editor] textarea") as HTMLInputElement | null;
    if (el && el.offsetParent !== null) return true;
  }
  return false;
}
