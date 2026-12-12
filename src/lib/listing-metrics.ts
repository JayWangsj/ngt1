import { Prisma } from "@prisma/client";
import { db } from "./db";
import { getBusinessDay, romeDateRange } from "./business-date";
import { customerLoyalty } from "./listing-order";

export function frequencyWindow(day: string) {
  const shift = (days: number) => {
    const date = new Date(`${day}T12:00:00Z`);
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().slice(0, 10);
  };
  return romeDateRange(shift(-89), shift(1));
}

// Aggregate receipts before joining details: neither multiple items nor multiple
// devices may multiply a payment. REFUNDED can also mean a partial refund.
export async function listingMetricsSql(client: Prisma.TransactionClient = db) {
  const range = frequencyWindow(await getBusinessDay(client));
  return Prisma.sql`
    order_receipts AS (
      SELECT "orderId" AS id, sum(amount) AS net
      FROM "Payment" WHERE "orderId" IS NOT NULL GROUP BY "orderId"
    ),
    delivered_orders AS (
      SELECT o.id, o."deviceId", r.net,
        COALESCE(o."pickedUpAt", (
          SELECT min(h."createdAt") FROM "StatusHistory" h
          WHERE h."orderId" = o.id AND h.to = 'COMPLETED'
        )) AS delivered_at
      FROM "WorkOrder" o JOIN order_receipts r ON r.id = o.id
      WHERE o.status <> 'CANCELLED' AND r.net > 0
    ),
    valid_orders AS (
      SELECT * FROM delivered_orders WHERE delivered_at IS NOT NULL
    ),
    recent_orders AS (
      SELECT * FROM valid_orders
      WHERE delivered_at >= ${range.gte} AND delivered_at < ${range.lt}
    ),
    recent_sales AS (
      SELECT s.id FROM "RetailSale" s
      JOIN (SELECT "saleId", sum(amount) AS net FROM "Payment"
        WHERE "saleId" IS NOT NULL GROUP BY "saleId") r ON r."saleId" = s.id
      WHERE r.net > 0 AND s."createdAt" >= ${range.gte} AND s."createdAt" < ${range.lt}
    ),
    part_uses AS (
      SELECT p."productId" AS id, p."orderId", min(p."consumedAt") AS used_at
      FROM "WorkOrderProduct" p JOIN "WorkOrder" o ON o.id = p."orderId"
      WHERE p.kind = 'REPAIR_PART' AND p."consumedAt" IS NOT NULL
        AND o.status <> 'CANCELLED'
      GROUP BY p."productId", p."orderId"
    ),
    product_events AS (
      SELECT id, 'order:' || "orderId" AS business_id FROM part_uses
        WHERE used_at >= ${range.gte} AND used_at < ${range.lt}
      UNION
      SELECT p."productId", 'order:' || p."orderId"
        FROM "WorkOrderProduct" p JOIN recent_orders o ON o.id = p."orderId"
        WHERE p.kind = 'RETAIL_ADDON' AND p."consumedAt" IS NOT NULL
      UNION
      SELECT i."productId", 'sale:' || i."saleId"
        FROM "RetailSaleItem" i JOIN recent_sales s ON s.id = i."saleId"
    ),
    product_frequency AS (
      SELECT id, count(*)::int AS frequency FROM product_events GROUP BY id
    ),
    service_events AS (
      SELECT i."quickServiceId" AS id, 'order:' || i."orderId" AS business_id
        FROM "WorkOrderItem" i JOIN recent_orders o ON o.id = i."orderId"
        WHERE i."quickServiceId" IS NOT NULL
      UNION
      SELECT i."quickServiceId", 'sale:' || i."saleId"
        FROM "RetailServiceItem" i JOIN recent_sales s ON s.id = i."saleId"
        WHERE i."quickServiceId" IS NOT NULL
    ),
    service_frequency AS (
      SELECT id, count(*)::int AS frequency FROM service_events GROUP BY id
    ),
    rule_frequency AS (
      SELECT i."ruleId" AS id, count(DISTINCT i."orderId")::int AS frequency
        FROM "WorkOrderItem" i JOIN recent_orders o ON o.id = i."orderId"
        WHERE i."ruleId" IS NOT NULL GROUP BY i."ruleId"
    ),
    customer_orders AS (
      SELECT d."customerId" AS id, o.id AS order_id, o.net, o.delivered_at
        FROM valid_orders o JOIN "Device" d ON d.id = o."deviceId"
      UNION
      SELECT d."customerId", o.id, o.net, o.delivered_at FROM valid_orders o
        JOIN "WorkOrderDevice" od ON od."orderId" = o.id
        JOIN "Device" d ON d.id = od."deviceId"
    ),
    customer_metrics AS (
      SELECT id, count(*)::int AS count, (sum(net) * 100)::bigint AS net_cents,
        count(*) FILTER (WHERE delivered_at >= ${range.gte} AND delivered_at < ${range.lt})::int AS frequency
      FROM customer_orders GROUP BY id
    )`;
}

export async function getCatalogFrequencies(
  kind: "product" | "service" | "rule",
) {
  const source = {
    product: Prisma.sql`product_frequency`,
    service: Prisma.sql`service_frequency`,
    rule: Prisma.sql`rule_frequency`,
  }[kind];
  const rows = await db.$queryRaw<{ id: string; frequency: number }[]>(
    Prisma.sql`WITH ${await listingMetricsSql()} SELECT id, frequency FROM ${source}`,
  );
  return new Map(rows.map((row) => [row.id, row.frequency]));
}

export async function getCustomerMetrics(canViewAmount: boolean) {
  const rows = await db.$queryRaw<
    { id: string; count: number; net_cents: bigint; frequency: number }[]
  >(
    Prisma.sql`WITH ${await listingMetricsSql()} SELECT * FROM customer_metrics`,
  );
  return new Map(
    rows.map((row) => [
      row.id,
      {
        recentFrequency: row.frequency,
        loyalty: customerLoyalty(
          row.count,
          Number(row.net_cents),
          canViewAmount,
        ),
      },
    ]),
  );
}
