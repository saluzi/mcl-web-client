import type {
  DrawingFormat,
  DrawingProjection,
  DrawingViewName,
} from '../ui/drawing-dialog';

/**
 * Browser half of the CAD MCP endpoint.
 *
 * The MCP server runs inside the Vite (or preview) process. It cannot touch
 * the scene directly, so it pushes commands over SSE and waits for the result.
 * This module owns that channel only; it has no knowledge of PM scripts
 * beyond the callback it is given.
 */

/** Result shared by the reference, OCCT-script and SMLib-script tools. */
export interface McpNodeResult {
  nodeId: string;
  name: string;
  bodyCount: number;
  /** Reference CAD format; absent for script nodes. */
  format?: string;
}

/**
 * `run_pm_script` additionally returns the verbatim PM service response,
 * including BREP files and optional snapshot domain objects.
 */
export interface McpPmScriptResult extends McpNodeResult {
  pmResult: Record<string, unknown>;
}

/** Optional tree placement / update target shared by node-creating tools. */
export interface McpNodeTargetOptions {
  /** Folder id that receives a newly created node; null/omitted = tree root. */
  parentId?: string | null;
  /** Existing node id to update in place instead of creating a new node. */
  nodeId?: string | null;
}

/** Skeleton-only geometry-tree structure (never scripts, files or body data). */
export interface McpTreeStructureNode {
  id: string;
  type: string;
  name: string;
  parentId: string | null;
  visible: boolean;
  expanded?: boolean;
  children: McpTreeStructureNode[];
}

export interface McpTreeStructureResult {
  /** True for a valid, completely empty geometry tree (not an error). */
  isEmpty: boolean;
  roots: McpTreeStructureNode[];
  totalNodes: number;
  folderCount: number;
  scriptNodeCount: number;
  selectedNodeIds: string[];
}

export interface McpTreeNodeInfo {
  nodeId: string;
  name: string;
  type: string;
  parentId: string | null;
  visible: boolean;
  color?: string;
  opacity?: number;
  expanded?: boolean;
  changed?: string[];
}

export interface McpTreeNodeUpdate {
  nodeId: string;
  name?: string;
  color?: string;
  opacity?: number;
  visible?: boolean;
  expanded?: boolean;
}

export interface McpTreeDeleteResult {
  deleted: Array<{ id: string; name: string; type: string }>;
  deletedCount: number;
}

export interface McpTreeMoveResult {
  nodeId: string;
  parentId: string | null;
  moved: boolean;
}

export interface McpRunOptions extends McpNodeTargetOptions {
  /** Hide every other script node after the new PM node is created. */
  highlight?: boolean;
}

/** Result of `load_three_scene`: a ThreeScene reference node plus snapshots. */
export interface McpThreeSceneResult {
  loaded: true;
  nodeId: string;
  name: string;
  objectCount: number;
  meshCount: number;
  lightCount: number;
  ignoredCameraCount: number;
  ignoredBackground: boolean;
  ignoredFog: boolean;
  ignoredEnvironment: boolean;
  scale: number;
  upAxis: 'y' | 'z';
  warnings: string[];
  layout: 'views' | 'quad';
  size: number;
  images: McpPmSnapshotImage[];
}

export interface McpThreeSceneOptions extends McpNodeTargetOptions {
  scale?: number;
  upAxis?: 'y' | 'z';
  name?: string;
  snapshots?: boolean;
  layout?: 'views' | 'quad';
  views?: string[];
  size?: number;
}

/** Initial GLB/glTF animation playback options for `load_ref_model`. */
export interface McpRefModelAnimationOptions {
  clip?: string;
  clipIndex?: number;
  autoplay?: boolean;
  loop?: boolean;
  speed?: number;
}

export interface McpRefModelAnimationInfo {
  hasAnimations: boolean;
  clips: Array<{ name: string; duration: number; tracks: number }>;
  activeClipIndex: number;
  activeClipName: string;
  duration: number;
  currentTime: number;
  playing: boolean;
  speed: number;
  loop: boolean;
}

