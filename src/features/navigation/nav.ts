import { DEFAULT_LABELS, type LabelKey } from "@/features/labels/labels";
import { Role } from "@prisma/client";
import { mayEnterPage, type AdminPermissions } from "@/features/accounts/permissions";
import {
  LayoutDashboard,
  Package,
  Tags,
  Ruler,
  Store,
  Users,
  CalendarRange,
  CalendarDays,
  Megaphone,
  Settings,
  Link2,
  Network,
  ClipboardList,
  CheckSquare,
  BarChart3,
  ScrollText,
  FileUp,
  FileSpreadsheet,
  History,
  SlidersHorizontal,
  FileInput,
  FileText,
  Rocket,
  Upload,
  PackageCheck,
  Wallet,
  Receipt,
  ListChecks,
  type LucideIcon, BookOpen } from "lucide-react";

export interface NavItem {
  /** Default name; the sidebar, tabs and breadcrumbs show the editable text of `labelKey`. */
  label: string;
  labelKey: LabelKey;
  href: string;
  icon: LucideIcon;
  roles: Role[];
  group?: string;
  /** Related destinations appear as tabs inside one sidebar entry. */
  hub?: keyof typeof HUB_LABEL_KEYS;
  children?: NavItem[];
}

/** Shown in the sidebar but not clickable for these roles. Remove an entry to switch the page back on. */
const PAUSED: Record<string, Role[]> = {
  "/dealer-ledger": [Role.REGIONAL_MANAGER, Role.SALES_OFFICER],
};
export const isPaused = (href: string, role: Role) => !!PAUSED[href]?.includes(role);

const ADMIN_ONLY = [Role.SUPER_ADMIN];
const ALL_ROLES = [Role.SUPER_ADMIN, Role.REGIONAL_MANAGER, Role.SALES_OFFICER];


/** Editable text of a section heading. The `group` string itself stays a fixed identifier. */
export const SECTION_LABEL_KEYS: Record<string, LabelKey> = {
  "My Work": "nav.section.my_work",
  "Planning": "nav.section.planning",
  "Requests": "nav.section.requests",
  "Insights": "nav.section.insights",
  "Team & Access": "nav.section.team_access",
  "Master Data": "nav.section.master_data",
  "Data & Integrations": "nav.section.data_integrations",
  "Administration": "nav.section.administration",
};

/** Editable text of a combined sidebar entry. The `hub` string itself stays a fixed identifier. */
const HUB_LABEL_KEYS = {
  "Reports": "nav.hub.reports",
  "Announcements": "nav.announcements",
  "Assignments": "nav.hub.assignments",
  "Dealers": "nav.hub.dealers",
  "Products & Catalogues": "nav.hub.products",
  "Planning Setup": "nav.hub.planning_setup",
  "Manual Sales Upload": "nav.manual_sales_upload",
  "Company Onboarding": "nav.company_onboarding",
} satisfies Record<string, LabelKey>;

function page(labelKey: LabelKey, href: string, icon: LucideIcon, group?: string, roles: Role[] = ADMIN_ONLY, hub?: keyof typeof HUB_LABEL_KEYS): NavItem {
  return { label: DEFAULT_LABELS[labelKey], labelKey, href, icon, group, roles, hub };
}

