import { isQuantityMode, type PlanningMode } from "@/lib/calc";

/** Old Qty · Qty added by this request · Resulting qty. `null` = not known (shown as "—"). */
export interface RequestQuantities { old: number | null; added: number | null; result: number | null }

/**
 * One line of an Additional Plan request in quantities.
 *  • Old: no approved line → 0 (a genuinely new dealer or product: a confirmed zero target); an approved 0 → 0; otherwise the approved quantity, or unknown when the request's unit is
 *    an amount / NBV (no stored quantity) or the approved figure cannot be read in this unit.
 *  • Added: the requested quantity; in an amount / NBV request it is unknown unless nothing was asked (0).
 *  • Result: old + added, unknown when either is.
 */
export function requestQuantities(mode: PlanningMode, approved: { current: number | null } | null | undefined, requested: number): RequestQuantities {
  const quantity = isQuantityMode(mode);
  const old = !approved ? 0 : approved.current === 0 ? 0 : quantity ? approved.current : null;
  const added = quantity ? requested : requested > 0 ? null : 0;
  return { old, added, result: old === null || added === null ? null : old + added };
}

/** Sum of several parts: any unknown part makes that total unknown (never quietly too small). */
export function sumKnown(parts: readonly RequestQuantities[]): RequestQuantities {
  const sum = (k: keyof RequestQuantities) => parts.some((p) => p[k] === null) ? null : parts.reduce((n, p) => n + (p[k] ?? 0), 0);
  return { old: sum("old"), added: sum("added"), result: sum("result") };
}
