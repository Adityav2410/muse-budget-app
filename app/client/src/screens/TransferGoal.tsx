import { useMemo, useState } from "react";
import { useData, useAct } from "../data";
import { OutlineButton, PrimaryButton } from "../design";
import { AmountField, parseAmountInput } from "../ui";
import { formatMoney, formatMoneyCcy, toCents } from "../money";
import { kindOf, transferPairs, type ServerTxn } from "../adapter";
import { canCountTransfer, entriesCountingTransfer } from "../groupa";
import { patchTransferGoalCounts, patchTransferGoalUncount } from "../optimistic";
import { api } from "../api";

/** Whether a purchase is a transfer between the household's own
 *  accounts (a bank transfer row, or filed under a transfer category). */
export function isTransferTxn(data: ReturnType<typeof useData>, t: ServerTxn): boolean {
  if (t.isTransfer) return true;
  const cat = data.categories.find((c) => c.categoryId === t.categoryId);
  return cat ? kindOf(cat) === "transfer" : t.category === "Transfer";
}

/** C83 (by hand): "Count this toward a goal" on a transfer. The counts
 *  are goal entries tied to the transfer — the transfer itself never
 *  changes, and a transfer is never counted twice (not toward the same
 *  goal again, and never for more than it moved, across all goals).
 *  Undo takes the counts back out. */
