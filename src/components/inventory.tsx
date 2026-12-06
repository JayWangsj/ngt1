"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useMemo,
  useTransition,
  type ReactNode,
} from "react";
import { useRouter } from "next/navigation";
import type {
  InventoryProductPage,
  InventoryProductMetadata,
  InventoryProductView,
} from "@/lib/inventory-products";
import type {
  InventoryMovementView,
  InventoryMovementPage,
} from "@/lib/inventory-history";
import {
  ArrowRight,
  PackageOpen,
  Pencil,
  Plus,
  Star,
  Trash2,
  X,
} from "lucide-react";
import { deleteProductsAction, updateProductAction } from "@/app/actions";
import {
  categories as deviceCategories,
  modelKey,
  type Category,
} from "@/lib/catalog";
import { cents, decimal, inventoryStatus, money } from "@/lib/domain";
import { useLanguage, useMessages } from "./language";
import {
  DialogBody,
  DialogFooter,
  FormDialog,
  ProductForm,
  type CategoryView,
  type DeviceCatalogDeletionView,
  type ProductCompatibilityDraft,
} from "./forms";
import inventoryMovementsStyles from "./inventory-movements.module.css";
import inventoryStyles from "./inventory.module.css";
import compatibilityDeviceListStyles from "./compatibility-device-list.module.css";
import quickServicePickerContentStyles from "./quick-service-picker-content.module.css";
import { DatePicker, SimpleSelect } from "./business-select";
import monthPeriodPickerStyles from "./month-period-picker.module.css";
import { Button } from "./ui/button";
import { DialogCloseButton } from "./ui/dialog-close-button";
import { useDetailDraftGuard } from "./detail-draft-guard";
import { DeviceNavigationRow, navigationPanelId } from "./device-navigation";
import navigationStyles from "./device-navigation.module.css";
import { pricePath } from "@/lib/options";
import { focusWithoutScrolling } from "@/lib/comfortable-scroll";
import sectionTabsStyles from "./ui/section-tabs.module.css";
import { BatchControls } from "./ui/batch-controls";
import batchControlsStyles from "./ui/batch-controls.module.css";
import { QuantityStepper } from "./ui/quantity-stepper";
import emptyStateStyles from "./ui/empty-state.module.css";
import recordIconStyles from "./ui/record-icon.module.css";
import {
  CompatibilityAddEditor,
  type CompatibilityDeviceDraft,
} from "./compatibility-add-editor";
export type { CategoryView } from "./forms";

const presetCategories = [
  "Accessori",
  "Ricambi",
  "Cavi",
  "Caricabatterie",
  "Usato",
];

export type ProductView = InventoryProductView;

type ProductCompatibility = {
  brand: string;
  category: string;
  model: string;
  project: string;
};

function ProductName({ name, favorite }: { name: string; favorite: boolean }) {
  const viewport = useRef<HTMLSpanElement>(null);
  const text = useRef<HTMLElement>(null);

  useLayoutEffect(() => {
    const viewportElement = viewport.current;
    const textElement = text.current;
    if (!viewportElement || !textElement) return;

    function measure() {
      if (!viewportElement || !textElement) return;
      const travel = Math.max(
        0,
        Math.ceil(textElement.scrollWidth - viewportElement.clientWidth),
      );
      viewportElement.dataset.overflowing = String(travel > 0);
      textElement.style.setProperty("--product-name-travel", `${travel}px`);
      textElement.style.setProperty(
        "--product-name-duration",
        `${Math.max(4, travel / 28 + 2)}s`,
      );
    }

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(viewportElement);
    observer.observe(textElement);
    return () => observer.disconnect();
  }, [name]);

  return (
    <span className={`${inventoryStyles.productName} product-name`}>
      {favorite && <Star size={14} fill="currentColor" />}
      <span
        ref={viewport}
        className={`${inventoryStyles.productNameViewport} product-name-viewport`}
        title={name}
      >
        <strong ref={text}>{name}</strong>
      </span>
    </span>
  );
}

