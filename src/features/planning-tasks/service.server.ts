import "server-only";
import { automaticScheduleSchema, defaultAutomaticSchedule, rulesDueOn, type AutomaticRun, type AutomaticSchedule } from "./automatic-schedule";
import { Prisma, Role } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { ApiError, type AuthContext } from "@/lib/http";
import { writeAudit } from "@/lib/audit";
import { recoveryCalendar } from "@/lib/season-calendar";
import { weekAutoLocked } from "@/features/recovery/service.server";
import { inOpenPlanningPeriod } from "@/lib/open-planning-period";
import { currentBusinessDate } from "@/lib/daily-work";
import { isPartyPlanningEnabled } from "@/lib/feature-flags";
import { hasAdminPermission, isAdministrativeRole } from "@/features/accounts/permissions";
import {
  DEFAULT_RESCHEDULE_LIMITS, LIMIT_BOUNDS, PLAN_TYPES, buildPendingPlans, clampLimit, formatDmy, hasSubmittedPlan, isIsoDate, planTypeOfKey,
  rescheduleError, rescheduleMaxDate, reschedulesLeft, taskTitle,
  type PendingInput, type PendingPlan, type PendingStatus, type PlanType, type PlanningTaskStatus, type RescheduleLimits,
} from "./planning-tasks";

type Db = Prisma.TransactionClient | typeof prisma;

/** Injectable clock (tests move it). */
export const planningTaskClock = { now: () => new Date() };
const today = () => currentBusinessDate(planningTaskClock.now());

const SETTING_DAYS = "planningTasks.maxRescheduleDays";
const SETTING_TIMES = "planningTasks.maxReschedules";
const OWNER_ROLES: Role[] = [Role.SALES_OFFICER, Role.REGIONAL_MANAGER];

/* ======================================= Pending plans ======================================= */

export async function loadPendingInput(db: Db, opts: { officerIds?: string[]; forcedKeys?: ReadonlySet<string>; today?: string; includeClosed?: boolean } = {}): Promise<PendingInput> {
  const officerFilter = opts.officerIds ? { in: opts.officerIds } : undefined;
  const [seasons, officers] = await Promise.all([
    db.season.findMany({
      where: opts.includeClosed ? {} : { status: "OPEN" },
      orderBy: [{ startYear: "asc" }, { startMonth: "asc" }, { year: "asc" }, { name: "asc" }],
      select: { id: true, name: true, year: true, months: { where: opts.includeClosed ? {} : { status: "OPEN" }, orderBy: { order: "asc" }, select: { id: true, name: true, calendarYear: true, calendarMonth: true } } },
    }),
    db.user.findMany({
      where: { ...(opts.includeClosed ? {} : { isActive: true, deletedAt: null, role: { in: OWNER_ROLES } }), ...(officerFilter ? { id: officerFilter } : {}) },
      select: { id: true, name: true, role: true, group: { select: { id: true, name: true } } },
      orderBy: { name: "asc" },
    }),
  ]);
  const seasonIds = seasons.map((s) => s.id);
  const monthIds = seasons.flatMap((s) => s.months.map((m) => m.id));
  const ids = officers.map((o) => o.id);
  const partyEnabled = isPartyPlanningEnabled();
  const [seasonPlans, monthlyPlans, recoveryPlans, partySeasonal, partyMonthly] = await Promise.all([
    db.seasonPlan.findMany({ where: { seasonId: { in: seasonIds }, officerId: { in: ids }, planningType: "SEASONAL", lifecycleState: "ACTIVE" }, select: { officerId: true, seasonId: true, status: true, isActiveVersion: true } }),
    db.monthlyPlan.findMany({ where: { seasonMonthId: { in: monthIds }, officerId: { in: ids }, lifecycleState: "ACTIVE" }, select: { officerId: true, seasonMonthId: true, status: true } }),
    db.recoveryPlan.findMany({
      where: { seasonMonthId: { in: monthIds }, officerId: { in: ids }, lifecycleState: "ACTIVE" },
      select: { id: true, officerId: true, seasonMonthId: true, status: true, weeklyEditEnabled: true, weekSubmissions: { select: { weekNo: true } } },
    }),
    partyEnabled
      ? db.seasonalPlan.findMany({ where: { seasonId: { in: seasonIds }, ownerId: { in: ids }, ...(!opts.includeClosed ? { approvalStatus: { in: ["DRAFT", "REJECTED"] } } : {}) }, select: { ownerId: true, seasonId: true, approvalStatus: true } })
      : Promise.resolve([]),
    partyEnabled
      ? db.partyMonthlyPlan.findMany({ where: { seasonMonthId: { in: monthIds }, ownerId: { in: ids }, ...(!opts.includeClosed ? { approvalStatus: { in: ["DRAFT", "REJECTED"] } } : {}) }, select: { ownerId: true, seasonMonthId: true, approvalStatus: true } })
      : Promise.resolve([]),
  ]);
  return {
    today: opts.today ?? today(),
    officers: officers.map((o) => ({ id: o.id, name: o.name, role: o.role, stateId: o.group?.id ?? null, stateName: o.group?.name ?? null })),
    seasons: seasons.map((s) => ({ id: s.id, label: `${s.name} ${s.year}`, months: s.months })),
    seasonPlans, monthlyPlans,
    recoveryPlans: recoveryPlans.map((r) => ({ id: r.id, officerId: r.officerId, seasonMonthId: r.seasonMonthId, status: r.status, weeklyEditEnabled: r.weeklyEditEnabled, submittedWeeks: r.weekSubmissions.map((w) => w.weekNo) })),
    partySeasonal: partySeasonal.map((p) => ({ ownerId: p.ownerId, seasonId: p.seasonId, approvalStatus: p.approvalStatus })),
    partyMonthly: partyMonthly.map((p) => ({ ownerId: p.ownerId, seasonMonthId: p.seasonMonthId, approvalStatus: p.approvalStatus })),
    partyEnabled,
    forcedKeys: opts.forcedKeys,
  };
}

