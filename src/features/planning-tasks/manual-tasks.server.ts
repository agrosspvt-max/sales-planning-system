import "server-only";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { ApiError, type AuthContext } from "@/lib/http";
import { writeAudit } from "@/lib/audit";
import { assertOfficerInScope } from "@/lib/scope";
import { currentBusinessDate, MANDATORY_SECTIONS, RECOVERY_PAYMENT_MODES } from "@/lib/daily-work";
import { dateKey } from "@/lib/calendar";
import { hasAdminPermission } from "@/features/accounts/permissions";
import { createAssignedManualTask, officerOptions, recipientDealers, type CalendarEntryDto } from "@/features/calendar/calendar.server";
import { loadCalendarBillingTasks } from "@/features/daily-work/billing-task-visibility.server";
import { lockDailyWorkDay } from "@/features/daily-work/day-lock.server";
import { dropEmptyTaskRow } from "@/features/daily-work/task-rows.server";
import { loadDealerAliasNameMap } from "@/lib/dealer-display-name.server";
import { assertAutoTaskAdmin, reconcilePlanningTasks } from "./service.server";
import { MANUAL_TASK_SECTIONS, type ManualTaskSection } from "./manual-tasks";

/**
 * AUTO TASK MANAGEMENT → MANUAL TASKS (server).
 *
 * Assigning: an Admin with the Auto Task Management Send grant gives a Sales Officer or Regional Manager a Manual Task for a date and Daily Work section. It is stored exactly like a
 * Calendar assignment (one CalendarEntry TASK, owned by the recipient, created by the Admin), so it reaches the recipient's Calendar, Upcoming, Daily Work section and
 * Performance → Tasks through the paths that already exist, once each.
 *
 * Cancelling: the same Admin may cancel any OPEN Manual or Planning task of an officer in their scope, whoever created it, with a reason. Billing tasks keep their own workflow and are
 * never cancellable here. The task itself, its details, the reason, the actor and the date all stay on the record (Calendar and Performance → Tasks show them).
 */

export interface ManualTaskOptions {
  today: string;
  officers: { id: string; name: string; roleLabel: string; state: string | null }[];
  sections: ManualTaskSection[];
  paymentModes: string[];
  canSend: boolean;
}

const ROLE_LABELS: Record<string, string> = { SALES_OFFICER: "Sales Officer", REGIONAL_MANAGER: "Regional Manager" };

export async function manualTaskOptions(ctx: AuthContext): Promise<ManualTaskOptions> {
  assertAutoTaskAdmin(ctx, "read");
  const officers = await officerOptions(ctx);
  return {
    today: currentBusinessDate(),
    officers: officers.map((o) => ({ id: o.id, name: o.name, roleLabel: ROLE_LABELS[o.role] ?? o.role, state: o.group?.name ?? null })),
    sections: MANUAL_TASK_SECTIONS.filter((s) => (MANDATORY_SECTIONS as readonly string[]).includes(s)),
    paymentModes: [...RECOVERY_PAYMENT_MODES],
    canSend: hasAdminPermission(ctx, "autoTaskManagement", "send"),
  };
}

export async function createManualTask(ctx: AuthContext, raw: unknown): Promise<CalendarEntryDto> {
  assertAutoTaskAdmin(ctx, "send");
  const body = (raw ?? {}) as Record<string, unknown>;
  if (!(MANUAL_TASK_SECTIONS as readonly string[]).includes(String(body.section))) throw new ApiError(422, "Choose a Daily Work section");
  return createAssignedManualTask(ctx, { ...body, kind: "TASK" });
}

export async function manualTaskDealers(ctx: AuthContext, ownerId: string): Promise<{ id: string; name: string }[]> {
  assertAutoTaskAdmin(ctx, "send");
  return recipientDealers(ctx, ownerId, "autoTasks");
}

/* ------------------------------------------------ open tasks of one officer ------------------------------------------------ */

