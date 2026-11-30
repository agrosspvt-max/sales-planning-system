"use client";

import { Fragment, useId, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { DealerSalesBill } from "./dealer-sales-bills";
import { isExcludedSalesProduct } from "@/features/tally/sales-reporting-products";
import { BillLedgerEntries } from "@/features/tally/bill-ledger-entries";
import { dealerBillTotals } from "./dealer-bill-presentation";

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
  const reference = bill.number || bill.guid;
  return (
    <div className="space-y-4 p-4">
      <p className="font-medium">{bill.number || "Voucher without number"} · {date(bill.date)} · {bill.type}</p>
      {(bill.cancelled || bill.optional) && <p className="text-sm text-muted-foreground">This voucher is excluded from sales totals.</p>}
      <div className="overflow-x-auto rounded border">
        <table className="w-full text-sm" aria-label={`Products in bill ${reference}`}>
          <thead className="bg-muted/30 text-left"><tr>
            <th scope="col" className="p-3">Product</th>
            <th scope="col" className="p-3 text-right">Qty</th>
            <th scope="col" className="p-3">Unit</th>
            <th scope="col" className="p-3 text-right">Item amount</th>
          </tr></thead>
          <tbody>
            {bill.items.map(item => (
              <tr key={item.lineNo} className="border-t">
                <td className="p-3">
                  {item.productName}
                  {item.reviewNotice && <p role="status" className="mt-1 text-xs text-warning">{item.reviewNotice}</p>}
                  {unmatched(item) && <p className="text-xs text-muted-foreground">Product match pending</p>}
                </td>
                <td className={cn("p-3 text-right tabular-nums", item.quantity < 0 && "text-destructive")}>{qty.format(item.quantity)}</td>
                <td className="p-3">{item.unit || "—"}</td>
                <td className={cn("whitespace-nowrap p-3 text-right tabular-nums", item.amount < 0 && "text-destructive")}>{money(item.amount)}</td>
              </tr>
            ))}
            {!bill.items.length && <tr><td colSpan={4} className="p-3 text-muted-foreground">This voucher has no product lines.</td></tr>}
          </tbody>
        </table>
      </div>
      <dl className="ml-auto max-w-md space-y-2 rounded border p-3 text-sm" aria-label="Bill tax breakdown">
        <div className="flex justify-between gap-4"><dt>Amount W/O GST</dt><dd className={cn("whitespace-nowrap tabular-nums", negative(bill.amounts?.withoutGst) && "text-destructive")}>{money(bill.amounts?.withoutGst)}</dd></div>
        {bill.amounts?.taxes.map((tax, index) => <div key={index} className="flex justify-between gap-4"><dt>{tax.name}</dt><dd className={cn("whitespace-nowrap tabular-nums", negative(tax.amount) && "text-destructive")}>{money(tax.amount)}</dd></div>)}
        <div className="flex justify-between gap-4 border-t pt-2 font-semibold"><dt>Amount With GST</dt><dd className={cn("whitespace-nowrap tabular-nums", negative(bill.amounts?.withGst) && "text-destructive")}>{money(bill.amounts?.withGst)}</dd></div>
      </dl>
      <BillLedgerEntries entries={bill.ledgerEntries} billNumber={reference} />
    </div>
  );
}

function BillRow({ bill }: { bill: DealerSalesBill }) {
  const [expanded, setExpanded] = useState(false);
  const detailsId = useId();
  const reference = bill.number || "Voucher without number";
  const toggle = () => setExpanded(value => !value);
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
  const visible = bills.map(bill => ({
    ...bill,
    items: categoryFiltered ? bill.items.filter(item => item.productId && productIds.includes(item.productId)) : bill.items,
  })).filter(bill => !categoryFiltered || bill.items.length > 0)
    .sort((a, b) => b.date.localeCompare(a.date) || a.number.localeCompare(b.number) || a.id.localeCompare(b.id));
  if (!visible.length) return <p className="p-4 text-sm text-muted-foreground">No Tally bills for this selection. Product wise may include sales uploaded without bill details.</p>;
  const totals = dealerBillTotals(visible);
  return (
    <div>
      <div className="space-y-2 border-b p-4 text-xs text-muted-foreground">
        <p>{visible.length} vouchers · Newest date first. Click a bill to view details.</p>
        {visible.some(bill => bill.cancelled || bill.optional) && <p>Totals exclude cancelled and optional vouchers.</p>}
        {categoryFiltered && <p>Only products in the selected category are shown. Amount columns and ledger entries show the whole original bill.</p>}
        {visible.some(bill => bill.amounts?.withoutGst == null || bill.amounts?.withGst == null) && <p>— means the original bill amount was not recorded.</p>}
        {visible.some(bill => bill.items.some(unmatched)) && <p>Some original Tally products are awaiting a website product match; their bill lines are shown here.</p>}
      </div>
      <Table externalScroll stickyHeader className="min-w-[48rem] table-fixed" aria-label="Dealer bills">
        <colgroup><col className="w-[22%]" /><col className="w-[30%]" /><col className="w-[16%]" /><col className="w-[16%]" /><col className="w-[16%]" /></colgroup>
        <TableHeader><TableRow>
          <TableHead scope="col" className="pl-4">Date</TableHead>
          <TableHead scope="col">Type of Voucher (Ledger Name)</TableHead>
          <TableHead scope="col">Reference No.</TableHead>
          <TableHead scope="col" className="text-right">Amount W/O GST</TableHead>
          <TableHead scope="col" className="pr-6 text-right">Amount With GST</TableHead>
        </TableRow></TableHeader>
        <TableBody>{visible.map(bill => <BillRow key={bill.id} bill={bill} />)}</TableBody>
        <tfoot className="sticky bottom-0 z-20 bg-background">
          <TableRow className="border-t-2 bg-primary/10 font-bold hover:bg-primary/10">
            <TableCell colSpan={3} className="py-3 pl-4">Total</TableCell>
            <TableCell className={cn("whitespace-nowrap py-3 text-right tabular-nums", negative(totals.withoutGst) && "text-destructive")} aria-label="Total Amount W/O GST">{money(totals.withoutGst)}</TableCell>
            <TableCell className={cn("whitespace-nowrap py-3 pr-6 text-right tabular-nums", negative(totals.withGst) && "text-destructive")} aria-label="Total Amount With GST">{money(totals.withGst)}</TableCell>
          </TableRow>
        </tfoot>
      </Table>
    </div>
  );
}
