/**
 * Shared Recovery totals — the SINGLE source of the Month/Week roll-up math.
 *
 * The exact formulas that used to live in `recovery-workspace.tsx` now live here so the editing
 * workspace AND the read-only Territory Recovery view compute totals the same way (no duplication).
 * Behaviour is preserved via two knobs:
 *   - `resolve(d)` / `resolve(d, week)` — how a dealer's plan/running values are read. The workspace
 *     passes the live edit map (falling back to stored); Territory passes the stored values.
 *   - `pctMode` — the workspace keeps its existing "sum of per-dealer ratios"; Territory uses the
 *     mathematically-correct officer-level ratio (Σ running-recovery / Σ running-O/S).
 */

export interface RecoveryCalcDealer {
  dealerId: string;
  outstanding: number;
  outstandingTillDate: number;
  overdue: number;
  due: number;
  running: number;
  runningTillDate: number;
  srCr: number;
  liveRecovery: number;
  actualRunningRecovery: number;
  monthRecoveryPlan: number;
  monthRunningRecovery: number;
  /** Receipts actually collected per business week of the plan month (excludes SR/CR). */
  receiptsByWeek?: Record<number, number>;
  /** Day Book SR/CR credit notes per business week of the plan month. */
  srCrByWeek?: Record<number, number>;
  weeks: Record<number, { weekRecoveryPlan: number; weekRunningRecovery: number; weekNoPlan?: boolean }>;
  dueByWeek: Record<number, number>;
}

export interface RecoveryValue { plan: number; running: number }
export type PctMode = "sumOfRatios" | "ratioOfSums";

/** Read a dealer's stored MONTH plan/running (used by the read-only Territory view). */
export function storedMonth(d: RecoveryCalcDealer): RecoveryValue {
  return { plan: d.monthRecoveryPlan, running: d.monthRunningRecovery };
}
/**
 * Date range shown under a week label in Week View, e.g. "1–7". The days come from the server's business-week definition
 * (businessWeekDayRange: 1–7, 8–14, 15–22, 23–month end), so the label always matches the dates the week's data and lock cover.
 */
export function weekRangeLabel(w: { weekNo?: number; startDay: number; endDay: number } | undefined): string {
  if (!w) return "";
  // The last business week runs to the month end, whatever its length — shown as "End" rather than 28 / 29 / 30 / 31.
  return w.weekNo === 4 ? `${w.startDay}–End` : `${w.startDay}–${w.endDay}`;
}

/** Read a dealer's stored values for a given WEEK (used by the read-only Territory view). */
export function storedWeek(d: RecoveryCalcDealer, w: number): RecoveryValue {
  const wk = d.weeks[w];
  return wk ? { plan: wk.weekRecoveryPlan, running: wk.weekRunningRecovery } : { plan: 0, running: 0 };
}

export interface RecoveryMonthTotals {
  outstanding: number;
  outstandingTillDate: number;
  overdue: number;
  due: number;
  recoveryPlan: number;
  runningOs: number;
  runningOsTillDate: number;
  runningRecoveryPlan: number;
  recoveryPct: number;
  srCr: number;
  liveRecovery: number;
  actualRunningRecovery: number;
  monthTotal: number;
}

/** Month View totals — identical to the original workspace reduce, with `pctMode` selecting the % rule. */
export function recoveryMonthTotals<D extends RecoveryCalcDealer>(dealers: D[], resolve: (d: D) => RecoveryValue, pctMode: PctMode): RecoveryMonthTotals {
  const t: RecoveryMonthTotals = {
    outstanding: 0, outstandingTillDate: 0, overdue: 0, due: 0, recoveryPlan: 0, runningOs: 0, runningOsTillDate: 0,
    runningRecoveryPlan: 0, recoveryPct: 0, srCr: 0, liveRecovery: 0, actualRunningRecovery: 0, monthTotal: 0,
  };
  let sumRatio = 0;
  for (const d of dealers) {
    const v = resolve(d);
    t.outstanding += d.outstanding;
    t.outstandingTillDate += d.outstandingTillDate;
    t.overdue += d.overdue;
    t.due += d.due;
    t.recoveryPlan += v.plan;
    t.runningOs += d.running;
    t.runningOsTillDate += d.runningTillDate;
    t.runningRecoveryPlan += v.running;
    sumRatio += d.running > 0 ? v.running / d.running : 0;
    t.srCr += d.srCr;
    t.liveRecovery += d.liveRecovery;
    t.actualRunningRecovery += d.actualRunningRecovery;
    t.monthTotal += v.plan + v.running;
  }
  t.recoveryPct = pctMode === "sumOfRatios" ? sumRatio : t.runningOs > 0 ? t.runningRecoveryPlan / t.runningOs : 0;
  return t;
}