const pendingKey = (officerId: string, planKey: string) => `${officerId}|${planKey}`;

/** Resolve open tasks from current eligibility and explicit submission evidence. */
export async function reconcilePlanningTasks(db: Db, officerIds?: string[]): Promise<{ pending: PendingPlan[]; autoCompleted: number }> {
  const open = await db.planningTask.findMany({ where: { status: "OPEN", ...(officerIds ? { officerId: { in: officerIds } } : {}) }, select: { id: true, officerId: true, planKey: true } });
  const forcedKeys = new Set(open.map((task) => pendingKey(task.officerId, task.planKey)));
  const current = await loadPendingInput(db, { officerIds, forcedKeys });
  const pending = buildPendingPlans(current);
  const still = new Set(pending.map((plan) => pendingKey(plan.officerId, plan.planKey)));
  const resolved = open.filter((task) => !still.has(pendingKey(task.officerId, task.planKey)));
  if (!resolved.length) return { pending, autoCompleted: 0 };

  const history = await loadPendingInput(db, {
    officerIds: [...new Set(resolved.map((task) => task.officerId))], includeClosed: true,
  });
  const done: string[] = [];
  const unavailable = new Map<string, string[]>();
  const currentOwners = new Set(current.officers.map(({ id }) => id));
  for (const task of resolved) {
    if (hasSubmittedPlan(history, task.officerId, task.planKey)) {
      done.push(task.id);
      continue;
    }
    const reason = currentOwners.has(task.officerId)
      ? "The planning period closed or the plan is no longer available."
      : "The officer is no longer eligible for planning tasks.";
    const ids = unavailable.get(reason) ?? [];
    ids.push(task.id);
    unavailable.set(reason, ids);
  }
  const now = new Date();
  const completed = done.length
    ? await db.planningTask.updateMany({ where: { id: { in: done }, status: "OPEN" }, data: { status: "COMPLETED", completedAt: now, completedBy: "AUTO" } })
    : { count: 0 };
  for (const [reason, ids] of unavailable) {
    await db.planningTask.updateMany({
      where: { id: { in: ids }, status: "OPEN" },
      data: { status: "UNAVAILABLE", abandonedAt: now, abandonReason: reason },
    });
  }
  return { pending, autoCompleted: completed.count };
}

/* ========================================= Settings ========================================== */

