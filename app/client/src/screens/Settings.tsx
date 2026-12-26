import { CatTile, GroupTile, PageHeader, PrimaryButton, ViewBySwitch } from "../design";
import { GROUPS_SETTING_KEY, groupIdOf, groupsOf, serializeGroups, useViewBy, type GroupDef } from "../groups";
import {
  ChevronDown, ChevronUp, Database, FilePlus2, GripVertical, History, Link2, MessageSquare, Palette, Plus, RefreshCw,
  Shapes, Trash2, TriangleAlert, Type, Wallet, type LucideProps,
} from "lucide-react";
import { Fragment, useMemo, useRef, useState, type ComponentType, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { useData, useMonth, useAct } from "../data";
import { useNav, LOOKS, applyLook, savedLook, type Look } from "../nav";
import { Button, EmptyState, Sheet, Switch, TextButton, AmountField, parseAmountInput, downloadText, useToast } from "../ui";
import { CategoryPicker, CurrencySelect, KIND_ORDER, kindSortIndex } from "../pickers";
import { formatMoney, toCents } from "../money";
import { annualInfoOf, basePlannedCents, kindOf, mainCurrencyOf, rateFor } from "../adapter";
import { currencyName, currencySymbol, rateQuote, storedRateFromQuote } from "../currency";
import { patchCategoryFields, patchMergeCategories, patchNewCategory, patchSaveRate, patchSetPlan, patchSetting } from "../optimistic";
import { readDemoHousehold } from "../demo-household";
import { RulesScreen } from "./Rules";
import { countryById } from "../countries";
import { shortMonthLabel } from "../say";
import { api } from "../api";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "@space/server/actions";
const FIELDS = actionFields<typeof Actions>();

export type SettingsSection = "categories" | "rules" | "household" | "connections" | "backup" | "activity";

/** A Settings card with an icon (C71): every Settings page is built
 *  from these, so the pages share one look — a white card, a small
 *  tinted icon tile beside the title, then the content. */
function SettingsCard({ icon: Icon, title, children }: {
  icon: ComponentType<LucideProps>; title: string; children: ReactNode;
}) {
  return (
    <section className="card mt-4 flex flex-col gap-3 p-4 min-[900px]:mt-5 min-[900px]:p-5">
      <div className="flex min-h-8 items-center gap-2.5">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-control bg-primary-container text-primary">
          <Icon size={17} aria-hidden />
        </span>
        <h2 className="t-title text-on-surface">{title}</h2>
      </div>
      {children}
    </section>
  );
}

const KIND_LABEL: Record<string, string> = {
  bill: "Monthly bills", everyday: "Everyday spending", annual: "Non-Monthly/Annual", irregular: "Non-Monthly/Annual", saving: "Saving", income: "Income", transfer: "Transfers",
};

export function Settings({ section }: { section?: SettingsSection }) {
  if (section === "categories") return <CategoriesManager />;
  if (section === "rules") return <RulesScreen />;
  if (section === "activity") return <ActivityLog />;
  if (section === "backup") return <BackupRestore />;
  if (section === "connections") return <Connections />;
  return <SettingsHome />;
}

function SettingsHome() {
  const data = useData();
  const { today } = useMonth();
  const nav = useNav();
  const act = useAct();
  const [yearOpen, setYearOpen] = useState(false);
  const [removeYearOpen, setRemoveYearOpen] = useState(false);
  const [disconnectOpen, setDisconnectOpen] = useState(false);
  const simple = data.settings.budget_mode === "simple";
  const [look, setLook] = useState<Look>(() => savedLook());
  const [writerName, setWriterName] = useState(data.writerId);
  const dailyQ = useQuery({ queryKey: ["daily-message"], queryFn: () => api.getDailyMessage({ household: readDemoHousehold() }) });
  const thisYear = today.slice(0, 4); // the plan to copy from
  const nextYear = String(Number(thisYear) + 1);
  // Q17: a started year can be taken back while nothing in it has been
  // edited — the server refuses once a plan change lands in that year.
  const startedNext = data.planYears.includes(Number(nextYear));

  return (
    <>
      <PageHeader onBack={nav.back}>Settings</PageHeader>

      {/* Two columns on desktop (C71), so Settings is a page of cards,
          not one long list. */}
      <div className="min-[900px]:grid min-[900px]:grid-cols-2 min-[900px]:items-start min-[900px]:gap-x-5">
      <SettingsCard icon={Palette} title="How it looks">
        <p className="text-sm text-[var(--ink-2)]">Kept on this device, not in the sheet.</p>
        <div className="mt-2 flex flex-wrap gap-2" role="group" aria-label="Look">
          {LOOKS.map((l) => (
            <Button key={l.id} look={look === l.id ? "main" : "plain"} aria-pressed={look === l.id} onClick={() => { setLook(l.id); applyLook(l.id); }}>
              {l.name}
            </Button>
          ))}
        </div>
        <div className="mt-2 flex min-h-12 items-center justify-between gap-3 border-b border-[var(--rule)] py-2">
          <span>
            Simple budget
            <span className="block text-sm font-normal text-[var(--ink-2)]">Everyday categories show as one number. Monthly bills, irregular spending and goals stay as they are.</span>
          </span>
          <Switch
            label="Simple budget"
            checked={simple}
            onChange={(v) => void act(() => api.saveSetting({ key: "budget_mode", value: v ? "simple" : "categories" }), {
              toast: v ? "Everyday spending is one number now." : "Everyday categories are listed again.",
            })}
          />
        </div>
      </SettingsCard>

      <SettingsCard icon={Wallet} title="The budget">
        <SettingsLink label="Categories" hint="Add, rename, merge, turn rollover on" onClick={() => nav.go({ page: "settings", section: "categories" })} />
        <SettingsLink label="Rules" hint="How purchases get filed on their own" onClick={() => nav.go({ page: "settings", section: "rules" })} />
        <SettingsLink label={`Start ${nextYear}`} hint="Copies category names and monthly amounts, nothing else" onClick={() => setYearOpen(true)} />
        {startedNext && (
          <SettingsLink label={`Remove ${nextYear}`} hint="Takes back the year you started — only while nothing in it has been edited" onClick={() => setRemoveYearOpen(true)} />
        )}
        <SettingsLink label="Close a month" hint="Move what's left, check transfers, finish up" onClick={() => nav.go({ page: "close-month" })} />
      </SettingsCard>

      <CountryAndMoney />

      <SettingsCard icon={MessageSquare} title="Today's message">
        <p>
          {dailyQ.data?.text ? dailyQ.data.text : "Nothing needs you today."}
        </p>
        <p className="text-sm text-[var(--ink-2)]">One message a day, only when something needs you — written by the app from the numbers, never an AI.</p>
      </SettingsCard>

      <SettingsCard icon={RefreshCw} title="Sync">
        <label className="block">
          <span className="font-semibold">Your sync name</span>
          <span className="block text-sm font-normal text-[var(--ink-2)]">The name your saves are stamped with in the sheet's Sync tab. Kept in this app, not the sheet.</span>
          <span className="mt-1 flex gap-2">
            <input
              {...FIELDS.setWriterId.writerId}
              aria-label="Your sync name"
              value={writerName}
              onChange={(e) => setWriterName(e.target.value)}
              className="min-h-12 min-w-0 flex-1 border-b-2 border-[var(--ink)] bg-transparent text-base outline-none"
            />
            <Button onClick={() => void act(() => api.setWriterId({ writerId: writerName }), { toast: "Sync name saved." })}>Save</Button>
          </span>
        </label>
        <SettingsLink label="Google Sheet" hint="What's waiting, what failed, past batches" onClick={() => nav.go({ page: "sheet" })} />
      </SettingsCard>

      <SettingsCard icon={Type} title="Section names">
        <p className="text-sm text-[var(--ink-2)]">The parts of the budget. Each name saves by itself when you leave the box — renaming changes it everywhere, for both of you.</p>
        {(["bill", "everyday", "nonmonthly", "saving"] as const).map((kind) => (
          <SectionNameRow key={kind} kind={kind} current={data.settings[`section_${kind}`] ?? ""} />
        ))}
      </SettingsCard>

      <SettingsCard icon={Database} title="Your data">
        <SettingsLink label="Connections" hint="The one sheet this app reads and writes" onClick={() => nav.go({ page: "settings", section: "connections" })} />
        <SettingsLink label="Backup and restore" hint="Download everything as files, or bring a backup back" onClick={() => nav.go({ page: "settings", section: "backup" })} />
        <SettingsLink label="Activity" hint="Every change, with Undo" onClick={() => nav.go({ page: "settings", section: "activity" })} />
        <p className="text-sm text-[var(--ink-2)]">
          Everything comes from your one sheet{data.workbookTitle ? <>, “{data.workbookTitle}”</> : ""}; a working copy sits on this device and is refreshed from it. The app sends your data nowhere else.
        </p>
      </SettingsCard>

      <SettingsCard icon={TriangleAlert} title="Danger area">
        <div>
          <Button look="danger" onClick={() => setDisconnectOpen(true)}>Disconnect and delete my data</Button>
          <p className="mt-2 text-sm text-[var(--ink-2)]">
            Removes the working copy on this device and forgets which sheet the app uses. The sheet itself is not deleted.
          </p>
        </div>
      </SettingsCard>
      </div>

      <StartNextYear open={yearOpen} onClose={() => setYearOpen(false)} year={nextYear} fromYear={thisYear} />
      <Sheet title={`Remove ${nextYear}`} open={removeYearOpen} onClose={() => setRemoveYearOpen(false)}>
        <p>
          This deletes the {nextYear} plan and income tabs and unlinks their lines. It only works while no plan
          amount in {nextYear} has been edited since the year was started — if one has, you'll be told and nothing is removed.
        </p>
        <div className="mt-5 flex gap-3">
          <Button
            look="danger"
            onClick={() => void act(() => api.removeStartedYear({ year: Number(nextYear) }), { toast: `${nextYear} removed.` }).then((r) => { if (r) setRemoveYearOpen(false); })}
          >
            Remove {nextYear}
          </Button>
          <Button onClick={() => setRemoveYearOpen(false)}>Keep it</Button>
        </div>
      </Sheet>
      <Sheet title="Disconnect and delete my data" open={disconnectOpen} onClose={() => setDisconnectOpen(false)}>
        <p>
          The app will forget the sheet's address and delete its working copy from this device. Your sheet, and everything in it, stays exactly as it is.
        </p>
        <div className="mt-5 flex gap-3">
          <Button
            look="danger"
            onClick={() => void act(() => api.disconnectAndDelete({}), {}).then(() => window.location.reload())}
          >
            Delete my data here
          </Button>
          <Button onClick={() => setDisconnectOpen(false)}>Keep everything</Button>
        </div>
      </Sheet>
    </>
  );
}

/** A quoted rate's number, the way a person would write it: whole
 *  numbers plain, small ones with enough decimals to be exact. */
const fmtQuoteValue = (v: number): string =>
  v <= 0 ? "" : String(Number(v.toFixed(v >= 100 ? 2 : v >= 1 ? 4 : 6)));

/** Country and money (C104): the main currency every total is shown
 *  in, an optional second currency shown beside net worth, and the
 *  exchange rates — today's from Frankfurter, each month keeping the
 *  rate it had, any of them fixable by hand. Changing a currency here
 *  changes only what is shown; stored amounts never move, and changing
 *  back loses nothing. */
function CountryAndMoney() {
  const data = useData();
  const act = useAct();
  const nav = useNav();
  const { month } = useMonth();
  // C121.3: the rate source's own currency list, read live — the
  // pickers below hold every currency it offers (the built-in list
  // is the fallback while this loads or if it fails).
  const fxCurrenciesQ = useQuery({ queryKey: ["fx-currencies"], queryFn: () => api.getFxCurrencies({}) });
  const fxCodes = useMemo(() => (fxCurrenciesQ.data?.currencies ?? []).map((c) => c.code), [fxCurrenciesQ.data]);
  const main = mainCurrencyOf(data);
  const second = data.settings.second_currency ?? "";
  const [rateCcy, setRateCcy] = useState("");
  const [rateMonth, setRateMonth] = useState(month);
  const [rateText, setRateText] = useState("");
  const [rateError, setRateError] = useState("");
  const [fetching, setFetching] = useState(false);
  // C124: one row per setting, each opening its own sheet.
  const [moneySheet, setMoneySheet] = useState<null | "country" | "main" | "second" | "rates">(null);

  const heldCurrencies = useMemo(() => {
    const set = new Set<string>();
    for (const a of data.accounts) if (a.currency) set.add(a.currency.toUpperCase());
    for (const h of data.holdings) if (h.currency) set.add(h.currency.toUpperCase());
    for (const o of data.owed) if (o.status === "open" && o.currency) set.add(o.currency.toUpperCase());
    if (second) set.add(second.toUpperCase());
    set.delete(main);
    set.delete("USD");
    return [...set].sort();
  }, [data, main, second]);
  const formCcy = rateCcy || heldCurrencies[0] || "";
  const recentRates = useMemo(
    () => [...data.rates].sort((a, b) => b.month.localeCompare(a.month) || a.currency.localeCompare(b.currency)).slice(0, 8),
    [data.rates],
  );

  // C119a: the rate is asked in the person's own terms — the main
  // currency against the other one, in the direction with the larger
  // number ("1 USD = ₹ …", also when the rupee is the main currency)
  // — and converted to the stored per-USD rate only when saving.
  const quote = formCcy
    ? rateQuote(main, formCcy, rateFor(data, rateMonth, main), rateFor(data, rateMonth, formCcy))
    : null;
  const saveRate = async () => {
    const typed = Number(rateText);
    if (!formCcy || !quote) { setRateError("Choose a currency first."); return; }
    if (!Number.isFinite(typed) || typed <= 0) {
      setRateError(`Enter the rate: how many ${quote.to} make one ${quote.from}.`);
      return;
    }
    const stored = storedRateFromQuote(quote, main, formCcy, typed, rateFor(data, rateMonth, main));
    if (stored == null) {
      setRateError(`There is no rate for ${main} yet, so this one cannot be worked out. Fix a rate for ${main} against US dollars first.`);
      return;
    }
    setRateError("");
    const rate = Number(stored.toFixed(6));
    const r = await act(() => api.saveRate({ month: rateMonth, currency: formCcy, rate }), {
      toast: `Rate saved: 1 ${quote.from} = ${rateText} ${quote.to} for ${shortMonthLabel(rateMonth)}.`,
      optimistic: (d) => patchSaveRate(d, { month: rateMonth, currency: formCcy, rate }),
    });
    if (r) setRateText("");
  };

  const toast = useToast();
  const fetchRates = async () => {
    setFetching(true);
    const r = await act(() => api.refreshFxRates({}), {});
    setFetching(false);
    if (r) {
      const backfilled = r.backfilled ?? 0;
      toast(r.skipped
        ? "Today's rates are already saved — they are fetched once a day."
        : r.fetched + backfilled > 0
          ? `Saved ${r.fetched + backfilled} rate${r.fetched + backfilled === 1 ? "" : "s"} from Frankfurter${backfilled > 0 ? `, ${backfilled} of ${backfilled === 1 ? "it" : "them"} for a past month` : ""}.`
          : "No foreign currencies to price right now.");
    }
  };

  const selectCls = "min-h-11 w-full rounded-control border border-[var(--outline)] bg-transparent px-2 text-base";
  const countryName = countryById(data.settings.country)?.name ?? "Not set at setup";
  // C133 point 6: the hint names EVERY currency in use, not just
  // the first — choosing NOK as the second currency must not leave
  // the line reading "1 USD = 94 INR".
  const rateRowValue = (() => {
    if (heldCurrencies.length === 0) return "Only the main currency";
    return heldCurrencies.join(", ");
  })();
  return (
    <SettingsCard icon={Wallet} title="Country and money">
      {/* C124: one line per setting; each opens its own sheet, and
          each sheet explains itself in one sentence. */}
      <SettingsLink label="Country" hint={countryName} onClick={() => setMoneySheet("country")} />
      <SettingsLink label="Main currency" hint={main} onClick={() => setMoneySheet("main")} />
      <SettingsLink label="Also show net worth in" hint={second || "None"} onClick={() => setMoneySheet("second")} />
      <SettingsLink label="Exchange rates" hint={rateRowValue} onClick={() => setMoneySheet("rates")} />

      <Sheet title="Country" open={moneySheet === "country"} onClose={() => setMoneySheet(null)}>
        <p className="text-sm text-[var(--ink-2)]">Where you live decides the payslip type and first guesses only — each account and thing says where it is, and that is what the totals use. It never changes on its own.</p>
        <p className="mt-3 font-semibold">{countryName}</p>
        <div className="mt-3">
          <Button onClick={() => { setMoneySheet(null); nav.go({ page: "country-setup" }); }}>Change country</Button>
        </div>
      </Sheet>

      <Sheet title="Main currency" open={moneySheet === "main"} onClose={() => setMoneySheet(null)}>
        <p className="text-sm text-[var(--ink-2)]">Every total is shown in this currency; amounts you stored stay in their own currencies.</p>
        <CurrencySelect
          ariaLabel="Main currency"
          className={`${selectCls} mt-3`}
          value={main}
          extraCodes={fxCodes}
          onChange={(code) => void act(() => api.saveSetting({ key: "currency", value: code }), { toast: `Totals now show in ${code}.`, optimistic: (d) => patchSetting(d, "currency", code) })}
        />
      </Sheet>

      <Sheet title="Also show net worth in" open={moneySheet === "second"} onClose={() => setMoneySheet(null)}>
        <p className="text-sm text-[var(--ink-2)]">One more currency shown beside the net worth total. None — the first choice — means only the main currency appears, with no currency switch and no rate lines anywhere.</p>
        <CurrencySelect
          ariaLabel="Also show net worth in"
          className={`${selectCls} mt-3`}
          value={second}
          includeBlankLabel="None"
          exclude={[main]}
          extraCodes={fxCodes}
          onChange={(code) => void act(() => api.saveSetting({ key: "second_currency", value: code }), { toast: code ? `Net worth will also show in ${code}.` : "Net worth shows in the main currency only.", optimistic: (d) => patchSetting(d, "second_currency", code) })}
        />
      </Sheet>

      <Sheet title="Exchange rates" open={moneySheet === "rates"} onClose={() => setMoneySheet(null)}>
        <p className="text-sm text-[var(--ink-2)]">One line for each currency in use; each month keeps the rate it had. A currency with no rate keeps its own amount on screen and is not in the total — fix one by hand below.</p>
        {heldCurrencies.length > 0 && (
          <ul className="mt-2 flex flex-col gap-1">
            {heldCurrencies.map((c) => {
              const r = rateFor(data, month, c);
              // The latest saved line for this currency carries its
              // date and source.
              const latest = [...data.rates].filter((x) => x.currency.toUpperCase() === c).sort((x, y) => y.month.localeCompare(x.month))[0];
              // A row for the main currency itself quotes against the
              // dollar pivot — "1 INR = 1 INR" would say nothing.
              const q = c === main
                ? rateQuote("USD", c, 1, r)
                : rateQuote(main, c, rateFor(data, month, main), r);
              return (
                <li key={c} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 text-sm">
                  <span className="whitespace-nowrap">{c} — {currencyName(c)}</span>
                  <span className="num whitespace-nowrap text-[var(--ink-2)]">
                    {r == null
                      ? "no rate yet — not in the total"
                      : `1 ${q.from} = ${fmtQuoteValue(q.value)} ${q.to}${latest ? ` · ${shortMonthLabel(latest.month)} · ${latest.source || "rate"}` : ` (${shortMonthLabel(month)})`}`}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
        <div className="mt-2">
          <Button onClick={() => void fetchRates()} disabled={fetching}>{fetching ? "Getting rates…" : "Get today's rates"}</Button>
        </div>
        {recentRates.length > 0 && (
          <ul className="mt-3 flex flex-col gap-1 border-t border-[var(--rule)] pt-2">
            {recentRates.map((r, i) => {
              const q = r.currency === main
                ? rateQuote("USD", r.currency, 1, r.rate)
                : rateQuote(main, r.currency, rateFor(data, r.month, main), r.rate);
              return (
                <li key={`${r.month}-${r.currency}-${i}`} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 text-sm">
                  {/* C123: the month (and the quote) never breaks in
                      the middle of a word — a narrow row wraps
                      BETWEEN the two parts instead. */}
                  <span className="whitespace-nowrap">{r.currency} · {shortMonthLabel(r.month)}</span>
                  <span className="num whitespace-nowrap text-[var(--ink-2)]">1 {q.from} = {fmtQuoteValue(q.value)} {q.to} — {r.source || "rate"}</span>
                </li>
              );
            })}
          </ul>
        )}

      <div className="mt-4 border-t border-[var(--rule)] pt-3">
        <p className="font-semibold">Fix a rate by hand</p>
        <p className="text-sm text-[var(--ink-2)]">For one currency and one month. A rate fixed by hand is never overwritten by the daily fetch.</p>
        <div className="mt-2 grid grid-cols-2 gap-2 min-[500px]:grid-cols-[1fr_1fr_1.5fr]">
          <label className="block">
            <span className="sr-only">Currency for the hand-fixed rate</span>
            {/* C121.3: EVERY currency the rate source offers is here
                (with a search box, common ones first) — this list
                used to stop at the first 40, so most currencies
                could never be picked for a hand-fixed rate. */}
            <CurrencySelect
              ariaLabel="Currency for the hand-fixed rate"
              className={selectCls}
              value={formCcy}
              exclude={["USD", main]}
              extraCodes={fxCodes}
              common={heldCurrencies}
              onChange={setRateCcy}
            />
          </label>
          <label className="block">
            <span className="sr-only">Month for the hand-fixed rate</span>
            <input {...FIELDS.saveRate.month} type="month" aria-label="Month for the hand-fixed rate" className={selectCls} value={rateMonth} onChange={(e) => setRateMonth(e.target.value)} />
          </label>
          <label className="block max-[499px]:col-span-2">
            <span className="sr-only">{quote ? `Rate: how many ${quote.to} make one ${quote.from}` : "Rate"}</span>
            <span className="flex min-h-11 items-center gap-1.5 rounded-control border border-[var(--outline)] px-2">
              <span className="t-body shrink-0 whitespace-nowrap text-on-surface-muted">1 {quote ? currencySymbol(quote.from) : main} =</span>
              <input
                {...FIELDS.saveRate.rate}
                type="number"
                inputMode="decimal"
                aria-label={quote ? `Rate: how many ${quote.to} make one ${quote.from}` : "Rate"}
                className="t-body min-w-0 flex-1 bg-transparent outline-none"
                value={rateText}
                onChange={(e) => setRateText(e.target.value)}
                placeholder={quote && quote.value > 0 ? fmtQuoteValue(quote.value) : ""}
              />
              <span className="t-body shrink-0 text-on-surface-muted">{quote ? currencySymbol(quote.to) : ""}</span>
            </span>
          </label>
        </div>
        {quote && (
          <p className="mt-1.5 text-sm text-[var(--ink-2)]">
            That reads: one {quote.from} is worth this many {quote.to} in {shortMonthLabel(rateMonth)}.
          </p>
        )}
        {rateError && <p className="mt-1 text-sm text-[var(--bad)]">{rateError}</p>}
        <div className="mt-2">
          <Button onClick={() => void saveRate()}>Save the rate</Button>
        </div>
        <p className="mt-2 text-sm text-[var(--ink-2)]">
          Amounts already stored are never changed by a rate; only the totals convert.
        </p>
      </div>
      </Sheet>
    </SettingsCard>
  );
}

function SettingsLink({ label, hint, onClick }: { label: string; hint: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="flex min-h-14 w-full items-center justify-between gap-3 border-b border-[var(--rule)] text-left">
      <span>
        <span className="block font-semibold">{label}</span>
        <span className="block text-sm text-[var(--ink-2)]">{hint}</span>
      </span>
      <span aria-hidden className="text-xl text-[var(--ink-2)]">›</span>
    </button>
  );
}

function StartNextYear({ open, onClose, year, fromYear }: { open: boolean; onClose: () => void; year: string; fromYear: string }) {
  const act = useAct();
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof api.startNextYearPreview>> | null>(null);
  const [busy, setBusy] = useState(false);

  const [loadError, setLoadError] = useState("");
  const load = async () => {
    setBusy(true);
    setLoadError("");
    try {
      setPreview(await api.startNextYearPreview({ year: Number(fromYear) }));
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : "That didn't go through.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet title={`Start ${year}`} open={open} onClose={onClose}>
      {!preview && (
        <>
          <p>
            Starting a new year copies category names and monthly amounts only. This month's edits, moves and balances don't carry over,
            except that categories with rollover on start January with what they have left.
          </p>
          <Button look="main" className="mt-4" disabled={busy} onClick={() => void load()}>{busy ? "Reading…" : "Show me what would be copied"}</Button>
        </>
      )}
      {loadError && <p role="alert" className="mt-3 text-[var(--over)]">{loadError}</p>}
      {preview && (
        <>
          <p className="font-semibold">{preview.lines.length} categories, {formatMoney(preview.lines.reduce((sum, l) => sum + l.monthlyCents, 0))} a month in total.</p>
          <ul className="mt-3 max-h-64 overflow-y-auto">
            {preview.lines.map((l) => {
              const opening = preview.rollover.find((r) => r.categoryId === l.categoryId);
              return (
                <li key={l.categoryId} className="flex min-h-10 items-center justify-between border-b border-[var(--rule)]">
                  <span>{l.name}</span>
                  <span className="num">{formatMoney(l.monthlyCents)}{opening && opening.decemberLeftCents > 0 ? ` · starts with ${formatMoney(opening.decemberLeftCents)}` : ""}</span>
                </li>
              );
            })}
          </ul>
          <div className="mt-5 flex gap-3">
            <Button
              look="main"
              onClick={() => void act(() => api.startNextYear({ year: Number(fromYear) }), { toast: `${year} is ready in the budget.` }).then((r) => { if (r) onClose(); })}
            >
              Start {year} with these
            </Button>
            <Button onClick={onClose}>Not yet</Button>
          </div>
        </>
      )}
    </Sheet>
  );
}

function Connections() {
  const data = useData();
  const nav = useNav();
  const act = useAct();
  const [workbook, setWorkbook] = useState("");
  const [sheetName, setSheetName] = useState("__Household__budget");
  return (
    <>
      <PageHeader onBack={nav.back} backLabel="Settings">Connections</PageHeader>
      <p className="mt-2 text-[var(--ink-2)]">
        One Google Sheet{data.workbookTitle ? <> — “{data.workbookTitle}”</> : ""}. Its address is kept in the app's own settings, never in the app itself.
      </p>
      <div className="min-[900px]:grid min-[900px]:grid-cols-2 min-[900px]:items-start min-[900px]:gap-x-5">
        <SettingsCard icon={Link2} title="Connect a sheet">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void act(() => api.saveDeploymentConfig({ workbook: workbook.trim() }), {
                toast: "Sheet connected. Reading it now.",
              });
            }}
          >
            <label className="block">
              <span className="font-semibold">Your budget sheet — any name is fine</span>
              <input {...FIELDS.saveDeploymentConfig.workbook} value={workbook} onChange={(e) => setWorkbook(e.target.value)} required className="mt-1 min-h-12 w-full border-b-2 border-[var(--ink)] bg-transparent font-mono text-sm outline-none" />
            </label>
            {data.configured && <p className="mt-2 text-sm text-[var(--ink-2)]">Connected now — paste a new address only to point the app at a different sheet.</p>}
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <Button look="main" type="submit">Save and read it</Button>
              <TextButton onClick={() => void act(() => api.refreshData({}), { toast: "Read fresh from the sheet." })}>Read the sheet again now</TextButton>
            </div>
            {workbook.trim().length >= 10 && (
              <a className="mt-2 inline-block min-h-11 font-semibold underline decoration-2 underline-offset-4" href={`https://docs.google.com/spreadsheets/d/${workbook.trim()}`} target="_blank" rel="noreferrer">
                Open the sheet
              </a>
            )}
          </form>
        </SettingsCard>
        <SettingsCard icon={FilePlus2} title="Create a new sheet">
          <p className="text-[var(--ink-2)]">
            A brand-new sheet, with every tab and column in place, and the app pointed at it instead.
          </p>
          <label className="block">
            <span className="font-semibold">What the sheet is called</span>
            <input {...FIELDS.createWorkbook.name} value={sheetName} onChange={(e) => setSheetName(e.target.value)} aria-label="Name for the new sheet" className="mt-1 min-h-12 w-full border-b-2 border-[var(--ink)] bg-transparent text-base outline-none" />
          </label>
          <p className="text-sm text-[var(--ink-2)]">“__Household__budget” is filled in as a suggestion — change it to any name you like.</p>
          <div>
            <Button
              onClick={() => void act(() => api.createWorkbook({ name: sheetName, replaceExisting: true }), { toast: "New sheet created. Reading it now." })}
            >
              Create a new sheet
            </Button>
          </div>
        </SettingsCard>
      </div>
    </>
  );
}

function BackupRestore() {
  const nav = useNav();
  const act = useAct();
  const fileRef = useRef<HTMLInputElement>(null);
  const [message, setMessage] = useState("");

  const download = async () => {
    try {
      const r = await api.exportBackup({});
      downloadText(`budget-backup.json`, r.json, "application/json");
      setMessage("Backup downloaded. Keep it somewhere safe — it holds your whole budget.");
    } catch {
      setMessage("The backup couldn't be made just now. Try again in a moment.");
    }
  };

  const restore = async (file: File) => {
    try {
      const json = await file.text();
      JSON.parse(json);
      const r = await act(() => api.importBackup({ json }), {});
      if (r) {
        const total = Object.values(r.counts).reduce((sum, n) => sum + n, 0);
        setMessage(`Restored ${total} rows that were missing. Rows already here were left alone.`);
      }
    } catch {
      setMessage("That file doesn't look like a backup from this app.");
    }
  };

  return (
    <>
      <PageHeader onBack={nav.back} backLabel="Settings">Backup and restore</PageHeader>
      <SettingsCard icon={Database} title="One file with everything">
        <p className="text-[var(--ink-2)]">
          Purchases, accounts, goals and their history, rules, recurring charges, the plan for every year. Restoring adds back rows that are missing; it never overwrites what's here.
        </p>
        <div className="flex flex-wrap gap-3">
          <Button look="main" onClick={() => void download()}>Download a backup</Button>
          <Button onClick={() => fileRef.current?.click()}>Restore from a file</Button>
        </div>
        <input
          ref={fileRef} type="file" accept=".json,application/json" className="sr-only" aria-label="Choose a backup file"
          onChange={(e) => { const f = e.target.files?.[0]; if (f) void restore(f); }}
        />
        {message && <p role="status">{message}</p>}
      </SettingsCard>
    </>
  );
}

function ActivityLog() {
  const data = useData();
  const nav = useNav();
  const act = useAct();
  const rows = data.actionLog;
  return (
    <>
      <PageHeader onBack={nav.back} backLabel="Settings">Activity</PageHeader>
      <p className="mt-2 text-[var(--ink-2)]">Every change made in the app, newest first. Anything with an Undo button can be taken back.</p>
      {rows.length === 0 && <EmptyState title="Nothing yet." body="Changes you make will be written down here." />}
      {rows.length > 0 && (
        <section className="card mt-4 p-4 min-[900px]:p-5" aria-label="Changes">
          <p className="flex items-center gap-2 text-sm font-semibold text-[var(--ink-2)]">
            <History size={15} aria-hidden /> Newest first
          </p>
          <ul>
            {rows.map((r) => (
              <li key={r.actionId} className="flex min-h-14 items-center justify-between gap-3 border-b border-[var(--rule)] py-2">
                <span className="min-w-0">
                  <span className="block">{r.summary}</span>
                  <span className="block text-sm text-[var(--ink-2)]">
                    {new Date(r.at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}
                    {r.actor ? ` · by ${r.actor}` : ""}
                    {r.undoneBy ? " · undone" : ""}{r.undoOf ? " · this was an undo" : ""}
                  </span>
                </span>
                {r.canUndo && (
                  <Button onClick={() => void act(() => api.undo({ actionId: r.actionId }), { toast: "Undone." })}>Undo</Button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

function CategoriesManager() {
  const data = useData();
  const { month } = useMonth();
  const nav = useNav();
  const act = useAct();
  // C141: the list is headed by Type (as always) or by Group — the
  // Group view is where groups are made, renamed, reordered,
  // recoloured and removed, and where a category is dragged from
  // one group to another.
  const [viewBy, setViewBy] = useViewBy("settings");
  const [editId, setEditId] = useState<string | null>(null);
  const [newOpen, setNewOpen] = useState(false);
  const [mergeFrom, setMergeFrom] = useState<string | null>(null);
  const [groupEdit, setGroupEdit] = useState<GroupDef | null>(null);
  const [newGroupOpen, setNewGroupOpen] = useState(false);
  const [removeGroup, setRemoveGroup] = useState<GroupDef | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [overGroup, setOverGroup] = useState<string | null>(null);

  const groups = useMemo(() => groupsOf(data), [data]);
  const cats = useMemo(() => data.categories.filter((c) => c.categoryId), [data]);
  const editing = cats.find((c) => c.categoryId === editId);
  const membersOf = (gid: string) => cats
    .filter((c) => groupIdOf(data, c) === gid)
    .sort((a, b) => a.name.localeCompare(b.name));
  const monthlyOf = (c: CatRow) => annualInfoOf(c)
    ? basePlannedCents(data, c.categoryId, month)
    : toCents(c.baseMonthlyAmount ?? 0);

  /** The saveCategory call for a field-only change: name and stored
   *  kind ride along unchanged, the one field differs. */
  const saveArgs = (c: CatRow, over: { kind?: string; groupId?: string; active?: boolean } = {}) => ({
    id: c.categoryId,
    name: c.name,
    kind: (over.kind ?? KIND_ORDER.find((k) => k === c.kind) ?? "everyday") as (typeof KIND_ORDER)[number],
    group: c.grp,
    ...(over.groupId !== undefined ? { groupId: over.groupId } : {}),
    ...(over.active !== undefined ? { active: over.active } : {}),
  });

  const saveGroups = async (next: GroupDef[], undoToast: string) => {
    const value = serializeGroups(next);
    await act(() => api.saveSetting({ key: GROUPS_SETTING_KEY, value }), {
      optimistic: (d) => patchSetting(d, GROUPS_SETTING_KEY, value),
      undoToast,
    });
  };

  const moveCategory = async (c: CatRow, gid: string) => {
    if (groupIdOf(data, c) === gid) return;
    const g = groups.find((x) => x.id === gid);
    await act(() => api.saveCategory(saveArgs(c, { groupId: gid })), {
      optimistic: (d) => patchCategoryFields(d, c.categoryId, { groupId: gid }),
      undoToast: `${c.name} is in ${g?.name ?? "the group"} now — no money moved.`,
    });
  };

  const changeKind = async (c: CatRow, kind: string) => {
    await act(() => api.saveCategory(saveArgs(c, { kind })), {
      optimistic: (d) => patchCategoryFields(d, c.categoryId, { kind }),
      undoToast: `${c.name} is ${KIND_LABEL[kind] ?? kind} now.`,
    });
  };

  const toggleActive = async (c: CatRow, on: boolean) => {
    await act(() => api.saveCategory(saveArgs(c, { active: on })), {
      optimistic: (d) => patchCategoryFields(d, c.categoryId, { active: on }),
      undoToast: on ? `${c.name} is back in use.` : `${c.name} is off — hidden from the lists, its history kept.`,
    });
  };

  const moveGroup = async (g: GroupDef, dir: -1 | 1) => {
    const at = groups.findIndex((x) => x.id === g.id);
    const to = at + dir;
    if (at < 0 || to < 0 || to >= groups.length) return;
    const next = [...groups];
    const [moved] = next.splice(at, 1);
    next.splice(to, 0, moved!);
    await saveGroups(next, `${g.name} moved ${dir < 0 ? "up" : "down"}.`);
  };

  /** Removing a group never loses a category: each one is moved to
   *  the group the person picks first, then the group goes. One
   *  change, one Undo. */
  const removeGroupTo = async (g: GroupDef, destId: string) => {
    const members = membersOf(g.id);
    const dest = groups.find((x) => x.id === destId);
    const value = serializeGroups(groups.filter((x) => x.id !== g.id));
    await act(async () => {
      for (const c of members) await api.saveCategory(saveArgs(c, { groupId: destId }));
      return api.saveSetting({ key: GROUPS_SETTING_KEY, value });
    }, {
      optimistic: (d) => {
        let out = patchSetting(d, GROUPS_SETTING_KEY, value);
        for (const c of members) out = patchCategoryFields(out, c.categoryId, { groupId: destId });
        return out;
      },
      undoToast: `${g.name} is gone — its categories are in ${dest?.name ?? "another group"} now.`,
    });
    setRemoveGroup(null);
  };

  const catControls = (c: CatRow) => (
    <>
      <select
        aria-label={`Type for ${c.name}`}
        value={KIND_ORDER.find((k) => k === c.kind) ?? "everyday"}
        onChange={(e) => void changeKind(c, e.target.value)}
        className="min-h-10 max-w-36 shrink-0 rounded-control border border-outline-variant bg-transparent px-1.5 text-sm"
      >
        {KIND_ORDER.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
      </select>
      <Switch label={`Switch ${c.name} on or off`} checked={c.active} onChange={(on) => void toggleActive(c, on)} />
    </>
  );

  const catRow = (c: CatRow, tile: ReactNode, sub: string) => (
    <li
      key={c.categoryId}
      draggable
      onDragStart={(e) => { setDragId(c.categoryId); e.dataTransfer.effectAllowed = "move"; }}
      onDragEnd={() => { setDragId(null); setOverGroup(null); }}
      className={dragId === c.categoryId ? "opacity-50" : ""}
    >
      <div className="flex min-h-12 flex-wrap items-center gap-x-2.5 gap-y-1 border-b border-[var(--rule)] py-1.5">
        <span aria-hidden className="shrink-0 cursor-grab text-[var(--ink-2)]" title="Drag to another group">
          <GripVertical size={16} />
        </span>
        <button
          type="button"
          onClick={() => setEditId(c.categoryId)}
          className="flex min-h-11 min-w-0 flex-1 basis-44 items-center gap-3 text-left"
          aria-label={`Change ${c.name}`}
        >
          {tile}
          <span className="min-w-0 flex-1">
            <span className={`block truncate ${c.active ? "" : "text-[var(--ink-2)]"}`}>
              {c.name}{!c.active && " · off"}{c.rollover ? " · rolls over" : ""}
            </span>
            <span className="block text-sm text-[var(--ink-2)]">{sub}</span>
          </span>
          <span className="num shrink-0 text-[var(--ink-2)]">{formatMoney(monthlyOf(c))}/mo</span>
        </button>
        <span className="ml-auto flex items-center gap-2.5">{catControls(c)}</span>
      </div>
    </li>
  );

  const typeCats = useMemo(
    () => [...cats].sort((a, b) => kindSortIndex(kindOf(a)) - kindSortIndex(kindOf(b)) || a.name.localeCompare(b.name)),
    [cats],
  );

  return (
    <>
      <PageHeader
        onBack={nav.back}
        backLabel="Settings"
        right={(
          <PrimaryButton onClick={() => setNewOpen(true)}>
            <Plus size={17} aria-hidden /> New category
          </PrimaryButton>
        )}
      >
        Categories
      </PageHeader>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <ViewBySwitch value={viewBy} onChange={setViewBy} />
        {viewBy === "group" && (
          <Button onClick={() => setNewGroupOpen(true)}>
            <Plus size={16} aria-hidden /> New group
          </Button>
        )}
      </div>
      <p className="mt-2 text-sm text-[var(--ink-2)]">
        A group is what a category is about; its type is how it is planned. Drag a category by its handle to move it to another group — no money moves when you do.
      </p>

      {viewBy === "type" ? (
        <section className="card mt-4 p-4 min-[900px]:mt-5 min-[900px]:p-5" aria-label="All categories by type">
          <ul>
            {typeCats.map((c, i) => {
              const kind = kindOf(c);
              const header = i === 0 || KIND_LABEL[kindOf(typeCats[i - 1]!)] !== KIND_LABEL[kind];
              const group = groups.find((g) => g.id === groupIdOf(data, c));
              return (
                <Fragment key={c.categoryId}>
                  {header && (
                    <li aria-hidden>
                      <p className={`flex items-center gap-2 text-sm font-semibold text-[var(--ink-2)] ${i === 0 ? "" : "mt-5"}`}>
                        <Shapes size={15} aria-hidden /> {KIND_LABEL[kind]}
                      </p>
                    </li>
                  )}
                  {catRow(c, <CatTile name={c.name} kind={kind} size={28} iconSize={16} />, `Group: ${group?.name ?? "Other"}`)}
                </Fragment>
              );
            })}
          </ul>
        </section>
      ) : (
        <div className="mt-4 flex flex-col gap-4">
          {groups.map((g, gi) => {
            const members = membersOf(g.id);
            return (
              <section
                key={g.id}
                className={`card overflow-hidden ${overGroup === g.id && dragId ? "outline-2 outline-[var(--acc)]" : ""}`}
                aria-label={`${g.name} group`}
                onDragOver={(e) => { if (dragId) { e.preventDefault(); setOverGroup(g.id); } }}
                onDragLeave={() => setOverGroup((cur) => (cur === g.id ? null : cur))}
                onDrop={(e) => {
                  e.preventDefault();
                  const c = cats.find((x) => x.categoryId === dragId);
                  setDragId(null); setOverGroup(null);
                  if (c) void moveCategory(c, g.id);
                }}
              >
                <div className="flex flex-wrap items-center gap-2 border-b border-[var(--rule)] bg-[var(--wash)] px-4 py-2.5">
                  <span aria-hidden className="size-3.5 shrink-0 rounded-full" style={{ backgroundColor: g.color }} />
                  <button
                    type="button"
                    onClick={() => setGroupEdit(g)}
                    className="t-title min-h-9 text-left text-[var(--ink)]"
                    aria-label={`Change the ${g.name} group — name, colour, one budget`}
                  >
                    {g.name}
                  </button>
                  {g.budgetAsOne && g.budgetCents != null && (
                    <span className="text-sm text-[var(--ink-2)]">· one budget of {formatMoney(g.budgetCents)}</span>
                  )}
                  {!g.on && <span className="text-sm text-[var(--ink-2)]">· off</span>}
                  <span className="ml-auto flex items-center gap-1">
                    <button type="button" aria-label={`Move ${g.name} up`} disabled={gi === 0} onClick={() => void moveGroup(g, -1)} className="flex size-9 items-center justify-center rounded-full text-[var(--ink-2)] disabled:opacity-35">
                      <ChevronUp size={17} aria-hidden />
                    </button>
                    <button type="button" aria-label={`Move ${g.name} down`} disabled={gi === groups.length - 1} onClick={() => void moveGroup(g, 1)} className="flex size-9 items-center justify-center rounded-full text-[var(--ink-2)] disabled:opacity-35">
                      <ChevronDown size={17} aria-hidden />
                    </button>
                    <button
                      type="button"
                      aria-label={`Remove the ${g.name} group`}
                      disabled={groups.length <= 1}
                      onClick={() => setRemoveGroup(g)}
                      className="flex size-9 items-center justify-center rounded-full text-[var(--ink-2)] disabled:opacity-35"
                    >
                      <Trash2 size={16} aria-hidden />
                    </button>
                  </span>
                </div>
                <div className="px-4">
                  {members.length === 0
                    ? <p className="py-3 text-sm text-[var(--ink-2)]">No categories in this group yet — drag one here, or change a category's group from its own page.</p>
                    : <ul>{members.map((c, i) => catRow(c, <GroupTile name={c.name} kind={kindOf(c)} color={g.color} shadeIndex={i} size={28} iconSize={16} />, KIND_LABEL[kindOf(c)] ?? ""))}</ul>}
                </div>
              </section>
            );
          })}
        </div>
      )}

      {editing && (
        <CategoryForm
          key={editing.categoryId}
          open
          onClose={() => setEditId(null)}
          category={editing}
          onMerge={() => { setMergeFrom(editing.categoryId); setEditId(null); }}
        />
      )}
      {newOpen && <CategoryForm open onClose={() => setNewOpen(false)} />}
      {groupEdit && (
        <GroupForm
          key={groupEdit.id}
          open
          group={groupEdit}
          onClose={() => setGroupEdit(null)}
          onSave={async (next) => { await saveGroups(groups.map((g) => (g.id === next.id ? next : g)), `${next.name} updated.`); }}
        />
      )}
      {newGroupOpen && (
        <GroupForm
          open
          onClose={() => setNewGroupOpen(false)}
          onSave={async (next) => { await saveGroups([...groups, next], `${next.name} added.`); }}
        />
      )}
      <Sheet title={removeGroup ? `Remove ${removeGroup.name}?` : "Remove group"} open={removeGroup !== null} onClose={() => setRemoveGroup(null)}>
        <p className="mb-3 text-[var(--ink-2)]">
          The group goes away, but its categories — and everything in them — stay. Which group should they move to?
        </p>
        <ul>
          {groups.filter((g) => g.id !== removeGroup?.id).map((g) => (
            <li key={g.id}>
              <button
                type="button"
                className="flex min-h-12 w-full items-center gap-3 border-b border-[var(--rule)] text-left"
                onClick={() => { if (removeGroup) void removeGroupTo(removeGroup, g.id); }}
              >
                <span aria-hidden className="size-3.5 shrink-0 rounded-full" style={{ backgroundColor: g.color }} />
                <span className="flex-1">{g.name}</span>
                <span className="text-sm text-[var(--ink-2)]">{membersOf(g.id).length} there now</span>
              </button>
            </li>
          ))}
        </ul>
      </Sheet>
      <Sheet title="Merge into…" open={mergeFrom !== null} onClose={() => setMergeFrom(null)}>
        <p className="mb-3 text-[var(--ink-2)]">
          Every purchase, plan line and rule in {cats.find((c) => c.categoryId === mergeFrom)?.name} moves to the category you pick. The old category is switched off, never deleted, so Undo brings the whole merge back.
        </p>
        <CategoryPicker
          value={null}
          onPick={(c) => {
            if (!mergeFrom) return;
            const from = cats.find((x) => x.categoryId === mergeFrom);
            void (async () => {
              await act(() => api.mergeCategories({ fromId: mergeFrom, intoId: c.categoryId }), {
                optimistic: (d) => patchMergeCategories(d, mergeFrom, c.categoryId),
                undoToast: `${from?.name ?? "The category"} merged into ${c.name}.`,
              });
              setMergeFrom(null);
            })();
          }}
        />
      </Sheet>
    </>
  );
}

type CatRow = ReturnType<typeof useData>["categories"][number];

/** C141: one group's own form — its name, its colour, and the choice
 *  to budget the whole group as one amount. Saving writes the group
 *  list (the category_groups setting) once, with one Undo; renaming
 *  or recolouring touches no category, rule or purchase, because
 *  everything follows the group's hidden id. */
const GROUP_COLOR_CHOICES = ["#9C2B5E", "#4D4B8C", "#1F7A4D", "#B8432A", "#285E61", "#2D5BA9", "#C05621", "#8A6220", "#1B6E7D", "#B7791F", "#553C9A", "#4A5568", "#744210", "#0F6B4F", "#73736E", "#9AA0A6"];

function GroupForm({ open, onClose, group, onSave }: {
  open: boolean; onClose: () => void;
  group?: GroupDef;
  onSave: (g: GroupDef) => Promise<void>;
}) {
  const [groupName, setGroupName] = useState(group?.name ?? "");
  const [color, setColor] = useState(group?.color ?? "#2D5BA9");
  const [asOne, setAsOne] = useState(group?.budgetAsOne ?? false);
  const [amount, setAmount] = useState(group?.budgetCents != null ? String(group.budgetCents / 100) : "");
  const [error, setError] = useState("");
  const save = async () => {
    if (!groupName.trim()) { setError("Give the group a name."); return; }
    const cents = asOne ? parseAmountInput(amount || "0") : null;
    if (asOne && (cents === null || cents < 0)) { setError("The group budget doesn't read as a number."); return; }
    const id = group?.id ?? `grp_${groupName.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 30) || "group"}_${Math.abs([...groupName].reduce((s, ch) => s + ch.charCodeAt(0), 0)) % 997}`;
    await onSave({ id, name: groupName.trim(), color, on: group?.on ?? true, budgetAsOne: asOne, budgetCents: asOne ? cents : null });
    onClose();
  };
  return (
    <Sheet title={group ? `Change ${group.name}` : "New group"} open={open} onClose={onClose}>
      <label className="block">
        <span className="font-semibold">Name</span>
        <input {...FIELDS.saveCategory.name} value={groupName} onChange={(e) => setGroupName(e.target.value)} className="mt-1 min-h-12 w-full border-b-2 border-[var(--ink)] bg-transparent outline-none" />
      </label>
      <fieldset className="mt-4">
        <legend className="font-semibold">Colour</legend>
        <p className="text-sm text-[var(--ink-2)]">The group's categories use shades of this one colour.</p>
        <div className="mt-2 flex flex-wrap gap-2">
          {GROUP_COLOR_CHOICES.map((c) => (
            <button
              key={c}
              type="button"
              aria-label={`Colour ${c}`}
              aria-pressed={color === c}
              onClick={() => setColor(c)}
              className="size-10 rounded-full"
              style={{ backgroundColor: c, outline: color === c ? "3px solid var(--ink)" : undefined, outlineOffset: 2 }}
            />
          ))}
        </div>
      </fieldset>
      <div className="mt-5 flex min-h-12 items-center justify-between gap-3">
        <span>
          Budget the group as one amount
          <span className="block text-sm font-normal text-[var(--ink-2)]">On Budget, the group shows this one budget and its categories show spent only.</span>
        </span>
        <Switch label="Budget the group as one amount" checked={asOne} onChange={setAsOne} />
      </div>
      {asOne && (
        <div className="mt-3">
          <AmountField id="group-budget" label="The group's monthly budget" value={amount} onChange={setAmount} />
        </div>
      )}
      {error && <p role="alert" className="mt-2 text-[var(--over)]">{error}</p>}
      <Button look="main" className="mt-5 w-full" onClick={() => void save()}>{group ? "Save" : "Add the group"}</Button>
    </Sheet>
  );
}

function CategoryForm({ open, onClose, category, onMerge }: {
  open: boolean; onClose: () => void;
  category?: ReturnType<typeof useData>["categories"][number];
  onMerge?: () => void;
}) {
  const data = useData();
  const { month } = useMonth();
  const act = useAct();
  const [name, setName] = useState(category?.name ?? "");
  // The form edits the STORED kind; an Annual category keeps its stored
  // kind underneath (Annual is an attribute) and its annual fields are
  // left untouched by this form (annualType is not sent).
  const [kind, setKind] = useState<(typeof KIND_ORDER)[number]>(
    category ? (KIND_ORDER.find((k) => k === category.kind) ?? "everyday") : "everyday",
  );
  // C141: the category's group (what it is about) — picked here too,
  // and changed on its own from the Categories list.
  const [groupId, setGroupId] = useState(category ? groupIdOf(data, category) : "other");
  const [monthly, setMonthly] = useState(category ? String(category.baseMonthlyAmount ?? "") : "");
  const [rollover, setRollover] = useState(category?.rollover ?? false);
  const [error, setError] = useState("");

  const save = async () => {
    if (!name.trim()) { setError("Give the category a name."); return; }
    const cents = parseAmountInput(monthly || "0");
    if (cents === null || cents < 0) { setError("The monthly amount doesn't read as a number."); return; }
    const r = await act(() => api.saveCategory({
      id: category?.categoryId ?? "",
      name: name.trim(),
      kind,
      group: category?.grp ?? "",
      monthlyCents: cents,
      rollover,
      rolloverStartMonth: rollover ? category?.rolloverStartMonth || month : "",
      rolloverOpeningCents: rollover ? toCents(category?.rolloverOpening ?? 0) : 0,
      groupId,
    }), {
      undoToast: category ? "Category updated." : `Category added: ${name.trim()}.`,
      optimistic: (d) => {
        if (!category) return patchNewCategory(d, { name: name.trim(), kind, monthlyCents: cents, groupId });
        let out = patchCategoryFields(d, category.categoryId, { name: name.trim(), kind, groupId, rollover });
        if (cents !== toCents(category.baseMonthlyAmount ?? 0)) {
          out = patchSetPlan(out, { categoryId: category.categoryId, month, cents, scope: "onwards" });
        }
        return out;
      },
    });
    if (r) onClose();
  };

  return (
    <Sheet title={category ? `Change ${category.name}` : "New category"} open={open} onClose={onClose}>
      <label className="block">
        <span className="font-semibold">Name</span>
        <input {...FIELDS.saveCategory.name} value={name} onChange={(e) => setName(e.target.value)} className="mt-1 min-h-12 w-full border-b-2 border-[var(--ink)] bg-transparent outline-none" />
      </label>
      <fieldset className="mt-4">
        <legend className="font-semibold">What kind?</legend>
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
          {KIND_ORDER.map((k) => (
            <button
              key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)}
              className={`min-h-11 font-semibold ${kind === k ? "underline decoration-2 underline-offset-4" : "text-[var(--ink-2)]"}`}
            >
              {KIND_LABEL[k]}
            </button>
          ))}
        </div>
      </fieldset>
      <fieldset className="mt-4">
        <legend className="font-semibold">Group — what it is about</legend>
        <select
          aria-label="Group"
          value={groupId}
          onChange={(e) => setGroupId(e.target.value)}
          className="mt-2 min-h-12 w-full rounded-control border border-outline-variant bg-transparent px-2"
        >
          {groupsOf(data).map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
        </select>
      </fieldset>
      <div className="mt-4">
        <AmountField id="cat-monthly" label="Monthly amount" value={monthly} onChange={setMonthly} currency={category?.currency || undefined} help={category ? "Changing this changes future months' plan." : "Its line in the budget starts with this amount."} />
      </div>
      <div className="mt-4 flex min-h-12 items-center justify-between gap-3">
        <span>
          Roll over what's left
          <span className="block text-sm font-normal text-[var(--ink-2)]">For things bought now and then. Off is right for monthly spending.</span>
        </span>
        <Switch label="Roll over what's left" checked={rollover} onChange={setRollover} />
      </div>
      {error && <p role="alert" className="mt-2 text-[var(--over)]">{error}</p>}
      <Button look="main" className="mt-5 w-full" onClick={() => void save()}>{category ? "Save" : "Add the category"}</Button>
      {category && onMerge && (
        <div className="mt-4">
          <Button onClick={onMerge}>Merge into another</Button>
        </div>
      )}
      <p className="mt-3 text-sm text-[var(--ink-2)]">{data.categories.length} categories in total.</p>
    </Sheet>
  );
}

const SECTION_DEFAULTS: Record<string, string> = { bill: "Monthly bills", everyday: "Everyday spending", annual: "Non-Monthly/Annual", irregular: "Non-Monthly/Annual", nonmonthly: "Non-Monthly/Annual", saving: "Saving" };

/** Renaming a budget section: a shared setting in the sheet, so both
 *  people's apps use the same names. Each name saves BY ITSELF when
 *  the box loses focus (or on Enter) — there is no row of Save
 *  buttons (C71). The merged Non-Monthly/Annual section is one row
 *  (C78): it reads the first of its keys that is set and writes all
 *  three, so the screens that still look up the older keys agree. */
function SectionNameRow({ kind, current }: { kind: string; current: string }) {
  const data = useData();
  const act = useAct();
  const merged = kind === "nonmonthly";
  const shown = merged
    ? current || data.settings["section_annual"] || data.settings["section_irregular"] || ""
    : current;
  const [value, setValue] = useState(shown || SECTION_DEFAULTS[kind]!);
  const save = () => {
    const next = value.trim() || SECTION_DEFAULTS[kind]!;
    if (next === (shown || SECTION_DEFAULTS[kind]!)) return;
    if (merged) {
      void (async () => {
        await act(() => api.saveSetting({ key: "section_nonmonthly", value: next }), {});
        await act(() => api.saveSetting({ key: "section_annual", value: next }), {});
        await act(() => api.saveSetting({ key: "section_irregular", value: next }), { toast: "Section renamed." });
      })();
      return;
    }
    void act(() => api.saveSetting({ key: `section_${kind}`, value: next }), { toast: "Section renamed." });
  };
  return (
    <label className="flex min-h-12 items-center justify-between gap-3 border-b border-[var(--rule)]">
      <span className="sr-only">Name for the {SECTION_DEFAULTS[kind]} section</span>
      <input
        {...FIELDS.saveSetting.value}
        aria-label={`Name for the ${SECTION_DEFAULTS[kind]} section`}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
        className="min-h-12 min-w-0 flex-1 bg-transparent text-base outline-none"
      />
    </label>
  );
}
