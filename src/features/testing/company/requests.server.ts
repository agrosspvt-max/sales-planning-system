import "server-only";
import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { acceptCnRequest, actOnCnRequest, createCnRequest, getCnPaymentDetail, scheduleCnTask, updateCnPayment, verifyCnPayment } from "@/features/cn-requests/service.server";
import { respondCnReview, sendCnReview } from "@/features/cn-requests/cn-review.server";
import { createBillingException } from "@/features/reports/billing-exception.server";
import { createCalendarEntry, createCalendarNote } from "@/features/calendar/calendar.server";
import { cancelOpenTask, createManualTask } from "@/features/planning-tasks/manual-tasks.server";
import { decideTagRequest, requestTag } from "@/features/dealer-tags/service.server";
import { createDealerStatusRequest, editDealerMarket, resolveDealerStatusRequest } from "@/features/party-planning/territory.server";
import { createRetailerRequest, decideRetailerRequest } from "@/features/party-planning/retailer.server";
import { createResource } from "@/features/resources/service.server";
import { createScheme } from "@/features/schemes/scheme-master.server";
import { actOnSchemePlan, adminActOnSchemePlan, createSchemePlan, saveConversion, submitSchemePlan, verifyScheme } from "@/features/schemes/scheme-planning.server";
import { addSchemePayment } from "@/features/schemes/scheme-payments.server";
import { addDays, at, isWorkingDay } from "./calendar";
import { random } from "./random";
import { groupId, passed, productId, type World } from "./world.server";

const workday = (day: string) => { let d = day; while (!isWorkingDay(d)) d = addDays(d, -1); return d; };
const later = (day: string) => { let d = day; while (!isWorkingDay(d)) d = addDays(d, 1); return d; };
/** Active dealers each person holds now. */
async function held(world: World) {
  const rows = await prisma.dealerAssignment.findMany({ where: { officerId: { in: world.people }, effectiveTo: null, dealer: { status: "ACTIVE", isActive: true } }, select: { officerId: true, dealerId: true }, orderBy: { dealerId: "asc" } });
  return (id: string) => rows.filter((r) => r.officerId === id).map((r) => r.dealerId);
}
const PAPER = { name: "cn-working.pdf", type: "application/pdf", buffer: Buffer.from("%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n") };

