/** Statement, capture, scheduling, PDF and permission rules of Dealers & Ledgers. All data here is made up. */
import assert from "node:assert/strict";
import { inflateSync } from "node:zlib";
import { Role } from "@prisma/client";
import { buildStatement as build, formatAmount, formatBalance, monthsBetween, previousMonth, type LedgerLine, type MonthCapture } from "./statement";
import { ledgerLines, paise, validateLedgerCapture, type LedgerCapture } from "./capture";
import { resolveAccounts, type LinkedNames } from "./accounts";
import { nextLedgerMonth } from "./schedule";
import { inFilter, NONE, officerOptions, searchDealers, stateOptions, validFilter, withOfficer, withState } from "./dealer-filter";
import { statementPdf, type PdfInput } from "./pdf";
import { mayEnterPage, moduleForPage } from "@/features/accounts/permissions";
import { apiPermission } from "@/features/accounts/route-permissions";
import { navForRole } from "@/features/navigation/nav";

const balances = (entries: Record<string, [string, string]>) =>
  new Map(Object.entries(entries).map(([guid, [opening, closing]]) => [guid, { name: `Ledger ${guid}`, opening: paise(opening), closing: paise(closing) }]));
const month = (monthKey: string, throughDate: string, values: Record<string, [string, string]>): MonthCapture => ({ monthKey, throughDate, balances: balances(values) });
let master = 0;
const line = (date: string, amount: string, guid = "a", extra: Partial<LedgerLine> = {}): LedgerLine => {
  master += 1;
  return { voucherGuid: `v${master}`, guid, date, masterId: BigInt(master), amount: paise(amount), particulars: "Sales", voucherType: "Sales", voucherNumber: String(master), ...extra };
};

const account = (guid: string) => ({ guid, name: `Ledger ${guid}` });
const buildStatement = (input: Omit<Parameters<typeof build>[0], "accounts">, ...guids: string[]) =>
  build({ accounts: (guids.length ? guids : ["a"]).map(account), ...input });
const april = month("2026-04", "2026-04-30", { a: ["100.00", "600.00"] });
const may = month("2026-05", "2026-05-31", { a: ["100.00", "-50.00"] });
const lines = [line("2026-04-10", "900.00"), line("2026-04-20", "-400.00"), line("2026-05-05", "-650.00")];
const today = "2026-12-23";

