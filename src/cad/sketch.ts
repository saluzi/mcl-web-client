/**
 * Sketch document model.
 *
 * A sketch node's script is a JSON object holding the sketch plane and the
 * exact `primitives` array consumed by the PlaneGCS constraint solver
 * (`@salusoft89/planegcs`): geometry primitives (`point`, `line`, `circle`,
 * `arc`, …) followed by constraint primitives that reference them by id. The
 * same array is what a `PlanegcsScript` PM operator receives in
 * `geometry.parameters.script`.
 *
 * The module is intentionally free of DOM, OCCT and i18n so both the sketch
 * editor and the node-evaluation path can share it.
 */
import type { SketchPrimitive as GcsPrimitive } from '@salusoft89/planegcs';
import type { Vec3 } from './types';

/** Editor-only fields are ignored by the solver and preserved in the script. */
export type SketchPrimitive = GcsPrimitive & {
  /** Construction geometry is drawn dashed and excluded from profiles. */
  construction?: boolean;
  /** Offset of a constraint/dimension badge in sketch coordinates. */
  label_offset?: { x: number; y: number };
};

export type SketchPlaneType = 'XY' | 'YZ' | 'XZ' | 'face';

export interface SketchPlane {
  type: SketchPlaneType;
  origin: Vec3;
  normal: Vec3;
  xAxis: Vec3;
  yAxis: Vec3;
}

export interface SketchDocument {
  type: 'sketch';
  version: 1;
  plane: SketchPlane;
  primitives: SketchPrimitive[];
}

export type SketchScriptErrorCode = 'json' | 'plane' | 'primitives';

export class SketchScriptError extends Error {
  readonly code: SketchScriptErrorCode;

