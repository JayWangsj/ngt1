import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawn, execFile, type ChildProcess } from "node:child_process";
import { promisify } from "node:util";
import { createServer } from "node:net";
import {
  mkdir,
  mkdtemp,
  readFile,
  writeFile,
  appendFile,
  rm,
} from "node:fs/promises";
import { resolve, join, relative } from "node:path";
import { createRequire } from "node:module";
import { resolvePostgresRuntime } from "../../scripts/postgres-runtime.mjs";

describe.skipIf(process.platform !== "win32")(
  "Windows database startup",
  () => {
    const execute = promisify(execFile);
    const { Client } = createRequire(import.meta.url)("pg");
    const sleep = (ms: number) =>
      new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
    let root: string;
    let runtime: string;
    let port: number;
    let child: ChildProcess | undefined;
    let output = "";
    let connection: string;

    async function start(mode = "", managed = false) {
      await rm(join(root, "state/database-ready.pid"), { force: true });
      output = "";
      child = spawn(
        process.execPath,
        [
          ...(mode
            ? [
                "--require",
                join(
                  root,
                  mode === "stall-query" ? "stall-query.cjs" : "refuse.cjs",
                ),
              ]
            : []),
          resolve("scripts/windows-db.mjs"),
        ],
        {
          cwd: managed ? root : process.cwd(),
          windowsHide: true,
          env: {
            ...process.env,
            NGT_MANAGER_ROOT: managed ? root : "",
            NGT_DATABASE_MANAGED_READINESS: managed ? "1" : "",
            NGT_DATA_ROOT: join(root, "data"),
            NGT_RUNTIME_STATE: join(root, "state"),
            NGT_ENV_FILE: join(root, "application.env"),
            NGT_DB_PORT: String(port),
            STARTUP_TEST_MODE: mode,
          },
          stdio: ["pipe", "pipe", "pipe"],
        },
      );
      child.stdout!.on("data", (data) => {
        output = (output + data).slice(-131072);
      });
      child.stderr!.on("data", (data) => {
        output = (output + data).slice(-131072);
      });
      return child;
    }
    async function ready() {
      const deadline = performance.now() + 40000;
      while (performance.now() < deadline) {
        if (child!.exitCode !== null)
          throw new Error(
            "Database launcher exited before readiness: " + output,
          );
        try {
          if (
            (
              await readFile(join(root, "state/database-ready.pid"), "utf8")
            ).trim() === String(child!.pid)
          )
            return;
        } catch {
          /* Wait for this launcher's marker. */
        }
        await sleep(50);
      }
      throw new Error("Readiness marker did not appear: " + output);
    }
    async function stopped() {
      const deadline = performance.now() + 10000;
      while (child && child.exitCode === null && performance.now() < deadline)
        await sleep(50);
      if (child?.exitCode === null)
        throw new Error("Database launcher did not exit");
    }
    async function stop() {
      if (!root || !runtime) return;
      if (!relative(resolve(".local"), root).startsWith("startup-db-test-"))
        throw new Error("Unexpected test root");
      if (child?.exitCode === null) child.stdin!.end("shutdown\n");
      try {
        await execute(
          join(runtime, "bin/pg_ctl.exe"),
          ["-D", join(root, "data/postgres"), "-m", "fast", "-w", "stop"],
          { windowsHide: true },
        );
      } catch (error) {
        const status = await execute(
          join(runtime, "bin/pg_ctl.exe"),
          ["-D", join(root, "data/postgres"), "status"],
          { windowsHide: true },
        ).then(
          () => 0,
          (e) => e.code,
        );
        if (status !== 3) throw error;
      }
      await stopped();
    }
    async function probe(sql: string) {
      const client = new Client({ connectionString: connection });
      await client.connect();
      try {
        return await client.query(sql);
      } finally {
        await client.end();
      }
    }
    beforeAll(async () => {
      await mkdir(resolve(".local"), { recursive: true });
      root = await mkdtemp(resolve(".local/startup-db-test-"));
      runtime = (await resolvePostgresRuntime()).runtime;
      const server = createServer();
      await new Promise<void>((resolveListen) =>
        server.listen(0, "127.0.0.1", resolveListen),
      );
      port = (server.address() as { port: number }).port;
      await new Promise<void>((resolveClose) =>
        server.close(() => resolveClose()),
      );
      await writeFile(
        join(root, "refuse.cjs"),
        `const Module=require('node:module');const original=Module._load;const start=performance.now();if(process.env.STARTUP_TEST_MODE==='always'){let tick=0;Date.now=()=>++tick%2?0:9000000000000;}Module._load=function(name,...args){const result=original.call(this,name,...args);if(name==='pg'){const Base=result.Client;return {...result,Client:class extends Base{async connect(){const mode=process.env.STARTUP_TEST_MODE;if(mode==='fatal'||mode==='always'||mode==='unknown-temporary'&&performance.now()-start<1500||performance.now()-start<25000&&mode==='temporary'){const e=new Error('injected startup refusal');if(mode!=='unknown-temporary')e.code=mode==='fatal'?'28P01':'57P03';throw e;}return super.connect();}}};}return result;};`,
      );
      await writeFile(
        join(root, "stall-query.cjs"),
        `const Module = require('node:module');
const load = Module._load;
let injected = false;
Module._load = function (name, ...args) {
  const result = load.call(this, name, ...args);
  if (name !== 'pg') return result;
  return { ...result, Client: class extends result.Client {
    query(sql, ...params) {
      if (!injected && typeof sql === 'string' && sql.includes('pg_database')) {
        injected = true;
        console.log('TEST: readiness query stalled');
        return super.query('SELECT pg_sleep(30)', ...params);
      }
      return super.query(sql, ...params);
    }
  } };
};`,
      );
      await writeFile(
        join(root, "studio-release.json"),
        JSON.stringify({
          files: { "runtime/postgres/bin/postgres.exe": "a".repeat(64) },
        }),
      );
      await start();
      await ready();
      const env = await readFile(join(root, "application.env"), "utf8");
      connection = env.match(/^DATABASE_URL="([^"]+)"/m)![1];
      await probe(
        "CREATE TABLE startup_probe (id integer PRIMARY KEY, value text NOT NULL); INSERT INTO startup_probe VALUES (1,'preserved')",
      );
      await stop();
      await appendFile(
        join(root, "data/postgres/postgresql.conf"),
        "\nlogging_collector=on\nlog_directory='log'\nlog_filename='startup-test.log'\nlc_messages='C'\n",
      );
    }, 60000);
    afterAll(async () => {
      await stop();
    }, 20000);

    it("keeps the first launch alive through 25 seconds of temporary database refusal", async () => {
      const started = performance.now();
      try {
        await start("temporary");
        await ready();
        expect(performance.now() - started).toBeGreaterThanOrEqual(25000);
        expect(child!.exitCode).toBeNull();
        expect(output).not.toContain('"eventCode":"database.readiness.failed"');
        expect(
          (await probe("SELECT value FROM startup_probe WHERE id=1")).rows,
        ).toEqual([{ value: "preserved" }]);
      } finally {
        await writeFile(join(root, "temporary-refusal.log"), output);
        await stop();
      }
    }, 60000);

    it("retries a temporary database refusal without an error code", async () => {
      const started = performance.now();
      try {
        await start("unknown-temporary");
        await ready();
        expect(performance.now() - started).toBeGreaterThanOrEqual(1500);
        expect(child!.exitCode).toBeNull();
        expect(output).not.toContain('"eventCode":"database.readiness.failed"');
        expect(
          (await probe("SELECT value FROM startup_probe WHERE id=1")).rows,
        ).toEqual([{ value: "preserved" }]);
      } finally {
        await stop();
      }
    }, 15000);

    it("retries a stalled authenticated readiness query with the original database", async () => {
      try {
        await start("stall-query", true);
        await ready();
        expect(output).toContain("TEST: readiness query stalled");
        expect(output).not.toContain('"eventCode":"database.readiness.failed"');
        expect(
          (await probe("SELECT value FROM startup_probe WHERE id=1")).rows,
        ).toEqual([{ value: "preserved" }]);
      } finally {
        await stop();
      }
    }, 15000);

    it("fails authentication promptly and preserves the original database", async () => {
      const started = performance.now();
      try {
        await start("fatal");
        await stopped();
        expect(performance.now() - started).toBeLessThan(5000);
        expect(output).toContain('"errorCode":"28P01"');
        expect(child!.exitCode).not.toBe(0);
      } finally {
        await stop();
      }
      await start();
      await ready();
      expect(
        (await probe("SELECT value FROM startup_probe WHERE id=1")).rows,
      ).toEqual([{ value: "preserved" }]);
      await stop();
    }, 30000);

    async function waitForRealDatabase() {
      const deadline = performance.now() + 5000;
      while (performance.now() < deadline) {
        try {
          await probe("SELECT 1");
          return;
        } catch {
          await sleep(50);
        }
      }
      throw new Error(
        "Owned PostgreSQL did not accept direct test connections",
      );
    }

    it("cancels supervised startup and gracefully stops its database when the owner pipe closes", async () => {
      try {
        await start("always", true);
        await waitForRealDatabase();
        const started = performance.now();
        child!.stdin!.end();
        await stopped();
        expect(performance.now() - started).toBeLessThan(4000);
        expect(child!.exitCode).toBe(0);
        await expect(
          readFile(join(root, "state/database-ready.pid")),
        ).rejects.toMatchObject({ code: "ENOENT" });
      } finally {
        await stop();
      }
    }, 15000);

    it("detects a PostgreSQL exit during readiness instead of waiting for the temporary refusal", async () => {
      try {
        await start("always", true);
        await waitForRealDatabase();
        await execute(
          join(runtime, "bin/pg_ctl.exe"),
          ["-D", join(root, "data/postgres"), "-m", "fast", "-w", "stop"],
          { windowsHide: true },
        );
        const started = performance.now();
        await stopped();
        expect(performance.now() - started).toBeLessThan(4000);
        expect(child!.exitCode).not.toBe(0);
        expect(output).toContain('"phase":"early-exit"');
      } finally {
        await stop();
      }
    }, 15000);

    it("recovers committed data after an immediate stop in the disposable cluster", async () => {
      try {
        await start();
        await ready();
        await probe(
          "INSERT INTO startup_probe VALUES (2,'wal preserved') ON CONFLICT(id) DO UPDATE SET value=excluded.value",
        );
        child!.stdin!.end("shutdown\n");
        await execute(
          join(runtime, "bin/pg_ctl.exe"),
          ["-D", join(root, "data/postgres"), "-m", "immediate", "-w", "stop"],
          { windowsHide: true },
        );
        await stopped();
        await start();
        await ready();
        expect(
          (await probe("SELECT value FROM startup_probe ORDER BY id")).rows,
        ).toEqual([{ value: "preserved" }, { value: "wal preserved" }]);
        await expect
          .poll(async () =>
            readFile(join(root, "data/postgres/log/startup-test.log"), "utf8"),
          )
          .toMatch(/automatic recovery in progress/);
      } finally {
        await stop();
      }
    }, 30000);

    it("enforces the standalone 90-second deadline without exhausting 100 attempts", async () => {
      const started = performance.now();
      try {
        await start("always");
        const deadline = performance.now() + 100000;
        while (child!.exitCode === null && performance.now() < deadline)
          await sleep(100);
        expect(child!.exitCode).not.toBeNull();
        expect(child!.exitCode).not.toBe(0);
        expect(performance.now() - started).toBeGreaterThanOrEqual(89000);
        expect(performance.now() - started).toBeLessThan(98000);
        expect(output).toContain('"errorCode":"DB_READY_TIMEOUT"');
        const event = output
          .split("\n")
          .find((line) =>
            line.includes('"eventCode":"database.readiness.failed"'),
          )!;
        expect(
          JSON.parse(event.slice("NGT_DIAGNOSTIC:".length)).attempts,
        ).toBeGreaterThan(100);
        expect(output).toContain("lastConnectionCode=57P03");
      } finally {
        await writeFile(join(root, "deadline.log"), output);
        await stop();
      }
    }, 120000);

    it("handles an owner closing its control pipe before database preparation finishes", async () => {
      try {
        await start("always", true);
        child!.stdin!.end();
        await stopped();
        expect(child!.exitCode).toBe(0);
        await expect(
          readFile(join(root, "state/database-ready.pid")),
        ).rejects.toMatchObject({ code: "ENOENT" });
      } finally {
        await stop();
      }
    }, 15000);

    it("initializes and reopens only a disposable database under a Unicode and space path", async () => {
      const previousRoot = root,
        previousConnection = connection;
      root = await mkdtemp(resolve(".local/startup-db-test-中文 space-"));
      try {
        await start();
        await ready();
        const env = await readFile(join(root, "application.env"), "utf8");
        connection = env.match(/^DATABASE_URL="([^"]+)"/m)![1];
        await probe(
          "CREATE TABLE unicode_probe (id integer PRIMARY KEY); INSERT INTO unicode_probe VALUES(7)",
        );
        await stop();
        await start();
        await ready();
        expect((await probe("SELECT id FROM unicode_probe")).rows).toEqual([
          { id: 7 },
        ]);
      } finally {
        await stop();
        root = previousRoot;
        connection = previousConnection;
      }
    }, 40000);
  },
);
