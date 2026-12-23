"use client";
import { useNavHistory } from "@/features/navigation/history";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CrumbTrail, type Crumb } from "@/components/layout/crumb-trail";

/**
 * The compact top of an OPENED Seasonal / Monthly plan (Recovery Planning's workspace style): a Back link to the plan's own list section, the breadcrumbs, and — only when they
 * apply — the notes that used to ride in the subtitle (another officer's plan, closed season). No title, subtitle, mode switch or Seasonal | Monthly tabs: those belong to the lists.
 * A direct visit falls back to the stage list. An in-app visit returns to its origin.
 */
export function PlanDetailBar({ crumbs, backHref, backLabel, notes = [] }: { crumbs: Crumb[]; backHref: string; backLabel: string; notes?: string[] }) {
  const { previous, back } = useNavHistory();
  const label = previous && previous !== backHref ? "Back" : backLabel;
  return (
    <div className="space-y-1" data-testid="plan-detail-bar">
      <div className="flex flex-wrap items-center gap-2">
        <Button asChild variant="ghost" size="sm" className="-ml-2 h-8 gap-1 px-2 text-muted-foreground">
          <Link href={previous || backHref} aria-label={label} onClick={(event) => {
            if (!previous || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            event.preventDefault(); back(backHref);
          }}><ArrowLeft className="h-4 w-4" />{label}</Link>
        </Button>
        <CrumbTrail crumbs={crumbs} />
      </div>
      {notes.filter(Boolean).map((note) => <p key={note} className="text-xs text-muted-foreground" role="note">{note.trim()}</p>)}
    </div>
  );
}
