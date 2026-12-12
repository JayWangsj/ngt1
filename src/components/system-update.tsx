"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Copy, Download, GitBranch, RefreshCw } from "lucide-react";
import { useLanguage, useMessages } from "./language";
import { Button } from "./ui/button";
import { DiagnosticReportButton } from "./diagnostic-report-button";
import { useUpdateState } from "./update-state";
import { updateProgress, type UpdateStatus } from "@/lib/system-update-state";

type GitHubAuth = {
  status: "opening" | "waiting";
  verificationUrl?: string;
  userCode?: string;
};

function manualInstallerUrl(
  url: string | undefined,
  version: string | undefined,
) {
  if (!url || !version) return null;
  try {
    const parsed = new URL(url);
    if (
      parsed.origin !== "https://github.com" ||
      parsed.pathname !== `/JayWangsj/ngt1/releases/tag/v${version}`
    )
      return null;
    return parsed.href;
  } catch {
    return null;
  }
}

function errorMessage(value: string | undefined, fallback: string) {
  if (/^manager_command_failed:[a-f0-9-]{36}$/.test(value || ""))
    return `${fallback} (${value!.slice(23)})`;
  switch (value) {
    case "update_target_changed":
    case "update_no_longer_available":
      return fallback;
    case "update_not_installable":
      return fallback;
    case "studio_update_in_progress":
      return fallback;
    case "studio_update_needs_manual_review":
      return fallback;
    default:
      return fallback;
  }
}

function stageLabel(stage: string, messages: ReturnType<typeof useMessages>) {
  if (stage === "reading-release" || stage === "checking")
    return messages.updateStageReadingRelease;
  if (stage === "downloading") return messages.updateStageDownloading;
  if (stage === "verifying") return messages.updateStageVerifying;
  if (stage === "starting-installer")
    return messages.updateStageStartingInstaller;
  if (stage === "preparing-runtime") return messages.updateStageRuntime;
  if (stage === "backing-up") return messages.updateStageBackup;
  if (stage === "preparing-release")
    return messages.updateStagePreparingRelease;
  if (stage === "verifying-backup") return messages.updateStageVerifyingBackup;
  if (stage === "installing") return messages.updateStageInstalling;
  if (stage === "validating") return messages.updateStageValidating;
  if (stage === "complete") return messages.updateStageComplete;
  return stage;
}

function taskSummary(
  status: UpdateStatus | undefined,
  phase: string,
  it: ReturnType<typeof useMessages>,
) {
  if (phase === "starting") return it.updateTaskStarting;
  if (phase === "queued") return it.updateTaskQueued;
  if (phase === "reconnecting") return it.updateReconnecting;
  if (phase === "verifying") return it.updateVerifyingTask;
  if (phase === "interrupted") return it.updateInterrupted;
  if (phase === "rolling-back") return it.updateRollingBack;
  if (phase === "rollback-succeeded") return it.updateRollbackSucceeded;
  if (phase === "rollback-failed") return it.updateRollbackFailed;
  if (phase === "start-failed")
    return status?.latestAttempt?.errorCode === "RELEASE_INTEGRITY_FAILED"
      ? it.updateIntegrityFailed
      : it.updateStartFailed;
  if (phase === "failed") return it.updateFailed;
  if (phase === "succeeded") return it.updateSuccess;
  if (phase === "superseded") return it.updateSuperseded;
  if (phase === "running") {
    if (status?.stage === "installing" && status.installerPhase) {
      if (
        [
          "package_source_verification",
          "existing_release_verification",
          "candidate_verification",
        ].includes(status.installerPhase)
      )
        return it.updateStageVerifying;
      if (
        ["deploy_candidate", "candidate_file_copy"].includes(
          status.installerPhase,
        )
      )
        return it.updateStagePreparingRelease;
      if (status.installerPhase === "backup_database")
        return it.updateStageBackup;
    }
    return stageLabel(status?.stage || "reading-release", it);
  }
  return "";
}