export async function getRescheduleLimits(db: Db = prisma): Promise<RescheduleLimits> {
  const rows = await db.systemSetting.findMany({ where: { key: { in: [SETTING_DAYS, SETTING_TIMES] } }, select: { key: true, value: true } });
  const v = new Map(rows.map((r) => [r.key, r.value]));
  return {
    maxRescheduleDays: clampLimit("maxRescheduleDays", v.get(SETTING_DAYS)) ?? DEFAULT_RESCHEDULE_LIMITS.maxRescheduleDays,
    maxReschedules: clampLimit("maxReschedules", v.get(SETTING_TIMES)) ?? DEFAULT_RESCHEDULE_LIMITS.maxReschedules,
  };
}

const limitsSchema = z.object({
  maxRescheduleDays: z.number().int().min(LIMIT_BOUNDS.maxRescheduleDays.min).max(LIMIT_BOUNDS.maxRescheduleDays.max),
  maxReschedules: z.number().int().min(LIMIT_BOUNDS.maxReschedules.min).max(LIMIT_BOUNDS.maxReschedules.max),
});

export function assertAutoTaskAdmin(ctx: AuthContext, action: "read" | "send" | "update"): void {
  if (!isAdministrativeRole(ctx.role) || !hasAdminPermission(ctx, "autoTaskManagement", action)) throw new ApiError(403, "Only an Admin can manage Auto Tasks");
}

export async function savePlanningTaskSettings(ctx: AuthContext, raw: unknown): Promise<RescheduleLimits> {
  assertAutoTaskAdmin(ctx, "update");
  const parsed = limitsSchema.safeParse(raw);
  if (!parsed.success) throw new ApiError(422, `Reschedule days must be ${LIMIT_BOUNDS.maxRescheduleDays.min}–${LIMIT_BOUNDS.maxRescheduleDays.max} and times ${LIMIT_BOUNDS.maxReschedules.min}–${LIMIT_BOUNDS.maxReschedules.max}`);
  const { maxRescheduleDays, maxReschedules } = parsed.data;
  await prisma.$transaction(async (tx) => {
    for (const [key, value] of [[SETTING_DAYS, maxRescheduleDays], [SETTING_TIMES, maxReschedules]] as const) {
      await tx.systemSetting.upsert({ where: { key }, update: { value: String(value) }, create: { key, value: String(value) } });
    }
    await writeAudit({ userId: ctx.userId, actorDesignation: ctx.designation, action: "UPDATE", entity: "planningTaskSettings", summary: `Planning task reschedule limit: up to ${maxRescheduleDays} days ahead, ${maxReschedules} times` }, tx);
  });
  return parsed.data;
}

/* ======================================== Admin board ======================================== */

export interface PlanningTaskDto {
  id: string; officerId: string; planType: PlanType; planKey: string; title: string; periodLabel: string;
  taskDate: string; originalDate: string; status: PlanningTaskStatus; rescheduleCount: number; maxReschedules: number; maxRescheduleDays: number;
  createdByName: string; createdAt: string; completedAt: string | null; completedBy: string | null; abandonedAt: string | null; abandonedByName: string | null; abandonReason: string | null;
  cancelledAt: string | null; cancelledByName: string | null; cancelReason: string | null;
}

export interface AutoTaskBoardRow extends PendingPlan { openTask: PlanningTaskDto | null; lastTask: PlanningTaskDto | null }
export interface AutoTaskBoard {
  today: string;
  rows: AutoTaskBoardRow[];
  unavailableTasks: (PlanningTaskDto & { officerName: string })[];
  states: { id: string; name: string }[];
  planTypes: PlanType[];
  limits: RescheduleLimits;
  canSend: boolean;
  canUpdateSettings: boolean;
}

type TaskRow = Prisma.PlanningTaskGetPayload<object>;
const iso = (d: Date) => d.toISOString().slice(0, 10);
export function toTaskDto(t: TaskRow): PlanningTaskDto {
  return {
    id: t.id, officerId: t.officerId, planType: t.planType as PlanType, planKey: t.planKey, title: t.title, periodLabel: t.periodLabel,
    taskDate: iso(t.taskDate), originalDate: iso(t.originalDate), status: t.status as PlanningTaskStatus,
    rescheduleCount: t.rescheduleCount, maxReschedules: t.maxReschedules, maxRescheduleDays: t.maxRescheduleDays,
    createdByName: t.createdByName, createdAt: t.createdAt.toISOString(),
    completedAt: t.completedAt?.toISOString() ?? null, completedBy: t.completedBy, abandonedAt: t.abandonedAt?.toISOString() ?? null,
    abandonedByName: t.abandonedByName, abandonReason: t.abandonReason,
    cancelledAt: t.cancelledAt?.toISOString() ?? null, cancelledByName: t.cancelledByName, cancelReason: t.cancelReason,
  };
}

