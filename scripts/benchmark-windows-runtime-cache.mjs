import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { resolvePostgresRuntime } from "./postgres-runtime.mjs";

if (process.platform !== "win32") throw Error("Run on Windows.");
const baseline = process.argv[2] ?? "HEAD";
const root = resolve(".local");
await mkdir(root, { recursive: true });
const fixture = await mkdtemp(join(root, "runtime-cache-benchmark-中文-"));
const previous = process.cwd();
const previousRoot = process.env.NGT_MANAGER_ROOT;
let cache;
try {
  const baselineModule = join(fixture, "baseline.mjs");
  await writeFile(
    baselineModule,
    execFileSync("git", ["show", `${baseline}:scripts/postgres-runtime.mjs`]),
  );
  const { resolvePostgresRuntime: resolveBaseline } = await import(
    pathToFileURL(baselineModule).href
  );
  const files = [
    "bin/postgres.exe",
    ...Array.from({ length: 1023 }, (_, i) => `share/file-${i}`),
  ];
  for (const dir of ["bin", "share"])
    await mkdir(join(fixture, "runtime/postgres", dir), { recursive: true });
  for (const file of files)
    await writeFile(
      join(fixture, "runtime/postgres", file),
      "runtime benchmark",
    );
  await writeFile(
    join(fixture, "studio-release.json"),
    JSON.stringify({
      files: Object.fromEntries(
        files.map((file) => [`runtime/postgres/${file}`, "a".repeat(64)]),
      ),
    }),
  );
  process.chdir(fixture);
  process.env.NGT_MANAGER_ROOT = fixture;
  ({ cache } = await resolvePostgresRuntime());
  const samples = [[], []];
  for (let i = 0; i < 35; i++) {
    for (const side of i % 2 ? [1, 0] : [0, 1]) {
      const start = performance.now();
      await (side ? resolvePostgresRuntime : resolveBaseline)();
      if (i >= 5) samples[side].push(performance.now() - start);
    }
  }
  const summarize = (times) => {
    times.sort((a, b) => a - b);
    return { medianMs: Math.round(times[14]), p95Ms: Math.round(times[28]) };
  };
  console.log(
    JSON.stringify({
      baseline,
      files: files.length,
      samples: 30,
      before: summarize(samples[0]),
      after: summarize(samples[1]),
    }),
  );
} finally {
  process.chdir(previous);
  if (previousRoot === undefined) delete process.env.NGT_MANAGER_ROOT;
  else process.env.NGT_MANAGER_ROOT = previousRoot;
  if (dirname(resolve(fixture)) !== root)
    throw Error("Unexpected benchmark fixture path.");
  await rm(fixture, { recursive: true, force: true });
  if (
    cache &&
    dirname(resolve(cache)) === resolve(tmpdir()) &&
    /^ngt-pg-[0-9a-f]{10}-[0-9a-f]{12}$/.test(basename(cache))
  ) {
    await rm(cache, { recursive: true, force: true });
  }
}
