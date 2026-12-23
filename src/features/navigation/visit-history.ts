// Keep presentation choices with the browser entry that owns them. Report rows, query
// results and form drafts stay in their existing owners.
type Marker = { owner: string; id: string; previous: string | null };
type Visit = { values: Record<string, unknown>; scroll: number; panel?: string };
const emptyVisit = (): Visit => ({ values: {}, scroll: 0 });
const field = "planningVisit";

export class VisitHistory {
  private visits = new Map<string, Visit>();
  private listeners = new Set<() => void>();
  private marker: Marker | null = null;
  private pending: Visit | null = null;
  private activePath = "";
  private restoreScroll: (() => void) | undefined;
  /** Writes made while a closing panel is on its way Back. They belong to the entry underneath. Null when no close is pending. */
  private closing: { key: string; value: unknown; kind: "filter" | "step" | "panel" }[] | null = null;
  private closingTimer: ReturnType<typeof setTimeout> | undefined;
  constructor(private owner: string) {}
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  private notify = () => { for (const listen of this.listeners) listen(); };
  previous = () => this.marker?.previous ?? null;
  /** The address of the current browser entry. During Back it changes before the outgoing page has unmounted. */
  path = () => this.activePath;
  private current() { return this.marker ? this.visits.get(this.marker.id) : undefined; }
  read(key: string) { return this.current()?.values[key]; }
  write(key: string, value: unknown, kind: "filter" | "step" | "panel") {
    const visit = this.current();
    if (!visit) return;
    if (this.closing) {
      // The browser goes Back asynchronously. A second close must not leave the page.
      if (!(kind === "panel" && value === null)) this.closing.push({ key, value, kind });
      return;
    }
    if (Object.is(value, visit.values[key])) return;
    if (kind === "panel" && value === null && visit.panel === key) {
      this.closing = [];
      this.closingTimer = setTimeout(this.closed, 1000);
      window.history.back();
      return;
    }
    // Closing a panel in place, or moving an open panel to another record, stays on this entry.
    if (kind === "filter" || (kind === "panel" && (value === null || visit.panel === key))) {
      visit.values = { ...visit.values, [key]: value };
      this.notify();
      return;
    }
    this.pending = { values: { ...visit.values, [key]: value }, scroll: visit.scroll,
      panel: kind === "panel" ? key : undefined };
    try { window.history.pushState(window.history.state, ""); }
    finally { this.pending = null; }
  }
  private closed = () => {
    clearTimeout(this.closingTimer);
    const waiting = this.closing ?? [];
    this.closing = null;
    for (const { key, value, kind } of waiting) this.write(key, value, kind);
  };
  start() {
    const h = window.history;
    const href = () => window.location.pathname + window.location.search + window.location.hash;
    const newMarker = (previous: string | null): Marker => ({ owner: this.owner, id: crypto.randomUUID(), previous });
    const existing = (): Marker | null => {
      const candidate = h.state?.[field];
      return candidate?.owner === this.owner ? candidate : null;
    };
    const storageKey = "planning:visits:" + this.owner;
    try {
      const saved = sessionStorage.getItem(storageKey);
      if (saved) this.visits = new Map(JSON.parse(saved));
    } catch { /* Storage is optional. */ }
    this.marker = existing() ?? newMarker(null);
    this.activePath = window.location.pathname;
    if (!this.current()) this.visits.set(this.marker.id, emptyVisit());
    h.replaceState({ ...h.state, [field]: this.marker }, "");
    let attached = true;
    const main = document.querySelector("main");
    const captureScroll = () => {
      const visit = this.current();
      if (visit && main && !this.restoreScroll) visit.scroll = main.scrollTop;
    };
    const persist = () => {
      captureScroll();
      try { sessionStorage.setItem(storageKey, JSON.stringify([...this.visits].slice(-100))); }
      catch { /* Back and Forward still work in memory. */ }
    };
    const push = h.pushState;
    const replace = h.replaceState;
    const trackPush: History["pushState"] = (state, title, url) => {
      if (!attached) return push.call(h, state, title, url);
      // Route pushes can run after React has replaced the outgoing list with a shorter page.
      // Its last scroll event (or link click) owns the departure position.
      if (this.pending) captureScroll();
      const marker = newMarker(href());
      const before = this.current();
      push.call(h, { ...state, [field]: marker }, title, url);
      // A link that only changes the query keeps the page mounted, so it keeps its choices too.
      const samePage = this.activePath === window.location.pathname;
      const next = this.pending ?? { ...emptyVisit(), values: samePage && before ? before.values : {} };
      if (this.pending && before) next.scroll = before.scroll;
      this.restoreScroll?.();
      this.marker = marker;
      this.activePath = window.location.pathname;
      this.visits.set(marker.id, next);
      if (this.visits.size > 120) this.visits.delete(this.visits.keys().next().value!);
      queueMicrotask(this.notify);
    };
    const trackReplace: History["replaceState"] = (state, title, url) => {
      if (!attached) return replace.call(h, state, title, url);
      // Read the browser entry. Next may update its tree during a Back traversal.
      const marker = existing() ?? this.marker;
      replace.call(h, { ...state, [field]: marker }, title, url);
      if (marker && marker.id === this.marker?.id && this.activePath !== window.location.pathname) {
        this.visits.set(marker.id, emptyVisit());
        this.activePath = window.location.pathname;
        queueMicrotask(this.notify);
      }
    };
    const restore = () => {
      this.restoreScroll?.();
      this.marker = existing() ?? newMarker(null);
      this.activePath = window.location.pathname;
      if (!this.current()) this.visits.set(this.marker.id, emptyVisit());
      const target = this.current()!.scroll;
      if (main && target > 0) {
        // Wait for the returning list to grow past its skeleton. Stop immediately
        // when the user takes over scrolling.
        let frame = 0;
        const apply = () => { if (main.scrollTop !== target) main.scrollTop = target; };
        const observer = new ResizeObserver(() => { cancelAnimationFrame(frame); frame = requestAnimationFrame(apply); });
        const observeChildren = () => { for (const child of main.children) observer.observe(child); };
        observeChildren();
        const changes = new MutationObserver(() => { observeChildren(); cancelAnimationFrame(frame); frame = requestAnimationFrame(apply); });
        changes.observe(main, { childList: true, subtree: true });
        const stop = () => {
          cancelAnimationFrame(frame); clearTimeout(timer); changes.disconnect(); observer.disconnect();
          for (const event of ["wheel", "touchstart", "pointerdown", "keydown"]) window.removeEventListener(event, stop, true);
          this.restoreScroll = undefined;
        };
        const timer = setTimeout(stop, 2000);
        for (const event of ["wheel", "touchstart", "pointerdown", "keydown"]) window.addEventListener(event, stop, { passive: true, capture: true });
        this.restoreScroll = stop;
        frame = requestAnimationFrame(apply);
      }
      if (main && target === 0) main.scrollTop = 0;
      this.closed();
      this.notify();
    };
    h.pushState = trackPush;
    h.replaceState = trackReplace;
    main?.addEventListener("scroll", captureScroll, { passive: true });
    main?.addEventListener("click", captureScroll, true);
    window.addEventListener("popstate", restore);
    window.addEventListener("pagehide", persist);
    this.notify();
    return () => {
      attached = false;
      clearTimeout(this.closingTimer);
      this.closing = null;
      this.restoreScroll?.();
      if (h.pushState === trackPush) h.pushState = push;
      if (h.replaceState === trackReplace) h.replaceState = replace;
      main?.removeEventListener("scroll", captureScroll);
      main?.removeEventListener("click", captureScroll, true);
      window.removeEventListener("popstate", restore);
      window.removeEventListener("pagehide", persist);
    };
  }
}
