import assert from "node:assert/strict";
import { assertTestingConfig, isConnectorPath, isTestingApp, siteUrl, testingConfigProblem } from "./environment";
import { createHandoff, handoffSecret, readHandoff } from "./handoff";

const url = (host: string) => `postgresql://user:pass@${host}/db`;
const good = { APP_ENV: "testing", TESTING_DB_HOST: "ep-test-1.aws.neon.tech", DATABASE_URL: url("ep-test-1-pooler.aws.neon.tech"), DIRECT_URL: url("ep-test-1.aws.neon.tech"), PRODUCTION_DB_HOST: "ep-prod-9.aws.neon.tech" };

// Production has no APP_ENV: nothing here applies to it, whatever else is set.
assert.equal(isTestingApp({}), false);
assert.equal(isTestingApp({ APP_ENV: "production" }), false);
assert.doesNotThrow(() => assertTestingConfig({ DATABASE_URL: url("ep-prod-9.aws.neon.tech") }));

// The pooled and direct addresses are one database.
assert.equal(testingConfigProblem(good), null);
assert.doesNotThrow(() => assertTestingConfig(good));

// Any address that is not the named testing database stops the site.
for (const wrong of [
  { ...good, DATABASE_URL: url("ep-prod-9-pooler.aws.neon.tech") }, { ...good, DIRECT_URL: url("ep-prod-9.aws.neon.tech") }, { ...good, TESTING_DB_HOST: undefined },
  { ...good, DATABASE_URL: undefined }, { ...good, DATABASE_URL: "not an address" },
  { ...good, TESTING_DB_HOST: "ep-prod-9-pooler.aws.neon.tech", DATABASE_URL: url("ep-prod-9.aws.neon.tech"), DIRECT_URL: url("ep-prod-9.aws.neon.tech") },
]) { assert.ok(testingConfigProblem(wrong)); assert.throws(() => assertTestingConfig(wrong), /Testing Workspace stopped/); }

// The hand-off note: genuine, for two minutes only, and only with the shared secret.
const secret = "a".repeat(32), now = 1_800_000_000_000, note = createHandoff(secret, now);
assert.ok(readHandoff(note, secret, now + 60_000));
assert.equal(readHandoff(note, secret, now + 121_000), null);
assert.equal(readHandoff(note, "b".repeat(32), now), null);
assert.equal(readHandoff(`${note.slice(0, -2)}xx`, secret, now), null);
assert.equal(readHandoff(createHandoff(secret, now + 600_000), secret, now), null);
for (const bad of ["", "a", "a.b", `${note}.x`]) assert.equal(readHandoff(bad, secret, now), null);
assert.notEqual(readHandoff(note, secret, now), readHandoff(createHandoff(secret, now), secret, now));
assert.equal(handoffSecret("short"), null);
assert.equal(handoffSecret(undefined), null);

// Links between the sites, and the office connector's addresses.
assert.equal(siteUrl("https://testing.example.com/x"), "https://testing.example.com");
assert.equal(siteUrl("http://testing.example.com"), null);
assert.equal(siteUrl("javascript:alert(1)"), null);
for (const path of ["/api/tally/agent", "/api/tally/daybook-agent", "/api/tally/sales-agent", "/api/tally/ledger-agent/"]) assert.equal(isConnectorPath(path), true, path);
assert.equal(isConnectorPath("/api/tally/daybook"), false);
console.log("Testing environment and hand-off checks passed.");
