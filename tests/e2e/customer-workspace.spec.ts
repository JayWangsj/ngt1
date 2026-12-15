import { seedTestDatabase } from "../../scripts/seed-test";
import { db } from "../../src/lib/db";
import { expect, test } from "./fixtures";

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await seedTestDatabase();
  const device = await db.device.findFirstOrThrow();
  await db.customer.create({
    data: { name: "Seconda cliente", phone: "+393339999988" },
  });
  for (let i = 0; i < 4; i++)
    await db.workOrder.create({
      data: {
        deviceId: device.id,
        code: "E2E-CUSTOMER-" + i,
        fault: "Display",
        createdAt: new Date(2026, 10, 20 + i),
      },
    });
});
test.afterAll(async () => {
  await db.$disconnect();
});

test("large customer lists render progressively while search still covers every customer", async ({
  page,
}) => {
  await db.customer.createMany({
    data: Array.from({ length: 170 }, (_, i) => ({
      name: `Zeta fixture ${String(i).padStart(3, "0")}`,
      phone: `+39335${String(i).padStart(7, "0")}`,
    })),
  });
  await page.goto("/customers");
  await expect(page.locator("tr[data-customer]")).toHaveCount(150);
  const search = page.locator('input[type="search"]');
  await search.fill("Zeta fixture 169");
  await expect(page.locator("tr[data-customer]")).toHaveCount(1);
  await expect(
    page.getByRole("link", { name: "Zeta fixture 169" }),
  ).toBeVisible();
  await search.fill("");
  await expect(page.locator("tr[data-customer]")).toHaveCount(150);
  await page
    .getByRole("button", { name: "Mostra altri clienti" })
    .evaluate((button: HTMLButtonElement) => button.click());
  await expect(
    page.getByRole("link", { name: "Zeta fixture 169" }),
  ).toBeAttached();
});

test("customer phones copy without selecting rows and compact details keep one scroll owner", async ({
  page,
}) => {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/customers");
  const phone = page.getByRole("button", { name: /Copia telefono/ }).first();
  const text = await phone.innerText();
  await phone.click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(text);
  await expect(
    page
      .getByRole("status", { name: "" })
      .filter({ hasText: "Copiato" })
      .first(),
  ).toBeVisible();
  await expect(page.locator(".customer-detail")).not.toBeVisible();
  await phone.focus();
  await page.keyboard.press("Enter");
  await page
    .getByRole("link", { name: "Cliente Playwright", exact: true })
    .click();
  const detail = page.locator(".customer-detail");
  for (const name of ["Aggiungi telefono", "Aggiungi dispositivo"]) {
    const button = detail.getByRole("button", { name, exact: true });
    await expect(button).toHaveCSS("min-height", "44px");
  }
  await detail.locator('input[name="name"]').fill("Bozza conservata");
  await page.setViewportSize({ width: 1024, height: 600 });
  await expect(detail.locator('input[name="name"]')).toHaveValue(
    "Bozza conservata",
  );
  const owners = await detail.evaluate((element) => {
    const body = element.querySelector("#customer-base-form")!.parentElement!;
    return {
      body: getComputedStyle(body).overflowY,
      outer: getComputedStyle(element.parentElement!).overflowY,
    };
  });
  expect(owners).toEqual({ body: "auto", outer: "hidden" });
  await detail.getByRole("button", { name: "Annulla", exact: true }).click();
  await page.evaluate(() =>
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async () => {
          throw new Error("denied");
        },
      },
    }),
  );
  await phone.click();
  await expect(
    page.getByText(
      "Copia non riuscita. Seleziona il numero e copialo manualmente.",
    ),
  ).toBeVisible();
});

