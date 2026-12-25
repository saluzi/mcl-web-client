/**
 * Geometry tree model. Folders only organise the structure; script nodes own a
 * source document, a display colour, visibility state and the list of
 * primitives produced by the last successful evaluation.
 *
 * Script node kinds share the same body/visibility behaviour:
 * - `geometry` runs a JavaScript/OCCT script in the browser.
 * - `reference` stores an uploaded BREP/STEP/IGES/STL file in its script and
 *   rebuilds it locally through the geometry kernel.
 * - `pm` sends a JSON script to the remote PM service and receives BREP.
 * - `sketch` stores a PlaneGCS sketch document.
 * - `jsketch` stores a native JSketcher SketchFormat_V3 document.
 * - `three-scene` stores a Three.js `createScene()` script rendered as a
 *   display-only THREE.Group; it never enters the OCCT body table.
 * - `three-model` stores a model file (glTF/GLB, OBJ, PLY, 3MF, FBX, 3DM,
 *   USD/USDZ or Collada DAE) loaded through three.js loaders into a
 *   display-only THREE.Group, outside the OCCT body table.
 * - `vtk-model` stores a VTK XML dataset/multiblock file (VTP/VTU/VTS/VTI/VTM)
 *   parsed with the VTK XML parser and rendered by three.js in a display-only
 *   reference group, outside the OCCT body table.
 */

export interface FolderNode {
  id: string;
  type: 'folder';
  name: string;
  parentId: string | null;
  expanded: boolean;
  visible: boolean;
}

interface ScriptNodeBase {
  id: string;
  name: string;
  parentId: string | null;
  script: string;
  color: string;
  /** Body-surface opacity in [0, 1]; 1 is fully opaque. */
  opacity: number;
  visible: boolean;
  /** Body ids created by the last successful evaluation of `script`. */
  bodyIds: string[];
  /** Per-primitive visibility, keyed by body id. */
  primitiveVisible: Record<string, boolean>;
  /**
   * User colour overrides for individual primitives, keyed by the 0-based
   * primitive index (`"0"`, `"1"`, …). Index keys survive re-evaluation and
   * reloads even though body ids change.
   */
  primitiveColors: Record<string, string>;
  /**
   * Colours returned by the PM service in the last evaluation, keyed by the
   * same 0-based primitive index. Ignored by the node-unified colour logic.
   */
  pmPrimitiveColors: Record<string, string>;
}

export interface GeometryNode extends ScriptNodeBase {
  type: 'geometry';
}

/**
 * A reference model node associates an uploaded CAD file with the tree. Its
 * script is a reference-model JSON document containing the original file
 * bytes as base64; it is parsed entirely in the browser.
 */
export interface ReferenceNode extends ScriptNodeBase {
  type: 'reference';
}

export interface PmNode extends ScriptNodeBase {
  type: 'pm';
  /** Base URL of the PM service that owns this node's root creator. */
  serviceUrl: string | null;
}

/**
 * A sketch node stores `{ plane, primitives }` JSON (PlaneGCS primitives and
 * constraints) instead of a JS script or a PM FeatureCollection.
 */
export interface SketchNode extends ScriptNodeBase {
  type: 'sketch';
}

/** A JSketcher sketch node stores its native SketchFormat_V3 JSON. */
export interface JsketcherNode extends ScriptNodeBase {
  type: 'jsketch';
}

/**
 * A ThreeScene reference node stores a JavaScript `createScene()` function
 * whose `THREE.Scene` is migrated into a display-only `THREE.Group`.
 */
export interface ThreeSceneNode extends ScriptNodeBase {
  type: 'three-scene';
  /** Uniform scale applied to the reference group (1 = millimetres). */
  threeScale: number;
  /** Source up axis: 'y' rotates Y-up scenes to CAD Z-up; 'z' keeps Z-up. */
  threeUpAxis: 'y' | 'z';
}

/**
 * A reference model file loaded through the three.js loader ecosystem and
 * rendered as a display-only THREE.Group.
 */
export interface ThreeModelNode extends ScriptNodeBase {
  type: 'three-model';
}

/** A VTK reference model parsed from VTP/VTU/VTS/VTI/VTM and rendered by three.js. */
export interface VtkModelNode extends ScriptNodeBase {
  type: 'vtk-model';
}

export type ScriptNode =
  | GeometryNode
  | ReferenceNode
  | PmNode
  | SketchNode
  | JsketcherNode
  | ThreeSceneNode
  | ThreeModelNode
  | VtkModelNode;

