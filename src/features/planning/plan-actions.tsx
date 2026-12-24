"use client";
import { useAdminPermission } from "@/features/accounts/permission-ui";
import { isAdministrativeRole } from "@/features/accounts/permissions";


import { DealerOrder } from "@/features/dealers/dealer-table-ui";
import { DealerName } from "@/features/dealers/dealer-name-ui";
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Role } from "@prisma/client";
import { api } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { detailDealerHasQty } from "./dealer-completion";
import type { PlanDetail } from "./types";

interface Props {
  detail: PlanDetail;
  role: Role;
  userId: string;
  beforeSubmit?: () => Promise<void>;
}

/**
 * Plan workflow actions. Approval screens are VIEW-ONLY: once a plan leaves Draft (Submitted / Pending RM
 * / Pending Admin / Approved) the officer can no longer edit, resubmit or withdraw it, and reviewers no
 * longer Return/Reject/Edit. The only forward action retained is Approve (RM on PENDING_RM, Admin on
 * PENDING_ADMIN) so the approval lifecycle can still progress. Draft/Returned/Rejected stay editable and
 * can be Submitted by the owning officer (unchanged workflow). Underlying approval endpoints are intact.
 */
export function PlanActions({ detail, role, userId, beforeSubmit }: Props) {
  const planApprove = useAdminPermission("salesPlanning", "approve");
  const queueApprove = useAdminPermission("approvals", "approve");
  const planReject = useAdminPermission("salesPlanning", "reject");
  const queueReject = useAdminPermission("approvals", "reject");
  const additional = detail.planningType === "ADDITIONAL";
  const planReturn = useAdminPermission("salesPlanning", "return");
  const queueReturn = useAdminPermission("approvals", "return");
  const allowApprove = planApprove && queueApprove;
  const allowReturn = planReturn && queueReturn;
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [confirmNoPlan, setConfirmNoPlan] = useState(false);
  const [returnOpen, setReturnOpen] = useState(false);
  const [returnReason, setReturnReason] = useState("");
  const [reviewAction, setReviewAction] = useState<"return" | "reject">("return");

  const isOwner = (role === Role.SALES_OFFICER || role === Role.REGIONAL_MANAGER) && detail.officerId === userId;
  const base = `/api/planning/season-plans/${detail.id}`;

  // Dealer completion gate — every dealer must be Completed (≥1 saved qty) or No Plan.
  const remainingDealers = detail.dealers.filter((d) => !d.noPlan && !detailDealerHasQty(d));
  const noPlanDealers = detail.dealers.filter((d) => d.noPlan);
  // An existing dealer opened only to look at their figures is left out of the request, so one addition anywhere is enough.
  const existingRequest = detail.additional?.dealerType === "EXISTING";
  const canSubmit = detail.dealers.length > 0 && (existingRequest ? remainingDealers.length < detail.dealers.length : remainingDealers.length === 0);
  const doSubmit = () => {
    setConfirmNoPlan(false);
    act.mutate("submit");
  };

  function refresh() {
    qc.invalidateQueries({ queryKey: ["plan", detail.id] });
    qc.invalidateQueries({ queryKey: ["plans"] });
    qc.invalidateQueries({ queryKey: ["approvals"] });
    if (additional) {
      for (const key of ["additional-plan", "plan", "plan-history", "monthly-plan", "monthly-plans", "group-product-plan", "group-recovery", "reports"]) qc.invalidateQueries({ queryKey: [key] });
    }
  }

  const act = useMutation({
    mutationFn: async (path: string) => {
      if (path === "submit") await beforeSubmit?.();
      return api.post(`${base}/${path}`, {});
    },
    onSuccess: refresh,
    onError: (e) => setError((e as Error).message),
  });

  // Return-to-officer with a mandatory reason (Super Admin, on PENDING_ADMIN). RM flow is unchanged.
  const returnMut = useMutation({
    mutationFn: () => api.post(`${base}/${reviewAction}`, { remarks: returnReason.trim() }),
    onSuccess: () => { setReturnOpen(false); setReturnReason(""); refresh(); },
    onError: (e) => setError((e as Error).message),
  });

  const buttons: React.ReactNode[] = [];

  // Owner may Submit only while the plan is still editable (Draft / Returned / Rejected).
  if (isOwner && detail.canEdit) {
    buttons.push(
      <Button
        key="submit"
        onClick={() => (noPlanDealers.length > 0 ? setConfirmNoPlan(true) : doSubmit())}
        disabled={act.isPending || !canSubmit}
        title={canSubmit || additional ? undefined : `Account for every dealer first (${remainingDealers.length} remaining).`}
      >
        Submit for approval
      </Button>,
    );
  }

  // Reviewer actions: RM approves PENDING_RM (unchanged). Super Admin has full override authority and may
  // approve/return from EITHER Pending RM or Pending Super Admin — approving a Pending-RM plan finalizes it
  // directly (RM step skipped). This is an additional admin path; the RM/Officer workflow is untouched.
  const isRmApprover = role === Role.REGIONAL_MANAGER && detail.status === "PENDING_RM";
  const isAdminApprover = isAdministrativeRole(role) && (detail.status === "PENDING_ADMIN" || detail.status === "PENDING_RM");
  if ((isRmApprover || isAdminApprover) && allowApprove) {
    buttons.push(
      <Button key="approve" onClick={() => act.mutate("approve")} disabled={act.isPending}>
        Approve
      </Button>,
    );
  }
  if (isAdminApprover && allowReturn) {
    buttons.push(
      <Button key="return" variant="outline" onClick={() => { setError(null); setReviewAction("return"); setReturnOpen(true); }} disabled={act.isPending}>
        Return
      </Button>,
    );
  }

  if (additional && (isRmApprover || isAdminApprover) && planReject && queueReject) {
    buttons.push(<Button key="reject" variant="outline" onClick={() => { setError(null); setReviewAction("reject"); setReturnOpen(true); }}>Reject</Button>);
  }

  // A request of a closed season is only kept for its history.
  if (additional && !detail.seasonOpen) return null;

  return (
    <div className="flex flex-wrap items-center gap-2">
      {buttons}
      {error && <span className="text-sm text-destructive">{error}</span>}

      {/* Confirm before submitting when some dealers are intentionally skipped. */}
      <Dialog open={confirmNoPlan} onOpenChange={setConfirmNoPlan}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Submit with No-Plan dealers?</DialogTitle>
          </DialogHeader>
          <div className="space-y-2 text-sm">
            <p className="text-muted-foreground">The following dealers are marked as No Plan and will be submitted as skipped:</p>
            <ul className="list-disc pl-5"><DealerOrder>
              {noPlanDealers.map((d) => (
                <li data-dealer-id={d.dealerId} key={d.dealerId}>
                  <DealerName id={d.dealerId} name={d.dealerName} />
                  {d.noPlanReason ? ` — ${d.noPlanReason}` : ""}
                </li>
              ))}
            </DealerOrder></ul>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmNoPlan(false)}>Cancel</Button>
            <Button onClick={doSubmit} disabled={act.isPending}>Continue submit</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Admin return-to-officer with a mandatory reason. */}
      <Dialog open={returnOpen} onOpenChange={(o) => { setReturnOpen(o); if (!o) setReturnReason(""); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{reviewAction === "reject" ? "Reject Additional Plan" : "Return plan to Sales Officer"}</DialogTitle>
          </DialogHeader>
          <div className="space-y-2">
            <Label>{reviewAction === "reject" ? "Rejection reason" : "Return reason"} *</Label>
            <Textarea
              value={returnReason}
              onChange={(e) => setReturnReason(e.target.value)}
              placeholder="Explain what the Sales Officer needs to correct before resubmitting."
              rows={4}
              autoFocus
            />
            <p className="text-xs text-muted-foreground">The officer will see this reason and can edit and resubmit the plan.</p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setReturnOpen(false)}>Cancel</Button>
            <Button onClick={() => { setError(null); returnMut.mutate(); }} disabled={!returnReason.trim() || returnMut.isPending}>
              {returnMut.isPending ? "Saving…" : reviewAction === "reject" ? "Reject plan" : "Return plan"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
