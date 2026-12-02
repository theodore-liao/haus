"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, SlidersHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { HeroCard } from "@/components/hero-card";
import { Pill, Pills } from "@/components/pills";
import { Money } from "@/components/money";
import { SectionLabel, kickerClass } from "@/components/type";
import { cn } from "@/lib/utils";
import { useScrollFits } from "@/lib/use-scroll-fits";
import { budgetTracker, netStatus, type BudgetTracker, type TrackerCell } from "@/lib/budget-tracker";
import { MonthlyBudgetEdit, replaceMonthly, saveMonthlyBudget } from "@/components/monthly-budget";
import type { Insight } from "@/lib/insights";
import { withBlurredMoney } from "@/components/blur-money";
import { InfoTip } from "@/components/info-tip";
import { InsightBreakdown } from "@/components/insight-breakdown";
import { CategoryMerchantDialog } from "@/components/category-merchants";
import { groupCategory } from "@/lib/category-breakdown";
import { storedYm } from "@/lib/range";
import { budgetFlows, type FlowRow } from "@/lib/spend-net";
import { categoryTrend } from "@/lib/spend-compare";
import { flowAfterRevision, reviseMatching } from "@/lib/txn-revise";
import type { TxnRow } from "@/lib/txn-row";
import { TransactionSheet, type TxnSave } from "../transactions/table";

const INSIGHT_TONE: Record<Insight["status"], string> = { act: "bad", watch: "warn", good: "good", info: "info" };
const TONE_ACCENT: Record<string, string> = { good: "#6FC4B0", warn: "#D4BE7A", bad: "#D48992", info: "#7EABD4" };
const NET: Record<"ahead" | "behind" | "even", { label: string; tone: string }> = {
  ahead: { label: "Ahead", tone: "good" },
  behind: { label: "Behind", tone: "bad" },
  even: { label: "On budget", tone: "info" },
};

function EditBudgets({ label = "Edit budgets" }: { label?: string }) {
  return (
    <Button asChild size="sm" variant="outline">
      <Link href="/spending#budget">
        <SlidersHorizontal aria-hidden className="size-3.5" />
        {label}
      </Link>
    </Button>
  );
}

