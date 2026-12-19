"use client";

import { useEffect, useRef, useState } from "react";
import { Role } from "@prisma/client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { api } from "@/lib/api-client";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { Skeleton } from "@/components/ui/skeleton";
import { VerifyAppointmentDialog } from "@/features/party-planning/monthly-planning-page";
import { PillNavLinks } from "./sales-planning";
import { PlanGrid } from "./plan-grid";
import { PlanEditProvider, usePlanEdit } from "./plan-edit-context";
import { PlanActions } from "./plan-actions";
import { AutosaveStatus } from "./autosave-status";
import { useLabel } from "@/features/labels/label-ui";
import { useLabels } from "@/features/party-planning/party-labels";
import { fillLabel } from "@/lib/label-fill";
import { StatusBadge } from "./status-badge";
import { formatDate } from "@/lib/utils";
import type { PlanDetail } from "./types";
import type { getAdditionalFile, listAdditionalFiles } from "./additional-plan.server";

type File = Awaited<ReturnType<typeof listAdditionalFiles>>[number];
type Detail = Awaited<ReturnType<typeof getAdditionalFile>>;
const fileKey = (file: Pick<File, "seasonId" | "officerId">) => JSON.stringify([file.seasonId, file.officerId]);
const root = "/api/planning/season-plans/additional";
/** Every Additional Plan wording is editable in Labels (Additional Plan module). */
const LABELS = {
  crumb: "sales_planning.additional.crumb", dealer: "sales_planning.additional.field.dealer", noDealers: "sales_planning.additional.field.no_dealers",
  batch: "sales_planning.additional.field.batch", approvedOn: "sales_planning.additional.field.approved_on",
  file: "sales_planning.additional.field.file", chooseFile: "sales_planning.additional.field.choose_file",
  addDealer: "sales_planning.additional.action.add_dealer", remove: "sales_planning.additional.action.remove", cancel: "sales_planning.additional.action.cancel",
  retry: "sales_planning.additional.action.retry", verify: "sales_planning.additional.action.verify",
  loadFailed: "sales_planning.additional.msg.load_failed", dealerLoadFailed: "sales_planning.additional.msg.dealer_load_failed",
  noSeasonal: "sales_planning.additional.msg.no_seasonal", empty: "sales_planning.additional.msg.empty", unverified: "sales_planning.additional.msg.unverified",
  removeTitle: "sales_planning.additional.remove.title", removeBody: "sales_planning.additional.remove.body",
  addTitle: "sales_planning.additional.add.title", addSelect: "sales_planning.additional.add.select", addNone: "sales_planning.additional.add.none", addNoneHint: "sales_planning.additional.add.none_hint",
  salesPlanning: "sales_planning.additional.title", planning: "sales_planning.additional.crumb_planning",
} as const;
type Labels = { [K in keyof typeof LABELS]: string };

