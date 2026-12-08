import { seedTestDatabase } from "../../scripts/seed-test";
import { db } from "../../src/lib/db";
import { expect, test, type Page } from "./fixtures";

test.beforeEach(async ({ page }) => {
  await page.context().unroute("**/_next/static/**");
  await seedTestDatabase();
  const device = await db.device.findFirstOrThrow();
  for (let index = 0; index < 5; index++) {
    await db.workOrder.create({
      data: {
        code: `E2E-DASH-${index}`,
        deviceId: device.id,
        fault: "Display",
        status: index === 0 ? "READY" : "REPAIRING",
        createdAt: new Date(`2026-10-03T10:0${index}:00Z`),
      },
    });
  }
  const actor = await db.user.findFirstOrThrow({ where: { role: "OWNER" } });
  const order = await db.workOrder.findFirstOrThrow();
  await db.payment.create({
    data: {
      requestId: "dashboard-layout-receipt",
      orderId: order.id,
      amount: "1280",
      method: "CASH",
      kind: "OTHER",
      actorId: actor.id,
      actorName: actor.name,
      receivedAt: new Date("2026-10-03T10:00:00Z"),
      allocations: { create: [{ source: "REPAIR", amount: "1280" }] },
    },
  });
});

test.afterAll(async () => {
  await db.$disconnect();
});

async function fits(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(() => ({
        x: Math.max(0, document.documentElement.scrollWidth - innerWidth),
        y: Math.max(0, document.documentElement.scrollHeight - innerHeight),
      })),
    )
    .toEqual({ x: 0, y: 0 });
  const escaped = await page
    .locator(
      ".dashboard .metric, .dashboard .revenue-chart-card, .dashboard .revenue-source-card, .dashboard .dashboard-list-row, .dashboard .attention-card, .footer",
    )
    .evaluateAll((elements) =>
      elements
        .filter((element) => {
          const rect = element.getBoundingClientRect();
          return (
            rect.width &&
            rect.height &&
            (rect.top < -1 ||
              rect.left < -1 ||
              rect.bottom > innerHeight + 1 ||
              rect.right > innerWidth + 1 ||
              element.scrollHeight > element.clientHeight + 1 ||
              element.scrollWidth > element.clientWidth + 1)
          );
        })
        .map((element) => element.className),
    );
  expect(escaped).toEqual([]);
}

test("desktop dashboard keeps all sections in view and adapts recent rows to height", async ({
  page,
}) => {
  const keyWarnings: string[] = [];
  page.on("console", (message) => {
    if (message.text().includes('unique "key"'))
      keyWarnings.push(message.text());
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const [width, height] of [
    [1920, 1080],
    [1600, 1000],
    [1440, 900],
    [1366, 768],
    [1280, 720],
    [1152, 720],
    [1024, 768],
    [1024, 600],
    [960, 540],
  ]) {
    await page.setViewportSize({ width, height });
    await page.goto("/?day=2026-10-03");
    await expect
      .poll(() =>
        page.locator(".dashboard-list-row").evaluateAll((rows) => {
          if (!rows.length || rows.length > 5) return false;
          const last = rows.at(-1)!;
          if (!last.parentElement) return false;
          const bounds = last.getBoundingClientRect();
          const container = last.parentElement!.getBoundingClientRect();
          return (
            bounds.bottom <= container.bottom + 1 &&
            (rows.length === 5 ||
              bounds.bottom + bounds.height > container.bottom)
          );
        }),
      )
      .toBe(true);
    await expect(page.locator(".dashboard .metric")).toHaveCount(4);
    await expect(page.locator(".dashboard [role=tablist]")).toHaveCount(0);
    const metrics = (await page.locator(".dashboard-kpis").boundingBox())!;
    const charts = (await page.locator(".dashboard-charts").boundingBox())!;
    const lists = (await page.locator(".dashboard-lists").boundingBox())!;
    expect(charts.y).toBeGreaterThanOrEqual(metrics.y + metrics.height);
    expect(lists.y).toBeGreaterThanOrEqual(charts.y + charts.height);
    await fits(page);
  }
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.screenshot({
    path: ".local/dashboard-unified-desktop.png",
    animations: "disabled",
  });
  expect(keyWarnings).toEqual([]);
});

test("desktop dashboard keeps every section visible as the sidebar is widened or collapsed", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/?day=2026-10-03");
  await page.getByRole("separator").focus();
  await page.keyboard.press("End");
  await fits(page);
  for (const section of [
    ".dashboard-kpis",
    ".dashboard-charts",
    ".dashboard-list-card",
    ".attention-card",
  ])
    await expect(page.locator(section)).toBeVisible();
  await page
    .getByRole("button", { name: "Riduci barra laterale", exact: true })
    .click();
  await fits(page);
  await page
    .getByRole("button", { name: "Espandi barra laterale", exact: true })
    .click();
  await fits(page);
});

test("small screens retain all dashboard content with ordinary page scrolling", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/?day=2026-10-03");
  await expect(page.locator(".dashboard .metric")).toHaveCount(4);
  for (const section of [
    ".dashboard-kpis",
    ".revenue-chart-card",
    ".revenue-source-card",
    ".dashboard-list-card",
    ".attention-card",
  ]) {
    const panel = page.locator(section);
    await panel.scrollIntoViewIfNeeded();
    await expect(panel).toBeInViewport();
  }
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await expect(page.locator(".dashboard-list-row")).toHaveCount(5);
});

test("Chinese desktop dashboard keeps the same one-screen layout", async ({
  page,
  baseURL,
}) => {
  await page
    .context()
    .addCookies([{ name: "ngt-locale", value: "zh", url: baseURL! }]);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto("/?day=2026-10-03");
  await expect(
    page.getByRole("heading", { name: "今日总览", exact: true }),
  ).toBeVisible();
  await fits(page);
  await page.screenshot({
    path: ".local/dashboard-unified-desktop-zh.png",
    animations: "disabled",
  });
  await page.setViewportSize({ width: 1152, height: 720 });
  await fits(page);
});
