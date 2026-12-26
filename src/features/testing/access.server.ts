import "server-only";
import { Prisma, Role } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { ApiError } from "@/lib/api-error";
import { isTestingApp, testingConfigProblem } from "./environment";
import { handoffSecret, readHandoff } from "./handoff";
import { isBuilding } from "./building.server";
import { databaseState, IDENTITY_KEY, markDatabase, safeguard, safeguarded, TESTING_IDENTITY } from "./safeguards";

/** Every testing-only setting starts with this, so a reset keeps them. */
export const TESTING_KEY = "testing.";
const NONCE_KEY = "testing.handoff.";
export const OWNER_ID = "testing-owner";
/** Who tested as whom, kept in the audit log and through every reset. */
export const SWITCH_ENTITY = "testingSession";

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

/** The workspace owner's own account, written only when it is missing or was changed. It has no password: the only way in is from production. */
export async function ensureOwner(db: Db) {
  const [there, primary] = await Promise.all([
    db.user.findUnique({ where: { id: OWNER_ID }, select: { role: true, isActive: true, deletedAt: true } }),
    db.accountManagementOwner.findUnique({ where: { id: "primary" }, select: { userId: true } }),
  ]);
  if (there?.role === Role.SUPER_ADMIN && there.isActive && !there.deletedAt && primary?.userId === OWNER_ID) return;
  const owner = { name: "Workspace Owner", username: "workspace_owner", role: Role.SUPER_ADMIN, isActive: true, deletedAt: null, passwordHash: "!" };
  await db.user.upsert({ where: { id: OWNER_ID }, update: owner, create: { id: OWNER_ID, ...owner } });
  await db.accountManagementOwner.upsert({ where: { id: "primary" }, update: { userId: OWNER_ID }, create: { id: "primary", userId: OWNER_ID } });
}

/**
 * Before the first visit: the build has normally marked the new database already. If not, it is marked now, and only
 * when it is still empty. A database that holds a company without the mark is refused.
 */
async function prepareDatabase() {
  if (!isTestingApp() || testingConfigProblem()) return;
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('testing-identity'))`;
    const state = await databaseState(tx);
    if (state.kind === "REFUSED") return;
    if (state.kind === "NEW") await markDatabase(tx);
    else if (!(await safeguarded(tx))) await safeguard(tx);
  }, { timeout: 60_000, maxWait: 10_000 });
}

const ownerIdentity = () => prisma.user.findUniqueOrThrow({ where: { id: OWNER_ID }, select: { id: true, name: true, username: true, role: true } });

/** Production's owner arriving with a signed note. */
export async function openWithHandoff(token: string) {
  const secret = handoffSecret(process.env.TESTING_HANDOFF_SECRET);
  const nonce = secret && isTestingApp() ? readHandoff(token, secret) : null;
  if (!nonce) return null;
  await prepareDatabase();
  await assertTestingWorkspace();
  try {
    await prisma.systemSetting.create({ data: { key: NONCE_KEY + nonce, value: "used" } });
  } catch (error) {
    if ((error as { code?: string }).code === "P2002") return null; // the note was already used
    throw error;
  }
  await prisma.systemSetting.deleteMany({ where: { key: { startsWith: NONCE_KEY }, createdAt: { lt: new Date(Date.now() - 86_400_000) } } });
  await ensureOwner(prisma);
  if (!(await isBuilding())) await noteSwitch(null, OWNER_ID);
  return ownerIdentity();
}

/** Who the owner may act as: any active dummy account. `null` returns to the owner's own account. */
export async function testAs(userId: string | null) {
  await assertTestingWorkspace();
  if (!userId || userId === OWNER_ID) return ownerIdentity();
  return prisma.user.findFirst({ where: { id: userId, isActive: true, deletedAt: null }, select: { id: true, name: true, username: true, role: true } });
}

const ROLE = { SUPER_ADMIN: "Super Admin", REGIONAL_MANAGER: "Regional Manager", SALES_OFFICER: "Sales Officer", CUSTOM_ADMIN: "Custom Admin" } as const;
const describe = async (id: string) => {
  if (id === OWNER_ID) return "Super Admin (own account)";
  const user = await prisma.user.findUnique({ where: { id }, select: { name: true, role: true, designation: true, group: { select: { name: true } } } });
  return user ? `${user.name} (${[user.designation ?? ROLE[user.role], user.group?.name].filter(Boolean).join(", ")})` : "an account that no longer exists";
};
/** Notes a change of the active account: always the workspace owner's doing, whoever the session acted as. */
export async function noteSwitch(from: string | null, to: string) {
  if (from === to) return;
  const next = await describe(to);
  await prisma.auditLog.create({ data: { userId: OWNER_ID, action: "UPDATE", entity: SWITCH_ENTITY, entityId: to, summary: from ? `${await describe(from)} → ${next}` : `Opened from production → ${next}` } });
}
export const switchHistory = () => prisma.auditLog.findMany({ where: { entity: SWITCH_ENTITY }, orderBy: { createdAt: "desc" }, take: 25, select: { id: true, createdAt: true, summary: true } });

export async function testAsChoices() {
  const users = await prisma.user.findMany({
    where: { isActive: true, deletedAt: null, id: { not: OWNER_ID } },
    select: { id: true, name: true, role: true, designation: true, group: { select: { name: true } } },
    orderBy: { name: "asc" },
  });
  return users.map(({ group, ...user }) => ({ ...user, state: group?.name ?? null }));
}