export function AdditionalPlanPage({ role, userId, initialSeasonId, initialOfficerId }: {
  role: Role; userId: string; initialSeasonId?: string; initialOfficerId?: string;
}) {
  const qc = useQueryClient();
  const L = useLabels(LABELS);
  const [selectedFile, setSelectedFile] = useState(initialSeasonId && initialOfficerId ? fileKey({ seasonId: initialSeasonId, officerId: initialOfficerId }) : "");
  const [selectedDealer, setSelectedDealer] = useState("");
  const [adding, setAdding] = useState(false);
  const [candidate, setCandidate] = useState("");
  const [verificationId, setVerificationId] = useState<string | null>(null);
  const [removing, setRemoving] = useState<Detail["dealers"][number] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const flush = useRef<(() => Promise<void>) | null>(null);
  const files = useQuery({ queryKey: ["additional-plan", "files"], queryFn: () => api.get<File[]>(root) });
  const file = files.data?.find(item => fileKey(item) === selectedFile) ?? files.data?.[0];
  const params = file ? new URLSearchParams({ seasonId: file.seasonId, officerId: file.officerId }).toString() : "";
  const detail = useQuery({
    queryKey: ["additional-plan", params], enabled: !!file, queryFn: () => api.get<Detail>(`${root}?${params}`),
  });
  // Like the seasonal plan's dealer picker; opens the first added dealer until one is chosen.
  const entry = detail.data?.dealers.find(dealer => dealer.dealerId === selectedDealer) ?? (selectedDealer ? undefined : detail.data?.dealers[0]);
  const plan = useQuery({
    queryKey: ["plan", entry?.planId], enabled: !!entry, queryFn: () => api.get<PlanDetail>(`/api/planning/season-plans/${entry!.planId}`),
  });
  async function afterSave(action: () => void) {
    setError(null);
    try { await flush.current?.(); action(); } catch (e) { setError((e as Error).message); }
  }
  const add = useMutation({
    mutationFn: async () => {
      await flush.current?.();
      return api.post<{ planId: string; dealerId: string }>(root, { seasonId: file!.seasonId, officerId: file!.officerId, dealerId: candidate });
    },
    onSuccess: async result => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["additional-plan", params] }),
        qc.invalidateQueries({ queryKey: ["plan", result.planId] }),
      ]);
      setSelectedDealer(result.dealerId); setAdding(false); setCandidate("");
    },
  });

  const remove = useMutation({
    mutationFn: async () => {
      await flush.current?.();
      const query = new URLSearchParams({ planId: removing!.planId, dealerId: removing!.dealerId });
      return api.del(`${root}?${query}`);
    },
    onSuccess: async () => {
      if (selectedDealer === removing?.dealerId) setSelectedDealer("");
      await qc.invalidateQueries({ queryKey: ["additional-plan", params] });
      await qc.invalidateQueries({ queryKey: ["plan", removing?.planId] });
      setRemoving(null);
    },
  });

  const dealers = detail.data?.dealers ?? [];
  const isOwner = file?.officerId === userId;
  // Toolbar parts shared by the loaded editor and the empty / loading state (seasonal plan layout:
  // Dealer picker + status on the left, every action on the right).
  const dealerPicker = <select aria-label={L.dealer} className="h-9 w-64 rounded-md border border-input bg-background px-2 text-sm"
      value={entry?.dealerId ?? ""} disabled={!dealers.length}
      onChange={event => { const value = event.target.value; void afterSave(() => setSelectedDealer(value)); }}>
      {!dealers.length && <option value="">{L.noDealers}</option>}
      {dealers.map(dealer => <option key={dealer.dealerId} value={dealer.dealerId}>{dealer.name} · {fillLabel(L.batch, { n: dealer.version })}</option>)}
    </select>;
  const addDealer = detail.data?.canAdd && <Button onClick={() => void afterSave(() => { setCandidate(""); setAdding(true); })}><Plus className="h-4 w-4" /> {L.addDealer}</Button>;
  const fileSelect = <NativeSelect aria-label={L.file} title={file ? `${file.seasonName} · ${file.officerName}` : undefined} className="w-44 shrink-0 truncate" value={file ? fileKey(file) : ""} placeholder={L.chooseFile}
      options={(files.data ?? []).map(item => ({ value: fileKey(item), label: `${item.seasonName} · ${item.officerName}${item.state ? ` · ${item.state}` : ""}` }))}
      onChange={event => { const value = event.target.value; void afterSave(() => { setSelectedFile(value); setSelectedDealer(""); }); }} />;
  const emptyToolbar = <PlanToolbar left={<>{dealerPicker}{entry && <EntryStatus status={entry.status} approvedAt={entry.approvedAt} label={L.approvedOn} />}{addDealer}</>}>{fileSelect}</PlanToolbar>;

  return <div className="space-y-5">
    <PageHeader title={L.salesPlanning} crumbs={[{ label: L.planning }, { label: L.salesPlanning, href: "/planning/sales" }, { label: L.crumb }]} />
    <PillNavLinks additional />
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {files.isLoading || detail.isLoading ? <Skeleton className="h-48" /> :
      files.isError || detail.isError ? <p role="alert" className="text-destructive">{L.loadFailed} <Button variant="link" onClick={() => { void files.refetch(); void detail.refetch(); }}>{L.retry}</Button></p> :
      !file ? <p className="text-sm text-muted-foreground">{L.noSeasonal}</p> :
      <div className="space-y-4">
        {entry && plan.data && !plan.isError ? <PlanEditProvider key={entry.planId} detail={plan.data}>
          <AdditionalEditor dealerId={entry.dealerId} approvedAt={entry.approvedAt} detail={plan.data} role={role} userId={userId} flushRef={flush}
            dealerPicker={dealerPicker} addDealer={addDealer} fileSelect={fileSelect} L={L}
            onRemove={isOwner ? () => void afterSave(() => setRemoving(entry)) : undefined}
            notice={<UnverifiedNotice detail={detail.data} onVerify={setVerificationId} L={L} />} />
        </PlanEditProvider> : <>
          {emptyToolbar}
          <UnverifiedNotice detail={detail.data} onVerify={setVerificationId} L={L} />
          {entry ? (plan.isError ? <p role="alert" className="text-destructive">{L.dealerLoadFailed} <Button variant="link" onClick={() => void plan.refetch()}>{L.retry}</Button></p> : <Skeleton className="h-64" />) :
            <p className="py-8 text-center text-sm text-muted-foreground">{L.empty}</p>}
        </>}
      </div>}
    {removing && <Dialog open onOpenChange={open => { if (!open && !remove.isPending) setRemoving(null); }}>
      <DialogContent><DialogHeader><DialogTitle>{L.removeTitle}</DialogTitle></DialogHeader>
        <p className="text-sm">{fillLabel(L.removeBody, { dealer: removing.name })}</p>
        {remove.error && <p role="alert" className="text-sm text-destructive">{(remove.error as Error).message}</p>}
        <DialogFooter><Button variant="outline" onClick={() => setRemoving(null)}>{L.cancel}</Button><Button variant="destructive" disabled={remove.isPending} onClick={() => remove.mutate()}>{L.remove}</Button></DialogFooter>
      </DialogContent>
    </Dialog>}
    {verificationId && <VerifyAppointmentDialog id={verificationId} onClose={() => setVerificationId(null)} onSaved={() => { setVerificationId(null); void detail.refetch(); }} />}
    {adding && <Dialog open onOpenChange={open => { if (!open && !add.isPending) setAdding(false); }}>
      <DialogContent><DialogHeader><DialogTitle>{L.addTitle}</DialogTitle></DialogHeader>
        <SearchableSelect ariaLabel={L.addTitle} value={candidate} onChange={setCandidate}
          options={(detail.data?.eligible ?? []).map(dealer => ({ value: dealer.id, label: dealer.name }))}
          placeholder={L.addSelect} emptyText={L.addNone} />
        {!detail.data?.eligible.length && <p className="text-sm text-muted-foreground">{L.addNoneHint}</p>}
        {add.error && <p role="alert" className="text-sm text-destructive">{(add.error as Error).message}</p>}
        <DialogFooter><Button variant="outline" onClick={() => setAdding(false)}>{L.cancel}</Button><Button disabled={!candidate || add.isPending} onClick={() => add.mutate()}>{L.addDealer}</Button></DialogFooter>
      </DialogContent>
    </Dialog>}
  </div>;
}

