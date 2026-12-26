/**
 * Regression: a page change must finish when its data arrives while React is rendering it. Uses the React copy bundled
 * in Next, which is the one app pages run on. See scripts/patch-next-react.mjs.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { settle } from "@/features/planning/test-mount";

const require = createRequire(import.meta.url);
type Callback = () => void;

async function main() {
  const React = require("next/dist/compiled/react") as typeof import("react");
  const { createRoot } = require("next/dist/compiled/react-dom/client") as typeof import("react-dom/client");

  // Two pieces of page data. Asking for the second while the page is rendering makes both arrive at that moment, as
  // happens when the server's answer has been received but not yet read.
  const waiting: Callback[] = [];
  const piece = (arriveWhenAsked: boolean) => {
    const data = { status: "pending", value: undefined as string | undefined, asked: 0, then(done: Callback) {
      data.asked++;
      waiting.push(done);
      // React's own bookkeeping asks first; the last request is the one that wakes the page change.
      if (arriveWhenAsked && done.name.startsWith("bound ")) {
        for (const d of [first, second]) { d.status = "fulfilled"; d.value = "ready"; }
        for (const wake of waiting.splice(0)) wake();
      }
    } };
    return data;
  };
  const first = piece(false), second = piece(true);
  const Piece = ({ data }: { data: typeof first }) => React.use(data as unknown as Promise<string>) as string;

  let open!: Callback;
  function App() {
    const [page, setPage] = React.useState("old");
    open = () => React.startTransition(() => setPage("new"));
    return page === "old" ? "old page" : [React.createElement(Piece, { key: 1, data: first }), React.createElement(Piece, { key: 2, data: second })];
  }
  const container = document.createElement("div");
  createRoot(container).render(React.createElement(App));
  await settle();
  assert.equal(container.textContent, "old page");
  open();
  await settle();
  assert.ok(second.asked > 0 && second.status === "fulfilled", "the data arrived during the render");
  assert.equal(container.textContent, "readyready", "the page change finished");
}

main().then(() => {
  if (process.env.NODE_ENV !== "production") {
    // The production files are separate code: check them too.
    execFileSync(process.execPath, [...process.execArgv, process.argv[1]!], { stdio: "inherit", env: { ...process.env, NODE_ENV: "production" } });
    console.log("next-react-wakeup: ok");
  }
}).catch((e) => { console.error(e); process.exit(1); });
