import assert from "node:assert/strict";
import { currentFirst } from "./periods";

const season = (name: string, startYear: number, startMonth: number) => ({ name, year: startYear, startYear, startMonth });
const all = [season("Kharif 27", 2027, 4), season("Rabi 26", 2026, 10), season("Kharif 26", 2026, 4), season("Rabi 27", 2027, 10)];
const names = (today: string) => currentFirst(all, today).map((s) => s.name);
assert.deepEqual(names("2026-12-26"), ["Rabi 26", "Kharif 26", "Kharif 27", "Rabi 27"]);
assert.deepEqual(names("2027-03-31"), ["Rabi 26", "Kharif 26", "Kharif 27", "Rabi 27"]);
assert.deepEqual(names("2027-04-01"), ["Kharif 27", "Rabi 26", "Kharif 26", "Rabi 27"]);
assert.deepEqual(names("2027-10-01")[0], "Rabi 27");
console.log("Testing season order checks passed.");
