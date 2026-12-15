/**
 * Background SMLib projection onto a sketch plane.
 *
 * The main thread exports the visible model bodies as BREP, then this worker
 * imports them with SMLib and calls `Part.outline(plane, { hidden: true })` —
 * the same hidden-line projection used by engineering drawings — before
 * sampling the visible and hidden curves into plane-local polylines.
 */
export interface SketchProjectionPlanePayload {
  origin: [number, number, number];
  normal: [number, number, number];
  xAxis: [number, number, number];
  yAxis: [number, number, number];
}

export interface SketchProjectionWorkerRequest {
  id: number;
  data: ArrayBuffer;
  plane: SketchProjectionPlanePayload;
  maxSegments: number;
}

export interface SketchProjectionWorkerLine {
  points: Float32Array;
  hidden: boolean;
}

export interface SketchProjectionWorkerPoint {
  x: number;
  y: number;
}

export interface SketchProjectionWorkerSuccess {
  id: number;
  ok: true;
  lines: SketchProjectionWorkerLine[];
  points: SketchProjectionWorkerPoint[];
  truncated: boolean;
}

export interface SketchProjectionWorkerFailure {
  id: number;
  ok: false;
  error: string;
  stage: 'load' | 'import' | 'project';
}

type SmlibModule = typeof import('@classcad/smlibwasm');

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<SketchProjectionWorkerRequest>) => void) | null;
  postMessage: (
    message: SketchProjectionWorkerSuccess | SketchProjectionWorkerFailure,
    transfer?: Transferable[],
  ) => void;
};

let smlibPromise: Promise<SmlibModule> | null = null;
let queue: Promise<void> = Promise.resolve();

