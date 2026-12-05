"use client";
import { Fragment, useEffect, useState } from "react";
import { ChevronRight, X } from "lucide-react";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ClearanceTag } from "@/components/ui/clearance-tag";
import { CategoryBadge } from "@/components/ui/category-badge";
import { DealerName } from "@/features/dealers/dealer-name-ui";
import { useLabelResolver } from "@/features/labels/label-ui";
import { cn, formatCurrency } from "@/lib/utils";
import type { getProductPlanColumns } from "./group-plan-export";
import { planViewColumnReview } from "./group-plan-export";
import { isNegativeTerritoryPlanMetric } from "./group-plan-metrics";
import { unitBreakdown, type DealerSale, type ViewFigures, type ViewGroup, type ViewProduct } from "./product-plan-views";

const qtyFmt = (n: number) => new Intl.NumberFormat("en-IN", { maximumFractionDigits: 6 }).format(n);

/** Hover text for a "Mixed units" cell: the per-unit quantities that cannot be added together. */
export function mixedUnitsTitle(row: ViewFigures, key: string) {
  const units = key === "periodSold" ? row.periodSalesUnits : ["seasonSales", "pendingSales"].includes(key) ? row.seasonSalesUnits : undefined;
  return (units?.length ?? 0) > 1 ? `Sold in more than one unit: ${unitBreakdown(units)}` : undefined;
}

function dealerQty(sale: DealerSale) {
  if ((sale.units?.length ?? 0) > 1) return unitBreakdown(sale.units);
  return sale.units?.length === 1 ? `${qtyFmt(sale.qty)} ${sale.units[0].unit}` : qtyFmt(sale.qty);
}

/** Dealers who sold one product in the selected period, with their Sales Officer, highest amount first. */
export function DealerSalesTable({ product, periodLabel }: { product: ViewProduct; periodLabel: string }) {
  const t = useLabelResolver();
  const sales = product.dealers ?? [];
  const amount = sales.reduce((sum, sale) => sum + sale.amount, 0);
  const nbv = sales.reduce((sum, sale) => sum + sale.nbv, 0);
  // Sales without dealer detail (never expected) stay visible so the list always reconciles to Act. Amt.
  const other = Math.round((product.actual.amount - amount) * 100) / 100;
  const nbvPending = product.nbvPending || sales.some((sale) => sale.nbvPending);
  return (
    <div className="space-y-2 bg-muted/20 p-3">
      <p className="text-xs text-muted-foreground">{t("territory.section.soldBy")} · {periodLabel}</p>
      {sales.length === 0 && !other ? (
        <p className="text-xs text-muted-foreground">No dealer sales for this product in the selected period.</p>
      ) : (
        <table className="w-full text-xs">
          <thead className="text-muted-foreground">
            <tr className="border-b">
              <th className="py-1 pr-2 text-left font-medium">{t("territory.drawer.dealer")}</th>
              <th className="py-1 pr-2 text-left font-medium">{t("territory.drawer.salesOfficer")}</th>
              <th className="py-1 pr-2 text-right font-medium">{t("territory.drawer.qty")}</th>
              <th className="py-1 pr-2 text-right font-medium">{t("territory.drawer.amount")}</th>
              <th className="py-1 text-right font-medium">{t("territory.drawer.nbv")}</th>
            </tr>
          </thead>
          <tbody>
            {sales.map((sale) => (
              <tr key={sale.dealerId} className="border-b last:border-b-0" data-dealer-id={sale.dealerId}>
                <td className="py-1 pr-2"><DealerName id={sale.dealerId} name={sale.dealerName} /></td>
                <td className="py-1 pr-2">{sale.officerName}</td>
                <td className="whitespace-nowrap py-1 pr-2 text-right tabular-nums">{dealerQty(sale)}</td>
                <td className={cn("whitespace-nowrap py-1 pr-2 text-right tabular-nums", sale.amount < 0 && "text-destructive")}>{formatCurrency(sale.amount)}</td>
                <td className="whitespace-nowrap py-1 text-right tabular-nums">{sale.nbvPending ? "Pending" : formatCurrency(sale.nbv)}</td>
              </tr>
            ))}
            {!!other && (
              <tr className="border-b text-muted-foreground">
                <td className="py-1 pr-2" colSpan={3}>{t("territory.row.withoutDealerDetail")}</td>
                <td className="whitespace-nowrap py-1 pr-2 text-right tabular-nums">{formatCurrency(other)}</td>
                <td />
              </tr>
            )}
          </tbody>
          <tfoot>
            <tr className="font-semibold">
              <td className="pt-1 pr-2" colSpan={3}>{t("territory.row.total")} · {sales.length} dealer{sales.length === 1 ? "" : "s"}</td>
              <td className="whitespace-nowrap pt-1 pr-2 text-right tabular-nums">{formatCurrency(amount + other)}</td>
              <td className="whitespace-nowrap pt-1 text-right tabular-nums">{nbvPending ? "Pending" : formatCurrency(nbv)}</td>
            </tr>
          </tfoot>
        </table>
      )}
    </div>
  );
}

