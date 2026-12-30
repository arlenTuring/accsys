import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ employee: null as null | { id: string }, verdict: 'clean', allowed: true }));
const office = vi.hoisted(() => vi.fn(async (): Promise<Uint8Array | null> => new TextEncoder().encode('%PDF-converted')));
vi.mock('@/lib/auth/current-employee', () => ({ getCurrentEmployee: async () => state.employee }));
vi.mock('@/lib/rate-limit', () => ({ RATE_LIMITS: {}, hitRateLimit: async () => ({ allowed: state.allowed, hits: 1 }) }));
vi.mock('@/lib/attachments/scan', () => ({ scannerConfig: () => ({}), scanBytes: async () => state.verdict }));
vi.mock('@/lib/attachments/derivatives', () => ({ officeToPdf: office, heicToJpeg: vi.fn() }));

import { POST } from './route';

const ooxml = (dir: string) => new Uint8Array([0x50, 0x4b, 3, 4, ...new TextEncoder().encode(`[Content_Types].xml ${dir}/`)]);
const send = (bytes: Uint8Array, name: string) => {
  const body = new FormData();
  body.set('file', new File([new Uint8Array(bytes)], name));
  return POST(new Request('http://localhost/api/attachments/preview', { method: 'POST', body }));
};

describe('preview of a file that is not submitted yet', () => {
  beforeEach(() => {
    Object.assign(state, { employee: { id: 'e1' }, verdict: 'clean', allowed: true });
    office.mockClear();
  });

  it('converts Word and Excel to a PDF that is never cached by a proxy', async () => {
    for (const [dir, name] of [['word', '合約.docx'], ['xl', '報價.xlsx']]) {
      const res = await send(ooxml(dir), name);
      expect([res.status, res.headers.get('Content-Type')]).toEqual([200, 'application/pdf']);
      expect(res.headers.get('Cache-Control')).toContain('no-store');
    }
  });

  it.each([
    ['signed out', { employee: null }, 401],
    ['too many previews', { allowed: false }, 429],
    ['infected', { verdict: 'infected' }, 422],
    ['scanner down', { verdict: 'scan_failed' }, 503],
  ])('refuses before converting: %s', async (_name, patch, status) => {
    Object.assign(state, patch);
    expect((await send(ooxml('word'), 'a.docx')).status).toBe(status);
    expect(office).not.toHaveBeenCalled();
  });

  it('goes by content, not by name, and refuses other formats', async () => {
    expect((await send(ooxml('ppt'), 'a.docx')).status).toBe(415);
    expect((await send(new TextEncoder().encode('<script>'), 'a.xlsx')).status).toBe(415);
  });

  it('says so when the file cannot be converted', async () => {
    office.mockResolvedValueOnce(null);
    const res = await send(ooxml('word'), 'a.docx');
    expect(res.status).toBe(422);
    expect((await res.json()).message).toContain('密碼');
  });
});
