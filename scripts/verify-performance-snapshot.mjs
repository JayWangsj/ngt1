import { createHash } from "node:crypto";
import pg from "pg";

const tables = [
  "BusinessClock",
  "User",
  "Customer",
  "CustomerPhone",
  "Device",
  "Product",
  "PriceRule",
  "PriceRuleOption",
  "WorkOrder",
  "WorkOrderDevice",
  "WorkOrderItem",
  "WorkOrderProduct",
  "Payment",
  "RetailSale",
  "RetailSaleItem",
];
const url = new URL(process.env.DATABASE_URL || "");
if (
  !/^\/ngt_perf_[a-z0-9_]+_test$/.test(url.pathname) ||
  !["127.0.0.1", "localhost"].includes(url.hostname)
)
  throw new Error("Use a local performance snapshot.");
const client = new pg.Client({ connectionString: url.href });
const hash = createHash("sha256");
await client.connect();
try {
  await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  await client.query("SET LOCAL TIME ZONE 'Europe/Rome'");
  const counts = {};
  for (const table of tables) {
    hash.update(table);
    await client.query(
      `DECLARE snapshot_cursor NO SCROLL CURSOR FOR SELECT line FROM (SELECT row_to_json(t)::text AS line FROM "${table}" t) rows ORDER BY line COLLATE "C"`,
    );
    counts[table] = 0;
    for (;;) {
      const { rows } = await client.query("FETCH 10000 FROM snapshot_cursor");
      for (const { line } of rows) hash.update(line).update("\n");
      counts[table] += rows.length;
      if (rows.length < 10_000) break;
    }
    await client.query("CLOSE snapshot_cursor");
  }
  await client.query("COMMIT");
  console.log(JSON.stringify({ counts, sha256: hash.digest("hex") }));
} finally {
  await client.end();
}
