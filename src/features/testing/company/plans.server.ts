import "server-only";
import * as XLSX from "xlsx";
import { prisma } from "@/lib/prisma";
import { approvePlan, createSalesPlan, rejectPlan, returnPlan, saveLines, setDealerNoPlan, submitPlan } from "@/features/planning/service.server";
import { approveMonthlyPlan, createMonthlyPlan, rejectMonthlyPlan, returnMonthlyPlan, saveMonthlyPlanEntries, setMonthlyDealerNoPlan, submitMonthlyPlan } from "@/features/planning/monthly-plan.server";
import { createRecoveryFromAging, saveRecoveryMonth, saveRecoveryWeek, setRecoveryDealerNoPlan, submitRecoveryWeek, toggleRecoveryWeekLock } from "@/features/recovery/service.server";
import { approveRecoveryPlan, returnRecoveryPlan, submitRecoveryPlan } from "@/features/recovery/approval.server";
import { reconcilePlanningTasks, runAutomaticPlanningTasks } from "@/features/planning-tasks/service.server";
import { addDays, at, monthName } from "./calendar";
import { agingRows } from "./payloads";
import type { Book } from "./book";
import { NO_MONTHLY_OFFICERS, type DealerSpec } from "./company";
import { random } from "./random";
import { monthTarget, packSplit, seasonTarget } from "./targets";
import { each, passed, productId, refused, type World } from "./world.server";

export type Outcome = "DRAFT" | "PENDING_RM" | "PENDING_ADMIN" | "APPROVED" | "RETURNED" | "REJECTED";
const REMARK = { RETURNED: "Please recheck the quantities of the two largest dealers.", REJECTED: "Not in line with last season's sales. Prepare it again." };

/** What one person planned for a season, dealer by dealer. */
const specs = (world: World) => new Map(world.company.dealers.map((d) => [d.id, d]));
/** A dealer who joined later, by appointment or because you added one: a small one that buys a few of the products it may. */
const newcomer = (world: World, id: string, products: string[]): DealerSpec => ({ ...world.company.dealers.find((d) => d.coverage === "PLANNED")!, id, size: 0.5, pace: 1, products: random(`newcomer:${id}`).shuffle([...new Set(products)]).slice(0, 5) });
const nameOfProduct = (world: World, id: string) => world.company.products.find((_, i) => productId(i) === id)?.name;
const holding = async (owner: string) => new Set((await prisma.dealerAssignment.findMany({ where: { officerId: owner, effectiveTo: null }, select: { dealerId: true } })).map((a) => a.dealerId));
const seasonId = (world: World, from: string) => world.seasons.get(from)!;

/** Submits a plan and takes it as far as asked, each step by the person whose turn it is. */
async function decide(world: World, owner: string, outcome: Outcome, moments: [Date, Date, Date], act: { submit: () => Promise<unknown>; approve: (by: string | null) => Promise<unknown>; send: (how: "RETURNED" | "REJECTED", by: string | null) => Promise<unknown> }) {
  if (outcome === "DRAFT") return;
  const rm = owner.startsWith("rm") ? null : world.managerOf(owner), now = Date.now();
  if (+moments[0] > now) return;
  await world.time.at(moments[0], act.submit);
  if (outcome === "PENDING_RM" && rm) return;
  if (+moments[1] > now) return;
  // Without a Regional Manager the plan is with the Admin already.
  if (outcome === "RETURNED") { await world.time.at(moments[1], () => act.send("RETURNED", rm)); return; }
  if (rm) await world.time.at(moments[1], () => act.approve(rm));
  if (outcome === "PENDING_ADMIN" || outcome === "PENDING_RM" || +moments[2] > now) return;
  await world.time.at(moments[2], () => (outcome === "REJECTED" ? act.send("REJECTED", null) : act.approve(null)));
}
const by = (world: World, id: string | null) => (id ? world.ctx(id) : world.admin);

