"use client";

import { useViewState } from "@/features/navigation/history";

import { useMemo, useState } from "react";
import Link from "next/link";
import { LinkPending } from "@/components/layout/link-pending";
import { useRouter } from "next/navigation";
import { Role } from "@prisma/client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { api } from "@/lib/api-client";
import { formatDate } from "@/lib/utils";
import { fillLabel } from "@/lib/label-fill";
import { isAdministrativeRole } from "@/features/accounts/permissions";
import { PageHeader } from "@/components/layout/page-header";
import { TabHelp } from "@/components/layout/tab-help";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { VerifyAppointmentDialog } from "@/features/party-planning/monthly-planning-page";
import { useLabels } from "@/features/party-planning/party-labels";
import type { DealerType } from "@/lib/additional-plan";
import { useRequestTypeLabels } from "./additional-request-name";
import { PlanColumnHeader } from "./plan-column-filter-header";
import { applyPlanFilters, planFilterKeys, planFilterOptions, type PlanFilterKey, type PlanFilters } from "./plan-column-filters";
import { CREATE_STATUSES, SUBMITTED_STATUSES, roleSections } from "./plan-list-ui";
import { PillNavLinks } from "./sales-planning";
import { StatusBadge } from "./status-badge";
import type { additionalRequestOptions, listAdditionalRequests, unverifiedAppointments } from "./additional-plan.server";

type RequestRow = Awaited<ReturnType<typeof listAdditionalRequests>>[number] & { groupName: string | null };
const root = "/api/planning/season-plans/additional";
/** Every Additional Plan wording is editable in Labels (Additional Plan module). */
const LABELS = {
  title: "sales_planning.additional.title", planning: "sales_planning.additional.crumb_planning", crumb: "sales_planning.additional.crumb", subtitle: "sales_planning.additional.subtitle",
  draft: "sales_planning.additional.tab.draft", submitted: "sales_planning.additional.tab.submitted", approved: "sales_planning.additional.tab.approved",
  mine: "sales_planning.additional.section.mine", team: "sales_planning.additional.section.team", all: "sales_planning.additional.section.all",
  season: "sales_planning.additional.col.season", officer: "sales_planning.additional.col.officer", state: "sales_planning.additional.col.state", dealers: "sales_planning.additional.col.dealers",
  dealerType: "sales_planning.additional.col.dealer_type", planType: "sales_planning.additional.col.plan_type", month: "sales_planning.additional.col.month", status: "sales_planning.additional.col.status",
  lastSaved: "sales_planning.additional.col.last_saved", submittedOn: "sales_planning.additional.col.submitted_on", approvedOn: "sales_planning.additional.col.approved_on", open: "sales_planning.additional.col.open",
  seasonFilter: "sales_planning.additional.field.season_filter", openSeasons: "sales_planning.additional.field.open_seasons", closedSeason: "sales_planning.additional.field.closed_season",
  allOfficers: "sales_planning.additional.field.all_officers", noDealer: "sales_planning.additional.field.no_dealer", none: "sales_planning.additional.msg.none",
  loadFailed: "sales_planning.additional.msg.load_failed", retry: "sales_planning.additional.action.retry", openAction: "sales_planning.additional.action.open", create: "sales_planning.additional.action.create",
  unverified: "sales_planning.additional.msg.unverified", verify: "sales_planning.additional.action.verify",
} as const;
const TABS = ["draft", "submitted", "approved"] as const;
export type AdditionalTab = (typeof TABS)[number];
const inTab = (tab: AdditionalTab, status: RequestRow["status"]) => (tab === "approved" ? status === "APPROVED" : (tab === "draft" ? CREATE_STATUSES : SUBMITTED_STATUSES).includes(status));

