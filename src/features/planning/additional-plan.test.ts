/** Additional Plan rules (pure). The database behaviour is covered by additional-plan.integration.ts. */
import assert from "node:assert/strict";
import { additionWarnings, changeFigures, monthState, readAddition, requestMode, round4, sameUnit, seasonalChange, storedValue, valueInMode } from "@/lib/additional-plan";
import type { StoredSeasonalLine } from "@/lib/seasonal-line";

const line = (over: Partial<StoredSeasonalLine>): StoredSeasonalLine => ({ inputMode: null, inputValue: null, packs: {}, rate: 100, nbvPercent: 0.5, ...over } as StoredSeasonalLine);

assert.equal(requestMode("SEASONAL", "PACK_SIZE", "AMOUNT"), "PACK_SIZE");
assert.equal(requestMode("MONTHLY", "AMOUNT", "PACK_SIZE"), "TOTAL_QUANTITY", "a month holds one quantity, not pack sizes");
assert.equal(requestMode("MONTHLY", "PACK_SIZE", "NBV"), "NBV");

assert.deepEqual([monthState(false, "APPROVED"), monthState(true, null), monthState(true, "PENDING_RM"), monthState(true, "APPROVED")], ["CLOSED", "NO_PLAN", "NOT_APPROVED", "AVAILABLE"]);

assert.equal(storedValue(line({ packs: { a: 6, b: 4 } })), 10);
assert.equal(valueInMode(line({ packs: { a: 10 } }), "AMOUNT"), 1000);
assert.equal(valueInMode(line({ inputMode: "AMOUNT", inputValue: 500 }), "TOTAL_QUANTITY"), null, "an amount has no quantity");
assert.equal(round4(0.1 + 0.2), 0.3);

const packs = line({ packs: { a: 10 } });
assert.deepEqual(seasonalChange(null, packs), { kind: "set", mode: "PACK_SIZE", value: 10, packs: { a: 10 } }, "a new product starts from zero");
assert.deepEqual(seasonalChange(line({ packs: { a: 0 } }), packs)?.kind, "set", "an empty row is zero too");
assert.deepEqual(seasonalChange(line({ packs: { a: 60, b: 40 } }), packs), { kind: "add-packs", packs: { a: 10 } });
assert.deepEqual(seasonalChange(line({ inputMode: "NBV", inputValue: 50 }), line({ inputMode: "NBV", inputValue: 5 })), { kind: "add-value", value: 5 });
assert.deepEqual(seasonalChange(line({ inputMode: "AMOUNT", inputValue: 9000, rate: 90 }), line({ inputMode: "TOTAL_QUANTITY", inputValue: 10 })), { kind: "add-value", value: 900 }, "at the approved line's own rate");
assert.deepEqual(seasonalChange(line({ packs: { a: 100 } }), line({ inputMode: "TOTAL_QUANTITY", inputValue: 10 })), { kind: "restate", mode: "TOTAL_QUANTITY", value: 110 });
assert.equal(seasonalChange(line({ inputMode: "AMOUNT", inputValue: 100, rate: 0 }), packs)?.kind, "add-value");

const f = changeFigures("TOTAL_QUANTITY", 30, 10, 90, 0.5);
assert.deepEqual([f.current.totalQty, f.addition.totalQty, f.total.totalQty], [30, 10, 40]);
assert.deepEqual([f.current.amount, f.addition.amount, f.total.amount, f.addition.nbv], [2700, 900, 3600, 450]);
const unknown = changeFigures("TOTAL_QUANTITY", null, 10, 90, 0.5);
assert.deepEqual([unknown.current.totalQty, unknown.addition.totalQty, unknown.total.totalQty], [null, 10, null], "a target with no quantity is unknown, not zero");

assert.deepEqual(["", "0", "20", "2.7"].map(t => readAddition(t, false, true)), [0, 0, 20, 2], "blank or zero adds nothing");
assert.equal(readAddition("2.75", false, false), 2.75);
assert.deepEqual(["-1", "-0.5"].map(t => readAddition(t, false, true)), ["negative", "negative"]);
assert.equal(readAddition("", true, true), "ignore", "a lone minus sign is not a blank");
const asks = (addition: number, month?: { seasonTarget: number; plannedAllMonths: number }, pending?: number) => additionWarnings([{ dealer: "D", product: "P", addition, month, pending }]);
assert.deepEqual(asks(50, { seasonTarget: 100, plannedAllMonths: 50 }), [], "reaching the season target exactly is fine");
assert.deepEqual(asks(51, { seasonTarget: 100, plannedAllMonths: 50 }), [{ kind: "over_season", dealer: "D", product: "P", total: 101, target: 100 }]);
assert.deepEqual(asks(500, { seasonTarget: 0, plannedAllMonths: 0 }), [], "no season target, nothing to compare with");
assert.deepEqual(asks(0, { seasonTarget: 100, plannedAllMonths: 150 }, 10), [], "only what this request asks for is checked");
assert.deepEqual(asks(5, undefined, 10), [{ kind: "waiting", dealer: "D", product: "P", quantity: 10 }]);
assert.equal(asks(60, { seasonTarget: 100, plannedAllMonths: 50 }, 10).length, 2);
// A monthly request for products without a season target says so, once per dealer; a request that also raises the season does not need to.
const ask = (planType: "SEASONAL" | "MONTHLY" | "BOTH" | undefined, product: string, addition: number, month?: { seasonTarget: number; plannedAllMonths: number }) => ({ dealer: "D", product, addition, month, planType });
assert.deepEqual(additionWarnings([ask("MONTHLY", "P", 5), ask("MONTHLY", "Q", 5, { seasonTarget: 0, plannedAllMonths: 3 }), ask("MONTHLY", "R", 0), ask("MONTHLY", "S", 5, { seasonTarget: 10, plannedAllMonths: 0 })]),
  [{ kind: "no_season", dealer: "D", products: ["P", "Q"] }]);
for (const type of ["SEASONAL", "BOTH", undefined] as const) assert.deepEqual(additionWarnings([ask(type, "P", 5)]), []);
// Added to both, the season target grows too, so only what was already above it is above it.
assert.deepEqual(additionWarnings([ask("BOTH", "P", 50, { seasonTarget: 100, plannedAllMonths: 100 })]), []);
assert.deepEqual(additionWarnings([ask("BOTH", "P", 50, { seasonTarget: 100, plannedAllMonths: 110 })]), [{ kind: "over_season", dealer: "D", product: "P", total: 160, target: 150 }]);
assert.equal(requestMode("BOTH", "PACK_SIZE", "PACK_SIZE"), "PACK_SIZE", "entered like the season");
assert.deepEqual([sameUnit("PACK_SIZE", "TOTAL_QUANTITY"), sameUnit("AMOUNT", "AMOUNT"), sameUnit("PACK_SIZE", "AMOUNT"), sameUnit("AMOUNT", "NBV"), sameUnit("NBV", "PACK_SIZE")], [true, true, false, false, false]);
console.log("Additional Plan rules: PASS");