test("customer device forms omit IMEI without clearing existing serial data", async ({
  page,
}) => {
  const customer = await db.customer.findFirstOrThrow();
  const device = await db.device.findFirstOrThrow({
    where: { customerId: customer.id },
  });
  await db.device.update({
    where: { id: device.id },
    data: { imei: "123456789012345" },
  });
  await page.goto(`/customers/${customer.id}`);
  await expect(page.locator(".customer-device-list")).not.toContainText("IMEI");
  const row = page.locator(".customer-device-row").first();
  await row.hover();
  await row
    .getByRole("button", { name: "Modifica dispositivo", exact: true })
    .click();
  const form = row.locator("form");
  await expect(form.locator('input[name="imei"]')).toHaveCount(0);
  const model = form.getByRole("combobox", { name: "Modello", exact: true });
  await model.fill("iPhone 14");
  await page.getByRole("option", { name: "iPhone 14", exact: true }).click();
  await form.getByRole("button", { name: "Salva", exact: true }).click();
  await expect(form).not.toBeVisible();
  expect(
    (await db.device.findUniqueOrThrow({ where: { id: device.id } })).imei,
  ).toBe("123456789012345");
});

test("customer workspace loads only on selection, searches devices, saves and shows three history records", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  let reads = 0;
  page.on("request", (request) => {
    if (/\/api\/customers\/[^/]+\/detail/.test(request.url())) reads++;
  });
  await page.goto("/customers");
  expect(reads).toBe(0);
  const search = page.getByRole("searchbox");
  await search.fill("iPhone 13");
  await expect(page.locator(".customer-table tbody tr")).toHaveCount(1);
  const link = page.getByRole("link", {
    name: "Cliente Playwright",
    exact: true,
  });
  await link.click();
  const detail = page.locator(".customer-detail");
  await expect(detail).toBeVisible();
  await expect(detail).toHaveCSS("width", "480px");
  await expect(detail.locator('input[name="name"]')).toHaveValue(
    "Cliente Playwright",
  );
  expect(reads).toBe(1);
  await expect(detail.locator('a[href^="/orders/"]')).toHaveCount(3);
  await expect(
    detail.getByRole("button", { name: "Salva", exact: true }),
  ).toBeDisabled();
  await detail.locator('input[name="name"]').fill("Nome aggiornato");
  await detail.getByRole("button", { name: "Salva", exact: true }).click();
  await expect(
    page.getByRole("link", { name: "Nome aggiornato", exact: true }),
  ).toBeVisible();
  await expect(
    detail.getByRole("button", { name: "Salva", exact: true }),
  ).toBeDisabled();
  await detail.getByRole("button", { name: "Aggiungi telefono" }).click();
  await detail.locator("input").last().fill("3331111122");
  await detail.getByRole("button", { name: "Salva", exact: true }).click();
  await expect(
    detail.getByRole("button", { name: "Salva", exact: true }),
  ).toBeDisabled();
  await detail.getByRole("link", { name: /Vedi tutte/ }).click();
  const history = page.getByRole("dialog", {
    name: "Storico schede di servizio",
    exact: true,
  });
  await expect(history).toBeVisible();
  await expect(history.locator(".customer-summary")).toHaveCount(0);
  await expect(history.locator(".customer-device-list")).toHaveCount(0);
  await expect(history.locator(".order-list-body tr")).toHaveCount(4);
  const latest = await db.workOrder.findFirstOrThrow({
    orderBy: { createdAt: "desc" },
  });
  await db.workOrder.update({
    where: { id: latest.id },
    data: { status: "READY" },
  });
  let releaseRefresh!: () => void;
  const refreshGate = new Promise<void>((resolve) => {
    releaseRefresh = resolve;
  });
  await page.route("**/api/customers/*/detail", async (route) => {
    const response = await route.fetch();
    await refreshGate;
    await route.fulfill({ response });
  });
  await detail
    .locator("#customer-base-form")
    .evaluate((el) => el.setAttribute("data-preserved", "true"));
  await history.getByRole("button", { name: "Chiudi", exact: true }).click();
  await expect(history).not.toBeVisible();
  await expect(
    detail.locator("#customer-base-form[data-preserved] input[name='name']"),
  ).toHaveValue("Nome aggiornato");
  await expect(detail.getByRole("status")).toHaveCount(0);
  await detail
    .locator('input[name="name"]')
    .fill("Draft during history refresh");
  releaseRefresh();
  await expect(detail.locator('a[href^="/orders/"]').first()).toContainText(
    "Da ritirare",
  );
  await expect(detail.locator('input[name="name"]')).toHaveValue(
    "Draft during history refresh",
  );
});

