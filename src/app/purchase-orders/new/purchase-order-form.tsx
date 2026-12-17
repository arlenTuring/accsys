'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { createPurchaseOrder, updatePurchaseOrder } from '@/lib/purchase-orders/actions';
import { classifyItemCategory } from '@/lib/procurement/item-category';
import { requiredQuoteCount } from '@/lib/procurement/quote-requirement';

const PAYMENT_TERMS_OPTIONS = ['預付款', '貨到付款', '月結30天', '月結45天', '月結60天', '其他'];

export function PurchaseOrderForm({
  purchaseRequestId,
  items,
  suppliers,
  mode = 'create',
  orderId,
  initialValues,
  expectedVersion,
}: {
  purchaseRequestId: string;
  items: { id: string; description: string; quantity: number; budgetCode: string }[];
  suppliers: { id: string; name: string }[];
  mode?: 'create' | 'edit';
  orderId?: string;
  initialValues?: {
    prices: Record<string, string>;
    supplierId: string;
    paymentMethod: string;
    paymentTerms: string;
    expectedDeliveryDays: string;
    quoteCount: string;
    quoteCountReason: string;
  };
  /** Version the edit started from; the server refuses stale edits. */
  expectedVersion?: number;
}) {
  const router = useRouter();
  // One key per form instance: a double submit or retry cannot create a second order.
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const [prices, setPrices] = useState<Record<string, string>>(initialValues?.prices ?? {});
  const [supplierId, setSupplierId] = useState(initialValues?.supplierId ?? suppliers[0]?.id ?? '');
  const [paymentMethod, setPaymentMethod] = useState(initialValues?.paymentMethod ?? '匯款');
  const [paymentTerms, setPaymentTerms] = useState(initialValues?.paymentTerms ?? '貨到付款');
  const [expectedDeliveryDays, setExpectedDeliveryDays] = useState(initialValues?.expectedDeliveryDays ?? '14');
  const [quoteCount, setQuoteCount] = useState(initialValues?.quoteCount ?? '1');
  const [quoteCountReason, setQuoteCountReason] = useState(initialValues?.quoteCountReason ?? '');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const total = items.reduce((sum, i) => {
    const p = Number(prices[i.id] ?? 0);
    return sum + (Number.isFinite(p) && p > 0 ? p * i.quantity : 0);
  }, 0);
  const required = requiredQuoteCount(total);

  const onSubmit = async () => {
    setError(null);
    for (let idx = 0; idx < items.length; idx += 1) {
      const item = items[idx]!;
      const rawPrice = (prices[item.id] ?? '').trim();
      const numPrice = Number(rawPrice);
      if (rawPrice !== '' && Number.isFinite(numPrice) && numPrice < 0) {
        setError(`第 ${idx + 1} 項（${item.description}）的「單價」不可為負數（目前輸入：${rawPrice}），請修改為正數`);
        return;
      }
    }
    setSubmitting(true);
    const itemsPayload = items.map((i) => ({
      purchaseOrderItemId: i.id,
      purchaseRequestItemId: i.id,
      // Decimal string as typed; the server converts it to exact cents.
      unitPrice: (prices[i.id] ?? '').trim(),
    }));
    const result =
      mode === 'edit' && orderId
        ? await updatePurchaseOrder(orderId, {
            supplierId,
            paymentMethod,
            paymentTerms,
            expectedDeliveryDays: expectedDeliveryDays === '' ? null : Number(expectedDeliveryDays),
            quoteCount: Number(quoteCount),
            quoteCountReason: quoteCountReason.trim() === '' ? null : quoteCountReason,
            items: itemsPayload.map((i) => ({ purchaseOrderItemId: i.purchaseOrderItemId, unitPrice: i.unitPrice })),
            expectedVersion: expectedVersion ?? 0,
          })
        : await createPurchaseOrder({
            purchaseRequestId,
            supplierId,
            paymentMethod,
            paymentTerms,
            expectedDeliveryDays: expectedDeliveryDays === '' ? null : Number(expectedDeliveryDays),
            quoteCount: Number(quoteCount),
            quoteCountReason: quoteCountReason.trim() === '' ? null : quoteCountReason,
            items: itemsPayload.map((i) => ({ purchaseRequestItemId: i.purchaseRequestItemId, unitPrice: i.unitPrice })),
            idempotencyKey,
          });
    setSubmitting(false);
    if (result.ok) {
      router.push(
        mode === 'edit' && orderId
          ? `/purchase-orders/${orderId}`
          : `/purchase-orders/${(result as unknown as { orderId: string }).orderId}`
      );
    } else {
      setError(result.error);
    }
  };

  return (
    <div className="space-y-4">
      <label className="block text-sm">
        預計採購廠商：
        <select
          value={supplierId}
          onChange={(e) => setSupplierId(e.target.value)}
          className="ml-2 rounded border px-2 py-1"
        >
          {suppliers.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      </label>
      <label className="block text-sm">
        付款方式：
        <input
          value={paymentMethod}
          onChange={(e) => setPaymentMethod(e.target.value)}
          className="ml-2 rounded border px-2 py-1"
        />
      </label>
      <label className="block text-sm">
        付款條件：
        <select
          value={paymentTerms}
          onChange={(e) => setPaymentTerms(e.target.value)}
          className="ml-2 rounded border px-2 py-1"
        >
          {PAYMENT_TERMS_OPTIONS.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>
      </label>
      <label className="block text-sm">
        預計交貨天數：
        <input
          type="number"
          min="1"
          value={expectedDeliveryDays}
          onKeyDown={(e) => {
            if (e.key === '-' || e.key === '－' || e.key === 'e' || e.key === 'E') e.preventDefault();
          }}
          onChange={(e) => setExpectedDeliveryDays(e.target.value.replace(/[-－]/g, ''))}
          className="ml-2 w-24 rounded border px-2 py-1"
        />
      </label>

      {items.map((item) => {
        const unitPrice = Number(prices[item.id] ?? 0) || 0;
        const untaxedAmount = unitPrice > 0 ? unitPrice * item.quantity : 0;
        const category = classifyItemCategory({ untaxedAmount, soldWithVehicle: false });
        return (
          <div key={item.id} className="space-y-1 rounded border p-3">
            <p className="text-sm">
              {item.budgetCode}｜{item.description}｜數量 {item.quantity}
            </p>
            <input
              type="number"
              min="0"
              value={prices[item.id] ?? ''}
              onKeyDown={(e) => {
                if (e.key === '-' || e.key === '－' || e.key === 'e' || e.key === 'E') e.preventDefault();
              }}
              onChange={(e) =>
                setPrices((prev) => ({ ...prev, [item.id]: e.target.value.replace(/[-－]/g, '') }))
              }
              placeholder="單價"
              className="w-32 rounded border px-2 py-1"
            />
            {category === '設備' && untaxedAmount > 0 && (
              <p className="text-xs text-amber-600">
                提醒：未稅金額達 80,000 以上、且非隨車出售者，項目應選「設備」。
              </p>
            )}
          </div>
        );
      })}

      <label className="block text-sm">
        報價單家數：
        <input
          type="number"
          min="0"
          value={quoteCount}
          onKeyDown={(e) => {
            if (e.key === '-' || e.key === '－' || e.key === 'e' || e.key === 'E') e.preventDefault();
          }}
          onChange={(e) => setQuoteCount(e.target.value.replace(/[-－]/g, ''))}
          className="ml-2 w-20 rounded border px-2 py-1"
        />
        <span className="ml-2 text-xs text-td-muted">
          依採購金額 NT$ {total.toLocaleString()}，門檻為 {required} 家
        </span>
      </label>
      {Number(quoteCount) < required && (
        <label className="block text-sm">
          未檢附其他報價單原因：
          <input
            value={quoteCountReason}
            onChange={(e) => setQuoteCountReason(e.target.value)}
            className="ml-2 w-full rounded border px-2 py-1"
          />
        </label>
      )}

      <p className="text-right font-semibold">總計：NT$ {total.toLocaleString()}</p>

      {error && <p className="rounded bg-red-50 p-2 text-sm text-red-700">{error}</p>}

      <button
        type="button"
        onClick={onSubmit}
        disabled={submitting}
        className="rounded bg-td-blue px-4 py-2 text-white hover:bg-td-blue-hover disabled:opacity-50"
      >
        {submitting ? '送出中…' : mode === 'edit' ? '儲存修改' : '送出簽核'}
      </button>
    </div>
  );
}
