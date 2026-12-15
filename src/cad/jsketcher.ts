/**
 * JSketcher sketch document support.
 *
 * A `jsketch` node script is the native JSketcher `SketchFormat_V3` JSON
 * (version, objects, dimensions, labels, stages, constants, metadata). The
 * embedded editor round-trips that document unchanged; this module validates
 * it and converts its 2D curves into the primitive list understood by the
 * geometry kernel so the node can render as a normal edge-only body.
 *
 * The sketch plane has no JSketcher representation, so it is stored in the
 * document's free-form `metadata.mclPlane` field. JSketcher preserves metadata
 * when the document is saved.
 */
import {
  createStandardPlane,
  normalizeSketchPlane,
  type SketchDocument,
  type SketchPlane,
  type SketchPrimitive,
} from './sketch';

export interface JsketcherObject {
  id: string;
  type: string;
  role?: string | null;
  stage?: number;
  data?: Record<string, unknown>;
}

export interface JsketcherDimension {
  id: string;
  type: string;
  data?: unknown;
}

export interface JsketcherStage {
  constraints: unknown[];
  generators: unknown[];
}

export interface JsketcherSketch {
  version: number;
  objects: JsketcherObject[];
  dimensions: JsketcherDimension[];
  labels: JsketcherDimension[];
  stages: JsketcherStage[];
  constants: string;
  metadata: Record<string, unknown>;
  boundary?: unknown;
}

export type JsketcherErrorCode = 'json' | 'document' | 'geometry';

export class JsketcherError extends Error {
  readonly code: JsketcherErrorCode;

  constructor(code: JsketcherErrorCode, message: string) {
    super(message);
    this.name = 'JsketcherError';
    this.code = code;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const finite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

function readPoint(value: unknown): { x: number; y: number } | null {
  if (!isRecord(value) || !finite(value.x) || !finite(value.y)) return null;
  return { x: value.x, y: value.y };
}

/** Validate a JSketcher node script. Throws `JsketcherError` on bad input. */
export function parseJsketcherSketch(source: string): JsketcherSketch {
  if (!source.trim()) {
    throw new JsketcherError('json', 'The JSketcher script is empty');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(source) as unknown;
  } catch (error) {
    throw new JsketcherError(
      'json',
      error instanceof Error ? error.message : String(error),
    );
  }
  return parseJsketcherDocument(parsed);
}

/** Validate an already parsed JSketcher document. */
export function parseJsketcherDocument(parsed: unknown): JsketcherSketch {
  if (!isRecord(parsed)) {
    throw new JsketcherError('document', 'The JSketcher sketch root must be an object');
  }
  if (parsed.version !== 3) {
    throw new JsketcherError(
      'document',
      'The JSketcher sketch "version" must be 3',
    );
  }
  if (!Array.isArray(parsed.objects)) {
    throw new JsketcherError(
      'document',
      'The JSketcher sketch needs an "objects" array',
    );
  }
  const objects: JsketcherObject[] = [];
  for (const [index, value] of parsed.objects.entries()) {
    if (!isRecord(value)) {
      throw new JsketcherError(
        'document',
        `JSketcher object ${index} must be an object`,
      );
    }
    if (typeof value.id !== 'string' || !value.id.trim()) {
      throw new JsketcherError(
        'document',
        `JSketcher object ${index} needs a non-empty string "id"`,
      );
    }
    if (typeof value.type !== 'string' || !value.type.trim()) {
      throw new JsketcherError(
        'document',
        `JSketcher object "${value.id}" needs a non-empty string "type"`,
      );
    }
    objects.push({
      id: value.id,
      type: value.type,
      role: typeof value.role === 'string' ? value.role : null,
      stage: finite(value.stage) ? value.stage : undefined,
      data: isRecord(value.data) ? { ...value.data } : {},
    });
  }
  const readArray = (
    value: unknown,
    field: string,
  ): unknown[] => {
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value)) {
      throw new JsketcherError(
        'document',
        `The JSketcher sketch "${field}" must be an array`,
      );
    }
    return value;
  };
  const dimensions = readArray(parsed.dimensions, 'dimensions') as JsketcherDimension[];
  const labels = readArray(parsed.labels, 'labels') as JsketcherDimension[];
  const stages = readArray(parsed.stages, 'stages') as JsketcherStage[];
  const metadata = isRecord(parsed.metadata) ? { ...parsed.metadata } : {};
  const constants =
    typeof parsed.constants === 'string'
      ? parsed.constants
      : isRecord(parsed.constants)
        ? Object.entries(parsed.constants)
            .map(([key, value]) => `${key}=${String(value)}`)
            .join('\n')
        : '';
  // Preserve any future root-level fields JSketcher may add while normalising
  // the documented ones.
  return {
    ...parsed,
    version: 3,
    objects,
    dimensions,
    labels,
    stages,
    constants,
    metadata,
    ...(parsed.boundary !== undefined ? { boundary: parsed.boundary } : {}),
  } as JsketcherSketch;
}

