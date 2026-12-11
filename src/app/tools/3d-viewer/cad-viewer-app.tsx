'use client';

import Link from 'next/link';
import { formatTaipeiDateTime } from '@/lib/taipei-date';
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from 'react';
import {
  createCadViewerShareLinkAction,
  resolveCadViewerAttachmentMetaAction,
  resolveCadViewerShareTokenAction,
  type ResolvedCadAttachmentSource,
} from '@/lib/cad-viewer/actions';
import { exportCadModel } from '@/lib/cad-viewer/export-cad';
import {
  loadCadModelFromBuffer,
  loadCadModelFromFile,
} from '@/lib/cad-viewer/load-cad-file';
import {
  computeSectionClippingPlane,
  createCadMeasurement,
  DEFAULT_SECTION_PLANE_STATE,
  getMeasurePointColor,
  getMeasureSegmentColor,
} from '@/lib/cad-viewer/measure-and-section';
import {
  buildSampleTuringDrive3dxmlBytes,
  SAMPLE_3DXML_FILENAME,
} from '@/lib/cad-viewer/sample-3dxml';
import type {
  CadExportFormat,
  CadMeasureSnapPoint,
  CadMeasurement,
  CadModel,
  CadSectionPlaneState,
  CadTreeNode,
  CadViewerViewPreset,
  SectionAxis,
  StandardViewId,
  UpAxis,
} from '@/lib/cad-viewer/types';
import {
  CadViewport,
  type CadViewportHandle,
  type PendingMeasureHit,
} from './cad-viewport';

const ACCEPTED_EXTENSIONS =
  '.3dxml,.3drep,.step,.stp,.stpz,.stpxz,.p21,.iges,.igs,.brep,.brp,.zip,.gz,.glb,.gltf,.stl,.obj';

const STANDARD_VIEWS: { id: StandardViewId; label: string }[] = [
  { id: 'iso', label: '等角' },
  { id: 'front', label: '前' },
  { id: 'back', label: '後' },
  { id: 'left', label: '左' },
  { id: 'right', label: '右' },
  { id: 'top', label: '上' },
  { id: 'bottom', label: '下' },
];

type ExportOptionMeta = {
  id: CadExportFormat;
  extLabel: string;
  title: string;
  desc: string;
  category: 'mesh' | 'report';
};

const EXPORT_FORMAT_OPTIONS: ExportOptionMeta[] = [
  {
    id: 'stp',
    extLabel: '.STP',
    title: 'STEP AP214 (.stp)',
    desc: '1:1 mm B-Rep 曲面、BOM 階層與色彩',
    category: 'mesh',
  },
  {
    id: 'step',
    extLabel: '.STEP',
    title: 'STEP AP214 (.step)',
    desc: '保留零件名稱、座標與 RGB 色彩',
    category: 'mesh',
  },
  {
    id: 'glb',
    extLabel: '.GLB',
    title: 'glTF 2.0 (.glb)',
    desc: '保留階層與色彩，適用簡報與 Web 3D',
    category: 'mesh',
  },
  {
    id: 'stl',
    extLabel: '.STL',
    title: 'Binary STL',
    desc: '1:1 mm 三角網格，適用 3D 列印與 CAM',
    category: 'mesh',
  },
  {
    id: '3mf',
    extLabel: '.3MF',
    title: '3MF 積層製造格式',
    desc: '含 mm 單位、多零件名稱與色彩',
    category: 'mesh',
  },
  {
    id: 'obj',
    extLabel: '.OBJ',
    title: 'Wavefront OBJ',
    desc: '保留零件群組、法向量與頂點色彩',
    category: 'mesh',
  },
  {
    id: 'ply',
    extLabel: '.PLY',
    title: 'Stanford PLY',
    desc: '含 RGB 色彩，適用點雲／逆向比對',
    category: 'mesh',
  },
  {
    id: 'usdz',
    extLabel: '.USDZ',
    title: 'Apple USDZ',
    desc: 'macOS 快速預覽與 iOS AR',
    category: 'mesh',
  },
  {
    id: 'pdf',
    extLabel: '.PDF',
    title: 'A4 檢視與量測報告',
    desc: '含 3D 視圖、外廓尺寸、BOM 與量測表',
    category: 'report',
  },
  {
    id: 'html',
    extLabel: '.HTML',
    title: '單檔離線互動 3D HTML',
    desc: '免網路開啟，含可見 BOM、剖面與量測',
    category: 'report',
  },
];

type ActiveCadSource =
  | { kind: 'local' }
  | { kind: 'sample' }
  | { kind: 'attachment'; source: ResolvedCadAttachmentSource };

const SHARE_TTL_OPTIONS: { hours: number; label: string }[] = [
  { hours: 24, label: '24 小時' },
  { hours: 168, label: '7 天（預設）' },
  { hours: 720, label: '30 天' },
];

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatMm(val: number): string {
  if (!Number.isFinite(val)) return '0.0';
  return Math.abs(val) >= 100 ? val.toFixed(1) : val.toFixed(2);
}

function triggerBrowserDownload(
  payload: Uint8Array | Blob,
  mimeType: string,
  fileName: string,
) {
  let blob: Blob;
  if (payload instanceof Blob) {
    blob = payload;
  } else {
    const copy = new Uint8Array(payload.byteLength);
    copy.set(payload);
    blob = new Blob([copy.buffer], { type: mimeType });
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function collectExpandableNodeIds(
  node: CadTreeNode,
  maxDepth = 2,
  depth = 0,
  acc = new Set<string>(),
): Set<string> {
  if (node.children.length > 0 && depth < maxDepth) {
    acc.add(node.id);
    for (const c of node.children) {
      collectExpandableNodeIds(c, maxDepth, depth + 1, acc);
    }
  }
  return acc;
}

function filterTreeByQuery(node: CadTreeNode, queryLower: string): CadTreeNode | null {
  if (!queryLower) return node;
  const selfMatches = node.name.toLowerCase().includes(queryLower);
  if (selfMatches && node.children.length === 0) {
    return node;
  }
  const keptChildren: CadTreeNode[] = [];
  for (const child of node.children) {
    const filtered = filterTreeByQuery(child, queryLower);
    if (filtered) keptChildren.push(filtered);
  }
  if (selfMatches || keptChildren.length > 0) {
    return {
      ...node,
      children: selfMatches && keptChildren.length === 0 ? node.children : keptChildren,
    };
  }
  return null;
}

function findTreeNodeByOccurrenceId(node: CadTreeNode, occId: string): CadTreeNode | null {
  if (node.occurrenceId === occId) return node;
  for (const c of node.children) {
    const found = findTreeNodeByOccurrenceId(c, occId);
    if (found) return found;
  }
  return null;
}

function findTreeNodeById(node: CadTreeNode, nodeId: string): CadTreeNode | null {
  if (node.id === nodeId) return node;
  for (const c of node.children) {
    const found = findTreeNodeById(c, nodeId);
    if (found) return found;
  }
  return null;
}

function CubeIcon({ className = 'h-5 w-5' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      <path d="M12 2.75 20.25 7.5v9L12 21.25 3.75 16.5v-9L12 2.75Z" />
      <path d="M12 12 20.25 7.5M12 12v9.25M12 12 3.75 7.5" />
    </svg>
  );
}

function EyeIcon({ open, className = 'h-4 w-4' }: { open: boolean; className?: string }) {
  if (open) {
    return (
      <svg
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.6}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        className={className}
      >
        <path d="M2.2 10S5 4.8 10 4.8 17.8 10 17.8 10 15 15.2 10 15.2 2.2 10 2.2 10Z" />
        <circle cx="10" cy="10" r="2.3" />
      </svg>
    );
  }
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      <path d="M3 3l14 14M8.4 8.5a2.2 2.2 0 0 0 3.1 3.1" />
      <path d="M5.4 5.6C3.5 7 2.2 10 2.2 10s2.8 5.2 7.8 5.2c1.7 0 3.1-.5 4.3-1.3M10 4.8c5 0 7.8 5.2 7.8 5.2a13.3 13.3 0 0 1-2.1 2.9" />
    </svg>
  );
}

function IsolateIcon({ className = 'h-4 w-4' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      <circle cx="10" cy="10" r="5.5" />
      <circle cx="10" cy="10" r="1.8" />
      <path d="M10 2.2v2.3M10 15.5v2.3M2.2 10h2.3M15.5 10h2.3" />
    </svg>
  );
}

/**
 * 7-way 3D CAD View Cube SVG icon highlighting the active standard view face
 * (`iso`, `front`, `back`, `left`, `right`, `top`, `bottom`).
 */
function StandardViewCubeIcon({
  viewId,
  className = 'h-[18px] w-[18px]',
}: {
  viewId: StandardViewId;
  className?: string;
}) {
  const topFace = 'M12 3.2 L19.6 7.6 L12 12 L4.4 7.6 Z';
  const frontLeftFace = 'M4.4 7.6 L12 12 L12 20.8 L4.4 16.4 Z';
  const frontRightFace = 'M12 12 L19.6 7.6 L19.6 16.4 L12 20.8 Z';
  const backLeftFace = 'M4.4 7.6 L12 3.2 L12 12 L4.4 16.4 Z';
  const backRightFace = 'M12 3.2 L19.6 7.6 L19.6 16.4 L12 12 Z';
  const bottomFace = 'M12 12 L19.6 16.4 L12 20.8 L4.4 16.4 Z';

  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.65}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      {viewId === 'iso' && (
        <>
          <path d={topFace} fill="currentColor" fillOpacity={0.32} stroke="none" />
          <path d={frontLeftFace} fill="currentColor" fillOpacity={0.2} stroke="none" />
          <path d={frontRightFace} fill="currentColor" fillOpacity={0.1} stroke="none" />
        </>
      )}
      {viewId === 'top' && (
        <path d={topFace} fill="currentColor" fillOpacity={0.42} stroke="none" />
      )}
      {viewId === 'front' && (
        <path d={frontLeftFace} fill="currentColor" fillOpacity={0.42} stroke="none" />
      )}
      {viewId === 'right' && (
        <path d={frontRightFace} fill="currentColor" fillOpacity={0.42} stroke="none" />
      )}
      {viewId === 'left' && (
        <>
          <path d={backLeftFace} fill="currentColor" fillOpacity={0.36} stroke="none" />
          <path d="M12 3.2v8.8l-7.6 4.4" strokeDasharray="2 2" strokeWidth={1.35} />
        </>
      )}
      {viewId === 'back' && (
        <>
          <path d={backRightFace} fill="currentColor" fillOpacity={0.36} stroke="none" />
          <path d="M12 3.2v8.8l7.6 4.4" strokeDasharray="2 2" strokeWidth={1.35} />
        </>
      )}
      {viewId === 'bottom' && (
        <>
          <path d={bottomFace} fill="currentColor" fillOpacity={0.4} stroke="none" />
          <path d="M4.4 16.4L12 12l7.6 4.4" strokeDasharray="2 2" strokeWidth={1.35} />
        </>
      )}
      {/* Outer hexagon & visible Y-seam */}
      <path d="M12 3.2L19.6 7.6v8.8L12 20.8l-7.6-4.4V7.6L12 3.2Z" />
      <path d="M4.4 7.6L12 12l7.6-4.4M12 12v8.8" />
    </svg>
  );
}

function FitToViewIcon({ className = 'h-[18px] w-[18px]' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      <path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3" />
      <path
        d="M12 7.8l4.2 2.4v4.6L12 17.2l-4.2-2.4v-4.6L12 7.8Z"
        fill="currentColor"
        fillOpacity={0.16}
      />
    </svg>
  );
}

function MeasureToolIcon({ className = 'h-[18px] w-[18px]' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      <path d="M4 6v12M20 6v12" />
      <path d="M6.5 12h11" />
      <path d="M9.2 9.5L6.5 12l2.7 2.5M14.8 9.5L17.5 12l-2.7 2.5" />
      <circle cx="4" cy="6" r="1.2" fill="currentColor" stroke="none" />
      <circle cx="20" cy="6" r="1.2" fill="currentColor" stroke="none" />
    </svg>
  );
}

function SectionCutIcon({ className = 'h-[18px] w-[18px]' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      {/* Kept solid left half */}
      <path
        d="M12 4.2L5 8.2v7.6l7 4V4.2Z"
        fill="currentColor"
        fillOpacity={0.22}
      />
      {/* Ghosted cut-away right half */}
      <path
        d="M12 4.2l7 4v7.6l-7 4"
        strokeDasharray="2.2 2.2"
        strokeOpacity={0.75}
      />
      {/* Diagonal cutting plane */}
      <path d="M12 2.2v19.6" strokeWidth={2.1} />
    </svg>
  );
}

function ProjectionModeIcon({
  orthographic,
  className = 'h-[18px] w-[18px]',
}: {
  orthographic: boolean;
  className?: string;
}) {
  if (orthographic) {
    return (
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.7}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        className={className}
      >
        <rect
          x="4.5"
          y="7.5"
          width="11"
          height="11"
          rx="1"
          fill="currentColor"
          fillOpacity={0.18}
        />
        <path d="M8.5 4.5h11v11" />
        <path d="M4.5 7.5l4-3M15.5 7.5l4-3M15.5 18.5l4-3" />
      </svg>
    );
  }
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      <rect x="4" y="6" width="11" height="12" rx="1" />
      <rect
        x="11.5"
        y="8.5"
        width="8"
        height="7"
        rx="0.8"
        fill="currentColor"
        fillOpacity={0.16}
      />
      <path d="M4 6l7.5 2.5M15 6l4.5 2.5M4 18l7.5-2.5M15 18l4.5-2.5" strokeDasharray="2 2" />
    </svg>
  );
}

function FeatureEdgesIcon({ className = 'h-[18px] w-[18px]' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.85}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      <path
        d="M12 3.5L19.5 7.8v8.4L12 20.5 4.5 16.2V7.8L12 3.5Z"
        fill="currentColor"
        fillOpacity={0.14}
      />
      <path d="M4.5 7.8L12 12l7.5-4.2M12 12v8.5" strokeWidth={2.1} />
    </svg>
  );
}

function WireframeModeIcon({ className = 'h-[18px] w-[18px]' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.55}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      <path d="M12 3.5L19.5 7.8v8.4L12 20.5 4.5 16.2V7.8L12 3.5Z" />
      <path d="M4.5 7.8L12 12l7.5-4.2M12 12v8.5" />
      {/* Triangulated mesh diagonals */}
      <path d="M12 3.5v8.5M4.5 7.8L12 20.5M19.5 7.8L12 20.5" strokeOpacity={0.75} />
    </svg>
  );
}

function DatumGridIcon({ className = 'h-[18px] w-[18px]' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.65}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      <path d="M3.5 17.5L8 7.5h8l4.5 10H3.5Z" fill="currentColor" fillOpacity={0.12} />
      <path d="M12 7.5v10M9.8 7.5l-2.3 10M14.2 7.5l2.3 10" />
      <path d="M6.4 11h11.2M5 14.2h14" />
    </svg>
  );
}

function UpAxisTriadIcon({ className = 'h-[18px] w-[18px]' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      {/* Vertical Up Axis Arrow */}
      <path d="M11 14V4.2M8.4 6.8L11 4.2l2.6 2.6" strokeWidth={2} />
      {/* Base X / Y horizontal axes */}
      <path d="M11 14l7.5 4.2M11 14l-6.5 3.8" strokeOpacity={0.75} />
    </svg>
  );
}

