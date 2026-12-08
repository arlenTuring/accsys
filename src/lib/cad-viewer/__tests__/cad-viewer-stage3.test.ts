import fs from 'node:fs';
import path from 'node:path';
import { zipSync } from 'fflate';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  canPreviewInBrowser,
  isCadAttachmentMime,
} from '@/lib/attachments/policy';
import {
  sanitizeFileName,
  sniffAllowedType,
} from '@/lib/attachments/validate';
import {
  exportCadModel,
  exportModelToStandaloneHtml,
} from '@/lib/cad-viewer/export-cad';
import { serializeSafeJsonForScriptTag } from '@/lib/cad-viewer/export-standalone-html';
import {
  loadCadModelFromBuffer,
  loadCadModelFromFile,
  MAX_CAD_FILE_BYTES,
  unzipBlobRandomAccess,
} from '@/lib/cad-viewer/load-cad-file';
import { parseObjBlob } from '@/lib/cad-viewer/parse-stl-obj';
import { createCadMeasurement } from '@/lib/cad-viewer/measure-and-section';
import {
  buildSampleTuringDrive3dxmlBytes,
  SAMPLE_3DXML_FILENAME,
} from '@/lib/cad-viewer/sample-3dxml';
import {
  createCadShareToken,
  verifyCadShareToken,
} from '@/lib/cad-viewer/share-token';

// Hoisted mocks for testing RBAC + ClamAV guards in Stage 3 server actions
const mockState = vi.hoisted(() => ({
  employee: null as null | { id: string; role: 'staff' | 'accounting' | 'admin' },
  canRead: false,
  featureGate: { ok: true } as
    | { ok: true }
    | { ok: false; flag: 'tools_workbench'; error: string },
  attachmentRow: null as null | {
    id: string;
    formType: string;
    formId: string;
    fileName: string;
    fileSizeBytes: number;
    mimeType: string;
    scanStatus: string;
  },
  customFormRow: null as null | {
    key: string;
    name: string;
    formNumber: string | null;
  },
}));

vi.mock('@/lib/auth/current-employee', () => ({
  getCurrentEmployee: async () => mockState.employee,
}));

vi.mock('@/lib/authz/forms', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/authz/forms')>();
  return {
    ...actual,
    canReadForm: async () => mockState.canRead,
  };
});

vi.mock('@/lib/feature-flags/assert-path', () => ({
  checkFeatureEnabledForAttachmentId: async () => mockState.featureGate,
}));

vi.mock('@/lib/db', () => ({
  getDb: () => ({
    select: (fields?: Record<string, unknown>) => {
      const isCustomFormQuery = Boolean(fields && 'key' in fields);
      const chain = {
        from: () => chain,
        innerJoin: () => chain,
        where: () => chain,
        limit: async () => {
          if (isCustomFormQuery) {
            return mockState.customFormRow ? [mockState.customFormRow] : [];
          }
          return mockState.attachmentRow ? [mockState.attachmentRow] : [];
        },
      };
      return chain;
    },
  }),
}));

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

const TEST_ATTACHMENT_ID = '3fa85f64-5717-4562-b3fc-2c963f66afa6';
const TEST_FORM_ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const TEST_EMPLOYEE_ID = '11111111-2222-4333-8444-555555555555';

