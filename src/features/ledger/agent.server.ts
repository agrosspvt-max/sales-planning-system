/**
 * The office connector's ledger-balance channel: Tally's own opening and closing balance of each dealer
 * ledger, once a day and when someone presses Refresh. Transactions come with the Daybook instead.
 *
 * Aging, Sales, Daybook and dealer reconciliation all serialise on one connector lock and update the
 * shared `TallyConnection` row. This channel uses neither: it has its own lock (held only for short
 * bookkeeping steps), its own request budget, and only ever reads `TallyConnection`.
 */
import "server-only";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { ApiError } from "@/lib/api-error";
import { indiaDay, tight } from "@/features/tally/billwise";
import { hashSales } from "@/features/tally/sales";
import { presentedConnector, verifyConnector } from "@/features/tally/service.server";
import {
  DAYBOOK_CHUNK_BYTES,
  daybookUploadChunk,
  daybookUploadHash,
  daybookUploadManifest,
} from "@/features/tally/daybook-upload";
import { DAYBOOK_DISABLED_MESSAGE, daybookSyncEnabled } from "@/features/tally/rollout";
import { rupees, toStored, validateLedgerBalances, type LedgerBalances } from "./capture";
import { flagMismatches } from "./daybook.server";
import { balanceDay, COMPANY_YEAR, WIDESPREAD } from "./schedule";

/** Every balance; the others name one dealer. */
export const ALL_BALANCES = "balances:all";
export const dealerBalances = (dealerId: string) => `balances:${dealerId}`;
/** Pause after a failed read, and between checks of balances that do not agree with the transactions. */
const RETRY = 15 * 60_000;
const RECHECK = 30 * 60_000;
/** Between two balance checks nobody asked for, so they never crowd Tally. */
const REST = 60_000;
/** Every balance again, while they disagree with the transactions everywhere. */
const REPEAT = 3 * 60 * 60_000;
/** The connector accepts replies up to 2 MB. */
const NAMES_BYTES = 1_500_000;
/** Long enough for a slow read in short steps between the other channels; each contact renews it. */
const LEASE_DURATION = 20 * 60 * 1000;
const REQUESTS_PER_MINUTE = 300;
const INACTIVE = "Ledger attempt is no longer active.";
type Tx = Prisma.TransactionClient;
type Credentials = { agentId: string; presented: string };

const identity = { jobId: z.string().uuid(), leaseToken: z.string().min(40).max(100) };
const agentInput = z.discriminatedUnion("action", [
  z.object({ action: z.literal("claim"), requestId: z.string().uuid() }).strict(),
  z.object({ action: z.literal("heartbeat"), ...identity }).strict(),
  z.object({ action: z.literal("begin"), ...identity, manifest: daybookUploadManifest }).strict(),
  z.object({ action: z.literal("chunk"), ...identity, ...daybookUploadChunk }).strict(),
  z.object({ action: z.literal("complete"), ...identity, uploadHash: daybookUploadHash }).strict(),
  z.object({ action: z.literal("fail"), ...identity, code: z.string().regex(/^[A-Z_]{1,80}$/) }).strict(),
]);
type Input = z.infer<typeof agentInput>;
type JobInput = Exclude<Input, { action: "claim" }>;

/** Counts the request against the ledger's own budget, and only for a credential that is valid now. */
async function admit({ agentId, presented }: Credentials) {
  const gate = await prisma.$queryRaw<{ requestCount: number }[]>`
    INSERT INTO "TallyLedgerGate" AS g ("connectionId", "requestWindowAt", "requestCount")
    SELECT "id", CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 1 FROM "TallyConnection"
    WHERE "id" = ${agentId} AND "enabled" = true AND "credentialHash" = ${presented}
    ON CONFLICT ("connectionId") DO UPDATE SET
      "requestCount" = CASE WHEN g."requestWindowAt" > EXCLUDED."requestWindowAt" - INTERVAL '60 seconds' THEN g."requestCount" + 1 ELSE 1 END,
      "requestWindowAt" = CASE WHEN g."requestWindowAt" > EXCLUDED."requestWindowAt" - INTERVAL '60 seconds' THEN g."requestWindowAt" ELSE EXCLUDED."requestWindowAt" END
    RETURNING "requestCount"`;
  if (!gate.length) throw new ApiError(401, "Connector credential rejected");
  if (gate[0].requestCount > REQUESTS_PER_MINUTE) throw new ApiError(429, "Connector request limit reached");
}

