import assert from "node:assert/strict";
import { daybookProductCapture, validateProductEvidence } from "./daybook-products";
import {
  billMismatchDetails,
  comparisonSignature,
  isIgnoredBillNumberCase,
} from "./daybook-comparison-details";
const prefix = "cb293b57-f31b-464e-b2e1-42d4edb59b7d";
const bill = {
  guid: prefix + "-00000001",
  masterId: "1",
  alterId: "2",
  billDate: "2026-10-02",
  billNumber: "PRINTED",
  typeName: "Custom Sales",
  family: "Sales" as const,
  partyName: "Dealer",
  cancelled: false,
  optional: false,
  references: ["BILL-REF"],
  ledgerEntries: [],
  items: [
    {
      lineNo: 0,
      stockItemName: "Pack <one>",
      quantity: "1.500000",
      amount: "15.00",
      unit: "Kg",
      actualQty: "1.5 Kg",
      billedQty: "1.5 Kg",
      rate: "10/Kg",
    },
  ],
};
const evidence = {
  version: "daybook.products.v1" as const,
  status: "complete" as const,
  voucherTypes: [
    { typeName: "Custom Sales", family: "Sales" as const },
    { typeName: "Credit Note", family: "Credit Note" as const },
  ],
  vouchers: [bill],
};
const cancelledDaybook = {
  ...bill,
  billNumber: "CG/RB/26-27/0217",
  partyName: "",
  cancelled: true,
  optional: true,
  items: [],
};
const cancelledSales = { ...cancelledDaybook, billNumber: "CG/RB/26-27/0215" };
const ignoredScope = {
  companyName: "Agromaxx Industry (2026-27)",
  fromDate: "2026-07-01",
  throughDate: "2026-07-31",
};
const ignoredA = {
  ...cancelledDaybook,
  guid: prefix + "-00010135",
  masterId: "65845",
  alterId: "152380",
  billDate: "2026-07-23",
  typeName: "CREDIT SALE-CG",
};
const ignoredB = { ...ignoredA, billNumber: "CG/RB/26-27/0215" };
assert.ok(isIgnoredBillNumberCase(ignoredScope, ignoredA, ignoredB));
assert.ok(isIgnoredBillNumberCase(ignoredScope, ignoredB, ignoredA));
assert.ok(
  isIgnoredBillNumberCase(ignoredScope, ignoredA, { ...ignoredB, billNumber: "CG/RB/26-27/0218" }),
  "The same cancelled identity's next number remains the one approved case",
);
for (const changed of [
  { ...ignoredB, guid: prefix + "-00010136" },
  { ...ignoredB, masterId: "65846" },
  { ...ignoredB, alterId: "152381" },
  { ...ignoredB, partyName: "Active branch" },
  { ...ignoredB, cancelled: false },
  { ...ignoredB, optional: false },
  { ...ignoredB, billDate: "2026-07-24" },
  { ...ignoredB, typeName: "Other Sales" },
  { ...ignoredB, billNumber: "OTHER-SERIES-218" },
  { ...ignoredB, items: bill.items },
  { ...ignoredB, ledgerEntries: [{ name: "Party", amount: "0.00" }] },
])
  assert.equal(
    isIgnoredBillNumberCase(ignoredScope, ignoredA, changed),
    false,
    "A different record or changed source data must remain checked",
  );
