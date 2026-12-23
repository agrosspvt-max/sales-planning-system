/**
 * Mount React components in a Node test WITH effects, unmount cleanups and re-renders (renderToStaticMarkup runs none of them, and the project has no DOM test
 * library). Only what react-dom needs to build and update a tree is implemented: no layout, no events. Tests read `text()` and call a control's own handler
 * through `props()`. Import this file before react-dom/client.
 */
class FakeNode {
  childNodes: FakeNode[] = [];
  parentNode: FakeNode | null = null;
  ownerDocument: unknown = null;
  data = "";
  constructor(public nodeType: number, public nodeName: string) {}
  get firstChild(): FakeNode | null { return this.childNodes[0] ?? null; }
  get lastChild(): FakeNode | null { return this.childNodes.at(-1) ?? null; }
  get nextSibling(): FakeNode | null { return this.parentNode?.childNodes[this.parentNode.childNodes.indexOf(this) + 1] ?? null; }
  get nodeValue() { return this.data; }
  set nodeValue(v: string) { this.data = v; }
  get textContent(): string { return this.nodeType === 3 ? this.data : this.childNodes.map((c) => c.textContent).join(""); }
  set textContent(v: string) { this.childNodes = []; if (v) this.appendChild(textNode(v)); }
  removeChild(c: FakeNode) { this.childNodes = this.childNodes.filter((x) => x !== c); c.parentNode = null; return c; }
  appendChild(c: FakeNode) { return this.insertBefore(c, null); }
  insertBefore(c: FakeNode, before: FakeNode | null) {
    c.parentNode?.removeChild(c);
    this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, c);
    c.parentNode = this;
    return c;
  }
  contains(n: FakeNode | null): boolean { for (let x = n; x; x = x.parentNode) if (x === this) return true; return false; }
  addEventListener() {}
  removeEventListener() {}
}
class FakeElement extends FakeNode {
  namespaceURI = "http://www.w3.org/1999/xhtml";
  attributes: Record<string, string> = {};
  style: Record<string, unknown> & { setProperty: () => void } = { setProperty: () => {} };
  value = "";
  constructor(public tagName: string) { super(1, tagName); }
  setAttribute(k: string, v: string) { this.attributes[k] = String(v); }
  setAttributeNS(_: string, k: string, v: string) { this.setAttribute(k, v); }
  removeAttribute(k: string) { delete this.attributes[k]; }
  getAttribute(k: string) { return this.attributes[k] ?? null; }
  hasAttribute(k: string) { return k in this.attributes; }
  /** <select> only. */
  get options() { return this.childNodes.filter((c) => c.nodeName === "OPTION"); }
}
const textNode = (v: string) => Object.assign(new FakeNode(3, "#text"), { data: v, ownerDocument: doc });
const element = (tag: string) => Object.assign(new FakeElement(tag.toUpperCase()), { ownerDocument: doc });
const doc = Object.assign(new FakeNode(9, "#document"), {
  createElement: element, createElementNS: (_: string, tag: string) => element(tag), createTextNode: textNode, activeElement: null, visibilityState: "visible",
});
class HTMLIFrameElement {}
const g = globalThis as Record<string, unknown>;
const win = Object.assign(globalThis, { HTMLIFrameElement, addEventListener() {}, removeEventListener() {}, getSelection: () => null });
g.window = win;
g.self = win;
g.document = Object.assign(doc, { defaultView: win, documentElement: element("html"), body: element("body") });
g.location = { protocol: "http:", href: "http://localhost/", pathname: "/", search: "" };

interface Fiber { type: unknown; memoizedProps: Record<string, unknown> | null; child: Fiber | null; sibling: Fiber | null }
export type Mounted = Awaited<ReturnType<typeof mount>>;
export async function mount(node: import("react").ReactNode) {
  const { createRoot } = await import("react-dom/client");
  const container = element("div");
  const root = createRoot(container as unknown as Element);
  root.render(node);
  await settle();
  const all = (n: FakeNode = container): FakeElement[] => n.childNodes.flatMap((c) => [...(c instanceof FakeElement ? [c] : []), ...all(c)]);
  return {
    text: () => container.textContent,
    find: (match: (e: FakeElement) => boolean) => all().filter(match),
    /** Props of the mounted React components that match, e.g. a dialog whose content is not drawn here. */
    components: (match: (props: Record<string, unknown>, name: string) => boolean) => {
      const found: Record<string, unknown>[] = [];
      const visit = (f: Fiber | null | undefined) => {
        for (; f; f = f.sibling) {
          if (typeof f.type === "function" && f.memoizedProps && match(f.memoizedProps, (f.type as { name: string }).name)) found.push(f.memoizedProps);
          visit(f.child);
        }
      };
      const key = Object.keys(container).find((k) => k.startsWith("__reactContainer$"))!;
      visit((container as unknown as Record<string, Fiber & { stateNode: { current: Fiber } }>)[key]!.stateNode.current);
      return found;
    },
    unmount: async () => { root.unmount(); await settle(); },
  };
}
/** The React props of a mounted element: its handlers, its value. */
export function props(e: object): Record<string, unknown> {
  const key = Object.keys(e).find((k) => k.startsWith("__reactProps$"))!;
  return (e as Record<string, Record<string, unknown>>)[key]!;
}
/** Let React, React Query (setTimeout 0 batches) and pending promises finish. */
export async function settle() { for (let i = 0; i < 12; i++) await new Promise((r) => setTimeout(r, 1)); }
