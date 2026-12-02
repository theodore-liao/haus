// Spend by category against an earlier window, and one category month by month. Pure for tests.
import { addDays, addMonths, format } from "date-fns";
import { asLocalDate, cashflowTableMonths, customBounds, isCalKey, isCustomKey, rangeStart, ymKey, type WindowKey } from "./range";
import { aggregateFlows, applyMerchantRefunds, type FlowRow } from "./spend-net";

/** Local calendar day as YYYY-MM-DD. */
function localDay(d: Date) {
  return format(d, "yyyy-MM-dd");
}

/** A flow's calendar day. Stored dates are UTC midnight, so the ISO prefix is the day. */
function flowDay(f: FlowRow) {
  return f.date.slice(0, 10);
}

/** How many months the comparison averages. */
export const AVERAGE_MONTHS = 3;

/**
 * What the chosen date chip is compared against: the average of the 3 months before it. A month chip compares with
 * the 3 months before it (each only up to the same day while the month is still open, so a half month meets half
 * months). Any other window compares with the 3 months just before it, scaled to the window's length. `to` is
 * exclusive; each window's spend is divided by `divisor`. Null for All.
 */
export function previousWindow(
  key: WindowKey,
  now = new Date(),
): { windows: { from: string; to: string }[]; divisor: number; label: string } | null {
  if (isCalKey(key)) {
    const month = asLocalDate(`${key.slice(4)}-01`);
    const prior = Array.from({ length: AVERAGE_MONTHS }, (_, i) => addMonths(month, -(AVERAGE_MONTHS - i)));
    const span = `${format(prior[0], "MMM")}–${format(prior[prior.length - 1], "MMM")}`;
    if (key.slice(4) === ymKey(now)) {
      const day = now.getDate();
      return {
        windows: prior.map((m) => {
          const last = addDays(addMonths(m, 1), -1).getDate();
          return { from: localDay(m), to: localDay(addDays(new Date(m.getFullYear(), m.getMonth(), Math.min(day, last)), 1)) };
        }),
        divisor: AVERAGE_MONTHS,
        label: `the ${span} average, each to day ${day}`,
      };
    }
    return { windows: [{ from: localDay(prior[0]), to: localDay(month) }], divisor: AVERAGE_MONTHS, label: `the ${span} average` };
  }
  if (key === "all") return null;
  // The window's first day and length, then the 3 months before it scaled to that length.
  let start: Date;
  let days: number;
  if (isCustomKey(key)) {
    const bounds = customBounds(key);
    start = asLocalDate(bounds.from);
    days = bounds.days;
  } else {
    const from = rangeStart(key, now)!;
    start = new Date(from.getFullYear(), from.getMonth(), from.getDate());
    days = Math.max(1, Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() - start.getTime()) / 86_400_000) + 1);
  }
  const before = addMonths(start, -AVERAGE_MONTHS);
  const priorDays = Math.round((start.getTime() - before.getTime()) / 86_400_000);
  return {
    windows: [{ from: localDay(before), to: localDay(start) }],
    divisor: priorDays / days,
    label: `the average of the ${AVERAGE_MONTHS} months before`,
  };
}

const HISTORY_SLACK_DAYS = 3;

/** Change per category against the previous window: a fraction, or "new" when it had no spend then. */
export type CategoryChange = number | "new";

/**
 * Null when there is nothing fair to compare against: the All chip, or stored history that does
 * not reach back to the start of the previous window.
 */
export function categoryChanges(
  flows: FlowRow[],
  current: { label: string; value: number }[],
  key: WindowKey,
  now = new Date(),
): { changes: Map<string, CategoryChange>; label: string } | null {
  const prev = previousWindow(key, now);
  if (!prev) return null;
  const spend = flows.filter((f) => f.kind === "spend");
  if (!spend.length) return null;
  const earliest = spend.reduce((min, f) => (flowDay(f) < min ? flowDay(f) : min), flowDay(spend[0]));
  // A few quiet days at the start of history are normal; more than that means the window is only partly on file.
  const first = prev.windows[0].from;
  if (earliest > localDay(addDays(asLocalDate(first), HISTORY_SLACK_DAYS))) return null;
  const inPrev = flows.filter((f) => prev.windows.some((w) => flowDay(f) >= w.from && flowDay(f) < w.to));
  const before = new Map(aggregateFlows(applyMerchantRefunds(inPrev)).spendRows.map((r) => [r.label, r.value / prev.divisor]));
  const changes = new Map<string, CategoryChange>();
  for (const row of current) {
    const then = before.get(row.label) ?? 0;
    changes.set(row.label, then > 0.005 ? (row.value - then) / then : "new");
  }
  return { changes, label: prev.label };
}

export type TrendPoint = { month: string; label: string; value: number; partial: boolean };

/**
 * One category's spend per month, oldest first, for up to twelve months. Months follow the
 * Overview month-by-month rule, so a partly downloaded month is left out. The open month is partial.
 */
export function categoryTrend(
  flows: FlowRow[],
  category: string,
  archiveCoversFrom: string | null,
  now = new Date(),
  count = 12,
): TrendPoint[] {
  const activity = [...new Set(flows.filter((f) => f.kind === "spend").map((f) => f.month))];
  const months = cashflowTableMonths(activity, archiveCoversFrom, now).slice(0, count).reverse();
  const current = ymKey(now);
  return months.map((month) => {
    const rows = applyMerchantRefunds(flows.filter((f) => f.month === month));
    const value = aggregateFlows(rows).spendRows.find((r) => r.label === category)?.value ?? 0;
    return { month, label: format(asLocalDate(`${month}-01`), "MMM"), value, partial: month === current };
  });
}
