import { createHash } from "node:crypto";
import { addDays } from "./calendar";
import { ANCHOR, balances, netOf, openBills, voucherGuid, type Book, type Voucher } from "./book";

/** What the office connector would send from the book, in exactly the formats the app checks (pure). */
const money = (paise: number) => `${paise < 0 ? "-" : ""}${Math.floor(Math.abs(paise) / 100)}.${String(Math.abs(paise) % 100).padStart(2, "0")}`;
/** Tally writes a debit as a negative amount. */
const tally = (debitPositive: number) => money(debitPositive === 0 ? 0 : -debitPositive);
const TYPE = { SALE: "Sales", RECEIPT: "Receipt", RETURN: "Credit Note", JOURNAL: "Journal" } as const;
const tight = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");
const inMonth = (book: Book, from: string, to: string) => book.vouchers.filter((v) => v.day >= from && v.day <= to).sort((a, b) => a.day.localeCompare(b.day) || a.n - b.n);
export interface Period { companyName: string; monthKey: string; fromDate: string; throughDate: string; observedAt: string }

export function outstandingPayload(book: Book, scope: string[], companyName: string, asOf: string, observedAt: string) {
  const byName = new Map(book.ledgers.map((l, i) => [tight(l.name), i])), totals = balances(book, asOf), open = openBills(book, asOf);
  const ledgers: { name: string; guid: string; closingBalance: string }[] = [], unavailableNames: string[] = [];
  const bills: { partyName: string; billDate: string; reference: string; pendingAmount: string; dueDate: string }[] = [];
  for (const name of scope) {
    const i = byName.get(tight(name));
    if (i === undefined) { unavailableNames.push(name); continue; }
    ledgers.push({ name, guid: book.ledgers[i]!.guid, closingBalance: tally(totals[i]!) });
    if (totals[i]! > 0) for (const b of open.get(i)?.bills ?? []) bills.push({ partyName: name, billDate: b.day, reference: b.no, pendingAmount: money(b.pending), dueDate: b.due });
  }
  return { version: "billwise.sync.v1", companyName, asOf, observedAt, sourceSha256: createHash("sha256").update(JSON.stringify(bills)).digest("hex"), anchor: { ...ANCHOR, closingBalance: "0.00" }, ledgers, unavailableNames, bills };
}

const entriesOf = (book: Book, v: Voucher) => {
  const party = book.ledgers[v.ledger]!.name;
  if (v.kind === "JOURNAL") return [{ name: party, debit: v.total }, { name: "ROUND OFF", debit: -v.total }];
  if (v.kind === "RECEIPT") return [{ name: party, debit: -v.total }, { name: v.mode === "Cash" ? "CASH" : "TEST BANK LTD", debit: v.total }];
  const net = netOf(v.items!), tax = v.total - net, sign = v.kind === "SALE" ? 1 : -1;
  return [{ name: party, debit: sign * v.total }, { name: v.kind === "SALE" ? "SALES ACCOUNT" : "SALES RETURN", debit: -sign * net }, { name: "GST OUTPUT", debit: -sign * tax }];
};
const productVoucher = (book: Book, v: Voucher) => {
  const sign = v.kind === "RETURN" ? -1 : 1;
  return {
    guid: voucherGuid(v), masterId: String(v.n), alterId: String(v.alter), billDate: v.day, billNumber: v.no, typeName: TYPE[v.kind], family: v.kind === "SALE" ? "Sales" as const : "Credit Note" as const,
    partyName: book.ledgers[v.ledger]!.name, cancelled: !!v.cancelled, optional: !!v.optional && !v.cancelled,
    items: v.cancelled ? [] : v.items!.map(([stockItemName, q, rate, unit], i) => ({
      lineNo: i + 1, stockItemName, quantity: (sign * q).toFixed(6), amount: money(sign * Math.round(q * rate)), unit,
      actualQty: `${q} ${unit}`, billedQty: `${q} ${unit}`, rate: `${money(rate)}/${unit}`,
    })),
    ledgerEntries: v.cancelled ? [] : entriesOf(book, v).map((e) => ({ name: e.name, amount: tally(e.debit) })),
  };
};
const goods = (v: Voucher) => v.kind === "SALE" || v.kind === "RETURN";

export function salesPayload(book: Book, p: Period) {
  const vouchers = inMonth(book, p.fromDate, p.throughDate).filter(goods).map((v) => productVoucher(book, v));
  return {
    version: "sales.sync.v1", companyName: p.companyName, monthKey: p.monthKey, fromDate: p.fromDate, throughDate: p.throughDate, observedAt: p.observedAt,
    sourceHash: createHash("sha256").update(JSON.stringify(vouchers)).digest("hex"), controlMarkerCount: 0, anchorGuid: ANCHOR.guid,
    ledgers: [ANCHOR, ...book.ledgers.map(({ name, guid }) => ({ name, guid }))], vouchers,
  };
}