/** CN Requests in every stage. The ones waiting for a payment give the officers recovery tasks in Daily Work. */
export async function cnRequests(world: World) {
  const { time, admin, t, officers, company } = world, mine = await held(world), r = random(`cn:${company.seed}`);
  const types = ["CD", "Freight", "Scheme", "Demo", "Damage/Expiry", "Other"], why: Record<string, string> = { CD: "Rate billed above the agreed price", Freight: "Freight paid by the dealer", Scheme: "Benefit of the last scheme", Demo: "Demo plot material", "Damage/Expiry": "Two cartons damaged in transport", Other: "Cash discount for early payment" };
  const stages = ["NEW", "RM_REJECTED", "ADMIN_REJECTED", "POSTED", "WAITING", "WAITING_PAID", "OTHER_REASON", "REVIEW", "REVIEW_DONE", "WAITING", "NEW", "POSTED", "WAITING_PART", "WAITING_PAID", "NEW", "WAITING", "POSTED", "REVIEW"];
  for (const [i, stage] of stages.entries()) {
    const id = officers[i % officers.length]!, ctx = world.ctx(id), dealer = r.pick(mine(id)), cnType = types[i % types.length]!, rm = world.managerOf(id);
    const start = workday(addDays(t.today, stage === "NEW" ? -r.int(1, 4) : -r.int(12, 45))), next = workday(addDays(start, 2)) > start ? workday(addDays(start, 2)) : addDays(start, 2);
    const cn = await time.at(at(start, "12:00"), () => createCnRequest(ctx, { dealerId: dealer, cnType, details: why[cnType] }));
    if (stage === "NEW") continue;
    const step = <T,>(day: string, clock: string, work: () => Promise<T>) => time.at(at(day, clock), work);
    if (stage === "RM_REJECTED" || stage === "ADMIN_REJECTED") { await step(next, "11:00", () => actOnCnRequest(stage === "RM_REJECTED" && rm ? world.ctx(rm) : admin, cn.id, { action: "reject", reason: "OTHER", rejectionReasonDetails: "The bill number is missing" })); continue; }
    if (stage.startsWith("REVIEW")) {
      await step(next, "11:00", () => sendCnReview(admin, cn.id, { kind: "RATE_CONFIRMATION", assignedToId: "ca1", requestKey: randomUUID(), productIds: [productId(i), productId(i + 3)] }));
      if (stage === "REVIEW_DONE") {
        const asked = await prisma.cnReviewAttempt.findFirstOrThrow({ where: { cnRequestId: cn.id }, select: { id: true, products: true } });
        const accounts = await prisma.user.findUniqueOrThrow({ where: { id: "ca1" }, select: { id: true, username: true, role: true, adminPermissions: true } });
        await step(addDays(next, 1), "12:00", () => respondCnReview({ userId: accounts.id, username: accounts.username, role: accounts.role, groupId: null, permissions: accounts.adminPermissions as never }, asked.id, { action: "approve", prices: (asked.products as { id: string }[]).map((x) => ({ id: x.id, price: 400 })) }));
      }
      continue;
    }
    if (stage === "POSTED") { await step(next, "15:00", () => acceptCnRequest(admin, cn.id, { status: "POSTED_IN_LEDGER", postedAmount: r.int(4, 40) * 500 }, PAPER)); continue; }
    if (stage === "OTHER_REASON") { await step(next, "15:00", () => acceptCnRequest(admin, cn.id, { status: "ACCEPTED_NOT_POSTED", reason: "OTHER", acceptanceReasonDetails: "To be posted with the quarter's scheme" }, PAPER)); continue; }
    const amount = r.int(10, 60) * 500, expiry = later(addDays(t.today, r.int(8, 25)));
    await step(next, "15:00", () => acceptCnRequest(admin, cn.id, { status: "ACCEPTED_NOT_POSTED", reason: "PAYMENT_PENDING", cnExpiryDate: expiry, graceDays: 5, outstandingAmount: amount }, PAPER));
    if (stage === "WAITING") continue;
    const detail = await getCnPaymentDetail(ctx, cn.id), day = later(addDays(next, 3)), task = detail.activeTaskId ?? undefined;
    if (!passed(day, "17:00")) continue;
    if (detail.tasks.find((x) => x.id === task)?.status !== "SCHEDULED") await step(addDays(next, 1), "10:00", () => scheduleCnTask(ctx, cn.id, { taskId: task, taskDate: day }));
    const part = stage === "WAITING_PART", paid = { status: part ? "PARTIAL_PAID" : "PAID", amountPaid: part ? Math.round(amount / 2) : amount };
    await step(day, "17:00", () => updateCnPayment(ctx, cn.id, { ...paid, paymentDate: day, ...(part ? { followUpDate: later(addDays(t.today, 3)) } : {}), taskId: task, requestKey: randomUUID() }));
    if (!part && i % 2 && passed(addDays(day, 1), "12:00")) await step(addDays(day, 1), "12:00", () => verifyCnPayment(admin, cn.id, { ...paid, requestKey: randomUUID() }, PAPER));
  }
}