export async function getAutoTaskBoard(ctx: AuthContext): Promise<AutoTaskBoard> {
  assertAutoTaskAdmin(ctx, "read");
  const { pending } = await reconcilePlanningTasks(prisma);
  const [tasks, states, limits, unavailable] = await Promise.all([
    prisma.planningTask.findMany({ where: { status: { in: ["OPEN", "ABANDONED", "CANCELLED"] } }, orderBy: { createdAt: "desc" } }),
    prisma.userGroup.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } }),
    getRescheduleLimits(),
    prisma.planningTask.findMany({ where: { status: "UNAVAILABLE" }, include: { officer: { select: { name: true } } }, orderBy: { updatedAt: "desc" }, take: 50 }),
  ]);
  const open = new Map<string, TaskRow>();
  const last = new Map<string, TaskRow>();
  for (const t of tasks) {
    const k = pendingKey(t.officerId, t.planKey);
    if (t.status === "OPEN") open.set(k, t);
    else if (!last.has(k)) last.set(k, t);
  }
  return {
    today: today(),
    rows: pending.map((p) => {
      const k = pendingKey(p.officerId, p.planKey);
      const o = open.get(k);
      const l = last.get(k);
      return { ...p, openTask: o ? toTaskDto(o) : null, lastTask: !o && l ? toTaskDto(l) : null };
    }),
    unavailableTasks: unavailable.map((task) => ({ ...toTaskDto(task), officerName: task.officer.name })),
    states,
    planTypes: PLAN_TYPES.filter((t) => isPartyPlanningEnabled() || !t.startsWith("PARTY_")),
    limits,
    canSend: hasAdminPermission(ctx, "autoTaskManagement", "send"),
    canUpdateSettings: hasAdminPermission(ctx, "autoTaskManagement", "update"),
  };
}

const sendSchema = z.object({
  items: z.array(z.object({ officerId: z.string().min(1), planKey: z.string().min(1) })).min(1, "Select at least one plan").max(1000),
  taskDate: z.string().refine(isIsoDate, "Choose a valid task date"),
  maxRescheduleDays: z.number().int().min(LIMIT_BOUNDS.maxRescheduleDays.min).max(LIMIT_BOUNDS.maxRescheduleDays.max).optional(),
  maxReschedules: z.number().int().min(LIMIT_BOUNDS.maxReschedules.min).max(LIMIT_BOUNDS.maxReschedules.max).optional(),
});

export interface SendResult { sent: number; skipped: { officerName: string; title: string; reason: string }[] }

export async function sendPlanningTasks(ctx: AuthContext, raw: unknown): Promise<SendResult> {
  assertAutoTaskAdmin(ctx, "send");
  const parsed = sendSchema.safeParse(raw);
  if (!parsed.success) throw new ApiError(422, parsed.error.issues[0]?.message ?? "Invalid request");
  const { items, taskDate } = parsed.data;
  const now = today();
  if (taskDate < now) throw new ApiError(422, "The task date must be today or a future date");
  const defaults = await getRescheduleLimits();
  const limits: RescheduleLimits = {
    maxRescheduleDays: parsed.data.maxRescheduleDays ?? defaults.maxRescheduleDays,
    maxReschedules: parsed.data.maxReschedules ?? defaults.maxReschedules,
  };
  const actor = await prisma.user.findUnique({ where: { id: ctx.userId }, select: { name: true } });
  return prisma.$transaction(async (tx) => {
    const result = await dispatchPlanningTasks(tx, items, taskDate, limits, { id: ctx.userId, name: actor?.name ?? ctx.username });
    if (result.sent > 0) {
      await writeAudit({ userId: ctx.userId, actorDesignation: ctx.designation, action: "CREATE", entity: "planningTask", summary: `Sent ${result.sent} planning task${result.sent === 1 ? "" : "s"} for ${formatDmy(taskDate)} (reschedule: ${limits.maxRescheduleDays} days, ${limits.maxReschedules} times)` }, tx);
    }
    return result;
  }, { timeout: 60000, maxWait: 10000 });
}

