"use client";

import { useLayoutEffect } from "react";
import { usePathname, useSearchParams } from "next/navigation";

export function OrderSourcePosition() {
  const pathname = usePathname();
  const search = useSearchParams();
  useLayoutEffect(() => {
    // Order lists already restore their own scroll position.
    if (pathname === "/orders" || pathname?.startsWith("/orders/")) return;
    const source = location.pathname + location.search;
    const key = "order-source-position:" + source;
    let frame: number | undefined;
    try {
      const saved = sessionStorage.getItem(key);
      if (saved) {
        const position = JSON.parse(saved);
        sessionStorage.removeItem(key);
        if (Number.isFinite(position.x) && Number.isFinite(position.y)) {
          frame = requestAnimationFrame(() =>
            window.scrollTo({
              left: position.x,
              top: position.y,
              behavior: "instant",
            }),
          );
        }
      }
    } catch {
      /* Storage is optional. */
    }
    function remember(event: MouseEvent) {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      )
        return;
      const link = (event.target as Element).closest?.(
        "a[href]",
      ) as HTMLAnchorElement | null;
      if (!link || link.target === "_blank") return;
      const destination = new URL(link.href, location.href);
      if (
        destination.origin !== location.origin ||
        !/^\/orders\/[^/]+$/.test(destination.pathname) ||
        destination.searchParams.get("returnTo") !== source
      )
        return;
      try {
        sessionStorage.setItem(key, JSON.stringify({ x: scrollX, y: scrollY }));
      } catch {
        /* Storage is optional. */
      }
    }
    document.addEventListener("click", remember, true);
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      document.removeEventListener("click", remember, true);
    };
  }, [pathname, search]);
  return null;
}
