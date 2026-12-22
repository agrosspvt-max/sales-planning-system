/**
 * AUTO TASK MANAGEMENT → DAILY WORK "PLANNING" — pure rules (no I/O), shared by the server and the UI.
 *
 * A plan is PENDING for its owner while it is not created yet (where the owner can create it), in Draft, or Returned:
 *   SEASONAL_SALES   — the owner's active Seasonal Sales Plan for an open season (Not created: Sales Officers only).
 *   MONTHLY_SALES    — the Monthly Sales Plan for an open month (Not created: needs an approved Seasonal Plan; current + next month only).
 *   MONTHLY_RECOVERY — the Monthly Recovery Plan (created by the Admin's aging upload, so never "Not created").
 *   WEEKLY_RECOVERY  — a started week of an APPROVED Recovery Plan that the owner has not submitted (Week View → Submit Week).
 *   PARTY_SEASONAL / PARTY_MONTHLY — Party Planning entries still in Draft (or rejected = returned), when Party Planning is enabled.
 * A plan that has an OPEN task is always re-checked (its key is "forced") even when it falls outside the listing windows above, so a
 * task never auto-completes just because the calendar moved on.
 */

export const PLAN_TYPES = ["SEASONAL_SALES", "MONTHLY_SALES", "MONTHLY_RECOVERY", "WEEKLY_RECOVERY", "PARTY_SEASONAL", "PARTY_MONTHLY"] as const;
export type PlanType = (typeof PLAN_TYPES)[number];

export const PLAN_TYPE_LABEL: Record<PlanType, string> = {
  SEASONAL_SALES: "Seasonal Sales Plan",
  MONTHLY_SALES: "Monthly Sales Plan",
  MONTHLY_RECOVERY: "Monthly Recovery Plan",
  WEEKLY_RECOVERY: "Weekly Recovery Plan",
  PARTY_SEASONAL: "Seasonal Party Plan",
  PARTY_MONTHLY: "Monthly Party Plan",
};

export type PendingStatus = "NOT_CREATED" | "DRAFT" | "RETURNED";
export const PENDING_STATUS_LABEL: Record<PendingStatus, string> = { NOT_CREATED: "Not created", DRAFT: "Draft", RETURNED: "Returned" };

export type PlanningTaskStatus = "OPEN" | "COMPLETED" | "ABANDONED" | "UNAVAILABLE" | "CANCELLED";

export interface RescheduleLimits { maxRescheduleDays: number; maxReschedules: number }
export const DEFAULT_RESCHEDULE_LIMITS: RescheduleLimits = { maxRescheduleDays: 7, maxReschedules: 3 };
export const LIMIT_BOUNDS = { maxRescheduleDays: { min: 1, max: 90 }, maxReschedules: { min: 0, max: 20 } } as const;

export function taskTitle(planType: PlanType, periodLabel: string): string {
  return `${PLAN_TYPE_LABEL[planType]} for ${periodLabel} is pending`;
}

export interface PendingOfficer { id: string; name: string; role: string; stateId: string | null; stateName: string | null }
export interface PendingMonth { id: string; name: string; calendarYear: number | null; calendarMonth: number | null }
export interface PendingSeason { id: string; label: string; months: PendingMonth[] }

export interface PendingInput {
  today: string; // YYYY-MM-DD business date
  officers: PendingOfficer[];
  seasons: PendingSeason[];
  /** SEASONAL planningType, ACTIVE lifecycle. */
  seasonPlans: { officerId: string; seasonId: string; status: string; isActiveVersion: boolean }[];
  /** ACTIVE lifecycle monthly plans in open months. */
  monthlyPlans: { officerId: string; seasonMonthId: string; status: string }[];
  /** ACTIVE lifecycle recovery plans in open months. */
  recoveryPlans: { id: string; officerId: string; seasonMonthId: string; status: string; weeklyEditEnabled: boolean; submittedWeeks: number[] }[];
  /** Party entries in DRAFT or REJECTED only. */
  partySeasonal: { ownerId: string; seasonId: string; approvalStatus: string }[];
  partyMonthly: { ownerId: string; seasonMonthId: string; approvalStatus: string }[];
  partyEnabled: boolean;
  /** `${officerId}|${planKey}` of OPEN tasks — always re-checked. */
  forcedKeys?: ReadonlySet<string>;
}

