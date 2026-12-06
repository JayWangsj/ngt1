import { describe, expect, it } from "vitest";
import {
  customerInitial,
  customerListUrl,
  customerDetailUrl,
  normalizeCustomerInitial,
} from "../../src/lib/customer-initials";

describe("customer initials", () => {
  it.each([
    [" Alessandro ", "A"],
    ["ale", "A"],
    ["Émile", "E"],
    ["Åsa", "A"],
    ["e\u0301mile", "E"],
    ["陈先生", "other"],
    ["9 Marco", "other"],
    ["#Ale", "other"],
  ])("groups %s as %s", (name, initial) =>
    expect(customerInitial(name)).toBe(initial),
  );
  it("keeps search and group in list, detail and history URLs", () => {
    expect(customerListUrl("Ale Rossi", "A")).toBe(
      "/customers?q=Ale+Rossi&initial=A",
    );
    expect(customerDetailUrl("client", "Ale", "A", true)).toBe(
      "/customers/client?q=Ale&initial=A&view=history",
    );
    expect(customerListUrl("", "other")).toBe("/customers?initial=other");
    expect(customerListUrl("", "invalid")).toBe("/customers");
    expect(normalizeCustomerInitial("a")).toBe("A");
    expect(normalizeCustomerInitial(null)).toBe("");
  });
});
