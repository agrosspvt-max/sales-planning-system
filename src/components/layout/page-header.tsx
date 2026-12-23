"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { cn } from "@/lib/utils";
import { Breadcrumbs } from "./breadcrumbs";
import { BackButton } from "./back-button";
import { CrumbTrail, buildProfileCrumbs, type Crumb } from "./crumb-trail";
import { useLabelResolver } from "@/features/labels/label-ui";
import { useNavHistory } from "@/features/navigation/history";
import { routeParent } from "@/features/navigation/route-parents";
import { readProfileOrigin, profileKindLabel } from "@/features/navigation/profile-context";

interface PageHeaderProps {
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  /** Action buttons (Save, Import, Export, Approve, …), shown top-right. */
  actions?: React.ReactNode;
  /** Explicit logical parent for the Back button. Defaults to the route-parent map. */
  backTo?: string;
  /** Force show/hide the Back button. Defaults to "show when a logical parent exists". */
  showBack?: boolean;
  /** Show the breadcrumb trail. Default true. */
  showBreadcrumbs?: boolean;
  /** Explicit breadcrumb trail (profile pages). Overrides the path-based default. */
  crumbs?: Crumb[];
  className?: string;
  /** Default true: the header stays pinned (sticky, glass) at the top of the content area. A page whose own table column headings should be the pinned element passes false, so this header scrolls away with the page. "desktop" pins it only where the screen is wide and tall enough; on phones it scrolls away. */
  pinned?: boolean | "desktop";
  /** Optional secondary toolbar (filters, tabs) that stays sticky with the header. */
  children?: React.ReactNode;
}

/**
 * Reusable sticky page header with centralized navigation resolution.
 *
 * Back + breadcrumbs resolve by priority:
 *   1. explicit `crumbs` prop (a profile page defining its own hierarchy),
 *   2. profile context in the URL (a child page launched FROM a profile),
 *   3. path-based default (route-parent + segment breadcrumbs).
 * This means any page that already renders a PageHeader inherits correct, context-aware
 * Back/breadcrumbs with no per-page code.
 */
export function PageHeader({
  title,
  subtitle,
  actions,
  backTo,
  showBack,
  showBreadcrumbs = true,
  crumbs,
  className,
  pinned = true,
  children,
}: PageHeaderProps) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const origin = readProfileOrigin(searchParams);
  const t = useLabelResolver();

  // Resolve breadcrumbs + back target from the priority order above.
  let resolvedCrumbs: Crumb[] | null = null;
  let backHref: string | undefined = backTo;
  let backLabel = "Back";

  if (crumbs && crumbs.length) {
    resolvedCrumbs = crumbs;
    const prev = [...crumbs].reverse().find((c) => c.href);
    backHref = backTo ?? prev?.href;
    backLabel = prev ? `Back to ${prev.labelKey ? t(prev.labelKey) : prev.label}` : "Back";
  } else if (origin) {
    resolvedCrumbs = buildProfileCrumbs(origin);
    backHref = origin.href;
    backLabel = `Back to ${profileKindLabel(origin.kind)}`;
  }

  const { canBack } = useNavHistory();
  const hasParent = resolvedCrumbs != null || backTo != null || routeParent(pathname) != null;
  const back = showBack ?? (hasParent || (canBack && pathname !== "/dashboard"));

  return (
    <div
      className={cn(
        // Compact on phones (dense data app), full spacing from md up so desktop is unchanged.
        "-mx-4 -mt-4 mb-2 border-b bg-muted/20 px-4 py-2 md:-mx-6 md:-mt-6 md:mb-4 md:px-6 md:py-3",
        pinned && "top-0 z-20 backdrop-blur",
        pinned === true && "sticky",
        pinned === "desktop" && "[@media(min-width:768px)_and_(min-height:500px)]:sticky",
        className,
      )}
    >
      {(back || showBreadcrumbs) && (
        <div className="mb-0.5 flex items-center gap-2 md:mb-1.5">
          {back && <BackButton to={backHref} label={backLabel} />}
          {showBreadcrumbs && (resolvedCrumbs ? <CrumbTrail crumbs={resolvedCrumbs} /> : <Breadcrumbs />)}
        </div>
      )}
      <div className="flex flex-wrap items-start justify-between gap-2 md:gap-3">
        <div className="min-w-0">
          <h1 className="truncate text-lg font-semibold tracking-tight md:text-2xl">{title}</h1>
          {/* Subtitle kept (not hidden) but tighter + smaller on phones; clamped to one line there. */}
          {subtitle && <div className="mt-0 line-clamp-1 text-xs text-muted-foreground md:mt-0.5 md:line-clamp-none md:text-sm">{subtitle}</div>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {children && <div className="mt-2 md:mt-3">{children}</div>}
    </div>
  );
}
