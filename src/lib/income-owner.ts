// Whose income is whose, and the household's income that isn't pay, from the same flows as the cash flow chart.
// Pure, so it can be tested without a database.
import { ESPP_LABEL, SAVE_FACTOR, SAVE_MONTHS, VEST_LABEL } from "./equity-comp";
import { OUTSIDE_DEPOSIT_LABEL, RETIREMENT_CONTRIBUTION_LABEL } from "./outside-deposits";
import { OTHER_CATEGORIES, REFUNDS } from "./flow-labels";
import { priorMonths } from "./range";

export type PersonKey = "A" | "B";

export type IncomeFlow = { kind: string; category: string; merchant: string; month: string; amount: number; owner?: string };

/** A workplace plan (401(k), 403(b), pension, ESPP) and who holds it. Its name carries the employer's. */
export type WorkPlan = { owner: string; name: string };

/** What each partner's work brings in besides pay, a year: the 3 months before this one, times 4. */
export type WorkExtras = Record<PersonKey, { vests: number; espp: number; contributions: number }>;

export type OtherIncomeSource = { label: string; category: string; annual: number; whose: PersonKey | null };

export function personKey(owner: string | undefined | null): PersonKey | null {
  return owner === "a" ? "A" : owner === "b" ? "B" : null;
}

/** The one partner every account the money lands in belongs to, joint accounts aside. Null when none, or both. */
export function personOf(owners: (string | undefined | null)[]): PersonKey | null {
  const people = new Set(owners.map(personKey).filter((p): p is PersonKey => p != null));
  return people.size === 1 ? [...people][0] : null;
}

// Words a payroll deposit or a plan's name share that say nothing about the employer.
const GENERIC = new Set([
  "payroll", "ext", "direct", "deposit", "dep", "ach", "salary", "pay", "paycheck", "inc", "corp", "corporation", "company",
  "llc", "the", "and", "plan", "plus", "savings", "saving", "retirement", "pension", "401k", "403b", "espp", "stock",
  "purchase", "employee", "fidelity", "vanguard", "schwab", "account", "trust", "group", "services", "ppd", "web",
]);

function employerWords(name: string) {
  return new Set(
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .split(" ")
      .filter((w) => w.length >= 3 && !GENERIC.has(w) && !/^\d+$/.test(w)),
  );
}

/**
 * The partner whose workplace plan names the payer: "ACME PAYROLL EXT" is whoever holds the Acme retirement plan, and
 * "Globex" whoever holds the Globex 401(k) or ESPP. Null when no plan matches, or when both partners' do.
 */
export function employerOwner(label: string, plans: WorkPlan[]): PersonKey | null {
  const words = employerWords(label);
  if (!words.size) return null;
  const people = new Set<PersonKey>();
  for (const plan of plans) {
    const who = personKey(plan.owner);
    if (!who) continue;
    for (const w of employerWords(plan.name)) if (words.has(w)) people.add(who);
  }
  return people.size === 1 ? [...people][0] : null;
}

/** Each partner's RSU vests, ESPP purchases, and retirement plan contributions, by the account they land in. */
export function workExtrasByPerson(flows: IncomeFlow[], now: Date): WorkExtras {
  const months = new Set(priorMonths(now, SAVE_MONTHS));
  const out: WorkExtras = { A: { vests: 0, espp: 0, contributions: 0 }, B: { vests: 0, espp: 0, contributions: 0 } };
  for (const f of flows) {
    if (f.kind !== "income" || !months.has(f.month)) continue;
    const who = personKey(f.owner);
    if (!who) continue;
    if (f.category === VEST_LABEL) out[who].vests += f.amount * SAVE_FACTOR;
    else if (f.category === ESPP_LABEL) out[who].espp += f.amount * SAVE_FACTOR;
    else if (f.category === RETIREMENT_CONTRIBUTION_LABEL) out[who].contributions += f.amount * SAVE_FACTOR;
  }
  return out;
}

/** Income counted elsewhere in what the household saves (pay, vests, ESPP, plan contributions), or not income at all. */
// "Other" holds check deposits, transfers, and odd credits: nothing to count on as yearly income.
const COUNTED_ELSEWHERE = new Set([VEST_LABEL, ESPP_LABEL, RETIREMENT_CONTRIBUTION_LABEL, OUTSIDE_DEPOSIT_LABEL, REFUNDS, OTHER_CATEGORIES, "Transfers in"]);

/**
 * Income that isn't pay and keeps coming, such as rent from a tenant or interest: the 3 months before this one, times 4.
 * A source counts only when it arrived in at least two of those months, so a one-off (a single contract payment, a
 * gift) doesn't pass for income every year. Refunds and transfers are not income.
 */
export function annualisedOtherIncome(
  flows: IncomeFlow[],
  now: Date,
  isPay: (category: string) => boolean,
): { annual: number; sources: OtherIncomeSource[] } {
  const months = new Set(priorMonths(now, SAVE_MONTHS));
  const groups = new Map<string, { label: string; category: string; total: number; months: Set<string>; owners: (string | undefined)[] }>();
  for (const f of flows) {
    if (f.kind !== "income" || !months.has(f.month) || COUNTED_ELSEWHERE.has(f.category) || isPay(f.category)) continue;
    const key = `${f.category}|${f.merchant.toLowerCase()}`;
    const g = groups.get(key) ?? { label: f.merchant || f.category, category: f.category, total: 0, months: new Set<string>(), owners: [] };
    g.total += f.amount;
    g.months.add(f.month);
    g.owners.push(f.owner);
    groups.set(key, g);
  }
  const sources = [...groups.values()]
    .filter((g) => g.months.size >= 2 && g.total > 0)
    .map((g) => ({ label: g.label, category: g.category, annual: g.total * SAVE_FACTOR, whose: personOf(g.owners) }))
    .sort((a, b) => b.annual - a.annual);
  return { annual: sources.reduce((s, x) => s + x.annual, 0), sources };
}

/**
 * Each partner's work income a year, which stops when they retire: their paychecks (by what the household marked, the
 * account it lands in, or the employer on their workplace plan), plus their RSU vests, ESPP purchases, and plan
 * contributions. Pay no rule can place is `unmarked`.
 */
export function partnerWork(
  sources: { label: string; amount: number; perYear: number; partner: PersonKey | null }[],
  marks: Record<string, PersonKey> | null | undefined,
  plans: WorkPlan[],
  extras: WorkExtras | null | undefined,
) {
  const out = { A: 0, B: 0, unmarked: 0, payA: 0, payB: 0 };
  for (const s of sources) {
    const who = marks?.[s.label] ?? s.partner ?? employerOwner(s.label, plans);
    const yearly = s.amount * s.perYear;
    if (who === "A") out.payA += yearly;
    else if (who === "B") out.payB += yearly;
    else out.unmarked += yearly;
  }
  const extra = (p: PersonKey) => (extras ? extras[p].vests + extras[p].espp + extras[p].contributions : 0);
  out.A = out.payA + extra("A");
  out.B = out.payB + extra("B");
  return out;
}
