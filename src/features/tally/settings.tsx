"use client";
import { L } from "@/features/labels/label-ui";
import { RecoveryDiagnosticButton } from "./recovery-diagnostic-dialog";
import { TallyDaybookSync } from "./daybook-sync";
import { TallyDaybookReview } from "./daybook-review";
import { TallyDataFlow } from "./data-flow";
import { TallySalesRefresh } from "./sales-refresh";
import { TallyMissingRecords } from "./missing-records";
import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { refreshProgress, canRestartRefresh, type ReadProgress } from "./progress";
const displayTime = (value?: string | null) =>
  value
    ? new Date(value).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })
    : "Waiting for office PC";
const reasons: Record<string, string> = {
  LEDGER_UNAVAILABLE: "Ledger could not be read",
  BILLS_LEDGER_MISMATCH: "Bills and ledger balance differ",
  MULTIPLE_LIVE_LEDGERS_FOR_DEALER: "More than one ledger maps to this dealer",
  NEGATIVE_RECOVERY_BUCKET: "Bill credits need reconciliation before recovery buckets can update",
};
const reasonText = (code: string) => reasons[code] ?? "Needs review";
export function TallySettings({ daybookMonth, sales = false, canRefresh, canManageConnector }: {
  daybookMonth?: string;
  sales?: boolean;
  canRefresh: boolean;
  canManageConnector: boolean;
}) {
  const [access, setAccess] = useState<{ agentId: string; token: string } | null>(null);
  const q = useQuery<{
    configured: boolean;
    connectionAddress?: string | null;
    enabled?: boolean;
    lastSeenAt?: string | null;
    lastPublishedAt?: string | null;
    lastError?: string | null;
    refreshRequestedAt?: string | null;
    job?: {
      id: string;
      status: string;
      createdAt: string;
      completedAt: string | null;
      leaseExpiresAt: string;
      summary?: {
        progress?: ReadProgress;
        updatedPlans?: number;
        updatedDealers?: number;
        held?: { name: string; reason: string }[];
        zeroedUnavailable?: { name: string; dealerId: string }[];
        creditAdvances?: { name: string; dealerId: string }[];
      };
    } | null;
  }>({
    queryKey: ["tally-status"],
    queryFn: () => api.get("/api/tally/status"),
    refetchInterval: 5000,
  });
  const restart = useMutation({
    mutationFn: () => api.post("/api/tally/restart", { jobId: q.data?.job?.id }),
    onSuccess: () => {
      void q.refetch();
    },
  });
  const revoke = useMutation({
    mutationFn: () => api.del("/api/tally/setup"),
    onSuccess: () => {
      setAccess(null);
      q.refetch();
    },
  });
  const setup = useMutation({
    mutationFn: () => api.post<{ agentId: string; token: string }>("/api/tally/setup", {}),
    onSuccess: (r) => {
      setAccess(r);
      q.refetch();
    },
  });
  const progress = refreshProgress(
    q.data
      ? {
          ...q.data,
          job: q.data.job
            ? {
                ...q.data.job,
                heldCount: q.data.job.summary?.held?.length ?? 0,
                progress: q.data.job.summary?.progress,
              }
            : null,
        }
      : null,
    q.data?.refreshRequestedAt,
  );
  return (
    <div className="w-full max-w-7xl space-y-4">
      <h1 className="text-xl font-semibold"><L k="nav.tally_connection" /></h1>
      <TallyDataFlow daybook={!!daybookMonth} sales={sales} />
      {sales && <TallySalesRefresh chooseMonth canRefresh={canRefresh} />}
      {daybookMonth && (
        <>
          <TallyDaybookSync currentMonth={daybookMonth} salesComparison={sales} canRefresh={canRefresh} />
          <TallyDaybookReview />
        </>
      )}
      {sales && <TallyMissingRecords canRefresh={canRefresh} />}
      <p>
        The office connector sends verified bill balances to current-month Recovery plans. Other
        plans and entered planning figures are preserved.
      </p>
      {q.error && <p role="alert">{q.error.message}</p>}
      {q.data?.configured && q.data.enabled ? (
        <div>
          <p>Connector configured</p>
          {canManageConnector && (
            <Button variant="outline" disabled={revoke.isPending} onClick={() => revoke.mutate()}>
              Disable connection
            </Button>
          )}
          <p>Last contact: {displayTime(q.data.lastSeenAt)}</p>
          <p role="status">{progress.message}</p>
          {canRefresh && canRestartRefresh(
            q.data.job
              ? { ...q.data.job, heldCount: 0, progress: q.data.job.summary?.progress }
              : null,
          ) && (
            <Button variant="outline" disabled={restart.isPending} onClick={() => restart.mutate()}>
              Restart refresh
            </Button>
          )}
          {restart.error && <p role="alert">{restart.error.message}</p>}
          {canManageConnector && q.data.connectionAddress && (
            <label className="my-3 block">
              Office connector website address
              <input
                className="block w-full rounded border bg-background p-2"
                readOnly
                value={q.data.connectionAddress}
                onFocus={(event) => event.target.select()}
              />
              <span className="text-xs text-muted-foreground">
                Use this address in the office connector to receive future test updates.
              </span>
            </label>
          )}
          <p>
            Last published:{" "}
            {q.data.lastPublishedAt ? displayTime(q.data.lastPublishedAt) : "No data published yet"}
          </p>
          {q.data.job?.status === "COMPLETE" && q.data.job.summary && (
            <div className="space-y-1">
              <p>
                {q.data.job.summary.updatedPlans ?? 0} plans ·{" "}
                {q.data.job.summary.updatedDealers ?? 0} dealer rows updated.
              </p>
              {!!q.data.job.summary.creditAdvances?.length && (
                <p className="text-success">
                  {q.data.job.summary.creditAdvances.length} credit / advance balances; recovery
                  buckets set to zero.
                </p>
              )}
              {!!q.data.job.summary.zeroedUnavailable?.length && (
                <details className="rounded-md border p-3">
                  <summary className="cursor-pointer">
                    {q.data.job.summary.zeroedUnavailable.length} unavailable dealer entries set to
                    zero under your Recovery rule. Show dealers
                  </summary>
                  <p className="mt-2 text-sm text-muted-foreground">
                    No Tally ledger was found under these names, so their Outstanding, Overdue, Due
                    and Running were set to zero. If a dealer does owe money, correct its Dealer Alias
                    to the exact Tally ledger name; the next refresh then reads its bills.
                  </p>
                  <ol className="mt-2 max-h-80 list-decimal space-y-0.5 overflow-auto pl-6 text-sm" aria-label="Dealers set to zero">
                    {[...q.data.job.summary.zeroedUnavailable]
                      .sort((a, b) => a.name.localeCompare(b.name))
                      .map((row) => <li key={row.dealerId + row.name}>{row.name}</li>)}
                  </ol>
                </details>
              )}
            </div>
          )}
          <p>
            Sync:{" "}
            {q.data.job?.status === "COMPLETE"
              ? "Completed"
              : q.data.job?.status === "RUNNING"
                ? progress.message
                : q.data.job?.status === "FAILED"
                  ? "Last update did not complete"
                  : "Waiting"}
          </p>
          {q.data.lastError && q.data.job?.status !== "RUNNING" && (
            <p role="alert">
              {q.data.lastError === "SOME_DEALERS_HELD_FOR_REVIEW"
                ? "Some dealers kept their previous balances and need review."
                : q.data.lastError === "NO_CURRENT_PLAN_ALIASES"
                  ? "No saved aliases were found for dealers in current active plans."
                  : "The last update needs attention. Check that Tally and the office connector are running."}
            </p>
          )}
        </div>
      ) : canManageConnector ? (
        <Button
          disabled={setup.isPending || q.isLoading || !!q.error}
          onClick={() => setup.mutate()}
        >
          Create connector access
        </Button>
      ) : q.data && (
        <p>{q.data.configured ? "Connector disabled" : "Office connector setup is required."}</p>
      )}
      {q.data?.job?.summary?.held?.length ? (
        <div className="space-y-2">
          <h2 className="font-medium">Balances kept for review</h2>
          <ul>
            {q.data.job.summary.held.slice(0, 20).map((row) => (
              <li key={row.name} className="flex items-start gap-2">
                <span>{row.name}: {reasonText(row.reason)}</span>
                {daybookMonth && <RecoveryDiagnosticButton ledgerName={row.name} jobId={q.data.job?.id} />}
              </li>
            ))}
          </ul>
          {q.data.job.summary.held.length > 20 && (
            <p>And {q.data.job.summary.held.length - 20} more dealers.</p>
          )}
        </div>
      ) : null}
      {canManageConnector && setup.error && <p role="alert">{setup.error.message}</p>}
      {canManageConnector && access && (
        <div className="space-y-2 rounded border p-4">
          <p>
            This access key is shown once. Enter it only in the office connector&apos;s hidden
            credential prompt.
          </p>
          <label className="block">
            Connector ID
            <input className="block w-full border p-2" readOnly value={access.agentId} />
          </label>
          <label className="block">
            Access key
            <input className="block w-full border p-2" readOnly value={access.token} />
          </label>
          <Button variant="outline" onClick={() => setAccess(null)}>
            Hide access key
          </Button>
        </div>
      )}
    </div>
  );
}
