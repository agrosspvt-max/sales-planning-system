import "server-only";
import { prisma } from "@/lib/prisma";
import { saveRecoveryConfig } from "@/lib/recovery-config";
import { savePlanningSchedule, savePlanningTaskSettings } from "@/features/planning-tasks/service.server";
import { applyDealerAssignment } from "@/features/assignments/service.server";
import { TESTING_KEY } from "../access.server";
import { addDays, addMonths, timeline } from "./calendar";
import { buildBook } from "./book";
import { loadBook, saveBook, syncTally } from "./connector.server";
import { assign, closeOldMonths, dealers, moveDay, people, products, seasons, statuses, wipe } from "./foundation.server";
import { automaticTasks, monthlyPlan, recovery, seasonPlan, type Outcome } from "./plans.server";
import { additionalPlans, partyMonth, partyResults, partySeason } from "./party.server";
import { calendarWork, cnRequests, otherRequests, schemes } from "./requests.server";
import { openCases, openLateRequests, simulateDay } from "./daily.server";
import { each, type World } from "./world.server";

export interface Step { name: string; run: (world: World) => Promise<unknown> }

/** Everything needed to build the company, in order. Each step is short enough for one request. */
export function buildSteps(today: string): Step[] {
  const t = timeline(today), people12 = ["so1", "so2", "so3", "so4", "so5", "so6", "so7", "so8", "so9", "rm1", "rm2", "rm3"];
  const past = t.active.some((m) => t.previous.months.includes(m));
  const steps: Step[] = [
    { name: "Clearing the testing database", run: () => wipe() },
    { name: "Creating states, managers, officers and territories", run: people },
    { name: "Creating products, prices and state catalogues", run: products },
    { name: "Creating dealers, ledgers and market mapping", run: dealers },
    { name: "Creating seasons and settings", run: async (w) => {
      await seasons(w);
      await saveRecoveryConfig({ dueValidation: true, calendarEnabled: true, autoTasksEnabled: true, appointmentPartyPlanningEnabled: true });
      await savePlanningTaskSettings(w.admin, { maxRescheduleDays: 7, maxReschedules: 5 });
      // The testing site's own schedule for planning tasks.
      await savePlanningSchedule(w.admin, Object.fromEntries(Object.entries({ monthlySales: 1, monthlyRecovery: 2, monthlyParty: 1, week1: 4, week2: 8, week3: 15, week4: 22 }).map(([key, day]) => [key, { enabled: true, day }])));
    } },
    { name: "Assigning dealers", run: (w) => assign(w, (d) => d.coverage === "PLANNED" || d.coverage === "NO_MONTHLY") },
    { name: "Writing the simulated Tally company", run: (w) => saveBook(buildBook(w.company, w.t)) },
  ];
  for (let i = 0; i < 12; i += 2) {
    const pair = people12.slice(i, i + 2);
    if (past) steps.push({ name: `${t.previous.name} seasonal plans (${i + 2} of 12)`, run: async (w) => { for (const p of pair) await seasonPlan(w, p, t.previous.from, "APPROVED", { start: addDays(`${t.previous.from}-01`, -9) }); } });
  }
  for (let i = 0; i < 12; i += 2) {
    const pair = people12.slice(i, i + 2);
    steps.push({ name: `${t.current.name} seasonal plans (${i + 2} of 12)`, run: async (w) => { for (const p of pair) await seasonPlan(w, p, t.current.from, "APPROVED", { start: addDays(`${t.current.from}-01`, -9) }); } });
  }
  const NEXT: [string, Outcome, { partly?: boolean; noPlanFor?: number }][] = [["so1", "DRAFT", { partly: true }], ["so2", "PENDING_RM", { noPlanFor: 1 }], ["so3", "PENDING_ADMIN", {}], ["so4", "APPROVED", { noPlanFor: 2 }], ["so5", "RETURNED", {}], ["so6", "REJECTED", {}], ["so8", "PENDING_ADMIN", {}]];
  for (let i = 0; i < NEXT.length; i += 2) steps.push({ name: `${t.next.name} seasonal plans in every approval stage (${Math.min(i + 2, NEXT.length)} of ${NEXT.length})`, run: async (w) => { for (const [p, outcome, o] of NEXT.slice(i, i + 2)) await seasonPlan(w, p, t.next.from, outcome, { start: addDays(today, -9), ...o }); } });
  // Approved last, because the app opens on the season of the latest approval: this one, not the next.
  steps.push({ name: "Yearly plans", run: async (w) => { for (const [p, outcome] of [["so4", "APPROVED"], ["so7", "PENDING_RM"], ["so9", "DRAFT"]] as const) await seasonPlan(w, p, t.current.from, outcome, { type: "YEARLY", start: addDays(today, -7) }); } });
  steps.push({ name: "Assigning the dealers without a sales plan", run: (w) => assign(w, (d) => d.coverage === "RECOVERY_ONLY") });
  for (const month of [...t.active, ...t.current.months.filter((m) => m > t.month).slice(0, 1)]) {
    steps.push({ name: `Monthly sales plans ${month}`, run: async (w) => { if (month <= t.month) await automaticTasks(w, `${month}-01`); await each(people12, (p) => monthlyPlan(w, p, month), 1); } });
    if (month <= t.month) steps.push({ name: `Recovery plans ${month}`, run: async (w) => recovery(w, await loadBook(), month) });
    if (month === t.current.from) steps.push({ name: "New markets and Seasonal Party Planning", run: partySeason });
    if (t.current.months.includes(month)) steps.push({ name: `Party appointments ${month}`, run: (w) => partyMonth(w, month) });
    if (month === moveDay(t).slice(0, 7)) steps.push({ name: "Moving dealers between officers", run: async (w) => {
      const day = moveDay(t);
      for (const d of w.company.dealers.filter((d) => d.movedFrom)) await w.time.at(new Date(`${day}T11:00:00+05:30`), () => prisma.$transaction((tx) => applyDealerAssignment(tx, d.id, d.owner!, new Date())));
    } });
  }
  steps.push({ name: "Assigning the dealers without any plan", run: async (w) => { await assign(w, (d) => d.coverage === "UNPLANNED"); await statuses(w); } });
  // From April, so every ledger balance can be followed back to its opening one.
  const yearMonths: string[] = [];
  for (let m = t.yearStart.slice(0, 7); m <= t.month; m = addMonths(m, 1)) yearMonths.push(m);
  for (const [i, month] of yearMonths.entries()) steps.push({ name: `Reading simulated Tally ${month}`, run: async (w) => {
    const last = month === t.month;
    const result = await syncTally(await loadBook(), { admin: w.admin, yearStart: t.yearStart, months: [month], balances: last, failFirst: i === 0 ? [month] : [] });
    if (result.problems.length) throw new Error(`Simulated Tally was not accepted: ${result.problems.join("; ")}`);
  } });
  steps.push({ name: "CN Requests", run: cnRequests }, { name: "Schemes and enrolled dealers", run: schemes }, { name: "Manual tasks and calendar", run: calendarWork });
  for (let from = t.dailyFrom; from <= today; from = addDays(from, 7)) {
    const days = Array.from({ length: 7 }, (_, i) => addDays(from, i)).filter((d) => d <= today);
    steps.push({ name: `Daily plans, tasks and reports from ${from}`, run: async (w) => {
      const book = await loadBook(), problems: string[] = [];
      const left = openCases(w), hold = (state: "PLAN_ONLY" | "NONE") => Object.fromEntries(left.ids.map((id) => [id, state]));
      for (const day of days) problems.push(...(await simulateDay(w, book, day, { live: day === today, force: day === left.day ? hold("PLAN_ONLY") : day === today ? hold("NONE") : {} })).skipped.map((x) => `${day} ${x}`));
      if (problems.length) console.warn(`Daily activity left out: ${problems.join(" | ")}`);
    } });
  }
  steps.push({ name: "Late report requests", run: openLateRequests }, { name: "Dealer appointments and their results", run: partyResults }, { name: "Additional plans", run: additionalPlans }, { name: "Territory, dealer, tag and retailer requests", run: otherRequests });
  steps.push({ name: "Closing finished months", run: closeOldMonths });
  return steps;
}
export const GENERATION_KEY = `${TESTING_KEY}generation`;
