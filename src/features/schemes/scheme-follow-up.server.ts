import "server-only";
import { effectiveBookingAmount } from "@/lib/scheme-installments";
import { billFinancialScope } from "./scheme-bills.server";
import { SchemeEnrollmentStatus } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { currentBusinessDate } from "@/lib/daily-work";
import { ApiError, type AuthContext } from "@/lib/http";
import { getOfficerScope, assertOfficerInScope } from "@/lib/scope";
import { loadDealerAliasNameMap } from "@/lib/dealer-display-name.server";
import { BUSINESS_WEEK_COUNT, businessWeekDayRange } from "@/features/recovery/service.server";
import { derivedInstallmentSchedule, installmentBaseDate, type InstallmentRuleRow } from "./scheme-enrolled.server";
// Phase 6: Product/Value achievement follow-up REUSES the Phase 4 authoritative engine (pure calculations)
// and its batched DB loaders (requirements + active-scope sales). No achievement maths is duplicated here.
import { loadSchemeRequirements, loadActiveSchemeSales, loadSchemeOptionConfig } from "./scheme-achievement.server";
import {
  installmentPaidTotal,
  schemeProductAchievement,
  schemeValueAchievement,
  combineDealerProduct,
  combineDealerValue,
  type DealerProductAchievement,
  type DealerValueAchievement,
  type SchemeProductAchievement,
  type SchemeValueAchievement,
} from "@/lib/scheme-achievement";
import {
  effectiveValueWithGST,
  effectiveOptionTarget,
  dealerOptionAchievement,
  type OptionAchievementType,
} from "@/lib/scheme-options";
import { effectiveProceedingSchemeUnits, effectiveProductQuantityTarget } from "@/lib/scheme-plan-quantity";

/**
 * FOLLOW-UP PLANS — the recovery layer over enrolled schemes (Scheme Follow-up + Dealer Follow-up).
 *
 * STRICTLY READ-ONLY. This module never writes: it does not call `ensureInstances`,
 * `ensureInstanceInstallments` or any create/update/delete. Opening, filtering, expanding, downloading or
 * sharing a follow-up report can therefore never create instances or installment rows, touch billing
 * dates, or change conversion/approval/enrollment state. Where an instance has no persisted installment
 * rows yet, the schedule is DERIVED IN MEMORY from the scheme's installment rules with
 * `derivedInstallmentSchedule` — the very function `ensureInstanceInstallments` persists — so the numbers
 * shown here and the rows the Enrolled Scheme view later generates cannot disagree.
 *
 * BUSINESS RULES (all decided by rahmani for Requirement 3; nothing here is inferred):
 *  1. Row scope — ENROLLED plans only (`enrollmentStatus = ENROLLED`), inside the caller's officer scope.
 *  2. Month/Week is a FINANCIAL SNAPSHOT (a cutoff), not an "activity in this period" filter. A dealer
 *     with an unpaid March installment still appears when August is selected.
 *  3. Total Due  = Σ plannedAmount where plannedDate ≤ period end AND ≤ today ("due till date").
 *  4. Total Paid = Σ receivedAmount where receivedDate ≤ period end, PLUS the Admin-confirmed booking
 *     amount, which is treated as DATELESS (counted in every cumulative snapshot, never in the
 *     Month/Week Actual columns). Received amounts recorded without a date are treated the same way.
 *  5. Only the Admin-confirmed booking amount (`adminBookingAmount`) counts as money received; the
 *     SO-entered `soBookingAmount` never contributes. Booking does NOT increase Total Due, because the
 *     installment schedule already represents the full scheme value.
 *  6. Pending = max(Total Due − Total Paid, 0). Pending % = Pending ÷ Total Due (null when Due = 0).
 *  7. Month Due/Actual = the selected calendar month's own range; Week Due/Actual = the selected business
 *     week's range. Both are null (rendered as an em dash) when All months / All weeks is selected.
 *  8. Scheme Amount is INSTANCE-BASED: Σ schemeValueWithGST × (instances that exist). Legacy plans keep
 *     only Instance 1 even when `numberOfSchemes` > 1, so a unit-based amount would exceed every rupee any
 *     schedule can ever account for. Identical to unit-based on fully expanded new-flow plans.
 *  9. Every ENROLLED dealer in scope is listed (including fully settled ones), sorted pending-first.
 * 10. Weeks reuse the app's ONE business-week definition (`businessWeekDayRange`): W1 1–7, W2 8–14,
 *     W3 15–22, W4 23–end of month. There is never a Week 5.
 *
 * Role scope is enforced SERVER-SIDE by `getOfficerScope` (Admin = all, SO = own plans, RM = own + the
 * SOs in the RM's group); the browser never filters for security.
 */

/* --------------------------------- Query / period --------------------------------- */

export type FollowUpMonth = "all" | string; // "all" | "YYYY-MM"
export type FollowUpWeek = "all" | 1 | 2 | 3 | 4;

export interface FollowUpQuery {
  month: FollowUpMonth;
  week: FollowUpWeek;
  /** RM "Team Schemes → one Sales Officer" narrowing. Server-validated against the caller's scope. */
  officerId?: string;
}

export interface FollowUpPeriod {
  month: FollowUpMonth;
  week: FollowUpWeek;
  monthLabel: string;
  weekLabel: string | null;
  weekFrom: string | null;
  weekTo: string | null;
  /** The day the position is stated for — the period end, or today while the period is still running. */
  snapshotDate: string;
  /** Effective due cutoff — min(period end, today). */
  dueCutoff: string;
}

export interface FollowUpMonthOption {
  value: string; // YYYY-MM
  label: string;
}

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

/** Parse + validate the month/week query. Anything malformed is a 422, never a silent default. */
export function parseFollowUpQuery(params: URLSearchParams): FollowUpQuery {
  const rawMonth = (params.get("month") ?? "all").trim();
  if (rawMonth !== "all" && !MONTH_RE.test(rawMonth)) throw new ApiError(422, "Invalid month — expected YYYY-MM or 'all'");
  const rawWeek = (params.get("week") ?? "all").trim();
  let week: FollowUpWeek = "all";
  if (rawWeek !== "all") {
    const n = Number(rawWeek);
    if (!Number.isInteger(n) || n < 1 || n > BUSINESS_WEEK_COUNT) throw new ApiError(422, `Invalid week — expected 1–${BUSINESS_WEEK_COUNT} or 'all'`);
    week = n as FollowUpWeek;
  }
  // A week only means something inside a month; All months implies All weeks.
  const officerId = (params.get("officerId") ?? "").trim() || undefined;
  return { month: rawMonth === "all" ? "all" : rawMonth, week: rawMonth === "all" ? "all" : week, officerId };
}

const endOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999);
const monthKeyOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
const monthLabelOf = (key: string) =>
  new Date(Number(key.slice(0, 4)), Number(key.slice(5, 7)) - 1, 1).toLocaleDateString("en-IN", { month: "long", year: "numeric" });

interface Range {
  from: Date;
  to: Date;
}

interface Windows {
  period: FollowUpPeriod;
  dueCutoff: Date; // cumulative Total Due: plannedDate ≤ this (= min(period end, today))
  paidCutoff: Date; // cumulative Total Paid: receivedDate ≤ this (= period end)
  month: Range | null; // Month Due / Month Actual window
  week: Range | null; // Week Due / Week Actual window
}

/** Resolve the selected month/week into the four windows every figure is computed from. */
export function resolveWindows(q: FollowUpQuery, now: Date): Windows {
  const today = endOfDay(new Date(`${currentBusinessDate(now)}T00:00:00`)); // the India calendar day — a UTC server is still on yesterday until 5:30 am
  if (q.month === "all") {
    return {
      period: {
        month: "all", week: "all", monthLabel: "All months", weekLabel: null, weekFrom: null, weekTo: null,
        snapshotDate: today.toISOString(), dueCutoff: today.toISOString(),
      },
      dueCutoff: today, paidCutoff: today, month: null, week: null,
    };
  }
  const year = Number(q.month.slice(0, 4));
  const month0 = Number(q.month.slice(5, 7)) - 1;
  const monthRange: Range = { from: new Date(year, month0, 1, 0, 0, 0, 0), to: new Date(year, month0 + 1, 0, 23, 59, 59, 999) };

  let weekRange: Range | null = null;
  if (q.week !== "all") {
    const { startDay, endDay } = businessWeekDayRange(q.week, year, month0);
    weekRange = { from: new Date(year, month0, startDay, 0, 0, 0, 0), to: new Date(year, month0, endDay, 23, 59, 59, 999) };
  }
  const periodEnd = weekRange ? weekRange.to : monthRange.to;
  const dueCutoff = periodEnd.getTime() < today.getTime() ? periodEnd : today;
  return {
    period: {
      month: q.month,
      week: q.week,
      monthLabel: monthLabelOf(q.month),
      weekLabel: q.week === "all" ? null : `Week ${q.week}`,
      weekFrom: weekRange?.from.toISOString() ?? null,
      weekTo: weekRange?.to.toISOString() ?? null,
      snapshotDate: dueCutoff.toISOString(), // never a day that has not happened yet
      dueCutoff: dueCutoff.toISOString(),
    },
    dueCutoff,
    paidCutoff: periodEnd,
    month: monthRange,
    week: weekRange,
  };
}

