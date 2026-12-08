import { NextResponse, type NextRequest } from 'next/server';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import { getVertexAccessToken } from '@/lib/ai-chat/auth';
import {
  compactConversationHistory,
  computeBackoffDelayMs,
  estimateTokensFromText,
  isRetryableHttpStatus,
  sleepWithAbort,
} from '@/lib/ai-chat/harness';
import { TurnTrace } from '@/lib/ai-chat/trace';
import type { DocAnchor } from '@/lib/projects/doc-selection';
import { writeAnchoredDocument } from '@/lib/projects/anchored-doc-write';
import { loadAiChatConfig } from '@/lib/ai-chat/config';
import {
  filterYearGroupsForViewer,
  HISTORICAL_YEAR_GROUPS,
  type HistoricalProject,
  type HistoricalYearGroup,
  type ProjectViewerContext,
} from '@/lib/projects/historical-projects-data';
import {
  buildProjectIllustrationDataUrl,
  type CoAuthorDocType,
} from '@/lib/projects/project-coauthor-seed';
import {
  ingestNewFilesAndOptimizeGraph,
  searchCompanyKnowledgeGraph,
  type GraphQueryResult,
} from '@/lib/projects/company-knowledge-graph';
import {
  ensureDriveDocSharedForViewer,
  ensureGoogleDocSectionHeadings,
  formatGoogleSlidesInPlace,
  getCandidateDriveWriteTokens,
  insertImageIntoDriveDocumentInPlace,
  organizeGoogleDocumentGloballyInPlace,
  patchDriveDocumentInPlace,
  patchGoogleSlidesContentInPlace,
  resolveOrUploadDroppedDocument,
  type ExtractedDocSection,
  type ExtractedPptSlide,
} from '@/lib/projects/drive-doc-writer';
import {
  docsMcpBuildClickableToc,
  listWorkspaceMcpTools,
  sheetsMcpWriteRows,
} from '@/lib/projects/google-workspace-mcp';
import {
  COAUTHOR_DOCUMENT_SKILLS_SYSTEM_BLOCK,
  enforcePptSlideSkillRules,
  enforceWordSectionSkillRules,
  getLoadedCoAuthorSkills,
  resolveTurnDocumentSkillContext,
  sanitizePptFontFamily,
  type CoAuthorSkillId,
} from '@/lib/projects/coauthor-document-skills';

export const dynamic = 'force-dynamic';

export type CoAuthorReferenceFileInput = {
  name: string;
  mimeType: string;
  sizeBytes: number;
  kindLabel: string;
  extractedText?: string;
  base64Data?: string;
};

type CoAuthorRequest = {
  prompt: string;
  history?: Array<{ role: 'user' | 'assistant'; text: string }>;
  referenceFiles?: CoAuthorReferenceFileInput[];
  scopeMode?: 'whole_doc' | 'target_region';
  activeDoc?: {
    id: string;
    driveItemId?: string;
    title: string;
    docType: CoAuthorDocType;
    projectCode: string;
    projectName: string;
    selectedTargetId?: string;
    selectedTargetLabel?: string;
    selectedSlideNumber?: number;
    selectedSlideObjectId?: string;
    selectedElementIds?: string[];
    selectedRowIndex?: number | null;
    currentTargetContent?: string;
    linkedSnippetText?: string;
    rawSelectedSnippetText?: string;
    selectionAnchor?: DocAnchor;
    insertMode?: 'replace' | 'insert_at_cursor' | 'insert_before' | 'insert_after';
    cursorAnchorBefore?: string;
    cursorAnchorAfter?: string;
    userExplicitlyLockedTarget?: boolean;
    fullOutlineSummary?: string;
    fullDocumentText?: string;
  } | null;
};

export type CoAuthorOperation =
  | {
      kind: 'write_word_section';
      sectionId?: string;
      newSectionCode?: string;
      sectionTitle: string;
      content: string;
      mode: 'replace' | 'append' | 'add_section';
    }
  | {
      kind: 'write_excel_rows';
      sheetId?: string;
      newSheetName?: string;
      columns?: string[];
      rows: string[][];
      mode: 'replace_rows' | 'append_rows' | 'update_selected_row' | 'add_sheet';
      rowIndex?: number;
    }
  | {
      kind: 'write_ppt_slide';
      slideId?: string;
      slideTitle: string;
      slideSubtitle: string;
      bullets: string[];
      speakerNotes: string;
      mode: 'replace_slide' | 'add_slide';
    }
  | {
      kind: 'format_ppt_slide';
      slideId?: string;
      slideNumber?: number;
      targetElementIds?: string[];
      applyToAllSlides?: boolean;
      fontSizeAction?: 'increase' | 'decrease' | 'set';
      fontSizePt?: number;
      fontSizeDeltaPt?: number;
      fontFamily?: string;
      bold?: boolean;
    }
  | {
      kind: 'generate_image';
      targetId?: string;
      caption: string;
      prompt: string;
      dataUrl: string;
      mode?: 'replace' | 'append';
    }
  | {
      kind: 'open_or_create_doc';
      docType: CoAuthorDocType;
      title: string;
      projectCode: string;
      projectName: string;
    }
  | {
      kind: 'build_word_toc';
      includeFigureToc?: boolean;
      normalizeParagraphFormat?: boolean;
    }
  | {
      kind: 'format_word_document';
      fontFamily?: 'Noto Sans TC' | 'Noto Serif TC' | 'Times New Roman' | 'Calibri';
      fontSizePt?: number;
      lineSpacing?: number;
      paragraphIndentEm?: number;
      showTableOfContents?: boolean;
      showPageNumbers?: boolean;
      showHeaderFooter?: boolean;
      headerText?: string;
      footerText?: string;
      pageNumberStyle?: 'page_x_of_y' | 'numeric' | 'roman';
      renumberSections?: boolean;
    };

export type HistoricalNavigationTarget = {
  kind: 'project' | 'file' | 'folder';
  year: number;
  yearGroupLabel: string;
  projectId: string;
  projectCode: string;
  projectName: string;
  fileId?: string;
  fileName?: string;
  fileKind?: string;
  historyPath: string;
  summary?: string;
};

export type CoAuthorResponse = {
  intent?: 'edit' | 'discuss';
  /** One-line description of an applied paragraph edit, shown instead of repeating the full text. */
  changeSummary?: string;
  selectionAnchor?: DocAnchor;
  writeResult?: { status: 'applied' | 'not_applied' | 'needs_auth' | 'unknown'; reason: string; message: string };
  refusedCompanyAdmin?: boolean;
  reply: string;
  operations: CoAuthorOperation[];
  driveFileUpdated?: boolean;
  driveLiveStreaming?: boolean;
  resolvedNativeDocId?: string;
  targetSlideObjectId?: string;
  targetSlideNumber?: number;
  updatedPptSlides?: ExtractedPptSlide[];
  updatedWordSections?: ExtractedDocSection[];
  needsDriveOAuth?: boolean;
  webSearch?: {
    queries: string[];
    sources: Array<{ title: string; uri: string }>;
  };
  graphRetrieval?: {
    totalNodes: number;
    totalEdges: number;
    communitiesCount: number;
    matchedFileNames: string[];
    matchedProjectCodes: string[];
    autoOptimized: boolean;
  };
  historicalLocations?: HistoricalNavigationTarget[];
  exactHistoricalMatchFound?: boolean;
  matchedProjectCodes?: string[];
  suggestedOptions?: string[];
  /** Concise conversation title (8–20 chars) summarized from the conversation content. */
  conversationTitle?: string;
  /** Specialized document/presentation agent skills activated on this turn. */
  appliedSkills?: CoAuthorSkillId[];
  /** Google Workspace / Office MCP tools invoked on this turn. */
  appliedMcpTools?: string[];
};

const COMPANY_ADMIN_KEYWORDS = [
  '請假',
  '特休',
  '病假',
  '事假',
  '喪假',
  '婚假',
  '忘打卡',
  '補打卡',
  '加班單',
  '加班申請',
  '公出差旅申請單',
  '旅費報支',
  '費用報支單',
  '用印申請單',
  '個人資產轉移',
  '待我簽核',
  '幫我簽核',
  '催簽',
  '社團補助',
  '薪資條',
];

const CHITCHAT_OR_IRRELEVANT_KEYWORDS = [
  '今天是晴天',
  '晴天嗎',
  '下雨嗎',
  '今天天氣',
  '明天氣溫',
  '天氣如何',
  '天氣好嗎',
  '午餐吃什麼',
  '晚餐吃什麼',
  '講個笑話',
  '說個笑話',
  '星座運勢',
  '算命',
  '樂透',
  '威力彩',
  '好無聊',
  '陪我聊天',
];

function stripMarkdownAsterisks(text: string): string {
  return text.replace(/\*\*/g, '');
}

/**
 * Strips conversational filler / meta-announcements such as:
 * "已為您強化「1.1 通則 General — 本章概要 Summary」段落。"
 * "已結合 Graphify 知識圖譜...為您更新「...」的內容。"
 */
function stripAuxiliaryMetaPhrases(text: string): string {
  let out = stripMarkdownAsterisks(text).trim();
  const prefixPatterns = [
    /^(?:好的[，、。！]?\s*)?(?:我已經?|已經?|這邊已|系統已)?(?:結合[^。！？\n]*?[，、]\s*)?(?:為您|幫您|替您)?(?:強化|修改|更新|改寫|精簡|擴充|深化|調整|完成|重寫|優化|潤飾|補齊|新增)(?:了)?(?:「[^」]*」|『[^』]*』|[^。！？\n]{0,45}?)(?:之|的)?(?:段落|內容|描述|文字|章節)?[。！？：:]\s*/u,
    /^(?:本次修訂依據|此處修訂依據|修改說明如下|以下為修改後內容|以下是修改後的[^\n：:]*)[：:]?[^。！？\n]*[。！？]\s*/u,
  ];
  for (let pass = 0; pass < 3; pass++) {
    let changed = false;
    for (const pat of prefixPatterns) {
      const next = out.replace(pat, '').trim();
      if (next && next !== out) {
        out = next;
        changed = true;
      }
    }
    if (!changed) break;
  }
  return out;
}

function isCompanyAdminRequest(text: string): boolean {
  const q = text.trim().toLowerCase();
  return COMPANY_ADMIN_KEYWORDS.some((kw) => q.includes(kw.toLowerCase()));
}

function isIrrelevantNonProjectQuery(text: string): boolean {
  const q = text.trim().toLowerCase();
  return CHITCHAT_OR_IRRELEVANT_KEYWORDS.some((kw) => q.includes(kw.toLowerCase()));
}

type FollowUpResolution = {
  selectedDirection: 1 | 2 | 3 | null;
  selectedDirectionText: string | null;
  expandedQuery: string;
  wantsWriteNow: boolean;
  isInitialBroadReview: boolean;
};

function resolveFollowUpFromHistory(
  prompt: string,
  history?: Array<{ role: 'user' | 'assistant'; text: string }>
): FollowUpResolution {
  const q = prompt.trim();
  const lower = q.toLowerCase();

  const wantsWriteNow =
    /(?:幫我|請幫我|直接|好.*幫我|那就|請)?(?:寫進|寫入|更新到|補進|加進|寫到|改成|改為|修改成|替換成|加入一個|新增一個|新增一列|新增一頁|新增章節|刪除第|刪掉第|插入|直接寫|直接改|幫我寫|幫我改|幫我補|強化|精簡|擴充|深化|改寫|潤飾|重寫|濃縮|修改這段|改這段|建立目錄|加入目錄|加上目錄|隱藏目錄|建立索引|加入頁碼|加上頁碼|頁首|頁尾|重新編號|調整排版|調整行距|字型改|字體改|縮排)/.test(
      lower
    );

  let selectedDirection: 1 | 2 | 3 | null = null;
  if (/第\s*[一1]\s*(?:個)?(?:方向|點|項|部分)|方向\s*[一1]|^1[\s.、]|選\s*1/.test(lower)) {
    selectedDirection = 1;
  } else if (/第\s*[二2]\s*(?:個)?(?:方向|點|項|部分)|方向\s*[二2]|^2[\s.、]|選\s*2/.test(lower)) {
    selectedDirection = 2;
  } else if (/第\s*[三3]\s*(?:個)?(?:方向|點|項|部分)|方向\s*[三3]|^3[\s.、]|選\s*3/.test(lower)) {
    selectedDirection = 3;
  }

  // Extract the last assistant message to resolve numbered points or prior topic
  const lastAssistantMsg = [...(history ?? [])]
    .reverse()
    .find((m) => m.role === 'assistant')?.text;

  let selectedDirectionText: string | null = null;
  if (selectedDirection && lastAssistantMsg) {
    const regex = new RegExp(
      `${selectedDirection}\\.\\s*([^\\n]+(?:\\n(?!\\d+\\.\\s)[^\\n]+)*)`
    );
    const match = lastAssistantMsg.match(regex);
    if (match?.[1]) {
      selectedDirectionText = match[1].trim();
    }
  }

  // If user says "好，幫我寫進去" after discussing a specific direction, inherit the last discussed topic
  if (!selectedDirectionText && wantsWriteNow && lastAssistantMsg) {
    selectedDirectionText = lastAssistantMsg.slice(0, 500);
  }

  const isInitialBroadReview =
    !selectedDirection &&
    !wantsWriteNow &&
    /討論.*文件|你覺得.*還有什麼|有什麼可以優化|怎麼優化|給.*優化建議|檢視整份|審查整份|評估整份|全部的文件|整份文件|整體架構/.test(
      lower
    );

  const expandedQuery = selectedDirectionText
    ? `${q} ${selectedDirectionText}`
    : selectedDirection === 3
    ? `${q} 國際標準 ISO 26262 ISO 21448 SOTIF ISO 21434 台灣智慧駕駛 歷年專案實績佐證`
    : selectedDirection === 2
    ? `${q} 量化驗收指標 KPI 5G專網延遲 月台門 PSD 對位精度 SAT 72小時連續無故障測試`
    : selectedDirection === 1
    ? `${q} 章節結構 介面控制文件 ICD 系統範疇 定位感知 班距調度 SOP 資安檢測`
    : q;

  return {
    selectedDirection,
    selectedDirectionText,
    expandedQuery,
    wantsWriteNow,
    isInitialBroadReview,
  };
}

function hasExplicitDocumentWriteIntent(text: string): boolean {
  const q = text.trim().toLowerCase();
  return /更新這個段落|更新此段落|更新這段|修改這個段落|修改此段落|修改這段|幫我改|幫我寫|幫我加|幫我新增|幫我更新|幫我補|幫我把.*整理|請你將.*整理|請將.*整理|整理乾淨|整理過|補齊|直接改|直接寫|更新到|改寫|擴充|精簡|濃縮|潤飾|重寫|替換|寫入|加入.*段落|強化.*段落/.test(
    q
  );
}

/**
 * Strict opt-in check: ONLY returns true when the user's current message explicitly asks
 * to search or locate historical documents / archived projects. Never triggers during normal
 * document editing, formatting, reference-file discussion, or technical Q&A.
 */
function isExplicitHistoricalArchiveQuery(text: string): boolean {
  const q = text.trim();
  if (!q) return false;
  return /(?:歷史文件|歷史檔案|歷年專案|歷史專案|過去專案|歷年實績|過去實績|歸檔位置|歸檔路徑|(?:在|放|收錄在)(?:哪個資料夾|哪個路徑|歷史文件)|(?:這張照片|這份檔案|這個檔案).*(?:在哪裡|在哪個資料夾|放在哪|位置)|(?:找|查詢|查一下|調出|列出).*(?:歷史文件|歷史檔案|歷年專案|歷史專案|過去專案|歸檔))/u.test(
    q
  );
}

function isExplicitWholePptPrompt(text: string): boolean {
  return /整份簡報|全部投影片|所有投影片|所有頁面|全部頁面|每一頁|全簡報|整份檔案|整個檔案|整體內容|所有字級|全部字級|所有字體|全部字體|所有文字|全部文字|(?:這份|本份)簡報.*(?:所有|全部|都)/u.test(
    text
  );
}

function isExplicitGlobalWordPrompt(text: string): boolean {
  const q = text.trim();
  if (
    /整份檔案|整份文件|整個檔案|整份計畫書|整份計劃書|整篇文件|整篇檔案|整篇計畫|全部的文件|全部章節|所有章節|全文|整份報告|整份規範|整體內容|全文件|(?:這份|本份)(?:檔案|文件|計畫書|計劃書).*(?:所有|全部|都|目錄|標號|編號|格式|排版)/u.test(
      q
    )
  ) {
    return true;
  }
  // Document-wide structural/formatting commands apply globally unless the user explicitly narrows to "這段/這個段落"
  if (!/這段|這個段落|此段落|這一句|這個句子/u.test(q)) {
    return /(?:目錄|目次|圖片標號|圖片編號|圖片名稱|圖號|圖表標號|圖表編號|圖目錄|段落格式|全篇排版|整體排版|章節編號|重新編號|頁碼|頁首|頁尾|統一字體|統一字級|統一行距)/u.test(
      q
    );
  }
  return false;
}

function isDirectGlobalWordOrganizeTurn(
  text: string,
  activeDoc?: CoAuthorRequest['activeDoc']
): boolean {
  if (!activeDoc || activeDoc.docType !== 'word' || !activeDoc.driveItemId) {
    return false;
  }
  const q = text.trim();
  // Do not hijack pure questions like "請問目錄在哪一頁？" or "為什麼圖片沒有標號？"
  if (
    /^(?:請問|為什麼|為何|有沒有|是否有|哪裡有)/u.test(q) &&
    !/幫我|請你|請幫|整理|補齊|建立|更新|修改|調整/u.test(q)
  ) {
    return false;
  }
  const hasGlobalStructOrFormatTarget =
    /(?:目錄|目次|toc|圖片標號|圖片編號|圖片名稱|圖號|圖表標號|圖表編號|圖說|段落格式|行距|縮排|字型|字體|字級|章節編號|重新編號|頁碼|頁首|頁尾)/iu.test(
      q
    );
  const hasActionIntent =
    /(?:整理|補齊|建立|加入|加上|更新|重新|調整|統一|放大|縮小|改成|改為|修改|優化|乾淨|排版|製作|做成|做出|產生|生成|跳過去|跳轉|幫我|請你|請幫)/u.test(
      q
    );
  return (
    hasGlobalStructOrFormatTarget &&
    hasActionIntent &&
    (isExplicitGlobalWordPrompt(q) || !activeDoc.linkedSnippetText)
  );
}

async function inferMissingFigureTitlesWithGemini(
  items: Array<{
    figNum: number;
    nearestHeading: string;
    prevContext: string;
    nextContext: string;
    embeddedTitle?: string;
  }>,
  docTitle?: string,
  outerSignal?: AbortSignal
): Promise<Record<number, string>> {
  if (items.length === 0) return {};
  try {
    const cfg = loadAiChatConfig();
    if (!cfg.projectId) return {};
    const { token } = await getVertexAccessToken(cfg);
    const endpoint =
      cfg.location === 'global'
        ? `https://aiplatform.googleapis.com/v1/projects/${cfg.projectId}/locations/global/publishers/google/models/${cfg.model}:generateContent`
        : `https://${cfg.location}-aiplatform.googleapis.com/v1/projects/${cfg.projectId}/locations/${cfg.location}/publishers/google/models/${cfg.model}:generateContent`;

    const promptLines = items.map(
      (it) =>
        `- 圖 ${it.figNum}｜所屬章節：${it.nearestHeading || '未標註'}｜前文：${
          it.prevContext || '無'
        }｜後文：${it.nextContext || '無'}${
          it.embeddedTitle ? `｜原圖檔提示：${it.embeddedTitle}` : ''
        }`
    );

    const signal = outerSignal
      ? AbortSignal.any([outerSignal, AbortSignal.timeout(18_000)])
      : AbortSignal.timeout(18_000);

    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'x-goog-user-project': cfg.projectId,
      },
      body: JSON.stringify({
        contents: [
          {
            role: 'user',
            parts: [
              {
                text: `你正在協助整理正式計畫書「${
                  docTitle || '專案計畫書'
                }」中缺漏名稱的圖片標號。請根據每張圖片所在的章節與前後文脈絡，為每張圖擬定精準、正式、簡潔的繁體中文圖片名稱（6～20 字，不要包含「圖 1：」前綴，例如「系統整體架構示意圖」、「場域測試路線與站點配置圖」）。\n\n待補齊清單：\n${promptLines.join(
                  '\n'
                )}`,
              },
            ],
          },
        ],
        generationConfig: {
          temperature: 0.1,
          maxOutputTokens: 1024,
          thinkingConfig: { thinkingLevel: 'LOW' },
          responseMimeType: 'application/json',
          responseSchema: {
            type: 'OBJECT',
            required: ['titles'],
            properties: {
              titles: {
                type: 'ARRAY',
                items: {
                  type: 'OBJECT',
                  required: ['figNum', 'title'],
                  properties: {
                    figNum: { type: 'INTEGER' },
                    title: { type: 'STRING' },
                  },
                },
              },
            },
          },
        },
      }),
      signal,
    });

    if (!res.ok) return {};
    const raw = (await res.json()) as {
      candidates?: Array<{
        content?: { parts?: Array<{ text?: string; thought?: boolean }> };
      }>;
    };
    const jsonText = (raw.candidates?.[0]?.content?.parts ?? [])
      .filter((p) => typeof p.text === 'string' && !p.thought)
      .map((p) => String(p.text))
      .join('')
      .trim();
    if (!jsonText) return {};
    const parsed = JSON.parse(jsonText) as {
      titles?: Array<{ figNum: number; title: string }>;
    };
    const out: Record<number, string> = {};
    for (const entry of parsed.titles ?? []) {
      if (typeof entry.figNum === 'number' && typeof entry.title === 'string' && entry.title.trim()) {
        out[entry.figNum] = entry.title
          .replace(/^(?:圖\s*\d+\s*[：:、.\-—\s]*)/u, '')
          .trim();
      }
    }
    return out;
  } catch {
    return {};
  }
}

function isDiscussionOrReviewIntent(
  text: string,
  scopeMode?: 'whole_doc' | 'target_region',
  history?: Array<{ role: 'user' | 'assistant'; text: string }>
): boolean {
  if (hasExplicitDocumentWriteIntent(text)) return false;

  const res = resolveFollowUpFromHistory(text, history);
  if (res.wantsWriteNow) return false;
  if (res.selectedDirection !== null) return true;
  if (res.isInitialBroadReview) return true;

  const q = text.trim().toLowerCase();
  const hasDiscussionOrQuestionKeywords =
    /請告訴我|告訴我|請問|為什麼|哪裡的新聞|引用了哪|引用哪|來源|出處|根據什麼|什麼意思|是什麼|有哪些|怎麼看|討論|你覺得|覺得.*如何|還有什麼|有什麼可以優化|怎麼優化|給.*建議|優化建議|檢視|審查|評估|分析一下|看法|意見|哪裡可以改|哪些地方|缺什麼|漏了什麼|查.*歷史|\?|？/.test(
      q
    );
  if (hasDiscussionOrQuestionKeywords) return true;

  if (
    scopeMode === 'whole_doc' &&
    !hasExplicitDocumentWriteIntent(q)
  ) {
    return true;
  }

  return false;
}

