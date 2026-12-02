import { Prisma } from "@prisma/client";
import { db } from "./db";
import { cents } from "./domain";

export type InventoryProductQuery = {
  usage: "REPAIR" | "RETAIL";
  query: string;
  category: string;
  status: "" | "IN_STOCK" | "LOW_STOCK" | "OUT_OF_STOCK";
  brand: string;
  deviceType: string;
  model: string;
  unassigned: boolean;
  page: number;
};
export function inventoryProductParameters(params: URLSearchParams) {
  const usage = params.get("usage") ?? "REPAIR";
  const status = params.get("status") ?? "";
  const unassigned = params.get("unassigned") ?? "false";
  const page = params.get("page") ?? "1";
  if (
    !["REPAIR", "RETAIL"].includes(usage) ||
    !["", "IN_STOCK", "LOW_STOCK", "OUT_OF_STOCK"].includes(status) ||
    !["true", "false"].includes(unassigned) ||
    !/^[1-9]\d*$/.test(page) ||
    !Number.isSafeInteger(Number(page)) ||
    params.has("pageSize")
  )
    return null;
  return {
    usage,
    status,
    unassigned: unassigned === "true",
    page: Number(page),
    query: (params.get("query") ?? "").trim(),
    category: params.get("category") ?? "",
    brand: params.get("brand") ?? "",
    deviceType: params.get("deviceType") ?? "",
    model: params.get("model") ?? "",
  } as InventoryProductQuery;
}

const productInclude = {
  compatibilities: true,
  requiredByRules: {
    where: { enabled: true },
    select: { brand: true, category: true, model: true, project: true },
    orderBy: [
      { brand: "asc" },
      { category: "asc" },
      { model: "asc" },
      { project: "asc" },
    ],
  },
} satisfies Prisma.ProductInclude;
type Product = Prisma.ProductGetPayload<{ include: typeof productInclude }>;
function productView(product: Product, reservedQuantity: number) {
  return {
    id: product.id,
    name: product.name,
    category: product.category,
    usage: product.usage,
    costPrice: cents(product.costPrice),
    salePrice: cents(product.salePrice),
    stockQuantity: product.stockQuantity,
    unlimitedStock: product.unlimitedStock,
    reservedQuantity,
    minStock: product.minStock,
    favorite: product.favorite,
    enabled: product.enabled,
    compatibilities: [
      ...new Map(
        [...product.compatibilities, ...product.requiredByRules].map((rule) => [
          [rule.brand, rule.category, rule.model, rule.project]
            .map((value) => value.trim().toLocaleLowerCase())
            .join("\u0000"),
          {
            brand: rule.brand,
            category: rule.category,
            model: rule.model,
            project: rule.project,
          },
        ]),
      ).values(),
    ],
  };
}
export type InventoryProductView = ReturnType<typeof productView>;

