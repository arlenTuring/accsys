import dns from 'node:dns';
import { describe, expect, it } from 'vitest';
import { parseStrictTaxId, isValidTaiwanTaxId, normalizeTaxId } from '@/lib/company/tax-id';
import { sanitizeAnnouncementText } from '@/lib/announcements/service';
import { actionLabel, buildOccurredAtRangeCond } from '@/lib/admin/system-logs/queries';
import { paragraphsFromDocument } from '@/lib/projects/doc-selection';
import {
  acceptTrackChangesInOoxml,
  extractWordSectionsFromDocxBuffer,
} from '@/lib/projects/drive-doc-writer';
import { sendViaGmailServiceAccount } from '@/lib/email/gmail-sender';
import { resolveGoogleApiLookupHost } from '@/lib/net/google-api-network';
import { parseDepartment } from '@/lib/admin/org/validate';
import { mapFormDraftToLibraryItem } from '@/lib/ai-chat/drafts';
import { executeStampAndDeliverEdition } from '@/lib/seal-fulfillment/service';
import { resolveLauncherHref } from '@/lib/ai-chat/launcher-events';

const baselineDnsLookup = dns.lookup;

describe('ISS-004 Google API network helper does not overwrite global dns.lookup', () => {
  it('preserves node:dns.lookup reference after importing drive-doc-writer and gmail-sender', () => {
    expect(dns.lookup).toBe(baselineDnsLookup);
    expect(typeof sendViaGmailServiceAccount).toBe('function');
    expect(typeof extractWordSectionsFromDocxBuffer).toBe('function');
  });

  it('aliases only Google API edge hosts while leaving third-party and internal hosts untouched', () => {
    expect(resolveGoogleApiLookupHost('docs.googleapis.com')).toBe('www.googleapis.com');
    expect(resolveGoogleApiLookupHost('gmail.googleapis.com')).toBe('www.googleapis.com');
    expect(resolveGoogleApiLookupHost('asia-east1-aiplatform.googleapis.com')).toBe(
      'www.googleapis.com',
    );
    expect(resolveGoogleApiLookupHost('db.internal.local')).toBe('db.internal.local');
    expect(resolveGoogleApiLookupHost('example.com')).toBe('example.com');
  });
});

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
      true,
    );
    expect(r.ok).toBe(false);
  });

  it('allows update without changing manager to null when not creating with uuid', () => {
    const r = parseDepartment(
      { code: 'AD', name: '管理部', parentId: null, orgLevelId: null, managerId: null, sortOrder: 0 },
      false,
    );
    expect(r.ok).toBe(true);
  });

  it('rejects invalid uuid manager', () => {
    const r = parseDepartment(
      { code: 'NEW1', name: '新部門', parentId: null, orgLevelId: null, managerId: 'not-uuid' },
      true,
    );
    expect(r.ok).toBe(false);
  });
});

describe('ISS-037 / ISS-062 real form draft library mapper', () => {
  it('maps form_drafts row into unified draft library item with /f/<key>/new?draft=<id>', () => {
    const now = new Date('2026-12-07T00:00:00Z');
    const item = mapFormDraftToLibraryItem({
      id: '11111111-1111-4111-8111-111111111111',
      ownerEmployeeId: '22222222-2222-4222-8222-222222222222',
      applicantEmployeeId: null,
      formType: 'purchase_request',
      formKey: 'purchase-request',
      formLabel: '請購單',
      title: '採購伺服器暫存',
      data: { purpose: '研發測試' },
      createdAt: now,
      updatedAt: now,
    });
    expect(item.source).toBe('form');
    expect(item.formDefinitionKey).toBe('purchase-request');
    expect(item.title).toBe('採購伺服器暫存');
    expect(item.formOpenHref).toBe(
      '/f/purchase-request/new?draft=11111111-1111-4111-8111-111111111111',
    );
  });

  it('falls back to formLabel when title is empty', () => {
    const now = new Date('2026-12-07T00:00:00Z');
    const item = mapFormDraftToLibraryItem({
      id: '33333333-3333-4333-8333-333333333333',
      ownerEmployeeId: '22222222-2222-4222-8222-222222222222',
      applicantEmployeeId: null,
      formType: 'custom',
      formKey: 'travel-expense',
      formLabel: '出差旅費報支單',
      title: '',
      data: {},
      createdAt: now,
      updatedAt: now,
    });
    expect(item.title).toBe('出差旅費報支單');
    expect(item.formOpenHref).toBe(
      '/f/travel-expense/new?draft=33333333-3333-4333-8333-333333333333',
    );
  });
});

