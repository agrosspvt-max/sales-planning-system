"use client";

import * as React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, RefreshCw, Share2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { DateInputDMY } from "@/components/ui/date-input-dmy";
import { PageHeader } from "@/components/layout/page-header";
import { TableSkeleton } from "@/components/layout/page-skeletons";
import { useLabel } from "@/features/labels/label-ui";
import { useViewState } from "@/features/navigation/history";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { SearchableDropdown } from "@/components/ui/searchable-dropdown";
import { DealerPicker, dealerListQuery } from "./dealer-picker";
import { inFilter, officerOptions, stateOptions, validFilter, withOfficer, withState, type DealerFilter } from "./dealer-filter";
import { ShareDialog, type PdfRequest } from "./share-dialog";
import { balance, describeVoucher, dmy, dmyTime, money } from "./format";
import { financialYear, yearStart } from "./statement";
import type { LedgerDealerOption, LedgerResponse, LedgerRow, VoucherDetail } from "./types";

interface View extends DealerFilter {
  dealerId: string;
  dealerName: string;
  /** "" means the default: the current financial year up to today. */
  from: string;
  to: string;
  page: number;
  expanded: string[];
}
const EMPTY: View = { stateId: "", officerId: "", dealerId: "", dealerName: "", from: "", to: "", page: 1, expanded: [] };

const indiaToday = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());

/** Back/Forward restores the visit; this also restores the last view when the page is opened again from the menu. */
function useRememberedView(userId: string) {
  const storageKey = `dealer-ledger:${userId}`;
  const [remembered, setRemembered] = React.useState<View | undefined>(undefined);
  React.useEffect(() => {
    let saved = EMPTY;
    try { saved = { ...EMPTY, ...JSON.parse(sessionStorage.getItem(storageKey) ?? "{}") }; } catch { /* a damaged value is ignored */ }
    setRemembered(saved);
  }, [storageKey]);
  const [visit, setVisit] = useViewState<View | null>("dealer-ledger.view", null);
  const view = visit ?? remembered;
  const update = React.useCallback((change: Partial<View>) => {
    setVisit((current) => {
      const next = { ...(current ?? remembered ?? EMPTY), ...change };
      try { sessionStorage.setItem(storageKey, JSON.stringify(next)); } catch { /* storage may be blocked */ }
      return next;
    });
  }, [setVisit, remembered, storageKey]);
  return [view, update] as const;
}

