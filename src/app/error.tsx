"use client";
import { useEffect, useRef } from "react";
import { useMessages } from "@/components/language";
import { Button } from "@/components/ui/button";
import { DiagnosticReportButton } from "@/components/diagnostic-report-button";
export default function ErrorPage({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const it = useMessages();
  const reported = useRef<Error | null>(null);
  useEffect(() => {
    if (reported.current === error) return;
    reported.current = error;
    window.dispatchEvent(new Event("ngt:database-check"));
    void fetch("/api/diagnostics/export", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        diagnosticId: crypto.randomUUID(),
        eventCode: "CLIENT_RENDER_FAILED",
      }),
    }).catch(() => undefined);
  }, [error]);
  return (
    <section className="standalone">
      <h1>{it.errorTitle}</h1>
      <p>{it.connectionError}</p>
      <Button onClick={reset}>{it.retry}</Button>
      <DiagnosticReportButton />
    </section>
  );
}
