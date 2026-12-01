import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { testLoader } from "../dealer-tags/test-loader";

// Loaded the same way as the other component tests (the loader supplies the JSX runtime).
const { TallyDataFlow } = testLoader({})<typeof import("./data-flow")>("src/features/tally/data-flow.tsx");

// Daybook on: voucher rules, matching and every destination screen are described.
const on = renderToStaticMarkup(<TallyDataFlow daybook />);
for (const text of ["Where Tally data goes", "Receipt", "Sales Return", "Credit Note", "Journal, Payment", "Live Recovery + SR/CR − (Due + Overdue)",
  "Territory Recovery → Unplanned", "Daily Work → Actual Total Recovery", "Last Payment report", "Multiple eligible Recovery plans",
  "Excel Daybook upload is refused"])
  assert.ok(on.includes(text), `guide mentions: ${text}`);
assert.ok(!on.includes("come from the Excel Daybook upload while Daybook sync is off"));

// Daybook off: only Aging is described and Recovery's Daybook figures are said to come from Excel.
const off = renderToStaticMarkup(<TallyDataFlow daybook={false} />);
assert.ok(off.includes("Current Outstanding, Overdue, Due, Running"));
assert.ok(!off.includes("Daybook: what each voucher type does"));
assert.ok(off.includes("come from the Excel Daybook upload while Daybook sync is off"));
// Sales on: voucher rules, the source order and the upload rule are described; Sales is no longer "not from Tally".
const sales = renderToStaticMarkup(<TallyDataFlow daybook sales />);
for (const text of ["Sales: what each voucher does", "Credit Note without products", "Territory Plan sales order", "Bill wise", "Refused for months"])
  assert.ok(sales.includes(text), `sales guide mentions: ${text}`);
assert.ok(!sales.includes("still come from the Sales Register upload"));
assert.ok(on.includes("still come from the Sales Register upload") && !on.includes("Sales: what each voucher does"));
console.log("Tally data-flow guide: Aging always, Daybook rules and destinations only while Daybook sync is on, Sales only while Sales sync is on: PASS");