/** Orders claim, expiry, upload steps and the final swap against each other. Never the connector-wide lock. */
const lockLedger = (db: Tx, connectionId: string) =>
  db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"tally-ledger:" + connectionId}))`;

type Connection = Awaited<ReturnType<typeof verifyConnector>>;
const step = <T>(auth: Credentials, run: (db: Tx, connection: Connection, now: Date) => Promise<T>) =>
  prisma.$transaction(
    async (db) => {
      await lockLedger(db, auth.agentId);
      return run(db, await verifyConnector(db, auth.agentId, auth.presented), new Date());
    },
    { timeout: 15_000, maxWait: 10_000 },
  );

const batches = <T,>(rows: T[]) =>
  Array.from({ length: Math.ceil(rows.length / 1000) }, (_, i) => rows.slice(i * 1000, (i + 1) * 1000));

/** Stores what was read. `confirm` runs last and must throw if this attempt may no longer publish. */
async function publishBalances(connectionId: string, all: boolean, data: LedgerBalances, confirm: (db: Tx, summary: Prisma.InputJsonValue) => Promise<void>) {
  const observedAt = new Date(data.observedAt);
  const names = [...data.names, ...data.balances].map(({ guid, name }) => ({ connectionId, guid, name, nameKey: tight(name) }));
  const rows = data.balances.map((b) => ({
    connectionId,
    guid: b.guid,
    name: b.name,
    nameKey: tight(b.name),
    opening: rupees(toStored(b.opening)),
    closing: b.closing === null ? null : rupees(toStored(b.closing)),
    asOf: data.asOf,
    observedAt,
  }));
  await prisma.$transaction(
    async (db) => {
      await lockLedger(db, connectionId);
      for (const part of batches(names)) await db.tallyLedgerName.createMany({ data: part, skipDuplicates: true });
      // The daily read names every ledger, so one it does not name is gone from Tally. One it names without a
      // balance (Tally did not answer for it) keeps its earlier figure, which carries its own date.
      const read = rows.map((r) => r.guid);
      const gone = all ? { OR: [{ guid: { in: read } }, { guid: { notIn: data.names.map((n) => n.guid) } }] } : { guid: { in: read } };
      await db.tallyLedgerAccount.deleteMany({ where: { connectionId, ...gone } });
      for (const part of batches(rows)) await db.tallyLedgerAccount.createMany({ data: part, skipDuplicates: true });
      if (data.company) await db.tallyLedgerGate.update({ where: { connectionId }, data: { company: data.company } });
      await flagMismatches(db, connectionId);
      await confirm(db, { ledgers: rows.length });
    },
    { timeout: 45_000, maxWait: 10_000 },
  );
}

/**
 * Names the connector should look for besides the ledgers of Sundry Debtors, which the daily read covers in
 * any case: every linked name, and the names of dealers without a link; for one dealer, that dealer's names.
 */
async function namesFor(db: Tx, connectionId: string, monthKey: string) {
  const dealerId = monthKey === ALL_BALANCES ? null : monthKey.slice(dealerBalances("").length);
  const [links, dealers] = await Promise.all([
    db.dealerAlias.findMany({ where: dealerId ? { systemDealerId: dealerId } : {}, select: { tallyName: true } }),
    db.dealer.findMany({
      where: { deletedAt: null, ...(dealerId ? { id: dealerId } : {}), aliases: { none: {} } },
      select: { name: true },
    }),
  ]);
  const wanted = [...links.map((l) => l.tallyName), ...dealers.map((d) => d.name)];
  if (dealerId) {
    // A ledger renamed since it was linked is asked for under the name it has now.
    const known = await db.tallyLedgerName.findMany({ where: { connectionId, nameKey: { in: wanted.map(tight) } }, select: { guid: true } });
    const now = await db.tallyLedgerAccount.findMany({ where: { connectionId, guid: { in: known.map((k) => k.guid) } }, select: { name: true } });
    wanted.push(...now.map((a) => a.name));
  }
  const names: string[] = [];
  let bytes = 0;
  for (const name of new Set(wanted.map((n) => n.trim()))) {
    if (!name || name.length > 256 || /[\x00-\x1f]/.test(name)) continue;
    bytes += Buffer.byteLength(JSON.stringify(name)) + 1;
    if (bytes > NAMES_BYTES || names.length >= 20_000) break;
    names.push(name);
  }
  return names;
}

/** The balance read that is due by itself: the daily one, or a dealer whose figures do not agree. */
async function dueBalances(db: Tx, connectionId: string, asOf: string, now: Date) {
  const recent = await db.tallyLedgerJob.findMany({
    where: { connectionId, monthKey: { startsWith: "balances:" }, createdAt: { gt: new Date(+now - 2 * 24 * 60 * 60_000) } },
    select: { monthKey: true, status: true, throughDate: true, completedAt: true },
    orderBy: { createdAt: "desc" },
  });
  const last = recent.find((j) => j.monthKey === ALL_BALANCES);
  const rested = !last?.completedAt || +now - +last.completedAt >= RETRY;
  const done = recent.some((j) => j.monthKey === ALL_BALANCES && j.status === "SUCCEEDED" && j.throughDate === asOf);
  if (!done) return rested ? ALL_BALANCES : null;
  if (recent.some((j) => j.completedAt && +now - +j.completedAt < REST)) return null;
  if ((await db.tallyLedgerAccount.count({ where: { connectionId, recheck: true } })) > WIDESPREAD)
    return !last?.completedAt || +now - +last.completedAt >= REPEAT ? ALL_BALANCES : null;
  const differing = await db.tallyLedgerAccount.findMany({
    where: { connectionId, recheck: true, observedAt: { lt: new Date(+now - RECHECK) } },
    select: { nameKey: true },
    orderBy: { observedAt: "asc" },
    take: 1000,
  });
  if (!differing.length) return null;
  // A dealer whose read failed a moment ago waits its turn again.
  const tried = new Set(recent.filter((j) => j.completedAt && +now - +j.completedAt < RECHECK).map((j) => j.monthKey));
  const keys = differing.map((a) => a.nameKey);
  const linked = await db.$queryRaw<{ id: string }[]>`
    SELECT DISTINCT "systemDealerId" AS id FROM "DealerAlias" WHERE regexp_replace(lower("tallyName"), '[^a-z0-9]+', '', 'g') IN (${Prisma.join(keys)})
    UNION SELECT "id" FROM "Dealer" WHERE "deletedAt" IS NULL AND regexp_replace(lower("name"), '[^a-z0-9]+', '', 'g') IN (${Prisma.join(keys)})`;
  const next = linked.find((d) => !tried.has(dealerBalances(d.id)));
  return next ? dealerBalances(next.id) : null;
}

async function claim(db: Tx, connection: Connection, now: Date, requestId: string) {
  const connectionId = connection.id;
  const asOf = balanceDay(indiaDay(now));
  if (!asOf) return { job: null };
  await db.tallyLedgerJob.updateMany({
    where: { connectionId, status: "RUNNING", leaseExpiresAt: { lte: now } },
    data: { status: "FAILED", error: "LEASE_EXPIRED", completedAt: now },
  });
  await db.tallyLedgerChunk.deleteMany({
    where: { job: { connectionId, status: { in: ["FAILED", "SUCCEEDED"] } } },
  });
  let job = await db.tallyLedgerJob.findUnique({
    where: { connectionId_claimRequestId: { connectionId, claimRequestId: requestId } },
  });
  if (job && (job.status !== "RUNNING" || !job.monthKey.startsWith("balances:"))) return { job: null };
  if (!job) {
    if (await db.tallyLedgerJob.findFirst({ where: { connectionId, status: "RUNNING" } })) return { job: null };
    // Someone is waiting for a dealer's balance: that goes before anything that is merely due.
    job = await db.tallyLedgerJob.findFirst({
      where: { connectionId, status: "QUEUED", monthKey: { startsWith: "balances:" } },
      orderBy: { createdAt: "asc" },
    });
    if (!job) {
      const monthKey = await dueBalances(db, connectionId, asOf, now);
      if (!monthKey) return { job: null };
      job = await db.tallyLedgerJob.create({ data: { connectionId, monthKey, fromDate: COMPANY_YEAR.from, throughDate: asOf } });
    }
  }
  const leaseToken = randomBytes(32).toString("base64url");
  // A restarted connector reads again under a new lease; its half-sent upload is dropped.
  if (job.status === "RUNNING") await db.tallyLedgerChunk.deleteMany({ where: { jobId: job.id } });
  job = await db.tallyLedgerJob.update({
    where: { id: job.id },
    data: {
      ...(job.status === "QUEUED"
        ? { fromDate: COMPANY_YEAR.from, throughDate: asOf, status: "RUNNING", startedAt: now, claimRequestId: requestId }
        : { manifest: Prisma.DbNull }),
      leaseHash: hashSales(leaseToken),
      leaseExpiresAt: new Date(+now + LEASE_DURATION),
    },
  });
  return {
    job: {
      id: job.id,
      leaseToken,
      operation: "ledger.balances.v1",
      companyName: connection.companyName,
      anchorName: connection.anchorName,
      anchorGuid: connection.anchorGuid,
      fromDate: job.fromDate,
      asOf: job.throughDate,
      all: job.monthKey === ALL_BALANCES,
      names: await namesFor(db, connectionId, job.monthKey),
    },
  };
}

/** The attempt this request belongs to, or the stored answer when it had already ended. */
async function attempt(db: Tx, connectionId: string, input: JobInput, now: Date) {
  const job = await db.tallyLedgerJob.findUnique({ where: { id: input.jobId } });
  if (
    !job ||
    job.connectionId !== connectionId ||
    !job.leaseHash ||
    !timingSafeEqual(Buffer.from(job.leaseHash), Buffer.from(hashSales(input.leaseToken)))
  )
    throw new ApiError(409, INACTIVE);
  // A lost reply can be replayed after publication: answer it from the stored result.
  if (job.status === "SUCCEEDED" || job.status === "FAILED") {
    const replay =
      (input.action === "begin" && job.resultHash === input.manifest.sha256) ||
      (input.action === "complete" && job.resultHash === input.uploadHash) ||
      (input.action === "fail" && job.error === input.code);
    if (!replay) throw new ApiError(409, INACTIVE);
    return { ended: job.status === "SUCCEEDED" ? { ok: true, duplicate: true } : { ok: true, rejected: true } };
  }
  if (job.status !== "RUNNING" || !job.leaseExpiresAt || job.leaseExpiresAt <= now)
    throw new ApiError(409, "Ledger lease expired.");
  return { job };
}

async function finish(db: Tx, jobId: string, result: { error?: string; hash?: string; summary?: Prisma.InputJsonValue }) {
  await db.tallyLedgerChunk.deleteMany({ where: { jobId } });
  await db.tallyLedgerJob.update({
    where: { id: jobId },
    data: {
      status: result.error ? "FAILED" : "SUCCEEDED",
      error: result.error ?? null,
      resultHash: result.hash ?? null,
      completedAt: new Date(),
      ...(result.summary ? { summary: result.summary } : {}),
    },
  });
}

/** Everything except claim and complete: one short transaction. */
const uploadStep = (auth: Credentials, input: Exclude<JobInput, { action: "complete" }>) =>
  step(auth, async (db, connection, now) => {
    const { job, ended } = await attempt(db, connection.id, input, now);
    if (!job) return ended;
    const extend = { leaseExpiresAt: new Date(+now + LEASE_DURATION) };
    if (input.action === "fail") {
      await finish(db, job.id, { error: input.code });
      return { ok: true, rejected: true };
    }
    if (input.action === "heartbeat") {
      await db.tallyLedgerJob.update({ where: { id: job.id }, data: extend });
      return { ok: true };
    }
    const manifest = daybookUploadManifest.safeParse(job.manifest);
    if (input.action === "begin") {
      if (job.manifest && JSON.stringify(manifest.data) !== JSON.stringify(input.manifest))
        throw new ApiError(409, "Ledger upload manifest changed.");
      await db.tallyLedgerJob.update({ where: { id: job.id }, data: { manifest: input.manifest, ...extend } });
      return { ok: true };
    }
    if (!manifest.success) throw new ApiError(422, "Begin the ledger upload first.");
    const expected =
      input.sequence === manifest.data.chunks - 1
        ? manifest.data.bytes - input.sequence * DAYBOOK_CHUNK_BYTES
        : DAYBOOK_CHUNK_BYTES;
    if (input.sequence >= manifest.data.chunks || input.data.length !== expected || hashSales(input.data) !== input.hash)
      throw new ApiError(422, "Ledger batch length or checksum does not match.");
    await db.tallyLedgerChunk.upsert({
      where: { jobId_sequence: { jobId: job.id, sequence: input.sequence } },
      create: { jobId: job.id, sequence: input.sequence, hash: input.hash, data: input.data },
      update: { hash: input.hash, data: input.data },
    });
    await db.tallyLedgerJob.update({ where: { id: job.id }, data: extend });
    return { ok: true };
  });

async function complete(auth: Credentials, input: Extract<JobInput, { action: "complete" }>) {
  const start = await step(auth, async (db, connection, now) => {
    const { job, ended } = await attempt(db, connection.id, input, now);
    if (!job) return { ended };
    const manifest = daybookUploadManifest.safeParse(job.manifest);
    if (!manifest.success) throw new ApiError(422, "Begin the ledger upload first.");
    if (manifest.data.sha256 !== input.uploadHash)
      throw new ApiError(409, "Ledger completion does not match its upload manifest.");
    await db.tallyLedgerJob.update({
      where: { id: job.id },
      data: { leaseExpiresAt: new Date(+now + LEASE_DURATION) },
    });
    return { job, connection, manifest: manifest.data, now };
  });
  if (!start.job) return start.ended;
  const { job, connection, manifest } = start;

  const reject = async (error: string) => {
    await step(auth, async (db, owner, now) => {
      if ((await attempt(db, owner.id, input, now)).job) await finish(db, job.id, { error, hash: input.uploadHash });
    });
    return { ok: true, rejected: true };
  };
  const chunks = await prisma.tallyLedgerChunk.findMany({ where: { jobId: job.id }, orderBy: { sequence: "asc" } });
  if (chunks.length !== manifest.chunks || chunks.some((c, i) => c.sequence !== i))
    throw new ApiError(422, "Ledger batches are incomplete. Retry the upload.");
  const text = chunks.map((c) => c.data).join("");
  if (text.length !== manifest.bytes || hashSales(text) !== manifest.sha256)
    return reject("LEDGER_UPLOAD_CHECKSUM_MISMATCH");
  let data: LedgerBalances;
  try {
    data = validateLedgerBalances(
      JSON.parse(text),
      { ...job, companyName: connection.companyName, anchorGuid: connection.anchorGuid, startedAt: job.startedAt! },
      start.now,
    );
  } catch (error) {
    console.warn("[tally-ledger] balances rejected", (error as Error).message.slice(0, 500));
    return reject("LEDGER_CAPTURE_REJECTED");
  }

  let ended: { ok: boolean } | undefined;
  const alreadyEnded = new Error("ledger attempt already ended");
  try {
    await publishBalances(connection.id, job.monthKey === ALL_BALANCES, data, async (db, summary) => {
      // The credential, its owner and this lease must all still stand.
      const owner = await verifyConnector(db, auth.agentId, auth.presented);
      const state = await attempt(db, owner.id, input, new Date());
      if (!state.job) {
        ended = state.ended;
        throw alreadyEnded; // rolls this copy back
      }
      await finish(db, job.id, { hash: input.uploadHash, summary });
    });
    return { ok: true };
  } catch (error) {
    if (error === alreadyEnded) return ended;
    throw error;
  }
}

export async function ledgerAgent(req: Request, raw: unknown) {
  if (!daybookSyncEnabled()) throw new ApiError(404, DAYBOOK_DISABLED_MESSAGE);
  const input = agentInput.parse(raw);
  const auth = presentedConnector(req);
  await admit(auth);
  if (input.action === "claim")
    return step(auth, (db, connection, now) => claim(db, connection, now, input.requestId));
  return input.action === "complete" ? complete(auth, input) : uploadStep(auth, input);
}
