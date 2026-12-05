"use client";

import { useState } from "react";
import { PageHeader } from "@/components/layout/page-header";
import { UnderlineTabs } from "@/components/ui/underline-tabs";
import { SchemePaymentsPage } from "@/features/schemes/scheme-payments-page";
import { DealerBillsPage } from "./dealer-bills-page";

export function PaymentsPage({ canViewBills }: { canViewBills: boolean }) {
  const [tab, setTab] = useState(canViewBills ? "bills" : "payments");
  const [paymentsOpened, setPaymentsOpened] = useState(!canViewBills);

  return (
    <div className="space-y-4">
      <PageHeader
        crumbs={[{ label: "Planning" }, { label: "Payments" }]}
        title="Payments"
        subtitle={tab === "bills" ? "Review Tally bills and the payments applied to them."
          : "Record and review payments received on enrolled schemes and verified part bills."}
      />
      {canViewBills && <UnderlineTabs active={tab}
        tabs={[{ key: "bills", label: "Bills" }, { key: "payments", label: "Payments" }]}
        onChange={next => {
          setTab(next);
          if (next === "payments") setPaymentsOpened(true);
        }}
      />}
      {canViewBills && <section aria-label="Bills" hidden={tab !== "bills"}><DealerBillsPage /></section>}
      {paymentsOpened && <section aria-label="Scheme payments" hidden={tab !== "payments"}><SchemePaymentsPage /></section>}
    </div>
  );
}
