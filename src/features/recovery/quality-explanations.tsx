"use client";

import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { api } from "@/lib/api-client";
import { formatDMY } from "@/lib/date-format";
import { partialMonthThrough, type MonthlyRecoverySource, type RecoveryQualityReport, type RecoveryReceipt } from "./quality";

const currency = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2 });
const number = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 1 });
const percent = new Intl.NumberFormat("en-IN", { style: "percent", maximumFractionDigits: 1 });
const monthName = new Intl.DateTimeFormat("en-IN", { month: "short", year: "numeric", timeZone: "UTC" });
export const recoveryAmount = (value: number | null) => value === null ? "—" : currency.format(value);
export const recoveryDays = (value: number | null) => value === null ? "—" : `${number.format(value)} days`;
export const recoveryPercent = (value: number | null) => value === null ? "—" : percent.format(value);
export const recoveryMonth = (month: string) => monthName.format(new Date(month + "-01"));
/** "Dec 2026", or "Dec 2026 (to 08/12/2026)" while the month is still in progress on the report date. */
export const recoveryMonthHeading = (month: string, through?: string) => {
  const partial = through ? partialMonthThrough(month, through) : null;
  return partial ? `${recoveryMonth(month)} (to ${formatDMY(partial)})` : recoveryMonth(month);
};
const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

const definitions = {
  dealer: { label: "Dealer", description: "The dealer name, using its saved alias when one is available. State and Sales Officer filters use the dealer’s current assignment." },
  totalDue: {
    label: "Total Due",
    description: "The amount due for the selected period, before deducting recoveries.",
    formula: "Opening outstanding for the first selected month + actual sales for the selected months through the report date. The smaller line shows total recovery.",
  },
  totalRecovery: {
    label: "Total Recovery",
    description: "The amount recovered across the selected period, shown beneath Total Due.",
    formula: "Add the available monthly recovery amounts in the report.",
  },
  monthlyRecovery: {
    label: "Monthly Recovery",
    description: "The amount recovered in the month. Verified Tally dates use the published receipts. For other months, the report compares dated receipts with the saved monthly recovery and uses the higher amount. A month still in progress covers dates up to the report date.",
    formula: "The smaller line shows monthly recovery ÷ opening outstanding for that month × 100.",
  },
  monthlyPercent: {
    label: "Monthly Recovery Percentage",
    description: "The share of the dealer’s opening outstanding recovered during the month. Opening outstanding is the plan’s Outstanding Till figure, or its Outstanding when that is not recorded. A positive opening outstanding is needed.",
    formula: "Monthly recovery ÷ opening outstanding for the same month × 100.",
  },
  paymentDays: {
    label: "Average Payment Days",
    description: "The average gap between the dealer’s latest three payment dates up to the report date. Receipts on the same day count as one payment. This uses the dealer’s full receipt history, not only the selected months.",
    formula: "(Days from payment date 1 to payment date 2 + days from payment date 2 to payment date 3) ÷ 2.",
  },
  paymentAmount: {
    label: "Average Payment Amount",
    description: "The average individual receipt amount in the selected months. Each receipt counts separately, even when several are on the same day.",
    formula: "Total of the individual receipts in the selected months ÷ number of those receipts.",
  },
  billClearingDays: {
    label: "Average Bill Clearing Days",
    description: "The average time taken to settle the latest three fully cleared bills. The final linked payment determines the clearing date, and a recorded same-day cash settlement counts as zero days. This uses the dealer’s full bill history up to the report date, not only the selected months.",
    formula: "Add the days from bill date to full payment for the three bills, then divide by 3.",
  },
  running: {
    label: "Average Monthly Running Recovery",
    description: "This field is reserved. Its calculation will be defined separately.",
  },
} satisfies Record<string, { label: string; description: string; formula?: string }>;

export type QualityMetric = keyof typeof definitions;
export const qualityMetricLabel = (metric: QualityMetric) => definitions[metric].label;
export type QualityExplanation =
  | { metric: QualityMetric; month?: string; through?: string }
  | { metric: QualityMetric; month?: string; through?: string; dealer: string; query: string };

const sourceLabels: Record<MonthlyRecoverySource, string> = {
  verified: "Dated receipts with verified Tally coverage",
  receipts: "Dated receipts",
  saved: "Saved monthly recovery in Recovery Planning",
  future: "Month is after the report date",
  missing: "No recovery record",
};

