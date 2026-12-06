import { PrismaClient } from "@prisma/client";
import { seedTestDatabase } from "../../scripts/seed-test";
import { expect, test } from "./fixtures";

const prefix = "Navigation E2E";
test.beforeEach(async () => {
  if (!new URL(process.env.DATABASE_URL || "").pathname.endsWith("_test"))
    throw new Error("Inventory E2E requires a dedicated *_test database");
  await seedTestDatabase();
  const db = new PrismaClient();
  try {
    for (let index = 0; index < 14; index++) {
      await db.product.create({
        data: {
          name: `${prefix} ${String(index).padStart(2, "0")}`,
          category: "Display",
          usage: "REPAIR",
          costPrice: "10",
          salePrice: "0",
          stockQuantity: index === 0 ? 0 : 8,
          minStock: 2,
          compatibilities: {
            create: [
              {
                brand: "NavBrand",
                category: "PHONE",
                model: "NavPhone",
                project: "Display",
              },
              ...(index === 0
                ? [
                    {
                      brand: "NavBrand",
                      category: "TABLET",
                      model: "NavTablet",
                      project: "Display",
                    },
                  ]
                : []),
            ],
          },
        },
      });
    }
    await db.product.create({
      data: {
        name: `${prefix} unassigned`,
        category: "Ricambi",
        usage: "REPAIR",
        costPrice: "1",
        salePrice: "0",
      },
    });
    await db.product.create({
      data: {
        name: `${prefix} hidden`,
        category: "Display",
        usage: "REPAIR",
        enabled: false,
        costPrice: "1",
        salePrice: "0",
        compatibilities: {
          create: {
            brand: "HiddenBrand",
            category: "PHONE",
            model: "HiddenModel",
          },
        },
      },
    });
  } finally {
    await db.$disconnect();
  }
});

test("inventory reuses sidebar navigation, shared underlined tabs and standard category filters", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/inventory");
  const inventory = page.locator(".inventory-main");
  const repair = inventory
    .getByRole("button", { name: "Ricambi", exact: true })
    .first();
  const retail = inventory.getByRole("button", {
    name: "Prodotti e accessori retail",
    exact: true,
  });
  for (const tab of [repair, retail]) {
    await tab.hover();
    await expect(tab).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(tab).toHaveCSS("border-left-width", "0px");
    await expect(tab).toHaveCSS("box-shadow", "none");
    await expect(tab).toHaveCSS("border-radius", "0px");
  }
  await expect(repair).toHaveCSS("border-bottom-color", "rgb(244, 198, 45)");
  await retail.click();
  await expect(retail).toHaveCSS("border-bottom-color", "rgb(244, 198, 45)");
  await repair.click();

  const nav = page.getByRole("navigation", {
    name: "Marca / tipo dispositivo / modello",
  });
  const brand = nav.getByRole("button", { name: "NavBrand", exact: true });
  const sidebarLink = page
    .locator(".sidebar .nav-item")
    .filter({ hasText: "Schede di servizio" });
  await sidebarLink.hover();
  await expect(sidebarLink).toHaveCSS("background-color", "rgb(255, 248, 217)");
  const hoverBackground = await sidebarLink.evaluate(
    (element) => getComputedStyle(element).backgroundColor,
  );
  await brand.hover();
  await expect(brand).toHaveCSS("background-color", hoverBackground);
  await expect(brand).toHaveCSS("border-top-width", "0px");
  await brand.click();
  await page.mouse.move(0, 0);
  const activeSidebar = page.locator(".sidebar .nav-item.active");
  await expect(brand).toHaveCSS(
    "background-color",
    await activeSidebar.evaluate(
      (element) => getComputedStyle(element).backgroundColor,
    ),
  );
  await expect(brand).toHaveCSS(
    "box-shadow",
    await activeSidebar.evaluate(
      (element) => getComputedStyle(element).boxShadow,
    ),
  );
  await activeSidebar.hover();
  await expect(activeSidebar).toHaveCSS(
    "background-color",
    "rgb(255, 248, 217)",
  );
  await brand.hover();
  await expect(brand).toHaveCSS("background-color", "rgb(255, 248, 217)");
  await expect(brand).toHaveCSS("border-top-width", "0px");

  const filters = page.locator(".inventory-filters");
  const category = filters.getByRole("button", {
    name: "Categoria",
    exact: true,
  });
  const status = filters.getByRole("button", {
    name: "Stato scorte",
    exact: true,
  });
  for (const property of ["border-radius", "border-top-width", "min-height"]) {
    await expect(category).toHaveCSS(
      property,
      await status.evaluate(
        (element, property) =>
          getComputedStyle(element).getPropertyValue(property),
        property,
      ),
    );
  }
  await category.click();
  await page.getByRole("option", { name: "Display", exact: true }).click();
  await expect(category).toContainText("Display");
  await expect(page.locator(".inventory-table tbody tr")).toHaveCount(12);
  await page.goto("/orders/new?type=quick");
  const modes = page.locator(".service-mode-switch");
  const quick = modes.getByRole("button", {
    name: "Servizio rapido",
    exact: true,
  });
  const repairMode = modes.getByRole("button", {
    name: "Servizio di riparazione",
    exact: true,
  });
  await expect(quick).toHaveCSS("border-bottom-color", "rgb(244, 198, 45)");
  await expect(quick).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await repairMode.hover();
  await expect(repairMode).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(repairMode).toHaveCSS("border-left-width", "0px");
  await repairMode.click();
  await expect(repairMode).toHaveAttribute("aria-pressed", "true");
  await expect(repairMode).toHaveCSS(
    "border-bottom-color",
    "rgb(244, 198, 45)",
  );
  await page.setViewportSize({ width: 390, height: 844 });
  expect(
    await modes.evaluate(
      (element) => element.scrollWidth <= element.clientWidth,
    ),
  ).toBe(true);
});

