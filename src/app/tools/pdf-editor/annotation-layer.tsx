'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { StampGlyph } from './stamps';
import type { Annotation } from './types';

type Props = {
  annotation: Annotation;
  selected: boolean;
  editable: boolean;
  pageWidth: number;
  pageHeight: number;
  onSelect: (id: string) => void;
  onDeselect: () => void;
  onStartDrag: (id: string, e: React.PointerEvent) => void;
  onChange: (next: Annotation) => void;
  onDelete: (id: string) => void;
  onDuplicate: (id: string) => void;
};

export function AnnotationLayer({
  annotation,
  selected,
  editable,
  pageWidth,
  pageHeight,
  onSelect,
  onDeselect,
  onStartDrag,
  onChange,
  onDelete,
  onDuplicate,
}: Props) {
  const annRef = useRef(annotation);
  useLayoutEffect(() => {
    annRef.current = annotation;
  });
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [liveAnnouncement, setLiveAnnouncement] = useState('');

  const isImage = annotation.type === 'image';
  const minPxW = isImage ? 14 : 24;
  const minPxH = isImage ? 10 : 20;

  const left = annotation.x * pageWidth;
  const top = annotation.y * pageHeight;
  const width = Math.max(minPxW, annotation.width * pageWidth);
  const height = Math.max(minPxH, annotation.height * pageHeight);

  const needsHandle = annotation.type === 'text' || annotation.type === 'note';
  const textIdle = annotation.type === 'text' && !selected;
  const stampIdle = annotation.type === 'stamp' && !selected;

  useEffect(() => {
    if (selected && annotation.type === 'text') {
      textareaRef.current?.focus();
    }
  }, [selected, annotation.type]);

  useEffect(() => {
    if (!liveAnnouncement) return;
    const timer = window.setTimeout(() => setLiveAnnouncement(''), 1000);
    return () => window.clearTimeout(timer);
  }, [liveAnnouncement]);

  const handleDragPointerDown = (e: React.PointerEvent) => {
    if (!editable || e.button !== 0) return;
    onStartDrag(annotation.id, e);
  };

  const onResizePointerDown = (e: React.PointerEvent) => {
    if (!editable || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    onSelect(annotation.id);
    const start = {
      mx: e.clientX,
      my: e.clientY,
      w: annRef.current.width,
      h: annRef.current.height,
      wPx: Math.max(1, annRef.current.width * pageWidth),
      hPx: Math.max(1, annRef.current.height * pageHeight),
    };

    const move = (ev: PointerEvent) => {
      const cur = annRef.current;
      const dxPx = ev.clientX - start.mx;
      const dyPx = ev.clientY - start.my;

      if (cur.type === 'image' && !ev.shiftKey) {
        const dominantScale =
          Math.abs(dxPx) >= Math.abs(dyPx)
            ? (start.wPx + dxPx) / start.wPx
            : (start.hPx + dyPx) / start.hPx;
        const minScale = Math.max(14 / start.wPx, 10 / start.hPx);
        const maxScaleW = ((1 - cur.x) * pageWidth) / start.wPx;
        const maxScaleH = ((1 - cur.y) * pageHeight) / start.hPx;
        const clampedScale = Math.min(
          Math.min(maxScaleW, maxScaleH),
          Math.max(minScale, dominantScale)
        );
        onChange({
          ...cur,
          width: (start.wPx * clampedScale) / pageWidth,
          height: (start.hPx * clampedScale) / pageHeight,
        });
        return;
      }

      const dw = dxPx / pageWidth;
      const dh = dyPx / pageHeight;
      const minWFrac = cur.type === 'image' ? 0.015 : 0.04;
      const minHFrac = cur.type === 'image' ? 0.012 : 0.03;
      onChange({
        ...cur,
        width: Math.min(1 - cur.x, Math.max(minWFrac, start.w + dw)),
        height: Math.min(1 - cur.y, Math.max(minHFrac, start.h + dh)),
      });
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };

  useEffect(() => {
    if (!selected || !editable) return;
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      const typing = tag === 'TEXTAREA' || tag === 'INPUT' || tag === 'SELECT';

      if (e.key === 'Escape') {
        e.preventDefault();
        onDeselect();
        return;
      }

      if (!typing && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
        e.preventDefault();
        const cur = annRef.current;
        const stepPx = e.shiftKey ? 12 : 2;
        const dx =
          e.key === 'ArrowLeft'
            ? -stepPx / pageWidth
            : e.key === 'ArrowRight'
              ? stepPx / pageWidth
              : 0;
        const dy =
          e.key === 'ArrowUp'
            ? -stepPx / pageHeight
            : e.key === 'ArrowDown'
              ? stepPx / pageHeight
              : 0;
        const dirLabel =
          e.key === 'ArrowUp'
            ? '向上微調'
            : e.key === 'ArrowDown'
              ? '向下微調'
              : e.key === 'ArrowLeft'
                ? '向左微調'
                : '向右微調';
        onChange({
          ...cur,
          x: Math.min(1 - cur.width, Math.max(0, cur.x + dx)),
          y: Math.min(1 - cur.height, Math.max(0, cur.y + dy)),
        });
        setLiveAnnouncement(`物件已${dirLabel}`);
        return;
      }

      if ((e.key === 'Delete' || e.key === 'Backspace') && !typing) {
        e.preventDefault();
        onDelete(annotation.id);
        return;
      }

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        onDuplicate(annotation.id);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [annotation.id, editable, onChange, onDelete, onDeselect, onDuplicate, pageHeight, pageWidth, selected]);

  const shellClass = selected
    ? 'ring-2 ring-td-apex ring-offset-1 z-20'
    : textIdle || stampIdle
      ? 'hover:outline hover:outline-1 hover:outline-dashed hover:outline-td-blue/40'
      : 'hover:ring-1 hover:ring-td-blue/40';

  const badgePositionClass = top < 28 ? '-bottom-6' : '-top-6';

  return (
    <div
      className={`absolute ${shellClass}`}
      style={{
        left,
        top,
        width,
        height,
        ...(editable && !needsHandle
          ? {
              touchAction: 'none',
              WebkitUserSelect: 'none',
              userSelect: 'none',
            }
          : {}),
      }}
      onClick={(e) => {
        e.stopPropagation();
        if (editable) onSelect(annotation.id);
      }}
      onPointerDown={!needsHandle ? handleDragPointerDown : undefined}
    >
      <div className="sr-only-live" aria-live="polite">
        {liveAnnouncement}
      </div>

      {/* 文字／便利貼專用上方工具列（不換行、可跨頁拖曳） */}
      {editable && selected && needsHandle && (
        <div
          className={`absolute left-0 z-20 flex h-5 min-w-max cursor-grab items-center gap-1.5 whitespace-nowrap rounded-md bg-td-blue-dark px-2 shadow-sm active:cursor-grabbing ${badgePositionClass}`}
          style={{
            touchAction: 'none',
            WebkitUserSelect: 'none',
            userSelect: 'none',
          }}
          onPointerDown={handleDragPointerDown}
          title="拖曳移動（可直接跨頁拖到其他頁）"
        >
          <span className="text-[10px] font-medium text-white/90">⠿ 拖曳</span>
          <button
            type="button"
            className="rounded px-1 text-[10px] text-white/80 hover:bg-white/15 hover:text-white"
            onClick={(e) => {
              e.stopPropagation();
              onDuplicate(annotation.id);
            }}
            onPointerDown={(e) => e.stopPropagation()}
            title="複製 (⌘D)"
          >
            複製
          </button>
          <button
            type="button"
            className="rounded bg-td-apex px-1.5 text-[10px] font-semibold text-td-blue-dark hover:bg-td-apex-dark hover:text-white"
            onClick={(e) => {
              e.stopPropagation();
              onDeselect();
            }}
            onPointerDown={(e) => e.stopPropagation()}
            title="完成編輯（Esc）"
          >
            完成
          </button>
        </div>
      )}

      {annotation.type === 'text' &&
        (selected ? (
          <textarea
            ref={textareaRef}
            className="h-full w-full resize-none overflow-hidden border border-dashed border-td-blue/40 bg-white/80 p-1 outline-none"
            style={{
              color: annotation.color,
              fontSize: annotation.fontSize,
              fontWeight: annotation.bold ? 700 : 400,
              lineHeight: 1.25,
            }}
            value={annotation.content}
            disabled={!editable}
            onChange={(e) => onChange({ ...annotation, content: e.target.value })}
            onPointerDown={(e) => e.stopPropagation()}
            placeholder="輸入文字…"
          />
        ) : (
          <div
            className="h-full w-full overflow-hidden whitespace-pre-wrap break-words bg-transparent p-1"
            style={{
              color: annotation.color,
              fontSize: annotation.fontSize,
              fontWeight: annotation.bold ? 700 : 400,
              lineHeight: 1.25,
            }}
          >
            {annotation.content || (editable ? '（空白文字，點一下編輯）' : '')}
          </div>
        ))}

      {annotation.type === 'image' && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={annotation.src}
          alt={annotation.isSignature ? '手寫塗鴉簽名圖片' : '插入圖片'}
          className={`h-full w-full object-contain select-none ${
            editable ? 'cursor-grab active:cursor-grabbing' : ''
          }`}
          draggable={false}
        />
      )}

      {annotation.type === 'rect' && (
        <div
          className={`h-full w-full ${editable ? 'cursor-move' : ''}`}
          style={{
            border: `${annotation.strokeWidth}px solid ${annotation.strokeColor}`,
            background:
              annotation.fillColor === 'transparent'
                ? 'transparent'
                : `${annotation.fillColor}26`,
          }}
        />
      )}

      {annotation.type === 'highlight' && (
        <div
          className={`h-full w-full ${editable ? 'cursor-move' : ''}`}
          style={{ backgroundColor: `${annotation.color}59` }}
        />
      )}

      {annotation.type === 'note' && (
        <div
          className="flex h-full w-full flex-col overflow-hidden rounded-sm border border-amber-400/60 shadow-sm"
          style={{ backgroundColor: annotation.color }}
        >
          {selected ? (
            <textarea
              className="min-h-0 flex-1 resize-none bg-transparent p-1.5 text-xs text-td-blue-dark outline-none"
              value={annotation.content}
              disabled={!editable}
              onChange={(e) => onChange({ ...annotation, content: e.target.value })}
              onPointerDown={(e) => e.stopPropagation()}
              placeholder="備註…"
            />
          ) : (
            <div className="flex-1 overflow-hidden whitespace-pre-wrap p-1.5 text-xs text-td-blue-dark">
              {annotation.content || (editable ? '（空白便利貼）' : '')}
            </div>
          )}
        </div>
      )}

      {annotation.type === 'stamp' && (
        <div className={`h-full w-full ${editable ? 'cursor-move' : ''}`}>
          <StampGlyph kind={annotation.kind} color={annotation.color} />
        </div>
      )}

      {editable && selected && (
        <>
          {!needsHandle && (
            <div
              className={`absolute left-1/2 z-20 flex -translate-x-1/2 items-center gap-1 whitespace-nowrap ${badgePositionClass}`}
            >
              <button
                type="button"
                aria-label="拖曳把手（可直接跨頁拖曳至其他頁面，或使用方向鍵微調）"
                onPointerDown={handleDragPointerDown}
                className="cursor-grab rounded bg-td-blue-dark px-2 py-0.5 text-[10px] font-medium text-white/95 shadow-sm active:cursor-grabbing"
                style={{
                  touchAction: 'none',
                  WebkitUserSelect: 'none',
                  userSelect: 'none',
                }}
                title="按住圖片或此處可直接跨頁拖曳至任意頁面"
              >
                ⠿ 拖曳
              </button>
              <button
                type="button"
                className="rounded bg-td-blue-dark px-2 py-0.5 text-[10px] font-medium text-white/95 shadow-sm hover:bg-td-blue"
                onClick={(e) => {
                  e.stopPropagation();
                  onDuplicate(annotation.id);
                }}
                onPointerDown={(e) => e.stopPropagation()}
                title="複製 (⌘D)"
              >
                複製
              </button>
            </div>
          )}
          <button
            type="button"
            data-resize
            aria-label="拖曳調整大小（圖片預設等比例縮放，按住 Shift 可自由調整長寬）"
            title="拖曳右下角縮放大小"
            className="absolute -bottom-1.5 -right-1.5 z-20 h-3.5 w-3.5 cursor-se-resize rounded-sm border border-white bg-td-apex shadow"
            style={{
              touchAction: 'none',
              WebkitUserSelect: 'none',
              userSelect: 'none',
            }}
            onPointerDown={onResizePointerDown}
          />
        </>
      )}
    </div>
  );
}