type SendItem = { officerId: string; planKey: string };

async function dispatchPlanningTasks(
  tx: Prisma.TransactionClient, items: SendItem[], taskDate: string, limits: RescheduleLimits,
  sender: { id: string; name: string }, automatic = false,
): Promise<SendResult & Pick<AutomaticRun, "sentTasks">> {
  const result: SendResult & Pick<AutomaticRun, "sentTasks"> = {
    sent: 0, skipped: [], ...(automatic ? { sentTasks: [] } : {}),
  };
  if (!items.length) return result;
  const officerIds = [...new Set(items.map((i) => i.officerId))];
  // Take overlapping send locks in the same order before reconciliation or writes.
  const lockKeys = [...new Set(items.map((item) => pendingKey(item.officerId, item.planKey)))].sort();
  for (const key of lockKeys) {
    await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`planning-task:${key}`}))`);
  }
  const { pending } = automatic
    ? { pending: buildPendingPlans(await loadPendingInput(tx, { officerIds, today: taskDate, forcedKeys: new Set(lockKeys) })) }
    : await reconcilePlanningTasks(tx, officerIds);
  const byKey = new Map(pending.map((p) => [pendingKey(p.officerId, p.planKey), p]));
  const locked = automatic
    ? await lockedWeeklyTasks(tx, items.map((item) => ({ id: pendingKey(item.officerId, item.planKey), planKey: item.planKey })))
    : new Set<string>();
  const seen = new Set<string>();
  for (const item of items) {
    const k = pendingKey(item.officerId, item.planKey);
    if (seen.has(k)) continue;
    seen.add(k);
    const plan = byKey.get(k);
    const type = planTypeOfKey(item.planKey);
    if (!plan || !type) { result.skipped.push({ officerName: plan?.officerName ?? item.officerId, title: item.planKey, reason: "No longer pending" }); continue; }
    const title = taskTitle(plan.planType, plan.periodLabel);
    if (automatic && type === "WEEKLY_RECOVERY" && locked.has(k)) {
      result.skipped.push({ officerName: plan.officerName, title, reason: "The Recovery week is locked." });
      continue;
    }
    const existing = await tx.planningTask.findFirst({ where: { officerId: item.officerId, planKey: item.planKey, ...(automatic ? {} : { status: "OPEN" }) }, select: { taskDate: true } });
    if (existing) { result.skipped.push({ officerName: plan.officerName, title, reason: automatic ? "A task was already sent for this plan." : `A task is already open (${formatDmy(iso(existing.taskDate))})` }); continue; }
    await tx.planningTask.create({
      data: {
        officerId: item.officerId, planType: plan.planType, planKey: item.planKey, title, periodLabel: plan.periodLabel,
        taskDate: new Date(`${taskDate}T00:00:00Z`), originalDate: new Date(`${taskDate}T00:00:00Z`),
        maxRescheduleDays: limits.maxRescheduleDays, maxReschedules: limits.maxReschedules,
        createdById: sender.id, createdByName: sender.name,
      },
    });
    result.sent += 1;
    result.sentTasks?.push({ title, officerName: plan.officerName });
  }
  return result;
}

const SCHEDULE_KEY = "planningTasks.automaticSchedule";
const RUN_PREFIX = "planningTasks.automaticRun:";

async function readAutomaticSchedule(db: Db): Promise<AutomaticSchedule> {
  const setting = await db.systemSetting.findUnique({ where: { key: SCHEDULE_KEY } });
  return setting ? automaticScheduleSchema.parse(JSON.parse(setting.value)) : defaultAutomaticSchedule;
}

export async function getPlanningSchedule(ctx: AuthContext) {
  assertAutoTaskAdmin(ctx, "read");
  const [schedule, latest] = await Promise.all([
    readAutomaticSchedule(prisma),
    prisma.systemSetting.findFirst({ where: { key: { startsWith: RUN_PREFIX } }, orderBy: { key: "desc" } }),
  ]);
  return { schedule, lastRun: latest ? JSON.parse(latest.value) as AutomaticRun : null, canUpdate: hasAdminPermission(ctx, "autoTaskManagement", "update") };
}

export async function savePlanningSchedule(ctx: AuthContext, raw: unknown) {
  assertAutoTaskAdmin(ctx, "update");
  const parsed = automaticScheduleSchema.safeParse(raw);
  if (!parsed.success) throw new ApiError(422, "Enter a whole day from 1 to 31 for every schedule.");
  await prisma.$transaction(async (tx) => {
    const value = JSON.stringify(parsed.data);
    await tx.systemSetting.upsert({ where: { key: SCHEDULE_KEY }, update: { value }, create: { key: SCHEDULE_KEY, value } });
    await writeAudit({ userId: ctx.userId, actorDesignation: ctx.designation, action: "UPDATE", entity: "planningTaskSchedule", summary: "Updated the automatic planning task schedule" }, tx);
  });
  return parsed.data;
}

export async function runAutomaticPlanningTasks(): Promise<AutomaticRun> {
  const date = today();
  const key = RUN_PREFIX + date;
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${key}))`);
    const existing = await tx.systemSetting.findUnique({ where: { key } });
    if (existing) return JSON.parse(existing.value) as AutomaticRun;

    const rules = rulesDueOn(await readAutomaticSchedule(tx), date);
    const result: AutomaticRun = { date, sent: 0, skipped: [] };
    if (rules.length) {
      const input = await loadPendingInput(tx, { today: date });
      const months = new Set(input.seasons.flatMap((season) => season.months)
        .filter((month) => month.calendarYear === Number(date.slice(0, 4)) && month.calendarMonth === Number(date.slice(5, 7)))
        .map((month) => month.id));
      const weeklyTargets = rules.flatMap((rule) => "week" in rule
        ? input.recoveryPlans.filter((plan) => months.has(plan.seasonMonthId) && plan.weeklyEditEnabled && plan.status === "APPROVED")
          .map((plan) => pendingKey(plan.officerId, `WEEKLY_RECOVERY:${plan.id}:${rule.week}`))
        : []);
      const weeklyKeys = new Set(weeklyTargets);
      const types = new Set<string>(rules.filter((rule) => !("week" in rule)).map((rule) => rule.type));
      const items = buildPendingPlans({ ...input, forcedKeys: weeklyKeys })
        .filter((plan) => weeklyKeys.has(pendingKey(plan.officerId, plan.planKey)) ||
          (types.has(plan.planType) && months.has(plan.planKey.split(":")[1])));
      const sent = await dispatchPlanningTasks(tx, items, date, await getRescheduleLimits(tx), { id: "system", name: "Automatic schedule" }, true);
      Object.assign(result, sent);
    }
    await tx.systemSetting.create({ data: { key, value: JSON.stringify(result) } });
    return result;
  }, { timeout: 60000, maxWait: 10000 });
}

