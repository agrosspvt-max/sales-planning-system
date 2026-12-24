/**
 * What the Tally sync leaves behind, against a REAL disposable PostgreSQL database: unchanged outstanding reads add
 * no copy, and trimming old sync details leaves every figure of a past month as it was.
 *
 *   createdb sync_copies_test && DATABASE_URL=postgresql://<user>@localhost:5432/sync_copies_test DIRECT_URL=$DATABASE_URL npx prisma migrate deploy
 *   SYNC_COPIES_TEST_URL=postgresql://<user>@localhost:5432/sync_copies_test node --import tsx src/features/tally/sync-copies.integration.ts
 *
 * Only a LOCAL database named `sync_copies_test` is permitted — the script TRUNCATEs the tables it uses.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Prisma, PrismaClient, PlanStatus, Role } from "@prisma/client";
import { testLoader, TestApiError } from "@/features/dealer-tags/test-loader";
import type { AuthContext } from "@/lib/http";
import { digest, indiaDay, tight } from "./billwise";

const raw = process.env.SYNC_COPIES_TEST_URL;
if (!raw || !["localhost", "127.0.0.1"].includes(new URL(raw).hostname) || new URL(raw).pathname !== "/sync_copies_test")
  throw new Error("Only a local database named sync_copies_test is permitted (set SYNC_COPIES_TEST_URL).");
Object.assign(process.env, { DATABASE_URL: raw, TALLY_EXPECTED_DB_HOST: new URL(raw).hostname, TALLY_SYNC_ENABLED: "true", TALLY_DAYBOOK_SYNC_ENABLED: "true", TALLY_SALES_SYNC_ENABLED: "true" });
const db = new PrismaClient({ datasources: { db: { url: raw } } });
const load = testLoader({
  "@/lib/prisma": { prisma: db }, "@/lib/http": { ApiError: TestApiError },
  "@/lib/audit": { writeAudit: async (d: Prisma.AuditLogUncheckedCreateInput, tx: Prisma.TransactionClient = db) => tx.auditLog.create({ data: d }) },
});
const tally = load<typeof import("./service.server")>("src/features/tally/service.server.ts");
const copies = load<typeof import("./sync-copies.server")>("src/features/tally/sync-copies.server.ts");
const daybook = load<typeof import("./daybook.server")>("src/features/tally/daybook.server.ts");
const sales = load<typeof import("./sales.server")>("src/features/tally/sales.server.ts");
const products = load<typeof import("./daybook-product-source.server")>("src/features/tally/daybook-product-source.server.ts");
const bills = load<typeof import("@/features/payments/dealer-bills.server")>("src/features/payments/dealer-bills.server.ts");
const quality = load<typeof import("@/features/recovery/quality-sources.server")>("src/features/recovery/quality-sources.server.ts");
const recovery = load<typeof import("@/features/recovery/service.server")>("src/features/recovery/service.server.ts");
const admin = { userId: "admin", username: "admin", role: Role.SUPER_ADMIN, groupId: null } as AuthContext;
const plain = (value: unknown) => JSON.parse(JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? String(v) : v)));

const today = indiaDay();
const [year, month] = today.split("-").map(Number);
const prefix = "cb293b57-f31b-464e-b2e1-42d4edb59b7d";
const guid = (n: number) => `${prefix}-${String(n).padStart(8, "0")}`;
const HOUR = 3_600_000, DAY = 24 * HOUR;
const ago = (ms: number) => new Date(Date.now() - ms);

async function seed() {
  await db.$executeRawUnsafe('TRUNCATE "TallyConnection", "User", "Dealer", "Season", "AuditLog" CASCADE');
  await db.user.createMany({ data: [
    { id: "admin", name: "Admin", username: "sync-admin", passwordHash: "disabled", role: Role.SUPER_ADMIN },
    { id: "officer", name: "Officer", username: "sync-officer", passwordHash: "disabled", role: Role.SALES_OFFICER },
  ] });
  await db.season.create({ data: { id: "season", name: "Sync copies", year } });
  await db.seasonMonth.create({ data: { id: "month", seasonId: "season", name: "Current", order: 1, calendarMonth: month, calendarYear: year } });
  for (const id of ["a", "b"]) {
    await db.dealer.create({ data: { id, name: `Dealer ${id.toUpperCase()}` } });
    await db.dealerAlias.create({ data: { systemDealerId: id, tallyName: `Party ${id.toUpperCase()}`, tallyKey: tight(`Party ${id.toUpperCase()}`) } });
  }
  await db.recoveryPlan.create({ data: { id: "plan", seasonId: "season", seasonMonthId: "month", officerId: "officer", cutoffDate: new Date(today + "T12:00Z"), status: PlanStatus.APPROVED } });
  for (const dealerId of ["a", "b"]) await db.recoveryPlanDealer.create({ data: { recoveryPlanId: "plan", dealerId, outstanding: "0.00" } });
  return tally.setup(admin);
}

async function outstanding(access: { agentId: string; token: string }) {
  const req = () => new Request("https://example.test/api/tally/agent", { headers: { authorization: "Bearer " + access.token, "x-agent-id": access.agentId } });
  const bill = (party: string, reference: string, pendingAmount: string, dueDate = today) => ({ partyName: party, billDate: "2026-05-02", reference, pendingAmount, dueDate });
  let clock = 0;
  /** One complete read by the connector: claim, upload, complete. */
  const read = async (rows: ReturnType<typeof bill>[]) => {
    await db.tallyConnection.update({ where: { id: access.agentId }, data: { lastAttemptAt: new Date(0), lastPublishedAt: null } });
    const { job } = (await tally.agent(req(), { action: "claim" })) as { job: { id: string; leaseToken: string } };
    const total = (party: string) => (-rows.filter((r) => r.partyName === party).reduce((sum, r) => sum + Number(r.pendingAmount), 0)).toFixed(2).replace(/^-0\.00$/, "0.00");
    const observedAt = new Date(Date.now() + ++clock).toISOString();
    const connection = await db.tallyConnection.findUniqueOrThrow({ where: { id: access.agentId } });
    const body = JSON.stringify({
      version: "billwise.sync.v1", companyName: connection.companyName, asOf: today, observedAt, sourceSha256: "a".repeat(64),
      anchor: { name: connection.anchorName, guid: connection.anchorGuid, closingBalance: "-1.00" },
      ledgers: ["Party A", "Party B"].map((name, i) => ({ name, guid: guid(i + 1), closingBalance: total(name) })), unavailableNames: [], bills: rows,
    });
    const ids = { jobId: job.id, leaseToken: job.leaseToken };
    await tally.agent(req(), { action: "begin", ...ids, manifest: { chunks: 1, bytes: Buffer.byteLength(body), sha256: digest(body) } });
    await tally.agent(req(), { action: "chunk", ...ids, sequence: 0, hash: digest(body), data: body });
    await tally.agent(req(), { action: "complete", ...ids });
    return { jobId: job.id, observedAt };
  };
  const count = async () => [await db.agingSnapshot.count(), await db.agingSnapshotDealer.count(), await db.agingSnapshotBill.count()];
  const latest = () => db.agingSnapshot.findFirstOrThrow({ orderBy: { weekNo: "desc" } });

  const one = [bill("Party A", "INV1", "50000.00"), bill("Party B", "INV2", "700.00")];
  const first = await read(one);
  assert.deepEqual(await count(), [1, 2, 2]);
  const made = await latest();
  const second = await read(one);
  assert.deepEqual(await count(), [1, 2, 2], "the same figures again add nothing");
  const kept = await latest();
  assert.equal(kept.id, made.id);
  assert.equal(kept.tallyJobId, second.jobId);
  assert.equal(kept.sourceObservedAt!.toISOString(), second.observedAt, "the last updated time still moves forward");
  assert.equal(+kept.createdAt, +made.createdAt);
  let detail = await recovery.getRecoveryPlan(admin, "plan");
  assert.equal(new Date(detail.tallyObservedAt!).toISOString(), second.observedAt);
  assert.ok(detail.dealers.every((d) => !d.changed), "nothing is highlighted after a read that changed nothing");
  let history = await tally.outstandingHistory("plan");
  assert.equal(history.latestRefresh!.changedCount, 0);
  assert.equal(history.latestRefresh!.observedAt, second.observedAt);
  assert.deepEqual([history.records.length, history.records[0].observedAt], [2, first.observedAt], "a change keeps the time it was read");
  let timeline = (await recovery.getRecoveryTimeline(admin, "plan")).items;
  assert.deepEqual([timeline.length, new Date(timeline[0].tallyObservedAt!).toISOString()], [1, first.observedAt]);

  // The same amount again, as a second bill, is a change.
  const third = await read([...one, bill("Party A", "INV3", "50000.00")]);
  assert.deepEqual(await count(), [2, 4, 5]);
  detail = await recovery.getRecoveryPlan(admin, "plan");
  const a = detail.dealers.find((d) => d.dealerId === "a")!;
  assert.deepEqual([a.outstanding, a.prevAging!.outstanding, a.changed], [100000, 50000, true]);
  history = await tally.outstandingHistory("plan");
  assert.deepEqual([history.latestRefresh!.changedCount, history.records.length, history.records[0].observedAt], [1, 3, third.observedAt]);
  timeline = (await recovery.getRecoveryTimeline(admin, "plan")).items;
  assert.equal(timeline.length, 2);

  // The same balance, made up of other bills.
  await read([bill("Party A", "INV1", "60000.00"), bill("Party A", "INV3", "40000.00"), one[1]]);
  assert.deepEqual(await count(), [3, 6, 8], "other bills with the same total are a change");
  await read([bill("Party A", "INV1", "60000.00"), bill("Party A", "INV3", "40000.00", "2099-01-01"), one[1]]);
  assert.equal((await count())[0], 4, "a new due date is a change");
  // An uploaded Aging report in between is never taken for a Tally copy.
  const upload = await latest();
  await db.agingSnapshot.update({ where: { id: upload.id }, data: { source: "AGING_UPLOAD" } });
  await read([bill("Party A", "INV1", "60000.00"), bill("Party A", "INV3", "40000.00", "2099-01-01"), one[1]]);
  assert.equal((await count())[0], 5);
  // The next day the same bills are read again: the date shown moves, no copy is added.
  const before = await latest();
  await db.agingSnapshot.update({ where: { id: before.id }, data: { cutoffDate: new Date(+before.cutoffDate - DAY) } });
  await read([bill("Party A", "INV1", "60000.00"), bill("Party A", "INV3", "40000.00", "2099-01-01"), one[1]]);
  assert.equal((await count())[0], 5);
  assert.equal(+(await latest()).cutoffDate, +before.cutoffDate);
  assert.deepEqual((await bills.getDealerBillHistory(admin, "a")).agingAsOf, today);
  detail = await recovery.getRecoveryPlan(admin, "plan");
  assert.deepEqual([detail.lastRefresh!.outstandingIncreased, detail.lastRefresh!.outstandingDelta], [0, 0]);
  assert.ok(+new Date(detail.lastRefresh!.at) > +before.createdAt);
}

