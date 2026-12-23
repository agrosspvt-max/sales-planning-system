import assert from "node:assert/strict";
import { VisitHistory } from "./visit-history";
import { routeParent } from "./route-parents";

// Exercise the same public History calls used by the router. Keep its opaque
// route tree in every entry so these checks also catch accidental replacement.
const events = new EventTarget();
const location = new URL("https://planning.example/planning/sales");
const entries = [{ state: { __NA: true }, url: location.href }];
let index = 0;
function move(delta: number) {
  index += delta;
  location.href = entries[index].url;
  events.dispatchEvent(new Event("popstate"));
}
const history = {
  get state() { return entries[index].state; },
  pushState(state: typeof entries[number]["state"], _: string, url?: string) {
    location.href = new URL(url ?? location.href, location).href;
    entries.splice(++index, Infinity, { state, url: location.href });
  },
  replaceState(state: typeof entries[number]["state"], _: string, url?: string) {
    location.href = new URL(url ?? location.href, location).href;
    entries[index] = { state, url: location.href };
  },
  back: () => move(-1),
};
Object.assign(globalThis, {
  window: Object.assign(events, { history, location }),
  document: { querySelector: () => null },
  sessionStorage: { getItem: () => null, setItem: () => {} },
});
const navigation = new VisitHistory("officer");
const stop = navigation.start();
assert.equal(navigation.previous(), null);
navigation.write("expanded", ["monthly", "seasonal"], "filter");
history.replaceState({ __NA: true }, "", "?stage=create");
assert.equal(entries.length, 1);
history.pushState({ __NA: true }, "", "/planning/group/region");
assert.equal(navigation.previous(), "/planning/sales?stage=create");
assert.equal(navigation.read("expanded"), undefined);
navigation.write("mode", "recovery", "step");
navigation.write("month", "2026-12", "filter");
navigation.write("officer", "SO1", "panel");
assert.equal(entries.length, 4);
assert.equal(history.state.__NA, true);
navigation.write("officer", null, "panel");
assert.equal(navigation.read("officer"), undefined);
assert.equal(navigation.read("month"), "2026-12");
move(1);
assert.equal(navigation.read("officer"), "SO1");
move(-3);
assert.deepEqual(navigation.read("expanded"), ["monthly", "seasonal"]);
move(1);
assert.equal(navigation.read("mode"), undefined);
history.pushState({ __NA: true }, "", "/planning/sales");
assert.equal(entries.length, 3);
assert.equal(navigation.read("expanded"), undefined, "a new visit starts independently");

// Closing a panel is one step Back, however many times the close is requested, and choices made in the
// same click land on the page underneath. The browser goes Back asynchronously, as here.
const goBack = history.back;
let pendingBacks = 0;
history.back = () => { pendingBacks++; };
navigation.write("announcement", "A", "panel");
assert.equal(entries.length, 4);
navigation.write("announcement", "B", "panel");
assert.equal(entries.length, 4, "moving an open panel to another record adds no Back step");
navigation.write("announcement", null, "panel");
navigation.write("announcement", null, "panel");
navigation.write("status", "approved", "filter");
assert.equal(pendingBacks, 1, "a second close never leaves the page");
history.back = goBack;
move(-1);
assert.equal(navigation.path(), "/planning/sales");
assert.equal(navigation.read("announcement"), undefined);
assert.equal(navigation.read("status"), "approved");

// A link that only changes the query keeps the mounted page's choices; Back restores the earlier ones.
history.pushState({ __NA: true }, "", "/planning/sales?tab=history");
assert.equal(navigation.read("status"), "approved");
navigation.write("status", "draft", "filter");
move(-1);
assert.equal(navigation.read("status"), "approved");
stop();
const nextUser = new VisitHistory("other");
const cleanup = nextUser.start();
assert.equal(nextUser.previous(), null);
assert.equal(nextUser.read("officer"), undefined);
cleanup();
for (const name of ["create", "auto-tasks", "approvals", "calendar"]) assert.equal(routeParent("/planning/" + name), "/dashboard");
console.log("Browser entries preserve filters, independent visits, panels, forward history, router state and account boundaries.");
