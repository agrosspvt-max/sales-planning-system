import type { CalendarActual, DrawerContribution, GroupProductPlan, GroupProductRow, OfficerRef } from "./group-plan.server";
import type { DealerProductFinancialRow } from "./group-dealer-summary";
const ALL_BUCKETS = ["approved", "submitted", "draft"] as const;

const unique = <T,>(rows: T[], key: (row: T) => string) => [...new Map(rows.map(row => [key(row), row])).values()];
const unitSum = (rows: { unit: string; quantity: number }[]) => {
  const map = new Map<string, number>();
  for (const row of rows) map.set(row.unit, (map.get(row.unit) ?? 0) + row.quantity);
  return [...map].map(([unit, quantity]) => ({ unit, quantity }));
};
/**
 * Sum plan evidence; union calendar sales so overlapping seasons never double count a sale.
 * Rows are copied one level deep, plus every nested object this merge changes in place, so the source reports
 * are never modified (a full deep copy of every sale and dealer row cost more than the merge itself).
 */
export function mergeGroupReports(reports: GroupProductPlan[]): GroupProductPlan {
  if (!reports.length) throw new Error("A report scope is required");
  // Every list below is rebuilt from all reports, so only the first report's small fields are copied.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { products: _products, dealerProducts: _dealers, creditDealerProducts: _credits, calendarActuals: _actuals, calendarCredits: _calendarCredits, dealerCredits: _dealerCredits, ...first } = reports[0];
  const result = structuredClone(first) as GroupProductPlan;
  const products = new Map<string, GroupProductRow>();
  // Drawer lookups by key instead of scanning each product's drawer list for every record.
  const drawerByKey = new Map<string, Map<string, DrawerContribution>>();
  const officerIds = new Map<string, Record<(typeof ALL_BUCKETS)[number], Set<string>>>();
  const dealers = new Map<string, DealerProductFinancialRow>();
  const dealerNumbers = ["seasonQty", "seasonAmount", "seasonNbv", "plannedAllMonths", "plannedAllMonthsAmount", "plannedAllMonthsNbv", "planQty", "planAmount", "planNbv"] as const;
  const baselineNumbers = ["seasonQty", "seasonAmount", "plannedAllMonths", "plannedAllMonthsAmount"] as const;
  for (const report of reports) {
    for (const source of report.products) {
      let row = products.get(source.productId);
      if (!row) {
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        const { contributions: _contributions, drawer: _drawer, officerIds: _officers, ...fields } = source;
        row = { ...fields, byBucket: { ...fields.byBucket } } as GroupProductRow;
        for (const key of baselineNumbers) row[key] = 0;
        row.total = { qty: 0, amount: 0, nbv: 0 };
        row.contributions = []; row.drawer = [];
        for (const bucket of ALL_BUCKETS) row.byBucket[bucket] = { qty: 0, amount: 0, nbv: 0, officerCount: 0 };
        products.set(row.productId, row);
      }
      for (const key of baselineNumbers) row[key] += source[key];
      for (const key of ["qty", "amount", "nbv"] as const) row.total[key] += source.total[key];
      for (const contribution of source.contributions) row.contributions.push(contribution);
      if (source.officerIds) {
        let officers = officerIds.get(row.productId);
        if (!officers) { officers = { approved: new Set(), submitted: new Set(), draft: new Set() }; officerIds.set(row.productId, officers); }
        for (const bucket of ALL_BUCKETS) for (const id of source.officerIds[bucket]) officers[bucket].add(id);
      }
      let drawerIndex = drawerByKey.get(row.productId);
      if (!drawerIndex && source.drawer.length) { drawerIndex = new Map(); drawerByKey.set(row.productId, drawerIndex); }
      for (const entry of source.drawer) {
        const key = `${entry.bucket}:${entry.officerId}:${entry.dealerId}`;
        const current = drawerIndex!.get(key);
        if (current) for (const metric of ["qty", "amount", "nbv"] as const) current.seasonPlan[metric] += entry.seasonPlan[metric];
        else { const copy = { ...entry, seasonPlan: { ...entry.seasonPlan } }; row.drawer.push(copy); drawerIndex!.set(key, copy); }
      }
      row.isClearance ||= source.isClearance;
      if (source.nbvPending) row.nbvPending = true;
      if (source.reviewNotice) row.reviewNotice = source.reviewNotice;
      for (const bucket of ALL_BUCKETS) for (const key of ["qty", "amount", "nbv"] as const) row.byBucket[bucket][key] += source.byBucket[bucket][key];
    }
    for (const source of report.dealerProducts ?? []) {
      const key = `${source.dealerId}:${source.productId}`;
      let row = dealers.get(key);
      if (!row) {
        row = { ...source, ...(source.productPeriodPlan ? { productPeriodPlan: { ...source.productPeriodPlan } } : {}) };
        for (const field of dealerNumbers) row[field] = 0;
        dealers.set(key, row);
      }
      for (const field of dealerNumbers) row[field]! += source[field] ?? 0;
      if (source.approvedSeasonProduct) row.approvedSeasonProduct = true;
      if (source.nbvPending) row.nbvPending = true;
      if (source.reviewNotice) row.reviewNotice = source.reviewNotice;
    }
  }
  const evidence = new Map<string, CalendarActual>();
  for (const report of reports) {
    const local = new Map<string, CalendarActual>();
    for (const fact of report.calendarActuals ?? []) {
      const key = `${fact.monthKey}:${fact.dealerId}:${fact.productId}`;
      const existing = local.get(key);
      if (existing) {
        existing.qty += fact.qty; existing.amount += fact.amount; existing.nbv += fact.nbv;
        existing.units = unitSum([...existing.units, ...fact.units]);
        existing.season ||= fact.season; existing.period ||= fact.period;
        existing.nbvPending ||= fact.nbvPending;
      } else local.set(key, { ...fact });
    }
    for (const [key, fact] of local) {
      const existing = evidence.get(key);
      if (!existing) evidence.set(key, fact);
      else {
        // The newest season's frozen rate is preferred; eligibility is the union of selected plans.
        existing.season ||= fact.season; existing.period ||= fact.period;
        existing.nbvPending ||= fact.nbvPending;
      }
    }
  }
  for (const row of products.values()) {
    row.actual = { qty: 0, amount: 0, nbv: 0 }; row.seasonSales = 0; row.seasonSalesAmount = 0;
    row.seasonSalesUnits = []; row.periodSalesUnits = [];
    for (const drawer of row.drawer) {
      drawer.seasonSales = { qty: 0, amount: 0, nbv: 0 }; drawer.periodSales = { qty: 0, amount: 0, nbv: 0 };
    }
  }
  // A sale is shown against the first drawer record of its dealer, as before.
  const firstDrawerByDealer = new Map<string, Map<string, DrawerContribution>>();
  for (const row of products.values()) {
    if (!row.drawer.length) continue;
    const byDealer = new Map<string, DrawerContribution>();
    for (const entry of row.drawer) if (!byDealer.has(entry.dealerId)) byDealer.set(entry.dealerId, entry);
    firstDrawerByDealer.set(row.productId, byDealer);
  }
  for (const row of dealers.values()) {
    row.actualQty = 0; row.actualAmount = 0; row.actualNbv = 0;
    row.seasonSales = 0; row.seasonSalesAmount = 0; row.actualUnits = []; row.seasonUnits = [];
  }
  for (const fact of evidence.values()) {
    const product = products.get(fact.productId), dealer = dealers.get(`${fact.dealerId}:${fact.productId}`);
    if (fact.season) {
      if (product) { product.seasonSales += fact.qty; product.seasonSalesAmount += fact.amount; product.seasonSalesUnits = unitSum([...(product.seasonSalesUnits ?? []), ...fact.units]); }
      if (dealer) { dealer.seasonSales! += fact.qty; dealer.seasonSalesAmount! += fact.amount; dealer.seasonUnits = unitSum([...(dealer.seasonUnits ?? []), ...fact.units]); }
    }
    if (fact.period) {
      if (product) { product.actual.qty += fact.qty; product.actual.amount += fact.amount; product.actual.nbv += fact.nbv; product.periodSalesUnits = unitSum([...(product.periodSalesUnits ?? []), ...fact.units]); }
      if (dealer) { dealer.actualQty += fact.qty; dealer.actualAmount += fact.amount; dealer.actualNbv += fact.nbv; dealer.actualUnits = unitSum([...(dealer.actualUnits ?? []), ...fact.units]); }
    }
    const drawer = firstDrawerByDealer.get(fact.productId)?.get(fact.dealerId);
    if (drawer) for (const metric of ["seasonSales", "periodSales"] as const) {
      if (metric === "seasonSales" ? fact.season : fact.period) { drawer[metric].qty += fact.qty; drawer[metric].amount += fact.amount; drawer[metric].nbv += fact.nbv; }
    }
  }
  for (const row of products.values()) {
    if ((row.periodSalesUnits?.length ?? 0) > 1) row.actual.qty = 0;
    if ((row.seasonSalesUnits?.length ?? 0) > 1) row.seasonSales = 0;
    row.remaining = row.plannedAllMonths - row.seasonQty; row.remainingAmount = row.plannedAllMonthsAmount - row.seasonAmount;
    row.pendingSales = row.seasonSales - row.seasonQty; row.pendingAmount = row.seasonSalesAmount - row.seasonAmount;
    const officers = officerIds.get(row.productId);
    for (const bucket of ALL_BUCKETS) {
      const ids = new Set(officers?.[bucket]);
      for (const c of row.contributions) if (c.bucket === bucket) ids.add(c.officerId);
      row.byBucket[bucket].officerCount = ids.size;
    }
  }
  for (const row of dealers.values()) { if ((row.actualUnits?.length ?? 0) > 1) row.actualQty = 0; if ((row.seasonUnits?.length ?? 0) > 1) row.seasonSales = 0; }
  const latestCredit = new Map<string, NonNullable<GroupProductPlan["calendarCredits"]>[number]>();
  for (const report of reports) for (const source of report.calendarCredits ?? []) {
    const key = source.guid.toLowerCase(), current = latestCredit.get(key);
    if (!current || `${source.observedAt}:${source.snapshotId}` > `${current.observedAt}:${current.snapshotId}`) latestCredit.set(key,source);
  }
  const credits = new Map<string, NonNullable<GroupProductPlan["dealerCredits"]>[number]>();
  for (const report of reports) for (const source of report.dealerCredits ?? []) {
    const row = credits.get(source.dealerId);
    if (row) { row.notes = unique([...row.notes, ...source.notes], note => note.guid.toLowerCase()); row.unavailable ||= source.unavailable; }
    else credits.set(source.dealerId, { ...source, notes: [...source.notes] });
  }
  for (const row of credits.values()) row.notes = row.notes.filter(note => !latestCredit.has(note.guid.toLowerCase()) || latestCredit.get(note.guid.toLowerCase())!.noteId === note.id);
  const refs = (key: "withUnplannedSales" | "withUnplannedRecovery") => unique(reports.flatMap(r => r.officers[key] ?? []), r => r.id);
  const byBucket = Object.fromEntries(ALL_BUCKETS.map(bucket => [bucket, unique(reports.flatMap(r => r.officers.byBucket[bucket]), r => r.id)])) as Record<(typeof ALL_BUCKETS)[number], OfficerRef[]>;
  const included = new Set([...Object.values(byBucket).flat(), ...refs("withUnplannedSales")].map(r => r.id));
  const excluded = unique(reports.flatMap(r => r.officers.excluded), r => r.name).filter(r => !reports.some(report => [...Object.values(report.officers.byBucket).flat(), ...(report.officers.withUnplannedSales ?? [])].some(officer => officer.name === r.name)));
  result.products = [...products.values()]; result.dealerProducts = [...dealers.values()];
  result.creditDealerProducts = result.dealerProducts; result.dealerCredits = [...credits.values()];
  result.officers = { total: included.size + excluded.length, includedCount: included.size, byBucket, excluded, withUnplannedSales: refs("withUnplannedSales") };
  // Keep every already-authorized snapshot for the requested dealer, including later states.
  if (reports.some(report => report.dealerBillScope !== undefined)) {
    result.dealerBillScope = unique(reports.flatMap(report => report.dealerBillScope ?? []), scope => scope.snapshotId);
    result.dealerBillHistoryIncomplete = reports.some(report => report.dealerBillHistoryIncomplete);
  }
  delete result.calendarActuals; delete result.calendarCredits;
  return result;
}