export interface PendingPlan {
  officerId: string; officerName: string; stateId: string | null; stateName: string | null;
  planType: PlanType; planKey: string; periodLabel: string; status: PendingStatus;
  /** Sort order: season / month chronology, then week. */
  sortKey: string;
}

const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export function monthLabel(m: PendingMonth): string {
  return m.calendarMonth && m.calendarYear ? `${MONTH_NAMES[m.calendarMonth - 1]} ${m.calendarYear}` : m.name;
}
const monthIndex = (m: PendingMonth): number | null => (m.calendarMonth && m.calendarYear ? m.calendarYear * 12 + (m.calendarMonth - 1) : null);

/** W1 1–7, W2 8–14, W3 15–22, W4 23–end (the Recovery business weeks). */
export function businessWeekOf(day: number): number {
  return day <= 7 ? 1 : day <= 14 ? 2 : day <= 22 ? 3 : 4;
}

export const planKeys = {
  seasonalSales: (seasonId: string) => `SEASONAL_SALES:${seasonId}`,
  monthlySales: (seasonMonthId: string) => `MONTHLY_SALES:${seasonMonthId}`,
  monthlyRecovery: (seasonMonthId: string) => `MONTHLY_RECOVERY:${seasonMonthId}`,
  weeklyRecovery: (recoveryPlanId: string, weekNo: number) => `WEEKLY_RECOVERY:${recoveryPlanId}:${weekNo}`,
  partySeasonal: (seasonId: string) => `PARTY_SEASONAL:${seasonId}`,
  partyMonthly: (seasonMonthId: string) => `PARTY_MONTHLY:${seasonMonthId}`,
};

export function planTypeOfKey(planKey: string): PlanType | null {
  const t = planKey.split(":")[0] as PlanType;
  return (PLAN_TYPES as readonly string[]).includes(t) ? t : null;
}

/** Evidence of submission is independent of whether the task still appears on the work list. */
export function hasSubmittedPlan(input: PendingInput, officerId: string, planKey: string): boolean {
  const [type, id, week] = planKey.split(":");
  const submitted = (status: string) => ["PENDING_RM", "PENDING_ADMIN", "PENDING_APPROVAL", "APPROVED"].includes(status);
  switch (type) {
    case "SEASONAL_SALES":
      return input.seasonPlans.some((p) => p.officerId === officerId && p.seasonId === id && submitted(p.status));
    case "MONTHLY_SALES":
      return input.monthlyPlans.some((p) => p.officerId === officerId && p.seasonMonthId === id && submitted(p.status));
    case "MONTHLY_RECOVERY":
      return input.recoveryPlans.some((p) => p.officerId === officerId && p.seasonMonthId === id && submitted(p.status));
    case "WEEKLY_RECOVERY":
      return input.recoveryPlans.some((p) => p.officerId === officerId && p.id === id && p.submittedWeeks.includes(Number(week)));
    case "PARTY_SEASONAL":
      return input.partySeasonal.some((p) => p.ownerId === officerId && p.seasonId === id && submitted(p.approvalStatus));
    case "PARTY_MONTHLY":
      return input.partyMonthly.some((p) => p.ownerId === officerId && p.seasonMonthId === id && submitted(p.approvalStatus));
    default:
      return false;
  }
}

function draftStatus(statuses: readonly string[], returned: readonly string[]): PendingStatus | null {
  if (statuses.some((s) => returned.includes(s))) return "RETURNED";
  if (statuses.includes("DRAFT")) return "DRAFT";
  return null;
}

