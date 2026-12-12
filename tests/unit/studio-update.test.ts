import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { EventEmitter } from "node:events";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough, Writable } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import {
  checkStudioUpdate,
  compareVersions,
  getGitHubLoginStatus,
  getStudioUpdateLog,
  getStudioUpdateStatus as getStudioUpdateStatusWithOptions,
  startGitHubLogin,
  startStudioUpdate as startStudioUpdateWithOptions,
} from "../../src/lib/studio-update";

const temporaryRoots: string[] = [];

function authProcess() {
  const events = new EventEmitter();
  let input = "";
  const stdin = new Writable({
    write(chunk, _encoding, callback) {
      input += chunk.toString();
      callback();
    },
  });
  return {
    process: {
      stdin,
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      once: events.once.bind(events),
      kill: () => true,
      unref() {},
    },
    emit: events.emit.bind(events),
    input: () => input,
  };
}

function updateRelease(tag = "v1.11.58") {
  return {
    tag_name: tag,
    assets: [
      { name: `ngt-studio-windows-${tag}.zip`, size: 240_000_000 },
      { name: `ngt-studio-windows-${tag}.zip.sha256`, size: 90 },
      { name: `ngt-studio-runtime-${tag}.zip`, size: 150_000_000 },
      { name: `ngt-studio-runtime-${tag}.zip.sha256`, size: 90 },
      { name: `ngt-studio-windows-setup-${tag}.exe`, size: 96_000_000 },
      { name: `ngt-studio-windows-setup-${tag}.exe.sha256`, size: 92 },
    ],
  };
}

const mutationTails = new Map<string, Promise<void>>();

async function testMutationMutex<T>(
  installRoot: string,
  action: () => Promise<T>,
) {
  const key = path.resolve(installRoot).toLowerCase();
  const previous = mutationTails.get(key) || Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = previous.catch(() => undefined).then(() => gate);
  mutationTails.set(key, tail);
  await previous.catch(() => undefined);
  try {
    return await action();
  } finally {
    release();
    if (mutationTails.get(key) === tail) mutationTails.delete(key);
  }
}

function managerCommandFor(onCommand?: (args: string[]) => void) {
  return async (installRoot: string, args: string[]) => {
    onCommand?.(args);
    const state = path.join(installRoot, "state");
    const lockPath = path.join(state, "update.lock");
    const statusPath = path.join(state, "update-status.json");
    if (args[0] === "clear-update-lock") {
      const lock = JSON.parse(await readFile(lockPath, "utf8")) as {
        updateId?: string;
      };
      if (lock.updateId !== args[1]) throw new Error("update lock mismatch");
      await rm(lockPath);
      return "Update lock released.";
    }
    if (args[0] === "reserve-update") {
      const [, updateId, targetVersion] = args;
      const createdAt = new Date().toISOString();
      const updaterPath = path.join(installRoot, "tools", "NGTUpdater.exe");
      await writeFile(
        lockPath,
        JSON.stringify({
          updateId,
          targetVersion,
          createdAt,
          executorPath: updaterPath,
        }),
      );
      await writeFile(
        statusPath,
        JSON.stringify({
          status: "starting",
          stage: "starting",
          updateId,
          targetVersion,
          previousVersion: "1.11.57",
          executorPath: updaterPath,
          executorConfirmed: false,
          createdAt,
          updatedAt: createdAt,
        }),
      );
      return "Update task reserved.";
    }
    if (args[0] === "start-update") {
      const status = JSON.parse(await readFile(statusPath, "utf8")) as Record<
        string,
        unknown
      >;
      status.status = "checking";
      status.stage = "checking";
      status.executorConfirmed = true;
      status.executorPid = 4242;
      status.executorPath = path.join(installRoot, "tools", "NGTUpdater.exe");
      status.updatedAt = new Date().toISOString();
      await writeFile(statusPath, JSON.stringify(status));
      return JSON.stringify(status);
    }
    throw new Error(`unexpected manager command: ${args[0]}`);
  };
}

type StatusOptions = NonNullable<
  Parameters<typeof getStudioUpdateStatusWithOptions>[1]
>;

function getStudioUpdateStatus(root?: string, options: StatusOptions = {}) {
  return getStudioUpdateStatusWithOptions(root, {
    ...options,
    managerCommand: options.managerCommand || managerCommandFor(),
    mutationMutex: options.mutationMutex || testMutationMutex,
  });
}

function startStudioUpdate(
  options: Parameters<typeof startStudioUpdateWithOptions>[0] = {},
) {
  return startStudioUpdateWithOptions({
    ...options,
    managerCommand: options.managerCommand || managerCommandFor(),
    mutationMutex: options.mutationMutex || testMutationMutex,
    fetchImpl:
      options.fetchImpl ||
      (async () =>
        new Response(JSON.stringify(updateRelease()), { status: 200 })),
  });
}

