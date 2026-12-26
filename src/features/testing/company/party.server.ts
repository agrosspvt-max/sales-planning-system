import "server-only";
import { prisma } from "@/lib/prisma";
import { currentBusinessDate } from "@/lib/daily-work";
import { actOnMarketRequest, createMarketRequest } from "@/features/party-planning/territory.server";
import { actOnSeasonalPlan, createSeasonalPlan, createSeasonalSheet, submitSeasonalPlan, submitSeasonalSheet } from "@/features/party-planning/seasonal.server";
import { listEligibleMarkets } from "@/features/party-planning/seasonal-markets.server";
import { actOnMonthlySheet, appointRow, changeRowStatus, createMonthlyPlan, createMonthlySheet, submitMonthlySheet } from "@/features/party-planning/monthly.server";
import { addAdditionalDealer, createAdditionalRequest, requestDealerOptions } from "@/features/planning/additional-plan.server";
import { approvePlan, rejectPlan, returnPlan, saveLines, submitPlan } from "@/features/planning/service.server";
import type { PlanningMode } from "@/lib/calc";
import { requestMode } from "@/lib/additional-plan";
import { reconcilePlanningTasks } from "@/features/planning-tasks/service.server";
import { addDays, at, isWorkingDay } from "./calendar";
import { random } from "./random";
import { packSplit } from "./targets";
import { groupId, passed, productId, refused, type World } from "./world.server";

const PARTY_A = ["Naveen", "Suresh", "Mahesh", "Kamal", "Rajat", "Devendra", "Pankaj", "Yogesh", "Bharat", "Lokesh", "Tarun", "Umesh"];
const PARTY_B = ["Krishi Bhandar", "Agro Centre", "Khad Beej", "Farm Care", "Kisan Store"];
const TURNOVER = ["LT_50L", "50L_TO_1CR", "1CR_TO_2CR", "2CR_TO_4CR"];
const reviewer = (world: World, owner: string) => { const rm = world.managerOf(owner); return rm ? world.ctx(rm) : null; };
const sentBack = { action: "reject", reason: "Too close to an existing dealer. Choose another market." };

/** New markets asked for, then each officer's Seasonal Party Plan with every approval stage in it. */
export async function partySeason(world: World) {
  const { t, time, admin, officers, company } = world, seasonId = world.seasons.get(t.current.from)!, first = `${t.current.from}-01`, r = random(`party:${company.seed}`);
  for (const [i, id] of officers.entries()) {
    const ctx = world.ctx(id), rm = reviewer(world, id), district = await prisma.district.findFirstOrThrow({ where: { groupId: groupId(ctx.groupId!.slice(3)), memberships: { some: { userId: id } } }, select: { id: true, name: true } });
    const ask = async (name: string, day: string, stage: number) => {
      if (!passed(day, "11:00")) return;
      const request = await time.at(at(day, "11:00"), () => createMarketRequest(ctx, { marketName: name, potential: r.pick(["A", "B", "C"]), numberOfParties: r.int(1, 4), districtId: district.id }));
      // 0 waiting for the manager, 1 waiting for the Admin, 2 approved, 3 refused.
      if (stage === 0 && rm) return;
      if (rm && passed(addDays(day, 1), "10:00")) await time.at(at(addDays(day, 1), "10:00"), () => actOnMarketRequest(rm, request.id, { action: "approve" }));
      if (stage >= 2 && passed(addDays(day, 2), "15:00")) await time.at(at(addDays(day, 2), "15:00"), () => actOnMarketRequest(admin, request.id, stage === 2 ? { action: "approve" } : { action: "reject", reason: "This market is already covered from the next town." }));
    };
    // The first season's names are plain; a later season asks for other markets.
    const again = (await prisma.market.count({ where: { name: `${district.name} Khurd ${i + 1}` } })) ? ` ${t.current.name} ${t.current.from.slice(0, 4)}` : "";
    await ask(`${district.name} Khurd ${i + 1}${again}`, addDays(first, 1), 2);
    if (i % 3 !== 2 && !again) await ask(`${district.name} Mandi ${i + 1}`, addDays(t.today, -4 - i), i % 4);
    if (!passed(addDays(first, 5), "10:00")) continue;
    const { markets } = await listEligibleMarkets(id), pick = r.shuffle(markets.filter((m) => m.id)).slice(0, 6);
    const sheet = await time.at(at(addDays(first, 5), "10:00"), async () => {
      const made = await createSeasonalSheet(ctx, { seasonId });
      for (const m of pick.slice(0, 5)) await createSeasonalPlan(ctx, { sheetId: made.id, marketId: m.id });
      return made;
    });
    if (!passed(addDays(first, 6), "12:00")) continue;
    await time.at(at(addDays(first, 6), "12:00"), () => submitSeasonalSheet(ctx, sheet.id));
    const rows = await prisma.seasonalPlan.findMany({ where: { sheetId: sheet.id }, select: { id: true }, orderBy: { id: "asc" } });
    if (rm && passed(addDays(first, 7), "10:30")) await time.at(at(addDays(first, 7), "10:30"), async () => { for (const [k, x] of rows.entries()) await actOnSeasonalPlan(rm, x.id, k === 4 && i % 3 === 0 ? sentBack : { action: "approve" }); });
    if (passed(addDays(first, 8), "16:00")) await time.at(at(addDays(first, 8), "16:00"), async () => { for (const [k, x] of rows.entries()) if (!(rm && k === 4 && i % 3 === 0)) await actOnSeasonalPlan(admin, x.id, k === 4 && i % 3 === 1 ? sentBack : { action: "approve" }); });
    // One more market added this week: in draft, or waiting for the manager or the Admin.
    if (pick[5] && passed(addDays(t.today, -3), "10:00") && addDays(t.today, -3) > addDays(first, 9)) {
      const extra = await time.at(at(addDays(t.today, -3), "10:00"), () => createSeasonalPlan(ctx, { sheetId: sheet.id, marketId: pick[5]!.id }));
      if (i % 3) await time.at(at(addDays(t.today, -3), "16:00"), () => submitSeasonalPlan(ctx, extra.id));
      if (i % 3 === 2 && rm) await time.at(at(addDays(t.today, -2), "11:00"), () => actOnSeasonalPlan(rm, extra.id, { action: "approve" }));
    }
  }
}