function loadSmlib(): Promise<SmlibModule> {
  smlibPromise ??= import('@classcad/smlibwasm');
  return smlibPromise;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function readVector(value: any): { x: number; y: number; z: number } {
  return {
    x: Number(value?.x ?? 0),
    y: Number(value?.y ?? 0),
    z: Number(value?.z ?? 0),
  };
}

function toPlaneLocal(
  plane: SketchProjectionPlanePayload,
  point: { x: number; y: number; z: number },
): { x: number; y: number } {
  const dx = point.x - plane.origin[0];
  const dy = point.y - plane.origin[1];
  const dz = point.z - plane.origin[2];
  return {
    x: dx * plane.xAxis[0] + dy * plane.xAxis[1] + dz * plane.xAxis[2],
    y: dx * plane.yAxis[0] + dy * plane.yAxis[1] + dz * plane.yAxis[2],
  };
}

function collectOutlineLists(
  shape: any,
  plane: any,
): { visible: any[]; hidden: any[] } {
  if (typeof shape?.outline === 'function') {
    const result = shape.outline(plane, { hidden: true, tangentEdges: false });
    const [visible, hidden] = Array.isArray(result) ? result : [result, []];
    return {
      visible: [...(visible ?? [])],
      hidden: [...(hidden ?? [])],
    };
  }
  if (shape && typeof shape[Symbol.iterator] === 'function' && typeof shape !== 'string') {
    const visible: any[] = [];
    const hidden: any[] = [];
    for (const item of shape) {
      const part = collectOutlineLists(item, plane);
      visible.push(...part.visible);
      hidden.push(...part.hidden);
    }
    return { visible, hidden };
  }
  throw new Error('The imported shape does not support outline projection');
}

function segmentCountFor(edge: any, maxDimension: number): number {
  const type = String(edge?.geomType ?? '');
  if (type === 'line') return 1;
  if (type === 'circle') {
    try {
      const radius = Number(edge.radius);
      const length = Number(edge.length);
      if (Number.isFinite(radius) && radius > 1e-9 && Number.isFinite(length)) {
        return clamp(Math.ceil(Math.abs(length / radius) / (Math.PI / 36)), 8, 192);
      }
    } catch {
      // Fall through to the generic sampling below.
    }
  }
  const length = Number(edge?.length);
  const step = Math.max(maxDimension > 0 ? maxDimension * 0.008 : 1, 0.05);
  const segments = Number.isFinite(length) && length > 0 ? Math.ceil(length / step) : 32;
  return clamp(segments, 12, 160);
}

function sampleLine(
  edge: any,
  plane: SketchProjectionPlanePayload,
  maxDimension: number,
): { points: Float32Array; start: { x: number; y: number }; end: { x: number; y: number } } | null {
  const segments = segmentCountFor(edge, maxDimension);
  const points = new Float32Array((segments + 1) * 2);
  for (let index = 0; index <= segments; index += 1) {
    const t = segments === 0 ? 0 : index / segments;
    const local = toPlaneLocal(plane, readVector(edge.pointAt(t)));
    points[index * 2] = local.x;
    points[index * 2 + 1] = local.y;
  }
  const start = toPlaneLocal(plane, readVector(edge.start));
  const end = toPlaneLocal(plane, readVector(edge.end));
  return { points, start, end };
}

function disposeEdges(edges: readonly any[]): void {
  for (const edge of edges) {
    try {
      edge?.dispose?.();
    } catch {
      // Best-effort disposal.
    }
  }
}

async function handle(request: SketchProjectionWorkerRequest): Promise<void> {
  let stage: 'load' | 'import' | 'project' = 'load';
  let imported: any = null;
  let visibleEdges: any[] = [];
  let hiddenEdges: any[] = [];
  try {
    const smlib = await loadSmlib();
    stage = 'import';
    const bytes = new Uint8Array(request.data);
    imported = smlib.fromBrep(bytes);
    stage = 'project';
    const plane = new smlib.Plane(
      request.plane.origin,
      request.plane.xAxis,
      request.plane.normal,
    );
    const lists = collectOutlineLists(imported, plane);
    visibleEdges = lists.visible;
    hiddenEdges = lists.hidden;

    let maxDimension = 0;
    try {
      const bbox = imported?.bbox?.();
      maxDimension = Number(bbox?.diagonal ?? 0) || 0;
    } catch {
      maxDimension = 0;
    }
    if (!(maxDimension > 0)) {
      for (const edge of [...visibleEdges, ...hiddenEdges]) {
        try {
          maxDimension = Math.max(maxDimension, Number(edge.length) || 0);
        } catch {
          // Ignore individual edge measurement failures.
        }
      }
    }

    const lines: SketchProjectionWorkerLine[] = [];
    const points: SketchProjectionWorkerPoint[] = [];
    const pointKeys = new Set<string>();
    const addPoint = (point: { x: number; y: number }): void => {
      const key = `${Math.round(point.x * 1e6)}:${Math.round(point.y * 1e6)}`;
      if (pointKeys.has(key)) return;
      pointKeys.add(key);
      points.push({ x: point.x, y: point.y });
    };

    let segments = 0;
    let truncated = false;
    const consume = (edges: readonly any[], hidden: boolean): void => {
      for (const edge of edges) {
        if (truncated) return;
        const segmentCount = segmentCountFor(edge, maxDimension);
        if (segments > 0 && segments + segmentCount > request.maxSegments) {
          truncated = true;
          return;
        }
        try {
          const sampled = sampleLine(edge, request.plane, maxDimension);
          if (!sampled) continue;
          lines.push({ points: sampled.points, hidden });
          segments += segmentCount;
          addPoint(sampled.start);
          addPoint(sampled.end);
        } catch {
          // Skip a curve that cannot be sampled rather than failing the whole
          // projection.
        }
      }
    };
    // Visible lines first so a segment budget keeps the most useful contour.
    consume(visibleEdges, false);
    consume(hiddenEdges, true);

    const transfer = lines.map((line) => line.points.buffer);
    scope.postMessage(
      { id: request.id, ok: true, lines, points, truncated },
      transfer,
    );
  } catch (error) {
    scope.postMessage({
      id: request.id,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
      stage,
    });
  } finally {
    disposeEdges(visibleEdges);
    disposeEdges(hiddenEdges);
    try {
      imported?.dispose?.();
    } catch {
      // Best-effort disposal.
    }
  }
}

scope.onmessage = (event) => {
  const request = event.data;
  queue = queue.then(() => handle(request));
};