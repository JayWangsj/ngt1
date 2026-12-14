import { seedTestDatabase } from "../../scripts/seed-test";
import { db } from "../../src/lib/db";
import { expect, test } from "./fixtures";

test.use({ deviceScaleFactor: 1.5 });

for (const [width, reducedMotion] of [
  [1600, "no-preference"],
  [1600, "reduce"],
  [1024, "reduce"],
] as const) {
  test(`customer detail opens with ready data and switches atomically at ${width}px (${reducedMotion})`, async ({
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
    let displayed = "";
    for (const customer of [
      "Cliente Playwright",
      "Seconda cliente",
      "Cliente Playwright",
    ]) {
      await page.getByRole("link", { name: customer, exact: true }).click();
      await expect(detail).toHaveAttribute("aria-busy", "true");
      const input = detail.locator("input[name=name]");
      if (displayed) {
        await expect(detail).toBeVisible();
        await expect(input).toHaveValue(displayed);
        await expect(input.locator("xpath=ancestor::*[@inert]")).toHaveCount(1);
      } else {
        await expect(detail).not.toBeVisible();
        await expect(input).toHaveCount(0);
      }
      await expect(detail.getByRole("status")).toHaveCount(0);
      const footer = detail.locator("footer");
      const loadingBox = displayed ? await footer.boundingBox() : null;
      release();
      await expect(input).toHaveValue(customer);
      await expect(input).toBeEditable();
      await expect(detail).toHaveAttribute("aria-busy", "false");
      const loadedBox = (await footer.boundingBox())!;
      if (loadingBox)
        expect(Math.abs(loadedBox.y - loadingBox.y)).toBeLessThan(1);
      await expect(input.locator("xpath=ancestor::*[@inert]")).toHaveCount(0);
      if (width <= 1200 || customer === "Cliente Playwright") {
        await detail
          .getByRole("button", { name: "Chiudi", exact: true })
          .click();
        await expect(detail).not.toBeVisible();
        displayed = "";
      } else displayed = customer;
      hold();
    }
  });
}

test.afterAll(async () => {
  await db.$disconnect();
});

test("customer controls keep their position and opacity after appearing at 150 percent scale", async ({
  page,
}) => {
  await seedTestDatabase();
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/customers");
  const samples = page.evaluate(async () => {
    const frames: { x: number; y: number; opacity: string[] }[] = [];
    const opening: {
      listWidth: number;
      transform: string;
      controlsVisible: boolean;
    }[] = [];
    for (let frame = 0; frame < 60; frame++) {
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => resolve()),
      );
      const input = document.querySelector(
        '[data-workspace-content][data-open="true"] input[name="name"]',
      );
      if (!input) continue;
      const dialog = input.closest("dialog")!;
      const content = dialog.closest("[data-workspace-content]")!;
      const controlsVisible = getComputedStyle(input).visibility === "visible";
      opening.push({
        listWidth: content.firstElementChild!.getBoundingClientRect().width,
        transform: getComputedStyle(dialog).transform,
        controlsVisible,
      });
      if (!controlsVisible) continue;
      const rect = input.getBoundingClientRect();
      const opacity: string[] = [];
      for (
        let element: Element | null = input;
        element;
        element = element.parentElement
      )
        opacity.push(getComputedStyle(element).opacity);
      frames.push({ x: rect.x, y: rect.y, opacity });
    }
    return { frames, opening };
  });
  await page
    .getByRole("link", { name: "Cliente Playwright", exact: true })
    .click();
  await expect(
    page.locator('[data-customer-detail] input[name="name"]'),
  ).toHaveValue("Cliente Playwright");
  const { frames, opening } = await samples;
  const finalWidth = opening.at(-1)!.listWidth;
  expect(
    opening.some(
      (frame) =>
        !frame.controlsVisible &&
        frame.transform !== "none" &&
        frame.listWidth > finalWidth + 1,
    ),
  ).toBe(true);
  expect(frames.length).toBeGreaterThan(2);
  for (const axis of ["x", "y"] as const)
    expect(
      Math.max(...frames.map((frame) => frame[axis])) -
        Math.min(...frames.map((frame) => frame[axis])),
    ).toBeLessThan(1);
  expect(
    frames.every((frame) => frame.opacity.every((value) => value === "1")),
  ).toBe(true);
});
