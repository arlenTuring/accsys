import { computeBoundsFromPositions, mergeBounds } from './matrix';
import type { BakedCadPart } from './export-cad';
import type {
  CadBoundingBox,
  CadMeasurement,
  CadModel,
  CadSectionPlaneState,
  UpAxis,
} from './types';

type PackedPartRecord = {
  id: string;
  name: string;
  vCount: number;
  tCount: number;
  posOffset: number;
  normOffset: number;
  colOffset: number;
  idxOffset: number;
  sizeMm: [number, number, number];
};

function escapeHtmlText(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Serializes JSON safely for embedding inside `<script type="application/json">`
 * so untrusted CAD part/file names containing `</script>`, `<!--`, or U+2028/U+2029
 * can never break out of the script element.
 */
export function serializeSafeJsonForScriptTag(payload: unknown): string {
  return JSON.stringify(payload)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function encodeBytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString(
      'base64',
    );
  }
  const chunkSize = 0x8000;
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, i + chunkSize);
    let str = '';
    for (let j = 0; j < sub.length; j++) {
      str += String.fromCharCode(sub[j]);
    }
    chunks.push(str);
  }
  return btoa(chunks.join(''));
}

function align4(n: number): number {
  return (n + 3) & ~3;
}

/**
 * Generates a 100% self-contained, zero-CDN, offline-ready single-file HTML 3D CAD viewer.
 * Includes an embedded WebGL shader engine (Orbit/Pan/Zoom, Z-up/Y-up, Perspective/Ortho,
 * Wireframe, interactive X/Y/Z Section Cut clipping, BOM part search/hide/isolate, and
 * 3D projected engineering measurement markers) with strict `connect-src 'none'` CSP.
 */
