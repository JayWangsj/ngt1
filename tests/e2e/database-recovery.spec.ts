import { expect, test } from "./fixtures";

for (const width of [1600, 1280]) {
  test(`connection recovery preserves the customer draft and blocks submission without replay at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    let status = "healthy";
    let submissions = 0;
    await page.route("**/api/runtime-health", (route) =>
      route.fulfill({ json: { status } }),
    );
    await page.route("**/api/diagnostics/export", (route) =>
      route.fulfill({ json: { accepted: true } }),
    );
    await page.route("**/api/diagnostics/reports", (route) =>
      route.fulfill({
        json: {
          reportId:
            "NGTManager-diagnostics-20261212T010000Z-00000000-0000-4000-8000-000000000001.txt",
          reportPath:
            "C:\\Users\\Test\\Documents\\NGTManager\\diagnostics\\report.txt",
        },
      }),
    );
    page.on("request", (request) => {
      if (request.headers()["next-action"]) submissions++;
    });
    await page.goto("/customers");
    const sidebarWidth = await page
      .locator(".sidebar")
      .evaluate((element) => element.getBoundingClientRect().width);
    expect(sidebarWidth).toBeLessThan(400);
    await page
      .getByRole("link", { name: "Cliente Playwright", exact: true })
      .click();
    const detail = page.locator(".customer-detail");
    const name = detail.locator('input[name="name"]');
    await name.fill("Bozza da conservare");
    status = "reconnecting";
    await page.evaluate(() =>
      window.dispatchEvent(new Event("ngt:database-check")),
    );
    const banner = page.locator("aside[data-runtime-recovery-action]");
    await expect(banner).toBeVisible();
    await expect(
      detail.getByRole("button", { name: "Salva", exact: true }),
    ).toBeDisabled();
    await expect(name).toHaveValue("Bozza da conservare");
    await name.fill("Bozza ancora modificabile");
    await banner
      .getByRole("button", {
        name: "Esporta rapporto diagnostico",
        exact: true,
      })
      .click();
    const dialog = page.getByRole("dialog", {
      name: "Esporta rapporto diagnostico",
      exact: true,
    });
    await expect(dialog).toBeVisible();
    await expect(
      dialog.getByRole("button", { name: "Apri cartella", exact: true }),
    ).toBeEnabled();
    await page.keyboard.press("Escape");
    await expect(dialog).not.toBeVisible();
    await expect(name).toHaveValue("Bozza ancora modificabile");
    await expect
      .poll(() =>
        page
          .locator(".sidebar")
          .evaluate((element) => element.getBoundingClientRect().width),
      )
      .toBe(sidebarWidth);
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
    );
    await page.screenshot({
      path: `.local/recovery-validation/connection-${width}.png`,
      fullPage: true,
    });
    status = "healthy";
    await banner.getByRole("button", { name: "Riprova", exact: true }).click();
    await expect(banner).not.toBeVisible();
    await expect(name).toHaveValue("Bozza ancora modificabile");
    await expect(
      detail.getByRole("button", { name: "Salva", exact: true }),
    ).toBeEnabled();
    expect(submissions).toBe(0);
  });
}
