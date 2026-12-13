import { expect, test } from "./fixtures";
import type { Page } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import path from "node:path";

const screenshotDirectory = path.join(
  process.cwd(),
  ".local",
  "update-verification",
);

test.beforeAll(async () => {
  await mkdir(screenshotDirectory, { recursive: true });
});

async function switchToItalian(page: Page) {
  const italianButton = page.getByRole("button", {
    name: "Italiano",
    exact: true,
  });
  if (await italianButton.isVisible()) await italianButton.click();
}

function availableRelease() {
  return {
    installed: true,
    currentVersion: "2.0.9",
    authRequired: false,
    updateAvailable: true,
    latestVersion: "2.0.10",
    releaseName: "NGT 2.0.10",
    releaseUrl: "https://github.com/JayWangsj/ngt1/releases/tag/v2.0.10",
    releaseNotes: "Aggiornamenti affidabili e correzioni.",
    publishedAt: "2026-10-14T12:00:00Z",
    downloadSize: 240_000_000,
  };
}

async function mockAvailableCheck(page: Page) {
  await page.route("**/api/system-update", (route) =>
    route.fulfill({
      status: route.request().method() === "POST" ? 202 : 200,
      contentType: "application/json",
      body: JSON.stringify(
        route.request().method() === "POST"
          ? {
              started: true,
              status: "starting",
              stage: "starting",
              updateId: "0bd7d5ac-4cd6-4a7e-9fd4-d11c136caf16",
              targetVersion: "2.0.10",
              currentVersion: "2.0.9",
              createdAt: new Date().toISOString(),
            }
          : availableRelease(),
      ),
    }),
  );
}

async function mockIdleTask(page: Page) {
  await page.route("**/api/system-update/status", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ status: "idle", currentVersion: "2.0.9" }),
    }),
  );
}