// Map.set keeps the first position and the last value for duplicate relations.
// Reproduce that merge in SQL so concatenated searches retain the UI semantics.
function effectiveRelationsSql(usage?: InventoryProductQuery["usage"]) {
  const manualSource = usage
    ? Prisma.sql`JOIN "Product" owner ON owner.id = c."productId" WHERE owner.enabled AND owner.usage = ${usage}::"ProductUsage"`
    : Prisma.sql`WHERE c."productId" = p.id`;
  const ruleSource = usage
    ? Prisma.sql`JOIN "Product" owner ON owner.id = r."requiredProductId" WHERE owner.enabled AND owner.usage = ${usage}::"ProductUsage" AND r.enabled`
    : Prisma.sql`WHERE r."requiredProductId" = p.id AND r.enabled`;
  const whitespace =
    " \t\n\r\f\v\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff";
  return Prisma.sql`SELECT DISTINCT ON (product_id, brand_key, category_key, model_key, project_key)
    product_id, brand, category, model, project,
    first_value(source) OVER w AS first_source, first_value(position) OVER w AS first_position
    FROM (
      SELECT *, lower(btrim(brand, ${whitespace})) AS brand_key,
        lower(btrim(category, ${whitespace})) AS category_key,
        lower(btrim(model, ${whitespace})) AS model_key,
        lower(btrim(project, ${whitespace})) AS project_key
      FROM (
      SELECT c."productId" AS product_id, c.brand, c.category, c.model, c.project, 0 AS source, row_number() OVER (PARTITION BY c."productId") AS position
      FROM "ProductCompatibility" c ${manualSource}
      UNION ALL
      SELECT r."requiredProductId" AS product_id, r.brand, r.category, r.model, r.project, 1 AS source,
        row_number() OVER (PARTITION BY r."requiredProductId" ORDER BY r.brand, r.category, r.model, r.project) AS position
      FROM "PriceRule" r ${ruleSource}
      ) raw
    ) relations
    WINDOW w AS (PARTITION BY product_id, brand_key, category_key, model_key, project_key ORDER BY source, position)
    ORDER BY product_id, brand_key, category_key, model_key, project_key, source DESC, position DESC`;
}
function searchSql(query: string) {
  return Prisma.sql`strpos(lower(concat_ws(' ', p.name, p.category) || COALESCE(' ' || (
    SELECT string_agg(concat_ws(' ', brand, model, project), ' ' ORDER BY first_source, first_position)
    FROM (${effectiveRelationsSql()}) merged
  ), '')), ${query.toLocaleLowerCase()}) > 0`;
}
function productWhere(input: InventoryProductQuery): Prisma.ProductWhereInput {
  const filters: Prisma.ProductWhereInput[] = [];
  if (input.category) filters.push({ category: input.category });
  if (input.status === "OUT_OF_STOCK")
    filters.push({ unlimitedStock: false, stockQuantity: { lte: 0 } });
  if (input.status === "LOW_STOCK")
    filters.push({
      unlimitedStock: false,
      stockQuantity: { gt: 0, lte: db.product.fields.minStock },
    });
  if (input.status === "IN_STOCK")
    filters.push({
      OR: [
        { unlimitedStock: true },
        {
          AND: [
            { stockQuantity: { gt: 0 } },
            { stockQuantity: { gt: db.product.fields.minStock } },
          ],
        },
      ],
    });
  return { enabled: true, usage: input.usage, AND: filters };
}

