"use client";

/** Searches the dealers the signed-in user may see. The list is fetched as they type, never all at once. */
import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, Search } from "lucide-react";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import type { LedgerDealerOption } from "./types";

export interface DealerSearch {
  total: number;
  dealers: LedgerDealerOption[];
}

export const dealerSearchQuery = (q: string) => ({
  queryKey: ["ledger-dealers", q] as const,
  queryFn: () => api.get<DealerSearch>(`/api/dealer-ledger/dealers?q=${encodeURIComponent(q)}`),
});

export function DealerPicker({ value, label, placeholder, searchPlaceholder, onChange }: {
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
  const [query, setQuery] = React.useState("");
  const [active, setActive] = React.useState(0);
  const box = React.useRef<HTMLDivElement>(null);
  const trigger = React.useRef<HTMLButtonElement>(null);

  React.useEffect(() => {
    const timer = window.setTimeout(() => { setQuery(typed.trim()); setActive(0); }, 250);
    return () => window.clearTimeout(timer);
  }, [typed]);
  React.useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (!box.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  const result = useQuery({ ...dealerSearchQuery(query), enabled: open });
  const options = result.data?.dealers ?? [];
  const close = () => { setOpen(false); setTyped(""); setQuery(""); setActive(0); trigger.current?.focus(); };
  const pick = (dealer: LedgerDealerOption) => { onChange(dealer); close(); };
  const move = (next: number) => {
    setActive(next);
    document.getElementById(`${id}-${next}`)?.scrollIntoView({ block: "nearest" });
  };

  return (
    <div ref={box} className="relative">
      <button
        ref={trigger} type="button" aria-haspopup="listbox" aria-expanded={open} onClick={() => (open ? close() : setOpen(true))}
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
              autoFocus value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={searchPlaceholder} aria-label={searchPlaceholder}
              role="combobox" aria-expanded aria-controls={`${id}-list`} aria-activedescendant={options[active] ? `${id}-${active}` : undefined}
              className="h-10 w-full bg-transparent text-base outline-none md:text-sm"
              onKeyDown={(e) => {
                if (e.key === "Escape") { e.preventDefault(); close(); }
                else if (e.key === "ArrowDown") { e.preventDefault(); move(Math.min(options.length - 1, active + 1)); }
                else if (e.key === "ArrowUp") { e.preventDefault(); move(Math.max(0, active - 1)); }
                else if (e.key === "Enter" && options[active]) { e.preventDefault(); pick(options[active]); }
                else if (e.key === "Tab") setOpen(false);
              }}
            />
          </div>
          <ul id={`${id}-list`} role="listbox" className="max-h-72 overflow-y-auto py-1">
            {result.isPending && <li className="px-3 py-2 text-sm text-muted-foreground">Searching…</li>}
            {result.isError && (
              <li className="px-3 py-2 text-sm text-destructive">
                {(result.error as Error).message}{" "}
                <button type="button" className="underline" onClick={() => result.refetch()}>Retry</button>
              </li>
            )}
            {result.data && !options.length && <li className="px-3 py-2 text-sm text-muted-foreground">{query ? "No dealer matches that search." : "No dealers are assigned to you."}</li>}
            {options.map((dealer, i) => (
              <li
                key={dealer.id} id={`${id}-${i}`} role="option" aria-selected={dealer.id === value}
                onClick={() => pick(dealer)} onMouseMove={() => setActive(i)}
                className={cn("cursor-pointer px-3 py-2", i === active && "bg-accent", dealer.id === value && "font-semibold")}
              >
                <div className="text-sm">{dealer.name}{dealer.inactive && <span className="ml-1 text-xs text-muted-foreground">(inactive)</span>}</div>
                <div className="text-xs font-normal text-muted-foreground">{[dealer.place, dealer.mobile, dealer.officer].filter(Boolean).join(" · ")}</div>
              </li>
            ))}
            {result.data && result.data.total > options.length && (
              <li className="px-3 py-2 text-xs text-muted-foreground">Showing {options.length} of {result.data.total}. Type to narrow the list.</li>
            )}
          </ul>
        </div>
      )}
    </div>
  );
}
