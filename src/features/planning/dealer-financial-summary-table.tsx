"use client";

import { ArrowDown, ArrowUp, ArrowUpDown, ChevronDown, ChevronRight } from "lucide-react";
import { DealerName } from "@/features/dealers/dealer-name-ui";
import { DealerTableBody } from "@/features/dealers/dealer-table-ui";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { dealerFinancialTotals, getDealerSummaryColumns, type DealerSalesComparison, type DealerSummaryLayout } from "./group-plan-export";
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
  /** Actual sales / NBV of only the products in the dealer's season plan (Planned Sales comparison, Season filter). */
  seasonPlannedSalesAmount?: number;
  seasonPlannedSalesNbv?: number;
  /** Actual sales / NBV of only the products with a monthly plan in the selected months (Month / Range filter). */
  periodPlannedSalesAmount?: number;
  periodPlannedSalesNbv?: number;
  openingBalance?: DealerFinancialRow & {salesBeforeCredits?:number;nbvBeforeCredits?:number;creditAdjustment?:import("./dealer-credit-adjustments").DealerCreditAdjustment};
  openingSalesAvailable?: boolean;
  openingNbvAvailable?: boolean;
}

export type DealerSummarySort = { key: "dealer"; tagsFirst: boolean } | { key: string; direction: "ascending" | "descending" };

export function DealerFinancialSummaryTable({
  rows,
  externalScroll = false,
  scrollBox = false,
  emptyMessage = "No dealers.",
  onDealerSelect,
  layout = "legacy",
  sort,
  onSort,
  comparison = "actual",
  onComparisonChange,
}: {
  rows: DealerFinancialRow[];
  layout?: DealerSummaryLayout;
  sort?: DealerSummarySort;
  onSort?: (key: string) => void;
  comparison?: DealerSalesComparison;
  onComparisonChange?: (value: DealerSalesComparison) => void;
  externalScroll?: boolean;
  /** Scroll inside its own box (both directions) with the column names and Total row pinned. */
  scrollBox?: boolean;
  emptyMessage?: string;
  onDealerSelect?: (dealerId: string, trigger: HTMLButtonElement) => void;
}) {
  const totals = dealerFinancialTotals(rows);
  const columns = getDealerSummaryColumns(layout, comparison);
  const t = useLabelResolver();
  const Body = onSort ? TableBody : DealerTableBody;

  return (
    <div className={cn("rounded-lg border bg-background", externalScroll && !scrollBox && "w-max min-w-full",
      scrollBox && "max-h-[calc(100dvh-14rem)] overflow-auto")}>
      <Table stickyFirstColumn stickyHeader={externalScroll || scrollBox} stickyFooter={externalScroll || scrollBox} externalScroll={externalScroll || scrollBox}>
        <TableHeader>
          <TableRow>
            <TableHead aria-sort={sort?.key === "dealer" && "tagsFirst" in sort ? sort.tagsFirst ? "other" : "ascending" : undefined}>
              {onSort ? (
                <button type="button" className="inline-flex items-center gap-1 text-left hover:text-foreground" onClick={() => onSort("dealer")}>
                  {t("territory.summary.dealer")}
                  {sort?.key === "dealer" && "tagsFirst" in sort && (
                    <span className="text-xs normal-case">{sort.tagsFirst ? "Tags first" : "A–Z"}</span>
                  )}
                </button>
              ) : t("territory.summary.dealer")}
            </TableHead>
            {columns.map((column) => {
              const direction = sort?.key === column.key && "direction" in sort ? sort.direction : undefined;
              const label = t(column.labelKey);
              const SortIcon = direction === "ascending" ? ArrowUp : direction === "descending" ? ArrowDown : ArrowUpDown;
              const sortLabel = `Sort by ${label} ${direction === "ascending" ? "descending" : "ascending"}`;
              return (
                <TableHead key={column.key} aria-sort={direction} className="text-right">
                  {column.key === "salesAchievement" && onComparisonChange ? (
                    <div className="inline-flex items-center gap-2">
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <button type="button" className="inline-flex items-center gap-1 text-right hover:text-foreground">
                            <span>{label}<span className="block text-xs normal-case">{comparison === "actual" ? "Actual Sales" : "Planned Sales"}</span></span>
                            <ChevronDown aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                          </button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent>
                          <DropdownMenuItem role="menuitemradio" aria-checked={comparison === "actual"} onSelect={() => onComparisonChange("actual")}>Actual Sales</DropdownMenuItem>
                          <DropdownMenuItem role="menuitemradio" aria-checked={comparison === "planned"} onSelect={() => onComparisonChange("planned")}>Planned Sales</DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                      {onSort && <button type="button" aria-label={sortLabel} title={sortLabel} className="rounded p-1 hover:bg-muted hover:text-foreground" onClick={() => onSort(column.key)}>
                        <SortIcon aria-hidden="true" className="h-3.5 w-3.5" />
                      </button>}
                    </div>
                  ) : onSort ? (
                    <button type="button" className="inline-flex items-center justify-end gap-1 text-right hover:text-foreground" onClick={() => onSort(column.key)}>
                      <span>{label}{column.key === "nbvAchievement" && onComparisonChange && <span className="block text-xs normal-case">{comparison === "actual" ? "Actual NBV" : "Planned NBV"}</span>}</span>
                      {(direction || column.key === "nbvAchievement") && <SortIcon aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />}
                    </button>
                  ) : label}
                </TableHead>
              );
            })}
          </TableRow>
        </TableHeader>
        <Body>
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
        </Body>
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
