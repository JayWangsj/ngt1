"use client";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useMessages } from "./language";
import { DiagnosticReportButton } from "./diagnostic-report-button";
import { Button } from "./ui/button";
import { setDatabaseUnavailable } from "./database-availability";

export function DatabaseConnectionStatus() {
  const it = useMessages();
  const [status, setStatus] = useState("healthy");
  const [checking, setChecking] = useState(false);
  const [host] = useState(() => {
    if (typeof document === "undefined") return null;
    const element = document.createElement("div");
    element.dataset.runtimeRecoveryHost = "";
    return element;
  });
  const blocked = status !== "healthy";
  useEffect(() => {
    if (!host) return;
    if (!blocked) {
      host.remove();
      return;
    }
    function place() {
      const dialogs = Array.from(
        document.querySelectorAll("dialog:modal"),
      ).filter(
        (dialog) => !dialog.querySelector("[data-diagnostic-report-content]"),
      );
      const target = dialogs.at(-1) ?? document.body;
      if (host!.parentElement !== target) target.appendChild(host!);
    }
    const observer = new MutationObserver(place);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["open"],
    });
    place();
    return () => {
      observer.disconnect();
      host.remove();
    };
  }, [blocked, host]);
  useEffect(() => {
    let active = true;
    let pending = false;
    let timer: ReturnType<typeof setTimeout>;
    let controller: AbortController | undefined;
    let failures = 0;
    const originalFetch = window.fetch;
    const observeFetch: typeof window.fetch = async (...args) => {
      const input = args[0];
      const url = new URL(
        input instanceof Request ? input.url : String(input),
        location.href,
      );
      const business =
        url.origin === location.origin &&
        !url.pathname.startsWith("/api/runtime-health") &&
        !url.pathname.startsWith("/api/diagnostics");
      try {
        const response = await originalFetch(...args);
        if (business && response.status === 503) void check();
        return response;
      } catch (error) {
        if (
          business &&
          !(error instanceof DOMException && error.name === "AbortError")
        )
          void check();
        throw error;
      }
    };
    window.fetch = observeFetch;
    async function check() {
      if (pending) return;
      clearTimeout(timer);
      pending = true;
      controller = new AbortController();
      const requestController = controller;
      const timeout = setTimeout(() => requestController.abort(), 4000);
      try {
        const response = await fetch("/api/runtime-health", {
          cache: "no-store",
          signal: controller.signal,
        });
        if (!response.ok) throw new Error("unavailable");
        const value = await response.json();
        if (
          ![
            "healthy",
            "checking",
            "reconnecting",
            "recovering",
            "blocked",
          ].includes(value.status)
        )
          throw new Error("invalid");
        failures = value.status === "checking" ? failures + 1 : 0;
        if (active && (value.status !== "checking" || failures >= 2))
          setStatus(value.status);
      } catch {
        if (active && ++failures >= 2) setStatus("reconnecting");
      } finally {
        clearTimeout(timeout);
        pending = false;
        if (active) {
          setChecking(false);
          timer = setTimeout(check, 5000);
        }
      }
    }
    const immediate = () => {
      setChecking(true);
      void check();
    };
    window.addEventListener("ngt:database-check", immediate);
    window.addEventListener("online", immediate);
    void check();
    return () => {
      active = false;
      clearTimeout(timer);
      controller?.abort();
      if (window.fetch === observeFetch) window.fetch = originalFetch;
      window.removeEventListener("ngt:database-check", immediate);
      window.removeEventListener("online", immediate);
    };
  }, []);
  useEffect(() => {
    setDatabaseUnavailable(blocked);
    if (!blocked) return;
    const allowed = (element: Element) =>
      Boolean(
        element.closest("[data-runtime-recovery-action]") ||
        element
          .closest("[role=dialog]")
          ?.querySelector("[data-diagnostic-report-content]"),
      );
    function guard(event: Event) {
      if (!(event.target instanceof Element) || allowed(event.target)) return;
      if (
        event.type === "submit" ||
        event.target.closest("a[href^='/'], a[href^='http'], button")
      ) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    }
    document.addEventListener("click", guard, true);
    document.addEventListener("submit", guard, true);
    return () => {
      document.removeEventListener("click", guard, true);
      document.removeEventListener("submit", guard, true);
    };
  }, [blocked]);
  if (!blocked || !host) return null;
  return createPortal(
    <aside
      role="status"
      data-runtime-recovery-action
      style={{
        position: "fixed",
        top: 12,
        right: 12,
        zIndex: 1100,
        maxWidth: "min(480px, calc(100vw - 24px))",
        padding: 16,
        background: "#fff8dd",
        border: "1px solid #e8d590",
        borderRadius: 12,
      }}
    >
      <p>
        {status === "blocked"
          ? it.databaseNeedsAttention
          : status === "recovering"
            ? it.databaseRecovering
            : it.databaseReconnecting}
      </p>
      <p>{it.databaseUncertainWrite}</p>
      <Button
        data-runtime-recovery-action
        type="button"
        variant="outline"
        disabled={checking}
        onClick={() => window.dispatchEvent(new Event("ngt:database-check"))}
      >
        {it.retry}
      </Button>
      <DiagnosticReportButton />
    </aside>,
    host,
  );
}
