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
/** Something wrong in Tally on purpose, until it is put right there or in the app. */
export type Trouble =
  | { id: string; kind: "RENAMED"; ledger: number; was: string; day: string }
  | { id: string; kind: "NEW_LEDGER"; ledger: number; day: string }
  | { id: string; kind: "WRONG_PRODUCT"; voucher: number; was: string; now: string; day: string }
  | { id: string; kind: "MISMATCH"; ledger: number; amount: number; day: string }
  | { id: string; kind: "UNCLEAR_RECEIPT"; voucher: number; day: string };
export interface Book {
  ledgers: Ledger[]; openingBills: OpeningBill[]; vouchers: Voucher[]; next: number; numbers: Record<Kind, number>;
  /** First day of the books. They go on over later financial years. */
  start: string;
  troubles: Trouble[];
  /** The latest requests already carried out, so one sent twice by a lost connection is done once. */
  done: string[];
}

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
/** Each ledger's balance on a day, debit positive. A ledger in trouble shows a balance its bills do not explain. */
export function balances(book: Book, asOf: string): number[] {
  const out = book.ledgers.map((l) => l.opening);
  for (const x of book.troubles) if (x.kind === "MISMATCH" && x.day <= asOf) out[x.ledger]! += x.amount;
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
  const book: Book = { ledgers: [], openingBills: [], vouchers: [], next: 1, numbers: { SALE: 0, RECEIPT: 0, RETURN: 0, JOURNAL: 0 }, start: t.bookStart, troubles: [], done: [] };
  const addLedger = (name: string, dealer: string | null) => book.ledgers.push({ guid: guid(0x100 + book.ledgers.length), name, dealer, opening: 0 }) - 1;
  const opening = (ledger: number, amount: number, daysBefore: number) => {
    const day = addDays(t.bookStart, -daysBefore);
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

  for (let month = t.bookStart.slice(0, 7); month <= t.month; month = addMonths(month, 1)) {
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

/** The ledger a dealer trades on now, whatever it is called today. */
const ledgerOf = (book: Book, dealer: DealerSpec) => book.ledgers.findIndex((l) => l.dealer === dealer.id);
const settledBills = (book: Book) => new Set(book.vouchers.flatMap((v) => (v.refs ?? []).map(([no]) => no)));

function returnGoods(book: Book, day: string, sale: Voucher, share: number) {
  const [name, q, rate, unit] = sale.items![0]!, items: Line[] = [[name, Math.max(1, Math.round(q * share)), rate, unit]], total = withTax(netOf(items));
  return voucher(book, { day, kind: "RETURN", ledger: sale.ledger, items, total, refs: [[sale.no, total]] });
}

/** Changes to entries of this month that nothing else refers to: one edited, one cancelled, one deleted, `times` over. */
function changeEntries(book: Book, day: string, r: Random, times: number) {
  const month = day.slice(0, 7), settled = settledBills(book);
  const wrong = new Set(book.troubles.flatMap((x) => ("voucher" in x ? [x.voucher] : [])));
  const own = (v: Voucher) => v.day.startsWith(month) && v.day < day && !v.cancelled && !v.optional && !!book.ledgers[v.ledger]!.dealer && !wrong.has(v.n);
  const loose = r.shuffle(book.vouchers.filter((v) => own(v) && v.kind === "SALE" && !settled.has(v.no))), paid = r.shuffle(book.vouchers.filter((v) => own(v) && v.kind === "RECEIPT" && v.mode !== "Cash"));
  const out = { edited: 0, cancelled: 0, deleted: 0, notes: [] as string[] };
  for (let i = 0; i < times; i++) {
    const edit = loose[i * 2], cancel = loose[i * 2 + 1], drop = paid[i];
    if (edit?.items) { const [name, q, rate, unit] = edit.items[0]!; edit.items[0] = [name, q + 5, rate, unit]; edit.total = withTax(netOf(edit.items)); edit.alter++; out.edited++; out.notes.push(`${edit.no} edited`); }
    if (cancel) { cancel.cancelled = true; cancel.alter++; out.cancelled++; out.notes.push(`${cancel.no} cancelled`); }
    if (drop) { book.vouchers = book.vouchers.filter((v) => v !== drop); out.deleted++; out.notes.push(`${drop.no} deleted`); }
  }
  return out;
}
export interface Change { added: number; edited: number; cancelled: number; deleted: number; note: string }

/** New business on a day: some bills, payments and returns, and an edit, a cancellation and a deletion of recent entries. */
export function addActivity(book: Book, company: Company, day: string, count: number, r: Random): Change {
  const month = day.slice(0, 7), dealers = r.shuffle(company.dealers.filter((d) => d.status !== "INACTIVE"));
  let added = 0;
  for (let i = 0; i < count; i++) {
    const dealer = dealers[i % dealers.length]!, ledger = ledgerOf(book, dealer);
    const open = openBills(book, day).get(ledger)?.bills ?? [];
    const choice = i % 5;
    if (choice === 4 && open.length) {
      const sale = book.vouchers.find((v) => v.kind === "SALE" && v.ledger === ledger && v.no === open.at(-1)!.no);
      if (sale?.items) { returnGoods(book, day, sale, 0.15); added++; continue; }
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
  const { notes, ...changed } = changeEntries(book, day, r, 1);
  return { added, ...changed, note: notes.join(", ") };
}

/** One particular thing happening in Tally, to see how the app deals with it. */
export type Scenario = "RETURNS" | "CHANGES" | Trouble["kind"];
export function runScenario(book: Book, company: Company, scenario: Scenario, day: string, r: Random): Change {
  const none = { added: 0, edited: 0, cancelled: 0, deleted: 0, note: "" }, month = day.slice(0, 7), id = `${scenario}-${book.next}-${book.troubles.length}`;
  const busy = new Set(book.troubles.flatMap((x) => ("ledger" in x ? [x.ledger] : [])));
  // Dealers with plans, so the effect is seen in Sales and Recovery and not only in Tally Connection.
  const usual = r.shuffle(company.dealers.filter((d) => d.linked && d.coverage === "PLANNED" && d.ledgers.length === 1).map((d) => ledgerOf(book, d)).filter((i) => i >= 0 && !busy.has(i)));
  const sales = (from: string) => r.shuffle(book.vouchers.filter((v) => v.kind === "SALE" && !v.cancelled && !v.optional && v.day >= from && usual.includes(v.ledger)));
  switch (scenario) {
    case "RETURNS": {
      const open = new Set([...openBills(book, day).values()].flatMap((x) => x.bills.map((b) => b.no))), made = sales(addDays(day, -45)).filter((v) => open.has(v.no)).slice(0, 4).map((v) => returnGoods(book, day, v, 0.25));
      return { ...none, added: made.length, note: made.map((v) => `${v.no} against ${v.refs![0]![0]}`).join(", ") };
    }
    case "CHANGES": { const { notes, ...changed } = changeEntries(book, day, r, 3); return { ...none, ...changed, note: notes.join(", ") }; }
    case "RENAMED": {
      const ledger = usual[0];
      if (ledger === undefined) return none;
      const was = book.ledgers[ledger]!.name, now = `${was} (NEW NAME)`;
      book.ledgers[ledger]!.name = now; book.troubles.push({ id, kind: "RENAMED", ledger, was, day });
      return { ...none, note: `“${was}” is now called “${now}”` };
    }
    case "NEW_LEDGER": {
      const n = book.ledgers.length + 1, ledger = book.ledgers.push({ guid: guid(0x100 + book.ledgers.length), name: `NEW TEST PARTY ${n}`, dealer: null, opening: 0 }) - 1, p = r.pick(company.products), items: Line[] = [[p.name, r.int(5, 25), Math.round(p.rate * 100), p.unit]];
      const sale = voucher(book, { day, kind: "SALE", ledger, items, total: withTax(netOf(items)), due: addDays(day, 30) });
      book.troubles.push({ id, kind: "NEW_LEDGER", ledger, day });
      return { ...none, added: 1, note: `${sale.no} for “NEW TEST PARTY ${n}”, a dealer the app does not know` };
    }
    case "WRONG_PRODUCT": {
      const sale = sales(`${month}-01`).find((v) => !book.troubles.some((x) => "voucher" in x && x.voucher === v.n));
      if (!sale) return none;
      const was = sale.items![0]![0], now = `${was} WRONG NAME`;
      sale.items![0]![0] = now; sale.alter++; book.troubles.push({ id, kind: "WRONG_PRODUCT", voucher: sale.n, was, now, day });
      return { ...none, edited: 1, note: `${sale.no} now has the product “${now}”` };
    }
    case "MISMATCH": {
      const live = openBills(book, day), ledger = usual.find((i) => live.get(i)?.bills.length);
      if (ledger === undefined) return none;
      book.troubles.push({ id, kind: "MISMATCH", ledger, amount: 730_000, day });
      return { ...none, note: `the balance of “${book.ledgers[ledger]!.name}” is Rs 7,300 more than its bills` };
    }
    case "UNCLEAR_RECEIPT": {
      const live = openBills(book, day), ledger = usual.find((i) => live.get(i)?.bills.length);
      if (ledger === undefined) return none;
      const made = voucher(book, { day, kind: "RECEIPT", ledger, total: 500_000, refs: [], mode: "NEFT" });
      book.troubles.push({ id, kind: "UNCLEAR_RECEIPT", voucher: made.n, day });
      return { ...none, added: 1, note: `${made.no} credits two parties at once, so nobody can tell whose payment it is` };
    }
  }
}
/** Corrects it in Tally. A new party is put right in the app instead, by linking or adding the dealer. */
export function putRight(book: Book, id: string): string | null {
  const x = book.troubles.find((t) => t.id === id);
  if (!x) return null;
  const entry = "voucher" in x ? book.vouchers.find((v) => v.n === x.voucher) : undefined;
  if (x.kind === "RENAMED") book.ledgers[x.ledger]!.name = x.was;
  if (x.kind === "WRONG_PRODUCT" && entry?.items) { entry.items[0]![0] = x.was; entry.alter++; }
  if (x.kind === "UNCLEAR_RECEIPT" && entry) entry.alter++;
  book.troubles = book.troubles.filter((t) => t !== x);
  return entry?.day ?? x.day;
}
export function troubleText(book: Book, x: Trouble): string {
  const no = "voucher" in x ? book.vouchers.find((v) => v.n === x.voucher)?.no : "", name = "ledger" in x ? book.ledgers[x.ledger]!.name : "";
  switch (x.kind) {
    case "RENAMED": return `Ledger renamed: “${x.was}” is now “${name}”`;
    case "NEW_LEDGER": return `Unknown dealer: “${name}”`;
    case "WRONG_PRODUCT": return `Wrong product name in ${no}: “${x.now}”`;
    case "MISMATCH": return `Balance of “${name}” does not agree with its bills`;
    case "UNCLEAR_RECEIPT": return `Receipt ${no} names two parties`;
  }
}
