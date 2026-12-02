// Bills inferred from charges that land on a steady rhythm. Pure so it can be tested without a database.
//
// A merchant is recurring only when its charges keep a set cadence (weekly, monthly, quarterly…), each gap within a
// small window of it. Visiting the same coffee shop often is not a bill: those gaps wander. The run must still be going
// (its last charge not long overdue), and amounts must hold steady, except utilities, whose bills vary month to month.
// A name that shortens, lengthens, or gains a domain is still the same biller. A charge the household marked is
// searched for again under those names, and at a price that moved, on the cadence they chose.
import { addDays, addMonths } from "date-fns";
import { isInternalMove, recurringMerchantKey } from "./categories";

export type RecurringKind = "loan" | "bill" | "subscription";

/** What the household said about a merchant: list it under this kind and cadence, or keep it off the list. */
export type RecurringMark = { kind: RecurringKind; cadence?: Cadence } | { off: true };

export type Cadence = "weekly" | "biweekly" | "monthly" | "bimonthly" | "quarterly" | "semiannual" | "annual";

export type RecurringBill = {
  label: string;
  /** The latest charge. */
  amount: number;
  cadence: Cadence;
  /**
   * loan: mortgage, car, student and other loan payments.
   * bill: essential services, often varying with use (utilities, phone and internet, insurance).
   * subscription: optional services at a set price (streaming, software, memberships).
   */
  kind: RecurringKind;
  lastDate: string;
  /** When the next charge should land, from the last one and the cadence. */
  nextDate: string;
  /** Latest charge × charges per year. */
  annual: number;
  /** Latest charge × charges per year ÷ 12. */
  monthly: number;
  /** Set when the latest charge differs from the one before it. */
  priceChange: { from: number; to: number } | null;
  /** The household marked this merchant as recurring, so it is listed whatever its rhythm. */
  manual?: boolean;
};

type Rhythm = { cadence: Cadence; days: number; min: number; max: number; months: number; perYear: number };

/** Each cadence with the gaps, in days, that still count as on time. */
const RHYTHMS: Rhythm[] = [
  { cadence: "weekly", days: 7, min: 6, max: 8, months: 0, perYear: 52 },
  { cadence: "biweekly", days: 14, min: 12, max: 16, months: 0, perYear: 26 },
  { cadence: "monthly", days: 30.44, min: 26, max: 35, months: 1, perYear: 12 },
  { cadence: "bimonthly", days: 60.9, min: 55, max: 67, months: 2, perYear: 6 },
  { cadence: "quarterly", days: 91.3, min: 84, max: 99, months: 3, perYear: 4 },
  { cadence: "semiannual", days: 182.6, min: 170, max: 196, months: 6, perYear: 2 },
  { cadence: "annual", days: 365.25, min: 350, max: 382, months: 12, perYear: 1 },
];

/** Categories whose bills can be trusted from two charges, since one-off spending there is rare. */
const BILL_CATEGORIES = /^(RENT_AND_UTILITIES|LOAN_PAYMENTS|GENERAL_SERVICES|INSURANCE|BANK_FEES)/;
/** Bills that vary with use. Their amounts may move a lot between charges. */
const VARIABLE_CATEGORIES = /^RENT_AND_UTILITIES/;
const LOAN = /LOAN|MORTGAGE/;
/** Essential services: utilities, phone and internet, insurance, rent. */
const BILL = /RENT_AND_UTILITIES|INSURANCE|TELECOM|INTERNET|CABLE|WATER|GAS_AND_ELECTRIC|SEWAGE|RENT\b/;
const BILL_NAME = /\b(insurance|insur|energy|electric|power|utilit|water|sewer|waste|gas|internet|wireless|mobile|telecom|cable)\b/i;

/** Loans by category; bills by category, name, or an amount that moves with use; everything else is a subscription. */
export function recurringKind(category: string, detailed: string, label: string, amounts: number[]): RecurringKind {
  if (LOAN.test(category) || LOAN.test(detailed)) return "loan";
  if (BILL.test(category) || BILL.test(detailed) || BILL_NAME.test(label)) return "bill";
  const typical = median(amounts);
  const varies = amounts.some((a) => Math.abs(a - typical) / typical > 0.1);
  return varies ? "bill" : "subscription";
}

/** A change this small is rounding or tax noise, not a new price. */
const PRICE_CHANGE_MIN_PCT = 0.02;
const PRICE_CHANGE_MIN_DOLLARS = 0.5;
/** How far a steady bill may drift from its typical charge; utilities get more room. */
const STEADY_SPREAD = 0.25;
const VARIABLE_SPREAD = 0.6;
/** A bill the household marked may move further in price and still be the same charge. */
const MANUAL_SPREAD = 0.6;
/** Two charges are enough only for bill categories, and then they must match this closely (utilities excepted). */
const PAIR_SPREAD = 0.1;
/** A run is still going when its next charge is at most this many cadences late. */
const OVERDUE_CADENCES = 0.5;
const OVERDUE_GRACE_DAYS = 10;