/** Additional Plan: the caller's requests in the Create New Plan list style, split by status. A request opens on its own page. */
export function AdditionalPlanPage({ role, userId, initialTab = "draft" }: { role: Role; userId: string; initialTab?: AdditionalTab }) {
  const L = useLabels(LABELS);
  const isAdmin = isAdministrativeRole(role);
  const canCreate = role === Role.SALES_OFFICER || role === Role.REGIONAL_MANAGER;
  const [tab, setTab] = useViewState<AdditionalTab>("additional-plan-page.tab", initialTab);
  const [officerFilter, setOfficerFilter] = useViewState("additional-plan-page.officerFilter", "");
  const [season, setSeason] = useViewState("additional-plan-page.season", "");
  const [filters, setFilters] = useViewState<PlanFilters>("additional-plan-page.filters", {});
  const [creating, setCreating] = useState(false);
  const filterKeys = useMemo(() => planFilterKeys(role), [role]);
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["additional-plan", "list"],
    queryFn: async () => (await api.get<Awaited<ReturnType<typeof listAdditionalRequests>>>(root)).map((row): RequestRow => ({ ...row, groupName: row.state })),
  });
  // Open seasons are listed by themselves; the requests of a closed season stay readable by choosing that season.
  const closedSeasons = useMemo(() => [...new Map((data ?? []).filter(row => !row.seasonOpen).map(row => [row.seasonId, row.seasonName] as const))], [data]);
  const closedSeason = closedSeasons.some(([id]) => id === season) ? season : "";
  const all = useMemo(() => (data ?? []).filter(row => (closedSeason ? row.seasonId === closedSeason : row.seasonOpen)), [data, closedSeason]);
  const rows = useMemo(() => applyPlanFilters(all.filter(row => inTab(tab, row.status) && (!officerFilter || row.officerId === officerFilter)), filters, filterKeys), [all, tab, officerFilter, filters, filterKeys]);
  const options = useMemo<Record<PlanFilterKey, { value: string; label: string }[]>>(() => ({ month: planFilterOptions(all, "month"), officer: planFilterOptions(all, "officer"), state: planFilterOptions(all, "state") }), [all]);
  const sections = roleSections(rows, role as "SALES_OFFICER" | "REGIONAL_MANAGER" | "SUPER_ADMIN" | "CUSTOM_ADMIN", userId, { mine: L.mine, team: L.team, admin: L.all });

  function selectTab(next: AdditionalTab) {
    setTab(next);
    // Coming back from a request (or reloading) opens the same tab.
    window.history.replaceState(null, "", `/planning/sales/additional?tab=${next}`);
  }

  return <div className="space-y-5">
    <PageHeader pinned="desktop" title={L.title} subtitle={L.subtitle} crumbs={[{ label: L.planning }, { label: L.title, href: "/planning/sales" }, { label: L.crumb }]} />
    <PillNavLinks additional />
    {isAdmin && <UnverifiedNotice title={L.unverified} action={L.verify} />}
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div role="tablist" className="flex gap-1 border-b">
        {TABS.map(key => <button key={key} role="tab" aria-selected={tab === key} onClick={() => selectTab(key)}
          className={`border-b-2 px-3 py-2 text-sm font-medium transition-colors ${tab === key ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"}`}>
          {L[key]} ({all.filter(row => inTab(key, row.status) && (!officerFilter || row.officerId === officerFilter)).length})
        </button>)}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {closedSeasons.length > 0 && <NativeSelect aria-label={L.seasonFilter} className="w-48" options={[{ value: "", label: L.openSeasons }, ...closedSeasons.map(([value, name]) => ({ value, label: fillLabel(L.closedSeason, { season: name }) }))]} value={closedSeason} onChange={event => { setSeason(event.target.value); setOfficerFilter(""); setFilters({}); }} />}
        {isAdmin && <NativeSelect aria-label={L.officer} className="w-56" options={[{ value: "", label: L.allOfficers }, ...options.officer]} value={officerFilter} onChange={event => setOfficerFilter(event.target.value)} />}
        {canCreate && <Button onClick={() => setCreating(true)}><Plus className="h-4 w-4" /> {L.create}</Button>}
      </div>
    </div>
    <TabHelp k={tab === "draft" ? "tab_help.additional.draft" : tab === "submitted" ? "tab_help.additional.submitted" : "tab_help.additional.approved"} />
    {isError ? <p role="alert" className="text-destructive">{L.loadFailed} <Button variant="link" onClick={() => void refetch()}>{L.retry}</Button></p>
      : <div className="space-y-6">{sections.map(section => <RequestTable key={section.key} title={section.title} rows={section.rows} tab={tab} loading={isLoading} showOfficer={role !== Role.SALES_OFFICER}
        filterKeys={filterKeys} filters={filters} onFilters={setFilters} options={options} L={L} />)}</div>}
    {creating && <CreateRequestDialog onClose={() => setCreating(false)} />}
  </div>;
}

