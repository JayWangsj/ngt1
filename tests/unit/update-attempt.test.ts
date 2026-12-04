import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  managerFailureCode,
  updateInstallationIdentity,
  ManagerCommandError,
  readBoundedFile,
  readUpdateAttempt,
  writeUpdateAttempt,
  type UpdateAttempt,
} from "../../src/lib/update-attempt";
import {
  getStudioUpdateAttempt,
  runManagerCommand,
} from "../../src/lib/studio-update";
import { classifyUpdateTask } from "../../src/lib/system-update-state";

const roots: string[] = [];
async function root() {
  const value = await mkdtemp(path.join(tmpdir(), "ngt-attempt-"));
  roots.push(value);
  return value;
}
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await Promise.all(
    roots.splice(0).map((p) => rm(p, { recursive: true, force: true })),
  );
});
const attempt: UpdateAttempt = {
  diagnosticId: "00000000-0000-4000-8000-000000000001",
  command: "reserve-update",
  phase: "reserve-update",
  outcome: "failed",
  errorCode: "RELEASE_INTEGRITY_FAILED",
  installationStarted: false,
  recoveryStatus: "not-started",
  elapsedMs: 1,
  startedAt: "2026-12-03T00:31:00Z",
  updatedAt: "2026-12-03T00:31:01Z",
};

describe("update startup diagnostics", () => {
  it("keeps history but stops displaying failures from a replaced installation", async () => {
    const p = await root();
    await mkdir(path.join(p, "state"));
    const config = path.join(p, "state/studio.json");
    await writeFile(
      config,
      JSON.stringify({
        installRoot: p,
        activeRelease: path.join(p, "releases/old"),
      }),
    );
    const identity = await updateInstallationIdentity(p);
    await writeUpdateAttempt(p, { ...attempt, installationIdentity: identity });
    vi.stubEnv("NGT_MANAGER_ROOT", p);
    expect(await getStudioUpdateAttempt()).toMatchObject({ outcome: "failed" });
    await writeFile(
      config,
      JSON.stringify({
        installRoot: p,
        activeRelease: path.join(p, "releases/repaired"),
      }),
    );
    expect(await getStudioUpdateAttempt()).toBeUndefined();
    expect(await readUpdateAttempt(p)).toMatchObject({
      outcome: "failed",
      installationIdentity: identity,
    });
  });
  it("retains pre-reservation failure without creating a fake update task", async () => {
    const p = await root();
    await writeUpdateAttempt(p, attempt);
    const loaded = await readUpdateAttempt(p);
    expect(loaded).toEqual(attempt);
    expect(classifyUpdateTask({ status: "idle", latestAttempt: loaded })).toBe(
      "start-failed",
    );
    expect(
      classifyUpdateTask({ status: "running", latestAttempt: loaded }),
    ).toBe("running");
    await expect(
      readFile(path.join(p, "state/update-status.json")),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });
  it("records a real process creation failure without logging raw errors", async () => {
    const p = await root();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(
      runManagerCommand(p, ["reserve-update", attempt.diagnosticId, "2.0.29"]),
    ).rejects.toBeInstanceOf(ManagerCommandError);
    expect(await readUpdateAttempt(p)).toMatchObject({
      outcome: "failed",
      errorCode: "MANAGER_MISSING",
      installationStarted: false,
      recoveryStatus: "not-started",
    });
    expect(log).toHaveBeenCalledOnce();
    expect(String(log.mock.calls[0][0])).not.toContain(p);
  });
  it("does not replace process errors when diagnostic state is unwritable", async () => {
    const p = await root();
    await writeFile(path.join(p, "state"), "not a directory");
    vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(
      runManagerCommand(p, ["reserve-update"]),
    ).rejects.toMatchObject({ attempt: { errorCode: "MANAGER_MISSING" } });
  });
  it("bounds state and command result reads and rejects corrupt records", async () => {
    const p = await root();
    await mkdir(path.join(p, "state"));
    const file = path.join(p, "state/update-attempt.json");
    await writeFile(file, "x".repeat(20000));
    await expect(readBoundedFile(file)).rejects.toThrow("record_invalid");
    expect(await readUpdateAttempt(p)).toBeUndefined();
  });
  it("recognizes the reported inventory error and preserves unknown command outcomes", () => {
    expect(
      managerFailureCode(
        "ERROR\nRelease file inventory differs from its manifest (missing: none; unexpected: cache.png)",
      ),
    ).toBe("RELEASE_INTEGRITY_FAILED");
    expect(managerFailureCode("invalid command result")).toBe(
      "MANAGER_RESULT_INVALID",
    );
    expect(managerFailureCode("missing command result")).toBe(
      "MANAGER_RESULT_MISSING",
    );
    expect(
      managerFailureCode("", Object.assign(new Error(), { code: "EACCES" })),
    ).toBe("MANAGER_ACCESS_DENIED");
    expect(
      managerFailureCode("", Object.assign(new Error(), { killed: true })),
    ).toBe("MANAGER_TIMEOUT");
  });
});
