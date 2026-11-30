import { recordedLedgerAmounts } from "@/lib/tally-ledger-amounts";
import type { DealerSalesBill } from "./dealer-sales-bills";

/** Sum the active visible vouchers once, retaining signed paise and missing evidence. */
export function dealerBillTotals(bills: Pick<DealerSalesBill, "amounts" | "cancelled" | "optional">[]) {
  const active = bills.filter(bill => !bill.cancelled && !bill.optional);
  const sum = (key: "withoutGst" | "withGst") => {
    let total = 0n;
    for (const bill of active) {
      const value = bill.amounts?.[key];
      if (value == null || !/^-?\d+\.\d{2}$/.test(value)) return null;
      total += BigInt(value.replace(".", ""));
    }
    const absolute = total < 0n ? -total : total;
    return `${total < 0n ? "-" : ""}${absolute / 100n}.${String(absolute % 100n).padStart(2, "0")}`;
  };
  return { withoutGst: sum("withoutGst"), withGst: sum("withGst") };
}

/** Whole-voucher display only. Never substitute item totals or assume a GST rate. */
export function dealerBillFinancials(partyName: string, entries: unknown) {
  const recorded = recordedLedgerAmounts(partyName, entries);
  const taxNames = new Set(recorded.taxes.map(tax => tax.name.trim().toLowerCase()));
  const ledgerNames = Array.isArray(entries) ? [...new Set(entries.flatMap(entry => {
    if (!entry || typeof entry.name !== "string" || typeof entry.amount !== "string" ||
      !/^-?\d+\.\d{2}$/.test(entry.amount) || Number(entry.amount) === 0) return [];
    const name = entry.name.trim();
    if (name.toLowerCase() === partyName.trim().toLowerCase() || taxNames.has(name.toLowerCase()) ||
      /\bround[\s._-]*off\b|\brounding\b/i.test(name)) return [];
    return [name];
  }))] : [];
  return {
    ledgerNames,
    amounts: { withoutGst: recorded.excludingGst, withGst: recorded.total, taxes: recorded.taxes },
  };
}
