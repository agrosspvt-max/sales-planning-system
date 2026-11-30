import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { testLoader } from "../dealer-tags/test-loader";
import { isExcludedSalesProduct, salesReportingSummary } from "@/features/tally/sales-reporting-products";
import { dealerSalesBreakdown, sameSalesMeasure, sumSalesMeasures } from "./dealer-sales-breakdown";
import type { DealerSalesBill } from "./dealer-sales-bills";
import { dealerBillFinancials, dealerBillTotals } from "./dealer-bill-presentation";
import type { TerritoryDealerSummary } from "./group-dealer-summary";

const bill = (
  id: string,
  family: string,
  type: string,
  productId: string,
  quantity: number,
  amount: number,
): DealerSalesBill => ({
  id,
  guid: id,
  date: "2026-06-01",
  number: id,
  type,
  family,
  cancelled: false,
  optional: false,
  items: [{ lineNo: 0, productName: productId, productId, quantity, amount, unit: "Kg" }],
});
const bills = [
  bill("S1", "Sales", "CASH SALE", "Product <one>", 10, 1000),
  bill("R1", "Credit Note", "SALES RETURN-CG", "Product <one>", -2, -200),
  bill("C1", "Credit Note", "CREDIT NOTE", "Product <one>", 0, -50),
  bill("C2", "Credit Note", "CREDIT NOTE", "Credit only", 0, -927),
  bill("R2", "Credit Note", "SALE RETURN-MP", "Return only", -1, -75),
  bill("S2", "Sales", "Credit Sale", "Fully adjusted", 1, 100),
  bill("R3", "Credit Note", "SALESRETURN", "Fully adjusted", -1, -100),
  { ...bill("X1", "Credit Note", "SALES RETURN", "Product <one>", -99, -999), cancelled: true },
  { ...bill("X2", "Sales", "Sales", "Product <one>", 99, 999), optional: true },
  { ...bill("C3", "Credit Note", "Credit Note", "", 0, 0), items: [], unallocatedAmount: -123 },
];
const expected = [
  { productId: "Product <one>", productName: "Product <one>", actualQty: 8, actualAmount: 750 },
  { productId: "Credit only", productName: "Credit only", actualQty: 0, actualAmount: -927 },
  { productId: "Return only", productName: "Return only", actualQty: -1, actualAmount: -75 },
];
const original = JSON.stringify({ bills, expected });
for (const name of ["BAG", " bag ", "ＢＡＧ"])
  assert.equal(isExcludedSalesProduct(name), true);
for (const name of ["BAG PLUS", "BAGGER", "MAXX BAG", "BAG 50KG", "TRICHO"])
  assert.equal(isExcludedSalesProduct(name), false, "do not exclude different products by substring");
