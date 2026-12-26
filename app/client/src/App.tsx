import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "./api";
import { readDemoHousehold } from "./demo-household";
import { DataProvider } from "./data";
import { NavProvider, Shell, useNav } from "./nav";
import { Skeleton, ToastProvider } from "./ui";
import { SetupScreen, FirstRun } from "./screens/Setup";
import { Home } from "./screens/Home";
import { Review } from "./screens/Review";
import { Budget } from "./screens/Budget";
import { CategoryPage } from "./screens/CategoryPage";
import { Bills } from "./screens/Bills";
import { Reports } from "./screens/Reports";
import { CloseMonth } from "./screens/CloseMonth";
import { Transactions } from "./screens/Transactions";
import { TransactionPage } from "./screens/TransactionPage";
import { MerchantPage } from "./screens/MerchantPage";
import { Goals } from "./screens/Goals";
import { GoalPage } from "./screens/GoalPage";
import { Accounts } from "./screens/Accounts";
import { AccountPage } from "./screens/AccountPage";
import { ImportPage } from "./screens/ImportPage";
import { Settings } from "./screens/Settings";
import { GoogleSheet } from "./screens/GoogleSheet";
import { WeeklyCheckin } from "./screens/WeeklyCheckin";
import { BudgetBuilder } from "./screens/BudgetBuilder";
import { Annual } from "./screens/Annual";
import { OwedPage } from "./screens/OwedPage";
import { HowGoalsWork } from "./screens/HowGoalsWork";
import { Income } from "./screens/Income";
import { CountrySetupPage } from "./screens/CountrySetup";
import { Planner } from "./screens/Planner";

function Router() {
  const { route } = useNav();
  switch (route.page) {
    case "home": return <Home />;
    case "budget": return <Budget />;
    case "transactions": return <Transactions />;
    case "goals": return <Goals />;
    case "accounts": return <Accounts />;
    case "review": return <Review />;
    case "bills": return <Bills />;
    case "reports": return <Reports initialTab={route.tab} />;
    case "close-month": return <CloseMonth />;
    case "sheet": return <GoogleSheet />;
    case "checkin": return <WeeklyCheckin />;
    case "builder": return <BudgetBuilder />;
    case "annual": return <Annual />;
    case "owed": return <OwedPage />;
    case "income": return <Income setup={route.setup} />;
    case "planner": return <Planner tab={route.tab} year={route.year} />;
    case "country-setup": return <CountrySetupPage />;
    case "how-goals-work": return <HowGoalsWork />;
    case "category": return <CategoryPage id={route.id} month={route.month} />;
    case "transaction": return <TransactionPage id={route.id} />;
    case "merchant": return <MerchantPage name={route.name} month={route.month} />;
    case "goal": return <GoalPage id={route.id} />;
    case "account": return <AccountPage id={route.id} />;
    case "import": return <ImportPage />;
    case "settings": return <Settings section={route.section} />;
    default: return <Home />;
  }
}

function ShellWithBadge() {
  const dataQ = useQuery({ queryKey: ["data"], queryFn: () => api.getData({ household: readDemoHousehold() }) });
  const [firstRunDone, setFirstRunDone] = useState(false);
  const { route } = useNav();
  const reviewCount = dataQ.data?.reviewItems.filter((r) => r.status === "open").length ?? 0;
  if (dataQ.data && dataQ.data.transactions.length === 0 && !firstRunDone) {
    return <FirstRun onDone={() => setFirstRunDone(true)} />;
  }
  return (
    // C134/C136: the Planner uses the full width and asks the sidebar
    // to start folded (a stored choice still wins — layout.ts).
    <Shell reviewCount={reviewCount} startFolded={route.page === "planner"}>
      <Router />
    </Shell>
  );
}

export function App() {
  const bootQ = useQuery({ queryKey: ["bootstrap"], queryFn: () => api.getBootstrap({}) });

  if (bootQ.isPending) {
    return (
      <div className="mx-auto w-full max-w-2xl px-5">
        <Skeleton />
      </div>
    );
  }
  if (bootQ.isError || !bootQ.data) {
    return (
      <div className="mx-auto w-full max-w-2xl px-5 pt-10">
        <h1 className="text-2xl font-bold">The budget didn't load.</h1>
        <p className="mt-2 text-[var(--ink-2)]">Check your connection, then try again.</p>
        <button
          type="button"
          className="mt-4 min-h-11 rounded-lg bg-[var(--acc)] px-5 font-semibold text-white"
          onClick={() => void bootQ.refetch()}
        >
          Try again
        </button>
      </div>
    );
  }
  if (!bootQ.data.configured) {
    return (
      <ToastProvider>
        <SetupScreen />
      </ToastProvider>
    );
  }
  return (
    <ToastProvider>
      <NavProvider>
        <DataProvider>
          <ShellWithBadge />
        </DataProvider>
      </NavProvider>
    </ToastProvider>
  );
}
