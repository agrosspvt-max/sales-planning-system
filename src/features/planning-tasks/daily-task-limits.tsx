"use client";
import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Save, Search } from "lucide-react";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  RESCHEDULE_LIMIT_BOUNDS, RESCHEDULE_LIMIT_SECTIONS, cleanLimitDays, resolveRescheduleLimit,
  type DailyRescheduleLimits, type LimitSource, type RescheduleLimitSection,
} from "@/features/daily-work/reschedule-limits";
import type { DailyLimitsBoard } from "./daily-limits.server";

const KEY = ["auto-tasks", "daily-limits"] as const;
const SECTION_LABEL: Record<RescheduleLimitSection, string> = { SALES: "Sales", RECOVERY: "Recovery" };
const SOURCE_LABEL: Record<LimitSource, string> = { OFFICER: "officer setting", STATE: "state setting", SECTION: "section default" };

/** Text-box drafts: "" = not set. */
interface SectionDraft { default: string; states: Record<string, string>; officers: Record<string, string> }
type Draft = Record<RescheduleLimitSection, SectionDraft>;

const toDraft = (l: DailyRescheduleLimits): Draft => Object.fromEntries(RESCHEDULE_LIMIT_SECTIONS.map((s) => [s, {
  default: l[s].default == null ? "" : String(l[s].default),
  states: Object.fromEntries(Object.entries(l[s].states).map(([k, v]) => [k, String(v)])),
  officers: Object.fromEntries(Object.entries(l[s].officers).map(([k, v]) => [k, String(v)])),
}])) as Draft;

const filled = (m: Record<string, string>) => Object.fromEntries(Object.entries(m).filter(([, v]) => v.trim() !== "").map(([k, v]) => [k, cleanLimitDays(v)!]));
/** The draft as limits (only valid when `draftErrors` is 0). */
export const fromDraft = (d: Draft): DailyRescheduleLimits => Object.fromEntries(RESCHEDULE_LIMIT_SECTIONS.map((s) => [s, {
  default: d[s].default.trim() === "" ? null : cleanLimitDays(d[s].default), states: filled(d[s].states), officers: filled(d[s].officers),
}])) as DailyRescheduleLimits;
const invalid = (v: string | undefined) => !!v && v.trim() !== "" && cleanLimitDays(v) === null;
export const draftErrors = (d: Draft): number => RESCHEDULE_LIMIT_SECTIONS.reduce((n, s) =>
  n + (invalid(d[s].default) ? 1 : 0) + Object.values(d[s].states).filter(invalid).length + Object.values(d[s].officers).filter(invalid).length, 0);

