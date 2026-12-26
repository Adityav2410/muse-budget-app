// The rules list and the rule builder (C111–C115, test copy only).
//
// The list shows every rule as one plain sentence, in running order —
// "When two rules disagree, the upper one wins." Rules can be dragged
// or moved with buttons, searched, switched on and off, edited,
// copied and deleted (with Undo). The builder is the Stitch "Rule
// builder" screen: WHEN conditions ("All of these" / "Any of these"),
// THEN actions, and a live preview of exactly what will change,
// computed by the same engine the server runs (rules.ts), so the
// preview is the truth.
//
// The second tab is "Learned" (C87, brought forward by C115/C116 and
// built in C122): the habits — shops the app files on its own from
// how the household has filed them before (the MERCHANTS mappings).
// Each habit can be Changed (a different usual category), Forgotten
// (it stops filing itself), or Made into a rule (promoted into the
// rules list, and the learned mapping is cleared, so the shop is
// filed by one source only). Your rules always win: a habit files a
// purchase only when no rule of yours matches — the engine's actual
// order (rules before merchant history).
import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  ChevronDown, ChevronUp, Copy, GripVertical, ListFilter, MoreHorizontal, Pencil, Plus, Search, Trash2, X,
} from "lucide-react";
import { useData, useAct, useMonth } from "../data";
import { useNav } from "../nav";
import { Button, EmptyState, Sheet, Switch, parseAmountInput } from "../ui";
import { OutlineButton, PageHeader, PrimaryButton, ShopCircle } from "../design";
import { CategoryPicker } from "../pickers";
import { api } from "../api";
import { type AppData, convertCents, mainCurrencyOf } from "../adapter";
import { formatMoney, toCents } from "../money";
import { formatCcy } from "../currency";
import { groupsOf } from "../groups";
import { sourcesFromSettings } from "../paychecks";
import {
  applyRules, conditionSentence, normText, ruleMatches, ruleSentence, ruleWarnings, serializeRule,
  type AmountOp, type RuleAction, type RuleCondition, type RuleDef, type TextOp,
} from "../rules";
import {
  learnedHabits, patchApplyPreview, patchMerchantDefault, patchMerchantForget, patchPromoteMerchant,
  patchRuleActive, patchRuleMove, patchRuleRemove, patchRuleReorder, patchRuleUpsert,
  previewRules, ruleContextFromData, ruleDefsFromData, ruleMatchCount, ruleNamesFromData, rulePurchaseFromTxn,
  ruleUsageCounts, sentenceFor, candidateTxns, whyCategory,
} from "../ruledata";
import { whenText } from "../say";

// ---------------------------------------------------------------------------
// Prefill handoff: "Make a rule from this" on a purchase fills the
// builder before navigating here.
// ---------------------------------------------------------------------------

export interface RulePrefill {
  conditions: { on: boolean; cond: RuleCondition }[];
  actions: RuleAction[];
}
let pendingPrefill: RulePrefill | null = null;
export function openRuleBuilder(prefill: RulePrefill): void {
  pendingPrefill = prefill;
}

/** The prefill for one purchase (C115): shop, account and amount are
 *  filled in, and only the shop is switched on. */
export function prefillFromTxn(data: AppData, txnId: string): RulePrefill | null {
  const t = data.transactions.find((x) => x.txnId === txnId);
  if (!t) return null;
  const conditions: RulePrefill["conditions"] = [
    { on: true, cond: { kind: "merchant", op: "contains", values: [t.merchant] } },
    { on: false, cond: { kind: "account", op: "one_of", accountIds: [t.accountId], accountNames: [] } },
    { on: false, cond: { kind: "amount", op: "eq", cents: Math.abs(toCents(t.amount)), cents2: 0, pct: 0 } },
  ];
  return { conditions, actions: t.categoryId ? [{ kind: "category", categoryId: t.categoryId }] : [] };
}

// ---------------------------------------------------------------------------
// Draft
// ---------------------------------------------------------------------------

interface Draft {
  id: string; // "" = new rule
  active: boolean;
  combine: "all" | "any";
  startsOn: string;
  endsOn: string;
  conds: { on: boolean; cond: RuleCondition }[];
  actions: RuleAction[];
  applyToPast: boolean;
  includeClosedMonths: boolean;
  /** C124: the draft came from "Make a rule from this" — the one
   *  place the per-condition On switches stay, because the prefill
   *  fills in rows the person may not want. Everywhere else a
   *  condition in the list is simply on. */
  fromPrefill?: boolean;
  /** C124: the date range shows as a row among the conditions when
   *  this is set (or when dates are already filled in). */
  datesOn?: boolean;
}

/** C124: a new rule starts with ONE row — "Shop name contains" —
 *  not an empty When with two pickers to open first. */
const blankDraft = (): Draft => ({
  id: "", active: true, combine: "all", startsOn: "", endsOn: "",
  conds: [{ on: true, cond: { kind: "merchant", op: "contains", values: [] } }],
  actions: [], applyToPast: false, includeClosedMonths: false,
});

function draftFromDef(def: RuleDef): Draft {
  return {
    id: def.ruleId, active: def.active, combine: def.combine,
    startsOn: def.startsOn, endsOn: def.endsOn,
    conds: def.conditions.map((cond) => ({ on: true, cond })),
    actions: def.actions, applyToPast: false, includeClosedMonths: false,
  };
}

function defFromDraft(draft: Draft): RuleDef {
  return {
    ruleId: draft.id || "draft",
    name: "", priority: 0, active: draft.active, combine: draft.combine,
    startsOn: draft.startsOn, endsOn: draft.endsOn,
    conditions: draft.conds.filter((c) => c.on).map((c) => c.cond),
    actions: draft.actions, sentence: "", legacy: false,
  };
}

// ---------------------------------------------------------------------------
// Small shared bits
// ---------------------------------------------------------------------------

const selectCls = "min-h-11 rounded-control border border-outline bg-surface px-2 text-on-surface";
const inputCls = "min-h-11 w-full rounded-control border border-outline bg-surface px-3 text-on-surface";
const labelCls = "t-label text-on-surface";

function AmtInput({ cents, onCents, ariaLabel }: { cents: number; onCents: (c: number) => void; ariaLabel: string }) {
  const [text, setText] = useState<string | null>(null);
  const shown = text ?? (cents ? (cents / 100).toFixed(2) : "");
  return (
    <input
      aria-label={ariaLabel}
      inputMode="decimal"
      value={shown}
      onChange={(e) => {
        setText(e.target.value);
        const parsed = parseAmountInput(e.target.value);
        if (parsed !== null) onCents(Math.abs(parsed));
      }}
      onBlur={() => setText(null)}
      placeholder="0.00"
      className={`${inputCls} num`}
    />
  );
}

function RowShell({ title, onRemove, children }: { title: string; onRemove: () => void; children: ReactNode }) {
  return (
    <div className="border-b border-[var(--rule)] py-3">
      <div className="flex items-center justify-between gap-2">
        <span className={labelCls}>{title}</span>
        <button type="button" aria-label={`Remove ${title}`} onClick={onRemove} className="flex size-9 items-center justify-center rounded-full text-on-surface-muted">
          <X size={17} aria-hidden />
        </button>
      </div>
      <div className="mt-2 flex flex-col gap-2">{children}</div>
    </div>
  );
}

const TEXT_OPS: { id: TextOp; label: string }[] = [
  { id: "is", label: "is" },
  { id: "is_not", label: "is not" },
  { id: "contains", label: "contains" },
  { id: "not_contains", label: "does not contain" },
  { id: "starts_with", label: "starts with" },
  { id: "ends_with", label: "ends with" },
  { id: "one_of", label: "is one of a list" },
];

const AMOUNT_OPS: { id: AmountOp; label: string }[] = [
  { id: "eq", label: "is exactly" },
  { id: "ne", label: "is not" },
  { id: "gt", label: "is more than" },
  { id: "lt", label: "is less than" },
  { id: "between", label: "is between" },
  { id: "about", label: "is about (within a %)" },
];

// ---------------------------------------------------------------------------
// Condition editors
// ---------------------------------------------------------------------------