test("inventory navigates usage, brand, device and associated models with compact stock labels", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/inventory");
  const navigation = page.getByRole("navigation", {
    name: "Marca / tipo dispositivo / modello",
  });
  const rows = page.locator(".inventory-table tbody tr");
  await navigation
    .getByRole("button", { name: "NavBrand", exact: true })
    .click();
  await navigation
    .getByRole("button", { name: "Telefono", exact: true })
    .click();
  await navigation
    .getByRole("button", { name: "NavPhone", exact: true })
    .click();
  await expect(rows).toHaveCount(12);
  await expect(page.locator(".inventory-table thead")).not.toContainText(
    "Stato scorte",
  );
  const firstProduct = rows.filter({ hasText: `${prefix} 00` });
  const sharedProductId = await firstProduct.getAttribute(
    "data-inventory-product",
  );
  await expect(
    navigation.getByRole("button", { name: "HiddenBrand", exact: true }),
  ).toHaveCount(0);
  const [badge, name] = await Promise.all([
    firstProduct.locator(".stock-badge").boundingBox(),
    firstProduct.locator(".product-name").boundingBox(),
  ]);
  expect(badge!.x + badge!.width).toBeLessThanOrEqual(name!.x);
  await expect(firstProduct).toContainText("Esaurito");
  const pagination = page.getByRole("navigation", { name: "Pagine prodotti" });
  await pagination.getByRole("button", { name: "Successiva" }).click();
  await expect(rows).toHaveCount(2);
  await navigation.getByRole("button", { name: "Tablet", exact: true }).click();
  await navigation
    .getByRole("button", { name: "NavTablet", exact: true })
    .click();
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText(`${prefix} 00`);
  await expect(rows).toHaveAttribute(
    "data-inventory-product",
    sharedProductId!,
  );
  await navigation
    .getByRole("button", { name: "Senza compatibilità", exact: true })
    .click();
  await expect(rows.filter({ hasText: `${prefix} unassigned` })).toBeVisible();
  await page
    .getByLabel("Cerca prodotto, ricambio, marca o modello", { exact: true })
    .fill("NavPhone");
  await expect(rows).toHaveCount(12);
  await page
    .getByRole("button", { name: "Prodotti e accessori retail", exact: true })
    .click();
  await expect(rows.filter({ hasText: prefix })).toHaveCount(0);
  await rows.first().getByRole("button").click();
  await expect(
    page
      .locator(".inventory-detail")
      .getByRole("button", { name: "Scorta illimitata", exact: true }),
  ).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: ".local/inventory-mobile.png",
    fullPage: true,
  });
});

