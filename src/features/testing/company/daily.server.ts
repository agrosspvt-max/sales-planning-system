import "server-only";
import { prisma } from "@/lib/prisma";
import {
  createDailyWorkReview, decideLateReport, enterAppointmentStatus, enterConversionAchievability, enterTaskOutcomes, enterVisitsActual, getDailyAppointment, getDailyConversion,
  getDailySummary, getDailyWork, recordAppointedResult, requestLateReport, saveDailyAppointment, saveDailyConversion, saveDailySummary, saveDailyWork, saveRelationshipVisits,
  setDailyNoPlan, submitDailyReport, submitDailyWorkDay,
} from "@/features/daily-work/service.server";
import { confirmMaterializedAutoTask } from "@/features/cn-requests/service.server";
import { abandonMyPlanningTask, listMyPlanningTasks, rescheduleMyPlanningTask } from "@/features/planning-tasks/service.server";
import { TESTING_KEY } from "../access.server";
import { netOf, type Book, type Voucher } from "./book";
import { addDays, at, isWorkingDay } from "./calendar";
import { random, type Random } from "./random";
import { each, refused, type World } from "./world.server";

/** Which dummy officers left a report open on purpose, so the next simulated day settles it. */
const OPEN_KEY = `${TESTING_KEY}daily.open`;
type State = "FULL" | "PLAN_ONLY" | "DRAFT" | "NONE";
export interface DayResult { day: string; full: number; other: number; skipped: string[] }

/** Four officers one working day and the other five the next, in a changing order: half of all officer days. */
export function dayStates(seed: string, officers: string[], day: string): Map<string, State> {
  // Working days since a Monday long ago; Sunday is never asked for.
  const since = Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse("2024-01-01T00:00:00Z")) / 86_400_000), n = Math.floor(since / 7) * 6 + (since % 7);
  const order = random(`pair:${seed}:${Math.floor(n / 2)}`).shuffle(officers), first = Math.floor(officers.length / 2);
  const full = new Set(n % 2 ? order.slice(first) : order.slice(0, first)), r = random(`rest:${seed}:${day}`);
  return new Map(officers.map((id) => [id, full.has(id) ? "FULL" : r.chance(0.13) ? "PLAN_ONLY" : r.chance(0.4) ? "DRAFT" : "NONE"]));
}

const REASONS = ["Dealer closed the shop for the season and asked to drop this visit", "Dealer will order directly through the regional office this month", "Payment is being settled against a pending credit note"];
const FOCUS = ["Display boards checked at two counters", "Farmer meeting held near the market", "Stock of old packs counted with the dealer", "Discussed the new season price list"];
const nextWorkingDay = (day: string, ahead: number) => { let d = addDays(day, ahead); while (!isWorkingDay(d)) d = addDays(d, 1); return d; };

/** Vouchers of a day by dealer: what the officer really sold and collected. */
function facts(book: Book) {
  const out = new Map<string, { sale: number; receipt: number; mode: Voucher["mode"] }>();
  for (const v of book.vouchers) {
    const dealer = book.ledgers[v.ledger]?.dealer;
    if (!dealer || v.cancelled || v.optional || (v.kind !== "SALE" && v.kind !== "RECEIPT")) continue;
    const key = `${v.day}|${dealer}`, x = out.get(key) ?? { sale: 0, receipt: 0, mode: undefined };
    if (v.kind === "SALE") x.sale += netOf(v.items ?? []) / 100; else { x.receipt += v.total / 100; x.mode = v.mode; }
    out.set(key, x);
  }
  return out;
}
type Facts = ReturnType<typeof facts>;
const MODE = { Cash: "CASH", Cheque: "CHEQUE", UPI: "UPI", NEFT: "NEFT_RTGS" } as const;

