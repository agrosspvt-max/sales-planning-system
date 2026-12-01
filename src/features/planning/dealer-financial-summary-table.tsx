"use client";

import { ChevronRight } from "lucide-react";
import { DealerName } from "@/features/dealers/dealer-name-ui";
import { DealerTableBody } from "@/features/dealers/dealer-table-ui";
import { Table, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { dealerFinancialTotals, getDealerSummaryColumns, type DealerSummaryLayout } from "./group-plan-export";
import { cn, formatCurrency, formatPercent } from "@/lib/utils";
import { useLabelResolver } from "@/features/labels/label-ui";

export interface DealerFinancialRow {
  dealerId: string;
  name: string;
  planAmount: number;
  planNbv: number;
  actualAmount: number;
  actualNbv: number;
  actualSalesAvailable?: boolean;
  actualNbvAvailable?: boolean;
  nbvPending?: boolean;
  seasonPlanAmount?: number;
  seasonPlanNbv?: number;
  allMonthsPlanAmount?: number;
  allMonthsPlanNbv?: number;
  openingBalance?: DealerFinancialRow & {salesBeforeCredits?:number;nbvBeforeCredits?:number;creditAdjustment?:import("./dealer-credit-adjustments").DealerCreditAdjustment};
  openingSalesAvailable?: boolean;
  openingNbvAvailable?: boolean;
}

export function DealerFinancialSummaryTable({
  rows,
  externalScroll = false,
  scrollBox = false,
  emptyMessage = "No dealers.",
  onDealerSelect,
  layout = "legacy",
}: {
  rows: DealerFinancialRow[];
  layout?: DealerSummaryLayout;
  externalScroll?: boolean;
  /** Scroll inside its own box (both directions) with the column names and Total row pinned. */
  scrollBox?: boolean;
  emptyMessage?: string;
  onDealerSelect?: (dealerId: string, trigger: HTMLButtonElement) => void;
}) {
  const totals = dealerFinancialTotals(rows);
  const columns = getDealerSummaryColumns(layout);
  const t = useLabelResolver();

  return (
    <div className={cn("rounded-lg border bg-background", externalScroll && !scrollBox && "w-max min-w-full",
      scrollBox && "max-h-[calc(100dvh-14rem)] overflow-auto")}>
      <Table stickyFirstColumn stickyHeader={externalScroll || scrollBox} stickyFooter={externalScroll || scrollBox} externalScroll={externalScroll || scrollBox}>
        <TableHeader>
          <TableRow>
            <TableHead>{t("territory.summary.dealer")}</TableHead>
            {columns.map((column) => (
              <TableHead key={column.key} className="text-right">{t(column.labelKey)}</TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <DealerTableBody>
          {rows.length === 0 ? (
            <TableRow><TableCell colSpan={columns.length+1} className="py-8 text-center text-muted-foreground">{emptyMessage}</TableCell></TableRow>
          ) : (
            rows.map((r) => (
              <TableRow key={r.dealerId} data-dealer-id={r.dealerId}>
                <TableCell className="font-medium">
                  {onDealerSelect ? (
                    <button
                      type="button"
                      aria-haspopup="dialog"
                      className="inline-flex items-center gap-1 rounded-sm text-left text-primary hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
                      onClick={(event) => onDealerSelect(r.dealerId, event.currentTarget)}
                    >
                      <span><DealerName id={r.dealerId} name={r.name} /></span>
                      <ChevronRight aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                    </button>
                  ) : (
                    <DealerName id={r.dealerId} name={r.name} />
                  )}
                </TableCell>
                {columns.map((column) => (
                  <TableCell key={column.key} className={cn("text-right tabular-nums",
                    (column.key === "actualAmount" || column.key === "actualNbv") && "text-muted-foreground")}>
                    {column.available?.(r) === false ? r.nbvPending && (column.key === "actualNbv" || column.key === "nbvAchievement") ? "Pending" : "—" : column.format === "percent" ? formatPercent(column.value(r)) : formatCurrency(column.value(r))}
                  </TableCell>
                ))}
              </TableRow>
            ))
          )}
        </DealerTableBody>
        <tfoot>
          <TableRow className="bg-muted/40 font-semibold">
            <TableCell>{t("territory.row.total")}</TableCell>
            {columns.map((column) => (
              <TableCell key={column.key} className="text-right tabular-nums">
                {column.available?.(totals) === false ? totals.nbvPending && (column.key === "actualNbv" || column.key === "nbvAchievement") ? "Pending" : "—" : column.format === "percent" ? formatPercent(column.value(totals)) : formatCurrency(column.value(totals))}
              </TableCell>
            ))}
          </TableRow>
        </tfoot>
      </Table>
    </div>
  );
}
