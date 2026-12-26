import "server-only";
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { ApiError, type AuthContext } from "@/lib/http";
import { cents, decimal, indiaDay } from "./billwise";
import { creditTotals, validateDaybookCapture, type DaybookCredit } from "./daybook-preview";
import { resolveDaybookCapture } from "./daybook-preview.server";
import { hashSales, salesPeriod } from "./sales";
import { salesMonths } from "./sales-range";
import { daybookDiagnosticsSchema } from "./daybook-diagnostics";
import { DAYBOOK_DISABLED_MESSAGE, daybookSyncEnabled } from "./rollout";
import { savedDaybookProducts } from "./daybook-products";
import { daybookBillHeaders } from "./daybook-bill-amounts";
import { closedMonthResting, nextLedgerDaybookJob, publishDaybookLedger, type DaybookLedgerRead } from "@/features/ledger/daybook.server";
import { assertTallyPermission, authenticateConnector, lockConnector } from "./service.server";
import {
  DAYBOOK_CHUNK_BYTES,
  daybookUploadChunk,
  daybookUploadHash,
  daybookUploadManifest,
} from "./daybook-upload";
import { firstTallyMonth, monthText, tallyYear } from "./company-year";

/** From the end of one read of the current month to the start of the next. */
const REFRESH_INTERVAL = 15 * 60 * 1000;
const LEASE_DURATION = 10 * 60 * 1000;
/** How a month read for Dealers & Ledgers alone succeeds: everything that reads the Daybook looks for SUCCEEDED. */
const LEDGER_READ = "LEDGER_READ";
type Tx = Prisma.TransactionClient;
type Capture = ReturnType<typeof validateDaybookCapture>;

// Full comparison evidence is fetched on demand, never in the five-second status poll.
function publicSummary(value: Prisma.JsonValue | null) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => key !== "_daybookProducts"));
}

function publishedSummary(value: Prisma.JsonValue | null) {
  const summary = publicSummary(value);
  if (!value || typeof value !== "object" || Array.isArray(value)) return summary;
  const products = savedDaybookProducts.safeParse(value._daybookProducts);
  return products.success && products.data.capture.status === "complete"
    ? { ...(summary as object), billHeaders: daybookBillHeaders(products.data.capture.vouchers) }
    : summary;
}

export function assertDaybookEnabled() {
  if (!daybookSyncEnabled()) throw new ApiError(404, DAYBOOK_DISABLED_MESSAGE);
}

function checkedPeriod(month: string, today = indiaDay()) {
  try {
    return salesPeriod(month, today);
  } catch {
    throw new ApiError(
      422,
      `Choose a current or earlier month from ${monthText(tallyYear(today).from)} through ${monthText(tallyYear(today).to)}.`,
    );
  }
}

