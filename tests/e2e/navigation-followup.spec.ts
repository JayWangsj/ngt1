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
  const historySource =
    "/customers/" + customer.id + "?q=Cliente&initial=C&view=history";
  await modal.locator(".order-code-link").first().click();
  back = page.locator(".back-link").first();
  await expect(back).toHaveAttribute("href", historySource);
  await back.click();
  await expect(page).toHaveURL(historySource);
  await expect(
    page.getByRole("heading", { name: "Storico schede di servizio" }),
  ).toBeVisible();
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

test("collapsed application sidebar keeps real tooltips without injecting empty ones into workspace navigation", async ({
  page,
}) => {
  await page.goto("/inventory");
  await page
    .getByRole("button", { name: "Riduci barra laterale", exact: true })
    .click();
  const apple = page.getByRole("button", { name: "Apple", exact: true });
  await apple.hover();
  await expect
    .poll(() => apple.evaluate((el) => getComputedStyle(el, "::after").content))
    .toBe("none");
  await expect(apple).toHaveCSS("justify-content", "normal");
  const orders = page
    .locator(".sidebar")
    .getByRole("link", { name: "Schede di servizio", exact: true });
  await orders.hover();
  await expect(orders).toHaveAttribute("title", "Schede di servizio");
  await expect
    .poll(() =>
      orders.evaluate((el) => getComputedStyle(el, "::after").content),
    )
    .toBe("none");
});

test("service views use shared left navigation and keep existing filters and compact layout", async ({
  page,
}) => {
  await page.goto("/orders?q=E2E&type=REPAIR");
  const nav = page.getByRole("navigation", { name: "Viste rapide" });
  await expect(nav).toHaveCSS("width", "150px");
  await expect(nav.getByRole("link")).toHaveCount(6);
  const table = page.locator(".order-table");
  expect((await nav.boundingBox())!.x + 150).toBeLessThan(
    (await table.boundingBox())!.x,
  );
  const views = ["active", "ready", "overdue", "unpaid", "closed", ""];
  for (const view of views) {
    const link = nav.getByRole("link").nth(view ? views.indexOf(view) + 1 : 0);
    await link.click();
    await expect(link).toHaveAttribute("aria-current", "page");
    await expect(page).toHaveURL(
      (url) =>
        (url.searchParams.get("view") ?? "") === view &&
        url.searchParams.get("q") === "E2E" &&
        url.searchParams.get("type") === "REPAIR",
    );
  }
  await page.screenshot({
    path: ".local/service-left-navigation.png",
    animations: "disabled",
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(nav.getByRole("link").last()).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});
