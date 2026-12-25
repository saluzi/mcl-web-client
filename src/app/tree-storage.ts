/**
 * Browser-local persistence for the geometry tree.
 *
 * Only the authored node data is stored: ids, hierarchy, scripts, colours,
 * opacity, visibility and folder expansion. Runtime OCCT bodies have no JSON
 * representation and are rebuilt from the scripts after a reload (geometry,
 * reference-model and sketch nodes synchronously, PM nodes through the
 * evaluation service).
 */
import {
  NODE_COLORS,
  type FolderNode,
  type ScriptNode,
  type TreeSnapshot,
  type TreeNode,
} from './tree';

export const TREE_STORAGE_KEY = 'mcl_web_tree_state';
export const TREE_STORAGE_VERSION = 1;

export interface StoredTreeFolder {
  id: string;
  type: 'folder';
  name: string;
  parentId: string | null;
  expanded: boolean;
  visible: boolean;
}

export interface StoredTreeScriptNode {
  id: string;
  type: ScriptNode['type'];
  name: string;
  parentId: string | null;
  script: string;
  color: string;
  opacity: number;
  visible: boolean;
  /** Per-primitive colour overrides keyed by the 0-based primitive index. */
  primitiveColors?: Record<string, string>;
  /** PM nodes: base URL of the service that owns the root creator. */
  pmServiceUrl?: string | null;
  /** ThreeScene reference nodes: root scale and source up axis. */
  threeScale?: number;
  threeUpAxis?: 'y' | 'z';
}

export type StoredTreeNode = StoredTreeFolder | StoredTreeScriptNode;

export interface StoredTreeState {
  version: typeof TREE_STORAGE_VERSION;
  sequence: number;
  folderCounter: number;
  selectedNodeIds: string[];
  nodes: StoredTreeNode[];
}

