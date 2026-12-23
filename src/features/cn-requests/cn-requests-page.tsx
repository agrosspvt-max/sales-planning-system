"use client";

import { useViewState } from "@/features/navigation/history";
import { pollingInterval } from "@/lib/polling";
import { CnBypassDialog, CnProcessingDialog } from "./cn-review-ui";
import { cnReviewStatusKey, type CnReview } from "@/lib/cn-review";
import { useAdminPermission } from "@/features/accounts/permission-ui";
import { formatDMY } from "@/lib/date-format";
import { isAdministrativeRole } from "@/features/accounts/permissions";


import { DealerTableBody as TableBody } from "@/features/dealers/dealer-table-ui";
import { DealerName } from "@/features/dealers/dealer-name-ui";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Role } from "@prisma/client";
import { Plus, Eye, FileText, Download, MoreVertical } from "lucide-react";
import { api } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { NativeSelect } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { PageHeader } from "@/components/layout/page-header";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { PillNav, UnderlineTabs } from "@/features/planning/plan-list-ui";
import { DateInputDMY } from "@/components/ui/date-input-dmy";
import { CN_DEFAULT_GRACE_DAYS, addCnDays, parseCnGraceDays } from "@/lib/cn-expiry";
import { useLabel, useLabelResolver } from "@/features/labels/label-ui";
import {
  buildCreateCnRequestPayload,
  CN_ACCEPTANCE_REASON_VALUES,
  CN_ACCEPTANCE_STATUS_VALUES,
  CN_REJECTION_REASON_VALUES,
  CN_REQUEST_STATUSES,
  CN_TYPE_VALUES,
  CN_WORKING_MAX_BYTES,
  CN_WORKING_PDF_MIME,
  CN_WORKING_XLSX_MIME,
  cnAcceptanceNeedsExpiry,
  cnActionMenuItems,
  cnRequestBusinessDateKey,
  cnRequestCurrentDisplayStatus,
  cnTypeLabel,
  formatCnRequestDays,
  validateCnAcceptance,
  validateCnRejection,
  validateCnRequestDetails,
  paymentStatusLabel,
  type CnAcceptanceReason,
  type CnAcceptanceStatus,
  type CnRejectionReason,
  type CnRequestView,
  type CnType,
  cnExportFilename,
} from "@/lib/cn-request";
import { CnPaymentDialog } from "./cn-payment-dialog";
import { CnRequestDetailDialog } from "./cn-request-detail-dialog";
import { ColumnFilterHeader, type ColumnFilterOption } from "@/components/ui/column-filter-header";
import { cnFilterParams, cnFilterValue, filterCnRequests, type CnFilterKey, type CnFilters } from "@/lib/cn-request-filters";

interface CnRequest {
  processingReview?: Pick<CnReview, "kind" | "status"> & { id?: string };
  id: string; dealerId: string; partyName: string; cnType: string; amount: number | null; postedAmount: number | null; paymentStatus: string | null; paymentVerified: boolean; paymentOriginalAmount: number | null; paymentOutstandingAmount: number | null; paymentTrackingMode: string | null;
  officerId: string; employeeName: string; state: string | null; territory: string | null; status: string; details: string | null; rejectionReason: string | null; rejectionReasonDetails: string | null; acceptanceReason: string | null; acceptanceReasonDetails: string | null; expiryDate: string | null; graceDays: number | null; graceEndDate: string | null; policyStage: "WORKING" | "GRACE" | "EXPIRED" | null; policyCycle: number; cnWorking: { fileName: string; mimeType: string; fileSize: number; uploadedAt: string | null } | null; finalCn?: { fileName: string; mimeType: string; fileSize: number; uploadedAt: string | null } | null; remarks: string | null; createdAt: string; days: number | null;
}
interface DealerOpt { id: string; name: string }
interface OfficerOpt { id: string; name: string }

const STATUS_VARIANT: Record<string, "secondary" | "default" | "success" | "destructive" | "muted"> = {
  SUBMITTED: "secondary", ACCEPTED_NOT_POSTED: "default", POSTED_IN_LEDGER: "success", RETURNED_FROM_LEDGER: "destructive", REJECTED: "destructive",
};
const money = (n: number | null) => (n == null ? "—" : `₹${new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 }).format(Math.round(n))}`);
const businessDate = (s: string) => formatDMY(s);

/**
 * CN Requests — one role-aware screen. Sales Officer creates + views own; Regional Manager rejects
 * team requests; Super Admin accepts with CN working, rejects, and posts accepted requests. Data is filtered by
 * role server-side; the columns and layout are identical for every role.
 */
