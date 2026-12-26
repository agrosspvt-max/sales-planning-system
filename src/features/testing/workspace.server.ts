import "server-only";
import { randomBytes } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { ApiError } from "@/lib/api-error";
import { assertTestingWorkspace, OWNER_ID, switchHistory, TESTING_KEY } from "./access.server";
import { putRight, runScenario, troubleText, type Change, type Scenario } from "./company/book";
import { addDays } from "./company/calendar";
import { BOOK_KEY, connectorNeeded, loadBook, OFFICE_KEY, officeCondition, requestEverything, saveBook, serveAll, signOfLife, today, type Condition, type Served } from "./company/connector.server";
import { dayAfter, daysBetween, dayTasks, newEntries, type TaskResult } from "./company/continue.server";
import { simulateDay } from "./company/daily.server";
import { random } from "./company/random";
import { buildSteps } from "./company/steps.server";
import { loadWorld, type World } from "./company/world.server";
import { leftovers, operate, putSettings, running, type Operation } from "./simulator.server";

/** The original dataset always comes from this word; fresh data from a new one. */
const DEFAULT_SEED = "default";
const GENERATION = `${TESTING_KEY}generation`, LAST_DAY = `${TESTING_KEY}activity.last`, DAY_STEP = `${TESTING_KEY}activity.step`, AUTO = `${TESTING_KEY}activity.auto`;
/** The oldest month with entries the simulated connector has not been asked to read yet. */
const UNREAD = `${TESTING_KEY}tally.unread`;
/** Stops taking up new work well before a request has to end. */
const BUDGET_MS = 180_000;
export interface Generation { seed: string; today: string; step: number; total: number; name: string; status: "RUNNING" | "DONE"; startedAt: string; finishedAt?: string; /** The last attempt at this step failed; nothing of it was kept. */ error?: string; tries?: number }

const read = async (key: string) => (await prisma.systemSetting.findUnique({ where: { key }, select: { value: true } }))?.value || null;
const generation = async (): Promise<Generation | null> => JSON.parse((await read(GENERATION)) ?? "null") as Generation | null;
const lastLine = (error: unknown) => (error instanceof Error ? error.message.trim().split("\n").at(-1)! : "Unknown error");
async function ready(): Promise<Generation> {
  const made = await generation();
  if (made?.status !== "DONE") throw new ApiError(409, "Build the dummy company first.");
  return made;
}

export async function workspaceStatus() {
  await assertTestingWorkspace();
  const made = await generation(), done = made?.status === "DONE";
  const [dealers, officers, last, officerList, now, auto, condition, history, book] = await Promise.all([
    prisma.dealer.count({ where: { deletedAt: null } }), prisma.user.count({ where: { role: "SALES_OFFICER", deletedAt: null } }), read(LAST_DAY),
    prisma.user.findMany({ where: { id: { startsWith: "so" }, role: "SALES_OFFICER", isActive: true }, select: { id: true, name: true, group: { select: { name: true } } }, orderBy: { id: "asc" } }),
    running(), read(AUTO), officeCondition(), switchHistory(), done ? read(BOOK_KEY) : null,
  ]);
  const troubles = book ? (await loadBook()) : null;
  return {
    generation: made, automatic: auto !== "off", running: now.kind, dealers, officers, lastDay: last, today: today(),
    people: officerList.map((o) => ({ id: o.id, name: o.name, state: o.group?.name ?? null })), condition, history,
    troubles: troubles?.troubles.map((x) => ({ id: x.id, kind: x.kind, text: troubleText(troubles, x) })) ?? [],
  };
}