const monthlyRows = (owner: string, month: string) => prisma.partyMonthlyPlan.findMany({ where: { ownerId: owner, seasonMonth: { calendarYear: +month.slice(0, 4), calendarMonth: +month.slice(5) } }, select: { id: true, opStatus: true, approvalStatus: true, marketNameAtPlanning: true, options: { select: { partyName: true }, orderBy: { optionNo: "asc" } } }, orderBy: { id: "asc" } });
const documents = (complete: boolean) => ({ to: "DOC_SENT", sent: { documentStatus: complete ? "COMPLETE" : "INCOMPLETE", chequeStatus: complete ? "COMPLETE" : "INCOMPLETE", documentNotSent: false, other: null } });
const received = { to: "DOC_RECEIVED", received: { documents: true, checks: true, other: null } };

type MonthlyRow = Awaited<ReturnType<typeof monthlyRows>>[number];
async function appoint(world: World, owner: string, row: MonthlyRow, day: string, serial: number) {
  const name = `${row.options[0]?.partyName ?? "New Party"} ${row.marketNameAtPlanning}`, user = world.ctx(owner);
  const district = (await prisma.district.findFirst({ where: { groupId: user.groupId!, memberships: { some: { userId: owner } } }, select: { name: true } }))?.name ?? row.marketNameAtPlanning;
  await world.time.at(at(day, "15:20"), () => appointRow(world.admin, row.id, {
    dealer: { officerId: owner, name, mobile: `90001${String(10_000 + serial)}`, village: row.marketNameAtPlanning, tehsil: district, district, address: "Main Market Road", town: row.marketNameAtPlanning, force: true },
    verification: { documentsComplete: true, securityDepositCleared: true }, remarks: "All papers checked",
  }));
}

