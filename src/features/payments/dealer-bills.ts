import { recordedLedgerAmounts } from "@/lib/tally-ledger-amounts";
import { monthEndIso } from "@/lib/date-format";
import { cents, decimal } from "@/features/tally/billwise";
import type { DaybookCredit } from "@/features/tally/daybook-preview";

export type SalesBill = {
  guid: string;
  billNumber: string;
  billDate: string;
  typeName: string;
  partyName: string;
  ledgerEntries: unknown;
  references: string[];
  cancelled: boolean;
  optional: boolean;
};

export type AgingBill = { id: string; reference: string | null; billDate: string | null; dueDate: string | null; pending: string };
export type BillCoverage = { fromDate: string; throughDate: string };
export type BillStatus = "unpaid" | "partial" | "settled" | "review";
export type BillAdjustment = { id: string; voucherNumber: string; date: string; type: string; receipt: boolean; reference: string | null; amount: string };
export type UnlinkedAdjustment = BillAdjustment & { reason: "Unallocated" | "Unmatched reference" | "Ambiguous reference" | "Needs review" };
export type DealerBill = {
  id: string;
  number: string;
  type: string | null;
  date: string | null;
  dueDate: string | null;
  invoiceAmount: string | null;
  receipts: string;
  otherCredits: string;
  receiptCount: number;
  balance: string | null;
  balanceAsOf: string | null;
  status: BillStatus;
  adjustments: BillAdjustment[];
  needsReview: boolean;
};

type WorkingBill = {
  id: string;
  number: string;
  type: string | null;
  date: string | null;
  invoiceAmount: string | null;
  aging: AgingBill[];
  adjustments: BillAdjustment[];
  needsReview: boolean;
};

const referenceKey = (reference: string | null | undefined) => reference?.trim().toLowerCase() || "";
function sourceAmount(value: string | null | undefined) {
  if (!value || !/^-?\d+(?:\.\d{1,2})?$/.test(value)) return null;
  const [whole, fraction = ""] = value.split(".");
  return BigInt(whole + fraction.padEnd(2, "0"));
}

function hasCoverage(coverage: BillCoverage[], start: string, end: string) {
  if (!start || start > end) return false;
  const byMonth = new Map(coverage.map(row => [row.fromDate.slice(0, 7), row]));
  for (let month = start.slice(0, 7); month <= end.slice(0, 7); ) {
    const covered = byMonth.get(month);
    const from = month === start.slice(0, 7) ? start : month + "-01";
    const through = month === end.slice(0, 7) ? end : monthEndIso(month);
    if (!covered || covered.fromDate > from || covered.throughDate < through) return false;
    const nextMonth = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 1));
    month = nextMonth.toISOString().slice(0, 7);
  }
  return true;
}

