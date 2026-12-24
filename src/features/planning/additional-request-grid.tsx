"use client";

import { useMemo } from "react";
import { cn, formatCurrency } from "@/lib/utils";
import { fillLabel } from "@/lib/label-fill";
import { isQuantityMode, sumFlex, type FlexFigures } from "@/lib/calc";
import { changeFigures, changesMonth } from "@/lib/additional-plan";
import { useCategories } from "@/lib/use-categories";
import { ProductName } from "@/components/ui/product-name";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { SectionColgroup } from "@/components/ui/table-group";
import { LabelSectionHeaderRow, Th, useLabel, type LabelSection } from "@/features/labels/label-ui";
import { useLabels } from "@/features/party-planning/party-labels";
import { AdditionInput } from "./addition-input";
import { usePlanEdit } from "./plan-edit-context";
import { ProductRows } from "./product-rows";
import type { PlanLineDetail } from "./types";

const LABELS = {
  now: "sales_planning.additional.grid.now", newProduct: "sales_planning.additional.grid.new_product", total: "sales_planning.additional.grid.dealer_total",
  toAdd: "sales_planning.additional.grid.quantity_to_add", negative: "sales_planning.additional.grid.negative",
  more: "sales_planning.additional.msg.more_products", unchanged: "sales_planning.additional.msg.unchanged_products", fewer: "sales_planning.additional.msg.fewer_products",
} as const;
const qty = (n: number | null) => (n === null ? "—" : String(Math.round(n)));
/** The input's own wording: a season planned by value has no quantity to add. */
const TO_ADD = {
  PACK_SIZE: "sales_planning.additional.grid.quantity_to_add", TOTAL_QUANTITY: "sales_planning.additional.grid.quantity_to_add",
  AMOUNT: "sales_planning.additional.grid.amount_to_add", NBV: "sales_planning.additional.grid.nbv_to_add",
} as const;
const money = (n: number | null) => (n === null ? "—" : formatCurrency(n));

/**
 * One dealer of an Additional Plan request, in the season's own planning mode: the old total beside the product, what to add, and what the
 * target becomes. It edits through the same plan-edit context (cells, pack sizes, rates, autosave) as the Seasonal Dealer Plan; only the additions are
 * entered and stored. The officer and the approver see the same columns.
 */
