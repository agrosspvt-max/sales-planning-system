"use client";

import { Fragment, useId, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { useLabelResolver } from "@/features/labels/label-ui";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { DealerSalesBill } from "./dealer-sales-bills";
import { isExcludedSalesProduct } from "@/features/tally/sales-reporting-products";
import { dealerBillTotals } from "./dealer-bill-presentation";
import { useBillProductHeading } from "./dealer-bill-product-heading";

const money = (amount: string | number | null | undefined) => {
  if (amount == null) return "—";
  if (typeof amount === "string" && /^-?\d+\.\d{2}$/.test(amount)) {
    const [whole, paise] = amount.replace(/^-/, "").split(".");
    return `${amount.startsWith("-") ? "-" : ""}₹${BigInt(whole).toLocaleString("en-IN")}.${paise}`;
  }
  return Number(amount).toLocaleString("en-IN", { style: "currency", currency: "INR", minimumFractionDigits: 2, maximumFractionDigits: 2 });
};
const qty = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 6 });
const date = (day: string) => /^\d{4}-\d{2}-\d{2}$/.test(day) ? day.split("-").reverse().join("/") : day || "—";
const negative = (amount: string | number | null | undefined) => amount != null && Number(amount) < 0;
const unmatched = (item: DealerSalesBill["items"][number]) =>
  !item.productId && !item.excludedFromTotals && !isExcludedSalesProduct(item.productName);