/** A saved Daybook read with `size` bills of Party A, each of them also received. */
function capture(day: string, size: number, at: Date) {
  const row = (n: number) => ({ guid: guid(1000 + n), date: day, voucherNumber: `R${n}`, voucherType: "Receipt", category: "receipt", ledgerName: "Party A", creditAmount: "50000.00", creditSelection: "named_party" });
  const list = Array.from({ length: size }, (_, i) => i);
  return {
    coverage: "all_vouchers", receiptCount: size, changedRows: 1, liveRecovery: "50000.00",
    dealerRows: [{ key: "a", dealerName: "Dealer A", creditVouchers: list.map(row) }], excludedVouchers: [], unmatched: [],
    _daybookProducts: { observedAt: at.toISOString(), capture: {
      version: "daybook.products.v1", status: "complete", voucherTypes: [{ typeName: "Sales", family: "Sales" }, { typeName: "Credit Note", family: "Credit Note" }],
      vouchers: list.map((n) => ({
        guid: guid(5000 + n), masterId: String(5000 + n), alterId: String(1 + n), billDate: day, billNumber: `INV${n}`, typeName: "Sales", family: "Sales", partyName: "Party A", cancelled: false, optional: false,
        ledgerEntries: [{ name: "Party A", amount: "-100.00" }], references: [`INV${n}`],
        items: [{ lineNo: 1, stockItemName: `Product ${randomUUID()} ${randomUUID()} ${randomUUID()} ${randomUUID()} ${randomUUID()}`, quantity: "1", amount: "100.00", unit: "kg", actualQty: "1 kg", billedQty: "1 kg", rate: "100/kg" }],
      })),
    } },
  } as unknown as Prisma.InputJsonObject;
}

