/** Only run against a fresh disposable PostgreSQL instance. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { PrismaClient, Role } from "@prisma/client";
import { indiaDay } from "./billwise";
import { hashSales, salesPeriod } from "./sales";
import { DAYBOOK_CHUNK_BYTES, DAYBOOK_CAPTURE_BYTES } from "./daybook-upload";

const url = process.env.TALLY_DISPOSABLE_TEST_URL;
if (
  !url ||
  new URL(url).hostname !== "localhost" ||
  !new URL(url).searchParams.get("host")?.startsWith("/tmp/tally-test-pg.")
)
  throw Error("Disposable local PostgreSQL required");
process.env.DATABASE_URL = url;
process.env.TALLY_SYNC_ENABLED = "true";
process.env.TALLY_EXPECTED_DB_HOST = "localhost";
const prisma = new PrismaClient();
class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
let approved = true;
const require = createRequire(import.meta.url);
const modules = new Map<string, { exports: unknown }>();
function load<T>(file: string): T {
  const path = resolve(file);
  const loaded = modules.get(path);
  if (loaded) return loaded.exports as T;
  const mod: { exports: unknown } = { exports: {} };
  modules.set(path, mod);
  const code = ts.transpileModule(readFileSync(path, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  runInNewContext(code, {
    module: mod,
    exports: mod.exports,
    Buffer,
    Date,
    Map,
    Set,
    URL,
    process,
    require(name: string) {
      if (name === "server-only" || name === "@/lib/audit") return {};
      if (name === "@/lib/prisma") return { prisma };
      if (name === "@/lib/http") return { ApiError };
      if (name.endsWith("rollout")) return { daybookSyncEnabled: () => approved, DAYBOOK_DISABLED_MESSAGE: "Tally Daybook sync is not enabled on this site." };
      const local = name.startsWith("@/")
        ? resolve("src", name.slice(2))
        : name.startsWith(".")
          ? resolve(dirname(path), name)
          : null;
      if (local && existsSync(local + ".ts")) return load(local + ".ts");
      return require(name);
    },
  });
  return mod.exports as T;
}
const svc = load<typeof import("./daybook.server")>("src/features/tally/daybook.server.ts");
const report = load<typeof import("@/lib/dealer-last-payment.server")>(
  "src/lib/dealer-last-payment.server.ts",
);
const recovery = load<typeof import("@/lib/last-payment.server")>("src/lib/last-payment.server.ts");
const today = indiaDay();
const current = today.slice(0, 7);
const last = new Date(Date.UTC(+today.slice(0, 4), +today.slice(5, 7) - 1, 0))
  .toISOString()
  .slice(0, 10);
const month = last.slice(0, 7);
const prefix = "8bc293b5-f31b-464e-b2e1-42d4edb59b7d";
const anchor = prefix + "-00002385";
const auth = {
  userId: "daybook-admin",
  username: "daybook-admin",
  role: Role.SUPER_ADMIN,
  groupId: null,
};
const id = randomUUID();
const secret = "A".repeat(43);
function call(body: unknown) {
  return svc.daybookAgent(
    new Request("https://test.example/api/tally/daybook-agent", {
      headers: { "x-agent-id": id, authorization: "Bearer " + secret },
    }),
    body,
  );
}
async function claim(requestId: string = randomUUID()) {
  const response = await call({ action: "claim", requestId });
  assert.ok("job" in response);
  return { job: response.job };
}
function credit(n: number, ledgerName: string, creditAmount: string, category = "receipt") {
  return {
    guid: prefix + "-" + String(n).padStart(8, "0"),
    date: last,
    voucherNumber: String(n),
    voucherType: category === "receipt" ? "Receipt" : "SALES RETURN-MP",
    category,
    ledgerName,
    creditAmount,
    creditSelection: "named_party",
  };
}

async function testRecoveryDiagnostic() {
  const diagnostic = load<typeof import("./recovery-diagnostic.server")>("src/features/tally/recovery-diagnostic.server.ts");
  const connectionId = randomUUID(), recoveryJobId = randomUUID(), origin = randomUUID();
  const ledgerName = "Diagnostic Party";
  const date = "2026-04-30", readAt = new Date(date + "T10:00:00Z");
  const allocations = (reference: string | null, type: string, amount: string) => ({ scope: "selected_credit", entryCount: 1, entries: [{ ledgerLineNumber: 1, allocationNumber: 1, ledgerName, billReference: reference, referenceType: type, amount }] });
  await prisma.tallyConnection.create({ data: { id: connectionId, companyName: "Diagnostic Company", anchorName: "Anchor", anchorGuid: anchor, credentialHash: "disabled", authorizedById: auth.userId } });
  await prisma.tallySyncJob.create({ data: {
    id: recoveryJobId, connectionId, status: "COMPLETE", asOf: date, scopeHash: "hash", leaseHash: "disabled", leaseExpiresAt: readAt, completedAt: readAt,
    scope: { aliases: [{ name: ledgerName, dealerId: "daybook-dealer" }] },
    summary: { observedAt: readAt.toISOString(), held: [{ name: ledgerName, reason: "BILLS_LEDGER_MISMATCH" }], _recoveryEvidence: { version: 1, companyName: "Diagnostic Company", asOf: date, observedAt: readAt.toISOString(), ledgers: [{ name: ledgerName, dealerId: "daybook-dealer", reason: "BILLS_LEDGER_MISMATCH", guid: anchor, closingOutstanding: "30.00", pendingTotal: "35.00", difference: "-5.00", bills: [{ reference: "INV1", pendingAmount: "35.00", billDate: date, dueDate: date }] }] } },
  } });
  const credit = { guid: prefix + "-00090002", date, voucherNumber: "RCPT1", voucherType: "Receipt", ledgerName, creditAmount: "70.00", billAllocations: allocations("INV1", "Agst Ref", "70.00") };
  const sales = { guid: prefix + "-00090001", billDate: date, billNumber: "INV1", typeName: "Sales", cancelled: false, optional: false, partyName: ledgerName, ledgerEntries: [{ name: ledgerName, amount: "-105.00" }, { name: "GST", amount: "5.00" }] };
  const saleSource = { guid: sales.guid, date, voucherNumber: "INV1", voucherType: "Sales", ledgerName, amount: "105.00", direction: "debit", billAllocations: { ...allocations("INV1", "New Ref", "-105.00"), scope: "voucher_ledgers" } };
  await prisma.tallyDaybookJob.create({ data: { id: origin, connectionId, monthKey: "2026-04", fromDate: "2026-04-01", throughDate: date, status: "SUCCEEDED", completedAt: readAt,
    summary: { coverage: "all_vouchers", _daybookProducts: { capture: { status: "complete", vouchers: [sales, { ...sales, guid: prefix + "-00099999", partyName: "Other Dealer", ledgerEntries: [{ name: "Other Dealer", amount: "-999.00" }] }] } },
      dealerRows: [{ key: "daybook-dealer", creditVouchers: [credit, { ...credit, guid: prefix + "-00090003", voucherNumber: "RET1", voucherType: "Sales Return", creditAmount: "5.00", billAllocations: allocations(null, "On Account", "5.00") }] }], excludedVouchers: [saleSource] } } });
  await prisma.tallyDaybookJob.create({ data: { connectionId, monthKey: "2026-04", fromDate: "2026-04-01", throughDate: date, status: "FAILED", completedAt: new Date(), summary: { marker: "failed read cannot replace evidence" } } });
  const financials = async () => JSON.stringify(await Promise.all([prisma.recoveryPlanDealer.findMany(), prisma.monthlyEntry.findMany(), prisma.dealerAlias.findMany()]));
  const before = await financials();
  const result = await diagnostic.getRecoveryDiagnostic(auth, { ledgerName, jobId: recoveryJobId });
  assert.equal(result.coverageComplete, true);
  assert.equal(result.evidence?.difference, "-5.00");
  assert.equal(result.daybook.movement, "30.00");
  assert.equal(result.daybook.onAccount, "-5.00");
  assert.equal(result.daybook.vouchers.length, 3, "duplicates counted once; other party excluded");
  assert.ok(result.messages.some(message => message.includes("exactly matches")));
  assert.equal((await diagnostic.getRecoveryDiagnostic(auth, { ledgerName })).jobId, recoveryJobId);
  assert.equal(await financials(), before, "diagnostics do not write financial or alias records");
  await assert.rejects(diagnostic.getRecoveryDiagnostic({ ...auth, role: Role.SALES_OFFICER }, { ledgerName }), /Super Admin/);
  await assert.rejects(diagnostic.getRecoveryDiagnostic(auth, { ledgerName: "Other Dealer" }), /not included/);
  await prisma.tallySyncJob.update({ where: { id: recoveryJobId }, data: { summary: { held: [{ name: ledgerName, reason: "BILLS_LEDGER_MISMATCH" }] } } });
  const legacy = await diagnostic.getRecoveryDiagnostic(auth, { ledgerName });
  assert.equal(legacy.evidence, null);
  assert.ok(legacy.messages.some(message => message.includes("next Recovery sync")));
  approved = false;
  await assert.rejects(diagnostic.getRecoveryDiagnostic(auth, { ledgerName }), /not enabled on this site/);
  approved = true;
  await prisma.tallyConnection.delete({ where: { id: connectionId } });
  console.log("Recovery diagnostic: real stored evidence and targeted Daybook SQL, gross amounts, source deduplication, failed-read isolation, legacy fallback, permissions and financial preservation passed.");
}

async function main() {
  await prisma.$executeRawUnsafe('TRUNCATE "TallyConnection", "User", "Dealer", "Season" CASCADE');
  await prisma.user.create({
    data: {
      id: auth.userId,
      username: auth.username,
      name: "Synthetic Admin",
      role: auth.role,
      passwordHash: "disabled",
    },
  });
  await prisma.tallyConnection.create({
    data: {
      id,
      companyName: "Synthetic Company",
      anchorName: "Anchor",
      anchorGuid: anchor,
      credentialHash: hashSales(secret),
      authorizedById: auth.userId,
    },
  });
  await prisma.season.create({
    data: { id: "daybook-season", name: "Synthetic", year: +month.slice(0, 4), status: "OPEN" },
  });
  await prisma.seasonMonth.create({
    data: {
      id: "daybook-month",
      seasonId: "daybook-season",
      name: "Previous month",
      order: 1,
      status: "OPEN",
      calendarMonth: +month.slice(5, 7),
      calendarYear: +month.slice(0, 4),
    },
  });
  await prisma.dealer.createMany({
    data: [
      { id: "daybook-dealer", name: "Verified Dealer", isActive: true },
      { id: "daybook-no-plan", name: "Payment Only Dealer", isActive: false },
      { id: "daybook-bank", name: "Bank Charges", isActive: true },
    ],
  });
  await prisma.recoveryPlan.create({
    data: {
      id: "daybook-plan",
      seasonId: "daybook-season",
      seasonMonthId: "daybook-month",
      officerId: auth.userId,
      cutoffDate: new Date(last),
      status: "APPROVED",
    },
  });
  const dealerId = "daybook-dealer";
  await prisma.recoveryPlanDealer.create({
    data: {
      id: "daybook-row",
      recoveryPlanId: "daybook-plan",
      dealerId,
      outstanding: 750,
      monthRecoveryPlan: 500,
      liveRecovery: 999,
      lastReceiptDate: new Date(last),
      lastReceiptAmount: 999,
    },
  });
  await prisma.dealerPaymentReceipt.createMany({
    data: [
      { dealerId, receiptDate: new Date(last), amount: 999, occurrence: 1, sourceKind: "REGULAR" },
      { dealerId, receiptDate: new Date(today), amount: 333, occurrence: 1, sourceKind: "REGULAR" },
    ],
  });
  const requestId = randomUUID();
  const initial = await claim(requestId);
  assert.equal(initial.job?.monthKey, current);
  assert.equal((await claim(requestId)).job?.id, initial.job?.id);
  const active = await prisma.tallyDaybookJob.findUniqueOrThrow({ where: { id: initial.job!.id } });
  assert.equal(active.status, "RUNNING");
  assert.equal((await claim()).job, null, "one running lease");
  await prisma.tallyDaybookJob.update({ where: { id: active.id }, data: { status: "FAILED" } });
  await svc.requestDaybookRefresh(auth, month);
  await svc.requestDaybookRefresh(auth, month);
  assert.equal(await prisma.tallyDaybookJob.count({ where: { monthKey: month } }), 1);
  async function refresh(
    vouchers: unknown[],
    throughDate = last,
    coverage?: "all_vouchers",
    productCapture?: unknown,
  ) {
    await svc.requestDaybookRefresh(auth, month);
    const { job } = await claim();
    assert.ok(job);
    assert.equal(job.monthKey, month);
    const period = salesPeriod(month, today);
    const body = {
      action: "complete",
      jobId: job.id,
      leaseToken: job.leaseToken,
      capture: {
        version: "daybook.capture.v1",
        companyName: "Synthetic Company",
        month,
        fromDate: period.fromDate,
        throughDate,
        observedAt: new Date().toISOString(),
        uploaded: false,
        ...(coverage ? { coverage } : {}),
        ...(productCapture ? { productCapture } : {}),
        vouchers,
      },
    };
    return { reply: await call(body), retry: () => call(body) };
  }
  const vouchers: unknown[] = [
    {
      ...credit(1, "Verified Dealer", "5.25"),
      voucherNumber: "",
      billAllocations: {
        scope: "selected_credit",
        entryCount: 2,
        entries: [
          {
            ledgerLineNumber: 1,
            allocationNumber: 1,
            ledgerName: "Verified Dealer",
            billReference: "INV-101",
            referenceType: "Agst Ref",
            amount: "3.00",
          },
          {
            ledgerLineNumber: 1,
            allocationNumber: 2,
            ledgerName: "Verified Dealer",
            billReference: "INV-102",
            referenceType: "Agst Ref",
            amount: "2.25",
          },
        ],
      },
    },
    credit(2, "Verified Dealer", "8.00"),
    credit(3, "Verified Dealer", "10.00", "srCr"),
    credit(4, "Payment Only Dealer", "50.00"),
    credit(5, "Bank Charges", "900.00"),
    credit(6, "No Candidate", "70.00"),
    credit(7, "Payment Only Dealer", "12.50", "srCr"),
    {
      guid: prefix + "-00000008",
      date: month + "-02",
      voucherNumber: "",
      voucherType: "Cheque Return",
      category: "receipt",
      review: "VOUCHER_TYPE_NOT_IN_DAYBOOK_RULE",
    },
  ];
  vouchers.push(
    {
      guid: prefix + "-00000010",
      date: month + "-02",
      voucherNumber: "",
      voucherType: "Cheque Return",
      category: "other",
      excluded: "unsupported_type",
      ledgerName: "Verified Dealer",
      amount: "25.00",
      direction: "debit",
    },
    {
      guid: prefix + "-00000011",
      date: month + "-02",
      voucherNumber: "J1",
      voucherType: "Journal",
      category: "other",
      excluded: "unsupported_type",
      billAllocations: {
        scope: "voucher_ledgers",
        entryCount: 1,
        entries: [
          {
            ledgerLineNumber: 1,
            allocationNumber: 1,
            ledgerName: "Payment Only Dealer",
            billReference: "INV-J1",
            referenceType: "Agst Ref",
            amount: "45.00",
          },
        ],
      },
      details: {
        stage: "vouchers",
        month,
        fromDate: month + "-01",
        throughDate: last,
        voucher: {
          guid: prefix + "-00000011",
          date: month + "-02",
          voucherNumber: "J1",
          voucherType: "Journal",
          narration: "Adjustment details",
          ledgerEntryCount: 2,
          ledgerEntries: [
            {
              lineNumber: 1,
              ledgerName: "Payment Only Dealer",
              amount: "45.00",
              isDeemedPositive: "No",
            },
            {
              lineNumber: 2,
              ledgerName: "Adjustment account",
              amount: "-45.00",
              isDeemedPositive: "Yes",
            },
          ],
          inventoryEntries: [],
          inventoryEntryCount: 0,
        },
      },
      ledgerName: "Payment Only Dealer",
      amount: "45.00",
      direction: "credit",
    },
    {
      guid: prefix + "-00000012",
      date: month + "-02",
      voucherNumber: "R12",
      voucherType: "Receipt",
      category: "receipt",
      excluded: "cancelled",
      ledgerName: "Verified Dealer",
      amount: "999.00",
      direction: "credit",
    },
  );
  const firstProducts = {
    version: "daybook.products.v1",
    status: "complete",
    voucherTypes: [
      { typeName: "Sales", family: "Sales" },
      { typeName: "SALES RETURN-MP", family: "Credit Note" },
    ],
    vouchers: [3, 7].map((number) => ({
      guid: prefix + "-" + String(number).padStart(8, "0"),
      masterId: String(number),
      alterId: "1",
      billDate: last,
      billNumber: String(number),
      typeName: "SALES RETURN-MP",
      family: "Credit Note",
      partyName: number === 3 ? "Verified Dealer" : "Payment Only Dealer",
      cancelled: false,
      optional: false,
      references: [],
      ledgerEntries: [],
      items: [
        {
          lineNo: 0,
          stockItemName: "Original return product",
          quantity: "-1.000000",
          amount: number === 3 ? "-10.00" : "-12.50",
          unit: "Kg",
          actualQty: "1 Kg",
          billedQty: "1 Kg",
          rate: "",
        },
      ],
    })),
  };
  const first = await refresh(vouchers, last, "all_vouchers", firstProducts);
  assert.ok(first.reply.ok);
  const published = await svc.daybookStatus(auth, month);
  const summary = published.published!.summary as {
    receiptCount: number;
    srCrCount: number;
    coverage: string;
    excluded: number;
    excludedVouchers: {
      voucherType: string;
      reason: string;
      dealerName?: string;
      amount?: string;
      details?: import("./daybook-diagnostics").DaybookDiagnostics;
      billAllocations?: import("./daybook-bill-allocations").DaybookBillAllocations;
    }[];
    dealerRows: {
      dealerName: string;
      srCr: string;
      liveRecovery: string;
      other: string | null;
      status: string;
      reason?: string;
      creditVouchers?: import("./daybook-preview").DaybookCredit[];
    }[];
  };
  const storedProductJob = await prisma.tallyDaybookJob.findUniqueOrThrow({
    where: { id: published.published!.id },
  });
  assert.equal(
    (storedProductJob.summary as { _daybookProducts: { capture: { status: string } } })
      ._daybookProducts.capture.status,
    "complete",
    "product evidence publishes with its Daybook job",
  );
  assert.ok(!("_daybookProducts" in summary), "product data is not exposed in status polling");
  const publicHeaders = (published.published!.summary as { billHeaders?: Record<string, unknown> })
    .billHeaders;
  assert.deepEqual(
    JSON.parse(JSON.stringify(publicHeaders?.[prefix + "-00000003"])),
    {
      subtotal: "-10.00",
      family: "Credit Note",
      active: true,
      hasProducts: true,
      hasQuantity: true,
      isSalesReturn: true,
    },
    "status exposes only the small pre-tax bill header, not full comparison evidence",
  );
  assert.equal(summary.coverage, "all_vouchers");
  assert.equal(summary.receiptCount, 5);
  // Recovery's recent-payments popup follows the same Tally-owned dates as Last Payment.
  {
    const popup = (await recovery.recoveryPaymentDetailsByDealer([dealerId], new Date(last))).get(dealerId)!;
    const lastPaid = (await recovery.latestReceiptAsOfByDealer([dealerId], new Date(last))).get(dealerId) ?? null;
    assert.deepEqual(JSON.parse(JSON.stringify(popup.latest)), JSON.parse(JSON.stringify(lastPaid)));
    assert.ok(popup.payments.length > 0 && popup.payments.length <= 5, "Tally receipts appear in the popup");
    assert.ok(popup.payments.every((p) => p.date <= last && p.amount > 0));
    const dates = JSON.parse(JSON.stringify(popup.payments.map((p) => p.date))) as string[];
    assert.deepEqual(dates, [...dates].sort().reverse());
    assert.equal(popup.payments[0].date, lastPaid?.date, "the newest popup payment is the Last Payment date");
  }
  assert.equal(summary.srCrCount, 2);
  assert.equal(summary.excluded, 4);
  const verifiedSummary = summary.dealerRows.find((r) => r.dealerName === "Verified Dealer")!;
  assert.equal(verifiedSummary.liveRecovery, "13.25");
  assert.equal(verifiedSummary.srCr, "10.00");
  const receiptEvidence = verifiedSummary.creditVouchers!.find(
    (v) => v.guid === prefix + "-00000001",
  )!;
  assert.equal(receiptEvidence.billAllocations!.entries[0].billReference, "INV-101");
  assert.equal(receiptEvidence.billAllocations!.entries[1].billReference, "INV-102");
  assert.equal(receiptEvidence.billAllocations!.entries[1].amount, "2.25");
  assert.equal(receiptEvidence.creditAmount, "5.25");
  assert.equal(verifiedSummary.creditVouchers!.length, 3);

  assert.equal(verifiedSummary.other, "25.00", "cancelled receipts never contribute to Other");
  assert.equal(
    summary.dealerRows.find((r) => r.dealerName === "Payment Only Dealer")!.other,
    "45.00",
  );
  assert.equal(
    summary.dealerRows.find((r) => r.dealerName === "No Candidate")!.status,
    "Needs dealer link",
  );
  assert.match(
    summary.dealerRows.find((r) => r.dealerName === "No Candidate")!.reason!,
    /No exact/,
  );
  assert.equal(summary.excludedVouchers[1].dealerName, "Verified Dealer");
  assert.equal(summary.excludedVouchers[1].amount, "25.00");
  const journalEvidence = summary.excludedVouchers.find((v) => v.voucherType === "Journal")!
    .details!.voucher!;
  assert.equal(journalEvidence.narration, "Adjustment details");
  assert.equal(journalEvidence.ledgerEntries[1].ledgerName, "Adjustment account");
  assert.equal(journalEvidence.ledgerEntries[1].amount, "-45.00");
  assert.equal(
    summary.excludedVouchers.find((v) => v.voucherType === "Journal")!.billAllocations!.entries[0]
      .billReference,
    "INV-J1",
  );

  assert.equal(summary.excludedVouchers[0].voucherType, "Cheque Return");
  assert.equal(summary.excludedVouchers[0].reason, "VOUCHER_TYPE_NOT_IN_DAYBOOK_RULE");
  const replay = await first.retry();
  assert.ok("duplicate" in replay && replay.duplicate);
  const values = () =>
    prisma.recoveryPlanDealer.findUniqueOrThrow({ where: { id: "daybook-row" } });
  let row = await values();
  assert.equal(row.liveRecovery.toFixed(2), "13.25");
  assert.equal(row.srCr.toFixed(2), "10.00");
  assert.equal(row.outstanding.toFixed(2), "750.00");
  assert.equal(row.monthRecoveryPlan?.toFixed(2), "500.00");
  assert.equal(
    (await recovery.latestReceiptAsOfByDealer([dealerId], new Date(last))).get(dealerId)?.amount,
    13.25,
  );
  const payments = await report.loadEffectiveLastPayments(
    [dealerId, "daybook-no-plan", "daybook-bank"],
    today,
  );
  assert.equal(
    payments.get(dealerId)?.amount,
    333,
    "newer November payment survives October refresh",
  );
  assert.equal(payments.get("daybook-no-plan")?.amount, 50);
  const noPlanCoverage = await prisma.tallyDaybookDealerMonth.findUniqueOrThrow({
    where: { monthKey_dealerId: { monthKey: month, dealerId: "daybook-no-plan" } },
  });
  assert.equal(noPlanCoverage.liveRecovery.toFixed(2), "50.00");
  assert.equal(noPlanCoverage.srCr.toFixed(2), "12.50");
  assert.equal(noPlanCoverage.recoveryPlanId, null);
  assert.equal(payments.has("daybook-bank"), false);
  await assert.rejects(
    prisma.$transaction((tx) => svc.assertManualDaybookMonthAvailable(tx, "daybook-month")),
    /Tally Daybook manages/,
  );
  // Exercise actual Python parser evidence -> authenticated agent failure -> saved UI status.
  const signEvidence = spawnSync(
    "python3",
    [
      "-B",
      "-c",
      `
import json, sys
import daybook_capture as d
p = json.load(sys.stdin)
raw = f'<ENVELOPE><HEADER><STATUS>1</STATUS></HEADER><BODY><DATA><COLLECTION><VOUCHER><GUID>{p["prefix"]}-00000099</GUID><DATE>{p["month"].replace("-", "")}02</DATE><VOUCHERTYPENAME>Receipt</VOUCHERTYPENAME><VOUCHERNUMBER>RCPT-99</VOUCHERNUMBER><PARTYLEDGERNAME>Verified Dealer</PARTYLEDGERNAME><MASTERID>99</MASTERID><ALTERID>100</ALTERID><ISCANCELLED>No</ISCANCELLED><ISOPTIONAL>No</ISOPTIONAL><ALLLEDGERENTRIES.LIST><LEDGERNAME>Verified Dealer</LEDGERNAME><AMOUNT>-125.50</AMOUNT><ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE><ISPARTYLEDGER>Yes</ISPARTYLEDGER></ALLLEDGERENTRIES.LIST></VOUCHER></COLLECTION></DATA></BODY></ENVELOPE>'
try:
    d.parse_vouchers(raw.encode(), None, p["prefix"], p["month"] + "-01", p["last"])
except d.DaybookRejected as error:
    print(json.dumps({"code": str(error), "details": {"companyName": "Synthetic Company", **error.details}}))
`,
    ],
    {
      cwd: resolve("../tally-connector-v1.3/Tally-Office-Connector"),
      input: JSON.stringify({ prefix, month, last }),
      encoding: "utf8",
    },
  );
  assert.equal(signEvidence.status, 0, signEvidence.stderr);
  const evidence = JSON.parse(signEvidence.stdout);
  assert.equal(evidence.details.voucher.amount, "-125.50");
  await svc.requestDaybookRefresh(auth, month);
  const failureJob = (await claim()).job!;
  const failureBody = {
    action: "fail",
    jobId: failureJob.id,
    leaseToken: failureJob.leaseToken,
    ...evidence,
  };
  await assert.rejects(
    call({ ...failureBody, details: { ...evidence.details, companyName: "Another Company" } }),
    /do not match/,
  );
  await assert.rejects(
    call({ ...failureBody, details: { ...evidence.details, month: "2025-01" } }),
    /do not match/,
  );
  await assert.rejects(
    call({
      ...failureBody,
      details: {
        ...evidence.details,
        voucher: { ...evidence.details.voucher, narration: "x".repeat(2049) },
      },
    }),
  );
  assert.ok((await call(failureBody)).ok);
  assert.ok((await call(failureBody)).rejected, "lost failure acknowledgment can replay safely");
  const failureStatus = await svc.daybookStatus(auth, month);
  assert.equal(failureStatus.job?.error, "DAYBOOK_LEDGER_SIGN_MISMATCH");
  const savedDetails = failureStatus.job?.summary as {
    diagnostics: {
      voucher: {
        voucherNumber: string;
        dealerName: string;
        ledgerName: string;
        amount: string;
        isDeemedPositive: string;
        masterId: string;
        ledgerEntries: unknown[];
      };
    };
  };
  assert.equal(savedDetails.diagnostics.voucher.voucherNumber, "RCPT-99");
  assert.equal(savedDetails.diagnostics.voucher.dealerName, "Verified Dealer");
  assert.equal(savedDetails.diagnostics.voucher.ledgerName, "Verified Dealer");
  assert.equal(savedDetails.diagnostics.voucher.isDeemedPositive, "No");
  assert.equal(savedDetails.diagnostics.voucher.masterId, "99");
  assert.equal(savedDetails.diagnostics.voucher.ledgerEntries.length, 1);
  assert.equal((await values()).liveRecovery.toFixed(2), "13.25");
  assert.equal((await values()).srCr.toFixed(2), "10.00");
  assert.equal(
    (await report.loadEffectiveLastPayments([dealerId], today)).get(dealerId)?.amount,
    333,
  );
  await assert.rejects(
    call({ ...failureBody, details: { ...evidence.details, stage: "changed" } }),
    /lease expired/,
  );
  console.log(
    "Daybook Python error evidence, scoped validation, durable failure replay and preservation: PASS",
  );
  const reviewWithDetails = await refresh([
    {
      guid: prefix + "-00000098",
      date: month + "-02",
      voucherNumber: "R98",
      voucherType: "Receipt",
      category: "receipt",
      review: "CREDIT_AMBIGUOUS",
      details: {
        ...evidence.details,
        voucher: {
          ...evidence.details.voucher,
          guid: prefix + "-00000098",
          date: month + "-02",
          voucherNumber: "R98",
        },
      },
    },
  ]);
  assert.ok(reviewWithDetails.reply.rejected);
  const reviewStatus = await svc.daybookStatus(auth, month);
  assert.equal(
    (reviewStatus.job?.summary as { review: { details: { voucher: { dealerName: string } } }[] })
      .review[0].details.voucher.dealerName,
    "Verified Dealer",
  );
  const encodingEvidence = spawnSync(
    "python3",
    [
      "-B",
      "-c",
      `
import json, sys
import sales_sync as s
p = json.load(sys.stdin)
raw = (f'<ENVELOPE><HEADER><STATUS>1</STATUS></HEADER><BODY><DATA><COLLECTION><VOUCHER><GUID>{p["prefix"]}-00000088</GUID><DATE>{p["month"].replace("-", "")}02</DATE><VOUCHERNUMBER>ENC-88</VOUCHERNUMBER><VOUCHERTYPENAME>Receipt</VOUCHERTYPENAME><PARTYLEDGERNAME>Verified Dealer</PARTYLEDGERNAME><NARRATION>bad '.encode() + bytes([150]) + b' text</NARRATION></VOUCHER></COLLECTION></DATA></BODY></ENVELOPE>')
try:
    s.safe_sales_xml(raw)
except s.EncodingRejected as error:
    print(json.dumps({"code": str(error), "details": {"stage": "vouchers", "companyName": "Synthetic Company", "month": p["month"], "fromDate": p["month"] + "-01", "throughDate": p["last"], **error.details}}))
`,
    ],
    {
      cwd: resolve("../tally-connector-v1.3/Tally-Office-Connector"),
      input: JSON.stringify({ prefix, month, last }),
      encoding: "utf8",
    },
  );
  assert.equal(encodingEvidence.status, 0, encodingEvidence.stderr);
  const encodingFailure = JSON.parse(encodingEvidence.stdout);
  await svc.requestDaybookRefresh(auth, month);
  const encodingJob = (await claim()).job!;
  const encodingBody = {
    action: "fail",
    jobId: encodingJob.id,
    leaseToken: encodingJob.leaseToken,
    ...encodingFailure,
  };
  await assert.rejects(
    call({
      ...encodingBody,
      details: {
        ...encodingFailure.details,
        encoding: { ...encodingFailure.details.encoding, byteOffset: -1 },
      },
    }),
  );
  assert.ok((await call(encodingBody)).ok);
  assert.ok((await call(encodingBody)).rejected);
  const encodingStatus = await svc.daybookStatus(auth, month);
  const storedEncoding = encodingStatus.job?.summary as {
    diagnostics: {
      encoding: {
        byteOffset: number;
        invalidBytesHex: string;
        fieldName: string;
        responseSha256: string;
      };
      voucher: { voucherNumber: string; dealerName: string };
    };
  };
  assert.equal(encodingStatus.job?.error, "SALES_ENCODING_REJECTED");
  assert.equal(
    storedEncoding.diagnostics.encoding.byteOffset,
    encodingFailure.details.encoding.byteOffset,
  );
  assert.equal(storedEncoding.diagnostics.encoding.invalidBytesHex, "96");
  assert.equal(storedEncoding.diagnostics.encoding.fieldName, "NARRATION");
  assert.equal(storedEncoding.diagnostics.encoding.responseSha256.length, 64);
  assert.equal(storedEncoding.diagnostics.voucher.voucherNumber, "ENC-88");
  assert.equal(storedEncoding.diagnostics.voucher.dealerName, "Verified Dealer");
  assert.equal((await values()).liveRecovery.toFixed(2), "13.25");
  assert.equal((await values()).srCr.toFixed(2), "10.00");
  console.log(
    "Encoding byte evidence and recovered voucher metadata reach the status API without changing financial data: PASS",
  );
  const layoutEvidence = spawnSync(
    "python3",
    [
      "-B",
      "-c",
      `
import copy,json,sys,tempfile,xml.etree.ElementTree as ET
from pathlib import Path
import daybook_capture as d
p=json.load(sys.stdin)
raw=f'<ENVELOPE><HEADER><STATUS>1</STATUS></HEADER><BODY><DATA><COLLECTION><VOUCHER><GUID>{p["prefix"]}-00000001</GUID><DATE>{p["last"].replace("-", "")}</DATE><VOUCHERNUMBER/><VOUCHERTYPENAME>Receipt</VOUCHERTYPENAME><PARTYLEDGERNAME>Verified Dealer</PARTYLEDGERNAME><ISCANCELLED>No</ISCANCELLED><ISOPTIONAL>No</ISOPTIONAL><ALLLEDGERENTRIES.LIST><LEDGERNAME>Verified Dealer</LEDGERNAME><AMOUNT>5.25</AMOUNT><ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE><BILLALLOCATIONS.LIST><NAME>INV-101</NAME><BILLTYPE>Agst Ref</BILLTYPE><AMOUNT>3.00</AMOUNT></BILLALLOCATIONS.LIST><BILLALLOCATIONS.LIST><NAME>INV-102</NAME><BILLTYPE>Agst Ref</BILLTYPE><AMOUNT>2.25</AMOUNT></BILLALLOCATIONS.LIST></ALLLEDGERENTRIES.LIST></VOUCHER></COLLECTION></DATA></BODY></ENVELOPE>'
root=ET.fromstring(raw); voucher=root.find('.//VOUCHER'); alternate=copy.deepcopy(voucher.find('ALLLEDGERENTRIES.LIST')); alternate.tag='LEDGERENTRIES.LIST';voucher.append(alternate)
for bill in alternate.findall('BILLALLOCATIONS.LIST'):
 for tag in ('NAME','BILLTYPE'):
  for field in bill.findall(tag): bill.remove(field)
ET.SubElement(voucher.find('ALLLEDGERENTRIES.LIST'),'ISPARTYLEDGER').text='Yes'
records=d.parse_vouchers(ET.tostring(root),None,p['prefix'],p['month']+'-01',p['last'])
ET.SubElement(alternate.find('BILLALLOCATIONS.LIST'),'NAME').text='INV-CONFLICT'
conflict=ET.tostring(root)
try:
 d.parse_vouchers(conflict,None,p['prefix'],p['month']+'-01',p['last'])
except d.DaybookRejected as e:
 with tempfile.TemporaryDirectory() as folder:
  error=d.save_layout_response({'stateDir':str(Path(folder)/'state')},conflict,e,p['month']+'-01')
  print(json.dumps({'records':records,'failure':{'code':str(error),'details':{'companyName':'Synthetic Company',**error.details}}}))
`,
    ],
    {
      cwd: resolve("../tally-connector-v1.3/Tally-Office-Connector"),
      input: JSON.stringify({ prefix, month, last }),
      encoding: "utf8",
    },
  );
  assert.equal(layoutEvidence.status, 0, layoutEvidence.stderr);
  const layoutPayload = JSON.parse(layoutEvidence.stdout.trim().split("\n").at(-1)!);
  const compatible = await refresh(
    [...layoutPayload.records, ...vouchers.slice(1)],
    last,
    "all_vouchers",
  );
  assert.ok(compatible.reply.ok);
  assert.equal((await values()).liveRecovery.toFixed(2), "13.25");
  assert.equal((await values()).srCr.toFixed(2), "10.00");
  const compatibleReplay = await compatible.retry();
  assert.ok("duplicate" in compatibleReplay && compatibleReplay.duplicate);
  await svc.requestDaybookRefresh(auth, month);
  const layoutJob = (await claim()).job!;
  const layoutBody = {
    action: "fail",
    jobId: layoutJob.id,
    leaseToken: layoutJob.leaseToken,
    ...layoutPayload.failure,
  };
  assert.ok((await call(layoutBody)).ok);
  assert.ok((await call(layoutBody)).rejected);
  const layoutStatus = await svc.daybookStatus(auth, month);
  const layoutDetails = (
    layoutStatus.job!.summary as { diagnostics: import("./daybook-diagnostics").DaybookDiagnostics }
  ).diagnostics;
  assert.equal(layoutStatus.job!.error, "DAYBOOK_LEDGER_LAYOUT_AMBIGUOUS");
  assert.equal(layoutDetails.voucher!.ledgerLayouts!.length, 2);
  assert.equal(
    layoutDetails.voucher!.ledgerLayouts![0].entries[0].billReferences![0].name,
    "INV-101",
  );
  assert.equal(
    layoutDetails.voucher!.ledgerLayouts![1].entries[0].billReferences![0].name,
    "INV-CONFLICT",
  );
  assert.equal(layoutDetails.layoutResponse!.captureStatus, "saved");
  assert.equal(layoutDetails.layoutResponse!.responseSha256.length, 64);
  assert.equal((await values()).liveRecovery.toFixed(2), "13.25");
  assert.equal((await values()).srCr.toFixed(2), "10.00");
  console.log(
    "Compatible ledger layouts publish once; conflicting bill references retain both sections/source file evidence without changing financial data: PASS",
  );
  const partial = await refresh([], month + "-15");
  assert.ok(partial.reply.rejected);
  assert.ok((await partial.retry()).rejected);
  assert.equal((await values()).liveRecovery.toFixed(2), "13.25");
  for (const reason of ["CREDIT_AMBIGUOUS", "CREDIT_MISSING", "VOUCHER_TYPE_NOT_IN_DAYBOOK_RULE"]) {
    const held = await refresh([
      {
        guid: prefix + "-00000009",
        date: month + "-02",
        voucherNumber: "R9",
        voucherType: "Receipt",
        category: "receipt",
        review: reason,
      },
    ]);
    assert.ok(
      held.reply.rejected,
      "a supported voucher with unresolved credits still blocks publication",
    );
    assert.equal((await values()).liveRecovery.toFixed(2), "13.25");
    assert.equal((await values()).srCr.toFixed(2), "10.00");
  }
  const badExclusion = await refresh([
    {
      guid: prefix + "-00000013",
      date: month + "-02",
      voucherNumber: "R13",
      voucherType: "Receipt",
      category: "other",
      excluded: "unsupported_type",
    },
  ]);
  assert.ok(badExclusion.reply.rejected, "a receipt cannot be disguised as Other");
  assert.equal((await values()).liveRecovery.toFixed(2), "13.25");
  // Exercise the actual Python batch transport through the real agent/database.
  {
    const bigProducts = {
      ...firstProducts,
      vouchers: firstProducts.vouchers.map((bill) => ({
        ...bill,
        items: Array.from({ length: 6000 }, (_, lineNo) => ({
          ...bill.items[0],
          lineNo,
          stockItemName: "Original हिन्दी product " + "x".repeat(200),
        })),
      })),
    };
    const priorPublished = (await svc.daybookStatus(auth, month)).published!.id;
    const newBatchJob = async () => {
      await svc.requestDaybookRefresh(auth, month);
      const { job } = await claim();
      assert.ok(job);
      return { jobId: job.id, leaseToken: job.leaseToken };
    };
    const ids = await newBatchJob();
    const capture = {
      version: "daybook.capture.v1",
      companyName: "Synthetic Company",
      month,
      ...salesPeriod(month, today),
      observedAt: new Date().toISOString(),
      uploaded: false,
      coverage: "all_vouchers",
      vouchers,
      productCapture: bigProducts,
    };
    // salesPeriod also returns monthKey; remove it from the transport capture.
    delete (capture as { monthKey?: string }).monthKey;
    const python = spawnSync(
      "python3",
      [
        "-c",
        `
import json,sys
from daybook_worker import DaybookWorker
payload=json.dumps(json.load(sys.stdin),ensure_ascii=True,separators=(',',':'))
messages=[]
class Cloud:
 def call(self,action,**fields):
  messages.append({'action':action,**fields})
  return {'ok':True}
worker=object.__new__(DaybookWorker)
worker.cloud=Cloud()
worker.collection_contact=lambda *args:None
worker.save=lambda *args:None
worker.send({'jobId':'unused','leaseToken':'unused','payload':payload})
print(json.dumps(messages,separators=(',',':')))
`,
      ],
      {
        cwd: resolve("../tally-connector-v1.3/Tally-Office-Connector"),
        input: JSON.stringify(capture),
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
      },
    );
    assert.equal(python.status, 0, python.stderr);
    const messages = JSON.parse(python.stdout) as {
      action: string;
      manifest?: { chunks: number; bytes: number; sha256: string };
      sequence?: number;
      data?: string;
      hash?: string;
      uploadHash?: string;
    }[];
    const manifest = messages[0].manifest!;
    const batches = messages.filter((message) => message.action === "chunk");
    assert.ok(manifest.bytes > 4 * 1024 * 1024 && manifest.bytes < DAYBOOK_CAPTURE_BYTES);
    assert.equal(batches.length, manifest.chunks);
    for (const batch of batches) {
      assert.ok(batch.data!.length <= DAYBOOK_CHUNK_BYTES);
      assert.ok(Buffer.byteLength(JSON.stringify({ ...batch, ...ids })) < 1024 * 1024);
    }
    const begin = { action: "begin", ...ids, manifest };
    const complete = { action: "complete", ...ids, uploadHash: manifest.sha256 };
    await assert.rejects(call({ ...batches[0], ...ids }), /Begin/);
    await call(begin);
    await call(begin); // lost begin reply
    await assert.rejects(
      call({ ...begin, manifest: { ...manifest, sha256: "0".repeat(64) } }),
      /manifest changed/,
    );
    await assert.rejects(
      call({
        action: "begin",
        ...ids,
        manifest: { ...manifest, bytes: DAYBOOK_CAPTURE_BYTES + 1 },
      }),
    );
    await assert.rejects(
      call({ action: "complete", ...ids, capture, uploadHash: manifest.sha256 }),
      /exactly one/,
    );
    await assert.rejects(call({ action: "complete", ...ids, capture }), /manifest hash/);
    await assert.rejects(call({ ...complete, uploadHash: "0".repeat(64) }), /manifest/);
    await assert.rejects(call(complete), /incomplete/);
    const firstBatch = { ...batches[0], ...ids };
    await call(firstBatch);
    assert.ok(((await call(firstBatch)) as { duplicate?: boolean }).duplicate);
    assert.equal(await prisma.tallyDaybookChunk.count({ where: { jobId: ids.jobId } }), 1);
    await assert.rejects(call({ ...firstBatch, hash: "0".repeat(64) }), /checksum/);
    const changedData = "!" + batches[0].data!.slice(1);
    await assert.rejects(
      call({ ...firstBatch, data: changedData, hash: hashSales(changedData) }),
      /content changed/,
    );
    await assert.rejects(call({ ...firstBatch, sequence: manifest.chunks }), /length or checksum/);
    await assert.rejects(call({ ...firstBatch, leaseToken: "Z".repeat(43) }), /no longer active/);
    assert.equal((await svc.daybookStatus(auth, month)).published!.id, priorPublished);
    assert.equal((await values()).liveRecovery.toFixed(2), "13.25");
    const partialStatus = await svc.daybookStatus(auth, month);
    assert.ok(!JSON.stringify(partialStatus.job).includes("Original हिन्दी product"));
    // A recovering durable claim rotates the lease but preserves acknowledged batches.
    const staged = await prisma.tallyDaybookJob.findUniqueOrThrow({ where: { id: ids.jobId } });
    const recovered = await claim(staged.claimRequestId!);
    assert.equal(recovered.job!.id, ids.jobId);
    await assert.rejects(call(firstBatch), /no longer active/);
    ids.leaseToken = recovered.job!.leaseToken;
    begin.leaseToken = ids.leaseToken;
    complete.leaseToken = ids.leaseToken;
    await call(begin);
    // Out-of-order arrival is reassembled by sequence, never arrival order.
    for (const batch of batches.slice(1).reverse()) await call({ ...batch, ...ids });
    await prisma.tallyDaybookJob.update({
      where: { id: ids.jobId },
      data: { leaseExpiresAt: new Date(Date.now() + 1000) },
    });
    await call({ ...batches[0], ...ids });
    assert.ok(
      +(await prisma.tallyDaybookJob.findUniqueOrThrow({ where: { id: ids.jobId } }))
        .leaseExpiresAt! >
        Date.now() + 5 * 60 * 1000,
    );
    assert.ok((await call(complete)).ok);
    assert.ok(((await call(complete)) as { duplicate?: boolean }).duplicate); // lost completion reply
    assert.ok(((await call(begin)) as { duplicate?: boolean }).duplicate); // restarted outbox after completion
    assert.equal(await prisma.tallyDaybookChunk.count({ where: { jobId: ids.jobId } }), 0);
    const saved = await prisma.tallyDaybookJob.findUniqueOrThrow({ where: { id: ids.jobId } });
    const productSummary = saved.summary as { _daybookProducts: { capture: typeof bigProducts } };
    assert.equal(productSummary._daybookProducts.capture.status, "complete");
    assert.equal(productSummary._daybookProducts.capture.vouchers[0].items.length, 6000);
    assert.equal(
      productSummary._daybookProducts.capture.vouchers[1].items[5999].quantity,
      "-1.000000",
    );
    assert.equal(
      productSummary._daybookProducts.capture.vouchers[0].items[0].stockItemName,
      bigProducts.vouchers[0].items[0].stockItemName,
    );
    assert.equal((await values()).liveRecovery.toFixed(2), "13.25");
    assert.equal((await values()).srCr.toFixed(2), "10.00");
    assert.ok(
      !(
        "_daybookProducts" in
        ((await svc.daybookStatus(auth, month)).published!.summary as Record<string, unknown>)
      ),
    );
    // Corrupt complete content cannot replace published figures and is cleaned up.
    const corruptIds = await newBatchJob();
    const corruptManifest = { ...manifest, sha256: "1".repeat(64) };
    await call({ action: "begin", ...corruptIds, manifest: corruptManifest });
    for (const batch of batches) await call({ ...batch, ...corruptIds });
    assert.ok(
      (await call({ action: "complete", ...corruptIds, uploadHash: corruptManifest.sha256 }))
        .rejected,
    );
    assert.equal(
      (await prisma.tallyDaybookJob.findUniqueOrThrow({ where: { id: corruptIds.jobId } })).error,
      "DAYBOOK_UPLOAD_CHECKSUM_MISMATCH",
    );
    assert.equal(await prisma.tallyDaybookChunk.count({ where: { jobId: corruptIds.jobId } }), 0);
    assert.equal((await svc.daybookStatus(auth, month)).published!.id, ids.jobId);
    // Explicit cancellation/failure and expired abandoned uploads remove staged data.
    for (const expired of [false, true]) {
      const abandoned = await newBatchJob();
      await call({ action: "begin", ...abandoned, manifest });
      await call({ ...batches[0], ...abandoned });
      if (expired) {
        await prisma.tallyDaybookJob.update({
          where: { id: abandoned.jobId },
          data: { leaseExpiresAt: new Date(0) },
        });
        await assert.rejects(call({ ...batches[1], ...abandoned }), /expired/);
        await svc.requestDaybookRefresh(auth, month);
      } else await call({ action: "fail", ...abandoned, code: "TEST_UPLOAD_FAILED" });
      assert.equal(await prisma.tallyDaybookChunk.count({ where: { jobId: abandoned.jobId } }), 0);
    }
    console.log(
      "Daybook Python >4MiB batch transport: complete products, resume/lease rotation, missing/corrupt/duplicate/out-of-order batches, atomic financial preservation, replay and cleanup: PASS",
    );
  }
  const cancellation = await refresh(vouchers.slice(2));
  assert.ok(cancellation.reply.ok);
  row = await values();
  assert.equal(row.liveRecovery.toFixed(2), "0.00");
  assert.equal(row.srCr.toFixed(2), "10.00");
  assert.equal(
    (await recovery.latestReceiptAsOfByDealer([dealerId], new Date(last))).has(dealerId),
    false,
  );
  assert.equal((await report.loadEffectiveLastPayments([dealerId], last)).has(dealerId), false);
  const empty = await refresh([]);
  assert.ok(empty.reply.ok);
  assert.equal((await values()).srCr.toFixed(2), "0.00");
  await testRecoveryDiagnostic();
  // Range is a read-only union of independently authorized monthly publications.
  {
    const months = ["2026-04", "2026-05", "2026-06"];
    await prisma.tallyDaybookJob.deleteMany({
      where: { connectionId: id, monthKey: { in: months } },
    });
    const finance = async () =>
      JSON.stringify({
        recovery: await values(),
        monthly: await prisma.monthlyEntry.findMany({ orderBy: { id: "asc" } }),
        lastPayment: [...(await report.loadEffectiveLastPayments([dealerId], today)).entries()],
      });
    const financialBefore = await finance();
    await assert.rejects(
      svc.daybookRangeStatus({ ...auth, role: Role.SALES_OFFICER }, months[0], months[1]),
      /Super Admin/,
    );
    await assert.rejects(
      svc.requestDaybookRangeRefresh({ ...auth, role: Role.SALES_OFFICER }, months[0], months[1]),
      /Super Admin/,
    );
    const job = async (key: string, status: "SUCCEEDED" | "FAILED", order: number) =>
      prisma.tallyDaybookJob.create({
        data: {
          connectionId: id,
          ...salesPeriod(key, today),
          status,
          createdAt: new Date(Date.UTC(2026, 10, 1, 0, order)),
          completedAt: new Date(Date.UTC(2026, 10, 1, 0, order)),
          error: status === "FAILED" ? "TEST_RANGE_FAILED" : null,
          summary: {
            coverage: "all_vouchers",
            marker: order,
            dealerRows: [],
            _daybookProducts: { privateEvidence: "not included in polling" },
          },
        },
      });
    await job(months[0], "SUCCEEDED", 1);
    const latestApril = await job(months[0], "SUCCEEDED", 2);
    await job(months[0], "FAILED", 3);
    const latestMay = await job(months[1], "SUCCEEDED", 1);
    const disabledConnection = await prisma.tallyConnection.create({
      data: {
        companyName: "Range other company",
        anchorName: "Other",
        anchorGuid: prefix + "-0000fffe",
        credentialHash: hashSales("disabled-range"),
        authorizedById: auth.userId,
        enabled: false,
      },
    });
    await prisma.tallyDaybookJob.create({
      data: {
        connectionId: disabledConnection.id,
        ...salesPeriod(months[2], today),
        status: "SUCCEEDED",
        completedAt: new Date(),
        summary: { marker: "wrong company" },
      },
    });
    const range = await svc.daybookRangeStatus(auth, months[0], months[2]);
    assert.deepEqual(
      Array.from(range.months, (entry) => entry.month),
      months,
    );
    assert.equal(range.months[0].published!.id, latestApril.id);
    assert.equal(range.months[0].job!.error, "TEST_RANGE_FAILED");
    assert.equal(range.months[1].published!.id, latestMay.id);
    assert.equal(range.months[2].published, null, "other company cannot fill a missing month");
    assert.ok(!("_daybookProducts" in (range.months[0].published!.summary as object)));
    assert.ok(!("_daybookProducts" in (range.months[0].job!.summary as object)));
    assert.equal((await svc.daybookStatus(auth, months[0])).published!.id, latestApril.id);
    for (const [from, to] of [
      ["2026-05", "2026-04"],
      ["2026-03", "2026-04"],
      ["bad", "2026-05"],
      ["2026-04", "2027-04"],
    ]) {
      await assert.rejects(svc.daybookRangeStatus(auth, from, to), /From\/To month/);
      await assert.rejects(svc.requestDaybookRangeRefresh(auth, from, to), /From\/To month/);
    }
    await prisma.tallyConnection.update({ where: { id }, data: { enabled: false } });
    const disconnected = await svc.daybookRangeStatus(auth, months[0], months[2]);
    assert.equal(disconnected.configured, false);
    assert.ok(disconnected.months.every((entry) => entry.published === null));
    await assert.rejects(svc.requestDaybookRangeRefresh(auth, months[0], months[2]), /Configure/);
    await prisma.tallyConnection.update({ where: { id }, data: { enabled: true } });
    // Overlapping range and legacy single-month requests share the same queue lock.
    await Promise.all([
      svc.requestDaybookRangeRefresh(auth, months[0], months[2]),
      svc.requestDaybookRangeRefresh(auth, months[1], months[2]),
      svc.requestDaybookRefresh(auth, months[1]),
    ]);
    const queued = await prisma.tallyDaybookJob.findMany({
      where: { connectionId: id, monthKey: { in: months }, status: "QUEUED" },
      orderBy: { monthKey: "asc" },
    });
    assert.deepEqual(
      queued.map((entry) => entry.monthKey),
      months,
    );
    assert.equal(queued[0].fromDate, "2026-04-01");
    assert.equal(queued[0].throughDate, "2026-04-30");
    assert.equal(queued[2].throughDate, "2026-06-30");
    assert.equal(
      (await svc.daybookRangeStatus(auth, months[0], months[2])).months[0].published!.id,
      latestApril.id,
    );
    assert.equal(
      await finance(),
      financialBefore,
      "range reads/queue requests cannot change financial figures",
    );
    console.log(
      "Daybook month range: latest success, missing/company isolation, validation, overlapping queue idempotence and financial preservation passed.",
    );
  }
  approved = false;
  await assert.rejects(svc.requestDaybookRefresh(auth, month), /not enabled on this site/);
  await assert.rejects(svc.daybookRangeStatus(auth, "2026-04", "2026-05"), /not enabled on this site/);
  await assert.rejects(svc.requestDaybookRangeRefresh(auth, "2026-04", "2026-05"), /not enabled on this site/);
  assert.equal(
    (await recovery.latestReceiptAsOfByDealer([dealerId], new Date(last))).get(dealerId)?.amount,
    999,
  );
  console.log(
    "Daybook queue, replay, month replacement, holds, coverage, and Last Payment passed.",
  );
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
