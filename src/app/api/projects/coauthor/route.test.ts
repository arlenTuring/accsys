import { describe, expect, it, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { anchorDocumentSelection, type DocAnchor, type DocsDocument } from '@/lib/projects/doc-selection';

vi.mock('@/lib/auth/current-employee', () => ({
  getCurrentEmployee: vi.fn().mockResolvedValue({
    id: 'emp-1',
    name: 'Admin User',
    email: 'admin@turing-drive.com',
    department: 'RD',
    role: 'admin',
  }),
}));

vi.mock('@/lib/feature-flags/service', () => ({
  getSystemFeatureFlags: vi.fn().mockResolvedValue({
    project_assistant: true,
    ai_chat: true,
  }),
}));

vi.mock('@/lib/ai-chat/config', () => ({
  loadAiChatConfig: vi.fn().mockReturnValue({
    projectId: 'test-project',
    location: 'global',
    model: 'gemini-4-carbon',
  }),
}));

vi.mock('@/lib/ai-chat/auth', () => ({
  getVertexAccessToken: vi.fn().mockResolvedValue({
    token: 'vertex-mock-token',
  }),
}));

vi.mock('@/lib/projects/drive-doc-writer', () => ({
  getCandidateDriveWriteTokens: vi.fn().mockResolvedValue(['user-oauth-token']),
  ensureDriveDocSharedForViewer: vi.fn().mockResolvedValue({ shared: false }),
  ensureGoogleDocSectionHeadings: vi.fn().mockResolvedValue({ ok: false }),
  insertImageIntoDriveDocumentInPlace: vi.fn().mockResolvedValue({ inserted: false }),
  organizeGoogleDocumentGloballyInPlace: vi.fn().mockResolvedValue({
    updated: true,
    liveSync: true,
    resolvedNativeDocId: 'doc-test-1',
    stats: {
      headingsCount: 8,
      tocUpdated: true,
      tocInserted: false,
      totalFigures: 4,
      renumberedFigures: 2,
      addedMissingCaptions: 1,
      formattedParagraphs: 42,
      figures: [
        { figNum: 1, title: '系統整體架構示意圖', wasMissingCaption: false, wasRenumbered: true },
        { figNum: 2, title: '場域測試路線配置圖', wasMissingCaption: true, wasRenumbered: false },
      ],
    },
  }),
  patchDriveDocumentInPlace: vi.fn().mockResolvedValue({ updated: true, liveStreaming: true, resolvedNativeDocId: 'doc-test-1' }),
  formatGoogleSlidesInPlace: vi.fn().mockResolvedValue({ updated: true, liveSync: true, targetSlideNumber: 4, updatedElementsCount: 5 }),
  patchGoogleSlidesContentInPlace: vi.fn().mockResolvedValue({ updated: true, targetSlideNumber: 4 }),
  prewarmGoogleDocParagraphCache: vi.fn().mockResolvedValue(undefined),
  resolveOrUploadDroppedDocument: vi.fn().mockResolvedValue({}),
}));

vi.mock('@/lib/projects/company-knowledge-graph', () => ({
  ingestNewFilesAndOptimizeGraph: vi.fn().mockReturnValue({ addedOrUpdated: 0 }),
  searchCompanyKnowledgeGraph: vi.fn().mockReturnValue({
    matchedFiles: [],
    matchedProjects: [],
    graphStats: { totalNodes: 10, totalEdges: 5, communitiesCount: 2 },
  }),
}));

import { POST } from './route';

const originalText = '原本的資安防護機制與存取控制規範說明文字段落。';
const makeDoc = (revisionId: string, body = originalText): DocsDocument => ({
  revisionId,
  body: {
    content: [
      {
        startIndex: 1,
        endIndex: 1 + body.length + 1,
        paragraph: { elements: [{ textRun: { content: `${body}\n` } }] },
      },
    ],
  },
});

const initialAnchorResult = anchorDocumentSelection('doc-test-1', makeDoc('rev-1'), originalText);
if (!initialAnchorResult.ok) {
  throw new Error('Failed to create initial anchor for test');
}
const baseAnchor: DocAnchor = initialAnchorResult.anchor;

function makeVertexResponse(payload: {
  intent: 'edit' | 'discuss';
  reply: string;
  operations: Array<Record<string, unknown>>;
}) {
  return new Response(
    JSON.stringify({
      candidates: [
        {
          content: {
            parts: [{ text: JSON.stringify(payload) }],
          },
        },
      ],
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } }
  );
}

function makePostRequest(anchor: DocAnchor = baseAnchor) {
  return new NextRequest('http://localhost:3000/api/projects/coauthor', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      prompt: '請強化這邊的資安防護機制描述',
      scopeMode: 'target_region',
      activeDoc: {
        id: 'local-doc-1',
        driveItemId: anchor.docId,
        title: '測試計畫書',
        docType: 'word',
        projectCode: 'TD-TEST',
        projectName: '測試專案',
        selectedTargetId: 'sec-4',
        selectedTargetLabel: '4.後續改善作法',
        currentTargetContent: anchor.paragraphs[0]!.text,
        linkedSnippetText: anchor.paragraphs[0]!.text,
        selectionAnchor: anchor,
        userExplicitlyLockedTarget: true,
      },
    }),
  });
}