export function buildDealerBills({
  invoices, aging, agingAsOf, credits, coverage,
}: {
  invoices: SalesBill[]; aging: AgingBill[]; agingAsOf: string | null;
  credits: DaybookCredit[]; coverage: BillCoverage[];
}) {
  const bills: WorkingBill[] = [];
  const unlinked: UnlinkedAdjustment[] = [];
  const byReference = new Map<string, Set<WorkingBill>>();
  const addReference = (value: string | null, bill: WorkingBill) => {
    const key = referenceKey(value);
    if (!key) return;
    const matches = byReference.get(key) ?? new Set<WorkingBill>();
    matches.add(bill);
    byReference.set(key, matches);
  };
  const matchesFor = (reference: string | null) => [...(byReference.get(referenceKey(reference)) ?? [])];
  const validInvoices = [...new Map(invoices.map(invoice => [invoice.guid.toLowerCase(), invoice])).values()];
  for (const invoice of validInvoices) {
    if (invoice.cancelled || invoice.optional) continue;
    const bill: WorkingBill = {
      id: invoice.guid.toLowerCase(), number: invoice.billNumber, date: invoice.billDate, type: invoice.typeName,
      invoiceAmount: recordedLedgerAmounts(invoice.partyName, invoice.ledgerEntries).total,
      aging: [], adjustments: [], needsReview: false,
    };
    bills.push(bill);
    for (const ref of [invoice.billNumber, ...invoice.references]) addReference(ref, bill);
  }

  // Aging supplies balances for open references, including invoices that predate the saved sales history.
  // Age rows also carry the original bill date, which disambiguates reused invoice numbers.
  const openingBills: WorkingBill[] = [];
  for (const line of aging) {
    if (cents(line.pending) <= 0n) continue;
    const matches = matchesFor(line.reference).filter(bill => !line.billDate || bill.date === line.billDate);
    if (matches.length === 1) {
      matches[0].aging.push(line);
    } else {
      for (const match of matches) match.needsReview = true;
      openingBills.push({
        id: line.id, number: line.reference ?? "", date: line.billDate, type: null, invoiceAmount: null,
        aging: [line], adjustments: [], needsReview: true,
      });
    }
  }
  for (const bill of openingBills) {
    bills.push(bill);
    addReference(bill.number, bill);
  }

  const seenCredits = new Set<string>();
  for (const voucher of credits) {
    const id = voucher.guid.toLowerCase();
    if (seenCredits.has(id)) continue;
    seenCredits.add(id);
    const total = cents(voucher.creditAmount);
    const base = { voucherNumber: voucher.voucherNumber, date: voucher.date, type: voucher.voucherType, receipt: voucher.category === "receipt" };
    const entries = (voucher.billAllocations?.entries ?? [])
      .filter(entry => entry.ledgerName?.trim().toLowerCase() === voucher.ledgerName.toLowerCase())
      .map(entry => ({ entry, amount: sourceAmount(entry.amount) }));
    const captured = entries.reduce((sum, row) => sum + (row.amount ?? 0n), 0n);
    if (entries.some(row => row.amount !== null && row.amount < 0n) || captured > total) {
      unlinked.push({ ...base, id, reference: null, amount: voucher.creditAmount, reason: "Needs review" });
      continue;
    }
    for (const { entry, amount } of entries) {
      if (!amount) continue;
      const adjustment = {
        ...base, id: `${id}:${entry.ledgerLineNumber}:${entry.allocationNumber}`,
        reference: entry.billReference?.trim() || null, amount: decimal(amount),
      };
      const type = entry.referenceType?.trim().toLowerCase();
      if (type === "agst ref" && adjustment.reference) {
        const matches = matchesFor(adjustment.reference).filter(bill => !bill.date || bill.date <= adjustment.date);
        if (matches.length === 1) {
          matches[0].adjustments.push(adjustment);
        } else {
          for (const match of matches) match.needsReview = true;
          unlinked.push({ ...adjustment, reason: matches.length ? "Ambiguous reference" : "Unmatched reference" });
        }
      } else {
        unlinked.push({ ...adjustment, reason: type === "on account" || type === "advance" ? "Unallocated" : "Needs review" });
      }
    }
    if (captured < total)
      unlinked.push({ ...base, id, reference: null, amount: decimal(total - captured), reason: "Needs review" });
  }

  const historyThrough = coverage.reduce((latest, row) => row.throughDate > latest ? row.throughDate : latest, "");
  const rows = bills.map((bill): DealerBill => {
    const adjustments = bill.adjustments.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
    const totalBy = (receipt: boolean, cutoff?: string | null) => adjustments.reduce(
      (sum, row) => sum + (row.receipt === receipt && (!cutoff || row.date <= cutoff) ? cents(row.amount) : 0n), 0n,
    );
    const receipts = totalBy(true);
    const otherCredits = totalBy(false);
    const original = bill.invoiceAmount === null ? null : cents(bill.invoiceAmount);
    const paidInHistory = receipts + otherCredits;
    const paidByAging = totalBy(true, agingAsOf) + totalBy(false, agingAsOf);
    const pending = bill.aging.reduce((sum, line) => sum + cents(line.pending), 0n);
    const duplicates = new Set(bill.aging.map(line => referenceKey(line.reference))).size < bill.aging.length;
    const verifiedPending = pending > 0n && !duplicates;
    const ageMismatch = verifiedPending && original !== null && original - paidByAging !== pending;
    const covered = !!bill.date && !!historyThrough && hasCoverage(coverage, bill.date, historyThrough);
    // A checked positive balance remains outstanding even if later Daybook activity has not reached Aging yet.
    // A zero balance requires positive settlement evidence. Absence from the outstanding list is insufficient.
    const settled = !bill.aging.length && !bill.needsReview && covered &&
      original !== null && original > 0n && paidInHistory === original;
    const status = verifiedPending
      ? (paidByAging > 0n || (original !== null && original > pending)) ? "partial" : "unpaid"
      : settled ? "settled" : "review";
    return {
      id: bill.id, number: bill.number, type: bill.type, date: bill.date,
      dueDate: bill.aging.map(line => line.dueDate).filter((date): date is string => !!date).sort()[0] ?? null,
      invoiceAmount: bill.invoiceAmount,
      receipts: decimal(receipts), otherCredits: decimal(otherCredits),
      receiptCount: new Set(adjustments.filter(row => row.receipt).map(row => row.id.split(":")[0])).size,
      balance: verifiedPending ? decimal(pending) : settled ? "0.00" : null,
      balanceAsOf: verifiedPending ? agingAsOf : settled ? historyThrough : null,
      status, adjustments,
      needsReview: status === "review" || bill.needsReview || ageMismatch,
    };
  });
  rows.sort((a, b) => (b.date ?? "").localeCompare(a.date ?? "") || a.number.localeCompare(b.number));
  unlinked.sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id));
  const count = { unpaid: 0, partial: 0, settled: 0, review: 0 };
  for (const row of rows) count[row.status]++;
  return { bills: rows, unlinked, count, agingAsOf, daybookThrough: historyThrough || null };
}

export type DealerBillHistory = ReturnType<typeof buildDealerBills>;
export type BillDealer = {
  id: string; name: string; state: { id: string; name: string } | null; officer: { id: string; name: string } | null;
  openBills: number | null; balanceAsOf: string | null; outstanding: string | null;
};
