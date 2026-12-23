"use client";

import { useViewState } from "@/features/navigation/history";

import { DealerOrder } from "@/features/dealers/dealer-table-ui";
import { DealerTableBody as TableBody, DealerRowGroup } from "@/features/dealers/dealer-table-ui";
import { DealerName } from "@/features/dealers/dealer-name-ui";
import { Fragment, useMemo, useState } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { Role } from "@prisma/client";
import { ChevronDown, ChevronRight, Copy, Download, MessageCircle } from "lucide-react";
import { useCanExport } from "@/features/accounts/permission-ui";
import { api } from "@/lib/api-client";
import { cn, formatSchemeCurrency as formatCurrency, formatSchemeDate as formatDate } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { PageHeader } from "@/components/layout/page-header";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PillNav } from "@/features/planning/plan-list-ui";
import { L, useLabel } from "@/features/labels/label-ui";
import { type LabelKey } from "@/features/labels/labels";
import { schemeTable } from "./scheme-table-theme";
import { SchemePlanModeLinks } from "./scheme-officer-workspace";

/**
 * FOLLOW-UP PLANS (/planning/scheme/follow-up) — the recovery layer over enrolled schemes.
 *
 *   Follow-up Plans
 *     ├── Scheme Follow-up ── collapsible: scheme → its dealers
 *     └── Dealer Follow-up ── collapsible: dealer → their schemes
 *
 * STRICTLY READ-ONLY. Every panel is a GET against `scheme-follow-up.server.ts`, which never writes:
 * opening, filtering, expanding, downloading or sharing cannot create scheme instances or installment
 * rows, or touch billing / conversion / approval / enrollment state.
 *
 * The Month + Week selectors are a FINANCIAL SNAPSHOT (a cutoff), not an "activity in this period"
 * filter — a dealer with an unpaid March installment still appears when August is selected. Weeks are the
 * app's business weeks (W1 1–7, W2 8–14, W3 15–22, W4 23–end); there is never a Week 5. All figures come
 * from the server, which also enforces role scope (`getOfficerScope`) — the browser never filters for
 * security and never recomputes money.
 */

/* --------------------------------- API shapes (mirror the follow-up service) --------------------------------- */

interface Figures {
  schemeAmount: number;
  bookingAmount: number;
  totalDue: number;
  installmentsPaid: number;
  totalPaid: number;
  pending: number;
  pendingPct: number | null;
  monthDue: number | null;
  monthActual: number | null;
  weekDue: number | null;
  weekActual: number | null;
  installmentsTotal: number;
  installmentsReceived: number;
  installmentsFullyPaid: number; // Phase 4 rule: received >= planned (partial never counts)
  overdueCount: number;
  nextDueDate: string | null;
  lastPaymentDate: string | null;
  status: string;
}
interface Period {
  month: string;
  week: string | number;
  monthLabel: string;
  weekLabel: string | null;
  weekFrom: string | null;
  weekTo: string | null;
  snapshotDate: string;
  dueCutoff: string;
}
interface MonthOption { value: string; label: string }
interface DealerSchemeFigures extends Figures { planId: string; schemeId: string; schemeName: string; instanceCount: number; numberOfSchemes: number; derivedSchedule: boolean }
interface DealerRow extends Figures {
  dealerId: string; dealerName: string; town: string | null; mobile: string | null; salesOfficerName: string; state: string | null;
  schemeCount: number; instanceCount: number; schemeNames: string[]; schemes: DealerSchemeFigures[];
}
interface DealerList { period: Period; months: MonthOption[]; rows: DealerRow[]; totals: Figures }
interface SchemeDealerFigures extends Figures { planId: string; dealerId: string; dealerName: string; town: string | null; mobile: string | null; salesOfficerName: string; instanceCount: number }
interface SchemeRow extends Figures { schemeId: string; schemeName: string; dealerCount: number; instanceCount: number; dealers: SchemeDealerFigures[] }
interface SchemeList { period: Period; months: MonthOption[]; rows: SchemeRow[]; totals: Figures }
interface InstallmentRow {
  key: string; billPartNumber?: number | null; instanceNumber: number | null; installmentNumber: number; plannedAmount: number; plannedDate: string | null;
  receivedAmount: number | null; receivedDate: string | null; status: string; daysLate: number | null; derived: boolean;
}
interface PaymentRow {
  key: string; schemeName: string; billPartNumber?: number | null; instanceNumber: number | null; kind: "BOOKING" | "INSTALLMENT"; installmentNumber: number | null;
  amount: number; paymentDate: string | null; dueDate: string | null; status: string; daysLate: number | null;
}
interface DealerDetail {
  period: Period;
  dealer: { id: string; name: string; town: string | null; village: string | null; tehsil: string | null; district: string | null; mobile: string | null; salesOfficerName: string; state: string | null };
  summary: Figures & { schemeCount: number; instanceCount: number };
  schemes: (DealerSchemeFigures & { installments: InstallmentRow[] })[];
  payments: PaymentRow[];
}

/* --------------------------------- Achievement shapes (Phase 6 — mirror the follow-up service) --------------------------------- */

interface ProductLine { productId: string; productName: string; requiredQty: number; achievedQty: number; remainingQty: number; completed: boolean }
interface ProductDealerBlock { dealerId: string; dealerName: string; town: string | null; salesOfficerName: string; requiredQty: number; achievedQty: number; remainingQty: number; productsCompleted: number; productsTotal: number; progress: number | null; products: ProductLine[] }
interface SchemeProductRow { schemeId: string; schemeName: string; dealerCount: number; productCount: number; requiredQty: number; achievedQty: number; remainingQty: number; productsCompleted: number; productsTotal: number; progress: number | null; dealers: ProductDealerBlock[] }
interface DealerProductSchemeBlock { schemeId: string; schemeName: string; requiredQty: number; achievedQty: number; remainingQty: number; productsCompleted: number; productsTotal: number; progress: number | null; products: ProductLine[] }
interface DealerProductRow { dealerId: string; dealerName: string; town: string | null; salesOfficerName: string; state: string | null; schemeCount: number; requiredQty: number; achievedQty: number; remainingQty: number; productsCompleted: number; productsTotal: number; progress: number | null; schemes: DealerProductSchemeBlock[] }
interface SchemeProductList { rows: SchemeProductRow[] }
interface DealerProductList { rows: DealerProductRow[] }

interface ValueLine { productId: string; productName: string; requiredValue: number; achievedValue: number; remainingValue: number; completed: boolean }
interface ValueDealerBlock { dealerId: string; dealerName: string; town: string | null; salesOfficerName: string; mode: "INDIVIDUAL" | "COMBINED"; requiredValue: number; achievedValue: number; remainingValue: number; itemsCompleted: number; itemsTotal: number; progress: number | null; products: ValueLine[] }
interface SchemeValueRow { schemeId: string; schemeName: string; mode: "INDIVIDUAL" | "COMBINED"; dealerCount: number; productCount: number; requiredValue: number; achievedValue: number; remainingValue: number; progress: number | null; dealers: ValueDealerBlock[] }
interface DealerValueSchemeBlock { schemeId: string; schemeName: string; mode: "INDIVIDUAL" | "COMBINED"; requiredValue: number; achievedValue: number; remainingValue: number; itemsCompleted: number; itemsTotal: number; progress: number | null; products: ValueLine[] }
interface DealerValueRow { dealerId: string; dealerName: string; town: string | null; salesOfficerName: string; state: string | null; schemeCount: number; requiredValue: number; achievedValue: number; remainingValue: number; progress: number | null; schemes: DealerValueSchemeBlock[] }
interface SchemeValueList { rows: SchemeValueRow[] }
interface DealerValueList { rows: DealerValueRow[] }

// Multiple Options (Phase 10) — mirror the follow-up service option shapes.
type OptionAchType = "QUANTITY_BASED" | "VALUE_BASED";
interface OptionContribLine { productId: string; productName: string; achievedQty: number; achievedValue: number }
interface OptionDealerBlock { dealerId: string; dealerName: string; town: string | null; salesOfficerName: string; optionId: string | null; optionLabel: string | null; achievementType: OptionAchType; target: number; achieved: number; remaining: number; completed: boolean; progress: number | null; contributions: OptionContribLine[] }
interface OptionGroupBlock { optionId: string | null; optionLabel: string | null; target: number; dealerCount: number; completedCount: number; dealers: OptionDealerBlock[] }
interface SchemeOptionRow { schemeId: string; schemeName: string; achievementType: OptionAchType; dealerCount: number; optionCount: number; completedCount: number; groups: OptionGroupBlock[] }
interface DealerOptionSchemeBlock { schemeId: string; schemeName: string; achievementType: OptionAchType; optionId: string | null; optionLabel: string | null; target: number; achieved: number; remaining: number; completed: boolean; progress: number | null; contributions: OptionContribLine[] }
interface DealerOptionRow { dealerId: string; dealerName: string; town: string | null; salesOfficerName: string; state: string | null; schemeCount: number; completedCount: number; schemes: DealerOptionSchemeBlock[] }
interface SchemeOptionList { rows: SchemeOptionRow[] }
interface DealerOptionList { rows: DealerOptionRow[] }

// Multiple Options schemes are monitored INSIDE Product Based (Quantity Based options) and Value Based
// (Value Based options) — each option renders as a virtual "Scheme [Label]" row. There is no separate tab.
type FollowUpMode = "installments" | "product" | "value";

// Quantities: show whole numbers plainly, fractions up to 3 dp with no trailing zeros (no forced decimals).
const qtyFmt = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 3 });
const formatQty = (n: number) => qtyFmt.format(n);
// Progress as a whole-number percent, capped at 100% for display (achievement can exceed required).
const progressCell = (p: number | null) => (p == null ? "—" : `${Math.min(100, Math.round(p * 100))}%`);
const completionCell = (done: number, total: number) => `${done} / ${total}`;

/* --------------------------------- Presentation helpers --------------------------------- */

type FollowUpTab = "scheme" | "dealer";

