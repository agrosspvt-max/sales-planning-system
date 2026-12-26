"use client";
/**
 * Data & Integrations → Tally Connection. One page, six tabs:
 *   Overview | Sales | Daybook | Aging | Missing Records | Issues
 * The tab, the months being inspected and a dealer/product being looked up live in the address bar, so reload
 * and Back return to the same result. Every tab stays mounted (only hidden), so switching never starts another
 * refresh, interrupts a running job or drops a chosen month; a compact status line above the tabs shows any
 * sync in progress wherever the user is.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ChevronRight } from "lucide-react";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/layout/page-header";
import { L, useLabel } from "@/features/labels/label-ui";
import { useLabels } from "@/features/party-planning/party-labels";
import { TallyDaybookSync } from "./daybook-sync";
import { TallyDaybookReview } from "./daybook-review";
import { TallyFlowHelp } from "./data-flow";
import { TallySalesRefresh } from "./sales-refresh";
import { TallyMissingRecords } from "./missing-records";
import { TallyAgingTab } from "./tally-aging";
import { TallyIssuesTab } from "./tally-issues";
import { useTallyStatus } from "./tally-status";
import type { DealerAuditStatus } from "./dealer-audit";
import type { MissingProductsStatus } from "./missing-products";
import type { DaybookRangeStatus } from "./daybook-status";
import {
  TALLY_TABS, agingState, connectorState, daybookState, istTime, monthName, openTally, readTallyView, salesState, tallyViewQuery,
  type ConnectorState, type SourceState, type TallyIssues, type TallyTab, type TallyView,
} from "./tally-tabs";
import { lastTallyMonth } from "./company-year";

const TAB_LABEL = {
  overview: "tally_connection.tab.overview",
  sales: "tally_connection.tab.sales",
  daybook: "tally_connection.tab.daybook",
  aging: "tally_connection.tab.aging",
  missing: "tally_connection.tab.missing",
  issues: "tally_connection.tab.issues",
} as const;
const TAB_HELP = {
  overview: "tally_connection.tab.overview_help",
  sales: "tally_connection.tab.sales_help",
  daybook: "tally_connection.tab.daybook_help",
  aging: "tally_connection.tab.aging_help",
  missing: "tally_connection.tab.missing_help",
  issues: "tally_connection.tab.issues_help",
} as const;

const CONNECTOR_TEXT: Record<ConnectorState, string> = {
  loading: "Checking the office connector…",
  error: "Could not load the connector status",
  disabled_feature: "Tally sync is turned off for this website",
  not_set_up: "Office connector setup is required",
  disabled: "Connector disabled",
  online: "Connected",
  stale: "Not contacted recently",
  never: "Waiting for the office connector's first contact",
};
const CONNECTOR_DOT: Record<ConnectorState, string> = {
  loading: "bg-muted-foreground",
  error: "bg-destructive",
  disabled_feature: "bg-muted-foreground",
  not_set_up: "bg-warning",
  disabled: "bg-muted-foreground",
  online: "bg-success",
  stale: "bg-warning",
  never: "bg-warning",
};
const STATE_TEXT: Record<SourceState, string> = {
  ok: "Published",
  empty: "No data published yet",
  running: "In progress",
  failed: "Needs attention",
  disabled: "Feature disabled",
  not_configured: "Setup required",
  error: "Could not load results",
  loading: "Checking…",
};
const STATE_TONE: Record<SourceState, string> = {
  ok: "border-success/50 text-success",
  empty: "border-muted-foreground/40 text-muted-foreground",
  running: "border-primary/50 text-primary",
  failed: "border-destructive/50 text-destructive",
  disabled: "border-muted-foreground/40 text-muted-foreground",
  not_configured: "border-warning/60 text-warning",
  error: "border-destructive/50 text-destructive",
  loading: "border-muted-foreground/40 text-muted-foreground",
};

type SalesMonthStatus = { configured: boolean; job?: { status: string } | null; snapshot?: { observedAt: string } | null };

export function TallySettings({ daybookMonth, sales = false, canRefresh, canManageConnector, canResolveDealer = false }: {
  daybookMonth?: string;
  sales?: boolean;
  canRefresh: boolean;
  canManageConnector: boolean;
  /** Dealer Alias permission: Resolve dealer match beside the Missing Dealers list. */
  canResolveDealer?: boolean;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const view = readTallyView(params);
  const go = useCallback(
    (next: TallyView, mode: "push" | "replace" = "push") => router[mode](pathname + tallyViewQuery(next), { scroll: false }),
    [router, pathname],
  );
  const open = (target: Partial<TallyView> & { tab: TallyTab }) => go(openTally(view, target));

  const T = useLabels(TAB_LABEL);
  const group = useLabel("tally_connection.tab.group");
  const status = useTallyStatus();
  const connector = connectorState(status.q);
  const currentMonth = daybookMonth ?? new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }).slice(0, 7);
  const lastMonth = lastTallyMonth(`${currentMonth}-01`);

  // Running jobs reported by the (always-mounted) Sales and Daybook tabs, so the status line shows them everywhere.
  const [salesBusy, setSalesBusy] = useState(false);
  const [daybookBusy, setDaybookBusy] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

  // Overview reads the same queries (same keys) the tabs use, so nothing is fetched twice.
  const salesNow = useQuery<SalesMonthStatus>({
    queryKey: ["tally-sales-status", lastMonth],
    queryFn: () => api.get("/api/tally/sales-status?month=" + encodeURIComponent(lastMonth)),
    enabled: sales,
    refetchInterval: 10000,
  });
  const daybookNow = useQuery({
    queryKey: ["tally-daybook-sync", lastMonth, lastMonth],
    queryFn: () => api.get<DaybookRangeStatus>(`/api/tally/daybook-sync?${new URLSearchParams({ fromMonth: lastMonth, toMonth: lastMonth })}`),
    enabled: !!daybookMonth,
    refetchInterval: 15000,
  });
  const dealersNow = useQuery({
    queryKey: ["tally-dealer-audit"],
    queryFn: () => api.get<DealerAuditStatus>("/api/tally/dealer-audit"),
    enabled: sales,
    refetchInterval: 5_000,
  });
  const productsNow = useQuery({
    queryKey: ["tally-missing-products"],
    queryFn: () => api.get<MissingProductsStatus>("/api/tally/missing-products"),
    enabled: sales,
    refetchInterval: 30_000,
  });
  // Issues reads every month's Sales and Daybook results, so it is only built while the Issues tab is open: once
  // on opening (again only if the last check is over 5 minutes old) and whenever the user presses Refresh.
  // No background polling. Overview shows the last result, if any.
  const issues = useQuery<TallyIssues>({
    queryKey: ["tally-issues"],
    queryFn: () => api.get("/api/tally/issues"),
    enabled: view.tab === "issues",
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: false,
  });

  // Keep the active tab visible in the horizontally scrolling tab row (mobile).
  const tabRefs = useRef<Partial<Record<TallyTab, HTMLButtonElement | null>>>({});
  useEffect(() => {
    tabRefs.current[view.tab]?.scrollIntoView({ block: "nearest", inline: "center" });
  }, [view.tab]);

  const running: { tab: TallyTab; text: string }[] = [];
  if (status.progress.busy) running.push({ tab: "aging", text: "Aging: " + status.progress.message });
  if (salesBusy) running.push({ tab: "sales", text: "Sales refresh in progress" });
  if (daybookBusy) running.push({ tab: "daybook", text: "Daybook refresh in progress" });
  if (dealersNow.data?.refreshState) running.push({ tab: "missing", text: "Dealer scan in progress" });

  const issueCount = issues.data?.items.length ?? 0;
  const onSalesMonth = useCallback((m: string) => go({ ...readTallyView(params), salesMonth: m }, "replace"), [go, params]);
  const onDaybookRange = useCallback((from: string, to: string) => go({ ...readTallyView(params), daybookFrom: from, daybookTo: to }, "replace"), [go, params]);
  const onMissingTab = useCallback((m: "dealers" | "products") => go({ ...readTallyView(params), missing: m }, "replace"), [go, params]);
  const openSettings = () => {
    setSettingsOpen(true);
    go({ ...view, tab: "overview" });
  };

  return (
    <div className="w-full max-w-7xl space-y-5">
      <PageHeader
        crumbs={[{ label: "Data & Integrations", labelKey: "nav.section.data_integrations" }, { label: "Tally Connection", labelKey: "nav.tally_connection" }]}
        title={<L k="nav.tally_connection" />}
      >
        <div className="space-y-2">
          {/* Compact connection status, visible on every tab. */}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm" data-tally-status-line={connector}>
            <span className="inline-flex items-center gap-1.5 font-medium">
              <span aria-hidden className={cn("h-2 w-2 rounded-full", CONNECTOR_DOT[connector])} />
              {CONNECTOR_TEXT[connector]}
            </span>
            {status.q.data?.configured && (
              <span className="text-muted-foreground">Last contact: {istTime(status.q.data.lastSeenAt) ?? "never"}</span>
            )}
            {running.map((r) => (
              <button key={r.tab} type="button" onClick={() => open({ tab: r.tab })} data-running={r.tab}
                className="inline-flex items-center gap-1 rounded-full border border-primary/50 px-2 py-0.5 text-xs font-medium text-primary">
                <span aria-hidden className="h-1.5 w-1.5 animate-pulse rounded-full bg-primary" />
                {r.text}
              </button>
            ))}
          </div>
          <div className="overflow-x-auto pb-0.5">
            {/* w-max + pr: the end padding counts toward the scroll width, so the last tab is never clipped. */}
            <div className="w-max pr-3">
            <div role="group" aria-label={group} data-tally-tabs className="inline-flex gap-0.5 whitespace-nowrap rounded-md border bg-background p-0.5 text-sm">
              {TALLY_TABS.map((t) => (
                <button
                  key={t}
                  ref={(el) => { tabRefs.current[t] = el; }}
                  type="button"
                  aria-pressed={view.tab === t}
                  data-tab={t}
                  onClick={() => open({ tab: t })}
                  className={cn("shrink-0 rounded px-3 py-1.5 font-medium transition-colors", view.tab === t ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground")}
                >
                  {T[t]}
                  {t === "issues" && issueCount > 0 && (
                    <span className={cn("ml-1.5 rounded-full px-1.5 text-xs", view.tab === t ? "bg-primary-foreground/20" : "bg-warning/20 text-warning")}>{issueCount}</span>
                  )}
                </button>
              ))}
            </div>
            </div>
          </div>
        </div>
      </PageHeader>

      <Panel tab="overview" active={view.tab}>
        <Overview
          connector={connector}
          status={status}
          sales={sales}
          daybook={!!daybookMonth}
          lastMonth={lastMonth}
          salesNow={salesNow}
          daybookNow={daybookNow}
          dealersNow={dealersNow}
          productsNow={productsNow}
          issues={issues}
          onOpen={open}
        />
        <ConnectionSettings status={status} canManageConnector={canManageConnector} open={settingsOpen} onOpenChange={setSettingsOpen} />
        <TallyFlowHelp topic="uploads" daybook={!!daybookMonth} sales={sales} />
      </Panel>

      <Panel tab="sales" active={view.tab} help={sales ? <TallyFlowHelp topic="sales" /> : undefined}>
        {sales ? (
          <TallySalesRefresh chooseMonth canRefresh={canRefresh} month={view.salesMonth} onMonth={onSalesMonth} onBusy={setSalesBusy} />
        ) : (
          <Disabled>Sales sync is turned off for this website. Sales still come from the Sales Register upload.</Disabled>
        )}
      </Panel>

      <Panel tab="daybook" active={view.tab} help={daybookMonth ? <TallyFlowHelp topic="daybook" /> : undefined}>
        {daybookMonth ? (
          <>
            <TallyDaybookSync
              currentMonth={daybookMonth}
              salesComparison={sales}
              canRefresh={canRefresh}
              from={view.daybookFrom}
              to={view.daybookTo}
              onRange={onDaybookRange}
              onBusy={setDaybookBusy}
            />
            <TallyDaybookReview />
          </>
        ) : (
          <Disabled>Daybook sync is turned off for this website. Live Recovery, SR/CR and Last Payment come from the Excel Daybook upload.</Disabled>
        )}
      </Panel>

      <Panel tab="aging" active={view.tab} help={<TallyFlowHelp topic="aging" />}>
        <TallyAgingTab status={status} canRefresh={canRefresh} onOpenIssues={() => open({ tab: "issues" })} onOpenSettings={openSettings} />
      </Panel>

      <Panel tab="missing" active={view.tab}>
        {sales ? (
          <TallyMissingRecords
            canRefresh={canRefresh}
            tab={view.missing}
            onTab={onMissingTab}
            dealer={view.dealer}
            product={view.product}
            productMonth={view.productMonth}
            canResolveDealer={canResolveDealer}
          />
        ) : (
          <Disabled>Missing Records needs Tally Sales, which is turned off for this website.</Disabled>
        )}
      </Panel>

      <Panel tab="issues" active={view.tab}>
        <TallyIssuesTab query={issues} onOpen={open} />
      </Panel>
    </div>
  );
}

/** A tab's body: short heading + one sentence, then its content. Hidden (not unmounted) when another tab is open. */
function Panel({ tab, active, help, children }: { tab: TallyTab; active: TallyTab; help?: ReactNode; children: ReactNode }) {
  return (
    <section hidden={tab !== active} aria-labelledby={`tally-tab-title-${tab}`} data-tally-panel={tab} className="space-y-4">
      <div className="space-y-1">
        <h2 id={`tally-tab-title-${tab}`} className="text-lg font-semibold"><L k={TAB_LABEL[tab]} /></h2>
        <p className="text-sm text-muted-foreground"><L k={TAB_HELP[tab]} /></p>
      </div>
      {help}
      {children}
    </section>
  );
}

function Disabled({ children }: { children: ReactNode }) {
  return <p className="rounded-md border p-3 text-sm text-muted-foreground" data-feature-disabled>Feature disabled. {children}</p>;
}

type Q<T> = { data?: T; error: Error | null; isLoading: boolean; dataUpdatedAt?: number };
const errorStatus = (error: Error | null) => (error as { status?: number } | null)?.status;
const queryState = <T,>(q: Q<T>, enabled: boolean, read: (d: T) => SourceState): SourceState =>
  !enabled
    ? "disabled"
    : q.error
      ? errorStatus(q.error) === 503 || errorStatus(q.error) === 404
        ? "disabled"
        : "error"
      : q.isLoading || !q.data
        ? "loading"
        : read(q.data);

function Overview({ connector, status, sales, daybook, lastMonth, salesNow, daybookNow, dealersNow, productsNow, issues, onOpen }: {
  connector: ConnectorState;
  status: ReturnType<typeof useTallyStatus>;
  sales: boolean;
  daybook: boolean;
  lastMonth: string;
  salesNow: Q<SalesMonthStatus>;
  daybookNow: Q<DaybookRangeStatus>;
  dealersNow: Q<DealerAuditStatus>;
  productsNow: Q<MissingProductsStatus>;
  issues: Q<TallyIssues>;
  onOpen: (target: Partial<TallyView> & { tab: TallyTab }) => void;
}) {
  const s = status.q.data;
  const connectorReady = !!s?.configured && !!s.enabled;
  const agingRow = queryState(status.q, true, (d) => (!d.configured || !d.enabled ? "not_configured" : agingState(d.job, d.lastPublishedAt)));
  const salesRow = queryState(salesNow, sales, (d) => (!d.configured ? "not_configured" : salesState(d.job, d.snapshot?.observedAt)));
  const dayEntry = daybookNow.data?.months[0];
  const daybookRow = queryState(daybookNow, daybook, (d) => (!d.configured ? "not_configured" : daybookState(d.months[0]?.job, d.months[0]?.published)));
  const unmatched = dealersNow.data?.summary?.unmatched.length;
  const products = productsNow.data?.products.length;
  const missingRow: SourceState = !sales
    ? "disabled"
    : dealersNow.error && productsNow.error
      ? "error"
      : dealersNow.isLoading || productsNow.isLoading
        ? "loading"
        : dealersNow.data?.configured === false
          ? "not_configured"
          : dealersNow.data?.summary || productsNow.data?.months.length
            ? unmatched || products
              ? "failed"
              : "ok"
            : "empty";
  const issueItems = issues.data?.items.length ?? 0;
  const issuesChecked = !!issues.data;
  const issuesRow: SourceState = issues.error ? "error" : !issuesChecked ? "empty" : issueItems ? "failed" : "ok";
  const issuesNoData = !!issues.data && !issueItems && Object.values(issues.data.sources).every((x) => !["ok", "failed", "running", "error"].includes(x.state));

  return (
    <div className="space-y-4">
      <section className="space-y-1 rounded-lg border p-4" data-overview-connection={connector}>
        <h3 className="flex items-center gap-2 text-base font-semibold">
          <span aria-hidden className={cn("h-2.5 w-2.5 rounded-full", CONNECTOR_DOT[connector])} />
          {CONNECTOR_TEXT[connector]}
        </h3>
        {connector === "stale" && <p className="text-sm">Keep the office connector window open on the awake Tally computer.</p>}
        {connector === "error" && <p role="alert" className="text-sm">{status.q.error?.message}</p>}
        {s?.configured && (
          <dl className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-[auto_1fr]">
            <dt className="text-muted-foreground">Last contact (office connector)</dt>
            <dd>{istTime(s.lastSeenAt) ?? "Waiting for office PC"}</dd>
            <dt className="text-muted-foreground">Last published (Aging)</dt>
            <dd>{istTime(s.lastPublishedAt) ?? "No data published yet"}</dd>
          </dl>
        )}
      </section>

      <section className="rounded-lg border" data-overview-syncs>
        <h3 className="border-b px-4 py-3 text-base font-semibold">Syncs</h3>
        <ul className="divide-y">
          <SyncRow
            name="Aging"
            state={agingRow}
            detail={
              agingRow === "running"
                ? status.progress.message
                : connectorReady
                  ? `Current-month Recovery plans · Last published: ${istTime(s?.lastPublishedAt) ?? "never"}${s?.job?.summary?.held?.length ? ` · ${s.job.summary.held.length} held for review` : ""}`
                  : undefined
            }
            onOpen={() => onOpen({ tab: "aging" })}
          />
          {sales && (
            <SyncRow
              name="Sales"
              state={salesRow}
              detail={`${monthName(lastMonth)} · Last sales read: ${istTime(salesNow.data?.snapshot?.observedAt) ?? "never"}`}
              onOpen={() => onOpen({ tab: "sales", salesMonth: lastMonth })}
            />
          )}
          {daybook && (
            <SyncRow
              name="Daybook"
              state={daybookRow}
              detail={`${monthName(lastMonth)} · Last published: ${istTime(dayEntry?.published?.completedAt) ?? "never"}${dayEntry?.published ? ` · vouchers through ${dayEntry.published.throughDate}` : ""}`}
              onOpen={() => onOpen({ tab: "daybook", daybookFrom: lastMonth, daybookTo: lastMonth })}
            />
          )}
          {sales && (
            <SyncRow
              name="Missing Records"
              state={missingRow}
              stateText={missingRow === "failed" ? "Needs matching" : missingRow === "ok" ? "All matched" : undefined}
              detail={
                [unmatched != null ? `${unmatched.toLocaleString("en-IN")} dealers` : null, products != null ? `${products.toLocaleString("en-IN")} products` : null]
                  .filter(Boolean)
                  .join(" · ") +
                (unmatched != null || products != null ? " without a match" : "") +
                (dealersNow.data?.completedAt ? ` · Last dealer scan: ${istTime(dealersNow.data.completedAt)}` : "")
              }
              onOpen={() => onOpen({ tab: "missing" })}
            />
          )}
          <SyncRow
            name="Issues"
            state={issuesNoData ? "empty" : issuesRow}
            stateText={
              !issuesChecked && !issues.error
                ? "Not checked yet"
                : issuesRow === "failed"
                  ? `${issueItems} to investigate`
                  : issuesRow === "ok" && !issuesNoData
                    ? "No issues found"
                    : undefined
            }
            detail={issuesChecked ? `Last checked: ${istTime(new Date(issues.dataUpdatedAt ?? Date.now()))}` : "Open Issues to check every sync."}
            onOpen={() => onOpen({ tab: "issues" })}
          />
        </ul>
      </section>
    </div>
  );
}

function SyncRow({ name, state, stateText, detail, onOpen }: { name: string; state: SourceState; stateText?: string; detail?: string; onOpen: () => void }) {
  return (
    <li className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between" data-sync-row={name}>
      <div className="min-w-0 space-y-0.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium">{name}</span>
          <span className={cn("rounded-full border px-2 py-0.5 text-xs font-medium", STATE_TONE[state])}>{stateText ?? STATE_TEXT[state]}</span>
        </div>
        {detail && state !== "disabled" && <p className="text-sm text-muted-foreground">{detail}</p>}
      </div>
      <Button type="button" variant="ghost" size="sm" className="self-start sm:self-auto" onClick={onOpen}>
        Open {name} <ChevronRight className="h-4 w-4" />
      </Button>
    </li>
  );
}

/** Setup, office connector address, create access and disable connection — collapsed under Overview. */
function ConnectionSettings({ status, canManageConnector, open, onOpenChange }: {
  status: ReturnType<typeof useTallyStatus>;
  canManageConnector: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const q = status.q;
  const [access, setAccess] = useState<{ agentId: string; token: string } | null>(null);
  const revoke = useMutation({
    mutationFn: () => api.del("/api/tally/setup"),
    onSuccess: () => {
      setAccess(null);
      void q.refetch();
    },
  });
  const setup = useMutation({
    mutationFn: () => api.post<{ agentId: string; token: string }>("/api/tally/setup", {}),
    onSuccess: (r) => {
      setAccess(r);
      void q.refetch();
    },
  });
  return (
    <details
      className="rounded-lg border bg-background p-4"
      open={open || !!access}
      onToggle={(e) => onOpenChange((e.currentTarget as HTMLDetailsElement).open)}
      data-connection-settings
    >
      <summary className="cursor-pointer text-base font-semibold">Connection settings</summary>
      <div className="mt-3 space-y-3 text-sm">
        {q.error && <p role="alert">{q.error.message}</p>}
        {q.data?.configured && q.data.enabled ? (
          <>
            <p>Connector configured.</p>
            {canManageConnector && q.data.connectionAddress && (
              <label className="block">
                Office connector website address
                <input
                  className="block w-full rounded border bg-background p-2"
                  readOnly
                  value={q.data.connectionAddress}
                  onFocus={(event) => event.target.select()}
                />
                <span className="text-xs text-muted-foreground">Use this address in the office connector to receive future test updates.</span>
              </label>
            )}
            {canManageConnector && (
              <Button variant="outline" disabled={revoke.isPending} onClick={() => revoke.mutate()}>
                Disable connection
              </Button>
            )}
          </>
        ) : canManageConnector ? (
          <Button disabled={setup.isPending || q.isLoading || !!q.error} onClick={() => setup.mutate()}>
            Create connector access
          </Button>
        ) : (
          q.data && <p>{q.data.configured ? "Connector disabled." : "Office connector setup is required."}</p>
        )}
        {!canManageConnector && <p className="text-muted-foreground">Only the Super Admin can set up or disable the office connector.</p>}
        {canManageConnector && setup.error && <p role="alert">{setup.error.message}</p>}
        {revoke.error && <p role="alert">{revoke.error.message}</p>}
        {canManageConnector && access && (
          <div className="space-y-2 rounded border p-4">
            <p>This access key is shown once. Enter it only in the office connector&apos;s hidden credential prompt.</p>
            <label className="block">
              Connector ID
              <input className="block w-full border p-2" readOnly value={access.agentId} />
            </label>
            <label className="block">
              Access key
              <input className="block w-full border p-2" readOnly value={access.token} />
            </label>
            <Button variant="outline" onClick={() => setAccess(null)}>
              Hide access key
            </Button>
          </div>
        )}
      </div>
    </details>
  );
}
