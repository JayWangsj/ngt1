import { db } from "../../src/lib/db";
import { randomUUID } from "node:crypto";
import { createRetailSale } from "../../src/lib/service";
import { seedTestDatabase } from "../../scripts/seed-test";

export async function seedRetailHistory(count = 45, createdAt = new Date()) {
  if (
    !["/retail_history_test", "/ngt_test"].includes(
      new URL(process.env.DATABASE_URL || "").pathname,
    )
  )
    throw new Error(
      "Retail history tests require retail_history_test or ngt_test",
    );
  await seedTestDatabase();
  const actor = await db.user.findFirstOrThrow({ where: { role: "OWNER" } });
  const product = await db.product.create({
    data: {
      name: "Historical E2E product",
      category: "History",
      usage: "RETAIL",
      costPrice: "1",
      salePrice: "12",
      stockQuantity: 100,
    },
  });
  const service = await db.quickService.create({
    data: { name: "Historical E2E service", defaultPrice: "10" },
  });
  const sales: Awaited<ReturnType<typeof createRetailSale>>[] = [];
  for (let index = 0; index < count; index++) {
    sales.push(
      await createRetailSale(actor, {
        requestId: randomUUID(),
        items: [{ productId: product.id, quantity: 1 }],
        services: [{ serviceId: service.id, price: "10", quantity: 1 }],
        discount: "2",
        method: "CASH",
      }),
    );
  }
  await db.retailSale.updateMany({
    where: { id: { in: sales.map((sale) => sale.id) } },
    data: { createdAt },
  });
  return { actor, product, service, sales };
}
