"use client";

import { useViewState } from "@/features/navigation/history";

import { useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Info } from "lucide-react";
import { api } from "@/lib/api-client";
import { currentBusinessDate } from "@/lib/daily-work";
import { PageHeader } from "@/components/layout/page-header";
import { L } from "@/features/labels/label-ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { type RecoveryDealerFilter, type RecoveryQualityReport } from "./quality";
import { DealerTagFilter } from "./dealer-tag-filter";
import { QualityExplanationDialog, qualityMetricLabel, recoveryAmount, recoveryDays, recoveryMonth, recoveryMonthHeading, recoveryPercent, type QualityExplanation, type QualityMetric } from "./quality-explanations";

const field = "h-9 rounded-md border border-input bg-background px-2 text-sm";
const explanationButton = "rounded-sm hover:text-primary hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring";

export function RecoveryQualityPage({ navigation }: { navigation: ReactNode }) {
  return <div className="space-y-4">
    <PageHeader title={<L k="nav.hub.reports" />} crumbs={[{ label: "Reports", labelKey: "nav.hub.reports" }, { label: "Recovery Quality Report", labelKey: "nav.recovery_quality_report" }]} />
    {navigation}
    <RecoveryQualityView />
  </div>;
}

/** The Recovery Quality report body (filters + table), shared by Reports and Territory Plan → Territory Recovery.
 * `initialState` preselects the State filter (Territory Plan opens on its own state). */
