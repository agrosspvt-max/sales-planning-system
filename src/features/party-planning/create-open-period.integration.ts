/**
 * Regression for open-period filters on Party Planning's compound unique lookups.
 * Uses only a disposable local database:
 * PARTY_CREATE_TEST_URL=postgresql://localhost:5432/party_planning_create_test node --import tsx src/features/party-planning/create-open-period.integration.ts
 */
import assert from "node:assert/strict";
import { PrismaClient, Role } from "@prisma/client";
import { testLoader, TestApiError } from "@/features/dealer-tags/test-loader";
import type { AuthContext } from "@/lib/http";
import { inOpenPlanningPeriod } from "@/lib/open-planning-period";

const url = process.env.PARTY_CREATE_TEST_URL;
if (!url || !["localhost", "127.0.0.1"].includes(new URL(url).hostname) || new URL(url).pathname !== "/party_planning_create_test")
  throw new Error("Only a local database named party_planning_create_test is permitted (set PARTY_CREATE_TEST_URL).");
const prisma = new PrismaClient({ datasources: { db: { url } } });
const load = testLoader({ "@/lib/prisma": { prisma }, "@/lib/http": { ApiError: TestApiError } });
const seasonal = load("src/features/party-planning/seasonal.server.ts") as typeof import("./seasonal.server");
const monthly = load("src/features/party-planning/monthly.server.ts") as typeof import("./monthly.server");

async function main() {
  const suffix = crypto.randomUUID();
  const users = await Promise.all(["a", "b"].map((name) => prisma.user.create({ data: {
    username: `party-period-${name}-${suffix}`, name, passwordHash: "test-only", role: Role.SALES_OFFICER,
  } })));
  const [a, b] = users.map((u) => ({ userId: u.id, role: u.role, username: u.username, groupId: null }) as AuthContext);
  const season = await prisma.season.create({ data: { name: `Party period ${suffix}`, year: 2026 } });
  const month = await prisma.seasonMonth.create({ data: {
    seasonId: season.id, name: "November", order: 1, calendarMonth: 11, calendarYear: 2026,
  } });

  // First creation, resuming an existing plan, and concurrent requests use real Prisma validation.
  const first = await seasonal.createSeasonalSheet(a!, { seasonId: season.id });
  const resumed = await Promise.all(Array.from({ length: 3 }, () => seasonal.createSeasonalSheet(a!, { seasonId: season.id })));
  assert.ok(resumed.every((s) => s.id === first.id), "existing seasonal plan is resumed");
  const concurrent = await Promise.all(Array.from({ length: 3 }, () => seasonal.createSeasonalSheet(b!, { seasonId: season.id })));
  assert.equal(new Set(concurrent.map((s) => s.id)).size, 1, "concurrent first creation makes one seasonal plan");
  assert.notEqual(first.id, concurrent[0]!.id, "different owners retain separate plans");
  assert.equal(await prisma.auditLog.count({ where: { entity: "seasonalPlanSheet", entityId: first.id, action: "CREATE" } }), 1);
  assert.equal(await prisma.auditLog.count({ where: { entity: "seasonalPlanSheet", entityId: concurrent[0]!.id, action: "CREATE" } }), 1);

  // Preserve existing AND (object and array), OR, NOT, and owner constraints on shared reads.
  for (const AND of [{ ownerId: a!.userId }, [{ ownerId: a!.userId }, { seasonId: season.id }]]) {
    const rows = await prisma.seasonalPlanSheet.findMany({ where: inOpenPlanningPeriod("seasonalPlanSheet", {
      seasonId: season.id, AND, OR: [{ id: first.id }, { id: concurrent[0]!.id }], NOT: { ownerId: b!.userId },
    }), select: { id: true } });
    assert.deepEqual(rows.map((r) => r.id), [first.id], "scope and logical filters survive the open-period filter");
  }

  const market = await prisma.market.create({ data: { name: `Market ${suffix}`, nameKey: `market-${suffix}` } });
  await prisma.seasonalPlan.create({ data: {
    sheetId: first.id, seasonId: season.id, ownerId: a!.userId, marketId: market.id, approvalStatus: "APPROVED",
  } });
  const body = { seasonId: season.id, seasonMonthId: month.id };
  const monthlyPlans = await Promise.all(Array.from({ length: 3 }, () => monthly.createMonthlySheet(a!, body)));
  const monthlyId = monthlyPlans[0]!.id;
  assert.equal(new Set(monthlyPlans.map((s) => s.id)).size, 1, "concurrent first creation makes one monthly plan");
  assert.equal((await monthly.createMonthlySheet(a!, body)).id, monthlyId, "existing monthly plan is resumed");
  assert.equal(await prisma.auditLog.count({ where: { entity: "partyMonthlySheet", entityId: monthlyId, action: "CREATE" } }), 1);
  await assert.rejects(monthly.getMonthlySheet(b!, monthlyId), (e: TestApiError) => e.status === 404, "another owner cannot open the plan");

  const seasonalKey = { ownerId_seasonId: { ownerId: a!.userId, seasonId: season.id } };
  const monthlyKey = { ownerId_seasonMonthId: { ownerId: a!.userId, seasonMonthId: month.id } };
  await prisma.seasonMonth.update({ where: { id: month.id }, data: { status: "CLOSED" } });
  assert.equal(await prisma.partyMonthlySheet.findUnique({ where: inOpenPlanningPeriod("partyMonthlySheet", monthlyKey) }), null, "closed month is hidden even by compound unique key");
  await assert.rejects(monthly.createMonthlySheet(a!, body), (e: TestApiError) => e.status === 422, "closed month cannot be planned");
  await prisma.seasonMonth.update({ where: { id: month.id }, data: { status: "OPEN" } });
  assert.equal((await monthly.createMonthlySheet(a!, body)).id, monthlyId, "reopening resumes the same monthly plan");

  await prisma.season.update({ where: { id: season.id }, data: { status: "CLOSED" } });
  assert.equal(await prisma.seasonalPlanSheet.findUnique({ where: inOpenPlanningPeriod("seasonalPlanSheet", seasonalKey) }), null, "closed season is hidden by compound unique key");
  assert.equal(await prisma.partyMonthlySheet.findUnique({ where: inOpenPlanningPeriod("partyMonthlySheet", monthlyKey) }), null, "an open month in a closed season stays hidden");
  await assert.rejects(seasonal.createSeasonalSheet(a!, { seasonId: season.id }), (e: TestApiError) => e.status === 422, "closed season cannot be planned");
  await assert.rejects(monthly.createMonthlySheet(a!, body), (e: TestApiError) => e.status === 422);
  await prisma.season.update({ where: { id: season.id }, data: { status: "OPEN" } });
  assert.equal((await seasonal.createSeasonalSheet(a!, { seasonId: season.id })).id, first.id);
  assert.equal((await monthly.createMonthlySheet(a!, body)).id, monthlyId);
  assert.equal(await prisma.seasonalPlanSheet.count({ where: { seasonId: season.id } }), 2, "closing and reopening preserve plans");
  assert.equal(await prisma.partyMonthlySheet.count({ where: { seasonId: season.id } }), 1);
  console.log("create-open-period.integration.ts — creation, resume, concurrency, scope and closed-period checks passed");
}
main().then(() => prisma.$disconnect(), async (e) => { console.error(e); await prisma.$disconnect(); process.exitCode = 1; });