export function CadViewerApp({
  initialAttachmentId = null,
  initialShareToken = null,
}: {
  initialAttachmentId?: string | null;
  initialShareToken?: string | null;
} = {}) {
  const fileInputId = useId();
  const searchInputId = useId();
  const sectionSliderId = useId();
  const exportDialogTitleId = useId();
  const shareDialogTitleId = useId();
  const shareUrlInputId = useId();
  const viewportContainerId = useId();

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const viewportRef = useRef<CadViewportHandle | null>(null);
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const viewsMenuWrapRef = useRef<HTMLDivElement | null>(null);
  const exportDialogRef = useRef<HTMLDialogElement | null>(null);
  const shareDialogRef = useRef<HTMLDialogElement | null>(null);
  const shareUrlInputRef = useRef<HTMLInputElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const lastAnnouncedCopyMsgRef = useRef('');
  const lastToolbarAnnounceRef = useRef('');
  const autoLoadedInitialRef = useRef(false);
  const measureSeqRef = useRef(0);
  const activeLoadSeqRef = useRef(0);

  const [model, setModel] = useState<CadModel | null>(null);
  const [activeSource, setActiveSource] = useState<ActiveCadSource>({
    kind: 'local',
  });
  const [loadingLabel, setLoadingLabel] = useState<string | null>(null);
  const [loadingPercent, setLoadingPercent] = useState<number | null>(null);
  const [isStreamingPartial, setIsStreamingPartial] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isDraggingOver, setIsDraggingOver] = useState(false);

  // Viewport settings
  const [upAxis, setUpAxis] = useState<UpAxis>('Z');
  const [orthographic, setOrthographic] = useState(false);
  const [showEdges, setShowEdges] = useState(true);
  const [wireframe, setWireframe] = useState(false);
  const [showGrid, setShowGrid] = useState(true);
  const [activeStandardView, setActiveStandardView] =
    useState<StandardViewId>('iso');
  const [viewsMenuOpen, setViewsMenuOpen] = useState(false);
  const [toolbarStatusText, setToolbarStatusText] = useState('');

  // Self-heal stale tabs opened prior to CSP update: probe an 8-byte valid WASM header;
  // if the current Document CSP blocks WebAssembly compilation, reload once to pick up fresh headers.
  useEffect(() => {
    if (typeof window === 'undefined' || typeof WebAssembly === 'undefined') return;
    let cancelled = false;
    const minimalWasm = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
    WebAssembly.compile(minimalWasm)
      .then(() => {
        try {
          window.sessionStorage.removeItem('accsys.cad.wasmCspReloaded');
        } catch {
          /* ignore */
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : String(err);
        if (!/Content Security Policy|unsafe-eval|wasm-unsafe-eval/i.test(msg)) return;
        try {
          if (window.sessionStorage.getItem('accsys.cad.wasmCspReloaded') === '1') return;
          window.sessionStorage.setItem('accsys.cad.wasmCspReloaded', '1');
        } catch {
          return;
        }
        window.location.reload();
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Stage 2: Interactive Shift-to-Snap Distance Measurement Mode
  const [measureMode, setMeasureMode] = useState(false);
  const [measurePoints, setMeasurePoints] = useState<CadMeasureSnapPoint[]>([]);
  const measurePointsRef = useRef<CadMeasureSnapPoint[]>([]);
  const [activeAnchorPoint, setActiveAnchorPoint] =
    useState<CadMeasureSnapPoint | null>(null);
  const activeAnchorRef = useRef<CadMeasureSnapPoint | null>(null);
  const pointSeqRef = useRef(0);
  const [measurements, setMeasurements] = useState<CadMeasurement[]>([]);
  const measurementsRef = useRef<CadMeasurement[]>([]);
  const [rightPanelTab, setRightPanelTab] = useState<'bom' | 'measure'>('bom');
  const [flashingItemId, setFlashingItemId] = useState<string | null>(null);
  const flashTimerRef = useRef<number | null>(null);

  // Stage 2: Dynamic X / Y / Z Section Plane
  const [sectionPlane, setSectionPlane] = useState<CadSectionPlaneState>(
    DEFAULT_SECTION_PLANE_STATE,
  );

  // Stage 2 & 3: Multi-Format Export Dialog
  const [selectedExportFormat, setSelectedExportFormat] =
    useState<CadExportFormat>('stp');
  const [exportingBusy, setExportingBusy] = useState(false);
  const [exportProgressPercent, setExportProgressPercent] = useState<
    number | null
  >(null);

  // Stage 3: Internal Expiring Share Link Dialog & Accessible Copy Feedback
  const [shareTtlHours, setShareTtlHours] = useState(168);
  const [shareIncludeViewPreset, setShareIncludeViewPreset] = useState(true);
  const [shareGeneratedUrl, setShareGeneratedUrl] = useState<string | null>(null);
  const [shareExpiresAtIso, setShareExpiresAtIso] = useState<string | null>(null);
  const [shareBusy, setShareBusy] = useState(false);
  const [copyFeedbackState, setCopyFeedbackState] = useState<
    'idle' | 'copied' | 'failed'
  >('idle');
  const [copyStatusText, setCopyStatusText] = useState('');

  // BOM tree state
  const [hiddenOccIds, setHiddenOccIds] = useState<Set<string>>(() => new Set());
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [expandedNodeIds, setExpandedNodeIds] = useState<Set<string>>(() => new Set());
  const [searchQuery, setSearchQuery] = useState('');
  const [mobileBomOpen, setMobileBomOpen] = useState(false);

  // Modern Web Guidance `dialog` Safari fallback when `closedBy` is unsupported:
  // test pointer coordinates against getBoundingClientRect() and require BOTH pointerdown and pointerup
  // outside so text-selection drags ending on the backdrop do not accidentally dismiss the modal.
  useEffect(() => {
    if ('closedBy' in HTMLDialogElement.prototype) return;
    const dialogs = [exportDialogRef.current, shareDialogRef.current].filter(
      (d): d is HTMLDialogElement => d !== null,
    );
    if (dialogs.length === 0) return;

    const isOutside = (ev: PointerEvent, dialog: HTMLDialogElement) => {
      const r = dialog.getBoundingClientRect();
      return (
        ev.clientX < r.left ||
        ev.clientX > r.right ||
        ev.clientY < r.top ||
        ev.clientY > r.bottom
      );
    };

    const cleanups = dialogs.map((dialog) => {
      let pressedOutside = false;
      const onDown = (ev: PointerEvent) => {
        pressedOutside = isOutside(ev, dialog);
      };
      const onUp = (ev: PointerEvent) => {
        if (pressedOutside && isOutside(ev, dialog)) {
          dialog.close();
        }
        pressedOutside = false;
      };
      dialog.addEventListener('pointerdown', onDown);
      dialog.addEventListener('pointerup', onUp);
      return () => {
        dialog.removeEventListener('pointerdown', onDown);
        dialog.removeEventListener('pointerup', onUp);
      };
    });

    return () => {
      for (const fn of cleanups) fn();
    };
  }, [model]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      if (flashTimerRef.current !== null) {
        window.clearTimeout(flashTimerRef.current);
      }
    };
  }, []);

  const announceToolbarAction = useCallback((baseMessage: string) => {
    const nextMsg =
      lastToolbarAnnounceRef.current === baseMessage
        ? `${baseMessage}\u00A0`
        : baseMessage;
    lastToolbarAnnounceRef.current = nextMsg;
    setToolbarStatusText(nextMsg);
  }, []);

  // Dismiss the 7-way Standard Views Cube Flyout on Escape or outside pointerdown
  useEffect(() => {
    if (!viewsMenuOpen) return;
    const handlePointerDown = (ev: PointerEvent) => {
      const wrap = viewsMenuWrapRef.current;
      if (wrap && !wrap.contains(ev.target as Node)) {
        setViewsMenuOpen(false);
      }
    };
    const handleKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.stopPropagation();
        setViewsMenuOpen(false);
      }
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [viewsMenuOpen]);

  // Modern Web Guidance `toolbar`: Roving-tabindex single-tab-stop fallback for vertical toolbar
  // installed strictly when native `focusGroup` is unsupported.
  useEffect(() => {
    if (
      typeof HTMLElement === 'undefined' ||
      'focusGroup' in HTMLElement.prototype
    ) {
      return;
    }
    const bar = toolbarRef.current;
    if (!bar) return;

    const getToolbarButtons = () =>
      Array.from(
        bar.querySelectorAll<HTMLButtonElement>('button[data-rail-item="true"]'),
      );

    const initialItems = getToolbarButtons();
    initialItems.forEach((btn, idx) => {
      btn.tabIndex = idx === 0 ? 0 : -1;
    });

    const handleFocusIn = (ev: FocusEvent) => {
      const target = ev.target as HTMLButtonElement;
      const items = getToolbarButtons();
      if (items.includes(target)) {
        items.forEach((btn) => {
          btn.tabIndex = btn === target ? 0 : -1;
        });
      }
    };

    const handleKeyDown = (ev: KeyboardEvent) => {
      const items = getToolbarButtons();
      if (items.length === 0) return;
      const currentIdx = items.indexOf(
        document.activeElement as HTMLButtonElement,
      );
      if (currentIdx === -1) return;

      let nextIdx: number | null = null;
      if (ev.key === 'ArrowDown') {
        nextIdx = (currentIdx + 1) % items.length;
      } else if (ev.key === 'ArrowUp') {
        nextIdx = (currentIdx - 1 + items.length) % items.length;
      } else if (ev.key === 'Home') {
        nextIdx = 0;
      } else if (ev.key === 'End') {
        nextIdx = items.length - 1;
      }

      if (nextIdx !== null) {
        ev.preventDefault();
        items.forEach((btn, i) => {
          btn.tabIndex = i === nextIdx ? 0 : -1;
        });
        items[nextIdx]?.focus();
      }
    };

    bar.addEventListener('focusin', handleFocusIn);
    bar.addEventListener('keydown', handleKeyDown);
    return () => {
      bar.removeEventListener('focusin', handleFocusIn);
      bar.removeEventListener('keydown', handleKeyDown);
    };
  }, [model]);

  const applyLoadedModel = useCallback(
    (
      loaded: CadModel,
      source: ActiveCadSource = { kind: 'local' },
      preset?: CadViewerViewPreset,
    ) => {
      measureSeqRef.current = 0;
      pointSeqRef.current = 0;
      activeAnchorRef.current = null;
      measurePointsRef.current = [];
      measurementsRef.current = [];
      setModel(loaded);
      setActiveSource(source);
      setUpAxis(preset?.upAxis ?? loaded.defaultUpAxis);
      setOrthographic(preset?.orthographic ?? false);
      setShowEdges(preset?.showEdges ?? true);
      setWireframe(preset?.wireframe ?? false);
      setActiveStandardView('iso');
      setViewsMenuOpen(false);
      setHiddenOccIds(new Set());
      setSelectedNodeId(null);
      setSearchQuery('');
      setMeasureMode(false);
      setMeasurePoints([]);
      setActiveAnchorPoint(null);
      setMeasurements([]);
      setRightPanelTab('bom');
      setSectionPlane({
        enabled: preset?.sectionEnabled ?? false,
        axis: preset?.sectionAxis ?? 'X',
        percent: preset?.sectionPercent ?? 50,
        inverted: preset?.sectionInverted ?? false,
        showPlaneHelper: true,
      });
      setShareGeneratedUrl(null);
      setShareExpiresAtIso(null);
      setExpandedNodeIds(collectExpandableNodeIds(loaded.rootNode, 2));
      setErrorMessage(null);
    },
    [],
  );

  const loadAuthorizedAttachmentSource = useCallback(
    async (
      source: ResolvedCadAttachmentSource,
      preset?: CadViewerViewPreset,
    ) => {
      setLoadingLabel(
        `正在載入已通過安全掃描之單據附件 ${source.fileName}…`,
      );
      setErrorMessage(null);
      try {
        const res = await fetch(source.downloadUrl, {
          credentials: 'same-origin',
          cache: 'no-store',
          signal: AbortSignal.timeout(60_000),
        });
        if (!res.ok) {
          throw new Error(
            res.status === 409
              ? '此附件尚未通過安全掃描或檔案驗證不符，系統已阻擋開啟。'
              : '無法讀取此單據附件（可能無檢視權限或檔案不存在）。',
          );
        }
        const buf = await res.arrayBuffer();
        const parsed = await loadCadModelFromBuffer(buf, source.fileName);
        applyLoadedModel(parsed, { kind: 'attachment', source }, preset);
      } catch (err) {
        if (err instanceof DOMException && err.name === 'TimeoutError') {
          setErrorMessage('載入 3D 單據附件逾時（60 秒），請檢查網路後重試。');
        } else {
          setErrorMessage(
            err instanceof Error
              ? err.message
              : '讀取單據 3D 附件時發生未預期錯誤。',
          );
        }
      } finally {
        setLoadingLabel(null);
      }
    },
    [applyLoadedModel],
  );

  // Stage 3: Auto-load from `/f/[key]/[id]` attachmentId or signed internal share link `?share=`
  useEffect(() => {
    if (autoLoadedInitialRef.current) return;
    if (!initialShareToken && !initialAttachmentId) return;
    autoLoadedInitialRef.current = true;

    void (async () => {
      if (initialShareToken) {
        setLoadingLabel('正在驗證 3D 內部安全分享連結簽章與單據權限…');
        const resolved = await resolveCadViewerShareTokenAction(
          initialShareToken,
        );
        if (!resolved.ok) {
          setLoadingLabel(null);
          setErrorMessage(resolved.error);
          return;
        }
        if (resolved.kind === 'sample') {
          setLoadingLabel(`正在載入分享之範例組裝件 ${SAMPLE_3DXML_FILENAME}…`);
          try {
            const zipBytes = buildSampleTuringDrive3dxmlBytes();
            const copy = new Uint8Array(zipBytes.byteLength);
            copy.set(zipBytes);
            const parsed = await loadCadModelFromBuffer(
              copy.buffer,
              SAMPLE_3DXML_FILENAME,
            );
            applyLoadedModel(parsed, { kind: 'sample' }, resolved.preset);
          } catch (err) {
            setErrorMessage(
              err instanceof Error ? err.message : '載入分享範例模型失敗。',
            );
          } finally {
            setLoadingLabel(null);
          }
          return;
        }
        await loadAuthorizedAttachmentSource(resolved.source, resolved.preset);
        return;
      }

      if (initialAttachmentId) {
        setLoadingLabel('正在驗證單據附件權限與 ClamAV 安全掃描狀態…');
        const meta = await resolveCadViewerAttachmentMetaAction(
          initialAttachmentId,
        );
        if (!meta.ok) {
          setLoadingLabel(null);
          setErrorMessage(meta.error);
          return;
        }
        await loadAuthorizedAttachmentSource(meta.source);
      }
    })();
  }, [
    initialAttachmentId,
    initialShareToken,
    applyLoadedModel,
    loadAuthorizedAttachmentSource,
  ]);

  const handleLoadFile = useCallback(
    async (file: File) => {
      const loadSeq = ++activeLoadSeqRef.current;
      const fileName = file.name;
      const lower = fileName.toLowerCase();
      const isOcct =
        lower.endsWith('.step') ||
        lower.endsWith('.stp') ||
        lower.endsWith('.stpz') ||
        lower.endsWith('.stpxz') ||
        lower.endsWith('.p21') ||
        lower.endsWith('.iges') ||
        lower.endsWith('.igs') ||
        lower.endsWith('.brep');
      const sizeTag =
        file.size >= 50 * 1024 * 1024 ? `（${formatBytes(file.size)}）` : '';
      setLoadingLabel(
        isOcct
          ? `正在啟動多執行緒 OpenCASCADE 幾何核心解析 ${fileName}${sizeTag}…`
          : `正在於本機解碼 ${fileName}${sizeTag}…`,
      );
      setLoadingPercent(isOcct ? 1 : null);
      setIsStreamingPartial(false);
      setErrorMessage(null);
      let appliedPartial = false;
      try {
        await new Promise((r) => window.setTimeout(r, 16));
        const parsed = await loadCadModelFromFile(file, fileName, {
          onProgress: (progressLabel, pct) => {
            if (loadSeq !== activeLoadSeqRef.current) return;
            setLoadingLabel(progressLabel);
            if (typeof pct === 'number') {
              setLoadingPercent(pct);
            }
          },
          onPartialModel: (partialModel) => {
            if (loadSeq !== activeLoadSeqRef.current) return;
            setIsStreamingPartial(true);
            if (!appliedPartial) {
              appliedPartial = true;
              applyLoadedModel(partialModel);
            } else {
              setModel(partialModel);
            }
          },
        });
        if (loadSeq !== activeLoadSeqRef.current) return;
        if (appliedPartial) {
          setModel(parsed);
          setExpandedNodeIds((prev) =>
            prev.size <= 3 ? collectExpandableNodeIds(parsed.rootNode, 2) : prev,
          );
        } else {
          applyLoadedModel(parsed);
        }
      } catch (err) {
        if (loadSeq !== activeLoadSeqRef.current) return;
        setErrorMessage(
          err instanceof Error ? err.message : '解析 3D 檔案時發生未預期錯誤。',
        );
      } finally {
        if (loadSeq === activeLoadSeqRef.current) {
          setLoadingLabel(null);
          setLoadingPercent(null);
          setIsStreamingPartial(false);
        }
      }
    },
    [applyLoadedModel],
  );

  const handleFileChange = useCallback(
    async (ev: ChangeEvent<HTMLInputElement>) => {
      const file = ev.target.files?.[0];
      ev.target.value = '';
      if (!file) return;
      await handleLoadFile(file);
    },
    [handleLoadFile],
  );

  const handleDrop = useCallback(
    async (ev: DragEvent<HTMLElement>) => {
      ev.preventDefault();
      setIsDraggingOver(false);
      const file = ev.dataTransfer.files?.[0];
      if (!file) return;
      await handleLoadFile(file);
    },
    [handleLoadFile],
  );

  const handleLoadSample = useCallback(async () => {
    setLoadingLabel(`正在產生範例組裝件 ${SAMPLE_3DXML_FILENAME}…`);
    setErrorMessage(null);
    try {
      await new Promise((r) => window.setTimeout(r, 16));
      const zipBytes = buildSampleTuringDrive3dxmlBytes();
      const copy = new Uint8Array(zipBytes.byteLength);
      copy.set(zipBytes);
      const parsed = await loadCadModelFromBuffer(copy.buffer, SAMPLE_3DXML_FILENAME);
      applyLoadedModel(parsed, { kind: 'sample' });
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : '載入範例組裝件失敗。');
    } finally {
      setLoadingLabel(null);
    }
  }, [applyLoadedModel]);

  const handleDownloadSampleFile = useCallback(() => {
    const zipBytes = buildSampleTuringDrive3dxmlBytes();
    triggerBrowserDownload(
      zipBytes,
      'application/octet-stream',
      SAMPLE_3DXML_FILENAME,
    );
  }, []);

  const visibleOccurrenceIds = useMemo(() => {
    const set = new Set<string>();
    if (!model) return set;
    for (const occ of model.occurrences) {
      if (!hiddenOccIds.has(occ.id)) {
        set.add(occ.id);
      }
    }
    return set;
  }, [model, hiddenOccIds]);

  const visibleTriangleCount = useMemo(() => {
    if (!model) return 0;
    let count = 0;
    for (const occ of model.occurrences) {
      if (!hiddenOccIds.has(occ.id)) {
        const proto = model.prototypes[occ.prototypeId];
        if (proto) count += proto.triangleCount;
      }
    }
    return count;
  }, [model, hiddenOccIds]);

  const selectedTreeNode = useMemo(() => {
    if (!model || !selectedNodeId) return null;
    return findTreeNodeById(model.rootNode, selectedNodeId);
  }, [model, selectedNodeId]);

  const selectedOccurrenceIds = useMemo(() => {
    if (!selectedTreeNode) return new Set<string>();
    return new Set(selectedTreeNode.occurrenceIds);
  }, [selectedTreeNode]);

  const selectedSingleOccurrence = useMemo(() => {
    if (!model || !selectedTreeNode?.occurrenceId) return null;
    return (
      model.occurrences.find((o) => o.id === selectedTreeNode.occurrenceId) ?? null
    );
  }, [model, selectedTreeNode]);

  const handleViewportSelectOccurrence = useCallback(
    (occId: string | null) => {
      if (!model || !occId) {
        setSelectedNodeId(null);
        return;
      }
      const found = findTreeNodeByOccurrenceId(model.rootNode, occId);
      setSelectedNodeId(found ? found.id : null);
    },
    [model],
  );

  const totalMeasuredDistanceMm = useMemo(
    () => measurements.reduce((sum, m) => sum + m.distanceMm, 0),
    [measurements],
  );

  const nextPointIndex = pointSeqRef.current + 1;
  const nextPointColor = getMeasurePointColor(pointSeqRef.current);
  const nextSegmentColor = getMeasureSegmentColor(measureSeqRef.current);

  const handleViewportMeasureClick = useCallback((hit: PendingMeasureHit) => {
    const ptIdx = ++pointSeqRef.current;
    const ptColor = getMeasurePointColor(ptIdx - 1);
    const newPt: CadMeasureSnapPoint = {
      id: `pt_${ptIdx}`,
      index: ptIdx,
      label: `P${ptIdx}`,
      point: [hit.point[0], hit.point[1], hit.point[2]],
      partName: hit.partName,
      snapped: hit.snapped,
      color: ptColor,
    };

    const prevAnchor = activeAnchorRef.current;
    activeAnchorRef.current = newPt;
    setActiveAnchorPoint(newPt);
    const nextPts = [...measurePointsRef.current, newPt];
    measurePointsRef.current = nextPts;
    setMeasurePoints(nextPts);
    setRightPanelTab('measure');

    if (prevAnchor) {
      const segIdx = ++measureSeqRef.current;
      const segColor = getMeasureSegmentColor(segIdx - 1);
      const m = createCadMeasurement(
        `meas_${segIdx}`,
        `L${segIdx}`,
        prevAnchor.point,
        newPt.point,
        prevAnchor.partName,
        newPt.partName,
        {
          color: segColor,
          p1Label: prevAnchor.label,
          p2Label: newPt.label,
          p1Color: prevAnchor.color,
          p2Color: newPt.color,
        },
      );
      const nextSegs = [...measurementsRef.current, m];
      measurementsRef.current = nextSegs;
      setMeasurements(nextSegs);
    }
  }, []);

  const endMeasureMode = useCallback(() => {
    activeAnchorRef.current = null;
    setActiveAnchorPoint(null);
    setMeasureMode(false);
  }, []);

  const startMeasureMode = useCallback(() => {
    activeAnchorRef.current = null;
    setActiveAnchorPoint(null);
    setMeasureMode(true);
    setRightPanelTab('measure');
  }, []);

  const toggleMeasureMode = useCallback(() => {
    setMeasureMode((prev) => {
      activeAnchorRef.current = null;
      setActiveAnchorPoint(null);
      if (!prev) {
        setRightPanelTab('measure');
      }
      return !prev;
    });
  }, []);

  const undoLastMeasurePoint = useCallback(() => {
    const prevPts = measurePointsRef.current;
    if (prevPts.length === 0) return;

    const removedPt = prevPts[prevPts.length - 1]!;
    const nextPts = prevPts.slice(0, -1);
    measurePointsRef.current = nextPts;
    if (pointSeqRef.current === removedPt.index) {
      pointSeqRef.current = Math.max(0, pointSeqRef.current - 1);
    }
    setMeasurePoints(nextPts);

    const prevSegs = measurementsRef.current;
    if (prevSegs.length > 0) {
      const lastSeg = prevSegs[prevSegs.length - 1]!;
      if (lastSeg.p2Label === removedPt.label) {
        const nextSegs = prevSegs.slice(0, -1);
        measurementsRef.current = nextSegs;
        measureSeqRef.current = Math.max(0, measureSeqRef.current - 1);
        setMeasurements(nextSegs);

        const prevAnchor =
          nextPts.find((p) => p.label === lastSeg.p1Label) ?? null;
        activeAnchorRef.current = prevAnchor;
        setActiveAnchorPoint(prevAnchor);
        return;
      }
    }

    const fallbackAnchor =
      nextPts.length > 0 ? nextPts[nextPts.length - 1]! : null;
    activeAnchorRef.current = fallbackAnchor;
    setActiveAnchorPoint(fallbackAnchor);
  }, []);

  const removeMeasurement = useCallback((id: string) => {
    const nextSegs = measurementsRef.current.filter((m) => m.id !== id);
    measurementsRef.current = nextSegs;
    setMeasurements(nextSegs);

    const usedLabels = new Set<string>();
    for (const seg of nextSegs) {
      if (seg.p1Label) usedLabels.add(seg.p1Label);
      if (seg.p2Label) usedLabels.add(seg.p2Label);
    }
    if (activeAnchorRef.current) {
      usedLabels.add(activeAnchorRef.current.label);
    }
    const nextPts = measurePointsRef.current.filter(
      (p) => usedLabels.has(p.label) || usedLabels.size === 0,
    );
    const cleanedPts = nextSegs.length === 0 && !activeAnchorRef.current ? [] : nextPts;
    measurePointsRef.current = cleanedPts;
    setMeasurePoints(cleanedPts);
    if (cleanedPts.length === 0 && nextSegs.length === 0) {
      pointSeqRef.current = 0;
      measureSeqRef.current = 0;
    }
  }, []);

  const handleFocusMeasurement = useCallback((measurementId: string) => {
    viewportRef.current?.focusMeasurement(measurementId);
    if (flashTimerRef.current !== null) {
      window.clearTimeout(flashTimerRef.current);
    }
    setFlashingItemId(measurementId);
    flashTimerRef.current = window.setTimeout(() => {
      setFlashingItemId((cur) => (cur === measurementId ? null : cur));
      flashTimerRef.current = null;
    }, 1000);
  }, []);

  const handleFocusMeasurePoint = useCallback((pointId: string) => {
    viewportRef.current?.focusMeasurePoint(pointId);
    if (flashTimerRef.current !== null) {
      window.clearTimeout(flashTimerRef.current);
    }
    setFlashingItemId(pointId);
    flashTimerRef.current = window.setTimeout(() => {
      setFlashingItemId((cur) => (cur === pointId ? null : cur));
      flashTimerRef.current = null;
    }, 1000);
  }, []);

  const clearAllMeasurements = useCallback(() => {
    pointSeqRef.current = 0;
    measureSeqRef.current = 0;
    activeAnchorRef.current = null;
    measurePointsRef.current = [];
    measurementsRef.current = [];
    setActiveAnchorPoint(null);
    setMeasurePoints([]);
    setMeasurements([]);
  }, []);

  const computedSectionInfo = useMemo(() => {
    if (!model || !sectionPlane.enabled) return null;
    return computeSectionClippingPlane(model.bounds, sectionPlane, upAxis);
  }, [model, sectionPlane, upAxis]);

  const toggleNodeExpanded = useCallback((nodeId: string) => {
    setExpandedNodeIds((prev) => {
      const next = new Set(prev);
      if (next.has(nodeId)) next.delete(nodeId);
      else next.add(nodeId);
      return next;
    });
  }, []);

  const toggleNodeVisibility = useCallback((node: CadTreeNode) => {
    if (node.occurrenceIds.length === 0) return;
    setHiddenOccIds((prev) => {
      const next = new Set(prev);
      const anyVisible = node.occurrenceIds.some((id) => !next.has(id));
      if (anyVisible) {
        for (const id of node.occurrenceIds) next.add(id);
      } else {
        for (const id of node.occurrenceIds) next.delete(id);
      }
      return next;
    });
  }, []);

  const isolateNode = useCallback(
    (node: CadTreeNode) => {
      if (!model || node.occurrenceIds.length === 0) return;
      const keep = new Set(node.occurrenceIds);
      setHiddenOccIds((prev) => {
        const currentlyVisible = model.occurrences
          .filter((o) => !prev.has(o.id))
          .map((o) => o.id);
        const alreadyIsolated =
          currentlyVisible.length === keep.size &&
          currentlyVisible.every((id) => keep.has(id)) &&
          prev.size > 0;

        if (alreadyIsolated) {
          return new Set<string>();
        }

        const nextHidden = new Set<string>();
        for (const occ of model.occurrences) {
          if (!keep.has(occ.id)) nextHidden.add(occ.id);
        }
        return nextHidden;
      });
      setSelectedNodeId(node.id);
      window.setTimeout(() => {
        viewportRef.current?.fitToView(node.occurrenceIds);
      }, 20);
    },
    [model],
  );

  const showAllParts = useCallback(() => {
    setHiddenOccIds(new Set());
  }, []);

  const handleExportPng = useCallback(
    (bg: 'white' | 'transparent') => {
      const dataUrl = viewportRef.current?.exportPngDataUrl(bg);
      if (!dataUrl || !model) return;
      const stem = model.fileName.replace(/\.[^.]+$/, '') || '3d-model';
      const suffix = bg === 'transparent' ? 'transparent' : 'white';
      const a = document.createElement('a');
      a.href = dataUrl;
      a.download = `${stem}-${suffix}.png`;
      a.click();
    },
    [model],
  );

  const openExportDialog = useCallback(() => {
    const dlg = exportDialogRef.current;
    if (dlg && !dlg.open) {
      dlg.showModal();
    }
  }, []);

  const closeExportDialog = useCallback(() => {
    const dlg = exportDialogRef.current;
    if (dlg && dlg.open) {
      dlg.close();
    }
  }, []);

  const openShareDialog = useCallback(() => {
    setCopyFeedbackState('idle');
    setCopyStatusText('');
    const dlg = shareDialogRef.current;
    if (dlg && !dlg.open) {
      dlg.showModal();
    }
  }, []);

  const closeShareDialog = useCallback(() => {
    const dlg = shareDialogRef.current;
    if (dlg && dlg.open) {
      dlg.close();
    }
  }, []);

  const buildCurrentViewPreset = useCallback(
    (): CadViewerViewPreset => ({
      upAxis,
      orthographic,
      showEdges,
      wireframe,
      sectionEnabled: sectionPlane.enabled,
      sectionAxis: sectionPlane.axis,
      sectionPercent: sectionPlane.percent,
      sectionInverted: sectionPlane.inverted,
    }),
    [upAxis, orthographic, showEdges, wireframe, sectionPlane],
  );

  const handleGenerateShareLink = useCallback(async () => {
    if (shareBusy) return;
    setShareBusy(true);
    setErrorMessage(null);
    setCopyFeedbackState('idle');
    setCopyStatusText('');
    try {
      const res = await createCadViewerShareLinkAction({
        attachmentId:
          activeSource.kind === 'attachment'
            ? activeSource.source.attachmentId
            : null,
        isSample: activeSource.kind === 'sample',
        ttlHours: shareTtlHours,
        preset: shareIncludeViewPreset ? buildCurrentViewPreset() : undefined,
      });
      if (!res.ok) {
        setErrorMessage(res.error);
        return;
      }
      const fullUrl =
        typeof window !== 'undefined'
          ? new URL(res.sharePath, window.location.origin).toString()
          : res.sharePath;
      setShareGeneratedUrl(fullUrl);
      setShareExpiresAtIso(res.expiresAtIso);
    } finally {
      setShareBusy(false);
    }
  }, [
    shareBusy,
    activeSource,
    shareTtlHours,
    shareIncludeViewPreset,
    buildCurrentViewPreset,
  ]);

  // Modern Web Guidance `copy-button`: Async Clipboard with legacy fallback, external `role="status"` live bubble
  // toggled strictly via `opacity`, repeat-click timer reset without disabling button, and VoiceOver `\u00A0` dedup.
  const handleCopyShareUrl = useCallback(async () => {
    const text = shareUrlInputRef.current?.value || shareGeneratedUrl;
    if (!text) return;

    const reportCopyResult = (ok: boolean) => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      let msg = ok ? '已複製分享連結' : '複製失敗，請手動選取網址';
      if (msg === lastAnnouncedCopyMsgRef.current) {
        msg += '\u00A0';
      }
      lastAnnouncedCopyMsgRef.current = msg;
      setCopyFeedbackState(ok ? 'copied' : 'failed');
      setCopyStatusText('');
      window.requestAnimationFrame(() => {
        setCopyStatusText(msg);
      });
      copyTimerRef.current = window.setTimeout(() => {
        setCopyFeedbackState('idle');
        setCopyStatusText('');
        copyTimerRef.current = null;
      }, 2200);
    };

    try {
      await navigator.clipboard.writeText(text);
      reportCopyResult(true);
    } catch {
      const previousFocus = document.activeElement as HTMLElement | null;
      const field = Object.assign(document.createElement('textarea'), {
        value: text,
      });
      field.setAttribute('readonly', '');
      field.style.cssText = 'position:fixed;inset-block-start:0;opacity:0';
      document.body.append(field);
      field.select();
      let legacyOk = false;
      try {
        legacyOk = document.execCommand('copy');
      } finally {
        field.remove();
        previousFocus?.focus({ preventScroll: true });
      }
      reportCopyResult(legacyOk);
    }
  }, [shareGeneratedUrl]);

  const handleQuickDownloadStandaloneHtml = useCallback(async () => {
    if (!model || exportingBusy) return;
    setExportingBusy(true);
    setErrorMessage(null);
    try {
      await new Promise((r) => window.setTimeout(r, 16));
      const artifact = await exportCadModel({
        format: 'html',
        model,
        visibleOccurrenceIds,
        upAxis,
        sectionPlane,
        measurements,
      });
      triggerBrowserDownload(
        artifact.blob ?? artifact.bytes,
        artifact.mimeType,
        artifact.suggestedFileName,
      );
      closeShareDialog();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : '封裝單檔離線 HTML 時發生錯誤。',
      );
    } finally {
      setExportingBusy(false);
    }
  }, [
    model,
    exportingBusy,
    visibleOccurrenceIds,
    upAxis,
    sectionPlane,
    measurements,
    closeShareDialog,
  ]);

  const handleConfirmFormatExport = useCallback(async () => {
    if (!model || exportingBusy) return;
    setExportingBusy(true);
    setExportProgressPercent(
      selectedExportFormat === 'stp' || selectedExportFormat === 'step'
        ? 0
        : null,
    );
    setErrorMessage(null);
    try {
      await new Promise((r) => window.setTimeout(r, 16));
      const snapshotDataUrl =
        selectedExportFormat === 'pdf'
          ? viewportRef.current?.exportPngDataUrl('white') ?? null
          : null;

      const artifact = await exportCadModel({
        format: selectedExportFormat,
        model,
        visibleOccurrenceIds,
        upAxis,
        sectionPlane,
        measurements,
        viewportPngDataUrl: snapshotDataUrl,
        onProgress: (pct) => setExportProgressPercent(pct),
      });

      triggerBrowserDownload(
        artifact.blob ?? artifact.bytes,
        artifact.mimeType,
        artifact.suggestedFileName,
      );
      closeExportDialog();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : '匯出轉檔時發生未預期錯誤。',
      );
      closeExportDialog();
    } finally {
      setExportingBusy(false);
      setExportProgressPercent(null);
    }
  }, [
    model,
    exportingBusy,
    selectedExportFormat,
    visibleOccurrenceIds,
    upAxis,
    sectionPlane,
    measurements,
    closeExportDialog,
  ]);

  const filteredTree = useMemo(() => {
    if (!model) return null;
    const q = searchQuery.trim().toLowerCase();
    return filterTreeByQuery(model.rootNode, q);
  }, [model, searchQuery]);

  const isFiltering = searchQuery.trim().length > 0;

  const renderTreeItem = (node: CadTreeNode, depth = 0) => {
    const hasChildren = node.children.length > 0;
    const isExpanded = isFiltering || expandedNodeIds.has(node.id);
    const isSelected = selectedNodeId === node.id;
    const isBinarySkipped = node.kind === 'binary-skipped';
    const anyNodeVisible =
      node.occurrenceIds.length > 0 &&
      node.occurrenceIds.some((id) => !hiddenOccIds.has(id));
    const allNodeVisible =
      node.occurrenceIds.length > 0 &&
      node.occurrenceIds.every((id) => !hiddenOccIds.has(id));

    return (
      <li
        key={node.id}
        role="treeitem"
        aria-selected={isSelected}
        aria-expanded={hasChildren ? isExpanded : undefined}
        className="select-none"
      >
        <div
          className={`group flex min-h-[34px] items-center gap-1 rounded-md px-1.5 py-1 text-xs transition-colors ${
            isSelected
              ? 'bg-td-blue-light font-semibold text-td-blue'
              : 'text-td-blue-dark hover:bg-[#F8FAFC]'
          } ${!anyNodeVisible && !isBinarySkipped ? 'opacity-55' : ''}`}
          style={{ paddingLeft: `${Math.min(depth * 14 + 6, 90)}px` }}
        >
          {hasChildren ? (
            <button
              type="button"
              onClick={() => toggleNodeExpanded(node.id)}
              aria-label={`${isExpanded ? '收合' : '展開'} ${node.name}`}
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-td-muted hover:bg-slate-200/70 hover:text-td-blue-dark focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-td-blue/40"
            >
              <svg
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.8}
                aria-hidden="true"
                className={`h-3.5 w-3.5 transition-transform ${isExpanded ? 'rotate-90' : ''}`}
              >
                <path d="m6 4 4 4-4 4" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          ) : (
            <span className="inline-block h-6 w-5 shrink-0" aria-hidden="true" />
          )}

          <button
            type="button"
            onClick={() => {
              setSelectedNodeId((prev) => (prev === node.id ? null : node.id));
            }}
            onDoubleClick={() => {
              if (node.occurrenceIds.length > 0) {
                viewportRef.current?.fitToView(node.occurrenceIds);
              }
            }}
            className="flex min-w-0 flex-1 items-center gap-1.5 rounded px-1 py-0.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-td-blue/40"
          >
            <span
              className={`inline-block h-2 w-2 shrink-0 rounded-sm ${
                isBinarySkipped
                  ? 'bg-amber-500'
                  : node.kind === 'assembly'
                    ? 'bg-td-blue'
                    : allNodeVisible
                      ? 'bg-emerald-600'
                      : 'bg-slate-400'
              }`}
              aria-hidden="true"
            />
            <span className="truncate">{node.name}</span>
            {node.kind === 'assembly' && node.occurrenceIds.length > 0 && (
              <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-td-muted">
                {node.occurrenceIds.length}
              </span>
            )}
            {isBinarySkipped && (
              <span className="shrink-0 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-800">
                二進位略過{node.binaryFormat ? ` (${node.binaryFormat})` : ''}
              </span>
            )}
          </button>

          {!isBinarySkipped && node.occurrenceIds.length > 0 && (
            <div className="flex shrink-0 items-center gap-0.5">
              <button
                type="button"
                onClick={() => toggleNodeVisibility(node)}
                aria-label={`${anyNodeVisible ? '隱藏' : '顯示'} ${node.name}`}
                aria-pressed={!anyNodeVisible}
                className="flex h-6 w-6 items-center justify-center rounded text-td-muted hover:bg-slate-200/70 hover:text-td-blue-dark focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-td-blue/40"
              >
                <EyeIcon open={anyNodeVisible} className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => isolateNode(node)}
                aria-label={`單獨檢視 ${node.name}`}
                className="flex h-6 w-6 items-center justify-center rounded text-td-muted hover:bg-slate-200/70 hover:text-td-blue focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-td-blue/40"
              >
                <IsolateIcon className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>

        {hasChildren && isExpanded && (
          <ul role="group" className="space-y-0.5">
            {node.children.map((child) => renderTreeItem(child, depth + 1))}
          </ul>
        )}
      </li>
    );
  };

  const renderMeasurePanelContent = () => {
    let runningMm = 0;
    const segmentsWithCumulative = measurements.map((m, idx) => {
      runningMm += m.distanceMm;
      return {
        m,
        idx,
        segColor: m.color || getMeasureSegmentColor(idx),
        p1Label: m.p1Label || `P${idx + 1}`,
        p2Label: m.p2Label || `P${idx + 2}`,
        p1Color: m.p1Color || getMeasurePointColor(idx),
        p2Color: m.p2Color || getMeasurePointColor(idx + 1),
        cumulativeMm: runningMm,
      };
    });
    const newestFirstSegments = [...segmentsWithCumulative].reverse();
    const newestFirstPoints = [...measurePoints].reverse();

    return (
      <div className="flex min-h-0 flex-1 flex-col divide-y divide-td-border">
        {/* Sticky Total Sum (mm) & Mode Controls */}
        <div className="space-y-2.5 bg-[#F8FAFC] p-3">
          <div className="flex items-center justify-between gap-2">
            <span
              className={`inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-xs font-semibold ${
                measureMode
                  ? 'bg-red-100 text-red-800'
                  : 'bg-slate-200 text-td-blue-dark'
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  measureMode ? 'animate-pulse bg-red-600' : 'bg-slate-500'
                }`}
                aria-hidden="true"
              />
              {measureMode ? '量測距離進行中' : '量測已結束'}
            </span>

            {measureMode ? (
              <button
                type="button"
                onClick={endMeasureMode}
                className="btn-primary px-2.5 py-1 text-xs"
              >
                結束量測
              </button>
            ) : (
              <button
                type="button"
                onClick={startMeasureMode}
                className="btn-secondary px-2.5 py-1 text-xs"
              >
                開啟量測距離
              </button>
            )}
          </div>

          {/* Prominent Total Distance Card (總和 mm) */}
          <div className="rounded-xl border border-td-border bg-white px-3 py-2.5 shadow-sm">
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-xs font-semibold text-td-muted">
                距離總和（{measurements.length} 段 · {measurePoints.length} 點）
              </span>
              <span className="font-mono text-lg font-bold tabular-nums text-td-blue-dark">
                {formatMm(totalMeasuredDistanceMm)}{' '}
                <span className="text-xs font-semibold text-td-muted">mm</span>
              </span>
            </div>
            <p className="mt-1.5 text-[11px] leading-relaxed text-td-muted">
              放開 <kbd className="rounded border border-slate-300 bg-slate-100 px-1 py-0.2 font-mono text-[10px] font-semibold text-slate-700">Shift</kbd> 可自由旋轉／縮放；按住 <kbd className="rounded border border-slate-300 bg-slate-100 px-1 py-0.2 font-mono text-[10px] font-semibold text-slate-700">Shift</kbd> 顯示沾黏圖示並以左鍵沾黏實體元件。
            </p>
          </div>

          {(measurePoints.length > 0 || measurements.length > 0) && (
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              {measureMode && measurePoints.length > 0 ? (
                <button
                  type="button"
                  onClick={undoLastMeasurePoint}
                  className="btn-secondary px-2 py-1 text-xs"
                >
                  復原上一點
                </button>
              ) : (
                <span />
              )}
              <button
                type="button"
                onClick={clearAllMeasurements}
                className="btn-ghost px-2 py-1 text-xs text-red-700 hover:text-red-800"
              >
                清除全部量測
              </button>
            </div>
          )}
        </div>

        {/* Scrollable Colored Segments & Snapped Points List */}
        <div className="min-h-[180px] flex-1 space-y-3 overflow-y-auto p-3">
          {measurePoints.length === 0 && measurements.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50/70 px-3 py-6 text-center text-xs text-td-muted">
              <p className="font-semibold text-td-blue-dark">尚未沾黏量測點</p>
              <p className="mt-1 leading-relaxed">
                先拖曳旋轉找到位置，按住 <strong>Shift</strong> 對準有形元件按下滑鼠左鍵即可開始連續量測。
              </p>
            </div>
          ) : (
            <>
              {/* Segment List (each segment has a distinct cycling color) */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <h3 className="text-[11px] font-semibold uppercase tracking-wider text-td-muted">
                    線段距離清單（{measurements.length}）
                  </h3>
                  <span className="font-mono text-[10px] text-td-muted">單位：mm</span>
                </div>

                {newestFirstSegments.length === 0 ? (
                  <p className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs text-td-muted">
                    已沾黏起點 <strong>{activeAnchorPoint?.label ?? 'P1'}</strong>，請旋轉或按住 Shift 左鍵點擊下一個元件位置以建立線段。
                  </p>
                ) : (
                  <ul aria-label="量測線段距離清單" className="space-y-1.5">
                    {newestFirstSegments.map(
                      ({
                        m,
                        idx,
                        segColor,
                        p1Label,
                        p2Label,
                        p1Color,
                        p2Color,
                        cumulativeMm,
                      }) => {
                        const isFlashing = flashingItemId === m.id;
                        return (
                          <li
                            key={m.id}
                            role="button"
                            tabIndex={0}
                            title={`點擊聚焦至線段 #${idx + 1} 並閃亮提示`}
                            onClick={() => handleFocusMeasurement(m.id)}
                            onKeyDown={(ev) => {
                              if (ev.key === 'Enter' || ev.key === ' ') {
                                ev.preventDefault();
                                handleFocusMeasurement(m.id);
                              }
                            }}
                            className={`cursor-pointer rounded-lg border p-2.5 shadow-sm transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-td-blue/40 ${
                              isFlashing
                                ? 'border-td-blue bg-td-blue-light/50 ring-2 ring-td-blue/35'
                                : 'border-td-border bg-white hover:border-slate-300 hover:bg-slate-50/70'
                            }`}
                            style={{
                              borderLeftWidth: '4px',
                              borderLeftColor: segColor,
                            }}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0 space-y-1">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span
                                    className="rounded px-1.5 py-0.5 font-mono text-[10px] font-bold text-white"
                                    style={{ backgroundColor: segColor }}
                                  >
                                    #{idx + 1}
                                  </span>
                                  <span className="inline-flex items-center gap-1 rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-td-blue-dark">
                                    <span
                                      className="h-2 w-2 rounded-full"
                                      style={{ backgroundColor: p1Color }}
                                      aria-hidden="true"
                                    />
                                    {p1Label}
                                  </span>
                                  <span className="text-[11px] text-td-muted">→</span>
                                  <span className="inline-flex items-center gap-1 rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-td-blue-dark">
                                    <span
                                      className="h-2 w-2 rounded-full"
                                      style={{ backgroundColor: p2Color }}
                                      aria-hidden="true"
                                    />
                                    {p2Label}
                                  </span>
                                </div>

                                <p className="truncate text-[11px] text-td-muted">
                                  {m.part1Name === m.part2Name
                                    ? m.part1Name
                                    : `${m.part1Name} → ${m.part2Name}`}
                                </p>
                              </div>

                              <div className="flex shrink-0 items-start gap-1">
                                <div className="text-right">
                                  <p className="font-mono text-sm font-bold tabular-nums text-td-blue-dark">
                                    {formatMm(m.distanceMm)} mm
                                  </p>
                                  <p className="font-mono text-[10px] tabular-nums text-td-muted">
                                    累計 {formatMm(cumulativeMm)} mm
                                  </p>
                                </div>
                                <button
                                  type="button"
                                  onClick={(ev) => {
                                    ev.stopPropagation();
                                    removeMeasurement(m.id);
                                  }}
                                  aria-label={`刪除線段 #${idx + 1}`}
                                  className="rounded p-1 text-xs text-td-muted hover:bg-slate-100 hover:text-red-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-td-blue/40"
                                >
                                  ✕
                                </button>
                              </div>
                            </div>

                            <p className="mt-1.5 border-t border-slate-100 pt-1 font-mono text-[10px] tabular-nums text-td-muted">
                              ΔX {formatMm(m.deltaMm[0])} · ΔY {formatMm(m.deltaMm[1])} · ΔZ{' '}
                              {formatMm(m.deltaMm[2])} mm
                            </p>
                          </li>
                        );
                      },
                    )}
                  </ul>
                )}
              </div>

              {/* Snapped Points List (newest first, each point has a distinct cycling color) */}
              {newestFirstPoints.length > 0 && (
                <div className="space-y-1.5 pt-1">
                  <h3 className="text-[11px] font-semibold uppercase tracking-wider text-td-muted">
                    沾黏點位清單（{measurePoints.length}）
                  </h3>
                  <ul aria-label="沾黏點位清單" className="space-y-1">
                    {newestFirstPoints.map((pt) => {
                      const isAnchor =
                        measureMode && activeAnchorPoint?.id === pt.id;
                      const isFlashing = flashingItemId === pt.id;
                      return (
                        <li
                          key={pt.id}
                          role="button"
                          tabIndex={0}
                          title={`點擊聚焦至點位 ${pt.label} 並閃亮提示`}
                          onClick={() => handleFocusMeasurePoint(pt.id)}
                          onKeyDown={(ev) => {
                            if (ev.key === 'Enter' || ev.key === ' ') {
                              ev.preventDefault();
                              handleFocusMeasurePoint(pt.id);
                            }
                          }}
                          className={`flex cursor-pointer items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-xs transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-td-blue/40 ${
                            isFlashing
                              ? 'border-td-blue bg-td-blue-light/60 ring-2 ring-td-blue/35'
                              : isAnchor
                                ? 'border-td-blue/40 bg-td-blue-light/40'
                                : 'border-slate-200 bg-slate-50/70 hover:border-slate-300 hover:bg-slate-100/70'
                          }`}
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            <span
                              className="inline-flex shrink-0 items-center justify-center rounded px-1.5 py-0.5 font-mono text-[10px] font-bold text-white shadow-sm"
                              style={{ backgroundColor: pt.color }}
                            >
                              {pt.label}
                            </span>
                            <div className="min-w-0">
                              <p className="truncate font-medium text-td-blue-dark">
                                {pt.partName}
                                {pt.snapped ? (
                                  <span className="ml-1 text-[10px] font-semibold text-emerald-700">
                                    · 頂點
                                  </span>
                                ) : null}
                              </p>
                              <p className="font-mono text-[10px] tabular-nums text-td-muted">
                                ({formatMm(pt.point[0])}, {formatMm(pt.point[1])},{' '}
                                {formatMm(pt.point[2])})
                              </p>
                            </div>
                          </div>
                          {isAnchor && (
                            <span className="shrink-0 rounded bg-td-blue px-1.5 py-0.5 text-[10px] font-semibold text-white">
                              延伸中
                            </span>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    );
  };

  const renderBomPanelContent = () => {
    if (!model) return null;
    const [sx, sy, sz] = model.bounds.size;

    return (
      <div className="flex h-full flex-col divide-y divide-td-border">
        {/* Right Panel Mode Switcher: 組裝零件 (BOM) | 量測距離 */}
        <div
          role="tablist"
          aria-label="右側檢視面板切換"
          className="grid grid-cols-2 gap-1 bg-slate-100/90 p-1.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={rightPanelTab === 'bom'}
            onClick={() => setRightPanelTab('bom')}
            className={`rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-td-blue/40 ${
              rightPanelTab === 'bom'
                ? 'bg-white text-td-blue-dark shadow-sm'
                : 'text-td-muted hover:text-td-blue-dark'
            }`}
          >
            組裝零件 ({model.stats.occurrenceCount})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={rightPanelTab === 'measure'}
            onClick={() => setRightPanelTab('measure')}
            className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-td-blue/40 ${
              rightPanelTab === 'measure'
                ? 'bg-white text-td-blue-dark shadow-sm'
                : 'text-td-muted hover:text-td-blue-dark'
            }`}
          >
            {measureMode && (
              <span
                className="h-1.5 w-1.5 animate-pulse rounded-full bg-red-600"
                aria-hidden="true"
              />
            )}
            <span>
              量測距離
              {measurements.length > 0 ? ` (${measurements.length})` : ''}
            </span>
          </button>
        </div>

        {rightPanelTab === 'measure' ? (
          renderMeasurePanelContent()
        ) : (
          <>
            {/* BOM Header & Search */}
            <div className="space-y-2.5 p-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-td-blue-dark">
                  組裝零件結構（BOM）
                </h2>
                {hiddenOccIds.size > 0 && (
                  <button
                    type="button"
                    onClick={showAllParts}
                    className="rounded bg-td-blue-light px-2 py-0.5 text-xs font-medium text-td-blue hover:bg-blue-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-td-blue/40"
                  >
                    全部顯示 ({visibleOccurrenceIds.size}/{model.stats.occurrenceCount})
                  </button>
                )}
              </div>

              <search>
                <label htmlFor={searchInputId} className="sr-only">
                  搜尋組裝零件名稱
                </label>
                <input
                  id={searchInputId}
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="篩選零件或次組裝件名稱…"
                  className="w-full rounded-md border border-[#CBD5E1] bg-white px-2.5 py-1.5 text-base text-td-blue-dark placeholder:text-slate-400 focus:border-td-blue focus:outline-none focus:ring-2 focus:ring-td-blue/25 md:text-xs"
                />
              </search>
            </div>

            {/* Scrollable BOM Tree */}
            <div className="min-h-[180px] flex-1 overflow-y-auto p-2">
              {filteredTree ? (
                <ul role="tree" aria-label="組裝零件階層樹" className="space-y-0.5">
                  {renderTreeItem(filteredTree, 0)}
                </ul>
              ) : (
                <p className="px-2 py-6 text-center text-xs text-td-muted">
                  找不到符合「{searchQuery}」的零件名稱。
                </p>
              )}
            </div>

            {/* Bounding Box & Mesh Statistics */}
            <section className="bg-[#F8FAFC] p-3" aria-labelledby="cad-spec-heading">
              <h2
                id="cad-spec-heading"
                className="text-xs font-semibold uppercase tracking-wider text-td-blue-dark"
              >
                模型外廓與網格規格
              </h2>
              <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-2 text-xs">
                <div className="col-span-2 flex items-baseline justify-between border-b border-slate-200/80 pb-1.5">
                  <dt className="text-td-muted">外廓尺寸 (X×Y×Z)</dt>
                  <dd className="font-mono font-semibold tabular-nums text-td-blue-dark">
                    {formatMm(sx)} × {formatMm(sy)} × {formatMm(sz)} mm
                  </dd>
                </div>
                <div>
                  <dt className="text-td-muted">唯一零件原型</dt>
                  <dd className="mt-0.5 font-mono font-semibold tabular-nums text-td-blue-dark">
                    {model.stats.uniquePrototypeCount.toLocaleString('en-US')} 件
                  </dd>
                </div>
                <div>
                  <dt className="text-td-muted">組裝實例總數</dt>
                  <dd className="mt-0.5 font-mono font-semibold tabular-nums text-td-blue-dark">
                    {model.stats.occurrenceCount.toLocaleString('en-US')} 件
                  </dd>
                </div>
                <div>
                  <dt className="text-td-muted">總三角面數</dt>
                  <dd className="mt-0.5 font-mono font-semibold tabular-nums text-td-blue-dark">
                    {model.stats.totalTriangles.toLocaleString('en-US')}
                  </dd>
                </div>
                <div>
                  <dt className="text-td-muted">檔案大小／耗時</dt>
                  <dd className="mt-0.5 font-mono tabular-nums text-td-blue-dark">
                    {formatBytes(model.fileSizeBytes)} · {model.stats.parseDurationMs}ms
                  </dd>
                </div>
              </dl>
            </section>
          </>
        )}
      </div>
    );
  };

  return (
    <div
      className="space-y-4"
      onDragOver={(ev) => {
        ev.preventDefault();
        if (!isDraggingOver) setIsDraggingOver(true);
      }}
      onDragLeave={(ev) => {
        if (ev.currentTarget === ev.target) {
          setIsDraggingOver(false);
        }
      }}
      onDrop={handleDrop}
    >
      {/* Hidden local file input */}
      <input
        ref={fileInputRef}
        id={fileInputId}
        type="file"
        accept={ACCEPTED_EXTENSIONS}
        onChange={handleFileChange}
        className="sr-only"
      />

      {/* Page Header */}
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <p className="section-title">工具區 · CAD 工程檢視與多格式互轉</p>
            {activeSource.kind === 'attachment' ? (
              <span className="inline-flex items-center gap-1 rounded border border-td-blue/30 bg-td-blue-light px-2 py-0.5 text-[11px] font-medium text-td-blue">
                <span className="h-1.5 w-1.5 rounded-full bg-td-blue" aria-hidden="true" />
                已通過安全掃描之單據附件 · 本機 WebGL 渲染
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 rounded border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-800">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-600" aria-hidden="true" />
                本機瀏覽器解碼 · 零上傳伺服器
              </span>
            )}
          </div>
          <h1 className="mt-1 text-xl font-bold tracking-tight text-td-blue-dark sm:text-2xl">
            3D 模型檢視器（3DXML / STEP / IGES / GLB / STL / OBJ）
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {activeSource.kind === 'attachment' && activeSource.source.backHref && (
            <Link
              href={activeSource.source.backHref}
              className="btn-secondary py-1 text-xs"
            >
              ← {activeSource.source.backLabel ?? '返回原單據'}
            </Link>
          )}
          <Link href="/tools" className="btn-ghost text-xs">
            ← 返回工具總覽
          </Link>
        </div>
      </header>

      {/* Determinate progress indicator + live progressive streaming badge */}
      {loadingLabel && (
        <div className="card space-y-2 border-td-blue/30 bg-td-blue-light/60 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label
              htmlFor="cad-parse-progress"
              className="text-sm font-medium text-td-blue-dark"
            >
              {loadingLabel}
            </label>
            <div className="flex items-center gap-2">
              {isStreamingPartial && (
                <span className="inline-flex items-center gap-1 rounded border border-emerald-300 bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-800">
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-600" aria-hidden="true" />
                  漸進串流預覽中 · 可直接旋轉與檢視
                </span>
              )}
              {loadingPercent !== null && (
                <span className="font-mono text-xs font-bold tabular-nums text-td-blue">
                  {loadingPercent}%
                </span>
              )}
            </div>
          </div>
          <progress
            id="cad-parse-progress"
            className="h-2 w-full accent-td-blue"
            {...(loadingPercent !== null
              ? { value: loadingPercent, max: 100 }
              : {})}
          />
        </div>
      )}

      {/* Error Alert */}
      {errorMessage && (
        <div
          role="alert"
          className="card border-red-200 bg-red-50/90 py-3 text-sm text-red-800"
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="font-semibold">無法處理 3D / CAD 檔案</p>
              <p className="mt-1 text-xs leading-relaxed text-red-700">{errorMessage}</p>
            </div>
            <button
              type="button"
              onClick={() => setErrorMessage(null)}
              className="btn-ghost shrink-0 text-xs text-red-700"
            >
              關閉
            </button>
          </div>
        </div>
      )}

      {/* Warnings (e.g., partial binary .3DRep occurrences inside a .3dxml assembly) */}
      {model && model.warnings.length > 0 && (
        <div className="space-y-2">
          {model.warnings.map((w, idx) => (
            <div
              key={`${w.code}_${idx}`}
              className="rounded-card border border-amber-300 bg-amber-50 px-4 py-2.5 text-xs leading-relaxed text-amber-900"
            >
              <span className="font-semibold">幾何相容性提示：</span>
              {w.message}
            </div>
          ))}
        </div>
      )}

      {/* Empty State / Local Drag-and-Drop Landing Card */}
      {!model ? (
        <section
          aria-label="開啟本機 3D 模型檔案"
          className={`card transition-colors ${
            isDraggingOver
              ? 'border-2 border-dashed border-td-blue bg-td-blue-light/50'
              : 'border border-dashed border-[#CBD5E1]'
          }`}
        >
          <div className="mx-auto flex max-w-2xl flex-col items-center py-8 text-center sm:py-12">
            <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-td-blue-light text-td-blue">
              <CubeIcon className="h-7 w-7" />
            </div>

            <h2 className="mt-4 text-lg font-semibold text-td-blue-dark">
              拖曳或選取 3D / CAD 檔案
            </h2>
            <p className="mt-1.5 max-w-xl text-sm leading-relaxed text-td-muted">
              支援 <strong className="font-semibold text-td-blue-dark">.3dxml / .step / .stp / .iges / .glb / .stl / .obj</strong>（本機運算，零上傳）。
            </p>

            <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="btn-primary min-h-[40px] px-5"
              >
                選擇檔案
              </button>
              <button
                type="button"
                onClick={handleLoadSample}
                className="btn-secondary min-h-[40px] px-4"
              >
                載入範例 (.3dxml)
              </button>
              <button
                type="button"
                onClick={handleDownloadSampleFile}
                className="btn-ghost min-h-[40px] text-xs"
              >
                下載範例檔
              </button>
            </div>

            <div className="mt-8 grid w-full gap-3 border-t border-td-border pt-6 text-left sm:grid-cols-3">
              <div className="rounded-lg bg-[#F8FAFC] p-3">
                <p className="text-xs font-semibold text-td-blue-dark">
                  3DXML / STEP / IGES 解碼
                </p>
                <p className="mt-1 text-xs leading-relaxed text-td-muted">
                  保留 B-Rep 曲面、色彩與組裝 BOM 樹。
                </p>
              </div>
              <div className="rounded-lg bg-[#F8FAFC] p-3">
                <p className="text-xs font-semibold text-td-blue-dark">
                  尺寸量測與動態剖面
                </p>
                <p className="mt-1 text-xs leading-relaxed text-td-muted">
                  頂點吸附量測（mm）與 X/Y/Z 剖面檢視。
                </p>
              </div>
              <div className="rounded-lg bg-[#F8FAFC] p-3">
                <p className="text-xs font-semibold text-td-blue-dark">
                  多格式轉檔與離線分享
                </p>
                <p className="mt-1 text-xs leading-relaxed text-td-muted">
                  支援轉出 STEP、GLB、STL、3MF、PDF 與離線 HTML。
                </p>
              </div>
            </div>
          </div>
        </section>
      ) : (
        /* Active 3D CAD Workbench */
        <div className="space-y-3">
          {/* Workbench Control Bar */}
          <div className="card p-2.5 sm:p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              {/* File badge & quick open */}
              <div className="flex min-w-0 items-center gap-2">
                <span className="rounded bg-td-blue-light px-2 py-0.5 font-mono text-xs font-semibold uppercase text-td-blue">
                  {model.format}
                </span>
                <span className="max-w-[200px] truncate text-sm font-semibold text-td-blue-dark sm:max-w-[300px]">
                  {model.fileName}
                </span>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="btn-secondary py-1 text-xs"
                >
                  開啟其他檔案
                </button>
              </div>

              {/* Export & Share Actions (Single .btn-primary per ACCSYS Progressive Disclosure rule) */}
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setMobileBomOpen((v) => !v)}
                  className="btn-secondary py-1 text-xs lg:hidden"
                >
                  BOM 零件樹 ({model.stats.occurrenceCount})
                </button>
                <button
                  type="button"
                  onClick={() => handleExportPng('white')}
                  disabled={model.occurrences.length === 0}
                  className="btn-secondary py-1 text-xs disabled:opacity-50"
                >
                  快速白底截圖
                </button>
                <button
                  type="button"
                  onClick={openShareDialog}
                  disabled={model.occurrences.length === 0}
                  className="btn-secondary py-1 text-xs disabled:opacity-50"
                >
                  分享／離線檢視包…
                </button>
                <button
                  type="button"
                  onClick={openExportDialog}
                  disabled={model.occurrences.length === 0 || visibleOccurrenceIds.size === 0}
                  className="btn-primary py-1 text-xs disabled:opacity-50"
                >
                  匯出／多格式轉檔…
                </button>
              </div>
            </div>

            {/* On-Demand Progressive Disclosure: Dynamic Section Plane Slider Bar */}
            {sectionPlane.enabled && (
              <div
                aria-label="動態剖面控制列"
                className="mt-2.5 flex flex-wrap items-center gap-3 rounded-lg border border-td-blue/25 bg-td-blue-light/45 px-3 py-2 text-xs"
              >
                <div className="flex items-center gap-1">
                  <span className="font-semibold text-td-blue-dark">剖面軸向：</span>
                  {(['X', 'Y', 'Z'] as SectionAxis[]).map((ax) => (
                    <button
                      key={ax}
                      type="button"
                      aria-pressed={sectionPlane.axis === ax}
                      onClick={() =>
                        setSectionPlane((prev) => ({ ...prev, axis: ax }))
                      }
                      className={`rounded px-2 py-0.5 font-mono text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-td-blue/40 ${
                        sectionPlane.axis === ax
                          ? 'bg-td-blue text-white'
                          : 'bg-white text-td-blue-dark hover:bg-blue-50'
                      }`}
                    >
                      {ax} 軸
                    </button>
                  ))}
                </div>

                <div className="flex min-w-[200px] flex-1 items-center gap-2">
                  <label
                    htmlFor={sectionSliderId}
                    className="shrink-0 font-mono tabular-nums text-td-blue-dark"
                  >
                    切面 {sectionPlane.axis} ={' '}
                    {computedSectionInfo
                      ? `${formatMm(computedSectionInfo.cutCoordMm)} mm`
                      : '0.0 mm'}{' '}
                    ({sectionPlane.percent}%)
                  </label>
                  <input
                    id={sectionSliderId}
                    type="range"
                    min={0}
                    max={100}
                    step={1}
                    value={sectionPlane.percent}
                    onChange={(e) =>
                      setSectionPlane((prev) => ({
                        ...prev,
                        percent: Number(e.target.value),
                      }))
                    }
                    className="h-1.5 min-w-[100px] flex-1 cursor-pointer accent-td-blue"
                  />
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    aria-pressed={sectionPlane.inverted}
                    onClick={() =>
                      setSectionPlane((prev) => ({
                        ...prev,
                        inverted: !prev.inverted,
                      }))
                    }
                    className="btn-secondary px-2 py-0.5 text-xs"
                  >
                    {sectionPlane.inverted ? '方向：反向 (+)' : '方向：正向 (-)'}
                  </button>
                  <button
                    type="button"
                    aria-pressed={sectionPlane.showPlaneHelper}
                    onClick={() =>
                      setSectionPlane((prev) => ({
                        ...prev,
                        showPlaneHelper: !prev.showPlaneHelper,
                      }))
                    }
                    className="btn-secondary px-2 py-0.5 text-xs"
                  >
                    {sectionPlane.showPlaneHelper ? '隱藏切面框' : '顯示切面框'}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setSectionPlane((prev) => ({
                        ...prev,
                        percent: 50,
                        inverted: false,
                      }))
                    }
                    className="btn-ghost px-2 py-0.5 text-xs"
                  >
                    置中 50%
                  </button>
                </div>
              </div>
            )}

            {/* Compact Top Status Bar for Active Distance Measurement Mode */}
            {(measureMode || measurements.length > 0 || measurePoints.length > 0) && (
              <div
                aria-label="工程距離量測狀態列"
                className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-[#F8FAFC] px-3 py-2 text-xs"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`inline-flex items-center gap-1.5 rounded px-2 py-0.5 font-semibold ${
                      measureMode
                        ? 'bg-red-100 text-red-800'
                        : 'bg-slate-200 text-td-blue-dark'
                    }`}
                  >
                    {measureMode ? '量測距離模式開啟中' : '已記錄距離量測'}
                  </span>
                  <span className="rounded border border-td-border bg-white px-2 py-0.5 font-mono font-bold tabular-nums text-td-blue-dark">
                    總和：{formatMm(totalMeasuredDistanceMm)} mm
                  </span>
                  {measureMode && (
                    <span className="text-td-blue-dark">
                      {activeAnchorPoint
                        ? `已沾黏 ${activeAnchorPoint.label}（${activeAnchorPoint.partName}）· 可自由旋轉縮放，按住 Shift 左鍵沾黏下一點`
                        : '可先拖曳旋轉／滾輪縮放視角，按住 Shift 對準實體元件按左鍵沾黏起點'}
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-1.5">
                  {measureMode && measurePoints.length > 0 && (
                    <button
                      type="button"
                      onClick={undoLastMeasurePoint}
                      className="btn-ghost px-2 py-0.5 text-xs"
                    >
                      復原上一點
                    </button>
                  )}
                  {(measurements.length > 0 || measurePoints.length > 0) && (
                    <button
                      type="button"
                      onClick={clearAllMeasurements}
                      className="btn-ghost px-2 py-0.5 text-xs text-red-700 hover:text-red-800"
                    >
                      清除全部
                    </button>
                  )}
                  {measureMode ? (
                    <button
                      type="button"
                      onClick={endMeasureMode}
                      className="btn-primary px-2.5 py-0.5 text-xs"
                    >
                      結束量測
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={startMeasureMode}
                      className="btn-secondary px-2.5 py-0.5 text-xs"
                    >
                      繼續量測
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Polite live region outside toolbar for action announcements (Modern Web Guidance `toolbar`) */}
          <p role="status" aria-live="polite" className="sr-only">
            {toolbarStatusText}
          </p>

          {/* Main Split Area: 3D Canvas + Right BOM Assembly Tree */}
          <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_340px]">
            {/* 3D WebGL Viewport Card */}
            <div
              id={viewportContainerId}
              className="card relative h-[480px] overflow-hidden p-0 sm:h-[580px] lg:h-[calc(100dvh-195px)] lg:min-h-[540px]"
            >
              {model.occurrences.length > 0 ? (
                <CadViewport
                  ref={viewportRef}
                  model={model}
                  upAxis={upAxis}
                  orthographic={orthographic}
                  showEdges={showEdges}
                  wireframe={wireframe}
                  showGrid={showGrid}
                  sectionPlane={sectionPlane}
                  measureMode={measureMode}
                  activeAnchorPoint={activeAnchorPoint}
                  measurePoints={measurePoints}
                  measurements={measurements}
                  nextPointIndex={nextPointIndex}
                  nextPointColor={nextPointColor}
                  nextSegmentColor={nextSegmentColor}
                  visibleOccurrenceIds={visibleOccurrenceIds}
                  selectedOccurrenceIds={selectedOccurrenceIds}
                  onSelectOccurrence={handleViewportSelectOccurrence}
                  onMeasurePointClick={handleViewportMeasureClick}
                />
              ) : (
                <div className="flex h-full flex-col items-center justify-center p-8 text-center">
                  <p className="text-base font-semibold text-td-blue-dark">
                    此檔案無可於瀏覽器直接繪製的網格或曲面零件
                  </p>
                  <p className="mt-2 max-w-md text-xs leading-relaxed text-td-muted">
                    請參考上方幾何相容性提示，自原 CAD 軟體改匯出為 STEP（.stp）、IGES、XML Tessellated 3DXML、GLB 或 STL 後再行開啟。
                  </p>
                </div>
              )}

              {/* Left Floating Vertical Icon Rail (Modern Web Guidance `toolbar` vertical pattern) */}
              {model.occurrences.length > 0 && (
                <div
                  ref={toolbarRef}
                  role="toolbar"
                  aria-orientation="vertical"
                  aria-label="3D 圖面檢視工具列"
                  aria-controls={viewportContainerId}
                  // @ts-expect-error HTML focusgroup progressive enhancement attribute
                  focusgroup="toolbar wrap block"
                  className="pointer-events-auto absolute left-3 top-3 z-20 flex flex-col items-center gap-1 rounded-xl border border-slate-200/95 bg-white/95 p-1.5 shadow-md backdrop-blur"
                >
                  {/* Group 1: Unified Standard Views Cube Icon Group + Fit to View */}
                  <div
                    role="group"
                    aria-label="標準工程視角與全覽"
                    className="flex flex-col items-center gap-1"
                  >
                    {/* Unified 7-View Cube Icon Selector (等角 / 前 / 後 / 左 / 右 / 上 / 下) */}
                    <div ref={viewsMenuWrapRef} className="relative">
                      <button
                        type="button"
                        data-rail-item="true"
                        aria-label="標準工程視角（等角／前／後／左／右／上／下）"
                        aria-haspopup="true"
                        aria-expanded={viewsMenuOpen}
                        title="標準工程視角（等角／前／後／左／右／上／下）"
                        onClick={() => setViewsMenuOpen((open) => !open)}
                        className="group relative flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg border border-transparent bg-transparent text-td-blue-dark motion-safe:transition-colors [@media(hover:hover)]:hover:border-slate-200 [@media(hover:hover)]:hover:bg-slate-100 [@media(hover:hover)]:hover:text-td-blue aria-expanded:border-td-blue aria-expanded:bg-td-blue-light aria-expanded:text-td-blue focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-td-blue [@media(pointer:coarse)]:min-h-[42px] [@media(pointer:coarse)]:min-w-[42px]"
                      >
                        <StandardViewCubeIcon viewId={activeStandardView} />
                        {/* Subtle disclosure corner triangle */}
                        <svg
                          viewBox="0 0 8 8"
                          aria-hidden="true"
                          className="pointer-events-none absolute bottom-1 right-1 h-1.5 w-1.5 fill-current opacity-65"
                        >
                          <path d="M8 2v6H2L8 2Z" />
                        </svg>
                        {!viewsMenuOpen && (
                          <span
                            aria-hidden="true"
                            className="pointer-events-none invisible absolute left-full top-1/2 z-30 ml-2.5 -translate-y-1/2 whitespace-nowrap rounded-md border border-slate-700 bg-slate-900/95 px-2 py-1 text-[11px] font-medium text-white opacity-0 shadow-md motion-safe:transition-opacity [@media(hover:hover)]:group-hover:visible [@media(hover:hover)]:group-hover:opacity-100 group-focus-visible:visible group-focus-visible:opacity-100"
                          >
                            標準視角組（{STANDARD_VIEWS.find((v) => v.id === activeStandardView)?.label ?? '等角'}）
                          </span>
                        )}
                      </button>

                      {/* Floating 7-Icon Standard Views Cube Palette (Inline-End of Vertical Rail) */}
                      {viewsMenuOpen && (
                        <div
                          role="group"
                          aria-label="標準工程視角選擇面板"
                          className="absolute left-full top-0 z-30 ml-2.5 w-[224px] rounded-xl border border-slate-200 bg-white/98 p-2.5 shadow-xl backdrop-blur"
                        >
                          <div className="mb-2 flex items-center justify-between px-0.5">
                            <span className="text-[11px] font-semibold tracking-wide text-td-muted">
                              標準工程視角組
                            </span>
                            <span className="font-mono text-[10px] font-semibold uppercase text-td-blue">
                              7 VIEWS
                            </span>
                          </div>

                          {/* Isometric Primary View Button */}
                          <button
                            type="button"
                            aria-pressed={activeStandardView === 'iso'}
                            onClick={() => {
                              setActiveStandardView('iso');
                              viewportRef.current?.setStandardView('iso');
                              announceToolbarAction('已切換至等角視角');
                              setViewsMenuOpen(false);
                            }}
                            className="mb-1.5 flex min-h-[36px] w-full items-center justify-center gap-2 rounded-lg border border-slate-200 bg-slate-50/80 px-2.5 py-1.5 text-xs font-semibold text-td-blue-dark motion-safe:transition-colors [@media(hover:hover)]:hover:border-td-blue [@media(hover:hover)]:hover:bg-white [@media(hover:hover)]:hover:text-td-blue aria-pressed:border-td-blue aria-pressed:bg-td-blue-light aria-pressed:text-td-blue focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-td-blue"
                          >
                            <StandardViewCubeIcon viewId="iso" className="h-4 w-4 shrink-0" />
                            <span>等角立體視角（ISO）</span>
                          </button>

                          {/* 6 Orthographic Cube-Face Icon Grid (前 / 後 / 左 / 右 / 上 / 下) */}
                          <div className="grid grid-cols-3 gap-1.5">
                            {STANDARD_VIEWS.filter((sv) => sv.id !== 'iso').map((sv) => (
                              <button
                                key={sv.id}
                                type="button"
                                aria-label={`${sv.label}視角`}
                                aria-pressed={activeStandardView === sv.id}
                                onClick={() => {
                                  setActiveStandardView(sv.id);
                                  viewportRef.current?.setStandardView(sv.id);
                                  announceToolbarAction(`已切換至${sv.label}視角`);
                                  setViewsMenuOpen(false);
                                }}
                                className="flex min-h-[50px] flex-col items-center justify-center gap-1 rounded-lg border border-slate-200/90 bg-white px-1.5 py-1.5 text-[11px] font-semibold text-td-blue-dark motion-safe:transition-colors [@media(hover:hover)]:hover:border-td-blue [@media(hover:hover)]:hover:bg-slate-50 [@media(hover:hover)]:hover:text-td-blue aria-pressed:border-td-blue aria-pressed:bg-td-blue-light aria-pressed:text-td-blue focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-td-blue"
                              >
                                <StandardViewCubeIcon viewId={sv.id} className="h-4 w-4 shrink-0" />
                                <span>{sv.label}</span>
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Fit to View Action Button (no aria-pressed per MWG `toolbar` rule for one-shot actions) */}
                    <button
                      type="button"
                      data-rail-item="true"
                      aria-label="置中全覽"
                      title="置中全覽"
                      onClick={() => {
                        viewportRef.current?.fitToView();
                        announceToolbarAction('已置中全覽模型');
                      }}
                      className="group relative flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg border border-transparent bg-transparent text-td-blue motion-safe:transition-colors [@media(hover:hover)]:hover:border-slate-200 [@media(hover:hover)]:hover:bg-slate-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-td-blue [@media(pointer:coarse)]:min-h-[42px] [@media(pointer:coarse)]:min-w-[42px]"
                    >
                      <FitToViewIcon />
                      <span
                        aria-hidden="true"
                        className="pointer-events-none invisible absolute left-full top-1/2 z-30 ml-2.5 -translate-y-1/2 whitespace-nowrap rounded-md border border-slate-700 bg-slate-900/95 px-2 py-1 text-[11px] font-medium text-white opacity-0 shadow-md motion-safe:transition-opacity [@media(hover:hover)]:group-hover:visible [@media(hover:hover)]:group-hover:opacity-100 group-focus-visible:visible group-focus-visible:opacity-100"
                      >
                        置中全覽
                      </span>
                    </button>
                  </div>

                  {/* Horizontal Separator for Vertical Toolbar (border-based for forced-colors) */}
                  <hr
                    role="separator"
                    aria-orientation="horizontal"
                    className="my-0.5 w-6 border-0 border-t border-slate-200"
                  />

                  {/* Group 2: Engineering Inspection Tools (Point-to-Point Measurement & Section Cut) */}
                  <div
                    role="group"
                    aria-label="工程檢視工具"
                    className="flex flex-col items-center gap-1"
                  >
                    <button
                      type="button"
                      data-rail-item="true"
                      aria-label="量測距離"
                      aria-pressed={measureMode}
                      title="量測距離（按住 Shift 左鍵沾黏實體元件）"
                      onClick={toggleMeasureMode}
                      className="group relative flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg border border-transparent bg-transparent text-td-blue-dark motion-safe:transition-colors [@media(hover:hover)]:hover:border-slate-200 [@media(hover:hover)]:hover:bg-slate-100 [@media(hover:hover)]:hover:text-td-blue aria-pressed:border-red-600 aria-pressed:bg-red-50 aria-pressed:text-red-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-td-blue [@media(pointer:coarse)]:min-h-[42px] [@media(pointer:coarse)]:min-w-[42px]"
                    >
                      <MeasureToolIcon />
                      {measurements.length > 0 && (
                        <span
                          aria-hidden="true"
                          className="pointer-events-none absolute -right-1 -top-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-red-600 px-1 font-mono text-[9px] font-bold leading-none text-white shadow-sm"
                        >
                          {measurements.length}
                        </span>
                      )}
                      <span
                        aria-hidden="true"
                        className="pointer-events-none invisible absolute left-full top-1/2 z-30 ml-2.5 -translate-y-1/2 whitespace-nowrap rounded-md border border-slate-700 bg-slate-900/95 px-2 py-1 text-[11px] font-medium text-white opacity-0 shadow-md motion-safe:transition-opacity [@media(hover:hover)]:group-hover:visible [@media(hover:hover)]:group-hover:opacity-100 group-focus-visible:visible group-focus-visible:opacity-100"
                      >
                        量測距離{measurements.length > 0 ? ` (${measurements.length})` : ''}
                      </span>
                    </button>

                    <button
                      type="button"
                      data-rail-item="true"
                      aria-label="剖面檢視"
                      aria-pressed={sectionPlane.enabled}
                      title="剖面檢視"
                      onClick={() =>
                        setSectionPlane((prev) => ({
                          ...prev,
                          enabled: !prev.enabled,
                        }))
                      }
                      className="group relative flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg border border-transparent bg-transparent text-td-blue-dark motion-safe:transition-colors [@media(hover:hover)]:hover:border-slate-200 [@media(hover:hover)]:hover:bg-slate-100 [@media(hover:hover)]:hover:text-td-blue aria-pressed:border-td-blue aria-pressed:bg-td-blue-light aria-pressed:text-td-blue focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-td-blue [@media(pointer:coarse)]:min-h-[42px] [@media(pointer:coarse)]:min-w-[42px]"
                    >
                      <SectionCutIcon />
                      {sectionPlane.enabled && (
                        <span
                          aria-hidden="true"
                          className="pointer-events-none absolute -right-1 -top-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-td-blue px-1 font-mono text-[9px] font-bold leading-none text-white shadow-sm"
                        >
                          {sectionPlane.axis}
                        </span>
                      )}
                      <span
                        aria-hidden="true"
                        className="pointer-events-none invisible absolute left-full top-1/2 z-30 ml-2.5 -translate-y-1/2 whitespace-nowrap rounded-md border border-slate-700 bg-slate-900/95 px-2 py-1 text-[11px] font-medium text-white opacity-0 shadow-md motion-safe:transition-opacity [@media(hover:hover)]:group-hover:visible [@media(hover:hover)]:group-hover:opacity-100 group-focus-visible:visible group-focus-visible:opacity-100"
                      >
                        剖面檢視
                        {sectionPlane.enabled
                          ? `（${sectionPlane.axis} ${sectionPlane.percent}%）`
                          : ''}
                      </span>
                    </button>
                  </div>

                  {/* Horizontal Separator for Vertical Toolbar */}
                  <hr
                    role="separator"
                    aria-orientation="horizontal"
                    className="my-0.5 w-6 border-0 border-t border-slate-200"
                  />

                  {/* Group 3: Projection, Rendering Modes & Up Axis */}
                  <div
                    role="group"
                    aria-label="投影與顯示模式"
                    className="flex flex-col items-center gap-1"
                  >
                    <button
                      type="button"
                      data-rail-item="true"
                      aria-label="正交投影"
                      aria-pressed={orthographic}
                      title={orthographic ? '正交投影（開啟）' : '透視投影（點擊切換正交）'}
                      onClick={() => setOrthographic((v) => !v)}
                      className="group relative flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg border border-transparent bg-transparent text-td-blue-dark motion-safe:transition-colors [@media(hover:hover)]:hover:border-slate-200 [@media(hover:hover)]:hover:bg-slate-100 [@media(hover:hover)]:hover:text-td-blue aria-pressed:border-td-blue aria-pressed:bg-td-blue-light aria-pressed:text-td-blue focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-td-blue [@media(pointer:coarse)]:min-h-[42px] [@media(pointer:coarse)]:min-w-[42px]"
                    >
                      <ProjectionModeIcon orthographic={orthographic} />
                      <span
                        aria-hidden="true"
                        className="pointer-events-none invisible absolute left-full top-1/2 z-30 ml-2.5 -translate-y-1/2 whitespace-nowrap rounded-md border border-slate-700 bg-slate-900/95 px-2 py-1 text-[11px] font-medium text-white opacity-0 shadow-md motion-safe:transition-opacity [@media(hover:hover)]:group-hover:visible [@media(hover:hover)]:group-hover:opacity-100 group-focus-visible:visible group-focus-visible:opacity-100"
                      >
                        {orthographic ? '正交投影（開啟）' : '透視投影（點擊切換正交）'}
                      </span>
                    </button>

                    <button
                      type="button"
                      data-rail-item="true"
                      aria-label="特徵邊線"
                      aria-pressed={showEdges}
                      title="特徵邊線"
                      onClick={() => setShowEdges((v) => !v)}
                      className="group relative flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg border border-transparent bg-transparent text-td-blue-dark motion-safe:transition-colors [@media(hover:hover)]:hover:border-slate-200 [@media(hover:hover)]:hover:bg-slate-100 [@media(hover:hover)]:hover:text-td-blue aria-pressed:border-td-blue aria-pressed:bg-td-blue-light aria-pressed:text-td-blue focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-td-blue [@media(pointer:coarse)]:min-h-[42px] [@media(pointer:coarse)]:min-w-[42px]"
                    >
                      <FeatureEdgesIcon />
                      <span
                        aria-hidden="true"
                        className="pointer-events-none invisible absolute left-full top-1/2 z-30 ml-2.5 -translate-y-1/2 whitespace-nowrap rounded-md border border-slate-700 bg-slate-900/95 px-2 py-1 text-[11px] font-medium text-white opacity-0 shadow-md motion-safe:transition-opacity [@media(hover:hover)]:group-hover:visible [@media(hover:hover)]:group-hover:opacity-100 group-focus-visible:visible group-focus-visible:opacity-100"
                      >
                        特徵邊線
                      </span>
                    </button>

                    <button
                      type="button"
                      data-rail-item="true"
                      aria-label="線框模式"
                      aria-pressed={wireframe}
                      title="線框模式"
                      onClick={() => setWireframe((v) => !v)}
                      className="group relative flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg border border-transparent bg-transparent text-td-blue-dark motion-safe:transition-colors [@media(hover:hover)]:hover:border-slate-200 [@media(hover:hover)]:hover:bg-slate-100 [@media(hover:hover)]:hover:text-td-blue aria-pressed:border-td-blue aria-pressed:bg-td-blue-light aria-pressed:text-td-blue focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-td-blue [@media(pointer:coarse)]:min-h-[42px] [@media(pointer:coarse)]:min-w-[42px]"
                    >
                      <WireframeModeIcon />
                      <span
                        aria-hidden="true"
                        className="pointer-events-none invisible absolute left-full top-1/2 z-30 ml-2.5 -translate-y-1/2 whitespace-nowrap rounded-md border border-slate-700 bg-slate-900/95 px-2 py-1 text-[11px] font-medium text-white opacity-0 shadow-md motion-safe:transition-opacity [@media(hover:hover)]:group-hover:visible [@media(hover:hover)]:group-hover:opacity-100 group-focus-visible:visible group-focus-visible:opacity-100"
                      >
                        線框模式
                      </span>
                    </button>

                    <button
                      type="button"
                      data-rail-item="true"
                      aria-label="基準格線"
                      aria-pressed={showGrid}
                      title="基準格線"
                      onClick={() => setShowGrid((v) => !v)}
                      className="group relative flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg border border-transparent bg-transparent text-td-blue-dark motion-safe:transition-colors [@media(hover:hover)]:hover:border-slate-200 [@media(hover:hover)]:hover:bg-slate-100 [@media(hover:hover)]:hover:text-td-blue aria-pressed:border-td-blue aria-pressed:bg-td-blue-light aria-pressed:text-td-blue focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-td-blue [@media(pointer:coarse)]:min-h-[42px] [@media(pointer:coarse)]:min-w-[42px]"
                    >
                      <DatumGridIcon />
                      <span
                        aria-hidden="true"
                        className="pointer-events-none invisible absolute left-full top-1/2 z-30 ml-2.5 -translate-y-1/2 whitespace-nowrap rounded-md border border-slate-700 bg-slate-900/95 px-2 py-1 text-[11px] font-medium text-white opacity-0 shadow-md motion-safe:transition-opacity [@media(hover:hover)]:group-hover:visible [@media(hover:hover)]:group-hover:opacity-100 group-focus-visible:visible group-focus-visible:opacity-100"
                      >
                        基準格線
                      </span>
                    </button>

                    <button
                      type="button"
                      data-rail-item="true"
                      aria-label="Z 軸朝上座標系"
                      aria-pressed={upAxis === 'Z'}
                      title={`朝上軸：${upAxis}-up（點擊切換）`}
                      onClick={() => setUpAxis((prev) => (prev === 'Z' ? 'Y' : 'Z'))}
                      className="group relative flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg border border-transparent bg-transparent text-td-blue-dark motion-safe:transition-colors [@media(hover:hover)]:hover:border-slate-200 [@media(hover:hover)]:hover:bg-slate-100 [@media(hover:hover)]:hover:text-td-blue aria-pressed:border-slate-300 aria-pressed:bg-slate-100/90 aria-pressed:text-td-blue-dark focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-td-blue [@media(pointer:coarse)]:min-h-[42px] [@media(pointer:coarse)]:min-w-[42px]"
                    >
                      <UpAxisTriadIcon />
                      <span
                        aria-hidden="true"
                        className="pointer-events-none absolute bottom-0.5 right-1 font-mono text-[9px] font-bold leading-none text-td-blue"
                      >
                        {upAxis}
                      </span>
                      <span
                        aria-hidden="true"
                        className="pointer-events-none invisible absolute left-full top-1/2 z-30 ml-2.5 -translate-y-1/2 whitespace-nowrap rounded-md border border-slate-700 bg-slate-900/95 px-2 py-1 text-[11px] font-medium text-white opacity-0 shadow-md motion-safe:transition-opacity [@media(hover:hover)]:group-hover:visible [@media(hover:hover)]:group-hover:opacity-100 group-focus-visible:visible group-focus-visible:opacity-100"
                      >
                        朝上軸：{upAxis}-up
                      </span>
                    </button>
                  </div>
                </div>
              )}

              {/* Subtle Top Viewport Status Overlay (shifted past left vertical icon rail) */}
              {model.occurrences.length > 0 && (
                <div className="pointer-events-none absolute left-[68px] right-3 top-3 flex flex-wrap items-center gap-1.5">
                  <span className="rounded bg-white/90 px-2 py-1 font-mono text-[11px] font-medium text-td-blue-dark shadow-sm backdrop-blur">
                    {orthographic ? 'ORTHO 正交' : 'PERSP 透視'} · {upAxis}-UP · 顯示{' '}
                    {visibleOccurrenceIds.size}/{model.stats.occurrenceCount} 件
                  </span>
                  {measureMode && (
                    <span className="rounded bg-slate-900/92 px-2.5 py-1 text-[11px] font-semibold text-white shadow-sm">
                      量測距離：自由拖曳旋轉／滾輪縮放 · 按住 Shift 左鍵沾黏元件 · 總和{' '}
                      {formatMm(totalMeasuredDistanceMm)} mm
                    </span>
                  )}
                  {measureMode && (
                    <button
                      type="button"
                      onClick={endMeasureMode}
                      className="pointer-events-auto rounded bg-red-600 px-2.5 py-1 text-[11px] font-semibold text-white shadow-sm hover:bg-red-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-500/40"
                    >
                      結束量測
                    </button>
                  )}
                  {hiddenOccIds.size > 0 && (
                    <button
                      type="button"
                      onClick={showAllParts}
                      className="pointer-events-auto rounded bg-td-blue px-2.5 py-1 text-[11px] font-medium text-white shadow-sm hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-td-blue/40"
                    >
                      取消隱藏／顯示全部
                    </button>
                  )}
                </div>
              )}

              {/* Selected Part Quick Inspector Pill (Bottom-Left, clear of left vertical icon rail) */}
              {selectedTreeNode && !measureMode && (
                <div className="pointer-events-auto absolute bottom-3 left-[68px] right-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-td-border bg-white/95 px-3 py-2 text-xs shadow-md backdrop-blur sm:right-auto sm:max-w-lg">
                  <div className="min-w-0">
                    <p className="truncate font-semibold text-td-blue-dark">
                      {selectedTreeNode.name}
                    </p>
                    {selectedSingleOccurrence ? (
                      <p className="mt-0.5 font-mono text-[11px] tabular-nums text-td-muted">
                        零件外廓：{formatMm(selectedSingleOccurrence.worldBounds.size[0])} ×{' '}
                        {formatMm(selectedSingleOccurrence.worldBounds.size[1])} ×{' '}
                        {formatMm(selectedSingleOccurrence.worldBounds.size[2])} mm
                      </p>
                    ) : (
                      <p className="mt-0.5 text-[11px] text-td-muted">
                        次組裝件 · 包含 {selectedTreeNode.occurrenceIds.length} 個零件實例
                      </p>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {selectedTreeNode.occurrenceIds.length > 0 && (
                      <>
                        <button
                          type="button"
                          onClick={() =>
                            viewportRef.current?.fitToView(selectedTreeNode.occurrenceIds)
                          }
                          className="btn-secondary px-2 py-1 text-[11px]"
                        >
                          聚焦
                        </button>
                        <button
                          type="button"
                          onClick={() => isolateNode(selectedTreeNode)}
                          className="btn-secondary px-2 py-1 text-[11px]"
                        >
                          獨顯
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() => setSelectedNodeId(null)}
                      aria-label="取消選取零件"
                      className="btn-ghost px-1.5 py-1 text-[11px]"
                    >
                      ✕
                    </button>
                  </div>
                </div>
              )}

              {/* Drag-over overlay when dropping a replacement CAD file directly onto the 3D viewport */}
              {isDraggingOver && (
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-td-blue-light/80 backdrop-blur-sm">
                  <div className="rounded-xl border-2 border-dashed border-td-blue bg-white px-6 py-4 text-center shadow-lg">
                    <p className="text-sm font-semibold text-td-blue">
                      放開滑鼠以載入新的 3D / CAD 模型
                    </p>
                  </div>
                </div>
              )}
            </div>

            {/* Desktop Right BOM Assembly Tree & Specs Panel */}
            <aside
              aria-label="組裝零件樹與模型規格"
              className="card hidden h-[calc(100dvh-195px)] min-h-[540px] overflow-hidden p-0 lg:block"
              style={{
                contentVisibility: 'auto',
                containIntrinsicSize: 'auto 340px auto 640px',
              }}
            >
              {renderBomPanelContent()}
            </aside>
          </div>

          {/* Mobile Compact Window (< lg) Modal Bottom Sheet for BOM Tree */}
          {mobileBomOpen && (
            <div className="fixed inset-0 z-50 flex flex-col justify-end bg-slate-900/40 backdrop-blur-[1px] lg:hidden">
              <div className="flex max-h-[82dvh] flex-col overflow-hidden rounded-t-2xl bg-white pb-[max(0.75rem,env(safe-area-inset-bottom))] shadow-2xl">
                <div className="flex items-center justify-between border-b border-td-border px-4 py-2.5">
                  <span className="text-sm font-semibold text-td-blue-dark">
                    組裝零件結構與尺寸規格
                  </span>
                  <button
                    type="button"
                    onClick={() => setMobileBomOpen(false)}
                    className="btn-ghost px-2 py-1 text-xs"
                  >
                    關閉
                  </button>
                </div>
                <div className="min-h-0 flex-1 overflow-y-auto">
                  {renderBomPanelContent()}
                </div>
              </div>
            </div>
          )}

          {/* Native <dialog> Multi-Format Export & Engineering Report Modal (`closedby="any"`) */}
          <dialog
            ref={exportDialogRef}
            {...({ closedby: 'any' } as Record<string, unknown>)}
            aria-labelledby={exportDialogTitleId}
            className="w-full max-w-2xl rounded-2xl border border-td-border bg-white p-0 text-td-blue-dark shadow-2xl backdrop:bg-slate-900/45 backdrop:backdrop-blur-[2px]"
          >
            <div className="divide-y divide-td-border">
              <div className="flex items-start justify-between gap-3 px-5 py-4">
                <div>
                  <h2
                    id={exportDialogTitleId}
                    className="text-base font-bold text-td-blue-dark"
                  >
                    本機多格式轉檔與工程檢視報告匯出
                  </h2>
                  <p className="mt-0.5 text-xs text-td-muted">
                    目前匯出範圍：可見零件{' '}
                    <strong className="font-mono font-semibold text-td-blue-dark">
                      {visibleOccurrenceIds.size} / {model.stats.occurrenceCount}
                    </strong>{' '}
                    件（可先於 BOM 零件樹隱藏外殼或獨顯單一零件後再轉出）
                  </p>
                </div>
                <button
                  type="button"
                  onClick={closeExportDialog}
                  aria-label="關閉匯出視窗"
                  className="btn-ghost px-2 py-1 text-xs"
                >
                  ✕
                </button>
              </div>

              <div className="max-h-[65dvh] space-y-4 overflow-y-auto px-5 py-4">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wider text-td-muted">
                    工業 CAD 交換（STEP）／3D 網格／積層製造轉檔（純瀏覽器本機運算）
                  </p>
                  <div className="mt-2 grid gap-2 sm:grid-cols-2">
                    {EXPORT_FORMAT_OPTIONS.map((opt) => {
                      const active = selectedExportFormat === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setSelectedExportFormat(opt.id)}
                          aria-pressed={active}
                          className={`flex flex-col items-start rounded-xl border p-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-td-blue/40 ${
                            opt.category === 'report' ? 'sm:col-span-2' : ''
                          } ${
                            active
                              ? 'border-td-blue bg-td-blue-light/70'
                              : 'border-td-border bg-white hover:border-td-blue/50 hover:bg-[#F8FAFC]'
                          }`}
                        >
                          <div className="flex w-full items-center justify-between gap-2">
                            <span className="text-xs font-bold text-td-blue-dark">
                              {opt.title}
                            </span>
                            <span
                              className={`rounded px-1.5 py-0.5 font-mono text-[11px] font-bold ${
                                active
                                  ? 'bg-td-blue text-white'
                                  : 'bg-slate-100 text-td-blue-dark'
                              }`}
                            >
                              {opt.extLabel}
                            </span>
                          </div>
                          <p className="mt-1 text-[11px] leading-relaxed text-td-muted">
                            {opt.desc}
                          </p>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {(selectedExportFormat === 'stp' ||
                  selectedExportFormat === 'step') &&
                  visibleTriangleCount > 250_000 && (
                    <div className="rounded-xl border border-amber-200 bg-amber-50/75 px-3.5 py-2.5 text-xs leading-relaxed text-amber-950">
                      <p className="font-semibold">
                        大型曲面組裝提示（目前可見{' '}
                        <span className="font-mono">
                          {visibleTriangleCount.toLocaleString('en-US')}
                        </span>{' '}
                        個三角面，預估 STEP 約{' '}
                        <span className="font-mono">
                          {formatBytes(visibleTriangleCount * 165)}
                        </span>
                        ）
                      </p>
                      <p className="mt-0.5 text-[11px] text-amber-900/90">
                        面數逾 25 萬時 CAD 軟體載入較久，建議先於左側隱藏外殼或獨顯目標零件再匯出。
                      </p>
                    </div>
                  )}

                {/* Quick PNG Screenshot Strip inside Export Modal */}
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[#F8FAFC] px-3.5 py-2.5 text-xs">
                  <span className="font-medium text-td-blue-dark">
                    僅需高清靜態圖檔？
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        handleExportPng('transparent');
                        closeExportDialog();
                      }}
                      className="btn-secondary px-2.5 py-1 text-xs"
                    >
                      下載透明去背 PNG
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        handleExportPng('white');
                        closeExportDialog();
                      }}
                      className="btn-secondary px-2.5 py-1 text-xs"
                    >
                      下載白底簡報 PNG
                    </button>
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 bg-[#F8FAFC] px-5 py-3">
                <button
                  type="button"
                  onClick={closeExportDialog}
                  className="btn-ghost text-xs"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={exportingBusy || visibleOccurrenceIds.size === 0}
                  onClick={handleConfirmFormatExport}
                  className="btn-primary px-4 py-1.5 text-xs disabled:opacity-50"
                >
                  {exportingBusy
                    ? exportProgressPercent !== null
                      ? `正在本機封裝 .${selectedExportFormat.toUpperCase()}（${exportProgressPercent}%）…`
                      : '正在本機封裝轉檔…'
                    : `立即轉出 .${selectedExportFormat.toUpperCase()} 檔案`}
                </button>
              </div>
            </div>
          </dialog>

          {/* Stage 3: Native <dialog> Internal Secure Share Link & Standalone Offline HTML Modal */}
          <dialog
            ref={shareDialogRef}
            {...({ closedby: 'any' } as Record<string, unknown>)}
            aria-labelledby={shareDialogTitleId}
            className="w-full max-w-xl rounded-2xl border border-td-border bg-white p-0 text-td-blue-dark shadow-2xl backdrop:bg-slate-900/45 backdrop:backdrop-blur-[2px]"
          >
            <div className="divide-y divide-td-border">
              <div className="flex items-start justify-between gap-3 px-5 py-4">
                <div>
                  <h2
                    id={shareDialogTitleId}
                    className="text-base font-bold text-td-blue-dark"
                  >
                    內部安全檢視分享與單檔離線交付包
                  </h2>
                  <p className="mt-0.5 text-xs text-td-muted">
                    內部時效連結或離線單檔 HTML。
                  </p>
                </div>
                <button
                  type="button"
                  onClick={closeShareDialog}
                  aria-label="關閉分享視窗"
                  className="btn-ghost px-2 py-1 text-xs"
                >
                  ✕
                </button>
              </div>

              <div className="space-y-4 px-5 py-4 text-xs">
                {/* Path A: Internal Expiring Signed Share Link */}
                <section className="space-y-3 rounded-xl border border-td-border bg-[#F8FAFC] p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-xs font-bold text-td-blue-dark">
                      1. 內部時效分享連結
                    </h3>
                    <span className="rounded bg-td-blue-light px-2 py-0.5 font-mono text-[10px] font-semibold text-td-blue">
                      RBAC 權限控管
                    </span>
                  </div>

                  {activeSource.kind === 'local' ? (
                    <p className="leading-relaxed text-td-muted">
                      本機開啟未上傳伺服器；如需內部連結請先上傳至單據附件，或改用下方離線 HTML。
                    </p>
                  ) : (
                    <>
                      <p className="leading-relaxed text-td-muted">
                        需登入並具單據檢視權限，逾時失效。
                      </p>

                      <div className="flex flex-wrap items-center gap-3">
                        <div className="flex items-center gap-1.5">
                          <span className="font-medium text-td-blue-dark">連結效期：</span>
                          {SHARE_TTL_OPTIONS.map((opt) => (
                            <button
                              key={opt.hours}
                              type="button"
                              aria-pressed={shareTtlHours === opt.hours}
                              onClick={() => {
                                setShareTtlHours(opt.hours);
                                setShareGeneratedUrl(null);
                              }}
                              className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-td-blue/40 ${
                                shareTtlHours === opt.hours
                                  ? 'border-td-blue bg-td-blue-light font-semibold text-td-blue'
                                  : 'border-[#CBD5E1] bg-white text-td-blue-dark hover:border-td-blue'
                              }`}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>

                        <label className="inline-flex cursor-pointer items-center gap-1.5 text-td-blue-dark">
                          <input
                            type="checkbox"
                            checked={shareIncludeViewPreset}
                            onChange={(e) => {
                              setShareIncludeViewPreset(e.target.checked);
                              setShareGeneratedUrl(null);
                            }}
                            className="h-3.5 w-3.5 rounded border-slate-300 accent-td-blue"
                          />
                          <span>一併帶入目前投影與剖面切面設定</span>
                        </label>
                      </div>

                      {!shareGeneratedUrl ? (
                        <div>
                          <button
                            type="button"
                            disabled={shareBusy}
                            onClick={() => void handleGenerateShareLink()}
                            className="btn-primary py-1.5 text-xs disabled:opacity-50"
                          >
                            {shareBusy ? '正在簽發安全連結…' : '產生內部時效分享連結'}
                          </button>
                        </div>
                      ) : (
                        <div className="space-y-1.5">
                          <label
                            htmlFor={shareUrlInputId}
                            className="block font-medium text-td-blue-dark"
                          >
                            已簽發內部檢視網址
                            {shareExpiresAtIso
                              ? `（有效至 ${formatTaipeiDateTime(shareExpiresAtIso)}）`
                              : ''}
                          </label>
                          <div className="flex items-center gap-2">
                            <input
                              ref={shareUrlInputRef}
                              id={shareUrlInputId}
                              type="text"
                              readOnly
                              value={shareGeneratedUrl}
                              onFocus={(e) => e.currentTarget.select()}
                              className="min-w-0 flex-1 rounded-md border border-[#CBD5E1] bg-white px-2.5 py-1.5 font-mono text-xs text-td-blue-dark focus:border-td-blue focus:outline-none"
                            />
                            {/* Modern Web Guidance `copy-button`: min 24x24 target, icon swap, sibling role="status" with opacity */}
                            <span className="relative inline-flex items-center">
                              <button
                                type="button"
                                {...({
                                  command: '--copy',
                                  commandfor: shareUrlInputId,
                                } as Record<string, unknown>)}
                                data-copied={
                                  copyFeedbackState === 'copied' ? '' : undefined
                                }
                                data-failed={
                                  copyFeedbackState === 'failed' ? '' : undefined
                                }
                                onClick={() => void handleCopyShareUrl()}
                                className="btn-primary inline-flex min-h-[36px] min-w-[36px] items-center gap-1.5 px-3 py-1.5 text-xs"
                              >
                                {copyFeedbackState === 'copied' ? (
                                  <svg
                                    viewBox="0 0 16 16"
                                    fill="none"
                                    stroke="currentColor"
                                    strokeWidth={2}
                                    aria-hidden="true"
                                    className="h-3.5 w-3.5"
                                  >
                                    <path
                                      d="m3.5 8.5 3 3 6-6.5"
                                      strokeLinecap="round"
                                      strokeLinejoin="round"
                                    />
                                  </svg>
                                ) : (
                                  <svg
                                    viewBox="0 0 16 16"
                                    fill="none"
                                    stroke="currentColor"
                                    strokeWidth={1.7}
                                    aria-hidden="true"
                                    className="h-3.5 w-3.5"
                                  >
                                    <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
                                    <path
                                      d="M3.5 10.5h-1A1.5 1.5 0 0 1 1 9V2.5A1.5 1.5 0 0 1 2.5 1H9a1.5 1.5 0 0 1 1.5 1.5v1"
                                      strokeLinecap="round"
                                    />
                                  </svg>
                                )}
                                <span>
                                  {copyFeedbackState === 'copied'
                                    ? '已複製'
                                    : '複製連結'}
                                </span>
                              </button>
                              <span
                                role="status"
                                className={`pointer-events-none absolute -top-8 right-0 whitespace-nowrap rounded bg-slate-900 px-2 py-1 text-[11px] font-medium text-white shadow transition-opacity ${
                                  copyStatusText ? 'opacity-100' : 'opacity-0'
                                }`}
                              >
                                {copyStatusText}
                              </span>
                            </span>
                          </div>
                        </div>
                      )}
                    </>
                  )}
                </section>

                {/* Path B: Single-File Offline Standalone HTML Package */}
                <section className="space-y-2.5 rounded-xl border border-td-border bg-white p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-xs font-bold text-td-blue-dark">
                      2. 單檔離線互動 3D HTML 檢視包（外部廠商／離線會議）
                    </h3>
                    <span className="rounded bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-800">
                      零外部 CDN · 雙擊即開
                    </span>
                  </div>
                  <p className="leading-relaxed text-td-muted">
                    封裝可見零件（{visibleOccurrenceIds.size} 件）、量測（{measurements.length} 筆）與剖面為單一 <code className="rounded bg-slate-100 px-1 py-0.5 font-mono text-[11px]">.html</code>，免網路與帳號即可瀏覽。
                  </p>
                  <div>
                    <button
                      type="button"
                      disabled={exportingBusy || visibleOccurrenceIds.size === 0}
                      onClick={() => void handleQuickDownloadStandaloneHtml()}
                      className="btn-secondary py-1.5 text-xs disabled:opacity-50"
                    >
                      {exportingBusy
                        ? '正在封裝單檔離線 HTML…'
                        : '下載單檔離線互動 3D HTML (.html)'}
                    </button>
                  </div>
                </section>
              </div>

              <div className="flex items-center justify-end bg-[#F8FAFC] px-5 py-3">
                <button
                  type="button"
                  onClick={closeShareDialog}
                  className="btn-ghost text-xs"
                >
                  關閉
                </button>
              </div>
            </div>
          </dialog>
        </div>
      )}
    </div>
  );
}
