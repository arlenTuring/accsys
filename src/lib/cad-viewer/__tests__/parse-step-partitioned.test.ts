import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  loadCadModelFromBuffer,
  loadCadModelFromFile,
} from '@/lib/cad-viewer/load-cad-file';
import { parsePartitionedStepBlob } from '@/lib/cad-viewer/parse-step-partitioned';

/**
 * Builds a valid STEP AP242 multi-part assembly in CATIA V5 convention:
 * - Root assembly `#5` (`M3641_SubAssy`) -> representation `#15`
 * - Curved B-Rep cylinder part (`1SK12150000` / `前輪前擋泥板`) instanced TWICE at rotated + translated placements
 *   using `NEXT_ASSEMBLY_USAGE_OCCURRENCE` + `CONTEXT_DEPENDENT_SHAPE_REPRESENTATION` + `RR(childRep, parentRep)` + `IDT`
 * - Includes `STYLED_ITEM` + `COLOUR_RGB` red surface styling (`(0.85, 0.15, 0.20)`)
 */
function buildCurvedCatiaStepAssembly(): Uint8Array {
  const step = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('CATIA V5 STEP Exchange'),'2;1');
FILE_NAME('m3641_sub.stp','2026-11-17T03:49:41+00:00',('none'),('none'),'CATIA Version 5-6 Release 2024 SP5','CATIA V5 STEP AP242 v3','none');
FILE_SCHEMA(('AP242_MANAGED_MODEL_BASED_3D_ENGINEERING_MIM_LF  {1 0 10303 442 1 1 4}'));
ENDSEC;
DATA;
#1=APPLICATION_CONTEXT('automotive design');
#2=PRODUCT_CONTEXT('',#1,'mechanical');
#3=PRODUCT_DEFINITION_CONTEXT('part definition',#1,'design');
#5=PRODUCT('M3641_SubAssy','M3641_SubAssy','',(#2));
#6=PRODUCT_DEFINITION_FORMATION('','',#5);
#13=PRODUCT_DEFINITION('design','',#6,#3);
#14=PRODUCT_DEFINITION_SHAPE('','',#13);
#17=(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.));
#18=(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.));
#19=(NAMED_UNIT(*)SOLID_ANGLE_UNIT()SI_UNIT($,.STERADIAN.));
#20=(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNIT_ASSIGNED_CONTEXT((#17,#18,#19))REPRESENTATION_CONTEXT('',''));
#100=CARTESIAN_POINT('',(0.,0.,0.));
#101=DIRECTION('',(0.,0.,1.));
#102=DIRECTION('',(1.,0.,0.));
#103=AXIS2_PLACEMENT_3D('',#100,#101,#102);
#104=CARTESIAN_POINT('',(100.,200.,300.));
#105=DIRECTION('',(0.,0.,1.));
#106=DIRECTION('',(0.,1.,0.));
#107=AXIS2_PLACEMENT_3D('',#104,#105,#106);
#108=CARTESIAN_POINT('',(-50.,40.,10.));
#109=AXIS2_PLACEMENT_3D('',#108,#101,#102);
#15=SHAPE_REPRESENTATION('',(#103,#107,#109),#20);
#16=SHAPE_DEFINITION_REPRESENTATION(#14,#15);
#21=PRODUCT('1SK12150000','\\X2\\524D8F2A524D64CB6CE5677F\\X0\\','Front Fender',(#2));
#22=PRODUCT_DEFINITION_FORMATION('','',#21);
#23=PRODUCT_DEFINITION('design','',#22,#3);
#25=PRODUCT_DEFINITION_SHAPE('','',#23);
#300=CARTESIAN_POINT('',(0.,0.,0.));
#301=CARTESIAN_POINT('',(0.,0.,40.));
#302=AXIS2_PLACEMENT_3D('',#300,#101,#102);
#303=AXIS2_PLACEMENT_3D('',#301,#101,#102);
#304=CARTESIAN_POINT('',(15.,0.,0.));
#305=CARTESIAN_POINT('',(15.,0.,40.));
#306=VERTEX_POINT('',#304);
#307=VERTEX_POINT('',#305);
#308=CIRCLE('',#302,15.);
#309=CIRCLE('',#303,15.);
#310=LINE('',#304,#311);
#311=VECTOR('',#101,1.);
#312=EDGE_CURVE('',#306,#306,#308,.T.);
#313=EDGE_CURVE('',#307,#307,#309,.T.);
#314=EDGE_CURVE('',#306,#307,#310,.T.);
#315=ORIENTED_EDGE('',*,*,#312,.F.);
#316=ORIENTED_EDGE('',*,*,#314,.T.);
#317=ORIENTED_EDGE('',*,*,#313,.T.);
#318=ORIENTED_EDGE('',*,*,#314,.F.);
#319=EDGE_LOOP('',(#315,#316,#317,#318));
#320=FACE_OUTER_BOUND('',#319,.T.);
#321=CYLINDRICAL_SURFACE('',#302,15.);
#322=ADVANCED_FACE('',(#320),#321,.T.);
#323=ORIENTED_EDGE('',*,*,#312,.T.);
#324=EDGE_LOOP('',(#323));
#325=FACE_OUTER_BOUND('',#324,.T.);
#326=PLANE('',#302);
#327=ADVANCED_FACE('',(#325),#326,.F.);
#328=ORIENTED_EDGE('',*,*,#313,.T.);
#329=EDGE_LOOP('',(#328));
#330=FACE_OUTER_BOUND('',#329,.T.);
#331=PLANE('',#303);
#332=ADVANCED_FACE('',(#330),#331,.T.);
#333=CLOSED_SHELL('',(#322,#327,#332));
#334=MANIFOLD_SOLID_BREP('Body.1',#333);
#24=ADVANCED_BREP_SHAPE_REPRESENTATION('',(#103,#334),#20);
#26=SHAPE_DEFINITION_REPRESENTATION(#25,#24);
#400=COLOUR_RGB('',0.85,0.15,0.20);
#401=FILL_AREA_STYLE_COLOUR('',#400);
#402=FILL_AREA_STYLE('',(#401));
#403=SURFACE_STYLE_FILL_AREA(#402);
#404=SURFACE_SIDE_STYLE('',(#403));
#405=SURFACE_STYLE_USAGE(.BOTH.,#404);
#406=PRESENTATION_STYLE_ASSIGNMENT((#405));
#407=STYLED_ITEM('',(#406),#334);
#408=MECHANICAL_DESIGN_GEOMETRIC_PRESENTATION_REPRESENTATION('',(#407),#20);
#44=(REPRESENTATION_RELATIONSHIP(' ',' ',#24,#15)REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION(#45)SHAPE_REPRESENTATION_RELATIONSHIP());
#45=ITEM_DEFINED_TRANSFORMATION(' ',' ',#103,#107);
#46=NEXT_ASSEMBLY_USAGE_OCCURRENCE('1','inst_A','',#13,#23,$);
#47=PRODUCT_DEFINITION_SHAPE('','',#46);
#48=CONTEXT_DEPENDENT_SHAPE_REPRESENTATION(#44,#47);
#54=(REPRESENTATION_RELATIONSHIP(' ',' ',#24,#15)REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION(#55)SHAPE_REPRESENTATION_RELATIONSHIP());
#55=ITEM_DEFINED_TRANSFORMATION(' ',' ',#103,#109);
#56=NEXT_ASSEMBLY_USAGE_OCCURRENCE('2','inst_B','',#13,#23,$);
#57=PRODUCT_DEFINITION_SHAPE('','',#56);
#58=CONTEXT_DEPENDENT_SHAPE_REPRESENTATION(#54,#57);
ENDSEC;
END-ISO-10303-21;
`;
  return new TextEncoder().encode(step);
}

describe('parsePartitionedStepBlob (Streaming CSR + Partitioned OpenCASCADE NURBS STEP)', () => {
  it('matches monolithic OpenCASCADE world bounds, reuses instanced prototypes, decodes UTF-16BE names, and preserves B-Rep colors', async () => {
    const bytes = buildCurvedCatiaStepAssembly();
    const exactBuf = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(exactBuf).set(bytes);

    const monolithic = await loadCadModelFromBuffer(exactBuf, 'm3641_sub.stp');
    const progressMessages: string[] = [];
    const partitioned = await parsePartitionedStepBlob(
      new Blob([exactBuf]),
      'm3641_sub.stp',
      (msg) => progressMessages.push(msg),
    );

    expect(progressMessages.length).toBeGreaterThan(0);
    expect(partitioned.format).toBe('step');
    expect(partitioned.stats.occurrenceCount).toBe(2);
    // 1 unique cylinder prototype instanced across 2 assembly occurrences
    expect(partitioned.stats.uniquePrototypeCount).toBe(1);
    expect(partitioned.stats.totalTriangles).toBeGreaterThanOrEqual(
      monolithic.stats.totalTriangles,
    );

    // World-space bounding box matches OpenCASCADE C++ assembly placement (partitioned per-part tessellation
    // approximates R=15mm cylinder to 114.996mm vs monolithic 114.891mm chord sagitta; both match within 0.11 mm)
    for (let axis = 0; axis < 3; axis++) {
      expect(partitioned.bounds.min[axis]).toBeCloseTo(
        monolithic.bounds.min[axis],
        0,
      );
      expect(partitioned.bounds.max[axis]).toBeCloseTo(
        monolithic.bounds.max[axis],
        0,
      );
    }

    // Decoded \X2\...\X0\ Chinese part name + part ID
    expect(partitioned.occurrences[0].name).toBe('1SK12150000 — 前輪前擋泥板');

    // Preserved STYLED_ITEM red color matching OpenCASCADE's Quantity_Color sRGB->LinearRGB conversion
    const monoProto = Object.values(monolithic.prototypes)[0];
    const proto = Object.values(partitioned.prototypes)[0];
    expect(proto.colors[0]).toBeCloseTo(monoProto.colors[0], 4);
    expect(proto.colors[1]).toBeCloseTo(monoProto.colors[1], 4);
    expect(proto.colors[2]).toBeCloseTo(monoProto.colors[2], 4);
    expect(proto.colors[0]).toBeGreaterThan(proto.colors[1] * 10);
  });

  const m3641Path =
    '/Users/arlen/Downloads/261117 M3641 self drive_20261117.stp';
  const runM3641E2E =
    process.env.VERIFY_M3641_STEP === '1' && fs.existsSync(m3641Path);

  it.skipIf(!runM3641E2E)(
    'loads 636 MB 261117 M3641 self drive_20261117.stp end-to-end via loadCadModelFromFile without WASM OOM',
    async () => {
      const fd = fs.openSync(m3641Path, 'r');
      const stat = fs.fstatSync(fd);

      // Zero-RAM disk-backed Blob shim so Node doesn't buffer 636 MB into memory up front (mirrors browser File.slice)
      const makeDiskSlice = (start: number, end: number): Blob => {
        const s = Math.max(0, Math.min(stat.size, start));
        const e = Math.max(s, Math.min(stat.size, end));
        return {
          size: e - s,
          slice(relStart = 0, relEnd = e - s) {
            return makeDiskSlice(s + relStart, s + relEnd);
          },
          async arrayBuffer(): Promise<ArrayBuffer> {
            const len = e - s;
            const buf = Buffer.allocUnsafe(len);
            fs.readSync(fd, buf, 0, len, s);
            return buf.buffer.slice(
              buf.byteOffset,
              buf.byteOffset + buf.byteLength,
            );
          },
        } as unknown as Blob;
      };

      try {
        const diskFile = makeDiskSlice(0, stat.size);
        const model = await loadCadModelFromFile(
          diskFile,
          '261117 M3641 self drive_20261117.stp',
        );
        expect(model.format).toBe('step');
        expect(model.stats.uniquePrototypeCount).toBeGreaterThan(900);
        expect(model.stats.occurrenceCount).toBeGreaterThan(2500);
        expect(model.stats.totalTriangles).toBeGreaterThan(100_000);
        expect(model.bounds.diagonal).toBeGreaterThan(5000);
      } finally {
        fs.closeSync(fd);
      }
    },
    420_000,
  );
});