export function RecoveryQualityView({ initialState = "", shared }: {
  initialState?: string;
  /** Territory Plan: State and Sales Officer are the page's own filters, shared with its other tabs. */
  shared?: { state: string; officer: string; officerName?: string; officerLocked?: boolean; onStateChange: (state: string) => void; onOfficerChange: (officer: string) => void };
}) {
  const today = currentBusinessDate();
  const fiscalYear = Number(today.slice(0, 4)) - (Number(today.slice(5, 7)) < 4 ? 1 : 0);
  const [mode, setMode] = useViewState("quality-page.mode", "year");
  const [year, setYear] = useViewState("quality-page.year", String(fiscalYear));
  const [season, setSeason] = useViewState("quality-page.season", "");
  const [from, setFrom] = useViewState("quality-page.from", today.slice(0, 7));
  const [to, setTo] = useViewState("quality-page.to", today.slice(0, 7));
  const [tags, setTags] = useViewState<RecoveryDealerFilter[]>("quality-page.tags", []);
  const [ownState, setOwnState] = useViewState("quality-page.ownState", initialState);
  const [ownOfficer, setOwnOfficer] = useViewState("quality-page.ownOfficer", "");
  const state = shared ? shared.state : ownState;
  const officer = shared ? shared.officer : ownOfficer;
  const setState = shared ? shared.onStateChange : setOwnState;
  const setOfficer = shared ? shared.onOfficerChange : setOwnOfficer;
  const [page, setPage] = useViewState("quality-page.page", 1);
  const [explanation, setExplanation] = useState<QualityExplanation | null>(null);
  const explanationTrigger = useRef<HTMLButtonElement | null>(null);

  const options = useQuery<RecoveryQualityReport>({
    queryKey: ["recovery-quality", "default"],
    queryFn: () => api.get("/api/recovery/quality"),
  });
  const ready = mode === "season" ? !!season : mode === "year" ? Number(year) >= 2000 && Number(year) <= 2098 : !!from && (mode !== "range" || !!to);
  const params = new URLSearchParams({ mode, page: String(page) });
  if (mode === "year") params.set("year", year);
  if (mode === "season" && season) params.set("season", season);
  if (mode === "month" || mode === "range") params.set("from", from);
  if (mode === "range") params.set("to", to);
  if (tags.length) params.set("tag", tags.join(","));
  if (state) params.set("state", state);
  if (officer) params.set("officer", officer);
  const useDefault = mode === "year" && year === String(fiscalYear) && !tags.length && !state && !officer && page === 1;
  const report = useQuery<RecoveryQualityReport>({
    queryKey: ["recovery-quality", params.toString()],
    queryFn: () => api.get(`/api/recovery/quality?${params}`),
    enabled: ready && !useDefault,
  });
  const result = useDefault ? options : report;
  const data = result.data;
  const update = (setter: (value: string) => void, value: string) => { setter(value); setPage(1); };
  const filterOptions = options.data ?? report.data;
  const listed = (filterOptions?.officers ?? []).filter((item) => !state || item.stateId === state);
  // A Territory team member outside this list (e.g. a Regional Manager) is still shown as the active choice.
  const officers = officer && !listed.some((item) => item.id === officer) ? [...listed, { id: officer, name: shared?.officerName ?? officer, stateId: state }] : listed;
  const show = (target: HTMLButtonElement, selection: QualityExplanation) => {
    explanationTrigger.current = target;
    setExplanation(selection);
  };
  const header = (metric: QualityMetric, month?: string) => {
    const label = month ? recoveryMonthHeading(month, data?.through) : qualityMetricLabel(metric);
    return <button type="button" aria-haspopup="dialog" aria-label={`Explain ${label}`} className={`${explanationButton} inline-flex items-center gap-1 text-inherit`} onClick={(e) => show(e.currentTarget, { metric, month, through: data?.through })}>
      {label}<Info size={13} className="shrink-0" aria-hidden="true" />
    </button>;
  };
  const value = (row: RecoveryQualityReport["rows"][number], metric: QualityMetric, shown: string, month?: string) => (
    <button type="button" aria-haspopup="dialog" aria-label={`${qualityMetricLabel(metric)}${month ? ` ${recoveryMonth(month)}` : ""} for ${row.name}: ${shown}`} className={`${explanationButton} whitespace-nowrap underline decoration-dotted underline-offset-4`}
      onClick={(e) => {
        const query = new URLSearchParams(params);
        query.delete("page");
        query.set("detailDealer", row.dealerId);
        show(e.currentTarget, { metric, month, through: data?.through, dealer: row.name, query: query.toString() });
      }}>{shown}</button>
  );

  return <div className="space-y-4" data-recovery-quality>
    <div className="flex flex-wrap items-end gap-3">
      <label className="flex flex-col gap-1 text-sm">Duration
        <select className={field} value={mode} onChange={(e) => update(setMode, e.target.value)}>
          <option value="year">Financial year</option>
          <option value="season">Season</option>
          <option value="month">Month</option>
          <option value="range">Month range</option>
        </select>
      </label>
      {mode === "year" && <label className="flex flex-col gap-1 text-sm">Financial year starting in April
        <Input type="number" min={2000} max={2098} value={year} onChange={(e) => update(setYear, e.target.value)} className="w-32" />
      </label>}
      {mode === "season" && <label className="flex flex-col gap-1 text-sm">Season
        <select className={field} value={season} onChange={(e) => update(setSeason, e.target.value)}>
          <option value="">Select season</option>
          {(options.data?.seasons ?? []).map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
      </label>}
      {(mode === "month" || mode === "range") && <label className="flex flex-col gap-1 text-sm">{mode === "range" ? "From month" : "Month"}
        <Input type="month" value={from} onChange={(e) => update(setFrom, e.target.value)} />
      </label>}
      {mode === "range" && <label className="flex flex-col gap-1 text-sm">To month
        <Input type="month" min={from} value={to} onChange={(e) => update(setTo, e.target.value)} />
      </label>}
      <DealerTagFilter label="Dealer tag" value={tags} onChange={(next) => { setTags(next); setPage(1); }} />
      <label className="flex flex-col gap-1 text-sm">State
        <select className={field} value={state} onChange={(e) => {
          const next = e.target.value;
          update(setState, next);
          if (next && officer && !filterOptions?.officers.some((item) => item.id === officer && item.stateId === next)) setOfficer("");
        }}>
          <option value="">All states</option>
          {(filterOptions?.states ?? []).map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
      </label>
      <label className="flex flex-col gap-1 text-sm">Sales Officer
        <select className={`${field} max-w-64`} value={officer} disabled={shared?.officerLocked} onChange={(e) => update(setOfficer, e.target.value)}>
          <option value="">All sales officers</option>
          {officers.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
      </label>
    </div>
    {ready && result.error && <div role="alert" className="flex items-center gap-2 text-sm text-destructive">
      {result.error.message} <Button size="sm" variant="outline" onClick={() => void result.refetch()}>Retry</Button>
    </div>}
    {ready && result.isLoading && <p role="status" className="text-sm text-muted-foreground">Loading recovery report…</p>}
    {data && <>
      <p className="text-sm text-muted-foreground">Select a column heading for its formula or a value for the dealer’s calculation.</p>
      <div className="rounded-md border">
        <Table stickyFirstColumn>
          <TableHeader><TableRow>
            <TableHead className="min-w-48">{header("dealer")}</TableHead>
            <TableHead className="text-right">{header("totalDue")}</TableHead>
            {data.months.map((month) => <TableHead key={month} className="whitespace-nowrap text-right">{header("monthlyRecovery", month)}</TableHead>)}
            <TableHead className="text-right">{header("totalRecovery")}</TableHead>
            <TableHead className="text-right">{header("paymentDays")}</TableHead>
            <TableHead className="text-right">{header("paymentAmount")}</TableHead>
            <TableHead className="text-right">{header("billClearingDays")}</TableHead>
            <TableHead className="text-right">{header("running")}</TableHead>
          </TableRow></TableHeader>
          <TableBody>
            {data.rows.map((row) => <TableRow key={row.dealerId}>
              <TableCell className="font-medium">{row.name}</TableCell>
              <TableCell className="whitespace-nowrap text-right tabular-nums">{value(row, "totalDue", recoveryAmount(row.totalDue))}</TableCell>
              {row.monthly.map((month, i) => <TableCell className="whitespace-nowrap text-right tabular-nums" key={data.months[i]}>
                {value(row, "monthlyRecovery", recoveryAmount(month.recovery), data.months[i])}
                {month.percent !== null && <div className="text-xs text-muted-foreground">{value(row, "monthlyPercent", recoveryPercent(month.percent), data.months[i])}</div>}
              </TableCell>)}
              <TableCell className="whitespace-nowrap text-right tabular-nums">{value(row, "totalRecovery", recoveryAmount(row.totalRecovery))}</TableCell>
              <TableCell className="whitespace-nowrap text-right">{value(row, "paymentDays", recoveryDays(row.paymentDays))}</TableCell>
              <TableCell className="whitespace-nowrap text-right">{value(row, "paymentAmount", recoveryAmount(row.paymentAmount))}</TableCell>
              <TableCell className="whitespace-nowrap text-right">{value(row, "billClearingDays", recoveryDays(row.billClearingDays))}</TableCell>
              <TableCell />
            </TableRow>)}
            {data.rows.length === 0 && <TableRow><TableCell colSpan={data.months.length + 7} className="py-8 text-center text-muted-foreground">No dealers match this filter.</TableCell></TableRow>}
          </TableBody>
        </Table>
      </div>
      {data.pages > 1 && <div className="flex items-center justify-end gap-3 text-sm">
        <Button size="sm" variant="outline" disabled={data.page === 1} onClick={() => setPage(data.page - 1)}>Previous</Button>
        <span>Page {data.page} of {data.pages}</span>
        <Button size="sm" variant="outline" disabled={data.page >= data.pages} onClick={() => setPage(data.page + 1)}>Next</Button>
      </div>}
    </>}
    <QualityExplanationDialog selection={explanation} onClose={() => setExplanation(null)} onCloseAutoFocus={(e) => {
      if (explanationTrigger.current?.isConnected) {
        e.preventDefault();
        explanationTrigger.current.focus();
      }
    }} />
  </div>;
}