describe('POST /api/projects/coauthor anchored write branch', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('returns status="applied" when Vertex generates valid rewrite and Docs API write succeeds', async () => {
    const rewrittenText = '強化後的零信任資安防護機制、端點加密與多因素驗證存取控制規範說明文字段落。';
    const fetchMock = vi
      .fn()
      // 1. Vertex AI structured call
      .mockResolvedValueOnce(
        makeVertexResponse({
          intent: 'edit',
          reply: rewrittenText,
          operations: [
            {
              kind: 'write_word_section',
              sectionId: 'sec-4',
              sectionTitle: '4.後續改善作法',
              content: rewrittenText,
              mode: 'replace',
            },
          ],
        })
      )
      // 2+. Docs API: GET pre-check, clearing write, typed chunks, GET post-verify
      .mockImplementation(async (url: string) => {
        if (String(url).endsWith(':batchUpdate')) {
          return new Response(JSON.stringify({ writeControl: { requiredRevisionId: 'rev-x' } }), { status: 200 });
        }
        const writes = fetchMock.mock.calls.filter((c) => String(c[0]).endsWith(':batchUpdate')).length;
        return new Response(
          JSON.stringify(writes === 0 ? makeDoc('rev-1') : makeDoc('rev-2', rewrittenText)),
          { status: 200 }
        );
      });

    vi.stubGlobal('fetch', fetchMock);

    const res = await POST(makePostRequest());
    const data = await res.json();

    expect(data.writeResult).toEqual({
      status: 'applied',
      reason: 'applied',
      message: '已更新文件。',
    });
    expect(data.driveFileUpdated).toBe(true);
    // Live Docs editor shows the typed text; the client must not reload (jump to page 1).
    expect(data.driveLiveStreaming).toBe(true);
    expect(data.selectionAnchor?.revisionId).toBe('rev-2');
    const writes = fetchMock.mock.calls
      .filter((c) => String(c[0]).endsWith(':batchUpdate'))
      .map((c) => JSON.parse((c[1] as RequestInit).body as string));
    expect(writes[0].writeControl).toEqual({ requiredRevisionId: 'rev-1' });
    expect(writes.length).toBeGreaterThan(2);
    expect(
      writes
        .slice(1)
        .map((w) => w.requests[0].insertText.text)
        .join('')
    ).toBe(rewrittenText);
  });

  it('returns reason="revision_conflict" when document paragraph has been modified in another tab before write', async () => {
    const rewrittenText = '強化後的零信任資安防護機制說明文字段落。';
    const fetchMock = vi
      .fn()
      // 1. Vertex AI structured call
      .mockResolvedValueOnce(
        makeVertexResponse({
          intent: 'edit',
          reply: rewrittenText,
          operations: [
            {
              kind: 'write_word_section',
              sectionId: 'sec-4',
              sectionTitle: '4.後續改善作法',
              content: rewrittenText,
              mode: 'replace',
            },
          ],
        })
      )
      // 2. Docs GET returns a newer revisionId with changed text
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify(makeDoc('rev-other-tab', '他人已在另一個分頁完全改寫過的不同內容段落。')),
          { status: 200 }
        )
      );

    vi.stubGlobal('fetch', fetchMock);

    const res = await POST(makePostRequest());
    const data = await res.json();

    expect(data.writeResult?.status).toBe('not_applied');
    expect(data.writeResult?.reason).toBe('revision_conflict');
    expect(data.writeResult?.message).toContain('已被他人或另一分頁修改');
    expect(data.driveFileUpdated).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('returns reason="auth_failed" and needsDriveOAuth=true when Google Docs API returns 401', async () => {
    const rewrittenText = '強化後的零信任資安防護機制說明文字段落。';
    const fetchMock = vi
      .fn()
      // 1. Vertex AI structured call
      .mockResolvedValueOnce(
        makeVertexResponse({
          intent: 'edit',
          reply: rewrittenText,
          operations: [
            {
              kind: 'write_word_section',
              sectionId: 'sec-4',
              sectionTitle: '4.後續改善作法',
              content: rewrittenText,
              mode: 'replace',
            },
          ],
        })
      )
      // 2. Docs GET returns 401 Unauthorized
      .mockResolvedValueOnce(new Response('Unauthorized', { status: 401 }));

    vi.stubGlobal('fetch', fetchMock);

    const res = await POST(makePostRequest());
    const data = await res.json();

    expect(data.writeResult?.status).toBe('needs_auth');
    expect(data.writeResult?.reason).toBe('auth_failed');
    expect(data.writeResult?.message).toContain('需要授權 Google 文件');
    expect(data.needsDriveOAuth).toBe(true);
    expect(data.driveFileUpdated).toBe(false);
  });

  it('retries once on paragraph_count_mismatch and returns paragraph_count_mismatch if retry still mismatches', async () => {
    const multiParagraphText = '第一段改寫內容。\n第二段多出來的段落內容。';
    const fetchMock = vi
      .fn()
      // 1. First Vertex AI call outputs 2 paragraphs for a 1-paragraph anchor
      .mockResolvedValueOnce(
        makeVertexResponse({
          intent: 'edit',
          reply: multiParagraphText,
          operations: [
            {
              kind: 'write_word_section',
              sectionId: 'sec-4',
              sectionTitle: '4.後續改善作法',
              content: multiParagraphText,
              mode: 'replace',
            },
          ],
        })
      )
      // 2. Retry Vertex AI call still outputs 2 paragraphs
      .mockResolvedValueOnce(
        makeVertexResponse({
          intent: 'edit',
          reply: multiParagraphText,
          operations: [
            {
              kind: 'write_word_section',
              sectionId: 'sec-4',
              sectionTitle: '4.後續改善作法',
              content: multiParagraphText,
              mode: 'replace',
            },
          ],
        })
      );

    vi.stubGlobal('fetch', fetchMock);

    const res = await POST(makePostRequest());
    const data = await res.json();

    expect(data.writeResult?.status).toBe('not_applied');
    expect(data.writeResult?.reason).toBe('paragraph_count_mismatch');
    expect(data.writeResult?.message).toContain('段落數與框選範圍不符');
    expect(data.driveFileUpdated).toBe(false);
    // Called twice: initial Vertex call + 1 automatic retry
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('enlarges active PPT slide font/size via formatGoogleSlidesInPlace and suppresses historicalLocations', async () => {
    const { formatGoogleSlidesInPlace } = await import('@/lib/projects/drive-doc-writer');
    const fetchMock = vi.fn().mockResolvedValueOnce(
      makeVertexResponse({
        intent: 'edit',
        reply: '已為第 4 頁放大字體與字級。',
        operations: [
          {
            kind: 'write_ppt_slide',
            slideId: 'slide-1',
            slideTitle: '自動駕駛路段示意範圍',
            bullets: ['重點一'],
            mode: 'replace_slide',
          },
        ],
      })
    );
    vi.stubGlobal('fetch', fetchMock);

    const req = new NextRequest('http://localhost:3000/api/projects/coauthor', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt: '請幫我將這個頁面的字體跟字級都放大',
        scopeMode: 'target_region',
        activeDoc: {
          id: 'ppt-doc-1',
          driveItemId: '16Z2hdJDjBxBcvjAE-r-S7J5uxD8Dr06H',
          title: '素材簡報1151021.pptx',
          docType: 'ppt',
          projectCode: 'XINYI-2026',
          projectName: '台北市信義路自駕公車實驗計畫',
          selectedTargetId: 'slide-4',
          selectedTargetLabel: '第 4 頁：自動駕駛路段示意範圍',
          selectedSlideNumber: 4,
          selectedSlideObjectId: 'p4',
          currentTargetContent: '自動駕駛路段示意範圍\n37 行經路口數\n28 公車停靠站',
          userExplicitlyLockedTarget: true,
        },
      }),
    });

    const res = await POST(req);
    const data = await res.json();

    expect(formatGoogleSlidesInPlace).toHaveBeenCalledWith(
      expect.objectContaining({
        driveFileId: '16Z2hdJDjBxBcvjAE-r-S7J5uxD8Dr06H',
        slideNumber: 4,
        slideObjectId: 'p4',
        fontSizeAction: 'increase',
      })
    );
    expect(data.writeResult?.status).toBe('applied');
    expect(data.driveFileUpdated).toBe(true);
    expect(data.historicalLocations).toBeUndefined();
    expect(data.graphRetrieval).toBeUndefined();
  });

  it('accepts global Word TOC/figure-caption/paragraph-format request without restricting to blue orb selection', async () => {
    const { organizeGoogleDocumentGloballyInPlace } = await import('@/lib/projects/drive-doc-writer');

    const req = new NextRequest('http://localhost:3000/api/projects/coauthor', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt: '請你將整份檔案的目錄以及圖片名稱包括其標號段落格式都整理乾淨給我',
        scopeMode: 'target_region',
        activeDoc: {
          id: 'local-doc-1',
          driveItemId: baseAnchor.docId,
          title: '計畫書_修正版_1126',
          docType: 'word',
          projectCode: 'TD-TEST',
          projectName: '測試專案',
          selectedTargetId: 'sec-4',
          selectedTargetLabel: '4.後續改善作法',
          // Simulate lingering blue-orb snippet that must NOT block a global request
          linkedSnippetText: baseAnchor.paragraphs[0]!.text,
          selectionAnchor: baseAnchor,
          userExplicitlyLockedTarget: true,
        },
      }),
    });

    const res = await POST(req);
    const data = await res.json();

    expect(organizeGoogleDocumentGloballyInPlace).toHaveBeenCalledWith(
      expect.objectContaining({
        driveFileId: baseAnchor.docId,
        organizeToc: true,
        organizeFigures: true,
        fillMissingFigureCaptions: true,
        organizeParagraphFormat: true,
      })
    );
    expect(data.writeResult?.status).toBe('applied');
    expect(data.driveFileUpdated).toBe(true);
    expect(data.reply).not.toContain('再按小球連結');
    expect(data.driveLiveStreaming).toBe(false);
    expect(data.graphRetrieval).toBeUndefined();
    expect(data.historicalLocations).toBeUndefined();
  });

  it('defaults paragraphIndentEm to 2 when user requests 段落縮排 without specifying digit count', async () => {
    const { organizeGoogleDocumentGloballyInPlace } = await import('@/lib/projects/drive-doc-writer');

    const req = new NextRequest('http://localhost:3000/api/projects/coauthor', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt: '請更新這份文件的目錄標號以及各個地方的段落縮排 如果圖片有沒有命名的 請一併處理完畢並且更新好目錄',
        scopeMode: 'whole_doc',
        activeDoc: {
          id: 'local-doc-2',
          driveItemId: baseAnchor.docId,
          title: '計畫書_修正版_1126.docx',
          docType: 'word',
          projectCode: 'TD-TEST',
          projectName: '測試專案',
        },
      }),
    });

    const res = await POST(req);
    const data = await res.json();

    expect(organizeGoogleDocumentGloballyInPlace).toHaveBeenCalledWith(
      expect.objectContaining({
        driveFileId: baseAnchor.docId,
        organizeToc: true,
        organizeFigures: true,
        fillMissingFigureCaptions: true,
        organizeParagraphFormat: true,
        paragraphIndentEm: 2,
      })
    );
    expect(data.driveFileUpdated).toBe(true);
    expect(data.driveLiveStreaming).toBe(false);
  });

  it('overrides single-slide blue orb restriction when user asks to enlarge font across the entire presentation', async () => {
    const { formatGoogleSlidesInPlace } = await import('@/lib/projects/drive-doc-writer');
    const fetchMock = vi.fn().mockResolvedValueOnce(
      makeVertexResponse({
        intent: 'edit',
        reply: '已將整份簡報字級放大。',
        operations: [
          {
            kind: 'format_ppt_slide',
            slideId: 'slide-4',
            slideNumber: 4,
            applyToAllSlides: false,
            fontSizeAction: 'increase',
          },
        ],
      })
    );
    vi.stubGlobal('fetch', fetchMock);

    const req = new NextRequest('http://localhost:3000/api/projects/coauthor', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt: '請幫我將這份簡報的所有字級都放大',
        scopeMode: 'target_region',
        activeDoc: {
          id: 'ppt-doc-1',
          driveItemId: '16Z2hdJDjBxBcvjAE-r-S7J5uxD8Dr06H',
          title: '素材簡報1151021.pptx',
          docType: 'ppt',
          projectCode: 'XINYI-2026',
          projectName: '台北市信義路自駕公車實驗計畫',
          selectedTargetId: 'slide-4',
          selectedTargetLabel: '第 4 頁：車輛動態控制與即時避障',
          selectedSlideNumber: 4,
          selectedSlideObjectId: 'p4',
          selectedElementIds: ['el-title-4'],
          linkedSnippetText: '車輛動態控制與即時避障',
          userExplicitlyLockedTarget: true,
        },
      }),
    });

    const res = await POST(req);
    const data = await res.json();

    expect(formatGoogleSlidesInPlace).toHaveBeenCalledWith(
      expect.objectContaining({
        driveFileId: '16Z2hdJDjBxBcvjAE-r-S7J5uxD8Dr06H',
        applyToAllSlides: true,
        targetElementIds: undefined,
        fontSizeAction: 'increase',
      })
    );
    expect(data.writeResult?.status).toBe('applied');
    expect(data.reply).toContain('整份簡報所有投影片');
  });

  it('applies chapter-named Word section write via patchDriveDocumentInPlace even when blue orb was not clicked', async () => {
    const { patchDriveDocumentInPlace } = await import('@/lib/projects/drive-doc-writer');
    const updatedContent = '擴充後的申請人簡介與核心研發團隊實績說明段落。';
    const fetchMock = vi.fn().mockResolvedValueOnce(
      makeVertexResponse({
        intent: 'edit',
        reply: updatedContent,
        operations: [
          {
            kind: 'write_word_section',
            sectionTitle: '壹、申請人簡介',
            content: updatedContent,
            mode: 'replace',
          },
        ],
      })
    );
    vi.stubGlobal('fetch', fetchMock);

    const req = new NextRequest('http://localhost:3000/api/projects/coauthor', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt: '請幫我擴充「壹、申請人簡介」的內容',
        scopeMode: 'whole_doc',
        activeDoc: {
          id: 'local-doc-1',
          driveItemId: 'doc-test-1',
          title: '計畫書_修正版_1126',
          docType: 'word',
          projectCode: 'TD-TEST',
          projectName: '測試專案',
          selectedTargetId: 'sec-1',
          selectedTargetLabel: '壹、申請人簡介',
          userExplicitlyLockedTarget: false,
        },
      }),
    });

    const res = await POST(req);
    const data = await res.json();

    expect(patchDriveDocumentInPlace).toHaveBeenCalledWith(
      expect.objectContaining({
        driveFileId: 'doc-test-1',
        sectionTitleHint: '壹、申請人簡介',
        newContent: updatedContent,
      })
    );
    expect(data.writeResult?.status).toBe('applied');
    expect(data.driveFileUpdated).toBe(true);
  });

  it('does not inject historical archive digest into AI prompt or return historical cards during normal discussion', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      makeVertexResponse({
        intent: 'discuss',
        reply: '這份標案需求的核心在於自駕車輛動態控制與光達即時避障模組的延遲指標。',
        operations: [],
      })
    );
    vi.stubGlobal('fetch', fetchMock);

    const req = new NextRequest('http://localhost:3000/api/projects/coauthor', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt: '請幫我分析這份智駕與光達標案需求的重點架構',
        scopeMode: 'whole_doc',
        activeDoc: null,
      }),
    });

    const res = await POST(req);
    const data = await res.json();

    const sentBody = JSON.parse((fetchMock.mock.calls[0]?.[1] as RequestInit).body as string);
    const sentUserPromptText: string = sentBody.contents[0].parts[0].text;

    expect(sentUserPromptText).not.toContain('ACCSYS 專案助手「歷史文件」分頁完整歸檔索引');
    expect(data.graphRetrieval).toBeUndefined();
    expect(data.historicalLocations).toBeUndefined();
  });
});
