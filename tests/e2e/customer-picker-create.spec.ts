import { seedTestDatabase } from "../../scripts/seed-test";
import { db } from "../../src/lib/db";
import { expect, test } from "./fixtures";

test.beforeEach(async () => {
  await seedTestDatabase();
  await db.customer.create({
    data: { name: "Alessandro", phone: "+393330000001" },
  });
});
test.afterAll(async () => {
  await db.$disconnect();
});

for (const mode of ["", "?type=quick"]) {
  test(`customer creation allows Ale alongside Alessandro in ${mode || "repair"}`, async ({
    page,
  }) => {
    await page.goto(`/orders/new${mode}`);
    const search = page.getByRole("combobox", {
      name: "Cerca cliente",
      exact: true,
    });
    await search.fill("Ale");
    await expect(
      page.getByRole("option").filter({ hasText: "Alessandro" }),
    ).toBeVisible();
    const add = page.getByRole("button", {
      name: "Nuovo cliente",
      exact: true,
    });
    await expect(add).toBeVisible();
    await expect(add).toBeEnabled();
    await add.click();
    const dialog = page.getByRole("dialog", {
      name: "Nuovo cliente",
      exact: true,
    });
    await expect(dialog.getByLabel(/Nome e cognome/)).toHaveValue("Ale");
    await dialog.getByLabel(/Telefono/).fill("3330000002");
    await dialog
      .getByRole("button", { name: "Salva cliente", exact: true })
      .click();
    await expect(dialog).not.toBeVisible();
    await expect(page.locator(".selected-customer-summary")).toContainText(
      "Ale",
    );
    expect(await db.customer.count({ where: { name: "Ale" } })).toBe(1);
    expect(await db.customer.count({ where: { name: "Alessandro" } })).toBe(1);
  });
}

test("customer creation allows an identical name but still offers an existing duplicate phone", async ({
  page,
}) => {
  await page.goto("/orders/new");
  await page
    .getByRole("combobox", { name: "Cerca cliente", exact: true })
    .fill("Alessandro");
  await page
    .getByRole("button", { name: "Nuovo cliente", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "Nuovo cliente",
    exact: true,
  });
  await dialog.getByLabel(/Telefono/).fill("3330000001");
  await dialog
    .getByRole("button", { name: "Salva cliente", exact: true })
    .click();
  await expect(dialog.locator(".duplicate-customer")).toContainText(
    "Alessandro",
  );
  expect(await db.customer.count({ where: { name: "Alessandro" } })).toBe(1);
  await dialog.getByLabel(/Telefono/).fill("3330000003");
  await dialog
    .getByRole("button", { name: "Salva cliente", exact: true })
    .click();
  await expect(dialog).not.toBeVisible();
  expect(await db.customer.count({ where: { name: "Alessandro" } })).toBe(2);
});
