"use client";

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  useTransition,
  type CSSProperties,
  type ReactNode,
} from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Area, CartesianGrid, ComposedChart, Line, ReferenceDot, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { CircleHelp, Plus, X } from "lucide-react";
import { Money } from "@/components/money";
import { DateField, NumberField, Segmented } from "@/components/number-field";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { InfoTip } from "@/components/info-tip";
import { useScrollFits } from "@/lib/use-scroll-fits";
import { Callout } from "@/components/callout";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { clientId } from "@/lib/client-id";
import { niceTicks } from "@/lib/chart-ticks";
import { formatApprox, formatPct, formatWhole, roundApprox } from "@/lib/format";
import { givenName, isPlaceholderName } from "@/lib/owners";
import { inOrder } from "@/lib/in-order";
import type { PlanChildPref, ProjectionPrefs } from "@/lib/projection-prefs";
import {
  EXPENSE_KINDS,
  MAX_EXPENSES,
  byYear,
  countable,
  expenseLabel,
  expensesForPlan,
  plannedExpenses,
  type ExpenseKind,
  type PlanExpensePref,
} from "@/lib/plan-expenses";
import { PLAN_DEFAULTS, mergeChildren, retireTiming } from "@/lib/retirement-snapshot";
import { employerOwner, partnerWork, type OtherIncomeSource, type WorkExtras, type WorkPlan } from "@/lib/income-owner";
import type { EquityEvent, EquityYear } from "@/lib/equity-comp";
import {
  affordableSpend,
  balancePath,
  kidCostIn,
  MEDICARE_AGE,
  earliestRetireAge,
  IMPOSSIBLE_MESSAGE,
  requiredSaving,
  retirementNumber,
  type PathPoint,
  type RetirementPlanInput,
} from "@/lib/retirement-plan";

export type Holder = { key: "A" | "B"; name: string; birthdate: string | null };

/** What the household saves in a year now, and every part it comes from, so the page can show its working. */
export type SaveNow = {
  amount: number;
  /** Regular take-home pay a year, bonuses dropped. */
  pay: number;
  /** `partner` says whose a paycheck is when it only lands in that partner's own account. */
  paySources: { label: string; amount: number; cadence: string; perYear: number; partner: "A" | "B" | null }[];
  /** All spending a year, loan payments included. */
  spend: number;
  /** Spending over `basis`, before scaling to a year by `factor`. */
  spendPeriod: number;
  loans: number;
  factor: number;
  /** Retirement contributions a year: the 3 months before this one, times 4. */
  contributions: number;
  /** Retirement contributions over those 3 months, before times 4. */
  contributionsPeriod: number;
  /** RSU vests in the 3 months before this one, null when there are none. The year is that total times 4. */
  vests: (EquityYear & { items: EquityEvent[] }) | null;
  /** ESPP purchases in the 3 months before this one, null when there are none. The year is that total times 4. */
  espp: (EquityYear & { items: EquityEvent[] }) | null;
  basis: string;
  /** Income that isn't pay and keeps coming (rent, interest), each a year: the 3 months before this one, times 4. */
  other: OtherIncomeSource[];
  /** Each partner's workplace plans, whose names place pay that lands in a joint account. */
  plans: WorkPlan[];
  /** Each partner's vests, ESPP purchases, and plan contributions a year. */
  extras: WorkExtras;
};

const LIVING = "#7EABD4";
const KIDS = "#D4BE7A";
const EXPENSES = "#C99AB0";
const HEALTH = "#8FC7A0";
/** Target path: the least saving that lands on the number. Your path: what you save now. */
const TARGET_LINE = "#D4BE7A";
const YOUR_LINE = "#7EABD4";
/** Weak and strong markets sit this far either side of the growth and after-retiring returns. */
const MARKET_SWING = 0.02;
const AXIS = { fontSize: 11, fill: "#8fa0b8", fontFamily: "var(--font-geist-sans)" };
const GRID = "rgba(148,163,184,0.12)";
const RETIRE_MAX = PLAN_DEFAULTS.retireMax;
/** When the money lasts for good, the chart stops here so the years that matter fill it. */
const FOREVER_CHART_END = 80;
/** Room right of the plot for the number and market-band labels, so no label sits on a line. */
const CHART_LABEL_MARGIN = 84;
/** Without birthdates the planner assumes this age today, and the slider moves only the retirement year. */
const ASSUMED_AGE = PLAN_DEFAULTS.assumedAge;
/** The most children the planner holds, matching what the household settings accept. */
const MAX_CHILDREN = 12;
/** Planned children can be born up to this many years ahead. */
const MAX_BIRTH_AHEAD = 40;

/** Saves edits a moment after typing stops, and on leaving the page. */
/**
 * Back and Forward can bring this page back from the browser's cache, holding inputs from before later edits. Editing
 * that stale copy would save old values over newer ones, so reload it to show what is saved.
 */
function useFreshOnBack() {
  useEffect(() => {
    const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
    if (nav?.type === "back_forward" && new URL(nav.name).pathname === window.location.pathname) {
      window.location.reload();
      return;
    }
    const onShow = (e: PageTransitionEvent) => {
      if (e.persisted) window.location.reload();
    };
    window.addEventListener("pageshow", onShow);
    return () => window.removeEventListener("pageshow", onShow);
  }, []);
}

const SAVE_TOAST = "planner-save";

/** Saves planner inputs shortly after they change. A refused or failed save says so in a toast, where the person is working. */
function usePersist() {
  const pending = useRef<ProjectionPrefs>({});
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // One save at a time. A birthdate waits until the slider request already on its way has been stored,
  // so the year the server keeps is the one on screen.
  const run = useRef(inOrder()).current;
  /** Sends what is waiting now; the promise settles once the server has answered. */
  const flush = useCallback(async () => {
    clearTimeout(timer.current);
    const body = pending.current;
    if (Object.keys(body).length === 0) {
      await run(() => Promise.resolve());
      return;
    }
    pending.current = {};
    await run(async () => {
      try {
        const res = await fetch("/api/household", {
          method: "PATCH",
          keepalive: true,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ projectionPrefs: body }),
        });
        if (res.ok) toast.dismiss(SAVE_TOAST);
        else saveFailed();
      } catch {
        saveFailed();
      }
    });
  }, [run]);
  useEffect(() => {
    const leave = () => void flush();
    window.addEventListener("pagehide", leave);
    return () => {
      window.removeEventListener("pagehide", leave);
      void flush();
    };
  }, [flush]);
  const persist = useCallback(
    (patch: ProjectionPrefs) => {
      Object.assign(pending.current, patch);
      clearTimeout(timer.current);
      timer.current = setTimeout(flush, 500);
    },
    [flush],
  );
  return { persist, flush };
}

function saveFailed() {
  toast.error("Haus couldn't save your last change. It still applies on this page, but may be gone when you come back.", {
    id: SAVE_TOAST,
    duration: 10_000,
  });
}

/** True on phone-width screens, where the chart has no room for labels beside the plot. */
function useNarrow() {
  return useSyncExternalStore(
    (onChange) => {
      const query = window.matchMedia("(max-width: 639px)");
      query.addEventListener("change", onChange);
      return () => query.removeEventListener("change", onChange);
    },
    () => window.matchMedia("(max-width: 639px)").matches,
    () => false,
  );
}

/** An element's width, kept current as it resizes. Zero until it has been measured. */
function useWidth(el: HTMLElement | null) {
  const [width, setWidth] = useState(0);
  useEffect(() => {
    if (!el) return;
    const watcher = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    watcher.observe(el);
    return () => watcher.disconnect();
  }, [el]);
  return width;
}

let textCanvas: CanvasRenderingContext2D | null | undefined;
/** How wide a chart label draws, in pixels; an estimate where text can't be measured. */
function textWidth(text: string, fontSize: number) {
  if (textCanvas === undefined) textCanvas = typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d");
  if (!textCanvas) return text.length * fontSize * 0.6;
  textCanvas.font = `${fontSize}px ${getComputedStyle(document.body).fontFamily}`;
  return textCanvas.measureText(text).width;
}

/**
 * A bar's width as a share of its track. Rounded, because the server and the browser can differ in a float's last digit
 * (their pow differs), and an unrounded width would not match when the page hydrates.
 */
function barWidth(share: number) {
  return `${(Math.min(1, Math.max(0, share)) * 100).toFixed(2)}%`;
}

function roundInvested(n: number) {
  return Math.round(n / 10_000) * 10_000;
}

function fmtRate(n: number) {
  return `${new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }).format(n)}%`;
}

function compact(n: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", notation: "compact", maximumSignificantDigits: 3 }).format(n);
}

