import { chromium } from "@playwright/test";

// Run only inside the disposable acceptance installation. No API interception:
// the click must pass through the installed web server and native manager.
const [version] = process.argv.slice(2);
if (
  process.env.GITHUB_ACTIONS !== "true" ||
  process.env.RUNNER_ENVIRONMENT !== "github-hosted" ||
  !version
) {
  throw new Error(
    "The real update-entry probe requires an isolated hosted runner.",
  );
}
const browser = await chromium.launch({ channel: "msedge", headless: true });
try {
  const page = await browser.newPage();
  await page.goto("http://127.0.0.1:3000/?open-update=1", {
    waitUntil: "load",
    timeout: 30000,
  });
  const panel = page.getByRole("dialog");
  await panel.waitFor({ state: "visible", timeout: 15000 });
  if ((await panel.getAttribute("aria-modal")) === "true")
    throw new Error("The version card became modal.");
  const update = panel.getByRole("button", {
    name: /^(现在更新|Aggiorna ora|Update now)$/,
  });
  if (!(await update.isVisible())) {
    await panel
      .getByRole("button", {
        name: /^(检查更新|Controlla aggiornamenti|Check for updates)$/,
      })
      .click();
  }
  await update.waitFor({ state: "visible", timeout: 45000 });
  const responsePromise = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === "/api/system-update",
    { timeout: 150000 },
  );
  await update.click();
  const response = await responsePromise;
  const result = await response.json();
  if (
    response.status() !== 202 ||
    !result.updateId ||
    result.executorConfirmed !== true ||
    result.targetVersion !== version
  ) {
    throw new Error(
      `The real web update entry failed (HTTP ${response.status()}, ${result.error || "invalid native handshake"}).`,
    );
  }
  if (await panel.locator(".update-confirmation-step").count())
    throw new Error("A second update confirmation appeared.");
  const statusObservations = [];
  page.on("response", (statusResponse) => {
    if (
      statusResponse.request().method() !== "GET" ||
      new URL(statusResponse.url()).pathname !== "/api/system-update/status"
    )
      return;
    void statusResponse
      .json()
      .then((status) => {
        statusObservations.push({
          httpStatus: statusResponse.status(),
          status: status.status,
          stage: status.stage,
          updateId: status.updateId,
          targetVersion: status.targetVersion,
          actualVersion: status.actualVersion,
          executorAlive: status.executorAlive,
          message: status.message,
          manualReview: status.manualReview,
        });
        if (statusObservations.length > 8) statusObservations.shift();
      })
      .catch(() => {
        statusObservations.push({ httpStatus: statusResponse.status() });
        if (statusObservations.length > 8) statusObservations.shift();
      });
  });
  // Keep the original page alive across the runtime restart. An API-only or
  // direct manager cleanup would miss a web status mutex deadlock.
  try {
    const completion = panel
      .locator(".system-update-compact-status")
      .filter({
        hasText: /更新完成|更新成功|Aggiornamento completato|Update completed/i,
      })
      .waitFor({ state: "visible", timeout: 20 * 60_000 });
    const failure = page
      .waitForResponse(
        async (response) => {
          if (
            response.request().method() !== "GET" ||
            new URL(response.url()).pathname !== "/api/system-update/status"
          )
            return false;
          const status = await response.json().catch(() => null);
          return (
            status?.updateId === result.updateId &&
            ["failed", "interrupted", "superseded"].includes(status.status)
          );
        },
        { timeout: 20 * 60_000 },
      )
      .then(() => {
        throw new Error(
          "The current update reached an unsuccessful terminal state.",
        );
      });
    await Promise.race([completion, failure]);
  } catch (cause) {
    const browserState = await page.evaluate(async () => {
      const response = await fetch("/api/system-update/status", {
        cache: "no-store",
        signal: AbortSignal.timeout(10_000),
      }).catch(() => null);
      const status = response?.ok
        ? await response.json().catch(() => null)
        : null;
      return {
        locale: document.documentElement.lang,
        visibleStatus: document.querySelector(".system-update-compact-status")
          ?.textContent,
        statusHttpStatus: response?.status,
        status: status?.status,
        stage: status?.stage,
        updateId: status?.updateId,
        targetVersion: status?.targetVersion,
        actualVersion: status?.actualVersion,
        executorAlive: status?.executorAlive,
        message: status?.message,
        manualReview: status?.manualReview,
      };
    });
    throw new Error(
      `The reconnected page did not show a completed update: ${JSON.stringify({ browserState, statusObservations })}`,
      { cause },
    );
  }
  const completed = await page.evaluate(async () => {
    const response = await fetch("/api/system-update/status", {
      cache: "no-store",
    });
    if (!response.ok) throw new Error("Completion status is unavailable.");
    return response.json();
  });
  if (
    completed.status !== "complete" ||
    completed.updateId !== result.updateId ||
    (completed.actualVersion || completed.currentVersion) !== version
  ) {
    throw new Error(
      "The reconnected page did not confirm the same completed update.",
    );
  }
  process.stdout.write(JSON.stringify(result));
} finally {
  await browser.close();
}
