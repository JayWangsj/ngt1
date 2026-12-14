"use client";

import Link from "next/link";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useRouter } from "next/navigation";
import { ChevronRight, Plus } from "lucide-react";
import { customerDetailUrl, customerListUrl } from "@/lib/customer-initials";
import { customerAction } from "@/app/actions";
import type { CustomerDetailData } from "@/lib/customer-detail";
import { normalizePhone, orderCode } from "@/lib/domain";
import { translateError } from "@/lib/i18n";
import { focusWithoutScrolling } from "@/lib/comfortable-scroll";
import {
  CustomerDeviceCard,
  DeleteRecordDialog,
} from "./customer-device-actions";
import { DeviceForm, Field, FormDialog } from "./forms";
import { useDetailDraftGuard } from "./detail-draft-guard";
import { useLanguage, useMessages } from "./language";
import { Button } from "./ui/button";
import { DialogCloseButton } from "./ui/dialog-close-button";
import { RecordIcon } from "./ui/record-icon";
import styles from "./customer-workspace.module.css";

type Draft = { name: string; phone: string; additionalPhones: string[] };
function customerDraft(customer: CustomerDetailData): Draft {
  return {
    name: customer.name,
    phone: customer.phone,
    additionalPhones: customer.phones
      .map((item) => item.phone)
      .filter((phone) => phone !== customer.phone),
  };
}

