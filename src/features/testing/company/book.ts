import { random, type Random } from "./random";
import { addDays, addMonths, lastDay, type Timeline } from "./calendar";
import type { Company, DealerSpec } from "./company";
import { monthTarget, statePrice } from "./targets";

/**
 * The simulated Tally company (pure): ledgers and vouchers for the year. The app never sees this book directly, it
 * only receives what a connector would send from it, so every Sales, Recovery and ledger figure comes from here.
 * Money is in paise.
 */
export interface Ledger { guid: string; name: string; dealer: string | null; opening: number }
export type Kind = "SALE" | "RECEIPT" | "RETURN" | "JOURNAL";
export type Line = [product: string, quantity: number, rate: number, unit: string];
export interface Voucher {
  n: number; day: string; kind: Kind; no: string; ledger: number; total: number;
  due?: string; items?: Line[];
  /** Bills this entry settles; money not listed here is "on account". */
  refs?: [bill: string, amount: number][];
  mode?: "Cash" | "Cheque" | "UPI" | "NEFT";
  cancelled?: boolean; optional?: boolean;
  /** Raised by one each time the entry is edited, as Tally does. */
  alter: number;
}
export interface OpeningBill { ledger: number; no: string; day: string; due: string; amount: number }
export interface Book { ledgers: Ledger[]; openingBills: OpeningBill[]; vouchers: Voucher[]; next: number; numbers: Record<Kind, number> }

export const COMPANY_GUID = "7e57da7a-7e57-4e57-8e57-7e57da7a7e57";
const guid = (n: number) => `${COMPANY_GUID}-${n.toString(16).padStart(8, "0")}`;
export const voucherGuid = (v: { n: number }) => guid(0x10000 + v.n);
export const ANCHOR = { name: "TEST ANCHOR LEDGER", guid: guid(1) };
const GST = 18;
export const netOf = (items: Line[]) => items.reduce((sum, [, q, rate]) => sum + Math.round(q * rate), 0);
const withTax = (net: number) => Math.round((net * (100 + GST)) / 10_000) * 100; // whole rupees
const PREFIX: Record<Kind, string> = { SALE: "TA", RECEIPT: "RC", RETURN: "CN", JOURNAL: "JV" };

export interface OpenBill { ledger: number; no: string; day: string; due: string; pending: number }
/** Unpaid bills and unused advances per ledger on a day. Money "on account" settles the oldest bills first. */
export function openBills(book: Book, asOf: string): Map<number, { bills: OpenBill[]; advance: number }> {
  const out = new Map<number, { bills: OpenBill[]; advance: number }>();
  const of = (ledger: number) => { let x = out.get(ledger); if (!x) out.set(ledger, (x = { bills: [], advance: 0 })); return x; };
  for (const b of book.openingBills) of(b.ledger).bills.push({ ledger: b.ledger, no: b.no, day: b.day, due: b.due, pending: b.amount });
  const live = book.vouchers.filter((v) => v.day <= asOf && !v.cancelled && !v.optional && v.kind !== "JOURNAL");
  for (const v of live) if (v.kind === "SALE") of(v.ledger).bills.push({ ledger: v.ledger, no: v.no, day: v.day, due: v.due!, pending: v.total });
  for (const v of live) if (v.kind !== "SALE") {
    const x = of(v.ledger);
    let left = v.total;
    for (const [no, amount] of v.refs ?? []) {
      const bill = x.bills.find((b) => b.no === no);
      if (bill) { const used = Math.min(bill.pending, amount); bill.pending -= used; left -= used; }
    }
    x.advance += left;
  }
  for (const x of out.values()) {
    x.bills.sort((a, b) => a.due.localeCompare(b.due) || a.no.localeCompare(b.no));
    for (const b of x.bills) { const used = Math.min(b.pending, x.advance); b.pending -= used; x.advance -= used; }
    x.bills = x.bills.filter((b) => b.pending > 0);
  }
  return out;
}
/** Each ledger's balance on a day, debit positive. */
export function balances(book: Book, asOf: string): number[] {
  const out = book.ledgers.map((l) => l.opening);
  for (const v of book.vouchers) if (v.day <= asOf && !v.cancelled && !v.optional && v.kind !== "JOURNAL") out[v.ledger]! += v.kind === "SALE" ? v.total : -v.total;
  return out;
}

