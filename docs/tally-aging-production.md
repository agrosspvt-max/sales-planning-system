# Tally bill-wise Aging on the production site (stage 1)

Stage 1 brings the Tally Office Connector's bill-wise Aging / outstanding sync from the test site to production.
Sales and Daybook still come from the manual uploads.

## What it does

- Every 15 minutes (and on **Refresh from Tally** in a Recovery plan) the office connector reads bill-wise
  outstanding from Tally for the dealers of the **current calendar month's** active Recovery plans.
- The website checks each dealer's bills against the Tally ledger closing balance and saves a new Aging
  snapshot (source `TALLY`) plus Outstanding / Overdue / Due / Running on each Recovery plan dealer.
  Mismatched dealers are held with their previous values and listed on **Planning → Tally Connection**.
- Nothing else changes: planning, opening balances, SR/CR, Live Recovery, receipts, approvals, cutoffs,
  week locks and older months stay as they are. Past months keep their uploaded Aging.
- The manual Aging upload still works (for example for past months or if the connector is offline).

## One-time setup

1. **Database** (before or right after deploying): from a checkout of `main` with the production
   environment loaded, run

   ```bash
   npx prisma migrate deploy --schema prisma/schema.prisma
   ```

   It applies `20261101000000_tally_billwise_sync`: four new Tally tables and three new nullable/defaulted
   columns on `AgingSnapshot` (`source`, `sourceObservedAt`, `tallyJobId`). No existing data is changed.

2. **Vercel → Production environment variables**, then redeploy:

   | Variable | Value |
   |---|---|
   | `TALLY_SYNC_ENABLED` | `true` |
   | `TALLY_EXPECTED_DB_HOST` | the production database host (the host part of `DATABASE_URL`, `-pooler` is ignored) |

   Without both, the Tally page and connector endpoints answer "not enabled" and Recovery shows no Tally button.

3. **Connector access**: sign in as Super Admin → **Planning → Tally Connection** → **Create connector
   access**. Copy the Connector ID and the access key (shown once).

4. **Office PC**: in the connector folder run `windows\Configure-Cloud.cmd` and enter the production
   website address (`https://…`), the Connector ID and the access key. Production domains are normally not
   behind Vercel deployment protection, so answer **No** to the bypass-key question (answer Yes only if
   opening the site in a private window asks for a Vercel login).
   - One connector folder talks to one website. To keep the test site syncing too, use a second copy of
     the connector folder with its own `stateDir` / `tokenFile` in `config.json`.
   - Run **`windows\Run-Bill-Sync.cmd`** (Aging only). Do not use `Run-All-Sync.cmd` against production:
     its Sales part has no production endpoint yet.

5. **First check**: keep Tally open with *Agromaxx Industry (2026-27)*, run `windows\Sync-Once.cmd`, then open a
   current-month Recovery plan: Current Outstanding shows the Tally read time, and **Tally Connection**
   lists any held dealers. Then start `Run-Bill-Sync.cmd` and keep its window open.

## Limits (same as the test site)

- One Tally company is pinned: *Agromaxx Industry (2026-27)* with its anchor ledger. The 2027-28 company
  needs a reviewed code and connector configuration change before April 2027.
- Only current-calendar-month Recovery plans are refreshed. Dealers are matched by exact Dealer Alias /
  dealer name (no fuzzy matching, no new dealers).
- Requests are limited to 128 KiB each, results to 8 MiB, 300 authenticated requests a minute.