/** The plane saved in the document metadata, defaulting to XY. */
export function jsketcherPlane(document: JsketcherSketch): SketchPlane {
  if (document.metadata.mclPlane !== undefined) {
    try {
      return normalizeSketchPlane(document.metadata.mclPlane);
    } catch {
      // A malformed plane must not make the sketch unreadable.
    }
  }
  return createStandardPlane('XY');
}

/** Fresh empty JSketcher document carrying the chosen sketch plane. */
export function createEmptyJsketcherDocument(plane: SketchPlane): JsketcherSketch {
  return {
    version: 3,
    objects: [],
    dimensions: [],
    labels: [],
    stages: [],
    constants: '',
    metadata: { mclPlane: plane },
  };
}

/** Serialise a JSketcher document, preserving the sketch plane in metadata. */
export function serializeJsketcherDocument(
  document: JsketcherSketch,
  plane: SketchPlane,
): string {
  const copy = JSON.parse(JSON.stringify(document)) as JsketcherSketch;
  copy.metadata = {
    ...(isRecord(copy.metadata) ? copy.metadata : {}),
    mclPlane: plane,
  };
  return JSON.stringify(copy, null, 2);
}

function startEndAngles(
  center: { x: number; y: number },
  start: { x: number; y: number },
  end: { x: number; y: number },
  rx: number,
  ry: number,
  rotation: number,
): { startAngle: number; endAngle: number } | null {
  if (rx <= 0 || ry <= 0) return null;
  const angleOf = (point: { x: number; y: number }): number => {
    const dx = point.x - center.x;
    const dy = point.y - center.y;
    const cos = Math.cos(rotation);
    const sin = Math.sin(rotation);
    const localX = dx * cos + dy * sin;
    const localY = -dx * sin + dy * cos;
    return Math.atan2(localY / ry, localX / rx);
  };
  const startAngle = angleOf(start);
  let endAngle = angleOf(end);
  while (endAngle <= startAngle) endAngle += Math.PI * 2;
  if (endAngle - startAngle > Math.PI * 2) endAngle = startAngle + Math.PI * 2;
  return { startAngle, endAngle };
}

/**
 * Convert JSketcher curves to the primitive list used by
 * `CadKernel.buildSketchShape`. Dimensions, labels, constraints and stages are
 * editor data and intentionally do not become geometry.
 */
