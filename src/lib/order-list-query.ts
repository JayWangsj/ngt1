import { Prisma } from "@prisma/client";
import { db } from "./db";

type Filters = {
  q: string;
  view: string;
  status: string;
  type: string;
  attention: string;
  range?: { gte: Date; lt: Date };
  today: string;
};

const active = Prisma.sql`o.status NOT IN ('COMPLETED', 'CANCELLED', 'REFUNDED')`;
const amountLimit = 100_000_000;

function search(q: string) {
  // Match Prisma's PostgreSQL contains pattern, including LIKE wildcards.
  const pattern = `%${q}%`;
  const numeric = /^\d+$/.test(q) && Number(q) <= 2147483647;
  return Prisma.sql`
    matching_customer AS (
      SELECT id FROM "Customer" WHERE name ILIKE ${pattern} OR phone ILIKE ${pattern}
      UNION SELECT "customerId" FROM "CustomerPhone" WHERE phone ILIKE ${pattern}
    ), matching_device AS (
      SELECT id FROM "Device" WHERE brand ILIKE ${pattern} OR model ILIKE ${pattern} OR imei ILIKE ${pattern}
    ), matching_order AS (
      ${/^[RSV]-\d{11}$/i.test(q) ? Prisma.sql`SELECT id FROM "WorkOrder" WHERE code = ${q.toUpperCase()} UNION` : Prisma.empty}
      SELECT id FROM "WorkOrder" WHERE code ILIKE ${pattern} OR fault ILIKE ${pattern}
        OR "faultNote" ILIKE ${pattern} OR "inspectionResult" ILIKE ${pattern} OR notes ILIKE ${pattern}
        ${numeric ? Prisma.sql`OR number = ${Number(q)}` : Prisma.empty}
      UNION SELECT o.id FROM "WorkOrder" o JOIN matching_device d ON d.id = o."deviceId"
      UNION SELECT "orderId" FROM "WorkOrderDevice" od JOIN matching_device d ON d.id = od."deviceId"
      UNION SELECT o.id FROM "WorkOrder" o JOIN "Device" d ON d.id = o."deviceId"
        JOIN matching_customer c ON c.id = d."customerId"
      UNION SELECT "orderId" FROM "WorkOrderItem" WHERE project ILIKE ${pattern}
    ),`;
}

function candidates({
  q,
  view,
  status,
  type,
  attention,
  range,
  today,
}: Filters) {
  const filters = [Prisma.sql`true`];
  if (view === "active" || attention === "unpaid" || attention === "overdue")
    filters.push(active);
  if (view === "ready") filters.push(Prisma.sql`o.status = 'READY'`);
  if (view === "closed") filters.push(Prisma.sql`NOT (${active})`);
  if (status) filters.push(Prisma.sql`o.status = ${status}::"Status"`);
  if (type) filters.push(Prisma.sql`o.type = ${type}::"WorkOrderType"`);
  if (range)
    filters.push(
      Prisma.sql`o."createdAt" >= ${range.gte} AND o."createdAt" < ${range.lt}`,
    );
  if (attention === "overdue")
    filters.push(Prisma.sql`(
      (o.type = 'QUICK_SERVICE' AND (o."expectedAt" < ${today + "T00:00"}
        OR (o."expectedAt" IS NULL AND o."dueDate" < ${today})))
      OR (o.type = 'REPAIR' AND
        CASE WHEN o."afterSalesOpen" THEN o."afterSalesDueDate" ELSE o."dueDate" END < ${today})
    )`);
  return Prisma.sql`
    ${q ? search(q) : Prisma.empty}
    candidates AS MATERIALIZED (
      SELECT o.id, o."createdAt", o."updatedAt", o."inspectionFee", o."orderDiscount",
        o."afterSalesFee", o."includeVat"
      FROM "WorkOrder" o ${q ? Prisma.sql`JOIN matching_order m ON m.id = o.id` : Prisma.empty}
      WHERE ${Prisma.join(filters, " AND ")}
    )`;
}

