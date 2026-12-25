/**
 * VTK scalar/vector colour mapping configuration for reference models.
 *
 * The configuration is independent from rendering: the visualization panel
 * edits it, it is stored in a vtk-model node script, exported/imported as JSON
 * and consumed by `vtk-model.ts` when assigning vertex/triangle colours.
 */

export type VtkDataAssociation = 'point' | 'cell';
export type VtkComponentSelection = number | 'magnitude';

export interface VtkColorStop {
  position: number;
  color: string;
}

export interface VtkVisualizationConfig {
  version: 1;
  datasetIndex: number;
  association: VtkDataAssociation;
  array: string;
  component: VtkComponentSelection;
  autoRange: boolean;
  min: number;
  max: number;
  invert: boolean;
  palette: string;
  colorStops: VtkColorStop[];
}

export interface VtkRange {
  min: number;
  max: number;
}

export interface VtkDataArraySummary {
  name: string;
  components: number;
  componentRanges: VtkRange[];
  magnitude: VtkRange;
}

export class VtkVisualizationConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VtkVisualizationConfigError';
  }
}

export const VTK_COLOR_PALETTES: ReadonlyArray<{
  id: string;
  stops: readonly VtkColorStop[];
}> = [
  {
    id: 'viridis',
    stops: [
      { position: 0, color: '#440154' },
      { position: 0.25, color: '#3b528b' },
      { position: 0.5, color: '#21918c' },
      { position: 0.75, color: '#5ec962' },
      { position: 1, color: '#fde725' },
    ],
  },
  {
    id: 'plasma',
    stops: [
      { position: 0, color: '#0d0887' },
      { position: 0.2, color: '#6a00a8' },
      { position: 0.4, color: '#b12a90' },
      { position: 0.6, color: '#e16462' },
      { position: 0.8, color: '#fca636' },
      { position: 1, color: '#f0f921' },
    ],
  },
  {
    id: 'inferno',
    stops: [
      { position: 0, color: '#000004' },
      { position: 0.2, color: '#420a68' },
      { position: 0.4, color: '#932667' },
      { position: 0.6, color: '#dd513a' },
      { position: 0.8, color: '#fca50a' },
      { position: 1, color: '#fcffa4' },
    ],
  },
  {
    id: 'turbo',
    stops: [
      { position: 0, color: '#30123b' },
      { position: 0.14, color: '#4145ab' },
      { position: 0.29, color: '#4675ed' },
      { position: 0.43, color: '#39a2fc' },
      { position: 0.57, color: '#1bcfd4' },
      { position: 0.71, color: '#61fc6c' },
      { position: 0.86, color: '#d1e834' },
      { position: 1, color: '#7a0402' },
    ],
  },
  {
    id: 'jet',
    stops: [
      { position: 0, color: '#00007f' },
      { position: 0.125, color: '#0000ff' },
      { position: 0.375, color: '#00ffff' },
      { position: 0.5, color: '#7fff7f' },
      { position: 0.625, color: '#ffff00' },
      { position: 0.875, color: '#ff0000' },
      { position: 1, color: '#7f0000' },
    ],
  },
  {
    id: 'coolwarm',
    stops: [
      { position: 0, color: '#3b4cc0' },
      { position: 0.5, color: '#f7f7f7' },
      { position: 1, color: '#b40426' },
    ],
  },
  {
    id: 'grayscale',
    stops: [
      { position: 0, color: '#000000' },
      { position: 1, color: '#ffffff' },
    ],
  },
];

export function vtkPaletteStops(id: string): VtkColorStop[] {
  const palette = VTK_COLOR_PALETTES.find((entry) => entry.id === id);
  const source = palette?.stops ?? VTK_COLOR_PALETTES[0].stops;
  return source.map((stop) => ({ ...stop }));
}

