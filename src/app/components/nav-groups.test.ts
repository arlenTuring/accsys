import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const stored = new Map<string, string>();
const localStorage = {
  getItem: (k: string) => stored.get(k) ?? null,
  setItem: (k: string, v: string) => void stored.set(k, v),
};
const load = async () => {
  vi.resetModules(); // A new page load.
  return import('./nav-groups');
};

beforeEach(() => {
  stored.clear();
  vi.stubGlobal('window', { localStorage });
});
afterEach(() => vi.unstubAllGlobals());

it('starts closed and remembers the open groups of each employee', async () => {
  let nav = await load();
  expect(nav.readOpenGroups('a')).toBe('');
  nav.toggleOpenGroup('a', 'seal');
  nav.toggleOpenGroup('a', 'expense');
  nav.toggleOpenGroup('a', 'seal');

  nav = await load();
  expect(nav.readOpenGroups('a')).toBe('expense');
  expect(nav.readOpenGroups('b')).toBe('');
});

it('still opens and closes when the browser blocks storage', async () => {
  vi.stubGlobal('window', {
    get localStorage() {
      throw new Error('blocked');
    },
  });
  const nav = await load();
  nav.toggleOpenGroup('a', 'seal');
  expect(nav.readOpenGroups('a')).toBe('seal');
});
