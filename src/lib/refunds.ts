import type { TxnRow } from "./txn-row";

/**
 * A credit that is not pay, interest, or a transfer. Listed before spend is reduced by it. `internal` already settles
 * transfers and card payments, including money back from a shop that the bank filed as one (it isn't internal).
 */
export function isRefund(t: TxnRow) {
  if (t.amount >= 0 || t.internal) return false;
  const code = (t.category ?? "").toUpperCase();
  if (code === "TRANSFER" || code === "INCOME" || code.startsWith("INCOME_")) return false;
  return true;
}

/** The rows the Refunds tab lists, on Transactions and on Spending. */
export function refundRows(rows: TxnRow[]) {
  return rows.filter((t) => !t.internal && isRefund(t));
}
