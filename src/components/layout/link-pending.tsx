"use client";

import { useLinkStatus } from "next/link";
import { cn } from "@/lib/utils";

/**
 * Put inside a next/link: shows at once that this link's page is on its way (until the navigation
 * finishes, fails, is replaced by another click or the user goes Back). The parent link can style
 * itself with `has-[[data-link-pending]]:…`. Screen readers hear the destination's own loading status.
 */
export function LinkPending({ className }: { className?: string }) {
  const { pending } = useLinkStatus();
  return (
    <span aria-hidden="true" data-link-pending={pending ? "" : undefined}
      className={cn("ml-auto h-2 w-2 shrink-0 rounded-full", pending ? "animate-pulse bg-current motion-reduce:animate-none" : "invisible", className)} />
  );
}
