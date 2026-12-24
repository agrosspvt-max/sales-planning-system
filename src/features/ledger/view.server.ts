/** Turns an authorised dealer's statement into what the screen or the PDF needs. */
import "server-only";
import { type AuthContext } from "@/lib/http";
import { assertAdminPermission, hasAdminPermission, isAdministrativeRole } from "@/features/accounts/permissions";
import { daybookSyncEnabled } from "@/features/tally/rollout";
import { loadLedger, type LedgerData } from "./service.server";
import { rupees } from "./capture";
import { statementPdf } from "./pdf";
import type { LedgerResponse, LedgerRow } from "./types";

export const PAGE_SIZE = 100;

const text = (value: bigint | null) => (value === null ? null : rupees(value));
const rows = (data: LedgerData): LedgerRow[] =>
  data.statement.rows.map((r) => ({
    key: r.key,
    date: r.date,
    particulars: r.particulars,
    voucherType: r.voucherType,
    voucherNumber: r.voucherNumber,
    ledgerName: r.ledgerName,
    debit: text(r.debit),
    credit: text(r.credit),
    balance: text(r.balance),
  }));

export async function ledgerPage(
  ctx: AuthContext,
  dealerId: string,
  query: { from: string | null; to: string | null; page: number },
): Promise<LedgerResponse> {
  const data = await loadLedger(ctx, dealerId, query);
  const all = rows(data);
  const pageCount = Math.max(1, Math.ceil(all.length / PAGE_SIZE));
  const page = Math.min(pageCount, Math.max(1, Math.floor(query.page) || 1));
  const start = (page - 1) * PAGE_SIZE;
  const s = data.statement;
  return {
    dealer: data.dealer,
    from: data.from,
    to: data.to,
    page,
    pageCount,
    rowCount: all.length,
    rows: all.slice(start, start + PAGE_SIZE),
    broughtForward: start ? all[start - 1].balance : text(s.opening),
    opening: text(s.opening),
    closing: text(s.closing),
    totalDebit: rupees(s.totalDebit),
    totalCredit: rupees(s.totalCredit),
    issues: s.issues,
    reconciled: s.reconciled,
    through: s.through,
    checkedThrough: s.checkedThrough,
    syncedAt: data.syncedAt,
    syncPending: data.syncPending,
    syncError: data.syncError,
    canShare: ctx.role !== "CUSTOM_ADMIN" || hasAdminPermission(ctx, "dealerLedger", "export"),
    syncEnabled: daybookSyncEnabled(),
    canSyncAll: daybookSyncEnabled() && isAdministrativeRole(ctx.role) && hasAdminPermission(ctx, "tallyConnection", "refresh"),
    canSync: daybookSyncEnabled() && (!isAdministrativeRole(ctx.role) || hasAdminPermission(ctx, "tallyConnection", "refresh")),
  };
}

export async function ledgerPdf(
  ctx: AuthContext,
  dealerId: string,
  input: { from: string; to: string; expanded: string[] },
) {
  // Unlike other downloads, officers may make this one: a statement of their own dealer, to send to that dealer.
  assertAdminPermission(ctx, "dealerLedger", "export");
  const data = await loadLedger(ctx, dealerId, input, input.expanded);
  const slug = data.dealer.name.normalize("NFKD").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "dealer";
  return {
    fileName: `Ledger_${slug}_${data.from}_to_${data.to}${data.statement.reconciled ? "" : "_INCOMPLETE"}.pdf`,
    bytes: statementPdf({
      company: data.company,
      dealer: data.dealer,
      from: data.from,
      to: data.to,
      generatedAt: new Date(),
      syncedAt: data.syncedAt,
      through: data.statement.through,
      checkedThrough: data.statement.checkedThrough,
      opening: text(data.statement.opening),
      closing: text(data.statement.closing),
      totalDebit: rupees(data.statement.totalDebit),
      totalCredit: rupees(data.statement.totalCredit),
      issues: data.statement.issues,
      rows: rows(data),
      details: data.details,
    }),
  };
}
