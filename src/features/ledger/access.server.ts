/**
 * Who may see which dealer's ledger. Every list, statement, voucher and PDF request goes through here.
 *
 *  - Sales Officer: dealers they currently own.
 *  - Regional Manager: dealers currently owned by them or by a Sales Officer of their group.
 *  - Super Admin: every dealer.
 *  - Other administrative accounts: every dealer, only when granted "Dealers & Ledgers" (view; export for the PDF).
 *
 * "Currently owns" is the same resolver the rest of the app uses, so a reassigned dealer, or one with
 * two open assignment rows, belongs to its latest owner only. Plans and history grant nothing.
 */
import "server-only";
import type { Prisma } from "@prisma/client";
import { Role } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { ApiError, type AuthContext } from "@/lib/http";
import { hasAdminPermission, isAdministrativeRole } from "@/features/accounts/permissions";
import { getCurrentOwnerByDealer, getOfficerScope } from "@/lib/scope";

export function assertLedgerUser(ctx: AuthContext) {
  if (isAdministrativeRole(ctx.role)) {
    if (!hasAdminPermission(ctx, "dealerLedger", "read"))
      throw new ApiError(403, "Permission required: Dealers & Ledgers / View");
  } else if (ctx.role !== Role.SALES_OFFICER && ctx.role !== Role.REGIONAL_MANAGER) {
    throw new ApiError(403, "You do not have permission to view dealer ledgers");
  }
}

/** The dealers a caller may see, as a query filter. */
export async function ledgerDealerWhere(ctx: AuthContext): Promise<Prisma.DealerWhereInput> {
  assertLedgerUser(ctx);
  if (isAdministrativeRole(ctx.role)) return { deletedAt: null };
  const { ids: officers } = await getOfficerScope(ctx);
  const open = await prisma.dealerAssignment.findMany({
    where: { officerId: { in: officers }, effectiveTo: null },
    select: { dealerId: true },
  });
  const owners = await getCurrentOwnerByDealer(open.map((a) => a.dealerId));
  const mine = [...owners].filter(([, officer]) => officers.includes(officer)).map(([dealer]) => dealer);
  return { deletedAt: null, id: { in: mine } };
}

export async function assertDealerAccess(ctx: AuthContext, dealerId: string) {
  assertLedgerUser(ctx);
  if (!isAdministrativeRole(ctx.role)) {
    const [{ ids: officers }, owners] = await Promise.all([
      getOfficerScope(ctx),
      getCurrentOwnerByDealer([dealerId]),
    ]);
    const owner = owners.get(dealerId);
    // The same answer for "not yours" and "no such dealer", so ids cannot be probed.
    if (!owner || !officers.includes(owner)) throw new ApiError(403, "This dealer is not in your scope");
  }
  const dealer = await prisma.dealer.findFirst({ where: { id: dealerId, deletedAt: null } });
  if (!dealer) throw new ApiError(404, "Dealer not found");
  return dealer;
}
