import assert from "node:assert/strict";
import { testLoader, TestApiError } from "../dealer-tags/test-loader";
import type { AuthContext } from "@/lib/http";

interface TargetLine {
  productId: string; inputMode: string | null; inputValue: number | null;
  rateSnapshot: number; nbvPercentSnapshot: number; packs: { packSizeId: string; quantity: number }[];
}
interface TargetDealer {
  dealerId: string; dealer?: { name: string }; noPlan: boolean; lines: TargetLine[];
}
interface Batch {
  id: string; seasonId: string; officerId: string; planningType: string; version: number;
  status: string; lifecycleState: string; isActiveVersion: boolean; dealers: TargetDealer[];
}
const line = (quantity: number): TargetLine => ({ productId: "p", inputMode: null, inputValue: null,
  rateSnapshot: 100, nbvPercentSnapshot: .4, packs: [{ packSizeId: "pack", quantity }] });
const parent: Batch = { id: "season-plan", seasonId: "season", officerId: "so", planningType: "SEASONAL", version: 1,
  status: "APPROVED", lifecycleState: "ACTIVE", isActiveVersion: true,
  dealers: [{ dealerId: "original", noPlan: false, lines: [line(10)] }] };
const batches: Batch[] = [parent];
const verified = ["dealer1", "dealer2", "dealer3"];
const ownership = new Map(verified.map(id => [id, "so"]));
const byId = (id: string) => batches.find(batch => batch.id === id)!;
const total = (batch: Batch) => batch.dealers.reduce((sum, dealer) => sum + dealer.lines.reduce((n, l) => n + l.packs.reduce((q,p) => q + p.quantity, 0), 0), 0);
const history: unknown[] = [];
const actualEntries: { planLineId: string; seasonMonthId: string; saleQty: number; saleValue: number }[] = [];
const tx = {
  $executeRaw: async () => 0,
  seasonPlan: {
    findFirst: async () => parent,
    findUnique: async ({ where }: { where: { id: string } }) => byId(where.id),
    findMany: async ({ where }: { where: { planningType?: string; status?: string } }) =>
      batches.filter(batch => batch.planningType === where.planningType && (!where.status || batch.status === where.status)).sort((a,b) => b.version - a.version),
    create: async ({ data }: { data: Omit<Batch,"id"|"dealers"|"lifecycleState"|"isActiveVersion"> }) => {
      const batch: Batch = { ...data, id: `batch${data.version}`, lifecycleState: "ACTIVE", isActiveVersion: false, dealers: [] };
      batches.push(batch);
      return batch;
    },
    update: async ({ where, data }: { where: { id: string }; data: Partial<Batch> }) => Object.assign(byId(where.id), data),
  },
  // dealer1 was appointed in an earlier season's Party Planning; a season filter would hide it.
  partyMonthlyPlan: { findMany: async ({ where }: { where: { seasonId?: string } }) => verified
    .map(id => ({ id: `appointment-${id}`, seasonId: id === "dealer1" ? "earlier-season" : "season", appointedDealer: { id, name: id } }))
    .filter(row => !where.seasonId || row.seasonId === where.seasonId) },
  planDealer: {
    findUnique: async ({ where }: { where: { seasonPlanId_dealerId: { seasonPlanId: string; dealerId: string } } }) =>
      byId(where.seasonPlanId_dealerId.seasonPlanId).dealers.find(dealer => dealer.dealerId === where.seasonPlanId_dealerId.dealerId) ?? null,
    findMany: async ({ where }: { where: { seasonPlanId: string; dealerId?: { in: string[] } } }) =>
      byId(where.seasonPlanId).dealers.filter(d => !where.dealerId || where.dealerId.in.includes(d.dealerId)).map(d => ({ ...d, id: d.dealerId })),
    create: async ({ data }: { data: { seasonPlanId: string; dealerId: string; lines: { create: (Omit<TargetLine,"packs"> & { packs: { create: TargetLine["packs"] } })[] } } }) => {
      const dealer = { dealerId: data.dealerId, dealer: { name: data.dealerId }, noPlan: false, lines: data.lines.create.map(l => ({ ...l, packs: l.packs.create.map(p => ({ ...p, quantity: p.quantity ?? 0 })) })) };
      byId(data.seasonPlanId).dealers.push(dealer); return dealer;
    },
  },
  user: { findUnique: async () => ({ name: "Officer" }) },
  season: { findUnique: async () => ({ name: "Kharif", year: 2026, months: [{ id: "month", name: "June", order: 1, calendarMonth: 6, calendarYear: 2026 }] }) },
  salesUploadMonth: { findMany: async () => [{ monthKey: "2026-06", complete: true, coveredDealerIds: [],
    actuals: [{ dealerId: "dealer1", productId: "p", quantity: 2, amount: 200 }] }] },
  planLine: { findMany: async ({ where }: { where: { planDealer: { seasonPlanId: string; dealerId: { in: string[] } } } }) =>
    byId(where.planDealer.seasonPlanId).dealers.filter(d => where.planDealer.dealerId.in.includes(d.dealerId))
      .flatMap(d => d.lines.map(l => ({ id: d.dealerId + l.productId, productId: l.productId, planDealer: { dealerId: d.dealerId } }))) },
  monthlyEntry: { createMany: async ({ data }: { data: typeof actualEntries }) => {
    for (const entry of data) if (!actualEntries.some(e => e.planLineId === entry.planLineId && e.seasonMonthId === entry.seasonMonthId)) actualEntries.push(entry);
  } },
  packSize: { findMany: async () => [{ id: "pack" }] },
  approvalAction: { create: async ({ data }: { data: unknown }) => history.push(data) },
};
const db = { ...tx, $transaction: async <T>(fn: (client: typeof tx) => Promise<T>) => fn(tx) };
const so = { userId: "so", role: "SALES_OFFICER", groupId: "mp", username: "so" } as AuthContext;
const admin = { userId: "admin", role: "SUPER_ADMIN", groupId: null, username: "admin" } as AuthContext;
const load = testLoader({
  "@/lib/prisma": { prisma: db },
  "@/lib/http": { ApiError: TestApiError },
  "@/lib/scope": {
    getOfficerScope: async () => ({ all: true, ids: [] }), assertOfficerInScope: async () => {},
    isPlanOwner: (ctx: AuthContext, officer: string) => ctx.userId === officer,
    getCurrentManagerId: async () => "rm",
    getCurrentOwnerByDealer: async () => ownership,
  },
  "@/features/users/catalogue.server": { planningProductsForOfficer: async () => [{ productId: "p", rate: 100, nbvPercent: .4 }] },
  "@/lib/dealer-display-name.server": { loadDealerAliasNameMap: async () => new Map() },
  "@/lib/plan-row-lock.server": { lockSeasonPlan: async (_tx: unknown, id: string) => byId(id) },
  "@/features/tally/rollout": { salesSyncEnabled: () => false },
  "@/features/accounts/permissions": {
    isAdministrativeRole: (role: string) => role === "SUPER_ADMIN", hasAdminPermission: () => false, assertAdminPermission: () => {},
  },
  "@/features/accounts/identity": {},
  "@/features/products/merge.server": {},
  "@/lib/dealer-tags.server": {},
  "@/features/seasons/service.server": {},
  "@/features/notifications/service.server": { createNotification: async () => {}, notifyMany: async () => {}, getSuperAdminIds: async () => [] },
  "@/lib/audit": {},
  "./lifecycle.server": { assertLifecycleEditable: () => {} },
});
const svc = load<typeof import("./additional-plan.server")>("src/features/planning/additional-plan.server.ts");
const planning = load<typeof import("./service.server")>("src/features/planning/service.server.ts");
const add = (dealerId: string) => svc.addAdditionalDealer(so, "season", "so", dealerId);
const approve = (id: string) => planning.approvePlan(admin, id);
const rm = { userId: "rm", role: "REGIONAL_MANAGER", groupId: "mp", username: "rm" } as AuthContext;

