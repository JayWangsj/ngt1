import { seedTestDatabase } from "../../scripts/seed-test";
import { db } from "../../src/lib/db";
import { expect, test } from "./fixtures";

test.beforeEach(async ({ page }) => {
  await seedTestDatabase();
  await page.setViewportSize({ width: 1600, height: 1000 });
  const device = await db.device.findFirstOrThrow();
  await db.workOrder.create({
    data: { deviceId: device.id, code: "E2E-NAV-RETURN", fault: "Display" },
  });
});
test.afterAll(async () => {
  await db.$disconnect();
});

test("mouse deselection restores row focus without leaving the underline while keyboard focus stays visible", async ({
  page,
}) => {
  await page.goto("/customers");
  const link = page.getByRole("link", {
    name: "Cliente Playwright",
    exact: true,
  });
  const detail = page.locator(".customer-detail");
  const underline = () =>
    link
      .locator("span")
      .evaluate((el) => getComputedStyle(el, "::after").transform);
  await link.click();
  await expect(detail.locator('input[name="name"]')).toBeVisible();
  await link.click();
  await page.locator("h1").hover();
  await expect(detail).not.toBeVisible();
  await expect(link).toBeFocused();
  await expect.poll(underline).toBe("matrix(0, 0, 0, 1, 0, 0)");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  await expect.poll(underline).toBe("matrix(1, 0, 0, 1, 0, 0)");
});

test("recent records, customer history and full customer page return to their source with filters intact", async ({
  page,
}) => {
  const customer = await db.customer.findFirstOrThrow();
  const source = "/customers?q=Cliente&initial=C";
  await page.goto(source);
  await page
    .getByRole("link", { name: "Cliente Playwright", exact: true })
    .click();
  const detail = page.locator(".customer-detail");
  await detail.locator('a[href^="/orders/"]').first().click();
  let back = page.locator(".back-link").first();
  await expect(back).toHaveAttribute("href", source);
  await back.click();
  await page.waitForLoadState("networkidle");
  await expect(page).toHaveURL(source);
  await expect(page.getByRole("searchbox")).toHaveValue("Cliente");
  await page
    .getByRole("link", { name: "Cliente Playwright", exact: true })
    .click();
  await detail.getByRole("link", { name: "Vedi tutte", exact: true }).click();
  const modal = page.getByRole("dialog", {
    name: "Storico schede di servizio",
    exact: true,
  });
  await modal.locator(".order-code-link").first().click();
  back = page.locator(".back-link").first();
  await expect(back).toHaveAttribute("href", source);
  await back.click();
  await expect(page).toHaveURL(source);
  const fullSource = `/customers/${customer.id}?q=Cliente&initial=C`;
  await page.goto(fullSource);
  await page.locator(".order-code-link").first().click();
  await expect(page.locator(".back-link").first()).toHaveAttribute(
    "href",
    fullSource,
  );
  await page.reload();
  await page.locator(".back-link").first().click();
  await expect(page).toHaveURL(fullSource);
  await expect(page.locator(".customer-summary")).toBeVisible();
  await expect(page.locator("dialog:modal")).toHaveCount(0);
});