export type TreeNode = FolderNode | ScriptNode;

/** A detached copy of the tree used by undo/redo. */
export interface TreeSnapshot {
  nodes: TreeNode[];
  sequence: number;
}

function cloneNode(node: TreeNode): TreeNode {
  if (node.type === 'folder') return { ...node };
  return {
    ...node,
    bodyIds: [...node.bodyIds],
    primitiveVisible: { ...node.primitiveVisible },
    primitiveColors: { ...node.primitiveColors },
    pmPrimitiveColors: { ...node.pmPrimitiveColors },
  };
}

export const NODE_COLORS = [
  '#6f8cff',
  '#4fb3a4',
  '#e0a458',
  '#d97b9c',
  '#8f7bdb',
  '#5aa6d8',
  '#b9865a',
  '#7e9c55',
];

export class TreeModel {
  private readonly nodes = new Map<string, TreeNode>();
  private sequence = 0;

  get size(): number {
    return this.nodes.size;
  }

  get(id: string | null): TreeNode | null {
    return id ? (this.nodes.get(id) ?? null) : null;
  }

  getScriptNode(id: string | null): ScriptNode | null {
    const node = this.get(id);
    return node && node.type !== 'folder' ? node : null;
  }

  roots(): TreeNode[] {
    return [...this.nodes.values()].filter((node) => node.parentId === null);
  }

  children(parentId: string | null): TreeNode[] {
    return [...this.nodes.values()].filter((node) => node.parentId === parentId);
  }

  parentOf(node: TreeNode): TreeNode | null {
    return node.parentId ? this.get(node.parentId) : null;
  }

  createFolder(name: string, parentId: string | null): FolderNode {
    const node: FolderNode = {
      id: `node-${++this.sequence}`,
      type: 'folder',
      name,
      parentId: this.normaliseParent(parentId),
      expanded: true,
      visible: true,
    };
    this.nodes.set(node.id, node);
    return node;
  }

  createGeometry(
    name: string,
    parentId: string | null,
    script: string,
    bodyIds: string[],
    color?: string,
  ): GeometryNode {
    return this.createScriptNode('geometry', name, parentId, script, bodyIds, color);
  }

  createReference(
    name: string,
    parentId: string | null,
    script: string,
    bodyIds: string[],
    color?: string,
  ): ReferenceNode {
    return this.createScriptNode('reference', name, parentId, script, bodyIds, color);
  }

  createThreeModel(
    name: string,
    parentId: string | null,
    script: string,
    color?: string,
  ): ThreeModelNode {
    return this.createScriptNode(
      'three-model',
      name,
      parentId,
      script,
      [],
      color,
    );
  }

  createVtkModel(
    name: string,
    parentId: string | null,
    script: string,
    color?: string,
  ): VtkModelNode {
    return this.createScriptNode('vtk-model', name, parentId, script, [], color);
  }

  createPm(
    name: string,
    parentId: string | null,
    script: string,
    bodyIds: string[],
    color?: string,
    serviceUrl: string | null = null,
  ): PmNode {
    const node = this.createScriptNode('pm', name, parentId, script, bodyIds, color);
    node.serviceUrl = serviceUrl;
    return node;
  }

  createSketch(
    name: string,
    parentId: string | null,
    script: string,
    bodyIds: string[],
    color?: string,
  ): SketchNode {
    return this.createScriptNode('sketch', name, parentId, script, bodyIds, color);
  }

  createJsketcher(
    name: string,
    parentId: string | null,
    script: string,
    bodyIds: string[],
    color?: string,
  ): JsketcherNode {
    return this.createScriptNode('jsketch', name, parentId, script, bodyIds, color);
  }

  createThreeScene(
    name: string,
    parentId: string | null,
    script: string,
    color?: string,
    scale = 1,
    upAxis: 'y' | 'z' = 'y',
  ): ThreeSceneNode {
    const node = this.createScriptNode(
      'three-scene',
      name,
      parentId,
      script,
      [],
      color,
    );
    node.threeScale = scale;
    node.threeUpAxis = upAxis;
    return node;
  }

