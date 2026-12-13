import { seedTestDatabase } from "../../scripts/seed-test";
import { db } from "../../src/lib/db";
import { expect, test } from "./fixtures";

for (const [width, reducedMotion] of [
  [1600, "no-preference"],
  [1600, "reduce"],
  [1024, "reduce"],
] as const) {
  test(`customer detail keeps form nodes and footer stable while loading at ${width}px (${reducedMotion})`, async ({
    page,
  }) => {
    await seedTestDatabase();
    await db.customer.create({
      data: { name: "Seconda cliente", phone: "+393339999988" },
    });
    await page.setViewportSize({ width, height: 1000 });
    await page.emulateMedia({ reducedMotion });
    let release!: () => void;
    let gate: Promise<void>;
    const hold = () => {
      gate = new Promise<void>((resolve) => {
        release = resolve;
      });
    };
    hold();
    await page.route("**/api/customers/*/detail", async (route) => {
      const response = await route.fetch();
      await gate;
      await route.fulfill({ response });
    });
    await page.goto("/customers");
    const detail = page.locator("[data-customer-detail]");
    for (const customer of [
      "Cliente Playwright",
      "Seconda cliente",
      "Cliente Playwright",
    ]) {
      await page.getByRole("link", { name: customer, exact: true }).click();
      await expect(detail).toHaveAttribute("aria-busy", "true");
      await expect(page.locator(".customer-detail")).toHaveCSS(
        "transform",
        "none",
      );
      const input = detail.locator("input[name=name]");
      await expect(input).toBeVisible();
      await expect(input).toHaveValue("");
      await expect(input).not.toBeEditable();
      await expect(input).toHaveJSProperty("disabled", false);
      await expect(input.locator("xpath=ancestor::*[@inert]")).toHaveCount(1);
      await input.evaluate((element) => {
        element.dataset.preserved = "true";
      });
      const appearance = await input.evaluate((element) => {
        const style = getComputedStyle(element);
        return {
          background: style.backgroundColor,
          color: style.color,
          border: style.borderColor,
        };
      });
      const footer = detail.locator("footer");
      const loadingBox = (await footer.boundingBox())!;
      release();
      await expect(input).toHaveValue(customer);
      await expect(input).toBeEditable();
      await expect(detail).toHaveAttribute("aria-busy", "false");
      await expect(input).toHaveAttribute("data-preserved", "true");
      expect(
        await input.evaluate((element) => {
          const style = getComputedStyle(element);
          return {
            background: style.backgroundColor,
            color: style.color,
            border: style.borderColor,
          };
        }),
      ).toEqual(appearance);
      const loadedBox = (await footer.boundingBox())!;
      expect(Math.abs(loadedBox.y - loadingBox.y)).toBeLessThan(1);
      await expect(input.locator("xpath=ancestor::*[@inert]")).toHaveCount(0);
      if (width <= 1200 || customer === "Cliente Playwright") {
        await detail
          .getByRole("button", { name: "Chiudi", exact: true })
          .click();
        await expect(detail).not.toBeVisible();
      }
      hold();
    }
  });
}

test.afterAll(async () => {
  await db.$disconnect();
});
