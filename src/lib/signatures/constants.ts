export const COMPANY_SEAL_TYPE_PRESETS = [
  {
    code: 'registration_seal',
    label: '工商登記章（公司大章）',
    defaultName: '公司大章',
    widthMm: 30,
    heightMm: 30,
  },
  {
    code: 'small_seal',
    label: '負責人小章',
    defaultName: '負責人小章',
    widthMm: 18,
    heightMm: 18,
  },
  {
    code: 'contract_seal',
    label: '合約專用章',
    defaultName: '合約專用章',
    widthMm: 30,
    heightMm: 30,
  },
  {
    code: 'invoice_seal',
    label: '統一發票專用章',
    defaultName: '統一發票專用章',
    widthMm: 45,
    heightMm: 30,
  },
  {
    code: 'bank_seal',
    label: '銀行印鑑章',
    defaultName: '銀行印鑑章',
    widthMm: 27,
    heightMm: 27,
  },
  {
    code: 'customs_seal',
    label: '進出口報關專用章',
    defaultName: '進出口報關專用章',
    widthMm: 40,
    heightMm: 30,
  },
  {
    code: 'perforation',
    label: '騎縫章',
    defaultName: '騎縫章',
    widthMm: 30,
    heightMm: 30,
  },
  {
    code: 'other',
    label: '其他專用章',
    defaultName: '公司專用章',
    widthMm: 30,
    heightMm: 30,
  },
] as const;

export type CompanySealTypeCode = (typeof COMPANY_SEAL_TYPE_PRESETS)[number]['code'];

export const COMPANY_SEAL_TYPE_MAP: Record<
  CompanySealTypeCode,
  (typeof COMPANY_SEAL_TYPE_PRESETS)[number]
> = Object.fromEntries(COMPANY_SEAL_TYPE_PRESETS.map((p) => [p.code, p])) as Record<
  CompanySealTypeCode,
  (typeof COMPANY_SEAL_TYPE_PRESETS)[number]
>;

/** Physical print box for personal handwritten signatures on A4 paper (mm). */
export const SIGNATURE_PRINT_MAX_WIDTH_MM = 32;
export const SIGNATURE_PRINT_HEIGHT_MM = 14;
export const MM_TO_PDF_PT = 72 / 25.4; // ~2.83464567 pt per mm
