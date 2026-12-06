/**
 * Seeds the complete Company Seal Custodian & Multi-Edition Stamping Workflow demo:
 *  1. 5 realistic vermilion PNG seals for 台灣智慧駕駛股份有限公司
 *  2. Multi-role assignments:
 *       - 0054 呂孟耿: admin + seal_custodian (also default company seal officer)
 *       - 0091 李盈萱: finance + seal_custodian (demonstrates Finance + Seal Custodian dual role)
 *  3. 5 end-to-end approved seal forms in 呂孟耿 (0054)'s account & workbench:
 *       - SC-202612-0901: Completed contract with BOTH v1 and v2 stamped editions & notifications
 *       - SI-202612-0902: Completed invoice application with v1 stamped edition
 *       - SC-202612-0903: Approved 2-page MOU waiting in 呂孟耿's Seal Workbench (AI pre-placed)
 *       - SG-202612-0904: Approved formal quotation waiting in 呂孟耿's Seal Workbench (AI pre-placed)
 *       - SI-202612-0905: Approved invoice application waiting in 呂孟耿's Seal Workbench (AI pre-placed)
 *
 * Usage: npx tsx scripts/seed-seal-workflow-demo.ts
 */
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { config } from 'dotenv';
import fontkit from '@pdf-lib/fontkit';
import { PDFDocument, rgb } from 'pdf-lib';

config({ path: '.env.local' });
config();

const DEMO_CASE_NUMBERS = [
  'SC-202612-0901',
  'SI-202612-0902',
  'SC-202612-0903',
  'SG-202612-0904',
  'SI-202612-0905',
] as const;

function findChineseFontPath(): string {
  const candidates = [
    '/Library/Fonts/Arial Unicode.ttf',
    '/System/Library/Fonts/STHeiti Medium.ttc',
    '/System/Library/Fonts/Supplemental/Songti.ttc',
  ];
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  throw new Error('找不到支援繁體中文之系統字型檔');
}

async function buildTwoPageContractPdf(opts: {
  docNo: string;
  title: string;
  counterparty: string;
  counterpartyRep: string;
  amountText: string;
  periodText: string;
  clauses: string[];
}): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const fontBytes = readFileSync(findChineseFontPath());
  const font = await pdf.embedFont(fontBytes, { subset: true });

  const a4W = 595.28;
  const a4H = 841.89;
  const dark = rgb(0.1, 0.14, 0.22);
  const muted = rgb(0.38, 0.43, 0.5);
  const lineGray = rgb(0.78, 0.82, 0.87);

  // Page 1: Cover & Clauses 1-3
  const p1 = pdf.addPage([a4W, a4H]);
  p1.drawText('台灣智慧駕駛股份有限公司 正式合約文件', {
    x: 56,
    y: a4H - 52,
    size: 10,
    font,
    color: muted,
  });
  p1.drawText(`文件編號：${opts.docNo}`, {
    x: a4W - 210,
    y: a4H - 52,
    size: 10,
    font,
    color: muted,
  });
  p1.drawLine({
    start: { x: 56, y: a4H - 62 },
    end: { x: a4W - 56, y: a4H - 62 },
    thickness: 1,
    color: lineGray,
  });

  p1.drawText(opts.title, {
    x: 56,
    y: a4H - 102,
    size: 18,
    font,
    color: dark,
  });

  const introLines = [
    `立契約書人：`,
    `甲方：台灣智慧駕駛股份有限公司（統一編號：50773141）`,
    `乙方：${opts.counterparty}`,
    `茲因雙方合作專案事宜，經雙方合意訂立本文件條款如下，以資共同遵守：`,
    `契約期間：${opts.periodText}　　契約總價金：${opts.amountText}`,
  ];
  let cursorY = a4H - 148;
  for (const line of introLines) {
    p1.drawText(line, { x: 56, y: cursorY, size: 11.5, font, color: dark });
    cursorY -= 24;
  }

  cursorY -= 16;
  for (const clause of opts.clauses.slice(0, 4)) {
    p1.drawText(clause, { x: 56, y: cursorY, size: 11, font, color: dark });
    cursorY -= 44;
  }

  p1.drawText('第 1 頁 / 共 2 頁（跨頁處請加蓋騎縫章）', {
    x: a4W / 2 - 90,
    y: 38,
    size: 9.5,
    font,
    color: muted,
  });

  // Page 2: Remaining Clauses + Formal Signature & Company Seal Block
  const p2 = pdf.addPage([a4W, a4H]);
  p2.drawText(`${opts.title}（續頁暨簽署用印欄）`, {
    x: 56,
    y: a4H - 52,
    size: 10,
    font,
    color: muted,
  });
  p2.drawLine({
    start: { x: 56, y: a4H - 62 },
    end: { x: a4W - 56, y: a4H - 62 },
    thickness: 1,
    color: lineGray,
  });

  let y2 = a4H - 105;
  for (const clause of opts.clauses.slice(4)) {
    p2.drawText(clause, { x: 56, y: y2, size: 11, font, color: dark });
    y2 -= 42;
  }

  // Signature block box around y = 320..120 (bottom half of page 2)
  const boxTop = 340;
  p2.drawRectangle({
    x: 56,
    y: 110,
    width: a4W - 112,
    height: boxTop - 110,
    borderColor: lineGray,
    borderWidth: 1,
  });

  p2.drawText('立契約書人簽署與公司用印欄', {
    x: 72,
    y: boxTop - 26,
    size: 12.5,
    font,
    color: dark,
  });

  // Left side: Party A (Turing Drive) -> AI will anchor onto 甲方 / 台灣智慧駕駛 / 代表人：陳維隆!
  p2.drawText('甲方：台灣智慧駕駛股份有限公司', {
    x: 72,
    y: boxTop - 62,
    size: 11.5,
    font,
    color: dark,
  });
  p2.drawText('代表人：陳維隆', {
    x: 72,
    y: boxTop - 92,
    size: 11.5,
    font,
    color: dark,
  });
  p2.drawText('統一編號：50773141', {
    x: 72,
    y: boxTop - 120,
    size: 10.5,
    font,
    color: muted,
  });
  p2.drawText('地址：新北市三重區重新路四段97號4樓', {
    x: 72,
    y: boxTop - 142,
    size: 10,
    font,
    color: muted,
  });
  p2.drawText('（甲方公司大小章用印處）', {
    x: 72,
    y: 132,
    size: 10,
    font,
    color: muted,
  });

  // Right side: Party B
  p2.drawText(`乙方：${opts.counterparty}`, {
    x: 330,
    y: boxTop - 62,
    size: 11.5,
    font,
    color: dark,
  });
  p2.drawText(`代表人：${opts.counterpartyRep}`, {
    x: 330,
    y: boxTop - 92,
    size: 11.5,
    font,
    color: dark,
  });
  p2.drawText('（乙方公司印鑑用印處）', {
    x: 330,
    y: 132,
    size: 10,
    font,
    color: muted,
  });

  p2.drawText('中華民國 115 年 12 月 04 日　　第 2 頁 / 共 2 頁', {
    x: a4W / 2 - 110,
    y: 38,
    size: 9.5,
    font,
    color: muted,
  });

  return pdf.save();
}

