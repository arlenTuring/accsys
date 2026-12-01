import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export type CoAuthorSkillId =
  | 'word-docx-specialist'
  | 'ppt-slides-specialist'
  | 'excel-sheets-specialist';

export interface LoadedCoAuthorSkill {
  id: CoAuthorSkillId;
  name: string;
  source: string;
  rawMarkdown: string;
}

const SKILL_PATHS: Record<CoAuthorSkillId, string> = {
  'word-docx-specialist': join(
    process.cwd(),
    '.cursor',
    'skills',
    'word-docx-specialist',
    'SKILL.md'
  ),
  'ppt-slides-specialist': join(
    process.cwd(),
    '.cursor',
    'skills',
    'ppt-slides-specialist',
    'SKILL.md'
  ),
  'excel-sheets-specialist': join(
    process.cwd(),
    '.cursor',
    'skills',
    'excel-sheets-specialist',
    'SKILL.md'
  ),
};

let cachedSkills: Record<CoAuthorSkillId, LoadedCoAuthorSkill> | null = null;

function stripYamlFrontmatter(markdown: string): string {
  return markdown.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n*/u, '').trim();
}

export function getLoadedCoAuthorSkills(): Record<CoAuthorSkillId, LoadedCoAuthorSkill> {
  if (cachedSkills) return cachedSkills;

  const loadOne = (id: CoAuthorSkillId, fallbackBody: string, source: string): LoadedCoAuthorSkill => {
    const filePath = SKILL_PATHS[id];
    try {
      if (existsSync(filePath)) {
        const raw = readFileSync(filePath, 'utf8');
        const body = stripYamlFrontmatter(raw);
        if (body.length > 0) {
          return { id, name: id, source, rawMarkdown: body };
        }
      }
    } catch {
      // Fall back to compiled skill spec when running in an isolated container without .cursor/
    }
    return { id, name: id, source, rawMarkdown: fallbackBody };
  };

  cachedSkills = {
    'word-docx-specialist': loadOne(
      'word-docx-specialist',
      `# Word (.docx) & Google Docs Specialist Skill
- 使用標準標題階層（HEADING_1 16pt / HEADING_2 14pt / HEADING_3 12.5pt）並設定 keepWithNext 防止標題孤行斷頁。
- 建立或重整目錄（目 錄／圖目錄）時嚴禁用 write_word_section 手打純文字假目錄；必須呼叫 build_word_toc（google-docs-mcp docs_build_clickable_toc），自動套用標題階層取得 headingId 並綁定原生內部跳轉連結（link.headingId 點擊即跳轉）與階層縮排（0pt/18pt/36pt）。
- 正式中文計畫書內文預設 1.5 倍行距、敘述段落首行縮排 2 字元（2em）；標題、清單條列、圖表說明與資料來源維持首行 0 縮排。
- 嚴禁使用軟換行（\\u000b）偽造分段，嚴禁輸出 ** 或 ### 等 Markdown 符號。`,
      'anthropics/skills@docx + Google Docs MCP (docsmcp.googleapis.com)'
    ),
    'ppt-slides-specialist': loadOne(
      'ppt-slides-specialist',
      `# Presentation (.pptx) & Google Slides Specialist Skill
- 金字塔原則（一頁一重點）：投影片主標題精準傳達該頁核心結論，標題結尾嚴禁加上句號（。或 .）。
- 嚴控版面密度防止溢位：每頁重點以 3～5 點為原則（每點精煉、前綴關鍵標籤如「核心效益：…」），詳細口頭講稿寫入 speakerNotes（講者備忘稿），不在投影片塞滿長篇段落。
- 字級對比與安全字型：主標題 36–44pt 粗體、副標／區塊標題 20–24pt、內文 14–18pt（內文字級嚴禁低於 14pt，小字註記嚴禁低於 10pt）；優先使用 Noto Sans TC、Calibri、Arial、Times New Roman，嚴禁預設使用 Aptos。
- 對齊與項目符號規範：內文與條列一律靠左對齊（僅封面或大數字指標置中）；bullets 陣列內直接輸出純文字，嚴禁手動加上「•」、「-」、「*」符號以免與投影片原生項目符號重複。`,
      'anthropics/skills@pptx + Google Slides MCP (slidesmcp.googleapis.com)'
    ),
    'excel-sheets-specialist': loadOne(
      'excel-sheets-specialist',
      `# Excel (.xlsx) & Google Sheets Specialist Skill
- 透過 google-sheets-mcp（write_excel_rows -> sheets_write_rows）以 USER_ENTERED 模式直接寫入雲端試算表。
- 統計與加總優先使用原生動態公式（如 =SUM(C2:C15)、=AVERAGE(...)），數值欄使用純數字字串避免 #VALUE!。`,
      'anthropics/skills@xlsx + Google Sheets MCP (sheetsmcp.googleapis.com)'
    ),
  };

  return cachedSkills;
}

