import {
  PDFArray,
  PDFContentStream,
  PDFRawStream,
  decodePDFRawStream,
  degrees,
  popGraphicsState,
  pushGraphicsState,
  type PDFOperator,
  type PDFPage,
  type Rotation,
} from 'pdf-lib';

export type NormalizedPageRotation = 0 | 90 | 180 | 270;

export type PdfPageVisualGeometry = {
  /** Lower-left X of visible page box (CropBox ∩ MediaBox) in raw unrotated PDF space */
  boxX: number;
  /** Lower-left Y of visible page box (CropBox ∩ MediaBox) in raw unrotated PDF space */
  boxY: number;
  /** Width of visible page box in raw unrotated PDF space */
  boxWidth: number;
  /** Height of visible page box in raw unrotated PDF space */
  boxHeight: number;
  /** Clockwise display rotation from PDF `/Rotate` normalized to 0 | 90 | 180 | 270 */
  rotation: NormalizedPageRotation;
  /** Upright visual width as displayed by PDF viewers / pdfjs-dist */
  visualWidth: number;
  /** Upright visual height as displayed by PDF viewers / pdfjs-dist */
  visualHeight: number;
};

export type VisualTopLeftRect = {
  /** Distance from visual left edge (pt) */
  vx: number;
  /** Distance from visual top edge (pt) */
  vy: number;
  /** Upright visual width (pt) */
  vh: number;
  vw: number;
};

export type PdfRotatedDrawParams = {
  x: number;
  y: number;
  width: number;
  height: number;
  rotate: Rotation;
  rotateDeg: NormalizedPageRotation;
};

function normalizePdfBox(box: {
  x: number;
  y: number;
  width: number;
  height: number;
}): { x0: number; y0: number; x1: number; y1: number } {
  const x0 = Math.min(box.x, box.x + box.width);
  const x1 = Math.max(box.x, box.x + box.width);
  const y0 = Math.min(box.y, box.y + box.height);
  const y1 = Math.max(box.y, box.y + box.height);
  return { x0, y0, x1, y1 };
}

export function normalizePageRotation(angleDeg: number): NormalizedPageRotation {
  const snapped = Math.round((Number.isFinite(angleDeg) ? angleDeg : 0) / 90) * 90;
  const mod = ((snapped % 360) + 360) % 360;
  if (mod === 90 || mod === 180 || mod === 270) return mod;
  return 0;
}

/**
 * Computes the exact visible box (`CropBox ∩ MediaBox`) and upright visual
 * dimensions of a `PDFPage`, matching `pdfjs-dist` (`page.getViewport`) and
 * ISO 32000-1 §7.7.3.3 `/Rotate` semantics.
 */
export function getPdfPageVisualGeometry(page: PDFPage): PdfPageVisualGeometry {
  const media = normalizePdfBox(page.getMediaBox());
  const crop = normalizePdfBox(page.getCropBox());

  const ix0 = Math.max(media.x0, crop.x0);
  const iy0 = Math.max(media.y0, crop.y0);
  const ix1 = Math.min(media.x1, crop.x1);
  const iy1 = Math.min(media.y1, crop.y1);

  const hasValidIntersection = ix1 > ix0 && iy1 > iy0;
  const boxX = hasValidIntersection ? ix0 : crop.x0;
  const boxY = hasValidIntersection ? iy0 : crop.y0;
  const boxWidth = Math.max(1, hasValidIntersection ? ix1 - ix0 : crop.x1 - crop.x0);
  const boxHeight = Math.max(1, hasValidIntersection ? iy1 - iy0 : crop.y1 - crop.y0);

  const rotation = normalizePageRotation(page.getRotation().angle);
  const swapped = rotation === 90 || rotation === 270;

  return {
    boxX,
    boxY,
    boxWidth,
    boxHeight,
    rotation,
    visualWidth: swapped ? boxHeight : boxWidth,
    visualHeight: swapped ? boxWidth : boxHeight,
  };
}