function ProductCompatibilityDialog({
  product,
  options,
  catalogDeletions,
  onClose,
  onSave,
}: {
  product: ProductView;
  options: ProductCompatibilityDraft[];
  catalogDeletions: DeviceCatalogDeletionView[];
  onClose: () => void;
  onSave: (value: ProductCompatibilityDraft[]) => Promise<boolean>;
}) {
  const it = useMessages();
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [value, setValue] = useState<ProductCompatibilityDraft[]>(
    product.compatibilities,
  );
  const unchanged =
    JSON.stringify(value.map((entry) => JSON.stringify(entry)).sort()) ===
    JSON.stringify(
      product.compatibilities.map((entry) => JSON.stringify(entry)).sort(),
    );
  const [adding, setAdding] = useState<CompatibilityDeviceDraft | null>(null);
  const devices = Object.values(
    value.reduce<
      Record<
        string,
        {
          category: string;
          brand: string;
          model: string;
          projects: string[];
          indices: number[];
        }
      >
    >((groups, entry, index) => {
      const key = [entry.category, entry.brand, entry.model].join("\u0000");
      const group = groups[key] ?? {
        category: entry.category,
        brand: entry.brand,
        model: entry.model,
        projects: [],
        indices: [],
      };
      if (entry.project && !group.projects.includes(entry.project))
        group.projects.push(entry.project);
      group.indices.push(index);
      groups[key] = group;
      return groups;
    }, {}),
  );
  function confirmAdding() {
    if (!adding) return;
    setValue((current) => [
      ...new Map(
        [
          ...current.filter(
            (entry) =>
              entry.category !== adding.category ||
              entry.brand.toLocaleLowerCase("it") !==
                adding.brand.toLocaleLowerCase("it") ||
              modelKey(entry.model) !== modelKey(adding.model),
          ),
          ...adding.projects.map((project) => ({
            category: adding.category,
            brand: adding.brand,
            model: adding.model,
            project,
          })),
        ].map((entry) => [
          [entry.category, entry.brand, entry.model, entry.project]
            .map((part) => part.toLocaleLowerCase("it"))
            .join("\u0000"),
          entry,
        ]),
      ).values(),
    ]);
    setAdding(null);
  }
  return (
    <FormDialog
      title={
        adding
          ? it.inventory.addCompatibleDevice
          : it.inventory.editCompatibleDevices
      }
      subtitle={
        adding
          ? it.inventory.compatibilityEditorHelp
          : it.inventory.compatibilityListHelp
      }
      size="wide"
      onClose={() => {
        if (!saving) {
          if (adding) setAdding(null);
          else onClose();
        }
      }}
    >
      <DialogBody
        className={inventoryStyles.compatibilityDialog}
        aria-busy={saving}
        inert={saving}
        data-product-compatibility-dialog
      >
        {adding ? (
          <CompatibilityAddEditor
            value={adding}
            onChange={setAdding}
            options={options}
            associated={value}
            defaultCost={decimal(product.costPrice)}
            deletions={catalogDeletions}
          />
        ) : (
          <div className="compatibility-overview">
            <section className="compatibility-product-summary">
              <span
                className={`quick-service-picker-icon ${quickServicePickerContentStyles.icon}`}
                aria-hidden="true"
              >
                <PackageOpen size={22} />
              </span>
              <span>
                <strong>{product.name}</strong>
                <small>
                  {product.category} ·{" "}
                  {it.inventory.compatibleDeviceCount.replace(
                    "{count}",
                    String(devices.length),
                  )}
                </small>
              </span>
            </section>
            <div className="compatibility-list-heading">
              <strong>{it.inventory.compatibleDevices}</strong>
            </div>
            <div className="compatibility-device-list">
              {devices.map((device) => (
                <div
                  className={`${compatibilityDeviceListStyles.deviceRow} compatibility-device-row business-list-row`}
                  key={device.indices[0]}
                >
                  <div
                    className={`${compatibilityDeviceListStyles.deviceSummary} compatibility-device-summary`}
                  >
                    <strong>{device.model}</strong>
                    <span
                      className={`${compatibilityDeviceListStyles.projects} compatibility-projects`}
                    >
                      {device.projects.length ? (
                        device.projects.map((project) => (
                          <span
                            className={`${compatibilityDeviceListStyles.projectLabel} compatibility-project-label`}
                            key={project}
                          >
                            {project}
                            <button
                              type="button"
                              aria-label={`${it.remove} ${project}`}
                              onClick={() =>
                                setValue((current) =>
                                  current.filter(
                                    (entry) =>
                                      entry.category !== device.category ||
                                      entry.brand !== device.brand ||
                                      entry.model !== device.model ||
                                      entry.project !== project,
                                  ),
                                )
                              }
                            >
                              <X size={13} />
                            </button>
                          </span>
                        ))
                      ) : (
                        <span>{it.inventory.allRepairUses}</span>
                      )}
                    </span>
                  </div>
                  <button
                    type="button"
                    className={`${recordIconStyles.icon} record-icon record-icon-delete`}
                    aria-label={`${it.remove} ${device.brand} ${device.model}`}
                    onClick={() =>
                      setValue((current) =>
                        current.filter(
                          (_, index) => !device.indices.includes(index),
                        ),
                      )
                    }
                  >
                    <Trash2 size={17} />
                  </button>
                </div>
              ))}
              {!devices.length && <p className="empty">{it.noMatches}</p>}
            </div>
            <Button
              type="button"
              variant="addDevice"
              className="add-device-action compatibility-add-device"
              onClick={() =>
                setAdding({
                  category: "PHONE",
                  brand: "",
                  model: "",
                  projects: [],
                })
              }
            >
              <Plus size={16} /> {it.inventory.addCompatibility}
            </Button>
          </div>
        )}
      </DialogBody>
      {saveError && (
        <p role="alert" className="message error">
          {saveError}
        </p>
      )}
      <DialogFooter>
        <Button
          type="button"
          variant="cancel"
          disabled={saving}
          onClick={() => (adding ? setAdding(null) : onClose())}
        >
          {it.cancel}
        </Button>
        <Button
          type="button"
          disabled={
            saving ||
            Boolean(
              adding
                ? !adding.brand || !adding.model || adding.projects.length === 0
                : unchanged,
            )
          }
          onClick={async () => {
            if (adding) {
              confirmAdding();
              return;
            }
            setSaving(true);
            setSaveError("");
            try {
              if (!(await onSave(value))) setSaveError(it.connectionError);
            } finally {
              setSaving(false);
            }
          }}
        >
          {adding ? it.confirm : it.save}
        </Button>
      </DialogFooter>
    </FormDialog>
  );
}

type DeviceFilter = {
  brand: string;
  category: string;
  model: string;
};

const emptyDeviceFilter: DeviceFilter = {
  brand: "",
  category: "",
  model: "",
};

function uniqueValues(values: string[]) {
  return [
    ...new Map(
      values
        .map((value) => value.trim())
        .filter(Boolean)
        .map((value) => [value.toLocaleLowerCase(), value]),
    ).values(),
  ].sort((left, right) =>
    left.localeCompare(right, undefined, { numeric: true }),
  );
}

