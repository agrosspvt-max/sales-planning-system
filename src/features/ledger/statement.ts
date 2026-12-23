/**
 * The account statement for one dealer over a date range (pure). Amounts are paise, debit positive.
 *
 * A statement is only called reconciled when every ledger the dealer is linked to is present in every
 * month the range needs, and for each of them the previous closing balance plus the month's
 * transactions equals the closing balance Tally reported. Anything missing or different is listed in
 * `issues`; a balance that cannot be established stays null, which is not the same as zero.
 */

export const FIRST_MONTH_OF_YEAR = 4;

export interface MonthCapture {
  monthKey: string;
  throughDate: string;
  /** Only the dealer's own ledgers. */
  balances: ReadonlyMap<string, { name: string; opening: bigint; closing: bigint }>;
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
  /** Every Tally ledger the statement must contain, whether or not any capture has it. */
  accounts: readonly { guid: string; name: string }[];
  /** Linked names that could not be tied to one ledger. Any of these leaves the balances unknown. */
  problems?: readonly string[];
  /** Every published capture of the range's months, and of the month before the first one. */
  months: readonly MonthCapture[];
  /** Every line of the dealer's ledgers in the range's months. */
  lines: readonly LedgerLine[];
}): Statement {
  const { from, to, today, accounts, problems = [] } = input;
  const captures = new Map(input.months.map((m) => [m.monthKey, m]));
  const wanted = monthsBetween(from, to < today ? to : today);
  const first = from.slice(0, 7);
  // April opens with the figure Tally carries at the start of its books; any other month with the previous closing.
  const opensBooks = Number(first.slice(5)) === FIRST_MONTH_OF_YEAR;
  const evidence = opensBooks ? first : previousMonth(first);
  const issues: string[] = [...problems];
  // With no month read at all, the missing months below say it better.
  if (!accounts.length && !problems.length && captures.size) issues.push("No Tally ledger is captured for this dealer in the selected period.");

  const names = new Map(accounts.map((a) => [a.guid, a.name]));
  for (const key of [evidence, ...wanted])
    for (const { guid } of accounts) {
      const balance = captures.get(key)?.balances.get(guid);
      if (balance) names.set(guid, balance.name); // later months win, so a renamed ledger shows its current name
    }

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
  const moved = (guid: string, monthKey: string, before = "9999") =>
    sorted.reduce(
      (sum, l) => (l.guid === guid && l.date.slice(0, 7) === monthKey && l.date < before ? sum + l.amount : sum),
      0n,
    );

  for (const { text, many } of spans(wanted.filter((m) => !captures.has(m))))
    issues.push(`${text} ${many ? "have" : "has"} not been synced from Tally.`);
  // Absent from a month that was read is not a zero balance: Tally lists an unused ledger with an explicit zero.
  const required = opensBooks ? wanted : [evidence, ...wanted];
  for (const { guid } of accounts)
    for (const { text } of spans(required.filter((m) => captures.has(m) && !captures.get(m)!.balances.has(guid))))
      issues.push(`${names.get(guid)} was not in the ${text} data read from Tally, so its balance for that period is not known.`);

  /** One ledger's balance before the first day of a month, or null when it is not established. */
  const balanceBefore = (guid: string, monthKey: string): bigint | null => {
    if (Number(monthKey.slice(5)) === FIRST_MONTH_OF_YEAR) return captures.get(monthKey)?.balances.get(guid)?.opening ?? null;
    const key = previousMonth(monthKey);
    const earlier = captures.get(key);
    return earlier && earlier.throughDate >= monthEnd(key) ? (earlier.balances.get(guid)?.closing ?? null) : null;
  };

  // A month is sound when every ledger's opening plus its transactions gives the closing balance Tally reported.
  let through: string | null = null;
  let unbroken = accounts.length > 0 && !problems.length;
  const sound = new Set<string>();
  for (const monthKey of wanted) {
    const capture = captures.get(monthKey);
    let good = unbroken && !!capture;
    if (capture) {
      const needed = [monthEnd(monthKey), to, today].sort()[0];
      const covered = capture.throughDate >= needed;
      if (!covered) issues.push(`${monthName(monthKey)} is synced only up to ${dmy(capture.throughDate)}.`);
      for (const { guid } of accounts) {
        const before = balanceBefore(guid, monthKey);
        const closing = capture.balances.get(guid)?.closing;
        if (before === null || closing === undefined) good = false; // reported as missing, above or below
        else if (before + moved(guid, monthKey) !== closing) {
          good = false;
          issues.push(
            `${names.get(guid)}: ${monthName(monthKey)} transactions do not add up to Tally's closing balance. That month, or one before it, needs a fresh sync.`,
          );
        }
      }
      if (good) {
        sound.add(monthKey);
        through = capture.throughDate < to ? capture.throughDate : to;
      }
      if (!covered) good = false; // its own rows are right up to that day, nothing after it is
    }
    unbroken = good;
  }
  if (to > today) through = through && through < today ? through : through && today;

  let opening: bigint | null = null;
  if (accounts.length && !problems.length) {
    const before = accounts.map(({ guid }) => balanceBefore(guid, first));
    // Starting inside a month also needs that month's own earlier days.
    const own = from.slice(8) === "01" || (sound.has(first) && captures.get(first)!.throughDate >= from);
    if (own && before.every((b) => b !== null))
      opening = accounts.reduce((sum, { guid }, i) => sum + before[i]! + moved(guid, first, from), 0n);
    else if (!captures.has(evidence)) issues.push(`The opening balance needs ${monthName(evidence)} to be synced from Tally.`);
    else if (!opensBooks && captures.get(evidence)!.throughDate < monthEnd(evidence))
      issues.push(`The opening balance needs all of ${monthName(evidence)}, which is synced only up to ${dmy(captures.get(evidence)!.throughDate)}.`);
  }

  let running = opening;
  let totalDebit = 0n;
  let totalCredit = 0n;
  const rows: StatementRow[] = [];
  for (const line of sorted) {
    if (line.date < from || line.date > to) continue;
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
      // From the first month that is missing or does not add up, a running figure would be a guess.
      balance: sound.has(line.date.slice(0, 7)) ? running : null,
    });
  }

  return {
    opening,
    closing: unbroken ? running : null,
    totalDebit,
    totalCredit,
    rows,
    issues: [...new Set(issues)],
    reconciled: !issues.length && unbroken && opening !== null,
    through,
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
