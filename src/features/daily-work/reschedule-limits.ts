import { outcomeUnitIsAuto, type OutcomeUnitType } from "@/lib/task-outcome";

/**
 * Daily task reschedule limit (Auto Task Management → Daily Task). For the Sales and Recovery sections an Admin sets how many days ahead a Sales Officer may move a
 * task in ONE reschedule (counted from today). Each section has a default, state-wise overrides and Sales-Officer-wise overrides; the most specific setting wins
 * (officer → state → section default). Nothing set = no limit. Only the officer's own (manual / calendar) tasks are limited — Billing Exception and CN tasks keep
 * their own rules. Stored as one JSON SystemSetting; pure helpers here, read by the Daily Report outcome checks.
 */

export const RESCHEDULE_LIMIT_SECTIONS = ["SALES", "RECOVERY"] as const;
export type RescheduleLimitSection = (typeof RESCHEDULE_LIMIT_SECTIONS)[number];
export const RESCHEDULE_LIMIT_SETTING = "dailyWork.rescheduleLimits";
export const RESCHEDULE_LIMIT_BOUNDS = { min: 1, max: 90 } as const;

export interface SectionRescheduleLimits { default: number | null; states: Record<string, number>; officers: Record<string, number> }
export type DailyRescheduleLimits = Record<RescheduleLimitSection, SectionRescheduleLimits>;
export type LimitSource = "OFFICER" | "STATE" | "SECTION";
export interface ResolvedLimit { days: number; source: LimitSource }

export const emptySectionLimits = (): SectionRescheduleLimits => ({ default: null, states: {}, officers: {} });
export const emptyRescheduleLimits = (): DailyRescheduleLimits => ({ SALES: emptySectionLimits(), RECOVERY: emptySectionLimits() });

/** A whole number of days within bounds, else null (blank / invalid = not set). */
export function cleanLimitDays(value: unknown): number | null {
  const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return typeof n === "number" && Number.isInteger(n) && n >= RESCHEDULE_LIMIT_BOUNDS.min && n <= RESCHEDULE_LIMIT_BOUNDS.max ? n : null;
}

function cleanMap(raw: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [id, v] of Object.entries(raw as Record<string, unknown>)) {
    const days = cleanLimitDays(v);
    if (id && days !== null) out[id] = days;
  }
  return out;
}

/** Read the stored setting tolerantly: anything malformed is treated as "not set" (never blocks a reschedule by accident). */
export function parseRescheduleLimits(raw: string | null | undefined): DailyRescheduleLimits {
  const limits = emptyRescheduleLimits();
  if (!raw) return limits;
  let data: unknown;
  try { data = JSON.parse(raw); } catch { return limits; }
  if (!data || typeof data !== "object") return limits;
  for (const section of RESCHEDULE_LIMIT_SECTIONS) {
    const s = (data as Record<string, unknown>)[section] as Record<string, unknown> | undefined;
    if (!s || typeof s !== "object") continue;
    limits[section] = { default: cleanLimitDays(s.default), states: cleanMap(s.states), officers: cleanMap(s.officers) };
  }
  return limits;
}

export const hasAnyRescheduleLimit = (limits: DailyRescheduleLimits): boolean =>
  RESCHEDULE_LIMIT_SECTIONS.some((s) => limits[s].default !== null || Object.keys(limits[s].states).length > 0 || Object.keys(limits[s].officers).length > 0);

export const isLimitSection = (section: string): section is RescheduleLimitSection => (RESCHEDULE_LIMIT_SECTIONS as readonly string[]).includes(section);

/** Does the limit apply to this task at all? Sales / Recovery section, and only the officer's own tasks (not Billing Exception / CN). */
export const limitAppliesTo = (section: string, unitType: OutcomeUnitType): boolean => isLimitSection(section) && !outcomeUnitIsAuto(unitType);

/** The limit for one officer in one section: officer setting, else their state's, else the section default; null = no limit. */
export function resolveRescheduleLimit(limits: DailyRescheduleLimits, section: string, officerId: string, stateId: string | null | undefined): ResolvedLimit | null {
  if (!isLimitSection(section)) return null;
  const s = limits[section];
  if (s.officers[officerId] != null) return { days: s.officers[officerId]!, source: "OFFICER" };
  if (stateId && s.states[stateId] != null) return { days: s.states[stateId]!, source: "STATE" };
  if (s.default != null) return { days: s.default, source: "SECTION" };
  return null;
}

export function addDaysIso(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** The latest date allowed by `days` counted from today. */
export const limitMaxDate = (today: string, days: number): string => addDaysIso(today, days);
