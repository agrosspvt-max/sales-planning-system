import "server-only";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { ApiError, type AuthContext } from "@/lib/http";
import { getCurrentOwnerByDealer, getOfficerScope } from "@/lib/scope";
import { loadDealerAliasNameMap } from "@/lib/dealer-display-name.server";
import { currentBusinessDate } from "@/lib/daily-work";
import { loadPublishedDaybookCaptures, loadPublishedReceiptMonths, loadPublishedRecoverySales, publishedDaybookEnabled } from "./quality-sources.server";
import { savedPaymentDealer, savedPaymentVoucher, savedBillAllocations, savedSaleBills, savedSaleBill, uniqueBillPartyIds } from "./quality-tally-evidence";
import { recordedLedgerAmounts } from "@/lib/tally-ledger-amounts";
import {
  calculateBillClearing, calculatePaymentIntervals, openingOutstanding, recoveryDealerSelection,
  parseDealerTagFilter, recoveryDealerTags, type MonthlyRecoverySource, type RecoveryQualityReport, type RecoveryReceipt,
} from "./quality";
import { loadRecoveryReceiptDays } from "./receipt-days.server";

const monthKey = z.string().regex(/^20\d\d-(0[1-9]|1[0-2])$/);
const filters = z.object({
  mode: z.enum(["year", "season", "month", "range"]).default("year"),
  year: z.coerce.number().int().min(2000).max(2098).optional(),
  season: z.string().min(1).optional(),
  from: monthKey.optional(),
  to: monthKey.optional(),
  // Dealer Tag filter (multi-select): "LEGAL,DEFAULTER" → a dealer with ANY of the tags.
  tag: z.string().max(100).optional().transform((v, c) => {
    const tags = parseDealerTagFilter(v);
    if (v?.trim() && tags.length !== v.split(",").filter((x) => x.trim()).length) { c.addIssue({ code: "custom", message: "Unknown dealer tag" }); return z.NEVER; }
    return tags;
  }),
  state: z.string().min(1).max(128).optional(),
  officer: z.string().min(1).max(128).optional(),
  detailDealer: z.string().min(1).max(128).optional(),
  page: z.coerce.number().int().min(1).default(1),
});
const dateKey = (value: Date) => value.toISOString().slice(0, 10);
const endOfMonth = (key: string) => dateKey(new Date(Date.UTC(Number(key.slice(0, 4)), Number(key.slice(5, 7)), 0)));
const fmtMonth = (year: number, month: number) => `${year}-${String(month).padStart(2, "0")}`;
const average = (values: number[]) => values.length ? values.reduce((sum, n) => sum + n, 0) / values.length : null;
const money = (value: unknown) => Number(value ?? 0);
const calendarMonths = (months: string[]) => months.map((month) => ({
  calendarYear: Number(month.slice(0, 4)), calendarMonth: Number(month.slice(5, 7)),
}));
const dealerMonthKey = (dealer: string, month: string) => `${dealer}:${month}`;
const sum = (values: number[]) => values.reduce((total, n) => total + n, 0);

