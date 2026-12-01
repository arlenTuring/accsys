import { describe, expect, it } from 'vitest';
import {
  COAUTHOR_DOCUMENT_SKILLS_SYSTEM_BLOCK,
  enforcePptSlideSkillRules,
  enforceWordSectionSkillRules,
  getLoadedCoAuthorSkills,
  resolveTurnDocumentSkillContext,
  sanitizePptFontFamily,
} from './coauthor-document-skills';
import { listWorkspaceMcpTools } from './google-workspace-mcp';

describe('coauthor-document-skills & Google Workspace MCP (Word, PPT, Excel)', () => {
  it('loads word-docx-specialist, ppt-slides-specialist, and excel-sheets-specialist SKILL.md files + MCP tools', () => {
    const skills = getLoadedCoAuthorSkills();
    expect(skills['word-docx-specialist'].rawMarkdown).toContain('keepWithNext');
    expect(skills['word-docx-specialist'].rawMarkdown).toContain('HEADING_1');
    expect(skills['word-docx-specialist'].rawMarkdown).toContain('build_word_toc');
    expect(skills['ppt-slides-specialist'].rawMarkdown).toContain('Pyramid Principle');
    expect(skills['ppt-slides-specialist'].rawMarkdown).toContain('Aptos');
    expect(skills['excel-sheets-specialist'].rawMarkdown).toContain('USER_ENTERED');
    expect(COAUTHOR_DOCUMENT_SKILLS_SYSTEM_BLOCK).toContain('anthropics/skills@docx');
    expect(COAUTHOR_DOCUMENT_SKILLS_SYSTEM_BLOCK).toContain('anthropics/skills@pptx');
    expect(COAUTHOR_DOCUMENT_SKILLS_SYSTEM_BLOCK).toContain('google-docs-mcp');
    expect(COAUTHOR_DOCUMENT_SKILLS_SYSTEM_BLOCK).toContain('google-slides-mcp');
    expect(COAUTHOR_DOCUMENT_SKILLS_SYSTEM_BLOCK).toContain('google-sheets-mcp');

    const mcpTools = listWorkspaceMcpTools();
    expect(mcpTools.map((t) => t.name)).toEqual([
      'docs_read_doc',
      'docs_build_clickable_toc',
      'docs_update_doc',
      'slides_read_presentation',
      'slides_update_slide',
      'slides_format_slide',
      'sheets_get_spreadsheet',
      'sheets_get_values',
      'sheets_write_rows',
    ]);
  });

  it('activates the matching specialist skill and MCP toolkit based on document type', () => {
    const wordCtx = resolveTurnDocumentSkillContext('word');
    expect(wordCtx.activeSkillIds).toEqual(['word-docx-specialist']);
    expect(wordCtx.promptDirective).toContain('word-docx-specialist');
    expect(wordCtx.promptDirective).toContain('docs_build_clickable_toc');

    const pptCtx = resolveTurnDocumentSkillContext('ppt');
    expect(pptCtx.activeSkillIds).toEqual(['ppt-slides-specialist']);
    expect(pptCtx.promptDirective).toContain('ppt-slides-specialist');
    expect(pptCtx.promptDirective).toContain('slides_update_slide');

    const excelCtx = resolveTurnDocumentSkillContext('excel');
    expect(excelCtx.activeSkillIds).toEqual(['excel-sheets-specialist']);
    expect(excelCtx.promptDirective).toContain('excel-sheets-specialist');
    expect(excelCtx.promptDirective).toContain('sheets_write_rows');
  });

  it('enforces Word specialist rules: strips soft-breaks, PUA glyphs, and Markdown syntax', () => {
    const dirty = '### **1.1 計畫背景**\n本計畫整合感測器\u000b\ufffc提升**系統可靠度**。';
    const cleaned = enforceWordSectionSkillRules(dirty);
    expect(cleaned).toBe('1.1 計畫背景\n本計畫整合感測器\n提升系統可靠度。');
  });

  it('enforces PPT specialist rules: strips title trailing periods and duplicate bullet glyphs', () => {
    const normalized = enforcePptSlideSkillRules({
      slideTitle: '**智慧製造產線升級效益。**',
      slideSubtitle: '2026 第四季執行成果.',
      bullets: [
        '• **良率提升**：整體直通率由 92% 提升至 98.4%',
        '- 檢測工時：人工複檢時間縮短 65%',
        '3. 維運成本：年度停機損失降低 40%',
      ],
      speakerNotes: '**講者提示**：強調第一季導入後的投資回收期僅 8 個月。',
    });

    expect(normalized.slideTitle).toBe('智慧製造產線升級效益');
    expect(normalized.slideSubtitle).toBe('2026 第四季執行成果');
    expect(normalized.bullets).toEqual([
      '良率提升：整體直通率由 92% 提升至 98.4%',
      '檢測工時：人工複檢時間縮短 65%',
      '維運成本：年度停機損失降低 40%',
    ]);
    expect(normalized.speakerNotes).toBe(
      '講者提示：強調第一季導入後的投資回收期僅 8 個月。'
    );
  });

  it('replaces QA-unsafe Aptos fonts with Calibri while keeping safe fonts intact', () => {
    expect(sanitizePptFontFamily('Aptos')).toBe('Calibri');
    expect(sanitizePptFontFamily('Aptos Display')).toBe('Calibri');
    expect(sanitizePptFontFamily('Noto Sans TC')).toBe('Noto Sans TC');
    expect(sanitizePptFontFamily('Times New Roman')).toBe('Times New Roman');
    expect(sanitizePptFontFamily(undefined)).toBeUndefined();
  });
});
