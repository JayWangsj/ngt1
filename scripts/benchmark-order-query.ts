import { performance } from "node:perf_hooks";
import { db } from "../src/lib/db";
import { balance } from "../src/lib/domain";
import { optimizedOrderPage } from "../src/lib/order-list-query";
import type { Prisma } from "@prisma/client";

const url = new URL(process.env.DATABASE_URL || "");
if (
  !/^\/ngt_perf_[a-z0-9_]+_test$/.test(url.pathname) ||
  !["127.0.0.1", "localhost"].includes(url.hostname)
)
  throw new Error("Use a local performance snapshot.");
const sort: Prisma.WorkOrderOrderByWithRelationInput[] = [
  { updatedAt: "desc" },
  { createdAt: "desc" },
  { id: "desc" },
];
const include = {
  device: { include: { customer: true } },
  items: true,
  products: true,
  payments: true,
} as const;
const pageSize = 25;
const samples = Number(process.env.NGT_BENCH_SAMPLES ?? 30);
const warmups = Number(process.env.NGT_BENCH_WARMUPS ?? 5);
if (
  !Number.isInteger(samples) ||
  samples < 1 ||
  !Number.isInteger(warmups) ||
  warmups < 0
)
  throw Error("Invalid sample count");
const orderedIds = (orders: { id: string }[]) => orders.map((o) => o.id);

function legacyWhere(q: string): Prisma.WorkOrderWhereInput {
  const contains = { contains: q, mode: "insensitive" } as const;
  const device = {
    OR: [{ brand: contains }, { model: contains }, { imei: contains }],
  };
  return {
    OR: [
      { device },
      {
        device: {
          customer: {
            OR: [
              { name: contains },
              { phone: contains },
              { phones: { some: { phone: contains } } },
            ],
          },
        },
      },
      { relatedDevices: { some: { device } } },
      { items: { some: { project: contains } } },
      { fault: contains },
      { faultNote: contains },
      { inspectionResult: contains },
      { notes: contains },
      { code: contains },
      ...(/^\d+$/.test(q) && Number(q) <= 2147483647
        ? [{ number: Number(q) }]
        : []),
    ],
  };
}
async function baseline(q: string, isUnpaid: boolean) {
  if (isUnpaid) {
    const candidates = await db.workOrder.findMany({
      where: { status: { notIn: ["COMPLETED", "CANCELLED", "REFUNDED"] } },
      include,
      orderBy: sort,
    });
    const orders = candidates.filter(
      (order) => balance(order.items, order.payments, order) > 0,
    );
    return {
      totalCount: orders.length,
      orders: orderedIds(orders.slice(0, pageSize)),
      fullOrders: candidates.length,
    };
  }
  const where = legacyWhere(q);
  const totalCount = await db.workOrder.count({ where });
  const orders = await db.workOrder.findMany({
    where,
    include,
    orderBy: sort,
    take: pageSize,
  });
  return { totalCount, orders: orderedIds(orders), fullOrders: orders.length };
}
async function candidate(q: string, isUnpaid: boolean) {
  const result = await optimizedOrderPage(
    {
      q,
      view: "",
      status: "",
      type: "",
      attention: isUnpaid ? "unpaid" : "",
      today: "2026-12-14",
    },
    1,
    pageSize,
    (tx, ids) =>
      tx.workOrder.findMany({
        where: { id: { in: ids } },
        include,
        orderBy: sort,
      }),
  );
  if (!result)
    throw new Error("Unexpected legacy fallback on benchmark fixture.");
  return {
    totalCount: result.totalCount,
    orders: orderedIds(result.orders),
    fullOrders: result.orders.length,
  };
}
const stat = (times: number[], p: number) => {
  const sorted = [...times].sort((a, b) => a - b);
  return Math.round(sorted[Math.ceil(sorted.length * p) - 1]);
};
async function run() {
  for (const [q, isUnpaid] of [
    ["long-tail-101", false],
    ["Apple", false],
    ["R-00000000101", false],
    ["", true],
  ] as const) {
    if (
      process.env.NGT_BENCH_CASES &&
      !process.env.NGT_BENCH_CASES.split(",").includes(q || "unpaid")
    )
      continue;
    if (process.env.NGT_BENCH_CANDIDATE_ONLY === "1") {
      const times: number[] = [];
      let result: Awaited<ReturnType<typeof candidate>> | undefined;
      for (let i = 0; i < warmups + samples; i++) {
        const start = performance.now();
        result = await candidate(q, isUnpaid);
        if (i >= warmups) times.push(performance.now() - start);
      }
      console.log(
        JSON.stringify({
          scenario: q || "unpaid",
          samples,
          candidate: {
            medianMs: stat(times, 0.5),
            p95Ms: stat(times, 0.95),
            totalCount: result?.totalCount,
            fullOrders: result?.fullOrders,
          },
        }),
      );
      continue;
    }
    const times: number[][] = [[], []];
    const rows = [0, 0];
    for (let i = 0; i < warmups + samples; i++) {
      const results = [];
      for (const index of i % 2 ? [1, 0] : [0, 1]) {
        const start = performance.now();
        const result = await (index === 0 ? baseline : candidate)(q, isUnpaid);
        const elapsed = performance.now() - start;
        if (i >= warmups) times[index].push(elapsed);
        rows[index] = result.fullOrders;
        results[index] = [result.totalCount, result.orders];
      }
      if (JSON.stringify(results[0]) !== JSON.stringify(results[1]))
        throw Error(`Query result mismatch for ${q || "unpaid"}`);
    }
    console.log(
      JSON.stringify({
        scenario: q || "unpaid",
        samples,
        baseline: {
          medianMs: stat(times[0], 0.5),
          p95Ms: stat(times[0], 0.95),
          fullOrders: rows[0],
        },
        candidate: {
          medianMs: stat(times[1], 0.5),
          p95Ms: stat(times[1], 0.95),
          fullOrders: rows[1],
        },
      }),
    );
  }
}
run()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
