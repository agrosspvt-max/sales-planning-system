import "server-only";
import { Prisma, Role, SeasonStatus } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { districtKey } from "@/lib/district-master";
import { marketNameKey } from "@/lib/territory-mapping";
import { CANONICAL_PLANNING_PACKS } from "@/lib/planning-packs";
import { tight } from "@/features/tally/billwise";
import { findOrCreateSeason } from "@/features/seasons/service.server";
import { directTag, saveTag } from "@/features/dealer-tags/service.server";
import { assertTestingWorkspace, ensureOwner, OWNER_ID, TESTING_KEY } from "../access.server";
import { addDays, at, seasonOf, type SeasonSpec } from "./calendar";
import type { DealerSpec } from "./company";
import { statePrice } from "./targets";
import { groupId, marketId, productId, type World } from "./world.server";

/** Empties the testing database, keeping its mark, the workspace's own settings and the owner's account. */
export async function wipe() {
  await assertTestingWorkspace();
  await prisma.$transaction(async (tx) => {
    await assertTestingWorkspace(tx);
    const keep = await tx.systemSetting.findMany({ where: { key: { startsWith: TESTING_KEY }, NOT: { key: { startsWith: `${TESTING_KEY}tally.` } } }, select: { key: true, value: true } });
    const tables = await tx.$queryRaw<{ name: string }[]>`SELECT table_name AS name FROM information_schema.tables WHERE table_schema = current_schema() AND table_type = 'BASE TABLE' AND left(table_name, 1) <> '_'`;
    await tx.$executeRaw(Prisma.raw(`TRUNCATE ${tables.map((t) => `"${t.name.replaceAll('"', '""')}"`).join(", ")} CASCADE`));
    await tx.systemSetting.createMany({ data: keep });
    await ensureOwner(tx);
  }, { timeout: 60_000, maxWait: 10_000 });
}

const FULL_READ = { dashboard: ["read"], calendar: ["read"], announcements: ["read"] };
export async function people({ company, t, admin }: World) {
  const since = at(addDays(t.yearStart, -200), "10:00");
  await prisma.userGroup.createMany({ data: company.states.map((s) => ({ id: groupId(s.key), name: s.name, description: "Dummy state", createdAt: since })) });
  // No password can match "!": these accounts are only entered through Test as.
  const account = { passwordHash: "!", isActive: true, createdAt: since };
  await prisma.user.createMany({ data: [
    ...company.managers.map((u) => ({ ...account, id: u.id, name: u.name, username: u.username, phone: u.phone, role: Role.REGIONAL_MANAGER, groupId: groupId(u.state) })),
    ...company.officers.map((u) => ({ ...account, id: u.id, name: u.name, username: u.username, phone: u.phone, role: Role.SALES_OFFICER, groupId: groupId(u.state), territory: company.markets.find((m) => m.officer === u.id)!.district })),
    { ...account, id: "ca1", name: "Asha Accounts", username: "asha.accounts", designation: "Accounts Head", role: Role.CUSTOM_ADMIN, adminPermissions: { ...FULL_READ, payments: ["read", "payment"], cnRequests: ["read", "approve", "reject", "post", "verifyPayment"], recoveryPlanning: ["read", "approve", "return"], reports: ["read", "export"], lastPaymentReport: ["read", "export", "create"], tallyConnection: ["read", "refresh"], dealerLedger: ["read", "export"] } },
    { ...account, id: "ca2", name: "Omkar Operations", username: "omkar.operations", designation: "Sales Coordinator", role: Role.CUSTOM_ADMIN, adminPermissions: { ...FULL_READ, salesPlanning: ["read", "update"], partyPlanning: ["read", "manage"], approvals: ["read"], performance: ["read"], dealers: ["read", "update"], dealerTags: ["read"] } },
    { ...account, id: "ca3", name: "Lata Viewer", username: "lata.viewer", designation: "Management Trainee", role: Role.CUSTOM_ADMIN, isActive: false, adminPermissions: { dashboard: ["read"] } },
  ] });
  await prisma.rmAssignment.createMany({ data: company.officers.flatMap((o) => { const rm = company.states.find((s) => s.key === o.state)!.rm; return rm ? [{ officerId: o.id, managerId: rm, effectiveFrom: since }] : []; }) });
  for (const state of company.states) {
    const team = company.officers.filter((o) => o.state === state.key);
    await prisma.userSubgroup.create({ data: { id: `ts-${state.key}`, groupId: groupId(state.key), name: `${state.name} Field Team`, nameKey: `${state.name} field team`.toLowerCase(), createdAt: since, memberships: { create: team.slice(0, Math.max(1, team.length - 1)).map((o) => ({ userId: o.id })) } } });
    for (const name of state.districts) {
      const mine = company.markets.filter((m) => m.state === state.key && m.district === name);
      await prisma.district.create({ data: { groupId: groupId(state.key), name, nameKey: districtKey(name), createdById: admin.userId, createdAt: since, memberships: { create: [...new Set(mine.map((m) => m.officer))].map((userId) => ({ userId })) } } });
    }
  }
  await prisma.market.createMany({ data: company.markets.map((m, i) => ({ id: marketId(i), name: m.name, nameKey: marketNameKey(m.name), potential: m.potential, source: m.source === "NEW" ? "REQUESTED" : "EXISTING", expectedParties: m.source === "NEW" ? m.parties : null, createdById: OWNER_ID, createdAt: since })) });
}

const CATEGORIES: [number, string, string][] = [[0.05, "Herbicide - Generic", "#8b5cf6"], [0.15, "Herbicide - Special", "#0ea5e9"], [0.25, "Insecticide & Fungicide", "#22c55e"], [0.35, "Bio Products", "#f59e0b"], [1, "Nutrition", "#ef4444"]];
export async function products({ company, t }: World) {
  const since = at(addDays(t.yearStart, -190), "11:00");
  await prisma.category.createMany({ data: CATEGORIES.map(([nbvPercent, name, color], i) => ({ id: `tc-${i + 1}`, name, nbvPercent, color, notation: name[0]!, createdAt: since })) });
  await prisma.brand.createMany({ data: ["Test Core", "Test Bio"].map((name, i) => ({ id: `tb-${i + 1}`, name, createdAt: since })) });
  await prisma.packSize.createMany({ data: CANONICAL_PLANNING_PACKS.map((name, i) => ({ id: `tk-${i + 1}`, name, displayOrder: i + 1, isPlanning: true, createdAt: since })) });
  await prisma.product.createMany({ data: [
    ...company.products.map((p, i) => ({ id: productId(i), name: p.name, technicalName: p.technical, rate: p.rate, nbvPercent: p.nbv, categoryId: `tc-${CATEGORIES.findIndex((c) => c[0] === p.nbv) + 1}`, brandId: p.nbv === 0.35 ? "tb-2" : "tb-1", createdAt: since })),
    { id: "tp-old", name: "DISCONTINUED SAMPLE", technicalName: "No longer sold", rate: 250, nbvPercent: 0.25, categoryId: "tc-3", brandId: "tb-1", isActive: false, createdAt: since },
  ] });
  await prisma.groupProductCatalogue.createMany({ data: company.states.flatMap((s) => company.products.flatMap((p, i) => p.states.includes(s.key) ? [{ groupId: groupId(s.key), productId: productId(i), price: statePrice(p, s.key), priceIsInitial: false, isClearance: p.clearance.includes(s.key), clearanceQty: p.clearance.includes(s.key) ? 200 + i * 10 : null, createdAt: since }] : [])) });
}

/** The day a dealer moved to its Regional Manager: the 15th of this season's second month, or last month. */
export const moveDay = (t: World["t"]) => { const month = [`${t.current.months[1]}`, t.active.at(-2) ?? t.month].sort()[0]!; return [`${month}-15`, addDays(t.today, -5)].sort()[0]!; };
export async function assign(world: World, pick: (d: DealerSpec) => boolean) {
  const { company, t } = world, since = addDays(t.yearStart, -120);
  const rows: Prisma.DealerAssignmentCreateManyInput[] = [];
  for (const d of company.dealers.filter((d) => d.owner && pick(d))) {
    const start = at(since, "10:00"), handed = at(addDays(t.previous.from + "-01", -20), "10:00");
    if (d.movedFrom) rows.push({ dealerId: d.id, officerId: d.movedFrom, effectiveFrom: start });
    else if (d.previousOwner) rows.push({ dealerId: d.id, officerId: d.previousOwner, effectiveFrom: at(addDays(since, -200), "10:00"), effectiveTo: handed }, { dealerId: d.id, officerId: d.owner!, effectiveFrom: handed });
    else rows.push({ dealerId: d.id, officerId: d.owner!, effectiveFrom: start });
  }
  await prisma.dealerAssignment.createMany({ data: rows });
}

export async function dealers(world: World) {
  const { company, t, admin } = world;
  const districts = new Map((await prisma.district.findMany({ select: { id: true, name: true } })).map((d) => [d.name, d.id]));
  const created = (i: number) => at(addDays(t.yearStart, -180 + (i % 50)), "12:00");
  await prisma.dealer.createMany({ data: company.dealers.map((d, i) => ({ id: d.id, name: d.name, town: d.town, mobile: d.mobile, village: d.town, district: company.markets.find((m) => m.name === d.market)?.district ?? null, address: `Main Road, ${d.town}`, createdByUserId: admin.userId, createdFrom: "MASTER", createdAt: created(i) })) });
  await prisma.dealerAlias.createMany({ data: company.dealers.flatMap((d) => d.linked ? d.ledgers.map((name) => ({ systemDealerId: d.id, tallyName: name, tallyKey: tight(name) })) : []) });
  await prisma.dealerMarketMapping.createMany({ data: company.dealers.flatMap((d, i) => {
    const m = company.markets.find((x) => x.name === d.market);
    // Some dealers miss their district or potential as well.
    return m ? [{ dealerId: d.id, marketId: marketId(company.markets.indexOf(m)), marketText: m.name, district: i % 9 === 4 ? null : m.district, districtId: i % 9 === 4 ? null : districts.get(m.district)!, potential: i % 7 === 5 ? null : (["A", "B", "C"] as const)[i % 3], updatedById: admin.userId }] : [];
  }) });
  for (const [name, marker] of [["Legal", "L"], ["Defaulter", "D"], ["Key Account", "KEY"], ["New Dealer", "NEW"]] as const) await saveTag(admin, { name, markerType: "TEXT", marker, isActive: true });
  const tags = new Map((await prisma.dealerTag.findMany({ select: { id: true, name: true } })).map((x) => [x.name, x.id]));
  for (const d of company.dealers) if (d.tag) await directTag(admin, { dealerId: d.id, tagId: tags.get(d.tag)!, operation: "ADD" });
}
/** Pending, inactive and defaulter dealers get their status last, after everything that needs an active dealer. */
export async function statuses({ company }: World) {
  for (const status of ["PENDING", "INACTIVE", "DEFAULTER"] as const)
    await prisma.dealer.updateMany({ where: { id: { in: company.dealers.filter((d) => d.status === status).map((d) => d.id) } }, data: { status, isActive: status !== "INACTIVE" } });
}

export async function seasons({ t }: World) {
  const all: SeasonSpec[] = [t.previous, t.current, t.next, seasonOf(t.next.to.slice(0, 7))];
  for (const s of all.slice(0, 3)) await findOrCreateSeason({ name: s.name, startMonth: +s.from.slice(5), startYear: +s.from.slice(0, 4), endMonth: +s.to.slice(5), endYear: +s.to.slice(0, 4) });
  // Every month is open while its history is written; the finished ones are closed at the end.
  await prisma.seasonMonth.updateMany({ data: { status: "OPEN" } });
  // The day the present report deadline came into force: before the first day of the dummy history.
  await prisma.$executeRaw`INSERT INTO "DailyReportRollout" ("id", "effectiveAt") VALUES ('SO_MIDNIGHT', ${at(addDays(t.dailyFrom, -40), "00:00")}) ON CONFLICT ("id") DO UPDATE SET "effectiveAt" = EXCLUDED."effectiveAt"`;
}
export async function closeOldMonths({ t }: World) {
  const id = async (from: string) => (await prisma.season.findFirstOrThrow({ where: { startYear: +from.slice(0, 4), startMonth: +from.slice(5) }, select: { id: true } })).id;
  await prisma.season.update({ where: { id: await id(t.previous.from) }, data: { status: SeasonStatus.CLOSED } });
  // This season's oldest finished month is closed, the last one stays open; months ahead stay locked.
  const old = t.current.months.filter((m) => m < t.month).slice(0, -1), later = t.current.months.filter((m) => m > t.month).slice(1);
  const current = await id(t.current.from);
  for (const [months, status] of [[old, "CLOSED"], [later, "LOCKED"]] as const) for (const m of months) await prisma.seasonMonth.updateMany({ where: { seasonId: current, calendarYear: +m.slice(0, 4), calendarMonth: +m.slice(5) }, data: { status } });
}
