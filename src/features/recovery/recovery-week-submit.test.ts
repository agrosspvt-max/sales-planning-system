/** Recovery Week View: the planning window opens two days early, Submit ticks a filled week (no approval), and SR/CN by week. */
import assert from "node:assert/strict";
import { PlanStatus, Role } from "@prisma/client";
import type { AuthContext } from "@/lib/http";
import { TestApiError, testLoader } from "@/features/dealer-tags/test-loader";
import { srCrByBusinessWeek } from "@/lib/weekly-receipts";

/* ------------------------------ fake database ------------------------------ */
const plan = { id: "p1", officerId: "so", status: PlanStatus.APPROVED as PlanStatus, lifecycleState: "ACTIVE", weeklyEditEnabled: true, parentLifecycleState: null };
let lockOverride: { locked: boolean } | null = null;
let dealers: { noPlan: boolean; monthRecoveryPlan: number | null; monthRunningRecovery: number | null; dealer: { name: string }; weekPlans: { weekNo: number; weekRecoveryPlan: number | null; weekRunningRecovery: number | null; noPlan?: boolean }[] }[] = [];
const submissions = new Map<string, { submittedAt: Date; submittedById: string }>();
const audits: string[] = [];
const tx = {
  recoveryWeekLock: { findUnique: async () => lockOverride },
  // December 2026 (the plan month); "now" is set per case through the fake clock below.
  recoveryPlan: { findUnique: async () => ({ cutoffDate: new Date(2026, 11, 1), seasonMonth: { order: 3, calendarMonth: 12, calendarYear: 2026 }, season: { startMonth: 10, startYear: 2026 } }) },
  recoveryPlanDealer: { findMany: async () => dealers },
  recoveryWeekSubmission: {
    findUnique: async ({ where }: { where: { recoveryPlanId_weekNo: { recoveryPlanId: string; weekNo: number } } }) => submissions.get(`${where.recoveryPlanId_weekNo.recoveryPlanId}:${where.recoveryPlanId_weekNo.weekNo}`) ?? null,
    create: async ({ data }: { data: { recoveryPlanId: string; weekNo: number; submittedById: string } }) => {
      const row = { submittedAt: new Date("2026-12-10T06:00:00Z"), submittedById: data.submittedById };
      submissions.set(`${data.recoveryPlanId}:${data.weekNo}`, row);
      return row;
    },
  },
};
const prisma = { $transaction: async (fn: (db: typeof tx) => unknown) => fn(tx) };
const stub = (names: string[]) => Object.fromEntries(names.map((n) => [n, async () => ({})]));
const load = testLoader({
  "@/lib/prisma": { prisma },
  "@/lib/http": { ApiError: TestApiError },
  "@/lib/plan-row-lock.server": { lockRecoveryPlan: async () => ({ ...plan }) },
  "@/lib/scope": { getOfficerScope: async () => ({ all: false, ids: ["so"] }), assertOfficerInScope: async () => {}, isPlanOwner: (c: AuthContext, officerId: string) => c.userId === officerId },
  "@/lib/audit": { writeAudit: async ({ summary }: { summary: string }) => { audits.push(summary); } },
  "@/features/assignments/service.server": stub(["createAndAssignDealer"]),
  "@/features/cn-requests/service.server": stub(["latestCnRequestStatusByDealer"]),
  "@/features/historical-daybook/service.server": stub(["retainRegularReceipts", "preserveBeforeDaybookCommit", "processLastPaymentJob", "processPendingLastPaymentJobs"]),
  "@/lib/last-payment.server": stub(["recoveryPaymentDetailsByDealer"]),
  "@/lib/weekly-receipts.server": stub(["recoveryReceiptsByWeek"]),
  "@/lib/dealer-display-name.server": stub(["loadDealerAliasNameMap"]),
  "@/lib/dealer-resolver": stub(["loadDealerResolver"]),
  "@/lib/recovery-config": stub(["getRecoveryConfig"]),
  "@/features/planning/lifecycle.server": { assertLifecycleEditable: () => {}, officerVisibilityWhere: () => ({}), isHiddenFromOfficer: () => false, isHiddenByArchivedParent: () => false },
});
const RealDate = Date;
const fixed = new RealDate("2026-12-10T06:00:00Z").getTime();
globalThis.Date = new Proxy(RealDate, {
  construct(target, args) { return Reflect.construct(target, args.length ? args : [fixed]); },
});
const service = load<typeof import("./service.server")>("src/features/recovery/service.server.ts");
globalThis.Date = RealDate;
const ctx = (userId: string, role: Role): AuthContext => ({ userId, username: userId, role, groupId: null } as AuthContext);
const so = ctx("so", Role.SALES_OFFICER), admin = ctx("admin", Role.SUPER_ADMIN), rm = ctx("rm", Role.REGIONAL_MANAGER);
const rejects = async (p: Promise<unknown>, status: number, text: RegExp, message: string) => {
  await assert.rejects(p, (e: TestApiError) => e.status === status && text.test(e.message), message);
};