function voucher(book: Book, v: Omit<Voucher, "n" | "no" | "alter">): Voucher {
  const made: Voucher = { ...v, n: book.next++, no: `${PREFIX[v.kind]}-${String(++book.numbers[v.kind]).padStart(4, "0")}`, alter: 1 };
  book.vouchers.push(made);
  return made;
}
const productOf = (company: Company) => new Map(company.products.map((p) => [p.name, p]));

/** What a dealer buys in a month: mostly around its plan, sometimes beside it. */
function monthLines(company: Company, dealer: DealerSpec, month: string, r: Random, light: boolean): Line[] {
  const products = productOf(company), lines: Line[] = [];
  const beside = company.products.filter((p) => p.states.includes(dealer.state) && !dealer.products.includes(p.name));
  for (const name of dealer.products) {
    if (r.chance(light ? 0.65 : 0.22)) continue;
    const product = products.get(name)!;
    const q = Math.round(monthTarget(company, dealer, product, month) * dealer.pace * (0.7 + r() * 0.6));
    if (q > 0) lines.push([name, q, Math.round(statePrice(product, dealer.state) * 100), product.unit]);
  }
  if (r.chance(0.16) && beside.length) { const p = r.pick(beside); lines.push([p.name, r.int(4, 30), Math.round(statePrice(p, dealer.state) * 100), p.unit]); }
  return lines;
}
const chunk = <T,>(list: T[], parts: number) => Array.from({ length: parts }, (_, i) => list.filter((_, k) => k % parts === i)).filter((x) => x.length);
const TERMS = [30, 45, 60, 90];