/**
 * Static, deterministic skill & Google Workspace MCP instruction block appended to `systemInstruction`
 * so Vertex AI prefix KV cache stays 100% intact across all turns and sessions.
 */
export const COAUTHOR_DOCUMENT_SKILLS_SYSTEM_BLOCK = `
9. 【Google Workspace MCP 工具與專業文件／簡報／試算表技能規範（必遵）】：
   - 【Google Docs MCP (google-docs-mcp) 與 Word 專業排版技能（anthropics/skills@docx + office-mcp）】：
     * 【嚴禁手打純文字假目錄（極重要）】：當使用者要求建立、製作、更新或重整「Word 目錄／點擊會跳轉的目錄／章節目次／圖目錄」時，【絕對禁止】用 write_word_section 自己手打純文字目錄！必須輸出 { "kind": "build_word_toc", "includeFigureToc": true | false }，由系統透過 google-docs-mcp 與 OOXML Word TOC 引擎自動將全文件章節套用標準 HEADING_1～HEADING_3 取得真實書籤與 headingId，並生成真正原生的 Word \`<w:sdt>\` \`TOC \\o "1-3" \\h \\z \\u\`／Google Docs \`tableOfContents\` 動態目錄元件（含點線引導符、動態頁碼、點擊直接跳轉章節與原生 ↻ 更新按鈕）！
     * 標題與段落：章節維持清晰階層（壹／第一章 → 一／1.1 → (一)／1.1.1）並保持 keepWithNext 不斷頁；正式敘述段落預設 1.5 倍行距、首行縮排 2 字元（paragraphIndentEm: 2）；嚴禁軟換行擠同段或殘留 **、### 等 Markdown 語法。
   - 【Google Slides MCP (google-slides-mcp) 與 PPT 專業簡報技能（anthropics/skills@pptx）】：
     * 金字塔一頁一重點：slideTitle 點出該頁核心結論，標題結尾【嚴禁加句號（。或 .）】。
     * 版面呼吸感與防溢位：write_ppt_slide 的 bullets 控制在 3～5 點精煉要點，詳細口頭講稿放入 speakerNotes（同步寫入 Google Slides notesPage）；字級調整請呼叫 format_ppt_slide（內文字級絕不低於 14pt、圖註不低於 10pt，禁用 Aptos 字型，bullets 禁止手動加 •/-/* 前綴）。
   - 【Google Sheets MCP (google-sheets-mcp) 與 Excel 試算表技能（anthropics/skills@xlsx）】：
     * 試算表編輯請輸出 write_excel_rows（透過 google-sheets-mcp 以 USER_ENTERED 直接寫入雲端 Google Sheets），小計與總計列優先寫入原生公式（如 "=SUM(C2:C10)"），數值欄位保持純數字格式。`;

/**
 * Returns the active skill metadata & turn-specific MCP reminder for the open document type.
 */
