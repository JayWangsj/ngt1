import { readFile } from "node:fs/promises";
import { fork } from "node:child_process";
import { join, resolve, sep } from "node:path";
import { verifyWindowsStudioStaticAssets } from "./verify-windows-studio-static-assets.mjs";
try {
  process.loadEnvFile(process.env.NGT_ENV_FILE ?? ".env");
} catch (e) {
  if (e.code !== "ENOENT" || process.env.NGT_MANAGER_ROOT) throw e;
}
const projectRoot = process.env.NGT_STUDIO_ROOT ?? process.cwd();
const standaloneRoot = resolve(projectRoot, ".next/standalone");
const serverSource = await readFile(join(standaloneRoot, "server.js"), "utf8");
const configStartMarker = "const nextConfig = ";
const configEndMarker = "\n\nprocess.env.__NEXT_PRIVATE_STANDALONE_CONFIG";
const configStart = serverSource.indexOf(configStartMarker);
const configEnd = serverSource.indexOf(configEndMarker, configStart);
if (configStart < 0 || configEnd < 0) {
  throw new Error("Unable to read the standalone Next.js configuration.");
}
const nextConfig = JSON.parse(
  serverSource.slice(configStart + configStartMarker.length, configEnd),
);
const buildDirectory = resolve(projectRoot, ".next");
const standaloneBuildDirectory = resolve(
  standaloneRoot,
  nextConfig.distDir ?? ".next",
);
if (
  !buildDirectory.startsWith(`${resolve(projectRoot)}${sep}`) ||
  !standaloneBuildDirectory.startsWith(`${standaloneRoot}${sep}`)
) {
  throw new Error(
    "The standalone build directory must stay inside the project.",
  );
}
await verifyWindowsStudioStaticAssets({
  projectRoot,
  buildDirectory,
  standaloneBuildDirectory,
  standaloneRoot,
});
if (process.argv.includes("--verify-only")) {
  console.log("Packaged application startup verified.");
  process.exit(0);
}
const child = fork(".next/standalone/server.js", [], {
  execArgv: [
    "--require",
    join(projectRoot, "scripts/next-shutdown-bridge.cjs"),
  ],
  stdio: ["inherit", "inherit", "inherit", "ipc"],
  windowsHide: true,
  env: {
    ...process.env,
    HOSTNAME: process.env.APP_HOST || "127.0.0.1",
    NGT_STUDIO_ROOT: process.cwd(),
  },
});
let shutdownRequested = false;

function requestShutdown() {
  if (shutdownRequested) return;
  shutdownRequested = true;
  if (child.connected) child.send({ type: "ngt:shutdown" }, () => {});
}

let controlInput = "";
process.stdin.setEncoding("utf8");
function receiveControl(chunk) {
  controlInput = `${controlInput}${chunk}`.slice(-128);
  const newline = controlInput.indexOf("\n");
  if (newline < 0) return;
  const command = controlInput.slice(0, newline).trim();
  controlInput = controlInput.slice(newline + 1);
  if (command === "shutdown") requestShutdown();
}
process.stdin.on("data", receiveControl);

function finish(code) {
  process.stdin.removeListener("data", receiveControl);
  process.stdin.destroy();
  process.removeListener("SIGINT", requestShutdown);
  process.removeListener("SIGTERM", requestShutdown);
  process.exitCode = code;
}
child.on("error", (error) => {
  console.error(error);
  finish(1);
});
child.on("close", (code) => {
  finish(code ?? (shutdownRequested ? 0 : 1));
});
process.on("SIGINT", requestShutdown);
process.on("SIGTERM", requestShutdown);
