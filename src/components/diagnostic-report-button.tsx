"use client";

import { useRef, useState } from "react";
import { Button } from "./ui/button";
import { useMessages } from "./language";
import { DialogBody, DialogFooter, FormDialog } from "./forms";

export function DiagnosticReportButton() {
  const it = useMessages();
  const trigger = useRef<HTMLButtonElement>(null);
  const [pending, setPending] = useState(false);
  const [reportId, setReportId] = useState("");
  const [reportPath, setReportPath] = useState("");
  const [open, setOpen] = useState(false);
  const [retentionWarning, setRetentionWarning] = useState(false);
  const [error, setError] = useState("");
  async function act(action: "save" | "reveal") {
    setPending(true);
    setError("");
    if (action === "save") {
      setReportId("");
      setReportPath("");
      setRetentionWarning(false);
    }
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
        setReportPath(result.reportPath || "");
        setRetentionWarning(Boolean(result.retentionWarning));
      }
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : it.diagnosticsExportFailed,
      );
    } finally {
      setPending(false);
      if (action === "save") setOpen(true);
    }
  }
  return (
    <div style={{ minWidth: 0, maxWidth: "100%", overflowWrap: "anywhere" }}>
      <Button
        data-runtime-recovery-action
        ref={trigger}
        type="button"
        variant="outline"
        disabled={pending}
        onClick={() => void act("save")}
      >
        {pending && !open ? it.diagnosticsExporting : it.exportDiagnostics}
      </Button>
      {open && (
        <FormDialog
          title={it.exportDiagnostics}
          size="medium"
          onClose={() => {
            setOpen(false);
            requestAnimationFrame(() =>
              trigger.current?.focus({ preventScroll: true }),
            );
          }}
          restoreFocusComfortably={false}
        >
          <DialogBody>
            <div
              data-diagnostic-report-content
              aria-busy={pending}
              style={{ minWidth: 0, overflowWrap: "anywhere" }}
            >
              {reportId && (
                <>
                  <p role="status">{it.diagnosticsSaved}</p>
                  <p>{reportPath ? it.diagnosticsReportPath : reportId}</p>
                  {reportPath && <p>{reportPath}</p>}
                </>
              )}
              {retentionWarning && (
                <p role="status">{it.diagnosticsRetentionWarning}</p>
              )}
              {error && <p role="alert">{error}</p>}
            </div>
          </DialogBody>
          {reportId && (
            <DialogFooter>
              <Button
                data-runtime-recovery-action
                type="button"
                variant="outline"
                disabled={pending}
                onClick={() => void act("reveal")}
              >
                {it.diagnosticsOpenFolder}
              </Button>
            </DialogFooter>
          )}
        </FormDialog>
      )}
    </div>
  );
}