export function SystemUpdate({
  currentVersion: fallbackVersion,
}: {
  currentVersion: string;
}) {
  const it = useMessages();
  const { locale } = useLanguage();
  const {
    currentVersion,
    info,
    check,
    task,
    ensureChecked,
    checkForUpdates,
    refreshTask,
    startUpdate: launchUpdate,
  } = useUpdateState();
  const [githubAuth, setGitHubAuth] = useState<GitHubAuth | null>(null);
  const [authPending, setAuthPending] = useState(false);
  const [authMessage, setAuthMessage] = useState("");
  const [authError, setAuthError] = useState("");
  const authTaskActive = [
    "starting",
    "queued",
    "running",
    "reconnecting",
    "verifying",
    "rolling-back",
  ].includes(task.phase);
  const authMonitor = useRef<AbortController | null>(null);
  const monitorGitHubLogin = useCallback(
    async (signal: AbortSignal) => {
      for (let attempt = 0; attempt < 900; attempt += 1) {
        const continuing = await new Promise<boolean>((resolve) => {
          const finish = (value: boolean) => {
            window.clearTimeout(timer);
            signal.removeEventListener("abort", abort);
            resolve(value);
          };
          const abort = () => finish(false);
          const timer = window.setTimeout(() => finish(true), 1000);
          signal.addEventListener("abort", abort, { once: true });
        });
        if (!continuing || signal.aborted) return;
        try {
          const response = await fetch("/api/system-update/auth", {
            cache: "no-store",
            signal,
          });
          const result = (await response.json()) as {
            status?: string;
            message?: string;
            verificationUrl?: string;
            userCode?: string;
            error?: string;
          };
          if (signal.aborted) return;
          if (!response.ok)
            throw new Error(
              response.status === 401 || response.status === 403
                ? it.updateLoginFailed
                : it.updateAuthConnectionFailed,
            );
          if (result.status === "success") {
            setGitHubAuth(null);
            setAuthMessage(it.updateLoginSuccess);
            setAuthPending(false);
            await checkForUpdates();
            return;
          }
          if (result.status === "failed") {
            setGitHubAuth({
              status: "waiting",
              verificationUrl: result.verificationUrl,
              userCode: result.userCode,
            });
            setAuthMessage("");
            setAuthError(
              result.message
                ? `${it.updateLoginFailed} ${result.message}`
                : it.updateLoginFailed,
            );
            setAuthPending(false);
            return;
          }
          const waiting = result.status === "waiting";
          setGitHubAuth({
            status: waiting ? "waiting" : "opening",
            verificationUrl: result.verificationUrl,
            userCode: result.userCode,
          });
          setAuthMessage(
            waiting ? it.updateLoginWaiting : it.updateLoginOpening,
          );
        } catch (cause) {
          if (signal.aborted) return;
          setAuthMessage("");
          setAuthError(
            cause instanceof Error && cause.message === it.updateLoginFailed
              ? it.updateLoginFailed
              : it.updateAuthConnectionFailed,
          );
          setAuthPending(false);
          return;
        }
      }
      setAuthMessage("");
      setAuthError(it.updateLoginTimeout);
      setAuthPending(false);
    },
    [
      checkForUpdates,
      it.updateLoginFailed,
      it.updateAuthConnectionFailed,
      it.updateLoginOpening,
      it.updateLoginSuccess,
      it.updateLoginTimeout,
      it.updateLoginWaiting,
    ],
  );

  useEffect(() => {
    const loadAuthentication = async (signal: AbortSignal) => {
      try {
        const response = await fetch("/api/system-update/auth", {
          cache: "no-store",
          signal,
        });
        const result = (await response.json()) as {
          status?: string;
          verificationUrl?: string;
          userCode?: string;
          message?: string;
          error?: string;
        };
        if (signal.aborted) return;
        if (!response.ok)
          throw new Error(
            response.status === 401 || response.status === 403
              ? it.updateLoginFailed
              : it.updateAuthConnectionFailed,
          );
        if (result.status === "waiting" || result.status === "opening") {
          setGitHubAuth({
            status: result.status,
            verificationUrl: result.verificationUrl,
            userCode: result.userCode,
          });
          setAuthPending(true);
          setAuthMessage(
            result.status === "waiting"
              ? it.updateLoginWaiting
              : it.updateLoginOpening,
          );
          const controller = new AbortController();
          authMonitor.current = controller;
          void monitorGitHubLogin(controller.signal);
        } else if (result.status === "failed") {
          setAuthError(result.message || it.updateLoginFailed);
        } else if (result.status === "success") {
          setAuthMessage(it.updateLoginSuccess);
        }
      } catch (cause) {
        if (signal.aborted) return;
        setAuthError(
          cause instanceof Error && cause.message === it.updateLoginFailed
            ? it.updateLoginFailed
            : it.updateAuthConnectionFailed,
        );
      }
    };
    const controller = new AbortController();
    void ensureChecked();
    if (!authTaskActive) void loadAuthentication(controller.signal);
    return () => {
      controller.abort();
      authMonitor.current?.abort();
      authMonitor.current = null;
    };
  }, [
    authTaskActive,
    ensureChecked,
    it.updateLoginFailed,
    it.updateAuthConnectionFailed,
    it.updateLoginOpening,
    it.updateLoginSuccess,
    it.updateLoginWaiting,
    monitorGitHubLogin,
  ]);

  async function beginGitHubLogin() {
    if (authPending) return;
    if (info?.installed && !info.authRequired) {
      setGitHubAuth(null);
      setAuthError("");
      setAuthMessage(it.updateLoginSuccess);
      return;
    }
    setAuthPending(true);
    setAuthError("");
    setAuthMessage(it.updateLoginOpening);
    authMonitor.current?.abort();
    const controller = new AbortController();
    authMonitor.current = controller;
    try {
      const response = await fetch("/api/system-update/auth", {
        method: "POST",
        signal: controller.signal,
      });
      const result = (await response.json()) as {
        status?: string;
        verificationUrl?: string;
        userCode?: string;
        error?: string;
      };
      if (!response.ok) throw new Error(result.error || it.updateLoginFailed);
      setGitHubAuth({
        status: result.status === "waiting" ? "waiting" : "opening",
        verificationUrl: result.verificationUrl,
        userCode: result.userCode,
      });
      await monitorGitHubLogin(controller.signal);
    } catch (cause) {
      if (controller.signal.aborted) return;
      setAuthMessage("");
      setAuthError(
        cause instanceof Error && cause.message === it.updateLoginFailed
          ? it.updateLoginFailed
          : it.updateAuthConnectionFailed,
      );
      setAuthPending(false);
    }
  }

  async function copyGitHubAuth(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setAuthMessage(it.updateLoginCopied);
      setAuthError("");
    } catch {
      setAuthError(it.updateLoginCopyFailed);
    }
  }

  async function confirmUpdate() {
    authMonitor.current?.abort();
    setAuthPending(false);
    setAuthError("");
    setAuthMessage("");
    setGitHubAuth(null);
    try {
      await launchUpdate(info?.latestVersion || "");
    } catch {
      // The shared task provider owns launch errors and their single display.
    }
  }

  const version = currentVersion || fallbackVersion;
  const checkPhase = check.phase;
  const checkDescription = (() => {
    if (checkPhase === "not-checked") return it.updateNotChecked;
    if (checkPhase === "checking") return it.checkingUpdates;
    if (checkPhase === "failed")
      return check.error === "update_check_timeout"
        ? it.updateCheckTimeout
        : info?.updateAvailable
          ? it.updateCheckStale.replace("{version}", info.latestVersion || "")
          : it.updateCheckFailed;
    if (checkPhase === "up-to-date") return it.updateCurrent;
    if (checkPhase === "available")
      return it.updateAvailable.replace("{version}", info?.latestVersion || "");
    if (checkPhase === "not-installable")
      return info?.latestVersion
        ? `${it.updateNotInstallable} v${info.latestVersion}`
        : it.updateNotInstallable;
    if (checkPhase === "auth-required") return it.updateAuthRequired;
    return it.updateInstalledOnly;
  })();
  const taskStatus = task.status || task.lastTrustedStatus;
  const busy = [
    "starting",
    "queued",
    "running",
    "reconnecting",
    "verifying",
    "rolling-back",
  ].includes(task.phase);
  const failed = [
    "start-failed",
    "failed",
    "rollback-failed",
    "rollback-succeeded",
    "interrupted",
  ].includes(task.phase);
  const progress = updateProgress(taskStatus);
  const blocked = busy || task.phase === "interrupted";
  const installerUrl = manualInstallerUrl(
    info?.releaseUrl,
    info?.latestVersion,
  );
  const completed = task.phase === "succeeded" && !info?.updateAvailable;
  const summary =
    task.phase === "succeeded" && info?.updateAvailable
      ? checkDescription
      : task.message === "update_status_no_progress"
        ? it.updateNoRecentProgress
        : taskSummary(taskStatus, task.phase, it) || checkDescription;
  const starting = useRef(false);
  async function start() {
    if (starting.current || blocked) return;
    starting.current = true;
    try {
      await confirmUpdate();
    } finally {
      starting.current = false;
    }
  }
  return (
    <div className="system-update-compact-content">
      <p
        className={`system-update-compact-status${failed ? " message error" : ""}`}
        role={failed ? "alert" : "status"}
        aria-live="polite"
      >
        {failed && task.message?.startsWith("manager_command_failed:")
          ? errorMessage(task.message, summary)
          : summary}
      </p>
      {task.error && <p role="alert">{it.updateStatusCheckFailed}</p>}
      {(task.phase === "reconnecting" ||
        task.phase === "verifying" ||
        task.error) && (
        <Button
          type="button"
          variant="outline"
          onClick={() => void refreshTask()}
        >
          {it.updateRecheckStatus}
        </Button>
      )}
      {(busy || completed) && (
        <div
          className={`update-progress-card${completed ? " update-result-card succeeded" : ""}`}
        >
          {busy && (
            <>
              <div
                className={`update-progress-track${progress === null || task.phase === "reconnecting" ? " indeterminate" : ""}`}
                role="progressbar"
                aria-label={summary}
                aria-valuemin={
                  progress !== null && task.phase !== "reconnecting"
                    ? 0
                    : undefined
                }
                aria-valuemax={
                  progress !== null && task.phase !== "reconnecting"
                    ? 100
                    : undefined
                }
                aria-valuenow={
                  progress !== null && task.phase !== "reconnecting"
                    ? progress
                    : undefined
                }
              >
                {progress !== null && task.phase !== "reconnecting" && (
                  <span style={{ width: `${progress}%` }} />
                )}
              </div>
              {progress !== null && task.phase !== "reconnecting" && (
                <small>{progress}%</small>
              )}
              {task.phase === "reconnecting" && task.lastTrustedStatus && (
                <small>
                  {it.updateLastConfirmedStage}:{" "}
                  {stageLabel(
                    task.lastTrustedStatus.stage || "reading-release",
                    it,
                  )}
                  {progress !== null ? ` · ${progress}%` : ""}
                </small>
              )}
            </>
          )}
          {completed && (
            <strong>v{taskStatus?.actualVersion || version}</strong>
          )}
        </div>
      )}
      {taskStatus?.latestAttempt?.diagnosticId &&
        task.phase === "start-failed" && (
          <small>
            {it.diagnosticIdLabel}: {taskStatus.latestAttempt.diagnosticId}
          </small>
        )}
      {!authTaskActive && authError && (
        <p role="alert" className="message error">
          {authError}
        </p>
      )}
      {!busy && (
        <div className="update-primary-actions">
          <Button
            type="button"
            variant="outline"
            className="update-check-action"
            disabled={checkPhase === "checking"}
            onClick={() => void checkForUpdates()}
          >
            <RefreshCw
              size={17}
              className={checkPhase === "checking" ? "spin" : undefined}
            />
            {checkPhase === "checking"
              ? it.checkingUpdates
              : it.checkForUpdates}
          </Button>
          {info?.updateAvailable &&
            !info.notInstallable &&
            !info.authRequired && (
              <Button
                type="button"
                disabled={blocked || checkPhase === "checking"}
                onClick={() => void start()}
              >
                <Download size={17} />
                {it.updateNow}
              </Button>
            )}
        </div>
      )}
      {info?.updateAvailable && !busy && (
        <small>
          {locale === "zh"
            ? "安装期间会短暂重启，请先保存编辑。"
            : locale === "it"
              ? "Salva le modifiche: durante l’installazione l’app verrà riavviata."
              : "Save your changes: the app will briefly restart during installation."}
        </small>
      )}
      {info?.authRequired && (
        <Button
          type="button"
          variant="outline"
          disabled={authPending}
          onClick={() => void beginGitHubLogin()}
        >
          <GitBranch size={17} />
          {it.authorizeGitHub}
        </Button>
      )}
      {githubAuth && (
        <div role="status" className="github-auth-fallback">
          <p>{authMessage}</p>
          {githubAuth.userCode && (
            <Button
              type="button"
              variant="outline"
              onClick={() => void copyGitHubAuth(githubAuth.userCode!)}
            >
              <Copy size={16} />
              {githubAuth.userCode}
            </Button>
          )}
          {githubAuth.verificationUrl && (
            <a
              href={githubAuth.verificationUrl}
              target="_blank"
              rel="noreferrer"
            >
              {it.updateLoginOpenLink}
            </a>
          )}
        </div>
      )}
      {(failed || task.phase === "superseded") && (
        <div className="update-support-actions">
          <DiagnosticReportButton />
          {installerUrl && (
            <a href={installerUrl} target="_blank" rel="noreferrer">
              {it.updateManualInstaller}
            </a>
          )}
        </div>
      )}
    </div>
  );
}
