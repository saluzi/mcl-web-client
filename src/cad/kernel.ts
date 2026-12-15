import { createInstance } from 'libcascade/single/init';
import wasmUrl from 'libcascade/single/wasm?url';
import { base64ToBytes } from './base64';
import type { BrepWriteVersion } from './brep-settings';
import { formatOcctError } from './errors';
import {
  DEFAULT_KERNEL_MEMORY_MB,
  getKernelMemoryMb,
  kernelMemoryBytes,
} from './kernel-settings';
import type { ReferenceFormat } from './reference-model';
import type { SketchDocument } from './sketch';
import type {
  BodyInfo,
  BodyMesh,
  CurveKind,
  EdgeInfo,
  FaceInfo,
  MeshEdge,
  MeshFace,
  MeshShell,
  MeshWire,
  OccHandle,
  OccShapeKind,
  ShellInfo,
  SurfaceKind,
  Vec3,
  VertexInfo,
  WireInfo,
} from './types';

const LINEAR_DEFLECTION = 0.1;
const ANGULAR_DEFLECTION = 0.22;

// The payload header must match the document body: a V3 document (the format
// PythonOCC writes, including `PolygonOnTriangulations`) does not parse when
// its header was downgraded to V1, and some services rewrite the header
// without rewriting the body. Both versions are therefore tried explicitly.
const BREP_V3_HEADER = 'CASCADE Topology V3, (c) Open Cascade';
const BREP_V2_HEADER = 'CASCADE Topology V2, (c) Open Cascade';
const BREP_V1_HEADER = 'CASCADE Topology V1, (c) Matra-Datavision';
// The BREP reader receives this path as a bare C string through Embind, and
// names longer than ~10 characters are mangled by the binding. Keep it short.
const BREP_TEMP_PATH = '/in.brep';
// Binary `BinTools` payloads are staged separately from ASCII BREP.
const BREP_BINARY_TEMP_PATH = '/in.bin';
/** Embind enum names for the ASCII BREP writer's format versions. */
const BREP_FORMAT_VERSION_NAMES: Record<BrepWriteVersion, string> = {
  v1: 'TopTools_FormatVersion_VERSION_1',
  v2: 'TopTools_FormatVersion_VERSION_2',
  v3: 'TopTools_FormatVersion_VERSION_3',
};
// Reader paths are passed to Embind as bare C strings, so keep them short for
// the same reason as the export staging paths.
const REFERENCE_READER_PATHS: Record<ReferenceFormat, string> = {
  brep: BREP_TEMP_PATH,
  step: '/in.step',
  iges: '/in.igs',
  stl: '/in.stl',
};

const SHAPE_TYPE_VALUES: Record<string, number> = {
  TopAbs_COMPOUND: 0,
  TopAbs_COMPSOLID: 1,
  TopAbs_SOLID: 2,
  TopAbs_SHELL: 3,
  TopAbs_FACE: 4,
  TopAbs_WIRE: 5,
  TopAbs_EDGE: 6,
  TopAbs_VERTEX: 7,
  TopAbs_SHAPE: 8,
};

const ORIENTATION_VALUES: Record<string, number> = {
  TopAbs_FORWARD: 0,
  TopAbs_REVERSED: 1,
  TopAbs_INTERNAL: 2,
  TopAbs_EXTERNAL: 3,
};

const SURFACE_KINDS: Record<string, SurfaceKind> = {
  GeomAbs_Plane: 'plane',
  GeomAbs_Cylinder: 'cylinder',
  GeomAbs_Cone: 'cone',
  GeomAbs_Sphere: 'sphere',
  GeomAbs_Torus: 'torus',
  GeomAbs_BezierSurface: 'bezier',
  GeomAbs_BSplineSurface: 'bspline',
  GeomAbs_SurfaceOfRevolution: 'revolution',
  GeomAbs_SurfaceOfExtrusion: 'extrusion',
  GeomAbs_OffsetSurface: 'offset',
  GeomAbs_OtherSurface: 'other',
};

const CURVE_KINDS: Record<string, CurveKind> = {
  GeomAbs_Line: 'line',
  GeomAbs_Circle: 'circle',
  GeomAbs_Ellipse: 'ellipse',
  GeomAbs_Hyperbola: 'hyperbola',
  GeomAbs_Parabola: 'parabola',
  GeomAbs_BezierCurve: 'bezier',
  GeomAbs_BSplineCurve: 'bspline',
  GeomAbs_OffsetCurve: 'offset',
  GeomAbs_OtherCurve: 'other',
};

/** libcascade enumerations are string values; tolerate numeric fallbacks. */
const enumName = (value: unknown): string => {
  if (typeof value === 'string') return value;
  if (typeof value === 'object' && value !== null && 'value' in value) {
    const inner = (value as { value: unknown }).value;
    return typeof inner === 'string' ? inner : String(inner);
  }
  return String(value);
};

const round = (value: number, digits = 1): number => {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
};

/**
 * Base64 content carried in a PM primitive's `brep` field.
 *
 * The documented contract is ASCII BREP text, but some services answer with
 * the file content still base64-encoded (optionally as a `data:` URL). Only a
 * payload made exclusively of the base64 alphabet is considered so a real
 * BREP document - which always contains punctuation such as `(`, `,` or `-` -
 * is never mistaken for one.
 */
function extractBase64Payload(value: string): string | null {
  const trimmed = value.trim();
  const dataUrl = /^data:[^,]*;base64,([\s\S]*)$/i.exec(trimmed);
  const raw = (dataUrl ? dataUrl[1] : trimmed).replace(/\s+/g, '');
  if (raw.length < 24 || raw.length % 4 !== 0) return null;
  return /^[A-Za-z0-9+/]+={0,2}$/.test(raw) ? raw : null;
}

export interface StoredBody {
  shape: any;
  solid: any;
  mesh: BodyMesh;
  occ: {
    faces: any[];
    edges: any[];
    wires: any[];
    shells: any[];
    vertices: any[];
  };
}

/**
 * A body built off-table. PM evaluation decodes several primitives
 * cooperatively and only commits them once every body succeeded, so a cancel
 * or a late decode failure leaves the previous scene untouched.
 */
export interface BuiltBody {
  id: string;
  mesh: BodyMesh;
  body: StoredBody;
}

/** Cooperative checkpoint supplied by the app's PM evaluation task. */
export type BodyCheckpoint = () => Promise<void>;

const emptyCheckpoint: BodyCheckpoint = async () => {};

/**
 * Detached copy of the body table used by undo/redo. Stored bodies are shared
 * by reference: their live OCCT shapes stay valid after leaving the scene, so
 * restoring a snapshot does not need to re-evaluate any script.
 */
export interface KernelSnapshot {
  bodies: ReadonlyMap<string, StoredBody>;
}

export interface KernelMemoryStatus {
  /** Configured pre-allocation target in megabytes. */
  targetMb: number;
  /** Heap size the libcascade instance was created with. */
  initialMb: number;
  /** Effective heap size after pre-allocation. */
  actualMb: number;
  heapBytes: number;
  preallocationFailed: boolean;
  message: string | null;
}

/** Geometry formats the kernel can serialize for node download. */
export type ExportFormat = 'step' | 'brep' | 'iges' | 'stl';

// STEP/IGES/BREP writers take a bare C string through Embind, so the staging
// names must stay short for the same reason BREP_TEMP_PATH does.
const EXPORT_PATHS: Record<Exclude<ExportFormat, 'stl'>, string> = {
  step: '/out.step',
  brep: '/out.brep',
  iges: '/out.igs',
};

interface FaceBuildResult {
  meshes: MeshFace[];
  shapes: any[];
}

interface EdgeBuildResult {
  meshes: MeshEdge[];
  shapes: any[];
}

interface VertexBuildResult {
  meshes: VertexInfo[];
  shapes: any[];
}

interface WireBuildResult {
  meshes: MeshWire[];
  shapes: any[];
}

interface ShellBuildResult {
  meshes: MeshShell[];
  shapes: any[];
}

const SHAPE_CLASS_NAMES: Record<number, string> = {
  0: 'TopoDS_Compound',
  1: 'TopoDS_CompSolid',
  2: 'TopoDS_Solid',
  3: 'TopoDS_Shell',
  4: 'TopoDS_Face',
  5: 'TopoDS_Wire',
  6: 'TopoDS_Edge',
  7: 'TopoDS_Vertex',
  8: 'TopoDS_Shape',
};

export class CadKernel {
  private oc: any;
  private bodies = new Map<string, StoredBody>();
  private sequence = 0;
  private memoryTargetMb = DEFAULT_KERNEL_MEMORY_MB;
  private memoryInitialMb = 0;
  private memoryActualMb = 0;
  private memoryHeapBytes = 0;
  private memoryPreallocationFailed = false;
  private memoryWarning: string | null = null;

