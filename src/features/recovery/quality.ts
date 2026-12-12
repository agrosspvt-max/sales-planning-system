export const recoveryDealerFilters = [
  { value: "ACTIVE", label: "Active" },
  { value: "INACTIVE", label: "Inactive" },
  { value: "LEGAL", label: "Legal" },
  { value: "DEFAULTER", label: "Defaulter" },
] as const;

export type RecoveryDealerFilter = (typeof recoveryDealerFilters)[number]["value"];

/** Dealer Tag filter (multi-select): "A,B" (URL / query) or a list → the valid tags, deduplicated, in the filter's own order. */
export function parseDealerTagFilter(raw: unknown): RecoveryDealerFilter[] {
  const parts = (Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(",") : []).map((v) => String(v).trim().toUpperCase());
  return recoveryDealerFilters.map((f) => f.value).filter((v) => parts.includes(v));
}

/**
 * Whether a Recovery Plan dealer passes the Dealer Tag filter. Nothing selected = every ACTIVE dealer (inactive dealers stay hidden,
 * as before). Several tags = ANY of them; an inactive dealer only shows through the Inactive tag.
 */
export function matchesDealerTagFilter(dealer: { inactive: boolean; tags: readonly string[] }, selected: readonly string[]): boolean {
  if (selected.length === 0) return !dealer.inactive;
  return selected.some((tag) => (tag === "INACTIVE" || !dealer.inactive) && dealer.tags.includes(tag));
}

export function recoveryDealerTags(dealer: {
  status: string;
  isActive: boolean;
  tagAssignments: { tag: { name: string } }[];
}, noPlanReason?: string | null): string[] {
  const tags = new Set(dealer.tagAssignments.map(({ tag }) => tag.name.trim().toUpperCase()));
  tags.add(dealer.status.toUpperCase());
  if (!dealer.isActive) {
    tags.delete("ACTIVE");
    tags.add("INACTIVE");
  }
  if (noPlanReason?.trim().toUpperCase() === "LEGAL") tags.add("LEGAL");
  return [...tags];
}

export const recoveryDealerSelection = {
  name: true,
  status: true,
  isActive: true,
  tagAssignments: {
    where: { isActive: true, tag: { isActive: true } },
    select: { tag: { select: { name: true } } },
  },
} as const;

export function weeklyPending(plan: number, actual: number) {
  return Math.max(0, Math.round((plan - actual) * 100) / 100);
}

export type RecoveryReceipt = { date: string; amount: number; reference?: string | null };

type Bill = {
  id: string;
  number: string;
  date: string;
  references: string[];
  amount: number;
  cash: boolean;
};

type Allocation = RecoveryReceipt & { receiptId: string; reference: string };

const dayMs = 86_400_000;
const elapsedDays = (start: string, end: string) => (Date.parse(end) - Date.parse(start)) / dayMs;
const paise = (value: number) => Math.round(value * 100);

/** Receipts on the same day are one payment: they are combined before the gaps are measured. */
export function calculatePaymentIntervals(receipts: RecoveryReceipt[]) {
  const byDate = new Map<string, { cents: number; references: string[] }>();
  for (const receipt of receipts) {
    const day = byDate.get(receipt.date) ?? { cents: 0, references: [] };
    day.cents += paise(receipt.amount);
    if (receipt.reference?.trim()) day.references.push(receipt.reference.trim());
    byDate.set(receipt.date, day);
  }
  const latest: RecoveryReceipt[] = [...byDate].sort(([a], [b]) => b.localeCompare(a)).slice(0, 3).reverse()
    .map(([date, day]) => ({ date, amount: day.cents / 100, reference: day.references.join(", ") || null }));
  const gaps = latest.slice(1).map((receipt, i) => elapsedDays(latest[i].date, receipt.date));
  return { receipts: latest, gaps, average: gaps.length === 2 ? (gaps[0] + gaps[1]) / 2 : null };
}

/** The report date when it falls inside `month` before the month's last day, otherwise null (a complete or future month). */
export function partialMonthThrough(month: string, through: string) {
  if (through.slice(0, 7) !== month) return null;
  const lastDay = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);
  return through < lastDay ? through : null;
}

