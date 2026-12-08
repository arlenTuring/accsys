import { zipSync, strToU8 } from 'fflate';

export const SAMPLE_3DXML_FILENAME = 'TD-Roof-LiDAR-Bracket-Assy.3dxml';

function buildBox3DRepXml(
  sx: number,
  sy: number,
  sz: number,
  rgb: [number, number, number],
  topRgb?: [number, number, number],
): string {
  const hx = sx / 2;
  const hy = sy / 2;
  const hz = sz; // z from 0 to sz in local Z-up CAD space

  // 8 corner positions (bottom z=0: 0..3, top z=hz: 4..7)
  const pts: [number, number, number][] = [
    [-hx, -hy, 0],
    [hx, -hy, 0],
    [hx, hy, 0],
    [-hx, hy, 0],
    [-hx, -hy, hz],
    [hx, -hy, hz],
    [hx, hy, hz],
    [-hx, hy, hz],
  ];

  // Build 24 per-face vertices for crisp flat CAD normals
  const facesDef: {
    verts: [number, number, number, number];
    normal: [number, number, number];
    color: [number, number, number];
  }[] = [
    { verts: [0, 3, 2, 1], normal: [0, 0, -1], color: rgb }, // Bottom
    { verts: [4, 5, 6, 7], normal: [0, 0, 1], color: topRgb ?? rgb }, // Top
    { verts: [0, 1, 5, 4], normal: [0, -1, 0], color: rgb }, // Front (-Y)
    { verts: [2, 3, 7, 6], normal: [0, 1, 0], color: rgb }, // Back (+Y)
    { verts: [1, 2, 6, 5], normal: [1, 0, 0], color: rgb }, // Right (+X)
    { verts: [3, 0, 4, 7], normal: [-1, 0, 0], color: rgb }, // Left (-X)
  ];

  const posTokens: string[] = [];
  const normTokens: string[] = [];
  const faceTags: string[] = [];

  facesDef.forEach((fd, fIdx) => {
    const base = fIdx * 4;
    for (const vi of fd.verts) {
      const p = pts[vi];
      posTokens.push(`${p[0]} ${p[1]} ${p[2]}`);
      normTokens.push(`${fd.normal[0]} ${fd.normal[1]} ${fd.normal[2]}`);
    }
    const [r, g, b] = fd.color;
    faceTags.push(
      `<Face triangles="${base} ${base + 1} ${base + 2} ${base} ${base + 2} ${base + 3}">` +
        `<SurfaceAttributes><Color red="${r.toFixed(3)}" green="${g.toFixed(3)}" blue="${b.toFixed(3)}" alpha="1"/></SurfaceAttributes>` +
      `</Face>`,
    );
  });

  // 12 outer CAD feature edges as polylines
  const fmtPt = (i: number) => `${pts[i][0]} ${pts[i][1]} ${pts[i][2]}`;
  const polylines = [
    `<Polyline vertices="${fmtPt(0)}, ${fmtPt(1)}, ${fmtPt(2)}, ${fmtPt(3)}, ${fmtPt(0)}"/>`,
    `<Polyline vertices="${fmtPt(4)}, ${fmtPt(5)}, ${fmtPt(6)}, ${fmtPt(7)}, ${fmtPt(4)}"/>`,
    `<Polyline vertices="${fmtPt(0)}, ${fmtPt(4)}"/>`,
    `<Polyline vertices="${fmtPt(1)}, ${fmtPt(5)}"/>`,
    `<Polyline vertices="${fmtPt(2)}, ${fmtPt(6)}"/>`,
    `<Polyline vertices="${fmtPt(3)}, ${fmtPt(7)}"/>`,
  ];

  return `<?xml version="1.0" encoding="UTF-8"?>
<XMLRepresentation xmlns="http://www.3ds.com/xsd/3DXML" version="4.3">
  <Root xsi:type="PolygonalRepType" id="1" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
    <Faces>
      ${faceTags.join('\n      ')}
    </Faces>
    <Edges>
      ${polylines.join('\n      ')}
    </Edges>
    <VertexBuffer>
      <Positions>${posTokens.join(' ')}</Positions>
      <Normals>${normTokens.join(' ')}</Normals>
    </VertexBuffer>
  </Root>
</XMLRepresentation>`;
}

