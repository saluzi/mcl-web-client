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
  /** Cell-data arrays (aligned with source VTK cell order). */
  cellArrays?: VtkPointArray[];
  /** Number of cells in the source dataset (for cell-data tuple validation). */
  sourceCellCount?: number;
  /** Source cell index for each rendered entry in verts/lines/polys/strips. */
  vertCellIndices?: number[];
  lineCellIndices?: number[];
  polyCellIndices?: number[];
  stripCellIndices?: number[];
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
  cellArrays: VtkPointArray[];
  sourceCellCount: number;
  vertCellIndices: number[];
  lineCellIndices: number[];
  polyCellIndices: number[];
  stripCellIndices: number[];
}

export function parseVtkDataset(
  domainType: string,
  content: string,
  options: { surfaceOnly?: boolean } = {},
): VtkPolyGeometry {
  const surfaceOnly = options.surfaceOnly !== false;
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
      parsed = parseUnstructuredGrid(piece, surfaceOnly);
      break;
    case 'Structured_Grid':
      parsed = parseStructuredGrid(piece, surfaceOnly);
      break;
    case 'Rectilinear_Grid':
      parsed = parseRectilinearGrid(piece, surfaceOnly);
      break;
    case 'Image_Data':
      parsed = parseImageData(piece, surfaceOnly);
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
    cellArrays: parsed.cellArrays,
    sourceCellCount: parsed.sourceCellCount,
    vertCellIndices: parsed.vertCellIndices,
    lineCellIndices: parsed.lineCellIndices,
    polyCellIndices: parsed.polyCellIndices,
    stripCellIndices: parsed.stripCellIndices,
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
  const sourceCellCount =
    verts.length + lines.length + polys.length + strips.length;
  return {
    piece,
    points,
    verts,
    lines,
    polys,
    strips,
    pointArrays: readPointArrays(piece, points.length / 3),
    cellArrays: readCellArrays(piece, sourceCellCount),
    sourceCellCount,
    vertCellIndices: verts.map((_, index) => index),
    lineCellIndices: lines.map((_, index) => verts.length + index),
    polyCellIndices: polys.map((_, index) => verts.length + lines.length + index),
    stripCellIndices: strips.map(
      (_, index) => verts.length + lines.length + polys.length + index,
    ),
  };
}