/* ------------------------------ week locks by date ------------------------------ */
// 10 Dec 2026 is in Week 2 (8–14).
const locks = (now: Date) => [...service.computeWeekLocks({ year: 2026, month0: 11 }, new Map(), now).map((w) => `${w.weekNo}:${w.locked ? (w.notStarted ? "future" : "ended") : "open"}`)];
assert.deepEqual(locks(new Date(2026, 11, 10, 12)), ["1:ended", "2:open", "3:future", "4:future"], "future planning windows stay locked until their early opening");
assert.deepEqual(locks(new Date(2026, 11, 15, 0, 0, 1)), ["1:ended", "2:ended", "3:open", "4:future"], "Week 3 remains open after its normal start");
assert.deepEqual(locks(new Date(2026, 10, 28)), ["1:future", "2:future", "3:future", "4:future"], "a month that has not started is fully locked");
assert.deepEqual(locks(new Date("2026-12-05T18:29:59Z")), ["1:open", "2:future", "3:future", "4:future"]);
assert.deepEqual(locks(new Date("2026-12-05T18:30:00Z")), ["1:open", "2:open", "3:future", "4:future"], "Week 2 opens at midnight IST on 6 December while Week 1 stays open");
assert.deepEqual(locks(new Date("2026-11-28T18:30:00Z")), ["1:open", "2:future", "3:future", "4:future"], "Week 1 opens in the previous month");
assert.deepEqual(locks(new Date(2027, 0, 2)), ["1:ended", "2:ended", "3:ended", "4:ended"], "a finished month is fully locked");
const overridden = service.computeWeekLocks({ year: 2026, month0: 11 }, new Map([[4, false]]), new Date(2026, 11, 10));
assert.equal(overridden[3].locked, false, "an admin unlock opens a future week");

