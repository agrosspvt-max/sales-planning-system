/**
 * Opens the Testing Workspace before production has its menu entry: `npm run testing:open`.
 * Asks for the testing site's address and the shared secret (not shown, not stored), and opens a link that lasts two
 * minutes and works once, exactly as the menu entry does.
 */
import { execFileSync } from "node:child_process";
import { createInterface } from "node:readline";
import { createHandoff, handoffSecret } from "../src/features/testing/handoff";
import { siteUrl } from "../src/features/testing/environment";

function ask(question: string, hidden = false) {
  return new Promise<string>((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl.question(question, (answer) => { rl.close(); if (hidden) process.stdout.write("\n"); resolve(answer.trim()); });
    if (hidden) (rl as unknown as { _writeToOutput: (text: string) => void })._writeToOutput = () => {};
  });
}

async function main() {
  const address = siteUrl(process.env.TESTING_WORKSPACE_URL ?? (await ask("Address of the testing site (https://...): ")));
  if (!address) throw new Error("That is not a valid https address.");
  const secret = handoffSecret(process.env.TESTING_HANDOFF_SECRET ?? (await ask("TESTING_HANDOFF_SECRET (stays hidden while you paste it): ", true)));
  if (!secret) throw new Error("The secret must have 32 characters or more.");
  const link = new URL("/testing-access", address);
  link.searchParams.set("token", createHandoff(secret));
  if (process.argv.includes("--print")) console.log(link.href);
  else { execFileSync("open", [link.href]); console.log("Opened in your browser."); }
}
main().catch((error) => { console.error((error as Error).message); process.exitCode = 1; });
