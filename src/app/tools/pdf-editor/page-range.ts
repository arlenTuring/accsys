export type ExportPageRangeMode = 'all' | 'from_to' | 'custom';

export type PageRangeValidationResult =
  | {
      ok: true;
      pageIndices: number[];
      pageNumbers: number[];
      displayText: string;
      fileSlug: string;
    }
  | {
      ok: false;
      error: string;
      invalidField?: 'start' | 'end' | 'custom';
    };

/**
 * Compress sorted 1-based page numbers into human-readable intervals and a safe filename slug.
 * e.g. [2, 3, 4] -> { displayText: '第 2–4 頁', fileSlug: 'p2-4' }
 *      [1, 3, 4, 7] -> { displayText: '第 1、3–4、7 頁', fileSlug: 'p1_3-4_7' }
 */
export function formatCompactPageSummary(pageNumbers: readonly number[]): {
  displayText: string;
  fileSlug: string;
} {
  if (pageNumbers.length === 0) {
    return { displayText: '無頁面', fileSlug: 'empty' };
  }

  const sorted = [...new Set(pageNumbers)].sort((a, b) => a - b);
  const segments: { start: number; end: number }[] = [];

  for (const num of sorted) {
    const last = segments[segments.length - 1];
    if (last && num === last.end + 1) {
      last.end = num;
    } else {
      segments.push({ start: num, end: num });
    }
  }

  const labelParts = segments.map((s) =>
    s.start === s.end ? `${s.start}` : `${s.start}–${s.end}`,
  );
  const slugParts = segments.map((s) =>
    s.start === s.end ? `${s.start}` : `${s.start}-${s.end}`,
  );

  return {
    displayText: `第 ${labelParts.join('、')} 頁`,
    fileSlug: `p${slugParts.join('_')}`,
  };
}

function normalizeAsciiDigits(input: string): string {
  return input.replace(/[０-９]/g, (ch) =>
    String.fromCharCode(ch.charCodeAt(0) - 0xfee0),
  );
}

/**
 * Validate a "from page X to page Y" (1-based inclusive) selection.
 */
export function validateFromToPageRange(
  startRaw: string,
  endRaw: string,
  totalPages: number,
): PageRangeValidationResult {
  if (totalPages <= 0) {
    return { ok: false, error: '目前文件沒有可匯出的頁面', invalidField: 'start' };
  }

  const sClean = normalizeAsciiDigits(startRaw).trim();
  const eClean = normalizeAsciiDigits(endRaw).trim();

  if (!sClean) {
    return {
      ok: false,
      error: `請輸入起始頁碼（1–${totalPages}）`,
      invalidField: 'start',
    };
  }
  if (!/^\d+$/.test(sClean)) {
    return {
      ok: false,
      error: '起始頁碼請輸入正整數',
      invalidField: 'start',
    };
  }

  const startPage = Number.parseInt(sClean, 10);
  if (startPage < 1 || startPage > totalPages) {
    return {
      ok: false,
      error: `起始頁碼須介於第 1 到第 ${totalPages} 頁之間`,
      invalidField: 'start',
    };
  }

  if (!eClean) {
    return {
      ok: false,
      error: `請輸入結束頁碼（${startPage}–${totalPages}）`,
      invalidField: 'end',
    };
  }
  if (!/^\d+$/.test(eClean)) {
    return {
      ok: false,
      error: '結束頁碼請輸入正整數',
      invalidField: 'end',
    };
  }

  const endPage = Number.parseInt(eClean, 10);
  if (endPage < 1 || endPage > totalPages) {
    return {
      ok: false,
      error: `結束頁碼須介於第 1 到第 ${totalPages} 頁之間`,
      invalidField: 'end',
    };
  }

  if (endPage < startPage) {
    return {
      ok: false,
      error: `結束頁（第 ${endPage} 頁）不可小於起始頁（第 ${startPage} 頁）`,
      invalidField: 'end',
    };
  }

  const pageNumbers = Array.from(
    { length: endPage - startPage + 1 },
    (_, i) => startPage + i,
  );
  const pageIndices = pageNumbers.map((n) => n - 1);
  const { displayText, fileSlug } = formatCompactPageSummary(pageNumbers);

  return {
    ok: true,
    pageIndices,
    pageNumbers,
    displayText,
    fileSlug,
  };
}