async function buildSinglePageQuotationOrInvoicePdf(opts: {
  docNo: string;
  heading: string;
  customerName: string;
  customerTaxId: string;
  lines: { name: string; qty: number; unitPrice: number; amount: number }[];
  untaxed: number;
  totalWithTax: number;
  isInvoice: boolean;
}): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const fontBytes = readFileSync(findChineseFontPath());
  const font = await pdf.embedFont(fontBytes, { subset: true });

  const a4W = 595.28;
  const a4H = 841.89;
  const dark = rgb(0.1, 0.14, 0.22);
  const muted = rgb(0.38, 0.43, 0.5);
  const lineGray = rgb(0.78, 0.82, 0.87);

  const page = pdf.addPage([a4W, a4H]);
  page.drawText('台灣智慧駕駛股份有限公司 TURING DRIVE INC.', {
    x: 56,
    y: a4H - 54,
    size: 12,
    font,
    color: dark,
  });
  page.drawText(`單據編號：${opts.docNo}`, {
    x: a4W - 210,
    y: a4H - 54,
    size: 10,
    font,
    color: muted,
  });
  page.drawText(opts.heading, {
    x: 56,
    y: a4H - 92,
    size: 18,
    font,
    color: dark,
  });

  page.drawText(`客戶／買受人名稱：${opts.customerName}`, {
    x: 56,
    y: a4H - 132,
    size: 11.5,
    font,
    color: dark,
  });
  page.drawText(`客戶統一編號：${opts.customerTaxId}　　開立日期：2026/12/04`, {
    x: 56,
    y: a4H - 156,
    size: 11,
    font,
    color: dark,
  });

  // Items table
  let tableY = a4H - 200;
  page.drawRectangle({
    x: 56,
    y: tableY - 24,
    width: a4W - 112,
    height: 26,
    color: rgb(0.94, 0.96, 0.98),
    borderColor: lineGray,
    borderWidth: 1,
  });
  page.drawText('項目說明', { x: 66, y: tableY - 16, size: 10.5, font, color: dark });
  page.drawText('數量', { x: 330, y: tableY - 16, size: 10.5, font, color: dark });
  page.drawText('未稅單價', { x: 390, y: tableY - 16, size: 10.5, font, color: dark });
  page.drawText('未稅小計', { x: 472, y: tableY - 16, size: 10.5, font, color: dark });

  tableY -= 24;
  for (const item of opts.lines) {
    page.drawRectangle({
      x: 56,
      y: tableY - 30,
      width: a4W - 112,
      height: 30,
      borderColor: lineGray,
      borderWidth: 0.75,
    });
    page.drawText(item.name, { x: 66, y: tableY - 19, size: 10.5, font, color: dark });
    page.drawText(String(item.qty), { x: 336, y: tableY - 19, size: 10.5, font, color: dark });
    page.drawText(`NT$ ${item.unitPrice.toLocaleString()}`, {
      x: 386,
      y: tableY - 19,
      size: 10,
      font,
      color: dark,
    });
    page.drawText(`NT$ ${item.amount.toLocaleString()}`, {
      x: 468,
      y: tableY - 19,
      size: 10,
      font,
      color: dark,
    });
    tableY -= 30;
  }

  page.drawText(`未稅合計：NT$ ${opts.untaxed.toLocaleString()}`, {
    x: 370,
    y: tableY - 32,
    size: 11.5,
    font,
    color: dark,
  });
  page.drawText(`含稅總計（5%營業稅）：NT$ ${opts.totalWithTax.toLocaleString()}`, {
    x: 320,
    y: tableY - 56,
    size: 12.5,
    font,
    color: dark,
  });

  // Stamp anchor box near bottom right
  page.drawRectangle({
    x: 310,
    y: 120,
    width: 228,
    height: 165,
    borderColor: lineGray,
    borderWidth: 1,
  });
  if (opts.isInvoice) {
    page.drawText('營業人蓋用統一發票專用章欄', {
      x: 326,
      y: 262,
      size: 11,
      font,
      color: dark,
    });
    page.drawText('統一發票專用章：台灣智慧駕駛股份有限公司', {
      x: 326,
      y: 238,
      size: 9.5,
      font,
      color: muted,
    });
  } else {
    page.drawText('報價公司：台灣智慧駕駛股份有限公司', {
      x: 322,
      y: 262,
      size: 10.5,
      font,
      color: dark,
    });
    page.drawText('代表人：陳維隆（公司印鑑簽章處）', {
      x: 322,
      y: 238,
      size: 10,
      font,
      color: muted,
    });
  }

  return pdf.save();
}

