"use client";

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useRouter } from "next/navigation";
import { ChevronRight, Plus, X } from "lucide-react";
import { deleteRulesAction, updatePriceRuleFieldsAction } from "@/app/actions";
import { categories, type Category } from "@/lib/catalog";
import { cents, money } from "@/lib/domain";
import { groupPriceRules, pricePath } from "@/lib/options";
import { focusWithoutScrolling } from "@/lib/comfortable-scroll";
import {
  FormDialog,
  PriceBrandMark,
  PriceRuleOptions,
  RuleForm,
  type RuleView,
} from "./forms";
import { useDetailDraftGuard } from "./detail-draft-guard";
import { useLanguage, useMessages } from "./language";
import { BatchControls } from "./ui/batch-controls";
import { Button } from "./ui/button";
import styles from "./price-workspace.module.css";
import controls from "./price-list-controls.module.css";

type RepairProduct = {
  id: string;
  name: string;
  category: string;
  stockQuantity: number;
  costPrice: string;
};
type Detail = { rule: RuleView; project: string; suggested: string };
const subscribeWidth = (notify: () => void) => {
  const media = window.matchMedia("(max-width: 1200px)");
  media.addEventListener("change", notify);
  return () => media.removeEventListener("change", notify);
};

export function PriceList({
  rules,
  repairProducts,
}: {
  rules: RuleView[];
  repairProducts: RepairProduct[];
}) {
  const it = useMessages();
  const { locale } = useLanguage();
  const router = useRouter();
  const [path, setPath] = useState<string[]>([]);
  const [expanded, setExpanded] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [detail, setDetail] = useState<Detail | null>(null);
  const [modal, setModal] = useState<
    { kind: "create"; initial: Partial<RuleView> } | { kind: "edit" } | null
  >(null);
  const [batchMode, setBatchMode] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [pending, setPending] = useState(false);
  const [optionBusy, setOptionBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [target, setTarget] = useState<{
    id: string;
    previous: RuleView[];
    navigate: boolean;
  } | null>(null);
  const [trigger, setTrigger] = useState<HTMLElement | null>(null);
  const saving = useRef(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const reveal = useRef("");
  const narrow = useSyncExternalStore(
    subscribeWidth,
    () => window.matchMedia("(max-width: 1200px)").matches,
    () => false,
  );
  const groups = groupPriceRules(rules);
  const searching = Boolean(query.trim());
  const matches = groupPriceRules(rules, query).flatMap((brand) =>
    brand.categories.flatMap((category) =>
      category.models.flatMap((model) => model.rules),
    ),
  );
  const visible = searching
    ? matches
    : matches.filter(
        (rule) =>
          (!path.length ||
            rule.brand.trim().toLowerCase() === path[0].trim().toLowerCase()) &&
          (path.length < 2 || rule.category === path[1]) &&
          (path.length < 3 ||
            rule.model.trim().toLowerCase() === path[2].trim().toLowerCase()),
      );
  const visibleIds = visible.map((rule) => rule.id);
  const selectedIds = selected.filter((id) => visibleIds.includes(id));
  const busy = pending || optionBusy;
  const dirty = Boolean(
    detail &&
    (detail.project !== detail.rule.project ||
      detail.suggested !== detail.rule.suggested),
  );
  const serverRule = detail && rules.find((rule) => rule.id === detail.rule.id);
  const activeRule = detail
    ? {
        ...(serverRule || detail.rule),
        project: detail.rule.project,
        suggested: detail.rule.suggested,
      }
    : null;
  const categoryLabel = (category: string) =>
    categories[category as Category]?.[locale === "zh" ? 1 : 0] ?? category;
  const scopeLabel = searching
    ? it.inventory.searchResults
    : path
        .map((value, index) =>
          index === 1 ? categoryLabel(value) : value || it.generic,
        )
        .join(" / ") || it.priceWorkspace.all;

  function select(rule: RuleView) {
    setTrigger(document.activeElement as HTMLElement | null);
    setDetail({ rule, project: rule.project, suggested: rule.suggested });
    setError("");
    setSaved(false);
  }
  function close() {
    setDetail(null);
    setError("");
    if (trigger?.isConnected) focusWithoutScrolling(trigger);
  }
  async function save(): Promise<boolean> {
    if (!detail || saving.current) return false;
    saving.current = true;
    setPending(true);
    setError("");
    try {
      const project = detail.project.trim();
      const suggested = detail.suggested.trim();
      const result = await updatePriceRuleFieldsAction(detail.rule.id, {
        project,
        suggested,
      });
      if (!result.ok) {
        setError(result.error);
        return false;
      }
      const rule = { ...detail.rule, project, suggested };
      setDetail({ rule, project, suggested });
      setSaved(true);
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
      setDetail((current) =>
        current
          ? {
              ...current,
              project: current.rule.project,
              suggested: current.rule.suggested,
            }
          : null,
      );
    },
  });
  const detailOpen = Boolean(detail);
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element || !detailOpen) return;
    if (element.open) element.close();
    function syncModal() {
      if (!narrow || element!.matches(":modal")) return;
      // Keep an already-open option/editor dialog above the responsive drawer.
      if (
        Array.from(document.querySelectorAll("dialog:modal")).some(
          (other) => other !== element,
        )
      ) {
        element!.setAttribute("open", "");
        return;
      }
      if (element!.open) element!.close();
      element!.showModal();
    }
    if (narrow) syncModal();
    else element.setAttribute("open", "");
    function closed(event: Event) {
      if (event.target !== element) syncModal();
    }
    document.addEventListener("close", closed, true);
    return () => {
      document.removeEventListener("close", closed, true);
      element.close();
    };
  }, [detailOpen, narrow]);
  const targetRule =
    target && target.previous !== rules
      ? rules.find((rule) => rule.id === target.id)
      : null;
  if (targetRule) {
    if (target?.navigate) {
      setQuery("");
      setSelected([]);
      setPath([targetRule.brand, targetRule.category, targetRule.model]);
      setExpanded([
        pricePath(targetRule.brand),
        pricePath(targetRule.brand, targetRule.category),
      ]);
    }
    setDetail({
      rule: targetRule,
      project: targetRule.project,
      suggested: targetRule.suggested,
    });
    setTarget(null);
    setSaved(true);
  }
  useEffect(() => {
    if (!reveal.current) return;
    const element = list.current?.querySelector(
      '[data-price-rule="' + reveal.current + '"]',
    );
    if (element) {
      element.scrollIntoView({ block: "nearest" });
      reveal.current = "";
    }
  }, [rules]);
  useEffect(() => {
    if (!detailOpen || narrow) return;
    function escape(event: KeyboardEvent) {
      if (
        event.key !== "Escape" ||
        event.isComposing ||
        event.defaultPrevented ||
        document.querySelector("dialog:modal, [role='listbox']")
      )
        return;
      event.preventDefault();
      request(close);
    }
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  });
  function navigate(next: string[], expandKey?: string) {
    request(() => {
      if (expandKey)
        setExpanded((current) =>
          current.includes(expandKey) ? current : [...current, expandKey],
        );
      setPath(next);
      setQuery("");
      setSelected([]);
      close();
    });
  }
  function toggle(key: string) {
    setExpanded((current) =>
      current.includes(key)
        ? current.filter((value) => value !== key)
        : [...current, key],
    );
  }
  function updateSelection(ids: string[], checked: boolean) {
    setSelected((current) =>
      checked
        ? [...new Set([...current, ...ids])]
        : current.filter((id) => !ids.includes(id)),
    );
  }
  function navigation(
    key: string,
    label: string,
    next: string[],
    ids: string[],
    expandable = false,
    brand?: string,
  ) {
    const affected = ids.filter((id) => visibleIds.includes(id));
    const open = expanded.includes(key);
    return (
      <div className={styles.navigationRow}>
        {batchMode && (
          <GroupCheckbox
            label={`${it.selectOption} ${label}`}
            ids={affected}
            selected={selected}
            disabled={busy || !affected.length}
            onChange={updateSelection}
          />
        )}
        {expandable && (
          <button
            type="button"
            className={styles.chevron}
            aria-label={`${it.priceWorkspace.navigation}: ${label}`}
            aria-expanded={open}
            aria-controls={`price-group-${key}`}
            onClick={() => toggle(key)}
          >
            <ChevronRight
              size={15}
              style={{ transform: open ? "rotate(90deg)" : undefined }}
            />
          </button>
        )}
        <button
          type="button"
          className={`${styles.navigationButton}${!searching && pricePath(...path) === key ? ` ${styles.active}` : ""}`}
          aria-pressed={!searching && pricePath(...path) === key}
          aria-label={label}
          onClick={() => navigate(next, expandable ? key : undefined)}
        >
          {brand && <PriceBrandMark brand={brand} />}
          <span>{label}</span>
        </button>
      </div>
    );
  }
  async function remove() {
    if (!selectedIds.length || !window.confirm(it.deleteConfirm)) return;
    setPending(true);
    setError("");
    try {
      const result = await deleteRulesAction(selectedIds);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setSelected([]);
      setPath([]);
      setDetail(null);
      router.refresh();
    } catch {
      setError(it.connectionError);
    } finally {
      setPending(false);
    }
  }
  function create(initial: Partial<RuleView>) {
    request(() => {
      setSaved(false);
      setModal({ kind: "create", initial });
    });
  }
  return (
    <section className={styles.main}>
      <header className="page-header">
        <div>
          <div className="eyebrow">{it.workspace}</div>
          <h1>{it.nav.prices}</h1>
          <p>{it.priceDescription}</p>
        </div>
        <Button
          aria-label={it.newRule}
          disabled={busy}
          onClick={() => create({})}
        >
          <Plus size={18} />
          {it.newRuleAction}
        </Button>
      </header>
      <div className={`filters price-filters ${styles.filters}`}>
        <input
          type="search"
          aria-label={it.search}
          placeholder={it.priceSearch}
          value={query}
          disabled={busy}
          onChange={(event) => {
            const value = event.target.value;
            request(() => {
              setQuery(value);
              setSelected([]);
              close();
            });
          }}
        />
        <div
          className={`${controls.batchToolbar} ${batchMode ? controls.active : ""} price-batch-toolbar catalog-toolbar`}
        >
          <BatchControls
            active={batchMode}
            pending={busy}
            selectedCount={selectedIds.length}
            hasItems={visible.length > 0}
            manageLabel={it.batchManage}
            selectedLabel={it.selectedPriceItems.replace(
              "{count}",
              String(selectedIds.length),
            )}
            selectAllLabel={it.selectAll}
            showSelectAll
            deleteLabel={it.deleteSelected}
            finishLabel={it.finishBatch}
            onStart={() =>
              request(() => {
                close();
                setBatchMode(true);
                setSelected([]);
              })
            }
            onSelectAll={() => setSelected(visibleIds)}
            onDelete={remove}
            onFinish={() => {
              setBatchMode(false);
              setSelected([]);
            }}
          />
        </div>
      </div>
      {saved && (
        <p role="status" className="message success">
          {it.saved}
        </p>
      )}
      {error && !detail && (
        <p role="alert" className="message error">
          {error}
        </p>
      )}
      <div className={styles.workspace}>
        <nav
          className={styles.navigation}
          aria-label={it.priceWorkspace.navigation}
        >
          {navigation(pricePath(), it.priceWorkspace.all, [], visibleIds)}
          {groups.map((brand) => (
            <div key={brand.key}>
              {navigation(
                brand.key,
                brand.brand || it.generic,
                [brand.brand],
                brand.categories.flatMap((category) =>
                  category.models.flatMap((model) =>
                    model.rules.map((rule) => rule.id),
                  ),
                ),
                true,
                brand.brand,
              )}
              <div
                id={`price-group-${brand.key}`}
                hidden={!expanded.includes(brand.key)}
                className={styles.navigationLevel}
              >
                {brand.categories.map((category) => (
                  <div key={category.key}>
                    {navigation(
                      category.key,
                      categoryLabel(category.category),
                      [brand.brand, category.category],
                      category.models.flatMap((model) =>
                        model.rules.map((rule) => rule.id),
                      ),
                      true,
                    )}
                    <div
                      id={`price-group-${category.key}`}
                      hidden={!expanded.includes(category.key)}
                      className={styles.navigationLevel}
                    >
                      {category.models.map((model) => (
                        <div key={model.key}>
                          {navigation(
                            model.key,
                            model.model || it.generic,
                            [brand.brand, category.category, model.model],
                            model.rules.map((rule) => rule.id),
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </nav>
        <div
          className={`${styles.content}${detail ? ` ${styles.contentOpen}` : ""}`}
        >
          <div className={styles.list} ref={list}>
            <p className={styles.breadcrumb}>{scopeLabel}</p>
            <div className={styles.listHeading}>
              <h2>{it.priceWorkspace.projects}</h2>
              <span>{visible.length}</span>
            </div>
            {visible.length ? (
              <table className={`${styles.table} rule-list`}>
                <thead>
                  <tr>
                    {batchMode && (
                      <th className={styles.selection}>
                        <GroupCheckbox
                          label={it.selectAll}
                          ids={visibleIds}
                          selected={selected}
                          disabled={busy}
                          onChange={updateSelection}
                        />
                      </th>
                    )}
                    <th>{it.project}</th>
                    <th className={styles.price}>
                      {it.priceWorkspace.basePrice}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((rule) => (
                    <tr
                      key={rule.id}
                      data-price-rule={rule.id}
                      className={`price-rule-row business-list-row${detail?.rule.id === rule.id ? " order-row-active" : ""}`}
                      onClick={(event) => {
                        const button =
                          event.currentTarget.querySelector("button");
                        if (!batchMode && !busy && button)
                          request(() => {
                            button.focus({ preventScroll: true });
                            select(rule);
                          });
                      }}
                    >
                      {batchMode && (
                        <td className={styles.selection}>
                          <input
                            type="checkbox"
                            aria-label={`${it.selectOption} ${rule.project} ${rule.brand} ${rule.model}`}
                            checked={selected.includes(rule.id)}
                            disabled={busy}
                            onChange={(event) =>
                              updateSelection([rule.id], event.target.checked)
                            }
                          />
                        </td>
                      )}
                      <td>
                        <button
                          type="button"
                          className={styles.projectButton}
                          disabled={busy || batchMode}
                          aria-pressed={detail?.rule.id === rule.id}
                          onClick={(event) => {
                            event.stopPropagation();
                            request(() => select(rule));
                          }}
                        >
                          <strong>{rule.project}</strong>
                          {(searching || path.length < 3) && (
                            <small>
                              {[
                                rule.brand,
                                categoryLabel(rule.category),
                                rule.model || rule.series || it.generic,
                              ]
                                .filter(Boolean)
                                .join(" / ")}
                            </small>
                          )}
                          <small>
                            <span className="price-option-count">
                              {rule.options?.length ?? 0}
                            </span>{" "}
                            {it.partOptionCount}
                          </small>
                        </button>
                      </td>
                      <td className={styles.price}>
                        {money(cents(rule.suggested))}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="empty">{it.noPriceResults}</p>
            )}
            {!batchMode && path.length === 3 && !searching && (
              <Button
                variant="ghost"
                className={`${controls.addProject} price-add-project`}
                disabled={busy}
                onClick={() =>
                  create({ brand: path[0], category: path[1], model: path[2] })
                }
              >
                <Plus size={16} />
                {it.addProject}
              </Button>
            )}
          </div>
          {detail && activeRule && (
            <dialog
              ref={dialog}
              closedby="none"
              className={`${styles.detail} price-detail`}
              role={narrow ? "dialog" : "region"}
              aria-labelledby="price-detail-title"
              aria-modal={narrow || undefined}
              aria-busy={busy}
              onKeyDown={(event) => {
                if (
                  !narrow ||
                  event.key !== "Escape" ||
                  event.nativeEvent.isComposing ||
                  event.defaultPrevented ||
                  !event.currentTarget.contains(event.target as Node) ||
                  document.querySelector("[role='listbox']")
                )
                  return;
                event.preventDefault();
                event.stopPropagation();
                request(close);
              }}
              onCancel={(event) => {
                event.preventDefault();
                event.stopPropagation();
                if (!document.querySelector("[role='listbox']")) request(close);
              }}
            >
              <header className={styles.detailHeading}>
                <div>
                  <h2 id="price-detail-title">{it.priceWorkspace.detail}</h2>
                  <small>
                    {[
                      activeRule.brand,
                      categoryLabel(activeRule.category),
                      activeRule.model || activeRule.series || it.generic,
                    ].join(" / ")}
                  </small>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  aria-label={it.close}
                  disabled={busy}
                  onClick={() => request(close)}
                >
                  <X size={18} />
                </Button>
              </header>
              {!visibleIds.includes(activeRule.id) && (
                <p role="status">{it.detailOutsideResults}</p>
              )}
              {error && (
                <p role="alert" className="message error">
                  {error}
                </p>
              )}
              <form
                id="price-base-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (!busy && dirty) void save();
                }}
              >
                <fieldset disabled={busy} className={styles.fields}>
                  <label>
                    {it.project}
                    <input
                      aria-label={it.project}
                      value={detail.project}
                      maxLength={120}
                      required
                      onChange={(event) => {
                        const value = event.target.value;
                        setSaved(false);
                        setDetail((current) =>
                          current ? { ...current, project: value } : null,
                        );
                      }}
                    />
                  </label>
                  <label>
                    {it.priceWorkspace.basePrice} (€)
                    <input
                      aria-label={`${it.priceWorkspace.basePrice} (€)`}
                      inputMode="decimal"
                      required
                      value={detail.suggested}
                      onChange={(event) => {
                        const value = event.target.value;
                        setSaved(false);
                        setDetail((current) =>
                          current ? { ...current, suggested: value } : null,
                        );
                      }}
                    />
                  </label>
                </fieldset>
              </form>
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => request(() => setModal({ kind: "edit" }))}
              >
                {it.priceWorkspace.fullEdit}
              </Button>
              <div inert={pending} className={styles.options}>
                <PriceRuleOptions
                  key={activeRule.id}
                  rule={activeRule}
                  products={repairProducts}
                  compatibility={{
                    category: activeRule.category,
                    brand: activeRule.brand,
                    model: activeRule.model,
                    project: activeRule.project,
                  }}
                  requestAction={request}
                  onBusyChange={setOptionBusy}
                  onSaved={() => setSaved(true)}
                />
              </div>
              <div className={styles.detailActions}>
                <Button
                  type="button"
                  variant="cancel"
                  disabled={busy}
                  onClick={close}
                >
                  {it.cancel}
                </Button>
                <Button
                  type="submit"
                  form="price-base-form"
                  disabled={busy || !dirty}
                >
                  {pending ? it.saving : it.save}
                </Button>
              </div>
            </dialog>
          )}
        </div>
      </div>
      {modal && (
        <FormDialog
          title={modal.kind === "edit" ? it.editQuote : it.newRule}
          size="wide"
          onClose={() => setModal(null)}
        >
          <RuleForm
            rule={modal.kind === "edit" ? (activeRule ?? undefined) : undefined}
            initial={modal.kind === "create" ? modal.initial : undefined}
            rules={rules}
            repairProducts={repairProducts}
            onSuccess={(device, id) => {
              const navigate =
                modal.kind === "create" ||
                !activeRule ||
                device.brand !== activeRule.brand ||
                device.category !== activeRule.category ||
                device.model !== activeRule.model;
              if (navigate && (id || activeRule?.id))
                reveal.current = id || activeRule!.id;
              if (id || activeRule?.id)
                setTarget({
                  id: id || activeRule!.id,
                  previous: rules,
                  navigate,
                });
              setSaved(true);
            }}
            onOptionSaved={() => setSaved(true)}
          />
        </FormDialog>
      )}
      {confirmation}
    </section>
  );
}

function GroupCheckbox({
  label,
  ids,
  selected,
  disabled,
  onChange,
}: {
  label: string;
  ids: string[];
  selected: string[];
  disabled: boolean;
  onChange: (ids: string[], checked: boolean) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const count = ids.filter((id) => selected.includes(id)).length;
  const mixed = count > 0 && count < ids.length;
  useEffect(() => {
    if (input.current) input.current.indeterminate = mixed;
  }, [mixed]);
  return (
    <input
      ref={input}
      type="checkbox"
      aria-label={label}
      aria-checked={mixed ? "mixed" : count > 0}
      checked={ids.length > 0 && count === ids.length}
      disabled={disabled || !ids.length}
      onChange={(event) => onChange(ids, event.target.checked)}
    />
  );
}
