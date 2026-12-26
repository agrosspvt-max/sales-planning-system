/**
 * The testing project's Build Command: `npm run build:testing`.
 * Every check runs before the first change to any database. A refusal ends the build with nothing touched, and the
 * version that is online stays online. Only then: migrations, the database's mark and safeguards, and the build.
 * `--check` stops after the checks.
 */
import { spawnSync } from "node:child_process";
import { PrismaClient } from "@prisma/client";
import { isTestingApp, testingConfigProblem } from "../src/features/testing/environment";
import { databaseState, markDatabase, safeguard, type DatabaseState } from "../src/features/testing/safeguards";

class Refusal extends Error {}
const say = (text: string) => console.log(`[testing] ${text}`);
function run(command: string, args: string[]) {
  const { status } = spawnSync(command, args, { stdio: "inherit" });
  if (status !== 0) throw new Error(`"${[command, ...args].join(" ")}" did not finish.`);
}
/** Never prints an address: a failed connection may name it together with its password. */
const plain = (error: unknown) => (error instanceof Error ? error.message : String(error)).replace(/\w+:\/\/\S+|`[^`]*:\d+`/g, "(address hidden)").trim().split("\n").at(-1)!;

async function check(): Promise<{ db: PrismaClient; state: DatabaseState }> {
  if (!isTestingApp()) throw new Refusal('APP_ENV is not "testing". This command is only for the testing project; production uses "npm run build".');
  const problem = testingConfigProblem();
  if (problem) throw new Refusal(problem);
  const open = (url: string) => new PrismaClient({ datasources: { db: { url } }, log: [] });
  const direct = open(process.env.DIRECT_URL!), pooled = open(process.env.DATABASE_URL!);
  try {
    // Both addresses must open the same, expected database: asked of the database itself, not read from the address.
    const who = `SELECT current_database()::text AS name, pg_postmaster_start_time()::text || ':' || (SELECT oid FROM pg_database WHERE datname = current_database()) AS server`;
    const [[a], [b]] = await Promise.all([direct, pooled].map((db) => db.$queryRawUnsafe<{ name: string; server: string }[]>(who)));
    const expected = process.env.TESTING_DB_NAME!.trim();
    if (a!.name !== expected || b!.name !== expected) throw new Refusal("The database that answered is not the one named in TESTING_DB_NAME.");
    if (a!.server !== b!.server) throw new Refusal("DATABASE_URL and DIRECT_URL open two different databases.");
    const state = await databaseState(direct);
    if (state.kind === "REFUSED") throw new Refusal(`This database is not the testing database: ${state.why}.`);
    return { db: direct, state };
  } catch (error) {
    await direct.$disconnect().catch(() => {}); // a failed connection may complain a second time here
    throw error instanceof Refusal ? error : new Refusal(`The testing database could not be checked: ${plain(error)}`);
  } finally {
    await pooled.$disconnect().catch(() => {});
  }
}

async function main() {
  const { db, state } = await check();
  say(state.kind === "NEW" ? "Checks passed. The database is new and empty." : "Checks passed. This is the marked testing database.");
  if (process.argv.includes("--check")) return db.$disconnect();
  await db.$disconnect(); // not held open while the migrations run
  run("npx", ["prisma", "migrate", "deploy"]);
  // Looked at again: the mark is given only to a database that is still empty.
  const after = await check();
  try { await (after.state.kind === "NEW" ? markDatabase : safeguard)(after.db); } finally { await after.db.$disconnect(); }
  say("Migrations are applied and the safeguards are in place.");
  run("npm", ["run", "build"]);
}
main().catch((error) => {
  console.error(error instanceof Refusal ? `\n[testing] STOPPED before any change: ${error.message}\n` : `\n[testing] ${plain(error)}\n`);
  process.exitCode = 1;
});