describe('3D CAD Viewer — Stage 3 (Offline Standalone HTML, ClamAV CAD Sniffing & Secure Share Links)', () => {
  beforeEach(() => {
    mockState.employee = null;
    mockState.canRead = false;
    mockState.featureGate = { ok: true };
    mockState.attachmentRow = null;
    mockState.customFormRow = null;
  });

  it('exports a zero-CDN, CSP-isolated standalone 3D HTML package with XSS-safe script JSON and intact binary geometry buffers', async () => {
    const sampleBytes = buildSampleTuringDrive3dxmlBytes();
    const model = await loadCadModelFromBuffer(
      toExactBuffer(sampleBytes),
      SAMPLE_3DXML_FILENAME,
    );

    // Inject hostile XSS sequences into fileName, occurrence names, and measurement label to verify escaping
    const poisonedModel = {
      ...model,
      fileName: 'Gearbox_</script><img src=x onerror=alert(1)>.3dxml',
      occurrences: model.occurrences.map((occ, idx) =>
        idx === 0
          ? {
              ...occ,
              name: 'Shaft <!-- </script><script>alert("xss")</script> -->',
            }
          : occ,
      ),
    };

    const m1 = createCadMeasurement(
      'meas-1',
      'M1</script>',
      [0, 0, 0],
      [42.5, 10, -5],
      'Base</script>',
      'Shaft',
    );

    const exported = await exportCadModel({
      format: 'html',
      model: poisonedModel,
      upAxis: 'Z',
      sectionPlane: {
        enabled: true,
        axis: 'Y',
        percent: 45,
        inverted: true,
        showPlaneHelper: true,
      },
      measurements: [m1],
    });

    expect(exported.mimeType).toBe('text/html;charset=utf-8');
    expect(exported.suggestedFileName).toMatch(/-3d-viewer\.html$/);
    const html = new TextDecoder().decode(exported.bytes);

    // 1. Offline-first & zero external network / CDN isolation
    expect(html).toContain("connect-src 'none'");
    expect(html).not.toMatch(/https?:\/\//i);

    // 2. Hostile </script> or <!-- sequences inside JSON must be escaped so <script id="cad-payload"> cannot break out
    const scriptMatch =
      /<script id="cad-payload" type="application\/json">([\s\S]*?)<\/script>/.exec(
        html,
      );
    expect(scriptMatch).not.toBeNull();
    const rawJsonBlock = scriptMatch![1];
    expect(rawJsonBlock).not.toContain('</script>');
    expect(rawJsonBlock).not.toContain('<!--');

    // JSON.parse recovers the exact original strings losslessly
    const parsedPayload = JSON.parse(rawJsonBlock) as {
      version: number;
      fileName: string;
      upAxis: string;
      totalParts: number;
      initialSection: {
        enabled: boolean;
        axis: string;
        percent: number;
        inverted: boolean;
      };
      parts: Array<{
        id: string;
        name: string;
        vCount: number;
        tCount: number;
        posOffset: number;
        normOffset: number;
        colOffset: number;
        idxOffset: number;
      }>;
      measurements: Array<{ label: string; distanceMm: number }>;
      binaryBase64: string;
    };

    expect(parsedPayload.fileName).toBe(
      'Gearbox_</script><img src=x onerror=alert(1)>.3dxml',
    );
    expect(parsedPayload.parts[0].name).toBe(
      'Shaft <!-- </script><script>alert("xss")</script> -->',
    );
    expect(parsedPayload.initialSection).toEqual({
      enabled: true,
      axis: 'Y',
      percent: 45,
      inverted: true,
    });
    expect(parsedPayload.measurements).toHaveLength(1);
    expect(parsedPayload.measurements[0].label).toBe('M1</script>');

    // 3. Binary Base64 decodes cleanly and every part's typed-array views align & match geometry counts
    const decodedBin = Buffer.from(parsedPayload.binaryBase64, 'base64');
    expect(parsedPayload.parts.length).toBe(model.stats.occurrenceCount);

    const ab = toExactBuffer(new Uint8Array(decodedBin));
    for (const part of parsedPayload.parts) {
      expect(part.posOffset % 4).toBe(0);
      expect(part.normOffset % 4).toBe(0);
      expect(part.colOffset % 4).toBe(0);
      expect(part.idxOffset % 4).toBe(0);
      const pos = new Float32Array(ab, part.posOffset, part.vCount * 3);
      const indices = new Uint32Array(ab, part.idxOffset, part.tCount * 3);
      expect(Number.isFinite(pos[0])).toBe(true);
      expect(indices[0]).toBeLessThan(part.vCount);
    }

    // 4. Direct helper test for U+2028 / U+2029 line separator escaping & visibleOccurrenceIds filtering
    const escapedLineSeps = serializeSafeJsonForScriptTag({
      note: 'a\u2028b\u2029c<&>',
    });
    expect(escapedLineSeps).toContain('\\u2028');
    expect(escapedLineSeps).toContain('\\u2029');
    expect(escapedLineSeps).not.toContain('<');
    expect(escapedLineSeps).not.toContain('>');

    const firstOccId = model.occurrences[0].id;
    const singlePartHtmlBytes = exportModelToStandaloneHtml({
      model,
      visibleOccurrenceIds: new Set([firstOccId]),
    });
    const singlePartHtml = new TextDecoder().decode(singlePartHtmlBytes);
    expect(singlePartHtml).toContain('"totalParts":1');
  });

  it('sniffs genuine 3D CAD magic bytes (.3dxml, STEP, IGES, GLB, binary/ASCII STL) and rejects polyglot or malformed files', async () => {
    // 1. Dassault .3dxml ZIP archive & uncompressed XML .3dxml
    const sample3dxmlZip = buildSampleTuringDrive3dxmlBytes();
    expect(sniffAllowedType(sample3dxmlZip)).toBe('application/vnd.3dxml');

    const rawXml3dxml = new TextEncoder().encode(
      '<?xml version="1.0" encoding="utf-8"?>\n<Model_3dxml xmlns="http://www.3ds.com/xsd/3DXML"><Header/></Model_3dxml>',
    );
    expect(sniffAllowedType(rawXml3dxml)).toBe('application/vnd.3dxml');

    // Generic ZIP without Manifest.xml / .3dxml / .3drep / OOXML must NOT pass
    const genericZip = zipSync({
      'readme.txt': new TextEncoder().encode('hello world'),
    });
    expect(sniffAllowedType(genericZip)).toBeNull();

    // 2. Real ISO-10303-21 STEP (.stp)
    const stepBytes = new Uint8Array(
      fs.readFileSync(path.join(OCCT_TESTFILES_DIR, 'cax-if', 'as1_pe_203.stp')),
    );
    expect(sniffAllowedType(stepBytes)).toBe('model/step');

    // STEP XSS polyglot containing <script> or <html> must be rejected!
    const stepPolyglot = new TextEncoder().encode(
      'ISO-10303-21;\nHEADER;\n/* <script>alert(1)</script> */\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;',
    );
    expect(sniffAllowedType(stepPolyglot)).toBeNull();

    // 3. Real IGES (.igs) 80-column card format
    const igesBytes = new Uint8Array(
      fs.readFileSync(path.join(OCCT_TESTFILES_DIR, 'cube-10x10mm', 'Cube 10x10.igs')),
    );
    expect(sniffAllowedType(igesBytes)).toBe('model/iges');

    // 4. Binary GLB v2 & Binary STL generated from real model
    const model = await loadCadModelFromBuffer(
      toExactBuffer(sample3dxmlZip),
      SAMPLE_3DXML_FILENAME,
    );
    const glbExport = await exportCadModel({ format: 'glb', model });
    expect(sniffAllowedType(glbExport.bytes)).toBe('model/gltf-binary');

    // Tampered GLB declared length -> rejected
    const corruptedGlb = new Uint8Array(glbExport.bytes);
    corruptedGlb[8] ^= 0xff;
    expect(sniffAllowedType(corruptedGlb)).toBeNull();

    const binaryStlExport = await exportCadModel({ format: 'stl', model });
    expect(sniffAllowedType(binaryStlExport.bytes)).toBe('model/stl');

    // Tampered binary STL with NaN float in first normal -> rejected
    const nanStl = new Uint8Array(binaryStlExport.bytes);
    new DataView(nanStl.buffer).setFloat32(84, Number.NaN, true);
    expect(sniffAllowedType(nanStl)).toBeNull();

    // ASCII STL positive & HTML-polyglot negative
    const asciiStl = new TextEncoder().encode(
      [
        'solid bracket',
        '  facet normal 0 0 1',
        '    outer loop',
        '      vertex 0 0 0',
        '      vertex 10 0 0',
        '      vertex 0 10 0',
        '    endloop',
        '  endfacet',
        'endsolid bracket',
      ].join('\n'),
    );
    expect(sniffAllowedType(asciiStl)).toBe('model/stl');

    const asciiStlPolyglot = new TextEncoder().encode(
      'solid <html>\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid',
    );
    expect(sniffAllowedType(asciiStlPolyglot)).toBeNull();

    // 5. Policy & filename sanitization guarantees (never previewed raw inline on app origin)
    const cadMimes = [
      'application/vnd.3dxml',
      'model/step',
      'model/iges',
      'model/gltf-binary',
      'model/stl',
    ] as const;
    for (const mime of cadMimes) {
      expect(isCadAttachmentMime(mime)).toBe(true);
      expect(canPreviewInBrowser(mime)).toBe(false);
    }

    expect(sanitizeFileName('../../Housing_v2.STP', 'model/step')).toBe(
      'Housing_v2.STP',
    );
    expect(sanitizeFileName('evil.html', 'application/vnd.3dxml')).toBe(
      'evil.html.3dxml',
    );
  });

  it('signs and verifies HMAC-SHA256 expiring share tokens, clamping section percentages and rejecting expired or tampered tokens', () => {
    const testEnv = {
      NODE_ENV: 'production',
      CAD_SHARE_SECRET: 'stage3-unit-test-hmac-secret-32bytes!!',
    };
    const now = 1_765_000_000_000;

    const { token, exp } = createCadShareToken({
      source: { kind: 'attachment', attachmentId: TEST_ATTACHMENT_ID },
      createdByEmployeeId: TEST_EMPLOYEE_ID,
      ttlMs: 3_600_000,
      now,
      env: testEnv,
      preset: {
        upAxis: 'Z',
        orthographic: true,
        showEdges: false,
        wireframe: true,
        sectionEnabled: true,
        sectionAxis: 'X',
        sectionPercent: 185, // Should clamp to 100
        sectionInverted: false,
      },
    });

    expect(exp).toBe(now + 3_600_000);

    const verified = verifyCadShareToken(token, {
      now: now + 60_000,
      env: testEnv,
    });
    expect(verified.ok).toBe(true);
    if (!verified.ok) throw new Error('expected token to verify');
    expect(verified.payload.source).toEqual({
      kind: 'attachment',
      attachmentId: TEST_ATTACHMENT_ID,
    });
    expect(verified.payload.createdByEmployeeId).toBe(TEST_EMPLOYEE_ID);
    expect(verified.payload.preset?.orthographic).toBe(true);
    expect(verified.payload.preset?.wireframe).toBe(true);
    expect(verified.payload.preset?.sectionPercent).toBe(100);

    // Expired token
    const expired = verifyCadShareToken(token, {
      now: now + 3_600_001,
      env: testEnv,
    });
    expect(expired).toEqual({ ok: false, reason: 'expired' });

    // Tampered signature
    const [rawPayload, rawSig] = token.split('.');
    const flippedChar = rawSig[0] === 'A' ? 'B' : 'A';
    const tamperedSig = `${rawPayload}.${flippedChar}${rawSig.slice(1)}`;
    expect(verifyCadShareToken(tamperedSig, { now, env: testEnv })).toEqual({
      ok: false,
      reason: 'invalid_signature',
    });

    // Wrong secret
    expect(
      verifyCadShareToken(token, {
        now,
        env: {
          NODE_ENV: 'production',
          CAD_SHARE_SECRET: 'different-secret-key-must-fail-check',
        },
      }),
    ).toEqual({
      ok: false,
      reason: 'invalid_signature',
    });

    // Missing secret in production fails closed
    expect(
      verifyCadShareToken(token, {
        now,
        env: { NODE_ENV: 'production' },
      }),
    ).toEqual({
      ok: false,
      reason: 'missing_secret',
    });

    // Tampered payload with original signature
    const forgedPayload = Buffer.from(
      JSON.stringify({
        v: 1,
        source: {
          kind: 'attachment',
          attachmentId: '00000000-0000-4000-8000-000000000000',
        },
        createdByEmployeeId: TEST_EMPLOYEE_ID,
        exp: now + 7_200_000,
      }),
    ).toString('base64url');
    expect(
      verifyCadShareToken(`${forgedPayload}.${rawSig}`, { now, env: testEnv }),
    ).toEqual({
      ok: false,
      reason: 'invalid_signature',
    });
  });

  it('enforces authentication, target-document RBAC (canReadForm), and ClamAV clean verdict when resolving attachments and share links', async () => {
    const {
      createCadViewerShareLinkAction,
      resolveCadViewerAttachmentMetaAction,
      resolveCadViewerShareTokenAction,
    } = await import('@/lib/cad-viewer/actions');

    // 1. Unauthenticated caller is blocked
    const unauth = await resolveCadViewerAttachmentMetaAction(TEST_ATTACHMENT_ID);
    expect(unauth.ok).toBe(false);

    // 2. Authenticated employee WITHOUT read access to target form is blocked
    mockState.employee = { id: TEST_EMPLOYEE_ID, role: 'staff' };
    mockState.canRead = false;
    mockState.attachmentRow = {
      id: TEST_ATTACHMENT_ID,
      formType: 'custom',
      formId: TEST_FORM_ID,
      fileName: 'Assembly.stp',
      fileSizeBytes: 24576,
      mimeType: 'model/step',
      scanStatus: 'clean',
    };
    const forbidden = await resolveCadViewerAttachmentMetaAction(TEST_ATTACHMENT_ID);
    expect(forbidden.ok).toBe(false);

    const forbiddenShare = await createCadViewerShareLinkAction({
      attachmentId: TEST_ATTACHMENT_ID,
      ttlHours: 24,
    });
    expect(forbiddenShare.ok).toBe(false);

    // 3. Authorized employee on infected / pending ClamAV attachment is blocked
    mockState.canRead = true;
    mockState.attachmentRow.scanStatus = 'infected';
    const infected = await resolveCadViewerAttachmentMetaAction(TEST_ATTACHMENT_ID);
    expect(infected.ok).toBe(false);
    if (!infected.ok) {
      expect(infected.error).toContain('安全掃描');
    }

    // 4. Non-CAD attachment (e.g. PDF) is rejected by the 3D viewer action
    mockState.attachmentRow.scanStatus = 'clean';
    mockState.attachmentRow.mimeType = 'application/pdf';
    const nonCad = await resolveCadViewerAttachmentMetaAction(TEST_ATTACHMENT_ID);
    expect(nonCad.ok).toBe(false);

    // 5. Authorized employee + clean CAD attachment succeeds, mints share link, and resolves back-link to /f/[key]/[id]
    mockState.attachmentRow.mimeType = 'model/step';
    mockState.customFormRow = {
      key: 'mold-tooling-review',
      name: '模具圖面審核單',
      formNumber: 'MOLD-2026-0088',
    };

    const resolvedMeta = await resolveCadViewerAttachmentMetaAction(TEST_ATTACHMENT_ID);
    expect(resolvedMeta).toEqual({
      ok: true,
      source: {
        attachmentId: TEST_ATTACHMENT_ID,
        fileName: 'Assembly.stp',
        fileSizeBytes: 24576,
        mimeType: 'model/step',
        downloadUrl: `/api/attachments/${TEST_ATTACHMENT_ID}`,
        backHref: `/f/mold-tooling-review/${TEST_FORM_ID}`,
        backLabel: '返回單據 MOLD-2026-0088',
      },
    });

    const minted = await createCadViewerShareLinkAction({
      attachmentId: TEST_ATTACHMENT_ID,
      ttlHours: 24,
      preset: {
        upAxis: 'Z',
        orthographic: false,
        showEdges: true,
        wireframe: false,
        sectionEnabled: true,
        sectionAxis: 'Z',
        sectionPercent: 50,
        sectionInverted: false,
      },
    });
    expect(minted.ok).toBe(true);
    if (!minted.ok) throw new Error('expected share link creation to succeed');
    expect(minted.sharePath).toContain('/tools/3d-viewer?share=');

    const tokenParam = decodeURIComponent(
      minted.sharePath.split('?share=')[1] ?? '',
    );

    // Colleague WITH form permission opens the share token -> succeeds with preset intact
    const openedByAuthorized = await resolveCadViewerShareTokenAction(tokenParam);
    expect(openedByAuthorized.ok).toBe(true);
    if (!openedByAuthorized.ok) throw new Error('expected share token open to succeed');
    expect(openedByAuthorized.kind).toBe('attachment');
    expect(openedByAuthorized.preset?.sectionAxis).toBe('Z');

    // Colleague WITHOUT form permission opens the exact same valid signed token -> blocked by RBAC!
    mockState.canRead = false;
    const openedByOutsider = await resolveCadViewerShareTokenAction(tokenParam);
    expect(openedByOutsider.ok).toBe(false);
  });

  it('supports up to 5 GB file limit with Blob.slice() random-access ZIP/3DXML extraction and streaming OBJ decoding', async () => {
    expect(MAX_CAD_FILE_BYTES).toBe(5 * 1024 * 1024 * 1024);

    // 1. Random-access Blob.slice() ZIP extractor unpacks .3dxml without requiring a monolithic ArrayBuffer
    const sampleZip = buildSampleTuringDrive3dxmlBytes();
    const zipCopy = new Uint8Array(sampleZip.byteLength);
    zipCopy.set(sampleZip);
    const zipBlob = new Blob([zipCopy.buffer]);
    const extracted = await unzipBlobRandomAccess(zipBlob);
    expect(Object.keys(extracted)).toContain('Manifest.xml');

    const loadedFromBlob = await loadCadModelFromFile(
      zipBlob,
      SAMPLE_3DXML_FILENAME,
    );
    expect(loadedFromBlob.format).toBe('3dxml');
    expect(loadedFromBlob.occurrences.length).toBeGreaterThanOrEqual(8);

    // 2. Streaming Blob.slice() OBJ parser handles multi-chunk OBJ geometries accurately
    const objContent = [
      '# Streaming OBJ test',
      'o BracketBase',
      'v 0 0 0',
      'v 20 0 0',
      'v 20 10 0',
      'v 0 10 0',
      'f 1 2 3 4',
    ].join('\n');
    const objModel = await parseObjBlob(new Blob([objContent]), 'bracket.obj');
    expect(objModel.format).toBe('obj');
    expect(objModel.stats.totalTriangles).toBe(2);

    // 3. Virtual >5 GB Blob is rejected upfront before reading into RAM
    const overFiveGbStub = {
      size: 5 * 1024 * 1024 * 1024 + 1,
      slice: () => new Blob([]),
      arrayBuffer: async () => new ArrayBuffer(0),
    } as unknown as Blob;

    await expect(
      loadCadModelFromFile(overFiveGbStub, 'mega_assembly.3dxml'),
    ).rejects.toThrow(/5 GB/);
  });

  it('decodes legacy GBK-named .3dxml ZIP entries and multi-Rep streaming .3DRep assemblies accurately', async () => {
    // Build a minimal stored ZIP archive whose Central Directory uses raw GBK filename bytes (`总.3dxml` = 0xD7,0xDC; `总.3DRep`)
    // while `总.3dxml` inside is UTF-8 referencing `urn:3DXML:总.3DRep` — reproducing Datakit CrossManager's exact encoding behavior.
    const gbkZong = new Uint8Array([0xd7, 0xdc]); // "总" in GBK
    const concatBytes = (...parts: Uint8Array[]) => {
      const total = parts.reduce((acc, p) => acc + p.byteLength, 0);
      const out = new Uint8Array(total);
      let off = 0;
      for (const p of parts) {
        out.set(p, off);
        off += p.byteLength;
      }
      return out;
    };
    const ascii = (s: string) => new TextEncoder().encode(s);
    const utf8 = (s: string) => new TextEncoder().encode(s);

    const manifestName = ascii('Manifest.xml');
    const manifestData = concatBytes(
      ascii('<?xml version="1.0" encoding="utf-8"?><Manifest><Root>'),
      gbkZong,
      ascii('.3dxml</Root></Manifest>'),
    );

    const rootXmlName = concatBytes(gbkZong, ascii('.3dxml'));
    const rootXmlData = utf8(`<?xml version="1.0" encoding="utf-8"?>
<Model_3dxml>
  <ProductStructure root="1">
    <Reference3D id="1" name="总"/>
    <Reference3D id="2" name="_"/>
    <Reference3D id="6" name="____Copy_(2)_of_____CAMERA_2"/>
    <ReferenceRep id="3" name="_" format="TESSELLATED" associatedFile="urn:3DXML:总.3DRep"/>
    <ReferenceRep id="7" name="____Copy_(2)_of_____CAMERA_2" format="TESSELLATED" associatedFile="urn:3DXML:左摄像头Copy (2) of 左摄像头CAMERA_2.3DRep"/>
    <InstanceRep id="4" name="RepInst"><IsAggregatedBy>2</IsAggregatedBy><IsInstanceOf>3</IsInstanceOf></InstanceRep>
    <InstanceRep id="8" name="RepInst2"><IsAggregatedBy>6</IsAggregatedBy><IsInstanceOf>7</IsInstanceOf></InstanceRep>
    <Instance3D id="5" name="_"><IsAggregatedBy>1</IsAggregatedBy><IsInstanceOf>2</IsInstanceOf><RelativeMatrix>1 0 0 0 1 0 0 0 1 0 0 0</RelativeMatrix></Instance3D>
    <Instance3D id="9" name="____Copy_(2)_of_____CAMERA_2"><IsAggregatedBy>1</IsAggregatedBy><IsInstanceOf>6</IsInstanceOf><RelativeMatrix>1 0 0 0 1 0 0 0 1 10 0 0</RelativeMatrix></Instance3D>
  </ProductStructure>
</Model_3dxml>`);

    const repName = concatBytes(gbkZong, ascii('.3DRep'));
    const repData = utf8(`<?xml version="1.0" encoding="utf-8"?>
<XMLRepresentation version="1.2">
  <Root xsi:type="BagRepType" id="1">
    <Rep xsi:type="PolygonalRepType" id="2" solid="0">
      <Faces>
        <Face triangles="0 1 2 0 2 3">
          <SurfaceAttributes><Color red="0.4" green="0.5" blue="0.6" alpha="1"/></SurfaceAttributes>
        </Face>
      </Faces>
      <VertexBuffer>
        <Positions>0 0 0, 100 0 0, 100 50 0, 0 50 0</Positions>
        <Normals>0 0 1, 0 0 1, 0 0 1, 0 0 1</Normals>
      </VertexBuffer>
    </Rep>
  </Root>
</XMLRepresentation>`);

    // "左摄像头" in GBK = D7 F3 C9 E3 CF F1 CD B7
    const gbkLeftCam = new Uint8Array([
      0xd7, 0xf3, 0xc9, 0xe3, 0xcf, 0xf1, 0xcd, 0xb7,
    ]);
    const camRepName = concatBytes(
      gbkLeftCam,
      ascii('Copy (2) of '),
      gbkLeftCam,
      ascii('CAMERA_2.3DRep'),
    );

    // Assemble valid Stored (method=0, gpFlags=0) ZIP archive
    const entries = [
      { name: manifestName, data: manifestData },
      { name: rootXmlName, data: rootXmlData },
      { name: repName, data: repData },
      { name: camRepName, data: repData },
    ];
    const localChunks: Uint8Array[] = [];
    const cdChunks: Uint8Array[] = [];
    let offset = 0;
    for (const e of entries) {
      const lh = new Uint8Array(30 + e.name.byteLength);
      const ldv = new DataView(lh.buffer);
      ldv.setUint32(0, 0x04034b50, true);
      ldv.setUint16(4, 20, true);
      ldv.setUint16(6, 0, true); // gpFlags = 0 (no UTF-8 flag!)
      ldv.setUint16(8, 0, true); // method = 0 (Stored)
      ldv.setUint32(18, e.data.byteLength, true);
      ldv.setUint32(22, e.data.byteLength, true);
      ldv.setUint16(26, e.name.byteLength, true);
      lh.set(e.name, 30);
      localChunks.push(lh, e.data);

      const cd = new Uint8Array(46 + e.name.byteLength);
      const cdv = new DataView(cd.buffer);
      cdv.setUint32(0, 0x02014b50, true);
      cdv.setUint16(4, 20, true);
      cdv.setUint16(6, 20, true);
      cdv.setUint16(8, 0, true); // gpFlags = 0
      cdv.setUint16(10, 0, true); // method = 0
      cdv.setUint32(20, e.data.byteLength, true);
      cdv.setUint32(24, e.data.byteLength, true);
      cdv.setUint16(28, e.name.byteLength, true);
      cdv.setUint32(42, offset, true);
      cd.set(e.name, 46);
      cdChunks.push(cd);

      offset += lh.byteLength + e.data.byteLength;
    }
    const cdAll = concatBytes(...cdChunks);
    const eocd = new Uint8Array(22);
    const edv = new DataView(eocd.buffer);
    edv.setUint32(0, 0x06054b50, true);
    edv.setUint16(8, entries.length, true);
    edv.setUint16(10, entries.length, true);
    edv.setUint32(12, cdAll.byteLength, true);
    edv.setUint32(16, offset, true);

    const gbkZipBytes = concatBytes(...localChunks, cdAll, eocd);
    const parsedGbkModel = await loadCadModelFromBuffer(
      gbkZipBytes.buffer,
      'gbk_datakit.3dxml',
    );
    expect(parsedGbkModel.occurrences).toHaveLength(2);
    expect(parsedGbkModel.occurrences[0].name).toBe('总');
    expect(parsedGbkModel.occurrences[1].name).toBe(
      '左摄像头Copy (2) of 左摄像头CAMERA_2',
    );
    expect(parsedGbkModel.stats.totalTriangles).toBe(4);
  });
});