async function studioRoot(repository = "JayWangsj/ngt1") {
  const root = await mkdtemp(path.join(tmpdir(), "ngt-studio-update-"));
  temporaryRoots.push(root);
  const installRoot = path.join(root, "installed");
  const stateRoot = path.join(installRoot, "state");
  await Promise.all([
    mkdir(path.join(root, "runtime"), { recursive: true }),
    mkdir(path.join(root, ".local"), { recursive: true }),
    mkdir(path.join(root, "scripts"), { recursive: true }),
    mkdir(path.join(root, "tools"), { recursive: true }),
    mkdir(installRoot, { recursive: true }),
    mkdir(stateRoot, { recursive: true }),
    mkdir(path.join(installRoot, "tools"), { recursive: true }),
  ]);
  await Promise.all([
    writeFile(
      path.join(root, "studio-release.json"),
      JSON.stringify({ version: "1.11.57" }),
    ),
    writeFile(path.join(root, "runtime", "gh.exe"), "test"),
    writeFile(path.join(installRoot, "tools", "NGTUpdater.exe"), "test binary"),
    writeFile(path.join(installRoot, "tools", "NGTManager.exe"), "test binary"),
    writeFile(
      path.join(root, ".local", "studio.json"),
      JSON.stringify({
        installRoot,
        activeRelease: root,
        repository,
      }),
    ),
  ]);
  return { root, installRoot: stateRoot };
}

afterEach(async () => {
  await Promise.all(
    temporaryRoots.splice(0).map((root) => rm(root, { recursive: true })),
  );
});

