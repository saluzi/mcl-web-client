/**
 * PlaneGCS bridge for the sketch editor.
 *
 * The solver (FreeCAD's PlaneGCS compiled to WebAssembly) is loaded lazily on
 * the first solve, so opening the CAD client never pays for the extra module.
 * Every solve rebuilds the solver system from the editor's canonical primitive
 * list; sketches are small, and a clean rebuild avoids stale parameter indices
 * after entity creation, deletion or constraint edits.
 */
import type {
  GcsWrapper,
  SketchPrimitive as GcsPrimitive,
} from '@salusoft89/planegcs';
import type { SketchPrimitive } from '../cad/sketch';
import { isConstraintType } from '../cad/sketch';

export interface SketchSolveResult {
  ok: boolean;
  /** `failed` when the solver did not converge, `conflict` on bad constraints. */
  status: 'ok' | 'failed' | 'conflict';
  /** Remaining degrees of freedom; -1 when the build does not expose it. */
  dof: number;
  /** Geometry with the solved values applied (same ids as the input). */
  primitives: SketchPrimitive[];
  conflicting: number;
  redundant: number;
  partiallyRedundant: number;
  /** Constraint ids reported by PlaneGCS (safe to map against the sketch). */
  conflictingIds: string[];
  redundantIds: string[];
  partiallyRedundantIds: string[];
}

export interface SketchSolveOptions {
  /** Keep the input coordinates and use the solve only for diagnostics. */
  applySolution?: boolean;
}

let wrapperPromise: Promise<GcsWrapper> | null = null;

async function loadWrapper(): Promise<GcsWrapper> {
  wrapperPromise ??= (async () => {
    const module = await import('@salusoft89/planegcs');
    const wasm = await import(
      '@salusoft89/planegcs/dist/planegcs_dist/planegcs.wasm?url'
    );
    return module.make_gcs_wrapper(wasm.default);
  })().catch((error: unknown) => {
    // A failed load must not poison later attempts.
    wrapperPromise = null;
    throw error;
  });
  return wrapperPromise;
}

/** True once the wasm solver has been loaded successfully. */
export function isSketchSolverReady(): boolean {
  return wrapperPromise !== null;
}

/** Load the solver ahead of the first interaction. */
export async function prepareSketchSolver(): Promise<void> {
  await loadWrapper();
}

const isGeometry = (primitive: SketchPrimitive): boolean =>
  !isConstraintType(primitive.type);

const clonePrimitive = (primitive: SketchPrimitive): SketchPrimitive =>
  JSON.parse(JSON.stringify(primitive)) as SketchPrimitive;

/**
 * Solve the system.
 *
 * `temporary` primitives (a fixed drag anchor plus temporary coincidence
 * constraints) participate in this solve only and are never returned.
 */
export async function solveSketch(
  primitives: readonly SketchPrimitive[],
  temporary: readonly SketchPrimitive[] = [],
  options: SketchSolveOptions = {},
): Promise<SketchSolveResult> {
  const wrapper = await loadWrapper();
  const input = primitives.map(clonePrimitive);
  const extra = temporary.map((primitive) => clonePrimitive(primitive as SketchPrimitive));

  wrapper.clear_data();

  // Referenced primitives must be pushed before the ones referring to them.
  // Constraint ordering inside the sketch is stable, so users see the same
  // diagnostics order they created.
  const points = input.filter((primitive) => primitive.type === 'point');
  const curves = input.filter(
    (primitive) => isGeometry(primitive) && primitive.type !== 'point',
  );
  const constraints = input.filter((primitive) => !isGeometry(primitive));
  const tempPoints = extra.filter((primitive) => primitive.type === 'point');
  const tempConstraints = extra.filter((primitive) => !isGeometry(primitive));

  for (const primitive of [
    ...points,
    ...tempPoints,
    ...curves,
    ...constraints,
    ...tempConstraints,
  ]) {
    wrapper.push_primitive(primitive as GcsPrimitive);
  }

  let solveStatus: number;
  try {
    solveStatus = wrapper.solve();
  } catch (error) {
    throw new Error(
      `PlaneGCS could not solve the sketch: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }

  let conflictingIds: string[] = [];
  let redundantIds: string[] = [];
  let partiallyRedundantIds: string[] = [];
  let conflicting = 0;
  let redundant = 0;
  let partiallyRedundant = 0;
  let dof = -1;
  try {
    conflictingIds = wrapper.get_gcs_conflicting_constraints().map(String);
    redundantIds = wrapper.get_gcs_redundant_constraints().map(String);
    partiallyRedundantIds = wrapper
      .get_gcs_partially_redundant_constraints()
      .map(String);
    conflicting = conflictingIds.length;
    redundant = redundantIds.length;
    partiallyRedundant = partiallyRedundantIds.length;
    dof = wrapper.gcs.dof();
  } catch {
    // Diagnostics are optional; geometry still solves without them.
  }

  const failed = solveStatus === 2;
  const applySolution = options.applySolution !== false;
  if (!failed && applySolution) wrapper.apply_solution();

  const solved = new Map<string, SketchPrimitive>();
  if (applySolution) {
    for (const primitive of wrapper.sketch_index.get_primitives()) {
      solved.set(primitive.id, primitive as SketchPrimitive);
    }
  }

  const merged = input.map((primitive) => {
    const result = solved.get(primitive.id);
    if (!result || !isGeometry(primitive)) return primitive;
    const next = clonePrimitive(primitive);
    if (next.type === 'point' && result.type === 'point') {
      next.x = result.x;
      next.y = result.y;
    } else if (next.type === 'circle' && result.type === 'circle') {
      next.radius = result.radius;
    } else if (next.type === 'arc' && result.type === 'arc') {
      next.radius = result.radius;
      next.start_angle = result.start_angle;
      next.end_angle = result.end_angle;
    } else if (next.type === 'ellipse' && result.type === 'ellipse') {
      next.radmin = result.radmin;
    } else if (next.type === 'arc_of_ellipse' && result.type === 'arc_of_ellipse') {
      next.radmin = result.radmin;
      next.start_angle = result.start_angle;
      next.end_angle = result.end_angle;
    }
    return next;
  });

  const overConstrained = conflicting > 0 || redundant > 0 || partiallyRedundant > 0;
  return {
    ok: !failed && !overConstrained,
    status: failed ? 'failed' : overConstrained ? 'conflict' : 'ok',
    dof,
    primitives: merged,
    conflicting,
    redundant,
    partiallyRedundant,
    conflictingIds,
    redundantIds,
    partiallyRedundantIds,
  };
}