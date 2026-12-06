import { seedTestDatabase } from "../../scripts/seed-test";
import { db } from "../../src/lib/db";
import { expect, test } from "./fixtures";

test.beforeEach(async () => {
  await seedTestDatabase();
});
test.afterAll(async () => {
  await db.$disconnect();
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