function normalizeHexColor(value: string): string {
  const text = value.trim();
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(text);
  if (short) {
    return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`.toLowerCase();
  }
  if (/^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(text)) {
    return text.slice(0, 7).toLowerCase();
  }
  throw new VtkVisualizationConfigError(`Invalid colour "${value}" in colorStops.`);
}

function parseColorStops(value: unknown): VtkColorStop[] {
  if (!Array.isArray(value) || value.length < 2) {
    throw new VtkVisualizationConfigError(
      'colorStops must be an array with at least two stops.',
    );
  }
  const stops: VtkColorStop[] = [];
  for (const [index, raw] of value.entries()) {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw new VtkVisualizationConfigError(`colorStops[${index}] is not an object.`);
    }
    const record = raw as Record<string, unknown>;
    const position = Number(record.position);
    if (!Number.isFinite(position) || position < 0 || position > 1) {
      throw new VtkVisualizationConfigError(
        `colorStops[${index}].position must be between 0 and 1.`,
      );
    }
    if (typeof record.color !== 'string' || !record.color.trim()) {
      throw new VtkVisualizationConfigError(
        `colorStops[${index}].color must be a hex colour.`,
      );
    }
    stops.push({
      position,
      color: normalizeHexColor(record.color),
    });
  }
  stops.sort((a, b) => a.position - b.position);
  if (stops[0].position === stops[stops.length - 1].position) {
    throw new VtkVisualizationConfigError(
      'colorStops must cover more than one position value.',
    );
  }
  return stops;
}

/** Parse and validate a downloaded/uploaded VTK visualization config. */
export function parseVtkVisualizationConfig(value: unknown): VtkVisualizationConfig {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new VtkVisualizationConfigError('The visualization config must be a JSON object.');
  }
  const record = value as Record<string, unknown>;
  if (record.version !== undefined && record.version !== 1) {
    throw new VtkVisualizationConfigError(
      `Unsupported visualization config version: ${String(record.version)}.`,
    );
  }
  let datasetIndex = 0;
  if (record.datasetIndex !== undefined) {
    if (
      typeof record.datasetIndex !== 'number' ||
      !Number.isInteger(record.datasetIndex) ||
      record.datasetIndex < 0
    ) {
      throw new VtkVisualizationConfigError('datasetIndex must be a non-negative integer.');
    }
    datasetIndex = record.datasetIndex;
  }
  if (record.association !== 'point' && record.association !== 'cell') {
    throw new VtkVisualizationConfigError('association must be "point" or "cell".');
  }
  const association = record.association;
  if (typeof record.array !== 'string' || !record.array.trim()) {
    throw new VtkVisualizationConfigError('array must be a non-empty string.');
  }
  const array = record.array.trim();
  let component: VtkComponentSelection = 0;
  if (record.component !== undefined) {
    if (record.component === 'magnitude') {
      component = 'magnitude';
    } else if (
      typeof record.component === 'number' &&
      Number.isInteger(record.component) &&
      record.component >= 0
    ) {
      component = record.component;
    } else {
      throw new VtkVisualizationConfigError(
        'component must be a non-negative integer or "magnitude".',
      );
    }
  }
  let autoRange = true;
  if (record.autoRange !== undefined) {
    if (typeof record.autoRange !== 'boolean') {
      throw new VtkVisualizationConfigError('autoRange must be a boolean.');
    }
    autoRange = record.autoRange;
  }
  let min = 0;
  let max = 1;
  if (record.min !== undefined) {
    if (typeof record.min !== 'number' || !Number.isFinite(record.min)) {
      throw new VtkVisualizationConfigError('min must be a finite number.');
    }
    min = record.min;
  }
  if (record.max !== undefined) {
    if (typeof record.max !== 'number' || !Number.isFinite(record.max)) {
      throw new VtkVisualizationConfigError('max must be a finite number.');
    }
    max = record.max;
  }
  if (!autoRange && !(max > min)) {
    throw new VtkVisualizationConfigError(
      'Manual colour range requires max to be greater than min.',
    );
  }
  if (record.invert !== undefined && typeof record.invert !== 'boolean') {
    throw new VtkVisualizationConfigError('invert must be a boolean.');
  }
  const palette =
    typeof record.palette === 'string' && record.palette.trim()
      ? record.palette.trim()
      : record.colorStops !== undefined
        ? 'custom'
        : 'viridis';
  const colorStops =
    record.colorStops !== undefined
      ? parseColorStops(record.colorStops)
      : VTK_COLOR_PALETTES.some((entry) => entry.id === palette)
        ? vtkPaletteStops(palette)
        : (() => {
            throw new VtkVisualizationConfigError(
              `Unknown palette "${palette}" and no colorStops were provided.`,
            );
          })();
  return {
    version: 1,
    datasetIndex,
    association,
    array,
    component,
    autoRange,
    min,
    max,
    invert: record.invert === true,
    palette,
    colorStops,
  };
}

export function parseVtkVisualizationConfigJson(source: string): VtkVisualizationConfig {
  let parsed: unknown;
  try {
    parsed = JSON.parse(source) as unknown;
  } catch (error) {
    throw new VtkVisualizationConfigError(
      `Invalid JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return parseVtkVisualizationConfig(parsed);
}

export function serializeVtkVisualizationConfig(config: VtkVisualizationConfig): string {
  return JSON.stringify(config, null, 2);
}

export function cloneVtkVisualizationConfig(
  config: VtkVisualizationConfig,
): VtkVisualizationConfig {
  return {
    ...config,
    colorStops: config.colorStops.map((stop) => ({ ...stop })),
  };
}

export function vtkArrayValue(
  values: ArrayLike<number>,
  tupleIndex: number,
  components: number,
  component: VtkComponentSelection,
): number {
  if (component === 'magnitude') {
    let sum = 0;
    for (let index = 0; index < components; index += 1) {
      const value = values[tupleIndex * components + index] ?? 0;
      sum += value * value;
    }
    return Math.sqrt(sum);
  }
  const componentIndex = Math.min(Math.max(component, 0), components - 1);
  return values[tupleIndex * components + componentIndex] ?? 0;
}

/** Compute per-component and magnitude ranges for one numeric array. */
export function summarizeVtkArray(array: {
  name: string;
  components: number;
  values: ArrayLike<number>;
}): VtkDataArraySummary {
  const components = Math.max(1, Math.floor(array.components));
  const ranges: VtkRange[] = Array.from({ length: components }, () => ({
    min: Infinity,
    max: -Infinity,
  }));
  const magnitude: VtkRange = { min: Infinity, max: -Infinity };
  const tupleCount = Math.floor(array.values.length / components);
  for (let tuple = 0; tuple < tupleCount; tuple += 1) {
    let sumSquares = 0;
    for (let component = 0; component < components; component += 1) {
      const value = array.values[tuple * components + component];
      if (!Number.isFinite(value)) continue;
      if (value < ranges[component].min) ranges[component].min = value;
      if (value > ranges[component].max) ranges[component].max = value;
      sumSquares += value * value;
    }
    const magnitudeValue = Math.sqrt(sumSquares);
    if (!Number.isFinite(magnitudeValue)) continue;
    if (magnitudeValue < magnitude.min) magnitude.min = magnitudeValue;
    if (magnitudeValue > magnitude.max) magnitude.max = magnitudeValue;
  }
  for (const range of ranges) {
    if (!Number.isFinite(range.min) || !Number.isFinite(range.max)) {
      range.min = 0;
      range.max = 0;
    }
  }
  if (!Number.isFinite(magnitude.min) || !Number.isFinite(magnitude.max)) {
    magnitude.min = 0;
    magnitude.max = 0;
  }
  return {
    name: array.name,
    components,
    componentRanges: ranges,
    magnitude,
  };
}

export function vtkSummaryRange(
  summary: VtkDataArraySummary,
  component: VtkComponentSelection,
): VtkRange {
  if (component === 'magnitude') return { ...summary.magnitude };
  const index = Math.min(Math.max(component, 0), summary.components - 1);
  return { ...summary.componentRanges[index] };
}

/** Resolve the effective [min, max] range for a configuration. */
export function resolveVtkColorRange(
  summary: VtkDataArraySummary,
  config: VtkVisualizationConfig,
): VtkRange {
  if (!config.autoRange) return { min: config.min, max: config.max };
  return vtkSummaryRange(summary, config.component);
}

function hexToRgb(hex: string): [number, number, number] {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!match) return [0.66, 0.71, 0.77];
  return [
    parseInt(match[1], 16) / 255,
    parseInt(match[2], 16) / 255,
    parseInt(match[3], 16) / 255,
  ];
}

