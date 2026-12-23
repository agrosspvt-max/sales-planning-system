import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Role } from "@prisma/client";
import { ApiError } from "@/lib/api-error";
import { testLoader } from "@/features/dealer-tags/test-loader";
import { assertMayExport, mayExport, type AdminModule, type PermissionIdentity } from "./permissions";
import { PermissionContext, useCanExport } from "./permission-ui";

/** Sales Officers and Regional Managers have no export anywhere; administrators keep exactly what they had. */
const officer = { role: Role.SALES_OFFICER }, manager = { role: Role.REGIONAL_MANAGER }, owner = { role: Role.SUPER_ADMIN };
const custom = (permissions: PermissionIdentity["permissions"]): PermissionIdentity => ({ role: Role.CUSTOM_ADMIN, permissions });
const refused = (e: unknown) => e instanceof ApiError && e.status === 403;

for (const who of [officer, manager]) { assert.equal(mayExport(who), false); assert.throws(() => assertMayExport(who), refused); }
for (const who of [owner, custom({})]) { assert.equal(mayExport(who), true); assertMayExport(who); }

// The buttons.
function Probe({ module }: { module?: AdminModule }) { return <>{useCanExport(module) ? "yes" : "no"}</>; }
const shown = (identity: PermissionIdentity, module?: AdminModule) => renderToStaticMarkup(<PermissionContext.Provider value={identity}><Probe module={module} /></PermissionContext.Provider>) === "yes";
for (const who of [officer, manager]) { assert.equal(shown(who), false); assert.equal(shown(who, "reports"), false); }
assert.ok(shown(owner) && shown(owner, "reports"));
assert.equal(shown(custom({ reports: ["read", "export"] }), "reports"), true);
assert.equal(shown(custom({ reports: ["read"] }), "reports"), false, "an administrative account without the export grant still has no button");
assert.equal(shown(custom({ schemePlanning: ["read"] })), true, "Scheme Follow-up has no separate export grant");
const page = (path: string) => readFileSync(path, "utf8");
assert.ok(page("src/features/reports/reports-page.tsx").includes('const canExport = useCanExport("reports");'));
assert.ok(page("src/features/reports/last-payment-report-page.tsx").includes('const canExport = useCanExport("reports");'));
const scheme = page("src/features/schemes/scheme-follow-up-view.tsx");
assert.ok(scheme.includes("const canExport = useCanExport();") && scheme.indexOf("{canExport && (") > 0 && scheme.indexOf("{canExport && (") < scheme.indexOf("<a href={exportHref}>"));
assert.ok(page("src/features/planning/group-plan-page.tsx").includes("canExport={access.isAdmin}"), "Territory Plan export stays administrator-only");

// The links themselves: the refusal comes before any data is read.
async function routes() {
  let reads = 0;
  const service = new Proxy({}, { get: (_t, key) => key === "__esModule" ? true : key === "then" ? undefined : () => { reads++; throw new Error("data read"); } });
  let ctx: PermissionIdentity = officer;
  const http = {
    ApiError, requireAuth: async () => ctx,
    handle: async (run: () => Promise<unknown>) => { try { return await run(); } catch (e) { return { status: e instanceof ApiError ? e.status : 500 }; } },
  };
  const load = testLoader({
    "@/lib/http": http, "@/lib/api-error": { ApiError },
    "next/server": { NextResponse: class { status: number; constructor(_b: unknown, init?: { status?: number }) { this.status = init?.status ?? 200; } static json(_b: unknown, init?: { status?: number }) { return { status: init?.status ?? 200 }; } } },
    "@/features/reports/service.server": service, "@/features/reports/last-payment-report.server": service, "@/features/reports/billing-exception.server": service,
    "@/features/schemes/scheme-follow-up.server": service, "@/features/sales-upload/alias.server": service, "@/lib/export/report-xlsx": service,
  });
  const quiet = console.error; console.error = () => {};
  try {
    for (const path of ["reports/export", "reports/last-payment/export", "reports/last-payment/billing-exceptions/export", "scheme-follow-up/export", "dealer-alias/sample"]) {
      const { GET } = load<{ GET: (req: unknown) => Promise<{ status: number }> }>(`src/app/api/${path}/route.ts`);
      const call = () => GET({ nextUrl: { searchParams: new URLSearchParams() } });
      for (const who of [officer, manager]) { ctx = who; reads = 0; assert.equal((await call()).status, 403, `${path} ${who.role}`); assert.equal(reads, 0, `${path}: nothing read`); }
      ctx = owner; assert.notEqual((await call()).status, 403, `${path}: an administrator gets past the check`); assert.ok(reads > 0);
    }
  } finally { console.error = quiet; }

  // Every route that sends a spreadsheet is refused to officers and managers — here, or in the administrator-only service it calls.
  const inService: Record<string, [file: string, fn: string, guard: RegExp]> = {
    "cn-requests/export": ["src/features/cn-requests/service.server.ts", "listCnRequestsForExport", /!isAdministrativeRole\(ctx\.role\)\) throw new ApiError\(403/],
    "planning/season-plans/export": ["src/features/planning/seasonal-export.server.ts", "exportSeasonalPlans", /assertSeasonalExportAllowed\(ctx\)/],
    "dealer-alias/export-missing": ["src/features/sales-upload/alias.server.ts", "exportMissingAliases", /assertAdmin\(ctx\)/],
    "groups/[groupId]/catalogue/excel": ["src/features/users/catalogue.server.ts", "buildCatalogueWorkbook", /assertAdmin\(ctx\)/],
    "groups/[groupId]/districts": ["src/features/users/district-master.server.ts", "buildDistrictWorkbook", /assertDistrictAdmin\(ctx, "read"\)/],
  };
  let found = 0;
  for (const entry of readdirSync("src/app/api", { recursive: true }) as string[]) {
    if (!entry.endsWith("route.ts")) continue;
    const source = page(`src/app/api/${entry}`), name = entry.replace(/\/route\.ts$/, "");
    if (!/Content-Disposition/.test(source) || /^cn-re(quests|views)\/\[id\]\//.test(name)) continue; // a CN request's own attached document is not an export
    // Requested exception (Dealers & Ledgers): a Sales Officer or Regional Manager shares the statement of a dealer they currently own with that
    // dealer. Administrative accounts still need the export grant.
    if (name === "dealer-ledger/dealers/[dealerId]/pdf") {
      assert.ok(page("src/features/ledger/view.server.ts").includes('assertAdminPermission(ctx, "dealerLedger", "export")'), "administrative accounts need the export grant");
      assert.ok(page("src/features/ledger/service.server.ts").includes("await assertDealerAccess(ctx, dealerId)"), "every statement is scoped to the caller's own dealers");
      continue;
    }
    found++;
    if (source.includes("assertMayExport(")) continue;
    const known = inService[name];
    assert.ok(known, `${name} sends a file but has no administrator-only check`);
    const service = page(known[0]), start = service.indexOf(`export async function ${known[1]}(`);
    assert.ok(start >= 0 && known[2].test(service.slice(start, start + 700)), `${name}: ${known[1]} is administrator-only`);
  }
  assert.equal(found, 10);
}
void routes().then(() => console.log("export-admin-only: ok"));
