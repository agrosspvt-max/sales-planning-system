import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { testLoader } from "@/features/dealer-tags/test-loader";
import { salesMonths } from "./sales-range";
assert.deepEqual(salesMonths("2026-04", "2026-06", "2026-10-31"), [
  "2026-04",
  "2026-05",
  "2026-06",
]);
assert.deepEqual(salesMonths("2026-10", "2026-10", "2026-10-31"), ["2026-10"]);
for (const [from, to] of [
  ["2026-06", "2026-05"],
  ["2026-03", "2026-04"],
  ["2026-10", "2026-11"],
  ["2026-00", "2026-04"],
  ["", "2026-04"],
])
  assert.throws(() => salesMonths(from, to, "2026-10-31"));
let reviewed = false;
let fail = false,
  cached = false;
const load = testLoader({
  react: {
    ...React,
    useState: (initial: any) => React.useState(typeof initial === "boolean" ? true : initial),
  },
  "@/lib/api-client": { api: {}, ApiRequestError: class extends Error {} },
  "@/components/ui/button": {
    Button: (p: React.ButtonHTMLAttributes<HTMLButtonElement>) => <button {...p} />,
  },
  "@tanstack/react-query": {
    useQuery: ({ queryKey }: { queryKey: string[] }) => ({
      error: fail ? new Error("Network unavailable") : null,
      data:
        queryKey[0] === "tally-sales-range"
          ? { configured: true, months: [], lastSeenAt: null }
          : cached
            ? {
                configured: true,
                snapshot: {
                  observedAt: "2026-10-31T10:00:00Z",
                  throughDate: "2026-10-31",
                  summary: {
                    changedRows: 4,
                    ...(reviewed ? { productReviewVersion: 1, pendingProducts: [{ dealerId: "a", productId: "pending", name: "JONSON PLUS", notice: "Are JONSON PLUS and JONSON the same product? Sales included; NBV pending." }] } : {}),
                    unmatchedProductLines: 1,
                    unmatchedProducts: [
                      {
                        dealerId: "dealer-a",
                        name: "Dealer A",
                        stockItems: ["MAXX CELODI (50X160)GM"],
                      },
                    ],
                    zeroed: [
                      {
                        name: "Kisan Beej Bhandar",
                        reason: "LEDGER_NOT_FOUND_ZEROED",
                        details: ["Kisan Beej Bhandar"],
                      },
                    ],
                  },
                },
              }
            : undefined,
      refetch: () => {},
    }),
    useMutation: () => ({ mutate: () => {}, isPending: false }),
    useQueryClient: () => ({ invalidateQueries: () => {} }),
  },
});
const { TallySalesRefresh } = load<typeof import("./sales-refresh")>(
  "src/features/tally/sales-refresh.tsx",
);
const render = () => renderToStaticMarkup(<TallySalesRefresh chooseMonth />);
assert.match(render(), /Sales from month/);
assert.match(render(), /Sales to month/);
const readOnlyRange = renderToStaticMarkup(<TallySalesRefresh chooseMonth canRefresh={false} />);
assert.match(readOnlyRange, /Sales refresh details/);
assert.doesNotMatch(readOnlyRange, /Refresh selected months|Refresh sales from Tally/);
fail = true;
cached = true;
const html = render();
assert.match(html, /Sales from month/);
assert.match(html, /Sales to month/);
assert.match(html, /temporarily unavailable/);
assert.match(html, /4 product rows changed/);
assert.doesNotMatch(html, /not enabled for this test website/);
assert.match(html, /Kisan Beej Bhandar/);
assert.match(html, /Sales quantity and amount set to 0/);
assert.match(html, /Tally product line was excluded/);
assert.match(html, /Product lines excluded pending mapping/);
assert.match(html, /MAXX CELODI \(50X160\)GM/);
assert.doesNotMatch(html, /Previous actuals kept/);
reviewed = true;
assert.match(render(), /Are JONSON PLUS and JONSON the same product/);
assert.match(render(), /Sales included; NBV pending/);
assert.doesNotMatch(render(), /Product lines excluded pending mapping/);
console.log("Sales range validation and rendered controls/saved data during status errors: PASS");
