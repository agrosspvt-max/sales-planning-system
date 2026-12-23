"use client";

import { useEffect, useState, type RefObject } from "react";
import { cn } from "@/lib/utils";

/**
 * True while `sentinel` (the page header) is scrolled out of view AND the user's latest vertical scroll,
 * in any scroll area on the page, went up. Horizontal scrolling and tiny jitters are ignored.
 */
export function useScrollUpReveal(sentinel: RefObject<HTMLElement | null>) {
  const [offscreen, setOffscreen] = useState(false);
  const [scrollingUp, setScrollingUp] = useState(false);

  useEffect(() => {
    const element = sentinel.current;
    if (!element || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) => setOffscreen(!entry.isIntersecting));
    observer.observe(element);
    return () => observer.disconnect();
  }, [sentinel]);

  useEffect(() => {
    const lastTop = new WeakMap<Element, number>();
    const onScroll = (event: Event) => {
      const target = event.target === document ? document.scrollingElement : event.target;
      if (!(target instanceof Element)) return;
      const top = target.scrollTop;
      const previous = lastTop.get(target);
      lastTop.set(target, top);
      if (previous === undefined || Math.abs(top - previous) < 4) return;
      setScrollingUp(top < previous);
    };
    document.addEventListener("scroll", onScroll, { capture: true, passive: true });
    return () => document.removeEventListener("scroll", onScroll, { capture: true });
  }, []);

  return offscreen && scrollingUp;
}

/**
 * A slim bar pinned to the top of the page's scroll area that slides in when the user scrolls up (after the
 * page header has scrolled away) and hides again on scroll down, telling them which section they are in.
 * It takes no layout space.
 */
export function ScrollSectionBar({ visible, children }: { visible: boolean; children: React.ReactNode }) {
  return (
    <div data-section-bar className="sticky top-0 z-30 h-0">
      <div
        aria-hidden={!visible}
        className={cn(
          "absolute inset-x-0 top-0 flex items-center gap-1.5 rounded-b-md border-b bg-background/95 px-3 py-2 text-sm shadow-sm backdrop-blur transition-all duration-200",
          visible ? "translate-y-0 opacity-100" : "pointer-events-none -translate-y-full opacity-0",
        )}
      >
        {children}
      </div>
    </div>
  );
}