const bagOnly = [{ ...bill("bag-only", "Sales", "Sales", "BAG", 2, 70), items: [{ lineNo: 0, productName: "BAG", productId: "bag", quantity: 2, amount: 70, unit: "Nos", excludedFromTotals: true }] }];
assert.deepEqual(dealerSalesBreakdown([...bills, ...bagOnly], expected), dealerSalesBreakdown(bills, expected));
const oldBagReview = {
  productReviewVersion: 1, productUnits: [],
  pendingProducts: [{ dealerId: "a", productId: "tally-pending:bag", name: "BAG", notice: "BAG needs review", quantity: "2", amount: "70", units: [] }],
  unmatchedProductLines: 1, unmatchedProducts: [{ dealerId: "a", name: "Dealer", stockItems: ["BAG"] }],
  changes: [{ product: "BAG", amount: "70" }],
};
const originalReview = JSON.stringify(oldBagReview);
const { salesProductReview } = testLoader({})("src/features/tally/sales-product-review.ts") as typeof import("@/features/tally/sales-product-review");
assert.equal(salesProductReview(oldBagReview)!.pendingProducts.length, 0);
const hiddenBagNotices = salesReportingSummary(oldBagReview);
assert.equal(hiddenBagNotices.pendingProducts.length, 0);
assert.equal(hiddenBagNotices.unmatchedProducts.length, 0);
assert.equal(hiddenBagNotices.unmatchedProductLines, 0);
assert.equal(hiddenBagNotices.changes.length, 0);
assert.equal(JSON.stringify(oldBagReview), originalReview, "saved history must remain unchanged");
const split = dealerSalesBreakdown(bills, expected);
const product = split.find((row) => row.productId === "Product <one>")!;
assert.deepEqual(product.sales, { quantity: 10, amount: 1000, units: [{ unit: "kg", quantity: 10 }] });
assert.deepEqual(product.returns, { quantity: -2, amount: -200, units: [{ unit: "kg", quantity: -2 }] });
assert.deepEqual(product.creditNotes, { quantity: 0, amount: -50 });
assert.deepEqual(product.net, { quantity: 8, amount: 750, units: [{ unit: "kg", quantity: 8 }] });
assert.equal(product.reconciled, true);
assert.ok(split.every((row) => row.reconciled));
assert.equal(split.find((row) => row.productId === "Fully adjusted")!.net.amount, 0);
assert.ok(dealerSalesBreakdown(bills, expected, ["2026-06"]).every((row) => !row.reconciled));
assert.ok(
  dealerSalesBreakdown(bills, expected, [], false).every((row) => !row.reconciled),
  "mixed uploaded history cannot be declared complete merely because its net happens to match",
);
assert.equal(
  dealerSalesBreakdown([], [expected[0]])[0].reconciled,
  false,
  "no bill history must not become invented gross sales",
);
assert.equal(
  dealerSalesBreakdown(bills, [{ ...expected[0], actualAmount: 751 }]).find(
    (row) => row.productId === "Product <one>",
  )!.reconciled,
  false,
);
assert.equal(
  sumSalesMeasures([
    { quantity: 0.1, amount: 0.1 },
    { quantity: 0.2, amount: 0.2 },
  ]).amount,
  0.3,
);
assert.ok(
  sameSalesMeasure({ quantity: 0.3, amount: 0.3 }, { quantity: 0.1 + 0.2, amount: 0.1 + 0.2 }),
);
assert.equal(JSON.stringify({ bills, expected }), original);

const dealer: TerritoryDealerSummary = {
  dealerId: "dealer",
  name: "Dealer",
  planAmount: 0,
  planNbv: 0,
  actualAmount: -252,
  actualNbv: 105.88,
  products: expected.map((row, index) => ({
    ...row,
    dealerId: "dealer",
    name: "Dealer",
    planAmount: 0,
    planNbv: 0,
    actualNbv: [375.13, -231.75, -37.5][index],
    nbvPercent: 0,
  })),
};
const load = testLoader({});
const { DealerProductSalesTable } = load<typeof import("./dealer-product-sales-table")>(
  "src/features/planning/dealer-product-sales-table.tsx",
);
const expandedLoad = testLoader({ react: { ...React, useState: (initial: unknown) => [typeof initial === "boolean" ? true : initial, () => {}] } });
const { DealerProductSalesTable: ExpandedDealerProductSalesTable } = expandedLoad<typeof import("./dealer-product-sales-table")>("src/features/planning/dealer-product-sales-table.tsx");
const render = (changes: Partial<React.ComponentProps<typeof DealerProductSalesTable>> = {}, expanded = false) => {
  const Component = expanded ? ExpandedDealerProductSalesTable : DealerProductSalesTable;
  return renderToStaticMarkup(
    <Component
      dealer={dealer}
      data={{ bills, heldMonths: [], productBreakdown: split, breakdownAvailable: true }}
      pending={false}
      error={false}
      retry={() => {}}
      categoryFiltered={false}
      {...changes}
    />,
  );
};
const dealerBeforeRender = JSON.stringify(dealer);
const html = render();
const headings = [...html.matchAll(/<th\b[^>]*>(.*?)<\/th>/g)].map((match) => match[1]);
assert.deepEqual(headings, ["Product", "Sales", "Returns", "Credit notes", "Adjusted Sales", "NBV Sales"]);
assert.ok(html.includes("₹375.13") && html.includes("-₹231.75") && html.includes("-₹37.50"));
assert.ok(html.includes('aria-label="Show original totals" aria-expanded="false"'));
assert.equal(html.match(/<tfoot><tr\b[^>]*>(.*?)<\/tr>/)![1].includes("₹"), false);
const expandedHtml = render({}, true);
assert.ok(expandedHtml.includes('aria-label="Hide original totals" aria-expanded="true"'));
assert.match(expandedHtml, /aria-label="NBV Sales Total"[^>]*>₹105\.88/);
assert.match(html, /aria-label="Net Sales Sales Total"[^>]*>₹1,100\.00/);
assert.match(html, /aria-label="Net Sales Returns Total"[^>]*>-₹375\.00/);
assert.match(html, /aria-label="Net Sales Credit Notes Total"[^>]*>-₹977\.00/);
assert.ok(html.includes('data-financial-adjustment="credit-notes"') && html.includes("border-destructive/30 bg-destructive/5 font-semibold text-destructive"));
assert.ok(html.includes('data-financial-adjustment="net-sales"') && html.includes("bg-primary/10 font-bold"));
assert.match(html, /text-destructive[^>]*>-₹231\.75/);
for (const text of [
  "Sales",
  "Returns",
  "Credit notes",
  "Adjusted Sales",
  "Net Sales",
  "Product &lt;one&gt;",
  "Credit only",
  "Return only",
  "Fully adjusted",
  "1,000",
  "-₹200",
  "-₹50",
  "₹750",
  "-₹927",
  "Credit Notes (1)",
])
  assert.ok(html.includes(text), text);
