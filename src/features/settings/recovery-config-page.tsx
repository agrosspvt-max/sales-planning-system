"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Save, Check } from "lucide-react";
import { api } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/layout/page-header";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

import { L, useLabel } from "@/features/labels/label-ui";

interface RecoveryConfig {
  dueValidation: boolean;
  calendarEnabled: boolean;
  autoTasksEnabled: boolean;
  appointmentPartyPlanningEnabled: boolean;
}

/** Accessible ON/OFF switch (no external dependency — a styled button with role=switch). */
function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className={cn(
        "relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors",
        checked ? "bg-primary" : "bg-input",
      )}
    >
      <span className={cn("inline-block h-5 w-5 transform rounded-full bg-background shadow transition-transform", checked ? "translate-x-5" : "translate-x-0.5")} />
      <span className="sr-only">{label}</span>
    </button>
  );
}

/** Settings → Recovery Settings. Global persisted switches for Recovery, Calendar and Dealer Appointment. */
export function RecoveryConfigPage() {
  const qc = useQueryClient();
  const router = useRouter();
  const appointmentLabel = useLabel("settings.recovery.appointment_party_planning");
  const appointmentDescription = useLabel("settings.recovery.appointment_party_planning_description");
  const { data, isLoading } = useQuery<RecoveryConfig>({
    queryKey: ["recovery-config"],
    queryFn: () => api.get<RecoveryConfig>("/api/settings/recovery-config"),
  });

  const [dueValidation, setDueValidation] = useState(true);
  const [calendarEnabled, setCalendarEnabled] = useState(true);
  const [autoTasksEnabled, setAutoTasksEnabled] = useState(false);
  const [appointmentPartyPlanningEnabled, setAppointmentPartyPlanningEnabled] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (data) {
      setDueValidation(data.dueValidation);
      setCalendarEnabled(data.calendarEnabled);
      setAutoTasksEnabled(data.autoTasksEnabled);
      setAppointmentPartyPlanningEnabled(data.appointmentPartyPlanningEnabled ?? false);
    }
  }, [data]);

  const saveMut = useMutation({
    mutationFn: () => api.put<RecoveryConfig>("/api/settings/recovery-config", { dueValidation, calendarEnabled, autoTasksEnabled, appointmentPartyPlanningEnabled }),
    onSuccess: (c) => {
      qc.setQueryData(["recovery-config"], c);
      qc.invalidateQueries({ queryKey: ["calendar"] });
      qc.invalidateQueries({ queryKey: ["calendar-upcoming"] });
      qc.invalidateQueries({ queryKey: ["daily-work"] });
      router.refresh();
      setSaved(true);
      setTimeout(() => setSaved(false), 2500);
    },
  });

  const dirty = !!data && (data.dueValidation !== dueValidation || data.calendarEnabled !== calendarEnabled || data.autoTasksEnabled !== autoTasksEnabled || (data.appointmentPartyPlanningEnabled ?? false) !== appointmentPartyPlanningEnabled);

  return (
    <div className="max-w-2xl space-y-5">
      <PageHeader
        title={<L k="nav.recovery_settings" />}
        subtitle="Global Recovery and Calendar settings. Changes apply across the system with no deployment needed."
      />

      {isLoading ? (
        <Skeleton className="h-40 w-full" />
      ) : (
        <>
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Enable Due Recovery Validation</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="flex items-start gap-3">
                <Toggle checked={dueValidation} onChange={setDueValidation} label="Enable Due Recovery Validation" />
                <div className="text-sm">
                  <span className="font-medium">{dueValidation ? "ON" : "OFF"}</span>
                  <span className="block text-xs text-muted-foreground">
                    Require Due Recovery Plan to cover Overdue + Due before entering Running Recovery Plan.
                    When OFF, Running Recovery Plan is editable immediately with no threshold check.
                  </span>
                </div>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Enable Calendar</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="flex items-start gap-3">
                <Toggle checked={calendarEnabled} onChange={setCalendarEnabled} label="Enable Calendar" />
                <div className="text-sm">
                  <span className="font-medium">{calendarEnabled ? "ON" : "OFF"}</span>
                  <span className="block text-xs text-muted-foreground">
                    Enable the Calendar feature and Calendar-related reminders across the system.
                  </span>
                </div>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Enable Auto Tasks</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="flex items-start gap-3">
                <Toggle checked={autoTasksEnabled} onChange={setAutoTasksEnabled} label="Enable Auto Tasks" />
                <div className="text-sm">
                  <span className="font-medium">{autoTasksEnabled ? "ON" : "OFF"}</span>
                  <span className="block text-xs text-muted-foreground">
                    Show the &ldquo;Today&rsquo;s Auto Tasks&rdquo; block in Daily Work. This only controls
                    visibility of that block — Auto Tasks continue to schedule, materialize, reschedule and flow
                    into the Daily Plan and Daily Report exactly as before whether this is ON or OFF.
                  </span>
                </div>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader><CardTitle className="text-base">{appointmentLabel}</CardTitle></CardHeader>
            <CardContent>
              <div className="flex items-start gap-3">
                <Toggle checked={appointmentPartyPlanningEnabled} onChange={setAppointmentPartyPlanningEnabled} label={appointmentLabel} />
                <div className="text-sm">
                  <span className="font-medium">{appointmentPartyPlanningEnabled ? "ON" : "OFF"}</span>
                  <span className="block text-xs text-muted-foreground">{appointmentDescription}</span>
                </div>
              </div>
            </CardContent>
          </Card>

          <div className="flex items-center gap-3">
            <Button onClick={() => saveMut.mutate()} disabled={!dirty || saveMut.isPending}>
              {saveMut.isPending ? (
                <><Loader2 className="h-4 w-4 animate-spin" /> Saving…</>
              ) : (
                <><Save className="h-4 w-4" /> Save</>
              )}
            </Button>
            {saved && (
              <span className="flex items-center gap-1 text-sm text-success">
                <Check className="h-4 w-4" /> Saved
              </span>
            )}
            {saveMut.isError && <span className="text-sm text-destructive">{(saveMut.error as Error).message}</span>}
          </div>
        </>
      )}
    </div>
  );
}
