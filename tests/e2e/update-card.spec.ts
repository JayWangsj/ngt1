import { expect, test } from "./fixtures";

for (const state of [
  { status: "queued", stage: "starting", error: false },
  { status: "rolling-back", stage: "rolling-back", error: false },
  {
    status: "failed",
    stage: "installing",
    recoveryStatus: "failed",
    error: true,
  },
  {
    status: "failed",
    stage: "installing",
    recoveryStatus: "succeeded",
    error: true,
  },
  { status: "interrupted", stage: "installing", error: true },
]) {
  test(`compact card keeps ${state.status}/${state.recoveryStatus || state.stage} concise`, async ({
    page,
  }) => {
    await page.route("**/api/system-update/auth", (route) =>
      route.fulfill({ json: { status: "idle" } }),
    );
    await page.route("**/api/system-update/status", (route) =>
      route.fulfill({
        json: {
          ...state,
          currentVersion: "2.0.27",
          updatedAt: new Date().toISOString(),
        },
      }),
    );
    await page.route("**/api/system-update", (route) =>
      route.fulfill({
        json: {
          installed: true,
          currentVersion: "2.0.27",
          authRequired: false,
          updateAvailable: false,
        },
      }),
    );
    await page.goto("/settings/system-update");
    const card = page.getByRole("dialog");
    await expect(card).toBeVisible();
    await expect(card).not.toHaveAttribute("aria-modal", "true");
    await expect(card.getByRole("alert")).toHaveCount(state.error ? 1 : 0);
    if (state.error)
      await expect(
        card.getByRole("button", {
          name: /Esporta rapporto diagnostico|导出诊断报告/,
        }),
      ).toBeVisible();
    else
      await expect(card.getByRole("progressbar")).not.toHaveAttribute(
        "aria-valuenow",
      );
  });
}

test("disconnection preserves last confirmed stage without pretending live progress", async ({
  page,
}) => {
  let disconnected = false;
  await page.route("**/api/system-update/auth", (route) =>
    route.fulfill({ status: 503, json: { error: "offline" } }),
  );
  await page.route("**/api/system-update/status", (route) =>
    route.fulfill(
      disconnected
        ? { status: 503, json: { error: "offline" } }
        : {
            json: {
              status: "running",
              stage: "downloading",
              currentVersion: "2.0.27",
              executorAlive: true,
              bytesDownloaded: 25,
              totalBytes: 100,
              progressKnown: true,
              updatedAt: new Date().toISOString(),
            },
          },
    ),
  );
  await page.route("**/api/system-update", (route) =>
    route.fulfill({
      json: {
        installed: true,
        currentVersion: "2.0.27",
        updateAvailable: false,
        authRequired: false,
      },
    }),
  );
  await page.goto("/settings/system-update");
  const card = page.getByRole("dialog");
  await expect(card.getByRole("progressbar")).toHaveAttribute(
    "aria-valuenow",
    "25",
  );
  await expect(card).not.toContainText("autorizzazione");
  disconnected = true;
  await expect(card).toContainText("Riconnessione", { timeout: 10000 });
  await expect(card).toContainText("Ultima fase confermata");
  await expect(card).toContainText("25%");
  await expect(card.getByRole("progressbar")).not.toHaveAttribute(
    "aria-valuenow",
  );
});

test("version entry stays anchored and starts a single update on one click", async ({
  page,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem("ngt-auto-update-check", "false"),
  );
  let posts = 0;
  let running = false;
  const updateId = "12345678-1234-4234-8234-123456789abc";
  await page.route("**/api/system-update/auth", (route) =>
    route.fulfill({ json: { status: "idle" } }),
  );
  await page.route("**/api/system-update/status", (route) =>
    route.fulfill({
      json: running
        ? {
            status: "running",
            stage: "downloading",
            updateId,
            targetVersion: "2.0.28",
            currentVersion: "2.0.27",
            bytesDownloaded: 25,
            totalBytes: 100,
            progressKnown: true,
            updatedAt: new Date().toISOString(),
          }
        : { status: "idle", currentVersion: "2.0.27" },
    }),
  );
  await page.route("**/api/system-update", (route) => {
    if (route.request().method() === "POST") {
      posts++;
      running = true;
      return route.fulfill({
        status: 202,
        json: {
          status: "running",
          stage: "downloading",
          updateId,
          targetVersion: "2.0.28",
          bytesDownloaded: 25,
          totalBytes: 100,
          progressKnown: true,
          updatedAt: new Date().toISOString(),
        },
      });
    }
    return route.fulfill({
      json: {
        installed: true,
        currentVersion: "2.0.27",
        latestVersion: "2.0.28",
        updateAvailable: true,
        authRequired: false,
        releaseNotes: "INTERNAL BUILD ID SHOULD NOT APPEAR",
      },
    });
  });
  await page.goto("/settings");
  await page.locator(".sidebar-update-entry").click();
  const card = page.getByRole("dialog");
  await expect(card).toBeVisible();
  await expect(card).not.toHaveAttribute("aria-modal", "true");
  await expect(card).not.toContainText("INTERNAL BUILD ID");
  await expect(
    card.getByRole("button", { name: /Aggiorna ora|现在更新/ }),
  ).toBeVisible();
  expect((await card.boundingBox())!.width).toBeLessThanOrEqual(361);
  await card.getByRole("button", { name: /Aggiorna ora|现在更新/ }).click();
  await expect(card.getByRole("progressbar")).toHaveAttribute(
    "aria-valuenow",
    "25",
  );
  expect(posts).toBe(1);
  await expect(
    page.locator(".sidebar-update-icon circle").last(),
  ).toHaveAttribute("stroke-dasharray", "25 100");
  await expect(page.locator(".update-confirmation-step")).toHaveCount(0);
  await page.screenshot({
    path: ".local/update-card-running.png",
    fullPage: false,
  });
  await page.keyboard.press("Escape");
  await expect(card).toHaveCount(0);
  await page.locator(".sidebar-update-entry").click();
  await expect(page.getByRole("progressbar")).toHaveAttribute(
    "aria-valuenow",
    "25",
  );
  expect(posts).toBe(1);
});

test("compact update card fits a small screen and closes without locking the page", async ({
  page,
}) => {
  await page.setViewportSize({ width: 640, height: 480 });
  await page.route("**/api/system-update/auth", (route) =>
    route.fulfill({ json: { status: "idle" } }),
  );
  await page.route("**/api/system-update/status", (route) =>
    route.fulfill({ json: { status: "idle", currentVersion: "2.0.27" } }),
  );
  await page.route("**/api/system-update", (route) =>
    route.fulfill({
      json: {
        installed: true,
        currentVersion: "2.0.27",
        authRequired: false,
        updateAvailable: false,
      },
    }),
  );
  await page.goto("/settings/system-update");
  const card = page.getByRole("dialog");
  await expect(card).toBeVisible();
  const box = (await card.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(640);
  expect(box.y + box.height).toBeLessThanOrEqual(480);
  expect(await page.evaluate(() => document.body.style.overflow)).not.toBe(
    "hidden",
  );
  await page.keyboard.press("Escape");
  await expect(card).toHaveCount(0);
  await expect(page.locator(".sidebar-update-entry")).toBeFocused();
});