const abandonSchema = z.object({ reason: z.string().trim().max(500).optional() });

export async function adminAbandonPlanningTask(ctx: AuthContext, id: string, raw: unknown): Promise<PlanningTaskDto> {
  assertAutoTaskAdmin(ctx, "send");
  const parsed = abandonSchema.safeParse(raw ?? {});
  if (!parsed.success) throw new ApiError(422, "The reason is too long");
  return abandonTask(ctx, id, parsed.data.reason || null, { asAdmin: true });
}

/* ===================================== Officer (Daily Work) ===================================== */

function assertOwner(ctx: AuthContext): void {
  if (!OWNER_ROLES.includes(ctx.role)) throw new ApiError(403, "Only a Sales Officer or Regional Manager has planning tasks");
}

export interface MyPlanningTask extends PlanningTaskDto { reschedulesLeft: number; rescheduleMaxDate: string; overdue: boolean; needsUnlock: boolean }
export interface MyPlanningTasks { today: string; due: MyPlanningTask[]; upcoming: number }

export async function listMyPlanningTasks(ctx: AuthContext, rawDate?: string | null): Promise<MyPlanningTasks> {
  assertOwner(ctx);
  const now = today();
  const date = isIsoDate(rawDate) ? rawDate : now;
  await reconcilePlanningTasks(prisma, [ctx.userId]);
  const open = await prisma.planningTask.findMany({ where: { officerId: ctx.userId, status: "OPEN" }, orderBy: [{ taskDate: "asc" }, { createdAt: "asc" }] });
  const dueTasks = open.filter((t) => iso(t.taskDate) <= date);
  const locked = await lockedWeeklyTasks(prisma, dueTasks);
  const due = dueTasks.map((t) => {
    const dto = toTaskDto(t);
    return { ...dto, reschedulesLeft: reschedulesLeft(dto), rescheduleMaxDate: rescheduleMaxDate(dto, now), overdue: dto.taskDate < date, needsUnlock: locked.has(t.id) };
  });
  return { today: now, due, upcoming: open.length - due.length };
}

