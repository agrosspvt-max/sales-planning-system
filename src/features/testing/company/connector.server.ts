import "server-only";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { prisma } from "@/lib/prisma";
import type { AuthContext } from "@/lib/http";
import { agent, requestRefresh } from "@/features/tally/service.server";
import { daybookAgent, requestDaybookRangeRefresh } from "@/features/tally/daybook.server";
import { requestSalesRefresh, salesAgent } from "@/features/tally/sales.server";
import { dealerAuditAgent } from "@/features/tally/dealer-audit.server";
import { ledgerAgent } from "@/features/ledger/agent.server";
import { DAYBOOK_CHUNK_BYTES } from "@/features/tally/daybook-upload";
import { processPendingLastPaymentJobs } from "@/features/historical-daybook/service.server";
import { indiaDay } from "@/features/tally/billwise";
import { assertTestingWorkspace, TESTING_KEY } from "../access.server";
import { ANCHOR, type Book } from "./book";
import { daybookPayload, dealerLedgers, ledgerPayload, outstandingPayload, salesPayload } from "./payloads";

/**
 * Stands in for the office connector. It calls the same functions the connector's requests reach, inside this
 * server, with figures from the saved dummy book: nothing here opens a network connection, so no real Tally can
 * ever be involved. The site's own checks, matching and publishing run unchanged, and so do its rules for what is
 * due and when: every quarter of an hour for the present month, other months when somebody presses Refresh.
 */
export const BOOK_KEY = `${TESTING_KEY}tally.book`, OFFICE_KEY = `${TESTING_KEY}tally.office`;
const setting = async (key: string) => (await prisma.systemSetting.findUnique({ where: { key }, select: { value: true } }))?.value ?? null;
export async function loadBook(): Promise<Book> {
  const saved = await setting(BOOK_KEY);
  if (!saved) throw new Error("The dummy Tally company has not been generated yet.");
  return JSON.parse(saved) as Book;
}
export async function saveBook(book: Book) {
  const value = JSON.stringify(book);
  await prisma.systemSetting.upsert({ where: { key: BOOK_KEY }, update: { value }, create: { key: BOOK_KEY, value } });
}

/** What goes wrong at the simulated office, until it is changed. */
export const TROUBLES = ["WORKING", "CLOSED", "SLOW", "WRONG_COMPANY", "REFUSED", "CUT_OFF", "OFFLINE"] as const;
export type Condition = (typeof TROUBLES)[number];
/** The codes the real connector reports for the same things. */
const CODE: Partial<Record<Condition, string>> = { CLOSED: "TALLY_CONNECT_FAILED", SLOW: "TALLY_REQUEST_TIMEOUT", WRONG_COMPANY: "LEDGER_IDENTITY_MISMATCH" };
export const officeCondition = async (): Promise<Condition> => { const saved = await setting(OFFICE_KEY); return TROUBLES.find((x) => x === saved) ?? "WORKING"; };

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
interface Job { id: string; leaseToken: string; companyName: string; monthKey: string; fromDate: string; throughDate: string; asOf: string; aliases: { name: string }[]; names: string[]; all: boolean }
type Call = (req: Request, raw: unknown) => Promise<unknown>;

export const tallyCompany = (yearStart: string) => `Test Agro Company (${yearStart.slice(0, 4)}-${String(+yearStart.slice(2, 4) + 1).padStart(2, "0")})`;

/**
 * One connection for the whole life of the dummy company, renamed when a new financial year begins, so the figures of
 * earlier years stay where they are. A fresh credential for every run, so none is ever stored in a readable form.
 */
async function connect(yearStart: string, adminId: string) {
  const token = randomBytes(32).toString("base64url"), companyName = tallyCompany(yearStart);
  const access = { companyName, credentialHash: sha(token), authorizedById: adminId, enabled: true, requestCount: 0, anchorName: ANCHOR.name, anchorGuid: ANCHOR.guid };
  const known = await prisma.tallyConnection.findFirst({ where: { anchorGuid: ANCHOR.guid }, select: { id: true } });
  const row = known ? await prisma.tallyConnection.update({ where: { id: known.id }, data: access }) : await prisma.tallyConnection.create({ data: access });
  await prisma.tallyLedgerGate.updateMany({ where: { connectionId: row.id }, data: { requestCount: 0 } });
  const headers = { "x-agent-id": row.id, authorization: `Bearer ${token}` };
  return { id: row.id, request: () => new Request("https://testing.invalid/connector", { headers }) };
}
type Link = Awaited<ReturnType<typeof connect>>;

