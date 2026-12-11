import { db } from "../../src/lib/db";
import { seedTestDatabase } from "../../scripts/seed-test";

export async function seedListingMetrics() {
  const url = new URL(process.env.DATABASE_URL || "");
  if (!url.pathname.endsWith("_test") || url.port === "55510")
    throw new Error(
      "Listing tests require a dedicated database outside the desktop preview.",
    );
  await seedTestDatabase();
  await db.businessClock.create({
    data: { id: "default", mode: "MANUAL", manualDate: "2026-03-29" },
  });
  const actor = await db.user.findUniqueOrThrow({
    where: { email: "owner@test.it" },
  });
  const customer = await db.customer.create({
    data: { name: "Zeta Frequency", phone: "+393339998888" },
  });
  const device = await db.device.create({
    data: { customerId: customer.id, brand: "Zeta", model: "Frequency Phone" },
  });
  const secondDevice = await db.device.create({
    data: { customerId: customer.id, brand: "Zeta", model: "Second Phone" },
  });
  const part = await db.product.create({
    data: {
      name: "Zeta Frequent part",
      category: "Frequency",
      costPrice: "0",
      salePrice: "0",
      usage: "REPAIR",
      unlimitedStock: true,
    },
  });
  const favoritePart = await db.product.create({
    data: {
      name: "Beta Favorite part",
      category: "Frequency",
      costPrice: "0",
      salePrice: "0",
      usage: "REPAIR",
      favorite: true,
    },
  });
  const product = await db.product.create({
    data: {
      name: "Zeta Frequent product",
      category: "Frequency",
      costPrice: "0",
      usage: "RETAIL",
      unlimitedStock: true,
      salePrice: "10",
    },
  });
  const favorite = await db.product.create({
    data: {
      name: "Beta Favorite product",
      category: "Frequency",
      costPrice: "0",
      usage: "RETAIL",
      favorite: true,
      stockQuantity: 10,
      salePrice: "10",
    },
  });
  const ordinary = await db.product.create({
    data: {
      name: "Alpha Ordinary product",
      category: "Frequency",
      costPrice: "0",
      usage: "RETAIL",
      stockQuantity: 10,
      salePrice: "10",
    },
  });
  const service = await db.quickService.create({
    data: { name: "Zeta Frequent service", defaultPrice: "10" },
  });
  const rule = await db.priceRule.create({
    data: {
      brand: "Zeta",
      model: "Z Phone",
      project: "Zeta Frequent project",
      suggested: "100",
    },
  });
  const ordinaryRule = await db.priceRule.create({
    data: {
      brand: "Alpha",
      model: "A Phone",
      project: "Alpha Ordinary project",
      suggested: "100",
    },
  });
  const orders = [];
  const sales = [];
  for (let i = 0; i < 3; i++) {
    const date = new Date("2026-03-28T12:00:00Z");
    const order = await db.workOrder.create({
      data: {
        code: `FREQ-ORDER-${i}`,
        deviceId: device.id,
        fault: "test",
        status: "COMPLETED",
        pickedUpAt: date,
        relatedDevices: {
          create: [{ deviceId: device.id }, { deviceId: secondDevice.id }],
        },
        items: {
          create: [0, 1].map(() => ({
            ruleId: rule.id,
            quickServiceId: service.id,
            project: rule.project,
            final: "50",
            matchLevel: "EXACT",
          })),
        },
        products: {
          create: ["ORIGINAL", "REWORK:test"].map((contextKey) => ({
            productId: part.id,
            productName: part.name,
            category: part.category,
            kind: "REPAIR_PART",
            contextKey,
            unitPrice: "0",
            quantity: 5,
            stockTracked: false,
            consumedAt: date,
          })),
        },
        payments: {
          create: ["60", "40"].map((amount, index) => ({
            requestId: `FREQ-PAY-${i}-${index}`,
            amount,
            method: "CASH",
            kind: "BALANCE",
            actorId: actor.id,
            actorName: actor.name,
          })),
        },
      },
    });
    orders.push(order);
    const sale = await db.retailSale.create({
      data: {
        code: `FREQ-SALE-${i}`,
        requestId: `FREQ-SALE-${i}`,
        actorId: actor.id,
        actorName: actor.name,
        subtotal: "10",
        total: "10",
        itemCount: 7,
        createdAt: date,
        items: {
          create: {
            productId: product.id,
            productName: product.name,
            category: product.category,
            unitPrice: "1",
            quantity: 5,
            stockTracked: false,
            subtotal: "5",
          },
        },
        serviceItems: {
          create: [0, 1].map(() => ({
            quickServiceId: service.id,
            serviceName: service.name,
            unitPrice: "1",
            quantity: 2,
            subtotal: "2",
          })),
        },
        payments: {
          create: [0, 1].map((index) => ({
            requestId: `FREQ-SALE-PAY-${i}-${index}`,
            amount: "5",
            method: "CASH",
            kind: "SALE",
            actorId: actor.id,
            actorName: actor.name,
          })),
        },
      },
    });
    sales.push(sale);
  }
  return {
    actor,
    customer,
    device,
    secondDevice,
    part,
    favoritePart,
    product,
    favorite,
    ordinary,
    service,
    rule,
    ordinaryRule,
    orders,
    sales,
  };
}
