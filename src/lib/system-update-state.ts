import type { UpdateAttempt } from "./update-attempt";
export type UpdateCheckPhase =
  | "not-checked"
  | "checking"
  | "up-to-date"
  | "available"
  | "not-installable"
  | "auth-required"
  | "not-installed"
  | "failed";

export type UpdateTaskPhase =
  | "start-failed"
  | "idle"
  | "starting"
  | "queued"
  | "running"
  | "reconnecting"
  | "verifying"
  | "succeeded"
  | "superseded"
  | "failed"
  | "rolling-back"
  | "rollback-succeeded"
  | "rollback-failed"
  | "interrupted";

export type UpdateStatus = {
  latestAttempt?: UpdateAttempt;
  status?: string;
  stage?: string;
  message?: string;
  updateId?: string;
  targetVersion?: string;
  latestVersion?: string;
  currentVersion?: string;
  previousVersion?: string;
  actualVersion?: string;
  installInstanceId?: string;
  buildCommit?: string;
  executorPid?: number;
  executorAlive?: boolean;
  executorConfirmed?: boolean;
  createdAt?: string;
  updatedAt?: string;
  installerPhase?: string;
  installerProgressAt?: string;
  installerFiles?: number;
  installerBytes?: number;
  installerTotalFiles?: number;
  installerTotalBytes?: number;
  completedStages?: string[];
  skippedStages?: string[];
  failedStage?: string;
  recoveryStatus?: "not-started" | "running" | "succeeded" | "failed";
  recoveryMessage?: string;
  bytesDownloaded?: number;
  totalBytes?: number;
  bytesPerSecond?: number;
  etaSeconds?: number;
  progressKnown?: boolean;
  logAvailable?: boolean;
  manualReview?: boolean;
  previousStatus?: string;
  previousUpdateId?: string;
  manualInstallId?: string;
  operation?: "manual-install";
  installMode?: "first-install" | "upgrade" | "repair";
};

export type UpdateInfo = {
  installed: boolean;
  currentVersion: string;
  authRequired: boolean;
  updateAvailable: boolean;
  notInstallable?: boolean;
  latestVersion?: string;
  releaseName?: string;
  releaseNotes?: string;
  releaseUrl?: string;
  publishedAt?: string;
  downloadSize?: number;
  installInstanceId?: string;
  buildCommit?: string;
};

export function classifyUpdateCheck(info: UpdateInfo | null): UpdateCheckPhase {
  if (!info) return "not-checked";
  if (!info.installed) return "not-installed";
  if (info.authRequired) return "auth-required";
  if (info.updateAvailable) return "available";
  if (info.notInstallable) return "not-installable";
  return "up-to-date";
}

export function classifyUpdateTask(status?: UpdateStatus): UpdateTaskPhase {
  if (status?.status === "idle" && status.latestAttempt?.outcome === "failed")
    return "start-failed";
  switch (status?.status) {
    case "starting":
      return "starting";
    case "queued":
      return "queued";
    case "running":
    case "checking":
    case "downloading":
    case "downloaded":
    case "verifying":
    case "preparing-runtime":
    case "backing-up":
    case "installing":
    case "validating":
      return status.executorAlive === false ? "interrupted" : "running";
    case "rolling-back":
      return "rolling-back";
    case "complete":
      return "succeeded";
    case "superseded":
      return "superseded";
    case "failed":
      return status.recoveryStatus === "succeeded"
        ? "rollback-succeeded"
        : status.recoveryStatus === "failed"
          ? "rollback-failed"
          : "failed";
    case "interrupted":
      return "interrupted";
    case "verifying-task":
    case "unknown":
      return "verifying";
    default:
      return "idle";
  }
}

export function shouldShowUpdateProgress(phase: UpdateTaskPhase) {
  return phase === "running" || phase === "rolling-back";
}

export function shouldShowDownloadProgress(status?: UpdateStatus) {
  return (
    status?.stage === "downloading" ||
    (status?.stage === "verifying" &&
      status.progressKnown === true &&
      (status.totalBytes || 0) > 0 &&
      (status.bytesDownloaded || 0) >= (status.totalBytes || 0) &&
      status.completedStages?.includes("downloading") === true)
  );
}

export function getUpdateStepProgress(status: UpdateStatus, stages: string[]) {
  const skipped = new Set(status.skippedStages || []);
  const completed = new Set(status.completedStages || []);
  const requiredStages = stages.filter((stage) => !skipped.has(stage));
  const completedCount = requiredStages.filter((stage) =>
    completed.has(stage),
  ).length;

  return {
    completed: completedCount,
    total: requiredStages.length,
    remaining: requiredStages.length - completedCount,
  };
}

export function isUpdateTaskMonitorable(phase: UpdateTaskPhase) {
  return [
    "starting",
    "queued",
    "running",
    "reconnecting",
    "verifying",
    "rolling-back",
  ].includes(phase);
}

// A percentage always describes the current measured stage, never the whole update.
export function updateProgress(
  status: UpdateStatus | undefined,
): number | null {
  if (!status) return null;
  let total: number | undefined;
  let done: number | undefined;
  if (status.stage === "downloading" && status.progressKnown === true) {
    total = status.totalBytes;
    done = status.bytesDownloaded;
  } else if (status.stage === "installing" && status.installerTotalFiles) {
    total = status.installerTotalFiles;
    done = status.installerFiles;
    if (
      status.installerTotalBytes &&
      status.installerBytes !== undefined &&
      done !== undefined
    ) {
      const files = done / total;
      const bytes = status.installerBytes / status.installerTotalBytes;
      if (
        Number.isFinite(files) &&
        Number.isFinite(bytes) &&
        files >= 0 &&
        bytes >= 0
      )
        return Math.min(100, Math.floor((files + bytes) * 50));
    }
  }
  if (
    !total ||
    total <= 0 ||
    done === undefined ||
    !Number.isFinite(total) ||
    !Number.isFinite(done) ||
    done < 0
  )
    return null;
  return Math.min(100, Math.floor((done / total) * 100));
}