const TABS: { value: FollowUpTab; label: string }[] = [
  { value: "scheme", label: "Scheme Follow-up" },
  { value: "dealer", label: "Dealer Follow-up" },
];

// Business-week day ranges, matching the app's single definition (BUSINESS_WEEK_COUNT = 4).
const WEEK_OPTIONS = [
  { value: "all", label: "All weeks" },
  { value: "1", label: "Week 1 (1–7)" },
  { value: "2", label: "Week 2 (8–14)" },
  { value: "3", label: "Week 3 (15–22)" },
  { value: "4", label: "Week 4 (23–end)" },
];

const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
/** "2026-08" → "August 2026" — deterministic, and identical to the server's month label. */
const monthLabelOf = (key: string) => `${MONTH_NAMES[Number(key.slice(5, 7)) - 1]} ${key.slice(0, 4)}`;
const currentMonthKey = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; };

/** Period figures are null for All months / All weeks — never shown as a misleading zero. */
const cell = (n: number | null) => (n == null ? "—" : formatCurrency(n));
const pctCell = (p: number | null) => (p == null ? "—" : `${(p * 100).toFixed(1)}%`);

// Same status vocabulary as the Enrolled Scheme view (position statuses + installment statuses).
const STATUS_VARIANT: Record<string, "secondary" | "success" | "destructive" | "muted" | "default"> = {
  Enrolled: "secondary", "Installment Pending": "secondary", "Installment Received": "default", Completed: "success", Overdue: "destructive",
  PENDING: "secondary", RECEIVED: "success", OVERDUE: "destructive",
};
const StatusBadge = ({ s }: { s: string }) => (
  <Badge variant={STATUS_VARIANT[s] ?? "muted"}>{s === "PENDING" ? "Pending" : s === "RECEIVED" ? "Received" : s === "OVERDUE" ? "Overdue" : s}</Badge>
);

const MONEY_COLS = 11;

/** The eleven money/status columns shared by all four follow-up tables. */
function MoneyHeads({ period }: { period: Period | null }) {
  const monthDue = period && period.month !== "all" ? `Due (${period.monthLabel})` : "Month Due";
  const weekDue = period?.weekLabel ? `${period.weekLabel} Due` : "Week Due";
  return (
    <>
      <TableHead className="text-right">Scheme Amount</TableHead>
      <TableHead className="text-right">Booking</TableHead>
      <TableHead className="text-right">Total Due</TableHead>
      <TableHead className="text-right">Total Paid</TableHead>
      <TableHead className="text-right">Pending</TableHead>
      <TableHead className="text-right">Pending %</TableHead>
      <TableHead className="text-right">{monthDue}</TableHead>
      <TableHead className="text-right">Month Actual</TableHead>
      <TableHead className="text-right">{weekDue}</TableHead>
      <TableHead className="text-right">Week Actual</TableHead>
      {/* Phase 6: Status replaced by Scheme Installments = fully-paid / total (Phase 4 full-payment rule). */}
      <TableHead className="text-right"><L k="scheme_planning.col.scheme_installments" /></TableHead>
    </>
  );
}

/** Paid / Total installments, where Paid counts only fully-paid (received >= planned) installments. */
const InstallmentsCell = ({ f }: { f: Figures }) => (
  <TableCell className="text-right tabular-nums font-medium">
    <span className={cn(f.installmentsFullyPaid >= f.installmentsTotal && f.installmentsTotal > 0 ? "text-emerald-600" : f.installmentsFullyPaid > 0 && "text-amber-600")}>
      {f.installmentsFullyPaid} / {f.installmentsTotal}
    </span>
  </TableCell>
);

function MoneyCells({ f }: { f: Figures; hideStatus?: boolean }) {
  return (
    <>
      <TableCell className="text-right tabular-nums">{formatCurrency(f.schemeAmount)}</TableCell>
      <TableCell className="text-right tabular-nums">{f.bookingAmount > 0 ? formatCurrency(f.bookingAmount) : "—"}</TableCell>
      <TableCell className="text-right tabular-nums">{formatCurrency(f.totalDue)}</TableCell>
      <TableCell className="text-right tabular-nums">{formatCurrency(f.totalPaid)}</TableCell>
      <TableCell className={cn("text-right font-medium tabular-nums", f.pending > 0 && "text-destructive")}>{formatCurrency(f.pending)}</TableCell>
      <TableCell className="text-right tabular-nums">{pctCell(f.pendingPct)}</TableCell>
      <TableCell className="text-right tabular-nums">{cell(f.monthDue)}</TableCell>
      <TableCell className="text-right tabular-nums">{cell(f.monthActual)}</TableCell>
      <TableCell className="text-right tabular-nums">{cell(f.weekDue)}</TableCell>
      <TableCell className="text-right tabular-nums">{cell(f.weekActual)}</TableCell>
      <InstallmentsCell f={f} />
    </>
  );
}

const SkeletonRow = ({ cols }: { cols: number }) => <TableRow><TableCell colSpan={cols}><Skeleton className="h-6 w-full" /></TableCell></TableRow>;
const EmptyRow = ({ cols, text }: { cols: number; text: string }) => <TableRow><TableCell colSpan={cols} className="py-10 text-center text-muted-foreground">{text}</TableCell></TableRow>;

/* --------------------------------- WhatsApp / copy sharing --------------------------------- */

/**
 * wa.me deep link for a plain-text statement — no WhatsApp API, no server-side messaging: the browser
 * hands the pre-filled message to WhatsApp and the user sends it. Dealers are stored as bare 10-digit
 * mobiles, so those are prefixed with 91; anything else is passed through as its digits. Returns null when
 * there is no usable number — the Copy fallback covers that case.
 */
function waLink(mobile: string | null, text: string): string | null {
  const digits = (mobile ?? "").replace(/\D/g, "");
  const num = digits.length === 10 ? `91${digits}` : digits.length === 11 && digits.startsWith("0") ? `91${digits.slice(1)}` : digits;
  if (num.length < 10) return null;
  return `https://wa.me/${num}?text=${encodeURIComponent(text)}`;
}

/** Plain-text payment statement — it only restates the figures already shown on screen. */
function paymentStatement(
  name: string,
  place: string | null,
  period: Period | null,
  f: Figures,
  schemes: { schemeName: string; totalDue: number; totalPaid: number; pending: number }[],
): string {
  const out: string[] = ["Scheme Payment Follow-up", `Dealer: ${name}${place ? ` (${place})` : ""}`];
  if (period) out.push(`Position as at: ${formatDate(period.snapshotDate)}`);
  out.push("", `Total Due: ${formatCurrency(f.totalDue)}`, `Amount Received: ${formatCurrency(f.totalPaid)}`);
  if (f.bookingAmount > 0) out.push(`(includes booking amount ${formatCurrency(f.bookingAmount)})`);
  out.push(`Pending: ${formatCurrency(f.pending)}`);
  if (f.nextDueDate) out.push(`Next installment due: ${formatDate(f.nextDueDate)}`);
  if (schemes.length > 0) {
    out.push("", "Scheme-wise:");
    for (const s of schemes) out.push(`- ${s.schemeName}: due ${formatCurrency(s.totalDue)}, received ${formatCurrency(s.totalPaid)}, pending ${formatCurrency(s.pending)}`);
  }
  out.push("", f.pending > 0 ? "Kindly arrange the pending payment." : "No pending amount as on this date. Thank you.");
  return out.join("\n");
}

interface ShareTarget { title: string; mobile: string | null; text: string }

/**
 * Share sheet — shows the exact message, then either opens WhatsApp (wa.me deep link) or copies it.
 * Purely client-side; sharing changes no data.
 */
