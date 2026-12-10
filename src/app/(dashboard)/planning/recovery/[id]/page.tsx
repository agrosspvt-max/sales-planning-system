import { auth } from "@/auth";
import { RecoveryWorkspace } from "@/features/recovery/recovery-workspace";

export default async function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ view?: string; tag?: string }> }) {
  const { id } = await params;
  const { view, tag } = await searchParams;
  const session = await auth();
  return <RecoveryWorkspace key={id} id={id} initialView={view === "week" ? "week" : "month"} initialTag={tag} role={session!.user.role} userId={session!.user.id} />;
}
