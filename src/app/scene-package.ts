/**
 * Portable scene archive for the geometry tree.
 *
 * A scene ZIP contains one `scene.json` manifest holding the full serialisable
 * geometry-tree state (folders, all script/reference/PM/sketch/ThreeScene
 * nodes, scripts and base64 model payloads, appearance and hierarchy) plus
 * sequence, folder counter and selection. Runtime OCCT bodies are not stored;
 * they are rebuilt from the scripts after loading.
 */
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import type { TreeSnapshot } from './tree';
import {
  createStoredTreeState,
  parseStoredTreeState,
  type StoredTreeState,
} from './tree-storage';

export const SCENE_PACKAGE_FORMAT = 'mcl-web-scene';
export const SCENE_PACKAGE_VERSION = 1;
export const SCENE_MANIFEST_FILE = 'scene.json';

export interface ScenePackageManifest {
  format: typeof SCENE_PACKAGE_FORMAT;
  version: typeof SCENE_PACKAGE_VERSION;
  app: 'mcl-web-client';
  exportedAt: string;
  tree: StoredTreeState;
}

export type ScenePackageErrorCode =
  | 'archive'
  | 'manifest'
  | 'json'
  | 'format'
  | 'version'
  | 'tree';

export class ScenePackageError extends Error {
  readonly code: ScenePackageErrorCode;

  constructor(code: ScenePackageErrorCode, message: string) {
    super(message);
    this.name = 'ScenePackageError';
    this.code = code;
  }
}

export interface ScenePackageCounts {
  totalNodes: number;
  folderCount: number;
  scriptNodeCount: number;
}

export interface EncodedScenePackage {
  archive: Uint8Array;
  fileName: string;
  manifest: ScenePackageManifest;
  counts: ScenePackageCounts;
  files: string[];
}

export interface DecodedScenePackage {
  state: StoredTreeState;
  manifest: ScenePackageManifest;
  counts: ScenePackageCounts;
  manifestPath: string;
  files: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sceneCounts(state: StoredTreeState): ScenePackageCounts {
  const folderCount = state.nodes.filter((node) => node.type === 'folder').length;
  return {
    totalNodes: state.nodes.length,
    folderCount,
    scriptNodeCount: state.nodes.length - folderCount,
  };
}

function sceneFileName(exportedAt: string): string {
  const stamp = exportedAt.replace(/[:.]/g, '-').replace(/Z$/, '') || 'scene';
  return `scene-${stamp}.zip`;
}

/** Serialise the whole geometry tree into a ZIP scene archive. */
export function encodeScenePackage(
  snapshot: TreeSnapshot,
  options: {
    folderCounter: number;
    selectedNodeIds: string[];
    exportedAt?: string;
  },
): EncodedScenePackage {
  const exportedAt = options.exportedAt ?? new Date().toISOString();
  const state = createStoredTreeState(snapshot, {
    folderCounter: options.folderCounter,
    selectedNodeIds: options.selectedNodeIds,
  });
  const manifest: ScenePackageManifest = {
    format: SCENE_PACKAGE_FORMAT,
    version: SCENE_PACKAGE_VERSION,
    app: 'mcl-web-client',
    exportedAt,
    tree: state,
  };
  const files = {
    [SCENE_MANIFEST_FILE]: strToU8(JSON.stringify(manifest, null, 2)),
  };
  return {
    archive: zipSync(files, { level: 6 }),
    fileName: sceneFileName(exportedAt),
    manifest,
    counts: sceneCounts(state),
    files: [SCENE_MANIFEST_FILE],
  };
}

function normaliseArchivePath(value: string): string {
  let path = value.replace(/\\/g, '/').trim();
  while (path.startsWith('./')) path = path.slice(2);
  return path.replace(/^\/+/, '');
}

/** Parse and validate a scene ZIP archive before touching the live tree. */
export function decodeScenePackage(
  bytes: Uint8Array,
  fileName = 'scene.zip',
): DecodedScenePackage {
  let rawFiles: Record<string, Uint8Array>;
  try {
    rawFiles = unzipSync(bytes);
  } catch (error) {
    throw new ScenePackageError(
      'archive',
      `"${fileName}" is not a readable ZIP archive: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  const entries = Object.entries(rawFiles)
    .map(([rawPath, content]) => ({
      path: normaliseArchivePath(rawPath),
      content,
    }))
    .filter((entry) => entry.path.length > 0 && !entry.path.endsWith('/'));
  const manifests = entries.filter(
    (entry) => entry.path.split('/').pop()?.toLowerCase() === SCENE_MANIFEST_FILE,
  );
  if (manifests.length === 0) {
    throw new ScenePackageError(
      'manifest',
      `The archive "${fileName}" contains no ${SCENE_MANIFEST_FILE} scene manifest.`,
    );
  }
  if (manifests.length > 1) {
    throw new ScenePackageError(
      'manifest',
      `The archive "${fileName}" contains more than one ${SCENE_MANIFEST_FILE} manifest.`,
    );
  }
  const manifestEntry = manifests[0];
  let parsed: unknown;
  try {
    parsed = JSON.parse(strFromU8(manifestEntry.content)) as unknown;
  } catch (error) {
    throw new ScenePackageError(
      'json',
      `The scene manifest is not valid JSON: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  if (!isRecord(parsed)) {
    throw new ScenePackageError('manifest', 'The scene manifest is not an object.');
  }
  if (parsed.format !== SCENE_PACKAGE_FORMAT) {
    throw new ScenePackageError(
      'format',
      `The archive "${fileName}" is not a ${SCENE_PACKAGE_FORMAT} scene package.`,
    );
  }
  if (parsed.version !== SCENE_PACKAGE_VERSION) {
    throw new ScenePackageError(
      'version',
      `Unsupported scene package version: ${String(parsed.version)}.`,
    );
  }
  if (!isRecord(parsed.tree)) {
    throw new ScenePackageError('tree', 'The scene manifest contains no tree state.');
  }
  const state = parseStoredTreeState(JSON.stringify(parsed.tree));
  if (!state) {
    throw new ScenePackageError(
      'tree',
      'The scene manifest contains an invalid geometry-tree state.',
    );
  }
  const manifest: ScenePackageManifest = {
    format: SCENE_PACKAGE_FORMAT,
    version: SCENE_PACKAGE_VERSION,
    app: 'mcl-web-client',
    exportedAt: typeof parsed.exportedAt === 'string' ? parsed.exportedAt : '',
    tree: state,
  };
  return {
    state,
    manifest,
    counts: sceneCounts(state),
    manifestPath: manifestEntry.path,
    files: entries.map((entry) => entry.path),
  };
}