test("interrupted update popover shows one warning and aligned actions", async ({
  page,
}) => {
  await page.route("**/api/system-update", (route) =>
    route.fulfill({
      json: {
        ...availableRelease(),
        currentVersion: "2.0.32",
        latestVersion: "2.0.32",
        releaseUrl: "https://github.com/JayWangsj/ngt1/releases/tag/v2.0.32",
        updateAvailable: false,
      },
    }),
  );
  await page.route("**/api/system-update/status", (route) =>
    route.fulfill({
      json: {
        status: "interrupted",
        currentVersion: "2.0.32",
        manualReview: true,
      },
    }),
  );
  await page.goto("/settings");
  await page.evaluate(() => {
    document.cookie = "ngt-locale=zh; Path=/; SameSite=Lax";
  });
  await page.reload();
  await page.locator(".sidebar-update-entry").click();
  const dialog = page.getByRole("dialog");
  const warning = "更新任务已中断。请先核实详情，再决定是否重试。";
  await expect(dialog.getByText(warning, { exact: true })).toHaveCount(1);
  await expect(dialog.getByRole("alert")).toHaveCount(1);
  for (const viewport of [
    { width: 1366, height: 768 },
    { width: 1920, height: 1080 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(viewport);
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    const status = await dialog
      .locator(".system-update-compact-status")
      .boundingBox();
    const heading = await dialog.locator("header h2").boundingBox();
    const check = await dialog
      .getByRole("button", { name: "检查更新", exact: true })
      .boundingBox();
    const diagnostics = await dialog
      .getByRole("button", { name: "导出诊断报告", exact: true })
      .boundingBox();
    expect(Math.abs(heading!.x - status!.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(check!.x - diagnostics!.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(check!.width - diagnostics!.width)).toBeLessThanOrEqual(1);
    const box = await dialog.boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width);
    expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height);
    await dialog.screenshot({
      path: path.join(screenshotDirectory, `interrupted-${viewport.width}.png`),
    });
  }
});

test("persists a reservation failure across refresh and exports its diagnostic report", async ({
  page,
}) => {
  let failed = false;
  let reveals = 0;
  const attempt = {
    diagnosticId: "40617e25-5319-4527-9ffe-db10dc43d67a",
    command: "reserve-update",
    phase: "reserve-update",
    outcome: "failed",
    errorCode: "RELEASE_INTEGRITY_FAILED",
    installationStarted: false,
    recoveryStatus: "not-started",
    updatedAt: "2026-12-04T01:00:00Z",
  };
  const status = () => ({
    status: "idle",
    currentVersion: "2.0.27",
    ...(failed ? { latestAttempt: attempt } : {}),
  });
  await page.route("**/api/system-update/status", (route) =>
    route.fulfill({ json: status() }),
  );
  await page.route("**/api/system-update", (route) => {
    if (route.request().method() === "POST") {
      failed = true;
      return route.fulfill({
        status: 409,
        json: {
          error: `manager_command_failed:${attempt.diagnosticId}`,
          latestAttempt: attempt,
        },
      });
    }
    return route.fulfill({
      json: {
        ...availableRelease(),
        currentVersion: "2.0.27",
        latestVersion: "2.0.28",
        status: status(),
      },
    });
  });
  await page.route("**/api/diagnostics/reports", (route) => {
    if (route.request().postDataJSON().action === "reveal") {
      reveals++;
      return route.fulfill({ json: { opened: true } });
    }
    return route.fulfill({
      json: {
        reportId:
          "NGTManager-diagnostics-20261204T010000Z-00000000-0000-4000-8000-000000000001.txt",
      },
    });
  });
  await page.goto("/settings");
  await page.evaluate(() => {
    document.cookie = "ngt-locale=zh; Path=/; SameSite=Lax";
  });
  await page.reload();
  await page.locator(".sidebar-update-entry").click();
  let dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "现在更新", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText(
    "当前版本文件校验未通过",
  );
  await expect(dialog.getByRole("alert")).not.toContainText("已尝试恢复");
  await expect(dialog).toContainText(attempt.diagnosticId);
  await dialog.getByRole("button", { name: "检查更新", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("尚未开始安装");
  await page.reload();
  await page.locator(".sidebar-update-entry").click();
  dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("alert")).toContainText(
    "当前版本文件校验未通过",
  );
  await dialog.getByRole("button", { name: "导出诊断报告" }).click();
  await dialog.getByRole("button", { name: "打开所在文件夹" }).click();
  await expect.poll(() => reveals).toBe(1);
});

test("keeps a superseded recovery failure informational with diagnostics and the next update", async ({
  page,
}) => {
  let started = false;
  await page.route("**/api/system-update", (route) => {
    if (route.request().method() === "POST") started = true;
    return route.fulfill({
      status: route.request().method() === "POST" ? 202 : 200,
      contentType: "application/json",
      body: JSON.stringify(
        route.request().method() === "POST"
          ? {
              started: true,
              status: "starting",
              updateId: "next-update",
              targetVersion: "2.0.28",
            }
          : {
              ...availableRelease(),
              currentVersion: "2.0.27",
              latestVersion: "2.0.28",
            },
      ),
    });
  });
  await page.route("**/api/system-update/status", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(
        started
          ? {
              status: "starting",
              updateId: "next-update",
              targetVersion: "2.0.28",
            }
          : {
              status: "superseded",
              previousStatus: "failed",
              previousUpdateId: "old-update",
              manualInstallId: "manual-repair",
              currentVersion: "2.0.27",
              actualVersion: "2.0.27",
              manualReview: false,
            },
      ),
    }),
  );
  await page.route("**/api/system-update/status/log", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        log: "Original update and recovery failure; retained after verified repair.",
      }),
    }),
  );
  await page.goto("/settings");
  await page.evaluate(() => {
    document.cookie = "ngt-locale=zh; Path=/; SameSite=Lax";
  });
  await page.reload();
  const entry = page.locator(".sidebar-update-entry");
  await expect(entry).toContainText("历史更新任务已由经过验证的安装替代");
  await entry.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.locator(".system-update-compact-status")).toContainText(
    "历史更新任务已由经过验证的安装替代",
  );
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await page.route("**/api/diagnostics/reports", (route) =>
    route.fulfill({
      json: {
        reportId:
          "NGTManager-diagnostics-20261204T010000Z-00000000-0000-4000-8000-000000000001.txt",
      },
    }),
  );
  await dialog.getByRole("button", { name: "导出诊断报告" }).click();
  await expect(
    dialog.getByRole("button", { name: "打开所在文件夹" }),
  ).toBeVisible();
  await page
    .getByRole("dialog", { name: "导出诊断报告", exact: true })
    .getByRole("button", { name: "关闭", exact: true })
    .click();
  await dialog.getByRole("button", { name: "现在更新", exact: true }).click();
  await expect.poll(() => started).toBe(true);
});

test("keeps an unverified recovery failure visible as an error", async ({
  page,
}) => {
  await mockAvailableCheck(page);
  await page.route("**/api/system-update/status", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        status: "failed",
        recoveryStatus: "failed",
        manualReview: true,
        updateId: "failed-update",
        currentVersion: "2.0.9",
      }),
    }),
  );
  await page.goto("/settings");
  await page.evaluate(() => {
    document.cookie = "ngt-locale=zh; Path=/; SameSite=Lax";
  });
  await page.reload();
  await page.locator(".sidebar-update-entry").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("alert")).toContainText("旧版本恢复未通过验证");
  await expect(
    dialog.getByRole("button", { name: "导出诊断报告" }),
  ).toBeVisible();
});