export type OpenTaskKind = "MANUAL" | "PLANNING" | "BILLING";
export interface OfficerOpenTask {
  kind: OpenTaskKind; id: string; date: string; section: string; title: string;
  dealerName: string | null; marketName: string | null; amount: number | null; details: string | null;
  createdBy: string | null; overdue: boolean; cancellable: boolean;
  /** Recovery: the payment mode asked for. Visits: the two counts. Null elsewhere. */
  paymentMode: string | null; dealerVisits: number | null; newPartyVisits: number | null;
  /** Manual tasks: the Daily Work row the task sits in (null until it is placed there); null for other kinds. */
  entryId: string | null; dealerId: string | null;
}

/** One officer's OPEN tasks, oldest date first: Planning tasks, Manual tasks (not cancelled, abandoned or already reported) and — for review only — Billing tasks. */
export async function listOfficerOpenTasks(ctx: AuthContext, officerId: string): Promise<{ officerId: string; tasks: OfficerOpenTask[] }> {
  assertAutoTaskAdmin(ctx, "read");
  if (!officerId) throw new ApiError(422, "Choose an officer");
  await assertOfficerInScope(ctx, officerId);
  const today = currentBusinessDate();
  const canCancel = hasAdminPermission(ctx, "autoTaskManagement", "send");
  await reconcilePlanningTasks(prisma, [officerId]); // a plan submitted meanwhile closes its task first, so it is not offered for cancelling
  const [planning, manualIds] = await Promise.all([
    prisma.planningTask.findMany({ where: { officerId, status: "OPEN" }, orderBy: [{ taskDate: "asc" }, { createdAt: "asc" }] }),
    prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
      SELECT ce."id" FROM "CalendarEntry" ce
      LEFT JOIN "DailyWorkEntry" w ON w."id" = ce."dailyWorkEntryId"
      LEFT JOIN "DailyWorkDay" dd ON dd."officerId" = w."officerId" AND dd."workDate" = w."workDate" AND dd."status" = 'FINALIZED'
      WHERE ce."ownerId" = ${officerId} AND ce."kind" = 'TASK' AND ce."cancelledAt" IS NULL AND ce."abandonedAt" IS NULL AND dd."id" IS NULL`),
  ]);
  const manual = manualIds.length ? await prisma.calendarEntry.findMany({
    where: { id: { in: manualIds.map((r) => r.id) } },
    select: { id: true, date: true, taskSection: true, dealerId: true, typedDealerName: true, marketName: true, amount: true, paymentMode: true, dailyWorkEntryId: true, text: true, dealerVisits: true, newPartyVisits: true, createdBy: { select: { name: true } }, owner: { select: { name: true } } },
  }) : [];
  const dealerIds = [...new Set(manual.map((m) => m.dealerId).filter((x): x is string => !!x))];
  const [dealers, aliases] = dealerIds.length
    ? await Promise.all([prisma.dealer.findMany({ where: { id: { in: dealerIds } }, select: { id: true, name: true } }), loadDealerAliasNameMap(dealerIds)])
    : [[], new Map<string, string>()];
  const dealerName = new Map(dealers.map((d) => [d.id, aliases.get(d.id) ?? d.name]));
  const shift = (days: number) => { const d = new Date(`${today}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + days); return d; };
  const billing = await loadCalendarBillingTasks(ctx, shift(-366), shift(366), [officerId]);

  const tasks: OfficerOpenTask[] = [
    ...planning.map((t): OfficerOpenTask => {
      const date = dateKey(t.taskDate)!;
      return { kind: "PLANNING", id: t.id, date, section: "PLANNING", title: t.title, dealerName: null, marketName: null, amount: null, details: null, createdBy: t.createdByName, overdue: date < today, cancellable: canCancel, paymentMode: null, dealerVisits: null, newPartyVisits: null, entryId: null, dealerId: null };
    }),
    ...manual.map((m): OfficerOpenTask => {
      const date = dateKey(m.date)!;
      const visits = m.taskSection === "VISITS" ? `${m.dealerVisits ?? 0} · ${m.newPartyVisits ?? 0}` : null;
      return {
        kind: "MANUAL", id: m.id, date, section: m.taskSection ?? "", title: visits ?? "", dealerName: m.dealerId ? dealerName.get(m.dealerId) ?? null : m.typedDealerName, marketName: m.marketName,
        amount: m.amount == null ? null : Number(m.amount), details: m.text, createdBy: m.createdBy?.name ?? m.owner.name, overdue: date < today, cancellable: canCancel,
        paymentMode: m.paymentMode ?? null, dealerVisits: m.taskSection === "VISITS" ? m.dealerVisits ?? 0 : null, newPartyVisits: m.taskSection === "VISITS" ? m.newPartyVisits ?? 0 : null,
        entryId: m.dailyWorkEntryId, dealerId: m.dealerId,
      };
    }),
    ...billing.map((b): OfficerOpenTask => ({ kind: "BILLING", id: b.id, date: b.dateKey, section: "RECOVERY", title: "", dealerName: b.dealerName, marketName: null, amount: b.amount, details: null, createdBy: null, overdue: b.status === "OVERDUE", cancellable: false, paymentMode: null, dealerVisits: null, newPartyVisits: null, entryId: null, dealerId: b.dealerId })),
  ];
  tasks.sort((a, b) => a.date.localeCompare(b.date) || a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id));
  return { officerId, tasks };
}

