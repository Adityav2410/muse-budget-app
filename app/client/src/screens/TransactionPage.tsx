import { BackButton } from "../design";
import { useMemo, useState } from "react";
import { useData, useMonth, useAct } from "../data";
import { useNav } from "../nav";
import { Button, Section, Sheet, TextButton, AmountField, parseAmountInput } from "../ui";
import { CategoryPicker } from "../pickers";
import { formatMoney, toCents } from "../money";
import { isUncategorized } from "../adapter";
import { whenText } from "../say";
import { patchCategorize, patchTxn } from "../optimistic";
import { TransferGoalSection, isTransferTxn } from "./TransferGoal";
import { api } from "../api";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "@space/server/actions";
const FIELDS = actionFields<typeof Actions>();
import { txnLabel } from "./Transactions";
import { MakeRuleButton, WhyCategoryLine, openRuleBuilder, prefillFromTxn } from "./Rules";

export function TransactionPage({ id }: { id: string }) {
  const data = useData();
  const { today } = useMonth();
  const nav = useNav();
  const act = useAct();
  const [catOpen, setCatOpen] = useState(false);
  const [always, setAlways] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [tags, setTags] = useState<string | null>(null);
  const [splitOpen, setSplitOpen] = useState(false);
  const [parts, setParts] = useState<{ categoryId: string | null; name: string; text: string }[]>([
    { categoryId: null, name: "", text: "" },
    { categoryId: null, name: "", text: "" },
  ]);
  const [splitError, setSplitError] = useState("");
  const [pickPart, setPickPart] = useState<number | null>(null);

  const t = data.transactions.find((x) => x.txnId === id);
  const children = useMemo(
    () => data.transactions.filter((x) => x.splitParentId === id && !x.deletedAt),
    [data, id],
  );
  const goal = t?.paidFromGoalId ? data.goals.find((g) => g.goalId === t.paidFromGoalId) : undefined;
  const mapping = t ? data.merchants.find((m) => m.merchant.toLowerCase() === t.merchant.toLowerCase()) : undefined;

  if (!t) {
    return (
      <>
        <BackButton onClick={nav.back} />
        <p className="mt-6">That purchase isn't here anymore.</p>
      </>
    );
  }

  const catName = isUncategorized(t) ? "No category yet" : t.category;
  const noteValue = note ?? t.note;
  const tagsValue = tags ?? t.tags;

  const saveNote = async () => {
    if (note === null || note === t.note) return;
    await act(() => api.setTxnNote({ txnId: id, note }), { toast: "Note saved.", optimistic: (d) => patchTxn(d, id, { note }) });
  };
  const saveTags = async () => {
    if (tags === null || tags === t.tags) return;
    await act(() => api.setTxnTags({ txnIds: [id], tags }), { toast: "Tags saved.", optimistic: (d) => patchTxn(d, id, { tags }) });
  };

  const doSplit = async () => {
    const filled = parts.filter((p) => p.text.trim() !== "");
    if (filled.length < 2) { setSplitError("Give at least two parts amounts."); return; }
    if (filled.some((p) => !p.categoryId)) { setSplitError("Pick a category for each part."); return; }
    const parsed = filled.map((p) => ({ categoryId: p.categoryId!, amountCents: parseAmountInput(p.text) ?? NaN, note: "" }));
    if (parsed.some((p) => !Number.isFinite(p.amountCents) || p.amountCents <= 0)) { setSplitError("Each part needs an amount over zero."); return; }
    const total = parsed.reduce((s, p) => s + p.amountCents, 0);
    if (total !== toCents(t.amount)) {
      setSplitError(`The parts add up to ${formatMoney(total)}, but the purchase is ${formatMoney(toCents(t.amount))}. They have to match.`);
      return;
    }
    const r = await act(() => api.splitTransaction({ txnId: id, parts: parsed }), { undoToast: "Split into parts." });
    if (r) setSplitOpen(false);
  };

  return (
    <>
      <BackButton onClick={nav.back} />
      <p className="num t-display mt-3 text-on-surface">{formatMoney(toCents(t.amount), { cents: true })}</p>
      <h1 className="t-headline-md mt-1 text-on-surface">{txnLabel(t)}</h1>
      <p className="mt-1 text-[var(--ink-2)]">
        {whenText(t.date, today)} · {t.accountName}
        {t.pending ? " · still clearing" : ""}
      </p>
      {t.description && t.description !== txnLabel(t) && (
        <p className="mt-1 text-sm text-[var(--ink-2)]">On the statement: {t.description}</p>
      )}
      {goal && <p className="mt-2">Paid from the goal “{goal.name}”, so it doesn't count against this month's budget.</p>}
      {/* C63: the shop's page is one tap from the top of the details. */}
      {t.merchant && (
        <div className="mt-3">
          <Button onClick={() => nav.go({ page: "merchant", name: t.merchant })}>See all from {t.merchant}</Button>
        </div>
      )}

      <Section title="Category">
        <div className="flex min-h-12 items-center justify-between gap-3">
          <span className="font-semibold">{catName}</span>
          <Button onClick={() => setCatOpen(true)}>Change</Button>
        </div>
        {mapping?.defaultCategory && (
          <p className="text-sm text-[var(--ink-2)]">
            {t.merchant} is usually filed under {mapping.defaultCategory}.
          </p>
        )}
        <div className="mt-1 flex flex-col items-start gap-1">
          <WhyCategoryLine txnId={id} />
          <MakeRuleButton txnId={id} />
        </div>
        {children.length === 0 && !t.splitParentId && (
          <TextButton onClick={() => setSplitOpen(true)}>Split this purchase</TextButton>
        )}
        {children.length > 0 && (
          <div className="mt-2">
            <p className="font-semibold">Split into:</p>
            <ul>
              {children.map((c) => (
                <li key={c.txnId} className="flex min-h-11 items-center justify-between border-b border-[var(--rule)]">
                  <span>{c.category || "No category"}</span>
                  <span className="num">{formatMoney(toCents(c.amount), { cents: true })}</span>
                </li>
              ))}
            </ul>
            <TextButton
              onClick={() => void act(() => api.unsplitTransaction({ txnId: id }), { undoToast: "Back to one purchase. The note is unchanged." })}
            >
              Put it back together
            </TextButton>
          </div>
        )}
      </Section>

      {isTransferTxn(data, t) && (
        <section aria-label="Count this toward a goal" className="mt-2">
          <TransferGoalSection txn={t} />
        </section>
      )}

      <Section title="Note">
        <label className="block">
          <span className="sr-only">Note</span>
          <textarea {...FIELDS.setTxnNote.note}
            value={noteValue}
            onChange={(e) => setNote(e.target.value)}
            onBlur={() => void saveNote()}
            rows={2}
            placeholder="Anything worth remembering"
            className="w-full border-b border-[var(--rule)] bg-transparent pt-2 outline-none placeholder:text-[var(--ink-2)]"
          />
        </label>
        <p className="text-sm text-[var(--ink-2)]">A note never files the purchase or clears it from Review.</p>
      </Section>

      <Section title="Tags">
        <label className="block">
          <span className="sr-only">Tags, separated by commas</span>
          <input {...FIELDS.setTxnTags.tags}
            value={tagsValue}
            onChange={(e) => setTags(e.target.value)}
            onBlur={() => void saveTags()}
            placeholder="trip, gift, work…"
            className="min-h-12 w-full border-b border-[var(--rule)] bg-transparent outline-none placeholder:text-[var(--ink-2)]"
          />
        </label>
      </Section>

      <Section title="More">
        <label className="flex min-h-12 items-center justify-between gap-3">
          <span>Leave this out of the budget</span>
          <input
            type="checkbox"
            checked={t.excludeFromReports && !isUncategorized(t)}
            disabled={isUncategorized(t)}
            onChange={(e) => void act(() => api.setTxnExcluded({ txnId: id, excluded: e.target.checked }), { toast: e.target.checked ? "Left out of the budget." : "Back in the budget.", optimistic: (d) => patchTxn(d, id, { excludeFromReports: e.target.checked }) })}
            className="size-6 shrink-0"
          />
        </label>
      </Section>

      <Sheet title="Change category" open={catOpen} onClose={() => setCatOpen(false)}>
        <CategoryPicker
          value={t.categoryId || null}
          onPick={(c) => {
            void act(() => api.categorize({ txnIds: [id], categoryId: c.categoryId, always }), {
              undoToast: `Filed under ${c.name}.`,
              optimistic: (d) => patchCategorize(d, [id], c.categoryId),
            }).then((r) => { if (r) setCatOpen(false); });
          }}
        />
        {t.merchant && (
          <label className="mt-4 flex min-h-12 items-center gap-3 border-t border-[var(--rule)] pt-3">
            <input type="checkbox" checked={always} onChange={(e) => setAlways(e.target.checked)} className="size-5" />
            Always file {t.merchant} this way
          </label>
        )}
        {t.merchant && (
          <TextButton
            className="mt-1"
            onClick={() => {
              const p = prefillFromTxn(data, id);
              if (p) {
                openRuleBuilder(p);
                setCatOpen(false);
                nav.go({ page: "settings", section: "rules" });
              }
            }}
          >
            More options — build a fuller rule
          </TextButton>
        )}
      </Sheet>

      <Sheet title="Split this purchase" open={splitOpen} onClose={() => setSplitOpen(false)}>
        <p className="text-[var(--ink-2)]">The parts have to add up to {formatMoney(toCents(t.amount), { cents: true })}.</p>
        {parts.map((p, i) => (
          <div key={i} className="mt-4 border-b border-[var(--rule)] pb-3">
            <AmountField id={`split-${i}`} label={`Part ${i + 1}`} value={p.text} onChange={(v) => setParts((prev) => prev.map((x, j) => (j === i ? { ...x, text: v } : x)))} />
            <button type="button" className="mt-1 min-h-11 font-semibold underline decoration-2 underline-offset-4" onClick={() => setPickPart(i)}>
              {p.name || "Pick a category"}
            </button>
          </div>
        ))}
        <TextButton onClick={() => setParts((prev) => [...prev, { categoryId: null, name: "", text: "" }])}>Add another part</TextButton>
        {splitError && <p role="alert" className="mt-2 text-[var(--over)]">{splitError}</p>}
        <Button look="main" className="mt-4 w-full" onClick={() => void doSplit()}>Split it</Button>
      </Sheet>

      <Sheet title="Pick a category" open={pickPart !== null} onClose={() => setPickPart(null)}>
        <CategoryPicker
          value={null}
          onPick={(c) => {
            if (pickPart !== null) setParts((prev) => prev.map((x, j) => (j === pickPart ? { ...x, categoryId: c.categoryId, name: c.name } : x)));
            setPickPart(null);
          }}
        />
      </Sheet>
    </>
  );
}