/* --------------------------------- Loading --------------------------------- */

const money = (n: unknown): number => (n == null ? 0 : Number(n.toString()));
const round2 = (n: number) => Math.round(n * 100) / 100;
const DAY_MS = 24 * 60 * 60 * 1000;
const inRange = (d: Date | null, r: Range | null): boolean => !!d && !!r && d.getTime() >= r.from.getTime() && d.getTime() <= r.to.getTime();

/** One installment, whether persisted or derived in memory for display. */
interface ScheduleRow {
  instanceId: string | null;
  billId?: string;
  instanceNumber: number | null;
  billPartNumber?: number | null;
  installmentNumber: number;
  plannedAmount: number;
  plannedDate: Date | null;
  receivedAmount: number | null;
  receivedDate: Date | null;
  derived: boolean; // true = not persisted; shown read-only, never written
}

interface PlanModel {
  planId: string;
  dealerId: string;
  dealerName: string;
  town: string | null;
  village: string | null;
  tehsil: string | null;
  district: string | null;
  mobile: string | null;
  salesOfficerName: string;
  state: string | null;
  schemeId: string;
  schemeName: string;
  schemeValueWithGST: number;
  confirmedSchemeAmount: number;
  verificationPending: boolean;
  instanceCount: number;
  numberOfSchemes: number;
  bookingAmount: number; // Admin-confirmed only
  rows: ScheduleRow[];
  derivedSchedule: boolean; // any instance shown from a derived (not persisted) schedule
  // Phase 10 option snapshot (MULTIPLE_OPTIONS only; null for FIXED). Authoritative, frozen at submission.
  structure: "FIXED" | "MULTIPLE_OPTIONS";
  optionAchievementType: "QUANTITY_BASED" | "VALUE_BASED" | null;
  selectedOptionId: string | null;
  optionLabel: string | null;
  optionTargetQty: number | null;
  optionTargetValue: number | null;
}

/**
 * Load every ENROLLED plan in the caller's scope with its dealer, scheme rules and instance schedules.
 * ONE query per relation level (Prisma nested include) — never a query per dealer/plan/instance.
 */
async function loadPlans(ctx: AuthContext, opts: { dealerId?: string; schemeId?: string; officerId?: string; financial?: boolean } = {}): Promise<PlanModel[]> {
  const scope = await getOfficerScope(ctx);
  // RM narrowing to a single Sales Officer: validate membership server-side, then filter to that officer.
  // This is stricter than (a subset of) the scope, so it never widens access.
  if (opts.officerId) await assertOfficerInScope(ctx, opts.officerId);
  const officerFilter = opts.officerId ? { salesOfficerId: opts.officerId } : scope.all ? {} : { salesOfficerId: { in: scope.ids } };
  const plans = (await prisma.dealerSchemePlan.findMany({
    where: {
      ...(opts.financial === false ? { enrollmentStatus: SchemeEnrollmentStatus.ENROLLED } : billFinancialScope),
      ...(opts.dealerId ? { dealerId: opts.dealerId } : {}),
      ...(opts.schemeId ? { schemeId: opts.schemeId } : {}),
      ...officerFilter,
    },
    select: {
      id: true, dealerId: true, schemeId: true, numberOfSchemes: true, enrollmentStatus: true, billMode: true, adminAmountWithGST: true,
      adminBookingAmount: true, adminVerifiedAt: true, adminBillingDate: true, billingDate: true, expectedBillingDate: true,
      prePlacementDays: true, adminPrePlacementDays: true,
      dealer: { select: { name: true, town: true, village: true, tehsil: true, district: true, mobile: true } },
      salesOfficer: { select: { name: true, group: { select: { name: true } } } },
      selectedOptionId: true, optionLabel: true, optionTargetQty: true, optionTargetValue: true, optionValueWithGST: true, optionBookingAmount: true, installmentBalance: true,
      scheme: { select: { schemeName: true, schemeValueWithGST: true, structure: true, bookingAmount: true, optionAchievementType: true, installmentRules: { select: { installmentNumber: true, calculationType: true, value: true, daysAfterBillingDate: true } } } },
      bills: { select: { id: true, partNumber: true, installments: { select: { installmentNumber: true, plannedAmount: true, plannedDate: true, receivedAmount: true, receivedDate: true } } } },
      instances: {
        select: { id: true, billMode: true, adminAmountWithGST: true, instanceNumber: true, adminBillingDate: true, installments: { select: { bill: { select: { partNumber: true } }, installmentNumber: true, plannedAmount: true, plannedDate: true, receivedAmount: true, receivedDate: true } } },
        orderBy: { instanceNumber: "asc" },
      },
    },
    orderBy: { createdAt: "asc" },
  })) as unknown as {
    id: string; dealerId: string; schemeId: string; numberOfSchemes: number; enrollmentStatus: string; billMode: boolean; adminAmountWithGST: unknown;
    bills: { id: string; partNumber: number; installments: { installmentNumber: number; plannedAmount: unknown; plannedDate: Date | null; receivedAmount: unknown; receivedDate: Date | null }[] }[];
    adminBookingAmount: unknown; adminVerifiedAt: Date | null; adminBillingDate: Date | null; billingDate: Date | null; expectedBillingDate: Date | null;
    prePlacementDays: number | null; adminPrePlacementDays: number | null;
    dealer: { name: string; town: string | null; village: string | null; tehsil: string | null; district: string | null; mobile: string | null };
    salesOfficer: { name: string; group: { name: string } | null };
    selectedOptionId: string | null; optionLabel: string | null; optionTargetQty: unknown; optionTargetValue: unknown; optionValueWithGST: unknown; optionBookingAmount: unknown; installmentBalance: boolean;
    scheme: { schemeName: string; schemeValueWithGST: unknown; structure: string; bookingAmount: unknown; optionAchievementType: string | null; installmentRules: InstallmentRuleRow[] };
    instances: { id: string; billMode: boolean; adminAmountWithGST: unknown; instanceNumber: number; adminBillingDate: Date | null; installments: { bill: { partNumber: number } | null; installmentNumber: number; plannedAmount: unknown; plannedDate: Date | null; receivedAmount: unknown; receivedDate: Date | null }[] }[];
  }[];

  // DISPLAY-only: alias-preferred dealer names for every Follow-up view derived from these base rows (they all
  // read dealerName from here). The dealer id remains the identity used for grouping/aggregation.
  const followUpAliasNames = await loadDealerAliasNameMap(plans.map((p) => p.dealerId));

  return plans.map((p) => {
    // Effective With-GST value: MULTIPLE_OPTIONS uses the plan's option snapshot; FIXED uses the scheme value.
    const gst = effectiveValueWithGST({ structure: p.scheme.structure, schemeValueWithGST: p.scheme.schemeValueWithGST == null ? null : money(p.scheme.schemeValueWithGST), optionValueWithGST: p.optionValueWithGST == null ? null : money(p.optionValueWithGST) });
    const rows: ScheduleRow[] = [];
    let derivedSchedule = false;
    for (const inst of p.billMode ? [] : p.instances) {
      if (inst.installments.length > 0) {
        for (const i of inst.installments) {
          rows.push({
            instanceId: inst.id, instanceNumber: inst.instanceNumber, billPartNumber: i.bill?.partNumber ?? null, installmentNumber: i.installmentNumber,
            plannedAmount: money(i.plannedAmount), plannedDate: i.plannedDate,
            receivedAmount: i.receivedAmount == null ? null : money(i.receivedAmount), receivedDate: i.receivedDate,
            derived: false,
          });
        }
        continue;
      }
      if (inst.billMode) continue; // Pending bills have no schedule; never derive from an SO/legacy date.
      // No rows persisted yet — DERIVE the schedule for display only (never written).
      const billing = installmentBaseDate(p, inst);
      const derived = derivedInstallmentSchedule(p.scheme.installmentRules, gst, billing, effectiveBookingAmount(p.scheme.structure, money(p.scheme.bookingAmount), p.optionBookingAmount == null ? null : money(p.optionBookingAmount)), p.installmentBalance);
      if (derived.length > 0) derivedSchedule = true;
      for (const d of derived) {
        rows.push({
          instanceId: inst.id, instanceNumber: inst.instanceNumber, installmentNumber: d.installmentNumber,
          plannedAmount: d.plannedAmount, plannedDate: d.plannedDate, receivedAmount: null, receivedDate: null, derived: true,
        });
      }
    }
    for (const bill of p.bills ?? []) for (const i of bill.installments) rows.push({ instanceId: null, billId: bill.id, instanceNumber: null, billPartNumber: bill.partNumber, installmentNumber: i.installmentNumber, plannedAmount: money(i.plannedAmount), plannedDate: i.plannedDate, receivedAmount: i.receivedAmount == null ? null : money(i.receivedAmount), receivedDate: i.receivedDate, derived: false });
    rows.sort((a, b) => (a.instanceNumber ?? 0) - (b.instanceNumber ?? 0) || (a.billPartNumber ?? 0) - (b.billPartNumber ?? 0) || a.installmentNumber - b.installmentNumber);
    return {
      planId: p.id, dealerId: p.dealerId,
      dealerName: followUpAliasNames.get(p.dealerId) ?? p.dealer.name, town: p.dealer.town, village: p.dealer.village, tehsil: p.dealer.tehsil, district: p.dealer.district, mobile: p.dealer.mobile,
      salesOfficerName: p.salesOfficer.name, state: p.salesOfficer.group?.name ?? null,
      schemeId: p.schemeId, schemeName: p.scheme.schemeName, schemeValueWithGST: gst, confirmedSchemeAmount: p.billMode ? money(p.adminAmountWithGST) : p.instances.reduce((sum, i) => sum + (i.billMode && i.adminAmountWithGST != null ? money(i.adminAmountWithGST) : gst), 0),
      instanceCount: p.instances.length, numberOfSchemes: p.numberOfSchemes || 1,
      bookingAmount: money(p.adminBookingAmount), // Admin-confirmed only; SO-entered amounts never count
      rows, derivedSchedule, verificationPending: (p.billMode || p.instances.some(i => i.billMode)) && p.enrollmentStatus !== "ENROLLED",
      structure: p.scheme.structure as PlanModel["structure"],
      optionAchievementType: (p.scheme.optionAchievementType ?? null) as PlanModel["optionAchievementType"],
      selectedOptionId: p.selectedOptionId,
      optionLabel: p.optionLabel,
      optionTargetQty: p.optionTargetQty == null ? null : money(p.optionTargetQty),
      optionTargetValue: p.optionTargetValue == null ? null : money(p.optionTargetValue),
    };
  });
}