function BreakdownTable({ headers, rows }: { headers: string[]; rows: ReactNode[][] }) {
  return <div className="rounded-md border">
    <Table>
      <TableHeader><TableRow>{headers.map((header, i) =>
        <TableHead key={header} className={i === 0 ? undefined : "text-right"}>{header}</TableHead>)}</TableRow></TableHeader>
      <TableBody>{rows.map((cells, i) => <TableRow key={i}>{cells.map((value, j) =>
        <TableCell key={j} className={j === 0 ? undefined : "text-right tabular-nums"}>{value}</TableCell>)}</TableRow>)}</TableBody>
    </Table>
  </div>;
}

function ReceiptTable({ receipts, reference = false }: { receipts: RecoveryReceipt[]; reference?: boolean }) {
  if (!receipts.length) return <p className="text-sm text-muted-foreground">No dated receipts for this calculation.</p>;
  return <BreakdownTable headers={reference ? ["Date", "Receipt reference", "Amount"] : ["Date", "Amount"]}
    rows={receipts.map((receipt) => reference
      ? [formatDMY(receipt.date), receipt.reference || "—", recoveryAmount(receipt.amount)]
      : [formatDMY(receipt.date), recoveryAmount(receipt.amount)])} />;
}

function Result({ children }: { children: ReactNode }) {
  return <p className="rounded-md border bg-muted/30 px-3 py-2 font-medium tabular-nums">{children}</p>;
}

function DealerBreakdown({ metric, month, report }: { metric: QualityMetric; month?: string; report: RecoveryQualityReport }) {
  const row = report.rows[0];
  const detail = row?.breakdown;
  if (!detail) return <p role="alert">Breakdown unavailable for this dealer.</p>;

  if (metric === "totalDue") {
    const sales = detail.sales.flatMap((line) => line.amount === null ? [] : [line.amount]);
    const hasSales = sales.length > 0 && sales.length === detail.sales.length;
    return <>
      <BreakdownTable headers={["Input", "Source", "Amount"]} rows={[
        [`Opening outstanding · ${recoveryMonth(report.start)}`, "Recovery Planning", recoveryAmount(detail.opening)],
        ...detail.sales.map((line) => [`Sales · ${recoveryMonth(line.month)}`, line.source ?? "No recorded sales figure", recoveryAmount(line.amount)]),
      ]} />
      <Result>Opening outstanding {recoveryAmount(detail.opening)} + sales {recoveryAmount(hasSales ? sum(sales) : null)} = {recoveryAmount(row.totalDue)}</Result>
      {row.totalDue === null && <p className="text-sm text-muted-foreground">Total Due needs an opening outstanding and a sales figure for each month included through the report date.</p>}
    </>;
  }
  if (metric === "totalRecovery") {
    return <>
      <BreakdownTable headers={["Month", "Source", "Recovery"]} rows={report.months.map((key, i) =>
        [recoveryMonth(key), sourceLabels[detail.recovery[i].source], recoveryAmount(row.monthly[i].recovery)])} />
      <Result>Total of available monthly recoveries = {recoveryAmount(row.totalRecovery)}</Result>
    </>;
  }
  if (metric === "monthlyRecovery" || metric === "monthlyPercent") {
    const i = report.months.indexOf(month ?? "");
    const evidence = detail.recovery[i];
    if (!evidence) return <p role="alert">This month is unavailable in the current report.</p>;
    const { recovery, percent } = row.monthly[i];
    return <>
      <BreakdownTable headers={["Input", "Amount"]} rows={[
        ["Dated receipt total", recoveryAmount(evidence.datedTotal)],
        ["Saved monthly recovery", recoveryAmount(evidence.saved)],
        ["Opening outstanding", recoveryAmount(evidence.opening)],
      ]} />
      <Result>{metric === "monthlyPercent"
        ? `${recoveryAmount(recovery)} ÷ ${recoveryAmount(evidence.opening)} × 100 = ${recoveryPercent(percent)}`
        : `Monthly recovery = ${recoveryAmount(recovery)}`}</Result>
      <p className="text-sm text-muted-foreground">Source used: {sourceLabels[evidence.source]}.</p>
      {metric === "monthlyPercent" && percent === null && <p className="text-sm text-muted-foreground">A recovery figure and positive opening outstanding are required.</p>}
      {evidence.receipts.length > 0 && <>
        <p className="text-sm font-medium">Dated receipt totals by day</p>
        <ReceiptTable receipts={evidence.receipts} />
      </>}
    </>;
  }
  if (metric === "paymentDays") {
    const { receipts, gaps, average } = detail.paymentIntervals;
    return <>
      <BreakdownTable headers={["Payment date", "Receipt references", "Amount received", "Gap since previous payment"]} rows={receipts.map((receipt, i) =>
        [formatDMY(receipt.date), receipt.reference || "—", recoveryAmount(receipt.amount), recoveryDays(gaps[i - 1] ?? null)])} />
      {average === null
        ? <p className="text-sm text-muted-foreground">Three payment dates are required. Available payment dates: {receipts.length}.</p>
        : <Result>({number.format(gaps[0])} + {number.format(gaps[1])}) ÷ 2 = {recoveryDays(average)}</Result>}
    </>;
  }
  if (metric === "paymentAmount") {
    const receipts = detail.periodPayments;
    return <>
      <ReceiptTable receipts={receipts} reference />
      {receipts.length > 0 && <Result>{recoveryAmount(sum(receipts.map(({ amount }) => amount)))} ÷ {receipts.length} receipts = {recoveryAmount(row.paymentAmount)}</Result>}
    </>;
  }
  if (metric === "billClearingDays") {
    const { bills, average } = detail.billClearing;
    return <>
      {bills.map((bill, i) => <details key={`${bill.number}-${i}`} className="rounded-md border px-3 py-2">
        <summary className="cursor-pointer text-sm font-medium">
          Bill {bill.number} · {recoveryAmount(bill.amount)} · {recoveryDays(bill.days)}
        </summary>
        <p className="my-2 text-sm text-muted-foreground">Billed {formatDMY(bill.billDate)} · fully paid {formatDMY(bill.clearedDate)}{bill.cash && " · same-day cash settlement"}</p>
        <ReceiptTable receipts={bill.payments} />
      </details>)}
      {average === null
        ? <p className="text-sm text-muted-foreground">Three fully cleared bills with linked settlement evidence are required. Available bills: {bills.length}.</p>
        : <Result>({bills.map(({ days }) => number.format(days)).join(" + ")}) ÷ 3 = {recoveryDays(average)}</Result>}
    </>;
  }
  return null;
}

