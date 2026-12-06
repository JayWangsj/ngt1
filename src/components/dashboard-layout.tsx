import type { ReactNode } from "react";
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
          <div className={styles.rows}>
            {orders.length ? orders : emptyOrders}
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