/* --------------------------------- Aggregation --------------------------------- */

export interface FollowUpFigures {
  schemeAmount: number;
  bookingAmount: number;
  totalDue: number;
  installmentsPaid: number;
  totalPaid: number;
  pending: number;
  pendingPct: number | null; // null = zero denominator (nothing due yet) → em dash
  monthDue: number | null; // null = All months
  monthActual: number | null;
  weekDue: number | null; // null = All weeks
  weekActual: number | null;
  installmentsTotal: number;
  installmentsReceived: number;
  /** Phase 4 authoritative rule: an installment is FULLY PAID only when receivedAmount >= plannedAmount
   *  (partial never counts). Displayed as "Scheme Installments = installmentsFullyPaid / installmentsTotal". */
  installmentsFullyPaid: number;
  overdueCount: number;
  nextDueDate: string | null;
  lastPaymentDate: string | null;
  status: string;
  verificationPending?: boolean;
}

/** Snapshot status, using the same vocabulary as the Enrolled Scheme view (evaluated at the cutoff). */
function positionStatus(total: number, received: number, overdue: number): string {
  if (total === 0) return "Enrolled";
  if (received === total) return "Completed";
  if (overdue > 0) return "Overdue";
  if (received > 0) return "Installment Received";
  return "Installment Pending";
}

/** Every figure for a set of schedule rows + their Admin-confirmed booking money, at the selected period. */
function aggregate(rows: ScheduleRow[], schemeAmount: number, bookingAmount: number, w: Windows): FollowUpFigures {
  let totalDue = 0, installmentsPaid = 0, monthDue = 0, monthActual = 0, weekDue = 0, weekActual = 0;
  let received = 0, overdue = 0;
  let nextDue: Date | null = null;
  let lastPaid: Date | null = null;

  for (const r of rows) {
    const paid = r.receivedAmount != null;
    // Cumulative due — planned on/before the period end AND on/before today ("due till date").
    if (r.plannedDate && r.plannedDate.getTime() <= w.dueCutoff.getTime()) {
      totalDue += r.plannedAmount;
      if (!paid) overdue++;
    }
    // Cumulative paid — received on/before the period end. A received amount with no date is treated as
    // dateless money (same rule as booking): it counts cumulatively, never in the period Actual columns.
    if (paid && (r.receivedDate == null || r.receivedDate.getTime() <= w.paidCutoff.getTime())) {
      installmentsPaid += r.receivedAmount as number;
    }
    if (paid) {
      received++;
      if (r.receivedDate && (!lastPaid || r.receivedDate.getTime() > lastPaid.getTime())) lastPaid = r.receivedDate;
    } else if (r.plannedDate && (!nextDue || r.plannedDate.getTime() < nextDue.getTime())) {
      nextDue = r.plannedDate;
    }
    // Period columns — the selected month's / week's own range.
    if (inRange(r.plannedDate, w.month)) monthDue += r.plannedAmount;
    if (paid && inRange(r.receivedDate, w.month)) monthActual += r.receivedAmount as number;
    if (inRange(r.plannedDate, w.week)) weekDue += r.plannedAmount;
    if (paid && inRange(r.receivedDate, w.week)) weekActual += r.receivedAmount as number;
  }

  const due = round2(totalDue);
  const paidTotal = round2(installmentsPaid + bookingAmount); // booking is dateless and always counted
  const pending = round2(Math.max(due - paidTotal, 0));
  // Scheme Installments (Paid / Total) — the shared Phase 4 rule over the SAME schedule rows (received >=
  // planned; partial never counts). Independent of the Total Due / period snapshot maths above.
  const fullyPaid = installmentPaidTotal(rows.map((r) => ({ plannedAmount: r.plannedAmount, receivedAmount: r.receivedAmount })));
  return {
    schemeAmount: round2(schemeAmount),
    bookingAmount: round2(bookingAmount),
    totalDue: due,
    installmentsPaid: round2(installmentsPaid),
    totalPaid: paidTotal,
    pending,
    pendingPct: due > 0 ? pending / due : null,
    monthDue: w.month ? round2(monthDue) : null,
    monthActual: w.month ? round2(monthActual) : null,
    weekDue: w.week ? round2(weekDue) : null,
    weekActual: w.week ? round2(weekActual) : null,
    installmentsTotal: rows.length,
    installmentsReceived: received,
    installmentsFullyPaid: fullyPaid.paid,
    overdueCount: overdue,
    nextDueDate: nextDue ? (nextDue as Date).toISOString() : null,
    lastPaymentDate: lastPaid ? (lastPaid as Date).toISOString() : null,
    status: positionStatus(rows.length, received, overdue),
  };
}

/** Months that actually contain installment or payment activity, newest first, plus the current month. */
function monthOptions(plans: PlanModel[], now: Date): FollowUpMonthOption[] {
  const keys = new Set<string>([monthKeyOf(now)]);
  for (const p of plans) for (const r of p.rows) {
    if (r.plannedDate) keys.add(monthKeyOf(r.plannedDate));
    if (r.receivedDate) keys.add(monthKeyOf(r.receivedDate));
  }
  return [...keys].sort((a, b) => b.localeCompare(a)).map((value) => ({ value, label: monthLabelOf(value) }));
}

/* --------------------------------- Dealer Follow-up --------------------------------- */

