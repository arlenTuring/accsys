export const INVOICE_RULES_VERSION = 'invoice-rules-2';

/**
 * ISS-008: Vertex Vision 辨識結果本質非決定性。
 * - 回歸／單元測試請傳 `forceText` 或使用 fixture，勿依賴即時 Vision。
 * - UI 明確提示「AI 辨識結果可能每次略有不同，請以人工核對為準。」
 */
export const INVOICE_VISION_NONDETERMINISTIC_HINT =
  'AI 辨識結果可能每次略有不同，請以人工核對為準。';
