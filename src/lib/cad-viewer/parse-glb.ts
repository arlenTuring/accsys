import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import {
  computeBoundsFromPositions,
  computeVertexNormals,
  createEmptyBounds,
  extractCreaseEdges,
  mergeBounds,
  transformBounds,
} from './matrix';
import type {
  CadFormatKind,
  CadMeshPrototype,
  CadModel,
  CadOccurrence,
  CadTreeNode,
  Mat4Tuple,
} from './types';

const GLTF_MM_SCALE = 1000; // glTF 2.0 specification defines 1 unit = 1 meter -> convert to mm

function ensureProgressEventPolyfill() {
  if (typeof globalThis.ProgressEvent === 'undefined' && typeof globalThis.Event !== 'undefined') {
    class PolyfillProgressEvent extends Event {
      readonly lengthComputable: boolean;
      readonly loaded: number;
      readonly total: number;
      constructor(
        type: string,
        init?: { lengthComputable?: boolean; loaded?: number; total?: number },
      ) {
        super(type);
        this.lengthComputable = init?.lengthComputable ?? false;
        this.loaded = init?.loaded ?? 0;
        this.total = init?.total ?? 0;
      }
    }
    (globalThis as unknown as { ProgressEvent: typeof PolyfillProgressEvent }).ProgressEvent =
      PolyfillProgressEvent;
  }
}

function extractMaterialColor(mat: THREE.Material | THREE.Material[] | undefined): [number, number, number] {
  const m = Array.isArray(mat) ? mat[0] : mat;
  if (m && 'color' in m && m.color instanceof THREE.Color) {
    return [m.color.r, m.color.g, m.color.b];
  }
  return [0.74, 0.78, 0.84];
}

/**
 * Parses an in-memory `.glb` or `.gltf` ArrayBuffer into our unified `CadModel`,
 * deduplicating shared `BufferGeometry` objects as GPU-instanced prototypes.
 */
