import "server-only";
import { Role } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { ApiError, type AuthContext } from "@/lib/http";
import { writeAudit } from "@/lib/audit";
import { hasAdminPermission } from "@/features/accounts/permissions";
import {
  RESCHEDULE_LIMIT_BOUNDS, RESCHEDULE_LIMIT_SECTIONS, RESCHEDULE_LIMIT_SETTING, parseRescheduleLimits,
  type DailyRescheduleLimits, type SectionRescheduleLimits,
} from "@/features/daily-work/reschedule-limits";
import { assertAutoTaskAdmin } from "./service.server";

/** Auto Task Management → Daily Task: the Admin's Daily Work reschedule limits (Sales / Recovery; section default, state-wise, Sales-Officer-wise). */

const OWNER_ROLES: Role[] = [Role.SALES_OFFICER, Role.REGIONAL_MANAGER];

export interface DailyLimitsBoard {
  limits: DailyRescheduleLimits;
  states: { id: string; name: string }[];
  officers: { id: string; name: string; stateId: string | null; stateName: string | null }[];
  canUpdate: boolean;
}

async function people() {
  const officers = await prisma.user.findMany({
    where: { isActive: true, deletedAt: null, role: { in: OWNER_ROLES } },
    select: { id: true, name: true, group: { select: { id: true, name: true } } },
    orderBy: { name: "asc" },
  });
  const states = [...new Map(officers.filter((o) => o.group).map((o) => [o.group!.id, { id: o.group!.id, name: o.group!.name }])).values()].sort((a, b) => a.name.localeCompare(b.name));
  return { states, officers: officers.map((o) => ({ id: o.id, name: o.name, stateId: o.group?.id ?? null, stateName: o.group?.name ?? null })) };
}

/** Keep only settings for states / officers that still exist, so a removed officer's old limit never lingers in the screen. */
function onlyKnown(limits: DailyRescheduleLimits, stateIds: Set<string>, officerIds: Set<string>): DailyRescheduleLimits {
  const out = {} as DailyRescheduleLimits;
  for (const s of RESCHEDULE_LIMIT_SECTIONS) {
    const sec = limits[s];
    out[s] = {
      default: sec.default,
      states: Object.fromEntries(Object.entries(sec.states).filter(([id]) => stateIds.has(id))),
      officers: Object.fromEntries(Object.entries(sec.officers).filter(([id]) => officerIds.has(id))),
    };
  }
  return out;
}

export async function readDailyRescheduleLimits(): Promise<DailyRescheduleLimits> {
  const row = await prisma.systemSetting.findUnique({ where: { key: RESCHEDULE_LIMIT_SETTING }, select: { value: true } });
  return parseRescheduleLimits(row?.value);
}

export async function getDailyLimitsBoard(ctx: AuthContext): Promise<DailyLimitsBoard> {
  assertAutoTaskAdmin(ctx, "read");
  const [limits, { states, officers }] = await Promise.all([readDailyRescheduleLimits(), people()]);
  return { limits: onlyKnown(limits, new Set(states.map((s) => s.id)), new Set(officers.map((o) => o.id))), states, officers, canUpdate: hasAdminPermission(ctx, "autoTaskManagement", "update") };
}

const days = z.number().int().min(RESCHEDULE_LIMIT_BOUNDS.min).max(RESCHEDULE_LIMIT_BOUNDS.max);
const sectionSchema = z.object({ default: days.nullable(), states: z.record(z.string().min(1), days), officers: z.record(z.string().min(1), days) });
const limitsSchema = z.object({ SALES: sectionSchema, RECOVERY: sectionSchema });

const describe = (name: string, s: SectionRescheduleLimits) =>
  `${name}: default ${s.default ?? "no limit"}, ${Object.keys(s.states).length} state, ${Object.keys(s.officers).length} officer setting(s)`;

export async function saveDailyRescheduleLimits(ctx: AuthContext, raw: unknown): Promise<DailyRescheduleLimits> {
  assertAutoTaskAdmin(ctx, "update");
  const parsed = limitsSchema.safeParse(raw);
  if (!parsed.success) throw new ApiError(422, `Each limit must be a whole number of days from ${RESCHEDULE_LIMIT_BOUNDS.min} to ${RESCHEDULE_LIMIT_BOUNDS.max}, or blank for no limit`);
  const { states, officers } = await people();
  const limits = onlyKnown(parsed.data, new Set(states.map((s) => s.id)), new Set(officers.map((o) => o.id)));
  await prisma.$transaction(async (tx) => {
    const value = JSON.stringify(limits);
    await tx.systemSetting.upsert({ where: { key: RESCHEDULE_LIMIT_SETTING }, update: { value }, create: { key: RESCHEDULE_LIMIT_SETTING, value } });
    await writeAudit({ userId: ctx.userId, actorDesignation: ctx.designation, action: "UPDATE", entity: "dailyTaskRescheduleLimits", summary: `Daily task reschedule limit — ${describe("Sales", limits.SALES)}; ${describe("Recovery", limits.RECOVERY)}` }, tx);
  });
  return limits;
}
