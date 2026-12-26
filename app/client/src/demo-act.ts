// Demo-mode actions, tab-local (C93/C94, this test copy only).
//
// While the demo is on, a save never reaches the server: useAct hands
// the action to runDemoAct INSTEAD of calling it, and runDemoAct's
// whole job is to apply the caller's optimistic patch to this tab's
// copy of the data and remember the copy from before, so Undo (C94)
// can put it back. The server action (`run`) is accepted only so the
// types line up — it is never invoked, which the tests prove with a
// counting stand-in: no server write, no sheet write, nothing queued.
//
// A reload needs no reset code of its own: the tab's copy lives only
// in the query cache (DataProvider never writes demo data to the
// on-device cache), so a reload fetches the untouched demo dataset
// again and every try-out is gone — close-month step included, which
// is why CloseMonth keeps its step in memory while the demo is on.
import type { AppData } from "./adapter";

export type DemoActOutcome =
  | {
      status: "applied";
      /** The data as it was before the patch — Undo puts this back. */
      before: AppData;
      /** Restore the pre-action data (C94). Safe to call once. */
      undo: () => void;
    }
  | { status: "refused" };

/**
 * Applies one demo action locally. `data` is the tab's current copy;
 * `patch` is the same optimistic patch the real save uses; `apply`
 * installs a dataset as the tab's copy (the query cache in the app, a
 * plain variable in the tests). `run` is the server action itself,
 * handed over only so the seam is the same one useAct uses — it is
 * NEVER invoked here, which is the whole guarantee: no server write,
 * no sheet write, nothing queued. With no patch — or no data — the
 * action is refused and nothing changes: a change with no local
 * picture of itself keeps the honest demo refusal.
 */
export function runDemoAct(args: {
  data: AppData | undefined;
  patch?: (data: AppData) => AppData;
  apply: (data: AppData) => void;
  run?: () => Promise<unknown>;
}): DemoActOutcome {
  const { data, patch, apply } = args;
  if (!data || !patch) return { status: "refused" };
  const before = data;
  apply(patch(before));
  let undone = false;
  return {
    status: "applied",
    before,
    undo: () => {
      if (undone) return;
      undone = true;
      apply(before);
    },
  };
}

/** Whether a dataset is the demo's: the demo writer id is the mark
 *  getData stamps on the made-up household's copy. */
export function isDemoData(data: AppData | undefined): boolean {
  return data?.writerId === "demo";
}
