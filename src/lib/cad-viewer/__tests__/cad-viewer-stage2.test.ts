import fs from 'node:fs';
import path from 'node:path';
import { strFromU8, unzipSync, zipSync } from 'fflate';
import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { exportCadModel } from '@/lib/cad-viewer/export-cad';
import {
  encodeStepString,
  formatStepReal,
} from '@/lib/cad-viewer/export-step';
import { loadCadModelFromBuffer, loadCadModelFromFile } from '@/lib/cad-viewer/load-cad-file';
import {
  decodeStepStringBody,
  parseFacetedStepBlob,
} from '@/lib/cad-viewer/parse-step-faceted';
import {
  cadPointToScenePoint,
  computeSectionClippingPlane,
  createCadMeasurement,
  getMeasurePointColor,
  getMeasureSegmentColor,
  scenePointToCadPoint,
  snapHitPointToTriangleVertex,
} from '@/lib/cad-viewer/measure-and-section';
import {
  buildSampleTuringDrive3dxmlBytes,
  SAMPLE_3DXML_FILENAME,
} from '@/lib/cad-viewer/sample-3dxml';
import { buildCsp } from '@/lib/security-headers';

function toExactBuffer(u8: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(u8.byteLength);
  copy.set(u8);
  return copy.buffer;
}

const OCCT_TESTFILES_DIR = path.join(
  process.cwd(),
  'node_modules',
  'occt-import-js',
  'test',
  'testfiles',
);

