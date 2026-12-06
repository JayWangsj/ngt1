"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { DialogBody, DialogFooter, FormDialog } from "./forms";
import { useMessages } from "./language";
import { Button } from "./ui/button";

/** Shared leave confirmation for the inventory and quote detail editors. */
export function useDetailDraftGuard({
  dirty,
  busy,
  save,
  discard,
}: {
  dirty: boolean;
  busy: boolean;
  save: () => Promise<boolean>;
  discard: () => void;
}) {
  const it = useMessages();
  const router = useRouter();
  const latest = useRef({ dirty, busy, save, discard });
  useEffect(() => {
    latest.current = { dirty, busy, save, discard };
  });
  const [action, setAction] = useState<{
    run: () => void;
    finish: (accepted: boolean) => void;
  } | null>(null);
  const queued = useRef(false);
  const [saving, setSaving] = useState(false);
  const request = useCallback(
    (next: () => void): Promise<boolean> =>
      new Promise((resolve) => {
        if (latest.current.busy || queued.current) {
          resolve(false);
          return;
        }
        if (latest.current.dirty) {
          queued.current = true;
          setAction({ run: next, finish: resolve });
        } else {
          next();
          resolve(true);
        }
      }),
    [],
  );
  function dismiss() {
    action?.finish(false);
    queued.current = false;
    setAction(null);
  }
  useEffect(() => {
    function unload(event: BeforeUnloadEvent) {
      if (!latest.current.dirty && !latest.current.busy) return;
      event.preventDefault();
      event.returnValue = "";
    }
    function navigate(event: MouseEvent) {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        event.altKey
      )
        return;
      const link =
        event.target instanceof Element
          ? event.target.closest<HTMLAnchorElement>("a[href]")
          : null;
      if (
        !link ||
        link.hasAttribute("data-detail-selection") ||
        link.target === "_blank" ||
        link.hasAttribute("download") ||
        new URL(link.href).origin !== location.origin
      )
        return;
      if (!latest.current.dirty && !latest.current.busy) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      request(() => router.push(link.pathname + link.search + link.hash));
    }
    window.addEventListener("beforeunload", unload);
    document.addEventListener("click", navigate, true);
    return () => {
      window.removeEventListener("beforeunload", unload);
      document.removeEventListener("click", navigate, true);
    };
  }, [request, router]);
  const confirmation = action && (
    <FormDialog
      title={it.unsavedChangesTitle}
      onClose={() => {
        if (!saving && !busy) dismiss();
      }}
      restoreFocusComfortably={false}
    >
      <DialogBody aria-busy={saving || busy}>
        <p>{it.unsavedChangesHelp}</p>
      </DialogBody>
      <DialogFooter>
        <Button
          type="button"
          variant="cancel"
          disabled={saving || busy}
          onClick={dismiss}
        >
          {it.continueEditing}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={saving || busy}
          onClick={() => {
            latest.current.discard();
            queued.current = false;
            setAction(null);
            action.run();
            action.finish(true);
          }}
        >
          {it.discardAndLeave}
        </Button>
        <Button
          type="button"
          disabled={saving || busy}
          onClick={async () => {
            if (saving || latest.current.busy) return;
            setSaving(true);
            try {
              if (await latest.current.save()) {
                queued.current = false;
                setAction(null);
                action.run();
                action.finish(true);
              } else {
                dismiss();
              }
            } finally {
              setSaving(false);
            }
          }}
        >
          {saving || busy ? it.saving : it.saveAndLeave}
        </Button>
      </DialogFooter>
    </FormDialog>
  );
  return { request, confirmation };
}
