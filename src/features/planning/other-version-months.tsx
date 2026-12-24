"use client";

import { fillLabel } from "@/lib/label-fill";
import { useLabels } from "@/features/party-planning/party-labels";
import type { PlanStatus } from "./types";

const LABELS = { approved: "sales_planning.monthly.month_approved", waiting: "sales_planning.monthly.month_waiting" } as const;

/** Why a month cannot be planned again: it is already submitted or approved on another version of the same seasonal plan. */
export function OtherVersionMonths({ months }: { months: { id: string; name: string; otherVersion: { version: number; status: PlanStatus } | null }[] }) {
  const L = useLabels(LABELS);
  const taken = months.filter((m) => m.otherVersion);
  if (!taken.length) return null;
  return (
    <ul role="status" className="space-y-1 rounded-md border border-warning/40 bg-warning/10 p-3 text-xs">
      {taken.map((m) => <li key={m.id}>{fillLabel(m.otherVersion!.status === "APPROVED" ? L.approved : L.waiting, { month: m.name, version: m.otherVersion!.version })}</li>)}
    </ul>
  );
}