test("inventory detail reuses stock, compatibility and unlimited-stock editors and persists saves", async ({
  page,
}) => {
  await page.goto("/inventory");
  await page
    .getByLabel("Cerca prodotto, ricambio, marca o modello", { exact: true })
    .fill(`${prefix} 01`);
  await expect(page.locator("[data-inventory-list]")).toHaveAttribute(
    "aria-busy",
    "false",
  );
  await expect(page.locator(".inventory-table tbody tr")).toHaveCount(1);
  await page.locator(".inventory-table tbody tr").getByRole("button").click();
  const detail = page.locator(".inventory-detail");
  const stock = detail.getByRole("spinbutton", {
    name: "Disponibilità",
    exact: true,
  });
  await stock.fill("17");
  await detail
    .getByRole("button", { name: "Salva prodotto", exact: true })
    .click();
  const db = new PrismaClient();
  try {
    await expect
      .poll(
        async () =>
          (
            await db.product.findFirstOrThrow({
              where: { name: `${prefix} 01` },
            })
          ).stockQuantity,
      )
      .toBe(17);
    await page.reload();
    await page
      .getByLabel("Cerca prodotto, ricambio, marca o modello", { exact: true })
      .fill(`${prefix} 01`);
    await expect(page.locator(".inventory-table tbody tr")).toHaveCount(1);
    await page.locator(".inventory-table tbody tr").getByRole("button").click();
    await expect(stock).toHaveValue("17");
    let saveRequests = 0;
    page.on("request", (request) => {
      if (
        request.method() === "POST" &&
        new URL(request.url()).pathname === "/inventory"
      )
        saveRequests++;
    });
    await stock.fill("19");
    await stock.press("Enter");
    await expect(stock).toHaveValue("19");
    await detail.getByLabel("Costo", { exact: true }).fill("12,50");
    await detail.getByLabel("Costo", { exact: true }).press("Enter");
    expect(
      (await db.product.findFirstOrThrow({ where: { name: `${prefix} 01` } }))
        .stockQuantity,
    ).toBe(17);
    expect(saveRequests).toBe(0);
    await detail
      .getByRole("button", { name: "Salva prodotto", exact: true })
      .click();
    await expect
      .poll(async () =>
        (
          await db.product.findFirstOrThrow({ where: { name: `${prefix} 01` } })
        ).costPrice.toString(),
      )
      .toBe("12.5");
    expect(
      (await db.product.findFirstOrThrow({ where: { name: `${prefix} 01` } }))
        .stockQuantity,
    ).toBe(19);
    expect(saveRequests).toBe(1);
    await detail
      .getByRole("button", {
        name: "Modifica dispositivi compatibili",
        exact: true,
      })
      .click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText(/Navphone/i);
    await dialog.getByRole("button", { name: "Chiudi", exact: true }).click();
    await page
      .getByRole("button", { name: "Prodotti e accessori retail", exact: true })
      .click();
    const retailId = await page
      .locator(".inventory-table tbody tr")
      .first()
      .getAttribute("data-inventory-product");
    await page
      .locator(".inventory-table tbody tr")
      .first()
      .getByRole("button")
      .click();
    const unlimited = detail.getByRole("button", {
      name: "Scorta illimitata",
      exact: true,
    });
    await unlimited.click();
    await detail
      .getByRole("button", { name: "Salva prodotto", exact: true })
      .click();
    await expect
      .poll(
        async () =>
          (await db.product.findUniqueOrThrow({ where: { id: retailId! } }))
            .unlimitedStock,
      )
      .toBe(true);
    await page.reload();
    await page
      .getByRole("button", { name: "Prodotti e accessori retail", exact: true })
      .click();
    await page
      .locator(".inventory-table tbody tr")
      .first()
      .getByRole("button")
      .click();
    await expect(unlimited).toHaveAttribute("aria-pressed", "true");
  } finally {
    await db.$disconnect();
  }
});

