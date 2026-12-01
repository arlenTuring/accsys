/**
 * Google Workspace & Office MCP Toolkit for ACCSYS Project Co-Author Agent
 *
 * Aligns 1:1 with Google's Official Workspace MCP Server specifications:
 * - Google Docs MCP (`https://docsmcp.googleapis.com/mcp/v1`):
 *   `read_doc`, `update_doc`, plus structural Office tools `docs_build_clickable_toc` & `docs_format_document`
 * - Google Sheets MCP (`https://sheetsmcp.googleapis.com/mcp/v1`):
 *   `get_spreadsheet`, `get_values`, `update_values`, `append_values`, `update_formulas`, `add_sheet`
 * - Google Slides MCP (`https://slidesmcp.googleapis.com/mcp/v1`):
 *   `read_presentation`, `read_slide_page`, `update_presentation`, `slides_update_slide`, `slides_format_slide`
 *
 * Also incorporates Word/PPT/Excel structural engineering rules from `office-mcp` and `google_workspace_mcp`:
 * - Word / Google Docs TOC is NEVER hand-typed plain text: headings are promoted to `HEADING_1`–`HEADING_3`
 *   (and `HEADING_6` for figure captions) to acquire real `headingId`s (`h.xxxx`), and every TOC entry is
 *   bound with `textStyle.link = { headingId }`, `underline: false`, and hierarchical `indentStart` (`0pt`/`18pt`/`36pt`).
 */

import {
  extractGoogleSlidesDeck,
  formatGoogleSlidesInPlace,
  getCandidateDriveWriteTokens,
  organizeGoogleDocumentGloballyInPlace,
  patchGoogleSlidesContentInPlace,
  type GlobalDocOrganizeResult,
  type SlidesFormatPatchResult,
} from '@/lib/projects/drive-doc-writer';

export type WorkspaceMcpNamespace =
  | 'google-docs-mcp'
  | 'google-slides-mcp'
  | 'google-sheets-mcp';

