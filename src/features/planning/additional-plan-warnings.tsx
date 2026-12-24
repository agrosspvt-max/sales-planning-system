"use client";

import { useState } from "react";
import { formatCurrency } from "@/lib/utils";
import { fillLabel } from "@/lib/label-fill";
import { isQuantityMode, type PlanningMode } from "@/lib/calc";
import { additionWarnings, type IssueCode } from "@/lib/additional-plan";
import { useLabels } from "@/features/party-planning/party-labels";
import { usePlanEdit } from "./plan-edit-context";
import type { PlanDetail } from "./types";

const LABELS = {
  title: "sales_planning.additional.warn.title", noSeason: "sales_planning.additional.warn.no_season", overSeason: "sales_planning.additional.warn.over_season", waiting: "sales_planning.additional.warn.waiting", more: "sales_planning.additional.warn.more",
  carried: "sales_planning.additional.warn.carried", carriedLine: "sales_planning.additional.warn.carried_line",
} as const;
const SHOWN = 4;
const NO_TARGET = new Set<IssueCode>(["season_closed", "seasonal_required", "month_closed", "month_not_approved", "units_differ"]);
const amount = (mode: PlanningMode, n: number) => (isQuantityMode(mode) ? String(Math.round(n)) : formatCurrency(n));

function Notice({ title, lines, more }: { title: string; lines: string[]; more: string }) {
  const [all, setAll] = useState(false);
  if (!lines.length) return null;
  return <div role="status" className="rounded-md border border-warning/40 bg-warning/10 p-3 text-sm" data-plan-warning>
    <p className="font-medium">{title}</p>
    <ul className="mt-1 max-h-40 list-disc space-y-0.5 overflow-auto pl-5">{(all ? lines : lines.slice(0, SHOWN)).map((line, i) => <li key={i}>{line}</li>)}</ul>
    {!all && lines.length > SHOWN && <button type="button" className="mt-1 text-xs font-medium underline" onClick={() => setAll(true)}>{fillLabel(more, { count: lines.length - SHOWN })}</button>}
  </div>;
}

/** What the officer and the approver should notice in this request. It follows the figures as they are typed, and never blocks. */
export function RequestWarnings() {
  const { detail, mode, cellInput } = usePlanEdit();
  const L = useLabels(LABELS);
  const request = detail.additional;
  // Without a live plan behind it (approved, season or month closed) a missing season target means "not known", not "none".
  const planType = detail.status !== "APPROVED" && !request?.issues.some(issue => NO_TARGET.has(issue.code)) ? request?.planType : undefined;
  const products = (names: string[]) => names.slice(0, SHOWN).join(", ") + (names.length > SHOWN ? ` ${fillLabel(L.more, { count: names.length - SHOWN })}` : "");
  const lines = detail.dealers.flatMap(dealer => dealer.lines.map(line => ({ planType,
    dealer: dealer.dealerName, product: line.effectiveProductName ?? line.productName, addition: cellInput(dealer.dealerId, line.productId), pending: line.approved?.pending, month: line.approved?.month,
  })));
  return <Notice title={L.title} more={L.more} lines={additionWarnings(lines).map(w => w.kind === "no_season"
    ? fillLabel(L.noSeason, { dealer: w.dealer, products: products(w.products), month: request?.monthName ?? "" })
    : w.kind === "over_season"
    ? fillLabel(L.overSeason, { dealer: w.dealer, product: w.product, total: amount(mode, w.total), target: amount(mode, w.target) })
    : fillLabel(L.waiting, { dealer: w.dealer, product: w.product, quantity: amount(mode, w.quantity) }))} />;
}

/** On a seasonal version still being edited or reviewed: the approved additions it will receive when it is approved. */
export function CarriedAdditionsNotice({ carried }: { carried: PlanDetail["carriedAdditions"] }) {
  const L = useLabels(LABELS);
  return <Notice title={L.carried} more={L.more} lines={(carried ?? []).map(c => fillLabel(L.carriedLine, { dealer: c.dealerName, product: c.productName, quantity: amount(c.mode, c.quantity) }))} />;
}
