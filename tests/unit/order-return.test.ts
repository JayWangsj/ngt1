import { describe, expect, it } from "vitest";
import { orderReturnTarget } from "../../src/lib/order-return";

describe("order return source", () => {
  it.each([
    "/customers?q=Ale&initial=A",
    "/customers/abc123?initial=C&view=history",
    "/customers",
  ])("keeps customer origin %s", (source) => {
    expect(orderReturnTarget(source)).toEqual({
      href: source,
      customer: true,
    });
  });
  it("keeps list filters without scrolling to a row anchor", () => {
    expect(orderReturnTarget("/orders?view=ready&page=2")).toEqual({
      href: "/orders?view=ready&page=2",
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
    expect(orderReturnTarget(source).href).toBe("/orders");
  });
});
