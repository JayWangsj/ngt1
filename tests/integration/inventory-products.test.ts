import { afterAll, beforeEach, expect, it } from "vitest";
import { db } from "@/lib/db";
import { inventoryStatus } from "@/lib/domain";
import {
  getInventoryProductPage,
  getInventoryProductIds,
  getInventoryProductMetadata,
  inventoryProductParameters,
  type InventoryProductQuery,
} from "@/lib/inventory-products";
import { seedInventoryProducts } from "../fixtures/inventory-products";

const query = (input: Partial<InventoryProductQuery> = {}) => ({
  ...inventoryProductParameters(new URLSearchParams())!,
  ...input,
});
const id = (i: number) => `inventory-page-${String(i).padStart(5, "0")}`;
beforeEach(async () => {
  await seedInventoryProducts();
});
afterAll(async () => {
  await db.$disconnect();
});

it("paginates 12/12/1, clamps pages, and orders tied names by id after favorites", async () => {
  await db.product.updateMany({
    where: { enabled: true },
    data: { name: "Same" },
  });
  await db.product.update({ where: { id: id(24) }, data: { favorite: true } });
  const pages = await Promise.all(
    [1, 2, 3].map((page) => getInventoryProductPage(query({ page }))),
  );
  expect(pages.map((page) => page.items.length)).toEqual([12, 12, 1]);
  expect(
    pages.every(
      (page) =>
        page.total === 25 && page.pageCount === 3 && page.pageSize === 12,
    ),
  ).toBe(true);
  const ids = pages.flatMap((page) => page.items.map((item) => item.id));
  expect(ids).toEqual([id(24), ...Array.from({ length: 24 }, (_, i) => id(i))]);
  expect((await getInventoryProductIds(query())).ids).toEqual(ids);
  expect(
    (await getInventoryProductPage(query({ page: 9007199254740991 }))).page,
  ).toBe(3);
  expect(
    await getInventoryProductPage(query({ category: "missing", page: 99 })),
  ).toMatchObject({ page: 1, total: 0, pageCount: 1, items: [] });
});

