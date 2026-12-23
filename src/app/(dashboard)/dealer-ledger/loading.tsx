import { PageSkeleton, TableSkeleton, ToolbarSkeleton } from "@/components/layout/page-skeletons";
import { NAV_LABELS } from "@/features/navigation/nav-labels";

export default function Loading() {
  const numeric = ["Debit", "Credit", "Balance"].map((label) => ({ label, width: "w-16", numeric: true }));
  return (
    <PageSkeleton title={NAV_LABELS["dealer_ledger.title"]} status="Loading Dealers & Ledgers…" pinned={false} className="space-y-4">
      <ToolbarSkeleton widths={["w-44", "w-52", "w-80", "w-40", "w-40", "w-24"]} />
      <TableSkeleton columns={[...["Date", "Particulars", "Voucher Type", "Voucher No."].map((label) => ({ label, width: "w-24" })), ...numeric]} />
    </PageSkeleton>
  );
}
