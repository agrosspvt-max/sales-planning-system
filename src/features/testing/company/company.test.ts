import assert from "node:assert/strict";
import { buildCompany } from "./company";
import { addActivity, balances, buildBook, openBills } from "./book";
import { addDays, timeline } from "./calendar";
import { random } from "./random";
import { daybookPayload, ledgerPayload, outstandingPayload, salesPayload } from "./payloads";
import { validateDaybookCapture } from "../../tally/daybook-preview";
import { validateSales } from "../../tally/sales";
import { validateLedgerBalances, validateLedgerVouchers } from "../../ledger/capture";
import { ANCHOR } from "./book";

const count = <T,>(list: T[], of: (x: T) => string | null) => list.reduce<Record<string, number>>((m, x) => ({ ...m, [String(of(x))]: (m[String(of(x))] ?? 0) + 1 }), {});
const company = buildCompany("one");
assert.deepEqual(count(company.dealers.filter((d) => !d.owner?.startsWith("rm")), (d) => d.coverage), { PLANNED: 55, NO_MONTHLY: 15, RECOVERY_ONLY: 10, UNPLANNED: 15, UNASSIGNED: 5 });
assert.deepEqual([company.managers.length, company.officers.length, company.products.length], [3, 9, 40]);
assert.deepEqual(count(company.officers, (o) => o.state), { MPE: 2, MPW: 2, CG: 3, UP: 2 });
assert.equal(new Set(company.dealers.map((d) => d.name)).size, company.dealers.length);
assert.equal(new Set(company.markets.map((m) => m.name)).size, company.markets.length);
assert.equal(JSON.stringify(buildCompany("one")), JSON.stringify(company), "the same seed gives the same company");
assert.notEqual(buildCompany("two").dealers[0]!.name + buildCompany("two").officers[0]!.name, company.dealers[0]!.name + company.officers[0]!.name);

// The books cover every year the testing site may be used in.
process.env.APP_ENV = "testing";
for (const today of ["2026-12-26", "2026-10-01", "2027-03-31", "2026-05-02", "2027-04-01", "2028-02-29", "2031-09-30"]) {
  const t = timeline(today), book = buildBook(company, t);
  assert.equal(t.active.at(-1), today.slice(0, 7));
  assert.ok(book.vouchers.every((v) => v.day <= today && v.day >= t.bookStart && v.total > 0));
  const check = () => {
    const total = balances(book, today), open = openBills(book, today);
    book.ledgers.forEach((l, i) => { const x = open.get(i); assert.equal((x?.bills ?? []).reduce((s, b) => s + b.pending, 0) - (x?.advance ?? 0), total[i], `${l.name}: unpaid bills equal the balance`); });
    const observedAt = new Date().toISOString(), companyName = "Test Co";
    for (const month of t.active) {
      const p = { companyName, monthKey: month, fromDate: `${month}-01`, throughDate: month === t.month ? today : addDays(`${month}-28`, new Date(Date.UTC(+month.slice(0, 4), +month.slice(5), 0)).getUTCDate() - 28), observedAt };
      const day = validateDaybookCapture(daybookPayload(book, p), { companyName, anchorGuid: ANCHOR.guid }, today);
      assert.equal(day.review.length, 0);
      validateSales(salesPayload(book, p), { ...p, anchorGuid: ANCHOR.guid, createdAt: new Date() });
      validateLedgerVouchers(daybookPayload(book, p).ledgerCapture, { anchorGuid: ANCHOR.guid, ...p });
    }
    validateLedgerBalances(ledgerPayload(book, companyName, t.yearStart, today, observedAt), { companyName, anchorGuid: ANCHOR.guid, fromDate: t.yearStart, throughDate: today, startedAt: new Date() });
    const out = outstandingPayload(book, company.dealers.flatMap((d) => d.ledgers), companyName, today, observedAt);
    assert.ok(out.bills.every((b) => +b.pendingAmount > 0));
  };
  check();
  const before = book.vouchers.length;
  const done = addActivity(book, company, today, 25, random("more"));
  assert.equal(book.vouchers.length, before + done.added - done.deleted);
  assert.ok(done.added >= 15);
  check();
  if (today === "2026-12-26") {
    const live = [...openBills(book, today).values()].filter((x) => x.bills.length).length;
    console.log(`Dummy company: ${book.vouchers.length} vouchers, ${live} accounts with unpaid bills, ${(balances(book, today).reduce((a, b) => a + b, 0) / 1e9).toFixed(2)} crore outstanding, ${(JSON.stringify(book).length / 1024).toFixed(0)} KB`);
    assert.ok(company.dealers.filter((d) => d.payer === "NEVER").every((d) => book.vouchers.every((v) => v.kind !== "RECEIPT" || book.ledgers[v.ledger]!.name !== d.ledgers[0] || v.mode === "Cash")));
  }
}
