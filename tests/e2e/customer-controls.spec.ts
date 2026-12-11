import { seedTestDatabase } from "../../scripts/seed-test";
import { db } from "../../src/lib/db";
import { expect, test } from "./fixtures";

test.beforeEach(async () => {
  await seedTestDatabase();
});
test.afterAll(async () => {
  await db.$disconnect();
});

test("shared ghost buttons never introduce a border across pointer, focus and disabled states", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.route("**/api/customers/*/detail", (route) =>
    route.abort("failed"),
  );
  await page.goto("/customers");
  await page
    .getByRole("link", { name: "Cliente Playwright", exact: true })
    .click();
  const retry = page
    .locator(".customer-detail")
    .getByRole("button", { name: "Riprova", exact: true });
  await expect(retry).toBeVisible();
  await expect(retry).toHaveCSS("border-top-color", "rgba(0, 0, 0, 0)");
  await retry.hover();
  await expect(retry).toHaveCSS("background-color", "rgb(255, 241, 182)");
  await expect(retry).toHaveCSS("border-top-color", "rgba(0, 0, 0, 0)");
  await page.mouse.down();
  await expect(retry).toHaveCSS("border-top-color", "rgba(0, 0, 0, 0)");
  await page.mouse.up();
  await expect(retry).toBeVisible();
  await retry.focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(retry).toHaveCSS("outline-style", "solid");
  await retry.evaluate((button: HTMLButtonElement) => {
    button.disabled = true;
  });
  await retry.hover();
  await expect(retry).toHaveCSS("border-top-color", "rgba(0, 0, 0, 0)");
});

test("shared borderless variants keep their contract while outlined and danger buttons keep borders", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/inventory");
  const tertiary = page.locator(".button-tertiary").first();
  await expect(tertiary).toBeVisible();
  await tertiary.hover();
  await expect(tertiary).toHaveCSS("border-top-color", "rgba(0, 0, 0, 0)");
  await tertiary.evaluate((button: HTMLButtonElement) => {
    button.disabled = true;
  });
  await tertiary.hover();
  await expect(tertiary).toHaveCSS("border-top-color", "rgba(0, 0, 0, 0)");
  await page.goto("/prices");
  await page.locator(".price-rule-row").first().getByRole("button").click();
  const outline = page
    .locator(".price-detail")
    .getByRole("button", { name: "Modifica completa", exact: true });
  await outline.hover();
  await expect(outline).not.toHaveCSS("border-top-color", "rgba(0, 0, 0, 0)");
  await page.goto("/customers");
  await page
    .getByRole("link", { name: "Cliente Playwright", exact: true })
    .click();
  const detail = page.locator(".customer-detail");
  await expect(detail).toHaveCSS("transform", "none");
  await detail.locator(".customer-device-row").first().hover();
  await detail
    .getByRole("button", { name: "Elimina dispositivo", exact: true })
    .click();
  const modal = page.getByRole("dialog", {
    name: "Eliminare il dispositivo?",
    exact: true,
  });
  const danger = modal.getByRole("button", {
    name: "Elimina dispositivo",
    exact: true,
  });
  await danger.hover();
  await expect(danger).not.toHaveCSS("border-top-color", "rgba(0, 0, 0, 0)");
  const cancel = modal.getByRole("button", { name: "Annulla", exact: true });
  await cancel.hover();
  await expect(cancel).toHaveCSS("border-top-color", "rgba(0, 0, 0, 0)");
  await cancel.evaluate((button: HTMLButtonElement) => {
    button.disabled = true;
  });
  await cancel.hover();
  await expect(cancel).toHaveCSS("border-top-color", "rgba(0, 0, 0, 0)");
});

test("customer workspace keeps twenty pixels below search", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto("/customers");
  const search = page.locator(".customer-search");
  const navigation = page.locator("[data-workspace-layout] > nav");
  const searchBox = (await search.boundingBox())!;
  const navBox = (await navigation.boundingBox())!;
  expect(navBox.y - searchBox.y - searchBox.height).toBeCloseTo(20, 0);
  await page.screenshot({ path: ".local/customer-search-spacing.png" });
});
