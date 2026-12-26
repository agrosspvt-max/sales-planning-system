import assert from "node:assert/strict";
import { booksYear, firstTallyMonth, lastTallyMonth, tallyYear } from "./company-year";

// Production: the approved company year, whatever the date is.
delete process.env.APP_ENV; delete process.env.NEXT_PUBLIC_TESTING_SITE;
for (const day of ["2026-03-31", "2026-12-26", "2027-03-31", "2027-04-01", "2030-06-15"]) {
  assert.deepEqual(tallyYear(day), { from: "2026-04-01", to: "2027-03-31" });
  assert.deepEqual(booksYear(day), { from: "2026-04-01", to: "2027-03-31" });
}
assert.equal(lastTallyMonth("2027-06-01"), "2027-03");
assert.equal(lastTallyMonth("2026-12-26"), "2026-12");
assert.equal(firstTallyMonth("2029-01-01"), "2026-04");

// Testing Workspace: follows the date. From April to September the year before is still readable, for the season's history.
process.env.APP_ENV = "testing";
assert.deepEqual(tallyYear("2027-03-31"), { from: "2026-04-01", to: "2027-03-31" });
assert.deepEqual(tallyYear("2027-04-01"), { from: "2026-04-01", to: "2028-03-31" });
assert.deepEqual(tallyYear("2027-10-01"), { from: "2027-04-01", to: "2028-03-31" });
assert.deepEqual(booksYear("2027-04-01"), { from: "2027-04-01", to: "2028-03-31" });
assert.deepEqual(booksYear("2028-02-29"), { from: "2027-04-01", to: "2028-03-31" });
assert.equal(lastTallyMonth("2027-06-10"), "2027-06");
console.log("Tally company year checks passed.");