test("inventory batch selection spans filtered pages and resets when navigating", async ({
  page,
}) => {
  await page.goto("/inventory");
  await page
    .getByLabel("Cerca prodotto, ricambio, marca o modello", { exact: true })
    .fill("NavPhone");
  await page
    .getByRole("button", { name: "Gestisci selezione", exact: true })
    .click();
  const selectAll = page
    .locator(".inventory-batch-controls")
    .getByRole("button", { name: "Seleziona tutti", exact: true });
  await selectAll.click();
  await expect(page.locator(".inventory-selected-count")).toHaveText(
    "14 selezionati",
  );
  await page
    .getByRole("navigation", { name: "Pagine prodotti" })
    .getByRole("button", { name: "Successiva" })
    .click();
  await expect(
    page.locator(".inventory-table tbody input:checked"),
  ).toHaveCount(2);
  await page
    .getByRole("button", { name: "Prodotti e accessori retail", exact: true })
    .click();
  await expect(page.locator(".inventory-selected-count")).toHaveText(
    "0 selezionati",
  );
});

test("inventory detail opens only on selection and closes on repeated selection or navigation", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/inventory");
  const rows = page.locator(".inventory-table tbody tr");
  const detail = page.locator(".inventory-detail");
  await expect(detail).not.toBeVisible();
  await expect(page.locator(".inventory-table .order-row-active")).toHaveCount(
    0,
  );
  const listWidth = (await page.locator(".inventory-table").boundingBox())!
    .width;
  const first = rows.first().getByRole("button");
  await first.click();
  await expect(detail).toBeVisible();
  await expect(first).toHaveAttribute("aria-pressed", "true");
  await expect
    .poll(
      async () => (await page.locator(".inventory-table").boundingBox())!.width,
    )
    .toBeLessThan(listWidth);
  await first.click();
  await expect(detail).not.toBeVisible();
  await expect(first).toHaveAttribute("aria-pressed", "false");
  await first.click();
  await rows.nth(1).getByRole("button").click();
  await expect(rows.nth(1)).toHaveClass(/order-row-active/);
  await expect(rows.first()).not.toHaveClass(/order-row-active/);
  const search = page.getByLabel("Cerca prodotto, ricambio, marca o modello", {
    exact: true,
  });
  await search.fill("NavPhone");
  await expect(detail).not.toBeVisible();
  await first.click();
  await page
    .locator(".inventory-filters")
    .getByRole("button", { name: "Categoria", exact: true })
    .click();
  await page.getByRole("option", { name: "Display", exact: true }).click();
  await expect(detail).not.toBeVisible();
  await first.click();
  const pagination = page.getByRole("navigation", { name: "Pagine prodotti" });
  await pagination.getByRole("button", { name: "Successiva" }).click();
  await expect(detail).not.toBeVisible();
  await pagination.getByRole("button", { name: "Precedente" }).click();
  await expect(detail).not.toBeVisible();
  await first.click();
  await page
    .getByRole("button", { name: "Prodotti e accessori retail", exact: true })
    .click();
  await expect(detail).not.toBeVisible();
  await first.click();
  await expect(detail).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await detail.getByRole("button", { name: "Chiudi", exact: true }).click();
  await expect(detail).not.toBeVisible();
});