/**
 * Parse a flexible multi-range page specification such as "1-3, 5, 8~10" or "2、4–6".
 */
export function parseCustomPageRangeSpec(
  specRaw: string,
  totalPages: number,
): PageRangeValidationResult {
  if (totalPages <= 0) {
    return { ok: false, error: '目前文件沒有可匯出的頁面', invalidField: 'custom' };
  }

  const normalized = normalizeAsciiDigits(specRaw)
    .replace(/[，、；;]/g, ',')
    .replace(/\s*(?:[-–—~～]|至|到)\s*/g, '-')
    .trim();

  if (!normalized) {
    return {
      ok: false,
      error: '請輸入欲匯出的頁碼，例如 1-3 或 1, 3, 5',
      invalidField: 'custom',
    };
  }

  const tokens = normalized
    .split(',')
    .map((t) => t.trim())
    .filter((t) => t.length > 0);

  if (tokens.length === 0) {
    return {
      ok: false,
      error: '請輸入有效的頁碼範圍，例如 1-3 或 2, 4',
      invalidField: 'custom',
    };
  }

  const pageSet = new Set<number>();

  for (const token of tokens) {
    if (/^\d+$/.test(token)) {
      const pageNum = Number.parseInt(token, 10);
      if (pageNum < 1 || pageNum > totalPages) {
        return {
          ok: false,
          error: `頁碼 ${pageNum} 超出文件頁數範圍（共 ${totalPages} 頁）`,
          invalidField: 'custom',
        };
      }
      pageSet.add(pageNum);
      continue;
    }

    const rangeMatch = /^(\d+)-(\d+)$/.exec(token);
    if (rangeMatch) {
      const start = Number.parseInt(rangeMatch[1]!, 10);
      const end = Number.parseInt(rangeMatch[2]!, 10);
      if (start < 1 || start > totalPages) {
        return {
          ok: false,
          error: `區間「${token}」中的第 ${start} 頁超出總頁數（共 ${totalPages} 頁）`,
          invalidField: 'custom',
        };
      }
      if (end < 1 || end > totalPages) {
        return {
          ok: false,
          error: `區間「${token}」中的第 ${end} 頁超出總頁數（共 ${totalPages} 頁）`,
          invalidField: 'custom',
        };
      }
      if (end < start) {
        return {
          ok: false,
          error: `區間「${token}」的結束頁（${end}）不可小於起始頁（${start}）`,
          invalidField: 'custom',
        };
      }
      for (let p = start; p <= end; p++) {
        pageSet.add(p);
      }
      continue;
    }

    return {
      ok: false,
      error: `無法辨識頁碼格式「${token}」，請輸入如 1-3 或 1, 3, 5`,
      invalidField: 'custom',
    };
  }

  const pageNumbers = [...pageSet].sort((a, b) => a - b);
  const pageIndices = pageNumbers.map((n) => n - 1);
  const { displayText, fileSlug } = formatCompactPageSummary(pageNumbers);

  return {
    ok: true,
    pageIndices,
    pageNumbers,
    displayText,
    fileSlug,
  };
}

/**
 * Resolve page selection across all 3 export modes ('all' | 'from_to' | 'custom').
 */
export function resolveExportPageSelection(options: {
  mode: ExportPageRangeMode;
  totalPages: number;
  startRaw: string;
  endRaw: string;
  customRaw: string;
}): PageRangeValidationResult {
  const { mode, totalPages, startRaw, endRaw, customRaw } = options;
  if (totalPages <= 0) {
    return { ok: false, error: '目前文件沒有可匯出的頁面' };
  }
  if (mode === 'all') {
    const pageNumbers = Array.from({ length: totalPages }, (_, i) => i + 1);
    const pageIndices = pageNumbers.map((n) => n - 1);
    const { displayText, fileSlug } = formatCompactPageSummary(pageNumbers);
    return {
      ok: true,
      pageIndices,
      pageNumbers,
      displayText,
      fileSlug,
    };
  }
  if (mode === 'from_to') {
    return validateFromToPageRange(startRaw, endRaw, totalPages);
  }
  return parseCustomPageRangeSpec(customRaw, totalPages);
}