async function plan(world: World, id: string, day: string, happened: Facts, r: Random, submit: boolean) {
  const ctx = world.ctx(id), spec = new Map(world.company.dealers.map((d) => [d.id, d]));
  const settings = { workDate: day };
  const round = (n: number, step = 500) => Math.max(step, Math.round(n / step) * step);
  const visits = new Set<string>();
  for (const section of ["SALES", "RECOVERY"] as const) {
    const now = await getDailyWork(ctx, section, day, undefined, "PLAN");
    if (section === "RECOVERY") for (const task of now.materializedCnTasks.filter((c) => !c.confirmed)) await confirmMaterializedAutoTask(ctx, task.cnRequestId, { taskId: task.taskId ?? undefined });
    const free = now.availableDealers.filter((d) => !["DEFAULTER", "INACTIVE"].includes(spec.get(d.id)?.status ?? "ACTIVE"));
    const amount = (d: string) => happened.get(`${day}|${d}`)?.[section === "SALES" ? "sale" : "receipt"] ?? 0;
    const sure = free.filter((d) => amount(d.id) > 0).slice(0, 4), none = r.shuffle(free.filter((d) => amount(d.id) === 0));
    // The other tasks are mostly dealers who will order or pay within a week.
    const soon = (d: string) => Array.from({ length: 7 }, (_, k) => happened.get(`${addDays(day, k + 1)}|${d}`)).some((f) => (section === "SALES" ? f?.sale : f?.receipt));
    const hopeful = [...none.filter((d) => soon(d.id)), ...none.filter((d) => !soon(d.id)).slice(0, 2)].slice(0, r.int(sure.length || now.dealers.length ? 0 : 1, 1 + (r.chance(0.3) ? 1 : 0)));
    const picked = [...sure, ...hopeful];
    const taken = now.dealers.length;
    if (!picked.length && !taken) { await setDailyNoPlan(ctx, { ...settings, section, noPlan: true }); continue; }
    if (picked.length) await saveDailyWork(ctx, { section, ...settings, rows: picked.map((d) => {
      const got = amount(d.id), followUpType = r.chance(0.6) ? "VISIT" : "TELEPHONIC";
      if (followUpType === "VISIT") visits.add(d.id);
      return { dealerId: d.id, entryType: "REGULAR", followUpType, todaysPlan: got ? round(got * (0.7 + r() * 0.7)) : round(section === "SALES" ? 8000 + r() * 40_000 : 5000 + r() * 30_000) };
    }) });
  }
  if (r.chance(0.35)) {
    const now = await getDailySummary(ctx, day, undefined, "PLAN"), seen = new Set([...visits, ...now.visitRows.map((v) => v.dealerId)]);
    const others = (await prisma.dealerAssignment.findMany({ where: { officerId: id, effectiveTo: null, dealer: { isActive: true } }, select: { dealerId: true } })).filter((d) => !seen.has(d.dealerId));
    if (others.length) await saveRelationshipVisits(ctx, { ...settings, rows: [{ dealerId: r.pick(others).dealerId, purpose: r.pick(["Season greeting and stock check", "Discuss the scheme for the next month", "Collect confirmation of balance"]) }] });
  }
  await saveDailySummary(ctx, { ...settings, focus: "BOTH", newPartyVisits: r.int(0, 2), others: r.pick(FOCUS) });
  const appointment = await getDailyAppointment(ctx, day, undefined, "PLAN");
  const open = appointment.eligibleMarkets.filter((m) => m.monthlyStatus === "NONE" || m.monthlyStatus === "DOC_NOT_SENT");
  if (appointment.rows.length === 0) {
    if (open.length && r.chance(0.5)) { const m = r.pick(open); await saveDailyAppointment(ctx, { ...settings, rows: [{ rowId: m.monthlyPlanId, monthlyPlanId: m.monthlyPlanId, dealerName: "", marketName: "" }] }); }
    else await setDailyNoPlan(ctx, { ...settings, section: "APPOINTMENT", noPlan: true });
  }
  const conversion = await getDailyConversion(ctx, day, undefined, "PLAN"), offer = conversion.availableDealers.flatMap((d) => d.schemes.filter((s) => s.pending > 0).map((s) => ({ dealerId: d.dealerId, schemeId: s.schemeId })));
  if (offer.length && r.chance(0.3)) await saveDailyConversion(ctx, { ...settings, rows: [{ ...r.pick(offer), todaysPlan: 1 }] });
  else if (!conversion.rows.length) await setDailyNoPlan(ctx, { ...settings, section: "SCHEME_CONVERSION", noPlan: true });
  if (submit) await submitDailyWorkDay(ctx, settings);
}

