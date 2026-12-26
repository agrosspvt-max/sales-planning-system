import "server-only";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { prisma } from "@/lib/prisma";
import type { AuthContext } from "@/lib/http";
import { agent, requestRefresh } from "@/features/tally/service.server";
import { daybookAgent, requestDaybookRangeRefresh } from "@/features/tally/daybook.server";
import { requestSalesRefresh, salesAgent } from "@/features/tally/sales.server";
import { ledgerAgent } from "@/features/ledger/agent.server";
import { DAYBOOK_CHUNK_BYTES } from "@/features/tally/daybook-upload";
import { processPendingLastPaymentJobs } from "@/features/historical-daybook/service.server";
import { indiaDay } from "@/features/tally/billwise";
import { assertTestingWorkspace, TESTING_KEY } from "../access.server";
import { ANCHOR, type Book } from "./book";
import { daybookPayload, ledgerPayload, outstandingPayload, salesPayload } from "./payloads";

/**
 * Stands in for the office connector. It calls the same functions the connector's requests reach, inside this
 * server, with figures from the saved dummy book: nothing here opens a network connection, so no real Tally can
 * ever be involved. The site's own checks, matching and publishing run unchanged.
 */
const BOOK_KEY = `${TESTING_KEY}tally.book`;
export async function loadBook(): Promise<Book> {
  const row = await prisma.systemSetting.findUnique({ where: { key: BOOK_KEY }, select: { value: true } });
  if (!row) throw new Error("The dummy Tally company has not been generated yet.");
  return JSON.parse(row.value) as Book;
}
export async function saveBook(book: Book) {
  const value = JSON.stringify(book);
  await prisma.systemSetting.upsert({ where: { key: BOOK_KEY }, update: { value }, create: { key: BOOK_KEY, value } });
}

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
type Call = (req: Request, raw: unknown) => Promise<unknown>;
interface Job { id: string; leaseToken: string; companyName: string; monthKey: string; fromDate: string; throughDate: string; asOf: string; aliases: { name: string }[]; names: string[] }

export const tallyCompany = (yearStart: string) => `Test Agro Company (${yearStart.slice(0, 4)}-${String(+yearStart.slice(2, 4) + 1).padStart(2, "0")})`;

/** A fresh credential for every run, so none is ever stored in a readable form. */
async function connect(yearStart: string, adminId: string) {
  const token = randomBytes(32).toString("base64url"), companyName = tallyCompany(yearStart);
  const access = { credentialHash: sha(token), authorizedById: adminId, enabled: true, requestCount: 0, anchorName: ANCHOR.name, anchorGuid: ANCHOR.guid };
  const row = await prisma.tallyConnection.upsert({ where: { companyName }, update: access, create: { companyName, ...access } });
  await prisma.tallyLedgerGate.updateMany({ where: { connectionId: row.id }, data: { requestCount: 0 } });
  const headers = { "x-agent-id": row.id, authorization: `Bearer ${token}` };
  return { id: row.id, request: () => new Request("https://testing.invalid/connector", { headers }) };
}

export interface SyncOptions {
  admin: AuthContext; yearStart: string; months: string[];
  /** Read outstanding and ledger balances as well. */
  balances?: boolean;
  /** These months' first attempt fails, as when Tally was closed at the office. */
  failFirst?: string[];
}
export interface SyncResult { daybook: number; sales: number; outstanding: number; ledgers: number; failed: number; problems: string[] }

export async function syncTally(book: Book, options: SyncOptions): Promise<SyncResult> {
  await assertTestingWorkspace();
  const link = await connect(options.yearStart, options.admin.userId);
  const result: SyncResult = { daybook: 0, sales: 0, outstanding: 0, ledgers: 0, failed: 0, problems: [] };

  const claim = async (call: Call, withId = true) => ((await call(link.request(), { action: "claim", ...(withId ? { requestId: randomUUID() } : {}) })) as { job: Job | null }).job;
  const upload = async (call: Call, job: Job, payload: unknown, size: number, byHash: boolean) => {
    const body = JSON.stringify(payload), ids = { jobId: job.id, leaseToken: job.leaseToken }, chunks = Math.ceil(body.length / size);
    await call(link.request(), { action: "begin", ...ids, manifest: { chunks, bytes: body.length, sha256: sha(body) } });
    for (let i = 0; i < chunks; i++) { const data = body.slice(i * size, (i + 1) * size); await call(link.request(), { action: "chunk", ...ids, sequence: i, hash: sha(data), data }); }
    const reply = (await call(link.request(), { action: "complete", ...ids, ...(byHash ? { uploadHash: sha(body) } : {}) })) as { rejected?: boolean };
    if (reply.rejected) result.problems.push(`${job.monthKey ?? "balances"}: not accepted`);
    return !reply.rejected;
  };
  const period = (job: Job) => ({ companyName: job.companyName, monthKey: job.monthKey, fromDate: job.fromDate, throughDate: job.throughDate, observedAt: new Date().toISOString() });
  const failFirst = { daybook: new Set(options.failFirst), sales: new Set(options.failFirst) };
  const failed = async (call: Call, job: Job) => { await call(link.request(), { action: "fail", jobId: job.id, leaseToken: job.leaseToken, code: "TALLY_REQUEST_TIMEOUT" }); result.failed++; };

  const [from, to] = [options.months[0]!, options.months.at(-1)!];
  await requestDaybookRangeRefresh(options.admin, from, to);
  for (let job = await claim(daybookAgent); job; job = await claim(daybookAgent)) {
    if (failFirst.daybook.delete(job.monthKey)) { await failed(daybookAgent, job); await requestDaybookRangeRefresh(options.admin, job.monthKey, job.monthKey); continue; }
    if (await upload(daybookAgent, job, daybookPayload(book, period(job)), DAYBOOK_CHUNK_BYTES, true)) result.daybook++;
  }
  await requestSalesRefresh(options.admin, from, to);
  for (let job = await claim(salesAgent); job; job = await claim(salesAgent)) {
    if (failFirst.sales.delete(job.monthKey)) { await failed(salesAgent, job); await requestSalesRefresh(options.admin, job.monthKey); continue; }
    if (await upload(salesAgent, job, salesPayload(book, period(job)), 32_768, false)) result.sales++;
  }
  if (options.balances) {
    await requestRefresh();
    const job = await claim(agent, false);
    if (job && (await upload(agent, job, outstandingPayload(book, job.aliases.map((a) => a.name), job.companyName, job.asOf, new Date().toISOString()), 32_768, false))) result.outstanding++;
    for (let next = await claim(ledgerAgent); next; next = await claim(ledgerAgent)) {
      const wanted = new Set(next.names), all = (next as Job & { all?: boolean }).all;
      const payload = ledgerPayload(book, next.companyName, next.fromDate, next.asOf, new Date().toISOString());
      if (!all) payload.balances = payload.balances.filter((b) => wanted.has(b.name));
      if (!(await upload(ledgerAgent, next, payload, DAYBOOK_CHUNK_BYTES, true))) break;
      result.ledgers++;
    }
  }
  // Last Payment follows from the receipts just stored.
  for (let i = 0; i < 20; i++) if (!(await processPendingLastPaymentJobs({ limit: 10 })).some((j) => j.status === "DONE")) break;
  return result;
}
export const today = () => indiaDay();
