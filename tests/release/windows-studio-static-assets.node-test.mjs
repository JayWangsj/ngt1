import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { spawn, spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { verifyWindowsStudioStaticAssets } from "../../scripts/verify-windows-studio-static-assets.mjs";

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

for (const distDir of [".next", ".local/candidate-build"]) {
  test(`packaged startup validates ${distDir} without starting a server`, async (t) => {
    const fixture = await makeFixture(t);
    const standalone = path.join(fixture.root, ".next/standalone");
    if (distDir !== ".next") {
      await mkdir(path.dirname(path.join(standalone, distDir)), {
        recursive: true,
      });
      await rename(
        path.join(standalone, ".next"),
        path.join(standalone, distDir),
      );
    }
    await writeFile(
      path.join(standalone, "server.js"),
      `const nextConfig = ${JSON.stringify({ distDir })}\n\nprocess.env.__NEXT_PRIVATE_STANDALONE_CONFIG = JSON.stringify(nextConfig);\nthrow new Error("Server must not start during verification");`,
    );
    const scripts = path.join(fixture.root, "scripts");
    await mkdir(scripts);
    for (const name of [
      "start.mjs",
      "verify-windows-studio-static-assets.mjs",
    ]) {
      await copyFile(
        new URL(`../../scripts/${name}`, import.meta.url),
        path.join(scripts, name),
      );
    }
    const result = spawnSync(
      process.execPath,
      [path.join(scripts, "start.mjs"), "--verify-only"],
      {
        cwd: fixture.root,
        env: {
          ...process.env,
          NGT_STUDIO_ROOT: fixture.root,
          NGT_ENV_FILE: path.join(fixture.root, "missing.env"),
        },
        encoding: "utf8",
        timeout: 10000,
        windowsHide: true,
      },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Packaged application startup verified/);
  });
}

async function makeFixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), "ngt-static-assets-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const buildDirectory = path.join(root, ".next");
  const standaloneRoot = path.join(buildDirectory, "standalone");
  const standaloneBuildDirectory = path.join(standaloneRoot, ".next");
  const paths = [
    [
      path.join(buildDirectory, "static", "chunks", "app.js"),
      Buffer.from("app chunk"),
    ],
    [
      path.join(standaloneBuildDirectory, "static", "chunks", "app.js"),
      Buffer.from("app chunk"),
    ],
    [path.join(root, "public", "brand.svg"), Buffer.from("brand")],
    [path.join(standaloneRoot, "public", "brand.svg"), Buffer.from("brand")],
  ];
  for (const [file, bytes] of paths) {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, bytes);
  }
  const metadata = {
    files: {
      ".next/static/chunks/app.js": hash(Buffer.from("app chunk")),
      "public/brand.svg": hash(Buffer.from("brand")),
    },
  };
  await writeFile(
    path.join(root, "studio-release.json"),
    JSON.stringify(metadata),
  );
  const verify = () =>
    verifyWindowsStudioStaticAssets({
      projectRoot: root,
      buildDirectory,
      standaloneBuildDirectory,
      standaloneRoot,
    });
  return { root, paths, verify };
}

test("repeated and concurrent startup verification is read-only", async (t) => {
  const fixture = await makeFixture(t);
  await fixture.verify();
  const before = await Promise.all(
    fixture.paths.map(([file]) => readFile(file)),
  );
  await Promise.all(Array.from({ length: 4 }, () => fixture.verify()));
  const after = await Promise.all(
    fixture.paths.map(([file]) => readFile(file)),
  );
  assert.deepEqual(after, before);
});

test("startup rejects missing, extra, or corrupt standalone assets", async (t) => {
  const fixture = await makeFixture(t);
  await rm(fixture.paths[1][0]);
  await assert.rejects(fixture.verify(), /file inventory does not match/);

  await writeFile(fixture.paths[1][0], "corrupted");
  await assert.rejects(fixture.verify(), /failed release integrity validation/);

  await writeFile(
    path.join(fixture.root, ".next/standalone/.next/static/extra.js"),
    "extra",
  );
  await assert.rejects(fixture.verify(), /file inventory does not match/);
});

