/**
 * The office connector's ledger channel.
 *
 * Aging, Sales, Daybook and dealer reconciliation all serialise on one connector lock and update the
 * shared `TallyConnection` row. Ledger months are far larger, so this channel uses neither: it has its
 * own lock (held only for short bookkeeping steps), its own request budget, and only ever reads
 * `TallyConnection`. A month is parsed and checked outside any transaction, written beside the published
 * one, and swapped in at the end of the same transaction, so readers see the old month or the new one.
 */
import "server-only";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { ApiError } from "@/lib/api-error";
import { indiaDay, tight } from "@/features/tally/billwise";
import { hashSales, salesPeriod } from "@/features/tally/sales";
import { presentedConnector, verifyConnector } from "@/features/tally/service.server";
import {
  DAYBOOK_CHUNK_BYTES,
  daybookUploadChunk,
  daybookUploadHash,
  daybookUploadManifest,
} from "@/features/tally/daybook-upload";
import { LEDGER_DISABLED_MESSAGE, ledgerSyncEnabled } from "@/features/tally/rollout";
import { ledgerLines, rupees, toStored, validateLedgerCapture, type LedgerCapture } from "./capture";
import { nextLedgerMonth } from "./schedule";

/** Long enough for a slow month read in short steps between the other channels; each contact renews it. */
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

/** The rows of one month, worked out before any transaction starts. */
function monthRows(connectionId: string, monthId: string, data: LedgerCapture) {
  const lines = ledgerLines(data);
  const posted = new Set(lines.map((l) => l.voucherGuid));
  return {
    names: data.ledgers.map((l) => ({ connectionId, guid: l.guid, name: l.name, nameKey: tight(l.name) })),
    balances: data.ledgers.map((l) => ({
      monthId,
      guid: l.guid,
      name: l.name,
      nameKey: tight(l.name),
      opening: rupees(toStored(l.opening)),
      closing: rupees(toStored(l.closing)),
      address: l.address,
      phone: l.phone || null,
    })),
    // Only vouchers that move a captured ledger are kept; the rest can never appear in a statement.
    vouchers: data.vouchers
      .filter((v) => posted.has(v.guid))
      .map((v) => ({
        id: `${monthId}:${v.guid}`,
        monthId,
        guid: v.guid,
        masterId: BigInt(v.masterId),
        date: v.date,
        number: v.voucherNumber,
        typeName: v.voucherType,
        narration: v.narration,
        details: { partyName: v.partyName, complete: v.complete, entries: v.entries, items: v.items },
      })),
    lines: lines.map((l) => ({
      voucherId: `${monthId}:${l.voucherGuid}`,
      monthId,
      guid: l.guid,
      date: l.date,
      amount: l.amount,
      particulars: l.particulars,
    })),
  };
}

/**
 * Replaces the month with what was just read. `confirm` runs last, under the ledger lock, and must throw
 * if this attempt may no longer publish; anything thrown leaves the previous month exactly as it was.
 * Returns false when a newer read of the month is already published.
 */
async function publishLedgerMonth(
  connectionId: string,
  jobId: string,
  data: LedgerCapture,
  confirm: (db: Tx, summary: Prisma.InputJsonValue) => Promise<void>,
): Promise<boolean> {
  const monthId = jobId;
  const observedAt = new Date(data.observedAt);
  const rows = monthRows(connectionId, monthId, data);
  const published = { connectionId_monthKey: { connectionId, monthKey: data.month } };
  return prisma.$transaction(
    async (db) => {
      // A lost reply makes the office complete the same upload again; the repeat is told to come back later.
      const [{ mine }] = await db.$queryRaw<{ mine: boolean }[]>`
        SELECT pg_try_advisory_xact_lock(hashtext(${"tally-ledger-publish:" + jobId})) AS mine`;
      if (!mine) throw new ApiError(503, "This ledger month is still being published.");
      await db.$executeRaw`SET LOCAL lock_timeout = '10s'`;
      const current = await db.tallyLedgerMonth.findUnique({ where: published, select: { observedAt: true } });
      if (current && current.observedAt >= observedAt) return false;

      await db.tallyLedgerMonth.create({
        data: {
          id: monthId,
          connectionId,
          monthKey: `incoming:${jobId}`, // not a month anyone reads until the swap below
          fromDate: data.fromDate,
          throughDate: data.throughDate,
          observedAt,
          company: data.company,
        },
      });
      for (const part of batches(rows.names)) await db.tallyLedgerName.createMany({ data: part, skipDuplicates: true });
      for (const part of batches(rows.balances)) await db.tallyLedgerBalance.createMany({ data: part });
      for (const part of batches(rows.vouchers)) await db.tallyLedgerVoucher.createMany({ data: part });
      for (const part of batches(rows.lines)) await db.tallyLedgerLine.createMany({ data: part });
      await db.tallyLedgerMonth.deleteMany({
        where: { connectionId, monthKey: data.month, observedAt: { lt: observedAt } },
      });

      await lockLedger(db, connectionId);
      await confirm(db, {
        ledgers: rows.balances.length,
        vouchers: rows.vouchers.length,
        lines: rows.lines.length,
      });
      if (await db.tallyLedgerMonth.findUnique({ where: published, select: { id: true } }))
        throw new ApiError(409, "A newer read of this month is already published.");
      await db.tallyLedgerMonth.update({
        where: { id: monthId },
        data: { monthKey: data.month, publishedAt: new Date() },
      });
      return true;
    },
    { timeout: 45_000, maxWait: 10_000 },
  );
}