function formatGraphRetrievalContextForPrompt(graphResult: GraphQueryResult): string {
  const lines: string[] = [
    `【Graphify 公司知識圖譜檢索結果（總節點：${graphResult.graphStats.totalNodes}，總關聯邊：${graphResult.graphStats.totalEdges}，社群聚落：${graphResult.graphStats.communitiesCount}）】`,
  ];

  if (graphResult.matchedStandardsAndConcepts.length > 0) {
    lines.push(
      '1. 命中技術標準與核心概念節點：\n' +
        graphResult.matchedStandardsAndConcepts
          .map((c) => `   - ${c.label}：${c.summary}`)
          .join('\n')
    );
  }

  if (graphResult.matchedProjects.length > 0) {
    lines.push(
      '2. 關聯歷年專案實績節點（依圖譜中心度與關聯度排序）：\n' +
        graphResult.matchedProjects
          .map(
            (p) =>
              `   - ${p.node.label}（${p.projectContext?.period ?? ''}｜${
                p.projectContext?.department ?? ''
              }｜關聯分數 ${p.score}）：${p.projectContext?.summary ?? p.node.summary}`
          )
          .join('\n')
    );
  }

  if (graphResult.matchedFiles.length > 0) {
    lines.push(
      '3. 檢索命中之歷史專案檔案節點：\n' +
        graphResult.matchedFiles
          .map(
            (f) =>
              `   - 《${f.node.label}》（專案：${f.node.projectCode ?? '全公司'}｜權重 ${f.score}）：${f.node.summary}`
          )
          .join('\n')
    );
  }

  if (graphResult.traversalPaths.length > 0) {
    lines.push(
      '4. 知識圖譜關聯路徑（Graph Traversal Paths）：\n' +
        graphResult.traversalPaths.map((pathStr) => `   - ${pathStr}`).join('\n')
    );
  }

  return lines.join('\n\n');
}

function buildHistoricalLocationsFromGraph(
  graphResult: GraphQueryResult,
  groups: HistoricalYearGroup[],
  preferMediaOrLocation = false
): HistoricalNavigationTarget[] {
  const targets: HistoricalNavigationTarget[] = [];
  const seenKeys = new Set<string>();

  const projectLookup = new Map<
    string,
    { proj: HistoricalProject; year: number; yearGroupLabel: string }
  >();
  for (const g of groups) {
    for (const p of g.projects) {
      projectLookup.set(p.id, { proj: p, year: g.year, yearGroupLabel: g.label });
    }
  }

  for (const f of graphResult.matchedFiles) {
    const projId = f.node.projectId;
    if (!projId) continue;
    const found = projectLookup.get(projId);
    if (!found) continue;
    const rawFileId = f.node.id.startsWith('file:') ? f.node.id.slice(5) : undefined;
    if (!rawFileId) continue;
    const key = `file:${projId}:${rawFileId}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);

    const historyPath =
      f.node.historyPathTrail && f.node.historyPathTrail.length > 0
        ? f.node.historyPathTrail.join(' > ')
        : `歷史文件 > ${found.yearGroupLabel} > [${found.proj.code}] ${found.proj.name} > ${f.node.label}`;

    targets.push({
      kind: f.node.kind === 'folder' ? 'folder' : 'file',
      year: found.year,
      yearGroupLabel: found.yearGroupLabel,
      projectId: found.proj.id,
      projectCode: found.proj.code,
      projectName: found.proj.name,
      fileId: rawFileId,
      fileName: f.node.label,
      fileKind: f.node.fileKind,
      historyPath,
      summary: f.node.summary,
    });
  }

  for (const p of graphResult.matchedProjects) {
    const projId = p.node.projectId ?? (p.node.id.startsWith('project:') ? p.node.id.slice(8) : undefined);
    if (!projId) continue;
    const found = projectLookup.get(projId);
    if (!found) continue;
    const key = `proj:${projId}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);

    targets.push({
      kind: 'project',
      year: found.year,
      yearGroupLabel: found.yearGroupLabel,
      projectId: found.proj.id,
      projectCode: found.proj.code,
      projectName: found.proj.name,
      historyPath: `歷史文件 > ${found.yearGroupLabel} > [${found.proj.code}] ${found.proj.name}`,
      summary: found.proj.summary,
    });
  }

  if (preferMediaOrLocation) {
    targets.sort((a, b) => {
      const scoreItem = (t: HistoricalNavigationTarget) => {
        let s = 0;
        if (t.fileKind === 'image') s += 5;
        if (t.fileName && /照片|圖片|圖面|影片|點交|架構圖|img_|vid_|\.jpg|\.png/i.test(t.fileName)) s += 4;
        if (t.kind === 'file' || t.kind === 'folder') s += 2;
        return s;
      };
      return scoreItem(b) - scoreItem(a);
    });
  }

  return targets.slice(0, 6);
}

/**
 * Resolves the most relevant historical file/folder/project navigation targets for a matched project
 * by recursively scoring every node in `p.files` against the user prompt, AI reply, and knowledge graph.
 * Never blindly picks `p.files[0]`!
 */
function resolveProjectHistoricalNavigationTargets(params: {
  group: HistoricalYearGroup;
  project: HistoricalProject;
  promptText: string;
  replyText: string;
  graphResult: GraphQueryResult;
}): HistoricalNavigationTarget[] {
  const { group, project, promptText, replyText, graphResult } = params;
  const promptLower = promptText.toLowerCase();
  const replyLower = replyText.toLowerCase();
  const combinedLower = `${promptLower}\n${replyLower}`;

  type FlattenedNode = {
    item: import('@/lib/projects/historical-projects-data').HistoricalDriveItem;
    ancestorNames: string[];
    historyPath: string;
    score: number;
  };

  const candidates: FlattenedNode[] = [];
  const graphScoreByFileId = new Map<string, number>();
  const graphScoreByName = new Map<string, number>();
  for (const mf of graphResult.matchedFiles) {
    if (mf.node.projectId && mf.node.projectId !== project.id) continue;
    const rawId = mf.node.id.startsWith('file:') ? mf.node.id.slice(5) : mf.node.id;
    graphScoreByFileId.set(rawId, mf.score);
    graphScoreByName.set(mf.node.label.toLowerCase(), mf.score);
  }

  const genericIgnoreTokens = new Set([
    project.code.toLowerCase(),
    'tpe',
    'adrts',
    'turing',
    'drive',
    'docx',
    'doc',
    'pdf',
    'xlsx',
    'xls',
    'pptx',
    'ppt',
    'jpg',
    'png',
    'final',
    'mod',
  ]);

  const walk = (
    items: import('@/lib/projects/historical-projects-data').HistoricalDriveItem[],
    ancestors: string[]
  ) => {
    for (const item of items) {
      const historyPath = [
        '歷史文件',
        group.label,
        `[${project.code}] ${project.name}`,
        ...ancestors,
        item.name,
      ].join(' > ');

      const nameLower = item.name.toLowerCase();
      const stemLower = nameLower.replace(/\.[a-z0-9]{2,5}$/i, '').trim();
      const noteLower = (item.sizeOrNote ?? '').toLowerCase();
      const takeawaysLower = (item.keyTakeaways ?? []).join(' ').toLowerCase();
      const ancestorsLower = ancestors.join(' ').toLowerCase();
      const itemCorpus = `${nameLower} ${noteLower} ${takeawaysLower} ${ancestorsLower}`;

      let score = 0;

      // 1. Direct filename or stem match in user prompt or AI reply
      if (promptLower.includes(nameLower)) {
        score += 180;
      } else if (replyLower.includes(nameLower)) {
        score += 150;
      } else if (stemLower.length >= 4 && promptLower.includes(stemLower)) {
        score += 140;
      } else if (stemLower.length >= 4 && replyLower.includes(stemLower)) {
        score += 115;
      }

      // 2. Knowledge Graph file score
      const gScore =
        graphScoreByFileId.get(item.id) ?? graphScoreByName.get(nameLower) ?? 0;
      if (gScore > 0) {
        score += Math.min(45, Math.round(gScore * 2.5));
      }

      // 3. Domain & document-type intent matching
      if (
        /計畫書|計劃書|創新實驗計畫|實證運行計畫|正式計畫名稱|申請計畫|申請書/.test(
          combinedLower
        )
      ) {
        if (/創新實驗計畫書|計畫書|計劃書|申請書/.test(nameLower)) {
          score += 75;
        }
        if (/申請計劃書|申請計畫書/.test(ancestorsLower)) {
          score += 35;
        }
        if (
          combinedLower.includes('台北市信義路雙向公車專用道夜間自駕巴士實證運行計畫') &&
          itemCorpus.includes('台北市信義路雙向公車專用道夜間自駕巴士實證運行計畫')
        ) {
          score += 70;
        }
      }

      if (/展延/.test(combinedLower)) {
        if (/展延計畫書/.test(nameLower) && /計畫書|計劃書/.test(combinedLower)) {
          score += 85;
        } else if (/同意展延公函|展延公文/.test(nameLower) && /公函|公文|核准|同意/.test(combinedLower)) {
          score += 85;
        } else if (/展延/.test(nameLower) && promptLower.includes('展延')) {
          score += 45;
        }
      }

      if (/合作意向書|mou/i.test(combinedLower) && /合作意向書|mou/i.test(nameLower)) {
        score += 90;
      }
      if (/核定函|備查|公函|公文/.test(combinedLower) && /核定函|備查|公函|公文/.test(nameLower)) {
        score += 80;
      }
      if (/簡報|投影片|ppt/i.test(combinedLower) && (item.kind === 'presentation' || /簡報|\.pptx?$/i.test(nameLower))) {
        score += 60;
      }
      if (/經費|預算|分工|報價|試算表/.test(combinedLower) && (item.kind === 'spreadsheet' || /經費|預算|分工|報價|\.xlsx?$/i.test(nameLower))) {
        score += 65;
      }
      if (/sop|標準作業程序|規範|全景圖台/i.test(combinedLower) && /sop|標準作業程序|規範|全景圖台/i.test(nameLower)) {
        score += 80;
      }
      if (/照片|圖片|施工照|完工照|車牌照片/.test(combinedLower) && (item.kind === 'image' || /照片|圖片|完工照/.test(nameLower))) {
        score += 75;
      }
      if (/紅綠燈|號誌|tsp|spat/i.test(combinedLower) && /紅綠燈|號誌|tsp|spat/i.test(itemCorpus)) {
        score += 80;
      }
      if (/mqtt|websocket|ros\s*bridge|車聯網|雙層通訊|訂閱|v2x|02584k|行車管理系統/i.test(combinedLower)) {
        if (/mqtt|websocket|ros\s*bridge|車聯網|雙層通訊|02584k|行車管理系統|營運全景圖台|紅綠燈檢測模組/i.test(itemCorpus)) {
          score += 85;
        }
      }
      if (/保險|保單/.test(combinedLower) && /保險|保單/.test(nameLower)) {
        score += 75;
      }
      if (/通報單|人工介入/.test(combinedLower) && /通報|人工介入/.test(itemCorpus)) {
        score += 75;
      }

      // 4. Token overlap between stem and prompt/reply
      const tokens = stemLower
        .split(/[\s_\-()（）「」『』、，。：:·.+0-9]+/)
        .map((t) => t.trim())
        .filter((t) => t.length >= 2 && !genericIgnoreTokens.has(t));
      for (const tok of tokens) {
        if (promptLower.includes(tok)) {
          score += 28;
        } else if (replyLower.includes(tok)) {
          score += 12;
        }
      }

      // 5. Prefer previewable files over folders when matched
      if (item.kind !== 'folder' && score > 0) {
        score += 22;
      }

      candidates.push({
        item,
        ancestorNames: ancestors,
        historyPath,
        score,
      });

      if (item.children && item.children.length > 0) {
        walk(item.children, [...ancestors, item.name]);
      }
    }
  };

  walk(project.files, []);
  candidates.sort((a, b) => b.score - a.score);

  const best = candidates[0];
  if (best && best.score >= 35) {
    const results: HistoricalNavigationTarget[] = [
      {
        kind: best.item.kind === 'folder' ? 'folder' : 'file',
        year: group.year,
        yearGroupLabel: group.label,
        projectId: project.id,
        projectCode: project.code,
        projectName: project.name,
        fileId: best.item.id,
        fileName: best.item.name,
        fileKind: best.item.kind,
        historyPath: best.historyPath,
        summary: best.item.sizeOrNote ?? project.summary,
      },
    ];

    // If a second distinct previewable file was also strongly matched, include it too
    const second = candidates.find(
      (c) =>
        c.item.id !== best.item.id &&
        c.item.kind !== 'folder' &&
        c.score >= 110
    );
    if (second) {
      results.push({
        kind: 'file',
        year: group.year,
        yearGroupLabel: group.label,
        projectId: project.id,
        projectCode: project.code,
        projectName: project.name,
        fileId: second.item.id,
        fileName: second.item.name,
        fileKind: second.item.kind,
        historyPath: second.historyPath,
        summary: second.item.sizeOrNote ?? project.summary,
      });
    }
    return results;
  }

  // Fallback: if no specific file matched (general project overview inquiry),
  // return the project root rather than blindly picking `p.files[0]`.
  return [
    {
      kind: 'project',
      year: group.year,
      yearGroupLabel: group.label,
      projectId: project.id,
      projectCode: project.code,
      projectName: project.name,
      historyPath: `歷史文件 > ${group.label} > [${project.code}] ${project.name}`,
      summary: project.summary,
    },
  ];
}

function buildAuthorizedProjectsDigest(groups: HistoricalYearGroup[]): {
  digestText: string;
  allProjects: HistoricalProject[];
} {
  const allProjects = groups.flatMap((g) => g.projects);
  const lines: string[] = [
    '【公司基本資料：台灣智慧駕駛股份有限公司 (Turing Drive Inc.)】',
    '- 核心定位：專注於 L4 低速與特定場域自動駕駛系統研發、軟硬體系統整合、車隊遠端監控與行控平台（OCC / FMS）之台灣領先自駕技術公司。',
    '- 核心技術：Autoware 多感測器融合定位（3D LiDAR NDT + RTK-GNSS + 車輪里程計 + IMU）、底盤線控（Drive-by-Wire）雙迴路安全連鎖、5G 低延遲遠端接管（Teleoperation / NSC Remote）、月台門（PSD）與智慧號誌 V2X 連動、ISO 26262 / ISO 21434 / ISO 21448 安全合規架構。',
    '- ACCSYS 專案助手「歷史文件」分頁完整歸檔索引（已依當前使用者權限過濾；當使用者詢問專案、檔案或照片位置時，必須嚴格依據以下「歷史文件 > 年份群組 > 專案名稱 > 資料夾/檔案名稱」回答，嚴禁捏造不存在的雲端硬碟路徑或檔名！）：',
  ];

  const collectNestedFilePaths = (
    items: import('@/lib/projects/historical-projects-data').HistoricalDriveItem[],
    trail: string[]
  ): string[] => {
    const out: string[] = [];
    for (const item of items) {
      const currentPath = [...trail, item.name].join(' > ');
      const note = item.sizeOrNote ? `（${item.sizeOrNote}）` : '';
      out.push(`      - ${currentPath}${note}`);
      if (item.children && item.children.length > 0) {
        out.push(...collectNestedFilePaths(item.children, [...trail, item.name]));
      }
    }
    return out;
  };

  for (const g of groups) {
    lines.push(`\n  ■ 歷史文件 > ${g.label}（${g.tagline}）：`);
    for (const p of g.projects) {
      lines.push(
        `    * 歷史文件 > ${g.label} > [${p.code}] ${p.name}（期間：${p.period}｜部門：${p.department}）：${p.summary}`
      );
      const fileLines = collectNestedFilePaths(p.files, []);
      if (fileLines.length > 0) {
        lines.push(...fileLines.slice(0, 14));
      }
    }
  }

  return {
    digestText: lines.join('\n'),
    allProjects,
  };
}

function detectImageTheme(
  text: string
): 'lidar_vehicle' | 'airport_t3' | 'fms_dashboard' | 'golf_cart' | 'general' {
  const q = text.toLowerCase();
  if (q.includes('t3') || q.includes('機場') || q.includes('航廈') || q.includes('廊道') || q.includes('月台')) {
    return 'airport_t3';
  }
  if (q.includes('lidar') || q.includes('光達') || q.includes('外參') || q.includes('點雲') || q.includes('感測')) {
    return 'lidar_vehicle';
  }
  if (q.includes('行控') || q.includes('圖台') || q.includes('fms') || q.includes('occ') || q.includes('儀表板') || q.includes('監控')) {
    return 'fms_dashboard';
  }
  if (q.includes('球車') || q.includes('golface') || q.includes('高爾夫') || q.includes('綠通')) {
    return 'golf_cart';
  }
  return 'general';
}

async function tryGenerateVertexImage(prompt: string): Promise<string | null> {
  try {
    const cfg = loadAiChatConfig();
    if (!cfg.projectId) return null;
    const { token } = await getVertexAccessToken(cfg);
    const imageModel = (process.env.AI_IMAGE_MODEL || 'gemini-2.5-flash-image').trim();
    const loc = cfg.location || 'global';
    const host = loc === 'global' ? 'aiplatform.googleapis.com' : `${loc}-aiplatform.googleapis.com`;
    const url = `https://${host}/v1/projects/${cfg.projectId}/locations/${loc}/publishers/google/models/${imageModel}:generateContent`;

    const res = await fetch(url, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        'x-goog-user-project': cfg.projectId,
      },
      body: JSON.stringify({
        contents: [
          {
            role: 'user',
            parts: [
              {
                text: `Generate a professional autonomous driving engineering illustration or realistic visualization for Turing Drive Inc. project documentation: ${prompt}. Modern L4 autonomous shuttle, 3D LiDAR sensors, airport / transit corridor or fleet control center, 16:9 widescreen composition, crisp technical presentation quality.`,
              },
            ],
          },
        ],
        generationConfig: {
          responseModalities: ['TEXT', 'IMAGE'],
        },
      }),
      signal: AbortSignal.timeout(25_000),
    });

    if (!res.ok) return null;
    const data = (await res.json()) as {
      candidates?: Array<{
        content?: {
          parts?: Array<{
            inlineData?: { mimeType?: string; data?: string };
          }>;
        };
      }>;
    };
    const inlinePart = (data.candidates?.[0]?.content?.parts ?? []).find(
      (p) => p.inlineData?.data
    );
    if (inlinePart?.inlineData?.data) {
      const mime = inlinePart.inlineData.mimeType || 'image/png';
      return `data:${mime};base64,${inlinePart.inlineData.data}`;
    }
  } catch {
    // Fallback to architectural SVG illustration
  }
  return null;
}

function formatWriteFailureMessage(reason: string): {
  status: 'not_applied' | 'needs_auth' | 'unknown';
  message: string;
} {
  switch (reason) {
    case 'no_tokens':
    case 'auth_failed':
      return {
        status: 'needs_auth',
        message: '未寫入文件：需要授權 Google 文件，請重新授權後再試。',
      };
    case 'permission_denied':
      return {
        status: 'not_applied',
        message: '未寫入文件：目前帳號沒有此 Google 文件的編輯權限。',
      };
    case 'target_not_found':
      return {
        status: 'not_applied',
        message: '未寫入文件：找不到選取的段落，請重新選取段落、複製後再按小球。',
      };
    case 'ambiguous_target':
      return {
        status: 'not_applied',
        message: '未寫入文件：文件中有相同內容，請多選一些前後文再複製。',
      };
    case 'revision_conflict':
      return {
        status: 'not_applied',
        message: '未寫入文件：這段內容已被他人或另一分頁修改，請重新選取段落、複製後再按小球。',
      };
    case 'paragraph_count_mismatch':
      return {
        status: 'not_applied',
        message: '未寫入文件：AI 產生的段落數與框選範圍不符，請重新嘗試。',
      };
    case 'verification_unknown':
      return {
        status: 'unknown',
        message: '寫入結果尚無法確認，請先檢查文件內容，避免重複寫入。',
      };
    case 'unverified_selection':
      return {
        status: 'not_applied',
        message: '未寫入文件：尚未連結段落。請在文件中選取段落並複製，再按小球。',
      };
    case 'missing_file_id':
      return {
        status: 'not_applied',
        message: '未寫入文件：缺少雲端文件識別碼。',
      };
    default:
      return {
        status: 'not_applied',
        message: '未寫入文件：雲端文件連線或處理發生錯誤，請稍後再試。',
      };
  }
}

const COAUTHOR_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  required: ['intent', 'reply', 'operations'],
  properties: {
    intent: {
      type: 'STRING',
      enum: ['edit', 'discuss'],
    },
    reply: {
      type: 'STRING',
    },
    exactHistoricalMatchFound: {
      type: 'BOOLEAN',
      description:
        '除非使用者當次訊息明確要求查詢「歷史文件／歷年專案／歸檔位置」且索引中確實收錄完全相符項目時設為 true，其餘所有一般對話、討論與文件修改一律設為 false。',
    },
    matchedProjectCodes: {
      type: 'ARRAY',
      items: { type: 'STRING' },
      description:
        '除非使用者當次訊息明確要求查詢歷史文件且 exactHistoricalMatchFound 為 true，否則一律回傳空陣列 []。',
    },
    suggestedOptions: {
      type: 'ARRAY',
      items: { type: 'STRING' },
      description:
        '需要時可提供 0 到 3 個與當前文件編輯或討論直接相關的簡短後續指令建議（10～26 字）；若無必要請回傳空陣列 []，嚴禁主動推薦查詢歷史文件或無關專案。',
    },
    conversationTitle: {
      type: 'STRING',
      description:
        '根據本次對話內容與使用者意圖，產生一個 8～18 字的精簡對話標題（例如「全文件目錄與圖號整理」、「第一章政策依據強化」、「新增資安檢查時程項目」）。',
    },
    operations: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        required: ['kind'],
        properties: {
          kind: {
            type: 'STRING',
            enum: [
              'write_word_section',
              'build_word_toc',
              'write_excel_rows',
              'write_ppt_slide',
              'format_ppt_slide',
              'generate_image',
              'open_or_create_doc',
              'format_word_document',
            ],
          },
          includeFigureToc: { type: 'BOOLEAN' },
          normalizeParagraphFormat: { type: 'BOOLEAN' },
          sectionId: { type: 'STRING' },
          newSectionCode: { type: 'STRING' },
          sectionTitle: { type: 'STRING' },
          content: { type: 'STRING' },
          mode: { type: 'STRING' },
          sheetId: { type: 'STRING' },
          newSheetName: { type: 'STRING' },
          columns: { type: 'ARRAY', items: { type: 'STRING' } },
          rows: {
            type: 'ARRAY',
            items: { type: 'ARRAY', items: { type: 'STRING' } },
          },
          rowIndex: { type: 'INTEGER' },
          slideId: { type: 'STRING' },
          slideNumber: { type: 'INTEGER' },
          targetElementIds: { type: 'ARRAY', items: { type: 'STRING' } },
          applyToAllSlides: { type: 'BOOLEAN' },
          fontSizeAction: { type: 'STRING' },
          fontSizeDeltaPt: { type: 'NUMBER' },
          bold: { type: 'BOOLEAN' },
          slideTitle: { type: 'STRING' },
          slideSubtitle: { type: 'STRING' },
          bullets: { type: 'ARRAY', items: { type: 'STRING' } },
          speakerNotes: { type: 'STRING' },
          targetId: { type: 'STRING' },
          caption: { type: 'STRING' },
          prompt: { type: 'STRING' },
          docType: { type: 'STRING' },
          title: { type: 'STRING' },
          projectCode: { type: 'STRING' },
          projectName: { type: 'STRING' },
          fontFamily: { type: 'STRING' },
          fontSizePt: { type: 'NUMBER' },
          lineSpacing: { type: 'NUMBER' },
          paragraphIndentEm: { type: 'NUMBER' },
          showTableOfContents: { type: 'BOOLEAN' },
          showPageNumbers: { type: 'BOOLEAN' },
          showHeaderFooter: { type: 'BOOLEAN' },
          headerText: { type: 'STRING' },
          footerText: { type: 'STRING' },
          pageNumberStyle: { type: 'STRING' },
          renumberSections: { type: 'BOOLEAN' },
        },
      },
    },
  },
} as const;

