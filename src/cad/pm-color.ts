/**
 * PM primitive colours and the user's PM colour logic.
 *
 * `/api/v1/pm/evaluate` primitives may carry `color: [r, g, b]` with each
 * component in 0..1. A PM node can return differently coloured primitives,
 * so the display can either use one node-wide colour (`node`) or each
 * primitive's service colour (`primitive`); per-primitive overrides from the
 * primitive list always win over both.
 */
export type PmRgbColor = [number, number, number];

export type PmColorMode = 'node' | 'primitive';

const STORAGE_KEY = 'mcl_web_pm_color_mode';

/** Accept `[r, g, b]` (extra components such as alpha are ignored). */
export function normalizePmColor(value: unknown): PmRgbColor | null {
  if (!Array.isArray(value) || value.length < 3) return null;
  const rgb: number[] = [];
  for (let index = 0; index < 3; index += 1) {
    const component = value[index];
    if (typeof component !== 'number' || !Number.isFinite(component)) return null;
    rgb.push(Math.min(1, Math.max(0, component)));
  }
  return [rgb[0], rgb[1], rgb[2]];
}

/** Convert a 0..1 RGB triple into the `#rrggbb` form used by colour inputs. */
export function pmRgbToHex(color: PmRgbColor): string {
  return `#${color
    .map((component) =>
      Math.round(Math.min(1, Math.max(0, component)) * 255)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;
}

export function getPmColorMode(): PmColorMode {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'primitive' ? 'primitive' : 'node';
  } catch {
    return 'node';
  }
}

export function setPmColorMode(mode: PmColorMode): void {
  try {
    localStorage.setItem(STORAGE_KEY, mode);
  } catch {
    // Storage may be unavailable in private contexts.
  }
}