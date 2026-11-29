/**
 * Small 2D intersection helpers for sketch trimming and extension.
 *
 * Everything works in sketch-plane coordinates. Parameters are expressed along
 * the source line (`0..1`) or as an angle around the source circle, so callers
 * can reason about the clicked interval without re-deriving geometry.
 */

export interface Point2 {
  x: number;
  y: number;
}

export interface LineIntersection {
  point: Point2;
  /** Parameter along the first line. */
  t: number;
  /** Parameter along the second line. */
  u: number;
}

const EPS = 1e-9;

const within = (value: number, min: number, max: number): boolean =>
  value >= min - 1e-7 && value <= max + 1e-7;

/** Intersect two lines/segments. Set `infiniteA`/`infiniteB` to ignore bounds. */
export function lineLineIntersection(
  a1: Point2,
  a2: Point2,
  b1: Point2,
  b2: Point2,
  options: { infiniteA?: boolean; infiniteB?: boolean } = {},
): LineIntersection | null {
  const dx1 = a2.x - a1.x;
  const dy1 = a2.y - a1.y;
  const dx2 = b2.x - b1.x;
  const dy2 = b2.y - b1.y;
  const denominator = dx1 * dy2 - dy1 * dx2;
  if (Math.abs(denominator) < EPS) return null;
  const ox = b1.x - a1.x;
  const oy = b1.y - a1.y;
  const t = (ox * dy2 - oy * dx2) / denominator;
  const u = (ox * dy1 - oy * dx1) / denominator;
  if (!options.infiniteA && !within(t, 0, 1)) return null;
  if (!options.infiniteB && !within(u, 0, 1)) return null;
  return {
    point: { x: a1.x + dx1 * t, y: a1.y + dy1 * t },
    t,
    u,
  };
}

/** Intersect a line/segment with a circle. Returns parameters along the line. */
export function lineCircleIntersections(
  a1: Point2,
  a2: Point2,
  center: Point2,
  radius: number,
  options: { infinite?: boolean } = {},
): Array<{ point: Point2; t: number }> {
  if (radius < EPS) return [];
  const dx = a2.x - a1.x;
  const dy = a2.y - a1.y;
  const fx = a1.x - center.x;
  const fy = a1.y - center.y;
  const A = dx * dx + dy * dy;
  if (A < EPS) return [];
  const B = 2 * (fx * dx + fy * dy);
  const C = fx * fx + fy * fy - radius * radius;
  const discriminant = B * B - 4 * A * C;
  // A tangent contact can land a hair on the negative side after floating
  // point transforms. Use a scale-aware tolerance so the tangent point is not
  // lost (which would make trim delete the whole circle/line).
  const tolerance = 1e-9 * Math.max(1, Math.abs(B * B), Math.abs(4 * A * C));
  if (discriminant < -tolerance) return [];
  const root = Math.sqrt(Math.max(0, discriminant));
  const results: Array<{ point: Point2; t: number }> = [];
  for (const t of [(-B - root) / (2 * A), (-B + root) / (2 * A)]) {
    if (!options.infinite && !within(t, 0, 1)) continue;
    results.push({
      point: { x: a1.x + dx * t, y: a1.y + dy * t },
      t,
    });
  }
  return dedupeByPoint(results);
}

/** Intersect two circles. */
export function circleCircleIntersections(
  c1: Point2,
  r1: number,
  c2: Point2,
  r2: number,
): Point2[] {
  const dx = c2.x - c1.x;
  const dy = c2.y - c1.y;
  const distance = Math.hypot(dx, dy);
  if (distance < EPS) return [];
  const tolerance = 1e-7 * Math.max(1, r1, r2, distance);
  if (distance > r1 + r2 + tolerance) return [];
  if (distance < Math.abs(r1 - r2) - tolerance) return [];
  const a = (r1 * r1 - r2 * r2 + distance * distance) / (2 * distance);
  const hSq = r1 * r1 - a * a;
  const h = Math.sqrt(Math.max(0, hSq));
  const mx = c1.x + (a * dx) / distance;
  const my = c1.y + (a * dy) / distance;
  if (h < 1e-7) return [{ x: mx, y: my }];
  const rx = (-dy * h) / distance;
  const ry = (dx * h) / distance;
  return dedupeByPoint([
    { point: { x: mx + rx, y: my + ry }, t: 0 },
    { point: { x: mx - rx, y: my - ry }, t: 0 },
  ]).map((entry) => entry.point);
}

function dedupeByPoint<T extends { point: Point2 }>(items: T[]): T[] {
  const result: T[] = [];
  for (const item of items) {
    if (
      !result.some(
        (candidate) =>
          Math.hypot(candidate.point.x - item.point.x, candidate.point.y - item.point.y) <
          1e-7,
      )
    ) {
      result.push(item);
    }
  }
  return result;
}

/** Normalize an angle to [0, 2π). */
export function normalizeAngle(angle: number): number {
  const turn = Math.PI * 2;
  let value = angle % turn;
  if (value < 0) value += turn;
  return value;
}

/** True when `angle` lies on the CCW arc from `start` to `end`. */
export function angleInArc(angle: number, start: number, end: number): boolean {
  const a = normalizeAngle(angle);
  const s = normalizeAngle(start);
  const e = normalizeAngle(end);
  if (s <= e) return a >= s - 1e-7 && a <= e + 1e-7;
  return a >= s - 1e-7 || a <= e + 1e-7;
}

/** CCW span from start to end in [0, 2π). */
export function arcSpan(start: number, end: number): number {
  const span = normalizeAngle(end - start);
  return span < 1e-7 ? Math.PI * 2 : span;
}