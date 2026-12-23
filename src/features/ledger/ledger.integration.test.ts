/**
 * Dealers & Ledgers against a real database: publication, locking, leases and the statement service.
 * Runs only against a new /tmp/tally-test-pg.* Unix-socket database with every migration applied.
 *   node --import tsx src/features/ledger/ledger.integration.test.ts
 */
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import Module from "node:module";
import { Role } from "@prisma/client";
import type { LedgerCapture } from "./capture";

const url = process.env.TALLY_DISPOSABLE_TEST_URL;
if (!url || new URL(url).hostname !== "localhost" || !new URL(url).searchParams.get("host")?.startsWith("/tmp/tally-test-pg."))
  throw new Error("Disposable local test database required; application databases forbidden");
Object.assign(process.env, {
  DATABASE_URL: url, DIRECT_URL: url, TALLY_SYNC_ENABLED: "true", TALLY_LEDGER_SYNC_ENABLED: "true", TALLY_EXPECTED_DB_HOST: "localhost",
});
// These modules only make sense inside Next.js; nothing below signs in through them.
const loader = Module as unknown as { _load: (name: string, ...rest: unknown[]) => unknown };
const original = loader._load;
loader._load = (name, ...rest) => (name === "server-only" ? {} : name === "@/auth" ? { auth: async () => null } : original(name, ...rest));

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const status = async (work: Promise<unknown>) => work.then(() => 200, (e: { status?: number }) => e.status ?? e);

