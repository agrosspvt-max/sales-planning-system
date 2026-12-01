"use client";

import { cn } from "@/lib/utils";
import { useLabelResolver } from "@/features/labels/label-ui";
import { DealerName } from "@/features/dealers/dealer-name-ui";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { TerritoryDealerSummary } from "./group-dealer-summary";
import { TallyDealerSalesDrawer } from "./dealer-sales-drawer-tally";

const money = (value: number) =>
  value.toLocaleString("en-IN", { style: "currency", currency: "INR", minimumFractionDigits: 2, maximumFractionDigits: 2 });
const qty = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 6 });

/**
 * Dealer sidebar of the Territory Plan Dealer Summary: the uploaded Sales Register products behind the
 * dealer's Actual Sales for the selected period and filters. Uploads carry no bills, so there is no
 * bill-wise or returns / credit-note split here.
 */
export function DealerSalesDrawer(props: {
  dealer: TerritoryDealerSummary;
  periodLabel: string;
  onClose: () => void;
  trigger: HTMLButtonElement | null;
  groupId: string;
  queryParams: string;
  categoryFiltered: boolean;
  /** Tally Sales is on: bills, sales returns and credit notes are available. */
  billWise?: boolean;
}) {
  if (props.billWise) return <TallyDealerSalesDrawer {...props} />;
  return <UploadedDealerSalesDrawer {...props} />;
}

function UploadedDealerSalesDrawer({
  dealer,
  periodLabel,
  onClose,
  trigger,
  queryParams,
}: {
  dealer: TerritoryDealerSummary;
  periodLabel: string;
  onClose: () => void;
  trigger: HTMLButtonElement | null;
  queryParams: string;
}) {
  const t = useLabelResolver();
  const params = new URLSearchParams(queryParams);
  const unplanned = params.get("unplanned") === "true";
  const selectedBuckets = (params.get("buckets") ?? "approved")
    .split(",")
    .filter((value) => ["approved", "submitted", "draft"].includes(value));
  const shownBuckets = selectedBuckets.length || unplanned ? selectedBuckets : ["approved"];
  const rows = dealer.products
    .filter((row) => row.actualQty !== 0 || row.actualAmount !== 0 || row.actualNbv !== 0)
    .sort((a, b) => b.actualAmount - a.actualAmount || a.productName.localeCompare(b.productName));
  const total = rows.reduce((sum, row) => ({ amount: sum.amount + row.actualAmount, nbv: sum.nbv + row.actualNbv }), { amount: 0, nbv: 0 });

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent
        className="bottom-0 left-auto right-0 top-0 flex w-full max-w-3xl translate-x-0 translate-y-0 flex-col gap-0 rounded-none p-0 sm:rounded-none"
        onCloseAutoFocus={(event) => {
          if (trigger?.isConnected) {
            event.preventDefault();
            trigger.focus();
          }
        }}
      >
        <DialogHeader className="border-b p-4 pr-12">
          <DialogTitle>
            <DealerName id={dealer.dealerId} name={dealer.name} />
          </DialogTitle>
          <DialogDescription>{periodLabel}</DialogDescription>
          <p className="text-xs text-muted-foreground">
            Included plans: {shownBuckets.join(", ") || "none"} · Unplanned {unplanned ? "included" : "excluded"}
          </p>
        </DialogHeader>
        <div className="min-h-0 flex-1 overflow-y-auto">
          <p className="border-b p-4 text-sm text-muted-foreground">
            Uploaded Sales Register figures for the selected period. Returns and credit notes are already netted into each product.
          </p>
          <Table aria-label={t("territory.drawer.productWise")} className="[&_tr>th:last-child]:pr-8 [&_tr>td:last-child]:pr-8">
            <TableHeader>
              <TableRow>
                <TableHead>{t("territory.drawer.product")}</TableHead>
                <TableHead className="text-right">{t("territory.drawer.qty")}</TableHead>
                <TableHead className="text-right">{t("territory.drawer.sales")}</TableHead>
                <TableHead className="text-right">{t("territory.drawer.nbvSales")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.productId}>
                  <TableCell className="break-words">{row.productName}</TableCell>
                  <TableCell className={cn("whitespace-nowrap text-right tabular-nums", row.actualQty < 0 && "text-destructive")}>
                    {row.actualUnits?.length ? row.actualUnits.map((unit) => `${qty.format(unit.quantity)} ${unit.unit}`).join(" · ") : qty.format(row.actualQty)}
                  </TableCell>
                  <TableCell className={cn("whitespace-nowrap text-right tabular-nums", row.actualAmount < 0 && "text-destructive")}>{money(row.actualAmount)}</TableCell>
                  <TableCell className={cn("whitespace-nowrap text-right tabular-nums", row.actualNbv < 0 && "text-destructive")}>
                    {row.nbvPending ? "Pending" : money(row.actualNbv)}
                  </TableCell>
                </TableRow>
              ))}
              {!rows.length && (
                <TableRow>
                  <TableCell colSpan={4} className="py-8 text-center text-muted-foreground">No product sales for this selection.</TableCell>
                </TableRow>
              )}
            </TableBody>
            <tfoot>
              <TableRow className="bg-muted/40 font-semibold">
                <TableCell>{t("territory.row.total")}</TableCell>
                <TableCell />
                <TableCell className={cn("whitespace-nowrap text-right tabular-nums", total.amount < 0 && "text-destructive")}>{money(total.amount)}</TableCell>
                <TableCell className={cn("whitespace-nowrap text-right tabular-nums", total.nbv < 0 && "text-destructive")}>
                  {dealer.nbvPending ? "Pending" : money(total.nbv)}
                </TableCell>
              </TableRow>
            </tfoot>
          </Table>
        </div>
      </DialogContent>
    </Dialog>
  );
}
