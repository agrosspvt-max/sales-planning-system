import "server-only";
import type { Prisma } from "@prisma/client";

export function lockSalesMonth(db: Prisma.TransactionClient, monthKey: string) {
  return db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"tally-sales:" + monthKey}))`;
}
