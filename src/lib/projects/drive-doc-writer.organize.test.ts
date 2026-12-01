import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('node:fs', async () => {
  const actual = await vi.importActual<typeof import('node:fs')>('node:fs');
  return {
    ...actual,
    existsSync: vi.fn((p: string) => {
      if (String(p).endsWith('.drive-oauth-tokens.json')) return true;
      if (String(p).endsWith('.drive-native-gdoc-map.json')) return true;
      return false;
    }),
    readFileSync: vi.fn((p: string) => {
      if (String(p).endsWith('.drive-oauth-tokens.json')) {
        return JSON.stringify({
          byEmail: {
            'arlen@turingdrive.com': {
              email: 'arlen@turingdrive.com',
              accessToken: 'mock-oauth-token',
              expiresAt: Date.now() + 3_600_000,
            },
          },
        });
      }
      if (String(p).endsWith('.drive-native-gdoc-map.json')) {
        return JSON.stringify({
          'gdoc-1126': 'gdoc-1126',
        });
      }
      return '{}';
    }),
    writeFileSync: vi.fn(),
  };
});

describe('organizeGoogleDocumentGloballyInPlace (.docx TOC + 圖目錄 + 縮排 + SEQ control chars)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('replaces native Word TOC & broken 圖目錄 (找不到內容/0), strips \\u000b SEQ artifacts, and applies 2-em indent safely around pageBreaks', async () => {
    const { organizeGoogleDocumentGloballyInPlace } = await import('@/lib/projects/drive-doc-writer');

    // Simulate a .docx-converted Google Doc matching 計畫書_修正版_1126.docx structure:
    // - Cover title
    // - "目錄" + native tableOfContents element
    // - sectionBreak
    // - "圖目錄" + broken figure TOC lines ("找不到內容" / "0")
    // - sectionBreak
    // - Real chapters ("壹、計畫緣起", "一、系統架構") + images with Word \u000b SEQ captions & uncaptioned image + body paragraph with pageBreak
    const initialDoc = {
      body: {
        content: [
          { startIndex: 0, endIndex: 1 }, // initial sectionBreak
          {
            startIndex: 1,
            endIndex: 15,
            paragraph: {
              paragraphStyle: { namedStyleType: 'TITLE' },
              elements: [{ startIndex: 1, endIndex: 15, textRun: { content: '自動駕駛實驗運行計畫書\n' } }],
            },
          },
          {
            startIndex: 15,
            endIndex: 18,
            paragraph: {
              paragraphStyle: { namedStyleType: 'HEADING_1' },
              elements: [{ startIndex: 15, endIndex: 18, textRun: { content: '目錄\n' } }],
            },
          },
          {
            startIndex: 18,
            endIndex: 60,
            tableOfContents: {
              content: [
                {
                  startIndex: 19,
                  endIndex: 35,
                  paragraph: {
                    elements: [{ startIndex: 19, endIndex: 35, textRun: { content: '壹、計畫緣起\t3\n' } }],
                  },
                },
              ],
            },
          },
          {
            startIndex: 60,
            endIndex: 61,
            paragraph: {
              elements: [{ startIndex: 60, endIndex: 61, textRun: { content: '\n' } }],
            },
          },
          { startIndex: 61, endIndex: 62 }, // sectionBreak between 目錄 and 圖目錄
          {
            startIndex: 62,
            endIndex: 66,
            paragraph: {
              paragraphStyle: { namedStyleType: 'HEADING_1' },
              elements: [{ startIndex: 62, endIndex: 66, textRun: { content: '圖目錄\n' } }],
            },
          },
          {
            startIndex: 66,
            endIndex: 85,
            paragraph: {
              elements: [{ startIndex: 66, endIndex: 85, textRun: { content: '圖1、公司重要實績\t找不到內容\n' } }],
            },
          },
          {
            startIndex: 85,
            endIndex: 105,
            paragraph: {
              elements: [{ startIndex: 85, endIndex: 105, textRun: { content: '圖5-1、實驗範圍與路線19\t0\n' } }],
            },
          },
          { startIndex: 105, endIndex: 106 }, // sectionBreak before Chapter 1
          {
            startIndex: 106,
            endIndex: 113,
            paragraph: {
              paragraphStyle: { namedStyleType: 'HEADING_1' },
              elements: [{ startIndex: 106, endIndex: 113, textRun: { content: '壹、計畫緣起\n' } }],
            },
          },
          {
            startIndex: 113,
            endIndex: 145,
            paragraph: {
              paragraphStyle: { namedStyleType: 'NORMAL_TEXT' },
              elements: [
                { startIndex: 113, endIndex: 143, textRun: { content: '本計畫旨在驗證自動駕駛巴士於開放道路之安全運行機制與調度。' } },
                { startIndex: 143, endIndex: 144, pageBreak: {} },
                { startIndex: 144, endIndex: 145, textRun: { content: '\n' } },
              ],
            },
          },
          {
            startIndex: 145,
            endIndex: 147,
            paragraph: {
              elements: [
                { startIndex: 145, endIndex: 146, inlineObjectElement: { inlineObjectId: 'img-1' } },
                { startIndex: 146, endIndex: 147, textRun: { content: '\n' } },
              ],
            },
          },
          {
            startIndex: 147,
            endIndex: 168,
            paragraph: {
              elements: [
                {
                  startIndex: 147,
                  endIndex: 168,
                  textRun: { content: '圖\u000b、桃園農博自動駕駛各級貴賓試乘體驗\n' },
                },
              ],
            },
          },
          {
            startIndex: 168,
            endIndex: 175,
            paragraph: {
              paragraphStyle: { namedStyleType: 'HEADING_2' },
              elements: [{ startIndex: 168, endIndex: 175, textRun: { content: '一、系統架構\n' } }],
            },
          },
          {
            startIndex: 175,
            endIndex: 177,
            paragraph: {
              elements: [
                { startIndex: 175, endIndex: 176, inlineObjectElement: { inlineObjectId: 'img-2' } },
                { startIndex: 176, endIndex: 177, textRun: { content: '\n' } },
              ],
            },
          },
          {
            startIndex: 177,
            endIndex: 207,
            paragraph: {
              paragraphStyle: { namedStyleType: 'HEADING_1' },
              elements: [
                {
                  startIndex: 177,
                  endIndex: 207,
                  textRun: { content: '附件三 載具操作人員之訓練教材附件四 與參與實驗者之契約說明\n' },
                },
              ],
            },
          },
        ],
      },
      inlineObjects: {
        'img-1': { inlineObjectProperties: { embeddedObject: { title: '' } } },
        'img-2': { inlineObjectProperties: { embeddedObject: { title: '無人載具四面外觀視圖' } } },
      },
    };

    // Simulate post-Phase-B Google Doc where Google Docs generated headingIds (`h.chap1`, `h.sec1`, `h.fig1`, `h.fig2`, `h.att3`, `h.att4`)
    const postPhaseBDoc = {
      body: {
        content: [
          { startIndex: 0, endIndex: 1 },
          {
            startIndex: 1,
            endIndex: 15,
            paragraph: {
              paragraphStyle: { namedStyleType: 'TITLE' },
              elements: [{ startIndex: 1, endIndex: 15, textRun: { content: '自動駕駛實驗運行計畫書\n' } }],
            },
          },
          {
            startIndex: 15,
            endIndex: 19,
            paragraph: {
              paragraphStyle: { namedStyleType: 'HEADING_1' },
              elements: [{ startIndex: 15, endIndex: 19, textRun: { content: '目 錄\n' } }],
            },
          },
          {
            startIndex: 19,
            endIndex: 28,
            paragraph: {
              paragraphStyle: { namedStyleType: 'NORMAL_TEXT' },
              elements: [{ startIndex: 19, endIndex: 28, textRun: { content: '壹、計畫緣起\t3\n' } }],
            },
          },
          {
            startIndex: 28,
            endIndex: 35,
            paragraph: {
              paragraphStyle: { namedStyleType: 'NORMAL_TEXT' },
              elements: [{ startIndex: 28, endIndex: 35, textRun: { content: '一、系統架構\n' } }],
            },
          },
          {
            startIndex: 35,
            endIndex: 51,
            paragraph: {
              paragraphStyle: { namedStyleType: 'NORMAL_TEXT' },
              elements: [{ startIndex: 35, endIndex: 51, textRun: { content: '附件三 載具操作人員之訓練教材\n' } }],
            },
          },
          {
            startIndex: 51,
            endIndex: 66,
            paragraph: {
              paragraphStyle: { namedStyleType: 'NORMAL_TEXT' },
              elements: [{ startIndex: 51, endIndex: 66, textRun: { content: '附件四 與參與實驗者之契約說明\n' } }],
            },
          },
          { startIndex: 66, endIndex: 67 },
          {
            startIndex: 67,
            endIndex: 71,
            paragraph: {
              paragraphStyle: { namedStyleType: 'HEADING_1' },
              elements: [{ startIndex: 67, endIndex: 71, textRun: { content: '圖目錄\n' } }],
            },
          },
          {
            startIndex: 71,
            endIndex: 90,
            paragraph: {
              paragraphStyle: { namedStyleType: 'NORMAL_TEXT' },
              elements: [{ startIndex: 71, endIndex: 90, textRun: { content: '圖 1：桃園農博自動駕駛各級貴賓試乘體驗\n' } }],
            },
          },
          {
            startIndex: 90,
            endIndex: 105,
            paragraph: {
              paragraphStyle: { namedStyleType: 'NORMAL_TEXT' },
              elements: [{ startIndex: 90, endIndex: 105, textRun: { content: '圖 2：無人載具四面外觀視圖\n' } }],
            },
          },
          { startIndex: 105, endIndex: 106 },
          {
            startIndex: 106,
            endIndex: 113,
            paragraph: {
              paragraphStyle: { namedStyleType: 'HEADING_1', headingId: 'h.chap1' },
              elements: [{ startIndex: 106, endIndex: 113, textRun: { content: '壹、計畫緣起\n' } }],
            },
          },
          {
            startIndex: 113,
            endIndex: 145,
            paragraph: {
              paragraphStyle: { namedStyleType: 'NORMAL_TEXT' },
              elements: [
                { startIndex: 113, endIndex: 143, textRun: { content: '本計畫旨在驗證自動駕駛巴士於開放道路之安全運行機制與調度。' } },
                { startIndex: 143, endIndex: 144, pageBreak: {} },
                { startIndex: 144, endIndex: 145, textRun: { content: '\n' } },
              ],
            },
          },
          {
            startIndex: 147,
            endIndex: 168,
            paragraph: {
              paragraphStyle: { namedStyleType: 'HEADING_6', headingId: 'h.fig1' },
              elements: [{ startIndex: 147, endIndex: 168, textRun: { content: '圖 1：桃園農博自動駕駛各級貴賓試乘體驗\n' } }],
            },
          },
          {
            startIndex: 168,
            endIndex: 175,
            paragraph: {
              paragraphStyle: { namedStyleType: 'HEADING_2', headingId: 'h.sec1' },
              elements: [{ startIndex: 168, endIndex: 175, textRun: { content: '一、系統架構\n' } }],
            },
          },
          {
            startIndex: 177,
            endIndex: 192,
            paragraph: {
              paragraphStyle: { namedStyleType: 'HEADING_6', headingId: 'h.fig2' },
              elements: [{ startIndex: 177, endIndex: 192, textRun: { content: '圖 2：無人載具四面外觀視圖\n' } }],
            },
          },
          {
            startIndex: 192,
            endIndex: 208,
            paragraph: {
              paragraphStyle: { namedStyleType: 'HEADING_1', headingId: 'h.att3' },
              elements: [{ startIndex: 192, endIndex: 208, textRun: { content: '附件三 載具操作人員之訓練教材\n' } }],
            },
          },
          {
            startIndex: 208,
            endIndex: 223,
            paragraph: {
              paragraphStyle: { namedStyleType: 'HEADING_1', headingId: 'h.att4' },
              elements: [{ startIndex: 208, endIndex: 223, textRun: { content: '附件四 與參與實驗者之契約說明\n' } }],
            },
          },
        ],
      },
    };

    let getCount = 0;
    const batchCalls: Array<Array<Record<string, unknown>>> = [];
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const urlStr = String(url);
      if (urlStr.endsWith(':batchUpdate')) {
        const parsed = JSON.parse((init?.body as string) || '{}') as {
          requests?: Array<Record<string, unknown>>;
        };
        batchCalls.push(parsed.requests ?? []);
        return new Response(JSON.stringify({ replies: [] }), { status: 200 });
      }
      getCount += 1;
      // GET #1 & #2 return initialDoc (Phase A & Phase B); GET #3 returns postPhaseBDoc with headingIds for Phase C clickable TOC links
      return new Response(JSON.stringify(getCount >= 3 ? postPhaseBDoc : initialDoc), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const res = await organizeGoogleDocumentGloballyInPlace({
      driveFileId: 'gdoc-1126',
      userEmail: 'arlen@turingdrive.com',
      organizeToc: true,
      organizeFigures: true,
      fillMissingFigureCaptions: true,
      organizeParagraphFormat: true,
      paragraphIndentEm: 2,
    });

    expect(res.updated).toBe(true);
    expect(res.stats?.tocUpdated).toBe(true);
    // Must ONLY count the 2 real body figures, NEVER the broken 圖目錄 lines!
    expect(res.stats?.totalFigures).toBe(2);
    expect(res.stats?.figures?.[0]?.title).toBe('桃園農博自動駕駛各級貴賓試乘體驗');
    expect(res.stats?.figures?.[1]?.title).toBe('無人載具四面外觀視圖');

    const phaseAReqs = batchCalls[0] ?? [];
    const insertedTexts = phaseAReqs
      .map((r) => (r.insertText as { text?: string } | undefined)?.text)
      .filter((t): t is string => Boolean(t));

    // Both standalone 圖目錄 and main 目 錄 must use clean text (NO fake leading spaces!) and split glued 附件三/附件四
    expect(insertedTexts.some((t) => t.startsWith('圖目錄\n圖 1：桃園農博自動駕駛各級貴賓試乘體驗\n圖 2：無人載具四面外觀視圖'))).toBe(true);
    expect(insertedTexts.some((t) => t.startsWith('目 錄\n壹、計畫緣起\t3\n一、系統架構\n附件三 載具操作人員之訓練教材\n附件四 與參與實驗者之契約說明'))).toBe(true);
    // Glued body heading "附件三 ...附件四 ..." must also be split into two separate paragraphs
    expect(insertedTexts).toContain('附件三 載具操作人員之訓練教材\n附件四 與參與實驗者之契約說明');
    // Word \u000b SEQ caption must be normalized without duplicate "圖" or \u000b
    expect(insertedTexts).toContain('圖 1：桃園農博自動駕駛各級貴賓試乘體驗');
    expect(insertedTexts).toContain('\n圖 2：無人載具四面外觀視圖');

    // Never delete the immutable newline right before sectionBreaks (indices 60 and 104)
    const deletedRanges = phaseAReqs
      .map((r) => (r.deleteContentRange as { range?: { startIndex: number; endIndex: number } } | undefined)?.range)
      .filter((rng): rng is { startIndex: number; endIndex: number } => Boolean(rng));
    for (const rng of deletedRanges) {
      expect(rng.startIndex <= 60 && rng.endIndex > 60).toBe(false);
      expect(rng.startIndex <= 104 && rng.endIndex > 104).toBe(false);
    }

    // Phase B & C: verify 24pt first-line indent on body paragraphs AND clickable `link: { headingId }` + hierarchical `indentStart` on TOC lines!
    const laterReqs = batchCalls.slice(1).flat();
    const has24PtBodyIndent = laterReqs.some((r) => {
      const ups = r.updateParagraphStyle as
        | { range?: { startIndex: number }; paragraphStyle?: { indentFirstLine?: { magnitude?: number } } }
        | undefined;
      return ups?.range?.startIndex === 113 && ups?.paragraphStyle?.indentFirstLine?.magnitude === 24;
    });
    expect(has24PtBodyIndent).toBe(true);

    const linkedHeadingIds = laterReqs
      .map(
        (r) =>
          (r.updateTextStyle as { textStyle?: { link?: { headingId?: string } } } | undefined)?.textStyle?.link
            ?.headingId
      )
      .filter((id): id is string => Boolean(id));
    expect(linkedHeadingIds).toEqual(['h.chap1', 'h.sec1', 'h.att3', 'h.att4', 'h.fig1', 'h.fig2']);

    // Verify Level-2 TOC item (`一、系統架構` at range 28..35) gets real paragraph `indentStart: 18pt`
    const hasLevel2IndentStart = laterReqs.some((r) => {
      const ups = r.updateParagraphStyle as
        | { range?: { startIndex: number }; paragraphStyle?: { indentStart?: { magnitude?: number } } }
        | undefined;
      return ups?.range?.startIndex === 28 && ups?.paragraphStyle?.indentStart?.magnitude === 18;
    });
    expect(hasLevel2IndentStart).toBe(true);

    const textStyleRanges = laterReqs
      .map((r) => (r.updateTextStyle as { range?: { startIndex: number; endIndex: number } } | undefined)?.range)
      .filter((rng): rng is { startIndex: number; endIndex: number } => Boolean(rng));
    for (const rng of textStyleRanges) {
      expect(rng.startIndex <= 143 && rng.endIndex > 143).toBe(false);
    }
  });

  it('synthesizes a genuine OOXML Word <w:sdt> Table of Contents (TOC \\o "1-3" \\h \\z \\u) with bookmarks, dot leaders, and PAGEREF fields', async () => {
    const { synthesizeNativeWordSdtTocInDocxBuffer } = await import('@/lib/projects/drive-doc-writer');
    const { deflateRawSync, inflateRawSync } = await import('node:zlib');

    // Helper to build a minimal valid .docx ZIP buffer with word/document.xml, word/styles.xml, and word/settings.xml
    const crcTable = (() => {
      const t = new Uint32Array(256);
      for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        t[n] = c >>> 0;
      }
      return t;
    })();
    const crc32Local = (b: Buffer) => {
      let c = 0xffffffff;
      for (let i = 0; i < b.length; i++) c = crcTable[(c ^ b[i]!) & 0xff]! ^ (c >>> 8);
      return (c ^ 0xffffffff) >>> 0;
    };
    const makeDocxZip = (files: Record<string, string>): Buffer => {
      const localParts: Buffer[] = [];
      const cdParts: Buffer[] = [];
      let offset = 0;
      const names = Object.keys(files);
      for (const name of names) {
        const raw = Buffer.from(files[name]!, 'utf8');
        const comp = deflateRawSync(raw);
        const nameBuf = Buffer.from(name, 'utf8');
        const crc = crc32Local(raw);
        const lh = Buffer.alloc(30);
        lh.writeUInt32LE(0x04034b50, 0);
        lh.writeUInt16LE(20, 4);
        lh.writeUInt16LE(0x0800, 6);
        lh.writeUInt16LE(8, 8);
        lh.writeUInt32LE(crc, 14);
        lh.writeUInt32LE(comp.length, 18);
        lh.writeUInt32LE(raw.length, 22);
        lh.writeUInt16LE(nameBuf.length, 26);
        localParts.push(lh, nameBuf, comp);

        const cd = Buffer.alloc(46);
        cd.writeUInt32LE(0x02014b50, 0);
        cd.writeUInt16LE(20, 4);
        cd.writeUInt16LE(20, 6);
        cd.writeUInt16LE(0x0800, 8);
        cd.writeUInt16LE(8, 10);
        cd.writeUInt32LE(crc, 16);
        cd.writeUInt32LE(comp.length, 20);
        cd.writeUInt32LE(raw.length, 24);
        cd.writeUInt16LE(nameBuf.length, 28);
        cd.writeUInt32LE(offset, 42);
        cdParts.push(cd, nameBuf);

        offset += lh.length + nameBuf.length + comp.length;
      }
      const cdBuf = Buffer.concat(cdParts);
      const eocd = Buffer.alloc(22);
      eocd.writeUInt32LE(0x06054b50, 0);
      eocd.writeUInt16LE(names.length, 8);
      eocd.writeUInt16LE(names.length, 10);
      eocd.writeUInt32LE(cdBuf.length, 12);
      eocd.writeUInt32LE(offset, 16);
      return Buffer.concat([...localParts, cdBuf, eocd]);
    };

    const sampleDocXml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
      `<w:body>` +
      `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>經濟部</w:t></w:r></w:p>` +
      `<w:p><w:pPr><w:pStyle w:val="Normal"/></w:pPr><w:r><w:t>目 錄</w:t></w:r></w:p>` +
      `<w:p><w:pPr><w:pStyle w:val="Normal"/></w:pPr><w:r><w:t>壹、計畫緣起</w:t></w:r></w:p>` +
      `<w:p><w:r><w:br w:type="page"/></w:r></w:p>` +
      `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:bookmarkStart w:id="1" w:name="_h_chap1"/><w:bookmarkEnd w:id="1"/><w:r><w:t>壹、計畫緣起</w:t></w:r></w:p>` +
      `<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>一、系統架構</w:t></w:r></w:p>` +
      `<w:p><w:pPr><w:pStyle w:val="Heading3"/></w:pPr><w:r><w:t>(八)資安通報流程</w:t></w:r></w:p>` +
      `<w:sectPr/>` +
      `</w:body></w:document>`;

    const inputZip = makeDocxZip({
      'word/document.xml': sampleDocXml,
      'word/styles.xml': `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"></w:styles>`,
      'word/settings.xml': `<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"></w:settings>`,
    });

    const out = synthesizeNativeWordSdtTocInDocxBuffer(inputZip, {
      existingPageNumbers: new Map([['壹、計畫緣起', '3']]),
    });

    expect(out.synthesized).toBe(true);
    expect(out.headingsCount).toBe(3);

    // Inspect resulting word/document.xml & word/settings.xml inside output buffer
    const buf = out.buffer;
    const eocdOff = buf.length - 22;
    const cdOff = buf.readUInt32LE(eocdOff + 16);
    const total = buf.readUInt16LE(eocdOff + 10);
    const extracted: Record<string, string> = {};
    let p = cdOff;
    for (let i = 0; i < total; i++) {
      const compSize = buf.readUInt32LE(p + 20);
      const nLen = buf.readUInt16LE(p + 28);
      const lOff = buf.readUInt32LE(p + 42);
      const fname = buf.subarray(p + 46, p + 46 + nLen).toString('utf8');
      const ln = buf.readUInt16LE(lOff + 26);
      const le = buf.readUInt16LE(lOff + 28);
      const comp = buf.subarray(lOff + 30 + ln + le, lOff + 30 + ln + le + compSize);
      extracted[fname] = inflateRawSync(comp).toString('utf8');
      p += 46 + nLen;
    }

    const resDocXml = extracted['word/document.xml']!;
    expect(resDocXml).toContain('<w:docPartGallery w:val="Table of Contents"/>');
    expect(resDocXml).toContain('TOC \\o &quot;1-3&quot; \\h \\z \\u');
    expect(resDocXml).toContain('<w:tab w:val="right" w:leader="dot" w:pos="9026"/>');
    expect(resDocXml).toContain('<w:hyperlink w:anchor="_h_chap1" w:history="1">');
    expect(resDocXml).toContain('PAGEREF _h_chap1 \\h');
    expect(resDocXml).toContain('（八） 資安通報流程');
    // Cover-page "經濟部" must be demoted out of Heading1 so Word F9 / Google Docs ↻ never pulls it into TOC
    expect(resDocXml).not.toMatch(/<w:pStyle w:val="Heading1"\/>[^<]*<\/w:pPr><w:r><w:t>經濟部/);
    expect(extracted['word/settings.xml']).toContain('<w:updateFields w:val="true"/>');
    expect(extracted['word/styles.xml']).toContain('w:styleId="TOC1"');
  });
});
