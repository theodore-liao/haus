// Stock pay that never touches a bank account: RSU vests and ESPP purchases arrive as investment
// transactions in the brokerage. Matching is by the wording brokers use, not by company.

import { inPriorMonths } from "./range";

export const EQUITY_VEST_CATEGORY = "EQUITY_VEST";
export const EQUITY_ESPP_CATEGORY = "EQUITY_ESPP";
/** Saved copies and report rows use this prefix so they never collide with a bank transaction id. */
export const EQUITY_ID_PREFIX = "inv:";
export const VEST_LABEL = "RSU vests";
export const ESPP_LABEL = "ESPP purchases";

// Brokers word these differently (Fidelity "conversion shares", Schwab "stock plan activity", Morgan Stanley and
// E*Trade "release", Google "GSU"), so every common form is listed.
const VEST_NAME =
  /conversion shares|\b[rg]sus?\b|restricted stock|stock award|stock plan|(?:share|stock|rsu)s? (?:release|delivery)|released shares|\bvest(?:ed|ing)?\b/i;
const ESPP_NAME = /\bespp\b|\bs?spp\b|employee stock purchase|stock purchase plan/i;
const NOT_VEST_TYPES = new Set(["sell", "cash", "fee", "cancel"]);
const DAY = 86_400_000;

export type EquityKind = "vest" | "espp";

export type EquityEvent = {
  id: string;
  /** YYYY-MM-DD */
  date: string;
  kind: EquityKind;
  /** Dollars, always positive. Vests are net of shares withheld for tax. */
  amount: number;
  /** The security's name, for display. */
  security: string;
  /** The transaction's own wording, such as "RSU VEST". */
  detail?: string;
  /** Who holds the brokerage account it landed in ("a", "b", "joint"), so it counts toward that partner's work. */
  owner?: string;
};

/** RSU vest or ESPP purchase, judged from one investment transaction. Null for everything else. */
export function equityKind(t: { type: string; name: string; quantity?: number | null; amount: number }): EquityKind | null {
  if (!(Math.abs(t.amount) > 0)) return null;
  const type = t.type.toLowerCase();
  // A purchase is a buy at most brokers; some post it as shares transferred in from the plan.
  if (ESPP_NAME.test(t.name)) return type === "buy" || (type === "transfer" && (t.quantity ?? 0) > 0) ? "espp" : null;
  if (VEST_NAME.test(t.name) && (t.quantity ?? 0) > 0 && !NOT_VEST_TYPES.has(type)) return "vest";
  return null;
}

/**
 * When both the stock-plan account and the brokerage are linked, one ESPP purchase can show as the buy in the
 * plan and again as the shares arriving in the brokerage. Keep one: the same amount (within 1%) within five days.
 */
export function dedupeEspp(events: EquityEvent[]): EquityEvent[] {
  const kept: EquityEvent[] = [];
  for (const e of [...events].sort((a, b) => a.date.localeCompare(b.date))) {
    const twin =
      e.kind === "espp" &&
      kept.some(
        (k) =>
          k.kind === "espp" &&
          Math.abs(k.amount - e.amount) <= k.amount * 0.01 &&
          Math.abs(Date.parse(k.date) - Date.parse(e.date)) <= 5 * DAY,
      );
    if (!twin) kept.push(e);
  }
  return kept;
}

export function equityCategory(kind: EquityKind) {
  return kind === "vest" ? EQUITY_VEST_CATEGORY : EQUITY_ESPP_CATEGORY;
}

export function equityKindOfCategory(category: string | null | undefined): EquityKind | null {
  if (category === EQUITY_VEST_CATEGORY) return "vest";
  if (category === EQUITY_ESPP_CATEGORY) return "espp";
  return null;
}

/** What a year of one kind of stock pay comes to, with the numbers behind it. */
export type EquityYear = {
  /** Sum over the window. */
  total: number;
  count: number;
  /** Months of history the total covers, at most 12. */
  months: number;
  /** total scaled to 12 months. */
  annual: number;
  monthly: number;
};

/**
 * Stock pay lands in lumps, so it is averaged over the last 12 months. When the linked history is
 * shorter than a year, the total is scaled up from the months it does cover.
 */
export function trailingYear(events: EquityEvent[], kind: EquityKind, now: Date, dataStart: string | null): EquityYear {
  const today = now.getTime();
  const from = today - 365 * 86_400_000;
  const rows = events.filter((e) => e.kind === kind && Date.parse(e.date) > from && Date.parse(e.date) <= today);
  const total = rows.reduce((s, e) => s + e.amount, 0);
  const covered = dataStart ? (today - Date.parse(dataStart)) / (30.4375 * 86_400_000) : 12;
  const months = Math.min(12, Math.max(1, Math.round(covered)));
  const annual = (total * 12) / months;
  return { total, count: rows.length, months, annual, monthly: annual / 12 };
}

/** "You save now" uses the three complete months before this one, then multiplies by 4. */
export const SAVE_MONTHS = 3;
export const SAVE_FACTOR = 4;

/**
 * One kind of stock pay in the three complete months before this one. The year is that total times 4.
 * A vest or purchase outside those months does not count, including one in the current month.
 */
export function priorQuarter(events: EquityEvent[], kind: EquityKind, now: Date): EquityYear & { items: EquityEvent[] } {
  const items = events
    .filter((e) => e.kind === kind && inPriorMonths(e.date, now, SAVE_MONTHS))
    .sort((a, b) => b.date.localeCompare(a.date));
  const total = items.reduce((s, e) => s + e.amount, 0);
  const annual = total * SAVE_FACTOR;
  return { total, count: items.length, months: SAVE_MONTHS, annual, monthly: annual / 12, items };
}
