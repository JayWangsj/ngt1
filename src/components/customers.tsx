"use client";
import Link from "next/link";
import type { CustomerLoyalty } from "@/lib/listing-order";
import { money } from "@/lib/domain";
import {
  CustomerDeviceCard,
  DeleteRecordDialog,
} from "./customer-device-actions";
export {
  CustomerDeviceCard,
  DeleteRecordDialog,
} from "./customer-device-actions";
import { WorkspaceListHeading } from "./workspace-list-heading";
import { WorkspaceDetails } from "./workspace-details";
import { DeviceNavigationRow } from "./device-navigation";
import navigationStyles from "./device-navigation.module.css";
import { SimpleSelect } from "./business-select";
import {
  customerInitial,
  normalizeCustomerInitial,
  customerListUrl,
  customerDetailUrl,
} from "@/lib/customer-initials";
export { customerListUrl } from "@/lib/customer-initials";
import { useCustomerWorkspace } from "./customer-workspace";
import workspaceStyles from "./customer-workspace.module.css";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ChevronRight, Plus } from "lucide-react";
import {
  CustomerForm,
  DeviceForm,
  FormDialog,
  NewCustomerDialog,
} from "./forms";
import { RecordIcon } from "./ui/record-icon";
import { Button } from "./ui/button";
import { BatchControls } from "./ui/batch-controls";
import batchControlsStyles from "./ui/batch-controls.module.css";
import customerSummaryStyles from "./customer-summary.module.css";
import customerDeviceListStyles from "./customer-device-list.module.css";
import { useLanguage, useMessages } from "./language";
import { deleteCustomersAction } from "@/app/actions";
import { translateError } from "@/lib/i18n";

type Customer = {
  id: string;
  name: string;
  phone: string;
  phones: { phone: string }[];
  loyalty?: CustomerLoyalty;
};
export type CustomerDevice = {
  id: string;
  category: string;
  brand: string;
  model: string;
  imei?: string | null;
};

export function PhoneList({ customer }: { customer: Customer }) {
  return <CustomerPhones key={customer.id} customer={customer} />;
}

function CustomerPhones({ customer }: { customer: Customer }) {
  const it = useMessages();
  const [feedback, setFeedback] = useState<{
    phone: string;
    failed: boolean;
  } | null>(null);
  const sequence = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      sequence.current++;
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  async function copy(phone: string) {
    const request = ++sequence.current;
    if (timer.current) clearTimeout(timer.current);
    let failed = false;
    try {
      await navigator.clipboard.writeText(phone);
    } catch {
      failed = true;
    }
    if (request !== sequence.current) return;
    setFeedback({ phone, failed });
    timer.current = setTimeout(() => setFeedback(null), 1500);
  }
  return (
    <div className="customer-phones">
      {[
        ...new Set([customer.phone, ...customer.phones.map((p) => p.phone)]),
      ].map((phone) => (
        <div className="customer-phone" key={phone}>
          <button
            type="button"
            className={workspaceStyles.copyPhone}
            aria-label={`${it.copyPhone} ${phone}`}
            title={it.copyPhone}
            onClick={(event) => {
              event.stopPropagation();
              void copy(phone);
            }}
          >
            {phone}
          </button>
          {feedback?.phone === phone && (
            <small role="status">
              {feedback.failed ? it.copyPhoneFailed : it.copiedPhone}
            </small>
          )}
        </div>
      ))}
    </div>
  );
}

