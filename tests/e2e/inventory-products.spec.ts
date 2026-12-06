import { db } from "../../src/lib/db";
import { seedInventoryProducts } from "../fixtures/inventory-products";
import { expect, test } from "./fixtures";

test.beforeEach(async () => {
  await seedInventoryProducts();
});
test.afterAll(async () => {
  await db.$disconnect();
});

test("inventory ships only twelve product details and does not refetch its initial page", async ({
  page,
}) => {
  const requests: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/inventory/products")) requests.push(r.url());
  });
  const response = await page.goto("/inventory");
  const html = await response!.text();
  expect(new Set(html.match(/inventory-page-\d{5}/g))).toHaveProperty(
    "size",
    12,
  );
  await expect(page.locator(".inventory-table tbody tr")).toHaveCount(12);
  await page.waitForTimeout(500);
  expect(requests).toHaveLength(0);
});

const rows = (page: import("@playwright/test").Page) =>
  page.locator(".inventory-table tbody tr");
const next = (page: import("@playwright/test").Page) =>
  page.getByRole("button", { name: "Successiva", exact: true });
const search = (page: import("@playwright/test").Page) =>
  page.locator(".inventory-filters input").first();
const toolbar = (page: import("@playwright/test").Page) =>
  page.locator(".inventory-batch-controls");

test("inventory paginates 12/12/1 and keeps full navigation and metrics", async ({
  page,
}) => {
  const ids: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/products/ids")) ids.push(r.url());
  });
  await page.goto("/inventory");
  const metrics = await page
    .locator(".inventory-metrics > span")
    .allTextContents();
  await next(page).click();
  await expect(rows(page)).toHaveCount(12);
  await expect(rows(page).first()).toContainText("00012");
  await next(page).click();
  await expect(rows(page)).toHaveCount(1);
  await expect(next(page)).toBeDisabled();
  await page
    .locator(".inventory-main nav")
    .getByRole("button", { name: "Apple", exact: true })
    .click();
  await expect(rows(page)).toHaveCount(12);
  await page
    .locator(".inventory-main nav")
    .getByRole("button", { name: "Telefono", exact: true })
    .click();
  await page
    .locator(".inventory-main nav")
    .getByRole("button", { name: "iPhone 12", exact: true })
    .click();
  await expect(rows(page)).toHaveCount(12);
  await next(page).click();
  await expect(rows(page)).toHaveCount(1);
  expect(
    await page.locator(".inventory-metrics > span").allTextContents(),
  ).toEqual(metrics);
  await search(page).fill("00001");
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page)).toContainText("00001");
  expect(ids).toHaveLength(0);
});

test("inventory confirms unsaved detail changes and cancel discards unblurred inputs", async ({
  page,
}) => {
  await page.goto("/inventory");
  const detail = page.locator(".inventory-detail");
  await rows(page).first().getByRole("button").click();
  await expect(
    detail.getByRole("heading", { name: "Modifica dettagli prodotto" }),
  ).toBeVisible();
  await expect(
    detail.getByRole("button", { name: "Salva prodotto", exact: true }),
  ).toBeDisabled();
  const close = detail.getByRole("button", { name: "Chiudi", exact: true });
  await expect(close).toHaveCSS("border-top-color", "rgba(0, 0, 0, 0)");
  await expect(close).toHaveCSS("width", "40px");
  await close.hover();
  await expect(close).toHaveCSS("background-color", "rgb(255, 240, 238)");
  await expect(close).toHaveCSS("color", "rgb(166, 70, 66)");
  await close.focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(close).toHaveCSS("outline-offset", "3px");
  const stock = detail.getByRole("spinbutton", {
    name: "Disponibilità",
    exact: true,
  });
  await stock.fill("17");
  await page.keyboard.press("Escape");
  const confirm = page.getByRole("dialog", { name: "Modifiche non salvate" });
  await expect(confirm).toBeVisible();
  await confirm
    .getByRole("button", { name: "Continua a modificare", exact: true })
    .click();
  await expect(stock).toHaveValue("17");
  await stock.fill("0");
  await expect(
    detail.getByRole("button", { name: "Salva prodotto", exact: true }),
  ).toBeDisabled();
  await stock.fill("17");
  await rows(page).nth(1).getByRole("button").click();
  await confirm
    .getByRole("button", { name: "Scarta le modifiche ed esci", exact: true })
    .click();
  await expect(detail.getByLabel("Prodotto", { exact: true })).toHaveValue(
    "Paged part 00001",
  );
  await detail.getByLabel("Costo", { exact: true }).fill("9.87");
  await detail.getByRole("button", { name: "Annulla", exact: true }).click();
  await expect(detail).not.toBeVisible();
  await rows(page).nth(1).getByRole("button").click();
  await expect(detail.getByLabel("Costo", { exact: true })).toHaveValue("1.23");
  await detail
    .getByLabel("Prodotto", { exact: true })
    .fill("Saved detail name");
  await detail.getByRole("button", { name: "Chiudi", exact: true }).click();
  await confirm
    .getByRole("button", { name: "Salva ed esci", exact: true })
    .click();
  await expect(detail).not.toBeVisible();
  expect(
    (
      await db.product.findUniqueOrThrow({
        where: { id: "inventory-page-00001" },
      })
    ).name,
  ).toBe("Saved detail name");
  expect(
    (
      await db.product.findUniqueOrThrow({
        where: { id: "inventory-page-00000" },
      })
    ).stockQuantity,
  ).toBe(0);
});