test("shows concise sidebar update-check statuses in both locales", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.localStorage.setItem("ngt-auto-update-check", "false");
  });
  await page.route("**/api/system-update/status", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        status: "idle",
        currentVersion: "v2.0.13",
        installInstanceId: "sidebar-summary-test",
      }),
    }),
  );

  const checkResponses = [
    {
      status: 200,
      body: {
        installed: true,
        currentVersion: "2.0.13",
        authRequired: false,
        updateAvailable: false,
        latestVersion: "2.0.13",
        installInstanceId: "sidebar-summary-test",
      },
    },
    { status: 503, body: { error: "check_failed" } },
    {
      status: 200,
      body: {
        installed: true,
        currentVersion: "2.0.13",
        authRequired: false,
        updateAvailable: true,
        latestVersion: "v2.0.14",
        installInstanceId: "sidebar-summary-test",
      },
    },
    { status: 503, body: { error: "check_failed" } },
    {
      status: 200,
      body: {
        installed: true,
        currentVersion: "2.0.13",
        authRequired: false,
        updateAvailable: false,
        notInstallable: true,
        latestVersion: "2.0.14",
        installInstanceId: "sidebar-summary-test",
      },
    },
    {
      status: 200,
      body: {
        installed: true,
        currentVersion: "2.0.13",
        authRequired: true,
        updateAvailable: false,
        installInstanceId: "sidebar-summary-test",
      },
    },
  ];
  let checkRequests = 0;
  let releaseInitialCheck!: () => void;
  const initialCheckBlocked = new Promise<void>((resolve) => {
    releaseInitialCheck = resolve;
  });
  await page.route("**/api/system-update", async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const index = checkRequests++;
    if (index === 0) await initialCheckBlocked;
    const response =
      checkResponses[index] || checkResponses[checkResponses.length - 1];
    return route.fulfill({
      status: response.status,
      contentType: "application/json",
      body: JSON.stringify(response.body),
    });
  });

  await page.goto("/settings");
  await page.evaluate(() => {
    document.cookie = "ngt-locale=zh; Path=/; SameSite=Lax";
  });
  await page.reload();
  const summary = page.locator(".sidebar-update-copy small");
  await expect(summary).toHaveText("尚未检查");
  await expect(page.locator(".sidebar-update-copy strong")).toHaveText(
    "v2.0.13",
  );
  await expect(page.locator(".sidebar-update-entry")).toHaveAttribute(
    "aria-label",
    /^v2\.0\.13:/,
  );
  expect(checkRequests).toBe(0);

  await page.locator(".sidebar-update-entry").click();
  await expect(page).toHaveURL(/\/settings\/?$/);
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(summary).toHaveText("正在检查…");
  releaseInitialCheck();
  await expect(summary).toHaveText("已是最新");

  const chineseCheckButton = page.getByRole("button", {
    name: "检查更新",
    exact: true,
  });
  await chineseCheckButton.click();
  await expect(summary).toHaveText("检查失败");
  await chineseCheckButton.click();
  await expect(summary).toHaveText("发现 v2.0.14");
  await expect(page.locator(".sidebar-update-dot")).toBeVisible();
  await chineseCheckButton.click();
  await expect(summary).toHaveText("检查失败 · 上次发现 v2.0.14");
  await chineseCheckButton.click();
  await expect(summary).toHaveText("更新不可用");
  await chineseCheckButton.click();
  await expect(summary).toHaveText("需要授权");
});

