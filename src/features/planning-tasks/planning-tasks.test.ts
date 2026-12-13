/** Auto Task Management → Daily Work "Planning": which plans are pending, sending tasks, Completed / Reschedule / Abandon and the Daily Report gate. */
import assert from "node:assert/strict";
import { Role } from "@prisma/client";
import type { AuthContext } from "@/lib/http";
import { TestApiError, testLoader } from "@/features/dealer-tags/test-loader";
import { buildPendingPlans, rescheduleError, reschedulesLeft, rescheduleMaxDate, type PendingInput } from "./planning-tasks";

/* ================================ pure: pending plans ================================ */
const base = (): PendingInput => ({
  today: "2026-12-10",
  officers: [
    { id: "so", name: "Asha", role: "SALES_OFFICER", stateId: "mp", stateName: "MP" },
    { id: "rm", name: "Ravi", role: "REGIONAL_MANAGER", stateId: "up", stateName: "UP" },
  ],
  seasons: [{ id: "rabi", label: "Rabi 2026", months: [
    { id: "nov", name: "Nov", calendarYear: 2026, calendarMonth: 11 },
    { id: "dec", name: "Dec", calendarYear: 2026, calendarMonth: 12 },
    { id: "jan", name: "Jan", calendarYear: 2027, calendarMonth: 1 },
    { id: "feb", name: "Feb", calendarYear: 2027, calendarMonth: 2 },
  ] }],
  seasonPlans: [], monthlyPlans: [], recoveryPlans: [], partySeasonal: [], partyMonthly: [], partyEnabled: false,
});
const keys = (input: PendingInput) => buildPendingPlans(input).map((p) => `${p.officerId}:${p.planKey}:${p.status}`);

assert.deepEqual(keys(base()), ["so:SEASONAL_SALES:rabi:NOT_CREATED"], "no seasonal plan yet: Not created for a Sales Officer only (an RM is not expected to own one)");

{
  const i = base();
  i.seasonPlans = [{ officerId: "so", seasonId: "rabi", status: "APPROVED", isActiveVersion: true }, { officerId: "rm", seasonId: "rabi", status: "RETURNED", isActiveVersion: false }];
  i.monthlyPlans = [{ officerId: "so", seasonMonthId: "nov", status: "DRAFT" }];
  assert.deepEqual(keys(i), [
    "rm:SEASONAL_SALES:rabi:RETURNED",
    "so:MONTHLY_SALES:nov:DRAFT",
    "so:MONTHLY_SALES:dec:NOT_CREATED",
    "so:MONTHLY_SALES:jan:NOT_CREATED",
  ], "returned seasonal plan; a draft month anywhere; Not created only for the current and next month (Feb is too far ahead)");
  i.forcedKeys = new Set(["so|MONTHLY_SALES:feb"]);
  assert.ok(keys(i).includes("so:MONTHLY_SALES:feb:NOT_CREATED"), "a month with an OPEN task is still checked outside the window");
  i.monthlyPlans.push({ officerId: "so", seasonMonthId: "feb", status: "PENDING_RM" });
  assert.ok(!keys(i).some((k) => k.includes(":feb:")), "a submitted plan is no longer pending");
}

{
  const i = base();
  i.seasonPlans = [{ officerId: "so", seasonId: "rabi", status: "PENDING_ADMIN", isActiveVersion: false }];
  i.recoveryPlans = [
    { id: "rp-dec", officerId: "so", seasonMonthId: "dec", status: "APPROVED", weeklyEditEnabled: true, submittedWeeks: [1] },
    { id: "rp-nov", officerId: "so", seasonMonthId: "nov", status: "APPROVED", weeklyEditEnabled: true, submittedWeeks: [] },
    { id: "rp-jan", officerId: "rm", seasonMonthId: "jan", status: "DRAFT", weeklyEditEnabled: true, submittedWeeks: [] },
  ];
  const plans = buildPendingPlans(i);
  assert.deepEqual(plans.map((p) => `${p.officerId}:${p.planKey}:${p.status}`), [
    "so:WEEKLY_RECOVERY:rp-dec:2:DRAFT",
    "rm:MONTHLY_RECOVERY:jan:DRAFT",
  ], "the running week (10 Dec = Week 2) of the current month's approved plan; ended weeks and other months are not listed; a draft recovery plan is");
  assert.equal(plans[0]!.periodLabel, "Week 2 · December 2026");
  i.recoveryPlans[0]!.submittedWeeks.push(2);
  assert.ok(!keys(i).some((k) => k.startsWith("so:WEEKLY")), "a submitted week drops off");
  i.forcedKeys = new Set(["so|WEEKLY_RECOVERY:rp-nov:4"]);
  assert.ok(keys(i).includes("so:WEEKLY_RECOVERY:rp-nov:4:DRAFT"), "a week with an OPEN task stays pending until it is submitted");
}