/** Schemes with dealers planned in them, up to converted ones with instalments paid. */
export async function schemes(world: World) {
  const { time, admin, t, company, officers } = world, r = random(`schemes:${company.seed}`), mine = await held(world), start = workday(addDays(t.today, -70));
  const wide = company.products.map((p, i) => ({ p, i })).filter(({ p }) => p.states.length === company.states.length), all = company.states.map((s) => groupId(s.key));
  const base = {
    isPerpetual: false, startDate: start, endDate: addDays(t.today, 60), bookingLastDate: addDays(t.today, 40), otherBenefitDetails: "As per the scheme circular", allowMultipleSchemes: false, numberOfBills: 1, maxExtensionDays: 15, maxExtensionAttempts: 2, prePlacementMaxDays: 30, structure: "FIXED",
    installments: [{ installmentNumber: 1, calculationType: "PERCENTAGE", value: 40, daysAfterBillingDate: 30 }, { installmentNumber: 2, calculationType: "PERCENTAGE", value: 60, daysAfterBillingDate: 75 }],
  };
  const rate = (i: number) => ({ productId: productId(i), rateWithoutGST: company.products[i]!.rate, rateWithGST: Math.round(company.products[i]!.rate * 118) / 100 });
  const [a, b, c] = wide;
  const ids = await time.at(at(start, "11:00"), async () => [
    await createScheme(admin, { ...base, schemeName: "Test Monsoon Tour", stateIds: all, schemeBenefit: "DOMESTIC_TOUR", benefitDetails: "Three nights, one person", bookingAmount: 11_000, requirementType: "PRODUCT_BASED", requirementProducts: [{ productId: productId(a!.i), requiredQty: 200 }, { productId: productId(b!.i), requiredQty: 100 }], productRates: [rate(a!.i), rate(b!.i)] }),
    await createScheme(admin, { ...base, schemeName: "Test Value Credit", stateIds: all.slice(0, 3), schemeBenefit: "CREDIT_NOTE", benefitDetails: "Five per cent credit note", bookingAmount: 5000, schemeValueWithoutGST: 100_000, schemeValueWithGST: 118_000, requirementType: "VALUE_BASED", valueMode: "COMBINED", combinedRequiredValue: 100_000, requirementProducts: [{ productId: productId(b!.i) }, { productId: productId(c!.i) }], productRates: [rate(b!.i), rate(c!.i)] }),
  ]);
  const stages = ["CONVERTED_PAID", "APPROVED", "PENDING_RM", "PENDING_ADMIN", "RETURNED", "DRAFT", "CONVERTED", "DRAFT", "REJECTED", "APPROVED", "APPROVED", "DECLINED"];
  for (const [i, stage] of stages.entries()) {
    const id = officers[i % officers.length]!, ctx = world.ctx(id), scheme = ids[i % 2]!, rm = world.managerOf(id);
    const dealer = r.shuffle(mine(id))[0]!, day = (n: number) => later(addDays(start, 6 + i + n));
    if ((i % 2 === 1 && ctx.groupId === groupId("UP")) || (await prisma.dealerSchemePlan.count({ where: { schemeId: scheme.id, dealerId: dealer } }))) continue;
    const plan = await time.at(at(day(0), "12:30"), () => createSchemePlan(ctx, { schemeId: scheme.id, dealerId: dealer }));
    if (stage === "DRAFT") continue;
    await time.at(at(day(1), "12:30"), () => submitSchemePlan(ctx, plan.id));
    if (stage === "PENDING_RM" && rm) continue;
    if (rm) await time.at(at(day(2), "11:30"), () => actOnSchemePlan(world.ctx(rm), plan.id, stage === "RETURNED" ? { action: "return", remarks: "Confirm the booking amount first" } : { action: "approve" }));
    if (stage === "RETURNED" || stage === "PENDING_ADMIN") continue;
    await time.at(at(day(3), "14:30"), () => adminActOnSchemePlan(admin, plan.id, stage === "REJECTED" ? { action: "reject", remarks: "The dealer has overdue bills" } : { action: "approve" }));
    if (stage === "DECLINED") await time.at(at(day(9), "14:30"), () => saveConversion(ctx, plan.id, { schemeStatus: "DECLINED" }));
    if (!stage.startsWith("CONVERTED")) continue;
    const billed = day(8);
    await time.at(at(billed, "16:30"), () => saveConversion(ctx, plan.id, { schemeStatus: "CONVERTED", conversionDate: billed, soBookingStatus: "RECEIVED", soDocumentStatus: "SIGNED_AND_SENT", billingSameForAll: true, billingDate: billed }));
    if (stage !== "CONVERTED_PAID") continue;
    await time.at(at(day(11), "16:30"), () => verifyScheme(admin, plan.id, { adminConversionDate: billed, adminBookingStatus: "RECEIVED", adminDocumentStatus: "RECEIVED_HARD", adminBillingSameForAll: true, adminBillingDate: billed }));
    await time.at(at(day(20), "13:00"), () => addSchemePayment(admin, plan.id, { amount: 30_000, receivedDate: day(20), note: "First instalment, part payment" }));
  }
}