export function CnRequestsPage({ role, userId }: { role: Role; userId: string }) {
  const t = useLabelResolver();
  const allowPost = useAdminPermission("cnRequests", "post");
  const allowAccept = useAdminPermission("cnRequests", "approve");
  const allowReject = useAdminPermission("cnRequests", "reject");
  const qc = useQueryClient();
  const isOfficer = role === Role.SALES_OFFICER;
  const isManager = role === Role.REGIONAL_MANAGER;
  const isAdmin = isAdministrativeRole(role);
  const canCreate = isOfficer || isManager; // RM can also raise requests for their own dealers

  const labels = {
    pageBreadcrumb: useLabel("cn_requests.page.breadcrumb"),
    pageTitle: useLabel("cn_requests.page.title"),
    pageSubtitleOfficer: useLabel("cn_requests.page.subtitle_officer"),
    pageSubtitleManager: useLabel("cn_requests.page.subtitle_manager"),
    pageSubtitleAdmin: useLabel("cn_requests.page.subtitle_admin"),
    submittedRejected: useLabel("cn_requests.nav.submitted_rejected"),
    accepted: useLabel("cn_requests.nav.accepted"),
    submitted: useLabel("cn_requests.view.submitted"),
    rejected: useLabel("cn_requests.view.rejected"),
    acceptedNotPosted: useLabel("cn_requests.view.accepted_not_posted"),
    postedInLedger: useLabel("cn_requests.view.posted_in_ledger"),
    returnedFromLedger: useLabel("cn_requests.status.returned_from_ledger"),
    reject: useLabel("cn_requests.action.reject"),
    rejectionTitle: useLabel("cn_requests.rejection.title"),
    reason: useLabel("cn_requests.rejection.reason"),
    selectReason: useLabel("cn_requests.rejection.select_reason"),
    billingConditionNotMet: useLabel("cn_requests.rejection.billing_condition_not_met"),
    paymentConditionNotMet: useLabel("cn_requests.rejection.payment_condition_not_met"),
    other: useLabel("cn_requests.rejection.other"),
    otherReason: useLabel("cn_requests.rejection.other_reason"),
    rejectRequest: useLabel("cn_requests.rejection.reject_request"),
    rejecting: useLabel("cn_requests.rejection.rejecting"),
    acceptanceTitle: useLabel("cn_requests.acceptance.title"),
    acceptanceStatus: useLabel("cn_requests.acceptance.status"),
    selectAcceptanceStatus: useLabel("cn_requests.acceptance.select_status"),
    acceptanceNotPosted: useLabel("cn_requests.acceptance.not_posted"),
    acceptancePosted: useLabel("cn_requests.acceptance.posted"),
    acceptanceReason: useLabel("cn_requests.acceptance.reason"),
    selectAcceptanceReason: useLabel("cn_requests.acceptance.select_reason"),
    paymentPending: useLabel("cn_requests.acceptance.payment_pending"),
    cnWorking: useLabel("cn_requests.acceptance.cn_working"),
    chooseFile: useLabel("cn_requests.acceptance.choose_file"),
    selected: useLabel("cn_requests.acceptance.selected"),
    view: useLabel("cn_requests.acceptance.view"),
    download: useLabel("cn_requests.acceptance.download"),
    confirm: useLabel("cn_requests.acceptance.confirm"),
    cnExpiryDays: useLabel("cn_requests.acceptance.expiry_days"),
    expires: useLabel("cn_requests.col.expires"),
    graceEnds: useLabel("cn_requests.col.grace_ends"), inGrace: useLabel("cn_requests.view.cn_in_grace"), expiredCn: useLabel("cn_requests.view.expired"),
    graceDays: useLabel("cn_requests.acceptance.grace_days"), graceEndsOn: useLabel("cn_requests.acceptance.grace_ends_on"), expiryHelp: useLabel("cn_requests.acceptance.expiry_help"),
    reopen: {
      action: useLabel("cn_requests.reopen.action"), title: useLabel("cn_requests.reopen.title"), newExpiry: useLabel("cn_requests.reopen.new_expiry"), graceDays: useLabel("cn_requests.reopen.grace_days"),
      reason: useLabel("cn_requests.reopen.reason"), authorizedBy: useLabel("cn_requests.reopen.authorized_by"), confirm: useLabel("cn_requests.reopen.confirm"), confirming: useLabel("cn_requests.reopen.confirming"),
      reasonRequired: useLabel("cn_requests.validation.reopen_reason_required"), authorizerRequired: useLabel("cn_requests.validation.reopen_authorizer_required"),
    },
    postedAmount: useLabel("cn_requests.acceptance.posted_amount"),
    outstandingAmount: useLabel("cn_requests.payment.outstanding_amount"),
    colDays: useLabel("cn_requests.col.days"),
    colAction: useLabel("cn_requests.col.action"),
    viewDetails: useLabel("cn_requests.action.view_details"),
    downloadCnWorkaround: useLabel("cn_requests.action.download_cn_workaround"),
    downloadFinalCn: useLabel("cn_requests.action.download_final_cn"),
    downloadCn: useLabel("cn_requests.action.download_cn"),
    createNewRequest: useLabel("cn_requests.action.create_new_request"),
    exportExcel: useLabel("cn_requests.action.export_excel"),
    exporting: useLabel("cn_requests.action.exporting"),
    exportEmpty: useLabel("cn_requests.state.export_empty"),
    exportFailed: useLabel("cn_requests.state.export_failed"),
    cancel: useLabel("cn_requests.action.cancel"),
    close: useLabel("cn_requests.action.close"),
    party: useLabel("cn_requests.task.party"),
    cnType: useLabel("cn_requests.field.cn_type"),
    amount: useLabel("cn_requests.task.amount"),
    approxAmount: useLabel("cn_requests.field.approx_amount"),
    paymentStatus: useLabel("cn_requests.field.payment_status"),
    employeeName: useLabel("cn_requests.field.employee_name"),
    state: useLabel("cn_requests.field.state"),
    territory: useLabel("cn_requests.field.territory"),
    status: useLabel("cn_requests.field.status"),
    approval: useLabel("cn_requests.field.approval"),
    cnStatus: useLabel("cn_requests.field.cn_status"),
    details: useLabel("cn_requests.field.details"),
    remarks: useLabel("cn_requests.field.remarks"),
    submittedAt: useLabel("cn_requests.view.submitted"),
    detailTitle: useLabel("cn_requests.detail.title"),
    noRequests: useLabel("cn_requests.state.no_requests"),
    cnTypeLabels: {
      priceDifference: useLabel("cn_requests.cn_type.price_difference"),
      freight: useLabel("cn_requests.cn_type.freight"),
      scheme: useLabel("cn_requests.cn_type.scheme"),
      demo: useLabel("cn_requests.cn_type.demo"),
      damageExpiry: useLabel("cn_requests.cn_type.damage_expiry"),
      other: useLabel("cn_requests.cn_type.other"),
    },
    paymentStatusLabels: {
      pending: useLabel("cn_requests.payment.pending"),
      notPaid: useLabel("cn_requests.payment.not_paid"),
      partialPaid: useLabel("cn_requests.payment.partial_paid"),
      paid: useLabel("cn_requests.payment.paid"),
    },
    acceptanceFileHelp: useLabel("cn_requests.acceptance.file_help"),
    confirming: useLabel("cn_requests.acceptance.confirming"),
    validation: {
      statusRequired: useLabel("cn_requests.validation.acceptance_status_required"),
      reasonRequired: useLabel("cn_requests.validation.acceptance_reason_required"),
      detailsRequired: useLabel("cn_requests.validation.other_reason_required"),
      expiryRequired: useLabel("cn_requests.validation.expiry_required"),
      expiryInvalid: useLabel("cn_requests.validation.expiry_invalid"),
      expiryPast: useLabel("cn_requests.validation.expiry_past"), graceRequired: useLabel("cn_requests.validation.grace_required"), graceInvalid: useLabel("cn_requests.validation.grace_invalid"),
      postedAmountRequired: useLabel("cn_requests.validation.posted_amount_required"),
      postedAmountInvalid: useLabel("cn_requests.validation.posted_amount_invalid"),
      outstandingRequired: useLabel("cn_requests.validation.outstanding_required"),
      outstandingInvalid: useLabel("cn_requests.validation.outstanding_invalid"),
      workingRequired: useLabel("cn_requests.validation.working_required"),
      workingTooLarge: useLabel("cn_requests.validation.working_too_large"),
      workingFileType: useLabel("cn_requests.validation.working_file_type"),
      rejectionReasonRequired: useLabel("cn_requests.validation.rejection_reason_required"),
      rejectionDetailsRequired: useLabel("cn_requests.validation.other_reason_required"),
      acceptanceFailed: useLabel("cn_requests.validation.acceptance_failed"),
    },
    day: useLabel("cn_requests.duration.day"),
    days: useLabel("cn_requests.duration.days"),
    filterAll: useLabel("cn_requests.filter.all"), filterSearch: useLabel("cn_requests.filter.search"),
    filterNoOptions: useLabel("cn_requests.filter.no_options"), filterNoMatches: useLabel("cn_requests.filter.no_matches"),
    filterClear: useLabel("cn_requests.filter.clear"), filterEmpty: useLabel("cn_requests.filter.empty"),
  };

  const [section, setSection] = useViewState<"submitted-rejected" | "accepted">("cn-requests-page.section", "submitted-rejected", "step");
  const [decisionView, setDecisionView] = useViewState<"submitted" | "rejected" | "under-process">("cn-requests-page.decisionView", "submitted", "step");
  const [acceptedView, setAcceptedView] = useViewState<"accepted-not-posted" | "posted-in-ledger" | "cn-near-expire" | "expired-cn">("cn-requests-page.acceptedView", "accepted-not-posted", "step");
  const view: CnRequestView = section === "submitted-rejected" ? decisionView : acceptedView;
  const [filters, setFilters] = useViewState<CnFilters>("cn-requests-page.filters", {});

  const { data: rows, isLoading } = useQuery<CnRequest[]>({
    queryKey: ["cn-requests", view],
    // Under Process only (its dependency results arrive from other people); backs off while failing, resumes by itself.
    refetchInterval: pollingInterval(15_000, () => view === "under-process"),
    queryFn: () => api.get<CnRequest[]>(`/api/cn-requests?view=${encodeURIComponent(view)}`),
  });
  const filteredRows = filterCnRequests(rows ?? [], filters);
  const stateRows = filterCnRequests(rows ?? [], { state: filters.state });
  const hasFilters = Object.values(filters).some((values) => !!values?.length);

  const [exporting, setExporting] = useState(false);
  const [exportNote, setExportNote] = useState<{ view: CnRequestView; text: string } | null>(null);
  const exportMessage = exportNote?.view === view ? exportNote.text : null; // a message belongs to the tab it was raised on
  const setExportMessage = (text: string | null) => setExportNote(text ? { view, text } : null);
  // Admin only. The file is built server-side from the tab's full authorized data (not the rows on screen); this just asks for it.
  const exportExcel = async () => {
    if (exporting) return; // no duplicate requests
    setExportMessage(null);
    if (rows && filteredRows.length === 0) { setExportMessage(labels.exportEmpty); return; }
    setExporting(true);
    try {
      const response = await fetch(`/api/cn-requests/export?view=${encodeURIComponent(view)}&${cnFilterParams(filters)}`);
      if (!response.ok) {
        const body = await response.json().catch(() => ({})) as { error?: string };
        setExportMessage(response.status === 422 ? labels.exportEmpty : body.error ?? labels.exportFailed);
        return;
      }
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url; link.download = cnExportFilename(view);
      document.body.appendChild(link); link.click(); link.remove();
      URL.revokeObjectURL(url);
    } catch {
      setExportMessage(labels.exportFailed);
    } finally {
      setExporting(false);
    }
  };
  const exportButton = isAdmin ? (
    <div className="flex items-center gap-2">
      {exportMessage && <span role="status" className="text-sm text-muted-foreground">{exportMessage}</span>}
      <Button variant="outline" size="sm" disabled={exporting || isLoading} onClick={() => void exportExcel()}><Download className="h-4 w-4" /> {exporting ? labels.exporting : labels.exportExcel}</Button>
    </div>
  ) : null;

  const [createOpen, setCreateOpen] = useState(false);
  const [detail, setDetail] = useState<CnRequest | null>(null);
  const [rejectTarget, setRejectTarget] = useState<CnRequest | null>(null);
  const [rejectError, setRejectError] = useState<string | null>(null);
  const [acceptTarget, setAcceptTarget] = useState<{ request: CnRequest; status: CnAcceptanceStatus } | null>(null);
  const [acceptError, setAcceptError] = useState<string | null>(null);
  const [processingTarget, setProcessingTarget] = useState<CnRequest | null>(null);
  const [bypassTarget, setBypassTarget] = useState<{ request: CnRequest; destination: CnAcceptanceStatus | "REJECTED" } | null>(null);
  const [processingDecision, setProcessingDecision] = useState<{ id: string; expectedReviewId: string; bypassReason: string } | null>(null);
  const [paymentTarget, setPaymentTarget] = useState<CnRequest | null>(null);
  const [reopenTarget, setReopenTarget] = useState<CnRequest | null>(null);
  const [reopenError, setReopenError] = useState<string | null>(null);
  const reopenMut = useMutation({
    mutationFn: (v: { id: string; expiryDate: string; reason: string; authorizedBy: string; fromCycle: number }) =>
      api.post(`/api/cn-requests/${v.id}/reopen`, { expiryDate: v.expiryDate, reason: v.reason, authorizedBy: v.authorizedBy, fromCycle: v.fromCycle }),
    onSuccess: () => { setReopenTarget(null); setReopenError(null); qc.invalidateQueries({ queryKey: ["cn-requests"] }); },
    onError: (e) => setReopenError((e as Error).message),
  });

  const [graceTarget, setGraceTarget] = useState<CnRequest | null>(null);

  const actMut = useMutation({
    mutationFn: (v: { id: string; action: "reject"; reason?: CnRejectionReason; rejectionReasonDetails?: string }) =>
      api.post(`/api/cn-requests/${v.id}/act`, {
        ...(processingDecision?.id === v.id ? processingDecision : {}),
        action: v.action,
        reason: v.reason,
        rejectionReasonDetails: v.rejectionReasonDetails,
      }),
    onSuccess: (_data, variables) => {
      if (variables.action === "reject") {
        setRejectTarget(null);
        setRejectError(null);
      }
      qc.invalidateQueries({ queryKey: ["cn-requests"] });
    },
    onError: (e, variables) => {
      if (variables.action === "reject") setRejectError((e as Error).message);
    },
  });

  const acceptMut = useMutation({
    mutationFn: async (value: { id: string; status: CnAcceptanceStatus; reason?: CnAcceptanceReason; acceptanceReasonDetails?: string; cnExpiryDate?: string; graceDays?: number; postedAmount?: number; outstandingAmount?: number; file?: File }) => {
      const form = new FormData();
      form.append("status", value.status);
      if (processingDecision?.id === value.id) { form.set("expectedReviewId", processingDecision.expectedReviewId); form.set("bypassReason", processingDecision.bypassReason); }
      if (value.reason) form.append("reason", value.reason);
      if (value.acceptanceReasonDetails) form.append("acceptanceReasonDetails", value.acceptanceReasonDetails);
      if (value.cnExpiryDate) form.append("cnExpiryDate", value.cnExpiryDate);
      if (value.graceDays != null) form.append("graceDays", String(value.graceDays));
      if (value.postedAmount != null) form.append("postedAmount", String(value.postedAmount));
      if (value.outstandingAmount != null) form.append("outstandingAmount", String(value.outstandingAmount));
      if (value.file) form.append("file", value.file);
      const response = await fetch(`/api/cn-requests/${value.id}/accept`, { method: "POST", body: form });
      const body = await response.json() as { error?: string };
      if (!response.ok) throw new Error(body.error ?? labels.validation.acceptanceFailed);
      return body;
    },
    onSuccess: () => {
      setAcceptTarget(null);
      setAcceptError(null);
      qc.invalidateQueries({ queryKey: ["cn-requests"] });
    },
    onError: (error) => setAcceptError((error as Error).message),
  });

  // RM retains team rejection. Super Admin alone accepts (including direct Accepted, Posted in Ledger).
  const canReject = (r: CnRequest) =>
    (isManager && r.status === CN_REQUEST_STATUSES.SUBMITTED && r.officerId !== userId) ||
    (isAdmin && allowReject && r.status === CN_REQUEST_STATUSES.SUBMITTED);
  const canAccept = (r: CnRequest) => isAdmin && allowAccept && r.status === CN_REQUEST_STATUSES.SUBMITTED;
  // Under Process: only administrators who may handle CNs get the CN Status dropdown; the server re-checks every transition.
  const canDecideUnderProcess = (r: CnRequest) => isAdmin && r.status === "UNDER_PROCESS" && (allowAccept || allowReject);
  // Same transition dialogs and server rules as the Review dialog's buttons. The mandatory bypass reason is asked first unless the latest review is CONFIRMED.
  const chooseUnderProcessDestination = (r: CnRequest, destination: CnAcceptanceStatus | "REJECTED") => {
    const review = r.processingReview;
    if (!review?.id) { setProcessingTarget(r); return; }
    const proceed = (bypassReason: string) => {
      setProcessingDecision({ id: r.id, expectedReviewId: review.id!, bypassReason });
      if (destination === "REJECTED") { setRejectError(null); setRejectTarget(r); }
      else { setAcceptError(null); setAcceptTarget({ request: r, status: destination }); }
    };
    if (review.status === "CONFIRMED") proceed("");
    else setBypassTarget({ request: r, destination });
  };
  const showExpires = view === "accepted-not-posted" || view === "cn-near-expire" || view === "expired-cn";
  // Amount and Payment Status are shown in the Accepted section and in Under Process (which sits in Submitted / Rejected but keeps its own columns).
  const showAmount = section === "accepted";
  const showAmountPayment = showAmount || view === "under-process"; // Payment Status; Under Process has no Amount column
  // Employee Name / State / Territory are redundant in the SO's own view (fixed by their profile).
  const showProfileColumns = !isOfficer;
  // Under Process combines its status, filter and review action in CN Update. Every viewer retains history access.
  const showStatus = view !== "under-process";
  const showApproval = view === "under-process" || (!isOfficer && section === "submitted-rejected");
  const columnCount = 4 + (showStatus ? 1 : 0) + (showAmount ? 1 : 0) + (showAmountPayment ? 1 : 0) + (view === "under-process" ? 1 : 0) + (showProfileColumns ? 3 : 0) + (showExpires ? 1 : 0) + (showApproval ? 1 : 0);

  const filterLabel = (row: CnRequest, field: CnFilterKey): string => {
    switch (field) {
      case "party": return row.partyName;
      case "employee": return row.employeeName;
      case "cnType": return cnTypeLabel(row.cnType, labels.cnTypeLabels);
      case "amount": return money(row.amount);
      case "paymentStatus": return row.paymentStatus ? paymentStatusLabel(row.paymentStatus, labels.paymentStatusLabels) : "—";
      case "state": return row.state ?? "—";
      case "territory": return row.territory ?? "—";
      case "days": return formatCnRequestDays(row.days, labels);
      case "expiry": return (row.graceDays ?? 0) > 0 ? t("cn_requests.grace.given") : t("cn_requests.grace.without");
      case "status": {
        const value = cnFilterValue(row, field);
        return row.status === "UNDER_PROCESS" ? (row.processingReview ? t(cnReviewStatusKey(row.processingReview)) : t("cn_requests.processing.tab")) : value === "SUBMITTED" ? labels.submitted : value === "REJECTED" ? labels.rejected
          : value === "ACCEPTED_NOT_POSTED" ? labels.acceptedNotPosted : value === "RETURNED_FROM_LEDGER" ? labels.returnedFromLedger : labels.postedInLedger;
      }
    }
  };
  const filterHeader = (field: CnFilterKey, label: string, className?: string) => {
    // State is the parent: every other column's choices come only from the selected State(s), within this authorized tab.
    const choices = new Map<string, ColumnFilterOption>();
    for (const row of field === "state" ? rows ?? [] : stateRows) {
      const value = cnFilterValue(row, field);
      if (!choices.has(value)) choices.set(value, { value, label: filterLabel(row, field),
        ...(field === "employee" ? { secondary: [row.territory, row.state].filter(Boolean).join(" · ") } : {}),
      });
    }
    return <ColumnFilterHeader label={label} ariaLabel={label} className={className} searchable
      options={[...choices.values()].sort((a, b) => a.label.localeCompare(b.label, "en", { sensitivity: "base", numeric: true }))}
      selected={filters[field] ?? []} onChange={(next) => {
        setFilters((current) => field === "state" ? { state: next } : { ...current, [field]: next });
        setExportMessage(null);
      }} allLabel={labels.filterAll} searchPlaceholder={labels.filterSearch} emptyText={labels.filterNoOptions} noMatchText={labels.filterNoMatches} />;
  };

  return (
    <div className="space-y-5">
      <PageHeader
        crumbs={[{ label: labels.pageBreadcrumb }, { label: labels.pageTitle }]}
        title={labels.pageTitle}
        subtitle={isOfficer ? labels.pageSubtitleOfficer : isManager ? labels.pageSubtitleManager : labels.pageSubtitleAdmin}
        actions={canCreate ? <Button onClick={() => setCreateOpen(true)}><Plus className="h-4 w-4" /> {labels.createNewRequest}</Button> : undefined}
      />

      <PillNav
        value={section}
        onChange={(next) => { setSection(next); setFilters({}); }}
        items={[
          { value: "submitted-rejected", label: labels.submittedRejected },
          { value: "accepted", label: labels.accepted },
        ]}
      />

      {section === "submitted-rejected" ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <UnderlineTabs
            value={decisionView}
            onChange={(next) => { setDecisionView(next); setFilters({}); }}
            items={[
              { value: "submitted", label: labels.submitted },
              { value: "rejected", label: labels.rejected },
              { value: "under-process", label: t("cn_requests.processing.tab") },
            ]}
          />
          {exportButton}
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <UnderlineTabs
            value={acceptedView}
            onChange={(next) => { setAcceptedView(next); setFilters({}); }}
            items={[
              { value: "accepted-not-posted", label: labels.acceptedNotPosted },
              { value: "cn-near-expire", label: labels.inGrace },
              { value: "expired-cn", label: labels.expiredCn },
              { value: "posted-in-ledger", label: labels.postedInLedger },
            ]}
          />
          {exportButton}
        </div>
      )}

      {hasFilters && <div className="flex justify-end"><Button size="sm" variant="ghost" onClick={() => { setFilters({}); setExportMessage(null); }}>{labels.filterClear}</Button></div>}
      <div className="overflow-auto rounded-lg border bg-background">
        <Table numbered>
          <TableHeader>
            <TableRow>
              {filterHeader("party", labels.party)}
              {filterHeader("cnType", labels.cnType)}
              {showAmount && filterHeader("amount", labels.amount, "text-right")}
              {showAmountPayment && filterHeader("paymentStatus", labels.paymentStatus)}
              {showProfileColumns && filterHeader("employee", labels.employeeName)}
              {showProfileColumns && filterHeader("state", labels.state)}
              {showProfileColumns && filterHeader("territory", labels.territory)}
              {showStatus && filterHeader("status", labels.status)}
              {filterHeader("days", labels.colDays)}
              {showExpires && filterHeader("expiry", labels.expires)}
              {showApproval && (view === "under-process" ? filterHeader("status", labels.approval, "text-right") : <TableHead className="text-right">{labels.approval}</TableHead>)}
              {view === "under-process" && <TableHead className="text-right">{labels.cnStatus}</TableHead>}
              <TableHead className="text-right">{labels.colAction}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading ? (
              <TableRow><TableCell colSpan={columnCount}><Skeleton className="h-6 w-full" /></TableCell></TableRow>
            ) : filteredRows.length === 0 ? (
              <TableRow><TableCell colSpan={columnCount} className="py-10 text-center text-muted-foreground">{hasFilters ? labels.filterEmpty : labels.noRequests}</TableCell></TableRow>
            ) : (
              filteredRows.map((r) => (
                <TableRow data-dealer-id={r.dealerId} key={r.id}>
                  <TableCell className="font-medium"><DealerName id={r.dealerId} name={r.partyName} /></TableCell>
                  <TableCell>{cnTypeLabel(r.cnType, labels.cnTypeLabels)}</TableCell>
                  {showAmount && <TableCell className="text-right tabular-nums">{money(r.amount)}</TableCell>}
                  {showAmountPayment && <TableCell>{r.paymentTrackingMode === "PAYMENT_V1" ? (
                    <PaymentStatusPill status={r.paymentStatus} verified={r.paymentVerified} labels={labels.paymentStatusLabels} onClick={() => setPaymentTarget(r)} />
                  ) : (r.paymentStatus ?? <span className="text-muted-foreground">—</span>)}</TableCell>}
                  {showProfileColumns && <TableCell>{r.employeeName}</TableCell>}
                  {showProfileColumns && <TableCell>{r.state ? <Badge variant="secondary">{r.state}</Badge> : <span className="text-muted-foreground">—</span>}</TableCell>}
                  {showProfileColumns && <TableCell>{r.territory ?? <span className="text-muted-foreground">—</span>}</TableCell>}
                  {showStatus && <TableCell><RequestStatusBadge status={r.status} paymentStatus={r.paymentStatus} policyStage={view === "cn-near-expire" ? "GRACE" : r.policyStage} labels={labels} /></TableCell>}
                  <TableCell className="whitespace-nowrap text-muted-foreground">{formatCnRequestDays(r.days, labels)}</TableCell>
                  {showExpires && <TableCell className="whitespace-nowrap">{r.expiryDate ? businessDate(r.expiryDate) : "—"}{(r.graceDays ?? 0) > 0 && <span className="block text-xs text-muted-foreground">{t("cn_requests.grace.annotation").replace("{days}", String(r.graceDays))}</span>}</TableCell>}
                  {showApproval && (
                    <TableCell className="text-right">
                      {r.status === "UNDER_PROCESS" ? <Button
                        variant={r.processingReview?.status === "REJECTED" ? "destructive" : "outline"}
                        className={r.processingReview?.status === "CONFIRMED" ? "border-transparent bg-success text-success-foreground hover:bg-success/90 hover:text-success-foreground" : undefined}
                        size="sm"
                        onClick={() => setProcessingTarget(r)}
                      >{r.processingReview ? t(cnReviewStatusKey(r.processingReview)) : t("cn_requests.processing.pending")}</Button> : (canAccept(r) || canReject(r) || (isAdmin && allowPost && r.status === "SUBMITTED")) ? (
                        <div className="flex justify-end">
                          <AcceptanceStatusAction
                            labels={labels}
                            onProcess={isAdmin && (allowAccept || allowReject || allowPost) && r.status === "SUBMITTED" ? () => setProcessingTarget(r) : undefined}
                            disabled={actMut.isPending || acceptMut.isPending}
                            onSelect={canAccept(r) ? (status) => { setProcessingDecision(null); setAcceptError(null); setAcceptTarget({ request: r, status }); } : undefined}
                            onReject={canReject(r) ? () => { setProcessingDecision(null); setRejectError(null); setRejectTarget(r); } : undefined}
                          />
                        </div>
                      ) : (
                        <span className="text-xs text-muted-foreground">—</span>
                      )}
                    </TableCell>
                  )}
                  {view === "under-process" && (
                    <TableCell className="text-right">
                      {canDecideUnderProcess(r) ? (
                        <div className="flex justify-end">
                          <AcceptanceStatusAction
                            labels={labels}
                            disabled={actMut.isPending || acceptMut.isPending}
                            hidePosted={!allowPost}
                            onSelect={allowAccept ? (status) => chooseUnderProcessDestination(r, status) : undefined}
                            onReject={allowReject ? () => chooseUnderProcessDestination(r, "REJECTED") : undefined}
                          />
                        </div>
                      ) : <span className="text-xs text-muted-foreground">—</span>}
                    </TableCell>
                  )}
                  <TableCell className="text-right">
                    {view === "expired-cn" && isAdmin && allowAccept && (
                      <Button size="sm" variant="outline" className="mr-2" disabled={reopenMut.isPending} onClick={() => { setReopenError(null); setReopenTarget(r); }}>{labels.reopen.action}</Button>
                    )}
                    <CnActionMenu
                      request={r}
                      section={view === "under-process" ? "accepted" : section} // Under Process keeps its CN Working download
                      view={view}
                      labels={labels}
                      onViewDetails={() => setDetail(r)}
                      onGrantGrace={isAdmin && allowAccept && (view === "accepted-not-posted" || view === "cn-near-expire") && r.policyStage !== "EXPIRED" && !!r.policyStage && !!r.expiryDate && (r.paymentOutstandingAmount ?? 0) > 0 ? () => setGraceTarget(r) : undefined}
                    />
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>

      {graceTarget && <GrantCnGraceDialog request={graceTarget} onClose={() => setGraceTarget(null)} onChanged={() => { setGraceTarget(null); qc.invalidateQueries({ queryKey: ["cn-requests"] }); qc.invalidateQueries({ queryKey: ["cn-request-detail"] }); }} />}
      {processingTarget && <CnProcessingDialog requestId={processingTarget.id} onSent={() => { setSection("submitted-rejected"); setDecisionView("under-process"); setFilters({}); }} underProcess={processingTarget.status === "UNDER_PROCESS"} canHandle={isAdmin && (allowAccept || allowReject || allowPost)} canAccept={isAdmin && allowAccept} canPost={isAdmin && allowAccept && allowPost} canReject={isAdmin && allowReject} onClose={() => setProcessingTarget(null)} onDecision={(destination, expectedReviewId, bypassReason) => {
        setProcessingDecision({ id: processingTarget.id, expectedReviewId, bypassReason });
        if (destination === "REJECTED") { setRejectError(null); setRejectTarget(processingTarget); }
        else { setAcceptError(null); setAcceptTarget({ request: processingTarget, status: destination }); }
        setProcessingTarget(null);
      }} />}
      {bypassTarget && <CnBypassDialog onCancel={() => setBypassTarget(null)} onConfirm={(bypassReason) => {
        const { request, destination } = bypassTarget;
        setBypassTarget(null);
        setProcessingDecision({ id: request.id, expectedReviewId: request.processingReview!.id!, bypassReason });
        if (destination === "REJECTED") { setRejectError(null); setRejectTarget(request); }
        else { setAcceptError(null); setAcceptTarget({ request, status: destination }); }
      }} />}
      {createOpen && <CreateRequestDialog role={role} onClose={() => setCreateOpen(false)} onCreated={() => { setCreateOpen(false); qc.invalidateQueries({ queryKey: ["cn-requests"] }); }} />}
      {detail && <CnRequestDetailDialog requestId={detail.id} initialRequest={detail} onClose={() => setDetail(null)} />}
      {paymentTarget && <CnPaymentDialog requestId={paymentTarget.id} onClose={() => setPaymentTarget(null)} onChanged={() => qc.invalidateQueries({ queryKey: ["cn-requests"] })} />}
      {reopenTarget && (
        <ReopenCnDialog
          labels={labels}
          request={reopenTarget}
          pending={reopenMut.isPending}
          serverError={reopenError}
          onClose={() => { setReopenTarget(null); setReopenError(null); }}
          onConfirm={(value) => reopenMut.mutate({ id: reopenTarget.id, fromCycle: reopenTarget.policyCycle, ...value })}
        />
      )}
      {rejectTarget && (
        <RejectRequestDialog
          labels={labels}
          pending={actMut.isPending}
          serverError={rejectError}
          onClose={() => { setRejectTarget(null); setRejectError(null); }}
          onReject={(reason, rejectionReasonDetails) => actMut.mutate({ id: rejectTarget.id, action: "reject", reason, rejectionReasonDetails })}
        />
      )}
      {acceptTarget && (
        <AcceptRequestDialog
          labels={labels}
          initialStatus={acceptTarget.status}
          pending={acceptMut.isPending}
          serverError={acceptError}
          lockStatus={acceptTarget.request.status === CN_REQUEST_STATUSES.ACCEPTED_NOT_POSTED}
          requestId={acceptTarget.request.id}
          existingDocument={acceptTarget.request.cnWorking}
          onClose={() => { setAcceptTarget(null); setAcceptError(null); }}
          onConfirm={(status, reason, acceptanceReasonDetails, cnExpiryDate, graceDays, postedAmount, outstandingAmount, file) => acceptMut.mutate({
            id: acceptTarget.request.id,
            status,
            reason,
            acceptanceReasonDetails,
            cnExpiryDate,
            graceDays,
            postedAmount,
            outstandingAmount,
            file,
          })}
        />
      )}
    </div>
  );
}

export function CreateRequestDialog({
  role,
  onClose,
  onCreated,
  initialDealerId,
  initialOfficerId,
}: {
  role: Role;
  onClose: () => void;
  onCreated: () => void;
  initialDealerId?: string;
  initialOfficerId?: string;
}) {
  const isManager = role === Role.REGIONAL_MANAGER;
  const L = {
    title: useLabel("cn_requests.create.title"), requestFor: useLabel("cn_requests.create.request_for"),
    myDealer: useLabel("cn_requests.create.my_dealer"), team: useLabel("cn_requests.create.team"),
    selectOfficer: useLabel("cn_requests.create.select_officer"), selectOfficerPlaceholder: useLabel("cn_requests.create.select_officer_placeholder"),
    selectPartyPlaceholder: useLabel("cn_requests.create.select_party_placeholder"), selectTypePlaceholder: useLabel("cn_requests.create.select_type_placeholder"), selectOfficerHelp: useLabel("cn_requests.create.select_officer_help"),
    noTeamOfficers: useLabel("cn_requests.create.no_team_officers"), noDealersTeam: useLabel("cn_requests.create.no_dealers_team"),
    noDealersSelf: useLabel("cn_requests.create.no_dealers_self"), detailsPlaceholder: useLabel("cn_requests.create.details_placeholder"),
    submitting: useLabel("cn_requests.create.submitting"), submit: useLabel("cn_requests.action.submit_request"), cancel: useLabel("cn_requests.action.cancel"),
    party: useLabel("cn_requests.task.party"), cnType: useLabel("cn_requests.field.cn_type"), details: useLabel("cn_requests.field.details"),
    detailsRequired: useLabel("cn_requests.validation.details_required"),
    selectParty: useLabel("cn_requests.validation.select_party"), validType: useLabel("cn_requests.validation.valid_type"),
    cnTypes: {
      priceDifference: useLabel("cn_requests.cn_type.price_difference"), freight: useLabel("cn_requests.cn_type.freight"),
      scheme: useLabel("cn_requests.cn_type.scheme"), demo: useLabel("cn_requests.cn_type.demo"), damageExpiry: useLabel("cn_requests.cn_type.damage_expiry"), other: useLabel("cn_requests.cn_type.other"),
    },
  };
  // RM only: "My Dealer" (raise for self) vs "Team" (raise on behalf of a team Sales Officer).
  const [requestFor, setRequestFor] = useState<"self" | "team">(isManager && initialOfficerId ? "team" : "self");
  const [officerId, setOfficerId] = useState(initialOfficerId ?? "");
  const teamMode = isManager && requestFor === "team";

  // Team Sales Officers (RM only), and the assigned dealers for the effective officer (self, or the picked SO).
  const { data: officers } = useQuery<OfficerOpt[]>({ queryKey: ["cn-officers"], queryFn: () => api.get<OfficerOpt[]>("/api/cn-requests/officers"), enabled: isManager });
  const dealersQuery = teamMode ? `/api/cn-requests/dealers?officerId=${encodeURIComponent(officerId)}` : "/api/cn-requests/dealers";
  const { data: dealers } = useQuery<DealerOpt[]>({
    queryKey: ["cn-dealers", teamMode ? officerId : "self"],
    queryFn: () => api.get<DealerOpt[]>(dealersQuery),
    enabled: !teamMode || !!officerId, // wait for an officer before loading team dealers
  });

  const [dealerId, setDealerId] = useState(initialDealerId ?? "");
  // No business option is auto-selected: CN Type starts neutral and the user must explicitly choose one.
  const [cnType, setCnType] = useState<CnType | "">("");
  const [details, setDetails] = useState("");
  const [error, setError] = useState<string | null>(null);

  const createMut = useMutation({
    mutationFn: () => api.post("/api/cn-requests", buildCreateCnRequestPayload({
      dealerId,
      cnType: cnType as CnType,
      officerId: teamMode ? officerId : undefined,
      details,
    })),
    onSuccess: onCreated,
    onError: (e) => setError((e as Error).message),
  });

  const submitRequest = () => {
    // Required dropdowns must carry a real, explicitly chosen value (the server enforces this too).
    if (!dealerId) { setError(L.selectParty); return; }
    if (!cnType) { setError(L.validType); return; }
    const validationError = validateCnRequestDetails(details, L.detailsRequired);
    if (validationError) {
      setError(validationError);
      return;
    }
    setError(null);
    createMut.mutate();
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader><DialogTitle>{L.title}</DialogTitle></DialogHeader>
        <div className="space-y-3">
          {isManager && (
            <div className="space-y-1.5">
              <Label>{L.requestFor} *</Label>
              <NativeSelect
                options={[{ value: "self", label: L.myDealer }, { value: "team", label: L.team }]}
                value={requestFor}
                onChange={(e) => { setRequestFor(e.target.value as "self" | "team"); setOfficerId(""); setDealerId(""); }}
              />
            </div>
          )}
          {teamMode && (
            <div className="space-y-1.5">
              <Label>{L.selectOfficer} *</Label>
              <NativeSelect
                placeholder={L.selectOfficerPlaceholder}
                options={(officers ?? []).map((o) => ({ value: o.id, label: o.name }))}
                value={officerId}
                onChange={(e) => { setOfficerId(e.target.value); setDealerId(""); }}
              />
              {(officers?.length ?? 0) === 0 && <p className="text-xs text-muted-foreground">{L.noTeamOfficers}</p>}
            </div>
          )}
          <div className="space-y-1.5">
            <Label>{L.party} *</Label>
            <NativeSelect dealerOptions placeholder={L.selectPartyPlaceholder} disabled={teamMode && !officerId} options={(dealers ?? []).map((d) => ({ value: d.id, label: d.name }))} value={dealerId} onChange={(e) => setDealerId(e.target.value)} />
            {teamMode && !officerId ? (
              <p className="text-xs text-muted-foreground">{L.selectOfficerHelp}</p>
            ) : (dealers?.length ?? 0) === 0 ? (
              <p className="text-xs text-muted-foreground">{teamMode ? L.noDealersTeam : L.noDealersSelf}</p>
            ) : null}
          </div>
          <div className="space-y-1.5">
            <Label>{L.cnType} *</Label>
            <NativeSelect placeholder={L.selectTypePlaceholder} options={CN_TYPE_VALUES.map((value) => ({ value, label: cnTypeLabel(value, L.cnTypes) }))} value={cnType} onChange={(e) => { setCnType(e.target.value as CnType | ""); if (error === L.validType && e.target.value) setError(null); }} />
          </div>
          <div className="space-y-1.5">
            <Label>{L.details} *</Label>
            <Textarea
              required
              aria-invalid={error === L.detailsRequired}
              value={details}
              onChange={(e) => {
                setDetails(e.target.value);
                if (error === L.detailsRequired && e.target.value.trim()) setError(null);
              }}
              placeholder={L.detailsPlaceholder}
              rows={3}
            />
            {error === L.detailsRequired && <p className="text-sm text-destructive">{error}</p>}
          </div>
          {error && error !== L.detailsRequired && <p className="text-sm text-destructive">{error}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>{L.cancel}</Button>
          <Button onClick={submitRequest} disabled={!dealerId || (teamMode && !officerId) || createMut.isPending}>{createMut.isPending ? L.submitting : L.submit}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type CnWorkflowLabels = {
  submitted: string; rejected: string; reject: string; acceptedNotPosted: string; postedInLedger: string; returnedFromLedger: string;
  rejectionTitle: string; reason: string; selectReason: string; billingConditionNotMet: string;
  paymentConditionNotMet: string; other: string; otherReason: string; rejectRequest: string; rejecting: string;
  acceptanceTitle: string; acceptanceStatus: string; selectAcceptanceStatus: string;
  acceptanceNotPosted: string; acceptancePosted: string; acceptanceReason: string;
  selectAcceptanceReason: string; paymentPending: string; cnWorking: string; chooseFile: string;
  selected: string; view: string; download: string; confirm: string; cnExpiryDays: string; expires: string; graceEnds: string; inGrace: string; expiredCn: string; graceDays: string; graceEndsOn: string; expiryHelp: string;
  reopen: { action: string; title: string; newExpiry: string; graceDays: string; reason: string; authorizedBy: string; confirm: string; confirming: string; reasonRequired: string; authorizerRequired: string };
  postedAmount: string; outstandingAmount: string;
  cancel: string; close: string; party: string; cnType: string; approxAmount: string; paymentStatus: string;
  employeeName: string; state: string; territory: string; status: string; details: string; remarks: string; submittedAt: string; detailTitle: string;
  cnTypeLabels: { priceDifference: string; freight: string; scheme: string; demo: string; damageExpiry: string; other: string };
  paymentStatusLabels: { pending: string; notPaid: string; partialPaid: string; paid: string };
  acceptanceFileHelp: string; confirming: string;
  validation: {
    statusRequired: string; reasonRequired: string; detailsRequired: string; expiryRequired: string; expiryInvalid: string; expiryPast: string; graceRequired: string; graceInvalid: string;
    postedAmountRequired: string; postedAmountInvalid: string; outstandingRequired: string; outstandingInvalid: string;
    workingRequired: string; workingTooLarge: string; workingFileType: string;
    rejectionReasonRequired: string; rejectionDetailsRequired: string; acceptanceFailed: string;
  };
};

function acceptanceStatusText(status: CnAcceptanceStatus, labels: CnWorkflowLabels): string {
  return status === "ACCEPTED_NOT_POSTED" ? labels.acceptanceNotPosted : labels.acceptancePosted;
}

function acceptanceReasonText(reason: string, labels: CnWorkflowLabels): string {
  if (reason === "PAYMENT_PENDING") return labels.paymentPending;
  if (reason === "OTHER") return labels.other;
  return reason;
}

// Sentinel option value for Reject inside the acceptance-status dropdown (not a real acceptance status).
const REJECT_OPTION_VALUE = "__REJECT__";

function AcceptanceStatusAction({
  labels,
  disabled,
  onSelect,
  onReject,
  onProcess,
  hidePosted,
}: {
  labels: CnWorkflowLabels;
  disabled: boolean;
  hidePosted?: boolean;
  onSelect?: (status: CnAcceptanceStatus) => void;
  onReject?: () => void;
  onProcess?: () => void;
}) {
  const processLabel = useLabel("cn_requests.processing.tab");
  return (
    <NativeSelect
      className="h-8 min-w-52"
      aria-label={labels.acceptanceStatus}
      disabled={disabled}
      placeholder={labels.selectAcceptanceStatus}
      options={[
        ...(onProcess ? [{ value: "__PROCESS__", label: processLabel }] : []),
        ...(onSelect ? CN_ACCEPTANCE_STATUS_VALUES.filter((status) => !(hidePosted && status !== "ACCEPTED_NOT_POSTED")).map((status) => ({ value: status, label: acceptanceStatusText(status, labels) })) : []),
        // Reject is the LAST option and reuses the existing rejection flow.
        ...(onReject ? [{ value: REJECT_OPTION_VALUE, label: labels.reject }] : []),
      ]}
      value=""
      onChange={(event) => {
        const value = event.target.value;
        if (!value) return;
        if (value === "__PROCESS__") onProcess?.();
        else if (value === REJECT_OPTION_VALUE) onReject?.();
        else onSelect?.(value as CnAcceptanceStatus);
      }}
    />
  );
}

function AcceptRequestDialog({
  labels,
  initialStatus,
  pending,
  serverError,
  lockStatus,
  requestId,
  existingDocument,
  onClose,
  onConfirm,
}: {
  labels: CnWorkflowLabels;
  initialStatus: CnAcceptanceStatus;
  pending: boolean;
  serverError: string | null;
  lockStatus: boolean;
  requestId: string;
  existingDocument: CnRequest["cnWorking"];
  onClose: () => void;
  onConfirm: (status: CnAcceptanceStatus, reason: CnAcceptanceReason | undefined, acceptanceReasonDetails: string | undefined, cnExpiryDate: string | undefined, graceDays: number | undefined, postedAmount: number | undefined, outstandingAmount: number | undefined, file: File | undefined) => void;
}) {
  const [status, setStatus] = useState<CnAcceptanceStatus | "">(initialStatus);
  const [reason, setReason] = useState<CnAcceptanceReason | "">("");
  const [otherReason, setOtherReason] = useState("");
  const [expiryDate, setExpiryDate] = useState("");
  const todayKey = cnRequestBusinessDateKey(new Date()) ?? "";
  const needsExpiry = cnAcceptanceNeedsExpiry(status, reason);
  const [postedAmount, setPostedAmount] = useState("");
  const [outstandingAmount, setOutstandingAmount] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);

  const submit = () => {
    const error = validateCnAcceptance(
      { status, reason, acceptanceReasonDetails: otherReason, expiryDate, todayKey, postedAmount, outstandingAmount, hasFile: !!file || !!existingDocument },
      labels.validation,
    );
    if (error) {
      setValidationError(error);
      return;
    }
    if (file && file.size > CN_WORKING_MAX_BYTES) {
      setValidationError(labels.validation.workingTooLarge);
      return;
    }
    if (file) {
      const extension = file.name.toLowerCase().match(/(\.[^.]+)$/)?.[1] ?? "";
      const validPdf = extension === ".pdf" && file.type === CN_WORKING_PDF_MIME;
      const validXlsx = extension === ".xlsx" && file.type === CN_WORKING_XLSX_MIME;
      if (!validPdf && !validXlsx) {
        setValidationError(labels.validation.workingFileType);
        return;
      }
    }
    setValidationError(null);
    onConfirm(
      status as CnAcceptanceStatus,
      status === "ACCEPTED_NOT_POSTED" ? reason as CnAcceptanceReason : undefined,
      status === "ACCEPTED_NOT_POSTED" && reason === "OTHER" ? otherReason.trim() : undefined,
      needsExpiry ? expiryDate : undefined,
      undefined,
      status === "POSTED_IN_LEDGER" ? Number(postedAmount) : undefined,
      status === "ACCEPTED_NOT_POSTED" && reason === "PAYMENT_PENDING" ? Number(outstandingAmount) : undefined,
      file ?? undefined,
    );
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader><DialogTitle>{labels.acceptanceTitle}</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label>{labels.acceptanceStatus} *</Label>
            <NativeSelect
              required
              disabled={lockStatus}
              placeholder={labels.selectAcceptanceStatus}
              options={CN_ACCEPTANCE_STATUS_VALUES.map((value) => ({ value, label: acceptanceStatusText(value, labels) }))}
              value={status}
              onChange={(event) => {
                const next = event.target.value as CnAcceptanceStatus | "";
                setStatus(next);
                if (next === "POSTED_IN_LEDGER") { setReason(""); setOtherReason(""); setOutstandingAmount(""); }
                else setPostedAmount("");
                setValidationError(null);
              }}
            />
          </div>
          {status === "ACCEPTED_NOT_POSTED" && (
            <div className="space-y-1.5">
              <Label>{labels.acceptanceReason} *</Label>
              <NativeSelect
                required
                placeholder={labels.selectAcceptanceReason}
                options={CN_ACCEPTANCE_REASON_VALUES.map((value) => ({ value, label: acceptanceReasonText(value, labels) }))}
                value={reason}
                onChange={(event) => { const next = event.target.value as CnAcceptanceReason | ""; setReason(next); if (next !== "PAYMENT_PENDING") setOutstandingAmount(""); setValidationError(null); }}
              />
            </div>
          )}
          {status === "ACCEPTED_NOT_POSTED" && reason === "OTHER" && (
            <div className="space-y-1.5">
              <Label>{labels.otherReason} *</Label>
              <Textarea value={otherReason} onChange={(event) => { setOtherReason(event.target.value); setValidationError(null); }} rows={3} required />
            </div>
          )}
          {status === "ACCEPTED_NOT_POSTED" && reason === "PAYMENT_PENDING" && (
            <div className="space-y-1.5">
              <Label>{labels.outstandingAmount} *</Label>
              <Input type="number" min="0.01" step="0.01" value={outstandingAmount} onChange={(event) => { setOutstandingAmount(event.target.value); setValidationError(null); }} required />
            </div>
          )}
          {needsExpiry && (
            <div className="space-y-1.5">
              <Label>{labels.cnExpiryDays} *</Label>
              <DateInputDMY value={expiryDate} min={todayKey} required aria-label={labels.cnExpiryDays} onChange={(iso) => { setExpiryDate(iso); setValidationError(null); }} />
              <p className="text-xs text-muted-foreground">{labels.expiryHelp}</p>

            </div>
          )}
          {status === "POSTED_IN_LEDGER" && (
            <div className="space-y-1.5">
              <Label>{labels.postedAmount} *</Label>
              <Input
                type="number"
                min="0.01"
                step="0.01"
                value={postedAmount}
                onChange={(event) => { setPostedAmount(event.target.value); setValidationError(null); }}
                required
              />
            </div>
          )}
          {status && (
            <div className="space-y-1.5">
              <Label>{labels.cnWorking} *</Label>
              {existingDocument && !file ? (
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <span>{labels.selected}: {existingDocument.fileName}</span>
                  {existingDocument.mimeType === CN_WORKING_PDF_MIME && <a className="text-primary underline" href={`/api/cn-requests/${requestId}/working`} target="_blank" rel="noreferrer">{labels.view}</a>}
                  <a className="text-primary underline" href={`/api/cn-requests/${requestId}/working?download=1`}>{labels.download}</a>
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <Button variant="outline" asChild>
                    <label className={pending ? "pointer-events-none opacity-50" : "cursor-pointer"}>
                      <FileText className="h-4 w-4" /> {labels.chooseFile}
                      <input
                        className="sr-only"
                        type="file"
                        disabled={pending}
                        accept=".pdf,.xlsx,application/pdf,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                        onChange={(event) => { setFile(event.target.files?.[0] ?? null); setValidationError(null); }}
                      />
                    </label>
                  </Button>
                  {file && <span className="text-sm text-muted-foreground">{labels.selected}: {file.name}</span>}
                </div>
              )}
              <p className="text-xs text-muted-foreground">{labels.acceptanceFileHelp}</p>
            </div>
          )}
          {(validationError || serverError) && <p className="text-sm text-destructive">{validationError ?? serverError}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={pending}>{labels.cancel}</Button>
          <Button onClick={submit} disabled={pending}>{pending ? labels.confirming : labels.confirm}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Admin reopen starts a fresh expiry cycle without grace, with a mandatory reason and authorizing person. */
function ReopenCnDialog({ labels, request, pending, serverError, onClose, onConfirm }: {
  labels: CnWorkflowLabels; request: CnRequest; pending: boolean; serverError: string | null; onClose: () => void;
  onConfirm: (value: { expiryDate: string; reason: string; authorizedBy: string }) => void;
}) {
  const [expiryDate, setExpiryDate] = useState("");
  const [reason, setReason] = useState("");
  const [authorizedBy, setAuthorizedBy] = useState("");
  const [error, setError] = useState<string | null>(null);
  const todayKey = cnRequestBusinessDateKey(new Date()) ?? "";
  const submit = () => {
    if (!expiryDate) return setError(labels.validation.expiryRequired);
    if (expiryDate < todayKey) return setError(labels.validation.expiryPast);
    if (!reason.trim()) return setError(labels.reopen.reasonRequired);
    if (!authorizedBy.trim()) return setError(labels.reopen.authorizerRequired);
    setError(null);
    onConfirm({ expiryDate, reason: reason.trim(), authorizedBy: authorizedBy.trim() });
  };
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader><DialogTitle>{labels.reopen.title}</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">{request.partyName}</p>
          <div className="space-y-1.5">
            <Label>{labels.reopen.newExpiry} *</Label>
            <DateInputDMY value={expiryDate} min={todayKey} required aria-label={labels.reopen.newExpiry} onChange={(iso) => { setExpiryDate(iso); setError(null); }} />
          </div>
          <div className="space-y-1.5">
            <Label>{labels.reopen.reason} *</Label>
            <Textarea value={reason} maxLength={500} rows={3} required onChange={(event) => { setReason(event.target.value); setError(null); }} />
          </div>
          <div className="space-y-1.5">
            <Label>{labels.reopen.authorizedBy} *</Label>
            <Input value={authorizedBy} maxLength={120} required onChange={(event) => { setAuthorizedBy(event.target.value); setError(null); }} />
          </div>
          {(error || serverError) && <p className="text-sm text-destructive">{error ?? serverError}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={pending}>{labels.cancel}</Button>
          <Button onClick={submit} disabled={pending}>{pending ? labels.reopen.confirming : labels.reopen.confirm}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function rejectionReasonText(reason: string, labels: CnWorkflowLabels): string {
  if (reason === "BILLING_CONDITION_NOT_MET") return labels.billingConditionNotMet;
  if (reason === "PAYMENT_CONDITION_NOT_MET") return labels.paymentConditionNotMet;
  if (reason === "OTHER") return labels.other;
  return reason;
}

function RejectRequestDialog({
  labels,
  pending,
  serverError,
  onClose,
  onReject,
}: {
  labels: CnWorkflowLabels;
  pending: boolean;
  serverError: string | null;
  onClose: () => void;
  onReject: (reason: CnRejectionReason, rejectionReasonDetails?: string) => void;
}) {
  const [reason, setReason] = useState<CnRejectionReason | "">("");
  const [otherReason, setOtherReason] = useState("");
  const [validationError, setValidationError] = useState<string | null>(null);
  const options = CN_REJECTION_REASON_VALUES.map((value) => ({
    value,
    label: rejectionReasonText(value, labels),
  }));

  const submit = () => {
    const error = validateCnRejection(reason, otherReason, {
      reasonRequired: labels.validation.rejectionReasonRequired,
      detailsRequired: labels.validation.rejectionDetailsRequired,
    });
    if (error) {
      setValidationError(error);
      return;
    }
    setValidationError(null);
    onReject(reason as CnRejectionReason, reason === "OTHER" ? otherReason.trim() : undefined);
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader><DialogTitle>{labels.rejectionTitle}</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label>{labels.reason} *</Label>
            <NativeSelect
              required
              placeholder={labels.selectReason}
              options={options}
              value={reason}
              onChange={(event) => {
                setReason(event.target.value as CnRejectionReason | "");
                setValidationError(null);
              }}
            />
          </div>
          {reason === "OTHER" && (
            <div className="space-y-1.5">
              <Label>{labels.otherReason} *</Label>
              <Textarea
                required
                value={otherReason}
                onChange={(event) => {
                  setOtherReason(event.target.value);
                  if (event.target.value.trim()) setValidationError(null);
                }}
                rows={3}
              />
            </div>
          )}
          {(validationError || serverError) && <p className="text-sm text-destructive">{validationError ?? serverError}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={pending}>{labels.cancel}</Button>
          <Button variant="destructive" onClick={submit} disabled={pending}>{pending ? labels.rejecting : labels.rejectRequest}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RequestStatusBadge({ status, paymentStatus, policyStage, labels }: { status: string; paymentStatus: string | null; policyStage?: string | null; labels: CnWorkflowLabels }) {
  const displayStatus = cnRequestCurrentDisplayStatus(status, paymentStatus);
  // Grace / Expired are stages of a CN that is not yet (or no longer) posted; a posted, verified-paid CN keeps its Posted label.
  if ((policyStage === "GRACE" || policyStage === "EXPIRED") && displayStatus !== "POSTED_IN_LEDGER") {
    return <Badge variant={policyStage === "EXPIRED" ? "destructive" : "muted"}>{policyStage === "EXPIRED" ? labels.expiredCn : labels.inGrace}</Badge>;
  }
  const text = displayStatus === "SUBMITTED" ? labels.submitted
    : displayStatus === "REJECTED" ? labels.rejected
      : displayStatus === "ACCEPTED_NOT_POSTED" ? labels.acceptedNotPosted
        : displayStatus === "RETURNED_FROM_LEDGER" ? labels.returnedFromLedger
          : labels.postedInLedger;
  return <Badge variant={STATUS_VARIANT[displayStatus] ?? "muted"}>{text}</Badge>;
}

/**
 * Payment Status pill (never a hyperlink). GREEN = Admin-verified (authoritative); GRAY = SO-reported but
 * not yet verified (provisional); neutral = Pending / no report yet. Clickable to open the payment detail.
 */
function PaymentStatusPill({ status, verified, labels, onClick }: { status: string | null; verified: boolean; labels: { pending: string; notPaid: string; partialPaid: string; paid: string }; onClick: () => void }) {
  const label = paymentStatusLabel(status, labels);
  const variant: "secondary" | "success" | "muted" =
    status == null || status === "Pending" ? "secondary" : verified ? "success" : "muted";
  return (
    <button type="button" onClick={onClick} className="rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-ring">
      <Badge variant={variant} className="cursor-pointer">{label}</Badge>
    </button>
  );
}

/**
 * Row action menu ("⋮"). Replaces the former "Open" button. Always offers View Details (the existing details
 * modal). In the Accepted section it also offers a download of the Admin-uploaded CN Working attachment via the
 * existing server-side download route (/api/cn-requests/:id/working?download=1) — labelled "Download CN Workaround"
 * for Accepted / Not Posted and "Download CN" for Posted in Ledger. The item is disabled when no attachment exists.
 * There is no manual Post in Ledger action: a CN reaches Posted in Ledger only through "Accepted, Posted in Ledger" at
 * acceptance or through Payment Status → Verify Payment → Paid.
 */
function CnActionMenu({ request, section, view, labels, onViewDetails, onGrantGrace }: {
  request: CnRequest;
  section: "submitted-rejected" | "accepted";
  view: CnRequestView;
  labels: { viewDetails: string; downloadCnWorkaround: string; downloadCn: string; downloadFinalCn: string; colAction: string };
  onViewDetails: () => void;
  onGrantGrace?: () => void;
}) {
  const graceAction = useLabel("cn_requests.grace.action");
  const items = cnActionMenuItems({ section, view, hasWorking: request.cnWorking != null, hasFinalCn: request.finalCn != null });
  const labelFor: Record<string, string> = {
    "cn_requests.action.view_details": labels.viewDetails,
    "cn_requests.action.download_cn_workaround": labels.downloadCnWorkaround,
    "cn_requests.action.download_cn": labels.downloadCn,
    "cn_requests.action.download_final_cn": labels.downloadFinalCn,
  };
  const downloadDocument = (endpoint: "working" | "final-cn") => () => {
    const a = document.createElement("a");
    a.href = `/api/cn-requests/${request.id}/${endpoint}?download=1`;
    a.rel = "noreferrer";
    document.body.appendChild(a);
    a.click();
    a.remove();
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="sm" variant="ghost" title={labels.colAction}><MoreVertical className="h-4 w-4" /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        {onGrantGrace && <DropdownMenuItem onSelect={onGrantGrace}>{graceAction}</DropdownMenuItem>}
        {items.map((item) =>
          item.id === "VIEW_DETAILS" ? (
            <DropdownMenuItem key={item.id} onSelect={onViewDetails}><Eye className="h-4 w-4" /> {labelFor[item.labelKey]}</DropdownMenuItem>
          ) : (
            <DropdownMenuItem key={item.id} disabled={!item.enabled} onSelect={downloadDocument(item.id === "DOWNLOAD_FINAL_CN" ? "final-cn" : "working")}><Download className="h-4 w-4" /> {labelFor[item.labelKey]}</DropdownMenuItem>
          ),
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Grace is an explicit change to the effective expiry date. One request key survives retries. */
function GrantCnGraceDialog({ request, onClose, onChanged }: { request: CnRequest; onClose: () => void; onChanged: () => void }) {
  const t = useLabelResolver();
  const [days, setDays] = useState(String(CN_DEFAULT_GRACE_DAYS));
  const [requestKey] = useState(() => crypto.randomUUID());
  const [error, setError] = useState<string | null>(null);
  const parsed = parseCnGraceDays(days);
  const next = request.expiryDate && parsed ? addCnDays(request.expiryDate, parsed) : null;
  const mutation = useMutation({
    mutationFn: () => api.post(`/api/cn-requests/${request.id}/grace`, { days: parsed, requestKey, fromExpiry: request.expiryDate, fromCycle: request.policyCycle }),
    onSuccess: onChanged,
    onError: (e) => setError((e as Error).message),
  });
  return <Dialog open onOpenChange={open => !open && !mutation.isPending && onClose()}><DialogContent>
    <DialogHeader><DialogTitle>{t("cn_requests.grace.title")}</DialogTitle></DialogHeader>
    <div className="space-y-3">
      <p>{t("cn_requests.col.expires")}: {request.expiryDate ? businessDate(request.expiryDate) : "—"}</p>
      <Label>{t("cn_requests.grace.days")} *</Label>
      <Input type="number" min={1} max={365} step={1} value={days} disabled={mutation.isPending} aria-label={t("cn_requests.grace.days")} onChange={e => { setDays(e.target.value); setError(null); }} />
      {next && <p>{t("cn_requests.grace.new_expiry")}: {businessDate(next)}</p>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </div>
    <DialogFooter><Button variant="outline" disabled={mutation.isPending} onClick={onClose}>{t("cn_requests.action.cancel")}</Button>
      <Button disabled={mutation.isPending} onClick={() => { if (!parsed) setError(t("cn_requests.grace.invalid")); else mutation.mutate(); }}>{t("cn_requests.grace.confirm")}</Button>
    </DialogFooter>
  </DialogContent></Dialog>;
}