test("inventory saves on the current page and refreshes statistics without resetting the filters", async ({
  page,
}) => {
  await page.goto("/inventory");
  await next(page).click();
  await expect(rows(page).first()).toContainText("00012");
  await rows(page).first().getByRole("button").click();
  const detail = page.locator(".inventory-detail");
  await detail
    .getByRole("spinbutton", { name: "Disponibilità", exact: true })
    .fill("11");
  const refreshed = page.waitForResponse(
    (r) =>
      r.url().includes("/api/inventory/products?") &&
      r.request().method() === "GET",
  );
  await detail
    .getByRole("button", { name: "Salva prodotto", exact: true })
    .click();
  await refreshed;
  await expect(rows(page).first()).toContainText("00012");
  await expect(
    detail.getByRole("spinbutton", { name: "Disponibilità", exact: true }),
  ).toHaveValue("11");
  await expect(page.locator(".inventory-metrics > span").nth(1)).toContainText(
    "171",
  );
  expect(
    (
      await db.product.findUniqueOrThrow({
        where: { id: "inventory-page-00012" },
      })
    ).stockQuantity,
  ).toBe(11);
  await detail.locator(".favorite-toggle").click();
  await detail
    .getByRole("button", { name: "Salva prodotto", exact: true })
    .click();
  await expect(detail).toBeVisible();
  await expect(detail.getByLabel("Prodotto", { exact: true })).toHaveValue(
    "Paged part 00012",
  );
  await expect(rows(page).first()).toContainText("00011");
});

test("inventory retains checked IDs across pages, selects only the current page in the header, and clamps deletion", async ({
  page,
}) => {
  await page.goto("/inventory");
  await toolbar(page)
    .getByRole("button", { name: "Gestisci selezione", exact: true })
    .click();
  await page.locator(".inventory-table thead").getByRole("checkbox").check();
  await expect(toolbar(page).getByRole("status")).toHaveText("12 selezionati");
  await next(page).click();
  await expect(rows(page).first()).toContainText("00012");
  await expect(rows(page).getByRole("checkbox").first()).not.toBeChecked();
  await toolbar(page)
    .getByRole("button", { name: "Seleziona tutti", exact: true })
    .click();
  await expect(toolbar(page).getByRole("status")).toHaveText("25 selezionati");
  await page.locator(".inventory-table thead").getByRole("checkbox").uncheck();
  await expect(toolbar(page).getByRole("status")).toHaveText("13 selezionati");
  await next(page).click();
  await expect(rows(page)).toHaveCount(1);
  await toolbar(page)
    .getByRole("button", { name: "Fine", exact: true })
    .click();
  await toolbar(page)
    .getByRole("button", { name: "Gestisci selezione", exact: true })
    .click();
  await page.locator(".inventory-table thead").getByRole("checkbox").check();
  page.once("dialog", (dialog) => dialog.dismiss());
  await toolbar(page)
    .getByRole("button", { name: "Elimina", exact: true })
    .click();
  expect(await db.product.count({ where: { enabled: true } })).toBe(25);
  page.once("dialog", (dialog) => dialog.accept());
  await toolbar(page)
    .getByRole("button", { name: "Elimina", exact: true })
    .click();
  await expect(rows(page)).toHaveCount(12);
  await expect(rows(page).first()).toContainText("00012");
  await expect(next(page)).toBeDisabled();
  expect(await db.product.count({ where: { enabled: true } })).toBe(24);
});