export interface WorkspaceMcpToolDescriptor {
  namespace: WorkspaceMcpNamespace;
  officialEndpoint: string;
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export const GOOGLE_WORKSPACE_OFFICIAL_MCP_ENDPOINTS: Record<
  WorkspaceMcpNamespace,
  string
> = {
  'google-docs-mcp': 'https://docsmcp.googleapis.com/mcp/v1',
  'google-slides-mcp': 'https://slidesmcp.googleapis.com/mcp/v1',
  'google-sheets-mcp': 'https://sheetsmcp.googleapis.com/mcp/v1',
};

export const WORKSPACE_MCP_TOOLS: WorkspaceMcpToolDescriptor[] = [
  // ── Google Docs / Word MCP Tools ──
  {
    namespace: 'google-docs-mcp',
    officialEndpoint: GOOGLE_WORKSPACE_OFFICIAL_MCP_ENDPOINTS['google-docs-mcp'],
    name: 'docs_read_doc',
    description:
      '讀取 Google Docs / Word 雲端文件的完整結構（包含章節大綱 HEADING_1~3、真實 headingId、原生 tableOfContents 區塊與圖片圖說清單）。',
    inputSchema: {
      type: 'object',
      properties: {
        documentId: { type: 'string', description: 'Google Docs / Drive 文件 ID' },
      },
      required: ['documentId'],
    },
  },
  {
    namespace: 'google-docs-mcp',
    officialEndpoint: GOOGLE_WORKSPACE_OFFICIAL_MCP_ENDPOINTS['google-docs-mcp'],
    name: 'docs_build_clickable_toc',
    description:
      '建立或更新真正可點擊跳轉的 Word / Google Docs 正式章節目錄（與圖目錄）。自動拆分黏合標題、將全文件章節套用標準 HEADING_1~HEADING_3 取得真實 headingId，並為每一筆目錄項目綁定原生內部跳轉連結（link.headingId）與階層縮排（0pt/18pt/36pt），點擊目錄即可直接跳轉至對應章節，絕非手打純文字假目錄。',
    inputSchema: {
      type: 'object',
      properties: {
        documentId: { type: 'string', description: 'Google Docs / Drive 文件 ID' },
        includeFigureToc: {
          type: 'boolean',
          description: '是否同步掃描圖片並建立可點擊跳轉的「圖目錄」',
        },
        normalizeParagraphFormat: {
          type: 'boolean',
          description: '是否同步統一全文件標題階層與內文段落排版',
        },
        fontFamily: { type: 'string', description: '選填字型名稱' },
        fontSizePt: { type: 'number', description: '選填內文與目錄字級（預設 12pt）' },
        lineSpacing: { type: 'number', description: '選填行距倍數（如 1.5）' },
        paragraphIndentEm: { type: 'number', description: '選填內文首行縮排字元數（如 2）' },
      },
      required: ['documentId'],
    },
  },
  {
    namespace: 'google-docs-mcp',
    officialEndpoint: GOOGLE_WORKSPACE_OFFICIAL_MCP_ENDPOINTS['google-docs-mcp'],
    name: 'docs_update_doc',
    description:
      '對應 Google 官方 docsmcp `update_doc`：對 Google Docs 執行原生 `documents.batchUpdate` 結構化請求。',
    inputSchema: {
      type: 'object',
      properties: {
        documentId: { type: 'string' },
        requests: { type: 'array', items: { type: 'object' } },
      },
      required: ['documentId', 'requests'],
    },
  },

  // ── Google Slides / PowerPoint MCP Tools ──
  {
    namespace: 'google-slides-mcp',
    officialEndpoint: GOOGLE_WORKSPACE_OFFICIAL_MCP_ENDPOINTS['google-slides-mcp'],
    name: 'slides_read_presentation',
    description:
      '對應 Google 官方 slidesmcp `read_presentation`：讀取簡報所有投影片頁面、文字方塊 objectId、字體大小與講者備忘稿結構。',
    inputSchema: {
      type: 'object',
      properties: {
        presentationId: { type: 'string' },
      },
      required: ['presentationId'],
    },
  },
  {
    namespace: 'google-slides-mcp',
    officialEndpoint: GOOGLE_WORKSPACE_OFFICIAL_MCP_ENDPOINTS['google-slides-mcp'],
    name: 'slides_update_slide',
    description:
      '更新或新增指定投影片之標題、精煉條列重點與講者備忘稿（notesPage），自動執行簡報字級下限與雙重項目符號防護。',
    inputSchema: {
      type: 'object',
      properties: {
        presentationId: { type: 'string' },
        slideNumber: { type: 'number' },
        slideTitle: { type: 'string' },
        bullets: { type: 'array', items: { type: 'string' } },
        speakerNotes: { type: 'string' },
        mode: { type: 'string', enum: ['update_slide', 'add_slide'] },
      },
      required: ['presentationId'],
    },
  },
  {
    namespace: 'google-slides-mcp',
    officialEndpoint: GOOGLE_WORKSPACE_OFFICIAL_MCP_ENDPOINTS['google-slides-mcp'],
    name: 'slides_format_slide',
    description:
      '調整指定投影片或整份簡報的字型、字級放大縮小與粗體樣式（支援 element / slide / deck 範圍）。',
    inputSchema: {
      type: 'object',
      properties: {
        presentationId: { type: 'string' },
        scope: { type: 'string', enum: ['element', 'slide', 'deck'] },
        slideNumber: { type: 'number' },
        fontSizeAction: { type: 'string', enum: ['increase', 'decrease', 'set'] },
        fontSizePt: { type: 'number' },
        fontDeltaPt: { type: 'number' },
        fontFamily: { type: 'string' },
        bold: { type: 'boolean' },
      },
      required: ['presentationId'],
    },
  },

  // ── Google Sheets / Excel MCP Tools ──
  {
    namespace: 'google-sheets-mcp',
    officialEndpoint: GOOGLE_WORKSPACE_OFFICIAL_MCP_ENDPOINTS['google-sheets-mcp'],
    name: 'sheets_get_spreadsheet',
    description:
      '對應 Google 官方 sheetsmcp `get_spreadsheet`：讀取試算表工作表分頁清單、列欄維度與表格結構。',
    inputSchema: {
      type: 'object',
      properties: {
        spreadsheetId: { type: 'string' },
      },
      required: ['spreadsheetId'],
    },
  },
  {
    namespace: 'google-sheets-mcp',
    officialEndpoint: GOOGLE_WORKSPACE_OFFICIAL_MCP_ENDPOINTS['google-sheets-mcp'],
    name: 'sheets_get_values',
    description:
      '對應 Google 官方 sheetsmcp `get_values`：讀取指定 A1 範圍儲存格數值與公式結果。',
    inputSchema: {
      type: 'object',
      properties: {
        spreadsheetId: { type: 'string' },
        range: { type: 'string', description: '例如 WorkSheet1!A1:Z50' },
      },
      required: ['spreadsheetId', 'range'],
    },
  },
  {
    namespace: 'google-sheets-mcp',
    officialEndpoint: GOOGLE_WORKSPACE_OFFICIAL_MCP_ENDPOINTS['google-sheets-mcp'],
    name: 'sheets_write_rows',
    description:
      '對應 Google 官方 sheetsmcp `append_values` / `update_values` / `update_formulas` / `update_spreadsheet`：直接寫入雲端 Google Sheets / Excel（支援公式如 =SUM(...)、新增分頁、附加列、更新指定列與整表覆寫）。',
    inputSchema: {
      type: 'object',
      properties: {
        spreadsheetId: { type: 'string' },
        sheetName: { type: 'string' },
        mode: {
          type: 'string',
          enum: ['append_rows', 'replace_rows', 'update_selected_row', 'add_sheet'],
        },
        rows: {
          type: 'array',
          items: { type: 'array', items: { type: 'string' } },
        },
        rowIndex: { type: 'number' },
        newSheetName: { type: 'string' },
        columns: { type: 'array', items: { type: 'string' } },
      },
      required: ['spreadsheetId', 'rows'],
    },
  },
];

export function listWorkspaceMcpTools(docType?: 'word' | 'ppt' | 'excel'): WorkspaceMcpToolDescriptor[] {
  if (!docType) return WORKSPACE_MCP_TOOLS;
  const ns: WorkspaceMcpNamespace =
    docType === 'word'
      ? 'google-docs-mcp'
      : docType === 'ppt'
      ? 'google-slides-mcp'
      : 'google-sheets-mcp';
  return WORKSPACE_MCP_TOOLS.filter((t) => t.namespace === ns);
}

/**
 * Optional JSON-RPC 2.0 client for Google's official remote Workspace MCP endpoints
 * (`https://docsmcp.googleapis.com/mcp/v1`, `https://sheetsmcp.googleapis.com/mcp/v1`, `https://slidesmcp.googleapis.com/mcp/v1`).
 */
export async function callOfficialGoogleWorkspaceRemoteMcp(params: {
  namespace: WorkspaceMcpNamespace;
  toolName: string;
  toolArguments: Record<string, unknown>;
  accessToken: string;
}): Promise<{ ok: boolean; result?: unknown; error?: string }> {
  const endpoint = GOOGLE_WORKSPACE_OFFICIAL_MCP_ENDPOINTS[params.namespace];
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${params.accessToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: `mcp-${Date.now()}`,
        method: 'tools/call',
        params: {
          name: params.toolName,
          arguments: params.toolArguments,
        },
      }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) {
      return { ok: false, error: `HTTP_${res.status}` };
    }
    const payload = (await res.json()) as {
      result?: unknown;
      error?: { message?: string };
    };
    if (payload.error) {
      return { ok: false, error: payload.error.message || 'MCP_RPC_ERROR' };
    }
    return { ok: true, result: payload.result };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'MCP_NETWORK_ERROR',
    };
  }
}