export function GoalsClient({
  tracker,
  flows,
  txns,
  archiveCoversFrom,
  linked,
  daysLeft,
  reserve,
  retirement,
  retirementOn,
}: {
  tracker: BudgetTracker;
  flows: FlowRow[];
  txns: TxnRow[];
  /** First day stored history covers every institution; older months are only partly on file. */
  archiveCoversFrom: string | null;
  /** At least one account is linked, so Spending has a Budget card. */
  linked: boolean;
  daysLeft: number;
  reserve: Insight | null;
  retirement: Insight | null;
  retirementOn: boolean;
}) {
  const [budgets, setBudgets] = useState(() =>
    tracker.rows.map((row) => ({ category: row.category, monthly: row.monthly })),
  );
  const [seenTracker, setSeenTracker] = useState(tracker);
  if (seenTracker !== tracker) {
    setSeenTracker(tracker);
    setBudgets(tracker.rows.map((row) => ({ category: row.category, monthly: row.monthly })));
  }
  const [trackerBox, setTrackerBox] = useState<HTMLDivElement | null>(null);
  const trackerFits = useScrollFits(trackerBox);

  // A budget category opens the same window as a Spending donut slice, over the months the tracker covers.
  const router = useRouter();
  const [popupTitle, setPopupTitle] = useState<string | null>(null);
  const [edit, setEdit] = useState<TxnRow | null>(null);
  const [liveTxns, setLiveTxns] = useState(txns);
  const [liveFlows, setLiveFlows] = useState(flows);
  // Fresh server data replaces local edits, adjusted during render rather than in an effect.
  const [seen, setSeen] = useState({ txns, flows });
  if (seen.txns !== txns || seen.flows !== flows) {
    setSeen({ txns, flows });
    setLiveTxns(txns);
    setLiveFlows(flows);
  }
  function applySave(patch: TxnSave) {
    const revised = reviseMatching(liveTxns, patch);
    setLiveTxns((prev) => prev.map((row) => revised.get(row.id) ?? row));
    setLiveFlows((prev) => prev.map((flow) => flowAfterRevision(flow, revised)));
    setEdit((cur) => (cur && revised.has(cur.id) ? revised.get(cur.id)! : cur));
    router.refresh();
  }
  const tracked = useMemo(() => budgetTracker(liveFlows, budgets), [liveFlows, budgets]);
  const { rows, months, totals, net } = tracked;
  const monthBudget = budgets.reduce((sum, row) => sum + Math.max(0, row.monthly), 0);
  const status = netStatus(net);
  const ahead = rows.filter((r) => netStatus(r.net) === "ahead");
  const behind = rows.filter((r) => netStatus(r.net) === "behind");
  const best = ahead.length ? ahead[ahead.length - 1] : null;
  const worst = behind.length ? behind[0] : null;
  const current = totals[totals.length - 1];
  const span = months.length ? `${months[0].label}–${months[months.length - 1].label}` : "";
  const firstMonth = months.length ? months[0].ym : null;
  // Budgets leave out the charges the household excluded, so the window does too and its total matches the table.
  const budgetTxns = useMemo(() => liveTxns.filter((t) => !t.budgetExcluded), [liveTxns]);
  const windowTxns = useMemo(
    () => (firstMonth ? budgetTxns.filter((t) => storedYm(t.date) >= firstMonth) : []),
    [budgetTxns, firstMonth],
  );
  const popupLines = useMemo(() => (popupTitle ? groupCategory(windowTxns, popupTitle) : []), [popupTitle, windowTxns]);
  const popupMonthLines = useMemo(() => (popupTitle ? groupCategory(budgetTxns, popupTitle) : []), [popupTitle, budgetTxns]);
  const popupTrend = useMemo(
    () => (popupTitle ? categoryTrend(budgetFlows(liveFlows), popupTitle, archiveCoversFrom) : []),
    [liveFlows, popupTitle, archiveCoversFrom],
  );
  const leftOut = useMemo(
    () => (popupTitle ? groupCategory(liveTxns.filter((t) => t.budgetExcluded), popupTitle).length : 0),
    [liveTxns, popupTitle],
  );

  async function commitBudget(category: string, monthly: number) {
    const previous = budgets;
    setBudgets(replaceMonthly(budgets, category, monthly));
    await saveMonthlyBudget(category, monthly, () => setBudgets(previous));
  }

  return (
    <>
      <HeroCard
        kicker="Budget, last 3 months"
        supporting={
          rows.length === 0 ? (
            linked ? "Set monthly budgets on Spending to see where you come out ahead or behind." : "Budgets start once accounts are linked."
          ) : (
            <span className="prose-num">
              Against today&apos;s budgets, {span}, with {months[months.length - 1].label} counted through today.
              <span className="block">
                This month: <Money value={current.spent} /> spent of <Money value={monthBudget} />, {daysLeft} {daysLeft === 1 ? "day" : "days"} left.
              </span>            </span>
          )
        }
        aside={
          rows.length ? (
            <Pills compact>
              <Pill kicker="Categories ahead" accent={TONE_ACCENT.good}>
                {ahead.length}
              </Pill>
              <Pill kicker="Categories behind" accent={TONE_ACCENT.bad}>
                {behind.length}
              </Pill>
              <Pill kicker="Most ahead" accent={TONE_ACCENT.good}>
                <span className="block truncate text-[0.8em]" title={best?.category}>
                  {best?.category ?? "—"}
                </span>
              </Pill>
              <Pill kicker="Most behind" accent={TONE_ACCENT.bad}>
                <span className="block truncate text-[0.8em]" title={worst?.category}>
                  {worst?.category ?? "—"}
                </span>
              </Pill>
            </Pills>
          ) : undefined
        }
      >
        {rows.length === 0 ? (
          <span className="text-muted-foreground">—</span>
        ) : (
          <span className={cn(status === "ahead" && "text-positive", status === "behind" && "text-negative")}>
            <Money value={Math.abs(net)} />
            <span className="ml-2 text-[0.45em] font-medium text-muted-foreground">{status === "even" ? "on budget" : status}</span>
          </span>
        )}
      </HeroCard>

      <section className="space-y-3">
        <div className="goal-section-head">
          <SectionLabel className="mb-0">Budget by month</SectionLabel>
          {rows.length ? <EditBudgets /> : null}
        </div>
        {rows.length === 0 ? (
          <div className="chart-card flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-muted-foreground">
              {linked ? "No budgets yet. Set one per category on Spending." : "Budgets start once accounts are linked."}
            </p>
            {linked ? (
              <EditBudgets label="Set budgets" />
            ) : (
              <Button asChild size="sm" variant="outline">
                <Link href="/connections">
                  Link accounts <ArrowRight aria-hidden className="size-3.5" />
                </Link>
              </Button>
            )}
          </div>
        ) : (
          <div className="chart-card">
            <p className="footnote mb-3">
              Budget minus spent: <span className="text-positive">green</span> is saved, <span className="text-negative">red</span> is over.
            </p>
            {/* Wide screens: one table. */}
            <div
              ref={setTrackerBox}
              data-scroll-fits={trackerFits || undefined}
              className="soft-scroll hidden max-h-[32rem] sm:block"
            >
              <table className="w-full text-sm">
                <thead className="sticky top-0 bg-card text-left">
                  <tr className={cn("border-b border-border", kickerClass)}>
                    <th className="py-2 pr-3">Category</th>
                    <th className="py-2 pr-3 text-right">Budget / mo</th>
                    {months.map((m) => (
                      <th key={m.ym} className="py-2 pr-3 text-right">
                        {m.label}
                        {m.partial ? ", so far" : ""}
                      </th>
                    ))}
                    <th className="py-2 pr-3 text-right">Net, 3 months</th>
                    <th className="py-2 text-right">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {rows.map((r) => (
                    <tr
                      key={r.category}
                      className="cursor-pointer transition-colors hover:bg-secondary/60 has-[:focus-visible]:bg-secondary/60"
                      onClick={() => setPopupTitle(r.category)}
                    >
                      <td className="max-w-[14rem] truncate py-2.5 pr-3" title={r.category}>
                        <button
                          type="button"
                          className="max-w-full cursor-pointer truncate rounded-sm text-left focus-visible:outline-2 focus-visible:outline-ring"
                          aria-label={`${r.category}: show where it went`}
                        >
                          {r.category}
                        </button>
                      </td>
                      <td className="py-2.5 pr-3 text-right text-muted-foreground">
                        <MonthlyBudgetEdit
                          category={r.category}
                          monthly={r.monthly}
                          onCommit={(monthly) => void commitBudget(r.category, monthly)}
                        />
                      </td>
                      {r.cells.map((c, i) => (
                        <td key={months[i].ym} className="py-2.5 pr-3 text-right">
                          <Diff cell={c} />
                        </td>
                      ))}
                      <td className="py-2.5 pr-3 text-right font-semibold">
                        <Money value={r.net} signed />
                      </td>
                      <td className="py-2.5 text-right">
                        <NetChip net={r.net} />
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot className="border-t border-border text-sm font-semibold">
                  <tr>
                    <td className="py-2.5 pr-3">All budgets</td>
                    <td className="py-2.5 pr-3 text-right text-muted-foreground">
                      <Money value={monthBudget} />
                    </td>
                    {totals.map((c, i) => (
                      <td key={months[i].ym} className="py-2.5 pr-3 text-right">
                        <Diff cell={c} />
                      </td>
                    ))}
                    <td className="py-2.5 pr-3 text-right">
                      <Money value={net} signed />
                    </td>
                    <td className="py-2.5 text-right">
                      <NetChip net={net} />
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
            {/* Phones: one small card a category. */}
            <ul className="space-y-3 sm:hidden">
              {rows.map((r) => (
                <li
                  key={r.category}
                  className="cursor-pointer rounded-md border border-border p-3 transition-colors hover:bg-secondary/60 has-[:focus-visible]:bg-secondary/60"
                  onClick={() => setPopupTitle(r.category)}
                >
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      className="min-w-0 cursor-pointer truncate rounded-sm text-left text-sm focus-visible:outline-2 focus-visible:outline-ring"
                      aria-label={`${r.category}: show where it went`}
                    >
                      {r.category}
                    </button>
                    <NetChip net={r.net} />
                  </div>
                  <div className="mt-1 flex items-baseline justify-between gap-2 text-xs text-muted-foreground">
                    <span>
                      <MonthlyBudgetEdit
                        category={r.category}
                        monthly={r.monthly}
                        unit="/ mo"
                        onCommit={(monthly) => void commitBudget(r.category, monthly)}
                      />
                    </span>
                    <span className="whitespace-nowrap text-sm font-semibold text-foreground">
                      <Money value={r.net} signed /> <span className="font-normal text-muted-foreground">net, 3 mo</span>
                    </span>
                  </div>
                  <div className="mt-2 grid grid-cols-3 gap-2 text-xs">
                    {r.cells.map((c, i) => (
                      <div key={months[i].ym}>
                        <div className="text-muted-foreground">
                          {months[i].label}
                          {months[i].partial ? " so far" : ""}
                        </div>
                        <Diff cell={c} />
                      </div>
                    ))}
                  </div>
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>

      <section className="space-y-3">
        <div className="goal-section-head">
          <SectionLabel className="mb-0">Staying on track</SectionLabel>
        </div>
        <div className="goal-stack">
          {reserve ? (
            <InsightGoal insight={reserve} title="Emergency fund" />
          ) : (
            <QuietGoal title="Emergency fund" text="Link a bank or card account so Haus can measure your emergency fund." href="/connections" link="Open Connections" />
          )}
          {retirement ? (
            <InsightGoal insight={retirement} title="Retirement" />
          ) : (
            <QuietGoal
              title="Retirement"
              text={retirementOn ? "The Retirement planner needs your pay and spending to judge this." : "Turn on Retirement in Settings to plan for it here."}
              href={retirementOn ? "/retirement" : "/settings"}
              link={retirementOn ? "Open Retirement" : "Open Settings"}
            />
          )}
        </div>
      </section>

      <CategoryMerchantDialog
        open={popupTitle != null}
        title={popupTitle ?? ""}
        lines={popupLines}
        monthLines={popupMonthLines}
        note={leftOut > 0 ? "Charges left out of budgets are not listed." : undefined}
        onClose={() => setPopupTitle(null)}
        onOpenTxn={setEdit}
        positiveAmounts
        trend={popupTrend}
      />
      <TransactionSheet row={edit} onClose={() => setEdit(null)} onSaved={applySave} />
    </>
  );
}

/** Saved (green, +) or over (red, −) for one month; a month with nothing budgeted yet reads as a dash. */
function Diff({ cell }: { cell: TrackerCell }) {
  if (cell.budget <= 0 && cell.spent <= 0) return <span className="text-muted-foreground">—</span>;
  return <Money value={cell.diff} signed />;
}

function NetChip({ net }: { net: number }) {
  const s = NET[netStatus(net)];
  return (
    <span className="status-chip" data-tone={s.tone}>
      {s.label}
    </span>
  );
}

function StatusChip({ tone, label }: { tone: string; label: string }) {
  return (
    <span className="status-chip" data-tone={tone}>
      {label}
    </span>
  );
}

function QuietGoal({ title, text, href, link }: { title: string; text: string; href: string; link: string }) {
  return (
    <article className="chart-card insight-card goal-card">
      <div className="goal-top">
        <span className="kicker">{title}</span>
      </div>
      <div className="goal-next">
        <p className="mt-3 flex-1 text-sm leading-relaxed text-muted-foreground">{text}</p>
        <Link href={href} className="insight-link">
          {link} <ArrowRight aria-hidden className="size-3.5" />
        </Link>
      </div>
    </article>
  );
}

/** One measure as a full-width card: the answer on the left and, with room, its figures beside it. */
function InsightGoal({ insight, title }: { insight: Insight; title: string }) {
  const tone = INSIGHT_TONE[insight.status];
  return (
    <article className={cn("chart-card insight-card goal-card", insight.breakdown && "goal-card-split")}>
      <div className="goal-top flex items-center justify-between gap-2">
        <span className="kicker inline-flex items-center gap-1">
          {title}
          <InfoTip label={`How this is worked out: ${title}`}>{withBlurredMoney(insight.math)}</InfoTip>
        </span>
        <StatusChip tone={tone} label={insight.status === "act" ? "Act" : insight.status === "watch" ? "Watch" : insight.status === "good" ? "On track" : "For reference"} />
      </div>
      <div className="goal-head">
      <div
        className={cn(
          "display-number mt-3",
          insight.status === "act" && "text-negative",
          insight.status === "watch" && "text-accent",
          insight.status === "good" && "text-positive",
        )}
      >
        <span className="money">{insight.value}</span>
      </div>
      {insight.meter ? (
        <div className="mt-3">
          <div className="meter-wrap">
            <div className="meter" data-tone={tone}>
              <span style={{ width: `${(insight.meter.fill * 100).toFixed(1)}%` }} />
            </div>
            <span className="meter-tick" style={{ left: `${(insight.meter.target * 100).toFixed(1)}%` }} aria-hidden />
          </div>
          <div className="footnote prose-num mt-1.5">{withBlurredMoney(insight.meter.label)}</div>
        </div>
      ) : null}
      </div>
      {insight.breakdown ? (
        <div className="goal-figures">
          <InsightBreakdown rows={insight.breakdown} />
        </div>
      ) : null}
      <div className="goal-next">
        <p className="prose-num mt-3 flex-1 text-sm leading-relaxed text-muted-foreground">{withBlurredMoney(insight.next)}</p>
        {insight.href ? (
          <Link href={insight.href} className="insight-link">
            Open {insight.href === "/retirement" ? "Retirement" : "Spending"} <ArrowRight aria-hidden className="size-3.5" />
          </Link>
        ) : null}
      </div>
    </article>
  );
}