/** Opening outstanding for a plan month: Outstanding Till, or the plan's Outstanding when that is not recorded (as Territory Recovery does). */
export function openingOutstanding(plan: { outstandingTillDate: unknown; outstanding: unknown } | undefined) {
  if (!plan) return null;
  const value = plan.outstandingTillDate ?? plan.outstanding;
  return value === null || value === undefined ? null : Number(value);
}

export type ClearedRecoveryBill = {
  number: string;
  billDate: string;
  clearedDate: string;
  amount: number;
  days: number;
  cash: boolean;
  payments: RecoveryReceipt[];
};

export function calculateBillClearing(bills: Bill[], allocations: Allocation[]) {
  const byReference = new Map<string, Set<string>>();
  for (const bill of bills) {
    for (const ref of bill.references) {
      const ids = byReference.get(ref) ?? new Set<string>();
      ids.add(bill.id);
      byReference.set(ref, ids);
    }
  }
  const payments = new Map<string, Map<string, { date: string; cents: number }>>();
  for (const row of allocations) {
    const ids = byReference.get(row.reference);
    if (ids?.size !== 1) continue;
    const id = [...ids][0];
    const receipts = payments.get(id) ?? new Map();
    const previous = receipts.get(row.receiptId)?.cents ?? 0;
    receipts.set(row.receiptId, { date: row.date, cents: previous + paise(row.amount) });
    payments.set(id, receipts);
  }
  const cleared: ClearedRecoveryBill[] = [];
  for (const bill of bills) {
    if (bill.cash) {
      cleared.push({ number: bill.number, billDate: bill.date, clearedDate: bill.date, amount: bill.amount,
        days: 0, cash: true, payments: [{ date: bill.date, amount: bill.amount }] });
      continue;
    }
    let paid = 0;
    const receipts = [...(payments.get(bill.id)?.values() ?? [])].sort((a, b) => a.date.localeCompare(b.date));
    const applied: RecoveryReceipt[] = [];
    for (const receipt of receipts) {
      if (receipt.date < bill.date) continue;
      applied.push({ date: receipt.date, amount: receipt.cents / 100 });
      paid += receipt.cents;
      if (paid < paise(bill.amount)) continue;
      cleared.push({ number: bill.number, billDate: bill.date, clearedDate: receipt.date, amount: bill.amount,
        days: elapsedDays(bill.date, receipt.date), cash: false, payments: applied });
      break;
    }
  }
  const latest = cleared.sort((a, b) => b.clearedDate.localeCompare(a.clearedDate) || b.billDate.localeCompare(a.billDate)).slice(0, 3);
  return { bills: latest, average: latest.length === 3 ? latest.reduce((sum, bill) => sum + bill.days, 0) / 3 : null };
}

export type MonthlyRecoverySource = "verified" | "receipts" | "saved" | "future" | "missing";
export type RecoveryQualityBreakdown = {
  through: string;
  opening: number | null;
  sales: { month: string; amount: number | null; source: string | null }[];
  recovery: {
    month: string;
    opening: number | null;
    datedTotal: number;
    saved: number | null;
    source: MonthlyRecoverySource;
    receipts: RecoveryReceipt[];
  }[];
  paymentIntervals: ReturnType<typeof calculatePaymentIntervals>;
  periodPayments: RecoveryReceipt[];
  billClearing: ReturnType<typeof calculateBillClearing>;
};

export type RecoveryQualityReport = {
  start: string;
  page: number;
  pages: number;
  end: string;
  /** The last date included in the report: today, or the end of the last selected month if that is earlier. */
  through: string;
  months: string[];
  seasons: { id: string; name: string }[];
  states: { id: string; name: string }[];
  officers: { id: string; name: string; stateId: string | null }[];
  rows: {
    dealerId: string;
    name: string;
    totalDue: number | null;
    totalRecovery: number | null;
    monthly: { recovery: number | null; percent: number | null }[];
    paymentDays: number | null;
    paymentAmount: number | null;
    billClearingDays: number | null;
    breakdown?: RecoveryQualityBreakdown;
  }[];
};