async function trimming(connectionId: string) {
  await db.tallyDaybookJob.deleteMany();
  const at = (ms: number) => ({ createdAt: ago(ms + 60_000), completedAt: ago(ms) });
  const read = (monthKey: string, day: string, size: number, ms: number, extra: Partial<Prisma.TallyDaybookJobUncheckedCreateInput> = {}) =>
    db.tallyDaybookJob.create({ data: { connectionId, monthKey, fromDate: `${monthKey}-01`, throughDate: day, status: "SUCCEEDED", ...at(ms), summary: capture(day, size, ago(ms)), ...extra } });
  // May was last read months ago; 39 earlier reads of it differ from the last one.
  const lastMay = 120 * DAY;
  const oldMay = [];
  for (let i = 1; i <= 39; i++) oldMay.push((await read("2026-05", "2026-05-31", 15, lastMay + i * 900_000)).id);
  const may = (await read("2026-05", "2026-05-31", 18, lastMay)).id;
  const mayFailed = (await db.tallyDaybookJob.create({ data: { connectionId, monthKey: "2026-05", fromDate: "2026-05-01", throughDate: "2026-05-31", status: "FAILED", error: "DAYBOOK_VOUCHERS_NEED_REVIEW", ...at(lastMay + 50 * DAY), summary: { review: Array.from({ length: 80 }, (_, i) => ({ note: `voucher ${i} needs review ${randomUUID()}` })) } } })).id;
  const current = today.slice(0, 7);
  const superseded = (await read(current, today, 15, 5 * HOUR)).id;
  const recent = (await read(current, today, 16, 3 * HOUR)).id;
  const newest = (await read(current, today, 17, 60_000)).id;
  const big = () => ({ held: [], changedRows: 3, noEligiblePlans: false, changes: Array.from({ length: 90 }, (_, i) => ({ product: `Product ${i} ${randomUUID()}` })) });
  const sale = (monthKey: string, ms: number, status = "SUCCEEDED") => db.tallySalesJob.create({ data: { connectionId, monthKey, fromDate: `${monthKey}-01`, throughDate: `${monthKey}-28`, status, ...at(ms), summary: big() } });
  const oldSale = (await sale("2026-05", 130 * DAY)).id, lastSale = (await sale("2026-05", 120 * DAY)).id, failedAfter = (await sale("2026-05", 119 * DAY, "FAILED")).id;
  const recentSale = (await sale(current, 5 * DAY)).id; await sale(current, HOUR);
  const sync = (ms: number, status = "COMPLETE") => db.tallySyncJob.create({ data: { connectionId, status, asOf: "2026-05-31", scopeHash: "h", leaseHash: "h", leaseExpiresAt: ago(ms), ...at(ms),
    scope: { claimRequestId: "11111111-1111-4111-8111-111111111111", planIds: ["plan"], aliases: Array.from({ length: 60 }, (_, i) => ({ name: `Party ${i} ${randomUUID()}`, dealerId: "a" })) }, summary: { ...big(), asOf: "2026-05-31" } } });
  const oldSync = (await sync(60 * DAY)).id, recentSync = (await sync(10 * DAY)).id;

  const screens = async () => plain({
    bills: await bills.getDealerBillHistory(admin, "a"),
    status: await daybook.daybookStatus(admin, "2026-05"),
    range: await daybook.daybookRangeStatus(admin, "2026-04", current),
    captures: await quality.loadPublishedDaybookCaptures(today, ["a", "b"], ["Party A"]),
    products: (await products.productJobsAcrossMonths(await products.authorizedProductJob(admin, may))).map((job) => [job.id, products.productsInJob(job)]),
    sales: await sales.salesStatus(admin, "2026-05"),
    salesRange: await sales.salesRangeStatus(admin, "2026-04", current),
    outstanding: await recovery.getRecoveryPlan(admin, "plan").then(({ tallySync: _t, ...rest }) => rest),
    changes: await tally.outstandingHistory("plan"),
  });
  const before = await screens();
  assert.equal(before.captures.find((c: { monthKey: string }) => c.monthKey === "2026-05").summary._daybookProducts.capture.vouchers.length, 18);
  const figures = async () => plain(await Promise.all([db.agingSnapshotBill.findMany({ orderBy: { id: "asc" } }), db.agingSnapshotDealer.findMany({ orderBy: { id: "asc" } }), db.recoveryPlanDealer.findMany({ orderBy: { id: "asc" } })]));
  const figuresBefore = await figures();
  const rows = await db.tallyDaybookJob.count();

  const runs = [];
  for (let i = 0; i < 4; i++) runs.push(plain(await copies.trimSyncCopies()));
  assert.deepEqual(runs.map((r) => r.daybook), [20, 20, 0, 0], "20 a run until the 40 replaced copies are done, then nothing");
  assert.deepEqual([runs[0].failedDaybook, runs[0].sales, runs[0].outstanding], [1, 1, 1]);
  assert.deepEqual([runs[1].failedDaybook, runs[1].sales, runs[1].outstanding], [0, 0, 0]);

  assert.deepEqual(await screens(), before, "May 2026 and every other month read exactly as before");
  assert.deepEqual(await figures(), figuresBefore, "no balance or bill is touched");
  assert.equal(await db.tallyDaybookJob.count(), rows, "the records themselves stay");
  const summary = async (id: string) => (await db.tallyDaybookJob.findUniqueOrThrow({ where: { id } })).summary as Record<string, unknown>;
  for (const id of [...oldMay, superseded]) assert.deepEqual(await summary(id), { coverage: "all_vouchers", receiptCount: 15, changedRows: 1, liveRecovery: "50000.00", trimmed: true });
  assert.deepEqual(await summary(mayFailed), { trimmed: true });
  for (const id of [may, recent, newest]) assert.ok((await summary(id))._daybookProducts, "the latest copy of a month, and one replaced a moment ago, stay whole");
  assert.match(products.unavailableProducts(await products.authorizedProductJob(admin, superseded)), /newer Daybook read has replaced/);
  const saleSummary = async (id: string) => (await db.tallySalesJob.findUniqueOrThrow({ where: { id } })).summary as Record<string, unknown>;
  assert.deepEqual(await saleSummary(oldSale), { changedRows: 3, noEligiblePlans: false, trimmed: true });
  for (const id of [lastSale, failedAfter, recentSale]) assert.ok((await saleSummary(id)).changes);
  const trimmedSync = await db.tallySyncJob.findUniqueOrThrow({ where: { id: oldSync } });
  assert.deepEqual(trimmedSync.scope, { claimRequestId: "11111111-1111-4111-8111-111111111111", trimmed: true });
  assert.ok((await db.tallySyncJob.findUniqueOrThrow({ where: { id: recentSync } })).summary && !("trimmed" in ((await db.tallySyncJob.findUniqueOrThrow({ where: { id: recentSync } })).scope as object)));

  // Months whose only read is old keep it even when nothing newer ever comes.
  assert.deepEqual(plain(await copies.trimSyncCopies(new Date(Date.now() + 400 * DAY))).daybook, 1, "only the copy replaced a moment ago becomes trimmable");
  assert.ok((await summary(may))._daybookProducts);
  assert.ok((await summary(newest))._daybookProducts);
}

async function main() {
  const access = await seed();
  await outstanding(access);
  await trimming(access.agentId);
  console.log("sync-copies.integration.ts — unchanged reads add no copy; old details trimmed; May 2026 identical before and after: passed");
}
main().then(() => db.$disconnect(), async (error) => { console.error(error); await db.$disconnect(); process.exit(1); });
