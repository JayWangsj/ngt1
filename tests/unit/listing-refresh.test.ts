import { beforeEach, expect, it, vi } from "vitest";
import { revalidatePath } from "next/cache";
import { checkoutWorkOrderAction, statusAction } from "@/app/actions";
import { changeStatus, checkoutWorkOrder } from "@/lib/service";
import { BusinessError } from "@/lib/domain";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/session", () => ({
  requireActor: vi.fn().mockResolvedValue({ id: "actor", role: "OWNER" }),
}));
vi.mock("@/lib/studio-maintenance", () => ({
  assertStudioWritesAvailable: vi.fn(),
}));
vi.mock("@/lib/service", () => ({
  changeStatus: vi.fn(),
  checkoutWorkOrder: vi.fn(),
}));
vi.mock("@/lib/test-tools", () => ({ generateTestData: vi.fn() }));

beforeEach(() => {
  vi.clearAllMocks();
  const order = {
    id: "order",
    status: "CANCELLED",
    items: [],
    products: [],
    payments: [],
    pickedUpAt: null,
  } as unknown as Awaited<ReturnType<typeof changeStatus>>;
  vi.mocked(changeStatus).mockResolvedValue(order);
  vi.mocked(checkoutWorkOrder).mockResolvedValue(order);
});

it("invalidates ranked lists even for JSON status/checkout mutations without refreshing the current detail", async () => {
  for (const action of [statusAction, checkoutWorkOrderAction]) {
    vi.mocked(revalidatePath).mockClear();
    expect((await action("order", {}, false)).ok).toBe(true);
    expect(vi.mocked(revalidatePath).mock.calls.map(([path]) => path)).toEqual([
      "/customers",
      "/inventory",
      "/retail",
      "/prices",
    ]);
  }
});

it("does not invalidate ranked data for failed business operations", async () => {
  vi.mocked(changeStatus).mockRejectedValueOnce(
    new BusinessError("Cannot change status"),
  );
  expect((await statusAction("order", {}, false)).ok).toBe(false);
  expect(revalidatePath).not.toHaveBeenCalled();
});
