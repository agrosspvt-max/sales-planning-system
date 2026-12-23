"use client";

import { useViewState } from "@/features/navigation/history";
import { useDealerNameResolver } from "@/features/dealers/dealer-name-ui";
import { useTaggedDealersFirst } from "@/features/dealers/dealer-table-ui";

import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ReportPeriodPicker } from "./report-period-picker";
import { dealerSummaryRows } from "./dealer-summary-values";
import { ReportFilterDialog } from "./report-filter-dialog";
import { reportPeriodQuery, reportPeriodLabel, type ReportPeriod, type ReportPeriodQuery } from "./report-period-picker-values";
import { useQuery, keepPreviousData } from "@tanstack/react-query";
import { CheckCircle2, ChevronRight, Download, MinusCircle, Users2 } from "lucide-react";
import { api } from "@/lib/api-client";
import { cn, formatCurrency } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/layout/page-header";
import { TabHelp } from "@/components/layout/tab-help";
import { TEAM_DIRECTORY_CRUMB } from "@/components/layout/crumb-trail";
import { RecoveryQualityView } from "@/features/recovery/quality-page";
import { ScrollSectionBar, useScrollUpReveal } from "@/components/layout/scroll-section-bar";
import { NativeSelect } from "@/components/ui/select";
import { LoadingStatus, SkeletonReveal, TableSkeleton } from "@/components/layout/page-skeletons";
import { StaleRegion, StaleStatus, useShownSelection } from "@/components/layout/stale-data";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ClearanceTag } from "@/components/ui/clearance-tag";
import { CategoryBadge } from "@/components/ui/category-badge";
import { CategoryFilter } from "@/components/ui/category-filter";
import { useCategories } from "@/lib/use-categories";
import { categoryForNbv, matchesCategoryFilter, UNCATEGORIZED } from "@/lib/product-category";
import { decodeGroupReport, type GroupReportWire } from "./group-report-transport";
import { GroupDealerPlan } from "./group-dealer-plan";
import { type ReportSeason } from "./group-report-period";
import { GroupRecovery } from "./group-recovery-page";
import { isNegativeTerritoryPlanMetric } from "./group-plan-metrics";
import { downloadGroupPlan, getDealerSummaryColumns, getProductPlanColumns, planViewColumnReview, productColumnTotals, productColumnReview } from "./group-plan-export";
import { DealerSalesDrawer } from "./dealer-sales-drawer";
import { DealerFinancialSummaryTable } from "./dealer-financial-summary-table";
import { productCreditSummary } from "./product-credit-summary";
import { ProductCreditFooter } from "./product-credit-footer";
import { ProductCreditDrawer } from "./product-credit-drawer";
import { PLAN_VIEW_SCOPES, PRODUCT_PLAN_VIEWS, categoryViewRows, dealerSalesIndex, groupedPlanViewRows, viewTotal, type ProductPlanView, type ViewGroup } from "./product-plan-views";
import { ProductGroupDrawer, mixedUnitsTitle } from "./product-group-drawer";
import { useLabelResolver } from "@/features/labels/label-ui";
import type { LabelKey } from "@/features/labels/labels";
import { hasPlanningFigures } from "@/lib/product-row-order";
import { ProductRows } from "./product-rows";
import { ProductDealerDrawer } from "./product-dealer-drawer";
import type { GroupProductPlan } from "./group-plan.server";
import { DEFAULT_RECOVERY_FILTERS, DEFAULT_SALES_FILTERS, liftedField, qualityStateFor, territoryStatesFor, type RecoveryFilters, type SalesFilters } from "./territory-filter-state";

/* ------------------------------- Shared types ----------------------------- */

export type StatusBucket = "approved" | "submitted" | "draft";
export const ALL_BUCKETS: StatusBucket[] = ["approved", "submitted", "draft"];
export const BUCKET_LABEL: Record<StatusBucket, string> = { approved: "Approved", submitted: "Submitted", draft: "Draft" };
/** Editable names (Labels → Territory Plan) for the plan-status buckets; BUCKET_LABEL holds their defaults. */
export const BUCKET_KEY: Record<StatusBucket, LabelKey> = { approved: "territory.filter.approved", submitted: "territory.filter.submitted", draft: "territory.filter.draft" };

export interface OfficerRef { id: string; name: string }
export interface GroupOfficerBreakdown {
  total: number; includedCount: number;
  byBucket: Record<StatusBucket, OfficerRef[]>;
  excluded: { name: string; reason: string }[];
  withUnplannedSales?: OfficerRef[];
  withUnplannedRecovery?: OfficerRef[];
}
type Tab = "territory" | "product" | "dealer-plan" | "recovery" | "quality";
/** The header flip: Territory Sales (Dealer Summary, Product Plan, Dealer Plan) or Territory Recovery (Territory Recovery, Recovery Quality). */
type Mode = "sales" | "recovery";
const MODE_TABS: Record<Mode, { key: Tab; labelKey: LabelKey }[]> = {
  sales: [{ key: "territory", labelKey: "territory.tab.dealerSummary" }, { key: "product", labelKey: "territory.tab.productPlan" }, { key: "dealer-plan", labelKey: "territory.tab.dealerPlan" }],
  recovery: [{ key: "recovery", labelKey: "territory.tab.recovery" }, { key: "quality", labelKey: "territory.tab.recoveryQuality" }],
};
const TAB_HELP: Record<Tab, LabelKey> = {
  territory: "tab_help.territory_plan.territory", product: "tab_help.territory_plan.product", "dealer-plan": "tab_help.territory_plan.dealer_plan",
  recovery: "tab_help.territory_plan.recovery", quality: "tab_help.territory_plan.quality",
};
const MODES: { key: Mode; labelKey: LabelKey }[] = [{ key: "sales", labelKey: "territory.tab.modeSales" }, { key: "recovery", labelKey: "territory.tab.modeRecovery" }];
const qtyFmt = (n: number) => new Intl.NumberFormat("en-IN", { maximumFractionDigits: 6 }).format(n);

/**
 * Territory (Group) Planning dashboard — READ-ONLY analytics. Aggregates across every Sales Officer in
 * the group. All numbers come from ONE server aggregation (getGroupProductPlan); the client never
 * re-computes totals — it only renders and slices them (so the drawer breakdown always sums to the grid).
 */
interface OfficerOpt { id: string; name: string }

/** Who is viewing: admins see every state and can export; a Regional Manager sees their own state;
 * a Sales Officer sees only their own figures (the server enforces the same scope). */
export interface TerritoryAccess { isAdmin: boolean; officer?: OfficerOpt; tallySales?: boolean }

