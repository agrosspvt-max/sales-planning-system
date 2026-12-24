/**
 * Dealers & Ledgers against a real database: publication, locking, leases and the statement service.
 * Runs only against a new /tmp/tally-test-pg.* Unix-socket database with every migration applied.
 *   node --import tsx src/features/ledger/ledger.integration.test.ts
 */
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import Module from "node:module";
import { Role } from "@prisma/client";

const url = process.env.TALLY_DISPOSABLE_TEST_URL;
if (!url || new URL(url).hostname !== "localhost" || !new URL(url).searchParams.get("host")?.startsWith("/tmp/tally-test-pg."))
  throw new Error("Disposable local test database required; application databases forbidden");
Object.assign(process.env, {
  DATABASE_URL: url, DIRECT_URL: url, TALLY_SYNC_ENABLED: "true", TALLY_DAYBOOK_SYNC_ENABLED: "true", TALLY_LEDGER_SYNC_ENABLED: "false", TALLY_EXPECTED_DB_HOST: "localhost",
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
  const { ledgerAgent, ALL_BALANCES, dealerBalances } = await import("./agent.server");
  const { daybookAgent, daybookStatus, requestDaybookRefresh } = await import("@/features/tally/daybook.server");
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
  type Job = { id: string; leaseToken: string; operation: string; monthKey: string; fromDate: string; throughDate: string; asOf: string; all: boolean; names: string[] };
  type Channel = (body: object, secret?: string) => Promise<Reply>;
  const balancesAgent: Channel = (body, secret) => ledgerAgent(request(secret), body) as Promise<Reply>;
  const daybook: Channel = (body, secret) => daybookAgent(request(secret), body) as Promise<Reply>;
  const ask = async (channel: Channel) => (await channel({ action: "claim", requestId: randomUUID() })).job ?? null;

  /** A dealer's year: amounts are the app's (debit positive); `moves` are dated entries. */
  type Book = Record<string, { n: number; opening?: number; moves?: [string, number][]; closing?: number }>;
  const tallyMoney = (v: number) => (v === 0 ? "0.00" : (-v).toFixed(2)); // Tally's own sign: a debit is negative
  const total = (b: Book[string], through: string) => (b.opening ?? 0) + (b.moves ?? []).reduce((sum, [day, v]) => (day <= through ? sum + v : sum), 0);
  const ledgerCapture = (book: Book, first: string, last: string) => ({
    version: "daybook.ledger.v1", status: "complete",
    vouchers: Object.entries(book).flatMap(([name, b]) => (b.moves ?? []).flatMap(([day, move], i) => {
      if (day < first || day > last) return [];
      const n = 0x1000 * b.n + i + 1;
      return [{
        guid: guid(n), masterId: String(n), date: day, voucherType: "Sales", voucherNumber: `V${n}`, partyName: name, narration: "", cancelled: false, optional: false, complete: true,
        entries: [{ ledger: name, amount: tallyMoney(move), bills: [], bank: [] }, { ledger: "Sales", amount: tallyMoney(-move), bills: [], bank: [] }], items: [],
      }];
    })),
  });
  /** What the office sends for a Daybook month; `extra` replaces or adds top-level parts. */
  const capture = (job: Job, extra: object, observedAt = new Date()) => ({
    version: "daybook.capture.v1", companyName: company, month: job.monthKey, fromDate: job.fromDate, throughDate: job.throughDate,
    observedAt: observedAt.toISOString(), uploaded: false, coverage: "all_vouchers", vouchers: [], ...extra,
  });
  const balances = (job: Job, book: Book, observedAt = new Date()) => {
    const rows = Object.entries({ Anchor: { n: 1 }, ...book } as Book).map(([name, b]) => ({ name, guid: guid(b.n), opening: tallyMoney(b.opening ?? 0), closing: tallyMoney(b.closing ?? total(b, job.asOf)) }));
    const wanted = rows.filter((r) => job.all || job.names.includes(r.name));
    return {
      version: "ledger.balances.v1", companyName: company, fromDate: job.fromDate, asOf: job.asOf, observedAt: observedAt.toISOString(),
      company: job.all ? { name: "Test Company", address: ["1 Road"], phone: "", email: "" } : null, names: job.all ? wanted.map(({ name, guid }) => ({ name, guid })) : [], balances: wanted,
    };
  };
  const upload = async (channel: Channel, job: Job, data: object) => {
    const text = JSON.stringify(data);
    const ids = { jobId: job.id, leaseToken: job.leaseToken };
    const size = 262144;
    const chunks = Array.from({ length: Math.ceil(text.length / size) }, (_, i) => text.slice(i * size, (i + 1) * size));
    await channel({ action: "begin", ...ids, manifest: { chunks: chunks.length, bytes: text.length, sha256: sha(text) } });
    for (const [sequence, part] of chunks.entries()) await channel({ action: "chunk", ...ids, sequence, hash: sha(part), data: part });
    return { action: "complete", ...ids, uploadHash: sha(text) };
  };
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
  const yesterday = new Date(Date.parse(today) - 86_400_000).toISOString().slice(0, 10);
  const thisMonth = today.slice(0, 7);
  const monthLast = (monthKey: string) => new Date(Date.UTC(+monthKey.slice(0, 4), +monthKey.slice(5), 0)).toISOString().slice(0, 10);
  const minutes = (n: number) => new Date(Date.now() - n * 60_000);

  const claimMonth = async (monthKey: string, ledgerOnly = monthKey !== thisMonth) => {
    await prisma.tallyDaybookJob.updateMany({ where: { ledgerOnly: true, completedAt: { gt: minutes(3) } }, data: { completedAt: minutes(3) } }); // rested
    await prisma.tallyDaybookJob.create({ data: { connectionId: connection.id, monthKey, ledgerOnly, fromDate: `${monthKey}-01`, throughDate: monthKey === thisMonth ? today : monthLast(monthKey) } });
    const job = await ask(daybook);
    assert.equal(job?.monthKey, monthKey);
    return job!;
  };
  const publishMonth = async (monthKey: string, book: Book) => {
    const job = await claimMonth(monthKey);
    assert.deepEqual(await daybook(await upload(daybook, job, capture(job, { ledgerCapture: ledgerCapture(book, job.fromDate, job.throughDate) }))), { ok: true });
    return job;
  };
  const claimBalances = async (monthKey = ALL_BALANCES) => {
    await prisma.tallyLedgerJob.create({ data: { connectionId: connection.id, monthKey, fromDate: "2026-04-01", throughDate: "2026-04-01" } });
    const job = await ask(balancesAgent);
    assert.equal(job?.operation, "ledger.balances.v1");
    assert.equal(job.asOf, yesterday, "always as of the day before");
    return job;
  };
  const publishBalances = async (book: Book, monthKey?: string) => {
    const job = await claimBalances(monthKey);
    assert.deepEqual(await balancesAgent(await upload(balancesAgent, job, balances(job, book))), { ok: true });
    return job;
  };
  const monthsOfYear: string[] = [];
  for (let m = "2026-04"; m <= thisMonth; m = new Date(Date.UTC(+m.slice(0, 4), +m.slice(5), 1)).toISOString().slice(0, 7)) monthsOfYear.push(m);
  const publishYear = async (book: Book) => { for (const m of monthsOfYear) await publishMonth(m, book); };
  const published = (monthKey: string) => prisma.tallyLedgerMonth.findUnique({
    where: { connectionId_monthKey: { connectionId: connection.id, monthKey } },
    include: { _count: { select: { vouchers: true } } },
  });
  const accountOf = (n: number) => prisma.tallyLedgerAccount.findUnique({ where: { connectionId_guid: { connectionId: connection.id, guid: guid(n) } } });
  const failJobs = async () => {
    const where = { status: { in: ["RUNNING", "QUEUED"] } };
    await prisma.tallyLedgerJob.updateMany({ where, data: { status: "FAILED", completedAt: new Date() } });
    await prisma.tallyDaybookJob.updateMany({ where, data: { status: "FAILED" } });
  };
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
  const year = { from: "2026-04-01", to: today };
  const page = (id: string, range = april, who: Parameters<typeof ledgerPage>[0] = admin) => ledgerPage(who, id, { ...range, page: 1 });
  const pass = (name: string) => console.log("ok -", name);
  // The Daybook always offers the open month first when it is due; a recent failure keeps it aside until section 8.
  await prisma.tallyDaybookJob.create({ data: { connectionId: connection.id, monthKey: thisMonth, fromDate: `${thisMonth}-01`, throughDate: today, status: "FAILED", completedAt: new Date() } });
  const solo = (...moves: number[]): Book => ({ Solo: { n: 0x20, opening: 100, moves: moves.map((v) => ["2026-04-10", v]) } });

  // ---- 1. The balance channel and the other channels do not wait for each other ----
  {
    const job = await claimBalances();
    const complete = await upload(balancesAgent, job, balances(job, solo(50)));
    // Another channel is mid-transaction: it holds the connector lock and has written the shared row.
    const free = await hold(`WITH l AS (SELECT pg_advisory_xact_lock(hashtext('${connection.id}'))) UPDATE "TallyConnection" SET "lastSeenAt"=now() WHERE id='${connection.id}' AND (SELECT count(*) FROM l)>0`);
    assert.deepEqual(await Promise.race([balancesAgent(complete), wait(5000).then(() => "blocked")]), { ok: true });
    await free();
    const next = await claimBalances();
    const last = await upload(balancesAgent, next, balances(next, solo(50, 25)));
    const release = await hold(`SELECT pg_advisory_xact_lock(hashtext('tally-ledger:${connection.id}'))`);
    const pending = balancesAgent(last);
    await wait(300);
    const began = Date.now();
    const { agentId, presented } = await tally.authenticateConnector(request());
    await prisma.$transaction(async (db) => {
      await tally.lockConnector(db, agentId, presented);
      await db.tallyConnection.update({ where: { id: connection.id }, data: { lastSeenAt: new Date() } });
    });
    assert.ok(Date.now() - began < 1500, "another channel's request is not held up by a balance publication");
    await release();
    assert.deepEqual(await pending, { ok: true });
    assert.equal(Number((await accountOf(0x20))!.closing), 175);
    pass("balances and other channels proceed independently");
  }

  // ---- 2. Balance uploads: replays, leases, credentials ----
  {
    const job = await claimBalances();
    assert.equal(await ask(balancesAgent), null, "a second worker gets no job while one is running");
    const complete = await upload(balancesAgent, job, balances(job, solo(1)));
    const both = await Promise.all([balancesAgent(complete), balancesAgent(complete)].map((p) => p.then((r) => r, (e) => e)));
    assert.equal(both.filter((r) => r.ok && !r.duplicate).length, 1, "published once");
    assert.deepEqual(await balancesAgent(complete), { ok: true, duplicate: true });

    const slow = await claimBalances();
    const stale = await upload(balancesAgent, slow, balances(slow, solo(999)));
    assert.deepEqual(await balancesAgent({ action: "heartbeat", jobId: slow.id, leaseToken: slow.leaseToken }), { ok: true });
    await prisma.tallyLedgerJob.update({ where: { id: slow.id }, data: { leaseExpiresAt: minutes(1) } });
    assert.equal(await status(balancesAgent(stale)), 409, "an expired lease cannot publish");
    const wrong = await claimBalances();
    assert.deepEqual(await balancesAgent(await upload(balancesAgent, wrong, { ...balances(wrong, solo(999)), companyName: "Other" })), { ok: true, rejected: true });
    assert.equal(await status(balancesAgent({ action: "claim", requestId: randomUUID() }, "z".repeat(43))), 401);

    // Revoked after the balances were written but before they go live.
    const revoked = await claimBalances();
    const last = await upload(balancesAgent, revoked, balances(revoked, solo(999)));
    const gate = await hold(`LOCK TABLE "TallyLedgerAccount" IN SHARE MODE`);
    const pending = status(balancesAgent(last));
    await wait(500);
    await prisma.tallyConnection.update({ where: { id: connection.id }, data: { enabled: false } });
    await gate();
    assert.equal(await pending, 401);
    await prisma.tallyConnection.update({ where: { id: connection.id }, data: { enabled: true } });
    assert.equal(Number((await accountOf(0x20))!.closing), 101, "none of the refused figures was stored");
    await failJobs();
    pass("replays, expired leases, wrong company and revoked credentials");
  }

  // ---- 3. A Daybook read brings the ledger along, and the ledger can never harm the Daybook ----
  {
    const job = await claimMonth("2026-04", false);
    const receipt = { guid: guid(0x77), date: "2026-04-09", voucherNumber: "R1", voucherType: "Receipt", category: "receipt", ledgerName: "Solo", creditAmount: "10.00", creditSelection: "named_party" };
    assert.deepEqual(await daybook(await upload(daybook, job, capture(job, { vouchers: [receipt], ledgerCapture: ledgerCapture(solo(50), "2026-04-01", "2026-04-30") }))), { ok: true });
    assert.equal((await prisma.tallyDaybookJob.findUnique({ where: { id: job.id } }))!.status, "SUCCEEDED");
    assert.deepEqual([(await published("2026-04"))!.source, (await published("2026-04"))!._count.vouchers], ["DAYBOOK", 1]);
    const summary = (await prisma.tallyDaybookJob.findUnique({ where: { id: job.id } }))!.summary;

    // The same Daybook without entries (connector 1.7 or older), with unusable ones, and with a failing store: identical result, ledger untouched.
    const before = (await published("2026-04"))!;
    const variants: [string, object][] = [["older connector", {}], ["unavailable", { ledgerCapture: { version: "daybook.ledger.v1", status: "unavailable", error: "LEDGER_DATE_INVALID" } }],
      ["malformed", { ledgerCapture: { version: "daybook.ledger.v1", status: "complete", vouchers: [{ guid: "x" }] } }], ["store fails", { ledgerCapture: ledgerCapture(solo(50, 60), "2026-04-01", "2026-04-30") }]];
    await prisma.$executeRawUnsafe(`CREATE FUNCTION ledger_test_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'test failure'; END $$`);
    await prisma.$executeRawUnsafe(`CREATE TRIGGER ledger_test_fail BEFORE INSERT ON "TallyLedgerEntry" FOR EACH ROW EXECUTE FUNCTION ledger_test_fail()`);
    for (const [name, extra] of variants) {
      const again = await claimMonth("2026-04", false);
      assert.deepEqual(await daybook(await upload(daybook, again, capture(again, { vouchers: [receipt], ...extra }))), { ok: true }, name);
      const row = (await prisma.tallyDaybookJob.findUnique({ where: { id: again.id } }))!;
      assert.deepEqual([row.status, row.summary], ["SUCCEEDED", summary], name);
      assert.deepEqual([(await published("2026-04"))!.id, (await published("2026-04"))!._count], [before.id, before._count], `${name}: the month stays`);
    }
    await prisma.$executeRawUnsafe(`DROP TRIGGER ledger_test_fail ON "TallyLedgerEntry"`);
    await prisma.$executeRawUnsafe(`DROP FUNCTION ledger_test_fail()`);

    // A month Recovery refuses for review still gives the ledger its entries.
    const review = await claimMonth("2026-04", false);
    const doubtful = { guid: guid(0x78), date: "2026-04-09", voucherNumber: "R2", voucherType: "Receipt", category: "receipt", review: "CREDIT_AMBIGUOUS" };
    assert.deepEqual(await daybook(await upload(daybook, review, capture(review, { vouchers: [doubtful], ledgerCapture: ledgerCapture(solo(50, 60), "2026-04-01", "2026-04-30") }))), { ok: true, rejected: true });
    assert.equal((await published("2026-04"))!._count.vouchers, 2);
    pass("the Daybook result is the same whatever happens to the ledger entries");
  }

  // ---- 4. Months read for the ledger alone never reach Recovery or the Daybook review ----
  {
    const succeeded = await prisma.tallyDaybookJob.count({ where: { status: "SUCCEEDED" } });
    const shown = async () => { const r = await daybookStatus(admin, "2026-05"); return JSON.stringify(r); };
    const before = await shown();
    const job = await publishMonth("2026-05", solo(50, 60));
    assert.equal((await prisma.tallyDaybookJob.findUnique({ where: { id: job.id } }))!.status, "LEDGER_READ");
    assert.equal(await prisma.tallyDaybookJob.count({ where: { status: "SUCCEEDED" } }), succeeded);
    assert.equal(await shown(), before, "the Daybook screen does not see it");
    assert.equal(await prisma.tallyDaybookDealerMonth.count(), 0);
    assert.equal(await prisma.tallyDaybookChunk.count(), 0);

    // An unchanged month is not written again; an older read never replaces a newer one.
    const kept = (await published("2026-05"))!;
    await publishMonth("2026-05", solo(50, 60));
    const again = (await published("2026-05"))!;
    assert.deepEqual([again.id, again.observedAt > kept.observedAt], [kept.id, true]);
    const late = await claimMonth("2026-04");
    await prisma.tallyDaybookJob.update({ where: { id: late.id }, data: { startedAt: minutes(61) } });
    const newest = (await published("2026-04"))!;
    await daybook(await upload(daybook, late, capture(late, { ledgerCapture: ledgerCapture(solo(1), "2026-04-01", "2026-04-30") }, minutes(60))));
    assert.deepEqual([(await published("2026-04"))!.id, (await published("2026-04"))!._count], [newest.id, newest._count]);

    // An older connector takes such a job, sends no entries, and is told so.
    const old = await claimMonth("2026-06");
    assert.deepEqual(await daybook(await upload(daybook, old, capture(old, {}))), { ok: true, rejected: true });
    assert.equal((await prisma.tallyDaybookJob.findUnique({ where: { id: old.id } }))!.error, "LEDGER_ENTRIES_MISSING");
    const bad = await claimMonth("2026-06");
    assert.deepEqual(await daybook(await upload(daybook, bad, capture(bad, { ledgerCapture: { version: "daybook.ledger.v1", status: "unavailable", error: "LEDGER_DATE_INVALID" } }))), { ok: true, rejected: true });
    assert.equal((await prisma.tallyDaybookJob.findUnique({ where: { id: bad.id } }))!.error, "LEDGER_DATE_INVALID");
    // One waiting for the ledger does not count as the refresh an administrator asks for in Tally Connection.
    await prisma.tallyDaybookJob.create({ data: { connectionId: connection.id, monthKey: "2026-07", ledgerOnly: true, fromDate: "2026-07-01", throughDate: "2026-07-31" } });
    await requestDaybookRefresh(admin, "2026-07");
    assert.equal(await prisma.tallyDaybookJob.count({ where: { monthKey: "2026-07", status: "QUEUED", ledgerOnly: false } }), 1);
    await failJobs();
    pass("ledger-only months stay out of Recovery and the Daybook screen");
  }

  // ---- 5. Readers never see half of a replacement ----
  {
    const row = await dealer("Solo");
    let stop = false;
    let reads = 0;
    const versions = new Set<string>();
    const reader = async () => {
      while (!stop) {
        const { statement } = await loadLedger(admin, row.id, april);
        const debit = Number(statement.totalDebit);
        assert.equal(debit % (statement.rows.length || 1), 0, "all rows of one version");
        versions.add(`${statement.rows.length}:${debit}`);
        reads += 1;
      }
    };
    const readers = [reader(), reader()];
    for (let i = 1; i <= 8; i++) await publishMonth("2026-04", { ...solo(...Array.from({ length: 40 + i }, () => i)), ...Object.fromEntries(Array.from({ length: 800 }, (_, k) => [`Filler ${k}`, { n: 0x5000 + k, moves: [["2026-04-02", 1]] } as Book[string]])) });
    stop = true;
    await Promise.all(readers);
    assert.ok(reads > 8 && versions.size > 1 && [...versions].every((v) => { const [n, sum] = v.split(":").map(Number); return n === 2 || sum === n * (n - 40) * 100; }), [...versions].join(" "));
    pass(`concurrent readers stay consistent (${reads} reads across ${versions.size} versions)`);
  }

  // ---- 6. Statements through the service, the page and the PDF ----
  {
    const pdf = async (id: string, range = april) => (await ledgerPdf(admin, id, { ...range, expanded: [] })).fileName;
    const A = { n: 0xa1, opening: 100, moves: [["2026-04-10", 50], ["2026-09-05", 7]] as [string, number][] };
    const B = { n: 0xb1, opening: -30, moves: [["2026-04-11", 20]] as [string, number][] };
    const pair = await dealer("Pair Agro", "Pair Agro A", "Pair Agro B");
    await publishYear({ "Pair Agro A": A, "Pair Agro B": B });

    // B is linked, but Tally does not have it: no balance is shown, the known transactions are.
    await publishBalances({ "Pair Agro A": A });
    const partial = await page(pair.id);
    assert.equal(partial.reconciled, false);
    assert.match(partial.issues.join(" "), /No Tally ledger named "Pair Agro B"/);
    assert.deepEqual([partial.opening, partial.closing, partial.rows[0].balance, partial.totalDebit], [null, null, null, "50.00"]);
    assert.match(await pdf(pair.id), /_INCOMPLETE\.pdf$/);

    // Both known: one combined statement, checked with Tally as of yesterday although only April is shown.
    await publishBalances({ "Pair Agro A": A, "Pair Agro B": B });
    const whole = await page(pair.id);
    assert.deepEqual([whole.issues, whole.reconciled, whole.opening, whole.closing, whole.dealer.combined, whole.checkedThrough], [[], true, "70.00", "140.00", true, yesterday]);
    assert.equal((await loadLedger(admin, pair.id, april)).company?.name, "Test Company");
    assert.doesNotMatch(await pdf(pair.id), /INCOMPLETE/);
    const later = await page(pair.id, { from: "2026-08-15", to: today });
    assert.deepEqual([later.issues, later.opening, later.closing, later.rowCount], [[], "140.00", "147.00", 1], "a later start brings Tally's opening forward");
    const row = whole.rows[0].key;
    assert.equal((await loadLedger(admin, pair.id, april, [row])).details.get(row)!.statementReconciled, true);
    assert.equal((await accountOf(0xa1))!.recheck, false);

    // A failed read is mentioned, by month, only where it matters to these dates and figures.
    const failed = (monthKey: string) => prisma.tallyDaybookJob.create({ data: { connectionId: connection.id, monthKey, ledgerOnly: monthKey !== thisMonth, fromDate: `${monthKey}-01`, throughDate: `${monthKey}-28`, status: "FAILED", error: "TALLY_CONNECT_FAILED", createdAt: new Date(Date.now() + 1000), completedAt: new Date() } });
    const old = await failed("2026-05");
    const both = { from: "2026-04-01", to: today };
    const agrees = await page(pair.id, both);
    assert.deepEqual([agrees.reconciled, agrees.syncError], [true, null], "May was saved whole and the balance agrees");
    const now = await failed(thisMonth);
    assert.match((await page(pair.id, both)).syncError!, /^[A-Z][a-z]+ \d{4} could not be read from Tally because it closed/);
    assert.equal((await page(pair.id)).syncError, null, "not for a period without that month");
    await prisma.tallyDaybookJob.delete({ where: { id: now.id } });

    // Tally's closing differs: both figures are named, and the ledger is marked to be read again.
    await publishBalances({ "Pair Agro A": { ...A, closing: 500 }, "Pair Agro B": B });
    const differs = await page(pair.id);
    assert.equal(differs.reconciled, false);
    assert.match(differs.issues.join(" "), /Pair Agro A: opening balance and transactions give 157\.00 Dr .* closing balance is 500\.00 Dr/);
    assert.deepEqual([(await accountOf(0xa1))!.recheck, (await accountOf(0xb1))!.recheck], [true, false]);
    assert.match((await page(pair.id, both)).syncError!, /^May 2026 could not be read/, "a month that may hold the difference is named");
    await prisma.tallyDaybookJob.delete({ where: { id: old.id } });
    // The back-dated entry arrives with the next read of its month, which settles it by itself.
    const corrected = { ...A, moves: [...A.moves, ["2026-05-03", 343]] as [string, number][] };
    await publishMonth("2026-05", { "Pair Agro A": corrected, "Pair Agro B": B });
    assert.deepEqual([(await page(pair.id)).issues, (await accountOf(0xa1))!.recheck], [[], false]);

    // Two linked names for one GUID, and ledgers renamed in Tally since they were linked. Old vouchers carry the new name, or the old one until read again.
    const renamed = await dealer("Rename Agro", "Rename Agro Old", "Rename Agro New");
    const onlyOld = await dealer("Moved Agro", "Moved Agro Old");
    const moved = (name1: string, name2: string): Book => ({ [name1]: { n: 0xc1, moves: [["2026-04-10", 10]] }, [name2]: { n: 0xc2, moves: [["2026-04-10", 5]] } });
    await publishYear(moved("Rename Agro Old", "Moved Agro Old"));
    await publishBalances(moved("Rename Agro Old", "Moved Agro Old"));
    await publishBalances(moved("Rename Agro New", "Moved Agro 2"));
    for (const step of ["before", "after"]) {
      if (step === "after") await publishMonth("2026-04", moved("Rename Agro New", "Moved Agro 2"));
      const alias = await page(renamed.id);
      assert.deepEqual([alias.issues, alias.closing, alias.dealer.combined, alias.dealer.ledgerNames], [[], "10.00", false, ["Rename Agro New"]], step);
      const one = await page(onlyOld.id);
      assert.deepEqual([one.issues, one.closing, one.dealer.ledgerNames], [[], "5.00", ["Moved Agro 2"]], step);
    }
    // One dealer's read asks for the ledger under the name it has now, and leaves everyone else's figures.
    const single = await claimBalances(dealerBalances(onlyOld.id));
    assert.deepEqual([single.all, single.names.sort()], [false, ["Moved Agro 2", "Moved Agro Old"]]);
    assert.deepEqual(await balancesAgent(await upload(balancesAgent, single, balances(single, moved("Rename Agro New", "Moved Agro 2")))), { ok: true });
    assert.ok(await accountOf(0xc1));

    // The old name now belongs to a second, different ledger.
    await publishBalances({ "Moved Agro 2": { n: 0xc2, moves: [["2026-04-10", 5]] }, "Moved Agro Old": { n: 0xc3, moves: [["2026-04-10", 9]] } });
    const unclear = await page(onlyOld.id);
    assert.equal(unclear.reconciled, false);
    assert.match(unclear.issues.join(" "), /More than one Tally ledger/);
    assert.equal(unclear.rowCount, 0);
    assert.equal(await accountOf(0xa1), null, "a ledger the daily read no longer names has no balance any more");

    // A row left by connector 1.7 is not read, whatever it holds.
    await prisma.tallyLedgerMonth.update({ where: { connectionId_monthKey: { connectionId: connection.id, monthKey: "2026-04" } }, data: { source: "LEDGER" } });
    assert.match((await page(renamed.id)).issues.join(" "), /April 2026 has not been read from Tally's Daybook/);
    pass("statements: combined, checked with Tally, renamed, ambiguous, page and PDF agree");
  }

  // ---- 7. One officer never sees another dealer's name ----
  const person = (role: Role) => prisma.user.create({ data: { username: `u-${randomUUID()}`, name: "U", passwordHash: "x", role } });
  const as = (user: { id: string }) => ({ userId: user.id, role: Role.SALES_OFFICER, username: "so", groupId: null });
  const [so, stranger] = await Promise.all([person(Role.SALES_OFFICER), person(Role.SALES_OFFICER)]);
  const mine = await dealer("Refresh Agro");
  await prisma.dealerAssignment.create({ data: { dealerId: mine.id, officerId: so.id, effectiveFrom: minutes(60) } });
  {
    const job = await claimMonth("2026-04");
    const data = ledgerCapture({ "Refresh Agro": { n: 0xd1, moves: [["2026-04-10", 25], ["2026-04-12", 30]] } }, "2026-04-01", "2026-04-30");
    data.vouchers[0].entries[1].ledger = "Other Party Agro";
    data.vouchers[0].entries[1].bank = [{ type: "Cheque", instrumentNumber: "1", instrumentDate: "", bankName: "SBI" }] as never;
    await daybook(await upload(daybook, job, capture(job, { ledgerCapture: data })));
    await publishBalances({ "Refresh Agro": { n: 0xd1 }, "Other Party Agro": { n: 0xd2 } });
    const keys = (await page(mine.id, april, as(so))).rows.map((r) => r.key);
    assert.deepEqual((await page(mine.id, april, as(so))).rows.map((r) => r.particulars), ["Another party account", "Sales"]);
    assert.deepEqual((await page(mine.id)).rows.map((r) => r.particulars), ["Other Party Agro", "Sales"]);
    const detail = JSON.stringify([...(await loadLedger(as(so), mine.id, april, keys)).details.values()]);
    assert.ok(!detail.includes("Other Party") && !detail.includes("SBI"));
    assert.equal(await status(page(mine.id, april, as(stranger))), 403);
    pass("a transfer between dealers hides the other dealer from officers");
  }

  // ---- 8. What is read by itself, what Refresh asks for, and the switches ----
  {
    const at = connection.id;
    const reset = async () => { await prisma.tallyLedgerJob.deleteMany({}); await prisma.tallyDaybookJob.deleteMany({}); };
    const next = async (channel: Channel) => { const job = await ask(channel); await failJobs(); return job; };
    await reset();
    await prisma.tallyLedgerMonth.deleteMany({});

    // Daybook: the open month first; closed months only once this connector has proved it sends entries, one at a time with a rest between.
    assert.equal((await next(daybook))?.monthKey, thisMonth);
    const recent = () => prisma.tallyDaybookJob.create({ data: { connectionId: at, monthKey: thisMonth, fromDate: `${thisMonth}-01`, throughDate: today, status: "SUCCEEDED", completedAt: new Date() } });
    await reset(); await recent();
    assert.equal(await next(daybook), null, "nothing extra is asked of an older connector");
    await publishMonth(thisMonth, {});
    await reset(); await recent();
    const closed = monthsOfYear.filter((m) => m !== thisMonth).reverse();
    const first = await ask(daybook);
    assert.equal(first?.monthKey, closed[0]);
    assert.equal((await prisma.tallyDaybookJob.findUnique({ where: { id: first.id } }))!.ledgerOnly, true);
    await daybook(await upload(daybook, first, capture(first, { ledgerCapture: ledgerCapture({}, first.fromDate, first.throughDate) })));
    assert.equal(await next(daybook), null, "rests before the next month");
    await prisma.tallyDaybookJob.create({ data: { connectionId: at, monthKey: closed[3], fromDate: `${closed[3]}-01`, throughDate: `${closed[3]}-28`, ledgerOnly: true } });
    assert.equal(await next(daybook), null, "also between months somebody asked for");
    await prisma.tallyDaybookJob.deleteMany({ where: { status: "QUEUED" } });
    await prisma.tallyDaybookJob.updateMany({ where: { ledgerOnly: true }, data: { completedAt: minutes(6) } });
    assert.equal((await next(daybook))?.monthKey, closed[1]);

    // A closed month whose re-read failed is read once more, an hour later, though it was saved whole before.
    const ended = new Date(Date.parse(`${thisMonth}-01T00:00:00+05:30`) + 60_000);
    for (const monthKey of closed)
      await prisma.tallyLedgerMonth.upsert({
        where: { connectionId_monthKey: { connectionId: at, monthKey } },
        create: { connectionId: at, source: "DAYBOOK", monthKey, fromDate: `${monthKey}-01`, throughDate: monthLast(monthKey), observedAt: ended, company: {}, contentHash: "x" },
        update: { observedAt: ended },
      });
    await reset(); await recent();
    assert.equal(await next(daybook), null, "every closed month is saved whole");
    const failure = (ago: number) => prisma.tallyDaybookJob.create({ data: { connectionId: at, monthKey: closed[1], ledgerOnly: true, fromDate: `${closed[1]}-01`, throughDate: monthLast(closed[1]), status: "FAILED", error: "TALLY_CONNECT_FAILED", createdAt: minutes(ago + 1), completedAt: minutes(ago) } });
    await failure(30);
    assert.equal(await next(daybook), null, "not at once");
    await reset(); await recent(); await failure(61);
    const second = await ask(daybook);
    assert.equal(second?.monthKey, closed[1]);
    await daybook({ action: "fail", jobId: second.id, leaseToken: second.leaseToken, code: "TALLY_CONNECT_FAILED" });
    await prisma.tallyDaybookJob.updateMany({ where: { id: second.id }, data: { createdAt: minutes(62), completedAt: minutes(61) } });
    await prisma.tallyDaybookJob.updateMany({ where: { status: "FAILED", id: { not: second.id } }, data: { createdAt: minutes(130), completedAt: minutes(129) } });
    assert.equal(await next(daybook), null, "and never a third time by itself");

    // Balances: once for the day; after a failure only when it has rested; then the dealers that do not agree.
    await reset();
    assert.deepEqual([(await ask(balancesAgent))?.all], [true]);
    await prisma.tallyLedgerJob.updateMany({ data: { status: "FAILED", completedAt: minutes(3) } });
    assert.equal(await next(balancesAgent), null);
    await prisma.tallyLedgerJob.updateMany({ data: { completedAt: minutes(16) } });
    assert.equal((await next(balancesAgent))?.all, true);
    await reset();
    await publishBalances({ "Refresh Agro": { n: 0xd1 } });
    await prisma.tallyLedgerJob.updateMany({ data: { completedAt: minutes(70) } });
    assert.equal(await next(balancesAgent), null, "read today and everything agrees");
    await prisma.tallyLedgerAccount.updateMany({ where: { guid: guid(0xd1) }, data: { recheck: true } });
    const recheck = await next(balancesAgent);
    assert.deepEqual([recheck?.all, recheck?.names], [false, ["Refresh Agro"]]);
    assert.equal(await next(balancesAgent), null, "those that differ are read together, once an hour");

    // Many at once are a fault of the read, not of single dealers: all balances again after a rest, no old months, and an admin's Refresh asks for all.
    await reset();
    await publishBalances(Object.fromEntries(Array.from({ length: 26 }, (_, i) => [`Many ${i}`, { n: 0x500 + i }])));
    await prisma.tallyLedgerAccount.updateMany({ where: { name: { startsWith: "Many" } }, data: { recheck: true, observedAt: minutes(40) } });
    await prisma.tallyLedgerJob.updateMany({ data: { completedAt: minutes(40) } });
    assert.equal(await next(balancesAgent), null);
    await prisma.tallyLedgerJob.updateMany({ data: { completedAt: minutes(181) } });
    assert.equal((await next(balancesAgent))?.all, true);
    await reset();
    await requestLedgerSync(admin, mine.id);
    assert.deepEqual((await prisma.tallyLedgerJob.findMany({ select: { monthKey: true } })).map((j) => j.monthKey), ["balances:all"]);
    await prisma.tallyLedgerAccount.deleteMany({ where: { name: { startsWith: "Many" } } });

    // Refresh.
    await reset();
    await prisma.tallyLedgerMonth.updateMany({ data: { observedAt: minutes(20) } });
    assert.deepEqual((await listLedgerDealers(as(so))).dealers.map((d) => d.id), [mine.id]);
    assert.equal(await status(requestLedgerSync(as(stranger), mine.id)), 403, "not for someone else's dealer");
    const presses = await Promise.all([1, 2, 3].map(() => requestLedgerSync(as(so), mine.id)));
    assert.equal(presses.reduce((n, p) => n + p.queued, 0), 2, "pressing together queues one month and one balance read");
    const queued = () => Promise.all([prisma.tallyDaybookJob.findMany({ where: { status: "QUEUED" }, select: { monthKey: true, ledgerOnly: true }, orderBy: { monthKey: "asc" } }), prisma.tallyLedgerJob.findMany({ where: { status: "QUEUED" }, select: { monthKey: true } })]);
    assert.deepEqual(await queued(), [[{ monthKey: thisMonth, ledgerOnly: false }], [{ monthKey: dealerBalances(mine.id) }]], "an officer asks for the latest month only");
    assert.equal((await page(mine.id, year, as(so))).syncPending, true);
    await reset();
    assert.equal(await status(requestLedgerSync(as(so), mine.id, true)), 403, "officers never ask for all months");
    await requestLedgerSync(admin, mine.id);
    assert.deepEqual(await queued(), [[{ monthKey: thisMonth, ledgerOnly: false }], [{ monthKey: dealerBalances(mine.id) }]], "Refresh reads the current month, for administrators too");
    await reset();
    await requestLedgerSync(admin, mine.id, true);
    assert.deepEqual((await queued())[1], [{ monthKey: "balances:all" }]);
    assert.equal((await ask(daybook))?.monthKey, thisMonth, "newest first");
    await prisma.tallyDaybookJob.updateMany({ data: { status: "QUEUED" } });
    assert.deepEqual((await queued())[0], monthsOfYear.map((monthKey) => ({ monthKey, ledgerOnly: monthKey !== thisMonth })), "an administrator re-reads every month, closed ones for the ledger alone");
    await reset();
    await prisma.tallyLedgerMonth.updateMany({ data: { observedAt: minutes(1) } });
    await publishBalances({ "Refresh Agro": { n: 0xd1 } }, dealerBalances(mine.id));
    assert.deepEqual(await requestLedgerSync(as(so), mine.id), { queued: 0, waiting: 0 }, "just read, so nothing to ask for");

    // The ledger follows the Daybook switch; TALLY_LEDGER_SYNC_ENABLED (false throughout this test) plays no part.
    const switches = async () => { const p = await page(mine.id, april, as(so)); return [p.syncEnabled, p.canSync]; };
    assert.deepEqual(await switches(), [true, true]);
    process.env.TALLY_DAYBOOK_SYNC_ENABLED = "false";
    assert.deepEqual(await switches(), [false, false]);
    assert.equal(await status(requestLedgerSync(as(so), mine.id)), 409);
    assert.equal(await status(balancesAgent({ action: "claim", requestId: randomUUID() })), 404);
    process.env.TALLY_DAYBOOK_SYNC_ENABLED = "true";
    // Connector 1.7 is told to stand down on its own address.
    const { POST } = await import("@/app/api/tally/ledger-agent/route");
    assert.deepEqual([POST().status, await POST().json()], [404, { error: "Tally Ledger sync is not enabled on this site." }]);
    pass("automatic reads, Refresh and switches");
  }
  await prisma.$disconnect();
  console.log("ledger integration tests passed");
}
main().catch((error) => { console.error(error); process.exit(1); });
