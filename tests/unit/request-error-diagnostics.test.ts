import { afterEach, expect, it, vi } from "vitest";
import { onRequestError } from "@/instrumentation";

afterEach(() => vi.restoreAllMocks());

it("records database connection failures without exposing connection strings", async () => {
  const write = vi.spyOn(console, "error").mockImplementation(() => {});
  const context = { routeType: "render" } as Parameters<
    typeof onRequestError
  >[2];
  const request = {} as Parameters<typeof onRequestError>[1];
  await onRequestError(
    Object.assign(new Error("postgresql://private:secret@host/db"), {
      code: "P1001",
    }),
    request,
    context,
  );
  expect(write).toHaveBeenCalledOnce();
  expect(String(write.mock.calls[0][0])).toContain('"errorCode":"P1001"');
  expect(String(write.mock.calls[0][0])).not.toContain("secret");
  await onRequestError({ errorCode: "P1000" }, request, context);
  expect(String(write.mock.calls[1][0])).toContain('"errorCode":"P1000"');
  await onRequestError(null, request, context);
  expect(String(write.mock.calls[2][0])).toContain(
    "NEXT_UNHANDLED_REQUEST_ERROR",
  );
});
