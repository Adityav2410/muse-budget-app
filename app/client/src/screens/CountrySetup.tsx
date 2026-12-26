import { useState } from "react";
import { Check, Leaf } from "lucide-react";
import { COUNTRIES, countryById, countryForCurrency, sampleDate, sampleNumber } from "../countries";
import { deviceGuess, resolveCountryChoice, type CountryChoice } from "../countries/guess";
import { currencyName, currencySymbol } from "../currency";
import { CurrencySelect } from "../pickers";
import { mainCurrencyOf } from "../adapter";
import { useData, useAct } from "../data";
import { useNav } from "../nav";
import { PageHeader } from "../design";
import { Button, Switch } from "../ui";
import { api } from "../api";
import { patchSetting } from "../optimistic";

// "Country and money" (C107 + C110, from the Stitch screen of that
// name): the first-setup confirmation card, and the same card later
// from Settings → Country and money. The brand mark at the top is
// the app's OWN name and logo — the same leaf tile and "Budget" the
// shell's sidebar carries. ("Alder" is only the design system's
// name; it never appears on this screen.)
//
// Everything the card shows comes from the country files (C106): the
// country's name, its main currency, its number and date styles and
// its usual pay schedule. No country is named in this file.
//
// On the phone the card fills the width, and the second currency
// sits on its own line under the main currency (its block is below
// the main-currency row, and inside it the picker takes its own
// full-width line at narrow widths).

export interface CountrySetupValue {
  countryId: string;
  currency: string;
  secondCurrency: string;
}

const CHOICE_KEY = "budget-country-choice";

/** The choice held on this device until the household's sheet exists
 *  (first setup), and as this device's record of what was chosen. The
 *  household's own copy lives in its sheet's settings and wins. */
