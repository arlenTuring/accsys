'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { confirmDialog } from '@/app/components/dialog';
import { useI18n } from '@/lib/i18n/context';
import { speakTextWithFemaleVoice, stopActiveSpeech } from '@/lib/tts/speech';
import {
  buildDriveEmbedPreviewUrl,
  type HistoricalDriveItem,
  type HistoricalYearGroup,
  type ProjectViewerContext,
} from '@/lib/projects/historical-projects-data';
import {
  buildProjectIllustrationDataUrl,
  DEFAULT_WORD_FORMAT,
  STARTER_COAUTHOR_DOCUMENTS,
  type CoAuthorDocType,
  type CoAuthorDocument,
  type DocImageItem,
  type WordDocumentFormat,
  type WordSection,
  type WordSubSection,
} from '@/lib/projects/project-coauthor-seed';
import type {
  CoAuthorOperation,
  CoAuthorReferenceFileInput,
  CoAuthorResponse,
} from '@/app/api/projects/coauthor/route';
import { ChatComposer } from '../ai-chat/chat-composer';
import type { DocAnchor, DocParagraph } from '@/lib/projects/doc-selection';
import {
  classifyClipboardSelection,
  clipboardClassificationMessage,
  previewSnippet,
  type LinkedParagraphRange,
} from '@/lib/projects/clipboard-selection';
import { countVisibleChars, diffSentences } from '@/lib/projects/sentence-diff';

// Background refresh of the open Google Doc's paragraphs used by the orb's clipboard match.
const DOC_PARAGRAPHS_REFRESH_MS = 20_000;

const PROJECT_QUICK_PROMPTS = [
  {
    id: 'review-doc',
    label: '檢視文件並提出優化建議',
    prompt: '請幫我檢視目前這份專案文件的整體結構與內容，提出具體的優化建議與可以補強的方向。',
  },
  {
    id: 'toc-page-layout',
    label: '建立目錄索引、頁碼與標準排版',
    prompt: '請幫我為這份文件建立自動目錄索引（TOC）、正式工程頁首頁尾與頁碼，並重新整理章節編號與段落行距排版。',
  },
  {
    id: 'tech-spec',
    label: '強化技術規格與驗收標準',
    prompt: '請協助擴充並細化目前的技術規格、系統介面規範與量化驗收指標。',
  },
  {
    id: 'gen-visual',
    label: '生成專案架構示意配圖',
    prompt: '請依照目前的專案主題與內容，生成一張專業的專案系統架構與場域示意圖。',
  },
];

type StagedRefAttachment = CoAuthorReferenceFileInput & {
  id: string;
};

type ChatMessage = {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  timestamp: string;
  targetBadge?: string;
  refusedCompanyAdmin?: boolean;
  attachments?: Array<{ name: string; kindLabel: string; previewDataUrl?: string }>;
  webSearch?: CoAuthorResponse['webSearch'];
  graphRetrieval?: CoAuthorResponse['graphRetrieval'];
  historicalLocations?: CoAuthorResponse['historicalLocations'];
  suggestedOptions?: CoAuthorResponse['suggestedOptions'];
  linkedSnippet?: {
    label: string;
    text: string;
  };
  writeResult?: CoAuthorResponse['writeResult'];
  /** Applied paragraph edit: summary + diff + undo instead of repeating the full text. */
  editResult?: {
    label: string;
    before: string;
    after: string;
    anchor: DocAnchor;
    reverted?: boolean;
    reverting?: boolean;
    revertError?: string;
  };
  /** Clipboard still holds the previously linked paragraph: ask whether to keep it. */
  selectionConfirm?: {
    range: LinkedParagraphRange;
    resolved?: 'kept' | 'recopy';
  };
  needsDriveAuthButton?: boolean;
  modifiedCopyText?: string;
  generatedImages?: Array<{
    caption: string;
    dataUrl: string;
    insertedInDoc?: boolean;
  }>;
};

type ProjectAssistantConversation = {
  id: string;
  title: string;
  manualTitle?: boolean;
  hasAiTitle?: boolean;
  docId?: string | null;
  docType?: CoAuthorDocType | 'attachment';
  projectCode?: string;
  fileName?: string;
  updatedAt: string;
  messages: ChatMessage[];
};

function deriveInitialDocConversationTitle(docTitle: string): string {
  if (docTitle.includes('無人載具')) return '無人載具計畫書段落改寫與查證';
  if (docTitle.includes('02584K') || docTitle.includes('車輛行車管理')) {
    return '車輛行車管理系統施工規範撰寫';
  }
  if (docTitle.includes('時程表') || docTitle.includes('WBS')) {
    return '雙週滾動里程碑與WBS時程排程';
  }
  if (docTitle.includes('施工協調會')) return '桃園T3施工協調會簡報大綱整理';
  if (docTitle.includes('LiDAR') || docTitle.includes('外參校正')) {
    return '光達外參校正技術報告數據核對';
  }
  return docTitle.replace(/\.[a-z0-9]+$/i, '').slice(0, 18) || '檔案協作對話';
}

