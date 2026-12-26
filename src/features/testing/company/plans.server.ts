import "server-only";
import * as XLSX from "xlsx";
import { prisma } from "@/lib/prisma";
import { approvePlan, createSalesPlan, rejectPlan, returnPlan, saveLines, setDealerNoPlan, submitPlan } from "@/features/planning/service.server";
import { approveMonthlyPlan, createMonthlyPlan, rejectMonthlyPlan, returnMonthlyPlan, saveMonthlyPlanEntries, setMonthlyDealerNoPlan, submitMonthlyPlan } from "@/features/planning/monthly-plan.server";
import { createRecoveryFromAging, saveRecoveryMonth, saveRecoveryWeek, setRecoveryDealerNoPlan, submitRecoveryWeek } from "@/features/recovery/service.server";
import { approveRecoveryPlan, returnRecoveryPlan, submitRecoveryPlan } from "@/features/recovery/approval.server";
import { reconcilePlanningTasks, runAutomaticPlanningTasks } from "@/features/planning-tasks/service.server";
import { addDays, at, monthName } from "./calendar";
import { agingRows } from "./payloads";
import type { Book } from "./book";
import { NO_MONTHLY_OFFICERS } from "./company";
import { random } from "./random";
import { monthTarget, packSplit, seasonTarget } from "./targets";
import { each, passed, productId, type World } from "./world.server";

export type Outcome = "DRAFT" | "PENDING_RM" | "PENDING_ADMIN" | "APPROVED" | "RETURNED" | "REJECTED";
const REMARK = { RETURNED: "Please recheck the quantities of the two largest dealers.", REJECTED: "Not in line with last season's sales. Prepare it again." };

/** What one person planned for a season, dealer by dealer. */
const specs = (world: World) => new Map(world.company.dealers.map((d) => [d.id, d]));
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

/** One person's seasonal (or yearly) plan. The dealers in it are the ones that person looks after at that moment. */
export async function seasonPlan(world: World, owner: string, from: string, outcome: Outcome, options: { type?: "SEASONAL" | "YEARLY"; start: string; partly?: boolean; noPlanFor?: number }) {
  const { company, time } = world, ctx = world.ctx(owner), start = options.start, factor = options.type === "YEARLY" ? 1.9 : 1;
  if (!passed(start, "10:15")) return;
  const planId = await time.at(at(start, "10:15"), () => createSalesPlan(ctx, { seasonId: seasonId(world, from), planningType: options.type ?? "SEASONAL" }));
  const inPlan = await prisma.planDealer.findMany({ where: { seasonPlanId: planId }, select: { dealerId: true, lines: { select: { productId: true } } }, orderBy: { dealerId: "asc" } });
  const spec = specs(world), index = new Map(company.products.map((p, i) => [p.name, i]));
  const lines: unknown[] = [], idle: string[] = [];
  inPlan.forEach((row, i) => {
    if (options.partly && i >= Math.ceil(inPlan.length / 2)) return;
    if (options.noPlanFor && i >= inPlan.length - options.noPlanFor) { idle.push(row.dealerId); return; }
    const dealer = spec.get(row.dealerId)!;
    for (const name of dealer.products) {
      const p = index.get(name)!, product = company.products[p]!;
      if (!row.lines.some((l) => l.productId === productId(p))) continue;
      const total = Math.round(seasonTarget(company, dealer, product, from) * factor);
      lines.push({ dealerId: row.dealerId, productId: productId(p), packs: packSplit(total, product.unit, `${dealer.id}:${name}:${from}`).map((quantity, k) => ({ packSizeId: `tk-${k + 1}`, quantity })) });
    }
  });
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
  const holds = new Set((await prisma.dealerAssignment.findMany({ where: { officerId: owner, effectiveTo: null }, select: { dealerId: true } })).map((a) => a.dealerId));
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
  const open = new Set((await prisma.recoveryPlan.findMany({ where: { seasonMonthId: monthId, status: "APPROVED", weeklyEditEnabled: true }, select: { id: true } })).map((p) => p.id));
  for (const [w, from] of WEEK_START.entries()) {
    const start = day(from);
    if (start > t.today || !passed(start, "10:00")) break;
    const current = month === t.month && (w === 3 || day(WEEK_START[w + 1]!) > t.today);
    await automaticTasks(world, start);
    await time.at(at(start, "10:00"), () => each(plans.filter((p) => open.has(p.id)), async (plan) => {
      const ctx = world.ctx(plan.officerId), mine = amounts.get(plan.id)!, i = world.people.indexOf(plan.officerId);
      // In the running week some officers have sent their week, some have only begun it and some have not.
      if (current && i % 4 === 2) return;
      const entries = plan.dealers.map((d, k) => {
        const month = mine.get(d.dealerId)!, share = k % 3 === w % 3 || w === 3 ? 0.4 : 0.2, amount = Math.floor((month * share) / 100) * 100;
        return { dealerId: d.dealerId, weekRecoveryPlan: amount, noPlan: amount === 0 };
      });
      await saveRecoveryWeek(ctx, plan.id, { weekNo: w + 1, entries: current && i % 4 === 1 ? entries.slice(0, 3) : entries });
      if (!(current && i % 4 === 1)) await submitRecoveryWeek(ctx, plan.id, { weekNo: w + 1 });
    }));
    // The tasks for the plans just sent are done.
    if (passed(start, "10:40")) await time.at(at(start, "10:40"), () => reconcilePlanningTasks(prisma));
  }
}

/** The morning run that sends planning tasks, on the days it had something to send. */
export async function automaticTasks(world: World, day: string) {
  if (passed(day, "07:00")) await world.time.at(at(day, "07:00"), () => runAutomaticPlanningTasks());
}
