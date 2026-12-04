"use client";

import { useState } from "react";
import { Button } from "./ui/button";
import { useMessages } from "./language";

export function DiagnosticReportButton() {
  const it = useMessages();
  const [pending, setPending] = useState(false);
  const [reportId, setReportId] = useState("");
  const [retentionWarning, setRetentionWarning] = useState(false);
  const [error, setError] = useState("");
  async function act(action: "save" | "reveal") {
    setPending(true);
    setError("");
    try {
      const response = await fetch("/api/diagnostics/reports", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          ...(action === "reveal" ? { reportId } : {}),
        }),
      });
      const result = await response.json();
      if (!response.ok)
        throw new Error(
          action === "save"
            ? result.errorCode === "DISK_FULL"
              ? it.diagnosticsDiskFull
              : [
                    "DOCUMENTS_NOT_WRITABLE",
                    "DOCUMENTS_FOLDER_UNAVAILABLE",
                  ].includes(result.errorCode)
                ? it.diagnosticsDocumentsUnavailable
                : it.diagnosticsExportFailed
            : it.diagnosticsOpenFailed,
        );
      if (action === "save") {
        setReportId(result.reportId);
        setRetentionWarning(Boolean(result.retentionWarning));
      }
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : it.diagnosticsExportFailed,
      );
    } finally {
      setPending(false);
    }
  }
  return (
    <div style={{ minWidth: 0, maxWidth: "100%", overflowWrap: "anywhere" }}>
      <Button
        type="button"
        variant="outline"
        disabled={pending}
        onClick={() => void act("save")}
      >
        {pending ? it.diagnosticsExporting : it.exportDiagnostics}
      </Button>
      {reportId && (
        <>
          <p role="status">
            {it.diagnosticsSaved} {reportId}
          </p>
          <Button
            type="button"
            variant="outline"
            disabled={pending}
            onClick={() => void act("reveal")}
          >
            {it.diagnosticsOpenFolder}
          </Button>
        </>
      )}
      {retentionWarning && (
        <p role="status">{it.diagnosticsRetentionWarning}</p>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
