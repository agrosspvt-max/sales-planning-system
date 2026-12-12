import type { LabelKey } from "@/features/labels/labels";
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
  type LucideIcon,
} from "lucide-react";

export interface NavItem {
  label: string;
  /** Optional Edit Labels key: when set, the sidebar shows the (editable) label text instead of the default `label`. */
  labelKey?: LabelKey;
  href: string;
  icon: LucideIcon;
  roles: Role[];
  group?: string;
  /** Optional nested items — renders the item as an expandable parent (a toggle, not a link). */
  children?: NavItem[];
}

const ADMIN_ONLY = [Role.SUPER_ADMIN];
const ALL_ROLES = [Role.SUPER_ADMIN, Role.REGIONAL_MANAGER, Role.SALES_OFFICER];

export const NAV_ITEMS: NavItem[] = [
  { label: "Account Management", href: "/account-management", icon: Users, roles: ADMIN_ONLY, group: "Organization" },
  { label: "Dashboard", href: "/dashboard", icon: LayoutDashboard, roles: ALL_ROLES },
  { label: "Company Onboarding", href: "/onboarding", icon: Rocket, roles: ADMIN_ONLY, group: "Setup" },
  { label: "Onboarding History", href: "/onboarding/history", icon: History, roles: ADMIN_ONLY, group: "Setup" },

  // ONE Planning entry: "Create/View Plans" opens the module picker (Sales, Recovery, Scheme, Party).
  // Each module has its own [Create New Plan | View Plans] toggle inside, so Create and View are no
  // longer separate sidebar items. Import + Approvals stay as their own independent entries.
  { label: "Create/View Plans", href: "/planning/create", icon: ClipboardList, roles: ALL_ROLES, group: "Planning" },
  // Daily Work Template — a Sales Officer's daily Sales + Recovery execution page. Scope is applied
  // server-side (SO works only with their own assigned dealers).
  { label: "Daily Work", href: "/daily-work", icon: CheckSquare, roles: ALL_ROLES, group: "Planning" },
  // Performance — role-aware, date-range Daily Work performance (Phase 4). SO sees own; RM sees own + team; Admin sees
  // company-wide. Scope/columns/filters are all enforced server-side by role.
  { label: "Performance", href: "/performance", icon: BarChart3, roles: ALL_ROLES, group: "Insights" },
  // Operational calendar over Scheme Planning conversion dates (+ personal notes). All roles; scope is
  // applied server-side (SO = own, RM = team, Admin = global).
  { label: "Calendar", href: "/planning/calendar", icon: CalendarDays, roles: ALL_ROLES, group: "Planning" },
  {
    label: "Import Seasonal Plan",
    href: "/planning/sales/import",
    icon: FileInput,
    roles: ADMIN_ONLY,
    group: "Planning",
  },
  // Auto Task Management — pending (not created / draft / returned) plans → Daily Work "Planning" tasks for their owners.
  { label: "Auto Task Management", href: "/planning/auto-tasks", icon: ListChecks, roles: ADMIN_ONLY, group: "Planning" },
  { label: "Sales Upload", href: "/planning/sales-upload", icon: Upload, roles: ADMIN_ONLY, group: "Planning" },
  { label: "Dealer Alias", href: "/planning/dealer-alias", icon: Link2, roles: ADMIN_ONLY, group: "Planning" },
  { label: "Tally Connection", href: "/planning/tally", icon: Link2, roles: [Role.SUPER_ADMIN], group: "Planning" },
  {
    label: "Approvals",
    href: "/planning/approvals",
    icon: CheckSquare,
    // Sales Officers see their OWN submitted plans (read-only); RM/Admin see the approval queue.
    roles: ALL_ROLES,
    group: "Planning",
  },
  // Payment Management — record actual money received on enrolled schemes + browse the payment history.
  // Admin-only, matching the Enrolled Scheme received-payment authority.
  { label: "Payments", href: "/payments", icon: Wallet, roles: ADMIN_ONLY, group: "Planning" },
  // Requests — Sales Officers raise them; RM/Admin act on them. CN Requests is the first type.
  { label: "CN Requests", href: "/requests/cn", icon: FileText, roles: ALL_ROLES, group: "Requests" },
  { label: "Dealer Tags", labelKey: "dealer_tags.nav.sidebar", href: "/dealer-tags", icon: Tags, roles: ALL_ROLES, group: "Requests" },
  { label: "My Account", href: "/account", icon: Users, roles: ALL_ROLES, group: "Insights" },
  { label: "Reports", href: "/reports", icon: BarChart3, roles: ALL_ROLES, group: "Insights" },
  // Last Payment Report — read-only; the same Last Payment Recovery Planning shows, scoped server-side per role.
  { label: "Last Payment Report", href: "/reports/last-payment", icon: Receipt, roles: ALL_ROLES, group: "Insights" },
  { label: "Announcements", href: "/announcements", icon: Megaphone, roles: ALL_ROLES, group: "Insights" },
  {
    label: "Audit Logs",
    href: "/audit",
    icon: ScrollText,
    roles: [Role.SUPER_ADMIN],
    group: "Insights",
  },

  {
    label: "Products and Catalogues",
    href: "/masters/products",
    icon: Package,
    roles: ADMIN_ONLY,
    group: "Master Data",
    children: [
      { label: "Product Master", href: "/masters/products", icon: Package, roles: ADMIN_ONLY, group: "Master Data" },
      { label: "State Catalogue", href: "/masters/product-catalogue", icon: PackageCheck, roles: ADMIN_ONLY, group: "Master Data" },
    ],
  },
  { label: "Categories", href: "/masters/categories", icon: Tags, roles: ADMIN_ONLY, group: "Master Data" },
  { label: "Pack Sizes", href: "/masters/packSizes", icon: Ruler, roles: ADMIN_ONLY, group: "Master Data" },
  { label: "Dealers", href: "/masters/dealers", icon: Store, roles: ADMIN_ONLY, group: "Master Data" },
  { label: "Tag Master", href: "/masters/dealer-tags", icon: Tags, roles: ADMIN_ONLY, group: "Master Data" },
  { label: "Users", href: "/masters/users", icon: Users, roles: [Role.SUPER_ADMIN, Role.REGIONAL_MANAGER], group: "Master Data" },
  { label: "Seasons", href: "/seasons", icon: CalendarRange, roles: ADMIN_ONLY, group: "Master Data" },
  { label: "Announcements", href: "/masters/announcements", icon: Megaphone, roles: ADMIN_ONLY, group: "Master Data" },
  { label: "Settings", href: "/masters/settings", icon: Settings, roles: ADMIN_ONLY, group: "Master Data" },
  { label: "Planning Configuration", href: "/masters/planning-config", icon: SlidersHorizontal, roles: ADMIN_ONLY, group: "Master Data" },
  { label: "Recovery Settings", href: "/masters/recovery-config", icon: SlidersHorizontal, roles: ADMIN_ONLY, group: "Master Data" },
  { label: "Scheme Master", href: "/masters/schemes", icon: FileText, roles: ADMIN_ONLY, group: "Master Data" },
  { label: "Labels", href: "/masters/labels", icon: Tags, roles: ADMIN_ONLY, group: "Master Data" },
  { label: "Dealer Import Wizard", href: "/masters/dealer-import", icon: FileUp, roles: ADMIN_ONLY, group: "Master Data" },
  { label: "Product Price Import", href: "/masters/product-price-import", icon: FileSpreadsheet, roles: ADMIN_ONLY, group: "Master Data" },
  { label: "Import History", href: "/masters/import-history", icon: History, roles: ADMIN_ONLY, group: "Master Data" },

  { label: "Dealer Assignments", href: "/assignments/dealers", icon: Link2, roles: ADMIN_ONLY, group: "Organization" },
  { label: "RM Assignments", href: "/assignments/rm", icon: Network, roles: ADMIN_ONLY, group: "Organization" },
];

export function navForRole(role: Role, calendarEnabled = true, permissions?: AdminPermissions, accountOwner = false): NavItem[] {
  const allowed = (item: NavItem) => item.href === "/account-management" ? accountOwner && role === Role.SUPER_ADMIN :
    role === Role.CUSTOM_ADMIN ? mayEnterPage({ role, permissions }, item.href) : item.roles.includes(role);
  return NAV_ITEMS.filter(item => (item.children ? item.children.some(allowed) : allowed(item)) && (calendarEnabled || item.href !== "/planning/calendar"))
    .map(item => item.children ? { ...item, children: item.children.filter(allowed) } : item);
}
