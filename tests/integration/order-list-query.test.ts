import { afterAll, expect, it } from "vitest";
import { db } from "../../src/lib/db";
import { balance } from "../../src/lib/domain";
import { optimizedOrderPage } from "../../src/lib/order-list-query";
import { seedTestDatabase } from "../../scripts/seed-test";

afterAll(() => db.$disconnect());

it("preserves search matches, unpaid totals, stable ordering and the last page", async () => {
  expect(new URL(process.env.DATABASE_URL!).pathname).toMatch(/_test$/);
  await seedTestDatabase();
  const owner = await db.user.findFirstOrThrow();
  const product = await db.product.create({
    data: {
      name: "Performance part",
      category: "Display",
      usage: "REPAIR",
      costPrice: "5",
      salePrice: "12.15",
    },
  });
  const customer = await db.customer.create({
    data: {
      name: "Chloé 联合",
      phone: "+393399990001",
      phones: { create: { phone: "+393399990099" } },
      devices: {
        create: [
          { brand: "Apple", model: "Primary" },
          { brand: "Other", model: "关联设备" },
        ],
      },
    },
    include: { devices: { orderBy: { brand: "asc" } } },
  });
  const stamp = new Date("2026-12-01T10:00:00Z");
  const [device, related] = customer.devices;
  for (const [index, paid, status] of [
    [1, "10.00", "REPAIRING"],
    [2, "124.80", "READY"],
    [3, "-5.00", "REWORKING"],
    [4, "0.00", "CANCELLED"],
  ] as const) {
    await db.workOrder.create({
      data: {
        code: `R-2026120100${index}`,
        status,
        deviceId: device.id,
        fault: "Défaut",
        notes: "literal_100%",
        inspectionFee: "3.01",
        orderDiscount: "1.01",
        afterSalesFee: "4.00",
        includeVat: true,
        updatedAt: stamp,
        createdAt: stamp,
        relatedDevices: { create: { deviceId: related.id } },
        products: {
          create: {
            productId: product.id,
            productName: product.name,
            category: product.category,
            kind: "REPAIR_PART",
            unitPrice: "12.15",
            discount: "1.10",
            quantity: 2,
          },
        },
        items: {
          create: [
            {
              project: "Schermo",
              final: "60",
              discount: "2",
              matchLevel: "MANUAL",
            },
            { project: "Batteria", final: "20", matchLevel: "MANUAL" },
          ],
        },
        payments: {
          create: {
            requestId: `search-balance-${index}`,
            amount: paid,
            method: "CASH",
            kind: "OTHER",
            actorId: owner.id,
            actorName: owner.name,
          },
        },
      },
    });
  }
  const base = {
    q: "",
    view: "",
    status: "",
    type: "",
    attention: "",
    today: "2026-12-02",
  };
  const candidates = await db.workOrder.findMany({
    where: {
      deviceId: device.id,
      status: { notIn: ["COMPLETED", "CANCELLED", "REFUNDED"] },
    },
    include: { items: true, payments: true, products: true },
    orderBy: [{ updatedAt: "desc" }, { createdAt: "desc" }, { id: "desc" }],
  });
  const expected = candidates
    .filter((order) => balance(order.items, order.payments, order) > 0)
    .map((order) => order.id);
  expect(expected).toHaveLength(2);
  const read = (_tx: unknown, ids: string[]) => Promise.resolve(ids);
  for (const q of [
    "CHLOé",
    "联合",
    "关联设备",
    "9990099",
    "Défaut",
    "literal_100%",
    "Schermo",
  ]) {
    expect(
      await optimizedOrderPage(
        { ...base, q, attention: "unpaid" },
        1,
        25,
        read,
      ),
    ).toEqual({ totalCount: 2, orders: expected });
  }
  expect(
    await optimizedOrderPage(
      { ...base, q: "CHLOé", attention: "unpaid" },
      999,
      1,
      read,
    ),
  ).toEqual({ totalCount: 2, orders: expected.slice(1) });
  expect(
    await optimizedOrderPage({ ...base, q: "R-20261201004" }, 1, 25, read),
  ).toMatchObject({ totalCount: 1 });
  expect(
    await optimizedOrderPage({ ...base, q: "not_found_82711" }, 1, 25, read),
  ).toEqual({ totalCount: 0, orders: [] });
  await db.workOrder.update({
    where: { id: expected[0] },
    data: { inspectionFee: "-1" },
  });
  expect(
    await optimizedOrderPage(
      { ...base, q: "CHLOé", attention: "unpaid" },
      1,
      25,
      read,
    ),
  ).toBeNull();
});
