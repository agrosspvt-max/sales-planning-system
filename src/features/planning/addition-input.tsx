"use client";

import { useId, useState } from "react";
import { cn } from "@/lib/utils";
import { readAddition } from "@/lib/additional-plan";
import { Input } from "@/components/ui/input";

/**
 * One "Quantity to Add" cell. Blank or zero adds nothing. A negative number is refused with its reason: it is never saved, and leaving the cell
 * brings back the last accepted value, so what is on screen is always what will be submitted.
 */
export function AdditionInput({ label, value, whole, disabled, negativeText, className, onValue }: {
  label: string; value: number; whole: boolean; disabled: boolean; negativeText: string; className?: string; onValue: (n: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [negative, setNegative] = useState(false);
  const errorId = useId();
  return <>
    <Input type="number" min={0} step={whole ? 1 : "0.01"} aria-label={label} disabled={disabled} placeholder="0" aria-invalid={negative || undefined} aria-describedby={negative ? errorId : undefined}
      className={cn("h-8", className, negative && "border-destructive focus-visible:ring-destructive")} value={draft ?? (value || "")}
      onChange={event => {
        setDraft(event.target.value);
        const read = readAddition(event.target.value, event.target.validity?.badInput ?? false, whole);
        setNegative(read === "negative");
        if (typeof read === "number") onValue(read);
      }}
      onBlur={() => setDraft(null)} />
    {negative && <div id={errorId} role="alert" className="whitespace-normal text-[10px] font-normal text-destructive">{negativeText}</div>}
  </>;
}