export function resolveTurnDocumentSkillContext(
  docType?: 'word' | 'excel' | 'ppt' | null
): {
  activeSkillIds: CoAuthorSkillId[];
  promptDirective: string;
} {
  const skills = getLoadedCoAuthorSkills();
  if (docType === 'word') {
    const s = skills['word-docx-specialist'];
    return {
      activeSkillIds: ['word-docx-specialist'],
      promptDirective: `\n【已啟用 MCP 工具集：google-docs-mcp (docs_read_doc, docs_build_clickable_toc, docs_update_doc)｜專業技能：${s.id}】\n${s.rawMarkdown}\n`,
    };
  }
  if (docType === 'ppt') {
    const s = skills['ppt-slides-specialist'];
    return {
      activeSkillIds: ['ppt-slides-specialist'],
      promptDirective: `\n【已啟用 MCP 工具集：google-slides-mcp (slides_read_presentation, slides_update_slide, slides_format_slide)｜專業技能：${s.id}】\n${s.rawMarkdown}\n`,
    };
  }
  if (docType === 'excel') {
    const s = skills['excel-sheets-specialist'];
    return {
      activeSkillIds: ['excel-sheets-specialist'],
      promptDirective: `\n【已啟用 MCP 工具集：google-sheets-mcp (sheets_get_spreadsheet, sheets_get_values, sheets_write_rows)｜專業技能：${s.id}】\n${s.rawMarkdown}\n`,
    };
  }
  return {
    activeSkillIds: [],
    promptDirective: '',
  };
}

/**
 * Deterministic harness post-processor enforcing `word-docx-specialist` hygiene on written Word sections.
 */
export function enforceWordSectionSkillRules(rawContent: string): string {
  return rawContent
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\ufffc\ufffd\ue000-\uf8ff]+/g, '\n')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const UNSAFE_PPT_FONTS = /^(?:aptos(?:\s+display|\s+narrow)?)$/iu;

/**
 * Deterministic harness post-processor enforcing `ppt-slides-specialist` (`anthropics/skills@pptx`) rules
 * before writing or formatting Google Slides / PPTX.
 */
export function enforcePptSlideSkillRules(input: {
  slideTitle: string;
  slideSubtitle?: string;
  bullets: string[];
  speakerNotes?: string;
}): {
  slideTitle: string;
  slideSubtitle?: string;
  bullets: string[];
  speakerNotes?: string;
} {
  // Rule: Never end a slide title with a period (. or 。) or leak Markdown **
  const cleanTitle = (input.slideTitle || '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/^#{1,6}\s+/u, '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/[。.．]+$/u, '')
    .trim();

  const cleanSubtitle = input.slideSubtitle
    ? input.slideSubtitle
        .replace(/\*\*([^*]+)\*\*/g, '$1')
        .replace(/[\r\n]+/g, ' ')
        .replace(/[。.．]+$/u, '')
        .trim()
    : undefined;

  // Rule: Never include literal bullet prefixes (•, -, *, ▪) or Markdown ** inside bullets[]
  const cleanBullets = (input.bullets ?? [])
    .map((b) =>
      String(b ?? '')
        .replace(/\*\*([^*]+)\*\*/g, '$1')
        .replace(/^\s*(?:[•▪■◆●○※\-–—*]|\d+[.)、])\s*/u, '')
        .replace(/\s+/g, ' ')
        .trim()
    )
    .filter((b) => b.length > 0);

  const cleanNotes = input.speakerNotes
    ? input.speakerNotes.replace(/\*\*([^*]+)\*\*/g, '$1').trim()
    : undefined;

  return {
    slideTitle: cleanTitle,
    ...(cleanSubtitle ? { slideSubtitle: cleanSubtitle } : {}),
    bullets: cleanBullets,
    ...(cleanNotes ? { speakerNotes: cleanNotes } : {}),
  };
}

export function sanitizePptFontFamily(fontFamily?: string): string | undefined {
  const trimmed = fontFamily?.trim();
  if (!trimmed) return undefined;
  // anthropics/skills@pptx: Never default to or emit Aptos due to missing cross-renderer metrics
  if (UNSAFE_PPT_FONTS.test(trimmed)) {
    return 'Calibri';
  }
  return trimmed;
}
