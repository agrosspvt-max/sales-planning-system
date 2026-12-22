"use client";

import { useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * Remembers which selection the data on screen belongs to. While a new selection loads with the previous
 * data kept on screen (`settled` false), it keeps returning the old label; once the new data is there it
 * follows `current`. Use it for every label printed next to or inside the kept table, so old rows are
 * never captioned as the new selection.
 */
export function useShownSelection(current: string, settled: boolean): string {
  const [shown, setShown] = useState(current);
  // Adjusting state while rendering (React's documented pattern) avoids a frame with a mismatched label.
  if (settled && shown !== current) setShown(current);
  return settled ? current : shown;
}

/**
 * Names only what changed between two " · "-separated selections, so "MP · All Team Members · Kharif 2026"
 * → "All States · All Team Members · Kharif 2026" reads "MP" → "All States". Selections with a different
 * number of parts, or no difference, are returned whole.
 */
export function selectionChange(shown: string, requested: string): { shown: string; requested: string } {
  const a = shown.split(" · "), b = requested.split(" · ");
  if (a.length !== b.length) return { shown, requested };
  const changed = a.map((part, i) => part !== b[i]);
  if (!changed.some(Boolean)) return { shown, requested };
  return { shown: a.filter((_, i) => changed[i]).join(" · "), requested: b.filter((_, i) => changed[i]).join(" · ") };
}

/** "Showing November · Loading December…", announced politely. */
export function StaleStatus({ shown, requested, className }: { shown: string; requested: string; className?: string }) {
  const change = selectionChange(shown, requested);
  return (
    <p role="status" aria-live="polite" className={cn("text-xs font-medium text-muted-foreground", className)}>
      Showing {change.shown} · Loading {change.requested}…
    </p>
  );
}

/**
 * Keeps the previous result visible but dimmed and inert while the new selection loads: it can be read,
 * but nothing in it can be opened, exported or edited as if it belonged to the new selection.
 */
export function StaleRegion({ stale, children, className }: { stale: boolean; children: ReactNode; className?: string }) {
  return (
    <div inert={stale} aria-busy={stale || undefined} data-stale={stale ? "" : undefined}
      className={cn("transition-opacity duration-150 motion-reduce:transition-none", stale && "select-none opacity-50", className)}>
      {children}
    </div>
  );
}
