import { OutlineButton, PageHeader, PrimaryButton, ShopCircle } from "../design";
import { ChevronDown } from "lucide-react";
import { useMemo, useState } from "react";
import { useData, useAct, useMonth } from "../data";
import { useNav } from "../nav";
import { EmptyState, Sheet } from "../ui";
import { CategoryPicker } from "../pickers";
import { formatMoney, toCents } from "../money";
import { kindOf } from "../adapter";
import { acceptAllRequest, sureGuesses } from "../groupa";
import { api } from "../api";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "@space/server/actions";
const FIELDS = actionFields<typeof Actions>();
import { whenText } from "../say";
import { patchCategorize, patchReviewLeave, patchTxn } from "../optimistic";
import { brokenRules } from "../ruledata";
import { openRuleEditor } from "./Rules";

export interface ReviewView {
  itemId: string;
  txnId: string;
  merchant: string;
  date: string;
  amount: number;
  accountName: string;
  note: string;
  engine: boolean;
  issue: string;
  confidence: string;
  assignedTo: string;
  question: string;
  suggestedCategoryId: string | null;
  suggestedName: string | null;
  why: string | null;
  /** True when the best guess is only "a category this household uses
   *  a lot" — the reason says so, plainly (C85). */
  bestIsFallback: boolean;
  suggestions: { id: string; name: string }[];
}

export function reviewViews(data: ReturnType<typeof useData>): ReviewView[] {
  const byName = new Map(data.categories.map((c) => [c.name.toLowerCase(), c]));
  const byId = new Map(data.categories.map((c) => [c.categoryId, c]));
  // The household's most-used expense categories overall — the last
  // resort for a shop with no history of its own, so a card always has
  // likely categories to offer (C85).
  const usage = new Map<string, number>();
  for (const t of data.transactions) {
    if (t.deletedAt || !t.categoryId) continue;
    const c = byId.get(t.categoryId);
    if (!c || kindOf(c) === "transfer" || kindOf(c) === "income") continue;
    usage.set(t.categoryId, (usage.get(t.categoryId) ?? 0) + 1);
  }
  const mostUsed = [...usage.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id);
  const out: ReviewView[] = [];
  for (const item of data.reviewItems) {
    if (item.status !== "open") continue;
    // The engine's own filing carries a suggested category; those are the
    // "worth a look" rows. Everything else needs a person to decide.
    let suggestedId = item.suggestedCategory ? byName.get(item.suggestedCategory.toLowerCase())?.categoryId ?? null : null;
    let why: string | null = item.suggestionReason || null;
    const engine = item.suggestedCategory !== "";
    if (!suggestedId && item.merchant) {
      const mapping = data.merchants.find((m) => m.merchant.toLowerCase() === item.merchant.toLowerCase());
      if (mapping?.defaultCategory) {
        suggestedId = byName.get(mapping.defaultCategory.toLowerCase())?.categoryId ?? null;
        if (suggestedId) why = "That's the category you set for this shop.";
      }
    }
    // Up to four guesses, best first (C85): the engine's suggestion,
    // then what this shop is usually filed as, most common first, then
    // the categories this household uses most.
    const ranked: string[] = [];
    if (suggestedId) ranked.push(suggestedId);
    if (item.merchant) {
      const history = data.transactions.filter(
        (x) => x.merchant.toLowerCase() === item.merchant.toLowerCase() && x.categoryId && x.txnId !== item.txnId && !x.deletedAt,
      );
      if (history.length > 0) {
        const counts = new Map<string, number>();
        for (const h of history) counts.set(h.categoryId, (counts.get(h.categoryId) ?? 0) + 1);
        const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1]);
        const best = sorted[0];
        if (best && !suggestedId) {
          suggestedId = best[0];
          why = `You've filed this shop as ${byId.get(best[0])?.name ?? "that category"} ${best[1]} ${best[1] === 1 ? "time" : "times"}.`;
          ranked.push(best[0]);
        }
        for (const [cid] of sorted) if (!ranked.includes(cid)) ranked.push(cid);
      }
    }
    let bestIsFallback = false;
    if (ranked.length < 4) {
      for (const id of mostUsed) {
        if (ranked.length >= 4) break;
        if (!ranked.includes(id)) ranked.push(id);
      }
      if (suggestedId === null && ranked.length > 0) {
        bestIsFallback = true;
        why = "One of the categories you use most — this shop has no history to go on.";
      }
    }
    const txn = data.transactions.find((t) => t.txnId === item.txnId);
    out.push({
      itemId: item.itemId,
      txnId: item.txnId,
      merchant: item.merchant || txn?.merchant || "Purchase",
      date: item.date || txn?.date || "",
      amount: toCents(item.amount),
      accountName: item.accountName || txn?.accountName || "",
      note: txn?.note ?? "",
      engine,
      issue: item.issue,
      confidence: item.suggestionConfidence,
      assignedTo: item.assignedTo,
      question: item.question,
      suggestedCategoryId: suggestedId,
      suggestedName: suggestedId ? byId.get(suggestedId)?.name ?? null : null,
      why,
      bestIsFallback,
      suggestions: ranked.slice(0, 4)
        .map((id) => ({ id, name: byId.get(id)?.name ?? "" }))
        .filter((s) => s.name !== ""),
    });
  }
  return out.sort((a, b) => b.date.localeCompare(a.date));
}

