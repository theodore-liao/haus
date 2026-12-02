import assert from "node:assert/strict";
import test from "node:test";
import { annualisedOtherIncome, employerOwner, partnerWork, personOf, workExtrasByPerson } from "./income-owner";

const NOW = new Date("2026-10-15T12:00:00");
const PLANS = [
  { owner: "a", name: "ACME CORP RETIREMENT SAVINGS PLAN" },
  { owner: "a", name: "ACME PENSION PLAN" },
  { owner: "b", name: "GLOBEX CORPORATION SAVINGS PLUS 401(K) PLAN" },
  { owner: "b", name: "GLOBEX ESPP PLAN" },
];

test("pay belongs to the one partner whose own accounts it lands in, a joint account aside", () => {
  assert.equal(personOf(["joint", "b", "b"]), "B");
  assert.equal(personOf(["joint", "joint"]), null);
  assert.equal(personOf(["a", "b"]), null);
});

test("pay into a joint account is placed by the employer on a partner's workplace plan", () => {
  assert.equal(employerOwner("ACME PAYROLL EXT", PLANS), "A");
  assert.equal(employerOwner("Globex", PLANS), "B");
  assert.equal(employerOwner("Initech", PLANS), null);
  // Words every payroll deposit or plan carries never decide it.
  assert.equal(employerOwner("PAYROLL DIRECT DEPOSIT", PLANS), null);
});

test("each partner's vests, ESPP, and plan contributions follow the account, 3 months times 4", () => {
  const flow = (category: string, month: string, amount: number, owner: string) => ({ kind: "income", category, merchant: category, month, amount, owner });
  const extras = workExtrasByPerson(
    [
      flow("RSU vests", "2026-08", 10_000, "b"),
      flow("ESPP purchases", "2026-09", 7_500, "b"),
      flow("Retirement accounts", "2026-07", 2_000, "a"),
      flow("Retirement accounts", "2026-10", 9_999, "a"),
      flow("RSU vests", "2026-05", 9_999, "b"),
    ],
    NOW,
  );
  assert.deepEqual(extras, { A: { vests: 0, espp: 0, contributions: 8_000 }, B: { vests: 40_000, espp: 30_000, contributions: 0 } });
});

test("income that isn't pay counts when it came in at least two of the 3 months; one-offs and refunds don't", () => {
  const flow = (category: string, merchant: string, month: string, amount: number, owner = "joint") => ({ kind: "income", category, merchant, month, amount, owner });
  const other = annualisedOtherIncome(
    [
      flow("Rental income", "Tenant", "2026-07", 3_000),
      flow("Rental income", "Tenant", "2026-08", 3_000),
      flow("Rental income", "Tenant", "2026-09", 3_000),
      flow("Interest", "Bank", "2026-08", 50, "a"),
      flow("Interest", "Bank", "2026-09", 50, "a"),
      flow("Income Contractor", "One-off gig", "2026-09", 1_500),
      flow("Refunds", "Store", "2026-08", 200),
      flow("Refunds", "Store", "2026-09", 200),
      flow("Salary", "Acme", "2026-08", 4_000),
      flow("Salary", "Acme", "2026-09", 4_000),
    ],
    NOW,
    (category) => category === "Salary",
  );
  assert.deepEqual(
    other.sources.map((s) => [s.label, s.annual, s.whose]),
    [
      ["Tenant", 36_000, null],
      ["Bank", 400, "A"],
    ],
  );
  assert.equal(other.annual, 36_400);
});

test("a partner's work income is their pay, placed by mark, account, or employer, plus their vests, ESPP, and contributions", () => {
  const sources = [
    { label: "ACME PAYROLL EXT", amount: 3_000, perYear: 26, partner: null },
    { label: "Globex", amount: 5_000, perYear: 24, partner: "B" as const },
    { label: "Initech", amount: 1_000, perYear: 12, partner: null },
  ];
  const extras = { A: { vests: 0, espp: 0, contributions: 8_000 }, B: { vests: 40_000, espp: 30_000, contributions: 20_000 } };
  const work = partnerWork(sources, null, PLANS, extras);
  assert.equal(work.payA, 78_000);
  assert.equal(work.payB, 120_000);
  assert.equal(work.unmarked, 12_000);
  assert.equal(work.A, 86_000);
  assert.equal(work.B, 210_000);
  // A mark wins over the employer.
  assert.equal(partnerWork(sources, { "ACME PAYROLL EXT": "B", Initech: "A" }, PLANS, null).payB, 198_000);
});