export function InventoryHistoryCard({
  latest,
  currentPeriod,
}: {
  latest: InventoryMovementView | null;
  currentPeriod: string;
}) {
  const it = useMessages();
  const { locale } = useLanguage();
  const [open, setOpen] = useState(false);
  const latestId = latest?.id ?? "";
  const [query, setQuery] = useState({
    period: currentPeriod,
    page: 1,
    latestId,
  });
  const [result, setResult] = useState<{
    key: string;
    data: InventoryMovementPage;
  } | null>(null);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const requestId = useRef(0);
  const period = query.period;
  const page = query.latestId === latestId ? query.page : 1;
  const key = JSON.stringify([period, page, locale, latestId]);
  const data = result?.key === key ? result.data : null;
  const failed = errorKey === key;
  const loading = open && !data && !failed;
  const movements = data?.items ?? [];
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const id = ++requestId.current;
    const params = new URLSearchParams({ period, page: String(page) });
    void fetch("/api/inventory/movements?" + params, {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) throw new Error("inventory_history_unavailable");
        const value = (await response.json()) as InventoryMovementPage;
        if (requestId.current === id && !controller.signal.aborted)
          setResult({ key, data: value });
      })
      .catch(() => {
        if (requestId.current === id && !controller.signal.aborted)
          setErrorKey(key);
      });
    return () => {
      controller.abort();
    };
  }, [open, period, page, key, attempt]);
  function requestPage(nextPeriod: string, nextPage: number) {
    requestId.current++;
    setResult(null);
    setErrorKey(null);
    setQuery({ period: nextPeriod, page: nextPage, latestId });
  }
  function closeHistory() {
    requestId.current++;
    setOpen(false);
    setResult(null);
    setErrorKey(null);
  }
  const typeLabel = (type: InventoryMovementView["type"]) =>
    it.inventory.movementTypes[type];
  return (
    <>
      <button
        type="button"
        className={`${inventoryStyles.historyCard} metric inventory-history-card`}
        onClick={() => {
          requestPage(period, 1);
          setOpen(true);
        }}
      >
        <span
          className={`${inventoryStyles.historyBorderFlow} inventory-history-border-flow`}
          aria-hidden="true"
        >
          <svg viewBox="0 0 100 100" preserveAspectRatio="none">
            <rect
              x="0.75"
              y="0.75"
              width="98.5"
              height="98.5"
              rx="7"
              pathLength="100"
            />
          </svg>
        </span>
        <span
          className={`${inventoryStyles.historyHeading} inventory-history-card-heading`}
        >
          <span
            className={`${inventoryStyles.historyTitle} inventory-history-title`}
          >
            {it.inventory.movementHistory}
            <span
              className={`${inventoryStyles.historyUnderline} inventory-history-title-underline`}
              aria-hidden="true"
            />
          </span>
          <ArrowRight
            className={`${inventoryStyles.historyArrow} inventory-history-arrow`}
            size={19}
            aria-hidden="true"
          />
        </span>
        {latest ? (
          <span
            className={`${inventoryStyles.historyPreview} inventory-history-preview`}
          >
            <span className="metric-icon orange">
              <PackageOpen size={20} aria-hidden="true" />
            </span>
            <span>
              <strong>{latest.productName}</strong>
              <span>
                {latest.stockBefore} → {latest.stockAfter}{" "}
                <em
                  className={
                    latest.quantity > 0
                      ? `${inventoryMovementsStyles.positive} movement-positive`
                      : `${inventoryMovementsStyles.negative} movement-negative`
                  }
                >
                  ({latest.quantity > 0 ? "+" : ""}
                  {latest.quantity})
                </em>
              </span>
              <small>
                {typeLabel(latest.type)} · {latest.at}
              </small>
            </span>
          </span>
        ) : (
          <small
            className={`${inventoryStyles.historyEmpty} inventory-history-empty`}
          >
            {it.inventory.noMovements}
          </small>
        )}
      </button>
      {open && (
        <FormDialog title={it.inventory.movementHistory} onClose={closeHistory}>
          <DialogBody
            className={`${inventoryMovementsStyles.dialogBody} inventory-movements-dialog`}
          >
            <DatePicker
              className={`${monthPeriodPickerStyles.monthPeriodPicker} retail-period-picker`}
              aria-label={it.month}
              name="period"
              type="month"
              value={period}
              onChange={(event) =>
                requestPage(event.target.value || currentPeriod, 1)
              }
            />
            {loading ? (
              <p role="status">{it.loading}</p>
            ) : failed ? (
              <div role="alert" className="message error">
                <p>{it.connectionError}</p>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    requestId.current++;
                    setErrorKey(null);
                    setAttempt((value) => value + 1);
                  }}
                >
                  {it.retry}
                </Button>
              </div>
            ) : movements.length ? (
              movements.map((movement) => (
                <div
                  className="movement-row business-list-row"
                  key={movement.id}
                >
                  <span
                    className={
                      movement.quantity > 0
                        ? `${inventoryMovementsStyles.positive} movement-positive`
                        : `${inventoryMovementsStyles.negative} movement-negative`
                    }
                  >
                    {movement.quantity > 0 ? "+" : ""}
                    {movement.quantity}
                  </span>
                  <div>
                    <strong>{movement.productName}</strong>
                    <small>
                      {typeLabel(movement.type)} · {movement.at}
                    </small>
                  </div>
                  <b>
                    {movement.stockBefore} → {movement.stockAfter}
                  </b>
                </div>
              ))
            ) : (
              <p
                className={`${emptyStateStyles.inventoryEmpty} inventory-empty`}
              >
                {it.inventory.noMovements}
              </p>
            )}
            <nav
              className={inventoryStyles.pagination}
              aria-label={it.inventory.pagination}
            >
              <span>
                {data
                  ? it.inventory.pageOf
                      .replace("{current}", String(data.page))
                      .replace("{total}", String(data.pageCount))
                      .replace("{count}", String(data.total))
                  : ""}
              </span>
              <div>
                <Button
                  type="button"
                  variant="ghost"
                  disabled={loading || failed || !data || data.page === 1}
                  onClick={() => requestPage(period, data!.page - 1)}
                >
                  {it.previousPage}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  disabled={
                    loading || failed || !data || data.page === data.pageCount
                  }
                  onClick={() => requestPage(period, data!.page + 1)}
                >
                  {it.nextPage}
                </Button>
              </div>
            </nav>
          </DialogBody>
        </FormDialog>
      )}
    </>
  );
}

export function NewProductDialogButton({
  categories,
  projectCatalog = [],
  mode = "inventory",
  requestOpen = (open: () => void) => open(),
}: {
  categories: CategoryView[];
  projectCatalog?: ProductCompatibilityDraft[];
  mode?: "inventory" | "retail";
  requestOpen?: (open: () => void) => void;
}) {
  const it = useMessages();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        aria-label={it.inventory.newProduct}
        onClick={() => requestOpen(() => setOpen(true))}
      >
        <Plus size={18} />
        {it.inventory.newProductAction}
      </Button>
      {open && (
        <FormDialog
          title={it.inventory.newProduct}
          onClose={() => setOpen(false)}
        >
          <ProductForm
            categories={categories}
            projectCatalog={projectCatalog}
            mode={mode}
            onClose={() => setOpen(false)}
          />
        </FormDialog>
      )}
    </>
  );
}

function StockEditor({
  value,
  label,
  name,
  onSave,
  rawValue,
  onValueChange,
}: {
  value: number;
  label: string;
  name: string;
  onSave: (value: number) => void;
  rawValue?: string;
  onValueChange?: (value: string) => void;
}) {
  return (
    <div onClick={(event) => event.stopPropagation()}>
      <QuantityStepper
        key={value}
        className={`${inventoryStyles.tableStepper} is-table`}
        ariaLabel={label}
        name={name}
        defaultValue={value}
        value={rawValue}
        onValueChange={onValueChange}
        min={0}
        onCommit={onSave}
      />
    </div>
  );
}

