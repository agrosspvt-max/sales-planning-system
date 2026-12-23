/**
 * The statement as a printable A4 PDF. Written directly (no PDF library): standard Helvetica,
 * text and rules only. Characters outside the Latin set print as "?".
 */
import { deflateSync } from "node:zlib";
import { balance, describeVoucher, dmy, dmyTime, money } from "./format";
import type { LedgerDealer, LedgerRow, VoucherDetail } from "./types";

export interface PdfInput {
  company: { name: string; address: string[]; phone: string; email: string } | null;
  dealer: LedgerDealer;
  from: string;
  to: string;
  generatedAt: Date;
  syncedAt: string | null;
  through: string | null;
  checkedThrough: string | null;
  opening: string | null;
  closing: string | null;
  totalDebit: string;
  totalCredit: string;
  issues: string[];
  rows: LedgerRow[];
  /** Rows the user has expanded. */
  details: ReadonlyMap<string, VoucherDetail>;
}

// Helvetica and Helvetica-Bold advance widths for codes 32-126, in 1/1000 of the font size.
const REGULAR = [278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584];
const BOLD = [278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,333,278,333,584,556,333,556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584];
const SPECIAL: Record<string, number> = { "€": 0x80, "…": 0x85, "‘": 0x91, "’": 0x92, "“": 0x93, "”": 0x94, "•": 0x95, "–": 0x96, "—": 0x97 };

const clean = (value: string) => value.replace(/₹\s*/g, "Rs. ").replace(/\s+/g, " ");
function codes(value: string): number[] {
  return [...clean(value)].map((char) => {
    const code = char.codePointAt(0)!;
    return (code >= 32 && code <= 126) || (code >= 160 && code <= 255) ? code : (SPECIAL[char] ?? 63);
  });
}
const width = (value: string, size: number, bold = false) =>
  (codes(value).reduce((sum, c) => sum + ((bold ? BOLD : REGULAR)[c - 32] ?? 556), 0) * size) / 1000;

function wrap(value: string, max: number, size: number, bold = false): string[] {
  const out: string[] = [];
  let line = "";
  for (let word of clean(value).trim().split(" ")) {
    const joined = line ? `${line} ${word}` : word;
    if (width(joined, size, bold) <= max) {
      line = joined;
      continue;
    }
    if (line) out.push(line);
    while (width(word, size, bold) > max && word.length > 1) {
      let cut = word.length - 1;
      while (cut > 1 && width(word.slice(0, cut), size, bold) > max) cut--;
      out.push(word.slice(0, cut));
      word = word.slice(cut);
    }
    line = word;
  }
  out.push(line);
  return out;
}

const PAGE = { width: 595.28, height: 841.89, margin: 28, bottom: 40 };
const CONTENT = PAGE.width - PAGE.margin * 2;
const COLUMNS = [
  { title: "Date", width: 46 },
  { title: "Particulars", width: 126 },
  { title: "Voucher Type", width: 74 },
  { title: "Voucher No.", width: 89 },
  { title: "Debit", width: 62, right: true },
  { title: "Credit", width: 62, right: true },
  { title: "Balance", width: CONTENT - 459, right: true },
];
const SIZE = 7.5;
const LINE = 9.5;
const PAD = 3;

