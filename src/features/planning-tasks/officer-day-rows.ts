import { rowTaskType, sectionSavedAsNoPlan } from "@/lib/daily-work";
import type { OfficerOpenTask } from "./manual-tasks.server";

export type DaySection = "SALES" | "RECOVERY" | "APPOINTMENT" | "VISITS" | "OTHERS" | "PLANNING";
export const DAY_SECTIONS: readonly DaySection[] = ["SALES", "RECOVERY", "APPOINTMENT", "VISITS", "OTHERS", "PLANNING"];
/** Task-type words for the rows (from Edit Labels). */
export interface RowLabels { billing: string; auto: string; calendar: string; manual: string; kind: Record<OfficerOpenTask["kind"], string> }

/** The officer's submitted day (GET /api/daily-work/review): the Daily Plan, and the Daily Report once it is submitted. Only the fields this view reads. */
interface DayDealerRow { entryId?: string; dealerId: string; dealerName: string; todaysPlan: number | null; todaysActual: number | null; entryType?: "REGULAR" | "SCHEME"; paymentMode?: "CHEQUE" | "UPI" | "NEFT_RTGS" | "CASH" | null; recoverySource?: "BILLING_EXCEPTION" | "CN_REQUEST" | null }
interface DayDealers { dealers: DayDealerRow[]; autoTaskEntryIds?: string[]; calendarEntryIds?: string[] }
interface DayAppointment { rowId: string; entryId?: string; dealerName: string; marketName: string; reportedDealerName?: string; status: string | null }
interface DaySummary { batches?: { noPlanSections: string | null }[]; dealerVisits: number; newPartyVisits: number; others: string; visitsEntered: boolean; actualDealerVisits?: number | null; actualNewPartyVisits?: number | null }
export interface OfficerDay {
  officerId: string; workDate: string; reportSubmitted: boolean;
  sales: DayDealers; recovery: DayDealers; appointment: { rows: DayAppointment[] }; conversion: { rows: never[] }; summary: DaySummary;
}

/** One row of a Daily Plan section: either a row of the officer's submitted plan, or an open task not (yet) in it. */
export interface PlanRow {
  key: string; task: OfficerOpenTask | null;
  first: string | number | null; taskType?: string; amount?: number | null; paymentMode?: string | null; market?: string | null;
  dealerVisits?: number | null; newPartyVisits?: number | null; text?: string | null; createdBy: string | null; overdue: boolean;
}

/**
 * Build each section's Daily Plan rows: the submitted plan's rows first, then the open tasks of the date that the plan does not already hold.
 * A Manual task is in the plan when its Daily Work row is one of the plan's rows (Visits / Others tasks live in the plan's summary row, so a placed one is covered by
 * the plan's own counts and text); a Billing task is in the plan when the plan has a Billing recovery row for the same dealer.
 */
export function planRows(onDay: readonly OfficerOpenTask[], planDay: OfficerDay | null, L: RowLabels): Record<DaySection, PlanRow[]> {
  const out = Object.fromEntries(DAY_SECTIONS.map((s) => [s, [] as PlanRow[]])) as Record<DaySection, PlanRow[]>;
  const planEntries = new Set<string>();
  const billingDealers = new Set<string>();
  if (planDay) {
    for (const [section, data] of [["SALES", planDay.sales], ["RECOVERY", planDay.recovery]] as const) {
      const auto = new Set(data.autoTaskEntryIds ?? []), calendar = new Set(data.calendarEntryIds ?? []);
      for (const r of data.dealers) {
        if (r.entryId) planEntries.add(r.entryId);
        if (r.recoverySource === "BILLING_EXCEPTION") billingDealers.add(r.dealerId);
        const type = r.recoverySource === "BILLING_EXCEPTION" ? L.billing : (() => { const k = rowTaskType(!!r.entryId && auto.has(r.entryId), !!r.entryId && calendar.has(r.entryId)); return k === "AUTO" ? L.auto : k === "CALENDAR" ? L.calendar : L.manual; })();
        out[section].push({ key: `plan:${r.entryId ?? r.dealerId}`, task: null, first: r.dealerName, taskType: type, amount: r.todaysPlan, createdBy: null, overdue: false });
      }
    }
    for (const r of planDay.appointment.rows) {
      if (r.entryId) planEntries.add(r.entryId);
      out.APPOINTMENT.push({ key: `plan:${r.rowId}`, task: null, first: r.dealerName || "—", market: r.marketName || null, createdBy: null, overdue: false });
    }
    const s = planDay.summary;
    if (!sectionSavedAsNoPlan(s.batches, "VISITS") && (s.dealerVisits > 0 || s.newPartyVisits > 0)) out.VISITS.push({ key: "plan:visits", task: null, first: s.dealerVisits, dealerVisits: s.dealerVisits, newPartyVisits: s.newPartyVisits, createdBy: null, overdue: false });
    if (s.others.trim()) out.OTHERS.push({ key: "plan:others", task: null, first: null, text: s.others, createdBy: null, overdue: false });
  }
  for (const t of onDay) {
    const section = (DAY_SECTIONS.includes(t.section as DaySection) ? t.section : "OTHERS") as DaySection;
    const inPlan = !!planDay && (t.kind === "MANUAL" ? !!t.entryId && (planEntries.has(t.entryId) || section === "VISITS" || section === "OTHERS") : t.kind === "BILLING" ? !!t.dealerId && billingDealers.has(t.dealerId) : false);
    if (inPlan) continue;
    out[section].push({
      key: `${t.kind}:${t.id}`, task: t, first: t.kind === "PLANNING" ? t.title : section === "VISITS" ? (t.dealerVisits ?? 0) : section === "OTHERS" ? null : (t.dealerName ?? "—"),
      taskType: L.kind[t.kind], amount: t.amount, paymentMode: t.paymentMode, market: t.marketName, dealerVisits: t.dealerVisits, newPartyVisits: t.newPartyVisits,
      text: t.details, createdBy: t.createdBy, overdue: t.overdue,
    });
  }
  return out;
}

