import { describe, expect, it } from 'vitest';
import {
  computeAlphaBoundingBox,
  processRasterPixels,
} from './image-processing';

describe('signatures image-processing', () => {
  it('removes off-white paper background while preserving vermilion red seal ink and cropping tightly', () => {
    const width = 10;
    const height = 10;
    const rgba = new Uint8ClampedArray(width * height * 4);

    // Fill entire canvas with warm slightly shadowed paper background (R=242, G=240, B=236)
    for (let i = 0; i < rgba.length; i += 4) {
      rgba[i] = 242;
      rgba[i + 1] = 240;
      rgba[i + 2] = 236;
      rgba[i + 3] = 255;
    }

    // Stamp red seal pixels in region x: 3..6, y: 2..5
    for (let y = 2; y <= 5; y++) {
      for (let x = 3; x <= 6; x++) {
        const idx = (y * width + x) * 4;
        rgba[idx] = 212;
        rgba[idx + 1] = 38;
        rgba[idx + 2] = 34;
        rgba[idx + 3] = 255;
      }
    }

    const box = processRasterPixels(rgba, width, height, { mode: 'seal' });
    expect(box).toEqual({
      minX: 3,
      minY: 2,
      maxX: 6,
      maxY: 5,
      width: 4,
      height: 4,
    });

    // Corner paper pixel is completely transparent
    expect(rgba[3]).toBe(0);
    // Center seal pixel retains full opacity and red color
    const sealIdx = (3 * width + 4) * 4;
    expect(rgba[sealIdx]).toBe(212);
    expect(rgba[sealIdx + 3]).toBe(255);
  });

  it('removes white paper background for dark handwritten signature ink', () => {
    const width = 8;
    const height = 6;
    const rgba = new Uint8ClampedArray(width * height * 4);

    for (let i = 0; i < rgba.length; i += 4) {
      rgba[i] = 248;
      rgba[i + 1] = 248;
      rgba[i + 2] = 248;
      rgba[i + 3] = 255;
    }

    // Dark navy signature stroke at (2, 1) and (5, 4)
    for (const [x, y] of [
      [2, 1],
      [5, 4],
    ] as const) {
      const idx = (y * width + x) * 4;
      rgba[idx] = 15;
      rgba[idx + 1] = 45;
      rgba[idx + 2] = 92;
      rgba[idx + 3] = 255;
    }

    const box = processRasterPixels(rgba, width, height, { mode: 'signature' });
    expect(box).toEqual({
      minX: 2,
      minY: 1,
      maxX: 5,
      maxY: 4,
      width: 4,
      height: 4,
    });
  });

  it('returns null when image contains only blank white paper', () => {
    const rgba = new Uint8ClampedArray(4 * 4 * 4);
    for (let i = 0; i < rgba.length; i += 4) {
      rgba[i] = 255;
      rgba[i + 1] = 255;
      rgba[i + 2] = 255;
      rgba[i + 3] = 255;
    }
    expect(processRasterPixels(rgba, 4, 4, { mode: 'seal' })).toBeNull();
    expect(computeAlphaBoundingBox(rgba, 4, 4)).toBeNull();
  });
});