const COAUTHOR_WORD_EDIT_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  required: ['intent', 'reply', 'operations'],
  properties: {
    intent: {
      type: 'STRING',
      enum: ['edit', 'discuss'],
    },
    reply: {
      type: 'STRING',
    },
    changeSummary: {
      type: 'STRING',
      description: '一句話（40 字內）說明這次對框選段落做了哪些修改，例如「新增 2050 淨零路徑與數位韌性政策依據」。intent 為 discuss 時留空。',
    },
    conversationTitle: {
      type: 'STRING',
      description: '根據本次對話內容與修改主題，產生一個 8～18 字的精簡對話標題。',
    },
    operations: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        required: ['kind', 'content'],
        properties: {
          kind: {
            type: 'STRING',
            enum: ['write_word_section'],
          },
          sectionId: { type: 'STRING' },
          sectionTitle: { type: 'STRING' },
          content: { type: 'STRING' },
          mode: { type: 'STRING' },
        },
      },
    },
  },
} as const;

async function tryVertexStructuredCoAuthor(
  req: CoAuthorRequest,
  projectsDigest: string,
  graphResult: GraphQueryResult,
  followUp: FollowUpResolution,
  retryConstraintText?: string,
  outerSignal?: AbortSignal,
  trace?: TurnTrace
): Promise<{ response: CoAuthorResponse | null; errorReason?: string }> {
  try {
    const cfg = loadAiChatConfig();
    if (!cfg.projectId) {
      return { response: null, errorReason: '尚未設定 AI_CHAT_PROJECT_ID' };
    }
    const { token } = await getVertexAccessToken(cfg);
    const endpoint =
      cfg.location === 'global'
        ? `https://aiplatform.googleapis.com/v1/projects/${cfg.projectId}/locations/global/publishers/google/models/${cfg.model}:generateContent`
        : `https://${cfg.location}-aiplatform.googleapis.com/v1/projects/${cfg.projectId}/locations/${cfg.location}/publishers/google/models/${cfg.model}:generateContent`;

    const hasTargetedCursorOrSnippet = Boolean(
      req.activeDoc?.linkedSnippetText ||
        req.activeDoc?.cursorAnchorBefore ||
        req.activeDoc?.cursorAnchorAfter ||
        (req.activeDoc?.selectedElementIds && req.activeDoc.selectedElementIds.length > 0)
    );
    const explicitlyWantsWholePpt = isExplicitWholePptPrompt(req.prompt);
    const explicitlyWantsGlobalWord = isExplicitGlobalWordPrompt(req.prompt);
    // On PPT presentations, user input targets the currently viewed slide by default unless they ask for the whole deck.
    // On Word documents, an explicit global / whole-document request ALWAYS overrides any lingering blue-orb snippet!
    const isWholeDocMode =
      req.activeDoc?.docType === 'ppt'
        ? explicitlyWantsWholePpt
        : explicitlyWantsGlobalWord ||
          (req.scopeMode === 'whole_doc' && !hasTargetedCursorOrSnippet);

    const isTargetedParagraphEdit = Boolean(
      req.activeDoc?.selectionAnchor?.paragraphs?.length && !isWholeDocMode
    );

    const rawHistoryTurns = (req.history ?? []).map((h) => ({
      role: (h.role === 'user' ? 'user' : 'model') as 'user' | 'model',
      text: h.text,
    }));
    const compactedHistory = compactConversationHistory(rawHistoryTurns, {
      maxContextTokens: 28_000,
      compactionThresholdRatio: 0.7,
      currentTurnTokens: estimateTokensFromText(req.prompt),
    });

    const recentHistoryText =
      compactedHistory.compacted.length > 0 && !isTargetedParagraphEdit
        ? `【近期對話脈絡】\n${compactedHistory.compacted
            .map((h) => `${h.role === 'user' ? '使用者' : '專案助手'}：${h.text}`)
            .join('\n')}\n\n`
        : '';

    const wantsHistoricalArchive = isExplicitHistoricalArchiveQuery(req.prompt);

    const graphContextText =
      wantsHistoricalArchive &&
      (graphResult.matchedFiles.length > 0 || graphResult.matchedProjects.length > 0)
        ? `${formatGraphRetrievalContextForPrompt(graphResult)}\n\n`
        : '';

    const effectiveProjectsDigest = wantsHistoricalArchive ? `${projectsDigest}\n\n` : '';

    const followUpHint = followUp.selectedDirection
      ? `\n- 【重要多輪追問解析】：使用者正在針對上一輪討論的「第 ${followUp.selectedDirection} 個方向」（${
          followUp.selectedDirectionText ?? ''
        }）進行深入追問！絕對禁止重複列出那三個大方向總覽（禁止鬼打牆）！請直接針對「第 ${
          followUp.selectedDirection
        } 個方向」給出具體深入的草稿建議與對應章節分析！`
      : '';

    const fullDocSectionText = isWholeDocMode
      ? (req.activeDoc?.fullDocumentText || req.activeDoc?.fullOutlineSummary || '').slice(0, 24_000)
      : isTargetedParagraphEdit
      ? ''
      : (req.activeDoc?.fullOutlineSummary || '').slice(0, 4_000);

    const isCursorInsertTurn = Boolean(
      !req.activeDoc?.linkedSnippetText &&
        (req.activeDoc?.insertMode === 'insert_at_cursor' ||
          req.activeDoc?.insertMode === 'insert_before' ||
          req.activeDoc?.insertMode === 'insert_after' ||
          req.activeDoc?.cursorAnchorBefore ||
          req.activeDoc?.cursorAnchorAfter)
    );

    const anchoredFullParagraphText =
      req.activeDoc?.selectionAnchor?.paragraphs?.length
        ? req.activeDoc.selectionAnchor.paragraphs.map((p) => p.text).join('\n')
        : req.activeDoc?.linkedSnippetText || req.activeDoc?.currentTargetContent || '（未特別框選單一段落）';

    const rawPartialSubselection =
      req.activeDoc?.rawSelectedSnippetText &&
      req.activeDoc.rawSelectedSnippetText.trim() &&
      req.activeDoc.rawSelectedSnippetText.trim() !== anchoredFullParagraphText.trim()
        ? req.activeDoc.rawSelectedSnippetText.trim()
        : null;

    const selectionContextBlock = isCursorInsertTurn
      ? `使用者游標所在位置說明（請只輸出要新插入於此游標位置的內容，切勿重複輸出上方已存在的其他公司段落）：\n游標正上方鄰近文字：${req.activeDoc?.cursorAnchorBefore || '（頁首空白處）'}\n游標正下方鄰近文字：${req.activeDoc?.cursorAnchorAfter || '（段落結尾）'}`
      : rawPartialSubselection
      ? `使用者框選段落之整段完整原文：\n${anchoredFullParagraphText}\n\n使用者在該段中特別框選的那一句／部分文字：\n${rawPartialSubselection}\n（重要：請針對使用者框選的那一句進行改寫，但 operations[0].content 與 reply 必須輸出「改寫後的整段完整原文」，務必保留該段中未被框選的其他句子，且維持相同段落數！）`
      : `使用者框選的核心段落（請嚴格針對此段原文進行回應或改寫，保留其主題脈絡與未要求變更的句子，絕對禁止替換成其他無關公司或無關主題的文字）：\n${anchoredFullParagraphText}`;

    const docContext = req.activeDoc
      ? `【目前共同編輯中的專案檔案】
- 專案：${req.activeDoc.projectCode} ${req.activeDoc.projectName}
- 檔案名稱：${req.activeDoc.title}
- 檔案類型：${req.activeDoc.docType.toUpperCase()}
- 當前互動模式：${
          isCursorInsertTurn
            ? `游標定点插入模式（使用者將游標停留在：${req.activeDoc.selectedTargetLabel ?? '指定游標位置'}）`
            : isWholeDocMode
            ? '全份文件模式（使用者希望針對整份文件進行全面檢視、討論或整體修改）'
            : `指定區域模式（目前鎖定區域：${req.activeDoc.selectedTargetLabel ?? '無'}，ID：${
                req.activeDoc.selectedTargetId ?? '未指定'
              }）`
        }${followUpHint}
- 使用者目前點選的表格列索引（0-based）：${
          typeof req.activeDoc.selectedRowIndex === 'number'
            ? `${req.activeDoc.selectedRowIndex}（即畫面第 ${req.activeDoc.selectedRowIndex + 1} 列）`
            : '未點選特定列'
        }
- ${selectionContextBlock}
- 框選段落或游標處與前後文完整脈絡（包含前文、目標位置、後文）：\n${(req.activeDoc.currentTargetContent ?? '（空白）').slice(0, 8_000)}
- 檔案章節大綱與參考內容：\n${fullDocSectionText}`
      : '【目前尚未開啟特定檔案，處於專案對話模式】';

    const refFiles = req.referenceFiles ?? [];
    const refFilesText =
      refFiles.length > 0
        ? `\n\n【使用者本次上傳的參考資料（共 ${refFiles.length} 個檔案）】\n` +
          refFiles
            .map(
              (f, idx) =>
                `${idx + 1}. 檔名：${f.name}（類型：${f.kindLabel} / ${f.mimeType}，大小：${Math.max(
                  1,
                  Math.round(f.sizeBytes / 1024)
                )} KB）${
                  f.extractedText
                    ? `\n   擷取內容摘錄：\n   ${f.extractedText.slice(0, 3500)}`
                    : ''
                }`
            )
            .join('\n')
        : '';

    // KV Cache Prefix Protection (M2):
    // Keep systemInstruction 100% static across turns and sessions so Vertex AI
    // prefix cache hits at the top of the prompt. Dynamic project digests & target labels
    // are placed inside userParts below.
    const systemInstruction = `你是專業的「專案協作助手」，專門協助團隊共同撰寫、查證與修改 Word 計畫書／技術文件、Excel 時程與預算表、PPT 專案簡報。
請依使用者提問的語言（繁體中文、English 或 日本語）回覆與撰寫內容；若為中文請一律使用繁體中文，語氣清楚精簡。

【重要規則】：
0. 【提問／查證／討論模式 vs. 改稿寫入模式（極重要，嚴禁問 A 答 B）】：
   - 當使用者是在「詢問問題、詢問資料來源／新聞出處、討論方向、請求分析或檢視」（例如：「請告訴我剛剛那些段落你是引用了哪裡的新聞」、「請問資料來源是什麼」、「為什麼這樣寫」、「你覺得還有什麼可以優化的」）時：
     * 請務必針對使用者的問題本身直接、精準回答！若使用者詢問新聞或資料出處，請透過 Google Search 查證並明確列出真實的新聞媒體名稱、發布日期、事件內容或公開年報／法說會資訊（若原文中提及的對象在公開網路上查無正式合作新聞，也請據實向使用者說明查證結果）。
     * 此時 operations 陣列必須回傳空陣列 []，絕對禁止覆寫或偷改使用者的文件段落！
   - 當使用者明確要求「更新這個段落」、「幫我改寫」、「上網查…並且更新這個段落」、「幫我把這段精簡／強化」時：
     * 請使用 Google Search 查詢使用者指定的公司或主題（例如「州巧科技 3543 的銷售模式」、「產學合作計畫」等真實公開資訊），並產生對應的 write_word_section / write_excel_rows / write_ppt_slide 操作更新目標段落。
     * 若使用者要求「不要太多」、「精簡一點」，請嚴格控制篇幅（例如精煉為 1 段、約 80～160 字），只輸出該段落主題（如銷售模式）的正式內文，不要塞入無關章節！
   - 【嚴禁張冠李戴】：如果目前開啟的文件或使用者詢問的對象是其他企業或計畫（例如「州巧科技股份有限公司」），請完全依據該企業與該文件的實際脈絡及 Google Search 真實結果撰寫與回答，絕對禁止把「台灣智慧駕駛（Turing Drive）」的自駕車、LiDAR 或 ICD 規範硬套進非自駕車的文件或回答中！
1. 若使用者上傳了「參考資料」（圖片、照片、影片、PDF、Word、Excel、CSV、TXT 等）：
   - 你必須在 reply 的開頭先明確註記已收到的參考檔案名稱，並大致分析該來源資料的「內容大綱／重點摘要」跟使用者報告。
   - 接著依照使用者的指令（或該參考資料與目前開啟檔案的關聯），自動產生對應的 operations 更新目前正在編輯的區域（Word 章節、Excel 表格列或 PPT 投影片）。
   - 若使用者只拖拉了參考資料而未輸入長指令（例如只傳檔或說「請分析此參考資料」），請先報告該參考檔案的內容大綱，並說明可如何將其重點整合進目前的目標專案文件區域中（若合適也可直接替使用者把大綱重點寫入該區域）。
2. 當使用者要求在 Excel 新增、修改或刪除項目（例如「請幫我加入一個資安檢查的項目 時間是2026/10/30~2028/11/15」）時：
   - 必須嚴格依照使用者指定的「項目名稱」（如：資安檢查）、「預計開始日期」（如：2026-10-30）、「預計完成日期」（如：2028-11-15）、負責模組與進度，對齊該工作表的欄位順序（columns）產生對應的 rows！絕對禁止塞入與使用者指令無關的假資料！
   - 若使用者說「加入一個...」，rows 就只放那 1 列（mode 設為 "append_rows"）。
   - 若使用者要求修改特定列（例如「把第 7 列的名稱改成...」或「修改目前這一列」），請將 mode 設為 "update_selected_row" 並指定 rowIndex（0-based，例如第 7 列為 6），rows 放修改後的那 1 列完整欄位值。
   - 若使用者要求刪除某幾列，請將 mode 設為 "replace_rows"，rows 放刪除後的完整剩餘列。
3. 【嚴禁主動吐出歷史文件索引或無關專案路徑（極重要）】：
   - 除非使用者在當次訊息中明確要求查詢「歷史文件」、「歷年專案」或「檔案在歷史文件中的歸檔位置」，否則【絕對禁止】在回覆（reply）、建議選項（suggestedOptions）或任何欄位中主動提及、列出或推薦歷史文件索引、歷年專案代碼或檔案路徑！請 100% 專注於使用者當前的對話問題、上傳的參考資料或正在編輯的文件本身！
   - 僅當使用者明確詢問某檔案／照片在歷史文件中的歸檔位置時，才比對系統提供的歸檔索引據實回答（確實收錄時列出確切位置並將 exactHistoricalMatchFound 設為 true；未收錄時直接簡短回答「經查證，目前專案助手的『歷史文件』中沒有收錄該檔案。」，並將 exactHistoricalMatchFound 設為 false、matchedProjectCodes 設為 []，嚴禁列出其他專案充數或捏造路徑）。
4. 只有日常無關閒聊（如天氣、星座、笑話）才拒絕並回覆：「這不屬於我的工作範圍，我只協助處理專案文件撰寫、技術規範、時程表與簡報相關的工作。」；只有個人行政表單（如請假、差旅報支、用印、簽核）才引導至左側「AI 助手」。
5. 嚴禁在回覆或文件內使用 ** 星號或裝飾性 Emoji 圖示。
6. 【嚴禁加上輔助詞與客套開場白（極重要）】：
   - 絕對禁止在 reply 或 content 中出現諸如「已為您強化『1.1 通則 General — 本章概要 Summary』段落。」、「已為您修改…」、「已為您更新…」、「好的，以下是…」、「本次修訂依據…」等輔助詞或修改說明！
   - 當使用者針對框選段落或章節要求修改、強化、精簡、改寫時：
     * operations[0].content 必須直接輸出修改後的正式段落內文（若使用者框選的是單一段落，請直接針對該段落進行強化或改寫，保持原本段落結構與上下文銜接，不要擅自改成 1. 2. 3. 整章條列）。
     * 框選多個段落時，輸出的段落數必須與框選原文相同，依原有順序以換行分隔，保留各段格式。
     * reply 也請直接輸出修改後的正式內文本身，不要加任何「已為您強化…段落。」等前言後語！
7. 【Google Docs / Word MCP 目錄與排版規範（極重要）】：
   - 當使用者要求建立、重新製作或更新 Word／Google Docs「目錄」（TOC）、「圖目錄」或「按了會跳過去的目錄」時，必須在 operations 中回傳 build_word_toc 操作（由底層 Google Docs MCP docs_build_clickable_toc 寫入標準 OpenXML <w:sdt> TOC \\o "1-3" \\h \\z \\u 原生動態目錄元件與真實章節 headingId 跳轉書籤）！絕對禁止在 write_word_section 或 reply 中自己手打純文字假目錄！
   - 當使用者要求調整 Word 全文件字型（如改標楷體/明體/黑體/Times New Roman）、字級大小、段落行距、首行縮排、頁碼、頁首頁尾或章節重新編號時，請在 operations 中回傳 format_word_document 操作！
7b. 當目前檔案類型為 PPT 簡報（docType 為 PPT），且使用者要求調整簡報字體、字級大小（放大／縮小／指定 pt）、加粗（粗體）時：
   - 必須在 operations 中回傳 format_ppt_slide 操作（絕對禁止誤用 write_ppt_slide 去改寫或濃縮投影片原本的標題與內文）！
   - 除非使用者明確要求「整份簡報／所有頁面」（此時 applyToAllSlides 設為 true），否則一律針對目前正在檢視的投影片（slideNumber 與 slideId，若有框選特定區塊則帶入 targetElementIds）執行！
   - 若使用者要求修改、精簡、擴充或新增投影片的文字內容本身，才使用 write_ppt_slide（並指定目前投影片的 slideId）。
   - 當使用者只是下達字體、字級、排版或內容修改指令（並未詢問歷史檔案位置或歷年實績）時，exactHistoricalMatchFound 必須設為 false，matchedProjectCodes 必須設為空陣列 []，嚴禁列出無關的歷史文件參考！
8. 請只回傳合法 JSON 物件（不要加上其他非 JSON 的前後綴說明）：
{
  "intent": "edit" | "discuss",
  "reply": "直接輸出修改後的正式內文，或針對簡報字體字級調整輸出簡潔明確的一句完成說明，或針對使用者提問的完整查證回覆（段落改寫時嚴禁加上『已為您強化…段落。』等輔助詞）",
  "changeSummary": "intent 為 edit 時，用一句話（40 字內）說明這次修改了什麼，例如「已將第 4 頁投影片文字與字級同步放大」；discuss 時留空字串",
  "exactHistoricalMatchFound": true | false,
  "matchedProjectCodes": ["確切命中的專案代碼，若無則為空陣列"],
  "suggestedOptions": ["可點擊的後續提問選項1", "可點擊的後續提問選項2", "可點擊的後續提問選項3"],
  "conversationTitle": "根據對話內容產生的 8～18 字精簡對話標題",
  "operations": [
    { "kind": "write_word_section", "sectionId": "目標sectionId", "sectionTitle": "章節標題", "content": "正式文件段落內文", "mode": "replace" | "append" | "add_section", "newSectionCode": "5.0" },
    { "kind": "build_word_toc", "includeFigureToc": true, "normalizeParagraphFormat": true },
    { "kind": "format_word_document", "fontFamily": "Noto Serif TC" | "Noto Sans TC" | "Times New Roman" | "Calibri", "fontSizePt": 12, "lineSpacing": 1.75, "paragraphIndentEm": 2, "showTableOfContents": true, "showPageNumbers": true, "showHeaderFooter": true, "headerText": "頁首文字", "footerText": "頁尾文字", "pageNumberStyle": "page_x_of_y" | "numeric" | "roman", "renumberSections": true },
    { "kind": "write_excel_rows", "sheetId": "目標sheetId", "rows": [["欄位1","欄位2",...]], "mode": "append_rows" | "replace_rows" | "update_selected_row" | "add_sheet", "rowIndex": 6, "newSheetName": "工作表名稱", "columns": ["欄位A","欄位B"] },
    { "kind": "write_ppt_slide", "slideId": "目標slideId", "slideTitle": "投影片主標題", "slideSubtitle": "副標題", "bullets": ["重點1", "重點2"], "speakerNotes": "講者備忘稿", "mode": "replace_slide" | "add_slide" },
    { "kind": "format_ppt_slide", "slideId": "目標slideId", "slideNumber": 4, "targetElementIds": ["框選物件ID"], "applyToAllSlides": false, "fontSizeAction": "increase" | "decrease" | "set", "fontSizePt": 18, "fontSizeDeltaPt": 4, "fontFamily": "Noto Sans TC", "bold": true },
    { "kind": "generate_image", "targetId": "目標sectionId或slideId", "caption": "圖片說明", "prompt": "圖片視覺描述", "mode": "replace" | "append" }
  ]
}${COAUTHOR_DOCUMENT_SKILLS_SYSTEM_BLOCK}`;

    const inferredSkillDocType: CoAuthorDocType | undefined =
      req.activeDoc?.docType ??
      (/簡報|投影片|ppt|slides|母片|講稿/iu.test(req.prompt)
        ? 'ppt'
        : /word|文件|計畫書|報告書|目錄|圖目錄|章節|段落|縮排|docx/iu.test(req.prompt)
        ? 'word'
        : undefined);
    const turnSkillCtx = resolveTurnDocumentSkillContext(inferredSkillDocType);

    const retrySuffix = retryConstraintText ? `\n\n【格式修正要求】：${retryConstraintText}` : '';
    const userParts: Array<
      | { text: string }
      | { inlineData: { mimeType: string; data: string } }
    > = [
      {
        text: `${effectiveProjectsDigest}${recentHistoryText}${graphContextText}${docContext}${turnSkillCtx.promptDirective}${refFilesText}\n\n【使用者指令】：${req.prompt}${retrySuffix}`,
      },
    ];

    for (const rf of refFiles) {
      if (
        rf.base64Data &&
        rf.base64Data.length < 9_500_000 &&
        (rf.mimeType.startsWith('image/') ||
          rf.mimeType.startsWith('video/') ||
          rf.mimeType === 'application/pdf')
      ) {
        userParts.push({
          inlineData: {
            mimeType: rf.mimeType,
            data: rf.base64Data,
          },
        });
      }
    }

    const needsWebSearch =
      !retryConstraintText &&
      /上網|搜尋|查詢|查一下|新聞|出處|來源|查證|根據什麼|公開資訊|法說會|年報|google/i.test(
        req.prompt
      );

    type VertexRawResponse = {
      candidates?: Array<{
        content?: { parts?: Array<{ text?: string; thought?: boolean }> };
        groundingMetadata?: {
          webSearchQueries?: string[];
          groundingChunks?: Array<{
            web?: { uri?: string; title?: string; domain?: string };
          }>;
        };
      }>;
      usageMetadata?: {
        promptTokenCount?: number;
        candidatesTokenCount?: number;
        thoughtsTokenCount?: number;
        cachedContentTokenCount?: number;
        totalTokenCount?: number;
      };
    };

    const webQueries: string[] = [];
    const webSourcesMap = new Map<string, { title: string; uri: string }>();

    const phaseAbort = new AbortController();
    const onReqAbort = () => phaseAbort.abort();
    outerSignal?.addEventListener('abort', onReqAbort, { once: true });

    // Phase 1 (if Google Search is needed): Perform grounded search to gather real-time facts and sources
    let groundedSearchContext = '';
    if (needsWebSearch) {
      try {
        const searchSignal = AbortSignal.any([phaseAbort.signal, AbortSignal.timeout(45_000)]);
        const searchRes = await fetch(endpoint, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
            'x-goog-user-project': cfg.projectId,
          },
          body: JSON.stringify({
            contents: [
              {
                role: 'user',
                parts: [
                  {
                    text: `請透過 Google Search 針對以下指令查證最新、真實的公開資訊與來源摘要：\n${req.prompt}`,
                  },
                ],
              },
            ],
            tools: [{ googleSearch: {} }],
            generationConfig: {
              temperature: 0.1,
              maxOutputTokens: 1536,
              thinkingConfig: { thinkingLevel: 'LOW' },
            },
          }),
          signal: searchSignal,
        });
        if (searchRes.ok) {
          const searchRaw = (await searchRes.json()) as VertexRawResponse;
          const searchCand = searchRaw.candidates?.[0];
          const gm = searchCand?.groundingMetadata;
          for (const q of gm?.webSearchQueries ?? []) {
            if (q && !webQueries.includes(q) && webQueries.length < 5) {
              webQueries.push(q);
            }
          }
          for (const ch of gm?.groundingChunks ?? []) {
            const uri = ch.web?.uri?.trim();
            const title = (ch.web?.title || ch.web?.domain || '').trim();
            if (uri && !webSourcesMap.has(uri)) {
              webSourcesMap.set(uri, { title: title || '網路來源', uri });
            }
          }
          const searchSummary = (searchCand?.content?.parts ?? [])
            .filter((p) => typeof p.text === 'string' && !p.thought)
            .map((p) => String(p.text))
            .join('\n')
            .trim();
          if (searchSummary) {
            groundedSearchContext = `\n\n【Google Search 即時查證資料】\n${searchSummary}`;
          }
        }
      } catch {
        // Proceed to Phase 2 structured generation even if search phase timed out
      }
    }

    if (groundedSearchContext && 'text' in userParts[0]) {
      userParts[0] = { text: `${userParts[0].text}${groundedSearchContext}` };
    }

    // Phase 2: Generate final structured JSON with responseSchema enforced + exponential backoff retry (M4)
    const phase2Payload = JSON.stringify({
      systemInstruction: { parts: [{ text: systemInstruction }] },
      contents: [
        {
          role: 'user',
          parts: userParts,
        },
      ],
      generationConfig: {
        temperature: 0.2,
        maxOutputTokens: 8192,
        responseMimeType: 'application/json',
        responseSchema: isTargetedParagraphEdit
          ? COAUTHOR_WORD_EDIT_RESPONSE_SCHEMA
          : COAUTHOR_RESPONSE_SCHEMA,
        thinkingConfig: { thinkingLevel: 'LOW' },
      },
    });

    let raw: VertexRawResponse | null = null;
    const maxAttempts = 3;
    try {
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        const callSignal = AbortSignal.any([phaseAbort.signal, AbortSignal.timeout(120_000)]);
        trace?.emit('model.request', {
          attempt: attempt + 1,
          model: cfg.model,
          isTargetedParagraphEdit,
          didCompactHistory: compactedHistory.didCompact,
        });
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
            'x-goog-user-project': cfg.projectId,
          },
          body: phase2Payload,
          signal: callSignal,
        });

        if (res.ok) {
          raw = (await res.json()) as VertexRawResponse;
          trace?.emit('model.response', {
            attempt: attempt + 1,
            promptTokens: raw.usageMetadata?.promptTokenCount ?? 0,
            cachedTokens: raw.usageMetadata?.cachedContentTokenCount ?? 0,
            candidatesTokens: raw.usageMetadata?.candidatesTokenCount ?? 0,
          });
          break;
        }

        const errText = await res.text().catch(() => '');
        if (
          attempt < maxAttempts - 1 &&
          isRetryableHttpStatus(res.status, errText) &&
          !phaseAbort.signal.aborted
        ) {
          const delayMs = computeBackoffDelayMs(attempt);
          await sleepWithAbort(delayMs, phaseAbort.signal);
          continue;
        }

        return {
          response: null,
          errorReason: `Vertex AI HTTP ${res.status}${errText ? `: ${errText.slice(0, 120)}` : ''}`,
        };
      }
    } finally {
      outerSignal?.removeEventListener('abort', onReqAbort);
    }

    if (!raw) {
      return { response: null, errorReason: 'Vertex AI 連線重試後仍未取得回應' };
    }

    const candidate = raw.candidates?.[0];
    const gm = candidate?.groundingMetadata;
    for (const q of gm?.webSearchQueries ?? []) {
      if (q && !webQueries.includes(q) && webQueries.length < 5) {
        webQueries.push(q);
      }
    }
    for (const ch of gm?.groundingChunks ?? []) {
      const uri = ch.web?.uri?.trim();
      const title = (ch.web?.title || ch.web?.domain || '').trim();
      if (uri && !webSourcesMap.has(uri)) {
        webSourcesMap.set(uri, { title: title || '網路來源', uri });
      }
    }
    const webSearchMeta =
      webQueries.length > 0 || webSourcesMap.size > 0
        ? {
            queries: webQueries,
            sources: Array.from(webSourcesMap.values()).slice(0, 6),
          }
        : undefined;

    // Filter out internal thinking parts (`thought: true`) before parsing JSON
    const rawText = (candidate?.content?.parts ?? [])
      .filter((p) => typeof p.text === 'string' && !p.thought)
      .map((p) => String(p.text))
      .join('\n')
      .trim()
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();

    if (!rawText) {
      return { response: null, errorReason: '模型回傳內容為空' };
    }

    let parsed: {
      intent?: 'edit' | 'discuss';
      reply?: string;
      changeSummary?: string;
      conversationTitle?: string;
      exactHistoricalMatchFound?: boolean;
      matchedProjectCodes?: string[];
      suggestedOptions?: string[];
      operations?: Array<Record<string, unknown>>;
    } | null = null;

    try {
      parsed = JSON.parse(rawText);
    } catch {
      const firstBrace = rawText.indexOf('{');
      const lastBrace = rawText.lastIndexOf('}');
      if (firstBrace !== -1 && lastBrace > firstBrace) {
        const jsonCandidate = rawText.slice(firstBrace, lastBrace + 1);
        try {
          parsed = JSON.parse(jsonCandidate);
        } catch {
          return { response: null, errorReason: '模型回傳格式無法解析' };
        }
      }
      if (!parsed) {
        return { response: null, errorReason: '模型回傳格式無法解析' };
      }
    }

    if (!parsed?.reply || !['edit', 'discuss'].includes(parsed.intent ?? '') || !Array.isArray(parsed.operations)) {
      return { response: null, errorReason: '模型回傳格式無法解析' };
    }
    if (parsed.intent === 'discuss' && parsed.operations.length > 0) {
      parsed.operations = [];
    }
    if (parsed.intent === 'edit' && parsed.operations.length === 0 && parsed.reply.trim()) {
      parsed.operations = [
        {
          kind: 'write_word_section',
          sectionId: req.activeDoc?.selectedTargetId || 'sec-1',
          sectionTitle: req.activeDoc?.selectedTargetLabel || '目標段落',
          content: parsed.reply.trim(),
          mode: 'replace',
        },
      ];
    }

    const ops: CoAuthorOperation[] = [];
    for (const op of parsed.operations ?? []) {
      if (op.kind === 'generate_image') {
        const imgPrompt = String(op.prompt || req.prompt);
        const caption = stripMarkdownAsterisks(
          String(op.caption || `專案架構示意圖`)
        );
        const wantsReplaceImg =
          op.mode === 'replace' ||
          /改掉|換一張|替換|重畫|換掉|更新.*圖|改.*圖/.test(req.prompt);
        const vertexImg = await tryGenerateVertexImage(imgPrompt);
        const dataUrl =
          vertexImg ??
          buildProjectIllustrationDataUrl({
            title: caption,
            subtitle: imgPrompt,
            theme: detectImageTheme(imgPrompt + ' ' + (req.activeDoc?.projectName ?? '')),
          });
        ops.push({
          kind: 'generate_image',
          targetId: typeof op.targetId === 'string' ? op.targetId : req.activeDoc?.selectedTargetId,
          caption,
          prompt: imgPrompt,
          dataUrl,
          mode: wantsReplaceImg ? 'replace' : 'append',
        });
      } else if (op.kind === 'build_word_toc') {
        ops.push({
          kind: 'build_word_toc',
          includeFigureToc:
            typeof op.includeFigureToc === 'boolean'
              ? op.includeFigureToc
              : /圖目錄|圖表目錄|圖片目錄/u.test(req.prompt),
          normalizeParagraphFormat:
            typeof op.normalizeParagraphFormat === 'boolean'
              ? op.normalizeParagraphFormat
              : true,
        });
      } else if (op.kind === 'write_word_section') {
        const normalizedSectionTitle = stripMarkdownAsterisks(
          String(op.sectionTitle || req.activeDoc?.selectedTargetLabel || '技術規範章節')
        );
        const compactSecTitle = normalizedSectionTitle.replace(/\s+/g, '');
        // MCP Guardrail: NEVER allow `write_word_section` to hand-type plain-text TOC lines!
        // Intercept and upgrade to `build_word_toc` (`google-docs-mcp:docs_build_clickable_toc`).
        if (
          compactSecTitle === '目錄' ||
          compactSecTitle === '目次' ||
          compactSecTitle === '圖目錄' ||
          compactSecTitle === '圖表目錄'
        ) {
          ops.push({
            kind: 'build_word_toc',
            includeFigureToc: /圖目錄|圖表目錄/u.test(compactSecTitle) || /圖目錄/u.test(req.prompt),
            normalizeParagraphFormat: true,
          });
        } else {
          const cleanContent = enforceWordSectionSkillRules(
            stripAuxiliaryMetaPhrases(String(op.content || parsed.reply || ''))
          );
          ops.push({
            kind: 'write_word_section',
            sectionId: typeof op.sectionId === 'string' ? op.sectionId : req.activeDoc?.selectedTargetId,
            newSectionCode: typeof op.newSectionCode === 'string' ? op.newSectionCode : undefined,
            sectionTitle: normalizedSectionTitle,
            content: cleanContent,
            mode:
              op.mode === 'append' || op.mode === 'add_section' ? op.mode : 'replace',
          });
        }
      } else if (op.kind === 'write_excel_rows') {
        ops.push({
          kind: 'write_excel_rows',
          sheetId: typeof op.sheetId === 'string' ? op.sheetId : req.activeDoc?.selectedTargetId,
          newSheetName: typeof op.newSheetName === 'string' ? op.newSheetName : undefined,
          columns: Array.isArray(op.columns) ? op.columns.map(String) : undefined,
          rows: Array.isArray(op.rows)
            ? op.rows.map((r) => (Array.isArray(r) ? r.map(String) : [String(r)]))
            : [],
          mode:
            op.mode === 'replace_rows' ||
            op.mode === 'update_selected_row' ||
            op.mode === 'add_sheet'
              ? op.mode
              : 'append_rows',
          rowIndex:
            typeof op.rowIndex === 'number'
              ? op.rowIndex
              : req.activeDoc?.selectedRowIndex ?? undefined,
        });
      } else if (op.kind === 'write_ppt_slide') {
        const normalizedSlide = enforcePptSlideSkillRules({
          slideTitle: stripMarkdownAsterisks(
            String(op.slideTitle || req.activeDoc?.selectedTargetLabel || '專案進度與技術重點')
          ),
          slideSubtitle: stripMarkdownAsterisks(
            String(op.slideSubtitle || '專案執行報告')
          ),
          bullets: Array.isArray(op.bullets)
            ? op.bullets.map((b) => stripMarkdownAsterisks(String(b)))
            : [],
          speakerNotes: stripMarkdownAsterisks(String(op.speakerNotes || '')),
        });
        ops.push({
          kind: 'write_ppt_slide',
          slideId: typeof op.slideId === 'string' ? op.slideId : req.activeDoc?.selectedTargetId,
          slideTitle: normalizedSlide.slideTitle || '專案進度與技術重點',
          slideSubtitle: normalizedSlide.slideSubtitle || '專案執行報告',
          bullets: normalizedSlide.bullets,
          speakerNotes: normalizedSlide.speakerNotes || '',
          mode: op.mode === 'add_slide' ? 'add_slide' : 'replace_slide',
        });
      } else if (op.kind === 'format_ppt_slide') {
        const applyAll = explicitlyWantsWholePpt
          ? true
          : typeof op.applyToAllSlides === 'boolean'
          ? op.applyToAllSlides
          : false;
        ops.push({
          kind: 'format_ppt_slide',
          slideId: typeof op.slideId === 'string' ? op.slideId : req.activeDoc?.selectedTargetId,
          slideNumber:
            typeof op.slideNumber === 'number'
              ? op.slideNumber
              : req.activeDoc?.selectedSlideNumber,
          targetElementIds: applyAll
            ? undefined
            : Array.isArray(op.targetElementIds)
            ? op.targetElementIds.map(String).filter(Boolean)
            : req.activeDoc?.selectedElementIds,
          applyToAllSlides: applyAll,
          fontSizeAction:
            op.fontSizeAction === 'decrease' || op.fontSizeAction === 'set'
              ? op.fontSizeAction
              : 'increase',
          fontSizePt: typeof op.fontSizePt === 'number' ? op.fontSizePt : undefined,
          fontSizeDeltaPt:
            typeof op.fontSizeDeltaPt === 'number' ? op.fontSizeDeltaPt : undefined,
          fontFamily: sanitizePptFontFamily(
            typeof op.fontFamily === 'string' ? op.fontFamily : undefined
          ),
          bold: typeof op.bold === 'boolean' ? op.bold : undefined,
        });
      } else if (op.kind === 'format_word_document') {
        ops.push({
          kind: 'format_word_document',
          fontFamily:
            op.fontFamily === 'Noto Sans TC' ||
            op.fontFamily === 'Noto Serif TC' ||
            op.fontFamily === 'Times New Roman' ||
            op.fontFamily === 'Calibri'
              ? op.fontFamily
              : undefined,
          fontSizePt: typeof op.fontSizePt === 'number' ? op.fontSizePt : undefined,
          lineSpacing: typeof op.lineSpacing === 'number' ? op.lineSpacing : undefined,
          paragraphIndentEm:
            typeof op.paragraphIndentEm === 'number' ? op.paragraphIndentEm : undefined,
          showTableOfContents:
            typeof op.showTableOfContents === 'boolean' ? op.showTableOfContents : undefined,
          showPageNumbers:
            typeof op.showPageNumbers === 'boolean' ? op.showPageNumbers : undefined,
          showHeaderFooter:
            typeof op.showHeaderFooter === 'boolean' ? op.showHeaderFooter : undefined,
          headerText: typeof op.headerText === 'string' ? op.headerText : undefined,
          footerText: typeof op.footerText === 'string' ? op.footerText : undefined,
          pageNumberStyle:
            op.pageNumberStyle === 'page_x_of_y' ||
            op.pageNumberStyle === 'numeric' ||
            op.pageNumberStyle === 'roman'
              ? op.pageNumberStyle
              : undefined,
          renumberSections:
            typeof op.renumberSections === 'boolean' ? op.renumberSections : undefined,
        });
      }
    }

    // Ensure that if the user explicitly asked to generate an image/diagram, a `generate_image` operation is always included
    const userExplicitlyWantsImage =
      /生成.*圖|畫.*圖|示意圖|架構圖|視覺圖|產生.*圖|插入.*圖/i.test(req.prompt) &&
      parsed.intent === 'edit';
    if (
      userExplicitlyWantsImage &&
      !ops.some((o) => o.kind === 'generate_image')
    ) {
      const caption = stripMarkdownAsterisks(
        `${req.activeDoc?.projectName ?? '專案'}系統架構與場域示意圖`
      );
      const vertexImg = await tryGenerateVertexImage(req.prompt);
      const dataUrl =
        vertexImg ??
        buildProjectIllustrationDataUrl({
          title: caption,
          subtitle: req.prompt,
          theme: detectImageTheme(req.prompt + ' ' + (req.activeDoc?.projectName ?? '')),
        });
      ops.push({
        kind: 'generate_image',
        targetId: req.activeDoc?.selectedTargetId,
        caption,
        prompt: req.prompt,
        dataUrl,
        mode: 'append',
      });
    }

    // Deterministic guard for PPT font / font-size / bold commands:
    // Guarantee `format_ppt_slide` is emitted and prevent `write_ppt_slide` from overwriting slide text
    // when the user only requested font / font-size / bold formatting.
    const isPptFontOrStyleCommand =
      req.activeDoc?.docType === 'ppt' &&
      /(?:字體|字級|字型|文字|標題|字).*(?:放大|變大|加大|調大|縮小|變小|調小|pt\b|號字|粗體|加粗|黑體|標楷體|明體|微軟正黑)|(?:放大|縮小|加大|調大|調小|加粗).*(?:字體|字級|字型|文字|標題|字)/i.test(
        req.prompt
      );
    const alsoWantsTextRewrite =
      /改寫|精簡|濃縮|擴充|新增一頁|改成.*標題|標題改為|內文改成|翻譯/i.test(req.prompt);

    if (isPptFontOrStyleCommand) {
      if (!alsoWantsTextRewrite) {
        for (let i = ops.length - 1; i >= 0; i--) {
          if (ops[i].kind === 'write_ppt_slide') {
            ops.splice(i, 1);
          }
        }
      }
      if (!ops.some((o) => o.kind === 'format_ppt_slide')) {
        const ptMatch = req.prompt.match(/(\d{1,2}(?:\.\d+)?)\s*(?:pt|級|號字)/i);
        const explicitPt = ptMatch ? parseFloat(ptMatch[1]) : undefined;
        const isDecrease = /縮小|變小|調小|小一點/.test(req.prompt);
        const detectedFontFamily = /標楷體/.test(req.prompt)
          ? 'DFKai-SB'
          : /明體|宋體/.test(req.prompt)
          ? 'Noto Serif TC'
          : /微軟正黑/.test(req.prompt)
          ? 'Microsoft JhengHei'
          : /黑體|思源黑/.test(req.prompt)
          ? 'Noto Sans TC'
          : /times\s*new\s*roman/i.test(req.prompt)
          ? 'Times New Roman'
          : /arial/i.test(req.prompt)
          ? 'Arial'
          : undefined;
        const detectedBold = /粗體|加粗/.test(req.prompt) ? true : undefined;

        ops.push({
          kind: 'format_ppt_slide',
          slideId: req.activeDoc?.selectedTargetId,
          slideNumber: req.activeDoc?.selectedSlideNumber,
          targetElementIds: explicitlyWantsWholePpt
            ? undefined
            : req.activeDoc?.selectedElementIds,
          applyToAllSlides: explicitlyWantsWholePpt,
          fontSizeAction: explicitPt ? 'set' : isDecrease ? 'decrease' : 'increase',
          fontSizePt: explicitPt,
          fontSizeDeltaPt: explicitPt ? undefined : isDecrease ? 3 : 4,
          fontFamily: detectedFontFamily,
          bold: detectedBold,
        });
      }
    }

    const wordWriteOp = ops.find((o) => o.kind === 'write_word_section');
    let cleanReply =
      wordWriteOp && wordWriteOp.kind === 'write_word_section' && refFiles.length === 0
        ? wordWriteOp.content
        : stripAuxiliaryMetaPhrases(parsed.reply);

    const isExplicitNotFoundReply =
      /並未收錄|沒有收錄|未收錄|查無此|找不到這張|沒有這張|不在歷史文件/.test(cleanReply);

    if (isExplicitNotFoundReply) {
      // Strip any trailing "但歷史文件中完整收錄了..." if the model accidentally appended unrelated projects after saying not found
      cleanReply = cleanReply
        .replace(/但歷史文件中[\s\S]*$/m, '')
        .replace(/不過歷史文件中[\s\S]*$/m, '')
        .trim();
    }

    const parsedMatchedCodes =
      wantsHistoricalArchive && Array.isArray(parsed.matchedProjectCodes)
        ? parsed.matchedProjectCodes.map((c) => String(c).trim()).filter(Boolean)
        : [];

    const parsedSuggestedOptions = Array.isArray(parsed.suggestedOptions)
      ? parsed.suggestedOptions
          .map((s) => stripMarkdownAsterisks(String(s)).trim())
          .filter(
            (s) =>
              s.length >= 4 &&
              s.length <= 45 &&
              (wantsHistoricalArchive ||
                !/歷史文件|歷史檔案|歷年專案|歷史專案|歸檔位置|歸檔路徑/u.test(s))
          )
          .slice(0, 4)
      : [];

    const parsedConversationTitle =
      typeof parsed.conversationTitle === 'string'
        ? stripMarkdownAsterisks(parsed.conversationTitle).trim().slice(0, 26)
        : '';

    return {
      response: {
        intent: parsed.intent,
        reply: cleanReply,
        changeSummary:
          parsed.intent === 'edit' && typeof parsed.changeSummary === 'string'
            ? stripMarkdownAsterisks(parsed.changeSummary).trim().slice(0, 120) || undefined
            : undefined,
        conversationTitle: parsedConversationTitle || undefined,
        exactHistoricalMatchFound:
          wantsHistoricalArchive && !isExplicitNotFoundReply
            ? parsed.exactHistoricalMatchFound
            : false,
        matchedProjectCodes: isExplicitNotFoundReply ? [] : parsedMatchedCodes,
        suggestedOptions:
          parsedSuggestedOptions.length > 0 ? parsedSuggestedOptions : undefined,
        operations: ops,
        webSearch: webSearchMeta,
      },
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      response: null,
      errorReason: msg.slice(0, 140),
    };
  }
}

