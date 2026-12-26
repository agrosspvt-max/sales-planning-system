/**
 * Which copy of the site this is. The Testing Workspace is a separate deployment with its own database, built from
 * the `staging` branch with APP_ENV=testing. Production has APP_ENV unset and only holds the way in.
 */
type Env = Record<string, string | undefined>;

export const isTestingApp = (env: Env = process.env) => env.APP_ENV === "testing";

/** The other site's address, only when it is a plain https address (http for this computer). */
export function siteUrl(value: string | undefined): string | null {
  try {
    const url = new URL(value ?? "");
    return url.protocol === "https:" || ["localhost", "127.0.0.1"].includes(url.hostname) ? url.origin : null;
  } catch { return null; }
}