function PlanToolbar({ left, children }: { left: React.ReactNode; children: React.ReactNode }) {
  return <div className="flex flex-wrap items-center gap-2 border-b pb-3">
    <div className="flex flex-wrap items-center gap-2">{left}</div>
    <div className="ml-auto flex flex-wrap items-center gap-2">{children}</div>
  </div>;
}

function EntryStatus({ status, approvedAt, label }: { status: string; approvedAt: string | null; label: string }) {
  return <><StatusBadge status={status as PlanDetail["status"]} />{approvedAt && <span className="text-xs text-muted-foreground">{fillLabel(label, { date: formatDate(approvedAt) })}</span>}</>;
}

function UnverifiedNotice({ detail, onVerify, L }: { detail: Detail | undefined; onVerify: (appointmentId: string) => void; L: Labels }) {
  if (!detail?.unverified.length) return null;
  return <details className="rounded-lg border bg-background p-3">
    <summary className="cursor-pointer text-sm font-medium">{fillLabel(L.unverified, { count: detail.unverified.length })}</summary>
    <ul className="mt-2 space-y-2">{detail.unverified.map(dealer => <li key={dealer.id} className="flex items-center justify-between gap-2 text-sm">
      {dealer.name}<Button variant="outline" size="sm" onClick={() => onVerify(dealer.appointmentId)}>{L.verify}</Button>
    </li>)}</ul>
  </details>;
}

const EDITABLE_STATUSES = ["DRAFT", "RETURNED", "REJECTED"];

function AdditionalEditor({ dealerId, approvedAt, detail, role, userId, flushRef, dealerPicker, addDealer, fileSelect, onRemove, notice, L }: {
  dealerId: string; approvedAt: string | null; detail: PlanDetail; role: Role; userId: string;
  flushRef: React.MutableRefObject<(() => Promise<void>) | null>;
  dealerPicker: React.ReactNode; addDealer: React.ReactNode; fileSelect: React.ReactNode; onRemove?: () => void; notice: React.ReactNode; L: Labels;
}) {
  const { flush, saving, saveStatus, lastSaved } = usePlanEdit();
  const savedPrefix = useLabel("sales_planning.autosave.saved");
  useEffect(() => { flushRef.current = flush; return () => { if (flushRef.current === flush) flushRef.current = null; }; }, [flush, flushRef]);
  const removable = !!onRemove && detail.canEdit && EDITABLE_STATUSES.includes(detail.status);
  // One row: Dealer · status · Add Dealer · Remove … autosave · Submit / Approve · Season / Sales Officer (right end).
  return <section className="space-y-3">
    <PlanToolbar left={<>{dealerPicker}<EntryStatus status={detail.status} approvedAt={approvedAt} label={L.approvedOn} />{addDealer}
      {removable && <Button variant="outline" className="text-destructive" onClick={onRemove}>{L.remove}</Button>}</>}>
      {detail.canEdit && <AutosaveStatus className="text-sm text-muted-foreground" saving={saving} {...saveStatus} savedText={`${savedPrefix} ${new Date(lastSaved).toLocaleTimeString()}`} />}
      <PlanActions detail={detail} role={role} userId={userId} beforeSubmit={flush} />
      {fileSelect}
    </PlanToolbar>
    {notice}
    <div className="max-h-[70vh] overflow-auto"><PlanGrid selectedDealerId={dealerId} hideControls /></div>
  </section>;
}
