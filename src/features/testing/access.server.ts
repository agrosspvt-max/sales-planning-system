import "server-only";
import { Prisma, Role } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { ApiError } from "@/lib/api-error";
import { isTestingApp, testingConfigProblem } from "./environment";
import { handoffSecret, readHandoff } from "./handoff";

/** Every testing-only setting starts with this, so a reset keeps them. */
export const TESTING_KEY = "testing.";
const IDENTITY_KEY = "testing.identity";
const NONCE_KEY = "testing.handoff.";
export const TESTING_IDENTITY = "sales-planning-testing";
export const OWNER_ID = "testing-owner";

type Db = Pick<Prisma.TransactionClient, "systemSetting" | "user" | "accountManagementOwner" | "dealer">;

/**
 * Every testing operation passes through here: the site must be the testing copy, pointed at the testing database,
 * and that database must carry its own mark. Production has no such mark and can never receive one (see below).
 */
export async function assertTestingWorkspace(db: Pick<Db, "systemSetting"> = prisma) {
  if (!isTestingApp()) throw new ApiError(404, "Not found");
  const problem = testingConfigProblem();
  if (problem) throw new ApiError(503, problem);
  const mark = await db.systemSetting.findUnique({ where: { key: IDENTITY_KEY }, select: { value: true } });
  if (mark?.value !== TESTING_IDENTITY) throw new ApiError(503, "This database is not marked as the Testing Workspace. Nothing was changed.");
}

/** Creates the workspace owner's own account. It has no password: the only way in is from production. */
export async function ensureOwner(db: Db) {
  const owner = { name: "Workspace Owner", username: "workspace_owner", role: Role.SUPER_ADMIN, isActive: true, deletedAt: null, passwordHash: "!" };
  await db.user.upsert({ where: { id: OWNER_ID }, update: owner, create: { id: OWNER_ID, ...owner } });
  await db.accountManagementOwner.upsert({ where: { id: "primary" }, update: { userId: OWNER_ID }, create: { id: "primary", userId: OWNER_ID } });
}

/** The first visit marks the new, empty database. A database that already holds people or dealers is refused. */
async function markOnFirstVisit() {
  if (!isTestingApp() || testingConfigProblem()) return;
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('testing-identity'))`;
    if (await tx.systemSetting.findUnique({ where: { key: IDENTITY_KEY }, select: { id: true } })) return;
    const [users, dealers] = [await tx.user.count(), await tx.dealer.count()];
    if (users || dealers) return;
    await tx.systemSetting.create({ data: { key: IDENTITY_KEY, value: TESTING_IDENTITY } });
    await ensureOwner(tx);
  });
}

const ownerIdentity = () => prisma.user.findUniqueOrThrow({ where: { id: OWNER_ID }, select: { id: true, name: true, username: true, role: true } });

/** Production's owner arriving with a signed note. */
export async function openWithHandoff(token: string) {
  const secret = handoffSecret(process.env.TESTING_HANDOFF_SECRET);
  const nonce = secret && isTestingApp() ? readHandoff(token, secret) : null;
  if (!nonce) return null;
  await markOnFirstVisit();
  await assertTestingWorkspace();
  try {
    await prisma.systemSetting.create({ data: { key: NONCE_KEY + nonce, value: "used" } });
  } catch (error) {
    if ((error as { code?: string }).code === "P2002") return null; // the note was already used
    throw error;
  }
  await prisma.systemSetting.deleteMany({ where: { key: { startsWith: NONCE_KEY }, createdAt: { lt: new Date(Date.now() - 86_400_000) } } });
  await ensureOwner(prisma);
  return ownerIdentity();
}

/** Who the owner may act as: any active dummy account. `null` returns to the owner's own account. */
export async function testAs(userId: string | null) {
  await assertTestingWorkspace();
  if (!userId || userId === OWNER_ID) return ownerIdentity();
  return prisma.user.findFirst({ where: { id: userId, isActive: true, deletedAt: null }, select: { id: true, name: true, username: true, role: true } });
}

export async function testAsChoices() {
  const users = await prisma.user.findMany({
    where: { isActive: true, deletedAt: null, id: { not: OWNER_ID } },
    select: { id: true, name: true, role: true, designation: true, group: { select: { name: true } } },
    orderBy: { name: "asc" },
  });
  return users.map(({ group, ...user }) => ({ ...user, state: group?.name ?? null }));
}