export function readSavedCountryChoice(): CountryChoice | null {
  try {
    const raw = localStorage.getItem(CHOICE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CountryChoice;
    return parsed && typeof parsed.countryId === "string" && parsed.countryId ? parsed : null;
  } catch {
    return null;
  }
}

export function writeSavedCountryChoice(choice: CountryChoice): void {
  try {
    localStorage.setItem(CHOICE_KEY, JSON.stringify(choice));
  } catch {
    // Storage unavailable: the choice still applies for this visit.
  }
}

function Row({ label, value, changeLabel, onChange, children }: {
  label: string; value: string; changeLabel: string;
  onChange: () => void; children?: React.ReactNode;
}) {
  return (
    <div className="px-5 py-3.5 min-[500px]:px-6">
      <div className="flex items-center justify-between gap-4">
        <span className="t-body text-on-surface-muted">{label}</span>
        <span className="flex items-center gap-4">
          <span className="t-label num text-on-surface">{value}</span>
          <button type="button" aria-label={changeLabel} onClick={onChange} className="t-label min-h-8 text-primary hover:underline">
            Change
          </button>
        </span>
      </div>
      {children}
    </div>
  );
}

export function CountrySetupCard({ initial, brand, heading, note, primaryLabel, onConfirm, hideHeading = false }: {
  /** The values to start from — a saved choice, or the device guess,
   *  or null when nothing fits and nothing may be filled in. */
  initial: CountrySetupValue | null;
  brand: boolean;
  heading: string;
  note: string;
  primaryLabel: string;
  onConfirm: (value: CountrySetupValue) => void;
  /** The Settings page carries the heading itself (PageHeader), so
   *  the card does not repeat it there. */
  hideHeading?: boolean;
}) {
  const [countryId, setCountryId] = useState(initial?.countryId ?? "");
  const [currency, setCurrency] = useState(initial?.currency ?? "");
  const [secondOn, setSecondOn] = useState((initial?.secondCurrency ?? "") !== "");
  const [secondCurrency, setSecondCurrency] = useState(initial?.secondCurrency || "USD");
  const [editing, setEditing] = useState<"country" | "currency" | null>(null);

  const country = countryById(countryId)
    ?? countryForCurrency(currency)
    ?? COUNTRIES[COUNTRIES.length - 1]!;
  const shownCurrency = currency || country.mainCurrency;

  const pickCountry = (id: string) => {
    const picked = countryById(id);
    if (!picked) return;
    setCountryId(id);
    setCurrency(picked.mainCurrency);
    setEditing(null);
  };

  const confirm = () => {
    onConfirm({
      countryId: country.id,
      currency: shownCurrency,
      secondCurrency: secondOn ? (secondCurrency === shownCurrency ? "" : secondCurrency) : "",
    });
  };

  const selectCls = "t-body min-h-10 w-full rounded-control border border-outline bg-surface px-3 text-on-surface min-[500px]:w-auto";

  return (
    <div className="flex w-full max-w-[560px] flex-col gap-5">
      {brand && (
        <div className="flex items-center justify-center gap-2.5">
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-control bg-primary text-white">
            <Leaf size={18} aria-hidden />
          </span>
          <span className="t-title text-on-surface">Budget</span>
        </div>
      )}

      <section className="card overflow-hidden" aria-label="Country and money">
        {!hideHeading && (
          <div className="px-5 pt-6 pb-4 min-[500px]:px-6">
            <h1 className="t-headline-lg text-on-surface">{heading}</h1>
            <p className="t-body mt-1.5 text-on-surface-muted">{note}</p>
          </div>
        )}

        <div className="divide-y divide-outline-variant border-y border-outline-variant">
          <Row
            label="Country"
            value={countryId ? country.name : "Not chosen yet"}
            changeLabel="Change country"
            onChange={() => setEditing(editing === "country" ? null : "country")}
          >
            {editing === "country" && (
              <div className="mt-3 flex flex-col gap-1" role="group" aria-label="Choose a country">
                <p className="t-body-sm text-on-surface-muted">The number style, date style and usual pay schedule come with the country.</p>
                {COUNTRIES.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    aria-pressed={countryId === c.id}
                    onClick={() => pickCountry(c.id)}
                    className={`flex min-h-11 items-center justify-between gap-3 rounded-control px-3 text-left ${countryId === c.id ? "bg-primary-container text-on-primary-container" : "hover:bg-surface-subtle"}`}
                  >
                    <span className="t-body text-on-surface">{c.name} <span className="text-on-surface-muted">· {c.mainCurrency}</span></span>
                    {countryId === c.id && <Check size={17} aria-hidden className="text-primary" />}
                  </button>
                ))}
              </div>
            )}
          </Row>

          <Row
            label="Main currency"
            value={currency ? `${currencyName(shownCurrency)}, ${currencySymbol(shownCurrency)}` : "Not chosen yet"}
            changeLabel="Change main currency"
            onChange={() => setEditing(editing === "currency" ? null : "currency")}
          >
            {editing === "currency" && (
              <label className="mt-3 block">
                <span className="sr-only">Main currency</span>
                <CurrencySelect
                  ariaLabel="Main currency"
                  className={selectCls}
                  value={shownCurrency}
                  onChange={(code) => { setCurrency(code); setEditing(null); }}
                />
              </label>
            )}
          </Row>

          <Row
            label="Numbers look like"
            value={sampleNumber(country, shownCurrency)}
            changeLabel="Change number style — it comes with the country"
            onChange={() => setEditing("country")}
          />
          <Row
            label="Dates look like"
            value={sampleDate(country)}
            changeLabel="Change date style — it comes with the country"
            onChange={() => setEditing("country")}
          />
          <Row
            label="Pay is usually"
            value={country.payScheduleLabel}
            changeLabel="Change usual pay schedule — it comes with the country"
            onChange={() => setEditing("country")}
          />
        </div>

        <div className="flex flex-col gap-3 border-b border-outline-variant bg-surface-subtle px-5 py-4 min-[500px]:px-6">
          <div className="flex items-center justify-between gap-4">
            <span className="t-label text-on-surface" id="second-currency-label">Also show totals in a second currency</span>
            <Switch checked={secondOn} onChange={setSecondOn} label="Also show totals in a second currency" />
          </div>
          {secondOn && (
            <div className="flex flex-col gap-1.5 min-[500px]:flex-row min-[500px]:items-center min-[500px]:justify-between min-[500px]:gap-4">
              <span className="t-body-sm text-on-surface-muted" id="country-second-currency-label">Second currency</span>
              <CurrencySelect
                ariaLabel="Second currency"
                className={selectCls}
                value={secondCurrency === shownCurrency ? "" : secondCurrency}
                includeBlankLabel="Choose one"
                exclude={[shownCurrency]}
                onChange={setSecondCurrency}
              />
            </div>
          )}
        </div>

        <div className="flex items-center justify-between gap-4 px-5 py-4 min-[500px]:px-6">
          <button
            type="button"
            onClick={() => setEditing("country")}
            className="t-body min-h-11 text-on-surface-muted transition-colors hover:text-on-surface"
          >
            Choose another country
          </button>
          <Button look="main" onClick={confirm}>{primaryLabel}</Button>
        </div>
      </section>
    </div>
  );
}

