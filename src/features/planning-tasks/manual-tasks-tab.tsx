"use client";

import { useMemo, useState } from "react";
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
  dayDate: "task_mgmt.manual.day_date", otherDates: "task_mgmt.manual.other_dates", pastDate: "task_mgmt.manual.past_date",
  colDealer: "col.dealer", colTaskType: "daily_work.col.task_type", colTodaysPlan: "daily_work.col.todays_plan",
  colPaymentMode: "daily_work.col.payment_mode", colMarket: "daily_work.col.market", colPlanningTask: "task_mgmt.calendar.planning_task",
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
  const [date, setDate] = useState(""); // one date for both halves: the day to assign on and the day whose open tasks are listed
  const [notice, setNotice] = useState<string | null>(null);
  const open = useQuery<{ officerId: string; tasks: OfficerOpenTask[] }>({
    queryKey: ["auto-tasks", "manual", "open", officerId], enabled: officerId !== "",
    queryFn: () => api.get(`${ROOT}/open?officerId=${encodeURIComponent(officerId)}`),
  });
  const [cancelling, setCancelling] = useState<OfficerOpenTask | null>(null);
  const refresh = () => { qc.invalidateQueries({ queryKey: ["auto-tasks", "manual", "open"] }); qc.invalidateQueries({ queryKey: ["auto-tasks", "planning"] }); qc.invalidateQueries({ queryKey: ["calendar"] }); qc.invalidateQueries({ queryKey: ["calendar-upcoming"] }); };

  if (options.isLoading || !options.data) return options.error ? <p className="text-sm text-destructive">{(options.error as Error).message}</p> : <Skeleton className="h-64 w-full" />;
  const o = options.data;
  const day = date || o.today;
  const officerOptions = o.officers.map((x) => ({ value: x.id, label: `${x.name} · ${x.roleLabel}${x.state ? ` · ${x.state}` : ""}` }));
  const officerName = o.officers.find((x) => x.id === officerId)?.name ?? "";

  return (
    <div className="space-y-5" data-manual-tasks>
      <div className="flex flex-wrap items-end gap-3 rounded-lg border bg-background p-3">
        <div className="w-80 max-w-full space-y-1">
          <label className="text-xs font-medium text-muted-foreground">{L.officer}</label>
          <SearchableSelect ariaLabel={L.officer} placeholder={L.selectOfficer} emptyText={L.noOfficers} options={officerOptions} value={officerId} onChange={(v) => { setOfficerId(v); setNotice(null); }} />
        </div>
        <div className="space-y-1">
          <label className="text-xs font-medium text-muted-foreground">{L.dayDate}</label>
          <DateInputDMY aria-label={L.dayDate} className="w-44" value={day} onChange={(v) => { setDate(v || o.today); setNotice(null); }} />
        </div>
      </div>
      {notice && <p role="status" className="rounded-md border bg-muted/30 px-3 py-2 text-sm">{notice}</p>}

      {o.canSend && <AssignForm options={o} officerId={officerId} date={day} labels={L} onAssigned={() => { setNotice(L.assigned.replace("{name}", officerName)); refresh(); }} />}

      <section className="space-y-3 rounded-lg border bg-background p-4" aria-labelledby="open-tasks-heading">
        <div>
          <h2 id="open-tasks-heading" className="text-sm font-semibold">{L.openTitle} · {formatDMY(day)}</h2>
          <p className="text-xs text-muted-foreground">{L.openHelp}</p>
        </div>
        {!officerId ? <p className="py-4 text-sm text-muted-foreground">{L.pickToReview}</p> : open.isLoading ? <Skeleton className="h-24 w-full" /> : open.error ? <p className="text-sm text-destructive">{(open.error as Error).message}</p>
          : <OpenTasksByDay tasks={open.data?.tasks ?? []} day={day} labels={L} onPickDate={setDate} onCancel={setCancelling} />}
      </section>

      {cancelling && <CancelDialog task={cancelling} officerName={officerName} labels={L} onClose={() => setCancelling(null)} onDone={() => { setCancelling(null); setNotice(L.cancelled); refresh(); }} />}
    </div>
  );
}

