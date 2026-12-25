/**
 * Portable workspace representation of geometry-tree nodes.
 *
 * A script node is one JSON document. A folder is a directory containing a
 * `folder.json` manifest plus one entry per child, which preserves hierarchy
 * and ordering while keeping every node independently readable. Reference
 * model nodes are deliberately not serialised.
 */
import type { TreeNode } from './tree';

export const WORKSPACE_TREE_FORMAT = 'mcl-web-geometry-tree';
export const WORKSPACE_TREE_VERSION = 1;
export const WORKSPACE_FOLDER_MANIFEST = 'folder.json';

export type WorkspaceNodeKind =
  | 'geometry'
  | 'pm'
  | 'sketch'
  | 'jsketch'
  | 'three-scene'
  | 'three-model'
  | 'vtk-model';

export interface WorkspaceNodeDocument {
  format: typeof WORKSPACE_TREE_FORMAT;
  version: typeof WORKSPACE_TREE_VERSION;
  kind: WorkspaceNodeKind;
  name: string;
  script: string;
  color: string;
  opacity: number;
  visible: boolean;
  /** Per-primitive colour overrides keyed by the 0-based primitive index. */
  primitiveColors?: Record<string, string>;
  pmServiceUrl?: string | null;
  /** ThreeScene reference nodes: root scale and source up axis. */
  threeScale?: number;
  threeUpAxis?: 'y' | 'z';
}

export interface WorkspaceFolderChild {
  /** Display name (the folder manifest keeps it even if the entry is suffixed). */
  name: string;
  /** Actual file or directory name inside the folder. */
  entry: string;
  kind: 'node' | 'folder';
}

export interface WorkspaceFolderManifest {
  format: typeof WORKSPACE_TREE_FORMAT;
  version: typeof WORKSPACE_TREE_VERSION;
  kind: 'folder';
  name: string;
  visible: boolean;
  expanded: boolean;
  children: WorkspaceFolderChild[];
}

export type LoadedWorkspaceNode =
  | {
      kind: 'folder';
      name: string;
      visible: boolean;
      expanded: boolean;
      children: LoadedWorkspaceNode[];
    }
  | { kind: 'node'; document: WorkspaceNodeDocument };

export class WorkspaceTreeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WorkspaceTreeError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function clampOpacity(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(1, Math.max(0, value))
    : 1;
}

function readPrimitiveColors(value: unknown): Record<string, string> {
  if (!isRecord(value)) return {};
  const colors: Record<string, string> = {};
  for (const [key, color] of Object.entries(value)) {
    if (!/^\d+$/.test(key)) continue;
    if (typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color.trim())) continue;
    colors[key] = color.trim();
  }
  return colors;
}

export function isWorkspaceNodeKind(value: unknown): value is WorkspaceNodeKind {
  return (
    value === 'geometry' ||
    value === 'pm' ||
    value === 'sketch' ||
    value === 'jsketch' ||
    value === 'three-scene' ||
    value === 'three-model' ||
    value === 'vtk-model'
  );
}

/** Serialise one non-folder node; reference nodes return null. */
export function toWorkspaceNodeDocument(node: TreeNode): WorkspaceNodeDocument | null {
  if (node.type === 'folder' || node.type === 'reference') return null;
  return {
    format: WORKSPACE_TREE_FORMAT,
    version: WORKSPACE_TREE_VERSION,
    kind: node.type,
    name: node.name,
    script: node.script,
    color: node.color,
    opacity: node.opacity,
    visible: node.visible,
    ...(Object.keys(node.primitiveColors).length > 0
      ? { primitiveColors: { ...node.primitiveColors } }
      : {}),
    ...(node.type === 'pm' ? { pmServiceUrl: node.serviceUrl } : {}),
    ...(node.type === 'three-scene'
      ? { threeScale: node.threeScale, threeUpAxis: node.threeUpAxis }
      : {}),
  };
}

