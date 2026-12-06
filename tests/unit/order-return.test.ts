import { describe, expect, it } from "vitest";
import { orderReturnTarget } from "../../src/lib/order-return";

describe("order return source", () => {
  it.each([
    "/customers?q=Ale&initial=A",
    "/customers/abc123?initial=C&view=history",
    "/customers",
  ])("keeps customer origin %s", (source) => {
    expect(orderReturnTarget(source, "order")).toEqual({
      href: source,
      customer: true,
    });
  });
  it("keeps list filters and row anchor", () => {
    expect(orderReturnTarget("/orders?view=ready&page=2", "order")).toEqual({
      href: "/orders?view=ready&page=2#order-order",
      customer: false,
    });
  });
  it.each([
    undefined,
    "https://example.com",
    "//example.com",
    "/customers-other",
    "/orders/new",
  ])("ignores unsupported origin %s", (source) => {
    expect(orderReturnTarget(source, "order").href).toBe("/orders#order-order");
  });
});