/* ------------------------------------------------ cancel ------------------------------------------------ */

const cancelSchema = z.object({
  kind: z.enum(["MANUAL", "PLANNING"]),
  id: z.string().min(1),
  reason: z.string().trim().min(3, "Enter a reason (at least 3 characters)").max(500, "The reason is too long"),
});

export async function cancelOpenTask(ctx: AuthContext, raw: unknown): Promise<{ ok: true }> {
  assertAutoTaskAdmin(ctx, "send");
  const parsed = cancelSchema.safeParse(raw);
  if (!parsed.success) throw new ApiError(422, parsed.error.issues[0]?.message ?? "Enter a reason");
  const { kind, id, reason } = parsed.data;
  const actor = await prisma.user.findUnique({ where: { id: ctx.userId }, select: { name: true } });
  const actorName = actor?.name ?? ctx.username;
  if (kind === "PLANNING") await cancelPlanningTask(ctx, id, reason, actorName);
  else await cancelManualTask(ctx, id, reason, actorName);
  return { ok: true };
}

async function cancelPlanningTask(ctx: AuthContext, id: string, reason: string, actorName: string): Promise<void> {
  const owner = await prisma.planningTask.findUnique({ where: { id }, select: { officerId: true } });
  if (!owner) throw new ApiError(404, "Planning task not found");
  await assertOfficerInScope(ctx, owner.officerId);
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "PlanningTask" WHERE "id" = ${id} FOR UPDATE`);
    const t = await tx.planningTask.findUniqueOrThrow({ where: { id } });
    if (t.status !== "OPEN") throw new ApiError(409, "Only an open task can be cancelled");
    await tx.planningTask.update({ where: { id }, data: { status: "CANCELLED", cancelledAt: new Date(), cancelledById: ctx.userId, cancelledByName: actorName, cancelReason: reason } });
    await writeAudit({ userId: ctx.userId, actorDesignation: ctx.designation, action: "UPDATE", entity: "planningTask", entityId: id, summary: `Cancelled planning task: ${t.title} — ${reason}` }, tx);
  });
}

type EntryState = { id: string; ownerId: string; date: Date; kind: string; taskSection: string | null; text: string | null; dealerVisits: number | null; newPartyVisits: number | null; dailyWorkEntryId: string | null; dailyWorkContribution: Prisma.Decimal | null; cancelledAt: Date | null; abandonedAt: Date | null };

async function cancelManualTask(ctx: AuthContext, id: string, reason: string, actorName: string): Promise<void> {
  const first = await prisma.calendarEntry.findUnique({ where: { id }, select: { ownerId: true, kind: true, dailyWorkEntryId: true } });
  if (!first || first.kind !== "TASK") throw new ApiError(404, "Task not found");
  await assertOfficerInScope(ctx, first.ownerId);
  const linked = first.dailyWorkEntryId ? await prisma.dailyWorkEntry.findUnique({ where: { id: first.dailyWorkEntryId }, select: { workDate: true } }) : null;
  await prisma.$transaction(async (tx) => {
    // Same lock order as filling Daily Work (the day, then the task), so a cancel never races the task being added to today's plan.
    const day = linked ? await lockDailyWorkDay(tx, first.ownerId, dateKey(linked.workDate)!) : null;
    const rows = await tx.$queryRaw<EntryState[]>(Prisma.sql`
      SELECT "id", "ownerId", "date", "kind", "taskSection", "text", "dealerVisits", "newPartyVisits", "dailyWorkEntryId", "dailyWorkContribution", "cancelledAt", "abandonedAt"
      FROM "CalendarEntry" WHERE "id" = ${id} FOR UPDATE`);
    const e = rows[0];
    if (!e) throw new ApiError(404, "Task not found");
    if (e.cancelledAt) throw new ApiError(409, "This task is already cancelled");
    if (e.abandonedAt) throw new ApiError(409, "Only an open task can be cancelled");
    if (e.dailyWorkEntryId !== first.dailyWorkEntryId) throw new ApiError(409, "This task just changed. Refresh and try again.");
    if (e.dailyWorkEntryId) {
      if (day?.status === "FINALIZED") throw new ApiError(409, "This task was already reported in a finalized Daily Report");
      const row = (await tx.$queryRaw<{ id: string; status: string; rowKey: string }[]>(Prisma.sql`
        SELECT "id", "status", "rowKey" FROM "DailyWorkEntry" WHERE "id" = ${e.dailyWorkEntryId} FOR UPDATE`))[0];
      if (row && row.status !== "DRAFT") throw new ApiError(409, "This task is already in the officer's submitted Daily Plan for that day, so it is reported in that day's Daily Report and can no longer be cancelled here");
      await tx.$executeRaw(Prisma.sql`UPDATE "CalendarEntry" SET "dailyWorkEntryId" = NULL, "dailyWorkContribution" = NULL, "updatedAt" = NOW() WHERE "id" = ${id}`);
      if (row) await removeFromDraft(tx, e, row.id, row.rowKey);
    }
    await tx.$executeRaw(Prisma.sql`
      UPDATE "CalendarEntry" SET "cancelledAt" = NOW(), "cancelledById" = ${ctx.userId}, "cancelledByName" = ${actorName}, "cancelReason" = ${reason}, "updatedAt" = NOW() WHERE "id" = ${id}`);
    await writeAudit({ userId: ctx.userId, actorDesignation: ctx.designation, action: "UPDATE", entity: "calendarEntry", entityId: id, summary: `Cancelled ${e.taskSection ?? ""} task dated ${dateKey(e.date)} — ${reason}` }, tx);
  });
}

/** Take a cancelled task's part back out of the officer's DRAFT Daily Plan (the task row, its typed Appointment row, its visit counts or its Others note). */
async function removeFromDraft(tx: Prisma.TransactionClient, e: EntryState, rowId: string, rowKey: string): Promise<void> {
  if (e.taskSection === "SALES" || e.taskSection === "RECOVERY") {
    await tx.$executeRaw(Prisma.sql`
      UPDATE "DailyWorkEntry" SET "todaysPlan" = GREATEST(0, COALESCE("todaysPlan", 0) - ${e.dailyWorkContribution ?? 0}), "updatedAt" = NOW() WHERE "id" = ${rowId} AND "status" = 'DRAFT'`);
    await dropEmptyTaskRow(tx, rowId);
  } else if (e.taskSection === "APPOINTMENT") {
    if (rowKey === `cal-${e.id}`) await tx.$executeRaw(Prisma.sql`DELETE FROM "DailyWorkEntry" WHERE "id" = ${rowId} AND "status" = 'DRAFT'`);
  } else if (e.taskSection === "VISITS") {
    await tx.$executeRaw(Prisma.sql`
      UPDATE "DailyWorkEntry" SET "dealerVisits" = GREATEST(0, COALESCE("dealerVisits", 0) - ${e.dealerVisits ?? 0}), "newPartyVisits" = GREATEST(0, COALESCE("newPartyVisits", 0) - ${e.newPartyVisits ?? 0}), "updatedAt" = NOW()
      WHERE "id" = ${rowId} AND "status" = 'DRAFT'`);
  } else if (e.taskSection === "OTHERS" && e.text) {
    await tx.$executeRaw(Prisma.sql`
      UPDATE "DailyWorkEntry" SET "others" = NULLIF(BTRIM(REPLACE(COALESCE("others", ''), ${e.text}, ''), E'\\n '), ''), "updatedAt" = NOW() WHERE "id" = ${rowId} AND "status" = 'DRAFT'`);
  }
}