/** The products and pack sizes of every dealer in a plan. */
async function seasonLines(world: World, planId: string, from: string, options: { type?: "SEASONAL" | "YEARLY"; partly?: boolean; noPlanFor?: number }) {
  const { company } = world, factor = options.type === "YEARLY" ? 1.9 : 1;
  const inPlan = await prisma.planDealer.findMany({ where: { seasonPlanId: planId }, select: { dealerId: true, lines: { select: { productId: true } } }, orderBy: { dealerId: "asc" } });
  const spec = specs(world), index = new Map(company.products.map((p, i) => [p.name, i]));
  const lines: unknown[] = [], idle: string[] = [];
  const { officerId } = await prisma.seasonPlan.findUniqueOrThrow({ where: { id: planId }, select: { officerId: true } }), holds = await holding(officerId);
  inPlan.forEach((row, i) => {
    if (!holds.has(row.dealerId)) return; // moved to somebody else since the plan was begun
    if (options.partly && i >= Math.ceil(inPlan.length / 2)) return;
    if (options.noPlanFor && i >= inPlan.length - options.noPlanFor) { idle.push(row.dealerId); return; }
    const dealer = spec.get(row.dealerId) ?? newcomer(world, row.dealerId, row.lines.flatMap((l) => nameOfProduct(world, l.productId) ?? []));
    for (const name of dealer.products) {
      const p = index.get(name)!, product = company.products[p]!;
      if (!row.lines.some((l) => l.productId === productId(p))) continue;
      const total = Math.round(seasonTarget(company, dealer, product, from) * factor);
      lines.push({ dealerId: row.dealerId, productId: productId(p), packs: packSplit(total, product.unit, `${dealer.id}:${name}:${from}`).map((quantity, k) => ({ packSizeId: `tk-${k + 1}`, quantity })) });
    }
  });
  return { lines, idle };
}

/** One person's seasonal (or yearly) plan. The dealers in it are the ones that person looks after at that moment. */
export async function seasonPlan(world: World, owner: string, from: string, outcome: Outcome, options: { type?: "SEASONAL" | "YEARLY"; start: string; partly?: boolean; noPlanFor?: number }) {
  const { time } = world, ctx = world.ctx(owner), start = options.start;
  if (!passed(start, "10:15")) return;
  const planId = await time.at(at(start, "10:15"), () => createSalesPlan(ctx, { seasonId: seasonId(world, from), planningType: options.type ?? "SEASONAL" }));
  const { lines, idle } = await seasonLines(world, planId, from, options);
  await time.at(at(start, "11:40"), async () => {
    await saveLines(ctx, planId, { lines });
    for (const id of idle) await setDealerNoPlan(ctx, planId, id, true, "Dealer is not buying this season");
  });
  await decide(world, owner, options.partly ? "DRAFT" : outcome, [at(addDays(start, 2), "17:20"), at(addDays(start, 4), "12:05"), at(addDays(start, 6), "15:30")], {
    submit: () => submitPlan(ctx, planId), approve: (id) => approvePlan(by(world, id), planId),
    send: (how, id) => (how === "RETURNED" ? returnPlan : rejectPlan)(by(world, id), planId, { remarks: REMARK[how] }),
  });
}

/** The five kinds of unfinished month, on the officers who hold the dealers without a complete monthly plan. */
const monthOutcome = (world: World, i: number, month: string): Outcome => {
  if (month > world.t.month) return (["DRAFT", "APPROVED", "PENDING_RM", "REJECTED"] as Outcome[])[i % 4]!;
  if (month < world.t.month) return "APPROVED";
  if (i === NO_MONTHLY_OFFICERS[1]) return "RETURNED";
  return NO_MONTHLY_OFFICERS.includes(i) ? "DRAFT" : i === 5 ? "PENDING_RM" : "APPROVED";
};

