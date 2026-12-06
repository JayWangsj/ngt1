import { PrismaClient } from "@prisma/client";
import { seedTestDatabase } from "../../scripts/seed-test";
import { romeDay } from "../../src/lib/domain";
import { expect, test } from "./fixtures";

const period = romeDay().slice(0, 7);
test.beforeEach(async () => {
  if (
    !["/inventory_history_test", "/ngt_test"].includes(
      new URL(process.env.DATABASE_URL || "").pathname,
    )
  )
    throw new Error("History E2E requires inventory_history_test or ngt_test");
  await seedTestDatabase();
  const db = new PrismaClient();
  try {
    await db.inventoryMovement.deleteMany();
    const actor = await db.user.findFirstOrThrow({ where: { role: "OWNER" } });
    const product = await db.product.create({
      data: {
        name: "History E2E product",
        category: "History",
        usage: "REPAIR",
        costPrice: "1",
        salePrice: "2",
        stockQuantity: 1035,
        enabled: false,
      },
    });
    await db.inventoryMovement.createMany({
      data: Array.from({ length: 45 }, (_, index) => ({
        id: `history-e2e-${String(index).padStart(2, "0")}`,
        requestId: `history-e2e-${index}`,
        productId: product.id,
        actorId: actor.id,
        actorName: actor.name,
        type: "MANUAL_ADJUSTMENT",
        quantity: index + 1,
        stockBefore: (index * (index + 1)) / 2,
        stockAfter: ((index + 1) * (index + 2)) / 2,
        createdAt: new Date(),
      })),
    });
  } finally {
    await db.$disconnect();
  }
});

test("inventory does not ship history details before the dialog opens", async ({
  page,
}) => {
  const requests: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/api/inventory/movements"))
      requests.push(request.url());
  });
  const response = await page.goto("/inventory");
  const html = await response!.text();
  await expect(page.locator(".inventory-history-card")).toContainText(
    "History E2E product",
  );
  expect(new Set(html.match(/history-e2e-\d{2}/g)).size).toBe(1);
  expect(requests).toHaveLength(0);
  await page.locator(".inventory-history-card").click();
  await expect(page.getByRole("dialog").locator(".movement-row")).toHaveCount(
    20,
  );
  expect(requests).toHaveLength(1);
});

test("history paginates inactive products and retains the month on reopen", async ({
  page,
}) => {
  await page.goto("/inventory");
  await page.locator(".inventory-history-card").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.locator(".movement-row > span")).toHaveText(
    Array.from({ length: 20 }, (_, i) => `+${45 - i}`),
  );
  await dialog.getByRole("button", { name: "Successiva", exact: true }).click();
  await expect(dialog.locator(".movement-row > span")).toHaveText(
    Array.from({ length: 20 }, (_, i) => `+${25 - i}`),
  );
  await dialog.getByRole("button", { name: "Successiva", exact: true }).click();
  await expect(dialog.locator(".movement-row > span")).toHaveText([
    "+5",
    "+4",
    "+3",
    "+2",
    "+1",
  ]);
  await expect(
    dialog.getByRole("button", { name: "Successiva", exact: true }),
  ).toBeDisabled();
  await dialog.getByRole("button", { name: "Precedente", exact: true }).click();
  await expect(dialog.locator(".movement-row")).toHaveCount(20);
  await dialog.locator('input[type="month"]').fill("2000-01");
  await expect(dialog.locator(".inventory-empty")).toBeVisible();
  await dialog.getByRole("button", { name: "Chiudi", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await page.locator(".inventory-history-card").click();
  await expect(dialog.locator('input[type="month"]')).toHaveValue("2000-01");
  await dialog.locator('input[type="month"]').fill("");
  await expect(dialog.locator('input[type="month"]')).toHaveValue(period);
  await expect(dialog.locator(".movement-row")).toHaveCount(20);
  await page.setViewportSize({ width: 390, height: 844 });
  const bounds = await dialog.boundingBox();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390);
  await expect(
    dialog.getByRole("button", { name: "Successiva", exact: true }),
  ).toBeVisible();
  await dialog.screenshot({
    path: ".local/history-mobile.png",
    animations: "disabled",
  });
});

