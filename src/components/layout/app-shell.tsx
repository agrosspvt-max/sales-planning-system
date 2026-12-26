"use client";

import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api-client";
import Link from "next/link";
import { UnsavedChangesNotice } from "@/features/planning/leaving-saves";
import { LinkPending } from "./link-pending";
import { usePathname } from "next/navigation";
import { Role } from "@prisma/client";
import { Menu, ChevronDown, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { cn } from "@/lib/utils";
import { L, LabelEditHeaderButton, useLabelResolver } from "@/features/labels/label-ui";
import { isPaused, navForRole, SECTION_LABEL_KEYS } from "@/features/navigation/nav";
import { resolveNavState } from "@/features/navigation/nav-state";
import { ROLE_LABELS } from "@/lib/rbac";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { LogoutButton } from "./logout-button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { NotificationBell } from "@/features/notifications/notification-bell";
import { GlobalSearch } from "@/features/search/global-search";
import { ThemeToggle } from "@/components/theme/theme-toggle";
import { PermissionContext } from "@/features/accounts/permission-ui";
import type { AdminPermissions } from "@/features/accounts/permissions";
import { accountBadgeLabel } from "@/features/accounts/identity";
import { TestingBanner, TestingContent, type TestingWorkspace } from "@/features/testing/testing-banner";

const SIDEBAR_KEY = "sidebar-hidden";

interface AppUser {
  name: string;
  username: string;
  role: Role;
  designation?: string | null;
  permissions?: AdminPermissions;
  accountOwner?: boolean;
  /** Production only: this account may open the separate testing site. */
  opensTesting?: boolean;
}

export function AppShell({ user, children, calendarEnabled = true, testing }: { user: AppUser; children: React.ReactNode; calendarEnabled?: boolean; testing?: TestingWorkspace }) {
  const [mobileOpen, setMobileOpen] = useState(false);
  // Desktop sidebar hidden to give tables the full width; remembered per browser.
  const [sidebarHidden, setSidebarHidden] = useState(false);
  useEffect(() => { setSidebarHidden(localStorage.getItem(SIDEBAR_KEY) === "1"); }, []);
  const toggleSidebar = () => setSidebarHidden((hidden) => {
    localStorage.setItem(SIDEBAR_KEY, hidden ? "0" : "1");
    return !hidden;
  });
  // Groups the user has manually collapsed. The active section is always forced open
  // regardless of this set, so navigation never hides the current page.
  const [collapsed, setCollapsed] = useState(() => new Set([
    "Requests", "Insights", "Team & Access", "Master Data", "Data & Integrations", "Administration",
  ]));
  const pathname = usePathname();
  const access = useQuery({ queryKey: ["account-access", pathname], enabled: user.role === Role.CUSTOM_ADMIN,
    queryFn: () => api.get<Pick<AppUser, "role" | "designation" | "permissions">>("/api/users/me/access"),
    staleTime: 0, refetchOnWindowFocus: true });
  const identity = access.data ?? user;
  const t = useLabelResolver();
  const items = navForRole(user.role, calendarEnabled, identity.permissions, user.accountOwner);

  // One centralized computation of the active page + its section. The sidebar reuses this
  // instead of each item running its own prefix test — so only one leaf can be selected.
  const navState = useMemo(() => resolveNavState(pathname, items), [pathname, items]);

  const groups = useMemo(
    () =>
      Array.from(
        items.reduce((map, item) => {
          const key = item.group ?? item.href;
          if (!map.has(key)) map.set(key, []);
          map.get(key)!.push(item);
          return map;
        }, new Map<string, typeof items>()),
      ),
    [items],
  );

  const toggleGroup = (group: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev);

      if (next.has(group)) {
        next.delete(group);
      } else {
        next.add(group);
      }

      return next;
    });

  const currentEntry = items.find(item => item.href === navState.activeHref ||
    item.children?.some(page => page.href === navState.activeHref));
  // Reports owns its period-sensitive report switcher.
  const contextPages = currentEntry?.group === "Requests"
    ? items.filter(item => item.group === "Requests")
    : currentEntry?.hub !== "Reports" ? currentEntry?.children : undefined;

  const leaf = (item: (typeof items)[number]) => {
    const Icon = item.icon;
    const active = item === currentEntry;
    if (isPaused(item.href, user.role)) {
      return (
        <span
          key={item.href}
          aria-disabled="true"
          title="Temporarily unavailable"
          className="flex cursor-not-allowed select-none items-center gap-2 rounded-md px-2 py-2 text-sm font-medium text-sidebar-foreground/40"
        >
          <Icon className="h-4 w-4" />
          <L k={item.labelKey} />
        </span>
      );
    }
    return (
      <Link
        key={item.href}
        href={item.href}
        onClick={() => setMobileOpen(false)}
        aria-current={active ? "page" : undefined}
        className={cn(
          "flex items-center gap-2 rounded-md px-2 py-2 text-sm font-medium transition-colors",
          active
            ? "bg-primary text-primary-foreground"
            : "text-sidebar-foreground/80 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground has-[[data-link-pending]]:bg-sidebar-accent has-[[data-link-pending]]:text-sidebar-accent-foreground",
        )}
      >
        <Icon className="h-4 w-4" />
        <L k={item.labelKey} />
        <LinkPending />
      </Link>
    );
  };

  const sidebar = (
    <nav className="flex min-h-full flex-col gap-3 p-4 pb-20">
      <div className="px-2 py-1 text-sm font-bold tracking-tight text-primary">
        AGROSS PLANNING SYSTEM
      </div>
      {groups.map(([group, groupItems]) => {
        // Ungrouped items (e.g. Dashboard) render as plain top-level leaves.
        if (!groupItems[0].group) {
          return (
            <div key={group} className="space-y-1">
              {groupItems.map(leaf)}
            </div>
          );
        }
        // "Expanded section" and "active page" are separate concepts: the section that
        // contains the active leaf is always expanded and gets a subtle header emphasis,
        // but never the selected pill — that belongs to exactly one leaf.
        const containsActive = group === navState.activeGroup;
        const expanded = containsActive || !collapsed.has(group);
        return (
          <div key={group} className="space-y-1">
            <button
              type="button"
              onClick={() => toggleGroup(group)}
              aria-expanded={expanded}
              className={cn(
                "flex w-full items-center justify-between rounded-md px-2 py-1 text-xs font-semibold uppercase tracking-wide transition-colors hover:text-foreground",
                containsActive ? "text-foreground" : "text-muted-foreground",
              )}
            >
              <span>{SECTION_LABEL_KEYS[group] ? t(SECTION_LABEL_KEYS[group]) : group}</span>
              <ChevronDown
                className={cn(
                  "h-3.5 w-3.5 shrink-0 transition-transform",
                  expanded ? "" : "-rotate-90",
                )}
              />
            </button>
            {expanded && <div className="space-y-1">{groupItems.map(leaf)}</div>}
          </div>
        );
      })}
    </nav>
  );

  return (
    // Lock the viewport: the shell fills the screen and hides overflow, so each region
    // below owns its own scroll instead of the whole document body scrolling as one.
    <div data-test-mode={testing ? "" : undefined} className="screen-height flex overflow-hidden bg-muted/20">
      {/* Desktop sidebar — its own surface tokens + independent scroll (screen height). */}
      <aside className={cn("screen-height hidden w-64 shrink-0 overflow-y-auto border-r border-sidebar-border bg-sidebar text-sidebar-foreground", !sidebarHidden && "lg:block")}>
        {sidebar}
      </aside>

      {/* Mobile sidebar — its own scroll region too. */}
      {mobileOpen && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div className="absolute inset-0 bg-black/50" onClick={() => setMobileOpen(false)} />
          <aside className="absolute left-0 top-0 h-full w-64 overflow-y-auto border-r border-sidebar-border bg-sidebar text-sidebar-foreground">
            {sidebar}
          </aside>
        </div>
      )}

      <div className="screen-height flex min-w-0 flex-1 flex-col">
        {testing && <TestingBanner workspace={testing} />}
        {/* Global header — always visible. Never scrolls; the content region does. */}
        <header className="flex h-14 shrink-0 items-center justify-between border-b bg-background px-4">
          <div className="flex items-center gap-2">
            <Button
              variant="ghost"
              size="icon"
              className="lg:hidden"
              onClick={() => setMobileOpen(true)}
              aria-label="Open menu"
            >
              <Menu className="h-5 w-5" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="hidden lg:inline-flex"
              onClick={toggleSidebar}
              aria-label={sidebarHidden ? "Show sidebar" : "Hide sidebar"}
              title={sidebarHidden ? "Show sidebar" : "Hide sidebar"}
            >
              {sidebarHidden ? <PanelLeftOpen className="h-5 w-5" /> : <PanelLeftClose className="h-5 w-5" />}
            </Button>
            <span className={cn("text-sm font-semibold tracking-tight text-primary", !sidebarHidden && "lg:hidden")}>
              Sales Planning
            </span>
          </div>
          <div className="flex items-center gap-3">
            {user.role !== Role.CUSTOM_ADMIN && <GlobalSearch />}
            <NotificationBell />
            {/* Phones: Edit Labels lives here instead of floating over the page's last rows (tablet / desktop keep the floating toggle). */}
            <LabelEditHeaderButton />
            <ThemeToggle />
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button type="button" aria-label="Profile menu" className="flex items-center gap-2 rounded-md p-1 hover:bg-accent">
                  <span className="hidden text-right sm:block">
                    <span className="block text-sm font-medium">{user.name}</span>
                    <span className="block text-xs text-muted-foreground">@{user.username}</span>
                  </span>
                  <Badge variant="secondary">{accountBadgeLabel(user.name, user.role, identity.designation, ROLE_LABELS[user.role])}</Badge>
                  <ChevronDown className="h-4 w-4" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent>
                <DropdownMenuItem asChild><Link href="/account"><L k="nav.profile.my_account" /></Link></DropdownMenuItem>
                <DropdownMenuItem asChild><Link href="/account#change-password"><L k="nav.profile.change_password" /></Link></DropdownMenuItem>
                {user.opensTesting && <DropdownMenuItem asChild><a href="/testing-workspace" target="_blank" rel="noopener"><L k="nav.profile.testing_workspace" /></a></DropdownMenuItem>}
                <LogoutButton />
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </header>

        <UnsavedChangesNotice />
        {/* Content — the page's single vertical scroll region. A workspace grid tab instead gives its
            OWN root a definite viewport height (see the grids) so the data grid becomes the one bounded
            scroll region and its sticky header can pin; plain pages just scroll here as normal. */}
        <main className="flex-1 overflow-y-auto">
          <div className="app-content px-4 py-4 md:px-6 md:py-6"><PermissionContext.Provider value={identity}>
            {contextPages && contextPages.length > 1 && (
              // The page header below pulls itself up over the content padding, so this row leaves that much room.
              <nav aria-label={t(currentEntry?.hub ? currentEntry.labelKey : "nav.section.requests")} className="mb-5 flex gap-1 overflow-x-auto border-b md:mb-8 md:flex-wrap">
                {contextPages.map(page => (
                  <Link key={page.href} href={page.href} aria-current={page.href === navState.activeHref ? "page" : undefined}
                    className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 border-transparent px-3 py-2 text-sm text-muted-foreground hover:text-foreground aria-[current=page]:border-primary aria-[current=page]:text-foreground has-[[data-link-pending]]:text-foreground">
                    <L k={page.labelKey} />
                    <LinkPending className="ml-0" />
                  </Link>
                ))}
              </nav>
            )}
            {testing ? <TestingContent building={testing.building}>{children}</TestingContent> : children}
          </PermissionContext.Provider></div>
        </main>
      </div>
    </div>
  );
}
