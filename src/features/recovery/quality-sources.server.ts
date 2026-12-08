import "server-only";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";

/** These published sources also work when the local Prisma schema predates the connector. */
function verifiedTallyDatabase() {
  if (process.env.TALLY_SYNC_ENABLED !== "true") return false;
  const normalize = (host: string) => host.toLowerCase().replace("-pooler.", ".");
  try {
    const expected = process.env.TALLY_EXPECTED_DB_HOST;
    return !!expected && normalize(new URL(process.env.DATABASE_URL ?? "").hostname) === normalize(expected);
  } catch {
    return false;
  }
}

export type PublishedReceiptMonth = {
  dealerId: string;
  monthKey: string;
  throughDate: string;
  receiptDays: Record<string, string>;
};

export async function loadPublishedReceiptMonths(dealerIds: string[], through: string, from?: string) {
  if (!dealerIds.length || !verifiedTallyDatabase() || process.env.TALLY_DAYBOOK_SYNC_ENABLED !== "true") return [];
  const [columns] = await prisma.$queryRaw<{ available: boolean }[]>`
    SELECT to_regclass('"TallyDaybookDealerMonth"') IS NOT NULL AS available
  `;
  if (!columns?.available) return [];
  return prisma.$queryRaw<PublishedReceiptMonth[]>`
    SELECT "dealerId", "monthKey", "throughDate", "receiptDays"
    FROM "TallyDaybookDealerMonth"
    WHERE "dealerId" = ANY(${dealerIds}::text[])
      AND "monthKey" BETWEEN ${from?.slice(0, 7) ?? "2000-01"} AND ${through.slice(0, 7)}
  `;
}

export function publishedDaybookEnabled() {
  return verifiedTallyDatabase() && process.env.TALLY_DAYBOOK_SYNC_ENABLED === "true";
}

/**
 * The latest successful Daybook capture of each month up to `through`, trimmed in the database to what the
 * report reads: the dealer rows of `dealerIds` and the vouchers whose party name is in `partyNames`. The
 * capture's version and status are kept, so incomplete captures are still rejected by the caller.
 */
export async function loadPublishedDaybookCaptures(through: string, dealerIds: string[], partyNames: string[]) {
  if (!dealerIds.length || !publishedDaybookEnabled()) return [];
  const [columns] = await prisma.$queryRaw<{ available: boolean }[]>`
    SELECT to_regclass('"TallyDaybookJob"') IS NOT NULL AND to_regclass('"TallyConnection"') IS NOT NULL AS available
  `;
  if (!columns?.available) return [];
  return prisma.$queryRaw<{ summary: Prisma.JsonValue; monthKey: string }[]>`
    SELECT "monthKey", CASE WHEN jsonb_typeof("summary") = 'object' THEN jsonb_build_object(
      'dealerRows', COALESCE((
        SELECT jsonb_agg(dealer_row.value ORDER BY dealer_row.position) FROM jsonb_array_elements(
          CASE WHEN jsonb_typeof("summary"->'dealerRows') = 'array' THEN "summary"->'dealerRows' ELSE '[]'::jsonb END
        ) WITH ORDINALITY AS dealer_row(value, position) WHERE dealer_row.value->>'key' = ANY(${dealerIds}::text[])
      ), '[]'::jsonb),
      '_daybookProducts', CASE WHEN jsonb_typeof("summary" #> '{_daybookProducts,capture,vouchers}') = 'array'
        THEN jsonb_build_object('capture', jsonb_build_object(
          'version', "summary" #> '{_daybookProducts,capture,version}',
          'status', "summary" #> '{_daybookProducts,capture,status}',
          'vouchers', COALESCE((
            SELECT jsonb_agg(voucher.value ORDER BY voucher.position)
            FROM jsonb_array_elements("summary" #> '{_daybookProducts,capture,vouchers}') WITH ORDINALITY AS voucher(value, position)
            WHERE voucher.value->>'partyName' = ANY(${partyNames}::text[])
          ), '[]'::jsonb)))
        END
    ) END AS "summary" FROM (
      SELECT DISTINCT ON (j."monthKey") j."summary", j."monthKey", j."completedAt", j."id"
      FROM "TallyDaybookJob" j
      JOIN "TallyConnection" c ON c."id" = j."connectionId"
      WHERE c."enabled" = true AND j."status" = 'SUCCEEDED' AND j."monthKey" <= ${through.slice(0, 7)}
      ORDER BY j."monthKey", j."completedAt" DESC NULLS LAST, j."id" DESC
    ) latest
    ORDER BY "completedAt" DESC NULLS LAST, "id" DESC
  `;
}

type SalesAmount = { dealerId: string; amount: string };
type UploadMonth = { monthKey: string; complete: boolean; coveredDealerIds: string[]; actuals: SalesAmount[] };
type TallyMonth = { monthKey: string; actualDealerIds: string[]; actuals: SalesAmount[] };

export async function loadPublishedRecoverySales(dealers: string[], months: string[]) {
  const [tables] = await prisma.$queryRaw<{ uploads: boolean; tally: boolean }[]>`
    SELECT to_regclass('"SalesUploadMonth"') IS NOT NULL AND to_regclass('"SalesUploadActual"') IS NOT NULL AS uploads,
           to_regclass('"TallySalesSnapshot"') IS NOT NULL AND to_regclass('"TallySalesActual"') IS NOT NULL AS tally
  `;
  const [uploads, tallySales] = await Promise.all([
    tables?.uploads ? prisma.$queryRaw<UploadMonth[]>`
      SELECT m."monthKey", m."complete", m."coveredDealerIds",
        COALESCE(jsonb_agg(jsonb_build_object('dealerId', a."dealerId", 'amount', a."amount"::text))
          FILTER (WHERE a."dealerId" IS NOT NULL), '[]'::jsonb) AS actuals
      FROM "SalesUploadMonth" m
      LEFT JOIN "SalesUploadActual" a ON a."monthId" = m."id" AND a."dealerId" = ANY(${dealers}::text[])
      WHERE m."monthKey" = ANY(${months}::text[])
      GROUP BY m."id"
    ` : [],
    tables?.tally && verifiedTallyDatabase() && process.env.TALLY_SALES_SYNC_ENABLED === "true"
      ? prisma.$queryRaw<TallyMonth[]>`
        WITH snapshots AS (
          SELECT DISTINCT ON ("monthKey") "id", "monthKey", "actualDealerIds"
          FROM "TallySalesSnapshot"
          WHERE "monthKey" = ANY(${months}::text[]) AND "actualDealerIds" && ${dealers}::text[]
          ORDER BY "monthKey", "observedAt" DESC, "id" DESC
        )
        SELECT s."monthKey", s."actualDealerIds",
          COALESCE(jsonb_agg(jsonb_build_object('dealerId', a."dealerId", 'amount', a."amount"::text))
            FILTER (WHERE a."dealerId" IS NOT NULL), '[]'::jsonb) AS actuals
        FROM snapshots s
        LEFT JOIN "TallySalesActual" a ON a."snapshotId" = s."id" AND a."dealerId" = ANY(${dealers}::text[])
        GROUP BY s."id", s."monthKey", s."actualDealerIds"
      ` : [],
  ]);
  return { uploads, tallySales };
}