export async function monthlyPlan(world: World, owner: string, month: string) {
  const { company, t, time } = world, i = world.people.indexOf(owner), ctx = world.ctx(owner), start = `${month > t.month ? addDays(t.today, -3) : `${month}-01`}`;
  const plan = await prisma.seasonPlan.findFirst({ where: { officerId: owner, planningType: "SEASONAL", status: "APPROVED", isActiveVersion: true, season: { months: { some: { id: world.months.get(month) } } } }, select: { id: true, seasonId: true } });
  if (!plan || !passed(start, "11:00")) return;
  const monthId = world.months.get(month)!, spec = specs(world), outcome = monthOutcome(world, i, month);
  const { id } = await time.at(at(start, "11:00"), () => createMonthlyPlan(ctx, plan.id, monthId));
  const lines = await prisma.planLine.findMany({ where: { planDealer: { seasonPlanId: plan.id } }, select: { id: true, productId: true, planDealer: { select: { dealerId: true } } } });
  const lineOf = new Map(lines.map((l) => [`${l.planDealer.dealerId}|${l.productId}`, l.id]));
  const inPlan = [...new Set(lines.map((l) => l.planDealer.dealerId))].sort();
  const entries: unknown[] = [], idle: [string, string][] = [];
  const holds = await holding(owner);
  for (const id of inPlan) if (!spec.has(id)) spec.set(id, newcomer(world, id, lines.filter((l) => l.planDealer.dealerId === id).flatMap((l) => nameOfProduct(world, l.productId) ?? [])));
  inPlan.forEach((dealerId, k) => {
    const dealer = spec.get(dealerId)!;
    // These dealers' month is left unfinished: nothing entered, or only one product.
    if (month >= t.month && dealer.coverage === "NO_MONTHLY") { if (k % 3 !== 0) return; }
    if (!holds.has(dealerId)) { idle.push([dealerId, "Dealer now belongs to another officer"]); return; }
    if (dealer.coverage === "NO_MONTHLY" && k % 2 === 0) { idle.push([dealerId, "No demand this month"]); return; }
    for (const [n, name] of dealer.products.entries()) {
      if (dealer.coverage === "NO_MONTHLY" && n > 0) break;
      const p = company.products.findIndex((x) => x.name === name), line = lineOf.get(`${dealerId}|${productId(p)}`);
      if (line) entries.push({ planLineId: line, seasonMonthId: monthId, planQty: monthTarget(company, dealer, company.products[p]!, month) });
    }
  });
  await time.at(at(start, "12:30"), async () => {
    if (entries.length) await saveMonthlyPlanEntries(ctx, id, { entries });
    for (const [dealerId, reason] of idle) await setMonthlyDealerNoPlan(ctx, id, dealerId, true, reason);
  });
  // An unfinished month cannot be sent, so the officer whose plan came back completes it before sending and reopens it afterwards.
  const unfinished = month >= t.month && inPlan.filter((d) => spec.get(d)!.coverage === "NO_MONTHLY");
  if (outcome === "RETURNED" && unfinished) await time.at(at(start, "13:00"), async () => { for (const d of unfinished) await setMonthlyDealerNoPlan(ctx, id, d, true, "To be planned later"); });
  await decide(world, owner, outcome === "APPROVED" && unfinished && unfinished.length ? "DRAFT" : outcome, [at(addDays(start, 1), "17:10"), at(addDays(start, 2), "11:20"), at(addDays(start, 3), "16:00")], {
    submit: () => submitMonthlyPlan(ctx, id), approve: (who) => approveMonthlyPlan(by(world, who), id),
    send: (how, who) => (how === "RETURNED" ? returnMonthlyPlan : rejectMonthlyPlan)(by(world, who), id, how === "RETURNED" ? "Five dealers are still without a monthly figure. Please plan them." : REMARK.REJECTED),
  });
  if (outcome === "RETURNED" && unfinished && passed(addDays(start, 2), "15:00")) await time.at(at(addDays(start, 2), "15:00"), async () => { for (const d of unfinished) await setMonthlyDealerNoPlan(ctx, id, d, false); });
}