function parseUnstructuredGrid(
  piece: Element,
  surfaceOnly: boolean,
): ParsedPiece {
  const points = readPoints(piece);
  const pointArrays = readPointArrays(piece, points.length / 3);
  const cells = firstElement(piece, 'Cells');
  if (!cells) {
    return {
      piece,
      points,
      verts: [],
      lines: [],
      polys: [],
      strips: [],
      pointArrays,
      cellArrays: [],
      sourceCellCount: 0,
      vertCellIndices: [],
      lineCellIndices: [],
      polyCellIndices: [],
      stripCellIndices: [],
    };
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

  const lists: CellLists = {
    verts: [],
    lines: [],
    polys: [],
    strips: [],
    vertCellIndices: [],
    lineCellIndices: [],
    polyCellIndices: [],
    stripCellIndices: [],
    polyVolumeFlags: [],
  };
  let start = 0;
  for (let cell = 0; cell < offsets.values.length; cell += 1) {
    const end = offsets.values[cell];
    if (!Number.isFinite(end) || end < start || end > connectivity.values.length) {
      throw new VtkDataError('malformed', `Invalid cell offset at index ${cell}`);
    }
    const ids = connectivity.values.slice(start, end);
    start = end;
    const cellType = types.values[cell];
    addUnstructuredCell(cellType, ids, lists, cell);
  }
  const sourceCellCount = offsets.values.length;
  if (surfaceOnly) applySurfaceFilter(lists);
  return {
    piece,
    points,
    ...lists,
    pointArrays,
    cellArrays: readCellArrays(piece, sourceCellCount),
    sourceCellCount,
  };
}

function parseStructuredGrid(piece: Element, surfaceOnly: boolean): ParsedPiece {
  const points = readPoints(piece);
  const dims = extentDimensions(piece);
  const boundary = boundaryCells(
    dims,
    (i, j, k) => pointIndex(dims, i, j, k),
    surfaceOnly,
  );
  return {
    piece,
    points,
    verts: [],
    lines: [],
    polys: boundary.polys,
    strips: [],
    pointArrays: readPointArrays(piece, points.length / 3),
    cellArrays: readCellArrays(piece, boundary.sourceCellCount),
    sourceCellCount: boundary.sourceCellCount,
    vertCellIndices: [],
    lineCellIndices: [],
    polyCellIndices: boundary.polyCellIndices,
    stripCellIndices: [],
  };
}

function parseRectilinearGrid(piece: Element, surfaceOnly: boolean): ParsedPiece {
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
  const boundary = boundaryCells(
    dims,
    (i, j, k) => pointIndex(dims, i, j, k),
    surfaceOnly,
  );
  return {
    piece,
    points,
    verts: [],
    lines: [],
    polys: boundary.polys,
    strips: [],
    pointArrays: readPointArrays(piece, points.length / 3),
    cellArrays: readCellArrays(piece, boundary.sourceCellCount),
    sourceCellCount: boundary.sourceCellCount,
    vertCellIndices: [],
    lineCellIndices: [],
    polyCellIndices: boundary.polyCellIndices,
    stripCellIndices: [],
  };
}

function parseImageData(piece: Element, surfaceOnly: boolean): ParsedPiece {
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
  const boundary = boundaryCells(
    dims,
    (i, j, k) => pointIndex(dims, i, j, k),
    surfaceOnly,
  );
  return {
    piece,
    points,
    verts: [],
    lines: [],
    polys: boundary.polys,
    strips: [],
    pointArrays: readPointArrays(piece, points.length / 3),
    cellArrays: readCellArrays(piece, boundary.sourceCellCount),
    sourceCellCount: boundary.sourceCellCount,
    vertCellIndices: [],
    lineCellIndices: [],
    polyCellIndices: boundary.polyCellIndices,
    stripCellIndices: [],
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
  return readDataArrays(
    firstElement(piece, 'PointData'),
    pointCount,
    IGNORED_POINT_ARRAYS,
  );
}

function readCellArrays(piece: Element, cellCount: number): VtkPointArray[] {
  return readDataArrays(firstElement(piece, 'CellData'), cellCount, new Set());
}

function readDataArrays(
  container: Element | null,
  tupleCount: number,
  ignored: ReadonlySet<string>,
): VtkPointArray[] {
  if (!container || tupleCount <= 0) return [];
  const arrays: VtkPointArray[] = [];
  for (const child of Array.from(container.children)) {
    if (!isElement(child) || child.localName !== 'DataArray') continue;
    const format = (child.getAttribute('format') || 'ascii').trim().toLowerCase();
    if (format && format !== 'ascii') continue;
    try {
      const array = readDataArrayElement(child);
      if (array.values.length === 0) continue;
      if (array.values.length % array.components !== 0) continue;
      if (array.values.length / array.components !== tupleCount) continue;
      // VTK's writers attach normals/TCoords to nearly every dataset; they are
      // rendering bookkeeping rather than physical quantities.
      if (ignored.has((array.name || '').trim().toLowerCase())) continue;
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

interface CellLists {
  verts: number[][];
  lines: number[][];
  polys: number[][];
  strips: number[][];
  vertCellIndices: number[];
  lineCellIndices: number[];
  polyCellIndices: number[];
  stripCellIndices: number[];
  polyVolumeFlags: boolean[];
}

function addUnstructuredCell(
  cellType: number,
  ids: number[],
  out: CellLists,
  cellIndex: number,
): void {
  const addVerts = (cells: number[][]): void => {
    for (const cell of cells) {
      out.verts.push(cell);
      out.vertCellIndices.push(cellIndex);
    }
  };
  const addLines = (cells: number[][]): void => {
    for (const cell of cells) {
      out.lines.push(cell);
      out.lineCellIndices.push(cellIndex);
    }
  };
  const addFaces = (faces: number[][], volumeFace = false): void => {
    for (const face of faces) {
      out.polys.push(face);
      out.polyCellIndices.push(cellIndex);
      out.polyVolumeFlags.push(volumeFace);
    }
  };
  const addStrips = (cells: number[][]): void => {
    for (const cell of cells) {
      out.strips.push(cell);
      out.stripCellIndices.push(cellIndex);
    }
  };
  switch (cellType) {
    case 1: // VTK_VERTEX
    case 2: // VTK_POLY_VERTEX
      if (ids.length > 0) addVerts([[ids[0]]]);
      break;
    case 3: // VTK_LINE
    case 4: // VTK_POLY_LINE
      if (ids.length >= 2) addLines([ids]);
      break;
    case 5: // VTK_TRIANGLE
      addFaces(ids.length >= 3 ? [ids.slice(0, 3)] : [], false);
      break;
    case 6: // VTK_TRIANGLE_STRIP
      if (ids.length >= 3) addStrips([ids]);
      break;
    case 7: // VTK_POLYGON
    case 9: // VTK_QUAD
      addFaces(ids.length >= 3 ? [ids] : [], false);
      break;
    case 8: { // VTK_PIXEL
      if (ids.length >= 4) addFaces([[ids[0], ids[1], ids[3], ids[2]]], false);
      break;
    }
    case 10: { // VTK_TETRA
      if (ids.length >= 4) addFaces(tetrahedronFaces(ids), true);
      break;
    }
    case 11: { // VTK_VOXEL
      if (ids.length >= 8) {
        addFaces(
          [
            [ids[0], ids[1], ids[3], ids[2]],
            [ids[4], ids[6], ids[7], ids[5]],
            [ids[0], ids[4], ids[5], ids[1]],
            [ids[1], ids[5], ids[6], ids[2]],
            [ids[2], ids[6], ids[7], ids[3]],
            [ids[3], ids[7], ids[4], ids[0]],
          ],
          true,
        );
      }
      break;
    }
    case 12: { // VTK_HEXAHEDRON
      if (ids.length >= 8) addFaces(hexahedronFaces(ids), true);
      break;
    }
    case 13: { // VTK_WEDGE
      if (ids.length >= 6) addFaces(wedgeFaces(ids), true);
      break;
    }
    case 14: { // VTK_PYRAMID
      if (ids.length >= 5) addFaces(pyramidFaces(ids), true);
      break;
    }
    case 15: { // VTK_PENTAGONAL_PRISM
      if (ids.length >= 10) addFaces(prismFaces(ids, 5), true);
      break;
    }
    case 16: { // VTK_HEXAGONAL_PRISM
      if (ids.length >= 12) addFaces(prismFaces(ids, 6), true);
      break;
    }
    // Higher-order Lagrange/quadratic cells. Their corner vertices occupy a
    // fixed prefix of the connectivity list (midside, face and volume nodes
    // follow), so linearizing to those corners preserves the topology and
    // makes the cells participate in surface extraction and rendering.
    case 21: // VTK_QUADRATIC_EDGE
      if (ids.length >= 2) addLines([[ids[0], ids[1]]]);
      break;
    case 22: // VTK_QUADRATIC_TRIANGLE
    case 34: // VTK_BIQUADRATIC_TRIANGLE
      if (ids.length >= 3) addFaces([[ids[0], ids[1], ids[2]]], false);
      break;
    case 23: // VTK_QUADRATIC_QUAD
    case 28: // VTK_BIQUADRATIC_QUAD
    case 30: // VTK_QUADRATIC_LINEAR_QUAD
      if (ids.length >= 4) {
        addFaces([[ids[0], ids[1], ids[2], ids[3]]], false);
      }
      break;
    case 24: // VTK_QUADRATIC_TETRA
      if (ids.length >= 4) addFaces(tetrahedronFaces(ids), true);
      break;
    case 25: // VTK_QUADRATIC_HEXAHEDRON
    case 29: // VTK_TRIQUADRATIC_HEXAHEDRON
    case 33: // VTK_BIQUADRATIC_QUADRATIC_HEXAHEDRON
      if (ids.length >= 8) addFaces(hexahedronFaces(ids), true);
      break;
    case 26: // VTK_QUADRATIC_WEDGE
    case 31: // VTK_QUADRATIC_LINEAR_WEDGE
    case 32: // VTK_BIQUADRATIC_QUADRATIC_WEDGE
      if (ids.length >= 6) addFaces(wedgeFaces(ids), true);
      break;
    case 27: // VTK_QUADRATIC_PYRAMID
    case 37: // VTK_TRIQUADRATIC_PYRAMID
      if (ids.length >= 5) addFaces(pyramidFaces(ids), true);
      break;
    default:
      // Unknown or unsupported higher-order cell types are skipped.
      break;
  }
}

/**
 * VTK ExtractSurface-style filter for unstructured grids: faces shared by two
 * (or more) 3D cells are internal and removed; every remaining boundary face
 * keeps its source cell index for cell-data colouring.
 */
function applySurfaceFilter(lists: CellLists): void {
  const faceKey = (ids: number[]): string =>
    [...ids].sort((a, b) => a - b).join(',');
  const counts = new Map<string, number>();
  for (let index = 0; index < lists.polys.length; index += 1) {
    if (!lists.polyVolumeFlags[index]) continue;
    const key = faceKey(lists.polys[index]);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const polys: number[][] = [];
  const cellIndices: number[] = [];
  const flags: boolean[] = [];
  for (let index = 0; index < lists.polys.length; index += 1) {
    const volumeFace = lists.polyVolumeFlags[index];
    if (volumeFace) {
      const key = faceKey(lists.polys[index]);
      if ((counts.get(key) ?? 0) > 1) continue;
    }
    polys.push(lists.polys[index]);
    cellIndices.push(lists.polyCellIndices[index]);
    flags.push(volumeFace);
  }
  lists.polys = polys;
  lists.polyCellIndices = cellIndices;
  lists.polyVolumeFlags = flags;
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

function tetrahedronFaces(ids: number[]): number[][] {
  return [
    [ids[0], ids[2], ids[1]],
    [ids[0], ids[3], ids[2]],
    [ids[0], ids[1], ids[3]],
    [ids[1], ids[2], ids[3]],
  ];
}

function wedgeFaces(ids: number[]): number[][] {
  return [
    [ids[0], ids[1], ids[2]],
    [ids[3], ids[5], ids[4]],
    [ids[0], ids[3], ids[4], ids[1]],
    [ids[1], ids[4], ids[5], ids[2]],
    [ids[2], ids[5], ids[3], ids[0]],
  ];
}

function pyramidFaces(ids: number[]): number[][] {
  return [
    [ids[0], ids[3], ids[2], ids[1]],
    [ids[0], ids[1], ids[4]],
    [ids[1], ids[2], ids[4]],
    [ids[2], ids[3], ids[4]],
    [ids[3], ids[0], ids[4]],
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
  surfaceOnly = true,
): { polys: number[][]; polyCellIndices: number[]; sourceCellCount: number } {
  const polys: number[][] = [];
  const polyCellIndices: number[] = [];
  const [nx, ny, nz] = dims;
  const cellDims: [number, number, number] = [
    Math.max(1, nx - 1),
    Math.max(1, ny - 1),
    Math.max(1, nz - 1),
  ];
  const sourceCellCount = cellDims[0] * cellDims[1] * cellDims[2];
  const planeList = (size: number): number[] => {
    if (size <= 1) return [0];
    if (surfaceOnly) return [0, size - 1];
    return Array.from({ length: size }, (_, index) => index);
  };
  const cellIndex = (ci: number, cj: number, ck: number): number => {
    const x = Math.min(Math.max(ci, 0), cellDims[0] - 1);
    const y = Math.min(Math.max(cj, 0), cellDims[1] - 1);
    const z = Math.min(Math.max(ck, 0), cellDims[2] - 1);
    return x + cellDims[0] * (y + cellDims[1] * z);
  };
  const addQuad = (
    a: number,
    b: number,
    c: number,
    d: number,
    ci: number,
    cj: number,
    ck: number,
  ): void => {
    polys.push([a, b, c, d]);
    polyCellIndices.push(cellIndex(ci, cj, ck));
  };

  // Faces normal to X.
  for (const i of planeList(nx)) {
    if (ny < 2 || nz < 2) continue;
    const ci = nx > 1 ? Math.min(i, nx - 2) : 0;
    for (let k = 0; k < nz - 1; k += 1) {
      for (let j = 0; j < ny - 1; j += 1) {
        addQuad(
          index(i, j, k),
          index(i, j + 1, k),
          index(i, j + 1, k + 1),
          index(i, j, k + 1),
          ci,
          j,
          k,
        );
      }
    }
  }
  // Faces normal to Y.
  for (const j of planeList(ny)) {
    if (nx < 2 || nz < 2) continue;
    const cj = ny > 1 ? Math.min(j, ny - 2) : 0;
    for (let k = 0; k < nz - 1; k += 1) {
      for (let i = 0; i < nx - 1; i += 1) {
        addQuad(
          index(i, j, k),
          index(i, j, k + 1),
          index(i + 1, j, k + 1),
          index(i + 1, j, k),
          i,
          cj,
          k,
        );
      }
    }
  }
  // Faces normal to Z.
  for (const k of planeList(nz)) {
    if (nx < 2 || ny < 2) continue;
    const ck = nz > 1 ? Math.min(k, nz - 2) : 0;
    for (let j = 0; j < ny - 1; j += 1) {
      for (let i = 0; i < nx - 1; i += 1) {
        addQuad(
          index(i, j, k),
          index(i + 1, j, k),
          index(i + 1, j + 1, k),
          index(i, j + 1, k),
          i,
          j,
          ck,
        );
      }
    }
  }
  return { polys, polyCellIndices, sourceCellCount };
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