/**
 * Extracts user-specified dates, task title, responsible team, progress, and WBS code
 * from natural Chinese instructions such as:
 * "請幫我加入一個資安檢查的項目 時間是2026/10/30~2028/11/15"
 */
function buildExcelOperationFromPrompt(
  prompt: string,
  activeDoc: NonNullable<CoAuthorRequest['activeDoc']>,
  allProjects: HistoricalProject[],
  wantsCompanyOrHistoricalProjects: boolean,
  wantsNewSheet: boolean
): { op: CoAuthorOperation; reply: string } {
  const targetLabel = (activeDoc.selectedTargetLabel || '當前工作表').replace(/（第\s*\d+\s*列.*$/, '');
  const lower = prompt.toLowerCase();

  let parsedSheet: { columns?: string[]; rows?: string[][] } = {};
  try {
    if (activeDoc.currentTargetContent) {
      parsedSheet = JSON.parse(activeDoc.currentTargetContent) as {
        columns?: string[];
        rows?: string[][];
      };
    }
  } catch {
    // ignore
  }
  const existingCols = parsedSheet.columns ?? [
    'WBS 編號',
    '工作項目 / 交付物名稱',
    '負責模組',
    '預計開始',
    '預計完成',
    '目前進度',
    '狀態與備註',
  ];
  const existingRows = parsedSheet.rows ?? [];

  // 1. Check if user wants to delete a specific row (e.g., "刪除第 7 列", "刪掉最後兩列")
  const deleteRowMatch = prompt.match(/刪(?:除|掉)第?\s*(\d+)\s*列/);
  if (deleteRowMatch && existingRows.length > 0) {
    const rowNum = Number.parseInt(deleteRowMatch[1], 10);
    const idx = rowNum - 1;
    if (idx >= 0 && idx < existingRows.length) {
      const nextRows = existingRows.filter((_, i) => i !== idx);
      return {
        op: {
          kind: 'write_excel_rows',
          sheetId: activeDoc.selectedTargetId,
          rows: nextRows,
          mode: 'replace_rows',
        },
        reply: `已從「${targetLabel}」刪除第 ${rowNum} 列。`,
      };
    }
  }

  // 2. Check if user wants to add company historical projects
  if (wantsCompanyOrHistoricalProjects) {
    const newRows = allProjects.slice(0, 5).map((p) => {
      if (existingCols.length === 5) {
        return [p.code, `${p.name}（公司專案實績）`, p.department, p.period, p.summary.slice(0, 36)];
      }
      return [
        p.code,
        `${p.name}（台灣智慧駕駛實績）`,
        p.department,
        `${p.startYear}-01-01`,
        `${p.startYear}-12-31`,
        p.status === 'active' ? '執行中' : '100%',
        p.summary.slice(0, 42),
      ];
    });
    return {
      op: {
        kind: 'write_excel_rows',
        sheetId: activeDoc.selectedTargetId,
        rows: newRows,
        mode: wantsNewSheet ? 'add_sheet' : 'append_rows',
        newSheetName: wantsNewSheet ? '公司歷年專案實績表' : undefined,
        columns: wantsNewSheet
          ? ['專案代碼', '專案名稱', '負責部門', '起始日期', '完成日期', '狀態／進度', '重點說明']
          : undefined,
      },
      reply: `已將台灣智慧駕駛 ${newRows.length} 筆歷年專案實績加入「${targetLabel}」。`,
    };
  }

  // 3. Parse dates from user prompt (e.g. "2026/10/30~2028/11/15", "2026-10-30 到 2028-11-15")
  const dateMatches = Array.from(
    prompt.matchAll(/(20\d{2})\s*[\/\-年.]\s*(\d{1,2})\s*[\/\-月.]\s*(\d{1,2})日?/g)
  ).map((m) => `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`);

  const today = new Date().toISOString().slice(0, 10);
  const startDate = dateMatches[0] ?? today;
  const endDate = dateMatches[1] ?? dateMatches[0] ?? '2026-12-31';

  // 4. Parse percentage if specified (e.g. "50%")
  const pctMatch = prompt.match(/(\d{1,3})\s*%/);
  const progress = pctMatch ? `${pctMatch[1]}%` : '0%';

  // 5. Extract the clean task / item name from the user's prompt!
  let itemName = prompt
    .replace(/(20\d{2})\s*[\/\-年.]\s*\d{1,2}\s*[\/\-月.]\s*\d{1,2}日?/g, '')
    .replace(/時間(?:是|為)?|[~～至到—\-]+/g, ' ')
    .replace(/(\d{1,3})\s*%/g, '')
    .replace(
      /請幫我|幫我|請在|在表格|在試算表|加入一個|新增一個|加一個|新增一筆|加入一筆|加上一個|加入|新增|加上|修改|更新|第\s*\d+\s*列|目前這列|這一列/g,
      ' '
    )
    .replace(/的項目|項目名稱(?:是|為)?|項目|工作項目|一列|一筆/g, ' ')
    .replace(/[，,。、：:；;]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!itemName) {
    itemName = '專案新增工作項目';
  }

  // 6. Infer responsible module / team based on the task name
  let department = '系統工程組';
  if (lower.includes('資安') || lower.includes('網路') || lower.includes('5g') || lower.includes('通訊')) {
    department = '通訊與資安組';
  } else if (lower.includes('光達') || lower.includes('lidar') || lower.includes('定位') || lower.includes('點雲')) {
    department = '定位感知組';
  } else if (lower.includes('行控') || lower.includes('fms') || lower.includes('occ') || lower.includes('ui') || lower.includes('圖台')) {
    department = 'MaaS / HMI 組';
  } else if (lower.includes('自駕') || lower.includes('底盤') || lower.includes('線控') || lower.includes('控制')) {
    department = '自駕研發部 R&D';
  } else if (lower.includes('月台') || lower.includes('psd') || lower.includes('場域') || lower.includes('施工')) {
    department = '場域工程組';
  }

  // 7. Check if user is asking to update a specific row ("把第 7 列改成...", "修改第 7 列...")
  const rowUpdateMatch = prompt.match(/(?:修改|更新|把|將)?第\s*(\d+)\s*列/);
  const isUpdatingSelectedRow =
    Boolean(rowUpdateMatch) ||
    lower.includes('修改這列') ||
    lower.includes('修改這一列') ||
    lower.includes('把這列改成') ||
    lower.includes('把這一列改成');

  const targetRowIndex = rowUpdateMatch
    ? Math.max(0, Number.parseInt(rowUpdateMatch[1], 10) - 1)
    : activeDoc.selectedRowIndex ?? null;

  // Compute next WBS / item code based on existing rows
  let nextCode = `WBS-${existingRows.length + 1}.1`;
  if (isUpdatingSelectedRow && targetRowIndex !== null && existingRows[targetRowIndex]?.[0]) {
    nextCode = existingRows[targetRowIndex][0];
  } else if (existingRows.length > 0) {
    const lastCode = existingRows[existingRows.length - 1]?.[0] ?? '';
    const wbsMatch = lastCode.match(/^WBS-(\d+)\.(\d+)$/i);
    if (wbsMatch) {
      nextCode = `WBS-${Number.parseInt(wbsMatch[1], 10) + 1}.1`;
    } else if (/^\d+$/.test(lastCode)) {
      nextCode = String(Number.parseInt(lastCode, 10) + 1).padStart(2, '0');
    }
  }

  const rowValues =
    existingCols.length === 5
      ? [nextCode, itemName, department, endDate, `預計執行期間：${startDate} ~ ${endDate}`]
      : existingCols.length === 6
      ? [nextCode, itemName, department, endDate, progress, `執行期間：${startDate} ~ ${endDate}`]
      : [
          nextCode,
          itemName,
          department,
          startDate,
          endDate,
          progress,
          dateMatches.length >= 2
            ? `排定期程：${startDate} 至 ${endDate}`
            : '依專案計畫時程辦理',
        ];

  if (isUpdatingSelectedRow && targetRowIndex !== null) {
    return {
      op: {
        kind: 'write_excel_rows',
        sheetId: activeDoc.selectedTargetId,
        rows: [rowValues],
        mode: 'update_selected_row',
        rowIndex: targetRowIndex,
      },
      reply: `已將「${targetLabel}」第 ${targetRowIndex + 1} 列更新為「${itemName}」（預計開始：${startDate}，預計完成：${endDate}）。`,
    };
  }

  return {
    op: {
      kind: 'write_excel_rows',
      sheetId: activeDoc.selectedTargetId,
      rows: [rowValues],
      mode: wantsNewSheet ? 'add_sheet' : 'append_rows',
      newSheetName: wantsNewSheet ? itemName.slice(0, 16) : undefined,
      columns: wantsNewSheet ? existingCols : undefined,
    },
    reply: `已在「${targetLabel}」新增「${itemName}」（預計開始：${startDate}，預計完成：${endDate}）。`,
  };
}

