import assert from "node:assert/strict";
import { test } from "node:test";
import { linesForMonth } from "./month-lines";
import type { TxnRow } from "./txn-row";

function txn(id: string, date: string, amount: number): TxnRow {
  return {
    id, date, name: id, merchant: "Shop", rawMerchant: null, account: "Card", accountMask: null, institution: null,
    owner: "a", ownerLabel: "A", category: "FOOD_AND_DRINK", categoryDetailed: null, amount, pending: false,
    isTransfer: false, isCcPayment: false, internal: false, cardMatch: null, memo: null,
  };
}

test("keeps one month's transactions and re-adds the amount", () => {
  const txns = [txn("a", "2026-08-30", 10), txn("b", "2026-09-02", 25), txn("c", "2026-09-20", 5)];
  const { lines, undated } = linesForMonth([{ category: "Dining", merchant: "Shop", amount: 40, txns }], "2026-09");
  assert.equal(undated, 0);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].amount, 30);
  assert.deepEqual(lines[0].txns?.map((t) => t.id), ["b", "c"]);
});

test("drops a merchant with nothing in the month", () => {
  const { lines } = linesForMonth([{ category: "Dining", merchant: "Shop", amount: 10, txns: [txn("a", "2026-08-30", 10)] }], "2026-09");
  assert.equal(lines.length, 0);
});

test("a line without dates drops out and is counted", () => {
  const { lines, undated } = linesForMonth([{ category: "Dining", merchant: "Old", amount: 90 }], "2026-09");
  assert.equal(lines.length, 0);
  assert.equal(undated, 1);
});

test("income lines that add sizes keep adding sizes", () => {
  const txns = [txn("a", "2026-09-01", -100), txn("b", "2026-08-01", -50)];
  const { lines } = linesForMonth([{ category: "Pay", merchant: "Work", amount: 150, txns }], "2026-09");
  assert.equal(lines[0].amount, 100);
});

test("events are cut by month too", () => {
  const events = [
    { id: "e1", date: "2026-09-10", amount: 500 },
    { id: "e2", date: "2026-08-10", amount: 300 },
  ];
  const { lines } = linesForMonth([{ category: "Vests", merchant: "Vest: X", amount: 800, events }], "2026-09");
  assert.equal(lines[0].amount, 500);
  assert.equal(lines[0].events?.length, 1);
});
