"use client";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api-client";
import { refreshProgress, type ReadProgress } from "./progress";

export type TallyStatus = {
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
};

/** The connector + Aging status every tab shares (one query, polled every 5 s as before). */
export function useTallyStatus() {
  const q = useQuery<TallyStatus>({
    queryKey: ["tally-status"],
    queryFn: () => api.get("/api/tally/status"),
    refetchInterval: 5000,
    retry: (count, error) => count < 2 && (error as { status?: number }).status !== 503,
  });
  const progress = refreshProgress(
    q.data
      ? {
          ...q.data,
          enabled: !!q.data.enabled,
          job: q.data.job
            ? { ...q.data.job, heldCount: q.data.job.summary?.held?.length ?? 0, progress: q.data.job.summary?.progress }
            : null,
        }
      : null,
    q.data?.refreshRequestedAt,
  );
  return { q, progress };
}
