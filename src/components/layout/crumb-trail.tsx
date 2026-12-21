"use client";

import { Fragment } from "react";
import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { useLabelResolver } from "@/features/labels/label-ui";
import type { LabelKey } from "@/features/labels/labels";
import type { ProfileOrigin } from "@/features/navigation/profile-context";

export interface Crumb {
  label: string;
  /** Editable text for a page name; `label` is its default. */
  labelKey?: LabelKey;
  href?: string;
}

/** Parent crumbs shared by every person / dealer page. */
export const TEAM_DIRECTORY_CRUMB: Crumb = { label: "Team Directory", labelKey: "nav.team_directory", href: "/masters/users" };
export const DEALERS_CRUMB: Crumb = { label: "Dealers", labelKey: "nav.hub.dealers", href: "/masters/dealers" };

/** Renders an explicit breadcrumb trail (reused by profile pages and context-launched pages). */
export function CrumbTrail({ crumbs }: { crumbs: Crumb[] }) {
  const t = useLabelResolver();
  return (
    <nav className="flex flex-wrap items-center gap-1 text-sm text-muted-foreground">
      {crumbs.map((c, i) => {
        const text = c.labelKey ? t(c.labelKey) : c.label;
        const last = i === crumbs.length - 1;
        return (
          <Fragment key={`${c.label}-${i}`}>
            {last || !c.href ? (
              <span className={last ? "font-medium text-foreground" : ""}>{text}</span>
            ) : (
              <Link href={c.href} className="hover:text-foreground">
                {text}
              </Link>
            )}
            {!last && <ChevronRight className="h-3.5 w-3.5" />}
          </Fragment>
        );
      })}
    </nav>
  );
}

/**
 * Build the breadcrumb trail for a page reached from a profile:
 *   Team Directory|Dealers > <Name> > <Current Page>
 * Derived entirely from the origin, so every child page shows a consistent hierarchy.
 */
export function buildProfileCrumbs(origin: ProfileOrigin): Crumb[] {
  const segs = origin.href.split("/").filter(Boolean); // ["masters","users","<id>"]
  const resource = segs[1] ?? "users";
  const crumbs: Crumb[] = [
    resource === "users" ? TEAM_DIRECTORY_CRUMB : resource === "dealers" ? DEALERS_CRUMB : { label: resource, href: `/masters/${resource}` },
    { label: origin.label, href: origin.href },
  ];
  if (origin.pageLabel) crumbs.push({ label: origin.pageLabel });
  return crumbs;
}
