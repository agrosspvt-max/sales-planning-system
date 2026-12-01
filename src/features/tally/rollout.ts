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
