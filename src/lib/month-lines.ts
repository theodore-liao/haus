import type { MerchantLine } from "./merchant-lines";

/**
 * The same merchant lines cut down to one month (YYYY-MM). A line with transactions or events keeps only those dated in
 * the month and its amount follows them. A line with just an amount, such as a merchant only saved history knows, has no
 * dates to cut, so it drops out and is counted in `undated`.
 */
export function linesForMonth(lines: MerchantLine[], month: string): { lines: MerchantLine[]; undated: number } {
  const out: MerchantLine[] = [];
  let undated = 0;
  for (const line of lines) {
    if (!line.txns && !line.events) {
      undated++;
      continue;
    }
    const txns = (line.txns ?? []).filter((t) => t.date.startsWith(month));
    const events = (line.events ?? []).filter((e) => e.date.startsWith(month));
    if (txns.length === 0 && events.length === 0) continue;
    // Lines add transactions as signed amounts (a category) or as sizes (income); follow whichever the line used.
    const eventSum = (line.events ?? []).reduce((s, e) => s + e.amount, 0);
    const signed = (line.txns ?? []).reduce((s, t) => s + t.amount, 0) + eventSum;
    const useSize = Math.abs(signed - line.amount) > 0.005;
    const amount =
      txns.reduce((s, t) => s + (useSize ? Math.abs(t.amount) : t.amount), 0) + events.reduce((s, e) => s + e.amount, 0);
    out.push({
      ...line,
      amount,
      txns: line.txns ? txns : undefined,
      events: line.events ? events : undefined,
    });
  }
  return { lines: out, undated };
}
