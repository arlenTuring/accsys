/**
 * Lightweight, namespace-agnostic XML tree parser designed for Dassault .3dxml & .3DRep files.
 * Works identically in Browser main thread, Web Workers (where DOMParser is unavailable), and Node.js.
 */

export type XmlLiteNode = {
  /** Local tag name with XML namespace prefix stripped (e.g. 'Reference3D'). */
  tag: string;
  attrs: Record<string, string>;
  text: string;
  children: XmlLiteNode[];
};

const ENTITY_MAP: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

export function decodeXmlEntities(raw: string): string {
  if (!raw.includes('&')) return raw;
  return raw.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (full, ent: string) => {
    if (ent.startsWith('#x') || ent.startsWith('#X')) {
      const code = Number.parseInt(ent.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : full;
    }
    if (ent.startsWith('#')) {
      const code = Number.parseInt(ent.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : full;
    }
    return ENTITY_MAP[ent] ?? full;
  });
}

function stripNs(name: string): string {
  const idx = name.indexOf(':');
  return idx >= 0 ? name.slice(idx + 1) : name;
}

function parseAttributes(attrChunk: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRegex = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match: RegExpExecArray | null;
  while ((match = attrRegex.exec(attrChunk)) !== null) {
    const rawKey = match[1];
    if (rawKey === 'xmlns' || rawKey.startsWith('xmlns:')) continue;
    const key = stripNs(rawKey);
    const val = decodeXmlEntities(match[2] ?? match[3] ?? '');
    attrs[key] = val;
  }
  return attrs;
}

export function parseXmlLite(xmlText: string): XmlLiteNode | null {
  const src = xmlText.charCodeAt(0) === 0xfeff ? xmlText.slice(1) : xmlText;
  const len = src.length;
  let pos = 0;

  const rootHolder: XmlLiteNode = {
    tag: '__root__',
    attrs: {},
    text: '',
    children: [],
  };
  const stack: XmlLiteNode[] = [rootHolder];

  while (pos < len) {
    const lt = src.indexOf('<', pos);
    if (lt === -1) {
      const tail = src.slice(pos).trim();
      if (tail && stack.length > 1) {
        const top = stack[stack.length - 1];
        top.text = top.text ? `${top.text} ${decodeXmlEntities(tail)}` : decodeXmlEntities(tail);
      }
      break;
    }

    if (lt > pos && stack.length > 1) {
      const chunk = src.slice(pos, lt).trim();
      if (chunk) {
        const top = stack[stack.length - 1];
        top.text = top.text ? `${top.text} ${decodeXmlEntities(chunk)}` : decodeXmlEntities(chunk);
      }
    }

    // XML comment <!-- ... -->
    if (src.startsWith('<!--', lt)) {
      const endComment = src.indexOf('-->', lt + 4);
      pos = endComment === -1 ? len : endComment + 3;
      continue;
    }

    // CDATA <![CDATA[ ... ]]>
    if (src.startsWith('<![CDATA[', lt)) {
      const endCdata = src.indexOf(']]>', lt + 9);
      const content = endCdata === -1 ? src.slice(lt + 9) : src.slice(lt + 9, endCdata);
      if (stack.length > 1 && content) {
        const top = stack[stack.length - 1];
        top.text = top.text ? `${top.text}${content}` : content;
      }
      pos = endCdata === -1 ? len : endCdata + 3;
      continue;
    }

    // Processing instruction <? ... ?> or <!DOCTYPE ... >
    const nextChar = src[lt + 1];
    if (nextChar === '?' || nextChar === '!') {
      const endPi = src.indexOf('>', lt + 2);
      pos = endPi === -1 ? len : endPi + 1;
      continue;
    }

    const gt = src.indexOf('>', lt + 1);
    if (gt === -1) break;

    const rawTagBody = src.slice(lt + 1, gt).trim();
    pos = gt + 1;
    if (!rawTagBody) continue;

    // Closing tag </Tag>
    if (rawTagBody.startsWith('/')) {
      const closeName = stripNs(rawTagBody.slice(1).trim());
      for (let i = stack.length - 1; i >= 1; i--) {
        if (stack[i].tag === closeName) {
          stack.length = i;
          break;
        }
      }
      continue;
    }

    const selfClosing = rawTagBody.endsWith('/');
    const cleanBody = selfClosing ? rawTagBody.slice(0, -1).trim() : rawTagBody;
    const spaceIdx = cleanBody.search(/\s/);
    const rawName = spaceIdx === -1 ? cleanBody : cleanBody.slice(0, spaceIdx);
    const attrPart = spaceIdx === -1 ? '' : cleanBody.slice(spaceIdx + 1);
    const tag = stripNs(rawName);
    if (!tag) continue;

    const node: XmlLiteNode = {
      tag,
      attrs: attrPart ? parseAttributes(attrPart) : {},
      text: '',
      children: [],
    };

    const parent = stack[stack.length - 1];
    parent.children.push(node);

    if (!selfClosing) {
      stack.push(node);
    }
  }

  return rootHolder.children[0] ?? null;
}

export function findChild(node: XmlLiteNode, tag: string): XmlLiteNode | undefined {
  return node.children.find((c) => c.tag === tag);
}

export function findChildren(node: XmlLiteNode, tag: string): XmlLiteNode[] {
  return node.children.filter((c) => c.tag === tag);
}

export function findAllDescendants(node: XmlLiteNode, tag: string, acc: XmlLiteNode[] = []): XmlLiteNode[] {
  if (node.tag === tag) acc.push(node);
  for (const child of node.children) {
    findAllDescendants(child, tag, acc);
  }
  return acc;
}