export function buildBook(company: Company, t: Timeline): Book {
  const r = random(`book:${company.seed}`);
  const book: Book = { ledgers: [], openingBills: [], vouchers: [], next: 1, numbers: { SALE: 0, RECEIPT: 0, RETURN: 0, JOURNAL: 0 } };
  const addLedger = (name: string, dealer: string | null) => book.ledgers.push({ guid: guid(0x100 + book.ledgers.length), name, dealer, opening: 0 }) - 1;
  const opening = (ledger: number, amount: number, daysBefore: number) => {
    const day = addDays(t.yearStart, -daysBefore);
    book.openingBills.push({ ledger, no: `OB-${String(book.openingBills.length + 1).padStart(3, "0")}`, day, due: addDays(day, 60), amount });
    book.ledgers[ledger]!.opening += amount;
  };
  const accounts = company.dealers.map((dealer) => ({ dealer, ledgers: dealer.ledgers.map((name) => addLedger(name, dealer.id)) }));
  // Parties Tally knows and the app does not.
  const strangers = ["TEST CASH COUNTER", "UNLISTED AGRO STORE", "OLD PARTNER TRADING CO"].map((name) => addLedger(name, null));
  for (const { dealer, ledgers } of accounts) {
    if (r.chance(0.6)) opening(ledgers[0]!, Math.round(r.int(15, 160) * 1_000 * dealer.size) * 100, r.int(10, 80));
    if (ledgers[1] !== undefined) opening(ledgers[1], r.int(20, 90) * 100_000, r.int(60, 200));
  }
  const both = accounts.filter((a) => a.ledgers.length > 1);
  const secondClears = [t.active.at(-3), t.active.at(-2)].filter((m): m is string => !!m);
  const strange = accounts.filter((a) => a.dealer.coverage === "PLANNED").slice(3, 5).map((a) => a.dealer.id);

  for (let month = t.yearStart.slice(0, 7); month <= t.month; month = addMonths(month, 1)) {
    const light = !t.active.includes(month), from = `${month}-01`, end = month === t.month ? t.today : lastDay(month);
    const days = Number(end.slice(8));
    const day = (min: number, max: number) => addDays(from, Math.min(days, Math.max(1, r.int(min, max))) - 1);
    const todo: { day: string; run: (day: string) => void }[] = [];
    for (const { dealer, ledgers } of accounts) {
      const ledger = ledgers[0]!;
      const lines = monthLines(company, dealer, month, r, light);
      if (strange.includes(dealer.id) && !light) lines.push(["UNKNOWN SAMPLE 50", r.int(2, 9), 41_000, "LTR"]);
      for (const items of chunk(lines, light ? 1 : r.int(1, 3))) {
        const cash = r.chance(0.08), date = day(1, 28);
        todo.push({ day: date, run: () => {
          const sale = voucher(book, { day: date, kind: "SALE", ledger, items, total: withTax(netOf(items)), due: cash ? date : addDays(date, r.pick(TERMS)) });
          if (r.chance(0.012)) sale.cancelled = true;
          else if (r.chance(0.008)) sale.optional = true;
          else if (cash) voucher(book, { day: date, kind: "RECEIPT", ledger, total: sale.total, refs: [[sale.no, sale.total]], mode: "Cash" });
          else if (!light && r.chance(0.09)) {
            // Part of the goods comes back a few days later.
            const [name, q, rate, unit] = r.pick(items), back = Math.max(1, Math.round(q * 0.2)), later = [addDays(date, r.int(2, 9)), end].sort()[0]!;
            const total = withTax(netOf([[name, back, rate, unit]]));
            todo.push({ day: later, run: () => voucher(book, { day: later, kind: "RETURN", ledger, items: [[name, back, rate, unit]], total, refs: [[sale.no, total]] }) });
          }
        } });
      }
      const visits = { REGULAR: r.int(1, 3), PARTIAL: r.int(1, 2), LATE: Number(month.slice(5)) % 2, NEVER: 0, ADVANCE: 1 }[dealer.payer];
      for (let i = 0; i < visits; i++) {
        const date = day(3, 28);
        todo.push({ day: date, run: () => {
          const open = openBills({ ...book, vouchers: book.vouchers.filter((v) => v.ledger === ledger), openingBills: book.openingBills.filter((b) => b.ledger === ledger) }, date).get(ledger);
          const horizon = addDays(date, dealer.payer === "REGULAR" ? 12 : 0);
          const due = (open?.bills ?? []).filter((b) => b.due <= horizon);
          const refs: [string, number][] = [];
          let budget = dealer.payer === "PARTIAL" ? Math.round((due.reduce((s, b) => s + b.pending, 0) * r.pick([0.3, 0.45, 0.6])) / 100_000) * 100_000 : Infinity;
          for (const b of due.slice(0, dealer.payer === "REGULAR" ? 2 : 4)) {
            const pay = Math.min(b.pending, budget);
            if (pay <= 0) break;
            refs.push([b.no, pay]); budget -= pay;
          }
          const extra = dealer.payer === "ADVANCE" ? r.int(3, 12) * 500_000 : 0;
          const total = refs.reduce((s, [, a]) => s + a, 0) + extra;
          if (total > 0) voucher(book, { day: date, kind: "RECEIPT", ledger, total, refs, mode: r.pick(["Cheque", "UPI", "NEFT", "NEFT", "Cash"] as const) });
        } });
      }
    }
    // The older account of a dealer is paid off, except one that stays open: two live accounts are a question for the admin.
    if (secondClears.includes(month)) for (const [i, a] of both.entries()) {
      if (i === 0 && month === secondClears.at(-1)) continue;
      const date = day(5, 25), ledger = a.ledgers[1]!, bill = book.openingBills.find((b) => b.ledger === ledger)!;
      const pay = month === secondClears[0] && secondClears.length > 1 ? Math.round(bill.amount / 200_000) * 100_000 : null;
      todo.push({ day: date, run: () => {
        const left = pay ?? balances({ ...book, vouchers: book.vouchers.filter((v) => v.ledger === ledger) }, date)[ledger]!;
        if (left > 0) voucher(book, { day: date, kind: "RECEIPT", ledger, total: left, refs: [[bill.no, left]], mode: "NEFT" });
      } });
    }
    for (const ledger of strangers) if (r.chance(0.7)) {
      const p = r.pick(company.products), items: Line[] = [[p.name, r.int(3, 25), Math.round(p.rate * 100), p.unit]], date = day(1, 28);
      todo.push({ day: date, run: () => { const s = voucher(book, { day: date, kind: "SALE", ledger, items, total: withTax(netOf(items)), due: addDays(date, 30) }); if (r.chance(0.6)) voucher(book, { day: date, kind: "RECEIPT", ledger, total: s.total, refs: [[s.no, s.total]], mode: "UPI" }); } });
    }
    { const date = day(20, 28); todo.push({ day: date, run: () => voucher(book, { day: date, kind: "JOURNAL", ledger: strangers[2]!, total: 50_000 }) }); }
    // Day by day, so a payment can only settle a bill that already exists. New entries may join while running.
    for (;;) {
      if (!todo.length) break;
      let first = 0;
      for (let i = 1; i < todo.length; i++) if (todo[i]!.day < todo[first]!.day) first = i;
      const [task] = todo.splice(first, 1);
      task!.run(task!.day);
    }
  }
  return book;
}

