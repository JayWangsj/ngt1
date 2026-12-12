import { getCatalogFrequencies } from "@/lib/listing-metrics";
import { db } from "@/lib/db";
import { requireActor } from "@/lib/session";
import { PriceList } from "@/components/price-workspace";
import { getMessages } from "@/lib/i18n-server";
import { priceRuleViews } from "@/lib/price-rule-view";
export default async function Prices() {
  const it = await getMessages();
  const actor = await requireActor();
  if (actor.role !== "OWNER")
    return <p className="message error">{it.restricted}</p>;
  const [rules, repairProducts, reservations, frequency] = await Promise.all([
    db.priceRule.findMany({
      include: {
        options: {
          include: { product: true },
          orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
        },
      },
      orderBy: [
        { category: "asc" },
        { brand: "asc" },
        { model: "asc" },
        { project: "asc" },
      ],
    }),
    db.product.findMany({
      where: { enabled: true, usage: "REPAIR" },
      select: {
        id: true,
        name: true,
        category: true,
        stockQuantity: true,
        costPrice: true,
      },
      orderBy: { name: "asc" },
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
    getCatalogFrequencies("rule"),
  ]);
  const reservedByProduct = new Map(
    reservations.map((entry) => [entry.productId, entry._sum.quantity ?? 0]),
  );
  return (
    <PriceList
      rules={priceRuleViews(rules, reservedByProduct).map((rule) => ({
        ...rule,
        recentFrequency: frequency.get(rule.id) ?? 0,
      }))}
      repairProducts={repairProducts.map((product) => ({
        ...product,
        costPrice: product.costPrice.toString(),
      }))}
    />
  );
}