export const NAV_ITEMS: NavItem[] = [
  page("nav.home", "/dashboard", LayoutDashboard, undefined, ALL_ROLES),
  page("daily_work.title", "/daily-work", CheckSquare, "My Work", ALL_ROLES),
  page("calendar.title", "/planning/calendar", CalendarDays, "My Work", ALL_ROLES),
  page("nav.create_view_plans", "/planning/create", ClipboardList, "Planning", ALL_ROLES),
  page("approvals.title", "/planning/approvals", CheckSquare, "Planning", ALL_ROLES),
  page("nav.auto_tasks", "/planning/auto-tasks", ListChecks, "Planning"),
  page("nav.import_seasonal_plan", "/planning/sales/import", FileInput, "Planning"),
  page("cn_requests.page.title", "/requests/cn", FileText, "Requests", ALL_ROLES),
  page("dealer_tags.nav.sidebar", "/dealer-tags", Tags, "Requests", ALL_ROLES),
  page("daily_work.performance.title", "/performance", BarChart3, "Insights", ALL_ROLES),
  page("nav.sales_reports", "/reports", BarChart3, "Insights", ALL_ROLES, "Reports"),
  page("last_payment.page.title", "/reports/last-payment", Receipt, "Insights", ALL_ROLES, "Reports"),
  page("dealer_ledger.title", "/dealer-ledger", BookOpen, "My Work", ALL_ROLES),
  page("nav.bills_payments", "/payments", Wallet),
  page("nav.announcements", "/announcements", Megaphone, undefined, ALL_ROLES, "Announcements"),
  page("nav.manage_announcements", "/masters/announcements", Megaphone, undefined, ADMIN_ONLY, "Announcements"),
  page("nav.team_directory", "/masters/users", Users, "Team & Access", [Role.SUPER_ADMIN, Role.REGIONAL_MANAGER]),
  page("nav.dealer_assignments", "/assignments/dealers", Link2, "Team & Access", ADMIN_ONLY, "Assignments"),
  page("nav.rm_assignments", "/assignments/rm", Network, "Team & Access", ADMIN_ONLY, "Assignments"),
  page("accounts.page.title", "/account-management", Users, "Team & Access"),
  page("nav.dealer_directory", "/masters/dealers", Store, "Master Data", ADMIN_ONLY, "Dealers"),
  page("nav.ledger_aliases", "/planning/dealer-alias", Link2, "Master Data", ADMIN_ONLY, "Dealers"),
  page("dealer_tags.master.title", "/masters/dealer-tags", Tags, "Master Data", ADMIN_ONLY, "Dealers"),
  page("nav.import_dealers", "/masters/dealer-import", FileUp, "Master Data", ADMIN_ONLY, "Dealers"),
  page("nav.dealer_import_history", "/masters/import-history", History, "Master Data", ADMIN_ONLY, "Dealers"),
  page("nav.product_master", "/masters/products", Package, "Master Data", ADMIN_ONLY, "Products & Catalogues"),
  page("nav.state_catalogue", "/masters/product-catalogue", PackageCheck, "Master Data", ADMIN_ONLY, "Products & Catalogues"),
  page("nav.categories", "/masters/categories", Tags, "Master Data", ADMIN_ONLY, "Products & Catalogues"),
  page("nav.pack_sizes", "/masters/packSizes", Ruler, "Master Data", ADMIN_ONLY, "Products & Catalogues"),
  page("nav.import_prices", "/masters/product-price-import", FileSpreadsheet, "Master Data", ADMIN_ONLY, "Products & Catalogues"),
  page("nav.seasons", "/seasons", CalendarRange, "Master Data", ADMIN_ONLY, "Planning Setup"),
  page("nav.planning_configuration", "/masters/planning-config", SlidersHorizontal, "Master Data", ADMIN_ONLY, "Planning Setup"),
  page("nav.recovery_settings", "/masters/recovery-config", SlidersHorizontal, "Master Data", ADMIN_ONLY, "Planning Setup"),
  page("scheme_master.page.title", "/masters/schemes", FileText, "Master Data", ADMIN_ONLY, "Planning Setup"),
  page("nav.tally_connection", "/planning/tally", Link2, "Data & Integrations"),
  page("nav.manual_sales_upload", "/planning/sales-upload", Upload, "Data & Integrations", ADMIN_ONLY, "Manual Sales Upload"),
  page("nav.sales_upload_history", "/planning/sales-upload/history", History, "Data & Integrations", ADMIN_ONLY, "Manual Sales Upload"),
  page("nav.company_onboarding", "/onboarding", Rocket, "Administration", ADMIN_ONLY, "Company Onboarding"),
  page("nav.onboarding_history", "/onboarding/history", History, "Administration", ADMIN_ONLY, "Company Onboarding"),
  page("nav.general_settings", "/masters/settings", Settings, "Administration"),
  page("nav.labels", "/masters/labels", Tags, "Administration"),
  page("nav.audit_logs", "/audit", ScrollText, "Administration"),
];

export function navForRole(role: Role, calendarEnabled = true, permissions?: AdminPermissions, accountOwner = false): NavItem[] {
  const identity = { role, permissions };
  const sidebar: NavItem[] = [];
  const hubs = new Map<string, NavItem>();
  for (const page of NAV_ITEMS) {
    if (page.href === "/account-management" && !(role === Role.SUPER_ADMIN && accountOwner)) continue;
    if (role === Role.CUSTOM_ADMIN ? !mayEnterPage(identity, page.href) : !page.roles.includes(role)) continue;
    if (page.href === "/planning/calendar" && !calendarEnabled) continue;
    // A delegated importer may only have access to the import screen itself.
    if (page.href === "/planning/sales/import" && mayEnterPage(identity, "/planning/sales")) continue;
    if (page.hub) {
      const existing = hubs.get(page.hub);
      if (existing) existing.children!.push(page);
      else {
        const labelKey = HUB_LABEL_KEYS[page.hub];
        const entry = { ...page, label: DEFAULT_LABELS[labelKey], labelKey, children: [page] };
        hubs.set(page.hub, entry);
        sidebar.push(entry);
      }
    } else if (page.href === "/planning/approvals" && role === Role.SALES_OFFICER) {
      sidebar.push({ ...page, label: DEFAULT_LABELS["nav.my_submissions"], labelKey: "nav.my_submissions" });
    } else if (page.href === "/masters/users" && role === Role.REGIONAL_MANAGER) {
      const announcements = sidebar.findIndex(item => item.href === "/announcements");
      sidebar.splice(announcements, 0, { ...page, group: undefined });
    } else {
      sidebar.push(page);
    }
  }
  return sidebar;
}