export function InventoryWorkspace({
  initialData,
  initialMetadata,
  categories: categoryOptions,
  catalogDeletions,
  projectCatalog,
  history,
  initialStatus = "",
}: {
  initialData: InventoryProductPage;
  initialMetadata: InventoryProductMetadata;
  categories: CategoryView[];
  catalogDeletions: DeviceCatalogDeletionView[];
  projectCatalog: ProductCompatibility[];
  history: ReactNode;
  initialStatus?: "" | ReturnType<typeof inventoryStatus>;
}) {
  const it = useMessages();
  const { locale } = useLanguage();
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [category, setCategory] = useState("");
  const [usage, setUsage] = useState<ProductView["usage"]>("REPAIR");
  const [status, setStatus] = useState(initialStatus);
  const [deviceFilter, setDeviceFilter] = useState(emptyDeviceFilter);
  const [unassigned, setUnassigned] = useState(false);
  const [expanded, setExpanded] = useState<string[]>([]);
  const [page, setPage] = useState(1);
  const [selectedId, setSelectedId] = useState("");
  const [detailSelection, setDetailSelection] = useState<{
    id: string;
    version: number;
  } | null>(null);
  const [batchMode, setBatchMode] = useState(false);
  const [checked, setChecked] = useState<string[]>([]);
  const [drafts, setDrafts] = useState<Record<string, ProductView>>({});
  const [selectedSource, setSelectedSource] = useState<ProductView | null>(
    null,
  );
  const [numbers, setNumbers] = useState<
    Partial<
      Record<"costPrice" | "salePrice" | "stockQuantity" | "minStock", string>
    >
  >({});

  const savingProduct = useRef(false);
  const [detailTrigger, setDetailTrigger] = useState<HTMLElement | null>(null);
  const [compatibilityEditor, setCompatibilityEditor] = useState("");
  const [error, setError] = useState("");
  const [pending, startTransition] = useTransition();
  const [retry, setRetry] = useState(0);
  const [metadataRetry, setMetadataRetry] = useState(0);
  const parameters = new URLSearchParams({
    usage,
    query: debouncedQuery.trim(),
    category,
    status,
    brand: deviceFilter.brand,
    deviceType: deviceFilter.category,
    model: deviceFilter.model,
    unassigned: String(unassigned),
    page: String(page),
  });
  const requestKey = parameters.toString();
  const initialKey = new URLSearchParams({
    usage: "REPAIR",
    query: "",
    category: "",
    status: initialStatus,
    brand: "",
    deviceType: "",
    model: "",
    unassigned: "false",
    page: "1",
  }).toString();
  const [result, setResult] = useState<{
    key: string;
    usage: ProductView["usage"];
    data: InventoryProductPage | null;
    error: boolean;
  }>({ key: initialKey, usage: "REPAIR", data: initialData, error: false });
  const [metadata, setMetadata] = useState<{
    usage: ProductView["usage"];
    data: InventoryProductMetadata | null;
    error: boolean;
  }>({ usage: "REPAIR", data: initialMetadata, error: false });
  const listServer = useRef(initialData);
  const metadataServer = useRef(initialMetadata);
  const loadedKey = useRef(initialKey);
  const loadedUsage = useRef<ProductView["usage"] | "">("REPAIR");
  const listRetry = useRef(0);
  const metaRetry = useRef(0);
  const listRequest = useRef(0);
  const metaRequest = useRef(0);
  const idsRequest = useRef(0);
  const idsController = useRef<AbortController | null>(null);
  const [selection, setSelection] = useState<{
    key: string;
    source: InventoryProductPage;
    loading: boolean;
    error: boolean;
  } | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(query), 250);
    return () => clearTimeout(timer);
  }, [query]);
  useEffect(() => {
    if (query !== debouncedQuery) return;
    if (
      loadedKey.current === requestKey &&
      listServer.current === initialData &&
      listRetry.current === retry
    )
      return;
    const controller = new AbortController();
    const identity = ++listRequest.current;
    loadedKey.current = "";
    setResult((current) =>
      current.error ? { ...current, error: false } : current,
    );
    fetch("/api/inventory/products?" + requestKey, {
      signal: controller.signal,
      cache: "no-store",
    })
      .then(async (response) => {
        if (!response.ok) throw new Error();
        return (await response.json()) as InventoryProductPage;
      })
      .then((data) => {
        if (controller.signal.aborted || identity !== listRequest.current)
          return;
        const actual = new URLSearchParams(requestKey);
        actual.set("page", String(data.page));
        loadedKey.current = actual.toString();
        listServer.current = initialData;
        listRetry.current = retry;
        setResult({ key: actual.toString(), usage, data, error: false });
        setPage(data.page);
      })
      .catch(() => {
        if (!controller.signal.aborted && identity === listRequest.current)
          setResult({ key: requestKey, usage, data: null, error: true });
      });
    return () => controller.abort();
  }, [requestKey, initialData, retry, query, debouncedQuery, usage]);
  useEffect(() => {
    if (
      loadedUsage.current === usage &&
      metadataServer.current === initialMetadata &&
      metaRetry.current === metadataRetry
    )
      return;
    const controller = new AbortController();
    const identity = ++metaRequest.current;
    loadedUsage.current = "";
    setMetadata({ usage, data: null, error: false });
    fetch("/api/inventory/products/metadata?usage=" + usage, {
      signal: controller.signal,
      cache: "no-store",
    })
      .then(async (response) => {
        if (!response.ok) throw new Error();
        return (await response.json()) as InventoryProductMetadata;
      })
      .then((data) => {
        if (!controller.signal.aborted && identity === metaRequest.current) {
          loadedUsage.current = usage;
          metadataServer.current = initialMetadata;
          metaRetry.current = metadataRetry;
          setMetadata({ usage, data, error: false });
        }
      })
      .catch(() => {
        if (!controller.signal.aborted && identity === metaRequest.current)
          setMetadata({ usage, data: null, error: true });
      });
    return () => controller.abort();
  }, [usage, initialMetadata, metadataRetry]);
  const selectionKey = new URLSearchParams(parameters);
  selectionKey.delete("page");
  const selectionQuery = selectionKey.toString();
  useEffect(() => {
    ++idsRequest.current;
    idsController.current?.abort();
    return () => {
      // Abort the latest user-triggered request, including on unmount.
      idsController.current?.abort();
    };
  }, [selectionQuery, initialData, query]);
  async function selectAll() {
    idsController.current?.abort();
    const controller = new AbortController();
    idsController.current = controller;
    const identity = ++idsRequest.current;
    setSelection({
      key: selectionQuery,
      source: initialData,
      loading: true,
      error: false,
    });
    try {
      const response = await fetch(
        "/api/inventory/products/ids?" + selectionQuery,
        { signal: controller.signal, cache: "no-store" },
      );
      if (!response.ok) throw new Error();
      const data = (await response.json()) as { ids: string[] };
      if (!controller.signal.aborted && identity === idsRequest.current) {
        setChecked(data.ids);
        setSelection(null);
      }
    } catch {
      if (!controller.signal.aborted && identity === idsRequest.current)
        setSelection({
          key: selectionQuery,
          source: initialData,
          loading: false,
          error: true,
        });
    }
  }
  const selectingAll =
    selection?.key === selectionQuery &&
    selection.source === initialData &&
    query === debouncedQuery &&
    selection.loading;
  const selectionError =
    selection?.key === selectionQuery &&
    selection.source === initialData &&
    query === debouncedQuery &&
    selection.error;
  const searching = query !== debouncedQuery;
  const listData = result.key === requestKey && !searching ? result.data : null;
  const listError = result.key === requestKey && !searching && result.error;
  const loading = !listData && !listError;
  const meta = metadata.usage === usage ? metadata.data : null;
  const busy = pending || !listData || selectingAll;
  const displayData = !listError && result.usage === usage ? result.data : null;
  const products = useMemo(() => displayData?.items ?? [], [displayData]);
  const listBody = useRef<HTMLDivElement>(null);
  const [listHeight, setListHeight] = useState(0);
  useLayoutEffect(() => {
    if (loading || listError || !listBody.current) return;
    const observer = new ResizeObserver((entries) =>
      setListHeight(Math.ceil(entries[0].contentRect.height)),
    );
    observer.observe(listBody.current);
    return () => observer.disconnect();
  }, [loading, listError]);
  const visible = products;
  const compatibilities = meta?.navigation ?? [];
  const categories = uniqueValues(meta?.categories ?? []);
  const normalized = query.trim().toLocaleLowerCase();
  const pageCount = displayData?.pageCount ?? 1;
  const currentPage = displayData?.page ?? page;
  const detailOpen = !batchMode && Boolean(selectedId && selectedSource);
  const source = selectedSource;
  const product = source ? (drafts[source.id] ?? source) : undefined;
  const deviceTypeLabel = (category: string) =>
    deviceCategories[category as Category]?.[locale === "zh" ? 1 : 0] ??
    category;
  const statusLabel = (value: ReturnType<typeof inventoryStatus>) =>
    value === "IN_STOCK"
      ? it.inventory.inStock
      : value === "LOW_STOCK"
        ? it.inventory.low
        : it.inventory.out;
  const dirty = Boolean(
    source &&
    product &&
    (JSON.stringify({
      ...product,
      stockQuantity:
        numbers.stockQuantity === undefined
          ? product.stockQuantity
          : source.stockQuantity,
      minStock:
        numbers.minStock === undefined ? product.minStock : source.minStock,
    }) !== JSON.stringify(source) ||
      Object.entries(numbers).some(
        ([key, value]) =>
          value !==
          (key === "costPrice" || key === "salePrice"
            ? decimal(source[key])
            : String(source[key as "stockQuantity" | "minStock"])),
      )),
  );
  const selectProduct = useCallback(
    (id: string) => {
      setSelectedId(id);
      if (id) {
        setDetailTrigger(document.activeElement as HTMLElement | null);
        setSelectedSource(products.find((item) => item.id === id) ?? null);

        setDetailSelection((current) => ({
          id,
          version: (current?.version ?? 0) + 1,
        }));
      } else {
        if (detailTrigger?.isConnected) focusWithoutScrolling(detailTrigger);
      }
      setDrafts({});
      setNumbers({});
      setError("");
    },
    [products, detailTrigger],
  );
  const { request, confirmation } = useDetailDraftGuard({
    dirty,
    busy: pending,
    save: () => (product ? saveProduct(product) : Promise.resolve(true)),
    discard: () => {
      setDrafts({});
      setNumbers({});
    },
  });
  useEffect(() => {
    if (!selectedId) return;
    function outside(event: PointerEvent) {
      const target = event.target;
      if (
        !(target instanceof Element) ||
        target.closest(
          "[data-inventory-product], .inventory-detail, [data-prevent-card-autosave], dialog, [role='dialog'], a, button, input, select, textarea, label, [role='option']",
        )
      )
        return;
      request(() => selectProduct(""));
    }
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [selectedId, selectProduct, request]);
  useEffect(() => {
    if (!detailOpen) return;
    function escape(event: KeyboardEvent) {
      if (
        event.key !== "Escape" ||
        event.isComposing ||
        event.defaultPrevented ||
        document.querySelector(
          "dialog[open], [role='listbox'], .business-select-menu",
        )
      )
        return;
      event.preventDefault();
      request(() => selectProduct(""));
    }
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [detailOpen, request, selectProduct]);
  function navigate(filter = emptyDeviceFilter, missing = false) {
    setDeviceFilter(filter);
    setUnassigned(missing);
    setQuery("");
    setDebouncedQuery("");
    setCategory("");
    setPage(1);
    setChecked([]);
    selectProduct("");
  }
  function updateDraft(product: ProductView, changes: Partial<ProductView>) {
    setDrafts((current) => ({
      ...current,
      [product.id]: { ...(current[product.id] ?? product), ...changes },
    }));
  }
  async function saveProduct(next: ProductView): Promise<boolean> {
    if (savingProduct.current) return false;
    savingProduct.current = true;
    setError("");
    return new Promise((resolve) =>
      startTransition(async () => {
        try {
          const input = {
            ...next,
            stockQuantity:
              numbers.stockQuantity === undefined
                ? next.stockQuantity
                : Number(numbers.stockQuantity),
            minStock:
              numbers.minStock === undefined
                ? next.minStock
                : Number(numbers.minStock),
            costPrice: numbers.costPrice ?? decimal(next.costPrice),
            salePrice: numbers.salePrice ?? decimal(next.salePrice),
          };
          const result = await updateProductAction(next.id, input);
          if (!result.ok) {
            setError(result.error);
            resolve(false);
            return;
          }
          setSelectedSource({
            ...next,
            stockQuantity: input.stockQuantity,
            minStock: input.minStock,
            costPrice: cents(input.costPrice),
            salePrice: cents(input.salePrice),
          });
          setDrafts({});
          setNumbers({});
          router.refresh();
          resolve(true);
        } catch {
          setError(it.connectionError);
          resolve(false);
        } finally {
          savingProduct.current = false;
        }
      }),
    );
  }
  function removeSelected() {
    if (busy || !checked.length || !window.confirm(it.deleteConfirm)) return;
    startTransition(async () => {
      const result = await deleteProductsAction(checked);
      if (!result.ok) return setError(result.error);
      setChecked([]);
      setBatchMode(false);
      router.refresh();
    });
  }
  function navigationButton(
    label: string,
    active: boolean,
    onClick: () => void,
    brand?: string,
    groupKey?: string,
  ) {
    return (
      <DeviceNavigationRow
        label={label}
        active={active}
        brand={brand}
        expanded={groupKey ? expanded.includes(groupKey) : undefined}
        groupId={groupKey ? navigationPanelId(groupKey) : undefined}
        onToggle={
          groupKey
            ? () =>
                setExpanded((current) =>
                  current.includes(groupKey)
                    ? current.filter((key) => key !== groupKey)
                    : [...current, groupKey],
                )
            : undefined
        }
        onSelect={() =>
          request(() => {
            if (groupKey)
              setExpanded((current) =>
                current.includes(groupKey) ? current : [...current, groupKey],
              );
            onClick();
          })
        }
      />
    );
  }
  return (
    <section className={`${inventoryStyles.main} inventory-main`}>
      <header className="page-header">
        <div>
          <div className="eyebrow">{it.workspace}</div>
          <h1>{it.inventory.title}</h1>
          <p>{it.inventory.description}</p>
        </div>
        <NewProductDialogButton
          categories={categoryOptions}
          projectCatalog={projectCatalog}
          requestOpen={request}
        />
      </header>
      <div className={sectionTabsStyles.tabs} aria-label={it.inventory.usage}>
        {(["REPAIR", "RETAIL"] as const).map((value) => (
          <Button
            key={value}
            type="button"
            variant="tertiary"
            aria-pressed={usage === value}
            onClick={() => {
              request(() => {
                setUsage(value);
                navigate();
              });
            }}
          >
            {value === "REPAIR"
              ? it.inventory.repairParts
              : it.inventory.retailProducts}
          </Button>
        ))}
      </div>
      <div className={`${inventoryStyles.metrics} inventory-metrics`}>
        <span>
          {it.inventory.productCount}
          <strong>{meta ? meta.productCount : it.loading}</strong>
        </span>
        <span>
          {it.inventory.stockTotal}
          <strong>{meta ? meta.stockTotal : it.loading}</strong>
        </span>
        <span>
          {it.inventory.stockCost}
          <strong>{meta ? money(meta.stockCost) : it.loading}</strong>
        </span>
        {history}
      </div>
      <div className={`${inventoryStyles.filters} inventory-filters`}>
        <input
          aria-label={it.inventory.search}
          placeholder={it.inventory.search}
          value={query}
          onChange={(event) => {
            const value = event.target.value;
            request(() => {
              setQuery(value);
              ++idsRequest.current;
              idsController.current?.abort();
              selectProduct("");
              setCategory("");
              setPage(1);
              setChecked([]);
            });
          }}
        />
        <SimpleSelect
          value={category}
          onChange={(value) =>
            request(() => {
              setCategory(value);
              selectProduct("");
              setPage(1);
              setChecked([]);
            })
          }
          placeholder={it.inventory.allCategories}
          ariaLabel={it.inventory.category}
          options={[
            { value: "", label: it.inventory.allCategories },
            ...categories.map((value) => ({ value, label: value })),
          ]}
        />
        <SimpleSelect
          value={status}
          onChange={(value) =>
            request(() => {
              setStatus(value as typeof status);
              selectProduct("");
              setPage(1);
              setChecked([]);
            })
          }
          placeholder={it.inventory.allStatuses}
          ariaLabel={it.inventory.status}
          options={[
            { value: "", label: it.inventory.allStatuses },
            { value: "IN_STOCK", label: it.inventory.inStock },
            { value: "LOW_STOCK", label: it.inventory.low },
            { value: "OUT_OF_STOCK", label: it.inventory.out },
          ]}
        />
        <div
          className={`${batchControlsStyles.toolbar} inventory-batch-controls`}
        >
          <BatchControls
            active={batchMode}
            pending={busy}
            selectedCount={checked.length}
            hasItems={Boolean(listData?.total)}
            manageLabel={it.batchManage}
            selectedLabel={it.inventory.selectedCount.replace(
              "{count}",
              String(checked.length),
            )}
            selectAllLabel={it.selectAll}
            deleteLabel={it.inventory.deleteBatch}
            finishLabel={it.inventory.finishBatch}
            onStart={() =>
              request(() => {
                setBatchMode(true);
                selectProduct("");
                setChecked([]);
              })
            }
            onSelectAll={selectAll}
            onDelete={removeSelected}
            onFinish={() => {
              ++idsRequest.current;
              idsController.current?.abort();
              setSelection(null);
              setBatchMode(false);
              setChecked([]);
            }}
          />
        </div>
      </div>
      {error && !detailOpen && (
        <p className="message error" role="alert">
          {error}
        </p>
      )}
      {metadata.usage === usage && metadata.error && (
        <p className="message error" role="alert">
          {it.connectionError}{" "}
          <Button
            type="button"
            variant="ghost"
            onClick={() => setMetadataRetry((value) => value + 1)}
          >
            {it.retry}
          </Button>
        </p>
      )}
      {selectionError && (
        <p className="message error" role="alert">
          {it.connectionError}{" "}
          <Button type="button" variant="ghost" onClick={selectAll}>
            {it.retry}
          </Button>
        </p>
      )}
      {selectingAll && <p role="status">{it.loading}</p>}
      <div className={inventoryStyles.workspace}>
        <nav
          className={navigationStyles.navigation}
          aria-label={it.inventory.deviceNavigation}
        >
          {navigationButton(
            usage === "REPAIR"
              ? it.inventory.allParts
              : it.inventory.allCategories,
            !deviceFilter.brand && !unassigned && !category,
            () => navigate(),
          )}
          {usage === "REPAIR" ? (
            <>
              {uniqueValues(compatibilities.map((entry) => entry.brand)).map(
                (brand) => (
                  <div key={brand}>
                    {navigationButton(
                      brand,
                      deviceFilter.brand === brand && !deviceFilter.category,
                      () => navigate({ ...emptyDeviceFilter, brand }),
                      brand,
                      pricePath(brand),
                    )}
                    <div
                      className={navigationStyles.level}
                      id={navigationPanelId(pricePath(brand))}
                      hidden={!expanded.includes(pricePath(brand))}
                    >
                      {uniqueValues(
                        compatibilities
                          .filter((entry) => entry.brand === brand)
                          .map((entry) => entry.category),
                      ).map((category) => (
                        <div key={category}>
                          {navigationButton(
                            deviceTypeLabel(category),
                            deviceFilter.category === category &&
                              !deviceFilter.model,
                            () =>
                              navigate({
                                ...emptyDeviceFilter,
                                brand,
                                category,
                              }),
                            undefined,
                            pricePath(brand, category),
                          )}
                          <div
                            className={navigationStyles.level}
                            id={navigationPanelId(pricePath(brand, category))}
                            hidden={
                              !expanded.includes(pricePath(brand, category))
                            }
                          >
                            {uniqueValues(
                              compatibilities
                                .filter(
                                  (entry) =>
                                    entry.brand === brand &&
                                    entry.category === category,
                                )
                                .map((entry) => entry.model),
                            ).map((model) => (
                              <div key={model}>
                                {navigationButton(
                                  model,
                                  deviceFilter.model === model,
                                  () => navigate({ brand, category, model }),
                                )}
                              </div>
                            ))}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ),
              )}
              {navigationButton(it.inventory.unassigned, unassigned, () =>
                navigate(emptyDeviceFilter, true),
              )}
            </>
          ) : (
            categories.map((value) => (
              <div key={value}>
                {navigationButton(value, category === value, () => {
                  navigate();
                  setCategory(value);
                })}
              </div>
            ))
          )}
        </nav>
        <div
          className={`${inventoryStyles.content}${detailOpen ? ` ${inventoryStyles.contentOpen}` : ""}`}
          data-inventory-content
        >
          <div
            className={inventoryStyles.productList}
            data-inventory-list
            aria-busy={loading}
          >
            <p className={inventoryStyles.breadcrumb}>
              {normalized
                ? it.inventory.searchResults
                : [
                    usage === "REPAIR"
                      ? it.inventory.repairParts
                      : it.inventory.retailProducts,
                    unassigned ? it.inventory.unassigned : deviceFilter.brand,
                    deviceTypeLabel(deviceFilter.category),
                    deviceFilter.model,
                  ]
                    .filter(Boolean)
                    .join(" / ")}
            </p>
            {loading && (
              <p className={inventoryStyles.loadingIndicator} role="status">
                {it.loading}
              </p>
            )}
            <div
              ref={listBody}
              style={{
                minHeight: loading || listError ? listHeight : undefined,
              }}
            >
              {listError ? (
                <p className="message error" role="alert">
                  {it.connectionError}{" "}
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => setRetry((value) => value + 1)}
                  >
                    {it.retry}
                  </Button>
                </p>
              ) : displayData?.total ? (
                <div inert={loading}>
                  <table className={`${inventoryStyles.table} inventory-table`}>
                    <thead>
                      <tr>
                        {batchMode && (
                          <th className="inventory-selection">
                            <input
                              type="checkbox"
                              aria-label={it.selectAll}
                              checked={visible.every((product) =>
                                checked.includes(product.id),
                              )}
                              onChange={(event) =>
                                setChecked(
                                  event.target.checked
                                    ? [
                                        ...new Set([
                                          ...checked,
                                          ...visible.map(
                                            (product) => product.id,
                                          ),
                                        ]),
                                      ]
                                    : checked.filter(
                                        (id) =>
                                          !visible.some(
                                            (product) => product.id === id,
                                          ),
                                      ),
                                )
                              }
                            />
                          </th>
                        )}
                        <th>{it.inventory.product}</th>
                        <th className="inventory-quantity-cell">
                          {it.availableStock}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {visible.map((source) => {
                        const row = drafts[source.id] ?? source;
                        const rowStatus = row.unlimitedStock
                          ? "IN_STOCK"
                          : inventoryStatus(row.stockQuantity, row.minStock);
                        return (
                          <tr
                            key={row.id}
                            data-inventory-product={row.id}
                            className={`business-list-row${selectedId === row.id ? " order-row-active" : ""}`}
                          >
                            {batchMode && (
                              <td className="inventory-selection">
                                <input
                                  type="checkbox"
                                  aria-label={`${it.selectOption} ${row.name}`}
                                  checked={checked.includes(row.id)}
                                  onChange={(event) =>
                                    setChecked(
                                      event.target.checked
                                        ? [...checked, row.id]
                                        : checked.filter((id) => id !== row.id),
                                    )
                                  }
                                />
                              </td>
                            )}
                            <td>
                              <button
                                type="button"
                                className={`${inventoryStyles.productButton} ${inventoryStyles.stockStatusCell}`}
                                aria-pressed={selectedId === row.id}
                                onClick={() =>
                                  request(() =>
                                    selectProduct(
                                      selectedId === row.id ? "" : row.id,
                                    ),
                                  )
                                }
                              >
                                <span
                                  className={`stock-badge stock-${rowStatus.toLowerCase()}`}
                                >
                                  {statusLabel(rowStatus)}
                                </span>
                                <span
                                  className={inventoryStyles.productSummary}
                                >
                                  <ProductName
                                    name={row.name}
                                    favorite={row.favorite}
                                  />
                                  <small>{row.category}</small>
                                </span>
                              </button>
                            </td>
                            <td className="inventory-quantity-cell">
                              {row.unlimitedStock
                                ? "∞"
                                : Math.max(
                                    0,
                                    row.stockQuantity - row.reservedQuantity,
                                  )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                  <nav
                    className={inventoryStyles.pagination}
                    aria-label={it.inventory.pagination}
                  >
                    <span>
                      {it.inventory.pageOf
                        .replace("{current}", String(currentPage))
                        .replace("{total}", String(pageCount))
                        .replace("{count}", String(displayData?.total ?? 0))}
                    </span>
                    <div>
                      <Button
                        type="button"
                        variant="ghost"
                        disabled={busy || currentPage === 1}
                        onClick={() =>
                          request(() => {
                            setPage(currentPage - 1);
                            selectProduct("");
                          })
                        }
                      >
                        {it.previousPage}
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        disabled={busy || currentPage === pageCount}
                        onClick={() =>
                          request(() => {
                            setPage(currentPage + 1);
                            selectProduct("");
                          })
                        }
                      >
                        {it.nextPage}
                      </Button>
                    </div>
                  </nav>
                </div>
              ) : loading ? (
                <div />
              ) : (
                <p
                  className={`${emptyStateStyles.inventoryEmpty} inventory-empty`}
                >
                  {it.inventory.noProducts}
                </p>
              )}
            </div>
          </div>
          <div
            className={inventoryStyles.detailSlot}
            inert={!detailOpen}
            aria-hidden={!detailOpen}
          >
            {product && (
              <form
                key={`${product.id}:${detailSelection?.version}`}
                className={`${inventoryStyles.detail} panel inventory-detail`}
                aria-label={it.inventory.productDetails}
                aria-busy={pending}
                onKeyDown={(event) => {
                  if (
                    event.key === "Enter" &&
                    event.target instanceof HTMLInputElement &&
                    !event.nativeEvent.isComposing
                  ) {
                    event.preventDefault();
                  }
                }}
                onSubmit={(event) => {
                  event.preventDefault();
                  void saveProduct(product);
                }}
              >
                <div className={inventoryStyles.detailHeading}>
                  <h3>{it.inventory.productDetails}</h3>
                  <DialogCloseButton
                    label={it.close}
                    disabled={pending}
                    onClick={() => request(() => selectProduct(""))}
                  />
                </div>
                {listData &&
                  !visible.some((item) => item.id === product.id) && (
                    <p role="status">{it.detailOutsideResults}</p>
                  )}
                {error && (
                  <p role="alert" className="message error">
                    {error}
                  </p>
                )}
                <fieldset disabled={pending}>
                  <div
                    className={`${inventoryStyles.nameEdit} inventory-name-edit`}
                  >
                    <button
                      type="button"
                      aria-label={it.inventory.favorite}
                      aria-pressed={product.favorite}
                      className={`${inventoryStyles.favoriteToggle} favorite-toggle`}
                      onClick={() =>
                        updateDraft(product, { favorite: !product.favorite })
                      }
                    >
                      <Star
                        size={16}
                        fill={product.favorite ? "currentColor" : "none"}
                      />
                    </button>
                    <input
                      aria-label={it.inventory.product}
                      value={product.name}
                      required
                      onChange={(event) =>
                        updateDraft(product, { name: event.target.value })
                      }
                    />
                  </div>
                  <div className={inventoryStyles.stockSummary}>
                    <span>
                      {it.inventory.currentStock}
                      <strong>
                        {product.unlimitedStock ? "∞" : product.stockQuantity}
                      </strong>
                    </span>
                    <span>
                      {it.reservedStock}
                      <strong>
                        {product.unlimitedStock
                          ? "—"
                          : product.reservedQuantity}
                      </strong>
                    </span>
                    <span>
                      {it.availableStock}
                      <strong>
                        {product.unlimitedStock
                          ? "∞"
                          : Math.max(
                              0,
                              product.stockQuantity - product.reservedQuantity,
                            )}
                      </strong>
                    </span>
                  </div>
                  <fieldset disabled={pending}>
                    <div className={inventoryStyles.detailField}>
                      <span>{it.inventory.currentStock}</span>
                      <div className={inventoryStyles.stockControls}>
                        {!product.unlimitedStock && (
                          <StockEditor
                            value={product.stockQuantity}
                            label={it.inventory.currentStock}
                            name="stockQuantity"
                            rawValue={
                              numbers.stockQuantity ??
                              String(product.stockQuantity)
                            }
                            onValueChange={(value) =>
                              setNumbers((current) => ({
                                ...current,
                                stockQuantity: value,
                              }))
                            }
                            onSave={(value) =>
                              updateDraft(product, { stockQuantity: value })
                            }
                          />
                        )}
                        {product.usage === "RETAIL" && (
                          <button
                            type="button"
                            className={inventoryStyles.unlimitedStockToggle}
                            aria-pressed={product.unlimitedStock}
                            aria-label={it.inventory.unlimitedStock}
                            title={it.inventory.unlimitedStock}
                            onClick={() =>
                              updateDraft(product, {
                                unlimitedStock: !product.unlimitedStock,
                              })
                            }
                          >
                            <span aria-hidden="true">∞</span>
                          </button>
                        )}
                      </div>
                    </div>
                    {!product.unlimitedStock && (
                      <div className={inventoryStyles.detailField}>
                        <span>{it.inventory.minimumStock}</span>
                        <StockEditor
                          value={product.minStock}
                          label={it.inventory.minimumStock}
                          name="minStock"
                          rawValue={
                            numbers.minStock ?? String(product.minStock)
                          }
                          onValueChange={(value) =>
                            setNumbers((current) => ({
                              ...current,
                              minStock: value,
                            }))
                          }
                          onSave={(value) =>
                            updateDraft(product, { minStock: value })
                          }
                        />
                      </div>
                    )}
                    <label className={inventoryStyles.detailField}>
                      {it.inventory.costPrice}
                      <input
                        className={inventoryStyles.priceInput}
                        inputMode="decimal"
                        name="costPrice"
                        value={numbers.costPrice ?? decimal(product.costPrice)}
                        onChange={(event) => {
                          const value = event.target.value;
                          setNumbers((current) => ({
                            ...current,
                            costPrice: value,
                          }));
                        }}
                      />
                    </label>
                    {product.usage === "RETAIL" && (
                      <label className={inventoryStyles.detailField}>
                        {it.inventory.salePrice}
                        <input
                          className={inventoryStyles.priceInput}
                          inputMode="decimal"
                          name="salePrice"
                          value={
                            numbers.salePrice ?? decimal(product.salePrice)
                          }
                          onChange={(event) => {
                            const value = event.target.value;
                            setNumbers((current) => ({
                              ...current,
                              salePrice: value,
                            }));
                          }}
                        />
                      </label>
                    )}
                    <div className={inventoryStyles.detailSelect}>
                      <span>{it.inventory.category}</span>
                      <SimpleSelect
                        value={product.category}
                        onChange={(category) =>
                          updateDraft(product, { category })
                        }
                        options={[
                          ...new Set([
                            product.category,
                            ...presetCategories,
                            ...categoryOptions.map((item) => item.name),
                          ]),
                        ].map((item) => ({ value: item, label: item }))}
                        placeholder={it.selectOption}
                        ariaLabel={it.inventory.category}
                      />
                    </div>
                    <div className={inventoryStyles.detailSelect}>
                      <span>{it.inventory.usage}</span>
                      <SimpleSelect
                        value={product.usage}
                        onChange={(value) => {
                          const usage = value as ProductView["usage"];
                          updateDraft(product, {
                            usage,
                            ...(usage === "REPAIR"
                              ? { unlimitedStock: false }
                              : {}),
                          });
                        }}
                        placeholder={it.selectOption}
                        ariaLabel={it.inventory.usage}
                        options={[
                          { value: "RETAIL", label: it.inventory.retail },
                          { value: "REPAIR", label: it.inventory.repair },
                        ]}
                      />
                    </div>
                  </fieldset>
                  <div className={inventoryStyles.detailSelect}>
                    <span>{it.inventory.compatibleDevices}</span>
                    {uniqueValues(
                      product.compatibilities.map((entry) =>
                        [
                          entry.brand,
                          deviceTypeLabel(entry.category),
                          entry.model || it.inventory.allModels,
                        ]
                          .filter(Boolean)
                          .join(" / "),
                      ),
                    ).map((path) => (
                      <small key={path}>{path}</small>
                    ))}
                    {!product.compatibilities.length && (
                      <small>{it.inventory.unassigned}</small>
                    )}
                    {product.usage === "REPAIR" && (
                      <Button
                        type="button"
                        variant="ghost"
                        className={`${inventoryStyles.compatibilityEdit} inventory-compatible-edit`}
                        disabled={pending}
                        onClick={() =>
                          request(() => setCompatibilityEditor(product.id))
                        }
                      >
                        {it.inventory.editCompatibleDevices}
                        <Pencil size={15} aria-hidden="true" />
                      </Button>
                    )}
                  </div>
                </fieldset>
                <div className={inventoryStyles.detailActions}>
                  <Button
                    type="button"
                    variant="cancel"
                    disabled={pending}
                    onClick={() => selectProduct("")}
                  >
                    {it.cancel}
                  </Button>
                  <Button type="submit" disabled={pending || !dirty}>
                    {pending ? it.saving : it.inventory.saveProduct}
                  </Button>
                </div>
              </form>
            )}
          </div>
        </div>
      </div>
      {confirmation}
      {compatibilityEditor && product && (
        <ProductCompatibilityDialog
          product={product}
          options={projectCatalog}
          catalogDeletions={catalogDeletions}
          onClose={() => setCompatibilityEditor("")}
          onSave={async (compatibilities) => {
            const saved = await saveProduct({ ...product, compatibilities });
            if (saved) setCompatibilityEditor("");
            return saved;
          }}
        />
      )}
    </section>
  );
}