const WEEK_START = [4, 8, 15, 22];
/** The month's Recovery plans, made from the outstanding report as an Admin does, then planned week by week. */
export async function recovery(world: World, book: Book, month: string) {
  const { t, time, admin } = world, day = (n: number) => `${month}-${String(n).padStart(2, "0")}`, monthId = world.months.get(month)!;
  if (!passed(day(1), "13:00")) return;
  const sheet = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(sheet, XLSX.utils.aoa_to_sheet(agingRows(book, addDays(day(1), -1)), { cellDates: true }), "Bills Receivable");
  const file = XLSX.write(sheet, { type: "buffer", bookType: "xlsx" }) as Buffer;
  await time.at(at(day(1), "13:00"), () => createRecoveryFromAging(admin, file, `Bills Receivable ${monthName(month)}.xlsx`, { seasonMonthId: monthId, cutoffDate: day(1), officerIds: world.people }));
  const plans = await prisma.recoveryPlan.findMany({ where: { seasonMonthId: monthId }, select: { id: true, officerId: true, dealers: { select: { dealerId: true, overdue: true, due: true, outstanding: true }, orderBy: { dealerId: "asc" } } } });
  const r = random(`recovery:${world.company.seed}:${month}`);
  const amounts = new Map<string, Map<string, number>>();
  const reasons = ["Payment not updated", "CN not updated", "Showing interest only"];
  for (const plan of plans) amounts.set(plan.id, new Map(plan.dealers.map((d) => {
    const due = Number(d.overdue) + Number(d.due);
    return [d.dealerId, due < 1000 || r.chance(0.08) ? 0 : Math.max(500, Math.round((due * (0.35 + r() * 0.6)) / 500) * 500)];
  })));
  const enter = async (plan: (typeof plans)[number], hour: string) => {
    if (!passed(day(1), hour)) return;
    const ctx = world.ctx(plan.officerId), mine = amounts.get(plan.id)!, last = month === t.month && plan.officerId === world.people[1];
    const rows = last ? plan.dealers.slice(0, 4) : plan.dealers;
    await saveRecoveryMonth(ctx, plan.id, { entries: rows.filter((d) => mine.get(d.dealerId)).map((d) => ({ dealerId: d.dealerId, monthRecoveryPlan: Math.min(mine.get(d.dealerId)!, Number(d.overdue) + Number(d.due)) })) });
    for (const [k, d] of rows.entries()) if (!mine.get(d.dealerId)) await setRecoveryDealerNoPlan(ctx, plan.id, d.dealerId, true, Number(d.outstanding) ? reasons[k % 3] : "Other", "Nothing is due this month");
  };
  if (passed(day(1), "15:00")) await time.at(at(day(1), "15:00"), () => each(plans, (p) => enter(p, "15:00")));
  const waiting: Record<string, Outcome> = month === t.month ? { [world.people[1]!]: "DRAFT", [world.people[3]!]: "PENDING_RM", [world.people[7]!]: "PENDING_ADMIN", [world.people[6]!]: "RETURNED" } : {};
  await automaticTasks(world, day(2));
  for (const plan of plans) {
    const ctx = world.ctx(plan.officerId);
    await decide(world, plan.officerId, waiting[plan.officerId] ?? "APPROVED", [at(day(2), "10:40"), at(day(2), "16:10"), at(day(3), "12:15")], {
      submit: () => submitRecoveryPlan(ctx, plan.id), approve: (id) => approveRecoveryPlan(by(world, id), plan.id), send: (_, id) => returnRecoveryPlan(by(world, id), plan.id, "Please plan more against the overdue bills."),
    });
  }
  for (const [w, from] of WEEK_START.entries()) {
    if (day(from) > t.today || !passed(day(from), "10:00")) break;
    await recoveryWeek(world, month, w);
  }
}
/** One week of a month's Recovery plans, from the amounts planned for the month. Weeks somebody has already entered stay as they are. `lateOn`: the officers who had not begun it do so on that day. */
export async function recoveryWeek(world: World, month: string, w: number, lateOn?: string) {
  const { t, time } = world, day = (n: number) => `${month}-${String(n).padStart(2, "0")}`, start = lateOn ?? day(WEEK_START[w]!);
  const current = !lateOn && month === t.month && (w === 3 || day(WEEK_START[w + 1]!) > t.today);
  const plans = await prisma.recoveryPlan.findMany({
    where: { seasonMonthId: world.months.get(month)!, officerId: { in: world.people }, status: "APPROVED", weeklyEditEnabled: true, lifecycleState: "ACTIVE", weekSubmissions: { none: { weekNo: w + 1 } }, dealers: { none: { weekPlans: { some: { weekNo: w + 1, weekRecoveryPlan: { gt: 0 } } } } } },
    select: { id: true, officerId: true, dealers: { select: { dealerId: true, monthRecoveryPlan: true }, orderBy: { dealerId: "asc" } } },
  });
  if (!lateOn) await automaticTasks(world, start);
  await time.at(at(start, "10:00"), () => each(plans, async (plan) => {
    const ctx = world.ctx(plan.officerId), i = world.people.indexOf(plan.officerId);
    // In the running week some officers have sent their week, some have only begun it and some have not.
    if (current && i % 4 === 2) return;
    const entries = plan.dealers.map((d, k) => {
      const share = k % 3 === w % 3 || w === 3 ? 0.4 : 0.2, amount = Math.floor((Number(d.monthRecoveryPlan ?? 0) * share) / 100) * 100;
      return { dealerId: d.dealerId, weekRecoveryPlan: amount, noPlan: amount === 0 };
    });
    // A week an Admin has locked for one officer stays shut; the others go on.
    try { await saveRecoveryWeek(ctx, plan.id, { weekNo: w + 1, entries: current && i % 4 === 1 ? entries.slice(0, 3) : entries });
    if (!(current && i % 4 === 1)) await submitRecoveryWeek(ctx, plan.id, { weekNo: w + 1 }); } catch (error) { if (!refused(error)) throw error; console.warn(`Recovery week ${w + 1} left out for ${plan.officerId}: ${error.message}`); }
  }));
  // The tasks for the plans just sent are done.
  if (passed(start, "10:40")) await time.at(at(start, "10:40"), () => reconcilePlanningTasks(prisma));
}

