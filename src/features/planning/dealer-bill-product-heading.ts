"use client";

import { useEffect, useRef, useState } from "react";

export function productHeadingAt(
  tables: { id: string; top: number; bottom: number }[],
  stickyTop: number,
  headingHeight: number,
) {
  return tables.find(table => table.top <= stickyTop && table.bottom > stickyTop + headingHeight)?.id ?? null;
}

/** One pinned heading follows the product table currently crossing the drawer's top. */
export function useBillProductHeading() {
  const rootRef = useRef<HTMLDivElement>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const scroller = root.closest<HTMLElement>('[role="tabpanel"]');
    let frame = 0;
    const update = () => {
      frame = 0;
      const top = scroller?.getBoundingClientRect().top ?? 0;
      // Measure the source heading so swapping the pinned row cannot shift this threshold.
      const height = root.querySelector('[data-bill-products] thead')?.getBoundingClientRect().height ?? 40;
      const tables = [...root.querySelectorAll<HTMLElement>('[data-bill-products]')].map(table => {
        const rect = table.getBoundingClientRect();
        return { id: table.dataset.billProducts!, top: rect.top, bottom: rect.bottom };
      });
      const next = productHeadingAt(tables, top, height);
      setActiveId(previous => previous === next ? previous : next);
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
    const observer = new ResizeObserver(schedule);
    observer.observe(root);
    if (scroller) observer.observe(scroller);
    const scrollTarget = scroller ?? window;
    scrollTarget.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    schedule();
    return () => {
      observer.disconnect();
      scrollTarget.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      cancelAnimationFrame(frame);
    };
  }, []);
  return { rootRef, activeId };
}
