"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Ban, Plus } from "lucide-react";
import { api } from "@/lib/api-client";
import { formatDMY } from "@/lib/date-format";
import { cn, formatSchemeCurrency as formatCurrency } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DateInputDMY } from "@/components/ui/date-input-dmy";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/select";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useLabel } from "@/features/labels/label-ui";
import { useLabels } from "@/features/party-planning/party-labels";
import { TaskInfoButton } from "@/features/tasks/task-info-button";
import type { ManualTaskOptions, OfficerOpenTask } from "./manual-tasks.server";

const ROOT = "/api/auto-tasks/manual";
const LABELS = {
  officer: "task_mgmt.manual.officer", selectOfficer: "task_mgmt.manual.select_officer", noOfficers: "task_mgmt.manual.no_officers",
  assignTitle: "task_mgmt.manual.assign_title", assignHelp: "task_mgmt.manual.assign_help", date: "task_mgmt.manual.date", section: "task_mgmt.manual.section",
  dealer: "calendar.dealer", amount: "calendar.amount", paymentMode: "calendar.payment_mode", selectDealer: "calendar.select_dealer", noDealers: "calendar.no_dealers",
  dealerName: "calendar.dealer_name", marketName: "calendar.market_name", dealerVisits: "calendar.dealer_visits", newPartyVisits: "calendar.new_party_visits",
  details: "task_mgmt.field.details", detailsOptional: "task_mgmt.field.details_optional", detailsPlaceholder: "calendar.task_details_placeholder",
  assign: "task_mgmt.manual.assign", assigned: "task_mgmt.manual.assigned", pickOfficerFirst: "task_mgmt.manual.pick_officer_first",
  openTitle: "task_mgmt.manual.open_title", openHelp: "task_mgmt.manual.open_help", openEmpty: "task_mgmt.manual.open_empty", pickToReview: "task_mgmt.manual.pick_to_review",
  colDate: "task_mgmt.manual.col.date", colTask: "task_mgmt.manual.col.task", colDetail: "task_mgmt.manual.col.detail", colAmount: "task_mgmt.manual.col.amount", colBy: "task_mgmt.manual.col.created_by", colAction: "task_mgmt.manual.col.action",
  overdue: "task_mgmt.status.overdue", cancel: "task_mgmt.manual.cancel", billingKeeps: "task_mgmt.manual.billing_keeps",
  cancelTitle: "task_mgmt.manual.cancel_title", cancelBody: "task_mgmt.manual.cancel_body", reason: "task_mgmt.manual.reason", reasonPlaceholder: "task_mgmt.manual.reason_placeholder",
  back: "task_mgmt.manual.back", confirmCancel: "task_mgmt.manual.confirm_cancel", cancelled: "task_mgmt.manual.cancelled",
  kindPLANNING: "task_mgmt.calendar.planning_task", kindBILLING: "daily_work.task_type.billing_exception", kindMANUAL: "task_mgmt.manual.kind_manual",
  SALES: "daily_work.section.sales", RECOVERY: "daily_work.section.recovery", APPOINTMENT: "daily_work.section.appointment", VISITS: "daily_work.section.visits", OTHERS: "daily_work.section.others", PLANNING: "daily_work.section.planning",
  pmCHEQUE: "daily_work.payment_mode.cheque", pmUPI: "daily_work.payment_mode.upi", pmNEFT_RTGS: "daily_work.payment_mode.neft_rtgs", pmCASH: "daily_work.payment_mode.cash",
} as const;

/**
 * Auto Task Management → Manual Tasks. One officer choice drives both halves: ASSIGN a task in one of their Daily Work sections (the section's usual fields + Details), and REVIEW
 * their open tasks, where any Manual or Planning task can be cancelled with a reason (Billing tasks keep their own workflow and are only listed).
 */
