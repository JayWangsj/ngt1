"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { ChevronRight, Trash2 } from "lucide-react";
import { deleteRetailSaleAction } from "@/app/actions";
import { DatePicker } from "./business-select";
import { useLanguage, useMessages } from "./language";
import { money } from "@/lib/domain";
import type {
  RetailHistoryPage,
  SaleHistoryRow,
  SaleSummaryRow,
} from "@/lib/retail-history";
import inventoryStyles from "./inventory.module.css";
import { RecordIcon } from "./ui/record-icon";
import { DialogBody, DialogFooter, FormDialog } from "./forms";
import { Button } from "./ui/button";
import dialogStyles from "./ui/dialog.module.css";
import retailSalesHistoryStyles from "./retail-sales-history.module.css";
import monthPeriodPickerStyles from "./month-period-picker.module.css";
import emptyStateStyles from "./ui/empty-state.module.css";

export type { SaleHistoryRow } from "@/lib/retail-history";

export function RetailSalesHistory({
  period,
  page,
  onPeriodChange,
  onPageChange,
  onSelect,
}: {
  period: string;
  page: number;
  onPeriodChange: (period: string) => void;
  onPageChange: (page: number) => void;
  onSelect: (sale: SaleSummaryRow) => void;
}) {
  const it = useMessages();
  const { locale } = useLanguage();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState("");
  const [saleToDelete, setSaleToDelete] = useState<SaleSummaryRow | null>(null);
  const [result, setResult] = useState<{
    key: string;
    data: RetailHistoryPage;
  } | null>(null);
  const [loadErrorKey, setLoadErrorKey] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const requestId = useRef(0);
  const key = JSON.stringify([period, page, locale]);
  const data = result?.key === key ? result.data : null;
  const failed = loadErrorKey === key;
  const loading = !data && !failed;
  const sales = data?.items ?? [];
  useEffect(() => {
    const controller = new AbortController();
    const id = ++requestId.current;
    const params = new URLSearchParams({ period, page: String(page) });
    void fetch("/api/retail/sales?" + params, {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) throw new Error("retail_history_unavailable");
        const value = (await response.json()) as RetailHistoryPage;
        if (!controller.signal.aborted && requestId.current === id)
          setResult({ key, data: value });
      })
      .catch(() => {
        if (!controller.signal.aborted && requestId.current === id)
          setLoadErrorKey(key);
      });
    return () => controller.abort();
  }, [period, page, key, attempt]);
  function reload() {
    requestId.current++;
    setResult(null);
    setLoadErrorKey(null);
    setAttempt((value) => value + 1);
  }
  function remove() {
    if (!saleToDelete) return;
    setError("");
    startTransition(async () => {
      const result = await deleteRetailSaleAction(saleToDelete.id);
      if (!result.ok) return setError(result.error);
      reload();
      setSaleToDelete(null);
    });
  }
  return (
    <DialogBody
      className={`${retailSalesHistoryStyles.historyDialog} retail-history-dialog`}
    >
      <DatePicker
        className={`${monthPeriodPickerStyles.monthPeriodPicker} retail-period-picker`}
        aria-label={it.month}
        name="period"
        type="month"
        value={period}
        onChange={(event) => onPeriodChange(event.target.value)}
      />
      <section className="panel table-panel">
        {loading ? (
          <p role="status">{it.loading}</p>
        ) : failed ? (
          <div className="message error" role="alert">
            <p>{it.connectionError}</p>
            <Button type="button" variant="outline" onClick={reload}>
              {it.retry}
            </Button>
          </div>
        ) : sales.length ? (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>{it.retail.saleNumber}</th>
                  <th>{it.retail.date}</th>
                  <th className="numeric">{it.retail.quantity}</th>
                  <th>{it.retail.paymentMethod}</th>
                  <th className="numeric sale-amount-heading">
                    {it.retail.amount}
                  </th>
                  <th
                    className="sale-actions-heading"
                    aria-label={it.retail.deleteSale}
                  />
                </tr>
              </thead>
              <tbody>
                {sales.map((sale) => (
                  <tr className="business-list-row" key={sale.id}>
                    <td>
                      <button
                        className="order-link order-code-link sale-number-button"
                        onClick={() => {
                          if (data!.page !== page) onPageChange(data!.page);
                          onSelect(sale);
                        }}
                      >
                        <span>{sale.code}</span>
                        <ChevronRight size={15} aria-hidden="true" />
                      </button>
                    </td>
                    <td>{sale.date}</td>
                    <td className="numeric">{sale.itemCount}</td>
                    <td>{sale.method ? it.methods[sale.method] : "—"}</td>
                    <td className="numeric sale-amount-cell">
                      {money(sale.total)}
                    </td>
                    <td className="sale-actions-cell">
                      <RecordIcon
                        kind="delete"
                        label={`${it.retail.deleteSale} ${sale.code}`}
                        disabled={pending}
                        onClick={() => {
                          setError("");
                          setSaleToDelete(sale);
                        }}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className={`${emptyStateStyles.inventoryEmpty} inventory-empty`}>
            {it.retail.noSales}
          </p>
        )}
      </section>
      <nav
        className={inventoryStyles.pagination}
        aria-label={it.retail.salesHistory}
      >
        <span>
          {data
            ? it.retail.pageOf
                .replace("{current}", String(data.page))
                .replace("{total}", String(data.pageCount))
                .replace("{count}", String(data.total))
            : ""}
        </span>
        <div>
          <Button
            type="button"
            variant="ghost"
            disabled={pending || loading || failed || !data || data.page === 1}
            onClick={() => onPageChange(data!.page - 1)}
          >
            {it.previousPage}
          </Button>
          <Button
            type="button"
            variant="ghost"
            disabled={
              pending ||
              loading ||
              failed ||
              !data ||
              data.page === data.pageCount
            }
            onClick={() => onPageChange(data!.page + 1)}
          >
            {it.nextPage}
          </Button>
        </div>
      </nav>
      {error && !saleToDelete && (
        <p className="message error" role="alert">
          {error}
        </p>
      )}
      {saleToDelete && (
        <FormDialog
          title={it.retail.deleteSale}
          size="compact"
          onClose={() => {
            if (!pending) {
              setError("");
              setSaleToDelete(null);
            }
          }}
        >
          <DialogBody
            className={`confirm-delete-dialog ${dialogStyles.confirmDeleteBody}`}
            aria-busy={pending}
          >
            <div
              className={`confirm-delete-icon ${dialogStyles.confirmDeleteIcon}`}
              aria-hidden="true"
            >
              <Trash2 size={22} />
            </div>
            <p>{it.retail.deleteSaleConfirm}</p>
            {error && (
              <p className="message error" role="alert">
                {error}
              </p>
            )}
          </DialogBody>
          <DialogFooter>
            <Button
              type="button"
              variant="cancel"
              disabled={pending}
              onClick={() => {
                setError("");
                setSaleToDelete(null);
              }}
            >
              {it.cancel}
            </Button>
            <Button
              type="button"
              variant="danger"
              disabled={pending}
              onClick={remove}
            >
              {it.retail.deleteSale}
            </Button>
          </DialogFooter>
        </FormDialog>
      )}
    </DialogBody>
  );
}

export function RetailSaleDetail({ sale }: { sale: SaleHistoryRow }) {
  const it = useMessages();
  return (
    <DialogBody
      className={`${retailSalesHistoryStyles.saleDialog} retail-sale-dialog`}
    >
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>{it.inventory.product}</th>
              <th className="numeric">{it.retail.unitPrice}</th>
              <th className="numeric">{it.retail.quantity}</th>
              <th className="numeric">{it.retail.subtotal}</th>
            </tr>
          </thead>
          <tbody>
            {sale.items.map((item) => (
              <tr key={item.id}>
                <td>
                  <strong>{item.name}</strong>
                  <small>{item.category}</small>
                </td>
                <td className="numeric">{money(item.unitPrice)}</td>
                <td className="numeric">{item.quantity}</td>
                <td className="numeric">{money(item.subtotal)}</td>
              </tr>
            ))}
            {sale.services.map((item) => (
              <tr key={item.id}>
                <td>
                  <strong>{item.name}</strong>
                  <small>{it.quickService.title}</small>
                </td>
                <td className="numeric">{money(item.unitPrice)}</td>
                <td className="numeric">{item.quantity}</td>
                <td className="numeric">{money(item.subtotal)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <dl className="quote-summary">
        <div>
          <dt>{it.retail.subtotal}</dt>
          <dd>{money(sale.subtotal)}</dd>
        </div>
        <div>
          <dt>{it.retail.discount}</dt>
          <dd>− {money(sale.discount)}</dd>
        </div>
        <div>
          <dt>{it.retail.total}</dt>
          <dd>{money(sale.total)}</dd>
        </div>
        <div>
          <dt>{it.retail.paymentMethod}</dt>
          <dd>{sale.method ? it.methods[sale.method] : "—"}</dd>
        </div>
        <div>
          <dt>{it.retail.date}</dt>
          <dd>{sale.date}</dd>
        </div>
      </dl>
    </DialogBody>
  );
}