/** Tasks given by the Admin, reminders and meetings: finished, overdue, cancelled and still to come. */
export async function calendarWork(world: World) {
  const { time, admin, t, officers, people, company } = world, mine = await held(world), r = random(`calendar:${company.seed}`);
  const dates = [-30, -21, -14, -8, -3, -1, 1, 2, 4, 7, 12].map((n) => later(addDays(t.today, n)));
  const made: { id: string; date: string }[] = [];
  const turn = new Map(people.map((id) => [id, r.shuffle(mine(id))])), next = (id: string) => { const list = turn.get(id)!; list.push(list.shift()!); return list.at(-1)!; };
  for (const [i, date] of dates.entries()) for (const id of [officers[(i * 2) % 9]!, officers[(i * 2 + 5) % 9]!, ...(i % 3 === 0 ? [company.managers[i % company.managers.length]!.id] : [])]) {
    const dealerId = next(id), created = workday(addDays(date < t.today ? date : t.today, -2));
    const task = [
      { section: "SALES", dealerId, amount: r.int(6, 50) * 1000, text: "Push the new pack sizes with this dealer" }, { section: "RECOVERY", dealerId, amount: r.int(4, 40) * 1000, paymentMode: "CHEQUE", text: "Collect the cheque promised last week" },
      { section: "VISITS", dealerVisits: 2, newPartyVisits: 1, text: "Cover the villages on the state highway" }, { section: "SALES", dealerId, amount: r.int(6, 50) * 1000, text: "Take the order for the coming spray" },
    ][(i + id.length + Number(id.slice(2))) % 4]!;
    made.push(await time.at(at(created, "10:45"), () => createManualTask(admin, { ownerId: id, date, ...task })) as never);
    made.at(-1)!.date = date;
  }
  for (const x of made.filter((m) => m.date > t.today).slice(0, 2)) await cancelOpenTask(admin, { kind: "MANUAL", id: x.id, reason: "The dealer has already placed this order" });
  for (const [i, id] of people.entries()) {
    const ctx = world.ctx(id);
    await time.at(at(workday(addDays(t.today, -4)), "09:30"), async () => {
      await createCalendarEntry(ctx, { kind: "REMINDER", date: later(addDays(t.today, 1 + (i % 6))), text: ["Call the transporter", "Review meeting with the team", "Send the weekly note", "Collect the new price list"][i % 4] });
      if (i % 2) await createCalendarNote(ctx, { date: addDays(t.today, -2 + (i % 5)), text: "Market day in the main town" });
    });
  }
  await createCalendarEntry(admin, { kind: "REMINDER", date: later(addDays(t.today, 3)), text: "Monthly review with all Regional Managers" });
}

