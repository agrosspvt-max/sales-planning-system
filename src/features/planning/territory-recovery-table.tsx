"use client";

import type { ReactNode } from "react";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { SectionColgroup } from "@/components/ui/table-group";
import { DealerName } from "@/features/dealers/dealer-name-ui";
import { DealerTableBody } from "@/features/dealers/dealer-table-ui";
import { LabelSectionHeaderRow, Th, useLabel, type LabelSection } from "@/features/labels/label-ui";
import type { LabelKey } from "@/features/labels/labels";
import { LastPaymentInfo } from "@/features/recovery/last-payment-info";
import { recoveryMonthTotals, recoveryWeekTotals, storedMonth, storedWeek, weekViewFigures, weekViewTotals } from "@/features/recovery/recovery-calc";
import { formatDMY } from "@/lib/date-format";
import { lastPaymentDisplay } from "@/lib/last-payment-display";
import { formatCurrency } from "@/lib/utils";
import type { TerritoryRecoveryDealer } from "./group-recovery.server";

type Dealer = TerritoryRecoveryDealer;
type Column = { label: LabelKey; value: (dealer: Dealer) => ReactNode; total?: (dealers: Dealer[]) => ReactNode };
const money = (value: number) => formatCurrency(value);
const percent = (value: number | null) => value == null ? "—" : `${Math.round(value)}%`;
const monthTotals = (dealers: Dealer[]) => recoveryMonthTotals(dealers, storedMonth, "ratioOfSums");

function LastPayment({ dealer, throughDate }: { dealer: Dealer; throughDate: string | null }) {
  const fallback = useLabel("recovery.lastPaymentFallback");
  const point = dealer.lastPayment;
  const payment = lastPaymentDisplay({ date: point?.date ?? null, amount: point?.amount ?? null, outstanding: dealer.outstanding });
  return <div className="flex items-center justify-end gap-1">
    {payment.kind === "real" ? <span className="whitespace-nowrap">
      {formatDMY(payment.date)}
      <span className="block text-[10px] font-medium text-success">{money(payment.amount)}</span>
    </span> : payment.kind === "fallback" ? <span className="text-warning">{fallback}</span> : "—"}
    <LastPaymentInfo dealerName={dealer.dealerName} payments={dealer.recentPayments ?? []} throughDate={throughDate} />
  </div>;
}

const receiptColumn = (date: string | null): Column => ({
  label: "recovery.lastPayment",
  value: (dealer) => <LastPayment dealer={dealer} throughDate={date} />,
});
const currentBalance = (d: Dealer) => d.balanceDate ? <>
  {money(d.outstanding)}
  <span className="block whitespace-nowrap text-[10px] text-muted-foreground">{formatDMY(d.balanceDate)}</span>
</> : "—";

function monthColumns(throughDate: string | null) {
  return [
    { label: "recovery.currentOutstanding", value: currentBalance, total: (ds) => ds.some(d => d.balanceDate) ? money(monthTotals(ds).outstanding) : "—" },
    { label: "recovery.outstandingTillDate", value: (d) => d.hasOpeningBalance ? money(d.outstandingTillDate) : "—", total: (ds) => ds.some(d => d.hasOpeningBalance) ? money(monthTotals(ds).outstandingTillDate) : "—" },
    receiptColumn(throughDate),
    { label: "recovery.overdue", value: (d) => money(d.overdue), total: (ds) => money(monthTotals(ds).overdue) },
    { label: "recovery.due", value: (d) => money(d.due), total: (ds) => money(monthTotals(ds).due) },
    { label: "recovery.dueOverdue", value: (d) => money(d.due + d.overdue), total: (ds) => { const t = monthTotals(ds); return money(t.due + t.overdue); } },
    { label: "recovery.recoveryPlan", value: (d) => money(d.monthRecoveryPlan), total: (ds) => money(monthTotals(ds).recoveryPlan) },
    { label: "recovery.runningOsBills", value: (d) => money(d.running), total: (ds) => money(monthTotals(ds).runningOs) },
    { label: "recovery.runningRecoveryPlan", value: (d) => money(d.monthRunningRecovery), total: (ds) => money(monthTotals(ds).runningRecoveryPlan) },
    { label: "recovery.recoveryPct", value: (d) => percent(d.running > 0 ? d.monthRunningRecovery / d.running * 100 : 0), total: (ds) => percent(monthTotals(ds).recoveryPct * 100) },
    { label: "recovery.monthTotal", value: (d) => money(d.monthRecoveryPlan + d.monthRunningRecovery), total: (ds) => money(monthTotals(ds).monthTotal) },
    { label: "recovery.srCr", value: (d) => money(d.srCr), total: (ds) => money(monthTotals(ds).srCr) },
    { label: "recovery.liveRecovery", value: (d) => money(d.liveRecovery), total: (ds) => money(monthTotals(ds).liveRecovery) },
    { label: "recovery.actualRunningRecovery", value: (d) => money(d.actualRunningRecovery), total: (ds) => money(monthTotals(ds).actualRunningRecovery) },
  ] satisfies Column[];
}