  async init(): Promise<void> {
    // libcascade creates a fixed 128 MB heap (and grows it on demand). The
    // Settings value is therefore a pre-allocation target: after init we grow
    // the Emscripten heap to at least that size before any model is built.
    this.memoryTargetMb = getKernelMemoryMb();
    this.oc = await createInstance({
      locateFile: () => wasmUrl,
    });
    this.refreshMemoryStatus();
    this.memoryInitialMb = this.memoryActualMb;
    this.preallocateHeap(this.memoryTargetMb);
    this.refreshMemoryStatus();
    if (
      this.memoryActualMb < this.memoryTargetMb &&
      !this.memoryPreallocationFailed
    ) {
      this.memoryPreallocationFailed = true;
      this.memoryWarning = `The heap grew to ${this.memoryActualMb} MB, below the ${this.memoryTargetMb} MB target.`;
    }
  }

  private refreshMemoryStatus(): void {
    const memory = this.oc?.wasmMemory as WebAssembly.Memory | undefined;
    this.memoryHeapBytes = memory?.buffer.byteLength ?? 0;
    this.memoryActualMb = Math.round(this.memoryHeapBytes / (1024 * 1024));
  }

  private preallocateHeap(targetMb: number): void {
    const targetBytes = kernelMemoryBytes(targetMb);
    if (this.memoryHeapBytes >= targetBytes) return;
    const malloc = this.oc?._emscripten_builtin_malloc as
      | ((size: number) => number)
      | undefined;
    const free = this.oc?._emscripten_builtin_free as
      | ((pointer: number) => void)
      | undefined;
    if (typeof malloc !== 'function' || typeof free !== 'function') {
      this.memoryPreallocationFailed = true;
      this.memoryWarning =
        'The kernel does not expose its heap allocator; pre-allocation was skipped.';
      return;
    }
    try {
      // Allocate a block of the requested size (not just the difference)
      // because the allocator may already have free pages to reuse. The heap
      // stays grown after the block is released and the allocator reuses it.
      const pointer = malloc(targetBytes);
      if (!pointer) {
        this.memoryPreallocationFailed = true;
        this.memoryWarning = `Could not pre-allocate ${targetMb} MB of kernel heap.`;
        return;
      }
      free(pointer);
    } catch (error) {
      this.memoryPreallocationFailed = true;
      this.memoryWarning = this.getErrorMessage(error);
      console.warn('Geometry-kernel heap pre-allocation failed', error);
    }
  }

  /** Effective heap size of the running kernel, in megabytes. */
  getMemoryMb(): number {
    return this.memoryActualMb;
  }

  getMemoryTargetMb(): number {
    return this.memoryTargetMb;
  }

  getMemoryStatus(): KernelMemoryStatus {
    return {
      targetMb: this.memoryTargetMb,
      initialMb: this.memoryInitialMb,
      actualMb: this.memoryActualMb,
      heapBytes: this.memoryHeapBytes,
      preallocationFailed: this.memoryPreallocationFailed,
      message: this.memoryWarning,
    };
  }

  /** Human-readable message for JS, Embind or native WebAssembly errors. */
  getErrorMessage(error: unknown): string {
    return formatOcctError(this.oc, error);
  }

  /**
   * Register one script-produced OCCT shape as a renderable primitive. The
   * shape stays live; its faces/edges/vertices/wires/shells are stored in
   * parallel arrays and exposed through getOccHandle/getOccObjects.
   */
  createBody(shape: any, name: string): BodyMesh {
    if (!shape || typeof shape.ShapeType !== 'function') {
      throw new Error(`Primitive "${name}" is not a valid geometry shape`);
    }
    return this.register(shape, name);
  }

  /**
   * Build a body without inserting it into the scene table. The caller can
   * yield between each primitive and only publish the whole set with
   * `commitBodies()` after all of them succeeded.
   */
  async createBodyAsync(
    shape: any,
    name: string,
    checkpoint: BodyCheckpoint = emptyCheckpoint,
  ): Promise<BuiltBody> {
    if (!shape || typeof shape.ShapeType !== 'function') {
      throw new Error(`Primitive "${name}" is not a valid geometry shape`);
    }
    return this.registerAsync(shape, name, checkpoint);
  }

  /** Atomically insert previously built bodies and return their ids. */
  commitBodies(built: Iterable<BuiltBody>): string[] {
    const ids: string[] = [];
    for (const item of built) {
      this.bodies.set(item.id, item.body);
      ids.push(item.id);
    }
    return ids;
  }

  /**
   * Decode a BREP document returned by the PM service into a live TopoDS shape.
   *
   * The payload is normally ASCII BREP text (`DBRep_DrawableShape`), but PM
   * services in the wild also answer with a base64-encoded document or a
   * binary `BinTools` stream, and some write a different CASCADE header
   * version. Every form is tried in turn so a loader node can consume the
   * service result regardless of those serialization choices. The text is
   * staged in the Emscripten filesystem because that is the only BREP reader
   * this Embind build exposes.
   */
  readBrep(brep: string): any {
    if (!brep.trim()) throw new Error('BREP data is empty');
    const source = brep.replace(/^\uFEFF/, '');
    let lastError: unknown = null;

    const attemptText = (text: string): any | null => {
      const oc = this.oc;
      oc.FS.writeFile(BREP_TEMP_PATH, text);
      const progress = new oc.Message_ProgressRange();
      try {
        const shape = new oc.TopoDS_Shape();
        const builder = new oc.BRep_Builder();
        const ok = oc.BRepTools.Read(shape, BREP_TEMP_PATH, builder, progress);
        return ok && !shape.IsNull() ? shape : null;
      } catch (error) {
        lastError ??= error;
        return null;
      } finally {
        progress.delete();
        try {
          oc.FS.unlink(BREP_TEMP_PATH);
        } catch {
          // The file may not exist when reading failed early.
        }
      }
    };

    const attemptBinary = (bytes: Uint8Array): any | null => {
      const oc = this.oc;
      if (typeof oc.BinTools?.Read !== 'function') return null;
      try {
        oc.FS.writeFile(BREP_BINARY_TEMP_PATH, bytes);
        const progress = new oc.Message_ProgressRange();
        try {
          const shape = new oc.TopoDS_Shape();
          const ok = oc.BinTools.Read(shape, BREP_BINARY_TEMP_PATH, progress);
          return ok && !shape.IsNull() ? shape : null;
        } finally {
          progress.delete();
        }
      } catch (error) {
        lastError ??= error;
        return null;
      } finally {
        try {
          oc.FS.unlink(BREP_BINARY_TEMP_PATH);
        } catch {
          // The file may not exist when reading failed early.
        }
      }
    };

    const attemptVariants = (text: string): any | null => {
      const direct = attemptText(text);
      if (direct) return direct;
      // Normalise CRLF / stray CR line endings first; the reader expects the
      // same line breaks the writer produced.
      const unified = text.replace(/\r\n?/g, '\n');
      if (unified !== text) {
        const shape = attemptText(unified);
        if (shape) return shape;
      }
      // The header and the document body must use the same format version.
      // Some services rewrite a V3 body's header to V1 (or the reverse), which
      // this reader rejects, so try both headers explicitly.
      const body = unified === text ? text : unified;
      for (const header of [BREP_V3_HEADER, BREP_V2_HEADER, BREP_V1_HEADER]) {
        const normalized = body.replace(
          /CASCADE Topology V\d+, \(c\)[^\r\n]*/g,
          header,
        );
        if (normalized === body) continue;
        const shape = attemptText(normalized);
        if (shape) return shape;
      }
      // A payload that starts at the topology section (without the
      // `DBRep_DrawableShape` line) is still recoverable.
      const trimmed = text.replace(/^\s+/, '');
      if (
        !trimmed.startsWith('DBRep_DrawableShape') &&
        /^CASCADE Topology V\d+/m.test(trimmed)
      ) {
        return attemptText(`DBRep_DrawableShape\n\n${trimmed}`);
      }
      return null;
    };

    let shape = attemptVariants(source);
    if (shape) return shape;

    // Some services put the file content into `brep` still base64-encoded.
    // Decode it once and try both the text and binary readers.
    const encoded = extractBase64Payload(source);
    if (encoded) {
      try {
        const bytes = base64ToBytes(encoded);
        const decoded = new TextDecoder('utf-8').decode(bytes);
        if (/DBRep_DrawableShape|CASCADE Topology/.test(decoded.slice(0, 256))) {
          shape = attemptVariants(decoded.replace(/^\uFEFF/, ''));
          if (shape) return shape;
        }
        shape = attemptBinary(bytes);
        if (shape) return shape;
      } catch (error) {
        lastError ??= error;
      }
    }

    // A raw binary document carried through a Latin-1 string.
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(source)) {
      const bytes = Uint8Array.from(source, (char) => char.charCodeAt(0) & 0xff);
      shape = attemptBinary(bytes);
      if (shape) return shape;
    }