test("customer workspace protects drafts on close, switch, search and device editing", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto("/customers");
  const first = page.getByRole("link", {
    name: "Cliente Playwright",
    exact: true,
  });
  await first.click();
  const detail = page.locator(".customer-detail");
  const name = detail.locator('input[name="name"]');
  await name.fill("Bozza");
  await first.click();
  const confirm = page.getByRole("dialog", { name: "Modifiche non salvate" });
  await confirm
    .getByRole("button", { name: "Continua a modificare", exact: true })
    .click();
  await expect(name).toHaveValue("Bozza");
  await page
    .getByRole("link", { name: "Seconda cliente", exact: true })
    .click();
  await confirm
    .getByRole("button", { name: "Scarta le modifiche ed esci", exact: true })
    .click();
  await expect(name).toHaveValue("Seconda cliente");
  await name.fill("Seconda modificata");
  await detail.getByRole("button", { name: "Chiudi", exact: true }).click();
  await confirm
    .getByRole("button", { name: "Salva ed esci", exact: true })
    .click();
  await expect(detail).not.toBeVisible();
  await expect(
    page.getByRole("link", { name: "Seconda modificata", exact: true }),
  ).toBeFocused();
  await first.click();
  await name.fill("Altro nome");
  await page.getByRole("searchbox").fill("Seconda");
  await confirm
    .getByRole("button", { name: "Continua a modificare", exact: true })
    .click();
  await expect(page.getByRole("searchbox")).toHaveValue("");
  await detail.locator(".customer-device-row").hover();
  await detail
    .getByRole("button", { name: "Modifica dispositivo", exact: true })
    .click();
  await confirm
    .getByRole("button", { name: "Scarta le modifiche ed esci", exact: true })
    .click();
  const device = page.getByRole("dialog", {
    name: "Modifica dispositivo",
    exact: true,
  });
  await expect(device).toBeVisible();
  await expect(device.locator('input[name="imei"]')).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(device).not.toBeVisible();
  await expect(detail).toBeVisible();
  await detail.getByRole("button", { name: "Annulla", exact: true }).click();
  await expect(detail).not.toBeVisible();
});

test("customer detail requests ignore old responses, show retry and cannot reopen after closing", async ({
  page,
}) => {
  await page.goto("/customers");
  const customer = await db.customer.findFirstOrThrow({
    where: { name: "Cliente Playwright" },
  });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(`**/api/customers/${customer.id}/detail`, async (route) => {
    await gate;
    await route.continue().catch(() => {});
  });
  await page
    .getByRole("link", { name: "Cliente Playwright", exact: true })
    .click();
  await page
    .getByRole("link", { name: "Seconda cliente", exact: true })
    .click();
  const detail = page.locator(".customer-detail");
  await expect(detail.locator('input[name="name"]')).toHaveValue(
    "Seconda cliente",
  );
  release();
  await detail.getByRole("button", { name: "Chiudi", exact: true }).click();
  await expect(detail).not.toBeVisible();
  await page.unroute(`**/api/customers/${customer.id}/detail`);
  await page.route("**/api/customers/*/detail", (route) =>
    route.abort("failed"),
  );
  await page
    .getByRole("link", { name: "Cliente Playwright", exact: true })
    .click();
  await expect(detail.getByRole("alert")).toBeVisible();
  await page.unroute("**/api/customers/*/detail");
  await detail.getByRole("button", { name: "Riprova", exact: true }).click();
  await expect(detail.locator('input[name="name"]')).toHaveValue(
    "Cliente Playwright",
  );
});