// Full period: opening, running balance with Dr/Cr, totals without the opening balance, closing.
{
  const s = buildStatement({ from: "2026-04-01", to: "2026-05-31", today, months: [april, may], lines });
  assert.deepEqual(s.issues, []);
  assert.equal(s.opening, paise("100.00"));
  assert.deepEqual(s.rows.map((r) => formatBalance(r.balance)), ["1,000.00 Dr", "600.00 Dr", "50.00 Cr"]);
  assert.equal(s.totalDebit, paise("900.00"));
  assert.equal(s.totalCredit, paise("1050.00"));
  assert.equal(s.closing, paise("-50.00"));
  assert.equal(s.through, "2026-05-31");
  assert.ok(s.reconciled);
}
// A range starting mid-month carries the earlier movements into its opening balance.
{
  const s = buildStatement({ from: "2026-04-15", to: "2026-04-30", today, months: [april], lines });
  assert.equal(s.opening, paise("1000.00"));
  assert.equal(s.rows.length, 1);
  assert.equal(s.closing, paise("600.00"));
}
// A later month takes its opening from the previous month's closing.
{
  const s = buildStatement({ from: "2026-05-01", to: "2026-05-31", today, months: [april, may], lines: lines.slice(2) });
  assert.equal(s.opening, paise("600.00"));
  assert.equal(s.closing, paise("-50.00"));
  assert.ok(s.reconciled);
}
// A credit opening balance.
{
  const s = buildStatement({ from: "2026-04-01", to: "2026-04-30", today, months: [month("2026-04", "2026-04-30", { a: ["-250.50", "-50.50"] })], lines: [line("2026-04-02", "200.00")] });
  assert.equal(formatBalance(s.opening), "250.50 Cr");
  assert.equal(formatBalance(s.closing), "50.50 Cr");
  assert.ok(s.reconciled);
}
// An unsynced month is reported; nothing is invented and balances stay unknown rather than zero.
{
  const s = buildStatement({ from: "2026-05-01", to: "2026-05-31", today, months: [may], lines: lines.slice(2) });
  assert.equal(s.opening, null);
  assert.equal(s.closing, null);
  assert.equal(formatBalance(s.opening), "Not available");
  assert.equal(s.rows[0].balance, null);
  assert.ok(!s.reconciled);
  const gap = buildStatement({ from: "2026-04-01", to: "2026-06-30", today, months: [april, may], lines });
  assert.match(gap.issues.join(" "), /June 2026 has not been synced/);
  assert.equal(gap.closing, null);
  assert.equal(gap.through, "2026-05-31");
  // Balances stand up to the gap and are unknown from there on.
  assert.deepEqual(gap.rows.map((r) => formatBalance(r.balance)), ["1,000.00 Dr", "600.00 Dr", "50.00 Cr"]);
  const hole = buildStatement({ from: "2026-04-01", to: "2026-06-30", today, months: [april, month("2026-06", "2026-06-30", { a: ["100.00", "-50.00"] })], lines: [...lines.slice(0, 2), line("2026-06-02", "10.00")] });
  assert.deepEqual(hole.rows.map((r) => formatBalance(r.balance)), ["1,000.00 Dr", "600.00 Dr", "Not available"]);
}
// Transactions that do not add up to Tally's closing balance are never called reconciled.
{
  const s = buildStatement({ from: "2026-04-01", to: "2026-04-30", today, months: [april], lines: lines.slice(0, 1) });
  assert.match(s.issues.join(" "), /do not add up/);
  assert.ok(!s.reconciled);
}
// A month read before it ended is flagged once later days are asked for.
{
  const early = month("2026-04", "2026-04-15", { a: ["100.00", "1000.00"] });
  const s = buildStatement({ from: "2026-04-01", to: "2026-04-30", today, months: [early], lines: lines.slice(0, 1) });
  assert.match(s.issues.join(" "), /synced only up to 15\/04\/2026/);
  assert.equal(formatBalance(s.rows[0].balance), "1,000.00 Dr");
  assert.equal(s.closing, null, "nothing after the 15th is known, so neither is the closing balance");
  assert.equal(s.through, "2026-04-15");
}
// Two ledgers of one dealer: each opening and movement counted once; same-date rows keep Tally's order.
{
  const two = month("2026-04", "2026-04-30", { a: ["100.00", "150.00"], b: ["-30.00", "-10.00"] });
  const first = line("2026-04-10", "50.00", "a");
  const second = line("2026-04-10", "20.00", "b");
  const s = buildStatement({ from: "2026-04-01", to: "2026-04-30", today, months: [two], lines: [second, first] }, "a", "b");
  assert.equal(s.opening, paise("70.00"));
  assert.equal(s.closing, paise("140.00"));
  assert.deepEqual(s.rows.map((r) => r.guid), ["a", "b"]);
  assert.ok(s.reconciled);
}
// A previous financial year with nothing captured shows as unavailable.
{
  const s = build({ from: "2025-04-01", to: "2026-03-31", today, accounts: [], months: [], lines: [] });
  assert.equal(s.opening, null);
  assert.deepEqual(s.issues, ["April 2025 to March 2026 have not been synced from Tally."], "one plain message when nothing has been read");
  const partly = buildStatement({ from: "2026-04-01", to: "2026-04-30", today, months: [april], lines: [], accounts: [] } as unknown as Parameters<typeof buildStatement>[0]);
  assert.match(partly.issues[0], /No Tally ledger is captured/);
}

