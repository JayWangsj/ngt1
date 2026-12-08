"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import styles from "./dashboard-layout.module.css";

export function DashboardLayout({
  header,
  metrics,
  charts,
  ordersHeading,
  orders,
  emptyOrders,
  attention,
  hasAttention,
}: {
  header: ReactNode;
  metrics: ReactNode;
  charts: [ReactNode, ReactNode] | null;
  ordersHeading: ReactNode;
  orders: ReactNode[];
  emptyOrders: ReactNode;
  attention: ReactNode;
  hasAttention: boolean;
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
    <div
      className={styles.layout}
      data-dashboard-layout
      data-financial={Boolean(charts)}
    >
      {header}
      <div className={`metrics dashboard-kpis${charts ? " has-receipts" : ""}`}>
        {metrics}
      </div>
      {charts && (
        <section className="dashboard-charts">
          <div className="dashboard-chart-grid">
            {charts.map((chart, index) => (
              <div key={index} className={styles.chart}>
                {chart}
              </div>
            ))}
          </div>
        </section>
      )}
      <div className="dashboard-lists">
        <section className="panel padded dashboard-list-card">
          {ordersHeading}
          <div className={styles.rows} ref={rows}>
            {orders.length ? orders.slice(0, visibleOrders) : emptyOrders}
          </div>
        </section>
        <section
          className={`panel padded attention-card${hasAttention ? " is-active" : ""}`}
        >
          {attention}
        </section>
      </div>
    </div>
  );
}