assert.equal(
  isIgnoredBillNumberCase({ ...ignoredScope, companyName: "Other Company" }, ignoredA, ignoredB),
  false,
);
assert.equal(
  isIgnoredBillNumberCase({ ...ignoredScope, throughDate: "2026-07-30" }, ignoredA, ignoredB),
  false,
);
assert.equal(
  isIgnoredBillNumberCase(ignoredScope, ignoredA, ignoredA),
  false,
  "Identical records count as matched normally",
);
const exact = billMismatchDetails(cancelledDaybook, cancelledSales);
assert.deepEqual(exact.fields, [
  { field: "Bill number", daybook: "CG/RB/26-27/0217", sales: "CG/RB/26-27/0215" },
]);
assert.equal(exact.reason, "Changed: Bill number");
assert.equal(exact.productDifferenceCount, 0);
assert.equal(
  comparisonSignature(bill),
  comparisonSignature({ ...bill, alterId: "999" }),
  "An edit version is diagnostic metadata, not a fabricated bill-data mismatch",
);
const flags = billMismatchDetails(bill, { ...bill, cancelled: true, optional: true });
assert.deepEqual(
  flags.fields.map((row) => row.field),
  ["Recorded cancelled", "Recorded optional"],
);
const quantity = billMismatchDetails(bill, {
  ...bill,
  items: [{ ...bill.items[0], quantity: "2.000000" }],
});
assert.deepEqual(quantity.products[0].fields, ["Quantity"]);
assert.equal(quantity.products[0].daybook[0].quantity, "1.500000");
assert.equal(quantity.products[0].sales[0].quantity, "2.000000");
const repeat = billMismatchDetails(
  { ...bill, items: [bill.items[0], { ...bill.items[0], lineNo: 1 }] },
  bill,
);
assert.equal(
  repeat.products[0].daybookLineCount,
  1,
  "Identical shared occurrences are cancelled out once",
);
assert.equal(repeat.products[0].salesLineCount, 0);
const sameTotals = billMismatchDetails(
  {
    ...bill,
    items: [
      { ...bill.items[0], quantity: "1.000000", amount: "10.00" },
      { ...bill.items[0], lineNo: 1, quantity: "2.000000", amount: "20.00" },
    ],
  },
  {
    ...bill,
    items: [
      { ...bill.items[0], quantity: "2.000000", amount: "10.00" },
      { ...bill.items[0], lineNo: 1, quantity: "1.000000", amount: "20.00" },
    ],
  },
);
assert.deepEqual(
  sameTotals.products[0].fields,
  ["Line combinations / repetitions"],
  "Equal field totals do not hide different original line combinations",
);
const ledgerChange = billMismatchDetails(
  { ...bill, ledgerEntries: [{ name: "Ledger", amount: "0.00" }] },
  { ...bill, ledgerEntries: [{ name: "Ledger", amount: "-10.00" }] },
);
assert.equal(ledgerChange.ledgers[0].daybook[0].amount, "0.00");
assert.equal(ledgerChange.ledgers[0].sales[0].amount, "-10.00");
const sources = [
  {
    guid: bill.guid,
    date: bill.billDate,
    voucherType: bill.typeName,
    voucherNumber: bill.billNumber,
    excluded: "unsupported_type",
  },
];
validateProductEvidence(daybookProductCapture.parse(evidence), sources, prefix);
assert.throws(
  () => validateProductEvidence({ ...evidence, vouchers: [] }, sources, prefix),
  /incomplete/,
);
assert.throws(
  () =>
    validateProductEvidence(
      { ...evidence, vouchers: [{ ...bill, billDate: "2026-10-03" }] },
      sources,
      prefix,
    ),
  /does not match/,
);
assert.throws(
  () => validateProductEvidence({ ...evidence, voucherTypes: [] }, sources, prefix),
  /families/,
);
assert.throws(
  () => validateProductEvidence({ ...evidence, vouchers: [bill, bill] }, sources, prefix),
  /does not match/,
);
assert.throws(
  () =>
    validateProductEvidence(
      { ...evidence, vouchers: [{ ...bill, items: [bill.items[0], bill.items[0]] }] },
      sources,
      prefix,
    ),
  /line/,
);
assert.throws(
  () =>
    validateProductEvidence(
      {
        ...evidence,
        vouchers: [{ ...bill, items: [{ ...bill.items[0], quantity: "-1.500000" }] }],
      },
      sources,
      prefix,
    ),
  /line/,
);
validateProductEvidence(
  { version: evidence.version, status: "unavailable", error: "DAYBOOK_PRODUCTS_SIZE_LIMIT" },
  sources,
  prefix,
);
const credit = {
  ...bill,
  typeName: "Credit Note",
  family: "Credit Note" as const,
  items: [
    {
      ...bill.items[0],
      quantity: "0.000000",
      amount: "-15.00",
      unit: "",
      actualQty: "",
      billedQty: "",
    },
  ],
};
validateProductEvidence(
  { ...evidence, vouchers: [credit] },
  [{ ...sources[0], voucherType: "Credit Note", excluded: undefined, creditAmount: "15.00" }],
  prefix,
);
console.log(
  "Daybook product evidence completeness/source/sign validation and comparison details: PASS",
);
