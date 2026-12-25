/**
 * VTK reference-model files rendered through three.js.
 *
 * The self-contained script stores one ASCII VTK XML file (and optionally the
 * external datasets referenced by a VTM multiblock file) as base64. Parsing
 * reuses the VTK XML dataset parser shared with the VTK result viewer
 * (`vtk-dataset.ts`, the browser-side counterpart to the VTK.wasm bundle,
 * which ships without XML IO readers) and converts the parsed geometry into
 * plain three.js BufferGeometry meshes/lines/points inside a display-only
 * ThreeReferenceScene.
 */
import * as THREE from 'three';
import { base64ToBytes, bytesToBase64 } from './base64';
import {
  parseVtkDataset,
  VtkDataError,
  type VtkDomainType,
  type VtkPointArray,
  type VtkPolyGeometry,
} from './vtk-dataset';
import {
  cloneVtkVisualizationConfig,
  parseVtkVisualizationConfig,
  resolveVtkColorRange,
  summarizeVtkArray,
  vtkArrayValue,
  vtkColorForValue,
  type VtkDataArraySummary,
  type VtkDataAssociation,
  type VtkVisualizationConfig,
} from './vtk-coloring';
import {
  createThreeReferenceSceneFromObject,
  type ThreeReferenceScene,
} from '../viewer/three-reference-scene';

export const VTK_MODEL_SCRIPT_TYPE = 'vtk-model';
export const VTK_MODEL_SCRIPT_VERSION = 1;

export const VTK_MODEL_FORMATS = ['vtp', 'vtu', 'vts', 'vti', 'vtr', 'vtm'] as const;
export type VtkModelFormat = (typeof VTK_MODEL_FORMATS)[number];
export type VtkDatasetFormat = Exclude<VtkModelFormat, 'vtm'>;
/** Surface-only applies an ExtractSurface-style boundary filter; volume keeps every cell face. */
export type VtkMeshMode = 'surface' | 'volume';

export const VTK_MODEL_FILE_ACCEPT = '.vtp,.vtu,.vts,.vti,.vtr,.vtm';

const FORMAT_DOMAIN: Record<VtkDatasetFormat, VtkDomainType> = {
  vtp: 'Poly_Data',
  vtu: 'Unstructured_Grid',
  vts: 'Structured_Grid',
  vti: 'Image_Data',
  vtr: 'Rectilinear_Grid',
};

const CONTAINER_FORMAT: Record<string, VtkDatasetFormat> = {
  PolyData: 'vtp',
  UnstructuredGrid: 'vtu',
  StructuredGrid: 'vts',
  ImageData: 'vti',
  RectilinearGrid: 'vtr',
};

const DECLARED_TYPE_FORMAT: Record<string, VtkModelFormat> = {
  PolyData: 'vtp',
  UnstructuredGrid: 'vtu',
  StructuredGrid: 'vts',
  ImageData: 'vti',
  RectilinearGrid: 'vtr',
  vtkMultiBlockDataSet: 'vtm',
};

export type VtkModelErrorCode =
  | 'json'
  | 'type'
  | 'version'
  | 'format'
  | 'file'
  | 'data'
  | 'resource'
  | 'multiblock'
  | 'empty'
  | 'parse'
  | 'visualization';

export class VtkModelError extends Error {
  readonly code: VtkModelErrorCode;

  constructor(code: VtkModelErrorCode, message: string) {
    super(message);
    this.name = 'VtkModelError';
    this.code = code;
  }
}

export interface VtkModelResourceDocument {
  path: string;
  format: VtkModelFormat;
  /** Raw file bytes, base64-encoded without a data-URL prefix. */
  data: string;
}

export interface VtkModelDocument {
  type: typeof VTK_MODEL_SCRIPT_TYPE;
  version: typeof VTK_MODEL_SCRIPT_VERSION;
  format: VtkModelFormat;
  fileName: string;
  size: number;
  data: string;
  scale: number;
  upAxis: 'y' | 'z';
  resources: VtkModelResourceDocument[];
  visualization: VtkVisualizationConfig | null;
  meshMode: VtkMeshMode;
}

export interface ParsedVtkModelDataset {
  name: string;
  format: VtkDatasetFormat;
  domainType: VtkDomainType;
  geometry: VtkPolyGeometry;
}

function isVtkModelFormat(value: unknown): value is VtkModelFormat {
  return (
    typeof value === 'string' &&
    (VTK_MODEL_FORMATS as readonly string[]).includes(value)
  );
}

export function vtkModelFormatForFile(fileName: string): VtkModelFormat | null {
  const extension = fileName.toLowerCase().match(/\.([^.]+)$/)?.[1] ?? '';
  return isVtkModelFormat(extension) ? extension : null;
}

export function vtkModelFormatLabel(format: VtkModelFormat): string {
  return format.toUpperCase();
}

/** VTK files use their own coordinates; keep them unrotated (Z-up) by default. */
export function vtkModelDefaultUpAxis(_format: VtkModelFormat): 'y' | 'z' {
  return 'z';
}

/** Detect the VTK format from the `<VTKFile type="...">` declaration. */
export function vtkModelFormatForContent(content: string): VtkModelFormat | null {
  const match = /<VTKFile\b[^>]*\btype\s*=\s*["']([^"']+)["']/i.exec(content);
  if (!match) return null;
  return DECLARED_TYPE_FORMAT[match[1].trim()] ?? null;
}

