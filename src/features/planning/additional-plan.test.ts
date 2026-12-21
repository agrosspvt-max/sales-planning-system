/** Additional Plan rules (pure). The database behaviour is covered by additional-plan.integration.ts. */
import assert from "node:assert/strict";
import { changeFigures, monthState, readAddition, requestMode, round4, seasonalChange, storedValue, valueInMode } from "@/lib/additional-plan";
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
console.log("Additional Plan rules: PASS");
