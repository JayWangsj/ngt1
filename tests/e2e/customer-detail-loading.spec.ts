import { seedTestDatabase } from "../../scripts/seed-test";
import { db } from "../../src/lib/db";
import { expect, test } from "./fixtures";

for (const [width, reducedMotion] of [
  [1600, "no-preference"],
  [1600, "reduce"],
  [1024, "reduce"],
] as const) {
  test(`customer detail keeps loading neutral and footer stable at ${width}px (${reducedMotion})`, async ({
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
      const input = detail.locator("input[name=name]");
      await expect(input).toHaveCount(0);
      await expect(detail.getByRole("status")).toContainText("Caricamento");
      expect(
        await detail.getByRole("status").evaluate((element) => {
          const placeholder = getComputedStyle(element, "::after");
          return {
            content: placeholder.content,
            background: placeholder.backgroundImage,
          };
        }),
      ).toEqual({ content: "none", background: "none" });
      await expect(page.locator(".customer-detail")).toHaveCSS(
        "transition-property",
        reducedMotion === "reduce" ? "none" : "transform",
      );
      const footer = detail.locator("footer");
      const loadingBox = (await footer.boundingBox())!;
      release();
      await expect(input).toHaveValue(customer);
      await expect(input).toBeEditable();
      await expect(detail).toHaveAttribute("aria-busy", "false");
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

test("customer detail retains its compositor layer after the opening slide", async ({
  page,
}) => {
  await seedTestDatabase();
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/customers");
  const cdp = await page.context().newCDPSession(page);
  let layerNodes: number[] = [];
  cdp.on("LayerTree.layerTreeDidChange", ({ layers }) => {
    layerNodes = (layers ?? []).map(
      (layer: { backendNodeId?: number }) => layer.backendNodeId ?? 0,
    );
  });
  await cdp.send("LayerTree.enable");
  const { root } = await cdp.send("DOM.getDocument");
  const { nodeId } = await cdp.send("DOM.querySelector", {
    nodeId: root.nodeId,
    selector: ".customer-detail",
  });
  const { node } = await cdp.send("DOM.describeNode", { nodeId });
  await page
    .getByRole("link", { name: "Cliente Playwright", exact: true })
    .click();
  await expect(
    page.locator('[data-customer-detail] input[name="name"]'),
  ).toHaveValue("Cliente Playwright");
  await expect(page.locator(".customer-detail")).toHaveCSS("transform", "none");
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  expect(layerNodes).toContain(node.backendNodeId);
  await cdp.detach();
});
