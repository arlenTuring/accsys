import { expect, it } from 'vitest';
import { sharedRead } from './shared-read';

const tick = () => new Promise((r) => setTimeout(r, 5));

it('shares one read between callers, but never one that began before they asked', async () => {
  let saved = 'old';
  let reads = 0;
  const read = sharedRead(async () => {
    reads++;
    const seen = saved;
    await tick();
    return seen;
  });
  const first = read();
  saved = 'new';
  const later = await Promise.all(Array.from({ length: 50 }, () => read()));
  expect(await first).toBe('old');
  expect(new Set(later)).toEqual(new Set(['new']));
  expect(reads).toBe(2);
  saved = 'newest';
  expect(await read()).toBe('newest');
});

it('works again after a failed read', async () => {
  let fail = true;
  const read = sharedRead(async () => {
    await tick();
    if (fail) throw new Error('connection lost');
    return 'ok';
  });
  const first = read();
  const second = read();
  await expect(first).rejects.toThrow('connection lost');
  fail = false;
  expect(await second).toBe('ok');
  expect(await read()).toBe('ok');
});
