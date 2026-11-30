import { db } from "@/lib/db";
import { cents, dateTime, romeDay } from "@/lib/domain";
import { getLocale, getMessages } from "@/lib/i18n-server";
import { requireActor } from "@/lib/session";
import { PageHeader } from "@/components/common";
import {
  InventoryHistoryCard,
  InventoryWorkspace,
  NewProductDialogButton,
  type ProductView,
} from "@/components/inventory";

export default async function InventoryPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string }>;
}) {
  await requireActor();
  const it = await getMessages();
  const locale = await getLocale();
  const requestedStatus = (await searchParams).status;
  const initialStatus =
    requestedStatus === "IN_STOCK" ||
    requestedStatus === "LOW_STOCK" ||
    requestedStatus === "OUT_OF_STOCK"
      ? requestedStatus
      : "";
  const [
    products,
    categories,
    movements,
    reservations,
    catalogDeletions,
    projectCatalog,
  ] = await Promise.all([
    db.product.findMany({
      where: { enabled: true },
      include: {
        compatibilities: true,
        requiredByRules: {
          where: { enabled: true },
          select: {
            brand: true,
            category: true,
            model: true,
            project: true,
          },
          orderBy: [
            { brand: "asc" },
            { category: "asc" },
            { model: "asc" },
            { project: "asc" },
          ],
        },
      },
      orderBy: [{ favorite: "desc" }, { name: "asc" }],
    }),
    db.inventoryCategory.findMany({
      where: { deletedAt: null },
      orderBy: { name: "asc" },
    }),
    db.inventoryMovement.findMany({
      include: { product: { select: { name: true } } },
      orderBy: { createdAt: "desc" },
    }),
    db.workOrderProduct.groupBy({
      by: ["productId"],
      where: {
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
    }),
    db.deviceCatalogDeletion.findMany({
      select: { category: true, kind: true, brand: true, value: true },
    }),
    db.priceRule.findMany({
      where: { enabled: true },
      select: { brand: true, category: true, model: true, project: true },
    }),
  ]);
  const reservedByProduct = new Map(
    reservations.map((entry) => [entry.productId, entry._sum.quantity ?? 0]),
  );
  const productViews: ProductView[] = products.map((product) => ({
    id: product.id,
    name: product.name,
    category: product.category,
    usage: product.usage,
    costPrice: cents(product.costPrice),
    salePrice: cents(product.salePrice),
    stockQuantity: product.stockQuantity,
    unlimitedStock: product.unlimitedStock,
    reservedQuantity: reservedByProduct.get(product.id) ?? 0,
    minStock: product.minStock,
    favorite: product.favorite,
    enabled: product.enabled,
    compatibilities: [
      ...new Map(
        [...product.compatibilities, ...product.requiredByRules].map((rule) => [
          [rule.brand, rule.category, rule.model, rule.project]
            .map((value) => value.trim().toLocaleLowerCase())
            .join("\u0000"),
          rule,
        ]),
      ).values(),
    ],
  }));
  return (
    <div className="workspace-list-page inventory-page">
      <PageHeader
        title={it.inventory.title}
        description={it.inventory.description}
        actionNode={
          <NewProductDialogButton
            categories={categories}
            projectCatalog={projectCatalog}
          />
        }
      />
      <InventoryWorkspace
        history={
          <InventoryHistoryCard
            currentPeriod={romeDay().slice(0, 7)}
            movements={movements.map((movement) => ({
              id: movement.id,
              productName: movement.product.name,
              quantity: movement.quantity,
              stockBefore: movement.stockBefore,
              stockAfter: movement.stockAfter,
              type: movement.type,
              at: dateTime(movement.createdAt, locale),
              period: romeDay(movement.createdAt).slice(0, 7),
            }))}
          />
        }
        products={productViews}
        categories={categories}
        catalogDeletions={catalogDeletions}
        projectCatalog={projectCatalog}
        initialStatus={initialStatus}
      />
    </div>
  );
}