async function main() {
  const sealImgDir = path.resolve(process.cwd(), 'public/demo-seals');
  if (!existsSync(path.join(sealImgDir, 'company-big-seal.png'))) {
    execFileSync('swift', ['scripts/generate-company-seals.swift', sealImgDir], {
      stdio: 'inherit',
    });
  }

  const { getSql } = await import('@/lib/db');
  const { writeNew } = await import('@/lib/attachments/storage');
  const {
    precomputeAiSealPlacementsForTask,
  } = await import('@/lib/seal-fulfillment/ai-preplace');
  const {
    executeStampAndDeliverEdition,
  } = await import('@/lib/seal-fulfillment/service');

  const sql = getSql();

  try {
    // Lookup real employees
    const emps = await sql<
      { id: string; employee_code: string; name: string; role: string; department_id: string }[]
    >`
      select id, employee_code, name, role, department_id
      from employees
      where employee_code in ('0001', '0002', '0009', '0017', '0032', '0046', '0052', '0053', '0054', '0091')
    `;
    const byCode = new Map(emps.map((e) => [e.employee_code, e]));
    const arlen = byCode.get('0054')!; // 呂孟耿 (Your account)
    const chairman = byCode.get('0001')!; // 陳維隆 董事長
    const gm = byCode.get('0002')!; // 沈大維 總經理
    const financeHsu = byCode.get('0009')!; // 許雲茹 財會
    const financeLee = byCode.get('0091')!; // 李盈萱 財會 + 用印管理員
    const emp0017 = byCode.get('0017')!; // 阮振瑋 自動駕駛系統部
    const mgr0053 = byCode.get('0053')!; // 楊為任 自動駕駛系統部主管
    const emp0046 = byCode.get('0046')!; // 賴昭宇 車輛開發部
    const mgr0032 = byCode.get('0032')!; // 陳冠文 車輛開發部主管
    const emp0052 = byCode.get('0052')!; // 莊育俊 產品部

    if (!arlen || !chairman || !gm || !financeLee) {
      throw new Error('缺少必要員工資料（0054 / 0001 / 0002 / 0091）');
    }

    console.log('1. 設定複數權限角色（Multi-Role RBAC）與預設公司用印負責人…');
    // Ensure 0054 呂孟耿 has admin + seal_custodian, 0091 李盈萱 has finance + seal_custodian
    await sql`
      insert into employee_access_roles (employee_id, role_code)
      values
        (${arlen.id}, 'admin'),
        (${arlen.id}, 'seal_custodian'),
        (${financeLee.id}, 'finance'),
        (${financeLee.id}, 'seal_custodian')
      on conflict (employee_id, role_code) do nothing
    `;
    await sql`
      update company_profiles
         set seal_officer_employee_id = ${arlen.id},
             updated_by_employee_id = ${arlen.id},
             updated_at = now()
       where code = 'default'
    `;

    console.log('2. 匯入 5 款「台灣智慧駕駛股份有限公司」1:1 高解析透明背景印鑑…');
    const sealSpecs = [
      {
        file: 'company-big-seal.png',
        name: '公司變更登記大章',
        sealType: 'registration_seal',
        widthMm: 30,
        heightMm: 30,
        sortOrder: 1,
      },
      {
        file: 'representative-small-seal.png',
        name: '負責人小章（陳維隆）',
        sealType: 'small_seal',
        widthMm: 16,
        heightMm: 16,
        sortOrder: 2,
      },
      {
        file: 'contract-seal.png',
        name: '台灣智駕合約專用章',
        sealType: 'contract_seal',
        widthMm: 42,
        heightMm: 30,
        sortOrder: 3,
      },
      {
        file: 'invoice-seal.png',
        name: '統一發票專用章',
        sealType: 'invoice_seal',
        widthMm: 46,
        heightMm: 30,
        sortOrder: 4,
      },
      {
        file: 'perforation-seal.png',
        name: '跨頁騎縫專用章',
        sealType: 'perforation',
        widthMm: 20,
        heightMm: 38,
        sortOrder: 5,
      },
    ] as const;

    const sealIdsByType = new Map<string, { id: string; name: string; widthMm: number; heightMm: number }>();
    for (const s of sealSpecs) {
      const pngBuf = readFileSync(path.join(sealImgDir, s.file));
      const dataUrl = `data:image/png;base64,${pngBuf.toString('base64')}`;
      const existing = await sql<{ id: string }[]>`
        select id from company_seals where company_code = 'default' and seal_type = ${s.sealType} limit 1
      `;
      let sealId: string;
      if (existing[0]) {
        sealId = existing[0].id;
        await sql`
          update company_seals
             set name = ${s.name},
                 width_mm = ${s.widthMm},
                 height_mm = ${s.heightMm},
                 image_data_url = ${dataUrl},
                 active = true,
                 sort_order = ${s.sortOrder},
                 updated_at = now()
           where id = ${sealId}
        `;
      } else {
        const [ins] = await sql<{ id: string }[]>`
          insert into company_seals (
            company_code, name, seal_type, width_mm, height_mm, image_data_url, active, sort_order, created_by_employee_id
          ) values (
            'default', ${s.name}, ${s.sealType}, ${s.widthMm}, ${s.heightMm}, ${dataUrl}, true, ${s.sortOrder}, ${arlen.id}
          ) returning id
        `;
        sealId = ins!.id;
      }
      sealIdsByType.set(s.sealType, {
        id: sealId,
        name: s.name,
        widthMm: s.widthMm,
        heightMm: s.heightMm,
      });
    }

    // Clean up previous demo runs with these exact 5 case numbers so re-running is 100% clean
    const oldCases = await sql<{ id: string }[]>`
      select id from procurement_cases where case_number in ${sql(DEMO_CASE_NUMBERS)}
    `;
    if (oldCases.length > 0) {
      const caseIds = oldCases.map((c) => c.id);
      const oldSubs = await sql<{ id: string }[]>`
        select id from form_submissions where procurement_case_id in ${sql(caseIds)}
      `;
      if (oldSubs.length > 0) {
        const subIds = oldSubs.map((s) => s.id);
        await sql`delete from seal_fulfillment_tasks where form_type = 'custom' and form_id in ${sql(subIds)}`;
        await sql`delete from notifications where form_type = 'custom' and form_id in ${sql(subIds)}`;
        await sql`delete from approval_steps where form_type = 'custom' and form_id in ${sql(subIds)}`;
        await sql`delete from attachments where form_type = 'custom' and form_id in ${sql(subIds)}`;
        await sql`delete from form_submissions where id in ${sql(subIds)}`;
      }
      await sql`delete from procurement_cases where id in ${sql(caseIds)}`;
    }

    // Load published form definitions
    const defs = await sql<
      { id: string; key: string; name: string; published_version_id: string }[]
    >`
      select id, key, name, published_version_id
      from form_definitions
      where key in ('contract-seal', 'general-seal', 'invoice-seal')
    `;
    const defByKey = new Map(defs.map((d) => [d.key, d]));
    const contractDef = defByKey.get('contract-seal')!;
    const generalDef = defByKey.get('general-seal')!;
    const invoiceDef = defByKey.get('invoice-seal')!;

    // Helper to create an approved submission + attachment + seal task
    const createApprovedSealSubmission = async (params: {
      caseNumber: string;
      def: { id: string; key: string; name: string; published_version_id: string };
      applicant: { id: string; department_id: string; name: string };
      totalAmount: number | null;
      data: Record<string, unknown>;
      steps: { approverId: string; role: string; label: string; comment: string; minutesAgo: number }[];
      pdfFileName: string;
      pdfBytes: Uint8Array;
      assignedOfficerId: string;
      notifyOfficerPending: boolean;
    }) => {
      const [pCase] = await sql<{ id: string }[]>`
        insert into procurement_cases (case_number, created_by_employee_id, case_type)
        values (${params.caseNumber}, ${params.applicant.id}, 'custom')
        returning id
      `;
      const [sub] = await sql<{ id: string }[]>`
        insert into form_submissions (
          procurement_case_id, definition_id, version_id, form_number,
          applicant_employee_id, filed_by_employee_id, department_id,
          status, data, total_amount, current_step_order, submitted_at, version
        ) values (
          ${pCase!.id}, ${params.def.id}, ${params.def.published_version_id}, ${params.caseNumber},
          ${params.applicant.id}, ${params.applicant.id}, ${params.applicant.department_id},
          'approved', (${JSON.stringify(params.data)}::text)::jsonb, ${params.totalAmount}, null,
          now() - interval '4 hours', 2
        ) returning id
      `;
      const formId = sub!.id;

      for (let i = 0; i < params.steps.length; i++) {
        const st = params.steps[i]!;
        await sql`
          insert into approval_steps (
            form_type, form_id, step_order, approver_employee_id, approver_role,
            status, comment, acted_at, step_label, source_kind
          ) values (
            'custom', ${formId}, ${i + 1}, ${st.approverId}, ${st.role},
            'approved', ${st.comment},
            now() - (${st.minutesAgo} * interval '1 minute'),
            ${st.label}, 'job_role'
          )
        `;
      }

      const attId = randomUUID();
      const storageKey = `custom/${formId}/${attId}`;
      await writeNew(storageKey, params.pdfBytes);
      const sha256 = createHash('sha256').update(params.pdfBytes).digest('hex');

      await sql`
        insert into attachments (
          id, form_type, form_id, uploaded_by_employee_id,
          storage_path, file_name, mime_type, file_size_bytes, scan_status, scanned_at, sha256
        ) values (
          ${attId}, 'custom', ${formId}, ${params.applicant.id},
          ${storageKey}, ${params.pdfFileName}, 'application/pdf', ${params.pdfBytes.byteLength},
          'clean', now(), ${sha256}
        )
      `;

      const [task] = await sql<{ id: string }[]>`
        insert into seal_fulfillment_tasks (
          form_type, form_id, case_number, form_title,
          applicant_employee_id, assigned_employee_id, status
        ) values (
          'custom', ${formId}, ${params.caseNumber}, ${params.def.name},
          ${params.applicant.id}, ${params.assignedOfficerId}, 'pending_stamp'
        ) returning id
      `;
      const taskId = task!.id;

      await precomputeAiSealPlacementsForTask(taskId);

      if (params.notifyOfficerPending) {
        await sql`
          insert into notifications (
            recipient_employee_id, type, form_type, form_id, case_number, message, event_key
          ) values (
            ${params.assignedOfficerId},
            'seal_requested',
            'custom',
            ${formId},
            ${params.caseNumber},
            ${`${params.def.name} ${params.caseNumber}（申請人：${params.applicant.name}）已完成全部簽核並完成 AI 預蓋印鑑，請檢查位置後執行蓋章與寄送（/seal-workbench/${taskId}）`},
            ${`demo:seal_requested:${taskId}`}
          )
        `;
      }

      return { formId, attId, taskId };
    };

    console.log('3. 建立範例 1（SC-202612-0901）：您申請且已完成 v1 → v2 雙版次重蓋重送之技術合作契約書…');
    const demo1Pdf = await buildTwoPageContractPdf({
      docNo: 'SC-202612-0901',
      title: '自動駕駛車隊感知系統技術合作契約書',
      counterparty: '台灣世曦工程顧問股份有限公司',
      counterpartyRep: '施義芳',
      amountText: '新臺幣 3,600,000 元整（含稅）',
      periodText: '2026/12/10 至 2027/12/09',
      clauses: [
        '第一條（合作標的）：甲方提供 L4 自動駕駛多模態光達與視覺融合感知軟體模組及場域調校技術服務。',
        '第二條（交付期程）：簽約後 30 日內完成車載感知套件安裝，90 日內完成封閉與開放場域運行驗證。',
        '第三條（智慧財產權）：既有核心演算法歸屬甲方所有；專案客製介面依雙方協議共同持有。',
        '第四條（保密義務）：任一方對他方技術參數與測試數據負有五年保密義務，未經書面同意不得揭露。',
        '第五條（驗收與付款）：分三期撥付（簽約 30%、期中驗證 40%、總驗收通過 30%）。',
        '第六條（契約份數）：本契約正本壹式貳份，由甲乙雙方各執壹份為憑，跨頁處加蓋騎縫章。',
      ],
    });
    const demo1 = await createApprovedSealSubmission({
      caseNumber: 'SC-202612-0901',
      def: contractDef,
      applicant: arlen,
      totalAmount: 3600000,
      data: {
        urgency: 'normal',
        expectedCompletionDate: '2026-12-09',
        remark: '法務顧問已審閱完畢，請協助加蓋公司大小章與合約章。',
        documentType: 'contract',
        seals: ['registration_seal', 'signature', 'perforation'],
        legalReview: ['confirmed'],
        periodStart: '2026-12-10',
        periodEnd: '2027-12-09',
        totalAmount: 3600000,
        counterparty: '台灣世曦工程顧問股份有限公司',
        subject: '自動駕駛車隊感知系統技術合作契約書',
        lendSeal: false,
      },
      steps: [
        { approverId: gm.id, role: 'general_manager', label: '總經理', comment: '同意合作條件，准予用印。', minutesAgo: 185 },
        { approverId: chairman.id, role: 'chairman', label: '董事長', comment: '核准用印。', minutesAgo: 150 },
      ],
      pdfFileName: '自動駕駛車隊感知系統技術合作契約書.pdf',
      pdfBytes: demo1Pdf,
      assignedOfficerId: financeLee.id,
      notifyOfficerPending: false,
    });

    // Execute v1 stamp by 李盈萱 (0091: Finance + Seal Custodian) -> initial big + small seal without perforation
    const custodianActorLee = {
      id: financeLee.id,
      name: financeLee.name,
      role: financeLee.role,
      roles: ['finance', 'seal_custodian'],
      permissions: ['seals.execute', 'forms.read_all'],
    };
    const bigSeal = sealIdsByType.get('registration_seal')!;
    const smallSeal = sealIdsByType.get('small_seal')!;
    const contractSeal = sealIdsByType.get('contract_seal')!;
    const perfSeal = sealIdsByType.get('perforation')!;

    const v1Res = await executeStampAndDeliverEdition(custodianActorLee, {
      taskId: demo1.taskId,
      attachments: [
        {
          attachmentId: demo1.attId,
          enablePerforation: false,
          perforationSealId: null,
          placements: [
            {
              id: randomUUID(),
              sealId: bigSeal.id,
              sealName: bigSeal.name,
              sealType: 'registration_seal',
              pageIndex: 1,
              xRatio: 0.24,
              yRatio: 0.73,
              widthMm: bigSeal.widthMm,
              heightMm: bigSeal.heightMm,
            },
            {
              id: randomUUID(),
              sealId: smallSeal.id,
              sealName: smallSeal.name,
              sealType: 'small_seal',
              pageIndex: 1,
              xRatio: 0.41,
              yRatio: 0.76,
              widthMm: smallSeal.widthMm,
              heightMm: smallSeal.heightMm,
            },
          ],
        },
      ],
      recipientEmployeeIds: [arlen.id],
      note: '第 1 版初蓋：依 AI 預蓋位置壓印公司登記大章與負責人小章。',
    });
    if (!v1Res.ok) throw new Error(`Demo1 v1 failed: ${v1Res.error}`);

    // Backdate v1 by 2 hours so v1 vs v2 timestamps are clearly distinct in the UI timeline!
    await sql`
      update seal_stamped_editions
         set stamped_at = now() - interval '120 minutes'
       where id = ${v1Res.editionId}
    `;
    await sql`
      update seal_edition_deliveries
         set delivered_at = now() - interval '120 minutes'
       where edition_id = ${v1Res.editionId}
    `;

    // Execute v2 stamp by 李盈萱 -> adjusted positions + added 合約專用章 + enabled 跨頁騎縫章, sent to 呂孟耿 & 許雲茹!
    const v2Res = await executeStampAndDeliverEdition(custodianActorLee, {
      taskId: demo1.taskId,
      attachments: [
        {
          attachmentId: demo1.attId,
          enablePerforation: true,
          perforationSealId: perfSeal.id,
          placements: [
            {
              id: randomUUID(),
              sealId: bigSeal.id,
              sealName: bigSeal.name,
              sealType: 'registration_seal',
              pageIndex: 1,
              xRatio: 0.14,
              yRatio: 0.75,
              widthMm: bigSeal.widthMm,
              heightMm: bigSeal.heightMm,
            },
            {
              id: randomUUID(),
              sealId: smallSeal.id,
              sealName: smallSeal.name,
              sealType: 'small_seal',
              pageIndex: 1,
              xRatio: 0.30,
              yRatio: 0.78,
              widthMm: smallSeal.widthMm,
              heightMm: smallSeal.heightMm,
            },
            {
              id: randomUUID(),
              sealId: contractSeal.id,
              sealName: contractSeal.name,
              sealType: 'contract_seal',
              pageIndex: 1,
              xRatio: 0.16,
              yRatio: 0.63,
              widthMm: contractSeal.widthMm,
              heightMm: contractSeal.heightMm,
            },
          ],
        },
      ],
      recipientEmployeeIds: [arlen.id, financeHsu.id],
      note: '第 2 版修正重送：微調第 2 頁大小章位置避免壓字，另補蓋「台灣智駕合約專用章」與跨頁騎縫章。',
    });
    if (!v2Res.ok) throw new Error(`Demo1 v2 failed: ${v2Res.error}`);
    await sql`
      update seal_stamped_editions
         set stamped_at = now() - interval '25 minutes'
       where id = ${v2Res.editionId}
    `;
    await sql`
      update seal_edition_deliveries
         set delivered_at = now() - interval '25 minutes'
       where edition_id = ${v2Res.editionId}
    `;

    console.log('4. 建立範例 2（SI-202612-0902）：您申請且已完成蓋印寄達之三聯式發票憑證（v1）…');
    const demo2Pdf = await buildSinglePageQuotationOrInvoicePdf({
      docNo: 'SI-202612-0902',
      heading: '無人載具園區接駁系統第一期請款暨發票開立憑證',
      customerName: '宏碁智通股份有限公司',
      customerTaxId: '54657812',
      lines: [
        { name: '無人載具園區接駁系統軟體授權（第一期）', qty: 1, unitPrice: 850000, amount: 850000 },
        { name: '高精度地圖建置與場域標定工程', qty: 1, unitPrice: 350000, amount: 350000 },
      ],
      untaxed: 1200000,
      totalWithTax: 1260000,
      isInvoice: true,
    });
    const demo2 = await createApprovedSealSubmission({
      caseNumber: 'SI-202612-0902',
      def: invoiceDef,
      applicant: arlen,
      totalAmount: 1260000,
      data: {
        invoiceType: 'triplicate',
        seal: 'invoice_seal',
        customerName: '宏碁智通股份有限公司',
        customerTaxId: '54657812',
        customerAddress: '臺北市松山區復興北路369號7樓',
        customerPhone: '02-2719-5000',
        currency: 'TWD',
        lines: [
          { itemName: '無人載具園區接駁系統軟體授權（第一期）', quantity: 1, unitPrice: 850000, amount: 850000 },
          { itemName: '高精度地圖建置與場域標定工程', quantity: 1, unitPrice: 350000, amount: 350000 },
        ],
        totalWithTax: 1260000,
      },
      steps: [
        { approverId: gm.id, role: 'general_manager', label: '總經理', comment: '請款金額與里程碑相符，同意開立。', minutesAgo: 95 },
        { approverId: chairman.id, role: 'chairman', label: '董事長', comment: '核准。', minutesAgo: 70 },
      ],
      pdfFileName: '無人載具園區接駁系統第一期請款發票憑證.pdf',
      pdfBytes: demo2Pdf,
      assignedOfficerId: financeLee.id,
      notifyOfficerPending: false,
    });

    const invoiceSeal = sealIdsByType.get('invoice_seal')!;
    const demo2V1 = await executeStampAndDeliverEdition(custodianActorLee, {
      taskId: demo2.taskId,
      attachments: [
        {
          attachmentId: demo2.attId,
          enablePerforation: false,
          perforationSealId: null,
          placements: [
            {
              id: randomUUID(),
              sealId: invoiceSeal.id,
              sealName: invoiceSeal.name,
              sealType: 'invoice_seal',
              pageIndex: 0,
              xRatio: 0.57,
              yRatio: 0.74,
              widthMm: invoiceSeal.widthMm,
              heightMm: invoiceSeal.heightMm,
            },
          ],
        },
      ],
      recipientEmployeeIds: [arlen.id],
      note: '已確認右下角發票專用章欄位，完成壓印統一發票專用章並寄回申請人。',
    });
    if (!demo2V1.ok) throw new Error(`Demo2 v1 failed: ${demo2V1.error}`);

    console.log('5. 建立範例 3（SC-202612-0903）：【待您用印 #1】三關審核全過之 2 頁合作備忘錄 MOU（AI 已預蓋）…');
    const demo3Pdf = await buildTwoPageContractPdf({
      docNo: 'SC-202612-0903',
      title: '智慧園區無人巴士測試場域合作備忘錄（MOU）',
      counterparty: '南部科學園區管理局協力營運中心',
      counterpartyRep: '鄭秀絨',
      amountText: '新臺幣 0 元（無償示範運行合作備忘錄）',
      periodText: '2027/01/01 至 2027/06/30',
      clauses: [
        '第一條（合作目的）：雙方為推動智慧園區低碳接駁與自動駕駛巴士實證運行，特簽署本合作備忘錄。',
        '第二條（場域範圍）：測試路線涵蓋園區環狀主幹道共 4.2 公里及三處智慧候車亭停靠站。',
        '第三條（安全規範）：運行期間車上配置合格隨車安全員，並投保足額公共意外與第三人責任險。',
        '第四條（資料共享）：匿名化路況事件統計供雙方共同發表技術白皮書使用。',
        '第五條（效力說明）：本備忘錄旨在確立合作意向，具體商轉權利義務另以正式契約定之。',
        '第六條（簽署份數）：本備忘錄壹式貳份，經雙方代表人簽章並加蓋公司印鑑後生效。',
      ],
    });
    await createApprovedSealSubmission({
      caseNumber: 'SC-202612-0903',
      def: contractDef,
      applicant: emp0017,
      totalAmount: 0,
      data: {
        urgency: 'urgent',
        expectedCompletionDate: '2026-12-05',
        urgentReason: '園區管理局將於明日召開啟動會議，需今日完成電子用印回傳。',
        remark: '請用印管理員檢查 AI 預蓋位置，並協助確認騎縫章與合約專用章。',
        documentType: 'mou',
        seals: ['contract_seal', 'signature', 'perforation'],
        periodStart: '2027-01-01',
        periodEnd: '2027-06-30',
        totalAmount: 0,
        counterparty: '南部科學園區管理局協力營運中心',
        subject: '智慧園區無人巴士測試場域合作備忘錄（MOU）',
        mouChecks: ['purpose_only', 'no_exclusivity', 'no_penalty', 'short_term'],
        lendSeal: false,
      },
      steps: [
        { approverId: mgr0053.id, role: 'department_manager', label: '申請單位主管', comment: '測試路線已確認，同意送簽。', minutesAgo: 55 },
        { approverId: gm.id, role: 'general_manager', label: '總經理', comment: '同意簽署 MOU。', minutesAgo: 35 },
        { approverId: chairman.id, role: 'chairman', label: '董事長', comment: '核准用印，請用印負責人處理。', minutesAgo: 15 },
      ],
      pdfFileName: '智慧園區無人巴士測試場域合作備忘錄_MOU.pdf',
      pdfBytes: demo3Pdf,
      assignedOfficerId: arlen.id,
      notifyOfficerPending: true,
    });

    console.log('6. 建立範例 4（SG-202612-0904）：【待您用印 #2】三關審核全過之非合約類正式報價單（AI 已預蓋）…');
    const demo4Pdf = await buildSinglePageQuotationOrInvoicePdf({
      docNo: 'SG-202612-0904',
      heading: '2026 年度智慧路口車聯網感測設備正式報價單',
      customerName: '桃園市政府交通局智慧運輸專案辦公室',
      customerTaxId: '45002916',
      lines: [
        { name: '路側全天候毫米波與光達融合感測單元', qty: 4, unitPrice: 185000, amount: 740000 },
        { name: 'C-V2X 邊緣運算控制器與路口韌體調校', qty: 2, unitPrice: 130000, amount: 260000 },
      ],
      untaxed: 1000000,
      totalWithTax: 1050000,
      isInvoice: false,
    });
    await createApprovedSealSubmission({
      caseNumber: 'SG-202612-0904',
      def: generalDef,
      applicant: emp0046,
      totalAmount: null,
      data: {
        urgency: 'normal',
        expectedCompletionDate: '2026-12-08',
        remark: '客戶採購窗口要求報價單須加蓋公司大章與負責人小章（亦可加蓋合約專用章）。',
        documentType: 'quotation',
        seals: ['registration_seal', 'signature'],
        documentDescription: '桃園智慧路口車聯網感測設備正式報價單（含稅總額 NT$ 1,050,000），完成用印後請寄給申請人與財會留存。',
        lendSeal: false,
      },
      steps: [
        { approverId: mgr0032.id, role: 'department_manager', label: '申請單位主管', comment: '規格與毛利核對無誤。', minutesAgo: 62 },
        { approverId: gm.id, role: 'general_manager', label: '總經理', comment: '同意報價。', minutesAgo: 40 },
        { approverId: chairman.id, role: 'chairman', label: '董事長', comment: '核准用印。', minutesAgo: 12 },
      ],
      pdfFileName: '2026年度智慧路口車聯網感測設備正式報價單.pdf',
      pdfBytes: demo4Pdf,
      assignedOfficerId: arlen.id,
      notifyOfficerPending: true,
    });

    console.log('7. 建立範例 5（SI-202612-0905）：【待您用印 #3】審核全過之三聯式發票開立憑證（AI 已預蓋發票章）…');
    const demo5Pdf = await buildSinglePageQuotationOrInvoicePdf({
      docNo: 'SI-202612-0905',
      heading: '自駕小巴軟硬體年度維運服務費請款暨發票憑證',
      customerName: '中華電信股份有限公司數據通信分公司',
      customerTaxId: '96979933',
      lines: [
        { name: 'L4 自駕小巴車載系統第四季例行巡檢與 OTA 維運', qty: 1, unitPrice: 600000, amount: 600000 },
      ],
      untaxed: 600000,
      totalWithTax: 630000,
      isInvoice: true,
    });
    await createApprovedSealSubmission({
      caseNumber: 'SI-202612-0905',
      def: invoiceDef,
      applicant: emp0052,
      totalAmount: 630000,
      data: {
        invoiceType: 'triplicate',
        seal: 'invoice_seal',
        customerName: '中華電信股份有限公司數據通信分公司',
        customerTaxId: '96979933',
        customerAddress: '臺北市中正區信義路一段21號',
        customerPhone: '02-2344-3691',
        currency: 'TWD',
        lines: [
          { itemName: 'L4 自駕小巴車載系統第四季例行巡檢與 OTA 維運', quantity: 1, unitPrice: 600000, amount: 600000 },
        ],
        totalWithTax: 630000,
      },
      steps: [
        { approverId: gm.id, role: 'general_manager', label: '總經理', comment: '同意請款開票。', minutesAgo: 28 },
        { approverId: chairman.id, role: 'chairman', label: '董事長', comment: '核准。', minutesAgo: 8 },
      ],
      pdfFileName: '自駕小巴軟硬體維運服務費請款發票憑證.pdf',
      pdfBytes: demo5Pdf,
      assignedOfficerId: arlen.id,
      notifyOfficerPending: true,
    });

    console.log('\n=== 用印工作流全套情境範例建置完成！ ===');
    console.log('已為 0054 呂孟耿 帳號配置：');
    console.log('  • 複數角色：系統管理員 (admin) + 用印管理員 (seal_custodian)，並設為公司預設用印負責人');
    console.log('  • 對照複數角色：0091 李盈萱 同時具備 財會 (finance) + 用印管理員 (seal_custodian)');
    console.log('  • 5 款公司印鑑：公司變更登記大章、負責人小章、台灣智駕合約專用章、統一發票專用章、跨頁騎縫專用章');
    console.log('  • 已蓋章雙版次範例：SC-202612-0901（含 v1 初蓋 ＋ v2 調整位置加蓋合約章與騎縫章）');
    console.log('  • 已蓋章發票範例：SI-202612-0902（含 v1 統一發票專用章）');
    console.log('  • 待您親自用印並選擇寄送對象範例（3 筆）：SC-202612-0903、SG-202612-0904、SI-202612-0905');
  } finally {
    await sql.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
