import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { testLoader, TestApiError } from "../dealer-tags/test-loader";

/** Territory Plan "Season Metrics" is admin-only: RM and Sales Officers always get the Approved Baseline. */
async function main() {
  // API: the real route, with the report service replaced by a recorder.
  const seen: { seasonMetrics?: string }[] = [];
  let role = "SUPER_ADMIN";
  const route = testLoader({
    "@/lib/prisma": { prisma: {} }, // the query parser imports the report service; no database is touched
    "@/lib/http": {
      ApiError: TestApiError,
      requireAuth: async () => ({ userId: "u", role, groupId: "mp" }),
      handle: async (fn: () => Promise<unknown>) => fn(),
      ok: (data: unknown) => data,
    },
    "@/features/planning/group-report.server": {
      getGroupReport: async (_ctx: unknown, _group: string, _season: string, filter: { seasonMetrics?: string }) => { seen.push(filter); return {}; },
    },
    "@/features/planning/group-report-transport": { encodeGroupReport: (r: unknown) => r },
  })<typeof import("@/app/api/planning/groups/[groupId]/product-plan/route")>("src/app/api/planning/groups/[groupId]/product-plan/route.ts");
  const call = async (asRole: string) => {
    role = asRole;
    await route.GET({ nextUrl: { searchParams: new URLSearchParams("seasonId=s&seasonMetrics=filters") } } as never, { params: Promise.resolve({ groupId: "mp" }) });
    return seen.at(-1)!.seasonMetrics;
  };
  assert.equal(await call("SUPER_ADMIN"), "filters", "an admin keeps the Season Metrics choice");
  assert.equal(await call("REGIONAL_MANAGER"), "approved", "a Regional Manager always gets the Approved Baseline");
  assert.equal(await call("SALES_OFFICER"), "approved", "a Sales Officer always gets the Approved Baseline");
  console.log("  ok  API ignores Season Metrics for Regional Managers and Sales Officers");

  // UI: the control renders only for admins, and the page passes the admin flag through.
  const page = readFileSync("src/features/planning/group-plan-page.tsx", "utf8");
  assert.ok(page.includes('{canChooseSeasonMetrics && !dealerView && !dealerPlanView && <label className="block space-y-1 text-sm"><span>{t("territory.filter.seasonMetrics")}'),
    "the Season Metrics control is gated on canChooseSeasonMetrics");
  assert.ok(page.includes("canChooseSeasonMetrics={access.isAdmin}"), "only administrators get the control");
  console.log("  ok  More Filters shows Season Metrics to administrators only");

  console.log("\nTerritory Plan Season Metrics access: 2 checks passed");
}

main().catch((error) => { console.error(error); process.exit(1); });
