import { db } from "../../src/lib/db";
import { seedTestDatabase } from "../../scripts/seed-test";

export async function seedInventoryProducts(count = 25) {
  if (
    !["/inventory_products_test", "/ngt_test"].includes(
      new URL(process.env.DATABASE_URL || "").pathname,
    )
  )
    throw new Error(
      "Inventory product tests require inventory_products_test or ngt_test",
    );
  await seedTestDatabase();
  await db.product.updateMany({ data: { enabled: false } });
  await db.product.createMany({
    data: Array.from({ length: count }, (_, i) => ({
      id: `inventory-page-${String(i).padStart(5, "0")}`,
      name: `Paged part ${String(i).padStart(5, "0")}`,
      usage: "REPAIR" as const,
      category: i % 2 ? "Battery" : "Screen",
      stockQuantity: i % 3 ? 10 : 0,
      minStock: 2,
      costPrice: "1.23",
      salePrice: "12.34",
    })),
  });
  await db.productCompatibility.createMany({
    data: Array.from({ length: count }, (_, i) => ({
      productId: `inventory-page-${String(i).padStart(5, "0")}`,
      brand: i % 2 ? "Samsung" : "Apple",
      category: "PHONE",
      model: i % 2 ? "Galaxy 10" : "iPhone 12",
      project: "Display",
    })),
  });
}