export function buildVtkModelScript(
  fileName: string,
  format: VtkModelFormat,
  bytes: Uint8Array,
  options: {
    scale?: number;
    upAxis?: 'y' | 'z';
    resources?: ReadonlyArray<{ path: string; format: VtkModelFormat; bytes: Uint8Array }>;
    visualization?: VtkVisualizationConfig | null;
    meshMode?: VtkMeshMode;
  } = {},
): string {
  const scale =
    typeof options.scale === 'number' &&
    Number.isFinite(options.scale) &&
    options.scale > 0
      ? options.scale
      : 1;
  const upAxis =
    options.upAxis === 'y' || options.upAxis === 'z'
      ? options.upAxis
      : vtkModelDefaultUpAxis(format);
  const document: VtkModelDocument = {
    type: VTK_MODEL_SCRIPT_TYPE,
    version: VTK_MODEL_SCRIPT_VERSION,
    format,
    fileName,
    size: bytes.length,
    data: bytesToBase64(bytes),
    scale,
    upAxis,
    resources: (options.resources ?? []).map((resource) => ({
      path: resource.path,
      format: resource.format,
      data: bytesToBase64(resource.bytes),
    })),
    visualization: options.visualization
      ? cloneVtkVisualizationConfig(options.visualization)
      : null,
    meshMode: options.meshMode === 'volume' ? 'volume' : 'surface',
  };
  return JSON.stringify(document);
}

function readResources(value: unknown): VtkModelResourceDocument[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    throw new VtkModelError('resource', 'Reference VTK resources must be an array');
  }
  return value.map((raw, index) => {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw new VtkModelError('resource', `VTK resource ${index + 1} is not an object`);
    }
    const entry = raw as Record<string, unknown>;
    const path = typeof entry.path === 'string' ? entry.path.trim() : '';
    if (!path) {
      throw new VtkModelError('resource', `VTK resource ${index + 1} has no path`);
    }
    if (!isVtkModelFormat(entry.format)) {
      throw new VtkModelError(
        'format',
        `Unsupported VTK resource format: ${String(entry.format)}`,
      );
    }
    if (typeof entry.data !== 'string' || !entry.data.trim()) {
      throw new VtkModelError('data', `VTK resource "${path}" has no data`);
    }
    return { path, format: entry.format, data: entry.data };
  });
}

