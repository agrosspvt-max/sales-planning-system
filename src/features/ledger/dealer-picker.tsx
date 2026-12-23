"use client";

/** Chooses one of the given dealers. All of them can be reached by scrolling; typing narrows the list at once. */
import * as React from "react";
import { ChevronDown, Search } from "lucide-react";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { searchDealers } from "./dealer-filter";
import type { LedgerDealerOption } from "./types";

export const dealerListQuery = {
  queryKey: ["ledger-dealers"] as const,
  queryFn: () => api.get<{ dealers: LedgerDealerOption[] }>("/api/dealer-ledger/dealers"),
  staleTime: 5 * 60_000,
};

/** Rows drawn at a time; the next ones are added as the list is scrolled. */
const STEP = 60;

export function DealerPicker({ dealers, error, onRetry, value, label, placeholder, searchPlaceholder, onChange }: {
  /** Undefined while loading. */
  dealers: LedgerDealerOption[] | undefined;
  error: string | null;
  onRetry: () => void;
  value: string;
  /** The selected dealer's name. */
  label: string;
  placeholder: string;
  searchPlaceholder: string;
  onChange: (dealer: LedgerDealerOption) => void;
}) {
  const id = React.useId();
  const [open, setOpen] = React.useState(false);
  const [typed, setTyped] = React.useState("");
  const [active, setActive] = React.useState(0);
  const [drawn, setDrawn] = React.useState(STEP);
  const box = React.useRef<HTMLDivElement>(null);
  const trigger = React.useRef<HTMLButtonElement>(null);
  const list = React.useRef<HTMLUListElement>(null);

  React.useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (!box.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  const found = React.useMemo(() => (open ? searchDealers(dealers ?? [], typed) : []), [open, dealers, typed]);
  const restart = () => { setActive(0); setDrawn(STEP); list.current?.scrollTo({ top: 0 }); };
  const close = () => { setOpen(false); setTyped(""); restart(); trigger.current?.focus(); };
  const pick = (dealer: LedgerDealerOption) => { onChange(dealer); close(); };
  const move = (next: number) => {
    setActive(next);
    if (next >= drawn - 1) setDrawn(next + STEP);
    document.getElementById(`${id}-${next}`)?.scrollIntoView({ block: "nearest" });
  };

  return (
    <div ref={box} className="relative">
      <button
        ref={trigger} type="button" aria-haspopup="listbox" aria-expanded={open} onClick={() => (open ? close() : (restart(), setTyped(""), setOpen(true)))}
        className="flex h-9 w-full items-center justify-between gap-2 rounded-md border border-input bg-background px-3 text-left text-sm shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className={cn("truncate", !value && "text-muted-foreground")}>{value ? label : placeholder}</span>
        <ChevronDown className="h-4 w-4 shrink-0 opacity-60" aria-hidden />
      </button>
      {open && (
        <div className="absolute left-0 top-10 z-40 w-[min(28rem,calc(100vw-2rem))] rounded-md border bg-popover text-popover-foreground shadow-lg">
          <div className="flex items-center gap-2 border-b px-2">
            <Search className="h-4 w-4 shrink-0 opacity-60" aria-hidden />
            <input
              autoFocus value={typed} onChange={(e) => { setTyped(e.target.value); restart(); }} placeholder={searchPlaceholder} aria-label={searchPlaceholder}
              role="combobox" aria-expanded aria-controls={`${id}-list`} aria-activedescendant={found[active] ? `${id}-${active}` : undefined}
              className="h-10 w-full bg-transparent text-base outline-none md:text-sm"
              onKeyDown={(e) => {
                if (e.key === "Escape") { e.preventDefault(); close(); }
                else if (e.key === "ArrowDown") { e.preventDefault(); move(Math.max(0, Math.min(found.length - 1, active + 1))); }
                else if (e.key === "ArrowUp") { e.preventDefault(); move(Math.max(0, active - 1)); }
                else if (e.key === "Enter" && found[active]) { e.preventDefault(); pick(found[active]); }
                else if (e.key === "Tab") setOpen(false);
              }}
            />
          </div>
          <ul
            ref={list} id={`${id}-list`} role="listbox" className="max-h-72 overflow-y-auto py-1"
            onScroll={(e) => {
              const el = e.currentTarget;
              if (drawn < found.length && el.scrollHeight - el.scrollTop - el.clientHeight < 600) setDrawn(drawn + STEP);
            }}
          >
            {!dealers && !error && <li className="px-3 py-2 text-sm text-muted-foreground">Loading dealers…</li>}
            {!dealers && error && (
              <li className="px-3 py-2 text-sm text-destructive">
                {error}{" "}
                <button type="button" className="underline" onClick={onRetry}>Retry</button>
              </li>
            )}
            {dealers && !found.length && <li className="px-3 py-2 text-sm text-muted-foreground">{typed.trim() ? "No dealer matches that search." : "No dealers to show."}</li>}
            {found.slice(0, drawn).map((dealer, i) => (
              <li
                key={dealer.id} id={`${id}-${i}`} role="option" aria-selected={dealer.id === value} aria-setsize={found.length} aria-posinset={i + 1}
                onClick={() => pick(dealer)} onMouseMove={() => setActive(i)}
                className={cn("cursor-pointer px-3 py-2", i === active && "bg-accent", dealer.id === value && "font-semibold")}
              >
                <div className="text-sm">{dealer.name}{dealer.inactive && <span className="ml-1 text-xs text-muted-foreground">(inactive)</span>}</div>
                <div className="text-xs font-normal text-muted-foreground">{[dealer.place, dealer.mobile, dealer.officer].filter(Boolean).join(" · ")}</div>
              </li>
            ))}
          </ul>
          {dealers && <div role="status" className="border-t px-3 py-1.5 text-xs text-muted-foreground">{found.length} {found.length === 1 ? "dealer" : "dealers"}</div>}
        </div>
      )}
    </div>
  );
}