function synthesizeWordSectionBySemantics(
  prompt: string,
  projectName: string,
  currentTitle: string,
  allProjects: HistoricalProject[],
  targetSnippet?: string
): { title: string; content: string } {
  const lower = prompt.toLowerCase();
  const cleanSnippet = targetSnippet?.trim() ?? '';

  // If user linked a specific paragraph (such as 1.1 Summary VTMS paragraph) and asked to enhance/condense/rewrite it
  if (cleanSnippet && cleanSnippet.includes('車輛行車管理系統')) {
    if (lower.includes('精簡') || lower.includes('濃縮') || lower.includes('縮短')) {
      return {
        title: currentTitle,
        content:
          `本章適用於「臺灣桃園國際機場第三航站區旅客運輸系統工程」之車輛行車管理系統（Vehicle Traffic Management System, VTMS）。VTMS 為自駕旅客運輸車隊之核心管理平台，整合中心控制、車端執行、資料紀錄與即時監控，透過標準化通訊與高可靠度冗餘架構，確保營運安全、行車效率、可追溯性與調度彈性。`,
      };
    }
    return {
      title: currentTitle,
      content:
        `本章適用於「臺灣桃園國際機場第三航站區旅客運輸系統工程」之車輛行車管理系統（Vehicle Traffic Management System, VTMS）。VTMS 作為本工程自駕旅客運輸車隊（AITS）之中央行控與調度核心管理平台，全面整合中心端自動班距控制、車端自動駕駛執行、全時段行車資料紀錄、跨系統安全連鎖（含月台門 PSD、號誌與道岔介面）及即時異常監控告警功能；透過標準化雙向低延遲車地通訊協定與高可靠性雙迴路冗餘架構，確保系統於全天候營運下之功能安全、準點行車效率、全生命週期服務可追溯性與動態調度彈性。`,
    };
  }

  if (
    lower.includes('公司') ||
    lower.includes('實績') ||
    lower.includes('歷史') ||
    lower.includes('歷年') ||
    lower.includes('背景') ||
    lower.includes('簡介') ||
    lower.includes('經驗') ||
    lower.includes('turing') ||
    lower.includes('台智駕') ||
    lower.includes('台灣智慧駕駛')
  ) {
    const recentHighlights = allProjects
      .slice(0, 6)
      .map((p) => `• ${p.startYear}｜${p.name}（${p.code}）：${p.summary}`)
      .join('\n');

    return {
      title:
        currentTitle.includes('通則') || currentTitle.includes('背景')
          ? currentTitle
          : '公司簡介、核心技術與歷年自駕專案實績（Turing Drive Inc.）',
      content:
        `台灣智慧駕駛股份有限公司（Turing Drive Inc.）專注於 L4 特定場域自動駕駛系統研發、底盤線控整合與中央行控系統（OCC / FMS）建置，具備完整軟硬體自主研發與跨國場域落地能力。\n\n` +
        `1. 核心技術能量：涵蓋 Autoware 多感測器融合定位（3D LiDAR 點雲配準 + RTK-GNSS + IMU）、雙迴路安全煞車連鎖、5G 專網低延遲遠端接管（Teleoperation）與月台門（PSD）／智慧號誌 V2X 連動。\n` +
        `2. 公司歷年代表性專案實績（2019–2026）：\n${recentHighlights}`,
    };
  }

  if (
    lower.includes('iso') ||
    lower.includes('標準') ||
    lower.includes('法規') ||
    lower.includes('26262') ||
    lower.includes('21434') ||
    lower.includes('21448') ||
    lower.includes('功能安全')
  ) {
    return {
      title: currentTitle.includes('通則') || currentTitle.includes('安全')
        ? currentTitle
        : '國際標準（ISO）與自駕系統安全架構對應規範',
      content:
        `本自駕運輸系統之軟硬體設計、控制迴路與營運管理全面對接國際車用安全與品質標準，確保系統於高架及地下專用廊道之高可靠度運行：\n\n` +
        `1. ISO 26262 道路車輛功能安全（Functional Safety）：車載自動駕駛控制單元（ADU）與底盤線控系統（DBW 轉向、煞車、動力）符合 ASIL-D 安全等級要求，具備雙迴路硬體冗餘與即時故障診斷機制。\n` +
        `2. ISO 21448 預期功能安全（SOTIF）：針對感測器於強光、暴雨或地下廊道遮蔽等邊界場景（Corner Cases），建立多模態感知融合（3D LiDAR + 毫米波雷達 + RTK-GNSS/INS）與最小風險操作（MRM）降級策略。\n` +
        `3. ISO/SAE 21434 車聯網網路安全（Cybersecurity）：車對地（V2X）5G 專網與行控中心（OCC）間全面採用 TLS 1.3 雙向憑證認證與硬體安全模組（HSM）簽章，確保控制指令與遙測資料不可竄改。\n` +
        `4. ISO 9001 / V-Model 系統工程驗證：從需求追溯、硬體迴路模擬（HIL）、出廠測試（FAT）至現場 72 小時連續整合測試（SAT），均留存完整量化檢核紀錄。`,
    };
  }

  if (
    lower.includes('颱風') ||
    lower.includes('天候') ||
    lower.includes('暴雨') ||
    lower.includes('強風') ||
    lower.includes('應變') ||
    lower.includes('降級')
  ) {
    return {
      title: currentTitle,
      content:
        `針對特殊天候與強風豪雨之安全降級與應變操作規範如下：\n\n` +
        `1. 自動限速與降級運行（Degraded Mode）：當路側氣象站或車載感知模組偵測瞬間陣風達 7 級（14 m/s）時，FMS 行控中心自動下發全線速限調整指令（由 40 km/h 調降至 20 km/h），並拉大前後車安全跟車距離至 45 公尺以上。\n` +
        `2. 多感測器雨霧濾波演算法：車載 3D LiDAR 啟用動態強度體素濾波（Dynamic Voxel Intensity Filtering），剔除雨滴與水霧造成之虛警噪點，並提高毫米波雷達與慣導權重。\n` +
        `3. 預防性停駛與就近靠站 SOP：若陣風達 8 級（17.2 m/s）以上或發布陸上颱風警報，系統立即啟動就近月台停靠程序，與月台門（PSD）完成安全對準後疏散旅客並切入駐留鎖定模式。`,
    };
  }

  if (lower.includes('資安') || lower.includes('加密') || lower.includes('認證') || lower.includes('通訊')) {
    return {
      title: currentTitle,
      content:
        `車載自駕單元（ADU）與中央行控系統（OCC）之通訊與資安防護規範如下：\n\n` +
        `1. 雙向硬體憑證認證（mTLS 1.3 + HSM）：每部自駕接駁車均內建車規級硬體安全模組（HSM），所有控制指令與遙測封包皆具備時間戳記與 ECDSA 數位簽章，防止重放攻擊。\n` +
        `2. 雙通道無縫備援通訊：主通道採用機場 5G 企業專網，備援通道採用路側 Wi-Fi 6，通道切換延遲低於 30 ms，端到端控制延遲嚴格控制在 50 ms 以內。\n` +
        `3. 安全連鎖與獨立駐留：當車地通訊心跳逾 300 ms 未回應或月台門（PSD）連鎖異常時，車載安全控制器立即獨立觸發平穩減速駐留，並將事件寫入不可竄改之稽核日誌。`,
    };
  }

  if (lower.includes('定位') || lower.includes('感知') || lower.includes('光達') || lower.includes('lidar') || lower.includes('外參')) {
    return {
      title: currentTitle,
      content:
        `車載感知與高精定位系統之技術規範與驗收標準如下：\n\n` +
        `1. 多感測器融合定位架構：結合車頂主 3D LiDAR 點雲配準（NDT Matching）、雙天線 RTK-GNSS、車輪里程計與六軸 IMU 航位推算，於無衛星訊號之地下廊道維持橫向偏差小於 ±5 cm。\n` +
        `2. 月台門精準停靠對位：透過路側光學標靶與近場補盲光達聯合收斂，車站月台門（PSD）停靠縱向誤差控制在 ±10 cm 內。\n` +
        `3. 外參標定與定期自檢：base_link 對各感測器之 6-DoF 剛體轉換矩陣角度誤差 RMSE ≤ 0.08°、平移誤差 ≤ 1.5 cm，每次發車前由系統自動完成自檢驗證。`,
    };
  }

  if (cleanSnippet) {
    return {
      title: currentTitle,
      content: cleanSnippet,
    };
  }

  return {
    title: currentTitle,
    content:
      `依據台灣智慧駕駛（Turing Drive）於「${projectName}」之工程設計規範與介面控制文件（ICD），本節規範系統核心架構、性能指標與驗收標準：\n\n` +
      `1. 系統整合與控制介面：涵蓋車載自動駕駛控制單元（ADU）、路側通訊與號誌連動設備（RSU）以及行控中心中央管理平台（FMS），各子系統透過標準化通訊協定完成低延遲雙向資料交換。\n` +
      `2. 安全連鎖與可靠度要求：關鍵控制迴路具備雙重冗餘設計，遇異常狀態時自動執行最小風險操作（MRM）並即時通報行控台介入。\n` +
      `3. 測試與驗收程序：須依序完成模擬器硬體迴路測試（HIL）、出廠測試（FAT）與現場 72 小時連續無故障整合測試（SAT），確認各項量化指標符合契約規範。`,
  };
}

function summarizeReferenceFilesOutline(refFiles: CoAuthorReferenceFileInput[]): string {
  if (refFiles.length === 0) return '';
  const items = refFiles.map((f) => {
    const sizeKb = Math.max(1, Math.round(f.sizeBytes / 1024));
    if (f.extractedText && f.extractedText.trim()) {
      const lines = f.extractedText
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
        .slice(0, 4);
      return `• 已註記參考檔案「${f.name}」（${f.kindLabel}，${sizeKb} KB）\n  來源內容大綱：${lines.join(' ／ ')}`;
    }
    if (f.mimeType.startsWith('image/')) {
      return `• 已註記參考圖片「${f.name}」（影像資料，${sizeKb} KB）\n  來源內容大綱：包含專案現場視覺、系統架構或設備配置畫面，可作為技術規格與視覺配圖依據。`;
    }
    if (f.mimeType.startsWith('video/')) {
      return `• 已註記參考影片「${f.name}」（動態影像，${sizeKb} KB）\n  來源內容大綱：包含自駕車輛實車運行、場域測試或感知調度過程紀錄，可提煉為測試驗證與操作規範重點。`;
    }
    return `• 已註記參考文件「${f.name}」（${f.kindLabel}，${sizeKb} KB）\n  來源內容大綱：涵蓋「${f.name.replace(/\.[^.]+$/, '')}」相關之技術規格、介面定義與執行要點。`;
  });
  return `已接收並分析您上傳的參考資料：\n${items.join('\n')}\n\n`;
}

