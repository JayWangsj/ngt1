import { db } from "../../src/lib/db";
import { randomUUID } from "node:crypto";
import { createRetailSale } from "../../src/lib/service";
import { romeDay } from "../../src/lib/domain";
import { seedRetailHistory } from "../fixtures/retail-history";
import { expect, test } from "./fixtures";

let fixture: Awaited<ReturnType<typeof seedRetailHistory>>;
test.beforeEach(async () => {
  fixture = await seedRetailHistory();
});
test.afterAll(async () => {
  await db.$disconnect();
});

test("retail does not ship historical sales or details before opening history", async ({
  page,
}) => {
  const requests: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.startsWith("/api/retail/sales"))
      requests.push(request.url());
  });
  const response = await page.goto("/retail");
  const html = await response!.text();
  expect(fixture.sales.filter((sale) => html.includes(sale.id))).toHaveLength(
    0,
  );
  expect(requests).toHaveLength(0);
  const loaded = page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/api/retail/sales",
  );
  await page.locator(".retail-sales-trigger").click();
  await expect(page.locator(".retail-history-dialog tbody tr")).toHaveCount(20);
  const data = await (await loaded).json();
  expect(data.total).toBe(45);
  for (const sale of data.items) {
    expect(sale).not.toHaveProperty("items");
    expect(sale).not.toHaveProperty("services");
    expect(sale).not.toHaveProperty("payments");
  }
  await page.locator(".sale-number-button").first().click();
  await expect(page.locator(".retail-sale-dialog tbody tr")).toHaveCount(2);
});

test("retail history returns to its original page and keeps its monthly filter", async ({
  page,
}) => {
  await page.goto("/retail?view=sales");
  const dialog = page.getByRole("dialog");
  await expect(dialog.locator("tbody tr")).toHaveCount(20);
  await dialog.getByRole("button", { name: "Successiva", exact: true }).click();
  await expect(dialog.locator("tbody tr")).toHaveCount(20);
  const code = await dialog.locator(".sale-number-button").first().innerText();
  await dialog.locator(".sale-number-button").first().click();
  await expect(dialog.locator(".retail-sale-dialog")).toContainText(
    "Historical E2E product",
  );
  await dialog.getByRole("button", { name: /Storico vendite/ }).click();
  await expect(dialog.locator(".sale-number-button").first()).toHaveText(code);
  await expect(
    dialog.getByRole("button", { name: "Precedente", exact: true }),
  ).toBeEnabled();
  await dialog.getByRole("button", { name: "Successiva", exact: true }).click();
  await expect(dialog.locator("tbody tr")).toHaveCount(5);
  await dialog.locator('input[type="month"]').fill("2000-01");
  await expect(dialog.locator(".inventory-empty")).toBeVisible();
  await dialog.getByRole("button", { name: "Chiudi", exact: true }).click();
  await expect(page).toHaveURL(/\/retail$/);
  await page.locator(".retail-sales-trigger").click();
  await expect(dialog.locator('input[type="month"]')).toHaveValue("2000-01");
  await dialog.locator('input[type="month"]').fill("");
  await expect(dialog.locator('input[type="month"]')).toHaveValue(
    romeDay().slice(0, 7),
  );
  await expect(dialog.locator("tbody tr")).toHaveCount(20);
  await page.setViewportSize({ width: 390, height: 844 });
  const bounds = await dialog.boundingBox();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390);
  await dialog.screenshot({
    path: ".local/retail-history-mobile.png",
    animations: "disabled",
  });
});

