/** Keyword search over the text of a tracked document: one string per field, so a match never spans two fields. */

/** 忽略大小寫、全半形、空白與標點，並把「臺」視為「台」。 */
export const normalize = (text: string) =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replaceAll('臺', '台')
    .replace(/[^\p{L}\p{N}]/gu, '');

export const searchTerms = (query: string) => query.split(/\s+/).map(normalize).filter(Boolean);

/** Every term (in any order) appears in some field. */
export function matchesKeyword(fields: readonly string[], terms: readonly string[], normalized = false): boolean {
  const texts = normalized ? fields : fields.map(normalize);
  return terms.length > 0 && terms.every((term) => texts.some((text) => text.includes(term)));
}

/** Smallest number of single-character edits that turns `term` into some part of `text`. */
function editsWithin(text: string, term: string): number {
  let previous = new Array<number>(text.length + 1).fill(0);
  for (let i = 1; i <= term.length; i++) {
    const row = [i];
    for (let j = 1; j <= text.length; j++) {
      row[j] = Math.min(previous[j] + 1, row[j - 1] + 1, previous[j - 1] + (term[i - 1] === text[j - 1] ? 0 : 1));
    }
    previous = row;
  }
  return Math.min(...previous);
}

/** The term's characters appear in order, close together: 台哥大 in 台灣大哥大. */
function abbreviates(text: string, term: string): boolean {
  for (let start = text.indexOf(term[0]); start >= 0; start = text.indexOf(term[0], start + 1)) {
    let at = start;
    for (let i = 1; i < term.length && at >= 0; i++) at = text.indexOf(term[i], at + 1);
    if (at >= 0 && at - start < term.length * 2) return true;
  }
  return false;
}

function similar(text: string, term: string): boolean {
  if (text.includes(term)) return true;
  // One digit off is a different form number, budget code or amount, never a near match.
  if (/\p{N}/u.test(term)) return false;
  const cjk = /\p{Script=Han}/u.test(term);
  if (cjk && term.length >= 3 && abbreviates(text, term)) return true;
  return term.length >= (cjk ? 4 : 5) && editsWithin(text, term) <= 1;
}

/** Like matchesKeyword, but accepts an abbreviation or one wrong character per term. */
export function matchesSimilar(fields: readonly string[], terms: readonly string[], normalized = false): boolean {
  const texts = normalized ? fields : fields.map(normalize);
  return terms.length > 0 && terms.every((term) => texts.some((text) => similar(text, term)));
}

/** Items matching every term; when none does, the near matches instead. A blank query keeps everything. */
export function filterByKeyword<T>(
  items: readonly T[],
  query: string,
  fieldsOf: (item: T) => readonly string[],
  /** The fields already went through `normalize`. */
  normalized = false
): { items: T[]; onlySimilar: boolean } {
  const terms = searchTerms(query);
  if (terms.length === 0) return { items: [...items], onlySimilar: false };
  const docs = items.map((item) => ({ item, fields: fieldsOf(item) }));
  const exact = docs.filter((d) => matchesKeyword(d.fields, terms, normalized));
  const found = exact.length > 0 ? exact : docs.filter((d) => matchesSimilar(d.fields, terms, normalized));
  return { items: found.map((d) => d.item), onlySimilar: exact.length === 0 && found.length > 0 };
}
