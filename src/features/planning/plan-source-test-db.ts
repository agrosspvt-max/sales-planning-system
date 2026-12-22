/**
 * Test-only fake database for the Territory Plan source (group-plan-source.server.ts).
 *
 * Report tests describe their data in the nested shape the report used to read: plan dealers with their lines,
 * packs and monthly entries; uploaded months and Tally snapshots with their actuals. The source reads that data as
 * flat rows (several with raw SQL), so this adapter answers the source's reads from the nested fixtures, applying
 * the same filters the real queries apply. Ids that fixtures leave out are made up in fixture order, so the
 * database's id order matches the order the fixtures were written in.
 */
type Row = Record<string, unknown>;
type Find = (args?: { where?: Row; select?: Row; distinct?: string[] }) => Promise<unknown>;
type Model = Record<string, Find>;
export type NestedFakeDb = Record<string, Model>;

type Product = Row;
type Actual = { dealerId: string; productId: string; quantity: unknown; amount: unknown; dealer: { id: string; name: string }; product: Product };
type Line = Row & {
  productId: string; product: Product; packs?: { quantity: number }[]; monthlyEntries?: (Row & { seasonMonthId: string })[];
  inputMode?: unknown; isAdditional?: boolean; isAutoAdded?: boolean; inputValue?: unknown; rateSnapshot?: unknown; nbvPercentSnapshot?: unknown;
};
type PlanDealer = Row & { seasonPlanId: string; noPlan?: boolean; fromMonthlyPlan?: boolean; dealer: Row & { id: string; name: string }; lines: Line[] };
type Upload = Row & { monthKey: string; actuals: Actual[] };
type Snapshot = Row & { id: string; monthKey: string; jobId: string; observedAt: Date; actualDealerIds: string[]; actuals: Actual[] };
type SqlLike = { strings: readonly string[]; values: readonly unknown[] };

const pad = (index: number) => String(index).padStart(4, "0");
const once = <T,>(load: () => Promise<T>) => { let value: Promise<T> | undefined; return () => (value ??= load()); };
/** Every value a Prisma `where` gives for `key` (`key: "x"` or `key: { in: [...] }`), searching AND/OR and nested filters. */
function valuesOf(where: unknown, key: string): string[] | undefined {
  if (!where || typeof where !== "object") return undefined;
  if (Array.isArray(where)) {
    for (const item of where) { const found = valuesOf(item, key); if (found) return found; }
    return undefined;
  }
  const record = where as Row;
  if (key in record) {
    const value = record[key];
    if (typeof value === "string") return [value];
    if (value && typeof value === "object" && Array.isArray((value as Row).in)) return (value as { in: string[] }).in;
  }
  for (const nested of Object.values(record)) { const found = valuesOf(nested, key); if (found) return found; }
  return undefined;
}
const isSql = (value: unknown): value is SqlLike =>
  !!value && typeof value === "object" && Array.isArray((value as SqlLike).strings) && Array.isArray((value as SqlLike).values);
/** The query's text and its bound values, with nested SQL fragments inlined. */
function flatten(strings: readonly string[], values: readonly unknown[], out = { text: "", params: [] as unknown[] }) {
  strings.forEach((part, index) => {
    out.text += part;
    if (index >= values.length) return;
    const value = values[index];
    if (isSql(value)) flatten(value.strings, value.values, out);
    else { out.text += "?"; out.params.push(value); }
  });
  return out;
}
const byKeys = <T extends Row>(...keys: string[]) => (a: T, b: T) => {
  for (const key of keys) { const x = String(a[key]), y = String(b[key]); if (x !== y) return x < y ? -1 : 1; }
  return 0;
};

/**
 * Wraps a nested fake (the shape report tests already write) so the batched source can read it.
 * `assignments` lists the open dealer assignments as [dealerId, officerId] pairs.
 */
