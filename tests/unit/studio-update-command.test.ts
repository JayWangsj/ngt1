import { ChildProcess, spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { runManagerCommand } from "../../src/lib/studio-update";

vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  spawn: vi.fn(),
}));
vi.mock("node:fs/promises", async (original) => {
  const actual = await original<typeof import("node:fs/promises")>();
  return { ...actual, unlink: vi.fn(actual.unlink) };
});
beforeEach(async () => {
  const actual =
    await vi.importActual<typeof import("node:fs/promises")>(
      "node:fs/promises",
    );
  vi.mocked(unlink).mockImplementation(actual.unlink);
});
const roots: string[] = [];
afterEach(async () => {
  vi.resetAllMocks();
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

it.each([0, 1])(
  "settles from native exit %s without waiting for inherited pipes",
  async (code) => {
    const root = await mkdtemp(path.join(tmpdir(), "ngt-manager-exit-"));
    roots.push(root);
    await mkdir(path.join(root, "tools"));
    await writeFile(path.join(root, "tools", "NGTManager.exe"), "fixture");
    let resultPath = "";
    let releaseCleanup!: () => void;
    let cleanupStarted!: () => void;
    const cleanupGate = new Promise<void>((resolve) => {
      releaseCleanup = resolve;
    });
    const cleanupReached = new Promise<void>((resolve) => {
      cleanupStarted = resolve;
    });
    const actual =
      await vi.importActual<typeof import("node:fs/promises")>(
        "node:fs/promises",
      );
    vi.mocked(unlink).mockImplementation(async (file) => {
      cleanupStarted();
      await cleanupGate;
      await actual.unlink(file);
    });
    vi.mocked(spawn).mockImplementation(((...parameters: unknown[]) => {
      const args = parameters[1] as string[];
      resultPath = args[args.length - 1];
      const child = Object.assign(new EventEmitter(), {
        stdout: new EventEmitter(),
        stderr: new EventEmitter(),
        kill: vi.fn(),
      }) as unknown as ChildProcess;
      void writeFile(resultPath, 'SUCCESS\n{"executorConfirmed":true}').then(
        () => {
          child.emit("exit", code, null);
        },
      );
      // The close callback deliberately never fires: an updater owns the pipe.
      return child;
    }) as typeof spawn);
    const result = runManagerCommand(root, ["start-update", "fixture"]);
    let settled = false;
    void result.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    await cleanupReached;
    try {
      expect(settled).toBe(false);
    } finally {
      releaseCleanup();
    }
    if (code === 0)
      await expect(result).resolves.toBe('{"executorConfirmed":true}');
    else await expect(result).rejects.toThrow("manager_command_failed:");
    await expect(readFile(resultPath)).rejects.toMatchObject({
      code: "ENOENT",
    });
  },
);