type Charge = { amount: number; date: Date };

/** Shared words that make one merchant look like two: "Puget Sound Energy Inc" and "Puget Sound Energy". */
export function billKey(label: string) {
  return recurringMerchantKey(label)
    .replace(/\b(inc|llc|ltd|co|corp|corporation|company|pbc|plc)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Payment rails a bank pastes in front of the merchant, and a trailing domain or country. */
const LEAD_NOISE = new Set(["sq", "tst", "paypal", "pp", "ckcd", "checkcard", "pos", "ach", "web", "webid", "visa", "mc"]);
const TAIL_NOISE = new Set(["com", "net", "org", "www", "online", "http", "https", "io", "usa", "us"]);

const coreCache = new Map<string, string[]>();

/** The merchant's own words, without a processor, a domain, or a store number. */
function coreTokens(label: string): string[] {
  const cached = coreCache.get(label);
  if (cached) return cached;
  const tokens = billKey(label).split(" ").filter(Boolean);
  while (tokens.length > 1 && LEAD_NOISE.has(tokens[0])) tokens.shift();
  while (tokens.length > 1 && (TAIL_NOISE.has(tokens[tokens.length - 1]) || /^\d+$/.test(tokens[tokens.length - 1]))) tokens.pop();
  coreCache.set(label, tokens);
  return tokens;
}

function levenshtein(a: string, b: string) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(cur[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
    }
    prev = cur;
  }
  return prev[b.length];
}

/**
 * One biller posted under two names: "Wm" and "WM.COM", a name that gained or lost a word, or a letter or two of drift.
 * A short shared word ("Gas" and "Gas Station", "Metro" and "Metro Fare") stays two billers.
 */
export function sameBiller(a: string, b: string) {
  const ta = coreTokens(a);
  const tb = coreTokens(b);
  if (!ta.length || !tb.length) return false;
  if (ta.join("") === tb.join("")) return true;
  const [shortT, longT] = ta.length <= tb.length ? [ta, tb] : [tb, ta];
  const prefix = shortT.every((token, i) => longT[i] === token);
  const extra = longT.length - shortT.length;
  const shortLen = shortT.join("").length;
  if (prefix && extra > 0 && extra <= 2 && shortT[0].length >= 5 && shortLen >= 6) return true;
  const shortS = shortT.join("");
  const longS = longT.join("");
  if (shortS.length < 6 || longS.length / shortS.length > 1.35) return false;
  const dist = levenshtein(shortS, longS);
  return shortS.length >= 12 ? dist <= 2 : dist <= 1;
}

function couldMatch(a: string, b: string) {
  const ta = coreTokens(a);
  const tb = coreTokens(b);
  if (!ta.length || !tb.length) return false;
  if (ta.join("") === tb.join("")) return true;
  const fa = ta[0];
  const fb = tb[0];
  if (fa[0] !== fb[0]) return false;
  if (fa === fb) return true;
  if (Math.min(fa.length, fb.length) >= 4 && (fa.startsWith(fb) || fb.startsWith(fa))) return true;
  return Math.abs(fa.length - fb.length) <= 2;
}

/** Each bill key's group, so a shifted name shares the group of the name it was shortened or lengthened from. */
export function clusterBillKeys(keys: string[]) {
  const parent = new Map<string, string>();
  for (const key of keys) if (key) parent.set(key, key);
  const find = (key: string): string => {
    const p = parent.get(key) ?? key;
    if (p === key) return key;
    const root = find(p);
    parent.set(key, root);
    return root;
  };
  const union = (a: string, b: string) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  };
  const list = [...parent.keys()];
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      if (couldMatch(list[i], list[j]) && sameBiller(list[i], list[j])) union(list[i], list[j]);
    }
  }
  const roots = new Map<string, string>();
  for (const key of list) roots.set(key, find(key));
  return roots;
}

