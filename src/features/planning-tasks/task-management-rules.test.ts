import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DEFAULT_LABELS, labelMeta } from "@/features/labels/labels";

const read = (p: string) => readFileSync(p, "utf8");

/* ---- Task cancellation keeps the task, never overwrites its details, and stops it everywhere active ---- */
const migration = read("prisma/migrations/20261222000000_task_cancellation/migration.sql");
assert.ok(/ALTER TABLE "CalendarEntry"/.test(migration) && /ALTER TABLE "PlanningTask"/.test(migration), "both task tables gain cancellation columns");
assert.ok(!/DROP|DELETE|UPDATE /i.test(migration), "additive migration only");
for (const col of ["cancelledAt", "cancelledById", "cancelledByName", "cancelReason"]) assert.ok(migration.includes(`"${col}"`), col);
const manual = read("src/features/planning-tasks/manual-tasks.server.ts");
assert.ok(manual.includes('cancellable: false') && /kind: "BILLING"/.test(manual), "billing tasks are listed for review but never cancellable");
assert.ok(/reason: z\.string\(\)\.trim\(\)\.min\(3/.test(manual), "a cancellation reason is required");
assert.ok(!/text:\s*(data\.)?reason/.test(manual), "the cancellation reason never replaces the task's details (text)");
const materialize = read("src/features/daily-work/calendar-task-materialization.server.ts");
assert.equal((materialize.match(/"cancelledAt" IS NULL/g) ?? []).length >= 2, true, "a cancelled task is never placed into Daily Work");
const analysis = read("src/features/tasks/task-analysis.server.ts");
assert.ok(analysis.includes('ce."cancelledAt" IS NOT NULL') && analysis.includes("'CANCELLED'"), "Performance → Tasks shows cancelled tasks as cancelled");

/* ---- Auto Task Management: three clearly named tabs, and the send date reads "Date [n] of the month" ---- */
assert.equal(DEFAULT_LABELS["task_mgmt.tab.planning"], "Planning Tasks");
assert.equal(DEFAULT_LABELS["task_mgmt.tab.manual"], "Manual Tasks");
assert.equal(DEFAULT_LABELS["task_mgmt.tab.rescheduling"], "Daily Task Rescheduling");
assert.ok(/how far ahead/i.test(DEFAULT_LABELS["task_mgmt.tab.rescheduling_help"]), "Rescheduling explains its limit");
assert.equal(DEFAULT_LABELS["task_mgmt.schedule.date_prefix"], "Date");
assert.equal(DEFAULT_LABELS["task_mgmt.schedule.date_suffix"], "of the month");
const atm = read("src/features/planning-tasks/auto-task-management-page.tsx");
assert.ok(/\{datePrefix\}\s*\n?\s*<Input/.test(atm) && atm.indexOf("{dateSuffix}") > atm.indexOf("{datePrefix}"), "Date [input] of the month, in that order");

/* ---- Sales Planning: Create New Plan → Additional Plan → View Plans on every screen ---- */
const sp = read("src/features/planning/sales-planning.tsx");
const order = ["create", "additional", "view"].map((k) => sp.indexOf(`data-sales-nav="${k}"`));
assert.ok(order.every((i) => i > 0) && order[0] < order[1] && order[1] < order[2], "nav order Create → Additional → View");
assert.ok(read("src/features/planning/additional-plan-page.tsx").includes("<PillNavLinks additional"), "Additional Plan uses the same nav");
assert.equal(DEFAULT_LABELS["sales_planning.create.choose_title"], "Monthly Plan or Seasonal Plan?");

/* ---- Manual Tasks → Day's Work: one date at a time, by Daily Work section, with a Daily Plan | Daily Report flip ---- */
const tab = read("src/features/planning-tasks/manual-tasks-tab.tsx");
const day = read("src/features/planning-tasks/officer-day-tasks.tsx") + read("src/features/planning-tasks/officer-day-rows.ts");
assert.ok(/DAY_SECTIONS[^\n]*\["SALES", "RECOVERY", "APPOINTMENT", "VISITS", "OTHERS", "PLANNING"\]/.test(day), "sections in Daily Work order");
assert.ok(day.includes("tasks.filter((t) => t.date === day)"), "only the selected date's tasks are listed");
assert.ok(day.includes("/api/daily-work/review?officerId="), "the submitted plan / report of that date comes from the existing Performance → View source");
assert.ok(day.includes("data-day-flip") && day.includes("e.status === 409"), "Daily Plan | Daily Report flip; nothing submitted is not an error");
assert.ok(day.includes("data-other-dates"), "other dates with open tasks stay reachable");
assert.ok(/AssignForm options=\{o\} officerId=\{officerId\} date=\{day\}/.test(tab), "one date drives assigning and reviewing");

/* ---- Every new label sits in a named module of the Labels page ---- */
for (const key of Object.keys(DEFAULT_LABELS).filter((k) => k.startsWith("task_mgmt.") || k.startsWith("tab_help.") || k.startsWith("sales_planning.create.") || k.startsWith("sales_planning.additional.summary.") || k.startsWith("sales_planning.additional.view."))) {
  assert.notEqual(labelMeta(key as keyof typeof DEFAULT_LABELS).module, "Other", key);
}
console.log("task-management-rules ok");
