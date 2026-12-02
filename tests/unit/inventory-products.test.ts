import { beforeEach, expect, it, vi } from "vitest";
import { GET as list } from "@/app/api/inventory/products/route";
import { GET as metadata } from "@/app/api/inventory/products/metadata/route";
import { GET as ids } from "@/app/api/inventory/products/ids/route";
import {
  inventoryProductParameters,
  getInventoryProductPage,
  getInventoryProductMetadata,
  getInventoryProductIds,
} from "@/lib/inventory-products";
import { requireActor } from "@/lib/session";
vi.mock("@/lib/session", () => ({ requireActor: vi.fn() }));
vi.mock("@/lib/inventory-products", async (original) => ({
  ...(await original<typeof import("@/lib/inventory-products")>()),
  getInventoryProductPage: vi.fn(),
  getInventoryProductMetadata: vi.fn(),
  getInventoryProductIds: vi.fn(),
}));
const request = (query = "", source = "http://127.0.0.1:3261/inventory") =>
  new Request("http://127.0.0.1:3261/api/inventory/products?" + query, {
    headers: { referer: source },
  });
beforeEach(() => {
  vi.clearAllMocks();
});
it("validates strict query parameters and fixed pagination", async () => {
  expect(inventoryProductParameters(new URLSearchParams())).toMatchObject({
    usage: "REPAIR",
    page: 1,
    status: "",
    unassigned: false,
  });
  for (const query of [
    "usage=ALL",
    "status=bad",
    "unassigned=1",
    "page=0",
    "page=-1",
    "page=1.5",
    "page=01",
    "page=9007199254740992",
    "pageSize=100",
  ])
    expect((await list(request(query))).status).toBe(400);
  expect((await ids(request("page=1"))).status).toBe(400);
  expect(requireActor).not.toHaveBeenCalled();
  expect(
    inventoryProductParameters(new URLSearchParams("query=%20Apple%20"))?.query,
  ).toBe("Apple");
});
it("checks source and actor for all reads and sets no-store on every response", async () => {
  for (const handler of [list, metadata, ids]) {
    const denied = await handler(request("", "https://outside.invalid"));
    expect(denied.status).toBe(403);
    expect(denied.headers.get("cache-control")).toBe("no-store");
    expect(requireActor).not.toHaveBeenCalled();
  }
  vi.mocked(getInventoryProductPage).mockResolvedValue({
    page: 1,
    pageSize: 12,
    pageCount: 1,
    total: 0,
    items: [],
  });
  vi.mocked(getInventoryProductMetadata).mockResolvedValue({
    usage: "RETAIL",
    productCount: 0,
    stockCost: 0,
    stockTotal: 0,
    categories: [],
    navigation: [],
  });
  vi.mocked(getInventoryProductIds).mockResolvedValue({ ids: [], total: 0 });
  for (const handler of [list, metadata, ids]) {
    const response = await handler(request("usage=RETAIL"));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
  }
  expect(requireActor).toHaveBeenCalledTimes(3);
  expect(getInventoryProductMetadata).toHaveBeenCalledWith("RETAIL");
});
it("does not leak query or session errors", async () => {
  vi.mocked(requireActor).mockRejectedValueOnce(new Error("session private"));
  expect(await (await list(request())).json()).toEqual({
    error: "inventory_products_unavailable",
  });
  for (const [handler, query] of [
    [list, getInventoryProductPage],
    [metadata, getInventoryProductMetadata],
    [ids, getInventoryProductIds],
  ] as const) {
    vi.mocked(query).mockRejectedValueOnce(
      new Error("database password private"),
    );
    const response = await handler(request());
    expect(response.status).toBe(500);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(JSON.stringify(await response.json())).not.toContain("private");
  }
});