// ── Google Docs MCP Execution ──────────────────────────────────────────────────

export interface DocsOutlineInspection {
  ok: boolean;
  documentId: string;
  title?: string;
  headings: Array<{
    text: string;
    namedStyleType: string;
    headingId: string | null;
    startIndex: number;
  }>;
  hasNativeTocElement: boolean;
  tocLinkCount: number;
}

export async function docsMcpReadOutline(params: {
  documentId: string;
  userEmail?: string;
}): Promise<DocsOutlineInspection> {
  const tokens = await getCandidateDriveWriteTokens(params.userEmail, {
    currentUserOnly: false,
    includeSlowFallbacks: true,
  });
  for (const token of tokens) {
    const res = await fetch(
      `https://docs.googleapis.com/v1/documents/${encodeURIComponent(params.documentId)}`,
      {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(15_000),
        cache: 'no-store',
      }
    ).catch(() => null);
    if (!res?.ok) continue;
    const doc = (await res.json()) as {
      title?: string;
      body?: {
        content?: Array<{
          startIndex?: number;
          tableOfContents?: unknown;
          paragraph?: {
            paragraphStyle?: { namedStyleType?: string; headingId?: string };
            elements?: Array<{
              textRun?: {
                content?: string;
                textStyle?: { link?: { headingId?: string; bookmarkId?: string; url?: string } };
              };
            }>;
          };
        }>;
      };
    };
    const headings: DocsOutlineInspection['headings'] = [];
    let hasNativeTocElement = false;
    let tocLinkCount = 0;

    for (const el of doc.body?.content ?? []) {
      if (el.tableOfContents) {
        hasNativeTocElement = true;
        const tocObj = el.tableOfContents as {
          content?: Array<{
            paragraph?: {
              elements?: Array<{
                textRun?: {
                  textStyle?: { link?: { headingId?: string; bookmarkId?: string; url?: string } };
                };
              }>;
            };
          }>;
        };
        for (const child of tocObj.content ?? []) {
          for (const r of child.paragraph?.elements ?? []) {
            const lk = r.textRun?.textStyle?.link;
            if (lk?.headingId || lk?.bookmarkId) {
              tocLinkCount += 1;
            }
          }
        }
      }
      if (!el.paragraph) continue;
      const ps = el.paragraph.paragraphStyle;
      const st = ps?.namedStyleType ?? '';
      const els = el.paragraph.elements ?? [];
      for (const r of els) {
        const lk = r.textRun?.textStyle?.link;
        if (lk?.headingId || lk?.bookmarkId) {
          tocLinkCount += 1;
        }
      }
      if (st === 'HEADING_1' || st === 'HEADING_2' || st === 'HEADING_3') {
        const text = els
          .map((e) => e.textRun?.content ?? '')
          .join('')
          .trim();
        if (text) {
          headings.push({
            text,
            namedStyleType: st,
            headingId: ps?.headingId ?? null,
            startIndex: el.startIndex ?? 0,
          });
        }
      }
    }
    return {
      ok: true,
      documentId: params.documentId,
      title: doc.title,
      headings,
      hasNativeTocElement,
      tocLinkCount,
    };
  }
  return {
    ok: false,
    documentId: params.documentId,
    headings: [],
    hasNativeTocElement: false,
    tocLinkCount: 0,
  };
}

