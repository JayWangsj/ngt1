import styles from "./workspace-list-heading.module.css";

export function WorkspaceListHeading({
  id,
  title,
  count,
  scope,
  busy = false,
  busyLabel,
}: {
  id: string;
  title: string;
  count?: string;
  scope?: string;
  busy?: boolean;
  busyLabel?: string;
}) {
  return (
    <div className={styles.heading} data-workspace-list-heading>
      <div className={styles.primary}>
        <h2 id={id} tabIndex={-1}>
          {title}
        </h2>
        {count !== undefined && <span data-list-count>{count}</span>}
        {busyLabel && (
          <span className={styles.status} data-list-loading>
            <span
              role={busy ? "status" : undefined}
              aria-hidden={!busy}
              style={{ visibility: busy ? "visible" : "hidden" }}
            >
              {busyLabel}
            </span>
          </span>
        )}
      </div>
      {scope && (
        <p className={styles.scope} data-list-scope>
          {scope}
        </p>
      )}
    </div>
  );
}
