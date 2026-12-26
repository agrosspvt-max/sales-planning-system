/** The way from production into the Testing Workspace: who gets a note, what the note is worth, and when there is no way in. */
import assert from "node:assert/strict";
import Module from "node:module";
import { siteUrl } from "./environment";
import { createHandoff, handoffSecret, readHandoff } from "./handoff";

class ApiError extends Error { constructor(public status: number, message: string) { super(message); } }

// The note: genuine, for two minutes only, only with the shared secret, and never the same twice.
const secret = "a".repeat(32), now = 1_800_000_000_000, note = createHandoff(secret, now);
assert.ok(readHandoff(note, secret, now + 119_000));
assert.equal(readHandoff(note, secret, now + 120_000), null, "expired");
assert.equal(readHandoff(createHandoff(secret, now + 600_000), secret, now), null, "dated ahead");
assert.equal(readHandoff(note, "b".repeat(32), now), null, "another secret");
assert.equal(readHandoff(`${note.slice(0, -2)}xx`, secret, now), null, "changed signature");
for (const bad of ["", "a", "a.b", `${note}.x`]) assert.equal(readHandoff(bad, secret, now), null);
assert.notEqual(readHandoff(note, secret, now), readHandoff(createHandoff(secret, now), secret, now));
assert.equal(handoffSecret("short"), null); assert.equal(handoffSecret(undefined), null);
assert.equal(siteUrl("https://testing.example.com/x"), "https://testing.example.com");
for (const bad of ["http://testing.example.com", "javascript:alert(1)", "", undefined]) assert.equal(siteUrl(bad), null);

async function main() {
  const OWNER = { userId: "owner", role: "SUPER_ADMIN", authenticationMethod: "credentials" };
  let session: typeof OWNER | null = OWNER;
  const user = async ({ where }: { where: { id: string } }) => (where.id === "owner" || where.id === "admin2" ? { role: "SUPER_ADMIN", isActive: true, deletedAt: null } : { role: "SALES_OFFICER", isActive: true, deletedAt: null });
  // Outside Next.js there is no session or database; the route and the owner check of Account Management are the real ones.
  const mocks: Record<string, unknown> = {
    "server-only": {}, "lib/audit": { writeAudit: async () => {} },
    "lib/http": { ApiError, invalidateAuthCache: () => {}, requireAuth: async () => { if (!session) throw new ApiError(401, "Not authenticated"); return session; } },
    "lib/prisma": { prisma: { accountManagementOwner: { findUnique: async () => ({ userId: "owner" }) }, user: { findUnique: user } } },
  };
  const loader = Module as unknown as { _load: (request: string, ...rest: unknown[]) => unknown }, load = loader._load;
  loader._load = function (request, ...rest) {
    const mock = mocks[request] ?? mocks[request.replace(/\.ts$/, "").replace(/^(@|.*\/src)\//, "")];
    return mock ?? load.call(this, request, ...rest);
  };
  const { GET } = await import("../../app/testing-workspace/route");
  const env = process.env as Record<string, string | undefined>;
  const settings = { TESTING_WORKSPACE_URL: "https://testing.example.com/some/page", TESTING_HANDOFF_SECRET: secret, APP_ENV: undefined as string | undefined };
  const set = (over: Partial<typeof settings> = {}) => { for (const [k, v] of Object.entries({ ...settings, ...over })) if (v === undefined) delete env[k]; else env[k] = v; };

  set();
  const opened = await GET(), target = new URL(opened.headers.get("location")!);
  assert.equal(opened.status, 307);
  assert.equal(target.origin + target.pathname, "https://testing.example.com/testing-access");
  assert.ok(readHandoff(target.searchParams.get("token")!, secret), "the owner gets a genuine note");
  assert.equal(opened.headers.get("cache-control"), "no-store"); assert.equal(opened.headers.get("referrer-policy"), "no-referrer");

  for (const [who, status] of [
    [null, 401], [{ ...OWNER, userId: "admin2" }, 403], [{ ...OWNER, userId: "rm1", role: "REGIONAL_MANAGER" }, 403], [{ ...OWNER, userId: "so1", role: "SALES_OFFICER" }, 403],
    [{ ...OWNER, userId: "ca1", role: "CUSTOM_ADMIN" }, 403], [{ ...OWNER, authenticationMethod: "admin-bypass" }, 403],
  ] as const) {
    session = who as typeof OWNER | null;
    const refused = await GET();
    assert.equal(refused.status, status, JSON.stringify(who)); assert.equal(refused.headers.get("location"), null);
  }
  session = OWNER;
  for (const over of [{ TESTING_WORKSPACE_URL: undefined }, { TESTING_WORKSPACE_URL: "http://testing.example.com" }, { TESTING_HANDOFF_SECRET: undefined }, { TESTING_HANDOFF_SECRET: "short" }, { APP_ENV: "testing" }]) {
    set(over); assert.equal((await GET()).status, 404, JSON.stringify(over));
  }
  console.log("Testing Workspace entry checks passed.");
}
void main();
