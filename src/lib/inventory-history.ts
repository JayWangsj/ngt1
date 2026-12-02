import type { Prisma } from "@prisma/client";
import { db } from "./db";
import { romeDateRange, validBusinessDate } from "./business-date";
import { dateTime } from "./domain";

const movementSelect = {
  id: true,
  product: { select: { name: true } },
  quantity: true,
  stockBefore: true,
  stockAfter: true,
  type: true,
  createdAt: true,
} as const;
const movementOrder = [{ createdAt: "desc" }, { id: "desc" }] as const;
const pageSize = 20;

function movementView(
  movement: Prisma.InventoryMovementGetPayload<{
    select: typeof movementSelect;
  }>,
  locale: "it" | "zh",
) {
  return {
    id: movement.id,
    productName: movement.product.name,
    quantity: movement.quantity,
    stockBefore: movement.stockBefore,
    stockAfter: movement.stockAfter,
    type: movement.type,
    at: dateTime(movement.createdAt, locale),
  };
}

export type InventoryMovementView = ReturnType<typeof movementView>;
export type InventoryMovementPage = {
  period: string;
  page: number;
  pageSize: number;
  total: number;
  pageCount: number;
  items: InventoryMovementView[];
};

export function inventoryHistoryParameters(params: URLSearchParams) {
  const period = params.get("period") ?? "";
  const page = params.get("page") ?? "1";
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

export async function getLatestInventoryMovement(locale: "it" | "zh") {
  const movement = await db.inventoryMovement.findFirst({
    select: movementSelect,
    orderBy: [...movementOrder],
  });
  return movement ? movementView(movement, locale) : null;
}

export async function getInventoryMovementPage(
  period: string,
  requestedPage: number,
  locale: "it" | "zh",
): Promise<InventoryMovementPage> {
  const nextMonth = new Date(`${period}-01T00:00:00Z`);
  nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1);
  const where = {
    createdAt: romeDateRange(
      `${period}-01`,
      nextMonth.toISOString().split("T")[0],
    ),
  };
  return db.$transaction(
    async (transaction) => {
      const total = await transaction.inventoryMovement.count({ where });
      const pageCount = Math.max(1, Math.ceil(total / pageSize));
      const page = Math.min(requestedPage, pageCount);
      const movements = await transaction.inventoryMovement.findMany({
        where,
        select: movementSelect,
        orderBy: [...movementOrder],
        skip: (page - 1) * pageSize,
        take: pageSize,
      });
      return {
        period,
        page,
        pageSize,
        total,
        pageCount,
        items: movements.map((movement) => movementView(movement, locale)),
      };
    },
    { isolationLevel: "RepeatableRead" },
  );
}
