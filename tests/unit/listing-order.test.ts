import { expect, it } from "vitest";
import { compareListing, customerLoyalty } from "@/lib/listing-order";
import { frequencyWindow } from "@/lib/listing-metrics";

it("ranks frequent, favorite, ordinary with frequency, alphabet and stable ID ties", () => {
  const items = [
    { id: "ordinary", name: "A", recentFrequency: 2 },
    { id: "favorite", name: "A", favorite: true, recentFrequency: 0 },
    { id: "frequent", name: "Z", recentFrequency: 3 },
    { id: "most", name: "Z", favorite: true, recentFrequency: 4 },
    { id: "tie-b", name: "b", recentFrequency: 3 },
    { id: "tie-a", name: "B", recentFrequency: 3 },
  ];
  expect(items.sort(compareListing).map((item) => item.id)).toEqual([
    "most",
    "tie-a",
    "tie-b",
    "frequent",
    "favorite",
    "ordinary",
  ]);
});

it("requires both lifetime thresholds and omits restricted amounts from the payload", () => {
  expect(customerLoyalty(2, 30_000, true).valuable).toBe(false);
  expect(customerLoyalty(3, 29_999, true).valuable).toBe(false);
  expect(customerLoyalty(3, 30_000, true)).toEqual({
    count: 3,
    netCents: 30_000,
    valuable: true,
  });
  expect(customerLoyalty(3, 30_000, false)).toEqual({
    count: 3,
    valuable: true,
  });
});

it("uses 90 Rome calendar days including today across daylight saving changes", () => {
  expect(frequencyWindow("2026-03-29")).toEqual({
    gte: new Date("2025-12-29T23:00:00Z"),
    lt: new Date("2026-03-29T22:00:00Z"),
  });
  expect(frequencyWindow("2026-10-25")).toEqual({
    gte: new Date("2026-07-27T22:00:00Z"),
    lt: new Date("2026-10-25T23:00:00Z"),
  });
});
