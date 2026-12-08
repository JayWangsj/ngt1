"use client";
import { Children, useEffect, useRef, useState, type ReactNode } from "react";
import styles from "./dashboard-layout.module.css";

export function DashboardRecentOrders({
  orders,
  empty,
}: {
  orders: ReactNode[];
  empty: ReactNode;
}) {
  const rows = useRef<HTMLDivElement>(null);
  const [visibleOrders, setVisibleOrders] = useState(orders.length);
  useEffect(() => {
    const element = rows.current;
    if (!element) return;
    const resize = () =>
      setVisibleOrders(
        window.matchMedia("(max-width: 900px)").matches
          ? orders.length
          : Math.max(
              0,
              Math.min(orders.length, Math.floor(element.clientHeight / 32)),
            ),
      );
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    window.addEventListener("resize", resize);
    resize();
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", resize);
    };
  }, [orders.length]);
  return (
    <div className={styles.rows} ref={rows}>
      {orders.length ? Children.toArray(orders).slice(0, visibleOrders) : empty}
    </div>
  );
}