test("inventory distinguishes loading failures and retries, and ignores late list and metadata responses", async ({
  page,
}) => {
  let fail = true;
  await page.route("**/api/inventory/products?**", async (route) => {
    if (fail) {
      fail = false;
      return route.fulfill({ status: 500, body: "{}" });
    }
    return route.continue();
  });
  await page.goto("/inventory");
  await next(page).click();
  await expect(page.locator(".inventory-main [role=alert]")).toContainText(
    "Connessione",
  );
  await expect(rows(page)).toHaveCount(0);
  await page
    .locator(".inventory-main [role=alert]")
    .getByRole("button", { name: "Riprova", exact: true })
    .click();
  await expect(rows(page).first()).toContainText("00012");
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const captured = new Promise<void>((resolve) => {
    page.route("**/api/inventory/products?**", async (route) => {
      const url = new URL(route.request().url());
      if (url.searchParams.get("query") === "00002") {
        const response = await route.fetch();
        resolve();
        await gate;
        await route.fulfill({ response });
      } else await route.continue();
    });
  });
  await search(page).fill("00002");
  await captured;
  await search(page).fill("00003");
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page)).toContainText("00003");
  release();
  await page.waitForTimeout(100);
  await expect(rows(page)).toContainText("00003");
  let releaseMeta!: () => void;
  const metaGate = new Promise<void>((resolve) => {
    releaseMeta = resolve;
  });
  const metaCaptured = new Promise<void>((resolve) => {
    page.route(
      "**/api/inventory/products/metadata?usage=RETAIL",
      async (route) => {
        const response = await route.fetch();
        resolve();
        await metaGate;
        await route.fulfill({ response });
      },
    );
  });
  await page
    .getByRole("button", { name: "Prodotti e accessori retail", exact: true })
    .click();
  await metaCaptured;
  await page
    .locator(".inventory-main")
    .getByRole("button", { name: "Ricambi", exact: true })
    .first()
    .click();
  await expect(page.locator(".inventory-metrics > span").first()).toContainText(
    "25",
  );
  releaseMeta();
  await page.waitForTimeout(100);
  await expect(page.locator(".inventory-metrics > span").first()).toContainText(
    "25",
  );
  await expect(rows(page)).toHaveCount(12);
});

test("inventory retries full selection without losing checks and cancels late selections on filter change", async ({
  page,
}) => {
  await page.goto("/inventory");
  await toolbar(page)
    .getByRole("button", { name: "Gestisci selezione", exact: true })
    .click();
  await rows(page).getByRole("checkbox").first().check();
  let fail = true;
  await page.route("**/api/inventory/products/ids?**", (route) =>
    fail
      ? ((fail = false), route.fulfill({ status: 500, body: "{}" }))
      : route.continue(),
  );
  await toolbar(page)
    .getByRole("button", { name: "Seleziona tutti", exact: true })
    .click();
  await expect(toolbar(page).getByRole("status")).toHaveText("1 selezionati");
  await page
    .locator(".inventory-main [role=alert]")
    .getByRole("button", { name: "Riprova", exact: true })
    .click();
  await expect(toolbar(page).getByRole("status")).toHaveText("25 selezionati");
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const captured = new Promise<void>((resolve) => {
    page.route("**/api/inventory/products/ids?**", async (route) => {
      const response = await route.fetch();
      resolve();
      await gate;
      await route.fulfill({ response });
    });
  });
  await toolbar(page)
    .getByRole("button", { name: "Seleziona tutti", exact: true })
    .click();
  await captured;
  await search(page).fill("00003");
  await expect(rows(page)).toHaveCount(1);
  release();
  await page.waitForTimeout(100);
  await expect(toolbar(page).getByRole("status")).toHaveText("0 selezionati");
});

