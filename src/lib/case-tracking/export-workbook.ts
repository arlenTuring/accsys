import ExcelJS from 'exceljs';
import { STATUS_LABELS } from '@/app/components/form-labels';
import type { CompanyApprovalTrackingItem } from '@/lib/case-tracking/all-documents';

const COLUMNS: Array<{
  header: string;
  width: number;
  value: (d: CompanyApprovalTrackingItem) => string | number | null;
}> = [
  { header: '單號', width: 18, value: (d) => d.caseNumber },
  { header: '單據大類', width: 16, value: (d) => d.categoryLabel },
  { header: '表單種類', width: 24, value: (d) => d.formLabel },
  { header: '摘要事由', width: 50, value: (d) => d.summary },
  { header: '採購案號', width: 16, value: (d) => d.procurementCaseNumber },
  { header: '申請部門', width: 18, value: (d) => d.departmentName },
  { header: '申請人', width: 12, value: (d) => d.applicantName },
  { header: '狀態', width: 16, value: (d) => STATUS_LABELS[d.status] ?? d.status },
  { header: '簽核進度', width: 10, value: (d) => (d.progress?.total ? `${d.progress.done}/${d.progress.total}` : null) },
  { header: '目前關卡', width: 18, value: (d) => d.currentNodeLabel },
  { header: '待簽人員', width: 18, value: (d) => d.pendingApproverNames.join('、') },
  { header: '退回原因', width: 30, value: (d) => d.returnReason },
  { header: '幣別', width: 8, value: (d) => (d.totalAmount ? (d.currency ?? 'TWD') : null) },
  { header: '金額', width: 14, value: (d) => d.totalAmount || null },
  { header: '申請日期', width: 12, value: (d) => d.dateIso },
];

/** One row per document of 簽核追蹤, with the list's own columns; attachments are left out. */
export async function buildCaseTrackingWorkbook(items: CompanyApprovalTrackingItem[]): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('簽核追蹤', { views: [{ state: 'frozen', ySplit: 1 }] });
  sheet.columns = COLUMNS.map(({ header, width }) => ({ header, width }));
  sheet.getRow(1).font = { bold: true };
  sheet.getColumn(COLUMNS.findIndex((c) => c.header === '金額') + 1).numFmt = '#,##0';
  for (const item of items) sheet.addRow(COLUMNS.map((c) => c.value(item) || null));
  sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: COLUMNS.length } };
  return Buffer.from(await workbook.xlsx.writeBuffer());
}
