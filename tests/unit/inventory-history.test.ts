import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/inventory/movements/route";
import {
  getInventoryMovementPage,
  inventoryHistoryParameters,
} from "@/lib/inventory-history";
import { requireActor } from "@/lib/session";
import { getLocale } from "@/lib/i18n-server";

vi.mock("@/lib/session", () => ({ requireActor: vi.fn() }));
vi.mock("@/lib/i18n-server", () => ({ getLocale: vi.fn() }));
vi.mock("@/lib/inventory-history", async (original) => ({
  ...(await original<typeof import("@/lib/inventory-history")>()),
  getInventoryMovementPage: vi.fn(),
}));
function request(query: string, referer = "http://127.0.0.1:3249/inventory") {
  return new Request(`http://127.0.0.1:3249/api/inventory/movements?${query}`, {
    headers: { referer },
  });
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getLocale).mockResolvedValue("it");
  vi.mocked(getInventoryMovementPage).mockResolvedValue({
    period: "2026-03",
    page: 1,
    pageSize: 20,
    pageCount: 1,
    total: 0,
    items: [],
  });
});

describe("inventory history read endpoint", () => {
  it("defaults only the page and rejects invalid periods and pages before querying", async () => {
    expect(
      inventoryHistoryParameters(new URLSearchParams("period=2026-03")),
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
      "period=2026-03&page=1e2",
      "period=2026-03&page=9007199254740992",
    ]) {
      expect((await GET(request(query))).status).toBe(400);
    }
    expect(getInventoryMovementPage).not.toHaveBeenCalled();
    expect(requireActor).not.toHaveBeenCalled();
  });
  it("preserves same-origin and local actor checks and disables caching", async () => {
    const denied = await GET(
      request("period=2026-03", "https://outside.invalid"),
    );
    expect(denied.status).toBe(403);
    expect(requireActor).not.toHaveBeenCalled();
    vi.mocked(getLocale).mockResolvedValue("zh");
    const response = await GET(request("period=2026-03&page=2&pageSize=50000"));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(requireActor).toHaveBeenCalledOnce();
    expect(getInventoryMovementPage).toHaveBeenCalledWith("2026-03", 2, "zh");
    expect((await response.json()).pageSize).toBe(20);
  });
  it("returns a generic failure instead of database details or an empty success", async () => {
    vi.mocked(getInventoryMovementPage).mockRejectedValue(
      new Error("private SQL detail"),
    );
    const response = await GET(request("period=2026-03"));
    expect(response.status).toBe(500);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      error: "inventory_history_unavailable",
    });
  });
});