test("prioritizes active and failed update-task statuses in the sidebar", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.localStorage.setItem("ngt-auto-update-check", "false");
  });
  let taskStatus: Record<string, unknown> = {
    status: "idle",
    currentVersion: "2.0.13",
    installInstanceId: "sidebar-task-summary-test",
  };
  await page.route("**/api/system-update/status", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(taskStatus),
    }),
  );
  const checkResponses = [
    {
      status: 200,
      body: {
        installed: true,
        currentVersion: "2.0.13",
        authRequired: false,
        updateAvailable: true,
        latestVersion: "2.0.14",
        installInstanceId: "sidebar-task-summary-test",
      },
    },
    { status: 503, body: { error: "check_failed" } },
    {
      status: 200,
      body: {
        installed: true,
        currentVersion: "2.0.13",
        authRequired: false,
        updateAvailable: false,
        latestVersion: "2.0.13",
        installInstanceId: "sidebar-task-summary-test",
      },
    },
    { status: 503, body: { error: "check_failed" } },
  ];
  let checkRequests = 0;
  await page.route("**/api/system-update", (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const response = checkResponses[checkRequests++];
    return route.fulfill({
      status: response.status,
      contentType: "application/json",
      body: JSON.stringify(response.body),
    });
  });

  await page.goto("/settings");
  await switchToItalian(page);
  const summary = page.locator(".sidebar-update-copy small");
  await expect(summary).toHaveText("Non ancora controllato");

  await page.locator(".sidebar-update-entry").click();
  await expect(summary).toHaveText("Nuova versione v2.0.14");
  const italianCheckButton = page.getByRole("button", {
    name: "Controlla aggiornamenti",
    exact: true,
  });
  await italianCheckButton.click();
  await expect(summary).toHaveText(
    "Controllo non riuscito · già disponibile v2.0.14",
  );
  await italianCheckButton.click();
  await expect(summary).toHaveText("Aggiornato");
  await italianCheckButton.click();
  await expect(summary).toHaveText("Controllo non riuscito");
  await page.goto("/settings");

  taskStatus = {
    status: "running",
    stage: "checking",
    executorAlive: true,
    currentVersion: "2.0.13",
  };
  await page.reload();
  await expect(summary).toHaveText("Controllo in corso…");

  taskStatus = {
    status: "running",
    stage: "installing",
    executorAlive: true,
    currentVersion: "2.0.13",
  };
  await page.reload();
  await expect(summary).toHaveText("Aggiornamento in corso…");

  taskStatus = {
    status: "failed",
    currentVersion: "2.0.13",
  };
  await page.reload();
  await expect(summary).toHaveText("Aggiornamento non riuscito");

  taskStatus = {
    status: "failed",
    recoveryStatus: "succeeded",
    currentVersion: "2.0.13",
  };
  await page.reload();
  await expect(summary).toHaveText(
    "Aggiornamento non riuscito · versione ripristinata",
  );

  taskStatus = {
    status: "interrupted",
    currentVersion: "2.0.13",
  };
  await page.reload();
  await expect(summary).toHaveText("Aggiornamento interrotto");
});

test("ignores a stale active status when already current", async ({ page }) => {
  await page.route("**/api/system-update", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        installed: true,
        currentVersion: "2.0.9",
        authRequired: false,
        updateAvailable: false,
        latestVersion: "2.0.9",
        status: { status: "checking", stage: "checking" },
      }),
    }),
  );
  await page.route("**/api/system-update/status", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ status: "idle" }),
    }),
  );

  await page.goto("/settings/system-update");
  await switchToItalian(page);
  await expect(
    page.getByRole("button", { name: "Controlla aggiornamenti", exact: true }),
  ).toBeEnabled();
  await expect(page.locator(".update-progress-card")).toHaveCount(0);
});

test("stops monitoring when the updater becomes idle", async ({ page }) => {
  await page.route("**/api/system-update", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        installed: true,
        currentVersion: "2.0.8",
        authRequired: false,
        updateAvailable: true,
        latestVersion: "2.0.9",
        status: {
          status: "checking",
          stage: "checking",
          latestVersion: "v2.0.9",
        },
      }),
    }),
  );
  await page.route("**/api/system-update/status", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ status: "idle" }),
    }),
  );

  await page.goto("/settings/system-update");
  await switchToItalian(page);
  await expect(
    page.getByRole("button", { name: "Controlla aggiornamenti", exact: true }),
  ).toBeEnabled({ timeout: 5_000 });
  await expect(page.locator(".update-progress-card")).toHaveCount(0);
});

test("captures the checking state without a phantom install card", async ({
  page,
}) => {
  let releaseCheck!: () => void;
  const blocked = new Promise<void>((resolve) => {
    releaseCheck = resolve;
  });
  await page.route("**/api/system-update", async (route) => {
    await blocked;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        installed: true,
        currentVersion: "2.0.9",
        authRequired: false,
        updateAvailable: false,
        latestVersion: "2.0.9",
      }),
    });
  });
  await mockIdleTask(page);

  await page.goto("/settings/system-update");
  await expect(
    page.getByRole("button", { name: "Controllo…", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".update-progress-card")).toHaveCount(0);
  await expect(
    page.getByText("Il sistema è aggiornato.", { exact: true }),
  ).toHaveCount(0);
  await page.screenshot({
    path: path.join(screenshotDirectory, "03-checking-no-progress.png"),
    animations: "disabled",
  });
  releaseCheck();
  await expect(
    page.getByText("Il sistema è aggiornato.", { exact: true }),
  ).toBeVisible();
});