export interface DealerSchemeFigures extends FollowUpFigures {
  planId: string;
  schemeId: string;
  schemeName: string;
  instanceCount: number;
  numberOfSchemes: number;
  derivedSchedule: boolean;
}

export interface DealerFollowUpRow extends FollowUpFigures {
  dealerId: string;
  dealerName: string;
  town: string | null;
  mobile: string | null;
  salesOfficerName: string;
  state: string | null;
  schemeCount: number;
  instanceCount: number;
  schemeNames: string[];
  schemes: DealerSchemeFigures[]; // nested rows for the Collapsible View (no extra request)
}

export interface DealerFollowUpList {
  period: FollowUpPeriod;
  months: FollowUpMonthOption[];
  rows: DealerFollowUpRow[];
  totals: FollowUpFigures;
}

/** Sum a set of figures for the footer / parent totals (keeps one definition of "total of totals"). */
function sumFigures(parts: FollowUpFigures[], w: Windows): FollowUpFigures {
  const add = (get: (f: FollowUpFigures) => number) => round2(parts.reduce((s, f) => s + get(f), 0));
  const due = add((f) => f.totalDue);
  const paid = add((f) => f.totalPaid);
  const pending = round2(parts.reduce((s, f) => s + f.pending, 0)); // per-row floors preserved
  const total = parts.reduce((s, f) => s + f.installmentsTotal, 0);
  const received = parts.reduce((s, f) => s + f.installmentsReceived, 0);
  const fullyPaid = parts.reduce((s, f) => s + f.installmentsFullyPaid, 0);
  const overdue = parts.reduce((s, f) => s + f.overdueCount, 0);
  const nextDue = parts.map((f) => f.nextDueDate).filter(Boolean).sort() as string[];
  const lastPaid = parts.map((f) => f.lastPaymentDate).filter(Boolean).sort() as string[];
  return {
    schemeAmount: add((f) => f.schemeAmount),
    bookingAmount: add((f) => f.bookingAmount),
    totalDue: due,
    installmentsPaid: add((f) => f.installmentsPaid),
    totalPaid: paid,
    pending,
    pendingPct: due > 0 ? pending / due : null,
    monthDue: w.month ? add((f) => f.monthDue ?? 0) : null,
    monthActual: w.month ? add((f) => f.monthActual ?? 0) : null,
    weekDue: w.week ? add((f) => f.weekDue ?? 0) : null,
    weekActual: w.week ? add((f) => f.weekActual ?? 0) : null,
    installmentsTotal: total,
    installmentsReceived: received,
    installmentsFullyPaid: fullyPaid,
    overdueCount: overdue,
    nextDueDate: nextDue[0] ?? null,
    lastPaymentDate: lastPaid[lastPaid.length - 1] ?? null,
    verificationPending: parts.some(p => p.verificationPending),
    status: parts.some(p => p.verificationPending) ? "Partial Verification" : positionStatus(total, received, overdue),
  };
}

function financialFigures(p: PlanModel, w: Windows): FollowUpFigures {
  const figures = aggregate(p.rows, p.confirmedSchemeAmount, p.bookingAmount, w);
  return { ...figures, verificationPending: p.verificationPending, ...(p.verificationPending ? { status: "Partial Verification" } : {}) };
}

const bySchemeFigures = (p: PlanModel, w: Windows): DealerSchemeFigures => ({
  ...financialFigures(p, w),
  planId: p.planId, schemeId: p.schemeId, schemeName: p.schemeName,
  instanceCount: p.instanceCount, numberOfSchemes: p.numberOfSchemes, derivedSchedule: p.derivedSchedule,
});

/** Pending-first ordering: dealers/schemes needing recovery follow-up surface at the top. */
const recoveryOrder = <T extends FollowUpFigures & { name: string }>(a: T, b: T): number =>
  (b.pending > 0 ? 1 : 0) - (a.pending > 0 ? 1 : 0) || b.pending - a.pending || a.name.localeCompare(b.name);

/** DEALER FOLLOW-UP — one row per dealer, with their schemes nested for the Collapsible View. */
export async function dealerFollowUp(ctx: AuthContext, q: FollowUpQuery): Promise<DealerFollowUpList> {
  const now = new Date();
  const w = resolveWindows(q, now);
  const plans = await loadPlans(ctx, { officerId: q.officerId });

  const byDealer = new Map<string, PlanModel[]>();
  for (const p of plans) {
    const list = byDealer.get(p.dealerId);
    if (list) list.push(p);
    else byDealer.set(p.dealerId, [p]);
  }

  const rows: DealerFollowUpRow[] = [...byDealer.values()].map((group) => {
    const head = group[0];
    const schemes = group.map((p) => bySchemeFigures(p, w));
    const totals = sumFigures(schemes, w);
    return {
      ...totals,
      dealerId: head.dealerId, dealerName: head.dealerName, town: head.town, mobile: head.mobile,
      salesOfficerName: head.salesOfficerName, state: head.state,
      schemeCount: group.length,
      instanceCount: group.reduce((s, p) => s + p.instanceCount, 0),
      schemeNames: schemes.map((s) => s.schemeName),
      schemes: schemes.sort((a, b) => recoveryOrder({ ...a, name: a.schemeName }, { ...b, name: b.schemeName })),
    };
  });
  rows.sort((a, b) => recoveryOrder({ ...a, name: a.dealerName }, { ...b, name: b.dealerName }));

  return { period: w.period, months: monthOptions(plans, now), rows, totals: sumFigures(rows, w) };
}

/* --------------------------------- Scheme Follow-up --------------------------------- */

export interface SchemeDealerFigures extends FollowUpFigures {
  planId: string;
  dealerId: string;
  dealerName: string;
  town: string | null;
  mobile: string | null;
  salesOfficerName: string;
  instanceCount: number;
}

export interface SchemeFollowUpRow extends FollowUpFigures {
  schemeId: string;
  schemeName: string;
  dealerCount: number;
  instanceCount: number;
  dealers: SchemeDealerFigures[]; // nested rows for the Collapsible View
}

export interface SchemeFollowUpList {
  period: FollowUpPeriod;
  months: FollowUpMonthOption[];
  rows: SchemeFollowUpRow[];
  totals: FollowUpFigures;
}

/** SCHEME FOLLOW-UP — the same recovery position aggregated per scheme, dealers nested. */
export async function schemeFollowUp(ctx: AuthContext, q: FollowUpQuery): Promise<SchemeFollowUpList> {
  const now = new Date();
  const w = resolveWindows(q, now);
  const plans = await loadPlans(ctx, { officerId: q.officerId });

  const byScheme = new Map<string, PlanModel[]>();
  for (const p of plans) {
    const list = byScheme.get(p.schemeId);
    if (list) list.push(p);
    else byScheme.set(p.schemeId, [p]);
  }

  const rows: SchemeFollowUpRow[] = [...byScheme.values()].map((group) => {
    const head = group[0];
    const dealers: SchemeDealerFigures[] = group.map((p) => ({
      ...financialFigures(p, w),
      planId: p.planId, dealerId: p.dealerId, dealerName: p.dealerName, town: p.town, mobile: p.mobile,
      salesOfficerName: p.salesOfficerName, instanceCount: p.instanceCount,
    }));
    return {
      ...sumFigures(dealers, w),
      schemeId: head.schemeId, schemeName: head.schemeName,
      dealerCount: group.length,
      instanceCount: group.reduce((s, p) => s + p.instanceCount, 0),
      dealers: dealers.sort((a, b) => recoveryOrder({ ...a, name: a.dealerName }, { ...b, name: b.dealerName })),
    };
  });
  rows.sort((a, b) => recoveryOrder({ ...a, name: a.schemeName }, { ...b, name: b.schemeName }));

  return { period: w.period, months: monthOptions(plans, now), rows, totals: sumFigures(rows, w) };
}

/* --------------------------------- Dealer drill-down --------------------------------- */

export interface FollowUpInstallmentRow {
  key: string;
  instanceNumber: number | null;
  billPartNumber?: number | null;
  installmentNumber: number;
  plannedAmount: number;
  plannedDate: string | null;
  receivedAmount: number | null;
  receivedDate: string | null;
  status: string; // RECEIVED | OVERDUE | PENDING (derived at the snapshot cutoff)
  daysLate: number | null; // received later than planned, in whole days
  derived: boolean; // schedule shown from the rules; not yet persisted
}

