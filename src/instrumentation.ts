import type { Instrumentation } from "next";
import { emitApplicationDiagnostic } from "@/lib/app-diagnostics";

export const onRequestError: Instrumentation.onRequestError = async (
  error,
  _request,
  context,
) => {
  const phase = context.routeType;
  if (
    phase !== "render" &&
    phase !== "route" &&
    phase !== "action" &&
    phase !== "proxy"
  )
    return;
  emitApplicationDiagnostic({
    diagnosticId: globalThis.crypto.randomUUID(),
    component: "application",
    severity: "error",
    eventCode: "application.request.unhandled",
    phase,
    errorCode:
      error !== null &&
      typeof error === "object" &&
      "code" in error &&
      ["P1001", "P1002", "P1017"].includes(String(error.code))
        ? "DATABASE_UNAVAILABLE"
        : "NEXT_UNHANDLED_REQUEST_ERROR",
  });
};
