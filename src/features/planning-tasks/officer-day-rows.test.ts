import assert from "node:assert/strict";
import { planRows, type OfficerDay } from "./officer-day-rows";
import type { OfficerOpenTask } from "./manual-tasks.server";

const L = { billing: "billing", auto: "auto", calendar: "calendar", manual: "manual", kind: { MANUAL: "Manual Task", PLANNING: "Planning Task", BILLING: "Billing" } };
const task = (p: Partial<OfficerOpenTask>): OfficerOpenTask => ({
  kind: "MANUAL", id: "t", date: "2026-12-20", section: "SALES", title: "", dealerName: "D1", marketName: null, amount: 100, details: null, createdBy: "Admin",
  overdue: false, cancellable: true, paymentMode: null, dealerVisits: null, newPartyVisits: null, entryId: null, dealerId: "d1", ...p,
});
const day: OfficerDay = {
  officerId: "so", workDate: "2026-12-20", reportSubmitted: true,
  sales: { dealers: [{ entryId: "e1", dealerId: "d1", dealerName: "D1", todaysPlan: 5000, todaysActual: 4000 }], autoTaskEntryIds: [], calendarEntryIds: ["e1"] },
  recovery: { dealers: [{ entryId: "e2", dealerId: "d2", dealerName: "D2", todaysPlan: 2000, todaysActual: null, recoverySource: "BILLING_EXCEPTION" }] },
  appointment: { rows: [{ rowId: "a1", entryId: "e3", dealerName: "Shree", marketName: "Ujjain", status: null }] },
  conversion: { rows: [] },
  summary: { batches: [], dealerVisits: 3, newPartyVisits: 1, others: "Meet the RM", visitsEntered: true },
};

// No submitted plan: the date's open tasks only, each in its section.
let r = planRows([task({ id: "s" }), task({ id: "v", section: "VISITS", dealerVisits: 2, newPartyVisits: 0 }), task({ id: "p", kind: "PLANNING", section: "PLANNING", title: "Monthly Sales Plan" })], null, L);
assert.deepEqual([r.SALES.length, r.VISITS.length, r.PLANNING.length, r.RECOVERY.length], [1, 1, 1, 0]);
assert.ok(r.SALES[0].task, "an open task keeps its task (Cancel action)");

// Submitted plan: plan rows first; a task already placed in the plan is not listed twice; an unplaced one is added.
r = planRows([
  task({ id: "in-plan", entryId: "e1" }),
  task({ id: "new", dealerName: "D9", dealerId: "d9" }),
  task({ id: "bill", kind: "BILLING", section: "RECOVERY", dealerId: "d2", cancellable: false }),
  task({ id: "visit-placed", section: "VISITS", entryId: "summary-row" }),
], day, L);
assert.deepEqual(r.SALES.map((x) => x.task?.id ?? "plan"), ["plan", "new"], "plan row + only the task not yet in the plan");
assert.equal(r.SALES[0].amount, 5000);
assert.equal(r.SALES[0].taskType, "calendar");
assert.deepEqual(r.RECOVERY.map((x) => x.task?.id ?? "plan"), ["plan"], "a billing task already in the plan is not repeated");
assert.equal(r.RECOVERY[0].taskType, "billing");
assert.deepEqual(r.APPOINTMENT.map((x) => x.market), ["Ujjain"]);
assert.deepEqual(r.VISITS.map((x) => [x.dealerVisits, x.newPartyVisits, x.task]), [[3, 1, null]], "placed visit tasks are inside the plan's counts");
assert.deepEqual(r.OTHERS.map((x) => x.text), ["Meet the RM"]);
console.log("officer-day-rows ok");
