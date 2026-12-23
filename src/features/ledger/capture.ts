/**
 * What the office connector sends for one calendar month of Dealers & Ledgers (pure).
 * Amounts keep Tally's own sign (a debit is negative); `toStored` is the one place they are turned
 * into the app's sign (debit positive).
 */
import { z } from "zod";
import { paise, rupees } from "./statement";

export const LEDGER_CAPTURE_VERSION = "ledger.capture.v1";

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

export const ledgerCapture = z
  .object({
    version: z.literal(LEDGER_CAPTURE_VERSION),
    companyName: name,
    month: z.string().regex(/^\d{4}-\d{2}$/),
    fromDate: day,
    throughDate: day,
    observedAt: z.string().datetime({ offset: true }),
    company: z
      .object({
        name,
        address: z.array(text(256)).max(20),
        phone: text(128),
        email: text(128),
      })
      .strict(),
    ledgers: z
      .array(
        z
          .object({
            name,
            guid,
            opening: amount,
            closing: amount,
            address: z.array(text(256)).max(20),
            phone: text(128),
          })
          .strict(),
      )
      .min(1)
      .max(10_000),
    vouchers: z.array(ledgerVoucher).max(40_000),
  })
  .strict();
export type LedgerCapture = z.infer<typeof ledgerCapture>;

export function validateLedgerCapture(
  raw: unknown,
  job: {
    companyName: string;
    anchorGuid: string;
    monthKey: string;
    fromDate: string;
    throughDate: string;
    startedAt: Date;
  },
  now = new Date(),
): LedgerCapture {
  const data = ledgerCapture.parse(raw);
  if (
    data.companyName !== job.companyName ||
    data.month !== job.monthKey ||
    data.fromDate !== job.fromDate ||
    data.throughDate !== job.throughDate
  )
    throw new Error("LEDGER_CONTEXT_MISMATCH");
  const observed = Date.parse(data.observedAt);
  if (observed < +job.startedAt - 120_000 || observed > +now + 120_000)
    throw new Error("LEDGER_OBSERVATION_STALE");
  const prefix = job.anchorGuid.slice(0, 36).toLowerCase();
  const names = new Set<string>();
  const ids = new Set<string>();
  for (const ledger of data.ledgers) {
    const key = ledger.name.toLowerCase();
    if (!ledger.guid.startsWith(prefix) || ids.has(ledger.guid) || names.has(key))
      throw new Error("LEDGER_IDENTITY");
    ids.add(ledger.guid);
    names.add(key);
  }
  const vouchers = new Set<string>();
  for (const voucher of data.vouchers) {
    if (!voucher.guid.startsWith(prefix) || vouchers.has(voucher.guid))
      throw new Error("LEDGER_VOUCHER_IDENTITY");
    vouchers.add(voucher.guid);
    if (voucher.date < data.fromDate || voucher.date > data.throughDate)
      throw new Error("LEDGER_DATE_OUTSIDE_MONTH");
  }
  return data;
}

export { paise, rupees };
/** Tally's sign to the app's: debit positive, credit negative. */
export const toStored = (tallyAmount: string): bigint => -paise(tallyAmount);

export interface StoredLine {
  voucherGuid: string;
  guid: string;
  date: string;
  amount: string;
  particulars: string;
}

/**
 * The dealer-ledger lines of a capture: one per voucher and captured ledger, so a voucher that names a
 * ledger twice counts its net amount once. Cancelled and optional vouchers post nothing in Tally.
 */
export function ledgerLines(data: LedgerCapture): StoredLine[] {
  const byName = new Map(data.ledgers.map((l) => [l.name.toLowerCase(), l.guid]));
  const nameOf = new Map(data.ledgers.map((l) => [l.guid, l.name.toLowerCase()]));
  const lines: StoredLine[] = [];
  for (const voucher of data.vouchers) {
    if (voucher.cancelled || voucher.optional) continue;
    const sums = new Map<string, bigint>();
    for (const e of voucher.entries) {
      const id = byName.get(e.ledger.toLowerCase());
      if (id) sums.set(id, (sums.get(id) ?? 0n) + toStored(e.amount));
    }
    for (const [id, sum] of sums) {
      if (sum === 0n) continue;
      const own = nameOf.get(id);
      const others = [...new Set(voucher.entries.map((e) => e.ledger).filter((n) => n.toLowerCase() !== own))];
      lines.push({
        voucherGuid: voucher.guid,
        guid: id,
        date: voucher.date,
        amount: rupees(sum),
        particulars: others.length === 1 ? others[0] : "(as per details)",
      });
    }
  }
  return lines;
}
