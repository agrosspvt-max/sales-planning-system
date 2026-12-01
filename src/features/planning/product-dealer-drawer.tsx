"use client";

import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { DealerName } from "@/features/dealers/dealer-name-ui";
import { useLabelResolver } from "@/features/labels/label-ui";
import { hasPlanningFigures } from "@/lib/product-row-order";
import { cn, formatCurrency } from "@/lib/utils";
import type { DealerProductFinancialRow } from "./group-dealer-summary";
import type { GroupProductRow } from "./group-plan.server";
import { unitBreakdown } from "./product-plan-views";

type Product = Pick<GroupProductRow, "productId" | "productName" | "seasonQty" | "seasonAmount" |
  "plannedAllMonths" | "plannedAllMonthsAmount" | "actual" | "periodSalesUnits" | "nbvPending" | "reviewNotice">;
type Figures = Pick<DealerProductFinancialRow, "seasonQty" | "seasonAmount" | "plannedAllMonths" | "plannedAllMonthsAmount" |
  "actualQty" | "actualAmount" | "actualNbv" | "actualUnits" | "nbvPending" | "reviewNotice">;

const quantity = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 6 });
const numericCell = "text-right tabular-nums";

function ProductDealerFigures({ figures }: { figures: Figures }) {
  const units = figures.actualUnits ?? [];
  const salesQty = units.length > 1
    ? unitBreakdown(units) || "0"
    : [quantity.format(figures.actualQty), units[0]?.unit].filter(Boolean).join(" ");
  return (
    <>
      <TableCell className={cn(numericCell, "border-l")}>{quantity.format(figures.seasonQty ?? 0)}</TableCell>
      <TableCell className={cn(numericCell, "whitespace-nowrap")}>{formatCurrency(figures.seasonAmount ?? 0)}</TableCell>
      <TableCell className={cn(numericCell, "border-l")}>{quantity.format(figures.plannedAllMonths ?? 0)}</TableCell>
      <TableCell className={cn(numericCell, "whitespace-nowrap")}>{formatCurrency(figures.plannedAllMonthsAmount ?? 0)}</TableCell>
      <TableCell className={cn(numericCell, "border-l")}>{salesQty}</TableCell>
      <TableCell className={cn(numericCell, "whitespace-nowrap", figures.actualAmount < 0 && "text-destructive")}>{formatCurrency(figures.actualAmount)}</TableCell>
      <TableCell className={cn(numericCell, "whitespace-nowrap", figures.nbvPending ? "text-warning" : figures.actualNbv < 0 && "text-destructive")}
        title={figures.nbvPending ? figures.reviewNotice : undefined}>
        {figures.nbvPending ? "Pending" : formatCurrency(figures.actualNbv)}
      </TableCell>
    </>
  );
}

export function ProductDealerTable({ product, rows }: { product: Product; rows: readonly DealerProductFinancialRow[] }) {
  const t = useLabelResolver();
  const dealers = rows.filter(row => row.productId === product.productId && (
    hasPlanningFigures(row.seasonQty, row.seasonAmount, row.plannedAllMonths, row.plannedAllMonthsAmount, row.actualQty, row.actualAmount, row.actualNbv) ||
    row.actualUnits?.some(unit => unit.quantity !== 0) || row.nbvPending
  )).sort((a, b) => b.actualAmount - a.actualAmount || a.name.localeCompare(b.name));
  const measureHeadings = [
    "territory.drawer.seasonPlan", "territory.drawer.allMonthsPlan", "territory.summary.actualSales",
  ] as const;
  const total: Figures = {
    ...product,
    actualQty: product.actual.qty,
    actualAmount: product.actual.amount,
    actualNbv: product.actual.nbv,
    actualUnits: product.periodSalesUnits,
  };

  return (
    <Table stickyFirstColumn stickyHeader stickyFooter aria-label={`Dealer plans and sales for ${product.productName}`}>
      <TableHeader>
        <TableRow>
          <TableHead scope="col" className="min-w-[9rem] sm:min-w-[12rem]">{t("territory.drawer.dealer")}</TableHead>
          {measureHeadings.flatMap(key => [
            <TableHead key={`${key}-qty`} scope="col" className="min-w-24 border-l py-2 text-right">{t(key)} {t("territory.drawer.qty")}</TableHead>,
            <TableHead key={`${key}-amount`} scope="col" className="min-w-24 py-2 text-right">{t(key)} ₹</TableHead>,
          ])}
          <TableHead scope="col" className="min-w-24 py-2 text-right">{t("territory.summary.actualNbv")} ₹</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {dealers.map(row => (
          <TableRow key={row.dealerId}>
            <TableCell className="font-medium [overflow-wrap:anywhere]">
              <DealerName id={row.dealerId} name={row.name} />
            </TableCell>
            <ProductDealerFigures figures={row} />
          </TableRow>
        ))}
        {!dealers.length && (
          <TableRow><TableCell colSpan={8} className="py-6 text-muted-foreground">No dealer plans or sales match these filters.</TableCell></TableRow>
        )}
      </TableBody>
      <tfoot>
        <TableRow className="font-semibold">
          <TableCell>{t("territory.row.total")}</TableCell>
          <ProductDealerFigures figures={total} />
        </TableRow>
      </tfoot>
    </Table>
  );
}

export function ProductDealerDrawer({ product, rows, filterLabel, baselineLabel, onClose, trigger }: {
  product: Product;
  rows: readonly DealerProductFinancialRow[];
  filterLabel: string;
  baselineLabel: string;
  onClose: () => void;
  trigger: HTMLButtonElement | null;
}) {
  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent
        className="bottom-0 left-auto right-0 top-0 flex w-full max-w-6xl translate-x-0 translate-y-0 flex-col gap-0 rounded-none p-0 sm:rounded-none"
        onCloseAutoFocus={event => {
          if (trigger?.isConnected) {
            event.preventDefault();
            trigger.focus();
          }
        }}
      >
        <DialogHeader className="border-b p-4 pr-12">
          <DialogTitle>{product.productName}</DialogTitle>
          <DialogDescription>{filterLabel}</DialogDescription>
          <p className="text-xs text-muted-foreground">Plan columns use the season baseline ({baselineLabel}). Actuals follow the selected period.</p>
        </DialogHeader>
        <ProductDealerTable product={product} rows={rows} />
      </DialogContent>
    </Dialog>
  );
}
