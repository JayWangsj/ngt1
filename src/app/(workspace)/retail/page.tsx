import { getCatalogFrequencies } from "@/lib/listing-metrics";
import { db } from "@/lib/db";
import { cents, romeDay } from "@/lib/domain";
import { getMessages } from "@/lib/i18n-server";
import { requireActor } from "@/lib/session";
import { retailHistoryParameters } from "@/lib/retail-history";
import { RetailWorkbench } from "@/components/retail-workbench";

export default async function RetailPage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string; id?: string; period?: string }>;
}) {
  await requireActor();
  const it = await getMessages();
  const query = await searchParams;
  const initialQuery = retailHistoryParameters(
    new URLSearchParams({ period: query.period ?? "" }),
  );
  const [
    products,
    categories,
    quickServices,
    productFrequency,
    serviceFrequency,
  ] = await Promise.all([
    db.product.findMany({
      where: { enabled: true, usage: "RETAIL" },
      orderBy: [{ favorite: "desc" }, { name: "asc" }],
    }),
    db.inventoryCategory.findMany({
      where: { deletedAt: null, repairOnly: false },
      orderBy: { name: "asc" },
    }),
    db.quickService.findMany({
      where: { enabled: true },
      orderBy: { name: "asc" },
    }),
    getCatalogFrequencies("product"),
    getCatalogFrequencies("service"),
  ]);
  const today = romeDay();
  return (
    <RetailWorkbench
      title={it.retail.title}
      description={it.retail.description}
      initialPeriod={initialQuery?.period ?? today.slice(0, 7)}
      initialView={
        query.view === "sales"
          ? "history"
          : query.view === "sale"
            ? "detail"
            : undefined
      }
      initialSaleId={query.id}
      initialPeriodExplicit={!!initialQuery}
      categories={categories}
      products={products.map((product) => ({
        id: product.id,
        name: product.name,
        category: product.category,
        salePrice: cents(product.salePrice),
        stockQuantity: product.stockQuantity,
        unlimitedStock: product.unlimitedStock,
        favorite: product.favorite,
        recentFrequency: productFrequency.get(product.id) ?? 0,
      }))}
      quickServices={quickServices.map((service) => ({
        id: service.id,
        name: service.name,
        recentFrequency: serviceFrequency.get(service.id) ?? 0,
        notes: service.notes,
        defaultPrice: cents(service.defaultPrice),
      }))}
    />
  );
}
