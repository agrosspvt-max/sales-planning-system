/**
 * Additional Plan against a REAL, disposable PostgreSQL database: the four request types from creation to final approval through the application's own
 * services, with the official figures checked before and after, plus the report that reads them.
 *
 *   createdb additional_plan_test && DATABASE_URL=postgresql://<user>@localhost:5432/additional_plan_test DIRECT_URL=$DATABASE_URL npx prisma migrate deploy
 *   ADDITIONAL_PLAN_TEST_URL=postgresql://<user>@localhost:5432/additional_plan_test node --import tsx src/features/planning/additional-plan.integration.ts
 *
 * Only a LOCAL database named `additional_plan_test` is permitted — the script TRUNCATEs the tables it uses.
 */
import assert from "node:assert/strict";
import { Prisma, PrismaClient, Role } from "@prisma/client";
import { testLoader, TestApiError } from "@/features/dealer-tags/test-loader";
import type { AuthContext } from "@/lib/http";

const raw = process.env.ADDITIONAL_PLAN_TEST_URL;
if (!raw || !["localhost", "127.0.0.1"].includes(new URL(raw).hostname) || new URL(raw).pathname !== "/additional_plan_test")
  throw new Error("Only a local database named additional_plan_test is permitted (set ADDITIONAL_PLAN_TEST_URL).");
const db = new PrismaClient({ datasources: { db: { url: raw } } });
const load = testLoader({
  "@/lib/prisma": { prisma: db }, "@/lib/http": { ApiError: TestApiError },
  "@/lib/audit": { writeAudit: async (d: Prisma.AuditLogUncheckedCreateInput, tx: Prisma.TransactionClient = db) => tx.auditLog.create({ data: d }) },
});
const requests = load<typeof import("./additional-plan.server")>("src/features/planning/additional-plan.server.ts");
const planning = load<typeof import("./service.server")>("src/features/planning/service.server.ts");
const monthly = load<typeof import("./monthly-plan.server")>("src/features/planning/monthly-plan.server.ts");
const corrections = load<typeof import("./admin-edit.server")>("src/features/planning/admin-edit.server.ts");
const report = load<typeof import("./group-plan.server")>("src/features/planning/group-plan.server.ts");
const as = (userId: string, role: Role) => ({ userId, username: userId, role, groupId: role === Role.SUPER_ADMIN ? null : "g1" }) as AuthContext;
const so = as("so1", Role.SALES_OFFICER), rm = as("rm1", Role.REGIONAL_MANAGER), admin = as("admin", Role.SUPER_ADMIN);

// Services run in their own vm realm, so their arrays and objects are compared by value.
const same = (actual: unknown, expected: unknown, message?: string) => assert.deepEqual(JSON.parse(JSON.stringify(actual)), JSON.parse(JSON.stringify(expected)), message);

