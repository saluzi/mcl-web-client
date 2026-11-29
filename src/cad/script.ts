/**
 * Runtime for the geometry scripts stored on geometry nodes.
 *
 * A script is the body of a JavaScript function. It receives
 *
 *   - `oc` and `mcl` for the OCCT/libcascade kernel, and
 *   - `smlib` for the SMLib NURBS kernel.
 *
 * and must return a list of named primitives:
 *
 *   return [{ name: 'Part', shape }, ...];
 *
 * `shape` may be a live OCCT `TopoDS_Shape`/`TopoDS_*` or an SMLib `Part`,
 * `Shell`, `Sketch` or `Face`. SMLib results are exported to an exact OCCT
 * BREP document and decoded into the display kernel, so the viewer, picker,
 * inspector, history, persistence and exporters keep one body model.
 *
 * Scripts run on the main thread because their result is a set of live kernel
 * objects, not serialisable data.
 */
import { formatOcctError } from './errors';

export type ScriptKernel = 'occt' | 'smlib';

export interface ScriptPrimitive {
  name: string;
  shape: any;
  /** Kernel that produced the primitive (informational). */
  kernel?: ScriptKernel;
}

/** Decode BREP text produced by SMLib into the display kernel's shape. */
export interface ModelingScriptOptions {
  readBrep(brep: string): any;
}

export type SmlibModule = typeof import('@classcad/smlibwasm');

/**
 * Loaded on demand: the SMLib kernel is ~9 MB of WebAssembly and a script
 * that only uses `oc`/`mcl` must never pay for it.
 */
let smlibModulePromise: Promise<SmlibModule> | null = null;

/**
 * Whether a script mentions the SMLib runtime and therefore needs its module.
 * Keeping the test textual is deliberate: stripping comments with a regex can
 * mistake `//` inside string literals for a comment and miss a real use.
 * Loading the kernel for a script that only mentions SMLib in a comment is
 * harmless; failing to load it for real code is not.
 */
export function scriptUsesSmlib(source: string): boolean {
  return /\bsmlib\b/.test(source);
}

export function loadSmlibKernel(): Promise<SmlibModule> {
  smlibModulePromise ??= import('@classcad/smlibwasm').catch((error: unknown) => {
    // Do not cache a failed load: a later script may retry.
    smlibModulePromise = null;
    throw error;
  });
  return smlibModulePromise;
}

type SmlibBody =
  | InstanceType<SmlibModule['Part']>
  | InstanceType<SmlibModule['Shell']>
  | InstanceType<SmlibModule['Face']>;

function isSmlibBody(shape: unknown, smlib: SmlibModule): shape is SmlibBody {
  return (
    shape instanceof smlib.Part ||
    shape instanceof smlib.Shell ||
    shape instanceof smlib.Face
  );
}

function disposeSmlibBodies(shapes: unknown[]): void {
  const seen = new Set<unknown>();
  for (const shape of shapes) {
    if (!shape || seen.has(shape)) continue;
    seen.add(shape);
    const disposable = shape as { dispose?: () => void };
    try {
      if (typeof disposable.dispose === 'function') disposable.dispose();
    } catch {
      // The kernel result is already converted; a disposal failure only
      // delays its finalizer.
    }
  }
}

export interface ScriptHelpers {
  box(width: number, depth: number, height: number): any;
  cylinder(radius: number, height: number): any;
  sphere(radius: number): any;
  translate(shape: any, dx: number, dy: number, dz: number): any;
  rotate(shape: any, axis: 'x' | 'y' | 'z' | [number, number, number], angleDegrees: number, center?: [number, number, number]): any;
  fuse(a: any, b: any): any;
  cut(a: any, b: any): any;
  intersect(a: any, b: any): any;
}

type AnyCtor = new (...args: any[]) => any;

function tryConstruct(
  oc: any,
  names: string[],
  argumentSets: any[][],
  description: string,
): any {
  let lastError: unknown = null;
  for (const name of names) {
    const Ctor = oc[name] as AnyCtor | undefined;
    if (typeof Ctor !== 'function') continue;
    for (const args of argumentSets) {
      try {
        return new Ctor(...args);
      } catch (error) {
        lastError = error;
      }
    }
  }
  const detail = lastError instanceof Error ? `: ${lastError.message}` : '';
  throw new Error(`Unable to construct ${description}${detail}`);
}

function shapeOf(maker: any): any {
  if (maker && typeof maker.Shape === 'function') return maker.Shape();
  return maker;
}

function makeTransform(oc: any): any {
  return tryConstruct(oc, ['gp_Trsf'], [[]], 'gp_Trsf');
}

