import "server-only";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { ApiError, type AuthContext } from "@/lib/http";
import { isAdministrativeRole } from "@/features/accounts/permissions";
import { getCurrentManagerId, getCurrentOwnerByDealer } from "@/lib/scope";
import { indiaDay, tight } from "@/features/tally/billwise";
import { salesPeriod } from "@/features/tally/sales";
import { daybookSyncEnabled, DAYBOOK_DISABLED_MESSAGE } from "@/features/tally/rollout";
import { assertTallyPermission } from "@/features/tally/service.server";
import { assertDealerAccess, ledgerDealerWhere } from "./access.server";
import { resolveAccounts } from "./accounts";
import { ALL_BALANCES, dealerBalances } from "./agent.server";
import { DAYBOOK_SOURCE } from "./daybook.server";
import { booksYear, monthText } from "@/features/tally/company-year";
import { failedReadNote, savedWhole, WIDESPREAD } from "./schedule";
import {
  buildStatement,
  financialYear,
  monthEnd,
  monthsBetween,
  rowKey,
  yearStart,
  type LedgerLine,
  type Statement,
} from "./statement";
import { ledgerKey, paise, toStored } from "./capture";
import type { LedgerDealer, LedgerDealerOption, VoucherDetail } from "./types";

export const OTHER_PARTY = "Another party account";

/** Address parts in order, without repeating a town that is also its district. */
const place = (...parts: (string | null)[]) => [...new Set(parts.map((p) => p?.trim()).filter(Boolean))].join(", ");

/** Every dealer the caller may see, with the current owner and state the screen filters by. */
export async function listLedgerDealers(ctx: AuthContext): Promise<{ dealers: LedgerDealerOption[] }> {
  const dealers = await prisma.dealer.findMany({
    where: await ledgerDealerWhere(ctx),
    orderBy: [{ name: "asc" }, { id: "asc" }],
    select: {
      id: true, name: true, town: true, village: true, district: true, mobile: true, status: true,
      aliases: { select: { tallyName: true } },
    },
  });
  const owners = await getCurrentOwnerByDealer(dealers.map((d) => d.id));
  const officers = await prisma.user.findMany({
    where: { id: { in: [...new Set(owners.values())] } },
    select: { id: true, name: true, group: { select: { id: true, name: true } } },
  });
  const officerById = new Map(officers.map((o) => [o.id, o]));
  return {
    dealers: dealers.map((d) => {
      const officer = officerById.get(owners.get(d.id) ?? "");
      return {
        id: d.id,
        name: d.name,
        place: place(d.village, d.town, d.district),
        mobile: d.mobile ?? "",
        officerId: officer?.id ?? "",
        officer: officer?.name ?? "Unassigned",
        stateId: officer?.group?.id ?? "",
        state: officer?.group?.name ?? "",
        tallyNames: d.aliases.map((a) => a.tallyName).filter((name) => name !== d.name),
        inactive: d.status === "INACTIVE",
      };
    }),
  };
}

type Db = Prisma.TransactionClient;
const TIGHT = (column: Prisma.Sql) => Prisma.sql`regexp_replace(lower(${column}), '[^a-z0-9]+', '', 'g')`;

/** The dealer's Tally ledgers, found from its links and every name each ledger has been captured under. */
async function dealerAccounts(db: Db, dealer: { id: string; name: string }, connectionId: string | null) {
  const aliases = (
    await db.dealerAlias.findMany({
      where: { systemDealerId: dealer.id },
      select: { tallyName: true },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    })
  ).map((a) => a.tallyName);
  // Before the first capture nothing can be matched, and "not synced" already says so.
  if (!connectionId || !(await db.tallyLedgerName.findFirst({ where: { connectionId }, select: { guid: true } })))
    return { aliases, accounts: [], problems: [] };
  const own = tight(dealer.name);
  const keys = [...new Set([...aliases.map(tight), own].filter(Boolean))];
  const [byKey, bound] = await Promise.all([
    db.tallyLedgerName.findMany({ where: { connectionId, nameKey: { in: keys } }, select: { guid: true } }),
    db.tallyLedgerBinding.findMany({ where: { connectionId, aliasKey: { in: keys } }, select: { guid: true } }),
  ]);
  const guids = [...new Set([...byKey, ...bound].map((r) => r.guid.toLowerCase()))];
  const [names, bindings] = await Promise.all([
    db.tallyLedgerName.findMany({ where: { connectionId, guid: { in: guids } }, select: { guid: true, name: true } }),
    db.tallyLedgerBinding.findMany({
      where: { connectionId, guid: { in: guids, mode: "insensitive" } },
      select: { aliasKey: true, guid: true },
    }),
  ]);
  const related = [...new Set([...keys, ...names.map((n) => tight(n.name)), ...bindings.map((b) => b.aliasKey)].filter(Boolean))];
  const [taken, sameName] = await Promise.all([
    related.length
      ? db.$queryRaw<{ key: string }[]>`
          SELECT DISTINCT ${TIGHT(Prisma.sql`"tallyName"`)} AS key FROM "DealerAlias"
          WHERE "systemDealerId" <> ${dealer.id} AND ${TIGHT(Prisma.sql`"tallyName"`)} IN (${Prisma.join(related)})`
      : [],
    own
      ? db.$queryRaw<{ id: string }[]>`
          SELECT "id" FROM "Dealer"
          WHERE "id" <> ${dealer.id} AND "deletedAt" IS NULL AND ${TIGHT(Prisma.sql`"name"`)} = ${own} LIMIT 1`
      : [],
  ]);
  return {
    aliases,
    ...resolveAccounts({
      dealerName: dealer.name,
      aliases,
      names,
      bindings: bindings.map((b) => ({ ...b, guid: b.guid.toLowerCase() })),
      taken: new Set(taken.map((t) => t.key)),
      sharesName: sameName.length > 0,
    }),
  };
}

