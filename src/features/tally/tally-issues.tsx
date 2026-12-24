"use client";
import { useState } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { RefreshCw } from "lucide-react";
import { cn } from "@/lib/utils";
import { RecoveryDiagnosticButton } from "./recovery-diagnostic-dialog";
import {
  issuesEmptyState, istTime, monthName,
  type IssueKind, type IssueSource, type NoPlanMonth, type TallyIssue, type TallyIssues, type TallyTab, type TallyView,
} from "./tally-tabs";

const SOURCE_TITLE: Record<IssueSource, string> = {
  aging: "Aging",
  sales: "Sales",
  daybook: "Daybook",
  dealers: "Missing dealers",
  products: "Missing products",
};
const KIND_TEXT: Record<IssueKind, string> = {
  failed: "Failed sync",
  held: "Held for review",
  ledger_mismatch: "Ledger vs bills",
  ambiguous: "Unclear match",
  missing: "Missing record",
  review: "Needs review",
};
const KIND_TONE: Record<IssueKind, string> = {
  failed: "border-destructive/50 text-destructive",
  held: "border-warning/60 text-warning",
  ledger_mismatch: "border-warning/60 text-warning",
  ambiguous: "border-warning/60 text-warning",
  missing: "border-muted-foreground/40 text-muted-foreground",
  review: "border-warning/60 text-warning",
};
const TAB_NAME: Record<TallyTab, string> = { overview: "Overview", sales: "Sales", daybook: "Daybook", aging: "Aging", missing: "Missing Records", issues: "Issues" };
const ORDER: IssueSource[] = ["aging", "sales", "daybook", "dealers", "products"];
const FIRST = 25;

function openLabel(target: Partial<TallyView> & { tab: TallyTab }) {
  const where = TAB_NAME[target.tab];
  const month = target.salesMonth ?? target.daybookFrom;
  return month ? `Open in ${where} · ${monthName(month)}` : `Open in ${where}`;
}

function IssueRow({ issue, onOpen }: { issue: TallyIssue; onOpen: (target: Partial<TallyView> & { tab: TallyTab }) => void }) {
  return (
    <li className="flex flex-col gap-2 py-3 sm:flex-row sm:items-start sm:justify-between" data-issue={issue.id}>
      <div className="min-w-0 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className={"rounded-full border px-2 py-0.5 text-xs font-medium " + KIND_TONE[issue.kind]}>{KIND_TEXT[issue.kind]}</span>
          {issue.dealer && <span className="font-medium">{issue.dealer}</span>}
          {issue.month && <span className="text-sm text-muted-foreground">{monthName(issue.month)}</span>}
        </div>
        <p className="text-sm">{issue.reason}</p>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        {issue.actions.map((action, i) =>
          action.kind === "diagnostic" ? (
            <RecoveryDiagnosticButton key={i} ledgerName={action.ledgerName} jobId={action.jobId} labelled />
          ) : (
            <Button key={i} type="button" variant="outline" size="sm" onClick={() => onOpen(action.target)}>
              {openLabel(action.target)}
            </Button>
          ),
        )}
      </div>
    </li>
  );
}

function SourceGroup({ source, items, onOpen }: { source: IssueSource; items: TallyIssue[]; onOpen: (t: Partial<TallyView> & { tab: TallyTab }) => void }) {
  const [all, setAll] = useState(false);
  const shown = all ? items : items.slice(0, FIRST);
  return (
    <section className="rounded-lg border p-4" data-issue-source={source}>
      <h3 className="text-base font-semibold">
        {SOURCE_TITLE[source]} <span className="text-sm font-normal text-muted-foreground">· {items.length}</span>
      </h3>
      <ul className="divide-y">
        {shown.map((issue) => <IssueRow key={issue.id} issue={issue} onOpen={onOpen} />)}
      </ul>
      {items.length > FIRST && (
        <Button type="button" variant="ghost" size="sm" onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `Show all ${items.length}`}
        </Button>
      )}
    </section>
  );
}

