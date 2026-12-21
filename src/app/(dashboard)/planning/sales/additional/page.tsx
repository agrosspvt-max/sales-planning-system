import { auth } from "@/auth";
import { AdditionalPlanPage, type AdditionalTab } from "@/features/planning/additional-plan-page";

export default async function Page({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const session = await auth();
  const { tab } = await searchParams;
  const initialTab: AdditionalTab = tab === "submitted" || tab === "approved" ? tab : "draft";
  return <AdditionalPlanPage role={session!.user.role} userId={session!.user.id} initialTab={initialTab} />;
}
