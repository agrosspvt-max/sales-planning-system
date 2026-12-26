/**
 * The Testing Workspace's safeguards against a REAL disposable PostgreSQL database: the build's checks, the protected
 * mark, one operation at a time, taking back a broken-off part, times, resets, and the simulated connector's failures.
 *
 *   createdb testing_workspace_test && DATABASE_URL=postgresql://<user>@localhost:5432/testing_workspace_test DIRECT_URL=$DATABASE_URL npx prisma migrate deploy
 *   TESTING_WORKSPACE_TEST_URL=postgresql://<user>@localhost:5432/testing_workspace_test node --import tsx src/features/testing/testing-workspace.integration.ts
 *
 * Only a LOCAL, migrated and empty database named `testing_workspace_test` is permitted. It is filled with a dummy company.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import Module from "node:module";

const raw = process.env.TESTING_WORKSPACE_TEST_URL;
if (!raw || !["localhost", "127.0.0.1"].includes(new URL(raw).hostname) || new URL(raw).pathname !== "/testing_workspace_test")
  throw new Error("Only a local database named testing_workspace_test is permitted (set TESTING_WORKSPACE_TEST_URL).");
const host = new URL(raw).hostname;
const settings: Record<string, string> = {
  APP_ENV: "testing", TESTING_DB_HOST: host, TESTING_DB_NAME: "testing_workspace_test", PRODUCTION_DB_HOST: "production.invalid", DATABASE_URL: raw, DIRECT_URL: raw,
  TALLY_SYNC_ENABLED: "true", TALLY_DAYBOOK_SYNC_ENABLED: "true", TALLY_SALES_SYNC_ENABLED: "true", TALLY_EXPECTED_DB_HOST: host, SCHEME_PLANNING_ENABLED: "true", PARTY_PLANNING_ENABLED: "true", LAST_PAYMENT_JOB_KICK: "off",
};
Object.assign(process.env, settings);
// Outside Next.js there is no "server-only" module and nobody is signed in.
const loader = Module as unknown as { _load: (request: string, ...rest: unknown[]) => unknown }, load = loader._load;
loader._load = function (request, ...rest) {
  if (request === "server-only") return {};
  if (request === "@/auth" || /\/src\/auth(\.ts)?$/.test(request)) return { auth: async () => null };
  return load.call(this, request, ...rest);
};

const refused = (work: () => Promise<unknown>, like: RegExp, what: string) => assert.rejects(work, (e: Error) => like.test(e.message), what);
const check = (change: Record<string, string>) => {
  const { status, stdout, stderr } = spawnSync("node", ["--import", "tsx", "scripts/testing-build.ts", "--check"], { env: { ...process.env, ...settings, ...change }, encoding: "utf8" });
  return { passed: status === 0, text: stdout + stderr };
};

async function main() {
  const { mainPrisma: db, prisma } = await import("@/lib/prisma");
  const { databaseState, markDatabase } = await import("./safeguards");
  const { operate } = await import("./simulator.server");
  const { Backdate } = await import("./clock.server");
  const { assertNotBuilding } = await import("./building.server");
  const { loadBook } = await import("./company/connector.server");
  const w = await import("./workspace.server");
  const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

  // The build's checks: right settings pass, any wrong one is refused, and the database is untouched either way.
  const secret = raw!.replace("//", "//someone:secret-word@").replace(/@[^@]*@/, "@");
  assert.ok(check({}).passed);
  const wrongs: Record<string, string>[] = [{ APP_ENV: "" }, { PRODUCTION_DB_HOST: "" }, { PRODUCTION_DB_HOST: host }, { TESTING_DB_NAME: "other" }, { DIRECT_URL: raw!.replace("testing_workspace_test", "postgres") }, { VERCEL: "1", TESTING_VERCEL_PROJECT_ID: "prj_t", VERCEL_PROJECT_ID: "prj_live", VERCEL_GIT_COMMIT_REF: "staging" }, { TESTING_DB_HOST: "127.0.0.9", DATABASE_URL: secret.replace(host, "127.0.0.9"), DIRECT_URL: secret.replace(host, "127.0.0.9") }];
  for (const wrong of wrongs) {
    const { passed, text } = check(wrong);
    assert.ok(!passed && /STOPPED before any change/.test(text), JSON.stringify(Object.keys(wrong)));
    assert.ok(!text.includes("secret-word"), "an address with its password is never printed");
  }
  assert.equal((await databaseState(db)).kind, "NEW");
  await db.$transaction((tx) => markDatabase(tx), { timeout: 60_000 });
  assert.equal((await databaseState(db)).kind, "MARKED");

  // The mark can be neither changed nor removed.
  const key = "testing.identity";
  await refused(() => db.systemSetting.update({ where: { key }, data: { value: "x" } }), /cannot be changed or removed/, "update");
  await refused(() => db.systemSetting.update({ where: { key }, data: { key: "other" } }), /cannot be changed or removed/, "rename");
  await refused(() => db.systemSetting.deleteMany({}), /cannot be changed or removed/, "delete");
  await refused(() => db.$executeRawUnsafe('TRUNCATE "SystemSetting"'), /cannot be changed or removed/, "truncate");

  // A build in three tabs at once does every step once; everybody else has to wait.
  const run = async (until = Infinity) => { let g = (await w.workspaceStatus()).generation!; while (g.status === "RUNNING" && g.step < until) { g = (await w.runNextStep(g.step))!; assert.equal(g.error ?? null, null); } return g; };
  await w.startGeneration("DEFAULT", false);
  await refused(() => db.userGroup.create({ data: { name: "By hand" } }), /TESTING_BUILD_RUNNING/, "writes by hand while building");
  await refused(assertNotBuilding, /being built/, "pages while building");
  const tabs = await Promise.all([0, 0, 0].map((step) => w.runNextStep(step)));
  assert.ok(tabs.every((g) => g?.step === 1));
  assert.equal((await w.workspaceStatus()).generation?.step, 1);
  assert.equal((await run()).status, "DONE");
  await pause(1600); await assertNotBuilding();
  assert.equal(await db.user.count({ where: { role: "SALES_OFFICER", isActive: true } }), 9);

  // A part that breaks off is taken back; what somebody typed into the same records in the meantime stays.
  const [one, two] = await db.dealer.findMany({ take: 2, orderBy: { id: "asc" } });
  await assert.rejects(operate("DAILY", (op) => op.unit(async () => {
    await prisma.dealer.update({ where: { id: one!.id }, data: { address: "simulated", town: "simulated" } });
    await prisma.dealer.delete({ where: { id: (await prisma.dealer.create({ data: { name: "Simulated only", town: "x" } })).id } });
    await prisma.userGroup.create({ data: { name: "Simulated group" } });
    await db.dealer.update({ where: { id: one!.id }, data: { town: "by hand" } });
    await db.dealer.update({ where: { id: two!.id }, data: { town: "by hand" } });
    throw new Error("broken off");
  })), /broken off/);
  const [a, b] = await db.dealer.findMany({ take: 2, orderBy: { id: "asc" } });
  assert.deepEqual([a!.address, a!.town, b!.town], [one!.address, "by hand", "by hand"]);
  assert.equal(await db.userGroup.count({ where: { name: "Simulated group" } }), 0);

  // Only the simulator's own records get a past date.
  await operate("DAILY", (op) => op.unit(() => new Backdate().at(new Date("2026-05-04T10:00:00+05:30"), async () => {
    await prisma.userGroup.create({ data: { id: "then", name: "Then" } }); await db.userGroup.create({ data: { id: "now", name: "Now" } });
  })));
  const [then, now] = [await db.userGroup.findUniqueOrThrow({ where: { id: "then" } }), await db.userGroup.findUniqueOrThrow({ where: { id: "now" } })];
  assert.ok(then.createdAt.toISOString().startsWith("2026-05-04T04:30") && then.updatedAt.toISOString().startsWith("2026-05-04T04:30"));
  assert.ok(Date.now() - now.createdAt.getTime() < 60_000);
  await db.userGroup.deleteMany({ where: { id: { in: ["then", "now"] } } });

  // The same request twice adds its entries once; two different ones at once are both kept.
  const id = crypto.randomUUID(), count = async () => (await loadBook()).vouchers.length, before = await count();
  const [first, again] = [await w.simulateTally(8, id), await w.simulateTally(8, id)];
  assert.equal(again.added, 0); assert.equal(await count(), before + first.added - first.deleted);
  const [x, y] = await Promise.all([w.simulateTally(3, crypto.randomUUID()), w.simulateTally(4, crypto.randomUUID())]);
  assert.equal(await count(), before + first.added + x.added + y.added - first.deleted - x.deleted - y.deleted);

  // Every trouble at the office is reported, and the figures from before stay.
  const figures = async () => JSON.stringify(await db.$queryRaw`SELECT (SELECT sum("amount")::text FROM "TallySalesActual") AS sales, (SELECT sum("liveRecovery")::text FROM "TallyDaybookDealerMonth") AS recovery, (SELECT sum("closing")::text FROM "TallyLedgerAccount") AS ledger`);
  const good = await figures();
  for (const condition of ["CLOSED", "SLOW", "WRONG_COMPANY", "REFUSED"] as const) {
    const { served } = await w.setOffice(condition);
    assert.ok(served.length && served.every((s) => !s.ok), condition);
    assert.equal((await db.tallyDaybookJob.findFirstOrThrow({ orderBy: { createdAt: "desc" } })).status, "FAILED", condition);
    assert.equal(await figures(), good, condition);
  }
  const back = await w.setOffice("WORKING");
  assert.ok(back.served.length && back.served.every((s) => s.ok)); assert.equal(await figures(), good);

  // A reset needs its word, and keeps the owner and the mark.
  await refused(() => w.startGeneration("DEFAULT", false), /RESET/, "reset without the word");
  await w.startGeneration("FRESH", true);
  await run(1); // the first step deletes
  assert.equal(await db.dealer.count({ where: { id: one!.id, town: "by hand" } }), 0);
  assert.equal((await databaseState(db)).kind, "MARKED");
  assert.equal(await db.user.count({ where: { id: "testing-owner" } }), 1);
  console.log("Testing Workspace: checks before the build, protected mark, one build at a time, broken-off parts, times, repeated requests, office failures and reset: PASS");
  await db.$disconnect();
}
main().catch((error) => { console.error(error); process.exit(1); });
