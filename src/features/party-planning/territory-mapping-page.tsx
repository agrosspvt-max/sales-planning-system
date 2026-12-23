"use client";

import { useViewState } from "@/features/navigation/history";

import { useEffect, useRef, useState } from "react";
import { formatDMY, formatDateTimeDMY } from "@/lib/date-format";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Role } from "@prisma/client";
import { Check, Plus, Upload, X } from "lucide-react";
import { api } from "@/lib/api-client";
import { isAdministrativeRole } from "@/features/accounts/permissions";
import { POTENTIALS, serialNumber, validateMarketRequest, type ImportPlanRow, type ImportSummary, type Potential } from "@/lib/territory-mapping";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { NativeSelect } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { PageHeader } from "@/components/layout/page-header";
import { TabHelp } from "@/components/layout/tab-help";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useLabel } from "@/features/labels/label-ui";
import { UnderlineTabs } from "@/components/ui/underline-tabs";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { ColumnFilterHeader } from "@/components/ui/column-filter-header";
import { fill, fillNodes, useLabels } from "./party-labels";
import { RequesterCell, requesterFilterOptions } from "./requester-display";
import { StatusRequestCell, StatusRequestsTab } from "./dealer-status-requests";
import { RetailerMappingTab, RetailerRequestsTab } from "./retailer-mapping";
import { useAdminPermission } from "@/features/accounts/permission-ui";
import type { DealerStatusReason } from "@/lib/dealer-status-request";
import { AutoLinkDistricts } from "./district-auto-link";

/* ------------------------------------------- DTOs (mirror territory.server.ts) ------------------------------------------- */

interface MarketDto { id: string; name: string; potential: Potential | null; source: string }
interface DealerRow {
  dealerId: string; partyName: string; status: string; marketId: string | null; marketName: string | null; marketEdited: boolean; potential: Potential | null;
  district: string | null; districtId: string | null; stateId: string | null; stateName: string | null; districtReview: "LEGACY" | "WRONG_STATE" | null;
  pendingStatusRequest?: { id: string; reason: DealerStatusReason } | null;
}
interface FilterOptions { officers: { id: string; name: string; groupId: string | null }[]; states: { id: string; name: string }[] }
interface DistrictOption { id: string; name: string }
interface DealerPage { items: DealerRow[]; total: number; page: number; pageSize: number; totalPages: number; mapped: number; unmapped: number }
interface MarketRequest {
  id: string; marketName: string; potential: Potential; numberOfParties: number; status: "PENDING_RM" | "PENDING_ADMIN" | "APPROVED" | "REJECTED";
  requesterName: string; requesterTerritory: string | null; createdAt: string; rmDecidedByName: string | null; rmDecidedAt: string | null; adminDecidedByName: string | null; adminDecidedAt: string | null;
  rejectionStage: string | null; rejectionReason: string | null;
  districtId: string | null; districtName: string | null; // null on requests made before District was captured (shown as "—")
}
interface RequestFilterChoice { id: string; name: string }
interface RequesterChoice { id: string; name: string; territory: string | null }
interface MarketRequestList {
  items: MarketRequest[]; states: RequestFilterChoice[]; districts: RequestFilterChoice[]; requesters: RequesterChoice[]; markets?: RequestFilterChoice[];
  applied: { stateId: string; districtIds: string[]; requesterIds: string[]; marketKeys?: string[] };
}
interface ImportPreview { sheetNames: string[]; sheet: string | null; needsSheet: boolean; error: string | null; plan: ImportPlanRow[]; summary: ImportSummary | null }
interface ImportResult { applied: number; noChange: number; skippedUnmatched: number; skippedAmbiguous: number; rejectedInvalid: number; duplicates: number; marketsCreated: number; skippedUnknownDistrict: number }

const REQUEST_VARIANT: Record<MarketRequest["status"], "secondary" | "success" | "destructive"> = { PENDING_RM: "secondary", PENDING_ADMIN: "secondary", APPROVED: "success", REJECTED: "destructive" };
const dateText = (iso: string | null) => (iso ? formatDMY(iso) : "—");
const dash = <span className="text-muted-foreground">—</span>;

/* ===================================================== Page ===================================================== */

export function TerritoryMappingPage({ role }: { role: Role }) {
  const [tab, setTab] = useViewState<"existing" | "add" | "retailer" | "request">("territory-mapping-page.tab", "existing", "step");
  const [retailerAddOpen, setRetailerAddOpen] = useState(false);
  const isAdmin = isAdministrativeRole(role);
  const territory = useLabel("party_planning.nav.territory"); // standalone module: its own title (it is no longer inside Party Planning)
  const tabExisting = useLabel("party_planning.territory.tab_existing");
  const tabAdd = useLabel("party_planning.territory.tab_add_market");
  const tabRequest = useLabel("party_planning.territory.tab_request");
  const tabRetailer = useLabel("party_planning.retailer.title");
  const addRetailer = useLabel("party_planning.retailer.add");
  const canAddRetailer = role === Role.SALES_OFFICER || role === Role.REGIONAL_MANAGER;
  const T = useLabels({ planning: "party_planning.crumb.planning", createView: "party_planning.crumb.create_view", subtitle: "party_planning.territory.subtitle" });
  return (
    <div className="space-y-5">
      <PageHeader
        crumbs={[{ label: T.planning }, { label: T.createView, href: "/planning/create" }, { label: territory }]}
        title={territory}
        subtitle={T.subtitle}
        pinned={false} // the table column headings are the pinned element on this page, not the title
      />
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1 overflow-x-auto [&_button]:whitespace-nowrap">
          <UnderlineTabs active={tab} onChange={(key) => { setTab(key as typeof tab); setRetailerAddOpen(false); }} tabs={[{ key: "existing", label: tabExisting }, { key: "add", label: tabAdd }, { key: "retailer", label: tabRetailer }, ...(isAdmin ? [{ key: "request", label: tabRequest }] : [])]} />
        </div>
        {tab === "retailer" && canAddRetailer && <Button className="shrink-0" onClick={() => setRetailerAddOpen(true)}><Plus className="mr-1 h-4 w-4" />{addRetailer}</Button>}
      </div>
      <TabHelp k={tab === "existing" ? "tab_help.territory_mapping.existing" : tab === "add" ? "tab_help.territory_mapping.add" : tab === "retailer" ? "tab_help.territory_mapping.retailer" : "tab_help.territory_mapping.request"} />
      {tab === "existing" ? <ExistingDealers role={role} /> : tab === "retailer" ? <RetailerMappingTab role={role} addOpen={retailerAddOpen} onAddClose={() => setRetailerAddOpen(false)} /> : tab === "request" && isAdmin ? <TerritoryRequests /> : <AddMarket role={role} />}
    </div>
  );
}

function TerritoryRequests() {
  const [kind, setKind] = useViewState<"party" | "retailer">("territory-mapping-page.kind", "party");
  const canReviewRetailers = useAdminPermission("partyPlanning", "manage");
  const labels = useLabels({ party: "party_planning.retailer.party_requests", retailer: "party_planning.retailer.retailer_requests" });
  return <div className="space-y-4"><div className="inline-flex rounded-md border bg-background p-0.5 text-sm" role="group" aria-label={`${labels.party} / ${labels.retailer}`}>
    {(["party", ...(canReviewRetailers ? ["retailer"] : [])] as ("party" | "retailer")[]).map((value) => <button type="button" key={value} aria-pressed={kind === value} onClick={() => setKind(value)} className={`rounded px-3 py-1.5 ${kind === value ? "bg-primary text-primary-foreground" : "text-muted-foreground"}`}>{labels[value]}</button>)}
  </div>{kind === "retailer" && canReviewRetailers ? <RetailerRequestsTab /> : <StatusRequestsTab />}</div>;
}