export function checkedRange(from: string | null, to: string | null, today = indiaDay()) {
  const end = to || today;
  const start = from || yearStart(financialYear(end));
  const valid = (d: string) =>
    /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d)) && new Date(d).toISOString().startsWith(d);
  if (!valid(start) || !valid(end)) throw new ApiError(422, "Choose valid From and To dates.");
  if (start > end) throw new ApiError(422, "From Date must be on or before To Date.");
  if (financialYear(start) !== financialYear(end))
    throw new ApiError(422, "A statement covers one financial year (1 April to 31 March). Choose dates within one year.");
  if (start > today) throw new ApiError(422, "From Date cannot be in the future.");
  return { from: start, to: end, today };
}

export interface LedgerData {
  dealer: LedgerDealer;
  from: string;
  to: string;
  statement: Statement;
  company: { name: string; address: string[]; phone: string; email: string } | null;
  syncedAt: string | null;
  syncPending: boolean;
  /** Which months could not be read, in words. */
  syncError: string | null;
  /** The breakdown of the rows the caller asked for, by row key. */
  details: Map<string, VoucherDetail>;
}

/** Everything about one dealer's statement, with the breakdown of any `expanded` rows. */
export async function loadLedger(
  ctx: AuthContext,
  dealerId: string,
  range: { from: string | null; to: string | null },
  expanded: readonly string[] = [],
): Promise<LedgerData> {
  const dealer = await assertDealerAccess(ctx, dealerId);
  const { from, to, today } = checkedRange(range.from, range.to);
  const [owners, books] = await Promise.all([
    getCurrentOwnerByDealer([dealerId]),
    // One snapshot: a month replaced while this runs cannot mix its old balances with its new transactions.
    prisma.$transaction((db) => readBooks(db, ctx, dealer, { from, to, today }, expanded), {
      isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
      timeout: 20_000,
      maxWait: 10_000,
    }),
  ]);
  const { statement, details, accounts, aliases, company, syncedAt, jobs, whole, asking } = books;

  const ownerId = owners.get(dealerId) ?? null;
  const managerId = ownerId ? await getCurrentManagerId(ownerId) : null;
  const people = await prisma.user.findMany({
    where: { id: { in: [ownerId, managerId].filter((x): x is string => !!x) } },
    select: { id: true, name: true, group: { select: { name: true } } },
  });
  const officer = people.find((p) => p.id === ownerId);
  const address = place(dealer.address, dealer.village, dealer.tehsil, dealer.town, dealer.district);
  const newest = new Map<string, (typeof jobs)[number]>();
  for (const job of jobs) if (!newest.has(job.monthKey)) newest.set(job.monthKey, job);

  return {
    dealer: {
      id: dealer.id,
      name: dealer.name,
      address,
      mobile: dealer.mobile ?? "",
      status: dealer.status,
      officer: officer?.name ?? "Unassigned",
      manager: people.find((p) => p.id === managerId)?.name ?? "",
      team: officer?.group?.name ?? "",
      ledgerNames: accounts.length ? accounts.map((a) => a.name) : aliases,
      combined: accounts.length > 1,
    },
    from,
    to,
    statement,
    company,
    syncedAt,
    syncPending: asking || [...newest.values()].some((j) => j.status === "QUEUED" || j.status === "RUNNING"),
    // A closed month saved whole loses nothing by a failed re-read, unless the balance disagrees with Tally.
    syncError: failedReadNote([...newest.values()].filter((j) => j.status === "FAILED" && !(statement.reconciled && whole.has(j.monthKey)))),
    details,
  };
}

