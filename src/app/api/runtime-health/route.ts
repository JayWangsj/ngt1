import { readFile, lstat } from "node:fs/promises";
import path from "node:path";
import { isSameOriginRequest } from "@/lib/request-source";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
async function state(root: string, name: string) {
  const file = path.join(root, "state/runtime", name);
  const metadata = await lstat(file);
  if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.size > 16384)
    throw new Error("STATE_INVALID");
  return JSON.parse(await readFile(file, "utf8"));
}
export async function GET(request: Request) {
  const headers = { "Cache-Control": "no-store" };
  if (!isSameOriginRequest(request))
    return Response.json({ status: "unavailable" }, { status: 403, headers });
  const root = process.env.NGT_MANAGER_ROOT;
  if (!root)
    return Response.json({ status: "healthy", managed: false }, { headers });
  try {
    const run = await state(root, "run-state.json");
    try {
      const gate = await state(root, "recovery-gate.json");
      if (gate.formatVersion !== 1 || gate.runId !== run.runId)
        throw new Error("RECOVERY_IDENTITY_UNVERIFIED");
      return Response.json(
        { status: gate.status === "blocked" ? "blocked" : "recovering" },
        { headers },
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        return Response.json(
          { status: "checking", errorCode: "RECOVERY_STATE_UNVERIFIED" },
          { headers },
        );
    }
    const health = await state(root, "health.json");
    if (
      health.formatVersion !== 1 ||
      health.runId !== run.runId ||
      run.phase !== "running" ||
      run.endedAtUtc ||
      !["healthy", "checking", "reconnecting", "blocked"].includes(
        health.status,
      ) ||
      !Number.isFinite(Date.parse(health.updatedAt)) ||
      Math.abs(Date.now() - Date.parse(health.updatedAt)) > 15000
    )
      throw new Error("STATE_STALE");
    return Response.json(
      {
        status: health.status,
        database: health.database === true,
        application: health.application === true,
        errorCode:
          typeof health.errorCode === "string" &&
          /^[A-Z0-9_]{2,64}$/.test(health.errorCode)
            ? health.errorCode
            : "none",
        attempts: Number.isInteger(health.attempts) ? health.attempts : 0,
      },
      { headers },
    );
  } catch {
    return Response.json(
      { status: "checking", errorCode: "RUNTIME_STATE_UNVERIFIED" },
      { headers },
    );
  }
}
