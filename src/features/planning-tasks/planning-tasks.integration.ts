/** Run with PLANNING_TASK_TEST_URL pointed at an empty, migrated local planning_task_test database. */
import assert from "node:assert/strict";
import { PrismaClient, Role } from "@prisma/client";
import { TestApiError, testLoader } from "@/features/dealer-tags/test-loader";
import type { AuthContext } from "@/lib/http";

const url = process.env.PLANNING_TASK_TEST_URL;
if (!url || !["localhost", "127.0.0.1"].includes(new URL(url).hostname) || new URL(url).pathname !== "/planning_task_test")
  throw new Error("A disposable local planning_task_test database is required.");
const prisma = new PrismaClient({ datasources: { db: { url } } });
const load = testLoader({
  "@/lib/prisma": { prisma },
  "@/lib/http": { ApiError: TestApiError },
  "@/lib/audit": { writeAudit: async () => {} },
  "@/lib/feature-flags": { isPartyPlanningEnabled: () => false },
});
const svc = load<typeof import("./service.server")>("src/features/planning-tasks/service.server.ts");
const context = (userId: string, role: Role) => ({ userId, role, username: userId, groupId: null } as AuthContext);

async function main() {
  const admin = await prisma.user.create({ data: { username: "task-test-admin", name: "Admin", passwordHash: "test", role: Role.SUPER_ADMIN } });
  const officer = await prisma.user.create({ data: { username: "task-test-officer", name: "Officer", passwordHash: "test", role: Role.SALES_OFFICER } });
  const season = await prisma.season.create({ data: { name: "Task audit", year: 2026, startMonth: 11, startYear: 2026 } });
  const [nov, dec] = await Promise.all([11, 12].map((calendarMonth, index) => prisma.seasonMonth.create({
    data: { seasonId: season.id, calendarMonth, calendarYear: 2026, order: index + 1, name: String(calendarMonth) },
  })));
  const [oldPlan, currentPlan] = await Promise.all([nov, dec].map((month) => prisma.recoveryPlan.create({
    data: { seasonId: season.id, seasonMonthId: month.id, officerId: officer.id, cutoffDate: new Date("2026-11-30") },
  })));
  const adminContext = context(admin.id, Role.SUPER_ADMIN);
  const officerContext = context(officer.id, Role.SALES_OFFICER);
  svc.planningTaskClock.now = () => new Date("2026-12-13T06:00:00Z");
  const items = [nov, dec].map((month) => ({ officerId: officer.id, planKey: "MONTHLY_RECOVERY:" + month.id }));
  const sends = await Promise.all([items, [...items].reverse()].map((batch) =>
    svc.sendPlanningTasks(adminContext, { items: batch, taskDate: "2026-12-13" }),
  ));
  assert.equal(sends.reduce((sum, result) => sum + result.sent, 0), 2, "overlapping sends create one open task per plan");
  await prisma.recoveryPlan.update({ where: { id: currentPlan.id }, data: { status: "APPROVED" } });
  await prisma.seasonMonth.update({ where: { id: oldPlan.seasonMonthId }, data: { status: "CLOSED" } });
  await svc.reconcilePlanningTasks(prisma, [officer.id]);
  const resolved = await prisma.planningTask.findMany({ where: { officerId: officer.id } });
  assert.equal(resolved.find((task) => task.planKey === items[0].planKey)?.status, "UNAVAILABLE");
  assert.equal(resolved.find((task) => task.planKey === items[1].planKey)?.status, "COMPLETED");
  const weekly = { officerId: officer.id, planKey: "WEEKLY_RECOVERY:" + currentPlan.id + ":2" };
  assert.equal((await svc.sendPlanningTasks(adminContext, { items: [weekly], taskDate: "2026-12-13" })).sent, 1);
  svc.planningTaskClock.now = () => new Date("2026-12-15T06:00:00Z");
  assert.equal((await svc.listMyPlanningTasks(officerContext)).due[0]?.needsUnlock, true);
  assert.equal(await svc.openDuePlanningTaskCount(prisma, officer.id, "2026-12-15"), 0);
  await prisma.recoveryWeekLock.create({ data: { recoveryPlanId: currentPlan.id, weekNo: 2, locked: false } });
  assert.equal(await svc.openDuePlanningTaskCount(prisma, officer.id, "2026-12-15"), 1);
  // The 7th must target Week 2 even though it is still Week 1.
  const nextSeason = await prisma.season.create({ data: { name: "Next schedule", year: 2027, startMonth: 1, startYear: 2027 } });
  const nextMonth = await prisma.seasonMonth.create({ data: { seasonId: nextSeason.id, calendarMonth: 1, calendarYear: 2027, order: 1, name: "January" } });
  const next = await prisma.recoveryPlan.create({ data: {
    seasonId: nextSeason.id, seasonMonthId: nextMonth.id, officerId: officer.id,
    cutoffDate: new Date("2026-12-31"), status: "APPROVED",
  } });
  svc.planningTaskClock.now = () => new Date("2027-01-07T01:30:00Z");
  const sameDay = await Promise.all([svc.runAutomaticPlanningTasks(), svc.runAutomaticPlanningTasks()]);
  assert.ok(sameDay.every((run) => run.sent === 1), "retries return one saved run");
  const scheduled = await prisma.planningTask.findMany({ where: { createdById: "system" } });
  assert.equal(scheduled.length, 1);
  assert.equal(scheduled[0].planKey, "WEEKLY_RECOVERY:" + next.id + ":2");
  assert.equal(scheduled[0].taskDate.toISOString().slice(0, 10), "2027-01-07");
  const settings = await svc.getPlanningSchedule(adminContext);
  await svc.savePlanningSchedule(adminContext, { ...settings.schedule, week3: { enabled: false, day: 14 } });
  svc.planningTaskClock.now = () => new Date("2027-01-14T01:30:00Z");
  assert.equal((await svc.runAutomaticPlanningTasks()).sent, 0, "disabled schedule does not send");
  const historical = await prisma.planningTask.update({ where: { id: scheduled[0].id }, data: {
    taskDate: new Date("2027-01-12"), rescheduleCount: 2,
    rescheduleHistory: [
      { from: "2027-01-07", to: "2027-01-09", at: "2027-01-07T20:00:00Z", reason: "First move" },
      { from: "2027-01-09", to: "2027-01-12", at: "2027-01-09T05:00:00Z", reason: null },
    ],
  } });
  const performance = load<typeof import("../tasks/task-analysis.server")>("src/features/tasks/task-analysis.server.ts");
  const scope = {
    population: [{ id: officer.id, name: officer.name, role: officer.role, groupId: null, groupName: null }],
    officers: [], states: [],
  };
  const filters = performance.parseTaskFilters({ from: "2027-01-07", to: "2027-01-07", section: "PLANNING" }, "2027-01-14");
  const overview = await performance.getTaskAnalysis(scope, { ...filters, sort: performance.parseTaskFilters({ sort: "moves_desc" }, "2027-01-14").sort });
  assert.equal(overview.rows.length, 1);
  assert.equal(overview.rows[0].sourceType, "PLANNING_TASK");
  assert.equal(overview.rows[0].moves, 2);
  assert.equal(overview.rows[0].daysMoved, 5);
  const activity = await performance.getTaskActivity(scope, "2027-01-08", "2027-01-09");
  assert.equal(activity.get(officer.id + "|2027-01-08")?.reschedules, 1);
  const moved = await performance.getTaskAnalysis(scope, { ...filters, from: "2027-01-08", to: "2027-01-08", basis: "RESCHEDULED_ON", focusDate: "2027-01-09" });
  assert.equal(moved.rows.length, 1, "uses the IST date of a saved move and supports calendar focus");
  assert.equal(moved.rows[0].periodMoves, 1);
  const history = await performance.getTaskHistory(scope, "PLANNING_TASK", historical.id);
  assert.deepEqual([...history.trail], ["2027-01-07", "2027-01-09", "2027-01-12"]);
  assert.equal(history.events[0].reason, "First move");
  assert.equal(history.origin?.actorName, "Automatic schedule");
  const calendar = await performance.getRescheduleCalendar(scope, filters, "2027-01");
  assert.deepEqual({ ...calendar.days }, { "2027-01-07": 1, "2027-01-09": 1, "2027-01-12": 1 });
  await assert.rejects(performance.getTaskHistory({ ...scope, population: [] }, "PLANNING_TASK", historical.id), { status: 404 });
  console.log("Planning task PostgreSQL regression passed.");
}
main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => prisma.$disconnect());
