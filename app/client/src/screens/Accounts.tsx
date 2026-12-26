import { useMemo, useState } from "react";
import {
  Car, ChevronDown, ChevronRight, CreditCard, Gem, Home, Landmark, Link2, Package, PenLine, PiggyBank,
  Plus, RefreshCw, TrendingUp, Upload,
} from "lucide-react";
import { useData, useMonth, useAct } from "../data";
import { useNav } from "../nav";
import { Sheet, useElementWidth } from "../ui";
import { OutlineButton, Pill, PrimaryButton } from "../design";
import { formatMoney, formatMoneyCcy, toCents } from "../money";
import {
  ACCOUNT_GROUPS, accountCounted, accountGroupOf, balanceAsOfDate, convertBetweenCents, convertCents, isDebtAccount, mainCurrencyOf, netWorthAdditions, netWorthForMonth,
  netWorthLikeForLikeChangeCents, netWorthSeries, secondCurrencyOf, shareOf, staleValueAccounts,
  type AccountGroupKey, type AppData, type ServerAccount,
} from "../adapter";
import { monthLabel, whenText } from "../say";
import { ChartFrame, type Readout } from "../chart-readout";
import { AddByHandSheet, BulkValuesSheet, type AddMode } from "./AccountForms";
import { api } from "../api";

// ---------------------------------------------------------------------------
// Groups (C133 point 2): Cash, Cards, Investments, Retirement,
// Property, Vehicles, Gold and jewelry, Other valuables, Loans — the
// one list lives in adapter.ts (accountGroupOf), shared with Reports.
// Only groups with something in them show.
// ---------------------------------------------------------------------------

type GroupKey = AccountGroupKey;
const GROUPS = ACCOUNT_GROUPS;
const groupOf = accountGroupOf;
const isDebt = isDebtAccount;

/** What a balance shows as, in cents: debts read as negative amounts owed,
 *  in the account's own currency (converted only for totals). */
function displayCents(a: ServerAccount, debt: boolean): number {
  const raw = toCents(a.currentBalance ?? 0);
  return debt ? -Math.abs(raw) : raw;
}
function displayCentsConverted(data: AppData, a: ServerAccount, debt: boolean, month: string): number {
  // No rate: the converted figure does not exist, so the account adds
  // NOTHING to this subtotal — never its native amount dressed as the
  // main currency. Its own row still shows the real balance in its
  // own currency, marked as not in the total.
  const raw = convertCents(data, toCents(a.currentBalance ?? 0), a.currency || mainCurrencyOf(data), month);
  if (raw == null) return 0;
  // C133: only your share counts, here as in the headline.
  const shared = Math.round(raw * shareOf(a));
  return debt ? -Math.abs(shared) : shared;
}

const TILE: Record<GroupKey, { bg: string; fg: string }> = {
  cash: { bg: "bg-cat-groceries-bg", fg: "text-cat-groceries-fg" },
  cards: { bg: "bg-cat-bills-bg", fg: "text-cat-bills-fg" },
  investments: { bg: "bg-cat-travel-bg", fg: "text-cat-travel-fg" },
  retirement: { bg: "bg-cat-saving-bg", fg: "text-cat-saving-fg" },
  property: { bg: "bg-cat-household-bg", fg: "text-cat-household-fg" },
  vehicles: { bg: "bg-cat-kids-bg", fg: "text-cat-kids-fg" },
  gold: { bg: "bg-cat-travel-bg", fg: "text-cat-travel-fg" },
  valuables: { bg: "bg-cat-household-bg", fg: "text-cat-household-fg" },
  loans: { bg: "bg-cat-kids-bg", fg: "text-cat-kids-fg" },
};

function AccountTile({ a }: { a: ServerAccount }) {
  const g = groupOf(a);
  const tile = g === "cash" && /savings/i.test(a.acctType)
    ? { bg: "bg-cat-saving-bg", fg: "text-cat-saving-fg" }
    : TILE[g];
  const Icon = g === "cards" ? CreditCard
    : g === "investments" ? TrendingUp
    : g === "property" ? Home
    : g === "vehicles" ? Car
    : g === "gold" ? Gem
    : g === "valuables" ? Package
    : g === "loans" ? (/car|auto/i.test(`${a.acctType} ${a.name}`) ? Car : Landmark)
    : g === "cash" && /savings/i.test(a.acctType) ? PiggyBank
    : Landmark;
  return (
    <span aria-hidden className={`${tile.bg} ${tile.fg} flex h-8 w-8 shrink-0 items-center justify-center rounded-sm`}>
      <Icon size={17} />
    </span>
  );
}

/** A tiny balance-history line for one account, drawn from its balance
 *  snapshots. Nothing is drawn with fewer than two snapshots. */