// ---- Every linked account must be present in every month the statement needs ----
const both = month("2026-04", "2026-04-30", { a: ["100.00", "150.00"], b: ["-30.00", "-10.00"] });
const onlyA = month("2026-04", "2026-04-30", { a: ["100.00", "150.00"] });
const moves = [line("2026-04-10", "50.00", "a"), line("2026-04-11", "20.00", "b")];
const aprilRange = { from: "2026-04-01", to: "2026-04-30", today };
{ // 1. Both captured.
  const s = buildStatement({ ...aprilRange, months: [both], lines: moves }, "a", "b");
  assert.ok(s.reconciled);
  assert.equal(s.closing, paise("140.00"));
}
{ // 2. The audited failure: account B is linked but was never captured.
  const s = buildStatement({ ...aprilRange, months: [onlyA], lines: moves.slice(0, 1) }, "a", "b");
  assert.ok(!s.reconciled);
  assert.match(s.issues.join(" "), /Ledger b was not in the April 2026 data/);
  assert.equal(s.opening, null);
  assert.equal(s.closing, null);
  assert.equal(s.rows[0].balance, null);
  assert.equal(s.totalDebit, paise("50.00"), "the known transactions stay visible");
}
{ // 3. Neither captured.
  const s = buildStatement({ ...aprilRange, months: [month("2026-04", "2026-04-30", {})], lines: [] }, "a", "b");
  assert.ok(!s.reconciled);
  assert.equal(s.issues.length, 2);
  assert.equal(s.opening, null);
}
{ // 4. A zero balance counts when Tally itself reported the zero.
  const s = buildStatement({ ...aprilRange, months: [month("2026-04", "2026-04-30", { a: ["100.00", "150.00"], b: ["0.00", "0.00"] })], lines: moves.slice(0, 1) }, "a", "b");
  assert.ok(s.reconciled);
  assert.equal(s.closing, paise("150.00"));
}
{ // 8 and 9. A missing previous month, in full and for a range starting inside a month.
  for (const from of ["2026-05-01", "2026-05-04"]) {
    const s = buildStatement({ from, to: "2026-05-31", today, months: [may], lines: lines.slice(2) });
    assert.ok(!s.reconciled);
    assert.equal(s.opening, null);
    assert.match(s.issues.join(" "), /opening balance needs April 2026/);
  }
  const cut = buildStatement({ from: "2026-05-01", to: "2026-05-31", today, months: [month("2026-04", "2026-04-20", { a: ["100.00", "600.00"] }), may], lines: lines.slice(2) });
  assert.equal(cut.opening, null, "a previous month read before it ended does not prove its closing balance");
  assert.match(cut.issues.join(" "), /all of April 2026, which is synced only up to 20\/04\/2026/);
  const part = buildStatement({ from: "2026-05-04", to: "2026-05-31", today, months: [april, may], lines: lines.slice(2) });
  assert.ok(part.reconciled);
  const short = buildStatement({ from: "2026-05-25", to: "2026-05-31", today, months: [april, month("2026-05", "2026-05-20", { a: ["100.00", "-50.00"] })], lines: lines.slice(2) });
  assert.equal(short.opening, null, "the days before the range were not all read");
}
{ // 10. A ledger created in May: Tally lists it in April with explicit zeros once April is read again.
  const mayBoth = month("2026-05", "2026-05-31", { a: ["100.00", "150.00"], b: ["0.00", "70.00"] });
  const all = [moves[0], line("2026-05-09", "70.00", "b")];
  const range = { from: "2026-04-01", to: "2026-05-31", today, lines: all };
  const reread = buildStatement({ ...range, months: [month("2026-04", "2026-04-30", { a: ["100.00", "150.00"], b: ["0.00", "0.00"] }), mayBoth] }, "a", "b");
  assert.ok(reread.reconciled);
  assert.equal(reread.closing, paise("220.00"));
  const older = buildStatement({ ...range, months: [onlyA, mayBoth] }, "a", "b");
  assert.ok(!older.reconciled);
  assert.match(older.issues.join(" "), /Ledger b was not in the April 2026 data/);
}
{ // 11. Missing from one required month only.
  const at = (key: string, end: string, b?: [string, string]) => month(key, end, { a: ["100.00", "150.00"], ...(b ? { b } : {}) });
  const s = buildStatement({ from: "2026-04-01", to: "2026-06-30", today, lines: moves, months: [both, at("2026-05", "2026-05-31"), at("2026-06", "2026-06-30", ["-30.00", "-10.00"])] }, "a", "b");
  assert.deepEqual(s.issues, ["Ledger b was not in the May 2026 data read from Tally, so its balance for that period is not known."]);
  assert.equal(formatBalance(s.rows[1].balance), "140.00 Dr", "April is still established");
  assert.equal(s.closing, null);
}
{ // An unresolved link keeps every balance unknown even when the resolved account adds up.
  const s = build({ ...aprilRange, accounts: [account("a")], problems: ["No Tally ledger named \"B\""], months: [onlyA], lines: moves.slice(0, 1) });
  assert.ok(!s.reconciled);
  assert.equal(s.closing, null);
  assert.equal(s.opening, null);
}

