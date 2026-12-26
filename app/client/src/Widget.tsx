import { useQuery } from "@tanstack/react-query";
import { api } from "./api";
import { widgetId } from "./spaceTarget";
import { Glance, WidgetFrame, useWidgetSize } from "./widget-kit";
import { allTxns, monthCategories, plannedIncomeCents } from "./adapter";
import { formatMoney, summarizeMonth } from "./money";
import { goalView } from "./screens/Goals";

// The Home Screen widget (Part 5.8, build guide widget spec). Small: how
// much is left for everyday spending, and about how much that is per day
// for the rest of the month. Larger sizes add the goals. When the
// household hides amounts in the app, the widget strips them too —
// labels only, never the numbers. At the small size the words shorten
// so nothing is cut off mid-line.
export function Widget() {
  return (
    <WidgetFrame>
      <div data-widget={widgetId ?? "default"} style={{ display: "contents" }}>
        <WidgetGlance />
      </div>
    </WidgetFrame>
  );
}

function WidgetGlance() {
  const size = useWidgetSize();
  const small = size === "small" || size === "watch" || size === "watch_round";
  // Ask the bootstrap first (it answers anyone, with counts only): the
  // full data read needs a signed-in viewer, so it only runs once a
  // workbook is known to be connected.
  const boot = useQuery({ queryKey: ["bootstrap"], queryFn: () => api.getBootstrap({}) });
  const state = useQuery({
    queryKey: ["data"],
    queryFn: () => api.getData({}),
    enabled: boot.data?.configured === true,
  });
  const data = state.data;

  let value = "…";
  let label = small ? "Everyday left" : "Left for everyday spending";
  let caption: string | undefined;
  let rows: { id: string; title: string; detail?: string }[] | undefined;

  if (data && data.configured) {
    const today = data.today;
    const month = today.slice(0, 7);
    const txns = allTxns(data);
    const summary = summarizeMonth(monthCategories(data, month, txns), txns, plannedIncomeCents(data, month), month, today);
    const hidden = data.settings.hide_amounts === "Yes";
    if (hidden) {
      value = "Amounts hidden";
      caption = small ? "Amounts are hidden in the app" : "Turn amounts back on in the app's Settings to see them here.";
    } else {
      value = formatMoney(summary.everydayLeft <= -50 ? summary.everydayLeft : Math.max(0, summary.everydayLeft));
      caption = summary.everydayLeft > 0
        ? (small ? `About ${formatMoney(summary.everydayPerDay)} a day` : `About ${formatMoney(summary.everydayPerDay)} a day for the rest of the month`)
        : summary.everydayLeft <= -50
          ? `Over on everyday things — monthly bills and savings are not affected`
          : `Everyday money is used up for this month`;
      rows = data.goals
        .filter((g) => g.active && g.status !== "complete" && g.status !== "done")
        .slice(0, 3)
        .map((g) => {
          const v = goalView(data, g, today);
          const shown = v.debt ? Math.max(0, v.debtPaid) : v.progress;
          return {
            id: g.goalId,
            title: g.name,
            detail: `${formatMoney(shown)} of ${formatMoney(v.targetMain)}`,
          };
        });
    }
  } else if ((boot.data && !boot.data.configured) || (!state.isPending && boot.data?.configured)) {
    caption = small ? "Open the app" : "Open the app to see your budget";
  }

  return <Glance label={label} value={value} caption={caption} rows={rows} />;
}