async function main() {
  const { prisma } = await import("@/lib/prisma");
  const { ledgerAgent } = await import("./agent.server");
  const { loadLedger, requestLedgerSync, listLedgerDealers } = await import("./service.server");
  const { ledgerPage, ledgerPdf } = await import("./view.server");
  const tally = await import("@/features/tally/service.server");

  const prefix = "11111111-2222-3333-4444-555555555555";
  const guid = (n: number) => `${prefix}-${n.toString(16).padStart(8, "0")}`;
  const company = "Test Co (2026-27)";
  const token = "k".repeat(43);
  const owner = await prisma.user.create({ data: { username: `owner-${randomUUID()}`, name: "Owner", passwordHash: "x", role: Role.SUPER_ADMIN } });
  const connection = await prisma.tallyConnection.create({
    data: { authorizedById: owner.id, companyName: company, anchorName: "Anchor", anchorGuid: guid(1), credentialHash: sha(token), enabled: true },
  });
  const admin = { userId: owner.id, role: Role.SUPER_ADMIN, username: "owner", groupId: null };
  const request = (secret = token) =>
    new Request("http://localhost/api/tally/ledger-agent", { method: "POST", headers: { authorization: `Bearer ${secret}`, "x-agent-id": connection.id } });
  type Reply = { ok?: boolean; duplicate?: boolean; rejected?: boolean; job?: Job | null };
  type Job = { id: string; leaseToken: string; monthKey: string; fromDate: string; throughDate: string };
  const agent = (body: object, secret?: string) => ledgerAgent(request(secret), body) as Promise<Reply>;

  type Book = Record<string, { n: number; opening?: number; moves?: number[]; closing?: number }>;
  /** What the office sends for a month: Tally's own sign, so a dealer who owes is negative. */
  const capture = (job: Job, book: Book, observedAt = new Date()): LedgerCapture => {
    let id = 0;
    const money = (v: number) => (v === 0 ? "0.00" : (-v).toFixed(2));
    return {
      version: "ledger.capture.v1", companyName: company, month: job.monthKey, fromDate: job.fromDate, throughDate: job.throughDate,
      observedAt: observedAt.toISOString(), company: { name: company, address: [], phone: "", email: "" },
      ledgers: [["Anchor", { n: 1 }] as [string, Book[string]], ...Object.entries(book)].map(([name, b]) => ({
        name, guid: guid(b.n), opening: money(b.opening ?? 0), closing: money(b.closing ?? (b.opening ?? 0) + (b.moves ?? []).reduce((a, c) => a + c, 0)), address: [], phone: "",
      })),
      vouchers: Object.entries(book).flatMap(([name, b]) => (b.moves ?? []).map((move) => {
        id += 1;
        const n = 0x1000 * b.n + Number(job.monthKey.slice(5)) * 0x100000 + id;
        return {
          guid: guid(n), masterId: String(n), date: `${job.monthKey}-10`, voucherType: "Sales", voucherNumber: `V${n}`, partyName: name, narration: "", cancelled: false, optional: false, complete: true,
          entries: [{ ledger: name, amount: money(move), bills: [], bank: [] }, { ledger: "Sales", amount: money(-move), bills: [], bank: [] }], items: [],
        };
      })),
    };
  };
  const queue = (monthKey: string) => {
    const end = new Date(Date.UTC(+monthKey.slice(0, 4), +monthKey.slice(5), 0)).toISOString().slice(0, 10);
    return prisma.tallyLedgerJob.create({ data: { connectionId: connection.id, monthKey, fromDate: `${monthKey}-01`, throughDate: end } });
  };
  const claim = async (monthKey: string) => {
    await queue(monthKey);
    const { job } = await agent({ action: "claim", requestId: randomUUID() });
    assert.equal(job?.monthKey, monthKey);
    return job!;
  };
  const upload = async (job: Job, data: LedgerCapture) => {
    const text = JSON.stringify(data);
    const ids = { jobId: job.id, leaseToken: job.leaseToken };
    const size = 262144;
    const chunks = Array.from({ length: Math.ceil(text.length / size) }, (_, i) => text.slice(i * size, (i + 1) * size));
    await agent({ action: "begin", ...ids, manifest: { chunks: chunks.length, bytes: text.length, sha256: sha(text) } });
    for (const [sequence, part] of chunks.entries()) await agent({ action: "chunk", ...ids, sequence, hash: sha(part), data: part });
    return { action: "complete", ...ids, uploadHash: sha(text) };
  };
  const publish = async (monthKey: string, book: Book) => {
    const job = await claim(monthKey);
    const reply = await agent(await upload(job, capture(job, book)));
    assert.deepEqual(reply, { ok: true });
    return job;
  };
  const published = (monthKey: string) => prisma.tallyLedgerMonth.findUnique({
    where: { connectionId_monthKey: { connectionId: connection.id, monthKey } },
    include: { _count: { select: { balances: true, vouchers: true } } },
  });
  const failJobs = () => prisma.tallyLedgerJob.updateMany({ where: { status: { in: ["RUNNING", "QUEUED"] } }, data: { status: "FAILED" } });
  /** Holds a lock from another session until the returned function is called. */
  const hold = async (sql: string) => {
    let release!: () => void;
    let started!: () => void;
    const ready = new Promise<void>((r) => (started = r));
    const done = prisma.$transaction(async (db) => {
      await db.$executeRawUnsafe(sql);
      started();
      await new Promise<void>((r) => (release = r));
    }, { timeout: 60_000 });
    await ready;
    return async () => { release(); await done; };
  };
  const dealer = async (name: string, ...aliases: string[]) => {
    const row = await prisma.dealer.create({ data: { name } });
    for (const tallyName of aliases)
      await prisma.dealerAlias.create({ data: { systemDealerId: row.id, tallyName, tallyKey: `${tallyName.toLowerCase()}|${randomUUID()}` } });
    return row;
  };
  const april = { from: "2026-04-01", to: "2026-04-30" };
  const pass = (name: string) => console.log("ok -", name);
  // The open month is always offered first; a recent failure keeps it out of the way until section 7.
  const thisMonth = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date()).slice(0, 7);
  const parked = await prisma.tallyLedgerJob.create({ data: { connectionId: connection.id, monthKey: thisMonth, fromDate: `${thisMonth}-01`, throughDate: `${thisMonth}-01`, status: "FAILED", completedAt: new Date() } });

  // ---- 1. The ledger channel and the other channels do not wait for each other ----
  {
    const job = await claim("2026-04");
    const complete = await upload(job, capture(job, { Solo: { n: 0x20, opening: 100, moves: [50] } }));
    // Another channel is mid-transaction: it holds the connector lock and has written the shared row.
    const free = await hold(`WITH l AS (SELECT pg_advisory_xact_lock(hashtext('${connection.id}'))) UPDATE "TallyConnection" SET "lastSeenAt"=now() WHERE id='${connection.id}' AND (SELECT count(*) FROM l)>0`);
    assert.deepEqual(await Promise.race([agent(complete), wait(5000).then(() => "blocked")]), { ok: true });
    await free();
    // The ledger is held at its final swap: the other channels' checks still answer at once.
    const next = await claim("2026-04");
    const swap = await upload(next, capture(next, { Solo: { n: 0x20, opening: 100, moves: [50, 25] } }));
    const release = await hold(`SELECT pg_advisory_xact_lock(hashtext('tally-ledger:${connection.id}'))`);
    const pending = agent(swap);
    await wait(300);
    const began = Date.now();
    const { agentId, presented } = await tally.authenticateConnector(request());
    await prisma.$transaction(async (db) => {
      await tally.lockConnector(db, agentId, presented);
      await db.tallyConnection.update({ where: { id: connection.id }, data: { lastSeenAt: new Date() } });
    });
    assert.ok(Date.now() - began < 1500, "another channel's request is not held up by a ledger publication");
    await release();
    assert.deepEqual(await pending, { ok: true });
    assert.equal((await published("2026-04"))!._count.vouchers, 2);
    pass("ledger and other channels proceed independently");
  }

  // ---- 2. Two completions of one upload, and a replay ----
  {
    const job = await claim("2026-04");
    const complete = await upload(job, capture(job, { Solo: { n: 0x20, opening: 100, moves: [1, 2, 3] } }));
    const both = await Promise.all([agent(complete), agent(complete)].map((p) => p.then((r) => r, (e) => e)));
    assert.equal(both.filter((r) => r.ok && !r.duplicate).length, 1, "published once");
    assert.ok(both.every((r) => r.ok || r.status === 503 || r.status === 409));
    assert.deepEqual(await agent(complete), { ok: true, duplicate: true });
    assert.equal((await published("2026-04"))!._count.vouchers, 3);
    assert.equal(await prisma.tallyLedgerMonth.count({ where: { connectionId: connection.id } }), 1, "no half-published copy is left");
    pass("concurrent and replayed completion publishes once");
  }

  // ---- 3. Leases, credentials and older attempts ----
  {
    const before = (await published("2026-04"))!.id;
    const slow = await claim("2026-04");
    assert.deepEqual(await agent({ action: "claim", requestId: randomUUID() }), { job: null }, "a second worker gets no job while one is running");
    const stale = await upload(slow, capture(slow, { Solo: { n: 0x20, opening: 100, moves: [999] } }));
    assert.deepEqual(await agent({ action: "heartbeat", jobId: slow.id, leaseToken: slow.leaseToken }), { ok: true });
    await prisma.tallyLedgerJob.update({ where: { id: slow.id }, data: { leaseExpiresAt: new Date(Date.now() - 1000) } });
    assert.equal(await status(agent(stale)), 409, "an expired lease cannot publish");
    assert.equal((await published("2026-04"))!.id, before);
    const newer = await publish("2026-04", { Solo: { n: 0x20, opening: 100, moves: [7] } });
    assert.equal(await status(agent(stale)), 409, "nor once a newer attempt has published");
    assert.equal((await published("2026-04"))!.id, newer.id);

    // A valid lease whose data was read before what is already published.
    const late = await claim("2026-04");
    const early = new Date(Date.now() - 60 * 60_000);
    await prisma.tallyLedgerJob.update({ where: { id: late.id }, data: { startedAt: new Date(+early - 60_000) } });
    assert.deepEqual(await agent(await upload(late, capture(late, { Solo: { n: 0x20, moves: [1] } }, early))), { ok: true, rejected: true });
    assert.equal((await prisma.tallyLedgerJob.findUnique({ where: { id: late.id } }))!.error, "LEDGER_SUPERSEDED");
    assert.equal((await published("2026-04"))!.id, newer.id);

    assert.equal(await status(agent({ action: "claim", requestId: randomUUID() }, "z".repeat(43))), 401);
    // Revoked after the month was written but before it goes live.
    const revoked = await claim("2026-04");
    const last = await upload(revoked, capture(revoked, { Solo: { n: 0x20, moves: [5] } }));
    const gate = await hold(`LOCK TABLE "TallyLedgerLine" IN SHARE MODE`); // the first lines wait here
    const pending = status(agent(last));
    await wait(500);
    await prisma.tallyConnection.update({ where: { id: connection.id }, data: { enabled: false } });
    await gate();
    assert.equal(await pending, 401);
    assert.equal((await published("2026-04"))!.id, newer.id, "the previous month stays published");
    assert.equal(await status(agent({ action: "claim", requestId: randomUUID() })), 401);
    await prisma.tallyConnection.update({ where: { id: connection.id }, data: { enabled: true } });
    await failJobs();
    pass("expired leases, revoked credentials and stale reads are refused");
  }

  // ---- 4. A failure during replacement keeps the previous month, and the same upload then succeeds ----
  {
    const before = (await published("2026-04"))!;
    const job = await claim("2026-04");
    const complete = await upload(job, capture(job, { Solo: { n: 0x20, opening: 100, moves: [11, 12] } }));
    await prisma.$executeRawUnsafe(`CREATE FUNCTION ledger_test_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'test failure'; END $$`);
    await prisma.$executeRawUnsafe(`CREATE TRIGGER ledger_test_fail BEFORE UPDATE ON "TallyLedgerMonth" FOR EACH ROW EXECUTE FUNCTION ledger_test_fail()`);
    assert.notEqual(await status(agent(complete)), 200);
    const after = (await published("2026-04"))!;
    assert.deepEqual([after.id, after._count], [before.id, before._count]);
    assert.equal(await prisma.tallyLedgerMonth.count({ where: { connectionId: connection.id } }), 1);
    await prisma.$executeRawUnsafe(`DROP TRIGGER ledger_test_fail ON "TallyLedgerMonth"`);
    await prisma.$executeRawUnsafe(`DROP FUNCTION ledger_test_fail()`);
    assert.deepEqual(await agent(complete), { ok: true });
    assert.equal((await published("2026-04"))!._count.vouchers, 2);
    pass("a failed replacement leaves the previous month usable");
  }

  // ---- 5. Readers never see half of a replacement ----
  {
    const solo = await dealer("Solo");
    let stop = false;
    let reads = 0;
    const closings = new Set<string>();
    const reader = async () => {
      while (!stop) {
        const { statement } = await loadLedger(admin, solo.id, april);
        assert.deepEqual(statement.issues, [], "a statement read during publication must add up");
        closings.add(String(statement.closing));
        reads += 1;
      }
    };
    const readers = [reader(), reader()];
    for (let i = 1; i <= 8; i++)
      await publish("2026-04", { Solo: { n: 0x20, opening: 100, moves: Array.from({ length: 40 + i }, () => i) }, ...Object.fromEntries(Array.from({ length: 1500 }, (_, k) => [`Filler ${k}`, { n: 0x5000 + k }])) });
    stop = true;
    await Promise.all(readers);
    assert.ok(reads > 8 && closings.size > 1, `readers overlapped publications (${reads} reads, ${closings.size} versions)`);
    pass(`concurrent readers stay consistent (${reads} reads across ${closings.size} versions)`);
  }

  // ---- 6. Statements through the service, the page and the PDF ----
  {
    const pdf = async (id: string, range = april) => (await ledgerPdf(admin, id, { ...range, expanded: [] })).fileName;
    const A = { n: 0xa1, opening: 100, moves: [50] };
    const B = { n: 0xb1, opening: -30, moves: [20] };
    const dealerAB = await dealer("Pair Agro", "Pair Agro A", "Pair Agro B");

    // The audited failure: B is linked, but no capture has it.
    await publish("2026-04", { "Pair Agro A": A });
    const partial = await ledgerPage(admin, dealerAB.id, { ...april, page: 1 });
    assert.equal(partial.reconciled, false);
    assert.match(partial.issues.join(" "), /No Tally ledger named "Pair Agro B"/);
    assert.deepEqual([partial.opening, partial.closing, partial.rows[0].balance, partial.totalDebit], [null, null, null, "50.00"]);
    assert.match(await pdf(dealerAB.id), /_INCOMPLETE\.pdf$/);
    const row = partial.rows[0].key;
    const opened = (await loadLedger(admin, dealerAB.id, april, [row])).details.get(row)!;
    assert.equal(opened.statementReconciled, false);

    // B is a verified ledger of this company, seen in another month, but missing from this one.
    await publish("2026-05", { "Pair Agro A": { ...A, opening: 100, moves: [], closing: 150 }, "Pair Agro B": { n: 0xb1, opening: -30, moves: [], closing: -10 } });
    const known = await ledgerPage(admin, dealerAB.id, { ...april, page: 1 });
    assert.equal(known.reconciled, false);
    assert.match(known.issues.join(" "), /Pair Agro B was not in the April 2026 data/);
    assert.deepEqual(known.dealer.ledgerNames, ["Pair Agro A", "Pair Agro B"]);

    // Both captured: one combined, reconciled statement.
    await publish("2026-04", { "Pair Agro A": A, "Pair Agro B": B });
    const whole = await ledgerPage(admin, dealerAB.id, { from: "2026-04-01", to: "2026-05-31", page: 1 });
    assert.deepEqual([whole.issues, whole.reconciled, whole.opening, whole.closing, whole.dealer.combined], [[], true, "70.00", "140.00", true]);
    assert.doesNotMatch(await pdf(dealerAB.id), /INCOMPLETE/);
    const complete = await loadLedger(admin, dealerAB.id, april, [row]);
    assert.equal(complete.details.get(row)!.statementReconciled, true);

    // Two linked names for one GUID, and a ledger renamed in Tally since it was linked.
    const renamed = await dealer("Rename Agro", "Rename Agro Old", "Rename Agro New");
    const onlyOld = await dealer("Moved Agro", "Moved Agro Old");
    await publish("2026-04", { "Rename Agro Old": { n: 0xc1, moves: [10] }, "Moved Agro Old": { n: 0xc2, moves: [5] } });
    await publish("2026-04", { "Rename Agro New": { n: 0xc1, moves: [10] }, "Moved Agro 2": { n: 0xc2, moves: [5] } });
    const alias = await ledgerPage(admin, renamed.id, { ...april, page: 1 });
    assert.deepEqual([alias.issues, alias.closing, alias.dealer.combined, alias.dealer.ledgerNames], [[], "10.00", false, ["Rename Agro New"]]);
    const moved = await ledgerPage(admin, onlyOld.id, { ...april, page: 1 });
    assert.deepEqual([moved.issues, moved.closing, moved.dealer.ledgerNames], [[], "5.00", ["Moved Agro 2"]]);

    // The old name now belongs to a second, different ledger.
    await publish("2026-04", { "Moved Agro 2": { n: 0xc2, moves: [5] }, "Moved Agro Old": { n: 0xc3, moves: [9] } });
    const unclear = await ledgerPage(admin, onlyOld.id, { ...april, page: 1 });
    assert.equal(unclear.reconciled, false);
    assert.match(unclear.issues.join(" "), /More than one Tally ledger/);
    assert.equal(unclear.rowCount, 0);

    // Another company's ledger of the same name is not used.
    const elsewhere = await prisma.tallyConnection.create({ data: { authorizedById: owner.id, companyName: "Other Co", anchorName: "X", anchorGuid: "99999999-2222-3333-4444-555555555555-00000001", credentialHash: sha("other"), enabled: false } }).catch(() => null);
    if (elsewhere) {
      await prisma.tallyLedgerName.create({ data: { connectionId: elsewhere.id, guid: "99999999-2222-3333-4444-555555555555-000000b1", name: "Foreign Agro", nameKey: "foreignagro" } });
      const foreign = await dealer("Foreign Agro", "Foreign Agro");
      assert.match((await ledgerPage(admin, foreign.id, { ...april, page: 1 })).issues.join(" "), /No Tally ledger named "Foreign Agro"/);
    } else console.log("note - only one Tally connection can exist, so the second-company case does not arise");

    // Access rules are unchanged.
    const officer = await prisma.user.create({ data: { username: `so-${randomUUID()}`, name: "SO", passwordHash: "x", role: Role.SALES_OFFICER } });
    assert.equal(await status(ledgerPage({ userId: officer.id, role: Role.SALES_OFFICER, username: "so", groupId: null }, dealerAB.id, { ...april, page: 1 })), 403);
    pass("statements: missing, combined, renamed, ambiguous, page and PDF agree");
  }
  // ---- 7. The open month keeps pace with Sales and Daybook; who may press Refresh ----
  {
    await failJobs();
    await prisma.tallyLedgerJob.deleteMany({ where: { id: parked.id } });
    const ask = async () => (await agent({ action: "claim", requestId: randomUUID() })).job?.monthKey ?? null;
    const end = async () => { await failJobs(); await prisma.tallyLedgerJob.deleteMany({ where: { connectionId: connection.id, monthKey: thisMonth, status: "FAILED" } }); };
    await queue("2026-04");
    assert.equal(await ask(), thisMonth, "a due open month goes before older queued months");
    await end();

    const minutes = (n: number) => new Date(Date.now() - n * 60_000);
    const row = await prisma.tallyLedgerMonth.create({ data: { connectionId: connection.id, monthKey: thisMonth, fromDate: `${thisMonth}-01`, throughDate: `${thisMonth}-01`, observedAt: minutes(10), publishedAt: minutes(8), company: {} } });
    await queue("2026-04");
    assert.equal(await ask(), "2026-04", "not due yet, so the queue moves on");
    await end();
    const daybook = await prisma.tallyDaybookJob.create({ data: { connectionId: connection.id, monthKey: thisMonth, fromDate: `${thisMonth}-01`, throughDate: `${thisMonth}-01`, status: "SUCCEEDED", completedAt: minutes(1) } });
    assert.equal(await ask(), thisMonth, "a newer Daybook read brings the ledger along");
    await end();
    await prisma.tallyDaybookJob.delete({ where: { id: daybook.id } });
    await prisma.tallySalesSnapshot.create({ data: { connectionId: connection.id, monthKey: thisMonth, fromDate: `${thisMonth}-01`, throughDate: `${thisMonth}-01`, observedAt: minutes(2), sourceHash: "x", jobId: randomUUID(), summary: {} } });
    assert.equal(await ask(), thisMonth, "and so does a newer Sales read");
    await end();

    const person = (role: Role) => prisma.user.create({ data: { username: `u-${randomUUID()}`, name: "U", passwordHash: "x", role } });
    const [so, stranger] = await Promise.all([person(Role.SALES_OFFICER), person(Role.SALES_OFFICER)]);
    const mine = await dealer("Refresh Agro");
    await prisma.dealerAssignment.create({ data: { dealerId: mine.id, officerId: so.id, effectiveFrom: minutes(60) } });
    const as = (user: { id: string }) => ({ userId: user.id, role: Role.SALES_OFFICER, username: "so", groupId: null });
    const year = { from: "2026-04-01", to: `${thisMonth}-01` };
    const waiting = () => prisma.tallyLedgerJob.findMany({ where: { connectionId: connection.id, status: "QUEUED" }, select: { monthKey: true } });
    assert.deepEqual((await listLedgerDealers(as(so))).dealers.map((d) => d.id), [mine.id]);
    assert.equal(await status(requestLedgerSync(as(stranger), mine.id, year)), 403, "not for someone else's dealer");
    const presses = await Promise.all([1, 2, 3].map(() => requestLedgerSync(as(so), mine.id, year)));
    assert.equal(presses.reduce((n, p) => n + p.queued, 0), 1, "pressing together queues one read");
    assert.deepEqual(await waiting(), [{ monthKey: thisMonth }], "an officer asks for the latest month only");
    await end();
    await prisma.tallyLedgerMonth.update({ where: { id: row.id }, data: { observedAt: minutes(2) } });
    assert.deepEqual(await requestLedgerSync(as(so), mine.id, year), { queued: 0, waiting: 0 }, "just read, so nothing to ask for");
    assert.ok((await requestLedgerSync(admin, mine.id, year)).queued >= 1, "an administrator can re-read every month");
    await end();
    const page = await ledgerPage(as(so), mine.id, { ...year, page: 1 });
    assert.deepEqual([page.syncEnabled, page.canSync], [true, true]);
    process.env.TALLY_LEDGER_SYNC_ENABLED = "false";
    const off = await ledgerPage(as(so), mine.id, { ...year, page: 1 });
    assert.deepEqual([off.syncEnabled, off.canSync], [false, false]);
    assert.equal(await status(requestLedgerSync(as(so), mine.id, year)), 409);
    process.env.TALLY_LEDGER_SYNC_ENABLED = "true";
    pass("open month keeps pace with Sales and Daybook; Refresh is scoped and throttled");
  }
  await prisma.$disconnect();
  console.log("ledger integration tests passed");
}
main().catch((error) => { console.error(error); process.exit(1); });
