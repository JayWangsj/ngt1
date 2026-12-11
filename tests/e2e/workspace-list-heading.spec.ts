import { mkdir } from "node:fs/promises";
import { seedTestDatabase } from "../../scripts/seed-test";
import { db } from "../../src/lib/db";
import { expect, test, type Page } from "./fixtures";

const brand = "Heading Brand with a deliberately long custom name";
const heading = (page: Page) => page.locator("[data-workspace-list-heading]");
const count = (page: Page) => heading(page).locator("[data-list-count]");
const scope = (page: Page) => heading(page).locator("[data-list-scope]");

test.beforeEach(async () => {
  const database = new URL(process.env.DATABASE_URL || "");
  if (!database.pathname.endsWith("_test") || database.port === "55510")
    throw new Error(
      "Heading tests require a dedicated *_test database outside the desktop preview port.",
    );
  await seedTestDatabase();
  await db.customer.create({
    data: { name: "Alice Heading", phone: "+393339990001" },
  });
  for (let index = 0; index < 14; index++) {
    await db.product.create({
      data: {
        name: `Heading part ${index}`,
        category: "Ricambi",
        usage: "REPAIR",
        costPrice: "10",
        salePrice: "0",
        stockQuantity: 5,
        compatibilities: {
          create: {
            brand,
            category: "PHONE",
            model: "Heading Phone",
            project: "display",
          },
        },
      },
    });
  }
  await db.priceRule.create({
    data: {
      category: "PHONE",
      brand,
      model: "Heading Phone",
      project: "Heading project",
      suggested: "100",
      cost: "10",
      minutes: 60,
    },
  });
  await mkdir(".local/list-heading-evidence", { recursive: true });
});
test.afterAll(async () => {
  await db.$disconnect();
});

for (const locale of ["it", "zh"] as const) {
  test(`shared list headings align and fit desktop and mobile in ${locale}`, async ({
    page,
    context,
    baseURL,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await context.addCookies([
      { name: "ngt-locale", value: locale, url: baseURL! },
    ]);
    for (const [route, filter, title] of [
      [
        "/customers",
        ".customer-search",
        locale === "zh" ? "客户列表" : "Clienti",
      ],
      [
        "/inventory",
        ".inventory-filters",
        locale === "zh" ? "配件列表" : "Elenco ricambi",
      ],
      [
        "/prices",
        ".price-filters",
        locale === "zh" ? "维修项目" : "Interventi",
      ],
    ]) {
      await page.setViewportSize({ width: 1600, height: 1000 });
      await page.goto(route);
      await expect(
        heading(page).getByRole("heading", { name: title, exact: true }),
      ).toBeVisible();
      await expect(scope(page)).toHaveCount(0);
      for (const [width, height] of [
        [1600, 1000],
        [1920, 1080],
        [1366, 768],
        [1280, 720],
        [390, 844],
      ]) {
        await page.setViewportSize({ width, height });
        const h = heading(page).getByRole("heading");
        await expect(h).toHaveCSS("font-size", "18px");
        await expect(h).toHaveCSS("line-height", "24px");
        await expect(count(page)).toHaveCSS("font-size", "13px");
        await expect(count(page)).toHaveCSS("white-space", "nowrap");
        const layout = page.locator("[data-workspace-layout]");
        const searchBox = (await page.locator(filter).boundingBox())!;
        const layoutBox = (await layout.boundingBox())!;
        expect(layoutBox.y - searchBox.y - searchBox.height).toBeCloseTo(20, 0);
        if (width > 600) {
          const navBox = (await layout.locator(":scope > nav").boundingBox())!;
          expect((await heading(page).boundingBox())!.y - navBox.y).toBeCloseTo(
            0,
            0,
          );
        }
        const tableBox = (await page
          .locator(
            route === "/inventory"
              ? ".inventory-table"
              : route === "/prices"
                ? ".rule-list"
                : ".customer-table",
          )
          .boundingBox())!;
        const box = (await heading(page).boundingBox())!;
        expect(tableBox.y - box.y - box.height).toBeCloseTo(16, 0);
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= window.innerWidth,
          ),
        ).toBe(true);
        await page.screenshot({
          path: `.local/list-heading-evidence/${locale}-${route.slice(1)}-${width}.png`,
          fullPage: true,
        });
      }
      if (route === "/prices") {
        expect(await page.locator(".price-rule-row").count()).toBe(
          Number((await count(page).innerText()).match(/\d+/)![0]),
        );
      }
    }
  });
}