test("retries the first status read automatically and keeps the update page as a manual check entry", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.localStorage.setItem("ngt-auto-update-check", "false");
  });
  let statusReads = 0;
  let updateChecks = 0;
  await page.route("**/api/system-update/status", (route) => {
    statusReads += 1;
    return route.fulfill({
      status: statusReads === 1 ? 503 : 200,
      contentType: "application/json",
      body: JSON.stringify(
        statusReads === 1
          ? { status: "verifying-task", message: "temporary failure" }
          : {
              status: "idle",
              currentVersion: "2.0.9",
              installInstanceId: "test-install-a",
            },
      ),
    });
  });
  await page.route("**/api/system-update", (route) => {
    updateChecks += 1;
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ...availableRelease(),
        updateAvailable: false,
        latestVersion: "2.0.9",
        installInstanceId: "test-install-a",
        status: { status: "idle", currentVersion: "2.0.9" },
      }),
    });
  });

  await page.goto("/settings");
  await expect.poll(() => statusReads).toBeGreaterThan(1);
  expect(updateChecks).toBe(0);

  await page.goto("/settings/system-update");
  await expect.poll(() => updateChecks).toBe(1);
  await expect(
    page.getByRole("button", { name: "Controlla aggiornamenti", exact: true }),
  ).toBeEnabled();
  await page
    .getByRole("button", { name: "Controlla aggiornamenti", exact: true })
    .click();
  await expect.poll(() => updateChecks).toBe(2);
});

test("reuses a recent install-scoped update result after a page reload", async ({
  page,
}) => {
  let updateChecks = 0;
  await page.route("**/api/system-update/status", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        status: "idle",
        currentVersion: "2.0.9",
        installInstanceId: "test-install-cache",
      }),
    }),
  );
  await page.route("**/api/system-update", (route) => {
    updateChecks += 1;
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ...availableRelease(),
        updateAvailable: false,
        latestVersion: "2.0.9",
        installInstanceId: "test-install-cache",
        status: { status: "idle", currentVersion: "2.0.9" },
      }),
    });
  });

  await page.goto("/settings/system-update");
  await expect(
    page.getByText("Il sistema è aggiornato.", { exact: true }),
  ).toBeVisible();
  expect(updateChecks).toBe(1);
  await page.reload();
  await page.locator(".sidebar-update-entry").click();
  await expect(
    page.getByText("Il sistema è aggiornato.", { exact: true }),
  ).toBeVisible();
  expect(updateChecks).toBe(1);
});

test("continues monitoring an active update beyond the previous four-minute limit", async ({
  page,
}) => {
  await page.clock.install({ time: new Date("2026-10-15T12:00:00.000Z") });
  let started = false;
  let statusReads = 0;
  let completedStatusReads = 0;
  const monitoringRequestTimes: number[] = [];
  await page.route("**/api/system-update/status", async (route) => {
    statusReads += 1;
    if (started) {
      monitoringRequestTimes.push(await page.evaluate(() => Date.now()));
    }
    const status = started
      ? {
          status: "running",
          stage: "installing",
          updateId: "0bd7d5ac-4cd6-4a7e-9fd4-d11c136caf16",
          targetVersion: "2.0.10",
          currentVersion: "2.0.9",
          executorAlive: true,
          executorConfirmed: true,
          updatedAt: "2026-10-15T12:00:00.000Z",
        }
      : { status: "idle", currentVersion: "2.0.9" };
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(status),
    });
    completedStatusReads += 1;
  });
  await page.route("**/api/system-update", (route) => {
    if (route.request().method() === "POST") {
      started = true;
      return route.fulfill({
        status: 202,
        contentType: "application/json",
        body: JSON.stringify({
          status: "starting",
          stage: "starting",
          updateId: "0bd7d5ac-4cd6-4a7e-9fd4-d11c136caf16",
          targetVersion: "2.0.10",
          currentVersion: "2.0.9",
        }),
      });
    }
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(availableRelease()),
    });
  });

  await page.goto("/settings/system-update");
  await expect.poll(() => completedStatusReads).toBeGreaterThan(0);
  const updateStartedAt = await page.evaluate(() => Date.now());
  const updateStartResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/system-update") &&
      response.request().method() === "POST",
  );
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Aggiorna ora" })
    .click();
  expect((await updateStartResponse).status()).toBe(202);
  expect(started).toBe(true);
  await page.clock.runFor(1_000);
  await expect.poll(() => monitoringRequestTimes.length).toBeGreaterThan(0);
  for (let seconds = 0; seconds < 300; seconds += 5) {
    await page.clock.runFor(5_000);
    await expect.poll(() => completedStatusReads).toBe(statusReads);
  }
  expect(monitoringRequestTimes.length).toBeGreaterThan(0);
  expect(
    monitoringRequestTimes[monitoringRequestTimes.length - 1],
  ).toBeGreaterThan(updateStartedAt + 4 * 60_000);
  await expect(page.locator(".system-update-compact-status")).toContainText(
    "Installazione",
  );
});

