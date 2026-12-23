import "server-only";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { ApiError, type AuthContext } from "@/lib/http";
import { isAdministrativeRole } from "@/features/accounts/permissions";
import { getCurrentManagerId, getCurrentOwnerByDealer } from "@/lib/scope";
import { indiaDay, tight } from "@/features/tally/billwise";
import { salesPeriod } from "@/features/tally/sales";
import { ledgerSyncEnabled, LEDGER_DISABLED_MESSAGE } from "@/features/tally/rollout";
import { assertTallyPermission } from "@/features/tally/service.server";
import { assertDealerAccess, ledgerDealerWhere } from "./access.server";
import { resolveAccounts } from "./accounts";
import { COMPANY_YEAR } from "./schedule";
import {
  buildStatement,
  financialYear,
  monthsBetween,
  previousMonth,
  rowKey,
  yearStart,
  type LedgerLine,
  type MonthCapture,
  type Statement,
} from "./statement";
import { paise, toStored } from "./capture";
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
  syncError: string | null;
  connectionId: string | null;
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
  const { statement, details, accounts, aliases, connectionId, latest, latestBalance, jobs } = books;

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
      address: address || (latestBalance?.address as string[] | undefined)?.join(", ") || "",
      mobile: dealer.mobile || latestBalance?.phone || "",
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
    company: (latest?.company as LedgerData["company"]) ?? (latest ? { name: latest.connection.companyName, address: [], phone: "", email: "" } : null),
    syncedAt: latest?.observedAt.toISOString() ?? null,
    syncPending: [...newest.values()].some((j) => j.status === "QUEUED" || j.status === "RUNNING"),
    syncError: [...newest.values()].find((j) => j.status === "FAILED")?.error ?? null,
    connectionId,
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
  const wanted = monthsBetween(from, to < today ? to : today);
  const needed = [previousMonth(from.slice(0, 7)), ...wanted];
  const saved = await db.tallyLedgerMonth.findMany({
    where: { monthKey: { in: needed } },
    include: { connection: { select: { enabled: true, companyName: true } } },
  });
  // One company per statement: never add up two companies' books.
  const connectionId =
    saved.sort((a, b) => Number(b.connection.enabled) - Number(a.connection.enabled))[0]?.connectionId ??
    (await db.tallyConnection.findFirst({ where: { enabled: true }, select: { id: true } }))?.id ??
    null;
  const months = saved.filter((m) => m.connectionId === connectionId);
  const monthIds = months.map((m) => m.id);

  const found = await dealerAccounts(db, dealer, connectionId);
  const guids = found.accounts.map((a) => a.guid);
  const own = { monthId: { in: monthIds }, guid: { in: guids } };
  const [balances, lines, jobs] = await Promise.all([
    guids.length ? db.tallyLedgerBalance.findMany({ where: own }) : [],
    guids.length
      ? db.tallyLedgerLine.findMany({
          where: own,
          include: { voucher: { select: { guid: true, masterId: true, typeName: true, number: true } } },
        })
      : [],
    connectionId
      ? db.tallyLedgerJob.findMany({
          where: { connectionId, monthKey: { in: needed } },
          orderBy: { createdAt: "desc" },
          select: { monthKey: true, status: true, error: true },
        })
      : [],
  ]);

  const captures: MonthCapture[] = months.map((m) => ({
    monthKey: m.monthKey,
    throughDate: m.throughDate,
    balances: new Map(
      balances
        .filter((b) => b.monthId === m.id)
        .map((b) => [b.guid, { name: b.name, opening: money(b.opening), closing: money(b.closing) }]),
    ),
  }));
  const ledgerLines: LedgerLine[] = lines
    .filter((l) => wanted.includes(l.date.slice(0, 7)))
    .map((l) => ({
      voucherGuid: l.voucher.guid,
      guid: l.guid,
      date: l.date,
      masterId: l.voucher.masterId,
      amount: money(l.amount),
      particulars: l.particulars,
      voucherType: l.voucher.typeName,
      voucherNumber: l.voucher.number,
    }));
  const statement = buildStatement({
    from,
    to,
    today,
    accounts: found.accounts,
    problems: found.problems,
    months: captures,
    lines: ledgerLines,
  });
  if (!isAdministrativeRole(ctx.role)) await hideOtherParties(db, statement, monthIds, new Set(guids));
  const details = await voucherDetails(db, ctx, statement, new Map(months.map((m) => [m.monthKey, m.id])), new Set(guids), expanded);

  const newestFirst = [...months].sort((a, b) => +b.observedAt - +a.observedAt);
  const latest = newestFirst[0];
  const newest = (guid: string) =>
    newestFirst.flatMap((m) => balances.find((b) => b.monthId === m.id && b.guid === guid) ?? [])[0];
  return {
    statement,
    details,
    // A ledger's current Tally name where it has been captured, otherwise the name it is linked by.
    accounts: found.accounts.map((a) => ({ guid: a.guid, name: newest(a.guid)?.name ?? a.name })),
    aliases: found.aliases,
    connectionId,
    latest,
    latestBalance: guids.flatMap((guid) => newest(guid) ?? [])[0],
    jobs,
  };
}