describe('3D CAD Viewer — Stage 2 (OpenCASCADE STEP/IGES, Measurements, Section Cut & 7-Format Export)', () => {
  it('decodes real multi-part STEP (.stp), inch-unit zipped STEP, IGES (.igs), and BREP (.brep) assemblies via OpenCASCADE WASM', async () => {
    // 1. Multi-part CAx-IF STEP AP203 assembly
    const stepBytes = fs.readFileSync(
      path.join(OCCT_TESTFILES_DIR, 'cax-if', 'as1_pe_203.stp'),
    );
    const stepModel = await loadCadModelFromBuffer(
      toExactBuffer(stepBytes),
      'as1_pe_203.stp',
    );
    expect(stepModel.format).toBe('step');
    expect(stepModel.defaultUpAxis).toBe('Z');
    expect(stepModel.stats.occurrenceCount).toBeGreaterThan(1);
    expect(stepModel.stats.totalTriangles).toBeGreaterThan(50);
    // True B-Rep face boundary edges extracted
    const stepProtos = Object.values(stepModel.prototypes);
    expect(stepProtos.some((p) => p.edgeSegments.length > 0)).toBe(true);

    // 2. Inch-unit STEP file wrapped inside a .zip archive -> normalized to millimetres (10 in = 254 mm or 1 in = 25.4 mm)
    const inchStepBytes = fs.readFileSync(
      path.join(OCCT_TESTFILES_DIR, 'cube-units', 'cube-in.step'),
    );
    const mmStepBytes = fs.readFileSync(
      path.join(OCCT_TESTFILES_DIR, 'cube-units', 'cube-mm.step'),
    );
    const zippedInchStep = zipSync({
      'vendor_cad/cube-in.step': new Uint8Array(inchStepBytes),
    });
    const inchModel = await loadCadModelFromBuffer(
      toExactBuffer(zippedInchStep),
      'vendor_cad_step.zip',
    );
    const mmModel = await loadCadModelFromBuffer(
      toExactBuffer(mmStepBytes),
      'cube-mm.step',
    );
    expect(inchModel.format).toBe('step');
    // Both inch and mm STEP cubes normalize to the exact same millimetre size!
    expect(inchModel.bounds.size[0]).toBeCloseTo(mmModel.bounds.size[0], 1);
    expect(inchModel.bounds.size[1]).toBeCloseTo(mmModel.bounds.size[1], 1);
    expect(inchModel.bounds.size[2]).toBeCloseTo(mmModel.bounds.size[2], 1);

    // 3. Real IGES (.igs) 10x10x10 mm solid
    const igesBytes = fs.readFileSync(
      path.join(OCCT_TESTFILES_DIR, 'cube-10x10mm', 'Cube 10x10.igs'),
    );
    const igesModel = await loadCadModelFromBuffer(
      toExactBuffer(igesBytes),
      'Cube 10x10.igs',
    );
    expect(igesModel.format).toBe('iges');
    expect(igesModel.bounds.size[0]).toBeCloseTo(10, 2);
    expect(igesModel.bounds.size[1]).toBeCloseTo(10, 2);
    expect(igesModel.bounds.size[2]).toBeCloseTo(10, 2);

    // 4. OpenCASCADE .brep assembly
    const brepBytes = fs.readFileSync(
      path.join(OCCT_TESTFILES_DIR, 'cax-if-brep', 'as1_pe_203.brep'),
    );
    const brepModel = await loadCadModelFromBuffer(
      toExactBuffer(brepBytes),
      'as1_pe_203.brep',
    );
    expect(brepModel.format).toBe('brep');
    expect(brepModel.stats.totalTriangles).toBeGreaterThan(50);
  }, 30_000);

  it('computes exact point-to-point measurements with vertex snapping and X/Y/Z dynamic section clipping planes', async () => {
    const sampleModel = await loadCadModelFromBuffer(
      toExactBuffer(buildSampleTuringDrive3dxmlBytes()),
      SAMPLE_3DXML_FILENAME,
    );

    // Z-up coordinate round-trip between CAD model space and Three.js scene space
    const cadPt: [number, number, number] = [120, -90, 45];
    const scenePt = cadPointToScenePoint(cadPt, 'Z');
    expect(scenePt).toEqual([120, 45, 90]);
    expect(scenePointToCadPoint(scenePt, 'Z')).toEqual(cadPt);

    // Vertex snapping on first occurrence triangle
    const firstOcc = sampleModel.occurrences[0];
    const proto = sampleModel.prototypes[firstOcc.prototypeId];
    const i0 = proto.indices[0];
    const cornerLocal: [number, number, number] = [
      proto.positions[i0 * 3],
      proto.positions[i0 * 3 + 1],
      proto.positions[i0 * 3 + 2],
    ];
    // Slightly jittered hit 0.6 mm away from the exact corner vertex snaps cleanly
    const nearCorner: [number, number, number] = [
      cornerLocal[0] + firstOcc.worldMatrix[12] + 0.35,
      cornerLocal[1] + firstOcc.worldMatrix[13] - 0.25,
      cornerLocal[2] + firstOcc.worldMatrix[14] + 0.2,
    ];
    const snappedRes = snapHitPointToTriangleVertex(
      nearCorner,
      proto,
      firstOcc.worldMatrix,
      0,
      2.5,
    );
    expect(snappedRes.snappedToVertex).toBe(true);
    expect(snappedRes.point[0]).toBeCloseTo(
      cornerLocal[0] + firstOcc.worldMatrix[12],
      4,
    );

    // Point-to-point Euclidean distance & dX/dY/dZ
    const meas = createCadMeasurement(
      'm1',
      'M1',
      [-120, -90, 0],
      [120, 90, 126],
      'Baseplate_L',
      'Sensor_Cap_R',
    );
    expect(meas.deltaMm).toEqual([240, 180, 126]);
    expect(meas.distanceMm).toBeCloseTo(Math.hypot(240, 180, 126), 4);

    // Consecutive snapped points and consecutive segments always cycle to distinct colors
    for (let i = 0; i < 25; i++) {
      expect(getMeasurePointColor(i)).not.toBe(getMeasurePointColor(i + 1));
      expect(getMeasureSegmentColor(i)).not.toBe(getMeasureSegmentColor(i + 1));
    }

    // Multi-point continuous measurement chain (P1 -> P2 -> P3) with colored metadata & cumulative mm sum
    const seg1 = createCadMeasurement(
      'meas_1',
      'L1',
      [0, 0, 0],
      [30, 40, 0],
      'Housing_A',
      'Bracket_B',
      {
        color: getMeasureSegmentColor(0),
        p1Label: 'P1',
        p2Label: 'P2',
        p1Color: getMeasurePointColor(0),
        p2Color: getMeasurePointColor(1),
      },
    );
    const seg2 = createCadMeasurement(
      'meas_2',
      'L2',
      [30, 40, 0],
      [30, 40, 120],
      'Bracket_B',
      'Cover_C',
      {
        color: getMeasureSegmentColor(1),
        p1Label: 'P2',
        p2Label: 'P3',
        p1Color: getMeasurePointColor(1),
        p2Color: getMeasurePointColor(2),
      },
    );
    expect(seg1.distanceMm).toBeCloseTo(50, 5);
    expect(seg2.distanceMm).toBeCloseTo(120, 5);
    expect(seg1.distanceMm + seg2.distanceMm).toBeCloseTo(170, 5);
    expect(seg1.color).not.toBe(seg2.color);
    expect(seg1.p1Color).not.toBe(seg1.p2Color);
    expect(seg2.p1Color).not.toBe(seg2.p2Color);

    // Dynamic Section Plane math at 50% along X (model X spans -120..+120 => cutCoordMm = 0)
    const sec50 = computeSectionClippingPlane(
      sampleModel.bounds,
      {
        enabled: true,
        axis: 'X',
        percent: 50,
        inverted: false,
        showPlaneHelper: true,
      },
      'Z',
    );
    expect(sec50.cutCoordMm).toBeCloseTo(0, 2);
    // Non-inverted X plane keeps x <= 0 (`normal = [-1, 0, 0]`, `normal · (-50,0,0) + c = +50 >= 0`)
    const keptVal =
      sec50.sceneNormal[0] * -50 +
      sec50.sceneNormal[1] * 0 +
      sec50.sceneNormal[2] * 0 +
      sec50.sceneConstant;
    const clippedVal =
      sec50.sceneNormal[0] * 50 +
      sec50.sceneNormal[1] * 0 +
      sec50.sceneNormal[2] * 0 +
      sec50.sceneConstant;
    expect(keptVal).toBeGreaterThan(0);
    expect(clippedVal).toBeLessThan(0);

    // Inverted X plane flips the kept half-space (`x >= 0` is kept)
    const secInv = computeSectionClippingPlane(
      sampleModel.bounds,
      {
        enabled: true,
        axis: 'X',
        percent: 50,
        inverted: true,
        showPlaneHelper: true,
      },
      'Z',
    );
    const invKept =
      secInv.sceneNormal[0] * 50 + secInv.sceneConstant;
    expect(invKept).toBeGreaterThan(0);
  });

  it('exports BOM-isolated assemblies across all 7 Stage 2 formats (GLB, STL, OBJ, PLY, 3MF, USDZ, A4 PDF) with round-trip geometry fidelity', async () => {
    const sampleModel = await loadCadModelFromBuffer(
      toExactBuffer(buildSampleTuringDrive3dxmlBytes()),
      '車頂光達支架_Assy.3dxml',
    );

    // Isolate the first sub-assembly (Baseplate + Gussets) to verify BOM filter propagation
    const subAssy = sampleModel.rootNode.children[0];
    const isolatedIds = new Set(subAssy.occurrenceIds);
    expect(isolatedIds.size).toBeGreaterThan(0);
    expect(isolatedIds.size).toBeLessThan(sampleModel.stats.occurrenceCount);

    // 1. GLB export & round-trip re-import
    const glbArt = await exportCadModel({
      format: 'glb',
      model: sampleModel,
      visibleOccurrenceIds: isolatedIds,
      upAxis: 'Z',
    });
    expect(glbArt.suggestedFileName).toBe('車頂光達支架_Assy.glb');
    const reimportedGlb = await loadCadModelFromBuffer(
      toExactBuffer(glbArt.bytes),
      glbArt.suggestedFileName,
    );
    expect(reimportedGlb.format).toBe('glb');
    expect(reimportedGlb.stats.occurrenceCount).toBe(isolatedIds.size);
    // Baseplate X width is 240 mm -> meter-scaled GLB round-trips back to 240 mm!
    expect(reimportedGlb.bounds.size[0]).toBeCloseTo(240, 1);

    // 2. Binary STL export & round-trip re-import
    const stlArt = await exportCadModel({
      format: 'stl',
      model: sampleModel,
      visibleOccurrenceIds: isolatedIds,
    });
    const stlDv = new DataView(toExactBuffer(stlArt.bytes));
    const stlTriCount = stlDv.getUint32(80, true);
    expect(84 + stlTriCount * 50).toBe(stlArt.bytes.byteLength);
    const reimportedStl = await loadCadModelFromBuffer(
      toExactBuffer(stlArt.bytes),
      stlArt.suggestedFileName,
    );
    expect(reimportedStl.format).toBe('stl');
    expect(reimportedStl.bounds.size[0]).toBeCloseTo(240, 1);

    // 3. Wavefront OBJ export & round-trip re-import
    const objArt = await exportCadModel({
      format: 'obj',
      model: sampleModel,
      visibleOccurrenceIds: isolatedIds,
    });
    const reimportedObj = await loadCadModelFromBuffer(
      toExactBuffer(objArt.bytes),
      objArt.suggestedFileName,
    );
    expect(reimportedObj.format).toBe('obj');
    expect(reimportedObj.stats.occurrenceCount).toBe(isolatedIds.size);
    expect(reimportedObj.bounds.size[0]).toBeCloseTo(240, 1);

    // 4. Binary Little-Endian PLY export (with RGB colors)
    const plyArt = await exportCadModel({
      format: 'ply',
      model: sampleModel,
      visibleOccurrenceIds: isolatedIds,
    });
    const plyHead = new TextDecoder('latin1').decode(
      plyArt.bytes.subarray(0, 512),
    );
    expect(plyHead).toContain('ply\nformat binary_little_endian 1.0');
    expect(plyHead).toContain('property uchar red');
    const endHeaderPos = plyHead.indexOf('end_header\n');
    expect(endHeaderPos).toBeGreaterThan(0);
    const headerEndIdx = endHeaderPos + 'end_header\n'.length;
    const vMatch = /element vertex (\d+)/.exec(plyHead);
    const fMatch = /element face (\d+)/.exec(plyHead);
    expect(vMatch).not.toBeNull();
    expect(fMatch).not.toBeNull();
    const expectedPlyBytes =
      headerEndIdx + Number(vMatch![1]) * 27 + Number(fMatch![1]) * 13;
    expect(plyArt.bytes.byteLength).toBe(expectedPlyBytes);

    // 5. Industrial 3MF OPC ZIP package export
    const threemfArt = await exportCadModel({
      format: '3mf',
      model: sampleModel,
      visibleOccurrenceIds: isolatedIds,
    });
    const threemfEntries = unzipSync(threemfArt.bytes);
    expect(threemfEntries['[Content_Types].xml']).toBeDefined();
    expect(threemfEntries['_rels/.rels']).toBeDefined();
    const modelXml = strFromU8(threemfEntries['3D/3dmodel.model']);
    expect(modelXml).toContain('unit="millimeter"');
    expect(modelXml).toContain('<basematerials id="1">');

    // 6. Apple Quick Look AR USDZ export
    const usdzArt = await exportCadModel({
      format: 'usdz',
      model: sampleModel,
      visibleOccurrenceIds: isolatedIds,
      upAxis: 'Z',
    });
    // USDZ is an uncompressed ZIP archive starting with PK\x03\x04
    expect(usdzArt.bytes[0]).toBe(0x50);
    expect(usdzArt.bytes[1]).toBe(0x4b);
    const usdzEntries = unzipSync(usdzArt.bytes);
    expect(Object.keys(usdzEntries).some((k) => k.endsWith('.usda') || k.endsWith('.usdc'))).toBe(true);

    // 7. Single-page A4 Engineering Inspection Report PDF (with Chinese filename & measurements)
    const sampleMeas = createCadMeasurement(
      'm1',
      'M1',
      [-120, 0, 0],
      [120, 0, 0],
      '底座平板',
      '底座平板',
    );
    const pdfArt = await exportCadModel({
      format: 'pdf',
      model: sampleModel,
      visibleOccurrenceIds: isolatedIds,
      measurements: [sampleMeas],
    });
    expect(pdfArt.suggestedFileName).toBe('車頂光達支架_Assy-inspection-report.pdf');
    const parsedPdf = await PDFDocument.load(pdfArt.bytes);
    expect(parsedPdf.getPageCount()).toBe(1);
    const { width, height } = parsedPdf.getPage(0).getSize();
    expect(width).toBeCloseTo(595.28, 1);
    expect(height).toBeCloseTo(841.89, 1);
  });

  it('exports .stp and .step (ISO 10303-214 STEP AP214) with CJK Unicode names, BOM assembly hierarchy, RGB colors, and 1:1 mm OpenCASCADE round-trip fidelity', async () => {
    // Verify strict ISO 10303-21 REAL and \X2\...\X0\ string formatting edge cases
    expect(formatStepReal(0)).toBe('0.');
    expect(formatStepReal(-0)).toBe('0.');
    expect(formatStepReal(240)).toBe('240.');
    expect(formatStepReal(1e-6)).toBe('1.E-6');
    expect(formatStepReal(-2.5e-5)).toBe('-2.5E-5');
    expect(encodeStepString("毫米波'A\\B")).toBe(
      "'\\X2\\6BEB7C736CE2\\X0\\''A\\\\B'",
    );

    const sampleModel = await loadCadModelFromBuffer(
      toExactBuffer(buildSampleTuringDrive3dxmlBytes()),
      '車頂光達支架_Assy.3dxml',
    );
    // Assign a CJK BOM part name to verify ISO 10303-21 \X2\...\X0\ round-trip decoding in OpenCASCADE
    sampleModel.occurrences[0].name = '毫米波雷達_鋁合金底座';
    const subAssy = sampleModel.rootNode.children[0];
    const isolatedIds = new Set(subAssy.occurrenceIds);

    // 1. BOM-isolated .stp export -> OpenCASCADE ReadStepFile round-trip
    let lastProgress = 0;
    const stpArt = await exportCadModel({
      format: 'stp',
      model: sampleModel,
      visibleOccurrenceIds: isolatedIds,
      onProgress: (pct) => {
        lastProgress = pct;
      },
    });
    expect(lastProgress).toBe(100);
    expect(stpArt.extension).toBe('stp');
    expect(stpArt.mimeType).toBe('application/step');
    expect(stpArt.suggestedFileName).toBe('車頂光達支架_Assy.stp');
    expect(stpArt.blob?.size).toBe(stpArt.bytes.byteLength);

    const stpText = strFromU8(stpArt.bytes);
    expect(stpText.startsWith('ISO-10303-21;\nHEADER;')).toBe(true);
    expect(stpText).toContain(
      "FILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'));",
    );
    expect(stpText).toContain('\\X2\\');
    expect(stpText.trimEnd().endsWith('END-ISO-10303-21;')).toBe(true);

    const reimportedStp = await loadCadModelFromBuffer(
      toExactBuffer(stpArt.bytes),
      stpArt.suggestedFileName,
    );
    expect(reimportedStp.format).toBe('step');
    expect(reimportedStp.stats.occurrenceCount).toBe(isolatedIds.size);
    expect(reimportedStp.bounds.size[0]).toBeCloseTo(240, 1);

    // Verify Chinese part names round-trip cleanly without mojibake
    const expectedChinesePartName = sampleModel.occurrences.find((o) =>
      isolatedIds.has(o.id),
    )!.name;
    expect(
      reimportedStp.occurrences.some((o) => o.name === expectedChinesePartName),
    ).toBe(true);

    // 2. Full multi-part assembly .step export -> OpenCASCADE ReadStepFile round-trip
    const stepArt = await exportCadModel({
      format: 'step',
      model: sampleModel,
    });
    expect(stepArt.extension).toBe('step');
    expect(stepArt.suggestedFileName).toBe('車頂光達支架_Assy.step');

    const reimportedStep = await loadCadModelFromBuffer(
      toExactBuffer(stepArt.bytes),
      stepArt.suggestedFileName,
    );
    expect(reimportedStep.format).toBe('step');
    expect(reimportedStep.stats.occurrenceCount).toBe(
      sampleModel.stats.occurrenceCount,
    );
    expect(reimportedStep.bounds.size[0]).toBeCloseTo(
      sampleModel.bounds.size[0],
      1,
    );
    expect(reimportedStep.bounds.size[1]).toBeCloseTo(
      sampleModel.bounds.size[1],
      1,
    );
    expect(reimportedStep.bounds.size[2]).toBeCloseTo(
      sampleModel.bounds.size[2],
      1,
    );

    // 3. Single-part .step export (direct single PRODUCT without redundant wrapper assembly)
    const singleId = new Set([sampleModel.occurrences[0].id]);
    const singleStepArt = await exportCadModel({
      format: 'step',
      model: sampleModel,
      visibleOccurrenceIds: singleId,
    });
    const reimportedSingle = await loadCadModelFromBuffer(
      toExactBuffer(singleStepArt.bytes),
      singleStepArt.suggestedFileName,
    );
    expect(reimportedSingle.stats.occurrenceCount).toBe(1);
    expect(reimportedSingle.occurrences[0].name).toBe(
      sampleModel.occurrences[0].name,
    );

    // 4. Streaming Blob.slice() faceted STEP parser (`parseFacetedStepBlob`) — used for >64 MB / multi-GB .step/.stp files
    expect(decodeStepStringBody("\\X2\\6BEB7C736CE2\\X0\\''A\\\\B")).toBe(
      "毫米波'A\\B",
    );
    const streamedStepModel = await parseFacetedStepBlob(
      stepArt.blob!,
      '車頂光達支架_Assy.step',
    );
    expect(streamedStepModel.format).toBe('step');
    expect(streamedStepModel.stats.occurrenceCount).toBe(
      sampleModel.stats.occurrenceCount,
    );
    expect(streamedStepModel.stats.totalTriangles).toBe(
      sampleModel.stats.totalTriangles,
    );
    expect(streamedStepModel.bounds.size[0]).toBeCloseTo(
      sampleModel.bounds.size[0],
      1,
    );
    expect(
      streamedStepModel.occurrences.some(
        (o) => o.name === '毫米波雷達_鋁合金底座',
      ),
    ).toBe(true);

    // 5. Verify Chromium NotReadableError is translated into clear Traditional Chinese guidance
    const brokenBlob = {
      size: 1024,
      slice() {
        return {
          async arrayBuffer(): Promise<ArrayBuffer> {
            const err = new Error(
              'The requested file could not be read, typically due to permission problems that have occurred after a reference to a file was acquired.',
            );
            err.name = 'NotReadableError';
            throw err;
          },
        };
      },
    } as unknown as Blob;

    await expect(
      loadCadModelFromFile(brokenBlob, 'T4_20260407.step'),
    ).rejects.toThrow(/瀏覽器無法讀取「T4_20260407\.step」/);
  });

  it('scopes wasm-unsafe-eval strictly to routes opting into allowWasm without loosening global production CSP', async () => {
    const defaultProdCsp = buildCsp('nonce-1', false);
    expect(defaultProdCsp).not.toContain('wasm-unsafe-eval');
    expect(defaultProdCsp).not.toContain('unsafe-eval');

    const cadViewerProdCsp = buildCsp('nonce-1', false, { allowWasm: true });
    expect(cadViewerProdCsp).toContain("'wasm-unsafe-eval'");
    // script-src must NOT include bare JS 'unsafe-eval' or 'unsafe-inline' tokens
    const tokens = cadViewerProdCsp
      .split('; ')
      .find((d) => d.startsWith('script-src'))!
      .split(/\s+/);
    expect(tokens).toContain("'wasm-unsafe-eval'");
    expect(tokens).not.toContain("'unsafe-eval'");
    expect(tokens).not.toContain("'unsafe-inline'");

    // Regression: SPA <Link> navigation from /dashboard or /tools into /tools/3d-viewer
    // retains the initial HTML document CSP, so proxy() must attach 'wasm-unsafe-eval'
    // to app HTML documents while keeping /api/* free of it.
    const { NextRequest } = await import('next/server');
    const { proxy } = await import('@/proxy');
    const cookie = { cookie: '__Host-accsys_sid=test-session' };
    const landingRes = proxy(
      new NextRequest('https://accsys.turing-drive.org/tools', { headers: cookie }),
    );
    const landingTokens = landingRes.headers
      .get('content-security-policy')!
      .split('; ')
      .find((d) => d.startsWith('script-src'))!
      .split(/\s+/);
    expect(landingTokens).toContain("'wasm-unsafe-eval'");
    expect(landingTokens).not.toContain("'unsafe-eval'");

    const apiRes = proxy(
      new NextRequest('https://accsys.turing-drive.org/api/ai-chat/send', { headers: cookie }),
    );
    expect(apiRes.headers.get('content-security-policy')).not.toContain('wasm-unsafe-eval');

    // Regression: Emscripten embind in upstream occt-import-js uses `newFunc(Function, ...)`
    // unless `DYNAMIC_EXECUTION=0` closures are used, which triggers Chrome CSP
    // `Evaluating a string as JavaScript violates Content Security Policy` in production
    // where `'unsafe-eval'` is intentionally disallowed. Verify our vendored loader
    // decodes a real STEP assembly under V8 `--disallow-code-generation-from-strings`.
    const { execFileSync } = await import('node:child_process');
    const stepSamplePath = path.join(OCCT_TESTFILES_DIR, 'cax-if', 'as1_pe_203.stp');
    const loaderPath = path.join(process.cwd(), 'public', 'occt-import-js.js');
    const out = execFileSync(
      process.execPath,
      [
        '--disallow-code-generation-from-strings',
        '-e',
        `const fs=require('fs');const occt=require(${JSON.stringify(loaderPath)});` +
          `occt().then(m=>{const r=m.ReadStepFile(new Uint8Array(fs.readFileSync(${JSON.stringify(stepSamplePath)})),null);` +
          `console.log(JSON.stringify({ok:r.success,meshes:r.meshes.length}));process.exit(0);})` +
          `.catch(e=>{console.error(e);process.exit(1);});`,
      ],
      { encoding: 'utf8', timeout: 15000 },
    );
    expect(JSON.parse(out.trim())).toEqual({ ok: true, meshes: 18 });
  }, 20_000);
});
