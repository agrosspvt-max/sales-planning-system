"use client";

import { Fragment, useState } from "react";
import { useViewState } from "@/features/navigation/history";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronRight } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { api } from "@/lib/api-client";
import { formatDMY } from "@/lib/date-format";
import { cn, formatSchemeCurrency } from "@/lib/utils";
import type { BillAdjustment, BillDealer, BillStatus, DealerBillHistory, UnlinkedAdjustment } from "./dealer-bills";

const STATUS = {
  unpaid: { label: "Unpaid", variant: "destructive" },
  partial: { label: "Partially paid", variant: "info" },
  settled: { label: "Settled", variant: "success" },
  review: { label: "Needs review", variant: "warning" },
} as const;
const money = (amount: string | null) => amount === null ? "—" : formatSchemeCurrency(amount);
const filterOptions = (rows: ({ id: string; name: string } | null)[]) =>
  [...new Map(rows.flatMap(row => row ? [[row.id, row] as const] : [])).values()]
    .sort((a, b) => a.name.localeCompare(b.name)).map(row => ({ value: row.id, label: row.name }));

function AdjustmentTable({ rows, showReason = false }: { rows: (BillAdjustment | UnlinkedAdjustment)[]; showReason?: boolean }) {
  return (
    <Table>
      <TableHeader><TableRow>
        <TableHead>Date</TableHead><TableHead>Voucher</TableHead><TableHead>Bill reference</TableHead>
        <TableHead className="text-right">Amount</TableHead>{showReason && <TableHead>Status</TableHead>}
      </TableRow></TableHeader>
      <TableBody>
        {rows.map(row => <TableRow key={row.id}>
          <TableCell className="whitespace-nowrap">{formatDMY(row.date)}</TableCell>
          <TableCell>{row.type}{row.voucherNumber ? ` · ${row.voucherNumber}` : ""}</TableCell>
          <TableCell>{row.reference ?? "—"}</TableCell>
          <TableCell className="text-right tabular-nums">{money(row.amount)}</TableCell>
          {showReason && <TableCell>{"reason" in row && <Badge variant="warning">{row.reason}</Badge>}</TableCell>}
        </TableRow>)}
      </TableBody>
    </Table>
  );
}