test("sidebar version entry hover stays contained and collapses cleanly", async ({
  page,
}) => {
  await mockAvailableCheck(page);
  await mockIdleTask(page);
  await page.goto("/settings");
  await expect
    .poll(() =>
      page
        .locator("body")
        .evaluate((element) => getComputedStyle(element).backgroundColor),
    )
    .toBe("rgb(255, 255, 255)");
  await switchToItalian(page);

  const entry = page.locator(".sidebar-update-entry");
  const icon = entry.locator(".sidebar-update-icon svg");
  const version = entry.locator(".sidebar-update-copy strong");
  const summary = entry.locator(".sidebar-update-copy small");
  const arrow = entry.locator(".sidebar-update-arrow");
  await expect(icon).toHaveClass(/lucide-refresh-cw/);
  await expect(icon).toHaveAttribute("width", "19");
  await expect(arrow).toBeVisible();
  const initialBackground = await entry.evaluate(
    (node) => getComputedStyle(node).backgroundColor,
  );
  const initialIconColor = await icon.evaluate(
    (node) => getComputedStyle(node).color,
  );
  expect(await entry.evaluate((node) => getComputedStyle(node).overflow)).toBe(
    "clip",
  );

  const initialGeometry = await Promise.all(
    [icon, version, summary].map((node) => node.boundingBox()),
  );
  await version.hover();
  await expect
    .poll(() =>
      arrow.evaluate(
        (node) => new DOMMatrixReadOnly(getComputedStyle(node).transform).m41,
      ),
    )
    .toBeCloseTo(3, 0);
  await expect
    .poll(() =>
      entry.evaluate((node) => getComputedStyle(node).backgroundColor),
    )
    .not.toBe(initialBackground);
  await expect
    .poll(() => icon.evaluate((node) => getComputedStyle(node).color))
    .not.toBe(initialIconColor);
  expect(
    await version.evaluate((node) => getComputedStyle(node).overflow),
  ).toBe("visible");
  expect(
    await entry.evaluate((node) => {
      const style = getComputedStyle(node);
      return [
        style.borderTopLeftRadius,
        style.borderTopRightRadius,
        style.borderBottomRightRadius,
        style.borderBottomLeftRadius,
      ];
    }),
  ).toEqual(["8px", "8px", "8px", "8px"]);
  const underlineGeometry = await version.evaluate((node) => {
    const style = getComputedStyle(node, "::after");
    return {
      opacity: Number.parseFloat(style.opacity),
      scaleX: new DOMMatrixReadOnly(style.transform).m11,
      underlineWidth: Number.parseFloat(style.width),
      textWidth: node.getBoundingClientRect().width,
      bottom: style.bottom,
    };
  });
  expect(underlineGeometry.opacity).toBeGreaterThan(0.9);
  expect(underlineGeometry.scaleX).toBeGreaterThan(0.9);
  expect(underlineGeometry.bottom).toBe("2px");
  expect(
    Math.abs(underlineGeometry.underlineWidth - underlineGeometry.textWidth),
  ).toBeLessThanOrEqual(1);
  await expect
    .poll(async () => {
      const currentGeometry = await Promise.all(
        [icon, version, summary].map((node) => node.boundingBox()),
      );
      return currentGeometry.every((box, index) => {
        const initial = initialGeometry[index];
        return Boolean(
          box &&
          initial &&
          Math.abs(box.x - initial.x) <= 1 &&
          Math.abs(box.y - initial.y) <= 1 &&
          Math.abs(box.width - initial.width) <= 1 &&
          Math.abs(box.height - initial.height) <= 1,
        );
      });
    })
    .toBe(true);
  await entry.screenshot({
    path: path.join(screenshotDirectory, "07-sidebar-update-entry-hover.png"),
  });

  await page.mouse.move(0, 0);
  await expect
    .poll(() => entry.evaluate((node) => node.matches(":hover")))
    .toBe(false);
  await expect
    .poll(() =>
      entry.evaluate((node) => getComputedStyle(node).backgroundColor),
    )
    .toBe(initialBackground);
  await expect
    .poll(() => icon.evaluate((node) => getComputedStyle(node).color))
    .toBe(initialIconColor);
  await expect
    .poll(() =>
      arrow.evaluate(
        (node) => new DOMMatrixReadOnly(getComputedStyle(node).transform).m41,
      ),
    )
    .toBeCloseTo(0, 0);
  await expect
    .poll(() =>
      version.evaluate(
        (node) =>
          new DOMMatrixReadOnly(getComputedStyle(node, "::after").transform)
            .m11,
      ),
    )
    .toBeCloseTo(0, 0);

  await page.emulateMedia({ reducedMotion: "reduce" });
  await entry.hover();
  await expect
    .poll(() =>
      arrow.evaluate((node) => {
        const transform = getComputedStyle(node).transform;
        return transform === "none" ? 0 : new DOMMatrixReadOnly(transform).m41;
      }),
    )
    .toBeCloseTo(0, 0);
  await expect
    .poll(() =>
      version.evaluate(
        (node) =>
          new DOMMatrixReadOnly(getComputedStyle(node, "::after").transform)
            .m11,
      ),
    )
    .toBeGreaterThan(0.9);
  await page.mouse.move(0, 0);
  await page.emulateMedia({ reducedMotion: "no-preference" });

  await page.keyboard.press("Tab");
  await entry.focus();
  await expect
    .poll(() => entry.evaluate((node) => node.matches(":focus-visible")))
    .toBe(true);
  await expect
    .poll(() =>
      version.evaluate(
        (node) =>
          new DOMMatrixReadOnly(getComputedStyle(node, "::after").transform)
            .m11,
      ),
    )
    .toBeGreaterThan(0.9);

  await page.getByRole("button", { name: "Riduci barra laterale" }).click();
  await expect(page.locator("html")).toHaveAttribute(
    "data-sidebar-collapsed",
    "true",
  );
  await expect(icon).toBeVisible();
  await expect(version).toBeHidden();
  await expect(arrow).toBeHidden();
  const collapsedBackground = await entry.evaluate(
    (node) => getComputedStyle(node).backgroundColor,
  );
  const collapsedSpacing = await entry.evaluate((node) => {
    const entryBounds = node.getBoundingClientRect();
    const iconBounds = node
      .querySelector(".sidebar-update-icon")!
      .getBoundingClientRect();
    return {
      iconCenterOffset: Math.abs(
        iconBounds.top +
          iconBounds.height / 2 -
          (entryBounds.top + entryBounds.height / 2),
      ),
    };
  });
  expect(collapsedSpacing.iconCenterOffset).toBeLessThanOrEqual(1);
  expect(
    await page
      .locator(".sidebar")
      .evaluate((node) => node.scrollWidth - node.clientWidth),
  ).toBeLessThanOrEqual(1);
  await entry.hover();
  await expect
    .poll(() =>
      entry.evaluate((node) => getComputedStyle(node).backgroundColor),
    )
    .not.toBe(collapsedBackground);
  await entry.screenshot({
    path: path.join(
      screenshotDirectory,
      "08-sidebar-update-entry-collapsed.png",
    ),
  });
});