it("matches the previous concatenated search and navigation rules, including overwritten relations", async () => {
  await db.product.update({
    where: { id: id(0) },
    data: { name: "Schermo 50%_ telefono" },
  });
  await db.priceRule.create({
    data: {
      requiredProductId: id(0),
      brand: "apple",
      category: "PHONE",
      model: "iPhone 12",
      project: "Display",
      suggested: "1",
    },
  });
  await db.priceRule.create({
    data: {
      requiredProductId: id(2),
      brand: "Nokia",
      category: "TABLET",
      model: "N2",
      project: "Invisible",
      suggested: "1",
      enabled: false,
    },
  });
  await db.productCompatibility.create({
    data: {
      productId: id(1),
      brand: "Apple",
      category: "TABLET",
      model: "Other",
      project: "Extra",
    },
  });
  await db.productCompatibility.deleteMany({ where: { productId: id(4) } });
  const raw = await db.product.findMany({
    where: { enabled: true },
    include: {
      compatibilities: true,
      requiredByRules: {
        where: { enabled: true },
        orderBy: [
          { brand: "asc" },
          { category: "asc" },
          { model: "asc" },
          { project: "asc" },
        ],
      },
    },
    orderBy: [{ favorite: "desc" }, { name: "asc" }, { id: "asc" }],
  });
  const inputs = [
    query(),
    query({ brand: "Apple" }),
    query({ brand: "apple" }),
    query({ brand: "Apple", deviceType: "PHONE", model: "Galaxy 10" }),
    query({ brand: "Apple", deviceType: "TABLET", model: "Other" }),
    query({ unassigned: true }),
    ...[
      "IPHONE",
      "12 Display",
      "Screen apple",
      "telefono Screen",
      "50%_",
      "%",
      "_",
      "Invisible",
      "PHONE",
      "Apple",
      "nonexistent",
    ].map((text) => query({ query: text, brand: "missing", unassigned: true })),
    query({ query: "Paged", category: "Battery", status: "IN_STOCK" }),
  ];
  for (const input of inputs) {
    const expected = raw
      .filter((product) => {
        const merged = [
          ...new Map(
            [...product.compatibilities, ...product.requiredByRules].map(
              (entry) => [
                [entry.brand, entry.category, entry.model, entry.project]
                  .map((value) => value.trim().toLocaleLowerCase())
                  .join("\u0000"),
                entry,
              ],
            ),
          ).values(),
        ];
        const search = input.query.trim().toLocaleLowerCase();
        const matchesDevice = input.unassigned
          ? !merged.some((entry) => entry.brand)
          : merged.some(
              (entry) =>
                (!input.brand || entry.brand === input.brand) &&
                (!input.deviceType || entry.category === input.deviceType) &&
                (!input.model || entry.model === input.model),
            ) || !input.brand;
        return (
          product.usage === input.usage &&
          (!input.category || product.category === input.category) &&
          (!input.status ||
            (product.unlimitedStock
              ? "IN_STOCK"
              : inventoryStatus(product.stockQuantity, product.minStock)) ===
              input.status) &&
          (!search ||
            [
              product.name,
              product.category,
              ...merged.flatMap((entry) => [
                entry.brand,
                entry.model,
                entry.project,
              ]),
            ]
              .join(" ")
              .toLocaleLowerCase()
              .includes(search)) &&
          (search || matchesDevice)
        );
      })
      .map((product) => product.id);
    const actual = await getInventoryProductIds(input);
    expect(actual.ids, JSON.stringify(input)).toEqual(expected);
    const page = await getInventoryProductPage(input);
    expect(page.total).toBe(expected.length);
    expect(page.items.map((item) => item.id)).toEqual(expected.slice(0, 12));
  }
  const metadata = await getInventoryProductMetadata("REPAIR");
  expect(metadata.navigation).toContainEqual({
    brand: "apple",
    category: "PHONE",
    model: "iPhone 12",
  });
  expect(metadata.navigation.some((entry) => entry.brand === "Nokia")).toBe(
    false,
  );
});

it("keeps statuses, unlimited stock and full-usage Decimal totals independent of filters", async () => {
  await db.product.update({
    where: { id: id(0) },
    data: { stockQuantity: 2, minStock: 2 },
  });
  await db.product.create({
    data: {
      id: "unlimited",
      name: "Unlimited",
      usage: "RETAIL",
      category: "Retail",
      unlimitedStock: true,
      costPrice: "999.99",
      salePrice: "1",
    },
  });
  expect(
    (await getInventoryProductIds(query({ status: "LOW_STOCK" }))).ids,
  ).toEqual([id(0)]);
  expect(
    (
      await getInventoryProductIds(
        query({ usage: "RETAIL", status: "IN_STOCK" }),
      )
    ).ids,
  ).toEqual(["unlimited"]);
  expect(
    (
      await getInventoryProductPage(
        query({ usage: "RETAIL", query: "Unlimited", status: "OUT_OF_STOCK" }),
      )
    ).total,
  ).toBe(0);
  expect(await getInventoryProductMetadata("REPAIR")).toMatchObject({
    productCount: 25,
    stockTotal: 162,
    stockCost: 19926,
  });
  expect(await getInventoryProductMetadata("RETAIL")).toMatchObject({
    productCount: 1,
    stockTotal: 0,
    stockCost: 0,
  });
  expect(
    (
      await getInventoryProductPage(
        query({ brand: "Apple", status: "IN_STOCK" }),
      )
    ).total,
  ).toBeLessThan(25);
  expect(
    (await getInventoryProductMetadata("REPAIR")).categories.sort(),
  ).toEqual(["Battery", "Screen"]);
});

