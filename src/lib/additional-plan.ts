import { figuresForMode, isQuantityMode, type FlexFigures, type PlanningMode } from "@/lib/calc";
import { storedLineFigures, type StoredSeasonalLine } from "@/lib/seasonal-line";

/**
 * Additional Plan rules shared by the server and the request screen. Pure.
 *
 * A request stores only the ADDITION. The official figure is read live while the request is open, and changes once — at final approval — by
 * exactly that addition.
 */
export type DealerType = "NEW" | "EXISTING";
/** BOTH: a monthly request whose additions also go onto the season target, with one approval. */
export type RequestPlanType = "SEASONAL" | "MONTHLY" | "BOTH";
/** Requests that change a month (alone, or together with the season target). */
export const changesMonth = (planType: RequestPlanType) => planType !== "SEASONAL";
/** Requests that change the season target (alone, or together with a month). */
export const changesSeason = (planType: RequestPlanType) => planType !== "MONTHLY";
/** One entry can serve both plans only when they count the same thing: quantities, or the same kind of value. */
export const sameUnit = (seasonalMode: PlanningMode, monthlyMode: PlanningMode) => (isQuantityMode(seasonalMode) ? isQuantityMode(monthlyMode) : seasonalMode === monthlyMode);

/**
 * The unit a request is entered in: the season's own mode. Monthly plans hold one quantity per month, so pack sizes become a total quantity; a
 * request for both is entered like the season (the season target needs the pack sizes) and the month receives their total.
 */
export function requestMode(planType: RequestPlanType, seasonalMode: PlanningMode, monthlyMode: PlanningMode): PlanningMode {
  if (changesSeason(planType)) return seasonalMode;
  return monthlyMode === "PACK_SIZE" ? "TOTAL_QUANTITY" : monthlyMode;
}

const storedMode = (l: StoredSeasonalLine): PlanningMode => l.inputMode ?? "PACK_SIZE";
export function storedValue(l: StoredSeasonalLine): number {
  return storedMode(l) === "PACK_SIZE" ? Object.values(l.packs).reduce((a, b) => a + b, 0) : l.inputValue ?? 0;
}

/** A stored line expressed as one value of `mode`; null when the stored figures cannot give it (an Amount has no quantity). */
export function valueInMode(l: StoredSeasonalLine, mode: PlanningMode): number | null {
  if (storedValue(l) === 0) return 0;
  const fig: FlexFigures = storedLineFigures(l);
  return mode === "AMOUNT" ? fig.amount : mode === "NBV" ? fig.nbv : fig.totalQty;
}

/** Decimal(14,4) columns: keep sums free of binary rounding noise. */
export const round4 = (n: number) => Math.round((n + Number.EPSILON) * 10_000) / 10_000;

export type SeasonalChange =
  /** no official target yet: the request becomes the target */
  | { kind: "set"; mode: PlanningMode; value: number; packs: Record<string, number> }
  /** same unit as the official line: add to what is stored */
  | { kind: "add-packs"; packs: Record<string, number> }
  | { kind: "add-value"; value: number }
  /** the official line is stored in another unit: restate it in the request's unit, plus the addition */
  | { kind: "restate"; mode: PlanningMode; value: number };

/** How a requested addition changes an official seasonal line. Null = the two units cannot be combined. The official rate always applies. */
export function seasonalChange(official: StoredSeasonalLine | null, addition: StoredSeasonalLine): SeasonalChange | null {
  const mode = storedMode(addition);
  const value = storedValue(addition);
  if (!official || storedValue(official) === 0) return { kind: "set", mode, value, packs: mode === "PACK_SIZE" ? addition.packs : {} };
  const officialMode = storedMode(official);
  if (officialMode === "PACK_SIZE" && mode === "PACK_SIZE") return { kind: "add-packs", packs: addition.packs };
  const priced = { ...addition, rate: official.rate, nbvPercent: official.nbvPercent };
  if (officialMode !== "PACK_SIZE") {
    const v = valueInMode(priced, officialMode);
    if (v !== null) return { kind: "add-value", value: round4(v) };
  }
  if (mode !== "PACK_SIZE") {
    const v = valueInMode(official, mode);
    if (v !== null) return { kind: "restate", mode, value: round4(v + value) };
  }
  return null;
}