/** The part of a statement that must come from one moment in time. */
async function readBooks(
  db: Db,
  ctx: AuthContext,
  dealer: { id: string; name: string },
  { from, to, today }: { from: string; to: string; today: string },
  expanded: readonly string[],
) {
  // One company per statement: never add up two companies' books.
  const connection =
    (await db.tallyConnection.findFirst({
      orderBy: [{ enabled: "desc" }, { createdAt: "desc" }],
      select: { id: true, companyName: true, ledgerGate: { select: { company: true } } },
    })) ?? null;
  const connectionId = connection?.id ?? null;
  const found = await dealerAccounts(db, dealer, connectionId);
  const guids = found.accounts.map((a) => a.guid);
  // Tally's balances belong to the one financial year the connected books cover.
  const thisYear = financialYear(from) === financialYear(booksYear(today).from);
  const read = connectionId && guids.length ? await db.tallyLedgerAccount.findMany({ where: { connectionId, guid: { in: guids } } }) : [];
  const current = new Map(read.map((a) => [a.guid, a]));

  // The balance check reaches to the day Tally's closing was read, which can be after the period shown.
  const reach = [to < today ? to : today, ...(thisYear ? read.map((a) => a.asOf) : [])].sort().at(-1)!;
  const needed = monthsBetween(yearStart(financialYear(from)), reach);
  const shown = monthsBetween(from, to < today ? to : today);
  const [months, jobs, waiting, keys] = await Promise.all([
    connectionId
      ? db.tallyLedgerMonth.findMany({
          where: { connectionId, source: DAYBOOK_SOURCE, monthKey: { in: needed } },
          select: { id: true, monthKey: true, throughDate: true, observedAt: true },
        })
      : [],
    connectionId
      ? db.tallyDaybookJob.findMany({
          where: { connectionId, monthKey: { in: needed }, OR: [{ status: { in: ["QUEUED", "RUNNING"] } }, { completedAt: { gt: new Date(Date.now() - 24 * 60 * 60_000) } }] },
          orderBy: { createdAt: "desc" },
          select: { monthKey: true, status: true, error: true },
        })
      : [],
    connectionId
      ? db.tallyLedgerJob.findFirst({
          where: { connectionId, status: { in: ["QUEUED", "RUNNING"] }, monthKey: { in: [dealerBalances(dealer.id), ...(read.length < guids.length || !guids.length ? [ALL_BALANCES] : [])] } },
          select: { id: true },
        })
      : null,
    entryKeys(db, connectionId, guids, current),
  ]);
  const monthIds = months.map((m) => m.id);
  const lines =
    keys.size && monthIds.length
      ? await db.tallyLedgerEntry.findMany({
          where: { ledgerKey: { in: [...keys.keys()] }, monthId: { in: monthIds } },
          include: { voucher: { select: { guid: true, masterId: true, typeName: true, number: true } } },
        })
      : [];
  const ledgerLines: LedgerLine[] = lines.map((l) => ({
    voucherGuid: l.voucher.guid,
    guid: keys.get(l.ledgerKey)!,
    date: l.date,
    masterId: l.voucher.masterId,
    amount: money(l.amount),
    particulars: l.particulars,
    voucherType: l.voucher.typeName,
    voucherNumber: l.voucher.number,
  }));
  // A ledger's current Tally name where it has been read, otherwise the name it is linked by.
  const accounts = found.accounts.map((a) => ({ guid: a.guid, name: current.get(a.guid)?.name ?? a.name }));
  const statement = buildStatement({
    from,
    to,
    today,
    accounts,
    problems: found.problems,
    balances: new Map(
      thisYear ? read.map((a) => [a.guid, { opening: money(a.opening), closing: a.closing && money(a.closing), asOf: a.asOf }]) : [],
    ),
    months,
    lines: ledgerLines,
  });
  if (!isAdministrativeRole(ctx.role) && connectionId) await hideOtherParties(db, statement, connectionId, new Set(guids));
  const details = await voucherDetails(db, ctx, statement, connectionId, new Map(months.map((m) => [m.monthKey, m.id])), new Set(guids), expanded);

  const observed = months.filter((m) => shown.includes(m.monthKey)).map((m) => +m.observedAt);
  return {
    statement,
    details,
    accounts,
    aliases: found.aliases,
    company: connection
      ? ((connection.ledgerGate?.company as LedgerData["company"]) ?? { name: connection.companyName, address: [], phone: "", email: "" })
      : null,
    syncedAt: observed.length ? new Date(Math.max(...observed)).toISOString() : null,
    jobs: jobs.filter((j) => shown.includes(j.monthKey)),
    whole: new Set(months.filter(savedWhole).map((m) => m.monthKey)),
    asking: !!waiting,
  };
}

