import type { Prisma } from "@prisma/client";
import { db } from "./db";
import { cents, dateTime, romeDay } from "./domain";
import { romeDateRange, validBusinessDate } from "./business-date";

const summarySelect = {
  id: true,
  code: true,
  createdAt: true,
  itemCount: true,
  total: true,
  payments: {
    orderBy: { receivedAt: "asc" },
    take: 1,
    select: { method: true },
  },
} as const;
const detailSelect = {
  ...summarySelect,
  subtotal: true,
  discount: true,
  items: {
    select: {
      id: true,
      productName: true,
      category: true,
      unitPrice: true,
      quantity: true,
      subtotal: true,
    },
  },
  serviceItems: {
    select: {
      id: true,
      serviceName: true,
      unitPrice: true,
      quantity: true,
      subtotal: true,
    },
  },
} as const;
function summaryView(
  sale: Prisma.RetailSaleGetPayload<{ select: typeof summarySelect }>,
  locale: "it" | "zh",
) {
  return {
    id: sale.id,
    code: sale.code,
    date: dateTime(sale.createdAt, locale),
    period: romeDay(sale.createdAt).slice(0, 7),
    itemCount: sale.itemCount,
    method: sale.payments.at(0)?.method ?? null,
    total: cents(sale.total),
  };
}
function detailView(
  sale: Prisma.RetailSaleGetPayload<{ select: typeof detailSelect }>,
  locale: "it" | "zh",
) {
  return {
    ...summaryView(sale, locale),
    subtotal: cents(sale.subtotal),
    discount: cents(sale.discount),
    items: sale.items.map((item) => ({
      id: item.id,
      name: item.productName,
      category: item.category,
      unitPrice: cents(item.unitPrice),
      quantity: item.quantity,
      subtotal: cents(item.subtotal),
    })),
    services: sale.serviceItems.map((item) => ({
      id: item.id,
      name: item.serviceName,
      unitPrice: cents(item.unitPrice),
      quantity: item.quantity,
      subtotal: cents(item.subtotal),
    })),
  };
}
export type SaleHistoryRow = ReturnType<typeof detailView>;
export type SaleSummaryRow = ReturnType<typeof summaryView>;
export type RetailHistoryPage = {
  period: string;
  page: number;
  pageSize: number;
  total: number;
  pageCount: number;
  items: SaleSummaryRow[];
};

export function retailHistoryParameters(params: URLSearchParams) {
  const period = params.get("period") ?? "",
    page = params.get("page") ?? "1";
  if (
    !/^\d{4}-\d{2}$/.test(period) ||
    Number(period.slice(0, 4)) === 0 ||
    !validBusinessDate(`${period}-01`) ||
    !/^[1-9]\d*$/.test(page) ||
    !Number.isSafeInteger(Number(page))
  )
    return null;
  return { period, page: Number(page) };
}
export async function getRetailHistoryPage(
  period: string,
  requestedPage: number,
  locale: "it" | "zh",
): Promise<RetailHistoryPage> {
  const next = new Date(`${period}-01T00:00:00Z`);
  next.setUTCMonth(next.getUTCMonth() + 1);
  const where = {
    createdAt: romeDateRange(`${period}-01`, next.toISOString().split("T")[0]),
  };
  return db.$transaction(
    async (transaction) => {
      const total = await transaction.retailSale.count({ where });
      const pageSize = 20,
        pageCount = Math.max(1, Math.ceil(total / pageSize)),
        page = Math.min(requestedPage, pageCount);
      const sales = await transaction.retailSale.findMany({
        where,
        select: summarySelect,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      });
      return {
        period,
        page,
        pageSize,
        total,
        pageCount,
        items: sales.map((sale) => summaryView(sale, locale)),
      };
    },
    { isolationLevel: "RepeatableRead" },
  );
}
export async function getRetailSaleDetail(id: string, locale: "it" | "zh") {
  const sale = await db.retailSale.findUnique({
    where: { id },
    select: detailSelect,
  });
  return sale ? detailView(sale, locale) : null;
}