export function DealerLedger({ userId }: { userId: string }) {
  const title = useLabel("dealer_ledger.title");
  const L = {
    state: useLabel("dealer_ledger.state"), allStates: useLabel("dealer_ledger.all_states"), officer: useLabel("dealer_ledger.officer"), allOfficers: useLabel("dealer_ledger.all_officers"),
    dealer: useLabel("dealer_ledger.dealer"), choose: useLabel("dealer_ledger.choose"), search: useLabel("dealer_ledger.search"),
    from: useLabel("dealer_ledger.from"), to: useLabel("dealer_ledger.to"), share: useLabel("dealer_ledger.share"), sync: useLabel("dealer_ledger.sync"), syncAll: useLabel("dealer_ledger.sync_all"),
  };
  const [view, update] = useRememberedView(userId);
  const [sharing, setSharing] = React.useState<PdfRequest | null>(null);
  const [askAll, setAskAll] = React.useState(false);
  const queryClient = useQueryClient();

  const today = indiaToday();
  const to = view?.to || today;
  const from = view?.from || yearStart(financialYear(to));
  const dealerId = view?.dealerId ?? "";

  // With one permitted dealer there is nothing to choose.
  const list = useQuery(dealerListQuery);
  const dealers = list.data?.dealers;
  React.useEffect(() => {
    if (view && !view.dealerId && dealers?.length === 1) update({ dealerId: dealers[0].id, dealerName: dealers[0].name });
  }, [view, dealers, update]);

  // State, officer and dealer narrow each other. A filter is offered only when there is more than one value to choose from.
  const filter = React.useMemo(
    () => validFilter(dealers ?? [], { stateId: view?.stateId ?? "", officerId: view?.officerId ?? "" }),
    [dealers, view?.stateId, view?.officerId],
  );
  const states = React.useMemo(() => stateOptions(dealers ?? []), [dealers]);
  const officers = React.useMemo(() => officerOptions(dealers ?? [], filter.stateId), [dealers, filter.stateId]);
  const manyOfficers = React.useMemo(() => officerOptions(dealers ?? [], "").length > 1, [dealers]);
  const shown = React.useMemo(() => dealers?.filter((d) => inFilter(d, filter)), [dealers, filter]);
  const applyFilter = (next: DealerFilter) => {
    const chosen = dealers?.find((d) => d.id === dealerId);
    // A statement never stays open under filters its dealer does not match.
    const close = !!dealerId && (!chosen || !inFilter(chosen, next));
    update({ ...next, ...(close && { dealerId: "", dealerName: "", page: 1, expanded: [] }) });
  };

  const ledgerKey = ["dealer-ledger", dealerId, from, to, view?.page ?? 1] as const;
  const ledger = useQuery({
    queryKey: ledgerKey,
    queryFn: ({ signal }) =>
      api.get<LedgerResponse>(`/api/dealer-ledger/dealers/${encodeURIComponent(dealerId)}?from=${from}&to=${to}&page=${view?.page ?? 1}`, { signal }),
    enabled: !!dealerId,
    // An open statement picks up each new Tally read by itself.
    refetchInterval: (query) => (query.state.data?.syncPending ? 10_000 : query.state.data?.syncEnabled ? 60_000 : false),
  });
  const data = ledger.data;
  const sync = useMutation({
    mutationFn: async (all: boolean) => {
      const asked = data?.canSync ? await api.post<{ queued: number; waiting: number }>("/api/dealer-ledger/sync", { dealerId, all }) : null;
      await queryClient.invalidateQueries({ queryKey: ["dealer-ledger", dealerId] });
      return asked;
    },
  });
  // The last answer belongs to the statement it was asked for.
  const resetSync = sync.reset;
  React.useEffect(() => resetSync(), [resetSync, dealerId, from, to]);

  // Each date keeps the other in the same financial year, so past years can be opened in one step.
  const setFrom = (value: string) => {
    const change: Partial<View> = { from: value, page: 1, expanded: [] };
    if (value && financialYear(value) !== financialYear(to)) {
      const end = `${financialYear(value) + 1}-03-31`;
      change.to = end < today ? end : today;
    } else if (value) change.to = to;
    update(change);
  };
  const setTo = (value: string) => {
    const change: Partial<View> = { to: value, page: 1, expanded: [] };
    if (value && financialYear(value) !== financialYear(from)) change.from = yearStart(financialYear(value));
    else if (value) change.from = from;
    update(change);
  };
  const choose = (dealer: LedgerDealerOption) => {
    if (dealer.id !== dealerId) update({ dealerId: dealer.id, dealerName: dealer.name, page: 1, expanded: [] });
  };

  return (
    <div className="space-y-4">
      <PageHeader title={title} pinned="desktop" />
      <div className="flex flex-wrap items-end gap-3">
        {view && states.length > 1 && (
          <div className="w-[calc(50%-0.375rem)] sm:w-44">
            <div className="mb-1 text-xs font-medium text-muted-foreground">{L.state}</div>
            <SearchableDropdown
              options={[{ value: "", label: L.allStates }, ...states]} value={filter.stateId} onChange={(id) => applyFilter(withState(dealers!, filter, id))}
              placeholder={L.allStates} searchPlaceholder="Search…" emptyText="No states" noMatchText="No match" ariaLabel={L.state} searchLabel={`Search ${L.state}`} className="h-9"
            />
          </div>
        )}
        {view && manyOfficers && (
          <div className="w-[calc(50%-0.375rem)] sm:w-52">
            <div className="mb-1 text-xs font-medium text-muted-foreground">{L.officer}</div>
            <SearchableDropdown
              options={[{ value: "", label: L.allOfficers }, ...officers]} value={filter.officerId} onChange={(id) => applyFilter(withOfficer(dealers!, filter, id))}
              placeholder={L.allOfficers} searchPlaceholder="Search…" emptyText="No officers" noMatchText="No match" ariaLabel={L.officer} searchLabel={`Search ${L.officer}`} className="h-9"
            />
          </div>
        )}
        <div className="w-full sm:w-80">
          <div className="mb-1 text-xs font-medium text-muted-foreground">{L.dealer}</div>
          {view
            ? <DealerPicker dealers={shown} error={list.error ? (list.error as Error).message : null} onRetry={() => list.refetch()} value={dealerId} label={data?.dealer.name ?? view.dealerName} placeholder={L.choose} searchPlaceholder={L.search} onChange={choose} />
            : <div className="h-9 rounded-md border bg-muted/40" />}
        </div>
        <label className="w-[calc(50%-0.375rem)] text-xs font-medium text-muted-foreground sm:w-40">
          <span className="mb-1 block">{L.from}</span>
          <DateInputDMY value={from} max={today} onChange={setFrom} aria-label={L.from} className="text-foreground" />
        </label>
        <label className="w-[calc(50%-0.375rem)] text-xs font-medium text-muted-foreground sm:w-40">
          <span className="mb-1 block">{L.to}</span>
          <DateInputDMY value={to} onChange={setTo} aria-label={L.to} className="text-foreground" />
        </label>
        {data?.canShare !== false && <Button
          disabled={!data}
          onClick={() => data && setSharing({ dealerId, dealerName: data.dealer.name, from: data.from, to: data.to, expanded: view?.expanded ?? [] })}
        >
          <Share2 className="mr-2 h-4 w-4" />{L.share}
        </Button>}
        {dealerId && (
          <Button variant="outline" disabled={!data || sync.isPending || data.syncPending} onClick={() => sync.mutate(false)}>
            <RefreshCw className={cn("mr-2 h-4 w-4", (sync.isPending || data?.syncPending) && "animate-spin")} />{L.sync}
          </Button>
        )}
        {dealerId && data?.canSyncAll && (
          <Button variant="outline" disabled={sync.isPending || data.syncPending} onClick={() => setAskAll(true)}>{L.syncAll}</Button>
        )}
      </div>
      {sync.isError && <p role="alert" className="text-sm text-destructive">{(sync.error as Error).message}</p>}
      {sync.data && !sync.data.queued && !sync.data.waiting && !data?.syncPending && (
        <p role="status" className="text-sm text-muted-foreground">Already up to date: this was read from Tally within the last 5 minutes.</p>
      )}

      {!dealerId ? (
        <p className="rounded-md border border-dashed p-6 text-center text-sm text-muted-foreground">
          {dealers?.length === 0 ? "No dealers are assigned to you." : "Choose a dealer to see the account statement."}
        </p>
      ) : ledger.isError ? (
        <div role="alert" className="space-y-2 rounded-md border border-destructive/40 p-4 text-sm">
          <p className="text-destructive">{(ledger.error as Error).message}</p>
          <div className="flex gap-2">
            <Button size="sm" variant="outline" onClick={() => ledger.refetch()}>Retry</Button>
            <Button size="sm" variant="outline" onClick={() => update(EMPTY)}>Start again</Button>
          </div>
        </div>
      ) : !data ? (
        <div role="status" aria-label="Loading statement">
          <TableSkeleton columns={[{ label: "Date", width: "w-16" }, { label: "Particulars", width: "w-40" }, { label: "Voucher Type", width: "w-24" }, { label: "Voucher No.", width: "w-24" }, { label: "Debit", width: "w-16", numeric: true }, { label: "Credit", width: "w-16", numeric: true }, { label: "Balance", width: "w-20", numeric: true }]} />
        </div>
      ) : (
        <>
          <Profile data={data} />
          <Statement
            data={data}
            expanded={view!.expanded}
            onToggle={(key) => update({ expanded: view!.expanded.includes(key) ? view!.expanded.filter((k) => k !== key) : [...view!.expanded, key] })}
            onPage={(page) => update({ page })}
          />
        </>
      )}
      <ConfirmDialog
        open={askAll} onOpenChange={setAskAll} title={L.syncAll} confirmLabel={L.syncAll}
        description="Reads every month since April and every dealer's balance from Tally again. Needed only after vouchers of an earlier month were changed. It can take an hour and slows Tally on the office computer, so it is best done after office hours."
        onConfirm={() => sync.mutate(true)}
      />
      <ShareDialog request={sharing} onClose={() => setSharing(null)} />
    </div>
  );
}