/**
 * Vouchers name a ledger, balances identify it by GUID. This leads from every name the dealer's ledgers
 * have had to their GUID, leaving out a former name that another ledger carries now.
 */
async function entryKeys(db: Db, connectionId: string | null, guids: string[], current: ReadonlyMap<string, { name: string }>) {
  const keys = new Map<string, string>();
  if (!connectionId || !guids.length) return keys;
  const names = await db.tallyLedgerName.findMany({ where: { connectionId, guid: { in: guids } }, select: { guid: true, name: true, nameKey: true } });
  const holders = await db.tallyLedgerAccount.findMany({
    where: { connectionId, guid: { notIn: guids }, nameKey: { in: names.map((n) => n.nameKey) } },
    select: { name: true },
  });
  const taken = new Set(holders.map((h) => ledgerKey(h.name)));
  for (const { guid, name } of names) if (!taken.has(ledgerKey(name)) && !keys.has(ledgerKey(name))) keys.set(ledgerKey(name), guid);
  for (const [guid, { name }] of current) keys.set(ledgerKey(name), guid);
  return keys;
}

const money = (value: Prisma.Decimal) => paise(value.toFixed(2));

/** Which of these ledger names are party ledgers other than the dealer's own. */
async function otherPartyNames(db: Db, connectionId: string, names: string[], own: ReadonlySet<string>) {
  const others = await db.tallyLedgerName.findMany({
    where: { connectionId, nameKey: { in: [...new Set(names.map(tight))] }, guid: { notIn: [...own] } },
    select: { name: true },
  });
  const keys = new Set(others.map((o) => ledgerKey(o.name)));
  return new Set(names.filter((n) => keys.has(ledgerKey(n))));
}

/** A transfer between two dealers must not show one officer the other dealer's name. */
async function hideOtherParties(db: Db, statement: Statement, connectionId: string, own: ReadonlySet<string>) {
  const hidden = await otherPartyNames(db, connectionId, statement.rows.map((r) => r.particulars), own);
  for (const row of statement.rows) if (hidden.has(row.particulars)) row.particulars = OTHER_PARTY;
}

interface StoredDetails {
  partyName: string;
  complete: boolean;
  entries: {
    ledger: string;
    amount: string;
    bills: { name: string; type: string; amount: string }[];
    bank: { type: string; instrumentNumber: string; instrumentDate: string; bankName: string }[];
  }[];
  items: { name: string; actualQty: string; billedQty: string; rate: string; amount: string; discount: string }[];
}

/** The full breakdown of the given rows. Keys outside this dealer's statement are ignored. */
async function voucherDetails(
  db: Db,
  ctx: AuthContext,
  statement: Statement,
  connectionId: string | null,
  monthIdOf: ReadonlyMap<string, string>,
  own: ReadonlySet<string>,
  keys: readonly string[],
): Promise<Map<string, VoucherDetail>> {
  const rows = new Map(statement.rows.map((r) => [r.key, r]));
  const chosen = keys.flatMap((k) => rows.get(k) ?? []);
  if (!chosen.length) return new Map();
  const monthIds = [...new Set(chosen.map((r) => monthIdOf.get(r.date.slice(0, 7))!))];
  const vouchers = await db.tallyLedgerVoucher.findMany({
    where: { monthId: { in: monthIds }, guid: { in: [...new Set(chosen.map((r) => r.voucherGuid))] } },
  });
  const otherParties =
    isAdministrativeRole(ctx.role) || !connectionId
      ? new Set<string>()
      : await otherPartyNames(db, connectionId, vouchers.flatMap((v) => {
          const details = v.details as unknown as StoredDetails;
          return [details.partyName, ...details.entries.map((e) => e.ledger)];
        }), own);
  const out = new Map<string, VoucherDetail>();
  for (const row of chosen) {
    const voucher = vouchers.find((v) => v.guid === row.voucherGuid);
    if (!voucher) continue;
    const details = voucher.details as unknown as StoredDetails;
    const hideItems = otherParties.has(details.partyName);
    out.set(rowKey(row.voucherGuid, row.guid), {
      key: row.key,
      voucherGuid: voucher.guid,
      masterId: String(voucher.masterId),
      voucherNumber: voucher.number,
      voucherType: voucher.typeName,
      ledgerName: row.ledgerName,
      narration: voucher.narration,
      complete: details.complete,
      statementReconciled: statement.reconciled,
      items: hideItems ? [] : details.items,
      entries: details.entries.map((e) => {
        const hidden = otherParties.has(e.ledger);
        return {
          ledger: hidden ? OTHER_PARTY : e.ledger,
          amount: toStored(e.amount).toString(),
          bills: hidden ? [] : e.bills.map((b) => ({ ...b, amount: b.amount.replace(/^-/, "") })),
          bank: hidden ? [] : e.bank,
        };
      }),
    });
  }
  return out;
}

