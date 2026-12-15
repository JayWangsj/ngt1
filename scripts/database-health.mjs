import { writeFile, rename, unlink } from "node:fs/promises";
import { join } from "node:path";

const transient = new Set([
  "P1001",
  "P1002",
  "P1017",
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "EPIPE",
  "08006",
  "57P03",
  "57P01",
  "57014",
  "DB_PROBE_TIMEOUT",
]);
export function connectionCode(error) {
  if (
    [
      "timeout expired",
      "Connection terminated due to connection timeout",
      "Query read timeout",
    ].includes(error?.message)
  )
    return "DB_PROBE_TIMEOUT";
  if (error?.message === "Connection terminated unexpectedly")
    return "ECONNRESET";
  return typeof error?.code === "string" && /^[A-Z0-9_]{2,64}$/.test(error.code)
    ? error.code
    : "DB_PROBE_FAILED";
}

export async function probeDatabase(Client, connectionString, budget = 3000) {
  const client = new Client({
    connectionString,
    connectionTimeoutMillis: budget,
    query_timeout: budget,
    statement_timeout: budget,
    application_name: "ngt-health-probe",
  });
  let timer;
  let step = "connect";
  try {
    await Promise.race([
      (async () => {
        await client.connect();
        step = "query";
        await client.query("SELECT 1");
      })(),
      new Promise((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              Object.assign(new Error("Database probe timed out"), {
                code: "DB_PROBE_TIMEOUT",
              }),
            ),
          budget,
        );
      }),
    ]);
    return { ok: true, errorCode: "none", retryable: false };
  } catch (error) {
    const errorCode = connectionCode(error);
    return { ok: false, errorCode, retryable: transient.has(errorCode), step };
  } finally {
    clearTimeout(timer);
    // Never let a stalled socket keep the probe or the next iteration alive.
    client.connection?.stream?.destroy();
    void client.end().catch(() => {});
  }
}

export class DatabaseHealth {
  failures = 0;
  successes = 0;
  firstFailure = null;
  lastTick = null;
  update(result, now) {
    if (this.lastTick !== null && now - this.lastTick > 15000) {
      this.failures = this.successes = 0;
      this.firstFailure = null;
    }
    this.lastTick = now;
    if (result.ok) {
      this.successes++;
      if (this.successes >= 2) {
        this.failures = 0;
        this.firstFailure = null;
      }
    } else {
      this.successes = 0;
      this.failures++;
      this.firstFailure ??= now;
    }
    const elapsedMs = this.firstFailure === null ? 0 : now - this.firstFailure;
    return {
      ...result,
      status:
        this.failures === 0
          ? "healthy"
          : !result.ok && !result.retryable
            ? "blocked"
            : this.failures >= 2
              ? "reconnecting"
              : "checking",
      failures: this.failures,
      successes: this.successes,
      elapsedMs,
      recoverable:
        !result.ok &&
        result.retryable &&
        this.failures >= 3 &&
        elapsedMs >= 30000,
    };
  }
}

export function startDatabaseHealth({
  Client,
  connectionString,
  directory,
  runId,
  report,
  stopping,
}) {
  const health = new DatabaseHealth();
  let sequence = 0;
  let previous = "";
  let stopped = false;
  let timer;
  async function tick() {
    if (stopped || stopping()) return;
    const result = health.update(
      await probeDatabase(Client, connectionString),
      performance.now(),
    );
    if (stopped || stopping()) return;
    const temporary = join(directory, `database-health-${process.pid}.tmp`);
    try {
      await writeFile(
        temporary,
        JSON.stringify({
          formatVersion: 1,
          runId,
          pid: process.pid,
          sequence: ++sequence,
          updatedAt: new Date().toISOString(),
          ...result,
        }),
      );
      await rename(temporary, join(directory, "database-health.json"));
    } catch (error) {
      report(
        "database.monitor.state_failed",
        "monitor-state",
        connectionCode(error),
      );
    } finally {
      await unlink(temporary).catch(() => {});
    }
    const key = `${result.status}:${result.errorCode}`;
    if (key !== previous) {
      report(
        result.status === "healthy"
          ? "database.connection.recovered"
          : "database.connection.failed",
        result.step === "connect"
          ? "probe-connect"
          : result.step === "query"
            ? "probe-query"
            : "runtime-probe",
        result.errorCode,
        {
          severity: result.status === "healthy" ? "info" : "error",
          attempts: result.failures,
          elapsedMs: result.elapsedMs,
        },
      );
      previous = key;
    }
    if (!stopped && !stopping()) timer = setTimeout(tick, 5000);
  }
  void tick();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
