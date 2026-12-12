import styles from "./workspace-list-heading.module.css";

export function WorkspaceListHeading({
  id,
  title,
  count,
  scope,
}: {
  id: string;
  title: string;
  count?: string;
  scope?: string;
}) {
  return (
    <div className={styles.heading} data-workspace-list-heading>
      <div className={styles.primary}>
        <h2 id={id} tabIndex={-1}>
          {title}
        </h2>
        {count !== undefined && <span data-list-count>{count}</span>}
      </div>
      {scope && (
        <p className={styles.scope} data-list-scope>
          {scope}
        </p>
      )}
    </div>
  );
}
