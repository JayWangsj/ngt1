import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, open, rename, unlink } from "node:fs/promises";
import path from "node:path";

export type UpdateAttempt = {
  diagnosticId: string;
  command: string;
  phase: string;
  outcome: "running" | "succeeded" | "failed";
  startedAt: string;
  updatedAt: string;
  elapsedMs: number;
  errorCode?: string;
  exitCode?: string;
  installationStarted: boolean | null;
  recoveryStatus: "not-started" | "unknown";
  updateId?: string;
  installationIdentity?: string;
};

export class ManagerCommandError extends Error {
  constructor(public readonly attempt: UpdateAttempt) {
    super(`manager_command_failed:${attempt.diagnosticId}`);
  }
}

export function managerFailureCode(
  detail: string,
  error?: NodeJS.ErrnoException | null,
) {
  for (const code of [
    "DISK_FULL",
    "DOCUMENTS_NOT_WRITABLE",
    "DOCUMENTS_FOLDER_UNAVAILABLE",
    "REPORT_REVEAL_FAILED",
    "REPORT_UNAVAILABLE",
    "REPORT_EXPORT_IN_PROGRESS",
  ])
    if (detail.includes(code)) return code;
  if (
    /inventory differs|integrity verification|release file.*missing/i.test(
      detail,
    )
  )
    return "RELEASE_INTEGRITY_FAILED";
  if (error?.code === "ENOENT") return "MANAGER_MISSING";
  if (
    error?.code === "EACCES" ||
    error?.code === "EPERM" ||
    /\(os error 5\)/i.test(detail)
  )
    return "MANAGER_ACCESS_DENIED";
  if ((error as (NodeJS.ErrnoException & { killed?: boolean }) | null)?.killed)
    return "MANAGER_TIMEOUT";
  if (/invalid command result/.test(detail)) return "MANAGER_RESULT_INVALID";
  if (/missing command result/.test(detail)) return "MANAGER_RESULT_MISSING";
  return "MANAGER_COMMAND_FAILED";
}

export async function readBoundedFile(file: string, limit = 16 * 1024) {
  if ((await lstat(file)).isSymbolicLink()) throw new Error("record_invalid");
  const handle = await open(file, "r");
  try {
    const metadata = await handle.stat();
    if (!metadata.isFile() || metadata.size > limit)
      throw new Error("record_invalid");
    const buffer = Buffer.alloc(Math.min(metadata.size, limit));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return buffer.subarray(0, bytesRead).toString("utf8");
  } finally {
    await handle.close();
  }
}

export async function readUpdateAttempt(
  root: string,
): Promise<UpdateAttempt | undefined> {
  try {
    const value = JSON.parse(
      await readBoundedFile(path.join(root, "state", "update-attempt.json")),
    );
    if (
      !/^[a-f0-9-]{36}$/i.test(value.diagnosticId) ||
      !["reserve-update", "start-update"].includes(value.command) ||
      !["running", "failed", "succeeded"].includes(value.outcome) ||
      !Number.isFinite(Date.parse(value.updatedAt))
    )
      return undefined;
    return {
      diagnosticId: value.diagnosticId,
      installationIdentity:
        typeof value.installationIdentity === "string" &&
        /^[a-f0-9]{64}$/.test(value.installationIdentity)
          ? value.installationIdentity
          : undefined,
      command: value.command,
      phase: value.command,
      outcome: value.outcome,
      startedAt: Number.isFinite(Date.parse(value.startedAt))
        ? value.startedAt
        : value.updatedAt,
      updatedAt: value.updatedAt,
      elapsedMs: Number.isFinite(value.elapsedMs)
        ? Math.max(0, Math.min(value.elapsedMs, 120_000))
        : 0,
      errorCode:
        typeof value.errorCode === "string" &&
        /^[A-Z0-9_]{1,64}$/.test(value.errorCode)
          ? value.errorCode
          : undefined,
      exitCode:
        typeof value.exitCode === "string" &&
        /^[A-Z0-9_-]{1,32}$/.test(value.exitCode)
          ? value.exitCode
          : undefined,
      installationStarted: value.installationStarted === false ? false : null,
      recoveryStatus:
        value.recoveryStatus === "not-started" ? "not-started" : "unknown",
    };
  } catch {
    return undefined;
  }
}

export async function writeUpdateAttempt(root: string, attempt: UpdateAttempt) {
  const state = path.join(root, "state");
  await mkdir(state, { recursive: true });
  const temporary = path.join(state, `update-attempt-${randomUUID()}.tmp`);
  try {
    const handle = await open(temporary, "wx");
    try {
      await handle.writeFile(JSON.stringify(attempt));
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporary, path.join(state, "update-attempt.json"));
  } finally {
    await unlink(temporary).catch(() => undefined);
  }
}

export async function updateInstallationIdentity(root: string) {
  try {
    const config = JSON.parse(
      await readBoundedFile(path.join(root, "state/studio.json")),
    );
    return typeof config.activeRelease === "string"
      ? createHash("sha256")
          .update(config.activeRelease.replaceAll("\\", "/").toLowerCase())
          .digest("hex")
      : undefined;
  } catch {
    return undefined;
  }
}
