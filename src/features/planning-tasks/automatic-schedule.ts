import { z } from "zod";

export const scheduleRules = [
  { key: "monthlySales", label: "Monthly Sales Plan", type: "MONTHLY_SALES", day: 2 },
  { key: "monthlyRecovery", label: "Monthly Recovery Plan", type: "MONTHLY_RECOVERY", day: 2 },
  { key: "monthlyParty", label: "Monthly Party Plan", type: "PARTY_MONTHLY", day: 2 },
  { key: "week1", label: "Weekly Recovery · Week 1", type: "WEEKLY_RECOVERY", week: 1, day: 2 },
  { key: "week2", label: "Weekly Recovery · Week 2", type: "WEEKLY_RECOVERY", week: 2, day: 7 },
  { key: "week3", label: "Weekly Recovery · Week 3", type: "WEEKLY_RECOVERY", week: 3, day: 14 },
  { key: "week4", label: "Weekly Recovery · Week 4", type: "WEEKLY_RECOVERY", week: 4, day: 22 },
] as const;

const rule = z.object({ enabled: z.boolean(), day: z.number().int().min(1).max(31) }).strict();
export const automaticScheduleSchema = z.object({
  monthlySales: rule, monthlyRecovery: rule, monthlyParty: rule,
  week1: rule, week2: rule, week3: rule, week4: rule,
}).strict();
export type AutomaticSchedule = z.infer<typeof automaticScheduleSchema>;
export const defaultAutomaticSchedule = Object.fromEntries(
  scheduleRules.map(({ key, day }) => [key, { enabled: true, day }]),
) as AutomaticSchedule;

export interface AutomaticRun {
  date: string;
  sent: number;
  sentTasks?: { title: string; officerName: string }[];
  skipped: { title: string; reason: string; officerName: string }[];
}

export function rulesDueOn(schedule: AutomaticSchedule, date: string) {
  const [year, month, day] = date.split("-").map(Number);
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return scheduleRules.filter(({ key }) => schedule[key].enabled && Math.min(schedule[key].day, lastDay) === day);
}