test("customer total stays distinct from group and search matches", async ({
  page,
}) => {
  await page.goto("/customers");
  await expect(count(page)).toHaveText("Totale: 2 clienti");
  await page
    .getByRole("navigation", { name: "Iniziale cliente" })
    .getByRole("button", { name: "A (1)", exact: true })
    .click();
  await expect(scope(page)).toHaveText("A");
  await expect(count(page)).toHaveText("Totale: 2 clienti");
  await expect(page.locator(".customer-result-count")).toHaveText("1 clienti");
  await page.locator(".customer-search input").fill("no-heading-match");
  await expect(scope(page)).toHaveText("Risultati di ricerca");
  await expect(count(page)).toHaveText("Totale: 2 clienti");
  await expect(page.locator(".customer-result-count")).toHaveText("0 clienti");
  await page.reload();
  await expect(scope(page)).toHaveText("Risultati di ricerca");
});

test("inventory heading follows displayed pages through delayed filters, errors and usage changes", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto("/inventory");
  const nav = page.getByRole("navigation", {
    name: "Marca / tipo dispositivo / modello",
  });
  await nav.getByRole("button", { name: brand, exact: true }).click();
  await expect(count(page)).toHaveText("14 ricambi");
  await expect(scope(page)).toHaveText(brand);
  await expect(page.locator(".inventory-table tbody tr")).toHaveCount(12);
  await page
    .getByRole("navigation", { name: "Pagine prodotti" })
    .getByRole("button", { name: "Successiva" })
    .click();
  await expect(page.locator(".inventory-table tbody tr")).toHaveCount(2);
  await expect(count(page)).toHaveText("14 ricambi");
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let delayed = false;
  await page.route("**/api/inventory/products?**", async (route) => {
    const params = new URL(route.request().url()).searchParams;
    if (params.get("brand") !== "Apple") return route.continue();
    delayed = true;
    const response = await route.fetch();
    await gate;
    await route.fulfill({ response });
  });
  await nav.getByRole("button", { name: "Apple", exact: true }).click();
  await expect.poll(() => delayed).toBe(true);
  await expect(page.locator("[data-inventory-list]")).toHaveAttribute(
    "aria-busy",
    "true",
  );
  await expect(count(page)).toHaveText("14 ricambi");
  await expect(scope(page)).toHaveText(brand);
  await expect(heading(page)).not.toContainText(/Caricamento|加载中/);
  await expect(heading(page).locator("[data-list-loading]")).toHaveCount(0);
  expect(
    await page
      .locator(".inventory-table")
      .evaluate((el) => Boolean(el.closest("[inert]"))),
  ).toBe(true);
  const before = (await page.locator(".inventory-table").boundingBox())!.y;
  release();
  await expect(scope(page)).toHaveText("Apple");
  expect((await page.locator(".inventory-table").boundingBox())!.y).toBeCloseTo(
    before,
    0,
  );
  await expect(page.locator("[data-inventory-list]")).toHaveAttribute(
    "aria-busy",
    "false",
  );
  await page.unroute("**/api/inventory/products?**");
  await page.route("**/api/inventory/products?**", (route) =>
    route.fulfill({ status: 500, body: "failed" }),
  );
  await page.locator(".inventory-filters input").fill("missing-heading");
  await expect(
    page.locator("[data-inventory-list] [role=alert]"),
  ).toBeVisible();
  await expect(count(page)).toHaveCount(0);
  await page.unroute("**/api/inventory/products?**");
  await page.locator("[data-inventory-list] [role=alert] button").click();
  await expect(count(page)).toHaveText("0 ricambi");
  await expect(scope(page)).toHaveText("Risultati di ricerca");
  const search = page.locator(".inventory-filters input");
  await search.fill("");
  await expect(page.locator("[data-inventory-list]")).toHaveAttribute(
    "aria-busy",
    "false",
  );
  let retailRelease!: () => void;
  const retailGate = new Promise<void>((resolve) => {
    retailRelease = resolve;
  });
  let retailPending = false;
  await page.route("**/api/inventory/products?**", async (route) => {
    retailPending = true;
    const response = await route.fetch();
    await retailGate;
    await route.fulfill({ response });
  });
  await page
    .getByRole("button", { name: "Prodotti e accessori retail", exact: true })
    .click();
  await expect.poll(() => retailPending).toBe(true);
  await expect(heading(page).getByRole("heading")).toHaveText(
    "Elenco prodotti",
  );
  await expect(count(page)).toHaveCount(0);
  await expect(heading(page)).not.toContainText(/Caricamento|加载中/);
  retailRelease();
  await expect(count(page)).toContainText("prodotti");
});

