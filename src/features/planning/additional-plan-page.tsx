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
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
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
  const entry = detail.data?.dealers.find(dealer => dealer.dealerId === selectedDealer);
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

  return <div className="space-y-5">
    <PageHeader title="Sales Planning" crumbs={[{ label: "Planning" }, { label: "Sales Planning", href: "/planning/sales" }, { label: "Additional Plan" }]} />
    <PillNavLinks additional />
    <div className="flex flex-wrap items-end gap-3">
      <label className="space-y-1 text-sm"><span>Season / Sales Officer</span>
        <NativeSelect className="min-w-64" value={file ? fileKey(file) : ""} placeholder="Choose a plan"
          options={(files.data ?? []).map(item => ({ value: fileKey(item), label: `${item.seasonName} · ${item.officerName}${item.state ? ` · ${item.state}` : ""}` }))}
          onChange={event => { const value = event.target.value; void afterSave(() => { setSelectedFile(value); setSelectedDealer(""); setHistory(false); }); }} />
      </label>
      {detail.data?.canAdd && <Button onClick={() => void afterSave(() => { setCandidate(""); setAdding(true); })}><Plus className="h-4 w-4" /> Add Dealer</Button>}
      {detail.data?.basePlanId && <Button asChild variant="outline"><Link href={`/planning/${detail.data.basePlanId}`}>View Seasonal Plan</Link></Button>}
    </div>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {files.isLoading || detail.isLoading ? <Skeleton className="h-48" /> :
      files.isError || detail.isError ? <p role="alert" className="text-destructive">Unable to load Additional Plan. <Button variant="link" onClick={() => { void files.refetch(); void detail.refetch(); }}>Retry</Button></p> :
      !file ? <p className="text-sm text-muted-foreground">An approved Seasonal Plan is required to start Additional Planning.</p> :
      <div className="space-y-4">
        {!!detail.data?.unverified.length && <details className="rounded-lg border bg-background p-3">
          <summary className="cursor-pointer text-sm font-medium">Appointments awaiting completion verification ({detail.data.unverified.length})</summary>
          <ul className="mt-2 space-y-2">{detail.data.unverified.map(dealer => <li key={dealer.id} className="flex items-center justify-between gap-2 text-sm">
            {dealer.name}<Button variant="outline" size="sm" onClick={() => setVerificationId(dealer.appointmentId)}>Verify completion</Button>
          </li>)}</ul>
        </details>}
        <div className="overflow-auto rounded-lg border bg-background">
          <Table>
            <TableHeader><TableRow><TableHead>Dealer</TableHead><TableHead>Submission</TableHead><TableHead>Status</TableHead><TableHead>Approved on</TableHead><TableHead /></TableRow></TableHeader>
            <TableBody>
              {detail.data?.dealers.map(dealer => <TableRow key={dealer.dealerId} className={selectedDealer === dealer.dealerId ? "bg-muted/40" : ""}>
                <TableCell>{dealer.name}</TableCell><TableCell>Batch {dealer.version}</TableCell><TableCell><StatusBadge status={dealer.status} /></TableCell>
                <TableCell>{formatDate(dealer.approvedAt)}</TableCell>
                <TableCell className="text-right"><Button size="sm" variant="outline" onClick={() => void afterSave(() => { setSelectedDealer(dealer.dealerId); setHistory(false); })}>Open</Button>
                  {file.officerId === userId && ["DRAFT", "RETURNED", "REJECTED"].includes(dealer.status) &&
                    <Button size="sm" variant="ghost" className="text-destructive" onClick={() => void afterSave(() => setRemoving(dealer))}>Remove</Button>}
                </TableCell>
              </TableRow>)}
              {!detail.data?.dealers.length && <TableRow><TableCell colSpan={5} className="py-8 text-center text-muted-foreground">Add a verified converted dealer to begin.</TableCell></TableRow>}
            </TableBody>
          </Table>
        </div>
        {entry && (plan.isLoading ? <Skeleton className="h-64" /> : plan.isError ? <p role="alert" className="text-destructive">Unable to load the selected dealer. <Button variant="link" onClick={() => void plan.refetch()}>Retry</Button></p> :
          plan.data && <PlanEditProvider key={entry.planId} detail={plan.data}>
            <AdditionalEditor dealerId={entry.dealerId} detail={plan.data} role={role} userId={userId} flushRef={flush} history={history} setHistory={setHistory} />
          </PlanEditProvider>)}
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

function AdditionalEditor({ dealerId, detail, role, userId, flushRef, history, setHistory }: {
  dealerId: string; detail: PlanDetail; role: Role; userId: string;
  flushRef: React.MutableRefObject<(() => Promise<void>) | null>; history: boolean; setHistory: (value: boolean) => void;
}) {
  const { flush, saving, saveStatus } = usePlanEdit();
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { flushRef.current = flush; return () => { if (flushRef.current === flush) flushRef.current = null; }; }, [flush, flushRef]);
  return <section className="space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="font-medium">{detail.dealers.find(dealer => dealer.dealerId === dealerId)?.dealerName} <StatusBadge status={detail.status} /></div>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" onClick={() => setHistory(!history)}>{history ? "Dealer Plan" : "History"}</Button>
        {detail.canEdit && <Button variant="outline" size="sm" disabled={saving} onClick={() => { setError(null); void flush().catch(e => setError((e as Error).message)); }}><Save className="h-4 w-4" /> Save Draft</Button>}
        <PlanActions detail={detail} role={role} userId={userId} beforeSubmit={flush} />
      </div>
    </div>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {saveStatus.failed && <p role="alert" className="text-sm text-destructive">Save pending. Retry Save Draft.</p>}
    {history ? <PlanHistory planId={detail.id} /> : <div className="max-h-[70vh] overflow-auto"><PlanGrid selectedDealerId={dealerId} /></div>}
  </section>;
}