/** Result of `load_ref_model`: a three-model reference node plus snapshots. */
export interface McpRefModelResult extends McpThreeSceneResult {
  format: string;
  fileName: string;
  fileSize: number;
  animation: McpRefModelAnimationInfo;
}

export interface McpRefModelOptions extends McpNodeTargetOptions {
  /** Explicit format when `name` has no supported extension. */
  format?: string;
  scale?: number;
  upAxis?: 'y' | 'z';
  animation?: McpRefModelAnimationOptions;
  snapshots?: boolean;
  layout?: 'views' | 'quad';
  views?: string[];
  size?: number;
}

export interface McpVtkModelResource {
  name: string;
  content: string;
  format?: string;
}

export interface McpVtkModelOptions extends McpNodeTargetOptions {
  /** Explicit VTK format when `name` has no supported extension. */
  format?: string;
  resources?: McpVtkModelResource[];
  scale?: number;
  upAxis?: 'y' | 'z';
  snapshots?: boolean;
  layout?: 'views' | 'quad';
  views?: string[];
  size?: number;
}

export interface McpVtkModelResult {
  loaded: true;
  nodeId: string;
  name: string;
  format: string;
  fileName: string;
  fileSize: number;
  objectCount: number;
  meshCount: number;
  lightCount: number;
  ignoredCameraCount: number;
  ignoredBackground: boolean;
  ignoredFog: boolean;
  ignoredEnvironment: boolean;
  scale: number;
  upAxis: 'y' | 'z';
  warnings: string[];
  layout: 'views' | 'quad';
  size: number;
  images: McpPmSnapshotImage[];
}

/** One rendered view returned by `pm_snapshot` (PNG base64, no data prefix). */
export interface McpPmSnapshotImage {
  view: string;
  name: string;
  mimeType: 'image/png';
  width: number;
  height: number;
  /** Raw base64 PNG bytes. */
  data: string;
}

/**
 * Result of `pm_snapshot`. The browser never adds a node: it evaluates the PM
 * script into detached bodies, captures the requested views and discards them.
 */
export interface McpPmOutputFile {
  format: string;
  name: string;
  mimeType: string;
  /** Raw base64 file bytes (no data: prefix). */
  data: string;
}

export interface McpPmDrawingOptions {
  formats?: DrawingFormat[];
  views?: DrawingViewName[];
  projection?: DrawingProjection;
  hidden?: boolean;
  tangentEdges?: boolean;
  gap?: number | null;
}

export interface McpPmSnapshotResult {
  name: string;
  /** `views` = one image per requested view; `quad` = one 2×2 image. */
  layout: 'views' | 'quad';
  size: number;
  bodyCount: number;
  primitiveCount: number;
  elapsedMs: number;
  images: McpPmSnapshotImage[];
  drawings: McpPmOutputFile[];
  files: McpPmOutputFile[];
}

export interface McpPmSnapshotOptions {
  /** Return PNG snapshots (default true). */
  snapshots?: boolean;
  /** View keys (front/back/left/right/top/bottom/iso). */
  views?: string[];
  /** `quad` renders front/left/top/iso into one shared-scale 2×2 image. */
  layout?: 'views' | 'quad';
  /** Square PNG size in pixels (per tile for `quad`). */
  size?: number;
  /** Base snapshot/file name; falls back to the PM document name. */
  name?: string;
  /** SMLib engineering drawings. */
  drawing?: McpPmDrawingOptions;
  /** Model file formats: brep, step, iges, stl. */
  modelFiles?: string[];
}

