/** Synthetic database only. Never accepts an application/Neon URL. */
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createServer as httpServer } from "node:http";
import { createServer as httpsServer } from "node:https";
import { spawn, spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import ts from "typescript";
import * as db from "@prisma/client";
import * as XLSX from "xlsx";
import { z } from "zod";
import { testLoader, TestApiError } from "@/features/dealer-tags/test-loader";
import * as billwise from "./billwise";
import * as changes from "./changes";
import * as sales from "./sales";
import { salesMonths } from "./sales-range";
import { figuresForMode, nbv, isQuantityMode } from "@/lib/calc";
import { dealerSummaryRows } from "@/features/planning/dealer-summary-values";
import { summarizeTerritoryDealers } from "@/features/planning/group-dealer-summary";
import { productCreditSummary } from "@/features/planning/product-credit-summary";
import { dealerFinancialTotals } from "@/features/planning/group-plan-export";
// Production keeps MonthlyEntry.saleQty a whole number: the sync rounds each plan line like the Sales
// Register upload, so the monthly-actual expectations below are the rounded Tally quantities.
const url = process.env.TALLY_DISPOSABLE_TEST_URL;
if (
  !url ||
  new URL(url).hostname !== "localhost" ||
  !new URL(url).searchParams.get("host")?.startsWith("/tmp/tally-test-pg.")
)
  throw Error("Disposable synthetic DB required");
process.env.DATABASE_URL = url;
process.env.TALLY_SYNC_ENABLED = "true";
process.env.TALLY_SALES_SYNC_ENABLED = "true";
process.env.TALLY_EXPECTED_DB_HOST = "localhost";
const prisma = new db.PrismaClient({
  datasources: { db: { url } },
  log: [{ emit: "event", level: "query" }],
});
let planLineInsertQueries = 0,
  monthlyWriteQueries = 0;
let monthlyReadParameters: number[] | null = null;
prisma.$on("query", (event) => {
  if (/INSERT INTO ["\w.]*"PlanLine"/.test(event.query)) planLineInsertQueries++;
  if (/INSERT INTO "MonthlyEntry"/.test(event.query)) monthlyWriteQueries++;
  if (monthlyReadParameters && /SELECT .*FROM "public"\."MonthlyEntry"/.test(event.query))
    monthlyReadParameters.push(JSON.parse(event.params).length);
});
class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
let missingLedgerZeroPolicy = true;
let companyActualsEnabled = false;
let daybookEnabled = false;
const require = createRequire(import.meta.url),
  modules: Record<string, unknown> = {
    "server-only": {},
    "./rollout": {
      daybookSyncEnabled: () => daybookEnabled,
      salesCompanyActualsEnabled: () => companyActualsEnabled,
      salesSyncEnabled: () => process.env.TALLY_SALES_SYNC_ENABLED === "true",
      missingSalesLedgerAsZeroEnabled: () => missingLedgerZeroPolicy,
      SALES_DISABLED_MESSAGE: "Tally Sales sync is not enabled on this site.",
    },
    "@prisma/client": db,
    zod: { z },
    "@/lib/prisma": { prisma },
    "@/lib/http": { ApiError },
    "./billwise": billwise,
    "./changes": changes,
    "./sales": sales,
    "@/lib/audit": { writeAudit: async () => {} },
  };
function load<T>(file: string): T {
  const code = ts.transpileModule(readFileSync(resolve(file), "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText,
    mod = { exports: {} };
  runInNewContext(code, {
    module: mod,
    exports: mod.exports,
    require: (name: string) => modules[name] ?? require(name),
    process,
    console,
    Date,
    Math,
    Set,
    Map,
    Buffer,
    JSON,
    structuredClone,
    URL,
    setImmediate,
  });
  return mod.exports as T;
}
modules["./sales-party-names"] = load("src/features/tally/sales-party-names.ts");
modules["@/features/tally/sales-party-names"] = modules["./sales-party-names"];
modules["./sales-range"] = load("src/features/tally/sales-range.ts");
modules["./sales-month-lock.server"] = load("src/features/tally/sales-month-lock.server.ts");
modules["@/lib/import/workbook"] = {};
modules["@/lib/match-key"] = load("src/lib/match-key.ts");
modules["@/lib/product-merge"] = load("src/lib/product-merge.ts");
modules["@/features/sales-upload/parser"] = load("src/features/sales-upload/parser.ts");
modules["@/lib/product-resolver"] = load("src/lib/product-resolver.ts");
modules["./sales-units"] = load("src/features/tally/sales-units.ts");
modules["@/features/tally/sales-units"] = modules["./sales-units"];
modules["@/lib/sales-reporting-products"] = load("src/lib/sales-reporting-products.ts");
modules["@/lib/sales-reporting-products"] = modules["@/lib/sales-reporting-products"];
modules["./sales-product-review"] = load("src/features/tally/sales-product-review.ts");
modules["@/features/tally/sales-product-review"] = modules["./sales-product-review"];
modules["./recovery-evidence"] = load("src/features/tally/recovery-evidence.ts");
modules["./service.server"] = load("src/features/tally/service.server.ts");
const svc = load<typeof import("./sales.server")>("src/features/tally/sales.server.ts");
const today = billwise.indiaDay(),
  month = today.slice(0, 7),
  prefix = "cb293b57-f31b-464e-b2e1-42d4edb59b7d",
  anchor = prefix + "-00002385";
const actor = {
  userId: "sales-admin",
  username: "sales-admin",
  role: db.Role.SUPER_ADMIN,
  groupId: null,
};
let connectionId = "",
  credential = "";
async function call(body: unknown, otherCredential = credential) {
  return svc.salesAgent(
    new Request("https://test.example/api/tally/sales-agent", {
      method: "POST",
      headers: { "x-agent-id": connectionId, authorization: "Bearer " + otherCredential },
    }),
    body,
  ) as Promise<any>;
}
async function claim() {
  return (await call({ action: "claim", requestId: randomUUID() })).job;
}
function result(
  job: any,
  items: any[] = [
    {
      lineNo: 0,
      stockItemName: "Product 10X1L",
      quantity: "14.400000",
      amount: "1040.00",
      unit: "L",
      actualQty: "14.4 L",
      billedQty: "14.4 L",
      rate: "",
    },
  ],
) {
  return {
    version: "sales.sync.v1",
    companyName: job.companyName,
    monthKey: job.monthKey,
    fromDate: job.fromDate,
    throughDate: job.throughDate,
    observedAt: new Date().toISOString(),
    sourceHash: "a".repeat(64),
    controlMarkerCount: 0,
    anchorGuid: anchor,
    ledgers: [
      { name: "NEW MAURYA BEEJ BHANDAR-SIKRIGANJ UP", guid: anchor },
      { name: "Dealer A", guid: prefix + "-00000002" },
      { name: "Dealer B", guid: prefix + "-00000003" },
    ],
    vouchers: [
      {
        guid: prefix + "-00000001",
        masterId: "1",
        alterId: "1",
        billDate: job.fromDate,
        billNumber: "S1",
        typeName: "CASH SALE-CG",
        family: "Sales",
        partyName: "Dealer A",
        cancelled: false,
        optional: false,
        ledgerEntries: [],
        items,
      },
    ],
  };
}
async function stage(job: any, data: any) {
  const payload = JSON.stringify(data),
    ids = { jobId: job.id, leaseToken: job.leaseToken },
    chunks = Array.from({ length: Math.ceil(payload.length / 32768) }, (_, i) =>
      payload.slice(i * 32768, (i + 1) * 32768),
    );
  await call({
    action: "begin",
    ...ids,
    manifest: { chunks: chunks.length, bytes: payload.length, sha256: sales.hashSales(payload) },
  });
  for (let i = 0; i < chunks.length; i++)
    await call({
      action: "chunk",
      ...ids,
      sequence: i,
      hash: sales.hashSales(chunks[i]),
      data: chunks[i],
    });
  return ids;
}
async function refresh(data: (job: any) => any, monthKey = month) {
  await svc.requestSalesRefresh(actor, monthKey);
  const job = await claim();
  assert.ok(job);
  const ids = await stage(job, data(job));
  await call({ action: "complete", ...ids });
  return { job, ids };
}
async function actual(id = "line-a", m = "sales-month") {
  return prisma.monthlyEntry.findUniqueOrThrow({
    where: { planLineId_seasonMonthId: { planLineId: id, seasonMonthId: m } },
  });
}
async function roundtrip() {
  const directory = mkdtempSync(join(tmpdir(), "sales-https-test-"));
  const cert = join(directory, "cert.pem"),
    key = join(directory, "key.pem");
  assert.equal(
    spawnSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-keyout",
        key,
        "-out",
        cert,
        "-days",
        "1",
        "-subj",
        "/CN=localhost",
        "-addext",
        "subjectAltName=DNS:localhost,IP:127.0.0.1",
      ],
      { stdio: "ignore" },
    ).status,
    0,
  );
  let exports = 0;
  const envelope = (body: string) =>
    `<ENVELOPE><HEADER><STATUS>1</STATUS></HEADER><BODY><DATA><COLLECTION>${body}</COLLECTION></DATA></BODY></ENVELOPE>`;
  const http = httpServer(async (req, res) => {
    const parts: Buffer[] = [];
    for await (const part of req) parts.push(Buffer.from(part));
    const xml = Buffer.concat(parts).toString();
    assert.ok(xml.includes("<TALLYREQUEST>Export</TALLYREQUEST>"));
    exports++;
    let reply = "";
    if (xml.includes('<ID TYPE="Name">'))
      reply = `<ENVELOPE><HEADER><STATUS>1</STATUS></HEADER><BODY><DATA><TALLYMESSAGE><LEDGER NAME="NEW MAURYA BEEJ BHANDAR-SIKRIGANJ UP"><GUID>${anchor}</GUID><PARENT>Test</PARENT><CLOSINGBALANCE>-10.00</CLOSINGBALANCE></LEDGER></TALLYMESSAGE></DATA></BODY></ENVELOPE>`;
    else if (xml.includes("<TYPE>VoucherType</TYPE>"))
      reply = envelope(
        `<VOUCHERTYPE NAME="Sales MP" RESERVEDNAME="Sales"><GUID>${prefix}-00000038</GUID><PARENT>Sales MP</PARENT></VOUCHERTYPE><VOUCHERTYPE NAME="Credit Note" RESERVEDNAME="Credit Note"><GUID>${prefix}-00000036</GUID><PARENT>Credit Note</PARENT></VOUCHERTYPE>`,
      );
    else if (xml.includes("<TYPE>Ledger</TYPE>"))
      reply = envelope(
        `<LEDGER NAME="NEW MAURYA BEEJ BHANDAR-SIKRIGANJ UP"><GUID>${anchor}</GUID></LEDGER><LEDGER NAME="Dealer A"><GUID>${prefix}-00000002</GUID></LEDGER><LEDGER NAME="Dealer B"><GUID>${prefix}-00000003</GUID></LEDGER>`,
      );
    else {
      const monthNames = [
          "Jan",
          "Feb",
          "Mar",
          "Apr",
          "May",
          "Jun",
          "Jul",
          "Aug",
          "Sep",
          "Oct",
          "Nov",
          "Dec",
        ],
        first = `1-${monthNames[+month.slice(5) - 1]}-${month.slice(0, 4)}`;
      const match =
        xml.includes("<CHILDOF>Sales MP</CHILDOF>") && xml.includes('$$Date:"' + first + '"');
      reply = envelope(
        match
          ? `<VOUCHER><GUID>${prefix}-00000001</GUID><MASTERID>1</MASTERID><ALTERID>3</ALTERID><DATE>${month.replace("-", "")}01</DATE><VOUCHERNUMBER>End-to-end bill</VOUCHERNUMBER><VOUCHERTYPENAME>Sales MP</VOUCHERTYPENAME><PARTYLEDGERNAME>Dealer A</PARTYLEDGERNAME><ISCANCELLED>No</ISCANCELLED><ISOPTIONAL>No</ISOPTIONAL><ALLINVENTORYENTRIES.LIST><STOCKITEMNAME>Product 10X1L</STOCKITEMNAME><BILLEDQTY>37.304 Kg = 2.5 case</BILLEDQTY><ACTUALQTY>37.304 Kg</ACTUALQTY><AMOUNT>123.45</AMOUNT><BATCHNAME>&#4; Not Applicable</BATCHNAME></ALLINVENTORYENTRIES.LIST></VOUCHER>`
          : "",
      );
    }
    res.writeHead(200, { "Content-Type": "text/xml" });
    res.end(reply);
  });
  const https = httpsServer(
    { key: readFileSync(key), cert: readFileSync(cert) },
    async (req, res) => {
      try {
        assert.equal(req.url, "/api/tally/sales-agent");
        const parts: Buffer[] = [];
        for await (const part of req) parts.push(Buffer.from(part));
        const request = new Request("https://localhost/api/tally/sales-agent", {
          method: "POST",
          headers: req.headers as Record<string, string>,
          body: Buffer.concat(parts),
        });
        const reply = await svc.salesAgent(
          request,
          await (modules["./service.server"] as typeof import("./service.server")).readBody(
            request,
          ),
        );
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(reply));
      } catch (e) {
        res.writeHead((e as ApiError).status ?? 500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "test request rejected" }));
      }
    },
  );
  try {
    await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
    await new Promise<void>((r) => https.listen(0, "127.0.0.1", r));
    await svc.requestSalesRefresh(actor, month);
    const python = `import os,sys,ssl
sys.path.insert(0,os.environ['CONNECTOR_ROOT'])
import connector as c
from sales_worker import SalesWorker,SalesCloud
config=c.load_config(os.path.join(os.environ['CONNECTOR_ROOT'],'config.example.json'))
config.update(tallyUrl=os.environ['MOCK_TALLY'],cloudUrl=os.environ['MOCK_CLOUD'],agentId=os.environ['AGENT'],stateDir=os.environ['STATE'])
context=ssl.create_default_context(cafile=os.environ['CA'])
cloud=SalesCloud(config,token_reader=lambda:os.environ['TOKEN'],tls_context=context,bypass_reader=lambda:None)
worker=SalesWorker(config,cloud=cloud,protect=lambda x:b'TEST'+x,unprotect=lambda x:x[4:],recover_claim=True)
assert worker.tick()
print('Sales: native curl XML -> Python collector -> verified HTTPS -> PostgreSQL passed')
`;
    await new Promise<void>((resolve, reject) => {
      const child = spawn("python3", ["-B", "-c", python], {
        env: {
          ...process.env,
          CONNECTOR_ROOT: resolvePath("../tally-connector-v1.3/Tally-Office-Connector"),
          MOCK_TALLY: `http://127.0.0.1:${(http.address() as { port: number }).port}/`,
          MOCK_CLOUD: `https://127.0.0.1:${(https.address() as { port: number }).port}`,
          AGENT: connectionId,
          TOKEN: credential,
          STATE: directory,
          CA: cert,
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let text = "";
      child.stdout.on("data", (b) => (text += b));
      child.stderr.on("data", (b) => (text += b));
      child.on("close", (code) =>
        code === 0 ? (console.log(text.trim()), resolve()) : reject(new Error(text)),
      );
    });
    assert.equal((await actual()).saleQty.toString(), "37");
    assert.equal((await actual()).saleValue?.toString(), "123.45");
    assert.ok(exports >= 6);
    assert.equal(await prisma.tallySalesChunk.count(), 0);
  } finally {
    await new Promise<void>((r) => http.close(() => r()));
    await new Promise<void>((r) => https.close(() => r()));
    rmSync(directory, { recursive: true, force: true });
  }
}
const resolvePath = resolve;
async function main() {
  await prisma.$executeRawUnsafe(
    'TRUNCATE "TallyConnection", "User", "Dealer", "Season", "Product" CASCADE',
  );
  await prisma.user.createMany({
    data: [
      {
        id: actor.userId,
        username: actor.username,
        name: "Admin",
        passwordHash: "disabled",
        role: db.Role.SUPER_ADMIN,
      },
      {
        id: "sales-officer",
        username: "sales-officer",
        name: "Officer",
        passwordHash: "disabled",
        role: db.Role.SALES_OFFICER,
      },
    ],
  });
  await prisma.season.create({
    data: { id: "sales-season", name: "Synthetic", year: +today.slice(0, 4) },
  });
  const oldKey = month === "2026-04" ? "2026-04" : "2026-04";
  await prisma.seasonMonth.createMany({
    data: [
      {
        id: "sales-month",
        seasonId: "sales-season",
        name: "Current",
        order: 1,
        calendarYear: +today.slice(0, 4),
        calendarMonth: +today.slice(5, 7),
      },
      {
        id: "sales-old",
        seasonId: "sales-season",
        name: "Historical",
        order: 2,
        calendarYear: 2026,
        calendarMonth: 4,
      },
    ],
  });
  await prisma.seasonPlan.create({
    data: {
      id: "sales-plan",
      seasonId: "sales-season",
      officerId: "sales-officer",
      status: "APPROVED",
      isActiveVersion: true,
    },
  });
  await prisma.product.create({
    data: { id: "sales-product", name: "Product", rate: 100, nbvPercent: "0.5" },
  });
  for (const id of ["a", "b", "held", "noalias"]) {
    await prisma.dealer.create({
      data: { id, name: "Dealer " + id.toUpperCase(), isActive: true, status: "ACTIVE" },
    });
    if (id !== "noalias")
      await prisma.dealerAlias.create({
        data: {
          tallyName: "Dealer " + id.toUpperCase(),
          tallyKey: "dealer" + id,
          systemDealerId: id,
        },
      });
    await prisma.planDealer.create({
      data: { id: "pd-" + id, dealerId: id, seasonPlanId: "sales-plan" },
    });
    await prisma.planLine.create({
      data: { id: "line-" + id, planDealerId: "pd-" + id, productId: "sales-product" },
    });
    await prisma.monthlyEntry.create({
      data: {
        planLineId: "line-" + id,
        seasonMonthId: "sales-month",
        planQty: 77,
        planValue: 999,
        saleQty: 20,
        saleValue: 2000,
      },
    });
  }
  await prisma.monthlyEntry.create({
    data: {
      planLineId: "line-a",
      seasonMonthId: "sales-old",
      planQty: 55,
      saleQty: 999,
      saleValue: 8888,
    },
  });
  await prisma.monthlyEntry.create({
    data: {
      planLineId: "line-noalias",
      seasonMonthId: "sales-old",
      planQty: 44,
      saleQty: 101,
      saleValue: -505,
    },
  });
  const access = await (modules["./service.server"] as typeof import("./service.server")).setup(
    actor,
  );
  connectionId = access.agentId;
  credential = access.token;
  const upload = testLoader({
    "@/lib/prisma": { prisma },
    "@/lib/http": { ApiError: TestApiError },
    "@/lib/audit": { writeAudit: async () => {} },
  })<typeof import("@/features/sales-upload/service.server")>("src/features/sales-upload/service.server.ts");
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ["Group Name", "Particulars", "1-Oct-26", "9-Oct-26"],
    ["", "", "Total", "Sales"],
    ["", "", "Qty", "Value"],
    ["CG", "Dealer A", 9, 900],
    ["", "Product 10X1L", 9, 900],
  ]), "Sales Register");
  const excel = XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }) as Buffer;
  const imported = await upload.commitSalesUpload(actor, excel, "before-first-sync.xlsx", { seasonMonthId: "sales-month" });
  assert.equal(imported.rowsImported, 1);
  assert.equal((await actual()).saleQty, 9);
  assert.equal((await actual()).saleValue?.toString(), "900");
  assert.equal((await actual()).planQty, 77);
  await assert.rejects(
    () => call({ action: "claim", requestId: randomUUID() }, "x".repeat(43)),
    (e: any) => e.status === 401,
  );
  await assert.rejects(
    () => svc.requestSalesRefresh({ ...actor, role: db.Role.SALES_OFFICER }, month),
    (e: any) => e.status === 403,
  );
  const requestId = randomUUID(),
    first = (await call({ action: "claim", requestId })).job,
    resumed = (await call({ action: "claim", requestId })).job;
  assert.ok(
    first.aliases.includes("NEW MAURYA BEEJ BHANDAR-SIKRIGANJ UP"),
    "verified ledger anchor is requested even outside dealer scope",
  );
  assert.equal(first.id, resumed.id);
  assert.notEqual(first.leaseToken, resumed.leaseToken);
  assert.equal(await claim(), null);
  const ids = await stage(resumed, result(resumed));
  await assert.rejects(
    () => call({ action: "complete", jobId: first.id, leaseToken: first.leaseToken }),
    (e: any) => e.status === 409,
  );
  await call({ action: "complete", ...ids });
  assert.equal((await actual()).saleQty.toString(), "14");
  assert.equal((await actual()).saleValue?.toString(), "1040");
  assert.equal((await actual()).planQty, 77);
  assert.equal((await actual()).planValue?.toString(), "999");
  assert.equal(
    (await actual("line-b")).saleQty.toString(),
    "0",
    "verified dealer without bills clears previous actuals",
  );
  assert.equal(
    (await actual("line-held")).saleQty.toString(),
    "0",
    "absent configured Tally ledger clears requested month actuals under test rule",
  );
  assert.equal(
    (await actual("line-a", "sales-old")).saleQty.toString(),
    "999",
    "automatic refresh preserves older month",
  );
  assert.equal(await prisma.tallySalesVoucher.count(), 1);
  assert.equal(await prisma.tallySalesItem.count(), 1);
  assert.equal((await call({ action: "complete", ...ids })).duplicate, true);
  assert.equal(await prisma.tallySalesVoucher.count(), 1);
  assert.equal(
    (await actual("line-noalias")).saleQty.toString(),
    "0",
    "no alias and no exact Tally name clears old quantity",
  );
  assert.equal(
    (await actual("line-noalias")).saleValue?.toString(),
    "0",
    "no alias and no exact Tally name clears old amount",
  );
  assert.equal((await actual("line-noalias")).planQty, 77, "zero rule preserves planning figures");
  assert.equal(
    (await actual("line-noalias", "sales-old")).saleQty.toString(),
    "101",
    "zero rule cannot change another month",
  );
  const initialSnapshot = await prisma.tallySalesSnapshot.findUniqueOrThrow({
    where: { connectionId_monthKey: { connectionId, monthKey: month } },
  });
  const initialSummary = initialSnapshot.summary as any;
  assert.ok(initialSummary.zeroed.some((d: any) => d.name === "Dealer NOALIAS"));
  assert.ok(!initialSummary.held.some((d: any) => d.name === "Dealer NOALIAS"));
  // Missing or malformed ledger coverage must not be interpreted as zero sales.
  await prisma.monthlyEntry.update({
    where: {
      planLineId_seasonMonthId: { planLineId: "line-noalias", seasonMonthId: "sales-month" },
    },
    data: { saleQty: 5, saleValue: 500 },
  });
  await svc.requestSalesRefresh(actor, month);
  const invalidCoverage = await claim();
  const incomplete = result(invalidCoverage);
  incomplete.ledgers = [];
  const incompleteIds = await stage(invalidCoverage, incomplete);
  await assert.rejects(
    () => call({ action: "complete", ...incompleteIds }),
    (e: any) => e.status === 409,
  );
  assert.equal(
    (await actual("line-noalias")).saleValue?.toString(),
    "500",
    "failed ledger export keeps prior values",
  );
  assert.equal(
    (await prisma.tallySalesJob.findUniqueOrThrow({ where: { id: invalidCoverage.id } })).error,
    "SALES_LEDGER_COVERAGE_NOT_VERIFIED",
  );
  // No-alias dealer with an exact Tally ledger name still receives actual sales.
  await refresh((j) => {
    const r = result(j);
    r.ledgers.push({ name: "Dealer NOALIAS", guid: prefix + "-00000005" });
    r.vouchers[0].partyName = "Dealer NOALIAS";
    r.vouchers[0].items[0].quantity = "2.500000";
    r.vouchers[0].items[0].amount = "125.00";
    return r;
  });
  assert.equal((await actual("line-noalias")).saleQty.toString(), "3");
  assert.equal((await actual("line-noalias")).saleValue?.toString(), "125");
  // A missing old alias contributes zero; it cannot erase a readable current alias.
  await prisma.dealerAlias.create({
    data: { tallyName: "Missing old alias", tallyKey: "missingoldalias", systemDealerId: "a" },
  });
  await refresh((j) => result(j));
  assert.equal((await actual()).saleValue?.toString(), "1040");
  await prisma.dealerAlias.deleteMany({ where: { tallyKey: "missingoldalias" } });
  // The legacy preserve policy still applies outside the pinned test Preview.
  missingLedgerZeroPolicy = false;
  await prisma.monthlyEntry.update({
    where: {
      planLineId_seasonMonthId: { planLineId: "line-noalias", seasonMonthId: "sales-month" },
    },
    data: { saleQty: 7, saleValue: 700 },
  });
  await refresh((j) => result(j));
  assert.equal((await actual("line-noalias")).saleValue?.toString(), "700");
  missingLedgerZeroPolicy = true;
  await refresh((j) => result(j));
  assert.equal((await actual("line-noalias")).saleValue?.toString(), "0");
  // Explicit historical request clears that historical month only, including old credit values.
  await refresh((j) => result(j), oldKey);
  assert.equal((await actual("line-noalias", "sales-old")).saleValue?.toString(), "0");
  assert.equal((await actual("line-noalias", "sales-old")).planQty, 44);
  await roundtrip();
  assert.equal(await claim(), null, "automatic refresh not due before 15 minutes");
  {
    // With the Daybook on, Sales follows each Daybook read of the month, or waits 20 minutes for one.
    const [last] = await prisma.tallySalesJob.findMany({ where: { manual: false }, orderBy: { createdAt: "desc" }, take: 1 });
    const ago = (n: number) => new Date(Date.now() - n * 60_000);
    const finished = (n: number) => prisma.tallySalesJob.update({ where: { id: last.id }, data: { completedAt: ago(n) } });
    const dropped = () => prisma.tallySalesJob.deleteMany({ where: { createdAt: { gt: last.createdAt } } });
    await finished(14);
    assert.equal(await claim(), null, "counted from the end of the last read");
    await finished(16);
    daybookEnabled = true;
    assert.equal(await claim(), null, "waits for the Daybook");
    const read = { connectionId: last.connectionId, monthKey: last.monthKey, fromDate: last.fromDate, throughDate: last.throughDate, status: "SUCCEEDED" };
    const old = await prisma.tallyDaybookJob.create({ data: { ...read, completedAt: new Date(+last.createdAt - 1000) } });
    assert.equal(await claim(), null, "a Daybook read Sales has already followed");
    const next = await prisma.tallyDaybookJob.create({ data: { ...read, completedAt: new Date() } });
    assert.ok(await claim(), "right after the Daybook");
    await dropped();
    await prisma.tallyDaybookJob.deleteMany({ where: { id: { in: [old.id, next.id] } } });
    await finished(21);
    assert.ok(await claim(), "and alone when no Daybook read comes");
    await dropped();
    daybookEnabled = false;
    await prisma.tallySalesJob.update({ where: { id: last.id }, data: { completedAt: last.completedAt } });
  }
  await refresh((j) => {
    const r = result(j);
    r.vouchers[0].family = "Credit Note";
    r.vouchers[0].items[0].quantity = "-9.750000";
    r.vouchers[0].items[0].amount = "-120.00";
    return r;
  });
  assert.equal((await actual()).saleQty.toString(), "-10");
  assert.equal((await actual()).saleValue?.toString(), "-120");
  await refresh((j) => {
    const r = result(j);
    r.vouchers[0].items[0].quantity = "0.000000";
    r.vouchers[0].items[0].amount = "1040.00";
    return r;
  });
  assert.equal(
    (await actual()).saleValue?.toString(),
    "1040",
    "zero qty retains value-only adjustments",
  );
  await refresh((j) => {
    const r = result(j);
    r.vouchers[0].items[0].stockItemName = "UNREGISTERED ZETA";
    return r;
  });
  assert.equal(
    (await actual()).saleValue?.toString(),
    "0",
    "a successful month with only unmapped sales replaces stale matched totals",
  );
  await refresh((j) => result(j));
  await refresh((j) => {
    const r = result(j);
    r.vouchers[0].cancelled = true;
    return r;
  });
  assert.equal((await actual()).saleValue?.toString(), "0", "cancelled bill excluded");
  await refresh((j) => {
    const r = result(j);
    r.vouchers = [];
    return r;
  });
  assert.equal((await actual()).saleQty.toString(), "0", "deleted bills replaced, not accumulated");
  await refresh((j) => result(j), oldKey);
  assert.equal(
    (await actual("line-a", "sales-old")).saleQty.toString(),
    "14",
    "historical manual refresh",
  );
  assert.equal(
    (await actual()).saleQty.toString(),
    "0",
    "historical refresh cannot overwrite current month",
  );
  await prisma.product.createMany({
    data: [
      { id: "catalog-tricho", name: "TRICHO", rate: 100, nbvPercent: "0.5" },
      { id: "catalog-open", name: "OPEN", rate: 100, nbvPercent: "0.5" },
      { id: "catalog-liner", name: "LINER (1ACER DOSE)", rate: 100, nbvPercent: "0.5" },
    ],
  });
  // These alternate names have an explicitly confirmed master identity.
  await prisma.product.createMany({ data: [
    { id: "alias-tricho", name: "MAXX TRICHO", rate: 100, nbvPercent: "0.5", isActive: false, mergedIntoId: "catalog-tricho" },
    { id: "alias-open", name: "MAXX OPEN", rate: 100, nbvPercent: "0.5", isActive: false, mergedIntoId: "catalog-open" },
    { id: "alias-liner", name: "LINER", rate: 100, nbvPercent: "0.5", isActive: false, mergedIntoId: "catalog-liner" },
  ] });
  await refresh((j) =>
    result(j, [
      {
        lineNo: 0,
        stockItemName: "MAXX TRICHO 12X1KG",
        quantity: "12.000000",
        amount: "3300.00",
        unit: "Kg",
        actualQty: "12 Kg",
        billedQty: "12 Kg",
        rate: "",
      },
      {
        lineNo: 1,
        stockItemName: "MAXX OPEN 20X500ML",
        quantity: "10.000000",
        amount: "22950.00",
        unit: "L",
        actualQty: "10 L",
        billedQty: "10 L",
        rate: "",
      },
      {
        lineNo: 2,
        stockItemName: "MAXX OPEN 100 X 25ML",
        quantity: "2.500000",
        amount: "8300.00",
        unit: "L",
        actualQty: "2.5 L",
        billedQty: "2.5 L",
        rate: "",
      },
      {
        lineNo: 3,
        stockItemName: "LINER 8X230ML",
        quantity: "1.840000",
        amount: "1000.00",
        unit: "L",
        actualQty: "1.84 L",
        billedQty: "1.84 L",
        rate: "",
      },
    ]),
  );
  const packRows = await prisma.monthlyEntry.findMany({
    where: {
      seasonMonthId: "sales-month",
      planLine: {
        planDealerId: "pd-a",
        productId: { in: ["catalog-tricho", "catalog-open", "catalog-liner"] },
      },
    },
    include: { planLine: true },
  });
  assert.equal(
    packRows.length,
    3,
    "existing catalog products reused; no pack-specific products created",
  );
  assert.equal(
    packRows.find((r) => r.planLine.productId === "catalog-open")?.saleQty.toString(),
    "13",
  );
  assert.equal(
    packRows.find((r) => r.planLine.productId === "catalog-open")?.saleValue?.toString(),
    "31250",
  );
  assert.equal(
    packRows.find((r) => r.planLine.productId === "catalog-tricho")?.saleQty.toString(),
    "12",
  );
  assert.equal(
    packRows.find((r) => r.planLine.productId === "catalog-liner")?.saleQty.toString(),
    "2",
  );
  const packs = await prisma.tallySalesItem.findMany({
    where: { voucher: { snapshot: { monthKey: month } } },
    orderBy: { lineNo: "asc" },
  });
  assert.equal(
    packs[0].stockItemName,
    "MAXX TRICHO 12X1KG",
    "original bill/pack name retained for evidence",
  );
  assert.equal((await actual()).planQty, 77, "pack matching preserves planning figures");
  // A first historical import can add hundreds of previously unplanned product lines.
  // Measure actual SQL: these must be bulk inserts, not one round trip per product.
  const bulkProducts = Array.from({ length: 300 }, (_, i) => ({
    id: "bulk-" + i,
    name:
      "CATALOG " +
      String.fromCharCode(65 + Math.floor(i / 26)) +
      String.fromCharCode(65 + (i % 26)) +
      " PRODUCT",
    rate: 100,
    nbvPercent: "0.5",
  }));
  await prisma.product.createMany({ data: bulkProducts });
  const beforeBulk = planLineInsertQueries;
  const bulkResult = (j: any) => {
    const r = result(j);
    const template = r.vouchers[0].items[0];
    r.vouchers[0].items = bulkProducts.map((p, lineNo) => ({
      ...template,
      lineNo,
      stockItemName: p.name,
    }));
    return r;
  };
  await refresh(bulkResult, oldKey);
  assert.equal(
    planLineInsertQueries - beforeBulk,
    1,
    "300 missing lines require batched SQL, not 300 upserts",
  );
  assert.equal(
    await prisma.planLine.count({
      where: { planDealerId: "pd-a", productId: { startsWith: "bulk-" } },
    }),
    300,
  );
  const oldWriteCount = monthlyWriteQueries;
  await refresh(bulkResult, oldKey);
  assert.equal(
    monthlyWriteQueries,
    oldWriteCount,
    "identical month snapshot must not rewrite unchanged actual rows",
  );
  const bulkSnapshot = await prisma.tallySalesSnapshot.findUniqueOrThrow({
    where: { connectionId_monthKey: { connectionId, monthKey: oldKey } },
  });
  assert.equal(
    await prisma.tallySalesItem.count({ where: { voucher: { snapshotId: bulkSnapshot.id } } }),
    300,
    "bill-wise product evidence is kept even for an unchanged refresh",
  );
  await svc.requestSalesRefresh(actor, month);
  const changed = await claim();
  const staged = await stage(changed, result(changed));
  await prisma.dealerAlias.updateMany({
    where: { systemDealerId: "a" },
    data: { tallyName: "New Dealer Name" },
  });
  await assert.rejects(
    () => call({ action: "complete", ...staged }),
    (e: any) => e.status === 409,
  );
  assert.equal((await actual()).saleValue?.toString(), "0", "scope changes reject atomically");
  assert.equal(
    (await prisma.tallySalesJob.findUniqueOrThrow({ where: { id: changed.id } })).error,
    "SCOPE_CHANGED",
    "scope changes end the job immediately instead of leaving a stuck read",
  );
  // Inclusive range is atomically queued, idempotent while pending, and never combines month snapshots.
  const countBefore = await prisma.tallySalesJob.count();
  await assert.rejects(
    () => svc.requestSalesRefresh(actor, month, "2026-03"),
    (e: any) => e.status === 422,
  );
  assert.equal(await prisma.tallySalesJob.count(), countBefore);
  const range = await svc.requestSalesRefresh(actor, oldKey, month);
  const again = await svc.requestSalesRefresh(actor, oldKey, month);
  assert.equal(range.jobs.length, salesMonths(oldKey, month, today).length);
  assert.deepEqual(JSON.parse(JSON.stringify(again.jobs)), JSON.parse(JSON.stringify(range.jobs)));
  const rangeStatus = await svc.salesRangeStatus(actor, oldKey, month);
  assert.equal(rangeStatus.months.length, range.jobs.length);
  assert.equal(rangeStatus.months[0].job?.status, "QUEUED");
  assert.equal(rangeStatus.months.at(-1)?.job?.status, "QUEUED");
  // Historical queue must not starve the automatic current-month interval.
  await prisma.tallySalesJob.updateMany({
    where: { connectionId, manual: false, monthKey: month },
    data: { createdAt: new Date(Date.now() - 16 * 60000), completedAt: new Date(Date.now() - 16 * 60000) },
  });
  const priority = await claim();
  assert.equal(priority.monthKey, month);
  await call({
    action: "fail",
    jobId: priority.id,
    leaseToken: priority.leaseToken,
    code: "SALES_COLLECTION_REJECTED",
  });
  const historical = await claim();
  assert.equal(historical.monthKey, oldKey);
  await call({
    action: "fail",
    jobId: historical.id,
    leaseToken: historical.leaseToken,
    code: "SALES_COLLECTION_REJECTED",
  });
  await prisma.tallySalesJob.deleteMany({
    where: { connectionId, status: "QUEUED", monthKey: { not: month } },
  });
  // Exercise the real territory query with current assignments and a synced month that
  // has approved, draft, pending, missing-month and missing-season plan cases.
  companyActualsEnabled = true;
  await prisma.tallySalesJob.deleteMany({ where: { connectionId, status: "QUEUED" } });
  const group = await prisma.userGroup.create({ data: { name: "Synthetic Territory" } });
  await prisma.user.update({ where: { id: "sales-officer" }, data: { groupId: group.id } });
  await prisma.monthlyPlan.create({
    data: {
      seasonPlanId: "sales-plan",
      seasonMonthId: "sales-old",
      officerId: "sales-officer",
      status: "APPROVED",
    },
  });
  const testCases = [
    { suffix: "draft", qty: "1.250000", amount: "125.00", status: "DRAFT", seasonal: true },
    {
      suffix: "pending",
      qty: "2.500000",
      amount: "250.00",
      status: "PENDING_ADMIN",
      seasonal: true,
    },
    { suffix: "missing-month", qty: "4.000000", amount: "400.00", status: null, seasonal: true },
    {
      suffix: "missing-seasonal",
      qty: "-0.750000",
      amount: "-75.00",
      status: null,
      seasonal: false,
    },
  ] as const;
  const additions: ((typeof testCases)[number] & { id: string; guid: string })[] = [];
  for (const [index, entry] of testCases.entries()) {
    const id = "territory-" + entry.suffix;
    await prisma.user.create({
      data: {
        id,
        username: id,
        name: id,
        passwordHash: "disabled",
        groupId: group.id,
        role: db.Role.SALES_OFFICER,
      },
    });
    await prisma.dealer.create({ data: { id, name: id, isActive: true, status: "ACTIVE" } });
    await prisma.dealerAssignment.create({
      data: { dealerId: id, officerId: id, effectiveFrom: new Date("2026-04-01") },
    });
    if (entry.seasonal) {
      await prisma.seasonPlan.create({
        data: {
          id,
          seasonId: "sales-season",
          officerId: id,
          status: "DRAFT",
          dealers: { create: { dealerId: id } },
        },
      });
      if (entry.status)
        await prisma.monthlyPlan.create({
          data: {
            seasonPlanId: id,
            seasonMonthId: "sales-old",
            officerId: id,
            status: entry.status,
          },
        });
    }
    additions.push({ ...entry, id, guid: prefix + "-" + String(900 + index).padStart(8, "0") });
  }
  const beforePlans = await prisma.monthlyPlan.count();
  await refresh((job) => {
    const out = result(job);
    const approvedVoucher = { ...out.vouchers[0], partyName: "New Dealer Name" };
    out.ledgers = [
      out.ledgers[0],
      { name: "New Dealer Name", guid: prefix + "-00000002" },
      ...additions.map(({ id, guid }) => ({ name: id, guid })),
    ];
    out.vouchers = [
      approvedVoucher,
      ...additions.map(({ id, guid, qty, amount }) => {
        assert.ok(job.aliases.includes(id), "claim verifies ledgers even without a plan");
        return {
          ...approvedVoucher,
          guid,
          partyName: id,
          family: amount.startsWith("-") ? "Credit Note" : "Sales",
          items: [{ ...approvedVoucher.items[0], quantity: qty, amount }],
        };
      }),
    ];
    return out;
  }, oldKey);
  assert.equal(await prisma.monthlyPlan.count(), beforePlans);
  const actuals = await prisma.tallySalesActual.findMany({
    where: { snapshot: { monthKey: oldKey } },
    select: { dealerId: true, quantity: true },
  });
  assert.equal(actuals.length, 5);
  assert.equal(
    actuals.find((a) => a.dealerId === "territory-missing-seasonal")?.quantity.toString(),
    "-0.75",
  );
  await assert.rejects(
    () => upload.commitSalesUpload(actor, excel, "after-sync.xlsx", { seasonMonthId: "sales-old" }),
    (e: unknown) => e instanceof TestApiError && e.status === 409,
  );
  assert.equal((await actual("line-a", "sales-old")).saleValue?.toString(), "1040");
  assert.equal(await prisma.salesUploadRun.count(), 1);
  console.log("Excel cutover: fallback before Tally publication, then protects covered months: PASS");

  modules["./dealer-credit-adjustments"] = load("src/features/planning/dealer-credit-adjustments.ts");
  modules["./territory-sales"] = load("src/features/planning/territory-sales.ts");
  modules["./group-plan-metrics"] = load("src/features/planning/group-plan-metrics.ts");
  modules["@/features/tally/rollout"] = modules["./rollout"];
  modules["@/lib/open-planning-period"] = load("src/lib/open-planning-period.ts");
  modules["./territory-access"] = load("src/features/planning/territory-access.ts");
  modules["@/features/accounts/permissions"] = {
    isAdministrativeRole: (role: string) => role === "SUPER_ADMIN",
  };
  modules["./season-months"] = load("src/lib/season-months.ts");
  modules["@/lib/season-calendar"] = load("src/lib/season-calendar.ts");
  modules["@/lib/calc"] = { figuresForMode, nbv, isQuantityMode };
  modules["@/features/users/catalogue.server"] = { clearanceMapForGroup: async () => new Map() };
  modules["@/features/products/merge.server"] = {
    loadEffectiveProduct: async () => ({ effId: (id: string) => id, meta: () => null }),
  };
  modules["@/lib/dealer-display-name.server"] = { loadDealerAliasNameMap: async () => new Map() };
  modules["@/lib/dealer-ownership"] = load("src/lib/dealer-ownership.ts");
  modules["@/lib/scope"] = load("src/lib/scope.ts");
  modules["./group-report-period"] = load("src/features/planning/group-report-period.ts");
  modules["./group-plan-source.server"] = load("src/features/planning/group-plan-source.server.ts");
  const territory = load<typeof import("@/features/planning/group-plan.server")>(
    "src/features/planning/group-plan.server.ts",
  );
  const report = async (
    buckets: ("approved" | "draft" | "submitted")[],
    includeUnplanned: boolean,
    view: "month" | "total" | "range" = "month",
    officerId?: string,
    monthIds = ["sales-old"],
  ) =>
    territory.getGroupProductPlan(actor, group.id, "sales-season", {
      buckets,
      includeUnplanned,
      view,
      monthIds,
      officerId,
    });
  const amount = (r: Awaited<ReturnType<typeof report>>) =>
    r.products.reduce((sum, p) => sum + p.actual.amount, 0);
  assert.equal(amount(await report(["approved"], false)), 1040);
  assert.equal(amount(await report([], true)), 700);
  assert.equal(amount(await report(["approved"], true)), 1740);
  assert.equal(
    amount(await report(["approved", "draft", "submitted"], true, "range")),
    1740,
    "draft/pending and Unplanned overlap only once",
  );
  assert.equal(
    amount(await report(["approved"], true, "month", "territory-missing-seasonal")),
    -75,
  );
  const novemberAmount = amount(await report(["approved"], true, "month", undefined, ["sales-month"]));
  const combined = await report(["approved"], true, "total");
  assert.equal(amount(combined), 1740 + novemberAmount);
  assert.equal(
    combined.products.flatMap((p) => p.drawer).reduce((sum, d) => sum + d.periodSales.amount, 0),
    1740 + novemberAmount,
  );
  const dealerReport = async (filter: Parameters<typeof territory.getGroupProductPlan>[3]) => {
    const result = await territory.getGroupProductPlan(actor, group.id, "sales-season", {
      ...filter,
      groupBy: "dealer",
    });
    return summarizeTerritoryDealers(result.dealerProducts ?? [], "", [], result.dealerCredits);
  };
  const dealerApril = await dealerReport({
    buckets: ["approved"], includeUnplanned: true, view: "month", monthIds: [], fromMonthId: "sales-old",
  });
  const dealerA = dealerApril.find((r) => r.dealerId === "a");
  assert.equal(dealerA?.planAmount, 5500);
  assert.equal(dealerA?.planNbv, 2750);
  assert.equal(dealerA?.actualAmount, 1040);
  assert.equal(dealerA?.actualNbv, 520);
  assert.equal(dealerA?.products.find((p) => p.productId === "sales-product")?.productName, "Product");
  assert.equal(dealerA?.products.find((p) => p.productId === "sales-product")?.actualQty, 14.4);
  for (const dealer of dealerApril) {
    assert.equal(dealer.products.reduce((sum, product) => sum + product.actualAmount, 0), dealer.actualAmount);
  }
  assert.equal(dealerApril.reduce((sum, d) => sum + d.actualAmount, 0), 1740);
  const unplannedOnly = await dealerReport({
    buckets: [], includeUnplanned: true, view: "month", monthIds: [], fromMonthId: "",
    officerId: "territory-missing-seasonal",
  });
  assert.equal(unplannedOnly.length, 1);
  assert.equal(unplannedOnly[0].actualAmount, -75);
  assert.equal(unplannedOnly[0].actualNbv, -37.5);
  assert.equal(unplannedOnly[0].planAmount, 0);
  assert.equal(unplannedOnly[0].products[0].actualQty, -0.75);
  const dealerSeason = await dealerReport({
    buckets: ["approved"], includeUnplanned: true, view: "total", monthIds: [],
  });
  const dealerRange = await dealerReport({
    buckets: ["approved"], includeUnplanned: true, view: "range", monthIds: [],
    fromMonthId: "sales-month", toMonthId: "sales-old",
  });
  assert.equal(dealerSeason.find((r) => r.dealerId === "a")?.planAmount, 5500);
  assert.equal(JSON.stringify(dealerSeason), JSON.stringify(dealerRange));
  assert.equal(dealerSeason.reduce((sum, d) => sum + d.actualAmount, 0), 1740 + novemberAmount);
  const filtered = summarizeTerritoryDealers(
    [
      { ...unplannedOnly[0].products[0], nbvPercent: 0.5 },
      { ...unplannedOnly[0].products[0], productId: "other", nbvPercent: 0.25, actualAmount: 25, actualNbv: 6.25 },
    ],
    "half",
    [{ id: "half", name: "Half", nbvPercent: 0.5, notation: null, color: null }],
  );
  assert.equal(filtered[0].actualAmount, -75, "filter products before combining dealer amounts");
  assert.equal(filtered[0].products.length, 1, "drawer sees the same category-filtered products");
  console.log("Territory dealer plans, consistent actuals, month selection, and category filtering: PASS");
  console.log("Territory approval filters, missing-plan capture, returns and deduplication: PASS");

  modules["./group-plan.server"] = territory;
  modules["./group-report-merge"] = load("src/features/planning/group-report-merge.ts");
  modules["./product-plan-views"] = load("src/features/planning/product-plan-views.ts");
  modules["./product-plan-detail"] = load("src/features/planning/product-plan-detail.ts");
  const durationService = load<typeof import("@/features/planning/group-report.server")>("src/features/planning/group-report.server.ts");
  modules["./group-report.server"] = durationService;
  const originalSummaryLine = await prisma.planLine.findUniqueOrThrow({where:{id:"line-a"}});
  try {
    await prisma.planLine.update({where:{id:"line-a"},data:{inputMode:"AMOUNT",inputValue:100,nbvPercentSnapshot:.5}});
    const summaryFilter={buckets:["approved"] as ("approved")[],includeUnplanned:true,view:"month" as const,monthIds:[],fromMonthId:today.slice(0, 7),financialYear:2026,groupBy:"dealer" as const,dealerSummary:true};
    const summaryNovember=await durationService.getGroupReport(actor,group.id,"sales-season",summaryFilter);
    const summaryRow=dealerSummaryRows(summaryNovember.dealerProducts??[],"",[],summaryNovember.dealerCredits,summaryNovember.openingDealerCredits).find(row=>row.dealerId==="a")!;
    assert.equal(summaryNovember.dealerSummaryLayout,"month");
    assert.equal(summaryRow.seasonPlanAmount,100);assert.equal(summaryRow.seasonPlanNbv,50);
    assert.equal(summaryRow.allMonthsPlanAmount,5500);
    assert.equal(summaryRow.openingBalance!.actualAmount,1040,"opening balance includes April and excludes November");
    assert.equal(summaryRow.openingBalance!.actualNbv,520);
    const firstMonthSummary=await durationService.getGroupReport(actor,group.id,"sales-season",{...summaryFilter,fromMonthId:"2026-04"});
    assert.equal(firstMonthSummary.openingDealerCredits!.length,0);
    assert.equal(firstMonthSummary.dealerProducts!.find(row=>row.dealerId==="a")!.openingActualAmount??0,0,"first configured month has no prior deductions");
    const summarySeason=await durationService.getGroupReport(actor,group.id,"sales-season",{...summaryFilter,view:"total",fromMonthId:undefined,financialYear:undefined});
    assert.equal(summarySeason.dealerSummaryLayout,"season");
    const summaryYear=await durationService.getGroupReport(actor,group.id,"sales-season",{...summaryFilter,view:"total",fromMonthId:undefined});
    assert.equal(summaryYear.dealerSummaryLayout,"range","FY uses the duration layout");
  } finally {
    await prisma.planLine.update({where:{id:"line-a"},data:{inputMode:originalSummaryLine.inputMode,inputValue:originalSummaryLine.inputValue,nbvPercentSnapshot:originalSummaryLine.nbvPercentSnapshot}});
  }
  const durationReport = await durationService.getGroupReport(actor,group.id,"sales-season",{buckets:["approved"],includeUnplanned:true,view:"month",monthIds:[],fromMonthId:"sales-old",groupBy:"dealer",dealerPlan:true,planDealerId:"a"});
  const durationA = durationReport.dealerProducts!.find(row => row.dealerId === "a" && row.productId === "sales-product")!;
  assert.equal(durationA.planAmount,5500);
  assert.equal(durationA.planQty,55);
  assert.equal(durationA.actualAmount,1040);
  assert.equal(durationA.actualQty,14.4);
  assert.equal(durationA.planNbv,2750);
  assert.equal(durationReport.dealerProducts!.reduce((sum,row)=>sum+row.actualAmount,0),1040);
  assert.ok(durationReport.dealerOptions!.some(row=>row.id==="a"));
  await assert.rejects(()=>durationService.getGroupReport({...actor,role:db.Role.REGIONAL_MANAGER,groupId:group.id},group.id,"sales-season",{buckets:["approved"],view:"total",monthIds:[],stateIds:["unauthorized-state"]}), (error: unknown) => error instanceof ApiError && error.status === 403);
  const annualReport = await durationService.getGroupReport(actor,group.id,"sales-season",{buckets:["approved"],includeUnplanned:true,view:"month",monthIds:[],fromMonthId:"2026-04",financialYear:2026,groupBy:"dealer"});
  assert.equal(annualReport.months.length,12);
  assert.equal(annualReport.months[0].id,"2026-04");
  assert.equal(annualReport.months[11].id,"2027-03");
  assert.equal(annualReport.dealerProducts!.reduce((sum,row)=>sum+row.actualAmount,0),1740,"FY selected April uses exactly April evidence");
  const customRangeReport = await durationService.getGroupReport(actor,group.id,"sales-season",{buckets:["approved"],includeUnplanned:true,view:"range",monthIds:[],calendarFrom:"2026-03",calendarTo:"2026-05",groupBy:"dealer"});
  assert.equal(customRangeReport.filter.monthIds.join(","),"2026-03,2026-04,2026-05");
  assert.equal(customRangeReport.dealerProducts!.reduce((sum,row)=>sum+row.actualAmount,0),1740,"cross-fiscal range counts April once and excludes November");
  await assert.rejects(()=>durationService.getGroupReport(actor,group.id,"sales-season",{buckets:["approved"],view:"range",monthIds:[],calendarFrom:"2026-13",calendarTo:"2026-05"}), (error:unknown)=>error instanceof ApiError && error.status===422);
  const emptyHistoricalYear = await durationService.getGroupReport(actor,group.id,"sales-season",{buckets:["approved"],includeUnplanned:true,view:"total",monthIds:[],financialYear:2025,groupBy:"dealer"});
  assert.equal(emptyHistoricalYear.dealerProducts!.reduce((sum,row)=>sum+row.actualAmount,0),0,"2025–26 cannot include April/November 2026");
  await prisma.season.update({where:{id:"sales-season"},data:{startMonth:4,startYear:2026,endMonth:10,endYear:2026}});
  const trimmed = await durationService.getGroupReport(actor,group.id,"sales-season",{buckets:["approved"],includeUnplanned:true,view:"total",monthIds:[],groupBy:"dealer"});
  assert.equal(trimmed.months.some(month=>month.calendarMonth===11),false,"old November month retained in storage is outside configured duration");
  assert.equal(trimmed.dealerProducts!.reduce((sum,row)=>sum+row.actualAmount,0),1740);
  assert.ok(await prisma.seasonMonth.findUnique({where:{id:"sales-month"}}),"boundary correction preserves historical months");
  await prisma.season.update({where:{id:"sales-season"},data:{startMonth:null,startYear:null,endMonth:null,endYear:null}});
  console.log("Dealer duration report: monthly quantity/amount/NBV, exact selected sales and unauthorized-state rejection: PASS");
  modules["./dealer-bill-presentation"] = load("src/features/planning/dealer-bill-presentation.ts");
  modules["./dealer-sales-breakdown"] = load("src/features/planning/dealer-sales-breakdown.ts");
  const billService = load<typeof import("@/features/planning/dealer-sales-bills.server")>(
    "src/features/planning/dealer-sales-bills.server.ts",
  );
  const billFilter = {
    buckets: ["approved"] as const,
    includeUnplanned: false,
    view: "month" as const,
    monthIds: [],
    fromMonthId: "sales-old",
  };
  const readBills = (
    dealerId: string,
    changes: Partial<Parameters<typeof territory.getGroupProductPlan>[3]> = {},
  ) =>
    billService.getDealerSalesBills(actor, group.id, "sales-season", dealerId, {
      ...billFilter,
      buckets: ["approved"],
      ...changes,
    });
  const billA = await readBills("a");
  assert.equal(billA.bills.length, 1);
  assert.equal(billA.bills[0].number, "S1");
  assert.equal(billA.bills[0].date, oldKey + "-01");
  assert.equal(billA.bills[0].items[0].productName, "Product 10X1L");
  assert.equal(billA.bills[0].items[0].productId, "sales-product");
  assert.equal(billA.bills[0].items[0].quantity, 14.4);
  assert.equal(billA.bills[0].items[0].amount, dealerA!.actualAmount);
  assert.equal(
    billA.productBreakdown!.find((row) => row.productId === "sales-product")!.reconciled,
    true,
  );
  // The source split explains the saved net; reading it must never republish actuals.
  const sourceBill = await prisma.tallySalesVoucher.findUniqueOrThrow({
    where: { id: billA.bills[0].id },
    include: { items: true },
  });
  const splitActualKey = {
    snapshotId: sourceBill.snapshotId,
    dealerId: "a",
    productId: "sales-product",
  };
  const beforeSplitActual = await prisma.tallySalesActual.findUniqueOrThrow({
    where: { snapshotId_dealerId_productId: splitActualKey },
  });
  const splitFixtureIds: string[] = [];
  let creditRangeSnapshotId: string | undefined;
  let creditRangeMonthId: string | undefined;
  try {
    for (const [index, row] of [
      { family: "Sales", typeName: "CREDIT SALE-CG", qty: "10", amount: "100" },
      { family: "Credit Note", typeName: "SALES RETURN-CG", qty: "-2", amount: "-20" },
      { family: "Credit Note", typeName: "Credit Note", qty: "0", amount: "-5" },
      { family: "Credit Note", typeName: "Credit Note", qty: null, amount: null },
    ].entries()) {
      const fixture = await prisma.tallySalesVoucher.create({
        data: {
          snapshotId: sourceBill.snapshotId,
          guid: prefix + "-0000888" + index,
          masterId: String(8880 + index),
          alterId: "1",
          billDate: oldKey + "-04",
          billNumber: "SPLIT-" + index,
          typeName: row.typeName,
          family: row.family,
          partyName: sourceBill.partyName,
          cancelled: false,
          optional: false,
          ledgerEntries: row.qty === null ? [
            { name: sourceBill.partyName, amount: "14.16" },
            { name: "Credit adjustment", amount: "-12.00" },
            { name: "CGST", amount: "-1.08" },
            { name: "SGST", amount: "-1.08" },
          ] : [],
          ...(row.qty !== null
            ? {
                items: {
                  create: {
                    lineNo: 0,
                    stockItemName: sourceBill.items[0].stockItemName,
                    quantity: row.qty,
                    amount: row.amount!,
                    unit: sourceBill.items[0].unit,
                    actualQty: "",
                    billedQty: "",
                    rate: "",
                  },
                },
              }
            : {}),
        },
      });
      splitFixtureIds.push(fixture.id);
    }
    await prisma.tallySalesActual.update({
      where: { snapshotId_dealerId_productId: splitActualKey },
      data: {
        quantity: beforeSplitActual.quantity.add(8),
        amount: beforeSplitActual.amount.add(75),
      },
    });
    const splitRead = await readBills("a");
    assert.equal(splitRead.breakdownAvailable, true);
    const splitProduct = splitRead.productBreakdown!.find(
      (row) => row.productId === "sales-product",
    )!;
    assert.equal(splitProduct.reconciled, true);
    assert.equal(splitProduct.sales.amount, billA.bills[0].items[0].amount + 100);
    assert.equal(splitProduct.returns.amount, -20);
    assert.equal(splitProduct.creditNotes.amount, -5);
    assert.equal(splitProduct.creditNotes.quantity, 0);
    assert.equal(splitProduct.net.amount, Number(beforeSplitActual.amount.add(75)));
    const otherState = await prisma.userGroup.create({ data: { name: "Other state in dealer breakdown" } });
    try {
      const multiStateRead = await readBills("a", { stateIds: [otherState.id, group.id] });
      assert.deepEqual(multiStateRead, splitRead, "adding another state keeps the dealer's bills and sales/returns/credit breakdown");
      assert.equal((await readBills("a", { stateIds: [otherState.id] })).bills.length, 0, "a dealer outside the selected states has no bills");
    } finally {
      await prisma.userGroup.delete({ where: { id: otherState.id } });
    }
    assert.equal(splitRead.bills.find((row) => row.number === "SPLIT-3")!.unallocatedAmount, -12);
    const ledgerBill = splitRead.bills.find(row => row.number === "SPLIT-3")!;
    assert.equal(ledgerBill.amounts?.withoutGst, "-12.00");
    assert.equal(ledgerBill.amounts?.withGst, "-14.16");
    assert.deepEqual(JSON.parse(JSON.stringify(ledgerBill.ledgerNames)), ["Credit adjustment"]);
    assert.deepEqual(ledgerBill.ledgerEntries?.map(entry => [entry.name, entry.amount]), [
      [sourceBill.partyName, "14.16"], ["Credit adjustment", "-12.00"], ["CGST", "-1.08"], ["SGST", "-1.08"],
    ], "Bill wise API forwards original ledger names, signs and paise without recalculating them");
    const netReportFilter = { ...billFilter, buckets: [...billFilter.buckets], groupBy: "dealer" as const };
    const scopedCreditReport = await territory.getGroupProductPlan(actor, group.id, "sales-season", netReportFilter);
    const creditRecord = scopedCreditReport.dealerCredits!.find((row) => row.dealerId === "a")!;
    assert.equal(creditRecord.unavailable, false);
    assert.equal(creditRecord.notes.length, 1, "product-linked return and credit are not deducted again");
    assert.equal(creditRecord.notes[0].amount, -12);
    assert.equal(creditRecord.notes[0].grossAmount, -14.16);
    assert.deepEqual(creditRecord.notes[0].taxes?.map((tax) => tax.amount), ["-1.08", "-1.08"]);
    const adjustedDealer = summarizeTerritoryDealers(scopedCreditReport.dealerProducts ?? [], "", [], scopedCreditReport.dealerCredits).find((row) => row.dealerId === "a")!;
    assert.equal(adjustedDealer.salesBeforeCredits, Number(beforeSplitActual.amount.add(75)));
    assert.equal(adjustedDealer.actualAmount, Number(beforeSplitActual.amount.add(75)) - 12);
    assert.equal(adjustedDealer.creditAdjustment!.nbvAdjustment, -6);
    const wrongOfficer = await territory.getGroupProductPlan(actor, group.id, "sales-season", { ...netReportFilter, officerId: "territory-missing-seasonal" });
    assert.equal(wrongOfficer.dealerCredits?.some((row) => row.dealerId === "a"), false);
    const productReport = await territory.getGroupProductPlan(actor, group.id, "sales-season", { ...netReportFilter, groupBy: undefined });
    assert.equal(productReport.products.reduce((sum, row) => sum + row.actual.amount, 0), scopedCreditReport.dealerProducts!.reduce((sum, row) => sum + row.actualAmount, 0), "Product Plan product figures remain before dealer credits");
    assert.equal(productReport.dealerCredits!.find((row) => row.dealerId === "a")!.notes[0].amount, -12);
    const productCredit = productCreditSummary(productReport.products.reduce((sum, row) => sum + row.actual.amount, 0), productReport.products.reduce((sum, row) => sum + row.actual.nbv, 0), productReport.creditDealerProducts!, productReport.dealerCredits!, "", []);
    assert.equal(productCredit.creditAmount, -12);
    const territoryCreditTotals = dealerFinancialTotals(summarizeTerritoryDealers(scopedCreditReport.dealerProducts!, "", [], scopedCreditReport.dealerCredits));
    assert.equal(productCredit.netNbv, territoryCreditTotals.actualNbv, "Product and Territory totals use the same total-level NBV proportion");
    assert.equal(territoryCreditTotals.actualNbvAvailable, true);
    const totalBaseSales = productReport.products.reduce((sum, row) => sum + row.actual.amount, 0);
    const totalBaseNbv = productReport.products.reduce((sum, row) => sum + row.actual.nbv, 0);
    assert.equal(productCredit.nbvAdjustment, Math.round((-12 * totalBaseNbv / totalBaseSales) * 100) / 100);
    assert.equal(productCredit.netSales, productReport.products.reduce((sum, row) => sum + row.actual.amount, 0) - 12);
    const openingCreditReport=await durationService.getGroupReport(actor,group.id,"sales-season",{...netReportFilter,dealerSummary:true,view:"month",financialYear:2026,fromMonthId:today.slice(0, 7)});
    const openingCreditRow=dealerSummaryRows(openingCreditReport.dealerProducts??[],"",[],openingCreditReport.dealerCredits,openingCreditReport.openingDealerCredits).find(row=>row.dealerId==="a")!;
    assert.equal(openingCreditRow.openingBalance!.actualAmount,Number(beforeSplitActual.amount.add(75))-12,"prior-month financial credit is deducted once in opening balance");
    assert.equal(openingCreditRow.openingBalance!.actualNbv,Number(beforeSplitActual.amount.add(75))*.5-6);
    const creditFixture = await prisma.tallySalesVoucher.findUniqueOrThrow({ where: { id: creditRecord.notes[0].id } });
    for (const [index, flag] of ["cancelled", "optional"].entries()) {
      const ignored = await prisma.tallySalesVoucher.create({ data: {
        ...creditFixture, id: randomUUID(), guid: prefix + "-0000877" + index,
        ledgerEntries: creditFixture.ledgerEntries as db.Prisma.InputJsonValue,
        [flag]: true, billNumber: "IGNORED-CREDIT-" + flag,
      } });
      splitFixtureIds.push(ignored.id);
    }
    const noIgnoredCredits = await territory.getGroupProductPlan(actor, group.id, "sales-season", netReportFilter);
    assert.equal(noIgnoredCredits.dealerCredits!.find((row) => row.dealerId === "a")!.notes.length, 1);
    await prisma.tallySalesVoucher.update({ where: { id: creditFixture.id }, data: { ledgerEntries: [] } });
    const missingCredit = await territory.getGroupProductPlan(actor, group.id, "sales-season", netReportFilter);
    assert.equal(summarizeTerritoryDealers(missingCredit.dealerProducts ?? [], "", [], missingCredit.dealerCredits).find((row) => row.dealerId === "a")!.actualSalesAvailable, false, "missing credit amount cannot become zero");
    await prisma.tallySalesVoucher.update({ where: { id: creditFixture.id }, data: { ledgerEntries: creditFixture.ledgerEntries as db.Prisma.InputJsonValue } });
    creditRangeMonthId = "credit-range-month";
    await prisma.seasonMonth.create({ data: {
      id: creditRangeMonthId, seasonId: "sales-season", name: "Credit range", order: 3,
      calendarYear: 2026, calendarMonth: 5,
    } });
    const newCreditSnapshot = await prisma.tallySalesSnapshot.create({ data: {
      connectionId, monthKey: "2026-05", fromDate: "2026-05-01", throughDate: "2026-05-31",
      observedAt: new Date(Date.now() + 1000), sourceHash: "b".repeat(64), jobId: randomUUID(),
      actualDealerIds: ["a"], summary: { held: [] },
    } });
    creditRangeSnapshotId = newCreditSnapshot.id;
    const movedCredit = await prisma.tallySalesVoucher.create({ data: {
      ...creditFixture, id: randomUUID(), snapshotId: newCreditSnapshot.id, billDate: "2026-05-01",
      ledgerEntries: [{ name: creditFixture.partyName, amount: "8.00" }],
    } });
    const creditRangeFilter = { ...netReportFilter, includeUnplanned: true, view: "range" as const,
      fromMonthId: undefined, monthIds: ["sales-old", creditRangeMonthId] };
    const repeatedCredit = await territory.getGroupProductPlan(actor, group.id, "sales-season", creditRangeFilter);
    const repeatedRecord = repeatedCredit.dealerCredits!.find((row) => row.dealerId === "a")!;
    assert.equal(repeatedRecord.unavailable, false);
    assert.equal(repeatedRecord.notes.length, 1, "the same GUID is deducted once across the selected months");
    assert.equal(repeatedRecord.notes[0].amount, -8);
    assert.equal(repeatedRecord.notes[0].monthKey, "2026-05");
    await prisma.tallySalesVoucher.update({ where: { id: movedCredit.id }, data: { cancelled: true } });
    const cancelledLatest = await territory.getGroupProductPlan(actor, group.id, "sales-season", creditRangeFilter);
    assert.equal(cancelledLatest.dealerCredits!.find((row) => row.dealerId === "a")!.notes.length, 0, "cancelled latest source never falls back to an older active credit");
    const singleOldMonth = await territory.getGroupProductPlan(actor, group.id, "sales-season", netReportFilter);
    assert.equal(singleOldMonth.dealerCredits!.find((row) => row.dealerId === "a")!.notes[0].amount, -12, "one month retains its original source scope");
    console.log("Territory net credit report: exact signed credit, product deductions counted once, proportional NBV, status/officer isolation, Product Plan preservation and unknown amounts: PASS");
    const afterSplitRead = await prisma.tallySalesActual.findUniqueOrThrow({
      where: { snapshotId_dealerId_productId: splitActualKey },
    });
    assert.equal(
      afterSplitRead.amount.toString(),
      beforeSplitActual.amount.add(75).toString(),
      "breakdown read leaves the existing net amount unchanged",
    );
    assert.equal(afterSplitRead.quantity.toString(), beforeSplitActual.quantity.add(8).toString());
  } finally {
    if (creditRangeSnapshotId) await prisma.tallySalesSnapshot.delete({ where: { id: creditRangeSnapshotId } });
    if (creditRangeMonthId) await prisma.seasonMonth.delete({ where: { id: creditRangeMonthId } });
    await prisma.tallySalesVoucher.deleteMany({ where: { id: { in: splitFixtureIds } } });
    await prisma.tallySalesActual.update({
      where: { snapshotId_dealerId_productId: splitActualKey },
      data: { quantity: beforeSplitActual.quantity, amount: beforeSplitActual.amount },
    });
  }
  assert.equal((await readBills("territory-draft")).bills.length, 0);
  assert.equal((await readBills("territory-draft", { buckets: ["draft"] })).bills.length, 1);
  assert.equal((await readBills("territory-missing-seasonal")).bills.length, 0);
  const returnBills = await readBills("territory-missing-seasonal", { includeUnplanned: true });
  assert.equal(returnBills.bills.length, 1);
  assert.equal(returnBills.bills[0].family, "Credit Note");
  assert.equal(returnBills.bills[0].items[0].quantity, -0.75);
  assert.equal(returnBills.bills[0].items[0].amount, -75);
  assert.equal(returnBills.breakdownAvailable, true);
  assert.equal(returnBills.productBreakdown!.find((row) => row.productId === "sales-product")!.net.amount, -75, "unplanned negative-only activity remains visible when that same report filter is included");
  assert.equal((await readBills("a", { officerId: "territory-missing-seasonal" })).bills.length, 0);
  assert.equal((await readBills("not-a-dealer")).bills.length, 0);
  await assert.rejects(
    billService.getDealerSalesBills(
      { ...actor, role: db.Role.REGIONAL_MANAGER, groupId: "another-group" },
      group.id,
      "sales-season",
      "a",
      { ...billFilter, buckets: ["approved"] },
    ),
    /own state's Territory Plan/,
  );
  await assert.rejects(
    billService.getDealerSalesBills(
      { ...actor, role: db.Role.SALES_OFFICER },
      group.id,
      "sales-season",
      "a",
      { ...billFilter, buckets: ["approved"] },
    ),
    /own state.s Territory Plan|admin, manager or sales officer/,
  );
  // Source names must have an exact current attribution; renamed aliases are not guessed.
  await prisma.dealerAlias.updateMany({
    where: { systemDealerId: "a" },
    data: { tallyName: "Alias after publication" },
  });
  assert.equal((await readBills("a")).bills.length, 0);
  const renamedCreditReport = await territory.getGroupProductPlan(actor, group.id, "sales-season", {
    ...billFilter, buckets: [...billFilter.buckets], groupBy: "dealer",
  });
  assert.equal(renamedCreditReport.dealerCredits!.find((row) => row.dealerId === "a")!.unavailable, true, "changed names cannot silently declare missing credits as zero");
  await prisma.dealerAlias.updateMany({
    where: { systemDealerId: "a" },
    data: { tallyName: "New Dealer Name" },
  });
  const snapshot = await prisma.tallySalesSnapshot.findFirstOrThrow({
    where: { monthKey: oldKey },
  });
  const diagnosticIds: string[] = [];
  for (const [n, cancelled] of [false, true].entries()) {
    const v = await prisma.tallySalesVoucher.create({
      data: {
        snapshotId: snapshot.id,
        guid: prefix + "-0000999" + n,
        masterId: "test",
        alterId: "test",
        billDate: oldKey + (cancelled ? "-03" : "-02"),
        billNumber: cancelled ? "S1" : "",
        typeName: "Credit Note",
        family: "Credit Note",
        partyName: "New Dealer Name",
        cancelled,
        optional: false,
        ledgerEntries: [],
      },
    });
    diagnosticIds.push(v.id);
  }
  const datedBills = await readBills("a");
  assert.equal(datedBills.bills.length, 3);
  assert.equal(datedBills.bills[0].cancelled, true);
  assert.equal(datedBills.bills[1].number, "");
  assert.equal(datedBills.bills[1].items.length, 0);
  assert.equal(
    datedBills.bills[2].id,
    billA.bills[0].id,
    "duplicate bill numbers remain separate vouchers",
  );
  await prisma.tallySalesVoucher.deleteMany({ where: { id: { in: diagnosticIds } } });
  const allBills = await readBills("a", { view: "total", includeUnplanned: true });
  const rangeBills = await readBills("a", {
    view: "range",
    fromMonthId: "sales-month",
    toMonthId: "sales-old",
    includeUnplanned: true,
  });
  assert.equal(JSON.stringify(allBills), JSON.stringify(rangeBills));
  const outside = await prisma.userGroup.create({ data: { name: "Outside bill group" } });
  await prisma.user.update({ where: { id: "sales-officer" }, data: { groupId: outside.id } });
  assert.equal(
    (await readBills("a")).bills.length,
    0,
    "dealer bills cannot escape current group membership",
  );
  await prisma.user.update({ where: { id: "sales-officer" }, data: { groupId: group.id } });
  console.log(
    "Dealer bill drilldown: exact source lines, exact aliases, dates, duplicate/blank numbers, returns, status/month/range/officer/group/role filters: PASS",
  );

  await prisma.product.create({
    data: { id: "vajeer", name: "VAJEER", rate: 4665, nbvPercent: "0.5" },
  });
  const stockItems = [
    { stockItemName: "MAXX CELODI (50X160)GM", quantity: "150.000000", unit: "Nos", amount: "21750.00" },
    { stockItemName: "VAJEER 50X50ML", quantity: "2.500000", unit: "LITRE", amount: "11662.50" },
    { stockItemName: "VAJEER 50X100ML", quantity: "5.000000", unit: "LITRE", amount: "22475.00" },
  ];
  const mixedVoucher = (job: any) => {
    const out = result(job, stockItems.map((item, lineNo) => ({
      ...item, lineNo, actualQty: `${item.quantity} ${item.unit}`, billedQty: `${item.quantity} ${item.unit}`, rate: "",
    })));
    out.ledgers[1].name = "New Dealer Name";
    out.vouchers[0].partyName = "New Dealer Name";
    return out;
  };
  const mixed = await refresh(mixedVoucher, oldKey);
  const mixedSnapshot = await prisma.tallySalesSnapshot.findUniqueOrThrow({
    where: { connectionId_monthKey: { connectionId, monthKey: oldKey } },
  });
  const mixedSummary = mixedSnapshot.summary as {
    held: { dealerId: string }[];
    unmatchedProductLines: number;
    unmatchedProducts: { dealerId: string; stockItems: string[] }[];
  };
  assert.equal(mixedSummary.unmatchedProductLines, 1);
  const missingProducts = load<typeof import("./missing-products.server")>(
    "src/features/tally/missing-products.server.ts",
  );
  const reportBeforeMapping = await missingProducts.missingProductsStatus(actor);
  const missingCelodi = reportBeforeMapping.products.filter(
    (row) => row.stockItemName === "MAXX CELODI (50X160)GM",
  );
  assert.equal(missingCelodi.length, 1);
  assert.equal(missingCelodi[0].dealerName, "New Dealer Name");
  assert.ok(missingCelodi[0].months.includes(oldKey));
  assert.equal(
    reportBeforeMapping.products.some((row) => row.stockItemName.startsWith("VAJEER")),
    false,
  );
  const celodiItem = await prisma.tallySalesItem.findFirstOrThrow({
    where: { voucher: { snapshotId: mixedSnapshot.id }, stockItemName: "MAXX CELODI (50X160)GM" },
  });
  await prisma.tallySalesItem.create({ data: { ...celodiItem, id: randomUUID(), lineNo: 99 } });
  assert.equal(
    (await missingProducts.missingProductsStatus(actor)).products.filter(
      (row) => row.stockItemName === "MAXX CELODI (50X160)GM",
    ).length,
    1,
  );
  await prisma.tallySalesVoucher.update({
    where: { id: celodiItem.voucherId },
    data: { cancelled: true },
  });
  assert.equal(
    (await missingProducts.missingProductsStatus(actor)).products.some(
      (row) => row.stockItemName === "MAXX CELODI (50X160)GM",
    ),
    false,
  );
  await prisma.tallySalesVoucher.update({
    where: { id: celodiItem.voucherId },
    data: { cancelled: false, optional: true },
  });
  assert.equal(
    (await missingProducts.missingProductsStatus(actor)).products.some(
      (row) => row.stockItemName === "MAXX CELODI (50X160)GM",
    ),
    false,
  );
  await prisma.tallySalesVoucher.update({
    where: { id: celodiItem.voucherId },
    data: { optional: false },
  });
  await prisma.tallySalesItem.delete({
    where: {
      id: (
        await prisma.tallySalesItem.findFirstOrThrow({
          where: { voucherId: celodiItem.voucherId, lineNo: 99 },
        })
      ).id,
    },
  });
  await assert.rejects(
    missingProducts.missingProductsStatus({ ...actor, role: db.Role.SALES_OFFICER }),
    (error: unknown) => error instanceof ApiError && error.status === 403,
  );
  assert.equal(mixedSummary.held.some((dealer) => dealer.dealerId === "a"), false);
  assert.deepEqual(mixedSummary.unmatchedProducts[0].stockItems, ["MAXX CELODI (50X160)GM"]);
  assert.equal(
    await prisma.tallySalesItem.count({ where: {
      voucher: { snapshotId: mixedSnapshot.id },
      stockItemName: "MAXX CELODI (50X160)GM",
    } }),
    1,
    "unmatched stock line remains available in the stored voucher",
  );
  const vajeerPlanLine = await prisma.planLine.findFirstOrThrow({
    where: { planDealerId: "pd-a", productId: "vajeer" },
  });
  assert.equal((await actual(vajeerPlanLine.id, "sales-old")).saleQty.toString(), "8");
  assert.equal((await actual(vajeerPlanLine.id, "sales-old")).saleValue?.toString(), "34137.5");
  assert.equal((await actual("line-a", "sales-old")).saleValue?.toString(), "0");
  assert.equal((await actual("line-a", "sales-old")).planQty, 55);
  const mixedDealers = await dealerReport({
    buckets: ["approved"], includeUnplanned: true, view: "month", monthIds: ["sales-old"],
  });
  assert.equal(mixedDealers.find((d) => d.dealerId === "a")?.actualAmount, 55887.5);
  assert.equal(mixedDealers.find((d) => d.dealerId === "a")?.actualNbvAvailable, false);
  assert.equal((await call({ action: "complete", ...mixed.ids })).duplicate, true);

  await prisma.product.create({
    data: { id: "maxx-celodi", name: "MAXX CELODI", rate: 145, nbvPercent: "0.5" },
  });
  assert.equal(
    (await missingProducts.missingProductsStatus(actor)).products.some(
      (row) => row.stockItemName === "MAXX CELODI (50X160)GM",
    ),
    false,
  );
  await refresh(mixedVoucher, oldKey);
  const resolvedDealers = await dealerReport({
    buckets: ["approved"], includeUnplanned: true, view: "month", monthIds: ["sales-old"],
  });
  assert.equal(resolvedDealers.find((d) => d.dealerId === "a")?.actualAmount, 55887.5);
  const resolvedSnapshot = await prisma.tallySalesSnapshot.findUniqueOrThrow({
    where: { connectionId_monthKey: { connectionId, monthKey: oldKey } },
  });
  assert.equal((resolvedSnapshot.summary as { unmatchedProductLines: number }).unmatchedProductLines, 0);
  console.log(
    "Missing products reports captured dealer/month, deduplicates lines, excludes cancelled and optional vouchers, and follows product mappings: PASS",
  );
  console.log("Matched sales publish alongside unmatched stock items and reconverge after mapping: PASS");

  // Reproduce MP: a similar name must not borrow another product's identity or NBV.
  await prisma.product.create({ data: { id: "jonson", name: "JONSON", rate: 100, nbvPercent: "0.15" } });
  const unitVoucher = (job: Parameters<typeof result>[0], exactOnly = false) => {
    const out = result(job, [
      { lineNo: 0, stockItemName: "JONSON 10X500GM", quantity: "10.000000", unit: "Kg", amount: "100.00", actualQty: "10 Kg", billedQty: "10 Kg", rate: "" },
      { lineNo: 1, stockItemName: exactOnly ? "JONSON 20X500ML" : "JONSON PLUS 20X500ML", quantity: "20.000000", unit: "LITRE", amount: "200.00", actualQty: "20 LITRE", billedQty: "20 LITRE", rate: "" },
    ]);
    out.ledgers[1].name = "New Dealer Name";
    out.vouchers[0].partyName = "New Dealer Name";
    return out;
  };
  await refresh(unitVoucher, oldKey);
  const pendingReport = await report(["approved"], true);
  assert.equal(amount(pendingReport), 300, "similar-name sales included exactly once");
  const pendingRow = pendingReport.products.find(row => row.productId.startsWith("tally-pending:"))!;
  assert.equal(pendingRow.actual.amount, 200);
  assert.equal(pendingRow.nbvPending, true);
  assert.match(pendingRow.reviewNotice!, /Are JONSON PLUS and JONSON the same product/);
  assert.equal(pendingReport.products.find(row => row.productId === "jonson")?.actual.nbv, 15);
  const pendingDealers = await dealerReport({ buckets: ["approved"], includeUnplanned: true, view: "month", monthIds: ["sales-old"] });
  const pendingDealer = pendingDealers.find(row => row.dealerId === "a")!;
  assert.equal(pendingDealer.actualAmount, 300);
  assert.equal(pendingDealer.actualNbvAvailable, false);
  assert.equal(pendingDealer.creditAdjustment?.netNbv, null);
  assert.equal(dealerFinancialTotals(pendingDealers).actualNbvAvailable, false);
  const pendingCredits = productCreditSummary(300, 15, pendingReport.creditDealerProducts!, pendingReport.dealerCredits!, "", []);
  assert.equal(pendingCredits.netSales, 300);
  assert.equal(pendingCredits.netNbv, null);
  const pendingBills = await billService.getDealerSalesBills(actor, group.id, "sales-season", "a", { buckets: ["approved"], includeUnplanned: true, view: "month", monthIds: ["sales-old"] });
  assert.deepEqual(pendingBills.bills[0].items.map(item => item.unit), ["Kg", "LITRE"]);
  assert.match(pendingBills.bills[0].items[1].reviewNotice!, /NBV pending/);
  assert.ok(pendingBills.productBreakdown!.every(row => row.reconciled));
  assert.equal(await prisma.planLine.count({ where: { planDealerId: "pd-a", productId: "jonson" } }), 1);
  await prisma.product.create({ data: { id: "jonson-plus", name: "JONSON PLUS", rate: 100, nbvPercent: "0.5" } });
  await refresh(unitVoucher, oldKey);
  const confirmed = await dealerReport({ buckets: ["approved"], includeUnplanned: true, view: "month", monthIds: ["sales-old"] });
  assert.equal(confirmed.find(row => row.dealerId === "a")?.actualAmount, 300);
  assert.equal(confirmed.find(row => row.dealerId === "a")?.actualNbv, 115);
  assert.notEqual(confirmed.find(row => row.dealerId === "a")?.actualNbvAvailable, false);
  // Even genuinely exact products with two source units don't hold the dealer.
  await refresh(job => unitVoucher(job, true), oldKey);
  const unitReport = await report(["approved"], true);
  assert.equal(amount(unitReport), 300);
  const unitsRow = unitReport.products.find(row => row.productId === "jonson")!;
  assert.equal(unitsRow.actual.nbv, 45);
  assert.equal(unitsRow.actual.qty, 0, "never invent a kg + litre scalar");
  assert.deepEqual(JSON.parse(JSON.stringify(unitsRow.periodSalesUnits)), [{ unit: "kg", quantity: 10 }, { unit: "litre", quantity: 20 }]);
  const unitsSnapshot = await prisma.tallySalesSnapshot.findUniqueOrThrow({ where: { connectionId_monthKey: { connectionId, monthKey: oldKey } } });
  assert.equal((unitsSnapshot.summary as { held: { dealerId: string }[] }).held.some(row => row.dealerId === "a"), false);
  assert.ok(unitsSnapshot.actualDealerIds.includes("a"));
  const unitBills = await billService.getDealerSalesBills(actor, group.id, "sales-season", "a", { buckets: ["approved"], includeUnplanned: true, view: "month", monthIds: ["sales-old"] });
  assert.equal(unitBills.heldMonths.length, 0);
  assert.ok(unitBills.productBreakdown!.every(row => row.reconciled));
  await refresh(job => unitVoucher(job, true), oldKey);
  assert.equal(amount(await report(["approved"], true)), 300, "repeat capture replaces, never doubles sales");
  assert.equal((await actual("line-a", "sales-old")).planQty, 55);
  console.log("Approximate product review includes money with pending NBV; confirmed names and mixed original units never hold dealer totals: PASS");

  // BAG is original bill evidence only, including historical unresolved captures.
  const bagVoucher = (job: Parameters<typeof result>[0]) => {
    const out = unitVoucher(job);
    out.vouchers[0].items[1] = { ...out.vouchers[0].items[1], stockItemName: "BAG", quantity: "2.000000", unit: "Nos", amount: "70.00" };
    return out;
  };
  await refresh(bagVoucher, oldKey);
  const bagSnapshot = await prisma.tallySalesSnapshot.findUniqueOrThrow({ where: { connectionId_monthKey: { connectionId, monthKey: oldKey } } });
  const capturedItems = await prisma.tallySalesItem.findMany({ where: { voucher: { snapshotId: bagSnapshot.id } }, orderBy: { lineNo: "asc" } });
  assert.equal(capturedItems[1].stockItemName, "BAG");
  assert.equal(capturedItems[1].amount.toString(), "70");
  assert.equal((bagSnapshot.summary as { pendingProducts: unknown[] }).pendingProducts.length, 0);
  assert.equal((await missingProducts.missingProductsStatus(actor)).products.some(row => row.stockItemName === "BAG"), false);
  // Reproduce a previously saved pending BAG without changing its original bills.
  await prisma.tallySalesSnapshot.update({ where: { id: bagSnapshot.id }, data: { summary: {
    ...(bagSnapshot.summary as object), pendingProducts: [{ dealerId: "a", productId: "tally-pending:bag", name: "BAG", notice: "BAG: product match needs review", quantity: "2", amount: "70.00", units: [{ unit: "Nos", quantity: "2" }] }],
  } } });
  const withoutBag = await report(["approved"], true);
  assert.equal(amount(withoutBag), 100);
  assert.equal(withoutBag.products.some(row => row.productName === "BAG"), false);
  const withoutBagCredits = productCreditSummary(100, 15, withoutBag.creditDealerProducts!, withoutBag.dealerCredits!, "", []);
  assert.equal(withoutBagCredits.netSales, 100);
  assert.equal(withoutBagCredits.netNbv, 15);
  const bagStatus = await svc.salesStatus(actor, oldKey);
  assert.equal((bagStatus.snapshot!.summary as { pendingProducts: unknown[] }).pendingProducts.length, 0);
  const bagBills = await billService.getDealerSalesBills(actor, group.id, "sales-season", "a", { buckets: ["approved"], includeUnplanned: true, view: "month", monthIds: ["sales-old"] });
  assert.equal(bagBills.bills[0].items[1].amount, 70);
  assert.equal(bagBills.bills[0].items[1].excludedFromTotals, true);
  assert.equal(bagBills.bills[0].items[1].reviewNotice, undefined);
  assert.equal(bagBills.productBreakdown!.some(row => row.productName === "BAG"), false);
  assert.equal(bagBills.productBreakdown!.reduce((sum, row) => sum + row.net.amount, 0), 100);
  assert.ok(bagBills.productBreakdown!.every(row => row.reconciled));
  // Creating a BAG master or planning line must not reintroduce it into reports.
  await prisma.product.create({ data: { id: "bag", name: "BAG", rate: 35, nbvPercent: "0.5" } });
  const bagLine = await prisma.planLine.create({ data: { planDealerId: "pd-a", productId: "bag", rateSnapshot: 35, nbvPercentSnapshot: "0.5" } });
  await prisma.monthlyEntry.create({ data: { planLineId: bagLine.id, seasonMonthId: "sales-old", planQty: 20, saleQty: 2, saleValue: 70 } });
  // A historical matched BAG actual is excluded immediately, without a refresh.
  await prisma.tallySalesActual.create({ data: { snapshotId: bagSnapshot.id, dealerId: "a", productId: "bag", quantity: 2, amount: 70 } });
  assert.equal(amount(await report(["approved"], true)), 100);
  assert.equal((await dealerReport({ buckets: ["approved"], includeUnplanned: true, view: "month", monthIds: ["sales-old"] })).find(row => row.dealerId === "a")?.actualNbv, 15);
  await refresh(bagVoucher, oldKey);
  assert.equal(await prisma.tallySalesActual.count({ where: { snapshotId: bagSnapshot.id, productId: "bag" } }), 0);
  assert.equal((await actual(bagLine.id, "sales-old")).planQty, 20);
  console.log("BAG omitted from old/new sales, plans, NBV and notices while original bill amounts and planning inputs remain preserved: PASS");

  // Exercise publication above the 32,767-parameter failure threshold with a
  // realistic number of dealers, including unchanged zero actuals on all lines.
  const scaleDealers = Array.from({ length: 110 }, (_, i) => ({
    id: "scale-dealer-" + i,
    name: "Scale Dealer " + i,
    isActive: true,
    status: "ACTIVE",
  }));
  await prisma.dealer.createMany({ data: scaleDealers });
  await prisma.dealerAlias.createMany({
    data: scaleDealers.map((dealer) => ({
      tallyName: dealer.name,
      tallyKey: "scaledealer" + dealer.id,
      systemDealerId: dealer.id,
    })),
  });
  await prisma.planDealer.createMany({
    data: scaleDealers.map((dealer) => ({
      id: "pd-" + dealer.id,
      dealerId: dealer.id,
      seasonPlanId: "sales-plan",
    })),
  });
  const scaleLines = scaleDealers.flatMap((dealer) =>
    bulkProducts.map((product) => ({
      id: dealer.id + "-" + product.id,
      planDealerId: "pd-" + dealer.id,
      productId: product.id,
      rateSnapshot: 123,
      nbvPercentSnapshot: "0.45",
    })),
  );
  assert.equal(scaleLines.length, 33000);
  for (let offset = 0; offset < scaleLines.length; offset += 500) {
    const batch = scaleLines.slice(offset, offset + 500);
    await prisma.planLine.createMany({ data: batch });
    await prisma.monthlyEntry.createMany({
      data: batch.map((line) => ({
        planLineId: line.id,
        seasonMonthId: "sales-month",
        planQty: 9,
        planValue: 111,
        saleQty: 0,
        saleValue: "0",
      })),
    });
  }
  // A stale non-zero actual in the final batch must be read and cleared;
  // silently omitting that batch must not look like an unchanged zero.
  await prisma.monthlyEntry.update({
    where: {
      planLineId_seasonMonthId: {
        planLineId: scaleLines[scaleLines.length - 1].id,
        seasonMonthId: "sales-month",
      },
    },
    data: { saleQty: 2, saleValue: "2.75" },
  });
  const scaleLine = scaleLines[0];
  await prisma.monthlyEntry.create({
    data: {
      planLineId: scaleLine.id,
      seasonMonthId: "sales-old",
      planQty: 13,
      saleQty: 7,
      saleValue: "-123.45",
    },
  });
  const scaleResult = (job: any) => {
    const r = result(job);
    r.ledgers.push(
      ...scaleDealers.map((dealer, i) => ({
        name: dealer.name,
        guid: prefix + "-" + String(3000 + i).padStart(8, "0"),
      })),
    );
    r.vouchers[0].partyName = scaleDealers[0].name;
    r.vouchers[0].family = "Credit Note";
    r.vouchers[0].typeName = "Sales Return";
    r.vouchers[0].items[0] = {
      ...r.vouchers[0].items[0],
      stockItemName: bulkProducts[0].name,
      quantity: "-1.234567",
      actualQty: "-1.234567 L",
      billedQty: "-1.234567 L",
      amount: "-12.34",
    };
    return r;
  };
  monthlyReadParameters = [];
  await refresh(scaleResult);
  const readParameters = monthlyReadParameters;
  monthlyReadParameters = null;
  assert.ok(readParameters.length > 1, "large scope reads existing actuals in bounded queries");
  assert.ok(Math.max(...readParameters) <= 4096, "all monthly reads stay below the bind limit");
  assert.equal((await actual(scaleLine.id)).saleQty.toString(), "-1");
  assert.equal((await actual(scaleLine.id)).saleValue?.toString(), "-12.34");
  assert.equal(
    await prisma.monthlyEntry.count({
      where: {
        planLine: { planDealerId: { startsWith: "pd-scale-dealer-" } },
        seasonMonthId: "sales-month",
        planQty: 9,
        planValue: 111,
      },
    }),
    33000,
    "batch reads preserve every line's planning figures",
  );
  assert.equal(
    await prisma.monthlyEntry.count({
      where: {
        planLine: { planDealerId: { startsWith: "pd-scale-dealer-" } },
        seasonMonthId: "sales-month",
        saleQty: 0,
        saleValue: 0,
      },
    }),
    32999,
    "unchanged zero rows are retained, including the final batch",
  );
  const otherMonth = await actual(scaleLine.id, "sales-old");
  assert.equal(otherMonth.saleQty.toString(), "7");
  assert.equal(otherMonth.saleValue?.toString(), "-123.45");
  assert.equal(otherMonth.planQty, 13);
  const preservedLine = await prisma.planLine.findUniqueOrThrow({ where: { id: scaleLine.id } });
  assert.equal(preservedLine.rateSnapshot?.toString(), "123");
  assert.equal(preservedLine.nbvPercentSnapshot?.toString(), "0.45");
  const writesAfterScale = monthlyWriteQueries;
  await refresh(scaleResult);
  assert.equal(monthlyWriteQueries, writesAfterScale, "large identical refresh is idempotent");
  console.log(
    "Sales publication above 32,767 parameters: signed decimals, all planning rows, other month and unchanged refresh preserved: PASS",
  );

  await svc.requestSalesRefresh(actor, month);
  const revokeJob = await claim();
  const revokeScope = { jobId: revokeJob.id, leaseToken: revokeJob.leaseToken };
  const pendingUpload = JSON.stringify(result(revokeJob));
  const pendingHash = sales.hashSales(pendingUpload);
  await call({ action: "begin", ...revokeScope, manifest: { chunks: 1, bytes: pendingUpload.length, sha256: pendingHash } });
  await call({ action: "chunk", ...revokeScope, sequence: 0, hash: pendingHash, data: pendingUpload });
  const lastPublished = await prisma.tallySalesSnapshot.findUniqueOrThrow({
    where: { connectionId_monthKey: { connectionId, monthKey: month } },
    select: { jobId: true },
  });
  await (modules["./service.server"] as typeof import("./service.server")).disable(actor);
  await assert.rejects(
    () => call({ action: "heartbeat" }),
    (e: any) => e.status === 401,
  );
  const revoked = await prisma.tallySalesJob.findUniqueOrThrow({ where: { id: revokeJob.id } });
  assert.equal(revoked.error, "CONNECTION_DISABLED");
  assert.equal(revoked.status, "FAILED");
  assert.ok(revoked.completedAt);
  assert.equal(await prisma.tallySalesChunk.count({ where: { jobId: revokeJob.id } }), 0);
  assert.equal((await prisma.tallySalesSnapshot.findUniqueOrThrow({
    where: { connectionId_monthKey: { connectionId, monthKey: month } },
  })).jobId, lastPublished.jobId);
  const replacement = await (modules["./service.server"] as typeof import("./service.server")).setup(actor);
  credential = replacement.token;
  await svc.requestSalesRefresh(actor, month);
  const nextJob = await claim();
  assert.ok(nextJob, "a replacement connector can claim without waiting for the revoked lease");
  assert.notEqual(nextJob.id, revokeJob.id);
  assert.deepEqual(sales.salesPeriod("2026-09", "2026-10-31"), {
    monthKey: "2026-09",
    fromDate: "2026-09-01",
    throughDate: "2026-09-30",
  });
  assert.throws(() => sales.salesPeriod("2026-11", "2026-10-31"));
  console.log(
    "Sales integration: credential/role boundaries, claim recovery, decimals, returns, zero-qty value, verified zero, holds, replacement, replay, 15-minute interval, historical manual refresh, scope-change rollback, missing-ledger zero with anchor coverage, no-alias exact match, requested-month isolation, production preservation, revoke: PASS",
  );
}
main()
  .finally(() => prisma.$disconnect())
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  });
