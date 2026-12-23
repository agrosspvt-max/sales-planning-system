"use client";

import { useViewState } from "@/features/navigation/history";

import { useState } from "react";
import { PageHeader } from "@/components/layout/page-header";
import { L, useLabelResolver } from "@/features/labels/label-ui";
import { UnderlineTabs } from "@/components/ui/underline-tabs";
import { SchemePaymentsPage } from "@/features/schemes/scheme-payments-page";
import { DealerBillsPage } from "./dealer-bills-page";

export function PaymentsPage({ canViewBills }: { canViewBills: boolean }) {
  const t = useLabelResolver();
  const [selectedTab, setTab] = useViewState("payments-page.tab", canViewBills ? "bills" : "payments", "step");
  const tab = canViewBills ? selectedTab : "payments";
  const [paymentsOpened, setPaymentsOpened] = useState(!canViewBills);

  return (
    <div className="space-y-4">
      <PageHeader
        crumbs={[{ label: "Bills & Payments", labelKey: "nav.bills_payments" }]}
        title={<L k="nav.bills_payments" />}
        subtitle={tab === "bills" ? "Review Tally bills and the payments applied to them."
          : "Record and review payments received on enrolled schemes and verified part bills."}
      />
      {canViewBills && <UnderlineTabs active={tab}
        tabs={[{ key: "bills", label: t("nav.bills") }, { key: "payments", label: t("nav.scheme_payments") }]}
        onChange={next => {
          setTab(next);
          if (next === "payments") setPaymentsOpened(true);
        }}
      />}
      {canViewBills && <section aria-label="Bills" hidden={tab !== "bills"}><DealerBillsPage /></section>}
      {(paymentsOpened || tab === "payments") && <section aria-label="Scheme payments" hidden={tab !== "payments"}><SchemePaymentsPage /></section>}
    </div>
  );
}