function lockMonth(db: Tx, month: string) {
  return db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"tally-daybook:" + month}))`;
}

async function expireUploads(db: Tx, connectionId: string, now: Date) {
  await db.tallyDaybookJob.updateMany({
    where: { connectionId, status: "RUNNING", leaseExpiresAt: { lte: now } },
    data: { status: "FAILED", error: "LEASE_EXPIRED", completedAt: now },
  });
  await db.tallyDaybookChunk.deleteMany({
    where: { job: { connectionId, status: { in: ["FAILED", "SUCCEEDED", LEDGER_READ] } } },
  });
}

export async function assertManualDaybookMonthAvailable(db: Tx, seasonMonthId: string) {
  if (!daybookSyncEnabled()) return;
  const month = await db.seasonMonth.findUnique({
    where: { id: seasonMonthId },
    select: { calendarYear: true, calendarMonth: true },
  });
  if (!month?.calendarYear || !month.calendarMonth) return;
  const key = `${month.calendarYear}-${String(month.calendarMonth).padStart(2, "0")}`;
  await lockMonth(db, key);
  const owned = await db.tallyDaybookDealerMonth.findFirst({
    where: { monthKey: key, recoveryPlanId: { not: null } },
    select: { dealerId: true },
  });
  if (owned)
    throw new ApiError(409, "Tally Daybook manages this month. Refresh it from Tally Connection.");
}

export async function daybookStatus(ctx: AuthContext, month: string) {
  assertDaybookEnabled();
  assertTallyPermission(ctx);
  const period = checkedPeriod(month);
  const connection = await prisma.tallyConnection.findFirst({
    where: { enabled: true },
    select: { id: true },
  });
  return readDaybookMonth(connection, period.monthKey);
}

async function readDaybookMonth(connection: { id: string } | null, monthKey: string) {
  const where = { connectionId: connection?.id, monthKey, ledgerOnly: false };
  const [job, published] = connection
    ? await Promise.all([
        prisma.tallyDaybookJob.findFirst({
          where,
          orderBy: { createdAt: "desc" },
          select: {
            status: true,
            completedAt: true,
            leaseExpiresAt: true,
            summary: true,
            error: true,
          },
        }),
        prisma.tallyDaybookJob.findFirst({
          where: { ...where, status: "SUCCEEDED" },
          orderBy: { completedAt: "desc" },
          select: { id: true, completedAt: true, throughDate: true, summary: true },
        }),
      ])
    : [null, null];
  const expired =
    job?.status === "RUNNING" && job.leaseExpiresAt && job.leaseExpiresAt <= new Date();
  return {
    configured: Boolean(connection),
    job: job
      ? {
          ...job,
          summary: publicSummary(job.summary),
          ...(expired ? { status: "FAILED", error: "LEASE_EXPIRED" } : {}),
        }
      : null,
    published: published ? { ...published, summary: publishedSummary(published.summary) } : null,
  };
}

function checkedDaybookRange(fromMonth: string, toMonth: string) {
  try {
    return salesMonths(fromMonth, toMonth, indiaDay());
  } catch {
    throw new ApiError(
      422,
      `Choose a From/To month range within ${monthText(tallyYear().from)} and the current approved month.`,
    );
  }
}

export async function daybookRangeStatus(ctx: AuthContext, fromMonth: string, toMonth: string) {
  assertDaybookEnabled();
  assertTallyPermission(ctx);
  const months = checkedDaybookRange(fromMonth, toMonth);
  const connection = await prisma.tallyConnection.findFirst({
    where: { enabled: true },
    select: { id: true },
  });
  const statuses = [];
  // Bound memory while stripping each month's potentially large product capture.
  for (const month of months)
    statuses.push({ month, ...(await readDaybookMonth(connection, month)) });
  return { configured: Boolean(connection), fromMonth, toMonth, months: statuses };
}

export async function requestDaybookRangeRefresh(
  ctx: AuthContext,
  fromMonth: string,
  toMonth: string,
) {
  assertDaybookEnabled();
  assertTallyPermission(ctx, "refresh");
  const months = checkedDaybookRange(fromMonth, toMonth);
  const periods = months.map((month) => checkedPeriod(month));
  return prisma.$transaction(
    async (db) => {
      const connection = await db.tallyConnection.findFirst({
        where: { enabled: true },
        select: { id: true },
      });
      if (!connection) throw new ApiError(409, "Configure the office connector first.");
      await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${connection.id}))`;
      await expireUploads(db, connection.id, new Date());
      const existing = await db.tallyDaybookJob.findMany({
        where: {
          connectionId: connection.id,
          monthKey: { in: months },
          ledgerOnly: false,
          status: { in: ["QUEUED", "RUNNING"] },
        },
        select: { monthKey: true },
      });
      const active = new Set(existing.map((job) => job.monthKey));
      const pending = periods.filter((period) => !active.has(period.monthKey));
      if (pending.length)
        await db.tallyDaybookJob.createMany({
          data: pending.map((period) => ({ connectionId: connection.id, ...period })),
        });
      return { queued: true, months };
    },
    { timeout: 15000 },
  );
}

