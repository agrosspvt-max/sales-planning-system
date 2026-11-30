import type { SalesMeasure } from "./dealer-sales-bills";

type IntegerMeasure = { quantity: bigint; amount: bigint; units?: Map<string, bigint> };
const scaled = (value: number, places: number) => BigInt(value.toFixed(places).replace(".", ""));
const empty = (): IntegerMeasure => ({ quantity: 0n, amount: 0n });
const numbers = (value: IntegerMeasure): SalesMeasure => ({
  quantity: (value.units?.size ?? 0) > 1 ? 0 : Number(value.quantity) / 1_000_000,
  ...(value.units ? { units: [...value.units].map(([unit, quantity]) => ({ unit, quantity: Number(quantity) / 1_000_000 })) } : {}),
  amount: Number(value.amount) / 100,
});
export function sameSalesMeasure(left: SalesMeasure, right: SalesMeasure) {
  return (
    scaled(left.quantity, 6) === scaled(right.quantity, 6) &&
    scaled(left.amount, 2) === scaled(right.amount, 2)
  );
}
export function sumSalesMeasures(values: SalesMeasure[]): SalesMeasure {
  const units = new Map<string, bigint>();
  for (const value of values) for (const entry of value.units ?? [])
    units.set(entry.unit, (units.get(entry.unit) ?? 0n) + scaled(entry.quantity, 6));
  return numbers({
    ...values.reduce(
      (sum, value) => ({
        quantity: sum.quantity + scaled(value.quantity, 6),
        amount: sum.amount + scaled(value.amount, 2),
      }),
      empty(),
    ),
    ...(units.size ? { units } : {}),
  });
}