// ---- Which ledgers belong to the dealer ----
{
  const base: LinkedNames = { dealerName: "Sample Agro", aliases: ["Sample Agro", "Sample Traders"], names: [], bindings: [], taken: new Set(), sharesName: false };
  const names = [{ guid: "g1", name: "Sample Agro" }, { guid: "g2", name: "Sample Traders" }];
  const guidsOf = (input: Partial<LinkedNames>) => resolveAccounts({ ...base, ...input }).accounts.map((a) => a.guid);
  assert.deepEqual(guidsOf({ names }), ["g1", "g2"], "two live accounts stay two");
  const missing = resolveAccounts({ ...base, names: names.slice(0, 1) });
  assert.deepEqual(missing.accounts.map((a) => a.guid), ["g1"]);
  assert.match(missing.problems[0], /No Tally ledger named "Sample Traders"/);
  // 5. Two names, one GUID.
  assert.deepEqual(guidsOf({ names: [names[0], { guid: "g1", name: "Sample Traders" }] }), ["g1"]);
  // 6. Renamed: the old linked name still leads to the ledger, by capture history or by the Aging binding.
  assert.deepEqual(guidsOf({ aliases: ["Sample Agro (Old)"], names: [{ guid: "g1", name: "Sample Agro (Old)" }, { guid: "g1", name: "Sample Agro New" }] }), ["g1"]);
  assert.deepEqual(guidsOf({ aliases: ["Sample Agro (Old)"], names: [{ guid: "g1", name: "Sample Agro New" }], bindings: [{ aliasKey: "sampleagroold", guid: "g1" }] }), ["g1"]);
  // 7. One name, two ledgers.
  const twice = resolveAccounts({ ...base, aliases: ["Sample Agro"], names: [names[0], { guid: "g9", name: "Sample Agro" }] });
  assert.deepEqual(twice.accounts, []);
  assert.match(twice.problems[0], /More than one Tally ledger/);
  // Spelling settles two ledgers whose names differ only in punctuation.
  assert.deepEqual(guidsOf({ aliases: ["Sample-Agro"], names: [names[0], { guid: "g9", name: "Sample-Agro" }] }), ["g9"]);
  // A ledger that is another dealer's under a different name is never shown here.
  const other = resolveAccounts({ ...base, aliases: ["Sample Agro"], names: [names[0], { guid: "g1", name: "Other Dealer" }], taken: new Set(["otherdealer"]) });
  assert.deepEqual(other.accounts, []);
  assert.match(other.problems[0], /linked to another dealer/);
  // Without links the dealer's own name is used, unless another dealer has the same name.
  assert.deepEqual(guidsOf({ aliases: [], names }), ["g1"]);
  assert.match(resolveAccounts({ ...base, aliases: [], names, sharesName: true }).problems[0], /Another dealer is also named/);
  assert.match(resolveAccounts({ ...base, aliases: [] }).problems[0], /No Tally ledger named/);
}
assert.deepEqual(monthsBetween("2026-11-15", "2027-01-02"), ["2026-11", "2026-12", "2027-01"]);
assert.equal(previousMonth("2027-01"), "2026-12");
assert.equal(formatAmount(paise("12345678.05")), "1,23,45,678.05");
assert.equal(formatAmount(paise("999.00")), "999.00");