export function parseVtkModelScript(source: string): VtkModelDocument {
  let parsed: unknown;
  try {
    parsed = JSON.parse(source) as unknown;
  } catch (error) {
    throw new VtkModelError(
      'json',
      `VTK reference model JSON is invalid: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new VtkModelError('type', 'VTK reference model script must be a JSON object');
  }
  const record = parsed as Record<string, unknown>;
  if (record.type !== VTK_MODEL_SCRIPT_TYPE) {
    throw new VtkModelError('type', 'Unsupported VTK reference model document');
  }
  if (record.version !== undefined && record.version !== VTK_MODEL_SCRIPT_VERSION) {
    throw new VtkModelError(
      'version',
      `Unsupported VTK reference model version: ${String(record.version)}`,
    );
  }
  if (!isVtkModelFormat(record.format)) {
    throw new VtkModelError(
      'format',
      `Unsupported VTK reference model format: ${String(record.format)}`,
    );
  }
  if (typeof record.fileName !== 'string' || !record.fileName.trim()) {
    throw new VtkModelError('file', 'VTK reference model file name is missing');
  }
  if (typeof record.data !== 'string' || !record.data.trim()) {
    throw new VtkModelError('data', 'VTK reference model file data is empty');
  }
  const size =
    typeof record.size === 'number' && Number.isFinite(record.size)
      ? Math.max(0, Math.round(record.size))
      : 0;
  const scale =
    typeof record.scale === 'number' &&
    Number.isFinite(record.scale) &&
    record.scale > 0
      ? record.scale
      : 1;
  const upAxis: 'y' | 'z' =
    record.upAxis === 'y' || record.upAxis === 'z'
      ? record.upAxis
      : vtkModelDefaultUpAxis(record.format);
  let visualization: VtkVisualizationConfig | null = null;
  if (record.visualization !== undefined && record.visualization !== null) {
    try {
      visualization = parseVtkVisualizationConfig(record.visualization);
    } catch (error) {
      throw new VtkModelError(
        'visualization',
        `Invalid VTK visualization config: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
  return {
    type: VTK_MODEL_SCRIPT_TYPE,
    version: VTK_MODEL_SCRIPT_VERSION,
    format: record.format,
    fileName: record.fileName.trim(),
    size,
    data: record.data,
    scale,
    upAxis,
    resources: readResources(record.resources),
    visualization,
    meshMode: record.meshMode === 'volume' ? 'volume' : 'surface',
  };
}

const parsedCache = new Map<string, VtkModelDocument | null>();

export function tryParseVtkModelScript(source: string): VtkModelDocument | null {
  const cached = parsedCache.get(source);
  if (cached !== undefined) return cached;
  let document: VtkModelDocument | null = null;
  try {
    document = parseVtkModelScript(source);
  } catch {
    document = null;
  }
  parsedCache.set(source, document);
  if (parsedCache.size > 8) {
    const oldest = parsedCache.keys().next().value;
    if (oldest !== undefined) parsedCache.delete(oldest);
  }
  return document;
}

function decodeBase64(value: string, label: string): Uint8Array {
  try {
    const bytes = base64ToBytes(value);
    if (bytes.length === 0) {
      throw new VtkModelError('data', `${label} is empty`);
    }
    return bytes;
  } catch (error) {
    if (error instanceof VtkModelError) throw error;
    throw new VtkModelError(
      'data',
      `${label} could not be decoded: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}

export function decodeVtkModelData(document: VtkModelDocument): Uint8Array {
  return decodeBase64(document.data, 'VTK reference model data');
}

function decodeVtkModelResource(resource: VtkModelResourceDocument): Uint8Array {
  return decodeBase64(resource.data, `VTK resource "${resource.path}" data`);
}

function normalizeResourcePath(value: string): string {
  let path = value.replace(/\\/g, '/').trim();
  while (path.startsWith('./')) path = path.slice(2);
  return path.replace(/^\/+/, '');
}

function basename(path: string): string {
  return normalizeResourcePath(path).split('/').pop() ?? path;
}

function dirname(path: string): string {
  const normalized = normalizeResourcePath(path);
  const index = normalized.lastIndexOf('/');
  return index >= 0 ? normalized.slice(0, index) : '';
}

interface VtkResourceEntry {
  path: string;
  format: VtkModelFormat;
  text: string;
}

class VtkMultiblockParser {
  private readonly output: ParsedVtkModelDataset[] = [];
  private counter = 0;

  constructor(
    private readonly resources: Map<string, VtkResourceEntry>,
    private readonly basenames: Map<string, VtkResourceEntry[]>,
    private readonly visiting: Set<string>,
    private readonly surfaceOnly: boolean,
  ) {}

  parse(content: string, sourcePath: string, baseDir: string): ParsedVtkModelDataset[] {
    const document = new DOMParser().parseFromString(content, 'application/xml');
    const parserError = document.querySelector('parsererror');
    if (parserError) {
      throw new VtkModelError(
        'multiblock',
        parserError.textContent?.trim() || `Invalid VTM XML in "${sourcePath}"`,
      );
    }
    const root = document.documentElement;
    if (root.localName !== 'VTKFile') {
      throw new VtkModelError(
        'multiblock',
        `Unexpected VTM root <${root.localName}> in "${sourcePath}"`,
      );
    }
    const declared = (root.getAttribute('type') || '').trim();
    if (declared && declared !== 'vtkMultiBlockDataSet') {
      throw new VtkModelError(
        'multiblock',
        `Expected a vtkMultiBlockDataSet in "${sourcePath}", received "${declared}"`,
      );
    }
    const container = firstElement(root, 'vtkMultiBlockDataSet') ?? root;
    this.visit(container, '', baseDir, sourcePath);
    if (this.output.length === 0) {
      throw new VtkModelError(
        'empty',
        `The VTM file "${sourcePath}" does not contain any datasets`,
      );
    }
    return this.output;
  }

  private visit(element: Element, blockName: string, baseDir: string, sourcePath: string): void {
    for (const child of Array.from(element.children)) {
      const tag = child.localName;
      if (tag === 'Block') {
        const name =
          (child.getAttribute('name') || child.getAttribute('Name') || '').trim() ||
          blockName;
        this.visit(child, name, baseDir, sourcePath);
      } else if (tag === 'DataSet') {
        const fileName = (
          child.getAttribute('file') ||
          child.getAttribute('File') ||
          ''
        ).trim();
        const explicitName = (
          child.getAttribute('name') ||
          child.getAttribute('Name') ||
          ''
        ).trim();
        const inline = Array.from(child.children).find((entry) => CONTAINER_FORMAT[entry.localName]);
        if (inline) {
          this.addInline(inline, explicitName || blockName);
          continue;
        }
        if (!fileName) continue;
        const resource = this.resolveResource(fileName, baseDir);
        if (!resource) {
          throw new VtkModelError(
            'resource',
            `VTM file "${sourcePath}" references "${fileName}", but no matching companion file was provided. Select the .vtm together with its referenced .vtp/.vtu/.vts/.vti files (or pass them as MCP "resources").`,
          );
        }
        this.addResource(
          resource,
          explicitName || blockName || basename(fileName).replace(/\.[^.]+$/, ''),
        );
      } else if (CONTAINER_FORMAT[tag]) {
        this.addInline(child, blockName);
      }
    }
  }

  private resolveResource(
    fileName: string,
    baseDir: string,
  ): VtkResourceEntry | null {
    const normalized = normalizeResourcePath(fileName).toLowerCase();
    const candidates = [
      normalized,
      baseDir ? normalizeResourcePath(`${baseDir}/${fileName}`).toLowerCase() : '',
    ].filter(Boolean);
    for (const candidate of candidates) {
      const entry = this.resources.get(candidate);
      if (entry) return entry;
    }
    const base = basename(fileName).toLowerCase();
    const matches = this.basenames.get(base);
    return matches && matches.length > 0 ? matches[0] : null;
  }

  private addInline(element: Element, suggestedName: string): void {
    const format = CONTAINER_FORMAT[element.localName];
    if (!format) {
      throw new VtkModelError(
        'multiblock',
        `Unsupported inline multiblock dataset <${element.localName}>`,
      );
    }
    const serialized = new XMLSerializer().serializeToString(element);
    const xml = `<VTKFile type="${element.localName}" version="1.0" byte_order="LittleEndian">${serialized}</VTKFile>`;
    this.addParsed(format, xml, suggestedName || element.localName);
  }

  private addResource(resource: VtkResourceEntry, suggestedName: string): void {
    if (resource.format === 'vtm') {
      const key = normalizeResourcePath(resource.path).toLowerCase();
      if (this.visiting.has(key)) {
        throw new VtkModelError(
          'multiblock',
          `Circular VTM reference involving "${resource.path}"`,
        );
      }
      this.visiting.add(key);
      try {
        this.parse(resource.text, resource.path, dirname(resource.path));
      } finally {
        this.visiting.delete(key);
      }
      return;
    }
    this.addParsed(resource.format, resource.text, suggestedName || basename(resource.path));
  }

  private addParsed(format: VtkDatasetFormat, text: string, name: string): void {
    this.counter += 1;
    const datasetName = name.trim() || `Dataset ${this.counter}`;
    const domainType = FORMAT_DOMAIN[format];
    let geometry: VtkPolyGeometry;
    try {
      geometry = parseVtkDataset(domainType, text, {
        surfaceOnly: this.surfaceOnly,
      });
    } catch (error) {
      if (error instanceof VtkDataError) {
        throw new VtkModelError(
          'parse',
          `VTK dataset "${datasetName}" (${format.toUpperCase()}) could not be parsed: ${error.message}`,
        );
      }
      throw error;
    }
    this.output.push({ name: datasetName, format, domainType, geometry });
  }
}

function firstElement(parent: Element, localName: string): Element | null {
  for (const child of Array.from(parent.children)) {
    if (child.localName === localName) return child;
  }
  return null;
}

/** Parse the VTK document (single dataset or VTM multiblock) into datasets. */
export function parseVtkModelDatasets(document: VtkModelDocument): ParsedVtkModelDataset[] {
  const decoder = new TextDecoder('utf-8');
  if (document.format === 'vtm') {
    const resources = new Map<string, VtkResourceEntry>();
    const basenames = new Map<string, VtkResourceEntry[]>();
    for (const resource of document.resources) {
      const entry: VtkResourceEntry = {
        path: normalizeResourcePath(resource.path),
        format: resource.format,
        text: decoder.decode(decodeVtkModelResource(resource)),
      };
      resources.set(entry.path.toLowerCase(), entry);
      const base = basename(entry.path).toLowerCase();
      const list = basenames.get(base) ?? [];
      list.push(entry);
      basenames.set(base, list);
    }
    const visiting = new Set<string>(['<main>']);
    const parser = new VtkMultiblockParser(
      resources,
      basenames,
      visiting,
      document.meshMode !== 'volume',
    );
    return parser.parse(
      decoder.decode(decodeVtkModelData(document)),
      document.fileName,
      dirname(document.fileName),
    );
  }

  const format = document.format as VtkDatasetFormat;
  const domainType = FORMAT_DOMAIN[format];
  const text = decoder.decode(decodeVtkModelData(document));
  try {
    const geometry = parseVtkDataset(domainType, text, {
      surfaceOnly: document.meshMode !== 'volume',
    });
    return [
      {
        name: document.fileName.replace(/\.[^.]+$/, '') || document.fileName,
        format,
        domainType,
        geometry,
      },
    ];
  } catch (error) {
    if (error instanceof VtkDataError) {
      throw new VtkModelError(
        'parse',
        `VTK file "${document.fileName}" (${format.toUpperCase()}) could not be parsed: ${error.message}`,
      );
    }
    throw error;
  }
}

// ---------- model metadata and runtime ----------

export interface VtkModelDatasetInfo {
  index: number;
  name: string;
  format: VtkDatasetFormat;
  domainType: VtkDomainType;
  pointCount: number;
  cellCount: number;
  bounds: VtkPolyGeometry['bounds'];
  pointArrays: VtkDataArraySummary[];
  cellArrays: VtkDataArraySummary[];
}

export interface VtkModelInfo {
  format: VtkModelFormat;
  fileName: string;
  fileSize: number;
  scale: number;
  upAxis: 'y' | 'z';
  resourcePaths: string[];
  datasets: VtkModelDatasetInfo[];
}

interface VtkDatasetRuntime {
  info: VtkModelDatasetInfo;
  pointArrays: VtkPointArray[];
  cellArrays: VtkPointArray[];
  group: THREE.Group;
  positions: Float32Array;
  surface: THREE.Mesh | null;
  surfaceMaterial: THREE.MeshStandardMaterial | null;
  surfaceBaseGeometry: THREE.BufferGeometry | null;
  surfaceColoredGeometry: THREE.BufferGeometry | null;
  surfaceTriangles: number[];
  triangleCellIndices: number[];
  lines: THREE.LineSegments | null;
  lineMaterial: THREE.LineBasicMaterial | null;
  lineBaseGeometry: THREE.BufferGeometry | null;
  lineColoredGeometry: THREE.BufferGeometry | null;
  linePointIndices: number[];
  lineCellIndices: number[];
  points: THREE.Points | null;
  pointsMaterial: THREE.PointsMaterial | null;
  pointsBaseGeometry: THREE.BufferGeometry | null;
  pointsColoredGeometry: THREE.BufferGeometry | null;
  pointIndices: number[];
  pointCellIndices: number[];
}

interface VtkModelRuntime {
  info: VtkModelInfo;
  datasets: VtkDatasetRuntime[];
  /** Node-level colour applied when physical-quantity colouring is inactive. */
  nodeColor: string | null;
}

const VTK_SURFACE_COLOR = 0xa8b4c4;
const VTK_LINE_COLOR = 0x475569;
const VTK_POINT_COLOR = 0x2563eb;
const VTK_DEFAULT_RGB: readonly [number, number, number] = [168 / 255, 180 / 255, 196 / 255];

function validIndex(index: number, pointCount: number): boolean {
  return Number.isInteger(index) && index >= 0 && index < pointCount;
}

function readRuntimeInfo(reference: ThreeReferenceScene): VtkModelRuntime | null {
  const runtime = reference.group.userData.mclVtkRuntime as
    | VtkModelRuntime
    | undefined;
  return runtime && Array.isArray(runtime.datasets) ? runtime : null;
}

/** Basic VTK metadata for the visualization panel (datasets, sizes, arrays). */
export function getVtkModelInfo(reference: ThreeReferenceScene): VtkModelInfo | null {
  const runtime = readRuntimeInfo(reference);
  return runtime ? runtime.info : null;
}

/**
 * Validate a colour-mapping configuration against one model's metadata and
 * fill in the effective range when auto-range is active.
 */
export function normalizeVtkVisualizationConfig(
  info: VtkModelInfo,
  config: VtkVisualizationConfig,
): VtkVisualizationConfig {
  const dataset = info.datasets[config.datasetIndex];
  if (!dataset) {
    throw new Error(`Dataset index ${config.datasetIndex} is out of range.`);
  }
  const summaries =
    config.association === 'point' ? dataset.pointArrays : dataset.cellArrays;
  const summary = summaries.find((entry) => entry.name === config.array);
  if (!summary) {
    throw new Error(
      `The selected ${config.association} array "${config.array}" was not found.`,
    );
  }
  if (
    config.component !== 'magnitude' &&
    (!Number.isInteger(config.component) ||
      config.component < 0 ||
      config.component >= summary.components)
  ) {
    throw new Error(`Component ${String(config.component)} is out of range.`);
  }
  const range = resolveVtkColorRange(summary, config);
  if (!config.autoRange && !(range.max > range.min)) {
    throw new Error('Manual colour range requires max to be greater than min.');
  }
  return {
    ...cloneVtkVisualizationConfig(config),
    min: range.min,
    max: range.max,
  };
}

/**
 * Apply the geometry-tree node colour to a VTK model. The colour is used for
 * the default surface/line/point appearance and as the fallback once a
 * physical-quantity colour mapping is cleared; an active mapping keeps its own
 * colours until it is disabled.
 */
export function applyVtkModelColor(
  reference: ThreeReferenceScene,
  color: string | null,
): void {
  const runtime = readRuntimeInfo(reference);
  if (!runtime) return;
  const trimmed = typeof color === 'string' ? color.trim() : '';
  runtime.nodeColor = trimmed || null;
  for (const dataset of runtime.datasets) {
    if (
      dataset.surface &&
      dataset.surfaceMaterial &&
      !dataset.surfaceMaterial.vertexColors
    ) {
      dataset.surfaceMaterial.color.set(runtime.nodeColor ?? VTK_SURFACE_COLOR);
    }
    if (
      dataset.lines &&
      dataset.lineMaterial &&
      !dataset.lineMaterial.vertexColors
    ) {
      dataset.lineMaterial.color.set(runtime.nodeColor ?? VTK_LINE_COLOR);
    }
    if (
      dataset.points &&
      dataset.pointsMaterial &&
      !dataset.pointsMaterial.vertexColors
    ) {
      dataset.pointsMaterial.color.set(runtime.nodeColor ?? VTK_POINT_COLOR);
    }
  }
}

/** Apply (or clear, with null) a colour-mapping configuration to a VTK scene. */
export function applyVtkVisualization(
  reference: ThreeReferenceScene,
  config: VtkVisualizationConfig | null,
): void {
  const runtime = readRuntimeInfo(reference);
  if (!runtime) return;
  for (const dataset of runtime.datasets) {
    resetDatasetColoring(dataset, runtime.nodeColor);
  }
  if (!config) return;
  const dataset = runtime.datasets[config.datasetIndex];
  if (!dataset) return;
  const association: VtkDataAssociation = config.association;
  const sourceArrays =
    association === 'point' ? dataset.pointArrays : dataset.cellArrays;
  const summaries =
    association === 'point'
      ? dataset.info.pointArrays
      : dataset.info.cellArrays;
  const arrayIndex = sourceArrays.findIndex((entry) => entry.name === config.array);
  const summary = summaries.find((entry) => entry.name === config.array);
  if (arrayIndex < 0 || !summary) return;
  const array = sourceArrays[arrayIndex];
  const range = resolveVtkColorRange(summary, config);
  const tupleCount =
    association === 'point' ? dataset.info.pointCount : dataset.info.cellCount;
  const colors = new Float32Array(tupleCount * 3);
  for (let tuple = 0; tuple < tupleCount; tuple += 1) {
    const value = vtkArrayValue(
      array.values,
      tuple,
      array.components,
      config.component,
    );
    const rgb = vtkColorForValue(value, range, config.colorStops, config.invert);
    colors[tuple * 3] = rgb[0];
    colors[tuple * 3 + 1] = rgb[1];
    colors[tuple * 3 + 2] = rgb[2];
  }
  if (association === 'point') {
    applyPointColoring(dataset, colors);
  } else {
    applyCellColoring(dataset, colors);
  }
}

function resetDatasetColoring(
  dataset: VtkDatasetRuntime,
  nodeColor: string | null = null,
): void {
  if (dataset.surface && dataset.surfaceBaseGeometry && dataset.surfaceMaterial) {
    if (dataset.surfaceColoredGeometry) {
      dataset.surface.geometry = dataset.surfaceBaseGeometry;
      dataset.surfaceColoredGeometry.dispose();
      dataset.surfaceColoredGeometry = null;
    }
    dataset.surfaceMaterial.vertexColors = false;
    dataset.surfaceMaterial.color.set(nodeColor ?? VTK_SURFACE_COLOR);
    dataset.surfaceMaterial.needsUpdate = true;
  }
  if (dataset.lines && dataset.lineBaseGeometry && dataset.lineMaterial) {
    if (dataset.lineColoredGeometry) {
      dataset.lines.geometry = dataset.lineBaseGeometry;
      dataset.lineColoredGeometry.dispose();
      dataset.lineColoredGeometry = null;
    }
    dataset.lineMaterial.vertexColors = false;
    dataset.lineMaterial.color.set(nodeColor ?? VTK_LINE_COLOR);
    dataset.lineMaterial.needsUpdate = true;
  }
  if (dataset.points && dataset.pointsBaseGeometry && dataset.pointsMaterial) {
    if (dataset.pointsColoredGeometry) {
      dataset.points.geometry = dataset.pointsBaseGeometry;
      dataset.pointsColoredGeometry.dispose();
      dataset.pointsColoredGeometry = null;
    }
    dataset.pointsMaterial.vertexColors = false;
    dataset.pointsMaterial.color.set(nodeColor ?? VTK_POINT_COLOR);
    dataset.pointsMaterial.needsUpdate = true;
  }
}

function setGeometryColors(
  geometry: THREE.BufferGeometry,
  colors: Float32Array,
): void {
  const existing = geometry.getAttribute('color');
  if (existing && existing.count === colors.length / 3) {
    const array = existing.array as Float32Array;
    if (array.length === colors.length && typeof array.set === 'function') {
      array.set(colors);
      existing.needsUpdate = true;
      return;
    }
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
}

function applyPointColoring(
  dataset: VtkDatasetRuntime,
  pointColors: Float32Array,
): void {
  if (dataset.surface && dataset.surfaceBaseGeometry && dataset.surfaceMaterial) {
    if (dataset.surfaceColoredGeometry) {
      dataset.surface.geometry = dataset.surfaceBaseGeometry;
      dataset.surfaceColoredGeometry.dispose();
      dataset.surfaceColoredGeometry = null;
    }
    setGeometryColors(dataset.surfaceBaseGeometry, pointColors);
    dataset.surfaceMaterial.vertexColors = true;
    dataset.surfaceMaterial.color.setRGB(1, 1, 1);
    dataset.surfaceMaterial.needsUpdate = true;
  }
  if (dataset.lines && dataset.lineBaseGeometry && dataset.lineMaterial) {
    if (dataset.lineColoredGeometry) {
      dataset.lines.geometry = dataset.lineBaseGeometry;
      dataset.lineColoredGeometry.dispose();
      dataset.lineColoredGeometry = null;
    }
    const colors = new Float32Array(dataset.linePointIndices.length * 3);
    for (const [slot, pointId] of dataset.linePointIndices.entries()) {
      const source = pointId * 3;
      colors[slot * 3] = pointColors[source] ?? VTK_DEFAULT_RGB[0];
      colors[slot * 3 + 1] = pointColors[source + 1] ?? VTK_DEFAULT_RGB[1];
      colors[slot * 3 + 2] = pointColors[source + 2] ?? VTK_DEFAULT_RGB[2];
    }
    setGeometryColors(dataset.lineBaseGeometry, colors);
    dataset.lineMaterial.vertexColors = true;
    dataset.lineMaterial.color.setRGB(1, 1, 1);
    dataset.lineMaterial.needsUpdate = true;
  }
  if (dataset.points && dataset.pointsBaseGeometry && dataset.pointsMaterial) {
    if (dataset.pointsColoredGeometry) {
      dataset.points.geometry = dataset.pointsBaseGeometry;
      dataset.pointsColoredGeometry.dispose();
      dataset.pointsColoredGeometry = null;
    }
    const colors = new Float32Array(dataset.pointIndices.length * 3);
    for (const [slot, pointId] of dataset.pointIndices.entries()) {
      const source = pointId * 3;
      colors[slot * 3] = pointColors[source] ?? VTK_DEFAULT_RGB[0];
      colors[slot * 3 + 1] = pointColors[source + 1] ?? VTK_DEFAULT_RGB[1];
      colors[slot * 3 + 2] = pointColors[source + 2] ?? VTK_DEFAULT_RGB[2];
    }
    setGeometryColors(dataset.pointsBaseGeometry, colors);
    dataset.pointsMaterial.vertexColors = true;
    dataset.pointsMaterial.color.setRGB(1, 1, 1);
    dataset.pointsMaterial.needsUpdate = true;
  }
}

function cellColorAt(
  cellColors: Float32Array,
  cellIndex: number,
): readonly [number, number, number] {
  if (cellIndex < 0 || cellIndex * 3 + 2 >= cellColors.length) {
    return VTK_DEFAULT_RGB;
  }
  return [
    cellColors[cellIndex * 3],
    cellColors[cellIndex * 3 + 1],
    cellColors[cellIndex * 3 + 2],
  ];
}

function applyCellColoring(
  dataset: VtkDatasetRuntime,
  cellColors: Float32Array,
): void {
  if (dataset.surface && dataset.surfaceMaterial && dataset.surfaceBaseGeometry) {
    if (dataset.surfaceColoredGeometry) {
      dataset.surfaceColoredGeometry.dispose();
      dataset.surfaceColoredGeometry = null;
    }
    const triangleCount = dataset.triangleCellIndices.length;
    const positions = new Float32Array(triangleCount * 9);
    const colors = new Float32Array(triangleCount * 9);
    for (let triangle = 0; triangle < triangleCount; triangle += 1) {
      const rgb = cellColorAt(cellColors, dataset.triangleCellIndices[triangle]);
      for (let vertex = 0; vertex < 3; vertex += 1) {
        const pointId = dataset.surfaceTriangles[triangle * 3 + vertex];
        const target = (triangle * 3 + vertex) * 3;
        const source = pointId * 3;
        positions[target] = dataset.positions[source];
        positions[target + 1] = dataset.positions[source + 1];
        positions[target + 2] = dataset.positions[source + 2];
        colors[target] = rgb[0];
        colors[target + 1] = rgb[1];
        colors[target + 2] = rgb[2];
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geometry.computeVertexNormals();
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    dataset.surfaceColoredGeometry = geometry;
    dataset.surface.geometry = geometry;
    dataset.surfaceMaterial.vertexColors = true;
    dataset.surfaceMaterial.color.setRGB(1, 1, 1);
    dataset.surfaceMaterial.needsUpdate = true;
  }
  if (dataset.lines && dataset.lineMaterial) {
    if (dataset.lineColoredGeometry) {
      dataset.lineColoredGeometry.dispose();
      dataset.lineColoredGeometry = null;
    }
    const segmentCount = dataset.lineCellIndices.length;
    if (segmentCount > 0) {
      const positions = new Float32Array(segmentCount * 6);
      const colors = new Float32Array(segmentCount * 6);
      for (let segment = 0; segment < segmentCount; segment += 1) {
        const rgb = cellColorAt(cellColors, dataset.lineCellIndices[segment]);
        for (let endpoint = 0; endpoint < 2; endpoint += 1) {
          const pointId = dataset.linePointIndices[segment * 2 + endpoint];
          const target = (segment * 2 + endpoint) * 3;
          const source = pointId * 3;
          positions[target] = dataset.positions[source];
          positions[target + 1] = dataset.positions[source + 1];
          positions[target + 2] = dataset.positions[source + 2];
          colors[target] = rgb[0];
          colors[target + 1] = rgb[1];
          colors[target + 2] = rgb[2];
        }
      }
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      geometry.computeBoundingBox();
      geometry.computeBoundingSphere();
      dataset.lineColoredGeometry = geometry;
      dataset.lines.geometry = geometry;
      dataset.lineMaterial.vertexColors = true;
      dataset.lineMaterial.color.setRGB(1, 1, 1);
      dataset.lineMaterial.needsUpdate = true;
    }
  }
  if (dataset.points && dataset.pointsMaterial) {
    if (dataset.pointsColoredGeometry) {
      dataset.pointsColoredGeometry.dispose();
      dataset.pointsColoredGeometry = null;
    }
    const count = dataset.pointIndices.length;
    if (count > 0) {
      const positions = new Float32Array(count * 3);
      const colors = new Float32Array(count * 3);
      for (let index = 0; index < count; index += 1) {
        const pointId = dataset.pointIndices[index];
        const rgb = cellColorAt(cellColors, dataset.pointCellIndices[index]);
        const source = pointId * 3;
        const target = index * 3;
        positions[target] = dataset.positions[source];
        positions[target + 1] = dataset.positions[source + 1];
        positions[target + 2] = dataset.positions[source + 2];
        colors[target] = rgb[0];
        colors[target + 1] = rgb[1];
        colors[target + 2] = rgb[2];
      }
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      geometry.computeBoundingBox();
      geometry.computeBoundingSphere();
      dataset.pointsColoredGeometry = geometry;
      dataset.points.geometry = geometry;
      dataset.pointsMaterial.vertexColors = true;
      dataset.pointsMaterial.color.setRGB(1, 1, 1);
      dataset.pointsMaterial.needsUpdate = true;
    }
  }
}

function buildDatasetObject(dataset: ParsedVtkModelDataset): {
  group: THREE.Group;
  runtime: VtkDatasetRuntime;
} {
  const { geometry, name } = dataset;
  const group = new THREE.Group();
  group.name = name;
  const pointCount = geometry.points.length / 3;
  const positions = new Float32Array(pointCount * 3);
  for (let index = 0; index < pointCount * 3; index += 1) {
    positions[index] = geometry.points[index];
  }
  const sourceCellCount =
    geometry.sourceCellCount ??
    Math.max(
      0,
      ...(geometry.polyCellIndices ?? []),
      ...(geometry.stripCellIndices ?? []),
      ...(geometry.lineCellIndices ?? []),
      ...(geometry.vertCellIndices ?? []),
    ) + 1;
  const cellArrays = geometry.cellArrays ?? [];

  const pointArraysSummary = geometry.pointArrays.map((array) =>
    summarizeVtkArray(array),
  );
  const cellArraysSummary = cellArrays.map((array) => summarizeVtkArray(array));
  const info: VtkModelDatasetInfo = {
    index: 0,
    name,
    format: dataset.format,
    domainType: dataset.domainType,
    pointCount,
    cellCount: sourceCellCount,
    bounds: geometry.bounds,
    pointArrays: pointArraysSummary,
    cellArrays: cellArraysSummary,
  };

  const surfaceTriangles: number[] = [];
  const triangleCellIndices: number[] = [];
  for (const [polyIndex, poly] of geometry.polys.entries()) {
    const cell = poly.filter((index) => validIndex(index, pointCount));
    if (cell.length < 3) continue;
    const sourceCell = geometry.polyCellIndices?.[polyIndex] ?? polyIndex;
    for (let index = 1; index < cell.length - 1; index += 1) {
      surfaceTriangles.push(cell[0], cell[index], cell[index + 1]);
      triangleCellIndices.push(sourceCell);
    }
  }
  for (const [stripIndex, strip] of geometry.strips.entries()) {
    const cell = strip.filter((index) => validIndex(index, pointCount));
    if (cell.length < 3) continue;
    const sourceCell = geometry.stripCellIndices?.[stripIndex] ?? stripIndex;
    for (let index = 0; index < cell.length - 2; index += 1) {
      if (index % 2 === 0) {
        surfaceTriangles.push(cell[index], cell[index + 1], cell[index + 2]);
      } else {
        surfaceTriangles.push(cell[index + 1], cell[index], cell[index + 2]);
      }
      triangleCellIndices.push(sourceCell);
    }
  }

  let surface: THREE.Mesh | null = null;
  let surfaceMaterial: THREE.MeshStandardMaterial | null = null;
  let surfaceBaseGeometry: THREE.BufferGeometry | null = null;
  if (surfaceTriangles.length > 0) {
    const base = new THREE.BufferGeometry();
    base.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    base.setIndex(surfaceTriangles);
    base.computeVertexNormals();
    base.computeBoundingBox();
    base.computeBoundingSphere();
    surfaceBaseGeometry = base;
    surfaceMaterial = new THREE.MeshStandardMaterial({
      color: VTK_SURFACE_COLOR,
      roughness: 0.72,
      metalness: 0.08,
      side: THREE.DoubleSide,
    });
    surface = new THREE.Mesh(base, surfaceMaterial);
    surface.name = `${name}-surface`;
    group.add(surface);
  }

  const linePositions: number[] = [];
  const linePointIndices: number[] = [];
  const lineCellIndices: number[] = [];
  for (const [lineIndex, line] of geometry.lines.entries()) {
    const cell = line.filter((index) => validIndex(index, pointCount));
    const sourceCell = geometry.lineCellIndices?.[lineIndex] ?? -1;
    for (let index = 0; index < cell.length - 1; index += 1) {
      const pointA = cell[index];
      const pointB = cell[index + 1];
      linePointIndices.push(pointA, pointB);
      lineCellIndices.push(sourceCell);
      const a = pointA * 3;
      const b = pointB * 3;
      linePositions.push(
        positions[a],
        positions[a + 1],
        positions[a + 2],
        positions[b],
        positions[b + 1],
        positions[b + 2],
      );
    }
  }
  let lines: THREE.LineSegments | null = null;
  let lineMaterial: THREE.LineBasicMaterial | null = null;
  let lineBaseGeometry: THREE.BufferGeometry | null = null;
  if (linePositions.length > 0) {
    const base = new THREE.BufferGeometry();
    base.setAttribute(
      'position',
      new THREE.Float32BufferAttribute(linePositions, 3),
    );
    base.computeBoundingBox();
    base.computeBoundingSphere();
    lineBaseGeometry = base;
    lineMaterial = new THREE.LineBasicMaterial({ color: VTK_LINE_COLOR });
    lines = new THREE.LineSegments(base, lineMaterial);
    lines.name = `${name}-lines`;
    group.add(lines);
  }

  const pointIdSet = new Set<number>();
  const pointCellMap = new Map<number, number>();
  for (const [vertIndex, vert] of geometry.verts.entries()) {
    const sourceCell = geometry.vertCellIndices?.[vertIndex] ?? -1;
    for (const index of vert) {
      if (!validIndex(index, pointCount)) continue;
      if (!pointIdSet.has(index)) {
        pointIdSet.add(index);
        pointCellMap.set(index, sourceCell);
      }
    }
  }
  if (
    pointIdSet.size === 0 &&
    surfaceTriangles.length === 0 &&
    linePositions.length === 0
  ) {
    // A points-only dataset (for example vertices without cells) still shows
    // its sampling points.
    for (let index = 0; index < pointCount; index += 1) {
      pointIdSet.add(index);
      pointCellMap.set(index, -1);
    }
  }
  const pointIndices = [...pointIdSet];
  const pointCellIndices = pointIndices.map(
    (pointId) => pointCellMap.get(pointId) ?? -1,
  );
  let points: THREE.Points | null = null;
  let pointsMaterial: THREE.PointsMaterial | null = null;
  let pointsBaseGeometry: THREE.BufferGeometry | null = null;
  if (pointIndices.length > 0) {
    const pointPositions = new Float32Array(pointIndices.length * 3);
    let offset = 0;
    for (const index of pointIndices) {
      pointPositions[offset] = positions[index * 3];
      pointPositions[offset + 1] = positions[index * 3 + 1];
      pointPositions[offset + 2] = positions[index * 3 + 2];
      offset += 3;
    }
    const base = new THREE.BufferGeometry();
    base.setAttribute('position', new THREE.BufferAttribute(pointPositions, 3));
    base.computeBoundingBox();
    base.computeBoundingSphere();
    pointsBaseGeometry = base;
    pointsMaterial = new THREE.PointsMaterial({
      color: VTK_POINT_COLOR,
      size: 4,
      sizeAttenuation: false,
    });
    points = new THREE.Points(base, pointsMaterial);
    points.name = `${name}-points`;
    group.add(points);
  }

  return {
    group,
    runtime: {
      info,
      pointArrays: [...geometry.pointArrays],
      cellArrays: [...cellArrays],
      group,
      positions,
      surface,
      surfaceMaterial,
      surfaceBaseGeometry,
      surfaceColoredGeometry: null,
      surfaceTriangles,
      triangleCellIndices,
      lines,
      lineMaterial,
      lineBaseGeometry,
      lineColoredGeometry: null,
      linePointIndices,
      lineCellIndices,
      points,
      pointsMaterial,
      pointsBaseGeometry,
      pointsColoredGeometry: null,
      pointIndices,
      pointCellIndices,
    },
  };
}

export function buildVtkReferenceObject(
  datasets: readonly ParsedVtkModelDataset[],
  meta: { format?: VtkModelFormat; fileName?: string; fileSize?: number; scale?: number; upAxis?: 'y' | 'z'; resourcePaths?: string[] } = {},
): THREE.Group {
  if (datasets.length === 0) {
    throw new VtkModelError('empty', 'The VTK file contains no renderable datasets');
  }
  const root = new THREE.Group();
  root.name = 'mcl-vtk-datasets';
  const runtimes: VtkDatasetRuntime[] = [];
  for (const [index, dataset] of datasets.entries()) {
    const built = buildDatasetObject(dataset);
    built.runtime.info.index = index;
    runtimes.push(built.runtime);
    root.add(built.group);
  }
  const info: VtkModelInfo = {
    format: meta.format ?? datasets[0].format,
    fileName: meta.fileName ?? 'VTK reference model',
    fileSize: meta.fileSize ?? 0,
    scale: meta.scale ?? 1,
    upAxis: meta.upAxis ?? 'z',
    resourcePaths: meta.resourcePaths ?? [],
    datasets: runtimes.map((runtime) => runtime.info),
  };
  const runtime: VtkModelRuntime = { info, datasets: runtimes, nodeColor: null };
  root.userData.mclVtkRuntime = runtime;
  return root;
}

/** Parse a stored VTK reference script and build its display-only scene. */
export function loadVtkModelReference(source: string): ThreeReferenceScene {
  const document = parseVtkModelScript(source);
  const datasets = parseVtkModelDatasets(document);
  const object = buildVtkReferenceObject(datasets, {
    format: document.format,
    fileName: document.fileName,
    fileSize: document.size,
    scale: document.scale,
    upAxis: document.upAxis,
    resourcePaths: document.resources.map((resource) => resource.path),
  });
  const reference = createThreeReferenceSceneFromObject(object, {
    scale: document.scale,
    upAxis: document.upAxis,
  });
  reference.group.userData.mclVtkRuntime = object.userData.mclVtkRuntime;
  reference.group.userData.mclVtkDatasetCount = datasets.length;
  if (document.visualization) {
    applyVtkVisualization(reference, document.visualization);
  }
  return reference;
}

/** Replace the stored visualization config on a vtk-model script. */
export function withVtkModelVisualization(
  source: string,
  config: VtkVisualizationConfig | null,
): string {
  const document = parseVtkModelScript(source);
  const updated: VtkModelDocument = {
    ...document,
    visualization: config ? cloneVtkVisualizationConfig(config) : null,
  };
  return JSON.stringify(updated);
}

/** Replace the stored mesh display scope (surface-only vs volume) on a script. */
export function withVtkModelMeshMode(
  source: string,
  meshMode: VtkMeshMode,
): string {
  const document = parseVtkModelScript(source);
  const updated: VtkModelDocument = {
    ...document,
    meshMode: meshMode === 'volume' ? 'volume' : 'surface',
  };
  return JSON.stringify(updated);
}

/** Decode MCP-style raw/base64 text for one VTK model file. */
export function decodeVtkModelText(
  content: string,
  format: VtkModelFormat,
): Uint8Array {
  const trimmed = content.trim();
  const encoder = new TextEncoder();
  if (/^data:[^,]*;base64,/i.test(trimmed)) {
    const payload = trimmed.replace(/^data:[^,]*;base64,/i, '');
    return decodeBase64(payload, 'VTK file data');
  }
  if (trimmed.startsWith('<')) {
    return encoder.encode(content);
  }
  const decoded = tryDecodeBase64(trimmed);
  if (decoded) return decoded;
  throw new VtkModelError(
    'data',
    `The ${format.toUpperCase()} content is neither readable XML text nor valid base64.`,
  );
}

function tryDecodeBase64(value: string): Uint8Array | null {
  let text = value.replace(/\s+/g, '');
  if (text.length === 0) return null;
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(text)) return null;
  text = text.replace(/-/g, '+').replace(/_/g, '/');
  text = text.padEnd(Math.ceil(text.length / 4) * 4, '=');
  try {
    const bytes = base64ToBytes(text);
    return bytes.length > 0 ? bytes : null;
  } catch {
    return null;
  }
}