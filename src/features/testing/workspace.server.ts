import "server-only";
import { randomBytes } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { ApiError } from "@/lib/api-error";
import { assertTestingWorkspace, TESTING_KEY } from "./access.server";
import { addActivity, type Book } from "./company/book";
import { addDays, isWorkingDay, weekday } from "./company/calendar";
import { loadBook, saveBook, syncTally, today } from "./company/connector.server";
import { simulateDay } from "./company/daily.server";
import { random } from "./company/random";
import { buildSteps } from "./company/steps.server";
import { loadWorld } from "./company/world.server";

/** The original dataset always comes from this word; fresh data from a new one. */
const DEFAULT_SEED = "default";
const GENERATION = `${TESTING_KEY}generation`, LAST_DAY = `${TESTING_KEY}activity.last`, AUTO = `${TESTING_KEY}activity.auto`, BUSY = `${TESTING_KEY}busy`;
const BUSY_MS = 6 * 60_000;
export interface Generation { seed: string; today: string; step: number; total: number; name: string; status: "RUNNING" | "DONE" | "FAILED"; error?: string; startedAt: string; finishedAt?: string }

const read = async (key: string) => (await prisma.systemSetting.findUnique({ where: { key }, select: { value: true } }))?.value ?? null;
const write = (key: string, value: string) => prisma.systemSetting.upsert({ where: { key }, update: { value }, create: { key, value } });
const generation = async (): Promise<Generation | null> => JSON.parse((await read(GENERATION)) ?? "null") as Generation | null;