function deriveConversationTitleFromTurn(opts: {
  userText: string;
  aiReply?: string;
  aiTitle?: string;
  changeSummary?: string;
  fileName?: string;
}): string {
  const cleanAiTitle = (opts.aiTitle ?? '')
    .replace(/[*#"`「」『』]/g, '')
    .trim();
  if (cleanAiTitle.length >= 4 && cleanAiTitle.length <= 28) {
    return cleanAiTitle;
  }

  const cleanSummary = (opts.changeSummary ?? '')
    .replace(/[*#"`]/g, '')
    .trim();
  if (cleanSummary.length >= 4) {
    return cleanSummary.slice(0, 22);
  }

  const rawUser = opts.userText
    .replace(/^已提供參考資料（[^）]*），?/, '')
    .replace(
      /^(請問一下|請問|請幫我|幫我|我想問|我想知道|我需要知道|請告訴我|可以幫我|請協助)/,
      ''
    )
    .replace(/[？?！!。，,、\r\n]+/g, ' ')
    .trim();

  if (opts.aiReply) {
    const designMatch = opts.aiReply.match(
      /此圖片為「([^」]{2,24})」所設計之([^，。]{3,16})/
    );
    if (designMatch) {
      const designer = designMatch[1].split(/[(\s]/)[0];
      const subject = designMatch[2].replace(/外觀|之/g, '');
      const suffix = /位置|在哪|哪裡|路徑/.test(opts.userText)
        ? '位置查詢'
        : '分析';
      return `${designer}${subject}${suffix}`.slice(0, 22);
    }
    if (/位置|在哪|哪裡|路徑/.test(opts.userText) && opts.fileName) {
      const shortFile = opts.fileName
        .replace(/\.[a-z0-9]+$/i, '')
        .slice(0, 12);
      return `查詢「${shortFile}」歸檔位置`;
    }
  }

  if (rawUser.length >= 2 && rawUser.length <= 6 && opts.fileName) {
    const shortFile = opts.fileName.replace(/\.[a-z0-9]+$/i, '').slice(0, 12);
    return `${shortFile}：${rawUser}`;
  }

  if (rawUser.length >= 2) {
    return rawUser.slice(0, 20);
  }

  if (opts.fileName) {
    const shortFile = opts.fileName.replace(/\.[a-z0-9]+$/i, '').slice(0, 14);
    return `分析與處理：${shortFile}`;
  }

  return '專案討論對話';
}

function deriveConversationMetaFromMessages(msgs: ChatMessage[]): {
  title: string;
  fileName?: string;
  hasContentTitle: boolean;
} {
  const userMsgs = msgs.filter((m) => m.role === 'user');
  if (userMsgs.length === 0) {
    return { title: '新對話', hasContentTitle: false };
  }
  let attachedFileName: string | undefined;
  for (const um of userMsgs) {
    if (um.attachments && um.attachments.length > 0) {
      attachedFileName = um.attachments[0].name;
      break;
    }
  }
  const lastUser = userMsgs[userMsgs.length - 1];
  const lastAssistant = [...msgs]
    .reverse()
    .find((m) => m.role === 'assistant' && m.id !== 'welcome-msg');
  const title = deriveConversationTitleFromTurn({
    userText: lastUser.text,
    aiReply: lastAssistant?.text,
    fileName: attachedFileName,
  });
  return {
    title,
    fileName: attachedFileName,
    hasContentTitle: true,
  };
}

type QueuedPromptItem = {
  id: string;
  text: string;
  timestamp: string;
  attachedRefs: StagedRefAttachment[];
  scopeMode: 'whole_doc' | 'target_region';
  linkedSelectionSnapshot: {
    anchor?: import('@/lib/projects/doc-selection').DocAnchor;
    sectionId?: string;
    slideObjectId?: string;
    targetElementIds?: string[];
    label: string;
    snippetText: string;
    rawSelectedSnippetText?: string;
    contextBefore?: string;
    contextAfter?: string;
    fullContextText?: string;
    blockIndex?: number;
    insertMode?: 'replace' | 'insert_at_cursor' | 'insert_before' | 'insert_after';
    cursorAnchorBefore?: string;
    cursorAnchorAfter?: string;
    /** 1-based paragraph ordinal inside its section (clipboard-linked Drive docs). */
    ordinalInSection?: number;
    /** Copied text covered only part of the paragraph; the whole paragraph is rewritten. */
    partial?: boolean;
  } | null;
  selectedRowIndexSnapshot?: number | null;
  selectedSlideNumberSnapshot?: number;
  selectedSlideObjectIdSnapshot?: string;
  targetIdSnapshot?: string;
  targetLabelSnapshot?: string;
};

type FloatingSelectionOrbState = {
  visible: boolean;
  topPx: number;
  leftPercent: number;
  linked: boolean;
  sectionId?: string;
  sectionLabel: string;
  snippetText: string;
  contextBefore?: string;
  contextAfter?: string;
  fullContextText?: string;
  blockIndex?: number;
};

type SemanticParagraphBlock = {
  sectionId: string;
  sectionCode: string;
  sectionTitle: string;
  sectionLabel: string;
  blockIndex: number;
  subHeading: string;
  snippetText: string;
  contextBefore: string;
  contextAfter: string;
  fullContextText: string;
};

function buildSemanticBlocksForWordSection(sec: {
  id: string;
  code: string;
  title: string;
  content: string;
}): SemanticParagraphBlock[] {
  const secLabel = cleanSectionLabel(sec.code, sec.title);
  const rawParas = (sec.content ?? '')
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);

  if (rawParas.length === 0) {
    return [
      {
        sectionId: sec.id,
        sectionCode: sec.code,
        sectionTitle: sec.title,
        sectionLabel: secLabel,
        blockIndex: 0,
        subHeading: sec.title,
        snippetText: sec.title,
        contextBefore: '',
        contextAfter: '',
        fullContextText: sec.title,
      },
    ];
  }

  // Group short headings (e.g. "(四)產品銷售方式", "1.銷售模式", "(五)參與並獲得通過教育部產學攜手合作計畫2.0說明")
  // with their following substantive paragraph(s) and tables
  const grouped: Array<{ subHeading: string; bodyText: string; fullBlockText: string }> = [];
  let pendingHeadings: string[] = [];
  let lastMajorSubHeading = '';

  const isShortHeading = (line: string) => {
    const clean = line.trim();
    if (clean.length > 42 || clean.includes('｜')) return false;
    // Content items containing a colon followed by text (e.g. "1.核准設立日期： 89 年 6 月 9日" or "(1)安心友善的職場環境：...")
    // or ending with sentence punctuation are body lines, NOT standalone section headings
    if (/[：:].+/.test(clean) || /[。；！]$/.test(clean)) return false;
    return (
      /^[(（][一二三四五六七八九十\d]+[)）]/.test(clean) ||
      /^[一二三四五六七八九十]+、/.test(clean) ||
      /^\d+[.、]\s*[^\d]/.test(clean) ||
      /^[壹貳參肆伍陸柒捌玖拾]、/.test(clean)
    );
  };

  for (let i = 0; i < rawParas.length; i++) {
    const p = rawParas[i];
    // Skip redundant section title repeat at index 0 if there are more paragraphs
    if (i === 0 && rawParas.length > 1 && p === sec.title.trim()) {
      continue;
    }
    if (isShortHeading(p) && i < rawParas.length - 1) {
      if (/^[(（][一二三四五六七八九十]+[)）]|^[一二三四五六七八九十]+、/.test(p)) {
        lastMajorSubHeading = p;
      }
      pendingHeadings.push(p);
    } else {
      // If there are no new pendingHeadings and the previous group shares the same structural sub-heading
      // (for example, an intro sentence followed immediately by its table, or numbered items 1..4 under (一)公司簡介),
      // merge into the current sub-heading block so tables/captions don't fragment the section index.
      if (pendingHeadings.length === 0 && grouped.length > 0 && lastMajorSubHeading) {
        const prev = grouped[grouped.length - 1];
        prev.bodyText = `${prev.bodyText}\n${p}`;
        prev.fullBlockText = `${prev.fullBlockText}\n${p}`;
        continue;
      }

      const headingLabel =
        pendingHeadings[pendingHeadings.length - 1] ||
        lastMajorSubHeading ||
        p.slice(0, 24);
      const combinedText =
        pendingHeadings.length > 0 ? `${pendingHeadings.join('\n')}\n${p}` : p;
      grouped.push({
        subHeading: headingLabel,
        bodyText: p,
        fullBlockText: combinedText,
      });
      pendingHeadings = [];
    }
  }

  if (pendingHeadings.length > 0) {
    grouped.push({
      subHeading: pendingHeadings[pendingHeadings.length - 1] || pendingHeadings[0],
      bodyText: pendingHeadings.join('\n'),
      fullBlockText: pendingHeadings.join('\n'),
    });
  }

  return grouped.map((g, idx) => {
    const prevBlock = idx > 0 ? grouped[idx - 1].fullBlockText : '';
    const nextBlock = idx < grouped.length - 1 ? grouped[idx + 1].fullBlockText : '';
    const parts: string[] = [];
    if (prevBlock) parts.push(`【前文脈絡】\n${prevBlock}`);
    parts.push(`【框選段落（${g.subHeading}）】\n${g.bodyText}`);
    if (nextBlock) parts.push(`【後文脈絡】\n${nextBlock}`);

    return {
      sectionId: sec.id,
      sectionCode: sec.code,
      sectionTitle: sec.title,
      sectionLabel:
        g.subHeading && g.subHeading !== sec.title
          ? `${secLabel} · ${g.subHeading}`
          : secLabel,
      blockIndex: idx,
      subHeading: g.subHeading,
      snippetText: g.bodyText,
      contextBefore: prevBlock,
      contextAfter: nextBlock,
      fullContextText: parts.join('\n\n'),
    };
  });
}

function describeReferenceKind(file: File): string {
  const mime = (file.type || '').toLowerCase();
  const lower = file.name.toLowerCase();
  if (mime.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp|svg|heic)$/i.test(lower)) {
    return '圖片／照片';
  }
  if (mime.startsWith('video/') || /\.(mp4|mov|webm|mkv|avi)$/i.test(lower)) {
    return '影片';
  }
  if (mime === 'application/pdf' || lower.endsWith('.pdf')) {
    return 'PDF 文件';
  }
  if (/\.(xlsx|xls|csv)$/i.test(lower)) {
    return '試算表資料';
  }
  if (/\.(pptx|ppt)$/i.test(lower)) {
    return '簡報資料';
  }
  return '參考文件';
}

function cleanSectionLabel(code: string, title: string): string {
  const cleanTitle = title.replace(new RegExp(`^${code}\\s+`), '').trim();
  return `${code} ${cleanTitle}`;
}

function stripClientAuxiliaryPhrases(raw: string): string {
  let out = raw.replace(/\*\*/g, '').trim();
  const patterns = [
    /^(?:好的[，、。！]?\s*)?(?:我已經?|已經?|這邊已|系統已)?(?:結合[^。！？\n]*?[，、]\s*)?(?:為您|幫您|替您)?(?:強化|修改|更新|改寫|精簡|擴充|深化|調整|完成|重寫|優化|潤飾|補齊|新增)(?:了)?(?:「[^」]*」|『[^』]*』|[^。！？\n]{0,45}?)(?:之|的)?(?:段落|內容|描述|文字|章節)?[。！？：:]\s*/u,
    /^(?:本次修訂依據|此處修訂依據|修改說明如下|以下為修改後內容|以下是修改後的[^\n：:]*)[：:]?[^。！？\n]*[。！？]\s*/u,
  ];
  for (let i = 0; i < 3; i++) {
    for (const p of patterns) {
      const next = out.replace(p, '').trim();
      if (next) out = next;
    }
  }
  return out;
}

function inferDocTypeFromFileName(name: string, kind?: string): CoAuthorDocType {
  const lower = name.toLowerCase();
  if (
    kind === 'spreadsheet' ||
    lower.endsWith('.xlsx') ||
    lower.endsWith('.xls') ||
    lower.endsWith('.csv')
  ) {
    return 'excel';
  }
  if (
    kind === 'presentation' ||
    lower.endsWith('.pptx') ||
    lower.endsWith('.ppt')
  ) {
    return 'ppt';
  }
  return 'word';
}

export function buildCoAuthorDocFromDriveItem(
  item: HistoricalDriveItem,
  projectCode: string,
  projectName: string,
  projectId: string
): CoAuthorDocument {
  const existing = STARTER_COAUTHOR_DOCUMENTS.find(
    (d) => d.driveItemId === item.id || d.title === item.name
  );
  if (existing) {
    return structuredClone(existing);
  }

  const docType = inferDocTypeFromFileName(item.name, item.kind);
  const now = item.updatedAt ?? new Date().toISOString().slice(0, 10);

  if (docType === 'excel') {
    return {
      id: `doc-${item.id}`,
      projectId,
      projectCode,
      projectName,
      title: item.name,
      docType: 'excel',
      driveItemId: item.id,
      driveUrl: item.driveUrl,
      updatedAt: now,
      excelSheets: [
        {
          id: 'sheet-1',
          name: '1_專案核心追蹤表',
          columns: ['項次', '工作項目 / 規範指標', '權責組別', '預計完成日', '進度', '檢核備註'],
          rows: [
            ['01', `${item.name} — 核心架構與介面定義`, '系統工程組', '2026-04-30', '100%', '已完成初版審查'],
            ['02', '子系統軟硬體聯測與數據紀錄', '自駕研發組', '2026-05-20', '70%', '進行場域實測中'],
            ['03', '業主審查意見回覆與驗收準備', '專案管理 PM', '2026-06-15', '35%', '持續滾動追蹤'],
          ],
        },
      ],
    };
  }

  if (docType === 'ppt') {
    return {
      id: `doc-${item.id}`,
      projectId,
      projectCode,
      projectName,
      title: item.name,
      docType: 'ppt',
      driveItemId: item.id,
      driveUrl: item.driveUrl,
      updatedAt: now,
      pptSlides: [
        {
          id: 'slide-1',
          slideNumber: 1,
          title: item.name.replace(/\.(pptx|ppt)$/i, ''),
          subtitle: `${projectCode} · ${projectName} 專案簡報`,
          bullets: [
            '專案背景與階段性交付目標總覽',
            '關鍵自駕技術指標、感測器配置與安全連鎖機制',
            '跨標案介面協調進度與後續里程碑規劃',
          ],
          speakerNotes: '本頁說明專案簡報之核心目標與三大報告主軸。',
          layout: 'visual_split',
          images: [
            {
              id: 'init-slide-img',
              caption: `${projectCode} 專案架構視覺圖`,
              prompt: `${projectName} 系統架構示意圖`,
              dataUrl: buildProjectIllustrationDataUrl({
                title: item.name.replace(/\.(pptx|ppt)$/i, '').slice(0, 32),
                subtitle: `${projectCode} · ${projectName}`,
                theme: 'general',
              }),
              createdAt: now,
            },
          ],
        },
        {
          id: 'slide-2',
          slideNumber: 2,
          title: '系統設計重點與界面檢核項目',
          subtitle: '車載控制單元 (ADU)、路側設備與行控中心 (OCC) 協同運作',
          bullets: [
            '定位與感知：結合 3D LiDAR 點雲與 RTK-GNSS，達成公分級定位精度',
            '通訊與資安：5G 專網低延遲雙向遙測，符合車聯網加密規範',
            '異常應變 SOP：自動觸發最小風險操作 (MRM) 與行控台遠端接管',
          ],
          speakerNotes: '說明技術架構細節與異常處理流程。',
          layout: 'title_content',
          images: [],
        },
      ],
    };
  }

  return {
    id: `doc-${item.id}`,
    projectId,
    projectCode,
    projectName,
    title: item.name,
    docType: 'word',
    driveItemId: item.id,
    driveUrl: item.driveUrl,
    updatedAt: now,
    wordSections: [
      {
        id: 'sec-1',
        code: '1.0',
        title: '文件目的與專案適用範圍',
        content: `本文件隸屬於「${projectName}（${projectCode}）」，檔案名稱為《${item.name}》。\n\n旨在定義自駕運輸系統相關之軟硬體介面、工程規範、測試驗證標準與交付檢核程序，供研發團隊、場域工程與業主審查使用。`,
        images: [],
      },
      {
        id: 'sec-2',
        code: '2.0',
        title: '系統技術架構與核心規格要求',
        content:
          '1. 車載自駕與控制模組：支援全天候感知融合與雙迴路安全煞車控制。\n2. 中央行控與派遣介面：提供即時車隊遙測、班距調度、異常告警與遠端接管能力。\n3. 驗收與品質保證：依循專案 WBS 查核點完成模擬測試與實車現場驗證。',
        images: [],
      },
    ],
  };
}

export function ProjectLiveCoAuthor({
  groups,
  viewer,
  externalDocToOpen,
  onClearExternalDoc,
  onSwitchToHistoryTab,
  onNavigateToHistoryLocation,
  onActiveDocChange,
}: {
  groups: HistoricalYearGroup[];
  viewer: ProjectViewerContext;
  externalDocToOpen?: CoAuthorDocument | null;
  onClearExternalDoc?: () => void;
  onSwitchToHistoryTab?: () => void;
  onNavigateToHistoryLocation?: (target: {
    projectId: string;
    year?: number;
    fileId?: string;
  }) => void;
  onActiveDocChange?: (hasActiveDoc: boolean) => void;
}) {
  const [documents, setDocuments] = useState<CoAuthorDocument[]>(() =>
    structuredClone(STARTER_COAUTHOR_DOCUMENTS)
  );
  const [activeDocId, setActiveDocId] = useState<string | null>(null);

  useEffect(() => {
    onActiveDocChange?.(Boolean(activeDocId));
  }, [activeDocId, onActiveDocChange]);

  // Selected target region inside the active document
  const [selectedSectionId, setSelectedSectionId] = useState<string>('sec-1');
  const [selectedSheetId, setSelectedSheetId] = useState<string>('sheet-wbs');
  const [selectedSlideId, setSelectedSlideId] = useState<string>('slide-1');
  const [selectedCell, setSelectedCell] = useState<{ row: number; col: number } | null>(null);

  // Drag and drop state for the left file sidebar (Mode A only)
  const [isDraggingFileOverSidebar, setIsDraggingFileOverSidebar] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [uploadingDocState, setUploadingDocState] = useState<{
    fileName: string;
    docType: CoAuthorDocType;
    stepLabel: string;
    progressPercent: number;
  } | null>(null);
  const [isIframeLoading, setIsIframeLoading] = useState<boolean>(false);

  // Reference materials staged into the chat / sprite composer
  const [stagedRefFiles, setStagedRefFiles] = useState<StagedRefAttachment[]>([]);
  const [isDraggingOverChat, setIsDraggingOverChat] = useState(false);

  // Resizable width & layout mode for the Collaboration Assistant (協作助手)
  // - 'split' (圖三模式，預設): Codex-style seamless side-by-side split panel
  // - 'floating' (圖一模式): Codex-style floating card in the top-right corner (does not squeeze center canvas)
  const [spriteWidth, setSpriteWidth] = useState<number>(390);
  const [spriteFloatingHeight, setSpriteFloatingHeight] = useState<number>(420);
  const [spriteLayoutMode, setSpriteLayoutMode] = useState<'floating' | 'split'>('split');
  const [isResizingSprite, setIsResizingSprite] = useState<boolean>(false);

  // Scope mode: 'whole_doc' (default: discuss/review/edit whole document) vs 'target_region' (focus on selected block)
  const [scopeMode, setScopeMode] = useState<'whole_doc' | 'target_region'>('whole_doc');

  // Left Sidebar (上格：檔案資訊與儲存位置 ＋ 下格：當前檔案內容索引) expanded by default when viewing a file
  const [chapterIndexCollapsed, setChapterIndexCollapsed] = useState<boolean>(false);

  // Cloud Storage Location Picker Modal state ("修改儲存到雲端的哪個位置 / 新增資料夾")
  const [showLocationModal, setShowLocationModal] = useState<boolean>(false);
  const [locationLoading, setLocationLoading] = useState<boolean>(false);
  const [locationMoving, setLocationMoving] = useState<boolean>(false);
  const [locationAccountEmail, setLocationAccountEmail] = useState<string>(viewer.email || '');
  const [currentFolderId, setCurrentFolderId] = useState<string>('root');
  const [currentFolderPath, setCurrentFolderPath] = useState<Array<{ id: string; name: string }>>([
    { id: 'root', name: '我的雲端硬碟 (My Drive)' },
  ]);
  const [browseFolderId, setBrowseFolderId] = useState<string>('root');
  const [browseFolderPath, setBrowseFolderPath] = useState<Array<{ id: string; name: string }>>([
    { id: 'root', name: '我的雲端硬碟 (My Drive)' },
  ]);
  const [childFolders, setChildFolders] = useState<Array<{ id: string; name: string }>>([]);
  const [selectedFolderId, setSelectedFolderId] = useState<string>('root');
  const [showNewFolderInput, setShowNewFolderInput] = useState<boolean>(false);
  const [newFolderName, setNewFolderName] = useState<string>('');
  const [creatingFolder, setCreatingFolder] = useState<boolean>(false);
  const [deletingFolderId, setDeletingFolderId] = useState<string | null>(null);
  const [locationFeedback, setLocationFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  // Google Drive / Docs Native Editor Account (`authuser` parameter) & Popup Login Handler
  const [driveAuthUser, setDriveAuthUser] = useState<string>(() => viewer.email || '');
  const [customAuthEmailInput, setCustomAuthEmailInput] = useState<string>(() => viewer.email || '');
  const [showAuthAccountPopover, setShowAuthAccountPopover] = useState<boolean>(false);
  const [iframeReloadSeq, setIframeReloadSeq] = useState<number>(0);
  const [hasDriveWriteToken, setHasDriveWriteToken] = useState<boolean>(true);
  const [trySilentAuthIframe, setTrySilentAuthIframe] = useState<boolean>(false);
  const pendingDrivePatchRef = useRef<{
    driveFileId: string;
    targetSnippet: string;
    newContent: string;
    sectionTitleHint?: string;
  } | null>(null);

  function openDriveWriteAuthPopup() {
    const hint = (driveAuthUser || viewer.email || '').trim();
    const authUrl = `/auth/google?returnTo=${encodeURIComponent(
      '/tools/project-assistant?driveAuthPopup=1'
    )}${hint ? `&loginHint=${encodeURIComponent(hint)}` : ''}`;
    const width = 500;
    const height = 620;
    const left = Math.max(0, Math.round(window.screenX + (window.outerWidth - width) / 2));
    const top = Math.max(0, Math.round(window.screenY + (window.outerHeight - height) / 2));
    window.open(
      authUrl,
      'accsys_drive_write_oauth',
      `popup=yes,width=${width},height=${height},left=${left},top=${top}`
    );
  }

  const sharedDriveIdsRef = useRef<Set<string>>(new Set());
  const [coauthorModelLabel, setCoauthorModelLabel] = useState<string>('gemini-4-carbon');

  useEffect(() => {
    let cancelled = false;
    const currentDoc = documents.find((d) => d.id === activeDocId);
    const driveId = currentDoc?.driveItemId;
    const docIdParam = driveId ? `&docId=${encodeURIComponent(driveId)}` : '';
    fetch(`/api/projects/coauthor?check=1${docIdParam}`, { cache: 'no-store' })
      .then((r) => r.json())
      .then((res: { hasDriveWriteToken?: boolean; email?: string; sharedDocIds?: string[]; model?: string }) => {
        if (cancelled) return;
        if (res?.model && res.model.trim()) {
          setCoauthorModelLabel(res.model.trim());
        }
        const ok = Boolean(res?.hasDriveWriteToken);
        setHasDriveWriteToken(ok);
        if (res?.email && res.email.includes('@')) {
          setDriveAuthUser(res.email.trim());
          setCustomAuthEmailInput(res.email.trim());
          try {
            window.localStorage.setItem('td_drive_auth_user', res.email.trim());
          } catch {
            // ignore
          }
        }
        if (
          driveId &&
          !sharedDriveIdsRef.current.has(driveId) &&
          res?.sharedDocIds?.includes(driveId)
        ) {
          sharedDriveIdsRef.current.add(driveId);
          setIframeReloadSeq((s) => s + 1);
        }
        if (!ok) {
          setTrySilentAuthIframe(true);
        }
      })
      .catch(() => null);
    return () => {
      cancelled = true;
    };
  }, [activeDocId, documents]);

  useEffect(() => {
    function handleAuthPayload(data: { type?: string } | null) {
      if (!data || typeof data !== 'object') return;
      if (data.type === 'ACCSYS_DRIVE_AUTH_SILENT_FAILED') {
        setTrySilentAuthIframe(false);
      } else if (data.type === 'ACCSYS_DRIVE_AUTH_DONE') {
        setHasDriveWriteToken(true);
        setTrySilentAuthIframe(false);
        const pending = pendingDrivePatchRef.current;
        if (pending) {
          pendingDrivePatchRef.current = null;
          void fetch('/api/projects/coauthor', {
            method: 'PATCH',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(pending),
          })
            .then((r) => r.json())
            .then((res: { updated?: boolean; liveStreaming?: boolean }) => {
              if (res?.updated && !res?.liveStreaming) {
                setIframeReloadSeq((s) => s + 1);
              }
            })
            .catch(() => null);
        }
      }
    }

    function onMessage(ev: MessageEvent) {
      handleAuthPayload(ev.data as { type?: string } | null);
    }

    function onStorage(ev: StorageEvent) {
      if (ev.key === 'accsys_drive_auth_done' && ev.newValue) {
        handleAuthPayload({ type: 'ACCSYS_DRIVE_AUTH_DONE' });
      }
    }

    let bc: BroadcastChannel | null = null;
    try {
      bc = new BroadcastChannel('accsys_drive_auth_channel');
      bc.onmessage = (ev) => handleAuthPayload(ev.data as { type?: string } | null);
    } catch {
      bc = null;
    }

    window.addEventListener('message', onMessage);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener('message', onMessage);
      window.removeEventListener('storage', onStorage);
      if (bc) bc.close();
    };
  }, []);

  useEffect(() => {
    const loginEmail = (viewer.email || '').trim();
    if (loginEmail) {
      setDriveAuthUser(loginEmail);
      setCustomAuthEmailInput(loginEmail);
      try {
        window.localStorage.setItem('td_drive_auth_user', loginEmail);
      } catch {
        // ignore
      }
      return;
    }
    try {
      const saved = window.localStorage.getItem('td_drive_auth_user');
      if (saved !== null && saved.trim() !== '') {
        setDriveAuthUser(saved.trim());
        setCustomAuthEmailInput(saved.trim());
      }
    } catch {
      // ignore storage errors
    }
  }, [viewer.email]);

  function applyDriveAuthUser(nextUser: string) {
    const clean = nextUser.trim();
    setDriveAuthUser(clean);
    setCustomAuthEmailInput(clean);
    setIframeReloadSeq((n) => n + 1);
    setShowAuthAccountPopover(false);
    try {
      window.localStorage.setItem('td_drive_auth_user', clean);
    } catch {
      // ignore storage errors
    }
  }

  function openGoogleAccountLoginPopup(targetContinueUrl: string) {
    const chooserUrl = `https://accounts.google.com/AccountChooser?continue=${encodeURIComponent(
      targetContinueUrl
    )}&service=wise`;
    const width = 520;
    const height = 680;
    const left = Math.max(0, Math.round(window.screenX + (window.outerWidth - width) / 2));
    const top = Math.max(0, Math.round(window.screenY + (window.outerHeight - height) / 2));
    const popup = window.open(
      chooserUrl,
      'td_google_account_login',
      `width=${width},height=${height},left=${left},top=${top},resizable=yes,scrollbars=yes`
    );

    if (!popup) {
      window.open(chooserUrl, '_blank', 'noopener,noreferrer');
      return;
    }

    const timer = setInterval(() => {
      if (popup.closed) {
        clearInterval(timer);
        setIframeReloadSeq((n) => n + 1);
      }
    }, 800);
  }

  // AI Co-authoring streaming state & prompt queue
  const [isAiWriting, setIsAiWriting] = useState(false);
  const [aiWritingTargetLabel, setAiWritingTargetLabel] = useState<string | null>(null);
  const [streamingSectionId, setStreamingSectionId] = useState<string | null>(null);
  const [promptQueue, setPromptQueue] = useState<QueuedPromptItem[]>([]);
  const isProcessingPromptRef = useRef(false);
  const [spriteMinimized, setSpriteMinimized] = useState(false);
  const [composerInput, setComposerInput] = useState('');
  const composerTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  // Live Claude-style thinking timer & Assistant Message Action Toolbar states (Copy / Pin / Speak)
  const [aiThinkingStartedAt, setAiThinkingStartedAt] = useState<number | null>(null);
  const [aiThinkingElapsedMs, setAiThinkingElapsedMs] = useState<number>(0);
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const [editingUserMsgId, setEditingUserMsgId] = useState<string | null>(null);
  const userMsgRefFilesMapRef = useRef<Map<string, StagedRefAttachment[]>>(new Map());
  const [pinnedMsgIds, setPinnedMsgIds] = useState<Set<string>>(() => new Set());
  const [speakingMsgId, setSpeakingMsgId] = useState<string | null>(null);
  const { locale: uiLocale } = useI18n();

  useEffect(() => {
    if (!isAiWriting) {
      setAiThinkingStartedAt(null);
      setAiThinkingElapsedMs(0);
      return;
    }
    const started = Date.now();
    setAiThinkingStartedAt(started);
    setAiThinkingElapsedMs(0);
    const timer = window.setInterval(() => {
      setAiThinkingElapsedMs(Date.now() - started);
    }, 100);
    return () => window.clearInterval(timer);
  }, [isAiWriting]);

  async function handleCopyAssistantMessage(msg: ChatMessage) {
    const cleanText = (msg.modifiedCopyText || msg.text || '').replace(/\*\*/g, '').trim();
    if (!cleanText) return;
    try {
      await navigator.clipboard.writeText(cleanText);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = cleanText;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand('copy');
      } catch {
        // ignore
      }
      document.body.removeChild(ta);
    }
    setCopiedMsgId(msg.id);
    window.setTimeout(() => {
      setCopiedMsgId((prev) => (prev === msg.id ? null : prev));
    }, 2000);
  }

  function handleTogglePinMessage(msgId: string) {
    setPinnedMsgIds((prev) => {
      const next = new Set(prev);
      if (next.has(msgId)) {
        next.delete(msgId);
      } else {
        next.add(msgId);
      }
      return next;
    });
  }

  function handleToggleSpeakMessage(msg: ChatMessage) {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    if (speakingMsgId === msg.id) {
      stopActiveSpeech();
      setSpeakingMsgId(null);
      return;
    }
    const cleanText = (msg.text || '').replace(/\*\*/g, '').trim();
    if (!cleanText) return;
    void speakTextWithFemaleVoice({
      text: cleanText,
      uiLocale,
      onStart: () => setSpeakingMsgId(msg.id),
      onEnd: () => setSpeakingMsgId((prev) => (prev === msg.id ? null : prev)),
      onError: () => setSpeakingMsgId((prev) => (prev === msg.id ? null : prev)),
    });
  }

  function handleFollowUpQuoteMessage(msg: ChatMessage) {
    const snippet = (msg.text || '').replace(/\*\*/g, '').trim().split('\n')[0]?.slice(0, 32) || '';
    const prefix = snippet ? `針對「${snippet}…」這部分，請問：` : '請問關於上述內容：';
    setComposerInput((prev) => (prev.trim() ? `${prev} ` : prefix));
    window.setTimeout(() => composerTextareaRef.current?.focus(), 40);
  }

  async function handleCopyUserMessage(msg: ChatMessage) {
    const cleanText = (msg.text || '').trim();
    if (!cleanText) return;
    try {
      await navigator.clipboard.writeText(cleanText);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = cleanText;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand('copy');
      } catch {
        // ignore
      }
      document.body.removeChild(ta);
    }
    setCopiedMsgId(msg.id);
    window.setTimeout(() => {
      setCopiedMsgId((prev) => (prev === msg.id ? null : prev));
    }, 2000);
  }

  function handleBeginEditUserMessage(msg: ChatMessage) {
    if (msg.role !== 'user') return;
    setEditingUserMsgId(msg.id);
    setComposerInput(msg.text);
    const savedRefs = userMsgRefFilesMapRef.current.get(msg.id);
    if (savedRefs && savedRefs.length > 0) {
      setStagedRefFiles((prev) => {
        const existingNames = new Set(prev.map((p) => p.name));
        const restored = savedRefs
          .filter((r) => !existingNames.has(r.name))
          .map((r) => ({ ...r, id: `ref-${Date.now()}-${Math.random().toString(36).slice(2, 6)}` }));
        return [...prev, ...restored];
      });
    }
    setSpriteMinimized(false);
    window.setTimeout(() => {
      const el = composerTextareaRef.current;
      if (!el) return;
      el.focus();
      const len = el.value.length;
      try {
        el.setSelectionRange(len, len);
      } catch {
        // ignore
      }
    }, 40);
  }

  function handleCancelEditUserMessage() {
    setEditingUserMsgId(null);
    setComposerInput('');
  }

  function renderUserActionBar(m: ChatMessage, variant: 'outside' | 'inside' = 'outside') {
    const isCopied = copiedMsgId === m.id;
    const isEditing = editingUserMsgId === m.id;
    const containerClass =
      variant === 'inside'
        ? 'mt-2 flex flex-wrap items-center justify-end gap-1 border-t border-slate-200/80 pt-1.5 text-slate-500'
        : 'mt-1 flex flex-wrap items-center justify-end gap-1 px-1 text-slate-500';

    return (
      <div className={containerClass}>
        <button
          type="button"
          disabled={!m.text.trim()}
          onClick={() => void handleCopyUserMessage(m)}
          title={isCopied ? '已複製到剪貼簿' : '複製此訊息'}
          aria-label="複製此訊息"
          className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium transition ${
            isCopied
              ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200'
              : 'hover:bg-slate-200/70 hover:text-slate-800 disabled:opacity-40'
          }`}
        >
          {isCopied ? (
            <>
              <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2.2">
                <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
              </svg>
              <span>已複製</span>
            </>
          ) : (
            <>
              <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="1.9">
                <rect x="9" y="9" width="11" height="11" rx="2" />
                <path strokeLinecap="round" strokeLinejoin="round" d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
              </svg>
              <span>複製</span>
            </>
          )}
        </button>

        <button
          type="button"
          onClick={() => handleBeginEditUserMessage(m)}
          title="重新編輯此訊息並再次送出"
          aria-label="再編輯"
          className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium transition ${
            isEditing
              ? 'bg-indigo-100 text-indigo-800 ring-1 ring-indigo-300'
              : 'hover:bg-slate-200/70 hover:text-slate-800'
          }`}
        >
          <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="1.9">
            <path strokeLinecap="round" strokeLinejoin="round" d="M16.862 3.487a2.1 2.1 0 1 1 2.97 2.97L7.5 18.79 3 20l1.21-4.5L16.862 3.487Z" />
          </svg>
          <span>再編輯</span>
        </button>
      </div>
    );
  }

  function formatThinkingTimerLabel(ms: number): string {
    const totalTenths = Math.max(1, Math.floor(ms / 100));
    const secs = (totalTenths / 10).toFixed(1);
    if (ms < 60_000) return `${secs}s`;
    const mins = Math.floor(ms / 60_000);
    const remSec = ((ms % 60_000) / 1000).toFixed(1);
    return `${mins}m ${remSec}s`;
  }

  function renderClaudeThinkingBanner(compact = false) {
    const sec = aiThinkingElapsedMs / 1000;
    const stepIndex = sec < 2.2 ? 0 : sec < 5.0 ? 1 : sec < 8.5 ? 2 : 3;
    const steps = activeDoc
      ? [
          `正在解析指令與讀取「${aiWritingTargetLabel || activeDoc.title}」文件脈絡…`,
          '正在分析章節結構與目標內容…',
          '正在深度推理並組織修改內容…',
          '正在完成格式校對與同步更新雲端文件…',
        ]
      : [
          '正在解析您的問題與參考資料脈絡…',
          '正在分析內容架構與關鍵重點…',
          '正在深度推理並組織完整回覆…',
          '正在完成內容校對與排版整理…',
        ];
    const currentStepText = steps[stepIndex] ?? steps[0];

    return (
      <div
        className={`flex flex-col gap-2 rounded-card border border-td-border bg-white shadow-card ${
          compact ? 'p-3' : 'max-w-2xl px-4 py-3.5'
        }`}
        role="status"
        aria-live="polite"
      >
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <div className="relative flex h-5 w-5 shrink-0 items-center justify-center">
              <span className="h-4 w-4 animate-spin rounded-full border-2 border-slate-200 border-t-td-blue" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5">
                <span className="truncate text-xs font-semibold text-td-blue-dark sm:text-sm">
                  {currentStepText}
                </span>
              </div>
              <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-td-muted">
                <span>正在執行文件分析與協作處理</span>
                <span>·</span>
                <span className="tabular-nums">步驟 {stepIndex + 1} / 4</span>
              </div>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5 rounded border border-td-border bg-[#F8FAFC] px-2 py-0.5 font-mono text-xs font-medium text-td-blue-dark tabular-nums">
            <span className="inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-td-blue" />
            <span>{formatThinkingTimerLabel(aiThinkingElapsedMs)}</span>
          </div>
        </div>

        <div className="h-1 w-full overflow-hidden rounded-full bg-slate-100">
          <div
            className="h-full rounded-full bg-td-blue transition-all duration-300"
            style={{
              width: `${Math.min(95, Math.max(15, ((stepIndex + 1) / 4) * 85 + (sec % 3) * 4))}%`,
            }}
          />
        </div>
      </div>
    );
  }

  function renderAssistantActionBar(m: ChatMessage) {
    const isCopied = copiedMsgId === m.id;
    const isPinned = pinnedMsgIds.has(m.id);
    const isSpeaking = speakingMsgId === m.id;

    return (
      <div className="mt-2.5 flex flex-wrap items-center gap-1 border-t border-slate-100 pt-2 text-slate-500">
        {/* 1. Copy button (Image 3 first icon) */}
        <button
          type="button"
          onClick={() => void handleCopyAssistantMessage(m)}
          title={isCopied ? '已複製到剪貼簿' : '複製產生的內容'}
          aria-label="複製產生的內容"
          className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium transition ${
            isCopied
              ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200'
              : 'hover:bg-slate-100 hover:text-slate-800'
          }`}
        >
          {isCopied ? (
            <>
              <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2.2">
                <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
              </svg>
              <span>已複製</span>
            </>
          ) : (
            <>
              <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.9">
                <rect x="9" y="9" width="11" height="11" rx="2" />
                <path strokeLinecap="round" strokeLinejoin="round" d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
              </svg>
              <span>複製</span>
            </>
          )}
        </button>

        {/* 2. Follow-up / Expand inquiry button (Image 3 second icon) */}
        <button
          type="button"
          onClick={() => handleFollowUpQuoteMessage(m)}
          title="針對此內容接續追問"
          aria-label="針對此內容接續追問"
          className="inline-flex items-center justify-center rounded-lg p-1.5 text-slate-500 transition hover:bg-slate-100 hover:text-slate-800"
        >
          <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.9">
            <path strokeLinecap="round" strokeLinejoin="round" d="M15 3h6v6M14 10l6.1-6.1M9 21H3v-6M10 14l-6.1 6.1" />
          </svg>
        </button>

        {/* 3. Pin / Bookmark button (Image 3 third icon) */}
        <button
          type="button"
          onClick={() => handleTogglePinMessage(m.id)}
          title={isPinned ? '取消釘選此回覆' : '釘選此重要回覆'}
          aria-label="釘選回覆"
          className={`inline-flex items-center justify-center rounded-lg p-1.5 transition ${
            isPinned
              ? 'bg-amber-100 text-amber-700 ring-1 ring-amber-300'
              : 'text-slate-500 hover:bg-slate-100 hover:text-slate-800'
          }`}
        >
          <svg viewBox="0 0 24 24" className="h-4 w-4" fill={isPinned ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.9">
            <path strokeLinecap="round" strokeLinejoin="round" d="M16 3l5 5-7 7-4-1-5 5-1-1 5-5-1-4 7-7z" />
          </svg>
        </button>

        {/* 4. Read Aloud / Speaker button (Image 3 fourth icon) */}
        <button
          type="button"
          onClick={() => handleToggleSpeakMessage(m)}
          title={isSpeaking ? '停止語音朗讀' : '語音朗讀此回覆'}
          aria-label="語音朗讀"
          className={`inline-flex items-center justify-center rounded-lg p-1.5 transition ${
            isSpeaking
              ? 'bg-indigo-100 text-indigo-700 ring-1 ring-indigo-300'
              : 'text-slate-500 hover:bg-slate-100 hover:text-slate-800'
          }`}
        >
          <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.9">
            <path strokeLinecap="round" strokeLinejoin="round" d="M11 5L6 9H2v6h4l5 4V5z" />
            <path strokeLinecap="round" strokeLinejoin="round" d="M15.54 8.46a5 5 0 0 1 0 7.07M19.07 4.93a10 10 0 0 1 0 14.14" />
          </svg>
        </button>

        {/* 5. Timestamp (Image 3 right side) */}
        <span className="ml-1.5 text-xs text-slate-400" suppressHydrationWarning>
          {m.timestamp}
        </span>
      </div>
    );
  }

  // Floating Selection Orb ("小球") & Linked Paragraph state
  const [selectionOrb, setSelectionOrb] = useState<FloatingSelectionOrbState>({
    visible: false,
    topPx: 260,
    leftPercent: 89,
    linked: false,
    sectionId: undefined,
    sectionLabel: '',
    snippetText: '',
  });
  const [linkedSelection, setLinkedSelection] = useState<{
    anchor?: import('@/lib/projects/doc-selection').DocAnchor;
    sectionId?: string;
    slideObjectId?: string;
    targetElementIds?: string[];
    label: string;
    snippetText: string;
    rawSelectedSnippetText?: string;
    contextBefore?: string;
    contextAfter?: string;
    fullContextText?: string;
    blockIndex?: number;
    insertMode?: 'replace' | 'insert_at_cursor' | 'insert_before' | 'insert_after';
    cursorAnchorBefore?: string;
    cursorAnchorAfter?: string;
    /** 1-based paragraph ordinal inside its section (clipboard-linked Drive docs). */
    ordinalInSection?: number;
    /** Copied text covered only part of the paragraph; the whole paragraph is rewritten. */
    partial?: boolean;
  } | null>(null);
  const [isResolvingVisualSelection, setIsResolvingVisualSelection] = useState(false);
  const [linkedChipExpanded, setLinkedChipExpanded] = useState(false);
  const [spriteSignalFlash, setSpriteSignalFlash] = useState(false);
  const [isSlideBoxSelectMode, setIsSlideBoxSelectMode] = useState(false);
  const [slideMarqueeRect, setSlideMarqueeRect] = useState<{
    xPct: number;
    yPct: number;
    wPct: number;
    hPct: number;
  } | null>(null);
  const [pptSlideHashObjectId, setPptSlideHashObjectId] = useState<string | null>(null);
  const pptStageOverlayRef = useRef<HTMLDivElement | null>(null);
  const slideDragOriginRef = useRef<{ startXPct: number; startYPct: number } | null>(null);
  const lastPptFilmstripHoverRef = useRef<{
    slotIdx: number;
    lastSeenAt: number;
  } | null>(null);

  const inFlightVisualSelectionRef = useRef<{
    orbTopPx: number;
    allowCursorContext: boolean;
    startedAt: number;
    promise: Promise<{
      anchor?: import('@/lib/projects/doc-selection').DocAnchor;
      reason?: string;
      sectionId?: string;
      sectionLabel: string;
      snippetText: string;
      rawSelectedSnippetText?: string;
      contextBefore: string;
      contextAfter: string;
      fullContextText: string;
      blockIndex?: number;
      insertMode?: 'replace' | 'insert_at_cursor' | 'insert_before' | 'insert_after';
      cursorAnchorBefore?: string;
      cursorAnchorAfter?: string;
    } | null>;
  } | null>(null);
  const latestLinkedSelectionRef = useRef<typeof linkedSelection>(null);
  latestLinkedSelectionRef.current = linkedSelection;

  const editorViewportRef = useRef<HTMLDivElement | null>(null);
  const nativeIframeRef = useRef<HTMLIFrameElement | null>(null);
  const probeLayerRef = useRef<HTMLDivElement | null>(null);
  const isPointerInEditorRef = useRef(false);
  const lastHoverPosRef = useRef<{ x: number; y: number; xRatio: number; time: number } | null>(
    null
  );
  const iframeDragStartRef = useRef<{ x: number; y: number; time: number } | null>(null);
  const iframeScrollTopRef = useRef<number>(0);
  const lastWheelAtRef = useRef<number>(0);
  const userLockedSectionInSidebarRef = useRef<boolean>(false);
  const sectionHeadingMapRef = useRef<Record<string, string>>({});
  const lastSidebarClickAtRef = useRef<{ id: string; time: number }>({ id: '', time: 0 });
  const lastHeadingJumpRef = useRef<{ headingId: string; time: number }>({
    headingId: '',
    time: 0,
  });
  const [expandedSectionIds, setExpandedSectionIds] = useState<Record<string, boolean>>({});

  function getSubSectionsForWordSection(
    sec: WordSection,
    secIdx: number
  ): WordSubSection[] {
    if (Array.isArray(sec.subSections) && sec.subSections.length > 0) {
      return sec.subSections.map((sub) => ({
        ...sub,
        headingId: sectionHeadingMapRef.current[sub.id] ?? sub.headingId,
      }));
    }

    // Client-side fallback sub-section parser for seed / custom sections
    const rawParas = (sec.content || '')
      .split(/\n\n+/)
      .map((p) => p.trim())
      .filter(Boolean);
    if (rawParas.length <= 1) return [];

    const subs: WordSubSection[] = [];
    let currentTitle = '';
    let currentLevel: 2 | 3 = 2;
    let currentLines: string[] = [];

    const isSubHeadingLine = (line: string): boolean => {
      const clean = line.replace(/[\u000b\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
      if (!clean || clean.length < 3 || clean.length > 56 || clean.includes('｜')) return false;
      if (/[。；！？]$/.test(clean)) return false;
      if (/^※\s*\S+/.test(clean)) return true;
      if (/^[一二三四五六七八九十]+、\s*\S+/.test(clean)) return true;
      if (/^[(（][一二三四五六七八九十\d]+[)）]\s*\S+/.test(clean)) return true;
      if (/^[1-9]\d*(?:\.\d+)+\.?\s*[^\d\s]/.test(clean) && !/次\/|%|公里|小時|萬元|千元/.test(clean)) return true;
      if (/^[1-9]\d*\.\s+\S+/.test(clean) && clean.length <= 42) return true;
      if (
        /^[\u4e00-\u9fff()（）/、，\s]{2,18}\s+[A-Z][A-Za-z0-9\s,&/()-]{3,42}[：:]?$/.test(
          clean
        )
      ) {
        return true;
      }
      return false;
    };

    for (let i = 0; i < rawParas.length; i++) {
      const p = rawParas[i];
      const firstLine = p.split('\n')[0].trim();
      if (isSubHeadingLine(firstLine)) {
        if (currentTitle && currentLines.length > 0) {
          const subIdx = subs.length + 1;
          const subId = `${sec.id}-sub-${subIdx}`;
          subs.push({
            id: subId,
            code: `${secIdx + 1}.${subIdx}`,
            title: currentTitle.slice(0, 48),
            content: currentLines.join('\n\n'),
            headingId: sectionHeadingMapRef.current[subId],
            level: currentLevel,
          });
        }
        currentTitle = firstLine.replace(/[\u000b\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
        currentLevel =
          /^[(（][一二三四五六七八九十\d]+[)）]/.test(currentTitle) ||
          /^\d+\.\d+/.test(currentTitle)
            ? 3
            : 2;
        currentLines = [p];
      } else if (currentTitle) {
        currentLines.push(p);
      } else {
        // Check if a paragraph itself contains numbered list lines (1. ..., 2. ..., 3. ...)
        const innerLines = p
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean);
        const numberedLines = innerLines.filter((l) => /^[1-9]\d*[.、]\s*\S+/.test(l));
        if (numberedLines.length >= 2) {
          for (const nl of numberedLines) {
            const subIdx = subs.length + 1;
            const subId = `${sec.id}-sub-${subIdx}`;
            const shortLabel = nl.split(/[：:]/)[0].trim().slice(0, 42);
            subs.push({
              id: subId,
              code: `${secIdx + 1}.${subIdx}`,
              title: shortLabel,
              content: nl,
              headingId: sectionHeadingMapRef.current[subId],
              level: 3,
            });
          }
        }
      }
    }

    if (currentTitle && currentLines.length > 0) {
      const subIdx = subs.length + 1;
      const subId = `${sec.id}-sub-${subIdx}`;
      subs.push({
        id: subId,
        code: `${secIdx + 1}.${subIdx}`,
        title: currentTitle.slice(0, 48),
        content: currentLines.join('\n\n'),
        headingId: sectionHeadingMapRef.current[subId],
        level: currentLevel,
      });
    }

    return subs;
  }

  const defaultWelcomeMessage: ChatMessage = useMemo(
    () => ({
      id: 'welcome-msg',
      role: 'assistant',
      text: `您好 ${viewer.name}，我是專案助手。可協助撰寫與修改專案的 Word、Excel、PPT 檔案與生成專案配圖。請從左側選擇或拖放檔案開始，或直接輸入專案問題。`,
      timestamp: '剛剛',
    }),
    [viewer.name]
  );

  // Per-document / per-session conversation history & Left Sidebar Conversation List
  const chatStorageKey = `td_pa_live_messages_${viewer.email || 'default'}`;
  const convListStorageKey = `td_pa_conversations_v2_${viewer.email || 'default'}`;
  const activeConvIdStorageKey = `td_pa_active_conv_id_v2_${viewer.email || 'default'}`;

  const defaultConversations = useMemo<ProjectAssistantConversation[]>(() => {
    const docConvs: ProjectAssistantConversation[] = STARTER_COAUTHOR_DOCUMENTS.map(
      (doc, idx) => ({
        id: `conv-doc-${doc.id}`,
        title: deriveInitialDocConversationTitle(doc.title),
        hasAiTitle: true,
        docId: doc.id,
        docType: doc.docType,
        projectCode: doc.projectCode,
        fileName: doc.title,
        updatedAt: new Date(Date.now() - (idx + 1) * 60_000).toISOString(),
        messages: [
          {
            id: `init-msg-${doc.id}`,
            role: 'assistant',
            text: `已綁定檔案「${doc.title}」。可直接在此對話討論整份文件的優化方向，或點擊上方「開啟並排編輯畫布」進入檔案編輯模式。`,
            timestamp: doc.updatedAt,
          },
        ],
      })
    );
    const currentConv: ProjectAssistantConversation = {
      id: 'conv-current',
      title: '新對話',
      docId: null,
      updatedAt: new Date().toISOString(),
      messages: [defaultWelcomeMessage],
    };
    return [currentConv, ...docConvs];
  }, [defaultWelcomeMessage]);

  const [conversations, setConversations] =
    useState<ProjectAssistantConversation[]>(defaultConversations);
  const [activeConversationId, setActiveConversationId] = useState<string>('conv-current');
  const [convSearchQuery, setConvSearchQuery] = useState('');
  const [convMenuOpenId, setConvMenuOpenId] = useState<string | null>(null);
  const [renamingConvId, setRenamingConvId] = useState<string | null>(null);
  const [renameDraftTitle, setRenameDraftTitle] = useState('');

  const [messages, setMessages] = useState<ChatMessage[]>([defaultWelcomeMessage]);
  const hasRestoredSessionRef = useRef(false);

  useEffect(() => {
    if (hasRestoredSessionRef.current) return;
    hasRestoredSessionRef.current = true;
    try {
      const savedConvsRaw = window.sessionStorage.getItem(convListStorageKey);
      const savedActiveId = window.sessionStorage.getItem(activeConvIdStorageKey);
      if (savedConvsRaw) {
        const parsedConvs = JSON.parse(savedConvsRaw) as ProjectAssistantConversation[];
        if (Array.isArray(parsedConvs) && parsedConvs.length > 0) {
          const normalized = parsedConvs.map((c) => {
            if (!c.manualTitle && c.messages?.some((m) => m.role === 'user')) {
              const derived = deriveConversationMetaFromMessages(c.messages);
              return {
                ...c,
                title: c.title === '新對話' ? derived.title : c.title,
                fileName: c.fileName || derived.fileName,
                docType: c.docType || (derived.fileName ? 'attachment' : undefined),
              };
            }
            return c;
          });
          setConversations(normalized);
          const targetConv =
            normalized.find((c) => c.id === savedActiveId) ?? normalized[0];
          if (targetConv) {
            setActiveConversationId(targetConv.id);
            if (Array.isArray(targetConv.messages) && targetConv.messages.length > 0) {
              setMessages(targetConv.messages);
            }
          }
          return;
        }
      }

      // Migrate legacy single-thread sessionStorage if present
      const raw = window.sessionStorage.getItem(chatStorageKey);
      if (raw) {
        const parsed = JSON.parse(raw) as ChatMessage[];
        if (Array.isArray(parsed) && parsed.length > 0) {
          setMessages(parsed);
          const derived = deriveConversationMetaFromMessages(parsed);
          setConversations((prev) =>
            prev.map((c, idx) =>
              idx === 0
                ? {
                    ...c,
                    title: derived.hasContentTitle ? derived.title : c.title,
                    fileName: derived.fileName || c.fileName,
                    docType: derived.fileName ? 'attachment' : c.docType,
                    messages: parsed,
                    updatedAt: new Date().toISOString(),
                  }
                : c
            )
          );
        }
      }
    } catch {
      // ignore storage read errors
    }
  }, [chatStorageKey, convListStorageKey, activeConvIdStorageKey]);

  // Sync `messages` changes into the active conversation item and auto-title from content
  useEffect(() => {
    if (!hasRestoredSessionRef.current) return;
    setConversations((prev) =>
      prev.map((conv) => {
        if (conv.id !== activeConversationId) return conv;
        const derived = deriveConversationMetaFromMessages(messages);
        const shouldAutoUpdateTitle =
          !conv.manualTitle &&
          !conv.hasAiTitle &&
          derived.hasContentTitle;
        const nextFileName = conv.fileName || derived.fileName;
        const nextDocType =
          conv.docType || (derived.fileName ? 'attachment' : undefined);
        return {
          ...conv,
          title: shouldAutoUpdateTitle ? derived.title : conv.title,
          fileName: nextFileName,
          docType: nextDocType,
          messages,
        };
      })
    );
    try {
      window.sessionStorage.setItem(chatStorageKey, JSON.stringify(messages.slice(-40)));
    } catch {
      // ignore storage quota errors
    }
  }, [messages, activeConversationId, chatStorageKey]);

  useEffect(() => {
    if (!hasRestoredSessionRef.current) return;
    try {
      const compactConvs = conversations.slice(0, 30).map((c) => ({
        ...c,
        messages: c.messages.slice(-25),
      }));
      window.sessionStorage.setItem(convListStorageKey, JSON.stringify(compactConvs));
      window.sessionStorage.setItem(activeConvIdStorageKey, activeConversationId);
    } catch {
      // ignore storage quota errors
    }
  }, [conversations, activeConversationId, convListStorageKey, activeConvIdStorageKey]);

  const activeConversation = useMemo(
    () =>
      conversations.find((c) => c.id === activeConversationId) ??
      conversations[0] ??
      null,
    [conversations, activeConversationId]
  );

  const boundConversationDoc = useMemo(
    () =>
      activeConversation?.docId
        ? documents.find((d) => d.id === activeConversation.docId) ?? null
        : null,
    [documents, activeConversation]
  );

  const filteredConversations = useMemo(() => {
    const q = convSearchQuery.trim().toLowerCase();
    if (!q) return conversations;
    return conversations.filter(
      (c) =>
        c.title.toLowerCase().includes(q) ||
        (c.fileName ?? '').toLowerCase().includes(q) ||
        (c.projectCode ?? '').toLowerCase().includes(q)
    );
  }, [conversations, convSearchQuery]);

  function handleStartNewConversation() {
    const newId = `conv-${Date.now()}`;
    const newConv: ProjectAssistantConversation = {
      id: newId,
      title: '新對話',
      docId: null,
      updatedAt: new Date().toISOString(),
      messages: [defaultWelcomeMessage],
    };
    setConversations((prev) => [newConv, ...prev]);
    setActiveConversationId(newId);
    setMessages([defaultWelcomeMessage]);
    setActiveDocId(null);
    setStagedRefFiles([]);
    setComposerInput('');
    setConvMenuOpenId(null);
    window.setTimeout(() => composerTextareaRef.current?.focus(), 60);
  }

  function handleSelectConversation(conv: ProjectAssistantConversation) {
    setActiveConversationId(conv.id);
    setMessages(
      conv.messages && conv.messages.length > 0
        ? conv.messages
        : [defaultWelcomeMessage]
    );
    setActiveDocId(null);
    setConvMenuOpenId(null);
  }

  function handleRenameConversation(convId: string, rawTitle: string) {
    const trimmed = rawTitle.trim();
    if (!trimmed) {
      setRenamingConvId(null);
      return;
    }
    setConversations((prev) =>
      prev.map((c) =>
        c.id === convId
          ? {
              ...c,
              title: trimmed.slice(0, 40),
              manualTitle: true,
              updatedAt: new Date().toISOString(),
            }
          : c
      )
    );
    setRenamingConvId(null);
    setConvMenuOpenId(null);
  }

  async function handleDeleteConversation(convId: string) {
    const targetConv = conversations.find((c) => c.id === convId);
    const ok = await confirmDialog({
      title: `刪除「${targetConv?.title || '新對話'}」？`,
      message: '確定要刪除此對話嗎？刪除後將從您的對話清單移除（雲端硬碟與歷史文件不會刪除）。',
      confirmLabel: '刪除',
      tone: 'danger',
    });
    if (!ok) return;
    setConversations((prev) => {
      const remaining = prev.filter((c) => c.id !== convId);
      if (remaining.length === 0) {
        const fallback: ProjectAssistantConversation = {
          id: `conv-${Date.now()}`,
          title: '新對話',
          docId: null,
          updatedAt: new Date().toISOString(),
          messages: [defaultWelcomeMessage],
        };
        setActiveConversationId(fallback.id);
        setMessages([defaultWelcomeMessage]);
        setActiveDocId(null);
        return [fallback];
      }
      if (convId === activeConversationId) {
        const nextActive = remaining[0];
        setActiveConversationId(nextActive.id);
        setMessages(
          nextActive.messages.length > 0
            ? nextActive.messages
            : [defaultWelcomeMessage]
        );
        setActiveDocId(null);
      }
      return remaining;
    });
    setConvMenuOpenId(null);
  }

  const spriteEndRef = useRef<HTMLDivElement | null>(null);
  const fullChatEndRef = useRef<HTMLDivElement | null>(null);
  const streamIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const activeDoc = useMemo(
    () => documents.find((d) => d.id === activeDocId) ?? null,
    [documents, activeDocId]
  );

  // Google Docs paragraphs (text + indices) of the open Drive document. The orb flow
  // ("select → copy → click orb") matches clipboard text against these in the browser,
  // so clipboard content that is not part of the document is never sent anywhere.
  const docParagraphsRef = useRef<{
    driveFileId: string;
    revisionId: string;
    paragraphs: DocParagraph[];
    fetchedAt: number;
  } | null>(null);
  // Paragraph range linked most recently, to detect "selected a new paragraph but forgot to copy".
  const lastLinkedRangeRef = useRef<{ startIndex: number; text: string } | null>(null);
  const copyKeyLabel = useMemo(() => {
    if (typeof navigator === 'undefined') return '⌘C';
    return /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent) ? '⌘C' : 'Ctrl+C';
  }, []);

  type DocParagraphsLoad =
    | { ok: true; paragraphs: DocParagraph[]; revisionId: string }
    | { ok: false; reason: string };
  // One in-flight read per document, so an orb click during a background refresh waits
  // for that read instead of starting a second multi-second documents.get.
  const docParagraphsInflightRef = useRef<{ driveFileId: string; promise: Promise<DocParagraphsLoad> } | null>(null);

  function loadDocParagraphs(driveFileId: string, maxAgeMs: number): Promise<DocParagraphsLoad> {
    const cached = docParagraphsRef.current;
    if (cached && cached.driveFileId === driveFileId && Date.now() - cached.fetchedAt <= maxAgeMs) {
      return Promise.resolve({ ok: true, paragraphs: cached.paragraphs, revisionId: cached.revisionId });
    }
    const inflight = docParagraphsInflightRef.current;
    if (inflight && inflight.driveFileId === driveFileId) return inflight.promise;
    const promise = fetchDocParagraphs(driveFileId).finally(() => {
      if (docParagraphsInflightRef.current?.promise === promise) docParagraphsInflightRef.current = null;
    });
    docParagraphsInflightRef.current = { driveFileId, promise };
    return promise;
  }

  async function fetchDocParagraphs(driveFileId: string): Promise<DocParagraphsLoad> {
    try {
      const res = await fetch(
        `/api/projects/coauthor/paragraphs?driveFileId=${encodeURIComponent(driveFileId)}`,
        { cache: 'no-store' }
      );
      const data = (await res.json()) as {
        revisionId?: string;
        paragraphs?: DocParagraph[];
        reason?: string;
      };
      if (!res.ok || !data.revisionId || !Array.isArray(data.paragraphs)) {
        return { ok: false, reason: data.reason || 'api_error' };
      }
      docParagraphsRef.current = {
        driveFileId,
        revisionId: data.revisionId,
        paragraphs: data.paragraphs,
        fetchedAt: Date.now(),
      };
      return { ok: true, paragraphs: data.paragraphs, revisionId: data.revisionId };
    } catch {
      return { ok: false, reason: 'api_error' };
    }
  }

  useEffect(() => {
    lastLinkedRangeRef.current = null;
    const driveFileId = activeDoc?.driveItemId;
    if (!driveFileId || activeDoc?.docType !== 'word') return;
    void loadDocParagraphs(driveFileId, 0);
    // Keep the cache warm while the document is open so the orb can match instantly;
    // edits made in the Docs iframe show up within one refresh interval.
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void loadDocParagraphs(driveFileId, DOC_PARAGRAPHS_REFRESH_MS);
    }, DOC_PARAGRAPHS_REFRESH_MS);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeDoc?.driveItemId, activeDoc?.docType]);

  const resolvedDocIdsRef = useRef<Set<string>>(new Set());
  const droppedFilesByDocIdRef = useRef<Map<string, File>>(new Map());

  // Open external document passed from "歷史文件" tab
  useEffect(() => {
    if (!externalDocToOpen) return;
    setDocuments((prev) => {
      const exists = prev.some((d) => d.id === externalDocToOpen.id);
      if (exists) return prev;
      return [externalDocToOpen, ...prev];
    });
    setActiveDocId(externalDocToOpen.id);
    setScopeMode('whole_doc');
    setSelectedCell(null);
    setLinkedSelection(null);
    setSelectionOrb((prev) => ({ ...prev, visible: false, linked: false }));
    if (externalDocToOpen.wordSections?.[0]) {
      setSelectedSectionId(externalDocToOpen.wordSections[0].id);
    }
    if (externalDocToOpen.excelSheets?.[0]) {
      setSelectedSheetId(externalDocToOpen.excelSheets[0].id);
    }
    if (externalDocToOpen.pptSlides?.[0]) {
      setSelectedSlideId(externalDocToOpen.pptSlides[0].id);
    }
    setMessages([
      {
        id: `open-${Date.now()}`,
        role: 'assistant',
        text: `已開啟「${externalDocToOpen.title}」。可直接討論整份文件，或點選區域鎖定改寫。`,
        timestamp: '剛剛',
      },
    ]);
    onClearExternalDoc?.();
  }, [externalDocToOpen, onClearExternalDoc]);

  // Automatically resolve native Google Doc / Slides ID & real chapters/slides for any active document
  useEffect(() => {
    if (!activeDoc) return;
    setIsSlideBoxSelectMode(false);
    setSlideMarqueeRect(null);
    if (activeDoc.docType === 'ppt') {
      setSelectionOrb((prev) => ({
        ...prev,
        visible: true,
        topPx: prev.topPx || 250,
        leftPercent: 93,
      }));
    }
    const isPptFullyResolved =
      activeDoc.docType === 'ppt' &&
      Boolean(activeDoc.driveItemId && activeDoc.driveItemId.length >= 40) &&
      Boolean(activeDoc.pptSlides?.some((s) => Boolean(s.slideObjectId)));
    const alreadyFullyResolved =
      resolvedDocIdsRef.current.has(activeDoc.id) &&
      Boolean(activeDoc.driveItemId) &&
      (activeDoc.docType === 'ppt'
        ? isPptFullyResolved
        : activeDoc.docType !== 'word' || (activeDoc.wordSections?.length ?? 0) > 1);
    if (alreadyFullyResolved) return;

    // Starter Word documents already have resolved native IDs and real sections
    if (
      activeDoc.docType === 'word' &&
      activeDoc.id.startsWith('starter-') &&
      activeDoc.driveItemId &&
      (activeDoc.wordSections?.length ?? 0) > 2
    ) {
      resolvedDocIdsRef.current.add(activeDoc.id);
      return;
    }

    resolvedDocIdsRef.current.add(activeDoc.id);
    let cancelled = false;

    void fetch('/api/projects/coauthor', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        fileName: activeDoc.title,
        docType: activeDoc.docType,
        existingDriveId: activeDoc.driveItemId,
      }),
    })
      .then((r) => r.json())
      .then(
        (res: {
          driveItemId?: string;
          driveUrl?: string;
          wordSections?: Array<{ id: string; code: string; title: string; content: string }>;
          pptSlides?: Array<{
            id: string;
            slideObjectId: string;
            slideNumber: number;
            title: string;
            subtitle: string;
            bullets: string[];
            speakerNotes: string;
            elements: import('@/lib/projects/project-coauthor-seed').PptSlideElement[];
          }>;
        }) => {
          if (cancelled || !res?.driveItemId) return;
          setDocuments((prev) =>
            prev.map((d) => {
              if (d.id !== activeDoc.id) return d;
              const matchedMeta = findMatchingProjectAndDriveItem(d.title);
              const nextSections =
                res.wordSections && res.wordSections.length > 0
                  ? res.wordSections.map((s) => ({ ...s, images: [] }))
                  : d.wordSections;
              const nextSlides =
                res.pptSlides && res.pptSlides.length > 0
                  ? res.pptSlides.map((sl) => ({
                      id: sl.id,
                      slideObjectId: sl.slideObjectId,
                      slideNumber: sl.slideNumber,
                      title: sl.title,
                      subtitle: sl.subtitle,
                      bullets: sl.bullets,
                      speakerNotes: sl.speakerNotes,
                      layout: 'title_content' as const,
                      images: [],
                      elements: sl.elements,
                    }))
                  : d.pptSlides;
              return {
                ...d,
                projectCode:
                  d.id.startsWith('upload-') ? matchedMeta.projectCode : d.projectCode,
                projectName:
                  d.id.startsWith('upload-') ? matchedMeta.projectName : d.projectName,
                driveItemId: res.driveItemId,
                driveUrl: res.driveUrl ?? d.driveUrl,
                wordSections: nextSections,
                pptSlides: nextSlides,
              };
            })
          );
          if (res.wordSections?.[0]) {
            setSelectedSectionId(res.wordSections[0].id);
          }
          if (res.pptSlides && res.pptSlides.length > 0) {
            setSelectedSlideId((prevId) => {
              const matchedExisting = res.pptSlides!.find((s) => s.id === prevId);
              return matchedExisting ? matchedExisting.id : res.pptSlides![0].id;
            });
          }
          setLinkedSelection((prev) =>
            prev && prev.label.includes('1.1 通則') && !activeDoc.title.includes('02584K')
              ? null
              : prev
          );
        }
      )
      .catch(() => null);

    return () => {
      cancelled = true;
    };
  }, [activeDoc]);

  // Escape exits presentation box-select mode; window blur detects clicking a slide thumbnail in Google Slides' left filmstrip
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isSlideBoxSelectMode) {
        setIsSlideBoxSelectMode(false);
        setSlideMarqueeRect(null);
      }
    };
    const onWinBlur = () => {
      if (activeDoc?.docType !== 'ppt') return;
      const hover = lastPptFilmstripHoverRef.current;
      if (hover && Date.now() - hover.lastSeenAt < 1200) {
        const slides = activeDoc.pptSlides ?? [];
        const target = slides[Math.max(0, Math.min(slides.length - 1, hover.slotIdx))];
        if (target) {
          setSelectedSlideId(target.id);
          setLinkedSelection((prev) =>
            prev && prev.sectionId && prev.sectionId !== target.id ? null : prev
          );
          setSelectionOrb((prev) =>
            prev.sectionId && prev.sectionId !== target.id ? { ...prev, linked: false } : prev
          );
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('blur', onWinBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('blur', onWinBlur);
    };
  }, [activeDoc, isSlideBoxSelectMode]);

  // Pre-warm Google Docs section heading IDs (`#heading=h.xxxx`) so double-clicking any item in "當前檔案內容索引" jumps immediately in 0ms
  useEffect(() => {
    if (!activeDoc || activeDoc.docType !== 'word') return;
    const fid = getEffectiveActiveDriveFileId(activeDoc);
    if (!fid) return;

    const initialMap: Record<string, string> = {};
    for (const sec of activeDoc.wordSections ?? []) {
      if (sec.headingId) {
        initialMap[sec.id] = sec.headingId;
      }
      for (const sub of sec.subSections ?? []) {
        if (sub.headingId) {
          initialMap[sub.id] = sub.headingId;
        }
      }
    }
    if (Object.keys(initialMap).length > 0) {
      sectionHeadingMapRef.current = {
        ...sectionHeadingMapRef.current,
        ...initialMap,
      };
    }

    let cancelled = false;
    void fetch('/api/projects/coauthor', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        action: 'resolve_section_heading',
        driveFileId: fid,
      }),
    })
      .then((r) => r.json())
      .then(
        (data: {
          headingBySectionId?: Record<string, string>;
          wordSections?: Array<{
            id: string;
            code: string;
            title: string;
            content: string;
            headingId?: string;
            subSections?: WordSubSection[];
          }>;
        }) => {
          if (cancelled) return;
          if (data?.headingBySectionId) {
            sectionHeadingMapRef.current = {
              ...sectionHeadingMapRef.current,
              ...data.headingBySectionId,
            };
          }
          setDocuments((prev) =>
            prev.map((d) => {
              if (d.id !== activeDoc.id || !d.wordSections) return d;
              if (data?.wordSections && data.wordSections.length > 0) {
                return {
                  ...d,
                  wordSections: data.wordSections.map((ws, idx) => ({
                    ...ws,
                    headingId:
                      data.headingBySectionId?.[ws.id] ?? ws.headingId,
                    subSections: (ws.subSections ?? []).map((sub) => ({
                      ...sub,
                      headingId:
                        data.headingBySectionId?.[sub.id] ?? sub.headingId,
                    })),
                    images: d.wordSections?.[idx]?.images ?? [],
                  })),
                };
              }
              return {
                ...d,
                wordSections: d.wordSections.map((s) => ({
                  ...s,
                  headingId: data?.headingBySectionId?.[s.id] ?? s.headingId,
                  subSections: (s.subSections ?? []).map((sub) => ({
                    ...sub,
                    headingId:
                      data?.headingBySectionId?.[sub.id] ?? sub.headingId,
                  })),
                })),
              };
            })
          );
        }
      )
      .catch(() => null);

    return () => {
      cancelled = true;
    };
  }, [activeDoc?.id, activeDoc?.driveItemId, activeDoc?.docType]);

  function getEffectiveActiveDriveFileId(doc: CoAuthorDocument | null): string {
    if (!doc) return '';
    if (doc.driveItemId) return doc.driveItemId;
    const matched = findMatchingProjectAndDriveItem(doc.title).driveItem?.id;
    if (matched) return matched;
    if (doc.id.startsWith('upload-')) return '';
    return doc.docType === 'word'
      ? '1dQVfqQeBzvu0ezosoMUM09j1jDIYp15fVsRAiO8N3gY'
      : doc.docType === 'excel'
      ? '1wiEayjDmsuI6s0qouLQGyw_ZZ6GNxom9'
      : '1fs5Kpu6kh9Lt_527Or-_CQiTh_CULw5B';
  }

  async function fetchDriveLocationData(fileId: string, targetBrowseId?: string) {
    setLocationLoading(true);
    try {
      const qs = new URLSearchParams();
      if (fileId) qs.set('fileId', fileId);
      if (targetBrowseId) qs.set('browseFolderId', targetBrowseId);
      const res = await fetch(`/api/projects/drive-location?${qs.toString()}`, {
        cache: 'no-store',
      });
      if (!res.ok) return;
      const data = (await res.json()) as {
        accountEmail?: string;
        currentFolderId?: string;
        currentPath?: Array<{ id: string; name: string }>;
        browseFolderId?: string;
        browsePath?: Array<{ id: string; name: string }>;
        folders?: Array<{ id: string; name: string }>;
      };
      if (data.accountEmail) setLocationAccountEmail(data.accountEmail);
      if (data.currentFolderId) setCurrentFolderId(data.currentFolderId);
      if (data.currentPath && data.currentPath.length > 0) {
        setCurrentFolderPath(data.currentPath);
      }
      const nextBrowseId = data.browseFolderId || data.currentFolderId || 'root';
      setBrowseFolderId(nextBrowseId);
      setSelectedFolderId(nextBrowseId);
      if (data.browsePath && data.browsePath.length > 0) {
        setBrowseFolderPath(data.browsePath);
      }
      setChildFolders(data.folders ?? []);
    } catch {
      // ignore network error
    } finally {
      setLocationLoading(false);
    }
  }

  // Silently fetch current Drive folder path when switching documents so the button tooltip/label is accurate
  useEffect(() => {
    if (!activeDoc) return;
    const fid = getEffectiveActiveDriveFileId(activeDoc);
    if (!fid) return;
    let cancelled = false;
    fetch(`/api/projects/drive-location?fileId=${encodeURIComponent(fid)}`, {
      cache: 'no-store',
    })
      .then((r) => r.json())
      .then(
        (data: {
          accountEmail?: string;
          currentFolderId?: string;
          currentPath?: Array<{ id: string; name: string }>;
        }) => {
          if (cancelled) return;
          if (data.accountEmail) setLocationAccountEmail(data.accountEmail);
          if (data.currentFolderId) setCurrentFolderId(data.currentFolderId);
          if (data.currentPath && data.currentPath.length > 0) {
            setCurrentFolderPath(data.currentPath);
          }
        }
      )
      .catch(() => null);
    return () => {
      cancelled = true;
    };
  }, [activeDoc?.id, activeDoc?.driveItemId]);

  function openDriveLocationModal() {
    if (!activeDoc) return;
    setLocationFeedback(null);
    setShowNewFolderInput(false);
    setNewFolderName('');
    setShowLocationModal(true);
    const fid = getEffectiveActiveDriveFileId(activeDoc);
    void fetchDriveLocationData(fid);
  }

  async function handleCreateDriveFolder() {
    const clean = newFolderName.trim();
    if (!clean || creatingFolder) return;
    setCreatingFolder(true);
    setLocationFeedback(null);
    try {
      const res = await fetch('/api/projects/drive-location', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          action: 'create_folder',
          parentFolderId: browseFolderId || 'root',
          folderName: clean,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        error?: string;
        createdFolder?: { id: string; name: string };
        browseFolderId?: string;
        browsePath?: Array<{ id: string; name: string }>;
        folders?: Array<{ id: string; name: string }>;
      };
      if (!res.ok || !data.ok) {
        setLocationFeedback({
          type: 'error',
          message: data.error || '建立資料夾失敗',
        });
        return;
      }
      setNewFolderName('');
      setShowNewFolderInput(false);
      if (data.browseFolderId) {
        setBrowseFolderId(data.browseFolderId);
      }
      if (data.createdFolder?.id) {
        setSelectedFolderId(data.createdFolder.id);
      } else if (data.browseFolderId) {
        setSelectedFolderId(data.browseFolderId);
      }
      if (data.browsePath) setBrowseFolderPath(data.browsePath);
      if (data.folders) setChildFolders(data.folders);
      setLocationFeedback({
        type: 'success',
        message: `已建立並選取資料夾「${data.createdFolder?.name ?? clean}」，點擊右下角「儲存至此位置」即可將檔案移入。`,
      });
    } catch {
      setLocationFeedback({ type: 'error', message: '建立資料夾時發生網路錯誤' });
    } finally {
      setCreatingFolder(false);
    }
  }

  async function handleDeleteDriveFolder(
    folderId: string,
    folderName: string,
    isCurrentBrowseFolder = false
  ) {
    if (!folderId || folderId === 'root' || deletingFolderId) return;
    setDeletingFolderId(folderId);
    setLocationFeedback(null);
    const fallbackParentId = isCurrentBrowseFolder
      ? browseFolderPath[browseFolderPath.length - 2]?.id || 'root'
      : browseFolderId || 'root';

    try {
      const res = await fetch('/api/projects/drive-location', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          action: 'delete_folder',
          folderId,
          parentFolderId: fallbackParentId,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        error?: string;
        browseFolderId?: string;
        browsePath?: Array<{ id: string; name: string }>;
        folders?: Array<{ id: string; name: string }>;
      };
      if (!res.ok || !data.ok) {
        setLocationFeedback({
          type: 'error',
          message: data.error || `刪除資料夾「${folderName}」失敗`,
        });
        return;
      }

      const nextBrowseId = data.browseFolderId || fallbackParentId;
      setBrowseFolderId(nextBrowseId);
      if (selectedFolderId === folderId) {
        setSelectedFolderId(nextBrowseId);
      }
      if (data.browsePath) setBrowseFolderPath(data.browsePath);
      if (data.folders) {
        setChildFolders(data.folders);
      } else {
        setChildFolders((prev) => prev.filter((f) => f.id !== folderId));
      }
      setLocationFeedback({
        type: 'success',
        message: `已刪除雲端資料夾「${folderName}」`,
      });
    } catch {
      setLocationFeedback({
        type: 'error',
        message: `刪除資料夾「${folderName}」時發生網路錯誤`,
      });
    } finally {
      setDeletingFolderId(null);
    }
  }

  async function handleMoveFileToFolder() {
    if (!activeDoc || locationMoving) return;
    const fid = getEffectiveActiveDriveFileId(activeDoc);
    if (!fid) {
      setLocationFeedback({ type: 'error', message: '檔案尚未同步至雲端，請稍候再試' });
      return;
    }
    const targetId = selectedFolderId || browseFolderId || 'root';
    setLocationMoving(true);
    setLocationFeedback(null);
    try {
      const res = await fetch('/api/projects/drive-location', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          action: 'move_file',
          fileId: fid,
          targetFolderId: targetId,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        error?: string;
        currentFolderId?: string;
        currentPath?: Array<{ id: string; name: string }>;
      };
      if (!res.ok || !data.ok) {
        setLocationFeedback({
          type: 'error',
          message: data.error || '變更儲存位置失敗',
        });
        return;
      }
      if (data.currentFolderId) setCurrentFolderId(data.currentFolderId);
      if (data.currentPath && data.currentPath.length > 0) {
        setCurrentFolderPath(data.currentPath);
      }
      const folderLabel =
        data.currentPath?.[data.currentPath.length - 1]?.name ?? '指定資料夾';
      setLocationFeedback({
        type: 'success',
        message: `已成功將檔案儲存位置變更至「${folderLabel}」！`,
      });
      setTimeout(() => {
        setShowLocationModal(false);
      }, 900);
    } catch {
      setLocationFeedback({ type: 'error', message: '移動檔案位置時發生錯誤' });
    } finally {
      setLocationMoving(false);
    }
  }

  useEffect(() => {
    spriteEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    fullChatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, isAiWriting, promptQueue]);

  useEffect(() => {
    return () => {
      if (streamIntervalRef.current) clearInterval(streamIntervalRef.current);
    };
  }, []);

  // All semantic paragraph blocks (each with contextBefore / snippetText / contextAfter) across the active Word document
  const allDocSemanticBlocks = useMemo(() => {
    if (!activeDoc || activeDoc.docType !== 'word') return [];
    const out: Array<SemanticParagraphBlock & { globalIndex: number }> = [];
    let gIdx = 0;
    for (const sec of activeDoc.wordSections ?? []) {
      const blocks = buildSemanticBlocksForWordSection(sec);
      for (const b of blocks) {
        out.push({ ...b, globalIndex: gIdx++ });
      }
    }
    return out;
  }, [activeDoc]);

  /**
   * Strictly checks if a candidate text (from DOM selection, clipboard, or manual input)
   * actually exists inside the currently open document (`activeDoc`).
   * - If it does NOT exist in `activeDoc` (e.g. stale clipboard from another project like "出場晚一點..."),
   *   returns `null` so unrelated clipboard data is NEVER accepted.
   * - If it DOES exist in `activeDoc`, locates the exact paragraph block and returns it with its
   *   surrounding context (`contextBefore`, `contextAfter`, `fullContextText`).
   */
  function matchTextInActiveDocumentWithContext(
    candidateText?: string,
    headingHint?: string
  ): {
    sectionId?: string;
    sectionLabel: string;
    snippetText: string;
    contextBefore: string;
    contextAfter: string;
    fullContextText: string;
    blockIndex?: number;
  } | null {
    if (!activeDoc || !candidateText) return null;
    const raw = candidateText.trim();
    const normQuery = raw.replace(/[\s\u3000]+/g, '');
    if (normQuery.length < 4) return null;
    const normHeadingHint = (headingHint ?? '').replace(/[\s\u3000]+/g, '');

    if (activeDoc.docType === 'word') {
      const probeSlice = normQuery.slice(0, Math.min(28, normQuery.length));
      const midSlice =
        normQuery.length >= 12
          ? normQuery.slice(
              Math.floor(normQuery.length / 4),
              Math.floor(normQuery.length / 4) + 14
            )
          : probeSlice;
      const endSlice =
        normQuery.length >= 18
          ? normQuery.slice(Math.max(0, normQuery.length - 16))
          : probeSlice;

      let bestBlk: (SemanticParagraphBlock & { globalIndex: number }) | null = null;
      let bestScore = 0;

      for (const blk of allDocSemanticBlocks) {
        const normBody = blk.snippetText.replace(/[\s\u3000]+/g, '');
        const normFull = `${blk.subHeading}\n${blk.snippetText}`.replace(/[\s\u3000]+/g, '');
        if (!normFull) continue;

        let score = 0;
        if (normBody.includes(probeSlice) || normFull.includes(probeSlice)) {
          score += 100;
        }
        if (midSlice.length >= 6 && (normBody.includes(midSlice) || normFull.includes(midSlice))) {
          score += 50;
        }
        if (endSlice.length >= 8 && normBody.includes(endSlice)) {
          score += 40;
        }
        if (normBody.length >= 10 && normQuery.includes(normBody.slice(0, 18))) {
          score += 60;
        }
        if (
          normHeadingHint.length >= 4 &&
          blk.subHeading.replace(/[\s\u3000]+/g, '').includes(normHeadingHint.slice(0, 10))
        ) {
          // Only use heading hint as a bonus when body also matches, or when the selection itself is a short heading
          if (score > 0 || normQuery.length <= 24) {
            score += 30;
          }
        }

        if (score > bestScore) {
          bestScore = score;
          bestBlk = blk;
        }
      }

      if (bestBlk && bestScore >= 50) {
        const isHeadingOnlySelection =
          raw.length <= 36 &&
          bestBlk.subHeading.replace(/[\s\u3000]+/g, '').includes(normQuery);
        const effectiveSnippet =
          !isHeadingOnlySelection && raw.length >= 8 ? raw : bestBlk.snippetText;
        const parts: string[] = [];
        if (bestBlk.contextBefore) parts.push(`【前文脈絡】\n${bestBlk.contextBefore}`);
        parts.push(`【框選段落（${bestBlk.sectionLabel}）】\n${effectiveSnippet}`);
        if (bestBlk.contextAfter) parts.push(`【後文脈絡】\n${bestBlk.contextAfter}`);
        return {
          sectionId: bestBlk.sectionId,
          sectionLabel: bestBlk.sectionLabel,
          snippetText: effectiveSnippet,
          contextBefore: bestBlk.contextBefore,
          contextAfter: bestBlk.contextAfter,
          fullContextText: parts.join('\n\n'),
          blockIndex: bestBlk.globalIndex,
        };
      }
      return null;
    }

    if (activeDoc.docType === 'excel') {
      for (const sheet of activeDoc.excelSheets ?? []) {
        for (let rIdx = 0; rIdx < sheet.rows.length; rIdx++) {
          const rowText = sheet.rows[rIdx].join(' ｜ ');
          const normRow = rowText.replace(/[\s\u3000]+/g, '');
          if (normRow.includes(normQuery.slice(0, Math.min(16, normQuery.length)))) {
            const beforeRow = rIdx > 0 ? sheet.rows[rIdx - 1].join(' ｜ ') : '';
            const afterRow = rIdx < sheet.rows.length - 1 ? sheet.rows[rIdx + 1].join(' ｜ ') : '';
            const fullParts = [
              beforeRow ? `【前一列】${beforeRow}` : '',
              `【框選列】${rowText}`,
              afterRow ? `【後一列】${afterRow}` : '',
            ].filter(Boolean);
            return {
              sectionId: sheet.id,
              sectionLabel: `${sheet.name}（第 ${rIdx + 1} 列）`,
              snippetText: rowText,
              contextBefore: beforeRow,
              contextAfter: afterRow,
              fullContextText: fullParts.join('\n'),
            };
          }
        }
      }
      return null;
    }

    for (const slide of activeDoc.pptSlides ?? []) {
      const slideText = `${slide.title}\n${slide.bullets.join('\n')}`;
      const normSlide = slideText.replace(/[\s\u3000]+/g, '');
      if (normSlide.includes(normQuery.slice(0, Math.min(16, normQuery.length)))) {
        return {
          sectionId: slide.id,
          sectionLabel: `Slide ${slide.slideNumber}：${slide.title}`,
          snippetText: slideText,
          contextBefore: slide.subtitle || '',
          contextAfter: slide.speakerNotes || '',
          fullContextText: slideText,
        };
      }
    }
    return null;
  }

  function matchCursorContextInActiveDocument(
    visibleBeforeText?: string,
    visibleAfterText?: string,
    headingHint?: string
  ): {
    sectionId?: string;
    sectionLabel: string;
    snippetText: string;
    contextBefore: string;
    contextAfter: string;
    fullContextText: string;
    blockIndex?: number;
    insertMode: 'insert_before' | 'insert_after';
    cursorAnchorBefore: string;
    cursorAnchorAfter: string;
  } | null {
    if (!activeDoc || activeDoc.docType !== 'word' || allDocSemanticBlocks.length === 0) {
      return null;
    }

    const cleanLines = (raw?: string): string[] =>
      (raw ?? '')
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(
          (l) =>
            l.length >= 3 &&
            !/^\d{1,3}$/.test(l) &&
            !/^移動代步服務生態系創新優化計畫$/.test(l.replace(/\s+/g, ''))
        );

    const afterLines = cleanLines(visibleAfterText);
    const beforeLines = cleanLines(visibleBeforeText);

    // 1. Try matching `afterLines` (text immediately below the cursor on the visible page)
    if (afterLines.length > 0) {
      let matchedAfterBlk: (SemanticParagraphBlock & { globalIndex: number }) | null = null;
      for (const line of [...afterLines].sort((a, b) => b.length - a.length)) {
        const hit = matchTextInActiveDocumentWithContext(line, headingHint);
        if (hit && typeof hit.blockIndex === 'number') {
          matchedAfterBlk = allDocSemanticBlocks[hit.blockIndex] ?? null;
          if (matchedAfterBlk) break;
        }
      }
      if (!matchedAfterBlk && headingHint) {
        const normH = headingHint.replace(/[\s\u3000]+/g, '');
        matchedAfterBlk =
          allDocSemanticBlocks.find(
            (b) =>
              b.globalIndex > 0 &&
              (b.sectionTitle.replace(/[\s\u3000]+/g, '').includes(normH) ||
                b.subHeading.replace(/[\s\u3000]+/g, '').includes(normH))
          ) ?? null;
      }

      if (matchedAfterBlk) {
        const gIdx = matchedAfterBlk.globalIndex;
        // Pull up to 11 preceding semantic blocks (e.g. the entire preceding partner company section 5.35~5.45)
        // so when the cursor is right before a major heading like "貳、計畫內容與實施方法", AI sees the full "上方哇哇科技" format!
        const prevBlocks = allDocSemanticBlocks.slice(Math.max(0, gIdx - 11), gIdx);
        const richBefore =
          prevBlocks.length > 0
            ? prevBlocks
                .map((b) =>
                  b.subHeading && !b.snippetText.startsWith(b.subHeading)
                    ? `${b.subHeading}\n${b.snippetText}`
                    : b.snippetText
                )
                .join('\n\n')
            : beforeLines.join('\n');
        const richAfter = `${matchedAfterBlk.subHeading}\n${matchedAfterBlk.snippetText}`;
        const label = `${matchedAfterBlk.sectionLabel}（游標插入位置）`;

        return {
          sectionId: prevBlocks[prevBlocks.length - 1]?.sectionId ?? matchedAfterBlk.sectionId,
          sectionLabel: label,
          snippetText: '',
          contextBefore: richBefore,
          contextAfter: richAfter,
          fullContextText: [
            richBefore ? `【游標上方前文脈絡（請參考此處結構與格式）】\n${richBefore}` : '',
            `【目前游標插入位置】\n（位於「${matchedAfterBlk.sectionLabel}」正上方空白處）`,
            richAfter ? `【游標下方後文脈絡】\n${richAfter}` : '',
          ]
            .filter(Boolean)
            .join('\n\n'),
          blockIndex: gIdx,
          insertMode: 'insert_before',
          cursorAnchorBefore: beforeLines.join('\n'),
          cursorAnchorAfter: afterLines.join('\n'),
        };
      }
    }

    // 2. Try matching `beforeLines` (text immediately above the cursor on the visible page)
    if (beforeLines.length > 0) {
      const lastLine = beforeLines[beforeLines.length - 1];
      const hit = matchTextInActiveDocumentWithContext(lastLine, headingHint);
      if (hit && typeof hit.blockIndex === 'number') {
        const gIdx = hit.blockIndex;
        const prevBlocks = allDocSemanticBlocks.slice(Math.max(0, gIdx - 8), gIdx + 1);
        const richBefore = prevBlocks
          .map((b) =>
            b.subHeading && !b.snippetText.startsWith(b.subHeading)
              ? `${b.subHeading}\n${b.snippetText}`
              : b.snippetText
          )
          .join('\n\n');
        const nextBlk = allDocSemanticBlocks[gIdx + 1];
        const richAfter = nextBlk
          ? `${nextBlk.subHeading}\n${nextBlk.snippetText}`
          : afterLines.join('\n');
        return {
          sectionId: hit.sectionId,
          sectionLabel: `${hit.sectionLabel}（游標插入位置）`,
          snippetText: '',
          contextBefore: richBefore,
          contextAfter: richAfter,
          fullContextText: [
            richBefore ? `【游標上方前文脈絡（請參考此處結構與格式）】\n${richBefore}` : '',
            `【目前游標插入位置】\n（位於「${hit.sectionLabel}」正下方）`,
            richAfter ? `【游標下方後文脈絡】\n${richAfter}` : '',
          ]
            .filter(Boolean)
            .join('\n\n'),
          blockIndex: gIdx,
          insertMode: afterLines.length > 0 ? 'insert_before' : 'insert_after',
          cursorAnchorBefore: beforeLines.join('\n'),
          cursorAnchorAfter: afterLines.join('\n'),
        };
      }
    }

    if (afterLines.length > 0 || beforeLines.length > 0) {
      return {
        sectionId: undefined,
        sectionLabel: headingHint ? `${headingHint}（游標插入位置）` : '游標插入位置',
        snippetText: '',
        contextBefore: beforeLines.join('\n'),
        contextAfter: afterLines.join('\n'),
        fullContextText: [
          beforeLines.length > 0 ? `【游標上方前文脈絡】\n${beforeLines.join('\n')}` : '',
          `【目前游標插入位置】`,
          afterLines.length > 0 ? `【游標下方後文脈絡】\n${afterLines.join('\n')}` : '',
        ]
          .filter(Boolean)
          .join('\n\n'),
        blockIndex: undefined,
        insertMode: afterLines.length > 0 ? 'insert_before' : 'insert_after',
        cursorAnchorBefore: beforeLines.join('\n'),
        cursorAnchorAfter: afterLines.join('\n'),
      };
    }

    return null;
  }

  // Determine the currently focused region label, content & full document text for AI context
  const currentTargetInfo = useMemo(() => {
    if (!activeDoc)
      return {
        id: undefined,
        label: undefined,
        content: undefined,
        outline: undefined,
        fullDocumentText: undefined,
      };

    if (activeDoc.docType === 'word') {
      const targetId = linkedSelection?.sectionId ?? selectedSectionId;
      const parentSecId = targetId.includes('-sub-')
        ? targetId.split('-sub-')[0]
        : targetId;
      const sec =
        activeDoc.wordSections?.find(
          (s) => s.id === targetId || s.id === parentSecId
        ) ?? activeDoc.wordSections?.[0];
      const matchedSub = sec?.subSections?.find((sub) => sub.id === targetId);
      const outline = (activeDoc.wordSections ?? [])
        .map((s) => {
          const base = cleanSectionLabel(s.code, s.title);
          const subLines = (s.subSections ?? [])
            .slice(0, 12)
            .map((sub) => `  - ${sub.code} ${sub.title}`)
            .join('\n');
          return subLines ? `${base}\n${subLines}` : base;
        })
        .join('\n');
      const fullDocumentText = (activeDoc.wordSections ?? [])
        .map(
          (s) =>
            `【${cleanSectionLabel(s.code, s.title)}】（sectionId: ${s.id}）\n${
              s.content || '（尚無內容）'
            }`
        )
        .join('\n\n');
      return {
        id: linkedSelection?.sectionId ?? matchedSub?.id ?? sec?.id,
        label:
          linkedSelection?.label ??
          (matchedSub
            ? cleanSectionLabel(matchedSub.code, matchedSub.title)
            : sec
            ? cleanSectionLabel(sec.code, sec.title)
            : 'Word 章節'),
        content:
          linkedSelection?.fullContextText ||
          linkedSelection?.snippetText ||
          matchedSub?.content ||
          sec?.content ||
          '',
        outline,
        fullDocumentText,
      };
    }

    if (activeDoc.docType === 'excel') {
      const sheet =
        activeDoc.excelSheets?.find((s) => s.id === selectedSheetId) ??
        activeDoc.excelSheets?.[0];
      const cellDesc =
        selectedCell && sheet
          ? `（第 ${selectedCell.row + 1} 列・${sheet.columns[selectedCell.col] ?? ''}）`
          : '';
      const outline = (activeDoc.excelSheets ?? []).map((s) => s.name).join(', ');
      const fullDocumentText = (activeDoc.excelSheets ?? [])
        .map(
          (sh) =>
            `【工作表：${sh.name}】（sheetId: ${sh.id}）\n欄位：${sh.columns.join(' | ')}\n` +
            sh.rows.map((r, idx) => `第 ${idx + 1} 列：${r.join(' | ')}`).join('\n')
        )
        .join('\n\n');
      return {
        id: linkedSelection?.sectionId ?? sheet?.id,
        label: linkedSelection?.label ?? `${sheet?.name ?? '工作表'}${cellDesc}`,
        content:
          linkedSelection?.fullContextText ||
          linkedSelection?.snippetText ||
          (sheet
            ? JSON.stringify({ columns: sheet.columns, rows: sheet.rows.slice(0, 15) })
            : ''),
        outline,
        fullDocumentText,
      };
    }

    const slide =
      activeDoc.pptSlides?.find((s) => s.id === (linkedSelection?.sectionId ?? selectedSlideId)) ??
      activeDoc.pptSlides?.find((s) => s.id === selectedSlideId) ??
      activeDoc.pptSlides?.[0];
    const outline = (activeDoc.pptSlides ?? [])
      .map((s) => `P.${s.slideNumber} ${s.title}`)
      .join('\n');
    const fullDocumentText = (activeDoc.pptSlides ?? [])
      .map(
        (sl) =>
          `【第 ${sl.slideNumber} 頁：${sl.title}】（slideId: ${sl.id}${
            sl.slideObjectId ? `, slideObjectId: ${sl.slideObjectId}` : ''
          }）\n副標題：${sl.subtitle}\n重點：\n${sl.bullets.map((b) => `- ${b}`).join('\n')}`
      )
      .join('\n\n');
    const slideElementSummary =
      slide?.elements && slide.elements.length > 0
        ? slide.elements
            .map((el) => {
              const ptInfo = el.maxFontSizePt ? `${el.maxFontSizePt}pt` : '';
              const fontInfo = el.fontFamily ? `${el.fontFamily} ` : '';
              return `[區塊 ${el.objectId}${fontInfo || ptInfo ? ` | ${fontInfo}${ptInfo}` : ''}] ${el.text.replace(/\s+/g, ' ').trim()}`;
            })
            .join('\n')
        : slide
        ? `${slide.title}\n${slide.bullets.join('\n')}`
        : '';
    return {
      id: linkedSelection?.sectionId ?? slide?.id,
      slideNumber: slide?.slideNumber,
      slideObjectId: linkedSelection?.slideObjectId ?? slide?.slideObjectId,
      label:
        linkedSelection?.label ??
        (slide ? `第 ${slide.slideNumber} 頁：${slide.title}` : '投影片'),
      content:
        linkedSelection?.fullContextText ||
        linkedSelection?.snippetText ||
        slideElementSummary,
      outline,
      fullDocumentText,
    };
  }, [
    activeDoc,
    selectedSectionId,
    selectedSheetId,
    selectedSlideId,
    selectedCell,
    linkedSelection,
  ]);

  function formatPptSlideContextForSelection(
    slide: NonNullable<CoAuthorDocument['pptSlides']>[number],
    targetElementIds?: string[]
  ): { snippetText: string; fullContextText: string; label: string } {
    const allEls = slide.elements ?? [];
    const chosenEls =
      targetElementIds && targetElementIds.length > 0
        ? allEls.filter((e) => targetElementIds.includes(e.objectId))
        : allEls;
    const snippetText =
      chosenEls.length > 0
        ? chosenEls
            .map((e) => e.text.replace(/\s+/g, ' ').trim())
            .filter(Boolean)
            .join(' ｜ ')
            .slice(0, 200)
        : [slide.title, ...slide.bullets].filter(Boolean).join(' ｜ ').slice(0, 200);
    const fullContextText =
      chosenEls.length > 0
        ? `【第 ${slide.slideNumber} 頁：${slide.title}】${
            targetElementIds && targetElementIds.length > 0
              ? `（已框選 ${chosenEls.length} 個文字區塊）`
              : '（整頁內容）'
          }\n` +
          chosenEls
            .map(
              (el) =>
                `- [objectId: ${el.objectId}${el.fontFamily ? `, 字型: ${el.fontFamily}` : ''}${
                  el.maxFontSizePt ? `, 字級: ${el.maxFontSizePt}pt` : ''
                }] ${el.text.replace(/\s+/g, ' ').trim()}`
            )
            .join('\n')
        : `【第 ${slide.slideNumber} 頁：${slide.title}】（整頁內容）\n${[
            slide.title,
            slide.subtitle,
            ...slide.bullets,
          ]
            .filter(Boolean)
            .join('\n')}`;
    const label =
      targetElementIds && targetElementIds.length > 0
        ? `第 ${slide.slideNumber} 頁（已框選 ${chosenEls.length} 個區塊）`
        : `第 ${slide.slideNumber} 頁：${slide.title}`;
    return { snippetText, fullContextText, label };
  }

  function jumpToPptSlideInEditor(
    slide: NonNullable<CoAuthorDocument['pptSlides']>[number],
    opts?: { lockSlide?: boolean }
  ) {
    setSelectedSlideId(slide.id);
    if (slide.slideObjectId) {
      setPptSlideHashObjectId(slide.slideObjectId);
    }
    if (opts?.lockSlide) {
      const ctx = formatPptSlideContextForSelection(slide);
      const nextLinked = {
        sectionId: slide.id,
        slideObjectId: slide.slideObjectId,
        targetElementIds: undefined,
        label: ctx.label,
        snippetText: ctx.snippetText,
        fullContextText: ctx.fullContextText,
      };
      latestLinkedSelectionRef.current = nextLinked;
      setLinkedSelection(nextLinked);
      setSelectionOrb((prev) => ({
        ...prev,
        visible: true,
        linked: true,
        sectionId: slide.id,
        sectionLabel: ctx.label,
        snippetText: ctx.snippetText,
        fullContextText: ctx.fullContextText,
      }));
      setScopeMode('target_region');
    } else {
      // Clear linked selection if it belonged to a different slide
      setLinkedSelection((prev) => {
        if (prev && prev.sectionId && prev.sectionId !== slide.id) {
          latestLinkedSelectionRef.current = null;
          return null;
        }
        return prev;
      });
      setSelectionOrb((prev) =>
        prev.sectionId && prev.sectionId !== slide.id ? { ...prev, linked: false } : prev
      );
    }
  }

  function resolveParagraphAtPosition(_midY: number, _viewportHeight: number, explicitText?: string) {
    if (activeDoc && explicitText && explicitText.trim().length >= 4) {
      const matched = matchTextInActiveDocumentWithContext(explicitText);
      if (matched) {
        return matched;
      }
    }

    // Never guess or fabricate a default paragraph by Y-coordinate or default chapter!
    return {
      sectionId: undefined,
      sectionLabel: '',
      snippetText: '',
      contextBefore: '',
      contextAfter: '',
      fullContextText: '',
      blockIndex: undefined as number | undefined,
    };
  }

  function selectSemanticBlockByGlobalIndex(nextGlobalIdx: number) {
    const blk = allDocSemanticBlocks[nextGlobalIdx];
    if (!blk) return;
    if (activeDoc?.docType === 'word') {
      setSelectedSectionId(blk.sectionId);
    }
    setSelectionOrb((prev) => ({
      ...prev,
      sectionId: blk.sectionId,
      sectionLabel: blk.sectionLabel,
      snippetText: blk.snippetText,
      contextBefore: blk.contextBefore,
      contextAfter: blk.contextAfter,
      fullContextText: blk.fullContextText,
      blockIndex: blk.globalIndex,
    }));
    setLinkedSelection({
      sectionId: blk.sectionId,
      label: blk.sectionLabel,
      snippetText: blk.snippetText,
      contextBefore: blk.contextBefore,
      contextAfter: blk.contextAfter,
      fullContextText: blk.fullContextText,
      blockIndex: blk.globalIndex,
    });
    setScopeMode('target_region');
  }

  async function jumpToWordSectionInEditor(
    sectionId: string,
    sectionTitle?: string,
    explicitHeadingId?: string,
    parentSectionId?: string
  ) {
    if (!activeDoc || activeDoc.docType !== 'word') return;
    setSelectedSectionId(sectionId);
    const effectiveParentId =
      parentSectionId ||
      (sectionId.includes('-sub-') ? sectionId.split('-sub-')[0] : sectionId);
    if (effectiveParentId && effectiveParentId !== 'toc-index') {
      setExpandedSectionIds((prev) => ({ ...prev, [effectiveParentId]: true }));
    }

    // Estimate virtual scroll position without locking the section
    const sections = activeDoc.wordSections ?? [];
    const targetSecIdx = Math.max(
      0,
      sections.findIndex((s) => s.id === effectiveParentId)
    );
    iframeScrollTopRef.current = sectionId === 'toc-index' ? 0 : targetSecIdx * 1133;

    const fid = getEffectiveActiveDriveFileId(activeDoc);

    const applyHeadingHashToIframe = (headingId: string) => {
      const iframe = nativeIframeRef.current;
      if (!iframe || !headingId) return;
      const now = Date.now();
      // Deduplicate rapid click + click + dblclick sequence within 350ms so we don't interrupt Google Docs scroll
      if (
        lastHeadingJumpRef.current.headingId === headingId &&
        now - lastHeadingJumpRef.current.time < 350
      ) {
        return;
      }
      lastHeadingJumpRef.current = { headingId, time: now };

      const rawSrc = iframe.getAttribute('src') || iframe.src || '';
      const baseWithoutHash = rawSrc.split('#')[0];
      if (!baseWithoutHash) return;

      const targetUrl = `${baseWithoutHash}#heading=${headingId}`;

      if (!rawSrc.endsWith(`#heading=${headingId}`)) {
        iframe.src = targetUrl;
      } else {
        // User scrolled away and wants to jump back to the same heading:
        // Use a dummy non-existent heading (#heading=h.0) instead of # so Google Docs NEVER scrolls to Page 1!
        iframe.src = `${baseWithoutHash}#heading=h.0`;
        setTimeout(() => {
          if (nativeIframeRef.current) {
            nativeIframeRef.current.src = targetUrl;
          }
        }, 30);
      }
    };

    const cachedHeadingId =
      explicitHeadingId ||
      sectionHeadingMapRef.current[sectionId] ||
      (sectionId === 'toc-index'
        ? sectionHeadingMapRef.current['sec-4'] || sectionHeadingMapRef.current['sec-1']
        : undefined);

    if (cachedHeadingId) {
      applyHeadingHashToIframe(cachedHeadingId);
      return;
    }

    // Fallback: resolve headingId from backend if not yet cached
    if (!fid) return;
    try {
      const res = await fetch('/api/projects/coauthor', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          action: 'resolve_section_heading',
          driveFileId: fid,
          sectionId,
          sectionTitle,
        }),
      });
      if (!res.ok) return;
      const data = (await res.json()) as {
        headingBySectionId?: Record<string, string>;
        targetHeadingId?: string;
        wordSections?: Array<{
          id: string;
          code: string;
          title: string;
          content: string;
          headingId?: string;
          subSections?: WordSubSection[];
        }>;
      };
      if (data.headingBySectionId) {
        sectionHeadingMapRef.current = {
          ...sectionHeadingMapRef.current,
          ...data.headingBySectionId,
        };
      }
      if (data.wordSections && data.wordSections.length > 0) {
        setDocuments((prev) =>
          prev.map((d) => {
            if (d.id !== activeDoc.id || !d.wordSections) return d;
            return {
              ...d,
              wordSections: data.wordSections!.map((ws, idx) => ({
                ...ws,
                headingId: data.headingBySectionId?.[ws.id] ?? ws.headingId,
                subSections: (ws.subSections ?? []).map((sub) => ({
                  ...sub,
                  headingId: data.headingBySectionId?.[sub.id] ?? sub.headingId,
                })),
                images: d.wordSections?.[idx]?.images ?? [],
              })),
            };
          })
        );
      }
      const resolvedHId =
        data.targetHeadingId ||
        data.headingBySectionId?.[sectionId] ||
        (effectiveParentId ? data.headingBySectionId?.[effectiveParentId] : undefined) ||
        (sectionId === 'toc-index'
          ? data.headingBySectionId?.['sec-4'] || data.headingBySectionId?.['sec-1']
          : undefined);
      if (resolvedHId) {
        applyHeadingHashToIframe(resolvedHId);
      }
    } catch {
      // ignore network error
    }
  }

  function handleLockSidebarItemWithAssistantOrb(params: {
    itemType: 'word' | 'excel' | 'ppt';
    itemId: string;
    codeLabel: string;
    titleLabel: string;
    contentText: string;
    headingId?: string;
  }) {
    const { itemType, itemId, codeLabel, titleLabel, contentText, headingId } = params;
    const isCurrentlyLocked =
      scopeMode === 'target_region' &&
      ((itemType === 'word' && selectedSectionId === itemId) ||
        (itemType === 'excel' && selectedSheetId === itemId && !selectedCell) ||
        (itemType === 'ppt' && selectedSlideId === itemId));

    // Toggle unlock if clicking the orb on an already-locked item
    if (isCurrentlyLocked) {
      userLockedSectionInSidebarRef.current = false;
      setScopeMode('whole_doc');
      latestLinkedSelectionRef.current = null;
      setLinkedSelection(null);
      setSelectionOrb((prev) => ({ ...prev, linked: false, visible: false }));
      return;
    }

    // Lock the item & link to Collaboration Assistant
    userLockedSectionInSidebarRef.current = true;
    setScopeMode('target_region');

    if (itemType === 'word') {
      setSelectedSectionId(itemId);
      void jumpToWordSectionInEditor(itemId, titleLabel, headingId);
    } else if (itemType === 'excel') {
      setSelectedSheetId(itemId);
      setSelectedCell(null);
    } else {
      setSelectedSlideId(itemId);
    }

    const cleanFullLabel = `${codeLabel} ${titleLabel}`.trim();
    const firstBlock =
      itemType === 'word'
        ? itemId === 'toc-index'
          ? allDocSemanticBlocks.find((b) => b.sectionTitle.includes('目錄')) ??
            allDocSemanticBlocks[0]
          : allDocSemanticBlocks.find((b) => b.sectionId === itemId)
        : undefined;

    const snippetText = (
      firstBlock?.snippetText ||
      contentText.trim().slice(0, 360) ||
      titleLabel
    ).trim();
    const contextBefore = firstBlock?.contextBefore ?? '';
    const contextAfter = firstBlock?.contextAfter ?? '';
    const fullContextText = firstBlock?.fullContextText || contentText || snippetText;

    const nextLinked = {
      sectionId: itemId,
      label: cleanFullLabel,
      snippetText,
      contextBefore,
      contextAfter,
      fullContextText,
      blockIndex: firstBlock?.globalIndex,
    };

    latestLinkedSelectionRef.current = nextLinked;
    setLinkedSelection(nextLinked);
    setSpriteMinimized(false);
    setSpriteSignalFlash(true);
    setTimeout(() => setSpriteSignalFlash(false), 2600);

    // Trigger proactive prompt message in Collaboration Assistant
    setMessages((prev) => [
      ...prev,
      {
        id: `orb-sidebar-lock-${Date.now()}`,
        role: 'assistant',
        text: `已鎖定「${cleanFullLabel}」。請問您希望我針對此章節進行什麼協助？（可直接輸入修改需求，例如：擴寫細節、潤飾專業語氣、整理表格數據或生成配圖）`,
        timestamp: '剛剛',
        linkedSnippet: {
          label: cleanFullLabel,
          text: snippetText.slice(0, 220),
        },
      },
    ]);

    requestAnimationFrame(() => {
      composerTextareaRef.current?.focus();
    });
  }

  // Non-blocking Micro-Probe for detecting drag-selection ("框選文字") and scroll inside the native editor viewport
  useEffect(() => {
    if (!activeDoc) return;
    const interval = setInterval(() => {
      if (!isPointerInEditorRef.current) return;
      const probe = probeLayerRef.current;
      if (!probe) return;
      probe.style.pointerEvents = 'auto';
      setTimeout(() => {
        if (probeLayerRef.current) {
          probeLayerRef.current.style.pointerEvents = 'none';
        }
      }, 14);
    }, 95);
    return () => clearInterval(interval);
  }, [activeDoc]);

  // Native DOM text selection listener (when selecting text in any overlay/workbench surface)
  useEffect(() => {
    if (!activeDoc) return;
    function handleDomMouseUp() {
      const sel = window.getSelection();
      const rawText = sel?.toString().trim() ?? '';
      if (!rawText || rawText.length < 2 || !sel || sel.rangeCount === 0) return;
      const viewport = editorViewportRef.current;
      if (!viewport) return;
      const range = sel.getRangeAt(0);
      const rect = range.getBoundingClientRect();
      const vpRect = viewport.getBoundingClientRect();
      if (
        rect.bottom < vpRect.top ||
        rect.top > vpRect.bottom ||
        rect.right < vpRect.left ||
        rect.left > vpRect.right
      ) {
        return;
      }
      const midY = Math.min(
        Math.max(135, Math.round(rect.top - vpRect.top + rect.height / 2)),
        vpRect.height - 75
      );
      const resolved = resolveParagraphAtPosition(midY, vpRect.height, rawText);
      setSelectionOrb({
        visible: true,
        topPx: midY,
        leftPercent: 89,
        linked: false,
        sectionId: resolved.sectionId,
        sectionLabel: resolved.sectionLabel,
        snippetText: resolved.snippetText,
        contextBefore: resolved.contextBefore,
        contextAfter: resolved.contextAfter,
        fullContextText: resolved.fullContextText,
        blockIndex: resolved.blockIndex,
      });
    }
    document.addEventListener('mouseup', handleDomMouseUp);
    return () => document.removeEventListener('mouseup', handleDomMouseUp);
  }, [activeDoc, selectedSectionId, selectedSheetId, selectedSlideId, allDocSemanticBlocks]);

  function startVisualSelectionResolution(
    orbTopPx: number,
    allowCursorContext = false
  ): Promise<{
    anchor?: import('@/lib/projects/doc-selection').DocAnchor;
    reason?: string;
    sectionId?: string;
    sectionLabel: string;
    snippetText: string;
    rawSelectedSnippetText?: string;
    contextBefore: string;
    contextAfter: string;
    fullContextText: string;
    blockIndex?: number;
    insertMode?: 'replace' | 'insert_at_cursor' | 'insert_before' | 'insert_after';
    cursorAnchorBefore?: string;
    cursorAnchorAfter?: string;
    /** 1-based paragraph ordinal inside its section (clipboard-linked Drive docs). */
    ordinalInSection?: number;
    /** Copied text covered only part of the paragraph; the whole paragraph is rewritten. */
    partial?: boolean;
  } | null> {
    const existing = inFlightVisualSelectionRef.current;
    if (
      existing &&
      (!allowCursorContext || existing.allowCursorContext) &&
      Math.abs(existing.orbTopPx - orbTopPx) <= 28 &&
      Date.now() - existing.startedAt < 4500
    ) {
      return existing.promise;
    }

    const promise = (async () => {
      let verifiedExplicitText: string | undefined;
      let visualMode: 'highlight' | 'cursor' | undefined;
      let visualHeadingHint: string | undefined;
      let visualBeforeFallback: string | undefined;
      let visualAfterFallback: string | undefined;
      let visualAnchor: import('@/lib/projects/doc-selection').DocAnchor | undefined;
      let visualReason: string | undefined;
      let visualRawSelectedText: string | undefined;

      // 1. Check DOM selection in parent window first (for local non-Drive docs)
      const domSelected = window.getSelection()?.toString().trim();
      if (
        !activeDoc?.driveItemId &&
        domSelected &&
        domSelected.length >= 4 &&
        matchTextInActiveDocumentWithContext(domSelected)
      ) {
        verifiedExplicitText = domSelected;
        visualMode = 'highlight';
      }

      // 3. Fallback: Check clipboard ONLY for local non-Drive docs when not in cursor-only mode
      if (!activeDoc?.driveItemId && !verifiedExplicitText && visualMode !== 'cursor') {
        try {
          const clip = (await navigator.clipboard.readText()).trim();
          if (
            clip &&
            clip.length >= 4 &&
            clip.length <= 2500 &&
            !clip.startsWith('http://') &&
            !clip.startsWith('https://') &&
            matchTextInActiveDocumentWithContext(clip)
          ) {
            verifiedExplicitText = clip;
          }
        } catch {
          // Clipboard read permission not granted
        }
      }

      if (verifiedExplicitText || visualReason) {
        if (visualAnchor) {
          const fullAnchorText = visualAnchor.paragraphs.map((p) => p.text).join('\n');
          return {
            anchor: visualAnchor,
            sectionId: undefined,
            sectionLabel: visualHeadingHint || '框選段落',
            snippetText: fullAnchorText,
            rawSelectedSnippetText: visualRawSelectedText,
            contextBefore: visualBeforeFallback || '',
            contextAfter: visualAfterFallback || '',
            fullContextText: fullAnchorText,
            blockIndex: undefined,
            insertMode: 'replace' as const,
          };
        }

        // For Google Drive documents, never create an unanchored link or fall back to raw screenshot text
        if (activeDoc?.driveItemId) {
          return {
            reason: visualReason || 'target_not_found',
            sectionId: undefined,
            sectionLabel: visualHeadingHint || '框選段落',
            snippetText: '',
            contextBefore: '',
            contextAfter: '',
            fullContextText: '',
            blockIndex: undefined,
          };
        }

        const matchedFromDoc = verifiedExplicitText
          ? matchTextInActiveDocumentWithContext(verifiedExplicitText, visualHeadingHint)
          : null;
        if (matchedFromDoc) {
          return {
            ...matchedFromDoc,
            insertMode: 'replace' as const,
          };
        }

        return {
          reason: 'target_not_found',
          sectionId: undefined,
          sectionLabel: visualHeadingHint || '框選段落',
          snippetText: '',
          contextBefore: '',
          contextAfter: '',
          fullContextText: '',
          blockIndex: undefined,
        };
      }

      // 4. Cursor Position Detection: When no text is highlighted, match the visible text before/after the cursor
      if (allowCursorContext && (visualBeforeFallback || visualAfterFallback || visualHeadingHint)) {
        const cursorMatched = matchCursorContextInActiveDocument(
          visualBeforeFallback,
          visualAfterFallback,
          visualHeadingHint
        );
        if (cursorMatched) {
          return cursorMatched;
        }
      }

      return null;
    })();

    inFlightVisualSelectionRef.current = {
      orbTopPx,
      allowCursorContext,
      startedAt: Date.now(),
      promise,
    };
    return promise;
  }

  function formatVisualSelectionFailureMessage(reason?: string): {
    text: string;
    needsAuthButton: boolean;
  } {
    switch (reason) {
      case 'no_tokens':
      case 'auth_failed':
        return {
          text: '需要授權 Google 文件',
          needsAuthButton: true,
        };
      case 'permission_denied':
        return {
          text: '目前帳號沒有這份 Google 文件的權限，請確認檔案共用設定。',
          needsAuthButton: false,
        };
      case 'target_not_found':
        return {
          text: '找不到框選的段落，請重新框選',
          needsAuthButton: false,
        };
      case 'ambiguous_target':
        return {
          text: '文件中有相同內容，請框選更多文字',
          needsAuthButton: false,
        };
      case 'api_error':
        return {
          text: '讀取 Google 文件時發生錯誤，請稍後再試一次。',
          needsAuthButton: false,
        };
      default:
        return {
          text: '找不到框選的段落，請重新框選',
          needsAuthButton: false,
        };
    }
  }

  function pushAssistantNotice(text: string, extra?: Partial<ChatMessage>) {
    setMessages((prev) => [
      ...prev,
      {
        id: `orb-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        role: 'assistant',
        text,
        timestamp: '剛剛',
        ...extra,
      },
    ]);
  }

  function clearLinkedSelection() {
    latestLinkedSelectionRef.current = null;
    setLinkedSelection(null);
    setScopeMode('whole_doc');
    setSelectionOrb((prev) => ({ ...prev, linked: false }));
  }

  function applyLinkedRange(
    range: LinkedParagraphRange,
    revisionId: string,
    driveFileId: string,
    copiedText?: string
  ) {
    const text = range.paragraphs.map((p) => p.text).join('\n');
    const all = docParagraphsRef.current?.paragraphs ?? [];
    const firstIdx = all.findIndex((p) => p.startIndex === range.startIndex);
    const lastIdx = all.findIndex((p) => p.endIndex - 1 === range.endIndex);
    const contextBefore = firstIdx > 0 ? all[firstIdx - 1].text : '';
    const contextAfter = lastIdx >= 0 && lastIdx + 1 < all.length ? all[lastIdx + 1].text : '';
    const anchor: DocAnchor = {
      paragraphs: range.paragraphs,
      confidence: range.confidence,
      docId: driveFileId,
      revisionId,
      startIndex: range.startIndex,
      endIndex: range.endIndex,
    };
    const next = {
      anchor,
      sectionId: undefined,
      label: range.sectionLabel,
      snippetText: text,
      rawSelectedSnippetText: range.partial ? copiedText?.trim() : undefined,
      contextBefore,
      contextAfter,
      fullContextText: [
        contextBefore ? `【前文脈絡】\n${contextBefore}` : '',
        `【框選段落】\n${text}`,
        contextAfter ? `【後文脈絡】\n${contextAfter}` : '',
      ]
        .filter(Boolean)
        .join('\n\n'),
      blockIndex: undefined,
      insertMode: 'replace' as const,
      ordinalInSection: range.ordinalInSection,
      partial: range.partial,
    };
    latestLinkedSelectionRef.current = next;
    setLinkedSelection(next);
    lastLinkedRangeRef.current = { startIndex: range.startIndex, text };
    setScopeMode('target_region');
    setSelectionOrb((prev) => ({ ...prev, linked: true, sectionLabel: range.sectionLabel, snippetText: text }));
    setSpriteMinimized(false);
    setSpriteSignalFlash(true);
    setTimeout(() => setSpriteSignalFlash(false), 2600);
    pushAssistantNotice(
      `已關注「${range.sectionLabel}」第 ${range.ordinalInSection} 段「${previewSnippet(text)}」${
        range.partial ? '（你選取了其中一部分，將改寫整段並保留未選取的句子）' : ''
      }，請輸入修改需求。\n不是這段？重新選取並按 ${copyKeyLabel} 後再按小球。`
    );
    requestAnimationFrame(() => composerTextareaRef.current?.focus());
  }

  /**
   * Orb flow for Google Docs: the user selects text in the (cross-origin) Docs iframe,
   * copies it, then clicks the orb. The clipboard is read here and matched against the
   * document paragraphs in the browser; anything not found in the document is discarded.
   */
  async function linkSelectionFromClipboard() {
    const driveFileId = activeDoc?.driveItemId;
    if (!driveFileId) return;
    let clip = '';
    if (typeof navigator === 'undefined' || !navigator.clipboard?.readText) {
      pushAssistantNotice(clipboardClassificationMessage('unsupported', copyKeyLabel));
      return;
    }
    // Any cached copy is fine for matching: the server re-anchors by exact text when the
    // revision moved. Only a miss forces a fresh read below.
    const paragraphsPromise = loadDocParagraphs(driveFileId, Number.POSITIVE_INFINITY);
    try {
      clip = await navigator.clipboard.readText();
    } catch {
      pushAssistantNotice(clipboardClassificationMessage('denied', copyKeyLabel));
      return;
    }

    setIsResolvingVisualSelection(true);
    try {
      let loaded = await paragraphsPromise;
      if (!loaded.ok) {
        const failure = formatVisualSelectionFailureMessage(loaded.reason);
        pushAssistantNotice(
          loaded.reason === 'api_error' ? clipboardClassificationMessage('load_failed', copyKeyLabel) : failure.text,
          { needsDriveAuthButton: failure.needsAuthButton }
        );
        return;
      }
      let result = classifyClipboardSelection(clip, loaded.paragraphs, lastLinkedRangeRef.current);
      const cacheAgeMs = Date.now() - (docParagraphsRef.current?.fetchedAt ?? 0);
      if ((result.kind === 'not_in_doc' || result.kind === 'ambiguous') && cacheAgeMs > 3_000) {
        // The document may have been edited after the cached read; retry once with a fresh copy.
        docParagraphsRef.current = null;
        const fresh = await loadDocParagraphs(driveFileId, 0);
        if (fresh.ok) {
          loaded = fresh;
          result = classifyClipboardSelection(clip, fresh.paragraphs, lastLinkedRangeRef.current);
        }
      }
      if (result.kind === 'ok') {
        applyLinkedRange(result.range, loaded.revisionId, driveFileId, clip);
        return;
      }
      if (result.kind === 'same_as_last') {
        pushAssistantNotice(
          `仍是「${result.range.sectionLabel}」第 ${result.range.ordinalInSection} 段「${previewSnippet(
            result.range.paragraphs.map((p) => p.text).join(' ')
          )}」。要沿用嗎？`,
          { selectionConfirm: { range: result.range } }
        );
        return;
      }
      clearLinkedSelection();
      pushAssistantNotice(clipboardClassificationMessage(result.kind, copyKeyLabel));
    } finally {
      setIsResolvingVisualSelection(false);
    }
  }

  function resolveSelectionConfirm(messageId: string, choice: 'kept' | 'recopy') {
    const msg = messages.find((m) => m.id === messageId);
    const driveFileId = activeDoc?.driveItemId;
    setMessages((prev) =>
      prev.map((m) =>
        m.id === messageId && m.selectionConfirm
          ? { ...m, selectionConfirm: { ...m.selectionConfirm, resolved: choice } }
          : m
      )
    );
    if (!msg?.selectionConfirm || !driveFileId) return;
    if (choice === 'kept') {
      const revisionId =
        docParagraphsRef.current?.driveFileId === driveFileId ? docParagraphsRef.current.revisionId : '';
      if (revisionId) applyLinkedRange(msg.selectionConfirm.range, revisionId, driveFileId);
      return;
    }
    clearLinkedSelection();
    pushAssistantNotice(clipboardClassificationMessage('empty', copyKeyLabel));
  }

  // Paste into the composer: if the pasted text is part of the open Google Doc, link it
  // instead of inserting it. Decided synchronously against cached paragraphs.
  const composerPasteHandlerRef = useRef<(e: ClipboardEvent) => void>(() => undefined);
  composerPasteHandlerRef.current = (e: ClipboardEvent) => {
    const driveFileId = activeDoc?.driveItemId;
    const cached = docParagraphsRef.current;
    if (!driveFileId || !cached || cached.driveFileId !== driveFileId) return;
    const pasted = e.clipboardData?.getData('text/plain') ?? '';
    const result = classifyClipboardSelection(pasted, cached.paragraphs, null);
    if (result.kind !== 'ok') return;
    e.preventDefault();
    applyLinkedRange(result.range, cached.revisionId, driveFileId, pasted);
  };
  useEffect(() => {
    const el = composerTextareaRef.current;
    if (!el) return;
    const listener = (e: ClipboardEvent) => composerPasteHandlerRef.current(e);
    el.addEventListener('paste', listener);
    return () => el.removeEventListener('paste', listener);
  });

  async function revertEdit(messageId: string) {
    const msg = messages.find((m) => m.id === messageId);
    const edit = msg?.editResult;
    if (!edit || edit.reverted || edit.reverting || !activeDoc?.driveItemId) return;
    const patchEdit = (patch: Partial<NonNullable<ChatMessage['editResult']>>) =>
      setMessages((prev) =>
        prev.map((m) => (m.id === messageId && m.editResult ? { ...m, editResult: { ...m.editResult, ...patch } } : m))
      );
    patchEdit({ reverting: true, revertError: undefined });
    try {
      const res = await fetch('/api/projects/coauthor', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          action: 'revert_anchored_write',
          driveFileId: activeDoc.driveItemId,
          anchor: edit.anchor,
          originalText: edit.before,
        }),
      });
      const data = (await res.json()) as { ok?: boolean; anchor?: DocAnchor; message?: string };
      if (!data.ok || !data.anchor) {
        patchEdit({ reverting: false, revertError: data.message || '未能復原，請重新整理文件後再試。' });
        return;
      }
      patchEdit({ reverting: false, reverted: true });
      docParagraphsRef.current = null;
      void loadDocParagraphs(activeDoc.driveItemId, 0);
      const restoredText = data.anchor.paragraphs.map((p) => p.text).join('\n');
      const current = latestLinkedSelectionRef.current;
      if (current?.anchor && current.anchor.startIndex === edit.anchor.startIndex) {
        const next = { ...current, anchor: data.anchor, snippetText: restoredText };
        latestLinkedSelectionRef.current = next;
        setLinkedSelection(next);
        lastLinkedRangeRef.current = { startIndex: data.anchor.startIndex, text: restoredText };
      }
    } catch {
      patchEdit({ reverting: false, revertError: '未能復原：連線失敗，請稍後再試。' });
    }
  }

  async function handleLinkSelectionOrbToSprite() {
    if (activeDoc?.docType === 'ppt') {
      const slide =
        activeDoc.pptSlides?.find((s) => s.id === selectedSlideId) ??
        activeDoc.pptSlides?.[0];
      if (!slide) return;

      // 1. If user already box-selected specific elements on this slide, confirm & focus composer
      if (
        linkedSelection &&
        linkedSelection.sectionId === slide.id &&
        linkedSelection.targetElementIds &&
        linkedSelection.targetElementIds.length > 0
      ) {
        setSelectionOrb((prev) => ({ ...prev, visible: true, linked: true }));
        setScopeMode('target_region');
        setSpriteMinimized(false);
        setSpriteSignalFlash(true);
        setTimeout(() => setSpriteSignalFlash(false), 2600);
        requestAnimationFrame(() => {
          composerTextareaRef.current?.focus();
        });
        return;
      }

      // 2. Check if user copied text inside Google Slides (`⌘C` / `Ctrl+C`) matching an element on this slide
      let matchedElementIds: string[] | undefined;
      try {
        const clipText = (await navigator.clipboard.readText())?.trim() ?? '';
        if (clipText.length >= 2 && clipText.length <= 400 && slide.elements?.length) {
          const normClip = clipText.replace(/\s+/g, '');
          const matchedEls = slide.elements.filter((el) => {
            const normEl = el.text.replace(/\s+/g, '');
            return normEl && (normEl.includes(normClip) || normClip.includes(normEl));
          });
          if (matchedEls.length > 0 && matchedEls.length < slide.elements.length) {
            matchedElementIds = matchedEls.map((e) => e.objectId);
          }
        }
      } catch {
        // clipboard permission unavailable — fall through to locking the entire active slide
      }

      // 3. Default (no selection): lock the ENTIRE currently viewed slide so the assistant targets this page!
      const ctx = formatPptSlideContextForSelection(slide, matchedElementIds);
      const nextLinked = {
        sectionId: slide.id,
        slideObjectId: slide.slideObjectId,
        targetElementIds: matchedElementIds,
        label: ctx.label,
        snippetText: ctx.snippetText,
        fullContextText: ctx.fullContextText,
      };
      latestLinkedSelectionRef.current = nextLinked;
      setLinkedSelection(nextLinked);
      setSelectionOrb((prev) => ({
        ...prev,
        visible: true,
        linked: true,
        sectionId: slide.id,
        sectionLabel: ctx.label,
        snippetText: ctx.snippetText,
        fullContextText: ctx.fullContextText,
      }));
      setScopeMode('target_region');
      setSpriteMinimized(false);
      setSpriteSignalFlash(true);
      setTimeout(() => setSpriteSignalFlash(false), 2600);
      requestAnimationFrame(() => {
        composerTextareaRef.current?.focus();
      });
      return;
    }

    if (activeDoc?.driveItemId && activeDoc.docType === 'word') {
      await linkSelectionFromClipboard();
      return;
    }
    const domSelected = window.getSelection()?.toString().trim();
    const domMatched =
      !activeDoc?.driveItemId && domSelected && domSelected.length >= 4
        ? matchTextInActiveDocumentWithContext(domSelected)
        : null;

    if (domMatched && domMatched.snippetText.trim()) {
      if (domMatched.sectionId && activeDoc?.docType === 'word') {
        setSelectedSectionId(domMatched.sectionId);
      }
      setSelectionOrb((prev) => ({
        ...prev,
        visible: true,
        linked: true,
        sectionId: domMatched.sectionId,
        sectionLabel: domMatched.sectionLabel,
        snippetText: domMatched.snippetText,
        contextBefore: domMatched.contextBefore,
        contextAfter: domMatched.contextAfter,
        fullContextText: domMatched.fullContextText,
        blockIndex: domMatched.blockIndex,
      }));
      const nextLinked = {
        sectionId: domMatched.sectionId,
        label: domMatched.sectionLabel,
        snippetText: domMatched.snippetText,
        contextBefore: domMatched.contextBefore,
        contextAfter: domMatched.contextAfter,
        fullContextText: domMatched.fullContextText,
        blockIndex: domMatched.blockIndex,
      };
      latestLinkedSelectionRef.current = nextLinked;
      setLinkedSelection(nextLinked);
      setScopeMode('target_region');
      setSpriteMinimized(false);
      setSpriteSignalFlash(true);
      setTimeout(() => setSpriteSignalFlash(false), 2600);
      requestAnimationFrame(() => {
        composerTextareaRef.current?.focus();
      });
      return;
    }

    // Do NOT pre-populate any default or guessed paragraph!
    // Wait for actual visual highlight or cursor position resolution and report an error if neither is found.
    setIsResolvingVisualSelection(true);
    setSpriteMinimized(false);
    try {
      const visualResolved = await startVisualSelectionResolution(selectionOrb.topPx, true);
      const isCursorTarget = Boolean(
        visualResolved &&
          (visualResolved.insertMode === 'insert_before' ||
            visualResolved.insertMode === 'insert_after') &&
          (visualResolved.cursorAnchorBefore || visualResolved.cursorAnchorAfter)
      );
      const hasValidSelection = Boolean(
        visualResolved &&
          !visualResolved.reason &&
          (activeDoc?.driveItemId
            ? Boolean(visualResolved.anchor) || isCursorTarget
            : visualResolved.snippetText.trim().length >= 2 || isCursorTarget)
      );
      if (visualResolved && hasValidSelection) {
        if (visualResolved.sectionId && activeDoc?.docType === 'word') {
          setSelectedSectionId(visualResolved.sectionId);
        }
        setSelectionOrb((prev) => ({
          ...prev,
          visible: true,
          linked: true,
          sectionId: visualResolved.sectionId,
          sectionLabel: visualResolved.sectionLabel,
          snippetText: visualResolved.snippetText,
          contextBefore: visualResolved.contextBefore,
          contextAfter: visualResolved.contextAfter,
          fullContextText: visualResolved.fullContextText,
          blockIndex: visualResolved.blockIndex,
        }));
        const upgradedLinked = {
          anchor: visualResolved.anchor,
          sectionId: visualResolved.sectionId,
          label: visualResolved.sectionLabel,
          snippetText: visualResolved.snippetText,
          rawSelectedSnippetText: visualResolved.rawSelectedSnippetText,
          contextBefore: visualResolved.contextBefore,
          contextAfter: visualResolved.contextAfter,
          fullContextText: visualResolved.fullContextText,
          blockIndex: visualResolved.blockIndex,
          insertMode: visualResolved.insertMode,
          cursorAnchorBefore: visualResolved.cursorAnchorBefore,
          cursorAnchorAfter: visualResolved.cursorAnchorAfter,
        };
        latestLinkedSelectionRef.current = upgradedLinked;
        setLinkedSelection(upgradedLinked);
        setScopeMode('target_region');
        setSpriteSignalFlash(true);
        setTimeout(() => setSpriteSignalFlash(false), 2600);
        requestAnimationFrame(() => {
          composerTextareaRef.current?.focus();
        });
      } else {
        latestLinkedSelectionRef.current = null;
        setLinkedSelection(null);
        setSelectionOrb((prev) => ({ ...prev, linked: false }));
        const failure = formatVisualSelectionFailureMessage(visualResolved?.reason);
        setMessages((prev) => [
          ...prev,
          {
            id: `orb-no-selection-${Date.now()}`,
            role: 'assistant',
            text: failure.text,
            needsDriveAuthButton: failure.needsAuthButton,
            timestamp: '剛剛',
          },
        ]);
      }
    } finally {
      setIsResolvingVisualSelection(false);
    }
  }

  function openDocumentInWorkbench(doc: CoAuthorDocument, isNewSession = false) {
    setIsIframeLoading(true);
    setActiveDocId(doc.id);
    setScopeMode(doc.docType === 'ppt' ? 'target_region' : 'whole_doc');
    setLinkedSelection(null);
    setIsSlideBoxSelectMode(false);
    setSlideMarqueeRect(null);
    setPptSlideHashObjectId(null);
    iframeScrollTopRef.current = 0;
    userLockedSectionInSidebarRef.current = false;
    setSelectionOrb((prev) => ({ ...prev, visible: false, linked: false }));
    if (doc.wordSections?.[0]) setSelectedSectionId(doc.wordSections[0].id);
    if (doc.excelSheets?.[0]) setSelectedSheetId(doc.excelSheets[0].id);
    if (doc.pptSlides?.[0]) setSelectedSlideId(doc.pptSlides[0].id);
    setSelectedCell(null);
    if (isNewSession) {
      const initMsgs: ChatMessage[] = [
        {
          id: `session-${Date.now()}`,
          role: 'assistant',
          text: `已載入「${doc.title}」。可直接與我討論整份文件的優化方向，或點一下指定區域鎖定改稿。`,
          timestamp: '剛剛',
        },
      ];
      const newConvId = `conv-${Date.now()}`;
      const newConv: ProjectAssistantConversation = {
        id: newConvId,
        title: '新對話',
        docId: doc.id,
        docType: doc.docType,
        projectCode: doc.projectCode,
        fileName: doc.title,
        updatedAt: new Date().toISOString(),
        messages: initMsgs,
      };
      setConversations((prev) => [newConv, ...prev]);
      setActiveConversationId(newConvId);
      setMessages(initMsgs);
    } else {
      const existing = conversations.find((c) => c.docId === doc.id);
      if (existing && existing.id !== activeConversationId) {
        setActiveConversationId(existing.id);
        setMessages(
          existing.messages.length > 0 ? existing.messages : [defaultWelcomeMessage]
        );
      }
    }
  }

  function findMatchingProjectAndDriveItem(fileName: string): {
    projectCode: string;
    projectName: string;
    projectId: string;
    driveItem?: HistoricalDriveItem;
  } {
    const clean = fileName.trim().toLowerCase();
    for (const g of groups) {
      for (const p of g.projects) {
        const stack: HistoricalDriveItem[] = [...(p.files ?? [])];
        while (stack.length > 0) {
          const it = stack.shift()!;
          if (it.name.trim().toLowerCase() === clean) {
            return {
              projectCode: p.code,
              projectName: p.name,
              projectId: p.id,
              driveItem: it,
            };
          }
          if (it.children) stack.push(...it.children);
        }
      }
    }

    for (const g of groups) {
      for (const p of g.projects) {
        const keywords = [p.code, p.name.slice(0, 4)].filter((k) => k.length >= 2);
        if (keywords.some((k) => clean.includes(k.toLowerCase()))) {
          return {
            projectCode: p.code,
            projectName: p.name,
            projectId: p.id,
          };
        }
      }
    }

    if (fileName.includes('州巧')) {
      return {
        projectCode: 'TD-2024',
        projectName: '州巧移動代步服務生態系創新優化計畫',
        projectId: '2024-zhouqiao',
        driveItem: {
          id: '1-b6tU7mBHC0VVAf9ROWz4n-JCYp-ynF87lVecnmQv4U',
          name: fileName,
          kind: 'document',
          driveUrl:
            'https://docs.google.com/document/d/1-b6tU7mBHC0VVAf9ROWz4n-JCYp-ynF87lVecnmQv4U/edit',
        },
      };
    }

    const prefix = fileName
      .replace(/\.(docx?|xlsx?|pptx?|csv|txt)$/i, '')
      .split(/[_\-]/)[0]
      ?.trim();
    if (prefix && prefix.length >= 2) {
      return {
        projectCode: 'PROJ-DOC',
        projectName: prefix,
        projectId: `proj-${Date.now()}`,
      };
    }

    const firstProj = groups[0]?.projects[0];
    return {
      projectCode: firstProj?.code ?? 'T3-2026',
      projectName: firstProj?.name ?? 'T3 桃園機場第三航廈自駕運輸系統',
      projectId: firstProj?.id ?? '2026-t3-projects',
    };
  }

  async function handleDroppedOrSelectedFiles(fileList: FileList | null) {
    if (!fileList || fileList.length === 0 || uploadingDocState) return;
    const file = fileList[0];

    // If user dropped an image or PDF onto "拖放檔案至此開啟新對話", start a new conversation with that file staged
    const isRefAttachmentOnly =
      file.type.startsWith('image/') ||
      file.type.startsWith('video/') ||
      file.type === 'application/pdf' ||
      /\.(png|jpe?g|gif|webp|svg|pdf|mp4|mov)$/i.test(file.name);

    if (isRefAttachmentOnly) {
      const newId = `conv-${Date.now()}`;
      const newConv: ProjectAssistantConversation = {
        id: newId,
        title: '新對話',
        docId: null,
        docType: 'attachment',
        fileName: file.name,
        updatedAt: new Date().toISOString(),
        messages: [defaultWelcomeMessage],
      };
      setConversations((prev) => [newConv, ...prev]);
      setActiveConversationId(newId);
      setMessages([defaultWelcomeMessage]);
      setActiveDocId(null);
      setStagedRefFiles([]);
      await stageReferenceFiles(fileList);
      window.setTimeout(() => composerTextareaRef.current?.focus(), 60);
      return;
    }

    const docType = inferDocTypeFromFileName(file.name);
    const matchedMeta = findMatchingProjectAndDriveItem(file.name);
    const { projectCode, projectName, projectId, driveItem } = matchedMeta;
    const today = new Date().toISOString().slice(0, 10);
    const id = `upload-${docType}-${Date.now()}`;

    // Stay on the previous screen first and show rotating upload/conversion loading progress
    setUploadingDocState({
      fileName: file.name,
      docType,
      stepLabel: '正在比對雲端檔案索引與快取…',
      progressPercent: 30,
    });

    let extractedText = '';
    if (
      file.type.startsWith('text/') ||
      file.name.endsWith('.txt') ||
      file.name.endsWith('.md') ||
      file.name.endsWith('.csv')
    ) {
      try {
        extractedText = (await file.text()).trim();
      } catch {
        extractedText = '';
      }
    }

    let resolvedDriveId: string | undefined = driveItem?.id;
    let resolvedDriveUrl: string | undefined = driveItem?.driveUrl;
    let resolvedSections:
      | Array<{
          id: string;
          code: string;
          title: string;
          content: string;
          headingId?: string;
          subSections?: Array<{
            id: string;
            code: string;
            title: string;
            content: string;
            headingId?: string;
            level?: 2 | 3;
          }>;
        }>
      | undefined;

    let resolvedPptSlides:
      | Array<{
          id: string;
          slideObjectId: string;
          slideNumber: number;
          title: string;
          subtitle: string;
          bullets: string[];
          speakerNotes: string;
          elements: import('@/lib/projects/project-coauthor-seed').PptSlideElement[];
        }>
      | undefined;

    droppedFilesByDocIdRef.current.set(id, file);

    try {
      // Stage 1: Only run fast-path JSON lookup first if we already matched a historical Drive ID
      if (driveItem?.id) {
        const fastRes = await fetch('/api/projects/coauthor', {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            fileName: file.name,
            docType,
            existingDriveId: driveItem.id,
          }),
        });
        if (fastRes.ok && fastRes.headers.get('content-type')?.includes('application/json')) {
          const fastData = (await fastRes.json()) as {
            driveItemId?: string;
            driveUrl?: string;
            wordSections?: typeof resolvedSections;
            pptSlides?: typeof resolvedPptSlides;
          };
          if (fastData.wordSections && fastData.wordSections.length > 0) {
            resolvedSections = fastData.wordSections;
          }
          if (fastData.pptSlides && fastData.pptSlides.length > 0) {
            resolvedPptSlides = fastData.pptSlides;
          }
          if (fastData.driveItemId) {
            resolvedDriveId = fastData.driveItemId;
            resolvedDriveUrl = fastData.driveUrl ?? resolvedDriveUrl;
          }
        }
      }

      // Stage 2: Stream binary File via FormData to parse local chapters (<20ms) and upload/convert to Google Docs / Slides
      const needsUploadOrParse =
        !resolvedDriveId ||
        (docType === 'word' && !resolvedSections) ||
        (docType === 'ppt' && !resolvedPptSlides);
      if (needsUploadOrParse && file.size > 0) {
        setUploadingDocState({
          fileName: file.name,
          docType,
          stepLabel:
            docType === 'ppt'
              ? '正在轉換為 Google 簡報原生互動編輯格式並解析各頁區塊…'
              : '正在解析文件章節並轉換為 Google Docs 原生編輯格式…',
          progressPercent: 68,
        });
        const form = new FormData();
        form.append('file', file);
        form.append('fileName', file.name);
        form.append('docType', docType);
        if (resolvedDriveId) form.append('existingDriveId', resolvedDriveId);

        const upRes = await fetch('/api/projects/coauthor', {
          method: 'PUT',
          body: form,
        });
        if (upRes.ok && upRes.headers.get('content-type')?.includes('application/json')) {
          const upData = (await upRes.json()) as {
            driveItemId?: string;
            driveUrl?: string;
            wordSections?: typeof resolvedSections;
            pptSlides?: typeof resolvedPptSlides;
          };
          if (upData.wordSections && upData.wordSections.length > 0) {
            resolvedSections = upData.wordSections;
          }
          if (upData.pptSlides && upData.pptSlides.length > 0) {
            resolvedPptSlides = upData.pptSlides;
          }
          if (upData.driveItemId) {
            resolvedDriveId = upData.driveItemId;
            resolvedDriveUrl = upData.driveUrl ?? resolvedDriveUrl;
          }
        }
      }

      setUploadingDocState({
        fileName: file.name,
        docType,
        stepLabel: '已完成章節解析，正在開啟編輯視窗…',
        progressPercent: 95,
      });
    } catch {
      // ignore network error and open with best available metadata
    }

    let newDoc: CoAuthorDocument;
    if (docType === 'excel') {
      const parsedRows =
        extractedText && file.name.endsWith('.csv')
          ? extractedText
              .split(/\r?\n/)
              .slice(0, 30)
              .map((line) => line.split(',').map((c) => c.trim()))
          : [
              ['01', `${file.name} 項目一`, '系統工程組', today, '50%', ''],
              ['02', `${file.name} 項目二`, '自駕研發組', today, '20%', ''],
            ];
      newDoc = {
        id,
        projectId,
        projectCode,
        projectName,
        title: file.name,
        docType: 'excel',
        driveItemId: resolvedDriveId,
        driveUrl: resolvedDriveUrl,
        updatedAt: today,
        excelSheets: [
          {
            id: 'sheet-1',
            name: '1_工作表',
            columns: ['項次', '工作項目', '負責單位', '日期', '進度', '備註'],
            rows: parsedRows,
          },
        ],
      };
    } else if (docType === 'ppt') {
      const initialSlides =
        resolvedPptSlides && resolvedPptSlides.length > 0
          ? resolvedPptSlides.map((sl) => ({
              id: sl.id,
              slideObjectId: sl.slideObjectId,
              slideNumber: sl.slideNumber,
              title: sl.title,
              subtitle: sl.subtitle,
              bullets: sl.bullets,
              speakerNotes: sl.speakerNotes,
              layout: 'title_content' as const,
              images: [],
              elements: sl.elements,
            }))
          : [
              {
                id: 'slide-1',
                slideNumber: 1,
                title: file.name.replace(/\.(pptx|ppt)$/i, ''),
                subtitle: `${projectCode} 專案簡報`,
                bullets: [
                  '專案階段目標與範圍',
                  '系統技術規格與架構說明',
                  '場域測試進度與後續規劃',
                ],
                speakerNotes: '',
                layout: 'title_content' as const,
                images: [],
              },
            ];
      newDoc = {
        id,
        projectId,
        projectCode,
        projectName,
        title: file.name,
        docType: 'ppt',
        driveItemId: resolvedDriveId,
        driveUrl: resolvedDriveUrl,
        updatedAt: today,
        pptSlides: initialSlides,
      };
    } else {
      const initialWordSections =
        resolvedSections && resolvedSections.length > 0
          ? resolvedSections.map((s) => ({ ...s, images: [] }))
          : [
              {
                id: 'sec-1',
                code: '1.0',
                title: file.name.replace(/\.(docx?|txt|md)$/i, ''),
                content:
                  extractedText ||
                  `本文件為《${file.name}》，定義專案計畫架構與技術規範。`,
                images: [],
              },
            ];
      newDoc = {
        id,
        projectId,
        projectCode,
        projectName,
        title: file.name,
        docType: 'word',
        driveItemId: resolvedDriveId,
        driveUrl: resolvedDriveUrl,
        updatedAt: today,
        wordSections: initialWordSections,
      };
    }

    resolvedDocIdsRef.current.add(id);
    setDocuments((prev) => [newDoc, ...prev]);
    setUploadingDocState(null);

    const initMsgs: ChatMessage[] = [
      {
        id: `session-${Date.now()}`,
        role: 'assistant',
        text: `已載入檔案「${newDoc.title}」並開啟新對話。您可以直接在此對話輸入問題或改稿指令（對話標題將根據您的對話內容自動命名），或點擊上方「開啟並排編輯畫布」進入檔案編輯模式。`,
        timestamp: '剛剛',
      },
    ];
    const newConvId = `conv-${Date.now()}`;
    const newConv: ProjectAssistantConversation = {
      id: newConvId,
      title: '新對話',
      docId: newDoc.id,
      docType: newDoc.docType,
      projectCode: newDoc.projectCode,
      fileName: newDoc.title,
      updatedAt: new Date().toISOString(),
      messages: initMsgs,
    };
    setConversations((prev) => [newConv, ...prev]);
    setActiveConversationId(newConvId);
    setMessages(initMsgs);
    setActiveDocId(null);
    window.setTimeout(() => composerTextareaRef.current?.focus(), 60);
  }

  function createNewBlankDocument(docType: CoAuthorDocType) {
    const firstProj = groups[0]?.projects[0];
    const projectCode = firstProj?.code ?? 'T3-2026';
    const projectName = firstProj?.name ?? 'T3 桃園機場第三航廈自駕運輸系統';
    const projectId = firstProj?.id ?? '2026-t3-projects';
    const id = `new-${docType}-${Date.now()}`;
    const today = new Date().toISOString().slice(0, 10);

    const newDoc: CoAuthorDocument =
      docType === 'word'
        ? {
            id,
            projectId,
            projectCode,
            projectName,
            title: `新建專案技術規範文件_${today}.docx`,
            docType: 'word',
            updatedAt: today,
            wordSections: [
              {
                id: 'sec-1',
                code: '1.0',
                title: '專案背景與系統設計目標',
                content: '',
                images: [],
              },
              {
                id: 'sec-2',
                code: '2.0',
                title: '核心技術規格與驗證標準',
                content: '',
                images: [],
              },
            ],
          }
        : docType === 'excel'
        ? {
            id,
            projectId,
            projectCode,
            projectName,
            title: `新建專案時程與WBS查核表_${today}.xlsx`,
            docType: 'excel',
            updatedAt: today,
            excelSheets: [
              {
                id: 'sheet-1',
                name: '1_專案WBS與查核點',
                columns: ['WBS 編號', '工作項目 / 交付物', '負責單位', '預計開始', '預計完成', '完成率', '備註說明'],
                rows: [
                  ['WBS-1.1', '系統需求規範與介面定義書 (ICD)', '系統工程組', today, '2026-05-30', '50%', '初版撰寫中'],
                  ['WBS-1.2', '車載感知與控制模組整合測試', '自駕研發 R&D', '2026-05-15', '2026-06-30', '20%', '排程規劃中'],
                ],
              },
            ],
          }
        : {
            id,
            projectId,
            projectCode,
            projectName,
            title: `新建專案進度與技術簡報_${today}.pptx`,
            docType: 'ppt',
            updatedAt: today,
            pptSlides: [
              {
                id: 'slide-1',
                slideNumber: 1,
                title: `${projectName} — 專案進度與技術架構簡報`,
                subtitle: 'Turing Drive 專案團隊報告',
                bullets: [
                  '本階段關鍵里程碑達成狀況與交付物清單',
                  '車載自駕系統與行控中心 (OCC) 整合測試成果',
                  '後續場域驗證時程與跨單位配合事項',
                ],
                speakerNotes: '',
                layout: 'visual_split',
                images: [],
              },
            ],
          };

    setDocuments((prev) => [newDoc, ...prev]);
    openDocumentInWorkbench(newDoc, true);
  }

  /**
   * Animates character-by-character live AI writing directly into the active document canvas.
   * When `targetSnippetToReplace` is provided (user selected a specific paragraph inside a larger section),
   * only that paragraph is replaced in-place inside `sec.content`, preserving all surrounding paragraphs.
   */
  function animateWordSectionStream(
    docId: string,
    targetSectionId: string,
    sectionTitle: string,
    fullText: string,
    mode: 'replace' | 'append' | 'add_section',
    newSectionCode?: string,
    targetSnippetToReplace?: string
  ) {
    if (streamIntervalRef.current) clearInterval(streamIntervalRef.current);

    let targetId = targetSectionId;
    if (mode === 'add_section') {
      const createdId = `sec-${Date.now()}`;
      targetId = createdId;
      setDocuments((prev) =>
        prev.map((d) => {
          if (d.id !== docId) return d;
          const nextNum = (d.wordSections?.length ?? 0) + 1;
          const code = newSectionCode ?? `${nextNum}.0`;
          const cleanTitle = sectionTitle.replace(new RegExp(`^${code}\\s+`), '').trim();
          return {
            ...d,
            wordSections: [
              ...(d.wordSections ?? []),
              {
                id: createdId,
                code,
                title: cleanTitle,
                content: '',
                images: [],
              },
            ],
          };
        })
      );
      setSelectedSectionId(createdId);
    }

    const activeTargetDoc = documents.find((d) => d.id === docId);
    const activeTargetSec = (activeTargetDoc?.wordSections ?? []).find((s) => s.id === targetId);
    const baseSectionContent = activeTargetSec?.content ?? '';
    const trimmedSnippet = targetSnippetToReplace?.trim() ?? '';
    const firstSnippetLine =
      trimmedSnippet
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find((l) => l.length >= 8) ?? '';
    const exactReplaceTarget =
      trimmedSnippet.length > 0 && baseSectionContent.includes(trimmedSnippet)
        ? trimmedSnippet
        : firstSnippetLine.length >= 8 && baseSectionContent.includes(firstSnippetLine)
        ? firstSnippetLine
        : '';
    const canReplaceSubstringInPlace =
      mode === 'replace' &&
      exactReplaceTarget.length > 0 &&
      exactReplaceTarget !== baseSectionContent.trim();

    setStreamingSectionId(targetId);
    let cursor = 0;
    const step = Math.max(4, Math.ceil(fullText.length / 42));

    streamIntervalRef.current = setInterval(() => {
      cursor = Math.min(fullText.length, cursor + step);
      const partial = fullText.slice(0, cursor);

      setDocuments((prev) =>
        prev.map((d) => {
          if (d.id !== docId) return d;
          return {
            ...d,
            wordSections: (d.wordSections ?? []).map((sec) => {
              if (sec.id !== targetId) return sec;
              const isSubParagraphTitle =
                canReplaceSubstringInPlace ||
                trimmedSnippet.length > 0 ||
                (sectionTitle || '').includes('·');
              const cleanTitle = isSubParagraphTitle
                ? sec.title
                : (sectionTitle || sec.title)
                    .replace(new RegExp(`^${sec.code}\\s+`), '')
                    .trim();
              // Never wipe out the entire section content when the user only targeted a single snippet!
              const nextContent = canReplaceSubstringInPlace
                ? baseSectionContent.replace(exactReplaceTarget, partial)
                : mode === 'append' && baseSectionContent
                ? `${baseSectionContent}\n\n${partial}`
                : trimmedSnippet.length > 0 && baseSectionContent.length > trimmedSnippet.length * 1.5
                ? baseSectionContent
                : partial;
              return {
                ...sec,
                title: cleanTitle || sec.title,
                content: nextContent,
              };
            }),
          };
        })
      );

      if (cursor >= fullText.length) {
        if (streamIntervalRef.current) clearInterval(streamIntervalRef.current);
        streamIntervalRef.current = null;
        setStreamingSectionId(null);
        isProcessingPromptRef.current = false;
        setIsAiWriting(false);
        setAiWritingTargetLabel(null);
      }
    }, 32);
  }

  function animatePptSlideStream(
    docId: string,
    targetSlideId: string,
    slideTitle: string,
    slideSubtitle: string,
    bullets: string[],
    speakerNotes: string,
    mode: 'replace_slide' | 'add_slide'
  ) {
    if (streamIntervalRef.current) clearInterval(streamIntervalRef.current);

    let targetId = targetSlideId;
    if (mode === 'add_slide') {
      const createdId = `slide-${Date.now()}`;
      targetId = createdId;
      setDocuments((prev) =>
        prev.map((d) => {
          if (d.id !== docId) return d;
          const nextNum = (d.pptSlides?.length ?? 0) + 1;
          return {
            ...d,
            pptSlides: [
              ...(d.pptSlides ?? []),
              {
                id: createdId,
                slideNumber: nextNum,
                title: slideTitle,
                subtitle: slideSubtitle,
                bullets: [''],
                speakerNotes: '',
                layout: 'title_content',
                images: [],
              },
            ],
          };
        })
      );
      setSelectedSlideId(createdId);
    }

    setStreamingSectionId(targetId);
    const joinedBullets = bullets.join('\n');
    let cursor = 0;
    const step = Math.max(4, Math.ceil(joinedBullets.length / 36));

    streamIntervalRef.current = setInterval(() => {
      cursor = Math.min(joinedBullets.length, cursor + step);
      const partialBullets = joinedBullets.slice(0, cursor).split('\n');

      setDocuments((prev) =>
        prev.map((d) => {
          if (d.id !== docId) return d;
          return {
            ...d,
            pptSlides: (d.pptSlides ?? []).map((sl) =>
              sl.id === targetId
                ? {
                    ...sl,
                    title: slideTitle || sl.title,
                    subtitle: slideSubtitle || sl.subtitle,
                    bullets: partialBullets,
                    speakerNotes: cursor >= joinedBullets.length ? speakerNotes : sl.speakerNotes,
                  }
                : sl
            ),
          };
        })
      );

      if (cursor >= joinedBullets.length) {
        if (streamIntervalRef.current) clearInterval(streamIntervalRef.current);
        streamIntervalRef.current = null;
        setStreamingSectionId(null);
        isProcessingPromptRef.current = false;
        setIsAiWriting(false);
        setAiWritingTargetLabel(null);
      }
    }, 32);
  }

  function startSpriteResize(e: React.MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startW = spriteWidth;
    setIsResizingSprite(true);

    function onMouseMove(ev: MouseEvent) {
      const delta = startX - ev.clientX;
      const maxAllowed = Math.min(760, Math.floor(window.innerWidth * 0.58));
      const next = Math.min(maxAllowed, Math.max(260, startW + delta));
      setSpriteWidth(next);
    }

    function onMouseUp() {
      setIsResizingSprite(false);
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    }

    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
  }

  function startSpriteHeightResize(e: React.MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    const startY = e.clientY;
    const startH = spriteFloatingHeight;
    setIsResizingSprite(true);

    function onMouseMove(ev: MouseEvent) {
      const delta = ev.clientY - startY;
      const maxAllowed = Math.min(780, Math.floor(window.innerHeight * 0.82));
      const next = Math.min(maxAllowed, Math.max(220, startH + delta));
      setSpriteFloatingHeight(next);
    }

    function onMouseUp() {
      setIsResizingSprite(false);
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    }

    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
  }

  async function stageReferenceFiles(fileList: FileList | File[] | null) {
    if (!fileList || fileList.length === 0) return;
    const incoming: StagedRefAttachment[] = [];

    for (const file of Array.from(fileList)) {
      const kindLabel = describeReferenceKind(file);
      const lower = file.name.toLowerCase();
      let extractedText: string | undefined;
      let base64Data: string | undefined;

      if (
        file.type.startsWith('text/') ||
        /\.(txt|md|csv|json|xml|log|tsv|html)$/i.test(lower)
      ) {
        try {
          extractedText = (await file.text()).trim().slice(0, 6000);
        } catch {
          extractedText = undefined;
        }
      } else if (
        file.size <= 20 * 1024 * 1024 &&
        (file.type.startsWith('image/') ||
          file.type.startsWith('video/') ||
          file.type === 'application/pdf')
      ) {
        try {
          const buf = await file.arrayBuffer();
          const bytes = new Uint8Array(buf);
          let binary = '';
          const chunkSize = 0x8000;
          for (let i = 0; i < bytes.length; i += chunkSize) {
            binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
          }
          base64Data = btoa(binary);
        } catch {
          base64Data = undefined;
        }
      }

      incoming.push({
        id: `ref-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: file.name,
        mimeType: file.type || 'application/octet-stream',
        sizeBytes: file.size,
        kindLabel,
        extractedText,
        base64Data,
      });
    }

    setStagedRefFiles((prev) => [...prev, ...incoming]);
    setSpriteMinimized(false);
  }

  async function handleSendPrompt(customPrompt?: string) {
    const rawText = (customPrompt ?? composerInput).trim();
    const attachedRefs = customPrompt ? [] : stagedRefFiles;
    if (!rawText && attachedRefs.length === 0) return;

    const text =
      rawText ||
      `已提供參考資料（${attachedRefs.map((f) => f.name).join('、')}），請分析來源內容大綱並協助更新此區域。`;

    if (!customPrompt) {
      setComposerInput('');
      setStagedRefFiles([]);
      setEditingUserMsgId(null);
    }

    const isExplicitWholeDeckPrompt =
      activeDoc?.docType === 'ppt' &&
      /(整份簡報|全部投影片|所有投影片|所有頁面|全部頁面|每一頁|全簡報|整份檔案|整個檔案|整體內容|所有字級|全部字級|所有字體|全部字體|所有文字|全部文字|(?:這份|本份)簡報.*(?:所有|全部|都))/u.test(
        text
      );
    const isExplicitGlobalWordPrompt =
      activeDoc?.docType === 'word' &&
      !/(這段|這個段落|此段落|這一句|這個句子)/u.test(text) &&
      /(整份檔案|整份文件|整個檔案|整份計畫書|整份計劃書|整篇文件|整篇檔案|整篇計畫|全部的文件|全部章節|所有章節|全文|整份報告|整份規範|整體內容|全文件|(?:這份|本份)(?:檔案|文件|計畫書|計劃書).*(?:所有|全部|都|目錄|標號|編號|格式|排版)|目錄|目次|圖片標號|圖片編號|圖片名稱|圖號|圖表標號|圖表編號|圖目錄|段落格式|全篇排版|整體排版|章節編號|重新編號|頁碼|頁首|頁尾|統一字體|統一字級|統一行距)/u.test(
        text
      );
    const isGlobalPromptOverride = Boolean(
      isExplicitWholeDeckPrompt || isExplicitGlobalWordPrompt
    );

    const effectiveInitialScope: 'whole_doc' | 'target_region' = isGlobalPromptOverride
      ? 'whole_doc'
      : activeDoc?.docType === 'ppt'
      ? 'target_region'
      : scopeMode;

    const queuedItem: QueuedPromptItem = {
      id: `q-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      text,
      timestamp: new Date().toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit' }),
      attachedRefs,
      scopeMode: effectiveInitialScope,
      linkedSelectionSnapshot:
        !isGlobalPromptOverride && linkedSelection ? { ...linkedSelection } : null,
      selectedRowIndexSnapshot: selectedCell?.row ?? null,
      selectedSlideNumberSnapshot:
        activeDoc?.docType === 'ppt' ? currentTargetInfo.slideNumber : undefined,
      selectedSlideObjectIdSnapshot:
        activeDoc?.docType === 'ppt' ? currentTargetInfo.slideObjectId : undefined,
      targetIdSnapshot: currentTargetInfo.id,
      targetLabelSnapshot:
        effectiveInitialScope === 'whole_doc'
          ? activeDoc?.title ?? '專案內容'
          : currentTargetInfo.label ?? '指定區域',
    };

    // If AI is currently analyzing/writing, enqueue this prompt so it automatically starts
    // right after the current analysis finishes!
    if (isAiWriting || isProcessingPromptRef.current) {
      setPromptQueue((prev) => [...prev, queuedItem]);
      setSpriteMinimized(false);
      return;
    }

    isProcessingPromptRef.current = true;
    await executeQueuedPromptItem(queuedItem);
  }

  async function executeQueuedPromptItem(item: QueuedPromptItem) {
    isProcessingPromptRef.current = true;
    const { text, attachedRefs } = item;

    // If visual selection resolution is currently in flight (user clicked the orb and immediately submitted),
    // wait up to 2.2s so the exact highlighted text is guaranteed to be resolved before sending to Vertex AI
    if (
      item.scopeMode === 'target_region' &&
      inFlightVisualSelectionRef.current &&
      Date.now() - inFlightVisualSelectionRef.current.startedAt < 4500
    ) {
      await Promise.race([
        inFlightVisualSelectionRef.current.promise,
        new Promise((r) => setTimeout(r, 2200)),
      ]);
    }

    const isGlobalTurnPrompt =
      (activeDoc?.docType === 'ppt' &&
        /(整份簡報|全部投影片|所有投影片|所有頁面|全部頁面|每一頁|全簡報|整份檔案|整個檔案|整體內容|所有字級|全部字級|所有字體|全部字體|所有文字|全部文字|(?:這份|本份)簡報.*(?:所有|全部|都))/u.test(
          text
        )) ||
      (activeDoc?.docType === 'word' &&
        !/(這段|這個段落|此段落|這一句|這個句子)/u.test(text) &&
        /(整份檔案|整份文件|整個檔案|整份計畫書|整份計劃書|整篇文件|整篇檔案|整篇計畫|全部的文件|全部章節|所有章節|全文|整份報告|整份規範|整體內容|全文件|(?:這份|本份)(?:檔案|文件|計畫書|計劃書).*(?:所有|全部|都|目錄|標號|編號|格式|排版)|目錄|目次|圖片標號|圖片編號|圖片名稱|圖號|圖表標號|圖表編號|圖目錄|段落格式|全篇排版|整體排版|章節編號|重新編號|頁碼|頁首|頁尾|統一字體|統一字級|統一行距)/u.test(
          text
        ));

    const currentLinked = latestLinkedSelectionRef.current ?? linkedSelection;
    // When the user issues an explicit global / whole-document request, accept the global scope
    // rather than restricting to a previously clicked blue-orb selection!
    const effectiveLinked = isGlobalTurnPrompt
      ? null
      : item.linkedSelectionSnapshot &&
        currentLinked &&
        (item.linkedSelectionSnapshot.label === currentLinked.label ||
          item.linkedSelectionSnapshot.sectionId === currentLinked.sectionId)
      ? currentLinked
      : item.linkedSelectionSnapshot ?? currentLinked;

    const effectiveScopeMode = isGlobalTurnPrompt
      ? 'whole_doc'
      : effectiveLinked
      ? 'target_region'
      : item.scopeMode;

    const userMsg: ChatMessage = {
      id: `u-${Date.now()}`,
      role: 'user',
      text,
      timestamp: new Date().toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit' }),
      attachments:
        attachedRefs.length > 0
          ? attachedRefs.map((f) => ({
              name: f.name,
              kindLabel: f.kindLabel,
              previewDataUrl:
                f.mimeType.startsWith('image/') && f.base64Data
                  ? `data:${f.mimeType};base64,${f.base64Data}`
                  : undefined,
            }))
          : undefined,
      linkedSnippet: effectiveLinked
        ? {
            label: effectiveLinked.label,
            text:
              effectiveLinked.snippetText ||
              `【游標插入位置】位於「${
                (effectiveLinked.cursorAnchorAfter || effectiveLinked.cursorAnchorBefore || '')
                  .split(/\r?\n/)[0]
                  ?.slice(0, 36) || effectiveLinked.label
              }」處`,
          }
        : undefined,
    };

    if (attachedRefs.length > 0) {
      userMsgRefFilesMapRef.current.set(userMsg.id, attachedRefs);
    }

    const contextDoc = activeDoc ?? boundConversationDoc;

    setMessages((prev) => [...prev, userMsg]);
    setConversations((prev) =>
      prev.map((c) => {
        if (c.id !== activeConversationId) return c;
        const nextFile = c.fileName || attachedRefs[0]?.name || contextDoc?.title;
        const nextDocType =
          c.docType ||
          contextDoc?.docType ||
          (attachedRefs.length > 0 ? 'attachment' : undefined);
        const provisionalTitle =
          !c.manualTitle && (!c.hasAiTitle || c.title === '新對話')
            ? deriveConversationTitleFromTurn({
                userText: text,
                fileName: nextFile,
              })
            : c.title;
        return {
          ...c,
          title: provisionalTitle,
          fileName: nextFile,
          docType: nextDocType,
          updatedAt: new Date().toISOString(),
        };
      })
    );
    setIsAiWriting(true);
    setSpriteMinimized(false);
    setAiWritingTargetLabel(
      effectiveLinked?.label ??
        item.targetLabelSnapshot ??
        (effectiveScopeMode === 'whole_doc'
          ? contextDoc?.title ?? '專案內容'
          : currentTargetInfo.label ?? '指定區域')
    );

    const effectiveTargetId =
      effectiveLinked?.sectionId ?? item.targetIdSnapshot ?? currentTargetInfo.id;
    const effectiveTargetLabel =
      effectiveLinked?.label ?? item.targetLabelSnapshot ?? currentTargetInfo.label;
    const effectiveTargetContent =
      effectiveLinked?.fullContextText ||
      effectiveLinked?.snippetText ||
      currentTargetInfo.content;

    const activePptSlide =
      contextDoc?.docType === 'ppt'
        ? contextDoc.pptSlides?.find((s) => s.id === effectiveTargetId) ??
          contextDoc.pptSlides?.find((s) => s.id === selectedSlideId) ??
          contextDoc.pptSlides?.[0]
        : undefined;
    const effectiveSlideNumber =
      item.selectedSlideNumberSnapshot ?? activePptSlide?.slideNumber;
    const effectiveSlideObjectId =
      effectiveLinked?.slideObjectId ??
      item.selectedSlideObjectIdSnapshot ??
      activePptSlide?.slideObjectId;
    const effectiveElementIds = effectiveLinked?.targetElementIds;

    try {
      const res = await fetch('/api/projects/coauthor', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          prompt: text,
          scopeMode: effectiveScopeMode,
          history: messages.slice(-6).map((m) => ({ role: m.role, text: m.text })),
          referenceFiles:
            attachedRefs.length > 0
              ? attachedRefs.map((f) => ({
                  name: f.name,
                  mimeType: f.mimeType,
                  sizeBytes: f.sizeBytes,
                  kindLabel: f.kindLabel,
                  extractedText: f.extractedText,
                  base64Data: f.base64Data,
                }))
              : undefined,
          activeDoc: contextDoc
            ? {
                id: contextDoc.id,
                title: contextDoc.title,
                docType: contextDoc.docType,
                driveItemId: contextDoc.driveItemId,
                projectCode: contextDoc.projectCode,
                projectName: contextDoc.projectName,
                selectedTargetId: effectiveTargetId,
                selectedTargetLabel: effectiveTargetLabel,
                selectedRowIndex: item.selectedRowIndexSnapshot ?? selectedCell?.row ?? null,
                selectedSlideNumber: effectiveSlideNumber,
                selectedSlideObjectId: effectiveSlideObjectId,
                selectedElementIds: effectiveElementIds,
                currentTargetContent: effectiveTargetContent,
                linkedSnippetText: effectiveLinked?.snippetText,
                rawSelectedSnippetText: effectiveLinked?.rawSelectedSnippetText,
                selectionAnchor: effectiveLinked?.anchor,
                userExplicitlyLockedTarget: Boolean(
                  effectiveLinked ||
                    userLockedSectionInSidebarRef.current ||
                    contextDoc.docType === 'ppt'
                ),
                insertMode: effectiveLinked?.insertMode,
                cursorAnchorBefore: effectiveLinked?.cursorAnchorBefore,
                cursorAnchorAfter: effectiveLinked?.cursorAnchorAfter,
                fullOutlineSummary: currentTargetInfo.outline,
                fullDocumentText: currentTargetInfo.fullDocumentText,
              }
            : null,
        }),
      });

      const data = (await res.json()) as CoAuthorResponse;

      let modifiedParagraphText: string | undefined;
      for (const op of data.operations ?? []) {
        if (op.kind === 'write_word_section' && op.content) {
          modifiedParagraphText = stripClientAuxiliaryPhrases(op.content);
          break;
        }
        if (op.kind === 'write_ppt_slide' && op.bullets?.length) {
          modifiedParagraphText = `${op.slideTitle}\n${op.bullets.join('\n')}`.trim();
          break;
        }
        if (op.kind === 'write_excel_rows' && op.rows?.length) {
          modifiedParagraphText = op.rows.map((r) => r.join('\t')).join('\n');
          break;
        }
      }

      let appliedEdit: ChatMessage['editResult'];
      if (modifiedParagraphText && data.writeResult?.status === 'applied') {
        const newAnchor = data.selectionAnchor;
        const afterText = newAnchor
          ? newAnchor.paragraphs.map((p) => p.text).join('\n')
          : modifiedParagraphText;
        const beforeText = effectiveLinked?.anchor
          ? effectiveLinked.anchor.paragraphs.map((p) => p.text).join('\n')
          : effectiveLinked?.snippetText ?? '';
        if (newAnchor && beforeText) {
          appliedEdit = {
            label: effectiveLinked?.label ?? '框選段落',
            before: beforeText,
            after: afterText,
            anchor: newAnchor,
          };
        }
        // Keep the link on the same (now rewritten) paragraph so follow-up instructions target it.
        const current = latestLinkedSelectionRef.current;
        if (current && newAnchor) {
          const next = { ...current, snippetText: afterText, anchor: newAnchor, partial: false, rawSelectedSnippetText: undefined };
          latestLinkedSelectionRef.current = next;
          setLinkedSelection(next);
          lastLinkedRangeRef.current = { startIndex: newAnchor.startIndex, text: afterText };
        }
        docParagraphsRef.current = null;
        if (activeDoc?.driveItemId) void loadDocParagraphs(activeDoc.driveItemId, 0);
        setSelectionOrb((prev) =>
          prev.visible ? { ...prev, snippetText: afterText } : prev
        );
      }

      const targetDoc = activeDoc ?? boundConversationDoc;

      if (data.updatedWordSections && data.updatedWordSections.length > 0 && targetDoc) {
        const freshWordSections = data.updatedWordSections;
        setDocuments((prev) =>
          prev.map((d) =>
            d.id === targetDoc.id
              ? {
                  ...d,
                  wordSections: freshWordSections.map((ws, idx) => ({
                    ...ws,
                    images: d.wordSections?.[idx]?.images ?? [],
                  })),
                }
              : d
          )
        );
        docParagraphsRef.current = null;
        const refreshDocId = data.resolvedNativeDocId ?? targetDoc.driveItemId;
        if (refreshDocId) void loadDocParagraphs(refreshDocId, 0);
      } else if (data.driveFileUpdated && targetDoc?.docType === 'word' && !data.selectionAnchor) {
        docParagraphsRef.current = null;
        const refreshDocId = data.resolvedNativeDocId ?? targetDoc.driveItemId;
        if (refreshDocId) void loadDocParagraphs(refreshDocId, 0);
      }

      if (data.updatedPptSlides && data.updatedPptSlides.length > 0 && targetDoc) {
        const freshSlides = data.updatedPptSlides;
        setDocuments((prev) =>
          prev.map((d) =>
            d.id === targetDoc.id
              ? {
                  ...d,
                  pptSlides: freshSlides.map((sl) => ({
                    id: sl.id,
                    slideObjectId: sl.slideObjectId,
                    slideNumber: sl.slideNumber,
                    title: sl.title,
                    subtitle: sl.subtitle,
                    bullets: sl.bullets,
                    speakerNotes: sl.speakerNotes,
                    layout: 'title_content' as const,
                    images: [],
                    elements: sl.elements,
                  })),
                }
              : d
          )
        );
      }

      if (data.targetSlideObjectId && targetDoc?.docType === 'ppt') {
        setPptSlideHashObjectId(data.targetSlideObjectId);
      }

      if (data.resolvedNativeDocId && targetDoc && targetDoc.driveItemId !== data.resolvedNativeDocId) {
        const nextNativeId = data.resolvedNativeDocId;
        setDocuments((prev) =>
          prev.map((d) =>
            d.id === targetDoc.id
              ? {
                  ...d,
                  driveItemId: nextNativeId,
                  driveUrl:
                    d.docType === 'ppt'
                      ? `https://docs.google.com/presentation/d/${nextNativeId}/edit`
                      : d.docType === 'excel'
                      ? `https://docs.google.com/spreadsheets/d/${nextNativeId}/edit`
                      : `https://docs.google.com/document/d/${nextNativeId}/edit`,
                }
              : d
          )
        );
        if (data.driveFileUpdated && !data.driveLiveStreaming) {
          setIframeReloadSeq((s) => s + 1);
        }
      } else if (data.driveFileUpdated && !data.driveLiveStreaming) {
        setIframeReloadSeq((s) => s + 1);
      } else if (data.needsDriveOAuth && modifiedParagraphText && targetDoc?.driveItemId) {
        pendingDrivePatchRef.current = {
          driveFileId: targetDoc.driveItemId,
          targetSnippet:
            linkedSelection?.snippetText || currentTargetInfo.content || '',
          newContent: modifiedParagraphText,
          sectionTitleHint: currentTargetInfo.label,
        };
        openDriveWriteAuthPopup();
      }

      const displayReply =
        data.writeResult && data.writeResult.status !== 'applied'
          ? modifiedParagraphText
            ? `${data.writeResult.message}\n\n建議內容：\n${modifiedParagraphText}`
            : data.writeResult.message
          : appliedEdit
          ? data.changeSummary?.trim() || `已修改「${appliedEdit.label}」。`
          : modifiedParagraphText && attachedRefs.length === 0
          ? modifiedParagraphText
          : stripClientAuxiliaryPhrases(data.reply || '已完成。');

      const generatedImgs = (data.operations ?? [])
        .filter((op): op is Extract<CoAuthorOperation, { kind: 'generate_image' }> => op.kind === 'generate_image')
        .map((op) => ({
          caption: op.caption.replace(/\*\*/g, ''),
          dataUrl: op.dataUrl,
          insertedInDoc: Boolean(data.driveFileUpdated),
        }));

      const assistantMsg: ChatMessage = {
        id: `a-${Date.now()}`,
        role: 'assistant',
        text: displayReply,
        timestamp: new Date().toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit' }),
        refusedCompanyAdmin: data.refusedCompanyAdmin,
        writeResult: data.writeResult,
        needsDriveAuthButton:
          Boolean(data.needsDriveOAuth) ||
          data.writeResult?.reason === 'no_tokens' ||
          data.writeResult?.reason === 'auth_failed',
        webSearch: data.webSearch,
        graphRetrieval: data.graphRetrieval,
        historicalLocations: data.historicalLocations,
        suggestedOptions: data.suggestedOptions,
        generatedImages: generatedImgs.length > 0 ? generatedImgs : undefined,
        editResult: appliedEdit,
      };
      setMessages((prev) => [...prev, assistantMsg]);
      setConversations((prev) =>
        prev.map((c) => {
          if (c.id !== activeConversationId) return c;
          const nextFile = c.fileName || attachedRefs[0]?.name || contextDoc?.title;
          const refinedTitle = !c.manualTitle
            ? deriveConversationTitleFromTurn({
                userText: text,
                aiReply: displayReply,
                aiTitle: data.conversationTitle,
                changeSummary: data.changeSummary,
                fileName: nextFile,
              })
            : c.title;
          return {
            ...c,
            title: refinedTitle,
            hasAiTitle: true,
            fileName: nextFile,
            updatedAt: new Date().toISOString(),
          };
        })
      );

      let hasStreamAnimation = false;

      for (const op of data.operations ?? []) {
        if (op.kind === 'open_or_create_doc') {
          const match = documents.find((d) => d.docType === op.docType);
          if (match) {
            openDocumentInWorkbench(match);
          } else {
            createNewBlankDocument(op.docType);
          }
        } else if (op.kind === 'write_word_section' && activeDoc) {
          if (data.writeResult?.status !== 'applied') continue;
          hasStreamAnimation = true;
          setScopeMode('target_region');
          const matchedSec = (activeDoc.wordSections ?? []).find(
            (s) =>
              s.id === op.sectionId ||
              s.code === op.sectionId ||
              s.title === op.sectionId ||
              cleanSectionLabel(s.code, s.title) === op.sectionId
          );
          const secId =
            matchedSec?.id ??
            effectiveLinked?.sectionId ??
            selectedSectionId ??
            activeDoc.wordSections?.[0]?.id ??
            'sec-1';
          animateWordSectionStream(
            activeDoc.id,
            secId,
            op.sectionTitle,
            op.content,
            op.mode,
            op.newSectionCode,
            effectiveLinked?.snippetText
          );
        } else if (op.kind === 'write_ppt_slide' && activeDoc) {
          hasStreamAnimation = true;
          setScopeMode('target_region');
          const matchedSlide = (activeDoc.pptSlides ?? []).find(
            (sl) =>
              sl.id === op.slideId ||
              String(sl.slideNumber) === op.slideId ||
              sl.title === op.slideId ||
              `第 ${sl.slideNumber} 頁：${sl.title}` === op.slideId
          );
          const slId =
            matchedSlide?.id ??
            selectedSlideId ??
            activeDoc.pptSlides?.[0]?.id ??
            'slide-1';
          animatePptSlideStream(
            activeDoc.id,
            slId,
            op.slideTitle,
            op.slideSubtitle,
            op.bullets,
            op.speakerNotes,
            op.mode
          );
        } else if (op.kind === 'write_excel_rows' && activeDoc) {
          setScopeMode('target_region');
          const matchedSheet = (activeDoc.excelSheets ?? []).find(
            (sh) =>
              sh.id === op.sheetId ||
              sh.name === op.sheetId ||
              (typeof op.sheetId === 'string' && op.sheetId.startsWith(sh.name))
          );
          const targetSheetId =
            matchedSheet?.id ??
            selectedSheetId ??
            activeDoc.excelSheets?.[0]?.id ??
            'sheet-1';
          if (op.mode === 'add_sheet') {
            const newId = `sheet-${Date.now()}`;
            setDocuments((prev) =>
              prev.map((d) => {
                if (d.id !== activeDoc.id) return d;
                return {
                  ...d,
                  excelSheets: [
                    ...(d.excelSheets ?? []),
                    {
                      id: newId,
                      name: op.newSheetName || `工作表_${(d.excelSheets?.length ?? 0) + 1}`,
                      columns: op.columns ?? ['項次', '項目名稱', '負責單位', '時程', '狀態'],
                      rows: op.rows,
                    },
                  ],
                };
              })
            );
            setSelectedSheetId(newId);
          } else {
            const existingRowCount =
              activeDoc.excelSheets?.find((sh) => sh.id === targetSheetId)?.rows.length ?? 0;
            const targetRowIdx =
              typeof op.rowIndex === 'number'
                ? op.rowIndex
                : selectedCell?.row ?? Math.max(0, existingRowCount - 1);

            setDocuments((prev) =>
              prev.map((d) => {
                if (d.id !== activeDoc.id) return d;
                return {
                  ...d,
                  excelSheets: (d.excelSheets ?? []).map((sh) => {
                    if (sh.id !== targetSheetId) return sh;
                    const normalizedNewRows = op.rows.map((r) =>
                      sh.columns.map((_, colIdx) => r[colIdx] ?? '')
                    );
                    if (op.mode === 'update_selected_row' && normalizedNewRows[0]) {
                      return {
                        ...sh,
                        rows: sh.rows.map((row, rIdx) =>
                          rIdx === targetRowIdx ? normalizedNewRows[0] : row
                        ),
                      };
                    }
                    return {
                      ...sh,
                      rows:
                        op.mode === 'replace_rows'
                          ? normalizedNewRows
                          : [...sh.rows, ...normalizedNewRows],
                    };
                  }),
                };
              })
            );
            setSelectedSheetId(targetSheetId);
            setSelectedCell({
              row:
                op.mode === 'update_selected_row'
                  ? targetRowIdx
                  : op.mode === 'replace_rows'
                  ? 0
                  : existingRowCount,
              col: 0,
            });
          }
        } else if (op.kind === 'generate_image' && activeDoc) {
          setScopeMode('target_region');
          const newImg: DocImageItem = {
            id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            caption: op.caption.replace(/\*\*/g, ''),
            prompt: op.prompt,
            dataUrl: op.dataUrl,
            createdAt: new Date().toISOString().slice(0, 10),
          };
          setDocuments((prev) =>
            prev.map((d) => {
              if (d.id !== activeDoc.id) return d;
              if (d.docType === 'word') {
                const matchedSec = (d.wordSections ?? []).find(
                  (s) =>
                    s.id === op.targetId ||
                    s.code === op.targetId ||
                    s.title === op.targetId ||
                    cleanSectionLabel(s.code, s.title) === op.targetId
                );
                const targetSecId =
                  matchedSec?.id ?? selectedSectionId ?? d.wordSections?.[0]?.id;
                return {
                  ...d,
                  wordSections: (d.wordSections ?? []).map((sec) => {
                    if (sec.id !== targetSecId) return sec;
                    const shouldReplace =
                      op.mode === 'replace' ||
                      (sec.images.length === 1 && sec.images[0].id.startsWith('sec-'));
                    return {
                      ...sec,
                      images: shouldReplace ? [newImg] : [...sec.images, newImg],
                    };
                  }),
                };
              }
              if (d.docType === 'ppt') {
                const matchedSl = (d.pptSlides ?? []).find(
                  (sl) =>
                    sl.id === op.targetId ||
                    String(sl.slideNumber) === op.targetId ||
                    sl.title === op.targetId
                );
                const targetSlId =
                  matchedSl?.id ?? selectedSlideId ?? d.pptSlides?.[0]?.id;
                return {
                  ...d,
                  pptSlides: (d.pptSlides ?? []).map((sl) => {
                    if (sl.id !== targetSlId) return sl;
                    const shouldReplace =
                      op.mode === 'replace' ||
                      (sl.images.length === 1 &&
                        (sl.images[0].id === 'init-slide-img' ||
                          sl.images[0].id.startsWith('slide-')));
                    return {
                      ...sl,
                      layout: 'visual_split',
                      images: shouldReplace ? [newImg] : [...sl.images, newImg],
                    };
                  }),
                };
              }
              return d;
            })
          );
        } else if (op.kind === 'format_word_document' && activeDoc) {
          setScopeMode('target_region');
          setSelectedSectionId('toc-index');
          setDocuments((prev) =>
            prev.map((d) => {
              if (d.id !== activeDoc.id) return d;
              const currentFmt: WordDocumentFormat = {
                ...DEFAULT_WORD_FORMAT,
                ...(d.wordFormat ?? {}),
              };
              const nextFmt: WordDocumentFormat = {
                ...currentFmt,
                ...(op.fontFamily ? { fontFamily: op.fontFamily } : {}),
                ...(typeof op.fontSizePt === 'number' ? { fontSizePt: op.fontSizePt } : {}),
                ...(typeof op.lineSpacing === 'number' ? { lineSpacing: op.lineSpacing } : {}),
                ...(typeof op.paragraphIndentEm === 'number'
                  ? { paragraphIndentEm: op.paragraphIndentEm }
                  : {}),
                ...(typeof op.showTableOfContents === 'boolean'
                  ? { showTableOfContents: op.showTableOfContents }
                  : {}),
                ...(typeof op.showPageNumbers === 'boolean'
                  ? { showPageNumbers: op.showPageNumbers }
                  : {}),
                ...(typeof op.showHeaderFooter === 'boolean'
                  ? { showHeaderFooter: op.showHeaderFooter }
                  : {}),
                ...(typeof op.headerText === 'string' ? { headerText: op.headerText } : {}),
                ...(typeof op.footerText === 'string' ? { footerText: op.footerText } : {}),
                ...(op.pageNumberStyle ? { pageNumberStyle: op.pageNumberStyle } : {}),
              };
              const nextSections = op.renumberSections
                ? (d.wordSections ?? []).map((s, idx) => ({
                    ...s,
                    code: `${idx + 1}.0`,
                  }))
                : d.wordSections;
              return {
                ...d,
                wordFormat: nextFmt,
                wordSections: nextSections,
              };
            })
          );
        }
      }

      if (!hasStreamAnimation) {
        isProcessingPromptRef.current = false;
        setIsAiWriting(false);
        setAiWritingTargetLabel(null);
      }
    } catch {
      isProcessingPromptRef.current = false;
      setIsAiWriting(false);
      setAiWritingTargetLabel(null);
      setMessages((prev) => [
        ...prev,
        {
          id: `err-${Date.now()}`,
          role: 'assistant',
          text: '連線發生異常，請稍後再試一次。',
          timestamp: '剛剛',
        },
      ]);
    }
  }

  // Automatically start the next queued prompt as soon as the current analysis finishes
  useEffect(() => {
    if (isAiWriting || isProcessingPromptRef.current || promptQueue.length === 0) return;
    const nextItem = promptQueue[0];
    if (!nextItem) return;
    isProcessingPromptRef.current = true;
    setPromptQueue((prev) => prev.slice(1));
    void executeQueuedPromptItem(nextItem);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAiWriting, promptQueue]);

  // ============================================================================
  // MODE A: No document open yet -> Clean Project AI Assistant with Drag-and-Drop Sidebar
  // ============================================================================
  if (!activeDoc) {
    return (
      <div className="relative flex h-[calc(100vh-3.5rem)] w-full overflow-hidden bg-slate-50/60">
        {uploadingDocState && (
          <div className="absolute inset-0 z-50 flex items-center justify-center bg-slate-900/35 backdrop-blur-xs">
            <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl">
              <div className="flex items-center gap-3.5">
                <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-td-blue">
                  <span className="h-6 w-6 animate-spin rounded-full border-3 border-td-blue border-t-transparent" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-bold uppercase tracking-wider text-td-blue">
                    正在準備雲端原生編輯環境
                  </p>
                  <p className="mt-0.5 truncate text-sm font-extrabold text-slate-900">
                    {uploadingDocState.fileName}
                  </p>
                </div>
              </div>

              <div className="mt-4">
                <div className="mb-1.5 flex items-center justify-between text-xs font-semibold text-slate-600">
                  <span>{uploadingDocState.stepLabel}</span>
                  <span className="font-mono font-bold text-td-blue">
                    {uploadingDocState.progressPercent}%
                  </span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
                  <div
                    className="h-full rounded-full bg-td-blue transition-all duration-300"
                    style={{ width: `${uploadingDocState.progressPercent}%` }}
                  />
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Left Project Files & Drag-and-Drop Sidebar */}
        <aside
          onDragOver={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setIsDraggingFileOverSidebar(true);
          }}
          onDragLeave={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setIsDraggingFileOverSidebar(false);
          }}
          onDrop={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setIsDraggingFileOverSidebar(false);
            void handleDroppedOrSelectedFiles(e.dataTransfer.files);
          }}
          className={`hidden w-72 shrink-0 flex-col border-r transition lg:flex ${
            isDraggingFileOverSidebar
              ? 'border-td-blue bg-blue-50/60 ring-2 ring-inset ring-td-blue'
              : 'border-slate-200/80 bg-white'
          }`}
        >
          <div className="border-b border-slate-100 p-3.5">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-extrabold text-td-blue-dark">
                專案助手 · 對話清單
              </h2>
              <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-bold text-slate-500">
                {conversations.length} 則對話
              </span>
            </div>

            {/* Direct New Conversation Button */}
            <button
              type="button"
              onClick={handleStartNewConversation}
              className="mt-2.5 flex w-full items-center justify-center gap-1.5 rounded-xl bg-td-blue px-3 py-2.5 text-xs font-bold text-white shadow-xs transition hover:bg-td-blue-dark"
            >
              <span className="text-sm leading-none">＋</span>
              <span>開啟新對話</span>
            </button>

            {/* Drag and Drop Zone to start a new conversation with a dropped file */}
            <input
              ref={fileInputRef}
              type="file"
              accept=".doc,.docx,.xls,.xlsx,.csv,.ppt,.pptx,.pdf,.png,.jpg,.jpeg,.webp,.txt,.md"
              className="hidden"
              onChange={(e) => {
                void handleDroppedOrSelectedFiles(e.target.files);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              disabled={Boolean(uploadingDocState)}
              onClick={() => fileInputRef.current?.click()}
              className={`mt-2 flex w-full flex-col items-center justify-center rounded-xl border border-dashed px-3 py-2 text-center transition ${
                uploadingDocState
                  ? 'border-td-blue bg-blue-50/80 text-td-blue'
                  : isDraggingFileOverSidebar
                  ? 'border-td-blue bg-blue-100/70 text-td-blue'
                  : 'border-slate-300 bg-slate-50/70 text-slate-600 hover:border-td-blue hover:bg-blue-50/30 hover:text-td-blue'
              }`}
            >
              {uploadingDocState ? (
                <div className="flex items-center gap-2 py-0.5">
                  <span className="h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-td-blue border-t-transparent" />
                  <span className="truncate text-xs font-bold">
                    {uploadingDocState.stepLabel}
                  </span>
                </div>
              ) : (
                <>
                  <span className="text-xs font-bold">
                    拖放檔案至此開啟新對話
                  </span>
                  <span className="mt-0.5 text-[10px] text-slate-400">
                    支援 Word / Excel / PPT / PDF / 圖片（或點擊上傳）
                  </span>
                </>
              )}
            </button>

            {/* Compact New Blank Office Doc Buttons */}
            <div className="mt-2 grid grid-cols-3 gap-1.5">
              <button
                type="button"
                onClick={() => createNewBlankDocument('word')}
                className="flex items-center justify-center rounded-lg border border-blue-200 bg-blue-50/60 px-2 py-1.5 text-[11px] font-bold text-blue-700 transition hover:bg-blue-100/80"
              >
                <span>+ 新 Word</span>
              </button>
              <button
                type="button"
                onClick={() => createNewBlankDocument('excel')}
                className="flex items-center justify-center rounded-lg border border-emerald-200 bg-emerald-50/60 px-2 py-1.5 text-[11px] font-bold text-emerald-700 transition hover:bg-emerald-100/80"
              >
                <span>+ 新 Excel</span>
              </button>
              <button
                type="button"
                onClick={() => createNewBlankDocument('ppt')}
                className="flex items-center justify-center rounded-lg border border-amber-200 bg-amber-50/60 px-2 py-1.5 text-[11px] font-bold text-amber-800 transition hover:bg-amber-100/80"
              >
                <span>+ 新 PPT</span>
              </button>
            </div>

            {/* Search Input */}
            <div className="mt-2">
              <input
                type="text"
                value={convSearchQuery}
                onChange={(e) => setConvSearchQuery(e.target.value)}
                placeholder="搜尋對話標題或處理檔案…"
                className="w-full rounded-lg border border-slate-200 bg-slate-50/70 px-2.5 py-1.5 text-xs text-slate-800 placeholder:text-slate-400 focus:border-td-blue focus:bg-white focus:outline-hidden"
              />
            </div>
          </div>

          <div className="flex-1 space-y-2 overflow-y-auto p-3">
            <div className="flex items-center justify-between px-1">
              <p className="text-[11px] font-bold text-slate-400">
                對話清單
              </p>
              <span className="text-[10px] text-slate-400">
                依對話內容自動命名
              </span>
            </div>

            {filteredConversations.map((conv) => {
              const isActive = conv.id === activeConversationId;
              const isRenaming = renamingConvId === conv.id;
              const boundDoc = conv.docId
                ? documents.find((d) => d.id === conv.docId)
                : null;
              const badgeColor =
                conv.docType === 'word'
                  ? 'bg-blue-50 text-blue-700 ring-blue-200'
                  : conv.docType === 'excel'
                  ? 'bg-emerald-50 text-emerald-700 ring-emerald-200'
                  : conv.docType === 'ppt'
                  ? 'bg-amber-50 text-amber-800 ring-amber-200'
                  : conv.docType === 'attachment' || conv.fileName
                  ? 'bg-indigo-50 text-indigo-700 ring-indigo-200'
                  : 'bg-slate-100 text-slate-500 ring-slate-200';
              const badgeLabel =
                conv.docType === 'word'
                  ? 'WORD'
                  : conv.docType === 'excel'
                  ? 'EXCEL'
                  : conv.docType === 'ppt'
                  ? 'PPT'
                  : conv.fileName
                  ? '附件'
                  : '純對話';

              return (
                <div
                  key={conv.id}
                  onClick={() => {
                    if (!isRenaming) handleSelectConversation(conv);
                  }}
                  className={`group relative flex w-full cursor-pointer flex-col gap-1.5 rounded-xl border p-3 text-left transition ${
                    isActive
                      ? 'border-td-blue bg-blue-50/50 shadow-xs ring-1 ring-td-blue/30'
                      : 'border-slate-200/80 bg-white hover:border-td-blue/60 hover:bg-blue-50/20 hover:shadow-2xs'
                  }`}
                >
                  {isRenaming ? (
                    <form
                      onClick={(e) => e.stopPropagation()}
                      onSubmit={(e) => {
                        e.preventDefault();
                        handleRenameConversation(conv.id, renameDraftTitle);
                      }}
                      className="flex items-center gap-1.5"
                    >
                      <input
                        type="text"
                        value={renameDraftTitle}
                        onChange={(e) => setRenameDraftTitle(e.target.value)}
                        autoFocus
                        className="min-w-0 flex-1 rounded-lg border border-td-blue bg-white px-2 py-1 text-xs font-bold text-slate-900 focus:outline-hidden"
                      />
                      <button
                        type="submit"
                        className="shrink-0 rounded-lg bg-td-blue px-2 py-1 text-[11px] font-bold text-white"
                      >
                        儲存
                      </button>
                    </form>
                  ) : (
                    <div className="flex items-start justify-between gap-1.5">
                      <p className="line-clamp-2 flex-1 text-xs font-extrabold text-td-blue-dark group-hover:text-td-blue">
                        {conv.title || '新對話'}
                      </p>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setConvMenuOpenId((prev) =>
                            prev === conv.id ? null : conv.id
                          );
                        }}
                        className="shrink-0 rounded px-1.5 py-0.5 text-xs text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                        title="對話選項"
                      >
                        ⋯
                      </button>
                    </div>
                  )}

                  {/* File being processed indicator */}
                  <div className="flex items-center gap-1.5 rounded-lg bg-slate-50/90 px-2 py-1 ring-1 ring-slate-200/70">
                    <span
                      className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ring-1 ${badgeColor}`}
                    >
                      {badgeLabel}
                    </span>
                    {conv.projectCode && (
                      <span className="shrink-0 font-mono text-[10px] font-semibold text-slate-400">
                        {conv.projectCode}
                      </span>
                    )}
                    <span
                      className="min-w-0 flex-1 truncate text-[11px] font-medium text-slate-600"
                      title={conv.fileName || '尚未綁定特定檔案（可直接對話或拖放檔案）'}
                    >
                      {conv.fileName || '尚未綁定特定檔案'}
                    </span>
                  </div>

                  {/* Bottom row: timestamp + quick open workbench button if bound to a document */}
                  <div className="flex items-center justify-between gap-2 pt-0.5 text-[10px] text-slate-400">
                    <span suppressHydrationWarning>
                      {new Date(conv.updatedAt).toLocaleString('zh-TW', {
                        month: 'numeric',
                        day: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </span>
                    {boundDoc && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleSelectConversation(conv);
                          openDocumentInWorkbench(boundDoc, false);
                        }}
                        className="rounded-md bg-white px-2 py-0.5 text-[10px] font-bold text-td-blue ring-1 ring-td-blue/30 transition hover:bg-td-blue hover:text-white"
                      >
                        開啟檔案畫布 →
                      </button>
                    )}
                  </div>

                  {/* Rename / Delete Popover Menu */}
                  {convMenuOpenId === conv.id && !isRenaming && (
                    <div
                      onClick={(e) => e.stopPropagation()}
                      className="mt-1 flex items-center justify-end gap-3 border-t border-slate-100 pt-1.5 text-[11px]"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setRenameDraftTitle(conv.title);
                          setRenamingConvId(conv.id);
                          setConvMenuOpenId(null);
                        }}
                        className="font-semibold text-slate-600 underline hover:text-td-blue"
                      >
                        重新命名
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteConversation(conv.id)}
                        className="font-semibold text-rose-600 underline hover:text-rose-700"
                      >
                        刪除對話
                      </button>
                    </div>
                  )}
                </div>
              );
            })}

            {onSwitchToHistoryTab && (
              <button
                type="button"
                onClick={onSwitchToHistoryTab}
                className="mt-2 flex w-full items-center justify-center rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-600 transition hover:border-td-blue hover:text-td-blue"
              >
                從「歷史文件」挑選檔案
              </button>
            )}
          </div>
        </aside>

        {/* Center Main AI Project Assistant Chat Area */}
        <div className="flex flex-1 flex-col overflow-hidden">
          {/* Active Conversation Header Bar showing Conversation Title & File being processed */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/80 bg-white px-4 py-2.5 sm:px-8">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <h3 className="truncate text-sm font-extrabold text-td-blue-dark">
                  {activeConversation?.title || '新對話'}
                </h3>
                <span className="shrink-0 rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-500">
                  對話內容自動命名
                </span>
              </div>
              <div className="mt-0.5 flex items-center gap-1.5 text-xs text-slate-500">
                <span className="shrink-0 font-semibold text-slate-400">處理檔案：</span>
                {activeConversation?.fileName ? (
                  <span className="truncate font-semibold text-indigo-700">
                    {activeConversation.fileName}
                  </span>
                ) : (
                  <span className="truncate text-slate-400">
                    尚未綁定特定檔案（可直接提問、貼上圖片或從左側拖放檔案）
                  </span>
                )}
              </div>
            </div>

            {boundConversationDoc && (
              <button
                type="button"
                onClick={() => openDocumentInWorkbench(boundConversationDoc, false)}
                className="shrink-0 rounded-xl bg-td-blue px-3.5 py-1.5 text-xs font-bold text-white shadow-2xs transition hover:bg-td-blue-dark"
              >
                開啟並排編輯畫布（{boundConversationDoc.docType.toUpperCase()}）→
              </button>
            )}
          </div>

          <div className="flex-1 space-y-4 overflow-y-auto px-4 py-6 sm:px-8">
            <div className="mx-auto max-w-4xl space-y-4">
              {/* Chat Conversation Messages */}
              {messages.map((m) => (
                <div
                  key={m.id}
                  className={`flex flex-col ${m.role === 'user' ? 'items-end' : 'items-start'}`}
                >
                  <div
                    className={`max-w-2xl rounded-2xl px-4 py-3 text-sm leading-relaxed shadow-2xs ${
                      m.role === 'user'
                        ? `bg-td-blue text-white ${
                            editingUserMsgId === m.id ? 'ring-2 ring-indigo-300 ring-offset-2' : ''
                          }`
                        : m.refusedCompanyAdmin
                        ? 'border border-amber-300 bg-amber-50/90 text-slate-800'
                        : 'border border-slate-200/90 bg-white text-slate-800'
                    }`}
                  >
                    <div className="mb-1 flex items-center gap-2 text-[11px] opacity-75">
                      <span className="font-bold">
                        {m.role === 'user' ? viewer.name : '專案助手'}
                      </span>
                      <span>{m.timestamp}</span>
                    </div>
                    {m.attachments && m.attachments.length > 0 && (
                      <div className="mb-2 flex flex-wrap gap-2">
                        {m.attachments.map((att, idx) => (
                          <div
                            key={idx}
                            className={`inline-flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs font-medium ${
                              m.role === 'user'
                                ? 'bg-white/15 text-white ring-1 ring-white/25'
                                : 'bg-slate-100 text-slate-700'
                            }`}
                          >
                            {att.previewDataUrl && (
                              <img
                                src={att.previewDataUrl}
                                alt={att.name}
                                className="h-10 w-10 rounded object-cover ring-1 ring-black/10"
                              />
                            )}
                            <span>參考資料：{att.name}</span>
                            <span className="opacity-75">({att.kindLabel})</span>
                          </div>
                        ))}
                      </div>
                    )}
                    {m.role === 'assistant' && m.webSearch && (
                      <div className="mb-2 rounded-lg border border-sky-200/80 bg-sky-50/70 px-2.5 py-1.5 text-xs text-sky-900">
                        <div className="flex flex-wrap items-center gap-1.5 font-semibold text-sky-800">
                          <span>Google 網路即時檢索</span>
                          {m.webSearch.queries.length > 0 && (
                            <span className="truncate font-normal text-sky-700">
                              （搜尋：{m.webSearch.queries.slice(0, 2).join('、')}）
                            </span>
                          )}
                        </div>
                        {m.webSearch.sources.length > 0 && (
                          <div className="mt-1 flex flex-wrap gap-1.5">
                            {m.webSearch.sources.map((src, sIdx) => (
                              <a
                                key={sIdx}
                                href={src.uri}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center rounded bg-white px-2 py-0.5 text-[11px] font-medium text-sky-700 underline-offset-2 ring-1 ring-sky-200 hover:underline"
                              >
                                {src.title}
                              </a>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                    {m.role === 'assistant' && m.graphRetrieval && !m.webSearch && (
                      <div className="mb-2 rounded-lg border border-indigo-100 bg-indigo-50/60 px-2.5 py-1.5 text-[11px] text-indigo-900">
                        <div className="flex flex-wrap items-center gap-1.5 font-semibold">
                          <span>
                            Graphify 知識圖譜檢索（{m.graphRetrieval.totalNodes} 節點 ·{' '}
                            {m.graphRetrieval.totalEdges} 關聯邊）
                          </span>
                          {m.graphRetrieval.autoOptimized && (
                            <span className="rounded bg-emerald-600 px-1.5 py-0.5 text-[10px] font-bold text-white">
                              新檔案已動態優化索引
                            </span>
                          )}
                        </div>
                        {m.graphRetrieval.matchedFileNames.length > 0 && (
                          <div className="mt-0.5 truncate text-[10px] text-indigo-700">
                            引用歷史檔案：{m.graphRetrieval.matchedFileNames.slice(0, 2).join('、')}
                          </div>
                        )}
                      </div>
                    )}
                    <div className="whitespace-pre-wrap">{m.text}</div>
                    {m.role === 'assistant' && m.historicalLocations && m.historicalLocations.length > 0 && (
                      <div className="mt-3 rounded-xl border border-indigo-200/80 bg-indigo-50/60 p-3">
                        <div className="mb-2 flex items-center justify-between gap-2 text-xs font-bold text-indigo-900">
                          <span>歷史文件整理位置（點擊下方按鈕直接導引前往）</span>
                          {onSwitchToHistoryTab && (
                            <button
                              type="button"
                              onClick={onSwitchToHistoryTab}
                              className="rounded-lg bg-white px-2.5 py-1 text-[11px] font-bold text-indigo-700 shadow-2xs ring-1 ring-indigo-200 transition hover:bg-indigo-600 hover:text-white"
                            >
                              切換至「歷史文件」總覽 →
                            </button>
                          )}
                        </div>
                        <div className="space-y-1.5">
                          {m.historicalLocations.map((loc, lIdx) => (
                            <div
                              key={`${loc.projectId}-${loc.fileId ?? lIdx}`}
                              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-indigo-100 bg-white px-3 py-2 text-xs shadow-2xs"
                            >
                              <div className="min-w-0 flex-1">
                                <div className="font-semibold text-slate-800">
                                  {loc.historyPath}
                                </div>
                                {loc.summary && (
                                  <div className="mt-0.5 line-clamp-1 text-[11px] text-slate-500">
                                    {loc.summary}
                                  </div>
                                )}
                              </div>
                              <button
                                type="button"
                                onClick={() => {
                                  if (onNavigateToHistoryLocation) {
                                    onNavigateToHistoryLocation({
                                      projectId: loc.projectId,
                                      year: loc.year,
                                      fileId: loc.fileId,
                                    });
                                  } else {
                                    onSwitchToHistoryTab?.();
                                  }
                                }}
                                className="shrink-0 rounded-lg bg-td-blue px-3 py-1.5 text-xs font-bold text-white shadow-2xs transition hover:bg-td-blue-dark"
                              >
                                {loc.fileId && loc.kind === 'file'
                                  ? '前往歷史文件並預覽 →'
                                  : '前往此歷史專案位置 →'}
                              </button>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                    {m.role === 'assistant' && m.suggestedOptions && m.suggestedOptions.length > 0 && (
                      <div className="mt-3 border-t border-slate-100 pt-2.5">
                        <div className="mb-1.5 text-xs font-semibold text-slate-500">
                          您可以點選以下選項繼續詢問：
                        </div>
                        <div className="flex flex-wrap gap-2">
                          {m.suggestedOptions.map((opt, oIdx) => (
                            <button
                              key={`${m.id}-opt-${oIdx}`}
                              type="button"
                              onClick={() => void handleSendPrompt(opt)}
                              className="rounded-xl border border-indigo-200 bg-indigo-50/70 px-3 py-1.5 text-left text-xs font-semibold text-indigo-800 transition hover:border-indigo-400 hover:bg-indigo-100"
                            >
                              {opt} →
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                    {m.role === 'assistant' && renderAssistantActionBar(m)}
                  </div>
                  {m.role === 'user' && renderUserActionBar(m, 'outside')}
                </div>
              ))}
              {isAiWriting && (
                <div className="flex justify-start">
                  {renderClaudeThinkingBanner(false)}
                </div>
              )}
              <div ref={fullChatEndRef} />
            </div>
          </div>

          {/* Bottom Composer (Aligned with AI 助手 ChatComposer) */}
          <div className="border-t border-td-border bg-white p-3">
            <div className="mx-auto max-w-4xl">
              {editingUserMsgId && (
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-indigo-200 bg-indigo-50/80 px-3 py-1.5 text-xs font-medium text-indigo-900">
                  <span>正在重新編輯先前訊息，修改後送出將重新請專案助手處理</span>
                  <button
                    type="button"
                    onClick={handleCancelEditUserMessage}
                    className="font-semibold text-indigo-700 underline hover:text-rose-600"
                  >
                    取消編輯
                  </button>
                </div>
              )}
              {stagedRefFiles.length > 0 && (
                <div className="mb-2 flex flex-wrap items-center gap-1.5">
                  {stagedRefFiles.map((rf) => (
                    <span
                      key={rf.id}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50/80 px-2.5 py-1 text-xs font-semibold text-indigo-800"
                    >
                      {rf.mimeType.startsWith('image/') && rf.base64Data && (
                        <img
                          src={`data:${rf.mimeType};base64,${rf.base64Data}`}
                          alt={rf.name}
                          className="h-7 w-7 rounded object-cover ring-1 ring-indigo-300/60"
                        />
                      )}
                      <span>參考資料：{rf.name}</span>
                      <span className="text-[10px] text-indigo-500">({rf.kindLabel})</span>
                      <button
                        type="button"
                        onClick={() =>
                          setStagedRefFiles((prev) => prev.filter((item) => item.id !== rf.id))
                        }
                        className="ml-0.5 rounded px-1 text-indigo-400 hover:bg-indigo-100 hover:text-rose-600"
                        title="移除此參考資料"
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              )}
              {promptQueue.length > 0 && (
                <div className="mb-2 space-y-1.5 rounded-xl border border-amber-200/90 bg-amber-50/70 px-3 py-2 text-xs text-slate-700">
                  <div className="flex items-center justify-between font-semibold text-amber-800">
                    <span className="flex items-center gap-1.5">
                      <span className="inline-block h-2 w-2 rounded-full bg-amber-500" />
                      <span>待執行佇列（{promptQueue.length} 筆 · 等待當前分析完成後依序開始）</span>
                    </span>
                  </div>
                  {promptQueue.map((qItem, idx) => (
                    <div
                      key={qItem.id}
                      className="flex items-center justify-between gap-2 rounded-lg bg-white/90 px-2.5 py-1.5 ring-1 ring-amber-200/70"
                    >
                      <div className="min-w-0 flex-1 truncate">
                        <span className="mr-1.5 rounded bg-amber-100 px-1.5 py-0.5 font-mono text-[10px] font-bold text-amber-800">
                          #{idx + 1}
                        </span>
                        <span className="font-medium text-slate-800">{qItem.text}</span>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          setPromptQueue((prev) => prev.filter((item) => item.id !== qItem.id))
                        }
                        className="shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium text-slate-400 hover:bg-slate-100 hover:text-rose-600"
                        title="從佇列移除此筆指令"
                      >
                        移除 ×
                      </button>
                    </div>
                  ))}
                </div>
              )}
              <ChatComposer
                inputRef={composerTextareaRef}
                value={composerInput}
                onChange={setComposerInput}
                onSend={(overrideText) => void handleSendPrompt(overrideText)}
                onFilesSelected={(files) => void stageReferenceFiles(files)}
                disabled={false}
                pending={false}
                sendDisabled={!composerInput.trim() && stagedRefFiles.length === 0}
                sendTitle={
                  isAiWriting
                    ? '當前正在分析中，送出後將排入佇列並於當前任務完成後自動開始'
                    : undefined
                }
                placeholder={
                  isAiWriting
                    ? '正在分析中，您可繼續輸入下一條指令（按 Enter 送出並排入佇列）…'
                    : '輸入訊息，或把檔案拖進來…（按 Enter 傳送）'
                }
                sendLabel={isAiWriting ? '排入佇列' : '傳送'}
                modelLabel={coauthorModelLabel}
                quickPrompts={PROJECT_QUICK_PROMPTS}
              />
            </div>
          </div>
        </div>
      </div>
    );
  }

  // ============================================================================
  // MODE B: Active Co-Authoring Workbench
  // - Full Vertical Height (`h-screen`) with Top Toolbar merged into Left Sidebar's Upper Box
  // - Left Sidebar split into 2 stacked boxes (上格：回到上一頁、檔案名稱、變更儲存位置；下格：當前檔案內容索引)
  // - Center: Interactive Word / Excel / PPT Editor Canvas + Compact AI ChatComposer below
  // - Right: Resizable AI Co-Author Sprite (專案協作小精靈)
  // ============================================================================
  return (
    <div className="relative flex h-screen w-full flex-col overflow-hidden bg-slate-100">
      {/* Cloud Storage Location Picker & New Folder Modal */}
      {showLocationModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-xs"
          onClick={() => setShowLocationModal(false)}
        >
          <div
            className="flex w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="flex items-center justify-between border-b border-slate-100 bg-slate-50/80 px-5 py-3.5">
              <div className="min-w-0 flex-1">
                <h3 className="text-sm font-extrabold text-slate-900">
                  設定雲端硬碟儲存位置
                </h3>
                <p className="mt-0.5 truncate text-xs text-slate-500">
                  檔案：{activeDoc.title}（帳號：{locationAccountEmail || viewer.email}）
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowLocationModal(false)}
                className="ml-2 rounded-lg p-1.5 text-slate-400 hover:bg-slate-200/60 hover:text-slate-700"
                aria-label="關閉"
              >
                ✕
              </button>
            </div>

            {/* Current File Location Banner */}
            <div className="border-b border-slate-100 bg-blue-50/50 px-5 py-2.5 text-xs">
              <div className="flex items-center gap-1.5 font-semibold text-slate-600">
                <span className="shrink-0 text-slate-500">當前檔案位置：</span>
                <div className="flex flex-wrap items-center gap-1 font-bold text-td-blue-dark">
                  {currentFolderPath.map((seg, idx) => (
                    <span key={seg.id + idx} className="inline-flex items-center gap-1">
                      {idx > 0 && <span className="text-slate-400">/</span>}
                      <span>{seg.name}</span>
                    </span>
                  ))}
                </div>
              </div>
            </div>

            {/* Breadcrumb Bar + New Folder Button */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-5 py-2.5">
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1 text-xs">
                {browseFolderPath.map((crumb, idx) => {
                  const isLast = idx === browseFolderPath.length - 1;
                  return (
                    <span key={crumb.id + idx} className="inline-flex items-center gap-1">
                      {idx > 0 && <span className="text-slate-300">›</span>}
                      <button
                        type="button"
                        onClick={() => {
                          const fid = getEffectiveActiveDriveFileId(activeDoc);
                          void fetchDriveLocationData(fid, crumb.id);
                        }}
                        className={`rounded px-1.5 py-0.5 font-bold transition ${
                          isLast
                            ? 'bg-slate-100 text-slate-900'
                            : 'text-td-blue hover:bg-blue-50'
                        }`}
                      >
                        {crumb.name}
                      </button>
                    </span>
                  );
                })}
              </div>

              <button
                type="button"
                onClick={() => {
                  setShowNewFolderInput((v) => !v);
                  setLocationFeedback(null);
                }}
                className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-td-blue/30 bg-blue-50/70 px-2.5 py-1 text-xs font-bold text-td-blue transition hover:bg-blue-100/80"
              >
                <span>＋ 新增資料夾</span>
              </button>
            </div>

            {/* Inline Create New Folder Row */}
            {showNewFolderInput && (
              <div className="flex items-center gap-2 border-b border-indigo-100 bg-indigo-50/40 px-5 py-2.5">
                <input
                  type="text"
                  value={newFolderName}
                  onChange={(e) => setNewFolderName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      // Prevent any implicit form or dialog action on Enter;
                      // Enter is strictly for finishing IME character input.
                      e.stopPropagation();
                    }
                  }}
                  placeholder="輸入新資料夾名稱後，請點擊右側「新建」…"
                  autoFocus
                  className="min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-900 focus:border-td-blue focus:outline-none"
                />
                <button
                  type="button"
                  disabled={!newFolderName.trim() || creatingFolder}
                  onClick={() => void handleCreateDriveFolder()}
                  className="shrink-0 rounded-lg bg-td-blue px-3 py-1.5 text-xs font-bold text-white hover:bg-td-blue-dark disabled:opacity-50"
                >
                  {creatingFolder ? '建立中…' : '新建'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowNewFolderInput(false);
                    setNewFolderName('');
                  }}
                  className="shrink-0 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50"
                >
                  取消
                </button>
              </div>
            )}

            {/* Folder List */}
            <div className="max-h-72 min-h-[210px] overflow-y-auto px-5 py-3">
              {locationLoading ? (
                <div className="flex h-44 flex-col items-center justify-center gap-2 text-xs text-slate-500">
                  <span className="h-5 w-5 animate-spin rounded-full border-2 border-td-blue border-t-transparent" />
                  <span>正在讀取雲端硬碟資料夾…</span>
                </div>
              ) : (
                <div className="space-y-1.5">
                  {/* Option to select current browsed folder directly */}
                  <div
                    onClick={() => setSelectedFolderId(browseFolderId)}
                    className={`flex cursor-pointer items-center justify-between rounded-xl border px-3 py-2 text-xs transition ${
                      selectedFolderId === browseFolderId
                        ? 'border-td-blue bg-blue-50/80 font-bold text-td-blue-dark ring-1 ring-td-blue/30'
                        : 'border-slate-200/80 bg-slate-50/60 text-slate-700 hover:bg-slate-100/70'
                    }`}
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-2">
                      <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center text-[#B45309]">
                        <svg viewBox="0 0 16 16" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="1.6">
                          <path strokeLinecap="round" strokeLinejoin="round" d="M2 4.5A1.5 1.5 0 013.5 3h3l1.5 1.5h4.5A1.5 1.5 0 0114 6v6a1.5 1.5 0 01-1.5 1.5h-9A1.5 1.5 0 012 12V4.5z" />
                        </svg>
                      </span>
                      <span className="truncate">
                        目前所在層級：{browseFolderPath[browseFolderPath.length - 1]?.name || '我的雲端硬碟'}
                      </span>
                    </div>
                    <div className="ml-2 flex shrink-0 items-center gap-1.5">
                      {browseFolderId !== 'root' && (
                        <button
                          type="button"
                          disabled={deletingFolderId === browseFolderId}
                          onClick={(e) => {
                            e.stopPropagation();
                            const curName =
                              browseFolderPath[browseFolderPath.length - 1]?.name || '此資料夾';
                            void handleDeleteDriveFolder(browseFolderId, curName, true);
                          }}
                          className="rounded-md border border-rose-200 bg-rose-50/80 px-2 py-0.5 text-[11px] font-bold text-rose-600 transition hover:bg-rose-100 disabled:opacity-50"
                          title="刪除此雲端資料夾並返回上一層"
                        >
                          {deletingFolderId === browseFolderId ? '刪除中…' : '刪除此資料夾'}
                        </button>
                      )}
                      {selectedFolderId === browseFolderId && (
                        <span className="rounded bg-td-blue px-2 py-0.5 text-[10px] font-bold text-white">
                          已選取此位置
                        </span>
                      )}
                    </div>
                  </div>

                  {childFolders.length === 0 ? (
                    <div className="py-8 text-center text-xs text-slate-400">
                      此資料夾內尚無子資料夾，可直接儲存於此或點擊右上角「＋ 新增資料夾」
                    </div>
                  ) : (
                    childFolders.map((folder) => {
                      const isSelected = selectedFolderId === folder.id;
                      const isCurrentFileFolder = currentFolderId === folder.id;
                      const isDeletingThis = deletingFolderId === folder.id;
                      return (
                        <div
                          key={folder.id}
                          onClick={() => setSelectedFolderId(folder.id)}
                          onDoubleClick={() => {
                            const fid = getEffectiveActiveDriveFileId(activeDoc);
                            void fetchDriveLocationData(fid, folder.id);
                          }}
                          className={`flex cursor-pointer items-center justify-between rounded-xl border px-3 py-2 text-xs transition ${
                            isSelected
                              ? 'border-td-blue bg-blue-50/90 font-bold text-td-blue-dark ring-1 ring-td-blue/30'
                              : 'border-slate-200/80 bg-white text-slate-800 hover:border-slate-300 hover:bg-slate-50'
                          }`}
                        >
                          <div className="flex min-w-0 flex-1 items-center gap-2.5">
                            <svg
                              className="h-4 w-4 shrink-0 text-amber-500"
                              viewBox="0 0 20 20"
                              fill="currentColor"
                            >
                              <path d="M2 6a2 2 0 012-2h4l2 2h6a2 2 0 012 2v6a2 2 0 01-2 2H4a2 2 0 01-2-2V6z" />
                            </svg>
                            <span className="truncate">{folder.name}</span>
                            {isCurrentFileFolder && (
                              <span className="shrink-0 rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-700">
                                目前所在
                              </span>
                            )}
                          </div>

                          <div className="ml-2 flex shrink-0 items-center gap-1.5">
                            <button
                              type="button"
                              disabled={isDeletingThis}
                              onClick={(e) => {
                                e.stopPropagation();
                                void handleDeleteDriveFolder(folder.id, folder.name, false);
                              }}
                              className="rounded-md border border-rose-200 bg-white px-2 py-0.5 text-[11px] font-semibold text-rose-600 transition hover:border-rose-300 hover:bg-rose-50 disabled:opacity-50"
                              title={`刪除資料夾「${folder.name}」`}
                            >
                              {isDeletingThis ? '刪除中…' : '刪除'}
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                const fid = getEffectiveActiveDriveFileId(activeDoc);
                                void fetchDriveLocationData(fid, folder.id);
                              }}
                              className="rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-semibold text-slate-600 hover:border-td-blue hover:text-td-blue"
                            >
                              進入 ›
                            </button>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              )}
            </div>

            {/* Feedback message */}
            {locationFeedback && (
              <div
                className={`mx-5 mb-3 rounded-xl px-3.5 py-2 text-xs font-bold ${
                  locationFeedback.type === 'success'
                    ? 'border border-emerald-200 bg-emerald-50 text-emerald-800'
                    : 'border border-rose-200 bg-rose-50 text-rose-700'
                }`}
              >
                {locationFeedback.message}
              </div>
            )}

            {/* Footer Actions */}
            <div className="flex items-center justify-between border-t border-slate-100 bg-slate-50 px-5 py-3">
              <div className="truncate text-xs text-slate-600">
                將儲存至：
                <span className="ml-1 font-bold text-slate-900">
                  {selectedFolderId === browseFolderId
                    ? browseFolderPath[browseFolderPath.length - 1]?.name || '我的雲端硬碟'
                    : childFolders.find((f) => f.id === selectedFolderId)?.name || '選取的資料夾'}
                </span>
              </div>

              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowLocationModal(false)}
                  className="rounded-xl border border-slate-200 bg-white px-3.5 py-1.5 text-xs font-bold text-slate-600 hover:bg-slate-100"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={locationMoving || locationLoading}
                  onClick={() => void handleMoveFileToFolder()}
                  className="rounded-xl bg-td-blue px-4 py-1.5 text-xs font-bold text-white shadow-xs hover:bg-td-blue-dark disabled:opacity-50"
                >
                  {locationMoving ? '正在移動檔案…' : '儲存至此位置'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Main Workspace Area: Left Two-Tier Sidebar + Center Native Editor + Right Collaboration Assistant (圖一懸浮小視窗 / 圖三並排分欄) */}
      <div className="relative flex min-h-0 flex-1 overflow-hidden bg-[#f9fbfd]">
        {spriteMinimized && (
          <button
            type="button"
            onClick={() => setSpriteMinimized(false)}
            className="absolute right-4 top-3 z-30 inline-flex items-center gap-2 rounded-xl border border-slate-200/90 bg-white/95 px-3 py-1.5 text-xs font-semibold text-slate-700 shadow-[0_4px_16px_rgba(15,23,42,0.08)] backdrop-blur-md transition hover:border-slate-300 hover:bg-white hover:text-slate-900"
          >
            <span className="h-2 w-2 rounded-full bg-emerald-500" />
            <span>協作助手</span>
          </button>
        )}

        {/* Left Sidebar (Codex-style unified light surface — 上格：回到上一頁、檔案名稱、變更儲存位置；下格：當前檔案內容索引) */}
        {chapterIndexCollapsed ? (
          <div className="hidden w-12 shrink-0 flex-col items-center gap-2 border-r border-slate-200/75 bg-[#f9f9fb] p-1.5 md:flex">
            {/* Collapsed Upper Box: Back to List + Change Location + Expand */}
            <div className="flex w-full flex-col items-center gap-1.5 border-b border-slate-200/70 pb-2">
              <button
                type="button"
                onClick={() => setActiveDocId(null)}
                title="回到上一頁（對話清單）"
                className="flex h-8 w-8 items-center justify-center rounded-lg text-xs font-bold text-slate-600 transition hover:bg-slate-200/60 hover:text-slate-900"
              >
                ←
              </button>
              <button
                type="button"
                onClick={openDriveLocationModal}
                title={`變更雲端儲存位置（目前：${currentFolderPath.map((p) => p.name).join(' / ')}）`}
                className="flex h-8 w-8 items-center justify-center rounded-lg text-amber-600 transition hover:bg-slate-200/60"
              >
                <svg className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor">
                  <path d="M2 6a2 2 0 012-2h4l2 2h6a2 2 0 012 2v6a2 2 0 01-2 2H4a2 2 0 01-2-2V6z" />
                </svg>
              </button>
              <button
                type="button"
                onClick={() => setChapterIndexCollapsed(false)}
                title={`展開檔案資訊與內容索引（${activeDoc.title}）`}
                className="flex w-full flex-col items-center gap-1 rounded-lg py-1.5 text-slate-500 transition hover:bg-slate-200/60 hover:text-slate-900"
              >
                <span className="text-[10px] font-bold leading-none">▶</span>
                <span
                  style={{ writingMode: 'vertical-rl' }}
                  className="text-[10px] font-semibold tracking-widest"
                >
                  展開側欄
                </span>
              </button>
            </div>

            {/* Collapsed Lower Box: Content Index Quick Badges */}
            <div className="flex min-h-0 w-full flex-1 flex-col items-center gap-1 overflow-y-auto py-1">
              {activeDoc.docType === 'word' && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedSectionId('toc-index');
                    }}
                    onDoubleClick={() => {
                      void jumpToWordSectionInEditor('toc-index', '計畫書目錄');
                    }}
                    title="0.0 目錄索引與頁碼配置 (TOC)（點兩下跳至該內容位置）"
                    className={`flex h-7 w-8 shrink-0 items-center justify-center rounded-lg font-mono text-[10px] font-semibold transition ${
                      selectedSectionId === 'toc-index' && scopeMode === 'target_region'
                        ? 'bg-emerald-600 text-white'
                        : selectedSectionId === 'toc-index'
                        ? 'bg-slate-200/90 text-slate-900'
                        : 'text-slate-500 hover:bg-slate-200/50 hover:text-slate-800'
                    }`}
                  >
                    0.0
                  </button>
                  {(activeDoc.wordSections ?? []).map((sec) => {
                    const isLocked = sec.id === selectedSectionId && scopeMode === 'target_region';
                    const isCurrent = sec.id === selectedSectionId;
                    const displayTitle = sec.title.replace(new RegExp(`^${sec.code}\\s+`), '').trim();
                    return (
                      <button
                        key={sec.id}
                        type="button"
                        onClick={() => {
                          setSelectedSectionId(sec.id);
                        }}
                        onDoubleClick={() => {
                          void jumpToWordSectionInEditor(sec.id, sec.title, sec.headingId);
                        }}
                        title={`${sec.code} ${displayTitle}（點兩下跳至該內容位置）`}
                        className={`flex h-7 w-8 shrink-0 items-center justify-center rounded-lg font-mono text-[10px] font-semibold transition ${
                          isLocked
                            ? 'bg-emerald-600 text-white'
                            : isCurrent
                            ? 'bg-slate-200/90 text-slate-900'
                            : 'text-slate-500 hover:bg-slate-200/50 hover:text-slate-800'
                        }`}
                      >
                        {sec.code}
                      </button>
                    );
                  })}
                </>
              )}

              {activeDoc.docType === 'excel' &&
                (activeDoc.excelSheets ?? []).map((sh, idx) => {
                  const isLocked = sh.id === selectedSheetId && scopeMode === 'target_region';
                  const isCurrent = sh.id === selectedSheetId;
                  return (
                    <button
                      key={sh.id}
                      type="button"
                      onClick={() => {
                        setSelectedSheetId(sh.id);
                        setSelectedCell(null);
                      }}
                      onDoubleClick={() => {
                        setSelectedSheetId(sh.id);
                        setSelectedCell(null);
                      }}
                      title={`${sh.name}（點兩下跳至該工作表）`}
                      className={`flex h-7 w-8 shrink-0 items-center justify-center rounded-lg font-mono text-[10px] font-semibold transition ${
                        isLocked
                          ? 'bg-emerald-600 text-white'
                          : isCurrent
                          ? 'bg-slate-200/90 text-slate-900'
                          : 'text-slate-500 hover:bg-slate-200/50 hover:text-slate-800'
                      }`}
                    >
                      S{idx + 1}
                    </button>
                  );
                })}

              {activeDoc.docType === 'ppt' &&
                (activeDoc.pptSlides ?? []).map((sl) => {
                  const isLocked = sl.id === selectedSlideId && scopeMode === 'target_region';
                  const isCurrent = sl.id === selectedSlideId;
                  return (
                    <button
                      key={sl.id}
                      type="button"
                      onClick={() => {
                        jumpToPptSlideInEditor(sl);
                      }}
                      onDoubleClick={() => {
                        jumpToPptSlideInEditor(sl, { lockSlide: true });
                      }}
                      title={`Slide ${sl.slideNumber}：${sl.title}（點擊跳至該頁，點兩下鎖定改稿）`}
                      className={`flex h-7 w-8 shrink-0 items-center justify-center rounded-lg font-mono text-[10px] font-semibold transition ${
                        isLocked
                          ? 'bg-emerald-600 text-white'
                          : isCurrent
                          ? 'bg-slate-200/90 text-slate-900'
                          : 'text-slate-500 hover:bg-slate-200/50 hover:text-slate-800'
                      }`}
                    >
                      P{sl.slideNumber}
                    </button>
                  );
                })}
            </div>
          </div>
        ) : (
          <div className="hidden w-64 shrink-0 flex-col border-r border-slate-200/75 bg-[#f9f9fb] md:flex">
            {/* ================================================================= */}
            {/* 上面一格 (UPPER SECTION): 回到上一頁 ＋ 檔案名稱 ＋ 變更雲端儲存位置 */}
            {/* ================================================================= */}
            <div className="flex shrink-0 flex-col gap-2 border-b border-slate-200/70 px-3 py-2.5">
              {/* Row 1: Back to list + Format Badge + Collapse button */}
              <div className="flex items-center justify-between gap-1">
                <button
                  type="button"
                  onClick={() => setActiveDocId(null)}
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold text-slate-600 transition hover:bg-slate-200/60 hover:text-slate-900"
                >
                  <span>←</span>
                  <span>對話清單</span>
                </button>

                <div className="flex items-center gap-1">
                  <span className="shrink-0 rounded-md bg-slate-200/75 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-600">
                    {activeDoc.docType.toUpperCase()}
                  </span>
                  <button
                    type="button"
                    onClick={() => setChapterIndexCollapsed(true)}
                    title="收合側邊欄以放大檢視空間"
                    className="rounded-lg p-1 text-[11px] text-slate-400 transition hover:bg-slate-200/60 hover:text-slate-700"
                  >
                    ◀
                  </button>
                </div>
              </div>

              {/* Row 2: Editable Document Title Input */}
              <div>
                <div className="mb-0.5 flex items-center justify-between px-0.5 text-[10px] font-medium text-slate-400">
                  <span>檔案名稱</span>
                  <span className="font-mono text-slate-400">{activeDoc.projectCode}</span>
                </div>
                <input
                  type="text"
                  value={activeDoc.title}
                  title={activeDoc.title}
                  onChange={(e) => {
                    const val = e.target.value;
                    setDocuments((prev) =>
                      prev.map((d) => (d.id === activeDoc.id ? { ...d, title: val } : d))
                    );
                  }}
                  className="w-full rounded-lg border border-transparent bg-white/80 px-2.5 py-1.5 text-xs font-semibold text-slate-800 shadow-[0_1px_2px_rgba(15,23,42,0.03)] ring-1 ring-slate-200/70 transition hover:ring-slate-300 focus:bg-white focus:ring-slate-400 focus:outline-none"
                />
              </div>

              {/* Row 3: Cloud Drive Location Button */}
              <button
                type="button"
                onClick={openDriveLocationModal}
                title={`目前雲端儲存位置：${currentFolderPath.map((p) => p.name).join(' / ')}（點擊變更儲存位置或管理資料夾）`}
                className="flex w-full items-center justify-between gap-1.5 rounded-lg bg-white/70 px-2.5 py-1.5 text-left text-xs font-medium text-slate-600 ring-1 ring-slate-200/70 transition hover:bg-white hover:text-slate-900 hover:ring-slate-300"
              >
                <div className="flex min-w-0 flex-1 items-center gap-1.5">
                  <svg
                    className="h-3.5 w-3.5 shrink-0 text-slate-400"
                    viewBox="0 0 20 20"
                    fill="currentColor"
                    aria-hidden="true"
                  >
                    <path d="M2 6a2 2 0 012-2h4l2 2h6a2 2 0 012 2v6a2 2 0 01-2 2H4a2 2 0 01-2-2V6z" />
                  </svg>
                  <span className="truncate text-[11px]">
                    {currentFolderPath[currentFolderPath.length - 1]?.name || '我的雲端硬碟'}
                  </span>
                </div>
                <span className="shrink-0 text-[10px] font-semibold text-slate-500">
                  變更位置
                </span>
              </button>

              {isAiWriting && (
                <div className="flex items-center gap-1.5 rounded-lg bg-slate-800 px-2.5 py-1 text-[11px] font-medium text-white">
                  <span className="h-1.5 w-1.5 animate-ping rounded-full bg-emerald-400" />
                  <span className="truncate">撰寫中：{aiWritingTargetLabel}</span>
                </div>
              )}
            </div>

            {/* ================================================================= */}
            {/* 下面一格 (LOWER SECTION): 當前檔案的內容索引 (Codex-style clean nav list) */}
            {/* ================================================================= */}
            <div className="flex min-h-0 flex-1 flex-col px-2 py-2.5">
              <div className="mb-1.5 flex items-center justify-between gap-1 px-1.5">
                <span className="text-[11px] font-semibold text-slate-400">
                  當前檔案內容索引
                </span>
                <button
                  type="button"
                  onClick={() => {
                    if (activeDoc.docType === 'word') {
                      const newId = `sec-${Date.now()}`;
                      const nextNum = (activeDoc.wordSections?.length ?? 0) + 1;
                      setDocuments((prev) =>
                        prev.map((d) =>
                          d.id === activeDoc.id
                            ? {
                                ...d,
                                wordSections: [
                                  ...(d.wordSections ?? []),
                                  {
                                    id: newId,
                                    code: `${nextNum}.0`,
                                    title: '新增技術規範章節',
                                    content: '',
                                    images: [],
                                  },
                                ],
                              }
                            : d
                        )
                      );
                      setSelectedSectionId(newId);
                      setScopeMode('target_region');
                    } else if (activeDoc.docType === 'excel') {
                      const newId = `sheet-${Date.now()}`;
                      const nextNum = (activeDoc.excelSheets?.length ?? 0) + 1;
                      setDocuments((prev) =>
                        prev.map((d) =>
                          d.id === activeDoc.id
                            ? {
                                ...d,
                                excelSheets: [
                                  ...(d.excelSheets ?? []),
                                  {
                                    id: newId,
                                    name: `${nextNum}_新增工作表`,
                                    columns: ['項次', '工作項目', '負責單位', '預計完成', '進度', '備註'],
                                    rows: [['01', '', '', '', '0%', '']],
                                  },
                                ],
                              }
                            : d
                        )
                      );
                      setSelectedSheetId(newId);
                      setScopeMode('target_region');
                    } else {
                      const newId = `slide-${Date.now()}`;
                      const nextNum = (activeDoc.pptSlides?.length ?? 0) + 1;
                      setDocuments((prev) =>
                        prev.map((d) =>
                          d.id === activeDoc.id
                            ? {
                                ...d,
                                pptSlides: [
                                  ...(d.pptSlides ?? []),
                                  {
                                    id: newId,
                                    slideNumber: nextNum,
                                    title: `新增簡報主題`,
                                    subtitle: `${activeDoc.projectCode} 專案簡報`,
                                    bullets: [''],
                                    speakerNotes: '',
                                    layout: 'title_content',
                                    images: [],
                                  },
                                ],
                              }
                            : d
                        )
                      );
                      setSelectedSlideId(newId);
                      setScopeMode('target_region');
                    }
                  }}
                  className="rounded-md px-1.5 py-0.5 text-[10px] font-semibold text-slate-500 transition hover:bg-slate-200/60 hover:text-slate-800"
                >
                  + 新增
                </button>
                {activeDoc.docType === 'word' &&
                  (activeDoc.wordSections ?? []).some(
                    (s, i) => getSubSectionsForWordSection(s, i).length > 0
                  ) && (
                    <button
                      type="button"
                      onClick={() => {
                        const secs = activeDoc.wordSections ?? [];
                        const anyCollapsed = secs.some((s, i) => {
                          const subs = getSubSectionsForWordSection(s, i);
                          if (subs.length === 0) return false;
                          const isExp =
                            expandedSectionIds[s.id] ??
                            (i === 0 ||
                              selectedSectionId === s.id ||
                              selectedSectionId.startsWith(`${s.id}-sub-`));
                          return !isExp;
                        });
                        const next: Record<string, boolean> = {};
                        for (const s of secs) {
                          next[s.id] = anyCollapsed;
                        }
                        setExpandedSectionIds(next);
                      }}
                      title="展開或收合所有第二層細項分類"
                      className="rounded-md bg-slate-200/65 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600 transition hover:bg-slate-300/70 hover:text-slate-900"
                    >
                      {(activeDoc.wordSections ?? []).some((s, i) => {
                        const subs = getSubSectionsForWordSection(s, i);
                        if (subs.length === 0) return false;
                        const isExp =
                          expandedSectionIds[s.id] ??
                          (i === 0 ||
                            selectedSectionId === s.id ||
                            selectedSectionId.startsWith(`${s.id}-sub-`));
                        return !isExp;
                      })
                        ? '全展開'
                        : '全收合'}
                    </button>
                  )}
              </div>

              <div className="flex-1 space-y-1 overflow-y-auto pr-0.5">
              {activeDoc.docType === 'word' && (
                <>
                  {/* Dedicated Table of Contents & Page Number Index Segment */}
                  {(() => {
                    const isTocViewing = selectedSectionId === 'toc-index';
                    return (
                      <div
                        role="button"
                        tabIndex={0}
                        onClick={() => {
                          setSelectedSectionId('toc-index');
                          void jumpToWordSectionInEditor('toc-index', '計畫書目錄');
                        }}
                        onDoubleClick={() => {
                          void jumpToWordSectionInEditor('toc-index', '計畫書目錄');
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            void jumpToWordSectionInEditor('toc-index', '計畫書目錄');
                          }
                        }}
                        title="點擊直接跳至「目錄索引與頁碼配置」位置"
                        className={`group flex w-full cursor-pointer items-center justify-between gap-1.5 rounded-xl px-2.5 py-2 text-left transition select-none ${
                          isTocViewing
                            ? 'bg-slate-200/55 text-slate-900'
                            : 'text-slate-600 hover:bg-slate-200/45 hover:text-slate-900'
                        }`}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="font-mono text-[10px] font-semibold text-slate-400">
                              0.0 索引與頁碼
                            </span>
                          </div>
                          <p className="mt-0.5 truncate text-xs font-medium text-slate-800">
                            目錄索引與頁碼配置 (TOC)
                          </p>
                        </div>
                      </div>
                    );
                  })()}

                  {(activeDoc.wordSections ?? []).map((sec, secIdx) => {
                    const subSections = getSubSectionsForWordSection(sec, secIdx);
                    const hasSubs = subSections.length > 0;
                    const isChildSelected = selectedSectionId.startsWith(`${sec.id}-sub-`);
                    const isExpanded =
                      expandedSectionIds[sec.id] ??
                      (secIdx === 0 || selectedSectionId === sec.id || isChildSelected);
                    const isViewing = sec.id === selectedSectionId || isChildSelected;
                    const isStreamingThis = streamingSectionId === sec.id;
                    const displayTitle = sec.title.replace(new RegExp(`^${sec.code}\\s+`), '').trim();

                    return (
                      <div key={sec.id} className="space-y-0.5">
                        {/* LEVEL 1: 主章節 (Major Chapter Row) */}
                        <div
                          role="button"
                          tabIndex={0}
                          onClick={() => {
                            setSelectedSectionId(sec.id);
                            if (hasSubs && !isExpanded) {
                              setExpandedSectionIds((prev) => ({
                                ...prev,
                                [sec.id]: true,
                              }));
                            }
                            void jumpToWordSectionInEditor(sec.id, sec.title, sec.headingId);
                          }}
                          onDoubleClick={() => {
                            void jumpToWordSectionInEditor(sec.id, sec.title, sec.headingId);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              void jumpToWordSectionInEditor(sec.id, sec.title, sec.headingId);
                            }
                          }}
                          title={`點擊直接跳至「${sec.code} ${displayTitle}」位置；點擊左側箭頭可摺疊/展開細項`}
                          className={`group flex w-full cursor-pointer items-center justify-between gap-1.5 rounded-xl px-2 py-2 text-left transition select-none ${
                            isViewing
                              ? 'bg-slate-200/55 text-slate-900'
                              : 'text-slate-700 hover:bg-slate-200/45 hover:text-slate-900'
                          }`}
                        >
                          {hasSubs ? (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setExpandedSectionIds((prev) => ({
                                  ...prev,
                                  [sec.id]: !isExpanded,
                                }));
                              }}
                              title={isExpanded ? '收合此章節細項' : `展開此章節細項（共 ${subSections.length} 項）`}
                              className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-[10px] font-bold text-slate-500 transition hover:bg-slate-300/70 hover:text-slate-900"
                            >
                              {isExpanded ? '▼' : '▶'}
                            </button>
                          ) : (
                            <span className="flex h-5 w-3.5 shrink-0 items-center justify-center text-[9px] text-slate-300">
                              •
                            </span>
                          )}

                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1">
                              <span className="font-mono text-[10px] font-semibold text-slate-400">
                                {sec.code}
                              </span>
                              {hasSubs && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setExpandedSectionIds((prev) => ({
                                      ...prev,
                                      [sec.id]: !isExpanded,
                                    }));
                                  }}
                                  className="rounded bg-slate-200/80 px-1.5 py-0.2 text-[9px] font-semibold text-slate-600 transition hover:bg-slate-300/80"
                                >
                                  {subSections.length} 小節
                                </button>
                              )}
                              {isStreamingThis && (
                                <span className="animate-pulse rounded bg-slate-800 px-1.5 py-0.5 text-[9px] font-semibold text-white">
                                  撰寫中
                                </span>
                              )}
                            </div>
                            <p className="mt-0.5 line-clamp-2 text-xs font-semibold text-slate-800">
                              {displayTitle}
                            </p>
                          </div>
                        </div>

                        {/* LEVEL 2: 可摺疊收合細項分類 (Collapsible Sub-Sections Tree) */}
                        {hasSubs && isExpanded && (
                          <div className="ml-3.5 space-y-0.5 border-l-2 border-slate-200/90 py-0.5 pl-2">
                            {subSections.map((sub) => {
                              const isSubViewing = selectedSectionId === sub.id;
                              const isLevel3 = sub.level === 3;

                              return (
                                <div
                                  key={sub.id}
                                  role="button"
                                  tabIndex={0}
                                  onClick={() => {
                                    setSelectedSectionId(sub.id);
                                    void jumpToWordSectionInEditor(
                                      sub.id,
                                      sub.title,
                                      sub.headingId,
                                      sec.id
                                    );
                                  }}
                                  onDoubleClick={() => {
                                    void jumpToWordSectionInEditor(
                                      sub.id,
                                      sub.title,
                                      sub.headingId,
                                      sec.id
                                    );
                                  }}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                      void jumpToWordSectionInEditor(
                                        sub.id,
                                        sub.title,
                                        sub.headingId,
                                        sec.id
                                      );
                                    }
                                  }}
                                  title={`點擊直接跳至細項「${sub.code} ${sub.title}」位置`}
                                  className={`group flex w-full cursor-pointer items-center justify-between gap-1.5 rounded-lg py-1.5 pr-1.5 text-left transition select-none ${
                                    isLevel3 ? 'pl-3.5' : 'pl-2'
                                  } ${
                                    isSubViewing
                                      ? 'bg-slate-200/70 text-slate-900 font-medium'
                                      : 'text-slate-600 hover:bg-slate-200/45 hover:text-slate-900'
                                  }`}
                                >
                                  <div className="min-w-0 flex-1">
                                    <div className="flex items-center gap-1">
                                      <span className="font-mono text-[9px] font-semibold text-slate-400">
                                        {sub.code}
                                      </span>
                                    </div>
                                    <p
                                      className={`mt-0.5 line-clamp-2 leading-snug ${
                                        isLevel3
                                          ? 'text-[11px] text-slate-700'
                                          : 'text-[11.5px] font-semibold text-slate-800'
                                      }`}
                                    >
                                      {sub.title}
                                    </p>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </>
              )}

              {activeDoc.docType === 'excel' &&
                (activeDoc.excelSheets ?? []).map((sh) => {
                  const active = sh.id === selectedSheetId;
                  return (
                    <div key={sh.id} className="space-y-0.5">
                      <div
                        role="button"
                        tabIndex={0}
                        onClick={() => {
                          setSelectedSheetId(sh.id);
                          setSelectedCell(null);
                        }}
                        onDoubleClick={() => {
                          setSelectedSheetId(sh.id);
                          setSelectedCell(null);
                        }}
                        title={`點兩下切換至工作表「${sh.name}」`}
                        className={`group flex w-full cursor-pointer items-center justify-between gap-1.5 rounded-xl px-2.5 py-2 text-left transition select-none ${
                          active
                            ? 'bg-slate-200/55 text-slate-900'
                            : 'text-slate-600 hover:bg-slate-200/45 hover:text-slate-900'
                        }`}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="font-mono text-[10px] font-semibold text-slate-400">
                              工作表 ({sh.rows.length} 列)
                            </span>
                          </div>
                          <p className="mt-0.5 truncate text-xs font-medium text-slate-800">{sh.name}</p>
                        </div>
                      </div>

                      {active && (
                        <div className="space-y-0.5 pl-2">
                          {sh.rows.map((r, rIdx) => {
                            const rowLocked =
                              scopeMode === 'target_region' && selectedCell?.row === rIdx;
                            return (
                              <button
                                key={rIdx}
                                type="button"
                                onClick={() => {
                                  if (rowLocked) {
                                    setSelectedCell(null);
                                    setScopeMode('whole_doc');
                                  } else {
                                    setSelectedCell({ row: rIdx, col: 0 });
                                    setScopeMode('target_region');
                                  }
                                }}
                                className={`flex w-full items-center justify-between rounded-lg px-2 py-1 text-left text-[11px] transition ${
                                  rowLocked
                                    ? 'bg-slate-800 font-semibold text-white'
                                    : 'text-slate-600 hover:bg-slate-200/50'
                                }`}
                              >
                                <span className="truncate">
                                  第 {rIdx + 1} 列：{r[0] || ''} {r[1] || ''}
                                </span>
                                {rowLocked && <span className="ml-1 shrink-0 text-[9px]">已鎖定</span>}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}

              {activeDoc.docType === 'ppt' &&
                (activeDoc.pptSlides ?? []).map((sl) => {
                  const active = sl.id === selectedSlideId;
                  const isStreamingThis = streamingSectionId === sl.id;
                  return (
                    <div
                      key={sl.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => {
                        jumpToPptSlideInEditor(sl);
                      }}
                      onDoubleClick={() => {
                        jumpToPptSlideInEditor(sl, { lockSlide: true });
                      }}
                      title={`點擊切換至「第 ${sl.slideNumber} 頁：${sl.title}」，點兩下鎖定改稿`}
                      className={`group flex w-full cursor-pointer items-center justify-between gap-1.5 rounded-xl px-2.5 py-2 text-left transition select-none ${
                        active
                          ? 'bg-slate-200/55 text-slate-900'
                          : 'text-slate-600 hover:bg-slate-200/45 hover:text-slate-900'
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono text-[10px] font-semibold text-slate-400">
                            Slide {sl.slideNumber}
                          </span>
                          {isStreamingThis && (
                            <span className="animate-pulse rounded bg-slate-800 px-1.5 py-0.5 text-[9px] font-semibold text-white">
                              撰寫中
                            </span>
                          )}
                        </div>
                        <p className="mt-0.5 line-clamp-2 text-xs font-medium text-slate-800">
                          {sl.title}
                        </p>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        {/* CENTER COLUMN: 100% NATIVE EDITOR BASE LAYER + SEGMENTED AI OVERLAY LAYER + FLOATING CODEX-STYLE BOTTOM COMPOSER */}
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden bg-[#f9fbfd]">
          {(() => {
            // Resolve real Google Docs / Sheets / Slides native editor URL for every file
            const matchedDriveId =
              activeDoc.driveItemId ||
              findMatchingProjectAndDriveItem(activeDoc.title).driveItem?.id;
            const effectiveDriveId = matchedDriveId;
            const isNativeGoogleDocId = Boolean(effectiveDriveId && effectiveDriveId.length >= 40);
            const baseNativeEditorUrl = effectiveDriveId
              ? buildDriveEmbedPreviewUrl(
                  {
                    id: effectiveDriveId,
                    name: activeDoc.title,
                    kind:
                      activeDoc.docType === 'word'
                        ? 'document'
                        : activeDoc.docType === 'excel'
                        ? 'spreadsheet'
                        : 'presentation',
                    driveUrl: activeDoc.driveUrl ?? '',
                  },
                  'edit',
                  driveAuthUser
                ) ??
                `https://docs.google.com/document/d/${effectiveDriveId}/edit?rm=embedded${
                  isNativeGoogleDocId ? '' : '&rtpof=true&sd=true'
                }&tab=t.0${
                  driveAuthUser ? `&authuser=${encodeURIComponent(driveAuthUser.trim())}` : ''
                }`
              : null;
            const nativeEditorUrl =
              baseNativeEditorUrl &&
              activeDoc.docType === 'ppt' &&
              pptSlideHashObjectId &&
              isNativeGoogleDocId
                ? `${baseNativeEditorUrl.split('#')[0]}#slide=id.${encodeURIComponent(
                    pptSlideHashObjectId
                  )}`
                : baseNativeEditorUrl;

            const activePptSlideForStage =
              activeDoc.docType === 'ppt'
                ? activeDoc.pptSlides?.find((s) => s.id === selectedSlideId) ??
                  activeDoc.pptSlides?.[0]
                : undefined;

            return (
              <div
                ref={editorViewportRef}
                onMouseEnter={() => {
                  isPointerInEditorRef.current = true;
                }}
                onMouseLeave={() => {
                  isPointerInEditorRef.current = false;
                }}
                className="relative flex min-h-0 flex-1 flex-col overflow-hidden"
              >
                {/* 1. BASE LAYER: 100% NATIVE GOOGLE DOCS / SHEETS / SLIDES EDITOR */}
                {nativeEditorUrl ? (
                  <>
                    {isIframeLoading && (
                      <div className="pointer-events-none absolute inset-x-0 top-0 z-20 flex items-center justify-center bg-gradient-to-b from-white/95 via-white/80 to-transparent py-3">
                        <div className="inline-flex items-center gap-2.5 rounded-full border border-slate-200 bg-white px-4 py-1.5 text-xs font-semibold text-slate-700 shadow-sm">
                          <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-slate-600 border-t-transparent" />
                          <span>正在載入「{activeDoc.title}」雲端編輯畫面…</span>
                        </div>
                      </div>
                    )}
                    <iframe
                      ref={nativeIframeRef}
                      key={`${activeDoc.id}:${effectiveDriveId}:${driveAuthUser}:${iframeReloadSeq}`}
                      title={activeDoc.title}
                      src={nativeEditorUrl}
                      onLoad={() => setIsIframeLoading(false)}
                      style={
                        activeDoc.docType === 'word'
                          ? {
                              width: 'calc(100% + 88px)',
                              marginLeft: '-88px',
                              maxWidth: 'none',
                            }
                          : undefined
                      }
                      className={`h-full flex-1 border-0 bg-[#f9fbfd] ${
                        activeDoc.docType === 'word' ? '' : 'w-full'
                      } ${isResizingSprite ? 'pointer-events-none' : ''}`}
                      allow="clipboard-read; clipboard-write"
                    />
                  </>
                ) : uploadingDocState ? (
                  <div className="flex h-full w-full flex-1 flex-col items-center justify-center gap-3 bg-[#f9fbfd] text-slate-600">
                    <span className="h-6 w-6 animate-spin rounded-full border-2 border-slate-600 border-t-transparent" />
                    <p className="text-sm font-semibold text-slate-700">
                      正在載入「{activeDoc.title}」原生編輯畫面…
                    </p>
                  </div>
                ) : (
                  <div className="flex h-full w-full flex-1 flex-col overflow-hidden bg-[#f9fbfd]">
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-200 bg-amber-50/90 px-4 py-2.5 text-xs text-amber-900">
                      <div className="flex items-center gap-2">
                        <span className="inline-block h-2 w-2 rounded-full bg-amber-500" />
                        <span className="font-medium">
                          已從本機檔案解析「{activeDoc.title}」章節內容（尚未完成 Google Docs 雲端轉檔，可能因檔案較大或雲端授權過期）
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        {droppedFilesByDocIdRef.current.has(activeDoc.id) && (
                          <button
                            type="button"
                            onClick={async () => {
                              const savedFile = droppedFilesByDocIdRef.current.get(activeDoc.id);
                              if (!savedFile) return;
                              const dt = new DataTransfer();
                              dt.items.add(savedFile);
                              await handleDroppedOrSelectedFiles(dt.files);
                            }}
                            className="rounded-md bg-slate-900 px-3 py-1 text-xs font-semibold text-white shadow-sm hover:bg-slate-800"
                          >
                            重新轉換為 Google Docs 原生編輯器
                          </button>
                        )}
                        <a
                          href={`/auth/google?returnTo=${encodeURIComponent('/tools/project-assistant')}`}
                          className="rounded-md border border-amber-400 bg-white px-3 py-1 text-xs font-semibold text-amber-900 hover:bg-amber-100"
                        >
                          重新授權 Google Drive
                        </a>
                      </div>
                    </div>
                    <div className="flex-1 overflow-y-auto px-6 py-8">
                      <div className="mx-auto max-w-4xl rounded-xl border border-slate-200 bg-white p-8 shadow-sm">
                        <h2 className="mb-6 border-b border-slate-100 pb-4 text-xl font-bold text-slate-900">
                          {activeDoc.title}
                        </h2>
                        <div className="space-y-8">
                          {(activeDoc.wordSections ?? []).map((sec) => (
                            <div
                              key={sec.id}
                              id={`local-sec-${sec.id}`}
                              className={`rounded-lg border p-5 transition ${
                                selectedSectionId === sec.id
                                  ? 'border-sky-400 bg-sky-50/30 ring-1 ring-sky-300'
                                  : 'border-slate-100 bg-white hover:border-slate-200'
                              }`}
                              onClick={() => {
                                setSelectedSectionId(sec.id);
                                setLinkedSelection({
                                  sectionId: sec.id,
                                  label: `${sec.code} ${sec.title}`,
                                  snippetText: sec.content.slice(0, 240),
                                  fullContextText: sec.content.slice(0, 1800),
                                  insertMode: 'replace',
                                });
                                setScopeMode('target_region');
                              }}
                            >
                              <div className="mb-3 flex items-center justify-between">
                                <h3 className="text-base font-bold text-slate-800">
                                  {sec.code} {sec.title}
                                </h3>
                                <span className="text-[11px] font-medium text-sky-600">
                                  點擊此章節即可鎖定讓 AI 改寫或補充
                                </span>
                              </div>
                              <div className="whitespace-pre-wrap text-sm leading-7 text-slate-700">
                                {sec.content}
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    </div>
                  </div>
                )}
                {trySilentAuthIframe && !hasDriveWriteToken && (
                  <iframe
                    title="Silent Drive Write Auth"
                    src={`/auth/google?returnTo=${encodeURIComponent(
                      '/tools/project-assistant?driveAuthPopup=1'
                    )}&loginHint=${encodeURIComponent(
                      (driveAuthUser || viewer.email || '').trim()
                    )}&silent=1`}
                    className="pointer-events-none absolute h-0 w-0 border-0 opacity-0"
                  />
                )}

                {/* 1.4 PRESENTATION SLIDE SYNC & INTERACTIVE BOX-SELECT OVERLAY */}
                {activeDoc.docType === 'ppt' && activePptSlideForStage && (
                  <>
                    {/* Floating Top-Right Slide Target & Box-Select Bar (never blocks Google Slides menus) */}
                    <div className="pointer-events-auto absolute right-3 top-2 z-30 flex flex-wrap items-center gap-1.5 rounded-full border border-slate-200/95 bg-white/95 px-2.5 py-1 text-xs shadow-md backdrop-blur-xs">
                      <span className="inline-flex items-center gap-1 font-semibold text-slate-700">
                        <span className="h-2 w-2 rounded-full bg-indigo-500" />
                        <span>目前目標：</span>
                      </span>
                      <select
                        value={activePptSlideForStage.id}
                        onChange={(e) => {
                          const target = (activeDoc.pptSlides ?? []).find(
                            (s) => s.id === e.target.value
                          );
                          if (target) jumpToPptSlideInEditor(target);
                        }}
                        title="切換助手鎖定的簡報頁碼（同步跳轉投影片）"
                        className="max-w-[180px] truncate rounded-md border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-xs font-semibold text-slate-800 focus:border-indigo-400 focus:bg-white focus:outline-none"
                      >
                        {(activeDoc.pptSlides ?? []).map((sl) => (
                          <option key={sl.id} value={sl.id}>
                            第 {sl.slideNumber} 頁：{sl.title.slice(0, 16)}
                          </option>
                        ))}
                      </select>
                      {(activeDoc.pptSlides?.length ?? 0) > 1 &&
                        (activeDoc.pptSlides?.length ?? 0) <= 10 && (
                          <div className="hidden items-center gap-0.5 sm:flex">
                            {(activeDoc.pptSlides ?? []).map((sl) => {
                              const isCur = sl.id === activePptSlideForStage.id;
                              return (
                                <button
                                  key={sl.id}
                                  type="button"
                                  onClick={() => jumpToPptSlideInEditor(sl)}
                                  title={`跳至第 ${sl.slideNumber} 頁：${sl.title}`}
                                  className={`rounded-full px-1.5 py-0.5 font-mono text-[10.5px] font-bold transition ${
                                    isCur
                                      ? 'bg-indigo-600 text-white shadow-2xs'
                                      : 'text-slate-500 hover:bg-slate-100 hover:text-slate-800'
                                  }`}
                                >
                                  P{sl.slideNumber}
                                </button>
                              );
                            })}
                          </div>
                        )}
                      <span className="h-3.5 w-px bg-slate-200" />
                      <button
                        type="button"
                        onClick={() => {
                          setIsSlideBoxSelectMode((v) => !v);
                          setSlideMarqueeRect(null);
                        }}
                        title="開啟透明框選模式，直接在投影片上拖曳框選或點選要修改的文字區塊"
                        className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold transition ${
                          isSlideBoxSelectMode
                            ? 'bg-indigo-600 text-white ring-2 ring-indigo-300'
                            : 'bg-indigo-50 text-indigo-700 hover:bg-indigo-100'
                        }`}
                      >
                        <span>{isSlideBoxSelectMode ? '✓ 結束框選' : '⬚ 框選此頁內容'}</span>
                      </button>
                    </div>

                    {/* Interactive Transparent Slide Box-Select Stage (aligned to Google Slides 16:9 canvas) */}
                    {isSlideBoxSelectMode && (
                      <div
                        className="pointer-events-auto absolute z-30 flex items-center justify-center bg-slate-900/10 backdrop-blur-[0.5px]"
                        style={{ top: '92px', left: '176px', right: '66px', bottom: '68px' }}
                      >
                        <div
                          ref={pptStageOverlayRef}
                          onPointerDown={(e) => {
                            if ((e.target as HTMLElement).dataset.elementChip === 'true') return;
                            const st = pptStageOverlayRef.current;
                            if (!st) return;
                            const r = st.getBoundingClientRect();
                            const startXPct = Math.max(
                              0,
                              Math.min(100, ((e.clientX - r.left) / Math.max(1, r.width)) * 100)
                            );
                            const startYPct = Math.max(
                              0,
                              Math.min(100, ((e.clientY - r.top) / Math.max(1, r.height)) * 100)
                            );
                            slideDragOriginRef.current = { startXPct, startYPct };
                            setSlideMarqueeRect({
                              xPct: startXPct,
                              yPct: startYPct,
                              wPct: 0,
                              hPct: 0,
                            });
                          }}
                          onPointerMove={(e) => {
                            const orig = slideDragOriginRef.current;
                            const st = pptStageOverlayRef.current;
                            if (!orig || !st) return;
                            const r = st.getBoundingClientRect();
                            const curXPct = Math.max(
                              0,
                              Math.min(100, ((e.clientX - r.left) / Math.max(1, r.width)) * 100)
                            );
                            const curYPct = Math.max(
                              0,
                              Math.min(100, ((e.clientY - r.top) / Math.max(1, r.height)) * 100)
                            );
                            setSlideMarqueeRect({
                              xPct: Math.min(orig.startXPct, curXPct),
                              yPct: Math.min(orig.startYPct, curYPct),
                              wPct: Math.abs(curXPct - orig.startXPct),
                              hPct: Math.abs(curYPct - orig.startYPct),
                            });
                          }}
                          onPointerUp={() => {
                            const rect = slideMarqueeRect;
                            slideDragOriginRef.current = null;
                            setSlideMarqueeRect(null);
                            if (!rect || (rect.wPct < 2 && rect.hPct < 2)) return;

                            const els = activePptSlideForStage.elements ?? [];
                            const hitIds = els
                              .filter((el) => {
                                const ex2 = el.xPct + el.wPct;
                                const ey2 = el.yPct + el.hPct;
                                const rx2 = rect.xPct + rect.wPct;
                                const ry2 = rect.yPct + rect.hPct;
                                return (
                                  el.xPct < rx2 &&
                                  ex2 > rect.xPct &&
                                  el.yPct < ry2 &&
                                  ey2 > rect.yPct
                                );
                              })
                              .map((el) => el.objectId);

                            const chosenIds = hitIds.length > 0 ? hitIds : undefined;
                            const ctx = formatPptSlideContextForSelection(
                              activePptSlideForStage,
                              chosenIds
                            );
                            const nextLinked = {
                              sectionId: activePptSlideForStage.id,
                              slideObjectId: activePptSlideForStage.slideObjectId,
                              targetElementIds: chosenIds,
                              label: ctx.label,
                              snippetText: ctx.snippetText,
                              fullContextText: ctx.fullContextText,
                            };
                            latestLinkedSelectionRef.current = nextLinked;
                            setLinkedSelection(nextLinked);
                            setSelectionOrb((prev) => ({
                              ...prev,
                              visible: true,
                              linked: true,
                              sectionId: activePptSlideForStage.id,
                              sectionLabel: ctx.label,
                              snippetText: ctx.snippetText,
                              fullContextText: ctx.fullContextText,
                            }));
                            setScopeMode('target_region');
                            setIsSlideBoxSelectMode(false);
                            setSpriteMinimized(false);
                            setSpriteSignalFlash(true);
                            setTimeout(() => setSpriteSignalFlash(false), 2600);
                            requestAnimationFrame(() => {
                              composerTextareaRef.current?.focus();
                            });
                          }}
                          className="relative m-auto aspect-video max-h-full max-w-full w-full cursor-crosshair rounded-md border-2 border-dashed border-indigo-500/80 bg-indigo-500/[0.04] shadow-inner select-none"
                        >
                          {/* Top helper banner inside selection stage */}
                          <div className="pointer-events-none absolute inset-x-2 top-2 z-20 flex items-center justify-between rounded-lg bg-slate-900/85 px-3 py-1.5 text-[11px] font-medium text-white shadow-md">
                            <span>
                              請拖曳滑鼠框選範圍，或直接點選下方虛線文字區塊（按 Esc 離開框選）
                            </span>
                            <button
                              type="button"
                              data-element-chip="true"
                              onClick={(ev) => {
                                ev.stopPropagation();
                                jumpToPptSlideInEditor(activePptSlideForStage, { lockSlide: true });
                                setIsSlideBoxSelectMode(false);
                                setSpriteMinimized(false);
                                requestAnimationFrame(() => {
                                  composerTextareaRef.current?.focus();
                                });
                              }}
                              className="pointer-events-auto shrink-0 rounded bg-indigo-500 px-2 py-0.5 text-[11px] font-bold text-white hover:bg-indigo-400"
                            >
                              直接鎖定整頁
                            </button>
                          </div>

                          {/* Render clickable bounding boxes for each extracted element on this slide */}
                          {(activePptSlideForStage.elements ?? []).map((el) => {
                            const isSelected = Boolean(
                              linkedSelection?.sectionId === activePptSlideForStage.id &&
                                linkedSelection?.targetElementIds?.includes(el.objectId)
                            );
                            return (
                              <button
                                key={el.objectId}
                                type="button"
                                data-element-chip="true"
                                onClick={(ev) => {
                                  ev.stopPropagation();
                                  const prevIds =
                                    linkedSelection?.sectionId === activePptSlideForStage.id
                                      ? linkedSelection.targetElementIds ?? []
                                      : [];
                                  const nextIds = prevIds.includes(el.objectId)
                                    ? prevIds.filter((id) => id !== el.objectId)
                                    : [...prevIds, el.objectId];
                                  const effectiveIds = nextIds.length > 0 ? nextIds : undefined;
                                  const ctx = formatPptSlideContextForSelection(
                                    activePptSlideForStage,
                                    effectiveIds
                                  );
                                  const nextLinked = {
                                    sectionId: activePptSlideForStage.id,
                                    slideObjectId: activePptSlideForStage.slideObjectId,
                                    targetElementIds: effectiveIds,
                                    label: ctx.label,
                                    snippetText: ctx.snippetText,
                                    fullContextText: ctx.fullContextText,
                                  };
                                  latestLinkedSelectionRef.current = nextLinked;
                                  setLinkedSelection(nextLinked);
                                  setSelectionOrb((prev) => ({
                                    ...prev,
                                    visible: true,
                                    linked: true,
                                    sectionId: activePptSlideForStage.id,
                                    sectionLabel: ctx.label,
                                    snippetText: ctx.snippetText,
                                    fullContextText: ctx.fullContextText,
                                  }));
                                  setScopeMode('target_region');
                                  setSpriteMinimized(false);
                                }}
                                style={{
                                  left: `${el.xPct}%`,
                                  top: `${el.yPct}%`,
                                  width: `${Math.max(6, el.wPct)}%`,
                                  height: `${Math.max(6, el.hPct)}%`,
                                }}
                                title={`點擊選取：「${el.text.replace(/\s+/g, ' ').slice(0, 50)}」`}
                                className={`absolute flex items-start justify-start overflow-hidden rounded border transition ${
                                  isSelected
                                    ? 'border-2 border-emerald-500 bg-emerald-500/20 ring-2 ring-emerald-400/40'
                                    : 'border-dashed border-sky-500/85 bg-sky-500/10 hover:border-solid hover:border-indigo-600 hover:bg-indigo-500/20'
                                }`}
                              >
                                <span
                                  data-element-chip="true"
                                  className={`truncate rounded-br px-1 py-0.5 text-[10px] font-bold leading-none ${
                                    isSelected
                                      ? 'bg-emerald-600 text-white'
                                      : 'bg-sky-700/85 text-white'
                                  }`}
                                >
                                  {isSelected ? '✓ ' : ''}
                                  {el.text.replace(/\s+/g, ' ').slice(0, 14)}
                                </span>
                              </button>
                            );
                          })}

                          {/* Active marquee drag rectangle */}
                          {slideMarqueeRect &&
                            (slideMarqueeRect.wPct > 0.5 || slideMarqueeRect.hPct > 0.5) && (
                              <div
                                style={{
                                  left: `${slideMarqueeRect.xPct}%`,
                                  top: `${slideMarqueeRect.yPct}%`,
                                  width: `${slideMarqueeRect.wPct}%`,
                                  height: `${slideMarqueeRect.hPct}%`,
                                }}
                                className="pointer-events-none absolute rounded border-2 border-indigo-600 bg-indigo-500/20 shadow-xs"
                              />
                            )}
                        </div>
                      </div>
                    )}
                  </>
                )}

                {/* 1.5A NON-BLOCKING MICRO-PROBE LAYER: Detects drag-selection ("框選一段文字") inside the native editor without blocking native clicks */}
                <div
                  ref={probeLayerRef}
                  style={{ pointerEvents: 'none' }}
                  onPointerDown={(e) => {
                    e.currentTarget.style.pointerEvents = 'none';
                    if (activeDoc.docType === 'ppt') {
                      const vp = editorViewportRef.current;
                      if (vp) {
                        const rect = vp.getBoundingClientRect();
                        const relX = e.clientX - rect.left;
                        const relY = e.clientY - rect.top;
                        if (relX <= 170 && relY >= 82) {
                          const slotIdx = Math.max(0, Math.floor((relY - 82) / 84));
                          const slides = activeDoc.pptSlides ?? [];
                          const target = slides[Math.min(slides.length - 1, slotIdx)];
                          if (target) {
                            setSelectedSlideId(target.id);
                            setLinkedSelection((prev) =>
                              prev && prev.sectionId && prev.sectionId !== target.id ? null : prev
                            );
                          }
                        }
                      }
                    }
                  }}
                  onWheel={(e) => {
                    e.currentTarget.style.pointerEvents = 'none';
                    const now = Date.now();
                    const dt = now - lastWheelAtRef.current;
                    lastWheelAtRef.current = now;
                    const frameDeltaPx = e.deltaMode === 1 ? e.deltaY * 40 : e.deltaY;
                    const multiplier =
                      dt >= 25 && dt <= 350 ? Math.min(7.5, Math.max(2.5, dt / 16.6)) : 4.5;
                    iframeScrollTopRef.current = Math.max(
                      0,
                      iframeScrollTopRef.current + frameDeltaPx * multiplier
                    );
                  }}
                  onPointerMove={(e) => {
                    e.currentTarget.style.pointerEvents = 'none';
                    const vp = editorViewportRef.current;
                    if (!vp) return;
                    const rect = vp.getBoundingClientRect();
                    const relX = e.clientX - rect.left;
                    const relY = e.clientY - rect.top;
                    const xRatio = relX / Math.max(1, rect.width);
                    const now = Date.now();

                    // Track Google Slides left filmstrip thumbnail hover & click
                    if (activeDoc.docType === 'ppt' && relX <= 170 && relY >= 82) {
                      const slotIdx = Math.max(0, Math.floor((relY - 82) / 84));
                      lastPptFilmstripHoverRef.current = { slotIdx, lastSeenAt: now };
                      if (e.buttons === 1) {
                        const slides = activeDoc.pptSlides ?? [];
                        const target = slides[Math.min(slides.length - 1, slotIdx)];
                        if (target && target.id !== selectedSlideId) {
                          setSelectedSlideId(target.id);
                          setLinkedSelection((prev) =>
                            prev && prev.sectionId && prev.sectionId !== target.id ? null : prev
                          );
                        }
                      }
                    }

                    // Right-edge scrollbar drag tracking
                    if (e.buttons === 1 && xRatio > 0.94) {
                      const scrollRatio = Math.max(
                        0,
                        Math.min(1, (relY - 90) / Math.max(200, rect.height - 110))
                      );
                      iframeScrollTopRef.current = scrollRatio * 12000;
                      return;
                    }

                    // Case A: User is actively dragging (e.buttons === 1) to highlight a paragraph
                    if (e.buttons === 1) {
                      if (!iframeDragStartRef.current) {
                        iframeDragStartRef.current = lastHoverPosRef.current
                          ? {
                              x: lastHoverPosRef.current.x,
                              y: lastHoverPosRef.current.y,
                              time: lastHoverPosRef.current.time,
                            }
                          : { x: relX, y: relY, time: now };
                      }
                      const start = iframeDragStartRef.current;
                      const dist = Math.hypot(relX - start.x, relY - start.y);
                      if (dist >= 14 && relY > 110) {
                        const midY = Math.min(
                          Math.max(135, Math.round((start.y + relY) / 2)),
                          rect.height - 75
                        );
                        const resolved = resolveParagraphAtPosition(midY, rect.height);
                        setSelectionOrb({
                          visible: true,
                          topPx: midY,
                          leftPercent: 89,
                          linked: false,
                          sectionId: resolved.sectionId,
                          sectionLabel: resolved.sectionLabel,
                          snippetText: resolved.snippetText,
                          contextBefore: resolved.contextBefore,
                          contextAfter: resolved.contextAfter,
                          fullContextText: resolved.fullContextText,
                          blockIndex: resolved.blockIndex,
                        });
                      }
                      return;
                    }

                    // Case B: User just released mouse button (e.buttons === 0) after dragging across text inside the cross-origin iframe
                    const prev = lastHoverPosRef.current;
                    if (iframeDragStartRef.current) {
                      const start = iframeDragStartRef.current;
                      iframeDragStartRef.current = null;
                      const dist = Math.hypot(relX - start.x, relY - start.y);
                      if (dist >= 14 && relY > 110) {
                        const midY = Math.min(
                          Math.max(135, Math.round((start.y + relY) / 2)),
                          rect.height - 75
                        );
                        const resolved = resolveParagraphAtPosition(midY, rect.height);
                        setSelectionOrb({
                          visible: true,
                          topPx: midY,
                          leftPercent: 89,
                          linked: false,
                          sectionId: resolved.sectionId,
                          sectionLabel: resolved.sectionLabel,
                          snippetText: resolved.snippetText,
                          contextBefore: resolved.contextBefore,
                          contextAfter: resolved.contextAfter,
                          fullContextText: resolved.fullContextText,
                          blockIndex: resolved.blockIndex,
                        });
                        // Pre-warm visual selection resolution immediately when drag ends so clicking the orb is instant!
                        void startVisualSelectionResolution(midY);
                      }
                    } else if (
                      prev &&
                      document.activeElement === nativeIframeRef.current &&
                      prev.y > 110 &&
                      relY > 110 &&
                      prev.xRatio >= 0.14 &&
                      prev.xRatio <= 0.85 &&
                      xRatio >= 0.14 &&
                      xRatio <= 0.92
                    ) {
                      const elapsed = now - prev.time;
                      const dy = Math.abs(relY - prev.y);
                      const dx = Math.abs(relX - prev.x);
                      if (elapsed >= 180 && elapsed <= 12000 && (dy >= 18 || dx >= 50)) {
                        const midY = Math.min(
                          Math.max(135, Math.round((prev.y + relY) / 2)),
                          rect.height - 75
                        );
                        const resolved = resolveParagraphAtPosition(midY, rect.height);
                        setSelectionOrb({
                          visible: true,
                          topPx: midY,
                          leftPercent: 89,
                          linked: false,
                          sectionId: resolved.sectionId,
                          sectionLabel: resolved.sectionLabel,
                          snippetText: resolved.snippetText,
                          contextBefore: resolved.contextBefore,
                          contextAfter: resolved.contextAfter,
                          fullContextText: resolved.fullContextText,
                          blockIndex: resolved.blockIndex,
                        });
                        void startVisualSelectionResolution(midY);
                      }
                    }

                    lastHoverPosRef.current = { x: relX, y: relY, xRatio, time: now };
                  }}
                  className="absolute inset-x-0 bottom-14 top-28 z-10"
                />

                {/* 1.5B RIGHT-MARGIN BLANK SPACE SENSOR STRIP ("這個段落右邊空白處"): Detects cursor in the right margin next to any selected paragraph */}
                <div
                  aria-hidden="true"
                  onMouseMove={(e) => {
                    const vp = editorViewportRef.current;
                    if (!vp) return;
                    const rect = vp.getBoundingClientRect();
                    const relY = e.clientY - rect.top;
                    if (relY < 125 || relY > rect.height - 70) return;
                    if (!selectionOrb.visible) {
                      const midY = Math.min(Math.max(135, Math.round(relY)), rect.height - 75);
                      const resolved = resolveParagraphAtPosition(midY, rect.height);
                      setSelectionOrb({
                        visible: true,
                        topPx: midY,
                        leftPercent: 89,
                        linked: false,
                        sectionId: resolved.sectionId,
                        sectionLabel: resolved.sectionLabel,
                        snippetText: resolved.snippetText,
                        contextBefore: resolved.contextBefore,
                        contextAfter: resolved.contextAfter,
                        fullContextText: resolved.fullContextText,
                        blockIndex: resolved.blockIndex,
                      });
                    }
                  }}
                  style={{ left: '84%', width: '12%' }}
                  className="absolute bottom-16 top-32 z-10"
                />

                {/* 1.6 FLOATING SELECTION ORB ("會在這個段落右邊空白處的中間 會跑出一個小球"): Pure single orb in right margin blank space */}
                {selectionOrb.visible && (
                  <button
                    type="button"
                    onMouseEnter={() => {
                      // Local (non-Drive) documents: resolve the DOM selection early.
                      if (!selectionOrb.linked && !activeDoc?.driveItemId) {
                        void startVisualSelectionResolution(selectionOrb.topPx);
                      }
                    }}
                    onMouseDown={(e) => {
                      // Local documents keep their DOM selection. Google Docs needs the page to take focus
                      // so the clipboard can be read after the user copied inside the Docs iframe.
                      if (!activeDoc?.driveItemId) e.preventDefault();
                    }}
                    onClick={() => void handleLinkSelectionOrbToSprite()}
                    title={
                      activeDoc?.docType === 'ppt'
                        ? linkedSelection?.targetElementIds?.length
                          ? `已連結此頁 ${linkedSelection.targetElementIds.length} 個框選區塊（點擊聚焦輸入框）`
                          : `點擊鎖定目前投影片「${currentTargetInfo.label ?? '此頁內容'}」交由右側協作助手修改`
                        : activeDoc?.driveItemId
                        ? `先在文件中選取文字並按 ${copyKeyLabel}，再點我`
                        : '連結協作助手修改此段落（包含前後文脈絡）'
                    }
                    style={{
                      top: `${selectionOrb.topPx}px`,
                      left: `${selectionOrb.leftPercent}%`,
                      transform: 'translate(-50%, -50%)',
                    }}
                    className={`pointer-events-auto absolute z-40 flex h-8 w-8 items-center justify-center rounded-full border border-white/80 text-white shadow-lg transition-all duration-150 hover:scale-105 active:scale-95 ${
                      selectionOrb.linked
                        ? 'bg-[#047857] ring-2 ring-[#047857]/25'
                        : 'bg-td-blue ring-2 ring-td-blue/25'
                    }`}
                  >
                    <span className="relative flex items-center justify-center">
                      {selectionOrb.linked ? (
                        <svg viewBox="0 0 16 16" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2">
                          <path strokeLinecap="round" strokeLinejoin="round" d="M3.5 8.5l3 3 6-6.5" />
                        </svg>
                      ) : (
                        <svg viewBox="0 0 16 16" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="1.8">
                          <path strokeLinecap="round" strokeLinejoin="round" d="M6.5 9.5l3-3M5.5 7L4 8.5a2.12 2.12 0 003 3L8.5 10M10.5 9L12 7.5a2.12 2.12 0 00-3-3L7.5 6" />
                        </svg>
                      )}
                    </span>
                  </button>
                )}
              </div>
            );
          })()}

          {/* CENTER COLUMN BOTTOM COMPOSER: Codex-style floating composer card on unified canvas background (#f9fbfd) */}
          <div className="bg-[#f9fbfd] px-4 pb-2.5 pt-1.5">
            <div className="mx-auto max-w-3xl">
              {linkedSelection?.anchor && (
                <div className="mb-2 rounded-card border border-td-border bg-white px-3 py-2 text-xs shadow-card">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="inline-flex shrink-0 items-center gap-1 rounded bg-td-blue-dark px-2 py-0.5 text-[11px] font-medium text-white">
                      <span>已連結段落</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => setLinkedChipExpanded((v) => !v)}
                      title={linkedChipExpanded ? '收合原文' : '展開查看連結的原文'}
                      className="flex min-w-0 flex-1 items-center gap-1 text-left text-slate-700 hover:text-slate-900"
                    >
                      <span className="shrink-0 font-semibold">{linkedSelection.label}</span>
                      {linkedSelection.ordinalInSection ? (
                        <span className="shrink-0 text-slate-500">・第 {linkedSelection.ordinalInSection} 段</span>
                      ) : null}
                      <span className="truncate text-slate-500">
                        ・「{previewSnippet(linkedSelection.snippetText)}」（{countVisibleChars(linkedSelection.snippetText)} 字）
                      </span>
                      <span className="shrink-0 text-slate-400">{linkedChipExpanded ? '▴' : '▾'}</span>
                    </button>
                    {isResolvingVisualSelection && (
                      <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-td-blue" />
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        clearLinkedSelection();
                        setSelectionOrb((prev) => ({ ...prev, visible: false }));
                      }}
                      className="shrink-0 rounded-md px-2 py-0.5 text-[11px] font-medium text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                      title="解除段落連結"
                    >
                      取消連結 ×
                    </button>
                  </div>
                  {linkedSelection.partial && (
                    <p className="mt-1 text-[11px] text-slate-500">已選取部分文字，將改寫整段並保留未選取部分。</p>
                  )}
                  {linkedChipExpanded && (
                    <p className="mt-1.5 max-h-40 overflow-y-auto whitespace-pre-wrap rounded-md bg-[#F8FAFC] px-2.5 py-2 text-sm leading-relaxed text-slate-700">
                      {linkedSelection.snippetText}
                    </p>
                  )}
                </div>
              )}
              {linkedSelection && !linkedSelection.anchor && (
                <div className="mb-2 flex flex-col gap-1.5 rounded-card border border-td-border bg-white px-3 py-2 text-xs shadow-card">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 flex-1 items-center gap-2">
                      <span className="inline-flex shrink-0 items-center gap-1 rounded bg-td-blue-dark px-2 py-0.5 text-[11px] font-medium text-white">
                        <span>已連結段落與前後文</span>
                      </span>
                      {isResolvingVisualSelection && (
                        <span className="inline-flex shrink-0 items-center gap-1 rounded border border-blue-200 bg-[#EFF6FF] px-2 py-0.5 text-[10.5px] font-medium text-td-blue">
                          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-td-blue" />
                          <span>同步選取文字中…</span>
                        </span>
                      )}
                      {typeof linkedSelection.blockIndex === 'number' &&
                      allDocSemanticBlocks.length > 0 ? (
                        <select
                          value={linkedSelection.blockIndex}
                          onChange={(e) =>
                            selectSemanticBlockByGlobalIndex(Number(e.target.value))
                          }
                          title="切換目前鎖定的文件段落（自動載入該段前後文）"
                          className="max-w-[240px] truncate rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-xs font-semibold text-slate-800 focus:border-slate-400 focus:bg-white focus:outline-none"
                        >
                          {allDocSemanticBlocks.map((b) => (
                            <option key={b.globalIndex} value={b.globalIndex}>
                              {b.sectionLabel}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <span className="shrink-0 font-semibold text-slate-800">
                          {linkedSelection.label}：
                        </span>
                      )}
                      <input
                        type="text"
                        value={linkedSelection.snippetText}
                        onChange={(e) => {
                          const val = e.target.value;
                          const matched = matchTextInActiveDocumentWithContext(val);
                          if (matched) {
                            setLinkedSelection({
                              sectionId: matched.sectionId,
                              label: matched.sectionLabel,
                              snippetText: val,
                              contextBefore: matched.contextBefore,
                              contextAfter: matched.contextAfter,
                              fullContextText: matched.fullContextText,
                              blockIndex: matched.blockIndex,
                            });
                          } else {
                            setLinkedSelection((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    snippetText: val,
                                    fullContextText: [
                                      prev.contextBefore
                                        ? `【前文脈絡】\n${prev.contextBefore}`
                                        : '',
                                      `【框選段落】\n${val}`,
                                      prev.contextAfter
                                        ? `【後文脈絡】\n${prev.contextAfter}`
                                        : '',
                                    ]
                                      .filter(Boolean)
                                      .join('\n\n'),
                                  }
                                : null
                            );
                          }
                        }}
                        placeholder="可在此確認或調整框選的目標段落文字…"
                        className="min-w-0 flex-1 truncate rounded-md border border-slate-200 bg-slate-50/70 px-2 py-0.5 text-xs text-slate-700 focus:border-slate-400 focus:bg-white focus:outline-none"
                      />
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      {typeof linkedSelection.blockIndex === 'number' &&
                        allDocSemanticBlocks.length > 1 && (
                          <>
                            <button
                              type="button"
                              disabled={linkedSelection.blockIndex <= 0}
                              onClick={() =>
                                selectSemanticBlockByGlobalIndex(
                                  Math.max(0, (linkedSelection.blockIndex ?? 0) - 1)
                                )
                              }
                              className="rounded-md border border-slate-200 px-1.5 py-0.5 text-[10px] font-medium text-slate-600 hover:bg-slate-100 disabled:opacity-40"
                              title="切換至上一段落"
                            >
                              ◀ 上一段
                            </button>
                            <button
                              type="button"
                              disabled={
                                linkedSelection.blockIndex >= allDocSemanticBlocks.length - 1
                              }
                              onClick={() =>
                                selectSemanticBlockByGlobalIndex(
                                  Math.min(
                                    allDocSemanticBlocks.length - 1,
                                    (linkedSelection.blockIndex ?? 0) + 1
                                  )
                                )
                              }
                              className="rounded-md border border-slate-200 px-1.5 py-0.5 text-[10px] font-medium text-slate-600 hover:bg-slate-100 disabled:opacity-40"
                              title="切換至下一段落"
                            >
                              下一段 ▶
                            </button>
                          </>
                        )}
                      <button
                        type="button"
                        onClick={() => {
                          setLinkedSelection(null);
                          setSelectionOrb((prev) => ({ ...prev, linked: false, visible: false }));
                          setScopeMode('whole_doc');
                        }}
                        className="shrink-0 rounded-lg px-2 py-0.5 text-[11px] font-medium text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                        title="解除框選段落連結"
                      >
                        取消連結 ×
                      </button>
                    </div>
                  </div>
                  {(linkedSelection.contextBefore || linkedSelection.contextAfter) && (
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 border-t border-slate-100 pt-1 text-[10.5px] text-slate-400">
                      {linkedSelection.contextBefore && (
                        <span className="max-w-[46%] truncate">
                          <strong className="font-semibold text-slate-500">前文：</strong>
                          {linkedSelection.contextBefore.replace(/\s+/g, ' ')}
                        </span>
                      )}
                      {linkedSelection.contextAfter && (
                        <span className="max-w-[46%] truncate">
                          <strong className="font-semibold text-slate-500">後文：</strong>
                          {linkedSelection.contextAfter.replace(/\s+/g, ' ')}
                        </span>
                      )}
                    </div>
                  )}
                </div>
              )}

              {stagedRefFiles.length > 0 && (
                <div className="mb-2 flex flex-wrap items-center gap-1.5">
                  {stagedRefFiles.map((rf) => (
                    <span
                      key={rf.id}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 shadow-2xs"
                    >
                      {rf.mimeType.startsWith('image/') && rf.base64Data && (
                        <img
                          src={`data:${rf.mimeType};base64,${rf.base64Data}`}
                          alt={rf.name}
                          className="h-7 w-7 rounded object-cover ring-1 ring-slate-200"
                        />
                      )}
                      <span>參考資料：{rf.name}</span>
                      <span className="text-[10px] text-slate-400">({rf.kindLabel})</span>
                      <button
                        type="button"
                        onClick={() =>
                          setStagedRefFiles((prev) => prev.filter((item) => item.id !== rf.id))
                        }
                        className="ml-0.5 rounded px-1 text-slate-400 hover:bg-slate-100 hover:text-rose-600"
                        title="移除此參考資料"
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              )}

              {editingUserMsgId && (
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-indigo-200 bg-indigo-50/85 px-3 py-1.5 text-xs font-medium text-indigo-900 shadow-2xs">
                  <span>正在重新編輯先前訊息，修改後送出將重新請協作助手處理</span>
                  <button
                    type="button"
                    onClick={handleCancelEditUserMessage}
                    className="font-semibold text-indigo-700 underline hover:text-rose-600"
                  >
                    取消編輯
                  </button>
                </div>
              )}

              {promptQueue.length > 0 && (
                <div className="mb-2 space-y-1.5 rounded-xl border border-amber-200/90 bg-amber-50/75 px-3 py-2 text-xs text-slate-700 shadow-2xs">
                  <div className="flex items-center justify-between font-semibold text-amber-800">
                    <span className="flex items-center gap-1.5">
                      <span className="inline-block h-2 w-2 rounded-full bg-amber-500" />
                      <span>待執行佇列（{promptQueue.length} 筆 · 等待當前分析完成後依序開始）</span>
                    </span>
                  </div>
                  {promptQueue.map((qItem, idx) => (
                    <div
                      key={qItem.id}
                      className="flex items-center justify-between gap-2 rounded-lg bg-white/95 px-2.5 py-1.5 ring-1 ring-amber-200/80"
                    >
                      <div className="min-w-0 flex-1 truncate">
                        <span className="mr-1.5 rounded bg-amber-100 px-1.5 py-0.5 font-mono text-[10px] font-bold text-amber-800">
                          佇列 #{idx + 1}
                        </span>
                        {qItem.linkedSelectionSnapshot?.label && (
                          <span className="mr-1.5 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">
                            {qItem.linkedSelectionSnapshot.label}
                          </span>
                        )}
                        <span className="font-medium text-slate-800">{qItem.text}</span>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          setPromptQueue((prev) => prev.filter((item) => item.id !== qItem.id))
                        }
                        className="shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium text-slate-400 hover:bg-slate-100 hover:text-rose-600"
                        title="從佇列移除此筆指令"
                      >
                        移除 ×
                      </button>
                    </div>
                  ))}
                </div>
              )}

              <ChatComposer
                inputRef={composerTextareaRef}
                value={composerInput}
                onChange={setComposerInput}
                onSend={(overrideText) => void handleSendPrompt(overrideText)}
                onFilesSelected={(files) => void stageReferenceFiles(files)}
                disabled={false}
                pending={false}
                sendDisabled={!composerInput.trim() && stagedRefFiles.length === 0}
                sendTitle={
                  isAiWriting
                    ? '當前正在分析中，送出後將排入佇列並於當前任務完成後自動開始'
                    : undefined
                }
                placeholder={
                  isAiWriting
                    ? linkedSelection
                      ? `正在分析中，可繼續針對「${linkedSelection.label}」輸入下一條指令（送出後自動排入佇列）…`
                      : '正在分析中，您可繼續輸入下一條指令（按 Enter 送出並排入佇列）…'
                    : linkedSelection
                    ? `針對已連結的「${linkedSelection.label}」輸入修改需求…（按 Enter 傳送）`
                    : activeDoc.docType === 'ppt'
                    ? `針對目前「${currentTargetInfo.label ?? '此頁投影片'}」輸入修改指令（如：把這頁字體跟字級放大），或點上方「框選此頁內容」…`
                    : '與協作助手討論，或把檔案拖進來…（按 Enter 傳送）'
                }
                sendLabel={isAiWriting ? '排入佇列' : '傳送'}
                modelLabel={coauthorModelLabel}
                quickPrompts={PROJECT_QUICK_PROMPTS}
              />
            </div>
          </div>
        </div>

        {/* RIGHT COLLABORATION ASSISTANT (協作助手):
            Supports BOTH 圖一 (Codex 懸浮小視窗模式 'floating') and 圖三 (Codex 並排分欄模式 'split') */}
        {!spriteMinimized && (
          <aside
            aria-label="協作助手"
            onDragOver={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setIsDraggingOverChat(true);
            }}
            onDragLeave={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setIsDraggingOverChat(false);
            }}
            onDrop={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setIsDraggingOverChat(false);
              void stageReferenceFiles(e.dataTransfer.files);
            }}
            style={
              spriteLayoutMode === 'floating'
                ? {
                    width: `${spriteWidth}px`,
                    maxHeight: `${spriteFloatingHeight}px`,
                  }
                : {
                    width: `${spriteWidth}px`,
                  }
            }
            className={
              spriteLayoutMode === 'floating'
                ? `absolute right-4 top-3 z-30 flex flex-col overflow-hidden rounded-2xl border bg-white/95 shadow-[0_12px_36px_rgba(15,23,42,0.09)] backdrop-blur-md transition-shadow duration-200 ${
                    spriteSignalFlash
                      ? 'border-slate-400 ring-2 ring-slate-400/30'
                      : isDraggingOverChat
                      ? 'border-td-blue ring-2 ring-td-blue/30'
                      : 'border-slate-200/85'
                  } ${isResizingSprite ? 'select-none' : ''}`
                : `relative flex shrink-0 flex-col overflow-hidden border-l bg-white transition-colors duration-200 ${
                    spriteSignalFlash
                      ? 'border-slate-400'
                      : isDraggingOverChat
                      ? 'border-td-blue bg-blue-50/10'
                      : 'border-slate-200/80'
                  } ${isResizingSprite ? 'select-none' : ''}`
            }
          >
            {/* Left-edge invisible hairline drag handle to resize width (no protruding pill, highlights softly on hover like 圖三) */}
            <div
              role="separator"
              aria-orientation="vertical"
              title="左右拖曳調整協作助手寬度"
              onMouseDown={startSpriteResize}
              className="group absolute bottom-0 left-0 top-0 z-40 w-2 cursor-ew-resize"
            >
              <span className="absolute inset-y-0 left-0 w-[2px] bg-transparent transition-colors group-hover:bg-slate-300/90 group-active:bg-slate-400" />
            </div>

            {/* Bottom-edge invisible drag handle when in floating card mode (圖一) */}
            {spriteLayoutMode === 'floating' && (
              <div
                role="separator"
                aria-orientation="horizontal"
                title="上下拖曳調整懸浮視窗高度"
                onMouseDown={startSpriteHeightResize}
                className="group absolute inset-x-0 bottom-0 z-40 h-2 cursor-ns-resize"
              >
                <span className="mx-auto mt-0.5 block h-0.5 w-8 rounded-full bg-transparent transition-colors group-hover:bg-slate-300" />
              </div>
            )}

            {/* Codex-style Clean Light Header (matches 圖一 card header & 圖三 split-pane header) */}
            <div className="flex h-12 shrink-0 items-center justify-between border-b border-slate-100 bg-white/95 px-4">
              <div className="flex min-w-0 items-center gap-2">
                <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-emerald-500" />
                <p className="truncate text-base font-bold text-slate-800">協作助手</p>
                {linkedSelection && (
                  <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-600">
                    已連結段落
                  </span>
                )}
              </div>

              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  onClick={() =>
                    setSpriteLayoutMode((prev) => (prev === 'floating' ? 'split' : 'floating'))
                  }
                  title={
                    spriteLayoutMode === 'floating'
                      ? '切換為並排分欄模式（如圖三，固定於右側並排）'
                      : '切換為懸浮小視窗模式（如圖一，懸浮於右上角不壓縮文件寬度）'
                  }
                  className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-sm font-medium text-slate-500 transition hover:bg-slate-100 hover:text-slate-800"
                >
                  {spriteLayoutMode === 'floating' ? (
                    <>
                      <svg className="h-4 w-4" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
                        <rect x="2" y="2.5" width="12" height="11" rx="2" />
                        <line x1="9.5" y1="2.5" x2="9.5" y2="13.5" />
                      </svg>
                      <span>並排</span>
                    </>
                  ) : (
                    <>
                      <svg className="h-4 w-4" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
                        <rect x="2" y="2.5" width="12" height="11" rx="2" />
                        <rect x="7.5" y="4.5" width="4.5" height="5" rx="1" fill="currentColor" fillOpacity="0.15" />
                      </svg>
                      <span>懸浮</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setSpriteMinimized(true)}
                  title="收合協作助手"
                  className="rounded-lg px-2.5 py-1 text-sm font-medium text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
                >
                  收合
                </button>
              </div>
            </div>

            {/* Codex-style subtle metadata / status strip (like 圖一 syncdrive_t3 summary row) */}
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-100/90 bg-slate-50/50 px-4 py-2 text-sm text-slate-500">
              <span className="truncate font-semibold text-slate-600">{activeDoc.title}</span>
              <span className="shrink-0 rounded-full bg-indigo-50 px-2 py-0.5 font-mono text-xs font-semibold text-indigo-700">
                {activeDoc.docType === 'ppt'
                  ? linkedSelection?.targetElementIds?.length
                    ? `第 ${currentTargetInfo.slideNumber ?? 1} 頁（框選 ${linkedSelection.targetElementIds.length} 處）`
                    : `鎖定第 ${currentTargetInfo.slideNumber ?? 1} 頁`
                  : scopeMode === 'target_region'
                  ? '區段鎖定'
                  : '全文件協作'}
              </span>
            </div>

            <div className="flex-1 space-y-3 overflow-y-auto p-4 text-base">
              {messages.slice(-10).map((m) => (
                <div
                  key={m.id}
                  className={`rounded-xl p-3 leading-relaxed ${
                    m.role === 'user'
                      ? `ml-4 bg-slate-100 text-slate-800 ${
                          editingUserMsgId === m.id ? 'ring-2 ring-indigo-300' : ''
                        }`
                      : m.refusedCompanyAdmin
                      ? 'border border-amber-200/80 bg-amber-50/70 text-slate-800'
                      : m.linkedSnippet
                      ? 'border border-slate-200 bg-slate-50/70 text-slate-800'
                      : 'text-slate-700'
                  }`}
                >
                    <div className="mb-1.5 flex items-center justify-between text-xs text-slate-400">
                      <span className="font-semibold text-slate-500">
                        {m.role === 'user' ? '您' : '協作助手'}
                      </span>
                      <div className="flex items-center gap-1.5">
                        {m.role === 'assistant' && m.writeResult?.status === 'applied' && (
                          <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[11px] font-bold text-emerald-700">
                            已更新文件
                          </span>
                        )}
                        {m.role === 'assistant' && m.writeResult && m.writeResult.status !== 'applied' && (
                          <span className="rounded bg-rose-100 px-1.5 py-0.5 text-[11px] font-bold text-rose-700">
                            未寫入文件
                          </span>
                        )}
                        <span>{m.timestamp}</span>
                      </div>
                    </div>
                  {m.linkedSnippet && (
                    <div
                      className="mb-1.5 flex min-w-0 items-center gap-1.5 text-xs text-slate-500"
                      title={m.linkedSnippet.text}
                    >
                      <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">段落</span>
                      <span className="shrink-0 font-semibold text-slate-600">{m.linkedSnippet.label}</span>
                      <span className="truncate">「{previewSnippet(m.linkedSnippet.text, 24)}」</span>
                    </div>
                  )}
                  {m.attachments && m.attachments.length > 0 && (
                    <div className="mb-2 flex flex-wrap gap-1.5">
                      {m.attachments.map((att, idx) => (
                        <span
                          key={idx}
                          className="inline-flex items-center gap-1.5 rounded-md bg-slate-200/70 px-2.5 py-1 text-xs font-medium text-slate-700"
                        >
                          {att.previewDataUrl && (
                            <img
                              src={att.previewDataUrl}
                              alt={att.name}
                              className="h-7 w-7 rounded object-cover ring-1 ring-slate-300"
                            />
                          )}
                          <span>參考資料：{att.name}</span>
                          <span className="opacity-75">({att.kindLabel})</span>
                        </span>
                      ))}
                    </div>
                  )}
                  {m.role === 'assistant' && m.webSearch && (
                    <div className="mb-2 rounded-lg border border-sky-200/80 bg-sky-50/70 px-2.5 py-1.5 text-xs text-sky-900">
                      <div className="flex flex-wrap items-center gap-1 font-semibold text-sky-800">
                        <span>Google 網路即時檢索</span>
                        {m.webSearch.queries.length > 0 && (
                          <span className="truncate font-normal text-sky-700">
                            · {m.webSearch.queries.slice(0, 2).join('、')}
                          </span>
                        )}
                      </div>
                      {m.webSearch.sources.length > 0 && (
                        <div className="mt-1 flex flex-wrap gap-1.5">
                          {m.webSearch.sources.map((src, sIdx) => (
                            <a
                              key={sIdx}
                              href={src.uri}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center rounded bg-white px-2 py-0.5 text-[11px] font-medium text-sky-700 underline-offset-2 ring-1 ring-sky-200 hover:underline"
                            >
                              {src.title}
                            </a>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                  {m.role === 'assistant' && m.graphRetrieval && !m.webSearch && (
                    <div className="mb-2 rounded-lg border border-slate-200/80 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-600">
                      <div className="flex flex-wrap items-center gap-1 font-semibold text-slate-700">
                        <span>
                          Graphify 圖譜檢索（{m.graphRetrieval.totalNodes} 節點）
                        </span>
                        {m.graphRetrieval.autoOptimized && (
                          <span className="rounded bg-emerald-600 px-1.5 py-0.5 text-[11px] font-semibold text-white">
                            已動態優化索引
                          </span>
                        )}
                      </div>
                      {m.graphRetrieval.matchedFileNames.length > 0 && (
                        <div className="mt-0.5 truncate text-xs text-slate-500">
                          關聯歷史檔：{m.graphRetrieval.matchedFileNames.slice(0, 2).join('、')}
                        </div>
                      )}
                    </div>
                  )}
                  <div className="whitespace-pre-wrap">{m.text.replace(/\*\*/g, '')}</div>
                  {m.role === 'assistant' && m.historicalLocations && m.historicalLocations.length > 0 && (
                    <div className="mt-2.5 rounded-xl border border-indigo-200/80 bg-indigo-50/60 p-2.5">
                      <div className="mb-1.5 flex items-center justify-between gap-2 text-[11px] font-bold text-indigo-900">
                        <span>歷史文件整理位置（點擊直接導引）</span>
                        {onSwitchToHistoryTab && (
                          <button
                            type="button"
                            onClick={onSwitchToHistoryTab}
                            className="rounded bg-white px-2 py-0.5 text-[10px] font-bold text-indigo-700 ring-1 ring-indigo-200 transition hover:bg-indigo-600 hover:text-white"
                          >
                            歷史文件總覽 →
                          </button>
                        )}
                      </div>
                      <div className="space-y-1.5">
                        {m.historicalLocations.map((loc, lIdx) => (
                          <div
                            key={`${loc.projectId}-${loc.fileId ?? lIdx}`}
                            className="flex flex-col gap-1.5 rounded-lg border border-indigo-100 bg-white p-2 text-xs shadow-2xs"
                          >
                            <div className="font-semibold text-slate-800">
                              {loc.historyPath}
                            </div>
                            <button
                              type="button"
                              onClick={() => {
                                if (onNavigateToHistoryLocation) {
                                  onNavigateToHistoryLocation({
                                    projectId: loc.projectId,
                                    year: loc.year,
                                    fileId: loc.fileId,
                                  });
                                } else {
                                  onSwitchToHistoryTab?.();
                                }
                              }}
                              className="self-start rounded-md bg-td-blue px-2.5 py-1 text-[11px] font-bold text-white shadow-2xs transition hover:bg-td-blue-dark"
                            >
                              {loc.fileId && loc.kind === 'file'
                                ? '前往歷史文件並預覽 →'
                                : '前往此歷史專案位置 →'}
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                  {m.role === 'assistant' && m.suggestedOptions && m.suggestedOptions.length > 0 && (
                    <div className="mt-2.5 border-t border-slate-100 pt-2">
                      <div className="mb-1.5 text-[11px] font-semibold text-slate-500">
                        您可以點選以下選項繼續詢問：
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {m.suggestedOptions.map((opt, oIdx) => (
                          <button
                            key={`${m.id}-sopt-${oIdx}`}
                            type="button"
                            onClick={() => void handleSendPrompt(opt)}
                            className="rounded-lg border border-indigo-200 bg-indigo-50/70 px-2.5 py-1 text-left text-[11px] font-semibold text-indigo-800 transition hover:border-indigo-400 hover:bg-indigo-100"
                          >
                            {opt} →
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                  {m.role === 'assistant' && m.editResult && (
                    <EditResultPanel
                      edit={m.editResult}
                      onRevert={() => void revertEdit(m.id)}
                    />
                  )}
                  {m.role === 'assistant' && m.selectionConfirm && (
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      {m.selectionConfirm.resolved ? (
                        <span className="text-xs text-slate-400">
                          {m.selectionConfirm.resolved === 'kept' ? '已沿用這段' : '請重新複製'}
                        </span>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => resolveSelectionConfirm(m.id, 'kept')}
                            className="rounded-lg bg-slate-800 px-3 py-1 text-xs font-semibold text-white hover:bg-slate-700"
                          >
                            沿用
                          </button>
                          <button
                            type="button"
                            onClick={() => resolveSelectionConfirm(m.id, 'recopy')}
                            className="rounded-lg border border-slate-300 px-3 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                          >
                            我重新複製
                          </button>
                        </>
                      )}
                    </div>
                  )}
                  {m.role === 'assistant' && m.needsDriveAuthButton && (
                    <div className="mt-2.5">
                      <button
                        type="button"
                        onClick={() => openDriveWriteAuthPopup()}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-td-blue px-3 py-1.5 text-xs font-bold text-white shadow-xs transition hover:bg-td-blue-dark"
                      >
                        <span>授權 Google 文件</span>
                      </button>
                    </div>
                  )}
                  {m.generatedImages && m.generatedImages.length > 0 && (
                    <div className="mt-2.5 space-y-2">
                      {m.generatedImages.map((img, iIdx) => (
                        <div
                          key={iIdx}
                          className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-2xs"
                        >
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={img.dataUrl}
                            alt={img.caption}
                            className="h-auto w-full object-cover"
                          />
                          <div className="flex items-center justify-between gap-2 bg-slate-50 px-3 py-2 text-sm text-slate-700">
                            <span className="truncate font-semibold">{img.caption}</span>
                            {img.insertedInDoc && (
                              <span className="shrink-0 rounded bg-emerald-100 px-2 py-0.5 text-xs font-bold text-emerald-700">
                                已插入文件段落下方
                              </span>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                  {m.role === 'assistant' && renderAssistantActionBar(m)}
                  {m.role === 'user' && renderUserActionBar(m, 'inside')}
                </div>
              ))}

              {isAiWriting && renderClaudeThinkingBanner(true)}

              {promptQueue.length > 0 && (
                <div className="space-y-2.5">
                  {promptQueue.map((qItem, idx) => (
                    <div
                      key={qItem.id}
                      className="ml-4 rounded-xl border border-dashed border-amber-300 bg-amber-50/60 p-3 leading-relaxed text-slate-800"
                    >
                      <div className="mb-1.5 flex items-center justify-between gap-2 text-xs">
                        <span className="inline-flex items-center gap-1.5 font-semibold text-amber-700">
                          <span className="inline-block h-2 w-2 rounded-full bg-amber-500" />
                          <span>您 · 佇列中 #{idx + 1}（等待當前完成後開始）</span>
                        </span>
                        <div className="flex items-center gap-2">
                          <span className="text-slate-400">{qItem.timestamp}</span>
                          <button
                            type="button"
                            onClick={() =>
                              setPromptQueue((prev) => prev.filter((item) => item.id !== qItem.id))
                            }
                            className="rounded px-1.5 py-0.5 text-xs font-medium text-slate-500 hover:bg-amber-100/80 hover:text-rose-600"
                            title="取消此筆佇列指令"
                          >
                            取消 ×
                          </button>
                        </div>
                      </div>
                      {qItem.linkedSelectionSnapshot && (
                        <div className="mb-2 rounded-md border border-amber-200/80 bg-white/90 px-2.5 py-1.5 text-xs text-slate-600">
                          <span className="font-semibold text-slate-700">
                            鎖定段落：{qItem.linkedSelectionSnapshot.label}
                          </span>
                        </div>
                      )}
                      <div className="whitespace-pre-wrap text-base">{qItem.text}</div>
                    </div>
                  ))}
                </div>
              )}
              <div ref={spriteEndRef} />
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}

function EditResultPanel({
  edit,
  onRevert,
}: {
  edit: NonNullable<ChatMessage['editResult']>;
  onRevert: () => void;
}) {
  const [showDiff, setShowDiff] = useState(false);
  const beforeCount = countVisibleChars(edit.before);
  const afterCount = countVisibleChars(edit.after);
  const delta = afterCount - beforeCount;
  const parts = useMemo(
    () => (showDiff ? diffSentences(edit.before, edit.after) : []),
    [showDiff, edit.before, edit.after]
  );
  return (
    <div className="mt-2 rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs text-slate-600">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="font-semibold text-slate-700">{edit.label}</span>
        <span>
          {beforeCount} → {afterCount} 字（{delta >= 0 ? `+${delta}` : delta}）
        </span>
        <span className="flex-1" />
        <button
          type="button"
          onClick={() => setShowDiff((v) => !v)}
          className="rounded-md border border-slate-200 px-2 py-0.5 font-medium text-slate-700 hover:bg-slate-100"
        >
          {showDiff ? '收合差異' : '查看差異'}
        </button>
        <button
          type="button"
          disabled={edit.reverted || edit.reverting}
          onClick={onRevert}
          className="rounded-md border border-slate-200 px-2 py-0.5 font-medium text-slate-700 hover:bg-slate-100 disabled:cursor-default disabled:opacity-50"
        >
          {edit.reverted ? '已復原' : edit.reverting ? '復原中…' : '復原'}
        </button>
      </div>
      {edit.revertError && <p className="mt-1.5 text-rose-600">{edit.revertError}</p>}
      {showDiff && (
        <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-slate-700">
          {parts.map((part, i) =>
            part.type === 'same' ? (
              <span key={i}>{part.text}</span>
            ) : part.type === 'added' ? (
              <ins key={i} className="rounded-sm bg-emerald-100 text-emerald-900 no-underline">
                {part.text}
              </ins>
            ) : (
              <del key={i} className="rounded-sm bg-rose-100 text-rose-800">
                {part.text}
              </del>
            )
          )}
        </p>
      )}
    </div>
  );
}
