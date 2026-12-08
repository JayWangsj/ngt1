import { seedTestDatabase } from "../../scripts/seed-test";
import { db } from "../../src/lib/db";
import { expect, test } from "./fixtures";

test.beforeEach(async ({ page }) => {
  await seedTestDatabase();
  await page.setViewportSize({ width: 1600, height: 1000 });
  for (const [index, name] of [
    "Alessandro",
    "ale",
    "Émile",
    "陈先生",
    "9 Marco",
  ].entries())
    await db.customer.create({ data: { name, phone: `333555550${index}` } });
});

test.afterAll(async () => {
  await db.$disconnect();
});

test("initial groups use all local customers, search globally and preserve filters through URLs and history", async ({
  page,
}) => {
  let reads = 0;
  page.on("request", (request) => {
    if (/\/api\/customers\/[^/]+\/detail/.test(request.url())) reads++;
  });
  await page.goto("/customers?initial=A");
  const nav = page.getByRole("navigation", { name: "Iniziale cliente" });
  await expect(nav).toHaveCSS("width", "150px");
  const rows = page.locator(".customer-table tbody tr");
  await expect(nav.getByRole("button")).toHaveText([
    "Tutti i clienti (6)",
    "A (2)",
    "C (1)",
    "E (1)",
    "Altri (2)",
  ]);
  await expect(nav.locator("svg")).toHaveCount(0);
  await expect(rows).toHaveCount(2);
  expect(reads).toBe(0);
  await nav.getByRole("button", { name: "E (1)", exact: true }).click();
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("Émile");
  await nav.getByRole("button", { name: "Altri (2)", exact: true }).click();
  await expect(rows).toHaveCount(2);
  await expect(page).toHaveURL(/initial=other$/);
  await nav.getByRole("button", { name: "A (2)", exact: true }).click();
  const search = page.getByRole("searchbox");
  for (const value of ["Cliente", "+393331234567", "iPhone 13"]) {
    await search.fill(value);
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText("Cliente Playwright");
    await expect(
      nav.getByRole("button", { name: "Tutti i clienti (6)", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
  }
  await page.reload();
  await expect(search).toHaveValue("iPhone 13");
  await page
    .getByRole("button", { name: "Cancella ricerca", exact: true })
    .click();
  await expect(rows).toHaveCount(2);
  await expect(
    nav.getByRole("button", { name: "A (2)", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await search.fill("Cliente");
  await nav.getByRole("button", { name: "E (1)", exact: true }).click();
  await expect(search).toHaveValue("");
  const link = page.getByRole("link", { name: "Émile", exact: true });
  const href = await link.getAttribute("href");
  expect(href).toMatch(/\?initial=E$/);
  await page.goto(href!);
  await page.getByRole("link", { name: /Torna ai clienti/ }).click();
  await expect(page).toHaveURL(/\/customers\?initial=E$/);
  await link.click();
  const detail = page.locator(".customer-detail");
  await detail.getByRole("link", { name: "Vedi tutte", exact: true }).click();
  await expect(page).toHaveURL(/initial=E&view=history$/);
  const modal = page.getByRole("dialog", {
    name: "Storico schede di servizio",
    exact: true,
  });
  await modal.getByRole("button", { name: "Chiudi", exact: true }).click();
  await expect(page).toHaveURL(/\/customers\?initial=E$/);
  await expect(detail.locator('input[name="name"]')).toHaveValue("Émile");
});

test("group changes guard drafts, same group is inert, renamed empty groups remain and batch scope resets", async ({
  page,
}) => {
  await page.goto("/customers?initial=E");
  const nav = page.getByRole("navigation", { name: "Iniziale cliente" });
  await page.getByRole("link", { name: "Émile", exact: true }).click();
  const detail = page.locator(".customer-detail");
  const input = detail.locator('input[name="name"]');
  await input.fill("Zed");
  await nav.getByRole("button", { name: "E (1)", exact: true }).click();
  const confirmation = page.getByRole("dialog", {
    name: "Modifiche non salvate",
  });
  await expect(confirmation).not.toBeVisible();
  await expect(input).toHaveValue("Zed");
  await nav.getByRole("button", { name: "A (2)", exact: true }).click();
  await confirmation
    .getByRole("button", { name: "Continua a modificare", exact: true })
    .click();
  await expect(page).toHaveURL(/initial=E$/);
  await detail.getByRole("button", { name: "Salva", exact: true }).click();
  await expect(
    nav.getByRole("button", { name: "E (0)", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(
    nav.getByRole("button", { name: "Z (1)", exact: true }),
  ).toBeVisible();
  await expect(input).toHaveValue("Zed");
  await expect(
    page.getByRole("status").filter({ hasText: /più incluso/ }),
  ).toBeVisible();
  await detail.getByRole("button", { name: "Chiudi", exact: true }).click();
  await nav.getByRole("button", { name: "A (2)", exact: true }).click();
  await page
    .getByRole("button", { name: "Gestisci selezione", exact: true })
    .click();
  await page
    .getByRole("checkbox", { name: "Seleziona tutti", exact: true })
    .check();
  await expect(page.getByRole("checkbox", { checked: true })).toHaveCount(3);
  await nav.getByRole("button", { name: "C (1)", exact: true }).click();
  await expect(page.getByRole("checkbox", { checked: true })).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: /Elimina clienti selezionati/ }),
  ).toBeDisabled();
});

test("row focus and hover animate the name, history reuses link effects and long controls preserve input bounds", async ({
  page,
}) => {
  await page.goto("/customers");
  const link = page.getByRole("link", {
    name: "Cliente Playwright",
    exact: true,
  });
  const row = link.locator("xpath=ancestor::tr");
  const underline = () =>
    link
      .locator("span")
      .evaluate((el) => getComputedStyle(el, "::after").transform);
  for (const cell of await row.locator("td").all()) {
    await cell.hover();
    await expect(link.locator("svg")).toHaveCSS(
      "transform",
      "matrix(1, 0, 0, 1, 4, 0)",
    );
    await expect.poll(underline).toBe("matrix(1, 0, 0, 1, 0, 0)");
  }
  await page.locator("h1").hover();
  await row.getByRole("button", { name: /^Copia telefono / }).focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(link.locator("svg")).toHaveCSS(
    "transform",
    "matrix(1, 0, 0, 1, 4, 0)",
  );
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(link.locator("svg")).toHaveCSS("transition-duration", "0s");
  await page.evaluate(() => {
    document.documentElement.dataset.motion = "always";
  });
  await expect(link.locator("svg")).not.toHaveCSS("transition-duration", "0s");
  await page.evaluate(() => {
    delete document.documentElement.dataset.motion;
  });
  await link.click();
  const detail = page.locator(".customer-detail");
  await expect(detail).toHaveCSS("width", "480px");
  const phone = detail.getByRole("button", {
    name: "Aggiungi telefono",
    exact: true,
  });
  const device = detail.getByRole("button", {
    name: "Aggiungi dispositivo",
    exact: true,
  });
  for (const button of [phone, device]) {
    const color = await button.evaluate(
      (el) => getComputedStyle(el).borderTopColor,
    );
    await button.hover();
    await expect(button).toHaveCSS("background-color", "rgb(255, 248, 217)");
    await expect(button).toHaveCSS("border-top-color", color);
    await expect(button).toHaveCSS("border-top-style", "dashed");
    await expect(button).toHaveCSS("height", "44px");
  }
  expect((await device.boundingBox())!.y).toBeGreaterThan(
    (await detail.locator(".customer-device-row").boundingBox())!.y,
  );
  await phone.click();
  await detail.getByLabel("Telefono 2", { exact: true }).fill("3331111122");
  await phone.click();
  await expect(phone).toBeDisabled();
  for (const input of await detail.locator("input").all()) {
    await input.focus();
    const bounds = await input.evaluate((el) => {
      const body = el.closest("form")!.parentElement!;
      const field = el.getBoundingClientRect(),
        container = body.getBoundingClientRect();
      return {
        left: field.left - container.left,
        right: container.right - field.right,
        overflow: body.scrollWidth - body.clientWidth,
        scrollLeft: body.scrollLeft,
      };
    });
    expect(bounds.left).toBeGreaterThanOrEqual(4);
    expect(bounds.right).toBeGreaterThanOrEqual(4);
    expect(bounds.overflow).toBe(0);
    expect(bounds.scrollLeft).toBe(0);
  }
  const history = detail.getByRole("link", { name: "Vedi tutte", exact: true });
  await history.hover();
  await expect(history.locator("svg")).toHaveCSS(
    "transform",
    "matrix(1, 0, 0, 1, 4, 0)",
  );
  await expect
    .poll(() =>
      history
        .locator("span")
        .evaluate((el) => getComputedStyle(el, "::after").transform),
    )
    .toBe("matrix(1, 0, 0, 1, 0, 0)");
  await page.locator("h1").hover();
  await history.focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(history.locator("svg")).toHaveCSS(
    "transform",
    "matrix(1, 0, 0, 1, 4, 0)",
  );
  const historyBounds = await history
    .locator("span, svg")
    .evaluateAll((elements) =>
      elements.map((element) => {
        const rect = element.getBoundingClientRect();
        return { top: rect.top, bottom: rect.bottom };
      }),
    );
  expect(historyBounds[1].top).toBeLessThan(historyBounds[0].bottom);
  expect(historyBounds[1].bottom).toBeGreaterThan(historyBounds[0].top);
  await detail.getByRole("button", { name: "Annulla", exact: true }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  const select = page.getByRole("button", {
    name: "Iniziale cliente",
    exact: true,
  });
  await select.click();
  await page.getByRole("option", { name: "Altri (2)", exact: true }).click();
  await expect(page).toHaveURL(/initial=other$/);
  await expect(page.locator(".customer-table tbody tr")).toHaveCount(2);
});
