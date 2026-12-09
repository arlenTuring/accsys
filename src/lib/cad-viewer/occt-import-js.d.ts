declare module 'occt-import-js' {
  export interface OcctBrepFace {
    first: number;
    last: number;
    color: [number, number, number] | null;
  }

  export interface OcctMesh {
    name?: string;
    color?: [number, number, number];
    brep_faces?: OcctBrepFace[];
    attributes: {
      position: { array: number[] };
      normal?: { array: number[] };
    };
    index: { array: number[] };
  }

  export interface OcctNode {
    name?: string;
    meshes: number[];
    children: OcctNode[];
  }

  export interface OcctImportResult {
    success: boolean;
    root?: OcctNode;
    meshes: OcctMesh[];
  }

  export interface OcctTriangulationParams {
    linearUnit?: 'millimeter' | 'centimeter' | 'meter' | 'inch' | 'foot';
    linearDeflectionType?: 'bounding_box_ratio' | 'absolute_value';
    linearDeflection?: number;
    angularDeflection?: number;
  }

  export interface OcctModule {
    ReadStepFile(
      content: Uint8Array,
      params: OcctTriangulationParams | null,
    ): OcctImportResult;
    ReadIgesFile(
      content: Uint8Array,
      params: OcctTriangulationParams | null,
    ): OcctImportResult;
    ReadBrepFile(
      content: Uint8Array,
      params: OcctTriangulationParams | null,
    ): OcctImportResult;
  }

  export interface OcctInitOptions {
    locateFile?: (path: string, scriptDirectory: string) => string;
  }

  export default function occtimportjs(
    options?: OcctInitOptions,
  ): Promise<OcctModule>;
}

declare module '*/public/occt-import-js.js' {
  import occtimportjs from 'occt-import-js';
  export default occtimportjs;
}