function point(oc: any, x: number, y: number, z: number): any {
  return tryConstruct(oc, ['gp_Pnt'], [[x, y, z]], 'gp_Pnt');
}

function vector(oc: any, x: number, y: number, z: number): any {
  return tryConstruct(oc, ['gp_Vec'], [[x, y, z]], 'gp_Vec');
}

function direction(oc: any, x: number, y: number, z: number): any {
  return tryConstruct(oc, ['gp_Dir'], [[x, y, z]], 'gp_Dir');
}

function transformShape(oc: any, shape: any, trsf: any): any {
  const maker = tryConstruct(
    oc,
    ['BRepBuilderAPI_Transform'],
    [
      [shape, trsf, true],
      [shape, trsf],
    ],
    'BRepBuilderAPI_Transform',
  );
  return shapeOf(maker);
}

function booleanOf(oc: any, operation: 'Fuse' | 'Cut' | 'Common', a: any, b: any): any {
  const maker = tryConstruct(
    oc,
    [`BRepAlgoAPI_${operation}`],
    [[a, b]],
    `BRepAlgoAPI_${operation}`,
  );
  const shape = shapeOf(maker);
  if (!shape) throw new Error(`Boolean ${operation} returned no shape`);
  return shape;
}

export function createScriptHelpers(oc: any): ScriptHelpers {
  return {
    box(width, depth, height) {
      const maker = tryConstruct(
        oc,
        ['BRepPrimAPI_MakeBox'],
        [[point(oc, -width / 2, -depth / 2, 0), width, depth, height]],
        'BRepPrimAPI_MakeBox',
      );
      return shapeOf(maker);
    },

    cylinder(radius, height) {
      const axis = tryConstruct(oc, ['gp_Ax2'], [[]], 'gp_Ax2');
      const maker = tryConstruct(
        oc,
        ['BRepPrimAPI_MakeCylinder'],
        [[axis, radius, height]],
        'BRepPrimAPI_MakeCylinder',
      );
      return shapeOf(maker);
    },

    sphere(radius) {
      const maker = tryConstruct(
        oc,
        ['BRepPrimAPI_MakeSphere'],
        [[radius], [point(oc, 0, 0, 0), radius]],
        'BRepPrimAPI_MakeSphere',
      );
      return shapeOf(maker);
    },

    translate(shape, dx, dy, dz) {
      const trsf = makeTransform(oc);
      const vec = vector(oc, dx, dy, dz);
      if (typeof trsf.SetTranslation === 'function') trsf.SetTranslation(vec);
      else throw new Error('gp_Trsf cannot set a translation');
      return transformShape(oc, shape, trsf);
    },

    rotate(shape, axis, angleDegrees, center = [0, 0, 0]) {
      const [ax, ay, az] =
        axis === 'x' ? [1, 0, 0] : axis === 'y' ? [0, 1, 0] : axis === 'z' ? [0, 0, 1] : axis;
      const trsf = makeTransform(oc);
      const ax1 = tryConstruct(
        oc,
        ['gp_Ax1'],
        [[point(oc, center[0], center[1], center[2]), direction(oc, ax, ay, az)]],
        'gp_Ax1',
      );
      const radians = (angleDegrees * Math.PI) / 180;
      if (typeof trsf.SetRotation === 'function') trsf.SetRotation(ax1, radians);
      else throw new Error('gp_Trsf cannot set a rotation');
      return transformShape(oc, shape, trsf);
    },

    fuse(a, b) {
      return booleanOf(oc, 'Fuse', a, b);
    },

    cut(a, b) {
      return booleanOf(oc, 'Cut', a, b);
    },

    intersect(a, b) {
      return booleanOf(oc, 'Common', a, b);
    },
  };
}

export function describeError(error: unknown, oc?: any): string {
  return formatOcctError(oc, error);
}

/**
 * Execute a node script and validate its result. Any exception (syntax,
 * runtime OCCT error or a shape-less entry) is reported to the caller before
 * the scene is touched.
 */
