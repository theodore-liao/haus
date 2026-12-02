import assert from "node:assert/strict";
import test from "node:test";
import { categoryChanges, categoryTrend, previousWindow } from "./spend-compare";
import type { FlowRow } from "./spend-net";

const NOW = new Date("2026-09-20T12:00:00");

function spend(day: string, amount: number, category = "Food and drink", merchant = "Cafe"): FlowRow {
  return { id: `${day}-${merchant}-${amount}`, date: `${day}T00:00:00.000Z`, month: day.slice(0, 7), kind: "spend", category, merchant, amount };
}

test("the open month compares with the 3 months before, each up to the same day", () => {
  assert.deepEqual(previousWindow("cal:2026-09", NOW), {
    windows: [
      { from: "2026-06-01", to: "2026-06-21" },
      { from: "2026-07-01", to: "2026-07-21" },
      { from: "2026-08-01", to: "2026-08-21" },
    ],
    divisor: 3,
    label: "the Jun–Aug average, each to day 20",
  });
});

test("a finished month compares with the average of the 3 whole months before", () => {
  assert.deepEqual(previousWindow("cal:2026-08", NOW), { windows: [{ from: "2026-05-01", to: "2026-08-01" }], divisor: 3, label: "the May–Jul average" });
});

test("a rolling chip compares with the 3 months before it, scaled to its length; All has no comparison", () => {
  const prev = previousWindow("1m", NOW)!;
  assert.deepEqual(prev.windows, [{ from: "2026-05-20", to: "2026-08-20" }]);
  assert.ok(Math.abs(prev.divisor - 92 / 32) < 1e-9);
  assert.equal(previousWindow("all", NOW), null);
});

test("category change is a fraction of the 3-month average, or new", () => {
  const flows = [
    spend("2026-05-01", 90),
    spend("2026-06-01", 120),
    spend("2026-07-01", 90),
    spend("2026-08-10", 150),
    spend("2026-08-12", 40, "Travel", "Air"),
  ];
  const out = categoryChanges(flows, [{ label: "Food and drink", value: 150 }, { label: "Travel", value: 40 }], "cal:2026-08", NOW)!;
  assert.equal(out.label, "the May–Jul average");
  assert.equal(out.changes.get("Food and drink"), 0.5);
  assert.equal(out.changes.get("Travel"), "new");
});

test("no comparison when stored history starts after the 3 months before begin", () => {
  const flows = [spend("2026-06-15", 100), spend("2026-08-10", 150)];
  assert.equal(categoryChanges(flows, [{ label: "Food and drink", value: 150 }], "cal:2026-08", NOW), null);
});

test("the trend lists the recent months oldest first, with the open month partial", () => {
  const flows = [spend("2026-07-03", 100), spend("2026-08-03", 80), spend("2026-09-03", 20), spend("2026-09-04", 30, "Travel")];
  const trend = categoryTrend(flows, "Food and drink", null, NOW);
  assert.deepEqual(trend.map((p) => [p.month, p.value, p.partial]), [
    ["2026-07", 100, false],
    ["2026-08", 80, false],
    ["2026-09", 20, true],
  ]);
});