assert.ok(!html.includes("999"), "cancelled and optional movements do not leak into the split");
assert.ok(
  !render({ categoryFiltered: true }).includes("Fully adjusted"),
  "category-filtered detail cannot add a product outside that selected scope",
);
const waiting = render({ data: undefined, pending: true });
assert.ok(
  waiting.includes("Credit only") && waiting.includes("-₹927"),
  "loading never hides negative rows or changes the net total",
);
assert.ok(waiting.includes("—"));
assert.ok(waiting.includes("₹375.13"), "product NBV remains available while bill details load");
const expandedWaiting = render({ data: undefined, pending: true }, true);
assert.ok(expandedWaiting.includes("₹105.88") && expandedWaiting.includes("-₹252"), "original amount and NBV remain accessible with the totals toggle while loading");
const heldProps = {
  data: {
    bills,
    heldMonths: ["2026-06"],
    productBreakdown: dealerSalesBreakdown(bills, expected, ["2026-06"]),
  },
};
const held = render(heldProps);
assert.ok(held.includes("do not reconcile"));
assert.ok(render(heldProps, true).includes("-₹252"), "held original total remains accessible with the toggle");
assert.ok(!held.includes("₹1,000"));
assert.ok(held.includes("₹375.13"), "held bill breakdowns retain existing product NBV figures");
const empty = render({ dealer: { ...dealer, actualAmount: 0, actualNbv: 0, products: [] }, data: undefined });
assert.match(empty, /colSpan="6"|colspan="6"/);
const nbvOnly = render({
  dealer: {
    ...dealer, actualAmount: 0, actualNbv: 12.34,
    products: [{ ...dealer.products[0], productName: "NBV balance", actualAmount: 0, actualQty: 0, actualNbv: 12.34 }],
  },
  data: undefined,
});
assert.ok(nbvOnly.includes("NBV balance") && nbvOnly.includes("₹12.34"), "a non-zero existing NBV remains visible even when product net is zero");
assert.equal(JSON.stringify(dealer), dealerBeforeRender, "displaying NBV cannot change source figures");
const notice = "Are JONSON PLUS and JONSON the same product? Sales included; NBV pending.";
const pendingDealer: TerritoryDealerSummary = {
  ...dealer, actualAmount: 750, actualNbv: 0, actualNbvAvailable: false, nbvPending: true,
  products: [{ ...dealer.products[0], actualNbv: 0, nbvPending: true, reviewNotice: notice, actualUnits: [{ unit: "kg", quantity: 8 }] }],
  creditAdjustment: { notes: [], applied: true, creditAmount: 0, nbvAdjustment: null, effectiveNbvRate: null, netSales: 750, netNbv: null, nbvPending: true },
};
const pendingHtml = render({ dealer: pendingDealer });
assert.match(pendingHtml, /Are JONSON PLUS and JONSON the same product/);
assert.match(pendingHtml, /8 kg/);
assert.match(pendingHtml, /aria-label="Net Sales NBV Total"[^>]*>Pending/);
assert.match(pendingHtml, /aria-label="Net Sales Total"[^>]*>₹750/);
let expandedBillId: string | null = null;
const expandedBillLoad = testLoader({
  react: { ...React, useState: (initial: unknown) => [initial === null ? expandedBillId : initial, () => {}] },
  "./dealer-bill-product-heading": { useBillProductHeading: () => ({ rootRef: { current: null }, activeId: null }) },
});
const { DealerBillList: ExpandedBillList } = expandedBillLoad<typeof import("./dealer-bill-list")>("src/features/planning/dealer-bill-list.tsx");
function DealerBillList(props: React.ComponentProps<typeof ExpandedBillList>) {
  expandedBillId = props.bills[0]?.id ?? null;
  return <ExpandedBillList {...props} />;
}
const { DealerBillList: ClosedBillList } = load<typeof import("./dealer-bill-list")>("src/features/planning/dealer-bill-list.tsx");
const bagBillHtml = renderToStaticMarkup(<DealerBillList bills={bagOnly.map(row => ({ ...row, items: row.items.map(item => ({ ...item, productId: null })) }))} productIds={[]} categoryFiltered={false} />);
assert.match(bagBillHtml, /BAG/);
assert.match(bagBillHtml, /₹70/);
assert.match(bagBillHtml, /Nos/);
assert.doesNotMatch(bagBillHtml, /awaiting a website product match|Product match pending|NBV pending|needs review/);
const mixedBills = [bill("K", "Sales", "Sales", "Same", 10, 100), bill("L", "Sales", "Sales", "Same", 20, 200)];
mixedBills[1].items[0].unit = "LITRE";
const mixedSplit = dealerSalesBreakdown(mixedBills, [{ productId: "Same", productName: "Same", actualQty: 0, actualAmount: 300 }])[0];
assert.equal(mixedSplit.reconciled, true);
assert.equal(mixedSplit.net.quantity, 0);
assert.deepEqual(mixedSplit.net.units, [{ unit: "kg", quantity: 10 }, { unit: "litre", quantity: 20 }]);
const mixedBillsHtml = renderToStaticMarkup(<DealerBillList bills={[{ ...mixedBills[0], items: mixedBills.flatMap(row => row.items) }]} productIds={["Same"]} categoryFiltered={false} />);
assert.ok(mixedBillsHtml.includes(">Kg<") && mixedBillsHtml.includes(">LITRE<"), "bill view keeps the exact recorded units");
for (const name of ["Freight Discount-5%-(CG)", "PRICE DIFFERENCE CREDIT NOTE MP", "FINANCIAL CREDIT NOTE-MP"]) {
  const ledgerEntries = [
    { name: "Dealer <original>", amount: "60600.00" },
    { name, amount: "-51355.93" }, { name: "CGST", amount: "-4622.03" },
    { name: "SGST", amount: "-4622.03" }, { name: "Round off", amount: "-0.01" },
  ];
  const financialCredit: DealerSalesBill = {
    ...bill("CN-NO-PRODUCT", "Credit Note", "CREDIT NOTE-OTHER", "", 0, 0),
    date: "2026-11-19", number: "MP/SR/26-27/0106", items: [], ledgerEntries,
    ...dealerBillFinancials("Dealer <original>", ledgerEntries),
  };
  const originalLedgerBill = JSON.stringify(financialCredit);
  assert.equal(financialCredit.amounts!.withoutGst, "-51355.94");
  assert.equal(financialCredit.amounts!.withGst, "-60600.00");
  assert.deepEqual(financialCredit.ledgerNames, [name], "brackets exclude party, taxes and round-off");
  const closed = renderToStaticMarkup(<ClosedBillList bills={[financialCredit]} productIds={[]} categoryFiltered={false} />);
  assert.match(closed, /19\/11\/2026/);
  assert.ok(closed.includes(`(${name})`));
  assert.match(closed, /MP\/SR\/26-27\/0106/);
  assert.match(closed, /-₹51,355.94/);
  assert.match(closed, /-₹60,600.00/);
  assert.match(closed, /text-destructive/);
  assert.match(closed, /aria-expanded="false"/);
  assert.doesNotMatch(closed, /Products in bill|Bill tax breakdown/);
  const heads = [...closed.match(/<thead[^>]*>(.*?)<\/thead>/)![1].matchAll(/<th\b[^>]*>(.*?)<\/th>/g)].map(row => row[1]);
  assert.deepEqual(heads, ["Date", "Type of Voucher (Ledger Name)", "Reference No.", "Amount W/O GST", "Amount With GST"]);
  const opened = renderToStaticMarkup(<DealerBillList bills={[financialCredit]} productIds={[]} categoryFiltered={false} />);
  assert.match(opened, /aria-expanded="true"/);
  assert.match(opened, /colSpan="5"|colspan="5"/);
  assert.match(opened, /No Products/);
  const taxFooter = opened.match(/<tfoot aria-label="Bill tax breakdown"[^>]*>(.*?)<\/tfoot>/)![1];
  assert.match(taxFooter, /Total W\/O GST/);
  assert.match(taxFooter, /CGST/);
  assert.match(taxFooter, /SGST/);
  assert.match(taxFooter, /Total With GST/);
  assert.match(taxFooter, /-₹51,355.94/);
  assert.match(taxFooter, /-₹4,622.03/);
  assert.match(taxFooter, /-₹60,600.00/);
  assert.doesNotMatch(opened, /<dl/);
  assert.doesNotMatch(opened, /Ledger entries|Original whole-bill amounts|Dealer &lt;original&gt;|-₹51,355.93|-₹0.01/);
  assert.doesNotMatch(opened, /0106 · 19\/11\/2026/);
  assert.ok(opened.includes(`(${name})`), "ledger label remains in the voucher column");
  assert.doesNotMatch(opened, /<original>/);
  assert.equal(JSON.stringify(financialCredit), originalLedgerBill);
  const filtered = renderToStaticMarkup(<DealerBillList bills={[financialCredit]} productIds={[]} categoryFiltered />);
  assert.doesNotMatch(filtered, /MP\/SR\/26-27\/0106|-₹51,355.94/);
}
const zeroBill = { ...bills[0], ...dealerBillFinancials("Dealer", [{ name: "Dealer", amount: "0.00" }]) };
assert.equal(zeroBill.amounts.withGst, "0.00");
assert.match(renderToStaticMarkup(<ClosedBillList bills={[zeroBill]} productIds={[]} categoryFiltered={false} />), /₹0.00/);
const unknownBill = { ...bills[0], ...dealerBillFinancials("Dealer", [{ name: "Financial adjustment", amount: "-100.00" }]) };
const unknownHtml = renderToStaticMarkup(<ClosedBillList bills={[unknownBill]} productIds={[]} categoryFiltered={false} />);
assert.match(unknownHtml, /original bill amount was not recorded/);
assert.doesNotMatch(unknownHtml, /₹0.00|₹1,000/);
const sourceSale = [
  { name: "Dealer", amount: "-118.01" }, { name: "SALES ACCOUNTS GST (MP)", amount: "100.00" },
  { name: "CGST", amount: "9.00" }, { name: "SGST", amount: "9.00" }, { name: "ROUND OFF", amount: "0.01" },
];
const saleFields = dealerBillFinancials("Dealer", sourceSale);
assert.equal(saleFields.amounts.withoutGst, "100.01", "retain recorded rounding and non-GST charges");
assert.equal(saleFields.amounts.withGst, "118.01");
assert.deepEqual(saleFields.ledgerNames, ["SALES ACCOUNTS GST (MP)"], "a sales ledger containing GST is not itself a tax ledger");
const categoryBill = { ...bills[0], ...saleFields, items: [...bills[0].items, { ...bills[0].items[0], lineNo: 1, productId: "outside", productName: "Outside product" }] };
const categoryHtml = renderToStaticMarkup(<DealerBillList bills={[categoryBill]} productIds={[bills[0].items[0].productId!]} categoryFiltered />);
assert.match(categoryHtml, /₹118.01/);
assert.doesNotMatch(categoryHtml, /Outside product/);
assert.match(categoryHtml, /whole original bill/);
const unsorted = [{ ...zeroBill, id: "old", date: "2026-06-01" }, { ...zeroBill, id: "new", date: "2026-10-01", cancelled: true }, { ...zeroBill, id: "optional", date: "2026-09-01", optional: true }];
const beforeSort = JSON.stringify(unsorted);
const sortedHtml = renderToStaticMarkup(<DealerBillList bills={unsorted} productIds={[]} categoryFiltered={false} />);
assert.ok(sortedHtml.indexOf('data-bill-id="new"') < sortedHtml.indexOf('data-bill-id="old"'));
assert.match(sortedHtml, /Cancelled|Optional/);
assert.match(renderToStaticMarkup(<DealerBillList bills={[unsorted[1]]} productIds={[]} categoryFiltered={false} />), /excluded from sales totals/);
assert.equal(JSON.stringify(unsorted), beforeSort);
const totalBills = [
  { ...zeroBill, id: "total-sale", amounts: { withoutGst: "100.10", withGst: "118.12", taxes: [] } },
  { ...zeroBill, id: "total-credit", family: "Credit Note", amounts: { withoutGst: "-20.05", withGst: "-23.66", taxes: [] } },
  { ...zeroBill, id: "total-cancelled", cancelled: true, amounts: { withoutGst: "999.99", withGst: "999.99", taxes: [] } },
  { ...zeroBill, id: "total-optional", optional: true, amounts: { withoutGst: "999.99", withGst: "999.99", taxes: [] } },
];
const totalSources = JSON.stringify(totalBills);
assert.deepEqual(dealerBillTotals(totalBills), { withoutGst: "80.05", withGst: "94.46" });
assert.deepEqual(dealerBillTotals([]), { withoutGst: "0.00", withGst: "0.00" });
assert.deepEqual(dealerBillTotals([...totalBills, { ...zeroBill, amounts: { withoutGst: null, withGst: "10.00", taxes: [] } }]), { withoutGst: null, withGst: "104.46" });
for (const Component of [DealerBillList, ClosedBillList]) {
  const html = renderToStaticMarkup(<Component bills={totalBills} productIds={[]} categoryFiltered={false} />);
  const footer = html.match(/<tfoot\b[^>]*aria-label="All bills total"[^>]*>(.*?)<\/tfoot>/)![1];
  assert.match(footer, /aria-label="Total Amount W\/O GST"[^>]*>₹80\.05/);
  assert.match(footer, /aria-label="Total Amount With GST"[^>]*>₹94\.46/);
  assert.match(html, /Totals exclude cancelled and optional vouchers/);
}
assert.equal(JSON.stringify(totalBills), totalSources, "totalling must not modify source bill amounts");
const largeBills = [{ ...zeroBill, amounts: { withoutGst: "900719925474099.91", withGst: "900719925474099.91", taxes: [] } }, { ...zeroBill, id: "paise", amounts: { withoutGst: "0.10", withGst: "0.10", taxes: [] } }];
assert.equal(dealerBillTotals(largeBills).withGst, "900719925474100.01", "large totals retain their last paise");
const largeHtml = renderToStaticMarkup(<ClosedBillList bills={largeBills} productIds={[]} categoryFiltered={false} />);
assert.match(largeHtml.match(/<tfoot\b[^>]*aria-label="All bills total"[^>]*>(.*?)<\/tfoot>/)![1], /100\.01/, "formatting must also retain exact paise");
const categoryTotalHtml = renderToStaticMarkup(<ClosedBillList bills={[categoryBill, { ...zeroBill, id: "outside-total", items: [{ ...zeroBill.items[0], productId: "outside" }] }]} productIds={[categoryBill.items[0].productId!]} categoryFiltered />);
assert.match(categoryTotalHtml.match(/<tfoot\b[^>]*aria-label="All bills total"[^>]*>(.*?)<\/tfoot>/)![1], /₹118\.01/);
console.log("Sales movement split and Bill wise table: date/columns, signed GST amounts, ledger labels, expandable details, units, missing/zero/category/BAG/status guards and unchanged source totals: PASS");

const { productHeadingAt } = load<typeof import("./dealer-bill-product-heading")>("src/features/planning/dealer-bill-product-heading.ts");
assert.equal(productHeadingAt([{ id: "one", top: 101, bottom: 400 }], 100, 40), null);
assert.equal(productHeadingAt([{ id: "one", top: 100, bottom: 400 }], 100, 40), "one");
assert.equal(productHeadingAt([{ id: "one", top: -100, bottom: 141 }], 100, 40), "one");
assert.equal(productHeadingAt([{ id: "one", top: -100, bottom: 140 }], 100, 40), null);
assert.equal(productHeadingAt([{ id: "one", top: -100, bottom: 140 }, { id: "two", top: 100, bottom: 400 }], 100, 40), "two");
assert.equal(productHeadingAt([], 100, 40), null, "collapsing/removing products restores bill headings");