export function runModelingScript(source: string, oc: any): ScriptPrimitive[] {
  const mcl = createScriptHelpers(oc);
  let factory: Function;
  try {
    factory = new Function('oc', 'mcl', `"use strict";\n${source}`);
  } catch (error) {
    throw new Error(`Script syntax error: ${describeError(error, oc)}`);
  }

  let result: unknown;
  try {
    result = factory(oc, mcl);
  } catch (error) {
    throw new Error(`Script execution failed: ${describeError(error, oc)}`);
  }

  if (!Array.isArray(result)) {
    if (result && typeof result === 'object' && 'shape' in result) {
      result = [result];
    } else {
      throw new Error('Script must return a list of { name, shape } primitives.');
    }
  }

  const entries = result as unknown[];
  if (entries.length === 0) {
    throw new Error('Script returned an empty primitive list.');
  }

  return entries.map((entry, index) => {
    if (!entry || typeof entry !== 'object') {
      throw new Error(`Primitive ${index + 1} must be a { name, shape } object.`);
    }
    const candidate = entry as { name?: unknown; shape?: unknown };
    const name = typeof candidate.name === 'string' ? candidate.name.trim() : '';
    if (!name) {
      throw new Error(`Primitive ${index + 1} needs a non-empty name.`);
    }
    const shape = candidate.shape;
    if (!shape || typeof (shape as any).ShapeType !== 'function') {
      throw new Error(`Primitive "${name}" does not contain a geometry shape.`);
    }
    return { name, shape };
  });
}

/**
 * Async counterpart of `runModelingScript` for editor/user scripts. It loads
 * the SMLib kernel only when the source uses `smlib`, executes the script with
 * both runtimes available, and normalises every returned SMLib body to the
 * display kernel through exact BREP.
 */
export async function runModelingScriptAsync(
  source: string,
  oc: any,
  options: ModelingScriptOptions,
): Promise<ScriptPrimitive[]> {
  const mcl = createScriptHelpers(oc);
  let factory: Function;
  try {
    factory = new Function('oc', 'mcl', 'smlib', `"use strict";\n${source}`);
  } catch (error) {
    throw new Error(`Script syntax error: ${describeError(error, oc)}`);
  }

  let smlib: SmlibModule | null = null;
  if (scriptUsesSmlib(source)) {
    try {
      smlib = await loadSmlibKernel();
    } catch (error) {
      throw new Error(`SMLib kernel could not be loaded: ${describeError(error)}`);
    }
  }

  let result: unknown;
  try {
    result = factory(oc, mcl, smlib ?? undefined);
  } catch (error) {
    throw new Error(`Script execution failed: ${describeError(error, oc)}`);
  }

  if (!Array.isArray(result)) {
    if (result && typeof result === 'object' && 'shape' in result) {
      result = [result];
    } else {
      throw new Error('Script must return a list of { name, shape } primitives.');
    }
  }

  const entries = result as unknown[];
  if (entries.length === 0) {
    throw new Error('Script returned an empty primitive list.');
  }

  const smlibBodies: unknown[] = [];
  try {
    return entries.map((entry, index) => {
      if (!entry || typeof entry !== 'object') {
        throw new Error(`Primitive ${index + 1} must be a { name, shape } object.`);
      }
      const candidate = entry as { name?: unknown; shape?: unknown };
      const name = typeof candidate.name === 'string' ? candidate.name.trim() : '';
      if (!name) {
        throw new Error(`Primitive ${index + 1} needs a non-empty name.`);
      }
      const shape = candidate.shape;

      if (shape && typeof (shape as any).ShapeType === 'function') {
        return { name, shape, kernel: 'occt' as const };
      }

      if (smlib && isSmlibBody(shape, smlib)) {
        smlibBodies.push(shape);
        let brep: string;
        try {
          brep = smlib.toBrep(shape);
        } catch (error) {
          throw new Error(
            `Primitive "${name}" could not be exported from SMLib: ${describeError(error)}`,
          );
        }
        if (!brep || !brep.trim()) {
          throw new Error(`Primitive "${name}" produced an empty SMLib BREP document.`);
        }
        let occtShape: any;
        try {
          occtShape = options.readBrep(brep);
        } catch (error) {
          throw new Error(
            `Primitive "${name}" could not be converted from SMLib: ${describeError(error)}`,
          );
        }
        return { name, shape: occtShape, kernel: 'smlib' as const };
      }

      throw new Error(`Primitive "${name}" does not contain a geometry shape.`);
    });
  } finally {
    // The script's return value is the only owner of these kernel bodies.
    // Free them after their exact BREP has been copied into the display
    // kernel; without this every SMLib evaluation would wait for the GC.
    disposeSmlibBodies(smlibBodies);
  }
}

/** Starting point for the script editor. */
export const SAMPLE_SCRIPT = `// Each geometry node returns a named list of geometry primitives.
const base = mcl.box(60, 60, 20);
const bore = mcl.translate(mcl.cylinder(14, 40), 0, 0, 5);
const part = mcl.cut(base, bore);

return [
  { name: 'Bracket', shape: part },
];
`;