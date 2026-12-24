import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Role } from "@prisma/client";
import { testLoader } from "@/features/dealer-tags/test-loader";
import { DEFAULT_LABELS, labelMeta, type LabelKey } from "@/features/labels/labels";
import { NAV_ITEMS, navForRole, SECTION_LABEL_KEYS } from "./nav";
import { resolveNavState } from "./nav-state";

let pathname = "/dashboard";
const empty = () => null;
let edited: Partial<Record<LabelKey, string>> = {};
const text = (key: LabelKey) => edited[key] ?? DEFAULT_LABELS[key];
const load = testLoader({
  "next/navigation": { usePathname: () => pathname },
  "@tanstack/react-query": { useQuery: () => ({}) },
  "@/features/search/global-search": { GlobalSearch: empty },
  "@/features/notifications/notification-bell": { NotificationBell: empty },
  "@/components/theme/theme-toggle": { ThemeToggle: empty },
  "@/features/labels/label-ui": {
    LabelEditHeaderButton: empty,
    useLabelResolver: () => text,
    L: ({ k }: { k: LabelKey }) => text(k),
  },
  "@/lib/api-client": {},
});
const { AppShell } = load<typeof import("@/components/layout/app-shell")>("src/components/layout/app-shell.tsx");
function screen(role: Role, path: string) {
  pathname = path;
  return renderToStaticMarkup(<AppShell user={{ name: "Tester", username: "tester", role }}>Content</AppShell>);
}

for (const role of [Role.SUPER_ADMIN, Role.REGIONAL_MANAGER, Role.SALES_OFFICER]) {
  const home = screen(role, "/dashboard");
  assert.ok(home.includes("Daily Work") && home.includes("Create / View Plans"));
  assert.ok(home.includes('aria-label="Profile menu"'));
  assert.ok(home.includes(role === Role.SALES_OFFICER ? "My Submissions" : "Approvals"));
  assert.equal(home.includes("Master Data"), role === Role.SUPER_ADMIN);
  assert.equal(home.includes("Auto Task Management"), role === Role.SUPER_ADMIN);
  assert.equal(home.includes("Team Directory"), role === Role.REGIONAL_MANAGER);
  // Dealers & Ledgers is paused for RM and SO: still listed, but not a link.
  assert.ok(home.includes("Dealers &amp; Ledgers"));
  assert.equal(home.includes('href="/dealer-ledger"'), role === Role.SUPER_ADMIN);
  assert.equal(home.includes('aria-disabled="true"'), role !== Role.SUPER_ADMIN);
}
const dealers = screen(Role.SUPER_ADMIN, "/planning/dealer-alias");
assert.ok(dealers.includes('aria-label="Dealers"'));
for (const label of ["Dealer Directory", "Ledger Aliases", "Tag Definitions", "Import Dealers", "Dealer Import History"]) {
  assert.ok(dealers.includes(label));
}
const aliasOnly = navForRole(Role.CUSTOM_ADMIN, true, { dealerAlias: ["read"] }).find(item => item.hub === "Dealers");
assert.equal(aliasOnly?.href, "/planning/dealer-alias");
assert.deepEqual(aliasOnly?.children?.map(item => item.href), ["/planning/dealer-alias"]);
assert.ok(navForRole(Role.CUSTOM_ADMIN, true, { planImport: ["read"] }).some(item => item.href === "/planning/sales/import"));

// Sales Upload History is one click from Manual Sales Upload, under the same grant.
for (const path of ["/planning/sales-upload", "/planning/sales-upload/history"]) {
  const upload = screen(Role.SUPER_ADMIN, path);
  assert.ok(upload.includes('aria-label="Manual Sales Upload"') && upload.includes('href="/planning/sales-upload/history"'));
}
assert.deepEqual(
  navForRole(Role.CUSTOM_ADMIN, true, { salesUpload: ["read"] }).find(item => item.hub === "Manual Sales Upload")?.children?.map(item => item.href),
  ["/planning/sales-upload", "/planning/sales-upload/history"]);

// Every name in the sidebar is editable, and an edit shows in the menu, its section heading and its tab.
for (const item of NAV_ITEMS) assert.ok(item.labelKey in DEFAULT_LABELS && (!item.group || item.group in SECTION_LABEL_KEYS), item.href);
assert.equal(labelMeta("nav.ledger_aliases").module, "Sidebar & Page Names");
edited = { "nav.ledger_aliases": "Tally Names", "nav.section.master_data": "Setup Data", "nav.hub.dealers": "Parties", "nav.profile.my_account": "Me" };
const renamed = screen(Role.SUPER_ADMIN, "/planning/dealer-alias");
for (const label of ["Tally Names", "Setup Data", 'aria-label="Parties"']) assert.ok(renamed.includes(label), label);
for (const label of ["Ledger Aliases", "Master Data"]) assert.ok(!renamed.includes(label), label);
edited = {};

// Per-state catalogue and district pages keep Products & Catalogues selected.
const admin = navForRole(Role.SUPER_ADMIN);
for (const path of ["/groups/g1/catalogue", "/groups/g1/districts", "/masters/product-groups"]) {
  assert.deepEqual(resolveNavState(path, admin), { activeHref: "/masters/product-catalogue", activeGroup: "Master Data" }, path);
}

// Breadcrumbs follow the sidebar of the person looking, not the page address.
const { PermissionContext } = load<typeof import("@/features/accounts/permission-ui")>("src/features/accounts/permission-ui.tsx");
const { Breadcrumbs } = load<typeof import("@/components/layout/breadcrumbs")>("src/components/layout/breadcrumbs.tsx");
function trail(role: Role, path: string) {
  pathname = path;
  return renderToStaticMarkup(<PermissionContext.Provider value={{ role }}><Breadcrumbs /></PermissionContext.Provider>)
    .replace(/<svg.*?<\/svg>/g, " > ").replace(/<[^>]+>/g, "").replace(/&amp;/g, "&");
}
assert.equal(trail(Role.SUPER_ADMIN, "/planning/dealer-alias"), "Master Data > Dealers > Ledger Aliases");
assert.equal(trail(Role.SUPER_ADMIN, "/planning/sales-upload"), "Data & Integrations > Manual Sales Upload");
assert.equal(trail(Role.REGIONAL_MANAGER, "/masters/users"), "Team Directory");
assert.equal(trail(Role.SALES_OFFICER, "/planning/approvals"), "Planning > My Submissions");
assert.equal(trail(Role.SUPER_ADMIN, "/planning/sales/workbook"), "Planning > Sales > Workbook");
console.log("Role sidebar rendering, combined pages and independent permissions passed");
