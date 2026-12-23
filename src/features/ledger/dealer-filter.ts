/** The linked State, Sales Officer and Dealer filters. State and officer are those of the dealer's current owner. */
import type { LedgerDealerOption } from "./types";

/** Filter value for dealers without an officer, or whose officer has no state. "" means no filter. */
export const NONE = "none";

export interface DealerFilter {
  stateId: string;
  officerId: string;
}
export interface FilterOption {
  value: string;
  label: string;
}

const stateOf = (d: LedgerDealerOption) => d.stateId || NONE;
const officerOf = (d: LedgerDealerOption) => d.officerId || NONE;

function options(entries: Iterable<[string, string]>, none: string): FilterOption[] {
  const byValue = new Map(entries);
  const missing = byValue.delete(NONE);
  const list = [...byValue].map(([value, label]) => ({ value, label }));
  list.sort((a, b) => a.label.localeCompare(b.label) || a.value.localeCompare(b.value));
  return missing ? [...list, { value: NONE, label: none }] : list;
}

export const stateOptions = (dealers: LedgerDealerOption[]) =>
  options(dealers.map((d) => [stateOf(d), d.state]), "No state");

/** Only officers of the chosen state. */
export const officerOptions = (dealers: LedgerDealerOption[], stateId: string) =>
  options(dealers.filter((d) => !stateId || stateOf(d) === stateId).map((d) => [officerOf(d), d.officer]), "Unassigned");

export const inFilter = (d: LedgerDealerOption, f: DealerFilter) =>
  (!f.stateId || stateOf(d) === f.stateId) && (!f.officerId || officerOf(d) === f.officerId);

/** A choice that no dealer in the list has any more (an officer who left, say) is dropped, so it cannot hide everything. */
export function validFilter(dealers: LedgerDealerOption[], f: DealerFilter): DealerFilter {
  const stateId = dealers.some((d) => stateOf(d) === f.stateId) ? f.stateId : "";
  return { stateId, officerId: dealers.some((d) => officerOf(d) === f.officerId && inFilter(d, { stateId, officerId: "" })) ? f.officerId : "" };
}

/** Another state drops an officer who is not in it. */
export const withState = (dealers: LedgerDealerOption[], f: DealerFilter, stateId: string): DealerFilter =>
  validFilter(dealers, { ...f, stateId });

/** Choosing an officer also shows that officer's state. */
export function withOfficer(dealers: LedgerDealerOption[], f: DealerFilter, officerId: string): DealerFilter {
  const states = new Set(dealers.filter((d) => officerId && officerOf(d) === officerId).map(stateOf));
  return { stateId: !f.stateId && states.size === 1 ? [...states][0] : f.stateId, officerId };
}

/** Every typed word must appear somewhere in the dealer's name, place, mobile, officer or Tally names. */
export function searchDealers(dealers: LedgerDealerOption[], typed: string) {
  const words = typed.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return dealers;
  return dealers.filter((d) => {
    const text = [d.name, d.place, d.mobile, d.officer, ...d.tallyNames].join("\n").toLowerCase();
    return words.every((word) => text.includes(word));
  });
}