// Capture: Tally's sign is flipped, duplicate lines of a voucher are netted, cancelled vouchers post nothing.
const prefix = "11111111-2222-3333-4444-555555555555";
const guid = (n: number) => `${prefix}-${String(n).padStart(8, "0")}`;
const entry = (ledger: string, amount: string) => ({ ledger, amount, bills: [], bank: [] });
const voucher = (n: number, entries: ReturnType<typeof entry>[], extra = {}) => ({
  guid: guid(n), masterId: String(n), date: "2026-04-10", voucherType: "Sales", voucherNumber: `S${n}`, partyName: "Sample Agro", narration: "",
  cancelled: false, optional: false, complete: true, entries, items: [], ...extra,
});
const capture: LedgerCapture = {
  version: "ledger.capture.v1", companyName: "Test Co", month: "2026-04", fromDate: "2026-04-01", throughDate: "2026-04-30",
  observedAt: "2026-05-01T05:00:00+00:00", company: { name: "Test Co", address: [], phone: "", email: "" },
  ledgers: [{ name: "Sample Agro", guid: guid(900), opening: "0.00", closing: "-150.00", address: [], phone: "" }],
  vouchers: [
    voucher(1, [entry("Sample Agro", "-100.00"), entry("Sales", "100.00")]),
    voucher(2, [entry("sample agro", "-30.00"), entry("Sample Agro", "-20.00"), entry("CGST", "25.00"), entry("SGST", "25.00")]),
    voucher(3, [entry("Sample Agro", "-99.00"), entry("Sales", "99.00")], { cancelled: true }),
    voucher(4, [entry("Sample Agro", "-99.00"), entry("Sales", "99.00")], { optional: true }),
  ],
};
assert.deepEqual(ledgerLines(capture).map((l) => [l.voucherGuid, l.amount, l.particulars]), [
  [guid(1), "100.00", "Sales"],
  [guid(2), "50.00", "(as per details)"],
]);
const jobContext = { companyName: "Test Co", anchorGuid: guid(900), monthKey: "2026-04", fromDate: "2026-04-01", throughDate: "2026-04-30", startedAt: new Date("2026-05-01T04:59:00Z") };
const now = new Date("2026-05-01T05:01:00Z");
assert.equal(validateLedgerCapture(capture, jobContext, now).vouchers.length, 4);
assert.throws(() => validateLedgerCapture(capture, { ...jobContext, companyName: "Other" }, now), /CONTEXT/);
assert.throws(() => validateLedgerCapture({ ...capture, vouchers: [voucher(1, [], { date: "2026-05-01" })] }, jobContext, now), /OUTSIDE_MONTH/);
assert.throws(() => validateLedgerCapture({ ...capture, vouchers: [voucher(1, []), voucher(1, [])] }, jobContext, now), /VOUCHER_IDENTITY/);
assert.throws(() => validateLedgerCapture(capture, { ...jobContext, anchorGuid: "99999999-2222-3333-4444-555555555555-00000001" }, now), /IDENTITY/);

// Scheduling: the open month, then months never read, then stale closed months.
{
  const at = new Date("2026-06-10T06:00:00Z");
  const saved = (monthKey: string, throughDate: string, minutesAgo: number) => ({ monthKey, throughDate, observedAt: new Date(+at - minutesAgo * 60_000), publishedAt: new Date(+at - minutesAgo * 60_000) });
  assert.equal(nextLedgerMonth("2026-06-10", at, [], new Set()), "2026-06");
  assert.equal(nextLedgerMonth("2026-06-10", at, [saved("2026-06", "2026-06-10", 5)], new Set()), "2026-05");
  const all = [saved("2026-06", "2026-06-10", 5), saved("2026-05", "2026-05-31", 60), saved("2026-04", "2026-04-30", 60)];
  assert.equal(nextLedgerMonth("2026-06-10", at, all, new Set()), null);
  assert.equal(nextLedgerMonth("2026-06-10", at, [all[0], saved("2026-05", "2026-05-20", 60), all[2]], new Set()), "2026-05");
  assert.equal(nextLedgerMonth("2026-06-10", at, [all[0], all[1], saved("2026-04", "2026-04-30", 1500)], new Set()), "2026-04");
  assert.equal(nextLedgerMonth("2026-06-10", at, [], new Set(["2026-06"])), "2026-05");
  assert.equal(nextLedgerMonth("2026-03-10", at, [], new Set()), null);

  // The open month keeps pace with Aging, Sales and Daybook: every 15 minutes, or as soon as one of them is ahead.
  const next = (minutesAgo: number, others: [string, number][] = [], rest = all.slice(1)) =>
    nextLedgerMonth("2026-06-10", at, [saved("2026-06", "2026-06-10", minutesAgo), ...rest], new Set(), new Map(others.map(([m, ago]) => [m, new Date(+at - ago * 60_000)])));
  assert.equal(next(14), null);
  assert.equal(next(15), "2026-06");
  assert.equal(next(8, [["2026-06", 1]]), "2026-06", "Sales or Daybook read after the ledger");
  assert.equal(next(8, [["2026-06", 9]]), null, "the ledger is already newer");
  assert.equal(next(4, [["2026-06", 1]]), null, "rests five minutes after a read");
  assert.equal(next(4, [["2026-06", 1]], [saved("2026-05", "2026-05-31", 60)]), "2026-04", "the rest lets a missing month in");
  assert.equal(next(4, [["2026-04", 1]]), "2026-04", "a closed month refreshed elsewhere follows");
}