  private createScriptNode<T extends ScriptNode['type']>(
    type: T,
    name: string,
    parentId: string | null,
    script: string,
    bodyIds: string[],
    color?: string,
  ): Extract<ScriptNode, { type: T }> {
    const node = {
      id: `node-${++this.sequence}`,
      type,
      name,
      parentId: this.normaliseParent(parentId),
      script,
      color: color ?? NODE_COLORS[this.nodes.size % NODE_COLORS.length],
      opacity: 1,
      visible: true,
      bodyIds: [...bodyIds],
      primitiveVisible: Object.fromEntries(bodyIds.map((id) => [id, true])),
      primitiveColors: {},
      pmPrimitiveColors: {},
    } as Extract<ScriptNode, { type: T }>;
    this.nodes.set(node.id, node);
    return node;
  }

  /** Remove a node and all of its descendants; returns the removed nodes. */
  remove(id: string): TreeNode[] {
    const node = this.get(id);
    if (!node) return [];
    const removed: TreeNode[] = [];
    const visit = (current: TreeNode): void => {
      if (current.type === 'folder') {
        for (const child of this.children(current.id)) visit(child);
      }
      this.nodes.delete(current.id);
      removed.push(current);
    };
    visit(node);
    return removed;
  }

  /**
   * Reparent a node under a folder (or `null` for the tree root). Rejects
   * missing/non-folder parents, cycles and no-op moves (returns false).
   */
  move(id: string, parentId: string | null): boolean {
    const node = this.get(id);
    if (!node || parentId === node.parentId) return false;
    if (parentId) {
      const parent = this.get(parentId);
      if (!parent || parent.type !== 'folder') return false;
      let cursor: TreeNode | null = parent;
      while (cursor) {
        if (cursor.id === id) return false;
        cursor = cursor.parentId ? this.get(cursor.parentId) : null;
      }
    }
    node.parentId = parentId;
    return true;
  }

  /** Deep, detached copy for the undo/redo history. */
  snapshot(): TreeSnapshot {
    return {
      nodes: [...this.nodes.values()].map(cloneNode),
      sequence: this.sequence,
    };
  }

  /** Replace the whole tree with a snapshot (the snapshot itself is untouched). */
  restore(snapshot: TreeSnapshot): void {
    this.nodes.clear();
    for (const node of snapshot.nodes) {
      const copy = cloneNode(node);
      this.nodes.set(copy.id, copy);
    }
    this.sequence = snapshot.sequence;
  }

  /** All script nodes in the subtree rooted at `node` (including itself). */
  scriptNodes(node: TreeNode): ScriptNode[] {
    const result: ScriptNode[] = [];
    const visit = (current: TreeNode): void => {
      if (current.type !== 'folder') {
        result.push(current);
        return;
      }
      for (const child of this.children(current.id)) visit(child);
    };
    visit(node);
    return result;
  }

  /** Find the script node that owns a body id. */
  nodeForBody(bodyId: string): ScriptNode | null {
    for (const node of this.nodes.values()) {
      if (node.type !== 'folder' && node.bodyIds.includes(bodyId)) return node;
    }
    return null;
  }

  /** Where a newly created node should go when `selectedId` is active. */
  creationParent(selectedId: string | null): string | null {
    const selected = this.get(selectedId);
    if (!selected) return null;
    if (selected.type === 'folder') return selected.id;
    return selected.parentId;
  }

  expandAncestors(id: string | null): void {
    let node = this.get(id);
    while (node) {
      if (node.type === 'folder') node.expanded = true;
      node = node.parentId ? this.get(node.parentId) : null;
    }
  }

  /**
   * A node is effectively visible only when it and every ancestor folder are
   * visible; a script node's individual primitives can be hidden on top.
   */
  effectivelyVisible(node: TreeNode): boolean {
    let current: TreeNode | null = node;
    while (current) {
      if (!current.visible) return false;
      current = current.parentId ? this.get(current.parentId) : null;
    }
    return true;
  }

  visiblePrimitive(node: ScriptNode, bodyId: string): boolean {
    return this.effectivelyVisible(node) && node.primitiveVisible[bodyId] !== false;
  }

  totalPrimitives(): number {
    let count = 0;
    for (const node of this.nodes.values()) {
      if (node.type !== 'folder') count += node.bodyIds.length;
    }
    return count;
  }

  private normaliseParent(parentId: string | null): string | null {
    if (!parentId) return null;
    const parent = this.get(parentId);
    if (!parent) return null;
    if (parent.type === 'folder') return parent.id;
    // Script nodes cannot contain children; create next to them instead.
    return parent.parentId;
  }
}