import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import { PrismaClient, type Prisma } from "@prisma/client";
import { mainPrisma } from "@/lib/prisma";
import { ApiError } from "@/lib/api-error";
import { admitPrismaClient, DatabaseAdmission } from "@/lib/db-admission";
import { assertTestingWorkspace } from "./access.server";
import { restingShift } from "./clock.server";
import { routed } from "./routing";
import { safeguard, safeguarded, SIMULATOR } from "./safeguards";

/**
 * Runs one testing operation at a time. While it runs, the app's own services write through the simulator's own
 * database connection, which the database recognises by name: only those rows are backdated and recorded.
 *
 * Work is done in units. A unit is finished when its progress is saved, in the same moment its record is cleared.
 * A unit that fails, times out or is cut off by a restart is taken back: at once, or by the next operation. Doing it
 * again therefore never leaves anything twice.
 */
export type Kind = "BUILD" | "DAILY" | "TALLY" | "CONNECTOR";
/** An operation says every so often that it is alive; one that stays silent this long has been cut off. */
const ALIVE_MS = 90_000, BEAT_MS = 20_000;
/** The database may drop a connection at any moment; what tidies up after an operation tries again on a new one. */
async function again<T>(work: () => Promise<T>): Promise<T> {
  for (let i = 0; ; i++) try { return await work(); } catch (error) { if (i >= 3) throw error; await new Promise((done) => setTimeout(done, 300 * 2 ** i)); }
}
export type Settings = Record<string, string>;
export interface Operation {
  /** `finish` gives the settings that say this unit is done; they are saved together with clearing its record. */
  unit<T>(work: () => Promise<T>, finish?: (result: T) => Settings, state?: { building?: boolean }): Promise<T>;
  /** Work that is one single transaction already and must not be recorded: emptying the database. */
  whole<T>(work: () => Promise<T>): Promise<T>;
  /** How long this operation has been running, to stop before the host does. */
  elapsed(): number;
}
export const putSettings = async (db: Pick<Prisma.TransactionClient, "systemSetting">, values: Settings) => {
  for (const [key, value] of Object.entries(values)) await db.systemSetting.upsert({ where: { key }, update: { value }, create: { key, value } });
};

export async function running(): Promise<{ kind: Kind | null; building: boolean }> {
  const [row] = await mainPrisma.$queryRaw<{ kind: Kind | null; building: boolean }[]>`SELECT CASE WHEN expires > clock_timestamp() THEN kind END AS kind, building FROM testing_workspace.operation`;
  return row ?? { kind: null, building: false };
}

/** An operation that was cut off left something unfinished, and nobody is taking it back yet. */
export async function leftovers(): Promise<boolean> {
  const [row] = await mainPrisma.$queryRaw<{ any: boolean }[]>`SELECT EXISTS (SELECT 1 FROM testing_workspace.journal) AND (SELECT expires <= clock_timestamp() FROM testing_workspace.operation) AS any`;
  return !!row?.any;
}

async function take(token: string, kind: Kind, waitMs: number) {
  for (const until = Date.now() + waitMs; ; await new Promise((done) => setTimeout(done, 1000))) {
    const got = await again(() => mainPrisma.$executeRaw`UPDATE testing_workspace.operation SET token = ${token}, kind = ${kind}, expires = clock_timestamp() + ${`${ALIVE_MS} milliseconds`}::text::interval, shift = 0, recording = false, undoing = false WHERE expires <= clock_timestamp() OR token = ${token}`);
    if (got) return true;
    if (Date.now() >= until) return false;
  }
}

/** The simulator's own connection. The direct address: a pooler could hand its name to somebody else's request. */
function connect(token: string) {
  const url = new URL(process.env.DIRECT_URL!);
  url.searchParams.set("application_name", SIMULATOR + token);
  url.searchParams.set("connection_limit", "6");
  url.searchParams.set("pool_timeout", "30");
  const client = new PrismaClient({ datasources: { db: { url: url.href } }, log: [] });
  return { client: admitPrismaClient(client, { admission: new DatabaseAdmission(5, 500, 60_000), transaction: new AsyncLocalStorage<boolean>() }), close: () => client.$disconnect() };
}

export async function operate<T>(kind: Kind, work: (op: Operation) => Promise<T>, waitMs = 0): Promise<T> {
  await assertTestingWorkspace();
  if (!(await safeguarded(mainPrisma))) await safeguard(mainPrisma);
  const token = randomBytes(12).toString("hex"), started = performance.now();
  if (!(await take(token, kind, waitMs))) throw new ApiError(409, "Another testing operation is still running. Wait for it to finish.");
  const beat = setInterval(() => void mainPrisma.$executeRaw`UPDATE testing_workspace.operation SET expires = clock_timestamp() + ${`${ALIVE_MS} milliseconds`}::text::interval WHERE token = ${token}`.catch(() => {}), BEAT_MS);
  const { client, close } = connect(token);
  const undo = async () => {
    const [row] = await client.$queryRaw<{ any: boolean }[]>`SELECT EXISTS (SELECT 1 FROM testing_workspace.journal) AS any`;
    if (row!.any) await client.$transaction((tx) => tx.$queryRaw`SELECT testing_workspace.undo()`, { timeout: 120_000, maxWait: 10_000 });
  };
  const op: Operation = {
    elapsed: () => performance.now() - started,
    async whole(run) {
      await client.$executeRaw`UPDATE testing_workspace.operation SET recording = false WHERE token = ${token}`;
      return routed.run(client, run);
    },
    async unit(run, finish, state) {
      await client.$executeRaw`UPDATE testing_workspace.operation SET recording = true, shift = ${String(restingShift())}::text::double precision, since = clock_timestamp() WHERE token = ${token}`;
      try {
        const result = await routed.run(client, run);
        await client.$transaction(async (tx) => {
          // Held until the end, so an operation that was replaced in the meantime cannot finish.
          const [mine] = await tx.$queryRaw<{ token: string }[]>`SELECT token FROM testing_workspace.operation FOR UPDATE`;
          if (mine?.token !== token) throw new ApiError(409, "This operation was interrupted and another one has taken its place.");
          if (finish) await putSettings(tx, finish(result));
          await tx.$executeRaw`UPDATE testing_workspace.operation SET recording = false, shift = 0, building = ${state?.building ?? false}`;
          await tx.$executeRawUnsafe(`TRUNCATE testing_workspace.journal`);
        }, { timeout: 30_000, maxWait: 10_000 });
        return result;
      } catch (error) {
        // When this fails as well, the record stays and the next operation takes the unit back before it starts.
        await again(undo).catch((e) => console.error("[testing] could not take back an unfinished step yet", e));
        throw error;
      }
    },
  };
  try {
    await undo(); // whatever an interrupted operation left behind
    return await work(op);
  } finally {
    clearInterval(beat);
    await again(() => mainPrisma.$executeRaw`UPDATE testing_workspace.operation SET token = NULL, kind = NULL, expires = 'epoch', shift = 0 WHERE token = ${token}`).catch(() => {});
    await close().catch(() => {});
  }
}
