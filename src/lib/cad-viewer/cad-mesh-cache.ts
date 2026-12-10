import type {
  CadBoundingBox,
  CadFormatKind,
  CadMeshPrototype,
  CadModel,
  CadOccurrence,
  CadParseWarning,
  CadTreeNode,
  UpAxis,
} from './types';

const DB_NAME = 'accsys-cad-mesh-cache-v1';
const DB_VERSION = 1;
const STORE_MODELS = 'models';
const STORE_CHUNKS = 'chunks';

/** Only cache CAD files >= 16 MiB where WASM NURBS tessellation takes noticeable time. */
export const MIN_CACHEABLE_CAD_BYTES = 16 * 1024 * 1024;
/** Keep each IndexedDB binary record <= 32 MiB to stay well below Chromium's single-record structured-clone limit. */
const TARGET_IDB_CHUNK_BYTES = 32 * 1024 * 1024;
/** Retain up to 4 large tessellated CAD assemblies in local IndexedDB (automatic LRU eviction). */
const MAX_CACHED_MODELS = 4;
const CACHE_SCHEMA_REV = 'r2';

type PackedProtoDescriptor = {
  id: string;
  name: string;
  triangleCount: number;
  vertexCount: number;
  localBounds: CadBoundingBox;
  chunkIndex: number;
  posByteOffset: number;
  posFloatLen: number;
  normByteOffset: number;
  normFloatLen: number;
  colByteOffset: number;
  colFloatLen: number;
  idxByteOffset: number;
  idxUintLen: number;
  edgeByteOffset: number;
  edgeFloatLen: number;
};

type CachedModelRecord = {
  key: string;
  updatedAt: number;
  fileName: string;
  fileSizeBytes: number;
  format: CadFormatKind;
  defaultUpAxis: UpAxis;
  unitLabel: string;
  rootNode: CadTreeNode;
  occurrences: CadOccurrence[];
  bounds: CadBoundingBox;
  stats: CadModel['stats'];
  warnings: CadParseWarning[];
  chunkCount: number;
  protoDescriptors: PackedProtoDescriptor[];
};

function fnv1aHex(bytes: Uint8Array): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    h1 ^= b;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= b + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

/**
 * Computes a fast (< 3 ms) deterministic content fingerprint for multi-GB CAD Blobs
 * by hashing three 64 KiB windows (head, midpoint, tail) + exact byte size.
 */
export async function computeCadBlobFingerprint(file: Blob): Promise<string> {
  const size = file.size;
  const win = 64 * 1024;
  const midStart = Math.max(0, Math.floor(size / 2) - Math.floor(win / 2));
  const tailStart = Math.max(0, size - win);

  const [bHead, bMid, bTail] = await Promise.all([
    file.slice(0, Math.min(size, win)).arrayBuffer(),
    file.slice(midStart, Math.min(size, midStart + win)).arrayBuffer(),
    file.slice(tailStart, size).arrayBuffer(),
  ]);

  const hHead = fnv1aHex(new Uint8Array(bHead));
  const hMid = fnv1aHex(new Uint8Array(bMid));
  const hTail = fnv1aHex(new Uint8Array(bTail));
  return `cad:${CACHE_SCHEMA_REV}:${size}:${hHead}:${hMid}:${hTail}`;
}

function openCacheDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_MODELS)) {
          db.createObjectStore(STORE_MODELS, { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains(STORE_CHUNKS)) {
          db.createObjectStore(STORE_CHUNKS);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function idbGet<T>(
  db: IDBDatabase,
  storeName: string,
  key: IDBValidKey,
): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).get(key);
    req.onsuccess = () => resolve(req.result as T | undefined);
    req.onerror = () => reject(req.error);
  });
}

function idbGetAll<T>(db: IDBDatabase, storeName: string): Promise<T[]> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).getAll();
    req.onsuccess = () => resolve((req.result as T[]) ?? []);
    req.onerror = () => reject(req.error);
  });
}

/**
 * Reads a previously tessellated large CAD model from browser IndexedDB in ~0.5–1.5s.
 * Returns `null` on cache miss or if IndexedDB is unavailable.
 */
