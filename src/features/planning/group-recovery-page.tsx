"use client";

import { useRef } from "react";
import { useViewState } from "@/features/navigation/history";
import { createPortal } from "react-dom";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { NativeSelect } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { LoadingStatus, SkeletonReveal, TableSkeleton } from "@/components/layout/page-skeletons";
import { StaleRegion, StaleStatus, useShownSelection } from "@/components/layout/stale-data";
import { useLabelResolver } from "@/features/labels/label-ui";
import { fillLabel } from "@/lib/label-fill";
import { api } from "@/lib/api-client";
import { ReportFilterDialog } from "./report-filter-dialog";
import type { ReportPeriodQuery } from "./report-period-picker-values";
import { StatusFilter, OfficersBadge, BUCKET_KEY, type StatusBucket } from "./group-plan-page";
import type { getGroupRecoveryReport } from "./group-recovery-report.server";
import type { RecoveryOfficerRow } from "./group-recovery.server";
import { TerritoryRecoverySummary, TerritoryRecoveryTable } from "./territory-recovery-table";
import { liftedField, type RecoveryFilters } from "./territory-filter-state";

type GroupRecoveryData = Awaited<ReturnType<typeof getGroupRecoveryReport>>;
type View = "month" | "week";
type DetailView = View | "season";
const defaultBuckets: StatusBucket[] = ["approved", "submitted", "draft"];
const monthOptions = (months: GroupRecoveryData["months"]) => months.map(month => ({
  value: month.id,
  label: `${month.name}${month.status === "CLOSED" ? " · Closed" : ""}`,
}));

