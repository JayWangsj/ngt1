"use client";
import { useEffect, useRef } from "react";
import { useMessages } from "@/components/language";
import { Button } from "@/components/ui/button";
export default function ErrorPage({ reset }: { reset: () => void }) {
  const it = useMessages();
  const reported = useRef(false);
  useEffect(() => {
    if (reported.current) return;
    reported.current = true;
    void fetch("/api/diagnostics/export", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        diagnosticId: crypto.randomUUID(),
        eventCode: "CLIENT_RENDER_FAILED",
      }),
    }).catch(() => undefined);
  }, []);
  return (
    <section className="standalone">
      <h1>{it.errorTitle}</h1>
      <p>{it.connectionError}</p>
      <Button onClick={reset}>{it.retry}</Button>
    </section>
  );
}
