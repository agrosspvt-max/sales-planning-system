"use client";

import type { ReactNode } from "react";
import { PageHeader } from "@/components/layout/page-header";
import type { Crumb } from "@/components/layout/crumb-trail";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";

/*
 * Page-shaped loading placeholders. A route's loading.tsx and the page's own first load use the same
 * pieces, so the destination keeps one shape from the click until its data arrives. Placeholders are
 * plain bars: never a number, ₹0, an empty-state message or a status, so they can't pass for real data.
 * Headings and the status line paint at once; the bars appear after a short delay so fast or cached
 * pages never flash them (see `.skeleton-reveal` in globals.css).
 */

/** One polite announcement for the whole loading region, e.g. "Loading recovery…". */
export function LoadingStatus({ children, className }: { children: ReactNode; className?: string }) {
  return <p role="status" aria-live="polite" className={cn("text-xs text-muted-foreground", className)}>{children}</p>;
}

/** A grey placeholder bar. Width and height come from className (defaults: full width, text height). */
export function Bar({ className }: { className?: string }) {
  return <span aria-hidden="true" data-skeleton="" className={cn("block h-4 w-full animate-pulse rounded bg-muted motion-reduce:animate-none", className)} />;
}

/** Delays the bars (not the headings or the status) so a fast load never flashes them. */
export function SkeletonReveal({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("skeleton-reveal", className)}>{children}</div>;
}

/** Placeholder buttons or selects in a toolbar row. */
export function ToolbarSkeleton({ widths = ["w-40", "w-48", "w-32"], className }: { widths?: string[]; className?: string }) {
  return (
    <div aria-hidden="true" className={cn("flex flex-wrap items-center gap-2", className)}>
      {widths.map((width, index) => (
        <span key={index} className={cn("flex h-9 items-center rounded-md border bg-background px-3", width)}><Bar className="h-3" /></span>
      ))}
    </div>
  );
}

export interface SkeletonColumn {
  /** The real column heading, so the header row is already correct. */
  label: ReactNode;
  /** Tailwind width class for the placeholder bar, similar to the real values. */
  width?: string;
  numeric?: boolean;
}

// Deterministic variation so rows don't look like one repeated stripe.
const ROW_SCALE = ["", "opacity-90", "opacity-80", "opacity-90", ""];

/**
 * Placeholder body rows for an existing table header. In a `numbered` table pass `serial`: the rows get a
 * bar in the S.No column (the table's automatic numbering does not reach inside this component).
 */
export function TableSkeletonRows({ rows = 8, widths, numeric = [], serial = false }: { rows?: number; widths: string[]; numeric?: boolean[]; serial?: boolean }) {
  return (
    <>
      {Array.from({ length: rows }, (_, row) => (
        <TableRow key={row} aria-hidden="true" data-skeleton-row="" className="hover:bg-transparent">
          {serial && <TableCell className="w-14"><Bar className="h-3 w-5" /></TableCell>}
          {widths.map((width, column) => (
            <TableCell key={column} className={cn(numeric[column] && "text-right")}>
              <Bar className={cn(width, numeric[column] && "ml-auto", ROW_SCALE[(row + column) % ROW_SCALE.length])} />
            </TableCell>
          ))}
        </TableRow>
      ))}
    </>
  );
}

/** A table with its real headings and placeholder rows. `serial` adds the S.No column the real table numbers. */
export function TableSkeleton({ columns, rows = 8, serial = false, title, className }: {
  columns: SkeletonColumn[];
  rows?: number;
  serial?: boolean;
  /** Real section heading above the table, e.g. "Draft Plans". */
  title?: ReactNode;
  className?: string;
}) {
  const all: SkeletonColumn[] = serial ? [{ label: "S.No", width: "w-6" }, ...columns] : columns;
  return (
    <div className={cn("space-y-2", className)}>
      {title && <h3 className="text-sm font-semibold">{title}</h3>}
      <div className="overflow-hidden rounded-lg border bg-background">
        <Table aria-hidden="true">
          <TableHeader>
            <TableRow>
              {all.map((column, index) => <TableHead key={index} className={cn(column.numeric && "text-right")}>{column.label}</TableHead>)}
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableSkeletonRows rows={rows} widths={all.map(column => column.width ?? "w-24")} numeric={all.map(column => !!column.numeric)} />
          </TableBody>
        </Table>
      </div>
    </div>
  );
}

