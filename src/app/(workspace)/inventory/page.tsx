import { db } from "@/lib/db";
import { romeDay } from "@/lib/domain";
import { getLocale, getMessages } from "@/lib/i18n-server";
import { requireActor } from "@/lib/session";
import { getLatestInventoryMovement } from "@/lib/inventory-history";
import {
  getInventoryProductPage,
  getInventoryProductMetadata,
  inventoryProductParameters,
} from "@/lib/inventory-products";
import { PageHeader } from "@/components/common";
import {
  InventoryHistoryCard,
  InventoryWorkspace,
  NewProductDialogButton,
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
    initialData,
    initialMetadata,
    categories,
    latestMovement,
    catalogDeletions,
    projectCatalog,
  ] = await Promise.all([
    getInventoryProductPage(
      inventoryProductParameters(
        new URLSearchParams({ status: initialStatus }),
      )!,
    ),
    getInventoryProductMetadata("REPAIR"),
    db.inventoryCategory.findMany({
      where: { deletedAt: null },
      orderBy: { name: "asc" },
    }),
    getLatestInventoryMovement(locale),
    db.deviceCatalogDeletion.findMany({
      select: { category: true, kind: true, brand: true, value: true },
    }),
    db.priceRule.findMany({
      where: { enabled: true },
      select: { brand: true, category: true, model: true, project: true },
    }),
  ]);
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
            latest={latestMovement}
          />
        }
        initialData={initialData}
        initialMetadata={initialMetadata}
        categories={categories}
        catalogDeletions={catalogDeletions}
        projectCatalog={projectCatalog}
        initialStatus={initialStatus}
      />
    </div>
  );
}