export function DealerBillsPage() {
  const [dealerId, setDealerId] = useViewState("dealer-bills-page.dealerId", "");
  const [search, setSearch] = useViewState("dealer-bills-page.search", "");
  const [stateId, setStateId] = useViewState("dealer-bills-page.stateId", "");
  const [officerId, setOfficerId] = useViewState("dealer-bills-page.officerId", "");
  const list = useQuery({
    queryKey: ["payment-bill-dealers"],
    queryFn: () => api.get<{ dealers: BillDealer[]; connected: boolean }>("/api/payment-bills"),
    staleTime: 60000,
  });
  const dealers = list.data?.dealers ?? [];
  const stateDealers = dealers.filter(dealer => !stateId || dealer.state?.id === stateId);
  const shown = stateDealers.filter(dealer => (!officerId || dealer.officer?.id === officerId) &&
    dealer.name.toLowerCase().includes(search.trim().toLowerCase()));
  const selected = shown.find(dealer => dealer.id === dealerId) ?? shown[0];
  const history = useQuery({
    queryKey: ["payment-bill-history", selected?.id],
    queryFn: () => api.get<DealerBillHistory>(`/api/payment-bills?dealerId=${encodeURIComponent(selected!.id)}`),
    enabled: !!selected,
    staleTime: 60000,
  });
  if (list.isLoading) return <Skeleton className="h-72 w-full" />;
  if (list.isError) return <p role="alert" className="text-sm">Unable to load dealers. <button className="text-primary underline" onClick={() => void list.refetch()}>Try again</button></p>;
  if (!list.data?.connected) return <p className="rounded-lg border p-5 text-sm">Connect Tally to view dealer bills.</p>;

  return (
    <div className="space-y-4">
      <div className="grid gap-3 rounded-lg border bg-muted/20 p-3 sm:grid-cols-3">
        <label className="block space-y-1.5 text-sm">
          <span>Dealer</span><Input placeholder="Search dealers…" value={search} onChange={event => setSearch(event.target.value)} />
        </label>
        <label className="block space-y-1.5 text-sm">
          <span>State</span><NativeSelect value={stateId} onChange={event => { setStateId(event.target.value); setOfficerId(""); }}
            options={[{ value: "", label: "All states" }, ...filterOptions(dealers.map(dealer => dealer.state))]} />
        </label>
        <label className="block space-y-1.5 text-sm">
          <span>Sales Officer</span><NativeSelect value={officerId} onChange={event => setOfficerId(event.target.value)}
            options={[{ value: "", label: "All Sales Officers" }, ...filterOptions(stateDealers.map(dealer => dealer.officer))]} />
        </label>
      </div>
      {!selected ? <p className="rounded-lg border p-5 text-sm">No dealers match these filters.</p> : (
        <div className="grid items-start gap-4 lg:grid-cols-[minmax(14rem,18rem)_minmax(0,1fr)]">
          <div className="overflow-hidden rounded-lg border bg-background">
            <div className="border-b bg-muted/30 px-3 py-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Dealers</div>
            <div className="max-h-[60vh] overflow-auto">
              {shown.map(dealer => (
                <button key={dealer.id} type="button" aria-pressed={selected.id === dealer.id}
                  className={cn("flex w-full flex-col gap-1 border-b p-3 text-left text-sm hover:bg-muted/40", selected.id === dealer.id && "bg-primary/10")}
                  onClick={() => setDealerId(dealer.id)}>
                  <span className="font-medium">{dealer.name}</span>
                  <span className="text-xs text-muted-foreground">
                    {dealer.openBills === null ? "Balance unavailable" : `${dealer.openBills} open · ${money(dealer.outstanding)}`}
                  </span>
                </button>
              ))}
            </div>
          </div>
          <div className="min-w-0">
            {history.isLoading ? <Skeleton className="h-72 w-full" /> : history.isError ?
              <p role="alert" className="text-sm">Unable to load bills. <button className="text-primary underline" onClick={() => void history.refetch()}>Try again</button></p>
              : history.data && <DealerBillDetails key={selected.id} dealer={selected} history={history.data} />}
          </div>
        </div>
      )}
    </div>
  );
}

