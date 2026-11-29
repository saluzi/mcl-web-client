/**
 * ASCII VTK XML dataset parsing.
 *
 * The VTK.wasm bundle used by this project has no IO readers compiled in, so
 * the five supported XML formats are parsed here into a single indexed
 * `vtkPolyData` description. Geometry that is not polygonal in the source
 * (image data, rectilinear/structured grids and unstructured volume cells) is
 * reduced to its boundary faces; the original points are retained so point
 * display mode still shows the full sampling.
 *
 * Only ASCII data arrays are supported, matching the PM result contract.
 */

export type VtkDomainType =
  | 'Rectilinear_Grid'
  | 'Image_Data'
  | 'Poly_Data'
  | 'Unstructured_Grid'
  | 'Structured_Grid';

export interface VtkPointArray {
  name: string;
  /** Components per tuple (1 for scalars, 2/3 for vectors). */
  components: number;
  /** Flattened tuples, `components` values each, one tuple per point. */
  values: number[];
}

export interface VtkPolyGeometry {
  /** Flattened XYZ positions. */
  points: Float64Array;
  verts: number[][];
  lines: number[][];
  polys: number[][];
  strips: number[][];
  /** Point-data arrays usable for scalar colour mapping. */
  pointArrays: VtkPointArray[];
  bounds: [number, number, number, number, number, number];
}

export type VtkDataErrorCode =
  | 'xml'
  | 'type'
  | 'empty'
  | 'unsupported'
  | 'malformed'
  | 'too-large';

export class VtkDataError extends Error {
  readonly code: VtkDataErrorCode;

  constructor(code: VtkDataErrorCode, message: string) {
    super(message);
    this.name = 'VtkDataError';
    this.code = code;
  }
}

const MAX_POINTS = 2_000_000;
const MAX_CELLS = 2_000_000;

const EXPECTED_ROOT: Record<VtkDomainType, string> = {
  Rectilinear_Grid: 'RectilinearGrid',
  Image_Data: 'ImageData',
  Poly_Data: 'PolyData',
  Unstructured_Grid: 'UnstructuredGrid',
  Structured_Grid: 'StructuredGrid',
};

interface DataArray {
  name: string;
  type: string;
  components: number;
  values: number[];
}

interface ParsedPiece {
  piece: Element;
  points: Float64Array;
  verts: number[][];
  lines: number[][];
  polys: number[][];
  strips: number[][];
  pointArrays: VtkPointArray[];
}

export function parseVtkDataset(
  domainType: string,
  content: string,
): VtkPolyGeometry {
  const type = domainType as VtkDomainType;
  const expected = EXPECTED_ROOT[type];
  if (!expected) {
    throw new VtkDataError('unsupported', `Unsupported domain_type "${domainType}"`);
  }
  const source = content.trim();
  if (!source) throw new VtkDataError('empty', 'The data payload is empty');

  const document = new DOMParser().parseFromString(source, 'application/xml');
  const parserError = document.querySelector('parsererror');
  if (parserError) {
    throw new VtkDataError('xml', parserError.textContent?.trim() || 'Invalid XML');
  }

  const root = document.documentElement;
  if (root.localName !== 'VTKFile') {
    throw new VtkDataError('xml', `Unexpected data-file root <${root.localName}>`);
  }
  const declared = (root.getAttribute('type') || '').trim();
  if (declared && declared !== expected) {
    throw new VtkDataError(
      'type',
      `Expected ${expected} data for ${domainType}, received ${declared}`,
    );
  }

  // `expected` names the dataset container (PolyData, ImageData, ...); the
  // actual geometry lives in its first <Piece> child.
  const container = firstElement(root, expected) ?? root;
  const piece = firstElement(container, 'Piece') ?? firstDescendant(root, 'Piece');
  if (!piece) throw new VtkDataError('empty', 'The data document has no data piece');

  let parsed: ParsedPiece;
  switch (type) {
    case 'Poly_Data':
      parsed = parsePolyData(piece);
      break;
    case 'Unstructured_Grid':
      parsed = parseUnstructuredGrid(piece);
      break;
    case 'Structured_Grid':
      parsed = parseStructuredGrid(piece);
      break;
    case 'Rectilinear_Grid':
      parsed = parseRectilinearGrid(piece);
      break;
    case 'Image_Data':
      parsed = parseImageData(piece);
      break;
  }

  const { points, verts, lines, polys, strips, pointArrays } = parsed;
  if (points.length === 0) {
    throw new VtkDataError('empty', 'The data piece contains no points');
  }
  if (points.length / 3 > MAX_POINTS) {
    throw new VtkDataError(
      'too-large',
      `The dataset has ${points.length / 3} points (limit ${MAX_POINTS})`,
    );
  }
  const cellCount =
    verts.length + lines.length + polys.length + strips.length;
  if (cellCount > MAX_CELLS) {
    throw new VtkDataError(
      'too-large',
      `The dataset has ${cellCount} cells (limit ${MAX_CELLS})`,
    );
  }

  return {
    points,
    verts,
    lines,
    polys,
    strips,
    pointArrays,
    bounds: boundsOf(points),
  };
}

