import { db } from "./db";

export async function getCustomerDetail(id: string) {
  const customer = await db.customer.findFirst({
    where: { id, deletedAt: null },
    select: {
      id: true,
      name: true,
      phone: true,
      phones: { select: { phone: true } },
      devices: {
        where: { deletedAt: null },
        orderBy: [{ brand: "asc" }, { model: "asc" }, { id: "asc" }],
        select: { id: true, category: true, brand: true, model: true },
      },
    },
  });
  if (!customer) return null;
  const where = { device: { customerId: id } };
  const [orders, orderCount] = await Promise.all([
    db.workOrder.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 3,
      select: {
        id: true,
        code: true,
        status: true,
        createdAt: true,
        device: { select: { brand: true, model: true } },
      },
    }),
    db.workOrder.count({ where }),
  ]);
  return {
    ...customer,
    orders: orders.map((order) => ({
      ...order,
      createdAt: order.createdAt.toISOString(),
    })),
    orderCount,
  };
}

export type CustomerDetailData = NonNullable<
  Awaited<ReturnType<typeof getCustomerDetail>>
>;