function CondEditor({ cond, onChange, onRemove }: {
  cond: RuleCondition; onChange: (c: RuleCondition) => void; onRemove: () => void;
}) {
  const data = useData();
  switch (cond.kind) {
    case "merchant":
    case "statement": {
      const title = cond.kind === "merchant" ? "Shop name" : "Bank text";
      return (
        <RowShell title={title} onRemove={onRemove}>
          <div className="flex gap-2">
            <select aria-label={`${title} comparison`} className={selectCls} value={cond.op}
              onChange={(e) => onChange({ ...cond, op: e.target.value as TextOp })}>
              {TEXT_OPS.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
            </select>
            <input aria-label={`${title} words`} className={`${inputCls} min-w-0 flex-1`} value={cond.values.join(", ")}
              placeholder={cond.op === "one_of" ? "Words, separated by commas" : "Words to look for"}
              onChange={(e) => onChange({ ...cond, values: e.target.value.split(",").map((v) => v.trim()).filter(Boolean) })} />
          </div>
          <p className="t-body-sm text-on-surface-muted">Capital letters and extra spaces don't matter.</p>
        </RowShell>
      );
    }
    case "amount":
      return (
        <RowShell title="Amount" onRemove={onRemove}>
          <div className="flex flex-wrap items-center gap-2">
            <select aria-label="Amount comparison" className={selectCls} value={cond.op}
              onChange={(e) => onChange({ ...cond, op: e.target.value as AmountOp })}>
              {AMOUNT_OPS.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
            </select>
            <div className="w-32"><AmtInput ariaLabel="Amount" cents={cond.cents} onCents={(c) => onChange({ ...cond, cents: c })} /></div>
            {cond.op === "between" && (
              <>
                <span className="text-on-surface-muted">and</span>
                <div className="w-32"><AmtInput ariaLabel="Second amount" cents={cond.cents2} onCents={(c) => onChange({ ...cond, cents2: c })} /></div>
              </>
            )}
            {cond.op === "about" && (
              <label className="flex items-center gap-2">
                <span className="text-on-surface-muted">within</span>
                <input aria-label="Within percent" type="number" className={`${inputCls} num w-20`}
                  value={cond.pct || ""} onChange={(e) => onChange({ ...cond, pct: Math.max(0, Math.min(100, Number(e.target.value) || 0)) })} />
                <span className="text-on-surface-muted">%</span>
              </label>
            )}
          </div>
          <p className="t-body-sm text-on-surface-muted">Typed as a positive number, in the account's own currency.</p>
        </RowShell>
      );
    case "direction":
      return (
        <RowShell title="Direction" onRemove={onRemove}>
          <select aria-label="Direction" className={selectCls} value={cond.dir}
            onChange={(e) => onChange({ ...cond, dir: e.target.value as "out" | "in" | "transfer" })}>
            <option value="out">Money out</option>
            <option value="in">Money in</option>
            <option value="transfer">A transfer</option>
          </select>
        </RowShell>
      );
    case "account":
      return (
        <RowShell title="Account" onRemove={onRemove}>
          <select aria-label="Account comparison" className={selectCls} value={cond.op}
            onChange={(e) => onChange({ ...cond, op: e.target.value as "one_of" | "not" })}>
            <option value="one_of">is one of</option>
            <option value="not">is not</option>
          </select>
          <div className="flex max-h-44 flex-col overflow-y-auto">
            {data.accounts.filter((a) => a.active).map((a) => (
              <label key={a.accountId} className="flex min-h-10 items-center gap-2">
                <input type="checkbox" className="size-5" checked={cond.accountIds.includes(a.accountId)}
                  onChange={(e) => onChange({
                    ...cond,
                    accountIds: e.target.checked ? [...cond.accountIds, a.accountId] : cond.accountIds.filter((id) => id !== a.accountId),
                  })} />
                <span>{a.name}</span>
              </label>
            ))}
          </div>
        </RowShell>
      );
    case "other_account":
      return (
        <RowShell title="The other account (transfers)" onRemove={onRemove}>
          <div className="flex max-h-44 flex-col overflow-y-auto">
            {data.accounts.filter((a) => a.active).map((a) => (
              <label key={a.accountId} className="flex min-h-10 items-center gap-2">
                <input type="checkbox" className="size-5" checked={cond.accountIds.includes(a.accountId)}
                  onChange={(e) => onChange({
                    ...cond,
                    accountIds: e.target.checked ? [...cond.accountIds, a.accountId] : cond.accountIds.filter((id) => id !== a.accountId),
                  })} />
                <span>{a.name}</span>
              </label>
            ))}
          </div>
          <label className="block">
            <span className="t-body-sm text-on-surface-muted">…or an account ending in (last 4 digits only — never type a full number)</span>
            <input aria-label="Other account ending in" inputMode="numeric" maxLength={4} className={`${inputCls} num mt-1`}
              value={cond.last4[0] ?? ""}
              onChange={(e) => {
                const v = e.target.value.replace(/\D/g, "").slice(0, 4);
                onChange({ ...cond, last4: v ? [v] : [] });
              }} />
          </label>
          <p className="t-body-sm text-on-surface-muted">
            The bank doesn't always send the other side of a transfer. When it doesn't, this condition simply doesn't fit — nothing fails.
          </p>
        </RowShell>
      );
    case "day_of_month":
      return (
        <RowShell title="Day of the month" onRemove={onRemove}>
          <div className="flex items-center gap-2">
            <input aria-label="From day" type="number" className={`${inputCls} num w-20`}
              value={cond.fromDay} onChange={(e) => onChange({ ...cond, fromDay: Math.max(1, Math.min(31, Number(e.target.value) || 1)) })} />
            <span className="text-on-surface-muted">to</span>
            <input aria-label="To day" type="number" className={`${inputCls} num w-20`}
              value={cond.toDay} onChange={(e) => onChange({ ...cond, toDay: Math.max(1, Math.min(31, Number(e.target.value) || 31)) })} />
          </div>
          <p className="t-body-sm text-on-surface-muted">28 to 3 works too — it wraps over the end of the month.</p>
        </RowShell>
      );
    case "weekday": {
      const names = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
      return (
        <RowShell title="Day of the week" onRemove={onRemove}>
          <div className="flex flex-wrap gap-1.5">
            {names.map((n, d) => {
              const on = cond.days.includes(d);
              return (
                <button key={n} type="button" aria-pressed={on}
                  className={`min-h-10 rounded-full px-3 ${on ? "bg-primary font-semibold text-white" : "border border-outline"}`}
                  onClick={() => onChange({ ...cond, days: on ? cond.days.filter((x) => x !== d) : [...cond.days, d].sort() })}>
                  {n}
                </button>
              );
            })}
          </div>
        </RowShell>
      );
    }
    case "months": {
      const names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
      return (
        <RowShell title="Months of the year" onRemove={onRemove}>
          <div className="flex flex-wrap gap-1.5">
            {names.map((n, i) => {
              const m = i + 1;
              const on = cond.months.includes(m);
              return (
                <button key={n} type="button" aria-pressed={on}
                  className={`min-h-10 rounded-full px-3 ${on ? "bg-primary font-semibold text-white" : "border border-outline"}`}
                  onClick={() => onChange({ ...cond, months: on ? cond.months.filter((x) => x !== m) : [...cond.months, m].sort((a, b) => a - b) })}>
                  {n}
                </button>
              );
            })}
          </div>
        </RowShell>
      );
    }
    case "category":
      return (
        <RowShell title="Category now" onRemove={onRemove}>
          <label className="flex min-h-11 items-center gap-2">
            <input type="checkbox" className="size-5" checked={cond.none}
              onChange={(e) => onChange({ ...cond, none: e.target.checked })} />
            <span>No category yet</span>
          </label>
          <div className="flex max-h-44 flex-col overflow-y-auto">
            {data.categories.filter((c) => c.active && c.categoryId).map((c) => (
              <label key={c.categoryId} className="flex min-h-10 items-center gap-2">
                <input type="checkbox" className="size-5" checked={cond.categoryIds.includes(c.categoryId)}
                  onChange={(e) => onChange({
                    ...cond,
                    categoryIds: e.target.checked ? [...cond.categoryIds, c.categoryId] : cond.categoryIds.filter((id) => id !== c.categoryId),
                  })} />
                <span>{c.name}</span>
              </label>
            ))}
          </div>
        </RowShell>
      );
    case "group":
      return (
        <RowShell title="Group" onRemove={onRemove}>
          <p className="t-body-sm text-on-surface-muted">The group of the category the purchase is in now — what the category is about (Food, Housing…), not how it is planned.</p>
          <div className="flex flex-col">
            {groupsOf(data).map((g) => (
              <label key={g.id} className="flex min-h-10 items-center gap-2">
                <input type="checkbox" className="size-5" checked={cond.groupIds.includes(g.id)}
                  onChange={(e) => onChange({
                    ...cond,
                    groupIds: e.target.checked ? [...cond.groupIds, g.id] : cond.groupIds.filter((id) => id !== g.id),
                  })} />
                <span>{g.name}</span>
              </label>
            ))}
          </div>
        </RowShell>
      );
    case "label":
      return (
        <RowShell title="Label" onRemove={onRemove}>
          <input aria-label="Labels" className={inputCls} value={cond.labels.join(", ")}
            placeholder="Labels, separated by commas"
            onChange={(e) => onChange({ ...cond, labels: e.target.value.split(",").map((v) => v.trim()).filter(Boolean) })} />
        </RowShell>
      );
    case "owner":
      return (
        <RowShell title="Whose account" onRemove={onRemove}>
          <div className="flex flex-col">
            {[...new Set(data.accounts.map((a) => a.owner).filter(Boolean))].map((o) => (
              <label key={o} className="flex min-h-10 items-center gap-2">
                <input type="checkbox" className="size-5" checked={cond.owners.includes(o)}
                  onChange={(e) => onChange({
                    ...cond,
                    owners: e.target.checked ? [...cond.owners, o] : cond.owners.filter((x) => x !== o),
                  })} />
                <span>{o}'s account</span>
              </label>
            ))}
          </div>
        </RowShell>
      );
  }
}

// ---------------------------------------------------------------------------
// Action editors
// ---------------------------------------------------------------------------

function CatButton({ categoryId, onPick, label }: { categoryId: string; onPick: (id: string) => void; label: string }) {
  const data = useData();
  const [open, setOpen] = useState(false);
  const name = data.categories.find((c) => c.categoryId === categoryId)?.name ?? "Pick a category";
  return (
    <>
      <button type="button" aria-label={label} onClick={() => setOpen(true)}
        className="flex min-h-11 items-center gap-1 font-semibold underline decoration-2 underline-offset-4">
        {name} <ChevronDown size={15} aria-hidden />
      </button>
      <Sheet title="Pick a category" open={open} onClose={() => setOpen(false)}>
        <CategoryPicker value={categoryId || null} onPick={(c) => { onPick(c.categoryId); setOpen(false); }} />
      </Sheet>
    </>
  );
}

function ActionEditor({ action, onChange, onRemove }: {
  action: RuleAction; onChange: (a: RuleAction) => void; onRemove: () => void;
}) {
  const data = useData();
  const sources = useMemo(() => sourcesFromSettings(data.settings), [data]);
  switch (action.kind) {
    case "category":
      return (
        <RowShell title="Set category" onRemove={onRemove}>
          <CatButton label="Category to set" categoryId={action.categoryId} onPick={(id) => onChange({ ...action, categoryId: id })} />
        </RowShell>
      );
    case "rename":
      return (
        <RowShell title="Rename the shop" onRemove={onRemove}>
          <input aria-label="New shop name" className={inputCls} value={action.newName}
            placeholder="The name to show" onChange={(e) => onChange({ ...action, newName: e.target.value })} />
          <p className="t-body-sm text-on-surface-muted">The bank's own text is always kept.</p>
        </RowShell>
      );
    case "labels":
      return (
        <RowShell title="Add labels" onRemove={onRemove}>
          <input aria-label="Labels to add" className={inputCls} value={action.labels.join(", ")}
            placeholder="Labels, separated by commas"
            onChange={(e) => onChange({ ...action, labels: e.target.value.split(",").map((v) => v.trim()).filter(Boolean) })} />
        </RowShell>
      );
    case "note":
      return (
        <RowShell title="Add a note" onRemove={onRemove}>
          <input aria-label="Note to add" className={inputCls} value={action.noteText}
            placeholder="Added after any note already there"
            onChange={(e) => onChange({ ...action, noteText: e.target.value })} />
          <p className="t-body-sm text-on-surface-muted">Never replaces a note a person wrote.</p>
        </RowShell>
      );
    case "split_pct": {
      const sum = action.parts.reduce((s, p) => s + p.pct, 0);
      return (
        <RowShell title="Split by percentage" onRemove={onRemove}>
          {action.parts.map((p, i) => (
            <div key={i} className="flex items-center gap-2">
              <CatButton label={`Part ${i + 1} category`} categoryId={p.categoryId}
                onPick={(id) => onChange({ ...action, parts: action.parts.map((x, j) => (j === i ? { ...x, categoryId: id } : x)) })} />
              <input aria-label={`Part ${i + 1} percent`} type="number" className={`${inputCls} num w-20`}
                value={p.pct || ""} onChange={(e) => onChange({ ...action, parts: action.parts.map((x, j) => (j === i ? { ...x, pct: Number(e.target.value) || 0 } : x)) })} />
              <span className="text-on-surface-muted">%</span>
              {action.parts.length > 2 && (
                <button type="button" aria-label={`Remove part ${i + 1}`} className="flex size-9 items-center justify-center rounded-full text-on-surface-muted"
                  onClick={() => onChange({ ...action, parts: action.parts.filter((_, j) => j !== i) })}>
                  <X size={16} aria-hidden />
                </button>
              )}
            </div>
          ))}
          <div className="flex items-center justify-between">
            <Button onClick={() => onChange({ ...action, parts: [...action.parts, { categoryId: "", pct: 0 }] })}>Add a part</Button>
            <span className={sum === 100 ? "t-label text-primary" : "t-label text-[var(--over)]"}>
              {sum === 100 ? "Adds up to 100%" : `Adds up to ${sum}% — needs 100%`}
            </span>
          </div>
          <p className="t-body-sm text-on-surface-muted">Cents always add up to the purchase exactly.</p>
        </RowShell>
      );
    }
    case "split_fixed":
      return (
        <RowShell title="Split by amount" onRemove={onRemove}>
          {action.parts.map((p, i) => (
            <div key={i} className="flex items-center gap-2">
              <CatButton label={`Part ${i + 1} category`} categoryId={p.categoryId}
                onPick={(id) => onChange({ ...action, parts: action.parts.map((x, j) => (j === i ? { ...x, categoryId: id } : x)) })} />
              <div className="w-28">
                <AmtInput ariaLabel={`Part ${i + 1} amount`} cents={p.cents}
                  onCents={(c) => onChange({ ...action, parts: action.parts.map((x, j) => (j === i ? { ...x, cents: c } : x)) })} />
              </div>
              {action.parts.length > 1 && (
                <button type="button" aria-label={`Remove part ${i + 1}`} className="flex size-9 items-center justify-center rounded-full text-on-surface-muted"
                  onClick={() => onChange({ ...action, parts: action.parts.filter((_, j) => j !== i) })}>
                  <X size={16} aria-hidden />
                </button>
              )}
            </div>
          ))}
          <Button onClick={() => onChange({ ...action, parts: [...action.parts, { categoryId: "", cents: 0 }] })}>Add a part</Button>
          <div className="flex items-center gap-2">
            <span className="text-on-surface-muted">…and the rest goes to</span>
            <CatButton label="Category for the rest" categoryId={action.restCategoryId} onPick={(id) => onChange({ ...action, restCategoryId: id })} />
          </div>
          <p className="t-body-sm text-on-surface-muted">If a fixed part is larger than the purchase, nothing is split — the purchase goes to Review instead.</p>
        </RowShell>
      );
    case "transfer":
      return <RowShell title="Mark as transfer" onRemove={onRemove}><p className="t-body-sm text-on-surface-muted">Files it under the transfer category, so it never counts as spending or income.</p></RowShell>;
    case "goal":
      return (
        <RowShell title="Count toward a goal" onRemove={onRemove}>
          <select aria-label="Goal" className={selectCls} value={action.goalId}
            onChange={(e) => onChange({ ...action, goalId: e.target.value })}>
            <option value="">Pick a goal…</option>
            {data.goals.filter((g) => g.active).map((g) => <option key={g.goalId} value={g.goalId}>{g.name}</option>)}
          </select>
          <div className="flex items-center gap-2">
            <select aria-label="How much counts" className={selectCls} value={action.mode}
              onChange={(e) => onChange({ ...action, mode: e.target.value as "amount" | "pct" })}>
              <option value="amount">A fixed amount</option>
              <option value="pct">A percentage</option>
            </select>
            {action.mode === "amount"
              ? <div className="w-32"><AmtInput ariaLabel="Amount that counts" cents={action.cents} onCents={(c) => onChange({ ...action, cents: c })} /></div>
              : (
                <label className="flex items-center gap-2">
                  <input aria-label="Percent that counts" type="number" className={`${inputCls} num w-20`}
                    value={action.pct || ""} onChange={(e) => onChange({ ...action, pct: Math.max(0, Math.min(100, Number(e.target.value) || 0)) })} />
                  <span className="text-on-surface-muted">%</span>
                </label>
              )}
          </div>
          <p className="t-body-sm text-on-surface-muted">A purchase is never counted toward a goal twice.</p>
        </RowShell>
      );
    case "income":
      return (
        <RowShell title="Mark as income" onRemove={onRemove}>
          <select aria-label="Pay source" className={selectCls} value={action.sourceName}
            onChange={(e) => {
              const s = sources.find((x) => x.name === e.target.value);
              onChange({ ...action, sourceName: e.target.value, sourceId: s?.id ?? "" });
            }}>
            <option value="">Pick a pay source…</option>
            {sources.map((s) => <option key={s.id} value={s.name}>{s.name}</option>)}
            {sources.length === 0 && data.categories.filter((c) => c.type === "income").map((c) => (
              <option key={c.categoryId} value={c.name}>{c.name}</option>
            ))}
          </select>
          <p className="t-body-sm text-on-surface-muted">Files it under that source's income category, so the paycheck matching counts it.</p>
        </RowShell>
      );
    case "bill":
      return (
        <RowShell title="Link to a recurring charge" onRemove={onRemove}>
          <select aria-label="Recurring charge" className={selectCls} value={action.recurringId}
            onChange={(e) => onChange({ ...action, recurringId: e.target.value })}>
            <option value="">Pick a recurring charge…</option>
            {data.recurring.filter((r) => r.status !== "dismissed").map((r) => (
              <option key={r.recurringId} value={r.recurringId}>{r.merchant}</option>
            ))}
          </select>
        </RowShell>
      );
    case "exclude":
      return <RowShell title="Leave out of the budget" onRemove={onRemove}><p className="t-body-sm text-on-surface-muted">The purchase stays in the account but never counts against a category.</p></RowShell>;
    case "reviewed":
      return <RowShell title="Mark as reviewed" onRemove={onRemove}><p className="t-body-sm text-on-surface-muted">Clears it from Review without a person looking.</p></RowShell>;
    case "ask":
      return <RowShell title="Always ask me" onRemove={onRemove}><p className="t-body-sm text-on-surface-muted">Sends it to Review every time, even when the rest of the rule files it.</p></RowShell>;
  }
}

// ---------------------------------------------------------------------------
// The builder
// ---------------------------------------------------------------------------

const COND_KINDS: { id: string; label: string; make: () => RuleCondition }[] = [
  { id: "merchant", label: "Shop name", make: () => ({ kind: "merchant", op: "contains", values: [] }) },
  { id: "statement", label: "Bank text", make: () => ({ kind: "statement", op: "contains", values: [] }) },
  { id: "amount", label: "Amount", make: () => ({ kind: "amount", op: "eq", cents: 0, cents2: 0, pct: 0 }) },
  { id: "direction", label: "Direction", make: () => ({ kind: "direction", dir: "out" }) },
  { id: "account", label: "Account", make: () => ({ kind: "account", op: "one_of", accountIds: [], accountNames: [] }) },
  { id: "other_account", label: "The other account", make: () => ({ kind: "other_account", accountIds: [], last4: [] }) },
  { id: "day_of_month", label: "Day of the month", make: () => ({ kind: "day_of_month", fromDay: 1, toDay: 31 }) },
  { id: "weekday", label: "Day of the week", make: () => ({ kind: "weekday", days: [] }) },
  { id: "months", label: "Months of the year", make: () => ({ kind: "months", months: [] }) },
  { id: "category", label: "Category now", make: () => ({ kind: "category", categoryIds: [], none: false }) },
  { id: "group", label: "Group", make: () => ({ kind: "group", groupIds: [] }) },
  { id: "label", label: "Label", make: () => ({ kind: "label", labels: [] }) },
  { id: "owner", label: "Whose account", make: () => ({ kind: "owner", owners: [] }) },
];

const ACTION_KINDS: { id: string; label: string; make: () => RuleAction }[] = [
  { id: "category", label: "Set category", make: () => ({ kind: "category", categoryId: "" }) },
  { id: "rename", label: "Rename the shop", make: () => ({ kind: "rename", newName: "" }) },
  { id: "labels", label: "Add labels", make: () => ({ kind: "labels", labels: [] }) },
  { id: "note", label: "Add a note", make: () => ({ kind: "note", noteText: "" }) },
  { id: "split_pct", label: "Split by percentage", make: () => ({ kind: "split_pct", parts: [{ categoryId: "", pct: 50 }, { categoryId: "", pct: 50 }] }) },
  { id: "split_fixed", label: "Split by amount", make: () => ({ kind: "split_fixed", parts: [{ categoryId: "", cents: 0 }], restCategoryId: "" }) },
  { id: "transfer", label: "Mark as transfer", make: () => ({ kind: "transfer" }) },
  { id: "goal", label: "Count toward a goal", make: () => ({ kind: "goal", goalId: "", mode: "amount", cents: 0, pct: 0 }) },
  { id: "income", label: "Mark as income", make: () => ({ kind: "income", sourceId: "", sourceName: "" }) },
  { id: "bill", label: "Link to a recurring charge", make: () => ({ kind: "bill", recurringId: "" }) },
  { id: "exclude", label: "Leave out of the budget", make: () => ({ kind: "exclude" }) },
  { id: "reviewed", label: "Mark as reviewed", make: () => ({ kind: "reviewed" }) },
  { id: "ask", label: "Always ask me", make: () => ({ kind: "ask" }) },
];

function RuleBuilder({ initial, onDone }: { initial: Draft; onDone: () => void }) {
  const data = useData();
  const act = useAct();
  const { today } = useMonth();
  const [draft, setDraft] = useState<Draft>(initial);
  const [condPicker, setCondPicker] = useState(false);
  const [actionPicker, setActionPicker] = useState(false);
  const [seeAll, setSeeAll] = useState(false);
  const [error, setError] = useState("");
  // C124: "Put this rule above it" — the rule this draft will be
  // saved directly above, chosen from the preview's blocker.
  const [aboveId, setAboveId] = useState("");

  const names = ruleNamesFromData(data);
  const ctx = ruleContextFromData(data);
  const draftDef = defFromDraft(draft);
  const sentence = ruleSentence(draftDef, names);
  const existing = data.rules.find((r) => r.ruleId === draft.id);
  const myPriority = existing?.priority ?? Math.max(0, ...data.rules.map((r) => r.priority)) + 1;
  const otherDefs = ruleDefsFromData(data).filter((d) => d.ruleId !== draft.id);
  // With "put above" chosen, the draft takes its place in the order
  // at once, so the preview and the warnings tell the new truth.
  const allDefs = (() => {
    const at = aboveId ? otherDefs.findIndex((d) => d.ruleId === aboveId) : -1;
    const list = at >= 0
      ? [...otherDefs.slice(0, at), { ...draftDef, priority: 0 }, ...otherDefs.slice(at)]
      : [...otherDefs, { ...draftDef, priority: myPriority }].sort((a, b) => a.priority - b.priority);
    // Renumbered in order, so the engine's priority sort keeps
    // exactly this running order (the draft ahead of its blocker
    // when "put above" is chosen).
    return list.map((d, i) => ({ ...d, priority: i + 1 }));
  })();
  const draftPriority = allDefs.find((d) => d.ruleId === draftDef.ruleId)?.priority ?? myPriority;

  const full = previewRules(data, allDefs);
  const deciders = (o: (typeof full.changes)[number]["outcome"]): Set<string> => new Set([
    o.categoryRuleId, o.renameRuleId, o.noteRuleId, o.split?.ruleId, o.transferRuleId, o.goal?.ruleId,
    o.income?.ruleId, o.billRuleId, o.excludeRuleId, o.reviewedRuleId, o.askRuleId, ...o.labelRuleIds,
  ].filter((x): x is string => typeof x === "string" && x !== ""));
  const myChanges = full.changes.filter((c) => deciders(c.outcome).has(draftDef.ruleId));
  const matched = ruleMatchCount(data, draftDef);
  const main = mainCurrencyOf(data);
  const acctCurrency = new Map(data.accounts.map((a) => [a.accountId, a.currency || main]));
  const myTotal = myChanges.reduce((s, c) => {
    const converted = previewConverted(data, c.txn, acctCurrency, main);
    return s + converted;
  }, 0);
  const purchases = candidateTxns(data).map((t) => rulePurchaseFromTxn(data, t));
  const handSet = purchases.filter((p) => p.categoryManual && p.categoryId !== "" && ruleMatches(draftDef, p)).length;
  const warnings = ruleWarnings({ ...draftDef, priority: draftPriority }, allDefs, purchases, ctx);

  // C124: WHY nothing will change, when a rule above is the reason.
  // The matched purchases are run through the whole set (this draft
  // in its place); the category decider on them names the blocker
  // and the category it sets. "Already look the way this rule would
  // leave them" hid exactly this.
  const catAction = draft.actions.find((a) => a.kind === "category");
  const blocker = (() => {
    if (!catAction || catAction.kind !== "category" || !catAction.categoryId || myChanges.length > 0) return null;
    const counts = new Map<string, number>();
    for (const t of candidateTxns(data)) {
      const p = rulePurchaseFromTxn(data, t);
      if (!ruleMatches(draftDef, p)) continue;
      const outcome = applyRules(allDefs, p, ctx);
      const decider = outcome.categoryRuleId;
      if (decider && decider !== draftDef.ruleId && outcome.categoryId && outcome.categoryId !== catAction.categoryId) {
        counts.set(decider, (counts.get(decider) ?? 0) + 1);
      }
    }
    const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
    if (!top) return null;
    const def = allDefs.find((d) => d.ruleId === top[0]);
    if (!def) return null;
    const itsCat = def.actions.find((a) => a.kind === "category");
    return {
      ruleId: def.ruleId,
      categoryName: itsCat && itsCat.kind === "category" ? names.category(itsCat.categoryId) : "another category",
    };
  })();

  // C124: what still keeps this rule from being complete — Save
  // stays off until there is nothing here, and the line says what
  // is missing ("Pick a category", not a paused-rule warning about
  // a category that was never picked).
  const saveProblem = ((): string => {
    if (draft.actions.length === 0) return "Add at least one action — a rule has to do something.";
    for (const a of draft.actions) {
      if (a.kind === "category" && !a.categoryId) return "Pick a category.";
      if (a.kind === "rename" && !a.newName.trim()) return "Type the new shop name, or remove that action.";
      if (a.kind === "split_pct") {
        if (a.parts.some((p) => !p.categoryId)) return "Pick a category for every part of the split.";
        if (Math.abs(a.parts.reduce((s, p) => s + p.pct, 0) - 100) > 0.001) return "The split percentages have to add up to 100.";
      }
      if (a.kind === "split_fixed" && (a.parts.some((p) => !p.categoryId) || !a.restCategoryId)) {
        return "Pick a category for every part of the split, and one for the rest.";
      }
      if (a.kind === "goal" && !a.goalId) return "Pick the goal, or remove that action.";
      if (a.kind === "income" && !a.sourceName) return "Pick the pay source, or remove that action.";
      if (a.kind === "bill" && !a.recurringId) return "Pick the recurring charge, or remove that action.";
    }
    return "";
  })();
  // The "paused: its category is gone" warning is for a category
  // that was picked and later deleted — never for one not picked
  // yet (that is saveProblem's "Pick a category" above).
  const unpicked = draft.actions.some((a) =>
    (a.kind === "category" && !a.categoryId)
    || ((a.kind === "split_pct" || a.kind === "split_fixed") && a.parts.some((p) => !p.categoryId))
    || (a.kind === "split_fixed" && !a.restCategoryId)
    || (a.kind === "goal" && !a.goalId)
    || (a.kind === "bill" && !a.recurringId));
  // C126: when the preview's blocker line shows ("0 will change,
  // because a rule above sets X first", with "Put this rule above
  // it"), the shadow warning underneath said the same thing a second
  // time — one message, not two. The warning stays in the rules
  // list, where there is no blocker line.
  const blockerShown = myChanges.length === 0 && matched > 0 && blocker !== null;
  const shownWarnings = (unpicked ? warnings.filter((w) => !w.startsWith("This rule is paused")) : warnings)
    .filter((w) => !(blockerShown && w.startsWith("A rule above fits everything this one fits")));
  const owners = [...new Set(data.accounts.map((a) => a.owner).filter(Boolean))];

  const setCond = (i: number, cond: RuleCondition) =>
    setDraft((d) => ({ ...d, conds: d.conds.map((c, j) => (j === i ? { ...c, cond } : c)) }));
  const setAction = (i: number, action: RuleAction) =>
    setDraft((d) => ({ ...d, actions: d.actions.map((a, j) => (j === i ? action : a)) }));

  /** The running order with this rule directly above `aboveId`
   *  (C124), over a set of rule rows as they stand. */
  const orderAbove = (rows: { ruleId: string; priority: number }[], myId: string): string[] | null => {
    if (!aboveId) return null;
    const ids = [...rows].sort((a, b) => a.priority - b.priority).map((r) => r.ruleId).filter((id) => id !== myId);
    const at = ids.indexOf(aboveId);
    if (at < 0) return null;
    ids.splice(at, 0, myId);
    return ids;
  };

  const save = async () => {
    if (saveProblem) { setError(saveProblem); return; }
    const { conditionsJson, actionsJson } = serializeRule(draftDef);
    const name = sentence.slice(0, 120);
    const catAction = draft.actions.find((a) => a.kind === "category");
    const row = {
      ruleId: draft.id || `local_${Date.now()}`,
      priority: myPriority,
      name, matchType: "", matchValue: "", accountScope: "", amountCondition: "",
      actionCategory: catAction && catAction.kind === "category" ? names.category(catAction.categoryId) : "",
      source: "user", active: draft.active, conditionsJson, actionsJson, sentence,
    };
    const r = await act(
      async () => {
        // C126: "Put this rule above it" rides in the save itself
        // (aboveId) — the server saves, reorders and applies as ONE
        // action, so the toast's one Undo takes back all three. (In
        // the demo this run function never executes; the optimistic
        // patch below does the same three things locally.)
        return api.saveRuleV2({
          id: draft.id, name, conditionsJson, actionsJson, active: draft.active,
          applyToPast: draft.applyToPast, includeClosedMonths: draft.includeClosedMonths,
          aboveId,
        });
      },
      {
        undoToast: draft.applyToPast ? "Rule saved, and applied to past purchases." : "Rule saved.",
        optimistic: (d) => {
          let nd = patchRuleUpsert(d, row);
          const ids = orderAbove(nd.rules, row.ruleId);
          if (ids) nd = patchRuleReorder(nd, ids);
          return draft.applyToPast ? patchApplyPreview(nd, ruleDefsFromData(nd), draft.includeClosedMonths) : nd;
        },
      },
    );
    if (r) onDone();
  };

  return (
    <>
      <PageHeader onBack={onDone} backLabel="Rules">{draft.id ? "Edit rule" : "New rule"}</PageHeader>
      <p className="t-headline-md mt-3 text-on-surface">{sentence}</p>

      <section className="card mt-4 p-4 min-[900px]:p-5" aria-label="When">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="t-title">When</h2>
          <div className="flex rounded-control border border-outline p-0.5" role="group" aria-label="How the conditions combine">
            {(["all", "any"] as const).map((c) => (
              <button key={c} type="button" aria-pressed={draft.combine === c}
                className={`min-h-9 rounded-[6px] px-3 ${draft.combine === c ? "bg-primary font-semibold text-white" : ""}`}
                onClick={() => setDraft((d) => ({ ...d, combine: c }))}>
                {c === "all" ? "All of these" : "Any of these"}
              </button>
            ))}
          </div>
        </div>
        {draft.conds.map((c, i) => (
          <div key={i}>
            {/* C124: no On switch on a condition — a row in the list
                is on, and removing it is the × on its editor. The
                switch stays only for a "Make a rule from this"
                prefill, whose extra rows arrive filled in but off. */}
            {draft.fromPrefill && (
              <div className="mt-2 flex items-center justify-between">
                <span className="t-body-sm text-on-surface-muted">
                  {c.on ? "On" : "Off — filled in, but not used"}
                </span>
                <Switch label={`Use condition ${i + 1}`} checked={c.on}
                  onChange={(v) => setDraft((d) => ({ ...d, conds: d.conds.map((x, j) => (j === i ? { ...x, on: v } : x)) }))} />
              </div>
            )}
            {c.on
              ? <CondEditor cond={c.cond} onChange={(cond) => setCond(i, cond)} onRemove={() => setDraft((d) => ({ ...d, conds: d.conds.filter((_, j) => j !== i) }))} />
              : <p className="border-b border-[var(--rule)] py-2 text-on-surface-muted">{condSummary(c.cond, names)}</p>}
          </div>
        ))}
        {/* C124: the date range is one of the conditions — a row in
            this list, added from the same picker, removed with its
            own × (which clears the dates). */}
        {(draft.datesOn || draft.startsOn || draft.endsOn) && (
          <RowShell title="Date range" onRemove={() => setDraft((d) => ({ ...d, startsOn: "", endsOn: "", datesOn: false }))}>
            <div className="flex flex-wrap items-center gap-2">
              <input aria-label="Rule starts on" type="date" className={`${inputCls} w-44`} value={draft.startsOn}
                onChange={(e) => setDraft((d) => ({ ...d, startsOn: e.target.value }))} />
              <span className="text-on-surface-muted">to</span>
              <input aria-label="Rule ends on" type="date" className={`${inputCls} w-44`} value={draft.endsOn}
                onChange={(e) => setDraft((d) => ({ ...d, endsOn: e.target.value }))} />
            </div>
            <p className="t-body-sm text-on-surface-muted">Only purchases in this stretch. Either end can be left empty.</p>
          </RowShell>
        )}
        <Button className="mt-3" onClick={() => setCondPicker(true)}>
          <Plus size={16} aria-hidden /> Add a condition
        </Button>
      </section>

      <section className="card mt-4 p-4 min-[900px]:p-5" aria-label="Then">
        <h2 className="t-title">Then</h2>
        {draft.actions.map((a, i) => (
          <ActionEditor key={i} action={a} onChange={(x) => setAction(i, x)}
            onRemove={() => setDraft((d) => ({ ...d, actions: d.actions.filter((_, j) => j !== i) }))} />
        ))}
        <Button className="mt-3" onClick={() => setActionPicker(true)}>
          <Plus size={16} aria-hidden /> Add an action
        </Button>
        <p className="t-body-sm mt-3 text-on-surface-muted">
          When two rules disagree, the upper one wins. A rule never changes a category you set by hand.
        </p>
      </section>

      <section className="card mt-4 p-4 min-[900px]:p-5" aria-label="What will change">
        <h2 className="t-title">What will change</h2>
        <p className="mt-1">
          <span className="font-semibold">{matched} purchase{matched === 1 ? "" : "s"} match</span>
          {myChanges.length > 0 && <>, {formatCcy(myTotal, main, { cents: true })} in total</>}
        </p>
        <ul className="mt-2">
          {(seeAll ? myChanges : myChanges.slice(0, 5)).map((c) => (
            <li key={c.txn.txnId} className="flex min-h-12 items-start justify-between gap-3 border-b border-[var(--rule)] py-2">
              <span className="min-w-0">
                <span className="block truncate font-semibold">{c.txn.merchant}</span>
                <span className="block text-sm text-on-surface-muted">
                  {whenText(c.txn.date, today)} · {c.lines.join("; ")}
                </span>
              </span>
              <span className="num shrink-0">{formatMoney(toCents(c.txn.amount), { cents: true })}</span>
            </li>
          ))}
        </ul>
        {myChanges.length > 5 && (
          <Button onClick={() => setSeeAll((v) => !v)}>{seeAll ? "See fewer" : `See all ${myChanges.length}`}</Button>
        )}
        {myChanges.length === 0 && matched > 0 && blocker && (
          <div className="mt-2 flex flex-col items-start gap-2">
            <p className="t-body-sm text-on-surface">
              {matched} match. 0 will change, because a rule above sets {blocker.categoryName} first.
            </p>
            {aboveId === blocker.ruleId ? (
              <p className="t-body-sm text-on-surface-muted">This rule will be saved above that one — the preview above already counts it there.</p>
            ) : (
              <Button onClick={() => setAboveId(blocker.ruleId)}>Put this rule above it</Button>
            )}
          </div>
        )}
        {myChanges.length === 0 && matched > 0 && !blocker && (
          <p className="t-body-sm text-on-surface-muted">Those purchases already look the way this rule would leave them.</p>
        )}
        {handSet > 0 && (
          <p className="mt-2 text-on-surface-muted">
            {handSet} of them {handSet === 1 ? "was" : "were"} sorted by you by hand. They will stay as they are.
          </p>
        )}
        {shownWarnings.length > 0 && (
          <ul className="mt-3 flex flex-col gap-1.5">
            {shownWarnings.map((w) => (
              <li key={w} className="rounded-control bg-warning-container px-3 py-2 text-on-warning-container" role="status">{w}</li>
            ))}
          </ul>
        )}
        <div className="mt-4 flex flex-col gap-2">
          <label className="flex min-h-11 items-center gap-2">
            <input type="radio" name="apply-scope" className="size-5" checked={!draft.applyToPast}
              onChange={() => setDraft((d) => ({ ...d, applyToPast: false }))} />
            <span><span className="font-semibold">New purchases only</span> — the rule files what arrives from now on</span>
          </label>
          <label className="flex min-h-11 items-center gap-2">
            <input type="radio" name="apply-scope" className="size-5" checked={draft.applyToPast}
              onChange={() => setDraft((d) => ({ ...d, applyToPast: true }))} />
            <span><span className="font-semibold">Also these past purchases</span> — one step you can undo</span>
          </label>
          {draft.applyToPast && (
            <label className="ml-7 flex min-h-11 items-center gap-2">
              <input type="checkbox" className="size-5" checked={draft.includeClosedMonths}
                onChange={(e) => setDraft((d) => ({ ...d, includeClosedMonths: e.target.checked }))} />
              <span>Include closed months</span>
            </label>
          )}
        </div>
      </section>

      {error && <p role="alert" className="mt-3 text-[var(--over)]">{error}</p>}
      {/* C124: Save stays off until the rule is complete, and the
          line above it says what is missing. */}
      {saveProblem && <p className="t-body-sm mt-3 text-on-surface-muted">{saveProblem}</p>}
      <div className="mt-4 flex items-center gap-3 pb-safe">
        <PrimaryButton className="min-h-11 flex-1" disabled={saveProblem !== ""} onClick={() => void save()}>Save rule</PrimaryButton>
        <OutlineButton className="min-h-11" onClick={onDone}>Cancel</OutlineButton>
      </div>

      <Sheet title="Add a condition" open={condPicker} onClose={() => setCondPicker(false)}>
        <ul>
          {COND_KINDS.filter((k) => k.id !== "owner" || owners.length > 1).map((k) => (
            <li key={k.id}>
              <button type="button" className="flex min-h-12 w-full items-center text-left font-semibold"
                onClick={() => { setDraft((d) => ({ ...d, conds: [...d.conds, { on: true, cond: k.make() }] })); setCondPicker(false); }}>
                {k.label}
              </button>
            </li>
          ))}
          {!(draft.datesOn || draft.startsOn || draft.endsOn) && (
            <li>
              <button type="button" className="flex min-h-12 w-full items-center text-left font-semibold"
                onClick={() => { setDraft((d) => ({ ...d, datesOn: true })); setCondPicker(false); }}>
                Date range
              </button>
            </li>
          )}
        </ul>
      </Sheet>
      <Sheet title="Add an action" open={actionPicker} onClose={() => setActionPicker(false)}>
        <ul>
          {ACTION_KINDS.map((k) => (
            <li key={k.id}>
              <button type="button" className="flex min-h-12 w-full items-center text-left font-semibold"
                onClick={() => { setDraft((d) => ({ ...d, actions: [...d.actions, k.make()] })); setActionPicker(false); }}>
                {k.label}
              </button>
            </li>
          ))}
        </ul>
      </Sheet>
    </>
  );
}

function condSummary(cond: RuleCondition, names: ReturnType<typeof ruleNamesFromData>): string {
  return conditionSentence(cond, names);
}

function previewConverted(data: AppData, txn: AppData["transactions"][number], acctCurrency: Map<string, string>, main: string): number {
  const cents = Math.abs(toCents(txn.amount));
  return convertCents(data, cents, acctCurrency.get(txn.accountId) ?? main, txn.month) ?? cents;
}

// ---------------------------------------------------------------------------
// The list
// ---------------------------------------------------------------------------

function exampleDrafts(data: AppData): { label: string; draft: Draft }[] {
  const out: { label: string; draft: Draft }[] = [];
  const catByName = (n: string) => data.categories.find((c) => c.active && normText(c.name) === normText(n));
  const subs = catByName("Subscriptions");
  if (subs) {
    out.push({
      label: "If the shop contains Amazon, set Subscriptions",
      draft: {
        ...blankDraft(),
        conds: [{ on: true, cond: { kind: "merchant", op: "contains", values: ["Amazon"] } }],
        actions: [{ kind: "category", categoryId: subs.categoryId }],
      },
    });
  }
  const sources = sourcesFromSettings(data.settings);
  const firstSource = sources[0];
  if (firstSource) {
    out.push({
      label: `If money comes in and the bank text contains PAYROLL, count it as pay from ${firstSource.name}`,
      draft: {
        ...blankDraft(),
        conds: [
          { on: true, cond: { kind: "direction", dir: "in" } },
          { on: true, cond: { kind: "statement", op: "contains", values: ["PAYROLL"] } },
        ],
        actions: [{ kind: "income", sourceId: firstSource.id, sourceName: firstSource.name }],
      },
    });
  }
  const rent = catByName("Rent");
  if (rent) {
    out.push({
      label: "If the amount is exactly the rent on days 1 to 5, set Rent",
      draft: {
        ...blankDraft(),
        conds: [
          { on: true, cond: { kind: "amount", op: "eq", cents: 0, cents2: 0, pct: 0 } },
          { on: true, cond: { kind: "day_of_month", fromDay: 1, toDay: 5 } },
        ],
        actions: [{ kind: "category", categoryId: rent.categoryId }],
      },
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Learned (C87): the habits — shops the app files on its own, from how
// the household has filed them before. Each habit carries the three
// controls: Change (a different usual category, rewritten in place),
// Forget (the habit is cleared and the shop stops filing itself) and
// Make it a rule (the habit is promoted into the rules list and the
// learned mapping is cleared — one source of truth).
// ---------------------------------------------------------------------------

function LearnedTab() {
  const data = useData();
  const act = useAct();
  const habits = learnedHabits(data);
  const [changing, setChanging] = useState<string | null>(null);
  const names = ruleNamesFromData(data);

  const change = (merchant: string, categoryId: string) => {
    const cat = data.categories.find((c) => c.categoryId === categoryId);
    if (!cat) return;
    void act(() => api.saveMerchantDefault({ merchant, categoryId }), {
      toast: `${merchant} will be filed under ${cat.name}.`,
      optimistic: (d) => patchMerchantDefault(d, merchant, cat.name),
    }).then((r) => { if (r) setChanging(null); });
  };
  const forget = (merchant: string) => {
    void act(() => api.forgetMerchant({ merchant }), {
      undoToast: `${merchant} won't file itself anymore.`,
      optimistic: (d) => patchMerchantForget(d, merchant),
    });
  };
  const makeRule = (merchant: string, categoryName: string) => {
    const cat = data.categories.find((c) => c.name === categoryName);
    if (!cat) return;
    const def: RuleDef = {
      ruleId: "draft", name: "", priority: 0, active: true, combine: "all", startsOn: "", endsOn: "",
      conditions: [{ kind: "merchant", op: "contains", values: [merchant] }],
      actions: [{ kind: "category", categoryId: cat.categoryId }], sentence: "", legacy: false,
    };
    const { conditionsJson, actionsJson } = serializeRule(def);
    const sentence = ruleSentence(def, names);
    const row = {
      ruleId: `local_${Date.now()}`,
      priority: Math.max(0, ...data.rules.map((r) => r.priority)) + 1,
      name: sentence.slice(0, 120), matchType: "", matchValue: "", accountScope: "", amountCondition: "",
      actionCategory: cat.name, source: "user", active: true, conditionsJson, actionsJson, sentence,
    };
    void act(() => api.promoteMerchantToRule({ merchant, categoryId: cat.categoryId }), {
      undoToast: `${merchant} is a rule now — it files under ${cat.name}.`,
      optimistic: (d) => patchPromoteMerchant(d, merchant, row),
    });
  };

  return (
    <>
      <p className="mt-3 text-on-surface-muted">
        These are the shops the app files on its own, from how you&apos;ve filed them before. Your rules always
        win — a habit files a purchase only when no rule of yours matches.
      </p>
      {habits.length === 0 ? (
        <EmptyState
          title="Nothing learned yet."
          body="When a shop is filed the same way again and again, the app starts filing it that way on its own — and it shows up here, where you stay in charge of it."
        />
      ) : (
        <section className="card mt-4 p-4 min-[900px]:p-5" aria-label="Learned habits">
          <ul>
            {habits.map((m) => (
              <li key={m.merchant} className="border-b border-[var(--rule)] py-3 first:pt-0 last:border-b-0 last:pb-0">
                <div className="flex items-center gap-3">
                  <ShopCircle name={m.merchant} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-semibold">{m.merchant}</span>
                    <span className="block text-sm text-on-surface-muted">
                      Files under <span className="font-semibold text-on-surface">{m.defaultCategory}</span>
                      {m.totalTxns > 0 && (
                        <> · {m.totalTxns} purchase{m.totalTxns === 1 ? "" : "s"}
                          {m.defaultShare > 0 && <>, {Math.round(m.defaultShare * 100)}% filed this way</>}
                        </>
                      )}
                    </span>
                  </span>
                </div>
                <div className="mt-2 flex flex-wrap gap-2">
                  <OutlineButton onClick={() => setChanging(m.merchant)}>Change</OutlineButton>
                  <OutlineButton onClick={() => makeRule(m.merchant, m.defaultCategory)}>Make it a rule</OutlineButton>
                  <OutlineButton onClick={() => forget(m.merchant)}>Forget</OutlineButton>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
      <Sheet title={changing ? `File ${changing} under…` : "Change"} open={changing !== null} onClose={() => setChanging(null)}>
        {changing && (
          <CategoryPicker
            value={data.categories.find((c) => c.name === habits.find((h) => h.merchant === changing)?.defaultCategory)?.categoryId ?? null}
            onPick={(c) => change(changing, c.categoryId)}
          />
        )}
      </Sheet>
    </>
  );
}

export function RulesScreen() {
  const data = useData();
  const nav = useNav();
  const act = useAct();
  const [building, setBuilding] = useState<Draft | null>(null);
  const [menuFor, setMenuFor] = useState<RuleDef | null>(null);
  const [tab, setTab] = useState<"yours" | "learned">("yours");
  const [query, setQuery] = useState("");
  const [order, setOrder] = useState<string[] | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);

  // C125: while a rule is being dragged, page swipes are blocked.
  useEffect(() => {
    if (!dragId) return;
    document.body.dataset.rulesDragging = "true";
    return () => { delete document.body.dataset.rulesDragging; };
  }, [dragId]);

  useEffect(() => {
    if (pendingPrefill) {
      const p = pendingPrefill;
      pendingPrefill = null;
      setBuilding({ ...blankDraft(), conds: p.conditions, actions: p.actions, fromPrefill: true });
      return;
    }
    if (pendingEditId) {
      const id = pendingEditId;
      pendingEditId = null;
      const def = ruleDefsFromData(data).find((d) => d.ruleId === id);
      if (def) setBuilding(draftFromDef(def));
    }
    // Runs once on mount; the handoffs are one-shot module values.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const defs = useMemo(() => ruleDefsFromData(data), [data]);
  const ctx = useMemo(() => ruleContextFromData(data), [data]);
  const purchases = useMemo(() => candidateTxns(data).map((t) => rulePurchaseFromTxn(data, t)), [data]);
  const usage = useMemo(() => ruleUsageCounts(data, defs), [data, defs]);
  const warningsById = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const def of defs) map.set(def.ruleId, ruleWarnings(def, defs, purchases, ctx));
    return map;
  }, [defs, purchases, ctx]);

  if (building) {
    return <RuleBuilder initial={building} onDone={() => setBuilding(null)} />;
  }

  const byId = new Map(defs.map((d) => [d.ruleId, d]));
  const display = (order ?? defs.map((d) => d.ruleId))
    .map((id) => byId.get(id))
    .filter((d): d is RuleDef => d !== undefined)
    .filter((d) => {
      const q = normText(query);
      return !q || normText(sentenceFor(data, d)).includes(q) || normText(d.name).includes(q);
    });
  const searching = query.trim() !== "";

  const commitOrder = (ids: string[]) => {
    setOrder(null);
    void act(() => api.reorderRules({ ids }), {
      toast: "Order saved.",
      optimistic: (d) => patchRuleReorder(d, ids),
    });
  };
  const move = (id: string, dir: "up" | "down") => {
    // One step per tap, one undo step each; a drag commits the whole
    // new order through reorderRules instead.
    void act(() => api.moveRule({ id, dir }), {
      toast: "Order saved.",
      optimistic: (d) => patchRuleMove(d, id, dir),
    });
  };
  const onDragEnterRow = (id: string) => {
    if (!dragId || dragId === id) return;
    const ids = order ?? defs.map((d) => d.ruleId);
    const from = ids.indexOf(dragId);
    const to = ids.indexOf(id);
    if (from < 0 || to < 0) return;
    const next = [...ids];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved!);
    setOrder(next);
  };

  const examples = defs.length === 0 ? exampleDrafts(data) : [];

  return (
    <>
      <PageHeader
        onBack={nav.back}
        backLabel="Settings"
        right={(
          <PrimaryButton onClick={() => setBuilding(blankDraft())}>
            <Plus size={17} aria-hidden /> New rule
          </PrimaryButton>
        )}
      >
        Rules
      </PageHeader>
      <p className="mt-2 text-on-surface-muted">
        Rules file purchases on their own when they arrive. When two rules disagree, the upper one wins.
      </p>
      <div className="mt-4 inline-flex rounded-control border border-outline p-0.5" role="tablist" aria-label="Rules and learned habits">
        {([["yours", "Your rules"], ["learned", "Learned"]] as const).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            className={`min-h-9 rounded-[6px] px-3 ${tab === id ? "bg-primary font-semibold text-white" : ""}`}
            onClick={() => setTab(id)}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === "learned" && <LearnedTab />}

      {tab === "yours" && (<>
      {defs.length > 0 && (
        <label className="relative mt-4 block">
          <span className="sr-only">Search rules</span>
          <Search size={17} aria-hidden className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-on-surface-muted" />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search rules"
            className="min-h-11 w-full rounded-control border border-outline bg-surface pl-9 pr-3 text-on-surface" />
        </label>
      )}

      {defs.length === 0 && (
        <>
          <EmptyState title="No rules yet." body="When you file a purchase and choose “Always file this way”, a rule is added here. Or start from one of these:" />
          <div className="mt-2 flex flex-col gap-2">
            {examples.map((ex) => (
              <OutlineButton key={ex.label} className="justify-start" onClick={() => setBuilding(ex.draft)}>
                <ListFilter size={16} aria-hidden /> {ex.label}
              </OutlineButton>
            ))}
          </div>
        </>
      )}

      {defs.length > 0 && display.length === 0 && (
        <EmptyState title="Nothing matches that search." body="Try a shop name or a category." />
      )}

      {display.length > 0 && (
        <section className="card mt-4 p-4 min-[900px]:p-5" aria-label="Your rules">
          <ul>
            {display.map((def, i) => {
              const warnings = (warningsById.get(def.ruleId) ?? []).filter((w) =>
                w.startsWith("This rule is paused") || w.startsWith("A rule above"));
              return (
                <li
                  key={def.ruleId}
                  draggable={!searching}
                  onDragStart={() => setDragId(def.ruleId)}
                  onDragEnter={() => onDragEnterRow(def.ruleId)}
                  onDragEnd={() => { if (order) commitOrder(order); setDragId(null); }}
                  onDragOver={(e) => e.preventDefault()}
                  className={`flex min-h-14 flex-wrap items-start gap-2 border-b border-[var(--rule)] py-2.5 ${dragId === def.ruleId ? "opacity-50" : ""} ${def.active ? "" : "opacity-60"}`}
                >
                  <span className="mt-1 shrink-0 cursor-grab text-on-surface-subtle" aria-hidden>
                    <GripVertical size={17} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block font-semibold">{sentenceFor(data, def)}</span>
                    <span className="block text-sm text-on-surface-muted">
                      used {usage.get(def.ruleId) ?? 0} time{(usage.get(def.ruleId) ?? 0) === 1 ? "" : "s"}
                      {def.active ? "" : " · off"}
                    </span>
                    {warnings.map((w) => (
                      <span key={w} className="mt-1 block text-sm text-on-warning-container">
                        {w.startsWith("This rule is paused") ? `Paused — ${w.replace("This rule is paused: ", "").replace(/\.$/, "")}` : "Never used — a rule above fits first"}
                      </span>
                    ))}
                  </span>
                  <span className="flex shrink-0 flex-col items-end gap-1 max-[899px]:w-full max-[899px]:flex-row max-[899px]:items-center max-[899px]:justify-between">
                    <Switch
                      label={`${def.active ? "Turn off" : "Turn on"} this rule`}
                      checked={def.active}
                      onChange={(v) => void act(() => api.setRuleActive({ id: def.ruleId, active: v }), {
                        toast: v ? "Rule turned on." : "Rule turned off.",
                        optimistic: (d) => patchRuleActive(d, def.ruleId, v),
                      })}
                    />
                    {/* C124: on the phone the row is the sentence, the
                        switch and ONE "…" menu — move, edit, copy and
                        delete live in it, not in a row of five small
                        buttons under the sentence. */}
                    <button
                      type="button"
                      aria-label={`More actions for this rule`}
                      aria-haspopup="menu"
                      onClick={() => setMenuFor(def)}
                      className="flex size-10 items-center justify-center rounded-full text-on-surface-muted min-[900px]:hidden"
                    >
                      <MoreHorizontal size={20} aria-hidden />
                    </button>
                    <span className="flex max-[899px]:hidden">
                      <button type="button" aria-label="Move up" disabled={i === 0}
                        className="flex size-9 items-center justify-center rounded-full disabled:opacity-30"
                        onClick={() => move(def.ruleId, "up")}>
                        <ChevronUp size={17} aria-hidden />
                      </button>
                      <button type="button" aria-label="Move down" disabled={i === display.length - 1}
                        className="flex size-9 items-center justify-center rounded-full disabled:opacity-30"
                        onClick={() => move(def.ruleId, "down")}>
                        <ChevronDown size={17} aria-hidden />
                      </button>
                      <button type="button" aria-label="Edit rule"
                        className="flex size-9 items-center justify-center rounded-full"
                        onClick={() => setBuilding(draftFromDef(def))}>
                        <Pencil size={16} aria-hidden />
                      </button>
                      <button type="button" aria-label="Copy rule"
                        className="flex size-9 items-center justify-center rounded-full"
                        onClick={() => setBuilding({ ...draftFromDef(def), id: "" })}>
                        <Copy size={16} aria-hidden />
                      </button>
                      <button type="button" aria-label="Delete rule"
                        className="flex size-9 items-center justify-center rounded-full text-[var(--over)]"
                        onClick={() => void act(() => api.deleteRule({ id: def.ruleId }), {
                          undoToast: "Rule deleted.",
                          optimistic: (d) => patchRuleRemove(d, def.ruleId),
                        })}>
                        <Trash2 size={16} aria-hidden />
                      </button>
                    </span>
                  </span>
                </li>
              );
            })}
          </ul>
          <p className="t-body-sm mt-3 text-on-surface-muted">Drag to change the order, or use Move up and Move down.</p>
        </section>
      )}

      {/* The phone row's "…" menu (C124): move, edit, copy, delete. */}
      <Sheet title="Rule actions" open={menuFor !== null} onClose={() => setMenuFor(null)}>
        {menuFor && (() => {
          const idx = display.findIndex((d) => d.ruleId === menuFor.ruleId);
          const item = (label: string, danger: boolean, fn: () => void) => (
            <button
              key={label} type="button" role="menuitem"
              onClick={() => { setMenuFor(null); fn(); }}
              className={`flex min-h-12 w-full items-center text-left font-semibold ${danger ? "text-[var(--over)]" : ""}`}
            >
              {label}
            </button>
          );
          return (
            <div role="menu" aria-label="Actions for this rule">
              <p className="t-body-sm mb-1 text-on-surface-muted">{sentenceFor(data, menuFor)}</p>
              {idx > 0 && item("Move up", false, () => move(menuFor.ruleId, "up"))}
              {idx >= 0 && idx < display.length - 1 && item("Move down", false, () => move(menuFor.ruleId, "down"))}
              {item("Edit rule", false, () => setBuilding(draftFromDef(menuFor)))}
              {item("Copy rule", false, () => setBuilding({ ...draftFromDef(menuFor), id: "" }))}
              {item("Delete rule", true, () => void act(() => api.deleteRule({ id: menuFor.ruleId }), {
                undoToast: "Rule deleted.",
                optimistic: (d) => patchRuleRemove(d, menuFor.ruleId),
              }))}
            </div>
          );
        })()}
      </Sheet>

      {defs.length > 0 && (
        <div className="mt-4 pb-safe">
          <OutlineButton
            onClick={() => void act(() => api.applyRuleToPast({ includeClosedMonths: false }), {
              undoToast: "Rules applied to past purchases.",
              optimistic: (d) => patchApplyPreview(d, ruleDefsFromData(d), false),
            })}
          >
            Apply rules to past purchases
          </OutlineButton>
          <p className="t-body-sm mt-1.5 text-on-surface-muted">
            Closed months are left out. Anything set by hand stays as it is.
          </p>
        </div>
      )}
      </>)}
    </>
  );
}

// ---------------------------------------------------------------------------
// Purchase-level helpers (C115): "Why this category?" and
// "Make a rule from this", shared by the purchase page and the
// Transactions details panel.
// ---------------------------------------------------------------------------

let pendingEditId: string | null = null;
/** Open the rules list with one rule already in the builder. */
export function openRuleEditor(ruleId: string): void {
  pendingEditId = ruleId;
}

export function WhyCategoryLine({ txnId }: { txnId: string }) {
  const data = useData();
  const nav = useNav();
  const t = data.transactions.find((x) => x.txnId === txnId);
  if (!t) return null;
  const why = whyCategory(data, t);
  return (
    <p className="text-sm text-on-surface-muted">
      <span className="font-semibold text-on-surface">Why this category? </span>
      {why.text}
      {why.ruleId && (
        <>
          {" "}
          <button
            type="button"
            className="font-semibold underline decoration-2 underline-offset-4"
            onClick={() => { openRuleEditor(why.ruleId!); nav.go({ page: "settings", section: "rules" }); }}
          >
            See the rule
          </button>
        </>
      )}
    </p>
  );
}

export function MakeRuleButton({ txnId }: { txnId: string }) {
  const data = useData();
  const nav = useNav();
  const t = data.transactions.find((x) => x.txnId === txnId);
  if (!t || !t.merchant) return null;
  return (
    <button
      type="button"
      className="min-h-11 font-semibold underline decoration-2 underline-offset-4"
      onClick={() => {
        const p = prefillFromTxn(data, txnId);
        if (p) {
          openRuleBuilder(p);
          nav.go({ page: "settings", section: "rules" });
        }
      }}
    >
      Make a rule from this
    </button>
  );
}
