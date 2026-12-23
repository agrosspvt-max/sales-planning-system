/**
 * The account statement for one dealer over a date range (pure). Amounts are paise, debit positive.
 *
 * The opening balance of 1 April is Tally's own figure, never worked out here. A period that starts later
 * carries it forward through the Daybook's transactions, the way Tally's own ledger report does. Tally's
 * closing balance is the check: only when opening plus transactions equals it, for every ledger of the
 * dealer, is the statement called reconciled. Anything missing or different is listed in `issues`; a
 * balance that cannot be established stays null, which is not the same as zero.
 */

export const FIRST_MONTH_OF_YEAR = 4;

/** One month of transactions, complete up to throughDate. */
export interface MonthCapture {
  monthKey: string;
  throughDate: string;
}

/** What Tally reports for one ledger: 1 April's opening, and the closing at the end of asOf (null when not given). */
export interface TallyBalance {
  opening: bigint;
  closing: bigint | null;
  asOf: string;
}

export interface LedgerLine {
  voucherGuid: string;
  guid: string;
  date: string;
  /** Tally's creation order, which keeps same-date rows in a fixed order. */
  masterId: bigint;
  amount: bigint;
  particulars: string;
  voucherType: string;
  voucherNumber: string;
}

export interface StatementRow {
  key: string;
  voucherGuid: string;
  guid: string;
  date: string;
  particulars: string;
  voucherType: string;
  voucherNumber: string;
  ledgerName: string;
  debit: bigint | null;
  credit: bigint | null;
  balance: bigint | null;
}

export interface Statement {
  opening: bigint | null;
  closing: bigint | null;
  totalDebit: bigint;
  totalCredit: bigint;
  rows: StatementRow[];
  issues: string[];
  reconciled: boolean;
  /** The last date the statement's transactions are known to cover. */
  through: string | null;
  /** The last date up to which the balance has been compared with Tally's own and agrees. */
  checkedThrough: string | null;
}

export const rowKey = (voucherGuid: string, ledgerGuid: string) => `${voucherGuid}|${ledgerGuid}`;

/** The financial year (April to March) a date belongs to, named by its starting year. */
export function financialYear(date: string): number {
  const year = Number(date.slice(0, 4));
  return Number(date.slice(5, 7)) >= FIRST_MONTH_OF_YEAR ? year : year - 1;
}
export const yearStart = (year: number) => `${year}-04-01`;

export function monthsBetween(from: string, to: string): string[] {
  const months: string[] = [];
  let [year, month] = [Number(from.slice(0, 4)), Number(from.slice(5, 7))];
  const last = to.slice(0, 7);
  for (;;) {
    const key = `${year}-${String(month).padStart(2, "0")}`;
    if (key > last) return months;
    months.push(key);
    if (++month > 12) [year, month] = [year + 1, 1];
  }
}

export function previousMonth(monthKey: string): string {
  const [year, month] = monthKey.split("-").map(Number);
  return month === 1 ? `${year - 1}-12` : `${year}-${String(month - 1).padStart(2, "0")}`;
}

export const monthEnd = (monthKey: string) => {
  const [year, month] = monthKey.split("-").map(Number);
  return new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
};

const monthName = (monthKey: string) =>
  new Intl.DateTimeFormat("en-IN", { month: "long", year: "numeric", timeZone: "UTC" }).format(
    new Date(monthKey + "-01T00:00:00Z"),
  );
const dmy = (date: string) => date.split("-").reverse().join("/");

/** Consecutive months read as one phrase, so a whole missing year is not twelve messages. */
function spans(months: readonly string[]): { text: string; many: boolean }[] {
  const out: { text: string; many: boolean }[] = [];
  for (let start = 0; start < months.length; ) {
    let end = start;
    while (end + 1 < months.length && previousMonth(months[end + 1]) === months[end]) end++;
    out.push({
      text: end === start ? monthName(months[start]) : `${monthName(months[start])} to ${monthName(months[end])}`,
      many: end > start,
    });
    start = end + 1;
  }
  return out;
}