export interface McpBridgeOptions {
  runPmScript: (script: string, options?: McpRunOptions) => Promise<McpPmScriptResult>;
  snapshotPmScript: (
    script: string,
    options?: McpPmSnapshotOptions,
  ) => Promise<McpPmSnapshotResult>;
  loadReferenceFile: (
    name: string,
    content: string,
    options?: McpNodeTargetOptions,
  ) => Promise<McpNodeResult>;
  loadRefModel: (
    name: string,
    content: string,
    options?: McpRefModelOptions,
  ) => Promise<McpRefModelResult>;
  loadThreeScene: (
    script: string,
    options?: McpThreeSceneOptions,
  ) => Promise<McpThreeSceneResult>;
  loadVtkModel: (
    name: string,
    content: string,
    options?: McpVtkModelOptions,
  ) => Promise<McpVtkModelResult>;
  runOcctScript: (
    name: string,
    script: string,
    options?: McpNodeTargetOptions,
  ) => Promise<McpNodeResult>;
  runSmlibScript: (
    name: string,
    script: string,
    options?: McpNodeTargetOptions,
  ) => Promise<McpNodeResult>;
  getTreeStructure: () => Promise<McpTreeStructureResult>;
  createTreeFolder: (
    name: string,
    parentId: string | null,
  ) => Promise<McpTreeNodeInfo>;
  updateTreeNode: (update: McpTreeNodeUpdate) => Promise<McpTreeNodeInfo>;
  deleteTreeNodes: (nodeIds: string[]) => Promise<McpTreeDeleteResult>;
  moveTreeNode: (
    nodeId: string,
    parentId: string | null,
  ) => Promise<McpTreeMoveResult>;
  onLog?: (message: string, level?: 'debug' | 'info' | 'warn' | 'error') => void;
}

interface McpCommand {
  id: string;
  tool: string;
  script?: unknown;
  highlight?: unknown;
  name?: unknown;
  content?: unknown;
  format?: unknown;
  views?: unknown;
  layout?: unknown;
  size?: unknown;
  snapshots?: unknown;
  drawing?: unknown;
  model_files?: unknown;
  scale?: unknown;
  up_axis?: unknown;
  animation?: unknown;
  parent_id?: unknown;
  node_id?: unknown;
  node_ids?: unknown;
  color?: unknown;
  opacity?: unknown;
  visible?: unknown;
  expanded?: unknown;
  resources?: unknown;
}