export function RetirementPlan({
  accounts,
  childAccounts,
  saveNow,
  holders,
  today,
  saved,
  investedDefault,
  netWorth,
  spendNow,
  childBalances,
  householdChildren,
}: {
  /** The accounts table. Null when there are no retirement accounts. */
  accounts: ReactNode;
  /** Child accounts and notes, between the top cards and the planner. */
  childAccounts: ReactNode;
  saveNow: SaveNow | null;
  holders: Holder[];
  today: string;
  saved: ProjectionPrefs;
  investedDefault: number;
  netWorth: number;
  /** Yearly spending today without loan payments, the starting point for Spend a year. Null without transactions. */
  spendNow: number | null;
  childBalances: number;
  householdChildren: { id: string; name: string }[];
}) {
  const { persist, flush: flushPrefs } = usePersist();
  useFreshOnBack();
  const downId = useId();
  const withDob = holders.filter((holder) => holder.birthdate);
  const [holderKey, setHolderKey] = useState<"A" | "B">(
    saved.holderKey && withDob.some((holder) => holder.key === saved.holderKey) ? saved.holderKey : (withDob[0]?.key ?? "A"),
  );
  const [rate, setRate] = useState<number>(saved.rate ?? PLAN_DEFAULTS.rate);
  const [retireAgeSaved, setRetireAge] = useState<number>(saved.retireAge ?? PLAN_DEFAULTS.retireAge);
  const [yearsFallback, setYearsFallback] = useState<number>(saved.yearsFallback ?? PLAN_DEFAULTS.yearsFallback);
  const [inflation, setInflation] = useState<number>(saved.inflation ?? PLAN_DEFAULTS.inflation);
  // Invested is a planning figure, rounded to the nearest $10,000 like the rest of the planner.
  const investedRounded = roundInvested(investedDefault);
  // Without a figure of its own, Invested follows the accounts, so a price refresh updates it too.
  const [investedOwn, setInvestedOwn] = useState<number | null>(saved.invested != null ? roundInvested(saved.invested) : null);
  const invested = investedOwn ?? investedRounded;
  const setInvested = (v: number | null) => {
    setInvestedOwn(v);
    persist({ invested: v });
  };
  const [annualSpend, setAnnualSpend] = useState(saved.annualSpend ?? spendNow ?? 0);
  const [liveTo, setLiveTo] = useState<number>(saved.liveTo ?? PLAN_DEFAULTS.liveTo);
  const [mode, setMode] = useState<"forever" | "down">(saved.spendMode ?? "forever");
  const [childAnnual, setChildAnnual] = useState<number>(saved.childAnnual ?? PLAN_DEFAULTS.childAnnual);
  const [collegeAnnual, setCollegeAnnual] = useState<number>(saved.collegeAnnual ?? PLAN_DEFAULTS.collegeAnnual);
  const [kids, setKids] = useState<PlanChildPref[]>(() => mergeChildren(saved.planChildren, householdChildren));
  // Large expenses as saved. A plan from before the list keeps its house, bought the year it said, until the list is edited.
  const [expensesSaved, setExpensesSaved] = useState<PlanExpensePref[] | null>(saved.expenses ?? null);
  const [wageGrowth, setWageGrowth] = useState<number | null>(saved.wageGrowth ?? null);
  const [otherIncome, setOtherIncome] = useState(saved.otherIncome ?? 0);
  const [otherIncomeAge, setOtherIncomeAge] = useState<number>(saved.otherIncomeAge ?? PLAN_DEFAULTS.otherIncomeAge);
  const [taxPct, setTaxPct] = useState<number>(saved.taxPct ?? PLAN_DEFAULTS.taxPct);
  const [returnAfter, setReturnAfter] = useState<number | null>(saved.returnAfter ?? null);
  const [todayMoney, setTodayMoney] = useState(saved.todayMoney !== false);
  const [saveOverride, setSaveOverride] = useState<number | null>(saved.saveOverride ?? null);
  const [healthcareAnnual, setHealthcareAnnual] = useState<number>(saved.healthcareAnnual ?? PLAN_DEFAULTS.healthcareAnnual);
  const [retireAgeA, setRetireAgeA] = useState<number | undefined>(saved.retireAgeA ?? undefined);
  const [retireAgeB, setRetireAgeB] = useState<number | undefined>(saved.retireAgeB ?? undefined);
  // Whose each paycheck is, where neither its account nor its employer can say.
  const [payOwners, setPayOwners] = useState<Record<string, "A" | "B">>(saved.payOwners ?? {});
  // Each partner's work income: what stops coming in when they retire.
  const pay = saveNow ? partnerWork(saveNow.paySources, payOwners, saveNow.plans, saveNow.extras) : null;

  /** One setter per saved value: update the page now, save shortly after. */
  function bind<K extends keyof ProjectionPrefs>(key: K, set: (v: NonNullable<ProjectionPrefs[K]>) => void) {
    return (v: NonNullable<ProjectionPrefs[K]>) => {
      set(v);
      persist({ [key]: v } as ProjectionPrefs);
    };
  }

  // When each partner retires: one shared answer with the page header and Insights, so they never disagree.
  const timing = retireTiming({
    prefs: { holderKey, retireAge: retireAgeSaved, yearsFallback, retireAgeA, retireAgeB },
    holders,
    today,
    partnerPay: pay,
  });
  const { ageNow, currentYear, minRetire, maxRetire, retireAge, retireYear, planAge, partners, early } = timing;
  // Whose age the axis uses, as the timing settled it: a saved choice whose birthdate is gone falls back to the other.
  const holder = holders.find((item) => item.key === timing.holderKey) ?? holders[0];
  // First names, as the sidebar shows them: these labels sit in narrow places. While Settings still holds a placeholder
  // for the primary ("New User"), the planner says "you" instead. A spouse always has a real name, or there is none.
  const isYou = (key: "A" | "B") => key === "A" && isPlaceholderName(holders.find((item) => item.key === key)?.name);
  const nameOf = (key: "A" | "B") => {
    if (isYou(key)) return "you";
    const full = holders.find((item) => item.key === key)?.name ?? "";
    return givenName(full) || full || "Partner 2";
  };
  const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
  /** "Sam retires", "You retire". */
  const retires = (key: "A" | "B") => `${capital(nameOf(key))} ${isYou(key) ? "retire" : "retires"}`;
  /** "Sam's", "your". */
  const whose = (key: "A" | "B") => (isYou(key) ? "your" : `${nameOf(key)}'s`);
  /** Where a partner's retire slider goes until their birthdate is known. */
  const birthdateBox = (person: Holder) => (
    <BirthdateBox
      key={person.key}
      who={person.key}
      label={`${capital(whose(person.key))} birthdate`}
      help={
        holders.length > 1
          ? `Add it to choose when ${isYou(person.key) ? "you retire" : `${nameOf(person.key)} retires`}.`
          : "Add it to use your real age."
      }
      today={today}
      beforeSave={flushPrefs}
    />
  );
  const lastKey = early ? (early.key === "A" ? "B" : "A") : null;
  /** Moving one partner's slider pins both ages, so neither shifts when the other moves. */
  function setPartnerAge(key: "A" | "B", age: number) {
    if (!partners) return;
    const next = { retireAgeA: partners.find((p) => p.key === "A")!.retireAge, retireAgeB: partners.find((p) => p.key === "B")!.retireAge };
    if (key === "A") next.retireAgeA = age;
    else next.retireAgeB = age;
    setRetireAgeA(next.retireAgeA);
    setRetireAgeB(next.retireAgeB);
    persist(next);
  }
  function markPay(label: string, who: "A" | "B") {
    const next = { ...payOwners, [label]: who };
    setPayOwners(next);
    persist({ payOwners: next });
  }
  const expenses = expensesSaved ?? plannedExpenses(saved, { retireYear, currentYear, planAge });
  function updateExpenses(next: PlanExpensePref[]) {
    setExpensesSaved(next);
    persist({ expenses: next });
  }
  const returnShown = returnAfter ?? rate - 2;

  const input: RetirementPlanInput = {
    ageNow: planAge,
    currentYear,
    growth: rate / 100,
    inflation: inflation / 100,
    returnAfter: returnShown / 100,
    retireAge,
    liveTo,
    mode,
    invested,
    annualSpend,
    childAnnual,
    collegeAnnual,
    children: kids.map((kid) => ({ birthYear: kid.birthYear })),
    childBalances,
    expenses: expensesForPlan(expenses, { currentYear, planAge }),
    wageGrowth: wageGrowth != null ? wageGrowth / 100 : undefined,
    otherIncome,
    otherIncomeAge,
    tax: taxPct / 100,
    healthcareAnnual,
    earlyStop: early ? { age: early.age, pay: early.pay } : null,
  };
  const result = retirementNumber(input);
  const valid = result.error == null && !result.impossible && result.number != null && result.number > 0;
  const number = valid ? result.number! : null;
  const needed = number != null ? requiredSaving(input, number) : null;
  const planPath = needed != null ? balancePath(input, needed) : null;
  // What the household saves: its own figure when it gave one, otherwise the estimate from pay and spending.
  const saving = saveOverride ?? (saveNow != null ? saveNow.amount : null);
  const pacePath = number != null && saving != null ? balancePath(input, Math.max(0, saving)) : null;
  const latestRetire = ageNow != null ? maxRetire : RETIRE_MAX;
  const paceAge = number != null && saving != null ? earliestRetireAge(input, Math.max(0, saving), liveTo - 1) : null;

  // Your path is what you save now; without that, the target path stands in for it.
  const yourSaving = saving != null ? Math.max(0, saving) : (needed ?? 0);
  const swing = (by: number): RetirementPlanInput => ({ ...input, growth: input.growth + by, returnAfter: input.returnAfter + by });
  const weakPath = number != null ? balancePath(swing(-MARKET_SWING), yourSaving) : null;
  const strongPath = number != null ? balancePath(swing(MARKET_SWING), yourSaving) : null;
  const affordable = saving != null && number != null ? affordableSpend(input, Math.max(0, saving)) : null;

  function updateKids(next: PlanChildPref[]) {
    setKids(next);
    persist({ planChildren: next });
  }

  const kidsChange = Array.from({ length: Math.max(0, retireYear - currentYear) }, (_, i) => currentYear + 1 + i).some(
    (year) => Math.abs(kidCostIn(year, input) - kidCostIn(currentYear, input)) > 0.5,
  );
  const paceNumber = paceAge != null && paceAge < retireAge ? retirementNumber({ ...input, retireAge: paceAge }).number : null;
  // Amounts are entered in today's prices; this is what one becomes in the dollars of a later year.
  const inYear = (amount: number, year: number) => amount * (1 + inflation / 100) ** Math.max(0, year - currentYear);
  /** The age a calendar year falls at, on the planner's age scale. */
  const ageIn = (year: number) => Math.floor(planAge) + (year - currentYear);
  const firstCollege = kids
    .filter((kid): kid is PlanChildPref & { birthYear: number } => kid.birthYear != null && kid.birthYear + 18 >= currentYear)
    .sort((a, b) => a.birthYear - b.birthYear)[0];
  // Kid costs above today's before retiring come out of saving; what leaving home frees up comes back.
  const preRetireYears = Array.from({ length: Math.max(0, retireYear - currentYear) }, (_, i) => currentYear + 1 + i);
  const kidNow = kidCostIn(currentYear, input);
  const kidExtra = preRetireYears.map((year) => ({ year, cost: kidCostIn(year, input) - kidNow }));
  const kidSavingCut = kidExtra.reduce((sum, y) => sum + Math.max(0, y.cost), 0);
  const kidSavingFreed = kidExtra.reduce((sum, y) => sum + Math.max(0, -y.cost), 0);
  const kidCutYears = kidExtra.filter((y) => y.cost > 0.5).map((y) => y.year);
  // Partners retiring apart: name both. A different age moves both by the same years, as the pace search does.
  const bothAt = (shift: number) =>
    partners!
      .slice()
      .sort((a, b) => a.retireYear - b.retireYear)
      .map((p) => `${nameOf(p.key)} at ${p.retireAge - shift}`)
      .join(", ");
  const retireFor = (age: number) => {
    if (early && partners) {
      const shift = retireAge - age;
      if (shift === 0) return `retire as planned (${bothAt(0)})`;
      const n = Math.abs(shift);
      return `both retire ${n} ${n === 1 ? "year" : "years"} ${shift > 0 ? "sooner" : "later"} (${bothAt(shift)})`;
    }
    return ageNow != null ? `retire at ${age}` : `retire in ${currentYear + (age - Math.floor(planAge))}`;
  };

  const toRetireYear = (1 + inflation / 100) ** Math.max(0, retireYear - currentYear);
  const unit = todayMoney ? 1 : toRetireYear;
  // Years after retiring that still carry kid or college costs; the number has to pay for those.
  const kidAfter = Array.from({ length: 40 }, (_, i) => retireYear + i).filter((year) => kidCostIn(year, input) > 0.5);
  const kidAfterYears = kidAfter.length ? { from: kidAfter[0], to: kidAfter[kidAfter.length - 1] } : null;

  // A large expense before retiring that leaves less than nothing saved, on your path (or the target's without one).
  const shortExpenses = new Set(
    expenses
      .filter((e) => countable(e, currentYear) && e.year! < retireYear)
      .filter((e) => {
        const path = pacePath ?? planPath;
        const at = Math.max(Math.floor(planAge) + 1, ageIn(e.year!));
        const i = path ? path.findIndex((p) => p.age === at) : -1;
        return i > 0 && path![i].balance < 0 && path![i - 1].balance >= 0;
      })
      .map((e) => e.id),
  );

  const lastKidYear = kids.reduce<number | null>((last, kid) => (kid.birthYear == null ? last : Math.max(last ?? 0, kid.birthYear + 21)), null);

  return (
    <>
      {/* Retirement accounts carry more columns, so they take two thirds; child accounts sit beside them at the same height. */}
      <div className={`grid items-stretch gap-4 ${accounts ? "lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]" : ""}`}>
        {accounts}
        {childAccounts}
      </div>

      <Card>
        <CardHeader row>
          <CardTitle>Retirement planner</CardTitle>
          <div className="planner-choices">
            {withDob.length > 1 ? (
              <div className="planner-ages">
                <span className="kicker">Ages are</span>
                <Segmented
                  label="Whose age"
                  value={timing.holderKey}
                  onChange={bind("holderKey", setHolderKey)}
                  options={withDob.map((person) => ({ value: person.key, label: capital(nameOf(person.key)) }))}
                />
              </div>
            ) : null}
            {number != null ? (
              <Segmented
                label="Show amounts in"
                value={todayMoney ? "today" : "future"}
                onChange={(v) => bind("todayMoney", setTodayMoney)(v === "today")}
                options={[
                  { value: "today", label: "Today's dollars" },
                  { value: "future", label: "Future dollars" },
                ]}
              />
            ) : null}
          </div>
        </CardHeader>
        <CardContent>
          <div className="planner-layout">
          <PlannerAnswer
            result={result}
            number={number}
            needed={needed}
            saveNow={saveNow}
            saving={saving}
            paceAge={paceAge}
            affordable={affordable}
            mode={mode}
            invested={invested}
            annualSpend={annualSpend}
            retireAge={retireAge}
            retireText={retireFor(retireAge)}
            retireFor={retireFor}
            latestRetire={latestRetire}
            liveTo={liveTo}
            rate={rate}
            inflation={inflation}
            wageGrowth={wageGrowth}
            kidsChange={kidsChange}
            todayMoney={todayMoney}
            retireYear={retireYear}
            toRetireYear={toRetireYear}
            savingField={
              <SaveOverrideField
                value={saveOverride}
                saveNow={saveNow}
                onValue={(v) => {
                  setSaveOverride(v);
                  persist({ saveOverride: v });
                }}
              />
            }
          />

          <div className="planner-chart min-w-0">
            {/* Directly above the graph it moves. Kept out of the figures so a longer answer never shifts it mid-drag. */}
            <div className="planner-controls min-w-0">
              {partners ? (
                <div className="planner-sliders">
                  {partners.map((p) => (
                    <RetireSlider
                      key={p.key}
                      value={p.retireAge}
                      min={p.min}
                      max={p.max}
                      label={`${retires(p.key)} at ${p.retireAge}`}
                      ariaLabel={`${retires(p.key)} at`}
                      note={String(p.retireYear)}
                      onChange={(v) => setPartnerAge(p.key, v)}
                    />
                  ))}
                  {early && lastKey ? (
                    <p className="footnote prose-num planner-sliders-note">
                      From {early.year} to {retireYear} only {isYou(lastKey) ? "you work" : `${nameOf(lastKey)} works`}
                      {early.pay > 0 ? (
                        <>
                          , so you save about <Money value={early.pay} approx /> a year less: what {whose(early.key)} work brings in.
                        </>
                      ) : (
                        // Nothing of theirs found: say where to place their pay rather than "$0 less".
                        `. Haus can't tell which pay is ${whose(early.key)}; choose in the ?.`
                      )}{" "}
                      <InfoTip label={`What stops when ${isYou(early.key) ? "you retire" : `${nameOf(early.key)} retires`}`}>
                        <StopBreakdown
                          who={early.key}
                          whose={capital(whose(early.key))}
                          work={pay}
                          extras={saveNow?.extras ?? null}
                          sources={saveNow?.paySources ?? []}
                          marks={payOwners}
                          plans={saveNow?.plans ?? []}
                          names={{ A: capital(nameOf("A")), B: capital(nameOf("B")) }}
                          onMark={markPay}
                        />
                      </InfoTip>
                    </p>
                  ) : null}
                </div>
              ) : ageNow != null && holders.length > 1 ? (
                // One birthdate: that partner's slider moves the household, and the other partner's slot asks for theirs.
                <div className="planner-sliders">
                  {holders.map((person) =>
                    person.key === holder.key ? (
                      <RetireSlider
                        key={person.key}
                        value={retireAge}
                        min={minRetire}
                        max={maxRetire}
                        label={`${retires(person.key)} at ${retireAge}`}
                        ariaLabel={`${retires(person.key)} at`}
                        // The partner without a birthdate retires the same year until theirs is in.
                        note={`${retireYear}, ${nameOf(person.key === "A" ? "B" : "A")} too`}
                        onChange={bind("retireAge", setRetireAge)}
                      />
                    ) : (
                      birthdateBox(person)
                    ),
                  )}
                </div>
              ) : ageNow != null ? (
                <RetireSlider
                  value={retireAge}
                  min={minRetire}
                  max={maxRetire}
                  label={`Retire at ${retireAge}`}
                  note={`${retireYear}, when ${isYou(holder.key) ? "you're" : `${nameOf(holder.key)} is`} ${retireAge}`}
                  onChange={bind("retireAge", setRetireAge)}
                />
              ) : (
                <>
                  <RetireSlider
                    value={yearsFallback}
                    min={1}
                    max={Math.max(RETIRE_MAX - ASSUMED_AGE, yearsFallback)}
                    label={`Retire in ${yearsFallback} ${yearsFallback === 1 ? "year" : "years"}`}
                    note={`In ${retireYear}. Ages assume you are ${Math.floor(planAge)} today.`}
                    onChange={bind("yearsFallback", setYearsFallback)}
                  />
                  <div className="planner-sliders mt-3">{holders.map(birthdateBox)}</div>
                </>
              )}
            </div>
            {planPath ? (
              <PlannerChart
                target={planPath}
                yours={pacePath}
                weak={weakPath}
                strong={strongPath}
                needed={needed ?? 0}
                yourSaving={saving != null ? Math.max(0, saving) : null}
                number={number}
                paceAge={paceAge != null && paceAge < retireAge ? paceAge : null}
                paceNumber={paceNumber}
                endAge={mode === "forever" ? Math.max(FOREVER_CHART_END, retireAge + 10) : liveTo}
                incomeAge={otherIncome > 0 ? otherIncomeAge : null}
                medicare={healthcareAnnual > 0 && retireAge < MEDICARE_AGE ? MEDICARE_AGE : null}
                retireAge={retireAge}
                retireLabel={early && lastKey ? retires(lastKey) : "Retire"}
                firstStop={early && lastKey ? { age: early.age, name: nameOf(early.key), you: isYou(early.key), pay: early.pay } : null}
                expenses={expenses
                  .filter((e) => countable(e, currentYear))
                  .map((e) => ({ age: ageIn(e.year!), label: expenseLabel(e.kind), amount: e.amount! }))}
                withdrawalTax={taxPct / 100}
                kids={kids
                  .filter((kid): kid is PlanChildPref & { birthYear: number } => kid.birthYear != null)
                  .map((kid) => ({ name: kid.name || "Planned child", birthYear: kid.birthYear }))}
                childAnnual={childAnnual}
                collegeAnnual={collegeAnnual}
                byAge={ageNow != null}
                todayMoney={todayMoney}
                inflation={inflation / 100}
                kidCost={(year) => kidCostIn(year, input) - kidCostIn(currentYear, input)}
              />
            ) : (
              <div className="chart-placeholder">
                {annualSpend <= 0
                  ? "Your plan's chart appears here once Spend a year is filled in: your savings over time, the target to aim for, and when you can retire."
                  : "Your plan's chart appears here once the plan above can be worked out: your savings over time, the target to aim for, and when you can retire."}
              </div>
            )}
          </div>

          <div className="planner-edit min-w-0">
          <div className="planner-inputs">
            <div className="planner-spend min-w-0">
              <section className="form-section">
                <div className="kicker">Spend</div>
                {/* Said on screen, not behind a "?": every amount here is today's money, and the planner grows it. */}
                <p className="footnote -mt-1 mb-3">
                  Enter amounts in today&apos;s prices. The planner raises them {fmtRate(inflation)} a year for inflation.
                </p>
                <div className="field-grid field-grid-wide">
                  <NumberField
                    label="Invested"
                    prefix="$"
                    money
                    value={invested}
                    min={-1e12}
                    max={1e12}
                    onValue={(v) => setInvested(roundInvested(v ?? 0))}
                    info={
                      <>
                        Your cash and investments, less child accounts, rounded to the nearest $10,000. It follows your accounts until you type your own
                        figure. Net worth <Money value={netWorth} approx />.
                      </>
                    }
                    help={
                      investedOwn != null && investedOwn !== investedRounded ? (
                        <button type="button" className="cursor-pointer py-0.5 text-left underline" onClick={() => setInvested(null)}>
                          Use your live total, <Money value={investedRounded} approx />
                        </button>
                      ) : undefined
                    }
                  />
                  <NumberField
                    label="Spend a year"
                    prefix="$"
                    money
                    allowBlank
                    placeholder="0"
                    value={annualSpend}
                    min={0}
                    max={1e7}
                    onValue={(v) => bind("annualSpend", setAnnualSpend)(v ?? 0)}
                    info="What you expect to spend each year once retired, in today's prices, not counting kids. It starts at what you spend now, less loan payments; plan a home under Large expenses."
                    help={spendHelp(annualSpend, spendNow, inYear(annualSpend, retireYear), retireYear, (v) => bind("annualSpend", setAnnualSpend)(v))}
                  />
                  <div className="planner-health">
                  <NumberField
                    label="Health cover to 65"
                    info={
                      <>
                        Private health insurance for the years between retiring and Medicare at {MEDICARE_AGE}, in today&apos;s prices. Families often pay
                        $15,000 to $30,000 a year today.
                      </>
                    }
                    help={
                      retireAge >= MEDICARE_AGE ? (
                        "Not needed: Medicare starts first."
                      ) : healthcareAnnual > 0 ? (
                        <>
                          About <Money value={inYear(healthcareAnnual, retireYear)} approx /> a year by {retireYear}.
                        </>
                      ) : undefined
                    }
                    prefix="$"
                    money
                    allowBlank
                    placeholder="0"
                    value={healthcareAnnual}
                    min={0}
                    max={1e7}
                    onValue={(v) => bind("healthcareAnnual", setHealthcareAnnual)(v ?? 0)}
                  />
                  </div>
                  {/* The age box opens on the checkbox's own line, so ticking it never adds a row. */}
                  <div className="planner-down text-sm">
                    <Checkbox
                      id={downId}
                      className="planner-down-box h-6 w-6 sm:h-4 sm:w-4"
                      aria-label={mode === "down" ? "Spend it down" : undefined}
                      checked={mode === "down"}
                      onCheckedChange={(checked) => bind("spendMode", setMode)(checked === true ? "down" : "forever")}
                    />
                    {mode === "down" ? (
                      <div className="planner-down-by">
                        {/* Words for the age box beside them; clicking them must not untick spend-down. */}
                        <span className="planner-down-words whitespace-nowrap">Spend it down by</span>
                        <NumberField
                          className="planner-down-age"
                          ariaLabel="Spend it down by age"
                          prefix="age"
                          integer
                          value={liveTo}
                          min={Math.min(120, retireAge + 1)}
                          max={120}
                          onValue={(v) => bind("liveTo", setLiveTo)(v ?? liveTo)}
                        />
                      </div>
                    ) : (
                      <label htmlFor={downId} className="planner-down-text cursor-pointer">
                        Spend it down instead of making it last for good
                      </label>
                    )}
                  </div>
                  <ExpensesField
                    expenses={expenses}
                    currentYear={currentYear}
                    retireYear={retireYear}
                    endYear={mode === "down" ? currentYear + (liveTo - Math.floor(planAge)) : null}
                    liveTo={liveTo}
                    added={result.error == null && !result.impossible ? result.expenses * unit : null}
                    dollars={todayMoney ? "today's dollars" : `${retireYear} dollars`}
                    inYear={inYear}
                    short={shortExpenses}
                    onChange={updateExpenses}
                  />
                </div>
              </section>
            </div>
            <div className="planner-assume min-w-0">
              <section className="form-section">
                <div className="kicker">Assumptions</div>
                <div className="field-grid">
                  <NumberField
                    label="Growth"
                    suffix="%"
                    value={rate}
                    min={-50}
                    max={50}
                    onValue={(v) => bind("rate", setRate)(v ?? rate)}
                    info="Yearly return on your investments until you retire, before inflation. Stock-heavy portfolios have averaged roughly 7% to 10% over long periods."
                  />
                  <NumberField
                    label="Inflation"
                    suffix="%"
                    value={inflation}
                    min={-10}
                    max={30}
                    onValue={(v) => bind("inflation", setInflation)(v ?? inflation)}
                    info="How fast prices rise each year. Every amount you enter grows by this, and growth above it is what actually builds your wealth."
                  />
                  <NumberField
                    label="After retiring"
                    suffix="%"
                    allowBlank
                    placeholder={String(rate - 2)}
                    value={returnAfter}
                    min={-50}
                    max={50}
                    onValue={(v) => {
                      setReturnAfter(v);
                      persist({ returnAfter: v });
                    }}
                    info={
                      returnAfter == null
                        ? "Yearly return once you retire, usually lower because the money is invested more safely. Blank uses growth minus 2 points."
                        : "Yearly return once you retire, usually lower because the money is invested more safely. This box is your own figure."
                    }
                  />
                  <NumberField
                    label="Tax on withdrawals"
                    suffix="%"
                    value={taxPct}
                    min={0}
                    max={90}
                    onValue={(v) => bind("taxPct", setTaxPct)(v ?? taxPct)}
                    info="The share of what you take out that goes to income tax. The planner withdraws enough to cover it on top of your spending. Roth money is untaxed, so a mix of accounts lowers this."
                  />
                  <NumberField
                    label="Other income a year"
                    prefix="$"
                    money
                    allowBlank
                    placeholder="None"
                    value={otherIncome || null}
                    min={0}
                    max={1e9}
                    onValue={(v) => bind("otherIncome", setOtherIncome)(v ?? 0)}
                    info={
                      <>
                        What you&apos;ll receive each year from Social Security, a pension, or rent, in today&apos;s prices. See your Social Security estimate at{" "}
                        <a href="https://www.ssa.gov/myaccount/" target="_blank" rel="noreferrer" className="underline">
                          ssa.gov
                        </a>
                        .
                      </>
                    }
                  />
                  <NumberField
                    label="Income starts at"
                    suffix="age"
                    integer
                    value={otherIncomeAge}
                    min={18}
                    max={120}
                    onValue={(v) => bind("otherIncomeAge", setOtherIncomeAge)(v ?? otherIncomeAge)}
                    info="When other income, like Social Security or a pension, starts."
                    help={`From ${currentYear + Math.max(0, otherIncomeAge - Math.floor(planAge))}.`}
                  />
                  <NumberField
                    label="Wage growth"
                    suffix="%"
                    allowBlank
                    placeholder={String(inflation)}
                    value={wageGrowth}
                    min={-50}
                    max={50}
                    onValue={(v) => {
                      setWageGrowth(v);
                      persist({ wageGrowth: v });
                    }}
                    info={`How fast pay rises each year until you retire, counting inflation, so ${fmtRate(inflation)} just keeps pace with prices. What you save rises with it. Blank keeps pace with inflation.`}
                  />
                </div>
              </section>
            </div>

            <div className="planner-kids min-w-0">
              <KidsSection
                kids={kids}
                currentYear={currentYear}
                childAnnual={childAnnual}
                collegeAnnual={collegeAnnual}
                childBalances={childBalances}
                added={result.error == null && !result.impossible ? result.kids * unit : null}
                addedYears={kidAfterYears}
                dollars={todayMoney ? "today's dollars" : `${retireYear} dollars`}
                lastKidYear={lastKidYear}
                retireYear={retireYear}
                beforeRetiring={{ cut: kidSavingCut, freed: kidSavingFreed, from: kidCutYears[0] ?? null, to: kidCutYears[kidCutYears.length - 1] ?? null }}
                collegeLater={
                  firstCollege
                    ? { year: firstCollege.birthYear + 18, name: firstCollege.name || "your planned child", amount: inYear(collegeAnnual, firstCollege.birthYear + 18) }
                    : null
                }
                onChildAnnual={(v) => bind("childAnnual", setChildAnnual)(v)}
                onCollegeAnnual={(v) => bind("collegeAnnual", setCollegeAnnual)(v)}
                onKids={updateKids}
              />
            </div>
          </div>
          </div>
          </div>
        </CardContent>
      </Card>
    </>
  );
}

