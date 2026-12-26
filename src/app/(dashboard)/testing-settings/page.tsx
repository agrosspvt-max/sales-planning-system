import { notFound } from "next/navigation";
import { auth } from "@/auth";
import { isTestingApp } from "@/features/testing/environment";
import { OWNER_ID } from "@/features/testing/access.server";
import { TestingSettings } from "@/features/testing/testing-settings";

export default async function Page() {
  if (!isTestingApp()) notFound();
  const session = await auth();
  return <TestingSettings owner={session!.user.id === OWNER_ID} />;
}
