import { PageHeader } from "../design";
import { useNav } from "../nav";
import { Section } from "../ui";

/** "How goals work" (design Part 5, screens/53): the set-aside and moved
 *  flow, whole-account goals, and free money, in plain sentences. */
export function HowGoalsWork() {
  const nav = useNav();
  return (
    <>
      <PageHeader onBack={nav.back}>How goals work</PageHeader>
      <p className="mt-2 text-[var(--ink-2)]">
        A goal is a label on money in your real accounts. The money does not live in the app — the app keeps track of which part of an account belongs to which goal.
      </p>

      <Section title="Setting money aside">
        <p className="mt-3">
          When you set money aside for a goal, the app writes it down and tells you what to move in your bank app — for example, “Move $150 from Checking to Savings”.
          The money still shows in the account until the transfer actually happens.
        </p>
        <p className="mt-3">
          When a transfer of the same amount arrives in that account within 7 days, the app marks the same entry as moved. It never adds a second entry, so the money is never counted twice.
        </p>
      </Section>

      <Section title="A whole account">
        <p className="mt-3">
          A goal can be a whole account — “all of it, as it grows”. Then the goal is simply the account's balance, and deposits and interest count by themselves, with no entries to add.
          It is not offered for the account you spend from, or for an account that already holds other goals' money.
        </p>
        <p className="mt-3">
          Setting money aside for a whole-account goal adds it on top of the balance until the transfer arrives. Then the balance includes it, and the set-aside drops away.
        </p>
      </Section>

      <Section title="Free money">
        <p className="mt-3">
          An account cannot promise more than it holds. Each account page shows its free money: the balance, minus everything its goals have claimed, minus the non-monthly money being kept there.
          If you try to set aside more than is free, the app says how much is free instead.
        </p>
      </Section>

      <Section title="Spending from a goal">
        <p className="mt-3">
          When you pay for something from a goal, the purchase uses the goal, not this month's budget. It lowers the goal, and it does not count as this month's spending.
        </p>
        <p className="mt-3">
          Every entry has a date you can change. An entry with an earlier date uses that month's budget, and the app says so when you pick one.
        </p>
      </Section>
    </>
  );
}
