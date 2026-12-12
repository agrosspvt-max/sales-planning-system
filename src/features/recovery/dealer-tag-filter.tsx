"use client";
import { ChevronDown } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { recoveryDealerFilters, type RecoveryDealerFilter } from "./quality";

/** The selected tags as shown on the button: "All dealers", the names (up to two), or "N tags". */
export function dealerTagSummary(selected: readonly string[]): string {
  if (selected.length === 0) return "All dealers";
  const names = recoveryDealerFilters.filter((f) => selected.includes(f.value)).map((f) => f.label);
  return names.length <= 2 ? names.join(", ") : `${names.length} tags`;
}

/** Dealer Tag filter — multi-select (any of the ticked tags). Shared by Recovery Planning (Month / Week View) and the Recovery Quality report. */
export function DealerTagFilter({ value, onChange, label = "Dealer Tag", className }: {
  value: readonly RecoveryDealerFilter[]; onChange: (next: RecoveryDealerFilter[]) => void; label?: string; className?: string;
}) {
  const toggle = (tag: RecoveryDealerFilter) => {
    const next = value.includes(tag) ? value.filter((v) => v !== tag) : [...value, tag];
    onChange(recoveryDealerFilters.map((f) => f.value).filter((v) => next.includes(v)));
  };
  return (
    <div className={className ?? "flex flex-col gap-1 text-sm"} data-dealer-tag-filter>
      <span>{label}</span>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button" aria-label={`${label}: ${dealerTagSummary(value)}`} className="flex h-9 min-w-40 items-center justify-between gap-2 rounded-md border border-input bg-background px-2 text-left text-sm">
            <span className="truncate">{dealerTagSummary(value)}</span><ChevronDown className="h-4 w-4 shrink-0 opacity-60" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="min-w-44">
          {recoveryDealerFilters.map((f) => (
            <DropdownMenuItem key={f.value} role="menuitemcheckbox" aria-checked={value.includes(f.value)} onSelect={(e) => { e.preventDefault(); toggle(f.value); }}>
              <input type="checkbox" readOnly tabIndex={-1} aria-hidden checked={value.includes(f.value)} /> {f.label}
            </DropdownMenuItem>
          ))}
          <DropdownMenuItem className="mt-1 border-t" disabled={value.length === 0} onSelect={() => onChange([])}>All dealers (clear)</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