const SCRIPT_TYPES = new Set<ScriptNode['type']>([
  'geometry',
  'reference',
  'pm',
  'sketch',
  'jsketch',
  'three-scene',
  'three-model',
  'vtk-model',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNodeType(value: unknown): value is TreeNode['type'] {
  return value === 'folder' || SCRIPT_TYPES.has(value as ScriptNode['type']);
}

function clampOpacity(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(1, Math.max(0, value))
    : 1;
}

/** Validate primitive colour overrides; invalid entries are dropped. */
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

/** Serializable, body-free copy of the tree. */
export function createStoredTreeState(
  snapshot: TreeSnapshot,
  options: { folderCounter: number; selectedNodeIds: string[] },
): StoredTreeState {
  const nodes: StoredTreeNode[] = snapshot.nodes.map((node) => {
    if (node.type === 'folder') {
      return {
        id: node.id,
        type: 'folder',
        name: node.name,
        parentId: node.parentId,
        expanded: node.expanded,
        visible: node.visible,
      };
    }
    return {
      id: node.id,
      type: node.type,
      name: node.name,
      parentId: node.parentId,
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
  });
  return {
    version: TREE_STORAGE_VERSION,
    sequence: snapshot.sequence,
    folderCounter: Math.max(0, Math.floor(options.folderCounter)),
    selectedNodeIds: options.selectedNodeIds.filter((id) =>
      nodes.some((node) => node.id === id),
    ),
    nodes,
  };
}

/** Parse and sanitise localStorage content; returns null for unknown data. */
export function parseStoredTreeState(raw: string | null): StoredTreeState | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
  if (!isRecord(parsed) || parsed.version !== TREE_STORAGE_VERSION) return null;
  if (!Array.isArray(parsed.nodes)) return null;

  const nodes: StoredTreeNode[] = [];
  const seen = new Set<string>();
  for (const rawNode of parsed.nodes) {
    if (!isRecord(rawNode)) continue;
    const id = typeof rawNode.id === 'string' ? rawNode.id.trim() : '';
    const name = typeof rawNode.name === 'string' ? rawNode.name : '';
    if (!id || !name.trim() || seen.has(id) || !isNodeType(rawNode.type)) continue;
    const parentId =
      typeof rawNode.parentId === 'string' && rawNode.parentId.trim()
        ? rawNode.parentId
        : null;
    const visible = rawNode.visible !== false;
    seen.add(id);
    if (rawNode.type === 'folder') {
      nodes.push({
        id,
        type: 'folder',
        name,
        parentId,
        expanded: rawNode.expanded !== false,
        visible,
      });
    } else {
      if (typeof rawNode.script !== 'string') continue;
      nodes.push({
        id,
        type: rawNode.type,
        name,
        parentId,
        script: rawNode.script,
        color:
          typeof rawNode.color === 'string' && rawNode.color.trim()
            ? rawNode.color
            : NODE_COLORS[0],
        opacity: clampOpacity(rawNode.opacity),
        visible,
        primitiveColors: readPrimitiveColors(rawNode.primitiveColors),
        ...(rawNode.type === 'pm'
          ? {
              pmServiceUrl:
                typeof rawNode.pmServiceUrl === 'string' &&
                rawNode.pmServiceUrl.trim()
                  ? rawNode.pmServiceUrl.trim()
                  : null,
            }
          : {}),
        ...(rawNode.type === 'three-scene'
          ? {
              threeScale:
                typeof rawNode.threeScale === 'number' &&
                Number.isFinite(rawNode.threeScale) &&
                rawNode.threeScale > 0
                  ? rawNode.threeScale
                  : 1,
              threeUpAxis: rawNode.threeUpAxis === 'z' ? 'z' : 'y',
            }
          : {}),
      });
    }
  }
  if (nodes.length === 0) {
    return {
      version: TREE_STORAGE_VERSION,
      sequence: 0,
      folderCounter: 0,
      selectedNodeIds: [],
      nodes: [],
    };
  }

  const byId = new Map(nodes.map((node) => [node.id, node]));
  // Orphans and cycles would make part of the tree unreachable or recurse
  // forever; promote such nodes to the root instead of rejecting the state.
  for (const node of nodes) {
    const visited = new Set<string>([node.id]);
    let parentId = node.parentId;
    while (parentId) {
      const parent = byId.get(parentId);
      if (!parent || parent.type !== 'folder' || visited.has(parentId)) {
        node.parentId = null;
        break;
      }
      visited.add(parentId);
      parentId = parent.parentId;
    }
  }

  let sequence =
    typeof parsed.sequence === 'number' && Number.isFinite(parsed.sequence)
      ? Math.max(0, Math.floor(parsed.sequence))
      : 0;
  for (const node of nodes) {
    const match = /^node-(\d+)$/.exec(node.id);
    if (match) sequence = Math.max(sequence, Number(match[1]));
  }
  const folderCounter =
    typeof parsed.folderCounter === 'number' && Number.isFinite(parsed.folderCounter)
      ? Math.max(0, Math.floor(parsed.folderCounter))
      : 0;
  const selectedNodeIds = Array.isArray(parsed.selectedNodeIds)
    ? parsed.selectedNodeIds.filter(
        (id): id is string => typeof id === 'string' && byId.has(id),
      )
    : [];

  return {
    version: TREE_STORAGE_VERSION,
    sequence,
    folderCounter,
    selectedNodeIds: [...new Set(selectedNodeIds)],
    nodes,
  };
}

/** Rebuild a tree snapshot; body ids are intentionally empty until re-evaluated. */
export function storedTreeToSnapshot(state: StoredTreeState): TreeSnapshot {
  return {
    nodes: state.nodes.map((node): TreeNode => {
      if (node.type === 'folder') {
        return {
          ...node,
        } satisfies FolderNode;
      }
      if (node.type === 'pm') {
        return {
          id: node.id,
          type: 'pm',
          name: node.name,
          parentId: node.parentId,
          script: node.script,
          color: node.color,
          opacity: node.opacity,
          visible: node.visible,
          bodyIds: [],
          primitiveVisible: {},
          primitiveColors: { ...(node.primitiveColors ?? {}) },
          pmPrimitiveColors: {},
          serviceUrl: node.pmServiceUrl ?? null,
        } satisfies ScriptNode;
      }
      if (node.type === 'three-scene') {
        return {
          id: node.id,
          type: 'three-scene',
          name: node.name,
          parentId: node.parentId,
          script: node.script,
          color: node.color,
          opacity: node.opacity,
          visible: node.visible,
          bodyIds: [],
          primitiveVisible: {},
          primitiveColors: { ...(node.primitiveColors ?? {}) },
          pmPrimitiveColors: {},
          threeScale: node.threeScale ?? 1,
          threeUpAxis: node.threeUpAxis ?? 'y',
        } satisfies ScriptNode;
      }
      return {
        id: node.id,
        type: node.type,
        name: node.name,
        parentId: node.parentId,
        script: node.script,
        color: node.color,
        opacity: node.opacity,
        visible: node.visible,
        bodyIds: [],
        primitiveVisible: {},
        primitiveColors: { ...(node.primitiveColors ?? {}) },
        pmPrimitiveColors: {},
      } satisfies ScriptNode;
    }),
    sequence: state.sequence,
  };
}