/** What the spend becomes by the retire year, and, when it differs, what the household spends now (one click to use it). */
function spendHelp(annualSpend: number, spendNow: number | null, later: number, year: number, use: (v: number) => void): ReactNode {
  const now =
    spendNow != null && spendNow > 0 && Math.abs(spendNow - annualSpend) > 0.5 ? (
      <>
        {" "}
        You spend{" "}
        <button type="button" className="cursor-pointer py-0.5 underline" onClick={() => use(spendNow)}>
          <Money value={spendNow} approx />
        </button>{" "}
        now.
      </>
    ) : null;
  if (annualSpend <= 0) return now ?? undefined;
  return (
    <>
      About <Money value={later} approx /> a year by {year}.{now}
    </>
  );
}

/** What a partner's work brings in a year, item by item: what stops when they retire, and the paychecks to place. */
function StopBreakdown({
  who,
  whose,
  work,
  extras,
  sources,
  marks,
  plans,
  names,
  onMark,
}: {
  who: "A" | "B";
  /** "Sam's", "Your". */
  whose: string;
  work: ReturnType<typeof partnerWork> | null;
  extras: WorkExtras | null;
  sources: SaveNow["paySources"];
  marks: Record<string, "A" | "B">;
  plans: WorkPlan[];
  names: { A: string; B: string };
  onMark: (label: string, who: "A" | "B") => void;
}) {
  const mine = extras?.[who];
  const rows = [
    { label: "Take-home pay", value: who === "A" ? (work?.payA ?? 0) : (work?.payB ?? 0) },
    { label: "RSU vests", value: mine?.vests ?? 0 },
    { label: "ESPP purchases", value: mine?.espp ?? 0 },
    { label: "Retirement plan contributions", value: mine?.contributions ?? 0 },
  ].filter((row) => row.value > 0.5);
  return (
    <span className="block">
      <span className="block">
        {whose} work income a year, in today&apos;s prices. It stops when they retire, so until the other partner retires the household saves that much
        less. Pay is placed by the account it lands in, or by the employer on their workplace plan; vests, ESPP, and contributions by their account.
      </span>
      {rows.length ? (
        <span className="mt-2 block space-y-0.5">
          {rows.map((row) => (
            <span key={row.label} className="flex justify-between gap-3">
              <span>{row.label}</span>
              <Money value={row.value} approx />
            </span>
          ))}
          <span className="flex justify-between gap-3 border-t border-border pt-0.5 font-medium">
            <span>Total</span>
            <Money value={who === "A" ? (work?.A ?? 0) : (work?.B ?? 0)} approx />
          </span>
        </span>
      ) : null}
      <PayOwners sources={sources} marks={marks} plans={plans} names={names} onMark={onMark} />
    </span>
  );
}

