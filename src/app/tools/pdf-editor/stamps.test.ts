import { describe, expect, it } from 'vitest';
import {
  computeTextBoxPadding,
  computeTextLineHeightMultiplier,
  DEFAULT_STAMP_STROKE_WIDTH,
  DEFAULT_TEXT_BORDER_WIDTH,
  DEFAULT_TEXT_COLOR,
  isFilledStampKind,
  MIN_ANNOTATION_FRAC,
  MIN_ANNOTATION_SCREEN_PX,
  resolveStampStyle,
  resolveTextStyle,
} from './types';

describe('resolveStampStyle', () => {
  it('defaults outlined stamps to transparent fill and colored stroke', () => {
    const style = resolveStampStyle({
      kind: 'square',
      color: '#112233',
    });
    expect(style).toEqual({
      fillColor: 'transparent',
      strokeColor: '#112233',
      strokeWidth: DEFAULT_STAMP_STROKE_WIDTH,
    });
  });

  it('defaults filled stamps (square_fill / circle_fill) to colored fill and transparent stroke', () => {
    expect(isFilledStampKind('square_fill')).toBe(true);
    expect(isFilledStampKind('circle_fill')).toBe(true);
    expect(isFilledStampKind('checkbox')).toBe(false);

    const style = resolveStampStyle({
      kind: 'square_fill',
      color: '#AA0000',
    });
    expect(style).toEqual({
      fillColor: '#AA0000',
      strokeColor: 'transparent',
      strokeWidth: 0,
    });
  });

  it('allows independent custom fill, stroke, thickness, and full transparency', () => {
    const custom = resolveStampStyle({
      kind: 'checkbox',
      color: '#111111',
      fillColor: '#F8FAFC',
      strokeColor: '#DC2626',
      strokeWidth: 4.5,
    });
    expect(custom).toEqual({
      fillColor: '#F8FAFC',
      strokeColor: '#DC2626',
      strokeWidth: 4.5,
    });

    const bothTransparent = resolveStampStyle({
      kind: 'square',
      color: '#111111',
      fillColor: 'transparent',
      strokeColor: 'transparent',
      strokeWidth: 0,
    });
    expect(bothTransparent).toEqual({
      fillColor: 'transparent',
      strokeColor: 'transparent',
      strokeWidth: 0,
    });
  });
});

describe('resolveTextStyle', () => {
  it('defaults legacy text annotations to transparent background and transparent border', () => {
    expect(resolveTextStyle({ color: '#1E293B' })).toEqual({
      color: '#1E293B',
      backgroundColor: 'transparent',
      borderColor: 'transparent',
      borderWidth: 0,
    });
    expect(resolveTextStyle({ color: '' })).toEqual({
      color: DEFAULT_TEXT_COLOR,
      backgroundColor: 'transparent',
      borderColor: 'transparent',
      borderWidth: 0,
    });
  });

  it('resolves custom background color, border color, and border width', () => {
    expect(
      resolveTextStyle({
        color: '#000000',
        backgroundColor: '#FFFFFF',
        borderColor: '#334155',
        borderWidth: 2,
      }),
    ).toEqual({
      color: '#000000',
      backgroundColor: '#FFFFFF',
      borderColor: '#334155',
      borderWidth: 2,
    });

    // If borderColor is solid and borderWidth was omitted, defaults to DEFAULT_TEXT_BORDER_WIDTH
    expect(
      resolveTextStyle({
        color: '#000000',
        borderColor: '#DC2626',
      }),
    ).toEqual({
      color: '#000000',
      backgroundColor: 'transparent',
      borderColor: '#DC2626',
      borderWidth: DEFAULT_TEXT_BORDER_WIDTH,
    });
  });

  it('allows full transparency on text color, background, and border independently', () => {
    expect(
      resolveTextStyle({
        color: 'transparent',
        backgroundColor: 'transparent',
        borderColor: 'transparent',
        borderWidth: 0,
      }),
    ).toEqual({
      color: 'transparent',
      backgroundColor: 'transparent',
      borderColor: 'transparent',
      borderWidth: 0,
    });
  });
});

describe('micro-shrunk text & annotation box sizing helpers', () => {
  it('allows annotations to shrink down to 0.1% page fraction and 4px screen floor', () => {
    expect(MIN_ANNOTATION_FRAC).toBeLessThanOrEqual(0.002);
    expect(MIN_ANNOTATION_SCREEN_PX).toBeLessThanOrEqual(6);
  });

  it('keeps 4px padding on spacious boxes and shrinks padding to 0px on tight single-line masks (e.g. ***)', () => {
    // Spacious default box
    expect(computeTextBoxPadding(160, 48, 16)).toBe(4);
    expect(computeTextLineHeightMultiplier(48, 16)).toBe(1.25);

    // Tightly shrunk box over digits (e.g. 24x14 px around 14px "***")
    expect(computeTextBoxPadding(24, 14, 14)).toBe(0);
    expect(computeTextLineHeightMultiplier(14, 14)).toBe(1.0);

    // Ultra-tiny box smaller than fontSize never produces negative padding
    expect(computeTextBoxPadding(8, 8, 12)).toBe(0);
  });
});