function DealerBillDetails({ dealer, history }: { dealer: BillDealer; history: DealerBillHistory }) {
  const [status, setStatus] = useViewState<BillStatus | "all">("dealer-bills-page.status." + dealer.id, "all");
  const [reference, setReference] = useViewState("dealer-bills-page.reference." + dealer.id, "");
  const [opened, setOpened] = useState<string | null>(null);
  const rows = history.bills.filter(bill => (status === "all" || bill.status === status) &&
    (bill.number + " " + bill.adjustments.map(item => item.reference ?? "").join(" ")).toLowerCase().includes(reference.trim().toLowerCase()));

  return (
    <div className="space-y-4">
      <section className="space-y-3 rounded-lg border bg-background p-4" aria-label="Dealer bill summary">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold">{dealer.name}</h2>
            <p className="text-xs text-muted-foreground">
              {history.agingAsOf ? `Outstanding as of ${formatDMY(history.agingAsOf)}` : "Tally outstanding balance unavailable"}
              {history.daybookThrough && ` · Daybook through ${formatDMY(history.daybookThrough)}`}
            </p>
          </div>
          {history.agingAsOf === dealer.balanceAsOf && dealer.outstanding !== null && (
            <div className="text-right text-sm"><div className="text-xs text-muted-foreground">Outstanding</div><strong>{money(dealer.outstanding)}</strong></div>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          {(Object.keys(STATUS) as BillStatus[]).map(value => <Badge key={value} variant={STATUS[value].variant}>
            {STATUS[value].label} · {history.count[value]}
          </Badge>)}
        </div>
      </section>

      <div className="flex flex-wrap gap-2">
        <Input aria-label="Bill reference" placeholder="Search bill reference…" className="w-56" value={reference}
          onChange={event => setReference(event.target.value)} />
        <NativeSelect aria-label="Bill status" className="w-44" value={status}
          onChange={event => setStatus(event.target.value as BillStatus | "all")}
          options={[{ value: "all", label: "All bill statuses" },
            ...Object.entries(STATUS).map(([value, meta]) => ({ value, label: meta.label }))]} />
      </div>
      {rows.length ? (
        <div className="overflow-hidden rounded-lg border bg-background">
          <Table className="[&_td]:px-2 [&_th]:px-2">
            <TableHeader><TableRow>
              <TableHead>Bill</TableHead><TableHead>Bill date</TableHead><TableHead>Due date</TableHead>
              <TableHead className="text-right">Bill amount</TableHead><TableHead className="text-right">Receipts</TableHead>
              <TableHead className="text-right">Credit notes / returns</TableHead><TableHead className="text-right">Balance</TableHead><TableHead>Status</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {rows.map(bill => {
                const expanded = opened === bill.id;
                const meta = STATUS[bill.status];
                return <Fragment key={bill.id}>
                  <TableRow>
                    <TableCell>
                      <Button type="button" variant="ghost" aria-expanded={expanded} className="h-auto gap-1 px-1 py-1 text-primary"
                        onClick={() => setOpened(expanded ? null : bill.id)}>
                        {expanded ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                        {bill.number || "View bill"}
                      </Button>
                      {bill.type && <div className="text-xs text-muted-foreground">{bill.type}</div>}
                    </TableCell>
                    <TableCell className="whitespace-nowrap">{formatDMY(bill.date)}</TableCell>
                    <TableCell className="whitespace-nowrap">{formatDMY(bill.dueDate)}</TableCell>
                    <TableCell className="text-right tabular-nums">{money(bill.invoiceAmount)}</TableCell>
                    <TableCell className="text-right tabular-nums">{money(bill.receipts)}<div className="text-xs text-muted-foreground">{bill.receiptCount} receipt{bill.receiptCount === 1 ? "" : "s"}</div></TableCell>
                    <TableCell className="text-right tabular-nums">{money(bill.otherCredits)}</TableCell>
                    <TableCell className="text-right tabular-nums">{money(bill.balance)}</TableCell>
                    <TableCell className="whitespace-nowrap">
                      <Badge variant={meta.variant}>{meta.label}</Badge>
                      {bill.needsReview && bill.status !== "review" && <div className="mt-1 text-xs text-warning">History needs review</div>}
                    </TableCell>
                  </TableRow>
                  {expanded && <TableRow><TableCell colSpan={8} className="bg-muted/30">
                    <div className="space-y-2">
                      <p className="font-medium">Applied receipts and credit adjustments</p>
                      {bill.balanceAsOf && <p className="text-xs text-muted-foreground">Balance as of {formatDMY(bill.balanceAsOf)}</p>}
                      {bill.needsReview && <p className="text-xs text-muted-foreground">Needs review. The saved invoice, allocations and outstanding balance are incomplete or differ.</p>}
                      {bill.adjustments.length ? <AdjustmentTable rows={bill.adjustments} />
                        : <p className="text-xs text-muted-foreground">No linked receipts or credit adjustments in the saved Tally data.</p>}
                    </div>
                  </TableCell></TableRow>}
                </Fragment>;
              })}
            </TableBody>
          </Table>
        </div>
      ) : <p className="rounded-lg border p-4 text-sm">{history.bills.length ? "No bills match these filters." : "No bills are available for this dealer in the saved Tally data."}</p>}

      {history.unlinked.length > 0 && <details className="overflow-auto rounded-lg border bg-background">
        <summary className="cursor-pointer p-3 text-sm font-medium">Unallocated and unmatched adjustments ({history.unlinked.length})</summary>
        <AdjustmentTable rows={history.unlinked} showReason />
      </details>}
    </div>
  );
}