export function GroupRecovery({ optionsLoading = false, stateIds = [], stateLabel = "", periodCaption = "", officerLabel = "", periodQuery, toolbarTarget, groupId, seasonId, officerId = "", showUnplanned = false, filters, setFilters }: {
  /** The season list is still loading (so no season is chosen yet). */
  optionsLoading?: boolean;
  stateIds?: string[];
  /** Captions for the selection being loaded ("Showing … · Loading …"). */
  stateLabel?: string;
  periodCaption?: string;
  officerLabel?: string;
  periodQuery: ReportPeriodQuery;
  toolbarTarget: HTMLElement | null;
  groupId: string;
  seasonId: string;
  officerId?: string;
  showUnplanned?: boolean;
  /** Owned by the Territory Plan page so they survive the Sales ↔ Recovery flip. */
  filters: RecoveryFilters;
  setFilters: React.Dispatch<React.SetStateAction<RecoveryFilters>>;
}) {
  const periodKey = JSON.stringify(periodQuery);
  const [monthSelection, setMonthSelection] = liftedField(filters, setFilters, "monthSelection");
  const month = periodQuery.view === "month" ? periodQuery.fromMonth : monthSelection.scope === periodKey ? monthSelection.id : "";
  const [view, setView] = liftedField(filters, setFilters, "view");
  const [weekNo, setWeekNo] = liftedField(filters, setFilters, "weekNo");
  const [buckets, setBuckets] = liftedField(filters, setFilters, "buckets");
  const [includeUnplanned, setIncludeUnplanned] = liftedField(filters, setFilters, "includeUnplanned");
  const [drawer, setDrawer] = useViewState<{ officerId: string; bucket: string; scope: string } | null>("group-recovery.officer", null, "panel");
  const trigger = useRef<HTMLButtonElement | null>(null);
  const label = useLabelResolver();
  const weekName = (n: number) => fillLabel(label("territory.view.weekNumber"), { n });
  const planNames = [...buckets.map(b => label(BUCKET_KEY[b])), ...(includeUnplanned ? [label("territory.filter.unplanned")] : [])].join(", ");

  const bucketsKey = [...buckets].sort().join(",");
  const rangeFrom = periodQuery.calendarFrom || (periodQuery.view === "range" ? periodQuery.fromMonth : "");
  const rangeTo = periodQuery.calendarTo || (periodQuery.view === "range" ? periodQuery.toMonth : "");
  const canShowSeason = periodQuery.view === "total" && !periodQuery.financialYear && !rangeFrom;
  const wholeSeason = canShowSeason && !month && view === "month";
  const params = new URLSearchParams({
    states: stateIds.join(","), seasonId, month, buckets: bucketsKey, unplanned: String(includeUnplanned), officerId,
    wholeSeason: String(wholeSeason), weekly: String(view === "week"),
    ...(periodQuery.financialYear ? { financialYear: periodQuery.financialYear } : {}),
    ...(rangeFrom ? { calendarFrom: rangeFrom, calendarTo: rangeTo } : {}),
  }).toString();
  const { data, isLoading, isFetching, isError, isPlaceholderData, refetch } = useQuery({
    queryKey: ["group-recovery", groupId, params],
    queryFn: () => api.get<GroupRecoveryData>(`/api/planning/groups/${groupId}/recovery?${params}`),
    enabled: !!seasonId,
    placeholderData: keepPreviousData,
  });
  // The previous summary stays (dimmed, inert) while a new month or officer loads, labelled with its own selection.
  const settled = !!data && !isPlaceholderData;
  const requestedPeriod = wholeSeason ? "Whole Season"
    : (month && data ? monthOptions(data.months).find(option => option.value === month)?.label : undefined) ?? periodCaption;
  const requestedSelection = [stateLabel, officerLabel, requestedPeriod].filter(Boolean).join(" · ");
  const shownSelection = useShownSelection(requestedSelection, settled);
  const shapeKey = `${view}|${wholeSeason}`;
  const shownShape = useShownSelection(shapeKey, settled);
  const keepPrevious = isPlaceholderData && shownShape === shapeKey;

  if (!seasonId) return optionsLoading ? <RecoveryTableLoading label="Loading territory recovery…" />
    : <p className="rounded-md border border-dashed bg-muted/20 p-4 text-sm text-muted-foreground">Choose a season to view Territory Recovery.</p>;
  if (isError && !data) return <p role="alert" className="text-sm">Unable to load Territory Recovery. <button type="button" className="text-primary underline" onClick={() => void refetch()}>Try again</button></p>;
  if (isLoading || !data) return <RecoveryTableLoading label={`Loading recovery · ${requestedSelection}…`} />;

  const months = monthOptions(data.months);
  const extraCount = Number(bucketsKey !== "approved,draft,submitted") + Number(includeUnplanned) + Number(!!month && canShowSeason);
  const resetFilters = () => {
    setBuckets(defaultBuckets);
    setIncludeUnplanned(false);
    setMonthSelection({ scope: periodKey, id: "" });
  };
  const toolbar = <>
    <ReportFilterDialog title={label("territory.action.moreFilters")} count={extraCount} onReset={resetFilters}>
      <StatusFilter compact buckets={buckets} onToggle={bucket => {
        const next = buckets.includes(bucket) ? buckets.filter(item => item !== bucket) : [...buckets, bucket];
        if (next.length || includeUnplanned) setBuckets(next);
      }} unplanned={showUnplanned ? {
        checked: includeUnplanned,
        onToggle: () => {
          if (includeUnplanned && !buckets.length) setBuckets(["approved"]);
          setIncludeUnplanned(!includeUnplanned);
        },
        title: "Recovery actuals for dealers without an approved seasonal plan",
      } : undefined} />
      {periodQuery.view !== "month" && <label className="block space-y-1 text-sm">
        <span>{label("territory.filter.recoveryMonth")}</span>
        <NativeSelect value={wholeSeason ? "" : data.seasonMonthId}
          options={canShowSeason && view === "month" ? [{ value: "", label: "Whole Season" }, ...months] : months}
          onChange={event => setMonthSelection({ scope: periodKey, id: event.target.value })} />
      </label>}
    </ReportFilterDialog>
    <details className="relative">
      <summary className="cursor-pointer rounded-md border bg-background px-3 py-2 text-sm">{label("territory.action.display")}</summary>
      <div className="absolute right-0 z-30 mt-1 w-48 space-y-3 rounded-md border bg-background p-3 shadow-lg">
        <label className="block space-y-1 text-sm">
          <span>{label("territory.filter.recoveryView")}</span>
          <NativeSelect value={view} onChange={event => setView(event.target.value as View)}
            options={[{ value: "month", label: label("territory.view.month") }, { value: "week", label: label("territory.view.week") }]} />
        </label>
        {view === "week" && <NativeSelect aria-label="Recovery week" value={String(weekNo)}
          options={Array.from({ length: data.weekCount }, (_, i) => ({ value: String(i + 1), label: weekName(i + 1) }))}
          onChange={event => setWeekNo(Number(event.target.value))} />}
      </div>
    </details>
  </>;
  const scope = `${params}&weekNo=${weekNo}`;
  const selectedOfficer = drawer?.scope === scope ? data.rows.find(row => row.officerId === drawer.officerId && row.bucket === drawer.bucket) : undefined;
  const officers = data.rows.map(row => ({
    key: `${row.officerId}:${row.bucket}`,
    dealers: row.dealers,
    name: <button type="button" aria-haspopup="dialog" className="inline-flex items-center gap-1 text-left text-primary hover:underline" onClick={event => {
      trigger.current = event.currentTarget;
      setDrawer({ officerId: row.officerId, bucket: row.bucket, scope });
    }}>
      {row.officerName} <ChevronRight className="h-3.5 w-3.5 shrink-0" />
      {row.bucket !== "season" && <span className="ml-1 text-[10px] font-normal text-muted-foreground">
        {row.bucket === "unplanned" ? label("territory.filter.unplanned") : label(BUCKET_KEY[row.bucket])}
      </span>}
    </button>,
  }));

  return <div className="phone-flow space-y-3">
    {toolbarTarget ? createPortal(toolbar, toolbarTarget) : <div className="flex flex-wrap gap-2">{toolbar}</div>}
    <div className="phone-menu-row-low flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      <OfficersBadge officers={data.officers} />
      <span>{data.seasonName} · {data.monthName}{view === "week" && ` · ${weekName(weekNo)}`} · {planNames}</span>
      {extraCount > 0 && <button type="button" className="text-primary underline" onClick={resetFilters}>{label("territory.action.resetFilters")}</button>}
      {isFetching && !isPlaceholderData && <span>Updating…</span>}
    </div>
    {isPlaceholderData && (keepPrevious ? <StaleStatus shown={shownSelection} requested={requestedSelection} />
      : <LoadingStatus>Loading recovery · {requestedSelection}…</LoadingStatus>)}
    {isError && <p role="alert" className="text-sm text-destructive">Couldn’t update recovery. <button type="button" className="underline" onClick={() => void refetch()}>Try again</button></p>}
    {isPlaceholderData && !keepPrevious ? <RecoveryTableLoading /> : <StaleRegion stale={isPlaceholderData} className="phone-flow">{officers.length ? (
      <div className="phone-flow-table overflow-auto rounded-lg border bg-background">
        <TerritoryRecoverySummary officers={officers} weekCount={data.weekCount}
          seasonal={data.wholeSeason} weekNo={view === "week" ? weekNo : undefined} />
      </div>
    ) : <div className="rounded-lg border bg-background p-10 text-center text-sm text-muted-foreground">No recovery data for the selected period and filters.</div>}</StaleRegion>}
    {selectedOfficer && <OfficerRecoveryDrawer
      groupId={groupId} row={selectedOfficer} params={params} report={data} initialView={view} initialWeek={weekNo}
      filterLabel={planNames} onClose={() => setDrawer(null)} onRestoreFocus={() => trigger.current?.focus()}
    />}
  </div>;
}