{
  const i = base();
  i.seasonPlans = [{ officerId: "so", seasonId: "rabi", status: "APPROVED", isActiveVersion: true }];
  i.monthlyPlans = [{ officerId: "so", seasonMonthId: "dec", status: "APPROVED" }, { officerId: "so", seasonMonthId: "jan", status: "APPROVED" }];
  i.partySeasonal = [{ ownerId: "so", seasonId: "rabi", approvalStatus: "DRAFT" }, { ownerId: "so", seasonId: "rabi", approvalStatus: "REJECTED" }];
  i.partyMonthly = [{ ownerId: "rm", seasonMonthId: "dec", approvalStatus: "DRAFT" }];
  assert.deepEqual(keys(i), [], "Party Planning is ignored while it is switched off");
  i.partyEnabled = true;
  assert.deepEqual(keys(i), ["so:PARTY_SEASONAL:rabi:RETURNED", "rm:PARTY_MONTHLY:dec:DRAFT"], "a rejected party entry counts as Returned");
}

/* ================================ pure: reschedule limits ================================ */
const task = { taskDate: "2026-12-10", rescheduleCount: 0, maxReschedules: 2, maxRescheduleDays: 5 };
assert.equal(rescheduleMaxDate(task, "2026-12-10"), "2026-12-15");
assert.equal(rescheduleError(task, "2026-12-15", "2026-12-10"), null, "up to the day limit");
assert.match(rescheduleError(task, "2026-12-16", "2026-12-10")!, /up to 5 days ahead \(until 15-12-2026\)/);
assert.match(rescheduleError(task, "2026-12-10", "2026-12-10")!, /after today/);
assert.equal(reschedulesLeft({ ...task, rescheduleCount: 2 }), 0);
assert.match(rescheduleError({ ...task, rescheduleCount: 2 }, "2026-12-11", "2026-12-10")!, /already been rescheduled 2 times/);
assert.match(rescheduleError({ ...task, maxReschedules: 0 }, "2026-12-11", "2026-12-10")!, /cannot be rescheduled/);

/* ================================ service (fake database) ================================ */
type Task = Record<string, unknown> & { id: string; officerId: string; planKey: string; status: string; taskDate: Date; rescheduleCount: number };
const tasks: Task[] = [];
const settings = new Map<string, string>();
const audits: string[] = [];
const state = base();
state.seasonPlans = [{ officerId: "so", seasonId: "rabi", status: "APPROVED", isActiveVersion: true }];
state.monthlyPlans = [{ officerId: "so", seasonMonthId: "dec", status: "DRAFT" }, { officerId: "so", seasonMonthId: "jan", status: "APPROVED" }];
state.recoveryPlans = [{ id: "rp-dec", officerId: "so", seasonMonthId: "dec", status: "RETURNED", weeklyEditEnabled: true, submittedWeeks: [] }];

type Where = Record<string, unknown>;
const matches = (t: Task, w: Where = {}): boolean => Object.entries(w).every(([k, v]) => {
  if (k === "OR") return (v as Where[]).some((x) => matches(t, x));
  if (v && typeof v === "object" && !(v instanceof Date)) {
    const o = v as { in?: unknown[]; lte?: Date };
    if (o.in) return o.in.includes(t[k]);
    if (o.lte) return (t[k] as Date).getTime() <= o.lte.getTime();
  }
  return t[k] === v;
});
let seq = 0;
let periodClosed = false;
const lockKeys: string[] = [];
const weekLocks: { weekNo: number; locked: boolean }[] = [];