export interface FollowUpPaymentRow {
  key: string;
  schemeName: string;
  instanceNumber: number | null;
  kind: "BOOKING" | "INSTALLMENT";
  billPartNumber?: number | null;
  installmentNumber: number | null;
  amount: number;
  paymentDate: string | null;
  dueDate: string | null;
  status: string;
  daysLate: number | null;
}

export interface DealerFollowUpDetail {
  period: FollowUpPeriod;
  dealer: {
    id: string; name: string; town: string | null; village: string | null; tehsil: string | null; district: string | null;
    mobile: string | null; salesOfficerName: string; state: string | null;
  };
  summary: FollowUpFigures & { schemeCount: number; instanceCount: number };
  schemes: (DealerSchemeFigures & { installments: FollowUpInstallmentRow[] })[];
  payments: FollowUpPaymentRow[];
}

const daysLateOf = (planned: Date | null, receivedAt: Date | null): number | null => {
  if (!planned || !receivedAt) return null;
  const diff = Math.floor((receivedAt.getTime() - planned.getTime()) / DAY_MS);
  return diff > 0 ? diff : 0;
};

/** DEALER DRILL-DOWN — dealer info, summary, scheme-wise breakdown and the payment report. Read-only. */
export async function dealerFollowUpDetail(ctx: AuthContext, dealerId: string, q: FollowUpQuery): Promise<DealerFollowUpDetail> {
  const now = new Date();
  const w = resolveWindows(q, now);
  const plans = await loadPlans(ctx, { dealerId, officerId: q.officerId });
  // Out-of-scope or non-enrolled dealers are indistinguishable from unknown ids — never leak either.
  if (plans.length === 0) throw new ApiError(404, "No enrolled schemes found for this dealer");
  const head = plans[0];

  const schemes = plans
    .map((p) => ({
      ...bySchemeFigures(p, w),
      installments: p.rows.map((r) => ({
        key: `${r.billId ?? r.instanceId}-${r.billPartNumber ?? "legacy"}-${r.installmentNumber}`,
        instanceNumber: r.instanceNumber,
        billPartNumber: r.billPartNumber, installmentNumber: r.installmentNumber,
        plannedAmount: r.plannedAmount,
        plannedDate: r.plannedDate?.toISOString() ?? null,
        receivedAmount: r.receivedAmount,
        receivedDate: r.receivedDate?.toISOString() ?? null,
        status: r.receivedAmount != null ? "RECEIVED" : r.plannedDate && r.plannedDate.getTime() <= w.dueCutoff.getTime() ? "OVERDUE" : "PENDING",
        daysLate: daysLateOf(r.plannedDate, r.receivedDate),
        derived: r.derived,
      })),
    }))
    .sort((a, b) => recoveryOrder({ ...a, name: a.schemeName }, { ...b, name: b.schemeName }));

  // Payment report — Admin-confirmed booking money (dateless) plus every received installment.
  const payments: FollowUpPaymentRow[] = [];
  for (const p of plans) {
    if (p.bookingAmount > 0) {
      payments.push({
        key: `booking-${p.planId}`, schemeName: p.schemeName, instanceNumber: null, kind: "BOOKING", installmentNumber: null,
        amount: p.bookingAmount, paymentDate: null, dueDate: null, status: "Booking received (Admin confirmed)", daysLate: null,
      });
    }
    for (const r of p.rows) {
      if (r.receivedAmount == null) continue;
      if (r.receivedDate && r.receivedDate.getTime() > w.paidCutoff.getTime()) continue; // after the snapshot
      payments.push({
        key: `inst-${r.billId ?? r.instanceId}-${r.billPartNumber ?? "legacy"}-${r.installmentNumber}`,
        schemeName: p.schemeName, instanceNumber: r.instanceNumber, kind: "INSTALLMENT", billPartNumber: r.billPartNumber, installmentNumber: r.installmentNumber,
        amount: r.receivedAmount,
        paymentDate: r.receivedDate?.toISOString() ?? null,
        dueDate: r.plannedDate?.toISOString() ?? null,
        status: (() => {
          const late = daysLateOf(r.plannedDate, r.receivedDate);
          if (late == null) return "Received";
          return late > 0 ? `Received late (${late} day${late === 1 ? "" : "s"})` : "Received on time";
        })(),
        daysLate: daysLateOf(r.plannedDate, r.receivedDate),
      });
    }
  }
  payments.sort((a, b) => (b.paymentDate ?? "").localeCompare(a.paymentDate ?? "") || a.schemeName.localeCompare(b.schemeName));

  const totals = sumFigures(schemes, w);
  return {
    period: w.period,
    dealer: {
      id: head.dealerId, name: head.dealerName, town: head.town, village: head.village, tehsil: head.tehsil, district: head.district,
      mobile: head.mobile, salesOfficerName: head.salesOfficerName, state: head.state,
    },
    summary: { ...totals, schemeCount: plans.length, instanceCount: plans.reduce((s, p) => s + p.instanceCount, 0) },
    schemes,
    payments,
  };
}

/* ============================================================================================
 * ACHIEVEMENT FOLLOW-UP (Phase 6) — Product Based + Value Based, for both Scheme and Dealer views.
 *
 * These consume the Phase 4 AUTHORITATIVE engine: requirements + ACTIVE-scope sales are loaded with the
 * Phase 4 batched loaders, and every Required/Achieved/Remaining/Completed/Progress number is produced by
 * the pure functions in `@/lib/scheme-achievement`. Nothing is recalculated here. The enrolled dealer set
 * comes from `loadPlans` (the same ENROLLED + officer-scope loader the installment views use), so RM "Team
 * → one Sales Officer" narrowing is honoured identically and non-enrolled dealers never contribute.
 *
 * Schemes with requirementType = NONE have no Product/Value requirement and are simply omitted from these
 * views (the Installment view still lists them). A valid Product/Value scheme with zero SchemeSale rows,
 * and enrolled dealers with zero sales, are RETAINED with achievement 0 (Phase 4 behaviour).
 * ============================================================================================ */

interface DealerMeta { dealerName: string; town: string | null; salesOfficerName: string; state: string | null; mobile: string | null }

/** Batched product-name lookup for the requirement products shown in the expanded detail. One query. */
async function loadProductNames(productIds: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (productIds.length === 0) return out;
  const rows = (await prisma.product.findMany({ where: { id: { in: productIds } }, select: { id: true, name: true } })) as { id: string; name: string }[];
  for (const r of rows) out.set(r.id, r.name);
  return out;
}

interface AchievementContext {
  dealerMeta: Map<string, DealerMeta>;
  schemeName: Map<string, string>;
  enrolledByScheme: Map<string, Set<string>>;
  proceedingUnitsByScheme: Map<string, Map<string, number>>;
  requirements: Awaited<ReturnType<typeof loadSchemeRequirements>>;
  sales: Awaited<ReturnType<typeof loadActiveSchemeSales>>;
  relevant: string[]; // scheme ids whose requirementType matches the requested type
  productName: Map<string, string>;
}

/**
 * Shared loader for the achievement views: the caller's ENROLLED plans (scope + officer honoured), each
 * scheme's requirement + ACTIVE sales, filtered to the requested requirement type, plus product names.
 */
async function loadAchievementContext(ctx: AuthContext, q: FollowUpQuery, type: "PRODUCT_BASED" | "VALUE_BASED"): Promise<AchievementContext> {
  const plans = await loadPlans(ctx, { officerId: q.officerId, financial: false });
  const dealerMeta = new Map<string, DealerMeta>();
  const schemeName = new Map<string, string>();
  const enrolledByScheme = new Map<string, Set<string>>();
  const proceedingUnitsByScheme = new Map<string, Map<string, number>>();
  for (const p of plans) {
    if (!dealerMeta.has(p.dealerId)) dealerMeta.set(p.dealerId, { dealerName: p.dealerName, town: p.town, salesOfficerName: p.salesOfficerName, state: p.state, mobile: p.mobile });
    schemeName.set(p.schemeId, p.schemeName);
    let set = enrolledByScheme.get(p.schemeId);
    if (!set) { set = new Set(); enrolledByScheme.set(p.schemeId, set); }
    set.add(p.dealerId);
    let units = proceedingUnitsByScheme.get(p.schemeId);
    if (!units) { units = new Map(); proceedingUnitsByScheme.set(p.schemeId, units); }
    units.set(p.dealerId, (units.get(p.dealerId) ?? 0) + effectiveProceedingSchemeUnits(p.numberOfSchemes || 1));
  }
  const schemeIds = [...schemeName.keys()];
  const [requirements, sales] = await Promise.all([loadSchemeRequirements(schemeIds), loadActiveSchemeSales(schemeIds)]);
  const relevant = schemeIds.filter((id) => requirements.get(id)?.type === type);
  const productIds = new Set<string>();
  for (const id of relevant) for (const pr of requirements.get(id)!.products) productIds.add(pr.productId);
  const productName = await loadProductNames([...productIds]);
  return { dealerMeta, schemeName, enrolledByScheme, proceedingUnitsByScheme, requirements, sales, relevant, productName };
}