// Access to the page and its API.
const custom = (permissions: Record<string, string[]>) => ({ role: Role.CUSTOM_ADMIN, permissions });
assert.equal(moduleForPage("/dealer-ledger"), "dealerLedger");
assert.ok(mayEnterPage(custom({ dealerLedger: ["read"] }), "/dealer-ledger"));
assert.ok(!mayEnterPage(custom({ dealers: ["read"] }), "/dealer-ledger"), "the dealer directory grant does not open account statements");
assert.deepEqual(apiPermission("/api/dealer-ledger/dealers", "GET"), ["dealerLedger", "read"]);
assert.deepEqual(apiPermission("/api/dealer-ledger/dealers/x/vouchers", "GET"), ["dealerLedger", "read"]);
assert.deepEqual(apiPermission("/api/dealer-ledger/dealers/x/pdf", "POST"), ["dealerLedger", "export"]);
assert.deepEqual(apiPermission("/api/dealer-ledger/sync", "POST"), ["tallyConnection", "refresh"]);
assert.equal(apiPermission("/api/dealer-ledger/dealers/x", "DELETE"), null);
for (const role of [Role.SALES_OFFICER, Role.REGIONAL_MANAGER, Role.SUPER_ADMIN])
  assert.ok(JSON.stringify(navForRole(role)).includes("/dealer-ledger"), `sidebar entry for ${role}`);

// PDF: pages, repeated headings, chosen details only, and the incomplete notice.
function pdfText(input: PdfInput) {
  const bytes = statementPdf(input);
  const raw = bytes.toString("latin1");
  assert.ok(raw.startsWith("%PDF-1.4") && raw.trimEnd().endsWith("%%EOF"));
  // Every cross-reference offset points at its object.
  const xref = Number(/startxref\n(\d+)/.exec(raw)![1]);
  const offsets = [...raw.slice(xref).matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]));
  offsets.forEach((offset, i) => assert.ok(raw.startsWith(`${i + 1} 0 obj`, offset), `object ${i + 1}`));
  const pages = [...raw.matchAll(/\/Length (\d+) \/Filter \/FlateDecode >>\nstream\n/g)].map((m) => {
    const start = m.index! + m[0].length;
    const content = inflateSync(bytes.subarray(start, start + Number(m[1]))).toString("latin1");
    return [...content.matchAll(/<([0-9a-f]+)> Tj/g)].map((t) => Buffer.from(t[1], "hex").toString("latin1")).join("\n");
  });
  return pages;
}
const rows = Array.from({ length: 150 }, (_, i) => ({
  key: `k${i}`, date: "2026-04-10", particulars: "Sales Accounts", voucherType: "CREDIT SALE", voucherNumber: `INV/${i}`,
  ledgerName: "Sample Agro", debit: "10.00", credit: null, balance: `${(i + 1) * 10}.00`,
}));
const detail = {
  key: "k3", voucherGuid: guid(1), masterId: "1", voucherNumber: "INV/3", voucherType: "CREDIT SALE", ledgerName: "Sample Agro",
  narration: "Delivered by road ₹ नमस्ते", complete: true, statementReconciled: true,
  items: [{ name: "SAMPLE PRODUCT 10X1LTR", actualQty: "10 LITRE", billedQty: "10 LITRE", rate: "794.00/LITRE", amount: "-7940.00", discount: "" }],
  entries: [{ ledger: "CGST", amount: "-19850", bills: [], bank: [] }],
};
const input: PdfInput = {
  company: { name: "Sample Company", address: ["1 Road"], phone: "000", email: "" },
  dealer: { id: "d", name: "Sample Agro", address: "Main Road", mobile: "", status: "ACTIVE", officer: "o", manager: "", team: "", ledgerNames: ["Sample Agro"], combined: false },
  from: "2026-04-01", to: "2026-04-30", generatedAt: new Date("2026-05-01T05:00:00Z"), syncedAt: "2026-05-01T04:00:00Z", through: "2026-04-30",
  opening: "0.00", closing: "1500.00", totalDebit: "1500.00", totalCredit: "0.00", issues: [], rows, details: new Map([["k3", detail]]),
};
{
  const pages = pdfText(input);
  assert.ok(pages.length >= 3);
  pages.forEach((page, i) => {
    assert.ok(page.includes("Voucher Type") && page.includes("Balance"), `headings on page ${i + 1}`);
    assert.ok(page.includes(`Page ${i + 1} of ${pages.length}`));
  });
  const all = pages.join("\n");
  for (let i = 0; i < 150; i++) assert.equal(all.split(`\nINV/${i}\n`).length, 2, `row ${i} appears once`);
  assert.ok(all.includes("SAMPLE PRODUCT 10X1LTR") && all.includes("7,940.00") && all.includes("198.50 Cr"));
  assert.ok(all.includes("Delivered by road Rs. ??????"), "characters outside the font are marked, not dropped");
  assert.ok(all.includes("Opening Balance") && all.includes("Closing Balance") && all.includes("1,500.00 Dr"));
  assert.ok(!all.includes("INCOMPLETE"));
  assert.ok(!pdfText({ ...input, details: new Map() }).join("\n").includes("SAMPLE PRODUCT"), "collapsed rows stay compact");
  const partial = pdfText({ ...input, issues: ["May 2026 has not been synced from Tally."], closing: null }).join("\n");
  assert.ok(partial.includes("INCOMPLETE STATEMENT") && partial.includes("May 2026") && partial.includes("Not available"));
}

