/**
 * Which copy of the site this is. The Testing Workspace is a separate deployment with its own database;
 * it runs the same code with APP_ENV=testing. Everything testing-only checks this first, so production
 * (where APP_ENV is not set) has none of it. Pure and edge-safe: used by the middleware as well.
 */
type Env = Record<string, string | undefined>;

export const isTestingApp = (env: Env = process.env) => env.APP_ENV === "testing";

/** The only branch a testing site is built from. */
export const TESTING_BRANCH = "staging";
/** Neon's pooled and direct addresses are the same database. */
const normalHost = (host: string) => host.trim().toLowerCase().replace("-pooler.", ".");
/** A host on its own, as it is typed into a setting: not a whole address, which would hold a password. */
const isHost = (host: string) => /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/i.test(host.trim());

interface Target { host: string; name: string; schema: string }
/** Where a database address really leads, or what is wrong with it. */
function targetOf(url: string | undefined): Target | string {
  if (!url) return "is not set";
  let parsed: URL;
  try { parsed = new URL(url); } catch { return "is not a database address"; }
  if (!["postgres:", "postgresql:"].includes(parsed.protocol) || !parsed.hostname) return "is not a PostgreSQL address";
  // These would quietly lead somewhere else than the host that was checked.
  if (["host", "hostaddr", "dbname", "service"].some((key) => parsed.searchParams.has(key))) return "may not name another host or database after the question mark";
  return { host: normalHost(parsed.hostname), name: decodeURIComponent(parsed.pathname.slice(1)), schema: parsed.searchParams.get("schema") ?? "public" };
}

/**
 * What is wrong with the testing site's settings, or null. The testing host, the testing database's name and the
 * production host are typed separately from the two addresses, so a pasted production address stops the site instead
 * of opening production. Nothing here is optional: a missing setting is a refusal, never a guess.
 */
export function testingConfigProblem(env: Env = process.env): string | null {
  for (const key of ["TESTING_DB_HOST", "PRODUCTION_DB_HOST"] as const) {
    if (!env[key]?.trim()) return `${key} is not set.`;
    if (!isHost(env[key])) return `${key} must be only the host name, not a whole address.`;
  }
  const expected = normalHost(env.TESTING_DB_HOST!), production = normalHost(env.PRODUCTION_DB_HOST!), name = env.TESTING_DB_NAME?.trim();
  if (!name) return "TESTING_DB_NAME is not set.";
  if (expected === production) return "TESTING_DB_HOST is the production database.";
  const found: Target[] = [];
  for (const key of ["DATABASE_URL", "DIRECT_URL"] as const) {
    const target = targetOf(env[key]);
    if (typeof target === "string") return `${key} ${target}.`;
    if (target.host === production) return `${key} is the production database.`;
    if (target.host !== expected) return `${key} is not on the host named in TESTING_DB_HOST.`;
    if (target.name !== name) return `${key} does not open the database named in TESTING_DB_NAME.`;
    found.push(target);
  }
  if (found[0]!.schema !== found[1]!.schema) return "DATABASE_URL and DIRECT_URL use different schemas.";
  return deploymentProblem(env);
}

/** On Vercel, the site must be the testing project's own, built from the testing branch. */
function deploymentProblem(env: Env): string | null {
  if (!env.VERCEL) return null;
  if (!env.TESTING_VERCEL_PROJECT_ID?.trim()) return "TESTING_VERCEL_PROJECT_ID is not set.";
  if (!env.VERCEL_PROJECT_ID) return "Vercel does not say which project this is. Turn on its system environment variables.";
  if (env.VERCEL_PROJECT_ID !== env.TESTING_VERCEL_PROJECT_ID.trim()) return "This is not the testing project named in TESTING_VERCEL_PROJECT_ID.";
  if (env.VERCEL_GIT_COMMIT_REF !== TESTING_BRANCH) return `The testing site is built from the "${TESTING_BRANCH}" branch only, not "${env.VERCEL_GIT_COMMIT_REF ?? "an unnamed one"}".`;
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
