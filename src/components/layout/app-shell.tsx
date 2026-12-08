"use client";

import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api-client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Role } from "@prisma/client";
import { Menu, ChevronDown, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { cn } from "@/lib/utils";
import { LabelEditHeaderButton, useLabel } from "@/features/labels/label-ui";
import type { LabelKey } from "@/features/labels/labels";
import { navForRole } from "@/features/navigation/nav";
import { resolveNavState } from "@/features/navigation/nav-state";
import { ROLE_LABELS } from "@/lib/rbac";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { LogoutButton } from "./logout-button";
import { NotificationBell } from "@/features/notifications/notification-bell";
import { GlobalSearch } from "@/features/search/global-search";
import { ThemeToggle } from "@/components/theme/theme-toggle";
import { PermissionContext } from "@/features/accounts/permission-ui";
import type { AdminPermissions } from "@/features/accounts/permissions";
import { accountBadgeLabel } from "@/features/accounts/identity";

const SIDEBAR_KEY = "sidebar-hidden";

interface AppUser {
  name: string;
  username: string;
  role: Role;
  designation?: string | null;
  permissions?: AdminPermissions;
  accountOwner?: boolean;
}

export function AppShell({ user, children, calendarEnabled = true }: { user: AppUser; children: React.ReactNode; calendarEnabled?: boolean }) {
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
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  // Second-level (nested parent) collapse state, keyed by the parent item's href.
  const [collapsedSub, setCollapsedSub] = useState<Set<string>>(new Set());
  const pathname = usePathname();
  const access = useQuery({ queryKey: ["account-access", pathname], enabled: user.role === Role.CUSTOM_ADMIN,
    queryFn: () => api.get<Pick<AppUser, "role" | "designation" | "permissions">>("/api/users/me/access"),
    staleTime: 0, refetchOnWindowFocus: true });
  const identity = access.data ?? user;
  const items = navForRole(user.role, calendarEnabled, identity.permissions, user.accountOwner);

  // One centralized computation of the active page + its section. The sidebar reuses this
  // instead of each item running its own prefix test — so only one leaf can be selected.
  const navState = useMemo(() => resolveNavState(pathname, items), [pathname, items]);

  const groups = useMemo(
    () =>
      Array.from(
        items.reduce((map, item) => {
          const key = item.group ?? "";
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

  const toggleSub = (key: string) =>
    setCollapsedSub((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const leaf = (item: (typeof items)[number]) => {
    const Icon = item.icon;
    const active = item.href === navState.activeHref;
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
            : "text-sidebar-foreground/80 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
        )}
      >
        <Icon className="h-4 w-4" />
        <NavText item={item} />
      </Link>
    );
  };

  // A nav item with `children` renders as an expandable parent (a toggle, not a link). It auto-expands
  // when one of its children is the active page.
  const renderItem = (item: (typeof items)[number]) => {
    if (!item.children || item.children.length === 0) return leaf(item);
    const Icon = item.icon;
    const childActive = item.children.some((c) => c.href === navState.activeHref);
    const subExpanded = childActive || !collapsedSub.has(item.href);
    return (
      <div key={`sub:${item.href}`} className="space-y-1">
        <button
          type="button"
          onClick={() => toggleSub(item.href)}
          aria-expanded={subExpanded}
          className={cn(
            "flex w-full items-center justify-between rounded-md px-2 py-2 text-sm font-medium transition-colors",
            childActive ? "text-foreground" : "text-sidebar-foreground/80 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
          )}
        >
          <span className="flex items-center gap-2"><Icon className="h-4 w-4" /> <NavText item={item} /></span>
          <ChevronDown className={cn("h-3.5 w-3.5 shrink-0 transition-transform", subExpanded ? "" : "-rotate-90")} />
        </button>
        {subExpanded && <div className="ml-3 space-y-1 border-l border-sidebar-border pl-2">{item.children.map(leaf)}</div>}
      </div>
    );
  };

  const sidebar = (
    <nav className="flex min-h-full flex-col gap-3 p-4">
      <div className="px-2 py-1 text-sm font-bold tracking-tight text-primary">
        AGROSS PLANNING SYSTEM
      </div>
      {groups.map(([group, groupItems]) => {
        // Ungrouped items (e.g. Dashboard) render as plain top-level leaves.
        if (!group) {
          return (
            <div key="__root" className="space-y-1">
              {groupItems.map(renderItem)}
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
              <span>{group}</span>
              <ChevronDown
                className={cn(
                  "h-3.5 w-3.5 shrink-0 transition-transform",
                  expanded ? "" : "-rotate-90",
                )}
              />
            </button>
            {expanded && <div className="space-y-1">{groupItems.map(renderItem)}</div>}
          </div>
        );
      })}
    </nav>
  );

  return (
    // Lock the viewport: the shell fills the screen and hides overflow, so each region
    // below owns its own scroll instead of the whole document body scrolling as one.
    <div className="flex h-screen overflow-hidden bg-muted/20">
      {/* Desktop sidebar — its own surface tokens + independent scroll (height: 100vh). */}
      <aside className={cn("hidden h-screen w-64 shrink-0 overflow-y-auto border-r border-sidebar-border bg-sidebar text-sidebar-foreground", !sidebarHidden && "lg:block")}>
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

      <div className="flex h-screen min-w-0 flex-1 flex-col">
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
            <div className="hidden text-right sm:block">
              <p className="text-sm font-medium leading-none">{user.name}</p>
              <p className="text-xs text-muted-foreground">@{user.username}</p>
            </div>
            {/* Account Management accounts show their optional designation, falling back to their name. Other role badges keep their existing rules. */}
            <Badge variant="secondary">{accountBadgeLabel(user.name, user.role, identity.designation, ROLE_LABELS[user.role])}</Badge>
            <LogoutButton />
          </div>
        </header>

        {/* Content — the page's single vertical scroll region. A workspace grid tab instead gives its
            OWN root a definite viewport height (see the grids) so the data grid becomes the one bounded
            scroll region and its sticky header can pin; plain pages just scroll here as normal. */}
        <main className="flex-1 overflow-y-auto">
          <div className="app-content px-4 py-4 md:px-6 md:py-6"><PermissionContext.Provider value={identity}>{children}</PermissionContext.Provider></div>
        </main>
      </div>
    </div>
  );
}

/** A sidebar item's text: its Edit Labels text when it has a `labelKey`, otherwise the fixed label. */
function NavText({ item }: { item: { label: string; labelKey?: LabelKey } }) {
  const text = useLabel(item.labelKey ?? "dealer_tags.nav.sidebar");
  return <>{item.labelKey ? text : item.label}</>;
}