function buildCylinderPrism3DRepXml(
  sides: number,
  radius: number,
  height: number,
  sideRgb: [number, number, number],
  capRgb: [number, number, number],
): string {
  const posTokens: string[] = [];
  const normTokens: string[] = [];
  const topLoop: string[] = [];
  const botLoop: string[] = [];

  // Index 0 = bottom center, Index 1 = top center
  posTokens.push('0 0 0', `0 0 ${height}`);
  normTokens.push('0 0 -1', '0 0 1');

  const botRingIdx: number[] = [];
  const topRingIdx: number[] = [];

  for (let i = 0; i < sides; i++) {
    const theta = (i / sides) * Math.PI * 2;
    const cx = Number((Math.cos(theta) * radius).toFixed(3));
    const cy = Number((Math.sin(theta) * radius).toFixed(3));

    const bIdx = posTokens.length;
    posTokens.push(`${cx} ${cy} 0`);
    normTokens.push('0 0 -1');
    botRingIdx.push(bIdx);
    botLoop.push(`${cx} ${cy} 0`);

    const tIdx = posTokens.length;
    posTokens.push(`${cx} ${cy} ${height}`);
    normTokens.push('0 0 1');
    topRingIdx.push(tIdx);
    topLoop.push(`${cx} ${cy} ${height}`);
  }
  botLoop.push(botLoop[0]);
  topLoop.push(topLoop[0]);

  // Fan indices for top & bottom caps (exercises `<Face fans="...">` in 3DXML!)
  const topFan = [1, ...topRingIdx, topRingIdx[0]].join(' ');
  const botFan = [0, ...[...botRingIdx].reverse(), botRingIdx[botRingIdx.length - 1]].join(' ');

  // Side quads with radial normals
  const sideTriIdx: number[] = [];
  for (let i = 0; i < sides; i++) {
    const next = (i + 1) % sides;
    const t0 = (i / sides) * Math.PI * 2;
    const t1 = (next / sides) * Math.PI * 2;
    const nx0 = Math.cos(t0);
    const ny0 = Math.sin(t0);
    const nx1 = Math.cos(t1);
    const ny1 = Math.sin(t1);

    const vA = posTokens.length;
    posTokens.push(`${(nx0 * radius).toFixed(3)} ${(ny0 * radius).toFixed(3)} 0`);
    normTokens.push(`${nx0.toFixed(4)} ${ny0.toFixed(4)} 0`);

    const vB = posTokens.length;
    posTokens.push(`${(nx1 * radius).toFixed(3)} ${(ny1 * radius).toFixed(3)} 0`);
    normTokens.push(`${nx1.toFixed(4)} ${ny1.toFixed(4)} 0`);

    const vC = posTokens.length;
    posTokens.push(`${(nx1 * radius).toFixed(3)} ${(ny1 * radius).toFixed(3)} ${height}`);
    normTokens.push(`${nx1.toFixed(4)} ${ny1.toFixed(4)} 0`);

    const vD = posTokens.length;
    posTokens.push(`${(nx0 * radius).toFixed(3)} ${(ny0 * radius).toFixed(3)} ${height}`);
    normTokens.push(`${nx0.toFixed(4)} ${ny0.toFixed(4)} 0`);

    sideTriIdx.push(vA, vB, vC, vA, vC, vD);
  }

  return `<?xml version="1.0" encoding="UTF-8"?>
<XMLRepresentation xmlns="http://www.3ds.com/xsd/3DXML" version="4.3">
  <Root xsi:type="PolygonalRepType" id="1" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
    <Faces>
      <Face triangles="${sideTriIdx.join(' ')}">
        <SurfaceAttributes><Color red="${sideRgb[0]}" green="${sideRgb[1]}" blue="${sideRgb[2]}" alpha="1"/></SurfaceAttributes>
      </Face>
      <Face fans="${topFan}, ${botFan}">
        <SurfaceAttributes><Color red="${capRgb[0]}" green="${capRgb[1]}" blue="${capRgb[2]}" alpha="1"/></SurfaceAttributes>
      </Face>
    </Faces>
    <Edges>
      <Polyline vertices="${topLoop.join(', ')}"/>
      <Polyline vertices="${botLoop.join(', ')}"/>
    </Edges>
    <VertexBuffer>
      <Positions>${posTokens.join(' ')}</Positions>
      <Normals>${normTokens.join(' ')}</Normals>
    </VertexBuffer>
  </Root>
</XMLRepresentation>`;
}