async function main() {
  await assert.rejects(() => add("unverified"), /fully verified/);
  await assert.rejects(() => svc.addAdditionalDealer(admin, "season", "so", "dealer1"), /owning Sales Officer/);
  const eligible = (await svc.getAdditionalFile(so, "season", "so")).eligible.map(d => d.id);
  assert.ok(eligible.includes("dealer1"), "a verified appointment from an earlier season is offered");
  const first = await add("dealer1");
  const second = await add("dealer2");
  assert.equal(first.planId, second.planId, "new dealers share the editable submission");
  byId(first.planId).dealers[0].lines = [line(4)];
  byId(first.planId).dealers[1].lines = [line(6)];
  await svc.validateAdditionalDealers(tx as never, byId(first.planId));
  byId(first.planId).status = "PENDING_RM";
  await planning.approvePlan(rm, first.planId);
  assert.equal(byId(first.planId).status, "PENDING_ADMIN");
  assert.equal(total(parent), 10, "pending targets do not enter the Seasonal Plan");
  const third = await add("dealer3");
  assert.notEqual(third.planId, first.planId, "new draft while an earlier batch awaits approval");
  byId(third.planId).dealers[0].lines = [line(8)];
  await approve(first.planId);
  assert.equal(total(parent), 20);
  assert.equal(actualEntries[0]?.saleQty, 2);
  assert.equal(actualEntries[0]?.saleValue, 200);
  assert.equal(history.length, 3, "RM approval, parent integration, and final batch approval are recorded");
  await assert.rejects(() => approve(first.planId), /not awaiting approval/);
  assert.equal(total(parent), 20, "retry never adds quantities twice");
  await assert.rejects(() => add("dealer1"), /already has a Seasonal Plan target|already in Additional Plan/);
  await assert.rejects(() => svc.removeAdditionalDealer(so, first.planId, "dealer1"), /editable/);
  const file = await svc.getAdditionalFile(so, "season", "so");
  assert.equal(file.dealers.length, 3);
  assert.equal(file.dealers.filter(d => d.status === "APPROVED").length, 2);
  assert.equal(file.dealers.filter(d => d.status === "DRAFT").length, 1);
  byId(third.planId).status = "PENDING_ADMIN";
  ownership.set("dealer3", "another-so");
  await assert.rejects(() => approve(third.planId), /remain eligible/);
  assert.equal(total(parent), 20);
  ownership.set("dealer3", "so");
  await approve(third.planId);
  assert.equal(total(parent), 28);
  const revision: Batch = { ...parent, id: "revision", version: 2, dealers: [{ dealerId: "original", noPlan: false, lines: [line(10)] }] };
  batches.push(revision);
  await svc.carryAdditionalTargets(tx as never, revision);
  await svc.carryAdditionalTargets(tx as never, revision);
  assert.equal(total(revision), 28, "a new seasonal version retains approved supplements once");
  console.log("Additional Plan: verified dealers (any season), scope, concurrent batches, approval-only integration, retry, reassignment, one file and seasonal revision: PASS");
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