export function sampleVtkColorStops(
  stops: readonly VtkColorStop[],
  t: number,
): [number, number, number] {
  if (stops.length === 0) return [0.66, 0.71, 0.77];
  const value = Math.min(1, Math.max(0, Number.isFinite(t) ? t : 0));
  if (value <= stops[0].position) return hexToRgb(stops[0].color);
  const last = stops[stops.length - 1];
  if (value >= last.position) return hexToRgb(last.color);
  for (let index = 0; index < stops.length - 1; index += 1) {
    const left = stops[index];
    const right = stops[index + 1];
    if (value < left.position || value > right.position) continue;
    const span = right.position - left.position;
    const local = span <= 1e-12 ? 0 : (value - left.position) / span;
    const a = hexToRgb(left.color);
    const b = hexToRgb(right.color);
    return [
      a[0] + (b[0] - a[0]) * local,
      a[1] + (b[1] - a[1]) * local,
      a[2] + (b[2] - a[2]) * local,
    ];
  }
  return hexToRgb(last.color);
}

export function vtkColorForValue(
  value: number,
  range: VtkRange,
  stops: readonly VtkColorStop[],
  invert: boolean,
): [number, number, number] {
  const span = range.max - range.min;
  let t = span <= 1e-12 ? 0.5 : (value - range.min) / span;
  t = Math.min(1, Math.max(0, t));
  if (invert) t = 1 - t;
  return sampleVtkColorStops(stops, t);
}