function weekColumns(weekNo: number, throughDate: string | null) {
  const plan = (d: Dealer) => { const value = storedWeek(d, weekNo); return value.plan + value.running; };
  const figures = (d: Dealer) => weekViewFigures(d, weekNo, plan(d));
  const totals = (ds: Dealer[]) => weekViewTotals(ds, weekNo, plan);
  return [
    receiptColumn(throughDate),
    { label: "recovery.thisWeeksDue", value: (d) => money(d.dueByWeek[weekNo] ?? 0), total: (ds) => money(totals(ds).due) },
    { label: "recovery.monthRecPlan", value: (d) => money(figures(d).monthPlan), total: (ds) => money(totals(ds).monthPlan) },
    { label: "recovery.monthActualRec", value: (d) => money(figures(d).monthActual), total: (ds) => money(totals(ds).monthActual) },
    { label: "recovery.monthPendency", value: (d) => money(figures(d).monthPendency), total: (ds) => money(totals(ds).monthPendency) },
    { label: "recovery.thisWeekRecPlan", value: (d) => money(figures(d).weekPlan), total: (ds) => money(totals(ds).weekPlan) },
    { label: "recovery.weekActualRec", value: (d) => money(figures(d).weekActual), total: (ds) => money(totals(ds).weekActual) },
    { label: "recovery.weekSrCn", value: (d) => money(figures(d).weekSrCn), total: (ds) => money(totals(ds).weekSrCn) },
    { label: "recovery.weekRecPercent", value: (d) => percent(figures(d).weekPercent), total: (ds) => percent(totals(ds).weekPercent) },
    { label: "recovery.weekNoPlan", value: (d) => d.monthNoPlan || d.weeks[weekNo]?.weekNoPlan ? <NoPlan /> : "—" },
  ] satisfies Column[];
}

function NoPlan() {
  return useLabel("recovery.weekNoPlan");
}

const monthSections: LabelSection[] = [
  { labelKey: "recovery.section.dealerClosing", span: 3, tone: "blue" },
  { labelKey: "recovery.section.recoveryPlanning", span: 4, tone: "amber", color: "#FF3445" },
  { labelKey: "recovery.section.recoveryProgress", span: 3, tone: "green" },
  { labelKey: "recovery.section.results", span: 1, tone: "purple" },
  { labelKey: "recovery.section.daybook", span: 3, tone: "slate" },
];
const weekSections: LabelSection[] = [
  { labelKey: "recovery.section.dealerData", span: 2, tone: "blue" },
  { labelKey: "recovery.section.monthRecoveryStatus", span: 3, tone: "amber" },
  { labelKey: "recovery.section.weekRecoveryPerformance", span: 5, tone: "purple" },
];

type Officer = { key: string; name: ReactNode; dealers: Dealer[] };
type SummaryColumn<T> = { label: LabelKey; value: (row: T) => ReactNode };

const monthSummary: SummaryColumn<ReturnType<typeof monthTotals>>[] = [
  { label: "territory.recovery.currentOutstanding", value: t => money(t.outstanding) },
  { label: "territory.recovery.outstandingTillDate", value: t => money(t.outstandingTillDate) },
  { label: "territory.recovery.overdue", value: t => money(t.overdue) },
  { label: "territory.recovery.due", value: t => money(t.due) },
  { label: "territory.recovery.recoveryPlan", value: t => money(t.recoveryPlan) },
  { label: "territory.recovery.runningOsBills", value: t => money(t.runningOs) },
  { label: "territory.recovery.runningOsTillDate", value: t => money(t.runningOsTillDate) },
  { label: "territory.recovery.runningRecoveryPlan", value: t => money(t.runningRecoveryPlan) },
  { label: "territory.recovery.recoveryPct", value: t => percent(t.recoveryPct * 100) },
  { label: "territory.recovery.srCr", value: t => money(t.srCr) },
  { label: "territory.recovery.liveRecovery", value: t => money(t.liveRecovery) },
  { label: "territory.recovery.actualRunningRecovery", value: t => money(t.actualRunningRecovery) },
  { label: "territory.recovery.monthTotal", value: t => money(t.monthTotal) },
];