async function report(world: World, id: string, day: string, happened: Facts, r: Random) {
  const ctx = world.ctx(id), settings = { workDate: day }, now = Date.now();
  // A new date is always after the day of reporting, which for a late report is not the work date.
  const reportedOn = new Date(now + 5.5 * 3_600_000).toISOString().slice(0, 10);
  for (const section of ["SALES", "RECOVERY"] as const) {
    const { dealers } = await getDailyWork(ctx, section, day, undefined, "REPORT");
    const entries = dealers.filter((d) => d.tasks?.length && !d.legacyOutcome).map((d) => {
      const fact = happened.get(`${day}|${d.dealerId}`);
      let left = fact ? (section === "SALES" ? fact.sale : fact.receipt) : 0;
      const got = left > 0;
      const units = d.tasks!.filter((u) => !u.committedAt).map((u) => {
        const unit = { unitType: u.unitType, unitId: u.unitId };
        if (left > 0) { const actualAmount = left; left = 0; return { ...unit, outcome: "COMPLETED", actualAmount }; }
        const tired = u.rescheduleCount >= 2 + r.int(0, 2);
        if (tired || r.chance(0.2)) return { ...unit, outcome: "ABANDONED", reasonCode: "OTHER", reason: r.pick(REASONS) };
        // The task moves to the day the dealer really ordered or paid, when that is near.
        let nextDate = nextWorkingDay(reportedOn, r.int(1, 5));
        for (let k = 1; k <= 7; k++) { const d2 = addDays(reportedOn, k), f = happened.get(`${d2}|${d.dealerId}`); if (f && (section === "SALES" ? f.sale : f.receipt) && isWorkingDay(d2)) { nextDate = d2; break; } }
        const latest = [u.dateRule?.maxDate, u.dateRule?.limitMaxDate].filter(Boolean).sort()[0];
        if (latest && nextDate > latest) nextDate = isWorkingDay(latest) ? latest : addDays(latest, -1);
        return nextDate > reportedOn && !u.dateRule?.blocked ? { ...unit, outcome: "RESCHEDULED", nextDate } : { ...unit, outcome: "ABANDONED", reasonCode: "OTHER", reason: r.pick(REASONS) };
      });
      return { entryId: d.entryId, units, ...(section === "RECOVERY" && got ? { paymentMode: MODE[fact?.mode ?? "NEFT"] } : {}) };
    });
    if (entries.length) await enterTaskOutcomes(ctx, { section, ...settings, entries });
  }
  const summary = await getDailySummary(ctx, day, undefined, "REPORT");
  if (summary.batches.length) await enterVisitsActual(ctx, { ...settings, entries: summary.batches.map((b) => {
    const dealers = summary.reportVisitRows.filter((v) => v.entryId === b.entryId);
    return {
      entryId: b.entryId, actualNewPartyVisits: Math.max(0, b.newPartyVisits - (r.chance(0.3) ? 1 : 0)),
      ...(dealers.length ? { additionalDealerVisits: 0, dealerVisitResults: dealers.map((v) => ({ dealerId: v.dealerId, result: r.chance(0.85) ? "VISITED" : "NOT_VISITED" })) } : { actualDealerVisits: 0 }),
    };
  }) });
  const appointment = await getDailyAppointment(ctx, day, undefined, "REPORT");
  for (const row of appointment.rows.filter((x) => !x.status)) {
    if (row.monthlyPlanId && row.monthlyStatus !== "REJECTED" && r.chance(0.4)) {
      const party = await prisma.partyMonthlyOption.findFirst({ where: { monthlyPlanId: row.monthlyPlanId }, orderBy: { optionNo: "asc" }, select: { partyName: true } });
      await recordAppointedResult(ctx, { ...settings, entryId: row.entryId, dealerName: party?.partyName ?? "New party", sent: { documentStatus: "COMPLETE", chequeStatus: r.chance(0.7) ? "COMPLETE" : "INCOMPLETE", documentNotSent: false, other: null } });
    } else await enterAppointmentStatus(ctx, { ...settings, entries: [{ entryId: row.entryId, status: "NOT_APPOINTED" }] });
  }
  const conversion = await getDailyConversion(ctx, day, undefined, "REPORT"), waiting = conversion.rows.filter((x) => !x.achievability);
  if (waiting.length) await enterConversionAchievability(ctx, { ...settings, entries: waiting.map((x) => ({ entryId: x.entryId, achievability: r.chance(0.5) ? "YES" : "NO" })) });
  for (const task of (await listMyPlanningTasks(ctx, day)).due.filter((t) => !t.needsUnlock)) {
    const next = nextWorkingDay(reportedOn, 5);
    if (task.reschedulesLeft > 0 && next <= task.rescheduleMaxDate) await rescheduleMyPlanningTask(ctx, task.id, { date: next, reason: "Waiting for the dealers to confirm" });
    else await abandonMyPlanningTask(ctx, task.id, { reason: "Will be planned with the next week" });
  }
  await submitDailyReport(ctx, { ...settings, selfRating: r.int(5, 10) });
}

