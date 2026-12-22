"use client";

import { cn } from "@/lib/utils";
import { useLabel } from "@/features/labels/label-ui";
import type { LabelKey } from "@/features/labels/labels";

/** One short line under a tab row saying what the open tab is for (Edit Labels: "Tab Descriptions"). */
export function TabHelp({ k, className }: { k: LabelKey; className?: string }) {
  const text = useLabel(k);
  if (!text.trim()) return null;
  return <p className={cn("text-sm text-muted-foreground", className)} data-tab-help={k}>{text}</p>;
}
