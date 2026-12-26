import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "../ui";
import { api } from "../api";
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
  const [sheetName, setSheetName] = useState("__Household__budget");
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
      <p className="mt-3 text-[var(--ink-2)]">
        This budget lives in one Google Sheet, which holds the purchases, accounts, goals and the plan.
        There are two ways to begin.
      </p>
      {choice && (
        <p className="mt-3 text-[var(--ink-2)]">
          Country and money: {countryById(choice.countryId)?.name ?? choice.countryId} · {choice.currency}
          {choice.secondCurrency ? ` · second currency ${choice.secondCurrency}` : ""}.{" "}
          <button type="button" className="font-semibold text-[var(--acc)] underline" onClick={() => setStep("country")}>
            Change
          </button>
        </p>
      )}

      <section className="mt-10">
        <h2 className="border-b-2 border-[var(--ink)] pb-1 text-xl font-bold">Create a new sheet</h2>
        <p className="mt-3">
          The app makes a brand-new sheet for you, with every tab and column in place, and connects to it.
          It comes with the usual categories and example amounts already filled in, ready to edit.
          You never have to find, copy or paste a sheet address.
        </p>
        <label className="mt-4 block">
          <span className="font-semibold">What the sheet is called</span>
          <input {...FIELDS.createWorkbook.name}
            value={sheetName} onChange={(e) => setSheetName(e.target.value)}
            aria-label="Name for the new sheet"
            className="mt-1 min-h-12 w-full border-b-2 border-[var(--ink)] bg-transparent text-base outline-none"
          />
        </label>
        <p className="mt-2 text-sm text-[var(--ink-2)]">“__Household__budget” is filled in as a suggestion — change it to any name you like.</p>
        <fieldset className="mt-6">
          <legend className="font-semibold">Four quick questions</legend>
          <p className="mt-1 text-sm text-[var(--ink-2)]">So the categories that fit your home start switched on, and the rest start off — every one of them can be changed later in Settings.</p>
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
                      className={`min-h-10 rounded-full px-4 ${on ? "bg-[var(--acc)] font-semibold text-white" : "border border-[var(--rule)]"}`}
                    >
                      {label}
                    </button>
                  );
                })}
              </span>
            </div>
          ))}
        </fieldset>
        <Button look="main" className="mt-4" disabled={busy !== null} onClick={() => void create()}>
          {busy === "create" ? "Creating your sheet…" : "Create a new sheet"}
        </Button>
      </section>

      <section className="mt-10">
        <h2 className="border-b-2 border-[var(--ink)] pb-1 text-xl font-bold">Use a sheet I already have</h2>
        <p className="mt-3">
          If a budget sheet already exists — whatever it is called — paste its address, or the long code in its web address, and the app will check it and read it.
        </p>
        <form
          className="mt-4"
          onSubmit={(e) => {
            e.preventDefault();
            void connect();
          }}
        >
          <label className="block">
            <span className="font-semibold">Your budget sheet</span>
            <input {...FIELDS.saveDeploymentConfig.workbook}
              value={workbook} onChange={(e) => setWorkbook(e.target.value)} required
              placeholder="Sheet address or link"
              className="mt-1 min-h-12 w-full border-b-2 border-[var(--ink)] bg-transparent font-mono text-sm outline-none"
            />
          </label>
          <Button look="main" type="submit" className="mt-6" disabled={busy !== null}>
            {busy === "connect" ? "Reading it…" : "Connect"}
          </Button>
        </form>
      </section>
      {error && <p role="alert" className="mt-6 text-[var(--over)]">{error}</p>}
    </div>
  );
}

/** Shown when the workbooks are connected but hold no transactions yet. */
export function FirstRun({ onDone }: { onDone: () => void }) {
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
      <h1 className="t-headline-lg text-on-surface">Your sheet is connected</h1>
      <p className="mt-3 text-[var(--ink-2)]">
        It already has the starter categories and a starter plan filled in — but no purchases yet. Two ways to begin:
      </p>

      <section className="mt-10">
        <h2 className="border-b-2 border-[var(--ink)] pb-1 text-xl font-bold">Look around with made-up numbers</h2>
        <p className="mt-3">
          A made-up month — a sample shop, sample recurring charges, a sample goal — so you can see how everything works before your own numbers arrive.
          It's labeled “Sample data” everywhere, and one tap takes it all out again.
        </p>
        {sampleOn ? (
          <div className="mt-4 flex flex-wrap gap-3">
            <Button look="main" onClick={onDone}>Look around</Button>
            <Button look="danger" disabled={busy} onClick={() => void removeSample()}>Remove the sample data</Button>
          </div>
        ) : (
          <Button look="main" className="mt-4" disabled={busy} onClick={() => void addSample()}>
            {busy ? "Adding…" : "Add sample data"}
          </Button>
        )}
      </section>

      <section className="mt-10">
        <h2 className="border-b-2 border-[var(--ink)] pb-1 text-xl font-bold">Start with your own budget</h2>
        <p className="mt-3">
          Set the monthly amounts first, then bring in a statement or wait for purchases to arrive. Categories and amounts live under Settings, then Categories.
        </p>
        <Button className="mt-4" onClick={onDone}>Start empty</Button>
      </section>
      {error && <p role="alert" className="mt-4 text-[var(--over)]">{error}</p>}
    </div>
  );
}