// ---------- format-specific pieces ----------

function parsePolyData(piece: Element): ParsedPiece {
  const points = readPoints(piece);
  const verts = readSectionCells(piece, 'Verts');
  const lines = readSectionCells(piece, 'Lines');
  const polys = readSectionCells(piece, 'Polys');
  const strips = readSectionCells(piece, 'Strips');
  return {
    piece,
    points,
    verts,
    lines,
    polys,
    strips,
    pointArrays: readPointArrays(piece, points.length / 3),
  };
}

function parseUnstructuredGrid(piece: Element): ParsedPiece {
  const points = readPoints(piece);
  const pointArrays = readPointArrays(piece, points.length / 3);
  const cells = firstElement(piece, 'Cells');
  if (!cells) {
    return { piece, points, verts: [], lines: [], polys: [], strips: [], pointArrays };
  }

  const connectivity = readNamedArray(cells, 'connectivity');
  const offsets = readNamedArray(cells, 'offsets');
  const types = readNamedArray(cells, 'types');
  if (!connectivity || !offsets || !types) {
    throw new VtkDataError(
      'malformed',
      'UnstructuredGrid Cells require connectivity, offsets and types arrays',
    );
  }

  const verts: number[][] = [];
  const lines: number[][] = [];
  const polys: number[][] = [];
  const strips: number[][] = [];
  let start = 0;
  for (let cell = 0; cell < offsets.values.length; cell += 1) {
    const end = offsets.values[cell];
    if (!Number.isFinite(end) || end < start || end > connectivity.values.length) {
      throw new VtkDataError('malformed', `Invalid cell offset at index ${cell}`);
    }
    const ids = connectivity.values.slice(start, end);
    start = end;
    const cellType = types.values[cell];
    addUnstructuredCell(cellType, ids, verts, lines, polys, strips);
  }
  return { piece, points, verts, lines, polys, strips, pointArrays };
}

function parseStructuredGrid(piece: Element): ParsedPiece {
  const points = readPoints(piece);
  const dims = extentDimensions(piece);
  const { polys } = boundaryCells(dims, (i, j, k) => pointIndex(dims, i, j, k));
  return {
    piece,
    points,
    verts: [],
    lines: [],
    polys,
    strips: [],
    pointArrays: readPointArrays(piece, points.length / 3),
  };
}