export async function parseGlbOrGltfBuffer(
  buffer: ArrayBuffer,
  fileName: string,
  format: Extract<CadFormatKind, 'glb' | 'gltf'> = 'glb',
): Promise<CadModel> {
  const t0 = performance.now();
  ensureProgressEventPolyfill();
  const loader = new GLTFLoader();

  const gltf = await new Promise<{ scene: THREE.Group }>((resolve, reject) => {
    loader.parse(
      buffer,
      '',
      (res) => resolve({ scene: res.scene }),
      (err) => reject(err instanceof Error ? err : new Error(String(err))),
    );
  });

  gltf.scene.updateMatrixWorld(true);

  const prototypes: Record<string, CadMeshPrototype> = {};
  const geomToProtoId = new Map<string, string>();
  const occurrences: CadOccurrence[] = [];
  let nodeSeq = 0;
  const nextNodeId = () => `gltf_node_${++nodeSeq}`;

  const scaleRoot = new THREE.Matrix4().makeScale(GLTF_MM_SCALE, GLTF_MM_SCALE, GLTF_MM_SCALE);

  const ensurePrototype = (mesh: THREE.Mesh): string | null => {
    const geom = mesh.geometry;
    const posAttr = geom.getAttribute('position');
    if (!posAttr || posAttr.count === 0) return null;

    const baseRgb = extractMaterialColor(mesh.material);
    const colorSignature = geom.getAttribute('color')
      ? 'vcol'
      : `${Math.round(baseRgb[0] * 255)}_${Math.round(baseRgb[1] * 255)}_${Math.round(baseRgb[2] * 255)}`;
    const cacheKey = `${geom.uuid}:${colorSignature}`;

    const cached = geomToProtoId.get(cacheKey);
    if (cached) return cached;

    const vCount = posAttr.count;
    const positions = new Float32Array(vCount * 3);
    for (let i = 0; i < vCount; i++) {
      positions[i * 3] = posAttr.getX(i);
      positions[i * 3 + 1] = posAttr.getY(i);
      positions[i * 3 + 2] = posAttr.getZ(i);
    }

    const indexAttr = geom.getIndex();
    let indices: Uint32Array;
    if (indexAttr) {
      indices = new Uint32Array(indexAttr.count);
      for (let i = 0; i < indexAttr.count; i++) {
        indices[i] = indexAttr.getX(i);
      }
    } else {
      indices = new Uint32Array(vCount);
      for (let i = 0; i < vCount; i++) indices[i] = i;
    }

    const normAttr = geom.getAttribute('normal');
    let normals: Float32Array;
    if (normAttr && normAttr.count === vCount) {
      normals = new Float32Array(vCount * 3);
      for (let i = 0; i < vCount; i++) {
        normals[i * 3] = normAttr.getX(i);
        normals[i * 3 + 1] = normAttr.getY(i);
        normals[i * 3 + 2] = normAttr.getZ(i);
      }
    } else {
      normals = computeVertexNormals(positions, indices);
    }

    const colAttr = geom.getAttribute('color');
    const colors = new Float32Array(vCount * 3);
    if (colAttr && colAttr.count === vCount) {
      for (let i = 0; i < vCount; i++) {
        colors[i * 3] = colAttr.getX(i);
        colors[i * 3 + 1] = colAttr.getY(i);
        colors[i * 3 + 2] = colAttr.getZ(i);
      }
    } else {
      for (let i = 0; i < vCount; i++) {
        colors[i * 3] = baseRgb[0];
        colors[i * 3 + 1] = baseRgb[1];
        colors[i * 3 + 2] = baseRgb[2];
      }
    }

    const protoId = `glb_proto_${Object.keys(prototypes).length + 1}`;
    prototypes[protoId] = {
      id: protoId,
      name: mesh.name || geom.name || `Mesh_${Object.keys(prototypes).length + 1}`,
      positions,
      normals,
      colors,
      indices,
      edgeSegments: extractCreaseEdges(positions, indices, 32),
      triangleCount: Math.floor(indices.length / 3),
      vertexCount: vCount,
      localBounds: computeBoundsFromPositions(positions),
    };
    geomToProtoId.set(cacheKey, protoId);
    return protoId;
  };

  const walkObject = (obj: THREE.Object3D, path: string[]): CadTreeNode | null => {
    const displayName =
      obj.name?.trim() ||
      (obj === gltf.scene
        ? fileName.replace(/\.[^.]+$/, '') || 'GLTF_Scene'
        : `Node_${nodeSeq + 1}`);

    const currentPath = [...path, displayName];

    if ((obj as THREE.Mesh).isMesh && obj.children.length === 0) {
      const mesh = obj as THREE.Mesh;
      const protoId = ensurePrototype(mesh);
      if (!protoId) return null;

      const worldMatThree = new THREE.Matrix4().multiplyMatrices(scaleRoot, mesh.matrixWorld);
      const worldMatrix = worldMatThree.toArray() as Mat4Tuple;
      const proto = prototypes[protoId];
      const worldBounds = transformBounds(proto.localBounds, worldMatrix);

      const nodeId = nextNodeId();
      const occId = `occ_${occurrences.length + 1}`;
      occurrences.push({
        id: occId,
        treeNodeId: nodeId,
        name: displayName,
        path: currentPath,
        prototypeId: protoId,
        worldMatrix,
        overrideColor: null,
        worldBounds,
      });

      return {
        id: nodeId,
        name: displayName,
        kind: 'part',
        occurrenceId: occId,
        occurrenceIds: [occId],
        children: [],
      };
    }

    const childNodes: CadTreeNode[] = [];
    const collectedOccIds: string[] = [];

    if ((obj as THREE.Mesh).isMesh) {
      const mesh = obj as THREE.Mesh;
      const protoId = ensurePrototype(mesh);
      if (protoId) {
        const worldMatThree = new THREE.Matrix4().multiplyMatrices(scaleRoot, mesh.matrixWorld);
        const worldMatrix = worldMatThree.toArray() as Mat4Tuple;
        const proto = prototypes[protoId];
        const worldBounds = transformBounds(proto.localBounds, worldMatrix);
        const leafNodeId = nextNodeId();
        const occId = `occ_${occurrences.length + 1}`;
        occurrences.push({
          id: occId,
          treeNodeId: leafNodeId,
          name: displayName,
          path: currentPath,
          prototypeId: protoId,
          worldMatrix,
          overrideColor: null,
          worldBounds,
        });
        childNodes.push({
          id: leafNodeId,
          name: displayName,
          kind: 'part',
          occurrenceId: occId,
          occurrenceIds: [occId],
          children: [],
        });
        collectedOccIds.push(occId);
      }
    }

    for (const child of obj.children) {
      const built = walkObject(child, currentPath);
      if (built) {
        childNodes.push(built);
        for (let oi = 0; oi < built.occurrenceIds.length; oi++) {
          collectedOccIds.push(built.occurrenceIds[oi]);
        }
      }
    }

    if (childNodes.length === 0) return null;
    if (obj === gltf.scene && childNodes.length === 1) {
      return childNodes[0];
    }

    return {
      id: nextNodeId(),
      name: displayName,
      kind: 'assembly',
      occurrenceId: null,
      occurrenceIds: collectedOccIds,
      children: childNodes,
    };
  };

  const rootNode = walkObject(gltf.scene, []);
  if (!rootNode || occurrences.length === 0) {
    throw new Error('此 GLB／glTF 檔案未包含可繪製的 3D 網格節點。');
  }

  const bounds =
    occurrences.length > 0
      ? mergeBounds(occurrences.map((o) => o.worldBounds))
      : createEmptyBounds();

  return {
    fileName,
    fileSizeBytes: buffer.byteLength,
    format,
    defaultUpAxis: 'Y',
    unitLabel: 'm (→mm)',
    rootNode,
    prototypes,
    occurrences,
    bounds,
    stats: {
      uniquePrototypeCount: Object.keys(prototypes).length,
      occurrenceCount: occurrences.length,
      totalTriangles: occurrences.reduce((acc, o) => acc + prototypes[o.prototypeId].triangleCount, 0),
      totalVertices: occurrences.reduce((acc, o) => acc + prototypes[o.prototypeId].vertexCount, 0),
      binarySkippedCount: 0,
      parseDurationMs: Math.max(1, Math.round(performance.now() - t0)),
    },
    warnings: [],
  };
}