  constructor(code: SketchScriptErrorCode, message: string) {
    super(message);
    this.name = 'SketchScriptError';
    this.code = code;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isVec3 = (value: unknown): value is Vec3 =>
  Array.isArray(value) &&
  value.length === 3 &&
  value.every((item) => typeof item === 'number' && Number.isFinite(item));

const vecLength = (value: Vec3): number =>
  Math.hypot(value[0], value[1], value[2]);

const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

const normalize = (value: Vec3): Vec3 => {
  const length = vecLength(value) || 1;
  return [value[0] / length, value[1] / length, value[2] / length];
};

/** Right-handed basis of the three standard sketch planes. */
export function createStandardPlane(type: Exclude<SketchPlaneType, 'face'>): SketchPlane {
  if (type === 'XY') {
    return {
      type,
      origin: [0, 0, 0],
      normal: [0, 0, 1],
      xAxis: [1, 0, 0],
      yAxis: [0, 1, 0],
    };
  }
  if (type === 'YZ') {
    return {
      type,
      origin: [0, 0, 0],
      normal: [1, 0, 0],
      xAxis: [0, 1, 0],
      yAxis: [0, 0, 1],
    };
  }
  // XZ: x cross y = (0, -1, 0).
  return {
    type,
    origin: [0, 0, 0],
    normal: [0, -1, 0],
    xAxis: [1, 0, 0],
    yAxis: [0, 0, 1],
  };
}

/** Build a sketch plane on a model face from its centre and normal. */
export function createFacePlane(center: Vec3, normal: Vec3): SketchPlane {
  const unitNormal = normalize(normal);
  // Any stable in-plane direction; world Z unless the face is horizontal.
  const seed: Vec3 = Math.abs(unitNormal[2]) > 0.98 ? [1, 0, 0] : [0, 0, 1];
  let xAxis = normalize(cross(seed, unitNormal));
  if (vecLength(xAxis) < 1e-6) xAxis = [1, 0, 0];
  const yAxis = normalize(cross(unitNormal, xAxis));
  return {
    type: 'face',
    origin: [...center],
    normal: unitNormal,
    xAxis,
    yAxis,
  };
}

/** Plane-local coordinates → world coordinates. */
export function planePointToWorld(plane: SketchPlane, x: number, y: number): Vec3 {
  return [
    plane.origin[0] + plane.xAxis[0] * x + plane.yAxis[0] * y,
    plane.origin[1] + plane.xAxis[1] * x + plane.yAxis[1] * y,
    plane.origin[2] + plane.xAxis[2] * x + plane.yAxis[2] * y,
  ];
}

/** World point → plane-local coordinates. */
export function worldPointToPlane(plane: SketchPlane, point: Vec3): { x: number; y: number } {
  const dx = point[0] - plane.origin[0];
  const dy = point[1] - plane.origin[1];
  const dz = point[2] - plane.origin[2];
  return {
    x: dx * plane.xAxis[0] + dy * plane.xAxis[1] + dz * plane.xAxis[2],
    y: dx * plane.yAxis[0] + dy * plane.yAxis[1] + dz * plane.yAxis[2],
  };
}

function parsePlane(value: unknown): SketchPlane {
  if (!isRecord(value)) {
    throw new SketchScriptError('plane', 'The sketch "plane" must be an object');
  }
  const type = value.type;
  if (type !== 'XY' && type !== 'YZ' && type !== 'XZ' && type !== 'face') {
    throw new SketchScriptError(
      'plane',
      'The sketch plane "type" must be "XY", "YZ", "XZ" or "face"',
    );
  }
  if (
    !isVec3(value.origin) ||
    !isVec3(value.normal) ||
    !isVec3(value.xAxis) ||
    !isVec3(value.yAxis)
  ) {
    throw new SketchScriptError(
      'plane',
      'The sketch plane needs numeric origin / normal / xAxis / yAxis triples',
    );
  }
  if (vecLength(value.normal) < 1e-9) {
    throw new SketchScriptError('plane', 'The sketch plane normal must not be zero');
  }
  return {
    type,
    origin: [...value.origin],
    normal: normalize(value.normal),
    xAxis: normalize(value.xAxis),
    yAxis: normalize(value.yAxis),
  };
}

/** Validate and normalise a persisted sketch plane. */
export function normalizeSketchPlane(value: unknown): SketchPlane {
  return parsePlane(value);
}

/** Parse a sketch node script. Throws `SketchScriptError` on invalid input. */
export function parseSketchScript(source: string): SketchDocument {
  if (!source.trim()) {
    throw new SketchScriptError('json', 'The sketch script is empty');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(source) as unknown;
  } catch (error) {
    throw new SketchScriptError(
      'json',
      error instanceof Error ? error.message : String(error),
    );
  }
  if (!isRecord(parsed)) {
    throw new SketchScriptError('json', 'The sketch script root must be a JSON object');
  }
  if (parsed.type !== undefined && parsed.type !== 'sketch') {
    throw new SketchScriptError('json', 'The sketch script "type" must be "sketch"');
  }
  const plane = parsePlane(parsed.plane);
  if (!Array.isArray(parsed.primitives)) {
    throw new SketchScriptError(
      'primitives',
      'The sketch script needs a "primitives" array',
    );
  }
  const ids = new Set<string>();
  const primitives: SketchPrimitive[] = [];
  for (const [index, value] of parsed.primitives.entries()) {
    if (!isRecord(value)) {
      throw new SketchScriptError(
        'primitives',
        `Sketch primitive ${index} must be an object`,
      );
    }
    const id = value.id;
    const type = value.type;
    if (typeof id !== 'string' || !id.trim()) {
      throw new SketchScriptError(
        'primitives',
        `Sketch primitive ${index} needs a non-empty string "id"`,
      );
    }
    if (typeof type !== 'string' || !type.trim()) {
      throw new SketchScriptError(
        'primitives',
        `Sketch primitive "${id}" needs a non-empty string "type"`,
      );
    }
    if (type === 'param') {
      // Sketch parameters are not part of the editor model.
      continue;
    }
    if (ids.has(id)) {
      throw new SketchScriptError(
        'primitives',
        `Sketch primitive id "${id}" is duplicated`,
      );
    }
    ids.add(id);
    primitives.push(JSON.parse(JSON.stringify(value)) as SketchPrimitive);
  }
  return {
    type: 'sketch',
    version: 1,
    plane,
    primitives,
  };
}

export function serializeSketchDocument(document: SketchDocument): string {
  return JSON.stringify(
    {
      type: 'sketch',
      version: 1,
      plane: document.plane,
      primitives: document.primitives,
    },
    null,
    2,
  );
}

/** Geometry primitives only (constraints excluded). */
export function sketchGeometry(primitives: readonly SketchPrimitive[]): SketchPrimitive[] {
  return primitives.filter((primitive) => !isConstraintType(primitive.type));
}

const CONSTRAINT_TYPES = new Set([
  'equal',
  'proportional',
  'difference',
  'p2p_distance',
  'p2p_angle_incr_angle',
  'p2p_angle',
  'p2l_distance',
  'point_on_line_pl',
  'point_on_line_ppp',
  'point_on_perp_bisector_pl',
  'point_on_perp_bisector_ppp',
  'parallel',
  'perpendicular_ll',
  'perpendicular_pppp',
  'l2l_angle_ll',
  'l2l_angle_pppp',
  'angle_via_point',
  'angle_via_two_points',
  'angle_via_point_and_param',
  'angle_via_point_and_two_params',
  'midpoint_on_line_ll',
  'midpoint_on_line_pppp',
  'tangent_circumf',
  'tangent_at_bspline_knot',
  'p2p_coincident',
  'horizontal_l',
  'horizontal_pp',
  'vertical_l',
  'vertical_pp',
  'coordinate_x',
  'coordinate_y',
  'arc_rules',
  'point_on_circle',
  'point_on_ellipse',
  'point_on_hyperbolic_arc',
  'point_on_parabolic_arc',
  'point_on_bspline',
  'arc_of_ellipse_rules',
  'curve_value',
  'arc_of_hyperbola_rules',
  'arc_of_parabola_rules',
  'point_on_arc',
  'perpendicular_line2arc',
  'perpendicular_arc2line',
  'perpendicular_circle2arc',
  'perpendicular_arc2circle',
  'perpendicular_arc2arc',
  'tangent_lc',
  'tangent_le',
  'tangent_la',
  'tangent_cc',
  'tangent_aa',
  'tangent_ca',
  'circle_radius',
  'arc_radius',
  'circle_diameter',
  'arc_diameter',
  'equal_length',
  'equal_radius_cc',
  'equal_radii_ee',
  'equal_radii_ahah',
  'equal_radius_ca',
  'equal_radius_aa',
  'equal_focus',
  'p2p_symmetric_ppl',
  'p2p_symmetric_ppp',
  'snells_law',
  'c2c_distance',
  'c2l_distance',
  'p2c_distance',
  'arc_length',
  'internal_alignment_point2ellipse',
  'internal_alignment_ellipse_major_diameter',
  'internal_alignment_ellipse_minor_diameter',
  'internal_alignment_ellipse_focus1',
  'internal_alignment_ellipse_focus2',
  'internal_alignment_point2hyperbola',
  'internal_alignment_hyperbola_major_diameter',
  'internal_alignment_hyperbola_minor_diameter',
  'internal_alignment_hyperbola_focus',
  'internal_alignment_parabola_focus',
  'internal_alignment_bspline_control_point',
  'internal_alignment_knot_point',
] as const);

export function isConstraintType(type: string): boolean {
  return (CONSTRAINT_TYPES as ReadonlySet<string>).has(type);
}

/**
 * A PM document whose single root feature is a `PlanegcsScript` operator.
 *
 * `geometry.parameters.script` carries the **whole sketch document** (plane,
 * version and primitives) as a JSON object (the service also accepts a JSON
 * string), so the operator can rebuild the sketch in world coordinates instead
 * of receiving bare 2D primitives.
 */
export function buildPlanegcsOperatorDocument(
  name: string,
  document: SketchDocument,
): string {
  // `parameters.script` accepts both a JSON object and a JSON string; store the
  // object form so the operator document stays readable.
  const script = JSON.parse(serializeSketchDocument(document)) as SketchDocument;
  return JSON.stringify(
    {
      type: 'FeatureCollection',
      name,
      features: [
        {
          type: 'Feature',
          geometry: {
            creator_type: 'PlanegcsScript',
            creator_group: 'operator',
            coordinates: [],
            parameters: {
              script,
              return_points: false,
              return_edges: true,
              return_wires: true,
              return_closed_wires: false,
              return_faces: false,
              tolerance: 0.000001,
            },
            properties: { name },
          },
          properties: {},
        },
      ],
      model_global_param: {},
      model_input_features: [],
      task_context_key: null,
    },
    null,
    2,
  );
}