/** A month's appointment plans: parties to meet, approvals, and how far each appointment got. */
export async function partyMonth(world: World, month: string) {
  const { t, time, admin, officers, company } = world, seasonId = world.seasons.get(t.current.from)!, monthId = world.months.get(month)!, r = random(`party:${company.seed}:${month}`);
  const ahead = month > t.month, day = (n: number) => (ahead ? addDays(t.today, -3 + n) : `${month}-${String(n).padStart(2, "0")}`), index = t.current.months.indexOf(month);
  for (const [i, id] of officers.entries()) {
    if (ahead && i % 3 !== 0) continue;
    if (!passed(day(1), "13:30")) break;
    const ctx = world.ctx(id), rm = reviewer(world, id);
    // A month somebody has already begun stays as it is.
    if (await prisma.partyMonthlySheet.count({ where: { ownerId: id, seasonMonthId: monthId } })) continue;
    const seasonal = await prisma.seasonalPlan.findMany({ where: { ownerId: id, seasonId, approvalStatus: "APPROVED", appointmentStatus: "PENDING" }, select: { id: true }, orderBy: { id: "asc" } });
    const mine = Array.from({ length: Math.min(2, seasonal.length) }, (_, k) => seasonal[(index * 2 + k) % seasonal.length]!);
    if (!mine.length) continue;
    const party = () => `${r.pick(PARTY_A)} ${r.pick(PARTY_B)}`;
    const sheet = await time.at(at(day(1), "13:30"), async () => {
      const made = await createMonthlySheet(ctx, { seasonId, seasonMonthId: monthId });
      for (const s of mine) {
        const names = new Set<string>();
        while (names.size < (i % 4 === 1 ? 3 : 2)) names.add(party());
        await createMonthlyPlan(ctx, { sheetId: made.id, seasonalPlanId: s.id, planDate: `${month}-${String(r.int(12, 26)).padStart(2, "0")}`, options: [...names].map((name) => ({ partyName: name, turnoverCategory: r.pick(TURNOVER) })) });
      }
      return made;
    });
    const stage = month < t.month ? 9 : ahead ? 0 : i === 1 ? 0 : i === 3 ? 1 : i === 7 ? 2 : i === 5 ? 3 : 9;
    if (stage === 0 || !passed(day(2), "11:30")) continue;
    await time.at(at(day(2), "11:30"), () => submitMonthlySheet(ctx, sheet.id));
    if (stage === 1) continue;
    if (rm && passed(day(2), "17:00")) await time.at(at(day(2), "17:00"), () => actOnMonthlySheet(rm, sheet.id, { action: "approve" }));
    if (stage === 2 || !passed(day(3), "12:30")) continue;
    await time.at(at(day(3), "12:30"), () => actOnMonthlySheet(admin, sheet.id, stage === 3 ? { action: "reject", reason: "Add stronger parties before planning this market." } : { action: "approve" }));
    if (month >= t.month) continue;
    // The first party of a finished month: appointed, refused, bounced deposit, papers still missing, or left to the daily visits.
    const row = (await monthlyRows(id, month))[0]!, way = (i + index) % 5, move = (on: number, who: typeof admin, input: unknown) => time.at(at(day(on), "14:00"), () => changeRowStatus(who, row.id, input));
    if (way === 4) continue;
    await move(8, ctx, documents(way !== 3));
    if (way === 3) continue;
    await move(11, admin, received);
    if (way === 0) await appoint(world, id, row, day(14), i * 10 + index);
    if (way === 1) await move(15, admin, { to: "REJECTED", remarks: "The party could not arrange the security deposit." });
    if (way === 2) await move(16, admin, { to: "SD_BOUNCE", remarks: "Security deposit cheque returned unpaid." });
  }
  if (!ahead && passed(day(4), "11:00")) await time.at(at(day(4), "11:00"), () => reconcilePlanningTasks(prisma));
}

/** What happened to the parties whose papers were sent during daily visits. */
export async function partyResults(world: World) {
  const { time, admin, officers, t } = world;
  let n = 0;
  for (const id of officers) for (const month of t.active) for (const row of (await monthlyRows(id, month)).filter((x) => x.opStatus === "DOC_SENT")) {
    const last = await prisma.partyMonthlyStatusEvent.findFirst({ where: { monthlyPlanId: row.id }, orderBy: { createdAt: "desc" }, select: { createdAt: true } });
    const sent = currentBusinessDate(last?.createdAt ?? new Date()), way = n++ % 4;
    if (way === 3 || !passed(addDays(sent, 2), "14:00")) continue; // papers on the way
    await time.at(at(addDays(sent, 2), "14:00"), () => changeRowStatus(admin, row.id, received));
    if (way === 2 || !passed(addDays(sent, 4), "15:20")) continue; // waiting for the security deposit
    await appoint(world, id, row, addDays(sent, 4), 500 + n);
  }
}

