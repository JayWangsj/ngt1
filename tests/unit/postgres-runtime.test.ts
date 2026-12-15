import { basename } from "node:path";
import { describe, expect, it } from "vitest";
import { resolvePostgresRuntime } from "../../scripts/postgres-runtime.mjs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { tmpdir } from "node:os";

describe.skipIf(process.platform !== "win32")("PostgreSQL runtime", () => {
  it("uses a filesystem-safe cache name when no release manifest is present", async () => {
    const previousManagerRoot = process.env.NGT_MANAGER_ROOT;
    delete process.env.NGT_MANAGER_ROOT;

    try {
      const { cache } = await resolvePostgresRuntime();
      expect(basename(cache)).toMatch(/^ngt-pg-[a-f0-9]{10}-[a-f0-9]{12}$/i);
    } finally {
      if (previousManagerRoot === undefined)
        delete process.env.NGT_MANAGER_ROOT;
      else process.env.NGT_MANAGER_ROOT = previousManagerRoot;
    }
  });

  it("copies a Unicode runtime only on cache miss and reports bounded preparation timings", async () => {
    const previousDirectory = process.cwd();
    const previousRoot = process.env.NGT_MANAGER_ROOT;
    await mkdir(resolve(".local"), { recursive: true });
    const fixture = await mkdtemp(
      resolve(".local/startup-runtime-中文 space-"),
    );
    let cache: string | undefined;
    try {
      await mkdir(join(fixture, "runtime/postgres/bin"), { recursive: true });
      const files = [
        "postgres.exe",
        "pg_ctl.exe",
        "initdb.exe",
        ...Array.from({ length: 32 }, (_, index) => `runtime-${index}.dll`),
      ];
      for (const name of files)
        await writeFile(
          join(fixture, "runtime/postgres/bin", name),
          "test runtime",
        );
      process.chdir(fixture);
      process.env.NGT_MANAGER_ROOT = fixture;
      await writeFile(
        "studio-release.json",
        JSON.stringify({
          files: Object.fromEntries(
            files.map((name) => [
              "runtime/postgres/bin/" + name,
              "a".repeat(64),
            ]),
          ),
        }),
      );
      const phases: string[] = [];
      const observe = (
        phase: string,
        metrics: { elapsedMs: number; phaseItemCount: number },
      ) => {
        phases.push(phase);
        expect(metrics.elapsedMs).toBeGreaterThanOrEqual(0);
        expect(metrics.phaseItemCount).toBe(files.length);
      };
      const first = await resolvePostgresRuntime(observe);
      cache = first.cache;
      expect(first.runtime).not.toContain("中文");
      expect(phases).toEqual([
        "runtime_manifest",
        "runtime_cache",
        "runtime_copy",
      ]);
      phases.length = 0;
      await resolvePostgresRuntime(observe);
      expect(phases).toEqual(["runtime_manifest", "runtime_cache"]);
      await rm(join(first.runtime, "bin/runtime-31.dll"));
      phases.length = 0;
      await resolvePostgresRuntime(observe);
      expect(phases).toContain("runtime_copy");
      expect(
        await readFile(join(first.runtime, "bin/runtime-31.dll"), "utf8"),
      ).toBe("test runtime");
      phases.length = 0;
      await writeFile(
        "studio-release.json",
        JSON.stringify({
          files: Object.fromEntries(
            files.map((name) => [
              "runtime/postgres/bin/" + name,
              "b".repeat(64),
            ]),
          ),
        }),
      );
      const next = await resolvePostgresRuntime(observe);
      expect(next.cache).not.toBe(first.cache);
      expect(phases).toContain("runtime_copy");
      if (!resolve(next.cache).startsWith(resolve(tmpdir()) + "\\ngt-pg-"))
        throw new Error("Unexpected test cache");
      await rm(next.cache, { recursive: true });
    } finally {
      process.chdir(previousDirectory);
      if (previousRoot === undefined) delete process.env.NGT_MANAGER_ROOT;
      else process.env.NGT_MANAGER_ROOT = previousRoot;
      if (cache) {
        if (!resolve(cache).startsWith(resolve(tmpdir()) + "\\ngt-pg-"))
          throw new Error("Unexpected test cache");
        await rm(cache, { recursive: true });
      }
      await rm(fixture, { recursive: true });
    }
  });
});