export function buildStatement(input: {
  from: string;
  to: string;
  today: string;
  /** Every Tally ledger the statement must contain, whether or not its balance has been read. */
  accounts: readonly { guid: string; name: string }[];
  /** Linked names that could not be tied to one ledger. Any of these leaves the balances unknown. */
  problems?: readonly string[];
  /** Tally's balances for this financial year, by ledger. */
  balances: ReadonlyMap<string, TallyBalance>;
  /** Every month of the financial year whose transactions have been read. */
  months: readonly MonthCapture[];
  /** Every line of the dealer's ledgers in those months. */
  lines: readonly LedgerLine[];
}): Statement {
  const { from, to, today, accounts, problems = [], balances } = input;
  const yearFirst = yearStart(financialYear(from));
  const upto = to < today ? to : today;
  const captures = new Map(input.months.map((m) => [m.monthKey, m]));
  const names = new Map(accounts.map((a) => [a.guid, a.name]));
  const issues: string[] = [...problems];

  if (!accounts.length && !problems.length) issues.push("The dealer's Tally ledger has not been read yet, so there are no balances.");
  for (const { guid, name } of accounts)
    if (!balances.has(guid)) issues.push(`${name}: the opening balance has not been read from Tally.`);

  // A balance needs every transaction since 1 April, whatever the period shown.
  const wanted = monthsBetween(yearFirst, upto);
  for (const { text, many } of spans(wanted.filter((m) => !captures.has(m))))
    issues.push(`${text} ${many ? "have" : "has"} not been read from Tally's Daybook.`);
  for (const monthKey of wanted) {
    const capture = captures.get(monthKey);
    if (capture && capture.throughDate < [monthEnd(monthKey), upto].sort()[0])
      issues.push(`${monthName(monthKey)} is read from Tally's Daybook only up to ${dmy(capture.throughDate)}.`);
  }
  /** The last day before the first gap in the transactions, looking no further than `limit`. */
  const unbrokenTo = (limit: string): string | null => {
    let known: string | null = null;
    for (const monthKey of monthsBetween(yearFirst, limit)) {
      const capture = captures.get(monthKey);
      if (!capture) break;
      const needed = [monthEnd(monthKey), limit].sort()[0];
      known = [capture.throughDate, needed].sort()[0];
      if (known < needed) break;
    }
    return known;
  };
  const known = unbrokenTo(upto);

  const own = new Set(accounts.map((a) => a.guid));
  const sorted = input.lines
    .filter((l) => own.has(l.guid))
    .sort(
      (a, b) =>
        a.date.localeCompare(b.date) ||
        (a.masterId < b.masterId ? -1 : a.masterId > b.masterId ? 1 : 0) ||
        a.voucherGuid.localeCompare(b.voucherGuid) ||
        a.guid.localeCompare(b.guid),
    );

  // Tally's closing balance against its opening plus the transactions, ledger by ledger.
  let verified = accounts.length > 0 && !problems.length;
  const checked: string[] = [];
  for (const { guid, name } of accounts) {
    const balance = balances.get(guid);
    if (!balance) verified = false;
    else if (balance.closing === null) {
      verified = false;
      issues.push(`${name}: Tally's closing balance has not been read, so the statement is not checked against it.`);
    } else if (unbrokenTo(balance.asOf) !== balance.asOf) {
      verified = false;
      // Within the period shown the gap is already listed above.
      if (balance.asOf > upto) issues.push(`${name}: the balance can be checked against Tally once every month up to ${dmy(balance.asOf)} is read.`);
    } else {
      const total = sorted.reduce((sum, l) => (l.guid === guid && l.date <= balance.asOf ? sum + l.amount : sum), balance.opening);
      if (total === balance.closing) checked.push(balance.asOf);
      else {
        verified = false;
        issues.push(
          `${name}: opening balance and transactions give ${formatBalance(total)} on ${dmy(balance.asOf)}, but Tally's closing balance is ${formatBalance(balance.closing)}. An entry changed in Tally since that month was read; it is read again automatically.`,
        );
      }
    }
  }

  let opening: bigint | null = null;
  const dayBefore = new Date(Date.parse(from) - 86_400_000).toISOString().slice(0, 10);
  if (accounts.length && !problems.length && accounts.every((a) => balances.has(a.guid)) && (from === yearFirst || (known !== null && known >= dayBefore))) {
    opening = accounts.reduce((sum, a) => sum + balances.get(a.guid)!.opening, 0n);
    for (const line of sorted) if (line.date < from) opening += line.amount;
  }

  let running = opening;
  let totalDebit = 0n;
  let totalCredit = 0n;
  const rows: StatementRow[] = [];
  for (const line of sorted) {
    if (line.date < from || line.date > to) continue;
    // From the first gap in the transactions a running figure would be a guess.
    if (known === null || line.date > known) running = null;
    if (running !== null) running += line.amount;
    if (line.amount > 0n) totalDebit += line.amount;
    else totalCredit -= line.amount;
    rows.push({
      key: rowKey(line.voucherGuid, line.guid),
      voucherGuid: line.voucherGuid,
      guid: line.guid,
      date: line.date,
      particulars: line.particulars,
      voucherType: line.voucherType,
      voucherNumber: line.voucherNumber,
      ledgerName: names.get(line.guid) ?? "",
      debit: line.amount > 0n ? line.amount : null,
      credit: line.amount < 0n ? -line.amount : null,
      balance: running,
    });
  }
  const closing = known !== null && known >= upto ? running : null;

  return {
    opening,
    closing,
    totalDebit,
    totalCredit,
    rows,
    issues: [...new Set(issues)],
    reconciled: !issues.length && verified && opening !== null && closing !== null,
    through: known !== null && known >= from ? known : null,
    checkedThrough: verified && checked.length ? checked.sort()[0] : null,
  };
}

/** "-1234.50" ⇄ paise. */
export const paise = (value: string): bigint => {
  const match = /^(-?)(\d+)\.(\d{2})$/.exec(value);
  if (!match) throw new Error("INVALID_AMOUNT");
  const total = BigInt(match[2] + match[3]);
  return match[1] ? -total : total;
};
export const rupees = (value: bigint): string => {
  const absolute = value < 0n ? -value : value;
  return `${value < 0n ? "-" : ""}${absolute / 100n}.${String(absolute % 100n).padStart(2, "0")}`;
};

/** Indian grouping with two decimals, e.g. 895305.00 → "8,95,305.00". */
export function formatAmount(value: bigint): string {
  const absolute = value < 0n ? -value : value;
  const whole = String(absolute / 100n);
  const head = whole.slice(0, -3);
  const grouped = head ? `${head.replace(/\B(?=(\d{2})+(?!\d))/g, ",")},${whole.slice(-3)}` : whole;
  return `${grouped}.${String(absolute % 100n).padStart(2, "0")}`;
}

export function formatBalance(value: bigint | null): string {
  if (value === null) return "Not available";
  if (value === 0n) return "0.00";
  return `${formatAmount(value)} ${value > 0n ? "Dr" : "Cr"}`;
}