/** Cumulative plan+running through the selected week (Week View "Weekly Plan Till Date"). */
export function weekTillDate<D extends RecoveryCalcDealer>(d: D, weekNo: number, resolve: (d: D, w: number) => RecoveryValue): number {
  let t = 0;
  for (let w = 1; w <= weekNo; w++) {
    const v = resolve(d, w);
    t += v.plan + v.running;
  }
  return t;
}
/** Plan+running across ALL weeks (Week View "Diff" vs the month total). */
export function weekAll<D extends RecoveryCalcDealer>(d: D, weekCount: number, resolve: (d: D, w: number) => RecoveryValue): number {
  let t = 0;
  for (let w = 1; w <= weekCount; w++) {
    const v = resolve(d, w);
    t += v.plan + v.running;
  }
  return t;
}

export interface RecoveryWeekTotals {
  outstanding: number;
  overdue: number;
  due: number;
  recoveryPlan: number;
  runningMonthPlan: number;
  weeklyPlanTillDate: number;
  runningPlanThisWeek: number;
  weekTotal: number;
  /** Month plan not yet spread across the weeks (Territory Recovery "Diff"). */
  diff: number;
}

/** Recovery Week View row: month status + this week's performance for one dealer. */
export interface WeekViewFigures {
  monthPlan: number;
  /** Month receipts + month SR/CN. */
  monthActual: number;
  /** Month Plan − Month Actual, never below 0. */
  monthPendency: number;
  weekPlan: number;
  weekActual: number;
  weekSrCn: number;
  /** (Week Actual + SR/CN) ÷ Week Plan × 100; null when there is no plan for the week. */
  weekPercent: number | null;
}

export const weekRecoveryPercent = (collected: number, plan: number): number | null => (plan > 0 ? (collected / plan) * 100 : null);

export function weekViewFigures(d: RecoveryCalcDealer, weekNo: number, weekPlan: number): WeekViewFigures {
  const monthPlan = d.monthRecoveryPlan + d.monthRunningRecovery;
  const monthActual = d.liveRecovery + d.srCr;
  const weekActual = d.receiptsByWeek?.[weekNo] ?? 0;
  const weekSrCn = d.srCrByWeek?.[weekNo] ?? 0;
  return { monthPlan, monthActual, monthPendency: Math.max(0, monthPlan - monthActual), weekPlan, weekActual, weekSrCn, weekPercent: weekRecoveryPercent(weekActual + weekSrCn, weekPlan) };
}

/** Week View footer: column sums (pendency summed per dealer, so one dealer's surplus never hides another's shortfall); % from the summed figures. */
export function weekViewTotals<D extends RecoveryCalcDealer>(dealers: D[], weekNo: number, weekPlan: (d: D) => number): WeekViewFigures & { due: number } {
  const t = { due: 0, monthPlan: 0, monthActual: 0, monthPendency: 0, weekPlan: 0, weekActual: 0, weekSrCn: 0, weekPercent: null as number | null };
  for (const d of dealers) {
    const f = weekViewFigures(d, weekNo, weekPlan(d));
    t.due += d.dueByWeek?.[weekNo] ?? 0;
    t.monthPlan += f.monthPlan; t.monthActual += f.monthActual; t.monthPendency += f.monthPendency;
    t.weekPlan += f.weekPlan; t.weekActual += f.weekActual; t.weekSrCn += f.weekSrCn;
  }
  t.weekPercent = weekRecoveryPercent(t.weekActual + t.weekSrCn, t.weekPlan);
  return t;
}

/** Week View totals — identical to the original workspace reduce. */
export function recoveryWeekTotals<D extends RecoveryCalcDealer>(dealers: D[], resolve: (d: D, w: number) => RecoveryValue, weekNo: number, weekCount: number): RecoveryWeekTotals {
  const t: RecoveryWeekTotals = { outstanding: 0, overdue: 0, due: 0, recoveryPlan: 0, runningMonthPlan: 0, weeklyPlanTillDate: 0, runningPlanThisWeek: 0, weekTotal: 0, diff: 0 };
  for (const d of dealers) {
    const v = resolve(d, weekNo);
    const monthTotal = d.monthRecoveryPlan + d.monthRunningRecovery;
    t.outstanding += d.outstanding;
    t.overdue += d.overdue;
    t.due += d.dueByWeek?.[weekNo] ?? 0;
    t.recoveryPlan += v.plan;
    t.runningMonthPlan += d.monthRunningRecovery;
    t.weeklyPlanTillDate += weekTillDate(d, weekNo, resolve);
    t.runningPlanThisWeek += v.running;
    t.weekTotal += v.plan + v.running;
    t.diff += monthTotal - weekAll(d, weekCount, resolve);
  }
  return t;
}
