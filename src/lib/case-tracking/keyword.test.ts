import { describe, expect, it } from 'vitest';
import { matchesKeyword, matchesSimilar, searchTerms } from './keyword';

const doc = ['20261230PO0003', '台灣大哥大', '管理部：王小明（旅費｜115-AD-SE03）', 'NVIDIA Orin 開發板'];
const exact = (q: string) => matchesKeyword(doc, searchTerms(q));
const near = (q: string) => matchesSimilar(doc, searchTerms(q));

describe('案件追蹤關鍵字', () => {
  it('忽略大小寫、全半形、空白、符號與臺／台', () => {
    for (const q of ['臺灣大', '115adse03', '１１５－ＡＤ', 'nvidia', 'po0003']) expect(exact(q), q).toBe(true);
  });
  it('空格分開的條件都要符合，順序不拘', () => {
    expect(exact('旅費 台灣大')).toBe(true);
    expect(exact('旅費 遠傳')).toBe(false);
  });
  it('不跨欄位拼湊，只有符號時不算符合', () => {
    expect(exact('哥大管理部')).toBe(false);
    expect(exact('--')).toBe(false);
  });
  it('相近比對接受簡稱與一個錯字', () => {
    for (const q of ['台哥大', '台灣大歌大', 'nvidea']) {
      expect(exact(q), q).toBe(false);
      expect(near(q), q).toBe(true);
    }
  });
  it('單號與預算代號差一碼、短詞或無關的字都不算相近', () => {
    for (const q of ['20261230PO0004', '115-AD-SE04', '遠傳', '中華電信', '管理費']) expect(near(q), q).toBe(false);
  });
});