/** Officers and managers share one office computer, so what was read this recently is not read again for them. */
const FRESH = 5 * 60_000;

/**
 * Refresh reads the current month and this dealer's balances. `all`, for administrators with Tally refresh
 * rights, reads every month of the year and every balance: after older vouchers were changed in Tally.
 * A closed month is read for the ledger alone, so nobody changes a past month's Recovery from here.
 */
export async function requestLedgerSync(ctx: AuthContext, dealerId: string, all = false) {
  const admin = isAdministrativeRole(ctx.role);
  if (all && !admin) throw new ApiError(403, "Only an administrator can re-read all months.");
  if (admin) assertTallyPermission(ctx, "refresh");
  await assertDealerAccess(ctx, dealerId);
  if (!daybookSyncEnabled()) throw new ApiError(409, DAYBOOK_DISABLED_MESSAGE);
  const today = indiaDay();
  const connection = await prisma.tallyConnection.findFirst({ where: { enabled: true }, select: { id: true } });
  if (!connection) throw new ApiError(409, "Set up the Tally connection first.");
  const connectionId = connection.id;
  const year = booksYear(today), last = [today, year.to].sort()[0];
  if (last < year.from)
    throw new ApiError(422, `The connected Tally company only holds ${monthText(year.from)} to ${monthText(year.to)}.`);
  const wanted = all ? monthsBetween(year.from, last) : [last.slice(0, 7)];
  const fresh = new Date(Date.now() - FRESH);
  const active = { status: { in: ["QUEUED", "RUNNING"] } };

  // Two people pressing Refresh together queue one read: each part takes the lock its connector channel uses.
  const months = await prisma.$transaction(async (db) => {
    await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${connectionId}))`;
    const [waiting, saved] = await Promise.all([
      db.tallyDaybookJob.findMany({ where: { connectionId, monthKey: { in: wanted }, ...active }, select: { monthKey: true } }),
      db.tallyLedgerMonth.findMany({ where: { connectionId, source: DAYBOOK_SOURCE, monthKey: { in: wanted }, observedAt: { gt: fresh } }, select: { monthKey: true } }),
    ]);
    const skip = new Set([...waiting, ...(admin ? [] : saved)].map((j) => j.monthKey));
    // The office reads in the order of asking: newest month first.
    const data = wanted
      .filter((m) => !skip.has(m))
      .reverse()
      .map((m, i) => ({ connectionId, createdAt: new Date(Date.now() + i), ledgerOnly: monthEnd(m) < today, ...salesPeriod(m, today) }));
    if (data.length) await db.tallyDaybookJob.createMany({ data });
    return { queued: data.length, waiting: waiting.length };
  }, { timeout: 15_000, maxWait: 10_000 });
  const balance = await prisma.$transaction(async (db) => {
    await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"tally-ledger:" + connectionId}))`;
    // When balances disagree everywhere, an admin's Refresh reads them all, not this dealer's alone.
    const everywhere = admin && (await db.tallyLedgerAccount.count({ where: { connectionId, recheck: true } })) > WIDESPREAD;
    const job = { connectionId, monthKey: all || everywhere ? ALL_BALANCES : dealerBalances(dealerId) };
    if (await db.tallyLedgerJob.findFirst({ where: { ...job, ...active }, select: { id: true } })) return { queued: 0, waiting: 1 };
    if (await db.tallyLedgerJob.findFirst({ where: { ...job, status: "SUCCEEDED", completedAt: { gt: fresh } }, select: { id: true } })) return { queued: 0, waiting: 0 };
    await db.tallyLedgerJob.create({ data: { ...job, fromDate: year.from, throughDate: today } });
    return { queued: 1, waiting: 0 };
  }, { timeout: 15_000, maxWait: 10_000 });
  return { queued: months.queued + balance.queued, waiting: months.waiting + balance.waiting };
}
