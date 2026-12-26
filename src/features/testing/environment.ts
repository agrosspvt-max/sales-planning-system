/**
 * Which copy of the site this is. The Testing Workspace is a separate deployment with its own database;
 * it runs the same code with APP_ENV=testing. Everything testing-only checks this first, so production
 * (where APP_ENV is not set) has none of it. Pure and edge-safe: used by the middleware as well.
 */
type Env = Record<string, string | undefined>;

export const isTestingApp = (env: Env = process.env) => env.APP_ENV === "testing";

/** Neon's pooled and direct addresses are the same database. */
const normalHost = (host: string) => host.trim().toLowerCase().replace("-pooler.", ".");
const hostOf = (url: string | undefined) => {
  try { return normalHost(new URL(url ?? "").hostname); } catch { return ""; }
};

/** What is wrong with the testing site's database settings, or null. TESTING_DB_HOST is typed separately from
 * DATABASE_URL, so pasting the production address into one of them stops the site instead of opening production. */
export function testingConfigProblem(env: Env = process.env): string | null {
  const expected = normalHost(env.TESTING_DB_HOST ?? "");
  if (!expected) return "TESTING_DB_HOST is not set.";
  if (hostOf(env.DATABASE_URL) !== expected) return "DATABASE_URL is not the testing database named in TESTING_DB_HOST.";
  if (env.DIRECT_URL && hostOf(env.DIRECT_URL) !== expected) return "DIRECT_URL is not the testing database named in TESTING_DB_HOST.";
  if (env.PRODUCTION_DB_HOST && normalHost(env.PRODUCTION_DB_HOST) === expected) return "TESTING_DB_HOST is the production database.";
  return null;
}

/** Called before the first database connection of a testing site. */
export function assertTestingConfig(env: Env = process.env) {
  if (!isTestingApp(env)) return;
  const problem = testingConfigProblem(env);
  if (problem) throw new Error(`Testing Workspace stopped: ${problem}`);
}

/** The other site's address, only when it is a plain https address (http for this computer). */
export function siteUrl(value: string | undefined): string | null {
  try {
    const url = new URL(value ?? "");
    return url.protocol === "https:" || ["localhost", "127.0.0.1"].includes(url.hostname) ? url.origin : null;
  } catch { return null; }
}

/** The office connector's addresses. A testing site refuses them all: its Tally figures come from the simulator. */
export const isConnectorPath = (path: string) => /^\/api\/tally\/[a-z-]*agent\/?$/.test(path);