test("inventory preserves the existing batch deletion limit and its selection on a failed write", async ({
  page,
}) => {
  await seedInventoryProducts(501);
  await page.goto("/inventory");
  await toolbar(page)
    .getByRole("button", { name: "Gestisci selezione", exact: true })
    .click();
  await toolbar(page)
    .getByRole("button", { name: "Seleziona tutti", exact: true })
    .click();
  await expect(toolbar(page).getByRole("status")).toHaveText("501 selezionati");
  page.once("dialog", (dialog) => dialog.accept());
  await toolbar(page)
    .getByRole("button", { name: "Elimina", exact: true })
    .click();
  await expect(page.locator(".inventory-main [role=alert]")).toBeVisible();
  await expect(toolbar(page).getByRole("status")).toHaveText("501 selezionati");
  expect(await db.product.count({ where: { enabled: true } })).toBe(501);
});

test("inventory respects initial status, empty results and responsive shared layout", async ({
  page,
}) => {
  await page.goto("/inventory?status=OUT_OF_STOCK");
  await expect(rows(page)).toHaveCount(9);
  await expect(page.locator(".inventory-metrics > span").first()).toContainText(
    "25",
  );
  await expect(page.locator(".sidebar")).toHaveCSS("width", "240px");
  await page.screenshot({
    path: ".local/inventory-products-desktop.png",
    fullPage: true,
    animations: "disabled",
  });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(
    await page
      .locator(".inventory-main")
      .evaluate((el) => el.scrollWidth <= el.clientWidth),
  ).toBe(true);
  await rows(page).first().getByRole("button").click();
  await expect(page.locator(".inventory-detail")).toBeVisible();
  await expect(page.locator(".inventory-detail")).toHaveCSS(
    "transform",
    "none",
  );
  const drawer = page.locator("[data-workspace-detail]");
  await expect
    .poll(() => drawer.evaluate((element) => element.matches(":modal")))
    .toBe(true);
  expect((await drawer.boundingBox())!.x).toBeGreaterThanOrEqual(12);
  await page.screenshot({
    path: ".local/inventory-products-mobile.png",
    fullPage: true,
    animations: "disabled",
  });
  await page
    .locator(".inventory-detail")
    .getByRole("button", { name: "Chiudi", exact: true })
    .click();
  await expect(page.locator("dialog:modal")).toHaveCount(0);
  await expect(rows(page).first().getByRole("button")).toBeFocused();
  await search(page).fill("does not exist");
  await expect(rows(page)).toHaveCount(0);
  await expect(page.locator(".inventory-main [role=alert]")).toHaveCount(0);
});

test("inventory keeps unsaved fields on a rejected save and refreshes compatibility navigation after its own save", async ({
  page,
}) => {
  await db.productCompatibility.updateMany({
    where: { productId: "inventory-page-00000" },
    data: { brand: "Unique" },
  });
  await page.goto("/inventory");
  await page
    .locator(".inventory-main nav")
    .getByRole("button", { name: "Unique", exact: true })
    .click();
  await expect(rows(page)).toHaveCount(1);
  await rows(page).getByRole("button").click();
  const detail = page.locator(".inventory-detail");
  await detail
    .getByLabel("Prodotto", { exact: true })
    .fill("Unsaved changed name");
  await detail.getByLabel("Costo", { exact: true }).fill("invalid");
  await detail
    .getByRole("button", { name: "Salva prodotto", exact: true })
    .click();
  await expect(detail.getByRole("alert")).toBeVisible();
  await expect(detail.getByLabel("Prodotto", { exact: true })).toHaveValue(
    "Unsaved changed name",
  );
  expect(
    (
      await db.product.findUniqueOrThrow({
        where: { id: "inventory-page-00000" },
      })
    ).name,
  ).toBe("Paged part 00000");
  // Discard the failed draft before changing compatibility.
  await detail.getByRole("button", { name: "Annulla", exact: true }).click();
  await rows(page).getByRole("button").click();
  await detail
    .getByRole("button", {
      name: "Modifica dispositivi compatibili",
      exact: true,
    })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "Modifica dispositivi compatibili",
  });
  await dialog.locator(".compatibility-device-row").hover();
  await dialog
    .getByRole("button", { name: "Rimuovi Unique iPhone 12", exact: true })
    .click();
  await dialog.getByRole("button", { name: "Salva", exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await expect(rows(page)).toHaveCount(0);
  await expect(
    page
      .locator(".inventory-main nav")
      .getByRole("button", { name: "Unique", exact: true }),
  ).toHaveCount(0);
  expect(
    await db.productCompatibility.count({
      where: { productId: "inventory-page-00000" },
    }),
  ).toBe(0);
});