test("legacy history and detail links load snapshots independently of the visible month", async ({
  page,
}) => {
  const sale = fixture.sales[0];
  await db.retailSale.update({
    where: { id: sale.id },
    data: { createdAt: new Date("2024-02-29T10:00:00Z") },
  });
  await db.product.update({
    where: { id: fixture.product.id },
    data: { name: "Current renamed product", salePrice: "999", enabled: false },
  });
  await db.quickService.delete({ where: { id: fixture.service.id } });
  await page.goto(`/retail/sales/${sale.id}`);
  const dialog = page.getByRole("dialog");
  await expect(dialog.locator(".retail-sale-dialog")).toContainText(
    "Historical E2E product",
  );
  await expect(dialog.locator(".retail-sale-dialog")).toContainText(
    "Historical E2E service",
  );
  await expect(dialog.locator(".quote-summary")).toContainText("20,00");
  await dialog.getByRole("button", { name: /Storico vendite/ }).click();
  await expect(dialog.locator('input[type="month"]')).toHaveValue("2024-02");
  await expect(dialog.locator("tbody tr")).toHaveCount(1);
  await dialog.getByRole("button", { name: "Chiudi", exact: true }).click();
  await expect(page).toHaveURL(/\/retail$/);
  await page.goto(`/retail?view=sale&id=${sale.id}&period=2000-01`);
  await expect(dialog.locator(".retail-sale-dialog")).toBeVisible();
  await dialog.getByRole("button", { name: /Storico vendite/ }).click();
  await expect(dialog.locator('input[type="month"]')).toHaveValue("2000-01");
  await expect(dialog.locator(".inventory-empty")).toBeVisible();
  await page.goto("/retail?view=sale&id=does-not-exist");
  await expect(dialog.getByRole("alert")).toContainText(
    "Vendita non disponibile",
  );
  await page.goto("/retail/sales?period=2024-02");
  await expect(dialog.locator("tbody tr")).toHaveCount(1);
  await expect(dialog.locator(".sale-number-button")).toHaveText(sale.code);
});

test("deleting the last history page refreshes its count and preserves stock and payments", async ({
  page,
}) => {
  await page.goto("/retail?view=sales");
  const dialog = page.getByRole("dialog", {
    name: "Storico vendite",
    exact: true,
  });
  await expect(dialog.locator("tbody tr")).toHaveCount(20);
  await dialog.getByRole("button", { name: "Successiva", exact: true }).click();
  await expect(dialog.locator("tbody tr")).toHaveCount(20);
  await dialog.getByRole("button", { name: "Successiva", exact: true }).click();
  await expect(dialog.locator("tbody tr")).toHaveCount(5);
  const row = dialog.locator("tbody tr").first();
  await row.hover();
  await row.getByRole("button", { name: /Elimina vendita/ }).click();
  const confirmation = page.getByRole("dialog", {
    name: "Elimina vendita",
    exact: true,
  });
  await confirmation
    .getByRole("button", { name: "Annulla", exact: true })
    .click();
  await expect(dialog.locator("tbody tr")).toHaveCount(5);
  expect(
    (await db.product.findUniqueOrThrow({ where: { id: fixture.product.id } }))
      .stockQuantity,
  ).toBe(55);
  const deleted: string[] = [];
  for (let remaining = 5; remaining > 0; remaining--) {
    const row = dialog.locator("tbody tr").first();
    const code = await row.locator(".sale-number-button").innerText();
    deleted.push(fixture.sales.find((sale) => sale.code === code)!.id);
    await row.hover();
    await row.getByRole("button", { name: /Elimina vendita/ }).click();
    await confirmation
      .getByRole("button", { name: "Elimina vendita", exact: true })
      .click();
    await expect(confirmation).toHaveCount(0);
    await expect(dialog.locator("tbody tr")).toHaveCount(
      remaining > 1 ? remaining - 1 : 20,
    );
  }
  await expect(dialog.getByRole("navigation")).toContainText("40 vendite");
  await expect(
    dialog.getByRole("button", { name: "Successiva", exact: true }),
  ).toBeDisabled();
  expect(
    (await db.product.findUniqueOrThrow({ where: { id: fixture.product.id } }))
      .stockQuantity,
  ).toBe(60);
  expect(await db.payment.count({ where: { saleId: { in: deleted } } })).toBe(
    0,
  );
  expect(
    await db.inventoryMovement.count({
      where: { referenceType: "RETAIL_SALE", referenceId: { in: deleted } },
    }),
  ).toBe(0);
  await dialog.locator(".sale-number-button").first().click();
  await expect(page.locator(".retail-sale-dialog")).toBeVisible();
  await createRetailSale(fixture.actor, {
    requestId: randomUUID(),
    items: [{ productId: fixture.product.id, quantity: 1 }],
    services: [],
    discount: "0",
    method: "CASH",
  });
  await page
    .getByRole("dialog")
    .getByRole("button", { name: /Storico vendite/ })
    .click();
  await expect(dialog.getByRole("navigation")).toContainText("Pagina 2 di 3");
});

