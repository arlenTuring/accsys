'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { confirmDialog } from '@/app/components/dialog';
import {
  importBudgetCodesFromExcel,
  type ImportSummary,
} from '@/lib/budget-codes/actions';

export function BudgetCodeImportForm({
  compact = false,
  onImported,
}: {
  compact?: boolean;
  onImported?: (summary: ImportSummary) => void;
} = {}) {
  const router = useRouter();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [fiscalYearForTemplate, setFiscalYearForTemplate] = useState('2027');
  const [includeHistorical, setIncludeHistorical] = useState(true);
  const [showTemplates, setShowTemplates] = useState(!compact);
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState<ImportSummary | null>(null);
  const [uploading, setUploading] = useState(false);

  const onUpload = async () => {
    const file = fileInputRef.current?.files?.[0];
    if (!file) {
      setError('請先選擇要匯入的 Excel (.xlsx) 檔案');
      return;
    }
    setError(null);
    setSummary(null);
    setUploading(true);
    const formData = new FormData();
    formData.set('file', file);
    formData.set('includeHistorical', includeHistorical ? 'true' : 'false');
    let result = await importBudgetCodesFromExcel(formData);
    if (!result.ok && result.overwrites) {
      const confirmed = await confirmDialog({
        title: '覆蓋既有的預算？',
        message: `會被覆蓋：${result.overwrites.join('、')}。繼續匯入會以這份 Excel 取代原本的金額與細項，且不會重新送簽核。`,
        confirmLabel: '覆蓋並匯入',
        tone: 'danger',
      });
      if (confirmed) {
        formData.set('overwrite', 'true');
        result = await importBudgetCodesFromExcel(formData);
      }
    }
    setUploading(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setSummary(result.summary);
    onImported?.(result.summary);
    router.refresh();
  };

  return (
    <section className="rounded-xl border border-td-border bg-white p-5 shadow-xs space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-td-line pb-3.5">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-md bg-td-blue-light px-2.5 py-0.5 text-xs font-semibold text-td-blue">
              雙軌預算＋子細項解析引擎
            </span>
            <span className="rounded-md bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-800">
              支援 2027 年度部門／專案預算表 V1 格式
            </span>
          </div>
          <h2 className="text-base font-bold text-td-blue-dark">
            📤 預算 Excel 匯入（支援雙軌現金流／部門費用＆各項費用明細）
          </h2>
          <p className="text-xs text-td-muted">
            可直接上傳《2027年度部門預算表-AD.xlsx》等正式預算表（自動解析第 3 頁「部門預算／營收.產品預算」之左表含稅現金流、右表未稅部門費用與下半部各項費用明細）。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <button
            type="button"
            onClick={() => setShowTemplates((v) => !v)}
            className="rounded-lg border border-td-border-strong bg-white px-3 py-1.5 font-semibold text-td-body hover:bg-td-subtle"
          >
            {showTemplates ? '隱藏標準範本下載 ▲' : '📥 下載標準 Excel 範本 ▼'}
          </button>
        </div>
      </div>

      {/* 雙軌編製邏輯與三方協作分工說明小卡 */}
      <div className="grid grid-cols-1 gap-3 rounded-xl border border-blue-200/80 bg-td-blue-light/30 p-3.5 text-xs md:grid-cols-3">
        <div className="rounded-lg border border-blue-200 bg-white p-3 space-y-1">
          <div className="flex items-center justify-between gap-2">
            <span className="font-bold text-td-blue-dark">
              💰 左表：預算編製現金流（含稅）
            </span>
            <span className="rounded bg-blue-100 px-1.5 py-0.5 font-mono text-xs font-bold text-td-blue-dark">
              Cols C–O
            </span>
          </div>
          <p className="text-td-muted leading-relaxed">
            以<strong>實際付款含稅金額</strong>與採購發生月份為準。自動連動《預算新增申請書》呈報總經理／董事長簽核，並寫入系統<strong>預算編號主檔</strong>作為請購單／費用單扣抵額度。
          </p>
        </div>

        <div className="rounded-lg border border-emerald-200 bg-white p-3 space-y-1">
          <div className="flex items-center justify-between gap-2">
            <span className="font-bold text-emerald-900">
              📊 右表：部門費用預算編製（未稅／權責）
            </span>
            <span className="rounded bg-emerald-100 px-1.5 py-0.5 font-mono text-xs font-bold text-emerald-800">
              Cols Q–AC
            </span>
          </div>
          <p className="text-td-muted leading-relaxed">
            應稅費用自動 <code>÷1.05</code> 轉未稅、免稅項目 <code>1:1</code>，折舊／攤提／資訊服務費由<strong>會計依權責月份認列</strong>，專門用於《預算差異分析表》與會計分類帳（GL）比對。
          </p>
        </div>

        <div className="rounded-lg border border-amber-200 bg-white p-3 space-y-1">
          <div className="flex items-center justify-between gap-2">
            <span className="font-bold text-amber-950">
              👥 下半部：各項費用明細（三方協作）
            </span>
            <span className="rounded bg-amber-100 px-1.5 py-0.5 font-mono text-xs font-bold text-amber-900">
              Rows 37–225
            </span>
          </div>
          <p className="text-td-muted leading-relaxed">
            完整匯入 24 科目子細項與預計部門人數：<strong>部門主管</strong>填在職薪資與營運採購、<strong>人資(綠底)</strong>填獎金與勞健保退休金、<strong>會計(黃底)</strong>填勞務出資與折舊攤提。
          </p>
        </div>
      </div>

      {/* 標準範本檔下載列 */}
      {showTemplates && (
        <div className="rounded-xl border border-td-border bg-td-subtle p-3.5 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-semibold text-td-body">
              下載官方標準 Excel 範本檔：
            </p>
            <label className="inline-flex items-center gap-1.5 text-xs font-medium text-td-muted">
              範本年度：
              <input
                value={fiscalYearForTemplate}
                onChange={(e) => setFiscalYearForTemplate(e.target.value)}
                className="w-20 rounded-md border border-td-border-strong bg-white px-2 py-1 text-center font-mono font-semibold text-td-ink"
                placeholder="2027"
              />
            </label>
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
            <a
              href={`/api/budget-codes/templates/department?year=${encodeURIComponent(fiscalYearForTemplate)}`}
              download
              className="inline-flex items-center gap-2 rounded-lg border border-blue-200 bg-white px-3 py-2 text-xs font-medium text-blue-700 shadow-2xs transition hover:bg-td-blue-light"
            >
              <span>📥</span>
              <span>{fiscalYearForTemplate}年度部門預算表-空白V1.xlsx</span>
            </a>
            <a
              href={`/api/budget-codes/templates/project?year=${encodeURIComponent(fiscalYearForTemplate)}`}
              download
              className="inline-flex items-center gap-2 rounded-lg border border-blue-200 bg-white px-3 py-2 text-xs font-medium text-blue-700 shadow-2xs transition hover:bg-td-blue-light"
            >
              <span>📥</span>
              <span>{fiscalYearForTemplate}年度營收.產品專案預算表-空白V1.xlsx</span>
            </a>
            <a
              href={`/api/budget-codes/templates/variance?year=${encodeURIComponent(fiscalYearForTemplate)}`}
              download
              className="inline-flex items-center gap-2 rounded-lg border border-blue-200 bg-white px-3 py-2 text-xs font-medium text-blue-700 shadow-2xs transition hover:bg-td-blue-light"
            >
              <span>📥</span>
              <span>{fiscalYearForTemplate}年度預算差異分析表-空白V1.xlsx</span>
            </a>
            <a
              href={`/api/budget-codes/templates/flat?year=${encodeURIComponent(fiscalYearForTemplate)}`}
              download
              className="inline-flex items-center gap-2 rounded-lg border border-td-border-strong bg-white px-3 py-2 text-xs font-medium text-td-body shadow-2xs transition hover:bg-td-line"
            >
              <span>📥</span>
              <span>預算編號與歷年資料批次匯入範本.xlsx</span>
            </a>
          </div>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs font-semibold text-red-700"
        >
          {error}
        </div>
      )}

      {summary && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50/80 p-4 text-xs text-emerald-950 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm font-bold text-emerald-900">
              ✓ 成功匯入／更新本年度預算編號主檔 {summary.successCount} 筆
              {summary.historicalCount
                ? `、同步匯入歷年對照資料 ${summary.historicalCount} 筆`
                : ''}
              {summary.errors.length > 0
                ? `（失敗 ${summary.errors.length} 筆）`
                : ''}
            </p>
          </div>

          {summary.sheetSummaries && summary.sheetSummaries.length > 0 && (
            <div className="grid grid-cols-1 gap-2.5">
              {summary.sheetSummaries.map((s, idx) => (
                <div
                  key={`${s.unitCode}-${idx}`}
                  className="rounded-lg border border-emerald-300/80 bg-white p-3 space-y-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded bg-td-blue px-2 py-0.5 font-mono text-xs font-bold text-white">
                        {s.fiscalYear} 年度
                      </span>
                      <span className="font-bold text-td-blue-dark">
                        {s.unitCode}｜{s.unitName}（分頁：{s.sheetName}）
                      </span>
                      {s.ownerName && (
                        <span className="rounded bg-td-line px-2 py-0.5 text-td-body">
                          負責人：{s.ownerName}
                        </span>
                      )}
                    </div>
                    <span className="text-xs font-semibold text-emerald-700">
                      已同步建立 1~12 月雙軌預算表與子細項紀錄
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-2 pt-1 sm:grid-cols-4">
                    <div className="rounded border border-td-border bg-td-subtle px-2.5 py-1.5">
                      <div className="text-td-muted">左表：預算編製現金流(含稅)</div>
                      <div className="font-mono text-sm font-bold text-td-blue-dark">
                        NT$ {s.totalCashflowAmount.toLocaleString('en-US')}
                      </div>
                    </div>
                    <div className="rounded border border-td-border bg-td-subtle px-2.5 py-1.5">
                      <div className="text-td-muted">右表：部門費用編製(未稅/權責)</div>
                      <div className="font-mono text-sm font-bold text-emerald-800">
                        NT$ {s.totalExpenseAmount.toLocaleString('en-US')}
                      </div>
                    </div>
                    <div className="rounded border border-td-border bg-td-subtle px-2.5 py-1.5">
                      <div className="text-td-muted">編列科目 / 總標準科目</div>
                      <div className="font-mono text-sm font-bold text-td-ink">
                        {s.activeSubjectsCount} / {s.totalSubjectsCount} 項
                      </div>
                    </div>
                    <div className="rounded border border-td-border bg-td-subtle px-2.5 py-1.5">
                      <div className="text-td-muted">下半部子細項明細</div>
                      <div className="font-mono text-sm font-bold text-amber-900">
                        {s.subItemsCount} 筆細項
                        {s.headcountMonths.length > 0
                          ? `（人數 ${Math.min(...s.headcountMonths)}~${Math.max(...s.headcountMonths)} 人）`
                          : ''}
                      </div>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}

          {summary.sheetErrors && summary.sheetErrors.length > 0 && (
            <ul role="alert" className="mt-1.5 list-disc pl-6 font-semibold text-red-700">
              {summary.sheetErrors.map((e) => (
                <li key={e.sheetName}>
                  分頁「{e.sheetName}」的 1~12 月雙軌預算表與子細項沒有存成功：{e.reason}
                </li>
              ))}
            </ul>
          )}

          {summary.errors.length > 0 && (
            <ul className="mt-1.5 list-disc pl-6 text-red-700">
              {summary.errors.map((e, i) => (
                <li key={i}>
                  第 {e.row} 列：{e.reason}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-dashed border-td-border-strong bg-td-subtle/60 p-3.5">
        <div className="flex flex-wrap items-center gap-3">
          <input
            ref={fileInputRef}
            type="file"
            accept=".xlsx"
            aria-label="選擇預算 Excel 檔案"
            className="text-xs file:mr-3 file:rounded-lg file:border-0 file:bg-td-blue-light file:px-3 file:py-1.5 file:text-xs file:font-semibold file:text-td-blue hover:file:bg-blue-100"
          />
          <label className="inline-flex items-center gap-1.5 text-xs text-td-body">
            <input
              type="checkbox"
              checked={includeHistorical}
              onChange={(e) => setIncludeHistorical(e.target.checked)}
            />
            同時匯入檔案內之「歷年實際執行數」作為跨年度對照資料
          </label>
        </div>

        <button
          type="button"
          onClick={onUpload}
          disabled={uploading}
          className="rounded-lg bg-td-blue px-4 py-2 text-xs font-bold text-white shadow-2xs transition hover:bg-td-blue-hover disabled:opacity-50"
        >
          {uploading ? '解析與匯入中…' : '📤 上傳並匯入預算表'}
        </button>
      </div>
    </section>
  );
}