export function TransferGoalSection({ txn }: { txn: ServerTxn }) {
  const data = useData();
  const act = useAct();
  const [goalId, setGoalId] = useState("");
  const [amountText, setAmountText] = useState("");
  const [error, setError] = useState("");

  // The pair: money out of one account, into another. Counts hang on
  // the out side's id (the side the bank calls the transfer), and the
  // entries sit in the account the money arrived in.
  const pair = useMemo(() => {
    const partner = txn.transferPairId
      ? data.transactions.find((x) => x.transferPairId === txn.transferPairId && x.txnId !== txn.txnId && !x.deletedAt)
      : undefined;
    const outSide = txn.amount > 0 ? txn : partner && partner.amount > 0 ? partner : txn;
    const inSide = txn.amount < 0 ? txn : partner && partner.amount < 0 ? partner : undefined;
    return { canonical: outSide, destAccountId: inSide?.accountId ?? txn.accountId };
  }, [data, txn]);

  const counts = useMemo(() => entriesCountingTransfer(data, pair.canonical.txnId), [data, pair.canonical.txnId]);
  const byGoal = useMemo(() => {
    const map = new Map<string, number>();
    for (const e of counts) map.set(e.goalId, (map.get(e.goalId) ?? 0) + toCents(e.amount));
    return [...map.entries()].filter(([, cents]) => cents > 0);
  }, [counts]);
  const countedTotal = byGoal.reduce((s, [, c]) => s + c, 0);
  const totalCents = Math.abs(toCents(txn.amount));
  const remaining = totalCents - countedTotal;

  if (!isTransferTxn(data, txn)) return null;
  const goals = data.goals.filter((g) => g.active && g.status === "active");
  const chosenGoal = goalId || goals[0]?.goalId || "";

  const countManual = async () => {
    if (!chosenGoal) { setError("There is no goal to count it toward yet."); return; }
    const cents = amountText.trim() === "" ? remaining : parseAmountInput(amountText);
    if (cents === null) { setError("Enter an amount."); return; }
    const check = canCountTransfer(data, pair.canonical, chosenGoal, cents);
    if (!check.ok) { setError(check.reason); return; }
    setError("");
    await act(
      () => api.addGoalMoney({
        goalId: chosenGoal, accountId: pair.destAccountId, cents,
        sourceTxnId: pair.canonical.txnId, state: "moved", note: "",
      }),
      {
        toast: "Counted toward the goal.",
        optimistic: (d) => patchTransferGoalCounts(d, {
          txnId: pair.canonical.txnId, accountId: pair.destAccountId, date: txn.date,
          shares: [{ goalId: chosenGoal, cents }],
        }),
      },
    );
    setAmountText("");
  };

  const undoCounts = async () => {
    const ids = new Set(counts.map((e) => e.entryId));
    const logs = data.actionLog.filter((l) => l.canUndo && ids.has(l.entryId));
    await act(async () => {
      for (const l of logs) await api.undo({ actionId: l.actionId });
      return {};
    }, {
      toast: "Taken back — this transfer no longer counts toward goals.",
      optimistic: (d) => patchTransferGoalUncount(d, pair.canonical.txnId),
    });
  };

  // The pair itself (C104): both sides, each in its own account's
  // currency. In two currencies the amounts are supposed to differ —
  // the pair still matches as one transfer, and it is never spending
  // or income. A same-currency difference is the fee, shown apart.
  const pairInfo = (() => {
    if (!txn.transferPairId) return null;
    const found = transferPairs(data).find((p) => p.pairId === txn.transferPairId);
    if (!found) return null;
    const acctName = (id: string) => data.accounts.find((a) => a.accountId === id)?.name ?? "";
    return { ...found, outName: acctName(found.out.accountId), inName: acctName(found.in.accountId) };
  })();

  return (
    <div className="mt-5 flex flex-col gap-2 border-t border-outline-variant pt-4">
      {pairInfo && (
        <div className="flex flex-col gap-1">
          <span className="t-label text-on-surface-muted">This transfer</span>
          <p className="t-body-sm text-on-surface">
            {formatMoneyCcy(Math.abs(toCents(pairInfo.out.amount)), pairInfo.outCurrency, { cents: true })} out of {pairInfo.outName}
            {" → "}
            {formatMoneyCcy(Math.abs(toCents(pairInfo.in.amount)), pairInfo.inCurrency, { cents: true })} into {pairInfo.inName}
          </p>
          {pairInfo.feeCents != null && pairInfo.feeCents > 0 && (
            <p className="t-body-sm text-on-surface-muted">Fee: {formatMoneyCcy(pairInfo.feeCents, pairInfo.outCurrency, { cents: true })} — shown apart; a transfer is not spending or income.</p>
          )}
          {pairInfo.outCurrency !== pairInfo.inCurrency && (
            <p className="t-body-sm text-on-surface-muted">The two sides are in different currencies, so the amounts differ — it is still one transfer, not spending or income.</p>
          )}
        </div>
      )}
      <span className="t-label text-on-surface-muted">Count this toward a goal</span>
      {byGoal.length > 0 && (
        <>
          <div className="flex flex-col gap-1.5">
            {byGoal.map(([gid, cents]) => (
              <div key={gid} className="flex items-center justify-between rounded-control border border-outline-variant bg-surface-subtle px-3 py-2">
                <span className="t-body-sm truncate text-on-surface">{data.goals.find((g) => g.goalId === gid)?.name ?? "Goal"}</span>
                <span className="t-body-sm num text-on-surface">{formatMoney(cents, { cents: true })}</span>
              </div>
            ))}
          </div>
          <div>
            <OutlineButton onClick={() => void undoCounts()}>Undo</OutlineButton>
          </div>
        </>
      )}
      {remaining > 0 && goals.length > 0 && (
        <div className="flex flex-col gap-2">
          <label className="flex flex-col gap-1.5">
            <span className="sr-only">Goal</span>
            <select
              value={chosenGoal}
              onChange={(e) => { setGoalId(e.target.value); setError(""); }}
              className="t-body min-h-11 w-full rounded-control border border-outline-variant bg-surface px-3 py-2 text-on-surface"
            >
              {goals.map((g) => <option key={g.goalId} value={g.goalId}>{g.name}</option>)}
            </select>
          </label>
          <AmountField
            id={`transfer-goal-amount-${txn.txnId}`}
            label={`Amount (up to ${formatMoney(remaining)} left of this transfer)`}
            value={amountText}
            onChange={(v) => { setAmountText(v); setError(""); }}
          />
          {error && <p role="alert" className="t-body-sm text-error">{error}</p>}
          <div>
            <PrimaryButton onClick={() => void countManual()}>Count it</PrimaryButton>
          </div>
          <p className="t-body-sm text-on-surface-muted">The transfer itself never changes — this only says what the money was for.</p>
        </div>
      )}
    </div>
  );
}
