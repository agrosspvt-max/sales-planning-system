/** Stale-while-loading caption (pure): only the parts of the selection that changed are named. */
import assert from "node:assert/strict";
import { selectionChange } from "./stale-data";

assert.deepEqual(selectionChange("MP · All Team Members · Kharif 2026", "All States · All Team Members · Kharif 2026"), { shown: "MP", requested: "All States" });
assert.deepEqual(selectionChange("MP · All Team Members · Kharif 2026", "MP · All Team Members · November 2026"), { shown: "Kharif 2026", requested: "November 2026" });
assert.deepEqual(selectionChange("MP · SO 1 · Kharif 2026", "MP · SO 2 · November 2026"), { shown: "SO 1 · Kharif 2026", requested: "SO 2 · November 2026" });
// Different shapes or no visible change: the whole selection.
assert.deepEqual(selectionChange("MP · Kharif 2026", "MP · All Team Members · Kharif 2026"), { shown: "MP · Kharif 2026", requested: "MP · All Team Members · Kharif 2026" });
assert.deepEqual(selectionChange("MP · Kharif 2026", "MP · Kharif 2026"), { shown: "MP · Kharif 2026", requested: "MP · Kharif 2026" });
console.log("stale-data: ok");
