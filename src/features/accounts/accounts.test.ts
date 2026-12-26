import { accountBadgeLabel, accountSnapshotName } from "./identity";
import { DEFAULT_LABELS } from "@/features/labels/labels";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { Role } from "@prisma/client";
import { testLoader } from "@/features/dealer-tags/test-loader";
import { ADMIN_MODULES, hasAdminPermission, mayEnterPage, moduleForPage, isAdministrativeRole, accountLandingPage, type AdminPermissions } from "./permissions";
import { assertApiAccess, apiPermission } from "./route-permissions";
import { NAV_ITEMS, navForRole } from "@/features/navigation/nav";
import { can, ROLE_LABELS } from "@/lib/rbac";
import { ApiError } from "@/lib/api-error";

const custom = (permissions: AdminPermissions = {}) => ({ role: Role.CUSTOM_ADMIN, permissions, designation: "Super Admin" });
const deny = (fn: () => unknown) => assert.throws(fn, e => (e as { status: number }).status === 403);
async function main() {
  assert.equal(accountLandingPage(Role.CUSTOM_ADMIN), "/account");
  for (const role of [Role.SUPER_ADMIN, Role.SALES_OFFICER, Role.REGIONAL_MANAGER]) assert.equal(accountLandingPage(role), "/dashboard");
  assert.equal(hasAdminPermission(custom(), "cnRequests", "approve"), false, "Designation never grants authority");
  assert.equal(hasAdminPermission(custom({ cnRequests: ["approve"] }), "cnRequests", "approve"), false, "Action without module access is denied");
  const viewer = custom({ cnRequests: ["read"] });
  assertApiAccess(viewer, "/api/cn-requests", "GET");
  assertApiAccess(viewer, "/api/%63n-requests", "GET");
  deny(() => assertApiAccess(viewer, "/api/%61ccounts", "GET"));
  deny(() => assertApiAccess(custom({ products: ["read", "create"] }), "/api/resources/products/id/status", "POST"));
  assertApiAccess(custom({ products: ["read", "delete"] }), "/api/resources/products/id/status", "POST");
  assert.equal(can(Role.CUSTOM_ADMIN, "announcements", "create", { announcementMaster: ["read", "create"] }), true);
  deny(() => assertApiAccess(viewer, "/api/cn-requests/1/act", "POST"));
  deny(() => assertApiAccess(viewer, "/api/cn-requests/1/verify", "POST"));
  deny(() => assertApiAccess(custom({ dailyWork: ["read"] }), "/api/daily-work/review", "POST"));
  assertApiAccess(custom({ reports: ["read"] }), "/api/seasons", "GET");
  deny(() => assertApiAccess(custom({ reports: ["read"] }), "/api/seasons", "POST"));
  deny(() => assertApiAccess(custom({ reports: ["read"] }), "/api/seasons/fixture/months", "GET"));
  assert.equal(mayEnterPage(custom({ reports: ["read"] }), "/seasons"), false);
  assertApiAccess(custom({ salesPlanning: ["read"] }), "/api/import/dealers/options", "GET");
  deny(() => assertApiAccess(custom({ salesPlanning: ["read"] }), "/api/import/dealers/commit", "POST"));
  assertApiAccess(custom({ dealerTags: ["read"] }), "/api/dealer-tags", "GET");
  deny(() => assertApiAccess(custom({ dealerTags: ["read"] }), "/api/dealer-tags", "POST"));
  deny(() => assertApiAccess(viewer, "/api/sales-upload/commit", "POST"));
  deny(() => assertApiAccess(custom({ salesUpload: ["read", "analyze"] }), "/api/sales-upload/commit", "POST"));
  assertApiAccess(custom({ salesUpload: ["read", "import"] }), "/api/sales-upload/commit", "POST");
  deny(() => assertApiAccess(custom({ salesPlanning: ["read", "approve"] }), "/api/planning/season-plans/1/return", "POST"));
  assertApiAccess(custom({ salesPlanning: ["read", "return"] }), "/api/planning/season-plans/1/return", "POST");
  deny(() => assertApiAccess(custom({ users: ["read", "update"] }), "/api/resources/users/1", "PATCH"));
  deny(() => assertApiAccess(custom(Object.fromEntries(ADMIN_MODULES.map(m => [m.id, [...m.actions]]))), "/api/accounts", "POST"));
  deny(() => assertApiAccess(custom(), "/api/future-unclassified-module", "GET"));
  assert.equal(mayEnterPage(viewer, "/requests/cn"), true);
  assert.equal(mayEnterPage(viewer, "/planning/sales-upload"), false);
  assert.equal(mayEnterPage(viewer, "/account-management"), false);
  assert.equal(mayEnterPage(custom(), "/planning/create"), false);
  assert.equal(mayEnterPage(custom({ schemePlanning: ["read"] }), "/planning/create"), true);
  for (const m of ADMIN_MODULES) {
    assert.equal(mayEnterPage(custom({ [m.id]: ["read"] }), m.href), true, `Each module is independently grantable: ${m.href}`);
  }
  assert.equal(mayEnterPage(custom({ calendar: ["read"] }), "/planning/calendar"), true);
  assert.equal(mayEnterPage(custom({ salesPlanning: ["read"] }), "/planning/scheme"), false);
  assert.equal(mayEnterPage(custom({ productCatalogue: ["read"] }), "/groups/state/catalogue"), true);
  const nav = navForRole(Role.CUSTOM_ADMIN, true, viewer.permissions, true);
  assert.deepEqual(nav.map(n => n.href).sort(), ["/requests/cn", "/planning/approvals"].sort());
  assert.equal(navForRole(Role.SUPER_ADMIN, true, undefined, true).some(n => n.href === "/account-management"), true);
  assert.equal(navForRole(Role.SUPER_ADMIN).some(n => n.href === "/account-management"), false);
  assert.equal(navForRole(Role.CUSTOM_ADMIN, false, { calendar: ["read"] }).some(n => n.href === "/planning/calendar"), false);
  assert.equal(ROLE_LABELS[Role.CUSTOM_ADMIN], "Administrative Account");
  assert.equal(isAdministrativeRole(Role.CUSTOM_ADMIN), true);
  assert.equal(isAdministrativeRole(Role.REGIONAL_MANAGER), false);
  assert.equal(can(Role.SUPER_ADMIN, "users", "delete"), true);
  assert.equal(can(Role.REGIONAL_MANAGER, "users", "delete"), false);
  assert.equal(can(Role.SALES_OFFICER, "schemePlanning", "read"), true);
  assert.equal(can(Role.CUSTOM_ADMIN, "users", "update"), false);
  assert.equal(can(Role.CUSTOM_ADMIN, "users", "update", { users: ["read", "update"] }), true);
  for (const item of NAV_ITEMS.flatMap(i => i.children ?? [i])) {
    if (item.href === "/account-management" || item.href === "/account" || item.href === "/team-performance") continue;
    const all = custom(Object.fromEntries(ADMIN_MODULES.map(m => [m.id, [...m.actions]])));
    assert.equal(mayEnterPage(all, item.href), true, `Catalogue covers real navigation: ${item.href}`);
  }
  // ---- Permission catalogue vs the real sidebar (single source: ADMIN_MODULES drives the Account Management tree, the sidebar and the guards) ----
  // Drift guard: every sidebar leaf is either a delegatable module with exactly that page, or is deliberately NOT delegatable.
  const NON_DELEGATABLE: Record<string, string> = {
    "/account-management": "owner-only", "/account": "every user's own password page", "/team-performance": "RM-only role workflow",
    "/planning/create": "aggregate entry; shown when any planning module is granted",
    "/planning/sales-upload/history": "follows the Manual Sales Upload grant",
  };
  for (const item of NAV_ITEMS.flatMap((i) => i.children ?? [i])) {
    if (NON_DELEGATABLE[item.href]) continue;
    const entry = ADMIN_MODULES.find((m) => m.id === moduleForPage(item.href));
    assert.ok(entry && entry.href === item.href, `sidebar item "${item.label}" (${item.href}) has its OWN permission entry in Account Management`);
  }
  assert.equal(ADMIN_MODULES.some((m) => (m.href as string) === "/account-management" || (m.id as string) === "accountManagement"), false, "Account Management stays owner-only: never in the catalogue");
  const tallyPath = "/planning/tally";
  const tallyView = custom({ tallyConnection: ["read"] });
  const tallyRefresh = custom({ tallyConnection: ["read", "refresh"] });
  const salesOnly = custom({ salesPlanning: ["read"] });
  for (const [identity, allowed] of [[salesOnly, false], [custom(), false], [tallyView, true], [tallyRefresh, true]] as const) {
    assert.equal(mayEnterPage(identity, tallyPath), allowed);
    assert.equal(navForRole(identity.role, true, identity.permissions).some(item => item.href === tallyPath), allowed);
  }
  assert.equal(mayEnterPage(custom({ tallyConnection: ["refresh"] }), tallyPath), false);
  assert.equal(navForRole(Role.SUPER_ADMIN).some(item => item.href === tallyPath), true);
  for (const route of ["status", "issues", "sales-status", "daybook-sync", "dealer-audit", "missing-products",
    "daybook-bill-products", "daybook-sales-comparison", "recovery-diagnostic"]) {
    assertApiAccess(tallyView, "/api/tally/" + route, "GET");
    deny(() => assertApiAccess(salesOnly, "/api/tally/" + route, "GET"));
  }
  assertApiAccess(tallyView, "/api/tally/daybook-preview", "POST");
  for (const route of ["sales-refresh", "daybook-sync", "dealer-audit", "restart"]) {
    deny(() => assertApiAccess(tallyView, "/api/tally/" + route, "POST"));
    assertApiAccess(tallyRefresh, "/api/tally/" + route, "POST");
  }
  deny(() => assertApiAccess(tallyRefresh, "/api/tally/setup", "POST"));
  deny(() => assertApiAccess(tallyRefresh, "/api/tally/setup", "DELETE"));
  for (const route of ["agent", "sales-agent", "daybook-agent", "dealer-audit-agent", "refresh"]) {
    deny(() => assertApiAccess(tallyRefresh, "/api/tally/" + route, "POST"));
  }

  // Last Payment Report is a real permission entry with its meaningful actions, in the Insights group next to Reports.
  const lpr = ADMIN_MODULES.find((m) => m.id === "lastPaymentReport")!;
  assert.deepEqual([lpr.label, lpr.group, lpr.href, [...lpr.actions]], ["Last Payment Report", "Insights", "/reports/last-payment", ["read", "export", "create"]]);
  assert.equal(new Set(ADMIN_MODULES.map((m) => m.id)).size, ADMIN_MODULES.length, "module ids are unique");
  const ui = readFileSync("src/features/accounts/accounts-page.tsx", "utf8");
  assert.ok(ui.includes("ADMIN_MODULES.filter(m => m.group === group)") && ui.includes("setPermissions(Object.fromEntries(ADMIN_MODULES.map(m => [m.id, [...m.actions]])))") && ui.includes("onClick={() => setPermissions({})}"), "the permission tree, Select All and Clear All are all derived from ADMIN_MODULES");
  assert.ok(Object.keys(Object.fromEntries(ADMIN_MODULES.map((m) => [m.id, [...m.actions]]))).includes("lastPaymentReport"), "Select All includes it");
  assert.ok(!ADMIN_MODULES.filter((m) => m.actions.length === 1).some((m) => m.id === "lastPaymentReport") && ui.includes('m.actions.length === 1 && <span'), "view-only modules show 'View only'; Last Payment Report has a real Export action");
  // Sidebar ← permission: granting shows it, revoking hides it; Reports is independent in both directions.
  const lprNav = (permissions: AdminPermissions) => navForRole(Role.CUSTOM_ADMIN, true, permissions).some((n) => n.href === "/reports/last-payment");
  assert.equal(lprNav({ lastPaymentReport: ["read"] }), true, "granted → in the sidebar");
  assert.equal(lprNav({}), false, "revoked → hidden");
  assert.equal(lprNav({ reports: ["read", "export"] }), false, "Reports alone does not reveal Last Payment Report");
  assert.equal(navForRole(Role.CUSTOM_ADMIN, true, { lastPaymentReport: ["read"] }).some((n) => n.href === "/reports"), false, "…and Last Payment Report alone does not reveal Reports");
  // Route/API authorization ← permission (the sidebar is never the only guard).
  assert.equal(mayEnterPage(custom(), "/reports/last-payment"), false, "direct URL without permission is denied");
  assert.equal(mayEnterPage(custom({ reports: ["read", "export"] }), "/reports/last-payment"), false, "…even with Reports");
  assert.equal(mayEnterPage(custom({ lastPaymentReport: ["read"] }), "/reports/last-payment"), true, "direct URL with permission works");
  assert.equal(mayEnterPage(custom({ lastPaymentReport: ["read"] }), "/reports"), false);
  assert.deepEqual(apiPermission("/api/reports/last-payment", "GET"), ["lastPaymentReport", "read"]);
  assert.deepEqual(apiPermission("/api/reports/last-payment/export", "GET"), ["lastPaymentReport", "export"]);
  assert.deepEqual(apiPermission("/api/reports/export", "GET"), ["reports", "export"], "the general Reports export is unchanged");
  deny(() => assertApiAccess(custom({ reports: ["read", "export"] }), "/api/reports/last-payment", "GET"));
  deny(() => assertApiAccess(custom({ reports: ["read", "export"] }), "/api/reports/last-payment/export", "GET"));
  assertApiAccess(custom({ lastPaymentReport: ["read"] }), "/api/reports/last-payment", "GET");
  deny(() => assertApiAccess(custom({ lastPaymentReport: ["read"] }), "/api/reports/last-payment/export", "GET"));
  assertApiAccess(custom({ lastPaymentReport: ["read", "export"] }), "/api/reports/last-payment/export", "GET");
  // Who may record a Billing Exception: decided from role + stored permissions only (never designation / name).
  {
    const { canCreateBillingException } = await import("./permissions");
    const as = (role: Role, permissions?: AdminPermissions, extra: Record<string, unknown> = {}) => canCreateBillingException({ role, permissions, ...extra } as never);
    assert.equal(as(Role.SUPER_ADMIN), true);
    assert.equal(as(Role.CUSTOM_ADMIN, { lastPaymentReport: ["read", "create"] }), true);
    for (const perms of [{ lastPaymentReport: ["read"] }, { lastPaymentReport: ["read", "export"] }, { lastPaymentReport: ["create"] }, { reports: ["read", "export", "create"] }, {}] as AdminPermissions[]) assert.equal(as(Role.CUSTOM_ADMIN, perms), false, JSON.stringify(perms));
    assert.equal(as(Role.SALES_OFFICER, { lastPaymentReport: ["read", "create"] }, { designation: "Super Admin" }), false, "SO never");
    assert.equal(as(Role.REGIONAL_MANAGER, { lastPaymentReport: ["read", "create"] }), false, "RM never");
    assert.ok(readFileSync("src/features/accounts/accounts-page.tsx", "utf8").includes('"accounts.permission.create_billing_exception"') && DEFAULT_LABELS["accounts.permission.create_billing_exception"] === "Create Billing Exception", "Account Management labels the grant 'Create Billing Exception'");
  }
  // Billing Exception: recording one is its OWN grant (create); reading / exporting never allows it.
  assert.deepEqual(apiPermission("/api/reports/last-payment/billing-exceptions", "POST"), ["lastPaymentReport", "create"]);
  assert.deepEqual(apiPermission("/api/reports/last-payment/billing-exceptions", "GET"), ["lastPaymentReport", "read"]);
  assert.deepEqual(apiPermission("/api/reports/last-payment/billing-exceptions/abc", "GET"), ["lastPaymentReport", "read"]);
  assert.deepEqual(apiPermission("/api/reports/last-payment/billing-exceptions/export", "GET"), ["lastPaymentReport", "export"]);
  deny(() => assertApiAccess(custom({ lastPaymentReport: ["read", "export"] }), "/api/reports/last-payment/billing-exceptions", "POST"));
  deny(() => assertApiAccess(custom({ reports: ["read", "export", "create"] }), "/api/reports/last-payment/billing-exceptions", "POST"));
  assertApiAccess(custom({ lastPaymentReport: ["read", "create"] }), "/api/reports/last-payment/billing-exceptions", "POST");
  assertApiAccess(custom({ lastPaymentReport: ["read"] }), "/api/reports/last-payment/billing-exceptions", "GET");
  // Existing assignments are preserved verbatim (no auto-grant): an account that already has a set of permissions keeps exactly that set.
  const existing: AdminPermissions = { reports: ["read", "export"], cnRequests: ["read"] };
  assert.equal(hasAdminPermission(custom(existing), "lastPaymentReport"), false, "no silent elevation for existing accounts");
  assert.equal(hasAdminPermission(custom(existing), "reports", "export"), true);
  assert.equal(hasAdminPermission(custom(existing), "cnRequests", "read"), true);
  // Other roles are unaffected: SO / RM / Super Admin keep their role-based access to the page and the API.
  for (const role of [Role.SALES_OFFICER, Role.REGIONAL_MANAGER, Role.SUPER_ADMIN]) {
    assert.equal(mayEnterPage({ role }, "/reports/last-payment"), true, `${role} page`);
    assertApiAccess({ role }, "/api/reports/last-payment/export", "GET");
    assert.ok(navForRole(role).find(n => n.hub === "Reports")?.children?.some(n => n.href === "/reports/last-payment"));
  }
  // Every real endpoint/method is classified or explicitly closed to delegated accounts.
  let routes = 0;
  function scan(dir: string) {
    for (const d of readdirSync(dir, { withFileTypes: true })) {
      const f = `${dir}/${d.name}`;
      if (d.isDirectory()) { scan(f); continue; }
      if (d.name !== "route.ts") continue;
      const p = f.replace(/^src\/app/, "").replace(/\/route.ts$/, "").replace(/\[[^\]]+\]/g, "fixture");
      for (const match of readFileSync(f, "utf8").matchAll(/export async function (GET|POST|PATCH|DELETE|PUT)/g)) {
        const rule = apiPermission(p, match[1]);
        if (Array.isArray(rule)) {
          const def = ADMIN_MODULES.find(m => m.id === rule[0]);
          assert.ok(def && (def.actions as readonly string[]).includes(rule[1]), `${p}: actual action must be in permission catalogue`);
        }
        routes++;
      }
    }
  }
  scan("src/app/api");

  let ownerId = "verified-owner";
  const ownerDb = { accountManagementOwner: { findUnique: async () => ({ userId: ownerId }) }, user: { findUnique: async () => ({ role: Role.SUPER_ADMIN, isActive: true, deletedAt: null }) } };
  const account = testLoader({ "@/lib/prisma": { prisma: ownerDb }, "@/lib/http": { ApiError, invalidateAuthCache() {} } })<typeof import("./service.server")>("src/features/accounts/service.server.ts");
  const root = { userId: ownerId, role: Role.SUPER_ADMIN, username: "renamed-owner", groupId: null, authenticationMethod: "credentials" };
  await account.requireAccountOwner(root);
  await assert.rejects(account.requireAccountOwner({ ...root, authenticationMethod: "admin-bypass" }), e => (e as { status: number }).status === 403);
  await assert.rejects(account.requireAccountOwner({ ...root, authenticationMethod: undefined }), e => (e as { status: number }).status === 403);
  await assert.rejects(account.requireAccountOwner({ ...root, userId: "another-admin" }), e => (e as { status: number }).status === 403);
  await assert.rejects(account.requireAccountOwner({ ...root, role: Role.CUSTOM_ADMIN }), e => (e as { status: number }).status === 403);
  ownerId = "different-stable-id";
  await assert.rejects(account.requireAccountOwner(root), e => (e as { status: number }).status === 403);
  const input = { name: "  Rahul  ", username: "Controller", password: "local-test-only", designation: "Operations Head", isActive: true, permissions: { cnRequests: ["read", "approve"] } };
  assert.equal(account.createAccountSchema.parse(input).username, "controller");
  const savedTallyGrant = account.createAccountSchema.parse({ ...input, permissions: tallyRefresh.permissions }).permissions;
  assert.deepEqual(Array.from(savedTallyGrant.tallyConnection ?? []), ["read", "refresh"]);
  const tallyService = testLoader({
    "@/lib/prisma": { prisma: {} },
    "@/lib/http": { ApiError },
    "@/lib/audit": { writeAudit() {} },
  })<typeof import("../tally/service.server")>("src/features/tally/service.server.ts");
  const viewActor = { ...root, ...tallyView };
  const refreshActor = { ...root, ...tallyRefresh };
  tallyService.assertTallyPermission(viewActor);
  deny(() => tallyService.assertTallyPermission(viewActor, "refresh"));
  tallyService.assertTallyPermission(refreshActor, "refresh");
  deny(() => tallyService.assertSuper(refreshActor));
  deny(() => tallyService.assertTallyPermission({ ...refreshActor, role: Role.SALES_OFFICER }));
  tallyService.assertSuper(root);
  tallyService.assertTallyPermission(root, "refresh");
  for (const designation of [undefined, null, "", "   "]) {
    assert.equal(account.createAccountSchema.parse({ ...input, designation }).designation, null, "new accounts may omit designation");
    assert.equal(account.editAccountSchema.parse({ ...input, designation, password: undefined }).designation, null, "designation may be cleared when editing");
  }
  assert.equal(account.createAccountSchema.parse({ ...input, designation: "  Operations Head  " }).designation, "Operations Head");
  // Account service: the new permission validates like every other (read required before export; unknown actions rejected).
  const base = { name: "Rahul", username: "controller", password: "local-test-only", designation: "Ops", isActive: true };
  assert.equal(account.createAccountSchema.safeParse({ ...base, permissions: { lastPaymentReport: ["read", "export"] } }).success, true);
  assert.equal(account.createAccountSchema.safeParse({ ...base, permissions: { lastPaymentReport: ["export"] } }).success, false, "export needs module access");
  assert.equal(account.createAccountSchema.safeParse({ ...base, permissions: { lastPaymentReport: ["read", "create"] } }).success, true, "create (Billing Exception) is a grantable action");
  assert.equal(account.createAccountSchema.safeParse({ ...base, permissions: { lastPaymentReport: ["create"] } }).success, false, "create needs module access");
  assert.equal(account.createAccountSchema.safeParse({ ...base, permissions: { lastPaymentReport: ["read", "delete"] } }).success, false, "no invented actions");
  for (const bad of [{ ...input, designation: "x".repeat(121) }, { ...input, password: "" }, { ...input, role: "SUPER_ADMIN" }, { ...input, permissions: { accountManagement: ["read"] } }, { ...input, permissions: { cnRequests: ["approve"] } }]) {
    assert.equal(account.createAccountSchema.safeParse(bad).success, false);
  }

  let current = { id: "custom", role: Role.CUSTOM_ADMIN, name: "Operator", username: "operator", isActive: true, deletedAt: null as Date | null, sessionValidAfter: null as Date | null, designation: "Operations Head", adminPermissions: { cnRequests: ["read"] } as AdminPermissions };
  let path = "/api/cn-requests", method = "GET", reads = 0;
  const auth = testLoader({
    "next-auth": () => ({ auth: async () => ({ user: { id: current.id, role: Role.CUSTOM_ADMIN, iat: 1 } }), handlers: {}, signIn() {}, signOut() {} }),
    "next-auth/providers/credentials": () => ({}),
    "next/headers": { headers: async () => new Headers({ "x-account-request-path": path, "x-account-request-method": method }) },
    "next/navigation": { redirect: (to: string) => { throw new Error(`redirect:${to}`); } },
    "@/lib/prisma": { prisma: { user: { findUnique: async () => { reads++; return current; } } } },
  })<typeof import("@/auth")>("src/auth.ts");
  assert.equal((await auth.auth())?.user.designation, "Operations Head");
  current = { ...current, adminPermissions: {} };
  await assert.rejects(auth.auth(), e => (e as { status: number }).status === 403);
  current = { ...current, adminPermissions: { cnRequests: ["read"] }, isActive: false };
  await assert.rejects(auth.auth(), e => (e as { status: number }).status === 401);
  current = { ...current, isActive: true, sessionValidAfter: new Date(2000) };
  await assert.rejects(auth.auth(), e => (e as { status: number }).status === 401);
  current = { ...current, sessionValidAfter: null };
  path = "/api/cn-requests/id/act"; method = "POST";
  await assert.rejects(auth.auth(), e => (e as { status: number }).status === 403);
  assert.equal(reads, 5, "Custom authorization is reloaded on every request, never cached in a JWT/TTL");
  // Next.js can load the named middleware export. Both exports must use the wrapper,
  // not the raw NextAuth handler, or trusted authorization context is never forwarded.
  const middlewareModule = { exports: {} as Record<string, (req: unknown) => { request: { headers: Headers } }> };
  runInNewContext(ts.transpileModule(readFileSync("src/middleware.ts", "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true },
  }).outputText, { module: middlewareModule, exports: middlewareModule.exports, Headers,
    process: { env: {} },
    require: (name: string) => name.endsWith("/testing/environment") ? { isConnectorPath: () => false } : name === "next-auth" ? () => ({ auth: (handler: unknown) => handler }) :
      name === "next/server" ? { NextResponse: { next: (init: unknown) => init } } : { authConfig: {} } });
  assert.equal(middlewareModule.exports.default, middlewareModule.exports.middleware);
  const forwarded = middlewareModule.exports.middleware({ headers: new Headers({ "x-account-request-path": "/api/users/me/access", "x-account-request-method": "GET" }), nextUrl: { pathname: "/api/accounts" }, method: "POST" });
  assert.equal(forwarded.request.headers.get("x-account-request-path"), "/api/accounts");
  assert.equal(forwarded.request.headers.get("x-account-request-method"), "POST");
  console.log(`Account authorization tests passed; ${routes} actual route/method combinations audited.`);
}
void main();

for (const designation of [null, undefined, "", "   "]) assert.equal(accountBadgeLabel("Pooja", Role.CUSTOM_ADMIN, designation, "Custom Admin"), "Pooja");
assert.equal(accountBadgeLabel("Pooja", Role.CUSTOM_ADMIN, "Accounts Officer", "Custom Admin"), "Accounts Officer");
assert.equal(accountBadgeLabel("SO", Role.SALES_OFFICER, null, "Sales Officer"), "SO");
assert.equal(accountBadgeLabel("RM", Role.REGIONAL_MANAGER, null, "Regional Manager"), "Regional Manager");
assert.equal(accountBadgeLabel("System Administrator", Role.SUPER_ADMIN, null, "Super Admin"), "Super Admin");
assert.equal(accountSnapshotName("Ishwar Singh (@accounts) (Accounts Officer)"), "Ishwar Singh");
assert.equal(accountSnapshotName("Amit (@amit)"), "Amit");
assert.equal(accountSnapshotName("Amit (North)"), "Amit (North)", "parentheses in real names are retained");
