import { randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import {
  emitApplicationDiagnostic,
  databaseErrorCode,
} from "@/lib/app-diagnostics";
import { getStudioRuntimeInfo } from "@/lib/studio-update";
import { isLoopbackRequest } from "@/lib/request-source";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export async function GET(request: Request) {
  if (!isLoopbackRequest(request))
    return Response.json({ status: "unavailable" }, { status: 403 });
  let phase: "database-check" | "work-order-read" | "runtime-info" =
    "database-check";
  try {
    await db.$queryRaw`SELECT 1`;
    phase = "work-order-read";
    await db.$queryRaw`SELECT "id" FROM "WorkOrder" LIMIT 1`;
    phase = "runtime-info";
    return Response.json(
      {
        status: "ok",
        runtimeRunId: process.env.NGT_RUNTIME_RUN_ID,
        ...(await getStudioRuntimeInfo()),
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (cause) {
    const errorCode = databaseErrorCode(cause) ?? "HEALTH_CHECK_FAILED";
    emitApplicationDiagnostic({
      diagnosticId: randomUUID(),
      component: "application",
      severity: "error",
      eventCode: "application.health_check.failed",
      phase,
      errorCode,
    });
    return Response.json(
      { status: "unavailable", phase, errorCode },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}