async function lockedWeeklyTasks(
  db: Db,
  tasks: readonly { id: string; planKey: string }[],
): Promise<Set<string>> {
  const weekly = tasks.flatMap((task) => {
    const [type, planId, week] = task.planKey.split(":");
    const weekNo = Number(week);
    return type === "WEEKLY_RECOVERY" && planId && [1, 2, 3, 4].includes(weekNo)
      ? [{ id: task.id, planId, weekNo }]
      : [];
  });
  if (!weekly.length) return new Set();
  const plans = await db.recoveryPlan.findMany({
    where: inOpenPlanningPeriod("recoveryPlan", { id: { in: weekly.map((task) => task.planId) } }),
    select: {
      id: true, weeklyEditEnabled: true, cutoffDate: true, weekLocks: { select: { weekNo: true, locked: true } },
      season: { select: { startMonth: true, startYear: true } },
      seasonMonth: { select: { order: true, calendarMonth: true, calendarYear: true } },
    },
  });
  const byId = new Map(plans.map((plan) => [plan.id, plan]));
  const now = planningTaskClock.now();
  return new Set(weekly.filter(({ planId, weekNo }) => {
    const plan = byId.get(planId);
    if (!plan) return false;
    if (!plan.weeklyEditEnabled) return true;
    const override = plan.weekLocks.find((lock) => lock.weekNo === weekNo);
    if (override) return override.locked;
    const calendar = recoveryCalendar(plan.season, plan.seasonMonth, plan.cutoffDate);
    return weekAutoLocked(weekNo, calendar.year, calendar.month0, now);
  }).map(({ id }) => id));
}

/** Tasks the officer can resolve today gate Daily Report submission. */
export async function openDuePlanningTaskCount(db: Db, officerId: string, workDate: string): Promise<number> {
  const where = { officerId, status: "OPEN", taskDate: { lte: new Date(`${workDate}T00:00:00Z`) } };
  if ((await db.planningTask.count({ where })) === 0) return 0;
  await reconcilePlanningTasks(db, [officerId]);
  const tasks = await db.planningTask.findMany({ where, select: { id: true, planKey: true } });
  const locked = await lockedWeeklyTasks(db, tasks);
  return tasks.length - locked.size;
}

