/**
 * Production switches for the Tally connector. Every Tally feature first needs the verified database:
 * TALLY_SYNC_ENABLED=true and TALLY_EXPECTED_DB_HOST equal to the DATABASE_URL host (the "-pooler" suffix is
 * ignored), so a copy of the site pointed at another database never accepts or publishes Tally data.
 */
type Env = Record<string, string | undefined>;

export function tallyDatabaseVerified(env: Env = process.env): boolean {
  if (env.TALLY_SYNC_ENABLED !== "true") return false;
  const norm = (host: string) => host.replace("-pooler.", ".").toLowerCase();
  try {
    const expected = env.TALLY_EXPECTED_DB_HOST;
    return !!expected && norm(new URL(env.DATABASE_URL ?? "").hostname) === norm(expected);
  } catch {
    return false;
  }
}

/** Stage 2: Daybook receipts, credit notes and returns from Tally (TALLY_DAYBOOK_SYNC_ENABLED=true). */
export function daybookSyncEnabled(env: Env = process.env): boolean {
  return env.TALLY_DAYBOOK_SYNC_ENABLED === "true" && tallyDatabaseVerified(env);
}

export const DAYBOOK_DISABLED_MESSAGE = "Tally Daybook sync is not enabled on this site.";

/** Stage 3: Sales from Tally (TALLY_SALES_SYNC_ENABLED=true). Also turns on its rules for production:
 * every website dealer's sales are kept (planned or not) and a dealer without a sales ledger line in a
 * verified month gets zero sales for that month. */
export function salesSyncEnabled(env: Env = process.env): boolean {
  return env.TALLY_SALES_SYNC_ENABLED === "true" && tallyDatabaseVerified(env);
}

export const SALES_DISABLED_MESSAGE = "Tally Sales sync is not enabled on this site.";

/** Dealers & Ledgers: monthly voucher and ledger-balance reads (TALLY_LEDGER_SYNC_ENABLED=true). Stored
 * statements stay readable when it is switched off; only new reads stop. */
export function ledgerSyncEnabled(env: Env = process.env): boolean {
  return env.TALLY_LEDGER_SYNC_ENABLED === "true" && tallyDatabaseVerified(env);
}

export const LEDGER_DISABLED_MESSAGE = "Tally Ledger sync is not enabled on this site.";

/** With Tally Sales on, every website dealer's sales are kept for the month, planned or not (Unplanned). */
export function salesCompanyActualsEnabled(env: Env = process.env): boolean {
  return salesSyncEnabled(env);
}

/** With Tally Sales on, a dealer without a sales ledger line in a verified month has zero sales for that month. */
export function missingSalesLedgerAsZeroEnabled(env: Env = process.env): boolean {
  return salesSyncEnabled(env);
}

/** Dealer reconciliation only reads Tally dealer names and stores a review list; it needs the verified
 * database (stage 1) and no separate switch. */
export function dealerAuditEnabled(env: Env = process.env): boolean {
  return tallyDatabaseVerified(env);
}