function parseRectilinearGrid(piece: Element): ParsedPiece {
  const coordinates = firstElement(piece, 'Coordinates');
  if (!coordinates) {
    throw new VtkDataError('malformed', 'RectilinearGrid is missing Coordinates');
  }
  const xs = readNamedArray(coordinates, 'x_coordinates');
  const ys = readNamedArray(coordinates, 'y_coordinates');
  const zs = readNamedArray(coordinates, 'z_coordinates');
  if (!xs || !ys || !zs) {
    throw new VtkDataError(
      'malformed',
      'RectilinearGrid requires x_coordinates, y_coordinates and z_coordinates',
    );
  }
  const dims = extentDimensions(piece);
  if (
    xs.values.length !== dims[0] ||
    ys.values.length !== dims[1] ||
    zs.values.length !== dims[2]
  ) {
    throw new VtkDataError(
      'malformed',
      'RectilinearGrid coordinates do not match the extent',
    );
  }

  const points = new Float64Array(dims[0] * dims[1] * dims[2] * 3);
  let offset = 0;
  for (let k = 0; k < dims[2]; k += 1) {
    for (let j = 0; j < dims[1]; j += 1) {
      for (let i = 0; i < dims[0]; i += 1) {
        points[offset] = xs.values[i];
        points[offset + 1] = ys.values[j];
        points[offset + 2] = zs.values[k];
        offset += 3;
      }
    }
  }
  const { polys } = boundaryCells(dims, (i, j, k) => pointIndex(dims, i, j, k));
  return {
    piece,
    points,
    verts: [],
    lines: [],
    polys,
    strips: [],
    pointArrays: readPointArrays(piece, points.length / 3),
  };
}

function parseImageData(piece: Element): ParsedPiece {
  const dims = extentDimensions(piece);
  // VTK writes Origin/Spacing on the <ImageData> container, not on <Piece>.
  const origin =
    declaredNumbers(piece, 'Origin') ??
    declaredNumbers(piece.parentElement, 'Origin') ??
    [0, 0, 0];
  const spacing =
    declaredNumbers(piece, 'Spacing') ??
    declaredNumbers(piece.parentElement, 'Spacing') ??
    [1, 1, 1];

  const points = new Float64Array(dims[0] * dims[1] * dims[2] * 3);
  let offset = 0;
  for (let k = 0; k < dims[2]; k += 1) {
    for (let j = 0; j < dims[1]; j += 1) {
      for (let i = 0; i < dims[0]; i += 1) {
        points[offset] = origin[0] + i * spacing[0];
        points[offset + 1] = origin[1] + j * spacing[1];
        points[offset + 2] = origin[2] + k * spacing[2];
        offset += 3;
      }
    }
  }
  const { polys } = boundaryCells(dims, (i, j, k) => pointIndex(dims, i, j, k));
  return {
    piece,
    points,
    verts: [],
    lines: [],
    polys,
    strips: [],
    pointArrays: readPointArrays(piece, points.length / 3),
  };
}

// ---------- arrays and points ----------

/** Rendering-only point arrays that should not appear as physical quantities. */
const IGNORED_POINT_ARRAYS = new Set([
  'normals',
  'tcoords',
  'texturecoordinates',
  'tensors',
]);

/**
 * Collect the point-data arrays that can drive scalar colour mapping.
 *
 * Arrays are optional: a non-ASCII array, a malformed one or one whose tuple
 * count does not match the geometry's point count is skipped instead of
 * failing the whole dataset (the geometry itself only requires `Points`).
 */
function readPointArrays(piece: Element, pointCount: number): VtkPointArray[] {
  const pointData = firstElement(piece, 'PointData');
  if (!pointData || pointCount <= 0) return [];
  const arrays: VtkPointArray[] = [];
  for (const child of Array.from(pointData.children)) {
    if (!isElement(child) || child.localName !== 'DataArray') continue;
    const format = (child.getAttribute('format') || 'ascii').trim().toLowerCase();
    if (format && format !== 'ascii') continue;
    try {
      const array = readDataArrayElement(child);
      if (array.values.length === 0) continue;
      if (array.values.length % array.components !== 0) continue;
      if (array.values.length / array.components !== pointCount) continue;
      // VTK's writers attach normals/TCoords to nearly every dataset; they are
      // rendering bookkeeping rather than physical quantities.
      if (IGNORED_POINT_ARRAYS.has((array.name || '').trim().toLowerCase())) continue;
      arrays.push({
        name: array.name || `array ${arrays.length + 1}`,
        components: array.components,
        values: array.values,
      });
    } catch {
      // Optional metadata arrays must not make an otherwise valid dataset fail.
    }
  }
  return arrays;
}

