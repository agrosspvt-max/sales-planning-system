"use client";
import { useMutation } from "@tanstack/react-query";
import { api } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { canRestartRefresh } from "./progress";
import { istTime } from "./tally-tabs";
import type { useTallyStatus } from "./tally-status";

/**
 * Tally Connection → Aging: the latest bill-wise outstanding sync for current-month Recovery plans — progress,
 * the restart action, what was updated, credit/advance balances and dealers set to zero. Held balances are only
 * counted here; the list with the Recovery balance check lives in Issues.
 */
export function TallyAgingTab({ status, canRefresh, onOpenIssues, onOpenSettings }: {
  status: ReturnType<typeof useTallyStatus>;
  canRefresh: boolean;
  onOpenIssues: () => void;
  onOpenSettings: () => void;
}) {
  const { q, progress } = status;
  const restart = useMutation({
    mutationFn: () => api.post("/api/tally/restart", { jobId: q.data?.job?.id }),
    onSuccess: () => void q.refetch(),
  });
  if (q.error)
    return (
      <p role="alert" className="text-sm">
        {(q.error as { status?: number }).status === 503 ? "Tally sync is turned off for this website." : "Could not load Aging results: " + q.error.message}
      </p>
    );
  if (q.isLoading || !q.data) return <p role="status" className="text-sm text-muted-foreground">Loading Aging status…</p>;
  if (!q.data.configured || !q.data.enabled)
    return (
      <p className="text-sm">
        {q.data.configured ? "The office connector is disabled." : "Office connector setup is required."}{" "}
        <button type="button" className="text-primary underline" onClick={onOpenSettings}>Open Connection settings</button>
      </p>
    );
  const job = q.data.job;
  const summary = job?.summary;
  const held = summary?.held?.length ?? 0;
  return (
    <div className="space-y-4">
      <section className="space-y-2 rounded-lg border p-4" data-aging-latest>
        <h3 className="text-base font-semibold">Latest sync</h3>
        <p role="status" className="text-sm">
          {job?.status === "COMPLETE"
            ? "Completed."
            : job?.status === "RUNNING"
              ? progress.message
              : job?.status === "FAILED"
                ? "Last update did not complete."
                : progress.busy
                  ? progress.message
                  : "Waiting for the first Aging read."}
        </p>
        <p className="text-sm text-muted-foreground">
          Last published (Aging): {istTime(q.data.lastPublishedAt) ?? "No data published yet"}
        </p>
        {canRefresh && canRestartRefresh(job ? { ...job, heldCount: 0, progress: job.summary?.progress } : null) && (
          <Button variant="outline" disabled={restart.isPending} onClick={() => restart.mutate()}>
            Restart refresh
          </Button>
        )}
        {restart.error && <p role="alert">{restart.error.message}</p>}
        {q.data.lastError && job?.status !== "RUNNING" && q.data.lastError !== "SOME_DEALERS_HELD_FOR_REVIEW" && (
          <p role="alert" className="text-sm">
            {q.data.lastError === "NO_CURRENT_PLAN_ALIASES"
              ? "No saved aliases were found for dealers in current active plans."
              : "The last update needs attention. Check that Tally and the office connector are running."}
          </p>
        )}
      </section>

      {held > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/50 bg-warning/5 p-3 text-sm" data-aging-held>
          <span>
            {held} {held === 1 ? "dealer kept its" : "dealers kept their"} previous balances and {held === 1 ? "needs" : "need"} review.
          </span>
          <button type="button" className="font-medium text-primary underline" onClick={onOpenIssues}>
            View held balances → Issues
          </button>
        </div>
      )}

      {job?.status === "COMPLETE" && summary && (
        <section className="space-y-2 rounded-lg border p-4 text-sm" data-aging-result>
          <h3 className="text-base font-semibold">Published result</h3>
          <p>
            {summary.updatedPlans ?? 0} plans · {summary.updatedDealers ?? 0} dealer rows updated.
          </p>
          {!!summary.creditAdvances?.length && (
            <p className="text-success">
              {summary.creditAdvances.length} credit / advance balances; recovery buckets set to zero.
            </p>
          )}
          {!!summary.zeroedUnavailable?.length && (
            <details className="rounded-md border p-3">
              <summary className="cursor-pointer">
                {summary.zeroedUnavailable.length} unavailable dealer entries set to zero under your Recovery rule. Show dealers
              </summary>
              <p className="mt-2 text-sm text-muted-foreground">
                No Tally ledger was found under these names, so their Outstanding, Overdue, Due and Running were set to
                zero. If a dealer does owe money, correct its Dealer Alias to the exact Tally ledger name; the next
                refresh then reads its bills.
              </p>
              <ol className="mt-2 max-h-80 list-decimal space-y-0.5 overflow-auto pl-6 text-sm" aria-label="Dealers set to zero">
                {[...summary.zeroedUnavailable]
                  .sort((a, b) => a.name.localeCompare(b.name))
                  .map((row) => <li key={row.dealerId + row.name}>{row.name}</li>)}
              </ol>
            </details>
          )}
        </section>
      )}
    </div>
  );
}