describe("studio update", () => {
  it("uses the active mutation mutex without the unused ownership wrapper", async () => {
    const source = await readFile("src/lib/studio-update.ts", "utf8");
    expect(source).toContain("withUpdateMutationMutex");
    expect(source).not.toContain("withUpdateOwnership");
  });

  it("compares release versions numerically", () => {
    expect(compareVersions("v1.11.58", "1.11.57")).toBe(1);
    expect(compareVersions("1.11.57", "v1.11.57")).toBe(0);
    expect(compareVersions("1.9.9", "1.10.0")).toBe(-1);
  });

  it("requires GitHub authorization before reading a private release", async () => {
    const { root } = await studioRoot("example/private");
    const result = await checkStudioUpdate({
      root,
      run: async () => {
        throw new Error("You are not logged into any GitHub hosts.");
      },
    });
    expect(result).toMatchObject({
      installed: true,
      currentVersion: "1.11.57",
      authRequired: true,
      updateAvailable: false,
    });
  });

  it("reads Windows PowerShell JSON files with a UTF-8 BOM", async () => {
    const { root, installRoot } = await studioRoot();
    await Promise.all([
      writeFile(
        path.join(root, "studio-release.json"),
        `\uFEFF${JSON.stringify({ version: "1.11.57" })}`,
      ),
      writeFile(
        path.join(root, ".local", "studio.json"),
        `\uFEFF${JSON.stringify({
          installRoot: path.dirname(installRoot),
          repository: "JayWangsj/ngt-repair-system",
        })}`,
      ),
      writeFile(
        path.join(installRoot, "update-status.json"),
        `\uFEFF${JSON.stringify({ status: "checking", stage: "checking" })}`,
      ),
    ]);

    const result = await checkStudioUpdate({
      root,
      inspect: async () => true,
      fetchImpl: async (input, init) => {
        expect(String(input)).toBe(
          "https://api.github.com/repos/JayWangsj/ngt1/releases/latest",
        );
        expect(init?.headers).not.toHaveProperty("Authorization");
        return new Response(
          JSON.stringify({
            tag_name: "v1.11.58",
            name: "NGT 1.11.58",
            body: "Correzioni e miglioramenti",
            html_url: "https://github.com/JayWangsj/ngt1/releases/tag/v1.11.58",
            published_at: "2026-10-17T00:00:00Z",
            assets: [
              { name: "ngt-studio-windows-v1.11.58.zip", size: 240_000_000 },
              { name: "ngt-studio-windows-v1.11.58.zip.sha256" },
              { name: "ngt-studio-runtime-v1.11.58.zip" },
              { name: "ngt-studio-runtime-v1.11.58.zip.sha256" },
              {
                name: "ngt-studio-windows-setup-v1.11.58.exe",
                size: 96_000_000,
              },
              { name: "ngt-studio-windows-setup-v1.11.58.exe.sha256" },
            ],
          }),
          { status: 200 },
        );
      },
    });

    expect(result).toMatchObject({
      installed: true,
      currentVersion: "1.11.57",
      authRequired: false,
      updateAvailable: true,
      latestVersion: "1.11.58",
      releaseUrl: "https://github.com/JayWangsj/ngt1/releases/tag/v1.11.58",
      status: { status: "checking" },
    });
  });

  it("uses the installed studio root after the standalone server changes directories", async () => {
    const { root } = await studioRoot("example/private");
    const previousRoot = process.env.NGT_STUDIO_ROOT;
    process.env.NGT_STUDIO_ROOT = root;
    try {
      const result = await checkStudioUpdate({
        run: async () => {
          throw new Error("You are not logged into any GitHub hosts.");
        },
      });
      expect(result).toMatchObject({
        installed: true,
        currentVersion: "1.11.57",
        authRequired: true,
      });
    } finally {
      if (previousRoot === undefined) delete process.env.NGT_STUDIO_ROOT;
      else process.env.NGT_STUDIO_ROOT = previousRoot;
    }
  });

  it("detects a newer private release after authorization", async () => {
    const { root } = await studioRoot("example/private");
    const calls: string[][] = [];
    const result = await checkStudioUpdate({
      root,
      run: async (_executable, args) => {
        calls.push(args);
        return {
          stdout:
            args[0] === "release"
              ? JSON.stringify({
                  tagName: "v1.11.58",
                  name: "NGT 1.11.58",
                  body: "Correzioni e miglioramenti",
                  url: "https://github.com/example/release",
                  publishedAt: "2026-10-04T12:00:00Z",
                  assets: [
                    {
                      name: "ngt-studio-windows-v1.11.58.zip",
                      size: 240_000_000,
                    },
                    { name: "ngt-studio-windows-v1.11.58.zip.sha256" },
                    { name: "ngt-studio-runtime-v1.11.58.zip" },
                    { name: "ngt-studio-runtime-v1.11.58.zip.sha256" },
                    {
                      name: "ngt-studio-windows-setup-v1.11.58.exe",
                      size: 96_000_000,
                    },
                    { name: "ngt-studio-windows-setup-v1.11.58.exe.sha256" },
                  ],
                })
              : "",
          stderr: "",
        };
      },
    });
    expect(calls[0]).toEqual([
      "auth",
      "status",
      "--hostname",
      "github.com",
      "--active",
    ]);
    expect(calls[1]).toContain("example/private");
    expect(result).toMatchObject({
      authRequired: false,
      updateAvailable: true,
      latestVersion: "1.11.58",
      releaseName: "NGT 1.11.58",
      releaseNotes: "Correzioni e miglioramenti",
      downloadSize: 96_000_000,
    });
    expect(calls[1]).toContain("tagName,name,body,url,publishedAt,assets");
  });

  it("does not offer a release without both the archive and checksum", async () => {
    const { root } = await studioRoot();
    const result = await checkStudioUpdate({
      root,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            tag_name: "v1.11.58",
            assets: [
              { name: "ngt-studio-windows-v1.11.58.zip" },
              { name: "ngt-studio-windows-v1.11.58.zip.sha256" },
            ],
          }),
          { status: 200 },
        ),
    });
    expect(result).toMatchObject({ updateAvailable: false });
  });

  it("reports public Release API network errors", async () => {
    const { root } = await studioRoot();
    await expect(
      checkStudioUpdate({
        root,
        fetchImpl: async () => {
          throw new Error("connection timed out");
        },
      }),
    ).rejects.toThrow("connection timed out");
  });

  it("shows an unreadable saved state as requiring verification", async () => {
    const { root, installRoot } = await studioRoot();
    await writeFile(path.join(installRoot, "update-status.json"), "{broken");

    await expect(getStudioUpdateStatus(root)).resolves.toMatchObject({
      status: "verifying-task",
      manualReview: true,
    });
  });

  it("does not trust an old checking task when its identified process is gone", async () => {
    const { root, installRoot } = await studioRoot();
    await writeFile(
      path.join(installRoot, "update-status.json"),
      JSON.stringify({
        status: "checking",
        stage: "checking",
        updateId: "0bd7d5ac-4cd6-4a7e-9fd4-d11c136caf16",
        executorPid: 4242,
        executorConfirmed: true,
        updatedAt: "2020-01-01T00:00:00.000Z",
      }),
    );

    await expect(
      getStudioUpdateStatus(root, { inspect: async () => false }),
    ).resolves.toMatchObject({
      status: "interrupted",
      previousStatus: "checking",
      currentVersion: "1.11.57",
      manualReview: true,
    });
  });

  it("allows retry after a verified pre-mutation interruption", async () => {
    const { root, installRoot } = await studioRoot();
    const updateId = "0bd7d5ac-4cd6-4a7e-9fd4-d11c136caf16";
    const lockFile = path.join(installRoot, "update.lock");
    await Promise.all([
      writeFile(
        lockFile,
        JSON.stringify({
          updateId,
          createdAt: "2020-01-01T00:00:00.000Z",
        }),
      ),
      writeFile(
        path.join(installRoot, "update-status.json"),
        JSON.stringify({
          status: "downloading",
          stage: "downloading",
          updateId,
          previousVersion: "1.11.57",
          executorConfirmed: true,
          updatedAt: "2020-01-01T00:00:00.000Z",
        }),
      ),
    ]);

    await expect(
      startStudioUpdate({
        root,
        inspect: async () => false,
      }),
    ).resolves.toMatchObject({ status: "checking" });
    const nextLock = JSON.parse(await readFile(lockFile, "utf8")) as {
      updateId: string;
    };
    expect(nextLock.updateId).not.toBe(updateId);
  });

  it("blocks retry after an interrupted installation stage", async () => {
    const { root, installRoot } = await studioRoot();
    await writeFile(
      path.join(installRoot, "update-status.json"),
      JSON.stringify({
        status: "installing",
        stage: "installing",
        updateId: "0bd7d5ac-4cd6-4a7e-9fd4-d11c136caf16",
        previousVersion: "1.11.57",
        executorConfirmed: true,
        updatedAt: "2020-01-01T00:00:00.000Z",
      }),
    );

    await expect(
      startStudioUpdate({ root, inspect: async () => false }),
    ).rejects.toThrow("studio_update_needs_manual_review");
    await expect(
      getStudioUpdateStatus(root, { inspect: async () => false }),
    ).resolves.toMatchObject({
      status: "interrupted",
      manualReview: true,
    });
  });

  it("blocks retry when the maintenance marker is damaged or belongs to another task", async () => {
    const { root, installRoot } = await studioRoot();
    const updateId = "0bd7d5ac-4cd6-4a7e-9fd4-d11c136caf16";
    await Promise.all([
      writeFile(
        path.join(installRoot, "update-status.json"),
        JSON.stringify({
          status: "downloading",
          stage: "downloading",
          updateId,
          previousVersion: "1.11.57",
        }),
      ),
      writeFile(
        path.join(installRoot, "update-maintenance.json"),
        JSON.stringify({ updateId: "ba4e7a2e-5d35-4f8f-9f64-084d254c660a" }),
      ),
    ]);

    await expect(
      startStudioUpdate({ root, inspect: async () => false }),
    ).rejects.toThrow("studio_update_needs_manual_review");
    await expect(getStudioUpdateStatus(root)).resolves.toMatchObject({
      status: "verifying-task",
      manualReview: true,
    });
  });

  it("does not treat a reported completion as success unless the running version matches", async () => {
    const { root, installRoot } = await studioRoot();
    await writeFile(
      path.join(installRoot, "update-status.json"),
      JSON.stringify({
        status: "complete",
        updateId: "0bd7d5ac-4cd6-4a7e-9fd4-d11c136caf16",
        targetVersion: "1.11.58",
        latestVersion: "v1.11.58",
      }),
    );

    await expect(getStudioUpdateStatus(root)).resolves.toMatchObject({
      status: "interrupted",
      actualVersion: "1.11.57",
      manualReview: true,
    });
  });

  it("does not report completion until the updater lock is released", async () => {
    const { root, installRoot } = await studioRoot();
    const updateId = "0bd7d5ac-4cd6-4a7e-9fd4-d11c136caf16";
    await Promise.all([
      writeFile(
        path.join(installRoot, "update.lock"),
        JSON.stringify({
          updateId,
          executorPid: 4242,
          executorPath: path.join(
            path.dirname(installRoot),
            "tools",
            "NGTUpdater.exe",
          ),
          createdAt: "2020-01-01T00:00:00.000Z",
        }),
      ),
      writeFile(
        path.join(installRoot, "update-status.json"),
        JSON.stringify({
          status: "complete",
          updateId,
          targetVersion: "1.11.58",
          actualVersion: "1.11.58",
        }),
      ),
      writeFile(
        path.join(root, "studio-release.json"),
        JSON.stringify({ version: "1.11.58" }),
      ),
    ]);

    await expect(
      getStudioUpdateStatus(root, { inspect: async () => true }),
    ).resolves.toMatchObject({
      status: "verifying-task",
      manualReview: false,
    });
    await expect(
      getStudioUpdateStatus(root, {
        inspect: async () => false,
        mutationMutex: async () => {
          throw new Error("Nested Rust mutex would deadlock cleanup");
        },
      }),
    ).resolves.toMatchObject({ status: "complete" });
    await expect(
      readFile(path.join(installRoot, "update.lock")),
    ).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("does not claim a rollback is verified without a recorded previous version", async () => {
    const { root, installRoot } = await studioRoot();
    await writeFile(
      path.join(installRoot, "update-status.json"),
      JSON.stringify({
        status: "failed",
        recoveryStatus: "succeeded",
        updateId: "0bd7d5ac-4cd6-4a7e-9fd4-d11c136caf16",
      }),
    );

    await expect(getStudioUpdateStatus(root)).resolves.toMatchObject({
      status: "failed",
      recoveryStatus: "failed",
      currentVersion: "1.11.57",
      actualVersion: "1.11.57",
      manualReview: true,
      recoveryMessage:
        "The previous version was not recorded, so the rollback cannot be verified.",
    });
  });

  it("keeps a verified manual-install supersession informational and opens the old task log", async () => {
    const { root, installRoot } = await studioRoot();
    const previousUpdateId = "0bd7d5ac-4cd6-4a7e-9fd4-d11c136caf16";
    const logs = path.join(path.dirname(installRoot), "logs");
    await mkdir(logs, { recursive: true });
    await Promise.all([
      writeFile(
        path.join(installRoot, "update-status.json"),
        JSON.stringify({
          status: "superseded",
          updateId: previousUpdateId,
          previousUpdateId,
          previousStatus: "queued",
          manualInstallId: "ce931cdf-1b06-40a2-a356-14c17e08dfb2",
          currentVersion: "1.11.57",
          actualVersion: "1.11.57",
        }),
      ),
      writeFile(
        path.join(logs, `update-${previousUpdateId}.log`),
        "old queued task was superseded after a verified manual install",
      ),
    ]);

    await expect(getStudioUpdateStatus(root)).resolves.toMatchObject({
      status: "superseded",
      previousStatus: "queued",
      currentVersion: "1.11.57",
    });
    await expect(getStudioUpdateLog(root)).resolves.toContain(
      "old queued task was superseded",
    );
  });

  it("starts the next update after a verified installation superseded a failed recovery", async () => {
    const { root, installRoot } = await studioRoot();
    await writeFile(
      path.join(installRoot, "update-status.json"),
      JSON.stringify({
        status: "superseded",
        previousStatus: "failed",
        previousUpdateId: "0bd7d5ac-4cd6-4a7e-9fd4-d11c136caf16",
        manualInstallId: "manual-repair",
        currentVersion: "1.11.57",
        actualVersion: "1.11.57",
        manualReview: false,
      }),
    );
    await expect(
      startStudioUpdate({ root, inspect: async () => false }),
    ).resolves.toMatchObject({ status: "checking" });
  });

  it("keeps a stale lock while its updater identity is still alive", async () => {
    const { root, installRoot } = await studioRoot();
    const updateId = "0bd7d5ac-4cd6-4a7e-9fd4-d11c136caf16";
    const lockFile = path.join(installRoot, "update.lock");
    await writeFile(
      lockFile,
      JSON.stringify({
        updateId,
        executorPid: 4242,
        createdAt: "2020-01-01T00:00:00.000Z",
      }),
    );
    await writeFile(
      path.join(installRoot, "update-status.json"),
      JSON.stringify({ status: "running", updateId, executorPid: 4242 }),
    );

    await expect(
      startStudioUpdate({ root, inspect: async () => true }),
    ).rejects.toThrow("studio_update_in_progress");
    await expect(readFile(lockFile, "utf8")).resolves.toContain(updateId);
  });

  it("fails closed on a queued v2.0.11-era task after the active release advances", async () => {
    const { root, installRoot } = await studioRoot();
    const updateId = "0bd7d5ac-4cd6-4a7e-9fd4-d11c136caf16";
    await Promise.all([
      writeFile(
        path.join(root, "studio-release.json"),
        JSON.stringify({ version: "2.0.15" }),
      ),
      writeFile(
        path.join(installRoot, "update-status.json"),
        JSON.stringify({
          status: "queued",
          updateId,
          previousVersion: "2.0.11",
          targetVersion: "2.0.12",
        }),
      ),
    ]);

    await expect(
      getStudioUpdateStatus(root, { inspect: async () => false }),
    ).resolves.toMatchObject({
      status: "interrupted",
      stage: "queued",
      currentVersion: "2.0.15",
      previousVersion: "2.0.11",
      manualReview: true,
    });
  });

  it("starts only one updater when concurrent requests reclaim the same stale lock", async () => {
    const { root, installRoot } = await studioRoot();
    const updateId = "0bd7d5ac-4cd6-4a7e-9fd4-d11c136caf16";
    const lockFile = path.join(installRoot, "update.lock");
    await writeFile(
      lockFile,
      JSON.stringify({
        updateId,
        createdAt: "2020-01-01T00:00:00.000Z",
      }),
    );
    await writeFile(
      path.join(installRoot, "update-status.json"),
      JSON.stringify({
        status: "downloading",
        stage: "downloading",
        updateId,
        previousVersion: "1.11.57",
        executorConfirmed: true,
        updatedAt: "2020-01-01T00:00:00.000Z",
      }),
    );

    let launchCount = 0;
    const inspect = async () => false;
    const managerCommand = managerCommandFor((args) => {
      if (args[0] === "start-update") launchCount += 1;
    });

    const results = await Promise.allSettled([
      startStudioUpdate({ root, inspect, managerCommand }),
      startStudioUpdate({ root, inspect, managerCommand }),
    ]);

    expect(launchCount).toBe(1);
    expect(
      results.filter((result) => result.status === "fulfilled"),
    ).toHaveLength(1);
    expect(
      results.filter((result) => result.status === "rejected"),
    ).toHaveLength(1);
  });

  it("starts only one updater when concurrent requests find no prior lock", async () => {
    const { root } = await studioRoot();
    let launchCount = 0;
    const results = await Promise.allSettled([
      startStudioUpdate({
        root,
        inspect: async () => false,
        managerCommand: managerCommandFor((args) => {
          if (args[0] === "start-update") launchCount += 1;
        }),
      }),
      startStudioUpdate({
        root,
        inspect: async () => false,
        managerCommand: managerCommandFor((args) => {
          if (args[0] === "start-update") launchCount += 1;
        }),
      }),
    ]);

    expect(launchCount).toBe(1);
    expect(
      results.filter((result) => result.status === "fulfilled"),
    ).toHaveLength(1);
    expect(
      results.filter((result) => result.status === "rejected"),
    ).toHaveLength(1);
  });

  it("leaves update state unchanged when the manager rejects a reservation", async () => {
    const { root, installRoot } = await studioRoot();
    await expect(
      startStudioUpdate({
        root,
        managerCommand: async (_installRoot, args) => {
          if (args[0] === "reserve-update")
            throw new Error("reservation rejected");
          throw new Error("unexpected manager command");
        },
      }),
    ).rejects.toThrow("reservation rejected");
    await expect(
      readFile(path.join(installRoot, "update-status.json"), "utf8"),
    ).rejects.toMatchObject({ code: "ENOENT" });
    await expect(
      readFile(path.join(installRoot, "update.lock"), "utf8"),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("fails closed when an update lock is malformed", async () => {
    const { root, installRoot } = await studioRoot();
    await writeFile(path.join(installRoot, "update.lock"), "not-json");

    const result = await getStudioUpdateStatus(root, {
      inspect: async () => false,
    });

    expect(result.status).toBe("verifying-task");
    expect(result.manualReview).toBe(true);
  });

  it("does not report completion while the maintenance marker remains", async () => {
    const { root, installRoot } = await studioRoot();
    const updateId = "0bd7d5ac-4cd6-4a7e-9fd4-d11c136caf16";
    const maintenance = path.join(installRoot, "update-maintenance.json");
    await Promise.all([
      writeFile(
        path.join(installRoot, "update-status.json"),
        JSON.stringify({
          status: "complete",
          updateId,
          targetVersion: "1.11.57",
          actualVersion: "1.11.57",
        }),
      ),
      writeFile(maintenance, JSON.stringify({ updateId })),
    ]);

    await expect(getStudioUpdateStatus(root)).resolves.toMatchObject({
      status: "verifying-task",
      manualReview: true,
    });
    await expect(readFile(maintenance, "utf8")).resolves.toContain(updateId);
  });

  it("preserves the manager's recorded startup failure", async () => {
    const { root, installRoot } = await studioRoot();
    const managerCommand = async (
      actualInstallRoot: string,
      args: string[],
    ) => {
      if (args[0] === "reserve-update")
        return managerCommandFor()(actualInstallRoot, args);
      if (args[0] === "start-update") {
        await writeFile(
          path.join(actualInstallRoot, "state", "update-status.json"),
          JSON.stringify({
            status: "failed",
            stage: "starting",
            updateId: args[1],
            message:
              "Unable to start the Rust updater: simulated spawn failure",
          }),
        );
        await rm(path.join(actualInstallRoot, "state", "update.lock"));
        throw new Error(
          "Unable to start the Rust updater: simulated spawn failure",
        );
      }
      throw new Error("unexpected manager command");
    };
    await expect(
      startStudioUpdate({
        root,
        inspect: async () => false,
        managerCommand,
      }),
    ).rejects.toThrow(
      "Unable to start the Rust updater: simulated spawn failure",
    );
    await expect
      .poll(async () => {
        const status = JSON.parse(
          await readFile(path.join(installRoot, "update-status.json"), "utf8"),
        ) as { status: string };
        return status.status;
      })
      .toBe("failed");
    await expect(
      readFile(path.join(installRoot, "update.lock"), "utf8"),
    ).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("reads the Rust manager's installer failure stage and diagnostics", async () => {
    const { root, installRoot } = await studioRoot();
    const installerFailure =
      "Inno Setup exited with code 23. See update-setup.inno.log and install-preflight.log.";
    await writeFile(
      path.join(installRoot, "update-status.json"),
      JSON.stringify({
        status: "failed",
        stage: "installing",
        failedStage: "installing",
        updateId: "0bd7d5ac-4cd6-4a7e-9fd4-d11c136caf16",
        previousVersion: "1.11.57",
        actualVersion: "1.11.57",
        message: installerFailure,
      }),
    );
    const status = await getStudioUpdateStatus(root);
    expect(status).toMatchObject({
      status: "failed",
      stage: "installing",
      failedStage: "installing",
      message: installerFailure,
    });
  });

  it("redacts tokens from diagnostic logs read from an isolated install root", async () => {
    const { root, installRoot } = await studioRoot();
    const updateId = "0bd7d5ac-4cd6-4a7e-9fd4-d11c136caf16";
    const logs = path.join(path.dirname(installRoot), "logs");
    await mkdir(logs);
    await writeFile(
      path.join(installRoot, "update-status.json"),
      JSON.stringify({
        status: "complete",
        updateId,
        targetVersion: "1.11.57",
        latestVersion: "1.11.57",
        actualVersion: "1.11.57",
      }),
    );
    await writeFile(
      path.join(logs, `update-${updateId}.log`),
      "failed request token: ghp_123456789012345678901234567890123456\n",
    );

    const log = await getStudioUpdateLog(root);
    expect(log).toContain("[redacted]");
    expect(log).not.toContain("ghp_");
  });

  it("advances browser authorization and verifies private release access", async () => {
    const { root, installRoot } = await studioRoot();
    const child = authProcess();
    const launches: { executable: string; args: string[] }[] = [];
    const calls: string[][] = [];
    await startGitHubLogin({
      root,
      checkCredentialStore: async () => undefined,
      launch: (executable, args) => {
        launches.push({ executable, args });
        return child.process;
      },
      run: async (_executable, args) => {
        calls.push(args);
        return { stdout: "", stderr: "" };
      },
    });
    expect(launches[0].executable).toBe(path.join(root, "runtime", "gh.exe"));
    expect(launches[0].args).toContain("--clipboard");
    expect(launches[0].args).toContain("--web");
    expect(launches[0].args).not.toContain("--scopes");
    expect(child.input()).toBe("\n\n");

    child.process.stderr.write(
      "First copy your one-time code: ABCD-1234\nPress Enter to open https://github.com/login/device in your browser...",
    );
    await expect
      .poll(() => getGitHubLoginStatus(root))
      .toMatchObject({
        status: "waiting",
        userCode: "ABCD-1234",
        verificationUrl: "https://github.com/login/device",
      });
    child.emit("close", 0);
    await expect
      .poll(() => getGitHubLoginStatus(root))
      .toMatchObject({
        status: "success",
      });
    expect(calls[0]).toEqual([
      "auth",
      "status",
      "--hostname",
      "github.com",
      "--active",
    ]);
    expect(calls[1]).toContain("JayWangsj/ngt1");

    const managerCommands: string[][] = [];
    await startStudioUpdate({
      root,
      managerCommand: managerCommandFor((args) => managerCommands.push(args)),
    });
    expect(managerCommands.map(([command]) => command)).toEqual([
      "reserve-update",
      "start-update",
    ]);
    const status = JSON.parse(
      await readFile(path.join(installRoot, "update-status.json"), "utf8"),
    ) as { status: string; executorPath: string };
    expect(status.status).toBe("checking");
    expect(status.executorPath).toBe(
      path.join(path.dirname(installRoot), "tools", "NGTUpdater.exe"),
    );
    await expect(startStudioUpdate({ root })).rejects.toThrow(
      "studio_update_in_progress",
    );
  });

  it("reports the GitHub CLI reason when authorization fails", async () => {
    const { root } = await studioRoot();
    const child = authProcess();
    await startGitHubLogin({
      root,
      checkCredentialStore: async () => undefined,
      launch: () => child.process,
    });
    child.process.stderr.write("failed to open browser: no default app\n");
    child.emit("close", 1);

    await expect
      .poll(() => getGitHubLoginStatus(root))
      .toMatchObject({
        status: "failed",
        message: "failed to open browser: no default app",
        verificationUrl: "https://github.com/login/device",
      });
  });

  it("does not start browser authorization when credential storage is unavailable", async () => {
    const { root } = await studioRoot();
    let launchCount = 0;

    await expect(
      startGitHubLogin({
        root,
        checkCredentialStore: async () => {
          throw new Error("Windows Credential Manager is unavailable.");
        },
        launch: () => {
          launchCount += 1;
          return authProcess().process;
        },
      }),
    ).rejects.toThrow("Windows Credential Manager is unavailable.");
    expect(launchCount).toBe(0);
  });

  it("accepts an externally managed fine-grained token after verifying release read access", async () => {
    const { root } = await studioRoot();
    const previousToken = process.env.GH_TOKEN;
    process.env.GH_TOKEN = "test-only-token";
    const calls: string[][] = [];
    try {
      const status = await startGitHubLogin({
        root,
        checkCredentialStore: async () => {
          throw new Error("Should not access the credential store.");
        },
        launch: () => {
          throw new Error("Should not open browser authorization.");
        },
        run: async (_executable, args) => {
          calls.push(args);
          return { stdout: "", stderr: "" };
        },
      });
      expect(status.status).toBe("success");
      expect(calls[0]).toEqual([
        "auth",
        "status",
        "--hostname",
        "github.com",
        "--active",
      ]);
      expect(calls[1]).toContain("JayWangsj/ngt1");
    } finally {
      if (previousToken === undefined) delete process.env.GH_TOKEN;
      else process.env.GH_TOKEN = previousToken;
    }
  });

  it("does not report success without private repository access", async () => {
    const { root } = await studioRoot();
    const child = authProcess();
    await startGitHubLogin({
      root,
      checkCredentialStore: async () => undefined,
      launch: () => child.process,
      run: async (_executable, args) => {
        if (args[0] === "release") throw new Error("HTTP 404: Not Found");
        return { stdout: "", stderr: "" };
      },
    });
    child.emit("close", 0);

    await expect
      .poll(() => getGitHubLoginStatus(root))
      .toMatchObject({
        status: "failed",
        message:
          "GitHub authorization completed, but the private repository is not accessible: HTTP 404: Not Found",
      });
  });
});

it.each(["running", "failed"])(
  "reconciles a rolled-back transaction with saved %s status through the manager",
  async (savedStatus) => {
    const { root, installRoot } = await studioRoot();
    const id = "00000000-0000-4000-8000-000000000001";
    await writeFile(
      path.join(installRoot, "transaction.json"),
      JSON.stringify({ operationId: id, stage: "rolled-back" }),
    );
    await writeFile(
      path.join(installRoot, "update-status.json"),
      JSON.stringify({
        updateId: id,
        status: savedStatus,
        stage: "installing",
        previousVersion: "1.11.57",
        executorConfirmed: true,
        executorPid: 4242,
        updatedAt: new Date().toISOString(),
      }),
    );
    const waiting = await getStudioUpdateStatus(root, {
      inspect: async () => true,
      managerCommand: async () => {
        throw new Error("must not reconcile a live executor");
      },
    });
    expect(waiting).toMatchObject({
      status: "verifying-task",
      executorAlive: true,
    });
    let calls = 0;
    const result = await getStudioUpdateStatus(root, {
      inspect: async () => false,
      managerCommand: async (_root, args) => {
        expect(args).toEqual(["reconcile-update"]);
        calls++;
        await writeFile(
          path.join(installRoot, "update-status.json"),
          JSON.stringify({
            updateId: id,
            status: "failed",
            recoveryStatus: "succeeded",
            previousVersion: "1.11.57",
            actualVersion: "1.11.57",
          }),
        );
        return "reconciled";
      },
    });
    expect(calls).toBe(1);
    expect(result).toMatchObject({
      status: "failed",
      recoveryStatus: "succeeded",
      currentVersion: "1.11.57",
    });
  },
);

it("keeps recovery protected when manager verification fails", async () => {
  const { root, installRoot } = await studioRoot();
  const id = "00000000-0000-4000-8000-000000000001";
  await writeFile(
    path.join(installRoot, "transaction.json"),
    JSON.stringify({ operationId: id, stage: "rolled-back" }),
  );
  const saved = JSON.stringify({
    updateId: id,
    status: "running",
    stage: "installing",
  });
  await writeFile(path.join(installRoot, "update-status.json"), saved);
  const result = await getStudioUpdateStatus(root, {
    inspect: async () => false,
    managerCommand: async () => {
      throw new Error("health mismatch");
    },
  });
  expect(result).toMatchObject({
    status: "verifying-task",
    manualReview: true,
  });
  expect(
    await readFile(path.join(installRoot, "update-status.json"), "utf8"),
  ).toBe(saved);
});