const enrolledIdsOf = (c: AchievementContext, schemeId: string): string[] => [...(c.enrolledByScheme.get(schemeId) ?? [])];
/** Pending-first ordering for achievement rows: still-remaining items surface to the top. */
const remainingFirst = (aRemaining: number, bRemaining: number, aName: string, bName: string) =>
  (bRemaining > 0 ? 1 : 0) - (aRemaining > 0 ? 1 : 0) || bRemaining - aRemaining || aName.localeCompare(bName);

/* --------------------------------- Product Based --------------------------------- */

export interface ProductLine { productId: string; productName: string; requiredQty: number; achievedQty: number; remainingQty: number; completed: boolean }
export interface ProductDealerBlock {
  dealerId: string; dealerName: string; town: string | null; salesOfficerName: string;
  requiredQty: number; achievedQty: number; remainingQty: number; productsCompleted: number; productsTotal: number; progress: number | null;
  products: ProductLine[];
}
export interface SchemeProductRow {
  schemeId: string; schemeName: string; dealerCount: number; productCount: number;
  requiredQty: number; achievedQty: number; remainingQty: number; productsCompleted: number; productsTotal: number; progress: number | null;
  dealers: ProductDealerBlock[];
}
export interface DealerProductSchemeBlock {
  schemeId: string; schemeName: string;
  requiredQty: number; achievedQty: number; remainingQty: number; productsCompleted: number; productsTotal: number; progress: number | null;
  products: ProductLine[];
}
export interface DealerProductRow {
  dealerId: string; dealerName: string; town: string | null; salesOfficerName: string; state: string | null;
  schemeCount: number; requiredQty: number; achievedQty: number; remainingQty: number; productsCompleted: number; productsTotal: number; progress: number | null;
  schemes: DealerProductSchemeBlock[];
}

const productLinesOf = (c: AchievementContext, ach: DealerProductAchievement): ProductLine[] =>
  ach.items.map((it) => ({ productId: it.productId, productName: c.productName.get(it.productId) ?? it.productId, requiredQty: it.requiredQty, achievedQty: it.achievedQty, remainingQty: it.remainingQty, completed: it.completed }));

/** SCHEME FOLLOW-UP → Product Based. One row per PRODUCT_BASED scheme, enrolled dealers nested. */
export async function schemeProductFollowUp(ctx: AuthContext, q: FollowUpQuery): Promise<{ rows: SchemeProductRow[] }> {
  const c = await loadAchievementContext(ctx, q, "PRODUCT_BASED");
  const rows = c.relevant.map((schemeId) => {
    const ach: SchemeProductAchievement = schemeProductAchievement(c.requirements.get(schemeId)!, c.sales.get(schemeId) ?? [], enrolledIdsOf(c, schemeId), c.proceedingUnitsByScheme.get(schemeId));
    const dealers: ProductDealerBlock[] = ach.perDealer.map((pd) => {
      const m = c.dealerMeta.get(pd.dealerId);
      const a = pd.achievement;
      return {
        dealerId: pd.dealerId, dealerName: m?.dealerName ?? pd.dealerId, town: m?.town ?? null, salesOfficerName: m?.salesOfficerName ?? "",
        requiredQty: a.requiredQty, achievedQty: a.achievedQty, remainingQty: a.remainingQty, productsCompleted: a.productsCompleted, productsTotal: a.productsTotal, progress: a.progress,
        products: productLinesOf(c, a),
      };
    }).sort((x, y) => remainingFirst(x.remainingQty, y.remainingQty, x.dealerName, y.dealerName));
    return {
      schemeId, schemeName: c.schemeName.get(schemeId)!, dealerCount: ach.dealerCount, productCount: ach.productCount,
      requiredQty: ach.requiredQty, achievedQty: ach.achievedQty, remainingQty: ach.remainingQty, productsCompleted: ach.productsCompleted, productsTotal: ach.productsTotal, progress: ach.progress,
      dealers,
    };
  }).sort((a, b) => remainingFirst(a.remainingQty, b.remainingQty, a.schemeName, b.schemeName));
  return { rows };
}

/** DEALER FOLLOW-UP → Product Based. One row per dealer aggregated across their PRODUCT_BASED schemes. */
export async function dealerProductFollowUp(ctx: AuthContext, q: FollowUpQuery): Promise<{ rows: DealerProductRow[] }> {
  const c = await loadAchievementContext(ctx, q, "PRODUCT_BASED");
  // Compute each scheme's achievement once; dealer rows read their own slice from perDealer.
  const perScheme = new Map<string, SchemeProductAchievement>();
  for (const id of c.relevant) perScheme.set(id, schemeProductAchievement(c.requirements.get(id)!, c.sales.get(id) ?? [], enrolledIdsOf(c, id), c.proceedingUnitsByScheme.get(id)));

  const dealerIds = new Set<string>();
  for (const id of c.relevant) for (const d of c.enrolledByScheme.get(id) ?? []) dealerIds.add(d);

  const rows = [...dealerIds].map((dealerId) => {
    const m = c.dealerMeta.get(dealerId);
    const parts: DealerProductAchievement[] = [];
    const schemes: DealerProductSchemeBlock[] = [];
    for (const id of c.relevant) {
      if (!c.enrolledByScheme.get(id)?.has(dealerId)) continue;
      const a = perScheme.get(id)!.perDealer.find((x) => x.dealerId === dealerId)!.achievement;
      parts.push(a);
      schemes.push({
        schemeId: id, schemeName: c.schemeName.get(id)!,
        requiredQty: a.requiredQty, achievedQty: a.achievedQty, remainingQty: a.remainingQty, productsCompleted: a.productsCompleted, productsTotal: a.productsTotal, progress: a.progress,
        products: productLinesOf(c, a),
      });
    }
    schemes.sort((x, y) => remainingFirst(x.remainingQty, y.remainingQty, x.schemeName, y.schemeName));
    const combined = combineDealerProduct(parts); // aggregate underlying facts — NOT an average of percentages
    return {
      dealerId, dealerName: m?.dealerName ?? dealerId, town: m?.town ?? null, salesOfficerName: m?.salesOfficerName ?? "", state: m?.state ?? null,
      schemeCount: schemes.length, requiredQty: combined.requiredQty, achievedQty: combined.achievedQty, remainingQty: combined.remainingQty,
      productsCompleted: combined.productsCompleted, productsTotal: combined.productsTotal, progress: combined.progress,
      schemes,
    };
  }).sort((a, b) => remainingFirst(a.remainingQty, b.remainingQty, a.dealerName, b.dealerName));
  return { rows };
}

/* --------------------------------- Value Based --------------------------------- */

export interface ValueLine { productId: string; productName: string; requiredValue: number; achievedValue: number; remainingValue: number; completed: boolean }
export interface ValueDealerBlock {
  dealerId: string; dealerName: string; town: string | null; salesOfficerName: string; mode: "INDIVIDUAL" | "COMBINED";
  requiredValue: number; achievedValue: number; remainingValue: number; itemsCompleted: number; itemsTotal: number; progress: number | null;
  products: ValueLine[];
}
export interface SchemeValueRow {
  schemeId: string; schemeName: string; mode: "INDIVIDUAL" | "COMBINED"; dealerCount: number; productCount: number;
  requiredValue: number; achievedValue: number; remainingValue: number; progress: number | null;
  dealers: ValueDealerBlock[];
}
export interface DealerValueSchemeBlock {
  schemeId: string; schemeName: string; mode: "INDIVIDUAL" | "COMBINED";
  requiredValue: number; achievedValue: number; remainingValue: number; itemsCompleted: number; itemsTotal: number; progress: number | null;
  products: ValueLine[];
}
export interface DealerValueRow {
  dealerId: string; dealerName: string; town: string | null; salesOfficerName: string; state: string | null;
  schemeCount: number; requiredValue: number; achievedValue: number; remainingValue: number; progress: number | null;
  schemes: DealerValueSchemeBlock[];
}