export async function requestDaybookRefresh(ctx: AuthContext, month: string) {
  assertDaybookEnabled();
  assertTallyPermission(ctx, "refresh");
  const period = checkedPeriod(month);
  return prisma.$transaction(
    async (db) => {
      const connection = await db.tallyConnection.findFirst({
        where: { enabled: true },
        select: { id: true },
      });
      if (!connection) throw new ApiError(409, "Configure the office connector first.");
      await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${connection.id}))`;
      await expireUploads(db, connection.id, new Date());
      const existing = await db.tallyDaybookJob.findFirst({
        where: {
          connectionId: connection.id,
          monthKey: period.monthKey,
          ledgerOnly: false,
          status: { in: ["QUEUED", "RUNNING"] },
        },
      });
      if (!existing)
        await db.tallyDaybookJob.create({ data: { connectionId: connection.id, ...period } });
      return { queued: true };
    },
    { timeout: 15000 },
  );
}

export function dailyReceipts(credits: readonly DaybookCredit[]) {
  const days = new Map<string, bigint>();
  for (const row of credits) {
    if (row.category === "receipt")
      days.set(row.date, (days.get(row.date) ?? 0n) + cents(row.creditAmount));
  }
  return Object.fromEntries(
    [...days].sort(([a], [b]) => a.localeCompare(b)).map(([day, amount]) => [day, decimal(amount)]),
  );
}

/** SR/CR credit notes per calendar day, like dailyReceipts (Recovery Week View's weekly SR/CN). */
export function dailySrCr(credits: readonly DaybookCredit[]) {
  const days = new Map<string, bigint>();
  for (const row of credits) {
    if (row.category === "srCr")
      days.set(row.date, (days.get(row.date) ?? 0n) + cents(row.creditAmount));
  }
  return Object.fromEntries(
    [...days].sort(([a], [b]) => a.localeCompare(b)).map(([day, amount]) => [day, decimal(amount)]),
  );
}

/** Same SR/CR days? (stored JSON vs. the new capture; null = stored before dates were kept). */
function sameSrCrDays(saved: unknown, next: Record<string, string>) {
  if (saved == null || typeof saved !== "object") return false;
  const a = Object.entries(saved as Record<string, unknown>).map(([d, v]) => [d, Number(v).toFixed(2)]).sort(([x], [y]) => String(x).localeCompare(String(y)));
  const b = Object.entries(next).map(([d, v]) => [d, Number(v).toFixed(2)]).sort(([x], [y]) => x.localeCompare(y));
  return JSON.stringify(a) === JSON.stringify(b);
}

export async function publishDaybook(db: Tx, capture: Capture) {
  await lockMonth(db, capture.month);
  const scope = await resolveDaybookCapture(db, capture);
  const prior = await db.tallyDaybookDealerMonth.findMany({ where: { monthKey: capture.month } });
  const priorById = new Map(prior.map((row) => [row.dealerId, row]));
  const holds = new Set(scope.unmatched.flatMap((row) => row.candidateIds));
  const heldPrevious: string[] = [];
  for (const row of prior) {
    // A former ledger that no longer resolves could still contain this dealer's payments.
    if (row.ledgerNames.some((name) => !scope.uniqueDealer(name))) holds.add(row.dealerId);
  }
  const recoveryRows: Prisma.Sql[] = [];
  const coverageRows: Prisma.Sql[] = [];
  const recoveryIssues: { dealerName: string; issue: string }[] = [];
  let changedRows = 0;
  let matchedDealers = 0;
  for (const dealerId of new Set([...scope.matches.keys(), ...priorById.keys()])) {
    const match = scope.matches.get(dealerId);
    const previous = priorById.get(dealerId);
    if (holds.has(dealerId)) {
      if (previous) heldPrevious.push(...previous.ledgerNames);
      continue;
    }
    const ledgerNames = [
      ...new Set([
        ...(match?.ledgers ?? []),
        ...(previous?.ledgerNames.filter((name) => scope.uniqueDealer(name)?.id === dealerId) ??
          []),
      ]),
    ].sort();
    const credits = match?.credits ?? [];
    const totals = creditTotals(credits);
    const days = dailyReceipts(credits);
    const srCrDays = dailySrCr(credits);
    const { plan, saved, issue } = scope.recoveryFor(dealerId);
    const recoveryPlanId = plan?.id ?? previous?.recoveryPlanId ?? null;
    coverageRows.push(Prisma.sql`(${capture.month}, ${dealerId}, ${capture.throughDate},
      ARRAY[${Prisma.join(ledgerNames.length ? ledgerNames : [null])}]::text[],
      ${JSON.stringify(days)}::jsonb, ${recoveryPlanId},
      ${totals.liveRecovery}::decimal, ${totals.srCr}::decimal)`);
    if (match) matchedDealers++;
    if (!plan) {
      if (match) recoveryIssues.push({ dealerName: match.dealerName, issue });
      continue;
    }
    if (
      saved &&
      saved.liveRecovery.toFixed(2) === totals.liveRecovery &&
      saved.srCr.toFixed(2) === totals.srCr &&
      sameSrCrDays(saved.srCrDays, srCrDays)
    )
      continue;
    if (!saved && !credits.length) continue;
    recoveryRows.push(Prisma.sql`(${randomUUID()}, ${plan.id}, ${dealerId},
      ${totals.liveRecovery}::decimal, ${totals.srCr}::decimal, ${JSON.stringify(srCrDays)}::jsonb)`);
  }
  for (let i = 0; i < coverageRows.length; i += 250) {
    await db.$executeRaw`
      INSERT INTO "TallyDaybookDealerMonth" ("monthKey", "dealerId", "throughDate", "ledgerNames", "receiptDays", "recoveryPlanId", "liveRecovery", "srCr")
      SELECT m, d, t, array_remove(l, NULL), r, p, live, cr FROM (VALUES ${Prisma.join(coverageRows.slice(i, i + 250))}) AS src(m,d,t,l,r,p,live,cr)
      ON CONFLICT ("monthKey", "dealerId") DO UPDATE SET
        "throughDate" = EXCLUDED."throughDate", "ledgerNames" = EXCLUDED."ledgerNames",
        "receiptDays" = EXCLUDED."receiptDays", "recoveryPlanId" = EXCLUDED."recoveryPlanId",
        "liveRecovery" = EXCLUDED."liveRecovery", "srCr" = EXCLUDED."srCr"
      WHERE ("TallyDaybookDealerMonth"."throughDate", "TallyDaybookDealerMonth"."ledgerNames",
             "TallyDaybookDealerMonth"."receiptDays", "TallyDaybookDealerMonth"."recoveryPlanId",
             "TallyDaybookDealerMonth"."liveRecovery", "TallyDaybookDealerMonth"."srCr")
        IS DISTINCT FROM (EXCLUDED."throughDate", EXCLUDED."ledgerNames", EXCLUDED."receiptDays", EXCLUDED."recoveryPlanId",
                          EXCLUDED."liveRecovery", EXCLUDED."srCr")`;
  }
  for (let i = 0; i < recoveryRows.length; i += 250) {
    changedRows += await db.$executeRaw`
      INSERT INTO "RecoveryPlanDealer" ("id", "recoveryPlanId", "dealerId", "liveRecovery", "srCr", "srCrDays")
      VALUES ${Prisma.join(recoveryRows.slice(i, i + 250))}
      ON CONFLICT ("recoveryPlanId", "dealerId") DO UPDATE
      SET "liveRecovery" = EXCLUDED."liveRecovery", "srCr" = EXCLUDED."srCr", "srCrDays" = EXCLUDED."srCrDays"
      WHERE ("RecoveryPlanDealer"."liveRecovery", "RecoveryPlanDealer"."srCr", "RecoveryPlanDealer"."srCrDays")
        IS DISTINCT FROM (EXCLUDED."liveRecovery", EXCLUDED."srCr", EXCLUDED."srCrDays")`;
  }
  return {
    ...creditTotals(capture.credits),
    excluded: capture.excluded,
    excludedVouchers: scope.excludedVouchers,
    coverage: capture.coverage,
    dealerRows: scope.dealerRows.map((row) =>
      holds.has(row.key)
        ? {
            ...row,
            status: "Prior figures kept",
            reason: "Resolve the dealer links before these figures can update Recovery.",
          }
        : row,
    ),
    changedRows,
    matchedDealers,
    unmatched: scope.unmatched.map(({ candidateIds: _ids, ...row }) => row),
    excludedAccounts: scope.excludedAccounts,
    recoveryIssues,
    heldPrevious: [...new Set(heldPrevious)],
    ...(capture.productCapture
      ? {
          _daybookProducts: {
            observedAt: capture.observedAt,
            capture: capture.productCapture,
          },
        }
      : {}),
  };
}

const identity = {
  jobId: z.string().uuid(),
  leaseToken: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
};
const agentInput = z.discriminatedUnion("action", [
  z.object({ action: z.literal("claim"), requestId: z.string().uuid() }).strict(),
  z.object({ action: z.literal("begin"), ...identity, manifest: daybookUploadManifest }).strict(),
  z.object({ action: z.literal("chunk"), ...identity, ...daybookUploadChunk }).strict(),
  z
    .object({
      action: z.literal("complete"),
      ...identity,
      capture: z.unknown().optional(),
      uploadHash: daybookUploadHash.optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("fail"),
      ...identity,
      code: z.string().regex(/^[A-Z_]{1,80}$/),
      details: daybookDiagnosticsSchema.optional(),
    })
    .strict(),
]);

export async function daybookAgent(req: Request, raw: unknown) {
  assertDaybookEnabled();
  const input = agentInput.parse(raw);
  const auth = await authenticateConnector(req);
  // Set once a capture is accepted. Written after the Daybook itself is safely stored, so a problem with
  // the ledger's copy can never hold back or undo Recovery's figures.
  let ledger: DaybookLedgerRead | undefined;
  const reply = await prisma.$transaction(
    async (db) => {
      const connection = await lockConnector(db, auth.agentId, auth.presented);
      const connectionId = connection.id;
      const now = new Date();
      const today = indiaDay(now);
      if (input.action === "claim") {
        await expireUploads(db, connectionId, now);
        let job = await db.tallyDaybookJob.findUnique({
          where: { connectionId_claimRequestId: { connectionId, claimRequestId: input.requestId } },
        });
        if (job && job.status !== "RUNNING") return { job: null };
        if (!job) {
          if (await db.tallyDaybookJob.findFirst({ where: { connectionId, status: "RUNNING" } }))
            return { job: null };
          const month = today.slice(0, 7);
          const current = await db.tallyDaybookJob.findFirst({
            where: { connectionId, monthKey: month, ledgerOnly: false },
            orderBy: { createdAt: "desc" },
          });
          if (
            month >= firstTallyMonth(today) &&
            month <= tallyYear(today).to.slice(0, 7) &&
            current?.status !== "QUEUED" &&
            (!current || +now - +(current.completedAt ?? current.startedAt ?? current.createdAt) >= REFRESH_INTERVAL)
          ) {
            job = await db.tallyDaybookJob.create({
              data: { connectionId, ...salesPeriod(month, today) },
            });
          } else {
            const resting = await closedMonthResting(db, connectionId, now);
            job = await db.tallyDaybookJob.findFirst({
              where: { connectionId, status: "QUEUED", ...(resting && { ledgerOnly: false }) },
              orderBy: [{ createdAt: "asc" }, { id: "asc" }],
            });
            if (!job && !resting) job = await nextLedgerDaybookJob(db, connectionId, today, now);
          }
          if (!job) return { job: null };
        }
        const leaseToken = randomBytes(32).toString("base64url");
        if (job.status === "QUEUED") {
          job = await db.tallyDaybookJob.update({
            where: { id: job.id },
            data: {
              ...salesPeriod(job.monthKey, today),
              status: "RUNNING",
              startedAt: now,
              claimRequestId: input.requestId,
              leaseHash: hashSales(leaseToken),
              leaseExpiresAt: new Date(+now + LEASE_DURATION),
            },
          });
        } else {
          await db.tallyDaybookJob.update({
            where: { id: job.id },
            data: { leaseHash: hashSales(leaseToken) },
          });
        }
        return {
          job: {
            id: job.id,
            leaseToken,
            operation: "daybook.sync.v1",
            companyName: connection.companyName,
            anchorName: connection.anchorName,
            anchorGuid: connection.anchorGuid,
            monthKey: job.monthKey,
            fromDate: job.fromDate,
            throughDate: job.throughDate,
          },
        };
      }
      const job = await db.tallyDaybookJob.findUnique({ where: { id: input.jobId } });
      if (
        !job ||
        job.connectionId !== connectionId ||
        !job.leaseHash ||
        !timingSafeEqual(Buffer.from(job.leaseHash), Buffer.from(hashSales(input.leaseToken)))
      )
        throw new ApiError(409, "Daybook attempt is no longer active.");
      if (input.action === "complete") {
        const hasCapture = "capture" in input;
        const hasHash = "uploadHash" in input;
        if (hasCapture === hasHash)
          throw new ApiError(422, "Supply exactly one Daybook capture or batch completion hash.");
      }
      // The immutable manifest identifies the encrypted outbox. A lost acknowledgement
      // may replay begin/complete even after publication and batch cleanup.
      if (input.action === "begin" || input.action === "chunk") {
        const manifest = daybookUploadManifest.safeParse(job.manifest);
        if (job.status === "SUCCEEDED" || job.status === LEDGER_READ || job.status === "FAILED") {
          if (
            manifest.success &&
            input.action === "begin" &&
            JSON.stringify(manifest.data) === JSON.stringify(input.manifest) &&
            job.resultHash === manifest.data.sha256
          )
            return job.status !== "FAILED"
              ? { ok: true, duplicate: true }
              : { ok: true, rejected: true };
          throw new ApiError(409, "Daybook attempt is no longer active.");
        }
        if (job.status !== "RUNNING" || !job.leaseExpiresAt || job.leaseExpiresAt <= now)
          throw new ApiError(409, "Daybook lease expired.");
        if (input.action === "begin") {
          if (
            job.manifest &&
            (!manifest.success || JSON.stringify(manifest.data) !== JSON.stringify(input.manifest))
          )
            throw new ApiError(409, "Daybook upload manifest changed.");
          await db.tallyDaybookJob.update({
            where: { id: job.id },
            data: {
              manifest: input.manifest,
              leaseExpiresAt: new Date(+now + LEASE_DURATION),
            },
          });
          return { ok: true };
        }
        if (!manifest.success) throw new ApiError(422, "Begin the Daybook batch upload first.");
        const expected =
          input.sequence === manifest.data.chunks - 1
            ? manifest.data.bytes - input.sequence * DAYBOOK_CHUNK_BYTES
            : DAYBOOK_CHUNK_BYTES;
        if (
          input.sequence >= manifest.data.chunks ||
          input.data.length !== expected ||
          hashSales(input.data) !== input.hash
        )
          throw new ApiError(422, "Daybook batch length or checksum does not match.");
        const existing = await db.tallyDaybookChunk.findUnique({
          where: { jobId_sequence: { jobId: job.id, sequence: input.sequence } },
        });
        if (existing && (existing.hash !== input.hash || existing.data !== input.data))
          throw new ApiError(409, "Daybook batch content changed.");
        if (!existing)
          await db.tallyDaybookChunk.create({
            data: { jobId: job.id, sequence: input.sequence, hash: input.hash, data: input.data },
          });
        await db.tallyDaybookJob.update({
          where: { id: job.id },
          data: { leaseExpiresAt: new Date(+now + LEASE_DURATION) },
        });
        return { ok: true, ...(existing ? { duplicate: true } : {}) };
      }
      const resultHash =
        input.action === "complete"
          ? (input.uploadHash ?? hashSales(JSON.stringify(input.capture ?? null)))
          : hashSales(JSON.stringify({ code: input.code, details: input.details ?? null }));
      if (job.resultHash === resultHash) {
        if (job.status === "SUCCEEDED" || job.status === LEDGER_READ) return { ok: true, duplicate: true };
        if (job.status === "FAILED") return { ok: true, rejected: true };
      }
      if (job.status !== "RUNNING" || !job.leaseExpiresAt || job.leaseExpiresAt <= now)
        throw new ApiError(409, "Daybook lease expired.");
      const fail = async (error: string, summary?: Prisma.InputJsonValue) => {
        await db.tallyDaybookChunk.deleteMany({ where: { jobId: job.id } });
        await db.tallyDaybookJob.update({
          where: { id: job.id },
          data: {
            status: "FAILED",
            completedAt: new Date(),
            error,
            resultHash,
            ...(summary ? { summary } : {}),
          },
        });
        return input.action === "complete" ? { ok: true, rejected: true } : { ok: true };
      };
      if (input.action === "fail") {
        const details = input.details;
        if (
          details &&
          (details.month !== job.monthKey ||
            (details.companyName !== undefined && details.companyName !== connection.companyName) ||
            details.fromDate < job.fromDate ||
            details.throughDate > job.throughDate ||
            details.fromDate > details.throughDate)
        )
          throw new ApiError(422, "Daybook error details do not match this request.");
        return fail(input.code, details ? { diagnostics: details } : undefined);
      }
      let rawCapture = input.capture;
      if (input.uploadHash) {
        const manifest = daybookUploadManifest.safeParse(job.manifest);
        if (!manifest.success || manifest.data.sha256 !== input.uploadHash)
          throw new ApiError(409, "Daybook completion does not match its upload manifest.");
        const chunks = await db.tallyDaybookChunk.findMany({
          where: { jobId: job.id },
          orderBy: { sequence: "asc" },
        });
        if (
          chunks.length !== manifest.data.chunks ||
          chunks.some((chunk, i) => chunk.sequence !== i)
        )
          throw new ApiError(422, "Daybook batches are incomplete. Retry the upload.");
        const text = chunks.map((chunk) => chunk.data).join("");
        if (text.length !== manifest.data.bytes || hashSales(text) !== manifest.data.sha256)
          return fail("DAYBOOK_UPLOAD_CHECKSUM_MISMATCH");
        try {
          rawCapture = JSON.parse(text);
        } catch {
          return fail("DAYBOOK_CAPTURE_REJECTED");
        }
      } else if (job.manifest) {
        throw new ApiError(409, "Complete the staged Daybook upload using its manifest hash.");
      }
      let capture: Capture;
      try {
        capture = validateDaybookCapture(rawCapture, connection, today);
        const observed = Date.parse(capture.observedAt);
        if (
          !capture.completeMonth ||
          capture.month !== job.monthKey ||
          capture.throughDate !== job.throughDate ||
          !job.startedAt ||
          observed < +job.startedAt - 120000 ||
          observed > +now + 120000
        ) {
          return fail("DAYBOOK_SCOPE_CHANGED");
        }
      } catch {
        return fail("DAYBOOK_CAPTURE_REJECTED");
      }
      const entries = (rawCapture as { ledgerCapture?: unknown }).ledgerCapture;
      if (entries !== undefined)
        ledger = {
          jobId: job.id, connectionId, anchorGuid: connection.anchorGuid, monthKey: job.monthKey,
          fromDate: job.fromDate, throughDate: job.throughDate, observedAt: capture.observedAt, ledger: entries,
        };
      if (job.ledgerOnly) {
        if (!ledger) return fail("LEDGER_ENTRIES_MISSING");
        await db.tallyDaybookJob.update({
          where: { id: job.id },
          data: { status: LEDGER_READ, resultHash, completedAt: new Date() },
        });
        await db.tallyDaybookChunk.deleteMany({ where: { jobId: job.id } });
        return { ok: true };
      }
      if (capture.review.length)
        return fail("DAYBOOK_VOUCHERS_NEED_REVIEW", { review: capture.review });
      const summary = await publishDaybook(db, capture);
      await db.tallyDaybookJob.update({
        where: { id: job.id },
        data: { status: "SUCCEEDED", resultHash, summary, completedAt: new Date() },
      });
      await db.tallyDaybookChunk.deleteMany({ where: { jobId: job.id } });
      return { ok: true };
    },
    { timeout: 45000, maxWait: 10000 },
  );
  if (ledger) {
    try {
      await publishDaybookLedger(ledger);
    } catch (error) {
      const message = (error as Error).message.slice(0, 500);
      console.warn("[tally-ledger] month not stored", ledger.monthKey, message);
      const failed = await prisma.tallyDaybookJob.updateMany({
        where: { id: ledger.jobId, ledgerOnly: true },
        data: { status: "FAILED", error: /^[A-Z_]{1,80}$/.test(message) ? message : "LEDGER_ENTRIES_REJECTED" },
      });
      if (failed.count) return { ok: true, rejected: true };
    }
  }
  return reply;
}