export function parseWorkspaceNodeDocument(
  source: string,
  fallbackName: string,
): WorkspaceNodeDocument {
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch (error) {
    throw new WorkspaceTreeError(
      `Invalid JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!isRecord(parsed)) throw new WorkspaceTreeError('The node document is not an object');
  if (parsed.format !== WORKSPACE_TREE_FORMAT || parsed.version !== WORKSPACE_TREE_VERSION) {
    throw new WorkspaceTreeError('Not a supported geometry-tree node document');
  }
  if (!isWorkspaceNodeKind(parsed.kind)) {
    throw new WorkspaceTreeError(`Unsupported node kind: ${String(parsed.kind)}`);
  }
  const name = readString(parsed.name) || fallbackName;
  if (!name) throw new WorkspaceTreeError('The node has no name');
  if (typeof parsed.script !== 'string') {
    throw new WorkspaceTreeError('The node has no script');
  }
  return {
    format: WORKSPACE_TREE_FORMAT,
    version: WORKSPACE_TREE_VERSION,
    kind: parsed.kind,
    name,
    script: parsed.script,
    color:
      typeof parsed.color === 'string' && parsed.color.trim()
        ? parsed.color
        : '#6f8cff',
    opacity: clampOpacity(parsed.opacity),
    visible: parsed.visible !== false,
    primitiveColors: readPrimitiveColors(parsed.primitiveColors),
    ...(parsed.kind === 'pm'
      ? {
          pmServiceUrl:
            typeof parsed.pmServiceUrl === 'string' && parsed.pmServiceUrl.trim()
              ? parsed.pmServiceUrl.trim()
              : null,
        }
      : {}),
    ...(parsed.kind === 'three-scene'
      ? {
          threeScale:
            typeof parsed.threeScale === 'number' &&
            Number.isFinite(parsed.threeScale) &&
            parsed.threeScale > 0
              ? parsed.threeScale
              : 1,
          threeUpAxis: parsed.threeUpAxis === 'z' ? 'z' : 'y',
        }
      : {}),
  };
}

function safeEntryName(value: unknown): string | null {
  const name = readString(value);
  if (!name || name === '.' || name === '..' || /[\\/:]/.test(name)) return null;
  return name;
}

export function parseWorkspaceFolderManifest(
  source: string,
  fallbackName: string,
): WorkspaceFolderManifest {
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch (error) {
    throw new WorkspaceTreeError(
      `Invalid folder manifest JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!isRecord(parsed)) throw new WorkspaceTreeError('The folder manifest is not an object');
  if (
    parsed.format !== WORKSPACE_TREE_FORMAT ||
    parsed.version !== WORKSPACE_TREE_VERSION ||
    parsed.kind !== 'folder'
  ) {
    throw new WorkspaceTreeError('Not a supported geometry-tree folder manifest');
  }
  const name = readString(parsed.name) || fallbackName;
  if (!name) throw new WorkspaceTreeError('The folder has no name');
  const children: WorkspaceFolderChild[] = [];
  if (!Array.isArray(parsed.children)) {
    throw new WorkspaceTreeError('The folder manifest has no children array');
  }
  for (const [index, raw] of parsed.children.entries()) {
    if (!isRecord(raw)) {
      throw new WorkspaceTreeError(`Folder child ${index + 1} is not an object`);
    }
    const entry = safeEntryName(raw.entry);
    if (!entry) {
      throw new WorkspaceTreeError(`Folder child ${index + 1} has an invalid entry name`);
    }
    if (raw.kind !== 'node' && raw.kind !== 'folder') {
      throw new WorkspaceTreeError(`Folder child ${index + 1} has an invalid kind`);
    }
    children.push({
      name: readString(raw.name) || entry,
      entry,
      kind: raw.kind,
    });
  }
  return {
    format: WORKSPACE_TREE_FORMAT,
    version: WORKSPACE_TREE_VERSION,
    kind: 'folder',
    name,
    visible: parsed.visible !== false,
    expanded: parsed.expanded !== false,
    children,
  };
}

/** Strip characters that are awkward in both Windows and POSIX file names. */
export function safeWorkspaceName(value: string, fallback = 'node'): string {
  const cleaned = String(value ?? '')
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '_')
    .replace(/^[. ]+|[. ]+$/g, '')
    .trim()
    .slice(0, 80);
  return cleaned || fallback;
}

/** Pick a name that does not collide with an existing sibling. */
export function uniqueWorkspaceName(
  existing: ReadonlySet<string>,
  base: string,
  extension = '',
): string {
  const safe = safeWorkspaceName(base);
  const lower = safe.toLowerCase();
  const lowerExtension = extension.toLowerCase();
  let stem = safe;
  let suffix = '';
  if (extension) {
    if (lower.endsWith(lowerExtension)) {
      stem = safe.slice(0, -extension.length);
      suffix = safe.slice(-extension.length);
    } else {
      suffix = extension;
    }
  }
  let candidate = `${stem}${suffix}`;
  let counter = 1;
  while (existing.has(candidate)) {
    candidate = `${stem}-${counter}${suffix}`;
    counter += 1;
  }
  return candidate;
}