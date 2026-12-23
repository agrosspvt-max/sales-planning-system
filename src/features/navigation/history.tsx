"use client";

import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type SetStateAction } from "react";
import { usePathname, useRouter } from "next/navigation";
import { VisitHistory } from "./visit-history";

/** `path` is the page React is showing. It can lag behind the browser entry while a navigation is in progress. */
const Ctx = createContext<{ visits: VisitHistory; path: string } | null>(null);
const BackContext = createContext<(fallback?: string) => void>((fallback) => {
  if (fallback) window.location.replace(fallback);
  else window.history.back();
});
const noopSubscribe = () => () => {};
const absent = () => undefined;
const noPrevious = () => null;

export function NavHistoryProvider({ owner, children }: { owner: string; children: React.ReactNode }) {
  const [visits] = useState(() => new VisitHistory(owner));
  useLayoutEffect(() => visits.start(), [visits]);
  const router = useRouter();
  const path = usePathname();
  const value = useMemo(() => ({ visits, path }), [visits, path]);
  const back = useCallback((fallback?: string) => {
    if (visits.previous() || !fallback) router.back();
    else router.replace(fallback);
  }, [visits, router]);
  return <Ctx.Provider value={value}><BackContext.Provider value={back}>{children}</BackContext.Provider></Ctx.Provider>;
}

const resolve = <T,>(initial: T | (() => T)) => typeof initial === "function" ? (initial as () => T)() : initial;

/** Filters update this visit. A step or opened panel gets a real Back/Forward stop. */
export function useViewState<T>(key: string, initial: T | (() => T), kind: "filter" | "step" | "panel" = "filter"): [T, (update: SetStateAction<T>, action?: "filter" | "step" | "panel") => void] {
  const nav = useContext(Ctx), visits = nav?.visits, path = nav?.path;
  // The starting value belongs to its key: a new key (another table, another linked day) starts from its own.
  const [starting, setStarting] = useState(initial);
  const startKey = useRef(key);
  let fallback = starting;
  if (startKey.current !== key) {
    startKey.current = key;
    const own = fallback = resolve(initial);
    setStarting(() => own);
  }
  // While a navigation is in progress the browser entry already belongs to the other page: the outgoing page keeps
  // what it was showing, and never reads or writes that page's choices.
  const shown = useRef<{ key: string; value: unknown }>(undefined);
  const read = useCallback(() => {
    if (visits && visits.path() === path) shown.current = { key, value: visits.read(key) };
    return shown.current?.key === key ? shown.current.value : undefined;
  }, [key, visits, path]);
  const saved = useSyncExternalStore(visits?.subscribe ?? noopSubscribe, read, absent);
  const set = useCallback((update: SetStateAction<T>, action = kind) => {
    if (!visits) { setStarting(update); return; }
    if (visits.path() !== path) return;
    const stored = visits.read(key);
    const current = stored === undefined ? fallback : stored as T;
    const next = typeof update === "function" ? (update as (v: T) => T)(current) : update;
    if (!Object.is(current, next)) visits.write(key, next, action);
  }, [key, kind, visits, path, fallback]);
  return [saved === undefined ? fallback : saved as T, set];
}

export function useNavHistory() {
  const visits = useContext(Ctx)?.visits;
  const previous = useSyncExternalStore(visits?.subscribe ?? noopSubscribe, visits?.previous ?? noPrevious, noPrevious);
  return { previous, back: useContext(BackContext), canBack: previous !== null };
}
