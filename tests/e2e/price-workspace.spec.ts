import { seedTestDatabase } from "../../scripts/seed-test";
import { db } from "../../src/lib/db";
import { expect, test, type Page } from "./fixtures";

test.beforeEach(async () => {
  await seedTestDatabase();
});
test.afterAll(async () => {
  await db.$disconnect();
});

async function openScreen(page: Page) {
  await page.goto("/prices");
  await page.getByLabel("Cerca", { exact: true }).fill("iPhone 13");
  await page
    .locator(".price-rule-row")
    .filter({ has: page.getByText("sostituzione display", { exact: true }) })
    .getByRole("button")
    .click();
  return page.locator(".price-detail");
}

test("quote details protect drafts, reject invalid and duplicate edits, and preserve a renamed search result", async ({
  page,
}) => {
  const detail = await openScreen(page);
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
  const price = detail.getByLabel("Prezzo base (€)", { exact: true });
  const project = detail.getByLabel("Intervento", { exact: true });
  await price.fill("invalid");
  await detail.getByRole("button", { name: "Chiudi", exact: true }).click();
  const confirm = page.getByRole("dialog", { name: "Modifiche non salvate" });
  await confirm
    .getByRole("button", { name: "Salva ed esci", exact: true })
    .click();
  await expect(confirm).not.toBeVisible();
  await expect(detail.getByRole("alert")).toBeVisible();
  await expect(price).toHaveValue("invalid");
  await price.fill("87.50");
  await project.fill("sostituzione display retirement fixture");
  await detail.getByRole("button", { name: "Salva", exact: true }).click();
  await expect(detail.getByRole("alert")).toBeVisible();
  await project.fill("Nuovo nome preventivo");
  await page.locator('.sidebar a[href="/orders"]').click();
  await confirm
    .getByRole("button", { name: "Continua a modificare", exact: true })
    .click();
  await expect(page).toHaveURL(/prices$/);
  await detail.getByRole("button", { name: "Salva", exact: true }).click();
  await expect(
    detail.getByRole("button", { name: "Salva", exact: true }),
  ).toBeDisabled();
  await expect(page.getByLabel("Cerca", { exact: true })).toHaveValue(
    "iPhone 13",
  );
  await detail.getByRole("button", { name: "Chiudi", exact: true }).click();
  await page.getByLabel("Cerca", { exact: true }).fill("Nuovo nome preventivo");
  await page.locator(".price-rule-row").getByRole("button").click();
  await project.fill("Fuori ricerca");
  await detail.getByRole("button", { name: "Salva", exact: true }).click();
  await expect(detail.getByRole("status")).toContainText("non è più incluso");
  await expect(page.locator(".price-rule-row")).toHaveCount(0);
  await expect(project).toHaveValue("Fuori ricerca");
  expect(
    (
      await db.priceRule.findFirstOrThrow({
        where: { project: "Fuori ricerca" },
      })
    ).suggested.toString(),
  ).toBe("87.5");
});

test("quote cancel and failed network saves preserve the saved price without duplicate requests", async ({
  page,
}) => {
  const detail = await openScreen(page);
  const price = detail.getByLabel("Prezzo base (€)", { exact: true });
  const original = await price.inputValue();
  await price.fill("71");
  await detail.getByRole("button", { name: "Annulla", exact: true }).click();
  await page
    .locator(".price-rule-row")
    .filter({ has: page.getByText("sostituzione display", { exact: true }) })
    .getByRole("button")
    .click();
  await expect(price).toHaveValue(original);
  await price.fill("72");
  await price.dispatchEvent("keydown", { key: "Escape", isComposing: true });
  await expect(detail).toBeVisible();
  await expect(
    page.getByRole("dialog", { name: "Modifiche non salvate" }),
  ).toHaveCount(0);
  let writes = 0;
  let finish: (() => void) | undefined;
  const wait = new Promise<void>((resolve) => {
    finish = resolve;
  });
  await page.route("**/prices", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    writes++;
    await wait;
    await route.abort("failed");
  });
  await detail.getByRole("button", { name: "Salva", exact: true }).click();
  await expect(
    detail.getByRole("button", { name: "Annulla", exact: true }),
  ).toBeDisabled();
  await expect(price).toBeDisabled();
  finish!();
  await expect(detail.getByRole("alert")).toBeVisible();
  expect(writes).toBe(1);
  await expect(price).toHaveValue("72");
  await page.unroute("**/prices");
  await detail.getByRole("button", { name: "Salva", exact: true }).click();
  await expect(
    detail.getByRole("button", { name: "Salva", exact: true }),
  ).toBeDisabled();
});

