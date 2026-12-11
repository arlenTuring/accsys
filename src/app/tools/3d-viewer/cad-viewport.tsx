'use client';

import {
  useEffect,
  useImperativeHandle,
  useRef,
  type Ref,
} from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { Line2 } from 'three/examples/jsm/lines/Line2.js';
import { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import {
  cadPointToScenePoint,
  computeSectionClippingPlane,
  getMeasurePointColor,
  getMeasureSegmentColor,
  scenePointToCadPoint,
  snapHitPointToTriangleVertex,
} from '@/lib/cad-viewer/measure-and-section';
import type {
  CadMeasureSnapPoint,
  CadMeasurement,
  CadModel,
  CadSectionPlaneState,
  StandardViewId,
  UpAxis,
} from '@/lib/cad-viewer/types';

export type PendingMeasureHit = {
  point: [number, number, number];
  partName: string;
  snapped: boolean;
};

export type CadViewportHandle = {
  fitToView: (occurrenceIds?: string[]) => void;
  setStandardView: (view: StandardViewId) => void;
  focusMeasurement: (measurementId: string) => void;
  focusMeasurePoint: (pointId: string) => void;
  exportPngDataUrl: (background: 'white' | 'transparent') => string | null;
};

type CadViewportProps = {
  ref?: Ref<CadViewportHandle>;
  model: CadModel;
  upAxis: UpAxis;
  orthographic: boolean;
  showEdges: boolean;
  wireframe: boolean;
  showGrid: boolean;
  sectionPlane: CadSectionPlaneState;
  measureMode: boolean;
  activeAnchorPoint: CadMeasureSnapPoint | null;
  measurePoints: readonly CadMeasureSnapPoint[];
  measurements: readonly CadMeasurement[];
  nextPointIndex: number;
  nextPointColor: string;
  nextSegmentColor: string;
  visibleOccurrenceIds: ReadonlySet<string>;
  selectedOccurrenceIds: ReadonlySet<string>;
  onSelectOccurrence: (occurrenceId: string | null) => void;
  onMeasurePointClick: (hit: PendingMeasureHit) => void;
};

const ZERO_MAT4 = new THREE.Matrix4().makeScale(0, 0, 0);
const COLOR_WHITE = new THREE.Color(1, 1, 1);
const COLOR_SELECTED_TINT = new THREE.Color(1.22, 1.12, 0.78);
const CANVAS_BG_HEX = 0xf1f5f9;

type InstancedBatch = {
  prototypeId: string;
  mesh: THREE.InstancedMesh;
  material: THREE.MeshStandardMaterial;
  occurrenceIds: string[];
  worldMatrices: THREE.Matrix4[];
  overrideColors: (THREE.Color | null)[];
  edgeLines: THREE.LineSegments[];
};

type DisplayStateParams = {
  visibleOccurrenceIds: ReadonlySet<string>;
  selectedOccurrenceIds: ReadonlySet<string>;
  showEdges: boolean;
  wireframe: boolean;
  showGrid: boolean;
};

type MeasureVisualParams = {
  measureMode: boolean;
  activeAnchorPoint: CadMeasureSnapPoint | null;
  measurePoints: readonly CadMeasureSnapPoint[];
  measurements: readonly CadMeasurement[];
  nextPointIndex: number;
  nextPointColor: string;
  nextSegmentColor: string;
};

type CadThreeController = {
  setCallbacks: (cbs: {
    onSelect: (occurrenceId: string | null) => void;
    onMeasurePoint: (hit: PendingMeasureHit) => void;
  }) => void;
  rebuildModel: (model: CadModel, upAxis: UpAxis) => void;
  setOrthographic: (orthographic: boolean) => void;
  applyDisplayState: (params: DisplayStateParams) => void;
  applySectionPlane: (state: CadSectionPlaneState) => void;
  applyMeasurements: (params: MeasureVisualParams) => void;
  fitToView: (occurrenceIds?: string[]) => void;
  setStandardView: (view: StandardViewId) => void;
  focusMeasurement: (measurementId: string) => void;
  focusMeasurePoint: (pointId: string) => void;
  exportPngDataUrl: (background: 'white' | 'transparent') => string;
  dispose: () => void;
};

function computeUpRootMatrix(upAxis: UpAxis): THREE.Matrix4 {
  if (upAxis === 'Z') {
    return new THREE.Matrix4().makeRotationX(-Math.PI / 2);
  }
  return new THREE.Matrix4().identity();
}

function formatDistMm(val: number): string {
  if (!Number.isFinite(val)) return '0.00';
  return Math.abs(val) >= 100 ? val.toFixed(1) : val.toFixed(2);
}

function buildDimensionBadgeSprite(
  labelText: string,
  accentHex: string,
  opts?: { compact?: boolean },
): {
  sprite: THREE.Sprite;
  dispose: () => void;
} {
  const compact = Boolean(opts?.compact);
  const dpr = 2;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  const fontSize = compact ? 10.5 : 12;
  const font = `700 ${fontSize * dpr}px ui-monospace, SFMono-Regular, Menlo, monospace`;

  let textWidth = labelText.length * (compact ? 7 : 8) * dpr;
  if (ctx) {
    ctx.font = font;
    textWidth = Math.ceil(ctx.measureText(labelText).width);
  }

  const dotSpace = compact ? 0 : 12 * dpr;
  const padX = (compact ? 7 : 10) * dpr;
  const width = Math.max(
    textWidth + padX * 2 + dotSpace,
    (compact ? 30 : 62) * dpr,
  );
  const height = (compact ? 20 : 26) * dpr;
  canvas.width = width;
  canvas.height = height;

  const drawCtx = canvas.getContext('2d');
  if (drawCtx) {
    const r = (compact ? 5 : 6.5) * dpr;
    drawCtx.fillStyle = compact ? accentHex : 'rgba(15, 23, 42, 0.94)';
    drawCtx.beginPath();
    drawCtx.roundRect(1, 1, width - 2, height - 2, r);
    drawCtx.fill();

    drawCtx.lineWidth = (compact ? 1.5 : 2) * dpr;
    drawCtx.strokeStyle = compact ? '#FFFFFF' : accentHex;
    drawCtx.stroke();

    if (!compact) {
      drawCtx.fillStyle = accentHex;
      drawCtx.beginPath();
      drawCtx.arc(padX + 3 * dpr, height / 2, 3.4 * dpr, 0, Math.PI * 2);
      drawCtx.fill();
    }

    drawCtx.font = font;
    drawCtx.fillStyle = '#FFFFFF';
    drawCtx.textAlign = 'center';
    drawCtx.textBaseline = 'middle';
    const textCenterX = compact ? width / 2 : width / 2 + dotSpace * 0.42;
    drawCtx.fillText(labelText, textCenterX, height / 2 + 0.5 * dpr);
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;

  const material = new THREE.SpriteMaterial({
    map: texture,
    depthTest: false,
    depthWrite: false,
    sizeAttenuation: false,
    transparent: true,
  });

  const sprite = new THREE.Sprite(material);
  // Constant screen-space size regardless of zoom
  const aspect = width / height;
  const screenHeightScale = compact ? 0.03 : 0.041;
  sprite.scale.set(screenHeightScale * aspect, screenHeightScale, 1);
  sprite.renderOrder = compact ? 1003 : 1004;

  return {
    sprite,
    dispose: () => {
      material.dispose();
      texture.dispose();
    },
  };
}

function createMeasureHudOverlay(container: HTMLDivElement) {
  const root = document.createElement('div');
  root.className = 'pointer-events-none absolute inset-0 z-10 overflow-hidden';

  const svgNs = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNs, 'svg');
  svg.setAttribute('class', 'h-full w-full overflow-visible');

  const backingLine = document.createElementNS(svgNs, 'line');
  backingLine.setAttribute('stroke', 'rgba(255, 255, 255, 0.9)');
  backingLine.setAttribute('stroke-width', '5');
  backingLine.setAttribute('stroke-linecap', 'round');
  backingLine.style.display = 'none';

  const activeLine = document.createElementNS(svgNs, 'line');
  activeLine.setAttribute('stroke', '#2563EB');
  activeLine.setAttribute('stroke-width', '2.6');
  activeLine.setAttribute('stroke-linecap', 'round');
  activeLine.style.display = 'none';

  const anchorRing = document.createElementNS(svgNs, 'circle');
  anchorRing.setAttribute('r', '5.5');
  anchorRing.setAttribute('fill', 'none');
  anchorRing.setAttribute('stroke', '#FFFFFF');
  anchorRing.setAttribute('stroke-width', '2');
  anchorRing.style.display = 'none';

  const snapRing = document.createElementNS(svgNs, 'circle');
  snapRing.setAttribute('r', '7');
  snapRing.setAttribute('fill', 'rgba(255, 255, 255, 0.2)');
  snapRing.setAttribute('stroke', '#2563EB');
  snapRing.setAttribute('stroke-width', '2.5');
  snapRing.style.display = 'none';

  svg.append(backingLine, activeLine, anchorRing, snapRing);

  // Live preview distance badge on the rubber-band line while Shift-hovering a solid component
  const liveDistBadge = document.createElement('div');
  liveDistBadge.className =
    'absolute left-0 top-0 hidden -translate-x-1/2 -translate-y-1/2 whitespace-nowrap rounded-md border-2 bg-slate-900/95 px-2 py-0.5 font-mono text-[11px] font-bold tabular-nums text-white shadow-md';

  // Shift-to-Snap Cursor Icon + Part Pill attached directly to mouse cursor
  const snapCursor = document.createElement('div');
  snapCursor.className = 'absolute left-0 top-0 hidden will-change-transform';
  snapCursor.innerHTML = `
    <div class="relative">
      <div data-snap-reticle class="flex h-7 w-7 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 bg-white/90 shadow-md">
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="h-4 w-4">
          <path d="M6 3v5a4 4 0 0 0 8 0V3" />
          <path d="M4.5 3h3M12.5 3h3" />
          <circle cx="10" cy="15.5" r="1.6" fill="currentColor" stroke="none" />
        </svg>
      </div>
      <div data-snap-pill class="absolute left-3.5 top-2.5 flex items-center gap-1.5 whitespace-nowrap rounded-md border bg-slate-900/95 px-2 py-1 text-[11px] font-semibold text-white shadow-lg">
        <span data-snap-dot class="h-2 w-2 shrink-0 rounded-full"></span>
        <span data-snap-text></span>
      </div>
    </div>
  `;

  root.append(svg, liveDistBadge, snapCursor);
  container.appendChild(root);

  const reticleEl = snapCursor.querySelector('[data-snap-reticle]') as HTMLDivElement;
  const pillEl = snapCursor.querySelector('[data-snap-pill]') as HTMLDivElement;
  const dotEl = snapCursor.querySelector('[data-snap-dot]') as HTMLSpanElement;
  const textEl = snapCursor.querySelector('[data-snap-text]') as HTMLSpanElement;

  return {
    root,
    backingLine,
    activeLine,
    anchorRing,
    snapRing,
    liveDistBadge,
    snapCursor,
    reticleEl,
    pillEl,
    dotEl,
    textEl,
  };
}

function createCadThreeController(container: HTMLDivElement): CadThreeController {
  const width = Math.max(container.clientWidth, 1);
  const height = Math.max(container.clientHeight, 1);
  const initialAspect = width / height;

  const renderer = new THREE.WebGLRenderer({
    antialias: true,
    alpha: true,
    powerPreference: 'high-performance',
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(width, height);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.localClippingEnabled = true;
  renderer.setClearColor(CANVAS_BG_HEX, 1);

  renderer.domElement.className = 'block h-full w-full outline-none';
  renderer.domElement.setAttribute(
    'aria-label',
    '3D 模型互動檢視畫布（拖曳旋轉、右鍵或雙指平移、滾輪縮放）',
  );
  renderer.domElement.setAttribute('role', 'img');
  container.innerHTML = '';
  container.appendChild(renderer.domElement);
  const hud = createMeasureHudOverlay(container);

  const scene = new THREE.Scene();

  const hemi = new THREE.HemisphereLight(0xffffff, 0xcbd5e1, 1.15);
  hemi.position.set(0, 1, 0);
  scene.add(hemi);

  const keyLight = new THREE.DirectionalLight(0xffffff, 1.15);
  keyLight.position.set(1.6, 2.4, 1.8);
  scene.add(keyLight);

  const fillLight = new THREE.DirectionalLight(0xe2e8f0, 0.72);
  fillLight.position.set(-1.8, 0.9, -1.4);
  scene.add(fillLight);

  const bottomRim = new THREE.DirectionalLight(0xdbeafe, 0.38);
  bottomRim.position.set(0.4, -1.8, 1.1);
  scene.add(bottomRim);

  const rootGroup = new THREE.Group();
  scene.add(rootGroup);

  const gridGroup = new THREE.Group();
  scene.add(gridGroup);

  const sectionHelperGroup = new THREE.Group();
  scene.add(sectionHelperGroup);

  const measureGroup = new THREE.Group();
  scene.add(measureGroup);

  const selectionBox = new THREE.Box3();
  const selectionBoxHelper = new THREE.Box3Helper(
    selectionBox,
    new THREE.Color(0x155eef),
  );
  selectionBoxHelper.visible = false;
  scene.add(selectionBoxHelper);

  const perspCamera = new THREE.PerspectiveCamera(40, initialAspect, 0.1, 1_000_000);
  perspCamera.position.set(300, 220, 300);

  let orthoFrustumHeight = 400;
  const orthoCamera = new THREE.OrthographicCamera(
    (-orthoFrustumHeight * initialAspect) / 2,
    (orthoFrustumHeight * initialAspect) / 2,
    orthoFrustumHeight / 2,
    -orthoFrustumHeight / 2,
    -1_000_000,
    1_000_000,
  );
  orthoCamera.position.copy(perspCamera.position);

  let activeCamera: THREE.PerspectiveCamera | THREE.OrthographicCamera = perspCamera;

  const controls = new OrbitControls<THREE.PerspectiveCamera | THREE.OrthographicCamera>(
    perspCamera,
    renderer.domElement,
  );
  controls.enableDamping = true;
  controls.dampingFactor = 0.1;
  controls.screenSpacePanning = true;
  controls.rotateSpeed = 0.85;
  controls.zoomSpeed = 1.05;

  let currentModel: CadModel | null = null;
  let currentUpAxis: UpAxis = 'Z';
  let currentFramedKey = '';
  let userCameraTouched = false;
  let batches: InstancedBatch[] = [];

  type SegmentVisualEntry = {
    haloLineMat: LineMaterial;
    segLineMat: LineMaterial;
    baseColor: THREE.Color;
    badgeSprite: THREE.Sprite;
    baseBadgeScale: THREE.Vector3;
    p1Label?: string;
    p2Label?: string;
  };

  type PointVisualEntry = {
    haloMesh: THREE.Mesh;
    ptMesh: THREE.Mesh;
    ptMat: THREE.MeshBasicMaterial;
    baseColor: THREE.Color;
    badgeSprite: THREE.Sprite;
    baseBadgeScale: THREE.Vector3;
  };

  type CameraTweenState = {
    startTimeMs: number;
    durationMs: number;
    startPos: THREE.Vector3;
    endPos: THREE.Vector3;
    startTarget: THREE.Vector3;
    endTarget: THREE.Vector3;
    startOrthoZoom: number;
    endOrthoZoom: number;
  };

  type FlashHighlightState = {
    kind: 'segment' | 'point';
    id: string;
    startTimeMs: number;
    durationMs: number;
  };

  let cameraTween: CameraTweenState | null = null;
  let flashState: FlashHighlightState | null = null;
  const segmentVisualMap = new Map<string, SegmentVisualEntry>();
  const pointVisualMap = new Map<string, PointVisualEntry>();
  const pointLabelVisualMap = new Map<string, PointVisualEntry>();

  const resetActiveFlashVisuals = () => {
    for (const seg of segmentVisualMap.values()) {
      seg.haloLineMat.linewidth = 5.2;
      seg.haloLineMat.color.setHex(0xffffff);
      seg.haloLineMat.opacity = 0.85;
      seg.segLineMat.linewidth = 3.2;
      seg.segLineMat.color.copy(seg.baseColor);
      seg.badgeSprite.scale.copy(seg.baseBadgeScale);
    }
    for (const pt of pointVisualMap.values()) {
      pt.haloMesh.scale.setScalar(1);
      pt.ptMesh.scale.setScalar(1);
      pt.ptMat.color.copy(pt.baseColor);
      pt.badgeSprite.scale.copy(pt.baseBadgeScale);
    }
  };

  const handleControlsStart = () => {
    userCameraTouched = true;
    cameraTween = null;
  };
  controls.addEventListener('start', handleControlsStart);
  let currentEdgeMaterial: THREE.LineBasicMaterial | null = null;
  const occurrenceBoxMap = new Map<string, THREE.Box3>();
  const occurrenceLookup = new Map<string, CadModel['occurrences'][number]>();

  let disposables: { dispose: () => void }[] = [];
  let sectionDisposables: { dispose: () => void }[] = [];
  let measureDisposables: { dispose: () => void }[] = [];
  let activeLineMaterials: LineMaterial[] = [];

  const activeClipPlane = new THREE.Plane(new THREE.Vector3(-1, 0, 0), 0);
  let latestSectionState: CadSectionPlaneState = {
    enabled: false,
    axis: 'X',
    percent: 50,
    inverted: false,
    showPlaneHelper: true,
  };
  let latestMeasureParams: MeasureVisualParams = {
    measureMode: false,
    activeAnchorPoint: null,
    measurePoints: [],
    measurements: [],
    nextPointIndex: 1,
    nextPointColor: getMeasurePointColor(0),
    nextSegmentColor: getMeasureSegmentColor(0),
  };

  let latestVisibleIds: ReadonlySet<string> = new Set();
  let latestDisplayState: DisplayStateParams | null = null;
  let onSelectCallback: (occurrenceId: string | null) => void = () => {};
  let onMeasurePointCallback: (hit: PendingMeasureHit) => void = () => {};

  let animFrameId = 0;
  let needsRender = true;
  const sceneSphereCenter = new THREE.Vector3(0, 0, 0);
  let sceneSphereRadius = 100;

  const tightenPerspectiveClipPlanes = () => {
    const camDistToCenter = perspCamera.position.distanceTo(sceneSphereCenter);
    const camDistToTarget = perspCamera.position.distanceTo(controls.target);
    const r = Math.max(sceneSphereRadius, 1e-4);
    // Tightly bracket the scene bounding sphere while allowing ultra-close inspection of sub-millimeter details
    const minNearFloor = Math.max(r * 1e-5, 1e-5);
    const idealFar = Math.max(
      camDistToCenter + r * 2.8,
      camDistToTarget * 8,
      r * 4,
    );
    // Keep far/near ratio within ~50,000 for crisp 24-bit depth buffer precision (eliminates Z-fighting)
    const idealNear = Math.max(
      Math.min(
        Math.max(camDistToCenter - r * 1.35, minNearFloor),
        camDistToTarget * 0.15,
      ),
      idealFar / 65_000,
      minNearFloor,
    );
    if (
      Math.abs(perspCamera.near - idealNear) / Math.max(perspCamera.near, 1e-6) > 0.08 ||
      Math.abs(perspCamera.far - idealFar) / Math.max(perspCamera.far, 1e-3) > 0.08
    ) {
      perspCamera.near = idealNear;
      perspCamera.far = idealFar;
      perspCamera.updateProjectionMatrix();
    }
  };

  const requestRender = () => {
    needsRender = true;
  };

  controls.addEventListener('change', requestRender);

  const handleContextLost = (ev: Event) => {
    ev.preventDefault();
  };

  const handleContextRestored = () => {
    if (currentModel) {
      rebuildModel(currentModel, currentUpAxis);
    } else {
      requestRender();
    }
  };

  renderer.domElement.addEventListener('webglcontextlost', handleContextLost, false);
  renderer.domElement.addEventListener('webglcontextrestored', handleContextRestored, false);

  // Pointer selection, Shift-to-Snap tangible mesh raycasting & live rubber-band projection
  let pointerDownPos: { x: number; y: number } | null = null;
  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const projTmpVec = new THREE.Vector3();

  let isShiftPressed = false;
  let hoverHit: PendingMeasureHit | null = null;
  let invalidClickFlashUntil = 0;
  const cursorState = {
    inside: false,
    clientX: 0,
    clientY: 0,
    localX: 0,
    localY: 0,
  };

  const syncOrbitLockAndCursor = () => {
    const snapActive = latestMeasureParams.measureMode && isShiftPressed;
    controls.enableRotate = !snapActive;
    controls.enablePan = !snapActive;
    if (!latestMeasureParams.measureMode) {
      renderer.domElement.style.cursor = '';
    } else if (snapActive && cursorState.inside) {
      renderer.domElement.style.cursor = 'crosshair';
    } else {
      renderer.domElement.style.cursor = 'grab';
    }
  };

  /**
   * Projects a CAD-space 3D coordinate (mm) to 2D canvas pixel coordinates,
   * safely clamping camera-space near-plane depth so off-screen/behind-camera anchors never invert.
   */
  const projectCadPointToScreen = (
    cadPt: [number, number, number],
  ): { x: number; y: number } | null => {
    const w = container.clientWidth;
    const h = container.clientHeight;
    if (w <= 0 || h <= 0) return null;

    const sp = cadPointToScenePoint(cadPt, currentUpAxis);
    activeCamera.updateMatrixWorld();
    projTmpVec.set(sp[0], sp[1], sp[2]).applyMatrix4(activeCamera.matrixWorldInverse);
    if (activeCamera === perspCamera && projTmpVec.z > -perspCamera.near - 1e-4) {
      projTmpVec.z = -perspCamera.near - 1e-4;
    }
    projTmpVec.applyMatrix4(activeCamera.projectionMatrix);

    return {
      x: (projTmpVec.x * 0.5 + 0.5) * w,
      y: (-projTmpVec.y * 0.5 + 0.5) * h,
    };
  };

  /**
   * Strictly raycasts against visible, unclipped tangible 3D component meshes (`batches`).
   * Ignores datum grids, bounding boxes, section helper planes, measurement lines, and empty background.
   */
  const raycastTangibleMeshAt = (
    clientX: number,
    clientY: number,
  ): PendingMeasureHit | null => {
    if (!currentModel || batches.length === 0) return null;
    const rect = renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;

    ndc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    ndc.y = -((clientY - rect.top) / rect.height) * 2 + 1;

    raycaster.setFromCamera(ndc, activeCamera);
    const meshes = batches.map((b) => b.mesh);
    const hits = raycaster.intersectObjects(meshes, false);

    for (const hit of hits) {
      if (hit.instanceId === undefined) continue;
      if (
        latestSectionState.enabled &&
        activeClipPlane.distanceToPoint(hit.point) < -1e-3
      ) {
        continue;
      }

      const batch = batches.find((b) => b.mesh === hit.object);
      if (!batch) continue;
      const occId = batch.occurrenceIds[hit.instanceId];
      if (!occId || !latestVisibleIds.has(occId)) continue;

      const occ = occurrenceLookup.get(occId);
      const proto = occ ? currentModel.prototypes[occ.prototypeId] : undefined;
      const rawCadPoint = scenePointToCadPoint(
        [hit.point.x, hit.point.y, hit.point.z],
        currentUpAxis,
      );
      if (occ && proto) {
        // Screen-adaptive ~10px vertex magnetic snap radius so snapping works equally well zoomed out or zoomed in 100x
        const worldPerPx =
          activeCamera === perspCamera
            ? (2 *
                Math.max(hit.distance, 1e-3) *
                Math.tan(THREE.MathUtils.degToRad(perspCamera.fov) * 0.5)) /
              Math.max(rect.height, 1)
            : orthoFrustumHeight /
              Math.max(orthoCamera.zoom, 0.01) /
              Math.max(rect.height, 1);
        const snapRadiusMm = Math.max(worldPerPx * 10, 1e-4);
        const snapped = snapHitPointToTriangleVertex(
          rawCadPoint,
          proto,
          occ.worldMatrix,
          hit.faceIndex,
          snapRadiusMm,
        );
        return {
          point: snapped.point,
          partName: occ.name,
          snapped: snapped.snappedToVertex,
        };
      }
      return {
        point: rawCadPoint,
        partName: occ?.name ?? '元件',
        snapped: false,
      };
    }

    return null;
  };

  const updateMeasureHudOverlay = (performRaycast: boolean) => {
    const {
      measureMode,
      activeAnchorPoint,
      nextPointIndex,
      nextPointColor,
      nextSegmentColor,
    } = latestMeasureParams;

    if (!measureMode || !currentModel) {
      hud.backingLine.style.display = 'none';
      hud.activeLine.style.display = 'none';
      hud.anchorRing.style.display = 'none';
      hud.snapRing.style.display = 'none';
      hud.liveDistBadge.style.display = 'none';
      hud.snapCursor.style.display = 'none';
      return;
    }

    if (performRaycast && isShiftPressed && cursorState.inside) {
      hoverHit = raycastTangibleMeshAt(cursorState.clientX, cursorState.clientY);
    } else if (!isShiftPressed || !cursorState.inside) {
      hoverHit = null;
    }

    const snappedScreen =
      isShiftPressed && hoverHit ? projectCadPointToScreen(hoverHit.point) : null;
    const targetX = snappedScreen ? snappedScreen.x : cursorState.localX;
    const targetY = snappedScreen ? snappedScreen.y : cursorState.localY;

    // 1. Live rubber-band line from last placed point (`activeAnchorPoint`) following the mouse cursor
    const anchorScreen = activeAnchorPoint
      ? projectCadPointToScreen(activeAnchorPoint.point)
      : null;

    if (anchorScreen && cursorState.inside) {
      const x1 = String(anchorScreen.x);
      const y1 = String(anchorScreen.y);
      const x2 = String(targetX);
      const y2 = String(targetY);

      hud.backingLine.setAttribute('x1', x1);
      hud.backingLine.setAttribute('y1', y1);
      hud.backingLine.setAttribute('x2', x2);
      hud.backingLine.setAttribute('y2', y2);
      hud.backingLine.style.display = '';

      hud.activeLine.setAttribute('x1', x1);
      hud.activeLine.setAttribute('y1', y1);
      hud.activeLine.setAttribute('x2', x2);
      hud.activeLine.setAttribute('y2', y2);
      hud.activeLine.setAttribute('stroke', nextSegmentColor);
      if (isShiftPressed && hoverHit) {
        hud.activeLine.removeAttribute('stroke-dasharray');
      } else {
        hud.activeLine.setAttribute('stroke-dasharray', '7 5');
      }
      hud.activeLine.style.display = '';

      hud.anchorRing.setAttribute('cx', x1);
      hud.anchorRing.setAttribute('cy', y1);
      hud.anchorRing.setAttribute('stroke', activeAnchorPoint?.color || nextPointColor);
      hud.anchorRing.style.display = '';

      if (isShiftPressed && hoverHit) {
        const distMm = Math.hypot(
          hoverHit.point[0] - activeAnchorPoint!.point[0],
          hoverHit.point[1] - activeAnchorPoint!.point[1],
          hoverHit.point[2] - activeAnchorPoint!.point[2],
        );
        hud.liveDistBadge.textContent = `${formatDistMm(distMm)} mm`;
        hud.liveDistBadge.style.borderColor = nextSegmentColor;
        hud.liveDistBadge.style.left = `${(anchorScreen.x + targetX) * 0.5}px`;
        hud.liveDistBadge.style.top = `${(anchorScreen.y + targetY) * 0.5}px`;
        hud.liveDistBadge.style.display = 'block';
      } else {
        hud.liveDistBadge.style.display = 'none';
      }
    } else {
      hud.backingLine.style.display = 'none';
      hud.activeLine.style.display = 'none';
      hud.anchorRing.style.display = 'none';
      hud.liveDistBadge.style.display = 'none';
    }

    // 2. Shift-to-Snap Floating Magnet Cursor Icon (`按下 shift 時在滑鼠上顯示沾黏 icon`)
    if (isShiftPressed && cursorState.inside) {
      hud.snapCursor.style.display = 'block';
      hud.snapCursor.style.transform = `translate3d(${targetX}px, ${targetY}px, 0)`;

      if (hoverHit) {
        hud.reticleEl.style.borderColor = nextPointColor;
        hud.reticleEl.style.color = nextPointColor;
        hud.pillEl.style.borderColor = nextPointColor;
        hud.dotEl.style.backgroundColor = nextPointColor;
        const shortPart =
          hoverHit.partName.length > 22
            ? `${hoverHit.partName.slice(0, 21)}…`
            : hoverHit.partName;
        hud.textEl.textContent = `沾黏 P${nextPointIndex} · ${shortPart}${
          hoverHit.snapped ? ' (頂點)' : ''
        }`;

        hud.snapRing.setAttribute('cx', String(targetX));
        hud.snapRing.setAttribute('cy', String(targetY));
        hud.snapRing.setAttribute('stroke', nextPointColor);
        hud.snapRing.style.display = '';
      } else {
        const flashing = performance.now() < invalidClickFlashUntil;
        const warnHex = flashing ? '#EF4444' : '#F59E0B';
        hud.reticleEl.style.borderColor = warnHex;
        hud.reticleEl.style.color = warnHex;
        hud.pillEl.style.borderColor = warnHex;
        hud.dotEl.style.backgroundColor = warnHex;
        hud.textEl.textContent = flashing
          ? '無法沾黏空白處 · 請點擊實體元件'
          : '請移至有形元件表面沾黏';
        hud.snapRing.style.display = 'none';
      }
    } else {
      hud.snapCursor.style.display = 'none';
      hud.snapRing.style.display = 'none';
    }
  };

  const tick = () => {
    animFrameId = window.requestAnimationFrame(tick);
    const now = performance.now();

    if (cameraTween) {
      const elapsed = now - cameraTween.startTimeMs;
      const u = Math.min(Math.max(elapsed / cameraTween.durationMs, 0), 1);
      const ease = 1 - Math.pow(1 - u, 3);

      controls.target.lerpVectors(
        cameraTween.startTarget,
        cameraTween.endTarget,
        ease,
      );
      activeCamera.position.lerpVectors(
        cameraTween.startPos,
        cameraTween.endPos,
        ease,
      );
      if (activeCamera === orthoCamera) {
        orthoCamera.zoom =
          cameraTween.startOrthoZoom +
          (cameraTween.endOrthoZoom - cameraTween.startOrthoZoom) * ease;
        orthoCamera.updateProjectionMatrix();
      }
      if (u >= 1) {
        cameraTween = null;
      }
      needsRender = true;
    }

    if (flashState) {
      const elapsed = now - flashState.startTimeMs;
      const t = elapsed / flashState.durationMs;
      if (t >= 1) {
        resetActiveFlashVisuals();
        flashState = null;
        needsRender = true;
      } else {
        resetActiveFlashVisuals();
        // 3 vivid bright flashes within 1.0 second
        const wave = 0.5 - 0.5 * Math.cos(t * Math.PI * 6);
        if (flashState.kind === 'segment') {
          const seg = segmentVisualMap.get(flashState.id);
          if (seg) {
            seg.haloLineMat.linewidth = 5.2 + wave * 11;
            seg.haloLineMat.color.setHex(wave > 0.35 ? 0xfef08a : 0xffffff);
            seg.haloLineMat.opacity = 0.88 + wave * 0.12;
            seg.segLineMat.linewidth = 3.2 + wave * 4.6;
            seg.segLineMat.color
              .copy(seg.baseColor)
              .lerp(COLOR_WHITE, wave * 0.72);
            seg.badgeSprite.scale
              .copy(seg.baseBadgeScale)
              .multiplyScalar(1 + wave * 0.24);

            for (const lbl of [seg.p1Label, seg.p2Label]) {
              const pt = lbl ? pointLabelVisualMap.get(lbl) : undefined;
              if (pt) {
                pt.haloMesh.scale.setScalar(1 + wave * 0.85);
                pt.ptMesh.scale.setScalar(1 + wave * 0.45);
                pt.ptMat.color
                  .copy(pt.baseColor)
                  .lerp(COLOR_WHITE, wave * 0.55);
              }
            }
          }
        } else {
          const pt = pointVisualMap.get(flashState.id);
          if (pt) {
            pt.haloMesh.scale.setScalar(1 + wave * 1.1);
            pt.ptMesh.scale.setScalar(1 + wave * 0.55);
            pt.ptMat.color.copy(pt.baseColor).lerp(COLOR_WHITE, wave * 0.65);
            pt.badgeSprite.scale
              .copy(pt.baseBadgeScale)
              .multiplyScalar(1 + wave * 0.26);
          }
        }
        needsRender = true;
      }
    }

    const updated = controls.update();
    if (updated || needsRender) {
      needsRender = false;
      if (activeCamera === perspCamera) {
        tightenPerspectiveClipPlanes();
      }
      renderer.render(scene, activeCamera);
      if (latestMeasureParams.measureMode) {
        updateMeasureHudOverlay(false);
      }
    }
  };
  animFrameId = window.requestAnimationFrame(tick);

  const handleKeyDown = (ev: KeyboardEvent) => {
    if (ev.key === 'Shift' && !isShiftPressed) {
      isShiftPressed = true;
      syncOrbitLockAndCursor();
      updateMeasureHudOverlay(true);
    }
  };

  const handleKeyUp = (ev: KeyboardEvent) => {
    if (ev.key === 'Shift' && isShiftPressed) {
      isShiftPressed = false;
      hoverHit = null;
      syncOrbitLockAndCursor();
      updateMeasureHudOverlay(false);
    }
  };

  const handleWindowBlur = () => {
    if (isShiftPressed) {
      isShiftPressed = false;
      hoverHit = null;
      syncOrbitLockAndCursor();
      updateMeasureHudOverlay(false);
    }
  };

  const updateCursorFromPointer = (ev: PointerEvent, inside: boolean) => {
    const rect = container.getBoundingClientRect();
    cursorState.inside = inside;
    cursorState.clientX = ev.clientX;
    cursorState.clientY = ev.clientY;
    cursorState.localX = ev.clientX - rect.left;
    cursorState.localY = ev.clientY - rect.top;
    if (isShiftPressed !== ev.shiftKey) {
      isShiftPressed = ev.shiftKey;
      syncOrbitLockAndCursor();
    }
  };

  const handlePointerEnter = (ev: PointerEvent) => {
    updateCursorFromPointer(ev, true);
    if (latestMeasureParams.measureMode) {
      syncOrbitLockAndCursor();
      updateMeasureHudOverlay(true);
    }
  };

  const handlePointerMove = (ev: PointerEvent) => {
    updateCursorFromPointer(ev, true);
    if (latestMeasureParams.measureMode) {
      updateMeasureHudOverlay(isShiftPressed);
    }
  };

  const handlePointerLeave = (ev: PointerEvent) => {
    updateCursorFromPointer(ev, false);
    hoverHit = null;
    if (latestMeasureParams.measureMode) {
      updateMeasureHudOverlay(false);
    }
  };

  const handlePointerDown = (ev: PointerEvent) => {
    updateCursorFromPointer(ev, true);

    if (latestMeasureParams.measureMode) {
      // Shift + Left Mouse Click => snap strictly onto a tangible 3D component
      if (ev.button === 0 && ev.shiftKey) {
        ev.preventDefault();
        ev.stopPropagation();
        const hit = raycastTangibleMeshAt(ev.clientX, ev.clientY);
        pointerDownPos = null;
        if (hit) {
          onMeasurePointCallback(hit);
        } else {
          invalidClickFlashUntil = performance.now() + 1100;
          updateMeasureHudOverlay(false);
        }
        return;
      }
      // Without Shift in measure mode: allow OrbitControls drag rotation/pan freely without placing points
      pointerDownPos = null;
      return;
    }

    if (ev.button !== 0) return;
    pointerDownPos = { x: ev.clientX, y: ev.clientY };
  };

  const handlePointerUp = (ev: PointerEvent) => {
    if (latestMeasureParams.measureMode) {
      pointerDownPos = null;
      return;
    }
    if (ev.button !== 0 || !pointerDownPos) return;
    const dist = Math.hypot(
      ev.clientX - pointerDownPos.x,
      ev.clientY - pointerDownPos.y,
    );
    pointerDownPos = null;
    if (dist > 5) return;

    const rect = renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    ndc.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
    ndc.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;

    raycaster.setFromCamera(ndc, activeCamera);
    const meshes = batches.map((b) => b.mesh);
    const hits = raycaster.intersectObjects(meshes, false);

    for (const hit of hits) {
      if (hit.instanceId === undefined) continue;
      if (
        latestSectionState.enabled &&
        activeClipPlane.distanceToPoint(hit.point) < -1e-3
      ) {
        continue;
      }

      const batch = batches.find((b) => b.mesh === hit.object);
      if (!batch) continue;
      const occId = batch.occurrenceIds[hit.instanceId];
      if (!occId || !latestVisibleIds.has(occId)) continue;

      onSelectCallback(occId);
      return;
    }

    onSelectCallback(null);
  };

  window.addEventListener('keydown', handleKeyDown);
  window.addEventListener('keyup', handleKeyUp);
  window.addEventListener('blur', handleWindowBlur);
  renderer.domElement.addEventListener('pointerenter', handlePointerEnter);
  renderer.domElement.addEventListener('pointermove', handlePointerMove);
  renderer.domElement.addEventListener('pointerleave', handlePointerLeave);
  renderer.domElement.addEventListener('pointerdown', handlePointerDown, true);
  renderer.domElement.addEventListener('pointerup', handlePointerUp);

  const resizeObserver = new ResizeObserver(() => {
    const w = Math.max(container.clientWidth, 1);
    const h = Math.max(container.clientHeight, 1);
    const asp = w / h;

    renderer.setSize(w, h);
    perspCamera.aspect = asp;
    perspCamera.updateProjectionMatrix();

    orthoCamera.left = (-orthoFrustumHeight * asp) / 2;
    orthoCamera.right = (orthoFrustumHeight * asp) / 2;
    orthoCamera.top = orthoFrustumHeight / 2;
    orthoCamera.bottom = -orthoFrustumHeight / 2;
    orthoCamera.updateProjectionMatrix();
    for (const lm of activeLineMaterials) {
      lm.resolution.set(w, h);
    }
    requestRender();
  });
  resizeObserver.observe(container);

  const computeSceneBox = (targetOccIds?: Iterable<string>): THREE.Box3 => {
    const out = new THREE.Box3();
    const filterSet = targetOccIds ? new Set(targetOccIds) : latestVisibleIds;
    for (const [occId, localCadBox] of occurrenceBoxMap.entries()) {
      if (!filterSet.has(occId)) continue;
      out.union(localCadBox.clone().applyMatrix4(rootGroup.matrix));
    }
    if (out.isEmpty()) {
      for (const localCadBox of occurrenceBoxMap.values()) {
        out.union(localCadBox.clone().applyMatrix4(rootGroup.matrix));
      }
    }
    if (out.isEmpty()) {
      out.set(new THREE.Vector3(-50, -50, -50), new THREE.Vector3(50, 50, 50));
    }
    return out;
  };

  const frameBoxAlongDirection = (
    box: THREE.Box3,
    dirVec: THREE.Vector3,
    upVec?: THREE.Vector3,
  ) => {
    const center = new THREE.Vector3();
    const size = new THREE.Vector3();
    box.getCenter(center);
    box.getSize(size);
    const radius = Math.max(size.length() * 0.5, 1e-4);

    const aspect =
      container.clientHeight > 0
        ? Math.max(container.clientWidth, 1) / container.clientHeight
        : 1.4;

    const fovRad = THREE.MathUtils.degToRad(perspCamera.fov);
    const fitHeightDist = radius / Math.sin(fovRad / 2);
    const fitWidthDist = fitHeightDist / Math.max(aspect, 0.45);
    const distance = Math.max(fitHeightDist, fitWidthDist) * 1.16;

    const dir = dirVec.clone().normalize();
    const camPos = center.clone().addScaledVector(dir, distance);

    perspCamera.near = Math.max(radius * 0.001, 1e-5);
    perspCamera.far = Math.max(distance * 30, radius * 80);
    perspCamera.position.copy(camPos);
    if (upVec) perspCamera.up.copy(upVec);
    perspCamera.updateProjectionMatrix();

    orthoFrustumHeight = radius * 2.4;
    orthoCamera.left = (-orthoFrustumHeight * aspect) / 2;
    orthoCamera.right = (orthoFrustumHeight * aspect) / 2;
    orthoCamera.top = orthoFrustumHeight / 2;
    orthoCamera.bottom = -orthoFrustumHeight / 2;
    const orthoDepth = Math.max(distance * 20, radius * 50, 10);
    orthoCamera.near = -orthoDepth;
    orthoCamera.far = orthoDepth;
    orthoCamera.position.copy(camPos);
    orthoCamera.zoom = 1;
    if (upVec) orthoCamera.up.copy(upVec);
    orthoCamera.updateProjectionMatrix();

    controls.minDistance = Math.max(radius * 0.001, 1e-5);
    controls.maxDistance = Math.max(radius * 120, distance * 40);
    controls.target.copy(center);
    controls.update();
    requestRender();
  };

  const applySectionPlane = (state: CadSectionPlaneState) => {
    latestSectionState = state;
    sectionHelperGroup.clear();
    for (const d of sectionDisposables) d.dispose();
    sectionDisposables = [];

    if (!currentModel || !state.enabled) {
      for (const batch of batches) {
        batch.material.clippingPlanes = null;
        batch.material.needsUpdate = true;
      }
      if (currentEdgeMaterial) {
        currentEdgeMaterial.clippingPlanes = null;
        currentEdgeMaterial.needsUpdate = true;
      }
      requestRender();
      return;
    }

    const computed = computeSectionClippingPlane(
      currentModel.bounds,
      state,
      currentUpAxis,
    );
    activeClipPlane.set(
      new THREE.Vector3(
        computed.sceneNormal[0],
        computed.sceneNormal[1],
        computed.sceneNormal[2],
      ).normalize(),
      computed.sceneConstant,
    );

    const planes = [activeClipPlane];
    for (const batch of batches) {
      batch.material.clippingPlanes = planes;
      batch.material.needsUpdate = true;
    }
    if (currentEdgeMaterial) {
      currentEdgeMaterial.clippingPlanes = planes;
      currentEdgeMaterial.needsUpdate = true;
    }

    if (state.showPlaneHelper) {
      const span = computed.helperSpanMm;
      const planeGeom = new THREE.PlaneGeometry(span, span);
      const planeMat = new THREE.MeshBasicMaterial({
        color: 0x155eef,
        transparent: true,
        opacity: 0.08,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const planeMesh = new THREE.Mesh(planeGeom, planeMat);

      const half = span * 0.5;
      const borderPts = new Float32Array([
        -half, -half, 0,  half, -half, 0,
         half, -half, 0,  half,  half, 0,
         half,  half, 0, -half,  half, 0,
        -half,  half, 0, -half, -half, 0,
      ]);
      const borderGeom = new THREE.BufferGeometry();
      borderGeom.setAttribute('position', new THREE.BufferAttribute(borderPts, 3));
      const borderMat = new THREE.LineBasicMaterial({
        color: 0x155eef,
        transparent: true,
        opacity: 0.65,
      });
      const borderLine = new THREE.LineSegments(borderGeom, borderMat);

      const holder = new THREE.Group();
      holder.position.set(
        computed.scenePoint[0],
        computed.scenePoint[1],
        computed.scenePoint[2],
      );
      const targetQuat = new THREE.Quaternion().setFromUnitVectors(
        new THREE.Vector3(0, 0, 1),
        activeClipPlane.normal,
      );
      holder.quaternion.copy(targetQuat);
      holder.add(planeMesh);
      holder.add(borderLine);
      sectionHelperGroup.add(holder);

      sectionDisposables.push(planeGeom, planeMat, borderGeom, borderMat);
    }

    requestRender();
  };

  const applyMeasurements = (params: MeasureVisualParams) => {
    latestMeasureParams = params;
    syncOrbitLockAndCursor();

    measureGroup.clear();
    for (const d of measureDisposables) d.dispose();
    measureDisposables = [];
    activeLineMaterials = [];
    segmentVisualMap.clear();
    pointVisualMap.clear();
    pointLabelVisualMap.clear();

    if (!currentModel) {
      updateMeasureHudOverlay(false);
      requestRender();
      return;
    }

    const diag = Math.max(currentModel.bounds.diagonal, 1e-4);
    const markerRadius =
      diag < 2
        ? diag * 0.011
        : Math.max(0.35, Math.min(diag * 0.0075, Math.max(4.2, diag * 0.0028)));
    const vpW = Math.max(container.clientWidth, 1);
    const vpH = Math.max(container.clientHeight, 1);

    const hasPoints = params.measurePoints.length > 0;
    const hasSegments = params.measurements.length > 0;

    if (hasPoints || hasSegments) {
      const innerSphereGeom = new THREE.SphereGeometry(markerRadius, 16, 12);
      const haloSphereGeom = new THREE.SphereGeometry(markerRadius * 1.38, 14, 10);
      const haloMat = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        depthTest: false,
      });
      measureDisposables.push(innerSphereGeom, haloSphereGeom, haloMat);

      // 1. Render every snapped point with its own unique cycling point color + compact P1/P2/P3 tag
      params.measurePoints.forEach((pt, idx) => {
        const sp = cadPointToScenePoint(pt.point, currentUpAxis);
        const ptColor = pt.color || getMeasurePointColor(idx);

        const haloMesh = new THREE.Mesh(haloSphereGeom, haloMat);
        haloMesh.position.set(sp[0], sp[1], sp[2]);
        haloMesh.renderOrder = 1001;

        const ptMat = new THREE.MeshBasicMaterial({
          color: ptColor,
          depthTest: false,
        });
        const ptMesh = new THREE.Mesh(innerSphereGeom, ptMat);
        ptMesh.position.set(sp[0], sp[1], sp[2]);
        ptMesh.renderOrder = 1002;
        measureDisposables.push(ptMat);

        const ptBadge = buildDimensionBadgeSprite(pt.label, ptColor, {
          compact: true,
        });
        ptBadge.sprite.position.set(sp[0], sp[1] + markerRadius * 2.1, sp[2]);
        measureDisposables.push({ dispose: ptBadge.dispose });

        const ptEntry: PointVisualEntry = {
          haloMesh,
          ptMesh,
          ptMat,
          baseColor: new THREE.Color(ptColor),
          badgeSprite: ptBadge.sprite,
          baseBadgeScale: ptBadge.sprite.scale.clone(),
        };
        pointVisualMap.set(pt.id, ptEntry);
        pointLabelVisualMap.set(pt.label, ptEntry);

        measureGroup.add(haloMesh, ptMesh, ptBadge.sprite);
      });

      // 2. Render each segment with its own distinct segment color & distance (mm) written directly on the line
      params.measurements.forEach((m, segIdx) => {
        const s1 = cadPointToScenePoint(m.p1, currentUpAxis);
        const s2 = cadPointToScenePoint(m.p2, currentUpAxis);
        const segColor = m.color || getMeasureSegmentColor(segIdx);

        // Fallback endpoint spheres if measurements were restored without explicit measurePoints
        if (!hasPoints) {
          const p1Mat = new THREE.MeshBasicMaterial({
            color: m.p1Color || getMeasurePointColor(segIdx * 2),
            depthTest: false,
          });
          const p2Mat = new THREE.MeshBasicMaterial({
            color: m.p2Color || getMeasurePointColor(segIdx * 2 + 1),
            depthTest: false,
          });
          const m1Mesh = new THREE.Mesh(innerSphereGeom, p1Mat);
          m1Mesh.position.set(s1[0], s1[1], s1[2]);
          m1Mesh.renderOrder = 1002;
          const m2Mesh = new THREE.Mesh(innerSphereGeom, p2Mat);
          m2Mesh.position.set(s2[0], s2[1], s2[2]);
          m2Mesh.renderOrder = 1002;
          measureDisposables.push(p1Mat, p2Mat);
          measureGroup.add(m1Mesh, m2Mesh);
        }

        // White contrast backing line + vivid colored 3.2px segment line
        const lineGeom = new LineGeometry();
        lineGeom.setPositions([s1[0], s1[1], s1[2], s2[0], s2[1], s2[2]]);

        const haloLineMat = new LineMaterial({
          color: 0xffffff,
          linewidth: 5.2,
          depthTest: false,
          transparent: true,
          opacity: 0.85,
        });
        haloLineMat.resolution.set(vpW, vpH);
        const haloLine = new Line2(lineGeom, haloLineMat);
        haloLine.renderOrder = 999;

        const segLineMat = new LineMaterial({
          color: new THREE.Color(segColor).getHex(),
          linewidth: 3.2,
          depthTest: false,
        });
        segLineMat.resolution.set(vpW, vpH);
        const segLine = new Line2(lineGeom, segLineMat);
        segLine.renderOrder = 1000;

        activeLineMaterials.push(haloLineMat, segLineMat);
        measureDisposables.push(lineGeom, haloLineMat, segLineMat);

        // Write distance in mm directly on the midpoint of the line segment
        const midX = (s1[0] + s2[0]) * 0.5;
        const midY = (s1[1] + s2[1]) * 0.5;
        const midZ = (s1[2] + s2[2]) * 0.5;
        const badge = buildDimensionBadgeSprite(
          `${formatDistMm(m.distanceMm)} mm`,
          segColor,
        );
        badge.sprite.position.set(midX, midY, midZ);
        measureDisposables.push({ dispose: badge.dispose });

        segmentVisualMap.set(m.id, {
          haloLineMat,
          segLineMat,
          baseColor: new THREE.Color(segColor),
          badgeSprite: badge.sprite,
          baseBadgeScale: badge.sprite.scale.clone(),
          p1Label: m.p1Label,
          p2Label: m.p2Label,
        });

        measureGroup.add(haloLine, segLine, badge.sprite);
      });
    }

    updateMeasureHudOverlay(isShiftPressed);
    requestRender();
  };

  const applyDisplayState = (params: DisplayStateParams) => {
    latestDisplayState = params;
    latestVisibleIds = params.visibleOccurrenceIds;
    gridGroup.visible = params.showGrid;

    for (const batch of batches) {
      batch.material.wireframe = params.wireframe;

      batch.occurrenceIds.forEach((occId, idx) => {
        const isVis = params.visibleOccurrenceIds.has(occId);
        const isSel = params.selectedOccurrenceIds.has(occId);

        batch.mesh.setMatrixAt(idx, isVis ? batch.worldMatrices[idx] : ZERO_MAT4);
        const baseColor = batch.overrideColors[idx] ?? COLOR_WHITE;
        batch.mesh.setColorAt(
          idx,
          isSel ? baseColor.clone().multiply(COLOR_SELECTED_TINT) : baseColor,
        );

        if (batch.edgeLines[idx]) {
          batch.edgeLines[idx].visible = isVis && params.showEdges && !params.wireframe;
        }
      });

      batch.mesh.instanceMatrix.needsUpdate = true;
      if (batch.mesh.instanceColor) batch.mesh.instanceColor.needsUpdate = true;
    }

    const selBox = new THREE.Box3();
    for (const occId of params.selectedOccurrenceIds) {
      if (!params.visibleOccurrenceIds.has(occId)) continue;
      const cadBox = occurrenceBoxMap.get(occId);
      if (cadBox) {
        selBox.union(cadBox.clone().applyMatrix4(rootGroup.matrix));
      }
    }

    if (!selBox.isEmpty()) {
      selectionBoxHelper.box.copy(selBox);
      selectionBoxHelper.visible = true;
    } else {
      selectionBoxHelper.visible = false;
    }

    requestRender();
  };

  const rebuildModel = (model: CadModel, upAxis: UpAxis) => {
    const nextFrameKey = `${model.fileName}|${model.fileSizeBytes}|${upAxis}`;
    const isIncrementalSameModel = nextFrameKey === currentFramedKey;
    if (!isIncrementalSameModel) {
      currentFramedKey = nextFrameKey;
      userCameraTouched = false;
    }

    currentModel = model;
    currentUpAxis = upAxis;
    rootGroup.clear();
    gridGroup.clear();
    for (const d of disposables) d.dispose();
    disposables = [];
    batches = [];
    currentEdgeMaterial = null;
    occurrenceBoxMap.clear();
    occurrenceLookup.clear();

    const upMat = computeUpRootMatrix(upAxis);
    rootGroup.matrixAutoUpdate = false;
    rootGroup.matrix.copy(upMat);
    rootGroup.updateMatrixWorld(true);

    const grouped = new Map<string, typeof model.occurrences>();
    for (const occ of model.occurrences) {
      occurrenceLookup.set(occ.id, occ);
      let arr = grouped.get(occ.prototypeId);
      if (!arr) {
        arr = [];
        grouped.set(occ.prototypeId, arr);
      }
      arr.push(occ);

      occurrenceBoxMap.set(
        occ.id,
        new THREE.Box3(
          new THREE.Vector3(
            occ.worldBounds.min[0],
            occ.worldBounds.min[1],
            occ.worldBounds.min[2],
          ),
          new THREE.Vector3(
            occ.worldBounds.max[0],
            occ.worldBounds.max[1],
            occ.worldBounds.max[2],
          ),
        ),
      );
    }

    const edgeMaterial = new THREE.LineBasicMaterial({
      color: 0x1e293b,
      transparent: true,
      opacity: 0.58,
    });
    currentEdgeMaterial = edgeMaterial;
    disposables.push(edgeMaterial);

    const totalOccurrences = model.occurrences.length;
    let emittedEdgeLineDraws = 0;
    const MAX_EDGE_LINE_DRAW_CALLS = 3000;

    for (const [protoId, occList] of grouped.entries()) {
      const proto = model.prototypes[protoId];
      if (!proto) continue;

      const geom = new THREE.BufferGeometry();
      geom.setAttribute('position', new THREE.BufferAttribute(proto.positions, 3));
      geom.setAttribute('normal', new THREE.BufferAttribute(proto.normals, 3));
      geom.setAttribute('color', new THREE.BufferAttribute(proto.colors, 3));
      geom.setIndex(new THREE.BufferAttribute(proto.indices, 1));
      geom.computeBoundingSphere();
      disposables.push(geom);

      const mat = new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.44,
        metalness: 0.14,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: 1,
        polygonOffsetUnits: 1,
      });
      disposables.push(mat);

      const instMesh = new THREE.InstancedMesh(geom, mat, occList.length);
      instMesh.frustumCulled = false;

      // Avoid 15,000+ separate LineSegments draw calls on massive fastener-heavy assemblies
      const allowEdgesForBatch =
        proto.edgeSegments.length >= 6 &&
        (totalOccurrences <= MAX_EDGE_LINE_DRAW_CALLS ||
          (occList.length <= 120 &&
            emittedEdgeLineDraws + occList.length <= MAX_EDGE_LINE_DRAW_CALLS));

      let sharedEdgeGeom: THREE.BufferGeometry | null = null;
      if (allowEdgesForBatch) {
        sharedEdgeGeom = new THREE.BufferGeometry();
        sharedEdgeGeom.setAttribute(
          'position',
          new THREE.BufferAttribute(proto.edgeSegments, 3),
        );
        disposables.push(sharedEdgeGeom);
      }

      const worldMatrices: THREE.Matrix4[] = [];
      const overrideColors: (THREE.Color | null)[] = [];
      const edgeLines: THREE.LineSegments[] = [];

      occList.forEach((occ, idx) => {
        const m = new THREE.Matrix4().fromArray(occ.worldMatrix);
        worldMatrices.push(m);
        instMesh.setMatrixAt(idx, m);

        const ov = occ.overrideColor
          ? new THREE.Color(
              occ.overrideColor[0],
              occ.overrideColor[1],
              occ.overrideColor[2],
            )
          : null;
        overrideColors.push(ov);
        instMesh.setColorAt(idx, ov ?? COLOR_WHITE);

        if (sharedEdgeGeom) {
          const line = new THREE.LineSegments(sharedEdgeGeom, edgeMaterial);
          line.matrixAutoUpdate = false;
          line.matrix.copy(m);
          rootGroup.add(line);
          edgeLines.push(line);
          emittedEdgeLineDraws++;
        }
      });

      instMesh.instanceMatrix.needsUpdate = true;
      if (instMesh.instanceColor) instMesh.instanceColor.needsUpdate = true;
      rootGroup.add(instMesh);
      disposables.push(instMesh);

      batches.push({
        prototypeId: protoId,
        mesh: instMesh,
        material: mat,
        occurrenceIds: occList.map((o) => o.id),
        worldMatrices,
        overrideColors,
        edgeLines,
      });
    }

    const allIds = model.occurrences.map((o) => o.id);
    const fullSceneBox = computeSceneBox(allIds);
    const sceneSize = new THREE.Vector3();
    const sceneCenter = new THREE.Vector3();
    fullSceneBox.getSize(sceneSize);
    fullSceneBox.getCenter(sceneCenter);

    sceneSphereCenter.copy(sceneCenter);
    sceneSphereRadius = Math.max(sceneSize.length() * 0.5, 1e-4);

    const rawSpan = Math.max(sceneSize.x, sceneSize.z, sceneSize.y * 0.5, 1e-3);
    const gridExtent =
      rawSpan >= 20 ? Math.ceil((rawSpan * 2.2) / 20) * 20 : rawSpan * 2.4;
    const gridHelper = new THREE.GridHelper(gridExtent, 20, 0x94a3b8, 0xcbd5e1);
    gridHelper.position.set(
      sceneCenter.x,
      fullSceneBox.min.y - Math.max(sceneSize.y * 0.01, rawSpan * 0.003),
      sceneCenter.z,
    );
    gridGroup.add(gridHelper);
    disposables.push(gridHelper);

    if (latestDisplayState) {
      applyDisplayState(latestDisplayState);
    }
    applySectionPlane(latestSectionState);
    applyMeasurements(latestMeasureParams);

    if (!isIncrementalSameModel || !userCameraTouched) {
      frameBoxAlongDirection(
        fullSceneBox,
        new THREE.Vector3(1, 0.72, 1),
        new THREE.Vector3(0, 1, 0),
      );
    } else {
      // Expand far clipping & max orbit distance smoothly without resetting user's live camera angle!
      perspCamera.far = Math.max(perspCamera.far, sceneSphereRadius * 80);
      perspCamera.updateProjectionMatrix();
      controls.maxDistance = Math.max(controls.maxDistance, sceneSphereRadius * 120);
      requestRender();
    }
  };

  const setOrthographic = (orthographic: boolean) => {
    const target = controls.target.clone();
    const prevCam = activeCamera;
    const nextCam = orthographic ? orthoCamera : perspCamera;

    if (prevCam !== nextCam) {
      nextCam.position.copy(prevCam.position);
      nextCam.up.copy(prevCam.up);

      const aspect =
        container.clientHeight > 0
          ? Math.max(container.clientWidth, 1) / container.clientHeight
          : 1.4;

      if (orthographic) {
        const dist = prevCam.position.distanceTo(target);
        const fovRad = THREE.MathUtils.degToRad(perspCamera.fov);
        const visibleHeight = Math.max(2 * dist * Math.tan(fovRad / 2), 1);
        orthoFrustumHeight = visibleHeight;
        orthoCamera.left = (-visibleHeight * aspect) / 2;
        orthoCamera.right = (visibleHeight * aspect) / 2;
        orthoCamera.top = visibleHeight / 2;
        orthoCamera.bottom = -visibleHeight / 2;
        orthoCamera.zoom = 1;
        orthoCamera.updateProjectionMatrix();
      } else {
        const effectiveHeight =
          orthoFrustumHeight / Math.max(orthoCamera.zoom, 0.01);
        const fovRad = THREE.MathUtils.degToRad(perspCamera.fov);
        const newDist = effectiveHeight / (2 * Math.tan(fovRad / 2));
        const dir = prevCam.position.clone().sub(target).normalize();
        perspCamera.position.copy(target).addScaledVector(dir, newDist);
        perspCamera.updateProjectionMatrix();
      }

      activeCamera = nextCam;
      controls.object = nextCam;
      controls.target.copy(target);
      controls.update();
    }
    requestRender();
  };

  const glideCameraToTargetAndRadius = (
    center: THREE.Vector3,
    radius: number,
    preferredDir: THREE.Vector3,
  ) => {
    const aspect =
      container.clientHeight > 0
        ? Math.max(container.clientWidth, 1) / container.clientHeight
        : 1.4;
    const fovRad = THREE.MathUtils.degToRad(perspCamera.fov);
    const fitHeightDist = radius / Math.sin(fovRad / 2);
    const fitWidthDist = fitHeightDist / Math.max(aspect, 0.45);
    const targetDist = Math.max(fitHeightDist, fitWidthDist) * 1.18;

    const dir = preferredDir.clone().normalize();
    const endPos = center.clone().addScaledVector(dir, targetDist);
    const endOrthoZoom = Math.max(
      orthoFrustumHeight / Math.max(radius * 2.4, 1e-3),
      0.02,
    );

    userCameraTouched = true;
    cameraTween = {
      startTimeMs: performance.now(),
      durationMs: 320,
      startPos: activeCamera.position.clone(),
      endPos,
      startTarget: controls.target.clone(),
      endTarget: center.clone(),
      startOrthoZoom: orthoCamera.zoom,
      endOrthoZoom,
    };
    requestRender();
  };

  const focusMeasurement = (measurementId: string) => {
    const m = latestMeasureParams.measurements.find(
      (item) => item.id === measurementId,
    );
    if (!m) return;

    const s1Arr = cadPointToScenePoint(m.p1, currentUpAxis);
    const s2Arr = cadPointToScenePoint(m.p2, currentUpAxis);
    const s1 = new THREE.Vector3(s1Arr[0], s1Arr[1], s1Arr[2]);
    const s2 = new THREE.Vector3(s2Arr[0], s2Arr[1], s2Arr[2]);
    const center = s1.clone().add(s2).multiplyScalar(0.5);
    const segVec = s2.clone().sub(s1);
    const segLen = segVec.length();
    const radius = Math.max(segLen * 0.68, sceneSphereRadius * 0.1, 1e-3);

    const currentDir = activeCamera.position.clone().sub(controls.target);
    let viewDir =
      currentDir.lengthSq() > 1e-6
        ? currentDir.normalize()
        : new THREE.Vector3(1, 0.72, 1).normalize();

    // If looking almost straight end-on down the segment, tilt ~35 deg sideways so the full segment is clearly visible
    if (segLen > 1e-4) {
      const segDir = segVec.clone().divideScalar(segLen);
      if (Math.abs(viewDir.dot(segDir)) > 0.88) {
        let perp = new THREE.Vector3().crossVectors(segDir, activeCamera.up);
        if (perp.lengthSq() < 1e-4) {
          perp = new THREE.Vector3().crossVectors(
            segDir,
            new THREE.Vector3(1, 0, 0),
          );
        }
        viewDir = viewDir.addScaledVector(perp.normalize(), 0.7).normalize();
      }
    }

    glideCameraToTargetAndRadius(center, radius, viewDir);
    resetActiveFlashVisuals();
    flashState = {
      kind: 'segment',
      id: measurementId,
      startTimeMs: performance.now(),
      durationMs: 1000,
    };
    requestRender();
  };

  const focusMeasurePoint = (pointId: string) => {
    const pt = latestMeasureParams.measurePoints.find(
      (item) => item.id === pointId,
    );
    if (!pt) return;

    const sp = cadPointToScenePoint(pt.point, currentUpAxis);
    const center = new THREE.Vector3(sp[0], sp[1], sp[2]);
    const radius = Math.max(sceneSphereRadius * 0.16, 1e-3);
    const currentDir = activeCamera.position.clone().sub(controls.target);
    const viewDir =
      currentDir.lengthSq() > 1e-6
        ? currentDir.normalize()
        : new THREE.Vector3(1, 0.72, 1).normalize();

    glideCameraToTargetAndRadius(center, radius, viewDir);
    resetActiveFlashVisuals();
    flashState = {
      kind: 'point',
      id: pointId,
      startTimeMs: performance.now(),
      durationMs: 1000,
    };
    requestRender();
  };

  const fitToView = (occurrenceIds?: string[]) => {
    const currentDir = activeCamera.position
      .clone()
      .sub(controls.target)
      .normalize();
    const safeDir =
      currentDir.lengthSq() > 0.01
        ? currentDir
        : new THREE.Vector3(1, 0.72, 1);
    const box = computeSceneBox(occurrenceIds);
    frameBoxAlongDirection(box, safeDir, activeCamera.up.clone());
  };

  const setStandardView = (view: StandardViewId) => {
    const box = computeSceneBox();
    switch (view) {
      case 'iso':
        frameBoxAlongDirection(
          box,
          new THREE.Vector3(1, 0.72, 1),
          new THREE.Vector3(0, 1, 0),
        );
        break;
      case 'front':
        frameBoxAlongDirection(
          box,
          new THREE.Vector3(0, 0, 1),
          new THREE.Vector3(0, 1, 0),
        );
        break;
      case 'back':
        frameBoxAlongDirection(
          box,
          new THREE.Vector3(0, 0, -1),
          new THREE.Vector3(0, 1, 0),
        );
        break;
      case 'left':
        frameBoxAlongDirection(
          box,
          new THREE.Vector3(-1, 0, 0),
          new THREE.Vector3(0, 1, 0),
        );
        break;
      case 'right':
        frameBoxAlongDirection(
          box,
          new THREE.Vector3(1, 0, 0),
          new THREE.Vector3(0, 1, 0),
        );
        break;
      case 'top':
        frameBoxAlongDirection(
          box,
          new THREE.Vector3(0, 1, 0),
          new THREE.Vector3(0, 0, -1),
        );
        break;
      case 'bottom':
        frameBoxAlongDirection(
          box,
          new THREE.Vector3(0, -1, 0),
          new THREE.Vector3(0, 0, 1),
        );
        break;
    }
  };

  const exportPngDataUrl = (background: 'white' | 'transparent'): string => {
    const prevGridVis = gridGroup.visible;
    const prevSelVis = selectionBoxHelper.visible;
    const prevSecHelperVis = sectionHelperGroup.visible;
    gridGroup.visible = false;
    selectionBoxHelper.visible = false;
    sectionHelperGroup.visible = false;

    if (background === 'transparent') {
      renderer.setClearColor(0x000000, 0);
    } else {
      renderer.setClearColor(0xffffff, 1);
    }

    renderer.render(scene, activeCamera);
    const dataUrl = renderer.domElement.toDataURL('image/png');

    renderer.setClearColor(CANVAS_BG_HEX, 1);
    gridGroup.visible = prevGridVis;
    selectionBoxHelper.visible = prevSelVis;
    sectionHelperGroup.visible = prevSecHelperVis;
    renderer.render(scene, activeCamera);

    return dataUrl;
  };

  const dispose = () => {
    window.cancelAnimationFrame(animFrameId);
    resizeObserver.disconnect();
    window.removeEventListener('keydown', handleKeyDown);
    window.removeEventListener('keyup', handleKeyUp);
    window.removeEventListener('blur', handleWindowBlur);
    renderer.domElement.removeEventListener('pointerenter', handlePointerEnter);
    renderer.domElement.removeEventListener('pointermove', handlePointerMove);
    renderer.domElement.removeEventListener('pointerleave', handlePointerLeave);
    renderer.domElement.removeEventListener('pointerdown', handlePointerDown, true);
    renderer.domElement.removeEventListener('pointerup', handlePointerUp);
    renderer.domElement.removeEventListener('webglcontextlost', handleContextLost);
    renderer.domElement.removeEventListener('webglcontextrestored', handleContextRestored);
    controls.removeEventListener('start', handleControlsStart);
    controls.dispose();
    for (const d of disposables) d.dispose();
    for (const d of sectionDisposables) d.dispose();
    for (const d of measureDisposables) d.dispose();
    activeLineMaterials = [];
    hud.root.remove();
    selectionBoxHelper.dispose();
    renderer.dispose();
  };

  return {
    setCallbacks: (cbs) => {
      onSelectCallback = cbs.onSelect;
      onMeasurePointCallback = cbs.onMeasurePoint;
    },
    rebuildModel,
    setOrthographic,
    applyDisplayState,
    applySectionPlane,
    applyMeasurements,
    fitToView,
    setStandardView,
    focusMeasurement,
    focusMeasurePoint,
    exportPngDataUrl,
    dispose,
  };
}

export function CadViewport({
  ref,
  model,
  upAxis,
  orthographic,
  showEdges,
  wireframe,
  showGrid,
  sectionPlane,
  measureMode,
  activeAnchorPoint,
  measurePoints,
  measurements,
  nextPointIndex,
  nextPointColor,
  nextSegmentColor,
  visibleOccurrenceIds,
  selectedOccurrenceIds,
  onSelectOccurrence,
  onMeasurePointClick,
}: CadViewportProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const controllerRef = useRef<CadThreeController | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const ctrl = createCadThreeController(container);
    controllerRef.current = ctrl;
    return () => {
      ctrl.dispose();
      controllerRef.current = null;
    };
  }, []);

  useEffect(() => {
    controllerRef.current?.setCallbacks({
      onSelect: onSelectOccurrence,
      onMeasurePoint: onMeasurePointClick,
    });
  }, [onSelectOccurrence, onMeasurePointClick]);

  useEffect(() => {
    controllerRef.current?.rebuildModel(model, upAxis);
  }, [model, upAxis]);

  useEffect(() => {
    controllerRef.current?.setOrthographic(orthographic);
  }, [orthographic]);

  useEffect(() => {
    controllerRef.current?.applyDisplayState({
      visibleOccurrenceIds,
      selectedOccurrenceIds,
      showEdges,
      wireframe,
      showGrid,
    });
  }, [visibleOccurrenceIds, selectedOccurrenceIds, showEdges, wireframe, showGrid]);

  useEffect(() => {
    controllerRef.current?.applySectionPlane(sectionPlane);
  }, [sectionPlane]);

  useEffect(() => {
    controllerRef.current?.applyMeasurements({
      measureMode,
      activeAnchorPoint,
      measurePoints,
      measurements,
      nextPointIndex,
      nextPointColor,
      nextSegmentColor,
    });
  }, [
    measureMode,
    activeAnchorPoint,
    measurePoints,
    measurements,
    nextPointIndex,
    nextPointColor,
    nextSegmentColor,
  ]);

  useImperativeHandle(ref, () => ({
    fitToView: (occurrenceIds?: string[]) => {
      controllerRef.current?.fitToView(occurrenceIds);
    },
    setStandardView: (view: StandardViewId) => {
      controllerRef.current?.setStandardView(view);
    },
    focusMeasurement: (measurementId: string) => {
      controllerRef.current?.focusMeasurement(measurementId);
    },
    focusMeasurePoint: (pointId: string) => {
      controllerRef.current?.focusMeasurePoint(pointId);
    },
    exportPngDataUrl: (background: 'white' | 'transparent') => {
      return controllerRef.current?.exportPngDataUrl(background) ?? null;
    },
  }));

  return (
    <div
      ref={containerRef}
      className="relative h-full w-full touch-none select-none overflow-hidden bg-[#F1F5F9]"
    />
  );
}
