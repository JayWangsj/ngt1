import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  DatabaseHealth,
  probeDatabase,
} from "../../scripts/database-health.mjs";

const failed = { ok: false, errorCode: "ECONNREFUSED", retryable: true };
test("short outages reconnect, persistent failures become recoverable, two successes are required", () => {
  const health = new DatabaseHealth();
  assert.equal(health.update(failed, 0).status, "checking");
  assert.equal(health.update(failed, 5000).status, "reconnecting");
  for (let n = 10000; n < 30000; n += 5000)
    assert.equal(health.update(failed, n).recoverable, false);
  assert.equal(health.update(failed, 30000).recoverable, true);
  assert.notEqual(
    health.update({ ok: true, errorCode: "none" }, 35000).status,
    "healthy",
  );
  assert.equal(
    health.update({ ok: true, errorCode: "none" }, 40000).status,
    "healthy",
  );
});
test("suspend resets the failure window and authentication errors never restart", () => {
  const health = new DatabaseHealth();
  health.update(failed, 0);
  assert.equal(health.update(failed, 3600000).recoverable, false);
  assert.equal(
    health.update({ ok: false, errorCode: "28P01", retryable: false }, 3605000)
      .status,
    "blocked",
  );
});
test("probe destroys a stalled socket within the total budget without replaying queries", async () => {
  let destroyed = 0;
  let queries = 0;
  class Client {
    connection = { stream: { destroy: () => destroyed++ } };
    connect() {
      return new Promise(() => {});
    }
    async query() {
      queries++;
    }
    async end() {}
  }
  const result = await probeDatabase(Client, "not-logged", 20);
  assert.equal(result.errorCode, "DB_PROBE_TIMEOUT");
  assert.equal(result.step, "connect");
  assert.equal(destroyed, 1);
  assert.equal(queries, 0);
});
test("probe only executes SELECT 1 and preserves safe connection errors", async () => {
  const queries = [];
  class Client {
    async connect() {}
    async query(sql) {
      queries.push(sql);
    }
    async end() {}
  }
  assert.equal((await probeDatabase(Client, "not-logged")).ok, true);
  assert.deepEqual(queries, ["SELECT 1"]);
  class BadClient extends Client {
    async connect() {
      throw Object.assign(new Error("secret"), { code: "28P01" });
    }
  }
  assert.deepEqual(await probeDatabase(BadClient, "not-logged"), {
    ok: false,
    errorCode: "28P01",
    retryable: false,
    step: "connect",
  });
});

test("reports a stalled query separately from connection failure", async () => {
  class Client {
    async connect() {}
    query() {
      return new Promise(() => {});
    }
    async end() {}
  }
  const result = await probeDatabase(Client, "not-logged", 20);
  assert.equal(result.step, "query");
  assert.equal(result.errorCode, "DB_PROBE_TIMEOUT");
});

test("pg internal timeouts and administrative disconnects remain recoverable", async () => {
  for (const error of [
    new Error("timeout expired"),
    new Error("Query read timeout"),
    Object.assign(new Error("cancelled"), { code: "57014" }),
    Object.assign(new Error("shutdown"), { code: "57P01" }),
  ]) {
    class Client {
      async connect() {
        throw error;
      }
      async end() {}
    }
    const result = await probeDatabase(Client, "not-logged");
    assert.equal(result.ok, false);
    assert.equal(result.retryable, true);
  }
});

test(
  "installed-runtime fault injection refuses a normal-use computer before accessing an installation",
  { skip: process.platform !== "win32" },
  () => {
    const result = spawnSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        fileURLToPath(
          new URL(
            "../../scripts/test-windows-studio-runtime-recovery.ps1",
            import.meta.url,
          ),
        ),
        "-ExpectedVersion",
        "0.0.0",
      ],
      {
        encoding: "utf8",
        windowsHide: true,
        env: {
          ...process.env,
          GITHUB_ACTIONS: "false",
          RUNNER_ENVIRONMENT: "local",
        },
      },
    );
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /restricted to disposable GitHub-hosted/);
  },
);
