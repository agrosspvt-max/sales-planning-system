import { NextResponse } from "next/server";
import { LEDGER_RETIRED_MESSAGE } from "@/features/tally/rollout";

/** Connector 1.7 asks here for whole ledger months. Transactions now come with the Daybook (connector 1.8), so it is told to stand down. */
export function POST() {
  return NextResponse.json({ error: LEDGER_RETIRED_MESSAGE }, { status: 404 });
}
