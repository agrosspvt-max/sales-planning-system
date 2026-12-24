"use client";

import { useMemo } from "react";
import { isQuantityMode } from "@/lib/calc";
import { fillLabel } from "@/lib/label-fill";
import { changesMonth } from "@/lib/additional-plan";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useLabels } from "@/features/party-planning/party-labels";
import { usePlanEdit } from "./plan-edit-context";
import { requestQuantities, sumKnown, type RequestQuantities } from "./additional-request-quantities";

const LABELS = {
  dealer: "sales_planning.additional.summary.dealer", product: "sales_planning.additional.summary.product", old: "sales_planning.additional.summary.old_qty",
  added: "sales_planning.additional.summary.added_qty", result: "sales_planning.additional.summary.result_qty", total: "sales_planning.additional.summary.total",
  proposed: "sales_planning.additional.summary.note_proposed", approved: "sales_planning.additional.summary.note_approved",
  month: "sales_planning.additional.summary.period_month", season: "sales_planning.additional.summary.period_season", none: "sales_planning.additional.summary.none",
  noQty: "sales_planning.additional.summary.no_quantity",
} as const;
const qty = (n: number | null) => (n === null ? "—" : String(Math.round(n)));

/**
 * Additional Plan request → Dealer Summary / Product Plan: the request grouped by dealer or by product, as Old Qty · Qty added by this request · Resulting qty. Old Qty is the
 * approved quantity of the selected month (monthly request) or season (seasonal request) — 0 for a confirmed zero target (a genuinely new dealer or product), "—" when no
 * quantity is known (amount- or NBV-only figures). A total with any unknown part is "—" too. After approval the old figure is the one the request was approved onto, so the
 * request's own addition is never counted twice.
 */
export function AdditionalRequestSummary({ by }: { by: "dealer" | "product" }) {
  const { detail, mode, cellInput } = usePlanEdit();
  const L = useLabels(LABELS);
  const monthly = !!detail.additional && changesMonth(detail.additional.planType);
  const rows = useMemo(() => {
    const lines = detail.dealers.flatMap((d) => d.lines.map((l) => ({ dealerId: d.dealerId, dealerName: d.dealerName, productId: l.productId, productName: l.effectiveProductName ?? l.productName, q: requestQuantities(mode, l.approved, cellInput(d.dealerId, l.productId)) })));
    const groups = new Map<string, { key: string; name: string; parts: RequestQuantities[] }>();
    for (const line of lines) {
      const key = by === "dealer" ? line.dealerId : line.productId;
      const g = groups.get(key) ?? { key, name: by === "dealer" ? line.dealerName : line.productName, parts: [] };
      g.parts.push(line.q);
      groups.set(key, g);
    }
    const out = [...groups.values()].map((g) => ({ key: g.key, name: g.name, q: sumKnown(g.parts) }));
    // A dealer of the request is always listed; a product only when the request or the approved plan has a quantity (or an unknown one) for it.
    return (by === "dealer" ? out : out.filter((r) => r.q.old !== 0 || r.q.added !== 0 || r.q.result !== 0)).sort((a, b) => a.name.localeCompare(b.name));
  }, [detail.dealers, mode, cellInput, by]);
  const total = sumKnown(rows.map((r) => r.q));
  const period = monthly ? fillLabel(L.month, { month: detail.additional?.monthName ?? "" }) : fillLabel(L.season, { season: detail.seasonName });
  return (
    <div className="space-y-2" data-additional-summary={by}>
      <p className="text-xs text-muted-foreground">{period} · {detail.status === "APPROVED" ? L.approved : L.proposed}{!isQuantityMode(mode) && ` · ${L.noQty}`}</p>
      <div className="w-max min-w-full max-w-3xl rounded-lg border bg-background">
        <Table numbered>
          <TableHeader><TableRow>
            <TableHead className="min-w-[200px]">{by === "dealer" ? L.dealer : L.product}</TableHead>
            <TableHead className="text-right">{L.old}</TableHead>
            <TableHead className="text-right">{L.added}</TableHead>
            <TableHead className="text-right">{L.result}</TableHead>
          </TableRow></TableHeader>
          <TableBody>
            {rows.length === 0 ? <TableRow><TableCell colSpan={5} className="py-6 text-center text-muted-foreground">{L.none}</TableCell></TableRow>
              : rows.map((r) => (
                <TableRow key={r.key} data-summary-row={r.key}>
                  <TableCell className="font-medium">{r.name}</TableCell>
                  <TableCell className="text-right tabular-nums text-muted-foreground" data-old-qty>{qty(r.q.old)}</TableCell>
                  <TableCell className="text-right tabular-nums font-semibold" data-added-qty>{qty(r.q.added)}</TableCell>
                  <TableCell className="text-right tabular-nums" data-result-qty>{qty(r.q.result)}</TableCell>
                </TableRow>
              ))}
          </TableBody>
          {rows.length > 0 && (
            <tfoot>
              <TableRow className="bg-muted/40 font-semibold">
                <TableCell />
                <TableCell>{L.total}</TableCell>
                <TableCell className="text-right tabular-nums">{qty(total.old)}</TableCell>
                <TableCell className="text-right tabular-nums">{qty(total.added)}</TableCell>
                <TableCell className="text-right tabular-nums">{qty(total.result)}</TableCell>
              </TableRow>
            </tfoot>
          )}
        </Table>
      </div>
    </div>
  );
}
