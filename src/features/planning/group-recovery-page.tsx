"use client";

import { DealerOrder } from "@/features/dealers/dealer-table-ui";
import { DealerName } from "@/features/dealers/dealer-name-ui";
import { useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { ReportFilterDialog } from "./report-filter-dialog";
import type { ReportPeriodQuery } from "./report-period-picker-values";
import { useQuery, keepPreviousData } from "@tanstack/react-query";
import { ChevronRight, X } from "lucide-react";
import { api } from "@/lib/api-client";
import { cn, formatCurrency } from "@/lib/utils";
import { NativeSelect } from "@/components/ui/select";
import { useLabelResolver } from "@/features/labels/label-ui";
import type { LabelKey } from "@/features/labels/labels";
import { fillLabel } from "@/lib/label-fill";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  recoveryMonthTotals, recoveryWeekTotals, weekTillDate, weekAll, storedMonth, storedWeek,
  type RecoveryCalcDealer, type RecoveryMonthTotals, type RecoveryWeekTotals,
} from "@/features/recovery/recovery-calc";
import {
  StatusFilter, OfficersBadge, BUCKET_KEY,
  type StatusBucket, type GroupOfficerBreakdown,
} from "./group-plan-page";

/* --------------------------------- Types ---------------------------------- */

interface TerritoryDealer extends RecoveryCalcDealer { dealerName: string }
interface RecoveryOfficerRow { officerId: string; officerName: string; bucket: StatusBucket | "unplanned"; status: string; recoveryPlanId: string; dealers: TerritoryDealer[] }
interface GroupRecoveryData {
  groupName: string; seasonName: string; monthName: string; seasonMonthId: string; weekCount: number;
  months: { id: string; name: string; order: number }[];
  filter: { buckets: StatusBucket[]; seasonMonthId: string };
  officers: GroupOfficerBreakdown;
  rows: RecoveryOfficerRow[];
}

type RView = "month" | "week";
const money = (n: number) => formatCurrency(n);
const pct = (n: number) => `${Math.round(n * 100)}%`;

/* Column configs — reused for the table header/footer AND the drawer. Values come ONLY from the shared
 * recovery-calc, so a dealer's numbers and the officer total are the same math the Recovery table uses. */
interface Col<T> { label: string; labelKey: LabelKey; total: (t: T) => number; dealer: (d: TerritoryDealer) => number; pct?: boolean }

const MONTH_COLS: Col<RecoveryMonthTotals>[] = [
  { label: "Current Outstanding", labelKey: "territory.recovery.currentOutstanding", total: (t) => t.outstanding, dealer: (d) => d.outstanding },
  { label: "Outstanding Till Date", labelKey: "territory.recovery.outstandingTillDate", total: (t) => t.outstandingTillDate, dealer: (d) => d.outstandingTillDate },
  { label: "Overdue", labelKey: "territory.recovery.overdue", total: (t) => t.overdue, dealer: (d) => d.overdue },
  { label: "Due", labelKey: "territory.recovery.due", total: (t) => t.due, dealer: (d) => d.due },
  { label: "Recovery Plan", labelKey: "territory.recovery.recoveryPlan", total: (t) => t.recoveryPlan, dealer: (d) => d.monthRecoveryPlan },
  { label: "Running O/S Bills", labelKey: "territory.recovery.runningOsBills", total: (t) => t.runningOs, dealer: (d) => d.running },
  { label: "Running O/S Till Date", labelKey: "territory.recovery.runningOsTillDate", total: (t) => t.runningOsTillDate, dealer: (d) => d.runningTillDate },
  { label: "Running Recovery Plan", labelKey: "territory.recovery.runningRecoveryPlan", total: (t) => t.runningRecoveryPlan, dealer: (d) => d.monthRunningRecovery },
  { label: "Recovery %", labelKey: "territory.recovery.recoveryPct", total: (t) => t.recoveryPct, dealer: (d) => (d.running > 0 ? d.monthRunningRecovery / d.running : 0), pct: true },
  { label: "SR/CR", labelKey: "territory.recovery.srCr", total: (t) => t.srCr, dealer: (d) => d.srCr },
  { label: "Live Recovery", labelKey: "territory.recovery.liveRecovery", total: (t) => t.liveRecovery, dealer: (d) => d.liveRecovery },
  { label: "Actual Running Recovery", labelKey: "territory.recovery.actualRunningRecovery", total: (t) => t.actualRunningRecovery, dealer: (d) => d.actualRunningRecovery },
  { label: "Month Total", labelKey: "territory.recovery.monthTotal", total: (t) => t.monthTotal, dealer: (d) => d.monthRecoveryPlan + d.monthRunningRecovery },
];