export async function getInventoryProductPage(input: InventoryProductQuery) {
  return db.$transaction(
    async (tx) => {
      const where = productWhere(input);
      // Prisma relation and stock conditions remain shared with the ID endpoint.
      // Search uses a parameterized SQL query, applying all other conditions there too.
      const matching =
        input.query || input.brand || input.unassigned
          ? filteredSql(input)
          : null;
      const total = matching
        ? Number(
            (
              await tx.$queryRaw<{ count: bigint }[]>(
                Prisma.sql`SELECT count(*) FROM "Product" p WHERE ${matching}`,
              )
            )[0].count,
          )
        : await tx.product.count({ where });
      const pageCount = Math.max(1, Math.ceil(total / 12));
      const page = Math.min(input.page, pageCount);
      const ids = matching
        ? await tx.$queryRaw<{ id: string }[]>(
            Prisma.sql`SELECT p.id FROM "Product" p WHERE ${matching} ORDER BY p.favorite DESC, p.name ASC, p.id ASC LIMIT 12 OFFSET ${(page - 1) * 12}`,
          )
        : null;
      const products = await tx.product.findMany({
        where: ids ? { id: { in: ids.map((row) => row.id) } } : where,
        include: productInclude,
        orderBy: [{ favorite: "desc" }, { name: "asc" }, { id: "asc" }],
        ...(ids ? {} : { take: 12, skip: (page - 1) * 12 }),
      });
      const reservations = products.length
        ? await tx.workOrderProduct.groupBy({
            by: ["productId"],
            where: {
              productId: { in: products.map((product) => product.id) },
              kind: "REPAIR_PART",
              consumedAt: null,
              stockTracked: true,
              order: {
                status: {
                  in: [
                    "REPAIRING",
                    "PARTS_PENDING_CONFIRMATION",
                    "READY",
                    "REWORKING",
                  ],
                },
              },
            },
            _sum: { quantity: true },
          })
        : [];
      const reserved = new Map(
        reservations.map((row) => [row.productId, row._sum.quantity ?? 0]),
      );
      return {
        page,
        pageSize: 12 as const,
        total,
        pageCount,
        items: products.map((product) =>
          productView(product, reserved.get(product.id) ?? 0),
        ),
      };
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
  );
}

function filteredSql(input: InventoryProductQuery) {
  const filters = [
    Prisma.sql`p.enabled AND p.usage = ${input.usage}::"ProductUsage"`,
  ];
  if (input.query) filters.push(searchSql(input.query));
  else if (input.unassigned)
    filters.push(
      Prisma.sql`NOT EXISTS (SELECT 1 FROM (${effectiveRelationsSql()}) merged WHERE brand <> '')`,
    );
  else if (input.brand) {
    const relation = [Prisma.sql`brand = ${input.brand}`];
    if (input.deviceType)
      relation.push(Prisma.sql`category = ${input.deviceType}`);
    if (input.model) relation.push(Prisma.sql`model = ${input.model}`);
    filters.push(
      Prisma.sql`EXISTS (SELECT 1 FROM (${effectiveRelationsSql()}) merged WHERE ${Prisma.join(relation, " AND ")})`,
    );
  }
  if (input.category) filters.push(Prisma.sql`p.category = ${input.category}`);
  if (input.status === "OUT_OF_STOCK")
    filters.push(Prisma.sql`NOT p."unlimitedStock" AND p."stockQuantity" <= 0`);
  if (input.status === "LOW_STOCK")
    filters.push(
      Prisma.sql`NOT p."unlimitedStock" AND p."stockQuantity" > 0 AND p."stockQuantity" <= p."minStock"`,
    );
  if (input.status === "IN_STOCK")
    filters.push(
      Prisma.sql`(p."unlimitedStock" OR (p."stockQuantity" > 0 AND p."stockQuantity" > p."minStock"))`,
    );
  return Prisma.join(filters, " AND ");
}
export async function getInventoryProductIds(input: InventoryProductQuery) {
  const rows =
    input.query || input.brand || input.unassigned
      ? await db.$queryRaw<{ id: string }[]>(
          Prisma.sql`SELECT p.id FROM "Product" p WHERE ${filteredSql(input)} ORDER BY p.favorite DESC, p.name ASC, p.id ASC`,
        )
      : await db.product.findMany({
          where: productWhere(input),
          select: { id: true },
          orderBy: [{ favorite: "desc" }, { name: "asc" }, { id: "asc" }],
        });
  return { ids: rows.map((row) => row.id), total: rows.length };
}
export async function getInventoryProductMetadata(
  usage: InventoryProductQuery["usage"],
) {
  return db.$transaction(
    async (tx) => {
      const [stats] = await tx.$queryRaw<
        {
          productCount: bigint;
          stockTotal: bigint;
          stockCost: Prisma.Decimal;
        }[]
      >(Prisma.sql`
      SELECT count(*) AS "productCount",
        COALESCE(sum("stockQuantity") FILTER (WHERE NOT "unlimitedStock"), 0)::bigint AS "stockTotal",
        COALESCE(sum("costPrice" * "stockQuantity") FILTER (WHERE NOT "unlimitedStock"), 0) AS "stockCost"
      FROM "Product" WHERE enabled AND usage = ${usage}::"ProductUsage"`);
      const categories = await tx.$queryRaw<{ category: string }[]>(Prisma.sql`
        SELECT category FROM (
          SELECT DISTINCT ON (category) category, favorite, name, id
          FROM "Product" WHERE enabled AND usage = ${usage}::"ProductUsage"
          ORDER BY category, favorite ASC, name DESC, id DESC
        ) options ORDER BY favorite DESC, name ASC, id ASC`);
      const navigation = await tx.$queryRaw<
        { brand: string; category: string; model: string }[]
      >(Prisma.sql`
      SELECT brand, category, model FROM (
        SELECT DISTINCT ON (merged.brand, merged.category, merged.model)
          merged.brand, merged.category, merged.model, p.favorite, p.name, p.id,
          merged.first_source, merged.first_position
        FROM (${effectiveRelationsSql(usage)}) merged JOIN "Product" p ON p.id = merged.product_id
        WHERE p.enabled AND p.usage = ${usage}::"ProductUsage"
        ORDER BY merged.brand, merged.category, merged.model,
          p.favorite ASC, p.name DESC, p.id DESC, merged.first_source DESC, merged.first_position DESC
      ) options ORDER BY favorite DESC, name ASC, id ASC, first_source ASC, first_position ASC`);
      return {
        usage,
        productCount: Number(stats.productCount),
        stockTotal: Number(stats.stockTotal),
        stockCost: cents(stats.stockCost),
        categories: categories.map((row) => row.category),
        navigation,
      };
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
  );
}
export type InventoryProductPage = Awaited<
  ReturnType<typeof getInventoryProductPage>
>;
export type InventoryProductMetadata = Awaited<
  ReturnType<typeof getInventoryProductMetadata>
>;