test("a failed sale deletion keeps the row, stock and payment intact", async ({
  page,
}) => {
  await page.goto("/retail?view=sales");
  const dialog = page.getByRole("dialog", {
    name: "Storico vendite",
    exact: true,
  });
  await expect(dialog.locator("tbody tr")).toHaveCount(20);
  const row = dialog.locator("tbody tr").first();
  const code = await row.locator(".sale-number-button").innerText();
  const sale = fixture.sales.find((sale) => sale.code === code)!;
  const movement = await db.inventoryMovement.findFirstOrThrow({
    where: { referenceType: "RETAIL_SALE", referenceId: sale.id },
  });
  await db.inventoryMovement.update({
    where: { id: movement.id },
    data: { quantity: -2, stockAfter: movement.stockBefore - 2 },
  });
  await row.hover();
  await row.getByRole("button", { name: /Elimina vendita/ }).click();
  const confirmation = page.getByRole("dialog", {
    name: "Elimina vendita",
    exact: true,
  });
  await confirmation
    .getByRole("button", { name: "Elimina vendita", exact: true })
    .click();
  await expect(confirmation.getByRole("alert")).toContainText(
    "non sono coerenti",
  );
  await confirmation
    .getByRole("button", { name: "Annulla", exact: true })
    .click();
  await expect(dialog.locator(".sale-number-button").first()).toHaveText(code);
  expect(
    (await db.product.findUniqueOrThrow({ where: { id: fixture.product.id } }))
      .stockQuantity,
  ).toBe(55);
  expect(await db.payment.count({ where: { saleId: sale.id } })).toBe(1);
});

test("history retries failed loads and ignores late replies for an old month", async ({
  page,
}) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let first = true;
  await page.route("**/api/retail/sales?**", async (route) => {
    if (first) {
      first = false;
      await gate;
      await route.fulfill({
        status: 500,
        json: { error: "retail_history_unavailable" },
      });
    } else await route.continue();
  });
  await page.goto("/retail?view=sales");
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("status")).toContainText("Caricamento");
  await expect(dialog.locator(".inventory-empty")).toHaveCount(0);
  release();
  await expect(dialog.getByRole("alert")).toContainText("Connessione");
  await dialog.getByRole("button", { name: "Riprova", exact: true }).click();
  await expect(dialog.locator("tbody tr")).toHaveCount(20);
  let lateRelease!: () => void;
  const lateGate = new Promise<void>((resolve) => {
    lateRelease = resolve;
  });
  await page.route("**/api/retail/sales?**", async (route) => {
    if (
      new URL(route.request().url()).searchParams.get("period") === "2000-01"
    ) {
      await lateGate;
      await route.fulfill({
        json: {
          period: "2000-01",
          page: 1,
          pageSize: 20,
          pageCount: 1,
          total: 1,
          items: [
            {
              id: "late",
              code: "LATE ROW",
              date: "date",
              period: "2000-01",
              method: null,
              total: 100,
              itemCount: 1,
            },
          ],
        },
      });
    } else await route.continue();
  });
  await dialog.locator('input[type="month"]').fill("2000-01");
  await expect(dialog.getByRole("status")).toBeVisible();
  await dialog.locator('input[type="month"]').fill("1999-01");
  await expect(dialog.locator(".inventory-empty")).toBeVisible();
  lateRelease();
  await expect(dialog).not.toContainText("LATE ROW");
});

