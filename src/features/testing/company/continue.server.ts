import "server-only";
import { addActivity, type Book } from "./book";
import { addDays, at, isWorkingDay, weekday } from "./calendar";
import { loadBook, saveBook } from "./connector.server";
import { simulateDay } from "./daily.server";
import { turnMonth } from "./foundation.server";
import { partyMonth, partySeason } from "./party.server";
import { automaticTasks, continueMonth, continueSeason, recovery, recoveryWeek } from "./plans.server";
import { random } from "./random";
import { refused, type World } from "./world.server";

export interface TaskResult { full: number; other: number; skipped: string[] }
export interface Task { name: string; run: (world: World) => Promise<Partial<TaskResult> | void> }
const vouchersPerDay = (day: string) => 7 + (weekday(day) % 3) * 2;
export const newEntries = (book: Book, world: World, day: string, count: number) => addActivity(book, world.company, day, count, random(`activity:${world.company.seed}:${day}:${book.next}`));

/**
 * What the dummy company does on one day after it was built, in parts that each fit into one request: on the first of
 * a month the new season's and month's plans, on the week days the Recovery weeks, and every day the business in Tally
 * and the officers' work. `finished` is when the company was built: plans changed since then are yours and stay.
 */
export function dayTasks(world: World, live: boolean, finished: Date): Task[] {
  const { t, people } = world, day = t.today, tasks: Task[] = [], date = +day.slice(8), limit = live ? null : at(day, "22:30");
  const during = (work: (w: World) => Promise<unknown>) => (w: World) => w.time.until(limit, async () => { await work(w); });
  /** One officer's plan that cannot go on, for example because you are working on it, does not hold up the others. */
  const forEach = (ids: string[], work: (w: World, id: string) => Promise<unknown>) => async (w: World) => {
    const skipped: string[] = [];
    await w.time.until(limit, async () => {
      for (const id of ids) try { await work(w, id); } catch (error) { if (!refused(error)) throw error; skipped.push(`${w.company.officers.concat(w.company.managers).find((u) => u.id === id)?.name ?? id}: ${error.message.trim().split("\n").at(-1)}`); }
    });
    return { skipped };
  };
  if (date === 1) {
    tasks.push({ name: "New month", run: (w) => turnMonth(w) });
    if (t.month === t.current.from) {
      for (let i = 0; i < people.length; i += 2) tasks.push({ name: "New season's plans", run: forEach(people.slice(i, i + 2), (w, id) => continueSeason(w, id, finished)) });
      tasks.push({ name: "New season's party planning", run: during(partySeason) });
    }
    tasks.push({ name: "Planning tasks", run: during((w) => automaticTasks(w, day)) });
    for (let i = 0; i < people.length; i += 4) tasks.push({ name: "New month's plans", run: forEach(people.slice(i, i + 4), (w, id) => continueMonth(w, id, finished)) });
    tasks.push({ name: "New month's Recovery plans", run: during(async (w) => recovery(w, await loadBook(), t.month)) });
    tasks.push({ name: "New month's party appointments", run: during((w) => partyMonth(w, t.month)) });
  }
  const week = [4, 8, 15, 22].indexOf(date);
  if (week >= 0) tasks.push({ name: "Recovery week", run: during((w) => recoveryWeek(w, t.month, week)) });
  const late = [6, 10, 17, 24].indexOf(date);
  if (late >= 0) tasks.push({ name: "Recovery week, latecomers", run: during((w) => recoveryWeek(w, t.month, late, day)) });
  tasks.push({ name: "Daily work", run: async (w) => {
    const book = await loadBook();
    if (isWorkingDay(day)) { newEntries(book, w, day, vouchersPerDay(day)); await saveBook(book); }
    return simulateDay(w, book, day, { live });
  } });
  return tasks;
}
export const daysBetween = (from: string, to: string) => Math.max(0, Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000));
export const dayAfter = (day: string) => addDays(day, 1);
