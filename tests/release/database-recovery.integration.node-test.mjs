import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import {
  mkdtemp,
  mkdir,
  writeFile,
  rm,
  readdir,
  open,
  readFile,
} from "node:fs/promises";
import { join, dirname, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { createServer } from "node:net";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { probeDatabase } from "../../scripts/database-health.mjs";

test(
  "real Windows PostgreSQL outage, Prisma transaction admission and reconnection",
  { skip: process.platform !== "win32", timeout: 90000 },
  async (t) => {
    const require = createRequire(import.meta.url);
    const embedded = createRequire(require.resolve("embedded-postgres"));
    const native = resolve(
      dirname(embedded.resolve("@embedded-postgres/windows-x64")),
      "../native",
    );
    const { Client } = require("pg");
    const directory = await mkdtemp(join(tmpdir(), "ngt-recovery-pg-"));
    const data = join(directory, "postgres");
    const state = join(directory, "state/runtime");
    await mkdir(state, { recursive: true });
    const password = randomBytes(24).toString("hex");
    await writeFile(join(directory, "password.tmp"), password);
    const server = createServer();
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = server.address().port;
    await new Promise((resolve) => server.close(resolve));
    const connectionString = `postgresql://ngt:${password}@127.0.0.1:${port}/ngt_recovery_test`;
    let postgres;
    let db;
    const previous = Object.fromEntries(
      ["DATABASE_URL", "NGT_MANAGER_ROOT", "NGT_RUNTIME_RUN_ID"].map((key) => [
        key,
        process.env[key],
      ]),
    );
    async function run(exe, args) {
      await new Promise((resolve, reject) => {
        const stdout = [];
        const stderr = [];
        const child = spawn(join(native, "bin", exe), args, {
          windowsHide: true,
          stdio: ["ignore", "pipe", "pipe"],
        });
        child.stdout.on("data", (chunk) => stdout.push(chunk));
        child.stderr.on("data", (chunk) => stderr.push(chunk));
        child.once("error", reject);
        child.once("exit", (code) => {
          if (code === 0) return resolve();
          const output = Buffer.concat([...stdout, ...stderr])
            .toString("utf8")
            .trim();
          reject(
            new Error(
              `${exe} exited with ${code}${output ? `: ${output}` : ""}`,
            ),
          );
        });
      });
    }
    async function start() {
      const log = await open(join(directory, "postgres.log"), "a");
      postgres = spawn(
        join(native, "bin/postgres.exe"),
        ["-D", data, "-h", "127.0.0.1", "-p", String(port)],
        { windowsHide: true, stdio: ["ignore", "ignore", log.fd] },
      );
      await log.close();
      for (let n = 0; n < 100; n++) {
        if (
          (
            await probeDatabase(
              Client,
              connectionString.replace("ngt_recovery_test", "postgres"),
              500,
            )
          ).ok
        )
          return;
        if (postgres.exitCode !== null)
          throw new Error("fixture PostgreSQL exited before readiness");
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      const logText = await readFile(join(directory, "postgres.log"), "utf8");
      throw new Error(
        `fixture PostgreSQL did not become ready${logText ? `: ${logText.trim()}` : ""}`,
      );
    }
    async function stop() {
      if (postgres && postgres.exitCode === null)
        await run("pg_ctl.exe", ["-D", data, "-m", "fast", "-w", "stop"]);
    }
    t.after(async () => {
      await db?.$disconnect();
      await stop();
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      // This directory was created above solely for this test.
      assert.ok(directory.startsWith(join(tmpdir(), "ngt-recovery-pg-")));
      await rm(directory, { recursive: true, force: true });
    });
    await run("initdb.exe", [
      "-D",
      data,
      "-U",
      "ngt",
      "--auth=password",
      "--pwfile",
      join(directory, "password.tmp"),
      "--encoding=UTF8",
      "--locale=C",
    ]);
    await start();
    const admin = new Client({
      connectionString: connectionString.replace(
        "ngt_recovery_test",
        "postgres",
      ),
    });
    await admin.connect();
    await admin.query("CREATE DATABASE ngt_recovery_test");
    await admin.end();
    const setup = new Client({ connectionString });
    await setup.connect();
    await setup.query("CREATE TABLE recovery_write(id integer PRIMARY KEY)");
    await setup.end();
    Object.assign(process.env, {
      DATABASE_URL: connectionString,
      NGT_MANAGER_ROOT: directory,
      NGT_RUNTIME_RUN_ID: "integration-fixture",
    });
    ({ db } = await import("../../src/lib/db.ts"));
    const gate = join(state, "recovery-gate.json");
    await db.$transaction(async (tx) => {
      await tx.$executeRaw`INSERT INTO recovery_write VALUES (1)`;
      await writeFile(gate, "{}");
      await tx.$executeRaw`INSERT INTO recovery_write VALUES (2)`;
    });
    await assert.rejects(
      db.$executeRaw`INSERT INTO recovery_write VALUES (3)`,
      /ripristino/,
    );
    await db.$queryRaw`SELECT 1`;
    assert.equal((await readdir(join(state, "writes"))).length, 0);
    await rm(gate);
    await stop();
    const failed = await probeDatabase(Client, connectionString, 1000);
    assert.equal(failed.ok, false);
    assert.equal(failed.retryable, true);
    await assert.rejects(db.$queryRaw`SELECT 1`);
    await start();
    assert.equal((await probeDatabase(Client, connectionString)).ok, true);
    await db.$queryRaw`SELECT 1`;
    const check = new Client({ connectionString });
    await check.connect();
    assert.deepEqual(
      (await check.query("SELECT id FROM recovery_write ORDER BY id")).rows.map(
        (row) => row.id,
      ),
      [1, 2],
    );
    await check.end();
  },
);
