# Tally Office Connector on the production site

| Stage | What comes from Tally | Switch |
|---|---|---|
| 1 | Bill-wise Aging / outstanding for current-month Recovery plans | `TALLY_SYNC_ENABLED`, `TALLY_EXPECTED_DB_HOST` |
| 2 | Daybook: Live Recovery and SR/CR on Recovery plans, Last Payment, unplanned Territory Recovery | stage 1 + `TALLY_DAYBOOK_SYNC_ENABLED` |
| 3 (not yet) | Sales | — (Sales still comes from the Sales Register upload) |

All switches are Vercel **Production** environment variables (no custom branch). A change takes effect on the
next production deploy.

## Stage 1 — bill-wise Aging

- Every 15 minutes (and on **Refresh from Tally** in a Recovery plan) the office connector reads bill-wise
  outstanding from Tally for the dealers of the **current calendar month's** active Recovery plans.
- The website checks each dealer's bills against the Tally ledger closing balance and saves a new Aging
  snapshot (source `TALLY`) plus Outstanding / Overdue / Due / Running on each Recovery plan dealer.
  Mismatched dealers are held with their previous values and listed on **Planning → Tally Connection**,
  together with dealers set to zero because no Tally ledger was found under their alias.
- Planning, opening balances, SR/CR, Live Recovery, receipts, approvals, cutoffs, week locks and older months
  stay as they are. The manual Aging upload still works.

Setup (done 1 Dec 2026): migration `20261101000000_tally_billwise_sync`, `TALLY_SYNC_ENABLED=true`,
`TALLY_EXPECTED_DB_HOST=<production database host>`, connector access from Tally Connection, and
`Configure-Cloud.cmd` on the office PC with the production address.

## Stage 2 — Daybook

What changes once `TALLY_DAYBOOK_SYNC_ENABLED=true` is deployed and the connector runs its Daybook part:

- **Current month, automatically**: about every 15 minutes the connector reads the current month's Daybook
  (receipts, credit notes, sales returns, journals). Each dealer's **Live Recovery** and **SR/CR** on that
  month's Recovery plans then come from Tally. Dealers Tally cannot match safely keep their previous figures
  and are listed for review.
- **Earlier months, only on request**: Tally Connection → Daybook lets the Super Admin refresh a month or a
  range (April 2026 onwards). A month refreshed from Tally replaces the Excel Daybook figures of that month.
- **Excel Daybook upload is blocked for any month Tally manages** (it answers "Tally Daybook manages this
  month"). Months never refreshed from Tally keep using the Excel upload.
- **Last Payment** (Recovery, Last Payment report, dealer views) and Recovery's recent-payments list use Tally's
  receipts for the dates Tally covers, and the Excel/historical receipts for everything else.
- **Territory Plan → Territory Recovery** offers **Unplanned**: dealers without a Recovery plan appear with
  their Tally receipts and SR/CR.
- **Tally Connection** adds the Daybook month view (dealer totals, vouchers, bill products from the original
  Daybook month, excluded vouchers) and an explanation for each dealer held in the Aging sync.

Setup:

1. Run the migrations from a checkout of `main` with the production environment loaded:

   ```bash
   npx prisma migrate deploy --schema prisma/schema.prisma
   ```

   It applies `20261106000000_tally_daybook_sync`, `20261118010000_tally_unplanned_recovery` and
   `20261120000000_tally_daybook_batches`: three new Tally tables, no change to existing data.
2. Deploy the code, then add `TALLY_DAYBOOK_SYNC_ENABLED=true` (Production) and redeploy when you are ready
   for Tally to take over the current month's Live Recovery and SR/CR.
3. On the office PC run the connector version that includes Daybook (1.6.x, `Run-All-Sync.cmd`). Its Sales part
   and the daily dealer reconciliation are not on production yet and will report `CLOUD_ENDPOINT_REJECTED`;
   Aging and Daybook work.
4. Check **Tally Connection → Daybook** for the current month and a current-month Recovery plan's Live Recovery.

To switch Daybook off again, remove `TALLY_DAYBOOK_SYNC_ENABLED` and redeploy: the Excel Daybook upload is
accepted again and Last Payment returns to the Excel/historical receipts. Figures Tally already wrote to
Recovery plans stay until the next upload or refresh.

## Limits (same as the test site)

- One Tally company is pinned: *Agromaxx Industry (2026-27)* with its anchor ledger. Daybook months are limited
  to April 2026 – March 2027. The 2027-28 company needs a reviewed code and connector change before April 2027.
- Aging refreshes current-calendar-month Recovery plans only. Dealers are matched by exact Dealer Alias /
  dealer name (no fuzzy matching, no new dealers).
- Requests are limited to 128 KiB each and results to 8 MiB (Daybook uploads larger months in verified
  batches); 300 authenticated requests a minute.