it("only counts reservations in active work orders on the current page and never writes business data", async () => {
  const device = await db.device.findFirstOrThrow();
  const statuses = [
    "REPAIRING",
    "PARTS_PENDING_CONFIRMATION",
    "READY",
    "REWORKING",
    "COMPLETED",
  ] as const;
  for (const [index, status] of statuses.entries()) {
    const order = await db.workOrder.create({
      data: {
        code: `RES-${index}`,
        deviceId: device.id,
        fault: "test",
        status,
      },
    });
    await db.workOrderProduct.createMany({
      data: [
        {
          orderId: order.id,
          productId: id(0),
          productName: "Part",
          category: "Screen",
          kind: "REPAIR_PART",
          unitPrice: "1",
          quantity: 1,
        },
        {
          orderId: order.id,
          productId: id(24),
          productName: "Part",
          category: "Screen",
          kind: "REPAIR_PART",
          unitPrice: "1",
          quantity: 2,
        },
        {
          orderId: order.id,
          productId: id(2),
          productName: "Part",
          category: "Screen",
          kind: "REPAIR_PART",
          unitPrice: "1",
          quantity: 3,
          consumedAt: new Date(),
        },
        {
          orderId: order.id,
          productId: id(3),
          productName: "Part",
          category: "Screen",
          kind: "REPAIR_PART",
          unitPrice: "1",
          quantity: 3,
          stockTracked: false,
        },
      ],
    });
  }
  const snapshot = async () =>
    JSON.stringify(
      await Promise.all([
        db.product.findMany({ orderBy: { id: "asc" } }),
        db.workOrder.findMany({ orderBy: { id: "asc" } }),
        db.workOrderProduct.findMany({ orderBy: { id: "asc" } }),
        db.inventoryMovement.findMany({ orderBy: { id: "asc" } }),
        db.auditLog.findMany({ orderBy: { id: "asc" } }),
      ]),
    );
  const before = await snapshot();
  const first = await getInventoryProductPage(query());
  expect(first.items.find((item) => item.id === id(0))?.reservedQuantity).toBe(
    4,
  );
  expect(first.items.find((item) => item.id === id(2))?.reservedQuantity).toBe(
    0,
  );
  expect(first.items.find((item) => item.id === id(3))?.reservedQuantity).toBe(
    0,
  );
  const last = await getInventoryProductPage(query({ page: 3 }));
  expect(last.items[0].reservedQuantity).toBe(8);
  await getInventoryProductIds(query());
  await getInventoryProductMetadata("REPAIR");
  expect(await snapshot()).toBe(before);
});

it("handles an empty database without querying detail or retaining disabled product options", async () => {
  await db.product.updateMany({ data: { enabled: false } });
  expect(await getInventoryProductPage(query())).toMatchObject({
    page: 1,
    pageCount: 1,
    total: 0,
    items: [],
  });
  expect(await getInventoryProductIds(query())).toEqual({ ids: [], total: 0 });
  expect(await getInventoryProductMetadata("REPAIR")).toMatchObject({
    productCount: 0,
    stockTotal: 0,
    stockCost: 0,
    navigation: [],
    categories: [],
  });
});

it("merges trimmed Unicode whitespace keys and keeps the last raw value without leaking superseded navigation", async () => {
  await db.productCompatibility.updateMany({
    where: { productId: "inventory-page-00000" },
    data: { brand: "\tUnique\u00a0", project: "\tDisplay " },
  });
  await db.priceRule.create({
    data: {
      requiredProductId: "inventory-page-00000",
      brand: "Unique",
      category: "PHONE",
      model: "iPhone 12",
      project: "Display",
      suggested: "1",
    },
  });
  expect(
    (await getInventoryProductPage(query({ brand: "Unique" }))).items.map(
      (item) => item.id,
    ),
  ).toEqual(["inventory-page-00000"]);
  expect(
    (await getInventoryProductPage(query({ brand: "\tUnique\u00a0" }))).total,
  ).toBe(0);
  const item = (
    await getInventoryProductPage(query({ query: "Unique iPhone 12 Display" }))
  ).items[0];
  expect(item.compatibilities).toEqual([
    {
      brand: "Unique",
      category: "PHONE",
      model: "iPhone 12",
      project: "Display",
    },
  ]);
  const metadata = await getInventoryProductMetadata("REPAIR");
  expect(metadata.navigation.some((entry) => entry.brand.includes("\t"))).toBe(
    false,
  );
});