const DEALERS = ["old", "new1", "new2", "unverified", "moved", "elsewhere", "idle"];
async function seed(modes: { seasonal?: string; monthly?: string } = {}) {
  await db.$executeRawUnsafe(`TRUNCATE "Notification","ApprovalAction","AuditLog","AdditionalRequest","MonthlyEntry","MonthlyPlanDealer","MonthlyPlan","PlanLinePack","PlanLine","PlanDealer","SeasonPlan",
    "PartyMonthlyStatusEvent","PartyMonthlyPlan","SalesUploadActual","SalesUploadMonth","DealerAssignment","Dealer","Product","PackSize","SeasonMonth","Season","User","UserGroup" CASCADE`);
  await db.userGroup.create({ data: { id: "g1", name: "UP" } });
  await db.user.createMany({ data: [["so1", Role.SALES_OFFICER], ["so2", Role.SALES_OFFICER], ["rm1", Role.REGIONAL_MANAGER], ["admin", Role.SUPER_ADMIN]].map(([id, role]) => ({ id: id!, name: id!, username: id!, passwordHash: "x", role: role as Role, groupId: role === Role.SUPER_ADMIN ? null : "g1" })) });
  await db.season.create({ data: { id: "rabi", name: "Rabi", year: 2026, status: "OPEN", seasonalMode: modes.seasonal ?? "PACK_SIZE", monthlyMode: modes.monthly ?? "PACK_SIZE", startMonth: 10, startYear: 2026, endMonth: 2, endYear: 2027 } });
  await db.seasonMonth.createMany({ data: ([["oct", "October", 10, 2026, "CLOSED"], ["nov", "November", 11, 2026, "OPEN"], ["dec", "December", 12, 2026, "OPEN"], ["jan", "January", 1, 2027, "OPEN"], ["feb", "February", 2, 2027, "OPEN"]] as const)
    .map(([id, name, calendarMonth, calendarYear, status], i) => ({ id, seasonId: "rabi", name, order: i + 1, calendarMonth, calendarYear, status })) });
  await db.packSize.createMany({ data: [{ id: "s", name: "250 ml", displayOrder: 1, isPlanning: true }, { id: "l", name: "1 L", displayOrder: 2, isPlanning: true }] });
  await db.product.createMany({ data: [{ id: "p1", name: "Alpha", rate: 100, nbvPercent: 0.5 }, { id: "p2", name: "Beta", rate: 200, nbvPercent: 0.25 }, { id: "p3", name: "Gamma", rate: 10, nbvPercent: 0.1 }] });
  await db.dealer.createMany({ data: DEALERS.map(id => ({ id, name: `Dealer ${id}`, status: "ACTIVE" })) });
  await db.dealerAssignment.createMany({ data: DEALERS.map(dealerId => ({ dealerId, officerId: dealerId === "elsewhere" ? "so2" : "so1", effectiveFrom: new Date("2024-01-01") })) });
  // Appointments: only the fields the rules read matter, so their markets and sheets are not built (constraints are skipped for these rows only).
  await db.$transaction(async tx => {
    await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`);
    for (const [dealer, owner] of [["new1", "so1"], ["new2", "so1"], ["unverified", "so1"], ["moved", "so2"], ["elsewhere", "so1"]]) {
      await tx.$executeRaw`INSERT INTO "PartyMonthlyPlan" ("id","sheetId","seasonalPlanId","seasonId","seasonMonthId","ownerId","marketId","marketNameAtPlanning","opStatus","approvalStatus","appointedDealerId","updatedAt")
        VALUES (${"ap-" + dealer}, 'x', ${"sp-" + dealer}, 'an-earlier-season', 'm', ${owner}, 'x', 'x', 'APPOINTED', 'APPROVED', ${dealer}, NOW())`;
      await tx.$executeRaw`INSERT INTO "PartyMonthlyStatusEvent" ("id","monthlyPlanId","previousStatus","newStatus","actorId","actorName","actorRole","receivedInfo")
        VALUES (${"ev-" + dealer}, ${"ap-" + dealer}, 'DOC_RECEIVED', 'APPOINTED', 'admin', 'admin', 'SUPER_ADMIN', ${JSON.stringify(dealer === "unverified" ? {} : { additionalPlanVerified: true })}::jsonb)`;
    }
  });
  // The official plan: "old" has 100 Alpha for the season, 30 in December (7 already sold) and 20 in January. Three new dealers have empty rows.
  await db.seasonPlan.create({ data: { id: "official", seasonId: "rabi", officerId: "so1", status: "APPROVED", isActiveVersion: true, approvedAt: new Date() } });
  const value = modes.seasonal && modes.seasonal !== "PACK_SIZE";
  for (const dealerId of ["old", "new1", "unverified", "idle"]) {
    const row = await db.planDealer.create({ data: { seasonPlanId: "official", dealerId } });
    for (const productId of ["p1", "p2"]) {
      const planned = dealerId === "old" && productId === "p1";
      await db.planLine.create({ data: { id: `${dealerId}-${productId}`, planDealerId: row.id, productId, rateSnapshot: productId === "p1" ? 90 : 200, nbvPercentSnapshot: productId === "p1" ? 0.5 : 0.25,
        ...(planned && value ? { inputMode: modes.seasonal, inputValue: 100 } : {}), packs: planned && !value ? { create: [{ packSizeId: "s", quantity: 60 }, { packSizeId: "l", quantity: 40 }] } : undefined } });
    }
  }
  const amounts = modes.monthly === "AMOUNT" || modes.monthly === "NBV";
  await db.monthlyEntry.createMany({ data: [["dec", 30, 7, 650], ["jan", 20, 0, 0]].map(([seasonMonthId, plan, saleQty, saleValue]) => ({ planLineId: "old-p1", seasonMonthId: String(seasonMonthId), saleQty: Number(saleQty), saleValue: Number(saleValue), ...(amounts ? { inputMode: modes.monthly, planValue: Number(plan) } : { planQty: Number(plan) }) })) });
  await db.monthlyPlan.createMany({ data: [["oct", "APPROVED"], ["nov", "DRAFT"], ["dec", "APPROVED"], ["jan", "APPROVED"]].map(([m, status]) => ({ id: `mp-${m}`, seasonPlanId: "official", seasonMonthId: m!, officerId: "so1", status: status as "DRAFT" })) });
  await db.salesUploadMonth.create({ data: { monthKey: "2026-12", complete: true, actuals: { create: [{ dealerId: "new1", productId: "p1", quantity: 3, amount: 280 }, { dealerId: "old", productId: "p1", quantity: 7, amount: 650 }] } } });
}

/* ---- what the official plan holds ---- */
const num = (v: unknown) => Number(String(v ?? 0));
async function official(dealerId: string, productId = "p1", planId = "official") {
  const line = await db.planLine.findFirst({ where: { productId, planDealer: { seasonPlanId: planId, dealerId } }, include: { packs: true, monthlyEntries: true } });
  const month = (id: string) => { const e = line?.monthlyEntries.find(x => x.seasonMonthId === id); return e ? (e.planValue !== null ? num(e.planValue) : e.planQty) : 0; };
  return { season: line ? (line.inputMode ? num(line.inputValue) : line.packs.reduce((n, p) => n + p.quantity, 0)) : 0, packs: Object.fromEntries((line?.packs ?? []).filter(p => p.quantity).map(p => [p.packSizeId, p.quantity])),
    dec: month("dec"), jan: month("jan"), nov: month("nov"), sold: line?.monthlyEntries.find(e => e.seasonMonthId === "dec")?.saleQty ?? 0, id: line?.id, mode: line?.inputMode ?? null, rate: num(line?.rateSnapshot) };
}
const territory = async () => {
  const data = await report.getGroupProductPlan(admin, "g1", "rabi", { buckets: ["approved"], view: "total", monthIds: [] } as never);
  const row = data.products.find(p => p.productId === "p1");
  return { season: row?.seasonQty ?? 0, months: row?.plannedAllMonths ?? 0 };
};

/* ---- the officer's and approvers' steps ---- */
type Kind = { dealerType: "NEW" | "EXISTING"; planType: "SEASONAL" | "MONTHLY" | "BOTH"; month?: string };
const create = async (k: Kind) => (await requests.createAdditionalRequest(so, { seasonId: "rabi", dealerType: k.dealerType, planType: k.planType, seasonMonthId: k.month })).planId;
const choices = async (planId: string) => (await requests.requestDealerOptions(so, planId)).map(d => d.id).sort();
const enter = (planId: string, dealerId: string, productId: string, n: number | Record<string, number>, mode = "TOTAL_QUANTITY") => planning.saveLines(so, planId, { lines: [typeof n === "number"
  ? { dealerId, productId, mode, value: n } : { dealerId, productId, mode: "PACK_SIZE", packs: Object.entries(n).map(([packSizeId, quantity]) => ({ packSizeId, quantity })) }] });
async function submitted(k: Kind, dealerId: string, productId: string, n: number | Record<string, number>, mode?: string) {
  const planId = await create(k);
  await requests.addAdditionalDealer(so, planId, dealerId);
  await enter(planId, dealerId, productId, n, mode);
  assert.equal((await planning.submitPlan(so, planId)).status, "PENDING_RM");
  return planId;
}
const approveBoth = async (planId: string) => { assert.equal((await planning.approvePlan(rm, planId)).status, "PENDING_ADMIN"); assert.equal((await planning.approvePlan(admin, planId)).status, "APPROVED"); };
const shown = async (ctx: AuthContext, planId: string, dealerId: string, productId = "p1") => {
  const detail = await planning.getPlanDetail(ctx, planId);
  const line = detail.dealers.find(d => d.dealerId === dealerId)!.lines.find(l => l.productId === productId)!;
  const addition = line.inputMode ? num(line.inputValue) : Object.values(line.packs).reduce((a, b) => a + b, 0);
  return { current: line.approved!.current, addition, total: line.approved!.current! + addition, rate: line.rate, month: line.approved!.month, detail };
};

let checks = 0;
async function scenario(name: string, run: () => Promise<void>, modes?: Parameters<typeof seed>[0]) { await seed(modes); await run(); checks++; console.log(`  ok  ${name}`); }

async function main() {
  await scenario("eligible dealers and months for each request type", async () => {
    same((await requests.additionalRequestOptions(so)).seasons.map(s => [s.id, s.months.map(m => `${m.id}:${m.state}`).join(" ")]), [["rabi", "oct:CLOSED nov:NOT_APPROVED dec:AVAILABLE jan:AVAILABLE feb:NO_PLAN"]]);
    same((await requests.additionalRequestOptions(as("so2", Role.SALES_OFFICER))).seasons, [], "no approved Seasonal Plan, no season");
    for (const planType of ["SEASONAL", "MONTHLY"] as const) {
      const month = planType === "MONTHLY" ? "dec" : undefined;
      // new2 is not on the plan at all, new1 has an empty row, moved was appointed under another officer.
      const forNew = await create({ dealerType: "NEW", planType, month });
      same(await choices(forNew), ["moved", "new1", "new2"]);
      for (const dealer of ["unverified", "elsewhere", "old"]) await assert.rejects(requests.addAdditionalDealer(so, forNew, dealer), /fully verified/, `${dealer} is not a selectable new dealer`);
      const forExisting = await create({ dealerType: "EXISTING", planType, month });
      same(await choices(forExisting), ["idle", "old"]);
      await assert.rejects(requests.addAdditionalDealer(so, forExisting, "unverified"), /approved plan/, "an unverified dealer's empty row is not a way in");
    }
    for (const [month, why] of [["oct", /October is closed/], ["nov", /November is not approved/], ["feb", /February is not approved/]] as const)
      for (const dealerType of ["NEW", "EXISTING"] as const) await assert.rejects(create({ dealerType, planType: "MONTHLY", month }), why);
    await assert.rejects(create({ dealerType: "NEW", planType: "MONTHLY" }), /Select a month/);
    assert.equal(await create({ dealerType: "NEW", planType: "SEASONAL" }), await create({ dealerType: "NEW", planType: "SEASONAL" }), "an unused draft is reopened, not duplicated");
    await assert.rejects(requests.createAdditionalRequest(admin, { seasonId: "rabi", dealerType: "NEW", planType: "SEASONAL" }), /owning Sales Officer/);
  });

  await scenario("Existing · Monthly: December 30 + 10 = 40, everything else unchanged", async () => {
    const id = await submitted({ dealerType: "EXISTING", planType: "MONTHLY", month: "dec" }, "old", "p1", 10);
    for (const ctx of [so, rm, admin]) {
      const s = await shown(ctx, id, "old");
      same([s.current, s.addition, s.total], [30, 10, 40], "officer and approvers see the same three figures");
      assert.equal(s.rate, 90, "valued at the approved line's own price");
      same(s.month, { seasonTarget: 100, plannedAllMonths: 50, seasonSales: 7, monthSales: 7 });
    }
    const before = await official("old");
    same([before.season, before.dec, before.jan], [100, 30, 20], "submission changes nothing");
    same(await territory(), { season: 100, months: 50 });
    await planning.approvePlan(rm, id);
    assert.equal((await official("old")).dec, 30, "the first approval changes nothing");
    await assert.rejects(planning.approvePlan(rm, id), "the first approval cannot be repeated");
    // Two final approvals at the same moment: one applies, the other is refused.
    const both = await Promise.allSettled([planning.approvePlan(admin, id), planning.approvePlan(admin, id)]);
    assert.equal(both.filter(r => r.status === "fulfilled").length, 1);
    await assert.rejects(planning.approvePlan(admin, id), /not awaiting approval/);
    const after = await official("old");
    same([after.season, after.dec, after.jan, after.sold, after.id], [100, 40, 20, 7, "old-p1"]);
    same(await territory(), { season: 100, months: 60 }, "the report counts it once");
    const again = await submitted({ dealerType: "EXISTING", planType: "MONTHLY", month: "dec" }, "old", "p1", 5);
    assert.equal((await shown(so, again, "old")).current, 40);
    await approveBoth(again);
    assert.equal((await official("old")).dec, 45, "a later request for the same dealer, product and month");
    const s = await shown(so, id, "old");
    same([s.current, s.addition, s.total], [30, 10, 40], "the first request still reads as it was approved");
    assert.ok(s.detail.additional!.approvedAt);
  });

  await scenario("Old total 100 + quantity to add 20 = 120, on top of whatever is approved by then", async () => {
    await db.monthlyEntry.update({ where: { planLineId_seasonMonthId: { planLineId: "old-p1", seasonMonthId: "dec" } }, data: { planQty: 100 } });
    const planId = await create({ dealerType: "EXISTING", planType: "MONTHLY", month: "dec" });
    await requests.addAdditionalDealer(so, planId, "old");
    // Refused by the server too, and nothing of that save is kept.
    for (const n of [-20, { s: -5 }, { s: 5, l: -1 }] as (number | Record<string, number>)[]) await assert.rejects(enter(planId, "old", "p1", n), /negative/);
    assert.equal((await shown(so, planId, "old")).addition, 0);
    await assert.rejects(planning.submitPlan(so, planId), /at least one addition/, "zero adds nothing");
    await enter(planId, "old", "p1", 20);
    const s = await shown(so, planId, "old");
    assert.deepEqual([s.current, s.addition, s.total], [100, 20, 120]);
    // Another request for the same row is approved while this one is open.
    await approveBoth(await submitted({ dealerType: "EXISTING", planType: "MONTHLY", month: "dec" }, "old", "p1", 5));
    await planning.submitPlan(so, planId);
    assert.equal((await official("old")).dec, 105, "unchanged by this request during review");
    assert.equal((await shown(admin, planId, "old")).current, 105, "the approver sees the current approved quantity");
    await approveBoth(planId);
    const after = await official("old");
    assert.deepEqual([after.dec, after.jan, after.season], [125, 20, 100], "105 + 20, only in December");
    await db.monthlyEntry.update({ where: { planLineId_seasonMonthId: { planLineId: "old-p1", seasonMonthId: "dec" } }, data: { planQty: 100 } });
    const plain = await submitted({ dealerType: "EXISTING", planType: "MONTHLY", month: "dec" }, "old", "p1", 20);
    assert.equal((await official("old")).dec, 100);
    await approveBoth(plain);
    assert.deepEqual([(await official("old")).dec, (await official("old")).jan, (await official("old")).season], [120, 20, 100]);
  });

  await scenario("Existing · Monthly: a product new to the plan, for that month only", async () => {
    const id = await submitted({ dealerType: "EXISTING", planType: "MONTHLY", month: "jan" }, "old", "p3", 8);
    assert.equal((await shown(admin, id, "old", "p3")).current, 0, "a new product starts from zero");
    assert.equal((await official("old", "p3")).id, undefined);
    await approveBoth(id);
    const line = await official("old", "p3");
    same([line.season, line.dec, line.jan], [0, 0, 8]);
    same([(await official("old")).season, (await official("old")).dec, (await official("old")).jan], [100, 30, 20]);
  });

  await scenario("Existing · Seasonal: two requests of 10 and 20 make 130; a new product is added; months stay", async () => {
    const ten = await submitted({ dealerType: "EXISTING", planType: "SEASONAL" }, "old", "p1", { s: 10 });
    const twenty = await submitted({ dealerType: "EXISTING", planType: "SEASONAL" }, "old", "p1", { s: 5, l: 15 });
    const beta = await submitted({ dealerType: "EXISTING", planType: "SEASONAL" }, "old", "p2", { l: 4 });
    const s = await shown(rm, ten, "old");
    same([s.current, s.addition, s.total], [100, 10, 110]);
    assert.equal((await official("old")).season, 100);
    for (const id of [ten, twenty, beta]) await planning.approvePlan(rm, id);
    await Promise.all([ten, twenty, beta].map(id => planning.approvePlan(admin, id)));
    for (const id of [ten, twenty]) for (const ctx of [rm, admin]) await assert.rejects(planning.approvePlan(ctx, id));
    const after = await official("old");
    same([after.season, after.packs, after.dec, after.jan, after.sold], [130, { s: 75, l: 55 }, 30, 20, 7]);
    same((await official("old", "p2")).packs, { l: 4 });
    assert.equal((await territory()).season, 130);
  });

  await scenario("New · Monthly, then the dealer's first seasonal target", async () => {
    const id = await submitted({ dealerType: "NEW", planType: "MONTHLY", month: "dec" }, "new2", "p1", 10);
    assert.equal((await db.planDealer.count({ where: { seasonPlanId: "official", dealerId: "new2" } })), 0, "not on the plan while under review");
    await approveBoth(id);
    let d = await official("new2");
    same([d.season, d.nov, d.dec, d.jan], [0, 0, 10, 0], "only December changes; the seasonal target stays zero");
    same(await territory(), { season: 100, months: 60 }, "the new dealer's month is in the report");
    // More for the same month, as a new dealer still and as an existing one.
    await approveBoth(await submitted({ dealerType: "EXISTING", planType: "MONTHLY", month: "dec" }, "new2", "p1", 2));
    const first = await create({ dealerType: "NEW", planType: "SEASONAL" });
    assert.ok((await choices(first)).includes("new2"), "an approved monthly-only addition does not block the first seasonal target");
    await requests.addAdditionalDealer(so, first, "new2");
    await enter(first, "new2", "p1", { s: 50 });
    await planning.submitPlan(so, first);
    assert.equal((await official("new2")).season, 0);
    await approveBoth(first);
    d = await official("new2");
    same([d.season, d.dec, d.jan], [50, 12, 0]);
    same(await territory(), { season: 150, months: 62 });
    assert.ok(!(await choices(await create({ dealerType: "NEW", planType: "SEASONAL" }))).includes("new2"), "no longer new");
    assert.ok((await choices(await create({ dealerType: "EXISTING", planType: "SEASONAL" }))).includes("new2"), "now an existing dealer");
  });

  await scenario("New · Seasonal: an empty row does not block it, and recorded sales are kept", async () => {
    const id = await submitted({ dealerType: "NEW", planType: "SEASONAL" }, "new1", "p1", { s: 25 });
    same([(await shown(admin, id, "new1")).current, (await official("new1")).season], [0, 0]);
    await approveBoth(id);
    const d = await official("new1");
    same([d.season, d.dec, d.sold, d.id], [25, 0, 3, "new1-p1"], "target added; December sales recorded without a December target");
    assert.equal((await official("old")).season, 100);
  });

  await scenario("a month that closes, a plan that is reopened or a dealer who moves stops the approval with the reason", async () => {
    const id = await submitted({ dealerType: "NEW", planType: "MONTHLY", month: "dec" }, "new1", "p1", 10);
    await planning.approvePlan(rm, id);
    await db.seasonMonth.update({ where: { id: "dec" }, data: { status: "CLOSED" } });
    await assert.rejects(planning.approvePlan(admin, id), /December is closed/);
    same((await planning.getPlanDetail(admin, id)).additional!.issues.map(i => i.code), ["month_closed"], "and the screen says so");
    await db.seasonMonth.update({ where: { id: "dec" }, data: { status: "OPEN" } });
    await db.monthlyPlan.update({ where: { id: "mp-dec" }, data: { status: "RETURNED" } });
    await assert.rejects(planning.approvePlan(admin, id), /December is not approved/);
    await db.monthlyPlan.update({ where: { id: "mp-dec" }, data: { status: "APPROVED" } });
    await db.dealerAssignment.updateMany({ where: { dealerId: "new1" }, data: { officerId: "so2" } });
    await assert.rejects(planning.approvePlan(admin, id), /assigned to this Sales Officer: Dealer new1/);
    assert.equal((await db.monthlyEntry.count({ where: { planLine: { planDealer: { dealerId: "new1" } } } })), 0, "nothing was applied");
    assert.equal((await db.seasonPlan.findUnique({ where: { id } }))!.status, "PENDING_ADMIN");
    await db.dealerAssignment.updateMany({ where: { dealerId: "new1" }, data: { officerId: "so1" } });
    await planning.approvePlan(admin, id);
    same([(await official("new1")).dec, (await official("new1")).sold], [10, 3]);
    // At submission too.
    const draft = await create({ dealerType: "EXISTING", planType: "MONTHLY", month: "jan" });
    await requests.addAdditionalDealer(so, draft, "old");
    await assert.rejects(planning.submitPlan(so, draft), /at least one addition/);
    await enter(draft, "old", "p1", 1);
    await db.seasonMonth.update({ where: { id: "jan" }, data: { status: "CLOSED" } });
    await assert.rejects(planning.submitPlan(so, draft), /January is closed/);
  });

  await scenario("draft, returned and rejected requests change nothing and stay in the list with their reason", async () => {
    const id = await submitted({ dealerType: "EXISTING", planType: "SEASONAL" }, "old", "p1", { s: 9 });
    await planning.returnPlan(admin, id, { remarks: "Halve it" });
    let detail = await planning.getPlanDetail(so, id);
    same([detail.status, detail.canEdit, detail.additional!.decision?.remarks], ["RETURNED", true, "Halve it"]);
    // Looking at another dealer does not put them in the request.
    await requests.addAdditionalDealer(so, id, "idle");
    await enter(id, "old", "p1", { s: 4 });
    await planning.submitPlan(so, id);
    same((await planning.getPlanDetail(admin, id)).dealers.map(d => d.dealerId), ["old"]);
    await planning.rejectPlan(rm, id, { remarks: "Not now" });
    const row = (await requests.listAdditionalRequests(so)).find(r => r.id === id)!;
    same([row.status, row.dealerType, row.planType, row.monthName, row.dealers.map(d => d.name)], ["REJECTED", "EXISTING", "SEASONAL", null, ["Dealer old"]]);
    assert.equal((await official("old")).season, 100);
    same((await planning.getPlanHistory(so, id)).timeline.map(t => t.action), ["SUBMIT", "RETURN", "SUBMIT", "REJECT"]);
    assert.equal((await requests.listAdditionalRequests(as("so2", Role.SALES_OFFICER))).length, 0, "another officer does not see it");
    // A new dealer left without a target is named.
    const two = await create({ dealerType: "NEW", planType: "SEASONAL" });
    for (const dealer of ["new1", "new2"]) await requests.addAdditionalDealer(so, two, dealer);
    await enter(two, "new1", "p1", { s: 1 });
    await assert.rejects(planning.submitPlan(so, two), /Enter at least one target for: Dealer new2/);
    await requests.removeAdditionalDealer(so, two, "new2");
    await planning.submitPlan(so, two);
    detail = await planning.getPlanDetail(admin, two);
    assert.equal(detail.canEdit, false);
  });

  await scenario("No Plan: quantities left under it are not approved and do not return", async () => {
    await db.planDealer.updateMany({ where: { dealerId: "old" }, data: { noPlan: true } });
    const id = await submitted({ dealerType: "EXISTING", planType: "SEASONAL" }, "old", "p1", { s: 10 });
    assert.equal((await shown(so, id, "old")).current, 0);
    await approveBoth(id);
    same((await official("old")).packs, { s: 10 });
  });

  await scenario("a seasonal revision keeps the officer's edits and gains only later approvals, once", async () => {
    await approveBoth(await submitted({ dealerType: "EXISTING", planType: "SEASONAL" }, "old", "p1", { s: 10 }));
    await approveBoth(await submitted({ dealerType: "NEW", planType: "SEASONAL" }, "new1", "p1", { s: 25 }));
    const revision = await planning.authorizeRevision(admin, "official");
    // In the revision the officer cuts "old" and withdraws "new1".
    await planning.saveLines(so, revision, { lines: [{ dealerId: "old", productId: "p1", mode: "PACK_SIZE", packs: [{ packSizeId: "s", quantity: 0 }, { packSizeId: "l", quantity: 50 }] }] });
    for (const dealer of ["new1", "unverified", "idle"]) await planning.setDealerNoPlan(so, revision, dealer, true, "stopped");
    // Approved while the revision is open.
    await approveBoth(await submitted({ dealerType: "EXISTING", planType: "SEASONAL" }, "old", "p1", { s: 7 }));
    await approveBoth(await submitted({ dealerType: "NEW", planType: "SEASONAL" }, "new2", "p1", { s: 3 }));
    await approveBoth(await submitted({ dealerType: "EXISTING", planType: "MONTHLY", month: "dec" }, "old", "p1", 5));
    assert.equal((await official("old")).season, 117);
    await planning.submitPlan(so, revision);
    await planning.approvePlan(rm, revision);
    await planning.approvePlan(admin, revision);
    same((await official("old", "p1", revision)).packs, { l: 50, s: 7 }, "the edit is kept and only the later approval is added");
    assert.equal((await db.planDealer.findFirst({ where: { seasonPlanId: revision, dealerId: "new1" } }))!.noPlan, true, "a withdrawn dealer stays withdrawn");
    assert.equal((await official("new2", "p1", revision)).season, 3);
    // December was approved on the earlier version and is still the officer's December plan.
    assert.equal((await official("old")).dec, 35);
    await approveBoth(await submitted({ dealerType: "EXISTING", planType: "MONTHLY", month: "dec" }, "old", "p1", 5));
    assert.equal((await official("old")).dec, 40);
    await approveBoth(await submitted({ dealerType: "EXISTING", planType: "SEASONAL" }, "old", "p1", { s: 1 }));
    assert.equal((await official("old", "p1", revision)).season, 58, "new seasonal requests go to the new version");
  });

  await scenario("requests made before the redesign stay readable and can still be approved", async () => {
    const batch = async (id: string, version: number, status: "APPROVED" | "PENDING_ADMIN", dealerId: string) => db.seasonPlan.create({ data: { id, seasonId: "rabi", officerId: "so1", planningType: "ADDITIONAL", version, status, approvedAt: status === "APPROVED" ? new Date("2026-11-01") : null,
      dealers: { create: { dealerId, lines: { create: { productId: "p1", rateSnapshot: 100, nbvPercentSnapshot: 0.5, packs: { create: { packSizeId: "s", quantity: 6 } } } } } } } });
    await batch("legacy-done", 1, "APPROVED", "new2");
    await batch("legacy-open", 2, "PENDING_ADMIN", "new1");
    same((await requests.listAdditionalRequests(so)).map(r => [r.id, r.dealerType, r.planType]).sort(), [["legacy-done", "NEW", "SEASONAL"], ["legacy-open", "NEW", "SEASONAL"]]);
    const s = await shown(so, "legacy-done", "new2");
    same([s.current, s.addition, s.total], [0, 6, 6]);
    await planning.approvePlan(admin, "legacy-open");
    assert.equal((await official("new1")).season, 6);
    assert.equal(await create({ dealerType: "NEW", planType: "SEASONAL" }).then(async id => (await db.seasonPlan.findUnique({ where: { id } }))!.version), 3);
  });

  for (const mode of ["TOTAL_QUANTITY", "AMOUNT", "NBV"] as const) await scenario(`season planned in ${mode}: seasonal and monthly additions use the same unit`, async () => {
    const seasonal = await submitted({ dealerType: "EXISTING", planType: "SEASONAL" }, "old", "p1", 12, mode);
    const s = await shown(admin, seasonal, "old");
    same([s.detail.seasonalMode, s.current, s.total], [mode, 100, 112]);
    await approveBoth(seasonal);
    await approveBoth(await submitted({ dealerType: "EXISTING", planType: "MONTHLY", month: "dec" }, "old", "p1", 11, mode));
    await approveBoth(await submitted({ dealerType: "NEW", planType: "MONTHLY", month: "dec" }, "new1", "p1", 4, mode));
    const d = await official("old");
    same([d.mode, d.season, d.dec, d.jan], [mode, 112, 41, 20]);
    same([(await official("new1")).season, (await official("new1")).dec, (await official("new1")).sold], [0, 4, 3]);
  }, { seasonal: mode, monthly: mode });

  await scenario("a target stored in another unit: quantities combine; units that cannot are refused by name", async () => {
    await db.season.update({ where: { id: "rabi" }, data: { seasonalMode: "TOTAL_QUANTITY" } });
    await approveBoth(await submitted({ dealerType: "EXISTING", planType: "SEASONAL" }, "old", "p1", 10));
    same([(await official("old")).mode, (await official("old")).season], ["TOTAL_QUANTITY", 110]);
    await db.planLine.update({ where: { id: "old-p1" }, data: { inputMode: "AMOUNT", inputValue: 9000 } });
    await approveBoth(await submitted({ dealerType: "EXISTING", planType: "SEASONAL" }, "old", "p1", 10));
    same([(await official("old")).mode, (await official("old")).season], ["AMOUNT", 9900], "10 units at the approved price of 90");
  });
  /** A second seasonal version, approved, with the same targets (and one more product target when given). */
  const revise = async (alpha?: number) => {
    const v2 = await planning.authorizeRevision(admin, "official");
    for (const dealer of ["new1", "unverified", "idle"]) await planning.setDealerNoPlan(so, v2, dealer, true);
    if (alpha) await enter(v2, "old", "p1", { s: alpha }, "PACK_SIZE");
    await planning.submitPlan(so, v2); await planning.approvePlan(rm, v2); await planning.approvePlan(admin, v2);
    return v2;
  };
  await scenario("a month approved on an earlier version is not planned again, so it counts once; it can still be added to and corrected", async () => {
    const v2 = await revise();
    same(await territory(), { season: 100, months: 50 });
    const info = await monthly.getSeasonalPlanMonths(so, v2);
    same(info.months.map(m => [m.id, m.otherVersion && `${m.otherVersion.status} v${m.otherVersion.version}`]), [["nov", null], ["dec", "APPROVED v1"], ["jan", "APPROVED v1"], ["feb", null]]);
    await assert.rejects(monthly.createMonthlyPlan(so, v2, "dec"), /December is already approved on version 1.*Use Additional Plan/);
    await assert.rejects(monthly.createMonthlyPlan(admin, v2, "dec"), /already approved on version 1/);
    // A month nobody submitted (November is a draft on version 1) or planned is still free.
    await monthly.createMonthlyPlan(so, v2, "nov"); await monthly.createMonthlyPlan(so, v2, "feb");
    await approveBoth(await submitted({ dealerType: "EXISTING", planType: "MONTHLY", month: "dec" }, "old", "p1", 10));
    same([await territory(), (await official("old")).dec], [{ season: 100, months: 60 }, 40]);
    // The administrator's correction works on that month too, and can lower it.
    await corrections.adminEditMonthly(admin, "mp-dec", [{ planLineId: "old-p1", seasonMonthId: "dec", planQty: 25 }], "Lowered");
    same(await territory(), { season: 100, months: 45 });
  });

  await scenario("a second plan of the same month started before this rule cannot be submitted or approved, and does not block requests", async () => {
    const v2 = await revise();
    await db.monthlyPlan.create({ data: { id: "mp-dec-2", seasonPlanId: v2, seasonMonthId: "dec", officerId: "so1", status: "DRAFT" } });
    await assert.rejects(monthly.submitMonthlyPlan(so, "mp-dec-2"), /December is already approved on version 1/);
    for (const status of ["PENDING_RM", "PENDING_ADMIN"] as const) {
      await db.monthlyPlan.update({ where: { id: "mp-dec-2" }, data: { status } });
      await assert.rejects(monthly.approveMonthlyPlan(status === "PENDING_RM" ? rm : admin, "mp-dec-2"), /December is already approved on version 1/);
    }
    await monthly.returnMonthlyPlan(admin, "mp-dec-2", "Use Additional Plan");
    await approveBoth(await submitted({ dealerType: "EXISTING", planType: "MONTHLY", month: "dec" }, "old", "p1", 10));
    same([await territory(), (await official("old")).dec], [{ season: 100, months: 60 }, 40]);
    // Two versions of one month waiting together: whichever is approved first is the only one.
    await db.monthlyPlan.update({ where: { id: "mp-jan" }, data: { status: "PENDING_ADMIN" } });
    await assert.rejects(monthly.createMonthlyPlan(so, v2, "jan"), /January is already waiting for approval on version 1/);
    await db.monthlyPlan.create({ data: { id: "mp-jan-2", seasonPlanId: v2, seasonMonthId: "jan", officerId: "so1", status: "PENDING_ADMIN" } });
    const both = await Promise.allSettled(["mp-jan", "mp-jan-2"].map(id => monthly.approveMonthlyPlan(admin, id)));
    same(both.map(r => r.status).sort(), ["fulfilled", "rejected"]);
  });

  await scenario("requests of a closed season stay readable and cannot be changed", async () => {
    const done = await submitted({ dealerType: "EXISTING", planType: "SEASONAL" }, "old", "p1", { s: 10 }); await approveBoth(done);
    const waiting = await submitted({ dealerType: "EXISTING", planType: "SEASONAL" }, "old", "p1", { s: 5 });
    await db.season.update({ where: { id: "rabi" }, data: { status: "CLOSED" } });
    for (const ctx of [so, rm, admin]) same((await requests.listAdditionalRequests(ctx)).map(r => [r.id, r.status, r.seasonOpen]).sort(), [[done, "APPROVED", false], [waiting, "PENDING_RM", false]].sort());
    same((await requests.listAdditionalRequests(as("so2", Role.SALES_OFFICER))), []);
    await assert.rejects(planning.getPlanDetail(as("so2", Role.SALES_OFFICER), done), (e: { status?: number }) => e.status === 403 || e.status === 404, "another officer still cannot open it");
    const s = await shown(so, done, "old");
    same([s.current, s.addition, s.total, s.detail.seasonOpen, s.detail.canEdit, s.detail.additional!.issues], [100, 10, 110, false, false, []]);
    same((await planning.getPlanHistory(so, done)).timeline.map(t => t.action), ["SUBMIT", "APPROVE", "APPROVE"]);
    const open = await planning.getPlanDetail(admin, waiting);
    same([open.additional!.issues.map(i => i.code), open.dealers[0]!.lines.find(l => l.productId === "p1")!.approved!.current], [["season_closed"], null], "nothing was approved: the old total is unknown, not zero");
    await assert.rejects(planning.approvePlan(admin, waiting)); await assert.rejects(planning.returnPlan(admin, waiting, { remarks: "x" })); await assert.rejects(planning.recallPlan(so, waiting));
    await assert.rejects(planning.getPlanDetail(so, "official"), (e: { status?: number }) => e.status === 404, "ordinary plans of a closed season stay hidden as before");
    assert.equal((await official("old")).season, 110);
  });

  await scenario("a dealer moved from another officer can be planned as an existing dealer, seasonal and monthly", async () => {
    // "handed" was so2's, with 50 on so2's approved plan; "fresh" was typed in by hand and never had another officer.
    await db.dealer.createMany({ data: ["handed", "fresh", "gone"].map(id => ({ id, name: `Dealer ${id}`, status: id === "gone" ? "INACTIVE" : "ACTIVE", isActive: id !== "gone" })) });
    await db.seasonPlan.create({ data: { id: "theirs", seasonId: "rabi", officerId: "so2", status: "APPROVED", isActiveVersion: true, dealers: { create: { dealerId: "handed", lines: { create: { productId: "p1", rateSnapshot: 90, nbvPercentSnapshot: 0.5, packs: { create: [{ packSizeId: "s", quantity: 50 }] } } } } } } });
    for (const dealerId of ["handed", "gone"]) await db.dealerAssignment.createMany({ data: [{ dealerId, officerId: "so2", effectiveFrom: new Date("2025-01-01"), effectiveTo: new Date("2026-12-01") }, { dealerId, officerId: "so1", effectiveFrom: new Date("2026-12-01") }] });
    await db.dealerAssignment.create({ data: { dealerId: "fresh", officerId: "so1", effectiveFrom: new Date("2026-12-01") } });
    const seasonal = await create({ dealerType: "EXISTING", planType: "SEASONAL" });
    same(await choices(seasonal), ["handed", "idle", "old"]);
    same(await choices(await create({ dealerType: "EXISTING", planType: "MONTHLY", month: "dec" })), ["handed", "idle", "old"]);
    assert.ok(!(await choices(await create({ dealerType: "NEW", planType: "SEASONAL" }))).includes("handed"));
    for (const dealer of ["fresh", "gone", "unverified", "elsewhere", "moved"]) await assert.rejects(requests.addAdditionalDealer(so, seasonal, dealer), /approved plan/, dealer);
    const month = await submitted({ dealerType: "EXISTING", planType: "MONTHLY", month: "dec" }, "handed", "p1", 6); await approveBoth(month);
    same([(await official("handed")).dec, (await official("handed")).season], [6, 0]);
    await approveBoth(await submitted({ dealerType: "EXISTING", planType: "SEASONAL" }, "handed", "p1", { s: 20 }));
    same([(await official("handed")).dec, (await official("handed")).season], [6, 20]);
    same(await territory(), { season: 120, months: 56 }, "the former officer's 50 is not counted for this dealer");
    assert.equal((await official("handed", "p1", "theirs")).season, 50, "the former officer's plan is untouched");
    // Handed on again before approval: refused, nothing added.
    const again = await submitted({ dealerType: "EXISTING", planType: "SEASONAL" }, "handed", "p1", { s: 1 });
    await db.dealerAssignment.updateMany({ where: { dealerId: "handed", effectiveTo: null }, data: { officerId: "so2" } });
    await assert.rejects(planning.approvePlan(rm, again), /Dealer handed/);
    assert.equal((await official("handed")).season, 20);
  });

  await scenario("what the warnings are based on: other waiting requests, and season figures across versions", async () => {
    const line = async (id: string, product = "p1") => (await planning.getPlanDetail(rm, id)).dealers.find(d => d.dealerId === "old")!.lines.find(l => l.productId === product)!.approved!;
    const first = await submitted({ dealerType: "EXISTING", planType: "SEASONAL" }, "old", "p1", { s: 10 });
    const second = await submitted({ dealerType: "EXISTING", planType: "SEASONAL" }, "old", "p1", { s: 4, l: 3 });
    const third = await submitted({ dealerType: "EXISTING", planType: "SEASONAL" }, "old", "p2", { s: 2 });
    const dec = await submitted({ dealerType: "EXISTING", planType: "MONTHLY", month: "dec" }, "old", "p1", 5);
    const jan = await submitted({ dealerType: "EXISTING", planType: "MONTHLY", month: "jan" }, "old", "p1", 5);
    same([(await line(first)).pending, (await line(second)).pending, (await line(third)).pending, (await line(third, "p2")).pending], [7, 10, 17, undefined]);
    same([(await line(dec)).pending, (await line(jan)).pending], [undefined, undefined], "another month, or the season, is not the same target");
    await approveBoth(first);
    same([(await line(second)).pending, (await line(second)).current], [undefined, 110], "once approved it is part of the old total instead");
    await planning.returnPlan(rm, second, { remarks: "Again" });
    assert.equal((await line(third)).pending, undefined, "a returned request is not waiting");
    same((await line(dec)).month, { seasonTarget: 110, plannedAllMonths: 50, seasonSales: 7, monthSales: 7 });
    // After a revision to 200 the approved months are still on version 1, but the season target is version 2's.
    await planning.rejectPlan(rm, third, { remarks: "No" });
    await revise(160);
    same((await line(dec)).month, { seasonTarget: 200, plannedAllMonths: 50, seasonSales: 7, monthSales: 7 });
  });

  await scenario("a version under review says which approved additions it will still receive", async () => {
    await approveBoth(await submitted({ dealerType: "EXISTING", planType: "SEASONAL" }, "old", "p1", { s: 1 }));
    const v2 = await planning.authorizeRevision(admin, "official");
    same((await planning.getPlanDetail(admin, v2)).carriedAdditions, [], "what was approved before is already in the copy");
    for (const quantity of [10, 5]) await approveBoth(await submitted({ dealerType: "EXISTING", planType: "SEASONAL" }, "old", "p1", { s: quantity }));
    await approveBoth(await submitted({ dealerType: "EXISTING", planType: "MONTHLY", month: "dec" }, "old", "p1", 3));
    const listed = [{ dealerName: "Dealer old", productName: "Alpha", mode: "PACK_SIZE", quantity: 15 }];
    for (const ctx of [so, rm, admin]) same((await planning.getPlanDetail(ctx, v2)).carriedAdditions, listed);
    for (const dealer of ["new1", "unverified", "idle"]) await planning.setDealerNoPlan(so, v2, dealer, true);
    await planning.submitPlan(so, v2); await planning.approvePlan(admin, v2);
    same([(await official("old", "p1", v2)).season, (await planning.getPlanDetail(admin, v2)).carriedAdditions], [116, []], "exactly what was listed is added");
  });
  const both = { dealerType: "EXISTING", planType: "BOTH", month: "dec" } as const;
  await scenario("month and season in one request: the same quantity is added to each, once", async () => {
    same((await requests.additionalRequestOptions(so)).seasons.map(s => s.both), [true]);
    const id = await submitted(both, "old", "p3", { s: 4, l: 6 }); // Gamma is in the catalogue but in neither plan
    const open = await shown(rm, id, "old", "p3");
    same([open.current, open.addition, open.detail.seasonalMode, open.detail.additional!.planType, open.detail.additional!.monthName], [0, 10, "PACK_SIZE", "BOTH", "December"]);
    same([(await official("old", "p3")).season, (await official("old", "p3")).dec], [0, 0], "nothing before final approval");
    await planning.approvePlan(rm, id);
    const twice = await Promise.allSettled([planning.approvePlan(admin, id), planning.approvePlan(admin, id)]);
    assert.equal(twice.filter(r => r.status === "fulfilled").length, 1);
    const gamma = await official("old", "p3");
    same([gamma.season, gamma.packs, gamma.dec, gamma.jan, gamma.rate], [10, { s: 4, l: 6 }, 10, 0, 10]);
    assert.equal((await db.planLine.findUnique({ where: { id: gamma.id! } }))!.isAdditional, false, "a seasonal product now, not a month-only one");
    same([(await shown(so, id, "old", "p3")).current, (await shown(so, id, "old", "p3")).addition], [0, 10], "still reads as approved");
    // A product already planned: the old total shown is the month's, and both grow by the same amount.
    const more = await submitted(both, "old", "p1", { s: 5 });
    const s = await shown(admin, more, "old");
    same([s.current, s.addition, s.total, s.rate, s.month], [30, 5, 35, 90, { seasonTarget: 100, plannedAllMonths: 50, seasonSales: 7, monthSales: 7 }]);
    same(s.detail.dealers[0]!.lines.find(l => l.productId === "p1")!.approved!.packs, {}, "the season's packs are not shown as the month's");
    await approveBoth(more);
    const alpha = await official("old");
    same([alpha.season, alpha.packs, alpha.dec, alpha.jan, alpha.sold, alpha.id, alpha.rate], [105, { s: 65, l: 40 }, 35, 20, 7, "old-p1", 90]);
    same(await territory(), { season: 105, months: 55 });
    for (const history of [{ seasonPlanId: "official" }, { monthlyPlanId: "mp-dec" }]) assert.equal(await db.approvalAction.count({ where: { ...history, remarks: { startsWith: "Additional Plan request" } } }), 2, "both plans keep it in their history");
  });

  await scenario("month and season in one request for a new dealer, with the sales already recorded", async () => {
    await approveBoth(await submitted({ ...both, dealerType: "NEW" }, "new1", "p1", { s: 8 }));
    await approveBoth(await submitted({ ...both, dealerType: "NEW" }, "new2", "p1", { l: 2 }));
    const [first, second] = [await official("new1"), await official("new2")];
    same([first.season, first.dec, first.sold], [8, 8, 3]); same([second.season, second.dec], [2, 2]);
    same(await territory(), { season: 110, months: 60 });
  });

  await scenario("month and season in one request after a revision: the month's version and the active version each get their part", async () => {
    const draft = await planning.authorizeRevision(admin, "official");
    await approveBoth(await submitted(both, "old", "p3", { s: 4 })); // while version 2 is still a draft
    same((await planning.getPlanDetail(admin, draft)).carriedAdditions!.map(c => [c.productName, c.quantity]), [["Gamma", 4]]);
    for (const dealer of ["new1", "unverified", "idle"]) await planning.setDealerNoPlan(so, draft, dealer, true);
    await planning.submitPlan(so, draft); await planning.approvePlan(admin, draft);
    same([(await official("old", "p3", draft)).season, (await official("old", "p3", draft)).dec, (await official("old", "p3")).dec], [4, 0, 4], "the season part is carried, the month stays where it is approved");
    await approveBoth(await submitted(both, "old", "p1", { l: 3 }));
    const [v1, v2] = [await official("old"), await official("old", "p1", draft)];
    same([v1.season, v1.dec, v2.season, v2.packs, v2.dec], [100, 33, 103, { s: 60, l: 43 }, 0]);
    same(await territory(), { season: 103, months: 53 });
  });

  await scenario("month and season in one request: other waiting requests, units, and refusals", async () => {
    const pending = async (id: string) => (await planning.getPlanDetail(rm, id)).dealers[0]!.lines.find(l => l.productId === "p1")!.approved!.pending;
    const [one, season, dec, jan] = [await submitted(both, "old", "p1", { s: 1 }), await submitted({ dealerType: "EXISTING", planType: "SEASONAL" }, "old", "p1", { s: 10 }),
      await submitted({ dealerType: "EXISTING", planType: "MONTHLY", month: "dec" }, "old", "p1", 100), await submitted({ dealerType: "EXISTING", planType: "MONTHLY", month: "jan" }, "old", "p1", 1000)];
    same([await pending(one), await pending(season), await pending(dec), await pending(jan)], [110, 1, 1, undefined]);
    await assert.rejects(create({ dealerType: "EXISTING", planType: "BOTH" }), /Select a month/);
    await assert.rejects(create({ ...both, month: "nov" }), /November is not approved/);
    await db.season.update({ where: { id: "rabi" }, data: { monthlyMode: "AMOUNT" } });
    same((await requests.additionalRequestOptions(so)).seasons.map(s => s.both), [false]);
    await assert.rejects(create(both), /different units/); await assert.rejects(planning.approvePlan(rm, one), /different units/);
    assert.equal((await official("old")).season, 100);
  });
  await scenario("month and season in one request when both are planned by amount", async () => {
    await approveBoth(await submitted(both, "old", "p1", 12.5, "AMOUNT"));
    const alpha = await official("old");
    same([alpha.season, alpha.mode, alpha.dec], [112.5, "AMOUNT", 42.5]);
  }, { seasonal: "AMOUNT", monthly: "AMOUNT" });

  await scenario("a draft season can take a product that joined the catalogue later", async () => {
    await assert.rejects(planning.addSeasonalProduct(so, "official", "p3"), /cannot be edited/, "not once it is approved");
    const v2 = await planning.authorizeRevision(admin, "official");
    same(await planning.seasonalProductCandidates(so, v2, "old"), [{ productId: "p3", productName: "Gamma" }]);
    for (const ctx of [rm, admin, as("so2", Role.SALES_OFFICER)]) await assert.rejects(planning.addSeasonalProduct(ctx, v2, "p3"), /Only the owning/);
    await assert.rejects(planning.seasonalProductCandidates(as("so2", Role.SALES_OFFICER), v2, "old"));
    await db.product.create({ data: { id: "p4", name: "Withdrawn", rate: 1, nbvPercent: 0.1, isActive: false } });
    await assert.rejects(planning.addSeasonalProduct(so, v2, "p4"), /catalogue/);
    const results = await Promise.all([planning.addSeasonalProduct(so, v2, "p3"), planning.addSeasonalProduct(so, v2, "p3")]);
    same(results.map(r => r.added).sort(), [0, 4], "twice at once: one row for each dealer");
    same(await planning.seasonalProductCandidates(so, v2, "old"), []);
    const lines = (await planning.getPlanDetail(so, v2)).dealers.map(d => d.lines.filter(l => l.productId === "p3").map(l => [Object.values(l.packs).length, l.rate]));
    same(lines, [[[0, 10]], [[0, 10]], [[0, 10]], [[0, 10]]], "every dealer has it once, at zero and at the catalogue price");
    await enter(v2, "old", "p3", { s: 9 });
    for (const dealer of ["new1", "unverified", "idle"]) await planning.setDealerNoPlan(so, v2, dealer, true);
    await planning.submitPlan(so, v2);
    await assert.rejects(planning.addSeasonalProduct(so, v2, "p3"), /cannot be edited/);
    await planning.approvePlan(admin, v2);
    same([(await official("old", "p3", v2)).season, (await official("old", "p1", v2)).season], [9, 100]);
    const request = await create({ dealerType: "EXISTING", planType: "SEASONAL" });
    await assert.rejects(planning.addSeasonalProduct(so, request, "p3"), /not found/);
  });
  console.log(`Additional Plan (database): ${checks} scenarios PASS`);
}
main().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => db.$disconnect());