test("customer workspace keeps failed drafts, blocks repeated saves and preserves a renamed search", async ({
  page,
}) => {
  await page.goto("/customers?q=Cliente");
  await page
    .getByRole("link", { name: "Cliente Playwright", exact: true })
    .click();
  const detail = page.locator(".customer-detail");
  await detail.locator('input[name="phone"]').fill("3339999988");
  await detail.getByRole("button", { name: "Salva", exact: true }).click();
  await expect(detail.getByRole("alert")).toBeVisible();
  await expect(detail.locator('input[name="phone"]')).toHaveValue("3339999988");
  await detail.locator('input[name="phone"]').fill("3331234567");
  await detail.locator('input[name="name"]').fill("Nome fuori ricerca");
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let writes = 0;
  await page.route("**/customers?**", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    writes++;
    await gate;
    await route.abort("failed");
  });
  await detail.getByRole("button", { name: "Salva", exact: true }).click();
  await expect(
    detail.getByRole("button", { name: "Annulla", exact: true }),
  ).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(detail).toBeVisible();
  release();
  await expect(detail.getByRole("alert")).toBeVisible();
  expect(writes).toBe(1);
  await page.unroute("**/customers?**");
  await detail.getByRole("button", { name: "Salva", exact: true }).click();
  await expect(
    detail.getByRole("button", { name: "Salva", exact: true }),
  ).toBeDisabled();
  await expect(page.getByRole("searchbox")).toHaveValue("Cliente");
  await expect(page.locator(".customer-table tbody tr")).toHaveCount(1);
  await expect(
    page.getByRole("status").filter({ hasText: /più incluso/ }),
  ).toBeVisible();
});

test("customer detail read endpoint limits history, omits IMEI and rejects unavailable customers", async ({
  page,
}) => {
  const customer = await db.customer.findFirstOrThrow({
    where: { name: "Cliente Playwright" },
  });
  await page.goto("/customers");
  const result = await page.evaluate(async (id) => {
    const response = await fetch(`/api/customers/${id}/detail`);
    return {
      status: response.status,
      cache: response.headers.get("cache-control"),
      data: await response.json(),
    };
  }, customer.id);
  expect(result.status).toBe(200);
  expect(result.cache).toBe("no-store");
  expect(result.data.orders).toHaveLength(3);
  expect(result.data.orderCount).toBe(4);
  expect(result.data.devices[0]).not.toHaveProperty("imei");
  await db.customer.update({
    where: { id: customer.id },
    data: { deletedAt: new Date() },
  });
  const status = await page.evaluate(
    async (id) => (await fetch(`/api/customers/${id}/detail`)).status,
    customer.id,
  );
  expect(status).toBe(404);
});