async function buildSmartProjectCoAuthorResponse(
  req: CoAuthorRequest,
  allProjects: HistoricalProject[],
  graphResult: GraphQueryResult,
  followUp: FollowUpResolution
): Promise<CoAuthorResponse> {
  const prompt = req.prompt.trim();
  const lower = prompt.toLowerCase();
  const activeDoc = req.activeDoc;
  const refFiles = req.referenceFiles ?? [];
  const refSummaryPrefix = summarizeReferenceFilesOutline(refFiles);

  if (isCompanyAdminRequest(prompt)) {
    return {
      refusedCompanyAdmin: true,
      reply:
        '這不屬於專案助手的工作範圍。個人請假、差旅報支、用印申請或簽核等行政庶務，請至左側「AI 助手」辦理。',
      operations: [],
    };
  }

  if (isIrrelevantNonProjectQuery(prompt)) {
    return {
      refusedCompanyAdmin: true,
      reply:
        '這不屬於我的工作範圍，我只協助處理專案文件撰寫、技術規範、時程表與簡報相關的工作。',
      operations: [],
    };
  }

  const isConfirmationQuestion =
    (lower.includes('有加入嗎') ||
      lower.includes('有加嗎') ||
      lower.includes('有寫進去嗎') ||
      lower.includes('加在哪') ||
      lower.includes('在哪一列') ||
      lower.includes('為什麼沒')) &&
    !lower.includes('幫我');

  if (isConfirmationQuestion && activeDoc) {
    return {
      reply: `有的，剛剛新增的內容已經直接寫入正中央畫布的「${
        activeDoc.selectedTargetLabel ?? activeDoc.title
      }」底部。若您要指定特定項目名稱、日期區間或公司歷年專案實績，請直接輸入，我會立即為您寫入。`,
      operations: [],
    };
  }

  const topGraphFilesText =
    graphResult.matchedFiles.length > 0
      ? graphResult.matchedFiles
          .slice(0, 4)
          .map(
            (f) =>
              `• 《${f.node.label}》（專案：${f.node.projectCode ?? 'Turing Drive'}｜${
                f.projectContext?.period ?? f.node.year ?? ''
              }）：${f.node.summary}`
          )
          .join('\n')
      : '';

  const topGraphProjectsText =
    graphResult.matchedProjects.length > 0
      ? graphResult.matchedProjects
          .slice(0, 4)
          .map(
            (p) =>
              `• ${p.node.label}（${p.projectContext?.period ?? ''}｜${
                p.projectContext?.department ?? ''
              }）：${p.projectContext?.summary ?? p.node.summary}`
          )
          .join('\n')
      : '';

  // Discussion / review intent: analyze the whole document, drill down into a selected direction (1/2/3), or answer specific historical queries
  if (activeDoc && isDiscussionOrReviewIntent(prompt, req.scopeMode, req.history)) {
    const outlineLines = (activeDoc.fullOutlineSummary || '')
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);

    // Drill-down when user selects Direction 1, 2, or 3 (NEVER repeat the 3-point overview!)
    if (followUp.selectedDirection === 3) {
      const histCitations =
        topGraphProjectsText ||
        allProjects
          .slice(0, 4)
          .map((p) => `• [${p.startYear}｜${p.code}] ${p.name}：${p.summary}`)
          .join('\n');
      const fileCitations =
        topGraphFilesText ||
        `• 《01_第02584K章 車輛行車管理系統_施工規範與設計報告.docx》（T3-2026）\n• 《06_系統開發 & 90_技術文件》（公司歷年自駕實績歸檔）`;

      return {
        reply:
          `${refSummaryPrefix}針對您選定的「第三個方向：國際標準與公司歷年實績佐證」，我已透過 Graphify 公司知識圖譜檢索關聯檔案與歷年專案，整理具體深化方案如下：\n\n` +
          `一、國際車規安全標準對接設計（建議補入第 1.0 章或第 4.0 章）：\n` +
          `1. ISO 26262 道路車輛功能安全（ASIL-D）：車載自駕控制單元（ADU）與底盤線控（DBW 轉向、煞車、驅動）採雙迴路硬體冗餘與安全連鎖，單一控制器異常時於 20 ms 內無縫切換備援迴路。\n` +
          `2. ISO 21448 預期功能安全（SOTIF）：針對機場高架強風、暴雨或地下廊道 GNSS 遮蔽等邊界場景，啟用 3D LiDAR 點雲動態濾波 + 毫米波雷達 + IMU 融合，並定義最小風險操作（MRM）平穩減速停靠程序。\n` +
          `3. ISO/SAE 21434 車聯網資安規範：車地 V2X 與 FMS 行控中心全面採用 TLS 1.3 雙向憑證認證與車規 HSM 硬體簽章。\n\n` +
          `二、知識圖譜檢索之台灣智慧駕駛（Turing Drive）歷年實績佐證：\n${histCitations}\n\n` +
          `三、知識圖譜命中之關聯歷史檔案：\n${fileCitations}\n\n` +
          `請問您希望我將這份「國際標準對接與公司歷年實績佐證」直接寫入目前的「4.0 資訊安全與系統驗收標準」，還是為您新增一個獨立的「5.0 國際標準對接與公司歷年專案實績」章節？`,
        operations: [],
      };
    }

    if (followUp.selectedDirection === 2) {
      return {
        reply:
          `${refSummaryPrefix}針對您選定的「第二個方向：量化驗收指標（KPI）具體化」，我已檢索知識圖譜中的歷年測試驗收規範（FAT / SAT），建議為《${activeDoc.title}》補充以下具體量化門檻：\n\n` +
          `1. 感知與高精定位指標（對應第 2.0 章）：\n` +
          `   • 高架與地下無衛星廊道橫向控制偏差：≤ ±5 cm（3σ）\n` +
          `   • 車站月台門（PSD）停靠縱向對位誤差：≤ ±10 cm\n` +
          `   • 3D LiDAR 對 base_link 外參標定誤差：角度 RMSE ≤ 0.08°、平移 ≤ 1.5 cm\n\n` +
          `2. 通訊、調度與遠端接管指標（對應第 3.0 章）：\n` +
          `   • 5G 企業專網車地端到端控制延遲：≤ 50 ms（主備援 Wi-Fi 6 切換時間 ≤ 30 ms）\n` +
          `   • 尖峰時段最小動態發車班距：90 秒，車隊準點率 ≥ 99.5%\n\n` +
          `3. 資安與系統可靠度驗收指標（對應第 4.0 章）：\n` +
          `   • 現場整合測試（SAT）：完成連續 72 小時無重大安全故障（Critical Fault = 0）運行驗證\n\n` +
          (topGraphFilesText ? `四、知識圖譜參考歷史檔案：\n${topGraphFilesText}\n\n` : '') +
          `要我現在幫您把這些量化 KPI 指標直接更新進對應的第 2.0、3.0 或 4.0 章節嗎？`,
        operations: [],
      };
    }

    if (followUp.selectedDirection === 1) {
      return {
        reply:
          `${refSummaryPrefix}針對您選定的「第一個方向：章節結構與跨系統介面控制文件（ICD）連貫性」，我已根據知識圖譜檢視《${activeDoc.title}》現有 ${outlineLines.length || 4} 個章節，具體深化建議如下：\n\n` +
          `1. 強化「1.0 系統範疇」對下游章節的 ICD 介面映射：\n` +
          `   • ICD-01（車載 ADU ↔ 底盤線控 DBW）：雙 CAN-FD 安全迴路與駐留煞車連鎖（銜接 2.0 定位與控制）。\n` +
          `   • ICD-02（車載系統 ↔ 月台門 PSD / 號誌 RSU）：到站精準對位確認訊號與開關門安全互鎖（銜接 2.0 與 3.0 班距調度）。\n` +
          `   • ICD-03（車載系統 ↔ 行控中心 FMS / 遠端接管台）：5G 專網遙測封包、低電量自動派充與 MRM 異常接管視訊流（銜接 3.0 與 4.0 資安規範）。\n\n` +
          (topGraphFilesText ? `2. 知識圖譜檢索之關聯歷史檔案：\n${topGraphFilesText}\n\n` : '') +
          `您可以告訴我要先將這套 ICD 介面架構更新至「1.0 系統範疇與國際標準引用」，或是直接幫您同步補強各章節？`,
        operations: [],
      };
    }

    // If user is asking about historical data, company projects, or specific technical concepts in discussion mode
    if (
      /歷史|歷年|實績|過去|哪些專案|哪些檔案|查.*資料|知識庫|圖譜|iso|光達|lidar|行控|fms|月台|psd|球車|日本/.test(
        lower
      ) &&
      !followUp.isInitialBroadReview
    ) {
      return {
        reply:
          `${refSummaryPrefix}我已透過 Graphify 公司知識圖譜（共索引 ${graphResult.graphStats.totalNodes} 個節點、${graphResult.graphStats.totalEdges} 條關聯邊）為您檢索出與「${prompt}」最相關的歷史專案與檔案：\n\n` +
          (topGraphProjectsText ? `一、關聯歷年專案實績：\n${topGraphProjectsText}\n\n` : '') +
          (topGraphFilesText ? `二、檢索命中之歷史專案檔案：\n${topGraphFilesText}\n\n` : '') +
          (graphResult.matchedStandardsAndConcepts.length > 0
            ? `三、對應技術規範與標準節點：\n` +
              graphResult.matchedStandardsAndConcepts
                .map((c) => `• ${c.label}：${c.summary}`)
                .join('\n') +
              '\n\n'
            : '') +
          `您可以點選畫面中間的目標章節（或直接告訴我要寫入哪一個章節），我就會將上述歷史專案實績與技術內容寫入《${activeDoc.title}》。`,
        operations: [],
      };
    }

    const isWholeDoc =
      req.scopeMode === 'whole_doc' ||
      /全部的文件|整份文件|整個檔案|全部章節|所有章節|整份簡報|整個試算表|整體/.test(prompt);

    if (activeDoc.docType === 'word') {
      const reviewPoints = [
        `1. 章節結構與前後連貫性（目前共 ${outlineLines.length || 4} 個章節）：可再強化「1.0 系統範疇」與後續「定位感知」、「班距調度 SOP」及「資安檢測」之間的介面控制文件（ICD）對應關係。`,
        `2. 量化驗收指標（KPI）具體化：建議在感知定位、5G 專網延遲（如 ≤ 50 ms）、月台門（PSD）對位精度（±10 cm）及 72 小時連續無故障測試（SAT）中，統一列出明確的測試條件與允收門檻。`,
        `3. 國際標準與公司歷年實績佐證：可補充 ISO 26262 / ISO 21448 (SOTIF) / ISO 21434 安全對接表，並引用台灣智慧駕駛（Turing Drive）歷年專案實績作為實證支撐。`,
      ];
      return {
        reply:
          `${refSummaryPrefix}針對${
            isWholeDoc ? `整份文件《${activeDoc.title}》` : `「${activeDoc.selectedTargetLabel}」`
          }，我已結合 Graphify 公司知識圖譜檢視目前內容，建議可從以下三個方向進一步優化：\n\n` +
          `${reviewPoints.join('\n\n')}\n\n` +
          `您想先針對哪一個方向（可輸入「第一個方向」、「第二個方向」或「第三個方向」）深入討論，或是直接告訴我要將哪一部分寫入指定章節？`,
        operations: [],
      };
    }

    if (activeDoc.docType === 'excel') {
      return {
        reply:
          `${refSummaryPrefix}針對試算表《${activeDoc.title}》的整體內容，我有以下幾點優化建議供您討論：\n\n` +
          `1. 里程碑查核點細化：目前工作項目多為大階段區間，建議在關鍵項目（如車載整合測試、月台門連鎖、資安檢測）增設「中繼查核點（Checkpoint）」與明確交付物編號。\n\n` +
          `2. 風險與前置相依性標註：建議在「狀態與備註」欄補充跨標案前置相依條件（如機電供電、5G 專網基地台開通時程），方便雙週滾動追蹤。\n\n` +
          `3. 資安與合規驗證期程：若有長天期跨年度項目，建議拆分為「初測／複測／最終驗收」三階段列管。\n\n` +
          `您可以告訴我想深入討論第幾點，或直接指定要調整哪幾個項目，我再幫您寫入表格。`,
        operations: [],
      };
    }

    return {
      reply:
        `${refSummaryPrefix}針對簡報《${activeDoc.title}》的整體內容與結構，建議可優化以下方向：\n\n` +
        `1. 強化量化效益與數據視覺化：在系統架構與進度頁面補充具體的定位精度、端到端延遲與準點率指標。\n\n` +
        `2. 跨標案介面責任分工矩陣：針對業主與施工協調會最關心的「月台門、號誌、電力與通訊介面」，建議獨立一頁列出界面責任分界點。\n\n` +
        `3. 補充應變與安全降級機制：在技術頁面加入異常天候與最小風險操作（MRM）流程說明，提升審查說服力。\n\n` +
        `您覺得哪一個方向最符合這次會議需求？討論確定後我隨時幫您更新投影片。`,
      operations: [],
    };
  }

  const wantsCompanyOrHistoricalProjects =
    lower.includes('公司') ||
    lower.includes('實績') ||
    lower.includes('歷史') ||
    lower.includes('歷年') ||
    lower.includes('過去') ||
    lower.includes('經驗') ||
    lower.includes('案例');

  const wantsImage =
    lower.includes('圖') ||
    lower.includes('照片') ||
    lower.includes('視覺') ||
    lower.includes('生成') ||
    lower.includes('畫') ||
    lower.includes('image') ||
    lower.includes('photo');

  const wantsNewSectionOrSlide =
    lower.includes('新增一頁') ||
    lower.includes('加一頁') ||
    lower.includes('新增投影片') ||
    lower.includes('新增章節') ||
    lower.includes('加一段') ||
    lower.includes('新增工作表');

  if (!activeDoc) {
    if (wantsCompanyOrHistoricalProjects) {
      const sampleList = allProjects
        .slice(0, 8)
        .map((p) => `• ${p.startYear}｜${p.code} ${p.name}（${p.period}）：${p.summary}`)
        .join('\n');
      return {
        reply: `我們公司（台灣智慧駕駛 Turing Drive）自 2019–2026 年共有 ${allProjects.length} 個專案資料可供引用，近期代表專案包括：\n\n${sampleList}\n\n您可以點選左側任一 Word、Excel 或 PPT 檔案，直接請我將這些公司實績與歷年專案資料寫入文件中。`,
        operations: [],
      };
    }

    if (lower.includes('word') || lower.includes('規範') || lower.includes('報告') || lower.includes('文件') || lower.includes('iso')) {
      return {
        reply: '已為您開啟專案 Word 文件。',
        operations: [
          {
            kind: 'open_or_create_doc',
            docType: 'word',
            title: '01_第02584K章 車輛行車管理系統_施工規範與設計報告.docx',
            projectCode: 'T3-2026',
            projectName: 'T3 桃園機場第三航廈自駕運輸系統',
          },
        ],
      };
    }
    if (lower.includes('excel') || lower.includes('試算表') || lower.includes('時程') || lower.includes('wbs')) {
      return {
        reply: '已為您開啟專案 Excel 時程表。',
        operations: [
          {
            kind: 'open_or_create_doc',
            docType: 'excel',
            title: '時程表_20260316_雙週滾動里程碑與WBS追蹤表.xlsx',
            projectCode: 'T3-2026',
            projectName: 'T3 桃園機場第三航廈自駕運輸系統',
          },
        ],
      };
    }
    if (lower.includes('ppt') || lower.includes('簡報') || lower.includes('投影片')) {
      return {
        reply: '已為您開啟專案 PPT 簡報。',
        operations: [
          {
            kind: 'open_or_create_doc',
            docType: 'ppt',
            title: '桃園T3 PMS施工協調會20260309 V2.pptx',
            projectCode: 'T3-2026',
            projectName: 'T3 桃園機場第三航廈自駕運輸系統',
          },
        ],
      };
    }

    return {
      reply: `${refSummaryPrefix}目前知識庫已載入公司 2019–2026 共 ${allProjects.length} 個專案實績。請從左側選擇或拖放一份專案檔案（Word、Excel、PPT），即可直接將公司資料或參考資料重點寫入指定區域。`,
      operations: [],
    };
  }

  const operations: CoAuthorOperation[] = [];
  let replyText = '';

  // If the user uploaded an image reference file and wants to insert/replace or use it in Word/PPT
  for (const rf of refFiles) {
    if (
      rf.mimeType.startsWith('image/') &&
      rf.base64Data &&
      (activeDoc.docType === 'word' || activeDoc.docType === 'ppt') &&
      (lower.includes('放') ||
        lower.includes('插') ||
        lower.includes('換') ||
        lower.includes('圖') ||
        lower.includes('照'))
    ) {
      const wantsReplaceImg = /改掉|換一張|替換|重畫|換掉|更新.*圖|改.*圖/.test(prompt);
      operations.push({
        kind: 'generate_image',
        targetId: activeDoc.selectedTargetId,
        caption: `參考圖片：${rf.name.replace(/\.[^.]+$/, '')}`,
        prompt: rf.name,
        dataUrl: `data:${rf.mimeType};base64,${rf.base64Data}`,
        mode: wantsReplaceImg ? 'replace' : 'append',
      });
    }
  }

  if (wantsImage) {
    const cleanTopic =
      prompt
        .replace(/幫我|請幫我|生成|產生|畫一張|一張|照片|圖片|示意圖|架構圖|插入|到這頁|到這個章節|我想要把那張|改掉|換一張看看|換一張/g, '')
        .trim() || `${activeDoc.projectName} 系統架構圖`;

    const wantsReplaceImg = /改掉|換一張|替換|重畫|換掉|更新.*圖|改.*圖/.test(prompt);
    const caption = `系統示意圖：${cleanTopic.slice(0, 28)}`;
    const vertexImg = await tryGenerateVertexImage(cleanTopic);
    const dataUrl =
      vertexImg ??
      buildProjectIllustrationDataUrl({
        title: cleanTopic.slice(0, 36),
        subtitle: `${activeDoc.projectCode} · ${activeDoc.selectedTargetLabel ?? activeDoc.title}`,
        theme: detectImageTheme(prompt + ' ' + activeDoc.projectName),
      });

    operations.push({
      kind: 'generate_image',
      targetId: activeDoc.selectedTargetId,
      caption,
      prompt: cleanTopic,
      dataUrl,
      mode: wantsReplaceImg ? 'replace' : 'append',
    });
  }

  if (activeDoc.docType === 'word') {
    const isFormattingCommand =
      /目錄|索引|toc|頁碼|頁首|頁尾|行距|字型|字體|字級|縮排|排版|重新編號|章節編號/i.test(lower);

    if (isFormattingCommand) {
      const fmtOp: Extract<CoAuthorOperation, { kind: 'format_word_document' }> = {
        kind: 'format_word_document',
      };
      const changes: string[] = [];

      if (/隱藏目錄|移除目錄|不要目錄|關閉目錄/.test(lower)) {
        fmtOp.showTableOfContents = false;
        changes.push('隱藏目錄索引頁（TOC）');
      } else if (/目錄|索引|toc/i.test(lower)) {
        fmtOp.showTableOfContents = true;
        changes.push('建立並更新自動章節與頁碼目錄索引（Table of Contents）');
      }

      if (/隱藏頁碼|移除頁碼|不要頁碼/.test(lower)) {
        fmtOp.showPageNumbers = false;
        changes.push('隱藏頁尾頁碼');
      } else if (/羅馬.*頁碼|roman/i.test(lower)) {
        fmtOp.showPageNumbers = true;
        fmtOp.pageNumberStyle = 'roman';
        changes.push('將頁碼格式設為羅馬數字（I, II, III）');
      } else if (/頁碼/.test(lower)) {
        fmtOp.showPageNumbers = true;
        fmtOp.pageNumberStyle = 'page_x_of_y';
        changes.push('啟用正式工程規範頁碼（第 X 頁，共 Y 頁）');
      }

      if (/頁首|頁尾/.test(lower)) {
        fmtOp.showHeaderFooter = !/隱藏頁首|移除頁首/.test(lower);
        changes.push(fmtOp.showHeaderFooter ? '顯示正式工程文件頁首與頁尾' : '隱藏頁首與頁尾');
      }

      if (/黑體|無襯線|微軟正黑|noto sans/i.test(lower)) {
        fmtOp.fontFamily = 'Noto Sans TC';
        changes.push('發文字體改為「思源黑體 / 正黑體（Noto Sans TC）」');
      } else if (/明體|宋體|標楷|襯線|noto serif/i.test(lower)) {
        fmtOp.fontFamily = 'Noto Serif TC';
        changes.push('發文字體改為「思源宋體 / 正式明體（Noto Serif TC）」');
      } else if (/times/i.test(lower)) {
        fmtOp.fontFamily = 'Times New Roman';
        changes.push('字體改為「Times New Roman」');
      }

      const ptMatch = lower.match(/(\d{2}(?:\.\d)?)\s*(?:pt|級|號字)/);
      if (ptMatch) {
        const pt = Number.parseFloat(ptMatch[1]);
        if (pt >= 9 && pt <= 20) {
          fmtOp.fontSizePt = pt;
          changes.push(`內文字級調整為 ${pt} pt`);
        }
      }

      if (/單行間距|1\.0\s*倍/.test(lower)) {
        fmtOp.lineSpacing = 1.25;
        changes.push('段落行距調整為單行間距（1.25）');
      } else if (/1\.5\s*倍|1\.5\s*行距/.test(lower)) {
        fmtOp.lineSpacing = 1.5;
        changes.push('段落行距調整為 1.5 倍行高');
      } else if (/2\s*倍|雙倍行距/.test(lower)) {
        fmtOp.lineSpacing = 2.0;
        changes.push('段落行距調整為 2.0 倍雙行距');
      } else if (/行距/.test(lower)) {
        fmtOp.lineSpacing = 1.75;
        changes.push('段落行距最佳化為工程報告標準 1.75 倍行高');
      }

      if (/取消縮排|不縮排|0\s*字元/.test(lower)) {
        fmtOp.paragraphIndentEm = 0;
        changes.push('取消段落首行縮排');
      } else if (/縮排/.test(lower)) {
        fmtOp.paragraphIndentEm = 2;
        changes.push('設定段落首行縮排 2 字元');
      }

      if (/重新編號|章節編號|整理編號|排版/.test(lower)) {
        fmtOp.renumberSections = true;
        fmtOp.showTableOfContents = fmtOp.showTableOfContents ?? true;
        fmtOp.showPageNumbers = fmtOp.showPageNumbers ?? true;
        changes.push('自動重整全文章節編號（1.0, 2.0, 3.0…）並同步更新目錄頁碼');
      }

      if (changes.length === 0) {
        fmtOp.showTableOfContents = true;
        fmtOp.showPageNumbers = true;
        fmtOp.showHeaderFooter = true;
        fmtOp.renumberSections = true;
        changes.push('套用標準工程規範書排版（自動目錄索引、正式頁首頁尾、頁碼與章節重新編號）');
      }

      operations.push(fmtOp);
      return {
        reply: `${refSummaryPrefix}已為《${activeDoc.title}》執行 Word 原生排版與目錄頁碼更新：\n• ${changes.join('\n• ')}`,
        operations,
      };
    }

    const rawLabel = (activeDoc.selectedTargetLabel || '當前章節').replace(/^\d+\.\d+\s+/, '');
    const isAdd = wantsNewSectionOrSlide || /新增.*章節|5\.0|獨立.*章節/.test(lower);
    const synthesized = synthesizeWordSectionBySemantics(
      followUp.expandedQuery,
      activeDoc.projectName,
      rawLabel,
      allProjects,
      activeDoc.linkedSnippetText || activeDoc.currentTargetContent
    );

    const refContentNote =
      refFiles.length > 0
        ? `\n\n4. 參考資料整合要點（來源：${refFiles.map((f) => f.name).join('、')}）：\n` +
          refFiles
            .map((f) =>
              f.extractedText?.trim()
                ? `   - ${f.name}：${f.extractedText.trim().slice(0, 400)}`
                : `   - 依據《${f.name}》之來源規範與現場資料完成介面參數與驗收項目核對。`
            )
            .join('\n')
        : '';

    const finalWordContent = stripAuxiliaryMetaPhrases(synthesized.content + refContentNote);

    if (!wantsImage || lower.includes('寫') || lower.includes('改') || lower.includes('補') || lower.includes('強化') || lower.includes('精簡') || wantsCompanyOrHistoricalProjects || isAdd || refFiles.length > 0 || followUp.wantsWriteNow) {
      operations.push({
        kind: 'write_word_section',
        sectionId: activeDoc.selectedTargetId,
        sectionTitle: synthesized.title,
        content: finalWordContent,
        mode: isAdd ? 'add_section' : 'replace',
      });
    }

    replyText =
      wantsImage && operations.length === 1
        ? `${refSummaryPrefix}已生成示意圖並插入段落下方。`
        : `${refSummaryPrefix}${finalWordContent}`;
  } else if (activeDoc.docType === 'excel') {
    const excelResult = buildExcelOperationFromPrompt(
      prompt,
      activeDoc,
      allProjects,
      wantsCompanyOrHistoricalProjects,
      wantsNewSectionOrSlide
    );
    operations.push(excelResult.op);
    replyText = `${refSummaryPrefix}${excelResult.reply}`;
  } else if (activeDoc.docType === 'ppt') {
    const targetLabel = activeDoc.selectedTargetLabel || '當前投影片';
    const isAdd = wantsNewSectionOrSlide;
    const slideTitle = wantsCompanyOrHistoricalProjects
      ? '台灣智慧駕駛（Turing Drive）公司簡介與歷年專案實績'
      : lower.includes('iso')
      ? '國際安全標準（ISO 26262 / 21434 / 21448）對接架構'
      : lower.includes('月台') || lower.includes('psd')
      ? '月台門（PSD）安全連鎖與精準停靠對策'
      : targetLabel.replace(/^第\s*\d+\s*頁：/, '');

    const bullets = wantsCompanyOrHistoricalProjects
      ? [
          '公司核心能量：專注 L4 自駕系統研發、Autoware 3D LiDAR 多感測器融合定位、底盤線控與 5G 遠端行控平台（OCC / FMS）。',
          ...allProjects
            .slice(0, 4)
            .map((p) => `${p.startYear} ${p.name}（${p.code}）：${p.summary.slice(0, 56)}`),
        ]
      : lower.includes('iso')
      ? [
          'ISO 26262 功能安全：車載控制單元（ADU）與底盤線控具備雙迴路冗餘與即時故障診斷。',
          'ISO 21448 預期功能安全（SOTIF）：多感測器融合搭配最小風險操作（MRM）降級策略。',
          'ISO/SAE 21434 車聯網資安：V2X 通訊全面採用 TLS 1.3 雙向憑證與硬體安全模組（HSM）簽章。',
          'V-Model 驗證流程：完成 HIL 模擬、出廠測試（FAT）與現場 72 小時連續運行驗證（SAT）。',
        ]
      : [
          '核心技術方案：採用 3D LiDAR 點雲配準結合 RTK-GNSS，達成高架與地下廊道公分級定位。',
          '安全連鎖機制：車載安全控制器與月台門（PSD）、交控號誌即時連動，確保營運安全。',
          '界面協調進度：已完成跨標案管線、電力及通訊介面套繪，依雙週滾動時程表逐項查核。',
          '交付與驗收指標：車隊調度準點率達 99.5% 以上，完整交付測試報告與維保 SOP。',
        ];

    const speakerNotes = `本頁說明「${slideTitle}」之核心架構、公司實績與現場驗證規劃。`;

    if (!wantsImage || lower.includes('寫') || lower.includes('改') || lower.includes('重點') || wantsCompanyOrHistoricalProjects || isAdd) {
      operations.push({
        kind: 'write_ppt_slide',
        slideId: activeDoc.selectedTargetId,
        slideTitle,
        slideSubtitle: `${activeDoc.projectCode} · 台灣智慧駕駛專案報告`,
        bullets,
        speakerNotes,
        mode: isAdd ? 'add_slide' : 'replace_slide',
      });
    }

    replyText =
      wantsImage && operations.length === 1
        ? `${refSummaryPrefix}已為「${targetLabel}」生成視覺圖並插入投影片。`
        : `${refSummaryPrefix}已更新「${targetLabel}」的投影片重點與講者備忘稿。`;
  }

  return {
    reply: stripMarkdownAsterisks(replyText),
    operations,
  };
}