export function useCustomerWorkspace(
  query: string,
  historyOpen: boolean,
  initial = "",
) {
  const it = useMessages();
  const { locale } = useLanguage();
  const router = useRouter();
  const [selectedId, setSelectedId] = useState("");
  const [record, setRecord] = useState<CustomerDetailData | null>(null);
  const recordRef = useRef(record);
  useLayoutEffect(() => {
    recordRef.current = record;
  }, [record]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [pending, setPending] = useState(false);
  const [childPending, setChildPending] = useState(false);
  const [retry, setRetry] = useState(0);
  const [wasHistoryOpen, setWasHistoryOpen] = useState(historyOpen);
  if (wasHistoryOpen !== historyOpen) {
    setWasHistoryOpen(historyOpen);
    if (!historyOpen && selectedId) {
      setError("");
      setRetry((current) => current + 1);
    }
  }
  const [trigger, setTrigger] = useState<HTMLElement | null>(null);
  const [modal, setModal] = useState<
    | { kind: "create" }
    | { kind: "edit" | "delete"; device: CustomerDetailData["devices"][number] }
    | null
  >(null);
  const saving = useRef(false);
  const requestSequence = useRef(0);
  const activeRequest = useRef<{
    id: string;
    controller: AbortController;
  } | null>(null);
  const focusFrame = useRef(0);
  useEffect(
    () => () => {
      cancelAnimationFrame(focusFrame.current);
      activeRequest.current?.controller.abort();
      activeRequest.current = null;
    },
    [],
  );
  const panelElement = useRef<HTMLElement>(null);
  const [height, setHeight] = useState<number>();
  const open = Boolean(selectedId);
  useLayoutEffect(() => {
    if (!open || !panelElement.current) return;
    const element = panelElement.current;
    let frame = 0;
    const updateHeight = () =>
      setHeight(
        window.innerHeight -
          Math.max(12, element.getBoundingClientRect().top) -
          12,
      );
    const measure = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(updateHeight);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element.closest("[data-workspace-layout]") ?? element);
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, { passive: true });
    updateHeight();
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure);
    };
  }, [open]);
  const busy = pending || childPending;
  const dirty = Boolean(
    open &&
    record &&
    draft &&
    JSON.stringify(draft) !== JSON.stringify(customerDraft(record)),
  );
  function loadDetail(id: string) {
    if (activeRequest.current?.id === id) return;
    activeRequest.current?.controller.abort();
    const previousRecord = recordRef.current;
    const controller = new AbortController();
    activeRequest.current = { id, controller };
    const identity = ++requestSequence.current;
    fetch(`/api/customers/${encodeURIComponent(id)}/detail`, {
      signal: controller.signal,
      cache: "no-store",
    })
      .then(async (response) => {
        if (!response.ok)
          throw new Error(
            response.status === 404 ? "customer_unavailable" : "connection",
          );
        return (await response.json()) as CustomerDetailData;
      })
      .then((data) => {
        if (
          controller.signal.aborted ||
          identity !== requestSequence.current ||
          data.id !== id
        )
          return;
        setRecord(data);
        setDraft((current) =>
          !previousRecord ||
          previousRecord.id !== data.id ||
          !current ||
          JSON.stringify(current) ===
            JSON.stringify(customerDraft(previousRecord))
            ? customerDraft(data)
            : current,
        );
        setLoading(false);
      })
      .catch((cause) => {
        if (
          !controller.signal.aborted &&
          identity === requestSequence.current
        ) {
          if (!previousRecord || previousRecord.id !== id) {
            setRecord(null);
            setDraft(null);
          }
          setError(
            cause instanceof Error && cause.message === "customer_unavailable"
              ? it.customerWorkspace.unavailable
              : it.connectionError,
          );
          setLoading(false);
        }
      })
      .finally(() => {
        if (activeRequest.current?.controller === controller)
          activeRequest.current = null;
      });
  }
  const refreshAfterHistory = useEffectEvent(() => {
    if (selectedId) loadDetail(selectedId);
  });
  useEffect(() => {
    if (retry > 0) refreshAfterHistory();
  }, [retry]);
  function close(restoreFocus = false) {
    ++requestSequence.current;
    activeRequest.current?.controller.abort();
    activeRequest.current = null;
    cancelAnimationFrame(focusFrame.current);
    setSelectedId("");
    setError("");
    setLoading(false);
    if (record) setDraft(customerDraft(record));
    if (restoreFocus)
      focusFrame.current = requestAnimationFrame(() => {
        focusFrame.current = requestAnimationFrame(() =>
          focusWithoutScrolling(
            document.querySelector<HTMLElement>(
              `[data-customer="${CSS.escape(selectedId)}"] a`,
            ) ??
              (trigger?.isConnected
                ? trigger
                : document.getElementById("customer-list-title")),
          ),
        );
      });
  }
  function select(id: string, nextTrigger: HTMLElement | null = null) {
    ++requestSequence.current;
    cancelAnimationFrame(focusFrame.current);
    setSelectedId(id);
    if (!open) {
      setRecord(null);
      setDraft(null);
    } else if (record) setDraft(customerDraft(record));
    setError("");
    setLoading(true);
    loadDetail(id);
    setTrigger(nextTrigger);
    focusWithoutScrolling(nextTrigger);
    focusFrame.current = requestAnimationFrame(() =>
      focusWithoutScrolling(nextTrigger),
    );
  }
  async function save() {
    if (!record || !draft || saving.current) return false;
    saving.current = true;
    setPending(true);
    setError("");
    try {
      const result = await customerAction(record.id, draft);
      if (!result.ok) {
        setError(translateError(result.error ?? it.connectionError, locale));
        return false;
      }
      const updated = {
        ...record,
        name: draft.name.trim(),
        phone: normalizePhone(draft.phone),
        phones: [...new Set(draft.additionalPhones.map(normalizePhone))].map(
          (phone) => ({ phone }),
        ),
      };
      setRecord(updated);
      setDraft(customerDraft(updated));
      router.refresh();
      return true;
    } catch {
      setError(it.connectionError);
      return false;
    } finally {
      saving.current = false;
      setPending(false);
    }
  }
  const { request, confirmation } = useDetailDraftGuard({
    dirty,
    busy,
    save,
    discard: () => {
      if (record) setDraft(customerDraft(record));
    },
  });
  function toggle(id: string, nextTrigger: HTMLElement | null) {
    if (busy) return;
    void request(() => {
      if (selectedId === id) close(true);
      else select(id, nextTrigger);
    });
  }
  function reload() {
    setLoading(true);
    setError("");
    if (selectedId) loadDetail(selectedId);
  }
  function changedDevice() {
    setChildPending(false);
    setModal(null);
    reload();
  }
  const panel = (
    <section
      ref={panelElement}
      style={{ height }}
      className={styles.detail}
      aria-busy={loading || busy}
      data-customer-detail
    >
      <header className={styles.heading}>
        <div>
          <h2 id="customer-detail-title">{it.customerWorkspace.editTitle}</h2>
          <small>
            {record
              ? `${record.name} · ${record.devices.length} ${it.devices}`
              : loading
                ? it.loading
                : ""}
          </small>
        </div>
        <DialogCloseButton
          label={it.close}
          disabled={busy}
          onClick={() => request(() => close(true))}
        />
      </header>
      <div className={styles.body} inert={busy || loading}>
        {error && (
          <p className="message error" role="alert">
            {error}
            {!record && (
              <Button variant="ghost" onClick={reload}>
                {it.retry}
              </Button>
            )}
          </p>
        )}
        {record && draft ? (
          <>
            <form
              id="customer-base-form"
              onSubmit={(event) => {
                event.preventDefault();
                if (dirty && !busy) void save();
              }}
              className={styles.fields}
            >
              <Field label={it.customerWorkspace.nameLabel}>
                <input
                  name="name"
                  value={draft.name}
                  required
                  maxLength={120}
                  onChange={(event) =>
                    setDraft({ ...draft, name: event.target.value })
                  }
                />
              </Field>
              <Field label={it.customerWorkspace.phoneLabel}>
                <input
                  name="phone"
                  value={draft.phone}
                  required
                  maxLength={30}
                  onChange={(event) =>
                    setDraft({ ...draft, phone: event.target.value })
                  }
                />
              </Field>
              {draft.additionalPhones.map((phone, index) => (
                <div className={styles.phoneRow} key={index}>
                  <Field label={`${it.phone} ${index + 2}`}>
                    <input
                      value={phone}
                      required
                      maxLength={30}
                      onChange={(event) =>
                        setDraft({
                          ...draft,
                          additionalPhones: draft.additionalPhones.map(
                            (value, i) =>
                              i === index ? event.target.value : value,
                          ),
                        })
                      }
                    />
                  </Field>
                  <RecordIcon
                    kind="delete"
                    label={`${it.remove} ${it.phone} ${index + 2}`}
                    onClick={() =>
                      setDraft({
                        ...draft,
                        additionalPhones: draft.additionalPhones.filter(
                          (_, i) => i !== index,
                        ),
                      })
                    }
                  />
                </div>
              ))}
              <Button
                type="button"
                variant="addDevice"
                disabled={draft.additionalPhones.length >= 2}
                onClick={() =>
                  setDraft({
                    ...draft,
                    additionalPhones: [...draft.additionalPhones, ""],
                  })
                }
              >
                <Plus size={16} />
                {it.addPhone}
              </Button>
            </form>
            <section className={styles.devices}>
              <div className={styles.sectionHeading}>
                <h3>
                  {it.customerWorkspace.devicesTitle}{" "}
                  <small>{record.devices.length}</small>
                </h3>
              </div>
              {record.devices.length ? (
                record.devices.map((device) => (
                  <CustomerDeviceCard
                    key={device.id}
                    device={device}
                    hideImei
                    onEdit={() =>
                      request(() => setModal({ kind: "edit", device }))
                    }
                    onDelete={() =>
                      request(() => setModal({ kind: "delete", device }))
                    }
                  />
                ))
              ) : (
                <p className="empty">{it.noDevices}</p>
              )}
              <Button
                variant="addDevice"
                onClick={() => request(() => setModal({ kind: "create" }))}
              >
                <Plus size={16} />
                {it.customerWorkspace.addDevice}
              </Button>
            </section>
            <section className={styles.history}>
              <div className={styles.sectionHeading}>
                <h3>
                  {it.customerWorkspace.historyTitle}{" "}
                  <small>{record.orderCount}</small>
                </h3>
                <Link
                  className="dashboard-action-link"
                  href={customerDetailUrl(record.id, query, initial, true)}
                >
                  <span className="dashboard-link-label">{it.viewAll}</span>
                  <ChevronRight size={15} aria-hidden="true" />
                </Link>
              </div>
              {record.orders.length ? (
                record.orders.map((order) => (
                  <Link
                    className={styles.order}
                    key={order.id}
                    href={`/orders/${order.id}?returnTo=${encodeURIComponent(customerListUrl(query, initial))}#top`}
                  >
                    <span>
                      <strong>{orderCode(order.code)}</strong>
                      <small>
                        {order.device.brand} {order.device.model}
                      </small>
                    </span>
                    <time>
                      {new Intl.DateTimeFormat(
                        locale === "zh" ? "zh-CN" : "it-IT",
                        { dateStyle: "short", timeZone: "Europe/Rome" },
                      ).format(new Date(order.createdAt))}
                    </time>
                    <span
                      className={`badge status-${order.status.toLowerCase()}`}
                    >
                      {it.status[order.status]}
                    </span>
                  </Link>
                ))
              ) : (
                <p className="empty">{it.noRepairHistory}</p>
              )}
            </section>
          </>
        ) : null}
      </div>
      <footer className={styles.actions}>
        <Button variant="cancel" disabled={busy} onClick={() => close(true)}>
          {it.cancel}
        </Button>
        <Button
          form="customer-base-form"
          type="submit"
          disabled={busy || loading || !dirty}
        >
          {pending ? it.saving : it.save}
        </Button>
      </footer>
      {modal &&
        record &&
        (modal.kind === "delete" ? (
          <DeleteRecordDialog
            kind="device"
            id={modal.device.id}
            name={`${modal.device.brand} ${modal.device.model}`}
            onClose={() => setModal(null)}
            onDeleted={() => {
              changedDevice();
              router.refresh();
            }}
            onBusyChange={setChildPending}
          />
        ) : (
          <FormDialog
            title={modal.kind === "create" ? it.newDevice : it.editDevice}
            onClose={() => {
              if (!childPending) setModal(null);
            }}
          >
            <DeviceForm
              hideImei
              device={modal.kind === "edit" ? modal.device : undefined}
              customerId={record.id}
              onPendingChange={setChildPending}
              onCancel={() => setModal(null)}
              onSuccess={changedDevice}
            />
          </FormDialog>
        ))}
    </section>
  );
  return {
    selectedId,
    open,
    visible: open && Boolean(record || error),
    busy,
    request,
    close,
    select,
    toggle,
    panel,
    confirmation,
    record,
  };
}