export function buildStandaloneCadHtml(params: {
  model: CadModel;
  parts: BakedCadPart[];
  upAxis?: UpAxis;
  sectionPlane?: CadSectionPlaneState;
  measurements?: CadMeasurement[];
}): Uint8Array {
  const {
    model,
    parts,
    upAxis = model.defaultUpAxis,
    sectionPlane,
    measurements = [],
  } = params;

  const partBounds: CadBoundingBox[] = [];
  let totalBytes = 0;

  for (const p of parts) {
    const posBytes = p.vertexCount * 3 * 4;
    const normBytes = p.vertexCount * 3 * 4;
    const colBytes = align4(p.vertexCount * 3);
    const idxBytes = p.triangleCount * 3 * 4;
    totalBytes += posBytes + normBytes + colBytes + idxBytes;
    partBounds.push(computeBoundsFromPositions(p.positions));
  }

  const effectiveBounds =
    partBounds.length > 0 ? mergeBounds(partBounds) : model.bounds;

  const packedBuffer = new ArrayBuffer(Math.max(4, totalBytes));
  const packedU8 = new Uint8Array(packedBuffer);
  const packedRecords: PackedPartRecord[] = [];
  let byteCursor = 0;

  parts.forEach((p, idx) => {
    const posOffset = byteCursor;
    const posByteLen = p.vertexCount * 3 * 4;
    packedU8.set(
      new Uint8Array(p.positions.buffer, p.positions.byteOffset, posByteLen),
      posOffset,
    );
    byteCursor += posByteLen;

    const normOffset = byteCursor;
    const normByteLen = p.vertexCount * 3 * 4;
    packedU8.set(
      new Uint8Array(p.normals.buffer, p.normals.byteOffset, normByteLen),
      normOffset,
    );
    byteCursor += normByteLen;

    const colOffset = byteCursor;
    const rawColLen = p.vertexCount * 3;
    for (let c = 0; c < rawColLen; c++) {
      const v = p.colors[c];
      packedU8[colOffset + c] = Math.max(
        0,
        Math.min(255, Math.round((Number.isFinite(v) ? v : 0.78) * 255)),
      );
    }
    byteCursor += align4(rawColLen);

    const idxOffset = byteCursor;
    const idxByteLen = p.triangleCount * 3 * 4;
    packedU8.set(
      new Uint8Array(p.indices.buffer, p.indices.byteOffset, idxByteLen),
      idxOffset,
    );
    byteCursor += idxByteLen;

    packedRecords.push({
      id: p.occurrenceId,
      name: p.name,
      vCount: p.vertexCount,
      tCount: p.triangleCount,
      posOffset,
      normOffset,
      colOffset,
      idxOffset,
      sizeMm: partBounds[idx]?.size ?? [0, 0, 0],
    });
  });

  const payload = {
    version: 1,
    fileName: model.fileName,
    format: model.format.toUpperCase(),
    upAxis,
    bounds: effectiveBounds,
    totalParts: parts.length,
    totalTriangles: parts.reduce((s, p) => s + p.triangleCount, 0),
    totalVertices: parts.reduce((s, p) => s + p.vertexCount, 0),
    initialSection: {
      enabled: Boolean(sectionPlane?.enabled),
      axis: sectionPlane?.axis ?? 'X',
      percent: sectionPlane?.percent ?? 50,
      inverted: Boolean(sectionPlane?.inverted),
    },
    measurements: measurements.map((m) => ({
      label: m.label,
      p1: m.p1,
      p2: m.p2,
      distanceMm: m.distanceMm,
      deltaMm: m.deltaMm,
      part1Name: m.part1Name,
      part2Name: m.part2Name,
      color: m.color ?? '#DC2626',
      p1Color: m.p1Color ?? '#EF4444',
      p2Color: m.p2Color ?? '#F59E0B',
    })),
    parts: packedRecords,
    binaryBase64: encodeBytesToBase64(packedU8),
  };

  const safeTitle = escapeHtmlText(`${model.fileName} — ACCSYS 離線 3D CAD 檢視包`);
  const safeJson = serializeSafeJsonForScriptTag(payload);

  const html = `<!DOCTYPE html>
<html lang="zh-Hant">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none';" />
<title>${safeTitle}</title>
<style>
  :root {
    --td-blue: #155EEF;
    --td-blue-light: #EFF6FF;
    --td-dark: #0F172A;
    --td-muted: #526075;
    --td-border: #E2E8F0;
    --td-canvas: #F6F8FA;
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    height: 100dvh;
    overflow: hidden;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang TC", "Microsoft JhengHei", sans-serif;
    background: var(--td-canvas);
    color: var(--td-dark);
  }
  .shell {
    display: grid;
    grid-template-rows: auto 1fr;
    height: 100dvh;
  }
  .topbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 8px 14px;
    background: #fff;
    border-bottom: 1px solid var(--td-border);
  }
  .brand {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }
  .badge {
    padding: 2px 7px;
    border-radius: 4px;
    font-size: 11px;
    font-weight: 700;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    background: var(--td-blue-light);
    color: var(--td-blue);
  }
  .badge-offline {
    background: #ECFDF5;
    color: #047857;
    border: 1px solid #A7F3D0;
    font-family: inherit;
    font-weight: 600;
  }
  .title {
    font-size: 14px;
    font-weight: 700;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: 340px;
  }
  .controls {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
  }
  button {
    appearance: none;
    border: 1px solid #CBD5E1;
    background: #fff;
    color: var(--td-dark);
    border-radius: 6px;
    padding: 5px 9px;
    font-size: 12px;
    font-weight: 500;
    cursor: pointer;
    min-height: 28px;
  }
  button:hover { border-color: var(--td-blue); color: var(--td-blue); }
  button:focus-visible { outline: 2px solid var(--td-blue); outline-offset: 1px; }
  button[aria-pressed="true"] {
    background: var(--td-blue-light);
    border-color: var(--td-blue);
    color: var(--td-blue);
    font-weight: 600;
  }
  .workspace {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 310px;
    min-height: 0;
  }
  @media (max-width: 860px) {
    .workspace {
      grid-template-columns: minmax(0, 1fr);
      grid-template-rows: 1fr 240px;
    }
  }
  .viewport {
    position: relative;
    min-height: 0;
    background: linear-gradient(180deg, #F8FAFC 0%, #E2E8F0 100%);
    touch-action: none;
    overflow: hidden;
  }
  canvas {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    display: block;
  }
  #hudCanvas { pointer-events: none; }
  .hud-pill {
    position: absolute;
    left: 12px;
    top: 12px;
    padding: 5px 10px;
    border-radius: 6px;
    background: rgba(255, 255, 255, 0.92);
    border: 1px solid var(--td-border);
    font-size: 11px;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    pointer-events: none;
  }
  .section-bar {
    position: absolute;
    left: 12px;
    right: 12px;
    bottom: 12px;
    display: none;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    padding: 8px 12px;
    border-radius: 10px;
    background: rgba(255, 255, 255, 0.95);
    border: 1px solid #BFDBFE;
    font-size: 12px;
  }
  .section-bar[data-open="true"] { display: flex; }
  .section-bar input[type="range"] { flex: 1; min-width: 110px; accent-color: var(--td-blue); }
  .sidebar {
    display: flex;
    flex-direction: column;
    min-height: 0;
    background: #fff;
    border-left: 1px solid var(--td-border);
  }
  .side-block {
    padding: 10px 12px;
    border-bottom: 1px solid var(--td-border);
  }
  .side-heading {
    margin: 0 0 6px 0;
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.04em;
    color: var(--td-muted);
    text-transform: uppercase;
  }
  .search-input {
    width: 100%;
    padding: 6px 9px;
    border: 1px solid #CBD5E1;
    border-radius: 6px;
    font-size: 13px;
  }
  .part-list {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: 6px 8px;
    margin: 0;
    list-style: none;
  }
  .part-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    padding: 4px 6px;
    border-radius: 6px;
    font-size: 12px;
  }
  .part-row:hover { background: #F8FAFC; }
  .part-row[data-hidden="true"] { opacity: 0.48; }
  .part-name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .spec-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 6px 10px;
    font-size: 11px;
    background: #F8FAFC;
  }
  .mono {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-variant-numeric: tabular-nums;
    font-weight: 600;
  }
  .meas-item {
    display: flex;
    justify-content: space-between;
    font-size: 11px;
    padding: 3px 0;
    border-bottom: 1px dashed var(--td-border);
  }
</style>
</head>
<body>
<div class="shell">
  <header class="topbar">
    <div class="brand">
      <span class="badge" id="fmtBadge">CAD</span>
      <span class="title" id="docTitle"></span>
      <span class="badge badge-offline">離線單檔檢視 · 零網路連線</span>
    </div>
    <div class="controls" role="toolbar" aria-label="3D 視角與檢視控制">
      <button type="button" data-view="iso">等角</button>
      <button type="button" data-view="front">前</button>
      <button type="button" data-view="right">右</button>
      <button type="button" data-view="top">上</button>
      <button type="button" id="fitBtn">置中全覽</button>
      <button type="button" id="orthoBtn" aria-pressed="false">透視投影</button>
      <button type="button" id="wireBtn" aria-pressed="false">線框</button>
      <button type="button" id="upBtn">Z-up</button>
      <button type="button" id="secToggleBtn" aria-pressed="false">剖面檢視</button>
    </div>
  </header>
  <main class="workspace">
    <div class="viewport" id="viewportBox">
      <canvas id="glCanvas"></canvas>
      <canvas id="hudCanvas"></canvas>
      <div class="hud-pill" id="hudStatus"></div>
      <div class="section-bar" id="sectionBar" data-open="false">
        <strong>剖面軸：</strong>
        <button type="button" data-axis="X" aria-pressed="true">X</button>
        <button type="button" data-axis="Y" aria-pressed="false">Y</button>
        <button type="button" data-axis="Z" aria-pressed="false">Z</button>
        <input type="range" id="secRange" min="0" max="100" value="50" aria-label="剖面切面百分比" />
        <span class="mono" id="secLabel">50%</span>
        <button type="button" id="secFlipBtn" aria-pressed="false">反向</button>
      </div>
    </div>
    <aside class="sidebar" aria-label="組裝零件結構與規格">
      <div class="side-block">
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;">
          <h2 class="side-heading" style="margin:0;">組裝零件清單 (BOM)</h2>
          <button type="button" id="showAllBtn" style="padding:2px 7px;font-size:11px;">全部顯示</button>
        </div>
        <input type="search" id="partSearch" class="search-input" placeholder="篩選零件名稱…" aria-label="篩選零件名稱" />
      </div>
      <ul class="part-list" id="partList"></ul>
      <div class="side-block" id="measBlock" style="display:none;">
        <h2 class="side-heading">工程量測紀錄</h2>
        <div id="measList"></div>
      </div>
      <div class="side-block spec-grid">
        <div style="grid-column:span 2;">
          <div style="color:var(--td-muted);">外廓包絡尺寸 (X × Y × Z)</div>
          <div class="mono" id="specBounds"></div>
        </div>
        <div>
          <div style="color:var(--td-muted);">匯出零件數</div>
          <div class="mono" id="specParts"></div>
        </div>
        <div>
          <div style="color:var(--td-muted);">三角網格面數</div>
          <div class="mono" id="specTris"></div>
        </div>
      </div>
    </aside>
  </main>
</div>
<script id="cad-payload" type="application/json">${safeJson}</script>
<script>
(() => {
  'use strict';
  const rawJson = document.getElementById('cad-payload').textContent;
  const DATA = JSON.parse(rawJson);

  const binStr = atob(DATA.binaryBase64);
  const binU8 = new Uint8Array(binStr.length);
  for (let i = 0; i < binStr.length; i++) binU8[i] = binStr.charCodeAt(i);
  const binBuf = binU8.buffer;

  const fmtMm = (n) => (Math.abs(n) >= 100 ? n.toFixed(1) : n.toFixed(2));

  document.getElementById('fmtBadge').textContent = DATA.format;
  document.getElementById('docTitle').textContent = DATA.fileName;
  const bSize = DATA.bounds.size;
  document.getElementById('specBounds').textContent =
    fmtMm(bSize[0]) + ' × ' + fmtMm(bSize[1]) + ' × ' + fmtMm(bSize[2]) + ' mm';
  document.getElementById('specParts').textContent = DATA.totalParts.toLocaleString() + ' 件';
  document.getElementById('specTris').textContent = DATA.totalTriangles.toLocaleString();

  if (DATA.measurements && DATA.measurements.length > 0) {
    const mb = document.getElementById('measBlock');
    const ml = document.getElementById('measList');
    mb.style.display = 'block';
    let totalMm = 0;
    const rows = DATA.measurements.map((m) => {
      totalMm += m.distanceMm || 0;
      const row = document.createElement('div');
      row.className = 'meas-item';
      const left = document.createElement('span');
      left.className = 'mono';
      left.style.color = m.color || '#B91C1C';
      left.textContent = m.label;
      const right = document.createElement('span');
      right.className = 'mono';
      right.textContent = fmtMm(m.distanceMm) + ' mm';
      row.append(left, right);
      return row;
    });
    const sumRow = document.createElement('div');
    sumRow.className = 'meas-item';
    sumRow.style.fontWeight = '700';
    const sumLeft = document.createElement('span');
    sumLeft.textContent = '總和';
    const sumRight = document.createElement('span');
    sumRight.className = 'mono';
    sumRight.textContent = fmtMm(totalMm) + ' mm';
    sumRow.append(sumLeft, sumRight);
    ml.replaceChildren(sumRow, ...rows);
  }

  const state = {
    upAxis: DATA.upAxis || 'Z',
    ortho: false,
    wireframe: false,
    hiddenIds: new Set(),
    search: '',
    yaw: Math.PI * 0.25,
    pitch: Math.PI * 0.19,
    distance: Math.max(DATA.bounds.diagonal * 1.65, 50),
    target: [0, 0, 0],
    section: {
      enabled: Boolean(DATA.initialSection && DATA.initialSection.enabled),
      axis: (DATA.initialSection && DATA.initialSection.axis) || 'X',
      percent: (DATA.initialSection && DATA.initialSection.percent) ?? 50,
      inverted: Boolean(DATA.initialSection && DATA.initialSection.inverted),
    },
  };

  function cadToScene(pt) {
    if (state.upAxis === 'Z') return [pt[0], pt[2], -pt[1]];
    return [pt[0], pt[1], pt[2]];
  }

  function resetTargetAndFit() {
    state.target = cadToScene(DATA.bounds.center);
    state.distance = Math.max(DATA.bounds.diagonal * 1.65, 50);
  }
  resetTargetAndFit();

  const glCanvas = document.getElementById('glCanvas');
  const hudCanvas = document.getElementById('hudCanvas');
  const hudCtx = hudCanvas.getContext('2d');
  const gl = glCanvas.getContext('webgl2', { antialias: true }) ||
             glCanvas.getContext('webgl', { antialias: true });

  if (!gl) {
    document.getElementById('hudStatus').textContent = '此瀏覽器環境未啟用 WebGL';
    return;
  }
  const isWebGL2 = typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext;
  if (!isWebGL2) gl.getExtension('OES_element_index_uint');

  const vsSrc = \`
    attribute vec3 aPos;
    attribute vec3 aNorm;
    attribute vec3 aCol;
    uniform mat4 uProj;
    uniform mat4 uView;
    uniform float uZUp;
    varying vec3 vNorm;
    varying vec3 vCol;
    varying vec3 vCadPos;
    vec3 toScene(vec3 p) {
      return uZUp > 0.5 ? vec3(p.x, p.z, -p.y) : p;
    }
    void main() {
      vCadPos = aPos;
      vec3 sp = toScene(aPos);
      vNorm = normalize(toScene(aNorm));
      vCol = aCol;
      gl_Position = uProj * uView * vec4(sp, 1.0);
    }
  \`;
  const fsSrc = \`
    precision highp float;
    varying vec3 vNorm;
    varying vec3 vCol;
    varying vec3 vCadPos;
    uniform vec3 uCamDir;
    uniform float uClipEnabled;
    uniform vec3 uClipAxis;
    uniform float uClipCoord;
    uniform float uClipSign;
    uniform float uWirePass;
    void main() {
      if (uClipEnabled > 0.5) {
        float coord = dot(vCadPos, uClipAxis);
        if ((coord - uClipCoord) * uClipSign > 0.0) discard;
      }
      if (uWirePass > 0.5) {
        gl_FragColor = vec4(0.10, 0.16, 0.26, 0.85);
        return;
      }
      vec3 n = normalize(vNorm);
      if (!gl_FrontFacing) n = -n;
      vec3 l1 = normalize(vec3(0.55, 0.75, 0.45));
      vec3 l2 = normalize(vec3(-0.6, 0.25, -0.5));
      float d1 = max(dot(n, l1), 0.0);
      float d2 = max(dot(n, l2), 0.0);
      float hemi = 0.34 + 0.14 * n.y;
      vec3 h = normalize(l1 + normalize(uCamDir));
      float spec = pow(max(dot(n, h), 0.0), 32.0) * 0.18;
      vec3 lit = vCol * (hemi + d1 * 0.62 + d2 * 0.22) + vec3(spec);
      gl_FragColor = vec4(min(lit, vec3(1.0)), 1.0);
    }
  \`;

  function compileShader(type, src) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    return sh;
  }
  const prog = gl.createProgram();
  gl.attachShader(prog, compileShader(gl.VERTEX_SHADER, vsSrc));
  gl.attachShader(prog, compileShader(gl.FRAGMENT_SHADER, fsSrc));
  gl.linkProgram(prog);
  gl.useProgram(prog);

  const loc = {
    aPos: gl.getAttribLocation(prog, 'aPos'),
    aNorm: gl.getAttribLocation(prog, 'aNorm'),
    aCol: gl.getAttribLocation(prog, 'aCol'),
    uProj: gl.getUniformLocation(prog, 'uProj'),
    uView: gl.getUniformLocation(prog, 'uView'),
    uZUp: gl.getUniformLocation(prog, 'uZUp'),
    uCamDir: gl.getUniformLocation(prog, 'uCamDir'),
    uClipEnabled: gl.getUniformLocation(prog, 'uClipEnabled'),
    uClipAxis: gl.getUniformLocation(prog, 'uClipAxis'),
    uClipCoord: gl.getUniformLocation(prog, 'uClipCoord'),
    uClipSign: gl.getUniformLocation(prog, 'uClipSign'),
    uWirePass: gl.getUniformLocation(prog, 'uWirePass'),
  };

  const gpuParts = DATA.parts.map((p) => {
    const posArr = new Float32Array(binBuf, p.posOffset, p.vCount * 3);
    const normArr = new Float32Array(binBuf, p.normOffset, p.vCount * 3);
    const colArr = new Uint8Array(binBuf, p.colOffset, p.vCount * 3);
    const idxArr = new Uint32Array(binBuf, p.idxOffset, p.tCount * 3);

    const posBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
    gl.bufferData(gl.ARRAY_BUFFER, posArr, gl.STATIC_DRAW);

    const normBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, normBuf);
    gl.bufferData(gl.ARRAY_BUFFER, normArr, gl.STATIC_DRAW);

    const colBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, colBuf);
    gl.bufferData(gl.ARRAY_BUFFER, colArr, gl.STATIC_DRAW);

    const idxBuf = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, idxBuf);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idxArr, gl.STATIC_DRAW);

    let wireBuf = null;
    let wireCount = 0;
    if (p.tCount <= 120000) {
      const lines = new Uint32Array(p.tCount * 6);
      for (let t = 0; t < p.tCount; t++) {
        const a = idxArr[t * 3], b = idxArr[t * 3 + 1], c = idxArr[t * 3 + 2];
        const o = t * 6;
        lines[o] = a; lines[o + 1] = b;
        lines[o + 2] = b; lines[o + 3] = c;
        lines[o + 4] = c; lines[o + 5] = a;
      }
      wireBuf = gl.createBuffer();
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, wireBuf);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, lines, gl.STATIC_DRAW);
      wireCount = lines.length;
    }

    return { meta: p, posBuf, normBuf, colBuf, idxBuf, count: p.tCount * 3, wireBuf, wireCount };
  });

  function mat4Perspective(fovRad, aspect, near, far) {
    const f = 1.0 / Math.tan(fovRad / 2);
    const nf = 1 / (near - far);
    return new Float32Array([
      f / aspect, 0, 0, 0,
      0, f, 0, 0,
      0, 0, (far + near) * nf, -1,
      0, 0, 2 * far * near * nf, 0,
    ]);
  }
  function mat4Ortho(left, right, bottom, top, near, far) {
    const lr = 1 / (left - right), bt = 1 / (bottom - top), nf = 1 / (near - far);
    return new Float32Array([
      -2 * lr, 0, 0, 0,
      0, -2 * bt, 0, 0,
      0, 0, 2 * nf, 0,
      (left + right) * lr, (top + bottom) * bt, (far + near) * nf, 1,
    ]);
  }
  function mat4LookAt(eye, center, up) {
    let zx = eye[0] - center[0], zy = eye[1] - center[1], zz = eye[2] - center[2];
    let len = Math.hypot(zx, zy, zz) || 1;
    zx /= len; zy /= len; zz /= len;
    let xx = up[1] * zz - up[2] * zy;
    let xy = up[2] * zx - up[0] * zz;
    let xz = up[0] * zy - up[1] * zx;
    len = Math.hypot(xx, xy, xz) || 1;
    xx /= len; xy /= len; xz /= len;
    const yx = zy * xz - zz * xy, yy = zz * xx - zx * xz, yz = zx * xy - zy * xx;
    return new Float32Array([
      xx, yx, zx, 0,
      xy, yy, zy, 0,
      xz, yz, zz, 0,
      -(xx * eye[0] + xy * eye[1] + xz * eye[2]),
      -(yx * eye[0] + yy * eye[1] + yz * eye[2]),
      -(zx * eye[0] + zy * eye[1] + zz * eye[2]),
      1,
    ]);
  }
  function projectToScreen(ptScene, view, proj, w, h) {
    const x = ptScene[0], y = ptScene[1], z = ptScene[2];
    const vx = view[0] * x + view[4] * y + view[8] * z + view[12];
    const vy = view[1] * x + view[5] * y + view[9] * z + view[13];
    const vz = view[2] * x + view[6] * y + view[10] * z + view[14];
    const vw = view[3] * x + view[7] * y + view[11] * z + view[15];
    const cx = proj[0] * vx + proj[4] * vy + proj[8] * vz + proj[12] * vw;
    const cy = proj[1] * vx + proj[5] * vy + proj[9] * vz + proj[13] * vw;
    const cz = proj[2] * vx + proj[6] * vy + proj[10] * vz + proj[14] * vw;
    const cw = proj[3] * vx + proj[7] * vy + proj[11] * vz + proj[15] * vw;
    if (cw <= 0.0001) return null;
    const ndcX = cx / cw, ndcY = cy / cw, ndcZ = cz / cw;
    if (ndcZ < -1 || ndcZ > 1) return null;
    return [(ndcX * 0.5 + 0.5) * w, (-ndcY * 0.5 + 0.5) * h];
  }

  function render() {
    const box = document.getElementById('viewportBox');
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cssW = Math.max(1, box.clientWidth);
    const cssH = Math.max(1, box.clientHeight);
    const pxW = Math.round(cssW * dpr);
    const pxH = Math.round(cssH * dpr);
    if (glCanvas.width !== pxW || glCanvas.height !== pxH) {
      glCanvas.width = pxW;
      glCanvas.height = pxH;
      hudCanvas.width = pxW;
      hudCanvas.height = pxH;
    }

    gl.viewport(0, 0, pxW, pxH);
    gl.enable(gl.DEPTH_TEST);
    gl.clearColor(0.955, 0.968, 0.984, 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    const cp = Math.cos(state.pitch), sp = Math.sin(state.pitch);
    const cy = Math.cos(state.yaw), sy = Math.sin(state.yaw);
    const dir = [cp * sy, sp, cp * cy];
    const eye = [
      state.target[0] + dir[0] * state.distance,
      state.target[1] + dir[1] * state.distance,
      state.target[2] + dir[2] * state.distance,
    ];
    const aspect = cssW / cssH;
    const diag = Math.max(DATA.bounds.diagonal, 20);
    const near = Math.max(0.1, diag * 0.001);
    const far = Math.max(diag * 25, state.distance * 6);
    const proj = state.ortho
      ? mat4Ortho(
          -state.distance * 0.45 * aspect,
          state.distance * 0.45 * aspect,
          -state.distance * 0.45,
          state.distance * 0.45,
          -far,
          far,
        )
      : mat4Perspective((40 * Math.PI) / 180, aspect, near, far);
    const view = mat4LookAt(eye, state.target, [0, 1, 0]);

    const axisIdx = state.section.axis === 'X' ? 0 : state.section.axis === 'Y' ? 1 : 2;
    const axisVec = axisIdx === 0 ? [1, 0, 0] : axisIdx === 1 ? [0, 1, 0] : [0, 0, 1];
    const minC = DATA.bounds.min[axisIdx];
    const maxC = DATA.bounds.max[axisIdx];
    const cutCoord = minC + ((maxC - minC) * state.section.percent) / 100;

    gl.useProgram(prog);
    gl.uniformMatrix4fv(loc.uProj, false, proj);
    gl.uniformMatrix4fv(loc.uView, false, view);
    gl.uniform1f(loc.uZUp, state.upAxis === 'Z' ? 1.0 : 0.0);
    gl.uniform3fv(loc.uCamDir, new Float32Array(dir));
    gl.uniform1f(loc.uClipEnabled, state.section.enabled ? 1.0 : 0.0);
    gl.uniform3fv(loc.uClipAxis, new Float32Array(axisVec));
    gl.uniform1f(loc.uClipCoord, cutCoord);
    gl.uniform1f(loc.uClipSign, state.section.inverted ? -1.0 : 1.0);

    let visibleCount = 0;
    for (const gp of gpuParts) {
      if (state.hiddenIds.has(gp.meta.id)) continue;
      visibleCount++;

      gl.bindBuffer(gl.ARRAY_BUFFER, gp.posBuf);
      gl.enableVertexAttribArray(loc.aPos);
      gl.vertexAttribPointer(loc.aPos, 3, gl.FLOAT, false, 0, 0);

      gl.bindBuffer(gl.ARRAY_BUFFER, gp.normBuf);
      gl.enableVertexAttribArray(loc.aNorm);
      gl.vertexAttribPointer(loc.aNorm, 3, gl.FLOAT, false, 0, 0);

      gl.bindBuffer(gl.ARRAY_BUFFER, gp.colBuf);
      gl.enableVertexAttribArray(loc.aCol);
      gl.vertexAttribPointer(loc.aCol, 3, gl.UNSIGNED_BYTE, true, 0, 0);

      if (!state.wireframe) {
        gl.uniform1f(loc.uWirePass, 0.0);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gp.idxBuf);
        gl.drawElements(gl.TRIANGLES, gp.count, gl.UNSIGNED_INT, 0);
      } else if (gp.wireBuf) {
        gl.uniform1f(loc.uWirePass, 1.0);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gp.wireBuf);
        gl.drawElements(gl.LINES, gp.wireCount, gl.UNSIGNED_INT, 0);
      }
    }

    document.getElementById('hudStatus').textContent =
      (state.ortho ? 'ORTHO 正交' : 'PERSP 透視') +
      ' · ' + state.upAxis + '-UP · 顯示 ' + visibleCount + '/' + DATA.totalParts + ' 件';

    // Draw 3D projected measurement dimension overlays
    hudCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    hudCtx.clearRect(0, 0, cssW, cssH);
    if (DATA.measurements && DATA.measurements.length > 0) {
      for (const m of DATA.measurements) {
        const s1 = projectToScreen(cadToScene(m.p1), view, proj, cssW, cssH);
        const s2 = projectToScreen(cadToScene(m.p2), view, proj, cssW, cssH);
        if (!s1 || !s2) continue;
        const segCol = m.color || '#DC2626';
        hudCtx.strokeStyle = segCol;
        hudCtx.lineWidth = 2.4;
        hudCtx.beginPath();
        hudCtx.moveTo(s1[0], s1[1]);
        hudCtx.lineTo(s2[0], s2[1]);
        hudCtx.stroke();
        const ptCols = [m.p1Color || segCol, m.p2Color || segCol];
        [s1, s2].forEach((p, idx) => {
          hudCtx.fillStyle = '#FFFFFF';
          hudCtx.beginPath();
          hudCtx.arc(p[0], p[1], 5.2, 0, Math.PI * 2);
          hudCtx.fill();
          hudCtx.fillStyle = ptCols[idx];
          hudCtx.beginPath();
          hudCtx.arc(p[0], p[1], 3.8, 0, Math.PI * 2);
          hudCtx.fill();
        });
        const mx = (s1[0] + s2[0]) * 0.5;
        const my = (s1[1] + s2[1]) * 0.5;
        const txt = fmtMm(m.distanceMm) + ' mm';
        hudCtx.font = '700 11px ui-monospace, SFMono-Regular, Menlo, monospace';
        const tw = hudCtx.measureText(txt).width + 12;
        hudCtx.fillStyle = 'rgba(15, 23, 42, 0.92)';
        hudCtx.fillRect(mx - tw * 0.5, my - 9, tw, 18);
        hudCtx.strokeStyle = segCol;
        hudCtx.lineWidth = 1.5;
        hudCtx.strokeRect(mx - tw * 0.5, my - 9, tw, 18);
        hudCtx.fillStyle = '#FFFFFF';
        hudCtx.textAlign = 'center';
        hudCtx.textBaseline = 'middle';
        hudCtx.fillText(txt, mx, my);
      }
    }
  }

  function renderPartList() {
    const ul = document.getElementById('partList');
    const q = state.search.trim().toLowerCase();
    const nodes = [];
    for (const p of DATA.parts) {
      if (q && !p.name.toLowerCase().includes(q)) continue;
      const hidden = state.hiddenIds.has(p.id);
      const li = document.createElement('li');
      li.className = 'part-row';
      li.dataset.hidden = hidden ? 'true' : 'false';

      const nameSpan = document.createElement('span');
      nameSpan.className = 'part-name';
      nameSpan.textContent = p.name;
      nameSpan.title = p.name;

      const btnGroup = document.createElement('span');
      btnGroup.style.display = 'inline-flex';
      btnGroup.style.gap = '4px';

      const toggleBtn = document.createElement('button');
      toggleBtn.type = 'button';
      toggleBtn.style.padding = '2px 6px';
      toggleBtn.style.fontSize = '11px';
      toggleBtn.textContent = hidden ? '顯示' : '隱藏';
      toggleBtn.addEventListener('click', () => {
        if (state.hiddenIds.has(p.id)) state.hiddenIds.delete(p.id);
        else state.hiddenIds.add(p.id);
        renderPartList();
        render();
      });

      const isoBtn = document.createElement('button');
      isoBtn.type = 'button';
      isoBtn.style.padding = '2px 6px';
      isoBtn.style.fontSize = '11px';
      isoBtn.textContent = '獨顯';
      isoBtn.addEventListener('click', () => {
        const onlyThisVisible =
          state.hiddenIds.size === DATA.parts.length - 1 && !state.hiddenIds.has(p.id);
        state.hiddenIds.clear();
        if (!onlyThisVisible) {
          for (const other of DATA.parts) {
            if (other.id !== p.id) state.hiddenIds.add(other.id);
          }
        }
        renderPartList();
        render();
      });

      btnGroup.append(toggleBtn, isoBtn);
      li.append(nameSpan, btnGroup);
      nodes.push(li);
    }
    ul.replaceChildren(...nodes);
  }

  // Pointer & Wheel Camera Controls
  let dragMode = null;
  let lastX = 0, lastY = 0;
  glCanvas.addEventListener('contextmenu', (e) => e.preventDefault());
  glCanvas.addEventListener('pointerdown', (e) => {
    glCanvas.setPointerCapture(e.pointerId);
    dragMode = e.button === 2 || e.shiftKey ? 'pan' : 'orbit';
    lastX = e.clientX;
    lastY = e.clientY;
  });
  glCanvas.addEventListener('pointermove', (e) => {
    if (!dragMode) return;
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;
    if (dragMode === 'orbit') {
      state.yaw -= dx * 0.0075;
      state.pitch = Math.max(-1.52, Math.min(1.52, state.pitch + dy * 0.0075));
    } else {
      const scale = state.distance * 0.0014;
      const cy = Math.cos(state.yaw), sy = Math.sin(state.yaw);
      const rx = cy, rz = -sy;
      state.target[0] -= rx * dx * scale;
      state.target[2] -= rz * dx * scale;
      state.target[1] += dy * scale;
    }
    render();
  });
  const endDrag = () => { dragMode = null; };
  glCanvas.addEventListener('pointerup', endDrag);
  glCanvas.addEventListener('pointercancel', endDrag);
  glCanvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const factor = Math.exp(e.deltaY * 0.0012);
    state.distance = Math.max(1, Math.min(DATA.bounds.diagonal * 30 + 500, state.distance * factor));
    render();
  }, { passive: false });

  // Toolbar bindings
  document.querySelectorAll('[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const v = btn.getAttribute('data-view');
      if (v === 'iso') { state.yaw = Math.PI * 0.25; state.pitch = Math.PI * 0.19; }
      if (v === 'front') { state.yaw = 0; state.pitch = 0; }
      if (v === 'right') { state.yaw = Math.PI * 0.5; state.pitch = 0; }
      if (v === 'top') { state.yaw = 0; state.pitch = 1.51; }
      render();
    });
  });
  document.getElementById('fitBtn').addEventListener('click', () => {
    resetTargetAndFit();
    render();
  });
  const orthoBtn = document.getElementById('orthoBtn');
  orthoBtn.addEventListener('click', () => {
    state.ortho = !state.ortho;
    orthoBtn.setAttribute('aria-pressed', String(state.ortho));
    orthoBtn.textContent = state.ortho ? '正交投影' : '透視投影';
    render();
  });
  const wireBtn = document.getElementById('wireBtn');
  wireBtn.addEventListener('click', () => {
    state.wireframe = !state.wireframe;
    wireBtn.setAttribute('aria-pressed', String(state.wireframe));
    render();
  });
  const upBtn = document.getElementById('upBtn');
  upBtn.textContent = state.upAxis + '-up';
  upBtn.addEventListener('click', () => {
    state.upAxis = state.upAxis === 'Z' ? 'Y' : 'Z';
    upBtn.textContent = state.upAxis + '-up';
    resetTargetAndFit();
    render();
  });

  // Section plane controls
  const secToggleBtn = document.getElementById('secToggleBtn');
  const sectionBar = document.getElementById('sectionBar');
  const secRange = document.getElementById('secRange');
  const secLabel = document.getElementById('secLabel');
  const secFlipBtn = document.getElementById('secFlipBtn');

  function syncSectionUi() {
    secToggleBtn.setAttribute('aria-pressed', String(state.section.enabled));
    sectionBar.dataset.open = String(state.section.enabled);
    secRange.value = String(state.section.percent);
    secLabel.textContent = state.section.axis + ' ' + state.section.percent + '%';
    secFlipBtn.setAttribute('aria-pressed', String(state.section.inverted));
    document.querySelectorAll('[data-axis]').forEach((b) => {
      b.setAttribute('aria-pressed', String(b.getAttribute('data-axis') === state.section.axis));
    });
  }
  syncSectionUi();

  secToggleBtn.addEventListener('click', () => {
    state.section.enabled = !state.section.enabled;
    syncSectionUi();
    render();
  });
  document.querySelectorAll('[data-axis]').forEach((b) => {
    b.addEventListener('click', () => {
      state.section.axis = b.getAttribute('data-axis');
      syncSectionUi();
      render();
    });
  });
  secRange.addEventListener('input', () => {
    state.section.percent = Number(secRange.value);
    syncSectionUi();
    render();
  });
  secFlipBtn.addEventListener('click', () => {
    state.section.inverted = !state.section.inverted;
    syncSectionUi();
    render();
  });

  document.getElementById('showAllBtn').addEventListener('click', () => {
    state.hiddenIds.clear();
    renderPartList();
    render();
  });
  document.getElementById('partSearch').addEventListener('input', (e) => {
    state.search = e.target.value;
    renderPartList();
  });

  window.addEventListener('resize', render);
  renderPartList();
  render();
})();
</script>
</body>
</html>`;

  return new TextEncoder().encode(html);
}
