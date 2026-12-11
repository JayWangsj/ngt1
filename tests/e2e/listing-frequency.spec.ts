import { mkdir } from "node:fs/promises";
import { db } from "../../src/lib/db";
import { seedListingMetrics } from "../fixtures/listing-metrics";
import { expect, test } from "./fixtures";

let fixture: Awaited<ReturnType<typeof seedListingMetrics>>;
test.beforeEach(async ({ page }) => {
  fixture = await seedListingMetrics();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1600, height: 1000 });
  await mkdir(".local/listing-frequency-evidence", { recursive: true });
});
test.afterAll(async () => {
  await db.$disconnect();
});

test("retail mixes products and services by frequency, keeps creation first and the cart through filtering", async ({
  page,
}) => {
  await page.goto("/retail");
  const grid = page.locator(".retail-product-grid");
  const cards = grid.locator(".retail-product-card");
  await expect(cards.nth(0).locator("strong")).toHaveText(fixture.service.name);
  await expect(cards.nth(1).locator("strong")).toHaveText(fixture.product.name);
  await expect(cards.nth(2).locator("strong")).toHaveText(
    fixture.favorite.name,
  );
  await expect(grid.locator(":scope > *").first()).toHaveClass(
    "retail-new-product",
  );
  await cards.nth(1).click();
  await expect(page.locator(".retail-cart")).toContainText(
    fixture.product.name,
  );
  await expect(cards.first().locator("strong")).toHaveText(
    fixture.service.name,
  );
  await page
    .getByRole("navigation", { name: "Categorie di vendita" })
    .getByRole("button", { name: "Frequenti", exact: true })
    .click();
  await expect(grid.locator(".retail-service-card")).toHaveCount(0);
  await expect(cards.first().locator("strong")).toHaveText(
    fixture.favorite.name,
  );
  await expect(page.locator(".retail-cart")).toContainText(
    fixture.product.name,
  );
  await expect(page.locator(".sidebar")).toHaveCSS("width", "240px");
  await page.screenshot({
    path: ".local/listing-frequency-evidence/retail.png",
    fullPage: true,
  });
});

test("successful retail checkout refreshes frequency while adding to cart does not", async ({
  page,
}) => {
  await db.businessClock.update({
    where: { id: "default" },
    data: { mode: "SYSTEM" },
  });
  await db.retailSale.updateMany({
    where: { id: { in: fixture.sales.map((sale) => sale.id) } },
    data: { createdAt: new Date() },
  });
  await db.retailSale.update({
    where: { id: fixture.sales[0].id },
    data: { createdAt: new Date("2020-01-01T12:00:00Z") },
  });
  await page.goto("/retail");
  const cards = page.locator(".retail-product-grid .retail-product-card");
  await expect(cards.first().locator("strong")).toHaveText(
    fixture.favorite.name,
  );
  await cards
    .filter({ has: page.getByText(fixture.product.name, { exact: true }) })
    .click();
  await expect(cards.first().locator("strong")).toHaveText(
    fixture.favorite.name,
  );
  await page
    .locator(".retail-cart")
    .getByRole("button", { name: /^Conferma incasso/ })
    .click();
  const completed = page.getByRole("dialog", { name: "Vendita completata" });
  await expect(completed).toBeVisible();
  await completed
    .getByRole("button", { name: "Prossima vendita", exact: true })
    .click();
  await expect(cards.first().locator("strong")).toHaveText(
    fixture.product.name,
  );
  await expect(page.locator(".retail-cart")).not.toContainText(
    fixture.product.name,
  );
});

test("inventory ranks before page 1 and quote frequency survives brand flattening and search", async ({
  page,
}) => {
  await page.goto("/inventory");
  const rows = page.locator(".inventory-table tbody tr");
  await expect(rows.first()).toContainText(fixture.part.name);
  await page.locator(".inventory-filters input").fill("part");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(1)).toContainText(fixture.favoritePart.name);
  await expect(page.locator("[data-workspace-list-heading]")).not.toContainText(
    /Caricamento|加载中/,
  );
  await expect(page.locator(".sidebar")).toHaveCSS("width", "240px");
  await page.screenshot({
    path: ".local/listing-frequency-evidence/inventory.png",
    fullPage: true,
  });
  await page.goto("/prices");
  const rules = page.locator(".price-rule-row");
  await expect(rules.first()).toContainText(fixture.rule.project);
  await page.getByLabel("Cerca", { exact: true }).fill("project");
  await expect(rules).toHaveCount(2);
  await expect(rules.first()).toContainText(fixture.rule.project);
  await rules.first().getByRole("button").click();
  const detail = page.locator(".price-detail");
  await detail
    .getByLabel("Intervento", { exact: true })
    .fill("Frequency draft");
  await rules.nth(1).getByRole("button").click();
  await page
    .getByRole("dialog", { name: "Modifiche non salvate" })
    .getByRole("button", { name: "Continua a modificare", exact: true })
    .click();
  await expect(detail.getByLabel("Intervento", { exact: true })).toHaveValue(
    "Frequency draft",
  );
  await expect(page.locator(".sidebar")).toHaveCSS("width", "240px");
  await page.screenshot({
    path: ".local/listing-frequency-evidence/prices.png",
    fullPage: true,
  });
});

test("customers show lifetime value separately from recent rank and retain search, alphabet and drafts", async ({
  page,
  context,
  baseURL,
}) => {
  await context.addCookies([
    { name: "ngt-locale", value: "zh", url: baseURL! },
  ]);
  await page.goto("/customers");
  const row = page.locator(".customer-table tbody tr").first();
  await expect(row).toContainText(fixture.customer.name);
  const badge = row.locator("[data-customer-valuable]");
  await expect(badge).toHaveText("优质");
  await expect(badge).toHaveAttribute("title", /3.*300/);
  await expect(badge).not.toHaveAttribute("tabindex");
  const link = row.getByRole("link", {
    name: fixture.customer.name,
    exact: true,
  });
  await expect(link.locator("svg")).toBeVisible();
  await link.click();
  const detail = page.locator(".customer-detail");
  await detail.locator('input[name="name"]').fill("Frequency draft");
  await page.locator(".customer-search input").fill("Alpha");
  await page
    .getByRole("dialog", { name: "未保存的修改" })
    .getByRole("button", { name: "继续编辑", exact: true })
    .click();
  await expect(detail.locator('input[name="name"]')).toHaveValue(
    "Frequency draft",
  );
  await detail.getByRole("button", { name: "取消", exact: true }).click();
  await page.locator(".customer-search input").fill("Zeta");
  await expect(page.locator(".customer-table tbody tr")).toHaveCount(1);
  await expect(page.locator("[data-customer-valuable]")).toBeVisible();
  await page
    .locator("[data-workspace-layout] > nav")
    .getByRole("button", { name: "Z (1)", exact: true })
    .click();
  await expect(page).toHaveURL(/initial=Z/);
  await expect(page.locator(".customer-search input")).toHaveValue("");
  await expect(page.locator(".customer-table tbody tr")).toHaveCount(1);
  await expect(page.locator(".sidebar")).toHaveCSS("width", "240px");
  await page.screenshot({
    path: ".local/listing-frequency-evidence/customers.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
});