export async function docsMcpBuildClickableToc(params: {
  driveFileId: string;
  nativeGoogleDocId?: string;
  userEmail?: string;
  includeFigureToc?: boolean;
  normalizeParagraphFormat?: boolean;
  fontFamily?: string;
  fontSizePt?: number;
  lineSpacing?: number;
  paragraphIndentEm?: number;
  inferMissingCaptions?: (
    missingItems: Array<{
      figNum: number;
      nearestHeading: string;
      prevContext: string;
      nextContext: string;
      embeddedTitle?: string;
    }>
  ) => Promise<Record<number, string>>;
}): Promise<GlobalDocOrganizeResult> {
  return organizeGoogleDocumentGloballyInPlace({
    driveFileId: params.driveFileId,
    nativeGoogleDocId: params.nativeGoogleDocId,
    userEmail: params.userEmail,
    organizeToc: true,
    organizeFigures: params.includeFigureToc ?? false,
    fillMissingFigureCaptions: params.includeFigureToc ?? false,
    organizeParagraphFormat: params.normalizeParagraphFormat ?? false,
    fontFamily: params.fontFamily,
    fontSizePt: params.fontSizePt,
    lineSpacing: params.lineSpacing,
    paragraphIndentEm: params.paragraphIndentEm,
    inferMissingCaptions: params.inferMissingCaptions,
  });
}

// ── Google Slides MCP Execution ────────────────────────────────────────────────

export {
  extractGoogleSlidesDeck as slidesMcpReadPresentation,
  patchGoogleSlidesContentInPlace as slidesMcpUpdateSlide,
  formatGoogleSlidesInPlace as slidesMcpFormatSlide,
  type SlidesFormatPatchResult,
};

// ── Google Sheets / Excel MCP Execution (`sheets.googleapis.com/v4`) ──────────

export interface SheetsMcpWriteResult {
  updated: boolean;
  liveSync?: boolean;
  resolvedNativeSpreadsheetId?: string;
  sheetTitle?: string;
  updatedRows?: number;
  reason?: 'auth_failed' | 'permission_denied' | 'target_not_found' | 'api_error';
}

const nativeSheetIdCache = new Map<string, string>();