const weekSummary: SummaryColumn<ReturnType<typeof recoveryWeekTotals>>[] = [
  { label: "territory.recovery.outstanding", value: t => money(t.outstanding) },
  { label: "territory.recovery.overdue", value: t => money(t.overdue) },
  { label: "territory.recovery.dueThisWeek", value: t => money(t.due) },
  { label: "territory.recovery.recoveryPlan", value: t => money(t.recoveryPlan) },
  { label: "territory.recovery.runningMonthPlan", value: t => money(t.runningMonthPlan) },
  { label: "territory.recovery.weeklyPlanTillDate", value: t => money(t.weeklyPlanTillDate) },
  { label: "territory.recovery.runningPlanThisWeek", value: t => money(t.runningPlanThisWeek) },
  { label: "territory.recovery.weekTotal", value: t => money(t.weekTotal) },
  { label: "territory.recovery.diff", value: t => money(t.diff) },
];

export function TerritoryRecoverySummary({ officers, weekNo, weekCount, seasonal }: {
  officers: Officer[];
  weekNo?: number;
  weekCount: number;
  seasonal: boolean;
}) {
  const total = useLabel("territory.row.total");
  const tableLabel = useLabel("territory.section.officerSummary");
  const values = (dealers: Dealer[]) => {
    if (weekNo) {
      const figures = recoveryWeekTotals(dealers, storedWeek, weekNo, weekCount);
      return weekSummary.map(column => column.value(figures));
    }
    const figures = monthTotals(dealers);
    return monthSummary.map(column => {
      if (column.label === "territory.recovery.outstandingTillDate" && !dealers.some(dealer => dealer.hasOpeningBalance)) return "—";
      return column.value(figures);
    });
  };
  const columns = weekNo ? weekSummary : monthSummary;
  const figures = (dealers: Dealer[]) => values(dealers).map((value, index) =>
    <TableCell key={columns[index].label} className="whitespace-nowrap text-right tabular-nums">{value}</TableCell>,
  );
  return <Table aria-label={tableLabel} stickyFirstColumn stickyHeader externalScroll>
    <TableHeader><TableRow>
      <Th labelKey="territory.recovery.salesOfficer" className="min-w-[180px]" />
      {columns.map(column => <Th key={column.label} labelKey={column.label} className="text-right"
        suffix={seasonal && column.label === "territory.recovery.outstandingTillDate" ? <span className="block text-[10px] normal-case">Season opening</span> : undefined} />)}
    </TableRow></TableHeader>
    <TableBody>{officers.map(officer => <TableRow key={officer.key}>
      <TableCell className="font-medium">{officer.name}</TableCell>
      {figures(officer.dealers)}
    </TableRow>)}</TableBody>
    <tfoot><TableRow className="bg-muted/40 font-semibold">
      <TableCell>{total}</TableCell>
      {figures(officers.flatMap(officer => officer.dealers))}
    </TableRow></tfoot>
  </Table>;
}

export function TerritoryRecoveryTable({ dealers, weekNo, throughDate = null, seasonal = false }: {
  dealers: Dealer[];
  weekNo?: number;
  throughDate?: string | null;
  seasonal?: boolean;
}) {
  const totalLabel = useLabel("territory.row.total");
  const tableLabel = useLabel("territory.section.dealerBreakdown");
  const columns: Column[] = weekNo ? weekColumns(weekNo, throughDate) : monthColumns(throughDate);
  const sections = weekNo ? weekSections : monthSections;
  return <Table aria-label={tableLabel} stickyFirstColumn stickyHeader stickyFooter className="w-max min-w-full" externalScroll>
    <SectionColgroup leading={1} sections={sections} />
    <TableHeader>
      <LabelSectionHeaderRow leading={1} sections={sections} />
      <TableRow>
        <Th labelKey="col.dealer" className="min-w-[170px] max-w-56" />
        {columns.map(column => {
          const suffix = seasonal && column.label === "recovery.outstandingTillDate" ? <span className="block text-[10px] normal-case">Season opening</span> : undefined;
          return seasonal && column.label === "recovery.monthTotal"
            ? <TableHead key={column.label} scope="col" className="min-w-[108px] text-right">Season Recovery Plan Total</TableHead>
            : <Th key={column.label} labelKey={column.label} className="min-w-[108px] text-right" suffix={suffix} />;
        })}
      </TableRow>
    </TableHeader>
    <DealerTableBody>
      {dealers.map(dealer => <TableRow key={dealer.dealerId} data-dealer-id={dealer.dealerId}>
        <TableCell className="max-w-56 font-medium"><DealerName id={dealer.dealerId} name={dealer.dealerName} /></TableCell>
        {columns.map(column => <TableCell key={column.label} className="whitespace-nowrap text-right tabular-nums">{column.value(dealer)}</TableCell>)}
      </TableRow>)}
    </DealerTableBody>
    <tfoot><TableRow className="bg-muted/40 font-semibold">
      <TableCell>{totalLabel}</TableCell>
      {columns.map(column => <TableCell key={column.label} className="whitespace-nowrap text-right tabular-nums">{column.total?.(dealers)}</TableCell>)}
    </TableRow></tfoot>
  </Table>;
}