function AssignForm({ options: o, officerId, date, labels: L, onAssigned }: { options: ManualTaskOptions; officerId: string; date: string; labels: Record<keyof typeof LABELS, string>; onAssigned: () => void }) {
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
        {field(L.date, <div className={cn("flex h-10 items-center rounded-md border bg-muted/40 px-3 text-sm tabular-nums", date < o.today && "border-warning text-warning")} data-assign-date={date}>{formatDMY(date)}</div>)}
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
      {date < o.today && <p className="text-xs text-warning">{L.pastDate}</p>}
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

type DaySection = "SALES" | "RECOVERY" | "APPOINTMENT" | "VISITS" | "OTHERS" | "PLANNING";
const DAY_SECTIONS: readonly DaySection[] = ["SALES", "RECOVERY", "APPOINTMENT", "VISITS", "OTHERS", "PLANNING"];

/**
 * The selected officer's open tasks on ONE date, laid out like their Daily Work: a tab per section (Sales, Recovery, Dealer Appointment, Visits, Others, Planning) with that
 * day's count, and each section's own columns. Open tasks on other dates (overdue ones especially) are offered as date buttons, so nothing open is out of reach.
 */
function OpenTasksByDay({ tasks, day, labels: L, onPickDate, onCancel }: {
  tasks: OfficerOpenTask[]; day: string; labels: Record<keyof typeof LABELS, string>; onPickDate: (d: string) => void; onCancel: (t: OfficerOpenTask) => void;
}) {
  const onDay = useMemo(() => tasks.filter((t) => t.date === day), [tasks, day]);
  const bySection = useMemo(() => {
    const m = new Map<DaySection, OfficerOpenTask[]>(DAY_SECTIONS.map((s) => [s, []]));
    for (const t of onDay) m.get((DAY_SECTIONS.includes(t.section as DaySection) ? t.section : "OTHERS") as DaySection)!.push(t);
    return m;
  }, [onDay]);
  const otherDates = useMemo(() => {
    const counts = new Map<string, { n: number; overdue: boolean }>();
    for (const t of tasks) if (t.date !== day) { const c = counts.get(t.date) ?? { n: 0, overdue: false }; c.n++; c.overdue ||= t.overdue; counts.set(t.date, c); }
    return [...counts.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [tasks, day]);
  const [picked, setPicked] = useState<DaySection | null>(null);
  const section = picked ?? DAY_SECTIONS.find((s) => bySection.get(s)!.length > 0) ?? "SALES";
  const rows = bySection.get(section)!;
  const kindLabel = (t: OfficerOpenTask) => L[`kind${t.kind}` as keyof typeof LABELS];
  const info = (t: OfficerOpenTask) => <TaskInfoButton className="ml-1 align-middle" details={t.details} />;
  const action = (t: OfficerOpenTask) => t.kind === "BILLING" ? <span className="inline-block max-w-[10rem] text-xs text-muted-foreground">{L.billingKeeps}</span>
    : t.cancellable ? <Button size="sm" variant="outline" className="text-destructive" onClick={() => onCancel(t)}><Ban className="h-4 w-4" /> {L.cancel}</Button> : null;
  const money = (n: number | null) => (n != null ? formatCurrency(n) : "—");
  const cols: Record<DaySection, { head: string; cell: (t: OfficerOpenTask) => React.ReactNode; className?: string }[]> = {
    SALES: [
      { head: L.colDealer, cell: (t) => <>{t.dealerName ?? "—"}{info(t)}</> },
      { head: L.colTaskType, cell: kindLabel },
      { head: L.colTodaysPlan, cell: (t) => money(t.amount), className: "text-right tabular-nums" },
    ],
    RECOVERY: [
      { head: L.colDealer, cell: (t) => <>{t.dealerName ?? "—"}{info(t)}</> },
      { head: L.colTaskType, cell: kindLabel },
      { head: L.colTodaysPlan, cell: (t) => money(t.amount), className: "text-right tabular-nums" },
      { head: L.colPaymentMode, cell: (t) => (t.paymentMode ? L[`pm${t.paymentMode}` as keyof typeof LABELS] ?? t.paymentMode : "—") },
    ],
    APPOINTMENT: [
      { head: L.dealerName, cell: (t) => <>{t.dealerName ?? "—"}{info(t)}</> },
      { head: L.colMarket, cell: (t) => t.marketName || "—" },
    ],
    VISITS: [
      { head: L.dealerVisits, cell: (t) => <>{t.dealerVisits ?? 0}{info(t)}</>, className: "tabular-nums" },
      { head: L.newPartyVisits, cell: (t) => t.newPartyVisits ?? 0, className: "tabular-nums" },
    ],
    OTHERS: [{ head: L.details, cell: (t) => <span className="whitespace-pre-line">{t.details ?? "—"}</span> }],
    PLANNING: [{ head: L.colPlanningTask, cell: (t) => t.title }],
  };
  return (
    <div className="space-y-3" data-open-day={day}>
      <div className="inline-flex flex-wrap rounded-md border bg-background p-0.5 text-sm" role="group" aria-label={L.openTitle}>
        {DAY_SECTIONS.map((s) => {
          const n = bySection.get(s)!.length;
          return (
            <button key={s} type="button" aria-pressed={section === s} data-open-section={s} onClick={() => setPicked(s)}
              className={cn("rounded px-3 py-1.5 font-medium", section === s ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground")}>
              {L[s]}{n > 0 && <span className={cn("ml-1.5 rounded-full px-1.5 text-xs font-semibold", section === s ? "bg-primary-foreground/20" : "bg-muted")}>{n}</span>}
            </button>
          );
        })}
      </div>
      <div className="overflow-x-auto">
        <Table numbered className="min-w-[560px]">
          <TableHeader><TableRow>
            {cols[section].map((c) => <TableHead key={c.head} className={c.className}>{c.head}</TableHead>)}
            <TableHead>{L.colBy}</TableHead>
            <TableHead className="sticky right-0 w-40 bg-muted text-right">{L.colAction}</TableHead>
          </TableRow></TableHeader>
          <TableBody>
            {rows.length === 0 ? (
              <TableRow><TableCell colSpan={cols[section].length + 3} className="py-6 text-center text-muted-foreground">{L.openEmpty}</TableCell></TableRow>
            ) : rows.map((t) => (
              <TableRow key={`${t.kind}:${t.id}`} data-open-task={t.kind}>
                {cols[section].map((c, i) => <TableCell key={c.head} className={cn(c.className, i === 0 && "font-medium")}>{c.cell(t)}{i === 0 && t.overdue && <Badge variant="warning" className="ml-2">{L.overdue}</Badge>}</TableCell>)}
                <TableCell>{t.createdBy ?? "—"}</TableCell>
                <TableCell className="sticky right-0 bg-background text-right shadow-[-6px_0_6px_-6px_rgba(0,0,0,0.25)]">{action(t)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {otherDates.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 text-xs" data-other-dates>
          <span className="text-muted-foreground">{L.otherDates}</span>
          {otherDates.map(([d, c]) => (
            <button key={d} type="button" onClick={() => { onPickDate(d); setPicked(null); }}
              className={cn("rounded-full border px-2 py-0.5 tabular-nums hover:bg-accent", c.overdue && "border-warning/60 text-warning")}>
              {formatDMY(d)} ({c.n})
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