/** Exceptions made by the Admin this month: a past week opened again for one officer, the running week shut for another. */
export async function weekLocks(world: World) {
  const { t, admin } = world, week = WEEK_START.findLastIndex((n) => n <= +t.today.slice(8)) + 1;
  const plans = await prisma.recoveryPlan.findMany({ where: { seasonMonthId: world.months.get(t.month)!, status: "APPROVED" }, select: { id: true }, orderBy: { officerId: "asc" } });
  if (week > 1 && plans[0]) await toggleRecoveryWeekLock(admin, plans[0].id, { weekNo: 1 });
  if (week && plans.length > 1) await toggleRecoveryWeekLock(admin, plans.at(-1)!.id, { weekNo: week });
}

/** From wherever a plan stands to approved, each step by the person whose turn it is. */
async function bringHome(world: World, owner: string, status: string, day: string, act: { submit: () => Promise<unknown>; approve: (id: string | null) => Promise<unknown> }) {
  const rm = owner.startsWith("rm") ? null : world.managerOf(owner);
  if (["DRAFT", "RETURNED", "REJECTED"].includes(status)) { await world.time.at(at(day, "10:30"), act.submit); status = rm ? "PENDING_RM" : "PENDING_ADMIN"; }
  if (status === "PENDING_RM") await world.time.at(at(day, "12:00"), () => act.approve(rm));
  await world.time.at(at(day, "16:00"), () => act.approve(null));
}
/** Whether only the simulator has worked on a plan: it has not changed since the dummy company was finished. */
const untouched = (plan: { updatedAt: Date; lastSavedAt: Date }, finished: Date) => plan.updatedAt <= finished && plan.lastSavedAt <= finished;

