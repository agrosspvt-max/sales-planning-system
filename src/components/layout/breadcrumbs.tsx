"use client";

import { Fragment, useContext } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ChevronRight } from "lucide-react";
import { PermissionContext } from "@/features/accounts/permission-ui";
import { useLabelResolver } from "@/features/labels/label-ui";
import { navForRole, SECTION_LABEL_KEYS } from "@/features/navigation/nav";

function titleize(segment: string): string {
  return segment
    .replace(/-/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

export function Breadcrumbs() {
  const pathname = usePathname();
  const t = useLabelResolver();
  const identity = useContext(PermissionContext);
  // A page in the sidebar shows its place there (Section > Combined entry > Page), whatever its address looks like.
  const entry = navForRole(identity.role, true, identity.permissions, true)
    .find((item) => (item.children ?? [item]).some((page) => page.href === pathname));
  const page = entry && (entry.children ?? [entry]).find((item) => item.href === pathname);

  const segments = pathname.split("/").filter(Boolean);
  const crumbs: { label: string; href?: string; last: boolean }[] = entry && page
    ? [
        ...(entry.group ? [{ label: t(SECTION_LABEL_KEYS[entry.group]!), last: false }] : []),
        ...(entry.labelKey !== page.labelKey ? [{ label: t(entry.labelKey), href: entry.href === pathname ? undefined : entry.href, last: false }] : []),
        { label: t(page.labelKey), last: true },
      ]
    : segments.map((segment, index) => ({
        label: titleize(segment),
        href: "/" + segments.slice(0, index + 1).join("/"),
        last: index === segments.length - 1,
      }));

  return (
    <nav className="flex flex-wrap items-center gap-1 text-sm text-muted-foreground">
      {crumbs.map((crumb, index) => (
        <Fragment key={index}>
          {crumb.last || !crumb.href ? (
            <span className={crumb.last ? "font-medium text-foreground" : ""}>{crumb.label}</span>
          ) : (
            <Link href={crumb.href} className="hover:text-foreground">
              {crumb.label}
            </Link>
          )}
          {!crumb.last && <ChevronRight className="h-3.5 w-3.5" />}
        </Fragment>
      ))}
    </nav>
  );
}
