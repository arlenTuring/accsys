'use client';

import {
  DEFAULT_STAMP_COLOR,
  resolveStampStyle,
  type StampKind,
} from './types';

export type StampDrawOptions = {
  kind: StampKind;
  color?: string;
  fillColor?: string;
  strokeColor?: string;
  strokeWidth?: number;
};

/**
 * Inline SVG glyph for both toolbar icon buttons (when `widthPx`/`heightPx` are
 * omitted) and 1:1 WYSIWYG document annotations (when `widthPx`/`heightPx` are
 * provided).
 */
export function StampGlyph({
  kind,
  color = DEFAULT_STAMP_COLOR,
  fillColor,
  strokeColor,
  strokeWidth,
  widthPx,
  heightPx,
  className = '',
}: StampDrawOptions & {
  widthPx?: number;
  heightPx?: number;
  className?: string;
}) {
  // Toolbar preset icon mode (compact 24x24 preview)
  if (widthPx === undefined || heightPx === undefined) {
    const common = {
      fill: 'none' as const,
      stroke: color,
      strokeWidth: 2.2,
      strokeLinecap: 'round' as const,
      strokeLinejoin: 'round' as const,
    };

    return (
      <svg viewBox="0 0 24 24" className={`h-full w-full ${className}`} aria-hidden>
        {kind === 'check' && (
          <path {...common} d="M4 12.5 L9.5 18 L20 5.5" strokeWidth={2.8} />
        )}
        {kind === 'cross' && (
          <>
            <path {...common} d="M6 6 L18 18" strokeWidth={2.8} />
            <path {...common} d="M18 6 L6 18" strokeWidth={2.8} />
          </>
        )}
        {kind === 'square' && (
          <rect x="4" y="4" width="16" height="16" rx="0.5" {...common} strokeWidth={2.4} />
        )}
        {kind === 'square_fill' && (
          <rect x="4" y="4" width="16" height="16" fill={color} stroke={color} />
        )}
        {kind === 'circle' && <circle cx="12" cy="12" r="8" {...common} strokeWidth={2.4} />}
        {kind === 'circle_fill' && <circle cx="12" cy="12" r="8" fill={color} stroke={color} />}
        {kind === 'checkbox' && (
          <rect x="4" y="4" width="16" height="16" rx="1.5" {...common} strokeWidth={2.2} />
        )}
        {kind === 'line' && <path {...common} d="M2 18 H22" strokeWidth={2.4} />}
        {kind === 'arrow' && (
          <>
            <path {...common} d="M3 12 H19" strokeWidth={2.4} />
            <path {...common} d="M14 6 L20 12 L14 18" strokeWidth={2.4} />
          </>
        )}
      </svg>
    );
  }

  // Document WYSIWYG mode matching drawStampOnCanvas 1:1
  const resolved = resolveStampStyle({
    kind,
    color,
    fillColor,
    strokeColor,
    strokeWidth,
  });

  const w = Math.max(2, widthPx);
  const h = Math.max(2, heightPx);
  const hasFill = Boolean(resolved.fillColor && resolved.fillColor !== 'transparent');
  const hasStroke = Boolean(
    resolved.strokeColor &&
      resolved.strokeColor !== 'transparent' &&
      resolved.strokeWidth > 0,
  );
  const sw = hasStroke ? resolved.strokeWidth : 0;
  const inset = hasStroke ? Math.max(0, Math.min(Math.min(w, h) / 2 - 0.25, sw / 2)) : 0;

  const rxBox = Math.max(0.5, w - inset * 2);
  const ryBox = Math.max(0.5, h - inset * 2);

  const pad = Math.max(inset, sw * 0.6 + 1);
  const iw = Math.max(1, w - pad * 2);
  const ih = Math.max(1, h - pad * 2);

  return (
    <svg
      viewBox={`0 0 ${w} ${h}`}
      preserveAspectRatio="none"
      className={`block h-full w-full ${className}`}
      aria-hidden
    >
      {(kind === 'square' || kind === 'square_fill' || kind === 'checkbox') && (
        <rect
          x={inset}
          y={inset}
          width={rxBox}
          height={ryBox}
          rx={kind === 'checkbox' ? Math.min(3, Math.min(w, h) * 0.06) : 0}
          fill={hasFill ? resolved.fillColor : 'none'}
          stroke={hasStroke ? resolved.strokeColor : 'none'}
          strokeWidth={sw}
          strokeLinejoin="miter"
        />
      )}

      {(kind === 'circle' || kind === 'circle_fill') && (
        <ellipse
          cx={w / 2}
          cy={h / 2}
          rx={Math.max(0.5, w / 2 - inset)}
          ry={Math.max(0.5, h / 2 - inset)}
          fill={hasFill ? resolved.fillColor : 'none'}
          stroke={hasStroke ? resolved.strokeColor : 'none'}
          strokeWidth={sw}
        />
      )}

      {(kind === 'check' || kind === 'cross' || kind === 'line' || kind === 'arrow') && (
        <>
          {hasFill && <rect x={0} y={0} width={w} height={h} fill={resolved.fillColor} />}
          {hasStroke && kind === 'check' && (
            <path
              d={`M ${pad + iw * 0.1} ${pad + ih * 0.54} L ${pad + iw * 0.38} ${pad + ih * 0.82} L ${pad + iw * 0.9} ${pad + ih * 0.16}`}
              fill="none"
              stroke={resolved.strokeColor}
              strokeWidth={sw}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          )}
          {hasStroke && kind === 'cross' && (
            <>
              <path
                d={`M ${pad + iw * 0.16} ${pad + ih * 0.16} L ${pad + iw * 0.84} ${pad + ih * 0.84}`}
                fill="none"
                stroke={resolved.strokeColor}
                strokeWidth={sw}
                strokeLinecap="round"
              />
              <path
                d={`M ${pad + iw * 0.84} ${pad + ih * 0.16} L ${pad + iw * 0.16} ${pad + ih * 0.84}`}
                fill="none"
                stroke={resolved.strokeColor}
                strokeWidth={sw}
                strokeLinecap="round"
              />
            </>
          )}
          {hasStroke && kind === 'line' && (
            <line
              x1={Math.max(1, sw / 2)}
              y1={h * 0.5}
              x2={Math.max(1, w - sw / 2)}
              y2={h * 0.5}
              stroke={resolved.strokeColor}
              strokeWidth={sw}
              strokeLinecap="round"
            />
          )}
          {hasStroke && kind === 'arrow' && (
            <>
              <line
                x1={pad + iw * 0.08}
                y1={h / 2}
                x2={pad + iw * 0.88}
                y2={h / 2}
                stroke={resolved.strokeColor}
                strokeWidth={sw}
                strokeLinecap="round"
              />
              <path
                d={`M ${pad + iw * 0.58} ${pad + ih * 0.2} L ${pad + iw * 0.9} ${h / 2} L ${pad + iw * 0.58} ${pad + ih * 0.8}`}
                fill="none"
                stroke={resolved.strokeColor}
                strokeWidth={sw}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </>
          )}
        </>
      )}
    </svg>
  );
}