export function statementPdf(input: PdfInput): Buffer {
  const pages: string[][] = [];
  let ops: string[] = [];
  let y = 0; // distance from the top of the page

  const text = (x: number, top: number, value: string, size = SIZE, bold = false) => {
    if (!value) return;
    const hex = codes(value).map((c) => c.toString(16).padStart(2, "0")).join("");
    ops.push(`BT /${bold ? "F2" : "F1"} ${size} Tf ${x.toFixed(2)} ${(PAGE.height - top - size).toFixed(2)} Td <${hex}> Tj ET`);
  };
  const rule = (top: number, weight = 0.5, gray = 0.6) =>
    ops.push(`${gray} G ${weight} w ${PAGE.margin} ${(PAGE.height - top).toFixed(2)} m ${PAGE.width - PAGE.margin} ${(PAGE.height - top).toFixed(2)} l S`);
  const centred = (value: string, size: number, bold = false) => {
    for (const line of wrap(value, CONTENT, size, bold)) {
      text((PAGE.width - width(line, size, bold)) / 2, y, line, size, bold);
      y += size * 1.35;
    }
  };
  /** Cells of one table line; each cell may wrap. Returns the height used. */
  const cells = (values: string[][], top: number, bold = false) => {
    let x = PAGE.margin;
    COLUMNS.forEach((column, i) => {
      values[i]?.forEach((line, n) =>
        text(column.right ? x + column.width - PAD - width(line, SIZE, bold) : x + PAD, top + n * LINE, line, SIZE, bold),
      );
      x += column.width;
    });
  };
  const fit = (values: string[], bold = false) =>
    values.map((value, i) => (value ? wrap(value, COLUMNS[i].width - PAD * 2, SIZE, bold) : []));
  const height = (values: string[][]) => Math.max(1, ...values.map((v) => v.length)) * LINE + 4;

  const headings = () => {
    rule(y, 0.8, 0.2);
    cells(COLUMNS.map((c) => [c.title]), y + 3, true);
    y += LINE + 5;
    rule(y, 0.8, 0.2);
    y += 2;
  };
  const period = `${dmy(input.from)} to ${dmy(input.to)}`;
  const newPage = () => {
    ops = [];
    pages.push(ops);
    y = PAGE.margin;
    if (pages.length > 1) {
      text(PAGE.margin, y, input.company?.name ?? "", 8, true);
      y += 11;
      for (const line of wrap(`${input.dealer.name} · Ledger Account · ${period}${input.issues.length ? " · INCOMPLETE" : ""}`, CONTENT, 8)) {
        text(PAGE.margin, y, line, 8);
        y += 11;
      }
      y += 3;
      headings();
    }
  };
  const room = (needed: number) => {
    if (y + needed > PAGE.height - PAGE.bottom) newPage();
  };

  newPage();
  if (input.company) {
    centred(input.company.name, 13, true);
    for (const line of input.company.address) centred(line, 8.5);
    const contact = [input.company.phone && `Contact: ${input.company.phone}`, input.company.email && `E-mail: ${input.company.email}`].filter(Boolean).join("   ");
    if (contact) centred(contact, 8.5);
    y += 6;
  }
  centred(input.dealer.name, 12, true);
  centred("Ledger Account", 9);
  if (input.dealer.address) centred(input.dealer.address, 8.5);
  if (input.dealer.mobile) centred(`Mobile: ${input.dealer.mobile}`, 8.5);
  y += 4;
  centred(period, 9, true);
  centred(
    [
      `Generated ${dmyTime(input.generatedAt.toISOString())}`,
      input.syncedAt ? `Last synced from Tally ${dmyTime(input.syncedAt)}` : "Not yet synced from Tally",
      input.through && `Statement through ${dmy(input.through)}`,
      input.checkedThrough && `Balance checked with Tally up to ${dmy(input.checkedThrough)}`,
    ].filter(Boolean).join("  ·  "),
    7.5,
  );
  if (input.dealer.ledgerNames.length)
    centred(`${input.dealer.combined ? "Combined statement of Tally ledgers" : "Tally ledger"}: ${input.dealer.ledgerNames.join("; ")}`, 7.5);
  y += 6;
  if (input.issues.length) {
    rule(y, 1.2, 0);
    y += 4;
    centred("INCOMPLETE STATEMENT - NOT RECONCILED WITH TALLY", 9, true);
    for (const issue of input.issues) centred(issue, 8);
    y += 2;
    rule(y, 1.2, 0);
    y += 6;
  }
  headings();

  const summary = (label: string, debit: string, credit: string, running: string) => {
    const values = [[], [], [], [], debit ? [debit] : [], credit ? [credit] : [], wrap(running, COLUMNS[6].width - PAD * 2, SIZE, true)];
    const h = Math.max(height(values), LINE + 4);
    room(h + 2);
    text(PAGE.margin + COLUMNS[0].width + PAD, y + 2, label, SIZE, true);
    cells(values, y + 2, true);
    y += h;
    rule(y, 0.5, 0.75);
    y += 2;
  };
  summary("Opening Balance", "", "", balance(input.opening));

  for (const row of input.rows) {
    const values = fit([
      dmy(row.date),
      row.particulars,
      row.voucherType,
      row.voucherNumber,
      money(row.debit),
      money(row.credit),
      row.balance === null ? "Not available" : balance(row.balance),
    ]);
    const detail = input.details.get(row.key);
    const extra = detail ? detailLines(detail) : [];
    const whole = height(values) + extra.length * LINE + (extra.length ? 4 : 0);
    // Keep a row with its details when they fit on one page; a longer breakdown runs on, line by line.
    room(whole < PAGE.height * 0.7 ? whole : height(values) + LINE * 3);
    cells(values, y + 2);
    y += height(values);
    for (const line of extra) {
      if (y + LINE > PAGE.height - PAGE.bottom) {
        newPage();
        text(PAGE.margin + COLUMNS[0].width + PAD, y, `${dmy(row.date)} ${row.voucherNumber} (continued)`, SIZE, true);
        y += LINE;
      }
      const left = PAGE.margin + COLUMNS[0].width + PAD + line.indent;
      text(left, y, line.text, 7, line.bold);
      if (line.right) text(PAGE.margin + 385 - width(line.right, 7, line.bold), y, line.right, 7, line.bold);
      y += LINE;
    }
    if (extra.length) y += 4;
    rule(y, 0.4, 0.82);
    y += 1;
  }

  y += 4;
  summary("Transaction totals (excluding opening balance)", money(input.totalDebit), money(input.totalCredit), "");
  summary("Closing Balance", "", "", balance(input.closing));

  return assemble(
    pages.map((page, i) => {
      ops = page;
      const label = `Page ${i + 1} of ${pages.length}`;
      text(PAGE.width - PAGE.margin - width(label, 8), PAGE.height - 28, label, 8);
      return page.join("\n");
    }),
  );
}