async function paymentMetrics(ids: string[], months: string[], through: string) {
  const daybook = publishedDaybookEnabled();
  const [legacy, tallyCoverage, names, aliases] = await Promise.all([
    prisma.dealerPaymentReceipt.findMany({
      where: { dealerId: { in: ids }, receiptDate: { lte: new Date(through) }, sourceKind: { in: ["REGULAR", "HISTORICAL"] }, amount: { gt: 0 } },
      select: { dealerId: true, receiptDate: true, amount: true, voucherNumber: true },
      orderBy: [{ receiptDate: "desc" }, { sourceOrder: "desc" }, { id: "desc" }],
    }),
    loadPublishedReceiptMonths(ids, through),
    // Every dealer name and alias is still needed: a Tally party name that matches two dealers is never used.
    daybook ? prisma.dealer.findMany({ where: { deletedAt: null }, select: { id: true, name: true } }) : [],
    daybook ? prisma.dealerAlias.findMany({ select: { tallyName: true, systemDealerId: true } }) : [],
  ]);
  const partyIds = uniqueBillPartyIds(names, aliases);
  const pageIds = new Set(ids);
  // Only this page's dealer rows and sales bills leave the database, not every month's full capture.
  const captures = daybook ? await loadPublishedDaybookCaptures(through, ids,
    [...partyIds].flatMap(([name, id]) => pageIds.has(id) ? [name] : [])) : [];
  const coverage = new Map(tallyCoverage.map((row) => [`${row.dealerId}:${row.monthKey}`, row.throughDate]));
  const receipts = new Map(ids.map((id) => [id, [] as RecoveryReceipt[]]));
  const bills = new Map(ids.map((id) => [id, [] as Parameters<typeof calculateBillClearing>[0]]));
  const allocations = new Map(ids.map((id) => [id, [] as Parameters<typeof calculateBillClearing>[1]]));
  const seenVouchers = new Set<string>();
  const seenBills = new Set<string>();
  for (const receipt of legacy) {
    const date = dateKey(receipt.receiptDate);
    if (date <= (coverage.get(`${receipt.dealerId}:${date.slice(0, 7)}`) ?? "")) continue;
    receipts.get(receipt.dealerId)?.push({ date, amount: money(receipt.amount), reference: receipt.voucherNumber });
  }
  for (const capture of captures) {
    if (!capture.summary || typeof capture.summary !== "object" || Array.isArray(capture.summary)) continue;
    const rows = Array.isArray(capture.summary.dealerRows) ? capture.summary.dealerRows : [];
    for (const rawRow of rows) {
      const parsedRow = savedPaymentDealer.safeParse(rawRow);
      if (!parsedRow.success) continue;
      const row = parsedRow.data;
      const points = receipts.get(row.key);
      const throughDate = coverage.get(`${row.key}:${capture.monthKey}`);
      if (!points || !throughDate || row.status !== "Matched") continue;
      for (const rawReceipt of row.creditVouchers) {
        const parsedReceipt = savedPaymentVoucher.safeParse(rawReceipt);
        if (!parsedReceipt.success) continue;
        const receipt = parsedReceipt.data;
        const guid = receipt.guid?.toLowerCase();
        if (!guid || seenVouchers.has(guid) || receipt.category !== "receipt" || receipt.date > through || receipt.date > throughDate || money(receipt.creditAmount) <= 0) continue;
        seenVouchers.add(guid);
        points.push({ date: receipt.date, amount: money(receipt.creditAmount), reference: receipt.voucherNumber });
        const parsedAllocations = savedBillAllocations.safeParse(receipt.billAllocations);
        if (!parsedAllocations.success) continue;
        const evidence = parsedAllocations.data;
        if (evidence.entryCount !== evidence.entries.length) continue;
        const linked = evidence.entries.filter((entry) =>
          entry.referenceType?.trim().toLowerCase() === "agst ref" &&
          entry.billReference?.trim() &&
          (entry.ledgerName ? partyIds.get(entry.ledgerName.trim()) === row.key || row.ledgers?.includes(entry.ledgerName.trim()) : evidence.scope === "selected_credit") &&
          money(entry.amount) > 0);
        if (Math.round(sum(linked.map((entry) => money(entry.amount))) * 100) > Math.round(money(receipt.creditAmount) * 100)) continue;
        for (const entry of linked) allocations.get(row.key)?.push({
          receiptId: guid, reference: entry.billReference!.trim(), date: receipt.date, amount: money(entry.amount),
        });
      }
    }
    const saved = savedSaleBills.safeParse(capture.summary._daybookProducts);
    if (!saved.success) continue;
    for (const voucher of saved.data.capture.vouchers) {
      const parsedBill = savedSaleBill.safeParse(voucher);
      if (!parsedBill.success) continue;
      const bill = parsedBill.data;
      const billId = bill.guid.toLowerCase();
      if (seenBills.has(billId)) continue;
      seenBills.add(billId);
      if (bill.family !== "Sales" || bill.cancelled || bill.optional || bill.billDate > through) continue;
      const id = partyIds.get(bill.partyName);
      if (!id || !bills.has(id)) continue;
      const amount = money(recordedLedgerAmounts(bill.partyName, bill.ledgerEntries).total);
      if (amount <= 0) continue;
      const cashPayment = sum(bill.ledgerEntries.filter((entry) => /^cash$/i.test(entry.name.trim()) && entry.name.trim() !== bill.partyName).map((entry) => Math.max(0, -money(entry.amount))));
      bills.get(id)?.push({
        id: billId, number: bill.billNumber || bill.references[0] || "—", date: bill.billDate,
        references: [bill.billNumber, ...bill.references].map((ref) => ref.trim()).filter(Boolean),
        amount, cash: Math.round(cashPayment * 100) >= Math.round(amount * 100),
      });
    }
  }
  return new Map(ids.map((id) => {
    const points = receipts.get(id) ?? [];
    const periodPayments = points.filter((point) => months.includes(point.date.slice(0, 7)))
      .sort((a, b) => a.date.localeCompare(b.date));
    return [id, {
      paymentIntervals: calculatePaymentIntervals(points),
      periodPayments,
      paymentAmount: average(periodPayments.map((point) => point.amount)),
      billClearing: calculateBillClearing(bills.get(id) ?? [], allocations.get(id) ?? []),
    }];
  }));
}