/** Draw stamp onto a 2D canvas for PDF export with exact 1:1 parity to StampGlyph. */
export function drawStampOnCanvas(
  ctx: CanvasRenderingContext2D,
  options: StampDrawOptions,
  width: number,
  height: number,
) {
  const resolved = resolveStampStyle({
    kind: options.kind,
    color: options.color ?? DEFAULT_STAMP_COLOR,
    fillColor: options.fillColor,
    strokeColor: options.strokeColor,
    strokeWidth: options.strokeWidth,
  });

  const w = Math.max(2, width);
  const h = Math.max(2, height);
  const hasFill = Boolean(resolved.fillColor && resolved.fillColor !== 'transparent');
  const hasStroke = Boolean(
    resolved.strokeColor &&
      resolved.strokeColor !== 'transparent' &&
      resolved.strokeWidth > 0,
  );
  if (!hasFill && !hasStroke) return;

  const sw = hasStroke ? resolved.strokeWidth : 0;
  const inset = hasStroke ? Math.max(0, Math.min(Math.min(w, h) / 2 - 0.25, sw / 2)) : 0;
  const rxBox = Math.max(0.5, w - inset * 2);
  const ryBox = Math.max(0.5, h - inset * 2);
  const pad = Math.max(inset, sw * 0.6 + 1);
  const iw = Math.max(1, w - pad * 2);
  const ih = Math.max(1, h - pad * 2);

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  const { kind } = options;

  if (kind === 'square' || kind === 'square_fill' || kind === 'checkbox') {
    ctx.lineJoin = 'miter';
    const radius = kind === 'checkbox' ? Math.min(3, Math.min(w, h) * 0.06) : 0;
    ctx.beginPath();
    if (radius > 0 && typeof ctx.roundRect === 'function') {
      ctx.roundRect(inset, inset, rxBox, ryBox, radius);
    } else {
      ctx.rect(inset, inset, rxBox, ryBox);
    }
    if (hasFill) {
      ctx.fillStyle = resolved.fillColor;
      ctx.fill();
    }
    if (hasStroke) {
      ctx.strokeStyle = resolved.strokeColor;
      ctx.lineWidth = sw;
      ctx.stroke();
    }
    ctx.restore();
    return;
  }

  if (kind === 'circle' || kind === 'circle_fill') {
    ctx.beginPath();
    ctx.ellipse(
      w / 2,
      h / 2,
      Math.max(0.5, w / 2 - inset),
      Math.max(0.5, h / 2 - inset),
      0,
      0,
      Math.PI * 2,
    );
    if (hasFill) {
      ctx.fillStyle = resolved.fillColor;
      ctx.fill();
    }
    if (hasStroke) {
      ctx.strokeStyle = resolved.strokeColor;
      ctx.lineWidth = sw;
      ctx.stroke();
    }
    ctx.restore();
    return;
  }

  // Open stroke stamps: check, cross, line, arrow
  if (hasFill) {
    ctx.fillStyle = resolved.fillColor;
    ctx.fillRect(0, 0, w, h);
  }

  if (hasStroke) {
    ctx.strokeStyle = resolved.strokeColor;
    ctx.lineWidth = sw;
    ctx.beginPath();
    if (kind === 'check') {
      ctx.moveTo(pad + iw * 0.1, pad + ih * 0.54);
      ctx.lineTo(pad + iw * 0.38, pad + ih * 0.82);
      ctx.lineTo(pad + iw * 0.9, pad + ih * 0.16);
    } else if (kind === 'cross') {
      ctx.moveTo(pad + iw * 0.16, pad + ih * 0.16);
      ctx.lineTo(pad + iw * 0.84, pad + ih * 0.84);
      ctx.moveTo(pad + iw * 0.84, pad + ih * 0.16);
      ctx.lineTo(pad + iw * 0.16, pad + ih * 0.84);
    } else if (kind === 'line') {
      ctx.moveTo(Math.max(1, sw / 2), h * 0.5);
      ctx.lineTo(Math.max(1, w - sw / 2), h * 0.5);
    } else if (kind === 'arrow') {
      ctx.moveTo(pad + iw * 0.08, h / 2);
      ctx.lineTo(pad + iw * 0.88, h / 2);
      ctx.moveTo(pad + iw * 0.58, pad + ih * 0.2);
      ctx.lineTo(pad + iw * 0.9, h / 2);
      ctx.lineTo(pad + iw * 0.58, pad + ih * 0.8);
    }
    ctx.stroke();
  }

  ctx.restore();
}

export async function renderStampPng(
  options: StampDrawOptions,
  widthPx: number,
  heightPx: number,
): Promise<Uint8Array | null> {
  const resolved = resolveStampStyle({
    kind: options.kind,
    color: options.color ?? DEFAULT_STAMP_COLOR,
    fillColor: options.fillColor,
    strokeColor: options.strokeColor,
    strokeWidth: options.strokeWidth,
  });
  const hasFill = Boolean(resolved.fillColor && resolved.fillColor !== 'transparent');
  const hasStroke = Boolean(
    resolved.strokeColor &&
      resolved.strokeColor !== 'transparent' &&
      resolved.strokeWidth > 0,
  );
  if (!hasFill && !hasStroke) {
    // Fully transparent stamp — nothing needs to be drawn onto the exported PDF
    return null;
  }

  const dpr = 2;
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(2, Math.round(widthPx * dpr));
  canvas.height = Math.max(2, Math.round(heightPx * dpr));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('無法建立圖章畫布');
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, widthPx, heightPx);
  drawStampOnCanvas(ctx, options, widthPx, heightPx);

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('圖章 PNG 失敗'))), 'image/png');
  });
  return new Uint8Array(await blob.arrayBuffer());
}