export function CustomerList({
  customers,
  heading,
}: {
  heading: ReactNode;
  customers: (Customer & {
    deviceSearch: string[];
    _count: { devices: number };
    lastRepairAt: string | null;
  })[];
}) {
  const it = useMessages();
  const params = useSearchParams();
  const router = useRouter();
  const { locale } = useLanguage();
  const [query, setQuery] = useState(() => params.get("q") ?? "");
  const initial = normalizeCustomerInitial(params.get("initial"));
  const urlQuery = params.get("q") ?? "";
  const [previousUrlQuery, setPreviousUrlQuery] = useState(urlQuery);
  if (previousUrlQuery !== urlQuery) {
    setPreviousUrlQuery(urlQuery);
    setQuery(urlQuery);
  }
  const [selected, setSelected] = useState<string[]>([]);
  const [batchMode, setBatchMode] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    try {
      const saved = sessionStorage.getItem("customer-list-position");
      if (!saved) return;
      sessionStorage.removeItem("customer-list-position");
      const position = JSON.parse(saved);
      if (
        position.query === query &&
        (position.initial ?? "") === initial &&
        Number.isFinite(position.y)
      ) {
        const frame = requestAnimationFrame(() =>
          window.scrollTo(0, position.y),
        );
        return () => cancelAnimationFrame(frame);
      }
    } catch {
      /* Storage may be unavailable in private sessions. */
    }
  }, [query, initial]);
  const detail = useCustomerWorkspace(
    query,
    params.get("view") === "history",
    initial,
  );
  const normalized = query.trim().toLocaleLowerCase();
  const counts = useMemo(() => {
    const result = new Map<string, number>();
    for (const customer of customers) {
      const key = customerInitial(customer.name);
      result.set(key, (result.get(key) ?? 0) + 1);
    }
    if (initial && !result.has(initial)) result.set(initial, 0);
    return result;
  }, [customers, initial]);
  const groups = [...counts.keys()].sort((a, b) =>
    a === "other" ? 1 : b === "other" ? -1 : a.localeCompare(b),
  );
  const navigationOptions = [
    {
      value: "",
      label: `${it.customerWorkspace.allCustomers} (${customers.length})`,
    },
    ...groups.map((key) => ({
      value: key,
      label: `${key === "other" ? it.customerWorkspace.otherInitial : key} (${counts.get(key)})`,
    })),
  ];
  const shown = useMemo(
    () =>
      customers.filter((c) =>
        normalized
          ? c.name.toLocaleLowerCase().includes(normalized) ||
            [c.phone, ...c.phones.map((p) => p.phone)].some((phone) =>
              phone.includes(normalized),
            ) ||
            c.deviceSearch.some((value) =>
              value.toLocaleLowerCase().includes(normalized),
            )
          : !initial || customerInitial(c.name) === initial,
      ),
    [customers, initial, normalized],
  );
  const selectedIds = useMemo(() => {
    if (!selected.length) return selected;
    const visibleIds = new Set(shown.map((customer) => customer.id));
    return selected.filter((id) => visibleIds.has(id));
  }, [selected, shown]);
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const [windowState, setWindowState] = useState({ shown, limit: 150 });
  if (windowState.shown !== shown) setWindowState({ shown, limit: 150 });
  const visibleCustomers = useMemo(
    () => shown.slice(0, windowState.limit),
    [shown, windowState.limit],
  );
  const moreRows = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const sentinel = moreRows.current;
    if (!sentinel) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting)
          setWindowState((state) => ({ ...state, limit: state.limit + 150 }));
      },
      { rootMargin: "200px" },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [visibleCustomers]);
  const dateFormat = useMemo(
    () =>
      new Intl.DateTimeFormat(locale === "zh" ? "zh-CN" : "it-IT", {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        timeZone: "Europe/Rome",
      }),
    [locale],
  );
  async function removeSelected() {
    if (!selectedIds.length || pending) return;
    if (
      !window.confirm(
        it.customerDeleteConfirm.replace("{count}", String(selectedIds.length)),
      )
    )
      return;
    setPending(true);
    setError("");
    try {
      const result = await deleteCustomersAction(selectedIds);
      if (!result.ok) setError(result.error);
      else {
        setSelected([]);
        router.refresh();
      }
    } catch {
      setError("Connessione non disponibile. Riprova.");
    } finally {
      setPending(false);
    }
  }
  function applySearch(value: string) {
    setQuery(value);
    setSelected([]);
    window.history.replaceState(null, "", customerListUrl(value, initial));
  }
  function search(value: string) {
    void detail.request(() => {
      detail.close();
      applySearch(value);
    });
  }
  function selectInitial(value: string) {
    if (pending || (!query && value === initial)) return;
    void detail.request(() => {
      detail.close();
      setQuery("");
      setSelected([]);
      window.history.replaceState(null, "", customerListUrl("", value));
    });
  }
  return (
    <>
      <div className={workspaceStyles.pageHeading}>
        {heading}
        <NewCustomerDialog
          beforeOpen={() => detail.request(() => {})}
          onCreated={(id) =>
            detail.select(id, document.activeElement as HTMLElement)
          }
        />
      </div>
      <form
        className={`filters customer-search ${workspaceStyles.search}`}
        onSubmit={(event) => event.preventDefault()}
      >
        <label className="grow">
          <span className="sr-only">{it.search}</span>
          <input
            type="search"
            disabled={pending}
            name="q"
            value={query}
            onChange={(event) => search(event.target.value)}
            placeholder={it.customerWorkspace.searchLabel}
          />
        </label>
        {query && (
          <Button
            type="button"
            variant="outline"
            disabled={pending}
            onClick={() => search("")}
          >
            {it.clearSearch}
          </Button>
        )}
        <div
          className={`${batchControlsStyles.toolbar} ${batchControlsStyles.customerToolbar} inventory-batch-controls customer-batch-toolbar`}
        >
          <BatchControls
            active={batchMode}
            pending={pending}
            selectedCount={selectedIds.length}
            deleteDisabled={selectedIds.length > 500}
            hasItems={shown.length > 0}
            manageLabel={it.batchManage}
            selectedLabel={it.inventory.selectedCount.replace(
              "{count}",
              String(selectedIds.length),
            )}
            selectAllLabel={it.selectAll}
            showSelectAll={false}
            deleteLabel={it.deleteCustomers}
            finishLabel={it.finishBatch}
            onStart={() => {
              void detail.request(() => {
                detail.close();
                setBatchMode(true);
                setSelected([]);
              });
            }}
            onSelectAll={() =>
              setSelected(shown.map((customer) => customer.id))
            }
            onDelete={removeSelected}
            onFinish={() => {
              setBatchMode(false);
              setSelected([]);
            }}
          />
          {batchMode && selectedIds.length > 500 && (
            <span role="alert">{it.batchLimit}</span>
          )}
        </div>
      </form>

      {error && (
        <p className="message error" role="alert">
          {translateError(error, locale)}
        </p>
      )}
      <div className={workspaceStyles.workspace} data-workspace-layout>
        <nav
          className={`${navigationStyles.navigation} ${workspaceStyles.navigation}`}
          aria-label={it.customerWorkspace.initialNavigation}
        >
          {navigationOptions.map((option) => (
            <DeviceNavigationRow
              key={option.value}
              label={option.label}
              active={option.value === (normalized ? "" : initial)}
              onSelect={() => selectInitial(option.value)}
            />
          ))}
        </nav>
        <div className={workspaceStyles.mobileNavigation}>
          <SimpleSelect
            ariaLabel={it.customerWorkspace.initialNavigation}
            placeholder={it.customerWorkspace.allCustomers}
            options={navigationOptions}
            value={normalized ? "" : initial}
            onChange={selectInitial}
          />
        </div>
        <WorkspaceDetails
          open={detail.visible}
          width={480}
          minWorkspaceWidth={1086}
          titleId="customer-detail-title"
          busy={detail.busy}
          className="customer-detail"
          onRequestClose={() => detail.request(() => detail.close(true))}
          list={
            <div className={workspaceStyles.list}>
              <WorkspaceListHeading
                id="customer-list-title"
                title={it.customerWorkspace.listTitle}
                count={it.workspaceList.customersCount.replace(
                  "{count}",
                  String(customers.length),
                )}
                scope={
                  normalized
                    ? it.inventory.searchResults
                    : initial
                      ? initial === "other"
                        ? it.customerWorkspace.otherInitial
                        : initial
                      : undefined
                }
              />
              <section className="customer-table-panel">
                {shown.length ? (
                  <table className="customer-table">
                    <thead>
                      <tr>
                        {batchMode && (
                          <th className="customer-selection">
                            <input
                              type="checkbox"
                              aria-label={it.selectAll}
                              disabled={pending || !shown.length}
                              checked={
                                shown.length > 0 &&
                                selectedIds.length === shown.length
                              }
                              ref={(element) => {
                                if (element)
                                  element.indeterminate =
                                    selectedIds.length > 0 &&
                                    selectedIds.length < shown.length;
                              }}
                              onChange={(event) =>
                                setSelected(
                                  event.target.checked
                                    ? shown.map((customer) => customer.id)
                                    : [],
                                )
                              }
                            />
                          </th>
                        )}
                        <th className="customer-name-heading">
                          {it.customerWorkspace.nameLabel}
                        </th>
                        <th className="customer-phone-heading">{it.phone}</th>
                        <th className="numeric customer-device-heading">
                          {it.devices}
                        </th>
                        <th className="customer-last-repair-heading">
                          {it.customerWorkspace.lastService}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {visibleCustomers.map((customer) => {
                        const href = customerDetailUrl(
                          customer.id,
                          query,
                          initial,
                        );
                        return (
                          <tr
                            data-customer={customer.id}
                            className={`business-list-row${detail.selectedId === customer.id ? " order-row-active" : ""}`}
                            key={customer.id}
                            onClick={(event) => {
                              if (
                                batchMode ||
                                (event.target as Element).closest(
                                  "a,button,input",
                                )
                              )
                                return;
                              detail.toggle(
                                customer.id,
                                event.currentTarget.querySelector("a"),
                              );
                            }}
                          >
                            {batchMode && (
                              <td className="customer-selection">
                                <input
                                  type="checkbox"
                                  aria-label={
                                    it.selectOption + " " + customer.name
                                  }
                                  disabled={pending}
                                  checked={selectedSet.has(customer.id)}
                                  onChange={(event) =>
                                    setSelected((current) =>
                                      event.target.checked
                                        ? [...current, customer.id]
                                        : current.filter(
                                            (id) => id !== customer.id,
                                          ),
                                    )
                                  }
                                />
                              </td>
                            )}
                            <td className="customer-name">
                              <div className={workspaceStyles.customerIdentity}>
                                {customer.loyalty?.valuable && (
                                  <small
                                    className={workspaceStyles.valuable}
                                    data-customer-valuable
                                    aria-label={`${it.valuableCustomer}: ${it.valuableCustomerCondition}`}
                                    title={
                                      it.valuableCustomerCondition +
                                      " · " +
                                      it.valuableCustomerCount +
                                      ": " +
                                      customer.loyalty.count +
                                      (customer.loyalty.netCents === undefined
                                        ? ""
                                        : " · " +
                                          money(customer.loyalty.netCents))
                                    }
                                  >
                                    {it.valuableCustomer}
                                  </small>
                                )}
                                <Link
                                  className="order-link"
                                  data-detail-selection
                                  href={href}
                                  aria-current={
                                    detail.selectedId === customer.id
                                      ? "true"
                                      : undefined
                                  }
                                  onClick={(event) => {
                                    if (
                                      event.button !== 0 ||
                                      event.ctrlKey ||
                                      event.metaKey ||
                                      event.shiftKey ||
                                      event.altKey
                                    )
                                      return;
                                    event.preventDefault();
                                    if (!batchMode)
                                      detail.toggle(
                                        customer.id,
                                        event.currentTarget,
                                      );
                                  }}
                                >
                                  <span>{customer.name}</span>
                                  <ChevronRight size={15} aria-hidden="true" />
                                </Link>
                              </div>
                            </td>
                            <td className="customer-contact">
                              <PhoneList customer={customer} />
                            </td>
                            <td className="numeric customer-device-count">
                              <span className="mobile-label">
                                {it.devices}:{" "}
                              </span>
                              {customer._count.devices}
                            </td>
                            <td className="customer-last-repair">
                              <span className="mobile-label">
                                {it.lastRepairTime}:
                              </span>
                              {customer.lastRepairAt
                                ? dateFormat.format(
                                    new Date(customer.lastRepairAt),
                                  )
                                : it.noRepairHistory}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                ) : (
                  <div className="empty">
                    <p>{query ? it.noCustomerMatches : it.noCustomers}</p>
                    {query && (
                      <Button variant="outline" onClick={() => search("")}>
                        {it.clearSearch}
                      </Button>
                    )}
                  </div>
                )}
                {visibleCustomers.length < shown.length && (
                  <div ref={moreRows}>
                    <Button
                      variant="outline"
                      onClick={() =>
                        setWindowState((state) => ({
                          ...state,
                          limit: state.limit + 150,
                        }))
                      }
                    >
                      {it.customerWorkspace.showMore}
                    </Button>
                  </div>
                )}
              </section>
              <p className="customer-result-count" role="status">
                {shown.length} {it.customerResults}
              </p>
            </div>
          }
        >
          {detail.record &&
            !shown.some((customer) => customer.id === detail.record!.id) &&
            detail.open && <p role="status">{it.detailOutsideResults}</p>}
          {detail.panel}
        </WorkspaceDetails>
      </div>
      {detail.confirmation}
    </>
  );
}

export function CustomerSummary({
  customer,
  query,
  initial = "",
  deleted,
  showHeading = true,
  dialog = false,
}: {
  customer: Customer;
  query: string;
  initial?: string;
  deleted: boolean;
  showHeading?: boolean;
  dialog?: boolean;
}) {
  const it = useMessages();
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  return (
    <section
      className={`${customerSummaryStyles.summary} panel padded customer-summary ${editing ? "is-editing" : ""}`}
    >
      {editing ? (
        <CustomerForm
          customer={customer}
          onCancel={() => setEditing(false)}
          onSuccess={() => setEditing(false)}
        />
      ) : (
        <>
          <div>
            {showHeading && <h1>{customer.name}</h1>}
            <PhoneList customer={customer} />
          </div>
          {!deleted && (
            <div className="customer-summary-actions record-actions">
              <RecordIcon
                kind="edit"
                label={it.editCustomer}
                onClick={() => setEditing(true)}
              />
              <RecordIcon
                kind="delete"
                label={it.deleteCustomer}
                onClick={() => setDeleting(true)}
              />
            </div>
          )}
        </>
      )}
      {deleting && (
        <DeleteRecordDialog
          kind="customer"
          id={customer.id}
          name={customer.name}
          onClose={() => setDeleting(false)}
          onDeleted={() => {
            setDeleting(false);
            if (dialog) router.back();
            else router.push(customerListUrl(query, initial));
            router.refresh();
          }}
        />
      )}
    </section>
  );
}
export function CustomerDevices({
  customerId,
  devices,
  readOnly,
}: {
  customerId: string;
  devices: CustomerDevice[];
  readOnly: boolean;
}) {
  const it = useMessages();
  const router = useRouter();
  const [creating, setCreating] = useState(false);
  const [editingId, setEditingId] = useState("");
  const [deleting, setDeleting] = useState<CustomerDevice | null>(null);
  return (
    <section className="customer-devices-section">
      <div className="customer-section-heading">
        <h2>
          {it.devices} ({devices.length})
        </h2>
      </div>
      <div
        className={`${customerDeviceListStyles.deviceList} panel customer-device-list`}
      >
        {devices.length ? (
          devices.map((device) =>
            editingId === device.id ? (
              <article
                className="customer-device-row business-list-row is-editing"
                key={device.id}
              >
                <DeviceForm
                  hideImei
                  device={device}
                  onCancel={() => setEditingId("")}
                  onSuccess={() => setEditingId("")}
                />
              </article>
            ) : (
              <CustomerDeviceCard
                key={device.id}
                device={device}
                hideImei
                onEdit={readOnly ? undefined : () => setEditingId(device.id)}
                onDelete={readOnly ? undefined : () => setDeleting(device)}
              />
            ),
          )
        ) : (
          <p className="empty">{it.noDevices}</p>
        )}
        {!readOnly && (
          <Button
            type="button"
            variant="addDevice"
            className="add-device-action customer-detail-add-device"
            onClick={() => setCreating(true)}
          >
            <Plus size={18} aria-hidden="true" />
            {it.device}
          </Button>
        )}
      </div>
      {creating && (
        <FormDialog title={it.newDevice} onClose={() => setCreating(false)}>
          <DeviceForm
            hideImei
            customerId={customerId}
            onCancel={() => setCreating(false)}
            onSuccess={() => setCreating(false)}
          />
        </FormDialog>
      )}
      {deleting && (
        <DeleteRecordDialog
          kind="device"
          id={deleting.id}
          name={`${deleting.brand} ${deleting.model}`}
          onClose={() => setDeleting(null)}
          onDeleted={() => {
            setDeleting(null);
            router.refresh();
          }}
        />
      )}
    </section>
  );
}
