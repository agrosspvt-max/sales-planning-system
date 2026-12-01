"use client";
import { DealerName, useDealerNameResolver } from "@/features/dealers/dealer-name-ui";
import { DealerOrder, useTaggedDealersFirst } from "@/features/dealers/dealer-table-ui";

import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ReportPeriodPicker } from "./report-period-picker";
import { dealerSummaryRows } from "./dealer-summary-values";
import { ReportFilterDialog } from "./report-filter-dialog";
import { reportPeriodQuery, reportPeriodLabel, type ReportPeriod, type ReportPeriodQuery } from "./report-period-picker-values";
import { useQuery, keepPreviousData } from "@tanstack/react-query";
import { CheckCircle2, ChevronRight, Download, MinusCircle, Users2, X } from "lucide-react";
import { api } from "@/lib/api-client";
import { cn, formatCurrency } from "@/lib/utils";
import { type PlanningMode } from "@/lib/calc";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/layout/page-header";
import { NativeSelect } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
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
import { downloadGroupPlan, getProductPlanColumns, productColumnTotals, productColumnReview } from "./group-plan-export";
import { DealerSalesDrawer } from "./dealer-sales-drawer";
import { DealerFinancialSummaryTable } from "./dealer-financial-summary-table";
import { type DealerProductFinancialRow } from "./group-dealer-summary";
import type { DealerCreditRecord } from "./dealer-credit-adjustments";
import { productCreditSummary } from "./product-credit-summary";
import { ProductCreditFooter } from "./product-credit-footer";
import { ProductCreditDrawer } from "./product-credit-drawer";
import { PRODUCT_PLAN_VIEWS, categoryViewRows, dealerSalesIndex, planViewRows, viewTotal, type PlanSplit, type ProductPlanView } from "./product-plan-views";
import { ProductGroupDrawer, mixedUnitsTitle } from "./product-group-drawer";
import { useLabelResolver } from "@/features/labels/label-ui";
import type { LabelKey } from "@/features/labels/labels";
import { hasPlanningFigures } from "@/lib/product-row-order";
import { ProductRows } from "./product-rows";

/* ------------------------------- Shared types ----------------------------- */

export type StatusBucket = "approved" | "submitted" | "draft";
export const ALL_BUCKETS: StatusBucket[] = ["approved", "submitted", "draft"];
export const BUCKET_LABEL: Record<StatusBucket, string> = { approved: "Approved", submitted: "Submitted", draft: "Draft" };
/** Editable names (Labels → Territory Plan) for the plan-status buckets; BUCKET_LABEL holds their defaults. */
export const BUCKET_KEY: Record<StatusBucket, LabelKey> = { approved: "territory.filter.approved", submitted: "territory.filter.submitted", draft: "territory.filter.draft" };

interface Contribution {
  bucket: StatusBucket; officerId: string; officerName: string; dealerId: string; dealerName: string;
  planId: string; planType: "SEASONAL" | "MONTHLY"; version: number; status: string;
  monthId: string | null; monthName: string | null; qty: number; amount: number; nbv: number;
}
interface BucketTotal { qty: number; amount: number; nbv: number; officerCount: number }
interface DrawerMeasure { qty: number; amount: number; nbv: number }
type DrawerBucket = StatusBucket | "unplanned";
const DRAWER_BUCKETS: DrawerBucket[] = [...ALL_BUCKETS, "unplanned"];