const readOpen = async (): Promise<Record<string, string>> => JSON.parse((await prisma.systemSetting.findUnique({ where: { key: OPEN_KEY }, select: { value: true } }))?.value ?? "{}") as Record<string, string>;

/**
 * One working day of the whole field team. Past days happen at their own times; `live` acts at this very moment.
 * Officers who already have their own entries that day are left exactly as they are.
 */
export async function simulateDay(world: World, book: Book, day: string, options: { live?: boolean; only?: string[]; force?: Record<string, State> } = {}): Promise<DayResult> {
  const { time, company } = world, happened = facts(book), result: DayResult = { day, full: 0, other: 0, skipped: [] };
  if (!isWorkingDay(day) && !options.only) return result;
  const states = dayStates(company.seed, world.officers, day), r = random(`day:${company.seed}:${day}`);
  // Regional Managers do their own Daily Work about three days a week.
  for (const m of company.managers) states.set(m.id, r.chance(0.5) ? "FULL" : r.chance(0.3) ? "DRAFT" : "NONE");
  if (options.only) for (const id of [...states.keys()]) states.set(id, options.only.includes(id) ? "FULL" : "NONE");
  for (const [id, state] of Object.entries(options.force ?? {})) states.set(id, state);
  const busy = new Set((await prisma.dailyWorkEntry.findMany({ where: { workDate: new Date(`${day}T00:00:00Z`), OR: [{ todaysPlan: { gt: 0 } }, { planSubmittedAt: { not: null } }, { section: "SUMMARY" }] }, select: { officerId: true }, distinct: ["officerId"] })).map((e) => e.officerId));
  const nameOf = (id: string) => company.officers.concat(company.managers).find((u) => u.id === id)?.name ?? id;
  for (const id of options.only ?? []) if (busy.has(id)) result.skipped.push(`${nameOf(id)}: already has entries for this day, left as they are`);
  const dice = new Map([...states.keys()].map((id) => [id, random(`work:${company.seed}:${day}:${id}`)]));
  const doing = (wanted: State[]) => [...states].filter(([id, s]) => wanted.includes(s) && !busy.has(id)).map(([id]) => id);
  const when = <T,>(clock: string, work: () => Promise<T>) => (options.live ? work() : time.at(at(day, clock), work));
  const attempt = async (id: string, work: () => Promise<unknown>) => {
    try { await work(); return true; } catch (error) {
      if (!refused(error)) throw error;
      states.set(id, "NONE");
      result.skipped.push(`${nameOf(id)}: ${error.message.split("\n").at(-1)}`);
      return false;
    }
  };

  // Reports left open earlier: asked for, allowed and submitted late before the officer plans again.
  const open = await readOpen();
  for (const [id, d] of Object.entries(open)) if (await prisma.dailyWorkDay.count({ where: { officerId: id, workDate: new Date(`${d}T00:00:00Z`), status: "FINALIZED" } })) delete open[id]; // already settled by hand
  const late = Object.entries(open).filter(([id, d]) => d < day && states.get(id) !== "NONE" && !busy.has(id));
  if (late.length) {
    const asked = new Map<string, string>();
    await when("09:05", () => each(late, async ([id, d]) => { await attempt(id, async () => {
      const [waiting] = await prisma.$queryRaw<{ id: string }[]>`SELECT "id" FROM "LateReportRequest" WHERE "officerId" = ${id} AND "workDate" = ${d}::date AND "status" = 'PENDING'`;
      asked.set(id, waiting?.id ?? (await requestLateReport(world.ctx(id), { workDate: d, reason: "Network was not available in the field area until late at night" })).id);
    }); }));
    await when("09:40", () => each([...asked], ([id, request]) => decideLateReport(world.managerOf(id) ? world.ctx(world.managerOf(id)!) : world.admin, request, { action: "approve" })));
    await when("10:05", () => each([...asked.keys()], (id) => attempt(id, () => report(world, id, open[id]!, happened, dice.get(id)!))));
    for (const id of asked.keys()) delete open[id];
  }
  await when("10:20", () => each(doing(["FULL", "PLAN_ONLY"]), (id) => attempt(id, () => plan(world, id, day, happened, dice.get(id)!, true))));
  await when("11:10", () => each(doing(["DRAFT"]), (id) => attempt(id, () => plan(world, id, day, happened, dice.get(id)!, false))));
  // Managers read yesterday's reports in the morning and rate about two out of three.
  if (!options.only) {
    const yesterday = (() => { let d = addDays(day, -1); while (!isWorkingDay(d)) d = addDays(d, -1); return d; })();
    const waiting = await prisma.$queryRaw<{ officerId: string }[]>`SELECT d."officerId" FROM "DailyWorkDay" d WHERE d."workDate" = ${yesterday}::date AND d."status" = 'FINALIZED' AND NOT EXISTS (SELECT 1 FROM "DailyWorkReview" w WHERE w."officerId" = d."officerId" AND w."workDate" = d."workDate")`;
    const rated = waiting.map((w) => w.officerId).filter((id) => world.managerOf(id) && r.chance(0.68));
    if (rated.length) await when("12:15", () => each(rated, (id) => createDailyWorkReview(world.ctx(world.managerOf(id)!), { officerId: id, workDate: yesterday, rating: r.int(4, 10) })));
  }
  const done = doing(["FULL"]);
  await when("19:30", () => each(done, async (id) => { if (await attempt(id, () => report(world, id, day, happened, dice.get(id)!)) && id.startsWith("so")) result.full++; }));
  for (const id of doing(["PLAN_ONLY"])) { open[id] = day; result.other++; }
  result.other += doing(["DRAFT"]).length;
  const value = JSON.stringify(open);
  await prisma.systemSetting.upsert({ where: { key: OPEN_KEY }, update: { value }, create: { key: OPEN_KEY, value } });
  return result;
}