const valueLinesOf = (c: AchievementContext, ach: DealerValueAchievement): ValueLine[] =>
  ach.items.map((it) => ({ productId: it.productId, productName: c.productName.get(it.productId) ?? it.productId, requiredValue: it.requiredValue, achievedValue: it.achievedValue, remainingValue: it.remainingValue, completed: it.completed }));

/** SCHEME FOLLOW-UP → Value Based. One row per VALUE_BASED scheme (INDIVIDUAL or COMBINED), dealers nested. */
export async function schemeValueFollowUp(ctx: AuthContext, q: FollowUpQuery): Promise<{ rows: SchemeValueRow[] }> {
  const c = await loadAchievementContext(ctx, q, "VALUE_BASED");
  const rows = c.relevant.map((schemeId) => {
    const ach: SchemeValueAchievement = schemeValueAchievement(c.requirements.get(schemeId)!, c.sales.get(schemeId) ?? [], enrolledIdsOf(c, schemeId));
    const dealers: ValueDealerBlock[] = ach.perDealer.map((pd) => {
      const m = c.dealerMeta.get(pd.dealerId);
      const a = pd.achievement;
      return {
        dealerId: pd.dealerId, dealerName: m?.dealerName ?? pd.dealerId, town: m?.town ?? null, salesOfficerName: m?.salesOfficerName ?? "", mode: a.mode,
        requiredValue: a.requiredValue, achievedValue: a.achievedValue, remainingValue: a.remainingValue, itemsCompleted: a.itemsCompleted, itemsTotal: a.itemsTotal, progress: a.progress,
        products: valueLinesOf(c, a),
      };
    }).sort((x, y) => remainingFirst(x.remainingValue, y.remainingValue, x.dealerName, y.dealerName));
    return {
      schemeId, schemeName: c.schemeName.get(schemeId)!, mode: ach.mode, dealerCount: ach.dealerCount, productCount: ach.productCount,
      requiredValue: ach.requiredValue, achievedValue: ach.achievedValue, remainingValue: ach.remainingValue, progress: ach.progress,
      dealers,
    };
  }).sort((a, b) => remainingFirst(a.remainingValue, b.remainingValue, a.schemeName, b.schemeName));
  return { rows };
}

/** DEALER FOLLOW-UP → Value Based. One row per dealer aggregated across their VALUE_BASED schemes. */
export async function dealerValueFollowUp(ctx: AuthContext, q: FollowUpQuery): Promise<{ rows: DealerValueRow[] }> {
  const c = await loadAchievementContext(ctx, q, "VALUE_BASED");
  const perScheme = new Map<string, SchemeValueAchievement>();
  for (const id of c.relevant) perScheme.set(id, schemeValueAchievement(c.requirements.get(id)!, c.sales.get(id) ?? [], enrolledIdsOf(c, id)));

  const dealerIds = new Set<string>();
  for (const id of c.relevant) for (const d of c.enrolledByScheme.get(id) ?? []) dealerIds.add(d);

  const rows = [...dealerIds].map((dealerId) => {
    const m = c.dealerMeta.get(dealerId);
    const parts: DealerValueAchievement[] = [];
    const schemes: DealerValueSchemeBlock[] = [];
    for (const id of c.relevant) {
      if (!c.enrolledByScheme.get(id)?.has(dealerId)) continue;
      const a = perScheme.get(id)!.perDealer.find((x) => x.dealerId === dealerId)!.achievement;
      parts.push(a);
      schemes.push({
        schemeId: id, schemeName: c.schemeName.get(id)!, mode: a.mode,
        requiredValue: a.requiredValue, achievedValue: a.achievedValue, remainingValue: a.remainingValue, itemsCompleted: a.itemsCompleted, itemsTotal: a.itemsTotal, progress: a.progress,
        products: valueLinesOf(c, a),
      });
    }
    schemes.sort((x, y) => remainingFirst(x.remainingValue, y.remainingValue, x.schemeName, y.schemeName));
    const combined = combineDealerValue(parts); // aggregate underlying values — NOT an average of percentages
    return {
      dealerId, dealerName: m?.dealerName ?? dealerId, town: m?.town ?? null, salesOfficerName: m?.salesOfficerName ?? "", state: m?.state ?? null,
      schemeCount: schemes.length, requiredValue: combined.requiredValue, achievedValue: combined.achievedValue, remainingValue: combined.remainingValue, progress: combined.progress,
      schemes,
    };
  }).sort((a, b) => remainingFirst(a.remainingValue, b.remainingValue, a.dealerName, b.dealerName));
  return { rows };
}

/* --------------------------------- Multiple Options (Phase 10) --------------------------------- */

/**
 * OPTION achievement follow-up. A MULTIPLE_OPTIONS scheme tracks ONE combined total over its eligible product
 * pool vs each dealer's FROZEN snapshot target (never the live master option). Scheme-wise groups dealers by
 * their SELECTED option (never one blended target); dealer-wise lists a dealer's option schemes. Each row
 * carries the selected option + a per-product contribution breakdown. Non-eligible products never contribute.
 */
export interface OptionContribLine { productId: string; productName: string; achievedQty: number; achievedValue: number }
export interface OptionDealerBlock {
  dealerId: string; dealerName: string; town: string | null; salesOfficerName: string;
  optionId: string | null; optionLabel: string | null;
  achievementType: OptionAchievementType; target: number; achieved: number; remaining: number; completed: boolean; progress: number | null;
  contributions: OptionContribLine[];
}
export interface OptionGroupBlock {
  optionId: string | null; optionLabel: string | null; target: number;
  dealerCount: number; completedCount: number; dealers: OptionDealerBlock[];
}
export interface SchemeOptionRow {
  schemeId: string; schemeName: string; achievementType: OptionAchievementType;
  dealerCount: number; optionCount: number; completedCount: number;
  groups: OptionGroupBlock[];
}
export interface DealerOptionSchemeBlock {
  schemeId: string; schemeName: string; achievementType: OptionAchievementType;
  optionId: string | null; optionLabel: string | null;
  target: number; achieved: number; remaining: number; completed: boolean; progress: number | null;
  contributions: OptionContribLine[];
}
export interface DealerOptionRow {
  dealerId: string; dealerName: string; town: string | null; salesOfficerName: string; state: string | null;
  schemeCount: number; completedCount: number; schemes: DealerOptionSchemeBlock[];
}

interface OptionAchvContext {
  dealerMeta: Map<string, DealerMeta>;
  schemeMeta: Map<string, { schemeName: string; achievementType: OptionAchievementType; eligible: Set<string> }>;
  plans: (PlanModel & { effectiveAchievementTarget: number })[]; // MULTIPLE_OPTIONS only, one per dealer/scheme
  productName: Map<string, string>;
  salesByScheme: Map<string, Map<string, Map<string, { qty: number; value: number }>>>; // schemeId → dealerId → productId → sums
}

