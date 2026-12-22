import assert from "node:assert/strict";
import { requestQuantities, sumKnown } from "./additional-request-quantities";

// The spec's example: approved 100 + 20 requested → 100 · 20 · 120.
assert.deepEqual(requestQuantities("TOTAL_QUANTITY", { current: 100 }, 20), { old: 100, added: 20, result: 120 });
assert.deepEqual(requestQuantities("PACK_SIZE", { current: 100 }, 20), { old: 100, added: 20, result: 120 });
// A genuinely new dealer / product (no approved line) is a confirmed zero.
assert.deepEqual(requestQuantities("TOTAL_QUANTITY", null, 15), { old: 0, added: 15, result: 15 });
assert.deepEqual(requestQuantities("TOTAL_QUANTITY", { current: 0 }, 5), { old: 0, added: 5, result: 5 });
// An approved figure that cannot be read in this unit is unknown, and so is its result.
assert.deepEqual(requestQuantities("TOTAL_QUANTITY", { current: null }, 5), { old: null, added: 5, result: null });
// Amount / NBV requests carry no quantity: "—" for anything stored, 0 only where it is confirmed.
assert.deepEqual(requestQuantities("AMOUNT", { current: 5000 }, 1000), { old: null, added: null, result: null });
assert.deepEqual(requestQuantities("NBV", null, 0), { old: 0, added: 0, result: 0 });
assert.deepEqual(requestQuantities("AMOUNT", null, 300), { old: 0, added: null, result: null });
// Totals: one unknown part makes that total unknown.
assert.deepEqual(sumKnown([{ old: 100, added: 20, result: 120 }, { old: 0, added: 15, result: 15 }]), { old: 100, added: 35, result: 135 });
assert.deepEqual(sumKnown([{ old: 100, added: 20, result: 120 }, { old: null, added: 5, result: null }]), { old: null, added: 25, result: null });
assert.deepEqual(sumKnown([]), { old: 0, added: 0, result: 0 });
console.log("additional-request-quantities ok");