test("history distinguishes loading errors from empty data and retries", async ({
  page,
}) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let attempt = 0;
  await page.route("**/api/inventory/movements?**", async (route) => {
    attempt++;
    if (attempt === 1) {
      await gate;
      await route.fulfill({
        status: 500,
        json: { error: "inventory_history_unavailable" },
      });
    } else await route.continue();
  });
  await page.goto("/inventory");
  await page.locator(".inventory-history-card").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("status")).toContainText("Caricamento");
  await expect(dialog.locator(".inventory-empty")).toHaveCount(0);
  release();
  await expect(dialog.getByRole("alert")).toContainText("Connessione");
  await expect(dialog.locator(".inventory-empty")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Riprova", exact: true }).click();
  await expect(dialog.locator(".movement-row")).toHaveCount(20);
});

test("history reloads page one and the preview after a saved stock change", async ({
  page,
}) => {
  const db = new PrismaClient();
  try {
    await db.product.updateMany({
      where: { name: "History E2E product" },
      data: { enabled: true },
    });
  } finally {
    await db.$disconnect();
  }
  await page.goto("/inventory");
  await page.locator(".inventory-history-card").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.locator(".movement-row")).toHaveCount(20);
  await dialog.getByRole("button", { name: "Successiva", exact: true }).click();
  await expect(dialog.locator(".movement-row > span").first()).toHaveText(
    "+25",
  );
  await dialog.getByRole("button", { name: "Chiudi", exact: true }).click();
  await page
    .getByLabel("Cerca prodotto, ricambio, marca o modello", { exact: true })
    .fill("History E2E product");
  const productRow = page
    .locator(".inventory-table tbody tr")
    .filter({ hasText: "History E2E product" });
  await expect(productRow).toHaveCount(1);
  await productRow.getByRole("button").click();
  const detail = page.locator(".inventory-detail");
  await detail
    .getByRole("spinbutton", { name: "Disponibilità", exact: true })
    .fill("1040");
  await detail
    .getByRole("button", { name: "Salva prodotto", exact: true })
    .click();
  await expect(page.locator(".inventory-history-card")).toContainText("1040");
  await page.locator(".inventory-history-card").click();
  await expect(dialog.locator(".movement-row")).toHaveCount(20);
  await expect(dialog.locator(".movement-row > span").first()).toHaveText("+5");
  await expect(
    dialog.getByRole("button", { name: "Precedente", exact: true }),
  ).toBeDisabled();
});

test("history ignores late responses after month changes and close", async ({
  page,
}) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let first = true;
  await page.route("**/api/inventory/movements?**", async (route) => {
    if (first) {
      first = false;
      await gate;
      await route.fulfill({
        json: {
          period,
          page: 1,
          pageSize: 20,
          total: 1,
          pageCount: 1,
          items: [
            {
              id: "late",
              productName: "LATE RESPONSE",
              quantity: 1,
              stockBefore: 0,
              stockAfter: 1,
              type: "STOCK_IN",
              at: "old",
            },
          ],
        },
      });
    } else await route.continue();
  });
  await page.goto("/inventory");
  await page.locator(".inventory-history-card").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("status")).toContainText("Caricamento");
  await dialog.locator('input[type="month"]').fill("2000-01");
  await expect(dialog.locator(".inventory-empty")).toBeVisible();
  release();
  await expect(dialog).not.toContainText("LATE RESPONSE");
  await dialog.getByRole("button", { name: "Chiudi", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await page.locator(".inventory-history-card").click();
  await expect(dialog.locator(".inventory-empty")).toBeVisible();
  await expect(dialog).not.toContainText("LATE RESPONSE");
});

test("history cancels a closing request and reopens fresh in Chinese", async ({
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
  await page.route("**/api/inventory/movements?**", async (route) => {
    if (first) {
      first = false;
      await gate;
      await route.fulfill({
        json: {
          period,
          page: 1,
          pageSize: 20,
          total: 0,
          pageCount: 1,
          items: [],
        },
      });
    } else await route.continue();
  });
  await page.goto("/inventory");
  await page.locator(".inventory-history-card").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("status")).toContainText("加载中");
  await dialog.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await page.locator(".inventory-history-card").click();
  await expect(dialog.locator(".movement-row")).toHaveCount(20);
  release();
  await expect(dialog.locator(".movement-row")).toHaveCount(20);
  await expect(
    dialog.getByRole("button", { name: "上一页", exact: true }),
  ).toBeDisabled();
  await dialog.screenshot({
    path: ".local/history-desktop-zh.png",
    animations: "disabled",
  });
});