test("detail retries failures and ignores a closing request after another receipt opens", async ({
  page,
}) => {
  let requestNo = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/retail/sales/*", async (route) => {
    requestNo++;
    if (requestNo === 1)
      await route.fulfill({
        status: 500,
        json: { error: "retail_sale_unavailable" },
      });
    else if (requestNo === 3) {
      await gate;
      await route.fulfill({
        json: {
          sale: {
            id: "late",
            code: "LATE DETAIL",
            date: "old",
            period: "2000-01",
            method: null,
            subtotal: 0,
            discount: 0,
            total: 0,
            itemCount: 0,
            items: [],
            services: [],
          },
        },
      });
    } else await route.continue();
  });
  await page.goto("/retail?view=sales");
  const dialog = page.getByRole("dialog");
  await expect(dialog.locator("tbody tr")).toHaveCount(20);
  await dialog.locator(".sale-number-button").first().click();
  await expect(dialog.getByRole("alert")).toContainText("Connessione");
  await dialog.getByRole("button", { name: "Riprova", exact: true }).click();
  await expect(dialog.locator(".retail-sale-dialog")).toBeVisible();
  await dialog.getByRole("button", { name: /Storico vendite/ }).click();
  await expect(dialog.locator("tbody tr")).toHaveCount(20);
  await dialog.locator(".sale-number-button").first().click();
  await expect(dialog.getByRole("status")).toContainText("Caricamento");
  await dialog.getByRole("button", { name: "Chiudi", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await page.locator(".retail-sales-trigger").click();
  await expect(dialog.locator("tbody tr")).toHaveCount(20);
  const code = await dialog.locator(".sale-number-button").nth(1).innerText();
  await dialog.locator(".sale-number-button").nth(1).click();
  await expect(dialog.locator(".retail-sale-dialog")).toBeVisible();
  release();
  await expect(dialog).toContainText(code);
  await expect(dialog).not.toContainText("LATE DETAIL");
});

test("successful checkout opens its receipt without reading history or details", async ({
  page,
}) => {
  const requests: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.startsWith("/api/retail/sales"))
      requests.push(request.url());
  });
  await page.goto("/retail");
  await page.getByRole("button", { name: /Cavo USB-C Test/ }).click();
  await page.getByRole("button", { name: /Conferma incasso.*12,00/ }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("status")).toContainText("Vendita completata");
  await dialog
    .getByRole("button", { name: "Vedi vendita", exact: true })
    .click();
  await expect(dialog.locator(".retail-sale-dialog")).toContainText(
    "Cavo USB-C Test",
  );
  expect(requests).toHaveLength(0);
  await dialog.getByRole("button", { name: /Vendita completata/ }).click();
  await expect(dialog.getByRole("status")).toContainText("Vendita completata");
});

test("Chinese history cancels a closing request and reopens fresh", async ({
  page,
  baseURL,
}) => {
  await page
    .context()
    .addCookies([{ name: "ngt-locale", value: "zh", url: baseURL! }]);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let first = true;
  await page.route("**/api/retail/sales?**", async (route) => {
    if (first) {
      first = false;
      await gate;
      await route.fulfill({
        json: {
          period: romeDay().slice(0, 7),
          page: 1,
          pageSize: 20,
          pageCount: 1,
          total: 0,
          items: [],
        },
      });
    } else await route.continue();
  });
  await page.goto("/retail?view=sales");
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("status")).toContainText("加载中");
  await dialog.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await page.locator(".retail-sales-trigger").click();
  await expect(dialog.locator("tbody tr")).toHaveCount(20);
  release();
  await expect(dialog.locator("tbody tr")).toHaveCount(20);
  await expect(
    dialog.getByRole("button", { name: "上一页", exact: true }),
  ).toBeDisabled();
  await dialog.screenshot({
    path: ".local/retail-history-desktop-zh.png",
    animations: "disabled",
  });
});