export function QualityExplanationDialog({ selection, onClose, onCloseAutoFocus }: {
  selection: QualityExplanation | null;
  onClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
}) {
  const detail = selection && "dealer" in selection ? selection : null;
  const request = useQuery<RecoveryQualityReport>({
    queryKey: ["recovery-quality-detail", detail?.query],
    queryFn: () => api.get(`/api/recovery/quality?${detail!.query}`),
    enabled: !!detail,
  });
  if (!selection) return null;
  const definition: { label: string; description: string; formula?: string } = definitions[selection.metric];
  return <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
    <DialogContent className="max-h-[85dvh] w-[calc(100%-2rem)] max-w-2xl overflow-y-auto" onCloseAutoFocus={onCloseAutoFocus}>
      <DialogHeader className="pr-5">
        <DialogTitle>{definition.label}{selection.month && ` · ${recoveryMonthHeading(selection.month, selection.through)}`}</DialogTitle>
        <DialogDescription>{detail ? `${detail.dealer} · ${definition.description}` : definition.description}</DialogDescription>
      </DialogHeader>
      {definition.formula && <p className="text-sm">{definition.formula}</p>}
      {detail && <>
        {request.isPending && <p role="status" className="text-sm text-muted-foreground">Loading calculation details…</p>}
        {request.error && <div role="alert" className="flex items-center gap-3 text-sm">
          {request.error.message} <Button variant="outline" size="sm" onClick={() => void request.refetch()}>Retry</Button>
        </div>}
        {request.data && <>
          <p className="text-xs text-muted-foreground">Data through {formatDMY(request.data.rows[0]?.breakdown?.through)}.</p>
          <DealerBreakdown metric={selection.metric} month={selection.month} report={request.data} />
        </>}
      </>}
    </DialogContent>
  </Dialog>;
}
