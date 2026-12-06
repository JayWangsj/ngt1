"use client";
import { useEffect, useState } from "react";
import {
  Activity,
  Gamepad2,
  Laptop,
  Monitor,
  Smartphone,
  Tablet,
  Trash2,
  Watch,
} from "lucide-react";
import { deleteCustomerAction, deleteDeviceAction } from "@/app/actions";
import { translateError } from "@/lib/i18n";
import { Button } from "./ui/button";
import { RecordIcon } from "./ui/record-icon";
import { DialogBody, DialogFooter, FormDialog } from "./forms";
import { useLanguage, useMessages } from "./language";
import type { CustomerDevice } from "./customers";
import dialogStyles from "./ui/dialog.module.css";
export function DeleteRecordDialog({
  kind,
  id,
  name,
  onClose,
  onDeleted,
  onBusyChange,
}: {
  kind: "customer" | "device";
  id: string;
  name: string;
  onClose: () => void;
  onDeleted: () => void;
  onBusyChange?: (busy: boolean) => void;
}) {
  const it = useMessages();
  const { locale } = useLanguage();
  const [pending, setPending] = useState(false);
  useEffect(() => {
    onBusyChange?.(pending);
  }, [pending, onBusyChange]);
  const [error, setError] = useState("");
  async function remove() {
    setPending(true);
    setError("");
    try {
      const result =
        kind === "device"
          ? await deleteDeviceAction(id)
          : await deleteCustomerAction(id);
      if (!result.ok) setError(result.error ?? "Errore");
      else onDeleted();
    } catch {
      setError("Connessione non disponibile. Riprova.");
    } finally {
      setPending(false);
    }
  }
  return (
    <FormDialog
      title={
        kind === "customer"
          ? it.deleteCustomerQuestion
          : it.deleteDeviceQuestion
      }
      size="compact"
      onClose={() => {
        if (!pending) onClose();
      }}
    >
      <DialogBody
        className={`confirm-delete-dialog ${dialogStyles.confirmDeleteBody}`}
      >
        <div
          className={`confirm-delete-icon ${dialogStyles.confirmDeleteIcon}`}
          aria-hidden="true"
        >
          <Trash2 size={22} />
        </div>
        <p>
          {(kind === "customer"
            ? it.deleteCustomerDescription
            : it.deleteDeviceDescription
          ).replace("{name}", name)}
        </p>
        {error && (
          <p role="alert" className="message error">
            {translateError(error, locale)}
          </p>
        )}
      </DialogBody>
      <DialogFooter>
        <Button variant="cancel" disabled={pending} onClick={onClose}>
          {it.cancel}
        </Button>
        <Button variant="danger" disabled={pending} onClick={remove}>
          {kind === "customer" ? it.deleteCustomer : it.deleteDevice}
        </Button>
      </DialogFooter>
    </FormDialog>
  );
}

export function CustomerDeviceCard({
  device,
  selected,
  onToggle,
  onSelect,
  onEdit,
  onDelete,
  hideImei = false,
}: {
  device: CustomerDevice;
  selected?: boolean;
  onToggle?: () => void;
  onSelect?: () => void;
  onEdit?: () => void;
  onDelete?: () => void;
  hideImei?: boolean;
}) {
  const it = useMessages();
  const selectable = onToggle ?? onSelect;
  const Icon =
    (
      {
        TABLET: Tablet,
        LAPTOP: Laptop,
        DESKTOP: Monitor,
        CONSOLE: Gamepad2,
        SMARTWATCH: Watch,
        SMARTBAND: Activity,
      } as Record<string, typeof Smartphone>
    )[device.category] ?? Smartphone;
  return (
    <article
      className={`customer-device-row business-list-row${selected ? " is-selected" : ""}${selectable ? " is-selectable" : ""}`}
      onClick={selectable}
    >
      {onToggle && (
        <input
          type="checkbox"
          checked={selected}
          aria-label={`${it.selectOption} ${device.brand} ${device.model}`}
          onChange={onToggle}
          onClick={(event) => event.stopPropagation()}
        />
      )}
      <div className="customer-device-icon" aria-hidden="true">
        <Icon size={20} />
      </div>
      <div>
        <strong>
          {device.brand} {device.model}
        </strong>
        <small>
          {device.category}
          {!hideImei && device.imei ? ` · ${it.imei}: ${device.imei}` : ""}
        </small>
      </div>
      {(onEdit || onDelete) && (
        <div
          className="record-actions"
          onClick={(event) => event.stopPropagation()}
        >
          {onEdit && (
            <RecordIcon kind="edit" label={it.editDevice} onClick={onEdit} />
          )}
          {onDelete && (
            <RecordIcon
              kind="delete"
              label={it.deleteDevice}
              onClick={onDelete}
            />
          )}
        </div>
      )}
    </article>
  );
}
