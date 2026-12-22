/** Auto Task Management → Manual Tasks: the Daily Work sections an Admin can assign a task in (in this order). Scheme Conversion tasks come from Scheme Planning, not from here. */
export const MANUAL_TASK_SECTIONS = ["SALES", "RECOVERY", "APPOINTMENT", "VISITS", "OTHERS"] as const;
export type ManualTaskSection = (typeof MANUAL_TASK_SECTIONS)[number];
