"use client";

import type { MouseEventHandler } from "react";
import { X } from "lucide-react";
import styles from "./dialog.module.css";

export function DialogCloseButton({
  label,
  disabled,
  onClick,
}: {
  label: string;
  disabled?: boolean;
  onClick: MouseEventHandler<HTMLButtonElement>;
}) {
  return (
    <button
      type="button"
      className={`${styles.dialogClose} dialog-close icon-button`}
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
    >
      <X size={18} aria-hidden="true" />
    </button>
  );
}
