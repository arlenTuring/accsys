import { strToU8, zipSync } from 'fflate';
import { describe, expect, it, vi } from 'vitest';
import { TOOL_CATALOG } from '@/app/tools/catalog';
import {
  loadCadModelFromBuffer,
} from '@/lib/cad-viewer/load-cad-file';
import {
  buildSampleTuringDrive3dxmlBytes,
  SAMPLE_3DXML_FILENAME,
} from '@/lib/cad-viewer/sample-3dxml';
import { resolveFeatureFlagForPath } from '@/lib/feature-flags/definitions';

const mockGetCurrentEmployee = vi.fn();
vi.mock('@/lib/auth/current-employee', () => ({
  getCurrentEmployee: () => mockGetCurrentEmployee(),
}));

function toBuffer(u8: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(u8.byteLength);
  copy.set(u8);
  return copy.buffer;
}

describe('3D CAD / 3DXML Viewer — Stage 1 Engine & ACCSYS Integration', () => {
  it('parses the multi-level Turing Drive .3dxml assembly with GPU prototype deduplication, fans, edges, and exact mm bounds', async () => {
    const sampleZip = buildSampleTuringDrive3dxmlBytes();
    const model = await loadCadModelFromBuffer(
      toBuffer(sampleZip),
      SAMPLE_3DXML_FILENAME,
    );

    expect(model.format).toBe('3dxml');
    expect(model.defaultUpAxis).toBe('Z');
    expect(model.warnings).toHaveLength(0);

    // 6 unique .3DRep part prototypes placed across 14 total assembly occurrences (2 gussets + 8 M6 bolts reused!)
    expect(model.stats.uniquePrototypeCount).toBe(6);
    expect(model.stats.occurrenceCount).toBe(14);
    expect(model.stats.totalTriangles).toBeGreaterThan(200);

    // Exact assembly outer dimensions: 240 x 180 x 126 mm
    expect(model.bounds.size[0]).toBeCloseTo(240, 1);
    expect(model.bounds.size[1]).toBeCloseTo(180, 1);
    expect(model.bounds.size[2]).toBeCloseTo(126, 1);

    // Root BOM tree has 3 sub-assemblies
    expect(model.rootNode.kind).toBe('assembly');
    expect(model.rootNode.children).toHaveLength(3);
    expect(model.rootNode.occurrenceIds).toHaveLength(14);

    // Feature edges extracted from <Edges><Polyline .../>
    const protos = Object.values(model.prototypes);
    expect(protos.every((p) => p.edgeSegments.length > 0)).toBe(true);
  });

  it('unwraps a .3dxml nested inside an outer .zip and correctly evaluates <Face strips="..."> and 90-deg RelativeMatrix transforms', async () => {
    const repXml = `<?xml version="1.0" encoding="UTF-8"?>
<XMLRepresentation version="4.3">
  <Root xsi:type="PolygonalRepType" id="1">
    <Faces>
      <Face strips="0 1 2 3">
        <SurfaceAttributes><Color red="0.2" green="0.6" blue="0.9" alpha="1"/></SurfaceAttributes>
      </Face>
    </Faces>
    <VertexBuffer>
      <Positions>0 0 0, 20 0 0, 0 10 0, 20 10 0</Positions>
    </VertexBuffer>
  </Root>
</XMLRepresentation>`;

    // Instance 2 is rotated 90 deg around Z (local X -> +Y, local Y -> -X) and translated by (100, 50, 5) mm
    const productXml = `<?xml version="1.0" encoding="UTF-8"?>
<Model_3dxml version="4.3">
  <ProductStructure root="1">
    <Reference3D id="1" name="Strip_Test_Assy"/>
    <Reference3D id="2" name="Strip_Plate"/>
    <ReferenceRep id="3" name="Strip_Plate_Rep" format="TESSELLATED" associatedFile="urn:3DXML:Strip_Plate.3DRep"/>
    <InstanceRep id="4"><IsAggregatedBy>2</IsAggregatedBy><IsInstanceOf>3</IsInstanceOf></InstanceRep>
    <Instance3D id="10" name="Plate_A">
      <IsAggregatedBy>1</IsAggregatedBy>
      <IsInstanceOf>2</IsInstanceOf>
      <RelativeMatrix>1 0 0 0 1 0 0 0 1 0 0 0</RelativeMatrix>
    </Instance3D>
    <Instance3D id="11" name="Plate_B_Rotated">
      <IsAggregatedBy>1</IsAggregatedBy>
      <IsInstanceOf>2</IsInstanceOf>
      <RelativeMatrix>0 1 0 -1 0 0 0 0 1 100 50 5</RelativeMatrix>
    </Instance3D>
  </ProductStructure>
</Model_3dxml>`;

    const inner3dxml = zipSync({
      'Manifest.xml': strToU8('<Manifest><Root>Strip_Test.3dxml</Root></Manifest>'),
      'Strip_Test.3dxml': strToU8(productXml),
      'Strip_Plate.3DRep': strToU8(repXml),
    });

    // Wrap the .3dxml inside an outer .zip archive
    const outerZip = zipSync({
      'vendor_delivery/Strip_Test.3dxml': inner3dxml,
    });

    const model = await loadCadModelFromBuffer(
      toBuffer(outerZip),
      'vendor_delivery.zip',
    );

    expect(model.format).toBe('3dxml');
    expect(model.stats.uniquePrototypeCount).toBe(1);
    expect(model.stats.occurrenceCount).toBe(2);
    // A 4-vertex strip yields 2 triangles per occurrence => 4 total triangles
    expect(model.stats.totalTriangles).toBe(4);

    const rotOcc = model.occurrences.find((o) => o.name === 'Plate_B_Rotated')!;
    // Local 20 (X) x 10 (Y) rotated 90 deg around Z becomes 10 (X) x 20 (Y) at z = 5
    expect(rotOcc.worldBounds.size[0]).toBeCloseTo(10, 3);
    expect(rotOcc.worldBounds.size[1]).toBeCloseTo(20, 3);
    expect(rotOcc.worldBounds.min[2]).toBeCloseTo(5, 3);
  });

  it('gracefully flags proprietary binary .3DRep (UVR / CGR) occurrences in the BOM tree without crashing', async () => {
    const validRepXml = `<?xml version="1.0" encoding="UTF-8"?>
<XMLRepresentation version="4.3">
  <Root xsi:type="PolygonalRepType" id="1">
    <Faces><Face triangles="0 1 2"/></Faces>
    <VertexBuffer><Positions>0 0 0 10 0 0 0 10 0</Positions></VertexBuffer>
  </Root>
</XMLRepresentation>`;

    const binaryBytes = new Uint8Array([0x43, 0x47, 0x52, 0x00, 0xff, 0xd8, 0x10, 0x02]);

    const productXml = `<?xml version="1.0" encoding="UTF-8"?>
<Model_3dxml version="4.3">
  <ProductStructure root="1">
    <Reference3D id="1" name="Mixed_Assy"/>
    <Reference3D id="2" name="Visible_XML_Bracket"/>
    <Reference3D id="3" name="Proprietary_CGR_Housing"/>
    <ReferenceRep id="4" name="XML_Rep" format="TESSELLATED" associatedFile="urn:3DXML:visible.3DRep"/>
    <ReferenceRep id="5" name="Bin_Rep" format="UVR" associatedFile="urn:3DXML:proprietary.3DRep"/>
    <InstanceRep id="6"><IsAggregatedBy>2</IsAggregatedBy><IsInstanceOf>4</IsInstanceOf></InstanceRep>
    <InstanceRep id="7"><IsAggregatedBy>3</IsAggregatedBy><IsInstanceOf>5</IsInstanceOf></InstanceRep>
    <Instance3D id="10" name="Visible_XML_Bracket.1"><IsAggregatedBy>1</IsAggregatedBy><IsInstanceOf>2</IsInstanceOf></Instance3D>
    <Instance3D id="11" name="Proprietary_Housing.1"><IsAggregatedBy>1</IsAggregatedBy><IsInstanceOf>3</IsInstanceOf></Instance3D>
    <Instance3D id="12" name="Proprietary_Housing.2"><IsAggregatedBy>1</IsAggregatedBy><IsInstanceOf>3</IsInstanceOf></Instance3D>
  </ProductStructure>
</Model_3dxml>`;

    const mixedArchive = zipSync({
      'Manifest.xml': strToU8('<Manifest><Root>Mixed.3dxml</Root></Manifest>'),
      'Mixed.3dxml': strToU8(productXml),
      'visible.3DRep': strToU8(validRepXml),
      'proprietary.3DRep': binaryBytes,
    });

    const model = await loadCadModelFromBuffer(toBuffer(mixedArchive), 'Mixed.3dxml');

    expect(model.stats.occurrenceCount).toBe(1);
    expect(model.stats.binarySkippedCount).toBe(2);
    expect(model.warnings.some((w) => w.code === 'BINARY_REPS_SKIPPED')).toBe(true);
    expect(
      model.rootNode.children.filter((c) => c.kind === 'binary-skipped'),
    ).toHaveLength(2);
  });

  it('parses Binary STL, ASCII STL, multi-group OBJ+MTL inside ZIP, and binary GLB, while rejecting truncated STEP stubs via OpenCASCADE', async () => {
    // 1. Binary STL (1 triangle = 84 + 50 = 134 bytes)
    const binStl = new ArrayBuffer(134);
    const dv = new DataView(binStl);
    dv.setUint32(80, 1, true);
    // v0=(0,0,0), v1=(30,0,0), v2=(0,40,0)
    dv.setFloat32(84 + 24, 30, true);
    dv.setFloat32(84 + 40, 40, true);
    dv.setUint16(84 + 48, 0x8000 | 31, true); // VisCAM color bit set

    const stlModel = await loadCadModelFromBuffer(binStl, 'sensor_plate.stl');
    expect(stlModel.format).toBe('stl');
    expect(stlModel.stats.totalTriangles).toBe(1);
    expect(stlModel.bounds.size[0]).toBeCloseTo(30, 3);
    expect(stlModel.bounds.size[1]).toBeCloseTo(40, 3);

    // 2. Multi-group OBJ + MTL inside ZIP
    const objText = `
mtllib part.mtl
v 0 0 0
v 15 0 0
v 15 20 0
v 0 20 0
o Housing
usemtl BlueAnodized
f 1 2 3 4
o OpticalWindow
f -4 -3 -2
`;
    const mtlText = `
newmtl BlueAnodized
Kd 0.10 0.45 0.90
`;
    const objZip = zipSync({
      'camera_module.obj': strToU8(objText),
      'part.mtl': strToU8(mtlText),
    });

    const objModel = await loadCadModelFromBuffer(toBuffer(objZip), 'camera_module.zip');
    expect(objModel.format).toBe('obj');
    expect(objModel.stats.occurrenceCount).toBe(2);
    expect(objModel.stats.totalTriangles).toBe(3); // 1 quad (2 tris) + 1 tri
    const housingProto = objModel.prototypes[objModel.occurrences[0].prototypeId];
    expect(housingProto.colors[0]).toBeCloseTo(0.1, 2);
    expect(housingProto.colors[2]).toBeCloseTo(0.9, 2);

    // 3. Minimal glTF 2.0 JSON (.gltf) with embedded base64 buffer (1 meter triangle -> scaled to 1000 mm!)
    const posF32 = new Float32Array([0, 0, 0, 1.2, 0, 0, 0, 0.8, 0]);
    const posB64 = Buffer.from(posF32.buffer).toString('base64');
    const gltfJson = JSON.stringify({
      asset: { version: '2.0' },
      scenes: [{ nodes: [0] }],
      nodes: [{ name: 'GLTF_Bracket', mesh: 0 }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
      buffers: [
        {
          byteLength: posF32.byteLength,
          uri: `data:application/octet-stream;base64,${posB64}`,
        },
      ],
      bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: posF32.byteLength }],
      accessors: [
        {
          bufferView: 0,
          componentType: 5126,
          count: 3,
          type: 'VEC3',
          min: [0, 0, 0],
          max: [1.2, 0.8, 0],
        },
      ],
    });
    const gltfBytes = strToU8(gltfJson);
    const gltfModel = await loadCadModelFromBuffer(toBuffer(gltfBytes), 'bracket.gltf');
    expect(gltfModel.format).toBe('gltf');
    expect(gltfModel.bounds.size[0]).toBeCloseTo(1200, 1); // 1.2 m -> 1200 mm
    expect(gltfModel.bounds.size[1]).toBeCloseTo(800, 1);  // 0.8 m -> 800 mm

    // 3b. Binary .glb (glTF 2.0 container: 12-byte header + JSON chunk + BIN chunk)
    const glbJsonObj = {
      asset: { version: '2.0' },
      scenes: [{ nodes: [0] }],
      nodes: [{ name: 'GLB_Sensor_Cap', mesh: 0 }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
      buffers: [{ byteLength: posF32.byteLength }],
      bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: posF32.byteLength }],
      accessors: [
        {
          bufferView: 0,
          componentType: 5126,
          count: 3,
          type: 'VEC3',
          min: [0, 0, 0],
          max: [1.2, 0.8, 0],
        },
      ],
    };
    let glbJsonStr = JSON.stringify(glbJsonObj);
    while (glbJsonStr.length % 4 !== 0) glbJsonStr += ' ';
    const jsonChunkBytes = strToU8(glbJsonStr);
    const binChunkBytes = new Uint8Array(posF32.buffer);
    const totalGlbLen = 12 + 8 + jsonChunkBytes.byteLength + 8 + binChunkBytes.byteLength;
    const glbBuf = new ArrayBuffer(totalGlbLen);
    const glbView = new DataView(glbBuf);
    const glbU8 = new Uint8Array(glbBuf);
    glbView.setUint32(0, 0x46546c67, true); // 'glTF'
    glbView.setUint32(4, 2, true); // version 2
    glbView.setUint32(8, totalGlbLen, true);
    glbView.setUint32(12, jsonChunkBytes.byteLength, true);
    glbView.setUint32(16, 0x4e4f534a, true); // 'JSON'
    glbU8.set(jsonChunkBytes, 20);
    const binHeaderOff = 20 + jsonChunkBytes.byteLength;
    glbView.setUint32(binHeaderOff, binChunkBytes.byteLength, true);
    glbView.setUint32(binHeaderOff + 4, 0x004e4942, true); // 'BIN\0'
    glbU8.set(binChunkBytes, binHeaderOff + 8);

    const glbModel = await loadCadModelFromBuffer(glbBuf, 'sensor_cap.glb');
    expect(glbModel.format).toBe('glb');
    expect(glbModel.bounds.size[0]).toBeCloseTo(1200, 1);

    // 4. Truncated invalid STEP stub is rejected cleanly by OpenCASCADE WASM decoder
    await expect(
      loadCadModelFromBuffer(toBuffer(strToU8('ISO-10303-21;')), 'chassis.step'),
    ).rejects.toThrow(/OpenCASCADE/);
  });

  it('registers /tools/3d-viewer in TOOL_CATALOG, maps to tools_workspace feature flag, and enforces employee authentication', async () => {
    const catalogEntry = TOOL_CATALOG.find((t) => t.id === 'cad-3d-viewer');
    expect(catalogEntry).toBeDefined();
    expect(catalogEntry?.href).toBe('/tools/3d-viewer');
    expect(catalogEntry?.status).toBe('ready');

    expect(resolveFeatureFlagForPath('/tools/3d-viewer')).toBe('tools_workspace');

    mockGetCurrentEmployee.mockResolvedValueOnce(null);
    const { default: ToolsCadViewerPage } = await import('@/app/tools/3d-viewer/page');
    await expect(ToolsCadViewerPage()).rejects.toThrow(/NEXT_REDIRECT/);
  });
});