test("inventory creates a product without resetting the active retail search and retries metadata independently", async ({
  page,
}) => {
  let fail = true;
  await page.route(
    "**/api/inventory/products/metadata?usage=RETAIL",
    (route) =>
      fail
        ? ((fail = false), route.fulfill({ status: 500, body: "{}" }))
        : route.continue(),
  );
  await page.goto("/inventory");
  await page
    .getByRole("button", { name: "Prodotti e accessori retail", exact: true })
    .click();
  const alert = page.locator(".inventory-main [role=alert]");
  await expect(alert).toContainText("Connessione");
  await alert.getByRole("button", { name: "Riprova", exact: true }).click();
  await expect(
    page.locator(".inventory-metrics > span").first().locator("strong"),
  ).toHaveText("0");
  await search(page).fill("New paged");
  await page.getByRole("button", { name: "Nuovo prodotto" }).click();
  const dialog = page.getByRole("dialog");
  await dialog
    .getByLabel("Prodotto", { exact: true })
    .fill("New paged product");
  await dialog
    .getByRole("combobox", { name: "Categoria", exact: true })
    .fill("Ricarica");
  await page
    .locator(".business-select-option-copy")
    .getByText("Ricarica", { exact: true })
    .click();
  await dialog.getByRole("button", { name: "Utilizzo", exact: true }).click();
  await page.getByRole("option", { name: "Vendita", exact: true }).click();
  await dialog.getByLabel("Costo", { exact: true }).fill("2");
  await dialog.getByLabel("Prezzo", { exact: true }).fill("5");
  await dialog.getByLabel("Scorta iniziale", { exact: true }).fill("4");
  await dialog
    .getByRole("button", { name: "Salva prodotto", exact: true })
    .click();
  await expect(dialog).not.toBeVisible();
  await expect(search(page)).toHaveValue("New paged");
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page)).toContainText("New paged product");
  await expect(
    page.getByRole("button", {
      name: "Prodotti e accessori retail",
      exact: true,
    }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(
    page.locator(".inventory-metrics > span").first().locator("strong"),
  ).toHaveText("1");
});

test("inventory protects filters and navigation and keeps a failed save editable", async ({
  page,
}) => {
  await page.goto("/inventory");
  await rows(page).first().getByRole("button").click();
  const detail = page.locator(".inventory-detail");
  await detail.getByLabel("Costo", { exact: true }).fill("invalid");
  await next(page).click();
  const confirm = page.getByRole("dialog", { name: "Modifiche non salvate" });
  await confirm
    .getByRole("button", { name: "Salva ed esci", exact: true })
    .click();
  await expect(confirm).not.toBeVisible();
  await expect(detail.getByRole("alert")).toBeVisible();
  await expect(detail.getByLabel("Costo", { exact: true })).toHaveValue(
    "invalid",
  );
  await expect(rows(page).first()).toContainText("00000");
  await detail.getByLabel("Costo", { exact: true }).fill("2.34");
  await search(page).fill("Paged part 00002");
  await confirm
    .getByRole("button", { name: "Continua a modificare", exact: true })
    .click();
  await expect(search(page)).toHaveValue("");
  await page.locator('.sidebar a[href="/prices"]').click();
  await expect(confirm).toBeVisible();
  await confirm
    .getByRole("button", { name: "Continua a modificare", exact: true })
    .click();
  await expect(page).toHaveURL(/inventory$/);
  await detail.getByRole("button", { name: "Annulla", exact: true }).click();
  await rows(page).first().getByRole("button").click();
  await expect(detail.getByLabel("Costo", { exact: true })).toHaveValue("1.23");
});