const readFailure = (code: string) =>
  /^TALLY_(CONNECT|EMPTY|UNAVAILABLE|REQUEST_TIMEOUT)|^CURL_PROCESS_TIMEOUT/.test(code)
    ? `Tally closed or did not answer during the last read, so the figures saved before it are shown. (${code})`
    : `The last Tally read failed (${code}).`;

function Profile({ data }: { data: LedgerResponse }) {
  const d = data.dealer;
  const [more, setMore] = React.useState(false);
  const incomplete = useLabel("dealer_ledger.incomplete");
  const reconciled = useLabel("dealer_ledger.reconciled");
  const facts: [string, string][] = [
    ["Address", d.address || "Not recorded"],
    ["Contact", d.mobile || "Not recorded"],
    ["Sales Officer", d.officer],
    ["RM / Team", [d.manager, d.team].filter(Boolean).join(" · ") || "Not recorded"],
    [d.combined ? "Tally ledgers (combined)" : "Tally ledger", d.ledgerNames.join("; ") || "Not linked"],
    ["Statement period", `${dmy(data.from)} to ${dmy(data.to)}`],
    ["Last synced", data.syncedAt ? dmyTime(data.syncedAt) : "Never"],
    ["Data covers up to", data.through ? dmy(data.through) : "Not available"],
    ["Balance checked with Tally", data.checkedThrough ? `Up to ${dmy(data.checkedThrough)}` : "Not yet"],
  ];
  return (
    <>
      <Card>
        <CardContent className="p-3 sm:p-4">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-semibold">{d.name}</h2>
            {d.status === "INACTIVE" && <span className="rounded bg-muted px-2 py-0.5 text-xs">Inactive</span>}
            <span className={cn("rounded px-2 py-0.5 text-xs font-medium", data.reconciled ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-900")}>
              {data.reconciled ? reconciled : incomplete}
            </span>
          </div>
          {/* Phones show one line, so the ledger starts on the first screen. */}
          <div className="mt-1 flex flex-wrap items-center justify-between gap-x-3 text-sm sm:hidden">
            <span className="min-w-0 break-words text-muted-foreground">
              {[d.officer, d.mobile, data.through ? `Data to ${dmy(data.through)}` : ""].filter(Boolean).join(" · ")}
            </span>
            <button type="button" aria-expanded={more} onClick={() => setMore(!more)} className="py-1 text-primary underline">
              {more ? "Hide details" : "Dealer details"}
            </button>
          </div>
          <dl className={cn("mt-2 grid-cols-2 gap-x-4 gap-y-1.5 text-sm sm:grid lg:grid-cols-4", more ? "grid" : "hidden")}>
            {facts.map(([name, value]) => (
              <div key={name} className="min-w-0">
                <dt className="text-xs text-muted-foreground">{name}</dt>
                <dd className="break-words">{value}</dd>
              </div>
            ))}
          </dl>
        </CardContent>
      </Card>
      {(data.issues.length > 0 || data.syncPending || data.syncError || !data.syncEnabled) && (
        <div role="status" className="space-y-1 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          {!data.syncEnabled && <p className="font-medium">The Tally Daybook sync is switched off on this website, so statements are not being updated.</p>}
          {data.issues.map((issue) => <p key={issue}>{issue}</p>)}
          {data.syncPending && <p>A Tally read is waiting or running on the office computer. This page updates when it finishes.</p>}
          {data.syncError && !data.syncPending && <p>{readFailure(data.syncError)}</p>}
        </div>
      )}
    </>
  );
}

const numeric = "px-0.5 py-2 text-right align-top tabular-nums sm:whitespace-nowrap sm:px-2";
const cell = "px-0.5 py-2 align-top first:pl-1.5 sm:px-2 sm:first:pl-2";
/** Phones have no room for every column: date, voucher type and number move into the Particulars cell so all amounts stay on screen. */
const wide = "hidden sm:table-cell";
const first = "pl-1.5 sm:pl-2";

function Statement({ data, expanded, onToggle, onPage }: {
  data: LedgerResponse;
  expanded: string[];
  onToggle: (key: string) => void;
  onPage: (page: number) => void;
}) {
  const L = {
    date: useLabel("dealer_ledger.col.date"), particulars: useLabel("dealer_ledger.col.particulars"), type: useLabel("dealer_ledger.col.voucher_type"),
    number: useLabel("dealer_ledger.col.voucher_no"), debit: useLabel("dealer_ledger.col.debit"), credit: useLabel("dealer_ledger.col.credit"),
    balance: useLabel("dealer_ledger.col.balance"), opening: useLabel("dealer_ledger.opening"), forward: useLabel("dealer_ledger.brought_forward"),
    totals: useLabel("dealer_ledger.totals"), closing: useLabel("dealer_ledger.closing"),
  };
  const open = new Set(expanded);
  const summary = (label: string, debit: string, credit: string, running: string, strong = true) => (
    <tr className={cn("border-b bg-muted/40", strong && "font-semibold")}>
      <td className={cn(cell, wide)} />
      <td className={cn(cell, first)}>{label}</td>
      <td className={wide} />
      <td className={wide} />
      <td className={numeric}>{debit}</td>
      <td className={numeric}>{credit}</td>
      <td className={numeric}>{running}</td>
    </tr>
  );
  return (
    <div className="space-y-2">
      <div className="overflow-x-auto rounded-md border">
        <table className="w-full border-collapse text-[11px] sm:min-w-[46rem] sm:text-sm">
          <thead className="bg-muted/60 text-left text-[0.65rem] uppercase text-muted-foreground sm:text-xs">
            <tr className="border-b">
              <th scope="col" className={cn(cell, wide, "sm:w-28")}>{L.date}</th>
              <th scope="col" className={cn(cell, first)}><span className="sm:hidden">{L.date} / </span>{L.particulars}</th>
              <th scope="col" className={cn(cell, wide)}>{L.type}</th>
              <th scope="col" className={cn(cell, wide)}>{L.number}</th>
              <th scope="col" className={cn(cell, "text-right")}>{L.debit}</th>
              <th scope="col" className={cn(cell, "text-right")}>{L.credit}</th>
              <th scope="col" className={cn(cell, "text-right")}>{L.balance}</th>
            </tr>
          </thead>
          <tbody>
            {summary(L.opening, "", "", balance(data.opening))}
            {data.page > 1 && summary(L.forward, "", "", balance(data.broughtForward), false)}
            {data.rows.map((row) => (
              <Row key={row.key} row={row} open={open.has(row.key)} onToggle={() => onToggle(row.key)} data={data} />
            ))}
            {!data.rowCount && (
              <tr className="border-b"><td colSpan={7} className="p-4 text-center text-muted-foreground">
                {data.reconciled ? "No transactions in this period." : "No synced transactions to show for this period."}
              </td></tr>
            )}
            {summary(L.totals, money(data.totalDebit), money(data.totalCredit), "")}
            {summary(L.closing, "", "", balance(data.closing))}
          </tbody>
        </table>
      </div>
      {data.pageCount > 1 && (
        <div className="flex items-center justify-between gap-2 text-sm">
          <span>Page {data.page} of {data.pageCount} · {data.rowCount} transactions</span>
          <div className="flex gap-2">
            <Button size="sm" variant="outline" disabled={data.page <= 1} onClick={() => onPage(data.page - 1)}>Previous</Button>
            <Button size="sm" variant="outline" disabled={data.page >= data.pageCount} onClick={() => onPage(data.page + 1)}>Next</Button>
          </div>
        </div>
      )}
    </div>
  );
}

function Row({ row, open, onToggle, data }: { row: LedgerRow; open: boolean; onToggle: () => void; data: LedgerResponse }) {
  const id = React.useId();
  // Rendered in the Date cell on wide screens and in the Particulars cell on phones; only one of the two is ever displayed.
  const toggle = (
    <button
      type="button" aria-expanded={open} aria-controls={open ? id : undefined}
      aria-label={`${open ? "Hide" : "Show"} details of ${row.voucherType} ${row.voucherNumber} dated ${dmy(row.date)}`}
      onClick={(e) => { e.stopPropagation(); onToggle(); }}
      className="-m-1 flex items-center gap-0.5 whitespace-nowrap rounded p-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:gap-1"
    >
      {open ? <ChevronDown className="h-3 w-3 shrink-0 sm:h-4 sm:w-4" aria-hidden /> : <ChevronRight className="h-3 w-3 shrink-0 sm:h-4 sm:w-4" aria-hidden />}
      {dmy(row.date)}
    </button>
  );
  return (
    <>
      <tr className={cn("cursor-pointer border-b hover:bg-muted/30", open && "bg-muted/20")} onClick={() => { if (!window.getSelection()?.toString()) onToggle(); }}>
        <td className={cn(cell, wide)}>{toggle}</td>
        <td className={cn(cell, first, "[overflow-wrap:anywhere] sm:min-w-40 sm:[overflow-wrap:normal]")}>
          <div className="sm:hidden">{toggle}</div>
          {row.particulars}
          <div className="text-[0.65rem] text-muted-foreground [overflow-wrap:anywhere] sm:hidden">{[row.voucherType, row.voucherNumber].filter(Boolean).join(" ")}</div>
          {data.dealer.combined && <div className="text-xs text-muted-foreground">{row.ledgerName}</div>}
        </td>
        <td className={cn(cell, wide)}>{row.voucherType}</td>
        <td className={cn(cell, wide, "break-all")}>{row.voucherNumber}</td>
        <td className={numeric}>{money(row.debit)}</td>
        <td className={numeric}>{money(row.credit)}</td>
        <td className={numeric}>{balance(row.balance)}</td>
      </tr>
      {open && (
        <tr className="border-b bg-muted/10">
          <td colSpan={7} className="p-0" id={id}>
            <div className="p-3 [overflow-wrap:anywhere] md:pl-28">
              <Details dealerId={data.dealer.id} from={data.from} to={data.to} rowKey={row.key} version={data.syncedAt} />
            </div>
          </td>
        </tr>
      )}
    </>
  );
}

function Details({ dealerId, from, to, rowKey, version }: { dealerId: string; from: string; to: string; rowKey: string; version: string | null }) {
  const query = useQuery({
    queryKey: ["ledger-voucher", dealerId, from, to, rowKey, version],
    queryFn: ({ signal }) =>
      api.get<VoucherDetail>(`/api/dealer-ledger/dealers/${encodeURIComponent(dealerId)}/vouchers?from=${from}&to=${to}&row=${encodeURIComponent(rowKey)}`, { signal }),
    staleTime: 5 * 60_000,
  });
  if (query.isPending) return <p role="status" className="animate-pulse text-sm text-muted-foreground">Loading details…</p>;
  if (query.isError)
    return (
      <p role="alert" className="text-sm text-destructive">
        {(query.error as Error).message}{" "}
        <button type="button" className="underline" onClick={() => query.refetch()}>Retry</button>
      </p>
    );
  const d = describeVoucher(query.data);
  const heading = "mb-1 text-xs font-semibold uppercase text-muted-foreground";
  return (
    <div className="space-y-3 text-sm">
      {d.items.length > 0 && (
        <div>
          <div className={heading}>Products</div>
          <ul className="max-w-2xl divide-y">
            {d.items.map((item, i) => (
              <li key={i} className="flex justify-between gap-3 py-1">
                <div className="min-w-0">
                  <div className="font-medium">{item.name}</div>
                  <div className="text-xs text-muted-foreground">
                    {[item.quantity && `Qty ${item.quantity}`, item.actualQuantity && `Actual ${item.actualQuantity}`, item.rate && `Rate ${item.rate}`, item.discount && `Discount ${item.discount}%`].filter(Boolean).join(" · ") || "Quantity and rate not recorded"}
                  </div>
                </div>
                <div className="shrink-0 tabular-nums">{item.amount || "Not recorded"}</div>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div>
        <div className={heading}>Accounting entries</div>
        {d.accounts.length ? (
          <ul className="max-w-2xl">
            {d.accounts.map((a, i) => (
              <li key={i} className="flex justify-between gap-3 py-0.5">
                <span className="min-w-0 break-words">{a.ledger}</span>
                <span className="shrink-0 tabular-nums">{a.amount}</span>
              </li>
            ))}
          </ul>
        ) : <p className="text-muted-foreground">Not recorded.</p>}
      </div>
      {d.bank.length > 0 && <div><div className={heading}>Payment particulars</div>{d.bank.map((b, i) => <p key={i}>{b}</p>)}</div>}
      {d.bills.length > 0 && <div><div className={heading}>Bill references</div>{d.bills.map((b, i) => <p key={i}>{b}</p>)}</div>}
      <div><div className={heading}>Narration</div><p className={cn("whitespace-pre-wrap", !d.narration && "text-muted-foreground")}>{d.narration || "Not recorded."}</p></div>
      {d.partial && <p className="text-amber-800">{d.partial}</p>}
      {!query.data.statementReconciled && <p className="text-amber-800">This statement is incomplete, so its balances are not reconciled with Tally.</p>}
      <p className="break-all text-xs text-muted-foreground">{d.trace}</p>
    </div>
  );
}
