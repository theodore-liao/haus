import assert from "node:assert/strict";
import test from "node:test";
import { chargeDay, storedChargeDay } from "./txn-date";

test("a charge that posts the next day stays on the day it was authorized", () => {
  assert.equal(chargeDay({ date: "2026-10-30", authorizedDate: "2026-10-25" }), "2026-10-25");
  assert.equal(
    storedChargeDay(new Date("2026-10-30T00:00:00Z"), new Date("2026-10-25T00:00:00Z")).toISOString().slice(0, 10),
    "2026-10-25",
  );
});

test("no authorized day, or one after the posted day, keeps the posted day", () => {
  assert.equal(chargeDay({ date: "2026-11-01" }), "2026-11-01");
  assert.equal(chargeDay({ date: "2026-10-31", authorizedDate: "2026-11-02" }), "2026-10-31");
  assert.equal(storedChargeDay(new Date("2026-11-01T00:00:00Z"), null).toISOString().slice(0, 10), "2026-11-01");
});

test("a midnight placeholder does not move the day, and a real evening timestamp can", () => {
  assert.equal(
    chargeDay({ date: "2026-11-01", authorizedDate: "2026-11-01", authorizedDatetime: "2026-11-01T00:00:00Z" }),
    "2026-11-01",
  );
  const evening = chargeDay({
    date: "2026-11-01",
    authorizedDate: "2026-11-01",
    authorizedDatetime: "2026-11-01T00:49:08Z",
  });
  const here = new Date("2026-11-01T00:49:08Z");
  const local = `${here.getFullYear()}-${String(here.getMonth() + 1).padStart(2, "0")}-${String(here.getDate()).padStart(2, "0")}`;
  assert.equal(evening, local);
});
