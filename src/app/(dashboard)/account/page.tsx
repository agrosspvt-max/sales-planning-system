import { auth } from "@/auth";
import { PageHeader } from "@/components/layout/page-header";
import { L } from "@/features/labels/label-ui";
import { ChangePasswordCard } from "@/features/users/change-password-card";

export default async function AccountPage() {
  const session = await auth();
  return (
    <div className="space-y-5">
      <PageHeader title={<L k="nav.profile.my_account" />} subtitle={[session!.user.name, session!.user.designation].filter(Boolean).join(" · ")} showBreadcrumbs={false} />
      <div id="change-password"><ChangePasswordCard /></div>
    </div>
  );
}
