/**
 * PM node tree packages (`.mst` + flat PM JSON files).
 *
 * The scene description is a single-root JSON tree. Collection/root nodes
 * point at one JSON file each, while `param_model_data` nodes point at the PM
 * FeatureCollection that becomes a PM node in the client. Import accepts ZIP
 * or `.tar.gz`; export always produces a ZIP.
 */
import {
  gunzipSync,
  strToU8,
  unzipSync,
  zipSync,
} from 'fflate';

export type PmTreeErrorCode =
  | 'archive'
  | 'format'
  | 'mst'
  | 'path'
  | 'pm';

export class PmTreeError extends Error {
  readonly code: PmTreeErrorCode;

  constructor(code: PmTreeErrorCode, message: string) {
    super(message);
    this.name = 'PmTreeError';
    this.code = code;
  }
}

export interface PmTreeImportNode {
  kind: 'folder' | 'pm';
  name: string;
  /** Relative file path declared by the `.mst` node. */
  path: string;
  /** PM FeatureCollection source for `kind: 'pm'`. */
  script?: string;
  children: PmTreeImportNode[];
}

export interface PmTreeImportResult {
  root: PmTreeImportNode;
  rootName: string;
  mstPath: string;
  pmCount: number;
  folderCount: number;
}

export interface PmTreeExportNode {
  kind: 'folder' | 'pm';
  name: string;
  script?: string;
  children: PmTreeExportNode[];
}

export interface PmTreeExportResult {
  archive: Uint8Array;
  fileName: string;
  /** The generated `scene.mst` object, exposed for tests/callers. */
  mst: Record<string, unknown>;
  files: string[];
}

const textDecoder = new TextDecoder('utf-8');
const textEncoder = new TextEncoder();