// Linked filters: State narrows officers and dealers, an officer narrows dealers and brings their state.
{
  const d = (id: string, state: string, officer: string, extra = {}) => ({
    id, name: `Dealer ${id}`, place: "Sample Town", mobile: "", officerId: officer && `o-${officer}`, officer: officer || "Unassigned",
    stateId: state && `s-${state}`, state, tallyNames: [] as string[], inactive: false, ...extra,
  });
  const all = [d("1", "UP", "Asha"), d("2", "UP", "Bina"), d("3", "MP", "Chand", { tallyNames: ["OLD SAMPLE NAME"] }), d("4", "", "", { inactive: true }), d("5", "MP", "Chand"), d("6", "", "Dev")];
  const none = { stateId: "", officerId: "" };
  const ids = (f: typeof none) => all.filter((x) => inFilter(x, f)).map((x) => x.id).join("");
  assert.deepEqual(stateOptions(all).map((o) => o.label), ["MP", "UP", "No state"]);
  assert.deepEqual(officerOptions(all, "").map((o) => o.label), ["Asha", "Bina", "Chand", "Dev", "Unassigned"]);
  assert.deepEqual(officerOptions(all, "s-UP").map((o) => o.label), ["Asha", "Bina"]);
  assert.deepEqual(officerOptions(all, NONE).map((o) => o.label), ["Dev", "Unassigned"]);
  assert.equal(ids(none), "123456", "no filter hides no dealer, inactive and unassigned included");
  assert.equal(ids({ stateId: "s-UP", officerId: "" }), "12");
  assert.equal(ids({ stateId: "", officerId: NONE }), "4");
  assert.deepEqual(withOfficer(all, none, "o-Chand"), { stateId: "s-MP", officerId: "o-Chand" });
  assert.deepEqual(withOfficer(all, { stateId: "s-MP", officerId: "o-Chand" }, ""), { stateId: "s-MP", officerId: "" });
  assert.deepEqual(withState(all, { stateId: "s-MP", officerId: "o-Chand" }, "s-UP"), { stateId: "s-UP", officerId: "" });
  assert.deepEqual(withState(all, { stateId: "s-MP", officerId: "o-Chand" }, ""), { stateId: "", officerId: "o-Chand" });
  assert.deepEqual(validFilter(all, { stateId: "s-gone", officerId: "o-gone" }), none);
  assert.deepEqual(searchDealers(all, " sample old ").map((x) => x.id), ["3"], "words in any order, Tally names included");
  assert.deepEqual(searchDealers(all, "chand").map((x) => x.id), ["3", "5"]);
  assert.equal(searchDealers(all, "  ").length, 6);
  assert.equal(searchDealers(all, "nothing").length, 0);
}
console.log("ledger tests passed");
