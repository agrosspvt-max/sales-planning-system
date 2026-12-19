"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Role } from "@prisma/client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Save } from "lucide-react";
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
import { PlanHistory } from "./plan-history";
import { StatusBadge } from "./status-badge";
import { formatDate } from "@/lib/utils";
import type { PlanDetail } from "./types";
import type { getAdditionalFile, listAdditionalFiles } from "./additional-plan.server";

type File = Awaited<ReturnType<typeof listAdditionalFiles>>[number];
type Detail = Awaited<ReturnType<typeof getAdditionalFile>>;
const fileKey = (file: Pick<File, "seasonId" | "officerId">) => JSON.stringify([file.seasonId, file.officerId]);
const root = "/api/planning/season-plans/additional";

export function AdditionalPlanPage({ role, userId, initialSeasonId, initialOfficerId }: {
  role: Role; userId: string; initialSeasonId?: string; initialOfficerId?: string;
}) {
  const qc = useQueryClient();
  const [selectedFile, setSelectedFile] = useState(initialSeasonId && initialOfficerId ? fileKey({ seasonId: initialSeasonId, officerId: initialOfficerId }) : "");
  const [selectedDealer, setSelectedDealer] = useState("");
  const [adding, setAdding] = useState(false);
  const [candidate, setCandidate] = useState("");
  const [history, setHistory] = useState(false);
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
      setSelectedDealer(result.dealerId); setAdding(false); setCandidate(""); setHistory(false);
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
  const dealerPicker = <label className="flex items-center gap-2 text-sm font-medium">Dealer:
    <select aria-label="Dealer" className="h-9 w-64 rounded-md border border-input bg-background px-2 text-sm font-normal"
      value={entry?.dealerId ?? ""} disabled={!dealers.length}
      onChange={event => { const value = event.target.value; void afterSave(() => { setSelectedDealer(value); setHistory(false); }); }}>
      {!dealers.length && <option value="">No dealers added yet</option>}
      {dealers.map(dealer => <option key={dealer.dealerId} value={dealer.dealerId}>{dealer.name} · Batch {dealer.version}</option>)}
    </select>
  </label>;
  const fileActions = <>
    <NativeSelect aria-label="Season / Sales Officer" className="min-w-56" value={file ? fileKey(file) : ""} placeholder="Choose a plan"
      options={(files.data ?? []).map(item => ({ value: fileKey(item), label: `${item.seasonName} · ${item.officerName}${item.state ? ` · ${item.state}` : ""}` }))}
      onChange={event => { const value = event.target.value; void afterSave(() => { setSelectedFile(value); setSelectedDealer(""); setHistory(false); }); }} />
    {detail.data?.basePlanId && <Button asChild variant="outline"><Link href={`/planning/${detail.data.basePlanId}`}>View Seasonal Plan</Link></Button>}
    {detail.data?.canAdd && <Button onClick={() => void afterSave(() => { setCandidate(""); setAdding(true); })}><Plus className="h-4 w-4" /> Add Dealer</Button>}
  </>;
  const emptyToolbar = <PlanToolbar left={<>{dealerPicker}{entry && <EntryStatus status={entry.status} approvedAt={entry.approvedAt} />}</>}>{fileActions}</PlanToolbar>;

  return <div className="space-y-5">
    <PageHeader title="Sales Planning" crumbs={[{ label: "Planning" }, { label: "Sales Planning", href: "/planning/sales" }, { label: "Additional Plan" }]} />
    <PillNavLinks additional />
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {files.isLoading || detail.isLoading ? <Skeleton className="h-48" /> :
      files.isError || detail.isError ? <p role="alert" className="text-destructive">Unable to load Additional Plan. <Button variant="link" onClick={() => { void files.refetch(); void detail.refetch(); }}>Retry</Button></p> :
      !file ? <p className="text-sm text-muted-foreground">An approved Seasonal Plan is required to start Additional Planning.</p> :
      <div className="space-y-4">
        {entry && plan.data && !plan.isError ? <PlanEditProvider key={entry.planId} detail={plan.data}>
          <AdditionalEditor dealerId={entry.dealerId} approvedAt={entry.approvedAt} detail={plan.data} role={role} userId={userId} flushRef={flush}
            history={history} setHistory={setHistory} left={dealerPicker} fileActions={fileActions}
            onRemove={isOwner ? () => void afterSave(() => setRemoving(entry)) : undefined}
            notice={<UnverifiedNotice detail={detail.data} onVerify={setVerificationId} />} />
        </PlanEditProvider> : <>
          {emptyToolbar}
          <UnverifiedNotice detail={detail.data} onVerify={setVerificationId} />
          {entry ? (plan.isError ? <p role="alert" className="text-destructive">Unable to load the selected dealer. <Button variant="link" onClick={() => void plan.refetch()}>Retry</Button></p> : <Skeleton className="h-64" />) :
            <p className="py-8 text-center text-sm text-muted-foreground">Add a verified converted dealer to begin.</p>}
        </>}
      </div>}
    {removing && <Dialog open onOpenChange={open => { if (!open && !remove.isPending) setRemoving(null); }}>
      <DialogContent><DialogHeader><DialogTitle>Remove draft dealer?</DialogTitle></DialogHeader>
        <p className="text-sm">Remove {removing.name} and their unapproved targets from Additional Plan?</p>
        {remove.error && <p role="alert" className="text-sm text-destructive">{(remove.error as Error).message}</p>}
        <DialogFooter><Button variant="outline" onClick={() => setRemoving(null)}>Cancel</Button><Button variant="destructive" disabled={remove.isPending} onClick={() => remove.mutate()}>Remove</Button></DialogFooter>
      </DialogContent>
    </Dialog>}
    {verificationId && <VerifyAppointmentDialog id={verificationId} onClose={() => setVerificationId(null)} onSaved={() => { setVerificationId(null); void detail.refetch(); }} />}
    {adding && <Dialog open onOpenChange={open => { if (!open && !add.isPending) setAdding(false); }}>
      <DialogContent><DialogHeader><DialogTitle>Add converted dealer</DialogTitle></DialogHeader>
        <SearchableSelect ariaLabel="Converted dealer" value={candidate} onChange={setCandidate}
          options={(detail.data?.eligible ?? []).map(dealer => ({ value: dealer.id, label: dealer.name }))}
          placeholder="Select dealer" emptyText="No verified dealers available" />
        {!detail.data?.eligible.length && <p className="text-sm text-muted-foreground">All eligible dealers have been planned, or their appointment verification is pending.</p>}
        {add.error && <p role="alert" className="text-sm text-destructive">{(add.error as Error).message}</p>}
        <DialogFooter><Button variant="outline" onClick={() => setAdding(false)}>Cancel</Button><Button disabled={!candidate || add.isPending} onClick={() => add.mutate()}>Add Dealer</Button></DialogFooter>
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

function EntryStatus({ status, approvedAt }: { status: string; approvedAt: string | null }) {
  return <><StatusBadge status={status as PlanDetail["status"]} />{approvedAt && <span className="text-xs text-muted-foreground">Approved {formatDate(approvedAt)}</span>}</>;
}

function UnverifiedNotice({ detail, onVerify }: { detail: Detail | undefined; onVerify: (appointmentId: string) => void }) {
  if (!detail?.unverified.length) return null;
  return <details className="rounded-lg border bg-background p-3">
    <summary className="cursor-pointer text-sm font-medium">Appointments awaiting completion verification ({detail.unverified.length})</summary>
    <ul className="mt-2 space-y-2">{detail.unverified.map(dealer => <li key={dealer.id} className="flex items-center justify-between gap-2 text-sm">
      {dealer.name}<Button variant="outline" size="sm" onClick={() => onVerify(dealer.appointmentId)}>Verify completion</Button>
    </li>)}</ul>
  </details>;
}

const EDITABLE_STATUSES = ["DRAFT", "RETURNED", "REJECTED"];

function AdditionalEditor({ dealerId, approvedAt, detail, role, userId, flushRef, history, setHistory, left, fileActions, onRemove, notice }: {
  dealerId: string; approvedAt: string | null; detail: PlanDetail; role: Role; userId: string;
  flushRef: React.MutableRefObject<(() => Promise<void>) | null>; history: boolean; setHistory: (value: boolean) => void;
  left: React.ReactNode; fileActions: React.ReactNode; onRemove?: () => void; notice: React.ReactNode;
}) {
  const { flush, saving, saveStatus } = usePlanEdit();
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { flushRef.current = flush; return () => { if (flushRef.current === flush) flushRef.current = null; }; }, [flush, flushRef]);
  const removable = !!onRemove && detail.canEdit && EDITABLE_STATUSES.includes(detail.status);
  return <section className="space-y-3">
    <PlanToolbar left={<>{left}<EntryStatus status={detail.status} approvedAt={approvedAt} /></>}>
      {fileActions}
      <Button variant="outline" onClick={() => setHistory(!history)}>{history ? "Dealer Plan" : "History"}</Button>
      {detail.canEdit && <Button variant="outline" disabled={saving} onClick={() => { setError(null); void flush().catch(e => setError((e as Error).message)); }}><Save className="h-4 w-4" /> Save Draft</Button>}
      {removable && <Button variant="outline" className="text-destructive" onClick={onRemove}>Remove</Button>}
      <PlanActions detail={detail} role={role} userId={userId} beforeSubmit={flush} />
    </PlanToolbar>
    {notice}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {saveStatus.failed && <p role="alert" className="text-sm text-destructive">Save pending. Retry Save Draft.</p>}
    {history ? <PlanHistory planId={detail.id} /> : <div className="max-h-[70vh] overflow-auto"><PlanGrid selectedDealerId={dealerId} /></div>}
  </section>;
}
