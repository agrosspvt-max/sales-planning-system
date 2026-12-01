import { auth } from "@/auth";
import { SalesPlanning } from "@/features/planning/sales-planning";
import { territoryPlanHref } from "@/features/planning/territory-link.server";

// Create side of Sales Planning (editable / Draft plans).
export default async function Page() {
  const session = await auth();
  const territoryHref = await territoryPlanHref(session!.user);
  return <SalesPlanning role={session!.user.role} userId={session!.user.id} mode="create" territoryHref={territoryHref} />;
}