const weekCols = (weekNo: number, weekCount: number): Col<RecoveryWeekTotals>[] => [
  { label: "Outstanding", labelKey: "territory.recovery.outstanding", total: (t) => t.outstanding, dealer: (d) => d.outstanding },
  { label: "Overdue", labelKey: "territory.recovery.overdue", total: (t) => t.overdue, dealer: (d) => d.overdue },
  { label: "Due (this week)", labelKey: "territory.recovery.dueThisWeek", total: (t) => t.due, dealer: (d) => d.dueByWeek?.[weekNo] ?? 0 },
  { label: "Recovery Plan", labelKey: "territory.recovery.recoveryPlan", total: (t) => t.recoveryPlan, dealer: (d) => storedWeek(d, weekNo).plan },
  { label: "Running Month Plan", labelKey: "territory.recovery.runningMonthPlan", total: (t) => t.runningMonthPlan, dealer: (d) => d.monthRunningRecovery },
  { label: "Weekly Plan Till Date", labelKey: "territory.recovery.weeklyPlanTillDate", total: (t) => t.weeklyPlanTillDate, dealer: (d) => weekTillDate(d, weekNo, storedWeek) },
  { label: "Running Plan This Week", labelKey: "territory.recovery.runningPlanThisWeek", total: (t) => t.runningPlanThisWeek, dealer: (d) => storedWeek(d, weekNo).running },
  { label: "Week Total", labelKey: "territory.recovery.weekTotal", total: (t) => t.weekTotal, dealer: (d) => storedWeek(d, weekNo).plan + storedWeek(d, weekNo).running },
  { label: "Diff", labelKey: "territory.recovery.diff", total: (t) => t.diff, dealer: (d) => d.monthRecoveryPlan + d.monthRunningRecovery - weekAll(d, weekCount, storedWeek) },
];

/* ------------------------------- Component -------------------------------- */

/**
 * Territory Recovery — READ-ONLY. One row per Sales Officer = the aggregate of that officer's dealers,
 * for the selected Season → Month, view (Month/Week) and Plan-Status buckets. The per-officer and grand
 * totals are computed by the SHARED recovery-calc (same math as the per-officer Recovery table); the
 * drawer shows the same dealers un-aggregated, so its numbers always equal the row.
 */