test("long scope wraps without overflow and detail close restores row or heading focus", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto("/inventory");
  await page
    .getByRole("navigation", { name: "Marca / tipo dispositivo / modello" })
    .getByRole("button", { name: brand, exact: true })
    .click();
  await expect(count(page)).toHaveText("14 ricambi");
  const row = page
    .locator(".inventory-table tbody tr")
    .first()
    .getByRole("button");
  await row.click();
  const detail = page.locator(".inventory-detail");
  await expect(detail).toBeVisible();
  await expect(scope(page)).toHaveText(brand);
  expect(
    await scope(page).evaluate((el) => el.scrollWidth <= el.clientWidth),
  ).toBe(true);
  await detail.getByRole("button", { name: "Chiudi", exact: true }).click();
  await expect(row).toBeFocused();
  await row.click();
  // Reproduce the original trigger disappearing while the detail remains open.
  await row.evaluate((el) => el.remove());
  await detail.getByRole("button", { name: "Chiudi", exact: true }).click();
  await expect(page.locator("#inventory-list-title")).toBeFocused();
  await page.locator(".sidebar-resizer").count();
  await page.screenshot({
    path: ".local/list-heading-evidence/long-scope.png",
    fullPage: true,
  });
});

test("wide sidebar and open details keep shared headings readable and focusable", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1920, height: 1080 });
  for (const [route, titleId, rows, detail] of [
    [
      "/customers",
      "customer-list-title",
      ".customer-table tbody tr a.order-link",
      ".customer-detail",
    ],
    ["/prices", "price-list-title", ".price-rule-row button", ".price-detail"],
  ]) {
    await page.goto(route);
    const resizer = page.getByRole("separator", {
      name: "Ridimensiona barra laterale",
    });
    await resizer.focus();
    await resizer.press("End");
    await expect(resizer).toHaveAttribute("aria-valuenow", "320");
    if (route === "/prices") {
      await page
        .locator("[data-workspace-layout] > nav")
        .getByRole("button", { name: brand, exact: true })
        .click();
      await expect(scope(page)).toHaveText(brand);
    }
    const trigger = page.locator(rows).first();
    await trigger.click();
    const panel = page.locator(detail);
    await expect(panel).toBeVisible();
    expect(
      await heading(page).evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
    await page.setViewportSize({ width: 1366, height: 768 });
    expect(
      await heading(page).evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
    await panel.getByRole("button", { name: "Chiudi", exact: true }).click();
    await expect(trigger).toBeFocused();
    await trigger.click();
    await trigger.evaluate((el) => el.remove());
    await panel.getByRole("button", { name: "Chiudi", exact: true }).click();
    await expect(page.locator("#" + titleId)).toBeFocused();
    await page.setViewportSize({ width: 1920, height: 1080 });
  }
});
