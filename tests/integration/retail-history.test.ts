import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { db } from "@/lib/db";
import { cents, decimal } from "@/lib/domain";
import {
  getRetailHistoryPage,
  getRetailSaleDetail,
} from "@/lib/retail-history";
import { createRetailSale, deleteRetailSale } from "@/lib/service";
import { seedRetailHistory } from "../fixtures/retail-history";

let fixture: Awaited<ReturnType<typeof seedRetailHistory>>;
beforeAll(async () => {
  fixture = await seedRetailHistory(45, new Date("2077-01-15T10:00:00Z"));
});
afterAll(async () => {
  await db.$disconnect();
});
it("paginates 20/20/5 summaries without loading detail arrays and keeps tied times stable", async () => {
  const pages = await Promise.all(
    [1, 2, 3].map((page) => getRetailHistoryPage("2077-01", page, "it")),
  );
  expect(pages.map((page) => page.items.length)).toEqual([20, 20, 5]);
  expect(
    pages.every(
      (page) =>
        page.pageSize === 20 && page.total === 45 && page.pageCount === 3,
    ),
  ).toBe(true);
  expect(pages.flatMap((page) => page.items.map((sale) => sale.id))).toEqual(
    fixture.sales
      .map((sale) => sale.id)
      .sort()
      .reverse(),
  );
  expect(pages[0].items[0]).toMatchObject({
    method: "CASH",
    total: 2000,
    itemCount: 2,
  });
  for (const field of [
    "items",
    "services",
    "payments",
    "actorId",
    "subtotal",
    "discount",
  ])
    expect(pages[0].items[0]).not.toHaveProperty(field);
  expect(await getRetailHistoryPage("2077-01", 99999, "zh")).toMatchObject({
    page: 3,
    total: 45,
  });
  expect(await getRetailHistoryPage("2099-12", 99999, "it")).toEqual({
    period: "2099-12",
    page: 1,
    pageSize: 20,
    total: 0,
    pageCount: 1,
    items: [],
  });
});
it("returns saved price and name snapshots after the current catalog changes", async () => {
  await db.product.update({
    where: { id: fixture.product.id },
    data: {
      name: "Renamed current product",
      category: "New",
      salePrice: "999",
      enabled: false,
    },
  });
  await db.quickService.delete({ where: { id: fixture.service.id } });
  const sale = await getRetailSaleDetail(fixture.sales[0].id, "zh");
  expect(sale).toMatchObject({
    subtotal: 2200,
    discount: 200,
    total: 2000,
    itemCount: 2,
    method: "CASH",
  });
  expect(sale?.items[0]).toMatchObject({
    name: "Historical E2E product",
    category: "History",
    unitPrice: 1200,
    quantity: 1,
    subtotal: 1200,
  });
  expect(sale?.services[0]).toMatchObject({
    name: "Historical E2E service",
    unitPrice: 1000,
    subtotal: 1000,
  });
  expect((await getRetailHistoryPage("2077-01", 1, "it")).total).toBe(45);
});
it("uses the earliest payment method and tolerates historical rows without payments", async () => {
  const sale = fixture.sales[1];
  const first = sale.payments[0];
  const allocations = await db.paymentAllocation.findMany({
    where: { paymentId: first.id },
  });
  await db.paymentAllocation.deleteMany({ where: { paymentId: first.id } });
  await db.payment.update({
    where: { id: first.id },
    data: {
      method: "TRANSFER",
      amount: "1",
      receivedAt: new Date("2000-01-01T10:00:00Z"),
    },
  });
  await db.paymentAllocation.create({
    data: { paymentId: first.id, source: allocations[0].source, amount: "1" },
  });
  const later = await db.payment.create({
    data: {
      requestId: randomUUID(),
      saleId: sale.id,
      amount: "19",
      method: "CARD",
      kind: "SALE",
      actorId: fixture.actor.id,
      actorName: fixture.actor.name,
      receivedAt: new Date("2001-01-01T10:00:00Z"),
      allocations: {
        create: allocations.map((allocation, index) => ({
          source: allocation.source,
          amount: decimal(cents(allocation.amount) - (index === 0 ? 100 : 0)),
        })),
      },
    },
  });
  expect((await getRetailSaleDetail(sale.id, "it"))?.method).toBe("TRANSFER");
  await db.paymentAllocation.deleteMany({
    where: { paymentId: { in: [first.id, later.id] } },
  });
  await db.payment.deleteMany({ where: { id: { in: [first.id, later.id] } } });
  expect((await getRetailSaleDetail(sale.id, "it"))?.method).toBeNull();
  expect(await getRetailSaleDetail("missing-legacy-id", "it")).toBeNull();
});
it("uses Rome month boundaries through daylight saving, leap days and year changes", async () => {
  const dates = [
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
  const source = fixture.sales.slice(2, 2 + dates.length);
  for (let i = 0; i < dates.length; i++)
    await db.retailSale.update({
      where: { id: source[i].id },
      data: { createdAt: new Date(dates[i]) },
    });
  for (const [period, indexes] of [
    ["2026-03", [2, 1]],
    ["2026-04", [3]],
    ["2026-10", [5, 4]],
    ["2026-11", [6]],
    ["2024-02", [7]],
    ["2024-03", [8]],
    ["2025-12", [9]],
    ["2026-01", [10]],
  ] as const) {
    expect(
      (await getRetailHistoryPage(period, 1, "it")).items.map(
        (sale) => sale.id,
      ),
    ).toEqual(indexes.map((index) => source[index].id));
  }
});
it("does not write sales, payments, stock or movements while reading", async () => {
  const snapshot = async () => ({
    sales: await db.retailSale.findMany({ orderBy: { id: "asc" } }),
    payments: await db.payment.findMany({ orderBy: { id: "asc" } }),
    products: await db.product.findMany({ orderBy: { id: "asc" } }),
    movements: await db.inventoryMovement.findMany({ orderBy: { id: "asc" } }),
  });
  const before = await snapshot();
  await getRetailHistoryPage("2077-01", 1, "zh");
  await getRetailSaleDetail(fixture.sales[0].id, "zh");
  expect(await snapshot()).toEqual(before);
});
it("preserves original stock and payment handling when deleting and rejects inconsistent movements", async () => {
  const sale = fixture.sales[15];
  const stock = await db.product.findUniqueOrThrow({
    where: { id: fixture.product.id },
  });
  await deleteRetailSale(fixture.actor, sale.id);
  expect(
    (await db.product.findUniqueOrThrow({ where: { id: stock.id } }))
      .stockQuantity,
  ).toBe(stock.stockQuantity + 1);
  expect(await db.payment.count({ where: { saleId: sale.id } })).toBe(0);
  expect(
    await db.inventoryMovement.count({
      where: { referenceType: "RETAIL_SALE", referenceId: sale.id },
    }),
  ).toBe(0);
  expect(
    await db.auditLog.count({
      where: { entityId: sale.id, action: "RETAIL_SALE_DELETED" },
    }),
  ).toBe(1);
  const bad = fixture.sales[16];
  const movement = await db.inventoryMovement.findFirstOrThrow({
    where: { referenceType: "RETAIL_SALE", referenceId: bad.id },
  });
  await db.inventoryMovement.updateMany({
    where: { referenceType: "RETAIL_SALE", referenceId: bad.id },
    data: { quantity: -2, stockAfter: movement.stockBefore - 2 },
  });
  await expect(deleteRetailSale(fixture.actor, bad.id)).rejects.toThrow(
    "non sono coerenti",
  );
  expect(
    (await db.product.findUniqueOrThrow({ where: { id: stock.id } }))
      .stockQuantity,
  ).toBe(stock.stockQuantity + 1);
  expect(await db.payment.count({ where: { saleId: bad.id } })).toBe(1);
  expect(await getRetailSaleDetail(bad.id, "it")).not.toBeNull();
});
it("returns every line of a single receipt even when it has more than twenty services", async () => {
  const services = [];
  for (let i = 0; i < 21; i++)
    services.push(
      await db.quickService.create({
        data: { name: `Receipt line ${i}`, defaultPrice: "1" },
      }),
    );
  const sale = await createRetailSale(fixture.actor, {
    requestId: randomUUID(),
    items: [],
    services: services.map((service) => ({
      serviceId: service.id,
      price: "1",
      quantity: 1,
    })),
    discount: "0",
    method: "CARD",
  });
  const detail = await getRetailSaleDetail(sale.id, "it");
  expect(detail?.services).toHaveLength(21);
  expect(detail?.items).toHaveLength(0);
  expect(detail?.total).toBe(2100);
  await deleteRetailSale(fixture.actor, sale.id);
  expect(await getRetailSaleDetail(sale.id, "it")).toBeNull();
});

it("returns an empty first page and no detail when there are no sales", async () => {
  await seedRetailHistory(0);
  expect(await db.retailSale.count()).toBe(0);
  expect(await getRetailHistoryPage("2077-01", 99999, "it")).toEqual({
    period: "2077-01",
    page: 1,
    pageSize: 20,
    pageCount: 1,
    total: 0,
    items: [],
  });
  expect(await getRetailSaleDetail(fixture.sales[0].id, "it")).toBeNull();
});