/** Right sidebar for a Category View or Plan View row: its products, highest Act. Amt first, same columns. */
export function ProductGroupDrawer({ group, columns, rowHeading, filterLabel, periodLabel, onClose }: {
  group: ViewGroup;
  columns: ReturnType<typeof getProductPlanColumns>;
  rowHeading: string;
  filterLabel: string;
  periodLabel: string;
  onClose: () => void;
}) {
  const [openProductId, setOpenProductId] = useState<string | null>(null);
  const t = useLabelResolver();
  const dealerView = group.dealers !== undefined;
  const itemCount = group.dealers?.length ?? group.products.length;
  const itemName = dealerView ? "dealer" : "product";
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  const cell = (row: ViewFigures, column: (typeof columns)[number]) => {
    const value = column.value(row);
    return (
      <TableCell key={column.key} title={mixedUnitsTitle(row, column.key)} className={cn("whitespace-nowrap text-right tabular-nums", column.sectionStart && "border-l",
        column.muted && "text-muted-foreground", column.comparison && isNegativeTerritoryPlanMetric(value) && "text-destructive")}>
        {planViewColumnReview(row, column.key) ?? (column.format === "currency" ? formatCurrency(value) : qtyFmt(value))}
      </TableCell>
    );
  };
  return (
    <div className="fixed inset-0 z-40" role="dialog" aria-modal="true" aria-label={`${rowHeading}: ${group.label}`}>
      <div className="absolute inset-0 bg-black/40" onClick={onClose} />
      <div className="absolute right-0 top-0 flex h-full w-full max-w-5xl flex-col border-l bg-background shadow-xl">
        <div className="flex items-start justify-between border-b p-4">
          <div>
            <h2 className="flex items-center gap-2 text-base font-semibold">
              {group.label}{group.category && <CategoryBadge category={group.category} />}
            </h2>
            <p className="text-xs text-muted-foreground">
              {rowHeading} · {itemCount} {itemName}{itemCount === 1 ? "" : "s"} · highest sales first · {filterLabel}
            </p>
            {!dealerView && <p className="text-xs text-muted-foreground">Click a product to see the dealers who sold it.</p>}
          </div>
          <button onClick={onClose} className="rounded p-1 hover:bg-accent" aria-label="Close"><X className="h-4 w-4" /></button>
        </div>
        <div className="flex-1 overflow-auto p-3">
          {itemCount === 0 ? (
            <p className="p-6 text-center text-sm text-muted-foreground">No {itemName}s for this row in the current selection.</p>
          ) : (
            <Table stickyFirstColumn>
              <TableHeader>
                <TableRow>
                  <TableHead className="min-w-[170px]">{t(dealerView ? "territory.drawer.dealer" : "territory.col.product")}</TableHead>
                  {columns.map((column) => (
                    <TableHead key={column.key} className={cn("whitespace-nowrap text-right", column.sectionStart && "border-l")} title={column.title}>{t(column.labelKey)}</TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {group.dealers ? group.dealers.map(dealer => (
                  <TableRow key={dealer.dealerId}>
                    <TableCell className="font-medium"><DealerName id={dealer.dealerId} name={dealer.name} /></TableCell>
                    {columns.map(column => cell(dealer, column))}
                  </TableRow>
                )) : group.products.map((product) => {
                  const open = openProductId === product.productId;
                  return (
                    <Fragment key={product.productId}>
                      <TableRow>
                        <TableCell className="font-medium">
                          <button type="button" aria-expanded={open} className="inline-flex items-center gap-1 text-left hover:underline"
                            onClick={() => setOpenProductId(open ? null : product.productId)}>
                            <ChevronRight className={cn("h-3.5 w-3.5 shrink-0 text-primary transition-transform", open && "rotate-90")} />
                            <span className={product.isClearance ? "text-warning" : "text-primary"}>{product.productName}</span>
                          </button>
                          {product.isClearance && <ClearanceTag qty={product.clearanceQty} />}
                        </TableCell>
                        {columns.map((column) => cell(product, column))}
                      </TableRow>
                      {open && (
                        <TableRow>
                          {/* Sticky to the left edge so the dealer list stays readable while the columns scroll. */}
                          <TableCell colSpan={columns.length + 1} className="p-0">
                            <div className="sticky left-0 max-w-3xl"><DealerSalesTable product={product} periodLabel={periodLabel} /></div>
                          </TableCell>
                        </TableRow>
                      )}
                    </Fragment>
                  );
                })}
              </TableBody>
              <tfoot>
                <TableRow className="bg-muted/40 font-semibold">
                  <TableCell>{t("territory.row.total")}</TableCell>
                  {columns.map((column) => cell(group, column))}
                </TableRow>
              </tfoot>
            </Table>
          )}
        </div>
      </div>
    </div>
  );
}
