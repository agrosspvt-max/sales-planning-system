import assert from "node:assert/strict";
import type { DaybookCredit } from "@/features/tally/daybook-preview";
import { buildDealerBills, type SalesBill } from "./dealer-bills";

const partyName = "Example Dealer";
const coverage = [{ fromDate: "2026-04-01", throughDate: "2026-04-30" }, { fromDate: "2026-05-01", throughDate: "2026-05-10" }];
function invoice(guid: string, billNumber: string, amount: string, other: Partial<SalesBill> = {}): SalesBill {
  return { guid, billNumber, billDate: "2026-04-12", typeName: "CASH SALE", partyName,
    ledgerEntries: [{ name: partyName, amount: "-" + amount }, { name: "CGST", amount: "3.00" }],
    references: [], cancelled: false, optional: false, ...other };
}
function credit(guid: string, amount: string, lines: [string | null, string, string][], receipt = true): DaybookCredit {
  return { guid, voucherNumber: guid, date: "2026-05-03", voucherType: receipt ? "Receipt" : "Credit Note",
    category: receipt ? "receipt" : "srCr", ledgerName: partyName, creditAmount: amount, creditSelection: "named_party",
    billAllocations: { scope: "selected_credit", entryCount: lines.length,
      entries: lines.map(([billReference, referenceType, allocation], idx) => ({
        ledgerLineNumber: 1, allocationNumber: idx + 1, ledgerName: partyName,
        billReference, referenceType, amount: allocation,
      })) },
  };
}
const first = credit("R1", "60.00", [["Invoice reference", "Agst Ref", "30.10"], ["A", "Agst Ref", "9.90"], ["B", "Agst Ref", "20.00"]]);
const result = buildDealerBills({
  invoices: [invoice("sale-a", "A", "100.00", { references: ["Invoice reference"] }), invoice("sale-b", "B", "100.00"),
    invoice("sale-c", "C", "100.00"), invoice("sale-d", "D", "100.00"),
    invoice("cancelled", "ZZ", "100.00", { cancelled: true }), invoice("optional", "OPT", "100.00", { optional: true })],
  agingAsOf: "2026-05-10",
  aging: [
    { id: "open-b", reference: "B", pending: "80.00", billDate: "2026-04-12", dueDate: "2026-05-08" },
    { id: "open-old", reference: "OLD", pending: "25.00", billDate: "2026-03-16", dueDate: "2026-04-01" },
    { id: "open-d", reference: "D", pending: "100.00", billDate: "2026-04-12", dueDate: null },
  ],
  coverage,
  credits: [first, first, credit("R2", "50.00", [["A", "Agst Ref", "50.00"]]),
    credit("CN1", "10.00", [["A", "Agst Ref", "10.00"]], false),
    credit("R3", "15.00", [[null, "On Account", "5.00"], ["UNMATCHED", "Agst Ref", "10.00"]])],
});
const [settled, partial, unknown, unpaid] = ["A", "B", "C", "D"].map(number => result.bills.find(bill => bill.number === number)!);
assert.equal(settled.status, "settled");
assert.equal(settled.invoiceAmount, "100.00", "The invoice amount includes GST.");
assert.equal(settled.receipts, "90.00", "Only the amounts applied to A count.");
assert.equal(settled.receiptCount, 2, "One receipt split across lines is still one receipt and duplicate copies are ignored.");
assert.equal(settled.otherCredits, "10.00");
assert.equal(partial.receipts, "20.00");
assert.equal(partial.balance, "80.00");
assert.equal(partial.status, "partial");
assert.equal(unknown.balance, null, "Absence from Aging is not a zero balance.");
assert.equal(unpaid.status, "unpaid");
assert.equal(result.bills.find(bill => bill.number === "OLD")?.invoiceAmount, null);
assert.equal(result.bills.find(bill => bill.number === "OLD")?.balance, "25.00");
assert.equal(result.bills.length, 5, "Exclude cancelled and optional sales.");
assert.deepEqual(result.unlinked.map(row => [row.reason, row.amount]), [["Unallocated", "5.00"], ["Unmatched reference", "10.00"]]);

const duplicates = buildDealerBills({
  invoices: [invoice("1", "DUP", "60.00"), invoice("2", "DUP", "60.00")],
  coverage, aging: [], agingAsOf: null, credits: [credit("dup", "60.00", [["DUP", "Agst Ref", "60.00"]])],
});
assert.equal(duplicates.unlinked[0].reason, "Ambiguous reference");
assert.ok(duplicates.bills.every(bill => bill.balance === null && bill.receiptCount === 0));

const incomplete = buildDealerBills({
  invoices: [invoice("1", "A", "100.00")], coverage: coverage.slice(1),
  aging: [], agingAsOf: null, credits: [credit("receipt", "100.00", [["A", "Agst Ref", "100.00"]])],
});
assert.equal(incomplete.bills[0].status, "review");
const capped = buildDealerBills({
  invoices: [invoice("1", "A", "100.00")], coverage, aging: [], agingAsOf: null,
  credits: [credit("conflict", "100.00", [["A", "Agst Ref", "101.00"]])],
});
assert.equal(capped.bills[0].receiptCount, 0);
assert.equal(capped.unlinked[0].amount, "100.00");
console.log("Dealer Bills: split receipts, credits, Aging, settlement, duplicate and incomplete evidence passed");