/* ------------------------------ Submit ------------------------------ */
const filled = (name: string, weekPlan: number) => ({ noPlan: false, monthRecoveryPlan: 0, monthRunningRecovery: 0, dealer: { name }, weekPlans: [{ weekNo: 2, weekRecoveryPlan: weekPlan, weekRunningRecovery: 0 }, { weekNo: 4, weekRecoveryPlan: weekPlan, weekRunningRecovery: 0 }] });
(async () => {
  try {
    dealers = [filled("Alpha", 100), { noPlan: true, monthRecoveryPlan: null, monthRunningRecovery: null, dealer: { name: "Beta" }, weekPlans: [] }, { noPlan: false, monthRecoveryPlan: 0, monthRunningRecovery: 0, dealer: { name: "Gamma" }, weekPlans: [] }];
    await rejects(service.submitRecoveryWeek(so, "p1", { weekNo: 2 }), 422, /1 remaining \(Gamma\)/, "a dealer without a plan or No Plan blocks Submit");
    dealers[2] = { ...dealers[2], monthRecoveryPlan: 500, weekPlans: [{ weekNo: 1, weekRecoveryPlan: 300, weekRunningRecovery: 0 }] };
    await rejects(service.submitRecoveryWeek(so, "p1", { weekNo: 2 }), 422, /Week 2 plan or tick No Plan[\s\S]*1 remaining \(Gamma\)/, "a Month View plan or another week's plan does not cover this week");
    dealers[2] = { ...dealers[2], weekPlans: [{ weekNo: 2, weekRecoveryPlan: 0, weekRunningRecovery: 0, noPlan: true }, { weekNo: 4, weekRecoveryPlan: null, weekRunningRecovery: null, noPlan: true }] };
    dealers[1] = { ...dealers[1], monthRecoveryPlan: null }; // Beta: month No Plan still in force (nothing planned anywhere) covers every week
    await rejects(service.submitRecoveryWeek(so, "p1", { weekNo: 3 }), 409, /locked/, "a future week cannot be submitted");
    plan.status = PlanStatus.RETURNED; // an RM may edit a returned plan of their team, but never submits the officer's week
    await rejects(service.submitRecoveryWeek(rm, "p1", { weekNo: 2 }), 403, /Only the Sales Officer/, "an RM cannot submit the officer's week");
    plan.status = PlanStatus.APPROVED;
    const first = await service.submitRecoveryWeek(so, "p1", { weekNo: 2 });
    assert.equal(first.weekNo, 2);
    assert.deepEqual(audits, ["Week 2 plan submitted"], "Submit is audited");
    const again = await service.submitRecoveryWeek(admin, "p1", { weekNo: 2 });
    assert.equal(again.submittedAt.getTime(), first.submittedAt.getTime(), "submitting again keeps the first submit");
    assert.equal(submissions.get("p1:2")?.submittedById, "so");
    lockOverride = { locked: false };
    await service.submitRecoveryWeek(admin, "p1", { weekNo: 4 });
    assert.ok(submissions.has("p1:4"), "a week an admin unlocked can be submitted");
    lockOverride = null;
    plan.status = PlanStatus.PENDING_ADMIN;
    await rejects(service.submitRecoveryWeek(so, "p1", { weekNo: 2 }), 409, /Week View is locked/, "no Submit while the plan waits for approval");
  } finally {
    (globalThis as { Date: DateConstructor }).Date = RealDate;
  }

  /* ------------------------------ SR/CN by week ------------------------------ */
  assert.deepEqual(srCrByBusinessWeek({ "2026-12-03": "100.50", "2026-12-09": 20, "2026-12-23": "5", "2026-11-30": "999" }, 2026, 11), { 1: 100.5, 2: 20, 4: 5 }, "stored SR/CR days are summed per business week of the month");
  assert.deepEqual(srCrByBusinessWeek(null, 2026, 11), {}, "rows written before dates were kept show no weekly SR/CN");
  assert.deepEqual(srCrByBusinessWeek([1, 2], 2026, 11), {}, "anything that is not a day map is ignored");
  const tally = testLoader({ "@/lib/prisma": { prisma: {} }, "@/lib/http": { ApiError: TestApiError } })<typeof import("@/features/tally/daybook.server")>("src/features/tally/daybook.server.ts");
  assert.equal(JSON.stringify(tally.dailySrCr([
    { date: "2026-12-03", category: "srCr", creditAmount: "10.10" }, { date: "2026-12-03", category: "srCr", creditAmount: "0.20" },
    { date: "2026-12-04", category: "receipt", creditAmount: "5.00" }, { date: "2026-12-09", category: "srCr", creditAmount: "7.00" },
  ] as never)), JSON.stringify({ "2026-12-03": "10.30", "2026-12-09": "7.00" }), "the Tally sync keeps SR/CR per day (receipts stay in receiptDays)");
  console.log("recovery-week-submit.test.ts — all assertions passed");
})().catch((e) => { console.error(e); process.exit(1); });