interface DrawerContribution {
  bucket: DrawerBucket; officerId: string; officerName: string; dealerId: string; dealerName: string;
  seasonPlan: DrawerMeasure; seasonSales: DrawerMeasure; periodSales: DrawerMeasure;
}
type MetricMode = "seasonPlan" | "seasonSales" | "periodSales";
interface GroupProductRow {
  nbvPending?: boolean;
  reviewNotice?: string;
  seasonSalesUnits?: { unit: string; quantity: number }[];
  periodSalesUnits?: { unit: string; quantity: number }[];
  productId: string; productName: string; technicalName: string | null; rate: number; nbvPercent: number;
  isClearance?: boolean; clearanceQty?: number | null;
  // Season Baseline (always the complete season; APPROVED by default). Qty + amount (Show Amounts).
  seasonQty: number; plannedAllMonths: number; remaining: number; seasonSales: number; pendingSales: number;
  seasonAmount: number; plannedAllMonthsAmount: number; remainingAmount: number; seasonSalesAmount: number; pendingAmount: number;
  // Period-level (respond to Seasonal Total / Specific Month / Month Range).
  total: { qty: number; amount: number; nbv: number };   // This Period Plan (qty) + Plan Amount/NBV
  actual: { qty: number; amount: number; nbv: number };  // This Period Sold (qty) + Actual Amount/NBV
  byBucket: Record<StatusBucket, BucketTotal>;
  contributions: Contribution[];
  drawer: DrawerContribution[];
  planSplit?: PlanSplit;
}
export interface OfficerRef { id: string; name: string }
export interface GroupOfficerBreakdown {
  total: number; includedCount: number;
  byBucket: Record<StatusBucket, OfficerRef[]>;
  excluded: { name: string; reason: string }[];
  withUnplannedSales?: OfficerRef[];
  withUnplannedRecovery?: OfficerRef[];
}
interface GroupProductPlan {
  groupName: string; seasonName: string; monthlyMode: PlanningMode; seasonalMode: PlanningMode;
  filter: { buckets: StatusBucket[]; includeUnplanned?: boolean; view: "total" | "month" | "range"; monthIds: string[] };
  officers: GroupOfficerBreakdown;
  months: { id: string; name: string; order: number }[];
  packSizes: { id: string; name: string }[];
  products: GroupProductRow[];
  dealerProducts?: DealerProductFinancialRow[];
  dealerOptions?: { id: string; name: string }[];
  dealerCredits?: DealerCreditRecord[];
  openingDealerCredits?: DealerCreditRecord[];
  openingBalanceAvailable?: boolean;
  dealerSummaryLayout?: "season"|"month"|"range";
  creditDealerProducts?: DealerProductFinancialRow[];
}

type Tab = "territory" | "product" | "dealer-plan" | "recovery";
const qtyFmt = (n: number) => new Intl.NumberFormat("en-IN", { maximumFractionDigits: 6 }).format(n);

/**
 * Territory (Group) Planning dashboard — READ-ONLY analytics. Aggregates across every Sales Officer in
 * the group. All numbers come from ONE server aggregation (getGroupProductPlan); the client never
 * re-computes totals — it only renders and slices them (so the drawer breakdown always sums to the grid).
 */
interface OfficerOpt { id: string; name: string }

/** Who is viewing: admins see every state and can export; a Regional Manager sees their own state;
 * a Sales Officer sees only their own figures (the server enforces the same scope). */
export interface TerritoryAccess { canExport: boolean; officer?: OfficerOpt; tallySales?: boolean }