for (const width of [1280, 390]) {
  test(`saves diagnostic report and keeps it available after folder reveal failure at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await mockAvailableCheck(page);
    await mockIdleTask(page);
    await page.route("**/api/diagnostics/reports", (route) =>
      route.fulfill(
        route.request().postDataJSON().action === "reveal"
          ? { status: 503, json: { errorCode: "REPORT_UNAVAILABLE" } }
          : {
              json: {
                reportPath:
                  "C:\\Users\\Test\\Documents\\NGTManager\\diagnostics\\report.txt",
                reportId:
                  "NGTManager-diagnostics-20261204T010000Z-00000000-0000-4000-8000-000000000001.txt",
              },
            },
      ),
    );
    await page.goto("/settings/data");
    await page.evaluate(() => {
      document.cookie = "ngt-locale=zh; Path=/; SameSite=Lax";
    });
    await page.reload();
    const card = page
      .locator(".settings-action")
      .filter({ has: page.locator("strong", { hasText: "导出诊断报告" }) });
    const before = await card.boundingBox();
    await card
      .getByRole("button", { name: "导出诊断报告", exact: true })
      .click();
    const result = page.getByRole("dialog", {
      name: "导出诊断报告",
      exact: true,
    });
    await expect(result.getByRole("status")).toContainText("报告已保存");
    await expect(result).toContainText("C:\\Users\\Test\\Documents");
    await expect(card.getByRole("status")).toHaveCount(0);
    expect((await card.boundingBox())!.height).toBe(before!.height);
    await result.getByRole("button", { name: "打开所在文件夹" }).click();
    await expect(result.getByRole("alert")).toContainText("报告仍已保存");
    await expect(result).toContainText("report.txt");
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    await result.getByRole("button", { name: "关闭", exact: true }).click();
    await expect(result).toHaveCount(0);
    await expect(
      card.getByRole("button", { name: "导出诊断报告", exact: true }),
    ).toBeFocused();
    await page.screenshot({
      path: `.local/update-verification/diagnostics-${width}.png`,
      fullPage: true,
    });
  });
}

test("captures bounded client failures without private messages or rejection reasons", async ({
  page,
}) => {
  await mockAvailableCheck(page);
  await mockIdleTask(page);
  const reports: string[] = [];
  await page.route("**/api/diagnostics/export", (route) => {
    reports.push(route.request().postData() || "");
    return route.fulfill({ json: { accepted: true } });
  });
  await page.goto("/settings");
  await expect(page.locator(".sidebar-update-entry")).toBeVisible();
  await page.evaluate(() => {
    window.dispatchEvent(
      new PromiseRejectionEvent("unhandledrejection", {
        promise: Promise.resolve(),
        reason: "PRIVATE_CUSTOMER_SECRET",
      }),
    );
    for (let i = 0; i < 40; i++)
      window.dispatchEvent(
        new ErrorEvent("error", {
          message: "PRIVATE_CUSTOMER_SECRET",
          filename: "C:/private/customer.txt",
        }),
      );
  });
  await expect.poll(() => reports.length).toBe(30);
  expect(reports.join("")).not.toContain("PRIVATE_CUSTOMER_SECRET");
  expect(reports.join("")).not.toContain("customer.txt");
  expect(reports.map((body) => JSON.parse(body).eventCode)).toContain(
    "CLIENT_REJECTION_UNHANDLED",
  );
});

test("reconnects to a completed task and preserves completion after a failed recheck", async ({
  page,
}) => {
  let responseMode: "running" | "offline" | "complete" = "running";
  await mockAvailableCheck(page);
  await page.route("**/api/system-update/status", async (route) => {
    if (responseMode === "offline") return route.abort();
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        status: responseMode,
        stage: responseMode === "complete" ? "complete" : "installing",
        updateId: "0bd7d5ac-4cd6-4a7e-9fd4-d11c136caf16",
        executorAlive: responseMode !== "complete",
        targetVersion: "2.0.10",
        currentVersion: responseMode === "complete" ? "2.0.10" : "2.0.9",
        actualVersion: responseMode === "complete" ? "2.0.10" : undefined,
        updatedAt: new Date().toISOString(),
      }),
    });
  });
  await page.goto("/settings/system-update");
  await switchToItalian(page);
  await expect(page.locator(".system-update-compact-status")).toContainText(
    "Installazione",
  );
  responseMode = "offline";
  await expect(page.locator(".system-update-compact-status")).toContainText(
    "Riconnessione",
  );
  responseMode = "complete";
  await expect(page.locator(".system-update-compact-status")).toContainText(
    "Aggiornamento completato",
    { timeout: 20000 },
  );
  await page.route("**/api/system-update", (route) => route.abort());
  await page
    .getByRole("button", { name: "Controlla aggiornamenti", exact: true })
    .click();
  await expect(page.locator(".system-update-compact-status")).toContainText(
    "Aggiornamento completato",
  );
});

test("launch failure renders one error and authorization connection failures remain distinct", async ({
  page,
}) => {
  await mockIdleTask(page);
  await page.route("**/api/system-update", (route) =>
    route.fulfill(
      route.request().method() === "POST"
        ? { status: 503, json: { error: "update_start_failed" } }
        : { json: availableRelease() },
    ),
  );
  await page.route("**/api/system-update/auth", (route) =>
    route.fulfill({ json: { status: "idle" } }),
  );
  await page.goto("/settings");
  await page.locator(".sidebar-update-entry").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: /Aggiorna ora/ }).click();
  await expect(dialog.getByRole("alert")).toHaveCount(1);
  await page.reload();
  await page.route("**/api/system-update/auth", (route) =>
    route.fulfill({ status: 503, json: { error: "private server exception" } }),
  );
  await page.locator(".sidebar-update-entry").click();
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText(
    "Impossibile contattare il servizio di autorizzazione",
  );
  await expect(page.getByRole("dialog")).not.toContainText(
    "private server exception",
  );
});