const lastWorkingDay = (day: string) => { let d = addDays(day, -1); while (!isWorkingDay(d)) d = addDays(d, -1); return d; };
/** Three officers whose last report is still open: they did not finish the day before and have not started today. */
export function openCases(world: World): { day: string; ids: string[] } {
  const day = lastWorkingDay(world.t.today), states = dayStates(world.company.seed, world.officers, day);
  return { day, ids: world.officers.filter((id) => states.get(id) !== "FULL").slice(0, 3) };
}
/** One of them has asked to report late, one was refused, one has done nothing yet. */
export async function openLateRequests(world: World) {
  const { day, ids } = openCases(world), reason = "The phone battery was dead and the charger was at home";
  const waiting = async (id: string) => (await prisma.dailyWorkDay.count({ where: { officerId: id, workDate: new Date(`${day}T00:00:00Z`), status: "OPEN" } })) > 0;
  if (ids[0] && (await waiting(ids[0]))) await requestLateReport(world.ctx(ids[0]), { workDate: day, reason });
  if (ids[1] && (await waiting(ids[1]))) {
    const request = await requestLateReport(world.ctx(ids[1]), { workDate: day, reason }), rm = world.managerOf(ids[1]);
    await decideLateReport(rm ? world.ctx(rm) : world.admin, request.id, { action: "reject", reason: "Please call me first" });
  }
}