const db = {
  season: { findMany: async ({ where }: { where: { status?: string } }) => periodClosed && where.status ? [] : state.seasons.map((s) => ({ id: s.id, name: "Rabi", year: 2026, months: s.months })) },
  user: {
    findMany: async ({ where }: { where: { id?: { in: string[] } } }) => state.officers.filter((o) => !where.id || where.id.in.includes(o.id)).map((o) => ({ id: o.id, name: o.name, role: o.role, group: o.stateId ? { id: o.stateId, name: o.stateName } : null })),
    findUnique: async () => ({ name: "Admin One" }),
  },
  seasonPlan: { findMany: async () => state.seasonPlans },
  monthlyPlan: { findMany: async () => state.monthlyPlans },
  recoveryPlan: { findMany: async () => state.recoveryPlans.map((r) => ({ ...r, weekLocks, cutoffDate: new Date("2026-11-30"), season: { startMonth: 12, startYear: 2026 }, seasonMonth: { order: 1, calendarMonth: 12, calendarYear: 2026 }, weekSubmissions: r.submittedWeeks.map((weekNo) => ({ weekNo })) })) },
  seasonalPlan: { findMany: async () => [] },
  partyMonthlyPlan: { findMany: async () => [] },
  userGroup: { findMany: async () => [{ id: "mp", name: "MP" }, { id: "up", name: "UP" }] },
  systemSetting: {
    findMany: async () => [...settings].map(([key, value]) => ({ key, value })),
    upsert: async ({ where, update }: { where: { key: string }; update: { value: string } }) => { settings.set(where.key, update.value); },
  },
  planningTask: {
    findMany: async ({ where }: { where?: Where } = {}) => tasks.filter((t) => matches(t, where)),
    findFirst: async ({ where }: { where: Where }) => tasks.find((t) => matches(t, where)) ?? null,
    findUniqueOrThrow: async ({ where }: { where: { id: string } }) => { const t = tasks.find((x) => x.id === where.id); if (!t) throw new Error("missing"); return { ...t }; },
    count: async ({ where }: { where: Where }) => tasks.filter((t) => matches(t, where)).length,
    create: async ({ data }: { data: Record<string, unknown> }) => { const t = { id: `t${++seq}`, status: "OPEN", rescheduleCount: 0, rescheduleHistory: [], createdAt: new Date(), completedAt: null, completedBy: null, abandonedAt: null, abandonedByName: null, abandonReason: null, ...data } as unknown as Task; tasks.push(t); return t; },
    update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
      const t = tasks.find((x) => x.id === where.id)!;
      for (const [k, v] of Object.entries(data)) t[k] = v && typeof v === "object" && "increment" in (v as object) ? (t[k] as number) + (v as { increment: number }).increment : v;
      return { ...t };
    },
    updateMany: async ({ where, data }: { where: Where; data: Record<string, unknown> }) => { const hit = tasks.filter((t) => matches(t, where)); hit.forEach((t) => Object.assign(t, data)); return { count: hit.length }; },
  },
  $executeRaw: async (sql: { values: string[] }) => { lockKeys.push(sql.values[0]); return 0; },
  $queryRaw: async (sql: { values: unknown[] }) => tasks.filter((t) => t.id === sql.values[0]).map((t) => ({ id: t.id })),
};
const prisma = { ...db, $transaction: async (fn: (tx: typeof db) => unknown) => fn(db) };
const load = testLoader({
  "@/lib/prisma": { prisma },
  "@/lib/http": { ApiError: TestApiError },
  "@/lib/audit": { writeAudit: async ({ summary }: { summary: string }) => { audits.push(summary); } },
  "@/lib/feature-flags": { isPartyPlanningEnabled: () => false },
});
const service = load<typeof import("./service.server")>("src/features/planning-tasks/service.server.ts");
service.planningTaskClock.now = () => new Date("2026-12-10T06:00:00Z"); // 10 Dec 2026, 11:30 IST
const ctx = (userId: string, role: Role, permissions?: AuthContext["permissions"]): AuthContext => ({ userId, username: userId, role, groupId: null, permissions } as AuthContext);
const admin = ctx("admin", Role.SUPER_ADMIN), so = ctx("so", Role.SALES_OFFICER), rm = ctx("rm", Role.REGIONAL_MANAGER);
const rejects = async (p: Promise<unknown>, status: number, text: RegExp, message: string) => {
  await assert.rejects(p, (e: TestApiError) => e.status === status && text.test(e.message), message);
};