/** New business on a day: some bills, payments and returns, and an edit, a cancellation and a deletion of recent entries. */
export function addActivity(book: Book, company: Company, day: string, count: number, r: Random): { added: number; edited: number; cancelled: number; deleted: number; note: string } {
  const month = day.slice(0, 7), dealers = r.shuffle(company.dealers.filter((d) => d.status !== "INACTIVE"));
  const index = new Map(book.ledgers.map((l, i) => [l.name, i]));
  let added = 0;
  for (let i = 0; i < count; i++) {
    const dealer = dealers[i % dealers.length]!, ledger = index.get(dealer.ledgers[0]!)!;
    const open = openBills(book, day).get(ledger)?.bills ?? [];
    const choice = i % 5;
    if (choice === 4 && open.length) {
      const sale = book.vouchers.find((v) => v.kind === "SALE" && v.ledger === ledger && v.no === open.at(-1)!.no);
      if (sale?.items) {
        const [name, q, rate, unit] = sale.items[0]!, items: Line[] = [[name, Math.max(1, Math.round(q * 0.15)), rate, unit]], total = withTax(netOf(items));
        voucher(book, { day, kind: "RETURN", ledger, items, total, refs: [[sale.no, total]] }); added++;
        continue;
      }
    }
    if (choice % 2 === 1 && open.length) {
      const pay = r.chance(0.5) ? open[0]!.pending : Math.max(100_000, Math.round((open[0]!.pending * 0.5) / 100_000) * 100_000);
      voucher(book, { day, kind: "RECEIPT", ledger, total: pay, refs: [[open[0]!.no, pay]], mode: r.pick(["Cheque", "UPI", "NEFT"] as const) }); added++;
      continue;
    }
    const lines = monthLines(company, dealer, month, r, false).slice(0, 3);
    if (!lines.length) continue;
    voucher(book, { day, kind: "SALE", ledger, items: lines, total: withTax(netOf(lines)), due: addDays(day, r.pick(TERMS)) }); added++;
  }
  // Changes to entries of this month that nothing else refers to.
  const settled = new Set(book.vouchers.flatMap((v) => (v.refs ?? []).map(([no]) => no)));
  const loose = r.shuffle(book.vouchers.filter((v) => v.day.startsWith(month) && v.day < day && !v.cancelled && !v.optional && v.kind === "SALE" && book.ledgers[v.ledger]!.dealer && !settled.has(v.no)));
  const paid = r.shuffle(book.vouchers.filter((v) => v.day.startsWith(month) && v.day < day && v.kind === "RECEIPT" && v.mode !== "Cash" && book.ledgers[v.ledger]!.dealer));
  const [edit, cancel] = loose, [drop] = paid;
  if (edit?.items) { const [name, q, rate, unit] = edit.items[0]!; edit.items[0] = [name, q + 5, rate, unit]; edit.total = withTax(netOf(edit.items)); edit.alter++; }
  if (cancel) { cancel.cancelled = true; cancel.alter++; }
  if (drop) book.vouchers = book.vouchers.filter((v) => v !== drop);
  return { added, edited: edit ? 1 : 0, cancelled: cancel ? 1 : 0, deleted: drop ? 1 : 0, note: [edit && `${edit.no} edited`, cancel && `${cancel.no} cancelled`, drop && `${drop.no} deleted`].filter(Boolean).join(", ") };
}