export function GroupPlanPage({ groupId, groupName, showUnplanned = false, recoveryUnplanned = false, access = { canExport: true } }: { groupId: string; groupName: string; showUnplanned?: boolean; recoveryUnplanned?: boolean; access?: TerritoryAccess }) {
  const lockedOfficer = access.officer;
  const [tab, setTab] = useState<Tab>("territory");
  const [period, setPeriod] = useState<ReportPeriod | null>(null);
  const [stateIds, setStateIds] = useState<string[]>([groupId]);
  const [officerState, setOfficerId] = useState("");
  const officerId = lockedOfficer?.id ?? officerState;
  const [toolbarTarget, setToolbarTarget] = useState<HTMLDivElement | null>(null);
  const t = useLabelResolver();
  useEffect(() => { setStateIds([groupId]); setOfficerId(""); }, [groupId]);
  const { data: reportOptions, error: optionsError } = useQuery<{ states: { id: string; name: string }[]; seasons: ReportSeason[] }>({ queryKey: ["group-report-options", groupId], queryFn: () => api.get(`/api/planning/groups/${groupId}/report-options`) });
  const seasons = reportOptions?.seasons ?? [];
  const selectedStateLabel = reportOptions?.states.filter(state => stateIds.includes(state.id)).map(state => state.name).join(", ") || groupName;
  const { data: officers } = useQuery<OfficerOpt[]>({
    enabled: !lockedOfficer,
    queryKey: ["officers", stateIds.join(","), "group-territory"],
    queryFn: async () => (await Promise.all(stateIds.map(id => api.get<OfficerOpt[]>(`/api/users/officers?groupId=${id}&filter=active&roles=all`)))).flat(),
  });
  const seedSeason = seasons.find(season => season.status === "OPEN")?.id || seasons[0]?.id || "";
  const selection = period ?? { kind: "season" as const, seasonId: seedSeason };
  const periodQuery = reportPeriodQuery(selection,seedSeason);
  const periodCaption = reportPeriodLabel(selection,seasons);
  return <div className="space-y-4">
    <PageHeader crumbs={access.canExport ? [{ label: "Masters" }, { label: "Users", href: "/masters/users" }, { label: groupName }, { label: "Territory Plan" }]
      : [{ label: "Planning" }, { label: "Sales Planning", href: "/planning/sales" }, { label: groupName }, { label: "Territory Plan" }]}
      title={`${selectedStateLabel} — Territory Plan`} subtitle="Read-only planning and sales across the selected team.">
      <div className="flex flex-wrap items-center gap-2" aria-label="Report filters">
        <details className="relative">
          <summary className="max-w-52 cursor-pointer truncate rounded-md border bg-background px-3 py-2 text-sm">{t("territory.action.states")}: {selectedStateLabel}</summary>
          <div className="absolute left-0 z-30 mt-1 min-w-48 rounded-md border bg-background p-3 shadow-lg">
            {(reportOptions?.states ?? []).map(state => <label key={state.id} className="flex items-center gap-2 py-1 text-sm"><input type="checkbox" checked={stateIds.includes(state.id)} onChange={() => { setOfficerId(""); setStateIds(current => current.includes(state.id) ? current.length > 1 ? current.filter(id => id !== state.id) : current : [...current,state.id]); }} />{state.name}</label>)}
          </div>
        </details>
        {lockedOfficer ? <span className="rounded-md border bg-background px-3 py-2 text-sm">{lockedOfficer.name}</span>
        : <NativeSelect aria-label="Team Member" className="w-48" options={[{ value: "", label: t("territory.action.allTeamMembers") }, ...(officers ?? []).map(officer => ({value:officer.id,label:officer.name}))]} value={officerId} onChange={event => setOfficerId(event.target.value)} />}
        <ReportPeriodPicker value={selection} seasons={seasons} onChange={setPeriod}/>
        <div ref={setToolbarTarget} className="contents"/>
      </div>
    </PageHeader>
    {optionsError && <p role="alert" className="text-sm text-destructive">Unable to load report filters. Refresh the page.</p>}
    <div className="flex flex-wrap gap-1 border-b">
      {([{ key: "territory", labelKey: "territory.tab.dealerSummary" }, { key: "product", labelKey: "territory.tab.productPlan" }, { key: "dealer-plan", labelKey: "territory.tab.dealerPlan" }, { key: "recovery", labelKey: "territory.tab.recovery" }] as { key: Tab; labelKey: LabelKey }[]).map(item => <button key={item.key} onClick={() => setTab(item.key)} className={cn("border-b-2 px-3 py-2 text-sm font-medium transition-colors",tab === item.key ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}>{t(item.labelKey)}</button>)}
    </div>
    {tab === "recovery" ? <GroupRecovery stateIds={stateIds} periodQuery={periodQuery} toolbarTarget={toolbarTarget} groupId={groupId} seasonId={periodQuery.seasonId} officerId={officerId} showUnplanned={recoveryUnplanned}/>
      : <GroupSalesPlan stateIds={stateIds} periodQuery={periodQuery} periodCaption={periodCaption} toolbarTarget={toolbarTarget} dealerPlanView={tab === "dealer-plan"} groupId={groupId} seasonId={periodQuery.seasonId} officerId={officerId} officerLabel={lockedOfficer?.name ?? officers?.find(officer => officer.id === officerId)?.name ?? "All Team Members"} showUnplanned={showUnplanned} dealerView={tab === "territory"} canExport={access.canExport} tallySales={!!access.tallySales}/>}
  </div>;
}

/* ----------------------------- Territory sales ---------------------------- */

function GroupSalesPlan({ stateIds, periodQuery, periodCaption, toolbarTarget, dealerPlanView, groupId, seasonId, officerId = "", officerLabel, showUnplanned = false, dealerView, canExport, tallySales }: {
  stateIds: string[]; periodQuery: ReportPeriodQuery; periodCaption: string; toolbarTarget: HTMLElement | null; dealerPlanView: boolean; groupId: string; seasonId: string; officerId?: string; officerLabel: string; showUnplanned?: boolean; dealerView: boolean; canExport: boolean; tallySales: boolean;
}) {
  const [planDealerId, setPlanDealerId] = useState("");
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState("");
  const dealerName = useDealerNameResolver();
  const t = useLabelResolver();
  const orderDealers = useTaggedDealersFirst();
  const [includeUnplanned, setIncludeUnplanned] = useState(false);
  const { view, financialYear } = periodQuery;
  const [buckets, setBuckets] = useState<StatusBucket[]>(["approved"]);
  const [drawerProductId, setDrawerProductId] = useState<string | null>(null);
  const [drawerDealerId, setDrawerDealerId] = useState<string | null>(null);
  // Product Plan "View Type": Product (default), Category (NBV categories) or Plan (seasonal target split).
  const [productView, setProductView] = useState<ProductPlanView>("product");
  const [drawerGroupKey, setDrawerGroupKey] = useState<string | null>(null);
  const productTab = !dealerView && !dealerPlanView;
  const activeView: ProductPlanView = productTab ? productView : "product";
  useEffect(() => { setDrawerGroupKey(null); setDrawerProductId(null); }, [activeView]);
  const dealerTrigger = useRef<HTMLButtonElement>(null);
  const creditTrigger = useRef<HTMLButtonElement>(null);
  const [creditDrawerOpen, setCreditDrawerOpen] = useState(false);
  useEffect(() => {
    setCreditDrawerOpen(false);
    if (dealerView) setDrawerProductId(null);
    else setDrawerDealerId(null);
  }, [dealerView]);
  const categories = useCategories();
  const [categoryFilter, setCategoryFilter] = useState("");
  // Season Baseline mode (default Approved). Show Amounts is a persisted per-user UI preference.
  const [seasonMetrics, setSeasonMetrics] = useState<"approved" | "filters">("approved");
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
  const { data, isError, isFetching, isPlaceholderData, refetch } = useQuery<GroupProductPlan>({
    queryKey: ["group-product-plan", groupId, params.toString()],
    refetchInterval: 60000,
    queryFn: async () => decodeGroupReport(await api.get<GroupReportWire>(`/api/planning/groups/${groupId}/product-plan?${params}`)),
    enabled: !!seasonId,
    placeholderData: keepPreviousData,
  });
  const visibleProducts = data?.products.filter((r) => !(r.nbvPending && categoryFilter) && matchesCategoryFilter(r.nbvPercent, categoryFilter, categories)) ?? [];
  const drawerProduct = visibleProducts.find((r) => r.productId === drawerProductId);
  // Category / Plan rows are sums of the same visible product rows, so the footer totals never change.
  // Dealer sales behind each product (selected period) for the sidebar's product drill-down.
  const dealerIndex = activeView === "product" ? undefined : dealerSalesIndex(visibleProducts, data?.creditDealerProducts ?? []);
  const groupRowKey: Record<string, LabelKey> = { planned: "territory.row.planned", unplanned: "territory.row.unplanned", uncategorized: "territory.row.uncategorized" };
  const viewRows = (activeView === "category" ? categoryViewRows(visibleProducts, categories, dealerIndex)
    : activeView === "plan" ? planViewRows(visibleProducts, dealerIndex) : null)
    ?.map((row) => (groupRowKey[row.key] ? { ...row, label: t(groupRowKey[row.key]) } : row)) ?? null;
  const drawerGroup = viewRows?.find((row) => row.key === drawerGroupKey);
  const viewLabel = t(PRODUCT_PLAN_VIEWS.find((option) => option.value === activeView)?.labelKey ?? "territory.view.product");
  const rowHeading = t(activeView === "category" ? "territory.col.category" : activeView === "plan" ? "territory.col.plan" : "territory.col.product");
  const dealers = useMemo(() => dealerView ? dealerSummaryRows(data?.dealerProducts ?? [], categoryFilter, categories, data?.dealerCredits, data?.openingDealerCredits,data?.openingBalanceAvailable) : [],
    [dealerView, data?.dealerProducts, data?.dealerCredits, data?.openingDealerCredits,data?.openingBalanceAvailable,categoryFilter, categories]);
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

  if (!seasonId) return <p className="rounded-md border border-dashed bg-muted/20 p-4 text-sm text-muted-foreground">Choose a season to view the {dealerView ? "Territory Plan" : "Product Plan"}.</p>;
  if (isError && !data) return (
    <p role="alert" className="rounded-md border p-4 text-sm">
      Unable to load the {dealerView ? "Territory Plan" : "Product Plan"}.{" "}
      <button type="button" className="text-primary underline" onClick={() => void refetch()}>Try again</button>
    </p>
  );
  if (!data) return <Skeleton className="h-64 w-full" />;

  const productColumns = getProductPlanColumns(showAmounts);
  const totals = productColumnTotals(visibleProducts, productColumns);
  // Grouped views review the footer against all visible units, matching their rows' "Mixed units".
  const reviewRows = viewRows ? [viewTotal(viewRows)] : visibleProducts;
  const unavailableColumns = Object.fromEntries(productColumns.flatMap(column => {
    const review = reviewRows.map(row => productColumnReview(row, column.key)).find(Boolean);
    return review ? [[column.key, review]] : [];
  }));
  const periodLabel = periodCaption;
  const selectedPeriodLabel = periodCaption;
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
        const rows = orderDealers(dealers, (row) => row.dealerId)
          .map((row) => ({ ...row, name: dealerName(row.dealerId, row.name) }));
        await downloadGroupPlan({ ...context, label: t, view: "dealer", rows,layout:data.dealerSummaryLayout });
      } else {
        await downloadGroupPlan({ ...context, label: t, view: "product", showAmounts, baseline: baselineLabel, creditSummary: productCredits,
          ...(viewRows ? { rows: viewRows.map((row) => ({ ...row, productName: row.label })), rowLabel: rowHeading, viewLabel } : { rows: visibleProducts }) });
      }
    } catch {
      setExportError("Couldn’t export the plan. Try again.");
    } finally {
      setExporting(false);
    }
  }

  const extraCount = Number(categoryFilter !== "") + Number(includeUnplanned) + Number(buckets.join(",") !== "approved") + Number(seasonMetrics !== "approved") + Number(activeView !== "product");
  const resetFilters = () => { setCategoryFilter(""); setIncludeUnplanned(false); setBuckets(["approved"]); setSeasonMetrics("approved"); setProductView("product"); };
  const toolbar = <>
    <ReportFilterDialog title={t("territory.action.moreFilters")} count={extraCount} onReset={resetFilters}>
      <StatusFilter compact buckets={buckets} onToggle={toggleBucket} unplanned={showUnplanned ? {checked:includeUnplanned,onToggle:()=>{if(includeUnplanned&&!buckets.length)setBuckets(["approved"]);setIncludeUnplanned(!includeUnplanned);}} : undefined}/>
      <label className="block space-y-1 text-sm"><span>{t("territory.filter.category")}</span><CategoryFilter categories={categories} value={categoryFilter} onChange={setCategoryFilter} className="w-full"/></label>
      {productTab && <div className="space-y-1 text-sm">
        <label className="block space-y-1"><span>{t("territory.filter.viewType")}</span><NativeSelect aria-label={t("territory.filter.viewType")} value={productView} onChange={event=>setProductView(event.target.value as ProductPlanView)} options={PRODUCT_PLAN_VIEWS.map((option) => ({ value: option.value, label: t(option.labelKey) }))}/></label>
        {productView === "plan" && <p className="text-xs text-muted-foreground">Planned: the dealer has a seasonal target for the product. Unplanned: plans and sales without one. This is separate from the Unplanned checkbox above, which covers months without an approved monthly plan.</p>}
      </div>}
      {!dealerView && !dealerPlanView && <label className="block space-y-1 text-sm"><span>{t("territory.filter.seasonMetrics")}</span><NativeSelect value={seasonMetrics} onChange={event=>setSeasonMetrics(event.target.value as "approved"|"filters")} options={[{value:"approved",label:t("territory.view.approvedBaseline")},{value:"filters",label:t("territory.view.followFilters")}]}/></label>}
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
    <div className="space-y-3">
      {toolbarTarget ? createPortal(toolbar,toolbarTarget) : <div className="flex flex-wrap gap-2">{toolbar}</div>}
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <OfficersBadge officers={data.officers}/><span>{plansLabel}</span>
        {categoryFilter && <button className="rounded-full border px-2 py-1" aria-label="Remove category filter" onClick={()=>setCategoryFilter("")}>{categories.find(category=>category.id===categoryFilter)?.name ?? t("territory.row.uncategorized")} ×</button>}
        {extraCount>0&&<button className="text-primary underline" onClick={resetFilters}>{t("territory.action.resetFilters")}</button>}
        {isFetching&&<span role="status">updating…</span>}
      </div>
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
      {productTab && activeView === "plan" && <p className="text-xs text-muted-foreground">Plan View · Planned: the dealer has a seasonal target ({seasonMetrics === "approved" ? "Approved" : "selected plans"} baseline) for the product. Unplanned: plans and sales for dealer-products without one. Click a row for its products.</p>}
      {productTab && activeView === "category" && <p className="text-xs text-muted-foreground">Category View · each row adds up its products. Click a category for its products, highest sales first.</p>}
      {dealerView && data.dealerSummaryLayout === "month" && <p className="text-xs text-muted-foreground">{data.openingBalanceAvailable===false ? "Season pending is unavailable because no configured season covers this month." : "Season pending is the opening balance: seasonal target less net actuals through the previous month’s last date."}</p>}
      {isPlaceholderData ? (
        <Skeleton className="h-64 w-full" />
      ) : dealerPlanView ? (
        <GroupDealerPlan options={data.dealerOptions ?? []} dealerId={planDealerId} onDealerChange={setPlanDealerId} rows={(data.dealerProducts ?? []).filter(row => !(row.nbvPending && categoryFilter) && matchesCategoryFilter(row.nbvPercent, categoryFilter, categories))} periodLabel={`${selectedPeriodLabel} · ${data.seasonName}`} />
      ) : dealerView ? (
        <DealerFinancialSummaryTable
          rows={dealers}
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
        // stay put; the column headings, Product column and totals stay pinned inside it.
        <div className="max-h-[calc(100dvh-14rem)] overflow-auto rounded-lg border bg-background">
          <Table stickyFirstColumn stickyHeader stickyFooter externalScroll>
            <TableHeader>
              {/* Grouping row: SEASON BASELINE never changes with the period; THIS PERIOD + FINANCIALS do. */}
              <TableRow className="text-[11px] uppercase tracking-wide text-muted-foreground">
                <TableHead className="min-w-[170px]" />
                <TableHead className="border-l text-center" colSpan={seasonSpan}>{t("territory.section.seasonBaseline")} · {t(seasonMetrics === "approved" ? "territory.section.baselineApproved" : "territory.section.baselineFilters")}</TableHead>
                <TableHead className="border-l text-center" colSpan={2}>{t("territory.section.thisPeriod")} · {periodLabel}</TableHead>
                <TableHead className="border-l text-center" colSpan={4}>{t("territory.section.financials")} · {periodLabel}</TableHead>
              </TableRow>
              <TableRow>
                <TableHead className="min-w-[170px]">{rowHeading}</TableHead>
                {productColumns.map((column) => (
                  <TableHead key={column.key} className={cn("text-right", column.sectionStart && "border-l")} title={column.title}>
                    {t(column.labelKey)}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {viewRows ? viewRows.map((group) => (
                <TableRow key={group.key}>
                  <TableCell className="font-medium">
                    <button className="inline-flex flex-wrap items-center gap-1 text-left hover:underline" onClick={() => { setDrawerProductId(null); setDrawerGroupKey(group.key); }}>
                      <span className="text-primary">{group.label}</span>
                      {group.category && <CategoryBadge category={group.category} />}
                      <span className="text-xs font-normal text-muted-foreground">({group.products.length})</span>
                      <ChevronRight className="h-3.5 w-3.5 text-primary" />
                    </button>
                  </TableCell>
                  {productColumns.map((column) => {
                    const value = column.value(group);
                    return (
                      <TableCell key={column.key} title={mixedUnitsTitle(group, column.key)} className={cn("text-right tabular-nums",
                        column.sectionStart && "border-l", column.muted && "text-muted-foreground",
                        column.comparison && isNegativeTerritoryPlanMetric(value) && "text-destructive")}>
                        {productColumnReview(group, column.key) ?? (column.format === "currency" ? formatCurrency(value) : qtyFmt(value))}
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
                    <button className="inline-flex flex-wrap items-center gap-1 text-left hover:underline" onClick={() => setDrawerProductId(r.productId)}>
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
      )}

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
      {!dealerView && !dealerPlanView && !isPlaceholderData && drawerProduct && (
        <ProductDrawer
          key={drawerProduct.productId}
          product={drawerProduct}
          seasonName={data.seasonName}
          filterLabel={`${selectedPeriodLabel} · ${[...buckets.map((b) => t(BUCKET_KEY[b])), ...(includeUnplanned ? [t("territory.filter.unplanned")] : [])].join(", ")}`}
          onClose={() => setDrawerProductId(null)}
        />
      )}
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
        <label key={b} className="flex cursor-pointer items-center gap-1.5">
          <input type="checkbox" className="h-4 w-4" checked={buckets.includes(b)} onChange={() => onToggle(b)} />
          {t(BUCKET_KEY[b])}
        </label>
      ))}
      {unplanned && (
        <label className="flex cursor-pointer items-center gap-1.5" title={unplanned.title ?? "Actuals for months without an approved monthly plan"}>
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

/* ------------------------------ Product drawer ---------------------------- */

interface OfficerGroup { officerId: string; officerName: string; qty: number; amount: number; nbv: number; dealers: Map<string, { dealerId: string; name: string; qty: number; amount: number; nbv: number }> }

const METRIC_MODES: { id: MetricMode; labelKey: LabelKey }[] = [
  { id: "seasonPlan", labelKey: "territory.drawer.seasonPlan" },
  { id: "seasonSales", labelKey: "territory.drawer.seasonSales" },
  { id: "periodSales", labelKey: "territory.drawer.periodSales" },
];

function ProductDrawer({ product, seasonName, filterLabel, onClose }: { product: GroupProductRow; seasonName: string; filterLabel: string; onClose: () => void }) {
  const [openBucket, setOpenBucket] = useState<DrawerBucket | null>(null);
  const [openOfficer, setOpenOfficer] = useState<string | null>(null);
  // Default to PERIOD SALES every time a product opens (the drawer remounts per product via `key`).
  const [metricMode, setMetricMode] = useState<MetricMode>("periodSales");
  const t = useLabelResolver();

  // ONE dataset, three synchronized measures. The selected mode drives grand + officer + dealer alike, so
  // levels can never mix plan and actual. Reuses the server's drawer aggregation (never re-derived here).
  const { byBucket, bucketTotals, grand } = useMemo(() => {
    const out: Record<DrawerBucket, OfficerGroup[]> = { approved: [], submitted: [], draft: [], unplanned: [] };
    const totals: Record<DrawerBucket, DrawerMeasure & { officerCount: number }> = {
      approved: { qty: 0, amount: 0, nbv: 0, officerCount: 0 }, submitted: { qty: 0, amount: 0, nbv: 0, officerCount: 0 }, draft: { qty: 0, amount: 0, nbv: 0, officerCount: 0 },
      unplanned: { qty: 0, amount: 0, nbv: 0, officerCount: 0 },
    };
    const g: DrawerMeasure = { qty: 0, amount: 0, nbv: 0 };
    for (const b of DRAWER_BUCKETS) {
      const officers = new Map<string, OfficerGroup>();
      for (const c of product.drawer.filter((x) => x.bucket === b)) {
        const m = c[metricMode];
        if (b === "unplanned" && !m.qty && !m.amount && !m.nbv) continue;
        let og = officers.get(c.officerId);
        if (!og) { og = { officerId: c.officerId, officerName: c.officerName, qty: 0, amount: 0, nbv: 0, dealers: new Map() }; officers.set(c.officerId, og); }
        og.qty += m.qty; og.amount += m.amount; og.nbv += m.nbv;
        const d = og.dealers.get(c.dealerId) ?? { dealerId: c.dealerId, name: c.dealerName, qty: 0, amount: 0, nbv: 0 };
        d.qty += m.qty; d.amount += m.amount; d.nbv += m.nbv;
        og.dealers.set(c.dealerId, d);
        totals[b].qty += m.qty; totals[b].amount += m.amount; totals[b].nbv += m.nbv;
        g.qty += m.qty; g.amount += m.amount; g.nbv += m.nbv;
      }
      totals[b].officerCount = officers.size;
      out[b] = [...officers.values()].sort((a, z) => z.amount - a.amount);
    }
    return { byBucket: out, bucketTotals: totals, grand: g };
  }, [product, metricMode]);

  const nbvPending = metricMode !== "seasonPlan" && (product.nbvPending || product.productId.startsWith("tally-pending:"));
  const mixedUnits = metricMode !== "seasonPlan" && ((metricMode === "seasonSales" ? product.seasonSalesUnits : product.periodSalesUnits)?.length ?? 0) > 1;
  const drawerNbv = (value: number) => nbvPending ? "Pending" : formatCurrency(value);
  const drawerQty = (value: number) => mixedUnits ? "Mixed units" : qtyFmt(value);
  return (
    <div className="fixed inset-0 z-40" role="dialog" aria-modal="true">
      <div className="absolute inset-0 bg-black/40" onClick={onClose} />
      <div className="absolute right-0 top-0 flex h-full w-full max-w-md flex-col border-l bg-background shadow-xl">
        <div className="flex items-start justify-between border-b p-4">
          <div>
            <h2 className="text-base font-semibold">{product.productName}</h2>
            <p className="text-xs text-muted-foreground">{filterLabel} · {seasonName}</p>
          </div>
          <button onClick={onClose} className="rounded p-1 hover:bg-accent"><X className="h-4 w-4" /></button>
        </div>

        {product.reviewNotice && <p role="status" className="border-b p-4 text-xs text-warning">{product.reviewNotice}</p>}
        {/* Metric switcher — controls BOTH the grand totals AND the officer/dealer breakdown below. */}
        <div className="flex gap-1 border-b bg-muted/30 px-4 pt-3">
          {METRIC_MODES.map((mm) => (
            <button key={mm.id} type="button" onClick={() => setMetricMode(mm.id)}
              className={cn("rounded-t-md border border-b-0 px-3 py-1.5 text-xs font-medium", metricMode === mm.id ? "border-border bg-background text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}>
              {t(mm.labelKey)}
            </button>
          ))}
        </div>
        <div className="grid grid-cols-3 gap-2 border-b bg-muted/30 p-4 text-center text-sm">
          <div><div className="text-xs text-muted-foreground">{t("territory.drawer.grandQty")}</div><div className="font-semibold tabular-nums">{drawerQty(grand.qty)}</div></div>
          <div><div className="text-xs text-muted-foreground">{t("territory.drawer.grandAmount")}</div><div className="font-semibold tabular-nums">{formatCurrency(grand.amount)}</div></div>
          <div><div className="text-xs text-muted-foreground">{t("territory.drawer.grandNbv")}</div><div className="font-semibold tabular-nums">{drawerNbv(grand.nbv)}</div></div>
        </div>

        <div className="flex-1 overflow-auto p-3 text-sm">
          {DRAWER_BUCKETS.filter((b) => byBucket[b].length > 0).map((b) => {
            const bt = bucketTotals[b];
            return (
              <div key={b} className="mb-2 rounded-md border">
                <button className="flex w-full items-center justify-between gap-2 p-2.5 text-left" onClick={() => setOpenBucket((x) => (x === b ? null : b))}>
                  <span className="flex items-center gap-1.5 font-semibold">
                    <ChevronRight className={cn("h-3.5 w-3.5 transition-transform", openBucket === b && "rotate-90")} />
                    {b === "unplanned" ? t("territory.filter.unplanned") : t(BUCKET_KEY[b])} <span className="text-xs font-normal text-muted-foreground">({bt.officerCount} officer{bt.officerCount === 1 ? "" : "s"})</span>
                  </span>
                  <span className="text-xs tabular-nums text-muted-foreground">{drawerQty(bt.qty)} · {formatCurrency(bt.amount)} · {drawerNbv(bt.nbv)}</span>
                </button>

                {openBucket === b && (
                  <div className="border-t">
                    {byBucket[b].map((og) => {
                      const key = `${b}:${og.officerId}`;
                      return (
                        <div key={key} className="border-b last:border-b-0">
                          <button className="flex w-full items-center justify-between gap-2 px-2.5 py-2 text-left" onClick={() => setOpenOfficer((x) => (x === key ? null : key))}>
                            <span className="flex items-center gap-1.5">
                              <ChevronRight className={cn("h-3 w-3 transition-transform", openOfficer === key && "rotate-90")} />
                              <span className="font-medium">{og.officerName}</span>
                            </span>
                            <span className="text-xs tabular-nums text-muted-foreground">{drawerQty(og.qty)} · {formatCurrency(og.amount)} · {drawerNbv(og.nbv)}</span>
                          </button>
                          {openOfficer === key && (
                            <ul className="space-y-1 bg-muted/20 px-3 pb-2 pt-1 text-xs">
                              <DealerOrder>{[...og.dealers.values()].sort((a, z) => z.amount - a.amount).map((d) => (
                                <li key={d.dealerId} data-dealer-id={d.dealerId} className="flex items-center justify-between gap-2">
                                  <span className="truncate text-foreground"><DealerName id={d.dealerId} name={d.name} /></span>
                                  <span className="tabular-nums text-muted-foreground">{drawerQty(d.qty)} · {formatCurrency(d.amount)} · {drawerNbv(d.nbv)}</span>
                                </li>
                              ))}</DealerOrder>
                            </ul>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