function readPoints(piece: Element): Float64Array {
  const points = firstElement(piece, 'Points');
  const array = points ? readDataArray(points) : null;
  if (!array) {
    throw new VtkDataError('malformed', 'The data piece contains no Points array');
  }
  if (array.values.length % 3 !== 0) {
    throw new VtkDataError('malformed', 'Points must have three components per tuple');
  }
  const values = new Float64Array(array.values.length);
  values.set(array.values);
  return values;
}

function readSectionCells(piece: Element, sectionName: string): number[][] {
  const section = firstElement(piece, sectionName);
  if (!section) return [];
  const connectivity = readNamedArray(section, 'connectivity');
  const offsets = readNamedArray(section, 'offsets');
  if (!connectivity || !offsets) return [];
  const cells: number[][] = [];
  let start = 0;
  for (let index = 0; index < offsets.values.length; index += 1) {
    const end = offsets.values[index];
    if (!Number.isFinite(end) || end < start || end > connectivity.values.length) {
      throw new VtkDataError('malformed', `Invalid ${sectionName} offset at ${index}`);
    }
    cells.push(connectivity.values.slice(start, end));
    start = end;
  }
  return cells;
}

function readNamedArray(parent: Element, name: string): DataArray | null {
  for (const child of Array.from(parent.children)) {
    if (!isElement(child) || child.localName !== 'DataArray') continue;
    if ((child.getAttribute('Name') || '').trim() === name) {
      return readDataArrayElement(child);
    }
  }
  return null;
}

function readDataArray(parent: Element): DataArray | null {
  for (const child of Array.from(parent.children)) {
    if (isElement(child) && child.localName === 'DataArray') {
      return readDataArrayElement(child);
    }
  }
  return null;
}

function readDataArrayElement(element: Element): DataArray {
  const format = (element.getAttribute('format') || 'ascii').trim().toLowerCase();
  if (format && format !== 'ascii') {
    throw new VtkDataError(
      'unsupported',
      `Only ASCII DataArrays are supported (found "${format}")`,
    );
  }
  const name = (element.getAttribute('Name') || '').trim();
  const type = (element.getAttribute('type') || 'Float32').trim();
  const components = numberAttribute(element, 'NumberOfComponents', 1);
  // Read only the element's own text. VTK's XML writers nest an
  // `<InformationKey name="L2_NORM_RANGE">` block (with `<Value>` children)
  // inside range-carrying arrays such as `Points`; `textContent` would fold
  // those values into the tuple stream.
  let ownText = '';
  for (const node of Array.from(element.childNodes)) {
    if (node.nodeType === Node.TEXT_NODE || node.nodeType === Node.CDATA_SECTION_NODE) {
      ownText += node.nodeValue ?? '';
    }
  }
  const text = ownText.trim();
  if (!text) {
    return { name, type, components, values: [] };
  }
  const tokens = text.split(/\s+/);
  const values = new Array<number>(tokens.length);
  for (let index = 0; index < tokens.length; index += 1) {
    const value = Number(tokens[index]);
    if (!Number.isFinite(value)) {
      throw new VtkDataError(
        'malformed',
        `Invalid number "${tokens[index]}" in DataArray ${name || '(unnamed)'}`,
      );
    }
    values[index] = value;
  }
  if (values.length % components !== 0) {
    throw new VtkDataError(
      'malformed',
      `DataArray ${name || '(unnamed)'} length is not a multiple of ${components}`,
    );
  }
  return { name, type, components, values };
}

// ---------- cell conversion ----------

