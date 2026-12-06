import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEV_PERSONAS } from './auth/dev-personas';
import { formatTaipeiDateTime, taipeiToday } from './taipei-date';

describe('taipeiToday', () => {
  it('uses the Taipei calendar across the UTC day boundary', () => {
    expect(taipeiToday(new Date('2026-07-31T15:59:59Z'))).toBe('2026-07-31');
    expect(taipeiToday(new Date('2026-07-31T16:00:00Z'))).toBe('2026-08-01');
    expect(taipeiToday(new Date('2026-12-31T16:30:00Z'))).toBe('2027-01-01');
  });
});

describe('formatTaipeiDateTime (ISS-023／040／055)', () => {
  const fixed = new Date('2026-12-06T04:05:06Z'); // Taipei 12:05:06

  it('formats datetime with fixed Taipei zone (SSR/CSR stable)', () => {
    expect(formatTaipeiDateTime(fixed, 'datetime')).toBe('2026-12-06 12:05:06');
  });

  it('formats short and time styles deterministically', () => {
    expect(formatTaipeiDateTime(fixed, 'time')).toBe('12:05:06');
    expect(formatTaipeiDateTime(fixed, 'short')).toBe('12/06 12:05');
  });

  it('returns empty string for invalid input', () => {
    expect(formatTaipeiDateTime('not-a-date')).toBe('');
    expect(formatTaipeiDateTime(Number.NaN)).toBe('');
  });
});

describe('ISS-013 DEV_PERSONAS seal_custodian guidance', () => {
  it('documents seal_custodian separately from general_affairs', () => {
    const ga = DEV_PERSONAS.find((p) => p.id === 'general_affairs');
    expect(ga?.description).toMatch(/seal_custodian/);
    expect(ga?.description).not.toMatch(/用印申請.*審核/);
  });

  it('file header mentions seal_custodian demo accounts', () => {
    const src = readFileSync(join(process.cwd(), 'src/lib/auth/dev-personas.ts'), 'utf8');
    expect(src).toMatch(/0054/);
    expect(src).toMatch(/0091/);
    expect(src).toMatch(/seed:seal-demo/);
  });
});

describe('ISS-009 guide SVG tax id', () => {
  it('adm-company-email.svg uses company tax id 50773141', () => {
    const svg = readFileSync(join(process.cwd(), 'public/guide/adm-company-email.svg'), 'utf8');
    expect(svg).toContain('50773141');
    expect(svg).not.toContain('50887923');
  });

  it('capture-guide-screenshots.ts no longer hardcodes old tax id', () => {
    const script = readFileSync(join(process.cwd(), 'scripts/capture-guide-screenshots.ts'), 'utf8');
    expect(script).not.toContain('50887923');
    expect(script).toContain('50773141');
  });
});

describe('ISS-028 delegations copy', () => {
  it('no longer claims only form-builder forms', () => {
    const src = readFileSync(
      join(process.cwd(), 'src/app/admin/org/delegations/delegations-manager.tsx'),
      'utf8'
    );
    expect(src).not.toMatch(/目前只有表單設計器/);
    expect(src).toMatch(/已套用至全站/);
  });
});

describe('ISS-005 auth/dev hint when disabled', () => {
  it('route returns hint field in 404 payload source', () => {
    const src = readFileSync(join(process.cwd(), 'src/app/auth/dev/route.ts'), 'utf8');
    expect(src).toMatch(/hint:/);
    expect(src).toMatch(/qa-login/);
  });
});

describe('ISS env preflight doc', () => {
  it('documents ISS-001／002／005／006／007／015／016', () => {
    const doc = readFileSync(join(process.cwd(), 'docs/testing/test-env-preflight.md'), 'utf8');
    for (const id of ['ISS-001', 'ISS-002', 'ISS-005', 'ISS-006', 'ISS-007', 'ISS-015', 'ISS-016']) {
      expect(doc).toContain(id);
    }
  });

  it('documents formatTaipeiDateTime hydration guidance', () => {
    const doc = readFileSync(join(process.cwd(), 'docs/testing/test-env-preflight.md'), 'utf8');
    expect(doc).toMatch(/formatTaipeiDateTime/);
    expect(doc).toMatch(/ISS-023/);
  });
});