const money = (value: Prisma.Decimal) => paise(value.toFixed(2));

/** A transfer between two dealers must not show one officer the other dealer's name. */
async function hideOtherParties(db: Db, statement: Statement, monthIds: string[], own: Set<string>) {
  const named = [...new Set(statement.rows.map((r) => r.particulars))];
  if (!named.length) return;
  const others = await db.tallyLedgerBalance.findMany({
    where: { monthId: { in: monthIds }, name: { in: named }, guid: { notIn: [...own] } },
    select: { name: true },
    distinct: ["name"],
  });
  const hidden = new Set(others.map((o) => o.name));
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
  const admin = isAdministrativeRole(ctx.role);
  const ledgers = admin
    ? []
    : await db.tallyLedgerBalance.findMany({
        where: {
          monthId: { in: monthIds },
          name: { in: [...new Set(vouchers.flatMap((v) => (v.details as unknown as StoredDetails).entries.map((e) => e.ledger)))] },
        },
        select: { name: true, guid: true },
      });
  const otherParties = new Set(ledgers.filter((l) => !own.has(l.guid)).map((l) => l.name));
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

/** Officers and managers share one office computer, so a month read this recently is not read again for them. */
const FRESH = 5 * 60_000;

/**
 * The Refresh button. Officers and managers ask for the latest month of a statement they may see;
 * administrators with Tally refresh rights ask for every month it needs.
 */
export async function requestLedgerSync(ctx: AuthContext, dealerId: string, range: { from: string; to: string }) {
  const admin = isAdministrativeRole(ctx.role);
  if (admin) assertTallyPermission(ctx, "refresh");
  await assertDealerAccess(ctx, dealerId);
  if (!ledgerSyncEnabled()) throw new ApiError(409, LEDGER_DISABLED_MESSAGE);
  const { from, to, today } = checkedRange(range.from, range.to);
  const connection = await prisma.tallyConnection.findFirst({ where: { enabled: true }, select: { id: true } });
  if (!connection) throw new ApiError(409, "Set up the Tally connection first.");
  const connectionId = connection.id;
  const first = [previousMonth(from.slice(0, 7)), COMPANY_YEAR.from.slice(0, 7)].sort()[1];
  const last = [to, today, COMPANY_YEAR.to].sort()[0];
  if (from > COMPANY_YEAR.to || last < COMPANY_YEAR.from)
    throw new ApiError(422, "The connected Tally company only holds April 2026 to March 2027.");
  const months = admin ? monthsBetween(first + "-01", last) : [last.slice(0, 7)];
  return prisma.$transaction(async (db) => {
    // Two people pressing Refresh together queue one read. Same lock as the connector's ledger channel.
    await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"tally-ledger:" + connectionId}))`;
    const [waiting, fresh] = await Promise.all([
      db.tallyLedgerJob.findMany({
        where: { connectionId, monthKey: { in: months }, status: { in: ["QUEUED", "RUNNING"] } },
        select: { monthKey: true },
      }),
      admin
        ? []
        : db.tallyLedgerMonth.findMany({
            where: { connectionId, monthKey: { in: months }, observedAt: { gt: new Date(Date.now() - FRESH) } },
            select: { monthKey: true },
          }),
    ]);
    const skip = new Set([...waiting, ...fresh].map((j) => j.monthKey));
    const data = months.filter((m) => !skip.has(m)).map((m) => ({ connectionId, ...salesPeriod(m, today) }));
    if (data.length) await db.tallyLedgerJob.createMany({ data });
    return { queued: data.length, waiting: waiting.length };
  }, { timeout: 15_000, maxWait: 10_000 });
}