function addUnstructuredCell(
  cellType: number,
  ids: number[],
  verts: number[][],
  lines: number[][],
  polys: number[][],
  strips: number[][],
): void {
  const addFaces = (faces: number[][]): void => {
    if (faces.length > 0) polys.push(...faces);
  };
  switch (cellType) {
    case 1: // VTK_VERTEX
    case 2: // VTK_POLY_VERTEX
      if (ids.length > 0) verts.push([ids[0]]);
      break;
    case 3: // VTK_LINE
    case 4: // VTK_POLY_LINE
      if (ids.length >= 2) lines.push(ids);
      break;
    case 5: // VTK_TRIANGLE
      addFaces(ids.length >= 3 ? [ids.slice(0, 3)] : []);
      break;
    case 6: // VTK_TRIANGLE_STRIP
      if (ids.length >= 3) strips.push(ids);
      break;
    case 7: // VTK_POLYGON
    case 9: // VTK_QUAD
      addFaces(ids.length >= 3 ? [ids] : []);
      break;
    case 8: { // VTK_PIXEL
      if (ids.length >= 4) addFaces([[ids[0], ids[1], ids[3], ids[2]]]);
      break;
    }
    case 10: { // VTK_TETRA
      if (ids.length >= 4) {
        addFaces([
          [ids[0], ids[1], ids[2]],
          [ids[0], ids[1], ids[3]],
          [ids[0], ids[2], ids[3]],
          [ids[1], ids[2], ids[3]],
        ]);
      }
      break;
    }
    case 11: { // VTK_VOXEL
      if (ids.length >= 8) {
        addFaces([
          [ids[0], ids[1], ids[3], ids[2]],
          [ids[4], ids[6], ids[7], ids[5]],
          [ids[0], ids[4], ids[5], ids[1]],
          [ids[1], ids[5], ids[6], ids[2]],
          [ids[2], ids[6], ids[7], ids[3]],
          [ids[3], ids[7], ids[4], ids[0]],
        ]);
      }
      break;
    }
    case 12: { // VTK_HEXAHEDRON
      if (ids.length >= 8) addFaces(hexahedronFaces(ids));
      break;
    }
    case 13: { // VTK_WEDGE
      if (ids.length >= 6) {
        addFaces([
          [ids[0], ids[1], ids[2]],
          [ids[3], ids[5], ids[4]],
          [ids[0], ids[3], ids[4], ids[1]],
          [ids[1], ids[4], ids[5], ids[2]],
          [ids[2], ids[5], ids[3], ids[0]],
        ]);
      }
      break;
    }
    case 14: { // VTK_PYRAMID
      if (ids.length >= 5) {
        addFaces([
          [ids[0], ids[3], ids[2], ids[1]],
          [ids[0], ids[1], ids[4]],
          [ids[1], ids[2], ids[4]],
          [ids[2], ids[3], ids[4]],
          [ids[3], ids[0], ids[4]],
        ]);
      }
      break;
    }
    case 15: { // VTK_PENTAGONAL_PRISM
      if (ids.length >= 10) addFaces(prismFaces(ids, 5));
      break;
    }
    case 16: { // VTK_HEXAGONAL_PRISM
      if (ids.length >= 12) addFaces(prismFaces(ids, 6));
      break;
    }
    default:
      // Higher-order and non-linear cells are not reduced to faces.
      break;
  }
}

function hexahedronFaces(ids: number[]): number[][] {
  return [
    [ids[0], ids[4], ids[7], ids[3]],
    [ids[1], ids[2], ids[6], ids[5]],
    [ids[0], ids[1], ids[5], ids[4]],
    [ids[3], ids[7], ids[6], ids[2]],
    [ids[0], ids[3], ids[2], ids[1]],
    [ids[4], ids[5], ids[6], ids[7]],
  ];
}

function prismFaces(ids: number[], sides: number): number[][] {
  const faces: number[][] = [];
  const top = ids.slice(0, sides);
  const bottom = ids.slice(sides, sides * 2);
  faces.push(top, [...bottom].reverse());
  for (let index = 0; index < sides; index += 1) {
    const next = (index + 1) % sides;
    faces.push([top[index], bottom[index], bottom[next], top[next]]);
  }
  return faces;
}

// ---------- structured boundary generation ----------

/**
 * Emit the outer faces of an implicit (i, j, k) lattice. Degenerate faces for
 * dimensions of size one are skipped; a single 2D layer still produces its
 * front face.
 */