/** Requests for more: new dealers for the season or month, and more for dealers already planned. */
export async function additionalPlans(world: World) {
  const { t, time, admin, company, people } = world, seasonId = world.seasons.get(t.current.from)!, monthId = world.months.get(t.month)!;
  const r = random(`additional:${company.seed}`), workday = (n: number) => { let d = addDays(t.today, n); while (!isWorkingDay(d)) d = addDays(d, -1); return d; };
  const { seasonalMode, monthlyMode } = await prisma.season.findUniqueOrThrow({ where: { id: seasonId }, select: { seasonalMode: true, monthlyMode: true } });
  const run = async (owner: string, how: { dealerType: "NEW" | "EXISTING"; planType: "SEASONAL" | "MONTHLY" | "BOTH" }, start: string, stage: "DRAFT" | "PENDING_RM" | "PENDING_ADMIN" | "APPROVED" | "RETURNED" | "REJECTED", prefer?: string[]) => {
    const ctx = world.ctx(owner), rm = reviewer(world, owner), state = company.officers.concat(company.managers).find((u) => u.id === owner)!.state;
    if (!passed(start, "16:20")) return false;
    const mode = requestMode(how.planType, seasonalMode as PlanningMode, monthlyMode as PlanningMode);
    const made = await time.at(at(start, "12:10"), async () => {
      const { planId } = await createAdditionalRequest(ctx, { seasonId, ...how, seasonMonthId: how.planType === "SEASONAL" ? null : monthId }).catch((error: unknown) => { if (!refused(error)) throw error; return { planId: null }; });
      if (!planId) return null;
      const options = (await requestDealerOptions(ctx, planId)) as { id?: string; dealers?: { id: string }[] }[] | { dealers: { id: string }[] };
      const list = (Array.isArray(options) ? options : options.dealers) as { id: string }[], chosen = (prefer?.length ? list.filter((d) => prefer.includes(d.id)) : list).slice(0, how.dealerType === "NEW" ? 2 : 1);
      if (!chosen.length) return null;
      for (const d of chosen) await addAdditionalDealer(ctx, planId, d.id);
      const have = await prisma.planLine.findMany({ where: { planDealer: { seasonPlanId: planId } }, select: { productId: true, planDealer: { select: { dealerId: true } } } });
      const lines = chosen.flatMap((d) => r.shuffle(company.products.map((p, k) => ({ p, k })).filter(({ p }) => p.states.includes(state))).filter(({ k }) => have.some((l) => l.planDealer.dealerId === d.id && l.productId === productId(k))).slice(0, 4).map(({ p, k }) => {
        const total = r.int(4, 12) * 10, line = { dealerId: d.id, productId: productId(k) };
        // A month is planned as one quantity, a season by pack size.
        return mode === "TOTAL_QUANTITY" ? { ...line, mode: "TOTAL_QUANTITY", value: total, packs: [] } : { ...line, packs: packSplit(total, p.unit, `${d.id}:${p.name}:extra`).map((quantity, n) => ({ packSizeId: `tk-${n + 1}`, quantity })) };
      }));
      await saveLines(ctx, planId, { lines });
      return planId;
    });
    if (!made) return false;
    if (stage === "DRAFT") return true;
    await time.at(at(start, "16:20"), () => submitPlan(ctx, made));
    if (stage === "PENDING_RM" && rm) return true;
    const next = addDays(start, 1);
    if (stage === "RETURNED") { if (passed(next, "11:00")) await time.at(at(next, "11:00"), () => returnPlan(rm ?? admin, made, { remarks: "Please add the pack sizes the dealer asked for." })); return true; }
    if (rm && passed(next, "11:00")) await time.at(at(next, "11:00"), () => approvePlan(rm, made));
    if (stage === "PENDING_ADMIN" || !passed(next, "17:00")) return true;
    await time.at(at(next, "17:00"), async () => { if (stage === "REJECTED") await rejectPlan(admin, made, { remarks: "No stock is available for this product." }); else await approvePlan(admin, made); });
    return true;
  };
  // New dealers: the first officers' are approved, the others wait at each stage. One officer's new dealers have no request yet.
  const stages = ["APPROVED", "PENDING_RM", "APPROVED", "PENDING_ADMIN", "DRAFT"] as const;
  let k = 0;
  for (const id of world.officers) {
    if (k >= stages.length) break;
    if (await run(id, { dealerType: "NEW", planType: k % 2 ? "SEASONAL" : "BOTH" }, workday(-9 + k), stages[k]!)) k++;
  }
  // The dealers that moved to a Regional Manager in the middle of the season come into the manager's plan this way.
  for (const m of company.managers) await run(m.id, { dealerType: "EXISTING", planType: "BOTH" }, workday(-8), "APPROVED", company.dealers.filter((d) => d.movedFrom && d.owner === m.id).map((d) => d.id));
  const more = [["so1", "SEASONAL", "APPROVED"], ["so3", "MONTHLY", "APPROVED"], ["so6", "MONTHLY", "PENDING_RM"], ["so7", "SEASONAL", "PENDING_ADMIN"], ["so8", "MONTHLY", "RETURNED"], ["so4", "SEASONAL", "REJECTED"]] as const;
  for (const [i, [id, planType, stage]] of more.entries()) if (people.includes(id)) await run(id, { dealerType: "EXISTING", planType }, workday(-7 + i), stage);
}