export function GroupPlanPage({ groupId, groupName, showUnplanned = false, recoveryUnplanned = false, access }: { groupId: string; groupName: string; showUnplanned?: boolean; recoveryUnplanned?: boolean; access: TerritoryAccess }) {
  const lockedOfficer = access.officer;
  const [mode, setMode] = useViewState<Mode>("group-plan-page.mode", "sales", "step");
  // Each side of the flip remembers its own tab.
  const [modeTab, setModeTab] = useViewState<Record<Mode, Tab>>("group-plan-page.modeTab", { sales: "territory", recovery: "recovery" }, "step");
  const tab = modeTab[mode];
  const setTab = (next: Tab) => { setModeTab(current => current[mode] === next ? current : { ...current, [mode]: next }); if (next === "quality") setQualityOpened(true); };
  const [period, setPeriod] = useViewState<ReportPeriod | null>("group-plan-page.period", null);
  const [stateIds, setStateIds] = useViewState<string[]>("group-plan-page.stateIds", [groupId]);
  const [officerState, setOfficerId] = useViewState("group-plan-page.officerState", "");
  const officerId = lockedOfficer?.id ?? officerState;
  const [toolbarTarget, setToolbarTarget] = useState<HTMLDivElement | null>(null);
  // Each view's own filters are kept here, so flipping Sales ↔ Recovery (or switching tabs) never resets them.
  const [salesFilters, setSalesFilters] = useViewState<SalesFilters>("group-plan-page.salesFilters", DEFAULT_SALES_FILTERS);
  const [recoveryFilters, setRecoveryFilters] = useViewState<RecoveryFilters>("group-plan-page.recoveryFilters", DEFAULT_RECOVERY_FILTERS);
  // Recovery Quality stays mounted once opened (its Duration / Tag filters are kept); State and Sales Officer are shared.
  const [qualityVisited, setQualityOpened] = useState(false);
  const qualityOpened = qualityVisited || tab === "quality";
  const t = useLabelResolver();
  // The header scrolls away with the page; scrolling back up shows a slim "where am I" bar instead.
  const headerRef = useRef<HTMLDivElement>(null);
  const showSectionBar = useScrollUpReveal(headerRef);
  const { data: reportOptions, error: optionsError } = useQuery<{ states: { id: string; name: string }[]; seasons: ReportSeason[] }>({ queryKey: ["group-report-options", groupId], queryFn: () => api.get(`/api/planning/groups/${groupId}/report-options`) });
  const seasons = reportOptions?.seasons ?? [];
  const states = reportOptions?.states ?? [];
  const allStateIds = access.isAdmin
    ? states.filter(state => state.name.trim().toLowerCase() !== "test").map(state => state.id)
    : [];
  const allStatesSelected = allStateIds.length > 0 && allStateIds.length === stateIds.length
    && allStateIds.every(id => stateIds.includes(id));
  const selectedStateLabel = allStatesSelected
    ? t("territory.action.allStates")
    : states.filter(state => stateIds.includes(state.id)).map(state => state.name).join(", ") || groupName;
  const { data: officers } = useQuery<OfficerOpt[]>({
    enabled: !lockedOfficer,
    queryKey: ["officers", stateIds.join(","), "group-territory"],
    queryFn: async () => (await Promise.all(stateIds.map(id => api.get<OfficerOpt[]>(`/api/users/officers?groupId=${id}&filter=active&roles=all`)))).flat(),
  });
  const seedSeason = seasons.find(season => season.status === "OPEN")?.id || seasons[0]?.id || "";
  const selection = period ?? { kind: "season" as const, seasonId: seedSeason };
  const periodQuery = reportPeriodQuery(selection,seedSeason);
  const periodCaption = reportPeriodLabel(selection,seasons);
  const tabs = MODE_TABS[mode];
  const officerName = lockedOfficer?.name ?? officers?.find(officer => officer.id === officerId)?.name;
  const qualityShared = {
    state: qualityStateFor(stateIds), officer: officerId, officerName, officerLocked: !!lockedOfficer,
    onStateChange: (next: string) => setStateIds(territoryStatesFor(next, allStateIds, groupId)),
    onOfficerChange: (next: string) => { if (!lockedOfficer) setOfficerId(next); },
  };
  const activeTab = tabs.find(item => item.key === tab) ?? tabs[0];
  const activeMode = MODES.find(item => item.key === mode) ?? MODES[0];
  return <div className={cn("space-y-4", tab !== "quality" && "phone-scroll")}>
    <div ref={headerRef} className="phone-page-header">
      <PageHeader pinned={false} crumbs={access.isAdmin ? [TEAM_DIRECTORY_CRUMB, { label: groupName }, { label: "Territory Plan" }]
        : [{ label: "Planning" }, { label: "Sales Planning", href: "/planning/sales" }, { label: groupName }, { label: "Territory Plan" }]}
        title={<span className="sr-only">{`${selectedStateLabel} — Territory Plan`}</span>}>
        <div role="group" aria-label="Territory view" data-territory-mode className="inline-flex flex-wrap gap-0.5 rounded-md border bg-background p-0.5 text-sm">
          {MODES.map(item => <button key={item.key} id={`territory-mode-${item.key}`} type="button" aria-pressed={mode === item.key} onClick={() => setMode(item.key)}
            className={cn("rounded px-3 py-1.5 font-medium transition-colors", mode === item.key ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground")}>{t(item.labelKey)}</button>)}
        </div>
      </PageHeader>
    </div>
    <ScrollSectionBar visible={showSectionBar}>
      <span className="text-muted-foreground">{selectedStateLabel} · {t(activeMode.labelKey)}</span>
      <ChevronRight aria-hidden="true" className="h-3.5 w-3.5 text-muted-foreground" />
      <span className="font-medium">{t(activeTab.labelKey)}</span>
    </ScrollSectionBar>
    {optionsError && <p role="alert" className="text-sm text-destructive">Unable to load report filters. Refresh the page.</p>}
    <div className="flex flex-wrap gap-1 border-b">
      {tabs.map(item => <button key={item.key} id={`territory-tab-${item.key}`} type="button" aria-pressed={tab === item.key} onClick={() => setTab(item.key)} className={cn("border-b-2 px-3 py-2 text-sm font-medium transition-colors",tab === item.key ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}>{t(item.labelKey)}</button>)}
    </div>
    <TabHelp k={TAB_HELP[tab]} />
    <section className="phone-flow space-y-4" aria-labelledby={`territory-tab-${tab}`}>
      {qualityOpened && <div hidden={tab !== "quality"}><RecoveryQualityView key={groupId} initialState={groupId} shared={qualityShared} /></div>}
      {tab !== "quality" && <>
      <div className="phone-menu-row flex flex-wrap items-center gap-2" role="group" aria-label="Report filters">
        <details className="relative">
          <summary className="max-w-52 cursor-pointer truncate rounded-md border bg-background px-3 py-2 text-sm">{t("territory.action.states")}: {selectedStateLabel}</summary>
          <div className="absolute left-0 z-30 mt-1 min-w-48 rounded-md border bg-background p-3 shadow-lg">
            {allStateIds.length > 0 && (
              <button type="button" aria-current={allStatesSelected || undefined}
                className="mb-1 w-full border-b pb-2 text-left text-sm font-medium text-primary hover:underline"
                onClick={() => { if (!allStatesSelected) { setStateIds(allStateIds); setOfficerId(""); } }}>
                {t("territory.action.allStates")}
              </button>
            )}
            {states.map(state => <label key={state.id} className="flex items-center gap-2 py-1 text-sm"><input type="checkbox" checked={stateIds.includes(state.id)} onChange={() => { setOfficerId(""); setStateIds(current => current.includes(state.id) ? current.length > 1 ? current.filter(id => id !== state.id) : current : [...current,state.id]); }} />{state.name}</label>)}
          </div>
        </details>
        {lockedOfficer ? <span className="rounded-md border bg-background px-3 py-2 text-sm">{lockedOfficer.name}</span>
        : <NativeSelect aria-label="Team Member" className="w-48" options={[{ value: "", label: t("territory.action.allTeamMembers") }, ...(officers ?? []).map(officer => ({value:officer.id,label:officer.name}))]} value={officerId} onChange={event => setOfficerId(event.target.value)} />}
        <ReportPeriodPicker value={selection} seasons={seasons} onChange={setPeriod}/>
        <div ref={setToolbarTarget} className="contents"/>
      </div>
      {tab === "recovery" ? <GroupRecovery optionsLoading={!reportOptions && !optionsError} stateIds={stateIds} stateLabel={selectedStateLabel} periodCaption={periodCaption} officerLabel={officerName ?? "All Team Members"} periodQuery={periodQuery} toolbarTarget={toolbarTarget} groupId={groupId} seasonId={periodQuery.seasonId} officerId={officerId} showUnplanned={recoveryUnplanned} filters={recoveryFilters} setFilters={setRecoveryFilters}/>
        : <GroupSalesPlan optionsLoading={!reportOptions && !optionsError} stateIds={stateIds} stateLabel={selectedStateLabel} periodQuery={periodQuery} periodCaption={periodCaption} toolbarTarget={toolbarTarget} dealerPlanView={tab === "dealer-plan"} groupId={groupId} seasonId={periodQuery.seasonId} officerId={officerId} officerLabel={officerName ?? "All Team Members"} showUnplanned={showUnplanned} dealerView={tab === "territory"} canExport={access.isAdmin} canChooseSeasonMetrics={access.isAdmin} tallySales={!!access.tallySales} filters={salesFilters} setFilters={setSalesFilters}/>}
      </>}
    </section>
  </div>;
}

/* ----------------------------- Territory sales ---------------------------- */

function GroupSalesPlan({ optionsLoading = false, stateIds, stateLabel, periodQuery, periodCaption, toolbarTarget, dealerPlanView, groupId, seasonId, officerId = "", officerLabel, showUnplanned = false, dealerView, canExport, canChooseSeasonMetrics, tallySales, filters, setFilters }: {
  optionsLoading?: boolean; stateIds: string[]; stateLabel: string; periodQuery: ReportPeriodQuery; periodCaption: string; toolbarTarget: HTMLElement | null; dealerPlanView: boolean; groupId: string; seasonId: string; officerId?: string; officerLabel: string; showUnplanned?: boolean; dealerView: boolean; canExport: boolean; canChooseSeasonMetrics: boolean; tallySales: boolean;
  /** Owned by the page so they survive the Sales ↔ Recovery flip. */
  filters: SalesFilters; setFilters: React.Dispatch<React.SetStateAction<SalesFilters>>;
}) {
  const [planDealerId, setPlanDealerId] = liftedField(filters, setFilters, "planDealerId");
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState("");
  const dealerName = useDealerNameResolver();
  const t = useLabelResolver();
  const orderDealers = useTaggedDealersFirst();
  const [dealerSort, setDealerSort] = liftedField(filters, setFilters, "dealerSort");
  const [salesComparison, setSalesComparison] = liftedField(filters, setFilters, "salesComparison");
  function sortDealersBy(key: string) {
    setDealerSort((previous) => key === "dealer"
      ? { key, tagsFirst: "tagsFirst" in previous && !previous.tagsFirst }
      : { key, direction: previous.key === key && "direction" in previous && previous.direction === "ascending"
        ? "descending" : "ascending" });
  }
  const [includeUnplanned, setIncludeUnplanned] = liftedField(filters, setFilters, "includeUnplanned");
  const { view, financialYear } = periodQuery;
  const [buckets, setBuckets] = liftedField(filters, setFilters, "buckets");
  // Product Plan "View Type": Product (default), Category (NBV categories) or Plan (seasonal target split).
  const [productView, setProductView] = liftedField(filters, setFilters, "productView");
  const [planViewScope, setPlanViewScope] = liftedField(filters, setFilters, "planViewScope");
  const productTab = !dealerView && !dealerPlanView;
  const activeView: ProductPlanView = productTab ? productView : "product";

  const tableScope = [activeView, planViewScope, dealerView, productTab].join(".");
  const [drawerProductId, setDrawerProductId] = useViewState<string | null>("territory.drawerProductId." + tableScope, null, "panel");
  const [expandedPlanGroups, setExpandedPlanGroups] = useViewState<string[]>("territory.expandedPlanGroups." + tableScope, []);
  const [drawerGroupKey, setDrawerGroupKey] = useViewState<string | null>("territory.drawerGroupKey." + tableScope, null, "panel");
  const [drawerDealerId, setDrawerDealerId] = useViewState<string | null>("territory.drawerDealerId." + tableScope, null, "panel");
  const productTrigger = useRef<HTMLButtonElement>(null);
  const dealerTrigger = useRef<HTMLButtonElement>(null);
  const creditTrigger = useRef<HTMLButtonElement>(null);
  const [creditDrawerOpen, setCreditDrawerOpen] = useState(false);
  useEffect(() => { setCreditDrawerOpen(false); }, [dealerView]);
  const categories = useCategories();
  const [categoryFilter, setCategoryFilter] = liftedField(filters, setFilters, "categoryFilter");
  // Season Baseline mode (default Approved). Show Amounts is a persisted per-user UI preference.
  const [seasonMetricsChoice, setSeasonMetrics] = liftedField(filters, setFilters, "seasonMetrics");
  // Season Metrics is chosen on Product Plan only, so it applies there only (never as a hidden filter on the other tabs).
  const seasonMetrics = productTab ? seasonMetricsChoice : "approved";
  const [showAmounts, setShowAmounts] = useState(false);
  useEffect(() => {
    try { setShowAmounts(localStorage.getItem("territory-plan-show-amounts") === "1"); } catch { /* ignore */ }
  }, []);
  const toggleAmounts = () =>
    setShowAmounts((v) => {
      const next = !v;
      try { localStorage.setItem("territory-plan-show-amounts", next ? "1" : "0"); } catch { /* ignore */ }
      return next;
    });

  const bucketsKey = [...buckets].sort().join(",");
  const params = new URLSearchParams({
    seasonId, states: stateIds.join(","), ...(financialYear ? {financialYear} : {}), buckets: bucketsKey, unplanned: String(includeUnplanned), view,
    fromMonth: periodQuery.fromMonth, toMonth: periodQuery.toMonth,
    ...(periodQuery.calendarFrom ? {calendarFrom:periodQuery.calendarFrom,calendarTo:periodQuery.calendarTo} : {}),
    officerId, seasonMetrics,
  });
  if (dealerView) params.set("dealerSummary","true");
  if (dealerView || dealerPlanView) params.set("groupBy", "dealer");
  if (dealerPlanView) { params.set("dealerPlan", "true"); if (planDealerId) params.set("planDealerId", planDealerId); }
  if (activeView === "plan") params.set("productView", "plan");
  // Product View needs only the table's figures; each product's dealer rows load when its drawer opens.
  const tableParams = new URLSearchParams(params);
  if (productTab && activeView === "product") tableParams.set("detail", "summary");
  const { data, isError, isFetching, isPlaceholderData, refetch } = useQuery<GroupProductPlan>({
    queryKey: ["group-product-plan", groupId, tableParams.toString()],
    refetchInterval: 60000,
    queryFn: async () => decodeGroupReport(await api.get<GroupReportWire>(`/api/planning/groups/${groupId}/product-plan?${tableParams}`)),
    enabled: !!seasonId,
    placeholderData: keepPreviousData,
  });
  // While a new selection loads, the previous table stays (dimmed, inert) only if it has the same shape,
  // and every caption on it keeps naming the selection it belongs to.
  const settled = !!data && !isPlaceholderData;
  const shapeKey = `${dealerView}|${dealerPlanView}|${activeView}|${planViewScope}`;
  const requestedSelection = [stateLabel, officerLabel, periodCaption].join(" · ");
  const shownSelection = useShownSelection(requestedSelection, settled);
  const shownPeriod = useShownSelection(periodCaption, settled);
  const shownShape = useShownSelection(shapeKey, settled);
  const keepPrevious = isPlaceholderData && shownShape === shapeKey;
  const visibleProducts = useMemo(() => data?.products.filter((r) => !(r.nbvPending && categoryFilter) && matchesCategoryFilter(r.nbvPercent, categoryFilter, categories)) ?? [],
    [data?.products, categoryFilter, categories]);
  const drawerProduct = visibleProducts.find((r) => r.productId === drawerProductId);
  const groupedRows = useMemo(() => {
    const dealerProducts = data?.creditDealerProducts ?? [];
    if (activeView === "category") return categoryViewRows(visibleProducts, categories, dealerSalesIndex(visibleProducts, dealerProducts));
    if (activeView === "plan") return groupedPlanViewRows(visibleProducts, dealerProducts, planViewScope);
    return null;
  }, [activeView, visibleProducts, categories, data?.creditDealerProducts, planViewScope]);
  const groupRowKey: Record<string, LabelKey> = {
    planned: "territory.row.planned", unplanned: "territory.row.unplanned", uncategorized: "territory.row.uncategorized",
    "planned-planned-products": "territory.row.plannedProducts",
    "planned-unplanned-products": "territory.row.unplannedProducts",
    "unplanned-unplanned-products": "territory.row.unplannedProducts",
  };
  const translateGroup = (group: ViewGroup): ViewGroup => ({
    ...group,
    label: groupRowKey[group.key] ? t(groupRowKey[group.key]) : group.label,
    children: group.children?.map(translateGroup),
  });
  const viewRows = groupedRows?.map(translateGroup);
  const drawerGroup = viewRows?.flatMap(row => [row, ...(row.children ?? [])]).find(row => row.key === drawerGroupKey);
  const viewLabel = t(PRODUCT_PLAN_VIEWS.find((option) => option.value === activeView)?.labelKey ?? "territory.view.product");
  const planViewScopeLabel = t(PLAN_VIEW_SCOPES.find(option => option.value === planViewScope)!.labelKey);
  const groupedPlan = activeView === "plan" && planViewScope === "both";
  const rowHeading = t(activeView === "category" ? "territory.col.category" : activeView === "plan" ? "territory.col.plan" : "territory.col.product");
  const dealers = useMemo(() => dealerView ? dealerSummaryRows(data?.dealerProducts ?? [], categoryFilter, categories, data?.dealerCredits, data?.openingDealerCredits,data?.openingBalanceAvailable) : [],
    [dealerView, data?.dealerProducts, data?.dealerCredits, data?.openingDealerCredits,data?.openingBalanceAvailable,categoryFilter, categories]);
  const dealerLayout = data?.dealerSummaryLayout;
  const sortedDealers = useMemo(() => {
    const byName = (a: typeof dealers[number], b: typeof dealers[number]) =>
      // Trim so a stray leading space (or non-breaking space) in a stored name can't jump it to the top.
      dealerName(a.dealerId, a.name).trim().localeCompare(dealerName(b.dealerId, b.name).trim(), "en-IN", { sensitivity: "base" });
    const alphabetic = [...dealers].sort(byName);
    if ("tagsFirst" in dealerSort) {
      return dealerSort.tagsFirst ? orderDealers(alphabetic, (row) => row.dealerId) : alphabetic;
    }
    const column = getDealerSummaryColumns(dealerLayout, salesComparison).find(({ key }) => key === dealerSort.key);
    if (!column) return alphabetic;
    const sign = dealerSort.direction === "ascending" ? 1 : -1;
    return alphabetic.sort((a, b) => {
      const aMissing = column.available?.(a) === false;
      const bMissing = column.available?.(b) === false;
      if (aMissing || bMissing) return Number(aMissing) - Number(bMissing);
      return sign * (column.value(a) - column.value(b));
    });
  }, [dealers, dealerName, dealerSort, dealerLayout, orderDealers, salesComparison]);
  const productCredits = !dealerView && data?.creditDealerProducts && data.dealerCredits
    ? productCreditSummary(visibleProducts.reduce((sum, row) => sum + row.actual.amount, 0),
        visibleProducts.reduce((sum, row) => sum + row.actual.nbv, 0),
        data.creditDealerProducts, data.dealerCredits, categoryFilter, categories)
    : undefined;
  const hasCreditOnlyData = productCredits?.dealers.some((dealer) => dealer.creditAdjustment?.notes.length || dealer.actualSalesAvailable === false);
  const drawerDealer = dealers.find((dealer) => dealer.dealerId === drawerDealerId);

  const toggleBucket = (b: StatusBucket) =>
    setBuckets((prev) => {
      const next = prev.includes(b) ? prev.filter((x) => x !== b) : [...prev, b];
      return next.length || includeUnplanned ? next : prev; // keep at least one selected
    });

  if (!seasonId) return optionsLoading ? <TerritoryTableLoading label="Loading territory plan…" />
    : <p className="rounded-md border border-dashed bg-muted/20 p-4 text-sm text-muted-foreground">Choose a season to view the {dealerView ? "Territory Plan" : "Product Plan"}.</p>;
  if (isError && !data) return (
    <p role="alert" className="rounded-md border p-4 text-sm">
      Unable to load the {dealerView ? "Territory Plan" : "Product Plan"}.{" "}
      <button type="button" className="text-primary underline" onClick={() => void refetch()}>Try again</button>
    </p>
  );
  if (!data) return <TerritoryTableLoading label={`Loading ${requestedSelection}…`} />;

  const productColumns = getProductPlanColumns(showAmounts);
  const totals = productColumnTotals(visibleProducts, productColumns);
  // Grouped views check all visible units before showing a combined footer quantity.
  const reviewRows = viewRows ? [viewTotal(viewRows)] : visibleProducts;
  const unavailableColumns = Object.fromEntries(productColumns.flatMap(column => {
    const review = reviewRows.map(row => productColumnReview(row, column.key)).find(Boolean);
    return review ? [[column.key, review]] : [];
  }));
  // Captions follow the data on screen (the previous selection while a new one loads).
  const periodLabel = shownPeriod;
  const selectedPeriodLabel = shownPeriod;
  const seasonSpan = showAmounts ? 10 : 5;
  const plansLabel = [...data.filter.buckets.map((b) => t(BUCKET_KEY[b])), ...(data.filter.includeUnplanned ? [t("territory.filter.unplanned")] : [])].join(", ");
  const baselineLabel = seasonMetrics === "approved" ? t("territory.view.approvedBaseline") : t("territory.view.followFilters");

  async function exportPlan() {
    if (!data || isPlaceholderData || exporting) return;
    const category = categoryFilter === UNCATEGORIZED ? "Uncategorized" :
      categories.find((item) => item.id === categoryFilter)?.name ?? "All Categories";
    const context = {
      group: data.groupName,
      season: data.seasonName,
      period: selectedPeriodLabel,
      officer: officerLabel,
      plans: plansLabel,
      category,
    };

    setExportError("");
    setExporting(true);
    try {
      if (dealerPlanView) {
        const { durationColumns, durationValues, durationReview } = await import("./dealer-duration-values");
        const xlsx = await import("xlsx");
        const rows = (data.dealerProducts ?? []).filter(row => (!planDealerId || row.dealerId === planDealerId) && !(row.nbvPending && categoryFilter) && matchesCategoryFilter(row.nbvPercent, categoryFilter, categories));
        const sheet = xlsx.utils.aoa_to_sheet([[data.groupName, data.seasonName, selectedPeriodLabel, officerLabel, plansLabel, category], [t("territory.summary.dealer"), t("territory.col.product"), ...durationColumns.map((column) => t(column.labelKey))], ...rows.map(row => [dealerName(row.dealerId,row.name), row.productName, ...durationValues(row).map((value,index) => durationReview(row,index) ?? value)])]);
        const book = xlsx.utils.book_new(); xlsx.utils.book_append_sheet(book,sheet,"Dealer Plan"); xlsx.writeFile(book,"Dealer Plan.xlsx");
      } else if (dealerView) {
        const rows = sortedDealers.map((row) => ({ ...row, name: dealerName(row.dealerId, row.name) }));
        await downloadGroupPlan({ ...context, label: t, view: "dealer", rows,layout:data.dealerSummaryLayout,comparison:salesComparison });
      } else {
        await downloadGroupPlan({ ...context, label: t, view: "product", showAmounts, baseline: baselineLabel, creditSummary: productCredits,
          ...(viewRows ? {
            rows: viewRows.map(row => ({ ...row, productName: row.label })),
            rowLabel: rowHeading,
            viewLabel: activeView === "plan" ? `${viewLabel} · ${planViewScopeLabel}` : viewLabel,
          } : { rows: visibleProducts }) });
      }
    } catch {
      setExportError("Couldn’t export the plan. Try again.");
    } finally {
      setExporting(false);
    }
  }

  const extraCount = Number(categoryFilter !== "") + Number(includeUnplanned) + Number(buckets.join(",") !== "approved") + Number(seasonMetrics !== "approved") + Number(activeView !== "product") + Number(activeView === "plan" && planViewScope !== "both");
  const resetFilters = () => { setCategoryFilter(""); setIncludeUnplanned(false); setBuckets(["approved"]); setSeasonMetrics("approved"); setProductView("product"); setPlanViewScope("both"); };
  const toolbar = <>
    <ReportFilterDialog title={t("territory.action.moreFilters")} count={extraCount} onReset={resetFilters}>
      <StatusFilter compact buckets={buckets} onToggle={toggleBucket} unplanned={showUnplanned ? {checked:includeUnplanned,onToggle:()=>{if(includeUnplanned&&!buckets.length)setBuckets(["approved"]);setIncludeUnplanned(!includeUnplanned);}} : undefined}/>
      <label className="block space-y-1 text-sm"><span>{t("territory.filter.category")}</span><CategoryFilter categories={categories} value={categoryFilter} onChange={setCategoryFilter} className="w-full"/></label>
      {productTab && <div className="space-y-1 text-sm">
        <label className="block space-y-1"><span>{t("territory.filter.viewType")}</span><NativeSelect aria-label={t("territory.filter.viewType")} value={productView} onChange={event=>setProductView(event.target.value as ProductPlanView)} options={PRODUCT_PLAN_VIEWS.map((option) => ({ value: option.value, label: t(option.labelKey) }))}/></label>
        {productView === "plan" && (
          <fieldset className="space-y-1 pt-2">
            <legend className="sr-only">{t("territory.view.planGrouping")}</legend>
            <div className="flex flex-wrap gap-x-4 gap-y-2">
              {PLAN_VIEW_SCOPES.map(option => (
                <label key={option.value} className="inline-flex cursor-pointer items-center gap-1.5">
                  <input type="radio" name="territory-plan-view-breakdown" value={option.value}
                    checked={planViewScope === option.value} onChange={() => setPlanViewScope(option.value)} />
                  {t(option.labelKey)}
                </label>
              ))}
            </div>
          </fieldset>
        )}
      </div>}
      {/* Season Metrics is admin-only; RM and Sales Officers always see the Approved Baseline (enforced by the API too). */}
      {canChooseSeasonMetrics && !dealerView && !dealerPlanView && <label className="block space-y-1 text-sm"><span>{t("territory.filter.seasonMetrics")}</span><NativeSelect value={seasonMetrics} onChange={event=>setSeasonMetrics(event.target.value as "approved"|"filters")} options={[{value:"approved",label:t("territory.view.approvedBaseline")},{value:"filters",label:t("territory.view.followFilters")}]}/></label>}
    </ReportFilterDialog>
    {!dealerView && !dealerPlanView && <details className="relative"><summary className="cursor-pointer rounded-md border bg-background px-3 py-2 text-sm">{t("territory.action.display")}</summary><div className="absolute right-0 z-30 mt-1 w-44 rounded-md border bg-background p-3 shadow-lg"><label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={showAmounts} onChange={toggleAmounts}/>{t("territory.action.showAmounts")}</label></div></details>}
        {canExport && <Button
          type="button"
          variant="outline"
          className="shrink-0"
          onClick={() => void exportPlan()}
          disabled={exporting || isPlaceholderData || (dealerPlanView ? !planDealerId || !data.dealerProducts?.length : dealerView ? dealers.length === 0 : visibleProducts.length === 0 && !hasCreditOnlyData)}
        >
          <Download className="h-4 w-4" aria-hidden="true" />
          {exporting ? "Exporting…" : t("territory.action.exportExcel")}
        </Button>}
  </>;
  return (
    <div className="phone-flow space-y-3">
      {toolbarTarget ? createPortal(toolbar,toolbarTarget) : <div className="flex flex-wrap gap-2">{toolbar}</div>}
      <div className="phone-menu-row-low flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <OfficersBadge officers={data.officers}/><span>{plansLabel}</span>
        {categoryFilter && <button className="rounded-full border px-2 py-1" aria-label="Remove category filter" onClick={()=>setCategoryFilter("")}>{categories.find(category=>category.id===categoryFilter)?.name ?? t("territory.row.uncategorized")} ×</button>}
        {extraCount>0&&<button className="text-primary underline" onClick={resetFilters}>{t("territory.action.resetFilters")}</button>}
        {isFetching && !isPlaceholderData && <span>updating…</span>}
      </div>
      {isPlaceholderData && (keepPrevious ? <StaleStatus shown={shownSelection} requested={requestedSelection} />
        : <LoadingStatus>Loading {requestedSelection}…</LoadingStatus>)}
      {exportError&&<p role="alert" className="text-sm text-destructive">{exportError}</p>}
      {(dealerView || !dealerPlanView && productCredits) && <details className="text-xs text-muted-foreground"><summary className="cursor-pointer">ⓘ About these figures</summary><div className="mt-2 space-y-2">
      {!dealerView && !dealerPlanView && productCredits && <p className="text-xs text-muted-foreground">Product rows retain their figures. Net Sales NBV uses the NBV proportion of the original totals after credit-note deductions.{productCredits.reason && ` ${productCredits.reason}`}</p>}
      {dealerView && data.dealerCredits && (
        <p className="text-xs text-muted-foreground">
          {categoryFilter ? "Category views show product figures. Select All Categories to include credit notes without products."
            : "Actual Sales includes additional credit notes. Dealer NBV uses each dealer's proportion; Total NBV uses the proportion of total sales and NBV before these credits."}
          {dealers.some((dealer) => dealer.actualSalesAvailable === false || dealer.actualNbvAvailable === false)
            && " A dash marks an unavailable net figure; open the dealer details for the reason."}
        </p>
      )}
      </div></details>}
      {productTab && activeView === "plan" && <p className="text-xs text-muted-foreground">
        {planViewScope === "both"
          ? "Planned dealers have at least one product in an approved seasonal plan. Expand a row for the product split."
          : planViewScope === "dealers"
            ? "Planned dealers have at least one product in an approved seasonal plan. Click a row to see its dealers."
            : "A product is planned for a dealer when it appears in that dealer’s approved seasonal plan. Click a row to see its products."}
      </p>}
      {productTab && activeView === "category" && <p className="text-xs text-muted-foreground">Category View · each row adds up its products. Click a category for its products, highest sales first.</p>}
      {dealerView && data.dealerSummaryLayout === "month" && <p className="text-xs text-muted-foreground">{data.openingBalanceAvailable===false ? "Season pending is unavailable because no configured season covers this month." : "Season pending is the opening balance: seasonal target less net actuals through the previous month’s last date."}</p>}
      {isPlaceholderData && !keepPrevious ? (
        <TerritoryTableLoading />
      ) : <StaleRegion stale={isPlaceholderData} className="phone-flow">{dealerPlanView ? (
        <GroupDealerPlan options={data.dealerOptions ?? []} dealerId={planDealerId} onDealerChange={setPlanDealerId} rows={(data.dealerProducts ?? []).filter(row => !(row.nbvPending && categoryFilter) && matchesCategoryFilter(row.nbvPercent, categoryFilter, categories))} periodLabel={`${selectedPeriodLabel} · ${data.seasonName}`} />
      ) : dealerView ? (
        <DealerFinancialSummaryTable
          rows={sortedDealers}
          sort={dealerSort}
          onSort={sortDealersBy}
          comparison={salesComparison}
          onComparisonChange={setSalesComparison}
          scrollBox
          layout={data.dealerSummaryLayout}
          emptyMessage="No sales or plan data for this selection."
          onDealerSelect={(dealerId, trigger) => {
            dealerTrigger.current = trigger;
            setDrawerDealerId(dealerId);
          }}
        />
      ) : visibleProducts.length === 0 && !hasCreditOnlyData ? (
        <div className="rounded-lg border bg-background p-10 text-center text-sm text-muted-foreground">No sales or plan data for this selection.</div>
      ) : (
        // The table scrolls inside its own box (both directions) so the page header, filters and tabs
        // stay put; the column headings, Product column and totals stay pinned inside it. On phones the
        // whole page is that box (see "phone-scroll" in globals.css).
        <div className="phone-flow-table max-h-[calc(100dvh-14rem)] overflow-auto rounded-lg border bg-background">
          <Table stickyFirstColumn stickyHeader stickyFooter externalScroll>
            <TableHeader>
              {/* Grouping row: SEASON BASELINE never changes with the period; THIS PERIOD + FINANCIALS do. */}
              <TableRow className="text-[11px] uppercase tracking-wide text-muted-foreground">
                <TableHead className={groupedPlan ? "min-w-60" : "min-w-[170px]"} />
                <TableHead className="border-l text-center" colSpan={seasonSpan}>{t("territory.section.seasonBaseline")} · {t(seasonMetrics === "approved" ? "territory.section.baselineApproved" : "territory.section.baselineFilters")}</TableHead>
                <TableHead className="border-l text-center" colSpan={2}>{t("territory.section.thisPeriod")} · {periodLabel}</TableHead>
                <TableHead className="border-l text-center" colSpan={4}>{t("territory.section.financials")} · {periodLabel}</TableHead>
              </TableRow>
              <TableRow>
                <TableHead className={groupedPlan ? "min-w-60" : "min-w-[170px]"}>{rowHeading}</TableHead>
                {productColumns.map((column) => (
                  <TableHead key={column.key} className={cn("text-right", column.sectionStart && "border-l")} title={column.title}>
                    {t(column.labelKey)}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {viewRows ? viewRows.flatMap(group => {
                const expanded = expandedPlanGroups.includes(group.key);
                const children = expanded ? group.children ?? [] : [];
                return [
                  { group, child: false, lastChild: false, expanded },
                  ...children.map((child, index) => ({ group: child, child: true, lastChild: index === children.length - 1, expanded: false })),
                ];
              }).map(({ group, child, lastChild, expanded }) => (
                <TableRow key={group.key}
                  data-plan-branch={child ? group.key.endsWith("-unplanned-products") ? "unplanned" : "planned" : undefined}
                  className={cn(group.children && "bg-muted/40")}>
                  <TableCell className={cn("font-medium", child && "pl-10")}>
                    {expanded && <span aria-hidden="true" className="pointer-events-none absolute bottom-0 left-[19px] top-[calc(50%+8px)] border-l border-muted-foreground/60" />}
                    {child && (
                      <span aria-hidden="true" className={cn("pointer-events-none absolute left-[19px] top-0 w-3.5 border-l border-muted-foreground/60", lastChild ? "bottom-1/2 border-b" : "bottom-0")}>
                        {!lastChild && <span className="absolute top-1/2 w-full border-t border-muted-foreground/60" />}
                      </span>
                    )}
                    <button type="button" className={cn("inline-flex items-center gap-1.5 text-left hover:underline",
                      group.children && "font-semibold", child ? "whitespace-nowrap" : !group.children && "flex-wrap")}
                      aria-expanded={group.children ? expanded : undefined}
                      aria-haspopup={group.children ? undefined : "dialog"}
                      onClick={() => {
                        if (group.children) {
                          setExpandedPlanGroups(previous => previous.includes(group.key)
                            ? previous.filter(key => key !== group.key) : [...previous, group.key]);
                          return;
                        }
                        setDrawerProductId(null);
                        setDrawerGroupKey(group.key);
                      }}>
                      {group.children && <ChevronRight aria-hidden="true" className={cn("h-3.5 w-3.5 shrink-0 text-primary", expanded && "rotate-90")} />}
                      <span className={cn("text-primary", child && "text-[color:var(--plan-branch-text)]")}>{group.label}</span>
                      {group.category && <CategoryBadge category={group.category} />}
                      <span className="shrink-0 text-xs font-normal text-muted-foreground">({group.dealerCount ?? group.products.length})</span>
                      {!group.children && <ChevronRight aria-hidden="true" className={cn("h-3.5 w-3.5 shrink-0 text-primary", child && "text-[color:var(--plan-branch-text)]")} />}
                    </button>
                  </TableCell>
                  {productColumns.map((column) => {
                    const value = column.value(group);
                    return (
                      <TableCell key={column.key} title={mixedUnitsTitle(group, column.key)} className={cn("text-right tabular-nums",
                        column.sectionStart && "border-l", column.muted && "text-muted-foreground",
                        column.comparison && isNegativeTerritoryPlanMetric(value) && "text-destructive")}>
                        {planViewColumnReview(group, column.key) ?? (column.format === "currency" ? formatCurrency(value) : qtyFmt(value))}
                      </TableCell>
                    );
                  })}
                </TableRow>
              )) : (
              <ProductRows rows={visibleProducts} nameOf={(r) => r.productName} idOf={(r) => r.productId} columns={productColumns.length + 1}
                scope={`${params.toString()}|${categoryFilter}|${activeView}`}
                hasValues={(r) => hasPlanningFigures(r.seasonQty, r.plannedAllMonths, r.remaining, r.seasonSales, r.pendingSales,
                  r.seasonAmount, r.plannedAllMonthsAmount, r.remainingAmount, r.seasonSalesAmount, r.pendingAmount,
                  ...Object.values(r.total), ...Object.values(r.actual))}>
              {(r) => (
                <TableRow key={r.productId}>
                  <TableCell className="font-medium">
                    <button className="inline-flex flex-wrap items-center gap-1 text-left hover:underline" aria-haspopup="dialog"
                      onClick={(event) => { productTrigger.current = event.currentTarget; setDrawerProductId(r.productId); }}>
                      <span className={r.isClearance ? "text-warning" : "text-primary"}>{r.productName}</span>{r.isClearance && <ClearanceTag qty={r.clearanceQty} />}
                      {!r.nbvPending && <CategoryBadge category={categoryForNbv(r.nbvPercent, categories)} />} <ChevronRight className="h-3.5 w-3.5 text-primary" />
                    </button>
                    {r.reviewNotice && <p role="status" className="mt-1 text-xs text-warning">{r.reviewNotice}</p>}
                  </TableCell>
                  {productColumns.map((column) => {
                    const value = column.value(r);
                    return (
                      <TableCell key={column.key} className={cn("text-right tabular-nums",
                        column.sectionStart && "border-l", column.muted && "text-muted-foreground",
                        column.comparison && isNegativeTerritoryPlanMetric(value) && "text-destructive")}>
                        {productColumnReview(r, column.key) ?? (column.format === "currency" ? formatCurrency(value) : qtyFmt(value))}
                      </TableCell>
                    );
                  })}
                </TableRow>
              )}</ProductRows>)}
            </TableBody>
            <ProductCreditFooter columns={productColumns} totals={totals} summary={productCredits} unavailableColumns={unavailableColumns}
              onOpenCredits={(trigger) => { creditTrigger.current = trigger; setDrawerProductId(null); setCreditDrawerOpen(true); }} />
          </Table>
        </div>
      )}</StaleRegion>}

      {!dealerView && !dealerPlanView && !isPlaceholderData && creditDrawerOpen && productCredits && (
        <ProductCreditDrawer key={params.toString() + categoryFilter} summary={productCredits}
          periodLabel={`${selectedPeriodLabel} · ${data.seasonName} · ${officerLabel} · ${plansLabel} · ${categoryFilter ? categories.find((category) => category.id === categoryFilter)?.name ?? "Uncategorized" : "All Categories"}`}
          onClose={() => setCreditDrawerOpen(false)} trigger={creditTrigger.current} />
      )}
      {dealerView && !isPlaceholderData && drawerDealer && (
        <DealerSalesDrawer
          key={drawerDealer.dealerId}
          groupId={groupId}
          queryParams={params.toString()}
          categoryFiltered={!!categoryFilter}
          dealer={drawerDealer}
          periodLabel={`${selectedPeriodLabel} · ${data.seasonName}`}
          onClose={() => setDrawerDealerId(null)}
          trigger={dealerTrigger.current}
          billWise={tallySales}
        />
      )}
      {productTab && !isPlaceholderData && drawerGroup && (
        <ProductGroupDrawer
          key={drawerGroup.key}
          group={drawerGroup}
          columns={productColumns}
          rowHeading={`${viewLabel} · ${rowHeading}`}
          filterLabel={`${selectedPeriodLabel} · ${data.seasonName} · ${plansLabel}`}
          periodLabel={`${selectedPeriodLabel} · ${plansLabel}`}
          onClose={() => setDrawerGroupKey(null)}
        />
      )}
      {productTab && !isPlaceholderData && drawerProduct && (
        <ProductDealerDrawer
          key={drawerProduct.productId}
          product={drawerProduct}
          groupId={groupId}
          queryParams={params.toString()}
          filterLabel={[data.groupName, officerLabel, selectedPeriodLabel, plansLabel].filter(Boolean).join(" · ")}
          baselineLabel={t(seasonMetrics === "approved" ? "territory.section.baselineApproved" : "territory.section.baselineFilters")}
          onClose={() => setDrawerProductId(null)}
          trigger={productTrigger.current}
        />
      )}
    </div>
  );
}

/** Territory table outline for a first load or a change of table shape (tab or view type). */
function TerritoryTableLoading({ label }: { label?: string }) {
  return (
    <div className="space-y-2" aria-busy="true">
      {label && <LoadingStatus>{label}</LoadingStatus>}
      <SkeletonReveal>
        <TableSkeleton columns={[{ label: "", width: "w-40" }, ...Array.from({ length: 7 }, () => ({ label: "", width: "w-16", numeric: true }))]} rows={10} />
      </SkeletonReveal>
    </div>
  );
}

/* ------------------------------ Status filter ----------------------------- */

export function StatusFilter({ buckets, onToggle, unplanned, compact = false }: {
  compact?: boolean;
  buckets: StatusBucket[];
  onToggle: (b: StatusBucket) => void;
  unplanned?: { checked: boolean; onToggle: () => void; title?: string };
}) {
  const t = useLabelResolver();
  return (
    <div className={cn("items-center gap-3 text-sm", compact ? "flex flex-wrap" : "inline-flex rounded-md border bg-background px-3 py-1.5")}>
      <span className="font-medium text-muted-foreground">{t("territory.filter.includedPlans")}</span>
      {ALL_BUCKETS.map((b) => (
        <label key={b} className="flex cursor-pointer items-center gap-1.5"
          title={b === "approved" ? "Dealers with a product in an approved seasonal plan" : undefined}>
          <input type="checkbox" className="h-4 w-4" checked={buckets.includes(b)} onChange={() => onToggle(b)} />
          {t(BUCKET_KEY[b])}
        </label>
      ))}
      {unplanned && (
        <label className="flex cursor-pointer items-center gap-1.5" title={unplanned.title ?? "Sales of dealers not in an approved seasonal plan"}>
          <input type="checkbox" className="h-4 w-4" checked={unplanned.checked} onChange={unplanned.onToggle} />
          {t("territory.filter.unplanned")}
        </label>
      )}
    </div>
  );
}

/* ---------------------------- Officer summary ----------------------------- */

const BUCKET_DOT: Record<StatusBucket, string> = { approved: "text-emerald-600", submitted: "text-amber-500", draft: "text-muted-foreground" };

export function OfficersBadge({ officers }: { officers: GroupOfficerBreakdown }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const t = useLabelResolver();
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);

  return (
    <div ref={ref} className="relative" onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}>
      <button type="button" onClick={() => setOpen((o) => !o)} className="inline-flex items-center gap-1.5 rounded-md border bg-secondary px-2 py-0.5 text-xs font-medium text-secondary-foreground hover:bg-secondary/80">
        <Users2 className="h-3.5 w-3.5" /> {t("territory.action.officers")}: {officers.includedCount} / {officers.total}
      </button>
      {open && (
        <div className="absolute left-0 top-full z-20 mt-1 w-72 rounded-md border bg-popover p-3 text-xs shadow-md">
          {ALL_BUCKETS.map((b) => (
            <div key={b} className="mb-2">
              <div className="mb-1 flex items-center gap-1.5 font-semibold text-foreground">
                <CheckCircle2 className={cn("h-3.5 w-3.5", BUCKET_DOT[b])} /> {t(BUCKET_KEY[b])} ({officers.byBucket[b].length})
              </div>
              {officers.byBucket[b].length === 0 ? (
                <p className="pl-5 text-muted-foreground">None</p>
              ) : (
                <ul className="space-y-0.5 pl-5">
                  {officers.byBucket[b].map((o) => <li key={o.id} className="truncate text-foreground">{o.name}</li>)}
                </ul>
              )}
            </div>
          ))}
          {!!officers.withUnplannedSales?.length && (
            <div>
              <div className="text-xs font-medium">Unplanned sales ({officers.withUnplannedSales.length})</div>
              <ul>{officers.withUnplannedSales.map((officer) => <li key={officer.id}>{officer.name}</li>)}</ul>
            </div>
          )}
          {!!officers.withUnplannedRecovery?.length && (
            <div>
              <div className="text-xs font-medium">Unplanned recovery ({officers.withUnplannedRecovery.length})</div>
              <ul>{officers.withUnplannedRecovery.map((officer) => <li key={officer.id}>{officer.name}</li>)}</ul>
            </div>
          )}
          <div className="mt-1 border-t pt-1.5">
            <div className="mb-1 flex items-center gap-1.5 font-semibold text-foreground"><MinusCircle className="h-3.5 w-3.5 text-muted-foreground" /> Not Included ({officers.excluded.length})</div>
            {officers.excluded.length === 0 ? (
              <p className="pl-5 text-muted-foreground">None — every officer contributes.</p>
            ) : (
              <ul className="space-y-0.5 pl-5">
                {officers.excluded.map((o) => <li key={o.name}><span className="text-foreground">{o.name}</span><span className="text-muted-foreground"> — {o.reason}</span></li>)}
              </ul>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