/** A new season begins: whoever has no plan makes one, and the simulator's own plans that still waited are completed. Yours stay as you left them. */
export async function continueSeason(world: World, owner: string, finished: Date) {
  const from = world.t.current.from, first = `${from}-01`, plan = await prisma.seasonPlan.findFirst({ where: { officerId: owner, seasonId: seasonId(world, from), planningType: "SEASONAL" }, orderBy: { version: "desc" }, select: { id: true, status: true, updatedAt: true, lastSavedAt: true } });
  if (!plan) {
    if (await prisma.dealerAssignment.count({ where: { officerId: owner, effectiveTo: null } })) await seasonPlan(world, owner, from, "APPROVED", { start: first });
    return;
  }
  if (plan.status === "APPROVED" || !untouched(plan, finished)) return;
  const ctx = world.ctx(owner);
  if (["DRAFT", "RETURNED", "REJECTED"].includes(plan.status)) await world.time.at(at(first, "10:15"), async () => saveLines(ctx, plan.id, { lines: (await seasonLines(world, plan.id, from, {})).lines }));
  await bringHome(world, owner, plan.status, first, { submit: () => submitPlan(ctx, plan.id), approve: (id) => approvePlan(by(world, id), plan.id) });
}
/** The same for a new month. */
export async function continueMonth(world: World, owner: string, finished: Date) {
  const { t } = world, monthId = world.months.get(t.month)!, first = `${t.month}-01`;
  const plan = await prisma.monthlyPlan.findFirst({ where: { officerId: owner, seasonMonthId: monthId, lifecycleState: "ACTIVE" }, select: { id: true, status: true, updatedAt: true, lastSavedAt: true } });
  if (!plan) return monthlyPlan(world, owner, t.month);
  if (plan.status === "APPROVED" || !untouched(plan, finished)) return;
  const ctx = world.ctx(owner);
  if (["DRAFT", "RETURNED", "REJECTED"].includes(plan.status)) await world.time.at(at(first, "10:15"), async () => {
    // Dealers nobody has got to yet are marked as not buying this month, so the plan can be sent.
    const open = await prisma.$queryRaw<{ dealerId: string }[]>`
      SELECT d."dealerId" FROM "PlanDealer" d JOIN "MonthlyPlan" m ON m."seasonPlanId" = d."seasonPlanId" WHERE m."id" = ${plan.id}
        AND NOT EXISTS (SELECT 1 FROM "PlanLine" l JOIN "MonthlyEntry" e ON e."planLineId" = l."id" WHERE l."planDealerId" = d."id" AND e."seasonMonthId" = ${monthId} AND e."planQty" > 0)
        AND NOT EXISTS (SELECT 1 FROM "MonthlyPlanDealer" s WHERE s."monthlyPlanId" = m."id" AND s."dealerId" = d."dealerId" AND s."noPlan")`;
    for (const d of open) await setMonthlyDealerNoPlan(ctx, plan.id, d.dealerId, true, "No demand this month");
  });
  await bringHome(world, owner, plan.status, first, { submit: () => submitMonthlyPlan(ctx, plan.id), approve: (id) => approveMonthlyPlan(by(world, id), plan.id) });
}

/** The morning run that sends planning tasks, on the days it had something to send. */
export async function automaticTasks(world: World, day: string) {
  if (passed(day, "07:00")) await world.time.at(at(day, "07:00"), () => runAutomaticPlanningTasks());
}
