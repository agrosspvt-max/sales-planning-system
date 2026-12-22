"use client";

import { useState, type KeyboardEvent } from "react";
import { TallyDealerAudit } from "./dealer-audit-panel";
import { TallyMissingProducts } from "./missing-products-panel";

type MissingTab = "dealers" | "products";
const tabs: { value: MissingTab; label: string }[] = [
  { value: "dealers", label: "Missing Dealers" },
  { value: "products", label: "Missing Products" },
];

export function TallyMissingRecords({ canRefresh, tab: chosen, onTab, dealer, product, productMonth, canResolveDealer = false }: {
  canRefresh: boolean;
  /** Kept by the page (address bar) so an Issues link opens the right list. */
  tab?: MissingTab;
  onTab?: (tab: MissingTab) => void;
  /** A Tally dealer or product to find and highlight. */
  dealer?: string;
  product?: string;
  productMonth?: string;
  /** Dealer Alias permission: show Resolve dealer match beside the dealer list. */
  canResolveDealer?: boolean;
}) {
  const [own, setOwn] = useState<MissingTab>("dealers");
  const tab = chosen ?? own;
  const setTab = (next: MissingTab) => (onTab ? onTab(next) : setOwn(next));
  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const next: MissingTab =
      event.key === "Home" ? "dealers" : event.key === "End" ? "products" : tab === "dealers" ? "products" : "dealers";
    setTab(next);
    document.getElementById("tally-missing-tab-" + next)?.focus();
  }
  return (
    <section className="space-y-4" aria-label="Missing records">
      <div role="tablist" aria-label="Missing records" className="flex gap-4 overflow-x-auto border-b">
        {tabs.map(({ value, label }) => (
          <button
            key={value}
            type="button"
            role="tab"
            id={"tally-missing-tab-" + value}
            aria-selected={tab === value}
            aria-controls={"tally-missing-panel-" + value}
            tabIndex={tab === value ? 0 : -1}
            onClick={() => setTab(value)}
            onKeyDown={onKeyDown}
            className={
              "shrink-0 border-b-2 px-1 py-2 text-sm font-medium " +
              (tab === value ? "border-primary text-primary" : "border-transparent text-muted-foreground")
            }
          >
            {label}
          </button>
        ))}
      </div>
      {/* Both lists stay mounted so switching never restarts a scan or drops the chosen month. */}
      <div role="tabpanel" id="tally-missing-panel-dealers" aria-labelledby="tally-missing-tab-dealers" hidden={tab !== "dealers"}>
        <TallyDealerAudit canRefresh={canRefresh} focus={dealer} resolveHref={canResolveDealer ? "/planning/dealer-alias" : undefined} />
      </div>
      <div role="tabpanel" id="tally-missing-panel-products" aria-labelledby="tally-missing-tab-products" hidden={tab !== "products"}>
        <TallyMissingProducts focus={product} focusMonth={productMonth} />
      </div>
    </section>
  );
}
