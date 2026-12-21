process.env.TZ = "UTC"; // the production server's zone
import assert from "node:assert/strict";
import { testLoader } from "@/features/dealer-tags/test-loader";
import { formatSchemeDate } from "@/lib/utils";

/** "Position as at" is a real day: never one that has not happened yet, and India's calendar day even while the server (UTC) is still on yesterday. */
const range = (week: number) => ({ startDay: week === 4 ? 22 : week * 7 - 6, endDay: week === 4 ? 31 : week * 7 });
const { resolveWindows } = testLoader({ "@/lib/prisma": { prisma: {} }, "@/features/recovery/service.server": { BUSINESS_WEEK_COUNT: 4, businessWeekDayRange: range } })<typeof import("./scheme-follow-up.server")>("src/features/schemes/scheme-follow-up.server.ts");
const at = (month: string, week: "all" | 1 | 2 | 3 | 4, now: string) => {
  const w = resolveWindows({ month, week } as Parameters<typeof resolveWindows>[0], new Date(now));
  return { position: formatSchemeDate(w.period.snapshotDate), due: formatSchemeDate(w.period.dueCutoff), paid: w.paidCutoff.toISOString().slice(0, 10) };
};
const noon = "2026-12-21T06:30:00Z";
assert.deepEqual(at("2026-12", "all", noon), { position: "21/12/2026", due: "21/12/2026", paid: "2026-12-31" }, "running month: today, not 31/12");
assert.equal(at("2026-11", "all", noon).position, "30/11/2026", "a finished month keeps its last day");
assert.equal(at("2026-12", 2, noon).position, "14/12/2026", "a finished week keeps its last day");
assert.equal(at("2026-12", 4, noon).position, "21/12/2026");
assert.equal(at("all", "all", noon).position, "21/12/2026");
assert.equal(at("all", "all", "2026-12-20T20:00:00Z").position, "21/12/2026", "1:30 am in India is already the 21st");
console.log("scheme-follow-up-dates: ok");