function RequestTable({ title, rows, tab, loading, showOfficer, filterKeys, filters, onFilters, options, L }: {
  title: string; rows: RequestRow[]; tab: AdditionalTab; loading: boolean; showOfficer: boolean; filterKeys: PlanFilterKey[]; filters: PlanFilters; onFilters: (next: PlanFilters) => void;
  options: Record<PlanFilterKey, { value: string; label: string }[]>; L: { [K in keyof typeof LABELS]: string };
}) {
  const T = useRequestTypeLabels();
  const columns = showOfficer ? 11 : 10;
  const dash = <span className="text-muted-foreground">—</span>;
  const date = tab === "approved" ? L.approvedOn : tab === "submitted" ? L.submittedOn : L.lastSaved;
  return <div className="space-y-2">
    <h3 className="text-sm font-semibold">{title}</h3>
    <div className="rounded-lg border bg-background">
      <Table numbered>
        <TableHeader><TableRow>
          <TableHead>{L.dealers}</TableHead>
          <TableHead>{L.dealerType}</TableHead>
          <TableHead>{L.season}</TableHead>
          <TableHead>{L.planType}</TableHead>
          <PlanColumnHeader column="month" label={L.month} keys={filterKeys} options={options.month} filters={filters} onChange={onFilters} />
          {showOfficer && <PlanColumnHeader column="officer" label={L.officer} keys={filterKeys} options={options.officer} filters={filters} onChange={onFilters} />}
          <PlanColumnHeader column="state" label={L.state} keys={filterKeys} options={options.state} filters={filters} onChange={onFilters} />
          <TableHead>{L.status}</TableHead>
          <TableHead>{date}</TableHead>
          <TableHead className="text-right">{L.open}</TableHead>
        </TableRow></TableHeader>
        <TableBody>
          {loading ? <TableRow><TableCell colSpan={columns}><Skeleton className="h-6 w-full" /></TableCell></TableRow>
            : !rows.length ? <TableRow><TableCell colSpan={columns} className="py-8 text-center text-muted-foreground">{L.none}</TableCell></TableRow>
              : rows.map(row => <TableRow key={row.id}>
                <TableCell className="max-w-xs whitespace-normal font-medium">{row.dealers.length ? row.dealers.map(dealer => dealer.name).join(", ") : <span className="font-normal text-muted-foreground">{L.noDealer}</span>}</TableCell>
                <TableCell>{T[row.dealerType]}</TableCell>
                <TableCell>{row.seasonName}</TableCell>
                <TableCell>{T[row.planType]}</TableCell>
                <TableCell>{row.monthName ?? dash}</TableCell>
                {showOfficer && <TableCell>{row.officerName}</TableCell>}
                <TableCell>{row.state ? <Badge variant="secondary">{row.state}</Badge> : dash}</TableCell>
                <TableCell><StatusBadge status={row.status} /></TableCell>
                <TableCell className="text-muted-foreground">{formatDate(tab === "approved" ? row.approvedAt : tab === "submitted" ? row.submittedAt : row.lastSavedAt)}</TableCell>
                <TableCell className="text-right"><Button asChild variant="outline" size="sm"><Link href={`/planning/${row.id}`}>{L.openAction}<LinkPending className="ml-0" /></Link></Button></TableCell>
              </TableRow>)}
        </TableBody>
      </Table>
    </div>
  </div>;
}