/** Marks the start of a new build. The browser then asks for one step at a time, so no request runs too long. */
export function startGeneration(kind: "DEFAULT" | "FRESH", confirmed: boolean) {
  return operate("BUILD", async (op) => {
    if (!confirmed && (await prisma.dealer.count())) throw new ApiError(422, "Type RESET to confirm: everything in this testing copy will be deleted.");
    const day = today(), next: Generation = { seed: kind === "DEFAULT" ? DEFAULT_SEED : randomBytes(4).toString("hex"), today: day, step: 0, total: buildSteps(day).length, name: "", status: "RUNNING", startedAt: new Date().toISOString() };
    // From here to the last step nobody else can change anything: they would be working on a company that is about to go.
    await op.unit(async () => {}, () => ({ [GENERATION]: JSON.stringify(next) }), { building: true });
    return next;
  }, 40_000);
}
/** Does one step. A step that fails or is cut off leaves nothing behind and is simply done again. */
export function runNextStep(expected: number) {
  return operate("BUILD", async (op) => {
    const now = await generation();
    if (now?.status !== "RUNNING" || now.step !== expected) return now; // already done by another tab
    const steps = buildSteps(now.today), step = steps[now.step];
    if (!step || steps.length !== now.total) throw new ApiError(409, "This build was begun by an older version of the site. Start it again.");
    const done = now.step + 1 >= now.total;
    const next: Generation = { ...now, step: now.step + 1, name: step.name, error: undefined, tries: undefined, ...(done ? { status: "DONE", finishedAt: new Date().toISOString() } : {}) };
    const saved = { [GENERATION]: JSON.stringify(next), ...(done ? { [LAST_DAY]: now.today } : {}) };
    try {
      if (step.empties) await op.whole(() => step.empties!(saved));
      else { const world = await loadWorld(now.seed, now.today); await op.unit(() => step.run(world), () => saved, { building: !done }); }
      return next;
    } catch (error) {
      console.error("[testing] build step failed", step.name, error);
      const failed: Generation = { ...now, error: `“${step.name}”: ${lastLine(error)}`, tries: (now.tries ?? 0) + 1 };
      await putSettings(prisma, { [GENERATION]: JSON.stringify(failed) }).catch(() => {}); // the database itself may be the trouble
      return failed;
    }
  }, 40_000);
}

/** The simulated connector looks in: it answers what is waiting or due, for a limited time. The rest stays queued. */
async function connector(op: Operation, made: Generation, budget: number): Promise<Served[]> {
  const condition = await officeCondition(), world = await loadWorld(made.seed, today()), unread = await read(UNREAD);
  if (unread) await op.unit(() => requestEverything(world.admin, [unread, world.t.bookStart.slice(0, 7)].sort().at(-1)!, world.t.month), () => ({ [UNREAD]: "" }));
  if (condition === "OFFLINE") return [];
  const until = op.elapsed() + budget;
  return serveAll({ adminId: OWNER_ID, yearStart: world.t.yearStart, book: await loadBook(), condition, each: (work) => op.unit(work), enough: () => op.elapsed() > until });
}
const oldest = async (month: string) => ({ [UNREAD]: [(await read(UNREAD)) ?? month, month].sort()[0]! });

/** Every open page of the testing site asks now and then, as the office connector does. Does nothing when nothing is due. */
export async function connectorTurn(): Promise<{ state: "NONE" | "OFFLINE" | "IDLE" | "BUSY" | "RAN"; served?: Served[] }> {
  await assertTestingWorkspace();
  const made = await generation();
  if (made?.status !== "DONE") return { state: "NONE" };
  const condition = await officeCondition();
  if (condition !== "OFFLINE") await signOfLife();
  const waiting = (await leftovers()) || !!(await read(UNREAD)) || (condition !== "OFFLINE" && (await connectorNeeded()));
  if (!waiting) return { state: condition === "OFFLINE" ? "OFFLINE" : "IDLE" };
  try { return { state: "RAN", served: await operate("CONNECTOR", (op) => connector(op, made, 25_000)) }; } catch (error) {
    if (error instanceof ApiError && error.status === 409) return { state: "BUSY" };
    throw error;
  }
}

/** The days since the last simulated one, each part saved as it is finished, until time runs out. The caller asks again for the rest. */
async function catchUp(op: Operation, until: string) {
  const made = await ready(), now = today(), out = { days: 0, full: 0, other: 0, skipped: [] as string[], remaining: 0 };
  for (;;) {
    const last = (await read(LAST_DAY)) ?? made.today, day = dayAfter(last);
    out.remaining = daysBetween(last, until);
    if (day > until) return out;
    const [begun, done] = ((await read(DAY_STEP)) ?? "|").split("|");
    for (let k = begun === day ? +done! : 0; ; k++) {
      if (op.elapsed() > BUDGET_MS) return out;
      const world = await loadWorld(made.seed, day), tasks = dayTasks(world, day === now, new Date(made.finishedAt ?? made.startedAt)), task = tasks[k];
      if (!task) break;
      const unread = await oldest(day.slice(0, 7)), end = k + 1 >= tasks.length;
      const saved = () => ({ ...unread, ...(end ? { [LAST_DAY]: day, [DAY_STEP]: "" } : { [DAY_STEP]: `${day}|${k + 1}` }) }), attempt = () => op.unit(() => task.run(world), saved);
      // A part that cannot be done, because of something you changed for example, is left out after a second try; it must not stop the days after it.
      const result = await attempt().catch(attempt).catch((error: unknown) => {
        // The database could not be reached: nothing is left out, the next run takes this part up again.
        if (/^(P1\d{3}|P2024)$/.test(String((error as { code?: string }).code ?? (error as { errorCode?: string }).errorCode ?? ""))) throw error;
        console.error("[testing] daily activity", day, task.name, error);
        return op.unit(async () => ({ skipped: [`${task.name}: ${lastLine(error)}`] }) as Partial<TaskResult>, saved);
      });
      out.full += result?.full ?? 0; out.other += result?.other ?? 0; out.skipped.push(...(result?.skipped ?? []));
      if (end) { out.days++; break; }
    }
  }
}

