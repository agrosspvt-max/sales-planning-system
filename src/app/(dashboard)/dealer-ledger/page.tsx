import { auth } from "@/auth";
import { DealerLedger } from "@/features/ledger/dealer-ledger";

export default async function Page() {
  const session = await auth();
  return <DealerLedger userId={session!.user.id} />;
}
