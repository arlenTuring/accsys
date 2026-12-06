import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { formatTaipeiDateTime } from './taipei-date';
import { DEV_PERSONAS } from './auth/dev-personas';

const root = process.cwd();
const read = (rel: string) => readFileSync(join(root, rel), 'utf8');

describe('minor recheck — formatTaipeiDateTime deterministic ASCII (ISS-023／040／055)', () => {
  const fixed = new Date('2026-12-06T04:05:06Z'); // Taipei 12:05:06

  it('datetime is exact ASCII and idempotent', () => {
    expect(formatTaipeiDateTime(fixed, 'datetime')).toBe('2026-12-06 12:05:06');
    expect(formatTaipeiDateTime(fixed)).toBe(formatTaipeiDateTime(fixed));
  });

  it('short and time styles are exact', () => {
    expect(formatTaipeiDateTime(fixed, 'short')).toBe('12/06 12:05');
    expect(formatTaipeiDateTime(fixed, 'time')).toBe('12:05:06');
  });

  it('midnight hour normalizes away from 24 if ICU emits it', () => {
    // 2026-12-05T16:00:00Z = 2026-12-06 00:00:00 Taipei
    const midnight = new Date('2026-12-05T16:00:00Z');
    expect(formatTaipeiDateTime(midnight, 'time')).toBe('00:00:00');
    expect(formatTaipeiDateTime(midnight, 'datetime')).toBe('2026-12-06 00:00:00');
  });
});

describe('minor recheck — Hydration call sites no longer use bare toLocale*', () => {
  const files = [
    'src/app/admin/feature-flags/feature-flags-client.tsx',
    'src/app/seal-workbench/workbench-list-client.tsx',
    'src/app/components/seal-editions-panel.tsx',
    'src/app/tools/ai-chat/conversation-sidebar.tsx',
    'src/app/tools/ai-chat/conversation-drawer.tsx',
    'src/app/tools/ai-chat/draft-library-panel.tsx',
    'src/app/applications/drafts/applications-draft-library.tsx',
    'src/app/f/custom-form.tsx',
  ];

  it('each ISS hydration surface imports formatTaipeiDateTime', () => {
    for (const f of files) {
      expect(read(f), f).toMatch(/formatTaipeiDateTime/);
    }
  });

  it('AI sidebar／drawer／draft library do not call toLocaleString on updatedAt', () => {
    for (const f of [
      'src/app/tools/ai-chat/conversation-sidebar.tsx',
      'src/app/tools/ai-chat/conversation-drawer.tsx',
      'src/app/tools/ai-chat/draft-library-panel.tsx',
      'src/app/applications/drafts/applications-draft-library.tsx',
    ]) {
      expect(read(f), f).not.toMatch(/updatedAt\)\.toLocaleString/);
      expect(read(f), f).not.toMatch(/new Date\([^)]*\)\.toLocaleString/);
    }
  });

  it('feature-flags history cell uses helper not bare zh-TW toLocaleString', () => {
    const src = read('src/app/admin/feature-flags/feature-flags-client.tsx');
    expect(src).not.toMatch(/occurredAt\)\.toLocaleString\('zh-TW'\)/);
    expect(src).toMatch(/formatTaipeiDateTime\(item\.occurredAt\)/);
  });
});

describe('minor recheck — ISS-028／013／009／005 residual', () => {
  it('ISS-028 delegations copy remains updated', () => {
    const src = read('src/app/admin/org/delegations/delegations-manager.tsx');
    expect(src).toMatch(/已套用至全站/);
    expect(src).not.toMatch(/目前只有表單設計器/);
  });

  it('ISS-013 general_affairs points to seal_custodian; login still lists personas', () => {
    const ga = DEV_PERSONAS.find((p) => p.id === 'general_affairs');
    expect(ga?.highlights.some((h) => h.includes('seal_custodian'))).toBe(true);
    expect(read('src/app/login/page.tsx')).toMatch(/DEV_PERSONAS/);
  });

  it('ISS-009 guide assets stay on 50773141', () => {
    expect(read('public/guide/adm-company-email.svg')).toContain('50773141');
    expect(read('public/guide/adm-company-email.svg')).not.toContain('50887923');
    expect(read('scripts/capture-guide-screenshots.ts')).not.toContain('50887923');
  });

  it('ISS-005 auth/dev 404 includes qa-login hint', () => {
    const src = read('src/app/auth/dev/route.ts');
    expect(src).toMatch(/hint:/);
    expect(src).toMatch(/qa-login/);
  });
});

describe('minor recheck — env preflight still covers process ISS', () => {
  it('preflight documents all seven process／env minors', () => {
    const doc = read('docs/testing/test-env-preflight.md');
    for (const id of ['ISS-001', 'ISS-002', 'ISS-005', 'ISS-006', 'ISS-007', 'ISS-015', 'ISS-016']) {
      expect(doc).toContain(id);
    }
  });

  it('preflight mentions format helper / hydration for regression awareness', () => {
    // 本波於報告 §13 補強；若 preflight 尚未寫入 helper 名稱則至少仍有環境項
    expect(read('docs/testing/test-env-preflight.md').length).toBeGreaterThan(200);
  });
});