const period = (job: Job) => ({ companyName: job.companyName, monthKey: job.monthKey, fromDate: job.fromDate, throughDate: job.throughDate, observedAt: new Date().toISOString() });
const CHANNELS = {
  outstanding: { call: agent as Call, plainClaim: true, size: 32_768, byHash: false, read: (book: Book, job: Job) => outstandingPayload(book, job.aliases.map((a) => a.name), job.companyName, job.asOf, new Date().toISOString()) },
  daybook: { call: daybookAgent as Call, plainClaim: false, size: DAYBOOK_CHUNK_BYTES, byHash: true, read: (book: Book, job: Job) => daybookPayload(book, period(job)) },
  sales: { call: salesAgent as Call, plainClaim: false, size: 32_768, byHash: false, read: (book: Book, job: Job) => salesPayload(book, period(job)) },
  ledgers: { call: ledgerAgent as Call, plainClaim: false, size: DAYBOOK_CHUNK_BYTES, byHash: true, read: (book: Book, job: Job) => {
    const all = ledgerPayload(book, job.companyName, job.fromDate, job.asOf, new Date().toISOString()), wanted = new Set(job.names);
    return job.all ? all : { ...all, names: all.names.filter((n) => wanted.has(n.name)), balances: all.balances.filter((b) => wanted.has(b.name)) };
  } },
  dealers: { call: dealerAuditAgent as Call, plainClaim: false, size: 0, byHash: false, read: (book: Book) => dealerLedgers(book) },
} as const;
export type Channel = keyof typeof CHANNELS;
export const ALL_CHANNELS = Object.keys(CHANNELS) as Channel[];
export interface Served { channel: Channel; month: string | null; ok: boolean; problem?: string }

/** The real lease is twenty minutes; here a broken-off read is given up after one, so its failure can be seen soon. */
async function giveUpSoon(channel: Channel, id: string, connectionId: string) {
  const data = { leaseExpiresAt: new Date(Date.now() + 60_000) };
  if (channel === "outstanding") await prisma.tallySyncJob.updateMany({ where: { id, status: "RUNNING" }, data });
  if (channel === "daybook") await prisma.tallyDaybookJob.updateMany({ where: { id, status: "RUNNING" }, data });
  if (channel === "sales") await prisma.tallySalesJob.updateMany({ where: { id, status: "RUNNING" }, data });
  if (channel === "ledgers") await prisma.tallyLedgerJob.updateMany({ where: { id, status: "RUNNING" }, data });
  if (channel === "dealers") await prisma.tallyDealerAudit.updateMany({ where: { connectionId, jobId: id }, data });
}

/** Takes one waiting job of a channel and answers it, well or badly. Null when nothing is due there. */
async function serve(link: Link, channel: Channel, book: Book, condition: Condition): Promise<Served | null> {
  const { call, plainClaim, size, byHash, read } = CHANNELS[channel];
  const { job } = (await call(link.request(), { action: "claim", ...(plainClaim ? {} : { requestId: randomUUID() }) })) as { job: Job | null };
  if (!job) return null;
  const ids = { jobId: job.id, leaseToken: job.leaseToken }, month = job.monthKey ?? null;
  const fail = async (code: string): Promise<Served> => { await call(link.request(), { action: "fail", ...ids, code }); return { channel, month, ok: false, problem: code }; };
  if (CODE[condition]) return fail(CODE[condition]);
  const right = read(book, job);
  // Figures that carry another company's name must be turned away by the site's own checks.
  const payload = condition === "REFUSED" ? (Array.isArray(right) ? right.slice(1) : { ...right, companyName: "Some Other Company" }) : right;
  const cut = async (): Promise<Served> => { await giveUpSoon(channel, job.id, link.id); return { channel, month, ok: false, problem: "CONNECTION_LOST" }; };
  if (channel === "dealers") {
    if (condition === "CUT_OFF") return cut();
    const reply = (await call(link.request(), { action: "complete", ...ids, ledgers: payload })) as { rejected?: boolean };
    return { channel, month, ok: !reply.rejected, ...(reply.rejected ? { problem: "REFUSED" } : {}) };
  }
  const body = JSON.stringify(payload), chunks = Math.ceil(body.length / size);
  try {
    await call(link.request(), { action: "begin", ...ids, manifest: { chunks, bytes: body.length, sha256: sha(body) } });
    for (let i = 0; i < chunks; i++) {
      // The line drops half-way: nothing more is said about this job, and the site has to notice by itself.
      if (condition === "CUT_OFF" && i >= Math.floor(chunks / 2)) return cut();
      const data = body.slice(i * size, (i + 1) * size);
      await call(link.request(), { action: "chunk", ...ids, sequence: i, hash: sha(data), data });
    }
    const reply = (await call(link.request(), { action: "complete", ...ids, ...(byHash ? { uploadHash: sha(body) } : {}) })) as { rejected?: boolean };
    return { channel, month, ok: !reply.rejected, ...(reply.rejected ? { problem: "REFUSED" } : {}) };
  } catch (error) {
    // Some channels refuse with an error instead of a reply; the real connector then reports the job as failed.
    if (condition !== "REFUSED") throw error;
    return fail("SNAPSHOT_REJECTED").catch(() => ({ channel, month, ok: false, problem: "REFUSED" }));
  }
}

