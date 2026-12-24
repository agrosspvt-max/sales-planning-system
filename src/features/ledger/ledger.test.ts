/** Statement, capture, scheduling, PDF and permission rules of Dealers & Ledgers. All data here is made up. */
import assert from "node:assert/strict";
import { inflateSync } from "node:zlib";
import { Role } from "@prisma/client";
import { buildStatement as build, formatAmount, formatBalance, monthsBetween, previousMonth, type LedgerLine, type TallyBalance } from "./statement";
import { ledgerEntries, paise, validateLedgerBalances, validateLedgerVouchers } from "./capture";
import { resolveAccounts, type LinkedNames } from "./accounts";
import { balanceDay, failedReadNote, monthsToTryAgain, nextClosedMonth } from "./schedule";
import { inFilter, NONE, officerOptions, searchDealers, stateOptions, validFilter, withOfficer, withState } from "./dealer-filter";
import { statementPdf, type PdfInput } from "./pdf";
import { mayEnterPage, moduleForPage } from "@/features/accounts/permissions";
import { apiPermission } from "@/features/accounts/route-permissions";
import { navForRole } from "@/features/navigation/nav";

/** Tally's own figures: opening on 1 April, closing at the end of asOf. */
const figures = (entries: Record<string, [string, string, string]>): Map<string, TallyBalance> =>
  new Map(Object.entries(entries).map(([guid, [opening, closing, asOf]]) => [guid, { opening: paise(opening), closing: paise(closing), asOf }]));
const month = (monthKey: string, throughDate = `${monthKey}-${new Date(Date.UTC(+monthKey.slice(0, 4), +monthKey.slice(5), 0)).getUTCDate()}`) => ({ monthKey, throughDate });
const read = (...keys: string[]) => keys.map((k) => month(k));
let master = 0;
const line = (date: string, amount: string, guid = "a", extra: Partial<LedgerLine> = {}): LedgerLine => {
  master += 1;
  return { voucherGuid: `v${master}`, guid, date, masterId: BigInt(master), amount: paise(amount), particulars: "Sales", voucherType: "Sales", voucherNumber: String(master), ...extra };
};

const account = (guid: string) => ({ guid, name: `Ledger ${guid}` });
const buildStatement = (input: Omit<Parameters<typeof build>[0], "accounts">, ...guids: string[]) =>
  build({ accounts: (guids.length ? guids : ["a"]).map(account), ...input });
const lines = [line("2026-04-10", "900.00"), line("2026-04-20", "-400.00"), line("2026-05-05", "-650.00")];
const balances = figures({ a: ["100.00", "-50.00", "2026-05-31"] });
const today = "2026-12-23";
const shownBalances = (s: ReturnType<typeof build>) => s.rows.map((r) => formatBalance(r.balance));

