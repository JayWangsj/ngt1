import { afterAll, beforeEach, expect, it } from "vitest";
import { db } from "@/lib/db";
import {
  getCatalogFrequencies,
  getCustomerMetrics,
} from "@/lib/listing-metrics";
import {
  getInventoryProductPage,
  getInventoryProductIds,
  inventoryProductParameters,
} from "@/lib/inventory-products";
import { seedListingMetrics } from "../fixtures/listing-metrics";

let fixture: Awaited<ReturnType<typeof seedListingMetrics>>;
beforeEach(async () => {
  fixture = await seedListingMetrics();
});
afterAll(async () => {
  await db.$disconnect();
});

it("counts business IDs, not quantities, payments, contexts, devices or duplicate items", async () => {
  const f = fixture;
  const products = await getCatalogFrequencies("product");
  expect(products.get(f.part.id)).toBe(3);
  expect(products.get(f.product.id)).toBe(3);
  await db.workOrderProduct.create({
    data: {
      orderId: f.orders[0].id,
      productId: f.product.id,
      productName: f.product.name,
      category: f.product.category,
      kind: "RETAIL_ADDON",
      unitPrice: "10",
      quantity: 10,
      consumedAt: f.orders[0].pickedUpAt,
      stockTracked: false,
    },
  });
  expect((await getCatalogFrequencies("product")).get(f.product.id)).toBe(4);
  expect((await getCatalogFrequencies("service")).get(f.service.id)).toBe(6);
  expect((await getCatalogFrequencies("rule")).get(f.rule.id)).toBe(3);
  expect((await getCustomerMetrics(true)).get(f.customer.id)).toEqual({
    recentFrequency: 3,
    loyalty: { count: 3, netCents: 30_000, valuable: true },
  });
  expect(
    (await getCustomerMetrics(false)).get(f.customer.id)?.loyalty,
  ).not.toHaveProperty("netCents");
  expect(
    await db.inventoryMovement.count({ where: { productId: f.part.id } }),
  ).toBe(0);
});

it("keeps partial refunds, reopened and deleted-device history but removes fully refunded or cancelled consumption", async () => {
  const f = fixture;
  await db.device.update({
    where: { id: f.device.id },
    data: { deletedAt: new Date() },
  });
  await db.workOrder.update({
    where: { id: f.orders[0].id },
    data: {
      status: "REWORKING",
      payments: {
        create: {
          requestId: "after-sales",
          amount: "20",
          method: "CASH",
          kind: "AFTER_SALES",
          actorId: f.actor.id,
          actorName: f.actor.name,
        },
      },
    },
  });
  expect((await getCustomerMetrics(true)).get(f.customer.id)?.loyalty).toEqual({
    count: 3,
    netCents: 32_000,
    valuable: true,
  });
  await db.workOrder.update({
    where: { id: f.orders[1].id },
    data: {
      status: "REFUNDED",
      payments: {
        create: {
          requestId: "partial",
          amount: "-0.01",
          method: "CASH",
          kind: "REFUND",
          actorId: f.actor.id,
          actorName: f.actor.name,
        },
      },
    },
  });
  expect(
    (await getCustomerMetrics(true)).get(f.customer.id)?.loyalty.netCents,
  ).toBe(31_999);
  await db.payment.create({
    data: {
      orderId: f.orders[1].id,
      requestId: "full",
      amount: "-99.99",
      method: "CASH",
      kind: "REFUND",
      actorId: f.actor.id,
      actorName: f.actor.name,
    },
  });
  expect((await getCustomerMetrics(true)).get(f.customer.id)?.loyalty).toEqual({
    count: 2,
    netCents: 22_000,
    valuable: false,
  });
  await db.workOrder.update({
    where: { id: f.orders[2].id },
    data: { status: "CANCELLED" },
  });
  expect((await getCatalogFrequencies("rule")).get(f.rule.id)).toBe(1);
  expect(
    (await getCustomerMetrics(true)).get(f.customer.id)?.loyalty.count,
  ).toBe(1);
});