export function buildPendingPlans(input: PendingInput): PendingPlan[] {
  const forced = input.forcedKeys ?? new Set<string>();
  const isForced = (officerId: string, key: string) => forced.has(`${officerId}|${key}`);
  const [ty, tm, td] = input.today.split("-").map(Number) as [number, number, number];
  const todayIdx = ty * 12 + (tm - 1);
  const todayWeek = businessWeekOf(td);
  const out: PendingPlan[] = [];
  const officerById = new Map(input.officers.map((o) => [o.id, o]));
  const push = (o: PendingOfficer, planType: PlanType, planKey: string, periodLabel: string, status: PendingStatus, sortKey: string) =>
    out.push({ officerId: o.id, officerName: o.name, stateId: o.stateId, stateName: o.stateName, planType, planKey, periodLabel, status, sortKey });

  const monthById = new Map<string, { month: PendingMonth; season: PendingSeason; order: number }>();
  input.seasons.forEach((season, si) => season.months.forEach((month, mi) => monthById.set(month.id, { month, season, order: si * 100 + mi })));
  const group = <T,>(rows: T[], key: (r: T) => string) => {
    const m = new Map<string, T[]>();
    for (const r of rows) { const k = key(r); const list = m.get(k); if (list) list.push(r); else m.set(k, [r]); }
    return m;
  };
  const seasonPlansBy = group(input.seasonPlans, (p) => `${p.officerId}|${p.seasonId}`);
  const monthlyBy = group(input.monthlyPlans, (p) => `${p.officerId}|${p.seasonMonthId}`);
  const partySeasonalBy = group(input.partySeasonal, (p) => `${p.ownerId}|${p.seasonId}`);
  const partyMonthlyBy = group(input.partyMonthly, (p) => `${p.ownerId}|${p.seasonMonthId}`);
  const seasonOrder = (seasonId: string) => String(input.seasons.findIndex((s) => s.id === seasonId)).padStart(3, "0");

  for (const o of input.officers) {
    for (const season of input.seasons) {
      // Seasonal Sales
      const sp = seasonPlansBy.get(`${o.id}|${season.id}`) ?? [];
      const key = planKeys.seasonalSales(season.id);
      const st = draftStatus(sp.map((p) => p.status), ["RETURNED"]);
      if (st) push(o, "SEASONAL_SALES", key, season.label, st, `${seasonOrder(season.id)}-00`);
      else if (sp.length === 0 && (o.role === "SALES_OFFICER" || isForced(o.id, key))) push(o, "SEASONAL_SALES", key, season.label, "NOT_CREATED", `${seasonOrder(season.id)}-00`);
      const hasApprovedSeasonal = sp.some((p) => p.status === "APPROVED" && p.isActiveVersion);

      season.months.forEach((month, mi) => {
        const sortBase = `${seasonOrder(season.id)}-${String(mi + 1).padStart(2, "0")}`;
        // Monthly Sales
        const mKey = planKeys.monthlySales(month.id);
        const mp = monthlyBy.get(`${o.id}|${month.id}`) ?? [];
        const mSt = draftStatus(mp.map((p) => p.status), ["RETURNED"]);
        const idx = monthIndex(month);
        const inWindow = idx != null && idx >= todayIdx && idx <= todayIdx + 1;
        if (mSt) push(o, "MONTHLY_SALES", mKey, monthLabel(month), mSt, `${sortBase}-1`);
        else if (mp.length === 0 && hasApprovedSeasonal && (inWindow || isForced(o.id, mKey))) push(o, "MONTHLY_SALES", mKey, monthLabel(month), "NOT_CREATED", `${sortBase}-1`);
        // Party Monthly
        if (input.partyEnabled) {
          const pm = partyMonthlyBy.get(`${o.id}|${month.id}`) ?? [];
          const pSt = draftStatus(pm.map((p) => p.approvalStatus), ["REJECTED"]);
          if (pSt) push(o, "PARTY_MONTHLY", planKeys.partyMonthly(month.id), monthLabel(month), pSt, `${sortBase}-5`);
        }
      });

      if (input.partyEnabled) {
        const ps = partySeasonalBy.get(`${o.id}|${season.id}`) ?? [];
        const pSt = draftStatus(ps.map((p) => p.approvalStatus), ["REJECTED"]);
        if (pSt) push(o, "PARTY_SEASONAL", planKeys.partySeasonal(season.id), season.label, pSt, `${seasonOrder(season.id)}-00-5`);
      }
    }
  }

  // Recovery (monthly + weekly), from the plans themselves.
  for (const rp of input.recoveryPlans) {
    const o = officerById.get(rp.officerId);
    const loc = monthById.get(rp.seasonMonthId);
    if (!o || !loc) continue;
    const sortBase = `${seasonOrder(loc.season.id)}-${String(loc.season.months.indexOf(loc.month) + 1).padStart(2, "0")}`;
    const rSt = draftStatus([rp.status], ["RETURNED"]);
    if (rSt) push(o, "MONTHLY_RECOVERY", planKeys.monthlyRecovery(rp.seasonMonthId), monthLabel(loc.month), rSt, `${sortBase}-2`);
    if (rp.status !== "APPROVED") continue;
    const weeks = new Set<number>();
    // Only the running week is listed: ended weeks are locked (the owner could not submit them without an Admin unlock).
    if (rp.weeklyEditEnabled && monthIndex(loc.month) === todayIdx) weeks.add(todayWeek);
    for (let w = 1; w <= 4; w++) if (isForced(o.id, planKeys.weeklyRecovery(rp.id, w))) weeks.add(w);
    for (const w of [...weeks].sort()) {
      if (rp.submittedWeeks.includes(w)) continue;
      push(o, "WEEKLY_RECOVERY", planKeys.weeklyRecovery(rp.id, w), `Week ${w} · ${monthLabel(loc.month)}`, "DRAFT", `${sortBase}-3-${w}`);
    }
  }

  return out.sort((a, b) => a.sortKey.localeCompare(b.sortKey) || (a.stateName ?? "").localeCompare(b.stateName ?? "") || a.officerName.localeCompare(b.officerName) || a.planType.localeCompare(b.planType));
}