/** Territory Recovery outline: officer rows with outstanding / due / recovery columns. */
function RecoveryTableLoading({ label }: { label?: string }) {
  return (
    <div className="space-y-2" aria-busy="true">
      {label && <LoadingStatus>{label}</LoadingStatus>}
      <SkeletonReveal>
        <TableSkeleton rows={6} columns={[
          { label: "Sales Officer", width: "w-32" }, { label: "Current Outstanding", width: "w-20", numeric: true },
          { label: "Outstanding Till Date", width: "w-20", numeric: true }, { label: "Overdue", width: "w-20", numeric: true },
          { label: "Due", width: "w-20", numeric: true }, { label: "Recovery", width: "w-20", numeric: true },
        ]} />
      </SkeletonReveal>
    </div>
  );
}

function OfficerRecoveryDrawer({ groupId, row, params, report, initialView, initialWeek, filterLabel, onClose, onRestoreFocus }: {
  groupId: string;
  row: RecoveryOfficerRow;
  params: string;
  report: GroupRecoveryData;
  initialView: View;
  initialWeek: number;
  filterLabel: string;
  onClose: () => void;
  onRestoreFocus: () => void;
}) {
  const label = useLabelResolver();
  const [view, setView] = useViewState<DetailView>("group-recovery.officerView", report.wholeSeason ? "season" : initialView);
  const [month, setMonth] = useViewState("group-recovery.officerMonth", report.seasonMonthId || report.defaultDetailMonthId);
  const [weekNo, setWeekNo] = useViewState("group-recovery.officerWeek", initialWeek);
  const query = new URLSearchParams(params);
  query.set("officerId", row.officerId);
  query.set("month", month);
  query.set("wholeSeason", String(view === "season"));
  query.set("weekly", String(view === "week"));
  query.set("payments", "true");
  const detailParams = query.toString();
  const { data, isError, refetch } = useQuery({
    queryKey: ["group-recovery", groupId, detailParams],
    queryFn: () => api.get<GroupRecoveryData>(`/api/planning/groups/${groupId}/recovery?${detailParams}`),
  });
  const dealers = data?.rows.filter(item => item.officerId === row.officerId && (row.bucket === "season" || item.bucket === row.bucket))
    .flatMap(item => item.dealers) ?? [];
  const modeOptions: { value: DetailView; label: string }[] = [
    ...(report.wholeSeason ? [{ value: "season" as const, label: "Whole Season" }] : []),
    { value: "month", label: label("territory.view.month") },
    { value: "week", label: label("territory.view.week") },
  ];

  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent className="bottom-0 left-auto right-0 top-0 flex w-full max-w-none translate-x-0 translate-y-0 flex-col gap-0 rounded-none p-0 sm:w-[95vw] sm:rounded-none"
      onCloseAutoFocus={event => { event.preventDefault(); onRestoreFocus(); }}>
      <header className="shrink-0 space-y-2 border-b p-4 pr-12">
        <DialogTitle>{row.officerName}</DialogTitle>
        <DialogDescription>{report.seasonName} · {filterLabel}</DialogDescription>
        <div className="flex flex-wrap items-end gap-2">
          <div role="group" aria-label="Recovery detail view" className="flex flex-wrap gap-1">
            {modeOptions.map(option => <Button key={option.value} size="sm" variant={view === option.value ? "default" : "outline"}
              type="button" aria-pressed={view === option.value} onClick={() => setView(option.value)}>{option.label}</Button>)}
          </div>
          {view !== "season" && <NativeSelect aria-label={label("territory.filter.recoveryMonth")} className="h-9 w-auto"
            options={monthOptions(report.months)} value={month} onChange={event => setMonth(event.target.value)} />}
          {view === "week" && <div role="group" aria-label="Recovery week" className="flex flex-wrap gap-1">
            {Array.from({ length: report.weekCount }, (_, i) => i + 1).map(week =>
              <Button key={week} type="button" size="sm" variant={weekNo === week ? "default" : "outline"} aria-pressed={weekNo === week}
                onClick={() => setWeekNo(week)}>{fillLabel(label("territory.view.weekNumber"), { n: week })}</Button>,
            )}
          </div>}
        </div>
        {view === "season" && <p className="text-xs text-muted-foreground">Plans, collections and SR/CN cover the season, including closed months. Outstanding, due and overdue use each dealer’s latest available balance.</p>}
      </header>
      <div className="min-h-0 flex-1 overflow-auto">
        {isError ? <p role="alert" className="p-4 text-sm text-destructive">Unable to load this officer’s recovery data. <button type="button" className="underline" onClick={() => void refetch()}>Try again</button></p>
          : !data ? <div className="p-4"><Skeleton className="h-64 w-full" /></div>
          : dealers.length ? <TerritoryRecoveryTable dealers={dealers} seasonal={data.wholeSeason}
            weekNo={view === "week" ? weekNo : undefined} throughDate={data.paymentThrough} /> : <p className="p-4 text-sm text-muted-foreground">No dealer recovery data for this officer and period.</p>}
      </div>
    </DialogContent>
  </Dialog>;
}