function isPdfDelimiterOrSpace(ch: number): boolean {
  return (
    ch === 0 ||
    ch === 9 ||
    ch === 10 ||
    ch === 12 ||
    ch === 13 ||
    ch === 32 ||
    ch === 40 || // (
    ch === 41 || // )
    ch === 60 || // <
    ch === 62 || // >
    ch === 91 || // [
    ch === 93 || // ]
    ch === 123 || // {
    ch === 125 || // }
    ch === 47 || // /
    ch === 37 // %
  );
}

/**
 * Scans PDF content stream bytes for `q` (PushGraphicsState) and `Q` (PopGraphicsState)
 * tokens while skipping comments, strings, hex strings, and `/Name` tokens.
 * Returns `null` if an inline binary image (`BI`) is encountered so callers bail safely.
 */
function scanGraphicsStackDelta(
  bytes: Uint8Array,
  state: { depth: number; minDepth: number },
): boolean {
  const n = bytes.length;
  let i = 0;
  while (i < n) {
    const c = bytes[i]!;
    // Whitespace
    if (c === 0 || c === 9 || c === 10 || c === 12 || c === 13 || c === 32) {
      i++;
      continue;
    }
    // Comment %...\n
    if (c === 37) {
      i++;
      while (i < n && bytes[i] !== 10 && bytes[i] !== 13) i++;
      continue;
    }
    // Literal string (...) with nested parens & backslash escapes
    if (c === 40) {
      let parenDepth = 1;
      i++;
      while (i < n && parenDepth > 0) {
        const sc = bytes[i]!;
        if (sc === 92) {
          i += 2;
          continue;
        }
        if (sc === 40) parenDepth++;
        else if (sc === 41) parenDepth--;
        i++;
      }
      continue;
    }
    // Dict << >> or hex string <...>
    if (c === 60) {
      if (i + 1 < n && bytes[i + 1] === 60) {
        i += 2;
      } else {
        i++;
        while (i < n && bytes[i] !== 62) i++;
        if (i < n) i++;
      }
      continue;
    }
    if (c === 62) {
      i += i + 1 < n && bytes[i + 1] === 62 ? 2 : 1;
      continue;
    }
    // Array / proc delimiters
    if (c === 91 || c === 93 || c === 123 || c === 125) {
      i++;
      continue;
    }
    // Name /Foo (skip so /q or /Q is never treated as an operator)
    if (c === 47) {
      i++;
      while (i < n && !isPdfDelimiterOrSpace(bytes[i]!)) i++;
      continue;
    }
    // Regular operator/number token
    const start = i;
    while (i < n && !isPdfDelimiterOrSpace(bytes[i]!)) i++;
    const len = i - start;
    if (len === 1) {
      const tok = bytes[start]!;
      if (tok === 113) {
        // 'q'
        state.depth++;
      } else if (tok === 81) {
        // 'Q'
        state.depth--;
        if (state.depth < state.minDepth) state.minDepth = state.depth;
      }
    } else if (len === 2 && bytes[start] === 66 && bytes[start + 1] === 73) {
      // 'BI' inline image — bail out safely rather than scanning raw binary
      return false;
    }
  }
  return true;
}

/**
 * Ensures any existing content streams on `page` leave the PDF graphics state
 * stack completely balanced at depth 0 with an uncorrupted Identity CTM before
 * new annotations/seals are appended (protects against scanner/converter PDFs
 * that emit `cm` + unbalanced `q` without matching `Q`).
 */
export function isolateExistingPageGraphicsState(page: PDFPage): void {
  try {
    const entries = page.node.normalizedEntries();
    const contents = entries.Contents;
    if (!(contents instanceof PDFArray) || contents.size() === 0) return;

    const state = { depth: 0, minDepth: 0 };
    for (let idx = 0; idx < contents.size(); idx++) {
      const streamObj = page.doc.context.lookup(contents.get(idx));
      let bytes: Uint8Array | null = null;
      if (streamObj instanceof PDFRawStream) {
        bytes = decodePDFRawStream(streamObj).decode();
      } else if (streamObj instanceof PDFContentStream) {
        bytes = streamObj.getUnencodedContents();
      }
      if (bytes && !scanGraphicsStackDelta(bytes, state)) {
        return;
      }
    }

    const extraPrependQ = Math.max(0, -state.minDepth);
    const extraAppendQ = extraPrependQ + state.depth;
    if (extraPrependQ === 0 && extraAppendQ === 0) return;

    if (extraPrependQ > 0) {
      const pushOps: PDFOperator[] = Array.from({ length: extraPrependQ }, () =>
        pushGraphicsState(),
      );
      const startStream = PDFContentStream.of(page.doc.context.obj({}), pushOps);
      contents.insert(0, page.doc.context.register(startStream));
    }

    if (extraAppendQ > 0) {
      const popOps: PDFOperator[] = Array.from({ length: extraAppendQ }, () =>
        popGraphicsState(),
      );
      const endStream = PDFContentStream.of(page.doc.context.obj({}), popOps);
      contents.push(page.doc.context.register(endStream));
    }
  } catch {
    // Non-fatal: keep pdf-lib's default q...Q stream wrapping if stream inspection fails
  }
}

