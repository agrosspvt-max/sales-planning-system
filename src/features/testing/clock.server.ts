import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import type { PrismaClient } from "@prisma/client";
import { isTestingApp } from "./environment";

/**
 * Dummy history is made by the app's own services, as if each action happened on its day. Inside `at(moment, …)`
 * the services see that moment as "now" and it keeps ticking; every other request on the server sees the real time.
 * Times the database writes itself are the real ones, so `Backdate.apply` moves them afterwards.
 */
// Kept on the server itself: when this file is loaded again, `Date` is already the simulated one.
const state = globalThis as unknown as { testingClock?: { real: DateConstructor; clock: AsyncLocalStorage<{ shift: number }>; installed?: boolean } };
const { real: RealDate, clock } = (state.testingClock ??= { real: Date, clock: new AsyncLocalStorage() });

function install() {
  if (!isTestingApp()) throw new Error("The simulated clock exists only in the Testing Workspace");
  if (state.testingClock!.installed) return;
  const now = () => RealDate.now() + (clock.getStore()?.shift ?? 0);
  // Behaves exactly like Date; only "now" differs, and only inside `at`.
  const Simulated = new Proxy(RealDate, {
    construct: (target, args, newTarget) => Reflect.construct(target, args.length ? args : [now()], newTarget === Simulated ? target : newTarget),
    apply: () => new RealDate(now()).toString(),
    get: (target, key) => (key === "now" ? now : Reflect.get(target, key, target)),
  }) as DateConstructor;
  globalThis.Date = Simulated;
  state.testingClock!.installed = true;
}

export interface Segment { real: number; shift: number }
/** What the database wrote with the real time, remembered so it can be moved to the simulated one. */
const GAP = 15;
export class Backdate {
  readonly segments: Segment[] = [];
  /** Runs the work as if it were `moment`. One at a time: the order of real time is how rows are recognised later. */
  async at<T>(moment: Date, work: () => Promise<T>): Promise<T> {
    install();
    const real = RealDate.now(), shift = moment.getTime() - real;
    this.segments.push({ real: real - GAP, shift });
    try { return await clock.run({ shift }, work); } finally {
      // A short pause on both sides of the border, because the database's clock is not exactly this server's.
      this.segments.push({ real: RealDate.now() + GAP, shift: 0 });
      await new Promise((done) => setTimeout(done, 2 * GAP + 2));
    }
  }
  async apply(db: PrismaClient) {
    if (!this.segments.some((s) => s.shift < -1000)) return;
    const from: string[] = [], to: string[] = [], ms: number[] = [];
    this.segments.forEach((s, i) => {
      if (s.shift >= -1000) return;
      from.push(new RealDate(s.real).toISOString());
      to.push(new RealDate(this.segments[i + 1]?.real ?? RealDate.now() + 2000).toISOString());
      ms.push(Math.round(s.shift));
    });
    // One statement in the database for every table with a time column, instead of hundreds of round trips.
    await db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`CREATE TEMP TABLE IF NOT EXISTS testing_segment (a timestamp, b timestamp, ms double precision) ON COMMIT PRESERVE ROWS`);
      await tx.$executeRawUnsafe(`TRUNCATE testing_segment`);
      await tx.$executeRaw`INSERT INTO testing_segment SELECT x::timestamptz AT TIME ZONE 'UTC', y::timestamptz AT TIME ZONE 'UTC', m FROM unnest(${from}::text[], ${to}::text[], ${ms}::double precision[]) AS v(x, y, m)`;
      await tx.$executeRawUnsafe(`DO $$
        DECLARE t record; lo timestamp; guarded text[]; g text; z text;
        BEGIN
          SELECT min(a) INTO lo FROM testing_segment;
          -- History tables refuse every change; their guard is lifted for this one move of dates and put back at once.
          SELECT array_agg(DISTINCT c.relname::text) INTO guarded FROM pg_trigger x JOIN pg_class c ON c.oid = x.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE NOT x.tgisinternal AND x.tgenabled = 'O' AND n.nspname = current_schema();
          FOREACH g IN ARRAY coalesce(guarded, '{}') LOOP EXECUTE format('ALTER TABLE %I DISABLE TRIGGER USER', g); END LOOP;
          FOR t IN SELECT c.table_name AS tab, c.column_name AS col, c.data_type LIKE '%with time zone' AS zoned FROM information_schema.columns c JOIN information_schema.tables b USING (table_schema, table_name)
                   WHERE c.table_schema = current_schema() AND b.table_type = 'BASE TABLE' AND c.data_type LIKE 'timestamp%' AND left(c.table_name, 1) <> '_' LOOP
            z := CASE WHEN t.zoned THEN ' AT TIME ZONE ''UTC''' ELSE '' END;
            EXECUTE format('UPDATE %I r SET %I = r.%I + s.ms * interval ''1 millisecond'' FROM (SELECT a'||z||' AS a, b'||z||' AS b, ms FROM testing_segment) s WHERE r.%I >= '||CASE WHEN t.zoned THEN '(%L::timestamp AT TIME ZONE ''UTC'')' ELSE '%L' END||' AND r.%I >= s.a AND r.%I < s.b', t.tab, t.col, t.col, t.col, lo, t.col, t.col);
          END LOOP;
          FOREACH g IN ARRAY coalesce(guarded, '{}') LOOP EXECUTE format('ALTER TABLE %I ENABLE TRIGGER USER', g); END LOOP;
        END $$`);
      await tx.$executeRawUnsafe(`DROP TABLE testing_segment`);
    }, { timeout: 60_000, maxWait: 10_000 });
    this.segments.length = 0;
  }
}
