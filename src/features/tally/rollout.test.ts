import assert from "node:assert/strict";
import {
  DAYBOOK_DISABLED_MESSAGE, SALES_DISABLED_MESSAGE, daybookSyncEnabled, dealerAuditEnabled, missingSalesLedgerAsZeroEnabled,
  salesCompanyActualsEnabled, salesSyncEnabled, tallyDatabaseVerified,
} from "./rollout";

// Every Tally switch needs the verified database: TALLY_SYNC_ENABLED and the expected host of DATABASE_URL.
const prod = {
  TALLY_SYNC_ENABLED: "true",
  TALLY_EXPECTED_DB_HOST: "prod-db.example",
  DATABASE_URL: "postgresql://user:example@prod-db-pooler.example/db",
  TALLY_DAYBOOK_SYNC_ENABLED: "true",
  TALLY_SALES_SYNC_ENABLED: "true",
};
assert.equal(tallyDatabaseVerified(prod), true, "the -pooler host counts as the expected host");
for (const change of [{ TALLY_SYNC_ENABLED: "false" }, { TALLY_EXPECTED_DB_HOST: "other.example" }, { TALLY_EXPECTED_DB_HOST: undefined }, { DATABASE_URL: "not a url" }]) {
  const env = { ...prod, ...change };
  assert.equal(tallyDatabaseVerified(env), false);
  assert.equal(daybookSyncEnabled(env), false);
  assert.equal(salesSyncEnabled(env), false);
  assert.equal(dealerAuditEnabled(env), false);
}
assert.deepEqual([daybookSyncEnabled(prod), salesSyncEnabled(prod), dealerAuditEnabled(prod)], [true, true, true]);
// Each stage has its own switch; dealer reconciliation needs only the verified database.
assert.equal(salesSyncEnabled({ ...prod, TALLY_SALES_SYNC_ENABLED: undefined }), false);
assert.equal(daybookSyncEnabled({ ...prod, TALLY_SALES_SYNC_ENABLED: undefined }), true);
assert.equal(daybookSyncEnabled({ ...prod, TALLY_DAYBOOK_SYNC_ENABLED: "false" }), false);
assert.equal(salesSyncEnabled({ ...prod, TALLY_DAYBOOK_SYNC_ENABLED: "false" }), true);
assert.equal(dealerAuditEnabled({ ...prod, TALLY_DAYBOOK_SYNC_ENABLED: undefined, TALLY_SALES_SYNC_ENABLED: undefined }), true);
assert.ok(DAYBOOK_DISABLED_MESSAGE.includes("not enabled") && SALES_DISABLED_MESSAGE.includes("not enabled"));
console.log("PASS Tally production switches: verified database first, then Daybook / Sales switches; dealer reconciliation with the database only");
assert.equal(salesCompanyActualsEnabled(prod), true);
assert.equal(missingSalesLedgerAsZeroEnabled(prod), true);
assert.equal(salesCompanyActualsEnabled({ ...prod, TALLY_SALES_SYNC_ENABLED: undefined }), false);
assert.equal(missingSalesLedgerAsZeroEnabled({ ...prod, TALLY_SYNC_ENABLED: "false" }), false);
console.log("PASS Tally Sales rules (all dealers kept, missing ledger as zero) follow the Sales switch");