/** Dealers whose receipts have no Recovery plan to appear in: one closed line per month, outside the issue count. */
function NoPlanGroup({ months, onOpen }: { months: NoPlanMonth[]; onOpen: (t: Partial<TallyView> & { tab: TallyTab }) => void }) {
  return (
    <section className="rounded-lg border p-4" data-issues-no-plan>
      <h3 className="text-base font-semibold">
        Dealers without a Recovery plan <span className="text-sm font-normal text-muted-foreground">· for information</span>
      </h3>
      <p className="mt-1 text-sm text-muted-foreground">
        These dealers were matched and their receipts are saved. They have no active Recovery plan in an open month, so the amounts
        are not in Recovery. If a dealer should be in a plan, check the plan and the dealer&rsquo;s officer, then refresh that month&rsquo;s Daybook.
      </p>
      <ul className="mt-2 divide-y">
        {months.map(({ month, dealers }) => {
          const target = { tab: "daybook", daybookFrom: month, daybookTo: month } as const;
          return (
            <li key={month} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-start sm:justify-between" data-no-plan-month={month}>
              <details className="min-w-0 flex-1">
                <summary className="cursor-pointer text-sm">
                  <span className="font-medium">{monthName(month)}</span>: {dealers.length.toLocaleString("en-IN")} {dealers.length === 1 ? "dealer has" : "dealers have"} no Recovery plan
                </summary>
                <ul className="mt-2 max-h-72 list-disc space-y-1 overflow-y-auto pl-9 text-sm text-muted-foreground">
                  {dealers.map((name, i) => <li key={i} className="break-words">{name}</li>)}
                </ul>
              </details>
              <Button type="button" variant="outline" size="sm" className="shrink-0 self-start" onClick={() => onOpen(target)}>{openLabel(target)}</Button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Tally Connection → Issues: everything that needs investigation, grouped by source, each with its next step. */
export function TallyIssuesTab({ query, onOpen }: {
  query: UseQueryResult<TallyIssues>;
  onOpen: (target: Partial<TallyView> & { tab: TallyTab }) => void;
}) {
  return (
    <div className="space-y-4">
      {/* Manual refresh: Issues is built only on request, never in the background. */}
      <div className="flex flex-wrap items-center gap-3 text-sm" data-issues-refresh>
        <Button type="button" variant="outline" size="sm" disabled={query.isFetching} onClick={() => void query.refetch()}>
          <RefreshCw className={cn("h-4 w-4", query.isFetching && "animate-spin")} aria-hidden="true" />
          {query.isFetching ? "Checking…" : "Refresh"}
        </Button>
        <span className="text-muted-foreground">
          {query.data ? `Last checked: ${istTime(new Date(query.dataUpdatedAt))}` : query.isFetching ? "Checking every sync for issues…" : "Not checked yet."}
        </span>
      </div>
      <IssuesBody query={query} onOpen={onOpen} />
    </div>
  );
}

function IssuesBody({ query, onOpen }: {
  query: UseQueryResult<TallyIssues>;
  onOpen: (target: Partial<TallyView> & { tab: TallyTab }) => void;
}) {
  if (query.error) return <p role="alert" className="text-sm">Could not load results: {query.error.message}</p>;
  if (!query.data) return null;
  const { sources, items, noPlan = [] } = query.data;
  const failedSources = ORDER.filter((s) => sources[s]?.state === "error");
  const empty = items.length ? null : issuesEmptyState(sources);
  return (
    <div className="space-y-4">
      {failedSources.map((s) => (
        <p key={s} role="alert" className="rounded-md border border-destructive/40 p-3 text-sm">
          Could not load {SOURCE_TITLE[s]} results{sources[s].message ? ": " + sources[s].message : "."} Other sources are shown below.
        </p>
      ))}
      {empty === "none" && <p role="status" className="rounded-md border p-3 text-sm" data-issues-empty="none">No issues found. Every enabled sync published without items to investigate.</p>}
      {empty === "no_data" && <p role="status" className="rounded-md border p-3 text-sm" data-issues-empty="no_data">No data published yet, so there is nothing to check.</p>}
      {empty === "disabled" && <p role="status" className="rounded-md border p-3 text-sm" data-issues-empty="disabled">Feature disabled: no Tally sync is on for this website, or the office connector is not set up.</p>}
      {ORDER.map((source) => {
        const list = items.filter((i) => i.source === source);
        return list.length ? <SourceGroup key={source} source={source} items={list} onOpen={onOpen} /> : null;
      })}
      {noPlan.length > 0 && <NoPlanGroup months={noPlan} onOpen={onOpen} />}
    </div>
  );
}
