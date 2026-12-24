"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { api } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { useLabels } from "@/features/party-planning/party-labels";
import { usePlanEdit } from "./plan-edit-context";
import type { seasonalProductCandidates } from "./service.server";

const LABELS = {
  action: "sales_planning.seasonal.add_product.action", title: "sales_planning.seasonal.add_product.title", hint: "sales_planning.seasonal.add_product.hint",
  select: "sales_planning.seasonal.add_product.select", none: "sales_planning.seasonal.add_product.none", noMatch: "sales_planning.seasonal.add_product.no_match",
  cancel: "sales_planning.additional.action.cancel",
} as const;

/**
 * A draft lists the catalogue as it was when the draft was made. This adds a product that joined the catalogue later, at zero, so the officer can enter
 * its target like any other. `onAdded` gets the product, whose empty row would otherwise be folded away with the other zero rows.
 */
export function SeasonalAddProduct({ dealerId, onAdded }: { dealerId: string; onAdded: (productId: string) => void }) {
  const { detail, flush } = usePlanEdit();
  const L = useLabels(LABELS);
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [productId, setProductId] = useState("");
  const url = `/api/planning/season-plans/${detail.id}/products`;
  const candidates = useQuery({
    queryKey: ["seasonal-products", detail.id, dealerId], enabled: open, staleTime: 0,
    queryFn: () => api.get<Awaited<ReturnType<typeof seasonalProductCandidates>>>(`${url}?dealerId=${encodeURIComponent(dealerId)}`),
  });
  const add = useMutation({
    // Figures still being saved go first, so re-reading the plan never shows older ones.
    mutationFn: async (id: string) => { await flush(); await api.post(url, { productId: id }); await qc.invalidateQueries({ queryKey: ["plan", detail.id] }); return id; },
    onSuccess: id => { onAdded(id); setOpen(false); },
  });
  return <>
    <Button variant="outline" size="sm" onClick={() => { setProductId(""); add.reset(); setOpen(true); }}><Plus className="h-4 w-4" /> {L.action}</Button>
    <Dialog open={open} onOpenChange={next => { if (!add.isPending) setOpen(next); }}>
      <DialogContent><DialogHeader><DialogTitle>{L.title}</DialogTitle></DialogHeader>
        {candidates.error ? <p role="alert" className="text-sm text-destructive">{(candidates.error as Error).message}</p>
          : candidates.data?.length === 0 ? <p className="text-sm text-muted-foreground">{L.none}</p>
            : <SearchableSelect ariaLabel={L.title} placeholder={L.select} emptyText={L.noMatch} disabled={!candidates.data || add.isPending} value={productId} onChange={setProductId}
              options={(candidates.data ?? []).map(product => ({ value: product.productId, label: product.productName }))} />}
        <p className="text-xs text-muted-foreground">{L.hint}</p>
        {add.error && <p role="alert" className="text-sm text-destructive">{(add.error as Error).message}</p>}
        <DialogFooter><Button variant="outline" disabled={add.isPending} onClick={() => setOpen(false)}>{L.cancel}</Button>
          <Button disabled={!productId || add.isPending} onClick={() => add.mutate(productId)}>{L.action}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  </>;
}
