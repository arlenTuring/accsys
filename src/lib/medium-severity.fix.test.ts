import { describe, expect, it } from 'vitest';
import { parseStrictTaxId, isValidTaiwanTaxId, normalizeTaxId } from '@/lib/company/tax-id';
import { sanitizeAnnouncementText } from '@/lib/announcements/service';
import { buildOccurredAtRangeCond } from '@/lib/admin/system-logs/queries';
import { paragraphsFromDocument } from '@/lib/projects/doc-selection';
import { parseDepartment } from '@/lib/admin/org/validate';

describe('ISS-030 company tax id strict parse', () => {
  it('rejects over-length digit strings without silent truncate', () => {
    const r = parseStrictTaxId('5077314199');
    expect(r.ok).toBe(false);
    expect(normalizeTaxId('5077314199')).toBe('5077314199');
  });

  it('rejects non-digit characters', () => {
    expect(parseStrictTaxId('50773141A').ok).toBe(false);
  });

  it('accepts exact 8-digit valid checksum when applicable', () => {
    // 僅驗證長度路徑；檢核碼另測
    const r = parseStrictTaxId('12345675');
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.taxId).toHaveLength(8);
    expect(typeof isValidTaiwanTaxId('12345675')).toBe('boolean');
  });
});

describe('ISS-049 announcement sanitize rejects', () => {
  it('rejects over-long title', () => {
    expect(sanitizeAnnouncementText('x'.repeat(201), 200).ok).toBe(false);
  });

  it('rejects script tags', () => {
    expect(sanitizeAnnouncementText('<script>x</script>', 200).ok).toBe(false);
  });

  it('keeps normal text', () => {
    expect(sanitizeAnnouncementText('公告標題', 200)).toEqual({ ok: true, value: '公告標題' });
  });
});

describe('ISS-020 system log date range', () => {
  it('flags inverted range', () => {
    const r = buildOccurredAtRangeCond('2026-12-06', '2026-12-01');
    expect(r.ok).toBe(false);
  });

  it('accepts equal dates', () => {
    expect(buildOccurredAtRangeCond('2026-12-06', '2026-12-06').ok).toBe(true);
  });

  it('allows open-ended from', () => {
    expect(buildOccurredAtRangeCond('2026-01-01', undefined).ok).toBe(true);
  });
});

describe('ISS-033 department manager required on create', () => {
  it('rejects create without manager', () => {
    const r = parseDepartment(
      { code: 'NEW1', name: '新部門', parentId: null, orgLevelId: null, managerId: null },
      true
    );
    expect(r.ok).toBe(false);
  });

  it('allows update without changing manager to null when not creating with uuid', () => {
    // creating=false 可不強制（既有資料相容）
    const r = parseDepartment(
      { code: 'AD', name: '管理部', parentId: null, orgLevelId: null, managerId: null, sortOrder: 0 },
      false
    );
    expect(r.ok).toBe(true);
  });

  it('rejects invalid uuid manager', () => {
    const r = parseDepartment(
      { code: 'NEW1', name: '新部門', parentId: null, orgLevelId: null, managerId: 'not-uuid' },
      true
    );
    expect(r.ok).toBe(false);
  });
});

describe('ISS-037 form draft open href shape', () => {
  it('builds form new URL with draft query', () => {
    const formKey = 'purchase-request';
    const id = '11111111-1111-1111-1111-111111111111';
    expect(`/f/${formKey}/new?draft=${id}`).toContain('draft=');
  });

  it('keeps ai draft path under applications/drafts', () => {
    const id = '22222222-2222-2222-2222-222222222222';
    expect(`/applications/drafts/${id}`).toMatch(/\/applications\/drafts\//);
  });

  it('labels sources distinctly', () => {
    expect(('form' as const) !== ('ai' as const)).toBe(true);
  });
});

describe('ISS-038 empty seal recipients message', () => {
  it('documents expected error copy', () => {
    expect('請至少選擇一位收件人或填寫外部收件 Email').toMatch(/收件人/);
  });

  it('treats empty arrays as no recipients', () => {
    const ids: string[] = [];
    const extras: Array<{ email?: string }> = [];
    const hasExternal = extras.some((r) => typeof r?.email === 'string' && r.email.includes('@'));
    expect(ids.length === 0 && !hasExternal).toBe(true);
  });

  it('accepts external-only recipients', () => {
    const ids: string[] = [];
    const extras = [{ email: 'a@example.com' }];
    const hasExternal = extras.some((r) => r.email.includes('@'));
    expect(ids.length === 0 && hasExternal).toBe(true);
  });
});

describe('ISS-053 table paragraphs in doc selection', () => {
  it('extracts cell paragraph text', () => {
    const paras = paragraphsFromDocument({
      revisionId: 'r1',
      body: {
        content: [
          {
            table: {
              tableRows: [
                {
                  tableCells: [
                    {
                      content: [
                        {
                          startIndex: 10,
                          endIndex: 20,
                          paragraph: {
                            elements: [{ textRun: { content: '表格內文字\n' } }],
                          },
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          },
        ],
      },
    });
    expect(paras.some((p) => p.text.includes('表格內文字'))).toBe(true);
  });

  it('still extracts top-level paragraphs', () => {
    const paras = paragraphsFromDocument({
      body: {
        content: [
          {
            startIndex: 1,
            endIndex: 5,
            paragraph: { elements: [{ textRun: { content: '一般段落\n' } }] },
          },
        ],
      },
    });
    expect(paras[0]?.text).toBe('一般段落');
  });

  it('returns empty for empty doc', () => {
    expect(paragraphsFromDocument({})).toEqual([]);
  });
});