export function jsketcherToSketchDocument(
  document: JsketcherSketch,
  plane: SketchPlane = jsketcherPlane(document),
): SketchDocument {
  const primitives: SketchPrimitive[] = [];
  const used = new Set<string>();
  const push = (primitive: Record<string, unknown>): void => {
    primitives.push(primitive as unknown as SketchPrimitive);
  };
  const uniqueId = (base: string, suffix: string): string => {
    let id = `${base}:${suffix}`;
    let index = 1;
    while (used.has(id)) {
      index += 1;
      id = `${base}:${suffix}${index}`;
    }
    used.add(id);
    return id;
  };
  const addPoint = (base: string, point: { x: number; y: number }): string => {
    const id = uniqueId(base, 'P');
    push({ type: 'point', id, x: point.x, y: point.y });
    return id;
  };
  const construction = (object: JsketcherObject): { construction?: boolean } =>
    object.role === 'construction' ? { construction: true } : {};

  let drawable = 0;
  for (const object of document.objects) {
    const data = object.data ?? {};
    try {
      if (object.type === 'Point') {
        const point = readPoint(data);
        if (!point) continue;
        addPoint(object.id, point);
        drawable += 1;
      } else if (object.type === 'Segment') {
        const a = readPoint(data.a);
        const b = readPoint(data.b);
        if (!a || !b) continue;
        if (Math.hypot(b.x - a.x, b.y - a.y) < 1e-9) continue;
        const aId = addPoint(object.id, a);
        const bId = addPoint(object.id, b);
        push({
          type: 'line',
          id: `${object.id}:L`,
          p1_id: aId,
          p2_id: bId,
          ...construction(object),
        });
        drawable += 1;
      } else if (object.type === 'Circle') {
        const center = readPoint(data.c);
        const radius = data.r;
        if (!center || !finite(radius) || Math.abs(radius) < 1e-9) continue;
        const centerId = addPoint(object.id, center);
        push({
          type: 'circle',
          id: `${object.id}:C`,
          c_id: centerId,
          radius: Math.abs(radius),
          ...construction(object),
        });
        drawable += 1;
      } else if (object.type === 'Arc') {
        const a = readPoint(data.a);
        const b = readPoint(data.b);
        const center = readPoint(data.c);
        if (!a || !b || !center) continue;
        const radius = Math.hypot(a.x - center.x, a.y - center.y);
        if (radius < 1e-9) continue;
        const startAngle = Math.atan2(a.y - center.y, a.x - center.x);
        let endAngle = Math.atan2(b.y - center.y, b.x - center.x);
        while (endAngle <= startAngle) endAngle += Math.PI * 2;
        const centerId = addPoint(object.id, center);
        push({
          type: 'arc',
          id: `${object.id}:A`,
          c_id: centerId,
          radius,
          start_angle: startAngle,
          end_angle: endAngle,
          ...construction(object),
        });
        drawable += 1;
      } else if (object.type === 'Ellipse') {
        const center = readPoint(data.c);
        const rx = data.rx;
        const ry = data.ry;
        const rotation = finite(data.rot) ? data.rot : 0;
        if (!center || !finite(rx) || !finite(ry) || rx <= 0 || ry <= 0) continue;
        const centerId = addPoint(object.id, center);
        push({
          type: 'ellipse',
          id: `${object.id}:E`,
          center_id: centerId,
          rx,
          ry,
          rotation,
          ...construction(object),
        });
        drawable += 1;
      } else if (object.type === 'EllipticalArc') {
        const center = readPoint(data.c);
        const a = readPoint(data.a);
        const b = readPoint(data.b);
        const rx = data.rx;
        const ry = data.ry;
        const rotation = finite(data.rot) ? data.rot : 0;
        if (
          !center ||
          !a ||
          !b ||
          !finite(rx) ||
          !finite(ry) ||
          rx <= 0 ||
          ry <= 0
        ) {
          continue;
        }
        const angles = startEndAngles(center, a, b, rx, ry, rotation);
        if (!angles) continue;
        const centerId = addPoint(object.id, center);
        push({
          type: 'elliptical_arc',
          id: `${object.id}:EA`,
          center_id: centerId,
          rx,
          ry,
          rotation,
          start_angle: angles.startAngle,
          end_angle: angles.endAngle,
          ...construction(object),
        });
        drawable += 1;
      } else if (object.type === 'BezierCurve') {
        const points = ['cp1', 'cp2', 'cp3', 'cp4']
          .map((key) => readPoint(data[key]))
          .filter((point): point is { x: number; y: number } => Boolean(point));
        if (points.length !== 4) continue;
        push({
          type: 'bezier',
          id: `${object.id}:B`,
          points,
          ...construction(object),
        });
        drawable += 1;
      }
    } catch {
      // A single malformed curve must not hide the rest of the sketch.
    }
  }
  if (drawable === 0) {
    throw new JsketcherError(
      'geometry',
      'The JSketcher sketch contains no drawable geometry',
    );
  }
  return {
    type: 'sketch',
    version: 1,
    plane,
    primitives,
  };
}

/** Number of drawable curves (used by tests and status text). */
export function jsketcherCurveCount(document: JsketcherSketch): number {
  return document.objects.filter((object) =>
    [
      'Point',
      'Segment',
      'Circle',
      'Arc',
      'Ellipse',
      'EllipticalArc',
      'BezierCurve',
    ].includes(object.type),
  ).length;
}
/**
 * Build the PM FeatureCollection for a JsketcherScript operator.
 *
 * Mirrors `buildPlanegcsOperatorDocument()`: one operator root feature whose
 * `geometry.parameters.script` is the complete native JSketcher document
 * (including its `metadata.mclPlane`) stored as a JSON object (the service
 * also accepts a JSON string), plus the same wire/edge tolerance defaults
 * used by the Planegcs operator.
 */
export function buildJsketcherOperatorDocument(
  name: string,
  document: JsketcherSketch,
): string {
  // `parameters.script` accepts both a JSON object and a JSON string; store the
  // object form so the operator document stays readable.
  const script = JSON.parse(
    serializeJsketcherDocument(document, jsketcherPlane(document)),
  ) as JsketcherSketch;
  return JSON.stringify(
    {
      type: 'FeatureCollection',
      name,
      features: [
        {
          type: 'Feature',
          geometry: {
            creator_type: 'JsketcherScript',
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