export function GroupRecovery({ stateIds = [], periodQuery, toolbarTarget, groupId, seasonId, officerId = "", showUnplanned = false }: { stateIds?: string[]; periodQuery: ReportPeriodQuery; toolbarTarget: HTMLElement | null; groupId: string; seasonId: string; officerId?: string; showUnplanned?: boolean }) {
  const periodKey = JSON.stringify(periodQuery);
  const [monthSelection, setMonthSelection] = useState({scope:"",id:""});
  const month = periodQuery.view === "month" ? periodQuery.fromMonth : monthSelection.scope === periodKey ? monthSelection.id : "";
  const [view, setView] = useState<RView>("month");
  const [weekNo, setWeekNo] = useState(1);
  const [buckets, setBuckets] = useState<StatusBucket[]>(["approved", "submitted", "draft"]);
  const [includeUnplanned, setIncludeUnplanned] = useState(false);
  const [drawer, setDrawer] = useState<RecoveryOfficerRow | null>(null);
  const label = useLabelResolver();
  const weekName = (n: number) => fillLabel(label("territory.view.weekNumber"), { n });
  const planNames = () => [...buckets.map((b) => label(BUCKET_KEY[b])), ...(includeUnplanned ? [label("territory.filter.unplanned")] : [])].join(", ");

  const bucketsKey = [...buckets].sort().join(",");
  const rangeFrom = periodQuery.calendarFrom || (periodQuery.view === "range" ? periodQuery.fromMonth : "");
  const rangeTo = periodQuery.calendarTo || (periodQuery.view === "range" ? periodQuery.toMonth : "");
  const params = new URLSearchParams({states:stateIds.join(","),seasonId,month,buckets:bucketsKey,unplanned:String(includeUnplanned),officerId,
    ...(periodQuery.financialYear ? {financialYear:periodQuery.financialYear} : {}),
    ...(rangeFrom ? {calendarFrom:rangeFrom,calendarTo:rangeTo} : {}),
  });
  const { data, isLoading, isFetching, isError, isPlaceholderData, refetch } = useQuery<GroupRecoveryData>({
    queryKey: ["group-recovery", groupId, params.toString()],
    queryFn: () => api.get(`/api/planning/groups/${groupId}/recovery?${params}`),
    enabled: !!seasonId,
    placeholderData: keepPreviousData,
  });

  const months = data?.months ?? [];
  const monthValue = months.some(row => row.id === month) ? month : data?.seasonMonthId || "";
  const weekCount = data?.weekCount ?? 4;

  const toggleBucket = (b: StatusBucket) =>
    setBuckets((prev) => {
      const next = prev.includes(b) ? prev.filter((x) => x !== b) : [...prev, b];
      return next.length || includeUnplanned ? next : prev;
    });

  // Grand total across every included officer's dealers — one shared-calc pass over all dealers.
  const allDealers = useMemo(() => (data?.rows ?? []).flatMap((r) => r.dealers), [data?.rows]);
  const grandMonth = useMemo(() => recoveryMonthTotals(allDealers, storedMonth, "ratioOfSums"), [allDealers]);
  const grandWeek = useMemo(() => recoveryWeekTotals(allDealers, storedWeek, weekNo, weekCount), [allDealers, weekNo, weekCount]);

  if (!seasonId) return <p className="rounded-md border border-dashed bg-muted/20 p-4 text-sm text-muted-foreground">Choose a season to view Territory Recovery.</p>;
  if (isError && !data) return <p role="alert" className="text-sm">Unable to load Territory Recovery. <button type="button" className="text-primary underline" onClick={()=>void refetch()}>Try again</button></p>;
  if (isLoading || !data) return <Skeleton className="h-64 w-full" />;

  const cols: Col<RecoveryMonthTotals>[] | Col<RecoveryWeekTotals>[] = view === "month" ? MONTH_COLS : weekCols(weekNo, weekCount);

  const extraCount = Number(bucketsKey !== "approved,draft,submitted") + Number(includeUnplanned);
  const resetFilters = () => { setBuckets(["approved","submitted","draft"]); setIncludeUnplanned(false); };
  const toolbar = <>
    <ReportFilterDialog title={label("territory.action.moreFilters")} count={extraCount} onReset={resetFilters}>
      <StatusFilter compact buckets={buckets} onToggle={toggleBucket} unplanned={showUnplanned ? {
        checked: includeUnplanned,
        onToggle: () => {if (includeUnplanned && !buckets.length) setBuckets(["approved"]);setIncludeUnplanned(!includeUnplanned);},
        title: "Recovery actuals for dealers without an approved seasonal plan",
      } : undefined}/>
      {periodQuery.view !== "month" && <label className="block space-y-1 text-sm"><span>{label("territory.filter.recoveryMonth")}</span><NativeSelect aria-label={label("territory.filter.recoveryMonth")} options={months.map(m=>({value:m.id,label:m.name}))} value={monthValue} onChange={event=>setMonthSelection({scope:periodKey,id:event.target.value})}/></label>}
      <p className="text-xs text-muted-foreground">Recovery shows one month at a time, so outstanding balances are counted once.</p>
    </ReportFilterDialog>
    <details className="relative"><summary className="cursor-pointer rounded-md border bg-background px-3 py-2 text-sm">{label("territory.action.display")}</summary><div className="absolute right-0 z-30 mt-1 w-48 space-y-3 rounded-md border bg-background p-3 shadow-lg">
      <label className="block space-y-1 text-sm"><span>{label("territory.filter.recoveryView")}</span><NativeSelect aria-label={label("territory.filter.recoveryView")} value={view} onChange={event=>setView(event.target.value as RView)} options={[{value:"month",label:label("territory.view.month")},{value:"week",label:label("territory.view.week")}]}/></label>
      {view === "week" && <NativeSelect aria-label="Recovery week" options={Array.from({length:weekCount},(_,i)=>({value:String(i+1),label:weekName(i+1)}))} value={String(weekNo)} onChange={event=>setWeekNo(Number(event.target.value))}/>}
    </div></details>
  </>;
  return (
    <div className="space-y-3">
      {toolbarTarget ? createPortal(toolbar,toolbarTarget) : <div className="flex flex-wrap gap-2">{toolbar}</div>}
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <OfficersBadge officers={data.officers}/><span>{data.monthName} · {view === "week" ? weekName(weekNo) : label("territory.view.month")} · {planNames()}</span>
        {extraCount>0&&<button className="text-primary underline" onClick={resetFilters}>{label("territory.action.resetFilters")}</button>}
        {isFetching&&<span role="status">updating…</span>}
      </div>
      {isError&&<p role="alert" className="text-sm text-destructive">Couldn’t update recovery. <button className="underline" onClick={()=>void refetch()}>Try again</button></p>}
      {isPlaceholderData ? <Skeleton className="h-64 w-full"/> : <>
      {data.rows.length === 0 ? (
        <div className="rounded-lg border bg-background p-10 text-center text-sm text-muted-foreground">No recovery plans for this group, month and selected states.</div>
      ) : (
        <div className="overflow-auto rounded-lg border bg-background">
          <Table stickyFirstColumn>
            <TableHeader>
              <TableRow>
                <TableHead className="min-w-[180px]">{label("territory.recovery.salesOfficer")}</TableHead>
                {cols.map((c) => <TableHead key={c.label} className="text-right">{label(c.labelKey)}</TableHead>)}
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.rows.map((r) => {
                const t = view === "month"
                  ? recoveryMonthTotals(r.dealers, storedMonth, "ratioOfSums")
                  : recoveryWeekTotals(r.dealers, storedWeek, weekNo, weekCount);
                return (
                  <TableRow key={`${r.officerId}:${r.bucket}`}>
                    <TableCell className="font-medium">
                      <button className="inline-flex items-center gap-1 text-left text-primary hover:underline" onClick={() => setDrawer(r)}>
                        {r.officerName} <ChevronRight className="h-3.5 w-3.5" />
                        <span className="ml-1 text-[10px] font-normal text-muted-foreground">{r.bucket === "unplanned" ? label("territory.filter.unplanned") : label(BUCKET_KEY[r.bucket])}</span>
                      </button>
                    </TableCell>
                    {(cols as Col<typeof t>[]).map((c) => (
                      <TableCell key={c.label} className="text-right tabular-nums">{c.pct ? pct(c.total(t)) : money(c.total(t))}</TableCell>
                    ))}
                  </TableRow>
                );
              })}
            </TableBody>
            <tfoot>
              <TableRow className="bg-muted/40 font-semibold">
                <TableCell>{label("territory.row.total")}</TableCell>
                {(cols as Col<RecoveryMonthTotals & RecoveryWeekTotals>[]).map((c) => {
                  const t = (view === "month" ? grandMonth : grandWeek) as RecoveryMonthTotals & RecoveryWeekTotals;
                  return <TableCell key={c.label} className="text-right tabular-nums">{c.pct ? pct(c.total(t)) : money(c.total(t))}</TableCell>;
                })}
              </TableRow>
            </tfoot>
          </Table>
        </div>
      )}

      </>}
      {drawer && (
        <OfficerRecoveryDrawer
          row={drawer}
          view={view}
          weekNo={weekNo}
          weekCount={weekCount}
          filterLabel={`${data.seasonName} · ${data.monthName} · ${view === "month" ? label("territory.view.month") : weekName(weekNo)} · ${planNames()}`}
          onClose={() => setDrawer(null)}
        />
      )}
    </div>
  );
}