function ShareDialog({ target, onClose }: { target: ShareTarget; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const link = waLink(target.mobile, target.text);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(target.text);
      setCopied(true);
    } catch {
      setCopied(false); // clipboard blocked — the text area below stays selectable as the fallback
    }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader><DialogTitle>Share payment statement — {target.title}</DialogTitle></DialogHeader>
        <div className="space-y-2">
          <Label>Message</Label>
          <Textarea readOnly value={target.text} rows={12} className="font-mono text-xs" onFocus={(e) => e.currentTarget.select()} />
          <p className="text-xs text-muted-foreground">
            {link
              ? "Opens WhatsApp with this message ready to send — nothing is sent automatically."
              : "This dealer has no mobile number on record, so WhatsApp cannot be opened. Copy the message instead."}
          </p>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={copy}><Copy className="h-4 w-4" /> {copied ? "Copied" : "Copy summary"}</Button>
          {link ? (
            <Button asChild><a href={link} target="_blank" rel="noreferrer"><MessageCircle className="h-4 w-4" /> Open WhatsApp</a></Button>
          ) : (
            <Button disabled><MessageCircle className="h-4 w-4" /> Open WhatsApp</Button>
          )}
          <Button variant="ghost" onClick={onClose}>Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const ShareButton = ({ onClick }: { onClick: () => void }) => (
  <Button size="sm" variant="ghost" onClick={onClick} title="Share payment statement on WhatsApp"><MessageCircle className="h-4 w-4" /> Share</Button>
);

/* --------------------------------- Page shell + role entry points --------------------------------- */

/**
 * RM/Admin entry to the Scheme Planning sections — the manager counterpart of the SO's
 * `SchemePlanModeLinks`, and role-shaped because the two roles do not have the same sections:
 *
 *   Super Admin      → [Create Plan] [View Plan] [Follow-up Plans]   (mirrors the Sales Officer's three-way
 *                       structure: Create Plan is the reused Scheme Master, View Plan is the org-wide
 *                       Scheme-wise / Dealer-wise / Enrolled Scheme workspace)
 *   Regional Manager → [Scheme Planning] [Follow-up Plans]           (unchanged — an RM has no Scheme Master
 *                       authority, so there is no Create Plan section to link to)
 *
 * `active="planning"` is the first item in both bars, so the RM bar renders exactly as it always has.
 */
export function SchemeManagerModeLinks({ active, role }: { active: "planning" | "view" | "followup" | "monitor"; role: Role }) {
  // Both manager roles now use the four-section bar. RM gained Create Plan / View Plans (the SO-style
  // planning workflow) alongside the existing Review (a flip inside View Plans) and Follow-up.
  const items: { key: "planning" | "view" | "followup" | "monitor"; href: string; labelKey: LabelKey }[] = [
    { key: "planning", href: "/planning/scheme", labelKey: "scheme_planning.nav.create_plan" },
    { key: "view", href: "/planning/scheme/plans", labelKey: "scheme_planning.nav.view_plan" },
    { key: "followup", href: "/planning/scheme/follow-up", labelKey: "scheme_planning.nav.follow_up" },
    // "Follow Up" — the NEW monitoring hub (Conversion / Billing / Payment), separate from "Follow-up Plans".
    { key: "monitor", href: "/planning/scheme/follow-up-monitor", labelKey: "scheme_planning.nav.follow_up_monitor" },
  ];
  void role;
  return (
    <div className="inline-flex rounded-md border bg-background p-0.5 text-sm">
      {items.map((i) => (
        <Link
          key={i.key}
          href={i.href}
          className={cn("rounded px-3 py-1.5 font-medium", active === i.key ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground")}
        >
          <L k={i.labelKey} />
        </Link>
      ))}
    </div>
  );
}

/** Follow-up Plans page — role-aware only in its navigation; the data itself is scoped server-side. */
export function SchemeFollowUpPage({ role }: { role: Role }) {
  const isOfficer = role === Role.SALES_OFFICER;
  const isManager = role === Role.REGIONAL_MANAGER;
  // RM Follow-up scope: My Schemes (own) / Team Schemes (one Sales Officer). Admin/SO have no selector.
  const [scope, setScope] = useViewState<"self" | "team">("scheme-follow-up-view.scope", "self");
  const [officerId, setOfficerId] = useViewState("scheme-follow-up-view.officerId", "");
  const myLbl = useLabel("scheme_planning.view.my_schemes");
  const teamLbl = useLabel("scheme_planning.view.team_schemes");
  const { data: officers = [] } = useQuery<{ id: string; name: string }[]>({
    queryKey: ["scheme-team-officers"], queryFn: () => api.get("/api/schemes/team-officers"), enabled: isManager,
  });
  const effOfficer = isManager ? (scope === "team" ? officerId : undefined) : undefined;
  return (
    <div className="space-y-5">
      <PageHeader
        crumbs={
          isOfficer
            ? [{ label: "Planning" }, { label: "Create/View Plans", href: "/planning/create" }, { label: "Scheme Planning" }, { label: "Follow-up Plans" }]
            : [{ label: "Planning" }, { label: "Scheme Planning", href: "/planning/scheme" }, { label: "Follow-up Plans" }]
        }
        title="Follow-up Plans"
        subtitle="Recovery position on enrolled schemes — due, received and pending. Read-only: nothing is created or changed here."
      />

      {/* Level 1 — SO: Create New Plan | View Plans | Follow-up Plans. Admin/RM: Create Plan | View Plan | Follow-up Plans. */}
      {isOfficer ? <SchemePlanModeLinks mode="followup" /> : <SchemeManagerModeLinks active="followup" role={role} />}

      {isManager && (
        <div className="space-y-1.5 rounded-lg border bg-muted/20 p-3">
          <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground"><L k="scheme_planning.section.scope" /></div>
          <div className="flex flex-wrap items-center gap-3">
            <PillNav value={scope} onChange={(v) => { setScope(v); setOfficerId(""); }} items={[{ value: "self", label: myLbl }, { value: "team", label: teamLbl }]} />
            {scope === "team" && (
              <NativeSelect className="w-56" placeholder="Select a Sales Officer…" value={officerId} onChange={(e) => setOfficerId(e.target.value)} options={officers.map((o) => ({ value: o.id, label: o.name }))} />
            )}
          </div>
          {scope === "team" && officers.length === 0 && <p className="text-xs text-muted-foreground"><L k="scheme_planning.state.no_team_officers" /></p>}
        </div>
      )}

      {isManager && scope === "team" && !officerId ? (
        <div className="rounded-lg border bg-background py-10 text-center text-muted-foreground">Select a Sales Officer to view their follow-up.</div>
      ) : (
        <FollowUpWorkspace key={effOfficer ?? "self"} officerId={effOfficer} />
      )}
    </div>
  );
}

/* --------------------------------- Workspace (filters + tables) --------------------------------- */

function FollowUpWorkspace({ officerId }: { officerId?: string } = {}) {
  const [tab, setTab] = useViewState<FollowUpTab>(`scheme-follow-up-view.tab.${officerId ?? "self"}`, "scheme", "step");
  const [mode, setMode] = useViewState<FollowUpMode>(`scheme-follow-up-view.mode.${officerId ?? "self"}`, "installments"); // Installments is the default sub-view
  const [month, setMonth] = useViewState<string>(`scheme-follow-up-view.month.${officerId ?? "self"}`, currentMonthKey); // default: the current month's snapshot
  const [week, setWeek] = useViewState<string>(`scheme-follow-up-view.week.${officerId ?? "self"}`, "all");
  const [drillDealer, setDrillDealer] = useState<string | null>(null);
  const [share, setShare] = useState<ShareTarget | null>(null);

  const instLbl = useLabel("scheme_planning.view.installments");
  const prodLbl = useLabel("scheme_planning.view.product_based");
  const valLbl = useLabel("scheme_planning.view.value_based");
  const MODES: { value: FollowUpMode; label: string }[] = [
    { value: "installments", label: instLbl },
    { value: "product", label: prodLbl },
    { value: "value", label: valLbl },
  ];

  const officerParam = officerId ? `&officerId=${encodeURIComponent(officerId)}` : "";
  const params = `month=${encodeURIComponent(month)}&week=${encodeURIComponent(week)}${officerParam}`;
  const achParams = officerId ? `officerId=${encodeURIComponent(officerId)}` : "";
  const officerKey = officerId ?? "all";
  const dealers = useQuery<DealerList>({
    queryKey: ["scheme-follow-up", "dealers", month, week, officerKey],
    queryFn: () => api.get(`/api/scheme-follow-up/dealers?${params}`),
    enabled: tab === "dealer" && mode === "installments",
  });
  const schemes = useQuery<SchemeList>({
    queryKey: ["scheme-follow-up", "schemes", month, week, officerKey],
    queryFn: () => api.get(`/api/scheme-follow-up/schemes?${params}`),
    enabled: tab === "scheme" && mode === "installments",
  });
  // Achievement queries (Product/Value) — independent of the month/week snapshot (achievement is cumulative).
  const schemeProduct = useQuery<SchemeProductList>({
    queryKey: ["scheme-follow-up", "product", "scheme", officerKey],
    queryFn: () => api.get(`/api/scheme-follow-up/product?view=scheme&${achParams}`),
    enabled: tab === "scheme" && mode === "product",
  });
  const dealerProduct = useQuery<DealerProductList>({
    queryKey: ["scheme-follow-up", "product", "dealer", officerKey],
    queryFn: () => api.get(`/api/scheme-follow-up/product?view=dealer&${achParams}`),
    enabled: tab === "dealer" && mode === "product",
  });
  const schemeValue = useQuery<SchemeValueList>({
    queryKey: ["scheme-follow-up", "value", "scheme", officerKey],
    queryFn: () => api.get(`/api/scheme-follow-up/value?view=scheme&${achParams}`),
    enabled: tab === "scheme" && mode === "value",
  });
  const dealerValue = useQuery<DealerValueList>({
    queryKey: ["scheme-follow-up", "value", "dealer", officerKey],
    queryFn: () => api.get(`/api/scheme-follow-up/value?view=dealer&${achParams}`),
    enabled: tab === "dealer" && mode === "value",
  });
  // Multiple Options data feeds BOTH achievement tabs (Quantity Based → Product, Value Based → Value),
  // rendered as virtual "Scheme [Label]" rows beneath the Fixed rows. Fetched whenever an achievement tab is open.
  const isAchievement = mode === "product" || mode === "value";
  const schemeOption = useQuery<SchemeOptionList>({
    queryKey: ["scheme-follow-up", "option", "scheme", officerKey],
    queryFn: () => api.get(`/api/scheme-follow-up/option?view=scheme&${achParams}`),
    enabled: tab === "scheme" && isAchievement,
  });
  const dealerOption = useQuery<DealerOptionList>({
    queryKey: ["scheme-follow-up", "option", "dealer", officerKey],
    queryFn: () => api.get(`/api/scheme-follow-up/option?view=dealer&${achParams}`),
    enabled: tab === "dealer" && isAchievement,
  });

  const meta: DealerList | SchemeList | undefined = tab === "dealer" ? dealers.data : schemes.data;
  const period = meta?.period ?? null;
  const activeQuery = mode === "installments" ? (tab === "dealer" ? dealers : schemes)
    : mode === "product" ? (tab === "dealer" ? dealerProduct : schemeProduct)
    : (tab === "dealer" ? dealerValue : schemeValue);
  const optionQuery = tab === "dealer" ? dealerOption : schemeOption;
  const isLoading = activeQuery.isLoading || (isAchievement && optionQuery.isLoading);
  const error = (activeQuery.error ?? (isAchievement ? optionQuery.error : null)) as Error | null;

  const monthOptions = useMemo(() => {
    const fromServer = meta?.months ?? [];
    const base = fromServer.length ? fromServer : [{ value: currentMonthKey(), label: monthLabelOf(currentMonthKey()) }];
    // Keep the current selection selectable even if it has no activity of its own.
    const withSelected = base.some((m) => m.value === month) || month === "all" ? base : [{ value: month, label: monthLabelOf(month) }, ...base];
    return [{ value: "all", label: "All months" }, ...withSelected];
  }, [meta, month]);

  const onMonth = (v: string) => { setMonth(v); if (v === "all") setWeek("all"); }; // a week only means something inside a month
  const canExport = useCanExport(); // administrators only
  const exportHref = `/api/scheme-follow-up/export?view=${tab}&${params}`;

  return (
    <div className="space-y-5">
      {/* Level 2 — Scheme Follow-up | Dealer Follow-up, plus the snapshot filters. */}
      <div className="space-y-2 rounded-lg border bg-muted/20 p-3">
        <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground"><L k="scheme_planning.section.view" /></div>
        <div className="flex flex-wrap items-center gap-3">
          <PillNav value={tab} onChange={setTab} items={TABS} />
          {/* Sub-view: Installments (default) | Product Based | Value Based — same pattern for both tabs. */}
          <PillNav value={mode} onChange={setMode} items={MODES} />
        </div>
        {/* Month/Week snapshot + Excel export apply to the Installments view only; achievement is cumulative. */}
        {mode === "installments" && (
          <div className="flex flex-wrap items-end gap-3 pt-1">
            <div className="space-y-1.5">
              <Label htmlFor="fu-month">Month</Label>
              <NativeSelect id="fu-month" className="w-44" options={monthOptions} value={month} onChange={(e) => onMonth(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="fu-week">Week</Label>
              <NativeSelect id="fu-week" className="w-40" options={WEEK_OPTIONS} value={week} disabled={month === "all"} onChange={(e) => setWeek(e.target.value)} />
            </div>
            {period && (
              <p className="pb-1.5 text-xs text-muted-foreground">
                Position as at <span className="font-medium">{formatDate(period.snapshotDate)}</span>
                {period.weekFrom && period.weekTo && <> · {period.weekLabel}: {formatDate(period.weekFrom)} – {formatDate(period.weekTo)}</>}
                <br />
                Total Due is cumulative up to {formatDate(period.dueCutoff)}; Month/Week columns show that period only.
              </p>
            )}
            {canExport && (
              <div className="ml-auto pb-1">
                <Button asChild variant="outline" size="sm">
                  <a href={exportHref}><Download className="h-4 w-4" /> Export to Excel</a>
                </Button>
              </div>
            )}
          </div>
        )}
      </div>

      {error && <p className="text-sm text-destructive">{error.message}</p>}

      {mode === "installments" ? (
        tab === "dealer" ? (
          <DealerCollapsibleView data={dealers.data} period={period} isLoading={isLoading} onOpen={setDrillDealer} onShare={setShare} />
        ) : (
          <SchemeCollapsibleView data={schemes.data} period={period} isLoading={isLoading} onOpen={setDrillDealer} onShare={setShare} />
        )
      ) : mode === "product" ? (
        // Product Based = Fixed PRODUCT_BASED schemes + Multiple Options (Quantity Based) as virtual rows.
        tab === "dealer" ? (
          <>
            <DealerProductView data={dealerProduct.data} isLoading={dealerProduct.isLoading} hideEmpty />
            <DealerOptionView data={dealerOption.data} type="QUANTITY_BASED" />
            <AchievementEmpty show={!isLoading && (dealerProduct.data?.rows.length ?? 0) === 0 && dealerOptionCount(dealerOption.data, "QUANTITY_BASED") === 0} text="No Product Based schemes to follow up." />
          </>
        ) : (
          <>
            <SchemeProductView data={schemeProduct.data} isLoading={schemeProduct.isLoading} hideEmpty />
            <SchemeOptionView data={schemeOption.data} type="QUANTITY_BASED" />
            <AchievementEmpty show={!isLoading && (schemeProduct.data?.rows.length ?? 0) === 0 && schemeOptionCount(schemeOption.data, "QUANTITY_BASED") === 0} text="No Product Based schemes to follow up." />
          </>
        )
      ) : (
        // Value Based = Fixed VALUE_BASED schemes + Multiple Options (Value Based) as virtual rows.
        tab === "dealer" ? (
          <>
            <DealerValueView data={dealerValue.data} isLoading={dealerValue.isLoading} hideEmpty />
            <DealerOptionView data={dealerOption.data} type="VALUE_BASED" />
            <AchievementEmpty show={!isLoading && (dealerValue.data?.rows.length ?? 0) === 0 && dealerOptionCount(dealerOption.data, "VALUE_BASED") === 0} text="No Value Based schemes to follow up." />
          </>
        ) : (
          <>
            <SchemeValueView data={schemeValue.data} isLoading={schemeValue.isLoading} hideEmpty />
            <SchemeOptionView data={schemeOption.data} type="VALUE_BASED" />
            <AchievementEmpty show={!isLoading && (schemeValue.data?.rows.length ?? 0) === 0 && schemeOptionCount(schemeOption.data, "VALUE_BASED") === 0} text="No Value Based schemes to follow up." />
          </>
        )
      )}

      {drillDealer && <DealerDetailDialog dealerId={drillDealer} month={month} week={week} onClose={() => setDrillDealer(null)} onShare={setShare} />}
      {share && <ShareDialog target={share} onClose={() => setShare(null)} />}
    </div>
  );
}

const dealerShareTarget = (r: DealerRow, period: Period | null): ShareTarget => ({
  title: r.dealerName,
  mobile: r.mobile,
  text: paymentStatement(r.dealerName, r.town, period, r, r.schemes.map((s) => ({ schemeName: s.schemeName, totalDue: s.totalDue, totalPaid: s.totalPaid, pending: s.pending }))),
});

/* --------------------------------- Dealer Follow-up --------------------------------- */

/**
 * Dealer parent row → the dealer's schemes nested, using the app's one collapsible pattern.
 * One row per enrolled dealer. Fully settled dealers stay listed; pending-first ordering is the server's.
 */
function DealerCollapsibleView({ data, period, isLoading, onOpen, onShare }: {
  data: DealerList | undefined; period: Period | null; isLoading: boolean;
  onOpen: (dealerId: string) => void; onShare: (t: ShareTarget) => void;
}) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const toggle = (id: string) => setExpanded((prev) => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const COLS = 1 + 3 + MONEY_COLS + 1;
  return (
    <div className={schemeTable.outer}>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="w-8" />
            <TableHead>Dealer</TableHead>
            <TableHead>Sales Officer</TableHead>
            <TableHead className="text-right">Schemes</TableHead>
            <MoneyHeads period={period} />
            <TableHead className="text-right">Share</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {isLoading || !data ? (
            <SkeletonRow cols={COLS} />
          ) : data.rows.length === 0 ? (
            <EmptyRow cols={COLS} text="No enrolled dealers to follow up." />
          ) : (
            data.rows.map((r) => {
              const open = expanded.has(r.dealerId);
              return (
                <DealerRowGroup data-dealer-id={r.dealerId} key={r.dealerId}>
                  <TableRow data-dealer-id={r.dealerId} className={cn("cursor-pointer", schemeTable.parentRow, open && schemeTable.parentRowOpen)} onClick={() => toggle(r.dealerId)}>
                    <TableCell>{open ? <ChevronDown className="h-4 w-4 text-primary" /> : <ChevronRight className="h-4 w-4" />}</TableCell>
                    <TableCell className="font-semibold"><DealerName id={r.dealerId} name={r.dealerName} />{r.town && <span className="ml-2 text-xs font-normal text-muted-foreground">{r.town}</span>}</TableCell>
                    <TableCell>{r.salesOfficerName}</TableCell>
                    <TableCell className="text-right">{r.schemeCount}</TableCell>
                    <MoneyCells f={r} />
                    <TableCell className="text-right" onClick={(e) => e.stopPropagation()}>
                      <ShareButton onClick={() => onShare(dealerShareTarget(r, period))} />
                    </TableCell>
                  </TableRow>
                  {open && (
                    <TableRow>
                      <TableCell colSpan={COLS} className={schemeTable.nestedCell}>
                        <div className={schemeTable.nestedInset}>
                          <div className={schemeTable.nestedShell}>
                            <Table>
                              <TableHeader>
                                <TableRow>
                                  <TableHead>Scheme</TableHead>
                                  <TableHead className="text-right">Schemes Enrolled</TableHead>
                                  <MoneyHeads period={period} />
                                  <TableHead className="text-right">Details</TableHead>
                                </TableRow>
                              </TableHeader>
                              <TableBody>
                                {r.schemes.map((s) => (
                                  <TableRow key={s.planId}>
                                    <TableCell className="font-medium">{s.schemeName}</TableCell>
                                    <TableCell className="text-right">{s.instanceCount}</TableCell>
                                    <MoneyCells f={s} />
                                    <TableCell className="text-right">
                                      <Button size="sm" variant="ghost" onClick={() => onOpen(r.dealerId)}>Open</Button>
                                    </TableCell>
                                  </TableRow>
                                ))}
                              </TableBody>
                            </Table>
                          </div>
                        </div>
                      </TableCell>
                    </TableRow>
                  )}
                </DealerRowGroup>
              );
            })
          )}
        </TableBody>
      </Table>
    </div>
  );
}

/* --------------------------------- Scheme Follow-up --------------------------------- */

/**
 * Scheme parent row → the scheme's enrolled dealers nested, with per-dealer share and drill-down.
 * One row per scheme — the same snapshot maths rolled up across the scheme's enrolled dealers.
 */
function SchemeCollapsibleView({ data, period, isLoading, onOpen, onShare }: {
  data: SchemeList | undefined; period: Period | null; isLoading: boolean;
  onOpen: (dealerId: string) => void; onShare: (t: ShareTarget) => void;
}) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const toggle = (id: string) => setExpanded((prev) => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const COLS = 1 + 2 + MONEY_COLS;
  return (
    <div className={schemeTable.outer}>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="w-8" />
            <TableHead>Scheme</TableHead>
            <TableHead className="text-right">Enrolled Dealers</TableHead>
            <MoneyHeads period={period} />
          </TableRow>
        </TableHeader>
        <TableBody>
          {isLoading || !data ? (
            <SkeletonRow cols={COLS} />
          ) : data.rows.length === 0 ? (
            <EmptyRow cols={COLS} text="No enrolled schemes to follow up." />
          ) : (
            data.rows.map((r) => {
              const open = expanded.has(r.schemeId);
              return (
                <Fragment key={r.schemeId}>
                  <TableRow className={cn("cursor-pointer", schemeTable.parentRow, open && schemeTable.parentRowOpen)} onClick={() => toggle(r.schemeId)}>
                    <TableCell>{open ? <ChevronDown className="h-4 w-4 text-primary" /> : <ChevronRight className="h-4 w-4" />}</TableCell>
                    <TableCell className="font-semibold">{r.schemeName}</TableCell>
                    <TableCell className="text-right">{r.dealerCount}</TableCell>
                    <MoneyCells f={r} />
                  </TableRow>
                  {open && (
                    <TableRow>
                      <TableCell colSpan={COLS} className={schemeTable.nestedCell}>
                        <div className={schemeTable.nestedInset}>
                          <div className={schemeTable.nestedShell}>
                            <Table>
                              <TableHeader>
                                <TableRow>
                                  <TableHead>Dealer</TableHead>
                                  <TableHead>Town</TableHead>
                                  <TableHead>Sales Officer</TableHead>
                                  <MoneyHeads period={period} />
                                  <TableHead className="text-right">Share</TableHead>
                                </TableRow>
                              </TableHeader>
                              <TableBody>
                                {r.dealers.map((d) => (
                                  <TableRow data-dealer-id={d.dealerId} key={d.planId}>
                                    <TableCell className="font-medium">
                                      <button type="button" className="text-left text-primary hover:underline" onClick={() => onOpen(d.dealerId)}><DealerName id={d.dealerId} name={d.dealerName} /></button>
                                    </TableCell>
                                    <TableCell>{d.town ?? "—"}</TableCell>
                                    <TableCell>{d.salesOfficerName}</TableCell>
                                    <MoneyCells f={d} />
                                    <TableCell className="text-right">
                                      <ShareButton
                                        onClick={() => onShare({
                                          title: d.dealerName,
                                          mobile: d.mobile,
                                          text: paymentStatement(d.dealerName, d.town, period, d, [{ schemeName: r.schemeName, totalDue: d.totalDue, totalPaid: d.totalPaid, pending: d.pending }]),
                                        })}
                                      />
                                    </TableCell>
                                  </TableRow>
                                ))}
                              </TableBody>
                            </Table>
                          </div>
                        </div>
                      </TableCell>
                    </TableRow>
                  )}
                </Fragment>
              );
            })
          )}
        </TableBody>
      </Table>
    </div>
  );
}

/* ============================================================================================
 * ACHIEVEMENT VIEWS (Phase 6) — Product Based + Value Based, collapsible like the installment views.
 * Every number is served by the Phase 4 engine; these components only present it (no recomputation).
 * ============================================================================================ */

const useExpanded = () => {
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const toggle = (id: string) => setExpanded((prev) => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  return { expanded, toggle };
};

const Chevron = ({ open }: { open: boolean }) => (open ? <ChevronDown className="h-4 w-4 text-primary" /> : <ChevronRight className="h-4 w-4" />);

/** Small per-product breakdown table used inside an expanded dealer/scheme block (Product Based). */
function ProductLines({ products }: { products: ProductLine[] }) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead><L k="scheme_planning.col.products" /></TableHead>
          <TableHead className="text-right"><L k="scheme_planning.col.required_qty" /></TableHead>
          <TableHead className="text-right"><L k="scheme_planning.col.sale_qty" /></TableHead>
          <TableHead className="text-right"><L k="scheme_planning.col.remaining_qty" /></TableHead>
          <TableHead className="text-right"><L k="scheme_planning.col.completion" /></TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {products.map((p) => (
          <TableRow key={p.productId}>
            <TableCell className="font-medium">{p.productName}</TableCell>
            <TableCell className="text-right tabular-nums">{formatQty(p.requiredQty)}</TableCell>
            <TableCell className="text-right tabular-nums">{formatQty(p.achievedQty)}</TableCell>
            <TableCell className={cn("text-right tabular-nums", p.remainingQty > 0 && "text-destructive")}>{formatQty(p.remainingQty)}</TableCell>
            <TableCell className="text-right"><Badge variant={p.completed ? "success" : "muted"}>{p.completed ? "Complete" : formatQty(p.achievedQty) + " / " + formatQty(p.requiredQty)}</Badge></TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

/** Small per-product breakdown table used inside an expanded dealer/scheme block (Value Based). */
function ValueLines({ products, combined }: { products: ValueLine[]; combined: boolean }) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead><L k="scheme_planning.col.products" /></TableHead>
          {!combined && <TableHead className="text-right"><L k="scheme_planning.col.required_value" /></TableHead>}
          <TableHead className="text-right"><L k="scheme_planning.col.achieved_value" /></TableHead>
          {!combined && <TableHead className="text-right"><L k="scheme_planning.col.remaining_value" /></TableHead>}
          {!combined && <TableHead className="text-right"><L k="scheme_planning.col.completion" /></TableHead>}
        </TableRow>
      </TableHeader>
      <TableBody>
        {products.map((p) => (
          <TableRow key={p.productId}>
            <TableCell className="font-medium">{p.productName}</TableCell>
            {!combined && <TableCell className="text-right tabular-nums">{formatCurrency(p.requiredValue)}</TableCell>}
            <TableCell className="text-right tabular-nums">{formatCurrency(p.achievedValue)}</TableCell>
            {!combined && <TableCell className={cn("text-right tabular-nums", p.remainingValue > 0 && "text-destructive")}>{formatCurrency(p.remainingValue)}</TableCell>}
            {!combined && <TableCell className="text-right"><Badge variant={p.completed ? "success" : "muted"}>{p.completed ? "Complete" : "Pending"}</Badge></TableCell>}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

/* --------------------------------- Scheme → Product Based --------------------------------- */

function SchemeProductView({ data, isLoading, hideEmpty }: { data: SchemeProductList | undefined; isLoading: boolean; hideEmpty?: boolean }) {
  const { expanded, toggle } = useExpanded();
  const COLS = 9;
  // When rendered alongside Multiple-Options rows, let the parent own the combined empty state.
  if (hideEmpty && !isLoading && data && data.rows.length === 0) return null;
  return (
    <div className={schemeTable.outer}>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="w-8" />
            <TableHead>Scheme</TableHead>
            <TableHead className="text-right"><L k="scheme_planning.col.dealers" /></TableHead>
            <TableHead className="text-right"><L k="scheme_planning.col.products" /></TableHead>
            <TableHead className="text-right"><L k="scheme_planning.col.required_qty" /></TableHead>
            <TableHead className="text-right"><L k="scheme_planning.col.sale_qty" /></TableHead>
            <TableHead className="text-right"><L k="scheme_planning.col.products_completed" /></TableHead>
            <TableHead className="text-right"><L k="scheme_planning.col.remaining_qty" /></TableHead>
            <TableHead className="text-right"><L k="scheme_planning.col.progress" /></TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {isLoading || !data ? <SkeletonRow cols={COLS} /> : data.rows.length === 0 ? <EmptyRow cols={COLS} text="No Product Based schemes to follow up." /> : data.rows.map((r) => {
            const open = expanded.has(r.schemeId);
            return (
              <Fragment key={r.schemeId}>
                <TableRow className={cn("cursor-pointer", schemeTable.parentRow, open && schemeTable.parentRowOpen)} onClick={() => toggle(r.schemeId)}>
                  <TableCell><Chevron open={open} /></TableCell>
                  <TableCell className="font-semibold">{r.schemeName}</TableCell>
                  <TableCell className="text-right">{r.dealerCount}</TableCell>
                  <TableCell className="text-right">{r.productCount}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatQty(r.requiredQty)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatQty(r.achievedQty)}</TableCell>
                  <TableCell className="text-right tabular-nums">{completionCell(r.productsCompleted, r.productsTotal)}</TableCell>
                  <TableCell className={cn("text-right tabular-nums", r.remainingQty > 0 && "text-destructive")}>{formatQty(r.remainingQty)}</TableCell>
                  <TableCell className="text-right tabular-nums">{progressCell(r.progress)}</TableCell>
                </TableRow>
                {open && (
                  <TableRow>
                    <TableCell colSpan={COLS} className={schemeTable.nestedCell}>
                      <div className={schemeTable.nestedInset}>
                        <div className={cn(schemeTable.nestedShell, "space-y-3 p-3")}><DealerOrder>
                          {r.dealers.map((d) => (
                            <div data-dealer-id={d.dealerId} key={d.dealerId} className="rounded-md border bg-background p-2">
                              <div className="flex flex-wrap items-center justify-between gap-2 px-1 pb-2 text-sm">
                                <span className="font-semibold"><DealerName id={d.dealerId} name={d.dealerName} />{d.town && <span className="ml-2 text-xs font-normal text-muted-foreground">{d.town}</span>}</span>
                                <span className="text-xs text-muted-foreground">{d.salesOfficerName} · Products Completed {completionCell(d.productsCompleted, d.productsTotal)} · Required {formatQty(d.requiredQty)} · Sale {formatQty(d.achievedQty)} · Remaining {formatQty(d.remainingQty)} · {progressCell(d.progress)}</span>
                              </div>
                              <ProductLines products={d.products} />
                            </div>
                          ))}
                        </DealerOrder></div>
                      </div>
                    </TableCell>
                  </TableRow>
                )}
              </Fragment>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}

/* --------------------------------- Dealer → Product Based --------------------------------- */

function DealerProductView({ data, isLoading, hideEmpty }: { data: DealerProductList | undefined; isLoading: boolean; hideEmpty?: boolean }) {
  const { expanded, toggle } = useExpanded();
  const COLS = 9;
  if (hideEmpty && !isLoading && data && data.rows.length === 0) return null;
  return (
    <div className={schemeTable.outer}>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="w-8" />
            <TableHead>Dealer</TableHead>
            <TableHead>Sales Officer</TableHead>
            <TableHead className="text-right"><L k="scheme_planning.col.no_of_schemes_fu" /></TableHead>
            <TableHead className="text-right"><L k="scheme_planning.col.required_qty" /></TableHead>
            <TableHead className="text-right"><L k="scheme_planning.col.sale_qty" /></TableHead>
            <TableHead className="text-right"><L k="scheme_planning.col.products_completed" /></TableHead>
            <TableHead className="text-right"><L k="scheme_planning.col.remaining_qty" /></TableHead>
            <TableHead className="text-right"><L k="scheme_planning.col.progress" /></TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {isLoading || !data ? <SkeletonRow cols={COLS} /> : data.rows.length === 0 ? <EmptyRow cols={COLS} text="No dealers with Product Based schemes." /> : data.rows.map((r) => {
            const open = expanded.has(r.dealerId);
            return (
              <DealerRowGroup data-dealer-id={r.dealerId} key={r.dealerId}>
                <TableRow data-dealer-id={r.dealerId} className={cn("cursor-pointer", schemeTable.parentRow, open && schemeTable.parentRowOpen)} onClick={() => toggle(r.dealerId)}>
                  <TableCell><Chevron open={open} /></TableCell>
                  <TableCell className="font-semibold"><DealerName id={r.dealerId} name={r.dealerName} />{r.town && <span className="ml-2 text-xs font-normal text-muted-foreground">{r.town}</span>}</TableCell>
                  <TableCell>{r.salesOfficerName}</TableCell>
                  <TableCell className="text-right">{r.schemeCount}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatQty(r.requiredQty)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatQty(r.achievedQty)}</TableCell>
                  <TableCell className="text-right tabular-nums">{completionCell(r.productsCompleted, r.productsTotal)}</TableCell>
                  <TableCell className={cn("text-right tabular-nums", r.remainingQty > 0 && "text-destructive")}>{formatQty(r.remainingQty)}</TableCell>
                  <TableCell className="text-right tabular-nums">{progressCell(r.progress)}</TableCell>
                </TableRow>
                {open && (
                  <TableRow>
                    <TableCell colSpan={COLS} className={schemeTable.nestedCell}>
                      <div className={schemeTable.nestedInset}>
                        <div className={cn(schemeTable.nestedShell, "space-y-3 p-3")}>
                          {r.schemes.map((s) => (
                            <div key={s.schemeId} className="rounded-md border bg-background p-2">
                              <div className="flex flex-wrap items-center justify-between gap-2 px-1 pb-2 text-sm">
                                <span className="font-semibold">{s.schemeName}</span>
                                <span className="text-xs text-muted-foreground">Products Completed {completionCell(s.productsCompleted, s.productsTotal)} · Required {formatQty(s.requiredQty)} · Sale {formatQty(s.achievedQty)} · Remaining {formatQty(s.remainingQty)} · {progressCell(s.progress)}</span>
                              </div>
                              <ProductLines products={s.products} />
                            </div>
                          ))}
                        </div>
                      </div>
                    </TableCell>
                  </TableRow>
                )}
              </DealerRowGroup>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}

/* --------------------------------- Scheme → Value Based --------------------------------- */

const ModeBadge = ({ mode }: { mode: "INDIVIDUAL" | "COMBINED" }) => <Badge variant="secondary">{mode === "COMBINED" ? "Combined" : "Individual"}</Badge>;

function SchemeValueView({ data, isLoading, hideEmpty }: { data: SchemeValueList | undefined; isLoading: boolean; hideEmpty?: boolean }) {
  const { expanded, toggle } = useExpanded();
  const COLS = 9;
  if (hideEmpty && !isLoading && data && data.rows.length === 0) return null;
  return (
    <div className={schemeTable.outer}>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="w-8" />
            <TableHead>Scheme</TableHead>
            <TableHead>Mode</TableHead>
            <TableHead className="text-right"><L k="scheme_planning.col.dealers" /></TableHead>
            <TableHead className="text-right"><L k="scheme_planning.col.products" /></TableHead>
            <TableHead className="text-right"><L k="scheme_planning.col.required_value" /></TableHead>
            <TableHead className="text-right"><L k="scheme_planning.col.achieved_value" /></TableHead>
            <TableHead className="text-right"><L k="scheme_planning.col.remaining_value" /></TableHead>
            <TableHead className="text-right"><L k="scheme_planning.col.progress" /></TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {isLoading || !data ? <SkeletonRow cols={COLS} /> : data.rows.length === 0 ? <EmptyRow cols={COLS} text="No Value Based schemes to follow up." /> : data.rows.map((r) => {
            const open = expanded.has(r.schemeId);
            return (
              <Fragment key={r.schemeId}>
                <TableRow className={cn("cursor-pointer", schemeTable.parentRow, open && schemeTable.parentRowOpen)} onClick={() => toggle(r.schemeId)}>
                  <TableCell><Chevron open={open} /></TableCell>
                  <TableCell className="font-semibold">{r.schemeName}</TableCell>
                  <TableCell><ModeBadge mode={r.mode} /></TableCell>
                  <TableCell className="text-right">{r.dealerCount}</TableCell>
                  <TableCell className="text-right">{r.productCount}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatCurrency(r.requiredValue)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatCurrency(r.achievedValue)}</TableCell>
                  <TableCell className={cn("text-right tabular-nums", r.remainingValue > 0 && "text-destructive")}>{formatCurrency(r.remainingValue)}</TableCell>
                  <TableCell className="text-right tabular-nums">{progressCell(r.progress)}</TableCell>
                </TableRow>
                {open && (
                  <TableRow>
                    <TableCell colSpan={COLS} className={schemeTable.nestedCell}>
                      <div className={schemeTable.nestedInset}>
                        <div className={cn(schemeTable.nestedShell, "space-y-3 p-3")}><DealerOrder>
                          {r.dealers.map((d) => (
                            <div data-dealer-id={d.dealerId} key={d.dealerId} className="rounded-md border bg-background p-2">
                              <div className="flex flex-wrap items-center justify-between gap-2 px-1 pb-2 text-sm">
                                <span className="font-semibold"><DealerName id={d.dealerId} name={d.dealerName} />{d.town && <span className="ml-2 text-xs font-normal text-muted-foreground">{d.town}</span>}</span>
                                <span className="text-xs text-muted-foreground">{d.salesOfficerName} · Required {formatCurrency(d.requiredValue)} · Achieved {formatCurrency(d.achievedValue)} · Remaining {formatCurrency(d.remainingValue)} · {progressCell(d.progress)}</span>
                              </div>
                              <ValueLines products={d.products} combined={d.mode === "COMBINED"} />
                            </div>
                          ))}
                        </DealerOrder></div>
                      </div>
                    </TableCell>
                  </TableRow>
                )}
              </Fragment>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}

/* --------------------------------- Dealer → Value Based --------------------------------- */

function DealerValueView({ data, isLoading, hideEmpty }: { data: DealerValueList | undefined; isLoading: boolean; hideEmpty?: boolean }) {
  const { expanded, toggle } = useExpanded();
  const COLS = 8;
  if (hideEmpty && !isLoading && data && data.rows.length === 0) return null;
  return (
    <div className={schemeTable.outer}>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="w-8" />
            <TableHead>Dealer</TableHead>
            <TableHead>Sales Officer</TableHead>
            <TableHead className="text-right"><L k="scheme_planning.col.no_of_schemes_fu" /></TableHead>
            <TableHead className="text-right"><L k="scheme_planning.col.required_value" /></TableHead>
            <TableHead className="text-right"><L k="scheme_planning.col.achieved_value" /></TableHead>
            <TableHead className="text-right"><L k="scheme_planning.col.remaining_value" /></TableHead>
            <TableHead className="text-right"><L k="scheme_planning.col.progress" /></TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {isLoading || !data ? <SkeletonRow cols={COLS} /> : data.rows.length === 0 ? <EmptyRow cols={COLS} text="No dealers with Value Based schemes." /> : data.rows.map((r) => {
            const open = expanded.has(r.dealerId);
            return (
              <DealerRowGroup data-dealer-id={r.dealerId} key={r.dealerId}>
                <TableRow data-dealer-id={r.dealerId} className={cn("cursor-pointer", schemeTable.parentRow, open && schemeTable.parentRowOpen)} onClick={() => toggle(r.dealerId)}>
                  <TableCell><Chevron open={open} /></TableCell>
                  <TableCell className="font-semibold"><DealerName id={r.dealerId} name={r.dealerName} />{r.town && <span className="ml-2 text-xs font-normal text-muted-foreground">{r.town}</span>}</TableCell>
                  <TableCell>{r.salesOfficerName}</TableCell>
                  <TableCell className="text-right">{r.schemeCount}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatCurrency(r.requiredValue)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatCurrency(r.achievedValue)}</TableCell>
                  <TableCell className={cn("text-right tabular-nums", r.remainingValue > 0 && "text-destructive")}>{formatCurrency(r.remainingValue)}</TableCell>
                  <TableCell className="text-right tabular-nums">{progressCell(r.progress)}</TableCell>
                </TableRow>
                {open && (
                  <TableRow>
                    <TableCell colSpan={COLS} className={schemeTable.nestedCell}>
                      <div className={schemeTable.nestedInset}>
                        <div className={cn(schemeTable.nestedShell, "space-y-3 p-3")}>
                          {r.schemes.map((s) => (
                            <div key={s.schemeId} className="rounded-md border bg-background p-2">
                              <div className="flex flex-wrap items-center justify-between gap-2 px-1 pb-2 text-sm">
                                <span className="font-semibold">{s.schemeName} <ModeBadge mode={s.mode} /></span>
                                <span className="text-xs text-muted-foreground">Required {formatCurrency(s.requiredValue)} · Achieved {formatCurrency(s.achievedValue)} · Remaining {formatCurrency(s.remainingValue)} · {progressCell(s.progress)}</span>
                              </div>
                              <ValueLines products={s.products} combined={s.mode === "COMBINED"} />
                            </div>
                          ))}
                        </div>
                      </div>
                    </TableCell>
                  </TableRow>
                )}
              </DealerRowGroup>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}

/* ============================================================================================
 * MULTIPLE OPTIONS VIEWS (Phase 10) — combined achievement over the eligible pool vs each dealer's
 * FROZEN snapshot target. Scheme-wise groups dealers by their SELECTED option; every row shows the
 * option + a per-product contribution breakdown. All numbers are served (no client recomputation).
 * ============================================================================================ */

/** Format an option target/achieved amount by achievement type (qty vs currency). */
const optAmount = (t: OptionAchType, n: number) => (t === "QUANTITY_BASED" ? formatQty(n) : formatCurrency(n));

/**
 * Eligible-product contribution table for a committed option dealer. Mirrors the Fixed Product/Value detail
 * columns (Products · Required · Sale/Achieved · Remaining · Completion) so both feel like one system — but
 * the option has NO per-product requirement: Required/Remaining/Completion are "—" per product because the
 * eligible products contribute COLLECTIVELY toward the option's single target. Every eligible product is
 * listed (zero contribution shown before any sale). A footer Total row carries the collective figures.
 */
function OptionContribLines({ type, contributions, target, achieved, remaining, progress, completed }: {
  type: OptionAchType; contributions: OptionContribLine[]; target: number; achieved: number; remaining: number; progress: number | null; completed: boolean;
}) {
  const isQty = type === "QUANTITY_BASED";
  const fmt = (n: number) => (isQty ? formatQty(n) : formatCurrency(n));
  const dash = <span className="text-muted-foreground">—</span>;
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead><L k="scheme_planning.col.products" /></TableHead>
          <TableHead className="text-right">{isQty ? <L k="scheme_planning.col.required_qty" /> : <L k="scheme_planning.col.required_value" />}</TableHead>
          <TableHead className="text-right">{isQty ? <L k="scheme_planning.col.sale_qty" /> : <L k="scheme_planning.col.achieved_value" />}</TableHead>
          <TableHead className="text-right">{isQty ? <L k="scheme_planning.col.remaining_qty" /> : <L k="scheme_planning.col.remaining_value" />}</TableHead>
          <TableHead className="text-right"><L k="scheme_planning.col.completion" /></TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {contributions.map((c) => (
          <TableRow key={c.productId}>
            <TableCell className="font-medium">{c.productName}</TableCell>
            <TableCell className="text-right">{dash}</TableCell>
            <TableCell className="text-right tabular-nums">{fmt(isQty ? c.achievedQty : c.achievedValue)}</TableCell>
            <TableCell className="text-right">{dash}</TableCell>
            <TableCell className="text-right">{dash}</TableCell>
          </TableRow>
        ))}
        {/* Collective target row — the eligible products above sum toward this single option target. */}
        <TableRow className="border-t font-medium">
          <TableCell>Total</TableCell>
          <TableCell className="text-right tabular-nums">{fmt(target)}</TableCell>
          <TableCell className="text-right tabular-nums">{fmt(achieved)}</TableCell>
          <TableCell className={cn("text-right tabular-nums", remaining > 0 && "text-destructive")}>{fmt(remaining)}</TableCell>
          <TableCell className="text-right"><Badge variant={completed ? "success" : "muted"}>{completed ? "Complete" : progressCell(progress)}</Badge></TableCell>
        </TableRow>
      </TableBody>
    </Table>
  );
}

/* --------------------------------- Scheme → Options --------------------------------- */

/** Count of virtual option rows (one per selected option group) for an achievement type. */
const schemeOptionCount = (data: SchemeOptionList | undefined, type: OptionAchType) =>
  (data?.rows ?? []).filter((r) => r.achievementType === type).reduce((n, r) => n + r.groups.length, 0);
const dealerOptionCount = (data: DealerOptionList | undefined, type: OptionAchType) =>
  (data?.rows ?? []).filter((r) => r.schemes.some((s) => s.achievementType === type)).length;

/** Shared empty state shown only when neither Fixed nor Multiple-Options rows exist for the tab. */
function AchievementEmpty({ show, text }: { show: boolean; text: string }) {
  if (!show) return null;
  return <div className={schemeTable.outer}><div className="py-10 text-center text-muted-foreground">{text}</div></div>;
}

/**
 * SCHEME → Multiple Options, rendered INSIDE Product Based (type=QUANTITY_BASED) and Value Based
 * (type=VALUE_BASED). Each selected option is a virtual "Scheme [Label]" row; the dealers who chose that
 * option nest under it with their eligible-product contribution breakdown. Returns null when there are none
 * (the parent owns the combined empty state). Target shown is the option target (per dealer); Achieved /
 * Remaining / Progress aggregate across that option's committed dealers.
 */
function SchemeOptionView({ data, type }: { data: SchemeOptionList | undefined; type: OptionAchType }) {
  const { expanded, toggle } = useExpanded();
  const COLS = 8;
  const flat = (data?.rows ?? [])
    .filter((r) => r.achievementType === type)
    .flatMap((r) =>
      r.groups.map((g) => {
        const achieved = g.dealers.reduce((s, d) => s + d.achieved, 0);
        const remaining = g.dealers.reduce((s, d) => s + d.remaining, 0);
        const required = g.dealers.reduce((s, d) => s + d.target, 0); // Σ per-dealer snapshot target
        return {
          key: `${r.schemeId}::${g.optionId ?? `${g.optionLabel ?? ""}|${g.target}`}`,
          name: `${r.schemeName} [${g.optionLabel ?? optAmount(type, g.target)}]`,
          group: g, achieved, remaining, target: g.target,
          progress: required > 0 ? achieved / required : null,
        };
      }),
    );
  if (!data || flat.length === 0) return null;
  return (
    <div className="space-y-1.5">
      <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Multiple Options</p>
      <div className={schemeTable.outer}>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-8" />
              <TableHead>Scheme</TableHead>
              <TableHead className="text-right"><L k="scheme_planning.col.dealers" /></TableHead>
              <TableHead className="text-right">Target</TableHead>
              <TableHead className="text-right">Achieved</TableHead>
              <TableHead className="text-right"><L k="scheme_planning.col.remaining_qty" /></TableHead>
              <TableHead className="text-right"><L k="scheme_planning.col.completion" /></TableHead>
              <TableHead className="text-right"><L k="scheme_planning.col.progress" /></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {flat.map((row) => {
              const g = row.group;
              const open = expanded.has(row.key);
              return (
                <Fragment key={row.key}>
                  <TableRow className={cn("cursor-pointer", schemeTable.parentRow, open && schemeTable.parentRowOpen)} onClick={() => toggle(row.key)}>
                    <TableCell><Chevron open={open} /></TableCell>
                    <TableCell className="font-semibold">{row.name}</TableCell>
                    <TableCell className="text-right">{g.dealerCount}</TableCell>
                    <TableCell className="text-right tabular-nums">{optAmount(type, row.target)}</TableCell>
                    <TableCell className="text-right tabular-nums">{optAmount(type, row.achieved)}</TableCell>
                    <TableCell className={cn("text-right tabular-nums", row.remaining > 0 && "text-destructive")}>{optAmount(type, row.remaining)}</TableCell>
                    <TableCell className="text-right tabular-nums">{completionCell(g.completedCount, g.dealerCount)}</TableCell>
                    <TableCell className="text-right tabular-nums">{progressCell(row.progress)}</TableCell>
                  </TableRow>
                  {open && (
                    <TableRow>
                      <TableCell colSpan={COLS} className={schemeTable.nestedCell}>
                        <div className={schemeTable.nestedInset}>
                          <div className={cn(schemeTable.nestedShell, "space-y-2 p-3")}><DealerOrder>
                            {g.dealers.map((d) => (
                              <div data-dealer-id={d.dealerId} key={d.dealerId} className="rounded-md border bg-background p-2">
                                <div className="flex flex-wrap items-center justify-between gap-2 px-1 pb-2 text-sm">
                                  <span className="font-semibold"><DealerName id={d.dealerId} name={d.dealerName} />{d.town && <span className="ml-2 text-xs font-normal text-muted-foreground">{d.town}</span>}</span>
                                  <span className="text-xs text-muted-foreground">{d.salesOfficerName} · Target {optAmount(type, d.target)} · Achieved {optAmount(type, d.achieved)} · Remaining {optAmount(type, d.remaining)} · {progressCell(d.progress)} {d.completed && <Badge variant="success" className="ml-1">Complete</Badge>}</span>
                                </div>
                                <OptionContribLines type={type} contributions={d.contributions} target={d.target} achieved={d.achieved} remaining={d.remaining} progress={d.progress} completed={d.completed} />
                              </div>
                            ))}
                          </DealerOrder></div>
                        </div>
                      </TableCell>
                    </TableRow>
                  )}
                </Fragment>
              );
            })}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}

/* --------------------------------- Dealer → Options --------------------------------- */

function DealerOptionView({ data, type }: { data: DealerOptionList | undefined; type: OptionAchType }) {
  const { expanded, toggle } = useExpanded();
  const COLS = 5;
  const rows = (data?.rows ?? [])
    .map((r) => ({ ...r, schemes: r.schemes.filter((s) => s.achievementType === type) }))
    .filter((r) => r.schemes.length > 0);
  if (!data || rows.length === 0) return null;
  return (
    <div className="space-y-1.5">
      <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Multiple Options</p>
      <div className={schemeTable.outer}>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-8" />
              <TableHead>Dealer</TableHead>
              <TableHead>Sales Officer</TableHead>
              <TableHead className="text-right"><L k="scheme_planning.col.no_of_schemes_fu" /></TableHead>
              <TableHead className="text-right"><L k="scheme_planning.col.completion" /></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => {
              const open = expanded.has(r.dealerId);
              const completed = r.schemes.filter((s) => s.completed).length;
              return (
                <DealerRowGroup data-dealer-id={r.dealerId} key={r.dealerId}>
                  <TableRow data-dealer-id={r.dealerId} className={cn("cursor-pointer", schemeTable.parentRow, open && schemeTable.parentRowOpen)} onClick={() => toggle(r.dealerId)}>
                    <TableCell><Chevron open={open} /></TableCell>
                    <TableCell className="font-semibold"><DealerName id={r.dealerId} name={r.dealerName} />{r.town && <span className="ml-2 text-xs font-normal text-muted-foreground">{r.town}</span>}</TableCell>
                    <TableCell>{r.salesOfficerName}</TableCell>
                    <TableCell className="text-right">{r.schemes.length}</TableCell>
                    <TableCell className="text-right tabular-nums">{completionCell(completed, r.schemes.length)}</TableCell>
                  </TableRow>
                  {open && (
                    <TableRow>
                      <TableCell colSpan={COLS} className={schemeTable.nestedCell}>
                        <div className={schemeTable.nestedInset}>
                          <div className={cn(schemeTable.nestedShell, "space-y-2 p-3")}>
                            {r.schemes.map((s) => (
                              <div key={s.schemeId} className="rounded-md border bg-background p-2">
                                <div className="flex flex-wrap items-center justify-between gap-2 px-1 pb-2 text-sm">
                                  <span className="font-semibold">{s.schemeName}{s.optionLabel && <Badge variant="default" className="ml-2">{s.optionLabel}</Badge>}</span>
                                  <span className="text-xs text-muted-foreground">Target {optAmount(type, s.target)} · Achieved {optAmount(type, s.achieved)} · Remaining {optAmount(type, s.remaining)} · {progressCell(s.progress)} {s.completed && <Badge variant="success" className="ml-1">Complete</Badge>}</span>
                                </div>
                                <OptionContribLines type={type} contributions={s.contributions} target={s.target} achieved={s.achieved} remaining={s.remaining} progress={s.progress} completed={s.completed} />
                              </div>
                            ))}
                          </div>
                        </div>
                      </TableCell>
                    </TableRow>
                  )}
                </DealerRowGroup>
              );
            })}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}

/* --------------------------------- Dealer drill-down --------------------------------- */

const Row = ({ label, value }: { label: string; value: React.ReactNode }) => (
  <div className="flex justify-between gap-4 border-b py-1.5 text-sm last:border-0"><span className="text-muted-foreground">{label}</span><span className="text-right font-medium">{value}</span></div>
);

const place = (d: DealerDetail["dealer"]) => [d.town, d.village, d.tehsil, d.district].filter(Boolean).join(", ") || "—";

/**
 * Dealer drill-down — dealer info, the snapshot summary, the scheme-wise breakdown with every installment,
 * and the payment report. Read-only: schedules with no persisted installment rows are DERIVED from the
 * scheme's installment rules for display and are flagged as such; opening this never generates them.
 */
function DealerDetailDialog({ dealerId, month, week, onClose, onShare }: {
  dealerId: string; month: string; week: string; onClose: () => void; onShare: (t: ShareTarget) => void;
}) {
  const { data, isLoading, error } = useQuery<DealerDetail>({
    queryKey: ["scheme-follow-up", "dealer", dealerId, month, week],
    queryFn: () => api.get(`/api/scheme-follow-up/dealers/${dealerId}?month=${encodeURIComponent(month)}&week=${encodeURIComponent(week)}`),
  });

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-5xl overflow-y-auto">
        <DialogHeader><DialogTitle>{data?.dealer.name ?? "Dealer follow-up"}</DialogTitle></DialogHeader>

        {error ? (
          <p className="text-sm text-destructive">{(error as Error).message}</p>
        ) : isLoading || !data ? (
          <Skeleton className="h-64 w-full" />
        ) : (
          <div className="space-y-5">
            <div className="grid gap-x-8 md:grid-cols-2">
              <div className="space-y-0.5">
                <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Dealer</p>
                <Row label="Location" value={place(data.dealer)} />
                <Row label="Mobile" value={data.dealer.mobile ?? "—"} />
                <Row label="Sales Officer" value={data.dealer.salesOfficerName} />
                <Row label="State" value={data.dealer.state ?? "—"} />
                <Row label="Enrolled Schemes" value={`${data.summary.schemeCount} (${data.summary.instanceCount} scheme unit${data.summary.instanceCount === 1 ? "" : "s"})`} />
              </div>
              <div className="space-y-0.5">
                <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Position as at {formatDate(data.period.snapshotDate)}</p>
                <Row label="Scheme Amount" value={formatCurrency(data.summary.schemeAmount)} />
                <Row label="Booking Amount (Admin confirmed)" value={data.summary.bookingAmount > 0 ? formatCurrency(data.summary.bookingAmount) : "—"} />
                <Row label="Total Due" value={formatCurrency(data.summary.totalDue)} />
                <Row label="Total Paid" value={formatCurrency(data.summary.totalPaid)} />
                <Row label="Pending" value={<span className={cn(data.summary.pending > 0 && "text-destructive")}>{formatCurrency(data.summary.pending)}{data.summary.pendingPct != null && ` (${pctCell(data.summary.pendingPct)})`}</span>} />
                <Row label="Next Installment Due" value={data.summary.nextDueDate ? formatDate(data.summary.nextDueDate) : "—"} />
                <Row label="Last Payment" value={data.summary.lastPaymentDate ? formatDate(data.summary.lastPaymentDate) : "—"} />
                <Row label="Status" value={<StatusBadge s={data.summary.status} />} />
              </div>
            </div>

            {data.schemes.map((s) => (
              <div key={s.planId} className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm font-semibold">{s.schemeName} <span className="font-normal text-muted-foreground">· {s.instanceCount} scheme unit{s.instanceCount === 1 ? "" : "s"}</span></p>
                  <p className="text-xs text-muted-foreground">
                    Due {formatCurrency(s.totalDue)} · Paid {formatCurrency(s.totalPaid)} · Pending <span className={cn(s.pending > 0 && "text-destructive")}>{formatCurrency(s.pending)}</span>
                  </p>
                </div>
                {s.derivedSchedule && (
                  <p className="text-xs text-muted-foreground">
                    Schedule shown from the scheme&rsquo;s installment rules — installment records have not been generated for every scheme unit yet.
                  </p>
                )}
                <div className="overflow-auto rounded-md border">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Scheme Unit</TableHead>
                        <TableHead>Installment</TableHead>
                        <TableHead className="text-right">Planned Amount</TableHead>
                        <TableHead>Planned Date</TableHead>
                        <TableHead className="text-right">Received Amount</TableHead>
                        <TableHead>Actual Date</TableHead>
                        <TableHead className="text-right">Days Late</TableHead>
                        <TableHead>Status</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {s.installments.length === 0 ? (
                        <EmptyRow cols={8} text="No installment rules on this scheme." />
                      ) : (
                        s.installments.map((i) => (
                          <TableRow key={i.key}>
                            <TableCell>{i.instanceNumber == null ? "Combined plan" : `Scheme ${i.instanceNumber}`}</TableCell>
                            <TableCell className="font-medium">{i.billPartNumber && <>Part Bill {i.billPartNumber} · </>}{ordinal(i.installmentNumber)} Installment</TableCell>
                            <TableCell className="text-right tabular-nums">{formatCurrency(i.plannedAmount)}</TableCell>
                            <TableCell>{i.plannedDate ? formatDate(i.plannedDate) : "—"}</TableCell>
                            <TableCell className="text-right tabular-nums">{i.receivedAmount == null ? "—" : formatCurrency(i.receivedAmount)}</TableCell>
                            <TableCell>{i.receivedDate ? formatDate(i.receivedDate) : "—"}</TableCell>
                            <TableCell className="text-right tabular-nums">{i.daysLate == null ? "—" : i.daysLate}</TableCell>
                            <TableCell><StatusBadge s={i.status} /></TableCell>
                          </TableRow>
                        ))
                      )}
                    </TableBody>
                  </Table>
                </div>
              </div>
            ))}

            <div className="space-y-2">
              <p className="text-sm font-semibold">Payment Report</p>
              <div className="overflow-auto rounded-md border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Date</TableHead>
                      <TableHead>Scheme</TableHead>
                      <TableHead>Against</TableHead>
                      <TableHead className="text-right">Amount</TableHead>
                      <TableHead>Due Date</TableHead>
                      <TableHead>Status</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.payments.length === 0 ? (
                      <EmptyRow cols={6} text="No payments recorded up to this date." />
                    ) : (
                      data.payments.map((p) => (
                        <TableRow key={p.key}>
                          <TableCell>{p.paymentDate ? formatDate(p.paymentDate) : "—"}</TableCell>
                          <TableCell>{p.schemeName}</TableCell>
                          <TableCell>{p.kind === "BOOKING" ? "Booking" : `${p.instanceNumber == null ? "" : `Scheme ${p.instanceNumber} · `}${p.billPartNumber ? `Part Bill ${p.billPartNumber} · ` : ""}${ordinal(p.installmentNumber ?? 0)} Installment`}</TableCell>
                          <TableCell className="text-right tabular-nums">{formatCurrency(p.amount)}</TableCell>
                          <TableCell>{p.dueDate ? formatDate(p.dueDate) : "—"}</TableCell>
                          <TableCell className="text-xs text-muted-foreground">{p.status}</TableCell>
                        </TableRow>
                      ))
                    )}
                  </TableBody>
                </Table>
              </div>
            </div>
          </div>
        )}

        <DialogFooter>
          {data && (
            <Button
              variant="outline"
              onClick={() => onShare({
                title: data.dealer.name,
                mobile: data.dealer.mobile,
                text: paymentStatement(data.dealer.name, data.dealer.town, data.period, data.summary, data.schemes.map((s) => ({ schemeName: s.schemeName, totalDue: s.totalDue, totalPaid: s.totalPaid, pending: s.pending }))),
              })}
            >
              <MessageCircle className="h-4 w-4" /> Share statement
            </Button>
          )}
          <Button variant="ghost" onClick={onClose}>Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ordinal(n: number): string {
  const s = ["th", "st", "nd", "rd"];
  const v = n % 100;
  return n + (s[(v - 20) % 10] ?? s[v] ?? s[0]);
}
