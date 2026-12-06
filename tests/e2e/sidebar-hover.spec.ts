import { seedTestDatabase } from "../../scripts/seed-test";
import { db } from "../../src/lib/db";
import { expect, test } from "./fixtures";

test.beforeEach(async () => {
  await seedTestDatabase();
});
test.afterAll(async () => {
  await db.$disconnect();
});

test("hovering collapsed main menu never introduces a horizontal scrollbar", async ({
  page,
}) => {
  await page.goto("/inventory");
  await page
    .getByRole("button", { name: "Riduci barra laterale", exact: true })
    .click();
  const nav = page.locator(".sidebar-navigation nav");
  for (const link of await nav.getByRole("link").all()) {
    await link.hover();
    await expect
      .poll(() => nav.evaluate((el) => el.scrollWidth - el.clientWidth))
      .toBe(0);
  }
});
