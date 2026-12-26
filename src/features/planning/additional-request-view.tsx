"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Role } from "@prisma/client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { api } from "@/lib/api-client";
import { formatDate } from "@/lib/utils";
import { fillLabel } from "@/lib/label-fill";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { WorkspaceHeader } from "@/components/layout/workspace-header";
import { useLabels } from "@/features/party-planning/party-labels";
import { AutosaveStatus } from "./autosave-status";
import { AdditionalRequestGrid } from "./additional-request-grid";
import { AdditionalRequestSummary } from "./additional-request-summary";
import { RequestWarnings } from "./additional-plan-warnings";
import { AdditionalRequestName, useRequestTypeLabels } from "./additional-request-name";
import { detailDealerHasQty } from "./dealer-completion";
import { PlanActions } from "./plan-actions";
import { PlanEditProvider, usePlanEdit } from "./plan-edit-context";
import { PlanHistory } from "./plan-history";
import { StatusBadge } from "./status-badge";
import type { PlanDetail } from "./types";
import type { requestDealerOptions } from "./additional-plan.server";

const root = "/api/planning/season-plans/additional";
const LABELS = {
  crumb: "sales_planning.additional.crumb", dealer: "sales_planning.additional.field.dealer", chooseDealer: "sales_planning.additional.field.choose_dealer",
  noDealer: "sales_planning.additional.field.no_dealer", approvedOn: "sales_planning.additional.field.approved_on",
  addDealer: "sales_planning.additional.action.add_dealer", remove: "sales_planning.additional.action.remove", deleteDraft: "sales_planning.additional.action.delete", cancel: "sales_planning.additional.action.cancel",
  addNew: "sales_planning.additional.msg.add_new", chooseExisting: "sales_planning.additional.msg.choose_existing", noExisting: "sales_planning.additional.msg.no_existing",
  review: "sales_planning.additional.msg.review", approved: "sales_planning.additional.msg.approved", returned: "sales_planning.additional.msg.returned", rejected: "sales_planning.additional.msg.rejected",
  history: "sales_planning.additional.msg.history", saved: "sales_planning.autosave.saved",
  removeTitle: "sales_planning.additional.remove.title", removeBody: "sales_planning.additional.remove.body",
  deleteTitle: "sales_planning.additional.delete.title", deleteBody: "sales_planning.additional.delete.body",
  addTitle: "sales_planning.additional.add.title", addSelect: "sales_planning.additional.add.select", addNone: "sales_planning.additional.add.none", addNoneHint: "sales_planning.additional.add.none_hint",
  season: "sales_planning.additional.col.season", officer: "sales_planning.additional.col.officer", dealerType: "sales_planning.additional.col.dealer_type",
  planType: "sales_planning.additional.col.plan_type", month: "sales_planning.additional.col.month",
  viewEntry: "sales_planning.additional.view.entry", viewDealers: "sales_planning.additional.view.dealer_summary", viewProducts: "sales_planning.additional.view.product_plan",
  viewGroup: "sales_planning.additional.view.group", seasonClosed: "sales_planning.additional.field.season_closed", both: "sales_planning.additional.msg.both",
} as const;
type RequestView = "entry" | "dealers" | "products";
/** The wording of every reason a request can be stopped for (the server sends the code and its values). */
const ISSUES = {
  seasonal_required: "sales_planning.additional.error.seasonal_required", month_closed: "sales_planning.additional.error.month_closed", month_not_approved: "sales_planning.additional.error.month_not_approved",
  dealer_unverified: "sales_planning.additional.error.dealer_unverified", dealer_unavailable: "sales_planning.additional.error.dealer_unavailable", dealer_empty: "sales_planning.additional.error.dealer_empty",
  season_closed: "sales_planning.additional.error.season_closed", nothing_requested: "sales_planning.additional.error.nothing_requested", product_unavailable: "sales_planning.additional.error.product_unavailable",
  mode_mismatch: "sales_planning.additional.error.mode_mismatch", month_mode_changed: "sales_planning.additional.error.month_mode_changed", units_differ: "sales_planning.additional.error.units_differ",
} as const;

