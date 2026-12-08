import { z } from "zod";

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const amount = z.string().regex(/^-?\d{1,12}\.\d{2}$/);

export const savedPaymentDealer = z.object({
  key: z.string(),
  status: z.string(),
  ledgers: z.array(z.string()).default([]),
  creditVouchers: z.array(z.unknown()).default([]),
});

export const savedPaymentVoucher = z.object({
  guid: z.string(),
  category: z.literal("receipt"),
  date: day,
  creditAmount: amount,
  voucherNumber: z.string().nullish(),
  billAllocations: z.unknown().optional(),
});

export const savedBillAllocations = z.object({
  scope: z.enum(["selected_credit", "voucher_ledgers"]),
  entryCount: z.number().int().min(0),
  entries: z.array(z.object({
    billReference: z.string().nullish(),
    referenceType: z.string().nullish(),
    ledgerName: z.string().nullish(),
    amount: amount.nullish(),
  })),
});

/** The report needs only bill identities, ledger totals and reference names from a complete capture. */
export const savedSaleBills = z.object({
  capture: z.object({
    version: z.literal("daybook.products.v1"),
    status: z.literal("complete"),
    vouchers: z.array(z.unknown()),
  }),
});

export const savedSaleBill = z.object({
  guid: z.string(),
  family: z.literal("Sales"),
  billDate: day,
  billNumber: z.string(),
  references: z.array(z.string()),
  partyName: z.string(),
  cancelled: z.boolean(),
  optional: z.boolean(),
  ledgerEntries: z.array(z.object({ name: z.string(), amount })),
});

export function uniqueBillPartyIds(
  dealers: { id: string; name: string }[],
  aliases: { tallyName: string; systemDealerId: string }[],
) {
  const matches = new Map<string, Set<string>>();
  for (const alias of aliases) {
    const name = alias.tallyName.trim();
    const ids = matches.get(name) ?? new Set<string>();
    ids.add(alias.systemDealerId);
    matches.set(name, ids);
  }
  const configured = new Set(matches.keys());
  for (const dealer of dealers) {
    const name = dealer.name.trim();
    if (configured.has(name)) continue;
    const ids = matches.get(name) ?? new Set<string>();
    ids.add(dealer.id);
    matches.set(name, ids);
  }
  return new Map([...matches].flatMap(([name, ids]) => ids.size === 1 ? [[name, [...ids][0]] as const] : []));
}