/* --------------------------------- Drawer --------------------------------- */

function OfficerRecoveryDrawer({ row, view, weekNo, weekCount, filterLabel, onClose }: { row: RecoveryOfficerRow; view: RView; weekNo: number; weekCount: number; filterLabel: string; onClose: () => void }) {
  const [openDealer, setOpenDealer] = useState<string | null>(null);
  const label = useLabelResolver();
  const cols: Col<RecoveryMonthTotals>[] | Col<RecoveryWeekTotals>[] = view === "month" ? MONTH_COLS : weekCols(weekNo, weekCount);
  const totals = view === "month"
    ? recoveryMonthTotals(row.dealers, storedMonth, "ratioOfSums")
    : recoveryWeekTotals(row.dealers, storedWeek, weekNo, weekCount);

  return (
    <div className="fixed inset-0 z-40" role="dialog" aria-modal="true">
      <div className="absolute inset-0 bg-black/40" onClick={onClose} />
      <div className="absolute right-0 top-0 flex h-full w-full max-w-lg flex-col border-l bg-background shadow-xl">
        <div className="flex items-start justify-between border-b p-4">
          <div>
            <h2 className="text-base font-semibold">{row.officerName}</h2>
            <p className="text-xs text-muted-foreground">{filterLabel}</p>
          </div>
          <button onClick={onClose} className="rounded p-1 hover:bg-accent"><X className="h-4 w-4" /></button>
        </div>

        {/* Officer summary — the same totals shown on the officer's row. */}
        <div className="border-b bg-muted/30 p-4">
          <div className="mb-2 text-xs font-semibold uppercase text-muted-foreground">{label("territory.section.officerSummary")}</div>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-sm">
            {(cols as Col<typeof totals>[]).map((c) => (
              <div key={c.label} className="flex items-center justify-between gap-2">
                <dt className="text-muted-foreground">{label(c.labelKey)}</dt>
                <dd className="tabular-nums font-medium">{c.pct ? pct(c.total(totals)) : money(c.total(totals))}</dd>
              </div>
            ))}
          </dl>
        </div>

        {/* Dealer breakdown — each dealer collapsible; values are the same-view per-dealer figures. */}
        <div className="flex-1 overflow-auto p-3"><DealerOrder>
          <div className="mb-2 text-xs font-semibold uppercase text-muted-foreground">{label("territory.section.dealerBreakdown")} ({row.dealers.length})</div>
          {row.dealers.map((d) => (
            <div data-dealer-id={d.dealerId} key={d.dealerId} className="mb-2 rounded-md border">
              <button className="flex w-full items-center justify-between gap-2 p-2.5 text-left" onClick={() => setOpenDealer((x) => (x === d.dealerId ? null : d.dealerId))}>
                <span className="flex items-center gap-1.5 font-medium">
                  <ChevronRight className={cn("h-3.5 w-3.5 transition-transform", openDealer === d.dealerId && "rotate-90")} />
                  <DealerName id={d.dealerId} name={d.dealerName} />
                </span>
                <span className="text-xs tabular-nums text-muted-foreground">O/S {money(d.outstanding)}</span>
              </button>
              {openDealer === d.dealerId && (
                <dl className="grid grid-cols-2 gap-x-4 gap-y-1 border-t bg-muted/20 p-3 text-xs">
                  {(cols as Col<typeof totals>[]).map((c) => (
                    <div key={c.label} className="flex items-center justify-between gap-2">
                      <dt className="text-muted-foreground">{label(c.labelKey)}</dt>
                      <dd className="tabular-nums text-foreground">{c.pct ? pct(c.dealer(d)) : money(c.dealer(d))}</dd>
                    </div>
                  ))}
                </dl>
              )}
            </div>
          ))}
        </DealerOrder></div>
      </div>
    </div>
  );
}