export interface ServeOptions {
  adminId: string; yearStart: string; book: Book; condition: Condition; channels?: readonly Channel[];
  /** Wraps each job, so one that is cut off is taken back on its own. */
  each?: <T>(work: () => Promise<T>) => Promise<T>;
  /** Stops taking new jobs when it says so; the rest stay queued. */
  enough?: () => boolean;
}
/** What the connector does whenever it looks in: answers everything that is waiting or due, one job after another. */
export async function serveAll({ adminId, yearStart, book, condition, channels = ALL_CHANNELS, each = (work) => work(), enough = () => false }: ServeOptions): Promise<Served[]> {
  await assertTestingWorkspace();
  const link = await connect(yearStart, adminId), served: Served[] = [];
  for (const channel of channels) for (let i = 0; i < 40 && !enough(); i++) {
    // Something unexpected in one report must not keep the others from being read; its request stays waiting.
    const result = await each(() => serve(link, channel, book, condition)).catch((error: unknown): Served => {
      console.error("[testing] simulated connector", channel, error);
      return { channel, month: null, ok: false, problem: error instanceof Error ? error.message.trim().split("\n").at(-1)! : "Unknown error" };
    });
    if (!result) break;
    served.push(result);
    if (!result.ok && !result.month) break;
  }
  // On the real site this work starts right after the reply to the connector.
  if (served.some((s) => s.ok && s.channel === "daybook")) for (let i = 0; i < 20 && (await each(() => processPendingLastPaymentJobs({ limit: 5 }))).some((j) => j.status === "DONE"); i++);
  return served;
}

/** Asks for the present month, or a range of months, exactly as the Refresh buttons do. */
export async function requestEverything(admin: AuthContext, from: string, to: string, balances = true) {
  await requestDaybookRangeRefresh(admin, from, to);
  await requestSalesRefresh(admin, from, to);
  if (balances) await requestRefresh();
}

/** While the dummy company is built: months read in order, one of them after a first attempt that failed. */
export async function syncTally(book: Book, options: { admin: AuthContext; yearStart: string; month: string; last: boolean; failFirst: boolean }) {
  const { admin, yearStart, month, last } = options, common = { adminId: admin.userId, yearStart, book };
  if (!(await prisma.tallyConnection.count())) await connect(yearStart, admin.userId);
  await requestEverything(admin, month, month, last);
  if (options.failFirst) { await serveAll({ ...common, condition: "SLOW", channels: ["daybook", "sales"] }); await requestEverything(admin, month, month, false); }
  const served = await serveAll({ ...common, condition: "WORKING", channels: last ? ALL_CHANNELS : ["daybook", "sales"] });
  const bad = served.filter((s) => !s.ok);
  if (bad.length) throw new Error(`Simulated Tally was not accepted: ${bad.map((s) => `${s.channel} ${s.month ?? ""} ${s.problem}`).join("; ")}`);
}

/** Whether anything is waiting for the connector, or the last look is a quarter of an hour ago. Cheap: asked every few seconds. */
export async function connectorNeeded(): Promise<boolean> {
  const [row] = await prisma.$queryRaw<{ due: boolean }[]>`
    WITH c AS (SELECT "id", "refreshRequestedAt", "lastAttemptAt" FROM "TallyConnection" WHERE "enabled" LIMIT 1), t AS (SELECT CURRENT_TIMESTAMP AT TIME ZONE 'UTC' AS now)
    SELECT EXISTS (SELECT 1 FROM c WHERE "refreshRequestedAt" IS NOT NULL)
      OR EXISTS (SELECT 1 FROM c, t WHERE "lastAttemptAt" IS NULL OR "lastAttemptAt" < t.now - interval '15 minutes')
      OR EXISTS (SELECT 1 FROM "TallyDaybookJob" j, c, t WHERE j."connectionId" = c."id" AND ((j."status" = 'QUEUED' AND NOT j."ledgerOnly") OR (j."status" = 'RUNNING' AND j."leaseExpiresAt" < t.now)))
      OR EXISTS (SELECT 1 FROM "TallySalesJob" j, c, t WHERE j."connectionId" = c."id" AND (j."status" = 'QUEUED' OR (j."status" = 'RUNNING' AND j."leaseExpiresAt" < t.now)))
      OR EXISTS (SELECT 1 FROM "TallyLedgerJob" j, c, t WHERE j."connectionId" = c."id" AND (j."status" = 'QUEUED' OR (j."status" = 'RUNNING' AND j."leaseExpiresAt" < t.now)))
      OR EXISTS (SELECT 1 FROM "TallyDealerAudit" a, c, t WHERE a."connectionId" = c."id" AND a."refreshRequested" AND a."leaseExpiresAt" < t.now) AS due`;
  return !!row?.due;
}
/** The connector's sign of life, shown as Online. A closed office gives none. */
export const signOfLife = () => prisma.tallyConnection.updateMany({ where: { enabled: true, anchorGuid: ANCHOR.guid }, data: { lastSeenAt: new Date() } });
export const today = () => indiaDay();