export function Review() {
  const data = useData();
  const nav = useNav();
  const act = useAct();
  const [index, setIndex] = useState(0);
  const [pickFor, setPickFor] = useState<ReviewView | null>(null);
  const [askFor, setAskFor] = useState<ReviewView | null>(null);
  const [askName, setAskName] = useState("");
  const [askQuestion, setAskQuestion] = useState("");
  const [noteFor, setNoteFor] = useState<ReviewView | null>(null);
  const [noteText, setNoteText] = useState("");
  const [groupOn, setGroupOn] = useState(true);
  // C118.4: the less-used actions (Split, It is a transfer, Add a
  // note, Ask someone) live under one "More" button.
  const [moreOpen, setMoreOpen] = useState(false);
  // C85: "Always for this shop" — the switch on the card; category
  // choices made while it is on also set the shop's usual category.
  const [alwaysOn, setAlwaysOn] = useState(false);
  const [acceptAllOpen, setAcceptAllOpen] = useState(false);
  const [touchX, setTouchX] = useState<number | null>(null);
  const [touchY, setTouchY] = useState<number | null>(null);

  const views = useMemo(() => reviewViews(data), [data]);
  const deciding = views.filter((v) => !v.engine);
  const worth = views.filter((v) => v.engine);
  const current = deciding[Math.min(index, Math.max(0, deciding.length - 1))];
  const { today } = useMonth();

  // Purchases from one shop are decided together (Part 5.5): the card
  // offers the rest of the shop's pile with the same tap.
  const shopPile = useMemo(
    () => (current ? deciding.filter((v) => v.merchant.toLowerCase() === current.merchant.toLowerCase()) : []),
    [deciding, current],
  );
  const transferCat = data.categories.find((c) => c.name === "Transfer");

  // A possible duplicate: the same account, amount and shop within two
  // days of the purchase being decided, under a different id.
  const duplicateOf = useMemo(() => {
    if (!current) return null;
    const cur = data.transactions.find((t) => t.txnId === current.txnId);
    if (!cur) return null;
    const dayMs = 86_400_000;
    const t0 = Date.parse(cur.date);
    return data.transactions.find((t) =>
      t.txnId !== cur.txnId && !t.deletedAt && !t.splitParentId &&
      t.accountId === cur.accountId && toCents(t.amount) === toCents(cur.amount) &&
      t.merchant.toLowerCase() === cur.merchant.toLowerCase() &&
      Math.abs(Date.parse(t.date) - t0) <= 2 * dayMs,
    ) ?? null;
  }, [data, current]);
  const countOne = async () => {
    if (!duplicateOf) return;
    const r = await act(() => api.setTxnExcluded({ txnId: duplicateOf.txnId, excluded: true }), {
      toast: "Counted one. The other is marked as a copy.",
      optimistic: (d) => patchTxn(d, duplicateOf.txnId, { excludeFromReports: true }),
    });
    if (r) void act(() => api.setTxnNote({ txnId: duplicateOf.txnId, note: "A copy — counted once in Review." }), {});
  };

  const choose = async (v: ReviewView, categoryId: string, always = false) => {
    const ids = groupOn && shopPile.length > 1 && v.txnId === current?.txnId
      ? shopPile.map((x) => x.txnId)
      : [v.txnId];
    const r = await act(() => api.categorize({ txnIds: ids, categoryId, always }), {
      toast: ids.length > 1 ? `Filed ${ids.length} purchases.` : "Filed.",
      optimistic: (d) => patchCategorize(d, ids, categoryId),
    });
    if (r) setPickFor(null);
  };

  // C85: "Leave as it is" — the purchase stays uncategorized, the ask
  // is settled, and it leaves the list.
  const leaveIt = async (v: ReviewView) => {
    await act(() => api.leaveReviewItem({ itemId: v.itemId }), {
      toast: "Left as it is.",
      optimistic: (d) => patchReviewLeave(d, v.itemId),
    });
  };

  // Bulk accept is high-confidence engine guesses only, and it is ONE
  // server action with ONE Undo — not a loop of single filings. C85:
  // it now needs a confirm step first — acceptAllRequest returns
  // nothing until the person has confirmed.
  const sure = sureGuesses(worth);
  const confirmAcceptAll = async () => {
    const req = acceptAllRequest(worth, true);
    if (!req) return;
    await act(() => api.acceptSuggestions({}), {});
    setAcceptAllOpen(false);
  };

  const answerStale = async (v: ReviewView, wentThrough: boolean) => {
    await act(() => api.answerStalePending({ itemId: v.itemId, wentThrough }), {
      toast: wentThrough ? "Kept — it went through." : "Taken out — it never went through.",
    });
  };

  const saveNote = async () => {
    if (!noteFor) return;
    const r = await act(() => api.setTxnNote({ txnId: noteFor.txnId, note: noteText.trim() }), { toast: "Note saved.", optimistic: (d) => patchTxn(d, noteFor.txnId, { note: noteText.trim() }) });
    if (r) setNoteFor(null);
  };

  // Swipe on the card itself (Part 5.5, C125): right accepts the top
  // guess — only when there is a real guess, never for the fallback
  // list — left is Not now. The same clear-sideways rule as page
  // swipes applies (60px, twice as wide as high), and the card is
  // marked data-review-card so the shell's page swipe never also
  // fires for the same gesture; swiping outside the card changes tab.
  const onTouchEnd = (e: React.TouchEvent) => {
    if (touchX === null || !current) return;
    const dx = (e.changedTouches[0]?.clientX ?? touchX) - touchX;
    const dy = touchY === null ? 0 : (e.changedTouches[0]?.clientY ?? touchY) - touchY;
    setTouchX(null);
    setTouchY(null);
    if (Math.abs(dx) < 60 || Math.abs(dx) < 2 * Math.abs(dy)) return;
    if (dx > 0 && current.suggestions[0] && !current.bestIsFallback) void choose(current, current.suggestions[0].id, alwaysOn);
    else if (dx < 0 && deciding.length > 1) setIndex((i) => (i + 1) % deciding.length);
  };

  const best = current?.suggestions[0];
  const chips = current ? current.suggestions.slice(1, 4) : [];

  const card = current && (
    <div className="flex min-w-0 flex-col gap-4">
      {current.issue === "stale_pending" ? (
        <section aria-label="Did this go through" data-review-card="true" className="card flex flex-col gap-3 p-4 min-[900px]:p-5">
          <p className="t-label text-on-surface-muted">Needs deciding · {Math.min(index, deciding.length - 1) + 1} of {deciding.length}</p>
          <div className="flex items-center gap-3">
            <ShopCircle name={current.merchant} size={40} />
            <div className="min-w-0">
              <p className="t-headline-md truncate text-on-surface">{current.merchant}</p>
              <p className="t-body num text-on-surface">{formatMoney(current.amount, { cents: true })}</p>
            </div>
          </div>
          <p className="t-body text-on-surface-muted">
            Did this go through? It has been sitting as a pending charge since {whenText(current.date, today)} on the {current.accountName}, and it still counts in your spending.
          </p>
          <div className="flex flex-wrap gap-2.5">
            <PrimaryButton onClick={() => void answerStale(current, true)}>Yes, it went through</PrimaryButton>
            <OutlineButton onClick={() => void answerStale(current, false)}>No — take it out</OutlineButton>
            {deciding.length > 1 && <OutlineButton onClick={() => setIndex((i) => (i + 1) % deciding.length)}>Not now</OutlineButton>}
          </div>
        </section>
      ) : (
        <section
          aria-label="Needs deciding"
          data-review-card="true"
          className="card flex flex-col gap-3 p-4 min-[900px]:p-5"
          onTouchStart={(e) => { setTouchX(e.touches[0]?.clientX ?? null); setTouchY(e.touches[0]?.clientY ?? null); }}
          onTouchEnd={onTouchEnd}
        >
          <p className="t-label text-on-surface-muted">Needs deciding · {Math.min(index, deciding.length - 1) + 1} of {deciding.length}</p>
          <div className="flex items-center gap-3">
            <ShopCircle name={current.merchant} size={40} />
            <div className="min-w-0">
              <p className="t-headline-md truncate text-on-surface">{current.merchant}</p>
              <p className="t-body num text-on-surface">
                {formatMoney(current.amount, { cents: true })}
                <span className="font-normal text-on-surface-muted"> · {whenText(current.date, today)} · {current.accountName}</span>
              </p>
            </div>
          </div>
          {current.note && <p className="t-body text-on-surface-muted">{current.note}</p>}
          {current.assignedTo && (
            <p className="t-body text-on-surface-muted">
              {current.assignedTo} was asked{current.question ? `: “${current.question}”` : "."}
            </p>
          )}
          {shopPile.length > 1 && (
            <label className="flex min-h-11 items-center gap-3">
              <input type="checkbox" checked={groupOn} onChange={(e) => setGroupOn(e.target.checked)} className="size-5 shrink-0" />
              <span className="t-body text-on-surface">File all {shopPile.length} purchases from {current.merchant} the same way</span>
            </label>
          )}

          {/* C118.4: the best guess is the main button ONLY when there
              is a real reason for it (the engine's suggestion, the
              shop's set category, or the shop's own history). When the
              "guess" is only a category this household uses a lot —
              the shop has no history to go on — there is no main
              button to tap by mistake: the likely categories stand as
              equal chips under "Which category?". */}
          {best && !current.bestIsFallback && (
            <div className="flex flex-col gap-1.5">
              <PrimaryButton className="w-full" onClick={() => void choose(current, best.id, alwaysOn)}>
                File under {best.name}
              </PrimaryButton>
              {current.why && <p className="t-body-sm text-on-surface-muted">{current.why}</p>}
            </div>
          )}
          {current.bestIsFallback ? (
            <div className="flex flex-col gap-1.5">
              <p className="t-label text-on-surface">Which category?</p>
              {current.why && <p className="t-body-sm text-on-surface-muted">{current.why}</p>}
              <div className="flex flex-wrap gap-2" role="group" aria-label="Likely categories">
                {current.suggestions.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => void choose(current, s.id, alwaysOn)}
                    className="t-label inline-flex min-h-10 items-center rounded-full border border-outline-variant bg-surface px-3.5 py-1.5 text-on-surface transition-colors hover:bg-surface-subtle"
                  >
                    {s.name}
                  </button>
                ))}
              </div>
            </div>
          ) : chips.length > 0 && (
            <div className="flex flex-wrap gap-2" role="group" aria-label="Other likely categories">
              {chips.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => void choose(current, s.id, alwaysOn)}
                  className="t-label inline-flex min-h-10 items-center rounded-full border border-outline-variant bg-surface px-3.5 py-1.5 text-on-surface transition-colors hover:bg-surface-subtle"
                >
                  {s.name}
                </button>
              ))}
            </div>
          )}

          <label className="flex min-h-11 items-center gap-3 border-t border-outline-variant pt-3">
            <input type="checkbox" checked={alwaysOn} onChange={(e) => setAlwaysOn(e.target.checked)} className="size-5 shrink-0" />
            <span className="t-body text-on-surface">Always for this shop — file {current.merchant} this way from now on</span>
          </label>

          <div className="flex flex-wrap items-start gap-2.5">
            <OutlineButton onClick={() => setPickFor(current)}>All categories</OutlineButton>
            <OutlineButton onClick={() => void leaveIt(current)}>Leave as it is</OutlineButton>
            {deciding.length > 1 && <OutlineButton onClick={() => setIndex((i) => (i + 1) % deciding.length)}>Not now</OutlineButton>}
            {/* C118.4: Split, It is a transfer, Add a note and Ask
                someone under one "More" button. */}
            <div className="relative">
              <OutlineButton aria-expanded={moreOpen} aria-haspopup="menu" onClick={() => setMoreOpen((v) => !v)}>
                More <ChevronDown size={15} aria-hidden className={moreOpen ? "rotate-180 transition-transform" : "transition-transform"} />
              </OutlineButton>
              {moreOpen && (
                <div role="menu" aria-label="More actions for this purchase" className="absolute right-0 z-20 mt-1.5 flex w-52 flex-col rounded-card border border-outline-variant bg-surface p-1.5 shadow-[0_8px_24px_rgba(24,24,23,0.12)]">
                  <button type="button" role="menuitem" onClick={() => { setMoreOpen(false); nav.go({ page: "transaction", id: current.txnId }); }} className="t-body min-h-11 rounded-control px-3 py-2 text-left text-on-surface transition-colors hover:bg-surface-subtle">
                    Split
                  </button>
                  {transferCat && (
                    <button type="button" role="menuitem" onClick={() => { setMoreOpen(false); void choose(current, transferCat.categoryId, alwaysOn); }} className="t-body min-h-11 rounded-control px-3 py-2 text-left text-on-surface transition-colors hover:bg-surface-subtle">
                      It is a transfer
                    </button>
                  )}
                  <button type="button" role="menuitem" onClick={() => { setMoreOpen(false); setNoteFor(current); setNoteText(current.note); }} className="t-body min-h-11 rounded-control px-3 py-2 text-left text-on-surface transition-colors hover:bg-surface-subtle">
                    Add a note
                  </button>
                  <button type="button" role="menuitem" onClick={() => { setMoreOpen(false); setAskFor(current); setAskName(""); setAskQuestion(""); }} className="t-body min-h-11 rounded-control px-3 py-2 text-left text-on-surface transition-colors hover:bg-surface-subtle">
                    Ask someone
                  </button>
                </div>
              )}
            </div>
          </div>
          {/* C124: the tip names a first guess — show it only when
              there IS one (not when the choices are a fallback list). */}
          {best && !current.bestIsFallback && (
            <p className="t-body-sm text-on-surface-subtle">Tip: swipe right to take the first guess, left for Not now.</p>
          )}
        </section>
      )}

      {duplicateOf && (
        <section aria-label="A possible duplicate" className="card flex flex-col gap-2 p-4 min-[900px]:p-5">
          <p className="t-title text-on-surface">A possible duplicate</p>
          <p className="t-body text-on-surface-muted">
            {duplicateOf.merchant}, {formatMoney(toCents(duplicateOf.amount), { cents: true })} on {duplicateOf.accountName}, {whenText(duplicateOf.date, today)} —
            the same shop, amount and account as the purchase above, within two days. It may be the same purchase written down twice.
          </p>
          <div className="flex flex-wrap gap-2.5">
            <PrimaryButton onClick={() => void countOne()}>Count one</PrimaryButton>
            <OutlineButton onClick={() => nav.go({ page: "transaction", id: duplicateOf.txnId })}>Look at the other one</OutlineButton>
          </div>
        </section>
      )}
    </div>
  );

  const broken = brokenRules(data);

  return (
    <>
      <PageHeader onBack={nav.back}>Review</PageHeader>

      {broken.length > 0 && (
        <section aria-label="Rules that need fixing" className="card mt-4 flex flex-col gap-2 p-4 min-[900px]:p-5">
          <p className="t-title text-on-surface">Rules that need fixing</p>
          {broken.map(({ def, reason }) => (
            <div key={def.ruleId} className="flex flex-wrap items-center justify-between gap-2">
              <p className="t-body min-w-0 text-on-surface-muted">
                <span className="font-semibold text-on-surface">“{def.name}”</span> is paused — {reason}. It won't guess.
              </p>
              <OutlineButton
                onClick={() => { openRuleEditor(def.ruleId); nav.go({ page: "settings", section: "rules" }); }}
              >
                Fix it
              </OutlineButton>
            </div>
          ))}
        </section>
      )}

      {views.length === 0 && (
        <div className="card mt-4 px-5">
          <EmptyState
            title="Nothing to review."
            body="Every purchase has a category. New ones that arrive without one will show up here."
            action={<PrimaryButton onClick={() => nav.go({ page: "transactions" })}>See transactions</PrimaryButton>}
          />
        </div>
      )}

      {views.length > 0 && (
        <div className="mt-4 flex flex-col gap-4 min-[900px]:mt-5 min-[900px]:grid min-[900px]:grid-cols-12 min-[900px]:items-start min-[900px]:gap-5">
          {/* C85: on desktop, what's left sits at the side; picking one
              brings its card up. On the phone the card comes first. */}
          <aside className="order-2 flex w-full min-w-0 flex-col gap-3 min-[900px]:order-1 min-[900px]:col-span-4" aria-label="What's left">
            <section className="card flex flex-col p-4 min-[900px]:p-5">
              <h2 className="t-title text-on-surface">What&apos;s left</h2>
              <div className="mt-1 divide-y divide-outline-variant">
                {deciding.map((v, i) => (
                  <button
                    key={v.itemId}
                    type="button"
                    aria-current={current?.itemId === v.itemId || undefined}
                    onClick={() => setIndex(i)}
                    className={`-mx-2 flex min-h-12 w-[calc(100%+1rem)] items-center gap-3 rounded-control px-2 py-2 text-left transition-colors hover:bg-surface-subtle ${current?.itemId === v.itemId ? "bg-primary-container" : ""}`}
                  >
                    <ShopCircle name={v.merchant} size={32} />
                    <span className="min-w-0 flex-1">
                      <span className="t-body-strong block truncate text-on-surface">{v.merchant}</span>
                      <span className="t-body-sm block truncate text-on-surface-muted">{whenText(v.date, today)} · {v.accountName}</span>
                    </span>
                    <span className="t-body-strong num shrink-0 text-on-surface">{formatMoney(v.amount, { cents: true })}</span>
                  </button>
                ))}
                {worth.map((v) => (
                  <button
                    key={v.itemId}
                    type="button"
                    onClick={() => nav.go({ page: "transaction", id: v.txnId })}
                    className="-mx-2 flex min-h-12 w-[calc(100%+1rem)] items-center gap-3 rounded-control px-2 py-2 text-left transition-colors hover:bg-surface-subtle"
                  >
                    <ShopCircle name={v.merchant} size={32} />
                    <span className="min-w-0 flex-1">
                      <span className="t-body-strong block truncate text-on-surface">{v.merchant}</span>
                      <span className="t-body-sm block truncate text-on-surface-muted">
                        Our guess: {v.suggestedName ?? "none yet"}{v.confidence.toLowerCase() === "high" ? " · we're sure" : ""}
                      </span>
                    </span>
                    <span className="t-body-strong num shrink-0 text-on-surface">{formatMoney(v.amount, { cents: true })}</span>
                  </button>
                ))}
              </div>
            </section>
          </aside>

          <div className="order-1 flex min-w-0 flex-col gap-4 min-[900px]:order-2 min-[900px]:col-span-8">
            {card}

            {worth.length > 0 && (
              <section className="card flex flex-col gap-3 p-4 min-[900px]:p-5" aria-label="Our guesses">
                <div className="flex flex-wrap items-center justify-between gap-2.5">
                  <h2 className="t-title text-on-surface">Our guesses</h2>
                  {sure.length > 0 && (
                    <OutlineButton onClick={() => setAcceptAllOpen(true)}>
                      Accept all {sure.length} sure {sure.length === 1 ? "guess" : "guesses"}
                    </OutlineButton>
                  )}
                </div>
                <p className="t-body text-on-surface-muted">
                  These are guesses, not filings — nothing is filed until you accept it. Accepting the sure ones happens as one change, with one Undo — and asks first.
                </p>
                <div className="divide-y divide-outline-variant">
                  {worth.map((v) => (
                    <div key={v.itemId} className="flex min-h-14 items-center justify-between gap-3 py-2">
                      <button type="button" className="min-w-0 flex-1 text-left" onClick={() => nav.go({ page: "transaction", id: v.txnId })}>
                        <span className="t-body-strong block truncate text-on-surface">{v.merchant}</span>
                        <span className="t-body-sm num block truncate text-on-surface-muted">
                          {formatMoney(v.amount)} · {whenText(v.date, today)} · our guess: {v.suggestedName ?? "none yet"}
                          {v.confidence.toLowerCase() === "high" ? " · we're sure" : ""}
                        </span>
                      </button>
                      {v.suggestedCategoryId && (
                        <PrimaryButton onClick={() => void choose(v, v.suggestedCategoryId!)}>Accept</PrimaryButton>
                      )}
                    </div>
                  ))}
                </div>
              </section>
            )}
          </div>
        </div>
      )}

      {/* C85: accepting every sure guess at once asks first. */}
      <Sheet title={`Accept ${sure.length} sure ${sure.length === 1 ? "guess" : "guesses"}?`} open={acceptAllOpen} onClose={() => setAcceptAllOpen(false)}>
        <p className="t-body text-on-surface-muted">
          These purchases will be filed under the guessed categories, all as one change with one Undo:
        </p>
        <div className="mt-3 flex flex-col gap-1.5">
          {sure.map((v) => (
            <div key={v.itemId} className="flex items-center justify-between gap-3">
              <span className="t-body min-w-0 truncate text-on-surface">{v.merchant}</span>
              <span className="t-body-sm shrink-0 text-on-surface-muted">→ {v.suggestedName}</span>
            </div>
          ))}
        </div>
        <div className="mt-5 flex flex-col gap-2.5">
          <PrimaryButton className="w-full" onClick={() => void confirmAcceptAll()}>Accept them</PrimaryButton>
          <OutlineButton className="w-full" onClick={() => setAcceptAllOpen(false)}>Not yet</OutlineButton>
        </div>
      </Sheet>

      <Sheet title="Add a note" open={noteFor !== null} onClose={() => setNoteFor(null)}>
        {noteFor && (
          <div>
            <p className="t-body text-on-surface-muted">{noteFor.merchant}, {formatMoney(noteFor.amount, { cents: true })}. A note never changes a total — it just helps you remember.</p>
            <label className="mt-4 block">
              <span className="t-label text-on-surface">Note</span>
              <input
                {...FIELDS.setTxnNote.note}
                value={noteText}
                onChange={(e) => setNoteText(e.target.value)}
                placeholder="What was it?"
                className="t-body mt-1 min-h-12 w-full rounded-control border border-outline-variant bg-surface px-3 py-2 text-on-surface outline-none focus:border-primary"
              />
            </label>
            <PrimaryButton className="mt-5 w-full" onClick={() => void saveNote()}>Save the note</PrimaryButton>
          </div>
        )}
      </Sheet>

      <Sheet title="Choose a category" open={pickFor !== null} onClose={() => setPickFor(null)}>
        {pickFor && (
          <CategoryPicker
            value={null}
            onPick={(c) => void choose(pickFor, c.categoryId, alwaysOn)}
          />
        )}
        {pickFor && (
          <p className="t-body-sm mt-3 text-on-surface-muted">
            {alwaysOn
              ? `“Always for this shop” is on — ${pickFor.merchant} will be filed this way from now on.`
              : "Turn on “Always for this shop” on the card to file this shop this way from now on."}
          </p>
        )}
      </Sheet>

      <Sheet title="Ask someone" open={askFor !== null} onClose={() => setAskFor(null)}>
        {askFor && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void act(() => api.assignReview({ itemId: askFor.itemId, person: askName.trim(), question: askQuestion.trim() }), {
                toast: `Asked ${askName.trim() || "them"}. It stays here until it's answered.`,
              }).then(() => setAskFor(null));
            }}
          >
            <label className="block">
              <span className="t-label text-on-surface">Who should decide?</span>
              <input {...FIELDS.assignReview.person}
                value={askName} onChange={(e) => setAskName(e.target.value)} required
                placeholder="Their name"
                className="t-body mt-1 min-h-12 w-full rounded-control border border-outline-variant bg-surface px-3 py-2 text-on-surface outline-none focus:border-primary"
              />
            </label>
            <label className="mt-4 block">
              <span className="t-label text-on-surface">Question (optional)</span>
              <input {...FIELDS.assignReview.question}
                value={askQuestion} onChange={(e) => setAskQuestion(e.target.value)}
                placeholder="Was this for the house?"
                className="t-body mt-1 min-h-12 w-full rounded-control border border-outline-variant bg-surface px-3 py-2 text-on-surface outline-none focus:border-primary"
              />
            </label>
            <PrimaryButton className="mt-5 w-full" type="submit">Ask</PrimaryButton>
          </form>
        )}
      </Sheet>
    </>
  );
}
