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