export async function getRecoveryQuality(ctx: AuthContext, params: Record<string, string>): Promise<RecoveryQualityReport> {
  const input = filters.parse(params);
  const today = currentBusinessDate();
  const year = input.year ?? (Number(today.slice(0, 4)) - (Number(today.slice(5, 7)) < 4 ? 1 : 0));
  const scope = await getOfficerScope(ctx);
  const officerWhere = scope.all ? {} : { officerId: { in: scope.ids } };
  const seasons = await prisma.season.findMany({
    where: { recoveryPlans: { some: officerWhere } },
    orderBy: [{ year: "desc" }, { name: "asc" }],
    select: { id: true, name: true, year: true, months: { select: { calendarMonth: true, calendarYear: true } } },
  });
  let start = `${year}-04`, end = `${year + 1}-03`;
  let selectedMonths: string[] | undefined;
  let seasonId: string | undefined;
  if (input.mode === "season") {
    const season = seasons.find((s) => s.id === input.season);
    if (!season) throw new ApiError(422, "Select a season.");
    seasonId = season.id;
    selectedMonths = [...new Set(season.months.flatMap((m) =>
      m.calendarYear && m.calendarMonth ? [fmtMonth(m.calendarYear, m.calendarMonth)] : []))].sort();
    if (!selectedMonths.length) throw new ApiError(422, "This season has no calendar months.");
    start = selectedMonths[0];
    end = selectedMonths[selectedMonths.length - 1];
  }
  if (input.mode === "month" || input.mode === "range") {
    if (!input.from || (input.mode === "range" && !input.to)) throw new ApiError(422, "Select the report months.");
    start = input.from;
    end = input.mode === "month" ? start : input.to!;
  }
  const offset = (month: string) => Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1;
  const count = offset(end) - offset(start) + 1;
  if (count < 1) throw new ApiError(422, "The To month must be the same as or after the From month.");
  if (count > 24) throw new ApiError(422, "Select a month range of up to 24 months.");
  const months = selectedMonths ?? Array.from({ length: count }, (_, i) => {
    const index = offset(start) + i;
    return fmtMonth(Math.floor(index / 12), index % 12 + 1);
  });
  const through = [today, endOfMonth(end)].sort()[0];
  const candidates = await prisma.dealer.findMany({
    where: { deletedAt: null, id: input.detailDealer, ...(scope.all ? {} : { assignments: { some: { ...officerWhere, effectiveTo: null } } }) },
    orderBy: [{ name: "asc" }, { id: "asc" }],
    select: { id: true, ...recoveryDealerSelection },
  });
  const owners = await getCurrentOwnerByDealer(candidates.map((d) => d.id));
  let dealers = candidates.filter((d) => scope.all || scope.ids.includes(owners.get(d.id) ?? ""));
  const currentOfficerIds = [...new Set(dealers.flatMap((dealer) => {
    const id = owners.get(dealer.id);
    return id ? [id] : [];
  }))];
  const currentOfficers = currentOfficerIds.length ? await prisma.user.findMany({
    where: { id: { in: currentOfficerIds } },
    select: { id: true, name: true, group: { select: { id: true, name: true } } },
    orderBy: [{ name: "asc" }, { id: "asc" }],
  }) : [];
  const officers = currentOfficers.map((officer) => ({ id: officer.id, name: officer.name, stateId: officer.group?.id ?? null }));
  const states = [...new Map(currentOfficers.flatMap(({ group }) => group ? [[group.id, group] as const] : [])).values()]
    .sort((a, b) => a.name.localeCompare(b.name));
  const officerStates = new Map(officers.map((officer) => [officer.id, officer.stateId]));
  if (input.state || input.officer) dealers = dealers.filter((dealer) => {
    const owner = owners.get(dealer.id);
    return !!owner && (!input.officer || owner === input.officer) && (!input.state || officerStates.get(owner) === input.state);
  });
  const tagFilter = input.tag ?? [];
  if (tagFilter.length > 0) {
    const legalIds = new Set<string>();
    if (tagFilter.includes("LEGAL")) {
      const legal = await prisma.recoveryPlanDealer.findMany({
        where: {
          dealerId: { in: dealers.map((d) => d.id) }, noPlan: true, noPlanReason: { equals: "Legal", mode: "insensitive" },
          recoveryPlan: { ...officerWhere, ...(seasonId ? { seasonId } : {}), seasonMonth: { OR: calendarMonths(months) } },
        },
        distinct: ["dealerId"],
        select: { dealerId: true },
      });
      for (const row of legal) legalIds.add(row.dealerId);
    }
    dealers = dealers.filter((d) => {
      const own = recoveryDealerTags(d);
      return tagFilter.some((tag) => own.includes(tag) || (tag === "LEGAL" && legalIds.has(d.id)));
    });
  }
  if (input.detailDealer && !dealers.length) throw new ApiError(404, "This dealer is unavailable for the selected report filters.");
  const pageSize = 50;
  const pages = Math.max(1, Math.ceil(dealers.length / pageSize));
  const page = Math.min(input.page, pages);
  dealers = dealers.slice((page - 1) * pageSize, page * pageSize);
  const ids = dealers.map((d) => d.id);
  const report = { start, end, through, months, page, pages, states, officers, seasons: seasons.map((s) => ({ id: s.id, name: `${s.name} ${s.year}` })) };
  if (!ids.length) return { ...report, rows: [] };

  const [plans, { uploads, tallySales }, legacySales, receiptDays, metrics, displayNames] = await Promise.all([
    prisma.recoveryPlanDealer.findMany({
      where: { dealerId: { in: ids }, recoveryPlan: {
        ...officerWhere, ...(seasonId ? { seasonId } : {}), lifecycleState: { not: "DEACTIVATED" },
        seasonMonth: { OR: calendarMonths(months) },
      } },
      orderBy: [{ recoveryPlan: { updatedAt: "desc" } }, { id: "desc" }],
      select: { dealerId: true, outstandingTillDate: true, outstanding: true, liveRecovery: true,
        recoveryPlan: { select: { seasonMonth: { select: { calendarYear: true, calendarMonth: true } } } } },
    }),
    loadPublishedRecoverySales(ids, months),
    prisma.monthlyEntry.findMany({
      where: {
        saleValue: { not: null },
        seasonMonth: { OR: calendarMonths(months), ...(seasonId ? { seasonId } : {}) },
        planLine: { planDealer: { dealerId: { in: ids }, seasonPlan: { ...officerWhere, lifecycleState: { not: "DEACTIVATED" } } } },
      },
      orderBy: [{ planLine: { planDealer: { seasonPlan: { updatedAt: "desc" } } } }, { updatedAt: "desc" }],
      select: {
        saleValue: true,
        seasonMonth: { select: { calendarYear: true, calendarMonth: true } },
        planLine: { select: { planDealer: { select: { dealerId: true, seasonPlanId: true } } } },
      },
    }),
    loadRecoveryReceiptDays(ids, start + "-01", through),
    paymentMetrics(ids, months, through),
    loadDealerAliasNameMap(ids),
  ]);
  const uploaded = new Map(uploads.map((row) => [row.monthKey, row]));
  const verified = new Map(tallySales.map((row) => [row.monthKey, row]));
  const legacyByMonth = new Map<string, { planId: string; amount: number }>();
  for (const row of legacySales) {
    const dealer = row.planLine.planDealer;
    const key = dealerMonthKey(dealer.dealerId, fmtMonth(row.seasonMonth.calendarYear!, row.seasonMonth.calendarMonth!));
    const previous = legacyByMonth.get(key);
    if (!previous) legacyByMonth.set(key, { planId: dealer.seasonPlanId, amount: money(row.saleValue) });
    else if (previous.planId === dealer.seasonPlanId) previous.amount += money(row.saleValue);
  }
  const planByMonth = new Map<string, typeof plans[number]>();
  for (const plan of plans) {
    const month = plan.recoveryPlan.seasonMonth;
    const key = `${plan.dealerId}:${fmtMonth(month.calendarYear!, month.calendarMonth!)}`;
    if (!planByMonth.has(key)) planByMonth.set(key, plan);
  }
  return {
    ...report,
    rows: dealers.map((dealer) => {
      const getPlan = (month: string) => planByMonth.get(`${dealer.id}:${month}`);
      const opening = openingOutstanding(getPlan(start));
      const sales = months.filter((month) => month <= through.slice(0, 7)).map((month) => {
        const tallyMonth = verified.get(month), excelMonth = uploaded.get(month);
        const tallyCovers = tallyMonth?.actualDealerIds.includes(dealer.id);
        const records = tallyCovers ? tallyMonth?.actuals : excelMonth?.actuals;
        const dealerSales = records?.filter((row) => row.dealerId === dealer.id) ?? [];
        if (tallyCovers) return { month, amount: sum(dealerSales.map((row) => money(row.amount))), source: "Tally sales" };
        if (excelMonth?.complete || excelMonth?.coveredDealerIds.includes(dealer.id) || dealerSales.length) {
          return { month, amount: sum(dealerSales.map((row) => money(row.amount))), source: "Sales Upload" };
        }
        const saved = legacyByMonth.get(dealerMonthKey(dealer.id, month));
        return { month, amount: saved?.amount ?? null, source: saved ? "Saved sales plan actuals" : null };
      });
      const points = receiptDays.byDealer.get(dealer.id) ?? [];
      const recovery = months.map((month) => {
        const plan = getPlan(month);
        const actual = points.filter((row) => row.date.startsWith(month));
        const dated = sum(actual.map((row) => row.amount));
        const saved = plan ? money(plan.liveRecovery) : null;
        const verifiedMonth = receiptDays.verifiedMonths.has(dealerMonthKey(dealer.id, month));
        const source: MonthlyRecoverySource = month > through.slice(0, 7) ? "future"
          : verifiedMonth ? "verified" : !actual.length && !plan ? "missing"
          : saved !== null && (!actual.length || saved > dated) ? "saved" : "receipts";
        const recovery = source === "future" || source === "missing" ? null
          : verifiedMonth ? dated : Math.max(dated, saved ?? 0);
        const outstanding = openingOutstanding(plan);
        return { month, opening: outstanding, datedTotal: dated, saved, source,
          receipts: actual.sort((a, b) => a.date.localeCompare(b.date)), recovery,
          percent: recovery !== null && outstanding !== null && outstanding > 0 ? recovery / outstanding : null };
      });
      const monthly = recovery.map(({ recovery, percent }) => ({ recovery, percent }));
      const recovered = monthly.flatMap((m) => m.recovery === null ? [] : [m.recovery]);
      const salesAmounts = sales.flatMap(({ amount }) => amount === null ? [] : [amount]);
      const payment = metrics.get(dealer.id)!;
      return {
        dealerId: dealer.id, name: displayNames.get(dealer.id) ?? dealer.name,
        totalDue: opening !== null && sales.length > 0 && salesAmounts.length === sales.length
          ? opening + sum(salesAmounts) : null,
        totalRecovery: recovered.length ? sum(recovered) : null,
        monthly,
        paymentDays: payment.paymentIntervals.average,
        paymentAmount: payment.paymentAmount,
        billClearingDays: payment.billClearing.average,
        ...(input.detailDealer ? { breakdown: {
          through, opening, sales, recovery,
          paymentIntervals: payment.paymentIntervals, periodPayments: payment.periodPayments, billClearing: payment.billClearing,
        } } : {}),
      };
    }),
  };
}