export async function readCachedCadModel(
  file: Blob,
  fileName: string,
  onProgress?: (label: string, percent?: number) => void,
): Promise<CadModel | null> {
  if (file.size < MIN_CACHEABLE_CAD_BYTES) return null;
  const db = await openCacheDb();
  if (!db) return null;

  try {
    const t0 = performance.now();
    const key = await computeCadBlobFingerprint(file);
    const meta = await idbGet<CachedModelRecord>(db, STORE_MODELS, key);
    if (!meta || !Array.isArray(meta.protoDescriptors) || meta.chunkCount <= 0) {
      return null;
    }

    onProgress?.(`正在從本機高速幾何快取載入 ${fileName}…`, 35);

    const chunkBuffers: ArrayBuffer[] = new Array(meta.chunkCount);
    for (let c = 0; c < meta.chunkCount; c++) {
      const buf = await idbGet<ArrayBuffer>(
        db,
        STORE_CHUNKS,
        `${key}:chunk:${c}`,
      );
      if (!buf) return null;
      chunkBuffers[c] = buf;
      if (meta.chunkCount > 2) {
        onProgress?.(
          `正在從本機高速幾何快取載入 ${fileName}（區塊 ${c + 1} / ${meta.chunkCount}）…`,
          35 + Math.round(((c + 1) / meta.chunkCount) * 55),
        );
      }
    }

    const prototypes: Record<string, CadMeshPrototype> = {};
    for (const d of meta.protoDescriptors) {
      const buf = chunkBuffers[d.chunkIndex];
      if (!buf) return null;
      prototypes[d.id] = {
        id: d.id,
        name: d.name,
        positions: new Float32Array(buf, d.posByteOffset, d.posFloatLen),
        normals: new Float32Array(buf, d.normByteOffset, d.normFloatLen),
        colors: new Float32Array(buf, d.colByteOffset, d.colFloatLen),
        indices: new Uint32Array(buf, d.idxByteOffset, d.idxUintLen),
        edgeSegments: new Float32Array(buf, d.edgeByteOffset, d.edgeFloatLen),
        triangleCount: d.triangleCount,
        vertexCount: d.vertexCount,
        localBounds: d.localBounds,
      };
    }

    // Touch LRU timestamp asynchronously
    void new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(STORE_MODELS, 'readwrite');
        tx.objectStore(STORE_MODELS).put({ ...meta, updatedAt: Date.now() });
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });

    return {
      fileName,
      fileSizeBytes: file.size,
      format: meta.format,
      defaultUpAxis: meta.defaultUpAxis,
      unitLabel: meta.unitLabel,
      rootNode: meta.rootNode,
      prototypes,
      occurrences: meta.occurrences,
      bounds: meta.bounds,
      stats: {
        ...meta.stats,
        parseDurationMs: Math.max(1, Math.round(performance.now() - t0)),
      },
      warnings: meta.warnings,
    };
  } catch {
    return null;
  } finally {
    db.close();
  }
}

/**
 * Persists a tessellated `CadModel` into IndexedDB in <= 32 MiB aligned binary chunks
 * and evicts older cached models beyond `MAX_CACHED_MODELS`.
 */
