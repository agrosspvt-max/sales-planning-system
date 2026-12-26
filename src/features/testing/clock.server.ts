import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { prisma } from "@/lib/prisma";
import { isTestingApp } from "./environment";

/**
 * Dummy history is made by the app's own services, as if each action happened on its day. Inside `at(moment, …)`
 * the services see that moment as "now" and it keeps ticking; every other request on the server sees the real time.
 */
interface Moment { shift: number; limit?: Date | null }
// Kept on the server itself: when this file is loaded again, `Date` is already the simulated one.
const state = globalThis as unknown as { testingClock?: { real: DateConstructor; realNow: () => number; clock: AsyncLocalStorage<Moment>; installed?: boolean; base?: number } };
// The clock's own function is kept as well: Next.js replaces `Date.now`, and would otherwise end up asking itself.
const { real: RealDate, realNow, clock } = (state.testingClock ??= { real: Date, realNow: Date.now, clock: new AsyncLocalStorage() });

/** Normally nothing. A test run on this computer may let the whole server live on another day. */
export const restingShift = () => state.testingClock!.base ?? 0;

function install() {
  if (!isTestingApp()) throw new Error("The simulated clock exists only in the Testing Workspace");
  if (state.testingClock!.installed) return;
  const now = () => realNow() + (clock.getStore()?.shift ?? restingShift());
  // Behaves exactly like Date; only "now" differs, and only inside `at`.
  const Simulated = new Proxy(RealDate, {
    construct: (target, args, newTarget) => Reflect.construct(target, args.length ? args : [now()], newTarget === Simulated ? target : newTarget),
    apply: () => new RealDate(now()).toString(),
    get: (target, key) => (key === "now" ? now : Reflect.get(target, key, target)),
  }) as DateConstructor;
  globalThis.Date = Simulated;
  state.testingClock!.installed = true;
}

const setShift = (shift: number) => prisma.$executeRaw`UPDATE testing_workspace.operation SET shift = ${String(shift)}::text::double precision, since = clock_timestamp()`;
/** Runs the work as if it were `moment`, for the app's code and, through the database's safeguards, for the times the database fills in. */
export class Backdate {
  /** The database knows one simulated moment, so moments wait for each other. */
  private turn: Promise<unknown> = Promise.resolve();
  at<T>(wanted: Date, work: () => Promise<T>): Promise<T> {
    install();
    const outer = clock.getStore();
    const go = async () => {
      const moment = outer?.limit === undefined ? wanted : outer.limit === null ? new Date(realNow() + restingShift()) : wanted < outer.limit ? wanted : outer.limit;
      const shift = moment.getTime() - realNow();
      await setShift(shift);
      try { return await clock.run({ shift }, work); } finally { await setShift(outer?.shift ?? restingShift()); }
    };
    if (outer) return go();
    const mine = this.turn.then(go, go);
    this.turn = mine.catch(() => {});
    return mine;
  }
  /** Everything planned for later than `limit` happens at `limit`; without one, at this very moment. For work that continues day by day. */
  until<T>(limit: Date | null, work: () => Promise<T>): Promise<T> {
    install();
    return clock.run({ shift: restingShift(), limit }, work);
  }
}
/** Whether a moment has passed, or may be treated so because it is brought forward. */
export const reached = (moment: Date) => clock.getStore()?.limit !== undefined || moment.getTime() <= Date.now();