function boundaryCells(
  dims: [number, number, number],
  index: (i: number, j: number, k: number) => number,
): { polys: number[][] } {
  const polys: number[][] = [];
  const addQuad = (a: number, b: number, c: number, d: number): void => {
    polys.push([a, b, c, d]);
  };

  const [nx, ny, nz] = dims;
  // Faces normal to X.
  for (const i of nx > 1 ? [0, nx - 1] : [0]) {
    if (ny < 2 || nz < 2) continue;
    for (let k = 0; k < nz - 1; k += 1) {
      for (let j = 0; j < ny - 1; j += 1) {
        addQuad(
          index(i, j, k),
          index(i, j + 1, k),
          index(i, j + 1, k + 1),
          index(i, j, k + 1),
        );
      }
    }
  }
  // Faces normal to Y.
  for (const j of ny > 1 ? [0, ny - 1] : [0]) {
    if (nx < 2 || nz < 2) continue;
    for (let k = 0; k < nz - 1; k += 1) {
      for (let i = 0; i < nx - 1; i += 1) {
        addQuad(
          index(i, j, k),
          index(i, j, k + 1),
          index(i + 1, j, k + 1),
          index(i + 1, j, k),
        );
      }
    }
  }
  // Faces normal to Z.
  for (const k of nz > 1 ? [0, nz - 1] : [0]) {
    if (nx < 2 || ny < 2) continue;
    for (let j = 0; j < ny - 1; j += 1) {
      for (let i = 0; i < nx - 1; i += 1) {
        addQuad(
          index(i, j, k),
          index(i + 1, j, k),
          index(i + 1, j + 1, k),
          index(i, j + 1, k),
        );
      }
    }
  }
  return { polys };
}

function pointIndex(
  dims: [number, number, number],
  i: number,
  j: number,
  k: number,
): number {
  return i + dims[0] * (j + dims[1] * k);
}

// ---------- XML helpers ----------

function extentDimensions(piece: Element): [number, number, number] {
  const extent = numbersAttribute(piece, 'Extent', [0, 0, 0, 0, 0, 0]);
  const dims: [number, number, number] = [
    Math.max(1, Math.round(extent[1] - extent[0] + 1)),
    Math.max(1, Math.round(extent[3] - extent[2] + 1)),
    Math.max(1, Math.round(extent[5] - extent[4] + 1)),
  ];
  if (dims[0] * dims[1] * dims[2] > MAX_POINTS) {
    throw new VtkDataError(
      'too-large',
      `The dataset grid has ${dims[0] * dims[1] * dims[2]} points (limit ${MAX_POINTS})`,
    );
  }
  return dims;
}

function numbersAttribute(
  element: Element,
  name: string,
  fallback: number[],
): number[] {
  const raw = element.getAttribute(name);
  if (!raw) return fallback;
  const values = raw
    .trim()
    .split(/\s+/)
    .map((token) => Number(token));
  if (values.some((value) => !Number.isFinite(value))) {
    throw new VtkDataError('malformed', `Invalid ${name} attribute`);
  }
  return values;
}

/** Parse an attribute when present; `null` when the element omits it. */
function declaredNumbers(element: Element | null, name: string): number[] | null {
  const raw = element?.getAttribute(name);
  if (!raw) return null;
  const values = raw
    .trim()
    .split(/\s+/)
    .map((token) => Number(token));
  if (values.some((value) => !Number.isFinite(value))) {
    throw new VtkDataError('malformed', `Invalid ${name} attribute`);
  }
  return values;
}

function numberAttribute(
  element: Element,
  name: string,
  fallback: number,
): number {
  const raw = element.getAttribute(name);
  if (!raw) return fallback;
  const value = Number(raw.trim());
  return Number.isFinite(value) ? value : fallback;
}

function firstElement(parent: Element, name: string): Element | null {
  for (const child of Array.from(parent.children)) {
    if (isElement(child) && child.localName === name) return child;
  }
  return null;
}

function firstDescendant(parent: Element, name: string): Element | null {
  const found = parent.getElementsByTagName(name);
  return found.length > 0 ? found[0] : null;
}

function isElement(node: Element): boolean {
  return node.nodeType === 1;
}

function boundsOf(points: Float64Array): VtkPolyGeometry['bounds'] {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let index = 0; index < points.length; index += 3) {
    const x = points[index];
    const y = points[index + 1];
    const z = points[index + 2];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }
  if (!Number.isFinite(minX)) return [0, 0, 0, 0, 0, 0];
  return [minX, minY, minZ, maxX, maxY, maxZ];
}