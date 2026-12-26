import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * How production's owner opens the testing site: a signed note that lasts two minutes and works once. It carries
 * no name or account, only "the owner asked". The two sites share this one secret and nothing else.
 */
const LIFE_MS = 2 * 60_000;
const AUDIENCE = "sales-planning-testing";
const sign = (body: string, secret: string) => createHmac("sha256", secret).update(body).digest("base64url");
/** Too short to be a real secret counts as not configured. */
export const handoffSecret = (value: string | undefined) => (value && value.length >= 32 ? value : null);

export function createHandoff(secret: string, now = Date.now()): string {
  const body = Buffer.from(JSON.stringify({ a: AUDIENCE, n: randomBytes(18).toString("base64url"), e: now + LIFE_MS })).toString("base64url");
  return `${body}.${sign(body, secret)}`;
}

/** The note's one-time number, or null when it is not genuine, not for this site, or too old. */
export function readHandoff(token: string, secret: string, now = Date.now()): string | null {
  const [body, signature, extra] = token.split(".");
  if (!body || !signature || extra !== undefined) return null;
  const given = Buffer.from(signature), expected = Buffer.from(sign(body, secret));
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const note = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as { a?: unknown; n?: unknown; e?: unknown };
    if (note.a !== AUDIENCE || typeof note.n !== "string" || typeof note.e !== "number") return null;
    return note.e > now && note.e <= now + LIFE_MS ? note.n : null;
  } catch { return null; }
}