test("startup rejects missing release manifest entries and empty static builds", async (t) => {
  const fixture = await makeFixture(t);
  await writeFile(
    path.join(fixture.root, "studio-release.json"),
    JSON.stringify({ files: {} }),
  );
  await assert.rejects(fixture.verify(), /manifest is missing static asset/);

  const emptyFixture = await makeFixture(t);
  await rm(emptyFixture.paths[0][0]);
  await rm(emptyFixture.paths[1][0]);
  await writeFile(
    path.join(emptyFixture.root, "studio-release.json"),
    JSON.stringify({
      files: { "public/brand.svg": hash(Buffer.from("brand")) },
    }),
  );
  await assert.rejects(emptyFixture.verify(), /no static assets/);
});

test("startup rejects files removed from both copies but still listed in the manifest", async (t) => {
  const fixture = await makeFixture(t);
  await rm(fixture.paths[0][0]);
  await rm(fixture.paths[1][0]);
  await assert.rejects(
    fixture.verify(),
    /Release manifest \.next\/static file inventory does not match the build/,
  );
});

test("startup accepts equivalent Windows paths with different letter case", async (t) => {
  if (process.platform !== "win32")
    return t.skip("Windows path comparison only");
  const fixture = await makeFixture(t);
  await verifyWindowsStudioStaticAssets({
    projectRoot: fixture.root.toUpperCase(),
    buildDirectory: path.join(fixture.root, ".next"),
    standaloneBuildDirectory: path.join(fixture.root, ".next/standalone/.next"),
    standaloneRoot: path.join(fixture.root, ".next/standalone"),
  });
});

for (const mode of ["shutdown", "exit-zero", "exit-error"]) {
  test(
    "packaged wrapper releases an open control pipe after " + mode,
    async (t) => {
      const fixture = await makeFixture(t);
      const scripts = path.join(fixture.root, "scripts");
      await mkdir(scripts);
      for (const name of [
        "start.mjs",
        "next-shutdown-bridge.cjs",
        "verify-windows-studio-static-assets.mjs",
      ])
        await copyFile(
          new URL("../../scripts/" + name, import.meta.url),
          path.join(scripts, name),
        );
      await writeFile(
        path.join(fixture.root, ".next/standalone/server.js"),
        'const nextConfig = {"distDir":".next"}\n\nprocess.env.__NEXT_PRIVATE_STANDALONE_CONFIG = JSON.stringify(nextConfig);\n' +
          (mode === "shutdown"
            ? 'process.on("SIGTERM", () => process.exit(0)); setInterval(() => {}, 1000);'
            : "setTimeout(() => process.exit(" +
              (mode === "exit-error" ? 7 : 0) +
              "), 100);") +
          '\nconsole.log("fixture-ready");',
      );
      const child = spawn(process.execPath, [path.join(scripts, "start.mjs")], {
        cwd: fixture.root,
        windowsHide: true,
        env: {
          ...process.env,
          NGT_STUDIO_ROOT: fixture.root,
          NGT_ENV_FILE: path.join(fixture.root, "missing.env"),
        },
        stdio: ["pipe", "pipe", "pipe"],
      });
      const result = await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
          child.kill();
          resolve("timeout");
        }, 3000);
        child.once("error", (error) => {
          clearTimeout(timeout);
          reject(error);
        });
        child.once("close", (code) => {
          clearTimeout(timeout);
          resolve(code);
        });
        child.stdout.on("data", (bytes) => {
          if (mode === "shutdown" && bytes.toString().includes("fixture-ready"))
            child.stdin.write("shutdown\nshutdown\n");
        });
      });
      assert.equal(result, mode === "exit-error" ? 7 : 0);
    },
  );
}
