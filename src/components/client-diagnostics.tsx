"use client";

import { useEffect } from "react";

export function ClientDiagnostics() {
  useEffect(() => {
    // Error metadata only: never send message, stack, URL, DOM or rejection reason.
    let remaining = 30;
    let windowStarted = Date.now();
    function report(eventCode: string) {
      window.dispatchEvent(new Event("ngt:database-check"));
      const now = Date.now();
      if (now - windowStarted >= 60_000) {
        remaining = 30;
        windowStarted = now;
      }
      if (remaining-- <= 0) return;
      void fetch("/api/diagnostics/export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ diagnosticId: crypto.randomUUID(), eventCode }),
      }).catch(() => undefined);
    }
    const error = () => report("CLIENT_RUNTIME_FAILED");
    const rejection = () => report("CLIENT_REJECTION_UNHANDLED");
    window.addEventListener("error", error);
    window.addEventListener("unhandledrejection", rejection);
    return () => {
      window.removeEventListener("error", error);
      window.removeEventListener("unhandledrejection", rejection);
    };
  }, []);
  return null;
}