const CREATE_LABELS = {
  title: "sales_planning.additional.create.title", dealerType: "sales_planning.additional.create.dealer_type", newHint: "sales_planning.additional.create.new_hint", existingHint: "sales_planning.additional.create.existing_hint",
  season: "sales_planning.additional.create.season", selectSeason: "sales_planning.additional.create.select_season", noSeason: "sales_planning.additional.create.no_season", planType: "sales_planning.additional.create.plan_type",
  month: "sales_planning.additional.create.month", selectMonth: "sales_planning.additional.create.select_month", noMonth: "sales_planning.additional.create.no_month",
  CLOSED: "sales_planning.additional.create.month_closed", NO_PLAN: "sales_planning.additional.create.month_no_plan", NOT_APPROVED: "sales_planning.additional.create.month_not_approved",
  both: "sales_planning.additional.create.both", bothHint: "sales_planning.additional.create.both_hint", bothUnits: "sales_planning.additional.create.both_units",
  cancel: "sales_planning.additional.action.cancel", next: "sales_planning.additional.action.continue", loadFailed: "sales_planning.additional.msg.load_failed",
} as const;

/** Dealer type → Season → Plan type → Month (monthly only). Each question appears once the one before it is answered. */
export function CreateRequestDialog({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const qc = useQueryClient();
  const L = useLabels(CREATE_LABELS);
  const T = useRequestTypeLabels();
  const [dealerType, setDealerType] = useState<DealerType | "">("");
  const [seasonId, setSeasonId] = useState("");
  const [planType, setPlanType] = useState<"SEASONAL" | "MONTHLY" | "">("");
  const [monthId, setMonthId] = useState("");
  const [alsoSeason, setAlsoSeason] = useState(false);
  const { data, isLoading, isError } = useQuery({ queryKey: ["additional-plan", "options"], staleTime: 0, queryFn: () => api.get<Awaited<ReturnType<typeof additionalRequestOptions>>>(`${root}?view=options`) });
  const season = data?.seasons.find(s => s.id === seasonId);
  const available = season?.months.filter(month => month.state === "AVAILABLE") ?? [];
  const ready = !!dealerType && !!season && !!planType && (planType === "SEASONAL" || available.some(month => month.id === monthId));
  const create = useMutation({
    mutationFn: () => api.post<{ planId: string }>(root, { dealerType, seasonId, ...(planType === "MONTHLY" ? { planType: alsoSeason && season?.both ? "BOTH" : planType, seasonMonthId: monthId } : { planType }) }),
    onSuccess: result => { void qc.invalidateQueries({ queryKey: ["additional-plan"] }); router.push(`/planning/${result.planId}`); },
  });
  const choice = <V extends string>(value: V, current: string, onPick: (value: V) => void, label: string, hint?: string) => <button type="button" role="radio" aria-checked={value === current} onClick={() => { create.reset(); onPick(value); }}
    className={`flex-1 rounded-md border p-3 text-left text-sm transition-colors ${value === current ? "border-primary bg-primary/5" : "hover:bg-muted/50"}`}>
    <span className="font-medium">{label}</span>{hint && <span className="mt-0.5 block text-xs text-muted-foreground">{hint}</span>}
  </button>;

  return <Dialog open onOpenChange={open => { if (!open && !create.isPending) onClose(); }}>
    <DialogContent className="max-w-lg">
      <DialogHeader><DialogTitle>{L.title}</DialogTitle></DialogHeader>
      <div className="space-y-4">
        <div className="space-y-1.5">
          <Label>{L.dealerType}</Label>
          <div role="radiogroup" aria-label={L.dealerType} className="flex gap-2">
            {choice<DealerType>("NEW", dealerType, setDealerType, T.NEW, L.newHint)}
            {choice<DealerType>("EXISTING", dealerType, setDealerType, T.EXISTING, L.existingHint)}
          </div>
        </div>
        {dealerType && <div className="space-y-1.5">
          <Label>{L.season}</Label>
          {isError ? <p role="alert" className="text-sm text-destructive">{L.loadFailed}</p> : !isLoading && !data?.seasons.length ? <p role="status" className="text-sm text-muted-foreground">{L.noSeason}</p>
            : <NativeSelect aria-label={L.season} placeholder={L.selectSeason} disabled={isLoading} options={(data?.seasons ?? []).map(s => ({ value: s.id, label: s.name }))} value={seasonId}
              onChange={event => { create.reset(); setSeasonId(event.target.value); setMonthId(""); }} />}
        </div>}
        {dealerType && season && <div className="space-y-1.5">
          <Label>{L.planType}</Label>
          <div role="radiogroup" aria-label={L.planType} className="flex gap-2">
            {choice<"SEASONAL" | "MONTHLY">("SEASONAL", planType, setPlanType, T.SEASONAL)}
            {choice<"SEASONAL" | "MONTHLY">("MONTHLY", planType, setPlanType, T.MONTHLY)}
          </div>
        </div>}
        {dealerType && season && planType === "MONTHLY" && <div className="space-y-1.5">
          <Label>{L.month}</Label>
          {available.length ? <NativeSelect aria-label={L.month} placeholder={L.selectMonth} options={available.map(month => ({ value: month.id, label: month.name }))} value={monthId} onChange={event => { create.reset(); setMonthId(event.target.value); }} />
            : <div role="status" className="space-y-1 rounded-md border border-warning/40 bg-warning/10 p-3 text-sm">
              <p>{fillLabel(L.noMonth, { season: season.name })}</p>
              <ul className="list-disc pl-5 text-xs text-muted-foreground">{season.months.map(month => month.state !== "AVAILABLE" && <li key={month.id}>{fillLabel(L[month.state], { month: month.name })}</li>)}</ul>
            </div>}
          {available.length > 0 && <label className={`flex items-start gap-2 pt-1 text-sm ${season.both ? "cursor-pointer" : "text-muted-foreground"}`}>
            <input type="checkbox" className="mt-0.5 h-4 w-4" disabled={!season.both} checked={alsoSeason && season.both} onChange={event => { create.reset(); setAlsoSeason(event.target.checked); }} />
            <span>{L.both}<span className="block text-xs text-muted-foreground">{season.both ? L.bothHint : L.bothUnits}</span></span>
          </label>}
        </div>}
        {create.error && <p role="alert" className="text-sm text-destructive">{(create.error as Error).message}</p>}
      </div>
      <DialogFooter>
        <Button variant="outline" onClick={onClose} disabled={create.isPending}>{L.cancel}</Button>
        <Button disabled={!ready || create.isPending} onClick={() => create.mutate()}>{L.next}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}

/** Administrators: appointments made before completion was recorded. Verifying one makes the dealer selectable as a new dealer. */
function UnverifiedNotice({ title, action }: { title: string; action: string }) {
  const [verificationId, setVerificationId] = useState<string | null>(null);
  const { data, refetch } = useQuery({ queryKey: ["additional-plan", "unverified"], queryFn: () => api.get<Awaited<ReturnType<typeof unverifiedAppointments>>>(`${root}?view=unverified`) });
  if (!data?.length) return null;
  return <details className="rounded-lg border bg-background p-3">
    <summary className="cursor-pointer text-sm font-medium">{fillLabel(title, { count: data.length })}</summary>
    <ul className="mt-2 max-h-72 space-y-2 overflow-auto">{data.map(dealer => <li key={dealer.id} className="flex items-center justify-between gap-2 text-sm">
      <span>{dealer.name}{dealer.officerName && <span className="text-muted-foreground"> · {dealer.officerName}</span>}</span>
      <Button variant="outline" size="sm" onClick={() => setVerificationId(dealer.appointmentId)}>{action}</Button>
    </li>)}</ul>
    {verificationId && <VerifyAppointmentDialog id={verificationId} onClose={() => setVerificationId(null)} onSaved={() => { setVerificationId(null); void refetch(); }} />}
  </details>;
}
