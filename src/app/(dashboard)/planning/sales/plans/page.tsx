import { auth } from "@/auth";
import { SalesPlanning } from "@/features/planning/sales-planning";
import { territoryPlanHref } from "@/features/planning/territory-link.server";

// View side of Sales Planning (approved, read-only). Same component as Create, mode="view".
export default async function Page() {
  const session = await auth();
  const territoryHref = await territoryPlanHref(session!.user);
  return <SalesPlanning role={session!.user.role} userId={session!.user.id} mode="view" territoryHref={territoryHref} />;
}
