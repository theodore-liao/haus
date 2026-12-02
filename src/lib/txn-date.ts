import { dayKey, localDayKey } from "./range";

const DAY = /^(\d{4}-\d{2}-\d{2})/;
/** A timestamp that is only a date, with no clock time to put on a different local day. */
const MIDNIGHT = /T00:00:00(\.0+)?(Z|[+-]00:?00)?$/;

/**
 * The calendar day a charge counts on. The bank's posted date is often the next day, and an evening charge
 * here is already the next UTC day. The day used is the earliest of the posted date, the authorized date, and
 * the local day of a real timestamp. A midnight placeholder is not a timestamp.
 */
export function chargeDay(input: {
  date: string;
  authorizedDate?: string | null;
  authorizedDatetime?: string | null;
  datetime?: string | null;
}): string {
  const posted = input.date.slice(0, 10);
  const days = [posted];
  const auth = input.authorizedDate?.match(DAY)?.[1];
  if (auth) days.push(auth);
  const authorizedAt = clockDay(input.authorizedDatetime);
  const postedAt = clockDay(input.datetime);
  if (authorizedAt) days.push(authorizedAt);
  if (postedAt) days.push(postedAt);
  return days.reduce((min, day) => (day < min ? day : min));
}

/** This computer's calendar day for a real timestamp. Midnight placeholders stay on the date they name. */
function clockDay(iso: string | null | undefined): string | null {
  if (!iso || !DAY.test(iso) || MIDNIGHT.test(iso)) return null;
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return null;
  return localDayKey(at);
}

/** Stored rows: the authorized day when the bank sent one earlier than the day it posted. */
export function storedChargeDay(date: Date, authorizedDate?: Date | null): Date {
  if (!authorizedDate) return date;
  return dayKey(authorizedDate) < dayKey(date) ? authorizedDate : date;
}

/** A ledger row dated on its charge day, leaving the stored row alone. */
export function withChargeDay<T extends { date: Date; authorizedDate?: Date | null }>(row: T): T {
  const date = storedChargeDay(row.date, row.authorizedDate ?? null);
  return date.getTime() === row.date.getTime() ? row : { ...row, date };
}
