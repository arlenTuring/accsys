import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';

const running = vi.hoisted(() => ({ now: 0, most: 0, total: 0 }));
vi.mock('node:child_process', () => ({
  spawn: () => {
    running.total++;
    running.most = Math.max(running.most, ++running.now);
    const child = new EventEmitter();
    setTimeout(() => {
      running.now--;
      child.emit('close', 1);
    }, 5);
    return child;
  },
}));

import { officeToPdf } from './derivatives';

it('converts at most two files at a time, and a failed one frees its place', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const results = await Promise.all(Array.from({ length: 9 }, () => officeToPdf(new Uint8Array([1]), 'a.docx')));
  expect(results).toEqual(Array(9).fill(null));
  expect(running).toEqual({ now: 0, most: 2, total: 9 });
});
