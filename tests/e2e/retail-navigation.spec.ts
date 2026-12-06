import { seedTestDatabase } from "../../scripts/seed-test";
import { db } from "../../src/lib/db";
import { expect, test } from "./fixtures";

const longCategory =
  "Cavi e alimentazione per dispositivi speciali e accessori professionali";
test.beforeEach(async ({ page }) => {
  await seedTestDatabase();
  await page.setViewportSize({ width: 1600, height: 1000 });
  for (const [name, category, favorite] of [
    ["Nav Audio", "Audio", false],
    ["Nav Preferito", longCategory, true],
    ["Nav Cavo", "Cavi e alimentazione", false],
  ] as const)
    await db.product.create({
      data: {
        name,
        category,
        favorite,
        usage: "RETAIL",
        salePrice: "12",
        costPrice: "2",
        stockQuantity: 5,
      },
    });
  await db.quickService.create({
    data: { name: "Nav Pulizia", defaultPrice: "15" },
  });
});
test.afterAll(async () => {
  await db.$disconnect();
});

test("left retail navigation filters products and services without clearing search or the cart", async ({
  page,
}) => {
  await page.goto("/retail");
  const nav = page.getByRole("navigation", { name: "Categorie di vendita" });
  const grid = page.locator(".retail-product-grid");
  const cart = page.locator(".retail-cart");
  const all = nav.getByRole("button", { name: "Tutti", exact: true });
  await expect(all).toHaveAttribute("aria-pressed", "true");
  await expect(nav).toHaveCSS("width", "150px");
  const toolbar = (await page.locator(".retail-toolbar").boundingBox())!;
  const rail = (await nav.boundingBox())!;
  expect(Math.round(toolbar.x - rail.x - rail.width)).toBe(18);
  await nav.getByRole("button", { name: "Audio", exact: true }).click();
  await expect(grid.locator(".retail-product-card")).toHaveCount(1);
  await grid.getByRole("button", { name: /Nav Audio/ }).click();
  await expect(cart).toContainText("Nav Audio");
  const frequent = nav.getByRole("button", { name: "Frequenti", exact: true });
  await frequent.click();
  await expect(frequent).toHaveAttribute("aria-pressed", "true");
  await expect(grid.getByRole("button", { name: /Nav Audio/ })).toHaveCount(0);
  await expect(
    grid.getByRole("button", { name: /Nav Preferito/ }),
  ).toBeVisible();
  await nav
    .getByRole("button", { name: "Servizi rapidi", exact: true })
    .click();
  await expect(
    grid.locator(".retail-product-card:not(.retail-service-card)"),
  ).toHaveCount(0);
  await grid.getByRole("button", { name: /Nav Pulizia/ }).click();
  await expect(cart).toContainText("Nav Audio");
  await expect(cart).toContainText("Nav Pulizia");
  const search = page.getByRole("textbox", {
    name: "Cerca prodotto o categoria",
    exact: true,
  });
  await search.fill("Nav");
  await nav.getByRole("button", { name: longCategory, exact: true }).click();
  await expect(search).toHaveValue("Nav");
  await expect(grid.locator(".retail-product-card")).toHaveCount(1);
  await expect(grid.locator(":scope > *").first()).toHaveClass(
    "retail-new-product",
  );
  await all.click();
  await search.fill("");
  await expect(cart).toContainText("Nav Pulizia");
  await page.screenshot({
    path: ".local/retail-left-navigation.png",
    animations: "disabled",
  });
});

test("retail navigation and cards fit desktop, widened sidebars and small screens", async ({
  page,
}) => {
  await page.goto("/retail");
  const nav = page.getByRole("navigation", { name: "Categorie di vendita" });
  for (const width of [1920, 1440, 1366, 1280, 1200, 1024, 768, 390]) {
    await page.setViewportSize({ width, height: 900 });
    const rail = (await nav.boundingBox())!;
    const toolbar = (await page.locator(".retail-toolbar").boundingBox())!;
    if (width > 600) expect(rail.x + rail.width).toBeLessThan(toolbar.x);
    else expect(rail.y + rail.height).toBeLessThanOrEqual(toolbar.y);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.getByRole("separator").focus();
  await page.keyboard.press("End");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  const category = nav.getByRole("button", { name: longCategory, exact: true });
  await category.focus();
  await page.keyboard.press("Enter");
  await expect(category).toHaveAttribute("aria-pressed", "true");
  await expect(category).toHaveCSS("outline-style", "solid");
  await category.hover();
  await expect(category).toHaveCSS("border-top-width", "0px");
  await expect(
    page.locator(".retail-product-grid .retail-product-card"),
  ).toHaveCount(1);
});

test("selecting a category does not rewrap its name or move the following rows", async ({
  page,
}) => {
  await page.goto("/retail");
  const nav = page.getByRole("navigation", { name: "Categorie di vendita" });
  const category = nav.getByRole("button", {
    name: "Cavi e alimentazione",
    exact: true,
  });
  await category.evaluate((element) => {
    const style = getComputedStyle(element);
    const context = document.createElement("canvas").getContext("2d")!;
    const measure = (weight: number) => {
      context.font = `${weight} ${style.fontSize} ${style.fontFamily}`;
      return context.measureText(element.textContent!).width;
    };
    // Exercise a label near its wrapping threshold, independently of the OS font.
    (element as HTMLElement).style.width =
      `${Math.ceil((measure(500) + measure(600)) / 2) + parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)}px`;
  });
  const before = await category.evaluate((element) => ({
    height: element.getBoundingClientRect().height,
    next: element.nextElementSibling!.getBoundingClientRect().top,
    weight: getComputedStyle(element).fontWeight,
  }));
  await category.click();
  await expect(category).toHaveAttribute("aria-pressed", "true");
  await expect(category).toHaveCSS("font-weight", before.weight);
  await expect
    .poll(() =>
      category.evaluate((element) => element.getBoundingClientRect().height),
    )
    .toBe(before.height);
  await expect
    .poll(() =>
      category.evaluate(
        (element) => element.nextElementSibling!.getBoundingClientRect().top,
      ),
    )
    .toBe(before.next);
  await nav.getByRole("button", { name: "Tutti", exact: true }).click();
  await expect(category).toHaveCSS("font-weight", before.weight);
});