test("inventory blank clicks confirm unsaved edits while detail controls and dialogs keep selection", async ({
  page,
}) => {
  await page.goto("/inventory");
  await page
    .getByLabel("Cerca prodotto, ricambio, marca o modello", { exact: true })
    .fill(prefix + " 01");
  await expect(page.locator("[data-inventory-list]")).toHaveAttribute(
    "aria-busy",
    "false",
  );
  const button = page.locator(".inventory-table tbody tr").getByRole("button");
  await button.click();
  const detail = page.locator(".inventory-detail");
  const name = detail.getByLabel("Prodotto", { exact: true });
  const stock = detail.getByRole("spinbutton", {
    name: "Disponibilità",
    exact: true,
  });
  await name.fill(prefix + " unsaved");
  await stock.fill("29");
  await detail.getByLabel("Costo", { exact: true }).fill("99.00");
  await detail
    .getByRole("heading", { name: "Modifica dettagli prodotto", exact: true })
    .click();
  await expect(detail).toBeVisible();
  await page.getByRole("heading", { name: "Magazzino", exact: true }).click();
  const confirm = page.getByRole("dialog", {
    name: "Modifiche non salvate",
    exact: true,
  });
  await confirm
    .getByRole("button", { name: "Continua a modificare", exact: true })
    .click();
  await expect(stock).toHaveValue("29");
  await detail
    .getByRole("button", {
      name: "Modifica dispositivi compatibili",
      exact: true,
    })
    .click();
  await confirm
    .getByRole("button", { name: "Scarta le modifiche ed esci", exact: true })
    .click();
  const compatibility = page.getByRole("dialog", {
    name: "Modifica dispositivi compatibili",
    exact: true,
  });
  await compatibility
    .getByRole("button", { name: "Chiudi", exact: true })
    .click();
  await expect(name).toHaveValue(prefix + " 01");
  await expect(stock).toHaveValue("8");
  await expect(detail.getByLabel("Costo", { exact: true })).toHaveValue(
    "10.00",
  );
  await name.fill(prefix + " cancel again");
  await button.click();
  await confirm
    .getByRole("button", { name: "Scarta le modifiche ed esci", exact: true })
    .click();
  await expect(detail).not.toBeVisible();
  await button.click();
  await expect(name).toHaveValue(prefix + " 01");
  const db = new PrismaClient();
  try {
    const saved = await db.product.findFirstOrThrow({
      where: { name: prefix + " 01" },
    });
    expect(saved.stockQuantity).toBe(8);
    expect(saved.costPrice.toString()).toBe("10");
  } finally {
    await db.$disconnect();
  }
});

test("inventory drawer animates table width in both directions and respects reduced motion", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/inventory");
  async function measureTransition() {
    return page.evaluate(async () => {
      const content = document.querySelector<HTMLElement>(
        "[data-inventory-content]",
      )!;
      const table =
        document.querySelector<HTMLTableElement>(".inventory-table")!;
      const button = table.querySelector<HTMLButtonElement>("tbody button")!;
      const before = table.getBoundingClientRect().width;
      button.click();
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      );
      const animation = content
        .getAnimations()
        .find(
          (item) =>
            item instanceof CSSTransition &&
            item.transitionProperty === "grid-template-columns",
        );
      if (!animation) throw new Error("Expected a grid width transition");
      animation.pause();
      animation.currentTime = 110;
      const middle = table.getBoundingClientRect().width;
      animation.finish();
      const after = table.getBoundingClientRect().width;
      return { before, middle, after };
    });
  }
  const opening = await measureTransition();
  expect(opening.middle).toBeLessThan(opening.before);
  expect(opening.middle).toBeGreaterThan(opening.after);
  const closing = await measureTransition();
  expect(closing.middle).toBeGreaterThan(closing.before);
  expect(closing.middle).toBeLessThan(closing.after);
  const detail = page.locator(".inventory-detail");
  await expect(detail).not.toBeVisible();
  await expect(detail.locator("..")).toHaveAttribute("inert", "");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(page.locator("[data-inventory-content]")).toHaveCSS(
    "transition-duration",
    "0s",
  );
  await page
    .locator(".inventory-table tbody tr")
    .first()
    .getByRole("button")
    .click();
  await expect(detail).toBeVisible();
  await page.getByRole("heading", { name: "Magazzino", exact: true }).click();
  await expect(detail).not.toBeVisible();
});