// Full period: Tally's opening, running balance with Dr/Cr, totals without the opening, and a closing that agrees with Tally's.
{
  const s = buildStatement({ from: "2026-04-01", to: "2026-05-31", today, balances, months: read("2026-04", "2026-05"), lines });
  assert.deepEqual(s.issues, []);
  assert.equal(s.opening, paise("100.00"));
  assert.deepEqual(shownBalances(s), ["1,000.00 Dr", "600.00 Dr", "50.00 Cr"]);
  assert.deepEqual([s.totalDebit, s.totalCredit, s.closing], [paise("900.00"), paise("1050.00"), paise("-50.00")]);
  assert.deepEqual([s.through, s.checkedThrough, s.reconciled], ["2026-05-31", "2026-05-31", true]);
}
// A later From date brings Tally's 1 April figure forward through the transactions, at a month's start or inside one.
for (const [from, opening, rows] of [["2026-04-15", "1000.00", 2], ["2026-05-01", "600.00", 1], ["2026-05-05", "600.00", 1], ["2026-05-06", "-50.00", 0]] as const) {
  const s = buildStatement({ from, to: "2026-05-31", today, balances, months: read("2026-04", "2026-05"), lines });
  assert.deepEqual([s.opening, s.rows.length, s.closing, s.reconciled], [paise(opening), rows, paise("-50.00"), true], from);
}
// The period shown may end before the day Tally's closing was read: later months still take part in the check.
{
  const s = buildStatement({ from: "2026-04-01", to: "2026-04-30", today, balances, months: read("2026-04", "2026-05"), lines });
  assert.deepEqual([s.closing, s.reconciled, s.checkedThrough, s.rows.length], [paise("600.00"), true, "2026-05-31", 2]);
  const early = buildStatement({ from: "2026-04-01", to: "2026-04-30", today, balances, months: read("2026-04"), lines: lines.slice(0, 2) });
  assert.deepEqual([early.closing, early.reconciled, early.checkedThrough], [paise("600.00"), false, null]);
  assert.match(early.issues.join(" "), /can be checked against Tally once every month up to 31\/05\/2026 is read/);
}
// Entries made after the day of Tally's closing are shown and carried, and do not disturb the check.
{
  const s = buildStatement({ from: "2026-04-01", to: "2026-12-23", today, balances: figures({ a: ["0.00", "10.00", "2026-12-22"] }),
    months: [...read("2026-04", "2026-05", "2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"), month("2026-12", "2026-12-23")],
    lines: [line("2026-12-22", "10.00"), line("2026-12-23", "5.00")] });
  assert.deepEqual([s.issues, s.closing, s.checkedThrough, s.through], [[], paise("15.00"), "2026-12-22", "2026-12-23"]);
}
// A credit opening balance.
{
  const s = buildStatement({ from: "2026-04-01", to: "2026-04-30", today, balances: figures({ a: ["-250.50", "-50.50", "2026-04-30"] }), months: read("2026-04"), lines: [line("2026-04-02", "200.00")] });
  assert.deepEqual([formatBalance(s.opening), formatBalance(s.closing), s.reconciled], ["250.50 Cr", "50.50 Cr", true]);
}
// The opening is never worked out: without Tally's own figure every balance is unknown, not zero.
{
  const s = buildStatement({ from: "2026-04-01", to: "2026-05-31", today, balances: new Map(), months: read("2026-04", "2026-05"), lines });
  assert.deepEqual([s.opening, s.closing, s.reconciled, s.totalDebit], [null, null, false, paise("900.00")]);
  assert.equal(formatBalance(s.opening), "Not available");
  assert.deepEqual(s.issues, ["Ledger a: the opening balance has not been read from Tally."]);
}
// An unread month is reported; balances stand up to the gap and are unknown from there on.
{
  const s = buildStatement({ from: "2026-05-01", to: "2026-05-31", today, balances, months: read("2026-05"), lines: lines.slice(2) });
  assert.deepEqual([s.opening, s.closing, s.rows[0].balance, s.reconciled], [null, null, null, false]);
  assert.match(s.issues.join(" "), /April 2026 has not been read from Tally's Daybook/);
  const gap = buildStatement({ from: "2026-04-01", to: "2026-06-30", today, balances, months: read("2026-04", "2026-05"), lines });
  assert.deepEqual(gap.issues, ["June 2026 has not been read from Tally's Daybook."]);
  assert.deepEqual([gap.closing, gap.through, gap.reconciled], [null, "2026-05-31", false]);
  assert.deepEqual(shownBalances(gap), ["1,000.00 Dr", "600.00 Dr", "50.00 Cr"]);
  const hole = buildStatement({ from: "2026-04-01", to: "2026-06-30", today, balances, months: read("2026-04", "2026-06"), lines: [...lines.slice(0, 2), line("2026-06-02", "10.00")] });
  assert.deepEqual(shownBalances(hole), ["1,000.00 Dr", "600.00 Dr", "Not available"]);
  const many = buildStatement({ from: "2026-04-01", to: "2026-12-23", today, balances, months: read("2026-04"), lines: [] });
  assert.match(many.issues.join(" "), /May 2026 to December 2026 have not been read/);
}
// Transactions that do not lead to Tally's closing balance are never called reconciled, and both figures are named.
{
  const s = buildStatement({ from: "2026-04-01", to: "2026-05-31", today, balances, months: read("2026-04", "2026-05"), lines: lines.slice(0, 2) });
  assert.match(s.issues.join(" "), /give 600\.00 Dr on 31\/05\/2026, but Tally's closing balance is 50\.00 Cr/);
  assert.deepEqual([s.reconciled, s.checkedThrough, s.closing], [false, null, paise("600.00")]);
}
// A month read before it ended is flagged once later days are asked for.
{
  const s = buildStatement({ from: "2026-04-01", to: "2026-04-30", today, balances: figures({ a: ["100.00", "600.00", "2026-04-30"] }), months: [month("2026-04", "2026-04-15")], lines: lines.slice(0, 1) });
  assert.match(s.issues.join(" "), /April 2026 is read from Tally's Daybook only up to 15\/04\/2026/);
  assert.deepEqual([shownBalances(s)[0], s.closing, s.through, s.reconciled], ["1,000.00 Dr", null, "2026-04-15", false]);
}
// Two ledgers of one dealer: each opening and movement counted once; same-date rows keep Tally's order.
{
  const two = figures({ a: ["100.00", "150.00", "2026-04-30"], b: ["-30.00", "-10.00", "2026-04-30"] });
  const range = { from: "2026-04-01", to: "2026-04-30", today, months: read("2026-04") };
  const first = line("2026-04-10", "50.00", "a");
  const second = line("2026-04-10", "20.00", "b");
  const s = buildStatement({ ...range, balances: two, lines: [second, first] }, "a", "b");
  assert.deepEqual([s.opening, s.closing, s.reconciled], [paise("70.00"), paise("140.00"), true]);
  assert.deepEqual(s.rows.map((r) => r.guid), ["a", "b"]);
  // Ledger b's figures are missing: a statement of a alone would be wrong, so no balance is shown.
  const partly = buildStatement({ ...range, balances: new Map([...two].slice(0, 1)), lines: [first] }, "a", "b");
  assert.deepEqual([partly.opening, partly.closing, partly.rows[0].balance, partly.totalDebit, partly.reconciled], [null, null, null, paise("50.00"), false]);
  assert.deepEqual(partly.issues, ["Ledger b: the opening balance has not been read from Tally."]);
  // Differences that cancel out between two ledgers are still differences.
  const crossed = figures({ a: ["100.00", "170.00", "2026-04-30"], b: ["-30.00", "-30.00", "2026-04-30"] });
  const c = buildStatement({ ...range, balances: crossed, lines: [first, second] }, "a", "b");
  assert.deepEqual([c.closing, c.reconciled, c.issues.length], [paise("140.00"), false, 2]);
  // An unresolved link keeps every balance unknown even when the resolved ledger adds up.
  const linked = build({ ...range, accounts: [account("a")], problems: ["No Tally ledger named \"B\""], balances: two, lines: [first] });
  assert.deepEqual([linked.opening, linked.closing, linked.reconciled], [null, null, false]);
}
// A year nothing was read for, and a dealer whose ledger is not known yet.
{
  const s = build({ from: "2025-04-01", to: "2026-03-31", today, accounts: [account("a")], balances: new Map(), months: [], lines: [] });
  assert.equal(s.opening, null);
  assert.match(s.issues.join(" "), /April 2025 to March 2026 have not been read/);
  const none = build({ from: "2026-04-01", to: "2026-04-30", today, accounts: [], balances: new Map(), months: read("2026-04"), lines: [] });
  assert.match(none.issues[0], /ledger has not been read yet/);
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
const capture = {
  version: "daybook.ledger.v1", status: "complete",
  vouchers: [
    voucher(1, [entry("Sample Agro", "-100.00"), entry("Sales", "100.00")]),
    voucher(2, [entry("sample agro", "-30.00"), entry("Sample Agro", "-20.00"), entry("CGST", "25.00"), entry("SGST", "25.00")]),
    voucher(3, [entry("Sample Agro", "-99.00"), entry("Sales", "99.00")], { cancelled: true }),
    voucher(4, [entry("Sample Agro", "-99.00"), entry("Sales", "99.00")], { optional: true }),
  ],
};
const scope = { anchorGuid: guid(900), fromDate: "2026-04-01", throughDate: "2026-04-30" };
assert.deepEqual(ledgerEntries(validateLedgerVouchers(capture, scope)).map((l) => [l.voucherGuid, l.ledgerKey, l.amount, l.particulars]), [
  [guid(1), "sample agro", "100.00", "Sales"], [guid(1), "sales", "-100.00", "Sample Agro"],
  [guid(2), "sample agro", "50.00", "(as per details)"], [guid(2), "cgst", "-25.00", "(as per details)"], [guid(2), "sgst", "-25.00", "(as per details)"],
]);
assert.throws(() => validateLedgerVouchers({ ...capture, vouchers: [voucher(1, [], { date: "2026-05-01" })] }, scope), /OUTSIDE_MONTH/);
assert.throws(() => validateLedgerVouchers({ ...capture, vouchers: [voucher(1, []), voucher(1, [])] }, scope), /VOUCHER_IDENTITY/);
assert.throws(() => validateLedgerVouchers(capture, { ...scope, anchorGuid: "99999999-2222-3333-4444-555555555555-00000001" }), /IDENTITY/);
assert.throws(() => validateLedgerVouchers({ version: "daybook.ledger.v1", status: "unavailable", error: "LEDGER_DATE_INVALID" }, scope), /LEDGER_DATE_INVALID/);

// Balances: this company, this period, read after the job began, and every ledger once.
{
  const row = { name: "Sample Agro", guid: guid(900) };
  const sent = { version: "ledger.balances.v1", companyName: "Test Co", fromDate: "2026-04-01", asOf: "2026-04-30", observedAt: "2026-05-01T05:00:00+00:00", company: null, names: [row], balances: [{ ...row, opening: "-5.00", closing: "0.00" }] };
  const job = { ...scope, companyName: "Test Co", startedAt: new Date("2026-05-01T04:59:00Z") };
  const at = new Date("2026-05-01T05:01:00Z");
  assert.equal(validateLedgerBalances(sent, job, at).balances.length, 1);
  assert.throws(() => validateLedgerBalances(sent, { ...job, companyName: "Other" }, at), /CONTEXT/);
  assert.throws(() => validateLedgerBalances({ ...sent, asOf: "2026-04-29" }, job, at), /CONTEXT/);
  assert.throws(() => validateLedgerBalances(sent, job, new Date("2026-05-01T04:50:00Z")), /STALE/);
  assert.throws(() => validateLedgerBalances({ ...sent, names: [row, row] }, job, at), /IDENTITY/);
  assert.throws(() => validateLedgerBalances({ ...sent, balances: [{ ...row, closing: "0.00" }] }, job, at));
}

// Closed months read for the ledger alone: only from a connector known to send entries, missing ones first.
{
  const at = new Date("2026-08-10T06:00:00Z");
  const saved = (monthKey: string, throughDate: string, hoursAgo: number) => ({ monthKey, throughDate, observedAt: new Date(+at - hoursAgo * 3_600_000) });
  const next = (rows: ReturnType<typeof saved>[], tried: string[] = []) => nextClosedMonth("2026-08-10", at, rows, new Set(tried));
  const open = saved("2026-08", "2026-08-10", 0.2);
  assert.equal(next([]), null, "an older connector is never asked");
  assert.equal(next([saved("2026-08", "2026-08-08", 30)]), null, "nor one that stopped sending");
  assert.equal(next([open]), "2026-07", "newest first");
  assert.equal(next([open], ["2026-07"]), "2026-06");
  const july = saved("2026-07", "2026-07-31", 2);
  const rest = [saved("2026-06", "2026-06-30", 30), saved("2026-05", "2026-05-31", 40), saved("2026-04", "2026-04-30", 50)];
  assert.equal(next([open, july, ...rest]), null);
  assert.equal(next([open, saved("2026-07", "2026-07-30", 2), ...rest]), "2026-07", "read before its last day");
  const ended = (hours: number) => ({ monthKey: "2026-07", throughDate: "2026-07-31", observedAt: new Date(Date.parse("2026-08-01T00:00:00+05:30") + hours * 3_600_000) });
  assert.equal(next([open, ended(-1), ...rest]), "2026-07", "once more after its last day is over");
  assert.equal(next([open, ended(1), ...rest]), null, "and then only when somebody asks, however old it gets");
  assert.equal(nextClosedMonth("2026-08-10", at, [open, july, ...rest], new Set(), new Set(["2026-05"])), "2026-05", "or once more after a failed re-read");
  assert.equal(nextClosedMonth("2026-08-10", at, [open, july, ...rest], new Set(["2026-05"]), new Set(["2026-05"])), null, "but not within the hour");

  // One more try, an hour after a read that was asked for failed; never a third.
  const job = (monthKey: string, status: string, minutesAgo: number) => ({ monthKey, status, completedAt: new Date(+at - minutesAgo * 60_000) });
  const again = (...jobs: ReturnType<typeof job>[]) => [...monthsToTryAgain(at, [open, july, ...rest], jobs)];
  assert.deepEqual(again(), []);
  assert.deepEqual(again(job("2026-05", "FAILED", 59)), [], "Tally gets an hour's rest");
  assert.deepEqual(again(job("2026-04", "LEDGER_READ", 50), job("2026-05", "FAILED", 61), job("2026-06", "LEDGER_READ", 70)), ["2026-05"]);
  assert.deepEqual(again(job("2026-05", "FAILED", 61), job("2026-05", "FAILED", 130)), [], "the second try was made");
  assert.deepEqual(again(job("2026-05", "FAILED", 61), job("2026-05", "FAILED", 200), job("2026-05", "FAILED", 270)), ["2026-05"], "asked for again since");
  assert.deepEqual(again(job("2026-05", "LEDGER_READ", 61), job("2026-05", "FAILED", 130)), []);
  assert.deepEqual(again({ ...job("2026-05", "QUEUED", 0), completedAt: null as never }, job("2026-05", "FAILED", 130)), [], "already waiting");
  assert.deepEqual(again(job("2026-05", "FAILED", 24 * 60)), [], "an old failure is left alone");
  assert.deepEqual(again(job("2026-07", "FAILED", 180)), [], "July was read since, in another way");

  assert.equal(failedReadNote([]), null);
  assert.equal(failedReadNote([{ monthKey: "2026-12", error: "TALLY_CONNECTION_READ_FAILED" }]), "December 2026 could not be read from Tally because it closed or did not answer. Figures saved earlier are shown. (TALLY_CONNECTION_READ_FAILED)");
  assert.equal(failedReadNote([{ monthKey: "2026-06", error: "LEASE_EXPIRED" }, { monthKey: "2026-05", error: "TALLY_EMPTY_REPLY" }]), "May 2026 and June 2026 could not be read from Tally. Figures saved earlier are shown. (LEASE_EXPIRED, TALLY_EMPTY_REPLY)");
  assert.equal(nextClosedMonth("2026-04-10", at, [saved("2026-04", "2026-04-10", 1)], new Set()), null);
  assert.deepEqual(["2026-03-31", "2026-04-01", "2026-04-02", "2026-12-23", "2027-06-01"].map(balanceDay), [null, "2026-04-01", "2026-04-01", "2026-12-22", "2027-03-31"]);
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
  from: "2026-04-01", to: "2026-04-30", generatedAt: new Date("2026-05-01T05:00:00Z"), syncedAt: "2026-05-01T04:00:00Z", through: "2026-04-30", checkedThrough: "2026-04-29",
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
  assert.ok(all.includes("Balance checked with Tally up to 29/04/2026"));
  assert.ok(!all.includes("INCOMPLETE"));
  assert.ok(!pdfText({ ...input, details: new Map() }).join("\n").includes("SAMPLE PRODUCT"), "collapsed rows stay compact");
  const partial = pdfText({ ...input, issues: ["May 2026 has not been read from Tally's Daybook."], closing: null }).join("\n");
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