function decodeText(bytes: Uint8Array): string {
  return textDecoder.decode(bytes);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normaliseArchivePath(value: string): string {
  let path = value.replace(/\\/g, '/').trim();
  while (path.startsWith('./')) path = path.slice(2);
  path = path.replace(/^\/+|\/+$/g, '');
  if (!path) throw new PmTreeError('archive', 'The archive contains an empty file path');
  const segments = path.split('/');
  if (segments.some((segment) => segment === '..' || segment === '')) {
    throw new PmTreeError('archive', `Unsafe archive path: ${value}`);
  }
  return segments.join('/');
}

function dirname(path: string): string {
  const index = path.lastIndexOf('/');
  return index < 0 ? '' : path.slice(0, index);
}

function joinPath(base: string, child: string): string {
  return normaliseArchivePath(base ? `${base}/${child}` : child);
}

function basename(path: string): string {
  const index = path.lastIndexOf('/');
  return index < 0 ? path : path.slice(index + 1);
}

function stemOf(path: string): string {
  const name = basename(path);
  return name.replace(/\.[^.]+$/, '');
}

function readOctal(header: Uint8Array, offset: number, length: number): number {
  if (header[offset] & 0x80) {
    let value = 0;
    for (let index = 1; index < length; index += 1) {
      value = value * 256 + header[offset + index];
    }
    return value;
  }
  let text = '';
  for (let index = 0; index < length; index += 1) {
    const byte = header[offset + index];
    if (byte === 0 || byte === 0x20) break;
    text += String.fromCharCode(byte);
  }
  const value = Number.parseInt(text || '0', 8);
  return Number.isFinite(value) ? value : 0;
}

function readTarString(header: Uint8Array, offset: number, length: number): string {
  let end = offset;
  while (end < offset + length && header[end] !== 0) end += 1;
  return decodeText(header.slice(offset, end)).trim();
}

function parsePaxExtended(data: Uint8Array): Record<string, string> {
  const result: Record<string, string> = {};
  const text = decodeText(data);
  let cursor = 0;
  while (cursor < text.length) {
    const space = text.indexOf(' ', cursor);
    if (space < 0) break;
    const length = Number.parseInt(text.slice(cursor, space), 10);
    if (!Number.isFinite(length) || length <= 0) break;
    const record = text.slice(space + 1, cursor + length).replace(/\n$/, '');
    const equals = record.indexOf('=');
    if (equals > 0) result[record.slice(0, equals)] = record.slice(equals + 1);
    cursor += length;
  }
  return result;
}

/** Minimal USTAR / GNU / PAX tar reader used for `.tar.gz` imports. */
function parseTar(bytes: Uint8Array): Record<string, Uint8Array> {
  const files: Record<string, Uint8Array> = {};
  let offset = 0;
  let pendingPath: string | null = null;
  let pendingSize: number | null = null;
  while (offset + 512 <= bytes.length) {
    const header = bytes.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const name = readTarString(header, 0, 100);
    const prefix = readTarString(header, 345, 155);
    const type = String.fromCharCode(header[156] || 0);
    const size = pendingSize ?? readOctal(header, 124, 12);
    const dataStart = offset + 512;
    const dataEnd = dataStart + size;
    if (dataEnd > bytes.length) {
      throw new PmTreeError('archive', 'The tar archive is truncated');
    }
    const data = bytes.subarray(dataStart, dataEnd);
    if (type === 'L') {
      pendingPath = decodeText(data).replace(/\0.*$/s, '');
    } else if (type === 'x') {
      const pax = parsePaxExtended(data);
      if (pax.path) pendingPath = pax.path;
      if (pax.size && Number.isFinite(Number(pax.size))) pendingSize = Number(pax.size);
    } else if (type === 'g') {
      // Global PAX metadata does not carry a file.
    } else if (type === '0' || type === '\0') {
      const rawPath = pendingPath ?? (prefix ? `${prefix}/${name}` : name);
      const path = normaliseArchivePath(rawPath);
      files[path] = data.slice();
      pendingPath = null;
      pendingSize = null;
    } else if (type !== '5') {
      // Links and device entries are irrelevant to a PM tree package.
    } else {
      pendingPath = null;
      pendingSize = null;
    }
    offset = dataStart + Math.ceil(size / 512) * 512;
  }
  return files;
}

function unpackArchive(bytes: Uint8Array, fileName: string): Record<string, Uint8Array> {
  if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b) {
    try {
      return unzipSync(bytes);
    } catch (error) {
      throw new PmTreeError(
        'archive',
        `Could not read the ZIP archive: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
    try {
      return parseTar(gunzipSync(bytes));
    } catch (error) {
      if (error instanceof PmTreeError) throw error;
      throw new PmTreeError(
        'archive',
        `Could not read the tar.gz archive: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  if (/\.tar$/i.test(fileName)) return parseTar(bytes);
  throw new PmTreeError(
    'archive',
    'Unsupported archive. Choose a .zip, .tar.gz or .tgz file.',
  );
}

interface ParsedMstNode {
  kind: 'folder' | 'pm';
  name: string;
  path: string;
  children: ParsedMstNode[];
}

function parseMstNode(
  raw: unknown,
  isRoot: boolean,
  paths: Set<string>,
): ParsedMstNode {
  if (!isRecord(raw)) throw new PmTreeError('mst', 'The .mst tree contains a non-object node');
  const type = raw.type;
  if (typeof type !== 'string') {
    throw new PmTreeError('mst', 'A .mst node has no "type"');
  }
  if ((isRoot && type !== 'root') || (!isRoot && type === 'root')) {
    throw new PmTreeError('mst', 'The PM tree must have exactly one root node');
  }
  const kind = type === 'param_model_data'
    ? 'pm'
    : type === 'collection' || type === 'root'
      ? 'folder'
      : null;
  if (!kind) {
    throw new PmTreeError('mst', `Unsupported PM tree node type: ${type}`);
  }
  const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : stemOf(String(raw.path ?? 'node'));
  if (!name) throw new PmTreeError('mst', 'A .mst node has no name');
  if (typeof raw.path !== 'string' || !raw.path.trim()) {
    throw new PmTreeError('path', `Node "${name}" has no path`);
  }
  const path = normaliseArchivePath(raw.path);
  const lookup = path.toLowerCase();
  if (paths.has(lookup)) {
    throw new PmTreeError('path', `Duplicate PM tree file path: ${path}`);
  }
  paths.add(lookup);
  const rawChildren = raw.children;
  if (rawChildren !== undefined && !Array.isArray(rawChildren)) {
    throw new PmTreeError('mst', `Node "${name}" has invalid children`);
  }
  return {
    kind,
    name,
    path,
    children: (rawChildren ?? []).map((child) => parseMstNode(child, false, paths)),
  };
}

/**
 * Decode a ZIP / tar.gz PM tree package. The `.mst` file stores the hierarchy;
 * PM node files are read verbatim and must contain a JSON object.
 */
export function decodePmTreeArchive(
  bytes: Uint8Array,
  fileName = 'pm-tree.zip',
): PmTreeImportResult {
  const rawFiles = unpackArchive(bytes, fileName);
  const files = new Map<string, Uint8Array>();
  for (const [rawPath, content] of Object.entries(rawFiles)) {
    if (!content || content.length === 0) continue;
    let path: string;
    try {
      path = normaliseArchivePath(rawPath);
    } catch {
      continue;
    }
    if (path.endsWith('/')) continue;
    files.set(path, content);
  }
  const mstEntries = [...files.keys()].filter((path) => /\.mst$/i.test(path));
  if (mstEntries.length === 0) {
    throw new PmTreeError('mst', 'The archive contains no .mst PM tree file');
  }
  if (mstEntries.length > 1) {
    throw new PmTreeError('mst', 'The archive contains more than one .mst file');
  }
  const mstPath = mstEntries[0];
  let parsed: unknown;
  try {
    parsed = JSON.parse(decodeText(files.get(mstPath)!)) as unknown;
  } catch (error) {
    throw new PmTreeError(
      'mst',
      `The .mst file is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const paths = new Set<string>();
  const root = parseMstNode(parsed, true, paths);
  const baseDir = dirname(mstPath);
  const byBasename = new Map<string, string[]>();
  for (const path of files.keys()) {
    const key = basename(path).toLowerCase();
    const list = byBasename.get(key) ?? [];
    list.push(path);
    byBasename.set(key, list);
  }

  const resolveFile = (declaredPath: string): string | null => {
    const candidates = [joinPath(baseDir, declaredPath), declaredPath];
    for (const candidate of candidates) {
      if (files.has(candidate)) return candidate;
    }
    const matches = byBasename.get(basename(declaredPath).toLowerCase()) ?? [];
    return matches.length === 1 ? matches[0] : null;
  };

  let pmCount = 0;
  let folderCount = 0;
  const build = (node: ParsedMstNode): PmTreeImportNode => {
    if (node.kind === 'folder') {
      folderCount += 1;
      return {
        kind: 'folder',
        name: node.name,
        path: node.path,
        children: node.children.map(build),
      };
    }
    const resolved = resolveFile(node.path);
    if (!resolved) {
      throw new PmTreeError('path', `PM node file not found: ${node.path}`);
    }
    const script = decodeText(files.get(resolved)!);
    let document: unknown;
    try {
      document = JSON.parse(script) as unknown;
    } catch (error) {
      throw new PmTreeError(
        'pm',
        `PM node "${node.name}" is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (!isRecord(document)) {
      throw new PmTreeError('pm', `PM node "${node.name}" must be a JSON object`);
    }
    pmCount += 1;
    return {
      kind: 'pm',
      name: node.name,
      path: node.path,
      script,
      children: [],
    };
  };
  const importedRoot = build(root);
  return {
    root: importedRoot,
    rootName: importedRoot.name,
    mstPath,
    pmCount,
    folderCount,
  };
}

function safeStem(name: string): string {
  let stem = (name.trim() || 'node').replace(/\.json$/i, '');
  stem = stem
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/[. ]+$/g, '')
    .trim();
  return (stem || 'node').slice(0, 120);
}

function folderDocument(name: string, root: boolean): string {
  return JSON.stringify(
    {
      type: 'FeatureCollection',
      features: [],
      name,
      data_type: root ? 'root' : 'collection',
      time_stamp: Math.floor(Date.now() / 1000),
      properties_map: {},
      color: [117, 152, 176, 0],
      global_color: false,
    },
    null,
    2,
  );
}

/**
 * Serialize a PM-only tree to a flat ZIP package. Folders are kept even when
 * they have no PM descendants; non-folder/non-PM nodes are never supplied by
 * App. File paths are unique even when node names repeat.
 */
export function encodePmTreeZip(root: PmTreeExportNode): PmTreeExportResult {
  if (root.kind !== 'folder') {
    throw new PmTreeError('format', 'The PM tree root must be a folder');
  }
  const files: Record<string, Uint8Array> = {};
  const usedPaths = new Set<string>();
  const uniquePath = (base: string): string => {
    let candidate = `${base}.json`;
    let suffix = 1;
    while (usedPaths.has(candidate.toLowerCase())) {
      candidate = `${base}_${suffix}.json`;
      suffix += 1;
    }
    usedPaths.add(candidate.toLowerCase());
    return candidate;
  };

  const writeNode = (node: PmTreeExportNode, isRoot: boolean): Record<string, unknown> => {
    if (node.kind !== 'folder' && node.kind !== 'pm') {
      throw new PmTreeError('format', `Unsupported PM tree node: ${String(node.kind)}`);
    }
    const path = isRoot ? uniquePath('root') : uniquePath(safeStem(node.name));
    if (node.kind === 'folder') {
      files[path] = strToU8(folderDocument(node.name, isRoot));
      return {
        name: node.name,
        type: isRoot ? 'root' : 'collection',
        class: 'SceneNodeCollection',
        properties: {},
        path,
        data: true,
        children: node.children.map((child) => writeNode(child, false)),
      };
    }
    if (typeof node.script !== 'string') {
      throw new PmTreeError('pm', `PM node "${node.name}" has no script`);
    }
    try {
      const document = JSON.parse(node.script) as unknown;
      if (!isRecord(document)) throw new Error('the root is not an object');
    } catch (error) {
      throw new PmTreeError(
        'pm',
        `PM node "${node.name}" is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    files[path] = textEncoder.encode(node.script);
    return {
      name: node.name,
      type: 'param_model_data',
      class: 'SceneNode',
      properties: {},
      path,
      data: true,
      children: [],
    };
  };

  const mst = writeNode(root, true);
  const mstPath = 'scene.mst';
  files[mstPath] = strToU8(JSON.stringify(mst, null, 2));
  const archive = zipSync(files, { level: 6 });
  return {
    archive,
    fileName: `${safeStem(root.name)}.zip`,
    mst,
    files: Object.keys(files).sort(),
  };
}