test("customer workspace matches desktop proportions and preserves drafts in the shared drawer", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page
    .context()
    .addCookies([
      { name: "ngt-locale", value: "zh", url: "http://127.0.0.1:3277" },
    ]);
  const customer = await db.customer.findFirstOrThrow({
    where: { name: "Cliente Playwright" },
  });
  await db.customer.update({
    where: { id: customer.id },
    data: { name: "Marco Rossi" },
  });
  const names = [
    "Giulia Bianchi",
    "Luca Moretti",
    "Anna Romano",
    "陈先生",
    "Sofia Conti",
    "李女士",
  ];
  for (let i = 0; i < names.length; i++)
    await db.customer.create({
      data: { name: names[i], phone: `33300000${10 + i}` },
    });
  await db.device.create({
    data: {
      customerId: customer.id,
      category: "PHONE",
      brand: "Samsung",
      model: "Galaxy S24",
    },
  });
  await page.goto("/customers");
  await page.getByRole("link", { name: "Marco Rossi", exact: true }).click();
  const detail = page.locator(".customer-detail");
  await expect(detail).toHaveCSS("transform", "none");
  const box = (await detail.boundingBox())!;
  expect(box.width).toBe(480);
  const list = (await page.locator(".customer-table").boundingBox())!;
  expect(Math.round(box.x - (list.x + list.width))).toBe(18);
  expect(
    (await detail
      .getByRole("button", { name: "保存", exact: true })
      .boundingBox())!.y,
  ).toBeLessThan(1000);
  const thirdRecord = detail.locator('a[href^="/orders/"]').last();
  await thirdRecord.scrollIntoViewIfNeeded();
  await expect(thirdRecord).toBeInViewport();
  expect(
    (await thirdRecord.boundingBox())!.y +
      (await thirdRecord.boundingBox())!.height,
  ).toBeLessThan(
    (await detail
      .getByRole("button", { name: "取消", exact: true })
      .boundingBox())!.y,
  );
  await detail.locator("#customer-base-form").evaluate((form) => {
    form.parentElement!.scrollTop = 0;
  });
  await page.screenshot({
    path: ".local/customer-workspace-desktop.png",
    animations: "disabled",
  });
  await detail.locator('input[name="name"]').fill("草稿保留");
  const workspace = page.locator("[data-workspace-layout]");
  const scrollbar = await page.evaluate(
    () => innerWidth - document.documentElement.clientWidth,
  );
  for (const available of [1085, 1086, 1085, 1086]) {
    await workspace.evaluate((element, width) => {
      (element as HTMLElement).style.width = `${width}px`;
    }, available - scrollbar);
    if (available < 1086)
      await expect(detail).toHaveAttribute("aria-modal", "true");
    else await expect(detail).not.toHaveAttribute("aria-modal", "true");
    await expect(detail.locator('input[name="name"]')).toHaveValue("草稿保留");
  }
  await workspace.evaluate((element) => {
    (element as HTMLElement).style.width = "";
  });
  for (const [width, height] of [
    [1920, 1080],
    [1440, 900],
    [1366, 768],
    [1280, 720],
    [1200, 800],
    [1024, 768],
    [390, 844],
  ]) {
    await page.setViewportSize({ width, height });
    await expect(detail.locator('input[name="name"]')).toHaveValue("草稿保留");
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    const save = detail.getByRole("button", { name: "保存", exact: true });
    await expect(save).toBeInViewport();
    if (width <= 1366)
      await expect(detail).toHaveAttribute("aria-modal", "true");
    if (width > 1200) await expect(detail).toHaveCSS("width", "480px");
  }
  await page.keyboard.press("Escape");
  const confirm = page.getByRole("dialog", { name: "尚有未保存的修改" });
  await expect(confirm).toBeVisible();
  await confirm.getByRole("button", { name: "继续编辑", exact: true }).click();
  await expect(detail).toBeVisible();
  await detail.getByRole("button", { name: "取消", exact: true }).click();
  await expect(detail).not.toBeVisible();
  await expect(page.locator("dialog:modal")).toHaveCount(0);
});

test("customer device actions save independently, preserve failures and leave the detail usable", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto("/customers");
  await page
    .getByRole("link", { name: "Cliente Playwright", exact: true })
    .click();
  const detail = page.locator(".customer-detail");
  await detail
    .getByRole("button", { name: "Aggiungi dispositivo", exact: true })
    .click();
  let editor = page.getByRole("dialog", {
    name: "Nuovo dispositivo",
    exact: true,
  });
  await editor.getByRole("button", { name: "Annulla", exact: true }).click();
  const row = detail.locator(".customer-device-row").first();
  await row.hover();
  await row
    .getByRole("button", { name: "Modifica dispositivo", exact: true })
    .click();
  editor = page.getByRole("dialog", {
    name: "Modifica dispositivo",
    exact: true,
  });
  await editor
    .getByRole("combobox", { name: "Modello", exact: true })
    .fill("iPhone 14");
  await page.getByRole("option", { name: "iPhone 14", exact: true }).click();
  await page.route("**/customers", (route) =>
    route.request().method() === "POST"
      ? route.abort("failed")
      : route.continue(),
  );
  await editor.getByRole("button", { name: "Salva", exact: true }).click();
  await expect(editor.getByRole("alert")).toBeVisible();
  await expect(
    editor.getByRole("combobox", { name: "Modello", exact: true }),
  ).toHaveValue("iPhone 14");
  await page.unroute("**/customers");
  await editor.getByRole("button", { name: "Salva", exact: true }).click();
  await expect(editor).not.toBeVisible();
  await expect(row).toContainText("iPhone 14");
  await expect(
    detail.getByRole("button", { name: "Annulla", exact: true }),
  ).toBeEnabled();
  await row.hover();
  await row
    .getByRole("button", { name: "Elimina dispositivo", exact: true })
    .click();
  const remove = page.getByRole("dialog", {
    name: "Eliminare il dispositivo?",
    exact: true,
  });
  await remove
    .getByRole("button", { name: "Elimina dispositivo", exact: true })
    .click();
  await expect(remove).not.toBeVisible();
  await expect(detail.locator(".customer-device-row")).toHaveCount(0);
  await expect(
    detail.getByRole("button", { name: "Annulla", exact: true }),
  ).toBeEnabled();
});