export async function writeCachedCadModel(
  file: Blob,
  model: CadModel,
): Promise<void> {
  if (file.size < MIN_CACHEABLE_CAD_BYTES) return;
  const db = await openCacheDb();
  if (!db) return;

  try {
    const key = await computeCadBlobFingerprint(file);
    const protoList = Object.values(model.prototypes);
    if (protoList.length === 0) return;

    const protoDescriptors: PackedProtoDescriptor[] = [];
    const chunks: ArrayBuffer[] = [];

    let pendingProtos: CadMeshPrototype[] = [];
    let pendingBytes = 0;

    const flushChunk = () => {
      if (pendingProtos.length === 0) return;
      const chunkIndex = chunks.length;
      const buf = new ArrayBuffer(pendingBytes);
      const u8 = new Uint8Array(buf);
      let byteOff = 0;

      const appendAligned32 = (arr: Float32Array | Uint32Array): number => {
        const start = byteOff;
        if (arr.byteLength > 0) {
          u8.set(
            new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength),
            start,
          );
          byteOff += arr.byteLength;
        }
        return start;
      };

      for (const p of pendingProtos) {
        const posByteOffset = appendAligned32(p.positions);
        const normByteOffset = appendAligned32(p.normals);
        const colByteOffset = appendAligned32(p.colors);
        const idxByteOffset = appendAligned32(p.indices);
        const edgeByteOffset = appendAligned32(p.edgeSegments);

        protoDescriptors.push({
          id: p.id,
          name: p.name,
          triangleCount: p.triangleCount,
          vertexCount: p.vertexCount,
          localBounds: p.localBounds,
          chunkIndex,
          posByteOffset,
          posFloatLen: p.positions.length,
          normByteOffset,
          normFloatLen: p.normals.length,
          colByteOffset,
          colFloatLen: p.colors.length,
          idxByteOffset,
          idxUintLen: p.indices.length,
          edgeByteOffset,
          edgeFloatLen: p.edgeSegments.length,
        });
      }

      chunks.push(buf);
      pendingProtos = [];
      pendingBytes = 0;
    };

    for (const p of protoList) {
      const pBytes =
        p.positions.byteLength +
        p.normals.byteLength +
        p.colors.byteLength +
        p.indices.byteLength +
        p.edgeSegments.byteLength;
      if (
        pendingProtos.length > 0 &&
        pendingBytes + pBytes > TARGET_IDB_CHUNK_BYTES
      ) {
        flushChunk();
      }
      pendingProtos.push(p);
      pendingBytes += pBytes;
    }
    flushChunk();

    // Evict older models beyond MAX_CACHED_MODELS - 1
    const existing = await idbGetAll<CachedModelRecord>(db, STORE_MODELS);
    const others = existing
      .filter((m) => m.key !== key)
      .sort((a, b) => b.updatedAt - a.updatedAt);
    const toEvict = others.slice(Math.max(0, MAX_CACHED_MODELS - 1));
    const prevSelf = existing.find((m) => m.key === key);

    for (const old of toEvict) {
      await new Promise<void>((resolve) => {
        const tx = db.transaction([STORE_MODELS, STORE_CHUNKS], 'readwrite');
        tx.objectStore(STORE_MODELS).delete(old.key);
        const cs = tx.objectStore(STORE_CHUNKS);
        for (let c = 0; c < old.chunkCount; c++) {
          cs.delete(`${old.key}:chunk:${c}`);
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
    }

    if (prevSelf && prevSelf.chunkCount > chunks.length) {
      await new Promise<void>((resolve) => {
        const tx = db.transaction(STORE_CHUNKS, 'readwrite');
        const cs = tx.objectStore(STORE_CHUNKS);
        for (let c = chunks.length; c < prevSelf.chunkCount; c++) {
          cs.delete(`${key}:chunk:${c}`);
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
    }

    // Write binary chunks one transaction per 32 MiB chunk to minimize peak IPC memory
    for (let c = 0; c < chunks.length; c++) {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_CHUNKS, 'readwrite');
        tx.objectStore(STORE_CHUNKS).put(chunks[c], `${key}:chunk:${c}`);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    }

    const record: CachedModelRecord = {
      key,
      updatedAt: Date.now(),
      fileName: model.fileName,
      fileSizeBytes: model.fileSizeBytes,
      format: model.format,
      defaultUpAxis: model.defaultUpAxis,
      unitLabel: model.unitLabel,
      rootNode: model.rootNode,
      occurrences: model.occurrences,
      bounds: model.bounds,
      stats: model.stats,
      warnings: model.warnings,
      chunkCount: chunks.length,
      protoDescriptors,
    };

    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_MODELS, 'readwrite');
      tx.objectStore(STORE_MODELS).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Best-effort cache; ignore storage quota or private-mode restrictions
  } finally {
    db.close();
  }
}
