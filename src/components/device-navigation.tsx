"use client";

import type { ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { BrandMark } from "./ui/brand-mark";
import { useMessages } from "./language";
import styles from "./device-navigation.module.css";

export function navigationPanelId(key: string) {
  return `device-group-${encodeURIComponent(key)}`;
}

export function DeviceNavigationRow({
  label,
  active,
  onSelect,
  brand,
  expanded,
  onToggle,
  groupId,
  selection,
}: {
  label: string;
  active: boolean;
  onSelect: () => void;
  brand?: string;
  expanded?: boolean;
  onToggle?: () => void;
  groupId?: string;
  selection?: ReactNode;
}) {
  const it = useMessages();
  return (
    <div className={styles.row}>
      {selection}
      {onToggle && (
        <button
          type="button"
          className={styles.chevron}
          aria-label={`${label}: ${expanded ? it.collapseOptions : it.expandOptions}`}
          aria-expanded={expanded}
          aria-controls={groupId}
          onClick={onToggle}
        >
          <ChevronRight
            size={15}
            aria-hidden="true"
            style={{ transform: expanded ? "rotate(90deg)" : undefined }}
          />
        </button>
      )}
      <button
        type="button"
        className={`nav-item ${styles.button}${active ? ` ${styles.active} active` : ""}`}
        aria-pressed={active}
        aria-label={label}
        onClick={onSelect}
      >
        {brand && <BrandMark brand={brand} />}
        <span>{label}</span>
      </button>
    </div>
  );
}