const unpaid = Prisma.sql`
  , item_totals AS (
    SELECT i."orderId", sum(i.final) AS gross, sum(i.discount) AS discount,
      bool_or(abs(i.final) >= ${amountLimit} OR i.discount < 0 OR i.discount >= ${amountLimit} OR i.discount > i.final) AS invalid
    FROM "WorkOrderItem" i JOIN candidates c ON c.id = i."orderId" GROUP BY i."orderId"
  ), product_totals AS (
    SELECT p."orderId", sum(p."unitPrice" * p.quantity - p.discount) AS due,
      bool_or(p.quantity <= 0 OR abs(p."unitPrice") >= ${amountLimit}
        OR p.discount < 0 OR p.discount >= ${amountLimit} OR p.discount > p."unitPrice" * p.quantity) AS invalid
    FROM "WorkOrderProduct" p JOIN candidates c ON c.id = p."orderId" GROUP BY p."orderId"
  ), payment_totals AS (
    SELECT p."orderId", sum(p.amount) AS paid, bool_or(abs(p.amount) >= ${amountLimit}) AS invalid
    FROM "Payment" p JOIN candidates c ON c.id = p."orderId" GROUP BY p."orderId"
  ), amounts AS (
    SELECT c.id, c."createdAt", c."updatedAt", c."includeVat",
      coalesce(i.gross, 0) + c."inspectionFee" - coalesce(i.discount, 0) - c."orderDiscount" AS net,
      c."afterSalesFee" + coalesce(p.due, 0) - coalesce(r.paid, 0) AS extra,
      (coalesce(i.invalid, false) OR coalesce(p.invalid, false) OR coalesce(r.invalid, false)
        OR c."inspectionFee" < 0 OR c."inspectionFee" >= ${amountLimit}
        OR c."afterSalesFee" < 0 OR c."afterSalesFee" >= ${amountLimit}
        OR abs(c."orderDiscount") >= ${amountLimit}
        OR coalesce(i.discount, 0) + c."orderDiscount" < 0
        OR coalesce(i.discount, 0) + c."orderDiscount" > coalesce(i.gross, 0) + c."inspectionFee") AS invalid
    FROM candidates c LEFT JOIN item_totals i ON i."orderId" = c.id
      LEFT JOIN product_totals p ON p."orderId" = c.id
      LEFT JOIN payment_totals r ON r."orderId" = c.id
  ), matching AS MATERIALIZED (
    SELECT id, "createdAt", "updatedAt" FROM amounts
    WHERE net + CASE WHEN "includeVat" THEN round(net * 0.22, 2) ELSE 0 END + extra > 0
  )`;

export async function optimizedOrderPage<T>(
  filters: Filters,
  requestedPage: number,
  pageSize: number,
  load: (tx: Prisma.TransactionClient, ids: string[]) => Promise<T[]>,
) {
  return db.$transaction(
    async (tx) => {
      const isUnpaid = filters.attention === "unpaid";
      const [result] = await tx.$queryRaw<
        { total: number; invalid: boolean; ids: string[] }[]
      >`
      WITH ${candidates(filters)} ${isUnpaid ? unpaid : Prisma.sql`, matching AS (SELECT * FROM candidates)`},
      totals AS (SELECT count(*)::int AS total FROM matching)
      SELECT total, ${isUnpaid ? Prisma.sql`EXISTS (SELECT 1 FROM amounts WHERE invalid)` : Prisma.sql`false`} AS invalid,
        ARRAY(
          SELECT id FROM matching ORDER BY "updatedAt" DESC, "createdAt" DESC, id DESC
          LIMIT ${pageSize}
          OFFSET (SELECT (least(${requestedPage}, greatest(1, ceil(total::numeric / ${pageSize}))) - 1) * ${pageSize} FROM totals)
        ) AS ids
      FROM totals`;
      if (result.invalid) {
        console.warn(
          "[order-list] unsupported legacy amount; using application calculation",
        );
        return null;
      }
      return {
        totalCount: result.total,
        orders: result.ids.length ? await load(tx, result.ids) : [],
      };
    },
    {
      isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
      timeout: 15_000,
    },
  );
}