export function AdditionalRequestGrid({ dealerId }: { dealerId: string }) {
  const { detail, mode, packMode, packColumns, editable, setPack, setValue, cellAt, cellInput } = usePlanEdit();
  const L = useLabels(LABELS);
  const toAdd = useLabel(TO_ADD[mode]);
  const categories = useCategories();
  const dealer = detail.dealers.find(d => d.dealerId === dealerId);
  const quantityMode = isQuantityMode(mode);
  const monthly = !!detail.additional && changesMonth(detail.additional.planType);
  const newDealer = detail.additional?.dealerType === "NEW";
  const figureColumns = (quantityMode ? 1 : 0) + 2;

  const oldTotal = (l: PlanLineDetail) => (l.approved ? l.approved.current : 0);
  const figures = (l: PlanLineDetail) => changeFigures(mode, oldTotal(l), cellInput(dealerId, l.productId), l.rate, l.nbvPercent);
  const totals = useMemo(() => {
    const rows = (dealer?.lines ?? []).map(l => ({ l, f: changeFigures(mode, l.approved ? l.approved.current : 0, cellInput(dealerId, l.productId), l.rate, l.nbvPercent) }));
    const month = (get: (m: NonNullable<NonNullable<PlanLineDetail["approved"]>["month"]>) => number) => rows.reduce((sum, { l }) => sum + (l.approved?.month ? get(l.approved.month) : 0), 0);
    // One unknown old total makes the sums unknown too, rather than quietly too small.
    const known = rows.every(r => r.l.approved?.current !== null) ? rows : [];
    return {
      current: sumFlex(known.map(r => r.f.current)), addition: sumFlex(rows.map(r => r.f.addition)), total: sumFlex(known.map(r => r.f.total)),
      seasonTarget: month(m => m.seasonTarget), planned: month(m => m.plannedAllMonths), seasonSales: month(m => m.seasonSales), monthSales: month(m => m.monthSales),
    };
  }, [dealer, dealerId, mode, cellInput]);

  if (!dealer) return null;
  // Live context for deciding; an approved request keeps only what was approved, so there is nothing to show then.
  const showMonth = monthly && dealer.lines.some(l => l.approved?.month);
  const sections: LabelSection[] = [
    { labelKey: "sales_planning.additional.grid.current", span: quantityMode ? 3 : 2, tone: "slate" },
    ...(packMode && packColumns.length ? [{ labelKey: "sales_planning.additional.grid.quantity_to_add" as const, span: packColumns.length, tone: "purple" as const }] : []),
    { labelKey: "sales_planning.additional.grid.addition", span: figureColumns, tone: "blue" },
    { labelKey: "sales_planning.additional.grid.total", span: figureColumns, tone: "green" },
    ...(showMonth ? [{ labelKey: "sales_planning.additional.grid.season_context" as const, span: 5, tone: "amber" as const }] : []),
  ];
  const columns = 1 + sections.reduce((sum, section) => sum + section.span, 0);
  const unit = (n: number) => (quantityMode ? qty(n) : formatCurrency(n));
  const heads = (entry: boolean) => <>
    {quantityMode && <Th labelKey={entry && mode === "TOTAL_QUANTITY" ? TO_ADD[mode] : "seasonal.totalQty"} className="text-right" />}
    <Th labelKey={entry && mode === "AMOUNT" ? TO_ADD[mode] : "col.amount"} className="text-right" />
    <Th labelKey={entry && mode === "NBV" ? TO_ADD[mode] : "col.nbv"} className="text-right" />
  </>;
  // Old Total is always the second column, in the season's own unit; the other figures of the approved target follow it.
  const oldCells = (f: FlexFigures, className?: string) => <>
    <TableCell data-old-total className="text-right font-semibold tabular-nums">{quantityMode ? qty(f.totalQty) : money(mode === "AMOUNT" ? f.amount : f.nbv)}</TableCell>
    {mode !== "AMOUNT" && <TableCell className={cn("text-right tabular-nums", className)}>{money(f.amount)}</TableCell>}
    {mode !== "NBV" && <TableCell className={cn("text-right tabular-nums", className)}>{money(f.nbv)}</TableCell>}
  </>;
  const cells = (f: FlexFigures, className?: string) => <>
    {quantityMode && <TableCell className={cn("text-right tabular-nums", className)}>{qty(f.totalQty)}</TableCell>}
    <TableCell className={cn("text-right tabular-nums", className)}>{money(f.amount)}</TableCell>
    <TableCell className={cn("text-right tabular-nums", className)}>{money(f.nbv)}</TableCell>
  </>;
  const entry = (l: PlanLineDetail) => <AdditionInput label={`${toAdd}: ${l.productName}`} whole={quantityMode} disabled={!editable} negativeText={L.negative}
    className="ml-auto w-28 text-right" value={cellAt(dealerId, l.productId).value} onValue={n => setValue(dealerId, l.productId, n)} />;

  return <div className="w-max min-w-full rounded-lg border bg-background">
    <Table stickyFirstColumn stickyHeader stickyFooter externalScroll>
      <SectionColgroup leading={1} sections={sections} />
      <TableHeader>
        <LabelSectionHeaderRow leading={1} sections={sections} />
        <TableRow>
          <Th labelKey="col.product" className="min-w-[160px]" />
          <Th labelKey="sales_planning.additional.grid.old_total" className="text-right" />
          {mode !== "AMOUNT" && <Th labelKey="col.amount" className="text-right" />}
          {mode !== "NBV" && <Th labelKey="col.nbv" className="text-right" />}
          {packMode && packColumns.map(pack => <TableHead key={pack.id} className="text-center">{pack.name}</TableHead>)}
          {heads(true)}
          {heads(false)}
          {showMonth && <>
            <Th labelKey="sales_planning.additional.grid.season_target" className="text-right text-muted-foreground" />
            <Th labelKey="monthly.plannedAllMonths" className="text-right text-muted-foreground" />
            <Th labelKey="monthly.remaining" className="text-right text-muted-foreground" />
            <Th labelKey="sales_planning.additional.grid.season_sales" className="text-right text-muted-foreground" />
            <Th labelKey="sales_planning.additional.grid.month_sales" className="text-right text-muted-foreground" />
          </>}
        </TableRow>
      </TableHeader>
      <TableBody>
        <ProductRows rows={dealer.lines} columns={columns} scope={`${detail.id}|${dealerId}`} nameOf={l => l.effectiveProductName ?? l.productName} idOf={l => l.productId}
          // While editing, planned products stay in view; a reviewer first sees only what is being asked for.
          hasValues={l => cellInput(dealerId, l.productId) > 0 || (editable && oldTotal(l) !== 0)}
          // A dealer with nothing planned yet (new, or moved from another officer) starts with the whole catalogue.
          startExpanded={editable && (newDealer || !dealer.lines.some(l => oldTotal(l) !== 0))} moreLabel={count => fillLabel(editable ? L.more : L.unchanged, { count })} lessLabel={L.fewer}>
          {l => {
            const f = figures(l);
            const added = cellInput(dealerId, l.productId) > 0;
            const month = l.approved?.month;
            return <TableRow key={l.productId} data-changed={added || undefined}>
              <TableCell className="font-medium">
                <ProductName name={l.effectiveProductName ?? l.productName} nbvPercent={l.nbvPercent} categories={categories} isClearance={l.isClearance} clearanceQty={l.clearanceQty}>
                  {added && !newDealer && oldTotal(l) === 0 && <Badge variant="secondary" className="ml-2 align-middle text-[10px]">{L.newProduct}</Badge>}
                </ProductName>
                <div className="hidden text-xs text-muted-foreground sm:block">{l.technicalName}</div>
              </TableCell>
              {oldCells(f.current, "text-muted-foreground")}
              {packMode && packColumns.map(pack => {
                const approved = l.approved?.packs[pack.id] ?? 0;
                return <TableCell key={pack.id} className="p-1 text-center">
                  <AdditionInput label={`${toAdd}: ${l.productName} ${pack.name}`} whole disabled={!editable} negativeText={L.negative} className="mx-auto w-16 text-center"
                    value={cellAt(dealerId, l.productId).packs[pack.id] ?? 0} onValue={n => setPack(dealerId, l.productId, pack.id, n)} />
                  {approved > 0 && <div className="text-[10px] text-muted-foreground">{fillLabel(L.now, { n: approved })}</div>}
                </TableCell>;
              })}
              {quantityMode && <TableCell className={cn("text-right tabular-nums", mode === "TOTAL_QUANTITY" && "p-1", added && "font-semibold")}>{mode === "TOTAL_QUANTITY" ? entry(l) : qty(f.addition.totalQty)}</TableCell>}
              <TableCell className={cn("text-right tabular-nums", mode === "AMOUNT" && "p-1", added && "font-semibold")}>{mode === "AMOUNT" ? entry(l) : money(f.addition.amount)}</TableCell>
              <TableCell className={cn("text-right tabular-nums", mode === "NBV" && "p-1", added && "font-semibold")}>{mode === "NBV" ? entry(l) : money(f.addition.nbv)}</TableCell>
              {cells(f.total, added ? "font-semibold" : undefined)}
              {showMonth && [month?.seasonTarget ?? 0, month?.plannedAllMonths ?? 0, (month?.seasonTarget ?? 0) - (month?.plannedAllMonths ?? 0), month?.seasonSales ?? 0, month?.monthSales ?? 0]
                .map((n, i) => <TableCell key={i} className="text-right tabular-nums text-muted-foreground">{unit(n)}</TableCell>)}
            </TableRow>;
          }}
        </ProductRows>
      </TableBody>
      <tfoot>
        <TableRow className="bg-muted/40 font-semibold">
          <TableCell>{L.total}</TableCell>
          {oldCells(totals.current)}
          {packMode && packColumns.length > 0 && <TableCell colSpan={packColumns.length} />}
          {cells(totals.addition)}
          {cells(totals.total)}
          {showMonth && [totals.seasonTarget, totals.planned, totals.seasonTarget - totals.planned, totals.seasonSales, totals.monthSales]
            .map((n, i) => <TableCell key={i} className="text-right tabular-nums">{unit(n)}</TableCell>)}
        </TableRow>
      </tfoot>
    </Table>
  </div>;
}
