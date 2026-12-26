/**
 * Which season the testing site opens on (pure): the one that contains today, then the ones before it, newest first,
 * then the ones to come. All of them stay selectable. Production keeps its own order.
 */
export function currentFirst<T extends { year: number; startYear?: number | null; startMonth?: number | null }>(seasons: T[], today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" })): T[] {
  const start = (s: T) => (s.startYear ?? s.year) * 12 + (s.startMonth ?? 1), now = +today.slice(0, 4) * 12 + +today.slice(5, 7);
  return [...seasons].sort((a, b) => {
    const x = start(a), y = start(b);
    if ((x <= now) !== (y <= now)) return x <= now ? -1 : 1;
    return x <= now ? y - x : x - y;
  });
}