/* ------------------------------------------ Dates ------------------------------------------ */

export function addDaysIso(iso: string, days: number): string {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}
export const isIsoDate = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));
export function formatDmy(iso: string): string {
  const [y, m, d] = iso.split("-");
  return `${d}-${m}-${y}`;
}

/* --------------------------------------- Reschedule ---------------------------------------- */

export interface ReschedulableTask { taskDate: string; rescheduleCount: number; maxReschedules: number; maxRescheduleDays: number }

/** The last date the owner may move this task to (today + the task's day limit). */
export function rescheduleMaxDate(task: ReschedulableTask, today: string): string {
  return addDaysIso(today, task.maxRescheduleDays);
}
export function reschedulesLeft(task: ReschedulableTask): number {
  return Math.max(0, task.maxReschedules - task.rescheduleCount);
}

/** null = allowed; otherwise the reason it is refused. */
export function rescheduleError(task: ReschedulableTask, newDate: string, today: string): string | null {
  if (reschedulesLeft(task) === 0) {
    return task.maxReschedules === 0
      ? "This task cannot be rescheduled. Mark it Completed or Abandon it."
      : `This task has already been rescheduled ${task.rescheduleCount} time${task.rescheduleCount === 1 ? "" : "s"} (the limit). Mark it Completed or Abandon it.`;
  }
  if (!isIsoDate(newDate)) return "Choose a valid date.";
  if (newDate <= today) return "Choose a date after today.";
  const max = rescheduleMaxDate(task, today);
  if (newDate > max) return `You can reschedule up to ${task.maxRescheduleDays} day${task.maxRescheduleDays === 1 ? "" : "s"} ahead (until ${formatDmy(max)}).`;
  return null;
}

export function clampLimit(kind: keyof RescheduleLimits, raw: unknown): number | null {
  const n = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw) : NaN;
  if (!Number.isInteger(n)) return null;
  const b = LIMIT_BOUNDS[kind];
  return n < b.min || n > b.max ? null : n;
}