/** Labelled fields, for plan forms and filter panels. */
export function FormSkeleton({ fields = 6, columns = 2, className }: { fields?: number; columns?: 1 | 2 | 3; className?: string }) {
  return (
    <div aria-hidden="true" className={cn("grid gap-4 rounded-lg border bg-background p-4", columns === 2 && "sm:grid-cols-2", columns === 3 && "sm:grid-cols-3", className)}>
      {Array.from({ length: fields }, (_, index) => (
        <div key={index} className="space-y-2">
          <Bar className="h-3 w-24" />
          <span className="flex h-9 items-center rounded-md border px-3"><Bar className="h-3 w-2/3" /></span>
        </div>
      ))}
    </div>
  );
}

/** Summary cards or link cards. `titles` shows the real card titles when they are fixed. */
export function CardGridSkeleton({ cards = 4, titles, className }: { cards?: number; titles?: ReactNode[]; className?: string }) {
  const count = titles?.length ?? cards;
  return (
    <div className={cn("grid gap-3 sm:grid-cols-2 lg:grid-cols-4", className)}>
      {Array.from({ length: count }, (_, index) => (
        <div key={index} className="space-y-3 rounded-lg border bg-background p-4">
          {titles?.[index] ? <p className="text-sm font-medium text-muted-foreground">{titles[index]}</p> : <Bar className="h-3 w-24" />}
          <Bar className="h-6 w-20" />
        </div>
      ))}
    </div>
  );
}

/** Pill/segmented navigation with its real labels (for example Create New Plan | View Plans). */
export function SegmentSkeleton({ items, active = 0 }: { items: ReactNode[]; active?: number }) {
  return (
    <div aria-hidden="true" className="inline-flex rounded-md border bg-background p-0.5 text-sm">
      {items.map((item, index) => (
        <span key={index} className={cn("rounded px-3 py-1.5 font-medium", index === active ? "bg-primary text-primary-foreground" : "text-muted-foreground")}>{item}</span>
      ))}
    </div>
  );
}

/** Underlined tabs with their real labels. */
export function TabsSkeleton({ items, active = 0 }: { items: ReactNode[]; active?: number }) {
  return (
    <div aria-hidden="true" className="flex flex-wrap gap-1 border-b">
      {items.map((item, index) => (
        <span key={index} className={cn("border-b-2 px-3 py-2 text-sm font-medium", index === active ? "border-primary text-foreground" : "border-transparent text-muted-foreground")}>{item}</span>
      ))}
    </div>
  );
}

/**
 * The whole destination page: its real header (title, breadcrumbs, Back), one loading announcement and
 * the page-specific body. The header is the same component the page renders, so nothing moves when the
 * real page replaces this.
 */
export function PageSkeleton({ title, subtitle, crumbs, status, actions, pinned, children, className }: {
  title: ReactNode;
  subtitle?: ReactNode;
  crumbs?: Crumb[];
  /** Short and specific: "Loading recovery…". */
  status: string;
  /** Placeholder widths for the header's action buttons. */
  actions?: string[];
  pinned?: boolean;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("space-y-5", className)} aria-busy="true">
      <PageHeader title={title} subtitle={subtitle} crumbs={crumbs} pinned={pinned}
        actions={actions?.length ? <ToolbarSkeleton widths={actions} /> : undefined} />
      <LoadingStatus>{status}</LoadingStatus>
      {children && <SkeletonReveal className="space-y-5">{children}</SkeletonReveal>}
    </div>
  );
}
