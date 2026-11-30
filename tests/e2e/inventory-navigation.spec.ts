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
    await expect(stock).toHaveValue("17");
    await stock.fill("19");
    await stock.press("Enter");
    await expect
      .poll(
        async () =>
          (
            await db.product.findFirstOrThrow({
              where: { name: `${prefix} 01` },
            })
          ).stockQuantity,
      )
      .toBe(19);
    await detail.getByLabel("Costo", { exact: true }).fill("12,50");
    await detail.getByLabel("Costo", { exact: true }).press("Enter");
    await expect
      .poll(async () =>
        (
          await db.product.findFirstOrThrow({ where: { name: `${prefix} 01` } })
        ).costPrice.toString(),
      )
      .toBe("12.5");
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