async function lockOwnTask(tx: Prisma.TransactionClient, ctx: AuthContext, id: string): Promise<TaskRow> {
  const rows = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT "id" FROM "PlanningTask" WHERE "id" = ${id} FOR UPDATE`);
  if (rows.length === 0) throw new ApiError(404, "Planning task not found");
  const t = await tx.planningTask.findUniqueOrThrow({ where: { id } });
  if (t.officerId !== ctx.userId) throw new ApiError(403, "This planning task belongs to someone else");
  if (t.status !== "OPEN") throw new ApiError(409, t.status === "COMPLETED" ? "This planning task is already completed" : t.status === "CANCELLED" ? "This planning task was cancelled by an Admin" : "This planning task was abandoned");
  if (iso(t.taskDate) > today()) throw new ApiError(409, `This planning task is scheduled for ${formatDmy(iso(t.taskDate))}`);
  return t;
}

/** Completed: only when the plan has really left Draft — otherwise 409 with the "submit it first" message (the UI shows it as a pop-up). */
export async function completeMyPlanningTask(ctx: AuthContext, id: string): Promise<PlanningTaskDto> {
  assertOwner(ctx);
  return prisma.$transaction(async (tx) => {
    const t = await lockOwnTask(tx, ctx, id);
    const input = await loadPendingInput(tx, { officerIds: [t.officerId], forcedKeys: new Set([pendingKey(t.officerId, t.planKey)]) });
    const still = buildPendingPlans(input).find((p) => p.planKey === t.planKey);
    if (still) throw new ApiError(409, pleaseSubmitMessage(t.planType as PlanType, t.periodLabel, still.status));
    const history = await loadPendingInput(tx, { officerIds: [t.officerId], includeClosed: true });
    if (!hasSubmittedPlan(history, t.officerId, t.planKey)) throw new ApiError(409, "No submitted plan was found for this task.");
    const updated = await tx.planningTask.update({ where: { id }, data: { status: "COMPLETED", completedAt: new Date(), completedBy: "OFFICER" } });
    await writeAudit({ userId: ctx.userId, actorDesignation: ctx.designation, action: "UPDATE", entity: "planningTask", entityId: id, summary: `Completed planning task: ${t.title}` }, tx);
    return toTaskDto(updated);
  });
}

export function pleaseSubmitMessage(planType: PlanType, periodLabel: string, status: PendingStatus): string {
  const what = `${taskTitle(planType, periodLabel).replace(/ is pending$/, "")}`;
  if (status === "NOT_CREATED") return `Please create and submit the ${what} first.`;
  return `Please submit the ${what} first — it is still ${status === "RETURNED" ? "returned for changes" : "in Draft"}.`;
}

const rescheduleSchema = z.object({ date: z.string(), reason: z.string().trim().max(500).optional() });

export async function rescheduleMyPlanningTask(ctx: AuthContext, id: string, raw: unknown): Promise<PlanningTaskDto> {
  assertOwner(ctx);
  const parsed = rescheduleSchema.safeParse(raw);
  if (!parsed.success) throw new ApiError(422, "Choose a new date");
  const { date, reason } = parsed.data;
  return prisma.$transaction(async (tx) => {
    const t = await lockOwnTask(tx, ctx, id);
    const dto = toTaskDto(t);
    const err = rescheduleError(dto, date, today());
    if (err) throw new ApiError(422, err);
    const history = Array.isArray(t.rescheduleHistory) ? (t.rescheduleHistory as Prisma.JsonArray) : [];
    const updated = await tx.planningTask.update({
      where: { id },
      data: {
        taskDate: new Date(`${date}T00:00:00Z`), rescheduleCount: { increment: 1 },
        rescheduleHistory: [...history, { from: dto.taskDate, to: date, at: new Date().toISOString(), reason: reason || null }],
      },
    });
    await writeAudit({ userId: ctx.userId, actorDesignation: ctx.designation, action: "UPDATE", entity: "planningTask", entityId: id, summary: `Rescheduled planning task ${t.title}: ${formatDmy(dto.taskDate)} → ${formatDmy(date)}` }, tx);
    return toTaskDto(updated);
  });
}

const ownerAbandonSchema = z.object({ reason: z.string().trim().min(3, "Enter a reason (at least 3 characters)").max(500) });

export async function abandonMyPlanningTask(ctx: AuthContext, id: string, raw: unknown): Promise<PlanningTaskDto> {
  assertOwner(ctx);
  const parsed = ownerAbandonSchema.safeParse(raw);
  if (!parsed.success) throw new ApiError(422, parsed.error.issues[0]?.message ?? "Enter a reason");
  return abandonTask(ctx, id, parsed.data.reason, { asAdmin: false });
}

async function abandonTask(ctx: AuthContext, id: string, reason: string | null, opts: { asAdmin: boolean }): Promise<PlanningTaskDto> {
  const actor = await prisma.user.findUnique({ where: { id: ctx.userId }, select: { name: true } });
  return prisma.$transaction(async (tx) => {
    let t: TaskRow;
    if (opts.asAdmin) {
      const rows = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT "id" FROM "PlanningTask" WHERE "id" = ${id} FOR UPDATE`);
      if (rows.length === 0) throw new ApiError(404, "Planning task not found");
      t = await tx.planningTask.findUniqueOrThrow({ where: { id } });
      if (t.status !== "OPEN") throw new ApiError(409, "Only an open planning task can be abandoned");
    } else {
      t = await lockOwnTask(tx, ctx, id);
    }
    const updated = await tx.planningTask.update({
      where: { id },
      data: { status: "ABANDONED", abandonedAt: new Date(), abandonedById: ctx.userId, abandonedByName: actor?.name ?? ctx.username, abandonReason: reason },
    });
    await writeAudit({ userId: ctx.userId, actorDesignation: ctx.designation, action: "UPDATE", entity: "planningTask", entityId: id, summary: `Abandoned planning task${opts.asAdmin ? " (Admin)" : ""}: ${t.title}${reason ? ` — ${reason}` : ""}` }, tx);
    return toTaskDto(updated);
  });
}
