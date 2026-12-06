import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const command = vi.hoisted(() => vi.fn());
vi.mock("../../src/lib/studio-update", () => ({
  runManagerCommand: command,
  getStudioRuntimeInfo: async () => ({
    currentVersion: "2.0.28",
    buildCommit: "a".repeat(40),
  }),
}));
import { POST } from "../../src/app/api/diagnostics/reports/route";
import { ManagerCommandError } from "../../src/lib/update-attempt";

const reportId =
  "NGTManager-diagnostics-20261204T010000Z-00000000-0000-4000-8000-000000000001.txt";
function request(body: unknown, origin = "http://127.0.0.1:3000") {
  return new Request("http://127.0.0.1:3000/api/diagnostics/reports", {
    method: "POST",
    headers: { origin, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}
beforeEach(() => {
  vi.stubEnv("NGT_MANAGER_ROOT", "Z:/missing-test-root");
  command.mockReset();
});
afterEach(() => vi.unstubAllEnvs());

describe("saved diagnostic reports API", () => {
  it("rejects external requests and arbitrary reveal paths", async () => {
    expect(
      (await POST(request({ action: "save" }, "https://example.com"))).status,
    ).toBe(403);
    expect(
      (
        await POST(
          request({ action: "reveal", reportId: "../../data/private.txt" }),
        )
      ).status,
    ).toBe(400);
    expect(command).not.toHaveBeenCalled();
  });
  it("bounds request bodies and handles null JSON", async () => {
    expect(
      (await POST(request({ action: "save", extra: "x".repeat(300) }))).status,
    ).toBe(400);
    expect((await POST(request(null))).status).toBe(400);
  });
  it("returns a saved report ID without returning the report bytes", async () => {
    const reportPath = `C:\\Users\\Test\\Documents\\NGTManager\\diagnostics\\${reportId}`;
    command.mockResolvedValue(JSON.stringify({ reportId, reportPath }));
    const response = await POST(request({ action: "save" }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ reportId, reportPath });
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(command.mock.calls[0][1][0]).toBe("diagnose-save");
  });
  it("passes only a validated report identifier to reveal", async () => {
    command.mockResolvedValue("opened");
    const response = await POST(request({ action: "reveal", reportId }));
    expect(response.status).toBe(200);
    expect(command).toHaveBeenCalledWith("Z:/missing-test-root", [
      "diagnose-reveal",
      reportId,
    ]);
  });

  it("shares concurrent save requests instead of launching multiple exporters", async () => {
    let finish!: (value: string) => void;
    command.mockImplementation(
      () =>
        new Promise<string>((resolve) => {
          finish = resolve;
        }),
    );
    const first = POST(request({ action: "save" }));
    const second = POST(request({ action: "save" }));
    await vi.waitFor(() => expect(command).toHaveBeenCalledOnce());
    finish(JSON.stringify({ reportId }));
    expect(await (await first).json()).toEqual({ reportId });
    expect(await (await second).json()).toEqual({ reportId });
  });
  it("does not expose raw manager errors or invalidate saved files on reveal failure", async () => {
    command.mockRejectedValue(
      new ManagerCommandError({
        diagnosticId: "00000000-0000-4000-8000-000000000001",
        command: "diagnose-reveal",
        phase: "diagnose-reveal",
        outcome: "failed",
        errorCode: "REPORT_UNAVAILABLE",
        startedAt: "",
        updatedAt: "",
        elapsedMs: 1,
        installationStarted: null,
        recoveryStatus: "unknown",
      }),
    );
    const response = await POST(request({ action: "reveal", reportId }));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: "report_reveal_failed",
      errorCode: "REPORT_UNAVAILABLE",
    });
  });
});