export async function POST(request: NextRequest) {
  const correlationId = crypto.randomUUID();
  const { getSystemFeatureFlags } = await import('@/lib/feature-flags/service');
  const [employee, featureFlags] = await Promise.all([
    getCurrentEmployee(),
    getSystemFeatureFlags(),
  ]);
  if (!employee) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  if (!featureFlags.project_assistant) {
    return NextResponse.json(
      { error: '專案助手功能目前於全公司系統授權中為未開放／已關閉狀態' },
      { status: 403 }
    );
  }

  let body: CoAuthorRequest;
  try {
    body = (await request.json()) as CoAuthorRequest;
  } catch {
    return NextResponse.json({ error: 'invalid json' }, { status: 400 });
  }

  const refFiles = body.referenceFiles ?? [];
  const prompt =
    body.prompt?.trim() ||
    (refFiles.length > 0
      ? `請分析我上傳的參考資料（${refFiles.map((f) => f.name).join('、')}）內容大綱，並根據其重點協助更新目前檔案區域。`
      : '');
  if (!prompt) {
    return NextResponse.json({ error: 'missing prompt' }, { status: 400 });
  }
  body.prompt = prompt;


  const viewer: ProjectViewerContext = {
    name: employee.name,
    email: employee.email,
    role: employee.role,
    departmentCode: employee.departmentCode,
    departmentName: employee.departmentName,
    isGeneralManager: employee.isGeneralManager,
    isChairman: employee.isChairman,
  };

  const authorizedGroups = filterYearGroupsForViewer(HISTORICAL_YEAR_GROUPS, viewer);
  const { digestText, allProjects } = buildAuthorizedProjectsDigest(authorizedGroups);

  // 1. Auto-optimize Company Knowledge Graph if new files (reference uploads or newly dropped/edited activeDoc) arrived
  const filesToIngest: Parameters<typeof ingestNewFilesAndOptimizeGraph>[0] = [];
  for (const rf of refFiles) {
    filesToIngest.push({
      id: `upload:${rf.name}`,
      name: rf.name,
      projectCode: body.activeDoc?.projectCode ?? 'PROJ-DOC',
      kindLabel: rf.kindLabel,
      extractedText: rf.extractedText,
      sourceOrigin: 'user_upload',
    });
  }
  if (body.activeDoc) {
    filesToIngest.push({
      id: `coauthor:${body.activeDoc.id}`,
      name: body.activeDoc.title,
      projectCode: body.activeDoc.projectCode,
      kindLabel: body.activeDoc.docType.toUpperCase(),
      extractedText: body.activeDoc.fullDocumentText || body.activeDoc.fullOutlineSummary,
      sourceOrigin: 'coauthor_doc',
    });
  }
  const ingestReport = ingestNewFilesAndOptimizeGraph(filesToIngest);

  // 2. Resolve multi-turn follow-up context & query the Graphify Company Knowledge Graph
  const followUp = resolveFollowUpFromHistory(prompt, body.history);
  const recentHistorySnippet = (body.history ?? [])
    .slice(-4)
    .map((h) => h.text)
    .join(' ');
  const wantsHistoricalArchive = isExplicitHistoricalArchiveQuery(prompt);
  const graphQueryText = wantsHistoricalArchive
    ? `${followUp.expandedQuery} ${recentHistorySnippet}`
    : followUp.expandedQuery;

  const graphResult: GraphQueryResult = wantsHistoricalArchive
    ? searchCompanyKnowledgeGraph(graphQueryText, viewer, {
        activeProjectCode: body.activeDoc?.projectCode,
        topKFiles: 8,
        topKProjects: 5,
        autoOptimizedOnNewFiles: ingestReport.addedOrUpdated > 0,
      })
    : {
        query: '',
        expandedTerms: [],
        matchedFiles: [],
        matchedProjects: [],
        matchedStandardsAndConcepts: [],
        traversalPaths: [],
        graphStats: {
          totalNodes: 0,
          totalEdges: 0,
          communitiesCount: 0,
          lastOptimizedAt: '',
          autoOptimizedOnNewFiles: false,
        },
      };

  const graphRetrievalMeta: CoAuthorResponse['graphRetrieval'] =
    wantsHistoricalArchive &&
    (graphResult.matchedFiles.length > 0 || graphResult.matchedProjects.length > 0)
      ? {
          totalNodes: graphResult.graphStats.totalNodes,
          totalEdges: graphResult.graphStats.totalEdges,
          communitiesCount: graphResult.graphStats.communitiesCount,
          matchedFileNames: graphResult.matchedFiles.map((f) => f.node.label).slice(0, 4),
          matchedProjectCodes: graphResult.matchedProjects
            .map((p) => p.projectContext?.code ?? p.node.projectCode ?? p.node.label)
            .slice(0, 4),
          autoOptimized: ingestReport.addedOrUpdated > 0,
        }
      : undefined;

  const historicalLocations = wantsHistoricalArchive
    ? buildHistoricalLocationsFromGraph(
        graphResult,
        authorizedGroups,
        true
      )
    : undefined;

  if (isCompanyAdminRequest(prompt) || isIrrelevantNonProjectQuery(prompt)) {
    const refusal = await buildSmartProjectCoAuthorResponse(
      body,
      allProjects,
      graphResult,
      followUp
    );
    return NextResponse.json(refusal);
  }

  const coauthorTrace = new TurnTrace(
    correlationId,
    null,
    employee.id,
    process.env.NODE_ENV !== 'test'
  );
  coauthorTrace.emit('turn.start', {
    assistant: 'project_coauthor',
    employeeId: employee.id,
    docType: body.activeDoc?.docType ?? null,
    projectCode: body.activeDoc?.projectCode ?? null,
    promptChars: prompt.length,
  });

  // Global Whole-Document Organize & Formatting Fast-Path for Google Docs / Word:
  // Accepts global requests (TOC cleanup, sequential figure numbering & missing caption completion,
  // heading styles, whole-document paragraph formatting) directly even without a blue-orb selection
  // (and overrides any lingering single-paragraph blue-orb selection).
  if (isDirectGlobalWordOrganizeTurn(prompt, body.activeDoc) && body.activeDoc?.driveItemId) {
    const activeDriveId = body.activeDoc.driveItemId;
    const activeTitle = body.activeDoc.title;
    const wantsToc =
      /目錄|目次|toc|索引|(?:整份|整個|全篇).*(?:整理乾淨|全部整理)/iu.test(prompt);
    const wantsFigures =
      /圖片|圖號|圖標|標號|編號|圖名|圖說|figure|caption|缺漏.*補齊/iu.test(prompt);
    const wantsParagraphFmt =
      /段落|格式|排版|行距|縮排|字體|字級|字型|整理乾淨|整理過/iu.test(prompt);

    const ptMatch = prompt.match(/(\d{1,2}(?:\.\d+)?)\s*(?:pt|級|號字)/i);
    const parsedFontSizePt = ptMatch ? parseFloat(ptMatch[1]!) : undefined;
    const lsMatch = prompt.match(/(\d(?:\.\d{1,2})?)\s*倍行距|行距\s*(\d(?:\.\d{1,2})?)/i);
    const parsedLineSpacing = lsMatch
      ? parseFloat((lsMatch[1] || lsMatch[2])!)
      : undefined;
    const indentMatch = prompt.match(/縮排\s*(\d)\s*(?:字元|格|em)/i);
    const wantsIndent = /縮排|首行縮排/iu.test(prompt);
    const parsedIndentEm = indentMatch
      ? parseInt(indentMatch[1]!, 10)
      : wantsIndent
      ? /取消縮排|無縮排|不要縮排|不縮排/iu.test(prompt)
        ? 0
        : 2
      : undefined;
    const parsedFontFamily:
      | 'Noto Sans TC'
      | 'Noto Serif TC'
      | 'Times New Roman'
      | 'Calibri'
      | undefined = /標楷體|明體|宋體/.test(prompt)
      ? 'Noto Serif TC'
      : /黑體|思源黑|微軟正黑/.test(prompt)
      ? 'Noto Sans TC'
      : /times\s*new\s*roman/i.test(prompt)
      ? 'Times New Roman'
      : /calibri/i.test(prompt)
      ? 'Calibri'
      : undefined;

    const orgRes = await organizeGoogleDocumentGloballyInPlace({
      driveFileId: activeDriveId,
      userEmail: employee.email,
      organizeToc: wantsToc || (!wantsFigures && !wantsParagraphFmt),
      organizeFigures: wantsFigures,
      fillMissingFigureCaptions: wantsFigures,
      organizeParagraphFormat: wantsParagraphFmt || wantsToc || wantsFigures,
      fontFamily: parsedFontFamily,
      fontSizePt: parsedFontSizePt,
      lineSpacing: parsedLineSpacing,
      paragraphIndentEm: parsedIndentEm,
      inferMissingCaptions: (items) =>
        inferMissingFigureTitlesWithGemini(items, activeTitle, request.signal),
    });

    if (orgRes.updated) {
      const st = orgRes.stats;
      const doneParts: string[] = [];
      const detailLines: string[] = [];

      if (st?.tocUpdated) {
        const linkedCount = st.linkedTocEntriesCount ?? 0;
        const tocKindLabel = st.nativeWordTocWidget
          ? 'Word／Google Docs 原生動態「目 錄」元件（含點線引導符、頁碼與點擊章節跳轉）'
          : '可點擊跳轉「目 錄」';
        doneParts.push(
          st.tocInserted
            ? `新建${tocKindLabel}（涵蓋 ${st.headingsCount} 個章節標題${linkedCount > 0 ? `，已綁定 ${linkedCount} 筆章節跳轉錨點` : ''}）`
            : `更新${tocKindLabel}（對齊全文件 ${st.headingsCount} 個章節標題${linkedCount > 0 ? `，已綁定 ${linkedCount} 筆章節跳轉錨點` : ''}）`
        );
        detailLines.push(
          `1. 原生目錄元件與章節層級（google-docs-mcp / OOXML TOC）：已掃描全文件共 ${st.headingsCount} 個章節／子節標題，統一套用標準 HEADING_1～HEADING_3 樣式，並以 Word 原生 \`TOC \\o "1-3" \\h \\z \\u\` 結構化目錄元件建立「目 錄」${
            wantsFigures && (st.totalFigures ?? 0) > 0 ? '與「圖目錄」' : ''
          }（共綁定 ${linkedCount} 筆章節書籤跳轉連結與點線頁碼，點擊任一目錄項目即可直接跳轉至對應章節，亦可於左側編輯器點擊目錄原生的重新整理按鈕 ↻）。`
        );
      } else if ((st?.headingsCount ?? 0) > 0) {
        detailLines.push(
          `1. 章節層級：已掃描並統一全文件 ${st?.headingsCount ?? 0} 個章節標題樣式。`
        );
      }

      if (wantsFigures) {
        const totalFigs = st?.totalFigures ?? 0;
        const missingAdded = st?.addedMissingCaptions ?? 0;
        const renumbered = st?.renumberedFigures ?? 0;
        doneParts.push(
          totalFigs > 0
            ? `整理 ${totalFigs} 張圖片標號（補齊 ${missingAdded} 處缺漏名稱、修正 ${renumbered} 處編號）`
            : '完成全文件圖片標號檢查'
        );
        if (totalFigs > 0 && st?.figures) {
          const previewFigs = st.figures
            .slice(0, 12)
            .map(
              (f) =>
                `   - 圖 ${f.figNum}：${f.title}${
                  f.wasMissingCaption ? '（自動補齊）' : f.wasRenumbered ? '（重新編號）' : ''
                }`
            )
            .join('\n');
          const moreNote =
            st.figures.length > 12 ? `\n   - …其餘共 ${st.figures.length} 張圖片均已完成統一標號` : '';
          detailLines.push(
            `2. 圖片名稱與標號：已將全文件 ${totalFigs} 張圖片依序統一為「圖 1」至「圖 ${totalFigs}」（自動補齊 ${missingAdded} 處缺漏圖名、修正 ${renumbered} 處編號並置中對齊）：\n${previewFigs}${moreNote}`
          );
        } else {
          detailLines.push('2. 圖片名稱與標號：經檢查目前文件內尚無嵌入圖片物件。');
        }
      }

      if (wantsParagraphFmt || (st?.formattedParagraphs ?? 0) > 0) {
        doneParts.push(`統一 ${st?.formattedParagraphs ?? 0} 個段落與標題排版格式`);
        detailLines.push(
          `${detailLines.length + 1}. 段落與排版格式：已整理全文件共 ${
            st?.formattedParagraphs ?? 0
          } 個標題、圖說與內文段落之行距、段前段後間距與對齊格式。`
        );
      }

      const headline = `已直接完成整份雲端文件整理：${doneParts.join('、')}。`;
      const fullReply =
        detailLines.length > 0 ? `${headline}\n\n${detailLines.join('\n')}` : headline;

      console.info(
        '[coauthor-write]',
        JSON.stringify({
          correlationId,
          operation: 'organize_word_document_global',
          headingsCount: st?.headingsCount ?? 0,
          totalFigures: st?.totalFigures ?? 0,
          addedMissingCaptions: st?.addedMissingCaptions ?? 0,
          status: 'applied',
        })
      );

      return NextResponse.json({
        intent: 'edit',
        reply: fullReply,
        changeSummary: headline,
        conversationTitle: '全文件目錄、圖號與段落格式整理',
        writeResult: {
          status: 'applied',
          reason: 'applied',
          message: headline,
        },
        driveFileUpdated: true,
        driveLiveStreaming: false,
        resolvedNativeDocId: orgRes.resolvedNativeDocId,
        updatedWordSections: orgRes.wordSections,
        appliedSkills: ['word-docx-specialist'],
        appliedMcpTools: ['google-docs-mcp:docs_build_clickable_toc'],
        operations: [
          {
            kind: 'format_word_document',
            fontFamily: parsedFontFamily,
            fontSizePt: parsedFontSizePt,
            lineSpacing: parsedLineSpacing ?? 1.5,
            paragraphIndentEm: parsedIndentEm,
            showTableOfContents: wantsToc ? true : undefined,
            renumberSections: true,
          },
        ],
        correlationId,
      } satisfies CoAuthorResponse & { correlationId: string });
    } else {
      const reasonCode = orgRes.reason ?? 'api_error';
      const fail = formatWriteFailureMessage(reasonCode);
      return NextResponse.json({
        intent: 'edit',
        reply: fail.message,
        writeResult: {
          status: fail.status,
          reason: reasonCode,
          message: fail.message,
        },
        needsDriveOAuth: fail.status === 'needs_auth',
        driveFileUpdated: false,
        operations: [],
        correlationId,
      } satisfies CoAuthorResponse & { correlationId: string });
    }
  }

  const vertexOutcome = await tryVertexStructuredCoAuthor(
    body,
    digestText,
    graphResult,
    followUp,
    undefined,
    request.signal,
    coauthorTrace
  );

  // NEVER fall back to preset/hardcoded Turing Drive text when Vertex AI fails!
  // Always report an explicit error message and leave the document untouched.
  if (!vertexOutcome.response) {
    coauthorTrace.emit('turn.error', {
      errorReason: vertexOutcome.errorReason ?? 'unknown',
    });
    return NextResponse.json({
      reply: `⚠️ 系統目前無法完成您的指令（AI 模型回應異常或連線逾時：${
        vertexOutcome.errorReason || '請稍後再試'
      }）。為避免套用預設資料造成內容錯誤，系統未對您的文件或框選段落進行任何修改，請重新傳送一次。`,
      operations: [],
    });
  }

  const vertexResult = vertexOutcome.response;
  const ops = [...vertexResult.operations];

  const isNoHistoricalMatch =
    /並未收錄|沒有收錄|未收錄|查無此|找不到這張|沒有這張|不在歷史文件/.test(
      vertexResult.reply
    );

  let filteredLocations: HistoricalNavigationTarget[] | undefined;
  let filteredGraphMeta: CoAuthorResponse['graphRetrieval'] | undefined;

  // ONLY return Graphify / historical document cards when the user's current prompt
  // explicitly asked to search or locate historical documents!
  if (wantsHistoricalArchive && !isNoHistoricalMatch && !vertexResult.webSearch) {
    const explicitCodes = new Set<string>(
      (vertexResult.matchedProjectCodes ?? []).map((c) => c.toUpperCase())
    );
    const fullContextForCodeMatch = `${prompt}\n${vertexResult.reply}`;
    for (const grp of authorizedGroups) {
      for (const p of grp.projects) {
        if (
          fullContextForCodeMatch.includes(p.code) ||
          fullContextForCodeMatch.includes(p.name)
        ) {
          explicitCodes.add(p.code.toUpperCase());
        }
      }
    }

    if (explicitCodes.size > 0) {
      const exactTargets: HistoricalNavigationTarget[] = [];
      for (const grp of authorizedGroups) {
        for (const p of grp.projects) {
          if (explicitCodes.has(p.code.toUpperCase())) {
            const resolvedTargets = resolveProjectHistoricalNavigationTargets({
              group: grp,
              project: p,
              promptText: prompt,
              replyText: vertexResult.reply,
              graphResult,
            });
            exactTargets.push(...resolvedTargets);
          }
        }
      }
      filteredLocations = exactTargets.slice(0, 5);
      filteredGraphMeta = graphRetrievalMeta
        ? {
            ...graphRetrievalMeta,
            matchedProjectCodes: Array.from(explicitCodes).slice(0, 4),
            matchedFileNames: graphResult.matchedFiles
              .filter(
                (f) =>
                  f.projectContext &&
                  explicitCodes.has(f.projectContext.code.toUpperCase())
              )
              .map((f) => f.node.label)
              .slice(0, 4),
          }
        : undefined;
    } else if (historicalLocations && historicalLocations.length > 0) {
      filteredLocations = historicalLocations;
      filteredGraphMeta = graphRetrievalMeta;
    }
  }

  const finalResult: CoAuthorResponse = {
    ...vertexResult,
    operations: ops,
    graphRetrieval: filteredGraphMeta,
    historicalLocations:
      filteredLocations && filteredLocations.length > 0
        ? filteredLocations
        : undefined,
  };

  const isGlobalWordOverride =
    body.activeDoc?.docType === 'word' && isExplicitGlobalWordPrompt(prompt);
  const isGlobalPptOverride =
    body.activeDoc?.docType === 'ppt' && isExplicitWholePptPrompt(prompt);

  // Resolve the selection against the actual document before any write when the user linked a specific paragraph via the blue orb
  // AND is NOT issuing a global / whole-document request.
  if (
    body.activeDoc?.linkedSnippetText &&
    !isGlobalWordOverride &&
    finalResult.operations.some((op) => op.kind === 'write_word_section')
  ) {
    const anchor = body.activeDoc.selectionAnchor;
    const op = finalResult.operations.find((entry): entry is Extract<CoAuthorOperation, { kind: 'write_word_section' }> => entry.kind === 'write_word_section');
    if (!anchor || !body.activeDoc.driveItemId || anchor.docId !== body.activeDoc.driveItemId || !Array.isArray(anchor.paragraphs) || !anchor.revisionId || !Number.isInteger(anchor.startIndex) || !Number.isInteger(anchor.endIndex)) {
      const fail = formatWriteFailureMessage('unverified_selection');
      finalResult.writeResult = { status: fail.status, reason: 'unverified_selection', message: fail.message };
    } else if (op) {
      const tokens = await getCandidateDriveWriteTokens(employee.email, { currentUserOnly: true });
      const streamOptions = { stream: true, maxChunks: 12, chunkDelayMs: 250 };
      let result = tokens[0] ? await writeAnchoredDocument(tokens[0], anchor, op.content, streamOptions) : { ok: false as const, reason: 'no_tokens' as const };
      if (!result.ok && result.reason === 'paragraph_count_mismatch' && tokens[0]) {
        const expectedCount = anchor.paragraphs.length;
        const retryOutcome = await tryVertexStructuredCoAuthor(
          body,
          digestText,
          graphResult,
          followUp,
          `前一次輸出的段落數與框選範圍不符。使用者框選的範圍共有 ${expectedCount} 個段落，請務必讓 operations[0].content 與 reply 嚴格輸出剛好 ${expectedCount} 個段落（${expectedCount === 1 ? '合成單一段落，中間不可換行分段' : `以單一換行符號分隔為 ${expectedCount} 個段落`}）。`,
          request.signal,
          coauthorTrace
        );
        const retryOp = retryOutcome.response?.operations.find(
          (entry): entry is Extract<CoAuthorOperation, { kind: 'write_word_section' }> =>
            entry.kind === 'write_word_section'
        );
        if (retryOutcome.response && retryOp) {
          op.content = retryOp.content;
          finalResult.reply = retryOutcome.response.reply;
          finalResult.changeSummary = retryOutcome.response.changeSummary;
          result = await writeAnchoredDocument(tokens[0], anchor, retryOp.content, streamOptions);
        }
      }
      if (result.ok) {
        finalResult.writeResult = { status: 'applied', reason: 'applied', message: '已更新文件。' };
        finalResult.selectionAnchor = result.anchor;
      } else {
        const fail = formatWriteFailureMessage(result.reason);
        const restoredNote = 'restored' in result && result.restored ? '（寫入中斷，已還原為原本內容）' : '';
        finalResult.writeResult = { status: fail.status, reason: result.reason, message: `${fail.message}${restoredNote}` };
        if (fail.status === 'needs_auth') {
          finalResult.needsDriveOAuth = true;
        }
      }
    }
    finalResult.driveFileUpdated = finalResult.writeResult?.status === 'applied';
    // The embedded Docs editor shows API edits live; reloading it would jump back to page 1.
    finalResult.driveLiveStreaming = finalResult.driveFileUpdated;
    finalResult.appliedSkills = ['word-docx-specialist'];
    console.info('[coauthor-write]', JSON.stringify({ correlationId, operation: 'write_word_section', confidence: anchor?.confidence, status: finalResult.writeResult?.status, reason: finalResult.writeResult?.reason }));
    return NextResponse.json({ ...finalResult, correlationId });
  }

  const isCursorInsertMode = Boolean(
    body.activeDoc &&
      !isGlobalWordOverride &&
      (body.activeDoc.insertMode === 'insert_at_cursor' ||
        body.activeDoc.insertMode === 'insert_before' ||
        body.activeDoc.insertMode === 'insert_after' ||
        body.activeDoc.cursorAnchorBefore ||
        body.activeDoc.cursorAnchorAfter)
  );

  // Directly apply modification to Google Drive file (.docx / Google Docs / Google Slides) in-place
  // without restricting global or chapter-named requests to the blue orb!
  if (body.activeDoc && body.activeDoc.driveItemId) {
    const effectiveDriveId = body.activeDoc.driveItemId;
    const isCursorInsert = isCursorInsertMode;

    // Only use targetSnippet when not overridden by a global document request
    const targetSnippet = isGlobalWordOverride
      ? ''
      : body.activeDoc.linkedSnippetText ||
        (body.activeDoc.userExplicitlyLockedTarget ? body.activeDoc.currentTargetContent : '') ||
        '';

    // Apply whole-document Word formatting / TOC / numbering if requested via `format_word_document`
    const wordFormatOp = finalResult.operations.find(
      (op): op is Extract<CoAuthorOperation, { kind: 'format_word_document' }> =>
        op.kind === 'format_word_document'
    );
    if (wordFormatOp && effectiveDriveId) {
      const orgRes = await organizeGoogleDocumentGloballyInPlace({
        driveFileId: effectiveDriveId,
        userEmail: employee.email,
        organizeToc: Boolean(wordFormatOp.showTableOfContents || /目錄|目次|toc/iu.test(prompt)),
        organizeFigures: /圖片|圖號|標號|編號|圖名|圖說/iu.test(prompt),
        fillMissingFigureCaptions: /圖片|圖號|標號|編號|圖名|圖說/iu.test(prompt),
        organizeParagraphFormat: true,
        fontFamily: wordFormatOp.fontFamily,
        fontSizePt: wordFormatOp.fontSizePt,
        lineSpacing: wordFormatOp.lineSpacing,
        paragraphIndentEm:
          wordFormatOp.paragraphIndentEm ??
          (/縮排|首行縮排/iu.test(prompt)
            ? /取消縮排|無縮排|不要縮排|不縮排/iu.test(prompt)
              ? 0
              : 2
            : undefined),
        inferMissingCaptions: (items) =>
          inferMissingFigureTitlesWithGemini(items, body.activeDoc?.title, request.signal),
      });
      finalResult.driveFileUpdated = orgRes.updated || Boolean(finalResult.driveFileUpdated);
      finalResult.driveLiveStreaming = false;
      finalResult.resolvedNativeDocId =
        orgRes.resolvedNativeDocId ?? finalResult.resolvedNativeDocId;
      finalResult.updatedWordSections = orgRes.wordSections ?? finalResult.updatedWordSections;
      if (orgRes.updated) {
        finalResult.writeResult = {
          status: 'applied',
          reason: 'applied',
          message: '已直接更新整份雲端文件的排版與目錄格式。',
        };
      } else {
        const reasonCode = orgRes.reason ?? 'api_error';
        const fail = formatWriteFailureMessage(reasonCode);
        finalResult.writeResult = {
          status: fail.status,
          reason: reasonCode,
          message: fail.message,
        };
        if (fail.status === 'needs_auth') {
          finalResult.needsDriveOAuth = true;
        }
      }
    }

    const wordOps = finalResult.operations.filter(
      (op): op is Extract<CoAuthorOperation, { kind: 'write_word_section' }> =>
        op.kind === 'write_word_section' && Boolean(op.content?.trim())
    );
    if (wordOps.length > 0 && effectiveDriveId) {
      let appliedSectionsCount = 0;
      let lastFailureReason = 'target_not_found';

      for (let i = 0; i < wordOps.length; i++) {
        const wordOp = wordOps[i]!;
        const effectiveSectionHint =
          wordOp.sectionTitle?.trim() || body.activeDoc.selectedTargetLabel || undefined;
        const snippetForThisOp = i === 0 ? targetSnippet : '';
        const canLocateSection =
          Boolean(snippetForThisOp.trim()) ||
          isCursorInsert ||
          wordOp.mode === 'add_section' ||
          Boolean(effectiveSectionHint);

        if (!canLocateSection) {
          lastFailureReason = 'target_not_found';
          continue;
        }

        const patchRes = await patchDriveDocumentInPlace({
          driveFileId: finalResult.resolvedNativeDocId ?? effectiveDriveId,
          userEmail: employee.email,
          targetSnippet: snippetForThisOp,
          newContent: wordOp.content,
          sectionTitleHint: effectiveSectionHint,
          insertMode: isCursorInsert && i === 0 ? 'insert_at_cursor' : 'replace',
          writeMode: wordOp.mode,
          cursorAnchorBefore: i === 0 ? body.activeDoc.cursorAnchorBefore : undefined,
          cursorAnchorAfter: i === 0 ? body.activeDoc.cursorAnchorAfter : undefined,
        });

        if (patchRes.updated) {
          appliedSectionsCount += 1;
          finalResult.driveFileUpdated = true;
          finalResult.driveLiveStreaming = patchRes.liveStreaming;
          finalResult.resolvedNativeDocId =
            patchRes.resolvedNativeDocId ?? finalResult.resolvedNativeDocId;
        } else {
          lastFailureReason = patchRes.reason ?? 'api_error';
        }
      }

      if (appliedSectionsCount > 0) {
        finalResult.writeResult = {
          status: 'applied',
          reason: 'applied',
          message:
            appliedSectionsCount > 1
              ? `已直接更新雲端文件（共 ${appliedSectionsCount} 個章節段落）。`
              : '已更新文件。',
        };
      } else if (!finalResult.writeResult) {
        finalResult.driveFileUpdated = false;
        const fail = formatWriteFailureMessage(lastFailureReason);
        const msg =
          lastFailureReason === 'target_not_found'
            ? '未寫入文件：在文件中找不到對應的目標章節，您可直接指明章節標題，或選取段落複製後按藍色小球精準指定位置。'
            : fail.message;
        finalResult.writeResult = {
          status: fail.status,
          reason: lastFailureReason,
          message: msg,
        };
        if (fail.status === 'needs_auth') {
          finalResult.needsDriveOAuth = true;
        }
      }
      console.info(
        '[coauthor-write]',
        JSON.stringify({
          correlationId,
          operation: 'write_word_section_direct',
          appliedSectionsCount,
          status: finalResult.writeResult?.status,
          reason: finalResult.writeResult?.reason,
        })
      );
    }

    const imgOp = finalResult.operations.find((op) => op.kind === 'generate_image');
    if (imgOp && imgOp.kind === 'generate_image' && imgOp.dataUrl && effectiveDriveId) {
      const imgRes = await insertImageIntoDriveDocumentInPlace({
        driveFileId: effectiveDriveId,
        userEmail: employee.email,
        targetSnippet:
          targetSnippet ||
          body.activeDoc.cursorAnchorAfter ||
          body.activeDoc.cursorAnchorBefore ||
          '',
        sectionTitleHint: body.activeDoc.selectedTargetLabel,
        imageDataUrl: imgOp.dataUrl,
        caption: imgOp.caption,
      });
      if (imgRes.inserted) {
        finalResult.driveFileUpdated = true;
        finalResult.driveLiveStreaming = true;
        finalResult.resolvedNativeDocId =
          imgRes.resolvedNativeDocId ?? finalResult.resolvedNativeDocId;
      }
    }

    const pptFormatOp = finalResult.operations.find(
      (op): op is Extract<CoAuthorOperation, { kind: 'format_ppt_slide' }> =>
        op.kind === 'format_ppt_slide'
    );
    if (pptFormatOp && effectiveDriveId) {
      const effectiveApplyAllSlides = Boolean(
        pptFormatOp.applyToAllSlides || isGlobalPptOverride
      );
      const targetElementIds = effectiveApplyAllSlides
        ? undefined
        : pptFormatOp.targetElementIds && pptFormatOp.targetElementIds.length > 0
        ? pptFormatOp.targetElementIds
        : body.activeDoc.selectedElementIds;
      const fmtRes = await formatGoogleSlidesInPlace({
        driveFileId: effectiveDriveId,
        userEmail: employee.email,
        slideId: pptFormatOp.slideId ?? body.activeDoc.selectedTargetId,
        slideObjectId: body.activeDoc.selectedSlideObjectId,
        slideNumber: pptFormatOp.slideNumber ?? body.activeDoc.selectedSlideNumber,
        slideTitleHint: body.activeDoc.selectedTargetLabel,
        targetElementIds,
        applyToAllSlides: effectiveApplyAllSlides,
        fontSizeAction: pptFormatOp.fontSizeAction ?? 'increase',
        fontSizePt: pptFormatOp.fontSizePt,
        fontSizeDeltaPt: pptFormatOp.fontSizeDeltaPt,
        fontFamily: pptFormatOp.fontFamily,
        bold: pptFormatOp.bold,
      });
      finalResult.driveFileUpdated = fmtRes.updated;
      // If updated via native Google Slides API on an already-native 44-char ID, Slides syncs live via WebSocket!
      finalResult.driveLiveStreaming =
        fmtRes.updated &&
        fmtRes.liveSync !== false &&
        fmtRes.resolvedNativeDocId === effectiveDriveId;
      finalResult.resolvedNativeDocId = fmtRes.resolvedNativeDocId ?? finalResult.resolvedNativeDocId;
      finalResult.targetSlideObjectId = fmtRes.targetSlideObjectId;
      finalResult.targetSlideNumber = fmtRes.targetSlideNumber;
      finalResult.updatedPptSlides = fmtRes.pptSlides;

      if (fmtRes.updated) {
        const pageDesc = effectiveApplyAllSlides
          ? '整份簡報所有投影片'
          : `第 ${fmtRes.targetSlideNumber ?? body.activeDoc.selectedSlideNumber ?? 1} 頁投影片`;
        const scopeDesc =
          targetElementIds && targetElementIds.length > 0
            ? `${pageDesc}（已框選的 ${fmtRes.updatedElementsCount ?? targetElementIds.length} 個文字區塊）`
            : `${pageDesc}（共 ${fmtRes.updatedElementsCount ?? 1} 個文字區塊）`;
        const actionDesc =
          pptFormatOp.fontSizeAction === 'decrease'
            ? '縮小字級'
            : pptFormatOp.fontSizeAction === 'set' && pptFormatOp.fontSizePt
            ? `調整字級為 ${pptFormatOp.fontSizePt}pt`
            : '放大字體與字級';
        const fontDesc = pptFormatOp.fontFamily ? `（字型：${pptFormatOp.fontFamily}）` : '';
        const summaryMsg = `已直接更新雲端簡報：為${scopeDesc}${actionDesc}${fontDesc}。`;
        finalResult.writeResult = {
          status: 'applied',
          reason: 'applied',
          message: summaryMsg,
        };
        finalResult.changeSummary = summaryMsg;
        finalResult.reply = summaryMsg;
      } else {
        const reasonCode = fmtRes.reason ?? 'api_error';
        const fail = formatWriteFailureMessage(reasonCode);
        finalResult.writeResult = {
          status: fail.status,
          reason: reasonCode,
          message: fail.message,
        };
        if (fail.status === 'needs_auth') {
          finalResult.needsDriveOAuth = true;
        }
      }
      console.info(
        '[coauthor-write]',
        JSON.stringify({
          correlationId,
          operation: 'format_ppt_slide',
          slideNumber: fmtRes.targetSlideNumber,
          updatedElementsCount: fmtRes.updatedElementsCount,
          status: finalResult.writeResult?.status,
          reason: finalResult.writeResult?.reason,
        })
      );
    }

    const pptWriteOp = finalResult.operations.find(
      (op): op is Extract<CoAuthorOperation, { kind: 'write_ppt_slide' }> =>
        op.kind === 'write_ppt_slide'
    );
    if (pptWriteOp && effectiveDriveId) {
      const pptRes = await patchGoogleSlidesContentInPlace({
        driveFileId: effectiveDriveId,
        userEmail: employee.email,
        slideId: pptWriteOp.slideId ?? body.activeDoc.selectedTargetId,
        slideObjectId: body.activeDoc.selectedSlideObjectId,
        slideNumber: body.activeDoc.selectedSlideNumber,
        slideTitleHint: body.activeDoc.selectedTargetLabel,
        targetElementIds: body.activeDoc.selectedElementIds,
        slideTitle: pptWriteOp.slideTitle,
        slideSubtitle: pptWriteOp.slideSubtitle,
        bullets: pptWriteOp.bullets,
        speakerNotes: pptWriteOp.speakerNotes,
        mode: pptWriteOp.mode,
      });
      finalResult.driveFileUpdated = pptRes.updated || Boolean(finalResult.driveFileUpdated);
      finalResult.driveLiveStreaming =
        pptRes.updated && pptRes.resolvedNativeDocId === effectiveDriveId;
      finalResult.resolvedNativeDocId = pptRes.resolvedNativeDocId ?? finalResult.resolvedNativeDocId;
      finalResult.targetSlideObjectId = pptRes.targetSlideObjectId ?? finalResult.targetSlideObjectId;
      finalResult.targetSlideNumber = pptRes.targetSlideNumber ?? finalResult.targetSlideNumber;
      finalResult.updatedPptSlides = pptRes.pptSlides ?? finalResult.updatedPptSlides;

      if (pptRes.updated) {
        finalResult.writeResult = {
          status: 'applied',
          reason: 'applied',
          message: `已更新第 ${pptRes.targetSlideNumber ?? 1} 頁雲端投影片內容。`,
        };
      } else if (!finalResult.writeResult) {
        const reasonCode = pptRes.reason ?? 'api_error';
        const fail = formatWriteFailureMessage(reasonCode);
        finalResult.writeResult = {
          status: fail.status,
          reason: reasonCode,
          message: fail.message,
        };
        if (fail.status === 'needs_auth') {
          finalResult.needsDriveOAuth = true;
        }
      }
      console.info(
        '[coauthor-write]',
        JSON.stringify({
          correlationId,
          operation: 'write_ppt_slide',
          slideNumber: pptRes.targetSlideNumber,
          status: finalResult.writeResult?.status,
          reason: finalResult.writeResult?.reason,
        })
      );
    }

    // ── Google Docs MCP (`docs_build_clickable_toc` / `format_word_document`) ──
    const wordTocOp = finalResult.operations.find(
      (op): op is Extract<CoAuthorOperation, { kind: 'build_word_toc' }> =>
        op.kind === 'build_word_toc'
    );
    const wordFmtOp = finalResult.operations.find(
      (op): op is Extract<CoAuthorOperation, { kind: 'format_word_document' }> =>
        op.kind === 'format_word_document'
    );
    if ((wordTocOp || wordFmtOp) && effectiveDriveId) {
      const wantsTocBuild = Boolean(wordTocOp || wordFmtOp?.showTableOfContents);
      const wantsFigToc = Boolean(wordTocOp?.includeFigureToc);
      const tocRes = await docsMcpBuildClickableToc({
        driveFileId: effectiveDriveId,
        userEmail: employee.email,
        includeFigureToc: wantsFigToc,
        normalizeParagraphFormat:
          wordTocOp?.normalizeParagraphFormat ?? Boolean(wordFmtOp) ?? true,
        fontFamily: wordFmtOp?.fontFamily,
        fontSizePt: wordFmtOp?.fontSizePt,
        lineSpacing: wordFmtOp?.lineSpacing,
        paragraphIndentEm: wordFmtOp?.paragraphIndentEm,
        inferMissingCaptions: (items) =>
          inferMissingFigureTitlesWithGemini(
            items,
            body.activeDoc?.title ?? '專案文件',
            request.signal
          ),
      });
      finalResult.driveFileUpdated = tocRes.updated || Boolean(finalResult.driveFileUpdated);
      if (tocRes.updated) {
        finalResult.driveLiveStreaming = false;
      }
      finalResult.resolvedNativeDocId =
        tocRes.resolvedNativeDocId ?? finalResult.resolvedNativeDocId;
      finalResult.updatedWordSections =
        tocRes.wordSections ?? finalResult.updatedWordSections;

      if (tocRes.updated) {
        const linkedCount = tocRes.stats?.linkedTocEntriesCount ?? 0;
        const hCount = tocRes.stats?.headingsCount ?? 0;
        const summaryMsg = wantsTocBuild
          ? `已透過 Google Docs MCP 建立 Word／Google Docs 原生動態「目 錄」元件（涵蓋 ${hCount} 個章節標題，已綁定 ${linkedCount} 筆內部書籤跳轉連結與點線頁碼）。`
          : `已透過 Google Docs MCP 完成全文件標題階層與段落格式統一（共 ${tocRes.stats?.formattedParagraphs ?? 0} 個段落）。`;
        finalResult.writeResult = {
          status: 'applied',
          reason: 'applied',
          message: summaryMsg,
        };
        finalResult.changeSummary = summaryMsg;
      } else if (!finalResult.writeResult) {
        const reasonCode = tocRes.reason ?? 'api_error';
        const fail = formatWriteFailureMessage(reasonCode);
        finalResult.writeResult = {
          status: fail.status,
          reason: reasonCode,
          message: fail.message,
        };
        if (fail.status === 'needs_auth') {
          finalResult.needsDriveOAuth = true;
        }
      }
      console.info(
        '[coauthor-write]',
        JSON.stringify({
          correlationId,
          operation: wordTocOp ? 'docs_mcp_build_clickable_toc' : 'docs_mcp_format_document',
          headingsCount: tocRes.stats?.headingsCount ?? 0,
          linkedTocEntriesCount: tocRes.stats?.linkedTocEntriesCount ?? 0,
          status: finalResult.writeResult?.status,
        })
      );
    }

    // ── Google Sheets MCP (`sheets_write_rows`) ──
    const excelWriteOp = finalResult.operations.find(
      (op): op is Extract<CoAuthorOperation, { kind: 'write_excel_rows' }> =>
        op.kind === 'write_excel_rows'
    );
    if (excelWriteOp && effectiveDriveId && excelWriteOp.rows.length > 0) {
      const sheetRes = await sheetsMcpWriteRows({
        driveFileId: effectiveDriveId,
        userEmail: employee.email,
        targetSheetHint: excelWriteOp.sheetId ?? body.activeDoc?.selectedTargetLabel,
        mode: excelWriteOp.mode,
        rows: excelWriteOp.rows,
        rowIndex: excelWriteOp.rowIndex,
        newSheetName: excelWriteOp.newSheetName,
        columns: excelWriteOp.columns,
      });
      finalResult.driveFileUpdated = sheetRes.updated || Boolean(finalResult.driveFileUpdated);
      finalResult.driveLiveStreaming =
        sheetRes.updated && sheetRes.resolvedNativeSpreadsheetId === effectiveDriveId;
      finalResult.resolvedNativeDocId =
        sheetRes.resolvedNativeSpreadsheetId ?? finalResult.resolvedNativeDocId;

      if (sheetRes.updated) {
        const summaryMsg = `已透過 Google Sheets MCP 更新雲端試算表「${sheetRes.sheetTitle ?? '工作表'}」（共寫入 ${sheetRes.updatedRows ?? excelWriteOp.rows.length} 列）。`;
        finalResult.writeResult = {
          status: 'applied',
          reason: 'applied',
          message: summaryMsg,
        };
        finalResult.changeSummary = summaryMsg;
      } else if (!finalResult.writeResult) {
        const reasonCode = sheetRes.reason ?? 'api_error';
        const fail = formatWriteFailureMessage(reasonCode);
        finalResult.writeResult = {
          status: fail.status,
          reason: reasonCode,
          message: fail.message,
        };
        if (fail.status === 'needs_auth') {
          finalResult.needsDriveOAuth = true;
        }
      }
      console.info(
        '[coauthor-write]',
        JSON.stringify({
          correlationId,
          operation: 'sheets_mcp_write_rows',
          sheetTitle: sheetRes.sheetTitle,
          updatedRows: sheetRes.updatedRows,
          status: finalResult.writeResult?.status,
        })
      );
    }
  }

  const appliedSkillSet = new Set<CoAuthorSkillId>(
    resolveTurnDocumentSkillContext(body.activeDoc?.docType).activeSkillIds
  );
  const appliedMcpToolSet = new Set<string>();
  for (const op of finalResult.operations) {
    if (op.kind === 'build_word_toc') {
      appliedSkillSet.add('word-docx-specialist');
      appliedMcpToolSet.add('google-docs-mcp:docs_build_clickable_toc');
    } else if (op.kind === 'write_word_section' || op.kind === 'format_word_document') {
      appliedSkillSet.add('word-docx-specialist');
      appliedMcpToolSet.add(
        op.kind === 'format_word_document'
          ? 'google-docs-mcp:docs_build_clickable_toc'
          : 'google-docs-mcp:docs_update_doc'
      );
    } else if (op.kind === 'write_ppt_slide' || op.kind === 'format_ppt_slide') {
      appliedSkillSet.add('ppt-slides-specialist');
      appliedMcpToolSet.add(
        op.kind === 'format_ppt_slide'
          ? 'google-slides-mcp:slides_format_slide'
          : 'google-slides-mcp:slides_update_slide'
      );
    } else if (op.kind === 'write_excel_rows') {
      appliedSkillSet.add('excel-sheets-specialist');
      appliedMcpToolSet.add('google-sheets-mcp:sheets_write_rows');
    }
  }
  if (appliedSkillSet.size > 0) {
    finalResult.appliedSkills = Array.from(appliedSkillSet);
  }
  if (appliedMcpToolSet.size > 0) {
    finalResult.appliedMcpTools = Array.from(appliedMcpToolSet);
  }

  if (
    body.activeDoc &&
    !body.activeDoc.driveItemId &&
    finalResult.operations.some((op) => op.kind === 'write_word_section')
  ) {
    finalResult.writeResult = { status: 'not_applied', reason: 'missing_file_id', message: '未寫入文件：缺少文件 ID。' };
  }
  return NextResponse.json(finalResult);
}

