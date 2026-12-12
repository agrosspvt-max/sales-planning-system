/** Daily task reschedule limit (Auto Task Management → Daily Task): pure rules + the Daily Report date-rule wiring. */
import assert from "node:assert/strict";
import { DEFAULT_LABELS } from "@/features/labels/labels";
import { apiPermission } from "@/features/accounts/route-permissions";
import { currentBusinessDate } from "@/lib/daily-work";
import { TestApiError, testLoader } from "@/features/dealer-tags/test-loader";
import {
  addDaysIso, cleanLimitDays, emptyRescheduleLimits, hasAnyRescheduleLimit, limitAppliesTo, parseRescheduleLimits, resolveRescheduleLimit,
  type DailyRescheduleLimits,
} from "./reschedule-limits";

const plain = <T,>(v: T): T => JSON.parse(JSON.stringify(v));

/* ---------------- pure ---------------- */
assert.equal(cleanLimitDays(3), 3);
assert.equal(cleanLimitDays("7"), 7);
for (const bad of [0, 91, 2.5, "", " ", "x", null, undefined, -1]) assert.equal(cleanLimitDays(bad), null, `invalid ${String(bad)}`);

assert.deepEqual(plain(parseRescheduleLimits(null)), plain(emptyRescheduleLimits()));
assert.deepEqual(plain(parseRescheduleLimits("{not json")), plain(emptyRescheduleLimits()), "malformed setting = no limit (never blocks by accident)");
const stored = parseRescheduleLimits(JSON.stringify({ SALES: { default: 5, states: { mp: 0, up: 4 }, officers: { so1: "2" } }, RECOVERY: { default: null, states: { mp: 3 }, officers: {} }, OTHER: { default: 1 } }));
assert.deepEqual(plain(stored), { SALES: { default: 5, states: { up: 4 }, officers: { so1: 2 } }, RECOVERY: { default: null, states: { mp: 3 }, officers: {} } }, "invalid values dropped, unknown sections ignored");
assert.equal(hasAnyRescheduleLimit(emptyRescheduleLimits()), false);
assert.equal(hasAnyRescheduleLimit(stored), true);

const limits: DailyRescheduleLimits = { SALES: { default: 5, states: { mp: 4 }, officers: { so1: 2 } }, RECOVERY: { default: null, states: { mp: 3 }, officers: { so2: 6 } } };
assert.deepEqual(resolveRescheduleLimit(limits, "SALES", "so1", "mp"), { days: 2, source: "OFFICER" }, "officer wins over state and section");
assert.deepEqual(resolveRescheduleLimit(limits, "SALES", "so3", "mp"), { days: 4, source: "STATE" }, "state wins over section");
assert.deepEqual(resolveRescheduleLimit(limits, "SALES", "so3", "up"), { days: 5, source: "SECTION" }, "section default otherwise");
assert.deepEqual(resolveRescheduleLimit(limits, "RECOVERY", "so3", "up"), null, "nothing set = no limit");
assert.deepEqual(resolveRescheduleLimit(limits, "RECOVERY", "so2", null), { days: 6, source: "OFFICER" });
assert.equal(resolveRescheduleLimit(limits, "APPOINTMENT", "so1", "mp"), null, "other sections are never limited");
assert.equal(limitAppliesTo("SALES", "MANUAL_ROW"), true);
assert.equal(limitAppliesTo("RECOVERY", "CALENDAR_ENTRY"), true);
for (const auto of ["BILLING_EXCEPTION", "CN_PAYMENT", "CN_LEGACY"] as const) assert.equal(limitAppliesTo("RECOVERY", auto), false, `${auto} keeps its own rules`);
assert.equal(limitAppliesTo("APPOINTMENT", "MANUAL_ROW"), false);
assert.equal(addDaysIso("2026-12-29", 5), "2027-01-03");

assert.deepEqual(apiPermission("/api/auto-tasks/daily-limits", "GET"), ["autoTaskManagement", "read"]);
assert.deepEqual(apiPermission("/api/auto-tasks/daily-limits", "PUT"), ["autoTaskManagement", "update"], "saving limits needs Update");
console.log("reschedule-limits: pure rules PASS");

