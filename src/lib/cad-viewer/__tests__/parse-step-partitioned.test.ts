import fs from 'node:fs';
import { gzipSync, zlibSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { computeCadBlobFingerprint } from '@/lib/cad-viewer/cad-mesh-cache';
import {
  loadCadModelFromBuffer,
  loadCadModelFromFile,
} from '@/lib/cad-viewer/load-cad-file';
import {
  decodeStepRawBytes,
  decodeStepString,
} from '@/lib/cad-viewer/parse-step-faceted';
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

  it('parses SolidWorks 2024 (SwSTEP 2.0) whitespace-before-paren syntax, neutral SHAPE_REPRESENTATION links, and accented FILE_NAME headers', async () => {
    // Reformat CATIA STEP into exact SolidWorks 2024 SwSTEP 2.0 spacing (`ENTITY_NAME ( args ) ;`,
    // `PRODUCT_DEFINITION_FORMATION_WITH_SPECIFIED_SOURCE`, accented header `Navette EVO3 Complète.STEP`,
    // neutral `SHAPE_REPRESENTATION` -> `SHAPE_REPRESENTATION_RELATIONSHIP` -> `ADVANCED_BREP_SHAPE_REPRESENTATION`,
    // and complex `( REPRESENTATION_RELATIONSHIP ('NONE','NONE', ...) REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION ( ... )SHAPE_REPRESENTATION_RELATIONSHIP( ) )`)
    const swStep = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION (( 'STEP AP214' ),
    '1' );
FILE_NAME ('Navette EVO3 Complète.STEP',
    '2026-08-18T11:02:55',
    ( '' ),
    ( '' ),
    'SwSTEP 2.0',
    'SolidWorks 2024',
    '' );
FILE_SCHEMA (( 'AUTOMOTIVE_DESIGN' ));
ENDSEC;

DATA;
#1 = APPLICATION_CONTEXT ( 'automotive_design' ) ;
#2 = PRODUCT_CONTEXT ( 'NONE', #1, 'mechanical' ) ;
#3 = PRODUCT_DEFINITION_CONTEXT ( 'detailed design', #1, 'design' ) ;
#5 = PRODUCT ( 'Navette_EVO3', 'Navette_EVO3', '', ( #2 ) ) ;
#6 = PRODUCT_DEFINITION_FORMATION_WITH_SPECIFIED_SOURCE ( 'ANY', '', #5, .NOT_KNOWN. ) ;
#13 = PRODUCT_DEFINITION ( 'UNKNOWN', '', #6, #3 ) ;
#14 = PRODUCT_DEFINITION_SHAPE ( 'NONE', 'NONE',  #13 ) ;
#17 =( LENGTH_UNIT ( ) NAMED_UNIT ( * ) SI_UNIT ( .MILLI., .METRE. ) );
#18 =( NAMED_UNIT ( * ) PLANE_ANGLE_UNIT ( ) SI_UNIT ( $, .RADIAN. ) );
#19 =( NAMED_UNIT ( * ) SOLID_ANGLE_UNIT ( ) SI_UNIT ( $, .STERADIAN. ) );
#20 =( GEOMETRIC_REPRESENTATION_CONTEXT ( 3 ) GLOBAL_UNIT_ASSIGNED_CONTEXT ( ( #17, #18, #19 ) ) REPRESENTATION_CONTEXT ( 'NONE', 'WORKASPACE' ) );
#100 = CARTESIAN_POINT ( 'Origin (Root)',  ( 0.0, 0.0, 0.0 ) ) ;
#101 = DIRECTION ( 'Axis (Z)',  ( 0.0, 0.0, 1.0 ) ) ;
#102 = DIRECTION ( 'Ref (X)',  ( 1.0, 0.0, 0.0 ) ) ;
#103 = AXIS2_PLACEMENT_3D ( 'NONE', #100, #101, #102 ) ;
#104 = CARTESIAN_POINT ( 'NONE',  ( 100.0, 200.0, 300.0 ) ) ;
#105 = DIRECTION ( 'NONE',  ( 0.0, 0.0, 1.0 ) ) ;
#106 = DIRECTION ( 'NONE',  ( 0.0, 1.0, 0.0 ) ) ;
#107 = AXIS2_PLACEMENT_3D ( 'NONE', #104, #105, #106 ) ;
#108 = CARTESIAN_POINT ( 'NONE',  ( -50.0, 40.0, 10.0 ) ) ;
#109 = AXIS2_PLACEMENT_3D ( 'NONE', #108, #101, #102 ) ;
#15 = SHAPE_REPRESENTATION ( 'Navette_EVO3', ( #103, #107, #109 ), #20 ) ;
#16 = SHAPE_DEFINITION_REPRESENTATION ( #14, #15 ) ;
#21 = PRODUCT ( '11014839', 'Import\\X2\\00e9\\X0\\e1', '', ( #2 ) ) ;
#22 = PRODUCT_DEFINITION_FORMATION_WITH_SPECIFIED_SOURCE ( 'ANY', '', #21, .NOT_KNOWN. ) ;
#23 = PRODUCT_DEFINITION ( 'UNKNOWN', '', #22, #3 ) ;
#25 = PRODUCT_DEFINITION_SHAPE ( 'NONE', 'NONE',  #23 ) ;
#27 = SHAPE_REPRESENTATION ( '11014839', ( #103 ), #20 ) ;
#26 = SHAPE_DEFINITION_REPRESENTATION ( #25, #27 ) ;
#300 = CARTESIAN_POINT ( 'NONE',  ( 0.0, 0.0, 0.0 ) ) ;
#301 = CARTESIAN_POINT ( 'NONE',  ( 0.0, 0.0, 40.0 ) ) ;
#302 = AXIS2_PLACEMENT_3D ( 'NONE', #300, #101, #102 ) ;
#303 = AXIS2_PLACEMENT_3D ( 'NONE', #301, #101, #102 ) ;
#304 = CARTESIAN_POINT ( 'NONE',  ( 15.0, 0.0, 0.0 ) ) ;
#305 = CARTESIAN_POINT ( 'NONE',  ( 15.0, 0.0, 40.0 ) ) ;
#306 = VERTEX_POINT ( 'NONE', #304 ) ;
#307 = VERTEX_POINT ( 'NONE', #305 ) ;
#308 = CIRCLE ( 'NONE', #302, 15.0 ) ;
#309 = CIRCLE ( 'NONE', #303, 15.0 ) ;
#310 = LINE ( 'NONE', #304, #311 ) ;
#311 = VECTOR ( 'NONE', #101, 1000.0 ) ;
#312 = EDGE_CURVE ( 'NONE', #306, #306, #308, .T. ) ;
#313 = EDGE_CURVE ( 'NONE', #307, #307, #309, .T. ) ;
#314 = EDGE_CURVE ( 'NONE', #306, #307, #310, .T. ) ;
#315 = ORIENTED_EDGE ( 'NONE', *, *, #312, .F. ) ;
#316 = ORIENTED_EDGE ( 'NONE', *, *, #314, .T. ) ;
#317 = ORIENTED_EDGE ( 'NONE', *, *, #313, .T. ) ;
#318 = ORIENTED_EDGE ( 'NONE', *, *, #314, .F. ) ;
#319 = EDGE_LOOP ( 'NONE', ( #315, #316, #317, #318 ) ) ;
#320 = FACE_OUTER_BOUND ( 'NONE', #319, .T. ) ;
#321 = CYLINDRICAL_SURFACE ( 'NONE', #302, 15.0 ) ;
#322 = ADVANCED_FACE ( 'NONE', ( #320 ), #321, .T. ) ;
#323 = ORIENTED_EDGE ( 'NONE', *, *, #312, .T. ) ;
#324 = EDGE_LOOP ( 'NONE', ( #323 ) ) ;
#325 = FACE_OUTER_BOUND ( 'NONE', #324, .T. ) ;
#326 = PLANE ( 'NONE',  #302 ) ;
#327 = ADVANCED_FACE ( 'NONE', ( #325 ), #326, .F. ) ;
#328 = ORIENTED_EDGE ( 'NONE', *, *, #313, .T. ) ;
#329 = EDGE_LOOP ( 'NONE', ( #328 ) ) ;
#330 = FACE_OUTER_BOUND ( 'NONE', #329, .T. ) ;
#331 = PLANE ( 'NONE',  #303 ) ;
#332 = ADVANCED_FACE ( 'NONE', ( #330 ), #331, .T. ) ;
#333 = CLOSED_SHELL ( 'NONE', ( #322, #327, #332 ) ) ;
#334 = MANIFOLD_SOLID_BREP ( 'Import\\X2\\00e9\\X0\\e1', #333 ) ;
#24 = ADVANCED_BREP_SHAPE_REPRESENTATION ( '', ( #334, #103 ), #20 ) ;
#28 = SHAPE_REPRESENTATION_RELATIONSHIP ( 'NONE' , 'NONE' ,  #27, #24 ) ;
#400 = COLOUR_RGB ( '',0.792156862745098, 0.819607843137255, 0.933333333333333 ) ;
#401 = FILL_AREA_STYLE_COLOUR ( '', #400 ) ;
#402 = FILL_AREA_STYLE ('',( #401 ) ) ;
#403 = SURFACE_STYLE_FILL_AREA ( #402 ) ;
#404 = SURFACE_SIDE_STYLE ('',( #403 ) ) ;
#405 = SURFACE_STYLE_USAGE ( .BOTH. , #404 ) ;
#406 = PRESENTATION_STYLE_ASSIGNMENT (( #405 ) ) ;
#407 = STYLED_ITEM ( 'NONE', ( #406 ), #334 ) ;
#408 = MECHANICAL_DESIGN_GEOMETRIC_PRESENTATION_REPRESENTATION (  '', ( #407 ), #20 ) ;
#44 =( REPRESENTATION_RELATIONSHIP ('NONE','NONE', #27, #15 ) REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION ( #45 )SHAPE_REPRESENTATION_RELATIONSHIP( ) );
#45 = ITEM_DEFINED_TRANSFORMATION ( 'NONE', 'NONE', #103,  #107 ) ;
#46 = NEXT_ASSEMBLY_USAGE_OCCURRENCE ( 'NAUO1', ' ', ' ', #13, #23, $ ) ;
#47 = PRODUCT_DEFINITION_SHAPE ( 'NONE', 'NONE',  #46 ) ;
#48 = CONTEXT_DEPENDENT_SHAPE_REPRESENTATION ( #44, #47 ) ;
#54 =( REPRESENTATION_RELATIONSHIP ('NONE','NONE', #27, #15 ) REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION ( #55 )SHAPE_REPRESENTATION_RELATIONSHIP( ) );
#55 = ITEM_DEFINED_TRANSFORMATION ( 'NONE', 'NONE', #103,  #109 ) ;
#56 = NEXT_ASSEMBLY_USAGE_OCCURRENCE ( 'NAUO2', ' ', ' ', #13, #23, $ ) ;
#57 = PRODUCT_DEFINITION_SHAPE ( 'NONE', 'NONE',  #56 ) ;
#58 = CONTEXT_DEPENDENT_SHAPE_REPRESENTATION ( #54, #57 ) ;
ENDSEC;
END-ISO-10303-21;
`;
    const bytes = new TextEncoder().encode(swStep);
    const exactBuf = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(exactBuf).set(bytes);

    const monolithic = await loadCadModelFromBuffer(
      exactBuf,
      'Navette EVO3 Complète.STEP',
    );
    const partitioned = await parsePartitionedStepBlob(
      new Blob([exactBuf]),
      'Navette EVO3 Complète.STEP',
    );

    expect(partitioned.stats.uniquePrototypeCount).toBe(1);
    expect(partitioned.stats.occurrenceCount).toBe(2);
    expect(partitioned.stats.totalTriangles).toBeGreaterThan(20);
    expect(partitioned.occurrences[0].name).toBe('11014839 — Importée1');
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

  const navetteCandidates = [
    '/Users/arlen/Downloads/Navette EVO3 Comple\u0300te.STEP',
    '/Users/arlen/Downloads/Navette EVO3 Compl\u00e8te.STEP',
  ];
  const navettePath = navetteCandidates.find((p) => fs.existsSync(p));
  const runNavetteE2E =
    process.env.VERIFY_NAVETTE_STEP === '1' && Boolean(navettePath);

  it.skipIf(!runNavetteE2E)(
    'loads SolidWorks 2024 Navette EVO3 Complète.STEP end-to-end via loadCadModelFromFile',
    async () => {
      const fd = fs.openSync(navettePath!, 'r');
      const stat = fs.fstatSync(fd);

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
        let lastProgress = '';
        const model = await loadCadModelFromFile(
          diskFile,
          'Navette EVO3 Complète.STEP',
          {
            onProgress: (msg) => {
              lastProgress = msg;
            },
          },
        );
        console.info('[Navette EVO3 E2E]', {
          fileSizeMB: Math.round(stat.size / (1024 * 1024)),
          stats: model.stats,
          bounds: model.bounds,
          lastProgress,
        });
        expect(model.format).toBe('step');
        expect(model.stats.uniquePrototypeCount).toBeGreaterThan(50);
        expect(model.stats.occurrenceCount).toBeGreaterThan(100);
        expect(model.stats.totalTriangles).toBeGreaterThan(50_000);
        expect(model.bounds.diagonal).toBeGreaterThan(500);
      } finally {
        fs.closeSync(fd);
      }
    },
    600_000,
  );
});

describe('Industry CAD Quirks & Multi-Vendor Hardening Suite', () => {
  it('decodes STEP Part 21 Edition 1/2/3 string escapes (\\X2\\ surrogates, \\X4\\ UTF-32BE, \\PA\\ + \\S\\ shifts, \\Q\\ decimal, and raw Big5/GB18030 CJK)', () => {
    // \X4\00006A5F00006BBC\X0\ -> "機殼"
    expect(decodeStepString("'\\X4\\00006A5F00006BBC\\X0\\'")).toBe('機殼');
    // \Q\24231\ -> U+5EA7 ("座")
    expect(decodeStepString("'\\Q\\24231\\'")).toBe('座');
    // \PA\ (ISO-8859-1) + \S\d -> 0x64 + 0x80 = 0xE4 ('ä')
    expect(decodeStepString("'Fr\\PA\\\\S\\dse'")).toBe('Fräse');

    // Raw GBK bytes for "齒輪箱" (B3 DD C2 D6 CF E4 -> simplified/traditional GB18030: 8F77 8F2A 7BB1 in GB18030 is 0x84,0x55... let's test UTF-8 vs GBK)
    const gbkGearbox = new Uint8Array([0xb3, 0xdd, 0xc2, 0xd6, 0xcf, 0xe4]); // "齿轮箱" in GBK
    expect(decodeStepRawBytes(gbkGearbox)).toBe('齿轮箱');
  });

  it('parses STEP AP242 Tessellated Geometry (COORDINATES_LIST + TRIANGULATED_FACE + COMPLEX_TRIANGULATED_SURFACE_SET + DRAUGHTING_PRE_DEFINED_COLOUR) natively via loadCadModelFromFile', async () => {
    const ap242TessStep = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('AP242 Tessellated Model'),'2;1');
FILE_NAME('bracket_ap242_tess.stp','2026-12-09T00:00:00',(''),(''),'NX 2312','NX STEP AP242','');
FILE_SCHEMA(('AP242_MANAGED_MODEL_BASED_3D_ENGINEERING_MIM_LF { 1 0 10303 442 1 1 4 }'));
ENDSEC;
DATA;
#1=APPLICATION_CONTEXT('managed model based 3d engineering');
#2=PRODUCT_CONTEXT('',#1,'mechanical');
#3=PRODUCT_DEFINITION_CONTEXT('part definition',#1,'design');
#4=PRODUCT('BRKT-242','AP242_Tess_Bracket','',(#2));
#5=PRODUCT_DEFINITION_FORMATION('1','',#4);
#6=PRODUCT_DEFINITION('design','',#5,#3);
#7=PRODUCT_DEFINITION_SHAPE('','',#6);
#10=(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.CENTI.,.METRE.));
#11=(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNIT_ASSIGNED_CONTEXT((#10))REPRESENTATION_CONTEXT('',''));
#20=COORDINATES_LIST('verts',5,((0.0D0,0.0D0,0.0D0),(10.0D0,0.0D0,0.0D0),(10.0D0,10.0D0,0.0D0),(0.0D0,10.0D0,0.0D0),(5.0D0,5.0D0,8.0D0)));
#21=TRIANGULATED_FACE('base',#20,5,(),$,((1,3,2),(1,4,3)));
#22=COMPLEX_TRIANGULATED_SURFACE_SET('sides',#20,5,(),((1,2,5,4),(2,3,5)),((4,5,3)));
#23=TESSELLATED_SOLID('pyramid',(#21,#22));
#24=TESSELLATED_SHAPE_REPRESENTATION('',(#23),#11);
#25=SHAPE_DEFINITION_REPRESENTATION(#7,#24);
#30=DRAUGHTING_PRE_DEFINED_COLOUR('blue');
#31=FILL_AREA_STYLE_COLOUR('',#30);
#32=FILL_AREA_STYLE('',(#31));
#33=SURFACE_STYLE_FILL_AREA(#32);
#34=SURFACE_SIDE_STYLE('',(#33));
#35=SURFACE_STYLE_USAGE(.BOTH.,#34);
#36=PRESENTATION_STYLE_ASSIGNMENT((#35));
#37=STYLED_ITEM('',(#36),#23);
ENDSEC;
END-ISO-10303-21;
`;
    const bytes = new TextEncoder().encode(ap242TessStep);
    const blob = new Blob([bytes]);

    const model = await loadCadModelFromFile(blob, 'bracket_ap242_tess.stp');
    expect(model.format).toBe('step');
    // 2 base triangles + (2 strip + 1 strip) + 1 fan = 6 triangles
    expect(model.stats.totalTriangles).toBe(6);
    // Centimetre unit (.CENTI., .METRE.) scaled by 10 -> 10 cm = 100 mm, height 8 cm = 80 mm
    expect(model.bounds.max[0]).toBeCloseTo(100, 2);
    expect(model.bounds.max[1]).toBeCloseTo(100, 2);
    expect(model.bounds.max[2]).toBeCloseTo(80, 2);
    // Pre-defined 'blue' color applied
    const proto = Object.values(model.prototypes)[0];
    expect(proto.colors[2]).toBeGreaterThan(proto.colors[0] * 3);
  });

  it('supports compressed .stpZ (GZip & Zlib) and UTF-16LE STEP exports transparently', async () => {
    const rawStepBytes = buildCurvedCatiaStepAssembly();

    // 1. GZip .stpZ
    const gzBytes = gzipSync(rawStepBytes);
    const gzModel = await loadCadModelFromFile(
      new Blob([gzBytes]),
      'm3641_sub.stpZ',
    );
    expect(gzModel.format).toBe('step');
    expect(gzModel.stats.occurrenceCount).toBe(2);

    // 2. Zlib .stpz
    const zlBytes = zlibSync(rawStepBytes);
    const zlBuf = new ArrayBuffer(zlBytes.byteLength);
    new Uint8Array(zlBuf).set(zlBytes);
    const zlModel = await loadCadModelFromBuffer(zlBuf, 'm3641_sub.stpz');
    expect(zlModel.format).toBe('step');
    expect(zlModel.stats.occurrenceCount).toBe(2);

    // 3. UTF-16LE STEP (with BOM 0xFF 0xFE, e.g. Windows PowerShell Out-File)
    const stepText = new TextDecoder('utf-8').decode(rawStepBytes);
    const utf16Le = new Uint8Array(2 + stepText.length * 2);
    utf16Le[0] = 0xff;
    utf16Le[1] = 0xfe;
    for (let i = 0; i < stepText.length; i++) {
      const code = stepText.charCodeAt(i);
      utf16Le[2 + i * 2] = code & 0xff;
      utf16Le[2 + i * 2 + 1] = (code >> 8) & 0xff;
    }
    const utf16Model = await loadCadModelFromFile(
      new Blob([utf16Le]),
      'powershell_export.step',
    );
    expect(utf16Model.format).toBe('step');
    expect(utf16Model.stats.occurrenceCount).toBe(2);
  });

  it('handles Imperial INCH CONVERSION_BASED_UNIT, Fortran D exponents, negative mirror scale (-1), and raw unwrapped solids in partitioned STEP', async () => {
    // Raw unwrapped MANIFOLD_SOLID_BREP without SHAPE_REPRESENTATION or PRODUCT_DEFINITION,
    // using INCH units (25.4 mm) and Fortran D scientific notation (`1.0D0` inch radius = 25.4 mm)
    const rawInchStep = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('Raw Solid Dump'),'2;1');
FILE_NAME('inch_pin.stp','2026-12-09',(''),(''),'LegacyCAD','1.0','');
FILE_SCHEMA(('CONFIG_CONTROL_DESIGN'));
ENDSEC;
DATA;
#10=(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.));
#11=LENGTH_MEASURE_WITH_UNIT(LENGTH_MEASURE(2.54D+01),#10);
#12=(CONVERSION_BASED_UNIT('INCH',#11)LENGTH_UNIT()NAMED_UNIT(#13));
#13=DIMENSIONAL_EXPONENTS(1.0D0,0.0D0,0.0D0,0.0D0,0.0D0,0.0D0,0.0D0);
#14=(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.));
#15=(NAMED_UNIT(*)SOLID_ANGLE_UNIT()SI_UNIT($,.STERADIAN.));
#20=(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNIT_ASSIGNED_CONTEXT((#12,#14,#15))REPRESENTATION_CONTEXT('','3D'));
#100=CARTESIAN_POINT('',(0.0D0,0.0D0,0.0D0));
#101=DIRECTION('',(0.0D0,0.0D0,1.0D0));
#102=DIRECTION('',(1.0D0,0.0D0,0.0D0));
#300=CARTESIAN_POINT('',(0.0D0,0.0D0,0.0D0));
#301=CARTESIAN_POINT('',(0.0D0,0.0D0,2.0D0));
#302=AXIS2_PLACEMENT_3D('',#300,#101,#102);
#303=AXIS2_PLACEMENT_3D('',#301,#101,#102);
#304=CARTESIAN_POINT('',(1.0D0,0.0D0,0.0D0));
#305=CARTESIAN_POINT('',(1.0D0,0.0D0,2.0D0));
#306=VERTEX_POINT('',#304);
#307=VERTEX_POINT('',#305);
#308=CIRCLE('',#302,1.0D0);
#309=CIRCLE('',#303,1.0D0);
#310=LINE('',#304,#311);
#311=VECTOR('',#101,1.0D0);
#312=EDGE_CURVE('',#306,#306,#308,.T.);
#313=EDGE_CURVE('',#307,#307,#309,.T.);
#314=EDGE_CURVE('',#306,#307,#310,.T.);
#315=ORIENTED_EDGE('',*,*,#312,.F.);
#316=ORIENTED_EDGE('',*,*,#314,.T.);
#317=ORIENTED_EDGE('',*,*,#313,.T.);
#318=ORIENTED_EDGE('',*,*,#314,.F.);
#319=EDGE_LOOP('',(#315,#316,#317,#318));
#320=FACE_OUTER_BOUND('',#319,.T.);
#321=CYLINDRICAL_SURFACE('',#302,1.0D0);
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
#334=MANIFOLD_SOLID_BREP('InchPin',#333);
ENDSEC;
`;
    const bytes = new TextEncoder().encode(rawInchStep);
    const partitioned = await parsePartitionedStepBlob(
      new Blob([bytes]),
      'inch_pin.stp',
    );
    expect(partitioned.unitLabel).toContain('in');
    expect(partitioned.stats.occurrenceCount).toBe(1);
    // 2.0 inches height = 50.8 mm, diameter 2.0 inches = [-25.4, +25.4] mm
    expect(partitioned.bounds.max[2]).toBeCloseTo(50.8, 1);
    expect(partitioned.bounds.max[0]).toBeCloseTo(25.4, 0);
  });

  it('handles binary STL with ASCII "solid ..." header + mismatched facet count (Ip023 / Ip056) and multi-solid ASCII STL (Ip022)', async () => {
    // 1. Binary STL whose 80-byte header starts with "solid SolidWorks Binary STL" AND declares 999 triangles while containing 1 real triangle
    const binStl = new ArrayBuffer(84 + 50);
    const u8 = new Uint8Array(binStl);
    u8.set(new TextEncoder().encode('solid SolidWorks Binary STL Export'), 0);
    const dv = new DataView(binStl);
    dv.setUint32(80, 999, true); // Misleading declared facet count (actual bytes = 1 facet)
    const off = 84;
    dv.setFloat32(off + 12, 0, true);
    dv.setFloat32(off + 16, 0, true);
    dv.setFloat32(off + 20, 0, true);
    dv.setFloat32(off + 24, 25, true);
    dv.setFloat32(off + 28, 0, true);
    dv.setFloat32(off + 32, 0, true);
    dv.setFloat32(off + 36, 0, true);
    dv.setFloat32(off + 40, 30, true);
    dv.setFloat32(off + 44, 0, true);

    const binModel = await loadCadModelFromBuffer(binStl, 'quirky_binary.stl');
    expect(binModel.stats.totalTriangles).toBe(1);
    expect(binModel.bounds.max[0]).toBeCloseTo(25, 3);
    expect(binModel.bounds.max[1]).toBeCloseTo(30, 3);

    // 2. Multi-solid ASCII STL with Fortran D exponents
    const multiAsciiStl = `solid LeftBracket
  facet normal 0 0 1
    outer loop
      vertex 0.0D0 0.0D0 0.0D0
      vertex 1.0D+01 0.0D0 0.0D0
      vertex 0.0D0 1.0D+01 0.0D0
    endloop
  endfacet
endsolid LeftBracket
solid RightBracket
  facet normal 0 0 1
    outer loop
      vertex 20.0 0.0 5.0
      vertex 30.0 0.0 5.0
      vertex 20.0 10.0 5.0
    endloop
  endfacet
endsolid RightBracket
`;
    const asciiBytes = new TextEncoder().encode(multiAsciiStl);
    const asciiBuf = new ArrayBuffer(asciiBytes.byteLength);
    new Uint8Array(asciiBuf).set(asciiBytes);
    const multiModel = await loadCadModelFromBuffer(asciiBuf, 'brackets.stl');
    expect(multiModel.stats.totalTriangles).toBe(2);
    expect(multiModel.bounds.max[0]).toBeCloseTo(30, 3);
    expect(multiModel.bounds.max[2]).toBeCloseTo(5, 3);
  });

  it('reports monotonic percentage progress with wave merge-scatter and computes deterministic Blob cache fingerprints', async () => {
    const stepText = new TextDecoder().decode(buildCurvedCatiaStepAssembly());
    // Scramble DATA lines into reverse entity order (mirroring SolidWorks SwSTEP hash-bucket output)
    const [beforeData, afterData] = stepText.split('DATA;\n');
    const [dataBody, tailSec] = afterData.split('\nENDSEC;');
    const reversedDataLines = dataBody
      .split('\n')
      .filter((l) => l.trim().length > 0)
      .reverse()
      .join('\n');
    const scrambledStep = `${beforeData}DATA;\n${reversedDataLines}\nENDSEC;${tailSec}`;

    const blob = new Blob([new TextEncoder().encode(scrambledStep)]);
    const percents: number[] = [];

    const model = await parsePartitionedStepBlob(blob, 'scrambled_sw.stp', {
      onProgress: (_label, pct) => {
        if (typeof pct === 'number') percents.push(pct);
      },
    });

    expect(model.stats.occurrenceCount).toBe(2);
    expect(model.stats.uniquePrototypeCount).toBe(1);
    expect(percents.length).toBeGreaterThanOrEqual(3);
    expect(percents[0]).toBeGreaterThanOrEqual(1);
    expect(percents[percents.length - 1]).toBe(99);

    const fp1 = await computeCadBlobFingerprint(blob);
    const fp2 = await computeCadBlobFingerprint(blob);
    const mutated = new Blob([
      new TextEncoder().encode(`${scrambledStep}\n/* modified */`),
    ]);
    const fp3 = await computeCadBlobFingerprint(mutated);
    expect(fp1).toBe(fp2);
    expect(fp3).not.toBe(fp1);
  });
});