interface DetailLine { text: string; right?: string; indent: number; bold?: boolean }

function detailLines(detail: VoucherDetail): DetailLine[] {
  const d = describeVoucher(detail);
  const out: DetailLine[] = [];
  const add = (value: string, right = "", indent = 0, bold = false) => {
    wrap(value, 300 - indent, 7, bold).forEach((line, i) => out.push({ text: line, right: i ? "" : right, indent, bold }));
  };
  for (const item of d.items) {
    add(item.name, item.amount, 0, true);
    const facts = [item.quantity && `Qty ${item.quantity}`, item.actualQuantity && `Actual ${item.actualQuantity}`, item.rate && `Rate ${item.rate}`, item.discount && `Discount ${item.discount}%`].filter(Boolean).join("   ");
    if (facts) add(facts, "", 10);
  }
  if (d.accounts.length) add("Accounting entries", "", 0, true);
  for (const a of d.accounts) add(a.ledger, a.amount, 10);
  for (const b of d.bank) add(`Payment: ${b}`);
  for (const b of d.bills) add(`Bill: ${b}`);
  if (d.narration) add(`Narration: ${d.narration}`);
  if (d.partial) add(d.partial);
  add(d.trace);
  return out;
}

function assemble(streams: string[]): Buffer {
  const objects: (string | Buffer)[] = [];
  const add = (body: string | Buffer) => objects.push(body);
  add("<< /Type /Catalog /Pages 2 0 R >>");
  add(""); // the page tree, filled in once the pages are numbered
  add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");
  const kids: number[] = [];
  for (const stream of streams) {
    const data = deflateSync(Buffer.from(stream, "latin1"));
    const content = add(Buffer.concat([Buffer.from(`<< /Length ${data.length} /Filter /FlateDecode >>\nstream\n`), data, Buffer.from("\nendstream")]));
    kids.push(add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE.width} ${PAGE.height}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${content} 0 R >>`));
  }
  objects[1] = `<< /Type /Pages /Count ${kids.length} /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] >>`;
  const parts: Buffer[] = [Buffer.from("%PDF-1.4\n%\xe2\xe3\xcf\xd3\n", "latin1")];
  const offsets: number[] = [];
  let size = parts[0].length;
  objects.forEach((body, i) => {
    const object = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`), Buffer.from(body), Buffer.from("\nendobj\n")]);
    offsets.push(size);
    size += object.length;
    parts.push(object);
  });
  const xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  parts.push(Buffer.from(`${xref}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${size}\n%%EOF\n`));
  return Buffer.concat(parts);
}
