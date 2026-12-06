"use client";

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import styles from "./workspace-details.module.css";

export function WorkspaceDetails({
  open,
  width,
  label,
  titleId,
  busy,
  onRequestClose,
  list,
  children,
  className = "",
  inventory = false,
  minWorkspaceWidth = 856,
}: {
  open: boolean;
  width: 310 | 420 | 480;
  minWorkspaceWidth?: number;
  label?: string;
  titleId?: string;
  busy: boolean;
  onRequestClose: () => void;
  list: ReactNode;
  children: ReactNode;
  className?: string;
  inventory?: boolean;
}) {
  const content = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const backdropStart = useRef(false);
  const [narrow, setNarrow] = useState(false);
  const [entered, setEntered] = useState(false);
  useLayoutEffect(() => {
    const workspace = content.current?.closest("[data-workspace-layout]");
    if (!workspace) return;
    function measure() {
      // Compensating for the scrollbar makes the breakpoint stable while a modal locks scrolling.
      const available =
        workspace!.getBoundingClientRect().width +
        window.innerWidth -
        document.documentElement.clientWidth;
      setNarrow(window.innerWidth <= 1200 || available < minWorkspaceWidth);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(workspace);
    window.addEventListener("resize", measure);
    const frame = requestAnimationFrame(measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
      cancelAnimationFrame(frame);
    };
  }, [minWorkspaceWidth]);
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    const frame = requestAnimationFrame(() => setEntered(open));
    let timer: ReturnType<typeof setTimeout> | undefined;
    function syncModal() {
      if (!narrow || !open || element!.matches(":modal")) return;
      if (
        Array.from(document.querySelectorAll("dialog:modal")).some(
          (other) => other !== element,
        )
      ) {
        element!.setAttribute("open", "");
        return;
      }
      if (element!.open) element!.close();
      element!.showModal();
    }
    if (!narrow) {
      if (element.matches(":modal")) element.close();
      element.setAttribute("open", "");
    } else if (open) syncModal();
    else {
      const duration = Math.max(
        ...getComputedStyle(element)
          .transitionDuration.split(",")
          .map(
            (value) =>
              parseFloat(value) * (value.trim().endsWith("ms") ? 1 : 1000),
          ),
      );
      if (!duration) element.close();
      else timer = setTimeout(() => element.close(), duration);
    }
    function closed(event: Event) {
      if (event.target !== element) syncModal();
    }
    document.addEventListener("close", closed, true);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      document.removeEventListener("close", closed, true);
    };
  }, [open, narrow]);
  useEffect(() => () => dialog.current?.close(), []);
  useEffect(() => {
    if (!open) return;
    function outside(event: PointerEvent) {
      if (
        narrow ||
        busy ||
        event.button !== 0 ||
        !event.isPrimary ||
        document.querySelector("dialog:modal")
      )
        return;
      const target = event.target;
      if (
        !(target instanceof Element) ||
        target.closest(
          "[data-inventory-product], [data-price-rule], [data-customer], [data-workspace-detail], [data-prevent-card-autosave], dialog, [role='dialog'], a, button, input, select, textarea, label, [role='option'], [role='listbox']",
        )
      )
        return;
      onRequestClose();
    }
    function escape(event: KeyboardEvent) {
      if (
        narrow ||
        busy ||
        event.key !== "Escape" ||
        event.isComposing ||
        event.defaultPrevented ||
        document.querySelector(
          "dialog:modal, [role='listbox'], .status-dropdown-menu, .date-picker-popover",
        )
      )
        return;
      event.preventDefault();
      onRequestClose();
    }
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open, narrow, busy, onRequestClose]);
  function isBackdrop(event: React.PointerEvent<HTMLDialogElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    return (
      event.target === event.currentTarget &&
      (event.clientX < rect.left ||
        event.clientX > rect.right ||
        event.clientY < rect.top ||
        event.clientY > rect.bottom)
    );
  }
  return (
    <div
      ref={content}
      className={styles.content}
      data-workspace-content
      data-inventory-content={inventory ? "" : undefined}
      data-narrow={narrow}
      data-open={open && entered}
      style={
        {
          "--detail-width": `${width}px`,
          "--drawer-width": `${Math.max(420, width)}px`,
        } as CSSProperties
      }
    >
      {list}
      <div className={styles.slot} inert={!open} aria-hidden={!open}>
        <dialog
          ref={dialog}
          className={`${styles.dialog} ${className}`}
          data-workspace-detail
          closedby="none"
          role={narrow ? "dialog" : "region"}
          aria-label={label}
          aria-labelledby={titleId}
          aria-modal={(narrow && open) || undefined}
          aria-busy={busy}
          inert={!open}
          aria-hidden={!open}
          onCancel={(event) => {
            event.preventDefault();
            event.stopPropagation();
            if (open && !busy) onRequestClose();
          }}
          onKeyDown={(event) => {
            if (
              !narrow ||
              !open ||
              busy ||
              event.key !== "Escape" ||
              event.nativeEvent.isComposing ||
              event.defaultPrevented ||
              !event.currentTarget.contains(event.target as Node) ||
              document.querySelector(
                "[role='listbox'], .status-dropdown-menu, .date-picker-popover",
              )
            )
              return;
            event.preventDefault();
            event.stopPropagation();
            onRequestClose();
          }}
          onPointerDown={(event) => {
            backdropStart.current =
              narrow &&
              open &&
              event.button === 0 &&
              event.isPrimary &&
              isBackdrop(event);
          }}
          onPointerUp={(event) => {
            const close =
              backdropStart.current &&
              event.button === 0 &&
              event.isPrimary &&
              isBackdrop(event);
            backdropStart.current = false;
            if (close && !busy) onRequestClose();
          }}
        >
          {children}
        </dialog>
      </div>
    </div>
  );
}