describe('ISS-038 / ISS-062 real executeStampAndDeliverEdition empty recipient guard', () => {
  const sealActor = {
    id: '44444444-4444-4444-8444-444444444444',
    name: '總務測試員',
    employeeCode: 'GA01',
    role: 'staff' as const,
    roles: ['seal_custodian'],
    permissions: ['seals.execute'] as Array<'seals.execute'>,
  };

  it('rejects empty recipientEmployeeIds and empty extraRecipients without silently adding applicant', async () => {
    const res = await executeStampAndDeliverEdition(sealActor, {
      taskId: '55555555-5555-4555-8555-555555555555',
      attachments: [],
      recipientEmployeeIds: [],
      extraRecipients: [],
    });
    expect(res).toEqual({
      ok: false,
      error: '請至少選擇一位收件人或填寫外部收件 Email',
    });
  });

  it('rejects invalid non-UUID recipientEmployeeIds and blank external emails', async () => {
    const res = await executeStampAndDeliverEdition(sealActor, {
      taskId: '55555555-5555-4555-8555-555555555555',
      attachments: [],
      recipientEmployeeIds: ['not-a-uuid'],
      extraRecipients: [{ name: '外部人員', email: 'invalid-email' }],
    });
    expect(res).toEqual({
      ok: false,
      error: '請至少選擇一位收件人或填寫外部收件 Email',
    });
  });
});

describe('ISS-048 / ISS-058 notification deep-links and Chinese audit labels', () => {
  it('resolves announcement and survey notifications directly to their detail pages', () => {
    expect(resolveLauncherHref('company_announcement', 'ann-123', '公告')).toBe(
      '/announcements/ann-123',
    );
    expect(resolveLauncherHref('company_survey', 'srv-456', '問卷')).toBe('/surveys/srv-456');
  });

  it('localizes newly audited system actions into Traditional Chinese', () => {
    expect(actionLabel('survey.delete_draft')).toBe('刪除問卷草稿');
    expect(actionLabel('company_regulation.archive')).toBe('封存公司規章');
    expect(actionLabel('asset_inventory_form.voided')).toBe('作廢財產清點單');
    expect(actionLabel('asset_inventory_form.reassigned')).toBe('改派財產清點單保管人');
    expect(actionLabel('purchase_request.created')).toBe('請購單：建立送出');
    expect(actionLabel('acceptance.property_tag_set')).toBe('驗收單：填寫財產編號');
  });
});

describe('ISS-053 table paragraphs and OOXML track-changes pre-cleaning', () => {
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

  it('strips nested <w:del> / <w:moveFrom> and unwraps <w:ins> in OOXML before conversion', () => {
    const rawXml =
      '<w:p>' +
      '<w:r><w:t>保留前段</w:t></w:r>' +
      '<w:del w:id="1"><w:r><w:delText>已刪除舊文</w:delText></w:r></w:del>' +
      '<w:moveFrom w:id="2"><w:r><w:t>已搬移舊段</w:t></w:r></w:moveFrom>' +
      '<w:ins w:id="3"><w:r><w:rPr><w:rPrChange w:id="4"><w:rPr/></w:rPrChange></w:rPr><w:t>新增修訂內容</w:t></w:r></w:ins>' +
      '</w:p>';
    const cleaned = acceptTrackChangesInOoxml(rawXml);
    expect(cleaned).toContain('保留前段');
    expect(cleaned).toContain('新增修訂內容');
    expect(cleaned).not.toContain('已刪除舊文');
    expect(cleaned).not.toContain('已搬移舊段');
    expect(cleaned).not.toContain('<w:del');
    expect(cleaned).not.toContain('<w:ins');
    expect(cleaned).not.toContain('<w:rPrChange');
  });

  it('returns empty for empty doc', () => {
    expect(paragraphsFromDocument({})).toEqual([]);
  });
});