export function daybookPayload(book: Book, p: Period) {
  const list = inMonth(book, p.fromDate, p.throughDate), unclear = new Set(book.troubles.flatMap((x) => (x.kind === "UNCLEAR_RECEIPT" ? [x.voucher] : [])));
  const vouchers = list.map((v) => {
    const base = { guid: voucherGuid(v), date: v.day, voucherNumber: v.no, voucherType: TYPE[v.kind] as string };
    const ledgerName = book.ledgers[v.ledger]!.name;
    if (v.cancelled) return { ...base, category: v.kind === "RECEIPT" ? "receipt" : v.kind === "RETURN" ? "srCr" : "other", excluded: "cancelled" };
    if (v.optional) return { ...base, category: v.kind === "RETURN" ? "srCr" : "other", excluded: "optional", ledgerName, amount: money(v.total), direction: "debit" };
    if (unclear.has(v.n)) return { ...base, category: "receipt", review: "CREDIT_AMBIGUOUS", ledgerName, amount: money(v.total), direction: "credit" };
    if (v.kind === "SALE" || v.kind === "JOURNAL") return { ...base, category: "other", excluded: "unsupported_type", ledgerName, amount: money(v.total), direction: "debit" };
    const refs = v.refs ?? [], onAccount = v.total - refs.reduce((s, [, a]) => s + a, 0);
    const entries = [...refs.map(([no, amount]) => ({ no, amount, type: "Agst Ref" })), ...(onAccount > 0 ? [{ no: "On Account", amount: onAccount, type: "On Account" }] : [])]
      .map((e, i) => ({ ledgerLineNumber: 1, allocationNumber: i + 1, ledgerName, billReference: e.no, referenceType: e.type, amount: money(e.amount) }));
    return { ...base, category: v.kind === "RECEIPT" ? "receipt" : "srCr", ledgerName, creditAmount: money(v.total), creditSelection: "named_party", billAllocations: { scope: "selected_credit", entries, entryCount: entries.length } };
  });
  return {
    version: "daybook.capture.v1", companyName: p.companyName, month: p.monthKey, fromDate: p.fromDate, throughDate: p.throughDate, observedAt: p.observedAt, uploaded: false, coverage: "all_vouchers", vouchers,
    productCapture: {
      version: "daybook.products.v1", status: "complete", voucherTypes: [{ typeName: "Sales", family: "Sales" }, { typeName: "Credit Note", family: "Credit Note" }],
      vouchers: list.filter(goods).map((v) => ({ ...productVoucher(book, v), references: v.kind === "SALE" ? [v.no] : (v.refs ?? []).map(([no]) => no) })),
    },
    ledgerCapture: { version: "daybook.ledger.v1", status: "complete", vouchers: list.map((v) => ({
      guid: voucherGuid(v), masterId: String(v.n), date: v.day, voucherType: TYPE[v.kind], voucherNumber: v.no, partyName: book.ledgers[v.ledger]!.name,
      narration: v.kind === "RECEIPT" ? `Received by ${v.mode}` : "", cancelled: !!v.cancelled, optional: !!v.optional, complete: true,
      entries: v.cancelled ? [] : entriesOf(book, v).map((e, i) => ({
        ledger: e.name, amount: tally(e.debit),
        bills: i ? [] : v.kind === "SALE" ? [{ name: v.no, type: "New Ref", amount: tally(e.debit) }] : (v.refs ?? []).map(([no, amount]) => ({ name: no, type: "Agst Ref", amount: money(amount) })),
        bank: v.kind === "RECEIPT" && i === 1 && v.mode !== "Cash" ? [{ type: v.mode!, instrumentNumber: String(100_000 + v.n), instrumentDate: v.day, bankName: "Test Bank" }] : [],
      })),
      items: v.cancelled || !v.items ? [] : v.items.map(([name, q, rate, unit]) => ({ name, actualQty: `${q} ${unit}`, billedQty: `${q} ${unit}`, rate: `${money(rate)}/${unit}`, amount: money(Math.round(q * rate)), discount: "" })),
    })) },
  };
}

export function ledgerPayload(book: Book, companyName: string, fromDate: string, asOf: string, observedAt: string) {
  // A later financial year opens with what the year before closed with.
  const closing = balances(book, asOf), opening = fromDate > book.start ? balances(book, addDays(fromDate, -1)) : book.ledgers.map((l) => l.opening);
  return {
    version: "ledger.balances.v1", companyName, fromDate, asOf, observedAt,
    company: { name: companyName, address: ["12 Dummy Road", "Testpur"], phone: "9000000000", email: "" },
    names: book.ledgers.map(({ name, guid }) => ({ name, guid })),
    balances: book.ledgers.map((l, i) => ({ name: l.name, guid: l.guid, opening: tally(opening[i]!), closing: tally(closing[i]!) })),
  };
}

/** Every party ledger with its group, as dealer reconciliation reads them. The company's anchor is not a dealer. */
export const dealerLedgers = (book: Book) => [{ ...ANCHOR, group: "Field Promotion" }, ...book.ledgers.map(({ name, guid }) => ({ name, guid, group: "Sundry Debtors" }))];

/** The Bills Receivable report an admin uploads at the start of a month, as rows. */
export function agingRows(book: Book, asOf: string): unknown[][] {
  const rows: unknown[][] = [["Bills Receivable"], ["Date", "Ref. No.", "Group Name", "Party's Name", "Pending Amount", "Due on", "Overdue by days"]];
  const date = (day: string) => new Date(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8));
  for (const [i, { bills }] of [...openBills(book, asOf)].sort((a, b) => a[0] - b[0])) {
    if (!bills.length) continue;
    rows.push([null, null, "Sundry Debtors", book.ledgers[i]!.name, null, null, null]);
    for (const b of bills) rows.push([date(b.day), b.no, null, null, b.pending / 100, date(b.due), null]);
    rows.push([null, null, null, null, bills.reduce((s, b) => s + b.pending, 0) / 100, null, null]);
  }
  return rows;
}
