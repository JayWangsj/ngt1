import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { db } from "@/lib/db";
import {
  getInventoryMovementPage,
  getLatestInventoryMovement,
} from "@/lib/inventory-history";
import { seedTestDatabase } from "../../scripts/seed-test";

const prefix = `history-${randomUUID()}`;
let productId: string;
beforeAll(async () => {
  if (
    !["/inventory_history_test", "/ngt_test"].includes(
      new URL(process.env.DATABASE_URL || "").pathname,
    )
  )
    throw new Error(
      "History integration requires inventory_history_test or ngt_test",
    );
  await seedTestDatabase();
  await db.inventoryMovement.deleteMany();
  const actor = await db.user.findFirstOrThrow({ where: { role: "OWNER" } });
  const product = await db.product.create({
    data: {
      name: "Historical disabled product",
      category: "Old category",
      usage: "REPAIR",
      costPrice: "1",
      salePrice: "2",
      stockQuantity: 45,
      enabled: false,
    },
  });
  productId = product.id;
  const dates = [
    ...Array.from({ length: 45 }, () => "2077-01-15T10:00:00Z"),
    "2026-02-28T22:59:59.999Z",
    "2026-02-28T23:00:00Z",
    "2026-03-31T21:59:59.999Z",
    "2026-03-31T22:00:00Z",
    "2026-09-30T22:00:00Z",
    "2026-10-31T22:59:59.999Z",
    "2026-10-31T23:00:00Z",
    "2024-02-28T23:00:00Z",
    "2024-02-29T23:00:00Z",
    "2025-12-31T22:59:59.999Z",
    "2025-12-31T23:00:00Z",
  ];
  await db.inventoryMovement.createMany({
    data: dates.map((date, index) => ({
      id: `${prefix}-${String(index).padStart(3, "0")}`,
      requestId: `${prefix}-${index}`,
      productId,
      actorId: actor.id,
      actorName: actor.name,
      type: "MANUAL_ADJUSTMENT",
      quantity: 1,
      stockBefore: index,
      stockAfter: index + 1,
      note: "not needed by the viewer",
      createdAt: new Date(date),
    })),
  });
});
afterAll(async () => {
  if (productId) {
    await db.inventoryMovement.deleteMany({ where: { productId } });
    await db.product.delete({ where: { id: productId } });
  }
  await db.$disconnect();
});

it("reads 20/20/5 records with stable timestamp ties and keeps inactive products", async () => {
  const pages = await Promise.all(
    [1, 2, 3].map((page) => getInventoryMovementPage("2077-01", page, "it")),
  );
  expect(pages.map((page) => page.items.length)).toEqual([20, 20, 5]);
  expect(
    pages.every(
      (page) =>
        page.total === 45 && page.pageCount === 3 && page.pageSize === 20,
    ),
  ).toBe(true);
  expect(pages.flatMap((page) => page.items.map((item) => item.id))).toEqual(
    Array.from(
      { length: 45 },
      (_, i) => `${prefix}-${String(44 - i).padStart(3, "0")}`,
    ),
  );
  expect(pages[0].items[0].productName).toBe("Historical disabled product");
  expect(pages[0].items[0]).not.toHaveProperty("note");
  expect(pages[0].items[0]).not.toHaveProperty("actorId");
  expect((await getLatestInventoryMovement("it"))?.id).toBe(`${prefix}-044`);
});
it("clamps out-of-range pages and keeps empty months on page one", async () => {
  expect(await getInventoryMovementPage("2077-01", 99999, "zh")).toMatchObject({
    page: 3,
    total: 45,
    pageCount: 3,
  });
  expect(await getInventoryMovementPage("2099-12", 99999, "it")).toEqual({
    period: "2099-12",
    page: 1,
    pageSize: 20,
    total: 0,
    pageCount: 1,
    items: [],
  });
});
it("uses Rome month boundaries through daylight saving, leap days and year changes", async () => {
  for (const [period, indexes] of [
    ["2026-03", [47, 46]],
    ["2026-04", [48]],
    ["2026-10", [50, 49]],
    ["2026-11", [51]],
    ["2024-02", [52]],
    ["2024-03", [53]],
    ["2025-12", [54]],
    ["2026-01", [55]],
  ] as const) {
    expect(
      (await getInventoryMovementPage(period, 1, "it")).items.map(
        (item) => item.id,
      ),
    ).toEqual(
      indexes.map((index) => `${prefix}-${String(index).padStart(3, "0")}`),
    );
  }
});
it("does not modify stock or historical rows when reading pages or the latest preview", async () => {
  const before = await db.inventoryMovement.findMany({
    where: { productId },
    orderBy: { id: "asc" },
  });
  const stock = await db.product.findUniqueOrThrow({
    where: { id: productId },
  });
  await getInventoryMovementPage("2077-01", 2, "zh");
  await getLatestInventoryMovement("zh");
  expect(
    await db.inventoryMovement.findMany({
      where: { productId },
      orderBy: { id: "asc" },
    }),
  ).toEqual(before);
  expect(
    await db.product.findUniqueOrThrow({ where: { id: productId } }),
  ).toEqual(stock);
});

it("returns no preview and an empty first page when there is no history", async () => {
  await db.inventoryMovement.deleteMany({ where: { productId } });
  expect(await db.inventoryMovement.count()).toBe(0);
  expect(await getLatestInventoryMovement("it")).toBeNull();
  expect(await getInventoryMovementPage("2077-01", 1, "it")).toEqual({
    period: "2077-01",
    page: 1,
    pageSize: 20,
    total: 0,
    pageCount: 1,
    items: [],
  });
});
