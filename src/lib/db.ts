import { PrismaClient } from "@prisma/client";
import { withDatabaseWrite } from "./database-recovery";
const globalDb = globalThis as unknown as { prisma?: PrismaClient };
function createClient(): PrismaClient {
  const client = new PrismaClient().$extends({
    query: {
      async $allOperations({ operation, args, query }) {
        const sql =
          args && typeof args === "object" && "sql" in args
            ? String(args.sql)
            : "";
        const read =
          /^(find|count|aggregate|groupBy)/.test(operation) ||
          (operation === "$queryRaw" &&
            ["SELECT 1", 'SELECT "id" FROM "WorkOrder" LIMIT 1'].includes(sql));
        // Raw calls may contain writes, including SELECT functions. Admit them conservatively.
        return read ? query(args) : withDatabaseWrite(() => query(args));
      },
    },
  });
  return new Proxy(client, {
    get(target, key, receiver) {
      if (key === "$transaction")
        return (...args: unknown[]) =>
          withDatabaseWrite(() =>
            Reflect.apply(target.$transaction, target, args),
          );
      return Reflect.get(target, key, receiver);
    },
  }) as unknown as PrismaClient;
}
export const db = globalDb.prisma ?? createClient();
if (process.env.NODE_ENV !== "production") globalDb.prisma = db;