async function claim(db: Tx, connection: Connection, now: Date, requestId: string) {
  const connectionId = connection.id;
  const today = indiaDay(now);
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
  if (job && job.status !== "RUNNING") return { job: null };
  if (!job) {
    if (await db.tallyLedgerJob.findFirst({ where: { connectionId, status: "RUNNING" } })) return { job: null };
    const current = today.slice(0, 7);
    const queued = await db.tallyLedgerJob.findMany({
      where: { connectionId, status: "QUEUED" },
      orderBy: [{ createdAt: "asc" }, { monthKey: "desc" }],
    });
    // The open month never waits behind a long list of older months.
    job = queued.find((j) => j.monthKey === current) ?? null;
    if (!job) {
      const [months, recent, sales, daybook] = await Promise.all([
        db.tallyLedgerMonth.findMany({
          where: { connectionId },
          select: { monthKey: true, throughDate: true, observedAt: true, publishedAt: true },
        }),
        db.tallyLedgerJob.findMany({
          where: { connectionId, status: "FAILED", completedAt: { gt: new Date(+now - 15 * 60_000) } },
          select: { monthKey: true },
        }),
        db.tallySalesSnapshot.findMany({ where: { connectionId }, select: { monthKey: true, observedAt: true } }),
        db.tallyDaybookJob.findMany({
          where: { connectionId, status: "SUCCEEDED", createdAt: { gt: new Date(+now - 24 * 60 * 60_000) } },
          select: { monthKey: true, completedAt: true },
        }),
      ]);
      const othersRead = new Map<string, Date>();
      for (const [month, at] of [...sales.map((s) => [s.monthKey, s.observedAt] as const), ...daybook.map((d) => [d.monthKey, d.completedAt] as const)])
        if (at && at > (othersRead.get(month) ?? 0)) othersRead.set(month, at);
      const month = nextLedgerMonth(today, now, months, new Set(recent.map((r) => r.monthKey)), othersRead);
      if (month !== current) job = queued[0] ?? null;
      if (!job && !month) return { job: null };
      job ??= await db.tallyLedgerJob.create({ data: { connectionId, ...salesPeriod(month!, today) } });
    }
  }
  const leaseToken = randomBytes(32).toString("base64url");
  // Linked ledger names can sit outside Sundry Debtors, so the connector is told which to include.
  const aliases = (await db.dealerAlias.findMany({ select: { tallyName: true }, orderBy: { tallyName: "asc" }, take: 5000 }))
    .map((a) => a.tallyName)
    .filter((n) => n.length <= 256 && !/[\x00-\x1f]/.test(n));
  // A restarted connector reads the month again under a new lease; its half-sent upload is dropped.
  if (job.status === "RUNNING") await db.tallyLedgerChunk.deleteMany({ where: { jobId: job.id } });
  job = await db.tallyLedgerJob.update({
    where: { id: job.id },
    data: {
      ...(job.status === "QUEUED"
        ? { ...salesPeriod(job.monthKey, today), status: "RUNNING", startedAt: now, claimRequestId: requestId }
        : { manifest: Prisma.DbNull }),
      leaseHash: hashSales(leaseToken),
      leaseExpiresAt: new Date(+now + LEASE_DURATION),
    },
  });
  return {
    job: {
      id: job.id,
      leaseToken,
      operation: "ledger.sync.v1",
      companyName: connection.companyName,
      anchorName: connection.anchorName,
      anchorGuid: connection.anchorGuid,
      monthKey: job.monthKey,
      fromDate: job.fromDate,
      throughDate: job.throughDate,
      aliases,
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
  let data: LedgerCapture;
  try {
    data = validateLedgerCapture(
      JSON.parse(text),
      { ...job, companyName: connection.companyName, anchorGuid: connection.anchorGuid, startedAt: job.startedAt! },
      start.now,
    );
  } catch (error) {
    console.warn("[tally-ledger] capture rejected", job.monthKey, (error as Error).message.slice(0, 500));
    return reject("LEDGER_CAPTURE_REJECTED");
  }

  let ended: { ok: boolean } | undefined;
  const alreadyEnded = new Error("ledger attempt already ended");
  try {
    const published = await publishLedgerMonth(connection.id, job.id, data, async (db, summary) => {
      // The month took a while to write: the credential, its owner and this lease must all still stand.
      const owner = await verifyConnector(db, auth.agentId, auth.presented);
      const state = await attempt(db, owner.id, input, new Date());
      if (!state.job) {
        ended = state.ended;
        throw alreadyEnded; // rolls this copy back
      }
      await finish(db, job.id, { hash: input.uploadHash, summary });
    });
    return published ? { ok: true } : await reject("LEDGER_SUPERSEDED");
  } catch (error) {
    if (error === alreadyEnded) return ended;
    throw error;
  }
}

export async function ledgerAgent(req: Request, raw: unknown) {
  if (!ledgerSyncEnabled()) throw new ApiError(404, LEDGER_DISABLED_MESSAGE);
  const input = agentInput.parse(raw);
  const auth = presentedConnector(req);
  await admit(auth);
  if (input.action === "claim")
    return step(auth, (db, connection, now) => claim(db, connection, now, input.requestId));
  return input.action === "complete" ? complete(auth, input) : uploadStep(auth, input);
}