/** Load the caller's ENROLLED option plans (scope + officer honoured) + eligible pools + ACTIVE sales. */
async function loadOptionAchievementContext(ctx: AuthContext, q: FollowUpQuery): Promise<OptionAchvContext> {
  const optionPlans = (await loadPlans(ctx, { officerId: q.officerId, financial: false })).filter((p) => p.structure === "MULTIPLE_OPTIONS" && p.optionAchievementType != null);
  // Quantity-split segments remain separate financial schedules but one dealer participation. Quantity
  // targets add the effective units of each enrolled segment; Value Based keeps its established one-target
  // interpretation and is otherwise untouched by this Product Quantity fix.
  const byDealerScheme = new Map<string, PlanModel & { effectiveAchievementTarget: number }>();
  for (const p of optionPlans) {
    const key = `${p.schemeId}|${p.dealerId}`;
    const perSchemeTarget = effectiveOptionTarget({ achievementType: p.optionAchievementType, optionTargetQty: p.optionTargetQty, optionTargetValue: p.optionTargetValue }) ?? 0;
    const target = p.optionAchievementType === "QUANTITY_BASED"
      ? effectiveProductQuantityTarget(perSchemeTarget, effectiveProceedingSchemeUnits(p.numberOfSchemes || 1))
      : perSchemeTarget;
    const current = byDealerScheme.get(key);
    if (!current) byDealerScheme.set(key, { ...p, effectiveAchievementTarget: target });
    else if (p.optionAchievementType === "QUANTITY_BASED") current.effectiveAchievementTarget += target;
    else byDealerScheme.set(key, { ...p, effectiveAchievementTarget: target });
  }
  const plans = [...byDealerScheme.values()];
  const dealerMeta = new Map<string, DealerMeta>();
  const schemeIds = new Set<string>();
  for (const p of plans) {
    if (!dealerMeta.has(p.dealerId)) dealerMeta.set(p.dealerId, { dealerName: p.dealerName, town: p.town, salesOfficerName: p.salesOfficerName, state: p.state, mobile: p.mobile });
    schemeIds.add(p.schemeId);
  }
  const ids = [...schemeIds];
  const [config, sales] = await Promise.all([loadSchemeOptionConfig(ids), loadActiveSchemeSales(ids)]);
  const productIds = new Set<string>();
  for (const id of ids) for (const pid of config.get(id)?.eligibleProductIds ?? []) productIds.add(pid);
  const productName = await loadProductNames([...productIds]);
  const schemeMeta = new Map<string, { schemeName: string; achievementType: OptionAchievementType; eligible: Set<string> }>();
  for (const id of ids) {
    const cfg = config.get(id);
    if (!cfg || !cfg.optionAchievementType) continue;
    const name = plans.find((p) => p.schemeId === id)?.schemeName ?? id;
    schemeMeta.set(id, { schemeName: name, achievementType: cfg.optionAchievementType, eligible: new Set(cfg.eligibleProductIds) });
  }
  const salesByScheme = new Map<string, Map<string, Map<string, { qty: number; value: number }>>>();
  for (const id of ids) {
    const perDealer = new Map<string, Map<string, { qty: number; value: number }>>();
    for (const f of sales.get(id) ?? []) {
      let m = perDealer.get(f.dealerId);
      if (!m) { m = new Map(); perDealer.set(f.dealerId, m); }
      const cur = m.get(f.productId) ?? { qty: 0, value: 0 };
      cur.qty += f.qty; cur.value += f.value;
      m.set(f.productId, cur);
    }
    salesByScheme.set(id, perDealer);
  }
  return { dealerMeta, schemeMeta, plans, productName, salesByScheme };
}

/**
 * The eligible-product contribution list for one dealer — ALWAYS every eligible product in the pool (with a
 * zero contribution when it has no sale), so the expanded detail lists what is being monitored even before any
 * sales. These are contributions toward the option's single collective target, NOT per-product requirements.
 */
function optionContribLines(c: OptionAchvContext, eligible: Set<string>, dealerSums: Map<string, { qty: number; value: number }>): OptionContribLine[] {
  return [...eligible]
    .map((productId) => {
      const s = dealerSums.get(productId) ?? { qty: 0, value: 0 };
      return { productId, productName: c.productName.get(productId) ?? productId, achievedQty: s.qty, achievedValue: s.value };
    })
    .sort((a, b) => a.productName.localeCompare(b.productName));
}

/** Compute one dealer+scheme option achievement block from the context (shared by both views). */
function optionDealerBlock(c: OptionAchvContext, p: OptionAchvContext["plans"][number], meta: { achievementType: OptionAchievementType; eligible: Set<string> }): OptionDealerBlock {
  const target = p.effectiveAchievementTarget;
  const dealerSums = c.salesByScheme.get(p.schemeId)?.get(p.dealerId) ?? new Map<string, { qty: number; value: number }>();
  const a = dealerOptionAchievement(meta.achievementType, target, meta.eligible, dealerSums);
  const m = c.dealerMeta.get(p.dealerId);
  return {
    dealerId: p.dealerId, dealerName: m?.dealerName ?? p.dealerId, town: m?.town ?? null, salesOfficerName: m?.salesOfficerName ?? "",
    optionId: p.selectedOptionId, optionLabel: p.optionLabel,
    achievementType: meta.achievementType, target: a.target, achieved: a.achieved, remaining: a.remaining, completed: a.completed, progress: a.progress,
    contributions: optionContribLines(c, meta.eligible, dealerSums),
  };
}

/** SCHEME FOLLOW-UP → Options. One row per MULTIPLE_OPTIONS scheme, dealers GROUPED by their selected option. */
export async function schemeOptionFollowUp(ctx: AuthContext, q: FollowUpQuery): Promise<{ rows: SchemeOptionRow[] }> {
  const c = await loadOptionAchievementContext(ctx, q);
  const bySchemeDealers = new Map<string, OptionDealerBlock[]>();
  for (const p of c.plans) {
    const meta = c.schemeMeta.get(p.schemeId);
    if (!meta) continue;
    const list = bySchemeDealers.get(p.schemeId) ?? [];
    list.push(optionDealerBlock(c, p, meta));
    bySchemeDealers.set(p.schemeId, list);
  }
  const rows: SchemeOptionRow[] = [];
  for (const [schemeId, dealers] of bySchemeDealers) {
    const meta = c.schemeMeta.get(schemeId)!;
    const groups = new Map<string, OptionGroupBlock>();
    for (const d of dealers) {
      const key = d.optionId ?? `label:${d.optionLabel ?? ""}|${d.target}`;
      let g = groups.get(key);
      if (!g) { g = { optionId: d.optionId, optionLabel: d.optionLabel, target: d.target, dealerCount: 0, completedCount: 0, dealers: [] }; groups.set(key, g); }
      g.dealers.push(d); g.dealerCount += 1; if (d.completed) g.completedCount += 1;
    }
    const groupList = [...groups.values()]
      .map((g) => ({ ...g, dealers: g.dealers.sort((x, y) => remainingFirst(x.remaining, y.remaining, x.dealerName, y.dealerName)) }))
      .sort((a, b) => a.target - b.target);
    rows.push({
      schemeId, schemeName: meta.schemeName, achievementType: meta.achievementType,
      dealerCount: dealers.length, optionCount: groupList.length, completedCount: dealers.filter((d) => d.completed).length,
      groups: groupList,
    });
  }
  rows.sort((a, b) => a.schemeName.localeCompare(b.schemeName));
  return { rows };
}

/** DEALER FOLLOW-UP → Options. One row per dealer, listing each of their MULTIPLE_OPTIONS schemes + option. */
export async function dealerOptionFollowUp(ctx: AuthContext, q: FollowUpQuery): Promise<{ rows: DealerOptionRow[] }> {
  const c = await loadOptionAchievementContext(ctx, q);
  const byDealer = new Map<string, DealerOptionSchemeBlock[]>();
  for (const p of c.plans) {
    const meta = c.schemeMeta.get(p.schemeId);
    if (!meta) continue;
    const b = optionDealerBlock(c, p, meta);
    const block: DealerOptionSchemeBlock = {
      schemeId: p.schemeId, schemeName: meta.schemeName, achievementType: meta.achievementType,
      optionId: b.optionId, optionLabel: b.optionLabel,
      target: b.target, achieved: b.achieved, remaining: b.remaining, completed: b.completed, progress: b.progress,
      contributions: b.contributions,
    };
    const list = byDealer.get(p.dealerId) ?? [];
    list.push(block);
    byDealer.set(p.dealerId, list);
  }
  const rows = [...byDealer.entries()].map(([dealerId, schemes]) => {
    const m = c.dealerMeta.get(dealerId);
    schemes.sort((x, y) => remainingFirst(x.remaining, y.remaining, x.schemeName, y.schemeName));
    return {
      dealerId, dealerName: m?.dealerName ?? dealerId, town: m?.town ?? null, salesOfficerName: m?.salesOfficerName ?? "", state: m?.state ?? null,
      schemeCount: schemes.length, completedCount: schemes.filter((s) => s.completed).length, schemes,
    };
  }).sort((a, b) => a.dealerName.localeCompare(b.dealerName));
  return { rows };
}

/* --------------------------------- Export --------------------------------- */

export type FollowUpExportView = "dealer" | "scheme";

/** Human-readable filter line for the export header (matches the on-screen selection). */
export function followUpFilterLabels(period: FollowUpPeriod): string[] {
  const out = [`Month: ${period.monthLabel}`];
  if (period.weekLabel) out.push(`${period.weekLabel} (${new Date(period.weekFrom as string).toLocaleDateString("en-IN")} – ${new Date(period.weekTo as string).toLocaleDateString("en-IN")})`);
  else out.push("Week: All weeks");
  out.push(`Position as at: ${new Date(period.snapshotDate).toLocaleDateString("en-IN")}`);
  return out;
}