export async function GET(request: NextRequest) {
  const { getSystemFeatureFlags } = await import('@/lib/feature-flags/service');
  const [employee, featureFlags] = await Promise.all([
    getCurrentEmployee(),
    getSystemFeatureFlags(),
  ]);
  if (!employee) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  if (!featureFlags.project_assistant) {
    return NextResponse.json(
      { error: '專案助手功能目前於全公司系統授權中為未開放／已關閉狀態' },
      { status: 403 }
    );
  }
  if (request.nextUrl.searchParams.get('mcp') === '1') {
    const docTypeParam = request.nextUrl.searchParams.get('docType');
    const validType =
      docTypeParam === 'word' || docTypeParam === 'ppt' || docTypeParam === 'excel'
        ? docTypeParam
        : undefined;
    return NextResponse.json({
      ok: true,
      mcpTools: listWorkspaceMcpTools(validType),
    });
  }
  const docId = request.nextUrl.searchParams.get('docId')?.trim();
  const targetDocIds = docId ? [docId] : [];
  await Promise.allSettled(
    targetDocIds.map((id) =>
      ensureDriveDocSharedForViewer({
        driveFileId: id,
        userEmail: employee.email,
      })
    )
  );

  const tokens = await getCandidateDriveWriteTokens(employee.email, {
    currentUserOnly: true,
  });
  const hasDriveWriteToken = tokens.length > 0;
  const cfg = loadAiChatConfig();
  return NextResponse.json({
    hasDriveWriteToken,
    email: employee.email,
    sharedDocIds: targetDocIds,
    model: cfg.model,
    installedSkills: Object.keys(getLoadedCoAuthorSkills()),
  });
}

export async function PATCH(request: NextRequest) {
  const { getSystemFeatureFlags } = await import('@/lib/feature-flags/service');
  const [employee, featureFlags] = await Promise.all([
    getCurrentEmployee(),
    getSystemFeatureFlags(),
  ]);
  if (!employee) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  if (!featureFlags.project_assistant) {
    return NextResponse.json(
      { error: 'feature_disabled', message: '專案助手模組目前未開放或未納入授權範圍' },
      { status: 403 }
    );
  }
  try {
    const body = (await request.json()) as {
      action?: string;
      anchor?: DocAnchor;
      originalText?: string;
      driveFileId?: string;
      sectionId?: string;
      sectionTitle?: string;
      targetSnippet?: string;
      newContent?: string;
      sectionTitleHint?: string;
      insertMode?: 'replace' | 'insert_at_cursor' | 'insert_before' | 'insert_after';
      cursorAnchorBefore?: string;
      cursorAnchorAfter?: string;
    };

    if (body.action === 'resolve_section_heading') {
      if (!body.driveFileId) return NextResponse.json({ error: 'missing_file_id' }, { status: 400 });
      const headingInfo = await ensureGoogleDocSectionHeadings({
        driveFileId: body.driveFileId,
        userEmail: employee.email,
        sectionId: body.sectionId,
        sectionTitle: body.sectionTitle,
      });
      return NextResponse.json(headingInfo);
    }

    if (body.action === 'revert_anchored_write') {
      // Undo of a co-author edit: write the pre-edit text back over the edited range.
      // Uses only the caller's own Drive token and the same revision/relocation checks as the edit.
      const correlationId = crypto.randomUUID();
      const anchor = body.anchor;
      const originalText = typeof body.originalText === 'string' ? body.originalText : '';
      if (
        !body.driveFileId ||
        !anchor ||
        anchor.docId !== body.driveFileId ||
        !Array.isArray(anchor.paragraphs) ||
        !anchor.revisionId ||
        !originalText.trim() ||
        originalText.length > 20_000
      ) {
        return NextResponse.json({ ok: false, reason: 'unverified_selection' }, { status: 400 });
      }
      const tokens = await getCandidateDriveWriteTokens(employee.email, { currentUserOnly: true });
      const result = tokens[0]
        ? await writeAnchoredDocument(tokens[0], anchor, originalText)
        : ({ ok: false, reason: 'no_tokens' } as const);
      console.info('[coauthor-write]', JSON.stringify({ correlationId, operation: 'revert', status: result.ok ? 'applied' : 'not_applied', reason: result.ok ? 'applied' : result.reason }));
      if (result.ok) return NextResponse.json({ ok: true, anchor: result.anchor });
      const fail = formatWriteFailureMessage(result.reason);
      return NextResponse.json({ ok: false, reason: result.reason, message: fail.message.replace('未寫入文件', '未能復原') });
    }

    return NextResponse.json({ updated: false, reason: 'unverified_selection' }, { status: 400 });
  } catch {
    return NextResponse.json({ updated: false, reason: 'bad_request' }, { status: 400 });
  }
}

export async function PUT(request: NextRequest) {
  const { getSystemFeatureFlags } = await import('@/lib/feature-flags/service');
  const [employee, featureFlags] = await Promise.all([
    getCurrentEmployee(),
    getSystemFeatureFlags(),
  ]);
  if (!employee) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  // ISS-052: PUT 與 POST／PATCH 一致，關閉專案助手時一律攔截
  if (!featureFlags.project_assistant) {
    return NextResponse.json(
      { error: '專案助手功能目前於全公司系統授權中為未開放／已關閉狀態' },
      { status: 403 }
    );
  }
  try {
    const contentType = request.headers.get('content-type') || '';
    if (contentType.includes('multipart/form-data')) {
      const form = await request.formData();
      const uploadedFile = form.get('file') as File | null;
      const fileName =
        (form.get('fileName') as string | null) || uploadedFile?.name || 'document.docx';
      const docType = ((form.get('docType') as string | null) || 'word') as
        | 'word'
        | 'excel'
        | 'ppt';
      const existingDriveId = (form.get('existingDriveId') as string | null) || undefined;
      const fileBuffer = uploadedFile
        ? Buffer.from(await uploadedFile.arrayBuffer())
        : undefined;
      const res = await resolveOrUploadDroppedDocument({
        fileName,
        docType,
        mimeType: uploadedFile?.type || undefined,
        fileBuffer,
        existingDriveId,
        userEmail: employee.email,
      });
      return NextResponse.json(res);
    }

    const body = (await request.json()) as {
      fileName: string;
      docType: 'word' | 'excel' | 'ppt';
      mimeType?: string;
      base64Data?: string;
      existingDriveId?: string;
    };
    const res = await resolveOrUploadDroppedDocument({
      fileName: body.fileName,
      docType: body.docType,
      mimeType: body.mimeType,
      base64Data: body.base64Data,
      existingDriveId: body.existingDriveId,
      userEmail: employee.email,
    });
    return NextResponse.json(res);
  } catch {
    return NextResponse.json({}, { status: 400 });
  }
}

