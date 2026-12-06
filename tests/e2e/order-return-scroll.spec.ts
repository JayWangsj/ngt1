import { seedTestDatabase } from "../../scripts/seed-test";
import { db } from "../../src/lib/db";
import { expect, test } from "./fixtures";

test.beforeEach(async ({ page }) => {
  await seedTestDatabase();
  await page.setViewportSize({ width: 1366, height: 768 });
  const device = await db.device.findFirstOrThrow();
  await db.workOrder.createMany({
    data: Array.from({ length: 18 }, (_, index) => ({
      deviceId: device.id,
      code: `Scroll-${index}`,
      fault: "Display",
    })),
  });
});

test("browser back also restores the same scrolled list position", async ({
  page,
}) => {
  await page.goto("/orders?view=active&q=Scroll");
  await page.waitForLoadState("networkidle");
  const link = page.locator(".order-code-link").nth(7);
  await link.scrollIntoViewIfNeeded();
  const before = await page.evaluate(() => scrollY);
  expect(before).toBeGreaterThan(0);
  await link.click();
  await expect(page.locator(".back-link").first()).toBeVisible();
  await page.goBack();
  await expect(page.locator(".order-code-link")).toHaveCount(18);
  await expect.poll(() => page.evaluate(() => scrollY)).toBeCloseTo(before, 0);
  await page.waitForLoadState("networkidle");
  expect(await page.evaluate(() => scrollY)).toBeCloseTo(before, 0);
});
test.afterAll(async () => {
  await db.$disconnect();
});

for (const type of ["REPAIR", "QUICK_SERVICE"] as const)
  for (const returnMethod of ["button", "browser"] as const)
    test(`reopening the same ${type} detail starts at the top after ${returnMethod} return`, async ({
      page,
    }) => {
      await db.workOrder.updateMany({ data: { type } });
      await page.goto("/orders?view=active&q=Scroll");
      await page.waitForLoadState("networkidle");
      const link = page.locator(".order-code-link").nth(7);
      for (let visit = 0; visit < 3; visit++) {
        await link.scrollIntoViewIfNeeded();
        const listScroll = await page.evaluate(() => scrollY);
        expect(listScroll).toBeGreaterThan(0);
        await link.click();
        const back = page.locator(".back-link").first();
        await expect(back).toBeVisible();
        await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
        await page.evaluate(() =>
          scrollTo(0, document.documentElement.scrollHeight),
        );
        if (returnMethod === "browser") await page.goBack();
        else await back.click();
        await expect(page.locator(".order-code-link")).toHaveCount(18);
        await expect(link).toBeVisible();
        await page.waitForLoadState("networkidle");
        await expect
          .poll(() => page.evaluate(() => scrollY))
          .toBeCloseTo(listScroll, 0);
      }
    });

test("returning from an order preserves the list viewport at the top and midway, including after detail reload", async ({
  page,
}) => {
  const source = "/orders?view=active&q=Scroll";
  for (const index of [0, 7]) {
    await page.goto(source);
    await page.waitForLoadState("networkidle");
    const link = page.locator(".order-code-link").nth(index);
    if (index) await link.scrollIntoViewIfNeeded();
    const before = await page.evaluate(() => scrollY);
    if (index) expect(before).toBeGreaterThan(0);
    else expect(before).toBe(0);
    await link.click();
    const back = page.locator(".back-link").first();
    await expect(back).toBeVisible();
    if (index) await page.reload();
    await back.click();
    await expect(page).toHaveURL(
      (url) =>
        url.pathname === "/orders" &&
        url.searchParams.get("q") === "Scroll" &&
        url.searchParams.get("view") === "active",
    );
    await expect(page.locator(".order-code-link")).toHaveCount(18);
    await expect
      .poll(() => page.evaluate(() => scrollY))
      .toBeCloseTo(before, 0);
    await page.waitForLoadState("networkidle");
    expect(await page.evaluate(() => scrollY)).toBeCloseTo(before, 0);
  }
});
