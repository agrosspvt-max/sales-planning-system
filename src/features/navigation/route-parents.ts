/**
 * Logical parent routes for the reusable BackButton.
 *
 * A page's "parent" is where Back should go — the business hierarchy, which does not
 * always match the URL. Defining it centrally (rather than hardcoding navigation in each
 * page) keeps Back behaviour consistent and lets pages stay declarative: they either rely
 * on this map or pass an explicit `backTo`. Anything without a mapped parent falls back to
 * `router.back()`.
 */
const PARENTS: Record<string, string> = {
  "/planning/create": "/dashboard",
  "/planning/view": "/dashboard",
  "/planning/calendar": "/dashboard",
  "/planning/approvals": "/dashboard",
  "/planning/auto-tasks": "/dashboard",
  "/planning/sales-upload": "/dashboard",
  "/planning/sales-upload/history": "/planning/sales-upload",
  "/planning/tally": "/dashboard",
  "/planning/dealer-alias": "/dashboard",
  "/planning/sales/additional": "/planning/sales",
  "/planning/recovery/plans": "/planning/recovery",
  // Two-workspace planning lifecycle: Create Plan (drafts) and View Plans (approved).
  "/planning/sales": "/planning/create", // Sales Planning is opened from Create Plan
  "/planning/sales/plans": "/planning/view", // …and browsed from View Plans
  "/planning/sales/import": "/planning/create",
  "/planning/sales/workbook": "/planning/view",
  "/planning/sales/product-summary": "/planning/view",
  "/planning/sales/dealer-summary": "/planning/view",
  // Coming-soon modules live inside the Create Plan workspace.
  "/planning/recovery": "/planning/create",
  "/planning/scheme": "/planning/create",
  "/planning/scheme/plans": "/planning/view", // …and browsed from View Plans
  "/planning/scheme/follow-up": "/planning/view", // Follow-up Plans — recovery follow-up over enrolled schemes
  "/planning/scheme/follow-up-monitor": "/planning/view", // Follow Up — conversion/billing/payment monitoring hub
  "/planning/territory-mapping": "/planning/create", // standalone Create/View Plans module
  "/planning/party": "/planning/create", // legacy appointment-planning page (no longer in the Party Planning navigation)
  "/planning/party/view": "/planning/create", // View returns to the Create/View Plans hub
  // Onboarding.
  "/onboarding/history": "/onboarding",
};

/**
 * Resolve the logical parent of a path, or `null` when there is none (Back should then
 * use browser history). Handles the dynamic Sales Plan detail route explicitly.
 */
export function routeParent(pathname: string): string | null {
  if (PARENTS[pathname]) return PARENTS[pathname];
  // A specific Sales Plan (/planning/<id>) logically returns to the plans list.
  if (/^\/planning\/[^/]+$/.test(pathname)) {
    return "/planning/sales/plans";
  }
  return null;
}
