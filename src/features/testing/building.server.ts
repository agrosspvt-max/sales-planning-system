import "server-only";
import { mainPrisma } from "@/lib/prisma";
import { ApiError } from "@/lib/api-error";

let known = { at: 0, building: false };
/** Whether the dummy company is only half there. Asked by every request of the testing site, so the answer is kept for a moment. */
export async function isBuilding(): Promise<boolean> {
  if (performance.now() - known.at < 1500 && known.at) return known.building;
  const [table] = await mainPrisma.$queryRaw<{ there: boolean }[]>`SELECT to_regclass('testing_workspace.operation') IS NOT NULL AS there`;
  const [row] = table?.there ? await mainPrisma.$queryRaw<{ building: boolean }[]>`SELECT building FROM testing_workspace.operation` : [];
  known = { at: performance.now(), building: !!row?.building };
  return known.building;
}
export async function assertNotBuilding() {
  if (await isBuilding()) throw new ApiError(423, "The dummy company is being built. Open Testing Settings to see how far it is.");
}
