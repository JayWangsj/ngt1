import { getCustomerMetrics } from "@/lib/listing-metrics";
import { compareListing } from "@/lib/listing-order";
import { canViewReceiptData } from "@/lib/business-metrics";
import { CustomerList } from "@/components/customers";
import { db } from "@/lib/db";
import { requireActor } from "@/lib/session";
import { PageHeader } from "@/components/common";
import { getMessages } from "@/lib/i18n-server";
export default async function Customers() {
  const it = await getMessages();
  const actor = await requireActor();
  const [metrics, customers] = await Promise.all([
    getCustomerMetrics(canViewReceiptData(actor.role)),
    db.customer.findMany({
      where: { deletedAt: null },
      select: {
        id: true,
        name: true,
        phone: true,
        phones: { select: { phone: true } },
        devices: {
          where: { deletedAt: null },
          select: {
            brand: true,
            model: true,
            orders: {
              orderBy: { createdAt: "desc" },
              take: 1,
              select: { createdAt: true },
            },
          },
        },
        _count: { select: { devices: { where: { deletedAt: null } } } },
      },
      orderBy: { name: "asc" },
    }),
  ]);
  return (
    <div className="workspace-list-page customers-page">
      <CustomerList
        heading={
          <PageHeader
            title={it.nav.customers}
            description={it.customersDescription}
          />
        }
        customers={customers
          .map(({ devices, ...customer }) => ({
            ...metrics.get(customer.id),
            ...customer,
            deviceSearch: devices.map(
              (device) => `${device.brand} ${device.model}`,
            ),
            lastRepairAt:
              devices
                .flatMap((device) => device.orders)
                .sort(
                  (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
                )[0]
                ?.createdAt.toISOString() ?? null,
          }))
          .sort(compareListing)}
      />
    </div>
  );
}