export const additionalTabOf = (status: PlanDetail["status"]) => status === "APPROVED" ? "approved" : status === "PENDING_RM" || status === "PENDING_ADMIN" ? "submitted" : "draft";

/** One Additional Plan request: the officer's editor and the approver's review are the same screen. */
export function AdditionalRequestView({ detail, role, userId }: { detail: PlanDetail; role: Role; userId: string }) {
  // Removing a dealer starts a fresh set of cells, so adding them again never brings back figures that were deleted.
  const [generation, setGeneration] = useState(0);
  const [dealerId, setDealerId] = useState("");
  return <PlanEditProvider key={`${detail.id}|${generation}`} detail={detail}>
    <RequestEditor detail={detail} role={role} userId={userId} dealerId={dealerId} setDealerId={setDealerId} onRemoved={() => { setDealerId(""); setGeneration(n => n + 1); }} />
  </PlanEditProvider>;
}

function RequestEditor({ detail, role, userId, dealerId, setDealerId, onRemoved }: {
  detail: PlanDetail; role: Role; userId: string; dealerId: string; setDealerId: (id: string) => void; onRemoved: () => void;
}) {
  const request = detail.additional!;
  const qc = useQueryClient();
  const router = useRouter();
  const L = useLabels(LABELS);
  const T = useRequestTypeLabels();
  const issues = useLabels(ISSUES);
  const { flush, saving, saveStatus, lastSaved } = usePlanEdit();
  const [adding, setAdding] = useState(false);
  const [candidate, setCandidate] = useState("");
  const [confirming, setConfirming] = useState<"remove" | "delete" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<RequestView>("entry");
  const isNew = request.dealerType === "NEW";
  const listHref = `/planning/sales/additional?tab=${additionalTabOf(detail.status)}`;

  const options = useQuery({
    queryKey: ["additional-plan", "dealers", detail.id], enabled: detail.canEdit,
    queryFn: () => api.get<Awaited<ReturnType<typeof requestDealerOptions>>>(`${root}?planId=${encodeURIComponent(detail.id)}`),
  });
  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey: ["plan", detail.id] }), qc.invalidateQueries({ queryKey: ["additional-plan"] })]);
  // A failed save keeps the figures on screen, so the dealer is not changed under them.
  async function afterSave(action: () => void | Promise<void>) {
    setError(null);
    try { await flush(); await action(); } catch (e) { setError((e as Error).message); }
  }
  const add = useMutation({
    mutationFn: async (id: string) => { await flush(); return api.post<{ dealerId: string }>(root, { planId: detail.id, dealerId: id }); },
    onSuccess: async result => { await refresh(); setDealerId(result.dealerId); setAdding(false); setCandidate(""); },
    onError: e => setError((e as Error).message),
  });
  const remove = useMutation({
    mutationFn: async (id: string) => { await flush(); return api.del(`${root}?${new URLSearchParams({ planId: detail.id, dealerId: id })}`); },
    onSuccess: async () => { await refresh(); setConfirming(null); onRemoved(); },
  });
  const discard = useMutation({
    mutationFn: async () => { await flush(); return api.del(`/api/planning/season-plans/${detail.id}`); },
    onSuccess: async () => { await qc.invalidateQueries({ queryKey: ["additional-plan"] }); router.replace(listHref); },
  });

  const present = new Set(detail.dealers.map(dealer => dealer.dealerId));
  // The first dealer opens by itself until one is chosen. (`dealerId` is briefly unknown to the page while a new one loads.)
  const dealer = detail.dealers.find(d => d.dealerId === dealerId) ?? (dealerId ? undefined : detail.dealers.find(detailDealerHasQty) ?? detail.dealers[0]);
  const eligible = (options.data ?? []).filter(option => !present.has(option.id));
  const choose = (id: string) => {
    if (!id) return;
    if (present.has(id)) void afterSave(() => setDealerId(id));
    else { setError(null); add.mutate(id); }
  };
  const mark = (id: string) => detail.dealers.some(d => d.dealerId === id && detailDealerHasQty(d)) ? " ✓" : "";
  const existingOptions = [...new Map([...(options.data ?? []).map(o => [o.id, o.name] as const), ...detail.dealers.map(d => [d.dealerId, d.dealerName] as const)])]
    .map(([value, name]) => ({ value, label: `${name}${mark(value)}` })).sort((a, b) => a.label.localeCompare(b.label));

  const pending = useRef<HTMLParagraphElement>(null);
  useEffect(() => { if (error) pending.current?.scrollIntoView?.({ block: "nearest" }); }, [error]);

  const confirmation = confirming && {
    title: confirming === "remove" ? L.removeTitle : L.deleteTitle, body: confirming === "remove" ? fillLabel(L.removeBody, { dealer: dealer?.dealerName ?? "" }) : L.deleteBody,
    action: confirming === "remove" ? L.remove : L.deleteDraft, mutation: confirming === "remove" ? remove : discard,
    run: () => confirming === "remove" ? remove.mutate(dealer!.dealerId) : discard.mutate(),
  };

  return <div data-planning-scroll className="h-[calc(100dvh-5.5rem-var(--test-bar,0px))] space-y-4 overflow-auto md:h-[calc(100dvh-6.5rem-var(--test-bar,0px))]">
    <div className="sticky left-0 z-10 space-y-3 bg-background">
      <WorkspaceHeader backTo={listHref} kind={L.crumb} title={<><AdditionalRequestName request={request} withKind={false} /> · {detail.seasonName} · {detail.officerName}</>}
        status={<><StatusBadge status={detail.status} />{!detail.seasonOpen && <Badge variant="secondary">{L.seasonClosed}</Badge>}{request.approvedAt && <span className="text-xs text-muted-foreground">{fillLabel(L.approvedOn, { date: formatDate(request.approvedAt) })}</span>}</>}
        details={[
          { label: L.officer, value: detail.officerName }, { label: L.season, value: detail.seasonName }, { label: L.dealerType, value: T[request.dealerType] },
          { label: L.planType, value: T[request.planType] }, ...(request.monthName ? [{ label: L.month, value: request.monthName }] : []),
        ]} />
      <div className="flex flex-wrap items-center gap-2 border-b pb-3">
        {detail.canEdit && !isNew
          ? <SearchableSelect className="w-72" ariaLabel={L.dealer} placeholder={L.chooseDealer} emptyText={L.noExisting} disabled={add.isPending} options={existingOptions} value={dealer?.dealerId ?? ""} onChange={choose} />
          : <select aria-label={L.dealer} className="h-9 w-64 rounded-md border border-input bg-background px-2 text-sm" value={dealer?.dealerId ?? ""} disabled={!detail.dealers.length} onChange={event => choose(event.target.value)}>
            {!dealer && <option value="">{L.noDealer}</option>}
            {detail.dealers.map(d => <option key={d.dealerId} value={d.dealerId}>{d.dealerName}{mark(d.dealerId)}</option>)}
          </select>}
        {detail.canEdit && isNew && <Button onClick={() => { setCandidate(""); setError(null); setAdding(true); }}><Plus className="h-4 w-4" /> {L.addDealer}</Button>}
        {detail.canEdit && dealer && <Button variant="outline" className="text-destructive" onClick={() => setConfirming("remove")}>{L.remove}</Button>}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {detail.canEdit && <AutosaveStatus className="text-sm text-muted-foreground" saving={saving} {...saveStatus} savedText={`${L.saved} ${new Date(lastSaved).toLocaleTimeString()}`} />}
          {detail.canEdit && detail.status === "DRAFT" && <Button variant="outline" onClick={() => setConfirming("delete")}>{L.deleteDraft}</Button>}
          <PlanActions detail={detail} role={role} userId={userId} beforeSubmit={flush} />
        </div>
      </div>
      {error && <p ref={pending} role="alert" className="text-sm text-destructive">{error}</p>}
      {request.decision && <p role="status" className="rounded-md border border-warning/40 bg-warning/10 p-3 text-sm">
        {fillLabel(detail.status === "REJECTED" ? L.rejected : L.returned, { name: request.decision.by, reason: request.decision.remarks ?? "" })}
      </p>}
      {request.issues.length > 0 && <ul role="alert" className="space-y-1 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm">
        {request.issues.map(issue => <li key={issue.code}>{fillLabel(issues[issue.code], issue.vars)}</li>)}
      </ul>}
      <RequestWarnings />
      <p className="text-xs text-muted-foreground">{detail.status === "APPROVED" ? L.approved : L.review}{request.planType === "BOTH" && ` ${fillLabel(L.both, { month: request.monthName ?? "" })}`}</p>
    </div>
    {/* The entry grid, plus the request grouped by dealer (Dealer Summary) or by product (Product Plan), like the normal Sales Plan views. */}
    <div role="group" aria-label={L.viewGroup} className="sticky left-0 inline-flex rounded-md border bg-background p-0.5 text-sm" data-request-view>
      {([["entry", L.viewEntry], ["dealers", L.viewDealers], ["products", L.viewProducts]] as const).map(([value, label]) => (
        <button key={value} type="button" aria-pressed={view === value} data-view={value} onClick={() => void afterSave(() => setView(value))}
          className={`rounded px-3 py-1.5 font-medium ${view === value ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"}`}>{label}</button>
      ))}
    </div>
    {view === "dealers" ? <AdditionalRequestSummary by="dealer" />
      : view === "products" ? <AdditionalRequestSummary by="product" />
        : dealer ? <AdditionalRequestGrid key={dealer.dealerId} dealerId={dealer.dealerId} />
          : <p className="rounded-md border border-dashed bg-muted/20 p-6 text-center text-sm text-muted-foreground">{isNew ? L.addNew : L.chooseExisting}</p>}
    <details className="sticky left-0 max-w-3xl rounded-lg border bg-background p-3">
      <summary className="cursor-pointer text-sm font-medium">{L.history}</summary>
      <div className="mt-3"><PlanHistory planId={detail.id} timelineOnly /></div>
    </details>

    {adding && <Dialog open onOpenChange={open => { if (!open && !add.isPending) setAdding(false); }}>
      <DialogContent><DialogHeader><DialogTitle>{L.addTitle}</DialogTitle></DialogHeader>
        <SearchableSelect ariaLabel={L.addTitle} value={candidate} onChange={setCandidate} options={eligible.map(option => ({ value: option.id, label: option.name }))} placeholder={L.addSelect} emptyText={L.addNone} />
        {!options.isLoading && !eligible.length && <p className="text-sm text-muted-foreground">{L.addNoneHint}</p>}
        {add.error && <p role="alert" className="text-sm text-destructive">{(add.error as Error).message}</p>}
        <DialogFooter><Button variant="outline" onClick={() => setAdding(false)}>{L.cancel}</Button><Button disabled={!candidate || add.isPending} onClick={() => add.mutate(candidate)}>{L.addDealer}</Button></DialogFooter>
      </DialogContent>
    </Dialog>}
    {confirmation && <Dialog open onOpenChange={open => { if (!open && !confirmation.mutation.isPending) setConfirming(null); }}>
      <DialogContent><DialogHeader><DialogTitle>{confirmation.title}</DialogTitle></DialogHeader>
        <p className="text-sm">{confirmation.body}</p>
        {confirmation.mutation.error && <p role="alert" className="text-sm text-destructive">{(confirmation.mutation.error as Error).message}</p>}
        <DialogFooter><Button variant="outline" onClick={() => setConfirming(null)}>{L.cancel}</Button><Button variant="destructive" disabled={confirmation.mutation.isPending} onClick={confirmation.run}>{confirmation.action}</Button></DialogFooter>
      </DialogContent>
    </Dialog>}
  </div>;
}
