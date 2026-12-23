"use client";
import { NativeSelect } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatCurrency, cn } from "@/lib/utils";
import { useDealerNameResolver } from "@/features/dealers/dealer-name-ui";
import { useLabelResolver } from "@/features/labels/label-ui";
import type { DealerProductFinancialRow } from "./group-dealer-summary";

export { durationColumns, durationValues } from "./dealer-duration-values";
import { durationColumns, durationValues, durationReview } from "./dealer-duration-values";
export function GroupDealerPlan({ rows, options, periodLabel, dealerId, onDealerChange }: { rows: DealerProductFinancialRow[]; options: { id: string; name: string }[]; periodLabel: string; dealerId: string; onDealerChange: (id: string) => void }) {
  const resolveName = useDealerNameResolver();
  const t = useLabelResolver();
  const dealers = options.map(dealer => ({ ...dealer, name: resolveName(dealer.id,dealer.name) })).sort((a,b) => a.name.localeCompare(b.name));
  const selected = dealers.some(row => row.id === dealerId) ? dealerId : "";
  const products = rows.filter(row => row.dealerId === selected);
  const totals = products.reduce((sum, row) => durationValues(row).map((value, i) => sum[i] + value), durationColumns.map(() => 0));
  const mixed = products.some(row => (row.actualUnits?.length ?? 0) > 1);
  const mixedSeason = products.some(row => (row.seasonUnits?.length ?? 0) > 1);
  const format = (value: number, i: number) => i >= 8 ? formatCurrency(value) : value.toLocaleString("en-IN", { maximumFractionDigits: 6 });
  return <div className="phone-flow space-y-3">
    <div className="flex flex-wrap items-center gap-3">
      <label htmlFor="duration-dealer" className="text-sm">{t("territory.filter.dealer")}</label>
      <NativeSelect id="duration-dealer" aria-label="Dealer Plan dealer" dealerOptions className="w-80" placeholder="Choose Dealer…" value={selected} onChange={event => onDealerChange(event.target.value)} options={dealers.map(dealer => ({ value: dealer.id, label: dealer.name }))} />
      <span className="text-sm text-muted-foreground">{periodLabel}</span>
    </div>
    <p className="text-xs text-muted-foreground">Read-only. Duration columns use the selected months. Remaining = Season Qty − Planned (All Months); Pending = Season Qty − Season Sales; Pending (Duration) = Duration Plan − Duration Sales.</p>
    <div className="phone-flow-table max-h-[65vh] overflow-auto rounded-lg border bg-background">
      <Table stickyFirstColumn stickyHeader externalScroll aria-label="Dealer duration plan">
        <TableHeader><TableRow><TableHead className="min-w-48">{t("territory.col.product")}</TableHead>{durationColumns.map(column => <TableHead key={column.labelKey} className="min-w-28 text-right">{t(column.labelKey)}</TableHead>)}</TableRow></TableHeader>
        <TableBody>{products.length ? products.map(row => <TableRow key={row.productId}>
          <TableCell className="font-medium">{row.productName}{row.reviewNotice && <p className="mt-1 text-xs text-warning">{row.reviewNotice}</p>}</TableCell>
          {durationValues(row).map((value, i) => <TableCell key={i} className={cn("text-right tabular-nums", value < 0 && "text-destructive")}>
            {durationReview(row,i) ?? format(value,i)}
          </TableCell>)}
        </TableRow>) : <TableRow><TableCell colSpan={12} className="py-8 text-center text-muted-foreground">{selected ? "No products for these filters." : "Choose a dealer to view the duration plan."}</TableCell></TableRow>}</TableBody>
        {!!products.length && <tfoot className="sticky bottom-0 z-20 bg-background"><TableRow className="bg-primary/10 font-semibold"><TableCell>{t("territory.row.total")}</TableCell>{totals.map((value,i) => <TableCell key={i} className="text-right tabular-nums">{(mixedSeason && [3,4].includes(i) || mixed && [6,7].includes(i)) ? "Mixed units" : format(value,i)}</TableCell>)}</TableRow></tfoot>}
      </Table>
    </div>
  </div>;
}
