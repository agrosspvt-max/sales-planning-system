import { random } from "./random";
import type { Company, DealerSpec, ProductSpec } from "./company";
import { seasonOf } from "./calendar";

/** What each dealer is planned to buy (pure). Plans are entered from these, and the Tally book sells around them, so both sides agree. */
const MONTH_WEIGHT = [0.12, 0.19, 0.22, 0.2, 0.16, 0.11];
/** State price lists differ a little from the master price. */
const PRICE: Record<string, number> = { MPE: 1, MPW: 1.03, CG: 0.98, UP: 1.05 };
export const statePrice = (product: ProductSpec, state: string) => Math.round(product.rate * (PRICE[state] ?? 1) * 4) / 4;

/** Whole litres or kilograms for the season. */
export function seasonTarget(company: Company, dealer: DealerSpec, product: ProductSpec, seasonFrom: string): number {
  const r = random(`${company.seed}:${dealer.id}:${product.name}:${seasonFrom}`);
  return Math.max(10, Math.round((dealer.size * (38_000 + r() * 90_000)) / product.rate / 5) * 5);
}
export function monthTarget(company: Company, dealer: DealerSpec, product: ProductSpec, month: string): number {
  const season = seasonOf(month);
  return Math.max(1, Math.round(seasonTarget(company, dealer, product, season.from) * MONTH_WEIGHT[season.months.indexOf(month)]!));
}
/** The season's quantity over the seven pack columns; powders are not sold in the smallest liquid packs. */
export function packSplit(total: number, unit: "LTR" | "KG", key: string): number[] {
  const r = random(key), liquid = unit === "LTR";
  const parts = [0.4 + r() * 0.2, 0.2, liquid ? 0.12 : 0.1, liquid ? 0.08 : 0, 0, 0, 0];
  const out = parts.map((p) => Math.floor(total * p));
  out[0]! += total - out.reduce((a, b) => a + b, 0);
  return out;
}