/** First setup (C107): the full-page form of the card, shown before
 *  the sheet step. The values start from the saved choice when one
 *  exists, else from the device guess; when neither fits, nothing is
 *  filled in. */
export function CountrySetupStandalone({ onConfirm }: { onConfirm: (value: CountrySetupValue) => void }) {
  const [start] = useState(() => {
    const saved = readSavedCountryChoice();
    const resolved = resolveCountryChoice(saved, null);
    return { saved, resolved };
  });
  // The guess is read here, once, from the device itself — time zone
  // first, browser language second (countries/guess.ts). It is only
  // consulted when nothing is saved.
  const [guess] = useState(() => (start.saved ? null : deviceGuess()));
  const initial = start.resolved ?? (guess ? { countryId: guess.countryId, currency: guess.currency, secondCurrency: "" } : null);
  const guessed = !start.saved && guess != null;
  return (
    <div className="flex min-h-dvh flex-col items-center px-4 py-10 min-[500px]:px-6">
      <CountrySetupCard
        brand
        initial={initial}
        heading={guessed ? "Is this right for you?" : "Country and money"}
        note={guessed
          ? "We guessed this from your device's time zone. We did not ask for your location, and nothing was sent anywhere."
          : "We couldn't guess a country from this device, so nothing is filled in — choose yours. Nothing was sent anywhere."}
        primaryLabel="Looks right"
        onConfirm={onConfirm}
      />
    </div>
  );
}

/** The same card from Settings → Country and money: the household's
 *  saved choice, changeable here. Saving writes the household's
 *  settings (country, currency, second_currency) — the saved answer
 *  that wins from then on (C107). */
export function CountrySetupPage() {
  const data = useData();
  const act = useAct();
  const nav = useNav();
  const main = mainCurrencyOf(data);
  const savedCountry = data.settings.country ?? "";
  const initial: CountrySetupValue = {
    countryId: savedCountry || countryForCurrency(main)?.id || "",
    currency: main,
    secondCurrency: data.settings.second_currency ?? "",
  };
  const save = async (v: CountrySetupValue) => {
    await act(() => api.saveSetting({ key: "country", value: v.countryId }), {
      optimistic: (d) => patchSetting(d, "country", v.countryId),
    });
    await act(() => api.saveSetting({ key: "currency", value: v.currency }), {
      optimistic: (d) => patchSetting(d, "currency", v.currency),
    });
    await act(() => api.saveSetting({ key: "second_currency", value: v.secondCurrency }), {
      toast: "Country and money saved.",
      optimistic: (d) => patchSetting(d, "second_currency", v.secondCurrency),
    });
    nav.go({ page: "settings" });
  };
  return (
    <>
      <PageHeader onBack={() => nav.go({ page: "settings" })} backLabel="Settings">
        <h1 className="t-headline-lg text-on-surface">Country and money</h1>
      </PageHeader>
      <p className="t-body mt-3 max-w-[560px] text-on-surface-muted">
        This is your household&apos;s country and money, saved in your sheet. It never changes on its own — traveling, a new phone
        or a partner in another country does not change it. Dates can still show in each person&apos;s own style.
      </p>
      <div className="mt-4 flex justify-center">
        <CountrySetupCard
          brand={false}
          hideHeading
          initial={initial}
          heading="Country and money"
          note=""
          primaryLabel="Save"
          onConfirm={(v) => void save(v)}
        />
      </div>
    </>
  );
}