/** What was typed as an addition. Blank adds nothing; a negative is refused; "ignore" is text that is not a number yet (a lone "-"). */
export function readAddition(text: string, badInput: boolean, whole: boolean): number | "negative" | "ignore" {
  if (badInput) return "ignore";
  const n = text.trim() === "" ? 0 : Number(text);
  if (!Number.isFinite(n)) return "ignore";
  if (n < 0) return "negative";
  return whole ? Math.floor(n) : n;
}

const UNKNOWN: FlexFigures = { totalQty: null, amount: null, nbv: null };
/**
 * Old total · Requested addition · Total after approval for one line, all in the request's unit and at the line's rate. `current` is null when
 * there is an approved target but it is stored in a unit that cannot give this one; that is unknown, never zero.
 */
export function changeFigures(mode: PlanningMode, current: number | null, addition: number, rate: number, nbvPercent: number) {
  return {
    current: current === null ? UNKNOWN : figuresForMode(mode, current, rate, nbvPercent),
    addition: figuresForMode(mode, addition, rate, nbvPercent),
    total: current === null ? UNKNOWN : figuresForMode(mode, round4(current + addition), rate, nbvPercent),
  };
}

export type MonthState = "AVAILABLE" | "CLOSED" | "NO_PLAN" | "NOT_APPROVED";
/** A month can take a request only while it is open and its Monthly Plan is approved. */
export function monthState(open: boolean, monthlyStatus: string | null): MonthState {
  if (!open) return "CLOSED";
  if (!monthlyStatus) return "NO_PLAN";
  return monthlyStatus === "APPROVED" ? "AVAILABLE" : "NOT_APPROVED";
}

/** One requested product with what is already planned around it (figures in the request's unit). */
export interface AdditionLine { dealer: string; product: string; addition: number; pending?: number; month?: { seasonTarget: number; plannedAllMonths: number };
  /** what the request changes; left out when there is no live plan to compare with (approved, closed season) */
  planType?: RequestPlanType }
export type AdditionWarning = { kind: "no_season"; dealer: string; products: string[] } | { kind: "over_season"; dealer: string; product: string; total: number; target: number } | { kind: "waiting"; dealer: string; product: string; quantity: number };
/**
 * Things to check before a request goes ahead. None of them stops it: planning above the season target, or asking twice, can be intended.
 * A product without a season target has nothing to compare with; a monthly request says so instead, once per dealer.
 */
export function additionWarnings(lines: AdditionLine[]): AdditionWarning[] {
  const monthOnly = new Map<string, string[]>();
  for (const line of lines) if (line.addition > 0 && line.planType === "MONTHLY" && !((line.month?.seasonTarget ?? 0) > 0)) monthOnly.set(line.dealer, [...monthOnly.get(line.dealer) ?? [], line.product]);
  const noSeason = [...monthOnly].map(([dealer, products]) => ({ kind: "no_season" as const, dealer, products }));
  return [...noSeason, ...lines.filter(line => line.addition > 0).flatMap(({ dealer, product, addition, pending, month, planType }): AdditionWarning[] => {
    const target = month ? round4(month.seasonTarget + (planType === "BOTH" ? addition : 0)) : 0;
    const total = month ? round4(month.plannedAllMonths + addition) : 0;
    return [
      ...(month && target > 0 && total > target ? [{ kind: "over_season" as const, dealer, product, total, target }] : []),
      ...(pending ? [{ kind: "waiting" as const, dealer, product, quantity: pending }] : []),
    ];
  })];
}

/** Reasons a request cannot go ahead. Each is a Labels key under sales_planning.additional.error. */
export type IssueCode = "seasonal_required" | "month_closed" | "month_not_approved" | "dealer_unverified" | "dealer_unavailable" | "dealer_empty"
  | "nothing_requested" | "season_closed" | "product_unavailable" | "mode_mismatch" | "month_mode_changed" | "units_differ";
export interface RequestIssue { code: IssueCode; vars: Record<string, string> }