export function planSourceTestDb(fake: object, { assignments = [] as [string, string][] } = {}) {
  const nested = fake as NestedFakeDb;
  const planDealers = once(async () => ((await nested.planDealer.findMany({ where: {} })) as PlanDealer[]).map((row, index) => ({
    ...row, id: (row.id as string | undefined) ?? `pd${pad(index)}`,
    lines: row.lines.map((line, lineIndex) => ({ ...line, id: (line.id as string | undefined) ?? `pd${pad(index)}-l${pad(lineIndex)}` })),
  })));
  const uploads = once(async () => ((await nested.salesUploadMonth.findMany({})) as Upload[])
    .map(upload => ({ ...upload, id: (upload.id as string | undefined) ?? `upload-${upload.monthKey}` })));
  const snapshots = once(async () => (await nested.tallySalesSnapshot.findMany({ select: { actuals: true } })) as Snapshot[]);
  const plannedIn = async (planIds: string[]) => (await planDealers()).filter(row => planIds.includes(row.seasonPlanId));
  const linesIn = async (planIds: string[], products?: string[]) =>
    (await plannedIn(planIds)).flatMap(row => row.lines).filter(line => !products || products.includes(line.productId));
  /** The source's own-actuals rule: dealers planned in the requested plans, or open-assigned to a requested officer. */
  const ownDealer = async (planIds: string[], officerIds: string[]) => {
    const planned = new Set((await plannedIn(planIds)).map(row => row.dealer.id));
    return (dealerId: string) => planned.has(dealerId) || assignments.some(([dealer, officer]) => dealer === dealerId && officerIds.includes(officer));
  };
  const actualRows = async (parents: { id: string; actuals: Actual[] }[], [parentIds, planIds, officerIds, products]: string[][]) => {
    const own = await ownDealer(planIds, officerIds);
    return parents.filter(parent => parentIds.includes(parent.id)).flatMap(parent => parent.actuals
      .filter(actual => own(actual.dealerId) && (!products || products.includes(actual.productId)))
      .map(actual => ({ parentId: parent.id, dealerId: actual.dealerId, productId: actual.productId, quantity: actual.quantity, amount: actual.amount, dealerName: actual.dealer.name })))
      .sort(byKeys("parentId", "dealerId", "productId"));
  };

  return {
    ...nested,
    userGroup: { ...nested.userGroup, findMany: async ({ where }: { where: Row }) => {
      const group = (await nested.userGroup.findUnique({ where })) as Row | null;
      return group ? (valuesOf(where, "id") ?? []).map(id => ({ ...group, id })) : [];
    } },
    season: { ...nested.season, findMany: async ({ where }: { where: Row }) => {
      const season = (await nested.season.findUnique({ where })) as Row | null;
      return season ? (valuesOf(where, "id") ?? []).map(id => ({ ...season, id })) : [];
    } },
    user: { ...nested.user, findMany: async (args: { where: Row }) => {
      const groupId = valuesOf(args.where, "groupId")?.[0] ?? null;
      return ((await nested.user.findMany(args)) as Row[]).map(user => ({ groupId, ...user }));
    } },
    seasonPlan: { ...nested.seasonPlan, findMany: async (args: { where: Row }) => {
      const seasonId = valuesOf(args.where, "seasonId")?.[0], officers = valuesOf(args.where, "officerId");
      return ((await nested.seasonPlan.findMany(args)) as (Row & { id: string; officerId: string; version: number })[])
        .filter(plan => !officers || officers.includes(plan.officerId))
        .map(plan => ({ seasonId, ...plan }))
        .sort((a, b) => b.version - a.version || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    } },
    product: { findMany: async () => {
      const found = new Map<string, Product>();
      for (const line of (await planDealers()).flatMap(row => row.lines)) found.set(line.productId, line.product);
      for (const actual of [...(await uploads()), ...(await snapshots())].flatMap(parent => parent.actuals)) found.set(actual.productId, actual.product);
      return [...found].map(([id, product]) => ({ ...product, id }));
    } },
    planDealer: { findMany: async ({ where }: { where: Row }) => (await plannedIn(valuesOf(where, "seasonPlanId") ?? []))
      .map(({ id, seasonPlanId, noPlan, fromMonthlyPlan, dealer }) => ({ id, seasonPlanId, noPlan: noPlan ?? false, fromMonthlyPlan: fromMonthlyPlan ?? false, dealer }))
      .sort(byKeys("id")) },
    salesUploadMonth: { findMany: async ({ where }: { where: Row }) => {
      const months = valuesOf(where, "monthKey");
      return (await uploads()).filter(upload => !months || months.includes(upload.monthKey))
        .map(({ actuals: _actuals, ...upload }) => ({ complete: true, coveredDealerIds: [], ...upload }));
    } },
    tallySalesSnapshot: { findMany: async (args: { where: Row; distinct?: string[] }) => {
      const all = await snapshots(), ids = valuesOf(args.where, "id");
      if (ids) return all.filter(snapshot => ids.includes(snapshot.id)).map(({ id, jobId }) => ({ id, jobId }));
      const months = valuesOf(args.where, "monthKey") ?? [];
      const latest = new Map<string, Snapshot>();
      for (const snapshot of all.filter(s => months.includes(s.monthKey) && s.actualDealerIds.length)
        .sort((a, b) => b.observedAt.getTime() - a.observedAt.getTime() || (a.id < b.id ? 1 : -1)))
        if (!latest.has(snapshot.monthKey)) latest.set(snapshot.monthKey, snapshot);
      return [...latest.values()].map(({ actuals: _actuals, ...snapshot }) => snapshot);
    } },
    dealerAssignment: { findMany: async ({ where }: { where: Row }) => {
      const officers = valuesOf(where, "officerId") ?? [];
      return assignments.filter(([, officer]) => officers.includes(officer)).map(([dealerId, officerId]) => ({ dealerId, officerId }));
    } },
    groupProductCatalogue: nested.groupProductCatalogue ?? { findMany: async () => [] },
    async $queryRaw(strings: readonly string[], ...values: unknown[]) {
      const { text, params } = flatten(strings, values);
      const lists = params.filter(Array.isArray) as string[][];
      if (text.includes('FROM "PlanLinePack"'))
        return (await linesIn(lists[0], lists[1])).flatMap(line => (line.packs ?? []).map(pack => ({ planLineId: line.id, quantity: pack.quantity })));
      if (text.includes('FROM "MonthlyEntry"')) {
        const [planIds, months, products] = lists;
        return (await linesIn(planIds, products)).flatMap(line => (line.monthlyEntries ?? [])
          .filter(entry => months.includes(entry.seasonMonthId)).map(entry => ({ ...entry, planLineId: line.id })));
      }
      if (text.includes('l."inputMode"')) {
        const rows = (await plannedIn(lists[0])).flatMap(row => row.lines.map(line => ({ line, planDealerId: row.id })));
        return rows.map(({ line, planDealerId }) => ({
          id: line.id, planDealerId, productId: line.productId, inputMode: line.inputMode ?? null,
          isAdditional: line.isAdditional ?? false, isAutoAdded: line.isAutoAdded ?? false,
          inputValue: line.inputValue ?? null, rateSnapshot: line.rateSnapshot ?? null, nbvPercentSnapshot: line.nbvPercentSnapshot ?? null,
        })).sort(byKeys("id"));
      }
      if (text.includes('FROM "SalesUploadActual"')) return actualRows(await uploads(), lists);
      if (text.includes('FROM "TallySalesActual"')) return actualRows(await snapshots(), lists);
      throw new Error(`plan source test db: unexpected query ${text.slice(0, 80)}`);
    },
  };
}