/** The household's regular paychecks, each with whose it is: set by its account, or chosen here for a joint account. */
function PayOwners({
  sources,
  marks,
  plans,
  names,
  onMark,
}: {
  sources: SaveNow["paySources"];
  marks: Record<string, "A" | "B">;
  /** Workplace plans, whose employer names place pay that lands in a joint account. */
  plans: WorkPlan[];
  names: { A: string; B: string };
  onMark: (label: string, who: "A" | "B") => void;
}) {
  if (sources.length === 0) return null;
  return (
    <span className="mt-3 block">
      <span className="kicker block">Whose paychecks</span>
      {sources.slice(0, 6).map((source, i) => (
        // The choice drops under the name when the popover is narrow (a phone), so the payer's name is never cut short.
        <span key={`${source.label}-${i}`} className="mt-2.5 flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5">
          <span className="min-w-[min(100%,11rem)] flex-1">
            <span className="block [overflow-wrap:anywhere]">{source.label}</span>
            <span className="block whitespace-nowrap text-xs text-muted-foreground">
              <Money value={source.amount * source.perYear} approx /> a year
            </span>
          </span>
          <Segmented
            label={`Whose pay is ${source.label}`}
            value={marks[source.label] ?? source.partner ?? employerOwner(source.label, plans) ?? ("" as "A" | "B")}
            onChange={(who) => onMark(source.label, who)}
            options={[
              { value: "A", label: names.A },
              { value: "B", label: names.B },
            ]}
          />
        </span>
      ))}
    </span>
  );
}

/**
 * A partner's birthdate, asked for where their retire slider goes. It saves to the household, as Settings does, and the
 * page comes back with the slider in its place.
 */
function BirthdateBox({
  who,
  label,
  help,
  today,
  beforeSave,
}: {
  who: "A" | "B";
  label: string;
  help: string;
  today: string;
  /** Sends planner changes still waiting to save, so the retire year the server keeps is the one on screen. */
  beforeSave: () => Promise<void>;
}) {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [refreshing, startRefresh] = useTransition();
  async function save(day: string) {
    setSaving(true);
    try {
      await beforeSave();
      const res = await fetch("/api/household", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(who === "A" ? { birthdateA: day } : { birthdateB: day }),
      });
      if (!res.ok) throw new Error(String(res.status));
      startRefresh(() => router.refresh());
    } catch {
      toast.error("Haus couldn't save the birthdate. Try again.");
    } finally {
      setSaving(false);
    }
  }
  return (
    <DateField
      label={label}
      value={null}
      min="1900-01-01"
      max={today}
      check={(day) => (day > today ? "Enter a date in the past." : day < "1900-01-01" ? "Enter a year from 1900 on." : null)}
      help={saving || refreshing ? "Saving…" : help}
      onValue={(day) => void save(day)}
    />
  );
}

function RetireSlider({
  value,
  min,
  max,
  label,
  ariaLabel = "Retire at",
  note,
  onChange,
}: {
  value: number;
  min: number;
  max: number;
  label: string;
  ariaLabel?: string;
  note: ReactNode;
  onChange: (v: number) => void;
}) {
  const fill = max > min ? ((value - min) / (max - min)) * 100 : 100;
  // Moving the slider rewrites the answer above it, which can take more or fewer lines and push the slider up or down
  // mid-drag. Note where the slider was on screen before each change, then scroll by however far it moved, so it stays
  // under the pointer.
  const input = useRef<HTMLInputElement>(null);
  const topBefore = useRef<number | null>(null);
  useLayoutEffect(() => {
    const el = input.current;
    const before = topBefore.current;
    topBefore.current = null;
    if (!el || before == null) return;
    const moved = el.getBoundingClientRect().top - before;
    if (Math.abs(moved) > 0.5) scrollParent(el).scrollBy(0, moved);
  }, [value]);
  return (
    <div className="min-w-0 w-full">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4">
        <span className="text-lg font-medium">{label}</span>
        <span className="footnote">{note}</span>
      </div>
      <input
        type="range"
        className="range mt-2"
        aria-label={ariaLabel}
        min={min}
        max={max}
        step={1}
        value={value}
        disabled={max <= min}
        ref={input}
        style={{ "--fill": `${fill}%` } as CSSProperties}
        onChange={(e) => {
          topBefore.current = e.currentTarget.getBoundingClientRect().top;
          onChange(Number(e.target.value));
        }}
      />
      <div className="footnote flex justify-between">
        <span>{min}</span>
        <span>{max}</span>
      </div>
    </div>
  );
}

/** The nearest box that scrolls this element: the page itself unless a panel scrolls on its own. */
function scrollParent(el: HTMLElement): Element {
  for (let node = el.parentElement; node; node = node.parentElement) {
    const overflow = getComputedStyle(node).overflowY;
    if ((overflow === "auto" || overflow === "scroll") && node.scrollHeight > node.clientHeight) return node;
  }
  return document.scrollingElement ?? document.documentElement;
}

const CADENCE: Record<string, string> = {
  weekly: "every week",
  biweekly: "every 2 weeks",
  "semi-monthly": "twice a month",
  monthly: "every month",
  quarterly: "every quarter",
  annual: "every year",
};