export function ManualTasksTab() {
  const qc = useQueryClient();
  const L = useLabels(LABELS) as Record<keyof typeof LABELS, string>;
  const options = useQuery<ManualTaskOptions>({ queryKey: ["auto-tasks", "manual", "options"], queryFn: () => api.get<ManualTaskOptions>(ROOT) });
  const [officerId, setOfficerId] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const open = useQuery<{ officerId: string; tasks: OfficerOpenTask[] }>({
    queryKey: ["auto-tasks", "manual", "open", officerId], enabled: officerId !== "",
    queryFn: () => api.get(`${ROOT}/open?officerId=${encodeURIComponent(officerId)}`),
  });
  const [cancelling, setCancelling] = useState<OfficerOpenTask | null>(null);
  const refresh = () => { qc.invalidateQueries({ queryKey: ["auto-tasks", "manual", "open"] }); qc.invalidateQueries({ queryKey: ["auto-tasks", "planning"] }); qc.invalidateQueries({ queryKey: ["calendar"] }); qc.invalidateQueries({ queryKey: ["calendar-upcoming"] }); };

  if (options.isLoading || !options.data) return options.error ? <p className="text-sm text-destructive">{(options.error as Error).message}</p> : <Skeleton className="h-64 w-full" />;
  const o = options.data;
  const officerOptions = o.officers.map((x) => ({ value: x.id, label: `${x.name} · ${x.roleLabel}${x.state ? ` · ${x.state}` : ""}` }));
  const officerName = o.officers.find((x) => x.id === officerId)?.name ?? "";

  return (
    <div className="space-y-5" data-manual-tasks>
      <div className="flex flex-wrap items-end gap-3 rounded-lg border bg-background p-3">
        <div className="w-80 max-w-full space-y-1">
          <label className="text-xs font-medium text-muted-foreground">{L.officer}</label>
          <SearchableSelect ariaLabel={L.officer} placeholder={L.selectOfficer} emptyText={L.noOfficers} options={officerOptions} value={officerId} onChange={(v) => { setOfficerId(v); setNotice(null); }} />
        </div>
      </div>
      {notice && <p role="status" className="rounded-md border bg-muted/30 px-3 py-2 text-sm">{notice}</p>}

      {o.canSend && <AssignForm options={o} officerId={officerId} labels={L} onAssigned={() => { setNotice(L.assigned.replace("{name}", officerName)); refresh(); }} />}

      <section className="space-y-2 rounded-lg border bg-background p-4" aria-labelledby="open-tasks-heading">
        <div>
          <h2 id="open-tasks-heading" className="text-sm font-semibold">{L.openTitle}</h2>
          <p className="text-xs text-muted-foreground">{L.openHelp}</p>
        </div>
        {!officerId ? <p className="py-4 text-sm text-muted-foreground">{L.pickToReview}</p> : open.isLoading ? <Skeleton className="h-24 w-full" /> : open.error ? <p className="text-sm text-destructive">{(open.error as Error).message}</p> : (
          <div className="overflow-x-auto">
            <Table numbered className="min-w-[720px]">
              <TableHeader><TableRow>
                <TableHead className="w-32">{L.colDate}</TableHead>
                <TableHead>{L.colTask}</TableHead>
                <TableHead>{L.colDetail}</TableHead>
                <TableHead className="text-right">{L.colAmount}</TableHead>
                <TableHead>{L.colBy}</TableHead>
                <TableHead className="sticky right-0 w-40 bg-muted text-right">{L.colAction}</TableHead>
              </TableRow></TableHeader>
              <TableBody>
                {(open.data?.tasks.length ?? 0) === 0 ? (
                  <TableRow><TableCell colSpan={7} className="py-6 text-center text-muted-foreground">{L.openEmpty}</TableCell></TableRow>
                ) : open.data!.tasks.map((t) => (
                  <TableRow key={`${t.kind}:${t.id}`} data-open-task={t.kind}>
                    <TableCell className="whitespace-nowrap tabular-nums">{formatDMY(t.date)}{t.overdue && <Badge variant="warning" className="ml-1">{L.overdue}</Badge>}</TableCell>
                    <TableCell className="whitespace-nowrap">
                      <div className="font-medium">{L[`kind${t.kind}` as keyof typeof LABELS]}</div>
                      {t.kind !== "PLANNING" && <div className="text-xs text-muted-foreground">{L[t.section as keyof typeof LABELS] ?? t.section}</div>}
                    </TableCell>
                    <TableCell className="min-w-[10rem]">
                      {t.kind === "PLANNING" ? t.title : t.dealerName ? `${t.dealerName}${t.marketName ? ` · ${t.marketName}` : ""}` : t.section === "VISITS" ? `${L.dealerVisits} · ${L.newPartyVisits}: ${t.title}` : (t.details ?? "—")}
                      <TaskInfoButton className="ml-1 align-middle" details={t.details} />
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{t.amount != null ? formatCurrency(t.amount) : "—"}</TableCell>
                    <TableCell>{t.createdBy ?? "—"}</TableCell>
                    <TableCell className="sticky right-0 bg-background text-right shadow-[-6px_0_6px_-6px_rgba(0,0,0,0.25)]">
                      {t.kind === "BILLING" ? <span className="inline-block max-w-[10rem] text-xs text-muted-foreground">{L.billingKeeps}</span>
                        : t.cancellable ? <Button size="sm" variant="outline" className="text-destructive" onClick={() => setCancelling(t)}><Ban className="h-4 w-4" /> {L.cancel}</Button> : null}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </section>

      {cancelling && <CancelDialog task={cancelling} officerName={officerName} labels={L} onClose={() => setCancelling(null)} onDone={() => { setCancelling(null); setNotice(L.cancelled); refresh(); }} />}
    </div>
  );
}

function AssignForm({ options: o, officerId, labels: L, onAssigned }: { options: ManualTaskOptions; officerId: string; labels: Record<keyof typeof LABELS, string>; onAssigned: () => void }) {
  const [date, setDate] = useState(o.today);
  const [section, setSection] = useState<string>(o.sections[0] ?? "SALES");
  const [dealerId, setDealerId] = useState("");
  const [amount, setAmount] = useState("");
  const [paymentMode, setPaymentMode] = useState("");
  const [dealerName, setDealerName] = useState("");
  const [marketName, setMarketName] = useState("");
  const [dealerVisits, setDealerVisits] = useState("");
  const [newPartyVisits, setNewPartyVisits] = useState("");
  const [details, setDetails] = useState("");
  const [error, setError] = useState<string | null>(null);
  const dealerSection = section === "SALES" || section === "RECOVERY";
  const dealers = useQuery<{ id: string; name: string }[]>({
    queryKey: ["auto-tasks", "manual", "dealers", officerId], enabled: officerId !== "" && dealerSection,
    queryFn: () => api.get(`${ROOT}/dealers?ownerId=${encodeURIComponent(officerId)}`),
  });
  const reset = () => { setDealerId(""); setAmount(""); setPaymentMode(""); setDealerName(""); setMarketName(""); setDealerVisits(""); setNewPartyVisits(""); setDetails(""); };
  const whole = (set: (v: string) => void) => (e: React.ChangeEvent<HTMLInputElement>) => { const v = e.target.value; if (v === "" || /^\d+$/.test(v)) set(v); };
  const valid = officerId !== "" && date >= o.today && (dealerSection ? dealerId !== "" && Number(amount) > 0
    : section === "APPOINTMENT" ? dealerName.trim() !== ""
      : section === "VISITS" ? Number(dealerVisits || 0) + Number(newPartyVisits || 0) > 0
        : details.trim() !== "");
  const save = useMutation({
    mutationFn: () => api.post(ROOT, {
      ownerId: officerId, date, section,
      ...(dealerSection ? { dealerId, amount: Number(amount), ...(section === "RECOVERY" && paymentMode ? { paymentMode } : {}) } : {}),
      ...(section === "APPOINTMENT" ? { dealerName: dealerName.trim(), marketName: marketName.trim() } : {}),
      ...(section === "VISITS" ? { dealerVisits: Number(dealerVisits || 0), newPartyVisits: Number(newPartyVisits || 0) } : {}),
      ...(details.trim() ? { text: details.trim() } : {}),
    }),
    onSuccess: () => { reset(); setError(null); onAssigned(); },
    onError: (e) => setError((e as Error).message),
  });
  const field = (label: string, child: React.ReactNode, wide = false) => <div className={cn("space-y-1", wide ? "w-full" : "w-52")}><label className="text-xs font-medium text-muted-foreground">{label}</label>{child}</div>;
  return (
    <section className="space-y-3 rounded-lg border bg-background p-4" aria-labelledby="assign-task-heading">
      <div>
        <h2 id="assign-task-heading" className="text-sm font-semibold">{L.assignTitle}</h2>
        <p className="text-xs text-muted-foreground">{L.assignHelp}</p>
      </div>
      <div className="flex flex-wrap items-end gap-3">
        {field(L.date, <DateInputDMY aria-label={L.date} className="w-44" min={o.today} value={date} onChange={(v) => setDate(v || o.today)} />)}
        {field(L.section, <NativeSelect aria-label={L.section} value={section} onChange={(e) => { setSection(e.target.value); setError(null); }} options={o.sections.map((s) => ({ value: s, label: L[s as keyof typeof LABELS] ?? s }))} />)}
        {dealerSection && <>
          {field(L.dealer, <NativeSelect dealerOptions aria-label={L.dealer} value={dealerId} onChange={(e) => setDealerId(e.target.value)} placeholder={officerId === "" ? L.pickOfficerFirst : (dealers.data?.length ?? 0) === 0 ? L.noDealers : L.selectDealer} options={(dealers.data ?? []).map((d) => ({ value: d.id, label: d.name }))} />)}
          {field(L.amount, <Input aria-label={L.amount} type="number" min="0" step="0.01" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />)}
          {section === "RECOVERY" && field(L.paymentMode, <NativeSelect aria-label={L.paymentMode} value={paymentMode} onChange={(e) => setPaymentMode(e.target.value)} placeholder="—" options={o.paymentModes.map((m) => ({ value: m, label: L[`pm${m}` as keyof typeof LABELS] ?? m }))} />)}
        </>}
        {section === "APPOINTMENT" && <>
          {field(L.dealerName, <Input aria-label={L.dealerName} value={dealerName} onChange={(e) => setDealerName(e.target.value)} maxLength={200} />)}
          {field(L.marketName, <Input aria-label={L.marketName} value={marketName} onChange={(e) => setMarketName(e.target.value)} maxLength={200} />)}
        </>}
        {section === "VISITS" && <>
          {field(L.dealerVisits, <Input aria-label={L.dealerVisits} inputMode="numeric" value={dealerVisits} onChange={whole(setDealerVisits)} placeholder="0" />)}
          {field(L.newPartyVisits, <Input aria-label={L.newPartyVisits} inputMode="numeric" value={newPartyVisits} onChange={whole(setNewPartyVisits)} placeholder="0" />)}
        </>}
      </div>
      {field(section === "OTHERS" ? L.details : L.detailsOptional, <Textarea aria-label={L.details} rows={3} maxLength={2000} value={details} onChange={(e) => setDetails(e.target.value)} placeholder={L.detailsPlaceholder} />, true)}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <div className="flex justify-end">
        <Button disabled={!valid || save.isPending} onClick={() => { setError(null); save.mutate(); }}><Plus className="h-4 w-4" /> {L.assign}</Button>
      </div>
    </section>
  );
}

function CancelDialog({ task, officerName, labels: L, onClose, onDone }: { task: OfficerOpenTask; officerName: string; labels: Record<keyof typeof LABELS, string>; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const reasonLabel = useLabel("task_mgmt.manual.reason");
  const m = useMutation({
    mutationFn: () => api.post(`${ROOT}/cancel`, { kind: task.kind, id: task.id, reason: reason.trim() }),
    onSuccess: onDone, onError: (e) => setError((e as Error).message),
  });
  const what = task.kind === "PLANNING" ? task.title : `${L[task.section as keyof typeof LABELS] ?? task.section}${task.dealerName ? ` · ${task.dealerName}` : ""}`;
  return (
    <Dialog open onOpenChange={(v) => { if (!v && !m.isPending) onClose(); }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{L.cancelTitle}</DialogTitle>
          <DialogDescription>{L.cancelBody.replace("{name}", officerName).replace("{task}", what).replace("{date}", formatDMY(task.date))}</DialogDescription>
        </DialogHeader>
        <div className="space-y-1">
          <label className="text-xs font-medium text-muted-foreground" htmlFor="cancel-reason">{L.reason}</label>
          <Textarea id="cancel-reason" aria-label={reasonLabel} rows={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} placeholder={L.reasonPlaceholder} autoFocus />
        </div>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={m.isPending}>{L.back}</Button>
          <Button variant="destructive" disabled={reason.trim().length < 3 || m.isPending} onClick={() => { setError(null); m.mutate(); }}><Ban className="h-4 w-4" /> {L.confirmCancel}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
