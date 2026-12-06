import { describe, expect, it } from 'vitest';
import { sanitizeAnnouncementText } from '@/lib/announcements/service';

describe('sanitizeAnnouncementText (ISS-049)', () => {
  it('strips control characters and trims', () => {
    const r = sanitizeAnnouncementText('  hello\u0000world  ', 200);
    expect(r).toEqual({ ok: true, value: 'helloworld' });
  });

  it('rejects over-long content instead of silent truncate', () => {
    const r = sanitizeAnnouncementText('x'.repeat(201), 200);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/最多 200/);
  });

  it('rejects script tags', () => {
    const r = sanitizeAnnouncementText('hello <script>alert(1)</script>', 200);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/script/);
  });
});
