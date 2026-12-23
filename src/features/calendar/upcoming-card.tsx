"use client";

import { DealerOrder } from "@/features/dealers/dealer-table-ui";
import { formatDMY } from "@/lib/date-format";
import { DealerName } from "@/features/dealers/dealer-name-ui";
import Link from "next/link";
import { PartyLink } from "@/features/calendar/party-link";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api-client";
import { formatSchemeCurrency as formatCurrency } from "@/lib/utils";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { useLabel } from "@/features/labels/label-ui";
import type { UpcomingItem } from "@/features/calendar/calendar.server";

const shortDate = (dk: string) => formatDMY(dk);

/**
 * Dashboard "Upcoming — Next 5 Days" card. Reuses /api/calendar/upcoming (scoped server-side), showing only
 * future conversions + notes. Conversions link to Scheme Planning; notes link to the calendar.
 */
function calendarItemHref(date: string, type: string, item: { ownerId: string; id: string }) {
  return "/planning/calendar?" + new URLSearchParams({ date, owner: item.ownerId, item: type + ":" + item.id });
}

export function UpcomingCard({ partyPlanningEnabled = false }: { partyPlanningEnabled?: boolean }) {
  const { data, isLoading } = useQuery<UpcomingItem[]>({ queryKey: ["calendar-upcoming"], queryFn: () => api.get("/api/calendar/upcoming") });
  const L = {
    title: useLabel("calendar.upcoming_days"),
    none: useLabel("calendar.no_upcoming"),
    conversion: useLabel("calendar.conversion"),
    note: useLabel("calendar.note"),
    scheme: useLabel("calendar.scheme"),
    schemes: useLabel("calendar.schemes"),
    partyAppointment: useLabel("calendar.party_appointment"),
    market: useLabel("calendar.market"),
    billingTask: useLabel("daily_work.task_type.billing_exception"),
    planningTask: useLabel("task_mgmt.calendar.planning_task"), manualTask: useLabel("calendar.heading.manual"),
    SALES: useLabel("daily_work.section.sales"), RECOVERY: useLabel("daily_work.section.recovery"), APPOINTMENT: useLabel("daily_work.section.appointment"),
    VISITS: useLabel("daily_work.section.visits"), OTHERS: useLabel("daily_work.section.others"), SCHEME_CONVERSION: useLabel("daily_work.section.scheme_conversion"),
    dealerVisits: useLabel("calendar.dealer_visits"), newPartyVisits: useLabel("calendar.new_party_visits"),
  };
  const sectionText = (s: string) => (L as Record<string, string>)[s] ?? s;

  return (
    <Card>
      <CardContent className="pt-6">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">{L.title}</h2>
          <Link href="/planning/calendar" className="text-xs text-primary hover:underline">{useLabel("calendar.title")}</Link>
        </div>
        {isLoading ? (
          <Skeleton className="h-24 w-full" />
        ) : (data?.length ?? 0) === 0 ? (
          <p className="text-sm text-muted-foreground">{L.none}</p>
        ) : (
          <ul className="space-y-2"><DealerOrder>
            {data!.map((it, i) => (
              <li data-dealer-id={it.event?.dealerId ?? it.billingTask?.dealerId ?? it.manualTask?.task?.dealerId ?? undefined} key={i} className="flex items-start gap-3 border-b pb-2 text-sm last:border-0 last:pb-0">
                <span className="w-20 shrink-0 pt-0.5 text-xs font-medium text-muted-foreground tabular-nums">{shortDate(it.dateKey)}</span>
                {it.kind === "CONVERSION" && it.event ? (
                  <Link href="/planning/scheme/plans" className="min-w-0 flex-1 hover:underline">
                    <div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{L.conversion}</div>
                    <div className="truncate font-medium"><DealerName id={it.event.dealerId} name={it.event.dealerName} /></div>
                    <div className="text-xs text-muted-foreground">{it.event.numberOfSchemes} {it.event.numberOfSchemes === 1 ? L.scheme : L.schemes} · {formatCurrency(it.event.totalSchemeAmount)}</div>
                  </Link>
                ) : it.kind === "PARTY_APPOINTMENT" && it.partyEvent ? (
                  // Party Planning off (PARTY_PLANNING_ENABLED): the appointment stays listed but no longer links into the module.
                  <PartyLink enabled={partyPlanningEnabled} className="min-w-0 flex-1">
                    <div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{L.partyAppointment}</div>
                    <div className="truncate font-medium">{it.partyEvent.partyName}</div>
                    {it.partyEvent.marketName && <div className="text-xs text-muted-foreground">{L.market}: {it.partyEvent.marketName}</div>}
                  </PartyLink>
                ) : it.kind === "BILLING_TASK" && it.billingTask ? (
                  <Link href={calendarItemHref(it.dateKey, "billing", it.billingTask)} className="min-w-0 flex-1 hover:underline">
                    <div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{L.billingTask}</div>
                    <div className="truncate font-medium"><DealerName id={it.billingTask.dealerId} name={it.billingTask.dealerName} /></div>
                    <div className="text-xs text-muted-foreground">{formatCurrency(it.billingTask.amount)} · {it.billingTask.ownerName}</div>
                  </Link>
                ) : it.kind === "PLANNING_TASK" && it.planningTask ? (
                  <Link href={calendarItemHref(it.dateKey, "planning", it.planningTask)} className="min-w-0 flex-1 hover:underline" data-upcoming-kind="planning">
                    <div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{L.planningTask}</div>
                    <div className="truncate font-medium">{it.planningTask.title}</div>
                    <div className="text-xs text-muted-foreground">{it.planningTask.ownerName}</div>
                  </Link>
                ) : it.kind === "MANUAL_TASK" && it.manualTask?.task ? (
                  <Link href={calendarItemHref(it.dateKey, "task", it.manualTask)} className="min-w-0 flex-1 hover:underline" data-upcoming-kind="manual">
                    <div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{L.manualTask.replace("{section}", sectionText(it.manualTask.task.section))}</div>
                    <div className="truncate font-medium">
                      {it.manualTask.task.dealerId && it.manualTask.task.dealerName ? <DealerName id={it.manualTask.task.dealerId} name={it.manualTask.task.dealerName} />
                        : it.manualTask.task.typedDealerName ? `${it.manualTask.task.typedDealerName}${it.manualTask.task.marketName ? ` · ${it.manualTask.task.marketName}` : ""}`
                          : it.manualTask.task.section === "VISITS" ? `${L.dealerVisits}: ${it.manualTask.task.dealerVisits ?? 0} · ${L.newPartyVisits}: ${it.manualTask.task.newPartyVisits ?? 0}`
                            : it.manualTask.text}
                    </div>
                    <div className="text-xs text-muted-foreground">{it.manualTask.task.amount != null ? `${formatCurrency(it.manualTask.task.amount)} · ` : ""}{it.manualTask.ownerName}</div>
                  </Link>
                ) : it.note ? (
                  <Link href={calendarItemHref(it.dateKey, "note", it.note)} className="min-w-0 flex-1 hover:underline">
                    <div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{L.note}</div>
                    <div className="truncate">{it.note.text}</div>
                  </Link>
                ) : null}
              </li>
            ))}
          </DealerOrder></ul>
        )}
      </CardContent>
    </Card>
  );
}