/**
 * Converts a rectangle specified in upright visual top-left coordinates
 * `(vx, vy, vw, vh)` into `pdf-lib` `drawImage` / `drawRectangle` parameters
 * `{ x, y, width, height, rotate }` in raw PDF user space.
 */
export function visualRectToPdfDrawParams(
  geo: PdfPageVisualGeometry,
  rect: VisualTopLeftRect,
): PdfRotatedDrawParams {
  const { boxX, boxY, boxWidth, boxHeight, rotation } = geo;
  const { vx, vy, vw, vh } = rect;

  let x: number;
  let y: number;

  switch (rotation) {
    case 90:
      x = boxX + vy + vh;
      y = boxY + vx;
      break;
    case 180:
      x = boxX + boxWidth - vx;
      y = boxY + vy + vh;
      break;
    case 270:
      x = boxX + boxWidth - (vy + vh);
      y = boxY + boxHeight - vx;
      break;
    case 0:
    default:
      x = boxX + vx;
      y = boxY + boxHeight - (vy + vh);
      break;
  }

  return {
    x,
    y,
    width: vw,
    height: vh,
    rotate: degrees(rotation),
    rotateDeg: rotation,
  };
}

/**
 * Converts a visual upright rectangle `(vx, vy, vw, vh)` into an axis-aligned
 * raw PDF bounding box `{ x, y, width, height }` suitable for low-level PDF
 * `rectangle(x, y, width, height)` + `clip()` operators (e.g. perforation seals).
 */
export function visualRectToRawPdfBoundingBox(
  geo: PdfPageVisualGeometry,
  rect: VisualTopLeftRect,
): { x: number; y: number; width: number; height: number } {
  const { boxX, boxY, boxWidth, boxHeight, rotation } = geo;
  const { vx, vy, vw, vh } = rect;

  switch (rotation) {
    case 90:
      return {
        x: boxX + vy,
        y: boxY + vx,
        width: vh,
        height: vw,
      };
    case 180:
      return {
        x: boxX + boxWidth - vx - vw,
        y: boxY + vy,
        width: vw,
        height: vh,
      };
    case 270:
      return {
        x: boxX + boxWidth - vy - vh,
        y: boxY + boxHeight - vx - vw,
        width: vh,
        height: vw,
      };
    case 0:
    default:
      return {
        x: boxX + vx,
        y: boxY + boxHeight - vy - vh,
        width: vw,
        height: vh,
      };
  }
}

/**
 * Fits an image of `(intrinsicWidth, intrinsicHeight)` inside a visual box
 * `(vx, vy, vw, vh)` preserving exact aspect ratio and centering (`object-contain`),
 * in upright visual top-left coordinates.
 */
export function computeContainedVisualRect(
  rect: VisualTopLeftRect,
  intrinsicWidth: number,
  intrinsicHeight: number,
): VisualTopLeftRect {
  const { vx, vy, vw, vh } = rect;
  if (intrinsicWidth <= 0 || intrinsicHeight <= 0 || vw <= 0 || vh <= 0) {
    return rect;
  }
  const scale = Math.min(vw / intrinsicWidth, vh / intrinsicHeight);
  const fitW = intrinsicWidth * scale;
  const fitH = intrinsicHeight * scale;
  return {
    vx: vx + (vw - fitW) / 2,
    vy: vy + (vh - fitH) / 2,
    vw: fitW,
    vh: fitH,
  };
}