/* ============================================= Existing Dealers ============================================= */

function ExistingDealers({ role }: { role: Role }) {
  const qc = useQueryClient();
  const [market, setMarket] = useViewState("territory-mapping-page.market", "");
  const [officer, setOfficer] = useViewState("territory-mapping-page.officer", ""); // RM / Admin only
  const [state, setState] = useViewState("territory-mapping-page.state", ""); // Admin only
  const [page, setPage] = useViewState("territory-mapping-page.page", 1);
  const isAdmin = isAdministrativeRole(role);
  const showOfficer = isAdmin || role === Role.REGIONAL_MANAGER;
  const [importOpen, setImportOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const L = {
    serial: useLabel("party_planning.territory.col.serial_no"), district: useLabel("party_planning.territory.col.district"), market: useLabel("party_planning.territory.col.market"), potential: useLabel("party_planning.territory.col.potential"),
    party: useLabel("party_planning.territory.col.party_name"), status: useLabel("party_planning.territory.col.status"),
    importExcel: useLabel("party_planning.territory.action.import"),
    officer: useLabel("party_planning.territory.filter.sales_officer"), allOfficers: useLabel("party_planning.territory.filter.all_sales_officers"), state: useLabel("party_planning.territory.filter.state"), allStates: useLabel("party_planning.territory.filter.all_states"),
    searchMarket: useLabel("party_planning.territory.filter.search_market"), noMarkets: useLabel("party_planning.territory.filter.no_markets"),
    allMarkets: useLabel("party_planning.territory.all_markets"), unmapped: useLabel("party_planning.territory.unmapped"), empty: useLabel("party_planning.territory.empty"),
  };
  const T = useLabels({ counts: "party_planning.territory.msg.mapped_counts", pageOf: "party_planning.territory.msg.page_of", previous: "party_planning.common.previous", next: "party_planning.common.next" });
  // Market choices follow the parents (State → Sales Officer → Market): only Markets mapped by the dealers of that scope. One request per (State, officer) pair; an older answer can never
  // replace the choices of a newer selection because each pair is its own query.
  const { data: markets } = useQuery<MarketDto[]>({
    queryKey: ["territory-market-filter", state, officer],
    queryFn: () => api.get<MarketDto[]>(`/api/territory-mapping/market-filter?${new URLSearchParams({ state, officer })}`),
  });
  const { data: districtsByState } = useQuery<Record<string, DistrictOption[]>>({ queryKey: ["territory-districts"], queryFn: () => api.get<Record<string, DistrictOption[]>>("/api/territory-mapping/districts") });
  const { data, isLoading } = useQuery<DealerPage>({
    queryKey: ["territory-dealers", market, officer, state, page],
    // Every filter is applied by the server inside the caller's scope; the browser only ever receives one page.
    queryFn: () => api.get<DealerPage>(`/api/territory-mapping/dealers?${new URLSearchParams({ market, officer, state, page: String(page), pageSize: "25" })}`),
    placeholderData: keepPreviousData,
  });
  const { data: filterOptions } = useQuery<FilterOptions>({ queryKey: ["territory-filters"], queryFn: () => api.get<FilterOptions>("/api/territory-mapping/filters"), enabled: showOfficer });
  // Admin: the officer list narrows to the chosen State. A selected officer who is no longer in the list is cleared (see changeState).
  const officerChoices = (filterOptions?.officers ?? []).filter((o) => !state || o.groupId === state);
  // A parent change clears its dependents (never leaves a hidden child value filtering the new scope) and returns to page 1.
  const changeState = (next: string) => {
    setState(next); setPage(1); setMarket("");
    if (officer && next && (filterOptions?.officers ?? []).find((o) => o.id === officer)?.groupId !== next) setOfficer("");
  };
  const changeOfficer = (next: string) => { setOfficer(next); setMarket(""); setPage(1); };
  // A Market that is no longer one of the scope's choices (e.g. after the officer's dealers were remapped) is dropped, never kept as an invisible filter.
  useEffect(() => {
    if (markets && market && market !== "__none__" && !markets.some((m) => m.id === market)) { setMarket(""); setPage(1); }
  }, [markets]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = useMutation({
    mutationFn: (v: { dealerId: string; marketId?: string | null; potential?: Potential | null }) => api.put(`/api/territory-mapping/dealers/${v.dealerId}`, { marketId: v.marketId, potential: v.potential }),
    onSuccess: () => { setError(null); qc.invalidateQueries({ queryKey: ["territory-dealers"] }); },
    onError: (e) => setError((e as Error).message),
  });

  return (
    <div className="space-y-3">
      <AutoLinkDistricts ready={!!data && !isLoading} />
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-wrap items-end gap-3">
          {isAdmin && (
            <div className="space-y-1.5"><Label>{L.state}</Label>
              <NativeSelect className="w-48" value={state} onChange={(e) => changeState(e.target.value)}
                options={[{ value: "", label: L.allStates }, ...(filterOptions?.states ?? []).map((g) => ({ value: g.id, label: g.name }))]} />
            </div>
          )}
          {showOfficer && (
            <div className="space-y-1.5"><Label>{L.officer}</Label>
              <NativeSelect className="w-52" value={officer} onChange={(e) => changeOfficer(e.target.value)}
                options={[{ value: "", label: L.allOfficers }, ...officerChoices.map((o) => ({ value: o.id, label: o.name }))]} />
            </div>
          )}
          <div className="space-y-1.5"><Label>{L.market}</Label>
            <SearchableSelect className="w-60" ariaLabel={L.market} placeholder={L.searchMarket} emptyText={L.noMarkets} value={market} onChange={(v) => { setMarket(v); setPage(1); }}
              options={[{ value: "", label: L.allMarkets }, { value: "__none__", label: L.unmapped }, ...(markets ?? []).map((m) => ({ value: m.id, label: m.name }))]} />
          </div>
          {data && <span className="pb-2 text-sm text-muted-foreground">{fill(T.counts, { mapped: data.mapped, unmapped: data.unmapped })}</span>}
        </div>
        <Button variant="outline" onClick={() => setImportOpen(true)}><Upload className="h-4 w-4" /> {L.importExcel}</Button>
      </div>
      {error && <p className="text-sm text-destructive">{error}</p>}
      {/* One scroll region: the page itself (the app's <main>). The wrapper adds no overflow, so the column-name row pins to the top of the content area. */}
      {/* `w-fit`: the table is only as wide as its content, so spare room is never spread into big blank gaps between columns (it still scrolls sideways when it genuinely overflows). */}
      {/* Fills the content width, one set of column rules for every screen size (this table only): S.No / Potential / Status compact, District wide enough for its selector + Save, Market sized to its own names + Edited tag (`w-[1%]` shrink-to-fit; the cell wrapper caps it at 8rem and wraps beyond), Party Name takes whatever is left and wraps. Every body cell uses the same horizontal gutter (px-3) as its heading, so headings and content line up. Below `min-w-[56rem]` the page scrolls sideways (sticky headings stay with their columns). */}
      <div className="w-full min-w-[56rem] rounded-lg border bg-background">
        <Table stickyHeader externalScroll>
          <TableHeader><TableRow>
            <TableHead className="w-14">{L.serial}</TableHead><TableHead className="w-72">{L.district}</TableHead><TableHead className="w-[1%]">{L.market}</TableHead><TableHead className="w-32">{L.potential}</TableHead><TableHead>{L.party}</TableHead><TableHead className="w-24">{L.status}</TableHead>
          </TableRow></TableHeader>
          <TableBody>
            {isLoading ? <TableRow><TableCell colSpan={6}><Skeleton className="h-6 w-full" /></TableCell></TableRow>
              : (data?.items.length ?? 0) === 0 ? <TableRow><TableCell colSpan={6} className="py-10 text-center text-muted-foreground">{L.empty}</TableCell></TableRow>
                : data!.items.map((row, i) => (
                  <TableRow key={row.dealerId}>
                    {/* From the RETURNED page's own metadata, so rows kept on screen while the next page loads keep their own numbers. */}
                    <TableCell className="tabular-nums text-muted-foreground">{serialNumber(data!.page, data!.pageSize, i)}</TableCell>
                    <TableCell className="px-3 py-1.5 align-top"><DistrictCell key={`${row.dealerId}:${row.districtId ?? ""}:${row.district ?? ""}:${row.stateId ?? ""}`} row={row} options={row.stateId ? districtsByState?.[row.stateId] : undefined} /></TableCell>
                    <TableCell className="px-3 py-1.5"><MarketCell row={row} label={L.market} onError={setError} /></TableCell>
                    <TableCell className="px-3 py-1.5">
                      <NativeSelect className="h-8 w-full" aria-label={L.potential} value={row.potential ?? ""} disabled={save.isPending} placeholder="—"
                        options={POTENTIALS.map((p) => ({ value: p, label: p }))}
                        onChange={(e) => save.mutate({ dealerId: row.dealerId, potential: (e.target.value || null) as Potential | null })} />
                    </TableCell>
                    <TableCell className="font-medium"><div className="whitespace-normal break-words">{row.partyName}</div></TableCell>
                    <TableCell><StatusRequestCell dealerId={row.dealerId} partyName={row.partyName} status={row.status} pending={row.pendingStatusRequest} canRequest={role === Role.SALES_OFFICER || role === Role.REGIONAL_MANAGER} /></TableCell>
                  </TableRow>
                ))}
          </TableBody>
        </Table>
      </div>
      {data && data.totalPages > 1 && (
        <div className="flex items-center justify-between text-sm">
          <span className="text-muted-foreground">{fill(T.pageOf, { page: data.page, pages: data.totalPages, total: data.total })}</span>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>{T.previous}</Button>
            <Button variant="outline" size="sm" disabled={page >= data.totalPages} onClick={() => setPage((p) => p + 1)}>{T.next}</Button>
          </div>
        </div>
      )}
      {importOpen && <ImportDialog onClose={() => setImportOpen(false)} onApplied={() => { qc.invalidateQueries({ queryKey: ["territory-dealers"] }); qc.invalidateQueries({ queryKey: ["territory-markets"] }); }} />}
    </div>
  );
}

/* ============================================= Import (preview → confirm) ============================================= */

async function postImport<T>(url: string, file: File, sheet: string | null, importFailed: string, resolutions?: Record<number, string>): Promise<T> {
  const form = new FormData();
  form.append("file", file);
  if (sheet) form.append("sheet", sheet);
  if (resolutions) form.append("resolutions", JSON.stringify(resolutions));
  const res = await fetch(url, { method: "POST", body: form });
  const body = await res.json();
  if (!res.ok) throw new Error(body.error ?? importFailed);
  return body as T;
}

function ImportDialog({ onClose, onApplied }: { onClose: () => void; onApplied: () => void }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [sheet, setSheet] = useState<string | null>(null);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [picks, setPicks] = useState<Record<number, string>>({});
  const [result, setResult] = useState<ImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const T = useLabels({ title: "party_planning.territory.import.title", applied: "party_planning.territory.import.applied", fileLabel: "party_planning.territory.import.file_label", note: "party_planning.territory.import.note", sheet: "party_planning.territory.import.sheet",
    selectSheet: "party_planning.territory.import.select_sheet", choose: "party_planning.territory.import.choose", confirm: "party_planning.territory.import.confirm", failed: "party_planning.territory.msg.import_failed",
    rApplied: "party_planning.territory.import.result_applied", createdOne: "party_planning.territory.import.result_created_one", createdMany: "party_planning.territory.import.result_created_many", rNoChange: "party_planning.territory.import.result_no_change",
    rUnknownDistrict: "party_planning.territory.import.result_unknown_district", UNKNOWN_DISTRICT: "party_planning.territory.import.status_unknown_district", gUnknownDistrict: "party_planning.territory.import.group_unknown_district", sUnknownDistricts: "party_planning.territory.import.sum_unknown_districts", aliasNote: "party_planning.territory.import.alias_note",
    rUnmatched: "party_planning.territory.import.result_unmatched", rAmbiguous: "party_planning.territory.import.result_ambiguous", rInvalid: "party_planning.territory.import.result_invalid", rDuplicates: "party_planning.territory.import.result_duplicates",
    sMatched: "party_planning.territory.import.sum_matched", sUnmatched: "party_planning.territory.import.sum_unmatched", sAmbiguous: "party_planning.territory.import.sum_ambiguous", sToResolve: "party_planning.territory.import.sum_to_resolve", sInvalid: "party_planning.territory.import.sum_invalid",
    sDuplicates: "party_planning.territory.import.sum_duplicates", sNoChange: "party_planning.territory.import.sum_no_change", sNewMarkets: "party_planning.territory.import.sum_new_markets", sDistrict: "party_planning.territory.import.sum_district_updates", sWillApply: "party_planning.territory.import.sum_will_apply",
    gMatched: "party_planning.territory.import.group_matched", gAmbiguous: "party_planning.territory.import.group_ambiguous", gUnmatched: "party_planning.territory.import.group_unmatched", gInvalid: "party_planning.territory.import.group_invalid",
    cExcelDealer: "party_planning.territory.import.col_excel_dealer", cMatchedParty: "party_planning.territory.import.col_matched_party", cCurDistrict: "party_planning.territory.import.col_current_district", cExcelDistrict: "party_planning.territory.import.col_excel_district",
    cCurMarket: "party_planning.territory.import.col_current_market", cExcelMarket: "party_planning.territory.import.col_excel_market", cResult: "party_planning.territory.import.col_result", cDistrictMarket: "party_planning.territory.import.col_district_market",
    cPossible: "party_planning.territory.import.col_possible", cExcelRow: "party_planning.territory.import.col_excel_row", cDealerDistrictMarket: "party_planning.territory.import.col_dealer_district_market", cReason: "party_planning.territory.import.col_reason",
    badgeNew: "party_planning.territory.import.badge_new", notInSheet: "party_planning.territory.import.not_in_sheet", resolved: "party_planning.territory.import.resolved", needsChoice: "party_planning.territory.import.needs_choice",
    chMarketUpdated: "party_planning.territory.import.change_market_updated", chMarketAdded: "party_planning.territory.import.change_market_added", chDistrictAdded: "party_planning.territory.import.change_district_added", chDistrictUpdated: "party_planning.territory.import.change_district_updated", chNone: "party_planning.territory.import.change_none",
    MATCHED: "party_planning.territory.import.status_matched", UNMATCHED: "party_planning.territory.import.status_unmatched", AMBIGUOUS: "party_planning.territory.import.status_ambiguous", INVALID: "party_planning.territory.import.status_invalid", DUPLICATE: "party_planning.territory.import.status_duplicate", CONFLICT: "party_planning.territory.import.status_conflict",
    close: "party_planning.common.close", cancel: "party_planning.common.cancel", applying: "party_planning.common.applying" });
  const changeText = (r: ImportPlanRow): string => {
    const parts: string[] = [];
    if (r.marketChanged) parts.push(r.currentMarket ? fill(T.chMarketUpdated, { market: r.currentMarket }) : T.chMarketAdded);
    if (r.districtAction === "ADD") parts.push(T.chDistrictAdded);
    if (r.districtAction === "CHANGE") parts.push(fill(T.chDistrictUpdated, { district: r.currentDistrict }));
    return parts.length ? parts.join("; ") : T.chNone;
  };

  const previewMut = useMutation({
    mutationFn: (v: { file: File; sheet: string | null }) => postImport<ImportPreview>("/api/territory-mapping/import/preview", v.file, v.sheet, T.failed),
    onSuccess: (p) => { setError(null); setPreview(p); setSheet(p.sheet); setPicks({}); },
    onError: (e) => setError((e as Error).message),
  });
  const commitMut = useMutation({
    mutationFn: () => postImport<ImportResult>("/api/territory-mapping/import/commit", file!, sheet, T.failed, picks),
    onSuccess: (r) => { setError(null); setResult(r); onApplied(); },
    onError: (e) => setError((e as Error).message),
  });

  // Rows the user has resolved count as matched in the summary shown next to Confirm; the server re-validates every pick.
  const plan = preview?.plan ?? [];
  const unresolved = plan.filter((r) => r.status === "AMBIGUOUS" && !picks[r.rowNumber]).length;
  const willApply = plan.filter((r) => (r.status === "MATCHED" && r.action !== "NO_CHANGE") || (r.status === "AMBIGUOUS" && picks[r.rowNumber])).length;

  const group = (status: ImportPlanRow["status"]) => plan.filter((r) => r.status === status);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-5xl overflow-y-auto">
        <DialogHeader><DialogTitle>{T.title}</DialogTitle></DialogHeader>
        {result ? (
          <div className="space-y-2 text-sm">
            <p className="font-medium">{T.applied}</p>
            <ul className="list-disc space-y-0.5 pl-5">
              <li>{fill(T.rApplied, { count: result.applied })}{result.marketsCreated ? (result.marketsCreated === 1 ? T.createdOne : fill(T.createdMany, { count: result.marketsCreated })) : ""}</li>
              <li>{fill(T.rNoChange, { count: result.noChange })}</li>
              <li>{fill(T.rUnmatched, { count: result.skippedUnmatched })}</li>
              <li>{fill(T.rAmbiguous, { count: result.skippedAmbiguous })}</li>
              <li>{fill(T.rInvalid, { count: result.rejectedInvalid })}</li>
              <li>{fill(T.rUnknownDistrict, { count: result.skippedUnknownDistrict })}</li>
              <li>{fill(T.rDuplicates, { count: result.duplicates })}</li>
            </ul>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label>{fillNodes(T.fileLabel, { district: <b>District</b>, market: <b>Market</b>, party: <b>Party Name</b> })}</Label>
              <input ref={fileRef} type="file" accept=".xlsx,.xls" className="block text-sm"
                onChange={(e) => { const f = e.target.files?.[0] ?? null; setFile(f); setPreview(null); setSheet(null); setError(null); if (f) previewMut.mutate({ file: f, sheet: null }); }} />
              <p className="text-xs text-muted-foreground">{T.note}</p>
            </div>
            {preview && preview.sheetNames.length > 1 && (
              <div className="space-y-1.5"><Label>{T.sheet}</Label>
                <NativeSelect className="w-64" value={sheet ?? ""} placeholder={T.selectSheet} options={preview.sheetNames.map((n) => ({ value: n, label: n }))}
                  onChange={(e) => { setSheet(e.target.value || null); if (file && e.target.value) previewMut.mutate({ file, sheet: e.target.value }); }} />
              </div>
            )}
            {previewMut.isPending && <Skeleton className="h-16 w-full" />}
            {preview?.error && <p className="text-sm text-destructive">{preview.error}</p>}
            {preview?.summary && (
              <div className="space-y-4">
                <div className="grid gap-2 rounded-md border bg-muted/30 p-3 text-sm sm:grid-cols-4">
                  <span>{T.sMatched}: <b>{preview.summary.matched}</b></span><span>{T.sUnmatched}: <b>{preview.summary.unmatched}</b></span>
                  <span>{T.sAmbiguous}: <b>{preview.summary.ambiguous}</b> {fill(T.sToResolve, { count: unresolved })}</span><span>{T.sInvalid}: <b>{preview.summary.invalid + preview.summary.conflicts}</b></span>
                  <span>{T.sDuplicates}: <b>{preview.summary.duplicates}</b></span><span>{T.sNoChange}: <b>{preview.summary.noChange}</b></span>
                  <span>{T.sUnknownDistricts}: <b>{preview.summary.unknownDistricts}</b></span><span>{T.sNewMarkets}: <b>{preview.summary.newMarkets}</b></span><span>{T.sDistrict}: <b>{preview.summary.districtUpdates}</b></span><span>{T.sWillApply}: <b>{willApply}</b></span>
                </div>
                <PlanTable title={T.gMatched} rows={group("MATCHED")} render={(r) => (
                  <><TableCell>{r.excelDealer}</TableCell><TableCell>{r.partyName}</TableCell>
                    <TableCell>{r.currentDistrict || "—"}</TableCell>
                    <TableCell>{r.districtName ? <>{r.districtName}{r.districtViaAlias && <div className="text-xs text-muted-foreground">{fill(T.aliasNote, { name: r.districtName })}</div>}</> : <span className="text-muted-foreground">{T.notInSheet}</span>}</TableCell>
                    <TableCell>{r.currentMarket || "—"}</TableCell>
                    <TableCell>{r.marketName}{r.newMarket && <Badge variant="secondary" className="ml-2">{T.badgeNew}</Badge>}</TableCell>
                    <TableCell>{changeText(r)}</TableCell></>
                )} head={[T.cExcelDealer, T.cMatchedParty, T.cCurDistrict, T.cExcelDistrict, T.cCurMarket, T.cExcelMarket, T.cResult]} />
                <PlanTable title={T.gAmbiguous} rows={group("AMBIGUOUS")} head={[T.cExcelDealer, T.cDistrictMarket, T.cPossible, T.cResult]} render={(r) => (
                  <><TableCell>{r.excelDealer}</TableCell><TableCell>{districtMarket(r)}</TableCell>
                    <TableCell><NativeSelect className="h-8" value={picks[r.rowNumber] ?? ""} placeholder={T.choose}
                      options={(r.candidates ?? []).map((c) => ({ value: c.dealerId, label: c.partyName }))}
                      onChange={(e) => setPicks((p) => { const next = { ...p }; if (e.target.value) next[r.rowNumber] = e.target.value; else delete next[r.rowNumber]; return next; })} /></TableCell>
                    <TableCell>{picks[r.rowNumber] ? T.resolved : T.needsChoice}</TableCell></>
                )} />
                <PlanTable title={T.gUnmatched} rows={group("UNMATCHED")} head={[T.cExcelDealer, T.cDistrictMarket, T.cResult]} render={(r) => (<><TableCell>{r.excelDealer}</TableCell><TableCell>{districtMarket(r)}</TableCell><TableCell>{r.reason}</TableCell></>)} />
                <PlanTable title={T.gUnknownDistrict} rows={group("UNKNOWN_DISTRICT")} head={[T.cExcelDealer, T.cDistrictMarket, T.cReason]} render={(r) => (<><TableCell>{r.excelDealer}</TableCell><TableCell>{districtMarket(r)}</TableCell><TableCell>{r.reason}</TableCell></>)} />
                <PlanTable title={T.gInvalid} rows={plan.filter((r) => ["INVALID", "CONFLICT", "DUPLICATE"].includes(r.status))} head={[T.cExcelRow, T.cDealerDistrictMarket, T.cReason]}
                  render={(r) => (<><TableCell>{r.rowNumber} <Badge variant="muted" className="ml-1">{T[r.status]}</Badge></TableCell><TableCell>{r.excelDealer || "—"} · {r.excelDistrict || "—"} · {r.excelMarket || "—"}</TableCell><TableCell>{r.reason}</TableCell></>)} />
              </div>
            )}
          </div>
        )}
        {error && <p className="text-sm text-destructive">{error}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>{result ? T.close : T.cancel}</Button>
          {!result && <Button disabled={!preview?.summary || willApply === 0 || commitMut.isPending} onClick={() => commitMut.mutate()}><Check className="h-4 w-4" /> {commitMut.isPending ? T.applying : fill(T.confirm, { count: willApply })}</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const CLEAR_DISTRICT = "__clear__";

/**
 * The dealer's District: a searchable dropdown of the ACTIVE districts of the dealer's own State, with an explicit Save (nothing is saved on
 * pick or blur). The server re-validates state, status and scope. No state → no list and no assignment, with the reason shown. A value that is
 * not a valid master district (legacy free text, or a district of another state after a reassignment) stays visible and is flagged for review.
 */
export function DistrictCell({ row, options }: { row: DealerRow; options: DistrictOption[] | undefined }) {
  const qc = useQueryClient();
  const T = useLabels({
    placeholder: "party_planning.territory.district.placeholder", emptyText: "party_planning.territory.district.empty_text", clear: "party_planning.territory.district.clear", save: "party_planning.territory.district.save",
    saved: "party_planning.territory.district.saved", aria: "party_planning.territory.district.aria", noState: "party_planning.territory.district.no_state", noStateShort: "party_planning.territory.district.no_state_short",
    noneForState: "party_planning.territory.district.none_for_state", review: "party_planning.territory.district.review",
    legacyTitle: "party_planning.territory.district.legacy_title", wrongStateTitle: "party_planning.territory.district.wrong_state_title", saving: "party_planning.common.saving",
  });
  const [pending, setPending] = useState<string | null>(null); // null = untouched · CLEAR_DISTRICT = remove · else a district id
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const current = row.districtId ?? "";
  const dirty = pending !== null && (pending === CLEAR_DISTRICT ? current !== "" || !!row.district : pending !== current);
  const save = useMutation({
    mutationFn: () => api.put(`/api/territory-mapping/dealers/${row.dealerId}`, { districtId: pending === CLEAR_DISTRICT ? null : pending }),
    onSuccess: () => { setPending(null); setNote({ ok: true, text: T.saved }); qc.invalidateQueries({ queryKey: ["territory-dealers"] }); },
    onError: (e) => setNote({ ok: false, text: (e as Error).message }),
  });

  const review = row.districtReview === "LEGACY" ? fill(T.legacyTitle, { value: row.district ?? "" }) : row.districtReview === "WRONG_STATE" ? fill(T.wrongStateTitle, { state: row.stateName ?? "—" }) : null;
  const shown = review ? <div className="mt-1 flex items-center gap-1.5 text-xs"><Badge variant="warning" title={review}>{T.review}</Badge><span className="truncate text-muted-foreground" title={review}>{row.district}</span></div> : null;

  if (!row.stateId) {
    return <div className="space-y-1 px-2 py-1 text-xs"><div className="text-muted-foreground" title={T.noState}>{T.noStateShort}</div>{shown ?? (row.district ? <div>{row.district}</div> : null)}<div className="text-muted-foreground">{T.noState}</div></div>;
  }
  if (!options || options.length === 0) {
    return <div className="space-y-1 px-2 py-1 text-xs"><div className="text-muted-foreground">{fill(T.noneForState, { state: row.stateName ?? "—" })}</div>{shown ?? (row.district ? <div>{row.district}</div> : null)}</div>;
  }
  const choices = [{ value: CLEAR_DISTRICT, label: T.clear }, ...options.map((o) => ({ value: o.id, label: o.name }))];
  return (
    <div className="space-y-1 px-1">
      <div className="flex items-center gap-1">
        <SearchableSelect className="min-w-0 flex-1" ariaLabel={fill(T.aria, { party: row.partyName })} options={choices} value={pending ?? current} placeholder={T.placeholder} emptyText={T.emptyText}
          onChange={(v) => { setPending(v); setNote(null); }} />
        <Button size="sm" className="shrink-0" disabled={!dirty || save.isPending} onClick={() => { setNote(null); save.mutate(); }}>{save.isPending ? T.saving : T.save}</Button>
      </div>
      {shown}
      {note && <p role="status" className={`text-xs ${note.ok ? "text-success" : "text-destructive"}`}>{note.text}</p>}
    </div>
  );
}

const dateTimeFull = (iso: string) => formatDateTimeDMY(iso);

/**
 * TEMPORARY: the Market of an Existing Dealer is a free-text value the user can correct. The table cell shows only the saved name; clicking it opens ONE
 * small popup with steps — Edit Market → confirmation (dealer, current and new Market) → saved with its history — and the dealer's edit history is a
 * step of the same popup. Cancel / Escape / dismiss discard the draft without a request. This is not a Market master record; Seasonal / Monthly Planning
 * keep their own searchable Market selectors.
 */
export function MarketCell({ row, label, onError }: { row: DealerRow; label: string; onError: (message: string | null) => void }) {
  const qc = useQueryClient();
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<"edit" | "confirm" | "history">("edit");
  const [draft, setDraft] = useState("");
  // The Market the user saw WHEN THE POPUP OPENED: sent as `expectedMarket`, so a background refresh that changes the row cannot silently bypass the server's stale-value check.
  const [expected, setExpected] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const T = useLabels({ save: "party_planning.common.save", cancel: "party_planning.common.cancel", back: "party_planning.territory.sr.back", edit: "party_planning.territory.aria.edit_market", editTitle: "party_planning.territory.dialog.edit_market_title", title: "party_planning.territory.dialog.change_title",
    dealer: "party_planning.territory.dialog.dealer", currentMarket: "party_planning.territory.dialog.current_market", newMarket: "party_planning.territory.dialog.new_market", saving: "party_planning.common.saving", confirm: "party_planning.territory.dialog.confirm_change",
    viewHistory: "party_planning.territory.history.open", edited: "party_planning.territory.badge.edited", historyTitle: "party_planning.territory.history.title", close: "party_planning.common.close" });
  const current = expected ?? "";
  const clean = draft.trim().replace(/\s+/g, " ");
  const unchanged = !clean || clean.toLowerCase() === current.toLowerCase();
  const reset = () => { setOpen(false); setStep("edit"); setError(null); };
  const change = useMutation({
    mutationFn: () => api.post(`/api/territory-mapping/dealers/${row.dealerId}/market`, { expectedMarket: expected, market: draft }),
    onSuccess: () => { onError(null); reset(); qc.invalidateQueries({ queryKey: ["territory-dealers"] }); qc.invalidateQueries({ queryKey: ["territory-market-history", row.dealerId] }); },
    // Failures (validation, stale-value conflict, permissions) stay INSIDE the popup with the draft kept; the table refreshes in the background.
    onError: (e) => { setError((e as Error).message); setStep("edit"); qc.invalidateQueries({ queryKey: ["territory-dealers"] }); },
  });
  const openPopup = (first: "edit" | "history" = "edit") => { setExpected(row.marketName); setDraft(row.marketName ?? ""); setStep(first); setError(null); setOpen(true); };
  // Cancel / Escape / overlay / ✕ all discard the draft without a request — except while a save is pending.
  const dismiss = () => { if (!change.isPending) reset(); };
  const goConfirm = () => { if (!unchanged && !change.isPending) { setError(null); setStep("confirm"); } };
  return (
    <>
      {/* The cell: the saved Market name (click → edit popup) and, once a manual edit is on record, a compact "Edited" tag (click → that party's Market history). No input or edit controls live in the row. */}
      <div className="flex w-max max-w-[8rem] flex-wrap items-center gap-x-1.5 gap-y-0.5">
        <button ref={trigger} type="button" className="-ml-1 whitespace-normal break-words rounded px-1 py-1 text-left hover:bg-muted" aria-label={fill(T.edit, { label })} onClick={() => openPopup("edit")}>{row.marketName ?? <span className="text-muted-foreground">—</span>}</button>
        {row.marketEdited && <button type="button" onClick={() => openPopup("history")} className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium uppercase text-muted-foreground hover:text-foreground">{T.edited}</button>}
      </div>
      {open && (
        <Dialog open onOpenChange={(o) => { if (!o) dismiss(); }}>
          <DialogContent className="max-w-sm" onCloseAutoFocus={(e) => { e.preventDefault(); trigger.current?.focus(); }}>
            {step === "history" ? (
              <>
                <DialogHeader><DialogTitle>{T.historyTitle}</DialogTitle></DialogHeader>
                <MarketHistoryBody dealerId={row.dealerId} />
                <DialogFooter><Button variant="outline" onClick={() => setStep("edit")}>{T.back}</Button></DialogFooter>
              </>
            ) : step === "confirm" ? (
              <>
                <DialogHeader><DialogTitle>{T.title}</DialogTitle></DialogHeader>
                <dl className="space-y-2 text-sm">
                  <div><dt className="text-muted-foreground">{T.dealer}</dt><dd className="font-medium">{row.partyName}</dd></div>
                  <div><dt className="text-muted-foreground">{T.currentMarket}</dt><dd className="font-medium">{expected ?? "—"}</dd></div>
                  <div><dt className="text-muted-foreground">{T.newMarket}</dt><dd className="font-medium">{clean}</dd></div>
                </dl>
                <DialogFooter>
                  <Button variant="outline" disabled={change.isPending} onClick={() => setStep("edit")}>{T.back}</Button>
                  <Button disabled={change.isPending} onClick={() => change.mutate()}>{change.isPending ? T.saving : T.confirm}</Button>
                </DialogFooter>
              </>
            ) : (
              <>
                <DialogHeader>
                  <DialogTitle>{T.editTitle}</DialogTitle>
                  <p className="text-sm text-muted-foreground">{row.partyName}</p>
                </DialogHeader>
                <div className="space-y-1.5">
                  <Label>{label}</Label>
                  <Input aria-label={label} value={draft} maxLength={120} autoFocus onChange={(e) => { setDraft(e.target.value); setError(null); }} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); goConfirm(); } }} />
                  {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
                </div>
                <DialogFooter className="sm:items-center sm:justify-between">
                  {row.marketEdited ? <button type="button" className="text-left text-xs font-medium text-muted-foreground underline-offset-2 hover:text-foreground hover:underline" onClick={() => setStep("history")}>{T.viewHistory}</button> : <span />}
                  <div className="flex flex-col-reverse gap-2 sm:flex-row">
                    <Button variant="outline" disabled={change.isPending} onClick={dismiss}>{T.cancel}</Button>
                    <Button disabled={unchanged || change.isPending} onClick={goConfirm}>{T.save}</Button>
                  </div>
                </DialogFooter>
              </>
            )}
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}

/** The dealer's Market edit history, shown as a step inside the Market popup (never a second dialog on top). */
function MarketHistoryBody({ dealerId }: { dealerId: string }) {
  const T = useLabels({ dealer: "party_planning.territory.dialog.dealer", previous: "party_planning.territory.history.previous", new: "party_planning.territory.history.new", by: "party_planning.territory.history.edited_by", at: "party_planning.territory.history.date_time" });
  const { data, isLoading, error } = useQuery<{ dealerName: string; edits: { id: string; previousMarket: string | null; newMarket: string; editedByName: string; editedAt: string }[] }>({
    queryKey: ["territory-market-history", dealerId], queryFn: () => api.get(`/api/territory-mapping/dealers/${dealerId}/market-history`),
  });
  if (isLoading) return <Skeleton className="h-16 w-full" />;
  if (error) return <p className="text-sm text-destructive">{(error as Error).message}</p>;
  return (
    <div className="max-h-[50vh] space-y-3 overflow-y-auto text-sm">
      <div><span className="text-muted-foreground">{T.dealer}</span><div className="font-medium">{data!.dealerName}</div></div>
      <ol className="space-y-3">
        {data!.edits.map((e, i) => (
          <li key={e.id} className="rounded-md border p-3">
            <div className="font-medium">{i + 1}.</div>
            <div>{fill(T.previous, { value: e.previousMarket ?? "—" })}</div><div>{fill(T.new, { value: e.newMarket })}</div>
            <div>{fill(T.by, { value: e.editedByName })}</div><div>{fill(T.at, { value: dateTimeFull(e.editedAt) })}</div>
          </li>
        ))}
      </ol>
    </div>
  );
}

const districtMarket = (r: ImportPlanRow) => `${r.excelDistrict || "—"} · ${r.excelMarket || "—"}`;

function PlanTable({ title, rows, head, render }: { title: string; rows: ImportPlanRow[]; head: string[]; render: (row: ImportPlanRow) => React.ReactNode }) {
  if (rows.length === 0) return null;
  return (
    <div>
      <h3 className="mb-1.5 text-sm font-semibold">{title} ({rows.length})</h3>
      <div className="max-h-64 overflow-auto rounded-md border">
        <Table>
          <TableHeader><TableRow>{head.map((h) => <TableHead key={h}>{h}</TableHead>)}</TableRow></TableHeader>
          <TableBody>{rows.map((r) => <TableRow key={r.rowNumber}>{render(r)}</TableRow>)}</TableBody>
        </Table>
      </div>
    </div>
  );
}

/* ================================================= Add Market ================================================= */

export function AddMarket({ role }: { role: Role }) {
  const qc = useQueryClient();
  const canRequest = role === Role.SALES_OFFICER || role === Role.REGIONAL_MANAGER;
  const canReview = role === Role.REGIONAL_MANAGER || isAdministrativeRole(role);
  const [districtId, setDistrictId] = useState("");
  const [name, setName] = useState("");
  const [potential, setPotential] = useState("");
  const [parties, setParties] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [view, setView] = useState<"mine" | "review" | "history">(canReview ? "review" : "mine");
  const [rejecting, setRejecting] = useState<MarketRequest | null>(null);
  const [adding, setAdding] = useState(false);
  const L = {
    serial: useLabel("party_planning.territory.col.serial_no"), name: useLabel("party_planning.territory.field.market_name"), potential: useLabel("party_planning.territory.field.market_potential"),
    district: useLabel("party_planning.territory.col.district"), parties: useLabel("party_planning.territory.field.number_of_parties"), send: useLabel("party_planning.territory.action.send_request"),
    officer: useLabel("party_planning.territory.filter.sales_officer"), allOfficers: useLabel("party_planning.territory.filter.all_sales_officers"),
    market: useLabel("party_planning.territory.col.market"), searchMarket: useLabel("party_planning.territory.filter.search_market"), noMarkets: useLabel("party_planning.territory.filter.no_markets"), allMarkets: useLabel("party_planning.territory.all_markets"),
  };
  const showOfficer = canReview; // RM / Admin, as in Existing Markets (a Sales Officer only sees their own requests)
  const T = useLabels({ sent: "party_planning.territory.msg.request_sent", review: "party_planning.territory.view.review", mine: "party_planning.territory.view.mine", history: "party_planning.territory.view.history", requestedBy: "party_planning.common.requested_by",
    date: "party_planning.territory.col.date", status: "party_planning.territory.col.status", decision: "party_planning.common.decision", action: "party_planning.territory.col.action", empty: "party_planning.territory.empty_requests", select: "party_planning.territory.placeholder.select", selectDistrict: "party_planning.territory.placeholder.select_district", noDistrictResults: "party_planning.territory.msg.no_district_results",
    noTerritory: "party_planning.territory.requester.no_territory", stateLabel: "party_planning.territory.filter.state", allStates: "party_planning.territory.filter.all_states", searchState: "party_planning.territory.filter.search_state", noStateResults: "party_planning.territory.filter.no_state_results",
    searchHere: "party_planning.territory.filter.search", noMatchChoice: "party_planning.territory.filter.no_match_choice", allChoices: "party_planning.territory.filter.all", clear: "party_planning.territory.filter.clear", noMatching: "party_planning.territory.filter.no_matching_markets", count: "party_planning.territory.filter.count",
    selectDistrictFirst: "party_planning.territory.msg.select_district", noState: "party_planning.territory.msg.no_state", noDistricts: "party_planning.territory.msg.no_districts",
    addMarket: "party_planning.action.add_market", approve: "party_planning.action.approve", reject: "party_planning.action.reject", cancel: "party_planning.common.cancel", decidedRm: "party_planning.common.decided_rm", decidedAdmin: "party_planning.common.decided_admin", rejectedBy: "party_planning.common.rejected_by",
    PENDING_RM: "party_planning.status.awaiting_rm", PENDING_ADMIN: "party_planning.status.awaiting_admin", APPROVED: "party_planning.status.approved", REJECTED: "party_planning.status.rejected" });
  const send = useMutation({
    mutationFn: () => api.post<MarketRequest>("/api/territory-mapping/market-requests", { districtId, marketName: name, potential, numberOfParties: parties }),
    onSuccess: () => { setError(null); setNotice(T.sent); setDistrictId(""); setName(""); setPotential(""); setParties(""); setAdding(false); setView("mine"); qc.invalidateQueries({ queryKey: ["market-requests"] }); },
    onError: (e) => { setNotice(null); setError((e as Error).message); },
  });
  const closeForm = () => { setAdding(false); setDistrictId(""); setName(""); setPotential(""); setParties(""); setError(null); }; // Cancel: nothing is sent
  const submit = () => {
    setNotice(null);
    if (!districtId) { setError(T.selectDistrictFirst); return; }
    const problem = validateMarketRequest({ marketName: name, potential, numberOfParties: parties });
    if (problem) { setError(problem); return; }
    setError(null); send.mutate();
  };

  // The requester's OWN State's active districts (server-resolved; never the team's, never all).
  const { data: districtData, isLoading: districtsLoading } = useQuery<{ stateName: string | null; districts: { id: string; name: string }[] }>({
    queryKey: ["market-request-districts"], queryFn: () => api.get("/api/territory-mapping/market-request-districts"), enabled: canRequest && adding,
  });
  const districts = districtData?.districts ?? [];
  const districtBlocked = !districtsLoading && districts.length === 0; // no State / no active districts: say so and block submission
  // Filters: State is the parent; District and Requested By are searchable multi-select columns (OR within a column, AND between filters). The server validates every id against the
  // caller's authorized rows and returns the choices for the current State / view, so options never leak across States, views or permissions.
  const [stateId, setStateId] = useState("");
  const [districtIds, setDistrictIds] = useState<string[]>([]);
  const [requesterIds, setRequesterIds] = useState<string[]>([]);
  const [marketKeys, setMarketKeys] = useState<string[]>([]);
  const query = new URLSearchParams({ view });
  if (stateId) query.set("stateId", stateId);
  districtIds.forEach((id) => query.append("districtId", id));
  requesterIds.forEach((id) => query.append("requesterId", id));
  marketKeys.forEach((k) => query.append("market", k));
  const { data: list, isLoading } = useQuery<MarketRequestList>({
    queryKey: ["market-requests", view, stateId, districtIds, requesterIds, marketKeys], queryFn: () => api.get<MarketRequestList>(`/api/territory-mapping/market-requests?${query.toString()}`), placeholderData: keepPreviousData,
  });
  const requests = list?.items;
  // A selection that is no longer a valid choice (State or tab changed) is dropped; valid ones are kept — nothing invisible can hide every row.
  useEffect(() => {
    if (!list) return;
    if (list.applied.stateId !== stateId) setStateId(list.applied.stateId);
    if (list.applied.districtIds.length !== districtIds.length) setDistrictIds(list.applied.districtIds);
    if (list.applied.requesterIds.length !== requesterIds.length) setRequesterIds(list.applied.requesterIds);
    if ((list.applied.marketKeys?.length ?? 0) !== marketKeys.length) setMarketKeys(list.applied.marketKeys ?? []);
  }, [list]); // eslint-disable-line react-hooks/exhaustive-deps
  const filtered = stateId !== "" || districtIds.length > 0 || requesterIds.length > 0 || marketKeys.length > 0;
  const clearFilters = () => { setStateId(""); setDistrictIds([]); setRequesterIds([]); setMarketKeys([]); };
  // State → Sales Officer → Market (as in Existing Markets): a parent change clears its dependents; the server re-validates every id anyway.
  const changeState = (v: string) => { setStateId(v); setRequesterIds([]); setMarketKeys([]); };
  const changeOfficer = (v: string) => { setRequesterIds(v ? [v] : []); setMarketKeys([]); };
  const act = useMutation({
    mutationFn: (v: { id: string; action: "approve" | "reject"; reason?: string }) => api.post(`/api/territory-mapping/market-requests/${v.id}/act`, { action: v.action, reason: v.reason }),
    onSuccess: () => { setRejecting(null); qc.invalidateQueries({ queryKey: ["market-requests"] }); qc.invalidateQueries({ queryKey: ["territory-markets"] }); },
    // e.g. "already decided" (another reviewer got there first): show it and refresh, so the row on screen is current.
    onError: (e) => { setError((e as Error).message); qc.invalidateQueries({ queryKey: ["market-requests"] }); },
  });

  const views: { key: typeof view; label: string }[] = [
    ...(canReview ? [{ key: "review" as const, label: T.review }] : []),
    ...(canRequest ? [{ key: "mine" as const, label: T.mine }] : []),
    { key: "history" as const, label: T.history },
  ];

  return (
    <div className="space-y-5">
      <div className="space-y-3">
        <div className="inline-flex rounded-md border bg-background p-0.5 text-sm">
          {views.map((v) => (
            <button key={v.key} onClick={() => setView(v.key)} className={`rounded px-3 py-1.5 font-medium ${view === v.key ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"}`}>{v.label}</button>
          ))}
        </div>
        <div className="flex flex-wrap items-end gap-3" data-testid="market-filters">
          <div className="w-full space-y-1 sm:w-64">
            <Label>{T.stateLabel}</Label>
            <SearchableSelect ariaLabel={T.stateLabel} options={[{ value: "", label: T.allStates }, ...(list?.states ?? []).map((st) => ({ value: st.id, label: st.name }))]} value={stateId} onChange={changeState} placeholder={T.allStates} emptyText={T.noStateResults} />
          </div>
          {showOfficer && (
            <div className="space-y-1">
              <Label>{L.officer}</Label>
              <NativeSelect className="w-52" aria-label={L.officer} value={requesterIds.length === 1 ? requesterIds[0] : ""} onChange={(e) => changeOfficer(e.target.value)}
                options={[{ value: "", label: requesterIds.length > 1 ? `${requesterIds.length} selected` : L.allOfficers }, ...(list?.requesters ?? []).map((r) => ({ value: r.id, label: r.name }))]} />
            </div>
          )}
          <div className="space-y-1">
            <Label>{L.market}</Label>
            <SearchableSelect className="w-60" ariaLabel={L.market} placeholder={L.searchMarket} emptyText={L.noMarkets} value={marketKeys.length === 1 ? marketKeys[0]! : ""} onChange={(v) => setMarketKeys(v ? [v] : [])}
              options={[{ value: "", label: L.allMarkets }, ...(list?.markets ?? []).map((m) => ({ value: m.id, label: m.name }))]} />
          </div>
          {filtered && <Button variant="outline" size="sm" onClick={clearFilters} data-testid="clear-filters">{T.clear}</Button>}
          {list && <p className="pb-2 text-sm text-muted-foreground" data-testid="result-count">{fill(T.count, { n: list.items.length })}</p>}
        </div>
        {(!canRequest || !adding) && error && <p className="text-sm text-destructive">{error}</p>}
        {notice && !adding && <p className="text-sm text-success">{notice}</p>}
        <div className="w-max min-w-full rounded-lg border bg-background">
          <Table stickyHeader externalScroll>
            <TableHeader><TableRow>
              <TableHead className="w-14">{L.serial}</TableHead><ColumnFilterHeader label={L.district} ariaLabel={L.district} options={(list?.districts ?? []).map((d) => ({ value: d.id, label: d.name }))} selected={districtIds} onChange={setDistrictIds} searchable searchPlaceholder={T.searchHere} noMatchText={T.noMatchChoice} allLabel={T.allChoices} /><TableHead>{L.name}</TableHead><TableHead>{L.potential}</TableHead><TableHead>{L.parties}</TableHead><ColumnFilterHeader label={T.requestedBy} ariaLabel={T.requestedBy} options={requesterFilterOptions(list?.requesters ?? [], T.noTerritory)} selected={requesterIds} onChange={setRequesterIds} searchable searchPlaceholder={T.searchHere} noMatchText={T.noMatchChoice} allLabel={T.allChoices} /><TableHead>{T.date}</TableHead><TableHead>{T.status}</TableHead><TableHead>{T.decision}</TableHead>
              {view === "review" && <TableHead className="text-right">{T.action}</TableHead>}
            </TableRow></TableHeader>
            <TableBody>
              {isLoading ? <TableRow><TableCell colSpan={view === "review" ? 10 : 9}><Skeleton className="h-6 w-full" /></TableCell></TableRow>
                : (requests?.length ?? 0) === 0 ? <TableRow><TableCell colSpan={view === "review" ? 10 : 9} className="py-8 text-center text-muted-foreground" data-testid="empty-requests">{filtered ? T.noMatching : T.empty}</TableCell></TableRow>
                  : requests!.map((r, i) => (
                    <TableRow key={r.id}>
                      <TableCell className="tabular-nums text-muted-foreground">{i + 1}</TableCell>
                      <TableCell>{r.districtName ?? dash}</TableCell><TableCell className="font-medium">{r.marketName}</TableCell><TableCell>{r.potential}</TableCell><TableCell>{r.numberOfParties}</TableCell>
                      <RequesterCell territory={r.requesterTerritory} name={r.requesterName} fallback={T.noTerritory} /><TableCell className="whitespace-nowrap">{dateText(r.createdAt)}</TableCell>
                      <TableCell><Badge variant={REQUEST_VARIANT[r.status]}>{T[r.status]}</Badge></TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {r.rmDecidedByName && <div>{fill(T.decidedRm, { name: r.rmDecidedByName, date: dateText(r.rmDecidedAt) })}</div>}
                        {r.adminDecidedByName && <div>{fill(T.decidedAdmin, { name: r.adminDecidedByName, date: dateText(r.adminDecidedAt) })}</div>}
                        {r.rejectionReason && <div className="text-destructive">{fill(T.rejectedBy, { stage: r.rejectionStage, reason: r.rejectionReason })}</div>}
                        {!r.rmDecidedByName && !r.adminDecidedByName && dash}
                      </TableCell>
                      {view === "review" && (
                        <TableCell className="text-right">
                          {(role === Role.REGIONAL_MANAGER ? r.status === "PENDING_RM" : r.status === "PENDING_ADMIN") ? <div className="flex justify-end gap-1">
                            <Button size="sm" variant="outline" disabled={act.isPending} onClick={() => act.mutate({ id: r.id, action: "approve" })}><Check className="h-4 w-4" /> {T.approve}</Button>
                            <Button size="sm" variant="ghost" className="text-destructive" disabled={act.isPending} onClick={() => setRejecting(r)}><X className="h-4 w-4" /> {T.reject}</Button>
                          </div> : <span className="text-muted-foreground">{dash}</span>}
                        </TableCell>
                      )}
                    </TableRow>
                  ))}
            </TableBody>
          </Table>
          {canRequest && <div className="border-t p-2"><Button variant="outline" size="sm" onClick={() => { setNotice(null); setError(null); setAdding(true); }}>{`+ ${T.addMarket}`}</Button></div>}
        </div>
      </div>
      {adding && (
        <Dialog open onOpenChange={(o) => { if (!o && !send.isPending) closeForm(); }}>
          <DialogContent className="max-w-md">
            <DialogHeader><DialogTitle>{T.addMarket}</DialogTitle></DialogHeader>
            <div className="space-y-3">
              <div className="space-y-1.5"><Label>{L.district} *</Label>
                <SearchableSelect ariaLabel={L.district} options={districts.map((d) => ({ value: d.id, label: d.name }))} value={districtId} onChange={setDistrictId}
                  placeholder={T.selectDistrict} emptyText={T.noDistrictResults} disabled={districtsLoading || districtBlocked} />
                {districtBlocked && <p className="text-xs text-destructive">{districtData?.stateName ? fill(T.noDistricts, { state: districtData.stateName }) : T.noState}</p>}
              </div>
              <div className="space-y-1.5"><Label>{L.name} *</Label><Input value={name} maxLength={120} onChange={(e) => setName(e.target.value)} /></div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5"><Label>{L.potential} *</Label>
                  <NativeSelect value={potential} placeholder={T.select} options={POTENTIALS.map((p) => ({ value: p, label: p }))} onChange={(e) => setPotential(e.target.value)} />
                </div>
                <div className="space-y-1.5"><Label>{L.parties} *</Label>
                  <Input type="number" min={1} step={1} inputMode="numeric" value={parties} onChange={(e) => setParties(e.target.value)} />
                </div>
              </div>
              {error && <p className="text-sm text-destructive">{error}</p>}
            </div>
            <DialogFooter>
              <Button variant="outline" disabled={send.isPending} onClick={closeForm}>{T.cancel}</Button>
              <Button disabled={send.isPending || districtsLoading || districtBlocked} onClick={submit}>{L.send}</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
      {rejecting && <RejectDialog request={rejecting} pending={act.isPending} error={error} onCancel={() => setRejecting(null)} onConfirm={(reason) => act.mutate({ id: rejecting.id, action: "reject", reason })} />}
    </div>
  );
}

function RejectDialog({ request, pending, error, onCancel, onConfirm }: { request: MarketRequest; pending: boolean; error: string | null; onCancel: () => void; onConfirm: (reason: string) => void }) {
  const [reason, setReason] = useState("");
  const T = useLabels({ title: "party_planning.common.reject_title", reason: "party_planning.common.reason", cancel: "party_planning.common.cancel", reject: "party_planning.action.reject" });
  return (
    <Dialog open onOpenChange={(open) => !open && onCancel()}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle>{fill(T.title, { name: request.marketName })}</DialogTitle></DialogHeader>
        <div className="space-y-1.5"><Label>{T.reason} *</Label><Textarea rows={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} /></div>
        {error && <p className="text-sm text-destructive">{error}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={onCancel}>{T.cancel}</Button>
          <Button variant="destructive" disabled={!reason.trim() || pending} onClick={() => onConfirm(reason.trim())}>{T.reject}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