export function DailyTaskLimits() {
  const qc = useQueryClient();
  const { data, isLoading, error } = useQuery<DailyLimitsBoard>({ queryKey: KEY, queryFn: () => api.get<DailyLimitsBoard>("/api/auto-tasks/daily-limits") });
  const [section, setSection] = useState<RescheduleLimitSection>("RECOVERY");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [stateFilter, setStateFilter] = useState("");
  const [search, setSearch] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => { if (data && !draft) setDraft(toDraft(data.limits)); }, [data, draft]);

  const save = useMutation({
    mutationFn: (limits: DailyRescheduleLimits) => api.put<DailyRescheduleLimits>("/api/auto-tasks/daily-limits", limits),
    onSuccess: (limits) => { setDraft(toDraft(limits)); setNotice("Daily task reschedule limits saved."); void qc.invalidateQueries({ queryKey: KEY }); },
  });

  const officers = useMemo(() => (data?.officers ?? []).filter((o) =>
    (!stateFilter || o.stateId === stateFilter) && (!search.trim() || o.name.toLowerCase().includes(search.trim().toLowerCase()))), [data, stateFilter, search]);

  if (isLoading || !data || !draft) return error ? <p className="text-sm text-destructive">{(error as Error).message}</p> : <Skeleton className="h-64 w-full" />;
  const readOnly = !data.canUpdate;
  const errors = draftErrors(draft);
  const dirty = JSON.stringify(fromDraft(draft)) !== JSON.stringify(fromDraft(toDraft(data.limits)));
  const current = errors === 0 ? fromDraft(draft) : null;
  const sec = draft[section];
  const setSec = (patch: Partial<SectionDraft>) => { setNotice(null); setDraft((d) => d && ({ ...d, [section]: { ...d[section], ...patch } })); };
  const applies = (officerId: string, stateId: string | null) => {
    if (!current) return "—";
    const r = resolveRescheduleLimit(current, section, officerId, stateId);
    return r ? `${r.days} day${r.days === 1 ? "" : "s"} (${SOURCE_LABEL[r.source]})` : "No limit";
  };
  const sectionDefault = current?.[section].default;

  return (
    <div className="space-y-4" data-daily-task-limits>
      <div className="rounded-lg border bg-background p-3 text-sm text-muted-foreground">
        How many days ahead a Sales Officer can move a Daily Work task in <span className="font-medium text-foreground">one reschedule</span>, counted from today
        (3 on 12/12 allows up to 15/12). The most specific setting wins: Sales Officer → State → Section default. Blank = no limit.
        Billing Exception and CN tasks keep their own rules.
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div role="group" aria-label="Daily Work section" className="inline-flex rounded-md border bg-background p-0.5 text-sm">
          {RESCHEDULE_LIMIT_SECTIONS.map((s) => (
            <button key={s} type="button" aria-pressed={section === s} onClick={() => setSection(s)}
              className={cn("rounded px-4 py-1.5 font-medium", section === s ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground")}>{SECTION_LABEL[s]}</button>
          ))}
        </div>
        <div className="flex items-center gap-3">
          {notice && <span role="status" className="text-sm text-emerald-700 dark:text-emerald-400">{notice}</span>}
          {errors > 0 && <span role="alert" className="text-sm text-destructive">Use whole days from {RESCHEDULE_LIMIT_BOUNDS.min} to {RESCHEDULE_LIMIT_BOUNDS.max}, or leave blank ({errors} to fix).</span>}
          {save.error && <span role="alert" className="text-sm text-destructive">{(save.error as Error).message}</span>}
          <Button size="sm" onClick={() => current && save.mutate(current)} disabled={readOnly || !dirty || errors > 0 || save.isPending}>
            <Save className="mr-1.5 h-4 w-4" />{save.isPending ? "Saving…" : "Save limits"}
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap items-end gap-3 rounded-lg border bg-background p-3">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">{SECTION_LABEL[section]} — section default</p>
          <p className="text-xs text-muted-foreground">Applies to every Sales Officer without a state or officer setting.</p>
        </div>
        <DaysInput label={`${SECTION_LABEL[section]} section default (days)`} value={sec.default} disabled={readOnly} onChange={(v) => setSec({ default: v })} />
      </div>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <div className="rounded-lg border bg-background">
          <div className="border-b px-3 py-2"><p className="text-sm font-medium">State-wise</p><p className="text-xs text-muted-foreground">Overrides the section default for that state.</p></div>
          <Table>
            <TableHeader><TableRow><TableHead>State</TableHead><TableHead className="w-36">Max days</TableHead></TableRow></TableHeader>
            <TableBody>
              {data.states.map((s) => (
                <TableRow key={s.id} data-state-limit={s.id}>
                  <TableCell className="font-medium">{s.name}</TableCell>
                  <TableCell><DaysInput label={`${SECTION_LABEL[section]} limit for ${s.name} (days)`} value={sec.states[s.id] ?? ""} disabled={readOnly}
                    placeholder={sectionDefault != null ? String(sectionDefault) : "No limit"} onChange={(v) => setSec({ states: { ...sec.states, [s.id]: v } })} /></TableCell>
                </TableRow>
              ))}
              {data.states.length === 0 && <TableRow><TableCell colSpan={2} className="py-6 text-center text-muted-foreground">No states.</TableCell></TableRow>}
            </TableBody>
          </Table>
        </div>

        <div className="rounded-lg border bg-background">
          <div className="flex flex-wrap items-end justify-between gap-2 border-b px-3 py-2">
            <div><p className="text-sm font-medium">Sales Officer-wise</p><p className="text-xs text-muted-foreground">Overrides the state and section settings for that officer.</p></div>
            <div className="flex flex-wrap gap-2">
              <select aria-label="Filter officers by state" className="h-9 rounded-md border border-input bg-background px-2 text-sm" value={stateFilter} onChange={(e) => setStateFilter(e.target.value)}>
                <option value="">All states</option>
                {data.states.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
              <div className="relative">
                <Search className="pointer-events-none absolute left-2 top-2.5 h-4 w-4 text-muted-foreground" aria-hidden="true" />
                <Input aria-label="Search officers" placeholder="Search officer" className="h-9 w-48 pl-8" value={search} onChange={(e) => setSearch(e.target.value)} />
              </div>
            </div>
          </div>
          <Table>
            <TableHeader><TableRow><TableHead>Sales Officer</TableHead><TableHead>State</TableHead><TableHead className="w-36">Max days</TableHead><TableHead>Applies</TableHead></TableRow></TableHeader>
            <TableBody>
              {officers.map((o) => {
                const statePlaceholder = current ? resolveRescheduleLimit({ ...current, [section]: { ...current[section], officers: {} } }, section, o.id, o.stateId) : null;
                return (
                  <TableRow key={o.id} data-officer-limit={o.id}>
                    <TableCell className="font-medium">{o.name}</TableCell>
                    <TableCell>{o.stateName ?? "—"}</TableCell>
                    <TableCell><DaysInput label={`${SECTION_LABEL[section]} limit for ${o.name} (days)`} value={sec.officers[o.id] ?? ""} disabled={readOnly}
                      placeholder={statePlaceholder ? String(statePlaceholder.days) : "No limit"} onChange={(v) => setSec({ officers: { ...sec.officers, [o.id]: v } })} /></TableCell>
                    <TableCell className="whitespace-nowrap text-sm text-muted-foreground">{applies(o.id, o.stateId)}</TableCell>
                  </TableRow>
                );
              })}
              {officers.length === 0 && <TableRow><TableCell colSpan={4} className="py-6 text-center text-muted-foreground">No Sales Officers match.</TableCell></TableRow>}
            </TableBody>
          </Table>
        </div>
      </div>
    </div>
  );
}

function DaysInput({ label, value, onChange, disabled, placeholder = "No limit" }: { label: string; value: string; onChange: (v: string) => void; disabled?: boolean; placeholder?: string }) {
  const bad = value.trim() !== "" && cleanLimitDays(value) === null;
  return <Input type="number" inputMode="numeric" min={RESCHEDULE_LIMIT_BOUNDS.min} max={RESCHEDULE_LIMIT_BOUNDS.max} step={1} aria-label={label} aria-invalid={bad || undefined}
    className={cn("h-9 w-28", bad && "border-destructive")} value={value} placeholder={placeholder} disabled={disabled} onChange={(e) => onChange(e.target.value)} />;
}
