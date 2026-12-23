/** Wording and number formats shared by the screen and the PDF, so the two always agree. */
import { formatAmount, formatBalance, paise } from "./statement";
import type { VoucherDetail } from "./types";

export const money = (value: string | null) => (value === null ? "" : formatAmount(paise(value)));
export const balance = (value: string | null) => formatBalance(value === null ? null : paise(value));
export const dmy = (date: string) => date.split("-").reverse().join("/");
export const dmyTime = (iso: string) =>
  new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(iso));

const signed = (value: string) => {
  const n = BigInt(value);
  return `${formatAmount(n < 0n ? -n : n)} ${n > 0n ? "Dr" : n < 0n ? "Cr" : ""}`.trim();
};
/** Tally's line amounts are shown without their internal sign; anything that is not a number is left as recorded. */
const plain = (raw: string) => {
  const match = /^-?(\d+)(?:\.(\d{1,2}))?$/.exec(raw.trim());
  return match ? formatAmount(BigInt(match[1] + (match[2] ?? "").padEnd(2, "0"))) : raw.trim();
};
const tallyDate = (raw: string) =>
  /^\d{8}$/.test(raw) ? `${raw.slice(6)}/${raw.slice(4, 6)}/${raw.slice(0, 4)}` : raw;

export function describeVoucher(detail: VoucherDetail) {
  return {
    items: detail.items.map((item) => ({
      name: item.name,
      quantity: (item.billedQty || item.actualQty).trim(),
      actualQuantity:
        item.actualQty && item.billedQty && item.actualQty.trim() !== item.billedQty.trim()
          ? item.actualQty.trim()
          : "",
      rate: item.rate.trim(),
      discount: item.discount.trim(),
      amount: item.amount.trim() ? plain(item.amount) : "",
    })),
    accounts: detail.entries.map((e) => ({ ledger: e.ledger, amount: signed(e.amount) })),
    bank: detail.entries.flatMap((e) =>
      e.bank.map((b) =>
        [e.ledger, b.type, b.instrumentNumber && `No. ${b.instrumentNumber}`, b.instrumentDate && `dated ${tallyDate(b.instrumentDate)}`, b.bankName]
          .filter(Boolean)
          .join(" · "),
      ),
    ),
    bills: detail.entries.flatMap((e) =>
      e.bills.map((b) => [b.type, b.name, b.amount && plain(b.amount)].filter(Boolean).join(" · ")),
    ),
    narration: detail.narration.trim(),
    trace: `Ledger: ${detail.ledgerName} · Voucher ${detail.voucherNumber || "(no number)"} · Tally master ID ${detail.masterId} · GUID ${detail.voucherGuid}`,
    partial: detail.complete ? "" : "Tally's lines for this voucher do not balance, so this breakdown may be incomplete. The debit or credit above is from the party ledger.",
  };
}