it("uses first delivery/use timestamps, honors the exclusive boundary, and does not re-age old orders during after-sales", async () => {
  const f = fixture;
  await db.workOrder.update({
    where: { id: f.orders[0].id },
    data: { pickedUpAt: new Date("2025-12-29T22:59:59Z"), status: "REWORKING" },
  });
  await db.workOrder.update({
    where: { id: f.orders[1].id },
    data: {
      pickedUpAt: null,
      history: {
        create: {
          to: "COMPLETED",
          createdAt: new Date("2025-12-29T23:00:00Z"),
          actorId: f.actor.id,
          actorName: f.actor.name,
        },
      },
    },
  });
  await db.workOrder.update({
    where: { id: f.orders[2].id },
    data: { pickedUpAt: new Date("2026-03-29T22:00:00Z") },
  });
  expect(
    (await getCustomerMetrics(true)).get(f.customer.id)?.recentFrequency,
  ).toBe(1);
  expect(
    (await getCustomerMetrics(true)).get(f.customer.id)?.loyalty.count,
  ).toBe(3);
  expect((await getCatalogFrequencies("rule")).get(f.rule.id)).toBe(1);
  await db.workOrderProduct.updateMany({
    where: { orderId: f.orders[0].id, contextKey: "ORIGINAL" },
    data: { consumedAt: new Date("2025-12-29T22:59:59Z") },
  });
  expect((await getCatalogFrequencies("product")).get(f.part.id)).toBe(2);
  await db.workOrderProduct.updateMany({
    where: { orderId: f.orders[1].id },
    data: { consumedAt: null },
  });
  expect((await getCatalogFrequencies("product")).get(f.part.id)).toBe(1);
});

it("removes deleted sales and respects net refunds without attaching anonymous retail to customers", async () => {
  const f = fixture;
  await db.payment.create({
    data: {
      saleId: f.sales[0].id,
      requestId: "sale-refund",
      amount: "-10",
      method: "CASH",
      kind: "REFUND",
      actorId: f.actor.id,
      actorName: f.actor.name,
    },
  });
  expect((await getCatalogFrequencies("product")).get(f.product.id)).toBe(2);
  await db.payment.deleteMany({ where: { saleId: f.sales[1].id } });
  await db.retailSaleItem.deleteMany({ where: { saleId: f.sales[1].id } });
  await db.retailSale.delete({ where: { id: f.sales[1].id } });
  expect((await getCatalogFrequencies("product")).get(f.product.id)).toBe(1);
  expect((await getCatalogFrequencies("service")).get(f.service.id)).toBe(4);
  expect(
    (await getCustomerMetrics(true)).get(f.customer.id)?.loyalty.count,
  ).toBe(3);
});

it("ranks before inventory pagination and keeps all-ID, search and page ordering consistent", async () => {
  const f = fixture;
  await db.product.createMany({
    data: Array.from({ length: 25 }, (_, i) => ({
      name: `Alpha Frequency part ${i}`,
      costPrice: "0",
      salePrice: "0",
      usage: "REPAIR" as const,
      category: "Frequency",
    })),
  });
  const input = {
    ...inventoryProductParameters(new URLSearchParams())!,
    category: "Frequency",
  };
  const pages = await Promise.all(
    [1, 2, 3].map((page) => getInventoryProductPage({ ...input, page })),
  );
  expect(pages.map((page) => page.items.length)).toEqual([12, 12, 3]);
  expect(pages[0].items.slice(0, 2).map((item) => item.id)).toEqual([
    f.part.id,
    f.favoritePart.id,
  ]);
  const ids = pages.flatMap((page) => page.items.map((item) => item.id));
  expect((await getInventoryProductIds(input)).ids).toEqual(ids);
  expect(
    (await getInventoryProductPage({ ...input, query: "part" })).items.map(
      (item) => item.id,
    ),
  ).toEqual(ids.slice(0, 12));
});