async function ensureNativeGoogleSpreadsheetId(params: {
  driveFileId: string;
  token: string;
}): Promise<string | null> {
  const cached = nativeSheetIdCache.get(params.driveFileId);
  if (cached) return cached;

  const metaRes = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
      params.driveFileId
    )}?supportsAllDrives=true&fields=id,name,mimeType,parents`,
    {
      headers: { Authorization: `Bearer ${params.token}` },
      signal: AbortSignal.timeout(12_000),
    }
  ).catch(() => null);
  if (!metaRes?.ok) return null;

  const meta = (await metaRes.json()) as {
    id?: string;
    name?: string;
    mimeType?: string;
    parents?: string[];
  };
  if (meta.mimeType === 'application/vnd.google-apps.spreadsheet') {
    nativeSheetIdCache.set(params.driveFileId, params.driveFileId);
    return params.driveFileId;
  }

  // If binary .xlsx/.csv on Drive, check or convert to native Google Sheets in same folder for live MCP editing
  const dlRes = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
      params.driveFileId
    )}?alt=media&supportsAllDrives=true`,
    {
      headers: { Authorization: `Bearer ${params.token}` },
      signal: AbortSignal.timeout(20_000),
    }
  ).catch(() => null);
  if (!dlRes?.ok) return null;

  const bytes = Buffer.from(await dlRes.arrayBuffer());
  const baseName = (meta.name || 'Spreadsheet').replace(/\.(xlsx|xls|csv)$/i, '');
  const boundary = `accsys_sheets_mcp_${Date.now()}`;
  const metadataJson = JSON.stringify({
    name: baseName,
    mimeType: 'application/vnd.google-apps.spreadsheet',
    ...(meta.parents && meta.parents.length > 0 ? { parents: [meta.parents[0]] } : {}),
  });
  const srcMime =
    meta.mimeType || 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  const multipartBody = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadataJson}\r\n--${boundary}\r\nContent-Type: ${srcMime}\r\n\r\n`,
      'utf8'
    ),
    bytes,
    Buffer.from(`\r\n--${boundary}--`, 'utf8'),
  ]);

  const uploadRes = await fetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${params.token}`,
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body: multipartBody,
      signal: AbortSignal.timeout(25_000),
    }
  ).catch(() => null);
  if (!uploadRes?.ok) return null;
  const uploaded = (await uploadRes.json()) as { id?: string };
  if (uploaded.id) {
    nativeSheetIdCache.set(params.driveFileId, uploaded.id);
    return uploaded.id;
  }
  return null;
}