/* ---------------- Daily Report date rules ---------------- */
let setting: string | null = null;
const queries: string[] = [];
const db = {
  $queryRaw: async (q: { sql: string }) => {
    queries.push(q.sql);
    if (q.sql.includes('"SystemSetting"')) return setting == null ? [] : [{ value: setting }];
    if (q.sql.includes('FROM "User"')) return [{ id: "so1", groupId: "mp" }, { id: "so3", groupId: "mp" }, { id: "so4", groupId: "up" }];
    return [];
  },
};
const load = testLoader({
  "@/lib/http": { ApiError: TestApiError },
  "@/features/tasks/task-history.server": { recordTaskReschedules: async () => undefined },
});
const outcome = load<typeof import("./task-outcome.server")>("src/features/daily-work/task-outcome.server.ts");
const today = currentBusinessDate();
const unit = (unitId: string, officerId: string, section = "RECOVERY", unitType: "MANUAL_ROW" | "CALENDAR_ENTRY" | "BILLING_EXCEPTION" = "MANUAL_ROW") => ({ unitType, unitId, section, officerId });

(async () => {
  // No setting: no extra statement beyond the one setting read, no rule.
  let rules = await outcome.dateRules(db as never, [unit("r1", "so1")]);
  assert.equal(rules.size, 0, "no limit configured = no rule");
  assert.equal(queries.filter((q) => q.includes('"User"')).length, 0);

  setting = JSON.stringify({ SALES: { default: 5, states: {}, officers: {} }, RECOVERY: { default: 10, states: { mp: 3 }, officers: { so1: 2 } } });
  queries.length = 0;
  rules = await outcome.dateRules(db as never, [unit("r1", "so1"), unit("r2", "so3"), unit("r3", "so4"), unit("s1", "so4", "SALES", "CALENDAR_ENTRY"), unit("b1", "so1", "RECOVERY", "BILLING_EXCEPTION"), unit("a1", "so1", "APPOINTMENT")]);
  assert.equal(queries.length, 2, "one setting read + one officer-state read for the whole request");
  assert.deepEqual(plain(rules.get("MANUAL_ROW:r1")), { noSunday: false, maxDate: addDaysIso(today, 2), limitDays: 2, limitMaxDate: addDaysIso(today, 2) }, "officer setting");
  assert.equal(rules.get("MANUAL_ROW:r2")?.limitDays, 3, "state setting");
  assert.equal(rules.get("MANUAL_ROW:r3")?.limitDays, 10, "section default");
  assert.equal(rules.get("CALENDAR_ENTRY:s1")?.limitDays, 5, "Sales section default");
  assert.equal(rules.has("BILLING_EXCEPTION:b1"), false, "Billing Exception tasks are not limited");
  assert.equal(rules.has("MANUAL_ROW:a1"), false, "other sections are not limited");

  const r1 = rules.get("MANUAL_ROW:r1")!;
  assert.equal(outcome.dateRuleError(r1, addDaysIso(today, 2)), null, "the last allowed day is fine");
  assert.equal(outcome.dateRuleError(r1, addDaysIso(today, 3)), "date_limit", "one day past the limit is refused");
  const L = DEFAULT_LABELS as Record<string, string>;
  const [y, m, d] = addDaysIso(today, 2).split("-");
  assert.equal(outcome.outcomeMessage(L, "date_limit", r1), `You can reschedule this task at most 2 days ahead (not after ${d}/${m}/${y}).`);
  assert.ok(L["daily_work.outcome.date_limit_help"]!.includes("{days}"));

  // No state-wise settings: officers' states are not read.
  setting = JSON.stringify({ SALES: { default: null, states: {}, officers: {} }, RECOVERY: { default: 4, states: {}, officers: {} } });
  queries.length = 0;
  rules = await outcome.dateRules(db as never, [unit("r1", "so1")]);
  assert.equal(queries.length, 1, "no officer lookup without state-wise limits");
  assert.equal(rules.get("MANUAL_ROW:r1")?.limitDays, 4);

  // Units without section / officer (legacy callers) are untouched.
  queries.length = 0;
  rules = await outcome.dateRules(db as never, [{ unitType: "MANUAL_ROW", unitId: "x" }]);
  assert.equal(rules.size, 0);
  assert.equal(queries.length, 0, "nothing to limit = no statement");
  console.log("reschedule-limits: Daily Report date rules PASS");
})().catch((e) => { console.error(e); process.exit(1); });
