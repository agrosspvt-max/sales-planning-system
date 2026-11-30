import { recordedLedgerAmounts } from "@/lib/tally-ledger-amounts";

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
