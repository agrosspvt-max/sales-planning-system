import assert from "node:assert/strict";
import { markUnchanged, sameBills, sameDealers, sameUnavailable, unchangedRead } from "./unchanged-read";

const at = (time: string) => new Date(`2026-12-24T${time}:00Z`);
const first = JSON.stringify({ source: "TALLY", heldDealers: 1, outstandingChanges: [{ dealerId: "a" }] });
assert.equal(unchangedRead(first), null);
assert.equal(unchangedRead(null), null);
assert.equal(unchangedRead("not json"), null);

const once = markUnchanged(first, { observedAt: at("04:00"), now: at("04:16"), heldDealers: 2 })!;
assert.deepEqual(unchangedRead(once), { firstObservedAt: at("04:00").toISOString(), publishedAt: at("04:16").toISOString() });
assert.equal(JSON.parse(once).heldDealers, 2);
assert.deepEqual(JSON.parse(once).outstandingChanges, [{ dealerId: "a" }], "what changed when the copy was made is kept");
const twice = markUnchanged(once, { observedAt: at("04:15"), now: at("04:31"), heldDealers: 2 })!;
assert.deepEqual(unchangedRead(twice), { firstObservedAt: at("04:00").toISOString(), publishedAt: at("04:31").toISOString() }, "the first reading time never moves");
assert.equal(markUnchanged(null, { observedAt: null, now: at("05:00"), heldDealers: 0 }), null, "a copy without a summary cannot be marked");

const dealer = { dealerId: "a", outstanding: "50.00", overdue: "10.00", due: "40.00", running: "0.00" };
assert.ok(sameDealers([dealer, { ...dealer, dealerId: "b" }], [{ ...dealer, dealerId: "b" }, dealer]), "order does not matter");
for (const key of ["outstanding", "overdue", "due", "running"] as const) assert.ok(!sameDealers([dealer], [{ ...dealer, [key]: "40.01" }]), key);
assert.ok(!sameDealers([dealer], [dealer, { ...dealer, dealerId: "b" }]), "a dealer more");

const bill = { dealerId: "a", refNo: "INV1", billDate: at("12:00"), dueDate: at("12:00"), amount: "50.00", bucket: "DUE" };
assert.ok(sameBills([bill, bill], [bill, bill]));
assert.ok(!sameBills([bill], [bill, bill]), "the same amount billed twice is two bills");
for (const change of [{ amount: "50.01" }, { refNo: "INV2" }, { bucket: "OVERDUE" }, { dueDate: new Date("2026-12-25T12:00:00Z") }, { billDate: null }, { dealerId: "b" }])
  assert.ok(!sameBills([bill], [{ ...bill, ...change }]), JSON.stringify(change));

assert.ok(sameUnavailable(JSON.stringify({ zeroedUnavailableDealerIds: ["b", "a"] }), ["a", "b"]));
assert.ok(!sameUnavailable(JSON.stringify({ zeroedUnavailableDealerIds: ["a"] }), []));
assert.ok(!sameUnavailable(JSON.stringify({}), []), "a copy from before this was recorded is not assumed equal");
console.log("unchanged-read.test.ts — copies compared bill by bill, first reading time kept: passed");
