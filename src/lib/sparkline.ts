// A slice of a value path, for the small chart in a summary card. Pure for tests.
import { sameAssetClose } from "./period-moves";
import { DEFAULT_RANGE, rangeStart, type RangeKey } from "./range";

export type SparkPoint = { date: string; value: number };

/** Windows the Stocks and Crypto summary lines can show. No All: that chart is the net worth one. */
export const SPARK_RANGES = ["1m", "3m", "6m", "1y"] as const;
export type SparkRange = (typeof SPARK_RANGES)[number];

/** The summary line opens on the Settings chart window. All, which these lines do not offer, opens on a year. */
export function sparkRangeFrom(range: RangeKey | null | undefined): SparkRange {
  if (range != null && (SPARK_RANGES as readonly string[]).includes(range)) return range as SparkRange;
  if (range === "all") return "1y";
  return DEFAULT_RANGE === "all" ? "1y" : (DEFAULT_RANGE as SparkRange);
}

const SPARK_LABEL: Record<SparkRange, string> = {
  "1m": "Last month",
  "3m": "Last 3 months",
  "6m": "Last 6 months",
  "1y": "Last year",
};

export function sparkLabel(range: SparkRange) {
  return SPARK_LABEL[range];
}

function sliceFrom(points: SparkPoint[], cut: string) {
  const sorted = [...points].sort((a, b) => a.date.localeCompare(b.date));
  const firstIn = sorted.findIndex((p) => p.date >= cut);
  const from = firstIn < 0 ? sorted.length : Math.max(0, firstIn - 1);
  const window = sorted.slice(from);
  if (window.length < 2) return { points: window, change: null, pct: null };
  const start = window[0].value;
  const end = window[window.length - 1].value;
  return { points: window, change: end - start, pct: start > 0 ? ((end - start) / start) * 100 : null };
}

/** Points from the last `days` days (keeping the one just before, so the line starts at the window's edge). */
export function lastDays(points: SparkPoint[], days: number, now = new Date()) {
  const cut = new Date(now.getTime() - days * 86_400_000).toISOString();
  return sliceFrom(points, cut);
}

/** The same edge rule as `lastDays`, for a 1m / 3m / 6m / 1y window. */
export function lastRange(points: SparkPoint[], key: SparkRange, now = new Date()) {
  const start = rangeStart(key, now)!;
  const cut = new Date(start.getFullYear(), start.getMonth(), start.getDate()).toISOString();
  return sliceFrom(points, cut);
}

/**
 * Value a set of holdings each day for the last `days` days, at today's quantities and each day's close.
 * `closeOn` returns the close on or just before a day (null when none); a coin without one holds today's price, so
 * the line never drops because a price is missing. Today uses today's price.
 */
export function holdingsPath(
  holdings: { symbol: string | null; qty: number; value: number }[],
  closeOn: (symbol: string, day: Date) => number | null,
  days: number,
  now = new Date(),
): SparkPoint[] {
  const out: SparkPoint[] = [];
  for (let i = days; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
    let total = 0;
    for (const h of holdings) {
      const sym = h.symbol?.toUpperCase();
      const spot = h.qty > 0 ? h.value / h.qty : null;
      const close = i === 0 || !sym || spot == null ? null : closeOn(sym, d);
      // A close far off today's price belongs to another asset sharing the symbol; hold today's price instead.
      const px = close != null && spot != null && sameAssetClose(close, spot) ? close : spot;
      total += px != null && h.qty > 0 ? h.qty * px : h.value;
    }
    out.push({ date: d.toISOString(), value: total });
  }
  return out;
}
