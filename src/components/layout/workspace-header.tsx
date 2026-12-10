"use client";

import { Fragment, useState } from "react";
import { Info } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { BackButton } from "./back-button";

export interface WorkspaceDetail {
  label: string;
  value: React.ReactNode;
}

/**
 * Slim one-row header for the planning workspaces (sales and recovery plans): Back, a short title
 * (e.g. "Officer · Month"), the status, the page's actions and an info button. Everything else
 * (season, cutoff, version, Tally refresh…) lives in the info dialog, so the grid gets the space.
 */
export function WorkspaceHeader({
  backTo,
  kind,
  title,
  status,
  actions,
  details,
  infoTitle = "Plan details",
  indicator,
  children,
}: {
  backTo?: string;
  /** Which planning area this is (e.g. "Sales Planning", "Recovery Planning"), shown before the title. */
  kind?: string;
  title: React.ReactNode;
  status?: React.ReactNode;
  /** Buttons shown before the info button (Submit, Approve, Transfer…). */
  actions?: React.ReactNode;
  /** Label / value rows shown at the top of the info dialog. */
  details: WorkspaceDetail[];
  infoTitle?: string;
  /** Small marker next to the info button (e.g. a Tally refresh in progress). */
  indicator?: React.ReactNode;
  /** Extra info-dialog content (e.g. Tally refresh controls). */
  children?: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b pb-2">
      <BackButton to={backTo} iconOnly className="ml-0 shrink-0" />
      {kind && <span className="shrink-0 rounded-md bg-muted px-1.5 py-0.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{kind}</span>}
      <h1 className="min-w-0 truncate text-sm font-semibold">{title}</h1>
      {status}
      <div className="ml-auto flex flex-wrap items-center gap-2">
        {actions}
        {indicator}
        <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={infoTitle} title={infoTitle} onClick={() => setOpen(true)}>
          <Info className="h-4 w-4" />
        </Button>
      </div>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{infoTitle}</DialogTitle>
          </DialogHeader>
          <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm">
            {details.map((d) => (
              <Fragment key={d.label}>
                <dt className="text-muted-foreground">{d.label}</dt>
                <dd>{d.value}</dd>
              </Fragment>
            ))}
          </dl>
          {children && <div className="space-y-3 border-t pt-4 text-sm">{children}</div>}
        </DialogContent>
      </Dialog>
    </div>
  );
}