/**
 * Generates a complete, spec-compliant Dassault `.3dxml` ZIP package in memory:
 * `TD-Roof-LiDAR-Bracket-Assy.3dxml` (240 × 180 × 126 mm Autonomous Vehicle Roof LiDAR + Stereo Camera Bracket Assembly)
 * with 3 sub-assemblies, 5 unique `.3DRep` parts, and 8 GPU-instanced M6 Hex Bolts!
 */
export function buildSampleTuringDrive3dxmlBytes(): Uint8Array {
  const manifestXml = `<?xml version="1.0" encoding="UTF-8"?>
<Manifest xmlns="http://www.3ds.com/xsd/3DXML">
  <Root>TD-Roof-LiDAR-Bracket-Assy.3dxml</Root>
</Manifest>`;

  // Bolt coordinates around perimeter of the 240x180mm base plate (z = 12mm top of base plate)
  const boltCoords: [number, number, number][] = [
    [-102, -72, 12],
    [0, -72, 12],
    [102, -72, 12],
    [102, 0, 12],
    [102, 72, 12],
    [0, 72, 12],
    [-102, 72, 12],
    [-102, 0, 12],
  ];

  const boltInstancesXml = boltCoords
    .map(
      ([bx, by, bz], idx) => `
      <Instance3D id="${300 + idx}" name="ISO_4762_M6x20_Bolt.${idx + 1}">
        <IsAggregatedBy>4</IsAggregatedBy>
        <IsInstanceOf>15</IsInstanceOf>
        <RelativeMatrix>1 0 0 0 1 0 0 0 1 ${bx} ${by} ${bz}</RelativeMatrix>
      </Instance3D>`,
    )
    .join('');

  const productXml = `<?xml version="1.0" encoding="UTF-8"?>
<Model_3dxml xmlns="http://www.3ds.com/xsd/3DXML" version="4.3">
  <Header>
    <SchemaVersion>4.3</SchemaVersion>
    <Title>TD-Roof-LiDAR-Bracket-Assy</Title>
    <Author>Turing Drive Vehicle Engineering (VD)</Author>
    <Generator>CATIA V6 / 3DEXPERIENCE 3DXML Exporter</Generator>
  </Header>
  <ProductStructure root="1">
    <!-- Root & 3 Sub-Assemblies -->
    <Reference3D id="1" name="TD_Roof_LiDAR_Bracket_Assy"/>
    <Reference3D id="2" name="Base_Structure_SubAssy"/>
    <Reference3D id="3" name="Sensor_Payloads_SubAssy"/>
    <Reference3D id="4" name="M6_Fasteners_SubAssy"/>

    <Instance3D id="101" name="Base_Structure_SubAssy.1">
      <IsAggregatedBy>1</IsAggregatedBy>
      <IsInstanceOf>2</IsInstanceOf>
      <RelativeMatrix>1 0 0 0 1 0 0 0 1 0 0 0</RelativeMatrix>
    </Instance3D>
    <Instance3D id="102" name="Sensor_Payloads_SubAssy.1">
      <IsAggregatedBy>1</IsAggregatedBy>
      <IsInstanceOf>3</IsInstanceOf>
      <RelativeMatrix>1 0 0 0 1 0 0 0 1 0 0 0</RelativeMatrix>
    </Instance3D>
    <Instance3D id="103" name="M6_Fasteners_SubAssy.1">
      <IsAggregatedBy>1</IsAggregatedBy>
      <IsInstanceOf>4</IsInstanceOf>
      <RelativeMatrix>1 0 0 0 1 0 0 0 1 0 0 0</RelativeMatrix>
    </Instance3D>

    <!-- Unique Part References (11..15) -->
    <Reference3D id="11" name="AL6061_Roof_Base_Plate"/>
    <Reference3D id="12" name="Side_Stiffener_Gusset"/>
    <Reference3D id="13" name="LiDAR_Riser_Pedestal"/>
    <Reference3D id="14" name="LiDAR_360_Optical_Unit"/>
    <Reference3D id="15" name="ISO_4762_M6x20_Bolt"/>
    <Reference3D id="16" name="Stereo_Camera_Bar"/>

    <!-- Representation Definitions -->
    <ReferenceRep id="21" name="Base_Plate_Rep" format="TESSELLATED" associatedFile="urn:3DXML:Base_Plate.3DRep"/>
    <ReferenceRep id="22" name="Side_Gusset_Rep" format="TESSELLATED" associatedFile="urn:3DXML:Side_Gusset.3DRep"/>
    <ReferenceRep id="23" name="LiDAR_Pedestal_Rep" format="TESSELLATED" associatedFile="urn:3DXML:LiDAR_Pedestal.3DRep"/>
    <ReferenceRep id="24" name="LiDAR_Optical_Rep" format="TESSELLATED" associatedFile="urn:3DXML:LiDAR_Optical.3DRep"/>
    <ReferenceRep id="25" name="M6_Bolt_Rep" format="TESSELLATED" associatedFile="urn:3DXML:M6_Hex_Bolt.3DRep"/>
    <ReferenceRep id="26" name="Stereo_Camera_Rep" format="TESSELLATED" associatedFile="urn:3DXML:Stereo_Camera.3DRep"/>

    <InstanceRep id="31"><IsAggregatedBy>11</IsAggregatedBy><IsInstanceOf>21</IsInstanceOf></InstanceRep>
    <InstanceRep id="32"><IsAggregatedBy>12</IsAggregatedBy><IsInstanceOf>22</IsInstanceOf></InstanceRep>
    <InstanceRep id="33"><IsAggregatedBy>13</IsAggregatedBy><IsInstanceOf>23</IsInstanceOf></InstanceRep>
    <InstanceRep id="34"><IsAggregatedBy>14</IsAggregatedBy><IsInstanceOf>24</IsInstanceOf></InstanceRep>
    <InstanceRep id="35"><IsAggregatedBy>15</IsAggregatedBy><IsInstanceOf>25</IsInstanceOf></InstanceRep>
    <InstanceRep id="36"><IsAggregatedBy>16</IsAggregatedBy><IsInstanceOf>26</IsInstanceOf></InstanceRep>

    <!-- Placed Occurrences in Base_Structure_SubAssy -->
    <Instance3D id="201" name="AL6061_Roof_Base_Plate.1">
      <IsAggregatedBy>2</IsAggregatedBy>
      <IsInstanceOf>11</IsInstanceOf>
      <RelativeMatrix>1 0 0 0 1 0 0 0 1 0 0 0</RelativeMatrix>
    </Instance3D>
    <Instance3D id="202" name="Side_Stiffener_Gusset_LH.1">
      <IsAggregatedBy>2</IsAggregatedBy>
      <IsInstanceOf>12</IsInstanceOf>
      <RelativeMatrix>1 0 0 0 1 0 0 0 1 -68 0 12</RelativeMatrix>
    </Instance3D>
    <Instance3D id="203" name="Side_Stiffener_Gusset_RH.2">
      <IsAggregatedBy>2</IsAggregatedBy>
      <IsInstanceOf>12</IsInstanceOf>
      <RelativeMatrix>1 0 0 0 1 0 0 0 1 68 0 12</RelativeMatrix>
    </Instance3D>
    <Instance3D id="204" name="LiDAR_Riser_Pedestal.1">
      <IsAggregatedBy>2</IsAggregatedBy>
      <IsInstanceOf>13</IsInstanceOf>
      <RelativeMatrix>1 0 0 0 1 0 0 0 1 0 -10 12</RelativeMatrix>
    </Instance3D>

    <!-- Placed Occurrences in Sensor_Payloads_SubAssy -->
    <Instance3D id="210" name="LiDAR_360_Optical_Unit.1">
      <IsAggregatedBy>3</IsAggregatedBy>
      <IsInstanceOf>14</IsInstanceOf>
      <RelativeMatrix>1 0 0 0 1 0 0 0 1 0 -10 62</RelativeMatrix>
    </Instance3D>
    <Instance3D id="211" name="Front_Stereo_Camera_Bar.1">
      <IsAggregatedBy>3</IsAggregatedBy>
      <IsInstanceOf>16</IsInstanceOf>
      <RelativeMatrix>1 0 0 0 1 0 0 0 1 0 56 36</RelativeMatrix>
    </Instance3D>

    <!-- 8 GPU-Instanced M6 Bolts in M6_Fasteners_SubAssy -->
    ${boltInstancesXml}
  </ProductStructure>
</Model_3dxml>`;

  const archiveFiles: Record<string, Uint8Array> = {
    'Manifest.xml': strToU8(manifestXml),
    'TD-Roof-LiDAR-Bracket-Assy.3dxml': strToU8(productXml),
    // Base plate: 240 x 180 x 12 mm (Machined Aluminum Silver-Blue)
    'Base_Plate.3DRep': strToU8(buildBox3DRepXml(240, 180, 12, [0.74, 0.79, 0.86], [0.80, 0.85, 0.91])),
    // Left/Right Gusset Rib (shared prototype, placed 2x): 14 x 124 x 46 mm (Anodized Turing Blue)
    'Side_Gusset.3DRep': strToU8(buildBox3DRepXml(14, 124, 46, [0.16, 0.43, 0.85])),
    // Central LiDAR Riser Pedestal (16-sided cylinder, R=52mm, H=50mm)
    'LiDAR_Pedestal.3DRep': strToU8(buildCylinderPrism3DRepXml(16, 52, 50, [0.55, 0.61, 0.69], [0.64, 0.70, 0.78])),
    // 360 LiDAR Optical Sensor Head (24-sided cylinder, R=48mm, H=64mm — Dark Optical Window + Anodized Cap)
    'LiDAR_Optical.3DRep': strToU8(buildCylinderPrism3DRepXml(24, 48, 64, [0.14, 0.18, 0.24], [0.22, 0.50, 0.92])),
    // Stereo Camera Bar: 148 x 32 x 28 mm (Matte Charcoal + Sapphire Lens Face)
    'Stereo_Camera.3DRep': strToU8(buildBox3DRepXml(148, 32, 28, [0.20, 0.24, 0.30], [0.28, 0.33, 0.40])),
    // M6 Hex Flange Bolt (6-sided hex prism, R=6mm, H=10mm — Stainless Gold/Steel, placed 8x!)
    'M6_Hex_Bolt.3DRep': strToU8(buildCylinderPrism3DRepXml(6, 6, 10, [0.85, 0.72, 0.34], [0.92, 0.80, 0.44])),
  };

  return zipSync(archiveFiles, { level: 6 });
}
