import { auth } from "@/auth";
import { AdditionalPlanPage } from "@/features/planning/additional-plan-page";

export default async function Page({ searchParams }: { searchParams: Promise<{ seasonId?: string; officerId?: string }> }) {
  const session = await auth();
  const selection = await searchParams;
  return <AdditionalPlanPage role={session!.user.role} userId={session!.user.id}
    initialSeasonId={selection.seasonId} initialOfficerId={selection.officerId} />;
}
