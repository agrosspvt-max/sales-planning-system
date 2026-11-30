"use client";
import { useEffect } from "react";
import { X } from "lucide-react";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ClearanceTag } from "@/components/ui/clearance-tag";
import { CategoryBadge } from "@/components/ui/category-badge";
import { cn, formatCurrency } from "@/lib/utils";
import type { getProductPlanColumns } from "./group-plan-export";
import { productColumnReview } from "./group-plan-export";
import { isNegativeTerritoryPlanMetric } from "./group-plan-metrics";
import type { ViewFigures, ViewGroup } from "./product-plan-views";

const qtyFmt = (n: number) => new Intl.NumberFormat("en-IN", { maximumFractionDigits: 6 }).format(n);

/** Right sidebar for a Category View or Plan View row: its products, highest Act. Amt first, same columns. */
export function ProductGroupDrawer({ group, columns, rowHeading, filterLabel, onClose }: {
  group: ViewGroup;
  columns: ReturnType<typeof getProductPlanColumns>;
  rowHeading: string;
  filterLabel: string;
  onClose: () => void;
}) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  const cell = (row: ViewFigures, column: (typeof columns)[number]) => {
    const value = column.value(row);
    return (
      <TableCell key={column.key} className={cn("whitespace-nowrap text-right tabular-nums", column.sectionStart && "border-l",
        column.muted && "text-muted-foreground", column.comparison && isNegativeTerritoryPlanMetric(value) && "text-destructive")}>
        {productColumnReview(row, column.key) ?? (column.format === "currency" ? formatCurrency(value) : qtyFmt(value))}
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
              {rowHeading} · {group.products.length} product{group.products.length === 1 ? "" : "s"} · highest sales first · {filterLabel}
            </p>
          </div>
          <button onClick={onClose} className="rounded p-1 hover:bg-accent" aria-label="Close"><X className="h-4 w-4" /></button>
        </div>
        <div className="flex-1 overflow-auto p-3">
          {group.products.length === 0 ? (
            <p className="p-6 text-center text-sm text-muted-foreground">No products for this row in the current selection.</p>
          ) : (
            <Table stickyFirstColumn>
              <TableHeader>
                <TableRow>
                  <TableHead className="min-w-[170px]">Product</TableHead>
                  {columns.map((column) => (
                    <TableHead key={column.key} className={cn("whitespace-nowrap text-right", column.sectionStart && "border-l")} title={column.title}>{column.label}</TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {group.products.map((product) => (
                  <TableRow key={product.productId}>
                    <TableCell className="font-medium">
                      <span className={product.isClearance ? "text-warning" : undefined}>{product.productName}</span>
                      {product.isClearance && <ClearanceTag qty={product.clearanceQty} />}
                    </TableCell>
                    {columns.map((column) => cell(product, column))}
                  </TableRow>
                ))}
              </TableBody>
              <tfoot>
                <TableRow className="bg-muted/40 font-semibold">
                  <TableCell>Total</TableCell>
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