test("inventory compatibility keeps its dialog and changes after a failed network write", async ({
  page,
}) => {
  await page.goto("/inventory");
  await rows(page).first().getByRole("button").click();
  const detail = page.locator(".inventory-detail");
  await detail
    .getByRole("button", {
      name: "Modifica dispositivi compatibili",
      exact: true,
    })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "Modifica dispositivi compatibili",
    exact: true,
  });
  await dialog.locator(".compatibility-device-row").hover();
  await dialog
    .getByRole("button", { name: "Rimuovi Apple iPhone 12", exact: true })
    .click();
  await page.route("**/inventory", (route) =>
    route.request().method() === "POST"
      ? route.abort("failed")
      : route.continue(),
  );
  await dialog.getByRole("button", { name: "Salva", exact: true }).click();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await expect(dialog).toBeVisible();
  await expect(dialog.locator(".compatibility-device-row")).toHaveCount(0);
  expect(
    await db.productCompatibility.count({
      where: { productId: "inventory-page-00000" },
    }),
  ).toBe(1);
  await page.unroute("**/inventory");
  await dialog.getByRole("button", { name: "Salva", exact: true }).click();
  await expect(dialog).not.toBeVisible();
  expect(
    await db.productCompatibility.count({
      where: { productId: "inventory-page-00000" },
    }),
  ).toBe(0);
  await expect(detail).toBeVisible();
});

test("inventory keeps its existing table mounted while navigation loads", async ({
  page,
}) => {
  await page.goto("/inventory");
  const table = page.locator(".inventory-table");
  await expect(table).toBeVisible();
  const original = await table.elementHandle();
  const height = (await table.boundingBox())!.height;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let received!: () => void;
  const started = new Promise<void>((resolve) => {
    received = resolve;
  });
  await page.route("**/api/inventory/products?**", async (route) => {
    received();
    await gate;
    await route.continue();
  });
  await page
    .getByRole("navigation", { name: "Marca / tipo dispositivo / modello" })
    .getByRole("button", { name: "Apple", exact: true })
    .click();
  await started;
  try {
    await expect(table).toBeVisible();
    expect(await original!.evaluate((el) => el.isConnected)).toBe(true);
    expect((await table.boundingBox())!.height).toBe(height);
    await expect(page.locator("[data-inventory-list]")).toHaveAttribute(
      "aria-busy",
      "true",
    );
    await expect(table.locator("..")).toHaveAttribute("inert", "");
  } finally {
    release();
  }
  await expect(page.locator("[data-inventory-list]")).toHaveAttribute(
    "aria-busy",
    "false",
  );
  await expect(rows(page)).toHaveCount(12);
  expect(await original!.evaluate((el) => el.isConnected)).toBe(true);
});

test("inventory navigation shares icons and folds without changing the selected scope", async ({
  page,
  baseURL,
}) => {
  await db.productCompatibility.updateMany({
    where: { productId: "inventory-page-00000" },
    data: { brand: "Custom Brand" },
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  const requests: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/inventory/products?")) requests.push(r.url());
  });
  await page.goto("/inventory");
  const nav = page.getByRole("navigation", {
    name: "Marca / tipo dispositivo / modello",
  });
  const root = nav.getByRole("button", {
    name: "Tutti i ricambi",
    exact: true,
  });
  await expect(root).toHaveAttribute("aria-pressed", "true");
  await expect(
    page.getByRole("button", { name: "Ricambi", exact: true }),
  ).toBeVisible();
  await nav.getByRole("button", { name: /^Apple:/ }).click();
  await expect(root).toHaveAttribute("aria-pressed", "true");
  await expect(
    nav
      .getByRole("button", { name: "Apple", exact: true })
      .locator('svg[data-brand-icon="logo"]'),
  ).toBeVisible();
  const custom = nav.getByRole("button", { name: /^Custom Brand:/ });
  const id = await custom.getAttribute("aria-controls");
  expect(id).not.toMatch(/\s/);
  expect(
    await page.evaluate((id) => Boolean(document.getElementById(id!)), id),
  ).toBe(true);
  await root.click();
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  expect(requests).toHaveLength(0);
  await nav.getByRole("button", { name: "Apple", exact: true }).click();
  await expect(page.locator("[data-inventory-list]")).toHaveAttribute(
    "aria-busy",
    "false",
  );
  const count = requests.length;
  await nav.getByRole("button", { name: "Apple", exact: true }).click();
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  expect(requests).toHaveLength(count);
  await page
    .context()
    .addCookies([{ name: "ngt-locale", value: "zh", url: baseURL! }]);
  await page.reload();
  await expect(
    page.getByRole("button", { name: "全部配件", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "维修配件", exact: true }),
  ).toBeVisible();
});