function median(xs: number[]) {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function nextAfter(last: Date, r: Rhythm) {
  return r.months ? addMonths(last, r.months) : addDays(last, r.days);
}

/**
 * Unbroken runs of charges on one rhythm, newest first: every gap inside a run fits the cadence. A charge on the
 * same day as the one before is a break, so a string of visits never passes for a bill.
 */
function runsOf(sorted: Charge[], r: Rhythm): Charge[][] {
  const runs: Charge[][] = [];
  let run: Charge[] = [sorted[0]];
  for (let i = 1; i < sorted.length; i++) {
    const gap = (sorted[i].date.getTime() - sorted[i - 1].date.getTime()) / 86_400_000;
    if (gap >= r.min && gap <= r.max) run.push(sorted[i]);
    else {
      runs.push(run);
      run = [sorted[i]];
    }
  }
  runs.push(run);
  return runs.reverse();
}

/** The rhythm closest to the usual gap between charges; monthly when there are too few to tell. */
function nearestRhythm(sorted: Charge[]): Rhythm {
  const monthly = RHYTHMS.find((r) => r.cadence === "monthly")!;
  if (sorted.length < 2) return monthly;
  const gaps: number[] = [];
  for (let i = 1; i < sorted.length; i++) gaps.push((sorted[i].date.getTime() - sorted[i - 1].date.getTime()) / 86_400_000);
  const typical = median(gaps);
  return RHYTHMS.reduce((best, r) => (Math.abs(Math.log(typical / r.days)) < Math.abs(Math.log(typical / best.days)) ? r : best), monthly);
}

/** Charges close enough in price to be one bill. A far outlier is left out so it does not break the cadence. */
function withinSpread(charges: Charge[], spread: number) {
  if (charges.length < 2) return charges;
  const typical = median(charges.map((c) => c.amount));
  if (!(typical > 0)) return charges;
  const kept = charges.filter((c) => Math.abs(c.amount - typical) / typical <= spread);
  return kept.length >= 2 ? kept : charges;
}

/**
 * The charges a hand-marked bill is made of. The chosen cadence (or the nearest one) picks the run, and a price
 * that moved is kept. When nothing repeats, every charge is used, so one marked charge still lists.
 */
function markedCharges(sorted: Charge[], cadence?: Cadence) {
  const pool = withinSpread(sorted, MANUAL_SPREAD);
  const base = pool.length >= 2 ? pool : sorted;
  const chosen = cadence ? RHYTHMS.find((r) => r.cadence === cadence) : undefined;
  const rhythm = chosen ?? nearestRhythm(base);
  const runs = runsOf(base, rhythm).filter((run) => {
    if (run.length < 2) return false;
    const typical = median(run.map((c) => c.amount));
    return typical > 0 && run.every((c) => Math.abs(c.amount - typical) / typical <= MANUAL_SPREAD);
  });
  if (!runs.length) return { charges: sorted, rhythm: chosen ?? nearestRhythm(sorted) };
  let best = runs[0];
  for (const run of runs) if (run.length > best.length) best = run;
  return { charges: best, rhythm };
}

/** A bill the household marked by hand: listed from its charges, without the rhythm and steadiness checks. */
function markedBill(label: string, sorted: Charge[], kind: RecurringKind, cadence?: Cadence): RecurringBill {
  const rhythm = RHYTHMS.find((r) => r.cadence === cadence) ?? nearestRhythm(sorted);
  const last = sorted[sorted.length - 1];
  const prev = sorted[sorted.length - 2];
  const diff = prev ? last.amount - prev.amount : 0;
  const changed = prev != null && Math.abs(diff) >= PRICE_CHANGE_MIN_DOLLARS && Math.abs(diff) / prev.amount >= PRICE_CHANGE_MIN_PCT;
  return {
    label,
    amount: last.amount,
    cadence: rhythm.cadence,
    kind,
    lastDate: last.date.toISOString(),
    nextDate: nextAfter(last.date, rhythm).toISOString(),
    annual: last.amount * rhythm.perYear,
    monthly: (last.amount * rhythm.perYear) / 12,
    priceChange: changed ? { from: prev.amount, to: last.amount } : null,
    manual: true,
  };
}

function groupIgnored(keys: Set<string>, ignored: Set<string>) {
  if (!ignored.size) return false;
  for (const key of keys) {
    if (ignored.has(key)) return true;
    for (const other of ignored) if (sameBiller(key, other)) return true;
  }
  return false;
}

/** A hand mark wins over an older "off" on a shifted spelling of the same biller. */
function markFor(keys: Set<string>, marked: ReadonlyMap<string, RecurringMark>): RecurringMark | undefined {
  let on: RecurringMark | undefined;
  let off = false;
  for (const [key, mark] of marked) {
    let hit = false;
    for (const candidate of keys) {
      if (candidate === key || sameBiller(candidate, key)) {
        hit = true;
        break;
      }
    }
    if (!hit) continue;
    if ("off" in mark) off = true;
    else on = mark;
  }
  if (on) return on;
  if (off) return { off: true };
  return undefined;
}

export function inferRecurring(
  txns: {
    merchantName: string | null;
    userMerchant: string | null;
    name: string;
    amount: number;
    date: Date;
    isTransfer: boolean;
    isCcPayment: boolean;
    userCategory?: string | null;
    categoryPrimary?: string | null;
    categoryDetailed?: string | null;
  }[],
  ignored: Set<string> = new Set(),
  now = new Date(),
  /** Merchants the household marked as recurring, by billKey, with the kind they chose. */
  marked: ReadonlyMap<string, RecurringMark> = new Map(),
): RecurringBill[] {
  const exact = new Map<string, { label: string; category: string; detailed: string; latest: Date; charges: Charge[] }>();
  for (const t of txns) {
    if (isInternalMove(t)) continue;
    if (t.amount <= 0) continue;
    const label = t.userMerchant || t.merchantName || t.name;
    if (!recurringMerchantKey(label)) continue;
    const key = billKey(label);
    if (!key) continue;
    const category = (t.userCategory || t.categoryPrimary || "").toUpperCase();
    const g = exact.get(key) ?? { label, category, detailed: "", latest: t.date, charges: [] };
    g.charges.push({ amount: t.amount, date: t.date });
    // The newest charge names the bill and sets its category.
    if (t.date >= g.latest) {
      g.latest = t.date;
      g.label = label;
      g.category = category;
      g.detailed = (t.categoryDetailed || "").toUpperCase();
    }
    exact.set(key, g);
  }

  const roots = clusterBillKeys([...exact.keys()]);
  const groups = new Map<string, { label: string; category: string; detailed: string; latest: Date; charges: Charge[]; keys: Set<string> }>();
  for (const [key, g] of exact) {
    const root = roots.get(key) ?? key;
    const merged = groups.get(root);
    if (!merged) {
      groups.set(root, { label: g.label, category: g.category, detailed: g.detailed, latest: g.latest, charges: [...g.charges], keys: new Set([key]) });
      continue;
    }
    merged.charges.push(...g.charges);
    merged.keys.add(key);
    if (g.latest >= merged.latest) {
      merged.latest = g.latest;
      merged.label = g.label;
      merged.category = g.category;
      merged.detailed = g.detailed;
    }
  }

  const out: RecurringBill[] = [];
  for (const [, g] of groups) {
    if (groupIgnored(g.keys, ignored)) continue;
    const mark = markFor(g.keys, marked);
    if (mark && "off" in mark) continue;
    if (g.charges.length < 2 && !mark) continue;
    const sorted = [...g.charges].sort((a, b) => a.date.getTime() - b.date.getTime());
    const bill = BILL_CATEGORIES.test(g.category);
    const variable = VARIABLE_CATEGORIES.test(g.category);
    // A merchant marked by hand still searches for the other charges, under a shifted name or a moved price.
    if (mark) {
      const picked = markedCharges(sorted, mark.cadence);
      out.push(markedBill(g.label, picked.charges, mark.kind, picked.rhythm.cadence));
      continue;
    }
    let found: { run: Charge[]; rhythm: Rhythm } | null = null;
    for (const r of RHYTHMS) {
      const need = bill ? 2 : r.cadence === "weekly" ? 4 : 3;
      // The newest run that still holds. A stray charge after it (a plan change, a one-off) doesn't hide it.
      const run = runsOf(sorted, r).find((run) => {
        if (run.length < need) return false;
        const typical = median(run.map((c) => c.amount));
        const spread = run.length === 2 && !variable ? PAIR_SPREAD : variable ? VARIABLE_SPREAD : STEADY_SPREAD;
        if (!run.every((c) => Math.abs(c.amount - typical) / typical <= spread)) return false;
        const overdueBy = (now.getTime() - nextAfter(run[run.length - 1].date, r).getTime()) / 86_400_000;
        return overdueBy <= r.days * OVERDUE_CADENCES + OVERDUE_GRACE_DAYS;
      });
      // Prefer the longest run across cadences; on a tie the shorter cadence, which is tried first.
      if (run && (!found || run.length > found.run.length)) found = { run, rhythm: r };
    }
    if (!found) continue;
    const { run, rhythm } = found;
    const last = run[run.length - 1];
    const prev = run[run.length - 2];
    const diff = last.amount - prev.amount;
    const changed = Math.abs(diff) >= PRICE_CHANGE_MIN_DOLLARS && Math.abs(diff) / prev.amount >= PRICE_CHANGE_MIN_PCT;
    out.push({
      label: g.label,
      amount: last.amount,
      cadence: rhythm.cadence,
      kind: recurringKind(g.category, g.detailed, g.label, run.map((c) => c.amount)),
      lastDate: last.date.toISOString(),
      nextDate: nextAfter(last.date, rhythm).toISOString(),
      annual: last.amount * rhythm.perYear,
      monthly: (last.amount * rhythm.perYear) / 12,
      priceChange: changed ? { from: prev.amount, to: last.amount } : null,
    });
  }
  return out.sort((a, b) => b.annual - a.annual);
}