/** One testing operation at a time, for as long as a request can live. */
async function alone<T>(work: () => Promise<T>): Promise<T> {
  await assertTestingWorkspace();
  const mine = `${Date.now() + BUSY_MS}:${randomBytes(6).toString("hex")}`;
  const taken = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('testing-operation'))`;
    const now = await tx.systemSetting.findUnique({ where: { key: BUSY }, select: { value: true } });
    if (now && +now.value.split(":")[0]! > Date.now()) return false;
    await tx.systemSetting.upsert({ where: { key: BUSY }, update: { value: mine }, create: { key: BUSY, value: mine } });
    return true;
  });
  if (!taken) throw new ApiError(409, "Another testing operation is still running. Wait for it to finish.");
  try { return await work(); } finally { await prisma.systemSetting.deleteMany({ where: { key: BUSY, value: mine } }); }
}
async function ready(): Promise<Generation> {
  const made = await generation();
  if (made?.status !== "DONE") throw new ApiError(409, "Build the dummy company first.");
  return made;
}

export async function workspaceStatus() {
  await assertTestingWorkspace();
  const made = await generation(), auto = (await read(AUTO)) !== "off", busy = await read(BUSY);
  const [dealers, officers, last, officerList] = await Promise.all([
    prisma.dealer.count({ where: { deletedAt: null } }), prisma.user.count({ where: { role: "SALES_OFFICER", deletedAt: null } }), read(LAST_DAY),
    prisma.user.findMany({ where: { id: { startsWith: "so" }, role: "SALES_OFFICER", isActive: true }, select: { id: true, name: true, group: { select: { name: true } } }, orderBy: { id: "asc" } }),
  ]);
  return { generation: made, automatic: auto, busy: !!busy && +busy.split(":")[0]! > Date.now(), dealers, officers, lastDay: last, today: today(), people: officerList.map((o) => ({ id: o.id, name: o.name, state: o.group?.name ?? null })) };
}

/** Marks the start of a new build. The browser then asks for one step at a time, so no request runs too long. */
export function startGeneration(kind: "DEFAULT" | "FRESH") {
  return alone(async () => {
    const day = today(), next: Generation = { seed: kind === "DEFAULT" ? DEFAULT_SEED : randomBytes(4).toString("hex"), today: day, step: 0, total: buildSteps(day).length, name: "", status: "RUNNING", startedAt: new Date().toISOString() };
    await write(GENERATION, JSON.stringify(next));
    return next;
  });
}
export function runNextStep(expected: number) {
  return alone(async () => {
    const now = await generation();
    if (now?.status !== "RUNNING" || now.step !== expected) return now; // already done by another tab
    const step = buildSteps(now.today)[now.step];
    let next: Generation;
    try {
      if (!step) throw new Error("This build belongs to an older version of the site.");
      const world = await loadWorld(now.seed, now.today);
      await step.run(world);
      await world.time.apply(prisma);
      const done = now.step + 1 >= now.total;
      next = { ...now, step: now.step + 1, name: step.name, ...(done ? { status: "DONE", finishedAt: new Date().toISOString() } : {}) };
      if (done) await write(LAST_DAY, now.today);
    } catch (error) {
      console.error("[testing] build step failed", step?.name, error);
      // A half-finished step cannot be repeated safely, so the build starts again from an empty database.
      next = { ...now, status: "FAILED", name: step?.name ?? "", error: error instanceof Error ? error.message.trim().split("\n").at(-1)! : "Unknown error" };
    }
    await write(GENERATION, JSON.stringify(next));
    return next;
  });
}

const vouchersPerDay = (day: string) => 7 + (weekday(day) % 3) * 2;
const activity = (book: Book, made: Generation, world: Awaited<ReturnType<typeof loadWorld>>, day: string, count: number) => addActivity(book, world.company, day, count, random(`activity:${made.seed}:${day}:${book.next}`));
async function refresh(book: Book, world: Awaited<ReturnType<typeof loadWorld>>, from: string) {
  const months: string[] = [];
  for (let m = from.slice(0, 7); m <= world.t.month; m = addDays(`${m}-28`, 5).slice(0, 7)) if (m >= world.t.yearStart.slice(0, 7)) months.push(m);
  const result = await syncTally(book, { admin: world.admin, yearStart: world.t.yearStart, months, balances: true });
  if (result.problems.length) throw new ApiError(502, `The simulated Tally figures were not accepted: ${result.problems.join("; ")}`);
  return result;
}

/** Days since the last simulated one: business in Tally and the officers' work, at most a week in one go. */
async function catchUp(until: string) {
  const made = await ready(), now = today(), world = await loadWorld(made.seed, now), last = (await read(LAST_DAY)) ?? made.today;
  const days: string[] = [];
  for (let d = addDays(last, 1); d <= until && days.length < 7; d = addDays(d, 1)) days.push(d);
  if (!days.length) return { days: 0, full: 0, other: 0, skipped: [] as string[], remaining: 0 };
  const book = await loadBook();
  for (const day of days.filter(isWorkingDay)) activity(book, made, world, day, vouchersPerDay(day));
  await saveBook(book);
  let full = 0, other = 0;
  const skipped: string[] = [];
  for (const day of days) {
    const result = await simulateDay(world, book, day, { live: day === now });
    await world.time.apply(prisma);
    await write(LAST_DAY, day);
    full += result.full; other += result.other; skipped.push(...result.skipped);
  }
  await refresh(book, world, days[0]!);
  const remaining = Math.max(0, Math.round((Date.parse(until) - Date.parse(days.at(-1)!)) / 86_400_000));
  return { days: days.length, full, other, skipped, remaining };
}

/** "Simulate Daily Activity": every missed day up to today, or today's work of the chosen officers only. */
export function simulateDaily(officerIds: string[] | null) {
  return alone(async () => {
    if (!officerIds) return catchUp(today());
    const made = await ready(), world = await loadWorld(made.seed, today()), chosen = officerIds.filter((id) => world.officers.includes(id));
    if (!chosen.length) throw new ApiError(422, "Choose at least one Sales Officer.");
    const book = await loadBook(), result = await simulateDay(world, book, today(), { live: true, only: chosen });
    await world.time.apply(prisma);
    return { days: 1, full: result.full, other: 0, skipped: result.skipped, remaining: 0 };
  });
}

/** "Simulate Tally Activity": new vouchers dated today, a few changes to earlier ones, then a refresh as from the office. */
export function simulateTally(count: number) {
  return alone(async () => {
    const made = await ready(), world = await loadWorld(made.seed, today()), book = await loadBook();
    const change = activity(book, made, world, today(), count);
    await saveBook(book);
    const result = await refresh(book, world, today());
    return { ...change, refreshed: result.sales + result.daybook + result.outstanding + result.ledgers };
  });
}
/** A refresh whose first attempt fails, to see how the app shows and recovers from it. */
export function simulateFailedRefresh() {
  return alone(async () => {
    const made = await ready(), world = await loadWorld(made.seed, today());
    return syncTally(await loadBook(), { admin: world.admin, yearStart: world.t.yearStart, months: [world.t.month], failFirst: [world.t.month] });
  });
}
export async function setAutomatic(on: boolean) {
  await assertTestingWorkspace();
  await write(AUTO, on ? "on" : "off");
}
/** Called by the testing site's own daily schedule, for the days up to yesterday. */
export async function dailySchedule() {
  await assertTestingWorkspace();
  if ((await read(AUTO)) === "off" || (await generation())?.status !== "DONE") return null;
  return alone(() => catchUp(addDays(today(), -1)));
}
