import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Button, Section } from "../ui";
import { api } from "../api";
import { useNav, type Route } from "../nav";
import {
  CountrySetupStandalone, readSavedCountryChoice, writeSavedCountryChoice,
  type CountrySetupValue,
} from "./CountrySetup";
import { countryById } from "../countries";
import { EMPTY_SETUP_ANSWERS, type SetupAnswers } from "../groups";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "@space/server/actions";
const FIELDS = actionFields<typeof Actions>();

/** Shown when no deployment config exists: the app never carries the
 *  workbook's address in its code (X3). One workbook only. Two ways in:
 *  let the app create the sheet, or connect one that already exists.
 *
 *  First setup starts with "Country and money" (C107): the country is
 *  guessed from the device (time zone first, browser language second)
 *  and confirmed or changed on that screen BEFORE any sheet exists.
 *  The confirmed answer is held on this device until the sheet is
 *  connected, then saved into the household's settings — from then on
 *  the saved answer wins and this step never shows again. A household
 *  that already exists (a config is present) never reaches this
 *  screen at all, so it is never asked again. */
export function SetupScreen() {
  const qc = useQueryClient();
  const [choice, setChoice] = useState<CountrySetupValue | null>(() => readSavedCountryChoice());
  const [step, setStep] = useState<"country" | "sheet">(choice ? "sheet" : "country");
  const [workbook, setWorkbook] = useState("");
  // C141 point 6: at most four quick questions before the sheet is
  // made — they only settle which starter categories start on.
  const [answers, setAnswers] = useState<SetupAnswers>(EMPTY_SETUP_ANSWERS);
  const [sheetName, setSheetName] = useState("Household budget");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<"create" | "connect" | null>(null);

  const confirmCountry = (value: CountrySetupValue) => {
    writeSavedCountryChoice(value);
    setChoice(value);
    setStep("sheet");
  };

  const afterConnect = async () => {
    // The confirmed country answer is saved into the household's
    // sheet settings now that a sheet exists (C107). If a save is
    // refused (say, an identity-less first connect), the choice stays
    // on this device and can be set again in Settings → Country and
    // money — setup itself must not fail over it.
    const saved = readSavedCountryChoice();
    if (saved) {
      for (const [key, value] of [["country", saved.countryId], ["currency", saved.currency], ["second_currency", saved.secondCurrency]] as const) {
        try {
          await api.saveSetting({ key, value });
        } catch {
          // Left for Settings; see the note above.
        }
      }
    }
    await qc.invalidateQueries({ queryKey: ["data"] });
    await qc.invalidateQueries({ queryKey: ["bootstrap"] });
  };

  if (step === "country") {
    return <CountrySetupStandalone onConfirm={confirmCountry} />;
  }

  const create = async () => {
    setBusy("create");
    setError("");
    try {
      await api.createWorkbook({ name: sheetName, setupAnswers: answers });
      await afterConnect();
    } catch (e) {
      setError(e instanceof Error ? e.message : "The new sheet couldn't be created just now. Check your connection and try again.");
    } finally {
      setBusy(null);
    }
  };

  const connect = async () => {
    setBusy("connect");
    setError("");
    try {
      await api.saveDeploymentConfig({ workbook: workbook.trim() });
      await afterConnect();
    } catch (e) {
      setError(e instanceof Error ? e.message : "That didn't go through. Check your connection and try again.");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="mx-auto w-full max-w-2xl px-5 pt-10 pb-16">
      <h1 className="t-headline-lg text-on-surface">Start your budget</h1>
      <p className="t-body mt-2 text-on-surface-muted">
        Everything is kept in one private Google Sheet in your own Google Drive.
      </p>
      {choice && (
        <p className="t-body mt-2 text-on-surface-muted">
          {countryById(choice.countryId)?.name ?? choice.countryId} · {choice.currency}
          {choice.secondCurrency ? ` and ${choice.secondCurrency}` : ""}.{" "}
          <button type="button" className="t-label text-primary hover:underline" onClick={() => setStep("country")}>Change</button>
        </p>
      )}

      <Section title="Make a new sheet">
        <p className="t-body text-on-surface-muted">
          The app makes the sheet with a set of usual categories and no amounts. You never need to open it.
        </p>
        <label className="flex flex-col gap-1">
          <span className="t-label text-on-surface">Name of the sheet</span>
          <input {...FIELDS.createWorkbook.name}
            value={sheetName} onChange={(e) => setSheetName(e.target.value)}
            className="t-body min-h-11 rounded-control border border-outline bg-surface px-3 text-on-surface"
          />
        </label>
        <fieldset>
          <legend className="t-label text-on-surface">Four quick questions</legend>
          <p className="t-body-sm mt-1 text-on-surface-muted">They switch on the categories that fit your home. You can change every one later.</p>
          {([
            { key: "home", label: "Do you rent or own?", options: [["rent", "Rent"], ["own", "Own"]] },
            { key: "car", label: "Is there a car?", options: [[true, "Yes"], [false, "No"]] },
            { key: "kids", label: "Any kids?", options: [[true, "Yes"], [false, "No"]] },
            { key: "pets", label: "Any pets?", options: [[true, "Yes"], [false, "No"]] },
          ] as const).map((q) => (
            <div key={q.key} className="mt-3 flex min-h-11 flex-wrap items-center justify-between gap-3">
              <span>{q.label}</span>
              <span className="inline-flex items-center gap-2" role="group" aria-label={q.label}>
                {q.options.map(([value, label]) => {
                  const current = answers[q.key];
                  const on = current === value;
                  return (
                    <button
                      key={label}
                      type="button"
                      aria-pressed={on}
                      onClick={() => setAnswers((a) => ({ ...a, [q.key]: on ? null : value }))}
                      className={`t-label min-h-10 rounded-control px-4 ${on ? "bg-primary text-white" : "border border-outline bg-surface text-on-surface"}`}
                    >
                      {label}
                    </button>
                  );
                })}
              </span>
            </div>
          ))}
        </fieldset>
        <Button look="main" disabled={busy !== null} onClick={() => void create()}>
          {busy === "create" ? "Making your sheet, about half a minute…" : "Make the sheet"}
        </Button>
        {error && busy === null && <p role="alert" className="t-body text-error">{error}</p>}
      </Section>

      <Section title="Join a budget that exists">
        <p className="t-body text-on-surface-muted">
          For a partner, or a second copy of the app. The sheet must be shared with you in Google Drive.
        </p>
        <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void connect(); }}>
          <label className="flex flex-col gap-1">
            <span className="t-label text-on-surface">Link to the budget sheet</span>
            <input {...FIELDS.saveDeploymentConfig.workbook}
              value={workbook} onChange={(e) => setWorkbook(e.target.value)} required
              className="t-body min-h-11 rounded-control border border-outline bg-surface px-3 text-on-surface"
            />
          </label>
          <Button type="submit" disabled={busy !== null}>{busy === "connect" ? "Reading it…" : "Connect"}</Button>
        </form>
      </Section>
    </div>
  );
}

