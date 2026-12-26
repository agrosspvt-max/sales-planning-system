import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { isTestingApp } from "@/features/testing/environment";
import { runAutomaticPlanningTasks } from "@/features/planning-tasks/service.server";

export const maxDuration = 300;

export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  const supplied = Buffer.from(req.headers.get("authorization") ?? "");
  const expected = Buffer.from(`Bearer ${secret ?? ""}`);
  if (!secret || supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const result = await runAutomaticPlanningTasks();
  // The testing site also writes its dummy officers' work of the days before.
  if (isTestingApp()) return NextResponse.json({ ...result, simulated: await (await import("@/features/testing/workspace.server")).dailySchedule() });
  return NextResponse.json(result);
}
