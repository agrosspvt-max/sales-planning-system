/**
 * Page changes that silently never happen: a React bug, fixed here until the project moves to Next 16.
 *
 * App pages run on the React copy bundled inside Next, not on the "react-dom" package. In the copy shipped by every
 * Next 15.5 release, a "data is ready" signal that arrives while React is already rendering a suspended page change is
 * thrown away. React then waits for a signal that never comes: the server has answered, but the address and page stay
 * as they were until the next click. Newer React (Next 16.5) records the signal instead; this applies that same change.
 *
 * Runs after every install and before every build, and does nothing when the fix is already present. It stops with an
 * error if it does not recognise the code, so that an upgrade cannot quietly bring the bug back.
 */
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const COMPILED = path.join(ROOT, "node_modules/next/dist/compiled");

// The same statement as written in the production and in the development files.
const BROKEN = /\? (0 === \(executionContext & 2\)|\(executionContext & RenderContext\) === NoContext) &&\s+prepareFreshStack\(root, 0\)(\s+): \(workInProgressRootPingedLanes \|= pingedLanes\)/g;
const FIXED = /\? (0 === \(executionContext & 2\)|\(executionContext & RenderContext\) === NoContext)\s+\? prepareFreshStack\(root, 0\)\s+: \(workInProgressRootPingedLanes \|= pingedLanes\)\s+: \(workInProgressRootPingedLanes \|= pingedLanes\)/;

let changed = 0;
for (const pkg of ["react-dom", "react-dom-experimental"]) {
  const dir = path.join(COMPILED, pkg, "cjs");
  const files = readdirSync(dir).filter((f) => /^react-dom-(client|profiling)\..*\.js$/.test(f));
  if (!files.length) throw new Error(`patch-next-react: no React client files in ${dir}`);
  for (const name of files) {
    const file = path.join(dir, name);
    const source = readFileSync(file, "utf8");
    if (FIXED.test(source)) continue;
    const found = source.match(BROKEN)?.length ?? 0;
    if (found !== 1) {
      throw new Error(`patch-next-react: ${path.relative(ROOT, file)} has changed (${found} matches). Check whether this Next version still drops wake-ups in pingSuspendedRoot, then update or remove this script.`);
    }
    const next = source.replace(BROKEN, (_, idle, gap) => `? ${idle}${gap}  ? prepareFreshStack(root, 0)${gap}  : (workInProgressRootPingedLanes |= pingedLanes)${gap}: (workInProgressRootPingedLanes |= pingedLanes)`);
    writeFileSync(file + ".tmp", next);
    renameSync(file + ".tmp", file);
    changed++;
  }
}
// The build cache trusts a package's version number and would go on using the React it compiled before this change.
const cache = path.join(ROOT, ".next/cache/webpack");
if (changed && existsSync(cache)) rmSync(cache, { recursive: true, force: true });
console.log(changed ? `patch-next-react: fixed ${changed} files` : "patch-next-react: already fixed");