function parseNodeTargetOptions(
  tool: string,
  command: McpCommand,
): McpNodeTargetOptions {
  let parentId: string | null | undefined;
  if (command.parent_id === null) {
    parentId = null;
  } else if (command.parent_id !== undefined) {
    if (typeof command.parent_id !== 'string' || !command.parent_id.trim()) {
      throw new Error(`${tool} "parent_id" must be a non-empty string or null.`);
    }
    parentId = command.parent_id.trim();
  }
  let nodeId: string | null | undefined;
  if (command.node_id !== undefined) {
    if (typeof command.node_id !== 'string' || !command.node_id.trim()) {
      throw new Error(`${tool} "node_id" must be a non-empty string.`);
    }
    nodeId = command.node_id.trim();
  }
  return { parentId, nodeId };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export class McpBridge {
  private source: EventSource | null = null;
  private connected = false;
  private disposed = false;
  private queue: Promise<void> = Promise.resolve();
  private commandCount = 0;

  constructor(private readonly options: McpBridgeOptions) {}

  /** Open (or reopen) the SSE channel. EventSource retries on its own. */
  connect(): void {
    if (this.source || this.disposed) return;
    const source = new EventSource('/api/mcp/events');
    this.source = source;
    source.addEventListener('open', () => {
      if (this.connected) return;
      this.connected = true;
      this.options.onLog?.('MCP bridge connected', 'info');
    });
    source.addEventListener('ready', () => {
      if (this.connected) return;
      this.connected = true;
      this.options.onLog?.('MCP bridge connected', 'info');
    });
    source.addEventListener('error', () => {
      if (!this.connected) return;
      this.connected = false;
      this.options.onLog?.('MCP bridge disconnected; retrying', 'warn');
    });
    source.addEventListener('command', (event) => {
      const data = (event as MessageEvent).data;
      if (typeof data !== 'string') return;
      this.enqueue(data);
    });
  }

  isConnected(): boolean {
    return this.connected;
  }

  /** MCP endpoint an agent should use, relative to the application origin. */
  getEndpoint(): string {
    return new URL('/mcp', window.location.href).toString();
  }

  getCommandCount(): number {
    return this.commandCount;
  }

  dispose(): void {
    this.disposed = true;
    this.source?.close();
    this.source = null;
    this.connected = false;
  }

  private enqueue(raw: string): void {
    // Commands are serialized: PM evaluation mutates the scene and the app
    // blocks overlapping mutations anyway.
    this.queue = this.queue
      .then(() => this.handleCommand(raw))
      .catch((error) => {
        this.options.onLog?.(
          `MCP command handler failed: ${error instanceof Error ? error.message : String(error)}`,
          'error',
        );
      });
  }

  private async handleCommand(raw: string): Promise<void> {
    let message: unknown;
    try {
      message = JSON.parse(raw);
    } catch {
      this.options.onLog?.('Ignored an MCP command with invalid JSON', 'warn');
      return;
    }
    if (!isRecord(message) || typeof message.id !== 'string' || typeof message.tool !== 'string') {
      this.options.onLog?.('Ignored an MCP command without id/tool', 'warn');
      return;
    }
    const command = message as unknown as McpCommand;
    try {
      let result:
        | McpPmScriptResult
        | McpPmSnapshotResult
        | McpNodeResult
        | McpThreeSceneResult
        | McpRefModelResult
        | McpVtkModelResult
        | McpTreeStructureResult
        | McpTreeNodeInfo
        | McpTreeDeleteResult
        | McpTreeMoveResult;
      if (command.tool === 'get_tree_structure') {
        result = await this.options.getTreeStructure();
      } else if (command.tool === 'create_tree_folder') {
        if (typeof command.name !== 'string' || !command.name.trim()) {
          throw new Error('create_tree_folder requires a non-empty "name" string.');
        }
        const target = parseNodeTargetOptions('create_tree_folder', command);
        if (target.nodeId) {
          throw new Error('create_tree_folder does not accept "node_id".');
        }
        result = await this.options.createTreeFolder(
          command.name.trim(),
          target.parentId ?? null,
        );
      } else if (command.tool === 'update_tree_node') {
        if (typeof command.node_id !== 'string' || !command.node_id.trim()) {
          throw new Error('update_tree_node requires a non-empty "node_id" string.');
        }
        if (
          command.name !== undefined &&
          (typeof command.name !== 'string' || !command.name.trim())
        ) {
          throw new Error('update_tree_node "name" must be a non-empty string.');
        }
        if (
          command.color !== undefined &&
          (typeof command.color !== 'string' || !command.color.trim())
        ) {
          throw new Error('update_tree_node "color" must be a non-empty string.');
        }
        if (
          command.opacity !== undefined &&
          (typeof command.opacity !== 'number' ||
            !Number.isFinite(command.opacity) ||
            command.opacity < 0 ||
            command.opacity > 1)
        ) {
          throw new Error('update_tree_node "opacity" must be a number between 0 and 1.');
        }
        if (command.visible !== undefined && typeof command.visible !== 'boolean') {
          throw new Error('update_tree_node "visible" must be a boolean.');
        }
        if (command.expanded !== undefined && typeof command.expanded !== 'boolean') {
          throw new Error('update_tree_node "expanded" must be a boolean.');
        }
        result = await this.options.updateTreeNode({
          nodeId: command.node_id.trim(),
          ...(typeof command.name === 'string' ? { name: command.name.trim() } : {}),
          ...(typeof command.color === 'string' ? { color: command.color.trim() } : {}),
          ...(typeof command.opacity === 'number' ? { opacity: command.opacity } : {}),
          ...(typeof command.visible === 'boolean' ? { visible: command.visible } : {}),
          ...(typeof command.expanded === 'boolean' ? { expanded: command.expanded } : {}),
        });
      } else if (command.tool === 'delete_tree_nodes') {
        if (
          !Array.isArray(command.node_ids) ||
          command.node_ids.length === 0 ||
          command.node_ids.some(
            (id) => typeof id !== 'string' || !id.trim(),
          )
        ) {
          throw new Error('delete_tree_nodes requires a non-empty "node_ids" array of strings.');
        }
        result = await this.options.deleteTreeNodes(
          command.node_ids.map((id) => (id as string).trim()),
        );
      } else if (command.tool === 'move_tree_node') {
        if (typeof command.node_id !== 'string' || !command.node_id.trim()) {
          throw new Error('move_tree_node requires a non-empty "node_id" string.');
        }
        if (
          command.parent_id === undefined ||
          (command.parent_id !== null &&
            (typeof command.parent_id !== 'string' || !command.parent_id.trim()))
        ) {
          throw new Error('move_tree_node "parent_id" must be a non-empty string or null.');
        }
        result = await this.options.moveTreeNode(
          command.node_id.trim(),
          command.parent_id === null ? null : command.parent_id.trim(),
        );
      } else if (command.tool === 'run_pm_script') {
        if (typeof command.script !== 'string' || command.script.trim().length === 0) {
          throw new Error('run_pm_script requires a non-empty "script" string.');
        }
        const target = parseNodeTargetOptions('run_pm_script', command);
        result = await this.options.runPmScript(command.script, {
          highlight: command.highlight === true,
          ...target,
        });
      } else if (command.tool === 'pm_snapshot') {
        if (typeof command.script !== 'string' || command.script.trim().length === 0) {
          throw new Error('pm_snapshot requires a non-empty "script" string.');
        }
        if (
          command.views !== undefined &&
          (!Array.isArray(command.views) ||
            command.views.some((view) => typeof view !== 'string'))
        ) {
          throw new Error('pm_snapshot "views" must be an array of strings.');
        }
        if (
          command.size !== undefined &&
          (typeof command.size !== 'number' || !Number.isFinite(command.size))
        ) {
          throw new Error('pm_snapshot "size" must be a number.');
        }
        if (
          command.layout !== undefined &&
          command.layout !== 'views' &&
          command.layout !== 'quad'
        ) {
          throw new Error('pm_snapshot "layout" must be "views" or "quad".');
        }
        if (command.name !== undefined && typeof command.name !== 'string') {
          throw new Error('pm_snapshot "name" must be a string.');
        }
        if (
          command.snapshots !== undefined &&
          typeof command.snapshots !== 'boolean'
        ) {
          throw new Error('pm_snapshot "snapshots" must be a boolean.');
        }
        if (
          command.drawing !== undefined &&
          (command.drawing === null ||
            typeof command.drawing !== 'object' ||
            Array.isArray(command.drawing))
        ) {
          throw new Error('pm_snapshot "drawing" must be an object.');
        }
        if (
          command.model_files !== undefined &&
          (!Array.isArray(command.model_files) ||
            command.model_files.some((format) => typeof format !== 'string'))
        ) {
          throw new Error('pm_snapshot "model_files" must be an array of strings.');
        }
        result = await this.options.snapshotPmScript(command.script, {
          snapshots:
            typeof command.snapshots === 'boolean' ? command.snapshots : undefined,
          views: Array.isArray(command.views) ? command.views : undefined,
          layout:
            command.layout === 'quad' || command.layout === 'views'
              ? command.layout
              : undefined,
          size: typeof command.size === 'number' ? command.size : undefined,
          name: typeof command.name === 'string' ? command.name : undefined,
          drawing:
            command.drawing &&
            typeof command.drawing === 'object' &&
            !Array.isArray(command.drawing)
              ? (command.drawing as McpPmSnapshotOptions['drawing'])
              : undefined,
          modelFiles: Array.isArray(command.model_files)
            ? (command.model_files as string[])
            : undefined,
        });
      } else if (command.tool === 'load_three_scene') {
        if (typeof command.script !== 'string' || command.script.trim().length === 0) {
          throw new Error('load_three_scene requires a non-empty "script" string.');
        }
        if (
          command.scale !== undefined &&
          (typeof command.scale !== 'number' ||
            !Number.isFinite(command.scale) ||
            command.scale <= 0)
        ) {
          throw new Error('load_three_scene "scale" must be a positive number.');
        }
        if (
          command.up_axis !== undefined &&
          command.up_axis !== 'y' &&
          command.up_axis !== 'z'
        ) {
          throw new Error('load_three_scene "up_axis" must be "y" or "z".');
        }
        if (
          command.views !== undefined &&
          (!Array.isArray(command.views) ||
            command.views.some((view) => typeof view !== 'string'))
        ) {
          throw new Error('load_three_scene "views" must be an array of strings.');
        }
        if (
          command.size !== undefined &&
          (typeof command.size !== 'number' || !Number.isFinite(command.size))
        ) {
          throw new Error('load_three_scene "size" must be a number.');
        }
        if (
          command.layout !== undefined &&
          command.layout !== 'views' &&
          command.layout !== 'quad'
        ) {
          throw new Error('load_three_scene "layout" must be "views" or "quad".');
        }
        if (command.name !== undefined && typeof command.name !== 'string') {
          throw new Error('load_three_scene "name" must be a string.');
        }
        if (
          command.snapshots !== undefined &&
          typeof command.snapshots !== 'boolean'
        ) {
          throw new Error('load_three_scene "snapshots" must be a boolean.');
        }
        const target = parseNodeTargetOptions('load_three_scene', command);
        result = await this.options.loadThreeScene(command.script, {
          ...target,
          scale: typeof command.scale === 'number' ? command.scale : undefined,
          upAxis: command.up_axis === 'z' ? 'z' : command.up_axis === 'y' ? 'y' : undefined,
          name: typeof command.name === 'string' ? command.name : undefined,
          snapshots:
            typeof command.snapshots === 'boolean' ? command.snapshots : undefined,
          layout:
            command.layout === 'quad' || command.layout === 'views'
              ? command.layout
              : undefined,
          views: Array.isArray(command.views) ? (command.views as string[]) : undefined,
          size: typeof command.size === 'number' ? command.size : undefined,
        });
      } else if (command.tool === 'load_ref_cad_file') {
        if (typeof command.name !== 'string' || command.name.trim().length === 0) {
          throw new Error('load_ref_cad_file requires a non-empty "name" string.');
        }
        if (typeof command.content !== 'string' || command.content.trim().length === 0) {
          throw new Error('load_ref_cad_file requires non-empty "content".');
        }
        result = await this.options.loadReferenceFile(
          command.name,
          command.content,
          parseNodeTargetOptions('load_ref_cad_file', command),
        );
      } else if (command.tool === 'load_ref_model') {
        if (typeof command.name !== 'string' || command.name.trim().length === 0) {
          throw new Error('load_ref_model requires a non-empty "name" string.');
        }
        if (typeof command.content !== 'string' || command.content.trim().length === 0) {
          throw new Error('load_ref_model requires non-empty "content".');
        }
        if (command.format !== undefined && typeof command.format !== 'string') {
          throw new Error('load_ref_model "format" must be a string.');
        }
        if (
          command.scale !== undefined &&
          (typeof command.scale !== 'number' ||
            !Number.isFinite(command.scale) ||
            command.scale <= 0)
        ) {
          throw new Error('load_ref_model "scale" must be a positive number.');
        }
        if (
          command.up_axis !== undefined &&
          command.up_axis !== 'y' &&
          command.up_axis !== 'z'
        ) {
          throw new Error('load_ref_model "up_axis" must be "y" or "z".');
        }
        if (
          command.views !== undefined &&
          (!Array.isArray(command.views) ||
            command.views.some((view) => typeof view !== 'string'))
        ) {
          throw new Error('load_ref_model "views" must be an array of strings.');
        }
        if (
          command.size !== undefined &&
          (typeof command.size !== 'number' || !Number.isFinite(command.size))
        ) {
          throw new Error('load_ref_model "size" must be a number.');
        }
        if (
          command.layout !== undefined &&
          command.layout !== 'views' &&
          command.layout !== 'quad'
        ) {
          throw new Error('load_ref_model "layout" must be "views" or "quad".');
        }
        if (
          command.snapshots !== undefined &&
          typeof command.snapshots !== 'boolean'
        ) {
          throw new Error('load_ref_model "snapshots" must be a boolean.');
        }
        let animation: McpRefModelAnimationOptions | undefined;
        if (command.animation !== undefined) {
          if (
            !isRecord(command.animation) ||
            Array.isArray(command.animation)
          ) {
            throw new Error('load_ref_model "animation" must be an object.');
          }
          const raw = command.animation;
          if (raw.clip !== undefined && typeof raw.clip !== 'string') {
            throw new Error('load_ref_model "animation.clip" must be a string.');
          }
          if (
            raw.clipIndex !== undefined &&
            (typeof raw.clipIndex !== 'number' ||
              !Number.isInteger(raw.clipIndex) ||
              raw.clipIndex < 0)
          ) {
            throw new Error(
              'load_ref_model "animation.clipIndex" must be a non-negative integer.',
            );
          }
          if (raw.autoplay !== undefined && typeof raw.autoplay !== 'boolean') {
            throw new Error('load_ref_model "animation.autoplay" must be a boolean.');
          }
          if (raw.loop !== undefined && typeof raw.loop !== 'boolean') {
            throw new Error('load_ref_model "animation.loop" must be a boolean.');
          }
          if (
            raw.speed !== undefined &&
            (typeof raw.speed !== 'number' ||
              !Number.isFinite(raw.speed) ||
              raw.speed <= 0)
          ) {
            throw new Error(
              'load_ref_model "animation.speed" must be a positive number.',
            );
          }
          animation = {
            ...(typeof raw.clip === 'string' ? { clip: raw.clip } : {}),
            ...(typeof raw.clipIndex === 'number'
              ? { clipIndex: raw.clipIndex }
              : {}),
            ...(typeof raw.autoplay === 'boolean'
              ? { autoplay: raw.autoplay }
              : {}),
            ...(typeof raw.loop === 'boolean' ? { loop: raw.loop } : {}),
            ...(typeof raw.speed === 'number' ? { speed: raw.speed } : {}),
          };
        }
        const target = parseNodeTargetOptions('load_ref_model', command);
        result = await this.options.loadRefModel(command.name, command.content, {
          ...target,
          format: typeof command.format === 'string' ? command.format : undefined,
          scale: typeof command.scale === 'number' ? command.scale : undefined,
          upAxis: command.up_axis === 'z' ? 'z' : command.up_axis === 'y' ? 'y' : undefined,
          animation,
          snapshots:
            typeof command.snapshots === 'boolean' ? command.snapshots : undefined,
          layout:
            command.layout === 'quad' || command.layout === 'views'
              ? command.layout
              : undefined,
          views: Array.isArray(command.views) ? (command.views as string[]) : undefined,
          size: typeof command.size === 'number' ? command.size : undefined,
        });
      } else if (command.tool === 'load_vtk_model') {
        if (typeof command.name !== 'string' || command.name.trim().length === 0) {
          throw new Error('load_vtk_model requires a non-empty "name" string.');
        }
        if (typeof command.content !== 'string' || command.content.trim().length === 0) {
          throw new Error('load_vtk_model requires non-empty "content".');
        }
        if (command.format !== undefined && typeof command.format !== 'string') {
          throw new Error('load_vtk_model "format" must be a string.');
        }
        if (command.resources !== undefined) {
          if (
            !Array.isArray(command.resources) ||
            command.resources.some(
              (resource) =>
                !isRecord(resource) ||
                typeof resource.name !== 'string' ||
                !resource.name.trim() ||
                typeof resource.content !== 'string' ||
                !resource.content.trim() ||
                (resource.format !== undefined &&
                  typeof resource.format !== 'string'),
            )
          ) {
            throw new Error(
              'load_vtk_model "resources" must be an array of { name, content, format? } objects.',
            );
          }
        }
        if (
          command.scale !== undefined &&
          (typeof command.scale !== 'number' ||
            !Number.isFinite(command.scale) ||
            command.scale <= 0)
        ) {
          throw new Error('load_vtk_model "scale" must be a positive number.');
        }
        if (
          command.up_axis !== undefined &&
          command.up_axis !== 'y' &&
          command.up_axis !== 'z'
        ) {
          throw new Error('load_vtk_model "up_axis" must be "y" or "z".');
        }
        if (
          command.views !== undefined &&
          (!Array.isArray(command.views) ||
            command.views.some((view) => typeof view !== 'string'))
        ) {
          throw new Error('load_vtk_model "views" must be an array of strings.');
        }
        if (
          command.size !== undefined &&
          (typeof command.size !== 'number' || !Number.isFinite(command.size))
        ) {
          throw new Error('load_vtk_model "size" must be a number.');
        }
        if (
          command.layout !== undefined &&
          command.layout !== 'views' &&
          command.layout !== 'quad'
        ) {
          throw new Error('load_vtk_model "layout" must be "views" or "quad".');
        }
        if (
          command.snapshots !== undefined &&
          typeof command.snapshots !== 'boolean'
        ) {
          throw new Error('load_vtk_model "snapshots" must be a boolean.');
        }
        const target = parseNodeTargetOptions('load_vtk_model', command);
        result = await this.options.loadVtkModel(command.name, command.content, {
          ...target,
          format: typeof command.format === 'string' ? command.format : undefined,
          resources: Array.isArray(command.resources)
            ? (command.resources as Array<Record<string, unknown>>).map((resource) => ({
                name: String(resource.name),
                content: String(resource.content),
                format:
                  typeof resource.format === 'string'
                    ? resource.format
                    : undefined,
              }))
            : undefined,
          scale: typeof command.scale === 'number' ? command.scale : undefined,
          upAxis: command.up_axis === 'z' ? 'z' : command.up_axis === 'y' ? 'y' : undefined,
          snapshots:
            typeof command.snapshots === 'boolean' ? command.snapshots : undefined,
          layout:
            command.layout === 'quad' || command.layout === 'views'
              ? command.layout
              : undefined,
          views: Array.isArray(command.views) ? (command.views as string[]) : undefined,
          size: typeof command.size === 'number' ? command.size : undefined,
        });
      } else if (command.tool === 'run_occt_script') {
        if (typeof command.name !== 'string' || command.name.trim().length === 0) {
          throw new Error('run_occt_script requires a non-empty "name" string.');
        }
        if (typeof command.script !== 'string' || command.script.trim().length === 0) {
          throw new Error('run_occt_script requires a non-empty "script" string.');
        }
        result = await this.options.runOcctScript(
          command.name,
          command.script,
          parseNodeTargetOptions('run_occt_script', command),
        );
      } else if (command.tool === 'run_smlib_script') {
        if (typeof command.name !== 'string' || command.name.trim().length === 0) {
          throw new Error('run_smlib_script requires a non-empty "name" string.');
        }
        if (typeof command.script !== 'string' || command.script.trim().length === 0) {
          throw new Error('run_smlib_script requires a non-empty "script" string.');
        }
        result = await this.options.runSmlibScript(
          command.name,
          command.script,
          parseNodeTargetOptions('run_smlib_script', command),
        );
      } else {
        throw new Error(`Unsupported MCP tool "${command.tool}".`);
      }
      this.commandCount += 1;
      await this.postResult({ id: command.id, ok: true, result });
    } catch (error) {
      await this.postResult({
        id: command.id,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async postResult(payload: Record<string, unknown>): Promise<void> {
    try {
      const response = await fetch('/api/mcp/result', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!response.ok) {
        this.options.onLog?.(`MCP result was rejected (HTTP ${response.status})`, 'warn');
      }
    } catch (error) {
      this.options.onLog?.(
        `MCP result could not be delivered: ${
          error instanceof Error ? error.message : String(error)
        }`,
        'warn',
      );
    }
  }
}