/** "?" beside You save now: every number the estimate is built from. */
function SaveBreakdown({ saveNow }: { saveNow: SaveNow }) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button type="button" variant="ghost" size="icon" className="h-7 w-7" aria-label="How this is worked out">
          <CircleHelp />
        </Button>
      </PopoverTrigger>
      <PopoverContent>
        <div className="kicker mb-3">How you save now is worked out</div>
        <dl className="prose-num space-y-3">
          <div>
            <div className="flex justify-between gap-3 font-medium">
              <dt>Regular take-home pay</dt>
              <dd>
                <Money value={saveNow.pay} />
              </dd>
            </div>
            <ul className="mt-1 space-y-0.5 text-muted-foreground">
              {saveNow.paySources.map((source, i) => (
                <li key={i} className="flex items-start justify-between gap-3">
                  <span className="min-w-0">
                    <span className="block truncate text-foreground">{source.label}</span>
                    <span className="block">
                      <Money value={source.amount} /> {CADENCE[source.cadence] ?? source.cadence} × {source.perYear}
                    </span>
                  </span>
                  <Money value={source.amount * source.perYear} />
                </li>
              ))}
            </ul>
            <p className="footnote mt-1">Paychecks more than 20% off the usual amount, like bonuses, are left out.</p>
          </div>
          {saveNow.vests ? (
            <div>
              <div className="flex justify-between gap-3 font-medium">
                <dt>+ RSU vests</dt>
                <dd>
                  <Money value={saveNow.vests.annual} />
                </dd>
              </div>
              <ul className="mt-1 space-y-0.5 text-muted-foreground">
                {saveNow.vests.items.map((item) => (
                  <li key={item.id} className="flex items-start justify-between gap-3">
                    <span className="min-w-0 truncate">
                      {new Date(`${item.date}T00:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })} · {item.security}
                    </span>
                    <Money value={item.amount} />
                  </li>
                ))}
              </ul>
              <p className="footnote mt-1">
                {saveNow.vests.count} {saveNow.vests.count === 1 ? "vest" : "vests"} in the 3 months before this one add up to <Money value={saveNow.vests.total} />, times 4 for a
                year. Averaged this way so one vest does not swing the result. Amounts are the shares you kept, after tax withholding.
              </p>
            </div>
          ) : null}
          {saveNow.other.length ? (
            <div>
              <div className="flex justify-between gap-3 font-medium">
                <dt>+ Other income</dt>
                <dd>
                  <Money value={saveNow.other.reduce((sum, source) => sum + source.annual, 0)} />
                </dd>
              </div>
              <ul className="mt-1 space-y-0.5 text-muted-foreground">
                {saveNow.other.map((source, i) => (
                  <li key={`${source.label}-${i}`} className="flex items-start justify-between gap-3">
                    <span className="min-w-0 truncate">
                      {source.label}
                      {source.category !== source.label ? ` · ${source.category}` : ""}
                    </span>
                    <Money value={source.annual} />
                  </li>
                ))}
              </ul>
              <p className="footnote mt-1">
                Income that isn&apos;t pay, such as rent or interest, in the 3 months before this one, times 4. Only sources that came in at least two of those months
                count, so a one-off doesn&apos;t.
              </p>
            </div>
          ) : null}
          <div>
            <div className="flex justify-between gap-3 font-medium">
              <dt>− Spending</dt>
              <dd>
                <Money value={saveNow.spend} />
              </dd>
            </div>
            <p className="text-muted-foreground">
              <Money value={saveNow.spendPeriod} /> in the {saveNow.basis} × {saveNow.factor}
              {saveNow.loans > 0.5 ? (
                <>
                  , with <Money value={saveNow.loans} /> of loan payments
                </>
              ) : null}
              .
            </p>
          </div>
          <div>
            <div className="flex justify-between gap-3 font-medium">
              <dt>+ Retirement contributions</dt>
              <dd>
                <Money value={saveNow.contributions} />
              </dd>
            </div>
            <p className="text-muted-foreground">
              {saveNow.contributionsPeriod > 0.5 ? (
                <>
                  <Money value={saveNow.contributionsPeriod} /> in the 3 months before this one, times 4. Paycheck contributions come out before take-home pay, so they are
                  added back.
                </>
              ) : (
                "No contributions found in your linked retirement accounts in the 3 months before this one. If you contribute, enter your own yearly figure."
              )}
            </p>
          </div>
          {saveNow.espp ? (
            <div>
              <div className="flex justify-between gap-3 font-medium">
                <dt>+ Stock purchase plan (ESPP)</dt>
                <dd>
                  <Money value={saveNow.espp.annual} />
                </dd>
              </div>
              <p className="text-muted-foreground">
                {saveNow.espp.count} {saveNow.espp.count === 1 ? "purchase" : "purchases"} totalling <Money value={saveNow.espp.total} /> in the 3 months before this one, times
                4. Plan contributions come out of pay before take-home, so they are added back.
              </p>
            </div>
          ) : null}
          <div className="flex justify-between gap-3 border-t border-border pt-2 font-medium">
            <dt>= You save now</dt>
            <dd>
              <Money value={saveNow.amount} />
            </dd>
          </div>
        </dl>
        <p className="footnote mt-3">If this looks off, enter your own in Saving a year, next to these bars.</p>
      </PopoverContent>
    </Popover>
  );
}

/**
 * The answer, the way an advisor would give it: a verdict first, then the figures behind it. The verdict and the
 * figures are separate grid items, so the layout can place them.
 */
function PlannerAnswer({
  result,
  number,
  needed,
  saveNow,
  saving,
  paceAge,
  affordable,
  mode,
  invested,
  annualSpend,
  retireAge,
  retireText,
  retireFor,
  latestRetire,
  liveTo,
  rate,
  inflation,
  wageGrowth,
  kidsChange,
  todayMoney,
  retireYear,
  toRetireYear,
  savingField,
}: {
  result: ReturnType<typeof retirementNumber>;
  number: number | null;
  needed: number | null;
  saveNow: SaveNow | null;
  saving: number | null;
  paceAge: number | null;
  affordable: number | null;
  mode: "forever" | "down";
  invested: number;
  annualSpend: number;
  retireAge: number;
  retireText: string;
  retireFor: (age: number) => string;
  latestRetire: number;
  liveTo: number;
  rate: number;
  inflation: number;
  /** Yearly pay growth in percent; null when pay keeps pace with inflation. */
  wageGrowth: number | null;
  todayMoney: boolean;
  retireYear: number;
  /** Prices at retirement against today's: turns the number into the dollars of the retire year. */
  toRetireYear: number;
  /** Kid costs before retiring differ from today's, so some years save more or less than Needed a year. */
  kidsChange: boolean;
  /** The Saving a year box, placed on the bars it changes. */
  savingField: ReactNode;
}) {
  if (result.error != null || result.impossible || number == null || needed == null) {
    return (
      <>
        <div className="planner-verdict">
          {result.error != null ? (
            <Callout tone="bad">
              Retire age ({retireAge}) has to come before the age you spend it down by ({liveTo}). Raise Spend it down by, below.
            </Callout>
          ) : result.impossible ? (
            <Callout tone="bad">{IMPOSSIBLE_MESSAGE}. Raise After retiring under Assumptions above inflation, or choose Spend it down.</Callout>
          ) : annualSpend <= 0 ? (
            <Callout tone="info">Waiting on Spend a year. Enter what you expect to spend each year once retired, and your plan appears here.</Callout>
          ) : (
            <Callout tone="good">Your other income covers your spending, so you need nothing saved for retirement.</Callout>
          )}
        </div>
        <div className="planner-figures min-w-0">{savingField}</div>
      </>
    );
  }

  const share = Math.max(0, invested / number);
  const parts = [
    { label: "Living", value: result.living, color: LIVING },
    { label: "Kids and college", value: result.kids, color: KIDS },
    { label: `Health cover to ${MEDICARE_AGE}`, value: result.health, color: HEALTH },
    { label: "Large expenses", value: result.expenses, color: EXPENSES },
  ].filter((part) => part.value > 0.005);
  const onTrack = saving != null && saving >= needed - 0.5;
  const saveScale = Math.max(1, needed, saving ?? 0);
  // The number and its parts follow the dollars choice; yearly saving is always shown in today's dollars.
  const unit = todayMoney ? 1 : toRetireYear;
  // The gap is taken between the figures as shown, so "ahead by" always matches the two amounts beside it.
  const gap = saving != null ? roundApprox(saving) - roundApprox(needed) : 0;

  const verdict =
    saving == null ? (
      <>
        To {retireText} spending <span className="num money">{formatWhole(annualSpend)}</span> a year, save about <Money value={needed} approx /> a year.
      </>
    ) : onTrack ? (
      <>
        You can {retireText} spending <span className="num money">{formatWhole(annualSpend)}</span> a year.
      </>
    ) : needed > 3 * Math.max(saving, 10_000) ? (
      <>At what you save now, you can&apos;t {retireText}; it would take about <Money value={needed} approx /> a year.</>
    ) : (
      <>
        You&apos;re about <Money value={-gap} approx /> a year short of being able to {retireText}.
      </>
    );
  const detail =
    saving == null ? (
      "Enter what you save a year below to see whether you're on track."
    ) : onTrack ? (
      <>
        What you save now is <Money value={gap} approx /> a year more than you need.
        {affordable != null && affordable > annualSpend + 500 ? (
          <>
            {" "}
            It would support spending about <Money value={affordable} approx /> a year
            {paceAge != null && paceAge < retireAge ? `, or you could ${retireFor(paceAge)}` : ""}.
          </>
        ) : paceAge != null && paceAge < retireAge ? (
          ` You could ${retireFor(paceAge)}.`
        ) : null}
      </>
    ) : (
      <>
        {paceAge == null
          ? `At what you save now you wouldn't get there before ${liveTo}.`
          : paceAge > latestRetire
            ? `At what you save now you could ${retireFor(paceAge)}, later than this planner goes.`
            : `At what you save now you could ${retireFor(paceAge)}.`}
        {affordable != null && affordable > 0 ? (
          <>
            {" "}
            Or keep your date and spend about <Money value={affordable} approx /> a year.
          </>
        ) : null}
      </>
    );

  return (
    <>
      <div className="planner-figures min-w-0">
      <div className="planner-figures-grid">
        <div className="planner-number min-w-0">
          <div className="flex items-center gap-1">
            <span className="kicker">{todayMoney ? "Retirement number" : `Retirement number, in ${retireYear} dollars`}</span>
            <InfoTip label="What this number means">
              {mode === "forever" ? "Lasts for good" : `Spends down by ${liveTo}`} if you {retireText}.{" "}
              {todayMoney ? (
                <>
                  About <Money value={number * toRetireYear} approx /> in {retireYear} dollars.
                </>
              ) : (
                <>
                  <Money value={number} approx /> in today&apos;s dollars.
                </>
              )}
            </InfoTip>
          </div>
          <div className="display-number hero-figure mt-1">
            <Money value={number * unit} approx />
          </div>
          <div
            className="meter mt-2"
            data-done={share >= 1 ? "" : undefined}
            role="progressbar"
            aria-valuenow={Math.min(100, Math.round(share * 100))}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="Of the way there"
          >
            <span style={{ width: barWidth(share) }} />
          </div>
          <div className="prose-num mt-1.5 flex flex-wrap justify-between gap-x-3 text-sm">
            <span className="text-muted-foreground">
              <Money value={invested} approx /> invested today
            </span>
            <span className={share >= 1 ? "font-medium text-positive" : "font-medium text-accent"}>
              {share >= 1 ? "Covered" : `${formatPct(share * 100, 0, false)} of the way`}
            </span>
          </div>
          {parts.length > 1 ? (
            <div className="planner-number-parts">
              <div className="stack-bar" aria-hidden>
                {parts.map((part) => (
                  <span key={part.label} style={{ width: barWidth(part.value / number), "--swatch": part.color } as CSSProperties} />
                ))}
              </div>
              <ul className="mt-1.5">
                {parts.map((part) => (
                  <li key={part.label} className="legend-row text-sm" style={{ "--swatch": part.color } as CSSProperties}>
                    <span className="text-muted-foreground">{part.label}</span>
                    <Money value={part.value * unit} approx />
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>

        <div className="planner-saving min-w-0">
          <div className="flex items-center gap-1">
            <span className="kicker">{todayMoney ? "Yearly saving" : "Yearly saving, in today's dollars"}</span>
            <InfoTip label="How the saving is worked out">
              Both figures are in today&apos;s dollars at {fmtRate(rate)} growth and {fmtRate(inflation)} inflation, so the dollar amount you actually save rises
              {wageGrowth == null ? " with prices each year." : ` ${fmtRate(wageGrowth)} a year, with your pay; these are this year's amounts.`}
              {kidsChange ? " In years a child is born or starts college, you'll save less than this; when one leaves home, more." : ""}{" "}
              {needed >= 1 ? (
                <>
                  Needed is about <Money value={needed / 12} approx /> a month.
                </>
              ) : null}
            </InfoTip>
          </div>
          <div className="save-compare mt-3">
            <div className="save-compare-row">
              <span className="text-muted-foreground">Needed</span>
              <span className="save-compare-track" aria-hidden>
                <span style={{ width: barWidth(needed / saveScale), background: TARGET_LINE }} />
              </span>
              <span className="save-compare-value">
                <Money value={needed} approx />
              </span>
            </div>
            <div className="save-compare-row">
              <span className="flex items-center gap-1 text-muted-foreground">
                You save now
                {saveNow != null ? <SaveBreakdown saveNow={saveNow} /> : null}
              </span>
              <span className="save-compare-track" aria-hidden>
                {saving != null ? (
                  <span style={{ width: barWidth(Math.max(0, saving) / saveScale), background: onTrack ? "var(--positive)" : "var(--accent)" }} />
                ) : null}
              </span>
              <span className={`save-compare-value ${saving == null ? "text-muted-foreground" : onTrack ? "text-positive" : "text-accent"}`}>
                {saving != null ? <Money value={saving} approx /> : "—"}
              </span>
            </div>
          </div>
          <div className="planner-saving-field">{savingField}</div>
          {/* The plan's verdict, here beside the bars it sums up rather than as a banner across the card. */}
          <div className="mt-2 flex items-start gap-1">
            <p className={`prose-num text-sm font-medium ${saving == null ? "text-muted-foreground" : onTrack ? "text-positive" : "text-accent"}`}>
              {verdict}
            </p>
            <InfoTip label="More about this plan">{detail}</InfoTip>
          </div>
        </div>
      </div>
      </div>
    </>
  );
}

/** The household's own yearly saving: blank uses the estimate from pay and spending, which the help offers back. */
function SaveOverrideField({
  value,
  saveNow,
  onValue,
}: {
  value: number | null;
  saveNow: SaveNow | null;
  onValue: (v: number | null) => void;
}) {
  return (
    <NumberField
      label="Saving a year (optional)"
      info="Your own figure for what the household saves in a year. Blank uses the estimate from your pay and spending (the ? beside You save now shows how it's worked out)."
      prefix="$"
      money
      allowBlank
      placeholder={saveNow != null ? "Optional" : "e.g. 25,000"}
      value={value}
      min={0}
      max={1e9}
      onValue={onValue}
      help={
        value != null && saveNow != null ? (
          <button type="button" className="cursor-pointer py-0.5 text-left underline" onClick={() => onValue(null)}>
            Use the estimate, <Money value={saveNow.amount} approx />
          </button>
        ) : value == null && saveNow == null ? (
          "No regular paychecks found. Enter yours."
        ) : undefined
      }
    />
  );
}

type ChartRow = {
  x: number;
  age: number;
  year: number;
  target: number;
  yours: number | null;
  /** The gap between your path and the target path: filled green where you're ahead, red where you're behind. */
  ahead: [number, number] | null;
  behind: [number, number] | null;
  range: [number, number] | null;
  /** Money in (+) or out (−) that year on your path. */
  flow: number;
  kidCost: number;
  /** Large expenses inside that year's money out: what they are and their total (with tax, once retired). */
  spent: { labels: string[]; amount: number; taxed: boolean } | null;
};

function PlannerChart({
  target,
  yours,
  weak,
  strong,
  needed,
  yourSaving,
  number,
  paceAge,
  paceNumber,
  endAge,
  retireAge,
  retireLabel,
  firstStop,
  expenses,
  withdrawalTax,
  incomeAge,
  medicare,
  kids,
  kidCost,
  childAnnual,
  collegeAnnual,
  byAge,
  todayMoney,
  inflation,
}: {
  target: PathPoint[];
  yours: PathPoint[] | null;
  weak: PathPoint[] | null;
  strong: PathPoint[] | null;
  needed: number;
  yourSaving: number | null;
  number: number | null;
  paceAge: number | null;
  /** The retirement number for retiring at the pace age, which is higher than the chosen age's. */
  paceNumber: number | null;
  /** Last age drawn: 80 when the money lasts forever, the live-to age when spending it down. */
  endAge: number;
  /** When the household is fully retired, and what its marker says. */
  retireAge: number;
  retireLabel: string;
  /** A partner who stops working before that, when the two retire apart. */
  firstStop: { age: number; name: string; you: boolean; pay: number } | null;
  /** Large expenses the plan counts, each at the age it's paid. */
  expenses: { age: number; label: string; amount: number }[];
  /** Tax on withdrawals, as a decimal: an expense after retiring takes that much more from savings. */
  withdrawalTax: number;
  /** Age other income (Social Security, a pension) starts, when there is any. */
  incomeAge: number | null;
  /** Health cover stops at Medicare, when it is being paid for. */
  medicare: number | null;
  kids: { name: string; birthYear: number }[];
  kidCost: (year: number) => number;
  childAnnual: number;
  collegeAnnual: number;
  byAge: boolean;
  todayMoney: boolean;
  inflation: number;
}) {
  const start = target[0];
  const narrow = useNarrow();
  const [plotEl, setPlotEl] = useState<HTMLDivElement | null>(null);
  const plotWidth = useWidth(plotEl);
  const scale = useCallback((age: number) => (todayMoney ? 1 : (1 + inflation) ** (age - start.age)), [todayMoney, inflation, start.age]);
  const shown = useMemo(() => target.filter((point) => point.age <= endAge), [target, endAge]);
  // The point a large expense leaves the balance at, as the plan counts it: before retiring at the end of its year (this
  // year's with the first), from retiring on at the start, so it shows in the next point. One from another year says which.
  const spentIn = useCallback(
    (age: number) => {
      const paid = expenses.filter((e) => (e.age < retireAge ? Math.max(start.age + 1, e.age) : e.age + 1) === age);
      if (!paid.length) return null;
      const yearOf = (e: { age: number }) => start.year + (e.age - start.age);
      const labels = paid.map((e) => (e.age === age ? e.label : `${e.label} (${yearOf(e)})`));
      const gross = withdrawalTax > 0 && withdrawalTax < 1 ? 1 / (1 - withdrawalTax) : 1;
      const amount = paid.reduce((sum, e) => sum + e.amount * (e.age < retireAge ? 1 : gross), 0);
      return { labels: [...new Set(labels)], amount, taxed: gross > 1 && paid.some((e) => e.age >= retireAge) };
    },
    [expenses, retireAge, start.age, start.year, withdrawalTax],
  );
  const rows: ChartRow[] = useMemo(
    () =>
      shown.map((point, i) => {
        const k = scale(point.age);
        const spent = spentIn(point.age);
        const t = Math.max(0, point.balance) * k;
        const y = yours ? Math.max(0, yours[i]?.balance ?? 0) * k : null;
        return {
          x: byAge ? point.age : point.year,
          age: point.age,
          year: point.year,
          target: t,
          yours: y,
          ahead: y == null ? null : [t, Math.max(t, y)],
          behind: y == null ? null : [Math.min(t, y), t],
          range: weak && strong ? [Math.max(0, weak[i]?.balance ?? 0) * k, Math.max(0, strong[i]?.balance ?? 0) * k] : null,
          flow: ((yours ?? target)[i]?.flow ?? 0) * k,
          kidCost: kidCost(point.year) * k,
          spent: spent ? { labels: spent.labels, amount: spent.amount * k, taxed: spent.taxed } : null,
        };
      }),
    [shown, target, yours, weak, strong, byAge, scale, kidCost, spentIn],
  );
  const toX = (age: number) => (byAge ? age : start.year + (age - start.age));
  const yearToX = (year: number) => (byAge ? start.age + (year - start.year) : year);
  const when = (age: number) => (byAge ? `at ${age}` : `in ${start.year + (age - start.age)}`);
  /** Partners retiring apart move together, so the pace is how many years sooner (or later) both go. */
  const sooner = (years: number) => `${Math.abs(years)} ${Math.abs(years) === 1 ? "yr" : "yrs"} ${years >= 0 ? "sooner" : "later"}`;

  // Ticks on round numbers: every 5 or 10 years of age (or calendar year), plus where the chart starts.
  const first = rows[0].x;
  const last = rows[rows.length - 1].x;
  const step = last - first > 50 ? 10 : 5;
  const xTicks = [first, ...Array.from({ length: Math.floor(last / step) - Math.floor(first / step) }, (_, i) => (Math.floor(first / step) + i + 1) * step)].filter(
    (t, i, all) => t <= last && (i === 0 || t - all[0] >= step / 2),
  );
  // The axis follows your path and the target path; the market band may run off the top rather than squash them.
  const yMax = Math.max(...rows.map((r) => Math.max(r.target, r.yours ?? 0)), number != null && todayMoney ? number : 0) * 1.15;
  const yTicks = niceTicks(yMax);
  const inRange = (age: number | null) => age != null && toX(age) > first && toX(age) <= last;

  // Each child: years at home, then college, on the same years as the chart. Phones list them under the plot.
  const kidRows = kids
    .map((kid) => ({
      ...kid,
      home: { from: yearToX(kid.birthYear), to: yearToX(kid.birthYear + 18) },
      college: { from: yearToX(kid.birthYear + 18), to: yearToX(kid.birthYear + 22) },
    }))
    .filter((kid) => kid.college.to > first && kid.home.from < last);

  const paceRow = paceAge != null ? rows.find((r) => r.age === paceAge) : null;
  const lastRow = rows[rows.length - 1];
  // Name the band's edges only where they can be read: off the axis, apart from each other and from the number line.
  const yTop = yTicks[yTicks.length - 1];
  const clear = (a: number, b: number) => Math.abs(a - b) > yTop * 0.07;
  const bandLabels = {
    weak: !narrow && lastRow.range != null && lastRow.range[0] > yTop * 0.06 && (number == null || !todayMoney || clear(lastRow.range[0], number)),
    strong:
      !narrow &&
      lastRow.range != null &&
      lastRow.range[1] < yTop * 0.95 &&
      clear(lastRow.range[1], lastRow.range[0]) &&
      (number == null || !todayMoney || clear(lastRow.range[1], number)),
  };
  const ahead = yours != null && rows.some((r) => r.yours != null && r.yours > r.target + 1);
  const behind = yours != null && rows.some((r) => r.yours != null && r.yours < r.target - 1);
  const grows = yours != null && (rows[rows.length - 1].yours ?? 0) > (rows.find((r) => r.age === retireAge)?.yours ?? 0) * 1.05;
  // One marker for each year with large expenses, named by what they are; one in the retire year joins the retire marker.
  const spendYears = new Map<number, { kinds: string[]; amount: number }>();
  for (const e of expenses) {
    if (!inRange(e.age)) continue;
    const year = spendYears.get(e.age) ?? { kinds: [], amount: 0 };
    if (!year.kinds.includes(e.label)) year.kinds.push(e.label);
    year.amount += e.amount;
    spendYears.set(e.age, year);
  }
  /** "Home", "Home + vehicle", "3 expenses". */
  const spendLabel = (kinds: string[]) =>
    kinds.length > 2 ? `${kinds.length} expenses` : kinds.map((kind, i) => (i ? kind.toLowerCase() : kind)).join(" + ");
  const atRetire = spendYears.get(retireAge);
  // Rank says whose label wins a crowded spot: retiring, then Medicare and income, then the biggest expenses.
  const markers = [
    ...(firstStop && inRange(firstStop.age)
      ? [{ age: firstStop.age, label: firstStop.you ? "You retire" : `${firstStop.name} retires`, color: "#cbb892", rank: 0 }]
      : []),
    { age: retireAge, label: atRetire ? `${retireLabel} + ${spendLabel(atRetire.kinds).toLowerCase()}` : retireLabel, color: "#cbb892", rank: 0 },
    ...[...spendYears]
      .filter(([age]) => age !== retireAge)
      .map(([age, year]) => ({ age, label: spendLabel(year.kinds), color: EXPENSES, rank: 2 - year.amount / 1e12 })),
    ...(inRange(incomeAge) ? [{ age: incomeAge!, label: "Income starts", color: "#8fa0b8", rank: 1 }] : []),
    ...(inRange(medicare) && medicare !== retireAge ? [{ age: medicare!, label: "Medicare", color: HEALTH, rank: 1 }] : []),
  ];
  // Each label takes the lowest row where it doesn't touch one already placed, two rows on a wide chart and three on a
  // phone. A label with no room left keeps its dashed line; the tooltip still names that year's expenses.
  const labelRows = narrow ? 3 : 2;
  const plotLeft = 64;
  const plotSpan = Math.max(1, (plotWidth || 800) - plotLeft - (narrow ? 12 : CHART_LABEL_MARGIN));
  const placed: { left: number; right: number; row: number }[] = [];
  const events = [...markers]
    .sort((a, b) => a.rank - b.rank || a.age - b.age)
    .map((marker) => {
      const center = plotLeft + ((toX(marker.age) - first) / Math.max(1, last - first)) * plotSpan;
      const half = textWidth(marker.label, 11) / 2 + 4;
      let row: number | null = null;
      for (let r = 0; r < labelRows && row == null; r++) {
        if (!placed.some((p) => p.row === r && p.left < center + half && center - half < p.right)) row = r;
      }
      if (row != null) placed.push({ left: center - half, right: center + half, row });
      return { ...marker, row };
    });
  const rowsUsed = Math.max(1, ...events.map((event) => (event.row ?? 0) + 1));

  return (
    <div className="planner-chart-body min-w-0">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <div className="prose-num flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
          <span className="kicker flex items-center gap-1 text-foreground">
            Your balance over time
            <InfoTip label="How to read this chart">
              {firstStop ? (
                <>
                  Once {firstStop.you ? "you retire" : `${firstStop.name} retires`}, saving drops by {firstStop.you ? "your" : `${firstStop.name}'s`} take-home
                  pay{firstStop.pay > 0 ? (
                    <>
                      , about <Money value={firstStop.pay} approx /> a year
                    </>
                  ) : (
                    " (enter it under Assumptions)"
                  )}
                  . Saving stops when you&apos;re both retired;
                </>
              ) : (
                "Saving stops when you retire;"
              )}{" "}
              after that, the balance pays your spending and keeps its investment returns.
              {grows ? " Your path keeps growing after retiring because its returns are more than you spend." : ""} Shown in{" "}
              {todayMoney ? "today's dollars" : "the dollars of each year"}.
            </InfoTip>
          </span>
          {yours && yourSaving != null ? (
            <span className="flex items-center gap-2">
              <span className="inline-block h-1 w-5 rounded" style={{ background: YOUR_LINE }} />
              <span>
                <span className="font-medium text-foreground">Your path</span>, saving <Money value={yourSaving} approx />
                /yr
              </span>
            </span>
          ) : null}
          <span className="flex items-center gap-2">
            <span className="inline-block h-0 w-5 border-t-2 border-dashed" style={{ borderColor: TARGET_LINE }} />
            <span>
              <span className="font-medium text-foreground">Target path</span>, saving <Money value={needed} approx />
              /yr
            </span>
          </span>
          {ahead ? (
            <span className="flex items-center gap-2">
              <span className="inline-block h-3 w-5 rounded-sm" style={{ background: "color-mix(in srgb, var(--positive) 35%, transparent)" }} />
              <span>Ahead of target</span>
            </span>
          ) : null}
          {behind ? (
            <span className="flex items-center gap-2">
              <span className="inline-block h-3 w-5 rounded-sm" style={{ background: "color-mix(in srgb, var(--negative) 35%, transparent)" }} />
              <span>Behind target</span>
            </span>
          ) : null}

        </div>
      </div>

      <div ref={setPlotEl} className="planner-plot relative w-full">
        <div className="absolute inset-0">
        <ResponsiveContainer>
          <ComposedChart data={rows} margin={{ top: rowsUsed > 2 ? 40 : 28, right: narrow ? 12 : CHART_LABEL_MARGIN, left: 0, bottom: 0 }}>
            <CartesianGrid stroke={GRID} vertical={false} />
            <XAxis dataKey="x" type="number" domain={["dataMin", "dataMax"]} ticks={xTicks} tick={AXIS} axisLine={false} tickLine={false} />
            <YAxis allowDataOverflow domain={[0, yTicks[yTicks.length - 1]]} ticks={yTicks} tick={{ ...AXIS, className: "money" }} axisLine={false} tickLine={false} width={64} tickFormatter={(v) => compact(v)} />
            <Tooltip
              content={<ChartTip byAge={byAge} yourSaving={yourSaving} retireAge={retireAge} firstStop={firstStop} />}
              // No wider than the plot (the chart less its axis), so on a phone it wraps and stays on screen.
              wrapperStyle={{ maxWidth: "calc(100% - 64px)" }}
            />
            {number != null && todayMoney ? (
              <ReferenceLine
                y={number}
                stroke="#8fa0b8"
                strokeDasharray="2 4"
                label={{ value: `Number ${compact(number)}`, position: narrow ? "insideTopLeft" : "right", fill: "#8fa0b8", fontSize: 11, className: "money" }}
              />
            ) : null}
            {events.map((event) => (
              <ReferenceLine
                key={`${event.age}-${event.label}`}
                x={toX(event.age)}
                stroke={event.color}
                strokeDasharray="4 4"
                label={event.row == null ? undefined : { value: event.label, position: "top", offset: 6 + event.row * 12, fill: event.color, fontSize: 11 }}
              />
            ))}
            <Area type="linear" dataKey="range" stroke="none" fill={YOUR_LINE} fillOpacity={0.07} isAnimationActive={false} activeDot={false} />
            {yours ? (
              <>
                <Area type="linear" dataKey="ahead" stroke="none" fill="var(--positive)" fillOpacity={0.28} isAnimationActive={false} activeDot={false} />
                <Area type="linear" dataKey="behind" stroke="none" fill="var(--negative)" fillOpacity={0.28} isAnimationActive={false} activeDot={false} />
                <Line type="linear" dataKey="yours" stroke={YOUR_LINE} strokeWidth={2.5} dot={false} isAnimationActive={false} />
              </>
            ) : null}
            <Line type="linear" dataKey="target" stroke={TARGET_LINE} strokeWidth={yours ? 1.75 : 2.5} strokeDasharray="6 4" dot={false} isAnimationActive={false} />
            {bandLabels.weak ? (
              <ReferenceDot x={lastRow.x} y={lastRow.range![0]} r={0} label={{ value: "Weak mkts", position: "right", fill: "#8fa0b8", fontSize: 11 }} />
            ) : null}
            {bandLabels.strong ? (
              <ReferenceDot x={lastRow.x} y={lastRow.range![1]} r={0} label={{ value: "Strong mkts", position: "right", fill: "#8fa0b8", fontSize: 11 }} />
            ) : null}
            {paceRow && paceRow.yours != null && paceAge !== retireAge ? (
              <ReferenceDot
                x={paceRow.x}
                y={paceRow.yours}
                r={4}
                fill={YOUR_LINE}
                stroke="none"
                label={{
                  value: firstStop
                    ? `${narrow ? "Both" : "Could both"} retire ${sooner(retireAge - paceAge!)}`
                    : narrow
                      ? `Retire ${when(paceAge!)}`
                      : `Could retire ${when(paceAge!)}${paceNumber != null ? ` (needs ${compact(paceNumber * scale(paceAge!))})` : ""}`,
                  position: narrow ? "top" : "left",
                  offset: 8,
                  fill: YOUR_LINE,
                  fontSize: 11,
                  className: "money",
                }}
              />
            ) : null}
          </ComposedChart>
        </ResponsiveContainer>
        </div>
      </div>

      {kidRows.length > 0 ? (
        <ul className="kid-list" aria-label="Kid costs by year">
          {kidRows.map((kid, i) => (
            <li key={i} className="prose-num">
              <span className="text-foreground">{kid.name}</span>, born {kid.birthYear} · home to {kid.birthYear + 17} at <Money value={childAnnual} approx />
              /yr · college {kid.birthYear + 18}–{String(kid.birthYear + 21).slice(-2)} at <Money value={collegeAnnual} approx />
              /yr
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function ChartTip({
  active,
  payload,
  byAge,
  yourSaving,
  retireAge,
  firstStop,
}: {
  active?: boolean;
  payload?: { payload: ChartRow }[];
  byAge: boolean;
  yourSaving: number | null;
  retireAge: number;
  firstStop: { age: number; name: string; you: boolean } | null;
}) {
  if (!active || !payload?.length) return null;
  const row = payload[0].payload;
  const gap = row.yours != null ? row.yours - row.target : null;
  return (
    <div className="rounded-md border border-border bg-card-elevated px-3 py-2 text-xs">
      <div className="mb-1 text-muted-foreground">
        {row.year}
        {byAge ? `, age ${row.age}` : ""}
        {row.age > retireAge ? " · retired" : firstStop && row.age > firstStop.age ? (firstStop.you ? " · you're retired" : ` · ${firstStop.name} retired`) : ""}
      </div>
      {row.yours != null && yourSaving != null ? (
        <div className="num">
          Your path: <span className="money">{formatApprox(row.yours)}</span>
        </div>
      ) : null}
      <div className="num">
        Target path: <span className="money">{formatApprox(row.target)}</span>
      </div>
      {gap != null && Math.abs(gap) > 1 ? (
        <div className={`num ${gap > 0 ? "text-positive" : "text-negative"}`}>
          {gap > 0 ? "Ahead by " : "Behind by "}
          <span className="money">{formatApprox(Math.abs(gap))}</span>
        </div>
      ) : null}
      {(() => {
        // Before retiring a large expense comes out of that year's saving, so the two show apart; after, it is part of
        // what that year takes from savings.
        const before = row.spent != null && row.age <= retireAge;
        const flow = before ? row.flow + row.spent!.amount : row.flow;
        return (
          <>
            <div className="num text-muted-foreground">
              {flow >= 0 ? "Saved that year: " : "Spent from savings: "}
              <span className="money">{formatApprox(Math.abs(flow))}</span>
            </div>
            {row.spent ? (
              <div className="num text-muted-foreground">
                {before
                  ? `${row.spent.labels.join(", ")}: `
                  : `Including ${row.spent.labels.join(", ")}${row.spent.taxed ? " with tax" : ""}: `}
                <span className="money">{formatApprox(before ? -row.spent.amount : row.spent.amount)}</span>
              </div>
            ) : null}
          </>
        );
      })()}
      {row.age <= retireAge && Math.abs(row.kidCost) > 0.5 ? (
        <div className="num text-muted-foreground">
          Kid costs above today&apos;s: <span className="money">{formatApprox(row.kidCost)}</span>
        </div>
      ) : null}
      {row.range ? (
        <div className="num text-muted-foreground">
          Weak to strong markets: <span className="money">{formatApprox(row.range[0])}</span> to <span className="money">{formatApprox(row.range[1])}</span>
        </div>
      ) : null}
    </div>
  );
}

/** A key dollar figure inside a sentence, so it stands out from the words around it. */
function Figure({ value }: { value: number }) {
  return (
    <strong className="font-semibold text-primary">
      <Money value={value} approx />
    </strong>
  );
}

/** " (2031–2035)", or " (2031)" for one year; empty without a start. */
function span(from: number | null, to: number | null) {
  if (from == null) return "";
  return ` (${from}${to != null && to !== from ? `–${to}` : ""})`;
}

/**
 * A list of rows that scrolls after a few: whether more rows sit above or below (for its fades), the newest row brought
 * into view when one is added, and a box's error message scrolled clear of the fade.
 */
function useRowList(count: number) {
  const [listEl, setListEl] = useState<HTMLUListElement | null>(null);
  const fits = useScrollFits(listEl);
  const [moreBelow, setMoreBelow] = useState(false);
  const [moreAbove, setMoreAbove] = useState(false);
  const measure = useCallback(() => {
    if (!listEl) return;
    setMoreBelow(listEl.scrollHeight - listEl.scrollTop - listEl.clientHeight > 4);
    setMoreAbove(listEl.scrollTop > 4);
  }, [listEl]);
  const revealClipped = useCallback(() => {
    if (!listEl) return;
    const error = listEl.querySelector(".field-note[data-error]");
    if (!error) return;
    const er = error.getBoundingClientRect();
    const lr = listEl.getBoundingClientRect();
    // The fade covers the bottom of the list, so the message has to clear that as well as the edge.
    const limit = lr.bottom - 36;
    if (er.bottom > limit) listEl.scrollTop += er.bottom - limit;
    else if (er.top < lr.top) listEl.scrollTop -= lr.top - er.top;
  }, [listEl]);
  const seen = useRef(count);
  useLayoutEffect(() => {
    if (!listEl) return;
    if (count > seen.current) listEl.scrollTop = listEl.scrollHeight;
    seen.current = count;
    measure();
    revealClipped();
    const watcher = new ResizeObserver(() => {
      measure();
      revealClipped();
    });
    watcher.observe(listEl);
    for (const child of listEl.children) watcher.observe(child);
    const changes = new MutationObserver(() => {
      for (const child of listEl.children) watcher.observe(child);
      measure();
      revealClipped();
    });
    changes.observe(listEl, { childList: true, subtree: true });
    return () => {
      watcher.disconnect();
      changes.disconnect();
    };
  }, [listEl, measure, revealClipped, count]);
  return { setListEl, fits, moreAbove, moreBelow, measure };
}

/** Fades the edge of a scrolling list that has more rows past it. */
function ListFade({ edge }: { edge: "top" | "bottom" }) {
  return (
    <div
      aria-hidden
      className={`pointer-events-none absolute inset-x-0 h-8 ${edge === "top" ? "top-0" : "bottom-0"}`}
      style={{ background: `linear-gradient(to ${edge}, transparent, var(--card))` }}
    />
  );
}

/**
 * Large one-off costs, a row each: what it is, the year it's paid, and its cost in today's prices. It sits in Spend as
 * one more field, across the whole row.
 */
function ExpensesField({
  expenses,
  currentYear,
  retireYear,
  endYear,
  liveTo,
  added,
  dollars,
  inYear,
  short,
  onChange,
}: {
  expenses: PlanExpensePref[];
  currentYear: number;
  /** The year the household is fully retired: a cost before it comes out of saving, one from then on is in the number. */
  retireYear: number;
  /** When spending it down, the year the money runs out; a cost from then on isn't planned for. */
  endYear: number | null;
  liveTo: number;
  /** What the costs from retiring on add to the number, in `dollars`; null while the plan can't be worked out. */
  added: number | null;
  dollars: string;
  /** What an amount in today's prices becomes in a later year. */
  inYear: (amount: number, year: number) => number;
  /** Expenses before retiring that are more than the savings there will be by their year. */
  short: Set<string>;
  onChange: (next: PlanExpensePref[]) => void;
}) {
  // Rows sort by year as years are filled in, blank years last, so the list reads in the chart's order.
  const update = (id: string, patch: Partial<PlanExpensePref>) => {
    const next = expenses.map((row) => (row.id === id ? { ...row, ...patch } : row));
    onChange("year" in patch ? byYear(next) : next);
  };
  const fieldRef = useRef<HTMLDivElement>(null);
  // Where the keyboard goes once the list changes: a new row's year, or the row after one removed (else Add).
  const focusAfter = useRef<{ added: true } | { removed: number } | null>(null);
  useEffect(() => {
    const want = focusAfter.current;
    const field = fieldRef.current;
    focusAfter.current = null;
    if (!want || !field) return;
    const rows = field.querySelectorAll<HTMLElement>(".expense-row");
    if ("added" in want) {
      rows[rows.length - 1]?.querySelector<HTMLInputElement>(".expense-year input")?.focus();
      return;
    }
    const next = rows[want.removed] ?? rows[want.removed - 1];
    (next?.querySelector<HTMLElement>(".expense-remove") ?? field.querySelector<HTMLElement>(".expense-add"))?.focus();
  }, [expenses.length]);
  const { setListEl, fits, moreAbove, moreBelow, measure } = useRowList(expenses.length);
  const labelId = useId();
  const counted = expenses
    .filter((e) => countable(e, currentYear) && (endYear == null || e.year! < endYear))
    .map((e) => ({ ...e, year: e.year!, amount: e.amount! }))
    .sort((a, b) => a.year - b.year);
  const before = counted.filter((e) => e.year < retireYear);
  const after = counted.filter((e) => e.year >= retireYear);
  // A sensible first guess for a new row: the home, then a vehicle, then anything else.
  const nextKind: ExpenseKind = !expenses.some((e) => e.kind === "home") ? "home" : !expenses.some((e) => e.kind === "vehicle") ? "vehicle" : "other";
  /** Why a row isn't counted, or nothing when it is. */
  const why = (e: PlanExpensePref) => {
    if (e.year == null && e.amount == null) return "Add a year and a cost to count it.";
    if (e.year == null) return "Add a year to count it.";
    if (e.amount == null) return "Add a cost to count it.";
    if (e.year < currentYear) return `${e.year} has passed, so it isn't counted.`;
    if (endYear != null && e.year >= endYear) return `It falls after you spend it down at ${liveTo}, so it isn't counted.`;
    return null;
  };
  return (
    <div ref={fieldRef} className="field planner-expenses">
      <div className="flex min-h-6 items-center gap-1">
        <span id={labelId} className="kicker">
          Large expenses
        </span>
        <InfoTip label="About large expenses" side="top" align="start">
          One-off costs, like a home, a car, or a wedding, in today&apos;s prices. Before you retire, one comes out of savings the year
          it&apos;s paid, so you need to save more; from the year you retire on, it&apos;s part of your number.
          {counted.length > 0 && added != null ? (
            <ul className="kid-facts mt-2 space-y-1">
              {before.length > 0 ? (
                <li>
                  <span className="font-medium">Before retiring:</span> <Figure value={before.reduce((sum, e) => sum + e.amount, 0)} /> comes out
                  of savings{span(before[0].year, before[before.length - 1].year)}, today&apos;s dollars.
                </li>
              ) : null}
              {after.length > 0 ? (
                <li>
                  <span className="font-medium">After retiring:</span> <Figure value={added} /> of your number, {dollars}.
                </li>
              ) : null}
              {counted
                .filter((e) => e.year > currentYear)
                .map((e) => (
                  <li key={e.id}>
                    <span className="font-medium">
                      {expenseLabel(e.kind)}, {e.year}:
                    </span>{" "}
                    about <Figure value={inYear(e.amount, e.year)} /> by then.
                  </li>
                ))}
            </ul>
          ) : null}
        </InfoTip>
      </div>
      {expenses.length > 0 ? (
        <div className="expense-list-wrap">
          <ul
            ref={setListEl}
            onScroll={measure}
            data-scroll-fits={fits || undefined}
            className="expense-list soft-scroll pr-1"
            aria-labelledby={labelId}
          >
            {expenses.map((e, i) => {
              // "this home expense", "this other expense": reads right for every kind.
              const name = `this ${expenseLabel(e.kind).toLowerCase()} expense`;
              const uncounted = why(e);
              const note = uncounted ?? (short.has(e.id) ? `More than you'll have saved by ${e.year}.` : null);
              return (
                <li key={e.id} className="expense-row" data-uncounted={uncounted ? "" : undefined}>
                  <Select value={e.kind} onValueChange={(kind) => update(e.id, { kind: kind as ExpenseKind })}>
                    <SelectTrigger
                      // Dressed like the boxes beside it.
                      className="expense-kind gap-2 border-input bg-[color-mix(in_srgb,var(--background)_45%,var(--card))] px-2.5"
                      aria-label="Kind of expense"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {EXPENSE_KINDS.map((k) => (
                        <SelectItem key={k.value} value={k.value}>
                          {k.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <NumberField
                    className="expense-year"
                    ariaLabel={`Year of ${name}`}
                    integer
                    allowBlank
                    grouping={false}
                    prefix="In"
                    placeholder="year"
                    value={e.year}
                    min={currentYear}
                    max={currentYear + 100}
                    onValue={(v) => update(e.id, { year: v })}
                  />
                  <NumberField
                    className="expense-amount"
                    ariaLabel={`Cost of ${name}, in today's prices`}
                    prefix="$"
                    money
                    allowBlank
                    placeholder="cost"
                    value={e.amount}
                    min={0}
                    max={1e10}
                    onValue={(v) => update(e.id, { amount: v != null && v > 0 ? v : null })}
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="expense-remove"
                    aria-label={`Remove ${name}`}
                    onClick={() => {
                      focusAfter.current = { removed: i };
                      onChange(expenses.filter((row) => row.id !== e.id));
                    }}
                  >
                    <X />
                  </Button>
                  {note ? <p className="expense-note field-note">{note}</p> : null}
                </li>
              );
            })}
          </ul>
          {moreAbove ? <ListFade edge="top" /> : null}
          {moreBelow ? <ListFade edge="bottom" /> : null}
        </div>
      ) : null}
      {expenses.length < MAX_EXPENSES ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="expense-add mt-0.5 w-full border-dashed normal-case tracking-normal"
          onClick={() => {
            focusAfter.current = { added: true };
            onChange([...expenses, { id: `expense-${clientId()}`, kind: nextKind, year: null, amount: null }]);
          }}
        >
          <Plus />
          Add a large expense
        </Button>
      ) : (
        <span className="block text-sm text-muted-foreground">The planner holds up to {MAX_EXPENSES} large expenses.</span>
      )}
    </div>
  );
}

function KidsSection({
  kids,
  currentYear,
  childAnnual,
  collegeAnnual,
  childBalances,
  added,
  addedYears,
  dollars,
  lastKidYear,
  retireYear,
  beforeRetiring,
  collegeLater,
  onChildAnnual,
  onCollegeAnnual,
  onKids,
}: {
  kids: PlanChildPref[];
  currentYear: number;
  childAnnual: number;
  collegeAnnual: number;
  childBalances: number;
  added: number | null;
  /** Years after retiring that still have kid or college costs. */
  addedYears: { from: number; to: number } | null;
  /** Which dollars `added` is in, to match the retirement number. */
  dollars: string;
  lastKidYear: number | null;
  retireYear: number;
  /** Before retiring: kid costs above today's (cut from saving) and what leaving home frees up, in today's dollars. */
  beforeRetiring: { cut: number; freed: number; from: number | null; to: number | null };
  /** The first college year ahead, and what a year of college costs then. */
  collegeLater: { year: number; name: string; amount: number } | null;
  onChildAnnual: (v: number) => void;
  onCollegeAnnual: (v: number) => void;
  onKids: (next: PlanChildPref[]) => void;
}) {
  const update = (id: string, patch: Partial<PlanChildPref>) => onKids(kids.map((row) => (row.id === id ? { ...row, ...patch } : row)));
  const counted = kids.some((kid) => kid.birthYear != null);
  const { setListEl, fits, moreAbove, moreBelow, measure } = useRowList(kids.length);
  return (
    <section className="form-section">
      <div className="kicker flex items-center gap-1">
          Kids
          {counted && added != null ? (
            <InfoTip label="What the children change">
              <ul className="kid-facts space-y-1">
                {beforeRetiring.cut > 0.5 ? (
                  <li>
                    <span className="font-medium">Before retiring:</span> <Figure value={beforeRetiring.cut} /> less saved
                    {span(beforeRetiring.from, beforeRetiring.to)}, today&apos;s dollars.
                  </li>
                ) : beforeRetiring.freed > 0.5 ? (
                  <li>
                    <span className="font-medium">Before retiring:</span> kids leaving home free up <Figure value={beforeRetiring.freed} /> of saving.
                  </li>
                ) : null}
                <li>
                  <span className="font-medium">After retiring:</span>{" "}
                  {added > 0.005 ? (
                    <>
                      <Figure value={added} /> set aside for their costs{addedYears ? span(addedYears.from, addedYears.to) : ""}, {dollars}.
                    </>
                  ) : (
                    <>nothing; their costs end in {lastKidYear}, before {retireYear}.</>
                  )}
                </li>
                {collegeLater ? (
                  <li>
                    <span className="font-medium">College:</span> about <Figure value={collegeLater.amount} /> a year by {collegeLater.year}, for {collegeLater.name}.
                  </li>
                ) : null}
                {childBalances > 0 ? (
                  <li>
                    <span className="font-medium">Child accounts:</span> <Figure value={childBalances} /> saved so far.
                  </li>
                ) : null}
              </ul>
            </InfoTip>
          ) : null}
      </div>
      <p className="footnote -mt-1 mb-3">Costs per child, in today&apos;s prices. Child accounts count toward college.</p>
      <div className="kids-body">
      <div className="kids-costs">
        <NumberField
          label="Each year, to 17"
          prefix="$"
          money
          value={childAnnual}
          min={0}
          max={1e8}
          onValue={(v) => onChildAnnual(v ?? 0)}
          info={counted ? "For each child, in today's prices, through age 17." : "Counts once a child has a birth year. In today's prices, through age 17."}
        />
        <NumberField
          label="College, 18 to 21"
          prefix="$"
          money
          value={collegeAnnual}
          min={0}
          max={1e8}
          onValue={(v) => onCollegeAnnual(v ?? 0)}
          info="A year for each child, in today's prices, from 18 through 21."
        />
      </div>
      {/* One row per child, the same shape whether the child is in Settings or planned here. */}
      <div className="kids-people min-w-0">
      <div className="kids-list-wrap">
      <ul
        ref={setListEl}
        onScroll={measure}
        data-scroll-fits={fits || undefined}
        className="kids-list soft-scroll pr-1"
        aria-label="Children"
      >
          {kids.map((kid) => {
            const age = kid.birthYear == null ? null : currentYear - kid.birthYear;
            return (
              <li key={kid.id} className="kids-row">
                <div className="kids-name min-w-0">
                  {kid.planned ? (
                    <div className="kids-identity">
                      <div className="field-box" title={childNote(age)}>
                        <input
                          data-live=""
                          aria-label="Child's name"
                          placeholder="Planned child"
                          className="!font-sans"
                          value={kid.name}
                          maxLength={80}
                          onChange={(e) => update(kid.id, { name: e.target.value })}
                        />
                      </div>
                      {kid.birthYear == null ? (
                        <span className="kids-note kids-year-hint" title={childNote(age)}>
                          {childNote(age)}
                        </span>
                      ) : null}
                    </div>
                  ) : (
                    <div className="kids-identity">
                      <span className="kids-label" title="Named in Settings">
                        {kid.name}
                      </span>
                      <span className="kids-note kids-note-full">{childNote(age)}</span>
                      <span className="kids-note kids-note-short" title={childNote(age)}>
                        {childNoteShort(age)}
                      </span>
                    </div>
                  )}
                </div>
                <NumberField
                  className="kids-year"
                  ariaLabel={`Birth year for ${kid.name || "planned child"}`}
                  integer
                  allowBlank
                  grouping={false}
                  prefix="Born"
                  placeholder="year"
                  value={kid.birthYear}
                  min={1900}
                  max={currentYear + MAX_BIRTH_AHEAD}
                  onValue={(v) => update(kid.id, { birthYear: v })}
                />
                {kid.planned ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="kids-remove"
                    aria-label={`Remove ${kid.name || "planned child"}`}
                    onClick={() => onKids(kids.filter((row) => row.id !== kid.id))}
                  >
                    <X />
                  </Button>
                ) : (
                  <span className="kids-remove" />
                )}
              </li>
            );
          })}
      </ul>
      {moreAbove ? <ListFade edge="top" /> : null}
      {moreBelow ? <ListFade edge="bottom" /> : null}
      </div>
      {kids.length < MAX_CHILDREN ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="mt-2 w-full border-dashed normal-case tracking-normal"
          onClick={() => onKids([...kids, { id: `planned-${clientId()}`, name: "", birthYear: null, planned: true }])}
        >
          <Plus />
          Add a planned child
        </Button>
      ) : (
        <span className="mt-2 block text-sm text-muted-foreground">The planner holds up to {MAX_CHILDREN} children.</span>
      )}
      </div>
      </div>
    </section>
  );
}

function childNote(age: number | null) {
  if (age == null) return "Add a birth year to count this child.";
  if (age < 0) return `Born in ${-age} ${-age === 1 ? "year" : "years"}.`;
  if (age > 21) return "Past college. Costs nothing here.";
  return `Age ${age} this year.`;
}

/** Same facts, short enough to sit beside the name when the Kids section is narrow. */
function childNoteShort(age: number | null) {
  if (age == null) return "Needs a year.";
  if (age < 0) return `In ${-age} ${-age === 1 ? "year" : "years"}.`;
  if (age > 21) return "Past college.";
  return `Age ${age}.`;
}