function escapeSheetTitleForA1(title: string): string {
  const safe = title.replace(/'/g, "''");
  return `'${safe}'`;
}

export async function sheetsMcpWriteRows(params: {
  driveFileId: string;
  nativeSpreadsheetId?: string;
  userEmail?: string;
  targetSheetHint?: string;
  mode: 'append_rows' | 'replace_rows' | 'update_selected_row' | 'add_sheet';
  rows: string[][];
  rowIndex?: number;
  newSheetName?: string;
  columns?: string[];
}): Promise<SheetsMcpWriteResult> {
  if (!params.rows || params.rows.length === 0) {
    return { updated: false, reason: 'target_not_found' };
  }

  const tokens = await getCandidateDriveWriteTokens(params.userEmail, {
    includeSlowFallbacks: true,
  });
  if (tokens.length === 0) {
    return { updated: false, reason: 'auth_failed' };
  }

  let lastReason: SheetsMcpWriteResult['reason'] = 'api_error';

  for (const token of tokens) {
    const spreadsheetId =
      params.nativeSpreadsheetId ||
      (await ensureNativeGoogleSpreadsheetId({
        driveFileId: params.driveFileId,
        token,
      }));
    if (!spreadsheetId) continue;

    // 1. Fetch spreadsheet metadata (`sheetsmcp.get_spreadsheet`)
    const metaRes = await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
        spreadsheetId
      )}?fields=spreadsheetId,properties.title,sheets(properties(sheetId,title,index))`,
      {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(15_000),
      }
    ).catch(() => null);

    if (metaRes?.status === 401) {
      lastReason = 'auth_failed';
      continue;
    }
    if (metaRes?.status === 403) {
      lastReason = 'permission_denied';
      continue;
    }
    if (!metaRes?.ok) continue;

    const meta = (await metaRes.json()) as {
      sheets?: Array<{ properties?: { sheetId?: number; title?: string; index?: number } }>;
    };
    const sheetsList = (meta.sheets ?? [])
      .map((s) => s.properties)
      .filter((p): p is { sheetId: number; title: string; index?: number } =>
        Boolean(p && typeof p.title === 'string')
      );

    let resolvedTitle = sheetsList[0]?.title || 'Sheet1';
    if (params.targetSheetHint) {
      const hint = params.targetSheetHint.trim();
      const matched =
        sheetsList.find((s) => s.title === hint) ||
        sheetsList.find((s) => `sheet-${(s.index ?? 0) + 1}` === hint) ||
        sheetsList.find((s) => s.title.toLowerCase().includes(hint.toLowerCase()));
      if (matched) resolvedTitle = matched.title;
    }

    // 2. Execute write operation via Google Sheets API v4 (`USER_ENTERED` supports native Excel/Sheets formulas like =SUM(B2:B10)!)
    if (params.mode === 'add_sheet') {
      const desiredName = (params.newSheetName || '新工作表').trim().slice(0, 80);
      const uniqueName = sheetsList.some((s) => s.title === desiredName)
        ? `${desiredName}_${Date.now().toString().slice(-4)}`
        : desiredName;

      const addRes = await fetch(
        `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
          spreadsheetId
        )}:batchUpdate`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            requests: [{ addSheet: { properties: { title: uniqueName } } }],
          }),
          signal: AbortSignal.timeout(15_000),
        }
      ).catch(() => null);
      if (!addRes?.ok) continue;

      resolvedTitle = uniqueName;
      const valuesToWrite =
        params.columns && params.columns.length > 0
          ? [params.columns, ...params.rows]
          : params.rows;
      const range = `${escapeSheetTitleForA1(resolvedTitle)}!A1`;
      const putRes = await fetch(
        `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
          spreadsheetId
        )}/values/${encodeURIComponent(range)}?valueInputOption=USER_ENTERED`,
        {
          method: 'PUT',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ values: valuesToWrite }),
          signal: AbortSignal.timeout(15_000),
        }
      ).catch(() => null);
      if (putRes?.ok) {
        return {
          updated: true,
          liveSync: true,
          resolvedNativeSpreadsheetId: spreadsheetId,
          sheetTitle: resolvedTitle,
          updatedRows: valuesToWrite.length,
        };
      }
      continue;
    }

    if (params.mode === 'update_selected_row') {
      const targetRow = Math.max(1, params.rowIndex ?? 2);
      const range = `${escapeSheetTitleForA1(resolvedTitle)}!A${targetRow}`;
      const putRes = await fetch(
        `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
          spreadsheetId
        )}/values/${encodeURIComponent(range)}?valueInputOption=USER_ENTERED`,
        {
          method: 'PUT',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ values: [params.rows[0]!] }),
          signal: AbortSignal.timeout(15_000),
        }
      ).catch(() => null);
      if (putRes?.ok) {
        return {
          updated: true,
          liveSync: true,
          resolvedNativeSpreadsheetId: spreadsheetId,
          sheetTitle: resolvedTitle,
          updatedRows: 1,
        };
      }
      continue;
    }

    if (params.mode === 'replace_rows') {
      const clearRange = `${escapeSheetTitleForA1(resolvedTitle)}!A2:ZZ5000`;
      await fetch(
        `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
          spreadsheetId
        )}/values/${encodeURIComponent(clearRange)}:clear`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({}),
          signal: AbortSignal.timeout(15_000),
        }
      ).catch(() => null);

      const putRange = `${escapeSheetTitleForA1(resolvedTitle)}!A2`;
      const putRes = await fetch(
        `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
          spreadsheetId
        )}/values/${encodeURIComponent(putRange)}?valueInputOption=USER_ENTERED`,
        {
          method: 'PUT',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ values: params.rows }),
          signal: AbortSignal.timeout(15_000),
        }
      ).catch(() => null);
      if (putRes?.ok) {
        return {
          updated: true,
          liveSync: true,
          resolvedNativeSpreadsheetId: spreadsheetId,
          sheetTitle: resolvedTitle,
          updatedRows: params.rows.length,
        };
      }
      continue;
    }

    // Default: `append_rows` (`sheetsmcp.append_values`)
    const appendRange = `${escapeSheetTitleForA1(resolvedTitle)}!A1`;
    const appendRes = await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
        spreadsheetId
      )}/values/${encodeURIComponent(
        appendRange
      )}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ values: params.rows }),
        signal: AbortSignal.timeout(15_000),
      }
    ).catch(() => null);
    if (appendRes?.ok) {
      return {
        updated: true,
        liveSync: true,
        resolvedNativeSpreadsheetId: spreadsheetId,
        sheetTitle: resolvedTitle,
        updatedRows: params.rows.length,
      };
    }
  }

  return { updated: false, reason: lastReason };
}
