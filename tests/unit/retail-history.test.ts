import { beforeEach, expect, it, vi } from "vitest";
import { GET as historyGET } from "@/app/api/retail/sales/route";
import { GET as detailGET } from "@/app/api/retail/sales/[id]/route";
import {
  getRetailHistoryPage,
  getRetailSaleDetail,
  retailHistoryParameters,
} from "@/lib/retail-history";
import { getLocale } from "@/lib/i18n-server";
import { requireActor } from "@/lib/session";

vi.mock("@/lib/i18n-server", () => ({ getLocale: vi.fn() }));
vi.mock("@/lib/session", () => ({ requireActor: vi.fn() }));
vi.mock("@/lib/retail-history", async (original) => ({
  ...(await original<typeof import("@/lib/retail-history")>()),
  getRetailHistoryPage: vi.fn(),
  getRetailSaleDetail: vi.fn(),
}));
const endpoint = "http://127.0.0.1:3251/api/retail/sales";
const request = (suffix: string, referer = "http://127.0.0.1:3251/retail") =>
  new Request(endpoint + suffix, { headers: { referer } });
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getLocale).mockResolvedValue("zh");
  vi.mocked(getRetailHistoryPage).mockResolvedValue({
    period: "2026-03",
    page: 1,
    pageSize: 20,
    pageCount: 1,
    total: 0,
    items: [],
  });
  vi.mocked(getRetailSaleDetail).mockResolvedValue(null);
});
it("validates months and positive pages before querying", async () => {
  expect(
    retailHistoryParameters(new URLSearchParams("period=2026-03")),
  ).toEqual({ period: "2026-03", page: 1 });
  for (const query of [
    "",
    "period=2026-00",
    "period=2026-13",
    "period=2026-3",
    "period=0000-01",
    "period=2026-03&page=0",
    "period=2026-03&page=-1",
    "period=2026-03&page=1.5",
    "period=2026-03&page=9007199254740992",
  ])
    expect((await historyGET(request("?" + query))).status).toBe(400);
  expect(getRetailHistoryPage).not.toHaveBeenCalled();
  expect(requireActor).not.toHaveBeenCalled();
});
it("preserves source and actor checks and disables list/detail caching", async () => {
  expect(
    (await historyGET(request("?period=2026-03", "https://outside.invalid")))
      .status,
  ).toBe(403);
  expect(
    (
      await detailGET(request("/id", "https://outside.invalid"), {
        params: Promise.resolve({ id: "id" }),
      })
    ).status,
  ).toBe(403);
  expect(requireActor).not.toHaveBeenCalled();
  const page = await historyGET(
    request("?period=2026-03&page=2&pageSize=50000"),
  );
  expect(page.headers.get("cache-control")).toBe("no-store");
  expect((await page.json()).pageSize).toBe(20);
  expect(getRetailHistoryPage).toHaveBeenCalledWith("2026-03", 2, "zh");
  const missing = await detailGET(request("/legacy-id"), {
    params: Promise.resolve({ id: "legacy-id" }),
  });
  expect(missing.status).toBe(404);
  expect(missing.headers.get("cache-control")).toBe("no-store");
  expect(getRetailSaleDetail).toHaveBeenCalledWith("legacy-id", "zh");
});
it("returns a single complete receipt and keeps database errors generic", async () => {
  const sale = {
    id: "receipt",
    code: "V-TEST",
    date: "date",
    period: "2026-03",
    itemCount: 1,
    method: null,
    subtotal: 100,
    discount: 0,
    total: 100,
    items: [],
    services: [],
  };
  vi.mocked(getRetailSaleDetail).mockResolvedValue(sale);
  expect(
    await (
      await detailGET(request("/receipt"), {
        params: Promise.resolve({ id: "receipt" }),
      })
    ).json(),
  ).toEqual({ sale });
  vi.mocked(getRetailSaleDetail).mockRejectedValue(
    new Error("private SQL detail"),
  );
  const detail = await detailGET(request("/receipt"), {
    params: Promise.resolve({ id: "receipt" }),
  });
  expect(detail.status).toBe(500);
  expect(await detail.json()).toEqual({ error: "retail_sale_unavailable" });
  vi.mocked(getRetailHistoryPage).mockRejectedValue(
    new Error("private SQL detail"),
  );
  const page = await historyGET(request("?period=2026-03"));
  expect(page.status).toBe(500);
  expect(await page.json()).toEqual({ error: "retail_history_unavailable" });
});