/** Territory, status, tag and retailer requests, billing exceptions, announcements and past imports. */
export async function otherRequests(world: World) {
  const { time, admin, t, officers, company } = world, mine = await held(world), r = random(`requests:${company.seed}`);
  const on = <T,>(ago: number, clock: string, work: () => Promise<T>) => time.at(at(workday(addDays(t.today, -ago)), clock), work);
  const tags = new Map((await prisma.dealerTag.findMany({ select: { id: true, name: true } })).map((x) => [x.name, x.id]));
  for (const [i, id] of officers.entries()) {
    const ctx = world.ctx(id), own = r.shuffle(mine(id));
    const status = await on(9 - (i % 5), "11:20", () => createDealerStatusRequest(ctx, { dealerId: own[0], reason: ["INACTIVE", "LEGAL", "OTHER"][i % 3], ...(i % 3 === 2 ? { description: "The shop has changed hands and asks for a new account" } : {}) }));
    if (i % 3 === 0) await on(1, "15:00", () => resolveDealerStatusRequest(admin, status.id, { notes: "Checked with the officer, no change needed now" }));
    if (i < 6) {
      const row = await prisma.dealerMarketMapping.findFirst({ where: { dealerId: { in: own.slice(1) } }, select: { dealerId: true, marketText: true, market: { select: { name: true } } } });
      if (row) await on(12 - i, "13:10", () => editDealerMarket(ctx, row.dealerId, { market: `${row.marketText ?? row.market?.name} Bypass`, expectedMarket: row.marketText ?? row.market?.name }));
    }
    const wanted = tags.get(i % 2 ? "Key Account" : "New Dealer")!;
    if (i < 7 && own[2] && !(await prisma.dealerTagAssignment.count({ where: { dealerId: own[2], tagId: wanted } }))) {
      const request = await on(6, "12:40", () => requestTag(ctx, { dealerId: own[2], tagId: wanted, operation: "ADD" })) as { id: string }, rm = world.managerOf(id);
      if (i % 3 && rm) await on(5, "12:00", () => decideTagRequest(world.ctx(rm), request.id, { action: "approve" }));
      if (i % 3 === 2) await on(4, "12:00", () => decideTagRequest(admin, request.id, i === 5 ? { action: "reject", remarks: "Turnover is still too low" } : { action: "approve" }));
    }
    if (i < 8) {
      const retailer = await on(8, "16:00", () => createRetailerRequest(ctx, { retailerName: `Retailer ${["Balram", "Chetan", "Dinesh", "Eknath", "Farid", "Ganesh", "Hemant", "Irfan"][i]}`, firmName: `${["Balram", "Chetan", "Dinesh", "Eknath", "Farid", "Ganesh", "Hemant", "Irfan"][i]} Beej Kendra`, phone: `90002${String(10_000 + i)}`, dealerIds: own.slice(0, 1 + (i % 2)) }));
      if (i % 4 > 1) await on(6, "10:30", () => decideRetailerRequest(admin, retailer.id, i % 4 === 3 ? { action: "reject", reason: "Phone number could not be confirmed" } : { action: "approve" }));
    }
  }
  // Bills allowed to dealers who have not paid for long. The app itself decides who that applies to.
  let allowed = 0;
  for (const d of r.shuffle(company.dealers.filter((d) => d.owner && d.status === "ACTIVE"))) {
    if (allowed >= 8) break;
    const day = workday(addDays(t.today, -1 - allowed));
    const promise = allowed % 3 !== 2;
    const ok = await time.at(at(day, "12:20"), () => createBillingException(admin, { dealerId: d.id, billingDate: day, billNo: `EX-${100 + allowed}`, authPerson: allowed % 2 ? "Tej Sir" : "Varun sir", requestId: randomUUID(), billingAmount: r.int(10, 60) * 1000, paymentCondition: promise ? "YES" : "NO", ...(promise ? { paymentDate: later(addDays(t.today, 1 + allowed)), paymentAmount: r.int(5, 30) * 1000 } : {}) })).then(() => true, (e: { status?: number }) => { if (e?.status === 409 || e?.status === 422) return false; throw e; });
    if (ok) allowed++;
  }
  const notes: [string, string, string | null, number, number | null][] = [["New price list from this week", "The new prices are in the state catalogue. Please use them for all new plans.", null, 6, null], ["Recovery drive", "All overdue bills above 60 days must be visited before the month ends.", "SALES_OFFICER", 3, 12], ["Regional review", "Keep the seasonal plan and party plan ready for the review.", "REGIONAL_MANAGER", 2, 9], ["Season opening meeting", "This notice has expired and stays for reference.", null, 50, -20]];
  for (const [title, body, audienceRole, ago, until] of notes) await on(ago, "09:45", () => createResource("announcements", { title, body, audienceRole, activeFrom: addDays(t.today, -ago), activeTo: until === null ? null : addDays(t.today, until), isActive: true }));
  // Earlier uploads, for the history pages. Their files never existed; the figures come from the simulated Tally.
  const seasonId = world.seasons.get(t.previous.from)!, past = (n: number) => at(workday(addDays(t.today, -n)), "14:00");
  await prisma.seasonPlanImportRecord.createMany({ data: [{ importedById: admin.userId, seasonId, officerId: "so2", workbookName: "Dummy seasonal plan.xlsx", dealerCount: 6, productRows: 41, createdAt: past(150) }, { importedById: admin.userId, seasonId, officerId: "so5", workbookName: "Dummy seasonal plan with errors.xlsx", status: "FAILED", summary: "Two dealer names were not found", createdAt: past(151) }] });
  await prisma.onboardingRecord.createMany({ data: [{ runById: admin.userId, sourceName: "Dummy company setup.xlsx", seasonId, officerId: "so1", createdAt: past(200) }] });
  await prisma.salesUploadRun.createMany({ data: [{ uploadedById: admin.userId, workbookName: "Dummy sales register.xlsx", targetMonthName: "Before Tally was connected", dealersUpdated: 34, productsUpdated: 21, rowsImported: 212, unknownDealers: 2, createdAt: past(160) }] });
  await prisma.dealerImportRecord.createMany({ data: [{ importedById: admin.userId, workbookName: "Dummy dealer list.xlsx", dealerCount: company.dealers.length, createdDealers: company.dealers.length, status: "COMPLETED", createdAt: past(210) }] });
  // Older news has been read.
  await prisma.notification.updateMany({ where: { createdAt: { lt: at(addDays(t.today, -7), "00:00") } }, data: { isRead: true } });
}