/** Shown when the workbooks are connected but hold no transactions yet. */
export function FirstRun({ onDone }: { onDone: () => void }) {
  const nav = useNav();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [sampleOn, setSampleOn] = useState(false);
  const [error, setError] = useState("");

  const addSample = async () => {
    setBusy(true);
    try {
      await api.seedSampleData({});
      setSampleOn(true);
      await qc.invalidateQueries({ queryKey: ["data"] });
    } catch (e) {
      setError(e instanceof Error ? e.message : "The sample data couldn't be added just now.");
    } finally {
      setBusy(false);
    }
  };

  const removeSample = async () => {
    setBusy(true);
    try {
      await api.removeSampleData({});
      setSampleOn(false);
      await qc.invalidateQueries({ queryKey: ["data"] });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto w-full max-w-2xl px-5 pt-10 pb-16">
      <h1 className="t-headline-lg text-on-surface">Your budget is ready</h1>
      <p className="t-body mt-2 text-on-surface-muted">Three things make it yours. In any order, and none has to be finished today.</p>
      <Section title="Set it up">
        <ol className="flex flex-col divide-y divide-outline-variant">
          {([
            ["Your accounts", "Add them by hand, bring in a statement, or connect a bank through Muse.", { page: "accounts" }],
            ["Your paychecks", "How often you are paid and what is taken out. The app works out the months.", { page: "income", setup: true }],
            ["Your monthly amounts", "What you plan for each category.", { page: "budget" }],
          ] as [string, string, Route][]).map(([title, text, route], i) => (
            <li key={title} className="flex items-center gap-3 py-3">
              <span className="t-label num flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary-container text-on-primary-container">{i + 1}</span>
              <span className="min-w-0 flex-1">
                <span className="t-body block font-semibold text-on-surface">{title}</span>
                <span className="t-body-sm block text-on-surface-muted">{text}</span>
              </span>
              <Button onClick={() => { onDone(); nav.go(route); }}>Start</Button>
            </li>
          ))}
        </ol>
        <button type="button" onClick={onDone} className="t-label self-start text-primary hover:underline">Skip and open the app</button>
      </Section>
      <Section title="Or look around first">
        <p className="t-body text-on-surface-muted">A made-up month with a shop, a few charges and a goal. It is marked as sample data, and one tap takes it out again.</p>
        {sampleOn ? (
          <div className="flex flex-wrap gap-3">
            <Button look="main" onClick={onDone}>Look around</Button>
            <Button look="danger" disabled={busy} onClick={() => void removeSample()}>Remove the sample data</Button>
          </div>
        ) : (
          <Button className="self-start" disabled={busy} onClick={() => void addSample()}>{busy ? "Adding…" : "Add sample data"}</Button>
        )}
        {error && <p role="alert" className="t-body text-error">{error}</p>}
      </Section>
    </div>
  );
}