/** "Simulate Daily Activity": every missed day up to today, or today's work of the chosen officers only. */
export function simulateDaily(officerIds: string[] | null) {
  return operate("DAILY", async (op) => {
    if (!officerIds) { const out = await catchUp(op, today()); await connector(op, await ready(), 40_000); return out; }
    const made = await ready(), world = await loadWorld(made.seed, today()), chosen = officerIds.filter((id) => world.officers.includes(id));
    if (!chosen.length) throw new ApiError(422, "Choose at least one Sales Officer.");
    const book = await loadBook(), result = await op.unit(() => simulateDay(world, book, today(), { live: true, only: chosen }));
    return { days: 1, full: result.full, other: 0, skipped: result.skipped, remaining: 0 };
  }, 40_000);
}

/** Something new in Tally, saved once however often the same request arrives, and then read in by the connector. */
function inTally(request: string, change: (book: Awaited<ReturnType<typeof loadBook>>, world: World) => { change: Change; from?: string }) {
  return operate("TALLY", async (op) => {
    const made = await ready(), world = await loadWorld(made.seed, today()), book = await loadBook();
    let result: Change = { added: 0, edited: 0, cancelled: 0, deleted: 0, note: "" };
    if (!book.done.includes(request)) {
      const did = change(book, world);
      result = did.change;
      if (did.from) {
        book.done = [...book.done, request].slice(-20);
        const unread = await oldest(did.from.slice(0, 7));
        await op.unit(() => saveBook(book), () => unread);
      }
    }
    return { ...result, served: await connector(op, made, 120_000), condition: await officeCondition() };
  }, 40_000);
}
/** New vouchers dated today and a few changes to earlier ones. */
export const simulateTally = (count: number, request: string) => inTally(request, (book, world) => ({ change: newEntries(book, world, today(), count), from: today() }));
export const simulateScenario = (scenario: Scenario, request: string) => inTally(request, (book, world) => {
  const change = runScenario(book, world.company, scenario, today(), random(`scenario:${scenario}:${book.next}:${book.troubles.length}:${request}`));
  if (!change.note) throw new ApiError(422, "No dealer or entry fits this at the moment. Add some new entries first.");
  // A change to an older entry needs that month read again; the return of goods and the others are dated today.
  return { change, from: today() };
});
export const correctInTally = (id: string, request: string) => inTally(request, (book) => {
  const x = book.troubles.find((t) => t.id === id), text = x && troubleText(book, x), day = putRight(book, id);
  return { change: { added: 0, edited: 0, cancelled: 0, deleted: 0, note: text ? `Put right: ${text}` : "" }, from: day ?? undefined };
});
/** How the simulated office behaves from now on, and one look of the connector straight away. */
export function setOffice(condition: Condition) {
  return operate("TALLY", async (op) => {
    const made = await ready(), world = await loadWorld(made.seed, today());
    await putSettings(prisma, { [OFFICE_KEY]: condition });
    if (condition !== "OFFLINE") await op.unit(() => requestEverything(world.admin, world.t.month, world.t.month));
    return { served: await connector(op, made, 120_000), condition };
  }, 40_000);
}
export async function setAutomatic(on: boolean) {
  await assertTestingWorkspace();
  await putSettings(prisma, { [AUTO]: on ? "on" : "off" });
}
/** Called by the testing site's own daily schedule: the days up to yesterday, and the connector. */
export async function dailySchedule() {
  await assertTestingWorkspace();
  const made = await generation();
  if (made?.status !== "DONE") return null;
  const automatic = (await read(AUTO)) !== "off";
  return operate("DAILY", async (op) => ({ ...(automatic ? await catchUp(op, addDays(today(), -1)) : {}), tally: (await connector(op, made, 40_000)).length }), 60_000);
}