test("quote part actions confirm the base draft and keep default and enabled state in sync", async ({
  page,
}) => {
  const detail = await openScreen(page);
  const price = detail.getByLabel("Prezzo base (€)", { exact: true });
  const card = detail
    .locator(".price-option-card")
    .filter({ hasText: "Display OLED alta qualità" });
  await price.fill("82");
  await card.hover();
  await card
    .getByRole("button", {
      name: "Imposta come opzione predefinita",
      exact: true,
    })
    .click();
  const confirm = page.getByRole("dialog", { name: "Modifiche non salvate" });
  await expect(confirm).toBeVisible();
  await confirm
    .getByRole("button", { name: "Continua a modificare", exact: true })
    .click();
  await expect(price).toHaveValue("82");
  await card.hover();
  await card
    .getByRole("button", {
      name: "Imposta come opzione predefinita",
      exact: true,
    })
    .click();
  await confirm
    .getByRole("button", { name: "Salva ed esci", exact: true })
    .click();
  await expect(
    card.getByRole("button", {
      name: "Opzione predefinita attuale",
      exact: true,
    }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(price).toHaveValue("82");
  await card.getByRole("switch").uncheck();
  await expect(card.getByRole("switch")).not.toBeChecked();
  await card.getByRole("switch").check();
  await expect(card.getByRole("switch")).toBeChecked();
  await expect(detail).toHaveAttribute("aria-busy", "false");
  await price.fill("84");
  await card.getByRole("switch").click();
  await expect(confirm).toBeVisible();
  await confirm
    .getByRole("button", { name: "Continua a modificare", exact: true })
    .click();
  await expect(card.getByRole("switch")).toBeChecked();
  await price.fill("82");
  await expect(
    detail.getByRole("button", { name: "Salva", exact: true }),
  ).toBeDisabled();
});

test("quote option toggles keep surrounding controls visually stable and save silently", async ({
  page,
}) => {
  const detail = await openScreen(page);
  const card = detail
    .locator(".price-option-card")
    .filter({ hasText: "Display OLED alta qualità" });
  const toggle = card.getByRole("switch");
  const controls = page.locator(
    ".price-rule-row button, .price-detail button, .price-detail input:not([type=checkbox]), .price-filters button",
  );
  const appearance = () =>
    controls.evaluateAll((elements) =>
      elements.map((element) => ({
        disabled: element.matches(":disabled"),
        opacity: getComputedStyle(element).opacity,
        background: getComputedStyle(element).backgroundColor,
        color: getComputedStyle(element).color,
      })),
    );
  const before = await appearance();
  let release!: () => void;
  let started!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const received = new Promise<void>((resolve) => {
    started = resolve;
  });
  let writes = 0;
  await page.route("**/prices", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    writes++;
    started();
    await gate;
    await route.continue();
  });
  await toggle.uncheck();
  await received;
  try {
    await expect(detail).toHaveAttribute("aria-busy", "true");
    expect(await appearance()).toEqual(before);
    await page.keyboard.press("Escape");
    await expect(detail).toBeVisible();
    expect(writes).toBe(1);
  } finally {
    release();
  }
  await expect(detail).toHaveAttribute("aria-busy", "false");
  await expect(toggle).not.toBeChecked();
  await expect(page.locator(".message.success")).toHaveCount(0);
  await toggle.check();
  await expect(detail).toHaveAttribute("aria-busy", "false");
  await expect(toggle).toBeChecked();
  await expect(page.locator(".message.success")).toHaveCount(0);
  await page.unroute("**/prices");
  await page.route("**/prices", (route) =>
    route.request().method() === "POST"
      ? route.abort("failed")
      : route.continue(),
  );
  await toggle.uncheck();
  await expect(detail.getByRole("alert")).toBeVisible();
  await expect(toggle).toBeChecked();
  await expect(page.locator(".message.success")).toHaveCount(0);
});

test("quote navigation restores the model after search and supports Chinese narrow drawers", async ({
  page,
  baseURL,
}) => {
  await page
    .context()
    .addCookies([{ name: "ngt-locale", value: "zh", url: baseURL! }]);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto("/prices");
  await page.getByRole("button", { name: "Apple", exact: true }).click();
  await page.getByRole("button", { name: "手机", exact: true }).click();
  await page.getByRole("button", { name: "iPhone 13", exact: true }).click();
  const count = await page.locator(".price-rule-row").count();
  await page.getByRole("searchbox").fill("iPhone 14");
  await expect(page.locator(".price-rule-row")).toHaveCount(1);
  await page.getByRole("searchbox").fill("");
  await expect(page.locator(".price-rule-row")).toHaveCount(count);
  await page.locator(".price-rule-row").first().getByRole("button").click();
  const detail = page.locator(".price-detail");
  await expect(
    detail.getByRole("heading", { name: "报价详情编辑", exact: true }),
  ).toBeVisible();
  await detail.getByLabel("基础报价 (€)", { exact: true }).fill("83");
  await page.setViewportSize({ width: 1024, height: 900 });
  await expect(detail).toHaveAttribute("role", "dialog");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(detail.getByLabel("基础报价 (€)", { exact: true })).toHaveValue(
    "83",
  );
  await page.screenshot({
    path: ".local/quote-workspace-mobile.png",
    fullPage: true,
    animations: "disabled",
  });
  await page.setViewportSize({ width: 1920, height: 1080 });
  await expect(detail).toHaveAttribute("role", "region");
  await expect(page.locator(".sidebar")).toHaveCSS("width", "240px");
  await expect(detail.getByLabel("基础报价 (€)", { exact: true })).toHaveValue(
    "83",
  );
  await page.screenshot({
    path: ".local/quote-workspace-desktop.png",
    fullPage: true,
    animations: "disabled",
  });
  await detail.getByRole("button", { name: "取消", exact: true }).click();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

test("quote option editing survives resizing and Escape closes only the top dialog", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  const detail = await openScreen(page);
  const card = detail
    .locator(".price-option-card")
    .filter({ hasText: "Display OLED alta qualità" });
  await card.hover();
  await card
    .getByRole("button", { name: "Modifica opzione ricambio", exact: true })
    .click();
  const option = page.getByRole("dialog", {
    name: "Modifica opzione ricambio",
    exact: true,
  });
  await option.getByLabel(/Nome opzione/).fill("Opzione in modifica");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(option.getByLabel(/Nome opzione/)).toHaveValue(
    "Opzione in modifica",
  );
  await expect(
    option.getByRole("button", { name: "Annulla", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(option).not.toBeVisible();
  await expect(detail).toBeVisible();
  await expect(detail).toHaveAttribute("role", "dialog");
  await page.keyboard.press("Escape");
  await expect(detail).not.toBeVisible();
  expect(
    await page.evaluate(() => getComputedStyle(document.body).overflow),
  ).not.toBe("hidden");
});

test("quote full editing keeps search for field changes and locates a reassigned device", async ({
  page,
}) => {
  const detail = await openScreen(page);
  await detail
    .getByRole("button", { name: "Modifica completa", exact: true })
    .click();
  const editor = page.getByRole("dialog", {
    name: "Modifica preventivo",
    exact: true,
  });
  await editor.locator('input[name="cost"]').fill("33");
  await editor.locator('input[name="notes"]').fill("Updated note");
  await editor
    .getByRole("button", { name: "Salva ed esci", exact: true })
    .click();
  await expect(editor).not.toBeVisible();
  await expect(page.getByLabel("Cerca", { exact: true })).toHaveValue(
    "iPhone 13",
  );
  await detail
    .getByRole("button", { name: "Modifica completa", exact: true })
    .click();
  await expect(editor.locator('input[name="cost"]')).toHaveValue("33");
  await expect(editor.locator('input[name="notes"]')).toHaveValue(
    "Updated note",
  );
  const model = editor.getByRole("combobox", { name: "Modello", exact: true });
  await model.fill("iPhone 15");
  await model
    .locator("xpath=ancestor::*[contains(@class, 'business-combobox-control')]")
    .locator(".business-select-create")
    .click();
  await editor
    .getByRole("button", { name: "Salva ed esci", exact: true })
    .click();
  await expect(editor).not.toBeVisible();
  await expect(page.getByLabel("Cerca", { exact: true })).toHaveValue("");
  await expect(
    page.getByRole("button", { name: "iPhone 15", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(detail).toContainText("iPhone 15");
  await expect(page.locator(".price-rule-row")).toHaveCount(1);
});

test("quote details toggle on the selected row and close on blank primary clicks", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  const detail = await openScreen(page);
  const row = page
    .locator(".price-rule-row")
    .filter({ has: page.getByText("sostituzione display", { exact: true }) });
  await row.getByRole("button").click();
  await expect(detail).not.toBeVisible();
  await expect(row).not.toHaveClass(/order-row-active/);
  await row.locator("td").last().click();
  await expect(detail).toBeVisible();
  await page.locator("h1").click({ button: "right" });
  await expect(detail).toBeVisible();
  await page.locator("h1").click();
  await expect(detail).not.toBeVisible();
});

test("quote drawer traps focus, ignores inside drags, and protects backdrop drafts", async ({
  page,
}) => {
  const detail = await openScreen(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(detail).toHaveAttribute("aria-modal", "true");
  await expect
    .poll(() => detail.evaluate((element) => element.matches(":modal")))
    .toBe(true);
  const project = detail.getByLabel("Intervento", { exact: true });
  await project.fill("Bozza sul telefono");
  await detail.getByRole("button", { name: "Chiudi", exact: true }).focus();
  await page.keyboard.press("Shift+Tab");
  expect(
    await detail.evaluate((element) =>
      element.contains(document.activeElement),
    ),
  ).toBe(true);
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
  await expect(project).toHaveValue("Bozza sul telefono");
  await page.keyboard.press("Escape");
  await expect(confirm).toBeVisible();
  await confirm
    .getByRole("button", { name: "Scarta le modifiche ed esci", exact: true })
    .click();
  await expect(detail).not.toBeVisible();
  await expect(page.locator("dialog:modal")).toHaveCount(0);
  await expect(
    page
      .locator(".price-rule-row")
      .filter({ has: page.getByText("sostituzione display", { exact: true }) })
      .getByRole("button"),
  ).toBeFocused();
  await expect(page.locator("body")).not.toHaveCSS("overflow", "hidden");
});

test("quote detail shares inventory motion and keeps the latest selection after rapid close", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const detail = await openScreen(page);
  await expect(detail).toHaveCSS("transform", "none");
  const closing = await page.evaluate(async () => {
    const content = document.querySelector<HTMLElement>(
      "[data-workspace-content]",
    )!;
    const list =
      document.querySelector<HTMLTableElement>(".price-rule-table") ??
      document
        .querySelector<HTMLTableElement>(".price-rule-row")!
        .closest("table")!;
    const before = list.getBoundingClientRect().width;
    document
      .querySelector<HTMLButtonElement>(
        ".price-rule-row.order-row-active button",
      )!
      .click();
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
    if (!animation) throw new Error("Expected shared grid transition");
    animation.pause();
    animation.currentTime = 110;
    const middle = list.getBoundingClientRect().width;
    animation.finish();
    return { before, middle, after: list.getBoundingClientRect().width };
  });
  expect(closing.middle).toBeGreaterThan(closing.before);
  expect(closing.middle).toBeLessThan(closing.after);
  await expect(page.locator(".price-rule-row.order-row-active")).toHaveCount(0);
  const rows = page.locator(".price-rule-row");
  await rows.first().getByRole("button").click();
  await detail.getByRole("button", { name: "Chiudi", exact: true }).click();
  await rows.nth(1).getByRole("button").click();
  await expect(rows.nth(1)).toHaveClass(/order-row-active/);
  await expect(detail).toBeVisible();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(detail).toHaveCSS("transition-duration", "0s");
  await page.evaluate(() => {
    document.documentElement.dataset.motion = "always";
  });
  await expect(detail).not.toHaveCSS("transition-duration", "0s");
  await page.evaluate(() => {
    delete document.documentElement.dataset.motion;
  });
  await page.keyboard.press("Escape");
  await expect(detail).not.toBeVisible();
  await expect(detail).toHaveAttribute("inert", "");
});

test("quote cards use the wider detail and the drawer follows available workspace width", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  const detail = await openScreen(page);
  await expect(detail).toHaveCSS("width", "420px");
  const data = detail.locator(".price-option-data").first();
  const columns = () =>
    data.locator(":scope > span").evaluateAll((spans) =>
      spans.map((span) => ({
        x: span.getBoundingClientRect().x,
        y: span.getBoundingClientRect().y,
      })),
    );
  const wide = await columns();
  expect(wide[0].y).toBe(wide[1].y);
  expect(wide[2].y).toBe(wide[3].y);
  expect(wide[3].y).toBe(wide[4].y);
  expect(wide[2].y).toBeGreaterThan(wide[0].y);
  await page.locator("[data-workspace-layout]").evaluate((element) => {
    (element as HTMLElement).style.width = "855px";
  });
  await expect(detail).toHaveAttribute("aria-modal", "true");
  await page.locator("[data-workspace-layout]").evaluate((element) => {
    (element as HTMLElement).style.width = "856px";
  });
  await expect(detail).not.toHaveAttribute("aria-modal", "true");
  for (const width of [1280, 1200, 1024, 390]) {
    await page.locator("[data-workspace-layout]").evaluate((element) => {
      (element as HTMLElement).style.width = "";
    });
    await page.setViewportSize({ width, height: 844 });
    if (width <= 1200)
      await expect(detail).toHaveAttribute("aria-modal", "true");
    await expect
      .poll(async () => (await detail.boundingBox())!.x)
      .toBeGreaterThanOrEqual(12);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  }
  const small = await columns();
  expect(small[2].y).toBe(small[3].y);
  expect(small[4].y).toBeGreaterThan(small[2].y);
  const add = detail.locator(".price-option-add");
  await add.scrollIntoViewIfNeeded();
  await expect(add).toBeInViewport();
  await add.click();
  await expect(
    page.getByRole("dialog", { name: "Nuova opzione ricambio", exact: true }),
  ).toBeVisible();
});