function Sparkline({ points, negative }: { points: number[]; negative: boolean }) {
  if (points.length < 2) return null;
  const W = 72, H = 24;
  const min = Math.min(...points), max = Math.max(...points);
  const span = Math.max(1, max - min);
  const d = points
    .map((v, i) => `${i === 0 ? "M" : "L"} ${((i / (points.length - 1)) * W).toFixed(1)} ${(20 - ((v - min) / span) * 16).toFixed(1)}`)
    .join(" ");
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="hidden h-6 w-[72px] shrink-0 min-[500px]:block" aria-hidden>
      <path d={d} fill="none" stroke={negative ? "#8A8A84" : "#0F6B4F"} strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function moneyClass(cents: number): string {
  if (cents === 0) return "text-on-surface-subtle";
  if (cents < 0) return "text-error";
  return "text-on-surface";
}

export function Accounts() {
  const data = useData();
  const { month, today } = useMonth();
  const nav = useNav();
  const act = useAct();
  const [addOpen, setAddOpen] = useState(false);
  const [addMode, setAddMode] = useState<AddMode | null>(null);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [noBalanceOpen, setNoBalanceOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  // C133 point 2: the country shows in small text only when the
  // household has things in two or more countries.
  const countryCount = useMemo(
    () => new Set(data.accounts.filter((a) => a.active && a.country).map((a) => a.country)).size,
    [data],
  );
  const showCountry = countryCount >= 2;
  const stale = useMemo(() => staleValueAccounts(data, today), [data, today]);

  const nw = useMemo(() => netWorthForMonth(data, month), [data, month]);
  const totalCents = toCents(nw.total);
  const assetsCents = toCents(nw.assets);
  const liabCents = toCents(nw.liabilities);

  const active = useMemo(() => data.accounts.filter((a) => a.active), [data]);
  const priced = useMemo(() => active.filter((a) => a.currentBalance != null), [active]);
  const noBalance = useMemo(() => active.filter((a) => a.currentBalance == null), [active]);

  /** Group totals count only the accounts the net-worth total counts, so
   *  every total on this screen adds up to the headline. */
  const groups = useMemo(() => GROUPS.map((g) => {
    const accounts = priced.filter((a) => groupOf(a) === g.key);
    const total = accounts
      .filter((a) => accountCounted(a) && !(a.endedOn && a.endedOn <= today))
      .reduce((s, a) => s + displayCentsConverted(data, a, isDebt(a), month), 0);
    return { ...g, accounts, total };
  }).filter((g) => g.accounts.length > 0), [data, priced, month, today]);

  /** The Assets & debts breakdown, by group, from the same counted
   *  accounts and the same debt test as the headline. */
  const breakdown = useMemo(() => {
    const rows = (wantDebt: boolean) => GROUPS.map((g) => {
      const sum = priced
        .filter((a) => accountCounted(a) && !(a.endedOn && a.endedOn <= today) && isDebt(a) === wantDebt && groupOf(a) === g.key)
        .reduce((s, a) => s + displayCentsConverted(data, a, wantDebt, month), 0);
      return { key: g.key, title: g.title, sum };
    }).filter((r) => r.sum !== 0);
    return { assets: rows(false), debts: rows(true) };
  }, [data, priced, month, today]);

  const historyByAccount = useMemo(() => {
    const map = new Map<string, number[]>();
    const sorted = [...data.balanceSnapshots].sort((a, b) => a.date.localeCompare(b.date));
    for (const s of sorted) map.set(s.accountId, [...(map.get(s.accountId) ?? []), toCents(s.balance)]);
    return map;
  }, [data]);

  const refreshAll = async () => {
    setRefreshing(true);
    const r = await act(() => api.refreshData({}), { toast: "Accounts refreshed from the sheet." });
    setRefreshing(false);
    if (r) setAddOpen(false);
  };

  const accountRow = (a: ServerAccount) => {
    const debt = isDebt(a);
    // C133: the row shows YOUR share's value — the same figure the
    // group total and net worth count.
    const cents = Math.round(displayCents(a, debt) * shareOf(a));
    const asOf = balanceAsOfDate(a);
    const flagged = !a.showInBudget || a.hideFromNetWorth;
    const isThing = ["property", "vehicles", "gold", "valuables"].includes(groupOf(a));
    // C133 point 2: a thing with a loan on it says what it is worth,
    // what is owed on it, and what is yours — the loan still stands
    // once under Loans and is counted once in the total.
    const loan = a.loanLinkId ? data.accounts.find((x) => x.accountId === a.loanLinkId) : undefined;
    const loanLine = (() => {
      if (!loan || loan.currentBalance == null || a.currentBalance == null) return "";
      const ccy = a.currency || mainCurrencyOf(data);
      const worth = Math.round(toCents(a.currentBalance) * shareOf(a));
      const owedNative = Math.abs(toCents(loan.currentBalance));
      const loanCcy = loan.currency || mainCurrencyOf(data);
      const owed = loanCcy === ccy ? owedNative : convertBetweenCents(data, owedNative, loanCcy, ccy, month);
      if (owed == null) return "";
      return `Worth ${formatMoneyCcy(worth, ccy)}, owed ${formatMoneyCcy(owed, ccy)}, yours ${formatMoneyCcy(worth - owed, ccy)}`;
    })();
    const valuedText = asOf
      ? `${isThing ? "Valued" : "Balance"} ${new Date(`${asOf}T12:00:00`).toLocaleDateString("en-US", { month: "short", year: "numeric" })}`
      : "";
    const subtitle = [
      a.institution,
      a.last4 ? `••${a.last4}` : "",
      // When a flag applies it matters more than the as-of date, and the
      // two together overflow the row next to the trend line.
      asOf && !flagged ? (isThing ? valuedText : `Balance as of ${whenText(asOf, today)}`) : "",
      showCountry && a.country ? a.country : "",
      showCountry && !a.country ? "Not set" : "",
      !a.showInBudget && !isThing ? "left out of the budget" : "",
      a.hideFromNetWorth ? "left out of net worth" : "",
      a.endedOn ? `gone ${whenText(a.endedOn, today)}` : "",
    ].filter(Boolean).join(" · ");
    return (
      <button
        key={a.accountId}
        type="button"
        onClick={() => nav.go({ page: "account", id: a.accountId })}
        className="flex min-h-14 w-full items-center justify-between gap-4 px-4 py-3 text-left transition-colors hover:bg-surface-subtle min-[900px]:px-5"
      >
        <span className="flex min-w-0 items-center gap-3">
          <AccountTile a={a} />
          <span className="min-w-0">
            <span className="t-body-strong block truncate text-on-surface">
              {a.name}
              {a.last4 ? <span className="font-normal text-on-surface-muted"> ••{a.last4}</span> : null}
            </span>
            {subtitle && <span className="t-label-sm block truncate text-on-surface-subtle">{subtitle}</span>}
            {loanLine && <span className="t-label-sm num block text-on-surface-muted">{loanLine}</span>}
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-4 min-[900px]:gap-6">
          <Sparkline points={historyByAccount.get(a.accountId) ?? []} negative={debt} />
          <span className="flex min-w-20 flex-col items-end">
            <span className={`t-body-strong num text-right ${moneyClass(cents)}`}>
              {formatMoneyCcy(cents, a.currency || mainCurrencyOf(data))}
            </span>
            {/* The account's own currency first; the main currency in
                small gray text under it (C104). No rate: the account is
                out of the total, and the row says so. */}
            {(() => {
              const ccy = (a.currency || mainCurrencyOf(data)).toUpperCase();
              if (ccy === mainCurrencyOf(data) || a.currentBalance == null) return null;
              const converted = convertCents(data, cents, ccy, month);
              if (converted == null) {
                return <span className="t-label-sm text-right text-on-surface-subtle">not in the total — no exchange rate</span>;
              }
              return <span className="t-label-sm num text-right text-on-surface-subtle">{formatMoney(converted)}</span>;
            })()}
          </span>
        </span>
      </button>
    );
  };

  return (
    <>
      <header className="flex items-center justify-between gap-3">
        <h1 className="t-headline-lg text-on-surface">Accounts</h1>
        <div className="flex items-center gap-2.5">
          <span className="hidden min-[500px]:inline-flex">
            <OutlineButton onClick={() => void refreshAll()} disabled={refreshing}>
              <RefreshCw size={18} aria-hidden className="text-on-surface-muted" />
              {refreshing ? "Refreshing…" : "Refresh all"}
            </OutlineButton>
          </span>
          <OutlineButton onClick={() => setBulkOpen(true)}>
            <PenLine size={18} aria-hidden className="text-on-surface-muted" />
            Update values
          </OutlineButton>
          <PrimaryButton onClick={() => setAddOpen(true)}>
            <Plus size={18} aria-hidden />
            Add account
          </PrimaryButton>
        </div>
      </header>
      {/* C133 point 4: the quiet staleness line — no pop-ups. */}
      {stale.length > 0 && (
        <p className="t-body-sm mt-2 text-on-surface-muted">
          {stale.length} {stale.length === 1 ? "value is" : "values are"} more than a year old (bank and investment balances kept by hand: more than 3 months) — tap Update values to refresh {stale.length === 1 ? "it" : "them"}.
        </p>
      )}

      {/* Net worth: the headline, its assets/owed line, and the chart over
          time (drawn only when snapshot history exists). */}
      <article className="card mt-4 flex flex-col gap-4 p-4 min-[900px]:mt-5 min-[900px]:p-5">
        <NetWorthHead
          totalCents={totalCents}
          assetsCents={assetsCents}
          liabCents={liabCents}
          noBalanceCount={noBalance.length}
          unpriced={nw.unpriced}
        />
        {/* Phone only: the design's assets/debts footer inside this card.
            On desktop the full breakdown is its own card on the right. */}
        <div className="grid grid-cols-2 gap-3 border-t border-outline-variant pt-2.5 min-[900px]:hidden">
          <div className="flex items-center justify-between">
            <span className="t-body-sm text-on-surface-muted">Assets</span>
            <span className={`t-body-sm num font-medium ${assetsCents === 0 ? "text-on-surface-subtle" : "text-on-surface"}`}>{formatMoney(assetsCents)}</span>
          </div>
          <div className="flex items-center justify-between">
            <span className="t-body-sm text-on-surface-muted">Debts</span>
            <span className={`t-body-sm num font-medium ${liabCents === 0 ? "text-on-surface-subtle" : "text-error"}`}>{liabCents === 0 ? formatMoney(0) : `−${formatMoney(liabCents)}`}</span>
          </div>
        </div>
      </article>

      <div className="mt-3 flex flex-col gap-3 min-[900px]:mt-5 min-[900px]:grid min-[900px]:grid-cols-12 min-[900px]:items-start min-[900px]:gap-5">
        {/* Left: the account groups, then the no-balance group, the
            paycheck plan and the statement entry. */}
        <div className="flex min-w-0 flex-col gap-3 min-[900px]:col-span-8 min-[900px]:gap-4">
          {groups.map((g) => (
            <section key={g.key} className="card overflow-hidden">
              <header className="flex items-center justify-between border-b border-outline-variant bg-surface-subtle px-4 py-3 min-[900px]:px-5">
                <h2 className="t-title text-on-surface">{g.title}</h2>
                <span className={`t-body-strong num ${moneyClass(g.total)}`}>{formatMoney(g.total)}</span>
              </header>
              <div className="divide-y divide-outline-variant">
                {g.accounts.map(accountRow)}
              </div>
            </section>
          ))}

          {active.length === 0 && (
            <section className="card p-5">
              <p className="t-body text-on-surface-muted">No accounts yet. Add one and it will show up here.</p>
            </section>
          )}

          {/* One collapsed group for every account with no balance yet —
              never interleaved in the groups above. */}
          {noBalance.length > 0 && (
            <section className="card overflow-hidden">
              <button
                type="button"
                aria-expanded={noBalanceOpen}
                onClick={() => setNoBalanceOpen((v) => !v)}
                className="flex min-h-12 w-full items-center justify-between gap-3 px-4 py-3 text-left min-[900px]:px-5"
              >
                <span className="t-title flex items-center gap-1.5 text-on-surface">
                  {noBalanceOpen ? <ChevronDown size={18} aria-hidden className="text-on-surface-muted" /> : <ChevronRight size={18} aria-hidden className="text-on-surface-muted" />}
                  No balance yet
                </span>
                <span className="t-body-sm num text-on-surface-muted">
                  {noBalance.length} {noBalance.length === 1 ? "account" : "accounts"}
                </span>
              </button>
              {noBalanceOpen && (
                <div className="divide-y divide-outline-variant border-t border-outline-variant">
                  {noBalance.map((a) => (
                    <button
                      key={a.accountId}
                      type="button"
                      onClick={() => nav.go({ page: "account", id: a.accountId })}
                      className="flex min-h-14 w-full items-center justify-between gap-4 px-4 py-3 text-left transition-colors hover:bg-surface-subtle min-[900px]:px-5"
                    >
                      <span className="flex min-w-0 items-center gap-3">
                        <AccountTile a={a} />
                        <span className="min-w-0">
                          <span className="t-body-strong block truncate text-on-surface">
                            {a.name}
                            {a.last4 ? <span className="font-normal text-on-surface-muted"> ••{a.last4}</span> : null}
                          </span>
                          <span className="t-label-sm block truncate text-on-surface-subtle">
                            {[a.institution, "No balance yet", !a.showInBudget ? "left out of the budget" : "", a.hideFromNetWorth ? "left out of net worth" : ""].filter(Boolean).join(" · ")}
                          </span>
                        </span>
                      </span>
                      <span className="t-body-strong num shrink-0 text-on-surface-subtle">—</span>
                    </button>
                  ))}
                </div>
              )}
            </section>
          )}

          {/* The paycheck plan lives on Bills now, where the shared
              Checking forecast (one function, used everywhere the
              lowest-point figure appears) sits beside it. */}
          <div>
            <OutlineButton onClick={() => nav.go({ page: "import" })}>
              <Upload size={18} aria-hidden className="text-on-surface-muted" />
              Bring in a statement
            </OutlineButton>
          </div>
        </div>

        {/* Right (desktop): the Assets & debts breakdown. Below 900px it
            moves under the list, per the design. */}
        <aside className="w-full min-w-0 min-[900px]:col-span-4">
          <article className="card flex flex-col gap-4 p-4 min-[900px]:p-5">
            <h2 className="t-title text-on-surface">Assets &amp; debts</h2>
            <div className="flex flex-col gap-2 border-b border-outline-variant pb-3">
              <div className="flex items-center justify-between">
                <span className="t-body-strong text-on-surface">Assets</span>
                <span className={`t-body-strong num ${assetsCents === 0 ? "text-on-surface-subtle" : "text-primary"}`}>{formatMoney(assetsCents)}</span>
              </div>
              {breakdown.assets.map((r) => (
                <div key={r.key} className="flex items-center justify-between">
                  <span className="t-body-sm text-on-surface-muted">{r.title}</span>
                  <span className={`t-body-sm num ${moneyClass(r.sum)}`}>{formatMoney(r.sum)}</span>
                </div>
              ))}
            </div>
            <div className="flex flex-col gap-2 border-b border-outline-variant pb-3">
              <div className="flex items-center justify-between">
                <span className="t-body-strong text-on-surface">Debts</span>
                <span className={`t-body-strong num ${liabCents === 0 ? "text-on-surface-subtle" : "text-error"}`}>{liabCents === 0 ? formatMoney(0) : `−${formatMoney(liabCents)}`}</span>
              </div>
              {breakdown.debts.map((r) => (
                <div key={r.key} className="flex items-center justify-between">
                  <span className="t-body-sm text-on-surface-muted">{r.title}</span>
                  <span className={`t-body-sm num ${moneyClass(r.sum)}`}>{formatMoney(r.sum)}</span>
                </div>
              ))}
            </div>
            <div className="flex items-center justify-between pt-1">
              <span className="t-title text-on-surface">Net worth</span>
              <span className={`t-headline-md num ${totalCents === 0 ? "text-on-surface-subtle" : "text-on-surface"}`}>{formatMoney(totalCents)}</span>
            </div>
          </article>
        </aside>
      </div>

      {/* Add: one button, four choices (C133 point 1). */}
      <Sheet title="Add" open={addOpen} onClose={() => setAddOpen(false)}>
        <div className="flex flex-col gap-3">
          <div className="rounded-card border border-outline-variant bg-surface p-4">
            <span className="flex items-center gap-2.5">
              <span aria-hidden className="bg-cat-saving-bg text-cat-saving-fg flex h-8 w-8 items-center justify-center rounded-sm">
                <Link2 size={17} />
              </span>
              <span className="t-title text-on-surface">Connect a bank</span>
            </span>
            <p className="t-body mt-2 text-on-surface-muted">
              Bank accounts connect through Muse and then update on their own. Once an account is
              connected there, refresh here and it shows up in this list.
            </p>
            <PrimaryButton className="mt-3" onClick={() => void refreshAll()} disabled={refreshing}>
              <RefreshCw size={18} aria-hidden />
              {refreshing ? "Refreshing…" : "Refresh all"}
            </PrimaryButton>
          </div>
          {([
            ["account", "Add an account by hand", "A bank account, card, investment or retirement account with no feed — just its balance and the date it is from."],
            ["thing", "Add something you own", "A house, a car, gold — anything with a value today."],
            ["loan", "Add money you owe", "A loan or mortgage kept by hand."],
          ] as [AddMode, string, string][]).map(([mode, label, hint]) => (
            <button
              key={mode}
              type="button"
              onClick={() => { setAddOpen(false); setAddMode(mode); }}
              className="rounded-card border border-outline-variant bg-surface p-4 text-left transition-colors hover:bg-surface-subtle"
            >
              <span className="flex items-center gap-2.5">
                <span aria-hidden className="bg-cat-household-bg text-cat-household-fg flex h-8 w-8 items-center justify-center rounded-sm">
                  <PenLine size={17} />
                </span>
                <span className="t-title text-on-surface">{label}</span>
              </span>
              <span className="t-body mt-2 block text-on-surface-muted">{hint}</span>
            </button>
          ))}
          <div>
            <OutlineButton onClick={() => { setAddOpen(false); nav.go({ page: "import" }); }}>
              <Upload size={18} aria-hidden className="text-on-surface-muted" />
              Bring in a statement
            </OutlineButton>
          </div>
        </div>
      </Sheet>
      {addMode && <AddByHandSheet mode={addMode} open={addMode !== null} onClose={() => setAddMode(null)} />}
      <BulkValuesSheet open={bulkOpen} onClose={() => setBulkOpen(false)} />
    </>
  );
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

type Range = "1M" | "3M" | "1Y" | "All";
const RANGE_DAYS: Record<Range, number | null> = { "1M": 31, "3M": 92, "1Y": 366, All: null };
const RANGE_LABEL: Record<Range, string> = { "1M": "this month", "3M": "in 3 months", "1Y": "this year", All: "all time" };

/** The net-worth headline and its chart, on ONE basis: the chart plots
 *  the counted-accounts monthly totals (netWorthSeries — the same basis
 *  as the headline above it), so the chart's latest point equals the
 *  headline for the current month. The timeframe tabs filter that
 *  series; with fewer than two points there is no chart and no pill. */
function NetWorthHead({ totalCents, assetsCents, liabCents, noBalanceCount, unpriced }: {
  totalCents: number; assetsCents: number; liabCents: number; noBalanceCount: number;
  unpriced: { currency: string; cents: number }[];
}) {
  const data = useData();
  const nav = useNav();
  const { today, month } = useMonth();
  const [range, setRange] = useState<Range>("1Y");
  // C104: net worth in the main AND the second currency at the same
  // time, with a quick switch for which one leads. Switching changes
  // only what is shown — no stored amount ever moves.
  const main = mainCurrencyOf(data);
  const second = secondCurrencyOf(data);
  const [leadSecond, setLeadSecond] = useState(false);
  const totalSecond = second ? convertBetweenCents(data, totalCents, main, second, month) : null;
  const leadCents = leadSecond && totalSecond != null ? totalSecond : totalCents;
  const leadCcy = leadSecond && totalSecond != null ? second : main;
  const otherCents = leadSecond && totalSecond != null ? totalCents : totalSecond;
  const otherCcy = leadSecond && totalSecond != null ? main : second;
  const points = useMemo(() => netWorthSeries(data, month), [data, month]);
  const additions = useMemo(() => netWorthAdditions(data, month), [data, month]);

  const inRange = useMemo(() => {
    const days = RANGE_DAYS[range];
    if (days === null || points.length === 0) return points;
    const last = points[points.length - 1]!;
    const cutoff = addDays(last.date, -days);
    const kept = points.filter((p) => p.date >= cutoff);
    return kept.length > 0 ? kept : [last];
  }, [points, range]);
  const chartPoints = inRange.length >= 2 ? inRange : points;
  // C45: the change compares only the accounts present at both ends of
  // the range — a newly added account's balance is not a gain. The
  // chart still ends at the full headline total.
  const change = inRange.length >= 1 && points.length >= 2
    ? netWorthLikeForLikeChangeCents(data, month, inRange[0]!, inRange[inRange.length - 1]!)
    : null;
  // Additions inside the shown range (after its first point): marked on
  // the chart and named here, so the step up is explained, not hidden.
  const additionsInRange = inRange.length >= 1
    ? additions.filter((a) => a.date > inRange[0]!.date && a.date <= inRange[inRange.length - 1]!.date)
    : [];
  const chartAdditions = additions.filter((a) => chartPoints.some((p) => p.date === a.date));
  // "This year" is only claimed when the comparison really reaches
  // back to the start of the year (a January point in the same year as
  // the latest one). Otherwise the pill says "since" and the month the
  // history actually starts — a shorter history must not wear a full
  // year's label.
  const changeLabel = (() => {
    const first = inRange[0];
    if (range !== "1Y" || !first) return RANGE_LABEL[range];
    const last = inRange[inRange.length - 1]!;
    if (first.date.slice(0, 4) === last.date.slice(0, 4) && first.date.slice(5, 7) === "01") return "this year";
    return `since ${new Date(`${first.date}T12:00:00`).toLocaleDateString("en-US", { month: "short", year: "numeric" })}`;
  })();
  return (
    <>
      <div className="flex items-start justify-between gap-4">
        <div className="flex min-w-0 flex-col gap-1">
          <p className="t-body text-on-surface-muted">Net worth</p>
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <span className={`t-display num ${leadCents === 0 ? "text-on-surface-subtle" : "text-on-surface"}`}>{formatMoneyCcy(leadCents, leadCcy)}</span>
            {change !== null && change !== 0 && (
              <Pill tone={change > 0 ? "primary" : "error"}>{`${formatMoney(change, { plus: true })} ${changeLabel}`}</Pill>
            )}
            {change === 0 && <Pill tone="muted">{`No change ${changeLabel}`}</Pill>}
          </div>
          {second !== "" && (
            <div className="flex flex-col gap-1.5">
              <p className="t-body-sm text-on-surface-muted">
                {totalSecond == null
                  ? `No exchange rate for ${second} this month, so the ${second} figure can't be shown.`
                  : <>That is {formatMoneyCcy(otherCents ?? 0, otherCcy)} in {otherCcy}.</>}
              </p>
              {totalSecond != null && (
                <div className="inline-flex w-fit items-center rounded-control border border-outline-variant bg-surface-muted p-0.5" role="group" aria-label="Show net worth in">
                  {[main, second].map((c) => (
                    <button
                      key={c}
                      type="button"
                      aria-pressed={leadCcy === c}
                      onClick={() => setLeadSecond(c === second)}
                      className={`num rounded-sm px-3 py-1 ${leadCcy === c ? "t-label bg-surface text-on-surface shadow-[0_1px_2px_rgba(24,24,23,0.04)]" : "t-body-sm text-on-surface-muted transition-colors hover:text-on-surface"}`}
                    >
                      {c}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          <p className="t-body-sm text-on-surface-muted">
            {formatMoney(assetsCents)} in assets, {formatMoney(liabCents)} owed.
            {noBalanceCount > 0 ? ` ${noBalanceCount} ${noBalanceCount === 1 ? "account has" : "accounts have"} no balance yet.` : ""}
          </p>
          {unpriced.map((u) => (
            <p key={u.currency} className="t-body-sm text-on-surface-muted">
              {formatMoneyCcy(u.cents, u.currency)} in {u.currency} is not in the total — there is no exchange rate for {u.currency}. Add one in Settings, under Country and money.
            </p>
          ))}
          {additionsInRange.length === 1 && additionsInRange.map((a) => (
            <p key={a.accountId} className="t-body-sm text-on-surface-muted">
              {a.name} was added {whenText(a.date, today)}. Its balance isn&apos;t counted as a gain.
            </p>
          ))}
          {additionsInRange.length > 1 && (
            <p className="t-body-sm text-on-surface-muted" title={additionsInRange.map((a) => `${a.name}, ${whenText(a.date, today)}`).join("; ")}>
              {additionsInRange.length} accounts were added in this time. Their balances aren&apos;t counted as a gain.
            </p>
          )}
        </div>
        {points.length >= 2 && (
          <div className="inline-flex shrink-0 items-center rounded-control border border-outline-variant bg-surface-muted p-0.5" role="tablist" aria-label="Timeframe">
            {(Object.keys(RANGE_DAYS) as Range[]).map((r) => (
              <button
                key={r}
                type="button"
                role="tab"
                aria-selected={range === r}
                onClick={() => setRange(r)}
                className={`num rounded-sm px-2 py-1 min-[500px]:px-3 ${range === r ? "t-label bg-surface text-on-surface shadow-[0_1px_2px_rgba(24,24,23,0.04)]" : "t-body-sm text-on-surface-muted transition-colors hover:text-on-surface"}`}
              >
                {r}
              </button>
            ))}
          </div>
        )}
      </div>
      {chartPoints.length >= 2 && <NetWorthAreaChart points={chartPoints} today={today} additions={chartAdditions} />}
      {/* C133 point 5: the chart leads to the Net worth report. */}
      <button type="button" onClick={() => nav.go({ page: "reports", tab: "networth" })} className="t-label min-h-9 self-start text-primary hover:underline">
        Net worth over the years →
      </button>
    </>
  );
}

/** The design's area chart: soft evergreen fill under the line, hairline
 *  grid, a dot on the last point, month labels underneath. A dashed
 *  marker with an "Account added" label sits on the point where a new
 *  counted account first appears (C45) — the step there is the new
 *  account joining, not a gain. */
function NetWorthAreaChart({ points, today, additions = [] }: {
  points: { date: string; cents: number }[];
  today: string;
  additions?: { accountId: string; name: string; date: string }[];
}) {
  // Drawn for the width it gets (C52): the viewBox matches the rendered
  // width, so the month labels are a true 11px on a phone instead of a
  // 960-wide desktop chart shrunk to fit. The plot fills the viewBox —
  // no fixed CSS height stretching it, no empty bands above or below.
  const [wrapRef, width] = useElementWidth<HTMLDivElement>(960);
  const W = width, H = 148, base = 122, top = 10;
  const min = Math.min(...points.map((p) => p.cents));
  const max = Math.max(...points.map((p) => p.cents));
  const span = Math.max(1, max - min);
  const x = (i: number) => (i / (points.length - 1)) * W;
  const y = (v: number) => top + (1 - (v - min) / span) * (base - top - 6);
  const line = points.map((p, i) => `${i === 0 ? "M" : "L"} ${x(i).toFixed(1)} ${y(p.cents).toFixed(1)}`).join(" ");
  const labelIdx = [...new Set([0, Math.round((points.length - 1) * 0.25), Math.round((points.length - 1) / 2), Math.round((points.length - 1) * 0.75), points.length - 1])];
  const monthShort = (date: string) => new Date(`${date}T12:00:00`).toLocaleDateString("en-US", { month: "short" });
  const firstLabel = (date: string) => new Date(`${date}T12:00:00`).toLocaleDateString("en-US", { month: "short", year: "numeric" });
  const first = points[0]!;
  const last = points[points.length - 1]!;
  const change = last.cents - first.cents;
  const addedMarks = additions
    .map((a) => ({ ...a, idx: points.findIndex((p) => p.date === a.date) }))
    .filter((a) => a.idx > 0);
  const addedText = addedMarks.map((a) => `${a.name} was added ${whenText(a.date, today)}`).join("; ");
  // C130: the shared readout — the amount at that month and the
  // change from the point before, from the same series the line
  // draws, in the currency the series is kept in.
  const readouts: Readout[] = points.map((p, i) => {
    const prev = i > 0 ? points[i - 1] : undefined;
    const diff = prev ? p.cents - prev.cents : 0;
    return {
      title: monthLabel(p.date.slice(0, 7)),
      lines: [{
        label: "Net worth",
        value: formatMoney(p.cents),
        sub: !prev ? undefined : diff === 0 ? "no change" : `${diff > 0 ? "+" : "−"}${formatMoney(Math.abs(diff))}`,
      }],
      note: i === points.length - 1 && p.date.slice(0, 7) === today.slice(0, 7) ? "so far" : undefined,
    };
  });
  return (
    <div ref={wrapRef}>
    <ChartFrame readouts={readouts} label="Net worth by month">
      {(active) => (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      className="block h-auto w-full overflow-visible"
      role="img"
      aria-label={`Net worth went from ${formatMoney(first.cents)} ${whenText(first.date, today)} to ${formatMoney(last.cents)} ${whenText(last.date, today)} — ${change === 0 ? "no change" : change > 0 ? `up ${formatMoney(change)}` : `down ${formatMoney(-change)}`}${addedText ? `. ${addedText} — a new account's balance is not counted as a gain` : ""}`}
    >
      {[22, 72, 122].map((yy) => <line key={yy} x1="0" y1={yy} x2={W} y2={yy} stroke="#E6E6E2" strokeWidth="1" />)}
      <path d={`${line} L ${W} ${base} L 0 ${base} Z`} fill="#E6F2ED" stroke="none" />
      <path d={line} fill="none" stroke="#0F6B4F" strokeWidth="2.25" strokeLinecap="round" strokeLinejoin="round" />
      {active !== null && points[active] && (
        <>
          <line x1={x(active)} y1={top} x2={x(active)} y2={base} stroke="#0F6B4F" strokeWidth="1" opacity="0.45" />
          <circle cx={x(active)} cy={y(points[active]!.cents)} r="6" fill="#0F6B4F" stroke="#FFFFFF" strokeWidth="2" />
        </>
      )}
      {addedMarks.map((a) => {
        const p = points[a.idx]!;
        const anchor = a.idx === points.length - 1 ? "end" : "middle";
        const tx = a.idx === points.length - 1 ? x(a.idx) - 6 : x(a.idx);
        return (
          <g key={a.accountId}>
            <line x1={x(a.idx)} y1={top} x2={x(a.idx)} y2={base} stroke="#B45309" strokeWidth="1.5" strokeDasharray="4 3" />
            <circle cx={x(a.idx)} cy={y(p.cents)} r="4.5" fill="#B45309" stroke="#FFFFFF" strokeWidth="2" />
            <text x={tx} y={Math.max(11, y(p.cents) - 10)} fill="#92400E" fontSize="11" fontWeight="700" fontFamily="Lato, sans-serif" textAnchor={anchor}>
              Account added
            </text>
          </g>
        );
      })}
      <circle cx={W} cy={y(last.cents)} r="4.5" fill="#0F6B4F" stroke="#FFFFFF" strokeWidth="2" />
      {labelIdx.map((i) => {
        const p = points[i]!;
        const anchor = i === 0 ? "start" : i === points.length - 1 ? "end" : "middle";
        return (
          <text key={p.date} x={x(i)} y="140" fill="#73736E" fontSize="11" fontFamily="Lato, sans-serif" textAnchor={anchor}>
            {i === 0 ? firstLabel(p.date) : monthShort(p.date)}
          </text>
        );
      })}
    </svg>
      )}
    </ChartFrame>
    </div>
  );
}