function BillDetails({ bill }: { bill: DealerSalesBill }) {
  const t = useLabelResolver();
  const reference = bill.number || bill.guid;
  return (
    <div className="space-y-4 px-4 py-4 sm:px-8">
      {(bill.cancelled || bill.optional) && <p className="text-sm text-muted-foreground">This voucher is excluded from sales totals.</p>}
      <div className="rounded border border-teal-200 bg-teal-50/60 dark:border-teal-900 dark:bg-teal-950/25">
        <table className="w-full table-fixed text-xs" aria-label={`Products in bill ${reference}`} data-bill-products={bill.id}>
          <colgroup><col /><col className="w-24" /><col className="w-24" /><col className="w-40" /></colgroup>
          <thead className="bg-teal-100 text-left text-teal-950 dark:bg-teal-950 dark:text-teal-100"><tr className="h-10">
            <th scope="col" className="p-3">{t("territory.drawer.product")}</th>
            <th scope="col" className="p-3 text-right">{t("territory.drawer.qty")}</th>
            <th scope="col" className="p-3">{t("territory.drawer.unit")}</th>
            <th scope="col" className="p-3 text-right">{t("territory.drawer.itemAmount")}</th>
          </tr></thead>
          <tbody>
            {bill.items.map(item => (
              <tr key={item.lineNo} className="border-t border-teal-200/70 dark:border-teal-900/70">
                <td className="px-3 py-2 [overflow-wrap:anywhere]">
                  {item.productName}
                  {item.reviewNotice && <p role="status" className="mt-1 text-xs text-warning">{item.reviewNotice}</p>}
                  {unmatched(item) && <p className="text-xs text-muted-foreground">Product match pending</p>}
                </td>
                <td className={cn("px-3 py-2 text-right tabular-nums", item.quantity < 0 && "text-destructive")}>{qty.format(item.quantity)}</td>
                <td className="px-3 py-2">{item.unit || "—"}</td>
                <td className={cn("whitespace-nowrap px-3 py-2 text-right tabular-nums", item.amount < 0 && "text-destructive")}>{money(item.amount)}</td>
              </tr>
            ))}
            {!bill.items.length && <tr><td colSpan={4} className="p-3 text-muted-foreground">No Products</td></tr>}
          </tbody>
          <tfoot aria-label="Bill tax breakdown" className="border-t-2 border-teal-300 bg-teal-100/60 text-sky-900 dark:border-teal-800 dark:bg-teal-950/60 dark:text-sky-100">
            <tr className="font-semibold">
              <th scope="row" colSpan={3} className="px-3 py-2 text-right">{t("territory.drawer.totalWithoutGst")}</th>
              <td className={cn("whitespace-nowrap px-3 py-2 text-right tabular-nums", negative(bill.amounts?.withoutGst) && "text-destructive")}>{money(bill.amounts?.withoutGst)}</td>
            </tr>
            {bill.amounts?.taxes.map((tax, index) => <tr key={index} className="text-sky-700 dark:text-sky-300">
              <th scope="row" colSpan={3} className="px-3 py-2 text-right font-medium">{tax.name}</th>
              <td className={cn("whitespace-nowrap px-3 py-2 text-right tabular-nums", negative(tax.amount) && "text-destructive")}>{money(tax.amount)}</td>
            </tr>)}
            <tr className="border-t border-teal-300 bg-teal-200/50 font-bold dark:border-teal-800 dark:bg-teal-900/40">
              <th scope="row" colSpan={3} className="px-3 py-3 text-right">{t("territory.drawer.totalWithGst")}</th>
              <td className={cn("whitespace-nowrap px-3 py-3 text-right tabular-nums", negative(bill.amounts?.withGst) && "text-destructive")}>{money(bill.amounts?.withGst)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
    </div>
  );
}

function BillRow({ bill, expanded, toggle }: { bill: DealerSalesBill; expanded: boolean; toggle: () => void }) {
  const detailsId = useId();
  const reference = bill.number || "Voucher without number";
  return (
    <Fragment>
      <TableRow onClick={toggle} className={cn("cursor-pointer focus-within:bg-muted/50", expanded && "bg-muted/30")} data-bill-id={bill.id}>
        <TableCell className="whitespace-nowrap py-4 pl-4 tabular-nums">
          <span className="inline-flex items-center gap-2">{expanded ? <ChevronDown className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /> : <ChevronRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />}{date(bill.date)}</span>
        </TableCell>
        <TableCell className="py-4 [overflow-wrap:anywhere]">
          <span className="block">{bill.type}</span>
          {!!bill.ledgerNames?.length && <span className="mt-1 block text-xs text-muted-foreground">({bill.ledgerNames.join(", ")})</span>}
          {bill.cancelled && <span className="ml-2 text-xs text-destructive">Cancelled</span>}
          {bill.optional && <span className="ml-2 text-xs text-muted-foreground">Optional</span>}
        </TableCell>
        <TableCell className="py-4">
          <button type="button" aria-expanded={expanded} aria-controls={detailsId} aria-label={`${expanded ? "Hide" : "Show"} details for bill ${reference}`}
            onClick={event => { event.stopPropagation(); toggle(); }}
            className="rounded-sm text-left font-medium text-primary [overflow-wrap:anywhere] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2">
            {reference}
          </button>
        </TableCell>
        <TableCell className={cn("whitespace-nowrap py-4 text-right tabular-nums", negative(bill.amounts?.withoutGst) && "text-destructive")}>{money(bill.amounts?.withoutGst)}</TableCell>
        <TableCell className={cn("whitespace-nowrap py-4 pr-6 text-right tabular-nums", negative(bill.amounts?.withGst) && "text-destructive")}>{money(bill.amounts?.withGst)}</TableCell>
      </TableRow>
      {expanded && <TableRow id={detailsId} className="bg-muted/10 hover:bg-muted/10"><TableCell colSpan={5} className="p-0"><BillDetails bill={bill} /></TableCell></TableRow>}
    </Fragment>
  );
}

export function DealerBillList({ bills, productIds, categoryFiltered }: {
  bills: DealerSalesBill[];
  productIds: string[];
  categoryFiltered: boolean;
}) {
  const { rootRef, activeId } = useBillProductHeading();
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const t = useLabelResolver();
  const visible = bills.map(bill => ({
    ...bill,
    items: categoryFiltered ? bill.items.filter(item => item.productId && productIds.includes(item.productId)) : bill.items,
  })).filter(bill => !categoryFiltered || bill.items.length > 0)
    .sort((a, b) => b.date.localeCompare(a.date) || a.number.localeCompare(b.number) || a.id.localeCompare(b.id));
  if (!visible.length) return <div ref={rootRef}><p className="p-4 text-sm text-muted-foreground">No Tally bills for this selection. Product wise may include sales uploaded without bill details.</p></div>;
  const totals = dealerBillTotals(visible);
  return (
    <div ref={rootRef}>
      <div className="space-y-2 border-b p-4 text-xs text-muted-foreground">
        <p>{visible.length} vouchers · Newest date first. Click a bill to view details.</p>
        {visible.some(bill => bill.cancelled || bill.optional) && <p>Totals exclude cancelled and optional vouchers.</p>}
        {categoryFiltered && <p>Only products in the selected category are shown. Amount columns show the whole original bill.</p>}
        {visible.some(bill => bill.amounts?.withoutGst == null || bill.amounts?.withGst == null) && <p>— means the original bill amount was not recorded.</p>}
        {visible.some(bill => bill.items.some(unmatched)) && <p>Some original Tally products are awaiting a website product match; their bill lines are shown here.</p>}
      </div>
      <Table externalScroll className="min-w-[48rem] table-fixed" aria-label="Dealer bills">
        <colgroup><col className="w-[22%]" /><col className="w-[30%]" /><col className="w-[16%]" /><col className="w-[16%]" /><col className="w-[16%]" /></colgroup>
        <TableHeader data-bill-list-heading className="sticky top-0 z-10 bg-background"><TableRow className={activeId ? "sr-only" : "bg-muted/40"}>
          <TableHead scope="col" className="pl-4">{t("territory.drawer.date")}</TableHead>
          <TableHead scope="col">{t("territory.drawer.voucherLedger")}</TableHead>
          <TableHead scope="col">{t("territory.drawer.referenceNo")}</TableHead>
          <TableHead scope="col" className="text-right">{t("territory.drawer.amountWithoutGst")}</TableHead>
          <TableHead scope="col" className="pr-6 text-right">{t("territory.drawer.amountWithGst")}</TableHead>
        </TableRow>
          {activeId && <TableRow aria-hidden="true" className="hover:bg-background">
            <TableHead colSpan={5} className="p-0 normal-case tracking-normal">
              <div className="mx-4 grid h-10 grid-cols-[minmax(0,1fr)_6rem_6rem_10rem] items-center border-x border-teal-200 bg-teal-100 text-xs font-semibold text-teal-950 sm:mx-8 dark:border-teal-900 dark:bg-teal-950 dark:text-teal-100" data-pinned-product-heading>
                <span className="px-3 text-left">{t("territory.drawer.product")}</span><span className="px-3 text-right">{t("territory.drawer.qty")}</span><span className="px-3 text-left">{t("territory.drawer.unit")}</span><span className="px-3 text-right">{t("territory.drawer.itemAmount")}</span>
              </div>
            </TableHead>
          </TableRow>}
        </TableHeader>
        <TableBody>{visible.map(bill => <BillRow key={bill.id} bill={bill} expanded={expandedId === bill.id} toggle={() => setExpandedId(current => current === bill.id ? null : bill.id)} />)}</TableBody>
        <tfoot aria-label="All bills total" className="sticky bottom-0 z-20 bg-background">
          <TableRow className="border-t-2 bg-primary/10 font-bold hover:bg-primary/10">
            <TableCell colSpan={3} className="py-3 pl-4">{t("territory.row.total")}</TableCell>
            <TableCell className={cn("whitespace-nowrap py-3 text-right tabular-nums", negative(totals.withoutGst) && "text-destructive")} aria-label="Total Amount W/O GST">{money(totals.withoutGst)}</TableCell>
            <TableCell className={cn("whitespace-nowrap py-3 pr-6 text-right tabular-nums", negative(totals.withGst) && "text-destructive")} aria-label="Total Amount With GST">{money(totals.withGst)}</TableCell>
          </TableRow>
        </tfoot>
      </Table>
    </div>
  );
}
