/**
 * What the office connector sends for Dealers & Ledgers (pure): the full entries of the vouchers its
 * Daybook read already holds, and the balances of the dealer ledgers.
 * Amounts keep Tally's own sign (a debit is negative); `toStored` is the one place they are turned
 * into the app's sign (debit positive).
 */
import { z } from "zod";
import { paise, rupees } from "./statement";

const text = (max: number) =>
  z
    .string()
    .max(max)
    .refine((s) => !/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(s), "Control characters are not accepted");
const name = text(256).refine((s) => s.trim() === s && s.length > 0, "A name is required");
const amount = z.string().regex(/^-?\d{1,13}\.\d{2}$/);
const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((s) => !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s);
const guid = z.string().regex(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}-[a-f0-9]{8}$/);

const entry = z
  .object({
    ledger: name,
    amount,
    bills: z
      .array(z.object({ name: text(256), type: text(64), amount: text(64) }).strict())
      .max(500)
      .default([]),
    bank: z
      .array(
        z
          .object({
            type: text(64),
            instrumentNumber: text(128),
            instrumentDate: text(32),
            bankName: text(256),
          })
          .strict(),
      )
      .max(50)
      .default([]),
  })
  .strict();

const item = z
  .object({
    name,
    actualQty: text(64),
    billedQty: text(64),
    rate: text(64),
    amount: text(64),
    discount: text(32),
  })
  .strict();

export const ledgerVoucher = z
  .object({
    guid,
    masterId: z.string().regex(/^\d{1,16}$/),
    date: day,
    voucherType: name,
    voucherNumber: text(128),
    partyName: text(256),
    narration: text(4000),
    cancelled: z.boolean(),
    optional: z.boolean(),
    /** False when Tally's ledger lines for this voucher did not balance: amounts stand, the breakdown may be partial. */
    complete: z.boolean(),
    entries: z.array(entry).max(1000),
    items: z.array(item).max(2000),
  })
  .strict();
export type LedgerVoucher = z.infer<typeof ledgerVoucher>;

/** Travels inside a Daybook capture. Unavailable means the Daybook itself was read but these entries were not usable. */
export const daybookLedger = z.discriminatedUnion("status", [
  z.object({ version: z.literal("daybook.ledger.v1"), status: z.literal("complete"), vouchers: z.array(ledgerVoucher).max(10_000) }).strict(),
  z.object({ version: z.literal("daybook.ledger.v1"), status: z.literal("unavailable"), error: z.string().regex(/^[A-Z_]{1,80}$/) }).strict(),
]);

/** The month's vouchers, or an error naming what is wrong with them. */
export function validateLedgerVouchers(raw: unknown, scope: { anchorGuid: string; fromDate: string; throughDate: string }): LedgerVoucher[] {
  const data = daybookLedger.parse(raw);
  if (data.status !== "complete") throw new Error(data.error);
  const prefix = scope.anchorGuid.slice(0, 36).toLowerCase();
  const seen = new Set<string>();
  for (const voucher of data.vouchers) {
    if (!voucher.guid.startsWith(prefix) || seen.has(voucher.guid)) throw new Error("LEDGER_VOUCHER_IDENTITY");
    seen.add(voucher.guid);
    if (voucher.date < scope.fromDate || voucher.date > scope.throughDate) throw new Error("LEDGER_DATE_OUTSIDE_MONTH");
  }
  return data.vouchers;
}

const account = z.object({ name, guid }).strict();
export const ledgerBalances = z
  .object({
    version: z.literal("ledger.balances.v1"),
    companyName: name,
    fromDate: day,
    asOf: day,
    observedAt: z.string().datetime({ offset: true }),
    company: z.object({ name, address: z.array(text(256)).max(20), phone: text(128), email: text(128) }).strict().nullable(),
    /** Every ledger name seen, dealer or not in use, so a renamed ledger is still found. */
    names: z.array(account).max(20_000),
    /** closing is null when Tally could only give the opening balance. */
    balances: z.array(account.extend({ opening: amount, closing: amount.nullable() }).strict()).max(20_000),
  })
  .strict();
export type LedgerBalances = z.infer<typeof ledgerBalances>;

export function validateLedgerBalances(
  raw: unknown,
  job: { companyName: string; anchorGuid: string; fromDate: string; throughDate: string; startedAt: Date },
  now = new Date(),
): LedgerBalances {
  const data = ledgerBalances.parse(raw);
  if (data.companyName !== job.companyName || data.fromDate !== job.fromDate || data.asOf !== job.throughDate)
    throw new Error("LEDGER_CONTEXT_MISMATCH");
  const observed = Date.parse(data.observedAt);
  if (observed < +job.startedAt - 120_000 || observed > +now + 120_000) throw new Error("LEDGER_OBSERVATION_STALE");
  const prefix = job.anchorGuid.slice(0, 36).toLowerCase();
  for (const list of [data.names, data.balances]) {
    if (list.some((row) => !row.guid.startsWith(prefix)) || new Set(list.map((row) => row.guid)).size !== list.length)
      throw new Error("LEDGER_IDENTITY");
  }
  return data;
}

export { paise, rupees };
/** Tally's sign to the app's: debit positive, credit negative. */
export const toStored = (tallyAmount: string): bigint => -paise(tallyAmount);
/** How a ledger is named inside vouchers: Tally ignores case. */
export const ledgerKey = (ledgerName: string) => ledgerName.trim().toLowerCase();

export interface StoredEntry {
  voucherGuid: string;
  ledgerKey: string;
  date: string;
  amount: string;
  particulars: string;
}

/**
 * One entry per voucher and ledger, so a voucher that names a ledger twice counts its net amount once.
 * Cancelled and optional vouchers post nothing in Tally.
 */
export function ledgerEntries(vouchers: readonly LedgerVoucher[]): StoredEntry[] {
  const out: StoredEntry[] = [];
  for (const voucher of vouchers) {
    if (voucher.cancelled || voucher.optional) continue;
    const sums = new Map<string, bigint>();
    for (const e of voucher.entries) sums.set(ledgerKey(e.ledger), (sums.get(ledgerKey(e.ledger)) ?? 0n) + toStored(e.amount));
    const names = new Map(voucher.entries.map((e) => [ledgerKey(e.ledger), e.ledger]));
    for (const [key, sum] of sums) {
      if (sum === 0n) continue;
      const others = [...names].filter(([other]) => other !== key).map(([, shown]) => shown);
      out.push({
        voucherGuid: voucher.guid,
        ledgerKey: key,
        date: voucher.date,
        amount: rupees(sum),
        particulars: others.length === 1 ? others[0] : "(as per details)",
      });
    }
  }
  return out;
}
