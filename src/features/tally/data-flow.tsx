/**
 * "Where Tally data goes" — a read-only guide on Planning → Tally Connection describing how the Aging and
 * Daybook syncs feed Recovery Planning, Territory Recovery and the other screens. Text only; it reads no data.
 * Keep it in step with daybook-preview.ts (voucher rules), daybook.server.ts (publish) and the Recovery
 * calculations when those change.
 */
import type { ReactNode } from "react";
import { monthText, tallyYear } from "./company-year";

const cell = "border-b px-3 py-2 align-top";
const head = "border-b px-3 py-2 text-left font-medium";

function Rows({ rows, columns }: { rows: [string, string][]; columns: [string, string] }) {
  return (
    <div className="overflow-x-auto rounded-md border">
      <table className="w-full min-w-[36rem] text-sm">
        <thead className="bg-muted/40">
          <tr>
            <th className={`${head} w-1/3`}>{columns[0]}</th>
            <th className={head}>{columns[1]}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([left, right]) => (
            <tr key={left}>
              <td className={`${cell} font-medium`}>{left}</td>
              <td className={cell}>{right}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-2">
      <h3 className="font-medium">{title}</h3>
      {children}
    </section>
  );
}

function AgingFlow() {
  return (
        <Section title="Aging (bill-wise outstanding)">
          <p>
            Every 15 minutes, and on Refresh from Tally in a Recovery plan, the connector reads each dealer&apos;s
            open bills for the current calendar month&apos;s active Recovery plans.
          </p>
          <Rows
            columns={["Recovery Planning column", "Comes from"]}
            rows={[
              ["Current Outstanding, Overdue, Due, Running", "Tally bill-wise outstanding, checked against the dealer's Tally ledger balance"],
              ["Dealers held for review", "Bills and ledger differ, or more than one ledger matches: previous figures are kept"],
              ["Dealers set to zero", "No Tally ledger found under the dealer's name or alias"],
              ["Earlier months", "Unchanged: they keep their uploaded Aging"],
            ]}
          />
        </Section>
  );
}

function DaybookFlow() {
  return (
          <>
            <Section title="Daybook: what each voucher type does">
              <Rows
                columns={["Daybook voucher", "Where it goes"]}
                rows={[
                  ["Receipt", "Live Recovery for that month. Each day's receipts also feed Last Payment and the recent-payments list."],
                  ["Sales Return", "SR/CR for that month"],
                  ["Credit Note (any Credit Note type)", "SR/CR for that month, added together with Sales Returns"],
                  ["Journal, Payment, Contra, Debit Note, Sales, Cheque Return and other types", "Not counted. Listed under excluded vouchers and in the dealer's Other column."],
                  ["Cancelled or optional vouchers", "Ignored and listed as excluded"],
                  ["Credits to cash, bank or other non-dealer ledgers", "Not counted for any dealer; listed as excluded accounts"],
                  ["Unclear or missing credit amounts", "Held: the dealer's month keeps its previous figures and appears for review"],
                ]}
              />
              <p className="text-muted-foreground">
                Only the amount credited to the dealer&apos;s own ledger counts. Bill references are shown in the
                Daybook view but do not change totals.
              </p>
            </Section>

            <Section title="Daybook: how a dealer and plan are matched">
              <Rows
                columns={["Case", "Result"]}
                rows={[
                  ["Ledger name matches one dealer name or Dealer Alias exactly", "Counted for that dealer"],
                  ["No match, or more than one dealer matches", "Needs dealer link: not counted until the alias is fixed"],
                  ["Dealer has one Recovery plan for the month", "Live Recovery and SR/CR are written to that plan"],
                  ["Dealer is in more than one plan that month", "Multiple eligible Recovery plans: not written to any plan"],
                  ["One of those plans belongs to a deleted user", "That plan is ignored; the other officer's plan gets the figures"],
                  ["Dealer has no Recovery plan that month", "Saved for the month and shown in Territory Recovery → Unplanned only"],
                ]}
              />
            </Section>

            <Section title="Daybook: where the figures appear">
              <Rows
                columns={["Screen and figure", "Calculation"]}
                rows={[
                  ["Recovery Planning → Live Recovery", "Tally Receipts of the month"],
                  ["Recovery Planning → SR / CR", "Tally Sales Returns + Credit Notes of the month"],
                  ["Recovery Planning → Actual Running Recovery", "Live Recovery + SR/CR − (Due + Overdue), recalculated whenever the Daybook or Aging changes"],
                  ["Recovery Planning → Last Payment and recent payments", "Tally receipt days for months Tally covers; Excel and historical receipts for older dates"],
                  ["Territory Recovery (dealers with a plan)", "The same Live Recovery, SR/CR and Actual Running Recovery, totalled by officer and state"],
                  ["Territory Recovery → Unplanned", "Dealers without a plan: Live Recovery + SR/CR (no Due or Overdue to deduct)"],
                  ["Daily Work → Actual Total Recovery", "Live Recovery + SR/CR − (Due + Overdue)"],
                  ["Last Payment report", "Tally receipt days where Tally covers the month"],
                ]}
              />
              <p className="text-muted-foreground">
                The week view shows the month&apos;s Live Recovery and SR/CR; it does not split them by week.
              </p>
            </Section>

            <Section title="Daybook: months and uploads">
              <ul className="list-disc space-y-1 pl-5">
                <li>The current month refreshes about every 15 minutes while the connector runs.</li>
                <li>Earlier months refresh only when requested under Sync from Tally; that replaces their Excel Daybook figures.</li>
                <li>The Excel Daybook upload is refused for any month refreshed from Tally.</li>
              </ul>
            </Section>
          </>
  );
}

function SalesFlow() {
  return (
          <>
            <Section title="Sales: what each voucher does">
              <Rows
                columns={["Sales voucher", "Where it goes"]}
                rows={[
                  ["Sales bill product lines", "The dealer's sales for that product and month: Territory Plan (exact quantity) and the monthly plan's actual sales (quantity rounded like the Sales Register upload)"],
                  ["Sales Return with products", "Reduces that product's sales; shown under Returns in the dealer sidebar"],
                  ["Credit Note with products", "Reduces that product's sales; shown under Credit notes in the dealer sidebar"],
                  ["Credit Note without products", "Deducted once at dealer level: Credit Notes and Net Sales rows in Territory Plan (amount before GST)"],
                  ["Cancelled or optional vouchers", "Ignored"],
                  ["Products Tally cannot match", "Listed under Missing products; sales stay visible with NBV pending until the product is matched"],
                  ["BAG lines", "Never counted as a product"],
                ]}
              />
            </Section>
            <Section title="Sales: dealers, months and screens">
              <Rows
                columns={["Case", "Result"]}
                rows={[
                  ["Dealer with an approved plan", "Actual sales on their plan lines; products sold without a target are added to the plan (target 0)"],
                  ["Dealer without a plan", "Kept for the month: Territory Plan → Unplanned"],
                  ["Dealer with no sales ledger line in a verified month", "Zero sales for that month"],
                  ["Dealer names that do not match", "Listed under Missing dealers; fix the Dealer Alias and refresh"],
                  ["Territory Plan sales order", "A Tally month first, then an uploaded Sales Register month, then older plan actuals"],
                  ["Territory Plan → dealer sidebar", "Product wise (sales, returns, credit notes, net) and Bill wise (each bill with GST and products)"],
                  ["Sales Register upload", `Refused for months of the Tally company year (${monthText(tallyYear().from)} – ${monthText(tallyYear().to)}) while Tally Sales is on`],
                ]}
              />
            </Section>
          </>
  );
}

function NotFromTally({ daybook, sales }: { daybook: boolean; sales: boolean }) {
  return (
        <Section title="Not from Tally yet">
          <ul className="list-disc space-y-1 pl-5">
            {!sales && (
              <li>
                Sales, Product Plan and Dealer Summary still come from the Sales Register upload, so credit notes do
                not reduce sales figures there.
              </li>
            )}
            <li>Credit notes and sales returns are one SR/CR figure in Recovery; only the Daybook view lists them apart.</li>
            {!daybook && <li>Live Recovery, SR/CR and Last Payment come from the Excel Daybook upload while Daybook sync is off.</li>}
          </ul>
        </Section>
  );
}

export type FlowTopic = "aging" | "daybook" | "sales" | "uploads";
const TOPIC_TITLE: Record<FlowTopic, string> = {
  aging: "Where Aging data goes",
  daybook: "Where Daybook data goes",
  sales: "Where Sales data goes",
  uploads: "What still comes from uploads",
};

/** Contextual ⓘ help for one tab of Tally Connection (Sales, Daybook, Aging; Overview for uploads). */
export function TallyFlowHelp({ topic, daybook = false, sales = false }: { topic: FlowTopic; daybook?: boolean; sales?: boolean }) {
  return (
    <details className="rounded-md border bg-background px-3 py-2" data-flow-help={topic}>
      <summary className="cursor-pointer text-sm font-medium">ⓘ {TOPIC_TITLE[topic]}</summary>
      <div className="mt-3 space-y-6 text-sm">
        {topic === "aging" ? <AgingFlow /> : topic === "daybook" ? <DaybookFlow /> : topic === "sales" ? <SalesFlow /> : <NotFromTally daybook={daybook} sales={sales} />}
      </div>
    </details>
  );
}

/** The whole guide in one place (kept for reference and its test). */
export function TallyDataFlow({ daybook, sales = false }: { daybook: boolean; sales?: boolean }) {
  return (
    <details className="rounded-md border bg-background p-4">
      <summary className="cursor-pointer font-medium">ⓘ Where Tally data goes</summary>
      <div className="mt-4 space-y-6 text-sm">
        <AgingFlow />
        {daybook && <DaybookFlow />}
        {sales && <SalesFlow />}
        <NotFromTally daybook={daybook} sales={sales} />
      </div>
    </details>
  );
}
