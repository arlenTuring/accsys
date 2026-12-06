export type EditorTool =
  | 'select'
  | 'text'
  | 'image'
  | 'draw'
  | 'rect'
  | 'highlight'
  | 'note'
  | 'stamp';

export type StampKind =
  | 'check'
  | 'cross'
  | 'square'
  | 'square_fill'
  | 'circle'
  | 'circle_fill'
  | 'checkbox'
  | 'line'
  | 'arrow';

export type AnnotationBase = {
  id: string;
  pageIndex: number;
  /** Position / size as fraction of page (0–1) */
  x: number;
  y: number;
  width: number;
  height: number;
};

export type TextAnnotation = AnnotationBase & {
  type: 'text';
  content: string;
  /** Text color ('transparent' or '#RRGGBB') */
  color: string;
  fontSize: number;
  bold?: boolean;
  /** Background fill color ('transparent' or '#RRGGBB') */
  backgroundColor?: string;
  /** Box border color ('transparent' or '#RRGGBB') */
  borderColor?: string;
  /** Box border thickness in logical px (0 = no border) */
  borderWidth?: number;
};

export type ImageAnnotation = AnnotationBase & {
  type: 'image';
  src: string;
  isSignature?: boolean;
};

export type RectAnnotation = AnnotationBase & {
  type: 'rect';
  strokeColor: string;
  fillColor: string;
  strokeWidth: number;
};

export type HighlightAnnotation = AnnotationBase & {
  type: 'highlight';
  color: string;
};

export type NoteAnnotation = AnnotationBase & {
  type: 'note';
  content: string;
  color: string;
};

export type StampAnnotation = AnnotationBase & {
  type: 'stamp';
  kind: StampKind;
  /** Legacy fallback color */
  color: string;
  /** Interior / background color ('transparent' or '#RRGGBB') */
  fillColor?: string;
  /** Outline / stroke color ('transparent' or '#RRGGBB') */
  strokeColor?: string;
  /** Outline / stroke thickness in logical px (0 = no outline) */
  strokeWidth?: number;
};

export type Annotation =
  | TextAnnotation
  | ImageAnnotation
  | RectAnnotation
  | HighlightAnnotation
  | NoteAnnotation
  | StampAnnotation;

export type PageSize = {
  width: number;
  height: number;
};

export type StampPreset = {
  kind: StampKind;
  label: string;
  /** Default size as fraction of page width (square-ish) */
  defaultSize: number;
};

export const STAMP_PRESETS: StampPreset[] = [
  { kind: 'check', label: '勾勾 ✓', defaultSize: 0.035 },
  { kind: 'cross', label: '叉叉 ✕', defaultSize: 0.035 },
  { kind: 'checkbox', label: '核取框 ☐', defaultSize: 0.03 },
  { kind: 'square', label: '空心黑框', defaultSize: 0.04 },
  { kind: 'square_fill', label: '實心黑塊', defaultSize: 0.03 },
  { kind: 'circle', label: '空心圓 ○', defaultSize: 0.035 },
  { kind: 'circle_fill', label: '實心圓 ●', defaultSize: 0.03 },
  { kind: 'line', label: '底線', defaultSize: 0.12 },
  { kind: 'arrow', label: '箭頭 →', defaultSize: 0.05 },
];

export const DEFAULT_TEXT_COLOR = '#000000';
export const DEFAULT_TEXT_BORDER_WIDTH = 1.5;
export const DEFAULT_INK_COLOR = '#111111';
export const DEFAULT_HIGHLIGHT = '#E8A838';
export const DEFAULT_RECT_STROKE = '#1B6FD1';
export const DEFAULT_NOTE_COLOR = '#FEF6E8';
export const DEFAULT_STAMP_COLOR = '#111111';
export const DEFAULT_STAMP_STROKE_WIDTH = 2.5;

export type ResolvedStampStyle = {
  fillColor: string;
  strokeColor: string;
  strokeWidth: number;
};

export function isFilledStampKind(kind: StampKind): boolean {
  return kind === 'square_fill' || kind === 'circle_fill';
}

export function resolveStampStyle(
  stamp: Pick<
    StampAnnotation,
    'kind' | 'color' | 'fillColor' | 'strokeColor' | 'strokeWidth'
  >,
): ResolvedStampStyle {
  const filledPreset = isFilledStampKind(stamp.kind);
  const fillColor =
    stamp.fillColor ?? (filledPreset ? stamp.color || DEFAULT_STAMP_COLOR : 'transparent');
  const strokeColor =
    stamp.strokeColor ?? (filledPreset ? 'transparent' : stamp.color || DEFAULT_STAMP_COLOR);
  const strokeWidth =
    typeof stamp.strokeWidth === 'number'
      ? Math.max(0, stamp.strokeWidth)
      : filledPreset && strokeColor === 'transparent'
        ? 0
        : DEFAULT_STAMP_STROKE_WIDTH;

  return { fillColor, strokeColor, strokeWidth };
}

export type ResolvedTextStyle = {
  color: string;
  backgroundColor: string;
  borderColor: string;
  borderWidth: number;
};

export function resolveTextStyle(
  ann: Pick<TextAnnotation, 'color' | 'backgroundColor' | 'borderColor' | 'borderWidth'>,
): ResolvedTextStyle {
  const color = ann.color || DEFAULT_TEXT_COLOR;
  const backgroundColor = ann.backgroundColor ?? 'transparent';
  const borderColor = ann.borderColor ?? 'transparent';
  const borderWidth =
    typeof ann.borderWidth === 'number'
      ? Math.max(0, ann.borderWidth)
      : borderColor !== 'transparent'
        ? DEFAULT_TEXT_BORDER_WIDTH
        : 0;
  return { color, backgroundColor, borderColor, borderWidth };
}

/** Minimum normalized page fraction (0.1% of page width/height ≈ 0.6pt on A4) so boxes can shrink freely. */
export const MIN_ANNOTATION_FRAC = 0.001;

/** Minimum rendered screen pixel size so an annotation remains clickable/grabbable without blocking micro-shrinking. */
export const MIN_ANNOTATION_SCREEN_PX = 4;

/**
 * Adaptive logical padding (0..4 px) for text annotations:
 * spacious boxes keep 4px padding, while boxes shrunk tightly around a word/mask
 * (e.g. `***` over digits) smoothly reduce padding to 0 so text is never clipped.
 */
export function computeTextBoxPadding(
  logicalWidth: number,
  logicalHeight: number,
  fontSize: number,
): number {
  const roomY = (logicalHeight - fontSize) / 2;
  const roomX = (logicalWidth - fontSize * 0.5) / 2;
  const room = Math.min(roomY, roomX);
  return Math.max(0, Math.min(4, Math.floor(room)));
}

export function computeTextLineHeightMultiplier(
  logicalHeight: number,
  fontSize: number,
): number {
  return logicalHeight < fontSize * 1.35 ? 1.0 : 1.25;
}


