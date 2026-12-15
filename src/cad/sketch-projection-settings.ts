/**
 * Persisted choice for sketch model projection.
 *
 * `true` (default) uses the accurate SMLib hidden-line outline worker; `false`
 * keeps the fast BodyMesh edge/vertex projection.
 */
export const SKETCH_HIGH_PRECISION_PROJECTION_KEY = 'mcl_web_sketch_high_precision_projection';
export const DEFAULT_SKETCH_HIGH_PRECISION_PROJECTION = true;

export function getSketchHighPrecisionProjection(): boolean {
  try {
    const raw = localStorage.getItem(SKETCH_HIGH_PRECISION_PROJECTION_KEY);
    if (raw === null) return DEFAULT_SKETCH_HIGH_PRECISION_PROJECTION;
    return raw !== '0' && raw !== 'false';
  } catch {
    return DEFAULT_SKETCH_HIGH_PRECISION_PROJECTION;
  }
}

export function setSketchHighPrecisionProjection(enabled: boolean): void {
  try {
    localStorage.setItem(
      SKETCH_HIGH_PRECISION_PROJECTION_KEY,
      enabled ? '1' : '0',
    );
  } catch {
    // Storage may be unavailable in private contexts.
  }
}