(async () => {
  // Permissions
  await rejects(service.getAutoTaskBoard(so), 403, /Admin/, "a Sales Officer cannot open Auto Task Management");
  await rejects(service.sendPlanningTasks(ctx("ca", Role.CUSTOM_ADMIN, { autoTaskManagement: ["read"] }), { items: [{ officerId: "so", planKey: "MONTHLY_SALES:dec" }], taskDate: "2026-12-10" }), 403, /Admin/, "read-only custom admin cannot send");

  // Board
  const board = await service.getAutoTaskBoard(admin);
  assert.deepEqual([...board.rows.map((r) => `${r.officerId}:${r.planKey}:${r.status}`)], ["so:MONTHLY_SALES:dec:DRAFT", "so:MONTHLY_RECOVERY:dec:RETURNED"]);
  assert.deepEqual({ ...board.limits }, { maxRescheduleDays: 7, maxReschedules: 3 }, "default reschedule limit");

  // Settings
  await rejects(service.savePlanningTaskSettings(admin, { maxRescheduleDays: 0, maxReschedules: 2 }), 422, /days must be/, "limits are validated");
  await service.savePlanningTaskSettings(admin, { maxRescheduleDays: 3, maxReschedules: 1 });
  assert.deepEqual({ ...(await service.getRescheduleLimits()) }, { maxRescheduleDays: 3, maxReschedules: 1 });

  // Send
  await rejects(service.sendPlanningTasks(admin, { items: [{ officerId: "so", planKey: "MONTHLY_SALES:dec" }], taskDate: "2026-12-09" }), 422, /today or a future date/, "no past task dates");
  const sent = await service.sendPlanningTasks(admin, { items: [
    { officerId: "so", planKey: "MONTHLY_SALES:dec" }, { officerId: "so", planKey: "MONTHLY_RECOVERY:dec" }, { officerId: "so", planKey: "MONTHLY_SALES:jan" },
  ], taskDate: "2026-12-10" });
  assert.equal(sent.sent, 2);
  assert.deepEqual(lockKeys.slice(-3), [...lockKeys.slice(-3)].sort(), "overlapping batches acquire locks in a consistent order");
  assert.deepEqual([...sent.skipped.map((s) => s.reason)], ["No longer pending"], "an approved plan is not sent");
  const salesTask = tasks.find((t) => t.planKey === "MONTHLY_SALES:dec")!;
  assert.equal(salesTask.title, "Monthly Sales Plan for December 2026 is pending");
  assert.equal(salesTask.maxRescheduleDays, 3, "the Admin default is snapshotted on the task");
  const again = await service.sendPlanningTasks(admin, { items: [{ officerId: "so", planKey: "MONTHLY_SALES:dec" }], taskDate: "2026-12-12", maxRescheduleDays: 10, maxReschedules: 5 });
  assert.equal(again.sent, 0);
  assert.match(again.skipped[0]!.reason, /already open \(10-12-2026\)/, "one open task per plan");
  const board2 = await service.getAutoTaskBoard(admin);
  assert.equal(board2.rows.find((r) => r.planKey === "MONTHLY_SALES:dec")!.openTask!.taskDate, "2026-12-10");

  // Officer list + Daily Report gate
  const mine = await service.listMyPlanningTasks(so, "2026-12-10");
  assert.equal(mine.due.length, 2);
  assert.equal(mine.due[0]!.reschedulesLeft, 1);
  assert.equal(await service.openDuePlanningTaskCount(prisma as never, "so", "2026-12-10"), 2, "both block today's Daily Report");
  await rejects(service.listMyPlanningTasks(admin), 403, /Sales Officer/, "an Admin has no planning tasks of their own");

  // Completed while still in Draft → the "submit it first" pop-up message
  await rejects(service.completeMyPlanningTask(so, salesTask.id), 409, /Please submit the Monthly Sales Plan for December 2026 first — it is still in Draft/, "cannot complete a draft plan");
  await rejects(service.completeMyPlanningTask(rm, salesTask.id), 403, /someone else/, "only the owner acts on a task");
  state.monthlyPlans[0]!.status = "PENDING_RM"; // the SO submits it
  const done = await service.completeMyPlanningTask(so, salesTask.id);
  assert.equal(done.status, "COMPLETED");
  assert.equal(salesTask.completedBy, "OFFICER");

  // Reschedule within the task's limit (3 days, 1 time)
  const recTask = tasks.find((t) => t.planKey === "MONTHLY_RECOVERY:dec")!;
  await rejects(service.rescheduleMyPlanningTask(so, recTask.id, { date: "2026-12-14" }), 422, /up to 3 days ahead \(until 13-12-2026\)/, "day limit");
  await service.rescheduleMyPlanningTask(so, recTask.id, { date: "2026-12-13", reason: "Aging not final" });
  assert.equal((recTask.taskDate as Date).toISOString().slice(0, 10), "2026-12-13");
  assert.equal(recTask.rescheduleCount, 1);
  assert.deepEqual([...(recTask.rescheduleHistory as { from: string; to: string }[]).map((h) => `${h.from}>${h.to}`)], ["2026-12-10>2026-12-13"]);
  assert.equal(await service.openDuePlanningTaskCount(prisma as never, "so", "2026-12-10"), 0, "a rescheduled task no longer blocks today's report");
  assert.equal((await service.listMyPlanningTasks(so, "2026-12-10")).upcoming, 1);
  await rejects(service.rescheduleMyPlanningTask(so, recTask.id, { date: "2026-12-12" }), 409, /scheduled for 13-12-2026/, "a future task cannot be acted on yet");
  service.planningTaskClock.now = () => new Date("2026-12-13T06:00:00Z");
  await rejects(service.rescheduleMyPlanningTask(so, recTask.id, { date: "2026-12-14" }), 422, /already been rescheduled 1 time /, "times limit");

  // Abandon: owner needs a reason
  await rejects(service.abandonMyPlanningTask(so, recTask.id, { reason: "" }), 422, /reason/, "owner abandon needs a reason");
  await service.abandonMyPlanningTask(so, recTask.id, { reason: "Plan handled offline" });
  assert.equal(recTask.status, "ABANDONED");
  assert.equal(recTask.abandonReason, "Plan handled offline");
  const board3 = await service.getAutoTaskBoard(admin);
  const recRow = board3.rows.find((r) => r.planKey === "MONTHLY_RECOVERY:dec")!;
  assert.equal(recRow.openTask, null);
  assert.equal(recRow.lastTask!.abandonedByName, "Admin One", "the abandoned task is shown and the plan can be sent again");

  // Admin abandon (reason optional) and auto-complete when the plan is submitted on its own
  await service.sendPlanningTasks(admin, { items: [{ officerId: "so", planKey: "MONTHLY_RECOVERY:dec" }], taskDate: "2026-12-13" });
  const resent = tasks.filter((t) => t.planKey === "MONTHLY_RECOVERY:dec").at(-1)!;
  await service.adminAbandonPlanningTask(admin, resent.id, {});
  assert.equal(resent.status, "ABANDONED");
  await rejects(service.adminAbandonPlanningTask(admin, resent.id, {}), 409, /Only an open/, "already closed");
  await service.sendPlanningTasks(admin, { items: [{ officerId: "so", planKey: "MONTHLY_RECOVERY:dec" }], taskDate: "2026-12-13" });
  const third = tasks.filter((t) => t.planKey === "MONTHLY_RECOVERY:dec").at(-1)!;
  state.recoveryPlans[0]!.status = "PENDING_RM";
  assert.equal(await service.openDuePlanningTaskCount(prisma as never, "so", "2026-12-13"), 0, "submitting the plan closes its task");
  assert.equal(third.status, "COMPLETED");
  assert.equal(third.completedBy, "AUTO");
  assert.ok(audits.some((a) => /Sent 2 planning tasks for 10-12-2026/.test(a)));
  state.recoveryPlans[0]!.status = "APPROVED";
  const weeklyKey = "WEEKLY_RECOVERY:rp-dec:2";
  assert.equal((await service.sendPlanningTasks(admin, {
    items: [{ officerId: "so", planKey: weeklyKey }], taskDate: "2026-12-13",
  })).sent, 1);
  service.planningTaskClock.now = () => new Date("2026-12-15T06:00:00Z");
  assert.equal((await service.listMyPlanningTasks(so)).due[0]?.needsUnlock, true);
  assert.equal(await service.openDuePlanningTaskCount(prisma as never, "so", "2026-12-15"), 0);
  weekLocks.push({ weekNo: 2, locked: false });
  assert.equal(await service.openDuePlanningTaskCount(prisma as never, "so", "2026-12-15"), 1);
  periodClosed = true;
  await service.reconcilePlanningTasks(prisma as never);
  const closed = tasks.find((t) => t.planKey === weeklyKey)!;
  assert.equal(closed.status, "UNAVAILABLE");
  assert.equal(closed.completedAt, null);
  assert.match(String(closed.abandonReason), /period closed/);
  console.log("planning-tasks.test: ok");
})().catch((e) => { console.error(e); process.exit(1); });
