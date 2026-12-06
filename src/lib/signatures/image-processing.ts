export type PixelCropBox = {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
};

export type RasterProcessMode = 'seal' | 'signature';

export type RasterProcessOptions = {
  mode: RasterProcessMode;
  /**
   * Background cutoff sensitivity (170..252).
   * Higher = only very bright pixels are removed; Lower = removes darker paper shadows too.
   * Default: 226 for seals, 215 for photographed signatures.
   */
  threshold?: number;
  /** Keep original background without alpha keying (still crops transparent margins if PNG). */
  removeBackground?: boolean;
};

/**
 * Pure pixel-level background removal + ink preservation + tight bounding-box computation.
 * Mutates `rgba` in place (or returns a new buffer) and returns the tight non-transparent crop box.
 */
export function processRasterPixels(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  options: RasterProcessOptions,
): PixelCropBox | null {
  const removeBg = options.removeBackground !== false;
  const defaultThreshold = options.mode === 'seal' ? 226 : 215;
  const threshold = Math.max(150, Math.min(252, options.threshold ?? defaultThreshold));
  const feather = options.mode === 'seal' ? 28 : 32;
  const solidCutoff = threshold - feather;

  if (removeBg) {
    for (let i = 0; i < rgba.length; i += 4) {
      const a = rgba[i + 3]!;
      if (a === 0) continue;

      const r = rgba[i]!;
      const g = rgba[i + 1]!;
      const b = rgba[i + 2]!;

      const maxC = Math.max(r, g, b);
      const minC = Math.min(r, g, b);
      const chroma = maxC - minC;
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;

      // Colored vermilion/blue ink has strong chroma even at medium luminance;
      // dark black/blue pen ink has low luminance.
      const paperScore =
        options.mode === 'seal' ? lum - chroma * 1.45 : lum - chroma * 0.85;

      if (paperScore >= threshold) {
        rgba[i + 3] = 0;
      } else if (paperScore > solidCutoff) {
        const ratio = (threshold - paperScore) / feather;
        const smooth = ratio * ratio * (3 - 2 * ratio); // smoothstep anti-aliased edge
        rgba[i + 3] = Math.round(a * smooth);
      }
    }
  }

  return computeAlphaBoundingBox(rgba, width, height, 18);
}

/**
 * Finds the tightest bounding box of pixels whose alpha >= `minAlpha`.
 */
export function computeAlphaBoundingBox(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  minAlpha = 16,
): PixelCropBox | null {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < height; y++) {
    const rowOffset = y * width * 4;
    for (let x = 0; x < width; x++) {
      const alpha = rgba[rowOffset + x * 4 + 3]!;
      if (alpha >= minAlpha) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) return null;

  return {
    minX,
    minY,
    maxX,
    maxY,
    width: maxX - minX + 1,
    height: maxY - minY + 1,
  };
}

export type ProcessedImageResult = {
  dataUrl: string;
  widthPx: number;
  heightPx: number;
};

/**
 * Browser helper: loads an uploaded image Data URL / Object URL, removes white paper
 * background if enabled, tightly crops to ink/seal bounds, and returns a clean PNG Data URL.
 */
export async function processImageSourceToCroppedPng(
  src: string,
  options: RasterProcessOptions & { maxDimensionPx?: number; paddingPx?: number },
): Promise<ProcessedImageResult> {
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('無法讀取圖片檔案，請確認格式為 PNG、JPG 或 WebP'));
    el.src = src;
  });

  const maxDim = options.maxDimensionPx ?? 900;
  const naturalW = img.naturalWidth || img.width;
  const naturalH = img.naturalHeight || img.height;
  if (naturalW <= 0 || naturalH <= 0) {
    throw new Error('圖片尺寸無效');
  }

  const scale = Math.min(1, maxDim / Math.max(naturalW, naturalH));
  const workW = Math.max(1, Math.round(naturalW * scale));
  const workH = Math.max(1, Math.round(naturalH * scale));

  const workCanvas = document.createElement('canvas');
  workCanvas.width = workW;
  workCanvas.height = workH;
  const workCtx = workCanvas.getContext('2d', { willReadFrequently: true });
  if (!workCtx) throw new Error('瀏覽器不支援 Canvas 影像處理');

  workCtx.clearRect(0, 0, workW, workH);
  workCtx.drawImage(img, 0, 0, workW, workH);

  const imgData = workCtx.getImageData(0, 0, workW, workH);
  const box = processRasterPixels(imgData.data, workW, workH, options);
  if (!box) {
    throw new Error('去背與裁切後未偵測到印泥或筆跡，請調高去背保留度或更換較清晰的圖片');
  }

  workCtx.putImageData(imgData, 0, 0);

  const pad = options.paddingPx ?? 2;
  const outW = box.width + pad * 2;
  const outH = box.height + pad * 2;
  const outCanvas = document.createElement('canvas');
  outCanvas.width = outW;
  outCanvas.height = outH;
  const outCtx = outCanvas.getContext('2d');
  if (!outCtx) throw new Error('瀏覽器不支援 Canvas 影像輸出');

  outCtx.clearRect(0, 0, outW, outH);
  outCtx.drawImage(workCanvas, box.minX, box.minY, box.width, box.height, pad, pad, box.width, box.height);

  return {
    dataUrl: outCanvas.toDataURL('image/png'),
    widthPx: outW,
    heightPx: outH,
  };
}