test("customer long content has one scroll area and keeps the last record clear of the footer", async ({
  page,
}) => {
  const customer = await db.customer.findFirstOrThrow({
    where: { name: "Cliente Playwright" },
  });
  for (let i = 0; i < 12; i++)
    await db.device.create({
      data: {
        customerId: customer.id,
        category: "PHONE",
        brand: "Brand with spaces",
        model: "Long device model ".repeat(4) + i,
      },
    });
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto("/customers");
  await page
    .getByRole("link", { name: "Cliente Playwright", exact: true })
    .click();
  const detail = page.locator(".customer-detail");
  await expect(detail.locator(".customer-device-row")).toHaveCount(13);
  await detail
    .getByRole("button", { name: "Aggiungi telefono", exact: true })
    .click();
  await detail.getByLabel("Telefono 2", { exact: true }).fill("3331111122");
  await detail
    .getByRole("button", { name: "Aggiungi telefono", exact: true })
    .click();
  await expect(
    detail.getByRole("button", { name: "Aggiungi telefono", exact: true }),
  ).toBeDisabled();
  const last = detail.locator('a[href^="/orders/"]').last();
  await last.scrollIntoViewIfNeeded();
  const lastBox = (await last.boundingBox())!,
    footer = (await detail
      .getByRole("button", { name: "Annulla", exact: true })
      .boundingBox())!;
  expect(lastBox.y + lastBox.height).toBeLessThanOrEqual(footer.y);
  await expect(
    detail.getByRole("button", { name: "Salva", exact: true }),
  ).toBeInViewport();
  expect(
    await detail.evaluate(
      (element) => element.scrollWidth <= element.clientWidth,
    ),
  ).toBe(true);
});

test("customer rows toggle once and blank primary clicks close while drawer guards remain active", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto("/customers");
  const link = page.getByRole("link", {
    name: "Cliente Playwright",
    exact: true,
  });
  await link.click();
  const detail = page.locator(".customer-detail");
  await expect(detail).toHaveCSS("transform", "none");
  await link.click();
  await expect(detail).not.toBeVisible();
  await link.locator("xpath=ancestor::tr").locator("td").last().click();
  await expect(detail).toBeVisible();
  await page.locator("h1").click({ button: "right" });
  await expect(detail).toBeVisible();
  await page.locator("h1").click();
  await expect(detail).not.toBeVisible();
  await expect(link).toBeFocused();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await link.click();
  await expect(detail).toHaveCSS("transition-duration", "0s");
  await detail.locator('input[name="name"]').fill("Bozza ridimensionata");
  await page.setViewportSize({ width: 1440, height: 900 });
  const resize = page.getByRole("separator");
  await resize.focus();
  await page.keyboard.press("End");
  await expect(detail).toHaveAttribute("aria-modal", "true");
  await expect(detail.locator('input[name="name"]')).toHaveValue(
    "Bozza ridimensionata",
  );
  const box = (await detail.boundingBox())!;
  await page.mouse.move(box.x + 30, box.y + 30);
  await page.mouse.down();
  await page.mouse.move(2, 2);
  await page.mouse.up();
  const confirm = page.getByRole("dialog", { name: "Modifiche non salvate" });
  await expect(confirm).not.toBeVisible();
  await page.mouse.click(2, 2);
  await expect(confirm).toBeVisible();
  await confirm
    .getByRole("button", { name: "Continua a modificare", exact: true })
    .click();
  await detail.getByRole("button", { name: "Annulla", exact: true }).click();
  await expect(detail).not.toBeVisible();
  await page.setViewportSize({ width: 1600, height: 1000 });
  await expect(detail).not.toBeVisible();
});