    const head = source
      .slice(0, 48)
      .replace(/[^\x20-\x7e]+/g, '?')
      .trim();
    throw new Error(
      lastError
        ? this.getErrorMessage(lastError)
        : `BREP data could not be parsed${head ? ` (payload starts with "${head}")` : ''}`,
    );
  }

  /**
   * Decode an uploaded CAD file entirely in the browser. STEP and IGES go
   * through the OCCT transfer readers, STL through StlAPI_Reader, and BREP
   * through the same BRepTools path used for PM payloads.
   */
  readReferenceModel(bytes: Uint8Array, format: ReferenceFormat): any {
    if (bytes.length === 0) throw new Error('Reference model file is empty');
    if (format === 'brep') {
      const text = new TextDecoder().decode(bytes);
      return this.readBrep(text);
    }

    const oc = this.oc;
    const path = REFERENCE_READER_PATHS[format];
    oc.FS.writeFile(path, bytes);
    try {
      let shape: any;
      if (format === 'step') {
        const reader = new oc.STEPControl_Reader();
        try {
          const status = reader.ReadFile(path);
          if (status !== oc.IFSelect_ReturnStatus.IFSelect_RetDone) {
            throw new Error('STEP file could not be read');
          }
          reader.TransferRoots();
          shape = reader.OneShape();
        } finally {
          reader.delete();
        }
      } else if (format === 'iges') {
        const reader = new oc.IGESControl_Reader();
        try {
          const status = reader.ReadFile(path);
          if (status !== oc.IFSelect_ReturnStatus.IFSelect_RetDone) {
            throw new Error('IGES file could not be read');
          }
          reader.TransferRoots();
          shape = reader.OneShape();
        } finally {
          reader.delete();
        }
      } else {
        const reader = new oc.StlAPI_Reader();
        try {
          shape = new oc.TopoDS_Shape();
          const ok = reader.Read(shape, path);
          if (!ok) throw new Error('STL file could not be read');
        } finally {
          reader.delete();
        }
      }
      if (!shape || shape.IsNull()) {
        throw new Error(`${format.toUpperCase()} file contains no usable shape`);
      }
      return shape;
    } catch (error) {
      throw new Error(this.getErrorMessage(error));
    } finally {
      try {
        oc.FS.unlink(path);
      } catch {
        // The reader may fail before creating the file.
      }
    }
  }

  remove(bodyId: string): void {
    this.bodies.delete(bodyId);
  }

  /** Opaque body-table copy for app-level undo/redo. */
  snapshot(): KernelSnapshot {
    return { bodies: new Map(this.bodies) };
  }

  restore(snapshot: KernelSnapshot): void {
    this.bodies = new Map(snapshot.bodies);
  }

  getScene(): BodyMesh[] {
    return [...this.bodies.values()].map((body) => body.mesh);
  }

  /**
   * Serialize the given bodies as one file. Multiple bodies are wrapped in a
   * TopoDS_Compound so STEP/IGES/BREP preserve the whole node. STL has no
   * compound concept; this build's StlAPI writer silently fails, so the
   * triangulation produced by the kernel is emitted directly.
   */
  exportBodies(bodyIds: string[], format: ExportFormat): Uint8Array {
    const bodies = bodyIds
      .map((bodyId) => this.bodies.get(bodyId))
      .filter((body): body is StoredBody => Boolean(body));
    if (bodies.length === 0) throw new Error('No bodies to export');
    if (format === 'stl') return this.exportStl(bodies);

    const shape = bodies.length === 1 ? bodies[0].shape : this.makeCompound(bodies);
    return this.exportShape(shape, format);
  }

  /**
   * Serialize several detached OCCT shapes as one file. Multiple shapes are
   * wrapped in a compound first, so STEP/IGES/BREP/STL all describe one model.
   */
  exportShapes(
    shapes: any[],
    format: ExportFormat,
    options: { brepVersion?: BrepWriteVersion } = {},
  ): Uint8Array {
    if (shapes.length === 0) throw new Error('No shapes to export');
    const shape = shapes.length === 1 ? shapes[0] : this.compoundOfShapes(shapes);
    return this.exportShape(shape, format, options);
  }

  private compoundOfShapes(shapes: any[]): any {
    const oc = this.oc;
    const builder = new oc.BRep_Builder();
    const compound = new oc.TopoDS_Compound();
    builder.MakeCompound(compound);
    for (const shape of shapes) builder.Add(compound, shape);
    return compound;
  }

  /**
   * Serialize any live OCCT shape as a file.
   *
   * Unlike `exportBodies` this accepts detached topology (a face, edge or
   * vertex picked from the scene) and does not need a body-table entry. The
   * STEP / IGES / BREP writers accept arbitrary shapes; STL has no such
   * concept and is generated from the shape's triangulation, so it requires
   * at least one face.
   */
  exportShape(
    shape: any,
    format: ExportFormat,
    options: { brepVersion?: BrepWriteVersion } = {},
  ): Uint8Array {
    if (!shape) throw new Error('No shape to export');
    if (format === 'stl') return this.exportShapeStl(shape);

    const oc = this.oc;
    const path = EXPORT_PATHS[format];
    const cleanup = (): void => {
      try {
        oc.FS.unlink(path);
      } catch {
        // The writer may fail before creating the file.
      }
    };
    cleanup();

    let ok = false;
    let transferProgress: any = null;
    try {
      if (format === 'step') {
        const writer = new oc.STEPControl_Writer();
        transferProgress = new oc.Message_ProgressRange();
        const transfer = writer.Transfer(
          shape,
          oc.STEPControl_StepModelType.STEPControl_AsIs,
          true,
          transferProgress,
        );
        ok =
          transfer === oc.IFSelect_ReturnStatus.IFSelect_RetDone &&
          writer.Write(path) === oc.IFSelect_ReturnStatus.IFSelect_RetDone;
        writer.delete();
      } else if (format === 'iges') {
        oc.IGESControl_Controller.Init();
        const writer = new oc.IGESControl_Writer();
        writer.AddShape(shape);
        writer.ComputeModel();
        ok = Boolean(writer.Write(path, false));
        writer.delete();
      } else {
        const progress = new oc.Message_ProgressRange();
        try {
          const versionName =
            options.brepVersion !== undefined
              ? BREP_FORMAT_VERSION_NAMES[options.brepVersion]
              : null;
          const version = versionName
            ? oc.TopTools_FormatVersion?.[versionName]
            : null;
          if (version) {
            // Store triangles and normals as the version supports; V1 omits
            // UV points but keeps the exact topology.
            ok = Boolean(
              oc.BRepTools.Write(shape, path, true, true, version, progress),
            );
          } else {
            ok = Boolean(oc.BRepTools.Write(shape, path, progress));
          }
        } finally {
          progress.delete();
        }
      }

      const exists = (): boolean => {
        try {
          oc.FS.stat(path);
          return true;
        } catch {
          return false;
        }
      };
      if (!ok || !exists()) {
        throw new Error(`${format.toUpperCase()} export failed`);
      }
      const data: Uint8Array = oc.FS.readFile(path);
      if (data.length === 0) throw new Error(`${format.toUpperCase()} export is empty`);
      return data;
    } finally {
      transferProgress?.delete?.();
      cleanup();
    }
  }

  /**
   * Build one world-space `TopoDS_Compound` from a sketch document.
   *
   * The PlaneGCS primitives are 2D; the sketch plane maps them into the model.
   * Only display-relevant geometry is built (points, lines, circles, arcs,
   * ellipses and elliptical arcs); constraints, construction metadata and
   * remaining unsupported analytic curves (hyperbola, parabola, B-splines) are
   * skipped. The resulting shape has edges and vertices but no faces, which
   * the body pipeline supports.
   */
  buildSketchShape(document: SketchDocument): any {
    const oc = this.oc;
    const plane = document.plane;
    const point = (x: number, y: number): Vec3 => [
      plane.origin[0] + plane.xAxis[0] * x + plane.yAxis[0] * y,
      plane.origin[1] + plane.xAxis[1] * x + plane.yAxis[1] * y,
      plane.origin[2] + plane.xAxis[2] * x + plane.yAxis[2] * y,
    ];
    const gpPoint = (x: number, y: number): any => {
      const [px, py, pz] = point(x, y);
      return new oc.gp_Pnt(px, py, pz);
    };
    const builder = new oc.BRep_Builder();
    const compound = new oc.TopoDS_Compound();
    builder.MakeCompound(compound);
    let added = 0;
    const add = (shape: any): void => {
      builder.Add(compound, shape);
      added += 1;
    };
    const points = new Map<string, { x: number; y: number }>();
    for (const primitive of document.primitives) {
      if (primitive.type === 'point') {
        points.set(primitive.id, { x: primitive.x, y: primitive.y });
      }
    }
    const head = (id: unknown): { x: number; y: number } | undefined =>
      typeof id === 'string' ? points.get(id) : undefined;

    for (const primitive of document.primitives) {
      try {
        const rawType = String(
          (primitive as unknown as { type?: unknown }).type ?? '',
        );
        if (primitive.type === 'point') {
          add(new oc.BRepBuilderAPI_MakeVertex(gpPoint(primitive.x, primitive.y)).Vertex());
        } else if (primitive.type === 'line') {
          const start = head(primitive.p1_id);
          const end = head(primitive.p2_id);
          if (!start || !end) continue;
          if (Math.hypot(end.x - start.x, end.y - start.y) < 1e-9) continue;
          add(
            new oc.BRepBuilderAPI_MakeEdge(
              gpPoint(start.x, start.y),
              gpPoint(end.x, end.y),
            ).Edge(),
          );
        } else if (
          primitive.type === 'circle' ||
          primitive.type === 'arc'
        ) {
          const center = head(primitive.c_id);
          if (!center) continue;
          const radius = Math.abs(primitive.radius);
          if (!Number.isFinite(radius) || radius < 1e-9) continue;
          const axis = new oc.gp_Ax2(
            gpPoint(center.x, center.y),
            new oc.gp_Dir(plane.normal[0], plane.normal[1], plane.normal[2]),
            new oc.gp_Dir(plane.xAxis[0], plane.xAxis[1], plane.xAxis[2]),
          );
          const circle = new oc.gp_Circ(axis, radius);
          if (primitive.type === 'circle') {
            add(new oc.BRepBuilderAPI_MakeEdge(circle).Edge());
          } else {
            let startAngle = Number(primitive.start_angle);
            let endAngle = Number(primitive.end_angle);
            if (!Number.isFinite(startAngle) || !Number.isFinite(endAngle)) continue;
            while (endAngle <= startAngle) endAngle += Math.PI * 2;
            if (endAngle - startAngle > Math.PI * 2) endAngle = startAngle + Math.PI * 2;
            add(
              new oc.BRepBuilderAPI_MakeEdge(circle, startAngle, endAngle).Edge(),
            );
          }
        } else if (
          (rawType === 'ellipse' || rawType === 'arc_of_ellipse') &&
          'c_id' in (primitive as unknown as Record<string, unknown>)
        ) {
          // PlaneGCS ellipse: centre + one focus + semi-minor radius.
          const gcs = primitive as unknown as {
            c_id: unknown;
            focus1_id: unknown;
            radmin: number;
            start_angle?: number;
            end_angle?: number;
          };
          const center = head(gcs.c_id);
          const focus = head(gcs.focus1_id);
          const ry = Math.abs(Number(gcs.radmin));
          if (!center || !focus || !Number.isFinite(ry) || ry < 1e-9) continue;
          const focal = Math.hypot(focus.x - center.x, focus.y - center.y);
          const rx = Math.hypot(focal, ry);
          if (!Number.isFinite(rx) || rx < 1e-9) continue;
          const rotation = focal < 1e-9 ? 0 : Math.atan2(focus.y - center.y, focus.x - center.x);
          const cos = Math.cos(rotation);
          const sin = Math.sin(rotation);
          const xDir: Vec3 = [
            plane.xAxis[0] * cos + plane.yAxis[0] * sin,
            plane.xAxis[1] * cos + plane.yAxis[1] * sin,
            plane.xAxis[2] * cos + plane.yAxis[2] * sin,
          ];
          const axis = new oc.gp_Ax2(
            gpPoint(center.x, center.y),
            new oc.gp_Dir(plane.normal[0], plane.normal[1], plane.normal[2]),
            new oc.gp_Dir(xDir[0], xDir[1], xDir[2]),
          );
          const elips = new oc.gp_Elips(axis, rx, ry);
          if (rawType === 'ellipse') {
            add(new oc.BRepBuilderAPI_MakeEdge(elips).Edge());
          } else {
            let startAngle = Number(gcs.start_angle);
            let endAngle = Number(gcs.end_angle);
            if (!Number.isFinite(startAngle) || !Number.isFinite(endAngle)) continue;
            while (endAngle <= startAngle) endAngle += Math.PI * 2;
            if (endAngle - startAngle > Math.PI * 2) endAngle = startAngle + Math.PI * 2;
            add(
              new oc.BRepBuilderAPI_MakeEdge(elips, startAngle, endAngle).Edge(),
            );
          }
        } else if (
          rawType === 'ellipse' ||
          rawType === 'elliptical_arc'
        ) {
          const ellipse = primitive as unknown as {
            center_id: unknown;
            rx: number;
            ry: number;
            rotation?: number;
            start_angle?: number;
            end_angle?: number;
          };
          const center = head(ellipse.center_id);
          const rx = Math.abs(Number(ellipse.rx));
          const ry = Math.abs(Number(ellipse.ry));
          if (!center || !Number.isFinite(rx) || !Number.isFinite(ry)) continue;
          if (rx < 1e-9 || ry < 1e-9) continue;
          const rotation = Number(ellipse.rotation) || 0;
          const cos = Math.cos(rotation);
          const sin = Math.sin(rotation);
          const xDir: Vec3 = [
            plane.xAxis[0] * cos + plane.yAxis[0] * sin,
            plane.xAxis[1] * cos + plane.yAxis[1] * sin,
            plane.xAxis[2] * cos + plane.yAxis[2] * sin,
          ];
          const axis = new oc.gp_Ax2(
            gpPoint(center.x, center.y),
            new oc.gp_Dir(plane.normal[0], plane.normal[1], plane.normal[2]),
            new oc.gp_Dir(xDir[0], xDir[1], xDir[2]),
          );
          const elips = new oc.gp_Elips(axis, rx, ry);
          if (rawType === 'ellipse') {
            add(new oc.BRepBuilderAPI_MakeEdge(elips).Edge());
          } else {
            let startAngle = Number(ellipse.start_angle);
            let endAngle = Number(ellipse.end_angle);
            if (!Number.isFinite(startAngle) || !Number.isFinite(endAngle)) continue;
            while (endAngle <= startAngle) endAngle += Math.PI * 2;
            if (endAngle - startAngle > Math.PI * 2) endAngle = startAngle + Math.PI * 2;
            add(
              new oc.BRepBuilderAPI_MakeEdge(elips, startAngle, endAngle).Edge(),
            );
          }
        } else if (rawType === 'bezier') {
          const bezier = primitive as unknown as {
            points?: { x: number; y: number }[];
          };
          const points = bezier.points;
          if (!Array.isArray(points) || points.length < 2) continue;
          const poles = new oc.NCollection_Array1_gp_Pnt(1, points.length);
          for (const [index, point] of points.entries()) {
            if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) continue;
            poles.SetValue(index + 1, gpPoint(point.x, point.y));
          }
          const curve = new oc.Geom_BezierCurve(poles);
          add(new oc.BRepBuilderAPI_MakeEdge(curve).Edge());
        }
      } catch {
        // One degenerate primitive (for example a zero-length line) must not
        // prevent the rest of the sketch from being displayed.
      }
    }
    if (added === 0) {
      throw new Error('The sketch contains no drawable geometry');
    }
    return compound;
  }

  private makeCompound(bodies: StoredBody[]): any {
    return this.compoundOfShapes(bodies.map((body) => body.shape));
  }

  /** ASCII STL from the kernel's world-space, outward-wound triangulation. */
  private exportStl(bodies: StoredBody[]): Uint8Array {
    return this.encodeStl(bodies.flatMap((body) => body.mesh.faces));
  }

  /** Mesh a detached shape and emit its faces as ASCII STL. */
  private exportShapeStl(shape: any): Uint8Array {
    this.meshShape(shape);
    const minMax = this.bounds(shape);
    const center: Vec3 = [
      (minMax.min[0] + minMax.max[0]) / 2,
      (minMax.min[1] + minMax.max[1]) / 2,
      (minMax.min[2] + minMax.max[2]) / 2,
    ];
    const { meshes } = this.buildFaces(shape, center);
    if (meshes.length === 0) {
      throw new Error('STL export requires a face, shell or solid');
    }
    return this.encodeStl(meshes);
  }

  private encodeStl(faces: MeshFace[]): Uint8Array {
    const number = (value: number): string => {
      if (!Number.isFinite(value)) return '0';
      const rounded = Math.round(value * 1e6) / 1e6;
      return Object.is(rounded, -0) ? '0' : String(rounded);
    };
    const lines: string[] = ['solid mcl-web-client'];
    for (const face of faces) {
      const positions = face.positions;
      const indices = face.indices;
      for (let i = 0; i + 2 < indices.length; i += 3) {
        const a = indices[i] * 3;
        const b = indices[i + 1] * 3;
        const c = indices[i + 2] * 3;
        const ux = positions[b] - positions[a];
        const uy = positions[b + 1] - positions[a + 1];
        const uz = positions[b + 2] - positions[a + 2];
        const vx = positions[c] - positions[a];
        const vy = positions[c + 1] - positions[a + 1];
        const vz = positions[c + 2] - positions[a + 2];
        let nx = uy * vz - uz * vy;
        let ny = uz * vx - ux * vz;
        let nz = ux * vy - uy * vx;
        const length = Math.hypot(nx, ny, nz) || 1;
        nx /= length;
        ny /= length;
        nz /= length;
        lines.push(
          `  facet normal ${number(nx)} ${number(ny)} ${number(nz)}`,
          '    outer loop',
          `      vertex ${number(positions[a])} ${number(positions[a + 1])} ${number(positions[a + 2])}`,
          `      vertex ${number(positions[b])} ${number(positions[b + 1])} ${number(positions[b + 2])}`,
          `      vertex ${number(positions[c])} ${number(positions[c + 1])} ${number(positions[c + 2])}`,
          '    endloop',
          '  endfacet',
        );
      }
    }
    lines.push('endsolid mcl-web-client');
    return new TextEncoder().encode(`${lines.join('\n')}\n`);
  }

  /** The loaded OpenCascade.js module, exposed for native API calls. */
  get occ(): any {
    return this.oc;
  }

  /**
   * The live TopoDS objects owned by one body. The arrays are parallel to the
   * face/edge/vertex arrays in the corresponding BodyMesh.
   */
  getOccObjects(
    bodyId: string,
  ): {
    /** The original script/PM shape, before `solidHandle` normalisation. */
    shape: any;
    solid: any;
    faces: any[];
    edges: any[];
    wires: any[];
    shells: any[];
    vertices: any[];
  } | null {
    const body = this.bodies.get(bodyId);
    if (!body) return null;
    return {
      shape: body.shape,
      solid: body.solid,
      faces: body.occ.faces,
      edges: body.occ.edges,
      wires: body.occ.wires,
      shells: body.occ.shells,
      vertices: body.occ.vertices,
    };
  }

  /**
   * Resolve a picked mesh index back to the actual Embind TopoDS object and
   * its native shape metadata. `index` is 0-based for sub-shapes.
   */
  getOccHandle(bodyId: string, kind: OccShapeKind, index: number): OccHandle | null {
    const body = this.bodies.get(bodyId);
    if (!body) return null;

    let shape: any;
    let resolvedIndex = 0;
    let id = body.mesh.info.index;
    if (kind === 'solid') {
      shape = body.solid ?? body.shape;
    } else {
      const list =
        kind === 'face'
          ? body.occ.faces
          : kind === 'edge'
            ? body.occ.edges
            : kind === 'wire'
              ? body.occ.wires
              : kind === 'shell'
                ? body.occ.shells
                : body.occ.vertices;
      shape = list[index];
      if (!shape) return null;
      resolvedIndex = index;
      id = index + 1;
    }

    const shapeType = this.shapeType(shape);
    return {
      kind,
      bodyId,
      index: resolvedIndex,
      id,
      shape,
      className: SHAPE_CLASS_NAMES[shapeType] ?? 'TopoDS_Shape',
      shapeType,
      orientation: this.orientation(shape),
      tolerance: this.tolerance(shape),
    };
  }

  private solidHandle(shape: any): any {
    const oc = this.oc;
    if (this.shapeType(shape) === 2) return shape;
    // Boolean results usually arrive as a compound wrapping one or more
    // solids, and casting a compound with the v3 TopoDS bridge silently keeps
    // the compound type. Resolve the first real solid so `body` picks expose
    // a TopoDS_Solid as documented.
    try {
      const explorer = new oc.TopExp_Explorer();
      try {
        explorer.Init(
          shape,
          oc.TopAbs_ShapeEnum.TopAbs_SOLID,
          oc.TopAbs_ShapeEnum.TopAbs_SHAPE,
        );
        if (explorer.More()) return oc.TopoDS.Solid(explorer.Current());
      } finally {
        explorer.delete();
      }
    } catch {
      // Fall through to the cast below.
    }
    try {
      return oc.TopoDS.Solid(shape);
    } catch {
      return shape;
    }
  }

  private shapeType(shape: any): number {
    try {
      return SHAPE_TYPE_VALUES[enumName(shape.ShapeType())] ?? -1;
    } catch {
      return -1;
    }
  }

  private orientation(shape: any): number {
    try {
      return ORIENTATION_VALUES[enumName(shape.Orientation())] ?? -1;
    } catch {
      return -1;
    }
  }

  private tolerance(shape: any): number | null {
    const tool = this.oc?.BRep_Tool;
    if (!tool || typeof tool.Tolerance !== 'function') return null;
    try {
      const value = tool.Tolerance(shape);
      return typeof value === 'number' && Number.isFinite(value) ? value : null;
    } catch {
      // Solids have no tolerance; sub-shape dispatch rejects them.
      return null;
    }
  }

  /**
   * Tessellate a shape for display.
   *
   * A malformed or unsupported face may raise an OCCT exception (a native
   * WebAssembly.Exception in libcascade), and one bad face must not abort the
   * whole body. Try the compound first, then fall back to meshing each face
   * independently and skipping only the faces that still fail; edge/vertex
   * display continues to work.
   */
  private meshShape(shape: any): void {
    const oc = this.oc;
    let faceCount = 0;
    try {
      const explorer = new oc.TopExp_Explorer();
      try {
        explorer.Init(
          shape,
          oc.TopAbs_ShapeEnum.TopAbs_FACE,
          oc.TopAbs_ShapeEnum.TopAbs_SHAPE,
        );
        while (explorer.More()) {
          faceCount += 1;
          explorer.Next();
        }
      } finally {
        explorer.delete();
      }
    } catch (error) {
      console.warn(
        `Surface tessellation could not inspect faces: ${
          this.getErrorMessage(error)
        }`,
      );
      return;
    }
    // Pure curve / point bodies have nothing to tessellate.
    if (faceCount === 0) return;

    const tessellate = (target: any): void => {
      const mesher = new oc.BRepMesh_IncrementalMesh(
        target,
        LINEAR_DEFLECTION,
        false,
        ANGULAR_DEFLECTION,
        true,
      );
      mesher.delete();
    };
    try {
      tessellate(shape);
      return;
    } catch {
      console.warn(
        'Surface tessellation fell back to per-face mode; the model may contain a face unsupported by the mesh kernel.',
      );
    }

    let skipped = 0;
    let meshed = 0;
    try {
      const explorer = new oc.TopExp_Explorer();
      try {
        explorer.Init(
          shape,
          oc.TopAbs_ShapeEnum.TopAbs_FACE,
          oc.TopAbs_ShapeEnum.TopAbs_SHAPE,
        );
        while (explorer.More()) {
          const face = oc.TopoDS.Face(explorer.Current());
          try {
            tessellate(face);
            meshed += 1;
          } catch {
            skipped += 1;
          } finally {
            face.delete();
          }
          explorer.Next();
        }
      } finally {
        explorer.delete();
      }
    } catch (error) {
      console.warn(
        `Surface tessellation stopped while iterating faces: ${
          this.getErrorMessage(error)
        }`,
      );
    }
    if (skipped > 0) {
      console.warn(
        `Surface tessellation skipped ${skipped} face(s); ${meshed} face(s) were tessellated.`,
      );
    }
  }

  private register(shape: any, name: string): BodyMesh {
    this.meshShape(shape);

    const index = ++this.sequence;
    const id = `body-${index}`;
    const minMax = this.bounds(shape);
    const center: Vec3 = [
      (minMax.min[0] + minMax.max[0]) / 2,
      (minMax.min[1] + minMax.max[1]) / 2,
      (minMax.min[2] + minMax.max[2]) / 2,
    ];

    const faces = this.buildFaces(shape, center);
    const edges = this.buildEdges(shape);
    const vertices = this.buildVertices(shape);
    const wires = this.buildWires(shape, edges.meshes);
    const shells = this.buildShells(shape, faces);

    const built = this.finalizeBody(
      shape,
      id,
      index,
      name,
      minMax,
      center,
      this.volume(shape),
      this.surfaceArea(shape),
      faces,
      edges,
      vertices,
      wires,
      shells,
    );
    this.bodies.set(id, built.body);
    return built.mesh;
  }

  /**
   * Cooperative variant of `register`. Every heavy stage and every explored
   * face/edge/vertex/wire/shell is followed by a checkpoint, so the page can
   * paint and process input while a complex PM body is tessellated.
   */
  private async registerAsync(
    shape: any,
    name: string,
    checkpoint: BodyCheckpoint,
  ): Promise<BuiltBody> {
    this.meshShape(shape);
    await checkpoint();

    const index = ++this.sequence;
    const id = `body-${index}`;
    const minMax = this.bounds(shape);
    const center: Vec3 = [
      (minMax.min[0] + minMax.max[0]) / 2,
      (minMax.min[1] + minMax.max[1]) / 2,
      (minMax.min[2] + minMax.max[2]) / 2,
    ];
    await checkpoint();

    const volume = this.volume(shape);
    await checkpoint();
    const area = this.surfaceArea(shape);
    await checkpoint();

    const faces = await this.buildFacesAsync(shape, center, checkpoint);
    const edges = await this.buildEdgesAsync(shape, checkpoint);
    const vertices = await this.buildVerticesAsync(shape, checkpoint);
    const wires = await this.buildWiresAsync(shape, edges.meshes, checkpoint);
    const shells = await this.buildShellsAsync(shape, faces, checkpoint);

    const built = this.finalizeBody(
      shape,
      id,
      index,
      name,
      minMax,
      center,
      volume,
      area,
      faces,
      edges,
      vertices,
      wires,
      shells,
    );
    await checkpoint();
    return built;
  }

  private finalizeBody(
    shape: any,
    id: string,
    index: number,
    name: string,
    minMax: { min: Vec3; max: Vec3 },
    center: Vec3,
    volume: number,
    area: number,
    faces: FaceBuildResult,
    edges: EdgeBuildResult,
    vertices: VertexBuildResult,
    wires: WireBuildResult,
    shells: ShellBuildResult,
  ): BuiltBody {
    const info: BodyInfo = {
      id,
      kind: 'solid',
      name,
      index,
      volume,
      area,
      bbox: [
        minMax.max[0] - minMax.min[0],
        minMax.max[1] - minMax.min[1],
        minMax.max[2] - minMax.min[2],
      ],
      center,
      min: minMax.min,
      max: minMax.max,
      faceCount: faces.meshes.length,
      edgeCount: edges.meshes.length,
      vertexCount: vertices.meshes.length,
      wireCount: wires.meshes.length,
      shellCount: shells.meshes.length,
    };

    const mesh: BodyMesh = {
      info,
      faces: faces.meshes,
      edges: edges.meshes,
      vertices: vertices.meshes,
      wires: wires.meshes,
      shells: shells.meshes,
    };
    return {
      id,
      mesh,
      body: {
        shape,
        solid: this.solidHandle(shape),
        mesh,
        occ: {
          faces: faces.shapes,
          edges: edges.shapes,
          wires: wires.shapes,
          shells: shells.shapes,
          vertices: vertices.shapes,
        },
      },
    };
  }

  private volume(shape: any): number {
    const props = new this.oc.GProp_GProps();
    try {
      this.oc.BRepGProp.VolumeProperties(shape, props, false, false, false);
      return props.Mass();
    } catch {
      // Open shells, wires and faces have no volume.
      return 0;
    } finally {
      props.delete();
    }
  }

  private surfaceArea(shape: any): number {
    const props = new this.oc.GProp_GProps();
    try {
      this.oc.BRepGProp.SurfaceProperties(shape, props, false, false);
      return props.Mass();
    } catch {
      return 0;
    } finally {
      props.delete();
    }
  }

  private bounds(shape: any): { min: Vec3; max: Vec3 } {
    const oc = this.oc;
    const box = new oc.Bnd_Box();
    oc.BRepBndLib.Add(shape, box, false);
    const min = box.CornerMin();
    const max = box.CornerMax();
    try {
      return {
        min: [round(min.X(), 4), round(min.Y(), 4), round(min.Z(), 4)],
        max: [round(max.X(), 4), round(max.Y(), 4), round(max.Z(), 4)],
      };
    } finally {
      min.delete();
      max.delete();
      box.delete();
    }
  }

  private buildFaces(shape: any, bodyCenter: Vec3): FaceBuildResult {
    const oc = this.oc;
    const meshes: MeshFace[] = [];
    const shapes: any[] = [];
    const explorer = new oc.TopExp_Explorer();
    explorer.Init(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_FACE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE,
    );

    let id = 0;
    while (explorer.More()) {
      id += 1;
      const face = oc.TopoDS.Face(explorer.Current());
      let result: { mesh: MeshFace; shape: any } | null = null;
      try {
        result = this.buildFace(face, id, bodyCenter);
      } catch {
        // A face with unusable geometry is skipped; edges and other faces
        // still describe the body.
      }
      if (result) {
        // Keep meshes and native handles index-aligned for picking lookups.
        result.mesh.info.id = meshes.length + 1;
        meshes.push(result.mesh);
        shapes.push(face);
      } else {
        face.delete();
      }
      explorer.Next();
    }
    explorer.delete();
    return { meshes, shapes };
  }

  private async buildFacesAsync(
    shape: any,
    bodyCenter: Vec3,
    checkpoint: BodyCheckpoint,
  ): Promise<FaceBuildResult> {
    const oc = this.oc;
    const meshes: MeshFace[] = [];
    const shapes: any[] = [];
    const explorer = new oc.TopExp_Explorer();
    explorer.Init(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_FACE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE,
    );

    let id = 0;
    while (explorer.More()) {
      await checkpoint();
      id += 1;
      const face = oc.TopoDS.Face(explorer.Current());
      let result: { mesh: MeshFace; shape: any } | null = null;
      try {
        result = this.buildFace(face, id, bodyCenter);
      } catch {
        // Skip an unusable face; the rest of the body remains renderable.
      }
      if (result) {
        result.mesh.info.id = meshes.length + 1;
        meshes.push(result.mesh);
        shapes.push(face);
      } else {
        face.delete();
      }
      explorer.Next();
    }
    explorer.delete();
    return { meshes, shapes };
  }

  private buildFace(
    face: any,
    id: number,
    bodyCenter: Vec3,
  ): { mesh: MeshFace; shape: any } | null {
    const oc = this.oc;
    const location = new oc.TopLoc_Location();
    const triangulation = oc.BRep_Tool.Triangulation(face, location, 0);
    if (!triangulation) {
      location.delete();
      return null;
    }

    const nodeCount: number = triangulation.NbNodes();
    const triangleCount: number = triangulation.NbTriangles();
    if (nodeCount === 0 || triangleCount === 0) {
      triangulation.delete();
      location.delete();
      return null;
    }

    const transform = location.Transformation();
    const positions = new Float32Array(nodeCount * 3);
    for (let i = 1; i <= nodeCount; i += 1) {
      const node = triangulation.Node(i);
      const point = node.Transformed(transform);
      const offset = (i - 1) * 3;
      positions[offset] = point.X();
      positions[offset + 1] = point.Y();
      positions[offset + 2] = point.Z();
      point.delete();
      node.delete();
    }
    transform.delete();

    const indices = new Uint32Array(triangleCount * 3);
    const normalSums = new Float32Array(nodeCount * 3);
    // OCCT triangulations follow the underlying surface orientation. A
    // REVERSED face therefore needs its triangle winding flipped so that the
    // shaded mesh points outwards. Unlike a centre-based heuristic, this also
    // works for concave script-produced solids.
    const reversed = this.orientation(face) === 1;

    for (let i = 1; i <= triangleCount; i += 1) {
      const triangle = triangulation.Triangle(i);
      let a = triangle.Value(1) - 1;
      let b = triangle.Value(2) - 1;
      let c = triangle.Value(3) - 1;

      const ax = positions[a * 3];
      const ay = positions[a * 3 + 1];
      const az = positions[a * 3 + 2];
      const bx = positions[b * 3];
      const by = positions[b * 3 + 1];
      const bz = positions[b * 3 + 2];
      const cx = positions[c * 3];
      const cy = positions[c * 3 + 1];
      const cz = positions[c * 3 + 2];

      const ux = bx - ax;
      const uy = by - ay;
      const uz = bz - az;
      const vx = cx - ax;
      const vy = cy - ay;
      const vz = cz - az;
      let nx = uy * vz - uz * vy;
      let ny = uz * vx - ux * vz;
      let nz = ux * vy - uy * vx;

      if (reversed) {
        const swap = b;
        b = c;
        c = swap;
        nx = -nx;
        ny = -ny;
        nz = -nz;
      }

      const base = (i - 1) * 3;
      indices[base] = a;
      indices[base + 1] = b;
      indices[base + 2] = c;
      triangle.delete();

      normalSums[a * 3] += nx;
      normalSums[a * 3 + 1] += ny;
      normalSums[a * 3 + 2] += nz;
      normalSums[b * 3] += nx;
      normalSums[b * 3 + 1] += ny;
      normalSums[b * 3 + 2] += nz;
      normalSums[c * 3] += nx;
      normalSums[c * 3 + 1] += ny;
      normalSums[c * 3 + 2] += nz;
    }

    // Merge normals between duplicated nodes (e.g. the cylinder seam) so the
    // curved surface shades seamlessly.
    const merged = new Map<string, Vec3>();
    for (let i = 0; i < nodeCount; i += 1) {
      const key = `${positions[i * 3].toFixed(4)}|${positions[i * 3 + 1].toFixed(4)}|${positions[i * 3 + 2].toFixed(4)}`;
      const current = merged.get(key);
      if (current) {
        current[0] += normalSums[i * 3];
        current[1] += normalSums[i * 3 + 1];
        current[2] += normalSums[i * 3 + 2];
      } else {
        merged.set(key, [
          normalSums[i * 3],
          normalSums[i * 3 + 1],
          normalSums[i * 3 + 2],
        ]);
      }
    }

    const normals = new Float32Array(nodeCount * 3);
    for (let i = 0; i < nodeCount; i += 1) {
      const key = `${positions[i * 3].toFixed(4)}|${positions[i * 3 + 1].toFixed(4)}|${positions[i * 3 + 2].toFixed(4)}`;
      const sum = merged.get(key)!;
      let x = sum[0];
      let y = sum[1];
      let z = sum[2];
      const length = Math.hypot(x, y, z);
      if (length > 1e-12) {
        x /= length;
        y /= length;
        z /= length;
      } else {
        x = positions[i * 3] - bodyCenter[0];
        y = positions[i * 3 + 1] - bodyCenter[1];
        z = positions[i * 3 + 2] - bodyCenter[2];
        const fallback = Math.hypot(x, y, z) || 1;
        x /= fallback;
        y /= fallback;
        z /= fallback;
      }
      normals[i * 3] = x;
      normals[i * 3 + 1] = y;
      normals[i * 3 + 2] = z;
    }

    triangulation.delete();
    location.delete();

    const props = new oc.GProp_GProps();
    oc.BRepGProp.SurfaceProperties(face, props, false, false);
    const centerOfMass = props.CentreOfMass();

    const surfaceKind = this.surfaceKind(face);
    let normal: Vec3 | null = null;
    let radius: number | null = null;

    if (surfaceKind === 'plane') {
      const adaptor = this.surfaceAdaptor(face);
      const plane = adaptor.Plane();
      const axis = plane.Axis();
      const direction = axis.Direction();
      normal = [direction.X(), direction.Y(), direction.Z()];
      if (reversed) normal = [-normal[0], -normal[1], -normal[2]];
      direction.delete();
      axis.delete();
      plane.delete();
      adaptor.delete();
    } else if (surfaceKind === 'cylinder' || surfaceKind === 'cone' || surfaceKind === 'sphere') {
      const adaptor = this.surfaceAdaptor(face);
      try {
        if (surfaceKind === 'cylinder') {
          const cylinder = adaptor.Cylinder();
          radius = cylinder.Radius();
          cylinder.delete();
        } else if (surfaceKind === 'cone') {
          const cone = adaptor.Cone();
          radius = cone.RefRadius();
          cone.delete();
        } else {
          const sphere = adaptor.Sphere();
          radius = sphere.Radius();
          sphere.delete();
        }
      } finally {
        adaptor.delete();
      }
    }

    const info: FaceInfo = {
      id,
      surface: surfaceKind,
      area: props.Mass(),
      normal,
      radius,
      center: [centerOfMass.X(), centerOfMass.Y(), centerOfMass.Z()],
    };
    props.delete();
    centerOfMass.delete();

    return { mesh: { info, positions, normals, indices }, shape: face };
  }

  private surfaceAdaptor(face: any): any {
    const oc = this.oc;
    const adaptor = new oc.BRepAdaptor_Surface();
    adaptor.Initialize(face, true);
    return adaptor;
  }

  private surfaceKind(face: any): SurfaceKind {
    const adaptor = this.surfaceAdaptor(face);
    try {
      return SURFACE_KINDS[enumName(adaptor.GetType())] ?? 'other';
    } finally {
      adaptor.delete();
    }
  }

  private buildEdges(shape: any): EdgeBuildResult {
    const oc = this.oc;
    const meshes: MeshEdge[] = [];
    const shapes: any[] = [];
    const seen = new Set<string>();
    const explorer = new oc.TopExp_Explorer();
    explorer.Init(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_EDGE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE,
    );

    while (explorer.More()) {
      let edge = oc.TopoDS.Edge(explorer.Current());
      // A depth-first exploration visits shared edges once per adjacent face.
      // Bodies here are simple primitives, so a geometric signature is enough
      // to keep exactly one entry per unique edge.
      const result = this.buildEdge(edge, 0);
      try {
        if (result) {
          const key = this.edgeKey(result.mesh);
          if (!seen.has(key)) {
            seen.add(key);
            result.mesh.info.id = meshes.length + 1;
            meshes.push(result.mesh);
            shapes.push(edge);
            edge = null;
          }
        }
      } finally {
        edge?.delete();
      }
      explorer.Next();
    }
    explorer.delete();
    return { meshes, shapes };
  }

  private async buildEdgesAsync(
    shape: any,
    checkpoint: BodyCheckpoint,
  ): Promise<EdgeBuildResult> {
    const oc = this.oc;
    const meshes: MeshEdge[] = [];
    const shapes: any[] = [];
    const seen = new Set<string>();
    const explorer = new oc.TopExp_Explorer();
    explorer.Init(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_EDGE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE,
    );

    while (explorer.More()) {
      await checkpoint();
      let edge = oc.TopoDS.Edge(explorer.Current());
      const result = this.buildEdge(edge, 0);
      try {
        if (result) {
          const key = this.edgeKey(result.mesh);
          if (!seen.has(key)) {
            seen.add(key);
            result.mesh.info.id = meshes.length + 1;
            meshes.push(result.mesh);
            shapes.push(edge);
            edge = null;
          }
        }
      } finally {
        edge?.delete();
      }
      explorer.Next();
    }
    explorer.delete();
    return { meshes, shapes };
  }

  private edgeKey(edge: MeshEdge): string {
    const { points, info } = edge;
    const count = points.length / 3;
    const sample = (index: number): string =>
      `${points[index * 3].toFixed(4)},${points[index * 3 + 1].toFixed(4)},${points[index * 3 + 2].toFixed(4)}`;
    const samples = [sample(0), sample(Math.floor((count - 1) / 2)), sample(count - 1)];
    // Sorting endpoints and mid-point makes the key independent of traversal
    // direction while still separating top/bottom circles of a cylinder.
    samples.sort();
    return [info.curve, info.radius?.toFixed(4) ?? '', info.length.toFixed(4), ...samples].join(
      '|',
    );
  }

  private buildEdge(edge: any, id: number): { mesh: MeshEdge; shape: any } | null {
    const oc = this.oc;
    const adaptor = new oc.BRepAdaptor_Curve(edge);
    const curve = CURVE_KINDS[enumName(adaptor.GetType())] ?? 'other';
    const first = adaptor.FirstParameter();
    const last = adaptor.LastParameter();

    let sampleCount = 64;
    if (curve === 'line') sampleCount = 2;
    else if (curve === 'circle') {
      sampleCount = Math.max(24, Math.ceil((Math.abs(last - first) / (Math.PI * 2)) * 112));
    }

    const points = new Float32Array(sampleCount * 3);
    for (let i = 0; i < sampleCount; i += 1) {
      const t = first + ((last - first) * i) / (sampleCount - 1);
      const point = adaptor.Value(t);
      points[i * 3] = point.X();
      points[i * 3 + 1] = point.Y();
      points[i * 3 + 2] = point.Z();
      point.delete();
    }

    const props = new oc.GProp_GProps();
    let radius: number | null = null;
    let length = 0;
    try {
      oc.BRepGProp.LinearProperties(edge, props, false, false);
      length = props.Mass();
      if (curve === 'circle') {
        const circle = adaptor.Circle();
        radius = circle.Radius();
        circle.delete();
      } else if (curve === 'ellipse') {
        const ellipse = adaptor.Ellipse();
        radius = ellipse.MajorRadius();
        ellipse.delete();
      }
    } finally {
      props.delete();
      adaptor.delete();
    }

    const info: EdgeInfo = {
      id,
      curve,
      length,
      radius,
      start: [points[0], points[1], points[2]],
      end: [points[(sampleCount - 1) * 3], points[(sampleCount - 1) * 3 + 1], points[(sampleCount - 1) * 3 + 2]],
    };
    return { mesh: { info, points }, shape: edge };
  }

  /**
   * Wires are the connected edge loops that bound faces. The explorer visits a
   * wire once per parent face, and shared loops are deduped by their edge set.
   */
  private buildWires(shape: any, edges: MeshEdge[]): WireBuildResult {
    const oc = this.oc;
    const edgeLookup = new Map<string, number>();
    edges.forEach((edge, index) => edgeLookup.set(this.edgeKey(edge), index));

    const meshes: MeshWire[] = [];
    const shapes: any[] = [];
    const seen = new Set<string>();
    const explorer = new oc.TopExp_Explorer();
    explorer.Init(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_WIRE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE,
    );

    while (explorer.More()) {
      let wire = oc.TopoDS.Wire(explorer.Current());
      const edgeExplorer = new oc.TopExp_Explorer();
      edgeExplorer.Init(
        wire,
        oc.TopAbs_ShapeEnum.TopAbs_EDGE,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE,
      );
      const edgeIndices = new Set<number>();
      while (edgeExplorer.More()) {
        const edge = oc.TopoDS.Edge(edgeExplorer.Current());
        const built = this.buildEdge(edge, 0);
        try {
          if (built) {
            const index = edgeLookup.get(this.edgeKey(built.mesh));
            if (index !== undefined) edgeIndices.add(index);
          }
        } finally {
          edge.delete();
        }
        edgeExplorer.Next();
      }
      edgeExplorer.delete();

      if (edgeIndices.size > 0) {
        const indices = [...edgeIndices].sort((a, b) => a - b);
        const key = indices.join(',');
        if (!seen.has(key)) {
          seen.add(key);
          let length = 0;
          for (const index of indices) length += edges[index]?.info.length ?? 0;
          const info: WireInfo = {
            id: meshes.length + 1,
            edgeCount: indices.length,
            length,
            closed: this.wireClosed(indices, edges),
          };
          meshes.push({ info, edgeIndices: indices });
          shapes.push(wire);
          wire = null;
        }
      }
      wire?.delete();
      explorer.Next();
    }
    explorer.delete();
    return { meshes, shapes };
  }

  private async buildWiresAsync(
    shape: any,
    edges: MeshEdge[],
    checkpoint: BodyCheckpoint,
  ): Promise<WireBuildResult> {
    const oc = this.oc;
    const edgeLookup = new Map<string, number>();
    edges.forEach((edge, index) => edgeLookup.set(this.edgeKey(edge), index));

    const meshes: MeshWire[] = [];
    const shapes: any[] = [];
    const seen = new Set<string>();
    const explorer = new oc.TopExp_Explorer();
    explorer.Init(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_WIRE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE,
    );

    while (explorer.More()) {
      await checkpoint();
      let wire = oc.TopoDS.Wire(explorer.Current());
      const edgeExplorer = new oc.TopExp_Explorer();
      edgeExplorer.Init(
        wire,
        oc.TopAbs_ShapeEnum.TopAbs_EDGE,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE,
      );
      const edgeIndices = new Set<number>();
      while (edgeExplorer.More()) {
        await checkpoint();
        const edge = oc.TopoDS.Edge(edgeExplorer.Current());
        const built = this.buildEdge(edge, 0);
        try {
          if (built) {
            const index = edgeLookup.get(this.edgeKey(built.mesh));
            if (index !== undefined) edgeIndices.add(index);
          }
        } finally {
          edge.delete();
        }
        edgeExplorer.Next();
      }
      edgeExplorer.delete();

      if (edgeIndices.size > 0) {
        const indices = [...edgeIndices].sort((a, b) => a - b);
        const key = indices.join(',');
        if (!seen.has(key)) {
          seen.add(key);
          let length = 0;
          for (const index of indices) length += edges[index]?.info.length ?? 0;
          const info: WireInfo = {
            id: meshes.length + 1,
            edgeCount: indices.length,
            length,
            closed: this.wireClosed(indices, edges),
          };
          meshes.push({ info, edgeIndices: indices });
          shapes.push(wire);
          wire = null;
        }
      }
      wire?.delete();
      explorer.Next();
    }
    explorer.delete();
    return { meshes, shapes };
  }

  /**
   * A wire is closed when every endpoint is shared by an even number of edge
   * ends. This covers face loops and a full-circle seam edge without relying on
   * TopoDS_Shape::Closed, which this Embind build does not export.
   */
  private wireClosed(edgeIndices: number[], edges: MeshEdge[]): boolean {
    const degree = new Map<string, number>();
    const add = (point: Vec3): void => {
      const key = point.map((value) => value.toFixed(3)).join('|');
      degree.set(key, (degree.get(key) ?? 0) + 1);
    };
    for (const index of edgeIndices) {
      const edge = edges[index];
      if (!edge) continue;
      add(edge.info.start);
      add(edge.info.end);
    }
    if (degree.size === 0) return false;
    for (const count of degree.values()) {
      if (count % 2 !== 0) return false;
    }
    return true;
  }

  /** Shells are the connected face sets that bound a solid. */
  private buildShells(shape: any, faces: FaceBuildResult): ShellBuildResult {
    const oc = this.oc;
    const faceLookup = new Map<string, number>();
    faces.shapes.forEach((face, index) => {
      const signature = this.faceSignature(face);
      if (!faceLookup.has(signature)) faceLookup.set(signature, index);
    });

    const meshes: MeshShell[] = [];
    const shapes: any[] = [];
    const seen = new Set<string>();
    const explorer = new oc.TopExp_Explorer();
    explorer.Init(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_SHELL,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE,
    );

    while (explorer.More()) {
      let shell = oc.TopoDS.Shell(explorer.Current());
      const faceExplorer = new oc.TopExp_Explorer();
      faceExplorer.Init(
        shell,
        oc.TopAbs_ShapeEnum.TopAbs_FACE,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE,
      );
      const faceIndices = new Set<number>();
      while (faceExplorer.More()) {
        const face = oc.TopoDS.Face(faceExplorer.Current());
        const index = faceLookup.get(this.faceSignature(face));
        if (index !== undefined) faceIndices.add(index);
        face.delete();
        faceExplorer.Next();
      }
      faceExplorer.delete();

      if (faceIndices.size > 0) {
        const indices = [...faceIndices].sort((a, b) => a - b);
        const key = indices.join(',');
        if (!seen.has(key)) {
          seen.add(key);
          let area = 0;
          for (const index of indices) area += faces.meshes[index]?.info.area ?? 0;
          const info: ShellInfo = {
            id: meshes.length + 1,
            faceCount: indices.length,
            area,
            closed: this.shellClosed(shell),
          };
          meshes.push({ info, faceIndices: indices });
          shapes.push(shell);
          shell = null;
        }
      }
      shell?.delete();
      explorer.Next();
    }
    explorer.delete();
    return { meshes, shapes };
  }

  private async buildShellsAsync(
    shape: any,
    faces: FaceBuildResult,
    checkpoint: BodyCheckpoint,
  ): Promise<ShellBuildResult> {
    const oc = this.oc;
    const faceLookup = new Map<string, number>();
    faces.shapes.forEach((face, index) => {
      const signature = this.faceSignature(face);
      if (!faceLookup.has(signature)) faceLookup.set(signature, index);
    });

    const meshes: MeshShell[] = [];
    const shapes: any[] = [];
    const seen = new Set<string>();
    const explorer = new oc.TopExp_Explorer();
    explorer.Init(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_SHELL,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE,
    );

    while (explorer.More()) {
      await checkpoint();
      let shell = oc.TopoDS.Shell(explorer.Current());
      const faceExplorer = new oc.TopExp_Explorer();
      faceExplorer.Init(
        shell,
        oc.TopAbs_ShapeEnum.TopAbs_FACE,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE,
      );
      const faceIndices = new Set<number>();
      while (faceExplorer.More()) {
        await checkpoint();
        const face = oc.TopoDS.Face(faceExplorer.Current());
        const index = faceLookup.get(this.faceSignature(face));
        if (index !== undefined) faceIndices.add(index);
        face.delete();
        faceExplorer.Next();
      }
      faceExplorer.delete();

      if (faceIndices.size > 0) {
        const indices = [...faceIndices].sort((a, b) => a - b);
        const key = indices.join(',');
        if (!seen.has(key)) {
          seen.add(key);
          let area = 0;
          for (const index of indices) area += faces.meshes[index]?.info.area ?? 0;
          const info: ShellInfo = {
            id: meshes.length + 1,
            faceCount: indices.length,
            area,
            closed: this.shellClosed(shell),
          };
          meshes.push({ info, faceIndices: indices });
          shapes.push(shell);
          shell = null;
        }
      }
      shell?.delete();
      explorer.Next();
    }
    explorer.delete();
    return { meshes, shapes };
  }

  /** Geometric fallback for matching an explored face to the built face array. */
  private faceSignature(face: any): string {
    const props = new this.oc.GProp_GProps();
    let center: any = null;
    try {
      this.oc.BRepGProp.SurfaceProperties(face, props, false, false);
      center = props.CentreOfMass();
      return [
        this.surfaceKind(face),
        props.Mass().toFixed(4),
        center.X().toFixed(3),
        center.Y().toFixed(3),
        center.Z().toFixed(3),
      ].join('|');
    } finally {
      center?.delete();
      props.delete();
    }
  }

  /** A closed shell bounds a volume; an open shell has none. */
  private shellClosed(shell: any): boolean {
    const props = new this.oc.GProp_GProps();
    try {
      this.oc.BRepGProp.VolumeProperties(shell, props, false, false, false);
      return Math.abs(props.Mass()) > 1e-6;
    } catch {
      return false;
    } finally {
      props.delete();
    }
  }

  private buildVertices(shape: any): VertexBuildResult {
    const oc = this.oc;
    const meshes: VertexInfo[] = [];
    const shapes: any[] = [];
    const seen = new Set<string>();
    const explorer = new oc.TopExp_Explorer();
    explorer.Init(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_VERTEX,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE,
    );

    while (explorer.More()) {
      let vertex = oc.TopoDS.Vertex(explorer.Current());
      const point = oc.BRep_Tool.Pnt(vertex);
      const coordinates: Vec3 = [point.X(), point.Y(), point.Z()];
      point.delete();
      const key = coordinates.map((value) => value.toFixed(4)).join('|');
      if (!seen.has(key)) {
        seen.add(key);
        meshes.push({ id: meshes.length + 1, point: coordinates });
        shapes.push(vertex);
        vertex = null;
      }
      vertex?.delete();
      explorer.Next();
    }
    explorer.delete();
    return { meshes, shapes };
  }

  private async buildVerticesAsync(
    shape: any,
    checkpoint: BodyCheckpoint,
  ): Promise<VertexBuildResult> {
    const oc = this.oc;
    const meshes: VertexInfo[] = [];
    const shapes: any[] = [];
    const seen = new Set<string>();
    const explorer = new oc.TopExp_Explorer();
    explorer.Init(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_VERTEX,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE,
    );

    while (explorer.More()) {
      await checkpoint();
      let vertex = oc.TopoDS.Vertex(explorer.Current());
      const point = oc.BRep_Tool.Pnt(vertex);
      const coordinates: Vec3 = [point.X(), point.Y(), point.Z()];
      point.delete();
      const key = coordinates.map((value) => value.toFixed(4)).join('|');
      if (!seen.has(key)) {
        seen.add(key);
        meshes.push({ id: meshes.length + 1, point: coordinates });
        shapes.push(vertex);
        vertex = null;
      }
      vertex?.delete();
      explorer.Next();
    }
    explorer.delete();
    return { meshes, shapes };
  }
}