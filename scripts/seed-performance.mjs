import { createHash } from "node:crypto";
import pg from "pg";

const sizes = new Map([
  [10_000, 3_000],
  [100_000, 30_000],
  [500_000, 150_000],
]);
const count = Number(process.argv[2]);
const customers = sizes.get(count);
const url = new URL(process.env.DATABASE_URL || "");
if (
  !customers ||
  !/^\/ngt_perf_[a-z0-9_]+_test$/.test(url.pathname) ||
  !["127.0.0.1", "localhost"].includes(url.hostname)
)
  throw new Error(
    "Use a fresh local ngt_perf_*_test database and size 10000, 100000 or 500000.",
  );

const client = new pg.Client({ connectionString: url.href });
const catalog = count / 100;
const seed = 261214;
const manifest = {
  version: 1,
  seed,
  orders: count,
  customers,
  catalog,
  day: "2026-12-14",
  timezone: "Europe/Rome",
};
await client.connect();
try {
  await client.query("BEGIN");
  await client.query("SET LOCAL TIME ZONE 'Europe/Rome'");
  const { rows } = await client.query(
    'SELECT EXISTS (SELECT FROM "WorkOrder") OR EXISTS (SELECT FROM "Customer") AS occupied',
  );
  if (rows[0].occupied)
    throw new Error("Performance seed expects an empty database.");
  await client.query(`
    INSERT INTO "User" (id,email,name,"passwordHash",role)
    VALUES ('perf-owner','local-operator@ngt.invalid','Performance Owner','!disabled','OWNER');
    INSERT INTO "BusinessClock" (id,mode,"manualDate","updatedAt")
    VALUES ('default','MANUAL','2026-12-14','2026-12-14')
    ON CONFLICT (id) DO UPDATE SET mode=excluded.mode,"manualDate"=excluded."manualDate","updatedAt"=excluded."updatedAt";
  `);
  await client.query(
    `
    INSERT INTO "Customer" (id,name,phone)
    SELECT 'c'||n, CASE WHEN n%8=0 THEN 'Chloé 联合 ' ELSE 'Cliente ' END||n, '+3933'||lpad(n::text,8,'0')
    FROM generate_series(1,$1::integer) n
  `,
    [customers],
  );
  await client.query(
    `
    INSERT INTO "CustomerPhone" (phone,"customerId")
    SELECT '+3934'||lpad(n::text,8,'0'), 'c'||n FROM generate_series(1,$1::integer) n WHERE n%4=0
  `,
    [customers],
  );
  await client.query(
    `
    INSERT INTO "Device" (id,"customerId",brand,model,imei)
    SELECT 'd'||n, 'c'||n, CASE WHEN n%3=0 THEN 'Samsung' ELSE 'Apple' END,
      'Performance Model '||n, lpad((100000000000000+n)::text,15,'0')
    FROM generate_series(1,$1::integer) n
  `,
    [customers],
  );
  await client.query(
    `
    INSERT INTO "Product" (id,name,category,usage,"costPrice","salePrice","stockQuantity","updatedAt")
    SELECT 'p'||n, 'Catalogo '||n, CASE WHEN n%2=0 THEN 'Audio' ELSE 'Schermi' END,
      CASE WHEN n%2=0 THEN 'RETAIL' ELSE 'REPAIR' END::"ProductUsage", 10, 25, n%50, '2026-12-14'
    FROM generate_series(1,$1::integer) n
  `,
    [catalog],
  );
  await client.query(
    `
    INSERT INTO "PriceRule" (id,brand,model,project,suggested,"updatedAt")
    SELECT 'rule'||n,'Apple','Performance Model '||n,'Schermo',90,'2026-12-14'
    FROM generate_series(1,$1::integer) n;
  `,
    [catalog],
  );
  await client.query(
    `
    INSERT INTO "PriceRuleOption" (id,"ruleId","productId",name,suggested,"updatedAt")
    SELECT 'option'||n,'rule'||n,'p'||n,'Standard',90,'2026-12-14'
    FROM generate_series(1,$1::integer) n WHERE n%2=1;
  `,
    [catalog],
  );
  await client.query(
    `
    INSERT INTO "WorkOrder" (id,code,type,"deviceId",status,fault,notes,"inspectionFee","orderDiscount","includeVat","afterSalesFee","afterSalesOpen","createdAt","updatedAt","pickedUpAt")
    SELECT 'o'||n, CASE WHEN n%7=0 THEN 'S-' ELSE 'R-' END || lpad(n::text,11,'0'),
      CASE WHEN n%7=0 THEN 'QUICK_SERVICE' ELSE 'REPAIR' END::"WorkOrderType",
      'd'||CASE WHEN n%19=0 THEN 1 ELSE 1+((n::bigint*48271+$3)%$2) END,
      (ARRAY['REPAIRING','READY','COMPLETED','CANCELLED','REFUNDED','REWORKING'])[1+n%6]::"Status",
      CASE WHEN n%9=0 THEN 'Défaut 联合' ELSE 'Display' END, CASE WHEN n%101=0 THEN 'long-tail-'||n ELSE '' END,
      (n%5)*1.01, n%5, n%2=0, n%3, n%6=5,
      date '2026-12-14' - n%180 + (n%86400)*interval '1 second',
      date '2026-12-14' - n%180 + (n%86400)*interval '1 second',
      CASE WHEN n%6=2 THEN date '2026-12-14' - n%180 END
    FROM generate_series(1,$1::integer) n
  `,
    [count, customers, seed],
  );
  await client.query(
    `
    INSERT INTO "WorkOrderItem" (id,"orderId",project,final,discount,"matchLevel","ruleId")
    SELECT 'i'||n||'-'||line,'o'||n,CASE WHEN line=1 THEN 'Schermo' ELSE 'Batteria' END,40+n%120,n%5,'MANUAL','rule'||(1+n%$2)
    FROM generate_series(1,$1::integer) n CROSS JOIN generate_series(1,2) line
  `,
    [count, catalog],
  );
  await client.query(
    `
    INSERT INTO "WorkOrderProduct" (id,"orderId","productId",kind,"productName",category,"unitPrice",quantity,discount)
    SELECT 'part'||n,'o'||n,'p'||(1+n%$2),'REPAIR_PART','Catalogo','Schermi',12.15,2,1.10
    FROM generate_series(1,$1::integer) n WHERE n%5=0
  `,
    [count, catalog],
  );
  await client.query(
    `
    INSERT INTO "WorkOrderDevice" ("orderId","deviceId")
    SELECT 'o'||n,'d'||$2::integer FROM generate_series(1,$1::integer) n WHERE n%23=0
  `,
    [count, customers],
  );
  await client.query(
    `
    INSERT INTO "Payment" (id,"requestId","orderId",amount,method,kind,"receivedAt","actorId","actorName")
    SELECT 'pay'||n||'-'||line,'pay'||n||'-'||line,'o'||n,
      CASE WHEN n%6=4 AND line=2 THEN -15 WHEN n%6=2 THEN 75 ELSE 15 END,
      'CASH',CASE WHEN n%6=4 AND line=2 THEN 'REFUND' ELSE 'DEPOSIT' END::"PaymentKind",
      date '2026-12-14' - n%180,'perf-owner','Performance Owner'
    FROM generate_series(1,$1::integer) n CROSS JOIN generate_series(1,2) line WHERE n%3<>0
  `,
    [count],
  );
  await client.query(
    `
    INSERT INTO "RetailSale" (id,code,"requestId",subtotal,total,"itemCount","actorId","actorName","createdAt")
    SELECT 'sale'||n,'V-'||lpad(n::text,11,'0'),'sale'||n,25,25,1,'perf-owner','Performance Owner',date '2026-12-14' - n%180
    FROM generate_series(1,$1::integer) n
  `,
    [count / 5],
  );
  await client.query(
    `
    INSERT INTO "RetailSaleItem" (id,"saleId","productId","productName",category,"unitPrice",quantity,subtotal)
    SELECT 'sale-item'||n,'sale'||n,'p'||(2+2*(n%($2/2))),'Catalogo','Audio',25,1,25
    FROM generate_series(1,$1::integer) n
  `,
    [count / 5, catalog],
  );
  await client.query("COMMIT");
  await client.query("ANALYZE");
  console.log(
    JSON.stringify(
      {
        ...manifest,
        fixtureFingerprint: createHash("sha256")
          .update(JSON.stringify(manifest))
          .digest("hex"),
      },
      null,
      2,
    ),
  );
} catch (error) {
  await client.query("ROLLBACK");
  throw error;
} finally {
  await client.end();
}
