import { CadClient } from '../cad/client';
import { createWorkspaceStorage, type WorkspaceStorage } from './workspace-storage';
import {
  WORKSPACE_FOLDER_MANIFEST,
  WORKSPACE_TREE_FORMAT,
  WORKSPACE_TREE_VERSION,
  parseWorkspaceFolderManifest,
  parseWorkspaceNodeDocument,
  toWorkspaceNodeDocument,
  uniqueWorkspaceName,
  type LoadedWorkspaceNode,
  type WorkspaceFolderChild,
  type WorkspaceFolderManifest,
} from './workspace-tree';
import {
  createFilebrowserDirectory,
  createFilebrowserWorkspaceProvider,
  deleteFilebrowserEntry,
  fetchFilebrowserFileBlob,
  fetchFilebrowserSession,
  isFilebrowserEnabled,
  loginFilebrowser,
  logoutFilebrowser,
  openFilebrowserUi,
  renameFilebrowserEntry,
  uploadFilebrowserFile,
  type FilebrowserSession,
} from '../filebrowser/client';
import {
  PmFeatureError,
  clonePmData,
  createPmFeatureCollection,
  featureAtPath,
  featureSiblingList,
  parsePmFeatureJson,
  parsePmFeatureTree,
  serializePmFeatureCollection,
  type PmFeature,
  type PmFeatureCollection,
  type PmFeatureNode,
  type PmFeatureTree,
} from '../cad/feature-model';
import type {
  BuiltBody,
  ExportFormat,
  KernelMemoryStatus,
  KernelSnapshot,
} from '../cad/kernel';
import {
  DEFAULT_KERNEL_MEMORY_MB,
  MAX_KERNEL_MEMORY_MB,
  MIN_KERNEL_MEMORY_MB,
  getKernelMemoryMb,
  setKernelMemoryMb,
} from '../cad/kernel-settings';
import {
  clearPmDefinitionsCache,
  getCachedPmDefinitions,
  getPmDefinitionsFetchCount as readPmDefinitionsFetchCount,
  loadAggregatedPmDefinitions,
  type PmCreatorEntry,
  type PmCreatorGroup,
  type PmDefinitionSet,
  type PmModelSelection,
} from '../cad/pm-definitions';
import {
  getDefaultPmService,
  getPmServiceEndpoint,
  getPmServices,
  registerPmCreatorServices,
  resolvePmServiceForScript,
  subscribePmServices,
  type PmService,
  type PmServiceChange,
} from '../cad/pm-services';
import {
  PmClientError,
  SAMPLE_PM_SCRIPT,
  DEFAULT_PM_TIMEOUT_S,
  getDefaultPmServiceUrl,
  getPmAutoExecute,
  getPmBatchEvaluate,
  getPmEndpoint,
  getPmTimeoutSeconds,
  isPmCancelledError,
  runPmScript,
  runPmScripts,
  setPmAutoExecute,
  type PmBatchResult,
  type PmEvaluateResult,
  setPmBatchEvaluate,
  setPmTimeoutSeconds,
  type PmPrimitive,
} from '../cad/pm-client';
import {
  buildPmSettingsResult,
  getPmInitFetchCount,
  initPmCreator,
  PM_INIT_PATH,
  type PmInitResult,
  type PmSettingsResult,
} from '../cad/pm-init';
import { buildAssistShapesIdList } from '../cad/assist-shapes';
import {
  buildLoaderParameters,
  buildLoaderSettingsResult,
  bytesToBase64,
  fileExtensionOf,
  loaderCustomParameters,
  loaderExtensions,
  loaderFileFilter,
  loaderFilePathOf,
  loaderForcesFileLink,
  loaderNeedsEditor,
  loaderNodeName,
  loaderShapeFileName,
  loaderShapeWriterFormat,
  loaderSupportsShapeWriter,
  readFileAsBase64,
  type PmLoaderParameters,
} from '../cad/pm-loader';
import { getPmUploadEndpoint, uploadPmFile } from '../cad/pm-upload';
import {
  getBrepWriteVersion,
  setBrepWriteVersion,
  type BrepWriteVersion,
} from '../cad/brep-settings';
import { decodeMcpCadFile, McpCadFileError } from '../cad/mcp-cad-file';
import { PmServicesPanel } from '../ui/pm-services-panel';
import {
  ModelReferenceDialog,
  modelReferenceViewLabel,
  modelReferenceViewList,
  type ModelReferenceChoice,
  type ModelReferenceDrawingSettings,
} from '../ui/model-reference-dialog';
import {
  WorkspaceDialog,
  type WorkspaceDialogResult,
} from '../ui/workspace-dialog';
import { WorkspaceReferenceDialog } from '../ui/workspace-reference-dialog';
import {
  REFERENCE_FILE_ACCEPT,
  buildReferenceScript,
  decodeReferenceData,
  parseReferenceScript,
  referenceFileExtension,
  referenceFileStem,
  referenceFormatForFile,
  referenceMimeType,
  tryParseReferenceScript,
} from '../cad/reference-model';
import {
  THREE_MODEL_FILE_ACCEPT,
  buildThreeModelScript,
  decodeThreeModelData,
  loadThreeModelReference,
  parseThreeModelScript,
  threeModelDefaultUpAxis,
  threeModelFormatForFile,
  threeModelFormatLabel,
  tryParseThreeModelScript,
  withThreeModelAnimation,
  type ThreeModelAnimationConfig,
} from '../cad/three-model';
import { decodeMcpModelFile } from '../cad/mcp-model-file';
import {
  VTK_MODEL_FILE_ACCEPT,
  applyVtkModelColor,
  applyVtkVisualization,
  buildVtkModelScript,
  decodeVtkModelData,
  getVtkModelInfo,
  loadVtkModelReference,
  normalizeVtkVisualizationConfig,
  parseVtkModelScript,
  tryParseVtkModelScript,
  vtkModelFormatForFile,
  vtkModelFormatLabel,
  vtkModelDefaultUpAxis,
  withVtkModelMeshMode,
  withVtkModelVisualization,
  type VtkMeshMode,
  type VtkModelFormat,
} from '../cad/vtk-model';
import type { VtkVisualizationConfig } from '../cad/vtk-coloring';
import {
  VtkVisualizationPanel,
  type VtkVisualizationTarget,
} from '../ui/vtk-visualization-panel';
import { decodeMcpVtkModelFile } from '../cad/mcp-vtk-file';
import { getPmServicePath } from '../cad/pm-http';
import {
  getPmColorMode,
  pmRgbToHex,
  setPmColorMode,
  type PmColorMode,
} from '../cad/pm-color';
import { normalizePmScriptSource } from '../cad/pm-lite';
import {
  PmTreeError,
  decodePmTreeArchive,
  encodePmTreeZip,
  type PmTreeExportNode,
  type PmTreeImportNode,
} from '../cad/pm-tree';
import {
  SAMPLE_SCRIPT,
  runModelingScript,
  runModelingScriptAsync,
  type ScriptPrimitive,
} from '../cad/script';
import {
  buildPlanegcsOperatorDocument,
  createFacePlane,
  parseSketchScript,
  serializeSketchDocument,
  worldPointToPlane,
  type SketchDocument,
  type SketchPlane,
} from '../cad/sketch';
import {
  JsketcherError,
  buildJsketcherOperatorDocument,
  jsketcherCurveCount,
  jsketcherPlane,
  jsketcherToSketchDocument,
  parseJsketcherSketch,
  type JsketcherSketch,
} from '../cad/jsketcher';
import {
  getSketchEngine,
  setSketchEngine,
  type SketchEngine,
} from '../cad/sketch-engine';
import {
  getSketchHighPrecisionProjection,
  setSketchHighPrecisionProjection,
} from '../cad/sketch-projection-settings';
import type { BodyMesh, OccHandle, OccShapeKind, Vec3 } from '../cad/types';
import {
  initializeLanguage,
  onLanguageChange,
  t,
  toggleLanguage,
  type MessageKey,
} from '../ui/i18n';
import {
  DockManager,
  type DockPanelConfig,
  type DockPanelHandle,
  type DockSide,
} from '../ui/docks';
import { hydrateIcons, icon } from '../ui/icons';
import {
  getAssistantSettings as readAssistantSettings,
  isAssistantFeatureAvailable,
  setAssistantWorkspaceScope,
  subscribeAssistantSettings,
  type AssistantSettings,
} from '../ui/assistant/settings';
import { AssistantSettingsPanel } from '../ui/assistant/settings-panel';
import { AssistantQuestionDialog } from '../ui/assistant/question-dialog';
import {
  cancelAssistantQuestion,
  fetchAssistantQuestions,
  submitAssistantQuestionAnswer,
  type AssistantQuestionAnswer,
  type AssistantQuestionRequest,
} from '../ui/assistant/questions';
import { AssistantPermissionDialog } from '../ui/assistant/permission-dialog';
import {
  cancelAssistantPermission,
  fetchAssistantPermissions,
  submitAssistantPermissionDecision,
  type AssistantPermissionDecision,
  type AssistantPermissionRequest,
} from '../ui/assistant/permissions';
import {
  WorkspacePanel,
  type WorkspacePmArtifact,
  type WorkspaceProvider,
} from '../ui/assistant/workspace-panel';
import {
  deployAssistantSkills,
  type AssistantSkillDeployCounts,
  type AssistantSkillDeployResult,
  type WorkspaceEntry,
} from '../ui/assistant/client';
import {
  fetchPmSkillsFromService,
  type PmSkillPackage,
} from '../cad/pm-skills';
import type {
  AssistantPanelHandle,
  AssistantRuntimeState,
  AssistantUiEvent,
  WorkspaceReferenceSelection,
} from '../ui/assistant/types';
import { ConfirmDialog } from '../ui/confirm-dialog';
import { ContextMenu, type ContextMenuItem } from '../ui/context-menu';
import { ExportFormatDialog } from '../ui/export-format-dialog';
import { FeatureTreeView } from '../ui/feature-tree';
import { renderInspector, type InspectorNodeState } from '../ui/inspector';
import { LogPanel, type LogEntry, type LogLevel } from '../ui/log-panel';
import { MenuBar } from '../ui/menu';
import { NameDialog } from '../ui/name-dialog';
import { JsonValueDialog } from '../ui/json-value-dialog';
import { PmModelDialog } from '../ui/pm-model-dialog';
import {
  PmQuickEditPanel,
  type PmQuickEditTarget,
} from '../ui/pm-quick-edit';
import {
  pmCreatorTypeFromScript,
  pmIconNameForEntry,
  renderPmIcon,
  resolvePmIconName,
  resolvePmIconService,
  setPmIconDefinitions,
  subscribePmIcons,
} from '../ui/pm-icons';
import {
  getPmSettingsMode,
  setPmSettingsMode,
  type PmSettingsMode,
} from '../ui/pm-settings-mode';
import { PmSettingsDialog } from '../ui/pm-settings-dialog';
import type { PmShapeRef } from '../ui/pm-shape-list';
import type { PmReferenceSource } from '../ui/pm-reference-list';
import type { PmVertexRef } from '../ui/pm-vertex-list';
import { ResultViewer } from '../ui/result-viewer';
import {
  ResultViewerRegistry,
  type ViewableResult,
} from '../ui/result-viewer-registry';
import { ResultExtractorRegistry } from '../ui/result-extractor-registry';
import {
  VTK_RESULT_DOMAIN_TYPES,
  VTK_VIEWER_DOMAIN_ID,
  createVtkResultExtractor,
} from '../cad/vtk-result-extractor';
import {
  getVtkViewerEnabled,
  setVtkViewerEnabled,
  VtkViewer,
} from '../ui/vtk-viewer';
import { modeMeta } from '../ui/labels';
import { ScriptEditor } from '../ui/editor';
import {
  SketchEditor,
  type SketchEditorFinish,
  type SketchProjection,
} from '../ui/sketch-editor';
import { SketchPlaneDialog } from '../ui/sketch-plane-dialog';
import { ClipPlaneDialog } from '../ui/clip-plane-dialog';
import { ElementAppearanceDialog } from '../ui/element-appearance-dialog';
import {
  DrawingDialog,
  type DrawingFormat,
  type DrawingNodeOption,
  type DrawingProjection,
  type DrawingSettings,
  type DrawingViewName,
} from '../ui/drawing-dialog';
import { DrawingPreviewDialog } from '../ui/drawing-preview-dialog';
import { DrawingWorkerClient } from './drawing-worker-client';
import { SketchProjectionClient } from './sketch-projection-client';
import { JsketcherEditor } from '../ui/jsketcher-editor';
import { ThemeManager, type ThemeMode } from '../ui/theme';
import type {
  ClipPlaneSpec,
  SelectionOrigin,
  Viewer,
  RenderMode,
  ViewName,
} from '../viewer/Viewer';
import {
  getBackfaceColored,
  getOriginAxesVisible,
  getReferencePlanesVisible,
  getSectionCapsVisible,
  setBackfaceColored,
  setOriginAxesVisible,
  setReferencePlanesVisible,
  setSectionCapsVisible,
} from '../viewer/viewer-settings';
import { pickKey, type PickMode, type PickResult } from '../viewer/pick-types';
import { Viewer as ViewerClass } from '../viewer/Viewer';
import {
  createThreeReferenceScene,
  type ThreeReferenceAnimationState,
  type ThreeReferenceScene,
  type ThreeReferenceSceneStats,
} from '../viewer/three-reference-scene';
import { CooperativeTask } from './cooperative-task';
import {
  TREE_STORAGE_KEY,
  createStoredTreeState,
  parseStoredTreeState,
  storedTreeToSnapshot,
} from './tree-storage';
import { decodeScenePackage, encodeScenePackage } from './scene-package';
import { History, type HistoryState } from './history';
import {
  McpBridge,
  type McpNodeResult,
  type McpNodeTargetOptions,
  type McpPmScriptResult,
  type McpPmSnapshotOptions,
  type McpPmSnapshotResult,
  type McpRefModelOptions,
  type McpRefModelResult,
  type McpRunOptions,
  type McpThreeSceneOptions,
  type McpThreeSceneResult,
  type McpVtkModelOptions,
  type McpVtkModelResult,
  type McpTreeDeleteResult,
  type McpTreeNodeInfo,
  type McpTreeNodeUpdate,
  type McpTreeMoveResult,
  type McpTreeStructureNode,
  type McpTreeStructureResult,
} from './mcp-bridge';
import {
  TreeModel,
  type JsketcherNode,
  type PmNode,
  type ReferenceNode,
  type ScriptNode,
  type SketchNode,
  type ThreeModelNode,
  type VtkModelNode,
  type TreeSnapshot,
  type TreeNode,
} from './tree';

const VIEW_KEYS: ViewName[] = ['iso', 'front', 'back', 'left', 'right', 'top', 'bottom'];
/**
 * Row-major 2×2 snapshot order: front (top-left), left (top-right),
 * top (bottom-left) and isometric (bottom-right).
 */
const QUAD_VIEW_ORDER: ViewName[] = ['front', 'left', 'top', 'iso'];
const VIEW_META: Record<ViewName, { labelKey: MessageKey; icon: string }> = {
  iso: { labelKey: 'view.iso', icon: 'iso' },
  front: { labelKey: 'view.front', icon: 'viewFront' },
  back: { labelKey: 'view.back', icon: 'viewBack' },
  left: { labelKey: 'view.left', icon: 'viewLeft' },
  right: { labelKey: 'view.right', icon: 'viewRight' },
  top: { labelKey: 'view.top', icon: 'viewTop' },
  bottom: { labelKey: 'view.bottom', icon: 'viewBottom' },
};
const RENDER_MODES: RenderMode[] = ['solid', 'wireframe', 'triangles', 'no-edges'];
const RENDER_META: Record<RenderMode, { labelKey: MessageKey; icon: string }> = {
  solid: { labelKey: 'render.solid', icon: 'renderSolid' },
  wireframe: { labelKey: 'render.wireframe', icon: 'renderWire' },
  triangles: { labelKey: 'render.triangles', icon: 'renderFacets' },
  'no-edges': { labelKey: 'render.noEdges', icon: 'renderNoEdges' },
};
const VIEW_CUBE_KEY = 'mcl_web_viewcube';

const EXPORT_FORMATS: ExportFormat[] = ['step', 'brep', 'iges', 'stl'];

const EXPORT_META: Record<
  ExportFormat,
  { labelKey: MessageKey; badge: string; extension: string; mime: string }
> = {
  step: {
    labelKey: 'menu.export.step',
    badge: 'STEP',
    extension: 'step',
    mime: 'application/step',
  },
  brep: {
    labelKey: 'menu.export.brep',
    badge: 'BREP',
    extension: 'brep',
    mime: 'application/octet-stream',
  },
  iges: {
    labelKey: 'menu.export.iges',
    badge: 'IGES',
    extension: 'igs',
    mime: 'model/iges',
  },
  stl: {
    labelKey: 'menu.export.stl',
    badge: 'STL',
    extension: 'stl',
    mime: 'model/stl',
  },
};

/** Replace characters that browsers reject in a download file name. */
function safeFileName(name: string): string {
  return name.replace(/[\\/:*?"<>|]/g, '_').trim() || 'node';
}

/** Deduplicate file names inside one generated batch (case-insensitive). */
function uniqueFileName(
  base: string,
  extension: string,
  used: Set<string>,
  separator = '.',
): string {
  const stem = safeFileName(base).replace(/\.+$/, '') || 'node';
  const ext = extension.replace(/^\./, '');
  const join = (value: string): string => `${value}${separator}${ext}`;
  let candidate = join(stem);
  let index = 2;
  while (used.has(candidate.toLowerCase())) {
    candidate = join(`${stem}${separator}${index}`);
    index += 1;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

function sameColorMap(
  a: Readonly<Record<string, string>>,
  b: Readonly<Record<string, string>>,
): boolean {
  const aKeys = Object.keys(a);
  if (aKeys.length !== Object.keys(b).length) return false;
  return aKeys.every((key) => a[key] === b[key]);
}

function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('The browser could not encode the snapshot PNG'));
    }, 'image/png');
  });
}

/**
 * Rasterize an engineering-drawing SVG to a white-background PNG Blob. The
 * longest side is scaled to 2000 px so fine drawing lines remain legible.
 */
async function svgToPngBlob(svg: string): Promise<Blob> {
  const documentSvg = new DOMParser().parseFromString(svg, 'image/svg+xml');
  if (documentSvg.querySelector('parsererror')) {
    throw new Error('The engineering drawing SVG could not be parsed');
  }
  const root = documentSvg.documentElement;
  const viewBox = (root.getAttribute('viewBox') ?? '')
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  let width = 1000;
  let height = 1000;
  if (
    viewBox.length === 4 &&
    viewBox.every((value) => Number.isFinite(value)) &&
    viewBox[2] > 0 &&
    viewBox[3] > 0
  ) {
    width = viewBox[2];
    height = viewBox[3];
  } else {
    const parsedWidth = Number.parseFloat(root.getAttribute('width') ?? '');
    const parsedHeight = Number.parseFloat(root.getAttribute('height') ?? '');
    if (parsedWidth > 0 && parsedHeight > 0) {
      width = parsedWidth;
      height = parsedHeight;
    }
  }
  const maxDimension = 2000;
  const scale = maxDimension / Math.max(width, height, 1e-6);
  const pixelWidth = Math.max(1, Math.round(width * scale));
  const pixelHeight = Math.max(1, Math.round(height * scale));
  root.setAttribute('width', String(pixelWidth));
  root.setAttribute('height', String(pixelHeight));
  root.setAttribute('preserveAspectRatio', 'xMidYMid meet');
  const xml = new XMLSerializer().serializeToString(documentSvg);
  const url = URL.createObjectURL(
    new Blob([xml], { type: 'image/svg+xml;charset=utf-8' }),
  );
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = () =>
        reject(new Error('The engineering drawing SVG could not be rasterized'));
      element.src = url;
    });
    const canvas = document.createElement('canvas');
    canvas.width = pixelWidth;
    canvas.height = pixelHeight;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('The browser could not create a 2D canvas');
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, pixelWidth, pixelHeight);
    context.drawImage(image, 0, 0, pixelWidth, pixelHeight);
    return await canvasToPngBlob(canvas);
  } finally {
    URL.revokeObjectURL(url);
  }
}

function loadDataUrlImage(source: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('The snapshot image could not be decoded'));
    image.src = source;
  });
}

/** Compose four square view images into one 2×2 PNG canvas. */
async function composeSnapshotGrid(
  sources: readonly string[],
  tileSize: number,
  background: string,
): Promise<HTMLCanvasElement> {
  const tile = Math.max(64, Math.round(tileSize));
  const gap = Math.max(4, Math.round(tile * 0.015));
  const canvas = document.createElement('canvas');
  canvas.width = tile * 2 + gap * 3;
  canvas.height = tile * 2 + gap * 3;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('The browser could not create a 2D canvas');
  context.fillStyle = background;
  context.fillRect(0, 0, canvas.width, canvas.height);
  const images = await Promise.all(sources.map((source) => loadDataUrlImage(source)));
  images.forEach((image, index) => {
    const column = index % 2;
    const row = Math.floor(index / 2);
    context.drawImage(
      image,
      gap + column * (tile + gap),
      gap + row * (tile + gap),
      tile,
      tile,
    );
  });
  return canvas;
}

const PICK_CATEGORIES = ['vertex', 'edge', 'wire', 'face', 'shell', 'body'] as const;
type PickCategory = (typeof PICK_CATEGORIES)[number];

const PICK_CATEGORY_KEY: Record<PickCategory, Parameters<typeof t>[0]> = {
  vertex: 'pick.cat.vertex',
  edge: 'pick.cat.edge',
  wire: 'pick.cat.wire',
  face: 'pick.cat.face',
  shell: 'pick.cat.shell',
  body: 'pick.cat.body',
};

interface PickEntry {
  /** `pickKey` of the topology; unique per body element. */
  id: string;
  pick: PickResult;
}

/** One raw `primitives[]` object returned by the PM evaluate service. */
type PmRawPrimitive = Record<string, unknown>;

/**
 * A row in the execution-results panel. Rows are captured when the user
 * double-clicks a PM node, so later re-evaluations do not silently mutate an
 * already open result list.
 */
interface PmResultItem {
  id: string;
  nodeId: string;
  nodeName: string;
  value: PmRawPrimitive;
}

/**
 * Bottom-dock PM quick-add panels.
 *
 * Every level-1 `creator_name` group of `/api/v1/pm/definitions` becomes one
 * tab; only the creator, operator and writer categories are shown, and only
 * entries explicitly flagged with `show_in_toolbar: true`.
 */
type PmQuickCategory = Extract<PmCreatorGroup, 'creator' | 'operator'>;

const PM_QUICK_CATEGORIES: PmQuickCategory[] = ['creator', 'operator'];

const PM_QUICK_CATEGORY_KEYS: Record<PmQuickCategory, MessageKey> = {
  creator: 'pmModel.group.creator',
  operator: 'pmModel.group.operator',
};

const PM_QUICK_FALLBACK_ICONS: Record<PmQuickCategory, string> = {
  creator: 'box',
  operator: 'cubeOpen',
};

interface PmQuickSection {
  group: PmQuickCategory;
  entries: PmCreatorEntry[];
}

interface PmQuickGroup {
  name: string;
  home: string;
  sections: PmQuickSection[];
}

interface EvaluatedNodeScript {
  /** Geometry scripts only: shapes waiting for synchronous registration. */
  primitives: ScriptPrimitive[];
  /** PM scripts only: primitives with BREP that still need decoding. */
  pmPrimitives: PmPrimitive[];
  rawPmPrimitives: PmRawPrimitive[];
  /** Full PM service response for this evaluation (PM nodes only). */
  pmResult: PmEvaluateResult | null;
  /** ThreeScene nodes only: the migrated reference group awaiting commit. */
  threeScene?: ThreeReferenceScene;
}

type PmEvaluationPhase = 'request' | 'decode' | 'commit';

interface PmEvaluationProgress {
  phase: PmEvaluationPhase;
  current: number;
  total: number;
  name?: string;
}

interface PmEvaluationState extends PmEvaluationProgress {
  task: CooperativeTask;
  nodeName: string;
  cancelling: boolean;
}

/**
 * Full application state captured before a node mutation. Kernel bodies are
 * shared by reference, so undo/redo restores geometry without re-evaluating a
 * script (important for PM nodes, whose service returns random geometry).
 */
interface AppSnapshot {
  tree: TreeSnapshot;
  kernel: KernelSnapshot;
  selectedNodeId: string | null;
  selectedNodeIds: string[];
  selectedPrimitiveId: string | null;
  selectedPrimitiveIds: string[];
  selectedPickId: string | null;
  selectedPickIds: string[];
  selectedPickCategory: PickCategory | null;
  picks: PickEntry[];
  viewerSelections: PickResult[];
  folderCounter: number;
  /** Latest raw PM result objects per node, shared immutably with snapshots. */
  pmRawResults: Map<string, PmRawPrimitive[]>;
}

/** A colour picker or opacity slider drag is one history entry, not one per
 * `input` event. */
interface AppearanceSession {
  nodeId: string;
  beforeColor: string;
  beforeOpacity: number;
  /** Per-primitive overrides before the session started. */
  beforePrimitiveColors: Record<string, string>;
  snapshot: AppSnapshot;
}

/** One body captured for the runtime node clipboard (shape stays alive). */
interface ClipboardBody {
  shape: any;
  name: string;
}

/** A deep copy of a tree subtree used by copy / cut / paste. */
interface ClipboardNode {
  kind: TreeNode['type'];
  name: string;
  visible: boolean;
  expanded: boolean;
  script: string;
  color: string;
  opacity: number;
  /** Per-primitive colour overrides and PM service colours (index keys). */
  primitiveColors: Record<string, string>;
  pmPrimitiveColors: Record<string, string>;
  bodies: ClipboardBody[];
  /** PM nodes carry their cached execution results with the copied subtree. */
  pmResults?: PmRawPrimitive[];
  /** PM nodes keep their owning service through copy/cut/paste. */
  serviceUrl?: string | null;
  /** ThreeScene nodes keep their transform through copy/cut/paste. */
  threeScale?: number;
  threeUpAxis?: 'y' | 'z';
  children: ClipboardNode[];
}

interface NodeClipboard {
  items: ClipboardNode[];
  mode: 'copy' | 'cut';
}

/** Read the document-level `name` from a PM JSON source, when present. */
function pmSourceName(source: string): string | null {
  try {
    const parsed: unknown = JSON.parse(source);
    if (parsed && typeof parsed === 'object' && 'name' in parsed) {
      const name = (parsed as { name?: unknown }).name;
      if (typeof name === 'string' && name.trim()) return name.trim();
    }
  } catch {
    // The editor still submits malformed JSON so the PM service can explain it.
  }
  return null;
}

function readViewCubeVisible(): boolean {
  try {
    return localStorage.getItem(VIEW_CUBE_KEY) !== '0';
  } catch {
    return true;
  }
}

function requireElement<T extends Element>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`Missing element: ${selector}`);
  return element;
}

const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

/** Display suffix for picks turned into advanced-settings shape rows. */
const SHAPE_KIND_NAMES: Record<OccShapeKind, string> = {
  vertex: 'Vertex',
  edge: 'Edge',
  wire: 'Wire',
  face: 'Face',
  shell: 'Shell',
  solid: 'Solid',
};

/** Extension point for actions on a parametric-feature row. */
export interface FeatureContextMenuItem {
  id: string;
  labelKey: MessageKey;
  icon?: string;
  badge?: string;
  disabled?: (node: PmFeatureNode) => boolean;
  separatorBefore?: boolean;
  action: (node: PmFeatureNode) => void;
}

/** Result of the most recent PM service skill deployment. */
export interface PmSkillsDeploymentState {
  busy: boolean;
  reason: string | null;
  /** Selected workspace (empty = root) or the bridge's workspace name. */
  workspace: string | null;
  /** Backend whose skills directory was targeted (dsh -> .dsh/skills, claude -> .claude/skills). */
  backend: string | null;
  /** Relative skills directory reported by the bridge (e.g. ".dsh/skills"). */
  directory: string | null;
  services: number;
  skills: number;
  counts: AssistantSkillDeployCounts | null;
  results: AssistantSkillDeployResult[];
  error: string | null;
  startedAt: number | null;
  finishedAt: number | null;
}

/** Extension point for actions on the 3D viewport's context menu. */
export interface ViewerContextMenuItem {
  id: string;
  labelKey: MessageKey;
  icon?: string;
  disabled?: () => boolean;
  separatorBefore?: boolean;
  action: () => void;
}

export class App {
  private readonly theme: ThemeManager;
  private readonly viewer: Viewer;
  private readonly client: CadClient;
  private readonly docks: DockManager;
  private readonly menubar: MenuBar;
  private readonly editor = new ScriptEditor();
  private readonly nameDialog = new NameDialog();
  private readonly confirmDialog = new ConfirmDialog();
  private readonly tree = new TreeModel();
  private readonly bodies = new Map<string, BodyMesh>();
  private readonly history = new History<AppSnapshot>(50);

  private readonly canvas = requireElement<HTMLCanvasElement>('#viewport');
  private readonly loading = requireElement<HTMLElement>('#loading');
  private readonly loadingStatus = requireElement<HTMLElement>('#loading-status');
  private readonly loadingError = requireElement<HTMLElement>('#loading-error');
  private readonly reloadButton = requireElement<HTMLButtonElement>('#btn-reload');
  private readonly inspector = requireElement<HTMLElement>('#inspector');
  private readonly inspectorStatus = requireElement<HTMLElement>('#inspector-status');
  private readonly statsBodies = requireElement<HTMLElement>('#stat-bodies');
  private readonly statsFaces = requireElement<HTMLElement>('#stat-faces');
  private readonly statsEdges = requireElement<HTMLElement>('#stat-edges');
  private readonly statsVertices = requireElement<HTMLElement>('#stat-vertices');
  private readonly emptyState = requireElement<HTMLElement>('#empty-state');
  private readonly hintMode = requireElement<HTMLElement>('#hint-mode');
  private readonly toastHost = requireElement<HTMLElement>('#toasts');
  private readonly pmProgress = requireElement<HTMLElement>('#pm-progress');
  private readonly pmProgressTitle = requireElement<HTMLElement>('#pm-progress-title');
  private readonly pmProgressDetail = requireElement<HTMLElement>('#pm-progress-detail');
  private readonly pmProgressBar = requireElement<HTMLElement>('#pm-progress-bar');
  private readonly pmProgressCancel =
    requireElement<HTMLButtonElement>('#pm-progress-cancel');
  private readonly logPanel = new LogPanel(requireElement<HTMLElement>('#log-panel'), {
    onCleared: (count) => this.showToast(t('toast.logsCleared', { count })),
  });
  private readonly treeHost = requireElement<HTMLElement>('#geometry-tree');
  private readonly primitiveHost = requireElement<HTMLElement>('#primitive-list');
  private readonly primitiveCount = requireElement<HTMLElement>('#primitive-count');
  private readonly pickTreeHost = requireElement<HTMLElement>('#pick-tree');
  private readonly featureTreeHost = requireElement<HTMLElement>('#feature-tree');
  private readonly featureCount = requireElement<HTMLElement>('#feature-count');
  private readonly featureView = new FeatureTreeView(this.featureTreeHost, {
    onContextMenu: (node, event) => this.openFeatureContextMenu(node, event),
  });
  private readonly featureMenu = new ContextMenu();
  private readonly pmNodeMenu = new ContextMenu();
  private readonly pickTreeMenu = new ContextMenu();
  private readonly primitiveMenu = new ContextMenu();
  private readonly pmResultMenu = new ContextMenu();
  private readonly viewerMenu = new ContextMenu();
  private readonly resultViewer = new ResultViewer();
  private readonly pmModelDialog = new PmModelDialog();
  private readonly pmSettingsDialog = new PmSettingsDialog();
  private readonly pmServicesPanel: PmServicesPanel;
  private readonly workspaceDialog = new WorkspaceDialog();
  private readonly jsonValueDialog = new JsonValueDialog();
  private readonly exportFormatDialog = new ExportFormatDialog();
  private readonly pmQuickEdit = new PmQuickEditPanel(
    requireElement<HTMLElement>('#pm-quick-edit'),
    {
      onApply: (nodeId, document) => this.applyPmQuickEdit(nodeId, document),
      openJsonValue: (request) => this.jsonValueDialog.open(request),
      closeJsonValue: () => this.jsonValueDialog.close(),
    },
  );
  private readonly vtkVisualizationPanel = new VtkVisualizationPanel(
    requireElement<HTMLElement>('#vtk-visualization-panel'),
    {
      onConfigChange: (nodeId, config) =>
        this.applyVtkVisualizationConfig(nodeId, config),
      onMeshModeChange: (nodeId, meshMode) =>
        this.applyVtkModelMeshMode(nodeId, meshMode),
      onToast: (message, kind) =>
        this.showToast(message, kind === 'error' ? 'error' : 'info'),
      onLog: (message, level = 'info') =>
        this.logPanel.add(level, 'vtk', message),
    },
  );
  private readonly vtkViewer = new VtkViewer();
  private readonly resultViewers = new ResultViewerRegistry();
  private readonly resultExtractors = new ResultExtractorRegistry();
  private readonly featureMenuItems: FeatureContextMenuItem[] = [];
  private readonly viewerMenuItems: ViewerContextMenuItem[] = [];
  private readonly pmResultHost = requireElement<HTMLElement>('#pm-result-list');
  private readonly pmResultCount = requireElement<HTMLElement>('#pm-result-count');
  private readonly clearPicksButton = requireElement<HTMLButtonElement>('#btn-clear-picks');
  private readonly newGeometryButton = requireElement<HTMLButtonElement>('#btn-new-node');
  private readonly newPmButton = requireElement<HTMLButtonElement>('#btn-new-pm');
  private readonly newFolderButton = requireElement<HTMLButtonElement>('#btn-new-folder');
  private readonly addPmButton = requireElement<HTMLButtonElement>('#btn-add-pm');
  private readonly newSketchButton = requireElement<HTMLButtonElement>('#btn-new-sketch');
  private readonly loadWorkspaceButton =
    requireElement<HTMLButtonElement>('#btn-load-workspace');
  private readonly dataManagerButton =
    requireElement<HTMLButtonElement>('#btn-data-manager');
  private readonly userManagerButton =
    requireElement<HTMLButtonElement>('#btn-user-manager');
  private readonly filebrowserUser =
    requireElement<HTMLElement>('#filebrowser-user');
  private readonly filebrowserUserName =
    requireElement<HTMLElement>('#filebrowser-user-name');
  private readonly filebrowserUserAdmin =
    requireElement<HTMLElement>('#filebrowser-user-admin');
  private readonly filebrowserLogoutButton =
    requireElement<HTMLButtonElement>('#btn-filebrowser-logout');
  private readonly filebrowserLogin =
    requireElement<HTMLElement>('#filebrowser-login');
  private readonly filebrowserLoginForm =
    requireElement<HTMLFormElement>('#filebrowser-login-form');
  private readonly filebrowserUsername =
    requireElement<HTMLInputElement>('#filebrowser-username');
  private readonly filebrowserPassword =
    requireElement<HTMLInputElement>('#filebrowser-password');
  private readonly filebrowserLoginButton =
    requireElement<HTMLButtonElement>('#btn-filebrowser-login');
  private readonly filebrowserLoginError =
    requireElement<HTMLElement>('#filebrowser-login-error');
  private readonly loaderImportButton =
    requireElement<HTMLButtonElement>('#btn-import-loader');
  private readonly loaderImportInput =
    requireElement<HTMLInputElement>('#loader-import-file');
  private readonly topbar = requireElement<HTMLElement>('#topbar');
  private readonly topbarToggle =
    requireElement<HTMLButtonElement>('#btn-topbar-toggle');
  private readonly undoButton = requireElement<HTMLButtonElement>('#btn-undo');
  private readonly redoButton = requireElement<HTMLButtonElement>('#btn-redo');
  private readonly modeButtons = [...document.querySelectorAll<HTMLButtonElement>('[data-mode]')];
  private readonly pickTrigger = requireElement<HTMLButtonElement>('#btn-pick-mode');
  private readonly pickMenu = requireElement<HTMLElement>('#pick-menu');
  private readonly pickModeLabel = requireElement<HTMLElement>('#pick-mode-label');
  private readonly pickModeIcon = requireElement<HTMLElement>('#pick-mode-icon');
  private readonly viewButtons = [...document.querySelectorAll<HTMLButtonElement>('[data-view]')];
  private readonly viewTrigger = requireElement<HTMLButtonElement>('#btn-view-mode');
  private readonly viewMenu = requireElement<HTMLElement>('#view-menu');
  private readonly viewModeLabel = requireElement<HTMLElement>('#view-mode-label');
  private readonly viewModeIcon = requireElement<HTMLElement>('#view-mode-icon');
  private readonly renderTrigger = requireElement<HTMLButtonElement>('#btn-render-mode');
  private readonly renderMenu = requireElement<HTMLElement>('#render-menu');
  private readonly renderModeLabel = requireElement<HTMLElement>('#render-mode-label');
  private readonly renderModeIcon = requireElement<HTMLElement>('#render-mode-icon');
  private readonly renderButtons = [
    ...document.querySelectorAll<HTMLButtonElement>('[data-render]'),
  ];
  private readonly outputTrigger = requireElement<HTMLButtonElement>('#btn-output');
  private readonly outputMenu = requireElement<HTMLElement>('#output-menu');
  private readonly snapshotScreenButton =
    requireElement<HTMLButtonElement>('#btn-output-screen');
  private readonly snapshotModelButton =
    requireElement<HTMLButtonElement>('#btn-output-model');
  private readonly drawingButton = requireElement<HTMLButtonElement>('#btn-output-drawing');
  private readonly themeButtons = [
    ...document.querySelectorAll<HTMLButtonElement>('[data-theme-mode]'),
  ];
  private readonly fitButton = requireElement<HTMLButtonElement>('#btn-fit');
  private readonly zoomWindowButton =
    requireElement<HTMLButtonElement>('#btn-zoom-window');
  private readonly rotateLeftButton =
    requireElement<HTMLButtonElement>('#btn-rotate-left');
  private readonly rotateRightButton =
    requireElement<HTMLButtonElement>('#btn-rotate-right');
  private readonly cubeRotateLeftButton =
    requireElement<HTMLButtonElement>('#btn-cube-rotate-left');
  private readonly cubeRotateRightButton =
    requireElement<HTMLButtonElement>('#btn-cube-rotate-right');
  private readonly gridButton = requireElement<HTMLButtonElement>('#btn-grid');
  private readonly clipButton = requireElement<HTMLButtonElement>('#btn-clip');
  private readonly cubeButton = requireElement<HTMLButtonElement>('#btn-cube');
  private readonly langButton = requireElement<HTMLButtonElement>('#btn-lang');
  private readonly uploadInput = requireElement<HTMLInputElement>('#upload-source');
  private readonly uploadReferenceInput =
    requireElement<HTMLInputElement>('#upload-reference');
  private readonly uploadThreeSceneInput =
    requireElement<HTMLInputElement>('#upload-three-scene');
  private readonly uploadThreeModelInput =
    requireElement<HTMLInputElement>('#upload-three-model');
  private readonly uploadVtkModelInput =
    requireElement<HTMLInputElement>('#upload-vtk-model');
  private readonly pmTreeInput = requireElement<HTMLInputElement>('#pm-tree-import');
  private readonly uploadSceneInput = requireElement<HTMLInputElement>('#upload-scene');
  private readonly pmTimeoutInput = requireElement<HTMLInputElement>('#pm-timeout-seconds');
  private readonly pmTimeoutHint = requireElement<HTMLElement>('#pm-timeout-hint');
  private readonly savePmTimeoutButton =
    requireElement<HTMLButtonElement>('#btn-save-pm-timeout');
  private readonly resetPmTimeoutButton =
    requireElement<HTMLButtonElement>('#btn-reset-pm-timeout');
  private readonly kernelMemoryInput =
    requireElement<HTMLInputElement>('#kernel-memory-mb');
  private readonly kernelMemoryHint =
    requireElement<HTMLElement>('#kernel-memory-hint');
  private readonly kernelMemoryStatus =
    requireElement<HTMLElement>('#kernel-memory-status');
  private readonly saveKernelMemoryButton =
    requireElement<HTMLButtonElement>('#btn-save-kernel-memory');
  private readonly resetKernelMemoryButton =
    requireElement<HTMLButtonElement>('#btn-reset-kernel-memory');
  private readonly pmAutoExecuteInput = requireElement<HTMLInputElement>('#pm-auto-execute');
  private readonly pmBatchEvaluateInput =
    requireElement<HTMLInputElement>('#pm-batch-evaluate');
  private readonly brepVersionSelect =
    requireElement<HTMLSelectElement>('#brep-write-version');
  private readonly vtkViewerInput =
    requireElement<HTMLInputElement>('#vtk-viewer-enabled');
  private readonly backfaceColorInput =
    requireElement<HTMLInputElement>('#backface-color-enabled');
  private readonly sectionCapsInput =
    requireElement<HTMLInputElement>('#section-caps-enabled');
  private readonly referencePlanesInput =
    requireElement<HTMLInputElement>('#reference-planes-enabled');
  private readonly originAxesInput =
    requireElement<HTMLInputElement>('#origin-axes-enabled');
  private readonly pmSettingsModeButtons = [
    ...document.querySelectorAll<HTMLButtonElement>('[data-pm-settings-mode]'),
  ];
  private readonly pmSettingsModeHint =
    requireElement<HTMLElement>('#pm-settings-mode-hint');
  private readonly pmColorModeButtons = [
    ...document.querySelectorAll<HTMLButtonElement>('[data-pm-color-mode]'),
  ];
  private readonly pmColorModeHint =
    requireElement<HTMLElement>('#pm-color-mode-hint');
  private readonly sketchHighPrecisionProjectionInput =
    requireElement<HTMLInputElement>('#sketch-high-precision-projection');
  private readonly sketchEngineSelect =
    requireElement<HTMLSelectElement>('#sketch-engine');
  private readonly sketchEngineHint =
    requireElement<HTMLElement>('#sketch-engine-hint');
  private readonly openPmServicesButton =
    requireElement<HTMLButtonElement>('#btn-open-pm-services');
  private readonly viewCubeContainer = requireElement<HTMLElement>('#view-cube');
  private readonly axisGizmoContainer = requireElement<HTMLElement>('#axis-gizmo');
  private readonly sketchFaceHint =
    requireElement<HTMLElement>('#sketch-face-hint');
  private readonly clipFaceHint = requireElement<HTMLElement>('#clip-face-hint');
  private readonly clipPlaneDialog = new ClipPlaneDialog();
  private readonly elementAppearanceDialog = new ElementAppearanceDialog();
  private clipPlanes: ClipPlaneSpec[] = [];
  private clipActive = false;
  private clipPlanePicking = false;
  private clipPickRestoreMode: PickMode = 'face';
  private readonly nodeClipPlanes = new Map<string, ClipPlaneSpec[]>();

  private filebrowserSession: FilebrowserSession | null = null;
  private filebrowserLoginResolve: (() => void) | null = null;
  private mode: PickMode = 'face';
  private renderMode: RenderMode = 'solid';
  private snapshotBusy = false;
  private drawingBusy = false;
  private gridVisible = true;
  private viewCubeVisible = readViewCubeVisible();
  private hover: PickResult | null = null;
  private activeView: ViewName | null = 'iso';
  private topbarOpen = true;
  private ready = false;
  private busy = false;
  /** True while the sketch editor owns the viewport and its own undo stack. */
  private sketching = false;
  private sketchPlanePicking = false;
  private sketchFaceRestoreMode: PickMode = 'face';
  private sketchCameraPose: import('../viewer/Viewer').CameraPose | null = null;
  private sketchTarget: { node: SketchNode | null; parentId: string | null } | null =
    null;
  /** PlanegcsScript PM node whose embedded sketch is being edited. */
  private sketchPmTarget: PmNode | null = null;
  private sketchCounter = 0;
  private readonly sketchPlaneDialog = new SketchPlaneDialog();
  private readonly sketchEditor = new SketchEditor({
    layer: requireElement<HTMLElement>('#sketch-layer'),
    canvas: requireElement<HTMLCanvasElement>('#sketch-canvas'),
    toolbar: requireElement<HTMLElement>('#sketch-toolbar'),
    onFinish: (result) => this.commitSketchEditorResult(result),
    onCancel: () => {
      this.logPanel.info('sketch', 'Sketch editing cancelled');
    },
    onClosed: () => this.onSketchEditorClosed(),
    onLog: (level, message) => this.logPanel.add(level, 'sketch', message),
  });
  private readonly jsketcherEditor = new JsketcherEditor({
    layer: requireElement<HTMLElement>('#jsketch-layer'),
    frame: requireElement<HTMLIFrameElement>('#jsketch-frame'),
    toolbar: requireElement<HTMLElement>('#jsketch-toolbar'),
    nameInput: requireElement<HTMLInputElement>('#jsketch-name'),
    finishButton: requireElement<HTMLButtonElement>('#jsketch-finish'),
    cancelButton: requireElement<HTMLButtonElement>('#jsketch-cancel'),
    fitButton: requireElement<HTMLButtonElement>('#jsketch-fit'),
    status: requireElement<HTMLElement>('#jsketch-status'),
    planeLabel: requireElement<HTMLElement>('#jsketch-plane-label'),
  }, {
    onFinish: (result) => this.commitJsketcherEditorResult(result),
    onClosed: () => this.onJsketcherEditorClosed(),
    onLog: (level, message) => this.logPanel.add(level, 'sketch', message),
  });

  /** Geometry node whose JSketcher document is being edited. */
  private jsketcherTarget:
    | { node: TreeNode | null; parentId: string | null; plane: SketchPlane }
    | null = null;

  /** Primary selection (first selected); drives inspector, file menu and creation. */
  private selectedNodeId: string | null = null;
  /** Ordered multi-selection in the geometry tree. */
  private selectedNodeIds: string[] = [];
  private selectionAnchorId: string | null = null;
  private selectedPrimitiveId: string | null = null;
  /** Ordered multi-selection in the primitive list (first is primary). */
  private selectedPrimitiveIds: string[] = [];
  private selectedPickId: string | null = null;
  /** Ordered multi-selection in the pick tree (first is primary). */
  private selectedPickIds: string[] = [];
  /** A selected pick-tree category stands in for all of its rows. */
  private selectedPickCategory: PickCategory | null = null;
  private nodeClipboard: NodeClipboard | null = null;
  private picks: PickEntry[] = [];
  private readonly expandedCategories = new Set<PickCategory>(PICK_CATEGORIES);
  private folderCounter = 0;
  /** Suppress persistence while startup restores the saved tree. */
  private restoringTree = false;
  private treePersistTimer: number | null = null;
  private lastStoredTreeJson: string | null = null;
  private treePersistFailed = false;
  /** PM node ids whose bodies are rebuilt after the UI is already usable. */
  private restorePmNodeIds: string[] = [];
  private appearanceSession: AppearanceSession | null = null;
  private featureTree: PmFeatureTree | null = null;
  private featureTreeError: unknown = null;
  private featureTreeKey: string | null = null;
  /** PM node whose tree is open (opened by double-click / context "Open"). */
  private featureNodeId: string | null = null;
  private featureStartupSettled = false;
  /** Raw `primitives[]` from each PM node's latest successful evaluation. */
  private pmRawResults = new Map<string, PmRawPrimitive[]>();
  private pmResultItems: PmResultItem[] = [];
  private selectedPmResultIds: string[] = [];
  private pmResultAnchorId: string | null = null;
  /** Latest confirmed picker result (ready to POST to `/api/v1/pm/init`). */
  private lastPmModelSelection: PmModelSelection | null = null;
  /** True while the Add PM flow is fetching `/pm/init`. */
  private pmInitBusy = false;
  /** Loader creator chosen by the import flow, waiting for the file dialog. */
  private pendingLoaderSelection: PmModelSelection | null = null;
  /** True while the import flow reads files and creates loader nodes. */
  private loaderImportBusy = false;
  /** Reference node waiting for a replacement file, or null for a new import. */
  private pendingReferenceNodeId: string | null = null;
  /** ThreeModel node waiting for a replacement model file. */
  private pendingThreeModelNodeId: string | null = null;
  /** VtkModel node waiting for a replacement VTK file. */
  private pendingVtkModelNodeId: string | null = null;
  /** Async model loads in flight, keyed by node id. */
  private readonly pendingThreeModelLoads = new Map<
    string,
    { token: number; source: string }
  >();
  private threeModelLoadSequence = 0;
  /** True while a PM-tree archive is decoded and mounted. */
  private pmTreeImportBusy = false;
  private sceneImportBusy = false;
  /** Active cooperative PM evaluation; also blocks conflicting mutations. */
  private pmEvaluation: PmEvaluationState | null = null;

  /** Bottom-left quick-add tabs, rebuilt from the PM definitions catalogue. */
  private pmQuickGroups: PmQuickGroup[] = [];
  private pmQuickPanels: DockPanelHandle[] = [];
  private pmQuickSignature = '';

  /** Optional assistant integration (right chat tab + left settings tab). */
  private assistantPanelTab: DockPanelHandle | null = null;
  private assistantHost: HTMLElement | null = null;
  private assistantMount: AssistantPanelHandle | null = null;
  private assistantMountPromise: Promise<AssistantPanelHandle | null> | null = null;
  private assistantSettingsTab: DockPanelHandle | null = null;
  private assistantSettingsPanel: AssistantSettingsPanel | null = null;
  private workspaceTab: DockPanelHandle | null = null;
  private workspacePanel: WorkspacePanel | null = null;
  private assistantState: AssistantRuntimeState | null = null;
  private assistantLastConnection: string | null = null;
  private assistantWidenedDock = false;
  private assistantSetupDone = false;
  private readonly assistantQuestionDialog = new AssistantQuestionDialog();
  private readonly assistantPermissionDialog = new AssistantPermissionDialog();
  private readonly modelReferenceDialog = new ModelReferenceDialog();
  private readonly workspaceReferenceDialog = new WorkspaceReferenceDialog();
  private readonly drawingDialog = new DrawingDialog();
  private readonly drawingPreviewDialog = new DrawingPreviewDialog();
  private readonly drawingWorker = new DrawingWorkerClient();
  private readonly sketchProjectionWorker = new SketchProjectionClient();
  private assistantQuestionTimer: ReturnType<typeof setTimeout> | null = null;
  private assistantQuestionPolling = false;
  private assistantActiveQuestion: string | null = null;
  private readonly dismissedAssistantQuestions = new Set<string>();
  private assistantPermissionTimer: ReturnType<typeof setTimeout> | null = null;
  private assistantPermissionPolling = false;
  private assistantActivePermission: string | null = null;
  private readonly dismissedAssistantPermissions = new Set<string>();
  private pmSkillDeployTimer: ReturnType<typeof setTimeout> | null = null;
  private pmSkillDeployRunning = false;
  private pmSkillDeployPending = false;
  private pmSkillDeployKey: string | null = null;
  private pmSkillDeployPromise: Promise<void> | null = null;
  private pmSkillDeployment: PmSkillsDeploymentState = {
    busy: false,
    reason: null,
    workspace: null,
    backend: null,
    directory: null,
    services: 0,
    skills: 0,
    counts: null,
    results: [],
    error: null,
    startedAt: null,
    finishedAt: null,
  };

  /** Browser half of the HTTP MCP endpoint served by the Vite/preview server. */
  private mcpBridge: McpBridge | null = null;

  constructor() {
    initializeLanguage();
    hydrateIcons();
    this.logPanel.refreshLanguage();
    this.docks = new DockManager();
    this.logPanel.setBadgeSink((badge) => this.docks.setPanelBadge('logs', badge));
    this.pmServicesPanel = new PmServicesPanel({
      onChanged: (change) => this.onPmServicesChanged(change),
    });
    subscribePmServices(() => this.pmServicesPanel.refresh());
    this.installLogCapture();
    // Persist synchronously on navigation so a reload cannot lose the last
    // debounced tree change.
    window.addEventListener('pagehide', () => this.persistTreeState());
    this.logPanel.info('app', 'Application starting');
    if (!isFilebrowserEnabled()) this.setupAssistant();
    this.menubar = new MenuBar(requireElement<HTMLElement>('#menubar'));
    this.setupFileMenu();
    this.syncVtkViewerBinding();
    this.resultExtractors.register(
      createVtkResultExtractor(),
      VTK_VIEWER_DOMAIN_ID,
      VTK_RESULT_DOMAIN_TYPES,
    );
    subscribePmIcons(() => {
      this.renderTree();
      this.renderInspector();
      this.renderPmQuickPanels();
    });

    this.theme = new ThemeManager();
    this.viewer = new ViewerClass(
      this.canvas,
      requireElement<HTMLCanvasElement>('#gizmo-canvas'),
      requireElement<HTMLCanvasElement>('#axis-canvas'),
      {
        onHover: this.onHover,
        onSelect: this.onSelect,
        onReferenceSelect: this.onReferenceSelect,
        onViewChange: this.onViewChange,
        onContextMenu: this.onViewerContextMenu,
        onZoomWindowChange: this.onZoomWindowChange,
      },
    );
    this.viewer.setTheme(this.theme.resolved);
    this.viewer.setBackfaceColored(getBackfaceColored());
    this.viewer.setSectionCapsVisible(getSectionCapsVisible());
    this.viewer.setReferencePlanesVisible(getReferencePlanesVisible());
    this.viewer.setOriginAxesVisible(getOriginAxesVisible());
    this.theme.subscribe((theme) => {
      this.viewer.setTheme(theme);
      this.updateThemeUI();
      this.pmSettingsDialog.refreshTheme(theme);
      this.jsonValueDialog.refreshTheme(theme);
      this.editor.refreshTheme(theme);
      this.sketchEditor.refreshTheme();
    });

    this.client = new CadClient();

    this.bindEvents();
    this.setupTopbarToggle();
    this.renderSettings();
    this.updateHistoryUI();
    this.updateModeUI();
    this.updateViewUI();
    this.updateRenderUI();
    this.updateGridUI();
    this.updateGizmoUI();
    this.updateThemeUI();
    this.updateHint();
    this.updateStats();
    this.renderPanels();
    this.updateEmptyState();

    onLanguageChange(this.onLanguageChanged);

    // Definitions are session-stable: fetch them once at startup so the model
    // picker can open instantly later without contacting the service again.
    // File Browser mode waits for the login gate before touching any service.
    if (!isFilebrowserEnabled()) void this.prefetchPmDefinitions();
    void this.init();
    this.setupMcpBridge();
  }

  /** Live OCCT kernel: `app.kernel.occ` is the Embind module itself. */
  get kernel() {
    return this.client.kernel;
  }

  get occ(): any {
    return this.client.occ;
  }

  /** Geometry tree model (folders + script nodes). */
  getTreeModel(): TreeModel {
    return this.tree;
  }

  /** Browser side of the MCP channel (`/mcp` on the application origin). */
  getMcpBridge(): McpBridge | null {
    return this.mcpBridge;
  }

  /** Resizable dock manager for the left, right and bottom sidebars. */
  getDocks(): DockManager {
    return this.docks;
  }

  /**
   * Register a new panel at runtime on the left, right or bottom dock.
   * `body` can be filled with any DOM content; resized dock sizes persist.
   */
  registerDockPanel(config: DockPanelConfig): DockPanelHandle {
    return this.docks.registerPanel(config);
  }

  // ---------- HTTP MCP endpoint (agent -> CAD) ----------

  /**
   * Subscribe to commands from the server-side MCP endpoint. This channel is
   * independent of the assistant: the MCP service only needs this tab open.
   */
  private setupMcpBridge(): void {
    if (this.mcpBridge) return;
    this.mcpBridge = new McpBridge({
      runPmScript: (script, options) => this.runPmScriptFromMcp(script, options),
      snapshotPmScript: (script, options) =>
        this.snapshotPmScriptFromMcp(script, options),
      loadReferenceFile: (name, content, options) =>
        this.loadReferenceFileFromMcp(name, content, options),
      loadRefModel: (name, content, options) =>
        this.loadRefModelFromMcp(name, content, options),
      loadThreeScene: (script, options) =>
        this.loadThreeSceneFromMcp(script, options),
      loadVtkModel: (name, content, options) =>
        this.loadVtkModelFromMcp(name, content, options),
      runOcctScript: (name, script, options) =>
        this.runGeometryScriptFromMcp('run_occt_script', name, script, options),
      runSmlibScript: (name, script, options) =>
        this.runGeometryScriptFromMcp('run_smlib_script', name, script, options),
      getTreeStructure: async () => this.getTreeStructureFromMcp(),
      createTreeFolder: async (name, parentId) =>
        this.createTreeFolderFromMcp(name, parentId),
      updateTreeNode: async (update) => this.updateTreeNodeFromMcp(update),
      deleteTreeNodes: async (nodeIds) => this.deleteTreeNodesFromMcp(nodeIds),
      moveTreeNode: async (nodeId, parentId) =>
        this.moveTreeNodeFromMcp(nodeId, parentId),
      onLog: (message, level = 'info') => this.logPanel.add(level, 'mcp', message),
    });
    this.mcpBridge.connect();
  }

  /**
   * Create a PM node from an MCP `run_pm_script` call. The payload is the
   * document content (never a path); after a local JSON-object check it goes
   * through `commitScriptNode`, so evaluation, history, selection and error
   * handling stay identical to the editor and workspace-import paths.
   */
  private async runPmScriptFromMcp(
    script: string,
    options: McpRunOptions = {},
  ): Promise<McpPmScriptResult> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(script);
    } catch {
      throw new Error('The "script" argument is not valid JSON.');
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('The "script" argument must be a JSON object.');
    }
    if (!this.ready) {
      throw new Error('The CAD application is still loading; retry in a moment.');
    }
    if (this.isMutationBlocked() || this.editor.isOpen) {
      throw new Error(
        'The CAD application is busy (an editor is open or a PM evaluation is running); retry when it is idle.',
      );
    }
    const target = this.resolveMcpNodeTarget(options.nodeId, 'pm');
    const parentId = target ? target.parentId : this.resolveMcpParentId(options.parentId);
    const normalized = normalizePmScriptSource(script);
    if (normalized.converted) {
      this.logPanel.info('mcp', 'Converted a lite PM document into a FeatureCollection');
    }
    const document = normalized.document ?? (parsed as Record<string, unknown>);
    const rawName = document.name;
    const name =
      typeof rawName === 'string' && rawName.trim()
        ? rawName.trim()
        : (target?.name ?? t('mcp.nodeName'));
    const evaluated = await this.commitScriptNode(
      target,
      'pm',
      name,
      normalized.source,
      parentId,
      undefined,
      { forceEvaluate: true },
    );
    if (!evaluated?.pmResult) {
      throw new Error('The PM service response was not available after evaluating the node.');
    }
    if (target) this.selectMcpTreeNode(target.id);
    const selected = this.getSelectedNode();
    const nodeId = selected && selected.type !== 'folder' ? selected.id : '';
    const bodyCount = selected && selected.type !== 'folder' ? selected.bodyIds.length : 0;
    if (options.highlight === true && nodeId) {
      this.isolateScriptNode(nodeId);
      this.logPanel.info(
        'mcp',
        `Highlighted PM node "${name}"; all other script nodes were hidden`,
      );
    }
    this.logPanel.info(
      'mcp',
      `${target ? 'Updated' : 'Created'} PM node "${name}" (${bodyCount} bodies) from run_pm_script`,
    );
    return {
      nodeId,
      name,
      bodyCount,
      pmResult: evaluated.pmResult.rawResponse,
    };
  }

  /**
   * Evaluate a PM script only to render snapshots. No node, body, selection,
   * history entry or PM result cache is created. The temporary bodies live
   * inside the viewer for one synchronous capture and are then removed.
   */
  private async snapshotPmScriptFromMcp(
    script: string,
    options: McpPmSnapshotOptions = {},
  ): Promise<McpPmSnapshotResult> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(script);
    } catch {
      throw new Error('The "script" argument is not valid JSON.');
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('The "script" argument must be a JSON object.');
    }
    this.assertMcpCanMutate();

    const snapshots = options.snapshots !== false;
    const layout = options.layout === 'quad' ? 'quad' : 'views';
    const modelFiles = [...new Set(options.modelFiles ?? [])];
    for (const format of modelFiles) {
      if (
        format !== 'brep' &&
        format !== 'step' &&
        format !== 'iges' &&
        format !== 'stl'
      ) {
        throw new Error(`Unsupported model file format "${format}".`);
      }
    }
    if (!snapshots && !options.drawing && modelFiles.length === 0) {
      throw new Error('Request at least one of snapshots, drawing or model files.');
    }

    const views: ViewName[] = [];
    if (snapshots) {
      const requestedViews =
        layout === 'quad'
          ? QUAD_VIEW_ORDER
          : options.views && options.views.length > 0
            ? options.views
            : ['iso'];
      for (const view of requestedViews) {
        if (!VIEW_KEYS.includes(view as ViewName)) {
          throw new Error(
            `Unsupported snapshot view "${view}". Use ${VIEW_KEYS.join(', ')}.`,
          );
        }
        if (!views.includes(view as ViewName)) views.push(view as ViewName);
      }
    }
    const requestedSize = Math.round(options.size ?? 1024);
    const size = Math.min(
      2048,
      Math.max(256, Number.isFinite(requestedSize) ? requestedSize : 1024),
    );

    const normalized = normalizePmScriptSource(script);
    if (normalized.converted) {
      this.logPanel.info('mcp', 'Converted a lite PM document into a FeatureCollection');
    }
    const document = normalized.document ?? (parsed as Record<string, unknown>);
    const documentName =
      typeof document.name === 'string' && document.name.trim()
        ? document.name.trim()
        : '';
    const base =
      safeFileName(options.name?.trim() || documentName || 'pm-snapshot')
        .replace(/\.(png|svg|dxf|brep|step|stp|iges|igs|stl)$/i, '')
        .trim() || 'pm-snapshot';

    const started = performance.now();
    const evaluated = await this.evaluateNodeScript(
      'pm',
      normalized.source,
      undefined,
      undefined,
      base,
    );
    const built = await this.buildPmBodies(evaluated);
    if (built.length === 0) {
      throw new Error('The PM script produced no BREP primitives for the requested outputs.');
    }
    const shapes = built.map((body) => body.body.shape);

    let images: McpPmSnapshotResult['images'] = [];
    if (snapshots) {
      const colors = this.snapshotColors();
      const captures = this.viewer.captureDetachedBodies(
        built.map((body, index) => {
          const color = evaluated.pmPrimitives[index]?.color;
          return {
            mesh: body.mesh,
            ...(color ? { color: pmRgbToHex(color) } : {}),
          };
        }),
        {
          bodyIds: [],
          views: views.map((view) => ({ view, label: view })),
          size,
          background: colors.background,
          labelColor: colors.label,
          showLabels: false,
          sharedScale: layout === 'quad',
        },
      );
      if (!captures || captures.length === 0) {
        throw new Error('No snapshot images were rendered.');
      }
      const prefix = 'data:image/png;base64,';
      if (layout === 'quad') {
        if (captures.slice(0, 4).some((capture) => !capture.dataUrl.startsWith(prefix))) {
          throw new Error('The browser did not produce PNG snapshot data.');
        }
        const grid = await composeSnapshotGrid(
          captures.slice(0, 4).map((capture) => capture.dataUrl),
          size,
          colors.background,
        );
        const dataUrl = grid.toDataURL('image/png');
        if (!dataUrl.startsWith(prefix)) {
          throw new Error('The browser did not produce the quad snapshot PNG.');
        }
        images = [
          {
            view: 'quad',
            name: `${base}-quad.png`,
            mimeType: 'image/png' as const,
            width: grid.width,
            height: grid.height,
            data: dataUrl.slice(prefix.length),
          },
        ];
      } else {
        images = captures.map((capture) => {
          if (!capture.dataUrl.startsWith(prefix)) {
            throw new Error('The browser did not produce PNG snapshot data.');
          }
          return {
            view: capture.view,
            name: `${base}-${capture.view}.png`,
            mimeType: 'image/png' as const,
            width: size,
            height: size,
            data: capture.dataUrl.slice(prefix.length),
          };
        });
      }
    }

    const drawings: McpPmSnapshotResult['drawings'] = [];
    if (options.drawing) {
      const formats = [
        ...new Set(
          (options.drawing.formats && options.drawing.formats.length > 0
            ? options.drawing.formats
            : ['svg']
          ).filter(
            (format): format is DrawingFormat => format === 'svg' || format === 'dxf',
          ),
        ),
      ];
      if (formats.length === 0) {
        throw new Error('Drawing formats must include "svg" or "dxf".');
      }
      const drawingViews: DrawingViewName[] = [];
      for (const view of options.drawing.views && options.drawing.views.length > 0
        ? options.drawing.views
        : ['front', 'top', 'left']) {
        if (
          view !== 'front' &&
          view !== 'back' &&
          view !== 'left' &&
          view !== 'right' &&
          view !== 'top' &&
          view !== 'bottom'
        ) {
          throw new Error(`Unsupported drawing view "${view}".`);
        }
        if (!drawingViews.includes(view)) drawingViews.push(view);
      }
      const projection: DrawingProjection =
        options.drawing.projection === 'third-angle'
          ? 'third-angle'
          : 'first-angle';
      const gap =
        typeof options.drawing.gap === 'number' &&
        Number.isFinite(options.drawing.gap) &&
        options.drawing.gap >= 0
          ? options.drawing.gap
          : null;
      const rendered = await this.renderDrawingFromShapes(
        shapes,
        {
          views: drawingViews,
          projection,
          hidden: options.drawing.hidden !== false,
          tangentEdges: options.drawing.tangentEdges === true,
          gap,
        },
        formats,
        formats.includes('svg'),
      );
      for (const format of formats) {
        const text = format === 'svg' ? rendered.svg : rendered.dxf;
        if (!text) {
          throw new Error(`The drawing worker returned no ${format.toUpperCase()} data.`);
        }
        drawings.push({
          format,
          name: `${base}-drawing.${format}`,
          mimeType: format === 'svg' ? 'image/svg+xml' : 'application/dxf',
          data: bytesToBase64(new TextEncoder().encode(text)),
        });
      }
    }

    const files: McpPmSnapshotResult['files'] = [];
    for (const format of modelFiles) {
      const exportFormat = format as ExportFormat;
      const meta = EXPORT_META[exportFormat];
      try {
        const bytes = this.client.exportShapes(
          shapes,
          exportFormat,
          exportFormat === 'brep'
            ? { brepVersion: getBrepWriteVersion() }
            : undefined,
        );
        files.push({
          format,
          name: `${base}.${meta.extension}`,
          mimeType: meta.mime,
          data: bytesToBase64(bytes),
        });
      } catch (error) {
        throw new Error(
          `${meta.badge} export failed: ${this.client.describeError(error)}`,
        );
      }
    }

    const elapsedMs = Math.round(performance.now() - started);
    this.logPanel.info(
      'mcp',
      `Rendered PM output "${base}" (${built.length} bodies, ` +
        `${images.length} PNG, ${drawings.length} drawing, ${files.length} model file(s)) ` +
        'without creating a node',
    );
    return {
      name: base,
      layout,
      size,
      bodyCount: built.length,
      primitiveCount: evaluated.pmPrimitives.length,
      elapsedMs,
      images,
      drawings,
      files,
    };
  }

  /**
   * Make one script node the only visible model. Folders stay visible, but
   * every other script node is hidden; the target's ancestors are opened so
   * the new node cannot disappear inside a previously hidden folder.
   */
  private assertMcpCanMutate(): void {
    if (!this.ready) {
      throw new Error('The CAD application is still loading; retry in a moment.');
    }
    if (this.isMutationBlocked() || this.editor.isOpen) {
      throw new Error(
        'The CAD application is busy (an editor is open or an evaluation is running); retry when it is idle.',
      );
    }
  }

  private mcpSelectedNodeResult(name: string, format?: string): McpNodeResult {
    const selected = this.getSelectedNode();
    const nodeId = selected && selected.type !== 'folder' ? selected.id : '';
    const bodyCount =
      selected && selected.type !== 'folder' ? selected.bodyIds.length : 0;
    return {
      nodeId,
      name,
      bodyCount,
      ...(format ? { format } : {}),
    };
  }

  private assertMcpReadyForRead(): void {
    if (!this.ready) {
      throw new Error('The CAD application is still loading; retry in a moment.');
    }
  }

  /** Resolve an MCP `parent_id` to an existing folder id (null = root). */
  private resolveMcpParentId(parentId: string | null | undefined): string | null {
    if (parentId === undefined || parentId === null) return null;
    const parent = this.tree.get(parentId);
    if (!parent) {
      throw new Error(`Parent folder "${parentId}" was not found.`);
    }
    if (parent.type !== 'folder') {
      throw new Error(`Parent node "${parentId}" is not a folder.`);
    }
    return parent.id;
  }

  /** Resolve an MCP `node_id` update target and verify its node type. */
  private resolveMcpNodeTarget(
    nodeId: string | null | undefined,
    expectedType: ScriptNode['type'],
  ): ScriptNode | null {
    if (!nodeId) return null;
    const node = this.tree.get(nodeId);
    if (!node) {
      throw new Error(`Tree node "${nodeId}" was not found.`);
    }
    if (node.type === 'folder') {
      throw new Error(`Tree node "${nodeId}" is a folder, not a ${expectedType} node.`);
    }
    if (node.type !== expectedType) {
      throw new Error(
        `Tree node "${nodeId}" is a ${node.type} node, not a ${expectedType} node.`,
      );
    }
    return node;
  }

  /** Select and reveal a node created or updated through an MCP tool. */
  private selectMcpTreeNode(nodeId: string): void {
    if (!this.tree.get(nodeId)) return;
    this.tree.expandAncestors(nodeId);
    this.applyNodeSelection([nodeId]);
    this.clearSubSelections();
    this.renderPanels();
  }

  private mcpTreeNodeInfo(node: TreeNode, changed?: string[]): McpTreeNodeInfo {
    return {
      nodeId: node.id,
      name: node.name,
      type: node.type,
      parentId: node.parentId,
      visible: node.visible,
      ...(node.type === 'folder'
        ? { expanded: node.expanded }
        : { color: node.color, opacity: node.opacity }),
      ...(changed ? { changed } : {}),
    };
  }

  private normalizeMcpColor(value: string): string {
    const text = value.trim();
    const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(text);
    if (short) {
      return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`.toLowerCase();
    }
    if (/^#[0-9a-f]{6}$/i.test(text)) return text.toLowerCase();
    throw new Error(`Invalid colour "${value}". Use a #RRGGBB or #RGB hex colour.`);
  }

  /**
   * `get_tree_structure`: expose only the geometry-tree hierarchy metadata
   * (ids, types, names, visibility/expanded flags and children). Scripts,
   * files, colours, body ids and other node contents are deliberately omitted.
   */
  private getTreeStructureFromMcp(): McpTreeStructureResult {
    this.assertMcpReadyForRead();
    const build = (node: TreeNode): McpTreeStructureNode => ({
      id: node.id,
      type: node.type,
      name: node.name,
      parentId: node.parentId,
      visible: node.visible,
      ...(node.type === 'folder' ? { expanded: node.expanded } : {}),
      children:
        node.type === 'folder'
          ? this.tree.children(node.id).map(build)
          : [],
    });
    const roots = this.tree.roots().map(build);
    const scriptNodeCount = this.allScriptNodes().length;
    return {
      isEmpty: this.tree.size === 0,
      roots,
      totalNodes: this.tree.size,
      folderCount: this.tree.size - scriptNodeCount,
      scriptNodeCount,
      selectedNodeIds: [...this.selectedNodeIds],
    };
  }

  /** `create_tree_folder`: create a folder under `parent_id` (or the root). */
  private createTreeFolderFromMcp(
    name: string,
    parentId: string | null,
  ): McpTreeNodeInfo {
    this.assertMcpCanMutate();
    const folderName = typeof name === 'string' ? name.trim() : '';
    if (!folderName) throw new Error('The folder name is empty.');
    const parent = this.resolveMcpParentId(parentId);
    this.flushAppearanceSession();
    const before = this.captureSnapshot();
    const folder = this.tree.createFolder(folderName, parent);
    this.folderCounter += 1;
    this.tree.expandAncestors(folder.id);
    this.applyNodeSelection([folder.id]);
    this.clearSubSelections();
    this.renderPanels();
    this.commitHistory(before);
    this.showToast(t('toast.folderCreatedName', { name: folder.name }));
    this.logPanel.info(
      'mcp',
      `Created folder "${folder.name}" (${folder.id}) from create_tree_folder`,
    );
    return this.mcpTreeNodeInfo(folder);
  }

  /** `update_tree_node`: rename, restyle or toggle visibility/folder state. */
  private updateTreeNodeFromMcp(update: McpTreeNodeUpdate): McpTreeNodeInfo {
    this.assertMcpCanMutate();
    const node = this.tree.get(update.nodeId);
    if (!node) {
      throw new Error(`Tree node "${update.nodeId}" was not found.`);
    }
    if (
      update.name === undefined &&
      update.color === undefined &&
      update.opacity === undefined &&
      update.visible === undefined &&
      update.expanded === undefined
    ) {
      throw new Error(
        'Provide at least one of name, color, opacity, visible or expanded.',
      );
    }
    let name: string | undefined;
    if (update.name !== undefined) {
      name = update.name.trim();
      if (!name) throw new Error('The node name is empty.');
    }
    let color: string | undefined;
    if (update.color !== undefined) {
      if (node.type === 'folder') {
        throw new Error('Folders do not have a colour.');
      }
      color = this.normalizeMcpColor(update.color);
    }
    let opacity: number | undefined;
    if (update.opacity !== undefined) {
      if (node.type === 'folder') {
        throw new Error('Folders do not have an opacity.');
      }
      if (!Number.isFinite(update.opacity) || update.opacity < 0 || update.opacity > 1) {
        throw new Error('opacity must be a number between 0 and 1.');
      }
      opacity = update.opacity;
    }
    if (update.expanded !== undefined && node.type !== 'folder') {
      throw new Error('Only folders have an expanded state.');
    }

    this.flushAppearanceSession();
    const before = this.captureSnapshot();
    const changed: string[] = [];
    if (name !== undefined && name !== node.name) {
      node.name = name;
      changed.push('name');
    }
    if (color !== undefined && node.type !== 'folder' && color !== node.color) {
      node.color = color;
      if (node.type === 'pm' && getPmColorMode() === 'primitive') {
        node.primitiveColors = Object.fromEntries(
          node.bodyIds.map((_, index) => [String(index), color!]),
        );
      } else {
        node.primitiveColors = {};
      }
      changed.push('color');
    }
    if (opacity !== undefined && node.type !== 'folder' && opacity !== node.opacity) {
      node.opacity = opacity;
      changed.push('opacity');
    }
    if (update.visible !== undefined && update.visible !== node.visible) {
      node.visible = update.visible;
      changed.push('visible');
    }
    if (
      update.expanded !== undefined &&
      node.type === 'folder' &&
      update.expanded !== node.expanded
    ) {
      node.expanded = update.expanded;
      changed.push('expanded');
    }
    if (changed.length > 0) {
      this.refreshBodyAppearance();
      this.renderPanels();
      this.commitHistory(before);
      this.logPanel.info(
        'mcp',
        `Updated tree node "${node.name}" (${node.id}): ${changed.join(', ')}`,
      );
    } else {
      this.renderPanels();
    }
    return this.mcpTreeNodeInfo(node, changed);
  }

  /** `delete_tree_nodes`: recursively delete one or more nodes/folders. */
  private deleteTreeNodesFromMcp(nodeIds: string[]): McpTreeDeleteResult {
    this.assertMcpCanMutate();
    const unique = [...new Set(nodeIds.map((id) => id.trim()).filter(Boolean))];
    if (unique.length === 0) throw new Error('No node ids were provided.');
    for (const id of unique) {
      if (!this.tree.get(id)) throw new Error(`Tree node "${id}" was not found.`);
    }
    const targets = this.topLevelNodeIds(unique);
    const deleted: Array<{ id: string; name: string; type: string }> = [];
    const visit = (id: string): void => {
      const node = this.tree.get(id);
      if (!node) return;
      deleted.push({ id: node.id, name: node.name, type: node.type });
      if (node.type === 'folder') {
        for (const child of this.tree.children(node.id)) visit(child.id);
      }
    };
    for (const id of targets) visit(id);
    this.deleteNodes(targets, 'toast.nodesDeleted');
    this.logPanel.info(
      'mcp',
      `Deleted ${deleted.length} tree node(s) from delete_tree_nodes`,
    );
    return { deleted, deletedCount: deleted.length };
  }

  /** `move_tree_node`: reparent a node under a folder (or the tree root). */
  private moveTreeNodeFromMcp(
    nodeId: string,
    parentId: string | null,
  ): McpTreeMoveResult {
    this.assertMcpCanMutate();
    const node = this.tree.get(nodeId);
    if (!node) throw new Error(`Tree node "${nodeId}" was not found.`);
    const parent = this.resolveMcpParentId(parentId);
    if (parent !== null) {
      let cursor: TreeNode | null = this.tree.get(parent);
      while (cursor) {
        if (cursor.id === node.id) {
          throw new Error('A folder cannot be moved into itself or one of its descendants.');
        }
        cursor = cursor.parentId ? this.tree.get(cursor.parentId) : null;
      }
    }
    if (node.parentId === parent) {
      return { nodeId: node.id, parentId: node.parentId, moved: false };
    }
    this.flushAppearanceSession();
    const before = this.captureSnapshot();
    const moved = this.tree.move(node.id, parent);
    if (moved) {
      this.tree.expandAncestors(node.id);
      this.renderPanels();
      this.commitHistory(before);
      const targetName =
        parent === null
          ? 'the tree root'
          : `folder "${this.tree.get(parent)?.name ?? parent}"`;
      this.logPanel.info(
        'mcp',
        `Moved tree node "${node.name}" (${node.id}) into ${targetName}`,
      );
    }
    return { nodeId: node.id, parentId: node.parentId, moved };
  }

  /**
   * Capture the requested views of the currently visible scene (CAD bodies
   * plus attached reference scenes) for an MCP reference-node tool.
   */
  private async captureMcpReferenceSnapshots(
    base: string,
    layout: 'views' | 'quad',
    views: ViewName[],
    size: number,
    warnings: string[],
  ): Promise<McpPmSnapshotResult['images']> {
    const targets = this.visibleSceneSnapshotTargets();
    const colors = this.snapshotColors();
    const captures = this.viewer.captureModelViews({
      bodyIds: targets.bodyIds,
      referenceSceneIds: targets.referenceSceneIds,
      views: views.map((view) => ({ view, label: view })),
      size,
      background: colors.background,
      labelColor: colors.label,
      showLabels: false,
      sharedScale: layout === 'quad',
    });
    if (!captures || captures.length === 0) {
      warnings.push('The loaded scene has no visible geometry to render in a snapshot.');
      return [];
    }
    const prefix = 'data:image/png;base64,';
    if (layout === 'quad') {
      if (
        captures.slice(0, 4).some((capture) => !capture.dataUrl.startsWith(prefix))
      ) {
        throw new Error('The browser did not produce PNG snapshot data.');
      }
      const grid = await composeSnapshotGrid(
        captures.slice(0, 4).map((capture) => capture.dataUrl),
        size,
        colors.background,
      );
      const dataUrl = grid.toDataURL('image/png');
      if (!dataUrl.startsWith(prefix)) {
        throw new Error('The browser did not produce the quad snapshot PNG.');
      }
      return [
        {
          view: 'quad',
          name: `${base}-quad.png`,
          mimeType: 'image/png' as const,
          width: grid.width,
          height: grid.height,
          data: dataUrl.slice(prefix.length),
        },
      ];
    }
    return captures.map((capture) => {
      if (!capture.dataUrl.startsWith(prefix)) {
        throw new Error('The browser did not produce PNG snapshot data.');
      }
      return {
        view: capture.view,
        name: `${base}-${capture.view}.png`,
        mimeType: 'image/png' as const,
        width: size,
        height: size,
        data: capture.dataUrl.slice(prefix.length),
      };
    });
  }

  /**
   * Create a ThreeScene reference node from an MCP `load_three_scene` call.
   * The node stores the supplied `createScene()` script verbatim, renders its
   * migrated THREE.Group in the shared Viewer scene and stays outside the OCCT
   * body table. The optional snapshot images capture the resulting visible
   * scene so the caller can inspect and iterate on the generated scene.
   */
  private async loadThreeSceneFromMcp(
    script: string,
    options: McpThreeSceneOptions = {},
  ): Promise<McpThreeSceneResult> {
    this.assertMcpCanMutate();
    if (typeof script !== 'string' || !script.trim()) {
      throw new Error('The scene script is empty.');
    }
    const target = this.resolveMcpNodeTarget(options.nodeId, 'three-scene');
    const parentId = target ? target.parentId : this.resolveMcpParentId(options.parentId);
    const scale = options.scale ?? 1;
    if (!Number.isFinite(scale) || scale <= 0) {
      throw new Error('scale must be a positive finite number.');
    }
    const upAxis: 'y' | 'z' = options.upAxis === 'z' ? 'z' : 'y';
    const name = options.name?.trim() || target?.name || t('mcp.threeSceneName');
    const snapshots = options.snapshots !== false;
    const layout = options.layout === 'quad' ? 'quad' : 'views';
    const views: ViewName[] = [];
    if (snapshots) {
      const requested =
        layout === 'quad'
          ? QUAD_VIEW_ORDER
          : options.views && options.views.length > 0
            ? options.views
            : ['iso'];
      for (const view of requested) {
        if (!VIEW_KEYS.includes(view as ViewName)) {
          throw new Error(
            `Unsupported snapshot view "${view}". Use ${VIEW_KEYS.join(', ')}.`,
          );
        }
        if (!views.includes(view as ViewName)) views.push(view as ViewName);
      }
    }
    const requestedSize = Math.round(options.size ?? 1024);
    const size = Math.min(
      2048,
      Math.max(256, Number.isFinite(requestedSize) ? requestedSize : 1024),
    );

    await this.commitScriptNode(
      target,
      'three-scene',
      name,
      script,
      parentId,
      undefined,
      {
        threeScale: scale,
        threeUpAxis: upAxis,
      },
    );
    if (target) this.selectMcpTreeNode(target.id);
    const selected = this.getSelectedNode();
    const nodeId =
      target?.id ?? (selected && selected.type === 'three-scene' ? selected.id : '');
    const reference = nodeId ? this.viewer.getReferenceScene(nodeId) : null;
    const stats = reference?.stats ?? this.viewer.getReferenceScene()?.stats;
    if (!stats) {
      throw new Error('The ThreeScene connection could not be created.');
    }
    const warnings = [...stats.warnings];
    for (const warning of warnings) this.logPanel.warn('mcp', warning);
    this.viewer.fit(true);

    let images: McpPmSnapshotResult['images'] = [];
    if (snapshots) {
      const base =
        safeFileName(options.name?.trim() || name || 'three-scene')
          .replace(/\.(png|js)$/i, '')
          .trim() || 'three-scene';
      images = await this.captureMcpReferenceSnapshots(
        base,
        layout,
        views,
        size,
        warnings,
      );
    }

    this.logPanel.info(
      'mcp',
      `${target ? 'Updated' : 'Created'} ThreeScene reference node "${name}" (${stats.objectCount} object(s), ` +
        `${stats.meshCount} mesh(es), ${stats.lightCount} light(s), scale ${scale}, up axis ${upAxis}, ` +
        `${images.length} snapshot image(s))`,
    );
    this.showToast(
      t('toast.threeSceneLoaded', {
        meshes: stats.meshCount,
        lights: stats.lightCount,
      }),
    );
    return {
      loaded: true,
      nodeId,
      name,
      objectCount: stats.objectCount,
      meshCount: stats.meshCount,
      lightCount: stats.lightCount,
      ignoredCameraCount: stats.ignoredCameraCount,
      ignoredBackground: stats.ignoredBackground,
      ignoredFog: stats.ignoredFog,
      ignoredEnvironment: stats.ignoredEnvironment,
      scale,
      upAxis,
      warnings,
      layout,
      size,
      images,
    };
  }

  /**
   * Create a `three-model` reference node from an MCP `load_ref_model` call.
   * The server sends the model file as raw text or base64; this browser method
   * decodes it, stores it as a self-contained three-model script, lets the
   * three.js loader ecosystem build the display-only reference group and
   * optionally returns PNG snapshots of the visible scene.
   */
  private async loadRefModelFromMcp(
    name: string,
    content: string,
    options: McpRefModelOptions = {},
  ): Promise<McpRefModelResult> {
    this.assertMcpCanMutate();
    const target = this.resolveMcpNodeTarget(options.nodeId, 'three-model');
    const parentId = target ? target.parentId : this.resolveMcpParentId(options.parentId);
    const decoded = decodeMcpModelFile(name, content, options.format);
    const scale = options.scale ?? 1;
    if (!Number.isFinite(scale) || scale <= 0) {
      throw new Error('scale must be a positive finite number.');
    }
    const upAxis: 'y' | 'z' =
      options.upAxis === 'y' || options.upAxis === 'z'
        ? options.upAxis
        : threeModelDefaultUpAxis(decoded.format);
    const snapshots = options.snapshots !== false;
    const layout = options.layout === 'quad' ? 'quad' : 'views';
    const views: ViewName[] = [];
    if (snapshots) {
      const requested =
        layout === 'quad'
          ? QUAD_VIEW_ORDER
          : options.views && options.views.length > 0
            ? options.views
            : ['iso'];
      for (const view of requested) {
        if (!VIEW_KEYS.includes(view as ViewName)) {
          throw new Error(
            `Unsupported snapshot view "${view}". Use ${VIEW_KEYS.join(', ')}.`,
          );
        }
        if (!views.includes(view as ViewName)) views.push(view as ViewName);
      }
    }
    const requestedSize = Math.round(options.size ?? 1024);
    const size = Math.min(
      2048,
      Math.max(256, Number.isFinite(requestedSize) ? requestedSize : 1024),
    );

    const source = buildThreeModelScript(
      decoded.fileName,
      decoded.format,
      decoded.bytes,
      { scale, upAxis, animation: options.animation },
    );
    await this.commitScriptNode(
      target,
      'three-model',
      decoded.nodeName,
      source,
      parentId,
    );
    if (target) this.selectMcpTreeNode(target.id);
    const selected = this.getSelectedNode();
    const nodeId =
      target?.id ?? (selected && selected.type === 'three-model' ? selected.id : '');
    const reference = nodeId ? this.viewer.getReferenceScene(nodeId) : null;
    const stats = reference?.stats;
    if (!stats) {
      throw new Error('The reference model could not be loaded.');
    }
    const animation = reference.getAnimationState();
    const warnings = [...stats.warnings];
    for (const warning of warnings) this.logPanel.warn('mcp', warning);
    this.viewer.fit(true);

    let images: McpPmSnapshotResult['images'] = [];
    if (snapshots) {
      const base =
        safeFileName(decoded.nodeName)
          .replace(/\.(png|js|gltf|glb|obj|ply|3mf|fbx|3dm|usd|usda|usdc|usdz|dae)$/i, '')
          .trim() || 'reference-model';
      images = await this.captureMcpReferenceSnapshots(
        base,
        layout,
        views,
        size,
        warnings,
      );
    }

    this.logPanel.info(
      'mcp',
      `${target ? 'Updated' : 'Created'} reference model node "${decoded.nodeName}" (${decoded.format}, ` +
        `${decoded.bytes.length} bytes, ${stats.objectCount} object(s), ${stats.meshCount} mesh(es), ` +
        `${stats.lightCount} light(s), scale ${scale}, up axis ${upAxis}, ` +
        `${animation.clips.length} animation clip(s), ${images.length} snapshot image(s))`,
    );
    return {
      loaded: true,
      nodeId,
      name: decoded.nodeName,
      format: decoded.format,
      fileName: decoded.fileName,
      fileSize: decoded.bytes.length,
      objectCount: stats.objectCount,
      meshCount: stats.meshCount,
      lightCount: stats.lightCount,
      ignoredCameraCount: stats.ignoredCameraCount,
      ignoredBackground: stats.ignoredBackground,
      ignoredFog: stats.ignoredFog,
      ignoredEnvironment: stats.ignoredEnvironment,
      scale,
      upAxis,
      animation,
      warnings,
      layout,
      size,
      images,
    };
  }

  /**
   * Create a `vtk-model` reference node from an MCP `load_vtk_model` call.
   * The main file (VTP/VTU/VTS/VTI/VTM) and optional VTM resources are decoded,
   * stored as one self-contained script, parsed into three.js geometry and
   * optionally returned as PNG snapshots of the visible scene.
   */
  private async loadVtkModelFromMcp(
    name: string,
    content: string,
    options: McpVtkModelOptions = {},
  ): Promise<McpVtkModelResult> {
    this.assertMcpCanMutate();
    const target = this.resolveMcpNodeTarget(options.nodeId, 'vtk-model');
    const parentId = target ? target.parentId : this.resolveMcpParentId(options.parentId);
    const decoded = decodeMcpVtkModelFile(name, content, {
      format: options.format,
      resources: options.resources,
    });
    const scale = options.scale ?? 1;
    if (!Number.isFinite(scale) || scale <= 0) {
      throw new Error('scale must be a positive finite number.');
    }
    const upAxis: 'y' | 'z' =
      options.upAxis === 'y' || options.upAxis === 'z'
        ? options.upAxis
        : vtkModelDefaultUpAxis(decoded.format);
    const snapshots = options.snapshots !== false;
    const layout = options.layout === 'quad' ? 'quad' : 'views';
    const views: ViewName[] = [];
    if (snapshots) {
      const requested =
        layout === 'quad'
          ? QUAD_VIEW_ORDER
          : options.views && options.views.length > 0
            ? options.views
            : ['iso'];
      for (const view of requested) {
        if (!VIEW_KEYS.includes(view as ViewName)) {
          throw new Error(
            `Unsupported snapshot view "${view}". Use ${VIEW_KEYS.join(', ')}.`,
          );
        }
        if (!views.includes(view as ViewName)) views.push(view as ViewName);
      }
    }
    const requestedSize = Math.round(options.size ?? 1024);
    const size = Math.min(
      2048,
      Math.max(256, Number.isFinite(requestedSize) ? requestedSize : 1024),
    );

    const source = buildVtkModelScript(
      decoded.fileName,
      decoded.format,
      decoded.bytes,
      {
        scale,
        upAxis,
        resources: decoded.resources.map((resource) => ({
          path: resource.path,
          format: resource.format,
          bytes: resource.bytes,
        })),
      },
    );
    await this.commitScriptNode(
      target,
      'vtk-model',
      decoded.nodeName,
      source,
      parentId,
    );
    if (target) this.selectMcpTreeNode(target.id);
    const selected = this.getSelectedNode();
    const nodeId =
      target?.id ?? (selected && selected.type === 'vtk-model' ? selected.id : '');
    const reference = nodeId ? this.viewer.getReferenceScene(nodeId) : null;
    const stats = reference?.stats;
    if (!stats) {
      throw new Error('The VTK reference model could not be loaded.');
    }
    const warnings = [...stats.warnings];
    for (const warning of warnings) this.logPanel.warn('mcp', warning);
    this.viewer.fit(true);

    let images: McpPmSnapshotResult['images'] = [];
    if (snapshots) {
      const base =
        safeFileName(decoded.nodeName)
          .replace(/\.(png|js|vtp|vtu|vts|vti|vtm)$/i, '')
          .trim() || 'vtk-reference-model';
      images = await this.captureMcpReferenceSnapshots(
        base,
        layout,
        views,
        size,
        warnings,
      );
    }

    this.logPanel.info(
      'mcp',
      `${target ? 'Updated' : 'Created'} VTK reference model node "${decoded.nodeName}" (${decoded.format}, ` +
        `${decoded.bytes.length} bytes, ${stats.objectCount} object(s), ${stats.meshCount} mesh(es), ` +
        `${stats.lightCount} light(s), scale ${scale}, up axis ${upAxis}, ` +
        `${images.length} snapshot image(s))`,
    );
    return {
      loaded: true,
      nodeId,
      name: decoded.nodeName,
      format: decoded.format,
      fileName: decoded.fileName,
      fileSize: decoded.bytes.length,
      objectCount: stats.objectCount,
      meshCount: stats.meshCount,
      lightCount: stats.lightCount,
      ignoredCameraCount: stats.ignoredCameraCount,
      ignoredBackground: stats.ignoredBackground,
      ignoredFog: stats.ignoredFog,
      ignoredEnvironment: stats.ignoredEnvironment,
      scale,
      upAxis,
      warnings,
      layout,
      size,
      images,
    };
  }

  /** Stats of one attached ThreeScene reference node (or the first one). */
  getThreeReferenceSceneInfo(nodeId?: string): ThreeReferenceSceneStats | null {
    return this.viewer.getReferenceScene(nodeId)?.stats ?? null;
  }

  private animationTarget(
    nodeId?: string,
  ): { node: ThreeModelNode; reference: ThreeReferenceScene } | null {
    const id = nodeId?.trim() || this.selectedNodeId || '';
    const node = this.tree.getScriptNode(id);
    if (!node || node.type !== 'three-model') return null;
    const reference = this.viewer.getReferenceScene(node.id);
    return reference ? { node, reference } : null;
  }

  /** Animation playback state of a three-model reference node (or the selected one). */
  getReferenceAnimationState(
    nodeId?: string,
  ): ThreeReferenceAnimationState | null {
    const target = this.animationTarget(nodeId);
    return target ? target.reference.getAnimationState() : null;
  }

  /** Runtime-only playback controls for a three-model reference node. */
  setReferenceAnimationPlaying(nodeId: string, playing: boolean): boolean {
    const target = this.animationTarget(nodeId);
    if (!target || !target.reference.getAnimationState().hasAnimations) return false;
    target.reference.setAnimationPlaying(playing);
    if (this.selectedNodeId === target.node.id) this.renderInspector();
    return true;
  }

  playReferenceAnimation(nodeId?: string): boolean {
    return this.setReferenceAnimationPlaying(nodeId ?? this.selectedNodeId ?? '', true);
  }

  pauseReferenceAnimation(nodeId?: string): boolean {
    return this.setReferenceAnimationPlaying(nodeId ?? this.selectedNodeId ?? '', false);
  }

  toggleReferenceAnimation(nodeId?: string): boolean {
    const id = nodeId ?? this.selectedNodeId ?? '';
    const state = this.getReferenceAnimationState(id);
    if (!state || !state.hasAnimations) return false;
    return this.setReferenceAnimationPlaying(id, !state.playing);
  }

  restartReferenceAnimation(nodeId?: string): boolean {
    const target = this.animationTarget(nodeId);
    if (!target || !target.reference.getAnimationState().hasAnimations) return false;
    target.reference.restartAnimation();
    if (this.selectedNodeId === target.node.id) this.renderInspector();
    return true;
  }

  seekReferenceAnimation(nodeId: string, seconds: number): boolean {
    const target = this.animationTarget(nodeId);
    if (!target || !target.reference.getAnimationState().hasAnimations) return false;
    target.reference.seekAnimation(seconds);
    return true;
  }

  /** Persist clip selection, loop or speed in the node script (undoable). */
  private updateThreeModelAnimationConfig(
    nodeId: string,
    patch: Partial<ThreeModelAnimationConfig>,
    logVerb: string,
  ): boolean {
    if (!this.ready || this.isMutationBlocked() || this.editor.isOpen) return false;
    const target = this.animationTarget(nodeId);
    if (!target) return false;
    const { node, reference } = target;
    const state = reference.getAnimationState();
    if (!state.hasAnimations) return false;
    const nextSource = withThreeModelAnimation(node.script, patch);
    const applyRuntime = (): void => {
      if (
        'clipIndex' in patch &&
        typeof patch.clipIndex === 'number' &&
        Number.isFinite(patch.clipIndex)
      ) {
        reference.setAnimationClip(Math.trunc(patch.clipIndex));
      } else if ('clip' in patch) {
        reference.setAnimationClipByName(patch.clip ?? '');
      }
      if ('speed' in patch && patch.speed !== undefined) {
        reference.setAnimationSpeed(patch.speed);
      }
      if ('loop' in patch && patch.loop !== undefined) {
        reference.setAnimationLoop(patch.loop);
      }
      if ('autoplay' in patch && patch.autoplay !== undefined) {
        reference.setAnimationPlaying(patch.autoplay);
      }
    };
    if (nextSource === node.script) {
      applyRuntime();
      return false;
    }
    this.flushAppearanceSession();
    const before = this.captureSnapshot();
    node.script = nextSource;
    // Keep the attached scene: only animation settings changed, not the file.
    reference.group.userData.mclModelSource = nextSource;
    applyRuntime();
    this.commitHistory(before);
    this.scheduleTreePersist();
    this.logPanel.info('viewer', `${logVerb} on reference model "${node.name}"`);
    if (this.selectedNodeId === node.id) this.renderInspector();
    return true;
  }

  setReferenceAnimationClip(nodeId: string, clipIndex: number): boolean {
    const target = this.animationTarget(nodeId);
    if (!target) return false;
    const state = target.reference.getAnimationState();
    const clip = state.clips[Math.trunc(clipIndex)];
    if (!clip) return false;
    return this.updateThreeModelAnimationConfig(
      nodeId,
      { clip: clip.name, clipIndex: Math.trunc(clipIndex) },
      `Switched animation clip to "${clip.name || clipIndex + 1}"`,
    );
  }

  setReferenceAnimationSpeed(nodeId: string, speed: number): boolean {
    const parsed = typeof speed === 'number' ? speed : Number(speed);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      if (this.selectedNodeId === nodeId) this.renderInspector();
      return false;
    }
    const normalized = Math.min(10, Math.max(0.01, parsed));
    return this.updateThreeModelAnimationConfig(
      nodeId,
      { speed: normalized },
      `Set animation speed to ${normalized}x`,
    );
  }

  setReferenceAnimationLoop(nodeId: string, loop: boolean): boolean {
    return this.updateThreeModelAnimationConfig(
      nodeId,
      { loop: loop === true },
      loop ? 'Enabled animation looping' : 'Disabled animation looping',
    );
  }

  private animationUiTimer = 0;

  private ensureAnimationInspectorTimer(): void {
    if (this.animationUiTimer) return;
    this.animationUiTimer = window.setInterval(() => {
      this.syncAnimationInspector();
    }, 100);
  }

  /** Keep the inspector timeline/readout and play button in sync while playing. */
  private syncAnimationInspector(): void {
    const readout = this.inspector.querySelector<HTMLElement>(
      '[data-insp-animation-readout]',
    );
    const range = this.inspector.querySelector<HTMLInputElement>(
      '[data-insp-animation="time"]',
    );
    const toggle = this.inspector.querySelector<HTMLButtonElement>(
      '[data-insp-animation="toggle"]',
    );
    if (!readout && !range && !toggle) return;
    const target = this.animationTarget(this.selectedNodeId ?? undefined);
    if (!target) return;
    const state = target.reference.getAnimationState();
    if (!state.hasAnimations) return;
    if (readout) {
      readout.textContent = `${state.currentTime.toFixed(2)} / ${state.duration.toFixed(2)} s`;
    }
    if (range && document.activeElement !== range) {
      range.value = String(state.currentTime);
    }
    if (toggle) {
      const label = state.playing ? t('insp.animationPause') : t('insp.animationPlay');
      if (toggle.textContent !== label) toggle.textContent = label;
    }
  }

  private updateInspectorAnimationReadout(
    reference: ThreeReferenceScene,
  ): void {
    const readout = this.inspector.querySelector<HTMLElement>(
      '[data-insp-animation-readout]',
    );
    if (!readout) return;
    const state = reference.getAnimationState();
    readout.textContent = `${state.currentTime.toFixed(2)} / ${state.duration.toFixed(2)} s`;
  }

  private onInspectorAnimationClick = (event: MouseEvent): void => {
    const target = (event.target as HTMLElement | null)?.closest<HTMLElement>(
      '[data-insp-animation]',
    );
    if (!target) return;
    const action = target.dataset.inspAnimation;
    const nodeId = this.selectedNodeId ?? '';
    if (action === 'toggle') {
      this.toggleReferenceAnimation(nodeId);
    } else if (action === 'restart') {
      this.restartReferenceAnimation(nodeId);
    }
  };

  private onInspectorAnimationChange = (event: Event): void => {
    const target = (event.target as HTMLElement | null)?.closest<
      HTMLInputElement | HTMLSelectElement
    >('[data-insp-animation]');
    if (!target) return;
    const action = target.dataset.inspAnimation;
    const nodeId = this.selectedNodeId ?? '';
    if (action === 'clip') {
      const index = Number(target.value);
      if (Number.isFinite(index)) this.setReferenceAnimationClip(nodeId, index);
      return;
    }
    if (action === 'loop' && target instanceof HTMLInputElement) {
      this.setReferenceAnimationLoop(nodeId, target.checked);
      return;
    }
    if (action === 'speed' && target instanceof HTMLInputElement) {
      const speed = Number(target.value);
      if (!this.setReferenceAnimationSpeed(nodeId, speed)) this.renderInspector();
      return;
    }
    if (action === 'time') {
      const animation = this.animationTarget(nodeId);
      if (!animation) return;
      const seconds = Number(target.value);
      if (Number.isFinite(seconds)) {
        animation.reference.seekAnimation(seconds);
        this.updateInspectorAnimationReadout(animation.reference);
      }
    }
  };

  private onInspectorAnimationInput = (event: Event): void => {
    const target = (event.target as HTMLElement | null)?.closest<
      HTMLInputElement
    >('[data-insp-animation]');
    if (!target || target.dataset.inspAnimation !== 'time') return;
    const nodeId = this.selectedNodeId ?? '';
    const animation = this.animationTarget(nodeId);
    if (!animation) return;
    const seconds = Number(target.value);
    if (!Number.isFinite(seconds)) return;
    animation.reference.seekAnimation(seconds);
    this.updateInspectorAnimationReadout(animation.reference);
  };

  /** Delete one or all ThreeScene reference nodes and release their resources. */
  clearThreeReferenceScene(nodeId?: string): boolean {
    const targets =
      nodeId !== undefined
        ? [nodeId]
        : this.allScriptNodes()
            .filter(
              (node) =>
                node.type === 'three-scene' ||
                node.type === 'three-model' ||
                node.type === 'vtk-model',
            )
            .map((node) => node.id);
    const existing = targets.filter((id) => {
      const type = this.tree.getScriptNode(id)?.type;
      return type === 'three-scene' || type === 'three-model' || type === 'vtk-model';
    });
    if (existing.length === 0) return false;
    this.deleteNodes(existing);
    this.logPanel.info('mcp', 'Cleared ThreeScene reference node(s)');
    return true;
  }

  /**
   * Create a reference-model node from `load_ref_cad_file`. The server sends
   * the file content unchanged; this browser method decides whether it is raw
   * text or base64 and lets the normal reference-node path decode it through
   * OCCT.
   */
  private async loadReferenceFileFromMcp(
    name: string,
    content: string,
    options: McpNodeTargetOptions = {},
  ): Promise<McpNodeResult> {
    this.assertMcpCanMutate();
    const target = this.resolveMcpNodeTarget(options.nodeId, 'reference');
    const parentId = target ? target.parentId : this.resolveMcpParentId(options.parentId);
    let decoded: ReturnType<typeof decodeMcpCadFile>;
    try {
      decoded = decodeMcpCadFile(name, content);
    } catch (error) {
      if (error instanceof McpCadFileError) throw error;
      throw new Error(
        `The CAD file payload could not be decoded: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
    const source = buildReferenceScript(decoded.fileName, decoded.format, decoded.bytes);
    await this.commitScriptNode(
      target,
      'reference',
      decoded.nodeName,
      source,
      parentId,
    );
    if (target) this.selectMcpTreeNode(target.id);
    const result = this.mcpSelectedNodeResult(decoded.nodeName, decoded.format);
    this.logPanel.info(
      'mcp',
      `${target ? 'Updated' : 'Created'} reference node "${decoded.nodeName}" (${result.bodyCount} bodies, ${decoded.format}) from load_ref_cad_file`,
    );
    return result;
  }

  /**
   * Create a geometry node from an OCCT or SMLib script tool. Both script
   * forms share the normal geometry evaluation path; SMLib is detected inside
   * the script and loaded lazily by the runtime.
   */
  private async runGeometryScriptFromMcp(
    tool: 'run_occt_script' | 'run_smlib_script',
    name: string,
    script: string,
    options: McpNodeTargetOptions = {},
  ): Promise<McpNodeResult> {
    this.assertMcpCanMutate();
    const target = this.resolveMcpNodeTarget(options.nodeId, 'geometry');
    const parentId = target ? target.parentId : this.resolveMcpParentId(options.parentId);
    const nodeName = typeof name === 'string' ? name.trim() : '';
    if (!nodeName) throw new Error('The model name is empty.');
    if (typeof script !== 'string' || !script.trim()) {
      throw new Error('The script content is empty.');
    }
    await this.commitScriptNode(
      target,
      'geometry',
      nodeName,
      script,
      parentId,
    );
    if (target) this.selectMcpTreeNode(target.id);
    const result = this.mcpSelectedNodeResult(nodeName);
    this.logPanel.info(
      'mcp',
      `${target ? 'Updated' : 'Created'} geometry node "${nodeName}" (${result.bodyCount} bodies) from ${tool}`,
    );
    return result;
  }

  private isolateScriptNode(nodeId: string): void {
    const target = this.tree.get(nodeId);
    if (!target) return;
    let ancestorId = target.parentId;
    while (ancestorId) {
      const ancestor = this.tree.get(ancestorId);
      if (ancestor?.type === 'folder') ancestor.visible = true;
      ancestorId = ancestor?.parentId ?? null;
    }
    const visit = (id: string): void => {
      const node = this.tree.get(id);
      if (!node) return;
      if (node.type === 'folder') {
        for (const child of this.tree.children(node.id)) visit(child.id);
        return;
      }
      node.visible = node.id === nodeId;
    };
    for (const root of this.tree.roots()) visit(root.id);
    this.refreshBodyAppearance();
    this.renderTree();
    this.renderPrimitiveList();
    this.renderInspector();
    this.updateInspectorStatus();
  }

  // ---------- optional assistant (right chat tab + left settings tab) ----------

  /**
   * Register the assistant UI when it was compiled in. The chat tab is only
   * present while the local setting is on; its React chunk is fetched on the
   * first activation, so a deployment without a bridge pays nothing.
   */
  private setupAssistant(): void {
    if (this.assistantSetupDone) return;
    const assistant = isAssistantFeatureAvailable();
    if (!assistant && !isFilebrowserEnabled()) return;
    this.assistantSetupDone = true;
    this.registerAssistantWorkspacePanel();
    if (!assistant) return;
    this.registerAssistantSettingsPanel();
    this.docks.onPanelActivate(({ panelId }) => {
      if (panelId === 'assistant') void this.mountAssistant();
    });
    subscribeAssistantSettings(() => {
      this.syncAssistantPanels();
      if (!readAssistantSettings().enabled) {
        const active = this.assistantActiveQuestion;
        this.assistantQuestionDialog.close();
        this.assistantActiveQuestion = null;
        if (active) {
          this.rememberAnsweredQuestion(active);
          void cancelAssistantQuestion(readAssistantSettings(), active).catch(() => {
            // The bridge may already be gone with the disabled assistant.
          });
        }
        const activePermission = this.assistantActivePermission;
        this.assistantPermissionDialog.close();
        this.assistantActivePermission = null;
        if (activePermission) {
          this.rememberAnsweredPermission(activePermission);
          void cancelAssistantPermission(
            readAssistantSettings(),
            activePermission,
          ).catch(() => {
            // The bridge may already be gone with the disabled assistant.
          });
        }
      }
      // A File Browser user change, a new assistant working directory, or a
      // backend switch moves the agent's skills target (`.dsh/skills` for DSH,
      // `.claude/skills` for Claude Code), so redeploy into that directory.
      this.schedulePmSkillDeployment('workspace');
    });
    this.syncAssistantPanels();
    this.startAssistantQuestionPolling();
    this.startAssistantPermissionPolling();
  }

  // ---------- assistant user questions ----------

  private startAssistantQuestionPolling(): void {
    if (this.assistantQuestionTimer !== null || this.assistantQuestionPolling) return;
    this.scheduleAssistantQuestionPoll(800);
  }

  private scheduleAssistantQuestionPoll(delay: number): void {
    if (!isAssistantFeatureAvailable()) return;
    if (this.assistantQuestionTimer !== null) {
      globalThis.clearTimeout(this.assistantQuestionTimer);
    }
    this.assistantQuestionTimer = globalThis.setTimeout(() => {
      this.assistantQuestionTimer = null;
      void this.pollAssistantQuestions();
    }, Math.max(200, delay));
  }

  /**
   * Questions only matter once the chat panel has been used (it owns the DSH
   * turn that can ask). The poll also notices a question the runtime withdrew,
   * so an open panel closes instead of hanging.
   */
  private async pollAssistantQuestions(): Promise<void> {
    if (!isAssistantFeatureAvailable()) return;
    const settings = readAssistantSettings();
    if (!settings.enabled || !this.assistantMount) {
      this.scheduleAssistantQuestionPoll(3000);
      return;
    }
    if (this.assistantQuestionPolling) {
      this.scheduleAssistantQuestionPoll(1200);
      return;
    }
    this.assistantQuestionPolling = true;
    let delay = 1200;
    const controller = new AbortController();
    const timeout = globalThis.setTimeout(() => controller.abort(), 5000);
    try {
      const pending = await fetchAssistantQuestions(settings, controller.signal);
      const active = this.assistantActiveQuestion;
      if (
        active &&
        !this.assistantQuestionDialog.isSubmitting &&
        !pending.some((request) => request.requestId === active)
      ) {
        if (this.assistantQuestionDialog.closeIfRequest(active)) {
          this.showToast(t('assistantQuestion.expired'), 'error');
        }
        this.assistantActiveQuestion = null;
      }
      if (!this.assistantQuestionDialog.isOpen && !this.assistantPermissionDialog.isOpen) {
        const next = pending.find(
          (request) => !this.dismissedAssistantQuestions.has(request.requestId),
        );
        if (next) {
          this.openAssistantQuestion(next);
          delay = 2000;
        }
      } else {
        delay = 2000;
      }
    } catch {
      // The bridge may be offline or an older build without the endpoint.
      delay = 5000;
    } finally {
      globalThis.clearTimeout(timeout);
      this.assistantQuestionPolling = false;
      this.scheduleAssistantQuestionPoll(delay);
    }
  }

  private openAssistantQuestion(request: AssistantQuestionRequest): void {
    this.assistantActiveQuestion = request.requestId;
    this.logPanel.info(
      'assistant',
      `Assistant asked ${request.questions.length} question(s); waiting for the user`,
    );
    this.assistantQuestionDialog.open(request, {
      onSubmit: async (answers: AssistantQuestionAnswer[]) => {
        await submitAssistantQuestionAnswer(
          readAssistantSettings(),
          request.requestId,
          answers,
        );
        this.rememberAnsweredQuestion(request.requestId);
        this.assistantActiveQuestion = null;
        this.logPanel.info(
          'assistant',
          `Answered assistant question ${request.requestId}`,
        );
        this.showToast(t('assistantQuestion.sent'));
      },
      onCancel: async () => {
        this.rememberAnsweredQuestion(request.requestId);
        this.assistantActiveQuestion = null;
        try {
          await cancelAssistantQuestion(readAssistantSettings(), request.requestId);
          this.logPanel.info(
            'assistant',
            `Cancelled assistant question ${request.requestId}`,
          );
          this.showToast(t('assistantQuestion.cancelled'));
        } catch (error) {
          this.logPanel.warn(
            'assistant',
            `Could not cancel assistant question ${request.requestId}: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }
      },
    });
  }

  private rememberAnsweredQuestion(requestId: string): void {
    this.dismissedAssistantQuestions.add(requestId);
    while (this.dismissedAssistantQuestions.size > 200) {
      const oldest = this.dismissedAssistantQuestions.values().next().value;
      if (oldest === undefined) break;
      this.dismissedAssistantQuestions.delete(oldest);
    }
  }

  // ---------- Claude Code tool permissions ----------

  private startAssistantPermissionPolling(): void {
    if (this.assistantPermissionTimer !== null || this.assistantPermissionPolling) return;
    this.scheduleAssistantPermissionPoll(900);
  }

  private scheduleAssistantPermissionPoll(delay: number): void {
    if (!isAssistantFeatureAvailable()) return;
    if (this.assistantPermissionTimer !== null) {
      globalThis.clearTimeout(this.assistantPermissionTimer);
    }
    this.assistantPermissionTimer = globalThis.setTimeout(() => {
      this.assistantPermissionTimer = null;
      void this.pollAssistantPermissions();
    }, Math.max(200, delay));
  }

  private async pollAssistantPermissions(): Promise<void> {
    if (!isAssistantFeatureAvailable()) return;
    const settings = readAssistantSettings();
    if (!settings.enabled || !this.assistantMount) {
      this.scheduleAssistantPermissionPoll(3000);
      return;
    }
    if (this.assistantPermissionPolling) {
      this.scheduleAssistantPermissionPoll(1200);
      return;
    }
    this.assistantPermissionPolling = true;
    let delay = 1200;
    const controller = new AbortController();
    const timeout = globalThis.setTimeout(() => controller.abort(), 5000);
    try {
      const pending = await fetchAssistantPermissions(settings, controller.signal);
      const active = this.assistantActivePermission;
      if (
        active &&
        !this.assistantPermissionDialog.isSubmitting &&
        !pending.some((request) => request.requestId === active)
      ) {
        if (this.assistantPermissionDialog.closeIfRequest(active)) {
          this.showToast(t('assistantPermission.expired'), 'error');
        }
        this.assistantActivePermission = null;
      }
      if (
        !this.assistantPermissionDialog.isOpen &&
        !this.assistantQuestionDialog.isOpen
      ) {
        const next = pending.find(
          (request) => !this.dismissedAssistantPermissions.has(request.requestId),
        );
        if (next) {
          this.openAssistantPermission(next);
          delay = 2000;
        }
      } else if (this.assistantPermissionDialog.isOpen) {
        delay = 2000;
      }
    } catch {
      // The bridge may be offline or an older build without the endpoint.
      delay = 5000;
    } finally {
      globalThis.clearTimeout(timeout);
      this.assistantPermissionPolling = false;
      this.scheduleAssistantPermissionPoll(delay);
    }
  }

  private openAssistantPermission(request: AssistantPermissionRequest): void {
    this.assistantActivePermission = request.requestId;
    this.logPanel.info(
      'assistant',
      `Assistant requested permission for ${request.toolName} (${request.risk}); waiting for the user`,
    );
    this.assistantPermissionDialog.open(request, {
      onDecision: async (decision: AssistantPermissionDecision) => {
        await submitAssistantPermissionDecision(
          readAssistantSettings(),
          request.requestId,
          decision,
        );
        this.rememberAnsweredPermission(request.requestId);
        this.assistantActivePermission = null;
        this.logPanel.info(
          'assistant',
          `Permission ${request.requestId} for ${request.toolName}: ${decision}`,
        );
        this.showToast(
          t(
            decision === 'allow'
              ? 'assistantPermission.allowed'
              : decision === 'allow_session'
                ? 'assistantPermission.allowedSession'
                : 'assistantPermission.denied',
          ),
        );
      },
      onCancel: async () => {
        this.rememberAnsweredPermission(request.requestId);
        this.assistantActivePermission = null;
        try {
          await cancelAssistantPermission(
            readAssistantSettings(),
            request.requestId,
          );
          this.logPanel.info(
            'assistant',
            `Cancelled permission request ${request.requestId} for ${request.toolName}`,
          );
          this.showToast(t('assistantPermission.cancelled'));
        } catch (error) {
          this.logPanel.warn(
            'assistant',
            `Could not cancel permission request ${request.requestId}: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }
      },
    });
  }

  private rememberAnsweredPermission(requestId: string): void {
    this.dismissedAssistantPermissions.add(requestId);
    while (this.dismissedAssistantPermissions.size > 200) {
      const oldest = this.dismissedAssistantPermissions.values().next().value;
      if (oldest === undefined) break;
      this.dismissedAssistantPermissions.delete(oldest);
    }
  }

  /**
 * Left-dock tab mirroring the bridge's working directory. It stays available
 * even when the chat switch is off: the workspace exists on the server side
 * regardless of the local UI preference.
 */
private registerAssistantWorkspacePanel(): void {
    if (this.workspaceTab) return;
    const section = document.createElement('section');
    section.className = 'dock-panel';
    const body = document.createElement('div');
    body.className = 'dock-panel-body workspace-body';
    section.append(body);

    this.workspaceTab = this.docks.registerPanel({
      id: 'workspace',
      side: 'left',
      titleKey: 'workspace.heading',
      tabLabelKey: 'dock.tab.workspace',
      element: section,
      // The workspace tab sits before the settings tab; AI settings stays last.
      before: 'settings',
    });
    this.workspacePanel = new WorkspacePanel({
      onLog: (message, level = 'info') => this.logPanel.add(level, 'workspace', message),
      onToast: (message, kind) => this.showToast(message, kind),
      onLoadPmSource: (artifact) => this.loadWorkspacePmArtifact(artifact),
      ...(isFilebrowserEnabled()
        ? {
            provider: this.filebrowserWorkspaceProvider(),
            hintKey: 'workspace.filebrowserHint' as const,
          }
        : {}),
    });
    this.workspacePanel.mount(body);
  }

  /**
   * Workspace source for File Browser mode. It reads the signed-in user's
   * scope through the broker, so the left tree shows exactly the same data as
   * the native File Browser UI.
   */
  private filebrowserWorkspaceProvider(): WorkspaceProvider {
    return {
      serviceKey: () =>
        `filebrowser:${this.filebrowserSession?.user?.username ?? ''}:${
          this.filebrowserSession?.user?.scope ?? ''
        }`,
      list: async (directory) => {
        if (!this.filebrowserSession?.authenticated) {
          return {
            workspace: null,
            path: directory,
            entries: [],
            truncated: false,
          };
        }
        return createFilebrowserWorkspaceProvider(this.filebrowserSession).list(directory);
      },
      readFile: async (path) => {
        if (!this.filebrowserSession?.authenticated) {
          throw new Error(t('filebrowser.notAuthenticated'));
        }
        return fetchFilebrowserFileBlob(path);
      },
      uploadFile: async (file, directory = 'uploads') => {
        if (!this.filebrowserSession?.authenticated) {
          throw new Error(t('filebrowser.notAuthenticated'));
        }
        return uploadFilebrowserFile(file, directory);
      },
      deleteEntry: async (path) => {
        if (!this.filebrowserSession?.authenticated) {
          throw new Error(t('filebrowser.notAuthenticated'));
        }
        return deleteFilebrowserEntry(path);
      },
      mkdir: async (path) => {
        if (!this.filebrowserSession?.authenticated) {
          throw new Error(t('filebrowser.notAuthenticated'));
        }
        return createFilebrowserDirectory(path);
      },
      renameEntry: async (path, newName) => {
        if (!this.filebrowserSession?.authenticated) {
          throw new Error(t('filebrowser.notAuthenticated'));
        }
        return renameFilebrowserEntry(path, newName);
      },
    };
  }

  /**
   * Create a PM node from a workspace JSON artifact. The workspace panel
   * owns discovery and the `features` marker check; this method only reuses
   * the normal PM creation path, so evaluation, history and error handling
   * stay identical to the other entry points.
   */
  private async loadWorkspacePmArtifact(
    artifact: WorkspacePmArtifact,
  ): Promise<boolean> {
    if (!this.ready || this.isMutationBlocked() || this.editor.isOpen) {
      this.logPanel.debug(
        'workspace',
        `PM artifact "${artifact.path}" deferred until the application is idle`,
      );
      return false;
    }
    try {
      const normalized = normalizePmScriptSource(artifact.source);
      if (normalized.converted) {
        this.logPanel.info(
          'workspace',
          `Converted lite PM JSON "${artifact.path}" into a FeatureCollection`,
        );
      }
      await this.commitScriptNode(null, 'pm', artifact.name, normalized.source, null);
      this.logPanel.info(
        'workspace',
        `Created PM node "${artifact.name}" from ${artifact.path}`,
      );
      return true;
    } catch (error) {
      if (isPmCancelledError(error)) return false;
      // The panel owns user feedback and remembers the failure, so a broken
      // artifact is not fetched and evaluated again on every scan.
      throw error;
    }
  }

  /** Open the workspace tab (used by the assistant settings page). */
  openWorkspacePanel(): void {
    if (!this.workspaceTab) return;
    this.docks.setOpen('left', true);
    this.workspaceTab.activate({ focus: true });
  }

  private registerAssistantSettingsPanel(): void {
    if (this.assistantSettingsTab) return;
    const section = document.createElement('section');
    section.className = 'dock-panel';
    const body = document.createElement('div');
    body.className = 'dock-panel-body settings-body';
    section.append(body);

    this.assistantSettingsTab = this.docks.registerPanel({
      id: 'assistant-settings',
      side: 'left',
      titleKey: 'settings.assistantHeading',
      tabLabelKey: 'dock.tab.assistantSettings',
      element: section,
    });
    this.assistantSettingsPanel = new AssistantSettingsPanel({
      openAssistant: () => this.openAssistantPanel(),
      onScanNow: () => {
        void this.workspacePanel?.scanNow();
      },
      onToast: (message, kind) => this.showToast(message, kind),
      onLog: (message, level = 'info') => this.logPanel.add(level, 'assistant', message),
    });
    this.assistantSettingsPanel.mount(body);
  }

  private registerAssistantChatPanel(): void {
    if (!isAssistantFeatureAvailable() || this.assistantPanelTab) return;
    const section = document.createElement('section');
    section.className = 'dock-panel';
    const body = document.createElement('div');
    body.className = 'dock-panel-body dock-panel-body-flush';
    section.append(body);

    this.assistantPanelTab = this.docks.registerPanel({
      id: 'assistant',
      side: 'right',
      titleKey: 'assistant.title',
      tabLabelKey: 'dock.tab.assistant',
      element: section,
    });
    this.assistantHost = body;
    if (this.docks.getActivePanel('right')?.id === 'assistant') {
      void this.mountAssistant();
    }
  }

  private unregisterAssistantChatPanel(): void {
    this.assistantMount?.unmount();
    this.assistantMount = null;
    this.assistantMountPromise = null;
    this.assistantPanelTab?.remove();
    this.assistantPanelTab = null;
    this.assistantHost = null;
    this.assistantState = null;
  }

  /** Keep the chat tab in sync with the enable switch in the settings page. */
  private syncAssistantPanels(): void {
    if (!isAssistantFeatureAvailable()) return;
    if (readAssistantSettings().enabled) this.registerAssistantChatPanel();
    else this.unregisterAssistantChatPanel();
  }

  // ---------- PM service skills ----------

  /**
   * Identity of the target workspace + backend skills directory; changing the
   * workspace or switching the assistant backend requires a redeploy.
   */
  private pmSkillWorkspaceKey(): string {
    const settings = readAssistantSettings();
    const scope = this.filebrowserSession?.user?.scope ?? '';
    return `${scope}\u0000${settings.serviceUrl}\u0000${settings.workspace}\u0000${settings.backend}`;
  }

  /**
   * Coalesce startup / workspace-switch / service-list changes into one
   * background deployment. The work is independent of the CAD kernel, so it
   * never delays the first usable frame.
   */
  private schedulePmSkillDeployment(reason: string, force = false): void {
    if (!isAssistantFeatureAvailable()) return;
    const key = this.pmSkillWorkspaceKey();
    if (!force && key === this.pmSkillDeployKey) return;
    this.pmSkillDeployKey = key;
    this.pmSkillDeployPending = true;
    if (this.pmSkillDeployTimer !== null) {
      globalThis.clearTimeout(this.pmSkillDeployTimer);
    }
    this.pmSkillDeployTimer = globalThis.setTimeout(() => {
      this.pmSkillDeployTimer = null;
      void this.runPmSkillDeployment(reason);
    }, 350);
  }

  private runPmSkillDeployment(reason: string): Promise<void> {
    if (this.pmSkillDeployRunning) {
      this.pmSkillDeployPending = true;
      return this.pmSkillDeployPromise ?? Promise.resolve();
    }
    if (this.pmSkillDeployTimer !== null) {
      globalThis.clearTimeout(this.pmSkillDeployTimer);
      this.pmSkillDeployTimer = null;
    }
    this.pmSkillDeployRunning = true;
    this.pmSkillDeployPending = false;
    const promise = this.executePmSkillDeployment(reason).finally(() => {
      this.pmSkillDeployRunning = false;
      this.pmSkillDeployPromise = null;
      if (
        this.pmSkillDeployPending ||
        this.pmSkillWorkspaceKey() !== this.pmSkillDeployKey
      ) {
        this.schedulePmSkillDeployment('workspace', true);
      }
    });
    this.pmSkillDeployPromise = promise;
    return promise;
  }

  private async executePmSkillDeployment(reason: string): Promise<void> {
    const startedAt = Date.now();
    const settings = readAssistantSettings();
    const services = getPmServices();
    this.pmSkillDeployment = {
      busy: true,
      reason,
      workspace: settings.workspace || '',
      backend: settings.backend || null,
      directory: null,
      services: services.length,
      skills: 0,
      counts: null,
      results: [],
      error: null,
      startedAt,
      finishedAt: null,
    };
    try {
      const fetched = await Promise.all(
        services.map((service) => fetchPmSkillsFromService(service.url)),
      );
      const byName = new Map<string, PmSkillPackage>();
      for (const result of fetched) {
        if (result.unsupported) {
          this.logPanel.debug(
            'skills',
            `PM service ${result.serviceUrl} does not publish skills (endpoint absent)`,
          );
        } else if (result.error) {
          this.logPanel.warn(
            'skills',
            `PM skills unavailable from ${result.serviceUrl}: ${result.error}`,
          );
        }
        for (const skill of result.skills) {
          if (byName.has(skill.name)) {
            this.logPanel.warn(
              'skills',
              `Duplicate PM skill "${skill.name}" from ${result.serviceUrl}; keeping the first copy`,
            );
            continue;
          }
          byName.set(skill.name, skill);
        }
      }
      const skills = [...byName.values()];
      this.pmSkillDeployment.skills = skills.length;
      if (skills.length === 0) {
        this.logPanel.debug(
          'skills',
          `No PM service skills to deploy for workspace "${
            settings.workspace || 'root'
          }"`,
        );
        return;
      }
      const deployed = await deployAssistantSkills(settings, skills);
      this.pmSkillDeployment.counts = deployed.counts;
      this.pmSkillDeployment.results = deployed.results;
      this.pmSkillDeployment.workspace =
        settings.workspace || deployed.workspace?.relativePath || '';
      this.pmSkillDeployment.backend = deployed.backend || settings.backend || null;
      this.pmSkillDeployment.directory = deployed.directory || null;
      const changed =
        deployed.counts.installed + deployed.counts.updated + deployed.counts.failed;
      const message =
        `PM skills (${deployed.backend || 'dsh'}) in ${deployed.directory}: ` +
        `${deployed.counts.installed} installed, ` +
        `${deployed.counts.updated} updated, ${deployed.counts.unchanged} unchanged, ` +
        `${deployed.counts.failed} failed`;
      if (changed > 0) this.logPanel.info('skills', message);
      else this.logPanel.debug('skills', message);
      for (const result of deployed.results) {
        if (result.status === 'failed') {
          this.logPanel.warn(
            'skills',
            `Skill "${result.name ?? '?'}" failed to deploy: ${result.error ?? 'unknown error'}`,
          );
        }
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      this.pmSkillDeployment.error = detail;
      this.logPanel.warn('skills', `PM skill deployment failed: ${detail}`);
    } finally {
      this.pmSkillDeployment.busy = false;
      this.pmSkillDeployment.finishedAt = Date.now();
    }
  }

  /** Run a deployment now (used by tests and future manual refresh actions). */
  async deployPmSkillsNow(reason = 'manual'): Promise<void> {
    if (!isAssistantFeatureAvailable()) return;
    if (this.pmSkillDeployTimer !== null) {
      globalThis.clearTimeout(this.pmSkillDeployTimer);
      this.pmSkillDeployTimer = null;
    }
    this.pmSkillDeployPending = false;
    if (this.pmSkillDeployRunning) await this.pmSkillDeployPromise;
    await this.runPmSkillDeployment(reason);
  }

  /** Latest PM skill deployment state (including per-skill results). */
  getPmSkillDeployment(): PmSkillsDeploymentState {
    return {
      ...this.pmSkillDeployment,
      counts: this.pmSkillDeployment.counts
        ? { ...this.pmSkillDeployment.counts }
        : null,
      results: this.pmSkillDeployment.results.map((result) => ({ ...result })),
    };
  }

  /** Open the left-dock AI settings tab (used by the chat header gear). */
  openAssistantSettings(): void {
    if (!this.assistantSettingsTab) return;
    this.docks.setOpen('left', true);
    this.docks.activatePanel('assistant-settings', { focus: true });
  }

  /** Switch to the chat tab and load its chunk on first use. */
  openAssistantPanel(): void {
    if (!isAssistantFeatureAvailable()) return;
    if (!readAssistantSettings().enabled) {
      this.openAssistantSettings();
      this.showToast(t('assistant.disabledTitle'), 'error');
      return;
    }
    this.registerAssistantChatPanel();
    this.docks.setOpen('right', true);
    this.assistantPanelTab?.activate({ focus: true });
    void this.mountAssistant();
  }

  private mountAssistant(): Promise<AssistantPanelHandle | null> {
    if (this.assistantMount) return Promise.resolve(this.assistantMount);
    if (this.assistantMountPromise) return this.assistantMountPromise;
    const host = this.assistantHost;
    if (!host) return Promise.resolve(null);

    if (!this.assistantWidenedDock) {
      this.assistantWidenedDock = true;
      const width = this.docks.getSize('right');
      if (width > 0 && width < 380) this.docks.setSize('right', 380);
    }

    this.assistantMountPromise = import('../ui/assistant/mount')
      .then(({ mountAssistantPanel }) => {
        if (this.assistantHost !== host) return null;
        const handle = mountAssistantPanel(
          host,
          {
            onEvent: (event) => this.onAssistantEvent(event),
            onStateChange: (state) => {
              this.assistantState = state;
            },
            onNewSession: () => {
              this.logPanel.info('assistant', 'Started a new assistant conversation');
            },
            selectModelReferences: () => this.selectModelReferences(),
            selectWorkspaceReferences: () => this.selectWorkspaceReferences(),
          },
          () => this.openAssistantSettings(),
        );
        this.assistantMount = handle;
        handle.mount();
        // Pick up a question that was already waiting before the panel opened.
        this.scheduleAssistantQuestionPoll(200);
        return handle;
      })
      .catch((error: unknown) => {
        const message = this.client.describeError(error);
        this.logPanel.error('assistant', `Could not load the assistant panel: ${message}`);
        this.showToast(t('assistant.errorTitle'), 'error');
        return null;
      })
      .finally(() => {
        this.assistantMountPromise = null;
      });
    return this.assistantMountPromise;
  }

  // ---------- assistant model references ----------

  /** Selected script nodes, or every node inside a selected folder. */
  private modelReferenceNodes(): ScriptNode[] {
    const nodes: ScriptNode[] = [];
    const seen = new Set<string>();
    for (const id of this.topLevelNodeIds(this.selectedNodeIds)) {
      const node = this.tree.get(id);
      if (!node) continue;
      const candidates =
        node.type === 'folder' ? this.tree.scriptNodes(node) : [node];
      for (const candidate of candidates) {
        if (seen.has(candidate.id)) continue;
        seen.add(candidate.id);
        nodes.push(candidate);
      }
    }
    return nodes;
  }

  /**
   * Ask the user for a reference format and generate the corresponding files
   * from the selected geometry-tree nodes. The assistant panel uploads the
   * returned files through the normal attachment adapter.
   */
  private async selectModelReferences(): Promise<File[]> {
    const nodes = this.modelReferenceNodes();
    if (nodes.length === 0) {
      this.showToast(t('modelRef.noNodes'), 'error');
      return [];
    }
    const choice = await this.modelReferenceDialog.open({
      nodeNames: nodes.map((node) => node.name),
    });
    if (!choice) return [];
    try {
      const files = await this.buildModelReferenceFiles(nodes, choice);
      if (files.length === 0) {
        this.showToast(t('modelRef.nothing'), 'error');
        return [];
      }
      this.logPanel.info(
        'assistant',
        `Generated ${files.length} model reference file(s) for ${nodes.length} node(s) (${choice.mode})`,
      );
      return files;
    } catch (error) {
      this.logPanel.fail('assistant', error, 'Model reference generation failed');
      this.showToast(
        t('modelRef.failed', { message: this.client.describeError(error) }),
        'error',
      );
      return [];
    }
  }

  /**
   * Storage used by the assistant workspace file-reference chooser. In File
   * Browser mode the chat runs inside the selected working directory, so the
   * chooser lists that directory as its root and returns paths relative to it.
   */
  private workspaceReferenceStorage() {
    const storage = this.workspaceStorage();
    if (!isFilebrowserEnabled() || !this.filebrowserSession?.authenticated) {
      return storage;
    }
    const base = readAssistantSettings().workspace.replace(/^\/+|\/+$/g, '');
    if (!base) return storage;
    return {
      ...storage,
      async list(path: string) {
        const joined = [base, path.replace(/^\/+|\/+$/g, '')].filter(Boolean).join('/');
        const listing = await storage.list(joined);
        const strip = (value: string): string => {
          const normalised = value.replace(/^\/+|\/+$/g, '');
          if (normalised === base) return '';
          if (normalised.startsWith(`${base}/`)) {
            return normalised.slice(base.length + 1);
          }
          return normalised;
        };
        return {
          ...listing,
          path,
          entries: listing.entries.map((entry) => ({
            ...entry,
            path: strip(entry.path),
          })),
        };
      },
    };
  }

  /** Existing workspace files chosen from the composer's workspace button. */
  private async selectWorkspaceReferences(): Promise<WorkspaceReferenceSelection[]> {
    try {
      const entries = await this.workspaceReferenceDialog.open(
        this.workspaceReferenceStorage(),
      );
      if (!entries || entries.length === 0) return [];
      this.logPanel.info(
        'assistant',
        `Referenced ${entries.length} workspace file(s): ${entries
          .map((entry) => entry.path)
          .join(', ')}`,
      );
      return entries.map((entry) => ({
        path: entry.path,
        name: entry.name,
        size: entry.size,
        extension: entry.extension,
        kind: entry.kind,
      }));
    } catch (error) {
      this.logPanel.fail('assistant', error, 'Workspace file reference failed');
      this.showToast(
        t('assistant.workspaceReferenceFailed', {
          message: this.client.describeError(error),
        }),
        'error',
      );
      return [];
    }
  }

  private async buildModelReferenceFiles(
    nodes: readonly ScriptNode[],
    choice: ModelReferenceChoice,
  ): Promise<File[]> {
    if (choice.mode === 'image') {
      return this.buildModelReferenceImages(nodes, choice);
    }
    if (choice.mode === 'drawing') {
      if (!choice.drawing) throw new Error('Engineering-drawing settings are missing.');
      return this.buildModelReferenceDrawing(nodes, choice.drawing);
    }
    const files: File[] = [];
    const used = new Set<string>();
    if (choice.mode === 'script') {
      for (const node of nodes) {
        const base = safeFileName(node.name);
        if (node.type === 'reference') {
          try {
            const reference = parseReferenceScript(node.script);
            const bytes = decodeReferenceData(reference);
            const name = uniqueFileName(
              referenceFileStem(reference.fileName) || base,
              referenceFileExtension(reference.format),
              used,
            );
            files.push(
              new File([bytes.slice().buffer as BlobPart], name, {
                type: referenceMimeType(reference.format),
              }),
            );
            continue;
          } catch (error) {
            this.logPanel.warn(
              'assistant',
              `Reference model "${node.name}" could not be decoded; using its JSON script (${this.client.describeError(error)})`,
            );
          }
        }
        if (node.type === 'three-model') {
          try {
            const document = parseThreeModelScript(node.script);
            const bytes = decodeThreeModelData(document);
            const extension = document.format;
            const stem =
              document.fileName.replace(/\.[^.]+$/, '').trim() || base;
            files.push(
              new File([bytes.slice().buffer as BlobPart], uniqueFileName(stem, extension, used), {
                type: 'application/octet-stream',
              }),
            );
            continue;
          } catch (error) {
            this.logPanel.warn(
              'assistant',
              `Reference model "${node.name}" could not be decoded; using its JSON script (${this.client.describeError(error)})`,
            );
          }
        }
        if (node.type === 'vtk-model') {
          try {
            const document = parseVtkModelScript(node.script);
            const bytes = decodeVtkModelData(document);
            const extension = document.format;
            const stem =
              document.fileName.replace(/\.[^.]+$/, '').trim() || base;
            files.push(
              new File([bytes.slice().buffer as BlobPart], uniqueFileName(stem, extension, used), {
                type: 'application/xml',
              }),
            );
            continue;
          } catch (error) {
            this.logPanel.warn(
              'assistant',
              `Reference model "${node.name}" could not be decoded; using its JSON script (${this.client.describeError(error)})`,
            );
          }
        }
        const extension =
          node.type === 'geometry' || node.type === 'three-scene' ? 'js' : 'json';
        files.push(
          new File([node.script], uniqueFileName(base, extension, used), {
            type: extension === 'js' ? 'text/javascript' : 'application/json',
          }),
        );
      }
      return files;
    }

    const format = choice.mode as ExportFormat;
    const meta = EXPORT_META[format];
    if (!meta) return [];
    for (const node of nodes) {
      if (node.bodyIds.length === 0) continue;
      try {
        const data = this.client.exportBodies(node.bodyIds, format);
        const base = safeFileName(node.name);
        files.push(
          new File([data.slice().buffer as BlobPart], uniqueFileName(base, meta.extension, used), {
            type: meta.mime,
          }),
        );
      } catch (error) {
        this.logPanel.warn(
          'assistant',
          `Could not export "${node.name}" as ${meta.badge}: ${this.client.describeError(error)}`,
        );
      }
    }
    return files;
  }

  private async buildModelReferenceImages(
    nodes: readonly ScriptNode[],
    choice: ModelReferenceChoice,
  ): Promise<File[]> {
    const bodyIds = new Set<string>();
    const referenceSceneIds = new Set<string>();
    for (const node of nodes) {
      for (const bodyId of node.bodyIds) bodyIds.add(bodyId);
      if (
        (node.type === 'three-scene' ||
          node.type === 'three-model' ||
          node.type === 'vtk-model') &&
        this.viewer.getReferenceScene(node.id)
      ) {
        referenceSceneIds.add(node.id);
      }
    }
    if (bodyIds.size === 0 && referenceSceneIds.size === 0) {
      throw new Error(t('modelRef.nothing'));
    }
    const views = modelReferenceViewList(choice.views.map((view) => view.key)).map(
      (entry) => ({ view: entry.view, label: modelReferenceViewLabel(entry.key) }),
    );
    const colors = this.snapshotColors();
    const captures = this.viewer.captureModelViews({
      bodyIds: [...bodyIds],
      referenceSceneIds: [...referenceSceneIds],
      views,
      size: 896,
      background: colors.background,
      labelColor: colors.label,
      showLabels: false,
    });
    if (!captures || captures.length === 0) {
      throw new Error(t('modelRef.nothing'));
    }
    const base = safeFileName(nodes.length === 1 ? nodes[0].name : 'selection');
    const used = new Set<string>();
    const files: File[] = [];
    for (const capture of captures) {
      const response = await fetch(capture.dataUrl);
      const blob = await response.blob();
      files.push(
        new File([blob], uniqueFileName(base, `${capture.view}.png`, used, '-'), {
          type: 'image/png',
        }),
      );
    }
    return files;
  }

  /**
   * Generate one engineering drawing for all selected nodes as a PNG, DXF or
   * SVG reference file. The projection uses the same worker and settings as
   * the toolbar drawing workflow; PNG is rasterized from the SVG output.
   */
  private async buildModelReferenceDrawing(
    nodes: readonly ScriptNode[],
    settings: ModelReferenceDrawingSettings,
  ): Promise<File[]> {
    const bodyIds: string[] = [];
    for (const node of nodes) {
      for (const bodyId of node.bodyIds) {
        const body = this.bodies.get(bodyId);
        if (body && body.info.faceCount > 0) bodyIds.push(bodyId);
      }
    }
    if (bodyIds.length === 0) throw new Error(t('drawing.noBodies'));
    const format = settings.format;
    const rendered = await this.renderDrawingInWorker(
      bodyIds,
      {
        views: settings.views,
        projection: settings.projection,
        hidden: settings.hidden,
        tangentEdges: settings.tangentEdges,
        gap: settings.gap,
      },
      format === 'dxf' ? ['dxf'] : ['svg'],
      format === 'png' || format === 'svg',
    );
    const base =
      nodes.length === 1 ? safeFileName(nodes[0].name) : 'assembly';
    const used = new Set<string>();
    if (format === 'dxf') {
      if (!rendered.dxf) {
        throw new Error('The drawing worker returned no DXF data.');
      }
      return [
        new File([rendered.dxf], uniqueFileName(`${base}-drawing`, 'dxf', used), {
          type: 'application/dxf',
        }),
      ];
    }
    if (!rendered.svg) {
      throw new Error('The drawing worker returned no SVG data.');
    }
    if (format === 'svg') {
      return [
        new File([rendered.svg], uniqueFileName(`${base}-drawing`, 'svg', used), {
          type: 'image/svg+xml',
        }),
      ];
    }
    const png = await svgToPngBlob(rendered.svg);
    return [
      new File([png], uniqueFileName(`${base}-drawing`, 'png', used), {
        type: 'image/png',
      }),
    ];
  }

  private onAssistantEvent(event: AssistantUiEvent): void {
    if (event.type === 'status') {
      const signature = `${event.connection}|${event.model ?? ''}|${event.provider ?? ''}|${
        event.mock ? 'mock' : 'live'
      }`;
      if (signature === this.assistantLastConnection) return;
      this.assistantLastConnection = signature;
      if (event.connection === 'online') {
        this.logPanel.info(
          'assistant',
          `Bridge online: ${event.model ?? 'unknown model'}${
            event.provider ? ` (${event.provider})` : ''
          }${event.mock ? ' [mock]' : ''}`,
        );
      } else if (event.connection === 'offline') {
        this.logPanel.warn(
          'assistant',
          `Bridge offline: ${event.detail || 'unreachable'}`,
        );
      }
    } else if (event.type === 'error') {
      this.logPanel.error('assistant', event.message);
    } else {
      this.logPanel.debug('assistant', `Assistant session ${event.sessionId}`);
    }
  }

  /** Lazy assistant panel, or null before its tab was opened. */
  getAssistantPanel(): AssistantPanelHandle | null {
    return this.assistantMount;
  }

  /** Modal panel used to answer DSH `ask_user_question` requests. */
  getAssistantQuestionDialog(): AssistantQuestionDialog {
    return this.assistantQuestionDialog;
  }

  /** Modal panel used to approve/deny Claude Code tool permission requests. */
  getAssistantPermissionDialog(): AssistantPermissionDialog {
    return this.assistantPermissionDialog;
  }

  /** Format/view chooser behind the assistant's model-reference button. */
  getModelReferenceDialog(): ModelReferenceDialog {
    return this.modelReferenceDialog;
  }

  /** Workspace file chooser behind the composer's workspace-reference button. */
  getWorkspaceReferenceDialog(): WorkspaceReferenceDialog {
    return this.workspaceReferenceDialog;
  }

  /** Engineering-drawing node/settings dialog. */
  getDrawingDialog(): DrawingDialog {
    return this.drawingDialog;
  }

  /** SVG preview window shown after generating a drawing. */
  getDrawingPreviewDialog(): DrawingPreviewDialog {
    return this.drawingPreviewDialog;
  }

  /** Primitive-list right-click menu (export actions). */
  isPrimitiveMenuOpen(): boolean {
    return this.primitiveMenu.isOpen;
  }

  /** BREP/STEP/IGES/STL chooser used by primitive export. */
  getExportFormatDialog(): ExportFormatDialog {
    return this.exportFormatDialog;
  }

  /** Latest runtime snapshot of the assistant panel (counts, connection). */
  getAssistantRuntimeState(): AssistantRuntimeState | null {
    return this.assistantState ?? this.assistantMount?.getRuntimeState() ?? null;
  }

  /** Left-dock assistant settings page (plain DOM). */
  getAssistantSettingsPanel(): AssistantSettingsPanel | null {
    return this.assistantSettingsPanel;
  }

  /** Left-dock workspace file panel (plain DOM). */
  getWorkspacePanel(): WorkspacePanel | null {
    return this.workspacePanel;
  }

  /** Effective local assistant settings (URL, token, switches, session). */
  getAssistantSettings(): AssistantSettings {
    return readAssistantSettings();
  }

  /** True when this build ships the assistant integration. */
  isAssistantAvailable(): boolean {
    return isAssistantFeatureAvailable();
  }

  /** Bottom-dock activity log (structured entries, filters, clear). */
  getLogPanel(): LogPanel {
    return this.logPanel;
  }

  /** Snapshot of the activity log, oldest entry first. */
  getLogs(): LogEntry[] {
    return this.logPanel.getEntries();
  }

  /** Append a custom entry to the activity log from runtime extensions. */
  log(level: LogLevel, source: string, message: string): LogEntry {
    return this.logPanel.add(level, source, message);
  }

  /**
   * Toolbar menubar. Future features can add their own menu or append items
   * to the built-in File menu via `addMenu` / `addItem`.
   */
  getMenuBar(): MenuBar {
    return this.menubar;
  }

  /** Script editor modal (JS textarea or the PM visual JSON editor). */
  getScriptEditor(): ScriptEditor {
    return this.editor;
  }

  /** Current PM service settings (stored locally, not on the server). */
  getPmSettings(): {
    serviceUrl: string;
    endpoint: string;
    defaultServiceUrl: string;
    services: Array<{ url: string; name: string; default: boolean }>;
    timeoutSeconds: number;
    defaultTimeoutSeconds: number;
    autoExecute: boolean;
    batchEvaluate: boolean;
    vtkViewer: boolean;
    backfaceColored: boolean;
    settingsDialog: PmSettingsMode;
    colorMode: PmColorMode;
    sketchEngine: SketchEngine;
    brepVersion: BrepWriteVersion;
  } {
    const defaultService = getDefaultPmService();
    return {
      serviceUrl: defaultService?.url ?? '',
      endpoint: defaultService ? getPmEndpoint(defaultService.url) : '',
      defaultServiceUrl: getDefaultPmServiceUrl(),
      services: getPmServices().map((service) => ({
        url: service.url,
        name: service.name,
        default: service.url === defaultService?.url,
      })),
      timeoutSeconds: getPmTimeoutSeconds(),
      defaultTimeoutSeconds: DEFAULT_PM_TIMEOUT_S,
      autoExecute: getPmAutoExecute(),
      batchEvaluate: getPmBatchEvaluate(),
      vtkViewer: getVtkViewerEnabled(),
      backfaceColored: getBackfaceColored(),
      settingsDialog: getPmSettingsMode(),
      colorMode: getPmColorMode(),
      sketchEngine: getSketchEngine(),
      brepVersion: getBrepWriteVersion(),
    };
  }

  /** Geometry-kernel heap configuration and the size actually loaded. */
  getKernelMemorySettings(): {
    memoryMb: number;
    defaultMemoryMb: number;
    minMemoryMb: number;
    maxMemoryMb: number;
    appliedMemoryMb: number;
    initialMemoryMb: number;
    heapBytes: number;
    preallocationFailed: boolean;
    message: string | null;
  } {
    const status: KernelMemoryStatus = this.client.getKernelMemoryStatus();
    return {
      memoryMb: getKernelMemoryMb(),
      defaultMemoryMb: DEFAULT_KERNEL_MEMORY_MB,
      minMemoryMb: MIN_KERNEL_MEMORY_MB,
      maxMemoryMb: MAX_KERNEL_MEMORY_MB,
      appliedMemoryMb: status.actualMb,
      initialMemoryMb: status.initialMb,
      heapBytes: status.heapBytes,
      preallocationFailed: status.preallocationFailed,
      message: status.message,
    };
  }

  /** Configured PM services, in registry order. */
  getPmServices(): PmService[] {
    return getPmServices();
  }

  /** Left-dock PM service management panel. */
  getPmServicesPanel(): PmServicesPanel {
    return this.pmServicesPanel;
  }

  /** Workspace navigation dialog used by the geometry-tree save/load actions. */
  getWorkspaceDialog(): WorkspaceDialog {
    return this.workspaceDialog;
  }

  /** Cached PM creator definitions (null until the startup fetch resolves). */
  getPmDefinitions(): PmDefinitionSet | null {
    return getCachedPmDefinitions();
  }

  /** How many `/api/v1/pm/definitions` requests this page has issued. */
  getPmDefinitionsRequestCount(): number {
    return readPmDefinitionsFetchCount();
  }

  /** Non-modal PM model picker (opened by the Add PM button in the tree). */
  getPmModelDialog(): PmModelDialog {
    return this.pmModelDialog;
  }

  /** Last confirmed picker result, shaped as the `/api/v1/pm/init` input. */
  getLastPmModelSelection(): PmModelSelection | null {
    return this.lastPmModelSelection;
  }

  /** How many `/api/v1/pm/init` requests this page has issued. */
  getPmInitRequestCount(): number {
    return getPmInitFetchCount();
  }

  /** Basic PM node settings dialog opened by the Add PM flow. */
  getPmSettingsDialog(): PmSettingsDialog {
    return this.pmSettingsDialog;
  }

  /** Right-dock quick editor for the selected PM node. */
  getPmQuickEdit(): PmQuickEditPanel {
    return this.pmQuickEdit;
  }

  /** Reusable floating JSON editor used for list/dictionary values. */
  getJsonValueDialog(): JsonValueDialog {
    return this.jsonValueDialog;
  }

  /** Right-dock VTK visualization panel (test / runtime access). */
  getVtkVisualizationPanel(): VtkVisualizationPanel {
    return this.vtkVisualizationPanel;
  }

  /** Interactive sketch editor (also used by the smoke tests). */
  getSketchEditor(): SketchEditor {
    return this.sketchEditor;
  }

  /** Embedded JSketcher editor (also used by the smoke tests). */
  getJsketcherEditor(): JsketcherEditor {
    return this.jsketcherEditor;
  }

  /** Currently configured sketch engine. */
  getSketchEngineSetting(): SketchEngine {
    return getSketchEngine();
  }

  /** Active sketch-projection engine: `smlib` when high precision is on. */
  getSketchProjectionMode(): 'smlib' | 'mesh' {
    return getSketchHighPrecisionProjection() ? 'smlib' : 'mesh';
  }

  getSketchPlaneDialog(): SketchPlaneDialog {
    return this.sketchPlaneDialog;
  }

  /** Open the non-modal sketch plane chooser (tests / extensions). */
  async openSketchPlanePicker(): Promise<void> {
    if (!this.ready) {
      this.showToast(t('toast.notReady'));
      return;
    }
    if (
      this.editor.isOpen ||
      this.sketchEditor.isOpen() ||
      this.jsketcherEditor.isOpen ||
      this.isMutationBlocked()
    ) {
      return;
    }
    if (this.sketchPlaneDialog.isOpen) return;

    this.sketchPlanePicking = true;
    this.sketchFaceRestoreMode = this.mode;
    this.setMode('face');
    this.sketchFaceHint.hidden = false;

    // Start from an already-selected face so the pick tree can drive the
    // choice before the dialog even opens.
    const initialPicks = this.selectedPickIds
      .map((id) => this.picks.find((entry) => entry.id === id)?.pick)
      .filter((pick): pick is PickResult => Boolean(pick));
    const pending = this.sketchPlaneDialog.open('XY');
    if (initialPicks.length > 0) this.observeSketchPlaneSelection(initialPicks);

    const choice = await pending;
    this.sketchPlanePicking = false;
    this.sketchFaceHint.hidden = true;
    this.setMode(this.sketchFaceRestoreMode);
    if (!choice) return;
    if (getSketchEngine() === 'jsketcher') {
      this.openJsketcherEditor(choice.plane, { mode: 'create' });
    } else {
      void this.openSketchEditor(choice.plane, { mode: 'create' });
    }
  }

  /** Open the embedded JSketcher editor for a new or existing node. */
  private openJsketcherEditor(
    plane: SketchPlane,
    options: {
      mode: 'create' | 'edit';
      node?: TreeNode | null;
      document?: JsketcherSketch;
    },
  ): void {
    if (
      !this.ready ||
      this.editor.isOpen ||
      this.sketchEditor.isOpen() ||
      this.jsketcherEditor.isOpen ||
      this.isMutationBlocked()
    ) {
      return;
    }
    const node = options.node ?? null;
    const parentId = node?.parentId ?? this.tree.creationParent(this.selectedNodeId);
    this.jsketcherTarget = { node, parentId, plane };
    this.sketching = true;
    this.sketchCameraPose = this.viewer.getCameraPose();
    this.viewer.setViewDirection(plane.normal, plane.yAxis);
    this.updateHistoryUI();
    const name =
      node?.name ??
      t('sketch.defaultName', { n: this.nextSketchNumber() });
    this.setTopbarSketchMode(true);
    this.jsketcherEditor.open({
      mode: options.mode,
      plane,
      name,
      ...(options.document ? { document: options.document } : {}),
      projection: this.collectSketchProjection(plane, node?.id ?? null),
    });
    this.logPanel.info(
      'sketch',
      `${options.mode === 'create' ? 'Creating' : 'Editing'} JSketcher sketch on the ${plane.type.toUpperCase()} plane`,
    );
  }

  /** Finish from the embedded JSketcher editor: commit a `jsketch` node. */
  private async commitJsketcherEditorResult(result: {
    name: string;
    document: JsketcherSketch;
    script: string;
  }): Promise<void> {
    const target = this.jsketcherTarget;
    const node = target?.node && target.node.type !== 'folder' ? target.node : null;
    const parentId = node?.parentId ?? target?.parentId ?? null;
    // The editor is still open; lift the mutation guard for the commit itself.
    this.sketching = false;
    try {
      await this.commitScriptNode(
        node,
        'jsketch',
        result.name,
        result.script,
        parentId,
      );
    } catch (error) {
      this.sketching = true;
      throw error;
    }
  }

  private onJsketcherEditorClosed(): void {
    this.sketching = false;
    this.jsketcherTarget = null;
    this.setTopbarSketchMode(false);
    if (this.sketchCameraPose) {
      this.viewer.setCameraPose(this.sketchCameraPose);
      this.sketchCameraPose = null;
    }
    this.updateHistoryUI();
    this.renderPanels();
  }

  private openJsketcherNodeById(id: string): void {
    const node = this.tree.getScriptNode(id);
    if (!node || node.type !== 'jsketch') return;
    if (
      this.editor.isOpen ||
      this.sketchEditor.isOpen() ||
      this.jsketcherEditor.isOpen ||
      this.isMutationBlocked()
    ) {
      return;
    }
    let document: JsketcherSketch;
    try {
      document = parseJsketcherSketch(node.script);
    } catch (error) {
      const message = this.client.describeError(error);
      this.showToast(t('tree.sketchError', { message }), 'error');
      this.logPanel.fail(
        'sketch',
        error,
        `JSketcher node "${node.name}" could not be opened`,
      );
      return;
    }
    this.openJsketcherEditor(jsketcherPlane(document), {
      mode: 'edit',
      node,
      document,
    });
  }

  /** The shared yes/no dialog (loader storage mode and future flows). */
  getConfirmDialog(): ConfirmDialog {
    return this.confirmDialog;
  }

  /** Current cooperative PM evaluation progress, or null when idle. */
  getPmEvaluationState(): {
    active: boolean;
    phase: PmEvaluationPhase;
    current: number;
    total: number;
    nodeName: string;
    cancelling: boolean;
  } | null {
    const state = this.pmEvaluation;
    if (!state) return null;
    return {
      active: true,
      phase: state.phase,
      current: state.current,
      total: state.total,
      nodeName: state.nodeName,
      cancelling: state.cancelling,
    };
  }

  /** Cancel the running PM evaluation; pending bodies are discarded. */
  cancelPmEvaluation(): void {
    const state = this.pmEvaluation;
    if (!state || state.cancelling) return;
    state.cancelling = true;
    state.task.cancel();
    this.updatePmProgressUI();
    this.logPanel.info('pm', `Cancelling evaluation of "${state.nodeName}"`);
  }

  /**
   * Mutations that would invalidate an in-flight evaluation are blocked while
   * a PM evaluation runs. Camera navigation, picking, tab switching, copying
   * and exports stay available.
   */
  private isMutationBlocked(): boolean {
    return this.busy || this.pmEvaluation !== null || this.sketching;
  }

  private beginPmEvaluation(nodeName: string): PmEvaluationState {
    const state: PmEvaluationState = {
      task: new CooperativeTask(),
      nodeName,
      phase: 'request',
      current: 0,
      total: 0,
      cancelling: false,
    };
    this.pmEvaluation = state;
    this.updatePmProgressUI();
    this.updateHistoryUI();
    return state;
  }

  private endPmEvaluation(state: PmEvaluationState): void {
    if (this.pmEvaluation !== state) return;
    this.pmEvaluation = null;
    this.updatePmProgressUI();
    this.updateHistoryUI();
  }

  private updatePmEvaluationProgress(progress: PmEvaluationProgress): void {
    const state = this.pmEvaluation;
    if (!state) return;
    state.phase = progress.phase;
    state.current = progress.current;
    state.total = progress.total;
    state.name = progress.name;
    this.updatePmProgressUI();
  }

  private updatePmProgressUI(): void {
    const state = this.pmEvaluation;
    if (!state) {
      this.pmProgress.hidden = true;
      this.pmProgressBar.style.width = '0%';
      this.pmProgressCancel.disabled = false;
      delete document.documentElement.dataset.pmProgress;
      return;
    }

    this.pmProgress.hidden = false;
    document.documentElement.dataset.pmProgress = 'open';
    this.pmProgressTitle.textContent = t('pmProgress.evaluating', {
      name: state.nodeName,
    });
    this.pmProgressCancel.disabled = state.cancelling;
    if (state.cancelling) {
      this.pmProgressDetail.textContent = t('pmProgress.cancelling');
    } else if (state.phase === 'request') {
      this.pmProgressDetail.textContent = t('pmProgress.request');
    } else if (state.phase === 'decode') {
      this.pmProgressDetail.textContent = t('pmProgress.decode', {
        current: state.current,
        total: state.total,
        name: state.name ?? '',
      });
    } else {
      this.pmProgressDetail.textContent = t('pmProgress.commit', {
        current: state.current,
        total: state.total,
      });
    }

    const ratio =
      state.total > 0 ? Math.min(1, Math.max(0, state.current / state.total)) : 0;
    const percent =
      state.phase === 'request' ? 6 : state.phase === 'decode' ? 6 + ratio * 80 : 86 + ratio * 14;
    this.pmProgressBar.style.width = `${percent.toFixed(1)}%`;
  }

  /** Open the PM model picker programmatically. */
  openPmModelPicker(): void {
    if (
      this.pmInitBusy ||
      this.loaderImportBusy ||
      this.pmSettingsDialog.isOpen ||
      this.pmModelDialog.isOpen ||
      this.isMutationBlocked()
    ) {
      return;
    }
    this.pmModelDialog.open({
      loadDefinitions: this.loadPmDefinitionsForUi,
      onConfirm: (selection) => this.onPmModelSelected(selection),
    });
  }

  /**
   * Open the file-import flow.
   *
   * It reuses the model picker with `groupFilter: 'loader'`, so only loader
   * creators are listed. Confirming one opens the native file dialog right
   * away, filtered by the definition's `file_load_filter`; every chosen file
   * becomes its own loader PM node.
   */
  openLoaderImportPicker(): void {
    if (!this.ready) {
      this.showToast(t('toast.notReady'));
      return;
    }
    if (
      this.loaderImportBusy ||
      this.pmInitBusy ||
      this.pmSettingsDialog.isOpen ||
      this.pmModelDialog.isOpen ||
      this.confirmDialog.isOpen ||
      this.editor.isOpen ||
      this.isMutationBlocked()
    ) {
      this.showToast(t('toast.loaderBusy'), 'error');
      return;
    }
    this.pmModelDialog.open({
      loadDefinitions: this.loadPmDefinitionsForUi,
      groupFilter: 'loader',
      onConfirm: (selection) => this.onLoaderModelSelected(selection),
    });
  }

  /**
   * Remember the chosen loader and open its file dialog.
   *
   * This runs synchronously inside the picker's click handler: browsers only
   * honour `input.click()` while the user activation that started the flow is
   * still live.
   */
  private onLoaderModelSelected(selection: PmModelSelection): void {
    this.lastPmModelSelection = selection;
    this.pendingLoaderSelection = selection;
    const filter = loaderFileFilter(selection.creator_define);
    this.logPanel.info(
      'import',
      `Loader model selected: ${selection.creator_key} (files: ${filter || 'any'})`,
    );
    this.loaderImportInput.value = '';
    if (filter) this.loaderImportInput.accept = filter;
    else this.loaderImportInput.removeAttribute('accept');
    this.loaderImportInput.multiple = true;
    this.loaderImportInput.click();
  }

  private onLoaderImportChange = (event: Event): void => {
    const input = event.target as HTMLInputElement;
    const files = input.files ? Array.from(input.files) : [];
    const selection = this.pendingLoaderSelection;
    input.value = '';
    this.pendingLoaderSelection = null;
    if (!selection || files.length === 0) return;
    void this.importLoaderFiles(selection, files);
  };

  /**
   * Create one loader PM node per uploaded file.
   *
   * Files are first filtered by the definition's `file_load_filter`. The user
   * then chooses how the files are stored: base64-embedded in the PM script
   * (the previous behaviour) or uploaded to the PM service with only the
   * server-side path recorded in `base64_str` (`only_store_file_link: true`).
   * Definitions can force the link mode through `only_store_file_link`.
   *
   * `/pm/init` is requested once for the batch: its FeatureCollection is the
   * template for every node, with the mandatory loader parameters written onto
   * the root feature's `geometry.parameters`. When the definition sets
   * `need_editor_to_config`, the PM settings dialog opens once for the batch so
   * the definition-specific parameters can be edited; every file then reuses
   * that document. Each node goes through `commitScriptNode`, so evaluation,
   * selection and undo behave exactly like a manually configured PM node; one
   * failing file does not abort the rest.
   */
  private async importLoaderFiles(
    selection: PmModelSelection,
    files: File[],
  ): Promise<void> {
    if (
      this.loaderImportBusy ||
      !this.ready ||
      this.isMutationBlocked() ||
      this.editor.isOpen ||
      this.pmSettingsDialog.isOpen
    ) {
      this.showToast(t('toast.loaderBusy'), 'error');
      return;
    }

    const define = selection.creator_define;
    const allowed = loaderExtensions(define);
    const allowedLower = allowed.map((extension) => extension.toLowerCase());
    const accepted = files.filter((file) => {
      if (allowedLower.length === 0) return true;
      if (allowedLower.includes(fileExtensionOf(file.name).toLowerCase())) return true;
      this.logPanel.warn(
        'import',
        `Loader import of "${file.name}" skipped: expected ${allowed.join(' / ')}`,
      );
      this.showToast(
        t('toast.loaderUnsupported', {
          file: file.name,
          extensions: allowed.join(' / '),
        }),
        'error',
      );
      return false;
    });
    if (accepted.length === 0) return;
    this.archiveFilebrowserUploads(accepted);

    const linkMode = await this.askLoaderLinkMode(selection);
    if (linkMode === null) {
      this.logPanel.info(
        'import',
        `Loader import for ${selection.creator_key} cancelled before choosing a storage mode`,
      );
      return;
    }

    // The node lands next to whatever is selected when the import starts.
    const parentId = this.tree.creationParent(this.selectedNodeId);
    this.loaderImportBusy = true;
    this.updateLoaderImportUI();
    try {
      let init: PmInitResult;
      try {
        init = await initPmCreator(selection);
        this.logPanel.info(
          'pm',
          `PM init returned ${Object.keys(init.editorInit).length} editor_init fields for ${selection.creator_key} via ${
            selection.serviceName || selection.serviceUrl || 'the default PM service'
          }`,
        );
      } catch (error) {
        const message = this.pmErrorMessage(
          error,
          selection.serviceUrl
            ? getPmServiceEndpoint(selection.serviceUrl, PM_INIT_PATH)
            : getPmServicePath(PM_INIT_PATH),
        );
        this.logPanel.fail('pm', error, `PM init failed for ${selection.creator_key}`);
        this.showToast(t('toast.loaderInitFailed', { message }), 'error');
        return;
      }

      // Read or upload every file first, so the configuration dialog (when
      // needed) sees the whole batch and a failed file never opens it.
      let failed = 0;
      const prepared: Array<{ file: File; parameters: PmLoaderParameters }> = [];
      for (const file of accepted) {
        try {
          let content: string;
          if (linkMode) {
            const uploaded = await uploadPmFile(file, {
              serviceUrl: selection.serviceUrl,
            });
            content = uploaded.path;
            this.logPanel.info(
              'import',
              `Uploaded "${file.name}" to the PM service as "${
                uploaded.relativePath ?? uploaded.name
              }" (${
                selection.serviceName || selection.serviceUrl || 'default service'
              })`,
            );
          } else {
            content = await readFileAsBase64(file);
          }
          prepared.push({
            file,
            parameters: buildLoaderParameters(
              define,
              {
                fileName: file.name,
                filePath: loaderFilePathOf(file),
                base64: content,
              },
              { storeFileLink: linkMode },
            ),
          });
        } catch (error) {
          failed += 1;
          const endpoint = linkMode
            ? getPmUploadEndpoint(undefined, selection.serviceUrl)
            : null;
          this.logPanel.fail(
            'import',
            error,
            `Loader ${linkMode ? 'upload' : 'read'} of "${file.name}" failed${
              endpoint ? ` (${endpoint})` : ''
            }`,
          );
          this.showToast(
            t('toast.loaderUploadFailed', {
              file: file.name,
              message: this.pmErrorMessage(error, endpoint ?? undefined),
            }),
            'error',
          );
        }
      }

      let baseFeatureCollection: PmFeatureCollection | undefined;
      if (prepared.length > 0 && loaderNeedsEditor(define)) {
        const edited = await this.openLoaderConfigEditor(selection, init);
        if (!edited) {
          this.logPanel.info(
            'import',
            `Loader parameter configuration for ${selection.creator_key} cancelled; no nodes created`,
          );
          this.showToast(t('toast.loaderConfigCancelled'), 'info');
          return;
        }
        baseFeatureCollection = edited;
        const custom = loaderCustomParameters(edited);
        this.logPanel.info(
          'import',
          `Loader parameters confirmed: ${Object.keys(custom).join(', ') || 'none'}`,
        );
      }

      let success = 0;
      for (const { file, parameters } of prepared) {
        if (!this.ready || this.editor.isOpen) {
          failed += 1;
          continue;
        }
        try {
          const result = buildLoaderSettingsResult(
            init,
            parameters,
            loaderNodeName(file.name),
            baseFeatureCollection,
          );
          await this.commitScriptNode(
            null,
            'pm',
            result.name,
            result.script,
            parentId,
            undefined,
            { pmServiceUrl: selection.serviceUrl ?? null },
          );
          success += 1;
          this.logPanel.info(
            'import',
            linkMode
              ? `Loader node "${result.name}" created from "${file.name}" (server-side file link)`
              : `Loader node "${result.name}" created from "${file.name}" (${parameters.base64_str.length} base64 chars)`,
          );
          if (accepted.length === 1) {
            this.showToast(
              t('toast.loaderImported', { name: result.name, file: file.name }),
            );
          }
        } catch (error) {
          if (isPmCancelledError(error)) {
            this.logPanel.info(
              'import',
              `Loader import of "${file.name}" cancelled; file skipped`,
            );
          } else {
            this.logPanel.fail('import', error, `Loader import of "${file.name}" failed`);
            this.showToast(
              t('toast.loaderFailed', {
                file: file.name,
                message: this.client.describeError(error),
              }),
              'error',
            );
          }
          failed += 1;
        }
      }

      if (accepted.length > 1) {
        this.logPanel.info(
          'import',
          `Loader batch import finished: ${success} succeeded, ${failed} failed`,
        );
        this.showToast(
          t('toast.loaderBatch', { success, failed }),
          failed > 0 ? 'error' : 'info',
        );
      }
    } finally {
      this.loaderImportBusy = false;
      this.updateLoaderImportUI();
    }
  }

  /**
   * Ask whether the files should be uploaded and referenced by path.
   *
   * Resolves true for a link-only import, false for embedded base64 and null
   * when the dialog is dismissed (the import is then abandoned). Definitions
   * with `only_store_file_link: true` skip the question.
   */
  private askLoaderLinkMode(selection: PmModelSelection): Promise<boolean | null> {
    if (loaderForcesFileLink(selection.creator_define)) {
      this.logPanel.info(
        'import',
        `Loader ${selection.creator_key} requires server-side file links`,
      );
      return Promise.resolve(true);
    }
    return new Promise((resolve) => {
      let settled = false;
      const settle = (value: boolean | null): void => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      this.confirmDialog.open({
        titleKey: 'loader.linkTitle',
        kickerKey: 'loader.linkKicker',
        messageKey: 'loader.linkMessage',
        confirmKey: 'loader.linkConfirm',
        cancelKey: 'loader.linkCancel',
        onConfirm: () => settle(true),
        onCancel: () => settle(false),
        onDismiss: () => settle(null),
      });
    });
  }

  /**
   * Open the PM settings dialog once for a batch when the loader definition
   * asks for parameter configuration. Resolves with the edited
   * FeatureCollection, or null when the user cancels.
   */
  private async openLoaderConfigEditor(
    selection: PmModelSelection,
    init: PmInitResult,
  ): Promise<PmFeatureCollection | null> {
    const result = await new Promise<PmFeatureCollection | null>((resolve) => {
      let settled = false;
      const settle = (value: PmFeatureCollection | null): void => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      this.pmSettingsDialog.open({
        selection,
        init,
        variant: 'basic',
        openJsonValue: (request) => this.jsonValueDialog.open(request),
        labels: {
          titleKey: 'loader.configTitle',
          kickerKey: 'loader.configKicker',
          hintKey: 'loader.configHint',
          confirmKey: 'loader.configConfirm',
        },
        onConfirm: (settings) => settle(settings.fc),
        onCancel: () => settle(null),
      });
    });
    // The dialog closes right after `onConfirm` resolves; let that happen
    // before the batch starts creating nodes.
    if (this.pmSettingsDialog.isOpen) {
      await new Promise<void>((resolve) => {
        window.setTimeout(resolve, 0);
      });
    }
    return result;
  }

  private updateLoaderImportUI(): void {
    this.loaderImportButton.disabled = !this.ready || this.loaderImportBusy;
  }

  /**
   * Parsed FeatureCollection for the open PM model tree (null when no PM node
   * has been opened or its script cannot be parsed). Every node in `roots`
   * keeps only its own feature JSON in `feature`; nested children are in
   * `children`.
   */
  getFeatureTree(): PmFeatureTree | null {
    return this.featureTree;
  }

  /** Feature row currently selected in the parametric model panel. */
  getSelectedFeature(): PmFeatureNode | null {
    return this.featureView.getSelectedNode();
  }

  /**
   * Rows currently loaded in the PM execution-results panel. Each `value` is
   * one verbatim `primitives[]` object from the evaluate response.
   */
  getPmResultItems(): Array<{
    id: string;
    nodeId: string;
    nodeName: string;
    value: Record<string, unknown>;
  }> {
    return this.pmResultItems.map((item) => ({ ...item }));
  }

  /** Ordered multi-selection in the PM execution-results panel. */
  getSelectedPmResultIds(): string[] {
    return [...this.selectedPmResultIds];
  }

  /** Viewer binding registry keyed by `(domain_id, domain_type)`. */
  getResultViewerRegistry(): ResultViewerRegistry {
    return this.resultViewers;
  }

  /** PM result extraction registry keyed by `(domain_id, domain_type)`. */
  getResultExtractorRegistry(): ResultExtractorRegistry {
    return this.resultExtractors;
  }

  /** Global VTK result viewer (one instance, datasets accumulate). */
  getVtkViewer(): VtkViewer {
    return this.vtkViewer;
  }

  /**
   * Add an action to the parametric-feature context menu. Use it for future
   * feature operations; the built-in copy/expand/collapse items stay first.
   */
  registerFeatureContextMenuItem(item: FeatureContextMenuItem): void {
    const index = this.featureMenuItems.findIndex((candidate) => candidate.id === item.id);
    if (index >= 0) this.featureMenuItems[index] = item;
    else this.featureMenuItems.push(item);
  }

  /**
   * Add an action to the 3D viewport context menu. The returned function
   * unregisters it again, which makes runtime extension reversible.
   */
  registerViewerContextMenuItem(item: ViewerContextMenuItem): () => void {
    const index = this.viewerMenuItems.findIndex((candidate) => candidate.id === item.id);
    if (index >= 0) this.viewerMenuItems[index] = item;
    else this.viewerMenuItems.push(item);
    return () => {
      const current = this.viewerMenuItems.findIndex(
        (candidate) => candidate.id === item.id,
      );
      if (current >= 0) this.viewerMenuItems.splice(current, 1);
    };
  }

  getBodies(): BodyMesh[] {
    return [...this.bodies.values()];
  }

  /** Effective display colour of one primitive (override → service → node). */
  getPrimitiveColor(bodyId: string): string | null {
    const node = this.tree.nodeForBody(bodyId);
    if (!node) return null;
    const index = node.bodyIds.indexOf(bodyId);
    return index >= 0 ? this.primitiveColorFor(node, index) : null;
  }

  getPickedObjects(): PickResult[] {
    return this.picks.map((entry) => entry.pick);
  }

  /** Selected display-only reference node ids (viewport/tree selection). */
  getReferenceSelection(): string[] {
    return this.viewer.getReferenceSelection();
  }

  getSelectedNode(): TreeNode | null {
    return this.tree.get(this.selectedNodeId);
  }

  /** Ordered multi-selection in the geometry tree (first is primary). */
  getSelectedNodes(): TreeNode[] {
    return this.selectedNodeIds
      .map((id) => this.tree.get(id))
      .filter((node): node is TreeNode => Boolean(node));
  }

  /**
   * Undo the last geometry-tree mutation: node create/edit/delete, folder
   * creation, node or primitive visibility, and colour changes.
   */
  undo(): void {
    if (!this.ready || this.isMutationBlocked() || this.editor.isOpen) return;
    this.flushAppearanceSession();
    const previous = this.history.undo(this.captureSnapshot());
    if (!previous) {
      this.updateHistoryUI();
      return;
    }
    this.restoreSnapshot(previous);
    this.logPanel.debug('history', 'Undo applied');
    this.showToast(t('toast.undo'));
  }

  /** Re-apply a mutation that was undone. */
  redo(): void {
    if (!this.ready || this.isMutationBlocked() || this.editor.isOpen) return;
    this.flushAppearanceSession();
    const next = this.history.redo(this.captureSnapshot());
    if (!next) {
      this.updateHistoryUI();
      return;
    }
    this.restoreSnapshot(next);
    this.logPanel.debug('history', 'Redo applied');
    this.showToast(t('toast.redo'));
  }

  /** Current undo/redo availability and stack depths. */
  getHistoryState(): HistoryState {
    return this.history.state;
  }

  /** Native TopoDS solid/face/edge/vertex arrays owned by one body. */
  getOccObjects(bodyId: string) {
    return this.client.getOccObjects(bodyId);
  }

  /** Resolve a pick result to the actual Embind TopoDS object. */
  getOccHandle(pick: PickResult | null): OccHandle | null {
    if (!pick) return null;
    const kind: OccShapeKind = pick.mode === 'body' ? 'solid' : pick.mode;
    let index = 0;
    if (pick.mode === 'face') index = pick.faceIndex;
    else if (pick.mode === 'edge') index = pick.edgeIndex;
    else if (pick.mode === 'wire') index = pick.wireIndex;
    else if (pick.mode === 'shell') index = pick.shellIndex;
    else if (pick.mode === 'vertex') index = pick.vertexIndex;
    return this.client.getOccHandle(pick.bodyId, kind, index);
  }

  /** Native OCCT handle for the currently inspected pick (or null). */
  getOccSelection(): OccHandle | null {
    return this.getOccHandle(this.inspectedPick());
  }

  /** Native OCCT handle for the current hover target (or null). */
  getOccHover(): OccHandle | null {
    return this.getOccHandle(this.hover);
  }

  // ---------- file menu ----------

  private setupFileMenu(): void {
    this.menubar.addMenu({
      id: 'file',
      labelKey: 'menu.file',
      tipKey: 'menu.fileTip',
    });
    this.menubar.addItem('file', {
      id: 'upload-source',
      labelKey: 'menu.upload',
      icon: 'upload',
      badge: 'JS / JSON',
      disabled: true,
      action: () => this.pickSourceFile(),
    });
    this.menubar.addItem('file', {
      id: 'upload-reference',
      labelKey: 'menu.uploadReference',
      icon: 'file',
      badge: 'BREP / STEP / IGES / STL',
      disabled: true,
      action: () => this.pickReferenceFile(),
    });
    this.menubar.addItem('file', {
      id: 'upload-three-model',
      labelKey: 'menu.uploadThreeModel',
      icon: 'cubeOpen',
      badge: 'glTF / OBJ / FBX / USD',
      disabled: true,
      action: () => this.pickThreeModelFile(),
    });
    this.menubar.addItem('file', {
      id: 'upload-vtk-model',
      labelKey: 'menu.uploadVtkModel',
      icon: 'cubeOpen',
      badge: 'VTP / VTU / VTS / VTI / VTR / VTM',
      disabled: true,
      action: () => this.pickVtkModelFile(),
    });
    this.menubar.addItem('file', {
      id: 'upload-three-scene',
      labelKey: 'menu.uploadThreeScene',
      icon: 'layers',
      badge: 'JS',
      disabled: true,
      action: () => this.pickThreeSceneFile(),
    });
    this.menubar.addItem('file', {
      id: 'download-source',
      labelKey: 'menu.downloadSource',
      icon: 'download',
      badge: 'JS / JSON',
      disabled: true,
      action: () => this.downloadSource(),
    });
    this.menubar.addSeparator('file');
    this.menubar.addSection('file', 'menu.exportSection');
    for (const format of EXPORT_FORMATS) {
      this.menubar.addItem('file', {
        id: `export-${format}`,
        labelKey: EXPORT_META[format].labelKey,
        badge: EXPORT_META[format].badge,
        disabled: true,
        action: () => this.exportSelectedNode(format),
      });
    }
    this.menubar.addSeparator('file');
    this.menubar.addSection('file', 'menu.sceneSection');
    this.menubar.addItem('file', {
      id: 'export-scene',
      labelKey: 'menu.exportScene',
      icon: 'download',
      badge: 'ZIP',
      disabled: true,
      action: () => this.exportSceneArchive(),
    });
    this.menubar.addItem('file', {
      id: 'import-scene',
      labelKey: 'menu.importScene',
      icon: 'upload',
      badge: 'ZIP',
      disabled: true,
      action: () => this.pickSceneFile(),
    });
    this.menubar.addSeparator('file');
    this.menubar.addSection('file', 'menu.pmTreeSection');
    this.menubar.addItem('file', {
      id: 'import-pm-tree',
      labelKey: 'menu.importPmTree',
      icon: 'upload',
      badge: 'ZIP / TAR.GZ',
      disabled: true,
      action: () => this.pickPmTreeFile(),
    });
    this.menubar.addItem('file', {
      id: 'export-pm-folder',
      labelKey: 'menu.exportPmFolder',
      icon: 'download',
      badge: 'ZIP',
      disabled: true,
      action: () => this.exportSelectedPmTreeFolder(),
    });
    this.menubar.addItem('file', {
      id: 'export-pm-all',
      labelKey: 'menu.exportPmAll',
      icon: 'download',
      badge: 'ZIP',
      disabled: true,
      action: () => this.exportAllPmTree(),
    });
    this.updateFileMenu();
  }

  private updateFileMenu(): void {
    const node = this.tree.getScriptNode(this.selectedNodeId);
    const selected = this.selectedNodeIds.length === 1
      ? this.tree.get(this.selectedNodeId)
      : null;
    const folderSelected = selected?.type === 'folder';
    const exportable = this.ready && !this.busy;
    this.menubar.setItemEnabled(
      'upload-source',
      exportable && !this.pmEvaluation && !this.pmTreeImportBusy,
    );
    this.menubar.setItemEnabled(
      'upload-reference',
      exportable && !this.pmEvaluation && !this.pmTreeImportBusy,
    );
    this.menubar.setItemEnabled(
      'upload-three-model',
      exportable && !this.pmEvaluation && !this.pmTreeImportBusy,
    );
    this.menubar.setItemEnabled(
      'upload-vtk-model',
      exportable && !this.pmEvaluation && !this.pmTreeImportBusy,
    );
    this.menubar.setItemEnabled(
      'upload-three-scene',
      exportable && !this.pmEvaluation && !this.pmTreeImportBusy,
    );
    this.menubar.setItemEnabled('download-source', Boolean(node));
    const reference = node?.type === 'reference'
      ? tryParseReferenceScript(node.script)
      : null;
    const threeModel = node?.type === 'three-model'
      ? tryParseThreeModelScript(node.script)
      : null;
    const vtkModel = node?.type === 'vtk-model'
      ? tryParseVtkModelScript(node.script)
      : null;
    this.menubar.setItemBadge(
      'download-source',
      node
        ? node.type === 'geometry' || node.type === 'three-scene'
          ? 'JS'
          : node.type === 'reference'
            ? (reference?.format.toUpperCase() ?? 'CAD')
            : node.type === 'three-model'
              ? (threeModel ? threeModelFormatLabel(threeModel.format) : '3D')
              : node.type === 'vtk-model'
                ? (vtkModel ? vtkModelFormatLabel(vtkModel.format) : 'VTK')
                : 'JSON'
        : 'JS / JSON',
    );
    for (const format of EXPORT_FORMATS) {
      this.menubar.setItemEnabled(
        `export-${format}`,
        exportable && Boolean(node && node.bodyIds.length > 0),
      );
    }
    this.menubar.setItemEnabled(
      'import-pm-tree',
      this.ready &&
        !this.pmEvaluation &&
        !this.pmTreeImportBusy &&
        !this.loaderImportBusy &&
        !this.isMutationBlocked() &&
        !this.editor.isOpen,
    );
    this.menubar.setItemEnabled(
      'export-pm-folder',
      this.ready && !this.pmTreeImportBusy && folderSelected,
    );
    this.menubar.setItemEnabled(
      'export-pm-all',
      this.ready && !this.pmTreeImportBusy,
    );
    this.menubar.setItemEnabled(
      'export-scene',
      this.ready &&
        !this.busy &&
        !this.pmEvaluation &&
        !this.pmTreeImportBusy &&
        !this.sceneImportBusy,
    );
    this.menubar.setItemEnabled(
      'import-scene',
      this.ready &&
        !this.pmEvaluation &&
        !this.pmTreeImportBusy &&
        !this.sceneImportBusy &&
        !this.loaderImportBusy &&
        !this.isMutationBlocked() &&
        !this.editor.isOpen,
    );
  }

  /** Open the hidden file picker used by "Upload source…". */
  private pickSourceFile(): void {
    if (!this.ready) {
      this.showToast(t('toast.notReady'));
      return;
    }
    if (this.isMutationBlocked() || this.editor.isOpen) return;
    this.uploadInput.value = '';
    this.uploadInput.click();
  }

  private onUploadSourceChange = (event: Event): void => {
    const input = event.target as HTMLInputElement;
    const files = input.files ? Array.from(input.files) : [];
    input.value = '';
    if (files.length > 0) {
      this.archiveFilebrowserUploads(files);
      void this.uploadSourceFiles(files);
    }
  };

  /**
   * Open the hidden CAD-file picker. With a reference node it replaces that
   * node's file; without one it creates new reference node(s).
   */
  private pickReferenceFile(replaceNode: ReferenceNode | null = null): void {
    if (!this.ready) {
      this.showToast(t('toast.notReady'));
      return;
    }
    if (this.isMutationBlocked() || this.editor.isOpen) return;
    this.pendingReferenceNodeId = replaceNode?.id ?? null;
    this.uploadReferenceInput.multiple = replaceNode === null;
    this.uploadReferenceInput.accept = REFERENCE_FILE_ACCEPT;
    this.uploadReferenceInput.value = '';
    this.uploadReferenceInput.click();
  }

  private onReferenceFileChange = (event: Event): void => {
    const input = event.target as HTMLInputElement;
    const files = input.files ? Array.from(input.files) : [];
    const replaceId = this.pendingReferenceNodeId;
    this.pendingReferenceNodeId = null;
    input.value = '';
    if (files.length === 0) return;
    this.archiveFilebrowserUploads(files);
    if (replaceId) {
      const node = this.tree.getScriptNode(replaceId);
      if (node?.type === 'reference') {
        void this.replaceReferenceNode(node, files[0]);
      }
      return;
    }
    void this.uploadReferenceFiles(files);
  };

  private async uploadReferenceFiles(files: File[]): Promise<void> {
    if (files.length <= 1) {
      const file = files[0];
      if (file) await this.uploadReferenceFile(file);
      return;
    }
    let success = 0;
    let failed = 0;
    for (const file of files) {
      if (await this.uploadReferenceFile(file, false)) success += 1;
      else failed += 1;
    }
    this.logPanel.info(
      'reference',
      `Reference-model batch finished: ${success} succeeded, ${failed} failed`,
    );
    this.showToast(
      t('toast.uploadBatch', { success, failed }),
      failed > 0 ? 'error' : 'info',
    );
  }

  /**
   * Read an uploaded CAD file and create a reference node. The file stays in
   * the browser: its bytes are base64-encoded into the node script, and the
   * normal `commitScriptNode` path decodes it through the OCCT kernel.
   */
  private async uploadReferenceFile(
    file: File,
    reportError = true,
  ): Promise<boolean> {
    if (!this.ready || this.isMutationBlocked() || this.editor.isOpen) return false;
    const format = referenceFormatForFile(file.name);
    if (!format) {
      this.logPanel.warn(
        'reference',
        `Reference upload of "${file.name}" skipped: unsupported file type`,
      );
      if (reportError) this.showToast(t('toast.referenceUnsupported'), 'error');
      return false;
    }
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const source = buildReferenceScript(file.name, format, bytes);
      const name = referenceFileStem(file.name) || t('tree.reference');
      await this.commitScriptNode(
        null,
        'reference',
        name,
        source,
        this.tree.creationParent(this.selectedNodeId),
      );
      return true;
    } catch (error) {
      const message = this.client.describeError(error);
      this.logPanel.fail('reference', error, `Reference upload of "${file.name}" failed`);
      if (reportError) this.showToast(t('toast.uploadFailed', { message }), 'error');
      return false;
    }
  }

  // ---------- ThreeScene reference node upload ----------

  /** Open the hidden picker used by "Upload ThreeScene reference node…". */
  private pickThreeSceneFile(): void {
    if (!this.ready) {
      this.showToast(t('toast.notReady'));
      return;
    }
    if (this.isMutationBlocked() || this.editor.isOpen) return;
    this.uploadThreeSceneInput.value = '';
    this.uploadThreeSceneInput.click();
  }

  private onThreeSceneFileChange = (event: Event): void => {
    const input = event.target as HTMLInputElement;
    const files = input.files ? Array.from(input.files) : [];
    input.value = '';
    if (files.length === 0) return;
    this.archiveFilebrowserUploads(files);
    void this.uploadThreeSceneFiles(files);
  };

  private async uploadThreeSceneFiles(files: File[]): Promise<void> {
    if (files.length <= 1) {
      const file = files[0];
      if (file) await this.uploadThreeSceneFile(file);
      return;
    }
    let success = 0;
    let failed = 0;
    for (const file of files) {
      if (await this.uploadThreeSceneFile(file, false)) success += 1;
      else failed += 1;
    }
    this.logPanel.info(
      'import',
      `ThreeScene batch import finished: ${success} succeeded, ${failed} failed`,
    );
    this.showToast(
      t('toast.uploadBatch', { success, failed }),
      failed > 0 ? 'error' : 'info',
    );
  }

  /**
   * Upload a JavaScript file containing `createScene()` as a new ThreeScene
   * reference node. The script is stored verbatim and rendered by a migrated
   * THREE.Group; validation and history use the normal node commit path.
   */
  private async uploadThreeSceneFile(
    file: File,
    reportError = true,
  ): Promise<boolean> {
    if (!this.ready || this.isMutationBlocked() || this.editor.isOpen) return false;
    const extension = file.name.toLowerCase().match(/\.([^.]+)$/)?.[1] ?? '';
    if (extension !== 'js') {
      this.logPanel.warn(
        'import',
        `ThreeScene upload of "${file.name}" skipped: only .js files are supported`,
      );
      if (reportError) this.showToast(t('toast.threeSceneUnsupported'), 'error');
      return false;
    }
    const name =
      file.name.replace(/\.[^.]+$/, '').trim() || t('tree.threeScene');
    try {
      const source = await file.text();
      await this.commitScriptNode(
        null,
        'three-scene',
        name,
        source,
        this.tree.creationParent(this.selectedNodeId),
        undefined,
        { threeScale: 1, threeUpAxis: 'y' },
      );
      return true;
    } catch (error) {
      this.logPanel.fail(
        'import',
        error,
        `ThreeScene upload of "${file.name}" failed`,
      );
      if (reportError) {
        this.showToast(
          t('toast.uploadFailed', { message: this.client.describeError(error) }),
          'error',
        );
      }
      return false;
    }
  }

  // ---------- Three.js reference model file upload ----------

  /**
   * Open the hidden picker used by "Upload reference file…". With an existing
   * node the selected model replaces that node in place.
   */
  private pickThreeModelFile(replaceNode: ThreeModelNode | null = null): void {
    if (!this.ready) {
      this.showToast(t('toast.notReady'));
      return;
    }
    if (this.isMutationBlocked() || this.editor.isOpen) return;
    this.pendingThreeModelNodeId = replaceNode?.id ?? null;
    this.uploadThreeModelInput.multiple = replaceNode === null;
    this.uploadThreeModelInput.accept = THREE_MODEL_FILE_ACCEPT;
    this.uploadThreeModelInput.value = '';
    this.uploadThreeModelInput.click();
  }

  private onThreeModelFileChange = (event: Event): void => {
    const input = event.target as HTMLInputElement;
    const files = input.files ? Array.from(input.files) : [];
    const replaceId = this.pendingThreeModelNodeId;
    this.pendingThreeModelNodeId = null;
    input.value = '';
    if (files.length === 0) return;
    this.archiveFilebrowserUploads(files);
    if (replaceId) {
      const node = this.tree.getScriptNode(replaceId);
      if (node?.type === 'three-model') {
        void this.replaceThreeModelNode(node, files[0]);
      }
      return;
    }
    void this.uploadThreeModelFiles(files);
  };

  private async uploadThreeModelFiles(files: File[]): Promise<void> {
    if (files.length <= 1) {
      const file = files[0];
      if (file) await this.uploadThreeModelFile(file);
      return;
    }
    let success = 0;
    let failed = 0;
    for (const file of files) {
      if (await this.uploadThreeModelFile(file, false)) success += 1;
      else failed += 1;
    }
    this.logPanel.info(
      'import',
      `Reference file batch import finished: ${success} succeeded, ${failed} failed`,
    );
    this.showToast(
      t('toast.uploadBatch', { success, failed }),
      failed > 0 ? 'error' : 'info',
    );
  }

  /**
   * Import a model file through the three.js loader ecosystem as a new
   * `three-model` reference node. The file stays in the browser as base64 in
   * the node script and is rendered by a display-only THREE.Group.
   */
  private async uploadThreeModelFile(
    file: File,
    reportError = true,
  ): Promise<boolean> {
    if (!this.ready || this.isMutationBlocked() || this.editor.isOpen) return false;
    const format = threeModelFormatForFile(file.name);
    if (!format) {
      this.logPanel.warn(
        'import',
        `Reference file upload of "${file.name}" skipped: unsupported model type`,
      );
      if (reportError) this.showToast(t('toast.threeModelUnsupported'), 'error');
      return false;
    }
    const name =
      file.name.replace(/\.[^.]+$/, '').trim() || t('tree.threeModel');
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const source = buildThreeModelScript(file.name, format, bytes);
      await this.commitScriptNode(
        null,
        'three-model',
        name,
        source,
        this.tree.creationParent(this.selectedNodeId),
      );
      return true;
    } catch (error) {
      this.logPanel.fail(
        'import',
        error,
        `Reference file upload of "${file.name}" failed`,
      );
      if (reportError) {
        this.showToast(
          t('toast.uploadFailed', { message: this.client.describeError(error) }),
          'error',
        );
      }
      return false;
    }
  }

  /** Replace an existing three-model node's file while keeping its position. */
  private async replaceThreeModelNode(
    node: ThreeModelNode,
    file: File,
  ): Promise<void> {
    if (this.isMutationBlocked() || this.editor.isOpen) return;
    const format = threeModelFormatForFile(file.name);
    if (!format) {
      this.showToast(t('toast.threeModelUnsupported'), 'error');
      return;
    }
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const source = buildThreeModelScript(file.name, format, bytes);
      const name = file.name.replace(/\.[^.]+$/, '').trim() || node.name;
      await this.commitScriptNode(node, 'three-model', name, source, node.parentId);
    } catch (error) {
      this.logPanel.fail(
        'import',
        error,
        `Replacing the file of reference model node "${node.name}" failed`,
      );
      this.showToast(
        t('toast.uploadFailed', { message: this.client.describeError(error) }),
        'error',
      );
    }
  }

  // ---------- VTK reference model file upload ----------

  private pickVtkModelFile(replaceNode: VtkModelNode | null = null): void {
    if (!this.ready) {
      this.showToast(t('toast.notReady'));
      return;
    }
    if (this.isMutationBlocked() || this.editor.isOpen) return;
    this.pendingVtkModelNodeId = replaceNode?.id ?? null;
    this.uploadVtkModelInput.multiple = replaceNode === null;
    this.uploadVtkModelInput.accept = VTK_MODEL_FILE_ACCEPT;
    this.uploadVtkModelInput.value = '';
    this.uploadVtkModelInput.click();
  }

  private onVtkModelFileChange = (event: Event): void => {
    const input = event.target as HTMLInputElement;
    const files = input.files ? Array.from(input.files) : [];
    const replaceId = this.pendingVtkModelNodeId;
    this.pendingVtkModelNodeId = null;
    input.value = '';
    if (files.length === 0) return;
    this.archiveFilebrowserUploads(files);
    if (replaceId) {
      const node = this.tree.getScriptNode(replaceId);
      if (node?.type === 'vtk-model') {
        void this.replaceVtkModelNode(node, files[0]);
      }
      return;
    }
    void this.uploadVtkModelFiles(files);
  };

  /** Find external dataset references in a VTM multiblock XML document. */
  private vtmFileReferences(text: string): string[] {
    try {
      const document = new DOMParser().parseFromString(text, 'application/xml');
      if (document.querySelector('parsererror')) return [];
      const references: string[] = [];
      for (const element of Array.from(document.querySelectorAll('DataSet'))) {
        const value = (
          element.getAttribute('file') ||
          element.getAttribute('File') ||
          ''
        ).trim();
        if (value) references.push(value);
      }
      return references;
    } catch {
      return [];
    }
  }

  /**
   * Import one or more VTK files. A `.vtm` multiblock node bundles any
   * companion datasets selected in the same picker (matched by referenced file
   * name, recursively) as base64 resources inside its script.
   */
  private async uploadVtkModelFiles(files: File[]): Promise<void> {
    const entries = await Promise.all(
      files.map(async (file) => {
        const format = vtkModelFormatForFile(file.name);
        let bytes = new Uint8Array();
        if (format) {
          try {
            bytes = new Uint8Array(await file.arrayBuffer());
          } catch {
            bytes = new Uint8Array();
          }
        }
        return { file, format, bytes, used: false };
      }),
    );
    const decoder = new TextDecoder('utf-8');
    const findCompanion = (reference: string) => {
      const normalized = reference
        .replace(/\\/g, '/')
        .replace(/^\.\//, '')
        .toLowerCase();
      const base = normalized.split('/').pop() ?? normalized;
      return entries.find(
        (entry) =>
          !entry.used &&
          (entry.file.name.toLowerCase() === base ||
            entry.file.name.toLowerCase() === normalized),
      );
    };
    const jobs: Array<{
      file: File;
      format: VtkModelFormat | null;
      bytes: Uint8Array;
      resources?: Array<{
        path: string;
        format: VtkModelFormat;
        bytes: Uint8Array;
      }>;
    }> = [];
    // Claim VTM companion datasets before standalone files are uploaded, so
    // selection order in the file picker does not matter.
    for (const entry of entries) {
      if (entry.format !== 'vtm' || entry.used) continue;
      entry.used = true;
      const resources: Array<{
        path: string;
        format: VtkModelFormat;
        bytes: Uint8Array;
      }> = [];
      const queue: string[] = [decoder.decode(entry.bytes)];
      const seenReferences = new Set<string>();
      while (queue.length > 0) {
        const text = queue.shift() ?? '';
        for (const reference of this.vtmFileReferences(text)) {
          const key = reference.toLowerCase();
          if (seenReferences.has(key)) continue;
          seenReferences.add(key);
          const companion = findCompanion(reference);
          if (!companion?.format) continue;
          companion.used = true;
          resources.push({
            path: companion.file.name,
            format: companion.format,
            bytes: companion.bytes,
          });
          if (companion.format === 'vtm') {
            queue.push(decoder.decode(companion.bytes));
          }
        }
      }
      jobs.push({
        file: entry.file,
        format: entry.format,
        bytes: entry.bytes,
        resources,
      });
    }
    for (const entry of entries) {
      if (entry.used) continue;
      entry.used = true;
      jobs.push({
        file: entry.file,
        format: entry.format,
        bytes: entry.bytes,
      });
    }
    let success = 0;
    let failed = 0;
    for (const job of jobs) {
      const ok = job.format
        ? await this.uploadVtkModelFile(job.file, files.length === 1, {
            bytes: job.bytes,
            format: job.format,
            resources: job.resources,
          })
        : await this.uploadVtkModelFile(job.file, files.length === 1);
      if (ok) success += 1;
      else failed += 1;
    }
    if (files.length > 1) {
      this.logPanel.info(
        'import',
        `VTK reference model batch finished: ${success} succeeded, ${failed} failed`,
      );
      this.showToast(
        t('toast.uploadBatch', { success, failed }),
        failed > 0 ? 'error' : 'info',
      );
    }
  }

  private async uploadVtkModelFile(
    file: File,
    reportError = true,
    preloaded?: {
      bytes: Uint8Array;
      format: VtkModelFormat;
      resources?: ReadonlyArray<{
        path: string;
        format: VtkModelFormat;
        bytes: Uint8Array;
      }>;
    },
  ): Promise<boolean> {
    if (!this.ready || this.isMutationBlocked() || this.editor.isOpen) return false;
    const format = preloaded?.format ?? vtkModelFormatForFile(file.name);
    if (!format) {
      this.logPanel.warn(
        'import',
        `VTK reference upload of "${file.name}" skipped: unsupported VTK type`,
      );
      if (reportError) this.showToast(t('toast.vtkModelUnsupported'), 'error');
      return false;
    }
    const name = file.name.replace(/\.[^.]+$/, '').trim() || t('tree.vtkModel');
    try {
      const bytes = preloaded?.bytes ?? new Uint8Array(await file.arrayBuffer());
      const source = buildVtkModelScript(file.name, format, bytes, {
        resources: preloaded?.resources,
      });
      await this.commitScriptNode(
        null,
        'vtk-model',
        name,
        source,
        this.tree.creationParent(this.selectedNodeId),
      );
      return true;
    } catch (error) {
      this.logPanel.fail(
        'import',
        error,
        `VTK reference upload of "${file.name}" failed`,
      );
      if (reportError) {
        this.showToast(
          t('toast.uploadFailed', { message: this.client.describeError(error) }),
          'error',
        );
      }
      return false;
    }
  }

  private async replaceVtkModelNode(
    node: VtkModelNode,
    file: File,
  ): Promise<void> {
    if (this.isMutationBlocked() || this.editor.isOpen) return;
    const format = vtkModelFormatForFile(file.name);
    if (!format) {
      this.showToast(t('toast.vtkModelUnsupported'), 'error');
      return;
    }
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const source = buildVtkModelScript(file.name, format, bytes);
      const name = file.name.replace(/\.[^.]+$/, '').trim() || node.name;
      await this.commitScriptNode(node, 'vtk-model', name, source, node.parentId);
    } catch (error) {
      this.logPanel.fail(
        'import',
        error,
        `Replacing the file of VTK reference model node "${node.name}" failed`,
      );
      this.showToast(
        t('toast.uploadFailed', { message: this.client.describeError(error) }),
        'error',
      );
    }
  }

  /** Replace an existing reference node's file while keeping its tree position. */
  private async replaceReferenceNode(node: ReferenceNode, file: File): Promise<void> {
    if (this.isMutationBlocked() || this.editor.isOpen) return;
    const format = referenceFormatForFile(file.name);
    if (!format) {
      this.showToast(t('toast.referenceUnsupported'), 'error');
      return;
    }
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const source = buildReferenceScript(file.name, format, bytes);
      const name = referenceFileStem(file.name) || node.name;
      await this.commitScriptNode(node, 'reference', name, source, node.parentId);
    } catch (error) {
      const message = this.client.describeError(error);
      this.logPanel.fail(
        'reference',
        error,
        `Replacing the file of reference node "${node.name}" failed`,
      );
      this.showToast(t('toast.uploadFailed', { message }), 'error');
    }
  }

  // ---------- PM tree import / export ----------

  private pickPmTreeFile(): void {
    if (!this.ready) {
      this.showToast(t('toast.notReady'));
      return;
    }
    if (
      this.pmTreeImportBusy ||
      this.isMutationBlocked() ||
      this.editor.isOpen ||
      this.confirmDialog.isOpen
    ) {
      this.showToast(t('toast.quickAddBusy'), 'error');
      return;
    }
    this.pmTreeInput.value = '';
    this.pmTreeInput.click();
  }

  private onPmTreeImportChange = (event: Event): void => {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0] ?? null;
    input.value = '';
    if (file) void this.importPmTreeArchive(file);
  };

  /** Normalise/validate PM scripts before any tree node is created. */
  private prepareImportedPmTree(node: PmTreeImportNode): PmTreeImportNode {
    if (node.kind === 'folder') {
      return {
        ...node,
        children: node.children.map((child) => this.prepareImportedPmTree(child)),
      };
    }
    if (typeof node.script !== 'string') {
      throw new PmTreeError('pm', `PM node "${node.name}" has no script file`);
    }
    const normalized = normalizePmScriptSource(node.script);
    if (!normalized.document) {
      throw new PmTreeError('pm', `PM node "${node.name}" is not a valid JSON document`);
    }
    // Validate the FeatureCollection contract before touching the live tree.
    parsePmFeatureTree(normalized.source, `import:${node.path}`, node.name);
    return { ...node, script: normalized.source, children: [] };
  }

  private async importPmTreeArchive(file: File): Promise<void> {
    if (!this.ready) {
      this.showToast(t('toast.notReady'));
      return;
    }
    if (
      this.pmTreeImportBusy ||
      this.isMutationBlocked() ||
      this.editor.isOpen ||
      this.confirmDialog.isOpen
    ) {
      this.showToast(t('toast.quickAddBusy'), 'error');
      return;
    }
    this.pmTreeImportBusy = true;
    this.updateFileMenu();
    this.showToast(t('toast.pmTreeImporting', { file: file.name }));
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const decoded = decodePmTreeArchive(bytes, file.name);
      const root = this.prepareImportedPmTree(decoded.root);
      if (!this.ready || this.isMutationBlocked() || this.editor.isOpen) {
        throw new Error(t('toast.quickAddBusy'));
      }

      const before = this.captureSnapshot();
      const rootFolder = this.tree.createFolder(root.name || decoded.rootName, null);
      rootFolder.expanded = true;
      const pmIds: string[] = [];
      let folderCount = 1;
      let pmCount = 0;
      const visit = (node: PmTreeImportNode, parentId: string): void => {
        if (node.kind === 'folder') {
          const folder = this.tree.createFolder(node.name, parentId);
          folder.expanded = true;
          folderCount += 1;
          for (const child of node.children) visit(child, folder.id);
          return;
        }
        const script = node.script ?? '';
        const pm = this.tree.createPm(
          node.name,
          parentId,
          script,
          [],
          undefined,
          resolvePmServiceForScript(script)?.url ?? null,
        );
        pmIds.push(pm.id);
        pmCount += 1;
      };
      for (const child of root.children) visit(child, rootFolder.id);

      this.tree.expandAncestors(rootFolder.id);
      this.applyNodeSelection([rootFolder.id]);
      this.clearSubSelections();
      this.syncScene(false);
      this.renderPanels();
      this.updateEmptyState();
      this.commitHistory(before);
      this.logPanel.info(
        'import',
        `Imported PM tree "${rootFolder.name}" from ${file.name}: ${folderCount} folder(s), ${pmCount} PM node(s)`,
      );
      this.showToast(
        t('toast.pmTreeImported', {
          folders: folderCount,
          pmNodes: pmCount,
        }),
      );
      if (pmIds.length > 0) void this.rebuildPmBodies(pmIds, 'import');
    } catch (error) {
      const message = this.client.describeError(error);
      this.logPanel.fail('import', error, `PM tree import of "${file.name}" failed`);
      this.showToast(t('toast.pmTreeImportFailed', { message }), 'error');
    } finally {
      this.pmTreeImportBusy = false;
      this.updateFileMenu();
    }
  }

  /** Build the PM-only export shape; folders are retained, other nodes ignored. */
  private pmTreeExportNode(node: TreeNode): PmTreeExportNode | null {
    if (node.type === 'folder') {
      return {
        kind: 'folder',
        name: node.name,
        children: this.tree
          .children(node.id)
          .map((child) => this.pmTreeExportNode(child))
          .filter((child): child is PmTreeExportNode => child !== null),
      };
    }
    if (node.type !== 'pm') return null;
    return {
      kind: 'pm',
      name: node.name,
      script: node.script,
      children: [],
    };
  }

  private exportSelectedPmTreeFolder(): void {
    const selected = this.selectedNodeIds.length === 1
      ? this.tree.get(this.selectedNodeId)
      : null;
    if (!selected || selected.type !== 'folder') {
      this.showToast(t('toast.pmTreeSelectFolder'), 'error');
      return;
    }
    const root = this.pmTreeExportNode(selected);
    if (root) this.writePmTreeArchive(root);
  }

  private exportAllPmTree(): void {
    const root: PmTreeExportNode = {
      kind: 'folder',
      name: 'root',
      children: this.tree
        .roots()
        .map((node) => this.pmTreeExportNode(node))
        .filter((node): node is PmTreeExportNode => node !== null),
    };
    this.writePmTreeArchive(root);
  }

  private writePmTreeArchive(root: PmTreeExportNode): void {
    if (this.pmTreeImportBusy) {
      this.showToast(t('toast.quickAddBusy'), 'error');
      return;
    }
    try {
      const result = encodePmTreeZip(root);
      this.downloadBlob(result.archive, result.fileName, 'application/zip');
      this.logPanel.info(
        'export',
        `Exported PM tree "${root.name}" as ${result.fileName} (${result.files.length} files)`,
      );
      this.showToast(t('toast.pmTreeExported', { file: result.fileName }));
    } catch (error) {
      const message = this.client.describeError(error);
      this.logPanel.fail('export', error, `PM tree export of "${root.name}" failed`);
      this.showToast(t('toast.pmTreeExportFailed', { message }), 'error');
    }
  }

  // ---------- scene archive export / import ----------

  /** Export the complete geometry-tree structure as a downloadable ZIP. */
  private exportSceneArchive(): void {
    if (!this.ready) {
      this.showToast(t('toast.notReady'));
      return;
    }
    if (
      this.busy ||
      this.pmEvaluation ||
      this.pmTreeImportBusy ||
      this.sceneImportBusy
    ) {
      this.showToast(t('toast.quickAddBusy'), 'error');
      return;
    }
    try {
      const result = encodeScenePackage(this.tree.snapshot(), {
        folderCounter: this.folderCounter,
        selectedNodeIds: [...this.selectedNodeIds],
      });
      this.downloadBlob(result.archive, result.fileName, 'application/zip');
      this.logPanel.info(
        'export',
        `Exported scene as ${result.fileName} (${result.counts.totalNodes} node(s), ` +
          `${result.counts.folderCount} folder(s), ${result.archive.length} bytes)`,
      );
      this.showToast(
        t('toast.sceneExported', {
          file: result.fileName,
          nodes: result.counts.totalNodes,
        }),
      );
    } catch (error) {
      const message = this.client.describeError(error);
      this.logPanel.fail('export', error, 'Scene export failed');
      this.showToast(t('toast.sceneExportFailed', { message }), 'error');
    }
  }

  private pickSceneFile(): void {
    if (!this.ready) {
      this.showToast(t('toast.notReady'));
      return;
    }
    if (
      this.sceneImportBusy ||
      this.isMutationBlocked() ||
      this.editor.isOpen ||
      this.confirmDialog.isOpen
    ) {
      this.showToast(t('toast.quickAddBusy'), 'error');
      return;
    }
    this.uploadSceneInput.value = '';
    this.uploadSceneInput.click();
  }

  private onSceneFileChange = (event: Event): void => {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0] ?? null;
    input.value = '';
    if (file) void this.importSceneArchive(file);
  };

  /**
   * Replace the current geometry tree with a scene ZIP. The archive is fully
   * parsed/validated before touching the live tree; geometry/reference/sketch
   * bodies are rebuilt synchronously, ThreeScene/model references are rebuilt
   * by syncScene(), and PM nodes rebuild in the background. The whole load is
   * one undoable history entry.
   */
  private async importSceneArchive(file: File): Promise<void> {
    if (!this.ready) {
      this.showToast(t('toast.notReady'));
      return;
    }
    if (
      this.sceneImportBusy ||
      this.isMutationBlocked() ||
      this.editor.isOpen ||
      this.confirmDialog.isOpen
    ) {
      this.showToast(t('toast.quickAddBusy'), 'error');
      return;
    }
    this.sceneImportBusy = true;
    this.updateFileMenu();
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const decoded = decodeScenePackage(bytes, file.name);
      if (!this.ready || this.isMutationBlocked() || this.editor.isOpen) {
        throw new Error(t('toast.quickAddBusy'));
      }
      this.busy = true;
      this.updateHistoryUI();
      this.flushAppearanceSession();
      const before = this.captureSnapshot();
      const previousBodyIds = [...this.bodies.keys()];
      if (previousBodyIds.length > 0) {
        this.viewer.setBodyClipping(previousBodyIds, null);
      }
      for (const id of [...this.viewer.getReferenceScenes().keys()]) {
        this.viewer.setReferenceSceneClipping(id, null);
      }
      this.nodeClipPlanes.clear();
      this.pendingThreeModelLoads.clear();
      this.pmRawResults.clear();
      this.pmResultItems = [];
      this.selectedPmResultIds = [];
      this.pmResultAnchorId = null;
      this.picks = [];
      this.selectedPickId = null;
      this.selectedPickIds = [];
      this.selectedPickCategory = null;
      this.selectedPrimitiveId = null;
      this.selectedPrimitiveIds = [];
      this.hover = null;
      this.restorePmNodeIds = [];
      this.viewer.clearSelection();
      this.viewer.clearHoverVisual();

      this.tree.restore(storedTreeToSnapshot(decoded.state));
      this.folderCounter = decoded.state.folderCounter;
      this.client.restoreBodies({ bodies: new Map() });

      const pmIds: string[] = [];
      let scriptNodeCount = 0;
      let rebuiltBodies = 0;
      let failed = 0;
      const visit = async (nodes: TreeNode[]): Promise<void> => {
        for (const node of nodes) {
          if (node.type === 'folder') {
            await visit(this.tree.children(node.id));
            continue;
          }
          scriptNodeCount += 1;
          if (node.type === 'pm') {
            pmIds.push(node.id);
            continue;
          }
          if (
            node.type === 'three-scene' ||
            node.type === 'three-model' ||
            node.type === 'vtk-model'
          ) {
            // syncScene() builds/loads reference groups from the restored tree.
            continue;
          }
          try {
            const evaluated = await this.evaluateNodeScript(
              node.type,
              node.script,
              undefined,
              undefined,
              node.name,
              null,
            );
            const bodyIds = await this.registerEvaluatedBodies(node.type, evaluated);
            node.bodyIds = bodyIds;
            node.primitiveVisible = Object.fromEntries(
              bodyIds.map((bodyId) => [bodyId, true]),
            );
            rebuiltBodies += bodyIds.length;
          } catch (error) {
            failed += 1;
            const detail = this.client.describeError(error);
            this.logPanel.warn(
              'import',
              `Scene node "${node.name}" (${node.type}) could not rebuild its bodies: ${detail}`,
            );
          }
        }
      };
      await visit(this.tree.roots());

      const restoredSelection = decoded.state.selectedNodeIds.filter((id) =>
        Boolean(this.tree.get(id)),
      );
      this.applyNodeSelection(restoredSelection);
      this.clearSubSelections();
      this.syncScene(false);
      this.renderPanels();
      this.updateEmptyState();
      this.commitHistory(before);
      this.updateFileMenu();
      this.logPanel.info(
        'import',
        `Loaded scene "${file.name}": ${decoded.counts.folderCount} folder(s), ` +
          `${scriptNodeCount} script/reference node(s), ${rebuiltBodies} body/ies rebuilt` +
          `${pmIds.length ? `, ${pmIds.length} PM node(s) queued` : ''}` +
          `${failed ? `, ${failed} node(s) kept without bodies` : ''}`,
      );
      this.showToast(
        t('toast.sceneLoaded', {
          file: file.name,
          nodes: decoded.counts.totalNodes,
        }),
      );
      if (pmIds.length > 0) void this.rebuildPmBodies(pmIds, 'import');
      requestAnimationFrame(() => this.viewer.fit(true));
    } catch (error) {
      const message = this.client.describeError(error);
      this.logPanel.fail('import', error, `Scene archive load of "${file.name}" failed`);
      this.showToast(t('toast.sceneImportFailed', { message }), 'error');
    } finally {
      this.sceneImportBusy = false;
      this.busy = false;
      this.updateHistoryUI();
      this.updateFileMenu();
    }
  }

  /**
   * Import one or more source files. A single file keeps the original
   * per-file toast. A multi-file batch of PM JSON scripts can use one
   * `/evaluate` request when the setting is on; mixed JS/JSON uploads keep
   * the sequential path so geometry scripts and PM nodes retain their order.
   */
  private async uploadSourceFiles(files: File[]): Promise<void> {
    if (files.length <= 1) {
      const file = files[0];
      if (file) await this.uploadSourceFile(file);
      return;
    }
    const allPmJson = files.every(
      (file) => file.name.toLowerCase().match(/\.([^.]+)$/)?.[1] === 'json',
    );
    if (allPmJson && getPmBatchEvaluate()) {
      await this.uploadPmSourceFilesBatch(files);
      return;
    }
    let success = 0;
    let failed = 0;
    for (const file of files) {
      if (await this.uploadSourceFile(file, false)) success += 1;
      else failed += 1;
    }
    this.logPanel.info(
      'import',
      `Batch import finished: ${success} succeeded, ${failed} failed`,
    );
    this.showToast(
      t('toast.uploadBatch', { success, failed }),
      failed > 0 ? 'error' : 'info',
    );
  }

  /**
   * Evaluate all PM JSON scripts in one request, then create the nodes in the
   * original file order. Each node still gets its own history entry and
   * error isolation; only the network/evaluation call is shared.
   */
  private async uploadPmSourceFilesBatch(files: File[]): Promise<void> {
    if (!this.ready || this.isMutationBlocked() || this.editor.isOpen) return;
    const parentId = this.tree.creationParent(this.selectedNodeId);
    const prepared: Array<{
      file: File;
      name: string;
      source: string;
      serviceUrl: string | null;
    }> = [];
    try {
      for (const file of files) {
        const raw = await file.text();
        const normalized = normalizePmScriptSource(raw);
        if (normalized.converted) {
          this.logPanel.info(
            'import',
            `Converted lite PM JSON "${file.name}" into a FeatureCollection`,
          );
        }
        prepared.push({
          file,
          name: file.name.replace(/\.[^.]+$/, '').trim() || t('tree.pm'),
          source: normalized.source,
          serviceUrl: resolvePmServiceForScript(normalized.source)?.url ?? null,
        });
      }
    } catch (error) {
      const message = this.client.describeError(error);
      this.logPanel.fail('import', error, 'Batch PM source read failed');
      this.showToast(t('toast.uploadFailed', { message }), 'error');
      return;
    }

    const results: PmBatchResult[] = new Array(prepared.length);
    this.busy = true;
    this.updateHistoryUI();
    try {
      const groups = new Map<string, number[]>();
      prepared.forEach((item, index) => {
        const key = item.serviceUrl ?? '';
        const list = groups.get(key) ?? [];
        list.push(index);
        groups.set(key, list);
      });
      let firstError: unknown = null;
      for (const [serviceUrl, indexes] of groups) {
        if (!serviceUrl) {
          for (const index of indexes) {
            results[index] = {
              ok: false,
              error: new PmClientError(
                'service',
                'No PM service is configured for this file',
              ),
            };
          }
          continue;
        }
        try {
          const part = await runPmScripts(
            indexes.map((index) => prepared[index].source),
            { serviceUrl },
          );
          indexes.forEach((entryIndex, localIndex) => {
            const result = part[localIndex];
            if (result) results[entryIndex] = result;
          });
        } catch (error) {
          firstError ??= error;
          const detail = this.pmErrorMessage(
            error,
            getPmServiceEndpoint(serviceUrl, '/api/v1/pm/evaluate'),
          );
          for (const index of indexes) {
            results[index] = {
              ok: false,
              error:
                error instanceof PmClientError
                  ? error
                  : new PmClientError('network', detail),
            };
          }
        }
      }
      if (results.every((result) => result?.ok === false) && firstError) {
        this.logPanel.fail(
          'import',
          firstError,
          `Batch PM evaluation failed for ${prepared.length} file(s)`,
        );
        this.showToast(
          t('toast.uploadBatch', { success: 0, failed: prepared.length }),
          'error',
        );
        return;
      }
    } finally {
      this.busy = false;
      this.updateHistoryUI();
    }

    let success = 0;
    let failed = 0;
    for (let index = 0; index < prepared.length; index += 1) {
      const item = prepared[index];
      const result = results[index];
      if (!result?.ok) {
        failed += 1;
        this.logPanel.fail(
          'import',
          result?.error ?? new Error('No batch result'),
          `Import of "${item.file.name}" failed`,
        );
        continue;
      }
      try {
        await this.commitScriptNode(
          null,
          'pm',
          item.name,
          item.source,
          parentId,
          {
            primitives: [],
            pmPrimitives: result.result.primitives,
            rawPmPrimitives: result.result.rawPrimitives,
            pmResult: result.result,
          },
          { pmServiceUrl: item.serviceUrl },
        );
        success += 1;
      } catch (error) {
        failed += 1;
        this.logPanel.fail(
          'import',
          error,
          `Import of "${item.file.name}" failed`,
        );
      }
    }
    this.logPanel.info(
      'import',
      `Batch import finished: ${success} succeeded, ${failed} failed`,
    );
    this.showToast(
      t('toast.uploadBatch', { success, failed }),
      failed > 0 ? 'error' : 'info',
    );
  }

  /**
   * Build a node directly from an uploaded source file. `.js` files become
   * geometry nodes and `.json` files become PM nodes; the existing
   * `commitScriptNode` path keeps validation, undo/redo and error handling.
   * Returns whether the file produced a node.
   */
  private async uploadSourceFile(file: File, reportError = true): Promise<boolean> {
    if (!this.ready || this.isMutationBlocked() || this.editor.isOpen) return false;
    const extension = file.name.toLowerCase().match(/\.([^.]+)$/)?.[1] ?? '';
    if (extension !== 'js' && extension !== 'json') {
      this.logPanel.warn('import', `Import of "${file.name}" skipped: unsupported file type`);
      if (reportError) this.showToast(t('toast.uploadUnsupported'), 'error');
      return false;
    }
    const type: ScriptNode['type'] = extension === 'json' ? 'pm' : 'geometry';
    const name =
      file.name.replace(/\.[^.]+$/, '').trim() || t(type === 'pm' ? 'tree.pm' : 'tree.geometry');
    try {
      const raw = await file.text();
      let source = raw;
      if (type === 'pm') {
        const normalized = normalizePmScriptSource(raw);
        source = normalized.source;
        if (normalized.converted) {
          this.logPanel.info(
            'import',
            `Converted lite PM JSON "${file.name}" into a FeatureCollection`,
          );
        }
      }
      await this.commitScriptNode(
        null,
        type,
        name,
        source,
        this.tree.creationParent(this.selectedNodeId),
      );
      return true;
    } catch (error) {
      if (isPmCancelledError(error)) return false;
      const message = this.client.describeError(error);
      this.logPanel.fail('import', error, `Import of "${file.name}" failed`);
      if (reportError) this.showToast(t('toast.uploadFailed', { message }), 'error');
      return false;
    }
  }

  private downloadSource(): void {
    const node = this.tree.getScriptNode(this.selectedNodeId);
    if (!node) {
      this.showToast(t('toast.noExportNode'), 'error');
      return;
    }
    if (node.type === 'reference') {
      this.downloadReferenceModel(node);
      return;
    }
    if (node.type === 'three-model') {
      this.downloadThreeModel(node);
      return;
    }
    if (node.type === 'vtk-model') {
      this.downloadVtkModel(node);
      return;
    }
    const extension =
      node.type === 'geometry' || node.type === 'three-scene' ? 'js' : 'json';
    const file = `${safeFileName(node.name)}.${extension}`;
    this.downloadBlob(
      node.script,
      file,
      extension === 'json' ? 'application/json' : 'text/javascript',
    );
    this.logPanel.info('export', `Downloaded source of "${node.name}" as ${file}`);
    this.showToast(t('toast.sourceDownloaded', { file }));
  }

  /** Download a reference node's original uploaded CAD file. */
  private downloadReferenceModel(node: ReferenceNode): void {
    try {
      const reference = parseReferenceScript(node.script);
      const bytes = decodeReferenceData(reference);
      const file =
        reference.fileName.trim() ||
        `${safeFileName(node.name)}.${referenceFileExtension(reference.format)}`;
      this.downloadBlob(bytes, file, referenceMimeType(reference.format));
      this.logPanel.info(
        'export',
        `Downloaded reference model "${node.name}" as ${file} (${bytes.length} bytes)`,
      );
      this.showToast(t('toast.sourceDownloaded', { file }));
    } catch (error) {
      const message = this.client.describeError(error);
      this.logPanel.fail(
        'export',
        error,
        `Reference model download of "${node.name}" failed`,
      );
      this.showToast(t('toast.exportFailed', { message }), 'error');
    }
  }

  /** Download a Three.js reference model node's original uploaded file. */
  private downloadThreeModel(node: ThreeModelNode): void {
    try {
      const document = parseThreeModelScript(node.script);
      const bytes = decodeThreeModelData(document);
      const file =
        document.fileName.trim() ||
        `${safeFileName(node.name)}.${document.format}`;
      this.downloadBlob(bytes, file, 'application/octet-stream');
      this.logPanel.info(
        'export',
        `Downloaded reference model "${node.name}" as ${file} (${bytes.length} bytes)`,
      );
      this.showToast(t('toast.sourceDownloaded', { file }));
    } catch (error) {
      const message = this.client.describeError(error);
      this.logPanel.fail(
        'export',
        error,
        `Reference model download of "${node.name}" failed`,
      );
      this.showToast(t('toast.exportFailed', { message }), 'error');
    }
  }

  /** Download a VTK reference model node's original uploaded file. */
  private downloadVtkModel(node: VtkModelNode): void {
    try {
      const document = parseVtkModelScript(node.script);
      const bytes = decodeVtkModelData(document);
      const file =
        document.fileName.trim() ||
        `${safeFileName(node.name)}.${document.format}`;
      this.downloadBlob(bytes, file, 'application/xml');
      this.logPanel.info(
        'export',
        `Downloaded VTK reference model "${node.name}" as ${file} (${bytes.length} bytes)`,
      );
      this.showToast(t('toast.sourceDownloaded', { file }));
    } catch (error) {
      const message = this.client.describeError(error);
      this.logPanel.fail(
        'export',
        error,
        `VTK reference model download of "${node.name}" failed`,
      );
      this.showToast(t('toast.exportFailed', { message }), 'error');
    }
  }

  private exportSelectedNode(format: ExportFormat): void {
    const node = this.tree.getScriptNode(this.selectedNodeId);
    if (!node) {
      this.showToast(t('toast.noExportNode'), 'error');
      return;
    }
    if (node.bodyIds.length === 0) {
      this.showToast(t('toast.nothingToExport'), 'error');
      return;
    }
    const meta = EXPORT_META[format];
    try {
      const data = this.client.exportBodies(node.bodyIds, format);
      const file = `${safeFileName(node.name)}.${meta.extension}`;
      this.downloadBlob(data, file, meta.mime);
      this.logPanel.info(
        'export',
        `Exported "${node.name}" to ${file.toUpperCase()} (${data.length} bytes)`,
      );
      this.showToast(t('toast.exported', { file }));
    } catch (error) {
      const message = this.client.describeError(error);
      this.logPanel.fail('export', error, `${meta.badge} export of "${node.name}" failed`);
      this.showToast(t('toast.exportFailed', { message }), 'error');
    }
  }

  private downloadBlob(
    content: Uint8Array | string | Blob,
    fileName: string,
    type: string,
  ): void {
    const blob =
      content instanceof Blob
        ? content
        : new Blob(
            [
              typeof content === 'string'
                ? content
                : (content.slice().buffer as BlobPart),
            ],
            { type },
          );
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = fileName;
    anchor.rel = 'noopener';
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // ---------- snapshots ----------

  private snapshotStamp(): string {
    return new Date().toISOString().replace(/[:.]/g, '-');
  }

  /** Bodies owned by the selected tree nodes (folders include descendants). */
  private selectionSnapshotBodyIds(): string[] {
    const ids = new Set<string>();
    for (const id of this.topLevelNodeIds(this.selectedNodeIds)) {
      const node = this.tree.get(id);
      if (!node) continue;
      for (const scriptNode of this.tree.scriptNodes(node)) {
        for (const bodyId of scriptNode.bodyIds) ids.add(bodyId);
      }
    }
    return [...ids];
  }

  /** ThreeScene reference nodes owned by the selected tree nodes. */
  private selectionSnapshotReferenceIds(): string[] {
    const ids = new Set<string>();
    for (const id of this.topLevelNodeIds(this.selectedNodeIds)) {
      const node = this.tree.get(id);
      if (!node) continue;
      for (const scriptNode of this.tree.scriptNodes(node)) {
        if (
          (scriptNode.type === 'three-scene' ||
            scriptNode.type === 'three-model' ||
            scriptNode.type === 'vtk-model') &&
          this.viewer.getReferenceScene(scriptNode.id)
        ) {
          ids.add(scriptNode.id);
        }
      }
    }
    return [...ids];
  }

  /** Every currently visible OCCT body and ThreeScene reference node. */
  private visibleSceneSnapshotTargets(): {
    bodyIds: string[];
    referenceSceneIds: string[];
  } {
    const bodyIds: string[] = [];
    const referenceSceneIds: string[] = [];
    for (const node of this.allScriptNodes()) {
      if (
        node.type === 'three-scene' ||
        node.type === 'three-model' ||
        node.type === 'vtk-model'
      ) {
        if (
          this.tree.effectivelyVisible(node) &&
          this.viewer.getReferenceScene(node.id)
        ) {
          referenceSceneIds.push(node.id);
        }
        continue;
      }
      for (const bodyId of node.bodyIds) {
        if (this.tree.visiblePrimitive(node, bodyId) && this.bodies.has(bodyId)) {
          bodyIds.push(bodyId);
        }
      }
    }
    return { bodyIds, referenceSceneIds };
  }

  private updateSnapshotUI(): void {
    this.snapshotScreenButton.disabled = this.snapshotBusy;
    this.snapshotModelButton.disabled = this.snapshotBusy;
    this.snapshotScreenButton.setAttribute('aria-busy', String(this.snapshotBusy));
    this.snapshotModelButton.setAttribute('aria-busy', String(this.snapshotBusy));
  }

  private snapshotColors(): { background: string; label: string } {
    return this.theme.resolved === 'dark'
      ? { background: '#0e141d', label: '#c7d2e5' }
      : { background: '#f4f7fc', label: '#475569' };
  }

  /** Full application screenshot (toolbar, docks and viewport) as a PNG. */
  private async captureScreenSnapshot(): Promise<void> {
    if (this.snapshotBusy) return;
    this.snapshotBusy = true;
    this.updateSnapshotUI();
    try {
      const { default: html2canvas } = await import('html2canvas');
      const colors = this.snapshotColors();
      const scale = Math.min(window.devicePixelRatio || 1, 2);
      const canvas = await html2canvas(document.body, {
        backgroundColor: colors.background,
        width: window.innerWidth,
        height: window.innerHeight,
        windowWidth: window.innerWidth,
        windowHeight: window.innerHeight,
        scale,
        logging: false,
        useCORS: true,
        // Transient notifications are not part of the saved interface.
        ignoreElements: (element) => element.id === 'toasts',
      });
      const blob = await canvasToPngBlob(canvas);
      const file = `snapshot-${this.snapshotStamp()}.png`;
      this.downloadBlob(blob, file, 'image/png');
      this.logPanel.info(
        'viewer',
        `Saved full-screen snapshot ${file} (${canvas.width}×${canvas.height})`,
      );
      this.showToast(t('toast.snapshotSaved', { file }));
    } catch (error) {
      this.logPanel.fail('viewer', error, 'Full-screen snapshot failed');
      this.showToast(
        t('toast.snapshotFailed', { message: this.client.describeError(error) }),
        'error',
      );
    } finally {
      this.snapshotBusy = false;
      this.updateSnapshotUI();
    }
  }

  /**
   * UI-free model snapshot of the selected nodes: front / left / top / iso
   * rendered into one 2×2 PNG.
   */
  private async captureModelSnapshot(): Promise<void> {
    if (this.snapshotBusy) return;
    const bodyIds = this.selectionSnapshotBodyIds();
    const referenceSceneIds = this.selectionSnapshotReferenceIds();
    if (bodyIds.length === 0 && referenceSceneIds.length === 0) {
      this.showToast(t('toast.snapshotNoModel'), 'error');
      return;
    }
    this.snapshotBusy = true;
    this.updateSnapshotUI();
    try {
      const colors = this.snapshotColors();
      const tile = 1024;
      // Keep the four tiles pure model renders; the fixed row-major order is
        // front (top-left) / left (top-right) / top (bottom-left) / iso (bottom-right).
        const views: Array<{ view: ViewName; label: string }> =
          QUAD_VIEW_ORDER.map((view) => ({
            view,
            label: t(VIEW_META[view].labelKey),
          }));
      const images = this.viewer.captureModelViews({
        bodyIds,
        referenceSceneIds,
        views,
        size: tile,
        background: colors.background,
        labelColor: colors.label,
        // Keep the four tiles pure model renders.
        showLabels: false,
      });
      if (!images || images.length === 0) {
        this.showToast(t('toast.snapshotNoModel'), 'error');
        return;
      }
      const grid = await composeSnapshotGrid(
        images.map((image) => image.dataUrl),
        tile,
        colors.background,
      );
      const blob = await canvasToPngBlob(grid);
      const selected = this.tree.get(this.selectedNodeIds[0] ?? '');
      const base = selected ? safeFileName(selected.name) : 'model';
      const file = `${base}-views-${this.snapshotStamp()}.png`;
      this.downloadBlob(blob, file, 'image/png');
      this.logPanel.info(
        'viewer',
        `Saved four-view model snapshot ${file} (${grid.width}×${grid.height})`,
      );
      this.showToast(t('toast.snapshotSaved', { file }));
    } catch (error) {
      this.logPanel.fail('viewer', error, 'Model snapshot failed');
      this.showToast(
        t('toast.snapshotFailed', { message: this.client.describeError(error) }),
        'error',
      );
    } finally {
      this.snapshotBusy = false;
      this.updateSnapshotUI();
    }
  }

  // ---------- engineering drawings ----------

  private drawingNodeOptions(): DrawingNodeOption[] {
    const result: DrawingNodeOption[] = [];
    const visit = (nodes: TreeNode[], depth: number): void => {
      for (const node of nodes) {
        if (node.type === 'folder') {
          result.push({ kind: 'folder', id: node.id, name: node.name, depth });
          visit(this.tree.children(node.id), depth + 1);
        } else if (
          node.type !== 'three-scene' &&
          node.type !== 'three-model' &&
          node.type !== 'vtk-model'
        ) {
          result.push({
            kind: 'node',
            id: node.id,
            name: node.name,
            depth,
            type: node.type,
            bodyCount: node.bodyIds.length,
          });
        }
      }
    };
    visit(this.tree.roots(), 0);
    return result;
  }

  private initialDrawingNodeIds(nodes: readonly DrawingNodeOption[]): string[] {
    const available = new Set(
      nodes.filter((node) => node.kind === 'node').map((node) => node.id),
    );
    const selected: string[] = [];
    for (const id of this.selectedNodeIds) {
      const node = this.tree.get(id);
      if (!node) continue;
      for (const scriptNode of this.tree.scriptNodes(node)) {
        if (available.has(scriptNode.id)) selected.push(scriptNode.id);
      }
    }
    if (selected.length > 0) return [...new Set(selected)];
    // With nothing selected, start from every node that owns geometry.
    return nodes
      .filter((node) => node.kind === 'node' && node.bodyCount > 0)
      .map((node) => node.id);
  }

  private async openEngineeringDrawing(): Promise<void> {
    if (!this.ready) {
      this.showToast(t('toast.notReady'));
      return;
    }
    if (this.isMutationBlocked() || this.editor.isOpen || this.drawingBusy) {
      this.showToast(t('drawing.busy'), 'error');
      return;
    }
    const nodes = this.drawingNodeOptions();
    if (!nodes.some((node) => node.kind === 'node')) {
      this.showToast(t('drawing.noNodes'), 'error');
      return;
    }
    const result = await this.drawingDialog.open({
      nodes,
      selectedIds: this.initialDrawingNodeIds(nodes),
    });
    if (!result) return;
    await this.generateEngineeringDrawing(result);
  }

  /**
   * Render one drawing in the background worker. BREP is the fast exact path;
   * a worker import failure retries the same bodies through STEP.
   */
  private async renderDrawingFromShapes(
    shapes: any[],
    settings: {
      views: DrawingViewName[];
      projection: DrawingProjection;
      hidden: boolean;
      tangentEdges: boolean;
      gap: number | null;
    },
    formats: DrawingFormat[],
    needSvg: boolean,
  ): Promise<{ svg?: string; dxf?: string }> {
    const request = {
      views: settings.views,
      projection: settings.projection,
      hidden: settings.hidden,
      tangentEdges: settings.tangentEdges,
      gap: settings.gap,
      formats,
      needSvg,
    };
    try {
      return await this.drawingWorker.render({
        source: 'brep',
        data: this.client.exportShapes(shapes, 'brep'),
        ...request,
      });
    } catch (error) {
      const stage = (error as { stage?: string }).stage;
      if (stage && stage !== 'import') throw error;
      this.logPanel.warn(
        'drawing',
        `BREP drawing import failed; retrying via STEP: ${this.client.describeError(error)}`,
      );
      return await this.drawingWorker.render({
        source: 'step',
        data: this.client.exportShapes(shapes, 'step'),
        ...request,
      });
    }
  }

  private async renderDrawingInWorker(
    bodyIds: string[],
    settings: {
      views: DrawingViewName[];
      projection: DrawingProjection;
      hidden: boolean;
      tangentEdges: boolean;
      gap: number | null;
    },
    formats: DrawingFormat[],
    needSvg: boolean,
  ): Promise<{ svg?: string; dxf?: string }> {
    const shapes = bodyIds
      .map((bodyId) => this.client.getOccObjects(bodyId)?.shape)
      .filter((shape): shape is any => Boolean(shape));
    return this.renderDrawingFromShapes(
      shapes,
      settings,
      formats,
      needSvg,
    );
  }

  private async generateEngineeringDrawing(result: {
    nodeIds: string[];
    settings: DrawingSettings;
  }): Promise<void> {
    if (this.drawingBusy) return;
    const selectedNodes = [...new Set(result.nodeIds)]
      .map((id) => this.tree.getScriptNode(id))
      .filter((node): node is ScriptNode => Boolean(node));
    const bodyIds: string[] = [];
    for (const node of selectedNodes) {
      for (const bodyId of node.bodyIds) {
        const body = this.bodies.get(bodyId);
        if (body && body.info.faceCount > 0) bodyIds.push(bodyId);
      }
    }
    if (bodyIds.length === 0) {
      this.showToast(t('drawing.noBodies'), 'error');
      return;
    }

    this.drawingBusy = true;
    this.setCreateEnabled(this.ready);
    try {
      this.logPanel.info(
        'drawing',
        `Generating a drawing in the background from ${selectedNodes.length} node(s), ` +
          `${bodyIds.length} solid body/bodies`,
      );
      const rendered = await this.renderDrawingInWorker(
        bodyIds,
        result.settings,
        [result.settings.format],
        result.settings.preview || result.settings.format === 'svg',
      );
      const isDxf = result.settings.format === 'dxf';
      const output = isDxf ? rendered.dxf : rendered.svg;
      if (!output) {
        throw new Error(`The drawing worker returned no ${result.settings.format.toUpperCase()} data.`);
      }
      const extension = isDxf ? 'dxf' : 'svg';
      const mime = isDxf ? 'application/dxf' : 'image/svg+xml';
      const base =
        selectedNodes.length === 1
          ? safeFileName(selectedNodes[0].name)
          : 'assembly';
      const file = `${base}-drawing-${this.snapshotStamp()}.${extension}`;
      this.downloadBlob(output, file, mime);
      const viewNames = result.settings.views.join(', ');
      this.logPanel.info(
        'drawing',
        `Generated ${viewNames} drawing (${result.settings.projection}, ` +
          `${result.settings.hidden ? 'hidden lines' : 'visible lines only'}) as ${file}`,
      );
      this.showToast(t('drawing.saved', { file }));
      if (result.settings.preview) {
        const svg = rendered.svg ?? output;
        this.drawingPreviewDialog.open(
          svg,
          `${base} · ${t('drawing.previewTitle')}`,
        );
      }
    } catch (error) {
      this.logPanel.fail('drawing', error, 'Drawing generation failed');
      this.showToast(
        t('drawing.failed', { message: this.client.describeError(error) }),
        'error',
      );
    } finally {
      this.drawingBusy = false;
      this.setCreateEnabled(this.ready);
    }
  }

  // ---------- settings ----------

  /**
   * Refresh the settings tab from the stored configuration. Kept separate
   * from the language rebuild so switching languages cannot overwrite a URL
   * the user is currently typing.
   */
  private renderSettings(): void {
    const settings = this.getPmSettings();
    this.pmTimeoutInput.value = String(settings.timeoutSeconds);
    this.pmTimeoutInput.placeholder = String(settings.defaultTimeoutSeconds);
    this.kernelMemoryInput.value = String(getKernelMemoryMb());
    this.kernelMemoryInput.placeholder = String(DEFAULT_KERNEL_MEMORY_MB);
    this.pmAutoExecuteInput.checked = settings.autoExecute;
    this.pmBatchEvaluateInput.checked = settings.batchEvaluate;
    this.brepVersionSelect.value = settings.brepVersion;
    this.vtkViewerInput.checked = settings.vtkViewer;
    this.backfaceColorInput.checked = settings.backfaceColored;
    this.sectionCapsInput.checked = getSectionCapsVisible();
    this.referencePlanesInput.checked = getReferencePlanesVisible();
    this.originAxesInput.checked = getOriginAxesVisible();
    this.sketchHighPrecisionProjectionInput.checked = getSketchHighPrecisionProjection();
    this.sketchEngineSelect.value = getSketchEngine();
    this.renderSketchEngineSetting();
    this.renderPmSettingsMode();
    this.renderPmColorMode();
    this.updatePmTimeoutHint();
    this.updateKernelMemoryHint();
    this.updateKernelMemoryStatus();
  }

  private renderSketchEngineSetting(): void {
    const engine = getSketchEngine();
    this.sketchEngineSelect.value = engine;
    this.sketchEngineHint.textContent = t('settings.currentSketchEngine', {
      engine: t(
        engine === 'jsketcher'
          ? 'settings.sketchEngineJsketcher'
          : 'settings.sketchEnginePlanegcs',
      ),
    });
  }

  private saveSketchHighPrecisionProjection(): void {
    const enabled = this.sketchHighPrecisionProjectionInput.checked;
    setSketchHighPrecisionProjection(enabled);
    this.logPanel.info(
      'settings',
      `High-precision sketch projection ${enabled ? 'enabled' : 'disabled'}`,
    );
    this.showToast(
      t(enabled ? 'toast.sketchProjectionOn' : 'toast.sketchProjectionOff'),
    );
  }

  private saveSketchEngine(engine: SketchEngine): void {
    setSketchEngine(engine);
    this.renderSketchEngineSetting();
    this.logPanel.info('settings', `Sketch engine set to ${engine}`);
    this.showToast(
      t(
        engine === 'jsketcher'
          ? 'toast.sketchEngineJsketcher'
          : 'toast.sketchEnginePlanegcs',
      ),
    );
  }

  private renderPmSettingsMode(): void {
    const mode = getPmSettingsMode();
    this.sketchEngineSelect.addEventListener('change', () => {
      const engine = this.sketchEngineSelect.value;
      if (engine === 'planegcs' || engine === 'jsketcher') {
        this.saveSketchEngine(engine);
      }
    });
    for (const button of this.pmSettingsModeButtons) {
      const active = button.dataset.pmSettingsMode === mode;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-checked', String(active));
      button.tabIndex = active ? 0 : -1;
    }
    this.pmSettingsModeHint.textContent = t('settings.currentPmSettingsMode', {
      mode: t(
        mode === 'advanced'
          ? 'settings.pmSettingsModeAdvanced'
          : 'settings.pmSettingsModeBasic',
      ),
    });
  }

  private savePmSettingsMode(mode: PmSettingsMode): void {
    if (getPmSettingsMode() === mode) return;
    setPmSettingsMode(mode);
    this.renderPmSettingsMode();
    this.logPanel.info('settings', `PM settings dialog set to ${mode}`);
  }

  private renderPmColorMode(): void {
    const mode = getPmColorMode();
    for (const button of this.pmColorModeButtons) {
      const active = button.dataset.pmColorMode === mode;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-checked', String(active));
      button.tabIndex = active ? 0 : -1;
    }
    this.pmColorModeHint.textContent = t('settings.currentPmColorMode', {
      mode: t(
        mode === 'primitive'
          ? 'settings.pmColorModePrimitive'
          : 'settings.pmColorModeNode',
      ),
    });
  }

  private savePmColorMode(mode: PmColorMode): void {
    if (getPmColorMode() === mode) return;
    setPmColorMode(mode);
    this.renderPmColorMode();
    this.refreshBodyAppearance();
    this.renderPrimitiveList();
    this.renderInspector();
    this.logPanel.info('settings', `PM colour logic set to ${mode}`);
    this.showToast(
      t(
        mode === 'primitive'
          ? 'toast.pmColorModePrimitive'
          : 'toast.pmColorModeNode',
      ),
    );
  }

  private updatePmTimeoutHint(): void {
    this.pmTimeoutHint.textContent = t('settings.currentTimeout', {
      seconds: getPmTimeoutSeconds(),
      defaultSeconds: DEFAULT_PM_TIMEOUT_S,
    });
  }

  private updateKernelMemoryHint(): void {
    this.kernelMemoryHint.textContent = t('settings.currentKernelMemory', {
      mb: getKernelMemoryMb(),
      defaultMb: DEFAULT_KERNEL_MEMORY_MB,
    });
  }

  private updateKernelMemoryStatus(): void {
    const status = this.client.getKernelMemoryStatus();
    this.kernelMemoryStatus.textContent = status.actualMb
      ? t('settings.kernelMemoryStatus', {
          actual: status.actualMb,
          initial: status.initialMb,
          target: getKernelMemoryMb(),
        })
      : t('settings.kernelMemoryStatusLoading');
  }

  private saveKernelMemory(): void {
    try {
      const mb = setKernelMemoryMb(this.kernelMemoryInput.value);
      this.kernelMemoryInput.value = String(mb);
      this.updateKernelMemoryHint();
      this.updateKernelMemoryStatus();
      this.logPanel.info('settings', `Geometry-kernel memory set to ${mb} MB`);
      this.showToast(t('toast.kernelMemorySaved', { mb }));
    } catch (error) {
      this.kernelMemoryInput.value = String(getKernelMemoryMb());
      this.updateKernelMemoryHint();
      this.logPanel.fail('settings', error, 'Geometry-kernel memory rejected');
      const message = this.client.describeError(error);
      this.showToast(t('toast.kernelMemoryInvalid', { message }), 'error');
    }
  }

  private resetKernelMemory(): void {
    this.kernelMemoryInput.value = String(setKernelMemoryMb(null));
    this.updateKernelMemoryHint();
    this.updateKernelMemoryStatus();
    this.logPanel.info(
      'settings',
      `Geometry-kernel memory reset to ${DEFAULT_KERNEL_MEMORY_MB} MB`,
    );
    this.showToast(t('toast.kernelMemoryReset'));
  }

  private reportKernelMemoryStatus(): void {
    const status = this.client.getKernelMemoryStatus();
    this.updateKernelMemoryStatus();
    if (status.preallocationFailed) {
      this.logPanel.warn(
        'kernel',
        `Kernel heap pre-allocation to ${status.targetMb} MB failed: ${
          status.message ?? 'unknown error'
        }; effective heap ${status.actualMb} MB`,
      );
      this.showToast(
        t('toast.kernelMemoryPreallocationFailed', {
          actual: status.actualMb,
          message: status.message ?? '',
        }),
        'error',
      );
      return;
    }
    this.logPanel.info(
      'kernel',
      `Kernel heap ${status.initialMb} MB initial, ${status.actualMb} MB effective (target ${status.targetMb} MB)`,
    );
  }

  private savePmTimeout(): void {
    try {
      const seconds = setPmTimeoutSeconds(this.pmTimeoutInput.value);
      this.pmTimeoutInput.value = String(seconds);
      this.updatePmTimeoutHint();
      this.logPanel.info('settings', `PM response timeout set to ${seconds} s`);
      this.showToast(t('toast.pmTimeoutSaved', { seconds }));
    } catch (error) {
      const message = this.client.describeError(error);
      this.pmTimeoutInput.value = String(getPmTimeoutSeconds());
      this.updatePmTimeoutHint();
      this.logPanel.fail('settings', error, 'PM response timeout rejected');
      this.showToast(t('toast.pmTimeoutInvalid', { message }), 'error');
    }
  }

  private resetPmTimeout(): void {
    this.pmTimeoutInput.value = String(setPmTimeoutSeconds(null));
    this.updatePmTimeoutHint();
    this.logPanel.info(
      'settings',
      `PM response timeout reset to ${getPmTimeoutSeconds()} s`,
    );
    this.showToast(t('toast.pmTimeoutReset'));
  }

  private savePmAutoExecute(): void {
    const enabled = this.pmAutoExecuteInput.checked;
    setPmAutoExecute(enabled);
    this.logPanel.info('settings', `PM auto-execute ${enabled ? 'enabled' : 'disabled'}`);
    this.showToast(t(enabled ? 'toast.pmAutoExecuteOn' : 'toast.pmAutoExecuteOff'));
  }

  private savePmBatchEvaluate(): void {
    const enabled = this.pmBatchEvaluateInput.checked;
    setPmBatchEvaluate(enabled);
    this.logPanel.info(
      'settings',
      `PM batch evaluation ${enabled ? 'enabled' : 'disabled'}`,
    );
    this.showToast(
      t(enabled ? 'toast.pmBatchEvaluateOn' : 'toast.pmBatchEvaluateOff'),
    );
  }

  private saveBrepWriteVersion(): void {
    const version = setBrepWriteVersion(this.brepVersionSelect.value);
    this.brepVersionSelect.value = version;
    this.logPanel.info('settings', `BREP writer version set to ${version.toUpperCase()}`);
    this.showToast(t('toast.brepVersionSaved', { version: version.toUpperCase() }));
  }

  /**
   * Enabling/disabling the VTK viewer only changes the result-viewer registry:
   * with the binding removed, VTK results resolve as unbound and open in the
   * generic JSON viewer instead.
   */
  private saveVtkViewerEnabled(): void {
    const enabled = this.vtkViewerInput.checked;
    setVtkViewerEnabled(enabled);
    this.syncVtkViewerBinding();
    if (!enabled) this.vtkViewer.close();
    this.logPanel.info('settings', `Data viewer ${enabled ? 'enabled' : 'disabled'}`);
    this.showToast(t(enabled ? 'toast.vtkViewerOn' : 'toast.vtkViewerOff'));
  }

  private saveSectionCaps(): void {
    const enabled = this.sectionCapsInput.checked;
    setSectionCapsVisible(enabled);
    this.viewer.setSectionCapsVisible(enabled);
    this.logPanel.info(
      'settings',
      `Section caps ${enabled ? 'enabled' : 'disabled'}`,
    );
  }

  private saveReferencePlanes(): void {
    const enabled = this.referencePlanesInput.checked;
    setReferencePlanesVisible(enabled);
    this.viewer.setReferencePlanesVisible(enabled);
    this.logPanel.info(
      'settings',
      `Reference planes ${enabled ? 'enabled' : 'disabled'}`,
    );
  }

  private saveOriginAxes(): void {
    const enabled = this.originAxesInput.checked;
    setOriginAxesVisible(enabled);
    this.viewer.setOriginAxesVisible(enabled);
    this.logPanel.info(
      'settings',
      `Origin coordinate axes ${enabled ? 'enabled' : 'disabled'}`,
    );
  }

  private saveBackfaceColor(): void {
    const enabled = this.backfaceColorInput.checked;
    setBackfaceColored(enabled);
    this.viewer.setBackfaceColored(enabled);
    this.logPanel.info(
      'settings',
      `Back-face colour ${enabled ? 'enabled' : 'disabled'}`,
    );
    this.showToast(t(enabled ? 'toast.backfaceColorOn' : 'toast.backfaceColorOff'));
  }

  /**
   * Forward uncaught errors to the activity log. Caught failures are logged at
   * their source so the panel keeps both the reporter and the stack trace.
   */
  private installLogCapture(): void {
    window.addEventListener('error', (event) => {
      this.logPanel.fail('window', event.error ?? event.message, 'Uncaught error');
    });
    window.addEventListener('unhandledrejection', (event) => {
      this.logPanel.fail('window', event.reason, 'Unhandled promise rejection');
    });
  }

  /** Current File Browser session (null when the integration is disabled). */
  getFilebrowserSession(): FilebrowserSession | null {
    return this.filebrowserSession;
  }

  /** True when this build was started with the File Browser integration. */
  isFilebrowserEnabled(): boolean {
    return isFilebrowserEnabled();
  }

  /**
   * File Browser mode opens a login page before the CAD kernel. The check and
   * the overlay are deliberately outside the kernel lifecycle so an
   * unauthenticated request never downloads the OCCT bundle.
   */
  private async ensureFilebrowserLogin(): Promise<void> {
    try {
      this.filebrowserSession = await fetchFilebrowserSession();
    } catch (error) {
      this.filebrowserSession = null;
      this.filebrowserLoginError.textContent = t('filebrowser.sessionFailed', {
        message: this.client.describeError(error),
      });
    }
    if (this.filebrowserSession?.authenticated) {
      this.applyFilebrowserSession();
      return;
    }
    this.filebrowserLogin.hidden = false;
    this.filebrowserUsername.focus();
    await new Promise<void>((resolve) => {
      this.filebrowserLoginResolve = resolve;
    });
    this.applyFilebrowserSession();
  }

  private async submitFilebrowserLogin(): Promise<void> {
    const username = this.filebrowserUsername.value.trim();
    const password = this.filebrowserPassword.value;
    if (!username || !password) {
      this.filebrowserLoginError.textContent = t('filebrowser.credentialsRequired');
      return;
    }
    this.filebrowserLoginButton.disabled = true;
    this.filebrowserLoginError.textContent = '';
    try {
      this.filebrowserSession = await loginFilebrowser(username, password);
      if (!this.filebrowserSession.authenticated) {
        throw new Error(t('filebrowser.loginFailed'));
      }
      this.filebrowserLogin.hidden = true;
      this.filebrowserPassword.value = '';
      this.logPanel.info(
        'auth',
        `Signed in as ${this.filebrowserSession.user?.username ?? username}${
          this.filebrowserSession.user?.admin ? ' (administrator)' : ''
        }`,
      );
      const resolve = this.filebrowserLoginResolve;
      this.filebrowserLoginResolve = null;
      resolve?.();
    } catch (error) {
      this.filebrowserLoginError.textContent = t('filebrowser.loginFailedWith', {
        message: this.client.describeError(error),
      });
    } finally {
      this.filebrowserLoginButton.disabled = false;
    }
  }

  private applyFilebrowserSession(): void {
    const enabled = isFilebrowserEnabled();
    const user = this.filebrowserSession?.user;
    const authenticated = Boolean(
      enabled && this.filebrowserSession?.authenticated && user,
    );
    this.dataManagerButton.hidden = !authenticated;
    this.userManagerButton.hidden = !(authenticated && user?.admin);
    this.filebrowserUser.hidden = !authenticated;
    this.filebrowserUserName.textContent = user?.username ?? '';
    this.filebrowserUserAdmin.hidden = !user?.admin;
    document.documentElement.dataset.filebrowser = authenticated ? 'on' : 'off';
    if (isFilebrowserEnabled()) {
      setAssistantWorkspaceScope(authenticated ? user?.username ?? '' : '');
    }
    if (authenticated) {
      this.workspacePanel?.refresh();
    }
  }

  /**
   * In File Browser mode every data file chosen through the CAD UI is also
   * archived in the signed-in user's `uploads/` directory. The normal import
   * path is unchanged; an archive failure is logged and does not abort it.
   */
  private archiveFilebrowserUploads(files: readonly File[]): void {
    if (
      !isFilebrowserEnabled() ||
      !this.filebrowserSession?.authenticated ||
      files.length === 0
    ) {
      return;
    }
    for (const file of files) {
      void uploadFilebrowserFile(file, 'uploads')
        .then((uploaded) => {
          this.logPanel.info(
            'import',
            `Archived "${file.name}" in the user workspace as "${uploaded.path}"`,
          );
        })
        .catch((error: unknown) => {
          this.logPanel.warn(
            'import',
            `Could not archive "${file.name}" in the user workspace: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        });
    }
  }

  private async signOutFilebrowser(): Promise<void> {
    try {
      await logoutFilebrowser();
    } catch {
      // Clearing the page state is still the right outcome.
    }
    this.filebrowserSession = null;
    this.applyFilebrowserSession();
    window.location.reload();
  }

  private async init(): Promise<void> {
    const started = performance.now();
    try {
      if (isFilebrowserEnabled()) {
        this.loadingStatus.textContent = t('filebrowser.checkingSession');
        await this.ensureFilebrowserLogin();
        this.setupAssistant();
        this.prefetchPmDefinitions();
      }
      // Populate the selected backend's skills directory on every page start;
      // this is background work and never blocks the CAD kernel.
      this.schedulePmSkillDeployment('startup');
      this.loadingStatus.textContent = t('loading.kernel');
      this.logPanel.info('kernel', 'Loading geometry kernel');
      await this.client.init();
      this.logPanel.info(
        'kernel',
        `Geometry kernel ready in ${Math.round(performance.now() - started)} ms`,
      );
      this.loadingStatus.textContent = t('loading.scene');
      await this.restoreTreeFromStorage();
      this.ready = true;
      this.setCreateEnabled(true);
      this.hideLoading();
      this.reportKernelMemoryStatus();
      this.renderPanels();
      this.updateEmptyState();
      requestAnimationFrame(() => this.viewer.fit(true));
      // PM nodes need the service; restore their bodies without blocking the
      // first usable frame. A failed request leaves the node/script in place.
      if (this.restorePmNodeIds.length > 0) void this.restorePmBodies();
    } catch (error) {
      this.showLoadingError(error);
    }
  }

  /**
   * Restore the browser-persisted geometry tree. Geometry, reference-model and
   * sketch bodies are rebuilt synchronously; PM node ids are collected for
   * background evaluation after the app becomes interactive.
   */
  private async restoreTreeFromStorage(): Promise<boolean> {
    let raw: string | null = null;
    try {
      raw = localStorage.getItem(TREE_STORAGE_KEY);
    } catch {
      return false;
    }
    const state = parseStoredTreeState(raw);
    if (!state) {
      if (raw) this.logPanel.warn('storage', 'Ignoring an invalid saved geometry tree');
      return false;
    }

    this.restoringTree = true;
    try {
      this.tree.restore(storedTreeToSnapshot(state));
      this.folderCounter = state.folderCounter;
      this.restorePmNodeIds = [];
      let nodeCount = 0;
      let bodyCount = 0;
      let failed = 0;

      const visit = async (nodes: TreeNode[]): Promise<void> => {
        for (const node of nodes) {
          if (node.type === 'folder') {
            await visit(this.tree.children(node.id));
            continue;
          }
          nodeCount += 1;
          if (node.type === 'pm') {
            this.restorePmNodeIds.push(node.id);
            continue;
          }
          if (
            node.type === 'three-scene' ||
            node.type === 'three-model' ||
            node.type === 'vtk-model'
          ) {
            // syncScene() builds/loads reference groups from the restored tree.
            continue;
          }
          try {
            const evaluated = await this.evaluateNodeScript(
              node.type,
              node.script,
              undefined,
              undefined,
              node.name,
              null,
            );
            const bodyIds = await this.registerEvaluatedBodies(node.type, evaluated);
            node.bodyIds = bodyIds;
            node.primitiveVisible = Object.fromEntries(bodyIds.map((id) => [id, true]));
            bodyCount += bodyIds.length;
          } catch (error) {
            failed += 1;
            const detail = this.client.describeError(error);
            this.logPanel.warn(
              'storage',
              `Saved ${node.type} node "${node.name}" could not rebuild its bodies: ${detail}`,
            );
          }
        }
      };
      await visit(this.tree.roots());

      this.syncScene(false);
      this.applyNodeSelection(state.selectedNodeIds);
      if (this.selectedNodeId) this.tree.expandAncestors(this.selectedNodeId);
      this.logPanel.info(
        'storage',
        `Restored ${nodeCount} saved node(s), ${bodyCount} geometry bod${
          bodyCount === 1 ? 'y' : 'ies'
        }${this.restorePmNodeIds.length ? `; ${this.restorePmNodeIds.length} PM node(s) queued` : ''}${
          failed ? `; ${failed} node(s) kept without bodies` : ''
        }`,
      );
      return true;
    } finally {
      this.restoringTree = false;
    }
  }

  /** Rebuild saved PM bodies through the normal evaluation path, one at a time. */
  private async restorePmBodies(): Promise<void> {
    const ids = [...this.restorePmNodeIds];
    this.restorePmNodeIds = [];
    await this.rebuildPmBodies(ids, 'restore');
  }

  /**
   * Rebuild PM bodies in the background, one node at a time. User edits made
   * while a request is in flight invalidate that result and leave the node
   * untouched. Imported and restored nodes share this path.
   */
  private async rebuildPmBodies(
    ids: string[],
    source: 'restore' | 'import',
  ): Promise<void> {
    const imported = source === 'import';
    if (imported && getPmBatchEvaluate()) {
      const batchIds = ids.filter((id) => {
        const node = this.tree.getScriptNode(id);
        return node?.type === 'pm';
      });
      if (batchIds.length > 1) {
        await this.rebuildPmBodiesBatch(batchIds);
        return;
      }
    }
    for (const id of ids) {
      if (!this.ready) return;
      const node = this.tree.getScriptNode(id);
      if (!node || node.type !== 'pm') continue;
      const script = node.script;
      const service = resolvePmServiceForScript(script, node.serviceUrl);
      if (service) node.serviceUrl = service.url;
      try {
        const evaluated = await this.evaluateNodeScript(
          'pm',
          script,
          undefined,
          undefined,
          node.name,
          service?.url ?? null,
        );
        if (this.tree.get(node.id) !== node || node.script !== script) continue;
        const bodyIds = await this.registerEvaluatedBodies('pm', evaluated);
        if (this.tree.get(node.id) !== node || node.script !== script) {
          for (const bodyId of bodyIds) this.client.remove(bodyId);
          continue;
        }
        const previous = [...node.bodyIds];
        node.bodyIds = bodyIds;
        node.primitiveVisible = Object.fromEntries(bodyIds.map((bodyId) => [bodyId, true]));
        node.pmPrimitiveColors = this.pmPrimitiveColorMap(evaluated);
        for (const bodyId of previous) this.client.remove(bodyId);
        this.rememberPmResults(node.id, evaluated.rawPmPrimitives);
        this.syncScene(false);
        this.renderPanels();
        this.logPanel.info(
          'pm',
          imported
            ? `Built ${bodyIds.length} bodies for imported PM node "${node.name}"`
            : `Restored ${bodyIds.length} saved bodies for PM node "${node.name}"`,
        );
      } catch (error) {
        if (this.tree.get(node.id) !== node) continue;
        const detail = this.client.describeError(error);
        this.logPanel.warn(
          'pm',
          imported
            ? `Imported PM node "${node.name}" kept without bodies: ${detail}`
            : `Saved PM node "${node.name}" kept without bodies: ${detail}`,
        );
      }
    }
    this.updateEmptyState();
    if (this.bodies.size > 0) requestAnimationFrame(() => this.viewer.fit(true));
  }

  /**
   * Rebuild imported PM nodes with one batch evaluation request. Node edits
   * and deletions made while the request is in flight invalidate just that
   * node; body updates do not create additional history entries (the tree
   * import already owns the single import history entry).
   */
  private async rebuildPmBodiesBatch(ids: string[]): Promise<void> {
    const entries: Array<{
      id: string;
      name: string;
      script: string;
      serviceUrl: string | null;
    }> = [];
    for (const id of ids) {
      const node = this.tree.getScriptNode(id);
      if (node?.type === 'pm') {
        const service = resolvePmServiceForScript(node.script, node.serviceUrl);
        if (service && node.serviceUrl !== service.url) node.serviceUrl = service.url;
        entries.push({
          id: node.id,
          name: node.name,
          script: node.script,
          serviceUrl: service?.url ?? null,
        });
      }
    }
    if (entries.length === 0) return;

    // Batch per service: one request can only go to one base URL.
    const groups = new Map<string, number[]>();
    entries.forEach((entry, index) => {
      const key = entry.serviceUrl ?? '';
      const list = groups.get(key) ?? [];
      list.push(index);
      groups.set(key, list);
    });

    const results: PmBatchResult[] = new Array(entries.length);
    for (const [serviceUrl, indexes] of groups) {
      if (!serviceUrl) {
        for (const index of indexes) {
          results[index] = {
            ok: false,
            error: new PmClientError(
              'service',
              'No PM service is configured for this node',
            ),
          };
        }
        continue;
      }
      try {
        const part = await runPmScripts(
          indexes.map((index) => entries[index].script),
          { serviceUrl },
        );
        indexes.forEach((entryIndex, localIndex) => {
          const result = part[localIndex];
          if (result) results[entryIndex] = result;
        });
      } catch (error) {
        const detail = this.pmErrorMessage(
          error,
          getPmServiceEndpoint(serviceUrl, '/api/v1/pm/evaluate'),
        );
        this.logPanel.warn(
          'pm',
          `Batch evaluation of ${indexes.length} imported PM node(s) at ${serviceUrl} failed: ${detail}`,
        );
        for (const index of indexes) {
          results[index] = {
            ok: false,
            error:
              error instanceof PmClientError
                ? error
                : new PmClientError('network', detail),
          };
        }
      }
    }

    for (let index = 0; index < entries.length; index += 1) {
      if (!this.ready) return;
      const entry = entries[index];
      const result = results[index];
      const node = this.tree.getScriptNode(entry.id);
      if (!node || node.type !== 'pm' || node.script !== entry.script) continue;
      if (!result?.ok) {
        const detail = result
          ? this.pmErrorMessage(result.error)
          : 'No batch result';
        this.logPanel.warn(
          'pm',
          `Imported PM node "${entry.name}" kept without bodies: ${detail}`,
        );
        continue;
      }
      try {
        const evaluated: EvaluatedNodeScript = {
          primitives: [],
          pmPrimitives: result.result.primitives,
          rawPmPrimitives: result.result.rawPrimitives,
          pmResult: result.result,
        };
        const bodyIds = await this.registerEvaluatedBodies('pm', evaluated);
        if (this.tree.get(node.id) !== node || node.script !== entry.script) {
          for (const bodyId of bodyIds) this.client.remove(bodyId);
          continue;
        }
        const previous = [...node.bodyIds];
        node.bodyIds = bodyIds;
        node.primitiveVisible = Object.fromEntries(
          bodyIds.map((bodyId) => [bodyId, true]),
        );
        node.pmPrimitiveColors = this.pmPrimitiveColorMap(evaluated);
        for (const bodyId of previous) this.client.remove(bodyId);
        this.rememberPmResults(node.id, evaluated.rawPmPrimitives);
        this.syncScene(false);
        this.renderPanels();
        this.logPanel.info(
          'pm',
          `Built ${bodyIds.length} bodies for imported PM node "${node.name}"`,
        );
      } catch (error) {
        if (this.tree.get(node.id) !== node) continue;
        const detail = this.client.describeError(error);
        this.logPanel.warn(
          'pm',
          `Imported PM node "${entry.name}" kept without bodies: ${detail}`,
        );
      }
    }
    this.updateEmptyState();
    if (this.bodies.size > 0) requestAnimationFrame(() => this.viewer.fit(true));
  }

  /** Debounced localStorage write; pagehide flushes a pending change. */
  private scheduleTreePersist(): void {
    if (!this.ready || this.restoringTree) return;
    if (this.treePersistTimer !== null) window.clearTimeout(this.treePersistTimer);
    this.treePersistTimer = window.setTimeout(() => {
      this.treePersistTimer = null;
      this.persistTreeState();
    }, 120);
  }

  private persistTreeState(): void {
    if (!this.ready || this.restoringTree) return;
    if (this.treePersistTimer !== null) {
      window.clearTimeout(this.treePersistTimer);
      this.treePersistTimer = null;
    }
    let raw: string;
    try {
      raw = JSON.stringify(
        createStoredTreeState(this.tree.snapshot(), {
          folderCounter: this.folderCounter,
          selectedNodeIds: this.selectedNodeIds,
        }),
      );
    } catch (error) {
      if (!this.treePersistFailed) {
        const detail = this.client.describeError(error);
        this.logPanel.warn('storage', `Geometry tree could not be serialized: ${detail}`);
        this.treePersistFailed = true;
      }
      return;
    }
    if (raw === this.lastStoredTreeJson) return;
    try {
      localStorage.setItem(TREE_STORAGE_KEY, raw);
      this.lastStoredTreeJson = raw;
      this.treePersistFailed = false;
    } catch (error) {
      if (!this.treePersistFailed) {
        const detail = this.client.describeError(error);
        this.logPanel.warn(
          'storage',
          `Geometry tree could not be saved (storage may be full): ${detail}`,
        );
        this.treePersistFailed = true;
      }
    }
  }

  /**
   * Test/utility helper: create the legacy sample node without auto-running it.
   * Startup no longer calls this; the scene begins empty unless a saved tree is
   * restored from localStorage.
   */
  createSampleNode(): void {
    const primitives = runModelingScript(SAMPLE_SCRIPT, this.client.occ);
    const bodyIds: string[] = [];
    for (const primitive of primitives) {
      bodyIds.push(this.client.createBody(primitive.shape, primitive.name).info.id);
    }
    const node = this.tree.createGeometry(
      t('sample.nodeName'),
      null,
      SAMPLE_SCRIPT,
      bodyIds,
    );
    this.applyNodeSelection([node.id]);
    this.syncScene(true);
    this.logPanel.info(
      'app',
      `Sample node "${node.name}" created (${bodyIds.length} bodies)`,
    );
    this.renderPanels();
    this.updateEmptyState();
  }

  private bindEvents(): void {
    this.newGeometryButton.addEventListener('click', () => this.openCreateEditor());
    this.newPmButton.addEventListener('click', () => this.openCreatePmEditor());
    this.newFolderButton.addEventListener('click', () => this.openCreateFolderDialog());
    this.addPmButton.addEventListener('click', () => this.openPmModelPicker());
    this.newSketchButton.addEventListener('click', () => void this.openSketchPlanePicker());
    this.loadWorkspaceButton.addEventListener('click', () => this.openLoadFromWorkspace());
    this.loaderImportButton.addEventListener('click', () => this.openLoaderImportPicker());
    this.loaderImportInput.addEventListener('change', this.onLoaderImportChange);
    this.dataManagerButton.addEventListener('click', () => {
      if (isFilebrowserEnabled() && this.filebrowserSession?.authenticated) {
        openFilebrowserUi('files');
      }
    });
    this.userManagerButton.addEventListener('click', () => {
      if (
        isFilebrowserEnabled() &&
        this.filebrowserSession?.authenticated &&
        this.filebrowserSession.user?.admin
      ) {
        openFilebrowserUi('users');
      }
    });
    this.filebrowserLogoutButton.addEventListener('click', () => {
      void this.signOutFilebrowser();
    });
    this.filebrowserLoginForm.addEventListener('submit', (event) => {
      event.preventDefault();
      void this.submitFilebrowserLogin();
    });
    this.pmTreeInput.addEventListener('change', this.onPmTreeImportChange);
    this.uploadSceneInput.addEventListener('change', this.onSceneFileChange);
    this.pmProgressCancel.addEventListener('click', () => this.cancelPmEvaluation());
    this.undoButton.addEventListener('click', () => this.undo());
    this.redoButton.addEventListener('click', () => this.redo());

    this.treeHost.addEventListener('click', this.onTreeClick);
    this.treeHost.addEventListener('dblclick', this.onTreeDoubleClick);
    this.treeHost.addEventListener('contextmenu', this.onTreeContextMenu);
    this.treeHost.addEventListener('input', this.onTreeColorInput);
    this.treeHost.addEventListener('input', this.onTreeOpacityInput);
    this.treeHost.addEventListener('change', this.onTreeColorCommit);
    this.treeHost.addEventListener('change', this.onTreeOpacityCommit);
    this.primitiveHost.addEventListener('click', this.onPrimitiveClick);
    this.primitiveHost.addEventListener('contextmenu', this.onPrimitiveContextMenu);
    this.primitiveHost.addEventListener('input', this.onPrimitiveColorInput);
    this.primitiveHost.addEventListener('change', this.onPrimitiveColorCommit);
    this.inspector.addEventListener('click', this.onInspectorAnimationClick);
    this.inspector.addEventListener('change', this.onInspectorAnimationChange);
    this.inspector.addEventListener('input', this.onInspectorAnimationInput);
    this.pickTreeHost.addEventListener('click', this.onPickTreeClick);
    this.pickTreeHost.addEventListener('contextmenu', this.onPickTreeContextMenu);
    this.pmResultHost.addEventListener('click', this.onPmResultClick);
    this.pmResultHost.addEventListener('contextmenu', this.onPmResultContextMenu);
    this.clearPicksButton.addEventListener('click', () => this.clearPicks());

    for (const button of this.modeButtons) {
      button.addEventListener('click', () => {
        const mode = button.dataset.mode as PickMode | undefined;
        if (mode) this.setMode(mode);
      });
    }

    // The pick modes live in one dropdown button to keep the toolbar compact.
    this.pickTrigger.addEventListener('click', () => this.togglePickMenu());
    this.pickTrigger.addEventListener('keydown', this.onPickTriggerKeyDown);
    this.pickMenu.addEventListener('click', this.onPickMenuItemClick);
    this.pickMenu.addEventListener('keydown', this.onPickMenuKeyDown);
    document.addEventListener('pointerdown', this.onDocumentPointerDown);

    this.viewTrigger.addEventListener('click', () => this.toggleViewMenu());
    this.viewTrigger.addEventListener('keydown', this.onViewTriggerKeyDown);
    this.viewMenu.addEventListener('click', this.onViewMenuItemClick);
    this.viewMenu.addEventListener('keydown', this.onViewMenuKeyDown);

    this.fitButton.addEventListener('click', () => this.viewer.fit(true));
    this.zoomWindowButton.addEventListener('click', () => {
      this.viewer.setZoomWindowMode(!this.viewer.isZoomWindowMode());
    });
    this.rotateLeftButton.addEventListener('click', () =>
      this.viewer.rotateViewQuarter(-1),
    );
    this.rotateRightButton.addEventListener('click', () =>
      this.viewer.rotateViewQuarter(1),
    );
    this.cubeRotateLeftButton.addEventListener('click', () =>
      this.viewer.rotateViewQuarter(-1),
    );
    this.cubeRotateRightButton.addEventListener('click', () =>
      this.viewer.rotateViewQuarter(1),
    );

    this.renderTrigger.addEventListener('click', () => this.toggleRenderMenu());
    this.renderTrigger.addEventListener('keydown', this.onRenderTriggerKeyDown);
    this.renderMenu.addEventListener('click', this.onRenderMenuItemClick);
    this.renderMenu.addEventListener('keydown', this.onRenderMenuKeyDown);
    this.snapshotScreenButton.addEventListener('click', () => {
      void this.captureScreenSnapshot();
    });
    this.snapshotModelButton.addEventListener('click', () => {
      void this.captureModelSnapshot();
    });
    this.drawingButton.addEventListener('click', () => {
      void this.openEngineeringDrawing();
    });
    this.outputTrigger.addEventListener('click', () => this.toggleOutputMenu());
    this.outputTrigger.addEventListener('keydown', this.onOutputTriggerKeyDown);
    this.outputMenu.addEventListener('click', () => this.setOutputMenuOpen(false));
    this.outputMenu.addEventListener('keydown', this.onOutputMenuKeyDown);

    this.gridButton.addEventListener('click', () => this.setGridVisible(!this.gridVisible));
    this.cubeButton.addEventListener('click', () =>
      this.setViewCubeVisible(!this.viewCubeVisible),
    );
    this.clipButton.addEventListener('click', () => this.toggleGlobalClipping());
    this.langButton.addEventListener('click', () => toggleLanguage());
    this.uploadInput.addEventListener('change', this.onUploadSourceChange);
    this.uploadReferenceInput.addEventListener(
      'change',
      this.onReferenceFileChange,
    );
    this.uploadThreeSceneInput.addEventListener(
      'change',
      this.onThreeSceneFileChange,
    );
    this.uploadThreeModelInput.addEventListener(
      'change',
      this.onThreeModelFileChange,
    );
    this.uploadVtkModelInput.addEventListener(
      'change',
      this.onVtkModelFileChange,
    );

    this.openPmServicesButton.addEventListener('click', () => {
      this.docks.setOpen('left', true);
      this.docks.activatePanel('pm-services');
    });
    this.savePmTimeoutButton.addEventListener('click', () => this.savePmTimeout());
    this.resetPmTimeoutButton.addEventListener('click', () => this.resetPmTimeout());
    this.saveKernelMemoryButton.addEventListener('click', () => this.saveKernelMemory());
    this.resetKernelMemoryButton.addEventListener('click', () => this.resetKernelMemory());
    this.pmAutoExecuteInput.addEventListener('change', () => this.savePmAutoExecute());
    this.pmBatchEvaluateInput.addEventListener('change', () =>
      this.savePmBatchEvaluate(),
    );
    this.brepVersionSelect.addEventListener('change', () =>
      this.saveBrepWriteVersion(),
    );
    this.vtkViewerInput.addEventListener('change', () => this.saveVtkViewerEnabled());
    this.backfaceColorInput.addEventListener('change', () => this.saveBackfaceColor());
    this.sectionCapsInput.addEventListener('change', () => this.saveSectionCaps());
    this.referencePlanesInput.addEventListener('change', () =>
      this.saveReferencePlanes(),
    );
    this.originAxesInput.addEventListener('change', () => this.saveOriginAxes());
    this.sketchHighPrecisionProjectionInput.addEventListener('change', () =>
      this.saveSketchHighPrecisionProjection(),
    );
    for (const button of this.pmSettingsModeButtons) {
      button.addEventListener('click', () => {
        const mode = button.dataset.pmSettingsMode;
        if (button.disabled) return;
        if (mode === 'basic' || mode === 'advanced') this.savePmSettingsMode(mode);
      });
    }
    for (const button of this.pmColorModeButtons) {
      button.addEventListener('click', () => {
        const mode = button.dataset.pmColorMode;
        if (button.disabled) return;
        if (mode === 'node' || mode === 'primitive') this.savePmColorMode(mode);
      });
    }
    this.pmTimeoutInput.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      this.savePmTimeout();
    });

    for (const button of this.themeButtons) {
      button.addEventListener('click', () => {
        const mode = button.dataset.themeMode as ThemeMode | undefined;
        if (mode) this.theme.setMode(mode);
      });
    }

    this.reloadButton.addEventListener('click', () => window.location.reload());

    window.addEventListener('keydown', this.onKeyDown);
  }

  // ---------- history ----------

  /**
   * Capture everything a node mutation can touch. The snapshot is cheap: the
   * tree is cloned, while kernel bodies are shared by reference.
   */
  private captureSnapshot(): AppSnapshot {
    return {
      tree: this.tree.snapshot(),
      kernel: this.client.snapshotBodies(),
      selectedNodeId: this.selectedNodeId,
      selectedNodeIds: [...this.selectedNodeIds],
      selectedPrimitiveId: this.selectedPrimitiveId,
      selectedPrimitiveIds: [...this.selectedPrimitiveIds],
      selectedPickId: this.selectedPickId,
      selectedPickIds: [...this.selectedPickIds],
      selectedPickCategory: this.selectedPickCategory,
      picks: this.picks.map((entry) => ({ id: entry.id, pick: entry.pick })),
      viewerSelections: this.viewer.getSelections(),
      folderCounter: this.folderCounter,
      pmRawResults: new Map(this.pmRawResults),
    };
  }

  private commitHistory(before: AppSnapshot): void {
    this.history.push(before);
    this.updateHistoryUI();
  }

  /** Restore a snapshot and rebuild the scene from the restored kernel bodies. */
  private restoreSnapshot(snapshot: AppSnapshot): void {
    this.appearanceSession = null;
    this.tree.restore(snapshot.tree);
    this.client.restoreBodies(snapshot.kernel);
    const restoredSelection = snapshot.selectedNodeIds.filter((id) =>
      Boolean(this.tree.get(id)),
    );
    this.selectedNodeIds = restoredSelection;
    this.selectedNodeId = restoredSelection[0] ?? null;
    this.selectionAnchorId = this.selectedNodeId;
    this.selectedPrimitiveId = snapshot.selectedPrimitiveId;
    this.selectedPrimitiveIds = [...snapshot.selectedPrimitiveIds];
    this.selectedPickId = snapshot.selectedPickId;
    this.selectedPickIds = [...snapshot.selectedPickIds];
    this.selectedPickCategory = snapshot.selectedPickCategory;
    this.folderCounter = snapshot.folderCounter;
    this.pmRawResults = new Map(snapshot.pmRawResults);
    this.picks = snapshot.picks.map((entry) => ({ id: entry.id, pick: entry.pick }));
    this.hover = null;
    this.viewer.clearHoverVisual();

    this.syncScene(false);

    const bodyIds = new Set(this.bodies.keys());
    this.viewer.setSelections(
      snapshot.viewerSelections.filter((pick) => bodyIds.has(pick.bodyId)),
    );
    this.syncReferenceSelection();
    this.updateInspectorStatus();
    this.updateHistoryUI();
  }

  /**
   * A colour input or opacity slider emits many `input` events per drag. The
   * first one opens a session; the matching `change` event commits a single
   * history entry.
   */
  private beginAppearanceSession(node: ScriptNode): void {
    if (this.appearanceSession?.nodeId === node.id) return;
    this.flushAppearanceSession();
    this.appearanceSession = {
      nodeId: node.id,
      beforeColor: node.color,
      beforeOpacity: node.opacity,
      beforePrimitiveColors: { ...node.primitiveColors },
      snapshot: this.captureSnapshot(),
    };
  }

  private flushAppearanceSession(): void {
    const session = this.appearanceSession;
    if (!session) return;
    this.appearanceSession = null;
    const node = this.tree.getScriptNode(session.nodeId);
    if (
      !node ||
      (node.color === session.beforeColor &&
        node.opacity === session.beforeOpacity &&
        sameColorMap(node.primitiveColors, session.beforePrimitiveColors))
    ) {
      return;
    }
    this.commitHistory(session.snapshot);
  }

  private updateHistoryUI(): void {
    this.undoButton.disabled = this.isMutationBlocked() || !this.history.canUndo;
    this.redoButton.disabled = this.isMutationBlocked() || !this.history.canRedo;
    this.updateFileMenu();
  }

  // ---------- nodes ----------

  private openCreateEditor(): void {
    if (!this.ready) {
      this.showToast(t('toast.notReady'));
      return;
    }
    if (this.editor.isOpen || this.isMutationBlocked()) return;
    const parentId = this.tree.creationParent(this.selectedNodeId);
    this.editor.open({
      mode: 'create',
      format: 'js',
      name: '',
      source: SAMPLE_SCRIPT,
      onConfirm: async ({ name, source }) => {
        await this.commitScriptNode(null, 'geometry', name, source, parentId);
      },
    });
  }

  private openCreatePmEditor(): void {
    if (!this.ready) {
      this.showToast(t('toast.notReady'));
      return;
    }
    if (this.editor.isOpen || this.isMutationBlocked()) return;
    const parentId = this.tree.creationParent(this.selectedNodeId);
    this.editor.open({
      mode: 'create',
      format: 'json',
      name: '',
      source: SAMPLE_PM_SCRIPT,
      resolveName: pmSourceName,
      onConfirm: async ({ name, source }) => {
        await this.commitScriptNode(null, 'pm', name, source, parentId);
      },
    });
  }

  private openEditEditor(node: ScriptNode): void {
    if (this.editor.isOpen || this.isMutationBlocked()) return;
    if (node.type === 'reference') {
      this.pickReferenceFile(node);
      return;
    }
    if (node.type === 'three-model') {
      this.pickThreeModelFile(node);
      return;
    }
    if (node.type === 'vtk-model') {
      this.pickVtkModelFile(node);
      return;
    }
    const json =
      node.type === 'pm' || node.type === 'sketch' || node.type === 'jsketch';
    this.editor.open({
      mode: 'edit',
      format: json ? 'json' : 'js',
      jsonKind:
        node.type === 'sketch' || node.type === 'jsketch' ? 'sketch' : 'pm',
      name: node.name,
      source: node.script,
      onConfirm: async ({ name, source }) => {
        await this.commitScriptNode(node, node.type, name, source, node.parentId);
      },
    });
  }

  // ---------- sketches ----------

  /**
   * A face was selected in the viewport or the pick tree while the plane
   * chooser is open: turn it into the candidate sketch plane. The dialog stays
   * open so the user can try another face; the previous choice is kept when a
   * non-planar surface is clicked.
   */
  private observeSketchPlaneSelection(selections: readonly PickResult[]): void {
    if (!this.sketchPlanePicking || !this.sketchPlaneDialog.isOpen) return;
    const face = [...selections].reverse().find((pick) => pick.mode === 'face');
    if (!face || face.mode !== 'face') return;
    const info = face.info;
    if (info.surface !== 'plane' || !info.normal) {
      this.sketchPlaneDialog.setFaceError(t('sketchPlane.faceInvalid'));
      this.showToast(t('toast.sketchFaceInvalid'), 'error');
      this.logPanel.warn(
        'sketch',
        `Face ${face.faceIndex + 1} of ${face.bodyId} is not planar and cannot be a sketch plane`,
      );
      return;
    }
    const plane = createFacePlane(info.center, info.normal);
    const bodyName = this.bodies.get(face.bodyId)?.info.name ?? face.bodyId;
    this.sketchPlaneDialog.setFacePlane(
      plane,
      `${bodyName} · #${face.faceIndex + 1}`,
    );
    this.logPanel.info(
      'sketch',
      `Sketch plane set from face #${face.faceIndex + 1} of "${bodyName}"`,
    );
  }

  /** Pick a face from the current pick-tree selection while the dialog is open. */
  private observeSketchPlanePicks(): void {
    if (!this.sketchPlanePicking) return;
    const picks = this.selectedPickIds
      .map((id) => this.picks.find((entry) => entry.id === id)?.pick)
      .filter((pick): pick is PickResult => Boolean(pick));
    if (picks.length > 0) this.observeSketchPlaneSelection(picks);
  }

  // ---------- display-only section planes ----------

  getClipPlaneDialog(): ClipPlaneDialog {
    return this.clipPlaneDialog;
  }

  getElementAppearanceDialog(): ElementAppearanceDialog {
    return this.elementAppearanceDialog;
  }

  getClipState(): {
    active: boolean;
    planes: ClipPlaneSpec[];
    nodePlanes: Record<string, ClipPlaneSpec[]>;
  } {
    return {
      active: this.clipActive,
      planes: this.clipPlanes.map((plane) => ({
        ...plane,
        origin: [...plane.origin] as Vec3,
        normal: [...plane.normal] as Vec3,
      })),
      nodePlanes: Object.fromEntries(
        [...this.nodeClipPlanes].map(([id, planes]) => [
          id,
          planes.map((plane) => ({ ...plane })),
        ]),
      ),
    };
  }

  private toggleGlobalClipping(): void {
    if (
      !this.ready ||
      this.clipPlaneDialog.isOpen ||
      this.editor.isOpen ||
      this.sketchEditor.isOpen() ||
      this.jsketcherEditor.isOpen
    ) {
      return;
    }
    if (this.clipActive) {
      this.clipActive = false;
      this.viewer.setGlobalClipping(null);
      this.updateClipUI();
      this.logPanel.info('viewer', 'Global section disabled');
      this.showToast(t('toast.clipDisabled'));
      return;
    }
    void this.openClipPlaneDialog({ kind: 'global' });
  }

  private async openClipPlaneDialog(
    target: { kind: 'global' } | { kind: 'node'; nodeId: string },
  ): Promise<void> {
    if (
      !this.ready ||
      this.clipPlaneDialog.isOpen ||
      this.editor.isOpen ||
      this.sketchEditor.isOpen() ||
      this.jsketcherEditor.isOpen
    ) {
      return;
    }
    const node =
      target.kind === 'node' ? this.tree.getScriptNode(target.nodeId) : null;
    if (target.kind === 'node' && !node) return;
    const initial =
      target.kind === 'global'
        ? this.clipPlanes
        : node
          ? this.nodeClipPlanes.get(node.id) ?? []
          : [];
    this.clipPlanePicking = true;
    this.clipPickRestoreMode = this.mode;
    this.setMode('face');
    this.clipFaceHint.hidden = false;
    const planes = await this.clipPlaneDialog.open(
      initial,
      this.viewer.getSceneCenter(),
    );
    this.clipPlanePicking = false;
    this.clipFaceHint.hidden = true;
    this.setMode(this.clipPickRestoreMode);
    if (!planes) return;
    if (target.kind === 'global') {
      this.clipPlanes = planes;
      this.clipActive = true;
      this.viewer.setGlobalClipping(planes);
      this.updateClipUI();
      this.logPanel.info(
        'viewer',
        `Global section enabled with ${planes.length} plane(s)`,
      );
      this.showToast(t('toast.clipEnabled', { count: planes.length }));
      return;
    }
    if (!node) return;
    this.nodeClipPlanes.set(node.id, planes);
    this.viewer.setBodyClipping(node.bodyIds, planes);
    this.updateClipUI();
    this.logPanel.info(
      'viewer',
      `Section enabled for node "${node.name}" with ${planes.length} plane(s)`,
    );
    this.showToast(t('toast.clipNodeEnabled', { name: node.name }));
  }

  private toggleNodeClipping(node: ScriptNode): void {
    const existing = this.nodeClipPlanes.get(node.id);
    if (existing) {
      this.nodeClipPlanes.delete(node.id);
      if (
        node.type === 'three-scene' ||
        node.type === 'three-model' ||
        node.type === 'vtk-model'
      ) {
        this.viewer.setReferenceSceneClipping(node.id, null);
      } else {
        this.viewer.setBodyClipping(node.bodyIds, null);
      }
      this.logPanel.info('viewer', `Section disabled for node "${node.name}"`);
      this.showToast(t('toast.clipNodeDisabled', { name: node.name }));
      return;
    }
    void this.openClipPlaneDialog({ kind: 'node', nodeId: node.id });
  }

  private applyAllNodeClipping(): void {
    for (const [nodeId, planes] of [...this.nodeClipPlanes]) {
      const node = this.tree.getScriptNode(nodeId);
      if (!node) {
        this.nodeClipPlanes.delete(nodeId);
        continue;
      }
      if (
        node.type === 'three-scene' ||
        node.type === 'three-model' ||
        node.type === 'vtk-model'
      ) {
        this.viewer.setReferenceSceneClipping(node.id, planes);
      } else {
        this.viewer.setBodyClipping(node.bodyIds, planes);
      }
    }
  }

  private updateClipUI(): void {
    this.clipButton.classList.toggle('is-active', this.clipActive);
    this.clipButton.setAttribute('aria-pressed', String(this.clipActive));
  }

  /** Add a section plane from a planar face picked in the viewport/tree. */
  private observeClipPlaneSelection(selections: readonly PickResult[]): void {
    if (!this.clipPlanePicking || !this.clipPlaneDialog.isOpen) return;
    const face = [...selections].reverse().find((pick) => pick.mode === 'face');
    if (!face || face.mode !== 'face') return;
    const info = face.info;
    if (info.surface !== 'plane' || !info.normal) {
      this.clipPlaneDialog.setError(t('clip.faceInvalid'));
      this.showToast(t('clip.faceInvalid'), 'error');
      return;
    }
    const plane = createFacePlane(info.center, info.normal);
    const bodyName = this.bodies.get(face.bodyId)?.info.name ?? face.bodyId;
    const label = `${bodyName} · ${t('pick.cat.face')} #${face.faceIndex + 1}`;
    this.clipPlaneDialog.addFacePlane({
      origin: plane.origin,
      normal: plane.normal,
      label,
    });
    this.showToast(t('toast.clipPlaneAdded', { label }));
    this.logPanel.info('viewer', `Section plane added from ${label}`);
  }

  private observeClipPlanePicks(): void {
    if (!this.clipPlanePicking) return;
    const picks = this.selectedPickIds
      .map((id) => this.picks.find((entry) => entry.id === id)?.pick)
      .filter((pick): pick is PickResult => Boolean(pick));
    if (picks.length > 0) this.observeClipPlaneSelection(picks);
  }

  private openElementAppearance(): void {
    const picks = this.appearanceTargetPicks();
    if (picks.length === 0) return;
    const first = picks[0];
    const existing = this.viewer.getPickAppearance(first);
    const nodeColor = this.viewer.getBodyColor(first.bodyId) ?? '#8899aa';
    this.elementAppearanceDialog.open({
      picks,
      color: existing?.color ?? nodeColor,
      opacity: existing?.opacity ?? 1,
      onApply: (color, opacity) => {
        let applied = 0;
        for (const pick of picks) {
          if (this.viewer.setPickAppearance(pick, color, opacity)) applied += 1;
        }
        if (applied > 0) {
          this.logPanel.info(
            'viewer',
            `Element appearance updated for ${applied} selected element(s)`,
          );
          this.showToast(t('elementAppearance.applied'));
        }
      },
      onReset: () => {
        for (const pick of picks) this.viewer.clearPickAppearance(pick);
        this.logPanel.info(
          'viewer',
          `Element appearance restored for ${picks.length} selected element(s)`,
        );
        this.showToast(t('elementAppearance.resetDone'));
      },
    });
  }

  private appearanceTargetPicks(): PickResult[] {
    const viewerSelection = this.viewer.getSelections();
    if (viewerSelection.length > 0) return viewerSelection;
    return this.selectedPickIds
      .map((id) => this.picks.find((entry) => entry.id === id)?.pick)
      .filter((pick): pick is PickResult => Boolean(pick));
  }

  private async openSketchEditor(
    plane: SketchPlane,
    options: {
      mode: 'create' | 'edit';
      node?: SketchNode;
      pmNode?: PmNode;
      document?: SketchDocument;
    },
  ): Promise<void> {
    if (!this.ready || this.editor.isOpen || this.jsketcherEditor.isOpen) return;
    const parentId =
      options.node?.parentId ??
      options.pmNode?.parentId ??
      this.tree.creationParent(this.selectedNodeId);
    const excludeNodeId = options.node?.id ?? options.pmNode?.id ?? null;
    this.sketchTarget = { node: options.node ?? null, parentId };
    this.sketchPmTarget = options.pmNode ?? null;
    this.sketching = true;
    this.updateHistoryUI();
    // Fast mesh fallback so the editor still opens if SMLib rejects the
    // model; the worker outline replaces it before the editor is shown. When
    // "高精度草图投影" is off, keep this fast mesh projection only.
    let projection = this.collectSketchProjection(plane, excludeNodeId);
    if (getSketchHighPrecisionProjection()) {
      const smlibProjection = await this.collectSketchProjectionWithSmlib(
        plane,
        excludeNodeId,
      );
      if (
        smlibProjection &&
        (smlibProjection.lines.length > 0 || projection.lines.length === 0)
      ) {
        projection = smlibProjection;
      }
    }
    this.sketchCameraPose = this.viewer.getCameraPose();
    this.viewer.setViewDirection(plane.normal, plane.yAxis);
    this.updateHistoryUI();
    this.setTopbarSketchMode(true);
    this.sketchEditor.open({
      plane,
      name: options.pmNode?.name ?? options.node?.name ?? t('sketch.defaultName', {
        n: this.nextSketchNumber(),
      }),
      document: options.document,
      mode: options.mode,
      projection,
    });
    this.logPanel.info(
      'sketch',
      `${options.mode === 'create' ? 'Creating' : 'Editing'} sketch on the ${plane.type.toUpperCase()} plane` +
        ` (${projection.source ?? 'mesh'} projection: ${projection.lines.length} line(s), ${projection.points.length} point(s)` +
        `${projection.truncated ? ', truncated' : ''})`,
    );
  }

  /** Open the sketch embedded in a PlanegcsScript PM node. */
  private openPlanegcsSketch(pmNode: PmNode): void {
    if (!this.ready || this.editor.isOpen || this.isMutationBlocked()) return;
    let document: SketchDocument;
    try {
      const featureTree = parsePmFeatureTree(pmNode.script, pmNode.id, pmNode.name);
      const root = featureTree.roots[0];
      if (!root || root.creatorType !== 'PlanegcsScript') {
        throw new Error('The PM node root is not a PlanegcsScript operator');
      }
      const source = root.feature.geometry.parameters?.script;
      const text =
        typeof source === 'string'
          ? source
          : source && typeof source === 'object' && !Array.isArray(source)
            ? JSON.stringify(source)
            : '';
      if (!text.trim()) {
        throw new Error('The PlanegcsScript node has no embedded sketch script');
      }
      document = parseSketchScript(text);
    } catch (error) {
      const message = this.client.describeError(error);
      this.showToast(t('tree.sketchError', { message }), 'error');
      this.logPanel.fail(
        'sketch',
        error,
        `Embedded sketch of PM node "${pmNode.name}" could not be opened`,
      );
      return;
    }
    void this.openSketchEditor(document.plane, {
      mode: 'edit',
      document,
      pmNode,
    });
  }

  /**
   * Project the visible model edges and vertices onto the sketch plane so the
   * sketcher can draw against them. The source bodies are never modified; the
   * editor can turn selected reference edges into fixed construction geometry
   * when they should participate in constraints.
   */
  private collectSketchProjection(
    plane: SketchPlane,
    excludeNodeId: string | null,
  ): SketchProjection {
    const lines: SketchProjection['lines'] = [];
    const points: SketchProjection['points'] = [];
    const MAX_SEGMENTS = 30000;
    let segments = 0;
    let truncated = false;
    const visit = (nodeId: string): void => {
      const node = this.tree.get(nodeId);
      if (!node) return;
      if (node.type === 'folder') {
        for (const child of this.tree.children(node.id)) visit(child.id);
        return;
      }
      if (node.id === excludeNodeId || !this.tree.effectivelyVisible(node)) return;
      for (const bodyId of node.bodyIds) {
        if (node.primitiveVisible[bodyId] === false) continue;
        const body = this.bodies.get(bodyId);
        if (!body) continue;
        for (const edge of body.edges) {
          const count = Math.floor(edge.points.length / 3);
          if (count < 2) continue;
          if (segments >= MAX_SEGMENTS) {
            truncated = true;
            continue;
          }
          const projected = new Float32Array(count * 2);
          for (let index = 0; index < count; index += 1) {
            const point: [number, number, number] = [
              edge.points[index * 3],
              edge.points[index * 3 + 1],
              edge.points[index * 3 + 2],
            ];
            const local = worldPointToPlane(plane, point);
            projected[index * 2] = local.x;
            projected[index * 2 + 1] = local.y;
          }
          lines.push({
            id: `ref-${lines.length}`,
            points: projected,
            bodyId,
          });
          segments += count - 1;
        }
        for (const vertex of body.vertices) {
          const local = worldPointToPlane(plane, vertex.point);
          points.push({ x: local.x, y: local.y, bodyId });
        }
      }
    };
    for (const root of this.tree.roots()) visit(root.id);
    return { lines, points, truncated, source: 'mesh' };
  }

  /** Visible bodies with faces that should appear in the sketch reference. */
  private collectVisibleProjectionBodyIds(excludeNodeId: string | null): string[] {
    const ids: string[] = [];
    const visit = (nodeId: string): void => {
      const node = this.tree.get(nodeId);
      if (!node) return;
      if (node.type === 'folder') {
        for (const child of this.tree.children(node.id)) visit(child.id);
        return;
      }
      if (node.id === excludeNodeId || !this.tree.effectivelyVisible(node)) return;
      for (const bodyId of node.bodyIds) {
        if (node.primitiveVisible[bodyId] === false) continue;
        const body = this.bodies.get(bodyId);
        if (body && body.info.faceCount > 0) ids.push(bodyId);
      }
    };
    for (const root of this.tree.roots()) visit(root.id);
    return ids;
  }

  /**
   * Project the visible bodies onto the sketch plane with SMLib's hidden-line
   * outline, matching the engineering-drawing engine. Returns null when there
   * is nothing to project or the worker fails, so the caller can fall back to
   * the mesh projection.
   */
  private async collectSketchProjectionWithSmlib(
    plane: SketchPlane,
    excludeNodeId: string | null,
  ): Promise<SketchProjection | null> {
    const bodyIds = this.collectVisibleProjectionBodyIds(excludeNodeId);
    if (bodyIds.length === 0) return null;
    let data: Uint8Array;
    try {
      data = this.client.exportBodies(bodyIds, 'brep');
    } catch (error) {
      this.logPanel.debug(
        'sketch',
        `SMLib sketch projection skipped (BREP export failed): ${this.client.describeError(error)}`,
      );
      return null;
    }
    try {
      const projection = await this.sketchProjectionWorker.project({
        data,
        plane,
        maxSegments: 30000,
      });
      const visible = projection.lines.filter((line) => !line.hidden).length;
      const hidden = projection.lines.length - visible;
      this.logPanel.debug(
        'sketch',
        `SMLib outline projection: ${visible} visible / ${hidden} hidden line(s), ${projection.points.length} point(s)` +
          `${projection.truncated ? ' (truncated)' : ''}`,
      );
      return projection;
    } catch (error) {
      this.logPanel.debug(
        'sketch',
        `SMLib sketch projection failed; using mesh fallback: ${this.client.describeError(error)}`,
      );
      return null;
    }
  }

  private nextSketchNumber(): number {
    this.sketchCounter += 1;
    return this.sketchCounter;
  }

  private openSketchNodeById(id: string): void {
    const node = this.tree.getScriptNode(id);
    if (!node || node.type !== 'sketch') return;
    if (this.editor.isOpen || this.sketchEditor.isOpen() || this.isMutationBlocked()) {
      return;
    }
    let document: SketchDocument;
    try {
      document = parseSketchScript(node.script);
    } catch (error) {
      const message = this.client.describeError(error);
      this.showToast(t('tree.sketchError', { message }), 'error');
      this.logPanel.fail('sketch', error, `Sketch node "${node.name}" could not be opened`);
      return;
    }
    void this.openSketchEditor(document.plane, { mode: 'edit', node, document });
  }

  /** The sketch editor's Finish action: commit through the normal node path. */
  private async commitSketchEditorResult(result: SketchEditorFinish): Promise<void> {
    const pmTarget = this.sketchPmTarget;
    if (pmTarget) {
      const current = this.tree.getScriptNode(pmTarget.id);
      if (!current || current.type !== 'pm') {
        throw new PmFeatureError('collection', t('tree.sketchError', {
          message: 'PM node no longer exists',
        }));
      }
      const featureTree = parsePmFeatureTree(current.script, current.id, current.name);
      const document = featureTree.document;
      const root = document.features[0];
      if (!root || root.geometry.creator_type !== 'PlanegcsScript') {
        throw new PmFeatureError('feature', t('tree.sketchError', {
          message: 'The PM node root is not a PlanegcsScript operator',
        }));
      }
      const parameters = root.geometry.parameters ?? {};
      parameters.script = JSON.parse(serializeSketchDocument(result.document));
      root.geometry.parameters = parameters;
      // The editor is still open; lift the mutation guard for the sync itself.
      this.sketching = false;
      try {
        await this.applyFeatureDocument(
          current,
          document,
          null,
          'toast.pmSketchUpdated',
        );
      } catch (error) {
        this.sketching = true;
        throw error;
      }
      this.logPanel.info(
        'sketch',
        `Synced embedded sketch into PlanegcsScript PM node "${current.name}"`,
      );
      return;
    }

    const target = this.sketchTarget;
    const node = target?.node ?? null;
    const parentId = node?.parentId ?? target?.parentId ?? null;
    const script = serializeSketchDocument(result.document);
    // The editor is still open; lift the mutation guard for the commit itself.
    this.sketching = false;
    try {
      await this.commitScriptNode(node, 'sketch', result.name, script, parentId);
    } catch (error) {
      this.sketching = true;
      throw error;
    }
  }

  private onSketchEditorClosed(): void {
    this.sketching = false;
    this.sketchTarget = null;
    this.sketchPmTarget = null;
    this.setTopbarSketchMode(false);
    if (this.sketchCameraPose) {
      this.viewer.setCameraPose(this.sketchCameraPose);
      this.sketchCameraPose = null;
    }
    this.updateHistoryUI();
    this.renderPanels();
  }

  /** Create the PlanegcsScript PM operator node that consumes this sketch. */
  private async generatePmFromSketch(node: SketchNode): Promise<void> {
    if (this.isMutationBlocked() || this.editor.isOpen) return;
    let document: SketchDocument;
    try {
      document = parseSketchScript(node.script);
    } catch (error) {
      const message = this.client.describeError(error);
      this.showToast(t('tree.sketchError', { message }), 'error');
      return;
    }
    const name = `${node.name} PM`;
    try {
      const script = buildPlanegcsOperatorDocument(name, document);
      await this.commitScriptNode(null, 'pm', name, script, node.parentId);
      this.showToast(t('toast.sketchPmCreated', { name }));
      this.logPanel.info(
        'sketch',
        `Generated a PM node "${name}" from sketch "${node.name}"`,
      );
    } catch (error) {
      const message = this.pmErrorMessage(error);
      this.showToast(t('toast.sketchPmFailed', { message }), 'error');
      this.logPanel.fail('sketch', error, `PM node generation for sketch "${node.name}" failed`);
    }
  }

  /** Create the JsketcherScript PM operator node that consumes this sketch. */
  private async generatePmFromJsketcher(node: JsketcherNode): Promise<void> {
    if (this.isMutationBlocked() || this.editor.isOpen) return;
    let document: JsketcherSketch;
    try {
      document = parseJsketcherSketch(node.script);
    } catch (error) {
      const message = this.client.describeError(error);
      this.showToast(t('tree.sketchError', { message }), 'error');
      this.logPanel.fail(
        'sketch',
        error,
        `JSketcher sketch "${node.name}" could not be converted`,
      );
      return;
    }
    const name = `${node.name} PM`;
    try {
      const script = buildJsketcherOperatorDocument(name, document);
      await this.commitScriptNode(null, 'pm', name, script, node.parentId);
      this.showToast(t('toast.sketchPmCreated', { name }));
      this.logPanel.info(
        'sketch',
        `Generated a PM node "${name}" from JSketcher sketch "${node.name}"`,
      );
    } catch (error) {
      const message = this.pmErrorMessage(error);
      this.showToast(t('toast.sketchPmFailed', { message }), 'error');
      this.logPanel.fail(
        'sketch',
        error,
        `PM node generation for JSketcher sketch "${node.name}" failed`,
      );
    }
  }

  /** Cache key that lets `syncScene` keep an already-built ThreeScene group. */
  private threeSceneCacheKey(
    scale: number,
    upAxis: 'y' | 'z',
    script: string,
  ): string {
    return `${scale}\u0000${upAxis}\u0000${script}`;
  }

  /**
   * Keep the Viewer's ThreeScene and ThreeModel reference groups in sync with
   * the geometry tree. ThreeScene nodes build synchronously; model files load
   * asynchronously through the three.js loader ecosystem. Removed nodes detach
   * and dispose their groups (geometries, materials, textures and mixers).
   */
  private reconcileReferenceScenes(): void {
    const active = new Set<string>();
    for (const node of this.allScriptNodes()) {
      if (node.type === 'three-scene') {
        active.add(node.id);
        const key = this.threeSceneCacheKey(
          node.threeScale,
          node.threeUpAxis,
          node.script,
        );
        let existing = this.viewer.getReferenceScene(node.id);
        const matches =
          existing &&
          existing.group.userData.mclSceneKind === 'three-scene' &&
          existing.group.userData.mclSceneKey === key;
        if (existing && !matches) {
          this.viewer.detachReferenceScene(node.id);
          existing.dispose();
          existing = null;
        }
        if (!matches) {
          try {
            const reference = createThreeReferenceScene(node.script, {
              scale: node.threeScale,
              upAxis: node.threeUpAxis,
            });
            reference.group.userData.mclSceneKind = 'three-scene';
            reference.group.userData.mclSceneKey = key;
            const previous = this.viewer.attachReferenceScene(node.id, reference);
            if (previous && previous !== reference) previous.dispose();
          } catch (error) {
            this.logPanel.warn(
              'three',
              `ThreeScene node "${node.name}" could not be rendered: ${
                error instanceof Error ? error.message : String(error)
              }`,
            );
          }
        }
      } else if (node.type === 'three-model') {
        active.add(node.id);
        let existing = this.viewer.getReferenceScene(node.id);
        const matches =
          existing &&
          existing.group.userData.mclSceneKind === 'three-model' &&
          existing.group.userData.mclModelSource === node.script;
        if (existing && !matches) {
          this.viewer.detachReferenceScene(node.id);
          existing.dispose();
          existing = null;
        }
        if (!matches) {
          const pending = this.pendingThreeModelLoads.get(node.id);
          if (!pending || pending.source !== node.script) {
            this.startThreeModelLoad(node);
          }
        }
      } else if (node.type === 'vtk-model') {
        active.add(node.id);
        let existing = this.viewer.getReferenceScene(node.id);
        const matches =
          existing &&
          existing.group.userData.mclSceneKind === 'vtk-model' &&
          existing.group.userData.mclModelSource === node.script;
        if (existing && !matches) {
          this.viewer.detachReferenceScene(node.id);
          existing.dispose();
          existing = null;
        }
        if (!matches) {
          try {
            const reference = loadVtkModelReference(node.script);
            reference.group.userData.mclSceneKind = 'vtk-model';
            reference.group.userData.mclModelSource = node.script;
            const previous = this.viewer.attachReferenceScene(node.id, reference);
            if (previous && previous !== reference) previous.dispose();
            for (const warning of reference.stats.warnings) {
              this.logPanel.warn('three', warning);
            }
          } catch (error) {
            this.logPanel.warn(
              'three',
              `VTK reference model node "${node.name}" could not be rendered: ${
                error instanceof Error ? error.message : String(error)
              }`,
            );
          }
        }
      }
    }
    for (const [id] of [...this.pendingThreeModelLoads]) {
      if (!active.has(id)) this.pendingThreeModelLoads.delete(id);
    }
    for (const [id, reference] of this.viewer.getReferenceScenes()) {
      if (active.has(id)) continue;
      this.viewer.detachReferenceScene(id);
      reference.dispose();
    }
  }

  /** Start one asynchronous model-file load and attach it when it resolves. */
  private startThreeModelLoad(node: ThreeModelNode): void {
    const token = ++this.threeModelLoadSequence;
    const source = node.script;
    const nodeId = node.id;
    this.pendingThreeModelLoads.set(nodeId, { token, source });
    void loadThreeModelReference(source)
      .then((reference) => {
        const pending = this.pendingThreeModelLoads.get(nodeId);
        const current = this.tree.getScriptNode(nodeId);
        if (
          !pending ||
          pending.token !== token ||
          !current ||
          current.type !== 'three-model' ||
          current.script !== source
        ) {
          reference.dispose();
          return;
        }
        this.pendingThreeModelLoads.delete(nodeId);
        reference.group.userData.mclSceneKind = 'three-model';
        reference.group.userData.mclModelSource = source;
        const previous = this.viewer.attachReferenceScene(nodeId, reference);
        if (previous && previous !== reference) previous.dispose();
        for (const warning of reference.stats.warnings) {
          this.logPanel.warn('three', warning);
        }
        this.logPanel.info(
          'three',
          `Loaded reference model "${current.name}" (${reference.stats.meshCount} mesh(es))`,
        );
        this.refreshBodyAppearance();
        this.renderPanels();
        this.updateEmptyState();
        if (this.selectedNodeId === nodeId) this.viewer.fit(true);
      })
      .catch((error: unknown) => {
        const pending = this.pendingThreeModelLoads.get(nodeId);
        if (!pending || pending.token !== token) return;
        this.pendingThreeModelLoads.delete(nodeId);
        const current = this.tree.getScriptNode(nodeId);
        if (!current || current.type !== 'three-model') return;
        this.logPanel.warn(
          'three',
          `Reference model "${current.name}" could not be loaded: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
        this.renderPanels();
      });
  }

  /**
   * Create or update a script node. JS scripts execute synchronously; PM
   * scripts call the remote service and then decode every BREP document
   * cooperatively, so the page keeps painting and only conflicting mutations
   * are blocked. New bodies are published atomically at the end, so a failure
   * or cancellation leaves the previous node and bodies untouched.
   */
  private async commitScriptNode(
    node: ScriptNode | null,
    type: ScriptNode['type'],
    name: string,
    source: string,
    parentId: string | null,
    prepared?: EvaluatedNodeScript,
    options: {
      pmServiceUrl?: string | null;
      threeScale?: number;
      threeUpAxis?: 'y' | 'z';
      forceEvaluate?: boolean;
    } = {},
  ): Promise<EvaluatedNodeScript | null> {
    if (this.isMutationBlocked()) {
      throw new Error(t(this.pmEvaluation ? 'toast.pmBusy' : 'toast.notReady'));
    }

    const pmService =
      type === 'pm'
        ? resolvePmServiceForScript(
            source,
            options.pmServiceUrl ??
              (node?.type === 'pm' ? node.serviceUrl : null),
          )
        : null;
    const threeScale =
      options.threeScale ??
      (node?.type === 'three-scene' ? node.threeScale : undefined) ??
      1;
    const threeUpAxis: 'y' | 'z' =
      options.threeUpAxis ??
      (node?.type === 'three-scene' ? node.threeUpAxis : undefined) ??
      'y';
    const kind =
      type === 'pm'
        ? 'pm'
        : type === 'sketch' || type === 'jsketch'
          ? 'sketch'
          : type === 'reference'
            ? 'reference'
            : type === 'three-scene' || type === 'three-model' || type === 'vtk-model'
              ? 'three'
              : 'script';
    this.logPanel.debug(
      kind,
      `${node ? 'Updating' : 'Creating'} ${type} node "${name}"`,
    );

    // With auto-execute off, editing an existing PM node only writes the new
    // script. Bodies are replaced later from the PM node's context menu.
    if (type === 'pm' && node?.type === 'pm' && !getPmAutoExecute() && !options.forceEvaluate) {
      this.flushAppearanceSession();
      const before = this.captureSnapshot();
      node.name = name;
      node.script = source;
      node.serviceUrl = pmService?.url ?? node.serviceUrl;
      this.syncScene(false);
      this.showToast(t('toast.pmScriptSaved'));
      this.commitHistory(before);
      this.logPanel.info('pm', `Saved script for node "${name}" (auto-execute is off)`);
      return null;
    }

    const evaluation =
      type === 'pm' && !prepared ? this.beginPmEvaluation(name) : null;
    const task = evaluation?.task;
    if (!evaluation) {
      this.busy = true;
      this.updateHistoryUI();
    }
    let pendingReference: ThreeReferenceScene | null = null;
    try {
      const onProgress = (progress: PmEvaluationProgress): void =>
        this.updatePmEvaluationProgress(progress);
      const evaluated =
        prepared ??
        (await this.evaluateNodeScript(
          type,
          source,
          task,
          onProgress,
          name,
          pmService?.url ?? null,
          { threeScale, threeUpAxis },
        ));
      pendingReference = evaluated.threeScene ?? null;
      const sceneStats = pendingReference?.stats ?? null;
      task?.throwIfCancelled();
      this.flushAppearanceSession();
      const before = this.captureSnapshot();
      const created = await this.registerEvaluatedBodies(
        type,
        evaluated,
        task,
        onProgress,
      );

      if (node) {
        const previous = [...node.bodyIds];
        node.name = name;
        node.script = source;
        node.bodyIds = created;
        node.primitiveVisible = Object.fromEntries(created.map((id) => [id, true]));
        if (node.type === 'pm') {
          node.serviceUrl = pmService?.url ?? node.serviceUrl ?? null;
          node.pmPrimitiveColors = this.pmPrimitiveColorMap(evaluated);
        }
        if (node.type === 'three-scene') {
          node.threeScale = threeScale;
          node.threeUpAxis = threeUpAxis;
          if (pendingReference) {
            pendingReference.group.userData.mclSceneKind = 'three-scene';
            pendingReference.group.userData.mclSceneKey = this.threeSceneCacheKey(
              threeScale,
              threeUpAxis,
              source,
            );
            const previousScene = this.viewer.attachReferenceScene(
              node.id,
              pendingReference,
            );
            if (previousScene && previousScene !== pendingReference) {
              previousScene.dispose();
            }
            evaluated.threeScene = undefined;
            pendingReference = null;
          }
        } else if (node.type === 'three-model' || node.type === 'vtk-model') {
          if (pendingReference) {
            pendingReference.group.userData.mclSceneKind = node.type;
            pendingReference.group.userData.mclModelSource = source;
            // The freshly loaded reference replaces any in-flight background
            // load for the previous script so reconcile does not reload it.
            if (node.type === 'three-model') {
              this.pendingThreeModelLoads.delete(node.id);
            }
            const previousScene = this.viewer.attachReferenceScene(
              node.id,
              pendingReference,
            );
            if (previousScene && previousScene !== pendingReference) {
              previousScene.dispose();
            }
            evaluated.threeScene = undefined;
            pendingReference = null;
          }
        }
        for (const bodyId of previous) this.client.remove(bodyId);
        if (type === 'pm') {
          this.rememberPmResults(node.id, evaluated.rawPmPrimitives);
        }

        if (this.selectedPrimitiveId && previous.includes(this.selectedPrimitiveId)) {
          this.selectedPrimitiveId = created[0] ?? null;
          this.selectedPrimitiveIds = this.selectedPrimitiveId
            ? [this.selectedPrimitiveId]
            : [];
        }
        this.syncScene(false);
        this.renderPanels();
        this.showToast(
          type === 'pm'
            ? t('toast.pmUpdated')
            : type === 'jsketch'
              ? t('toast.jsketchUpdated', { name })
              : type === 'sketch'
                ? t('toast.sketchUpdated', { name })
                : type === 'reference'
                  ? t('toast.referenceUpdated', { name })
                  : type === 'three-scene'
                    ? t('toast.threeSceneUpdated', { name })
                    : type === 'three-model'
                      ? t('toast.threeModelUpdated', { name })
                      : type === 'vtk-model'
                        ? t('toast.vtkModelUpdated', { name })
                        : t('toast.nodeUpdated'),
        );
      } else {
        const createdNode =
          type === 'pm'
            ? this.tree.createPm(
                name,
                parentId,
                source,
                created,
                undefined,
                pmService?.url ?? null,
              )
            : type === 'jsketch'
              ? this.tree.createJsketcher(name, parentId, source, created)
              : type === 'sketch'
                ? this.tree.createSketch(name, parentId, source, created)
                : type === 'reference'
                  ? this.tree.createReference(name, parentId, source, created)
                  : type === 'three-scene'
                    ? this.tree.createThreeScene(
                        name,
                        parentId,
                        source,
                        undefined,
                        threeScale,
                        threeUpAxis,
                      )
                    : type === 'three-model'
                      ? this.tree.createThreeModel(name, parentId, source)
                      : type === 'vtk-model'
                        ? this.tree.createVtkModel(name, parentId, source)
                        : this.tree.createGeometry(name, parentId, source, created);
        if (createdNode.type === 'pm') {
          createdNode.pmPrimitiveColors = this.pmPrimitiveColorMap(evaluated);
          this.rememberPmResults(createdNode.id, evaluated.rawPmPrimitives);
        }
        if (createdNode.type === 'three-scene' && pendingReference) {
          pendingReference.group.userData.mclSceneKind = 'three-scene';
          pendingReference.group.userData.mclSceneKey = this.threeSceneCacheKey(
            threeScale,
            threeUpAxis,
            source,
          );
          this.viewer.attachReferenceScene(createdNode.id, pendingReference);
          evaluated.threeScene = undefined;
          pendingReference = null;
        } else if (
          (createdNode.type === 'three-model' || createdNode.type === 'vtk-model') &&
          pendingReference
        ) {
          pendingReference.group.userData.mclSceneKind = createdNode.type;
          pendingReference.group.userData.mclModelSource = source;
          if (createdNode.type === 'three-model') {
            this.pendingThreeModelLoads.delete(createdNode.id);
          }
          this.viewer.attachReferenceScene(createdNode.id, pendingReference);
          evaluated.threeScene = undefined;
          pendingReference = null;
        }
        this.tree.expandAncestors(createdNode.id);
        this.applyNodeSelection([createdNode.id]);
        this.clearSubSelections();
        this.syncScene(true);
        this.renderPanels();
        this.showToast(
          type === 'pm'
            ? t('toast.pmCreated')
            : type === 'jsketch'
              ? t('toast.jsketchCreated', { name })
              : type === 'sketch'
                ? t('toast.sketchCreated', { name })
                : type === 'reference'
                  ? t('toast.referenceCreated', { name })
                  : type === 'three-scene'
                    ? t('toast.threeSceneCreated', { name })
                    : type === 'three-model'
                      ? t('toast.threeModelCreated', { name })
                      : type === 'vtk-model'
                        ? t('toast.vtkModelCreated', { name })
                        : t('toast.nodeCreated'),
        );
      }
      this.commitHistory(before);
      this.logPanel.info(
        kind,
        `${node ? 'Updated' : 'Created'} ${type} node "${name}" (${
          type === 'three-scene' || type === 'three-model' || type === 'vtk-model'
            ? `${sceneStats?.meshCount ?? 0} mesh(es)`
            : `${created.length} bodies`
        })`,
      );
      return evaluated;
    } catch (error) {
      if (pendingReference) {
        pendingReference.dispose();
        pendingReference = null;
      }
      if (isPmCancelledError(error)) {
        this.logPanel.info(
          kind,
          `Evaluation of ${type} node "${name}" cancelled; previous bodies kept`,
        );
        this.showToast(t('toast.pmCancelled'));
        throw error;
      }
      this.logPanel.fail(
        kind,
        error,
        `${node ? 'Update' : 'Create'} of ${type} node "${name}" failed`,
      );
      throw error;
    } finally {
      if (evaluation) this.endPmEvaluation(evaluation);
      else this.busy = false;
      this.updateHistoryUI();
    }
  }

  private async evaluateNodeScript(
    type: ScriptNode['type'],
    source: string,
    task?: CooperativeTask,
    onProgress?: (progress: PmEvaluationProgress) => void,
    name = 'Sketch',
    pmServiceUrl?: string | null,
    threeOptions: { threeScale?: number; threeUpAxis?: 'y' | 'z' } = {},
  ): Promise<EvaluatedNodeScript> {
    if (type === 'three-scene') {
      const reference = createThreeReferenceScene(source, {
        scale: threeOptions.threeScale ?? 1,
        upAxis: threeOptions.threeUpAxis ?? 'y',
      });
      return {
        primitives: [],
        pmPrimitives: [],
        rawPmPrimitives: [],
        pmResult: null,
        threeScene: reference,
      };
    }
    if (type === 'three-model') {
      const reference = await loadThreeModelReference(source);
      return {
        primitives: [],
        pmPrimitives: [],
        rawPmPrimitives: [],
        pmResult: null,
        threeScene: reference,
      };
    }
    if (type === 'vtk-model') {
      const reference = loadVtkModelReference(source);
      return {
        primitives: [],
        pmPrimitives: [],
        rawPmPrimitives: [],
        pmResult: null,
        threeScene: reference,
      };
    }
    if (type === 'geometry') {
      return {
        primitives: await runModelingScriptAsync(source, this.client.occ, {
          readBrep: (brep) => this.client.readBrep(brep),
        }),
        pmPrimitives: [],
        rawPmPrimitives: [],
        pmResult: null,
      };
    }
    if (type === 'reference') {
      const reference = parseReferenceScript(source);
      const bytes = decodeReferenceData(reference);
      const shape = this.client.readReferenceModel(bytes, reference.format);
      return {
        primitives: [{ name, shape }],
        pmPrimitives: [],
        rawPmPrimitives: [],
        pmResult: null,
      };
    }
    if (type === 'sketch') {
      const document = parseSketchScript(source);
      const shape = this.client.buildSketchShape(document);
      return {
        primitives: [{ name, shape }],
        pmPrimitives: [],
        rawPmPrimitives: [],
        pmResult: null,
      };
    }
    if (type === 'jsketch') {
      const document = parseJsketcherSketch(source);
      if (jsketcherCurveCount(document) === 0) {
        // An empty sketch is still a valid node; it simply owns no body.
        return {
          primitives: [],
          pmPrimitives: [],
          rawPmPrimitives: [],
          pmResult: null,
        };
      }
      try {
        const shape = this.client.buildSketchShape(
          jsketcherToSketchDocument(document, jsketcherPlane(document)),
        );
        return {
          primitives: [{ name, shape }],
          pmPrimitives: [],
          rawPmPrimitives: [],
          pmResult: null,
        };
      } catch (error) {
        if (error instanceof JsketcherError && error.code === 'geometry') {
          return {
            primitives: [],
            pmPrimitives: [],
            rawPmPrimitives: [],
            pmResult: null,
          };
        }
        throw error;
      }
    }

    const service = resolvePmServiceForScript(source, pmServiceUrl);
    if (!service) {
      throw new PmClientError(
        'service',
        'No PM service is configured. Add one in the PM services panel first.',
      );
    }
    const endpoint = getPmServiceEndpoint(service.url, '/api/v1/pm/evaluate');
    onProgress?.({ phase: 'request', current: 0, total: 0 });
    let result;
    try {
      result = await runPmScript(source, {
        ...(task ? { signal: task.signal } : {}),
        serviceUrl: service.url,
      });
    } catch (error) {
      if (isPmCancelledError(error)) throw error;
      throw new Error(this.pmErrorMessage(error, endpoint));
    }
    if (task) task.throwIfCancelled();

    // BREP decoding (and tessellation) happens in `registerEvaluatedBodies`
    // cooperatively; this stage only carries the service payload.
    return {
      primitives: [],
      pmPrimitives: result.primitives,
      rawPmPrimitives: result.rawPrimitives,
      pmResult: result,
    };
  }

  /**
   * Turn evaluated primitives into registered bodies. PM bodies are built into
   * a detached list first and published in one `commitBodies` call, so a
   * failure or cancellation never leaves half a node behind.
   */
  private async registerEvaluatedBodies(
    type: ScriptNode['type'],
    evaluated: EvaluatedNodeScript,
    task?: CooperativeTask,
    onProgress?: (progress: PmEvaluationProgress) => void,
  ): Promise<string[]> {
    if (type === 'three-scene' || type === 'three-model' || type === 'vtk-model') return [];
    if (
      type === 'geometry' ||
      type === 'reference' ||
      type === 'sketch' ||
      type === 'jsketch'
    ) {
      return this.registerPrimitives(evaluated.primitives);
    }

    const built = await this.buildPmBodies(evaluated, task, onProgress);
    const total = evaluated.pmPrimitives.length;
    if (task) await task.step(true);
    onProgress?.({ phase: 'commit', current: total, total });
    return this.client.commitBodies(built);
  }

  /**
   * Decode and tessellate PM primitives into detached bodies without adding
   * them to the kernel body table. `registerEvaluatedBodies` commits them;
   * `pm_snapshot` only mounts them in the viewer for one capture.
   */
  private async buildPmBodies(
    evaluated: EvaluatedNodeScript,
    task?: CooperativeTask,
    onProgress?: (progress: PmEvaluationProgress) => void,
  ): Promise<BuiltBody[]> {
    const total = evaluated.pmPrimitives.length;
    if (task) await task.yieldNow();
    const built: BuiltBody[] = [];
    const checkpoint = task ? () => task.step() : undefined;
    for (let index = 0; index < evaluated.pmPrimitives.length; index += 1) {
      const primitive = evaluated.pmPrimitives[index];
      onProgress?.({ phase: 'decode', current: index, total, name: primitive.name });
      if (task) await task.step(true);

      let shape: any;
      try {
        shape = this.client.readBrep(primitive.brep);
      } catch (error) {
        const detail = this.client.describeError(error);
        throw new Error(t('pm.error.brep', { name: primitive.name, message: detail }));
      }
      if (task) await task.step(true);

      built.push(await this.client.createBodyAsync(shape, primitive.name, checkpoint));
      onProgress?.({ phase: 'decode', current: index + 1, total, name: primitive.name });
    }
    return built;
  }

  private rememberPmResults(nodeId: string, results: PmRawPrimitive[]): void {
    this.pmRawResults.set(nodeId, [...results]);
  }

  /**
   * Convert the service colours of the evaluated primitives into the same
   * 0-based index map used by per-primitive user overrides. Primitives without
   * a valid colour (or without BREP) simply have no entry and fall back to the
   * node colour.
   */
  private pmPrimitiveColorMap(
    evaluated: EvaluatedNodeScript,
  ): Record<string, string> {
    const colors: Record<string, string> = {};
    evaluated.pmPrimitives.forEach((primitive, index) => {
      if (primitive.color) colors[String(index)] = pmRgbToHex(primitive.color);
    });
    return colors;
  }

  private registerPrimitives(primitives: ScriptPrimitive[]): string[] {
    const created: string[] = [];
    try {
      for (const primitive of primitives) {
        created.push(this.client.createBody(primitive.shape, primitive.name).info.id);
      }
    } catch (error) {
      for (const bodyId of created) this.client.remove(bodyId);
      throw error;
    }
    return created;
  }

  // ---------- pm execution and feature-tree editing ----------

  /** Re-evaluate a PM node's current script and replace its BREP bodies. */
  private async executePmNode(node: PmNode): Promise<void> {
    if (!this.ready || this.isMutationBlocked() || this.editor.isOpen) return;
    const evaluation = this.beginPmEvaluation(node.name);
    const task = evaluation.task;
    const started = performance.now();
    const service = resolvePmServiceForScript(node.script, node.serviceUrl);
    this.logPanel.info(
      'pm',
      `Evaluating node "${node.name}" at ${
        service ? getPmServiceEndpoint(service.url, '/api/v1/pm/evaluate') : 'no PM service'
      }`,
    );
    try {
      const onProgress = (progress: PmEvaluationProgress): void =>
        this.updatePmEvaluationProgress(progress);
      const evaluated = await this.evaluateNodeScript(
        'pm',
        node.script,
        task,
        onProgress,
        node.name,
        service?.url ?? null,
      );
      // The node may have been deleted while the service was running.
      if (this.tree.get(node.id) !== node) return;
      task.throwIfCancelled();

      this.flushAppearanceSession();
      const before = this.captureSnapshot();
      const created = await this.registerEvaluatedBodies('pm', evaluated, task, onProgress);
      const previous = [...node.bodyIds];
      node.bodyIds = created;
      node.serviceUrl = service?.url ?? node.serviceUrl;
      node.primitiveVisible = Object.fromEntries(created.map((id) => [id, true]));
      node.pmPrimitiveColors = this.pmPrimitiveColorMap(evaluated);
      for (const bodyId of previous) this.client.remove(bodyId);
      this.rememberPmResults(node.id, evaluated.rawPmPrimitives);
      if (this.selectedPrimitiveId && previous.includes(this.selectedPrimitiveId)) {
        this.selectedPrimitiveId = created[0] ?? null;
        this.selectedPrimitiveIds = this.selectedPrimitiveId
          ? [this.selectedPrimitiveId]
          : [];
      }
      this.syncScene(false);
      this.commitHistory(before);
      this.showToast(t('toast.pmExecuted'));
      this.logPanel.info(
        'pm',
        `Node "${node.name}" evaluated in ${Math.round(performance.now() - started)} ms ` +
          `(${created.length} bodies, ${evaluated.rawPmPrimitives.length} raw primitives)`,
      );
    } catch (error) {
      if (isPmCancelledError(error)) {
        this.logPanel.info(
          'pm',
          `Evaluation of node "${node.name}" cancelled; previous bodies kept`,
        );
        this.showToast(t('toast.pmCancelled'));
        return;
      }
      const message = this.client.describeError(error);
      this.logPanel.fail('pm', error, `Evaluation of node "${node.name}" failed`);
      this.showToast(message, 'error');
    } finally {
      this.endPmEvaluation(evaluation);
    }
  }

  /**
   * Open the model tree for a PM node. Double-clicking the node and the PM
   * context menu's "Open" action both use this path.
   */
  private openFeatureTreeFor(id: string): void {
    const node = this.tree.getScriptNode(id);
    if (!node || node.type !== 'pm') return;
    this.featureNodeId = id;
    this.featureStartupSettled = true;
    this.featureMenu.close();
    this.pmNodeMenu.close();
    this.docks.activatePanel('features');
    this.selectNode(id);
  }

  /**
   * Double-clicking a PM node opens its model tree and, independently, loads
   * that node's latest raw evaluation objects into the results panel. Repeated
   * double-clicks replace the node's previous rows instead of duplicating them.
   */
  private openPmNodeDetails(id: string): void {
    const node = this.tree.getScriptNode(id);
    if (!node || node.type !== 'pm') return;
    this.openFeatureTreeFor(id);
    this.addPmResultsFor(node);
  }

  /**
   * Context-menu counterpart of the double-click behaviour's results half:
   * load the node's latest raw objects and bring the results tab forward.
   */
  private showPmResults(id: string): void {
    const node = this.tree.getScriptNode(id);
    if (!node || node.type !== 'pm') return;
    this.pmNodeMenu.close();
    this.selectNode(id);
    this.addPmResultsFor(node);
    this.docks.activatePanel('pm-results');
  }

  private addPmResultsFor(node: PmNode): void {
    const results = this.pmRawResults.get(node.id) ?? [];
    const items: PmResultItem[] = results.map((value, index) => ({
      id: `${node.id}:${index}`,
      nodeId: node.id,
      nodeName: node.name,
      value,
    }));
    // Double-clicking a PM node *replaces* the panel with that node's latest
    // results instead of appending to rows left over from other nodes.
    this.pmResultItems = items;
    this.selectedPmResultIds = this.selectedPmResultIds.filter((id) =>
      this.pmResultItems.some((item) => item.id === id),
    );
    if (
      this.pmResultAnchorId &&
      !this.pmResultItems.some((item) => item.id === this.pmResultAnchorId)
    ) {
      this.pmResultAnchorId = null;
    }
    this.renderPmResults();
  }

  /** A deep copy of the open model tree's document, safe to mutate. */
  private activeFeatureDocument(): {
    pmNode: PmNode;
    document: PmFeatureCollection;
  } | null {
    const node = this.tree.getScriptNode(this.featureNodeId);
    if (!node || node.type !== 'pm' || !this.featureTree) return null;
    if (this.featureTree.nodeId !== node.id) return null;
    return { pmNode: node, document: clonePmData(this.featureTree.document) };
  }

  /**
   * The first root feature of the PM node selected in the geometry tree. It
   * supplies the source feature for add-child / add-sibling / replace.
   */
  private selectedPmRootFeature(): PmFeature | null {
    const node = this.tree.getScriptNode(this.selectedNodeId);
    if (!node || node.type !== 'pm') return null;
    if (this.featureTree?.nodeId === node.id) {
      return this.featureTree.document.features[0] ?? null;
    }
    try {
      return (
        parsePmFeatureTree(node.script, node.id, node.name).document.features[0] ??
        null
      );
    } catch {
      return null;
    }
  }

  /**
   * Write an edited feature document back to the PM node. When auto-execute is
   * on, the script is evaluated immediately; otherwise only the script changes
   * and the old bodies stay until the user runs the node.
   */
  private async applyFeatureDocument(
    pmNode: PmNode,
    document: PmFeatureCollection,
    selectedPath: string | null,
    messageKey: MessageKey,
  ): Promise<void> {
    if (this.isMutationBlocked()) return;

    let source: string;
    try {
      source = serializePmFeatureCollection(document);
      parsePmFeatureTree(source, pmNode.id, pmNode.name);
    } catch (error) {
      this.showToast(this.featureTreeErrorMessage(error), 'error');
      return;
    }

    this.flushAppearanceSession();
    const before = this.captureSnapshot();
    pmNode.script = source;
    const service = resolvePmServiceForScript(source, pmNode.serviceUrl);
    if (service) pmNode.serviceUrl = service.url;

    if (getPmAutoExecute()) {
      const evaluation = this.beginPmEvaluation(pmNode.name);
      const task = evaluation.task;
      try {
        const onProgress = (progress: PmEvaluationProgress): void =>
          this.updatePmEvaluationProgress(progress);
        const evaluated = await this.evaluateNodeScript(
          'pm',
          source,
          task,
          onProgress,
          pmNode.name,
          pmNode.serviceUrl,
        );
        if (this.tree.get(pmNode.id) !== pmNode) return;
        task.throwIfCancelled();
        const created = await this.registerEvaluatedBodies('pm', evaluated, task, onProgress);
        const previous = [...pmNode.bodyIds];
        pmNode.bodyIds = created;
        pmNode.primitiveVisible = Object.fromEntries(created.map((id) => [id, true]));
        pmNode.pmPrimitiveColors = this.pmPrimitiveColorMap(evaluated);
        for (const bodyId of previous) this.client.remove(bodyId);
        this.rememberPmResults(pmNode.id, evaluated.rawPmPrimitives);
        if (this.selectedPrimitiveId && previous.includes(this.selectedPrimitiveId)) {
          this.selectedPrimitiveId = created[0] ?? null;
          this.selectedPrimitiveIds = this.selectedPrimitiveId
            ? [this.selectedPrimitiveId]
            : [];
        }
        this.syncScene(false);
        this.showToast(t(messageKey));
      } catch (error) {
        // Keep the edited script even if the service rejects it or the user
        // cancels. The previous bodies remain until a later execution.
        this.renderPanels();
        if (isPmCancelledError(error)) {
          this.logPanel.info(
            'pm',
            `Evaluation of node "${pmNode.name}" cancelled; previous bodies kept`,
          );
          this.showToast(t('toast.pmCancelled'));
        } else {
          const message = this.client.describeError(error);
          this.showToast(message, 'error');
        }
      } finally {
        this.endPmEvaluation(evaluation);
      }
    } else {
      this.syncScene(false);
      this.showToast(t('toast.pmEditedNotExecuted'));
    }

    this.commitHistory(before);
    this.renderPanels();
    this.featureView.selectPath(selectedPath, true);
  }

  private openFeatureJsonEditor(node: PmFeatureNode): void {
    if (this.isMutationBlocked() || this.editor.isOpen) return;
    if (!this.activeFeatureDocument()) {
      this.showToast(t('featureTree.noActivePm'), 'error');
      return;
    }
    const path = node.path;
    this.editor.open({
      mode: 'edit',
      format: 'json',
      target: 'feature',
      name: node.name,
      source: JSON.stringify(node.feature, null, 2),
      openJsonValue: (request) => this.jsonValueDialog.open(request),
      onConfirm: async ({ source }) => {
        try {
          await this.editFeatureJson(path, source);
        } catch (error) {
          throw new Error(this.featureTreeErrorMessage(error));
        }
      },
    });
  }

  private async editFeatureJson(path: string, source: string): Promise<void> {
    const context = this.activeFeatureDocument();
    if (!context) throw new Error(t('featureTree.noActivePm'));
    const indices = path.split('.').map((part) => Number(part));
    const target = featureAtPath(context.document, indices);
    if (!target) throw new Error(t('featureTree.noActivePm'));

    const edited = parsePmFeatureJson(source);
    const children = target.features;
    for (const key of Object.keys(target)) delete target[key];
    Object.assign(target, edited);
    // A row edits its own fields only; existing children stay with the tree.
    if (children !== undefined) target.features = children;
    else if (Array.isArray(edited.features)) target.features = [];
    else delete target.features;

    await this.applyFeatureDocument(
      context.pmNode,
      context.document,
      path,
      'toast.featureEdited',
    );
  }

  private async deleteFeature(node: PmFeatureNode): Promise<void> {
    const context = this.activeFeatureDocument();
    if (!context || node.indices.length < 2) return;
    const list = featureSiblingList(context.document, node.indices);
    if (!list) return;
    list.splice(node.indices[node.indices.length - 1], 1);
    const parentPath = node.indices.slice(0, -1).join('.');
    await this.applyFeatureDocument(
      context.pmNode,
      context.document,
      parentPath,
      'toast.featureDeleted',
    );
  }

  private async addChildFeature(node: PmFeatureNode): Promise<void> {
    const source = this.selectedPmRootFeature();
    if (!source) {
      this.showToast(t('featureTree.requiresPm'), 'error');
      return;
    }
    const context = this.activeFeatureDocument();
    if (!context) return;
    const target = featureAtPath(context.document, node.indices);
    if (!target) return;
    const children = Array.isArray(target.features) ? target.features : [];
    children.push(clonePmData(source));
    target.features = children;
    const childPath = `${node.path}.${children.length - 1}`;
    await this.applyFeatureDocument(
      context.pmNode,
      context.document,
      childPath,
      'toast.featureAdded',
    );
  }

  private async addSiblingFeature(node: PmFeatureNode): Promise<void> {
    // The single-root rule leaves no sibling slot at depth 0.
    if (node.indices.length < 2) return;
    const source = this.selectedPmRootFeature();
    if (!source) {
      this.showToast(t('featureTree.requiresPm'), 'error');
      return;
    }
    const context = this.activeFeatureDocument();
    if (!context) return;
    const list = featureSiblingList(context.document, node.indices);
    if (!list) return;
    const index = node.indices[node.indices.length - 1];
    list.splice(index, 0, clonePmData(source));
    const newPath = [...node.indices.slice(0, -1), index].join('.');
    await this.applyFeatureDocument(
      context.pmNode,
      context.document,
      newPath,
      'toast.featureAdded',
    );
  }

  private async replaceFeature(node: PmFeatureNode): Promise<void> {
    const source = this.selectedPmRootFeature();
    if (!source) {
      this.showToast(t('featureTree.requiresPm'), 'error');
      return;
    }
    const context = this.activeFeatureDocument();
    if (!context) return;
    const list = featureSiblingList(context.document, node.indices);
    if (!list) return;
    list[node.indices[node.indices.length - 1]] = clonePmData(source);
    await this.applyFeatureDocument(
      context.pmNode,
      context.document,
      node.path,
      'toast.featureReplaced',
    );
  }

  private async extractFeature(node: PmFeatureNode): Promise<void> {
    const context = this.activeFeatureDocument();
    if (!context) return;
    const feature = featureAtPath(context.document, node.indices);
    if (!feature) return;
    const name = node.name.trim() || t('featureTree.extractedName');
    const document = createPmFeatureCollection(feature, name);
    const source = serializePmFeatureCollection(document);
    try {
      await this.commitScriptNode(
        null,
        'pm',
        name,
        source,
        this.tree.creationParent(context.pmNode.id),
      );
    } catch (error) {
      const message = this.client.describeError(error);
      this.showToast(message, 'error');
    }
  }

  /**
 * React to registry changes: forget cached definitions, move existing PM nodes
 * after a URL edit, refresh the aggregate catalogue and the picker.
 */
  private onPmServicesChanged(change: PmServiceChange): void {
    if (change.previousUrl) clearPmDefinitionsCache(change.previousUrl);
    clearPmDefinitionsCache(change.url);

    if (
      change.type === 'update' &&
      change.previousUrl &&
      change.previousUrl !== change.url
    ) {
      let updated = 0;
      const visit = (nodes: TreeNode[]): void => {
        for (const node of nodes) {
          if (node.type === 'folder') {
            visit(this.tree.children(node.id));
            continue;
          }
          if (node.type === 'pm' && node.serviceUrl === change.previousUrl) {
            node.serviceUrl = change.url;
            updated += 1;
          }
        }
      };
      visit(this.tree.roots());
      if (updated > 0) {
        this.persistTreeState();
        this.logPanel.info(
          'settings',
          `Moved ${updated} PM node(s) to the updated service ${change.url}`,
        );
      }
    }

    this.pmModelDialog.refreshDefinitions();
    this.logPanel.info(
      'settings',
      `PM service ${change.type}: ${
        change.previousUrl ? `${change.previousUrl} -> ` : ''
      }${change.url}`,
    );
    if (change.type !== 'default') {
      this.refreshPmQuickPanelsFromService();
      // Adding/removing/renaming a service changes the published skill set.
      this.schedulePmSkillDeployment('services', true);
    }
  }

  private pmServicesSignature(): string {
    return getPmServices()
      .map((service) => `${service.url}\u0000${service.name}`)
      .join('\u0001');
  }

  private loadPmDefinitionsForUi = (): Promise<PmDefinitionSet> => {
    const signature = this.pmServicesSignature();
    return loadAggregatedPmDefinitions(getPmServices()).then((definitions) => {
      // Ignore a response that finished after the service list changed.
      if (this.pmServicesSignature() === signature) {
        setPmIconDefinitions(definitions);
        registerPmCreatorServices(definitions);
        this.syncPmQuickPanels(definitions);
        for (const error of definitions.errors) {
          this.logPanel.warn(
            'pm',
            `PM definitions unavailable from ${
              error.serviceName || error.serviceUrl
            }: ${error.message}`,
          );
        }
      }
      return definitions;
    });
  };

  // ---------- bottom-left PM quick-add panels ----------

  /**
   * Rebuild the bottom-left quick-add tabs from the definitions catalogue.
   *
   * One tab exists per level-1 `creator_name` group, but only when that group
   * has at least one toolbar-visible creator/operator/writer entry. A loader
   * entry never appears here: loaders need a file dialog, which the normal
   * "Add PM" picker owns.
   */
  private syncPmQuickPanels(definitions: PmDefinitionSet): void {
    const groups: PmQuickGroup[] = definitions.groups
      .map((definition) => ({
        name: definition.name,
        home: definition.home,
        sections: PM_QUICK_CATEGORIES.map((category) => ({
          group: category,
          entries: definition.creators.filter(
            (entry) => entry.group === category && entry.define.show_in_toolbar === true,
          ),
        })).filter((section) => section.entries.length > 0),
      }))
      .filter((group) => group.sections.length > 0);

    const signature = JSON.stringify({
      services: getPmServices().map((service) => [service.url, service.name]),
      groups: groups.map((group) => ({
        name: group.name,
        home: group.home,
        sections: group.sections.map((section) => ({
          group: section.group,
          entries: section.entries.map((entry) => [
            entry.key,
            entry.label,
            pmIconNameForEntry(entry),
            entry.serviceUrl,
            entry.home,
          ]),
        })),
      })),
    });
    if (signature === this.pmQuickSignature && this.pmQuickPanels.length === groups.length) {
      return;
    }

    const storedActive = this.readStoredDockTab('bottom', 'main');
    for (const panel of this.pmQuickPanels) panel.remove();
    this.pmQuickPanels = [];
    this.pmQuickGroups = groups;
    this.pmQuickSignature = signature;

    groups.forEach((group, index) => {
      const panel = this.docks.registerPanel({
        id: `pm-quick-${index}`,
        side: 'bottom',
        group: 'main',
        title: group.name,
      });
      panel.element.dataset.pmQuickPanel = String(index);
      panel.element.dataset.pmQuickName = group.name;
      panel.body.classList.add('pm-quick-body');
      this.fillPmQuickPanel(panel, group);
      panel.body.addEventListener('click', (event) => this.onPmQuickClick(event, group));
      this.pmQuickPanels.push(panel);
    });

    if (storedActive && this.pmQuickPanels.some((panel) => panel.id === storedActive)) {
      this.docks.activatePanel(storedActive);
    }

    this.logPanel.debug(
      'pm',
      `Registered ${groups.length} PM quick-add panel(s) from the definitions catalogue`,
    );
  }

  /** Read the persisted active tab of one dock group (tab manager storage). */
  private readStoredDockTab(side: DockSide, group: string): string | null {
    try {
      const raw = localStorage.getItem('mcl_web_dock_tabs');
      if (!raw) return null;
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const value = parsed[`${side}:${group}`];
      return typeof value === 'string' ? value : null;
    } catch {
      return null;
    }
  }

  /** Remove every quick-add tab (for example after a failed service reload). */
  private clearPmQuickPanels(): void {
    for (const panel of this.pmQuickPanels) panel.remove();
    this.pmQuickPanels = [];
    this.pmQuickGroups = [];
    this.pmQuickSignature = '';
  }

  /** Reload the catalogue after the PM service address changes. */
  private refreshPmQuickPanelsFromService(): void {
    const signature = this.pmServicesSignature();
    void this.loadPmDefinitionsForUi().catch((error: unknown) => {
      if (this.pmServicesSignature() !== signature) return;
      this.clearPmQuickPanels();
      const detail = this.client.describeError(error);
      this.logPanel.debug(
        'pm',
        `PM quick-add panels unavailable: ${detail}`,
      );
    });
  }

  /** Rebuild every quick panel body (used when interface labels change). */
  private fillPmQuickPanels(): void {
    this.pmQuickPanels.forEach((panel, index) => {
      const group = this.pmQuickGroups[index];
      if (group) this.fillPmQuickPanel(panel, group);
    });
  }

  /**
   * Refresh fetched icons in place. Rebuilding the whole body would replace the
   * button under the pointer and drop its `:hover` state while its name tooltip
   * is showing.
   */
  private renderPmQuickPanels(): void {
    this.pmQuickPanels.forEach((panel, index) => {
      const group = this.pmQuickGroups[index];
      if (!group) return;
      panel.body
        .querySelectorAll<HTMLButtonElement>('[data-pm-quick-key]')
        .forEach((button) => {
          const sectionGroup = button.dataset.pmQuickGroup as PmQuickCategory | undefined;
          const entry = group.sections
            .find((section) => section.group === sectionGroup)
            ?.entries.find((candidate) => candidate.key === button.dataset.pmQuickKey);
          const iconWrap = button.querySelector<HTMLElement>('.pm-quick-icon');
          if (!entry || !iconWrap || !sectionGroup) return;
          iconWrap.innerHTML = renderPmIcon(
            pmIconNameForEntry(entry),
            PM_QUICK_FALLBACK_ICONS[sectionGroup],
            entry.serviceUrl,
          );
        });
    });
  }

  private fillPmQuickPanel(panel: DockPanelHandle, group: PmQuickGroup): void {
    const scrollTop = panel.body.scrollTop;
    panel.body.replaceChildren(this.buildPmQuickPanelBody(group));
    panel.body.scrollTop = scrollTop;
  }

  /** Build one panel body: category sections, each with icon+name buttons. */
  private buildPmQuickPanelBody(group: PmQuickGroup): HTMLElement {
    const root = document.createElement('div');
    root.className = 'pm-quick-sections';
    const hasCreator = group.sections.some((section) => section.group === 'creator');
    const hasOperator = group.sections.some((section) => section.group === 'operator');
    root.classList.toggle('is-split', hasCreator && hasOperator);

    for (const section of group.sections) {
      const sectionEl = document.createElement('section');
      sectionEl.className = 'pm-quick-section';
      sectionEl.dataset.pmQuickSection = section.group;

      const head = document.createElement('div');
      head.className = 'pm-quick-section-head';
      const title = document.createElement('span');
      title.className = 'pm-quick-section-title';
      title.textContent = t(PM_QUICK_CATEGORY_KEYS[section.group]);
      const count = document.createElement('span');
      count.className = 'pm-quick-section-count';
      count.textContent = String(section.entries.length);
      head.append(title, count);

      const grid = document.createElement('div');
      grid.className = 'pm-quick-grid';
      for (const entry of section.entries) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'pm-quick-button';
        button.dataset.pmQuickKey = entry.key;
        button.dataset.pmQuickGroup = section.group;
        // The button is icon-only; its name appears in the hover tooltip.
        button.dataset.tip = entry.label;
        button.setAttribute('aria-label', entry.label);

        const iconWrap = document.createElement('span');
        iconWrap.className = 'pm-quick-icon';
        iconWrap.innerHTML = renderPmIcon(
          pmIconNameForEntry(entry),
          PM_QUICK_FALLBACK_ICONS[section.group],
          entry.serviceUrl,
        );
        button.append(iconWrap);
        grid.append(button);
      }

      sectionEl.append(head, grid);
      root.append(sectionEl);
    }

    return root;
  }

  private onPmQuickClick(event: MouseEvent, group: PmQuickGroup): void {
    const target = event.target instanceof Element
      ? event.target.closest<HTMLButtonElement>('[data-pm-quick-key]')
      : null;
    if (!target) return;
    const key = target.dataset.pmQuickKey;
    const category = target.dataset.pmQuickGroup as PmQuickCategory | undefined;
    if (!key || !category) return;
    const entry = group.sections
      .find((section) => section.group === category)
      ?.entries.find((candidate) => candidate.key === key);
    if (entry) this.quickAddPm(entry, group);
  }

  /**
   * Shortcut equivalent of choosing this creator in the "Add PM" picker and
   * confirming it: the same `/pm/init` request opens the same settings dialog,
   * whose confirmation creates the node through `commitScriptNode`.
   */
  private quickAddPm(entry: PmCreatorEntry, group: PmQuickGroup): void {
    if (!this.ready) {
      this.showToast(t('toast.notReady'));
      return;
    }
    if (
      this.pmInitBusy ||
      this.loaderImportBusy ||
      this.pmSettingsDialog.isOpen ||
      this.pmModelDialog.isOpen ||
      this.confirmDialog.isOpen ||
      this.editor.isOpen ||
      this.isMutationBlocked()
    ) {
      this.showToast(t('toast.quickAddBusy'), 'error');
      return;
    }
    void this.onPmModelSelected({
      creator_key: entry.key,
      creator_group: entry.group,
      creator_home: entry.home || group.home,
      creator_define: entry.define,
      serviceUrl: entry.serviceUrl,
      serviceName: entry.serviceName,
    });
  }

  private prefetchPmDefinitions(): void {
    const signature = this.pmServicesSignature();
    this.loadPmDefinitionsForUi()
      .then((definitions) => {
        this.logPanel.info(
          'pm',
          `Loaded ${definitions.creatorCount} PM creator definitions from ${definitions.services.length} service(s)`,
        );
      })
      .catch((error: unknown) => {
        if (this.pmServicesSignature() !== signature) return;
        const detail = this.client.describeError(error);
        // Missing definitions must not break startup: the picker retries and
        // shows the error inline when the user opens it.
        this.logPanel.debug(
          'pm',
          `PM creator definitions unavailable: ${detail}`,
        );
      });
  }

  // ---------- advanced PM settings vertex sources ----------

  /** Live vertices of one body, in mesh order (id-aligned with the kernel). */
  private vertexRefsForBody(bodyId: string): PmVertexRef[] {
    const body = this.bodies.get(bodyId);
    if (!body) return [];
    return body.vertices.map((vertex, index) => ({
      key: `${bodyId}:${index}`,
      bodyId,
      vertexIndex: index,
      point: [...vertex.point] as Vec3,
      bodyName: body.info.name,
      handle: this.client.getOccHandle(bodyId, 'vertex', index),
    }));
  }

  /** Every vertex owned by the selected geometry-tree nodes, in order. */
  private collectGeometryVertices(): PmVertexRef[] {
    const refs: PmVertexRef[] = [];
    for (const id of this.selectedNodeIds) {
      const node = this.tree.get(id);
      if (!node || node.type === 'folder') continue;
      for (const bodyId of node.bodyIds) refs.push(...this.vertexRefsForBody(bodyId));
    }
    return refs;
  }

  /** Every vertex of the selected primitive-list bodies, in order. */
  private collectPrimitiveVertices(): PmVertexRef[] {
    const refs: PmVertexRef[] = [];
    for (const bodyId of this.selectedPrimitiveIds) {
      refs.push(...this.vertexRefsForBody(bodyId));
    }
    return refs;
  }

  /**
   * Vertices from the pick tree. A selected category contributes all of its
   * picks; selected rows contribute only themselves. Non-vertex picks are
   * ignored by the source contract.
   */
  private collectPickVertices(): PmVertexRef[] {
    if (this.selectedPickCategory) {
      if (this.selectedPickCategory !== 'vertex') return [];
      return this.picks
        .filter((entry) => entry.pick.mode === 'vertex')
        .map((entry) => this.vertexRefFromPick(entry.pick))
        .filter((ref): ref is PmVertexRef => Boolean(ref));
    }
    return this.selectedPickIds
      .map((id) => this.picks.find((entry) => entry.id === id))
      .filter((entry): entry is PickEntry => Boolean(entry))
      .map((entry) => this.vertexRefFromPick(entry.pick))
      .filter((ref): ref is PmVertexRef => Boolean(ref));
  }

  private vertexRefFromPick(pick: PickResult): PmVertexRef | null {
    if (pick.mode !== 'vertex') return null;
    const body = this.bodies.get(pick.bodyId);
    const vertex = body?.vertices[pick.vertexIndex];
    if (!body || !vertex) return null;
    return {
      key: `${pick.bodyId}:${pick.vertexIndex}`,
      bodyId: pick.bodyId,
      vertexIndex: pick.vertexIndex,
      point: [...vertex.point] as Vec3,
      bodyName: body.info.name,
      handle: this.client.getOccHandle(pick.bodyId, 'vertex', pick.vertexIndex),
    };
  }

  // ---------- advanced PM settings shape / reference sources ----------

  /**
   * Result primitives of one body, classified by their actual OCC topology.
   *
   * A script node may return solids, faces, wires, edges or vertices; the body
   * table keeps the original shape, so the PM shape list must expose that type
   * instead of always casting the body to its first solid. Compound results
   * (booleans, sketches) are flattened to the most specific topology they
   * contain: a solid if there is one, otherwise a shell/face/wire/edge/vertex
   * row per item.
   */
  private shapeRefsForBody(bodyId: string): PmShapeRef[] {
    const body = this.bodies.get(bodyId);
    const objects = this.client.getOccObjects(bodyId);
    if (!body || !objects) return [];
    const shape = objects.shape;
    const type =
      shape && typeof shape.ShapeType === 'function'
        ? String(shape.ShapeType())
        : '';
    const direct: Record<string, OccShapeKind> = {
      TopAbs_VERTEX: 'vertex',
      TopAbs_EDGE: 'edge',
      TopAbs_WIRE: 'wire',
      TopAbs_FACE: 'face',
      TopAbs_SHELL: 'shell',
      TopAbs_SOLID: 'solid',
    };
    if (direct[type]) return this.shapeRefsForKind(bodyId, direct[type], [0]);

    // Compound / compsolid (boolean results and sketch compounds).
    if (
      objects.solid &&
      typeof objects.solid.ShapeType === 'function' &&
      String(objects.solid.ShapeType()) === 'TopAbs_SOLID'
    ) {
      return this.shapeRefsForKind(bodyId, 'solid', [0]);
    }
    const groups: Array<[OccShapeKind, number]> = [
      ['shell', objects.shells.length],
      ['face', objects.faces.length],
      ['wire', objects.wires.length],
      ['edge', objects.edges.length],
      ['vertex', objects.vertices.length],
    ];
    const found = groups.find(([, count]) => count > 0);
    if (!found) return [];
    const [kind, count] = found;
    return this.shapeRefsForKind(
      bodyId,
      kind,
      Array.from({ length: count }, (_, index) => index),
    );
  }

  /** One row per 0-based sub-shape index of `kind` in the body. */
  private shapeRefsForKind(
    bodyId: string,
    kind: OccShapeKind,
    indices: number[],
  ): PmShapeRef[] {
    const body = this.bodies.get(bodyId);
    if (!body) return [];
    const refs: PmShapeRef[] = [];
    for (const index of indices) {
      const handle = this.client.getOccHandle(bodyId, kind, index);
      if (!handle?.shape) continue;
      const point = kind === 'vertex' ? body.vertices[index]?.point : null;
      const suffix = SHAPE_KIND_NAMES[kind];
      refs.push({
        key: `${bodyId}:${kind}:${index}`,
        bodyId,
        kind,
        index,
        className: handle.className,
        shape: handle.shape,
        name:
          indices.length > 1
            ? `${body.info.name}-${suffix} ${index + 1}`
            : `${body.info.name}-${suffix}`,
        point: point ? ([...point] as Vec3) : null,
      });
    }
    return refs;
  }

  /** Result primitives of the selected geometry-tree nodes, depth-first. */
  private collectGeometryShapes(): PmShapeRef[] {
    const refs: PmShapeRef[] = [];
    for (const id of this.topLevelNodeIds(this.selectedNodeIds)) {
      const node = this.tree.get(id);
      if (!node) continue;
      for (const scriptNode of this.tree.scriptNodes(node)) {
        for (const bodyId of scriptNode.bodyIds) {
          refs.push(...this.shapeRefsForBody(bodyId));
        }
      }
    }
    return refs;
  }

  /** Result primitives of the primitive-list multi-selection, in list order. */
  private collectPrimitiveShapes(): PmShapeRef[] {
    const refs: PmShapeRef[] = [];
    for (const bodyId of this.selectedPrimitiveIds) {
      refs.push(...this.shapeRefsForBody(bodyId));
    }
    return refs;
  }

  /**
   * Picked shapes of every kind. A selected category contributes all picks of
   * that mode; selected rows contribute only themselves.
   */
  private collectPickShapes(): PmShapeRef[] {
    const picks = this.selectedPickCategory
      ? this.picks
          .filter((entry) => entry.pick.mode === this.selectedPickCategory)
          .map((entry) => entry.pick)
      : this.selectedPickIds
          .map((id) => this.picks.find((entry) => entry.id === id)?.pick)
          .filter((pick): pick is PickResult => Boolean(pick));
    return picks
      .map((pick) => this.shapeRefFromPick(pick))
      .filter((ref): ref is PmShapeRef => Boolean(ref));
  }

  private shapeRefFromPick(pick: PickResult): PmShapeRef | null {
    const handle = this.getOccHandle(pick);
    if (!handle?.shape) return null;
    const body = this.bodies.get(pick.bodyId);
    const kind: OccShapeKind = pick.mode === 'body' ? 'solid' : pick.mode;
    let index = 0;
    if (pick.mode === 'face') index = pick.faceIndex;
    else if (pick.mode === 'edge') index = pick.edgeIndex;
    else if (pick.mode === 'wire') index = pick.wireIndex;
    else if (pick.mode === 'shell') index = pick.shellIndex;
    else if (pick.mode === 'vertex') index = pick.vertexIndex;
    const point = pick.mode === 'vertex' ? body?.vertices[pick.vertexIndex]?.point : null;
    return {
      key: `${pick.bodyId}:${kind}:${index}`,
      bodyId: pick.bodyId,
      kind,
      index,
      className: handle.className,
      shape: handle.shape,
      name: `${body?.info.name ?? pick.bodyId}-${SHAPE_KIND_NAMES[kind]}`,
      point: point ? ([...point] as Vec3) : null,
    };
  }

  /**
   * PM nodes selected in the geometry tree, or every PM node inside a selected
   * folder, in tree order. Duplicates (e.g. a folder plus one of its nodes) are
   * collapsed by node id.
   */
  private collectPmReferences(): PmReferenceSource[] {
    const refs: PmReferenceSource[] = [];
    const seen = new Set<string>();
    for (const id of this.topLevelNodeIds(this.selectedNodeIds)) {
      const node = this.tree.get(id);
      if (!node) continue;
      const candidates: ScriptNode[] =
        node.type === 'folder' ? this.tree.scriptNodes(node) : [node];
      for (const scriptNode of candidates) {
        if (scriptNode.type !== 'pm' || seen.has(scriptNode.id)) continue;
        seen.add(scriptNode.id);
        refs.push({
          id: scriptNode.id,
          name: scriptNode.name,
          script: scriptNode.script,
        });
      }
    }
    return refs;
  }

  /**
   * Result shapes of the scene-tree item at a 0-based index (folders included
   * in the flattened tree, matching the reference implementation's item list).
   */
  private sceneTreeItemShapes(index: number): any[] {
    const items: TreeNode[] = [];
    const visit = (id: string): void => {
      const node = this.tree.get(id);
      if (!node) return;
      items.push(node);
      for (const child of this.tree.children(id)) visit(child.id);
    };
    for (const root of this.tree.roots()) visit(root.id);
    const node = items[index];
    if (!node || node.type === 'folder') return [];
    const shapes: any[] = [];
    for (const bodyId of node.bodyIds) {
      const handle = this.client.getOccHandle(bodyId, 'solid', 0);
      if (handle?.shape) shapes.push(handle.shape);
    }
    return shapes;
  }

  private async onPmModelSelected(selection: PmModelSelection): Promise<void> {
    this.lastPmModelSelection = selection;
    const rawLabel = selection.creator_define.label;
    const label =
      typeof rawLabel === 'string' && rawLabel.trim()
        ? rawLabel.trim()
        : selection.creator_key;
    this.logPanel.info(
      'pm',
      `PM model selected: ${selection.creator_key} (${selection.creator_group}) from ${selection.creator_home}`,
    );
    this.logPanel.debug('pm', `PM init input: ${JSON.stringify(selection)}`);
    this.showToast(t('toast.pmModelSelected', { name: label }));

    // The new PM node lands next to whatever was selected when the flow
    // started; the picker stays responsive, so capture it before the request.
    const parentId = this.tree.creationParent(this.selectedNodeId);
    this.pmInitBusy = true;
    try {
      const init = await initPmCreator(selection);
      this.logPanel.info(
        'pm',
        `PM init returned ${Object.keys(init.editorInit).length} editor_init fields for ${selection.creator_key}`,
      );
      this.logPanel.debug('pm', `PM editor_init: ${JSON.stringify(init.editorInit)}`);
      this.showToast(t('toast.pmInitReady', { name: label }));
      const shapeWriter = loaderSupportsShapeWriter(selection.creator_define);
      this.pmSettingsDialog.open({
        selection,
        init,
        variant: getPmSettingsMode(),
        openJsonValue: (request) => this.jsonValueDialog.open(request),
        labels: shapeWriter
          ? { confirmKey: 'pmSettings.confirmLoaderShapes' }
          : undefined,
        vertexSources: {
          geometry: () => this.collectGeometryVertices(),
          primitive: () => this.collectPrimitiveVertices(),
          pick: () => this.collectPickVertices(),
        },
        shapeSources: {
          geometry: () => this.collectGeometryShapes(),
          primitive: () => this.collectPrimitiveShapes(),
          pick: () => this.collectPickShapes(),
        },
        referenceSource: {
          nodes: () => this.collectPmReferences(),
          sceneTreeShapes: (index) => this.sceneTreeItemShapes(index),
        },
        buildAssistShapes: (items, options) =>
          buildAssistShapesIdList(this.client.occ, items, options),
        onVerticesAdded: (source, count) => {
          if (count > 0) {
            this.logPanel.debug(
              'pm',
              `Added ${count} vertex(es) from ${source} to the PM settings vertex list`,
            );
            this.showToast(t('toast.pmVerticesAdded', { count }));
          } else {
            this.showToast(t('toast.pmVerticesEmpty'));
          }
        },
        onShapesAdded: (source, count) => {
          if (count > 0) {
            this.logPanel.debug(
              'pm',
              `Added ${count} shape(s) from ${source} to the PM settings shape list`,
            );
            this.showToast(t('toast.pmShapesAdded', { count }));
          } else {
            this.showToast(t('toast.pmShapesEmpty'));
          }
        },
        onReferencesAdded: (count) => {
          if (count > 0) {
            this.logPanel.debug(
              'pm',
              `Referenced ${count} PM node(s) in the PM settings dialog`,
            );
            this.showToast(t('toast.pmReferencesAdded', { count }));
          } else {
            this.showToast(t('toast.pmReferencesEmpty'));
          }
        },
        onConfirm: (result) => this.createPmNodeFromSettings(result, selection, parentId),
        onConfirmLoaderShapes: (base, shapes) =>
          this.createLoaderNodesFromShapes(init, base, shapes, selection, parentId),
      });
    } catch (error) {
      const message = this.pmErrorMessage(
        error,
        selection.serviceUrl
          ? getPmServiceEndpoint(selection.serviceUrl, PM_INIT_PATH)
          : getPmServicePath(PM_INIT_PATH),
      );
      this.logPanel.fail('pm', error, `PM init failed for ${selection.creator_key}`);
      this.showToast(message, 'error');
    } finally {
      this.pmInitBusy = false;
    }
  }

  /**
   * Create the PM node from the settings dialog's result. Errors stay in the
   * dialog (it awaits this promise), so the user can fix the JSON and retry.
   */
  private async createPmNodeFromSettings(
    result: PmSettingsResult,
    selection: PmModelSelection,
    parentId: string | null,
  ): Promise<void> {
    await this.commitScriptNode(
      null,
      'pm',
      result.name,
      result.script,
      parentId,
      undefined,
      { pmServiceUrl: selection.serviceUrl ?? null },
    );
    this.logPanel.info(
      'pm',
      `PM node "${result.name}" created from ${selection.creator_key} (${selection.creator_group}) via ${
        selection.serviceName || selection.serviceUrl || 'the default PM service'
      }`,
    );
  }

  /**
   * Write every shape of the loader settings dialog to a file and create one
   * loader node per shape.
   *
   * This is the inverse of the file-import flow: instead of reading a file
   * from disk, the live OCCT topology selected in the web client is serialized
   * with the kernel writer matching the loader's declared type (BREP, STEP,
   * IGES or STL), base64-encoded and stored inline in the node's
   * `geometry.parameters`. Shape types the writer cannot represent (for
   * example an edge or vertex with the STL writer) are skipped and reported,
   * while the remaining rows still produce nodes.
   */
  private async createLoaderNodesFromShapes(
    init: PmInitResult,
    base: PmSettingsResult,
    shapes: readonly PmShapeRef[],
    selection: PmModelSelection,
    parentId: string | null,
  ): Promise<void> {
    const define = selection.creator_define;
    const format = loaderShapeWriterFormat(define);
    if (!format) {
      throw new Error(
        `Loader ${selection.creator_key} does not declare a writable file type`,
      );
    }

    let success = 0;
    let failed = 0;
    let firstFailure: unknown = null;
    for (const item of shapes) {
      if (!item.shape) {
        failed += 1;
        continue;
      }
      if (!this.ready || this.editor.isOpen) {
        failed += 1;
        firstFailure ??= new Error('The application is busy');
        continue;
      }
      const fileName = loaderShapeFileName(item.name, define);
      try {
        const bytes = this.client.exportShape(item.shape, format, {
          brepVersion: format === 'brep' ? getBrepWriteVersion() : undefined,
        });
        const parameters = buildLoaderParameters(
          define,
          {
            fileName,
            filePath: fileName,
            base64: bytesToBase64(bytes),
          },
          { storeFileLink: false },
        );
        const result = buildLoaderSettingsResult(
          init,
          parameters,
          loaderNodeName(fileName),
          base.fc,
        );
        await this.commitScriptNode(
          null,
          'pm',
          result.name,
          result.script,
          parentId,
          undefined,
          { pmServiceUrl: selection.serviceUrl ?? null },
        );
        success += 1;
        this.logPanel.info(
          'pm',
          `Loader node "${result.name}" created from ${item.kind} shape "${item.name}" (${format.toUpperCase()} file, ${parameters.base64_str.length} base64 chars)`,
        );
      } catch (error) {
        failed += 1;
        firstFailure ??= error;
        this.logPanel.fail(
          'pm',
          error,
          `Shape writer failed for "${item.name}" (${item.kind})`,
        );
      }
    }

    if (success === 0) {
      throw firstFailure instanceof Error
        ? firstFailure
        : new Error('No shapes could be written');
    }
    if (failed > 0) {
      this.logPanel.warn(
        'pm',
        `Loader shape batch created ${success} node(s); ${failed} shape(s) skipped`,
      );
      this.showToast(
        t('toast.loaderShapesPartial', { success, failed }),
        'error',
      );
      return;
    }
    this.logPanel.info(
      'pm',
      `Loader shape batch created ${success} node(s) from ${selection.creator_key}`,
    );
    this.showToast(t('toast.loaderShapesCreated', { count: success }));
  }

  private pmErrorMessage(error: unknown, endpoint?: string): string {
    if (!(error instanceof PmClientError)) {
      return this.client.describeError(error);
    }
    const defaultService = getDefaultPmService();
    const target =
      endpoint ??
      (defaultService ? getPmEndpoint(defaultService.url) : 'no PM service');
    switch (error.code) {
      case 'network':
        return t('pm.error.network', {
          endpoint: target,
          message: error.message,
        });
      case 'timeout':
        return t('pm.error.timeout', { endpoint: target });
      case 'http':
        return t('pm.error.http', {
          status: error.status ?? '?',
          message: error.message,
        });
      case 'service':
        return t('pm.error.service', { message: error.message });
      case 'invalid-response':
        return t('pm.error.invalidResponse', { message: error.message });
      case 'cancelled':
        return t('pm.error.cancelled');
      case 'decode':
        return error.message;
      default:
        return error.message;
    }
  }

  private openCreateFolderDialog(): void {
    if (!this.ready) {
      this.showToast(t('toast.notReady'));
      return;
    }
    if (this.isMutationBlocked() || this.editor.isOpen) return;
    this.nameDialog.open({
      value: t('tree.folderDefault', { n: this.folderCounter + 1 }),
      onConfirm: (name) => this.createFolder(name),
    });
  }

  private createFolder(name: string): void {
    if (!this.ready || this.isMutationBlocked()) return;
    const parentId = this.tree.creationParent(this.selectedNodeId);
    this.flushAppearanceSession();
    const before = this.captureSnapshot();
    const folder = this.tree.createFolder(name.trim(), parentId);
    this.folderCounter += 1;
    this.tree.expandAncestors(folder.id);
    if (folder.parentId) {
      const parent = this.tree.get(folder.parentId);
      if (parent?.type === 'folder') parent.expanded = true;
    }
    this.applyNodeSelection([folder.id]);
    this.clearSubSelections();
    this.renderPanels();
    this.commitHistory(before);
    this.showToast(t('toast.folderCreatedName', { name: folder.name }));
  }

  private deleteNode(id: string): void {
    this.deleteNodes([id]);
  }

  /**
   * Delete every selected node (folders recursively). One history entry covers
   * the whole batch; selecting a folder and one of its children deletes the
   * subtree once.
   */
  private deleteNodes(
    ids: string[],
    messageKey: MessageKey = 'toast.nodesDeleted',
  ): void {
    if (this.isMutationBlocked()) return;
    const targets = this.topLevelNodeIds(ids).filter((id) => Boolean(this.tree.get(id)));
    if (targets.length === 0) return;
    this.flushAppearanceSession();
    const before = this.captureSnapshot();
    const removedBodies = new Set<string>();
    for (const id of targets) {
      const node = this.tree.get(id);
      if (!node) continue;
      for (const scriptNode of this.tree.scriptNodes(node)) {
        for (const bodyId of scriptNode.bodyIds) {
          removedBodies.add(bodyId);
          this.client.remove(bodyId);
        }
      }
      this.tree.remove(id);
    }

    this.picks = this.picks.filter((entry) => !removedBodies.has(entry.pick.bodyId));
    const knownPickIds = new Set(this.picks.map((entry) => entry.id));
    this.selectedPickIds = this.selectedPickIds.filter((id) => knownPickIds.has(id));
    this.selectedPickId = this.selectedPickIds[0] ?? null;
    if (
      this.selectedPickCategory &&
      !this.picks.some((entry) => entry.pick.mode === this.selectedPickCategory)
    ) {
      this.selectedPickCategory = null;
    }
    this.applyNodeSelection(
      this.selectedNodeIds.filter((id) => Boolean(this.tree.get(id))),
    );
    const remainingBodyIds = new Set(
      this.tree.getScriptNode(this.selectedNodeId)?.bodyIds ?? [],
    );
    this.selectedPrimitiveIds = this.selectedPrimitiveIds.filter((id) =>
      remainingBodyIds.has(id),
    );
    this.selectedPrimitiveId = this.selectedPrimitiveIds[0] ?? null;

    this.syncScene(false);
    this.renderPanels();
    this.commitHistory(before);
    this.showToast(t(messageKey, { count: targets.length }));
  }

  private toggleSelectedNodesVisibility(): void {
    if (this.isMutationBlocked()) return;
    const nodes = this.selectedNodeIds
      .map((id) => this.tree.get(id))
      .filter((node): node is TreeNode => Boolean(node));
    if (nodes.length === 0) return;
    // Mixed state resolves to visible: hiding everything is the common intent
    // when at least one node is visible.
    const nextVisible = !nodes.some((node) => node.visible);
    this.flushAppearanceSession();
    const before = this.captureSnapshot();
    for (const node of nodes) node.visible = nextVisible;
    this.refreshBodyAppearance();
    this.renderTree();
    this.renderPrimitiveList();
    this.renderInspector();
    this.updateInspectorStatus();
    this.commitHistory(before);
  }

  private clipboardBodyMap(): ReadonlyMap<string, any> {
    return this.client.snapshotBodies().bodies;
  }

  private captureClipboardNode(
    node: TreeNode,
    bodies: ReadonlyMap<string, any>,
  ): ClipboardNode {
    const children =
      node.type === 'folder'
        ? this.tree
            .children(node.id)
            .map((child) => this.captureClipboardNode(child, bodies))
        : [];
    if (node.type === 'folder') {
      return {
        kind: 'folder',
        name: node.name,
        visible: node.visible,
        expanded: node.expanded,
        script: '',
        color: '',
        opacity: 1,
        primitiveColors: {},
        pmPrimitiveColors: {},
        bodies: [],
        children,
      };
    }
    const bodyCopies: ClipboardBody[] = [];
    for (const bodyId of node.bodyIds) {
      const stored = bodies.get(bodyId);
      if (stored) bodyCopies.push({ shape: stored.shape, name: stored.mesh.info.name });
    }
    return {
      kind: node.type,
      name: node.name,
      visible: node.visible,
      expanded: false,
      script: node.script,
      color: node.color,
      opacity: node.opacity,
      primitiveColors: { ...node.primitiveColors },
      pmPrimitiveColors: { ...node.pmPrimitiveColors },
      bodies: bodyCopies,
      pmResults:
        node.type === 'pm'
          ? [...(this.pmRawResults.get(node.id) ?? [])]
          : undefined,
      serviceUrl: node.type === 'pm' ? node.serviceUrl : undefined,
      ...(node.type === 'three-scene'
        ? { threeScale: node.threeScale, threeUpAxis: node.threeUpAxis }
        : {}),
      children,
    };
  }

  private copySelectedNodes(): void {
    if (this.busy) return;
    if (this.selectedNodeIds.length === 0) {
      this.showToast(t('toast.noExportNode'), 'error');
      return;
    }
    const bodies = this.clipboardBodyMap();
    const items = this.topLevelNodeIds(this.selectedNodeIds)
      .map((id) => this.tree.get(id))
      .filter((node): node is TreeNode => Boolean(node))
      .map((node) => this.captureClipboardNode(node, bodies));
    if (items.length === 0) return;
    this.nodeClipboard = { items, mode: 'copy' };
    this.showToast(t('toast.nodesCopied', { count: items.length }));
  }

  private cutSelectedNodes(): void {
    if (this.isMutationBlocked()) return;
    if (this.selectedNodeIds.length === 0) {
      this.showToast(t('toast.noExportNode'), 'error');
      return;
    }
    const bodies = this.clipboardBodyMap();
    const items = this.topLevelNodeIds(this.selectedNodeIds)
      .map((id) => this.tree.get(id))
      .filter((node): node is TreeNode => Boolean(node))
      .map((node) => this.captureClipboardNode(node, bodies));
    if (items.length === 0) return;
    this.nodeClipboard = { items, mode: 'cut' };
    this.deleteNodes(this.selectedNodeIds, 'toast.nodesCut');
  }

  private pasteNodes(): void {
    const clipboard = this.nodeClipboard;
    if (!clipboard || clipboard.items.length === 0) {
      this.showToast(t('toast.nodesClipboardEmpty'), 'error');
      return;
    }
    if (this.isMutationBlocked()) return;
    this.flushAppearanceSession();
    const before = this.captureSnapshot();
    const parentId = this.tree.creationParent(this.selectedNodeId);
    const createdIds = clipboard.items.map((item) =>
      this.pasteClipboardNode(item, parentId),
    );
    for (const id of createdIds) this.tree.expandAncestors(id);
    this.applyNodeSelection(createdIds);
    this.clearSubSelections();
    this.syncScene(false);
    this.renderPanels();
    this.commitHistory(before);
    this.showToast(t('toast.nodesPasted', { count: createdIds.length }));
  }

  private pasteClipboardNode(item: ClipboardNode, parentId: string | null): string {
    if (item.kind === 'folder') {
      const folder = this.tree.createFolder(item.name, parentId);
      folder.visible = item.visible;
      folder.expanded = item.expanded;
      for (const child of item.children) this.pasteClipboardNode(child, folder.id);
      return folder.id;
    }

    const bodyIds = item.bodies.map(
      (body) => this.client.createBody(body.shape, body.name).info.id,
    );
    const node =
      item.kind === 'pm'
        ? this.tree.createPm(
            item.name,
            parentId,
            item.script,
            bodyIds,
            item.color,
            item.serviceUrl ?? null,
          )
        : item.kind === 'jsketch'
          ? this.tree.createJsketcher(
              item.name,
              parentId,
              item.script,
              bodyIds,
              item.color,
            )
          : item.kind === 'sketch'
            ? this.tree.createSketch(
                item.name,
                parentId,
                item.script,
                bodyIds,
                item.color,
              )
            : item.kind === 'reference'
            ? this.tree.createReference(
                item.name,
                parentId,
                item.script,
                bodyIds,
                item.color,
              )
            : item.kind === 'three-scene'
              ? this.tree.createThreeScene(
                  item.name,
                  parentId,
                  item.script,
                  item.color,
                  item.threeScale ?? 1,
                  item.threeUpAxis ?? 'y',
                )
              : item.kind === 'three-model'
                ? this.tree.createThreeModel(
                    item.name,
                    parentId,
                    item.script,
                    item.color,
                  )
                : item.kind === 'vtk-model'
                  ? this.tree.createVtkModel(
                      item.name,
                      parentId,
                      item.script,
                      item.color,
                    )
                  : this.tree.createGeometry(
                item.name,
                parentId,
                item.script,
                bodyIds,
                item.color,
              );
    // syncScene() after paste builds the pasted ThreeScene reference group.
    node.visible = item.visible;
    node.opacity = item.opacity;
    node.primitiveVisible = Object.fromEntries(bodyIds.map((id) => [id, true]));
    node.primitiveColors = { ...item.primitiveColors };
    node.pmPrimitiveColors = { ...item.pmPrimitiveColors };
    if (node.type === 'pm' && item.pmResults) {
      this.rememberPmResults(node.id, item.pmResults);
    }
    return node.id;
  }

  private selectNode(id: string): void {
    if (!this.tree.get(id)) return;
    this.setNodeSelection([id]);
  }

  /**
   * Replace the tree selection. The first id is the primary selection used by
   * single-target operations; all ids get the active row style.
   */
  private setNodeSelection(ids: string[]): void {
    this.applyNodeSelection(ids);
    this.clearSubSelections();
    this.renderPanels();
  }

  /** Drop primitive / pick selections tied to the previous tree node. */
  private clearSubSelections(): void {
    this.selectedPrimitiveId = null;
    this.selectedPrimitiveIds = [];
    this.selectedPickId = null;
    this.selectedPickIds = [];
    this.selectedPickCategory = null;
  }

  /** Update the selection order without rendering or touching pick state. */
  private applyNodeSelection(ids: string[]): void {
    const unique = [...new Set(ids)].filter((id) => Boolean(this.tree.get(id)));
    this.selectedNodeIds = unique;
    this.selectedNodeId = unique[0] ?? null;
    this.selectionAnchorId = unique[0] ?? null;
    this.syncReferenceSelection();
  }

  /**
   * Mirror the selected ThreeScene / ThreeModel reference nodes into the
   * Viewer highlight. Selecting a reference node also clears any CAD pick
   * overlay, because the reference selection replaces it as the active object.
   */
  private syncReferenceSelection(): void {
    const referenceIds = this.selectedNodeIds.filter((id) => {
      const node = this.tree.getScriptNode(id);
      return (
        node?.type === 'three-scene' ||
        node?.type === 'three-model' ||
        node?.type === 'vtk-model'
      );
    });
    if (referenceIds.length > 0 && this.viewer.getSelections().length > 0) {
      this.viewer.setSelections([]);
      this.viewer.clearHoverVisual();
    }
    this.viewer.setReferenceSelection(referenceIds);
  }

  /** Viewport click/box selection of reference scenes → geometry-tree nodes. */
  private onReferenceSelect = (nodeIds: string[], origin: SelectionOrigin): void => {
    if (origin !== 'user') return;
    const ids = nodeIds.filter((id) => {
      const node = this.tree.getScriptNode(id);
      return (
        node?.type === 'three-scene' ||
        node?.type === 'three-model' ||
        node?.type === 'vtk-model'
      );
    });
    this.applyNodeSelection(ids);
    this.clearSubSelections();
    for (const id of ids) this.tree.expandAncestors(id);
    this.renderPanels();
  };

  /** Flatten the visible tree in display order (for Shift range selection). */
  private visibleNodeIds(): string[] {
    const ids: string[] = [];
    const visit = (nodes: TreeNode[]): void => {
      for (const node of nodes) {
        ids.push(node.id);
        if (node.type === 'folder' && node.expanded) {
          visit(this.tree.children(node.id));
        }
      }
    };
    visit(this.tree.roots());
    return ids;
  }

  /** Remove descendants when an ancestor is also selected. */
  private topLevelNodeIds(ids: string[]): string[] {
    const selected = new Set(ids);
    return ids.filter((id) => {
      let parentId = this.tree.get(id)?.parentId ?? null;
      while (parentId) {
        if (selected.has(parentId)) return false;
        parentId = this.tree.get(parentId)?.parentId ?? null;
      }
      return true;
    });
  }

  private selectPrimitive(bodyId: string, additive = false): void {
    if (!this.bodies.has(bodyId)) return;
    if (additive) {
      this.selectedPrimitiveIds = this.selectedPrimitiveIds.includes(bodyId)
        ? this.selectedPrimitiveIds.filter((id) => id !== bodyId)
        : [...this.selectedPrimitiveIds, bodyId];
    } else {
      this.selectedPrimitiveIds = [bodyId];
    }
    this.applyPrimitiveSelection();
  }

  /** Shift-click selects the visible primitive range from the primary row. */
  private selectPrimitiveRange(bodyId: string): void {
    const node = this.tree.getScriptNode(this.selectedNodeId);
    if (!node) return;
    const ids = node.bodyIds.filter((id) => this.bodies.has(id));
    if (!ids.includes(bodyId)) return;
    const anchor = this.selectedPrimitiveId ?? ids[0];
    const from = ids.indexOf(anchor);
    const to = ids.indexOf(bodyId);
    if (from < 0 || to < 0) {
      this.selectPrimitive(bodyId);
      return;
    }
    this.selectedPrimitiveIds = ids.slice(
      Math.min(from, to),
      Math.max(from, to) + 1,
    );
    this.applyPrimitiveSelection();
  }

  private applyPrimitiveSelection(): void {
    this.selectedPrimitiveId = this.selectedPrimitiveIds[0] ?? null;
    this.selectedPickId = null;
    this.selectedPickIds = [];
    this.selectedPickCategory = null;
    this.viewer.setSelections(
      this.selectedPrimitiveIds.map((bodyId) => ({ mode: 'body' as const, bodyId })),
    );
    this.renderPanels();
  }

  private toggleNodeVisibility(id: string): void {
    if (this.isMutationBlocked()) return;
    const node = this.tree.get(id);
    if (!node) return;
    this.flushAppearanceSession();
    const before = this.captureSnapshot();
    node.visible = !node.visible;
    this.refreshBodyAppearance();
    this.renderTree();
    this.renderPrimitiveList();
    this.renderInspector();
    this.updateInspectorStatus();
    this.commitHistory(before);
  }

  private togglePrimitiveVisibility(bodyId: string): void {
    if (this.isMutationBlocked()) return;
    const node = this.tree.nodeForBody(bodyId);
    if (!node) return;
    this.flushAppearanceSession();
    const before = this.captureSnapshot();
    const next = node.primitiveVisible[bodyId] === false;
    node.primitiveVisible[bodyId] = next;
    this.refreshBodyAppearance();
    this.renderPrimitiveList();
    this.renderInspector();
    this.updateInspectorStatus();
    this.commitHistory(before);
  }

  private refreshBodyAppearance(): void {
    const colorMode = getPmColorMode();
    for (const scriptNode of this.allScriptNodes()) {
      if (
        scriptNode.type === 'three-scene' ||
        scriptNode.type === 'three-model' ||
        scriptNode.type === 'vtk-model'
      ) {
        this.viewer.setReferenceSceneVisible(
          scriptNode.id,
          this.tree.effectivelyVisible(scriptNode),
        );
        this.viewer.setReferenceSceneOpacity(scriptNode.id, scriptNode.opacity);
        if (scriptNode.type === 'vtk-model') {
          const reference = this.viewer.getReferenceScene(scriptNode.id);
          if (reference) applyVtkModelColor(reference, scriptNode.color);
        }
        continue;
      }
      scriptNode.bodyIds.forEach((bodyId, index) => {
        if (!this.bodies.has(bodyId)) return;
        this.viewer.setBodyColor(
          bodyId,
          this.primitiveColorFor(scriptNode, index, colorMode),
        );
        this.viewer.setBodyOpacity(bodyId, scriptNode.opacity);
        this.viewer.setBodyVisible(
          bodyId,
          this.tree.visiblePrimitive(scriptNode, bodyId),
        );
      });
    }
    // Visibility changes alter what Fit View frames and how far the camera may
    // zoom, so keep the adaptive range in sync.
    this.viewer.refreshRange();
  }

  /**
   * Effective display colour of one primitive. A user override from the
   * primitive list always wins; otherwise PM nodes follow the global colour
   * logic (service colour or one node colour).
   */
  private primitiveColorFor(
    node: ScriptNode,
    index: number,
    mode: PmColorMode = getPmColorMode(),
  ): string {
    const override = node.primitiveColors[String(index)];
    if (override) return override;
    if (node.type === 'pm' && mode === 'primitive') {
      const service = node.pmPrimitiveColors[String(index)];
      if (service) return service;
    }
    return node.color;
  }

  private allScriptNodes(): ScriptNode[] {
    const result: ScriptNode[] = [];
    const visit = (nodes: TreeNode[]): void => {
      for (const node of nodes) {
        if (node.type !== 'folder') result.push(node);
        else visit(this.tree.children(node.id));
      }
    };
    visit(this.tree.roots());
    return result;
  }

  // ---------- tree DOM events ----------

  private onTreeClick = (event: MouseEvent): void => {
    const target = event.target as HTMLElement;
    const row = target.closest<HTMLElement>('[data-node-id]');
    if (!row) return;
    const id = row.dataset.nodeId;
    if (!id) return;

    const actionEl = target.closest<HTMLElement>('[data-action]');
    const action = actionEl?.dataset.action;

    if (action === 'toggle') {
      const node = this.tree.get(id);
      if (node?.type === 'folder') {
        node.expanded = !node.expanded;
        this.renderTree();
      }
      return;
    }
    if (action === 'visible') {
      this.toggleNodeVisibility(id);
      return;
    }
    if (action === 'edit') {
      const node = this.tree.getScriptNode(id);
      if (node) this.openEditEditor(node);
      return;
    }
    if (action === 'delete') {
      this.deleteNode(id);
      return;
    }
    if (action === 'color' || action === 'opacity') return;

    const node = this.tree.get(id);
    // Re-rendering the tree on the first click replaces the row, so the
    // browser may never deliver a native `dblclick`. The second click still
    // carries `detail === 2`, which is what a real double-click produces.
    if (
      event.detail >= 2 &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.shiftKey &&
      (node?.type === 'pm' ||
        node?.type === 'sketch' ||
        node?.type === 'jsketch' ||
        node?.type === 'three-scene' ||
        node?.type === 'three-model' ||
        node?.type === 'vtk-model')
    ) {
      if (node.type === 'pm') this.openPmNodeDetails(id);
      else if (
        node.type === 'three-scene' ||
        node.type === 'three-model' ||
        node.type === 'vtk-model'
      ) {
        this.openEditEditor(node);
      } else if (node.type === 'jsketch') this.openJsketcherNodeById(id);
      else this.openSketchNodeById(id);
      return;
    }
    if (node?.type === 'folder') this.tree.expandAncestors(node.id);

    if (event.shiftKey) {
      const order = this.visibleNodeIds();
      const anchor = this.selectionAnchorId ?? this.selectedNodeId ?? id;
      const from = order.indexOf(anchor);
      const to = order.indexOf(id);
      if (from >= 0 && to >= 0) {
        const start = Math.min(from, to);
        const end = Math.max(from, to);
        this.applyNodeSelection(order.slice(start, end + 1));
        this.selectionAnchorId = anchor;
        this.clearSubSelections();
        this.renderPanels();
      } else {
        this.setNodeSelection([id]);
      }
      return;
    }

    if (event.ctrlKey || event.metaKey) {
      const anchor = this.selectionAnchorId;
      const ids = this.selectedNodeIds.includes(id)
        ? this.selectedNodeIds.filter((candidate) => candidate !== id)
        : [...this.selectedNodeIds, id];
      this.applyNodeSelection(ids);
      this.selectionAnchorId =
        anchor && ids.includes(anchor) ? anchor : (ids[0] ?? null);
      this.clearSubSelections();
      this.renderPanels();
      return;
    }

    this.selectNode(id);
  };

  private onTreeDoubleClick = (event: MouseEvent): void => {
    const target = event.target as HTMLElement;
    if (target.closest('[data-action]')) return;
    const row = target.closest<HTMLElement>('[data-node-id]');
    const id = row?.dataset.nodeId;
    if (!id) return;
    const node = this.tree.getScriptNode(id);
    if (
      !node ||
      (node.type !== 'pm' &&
        node.type !== 'sketch' &&
        node.type !== 'jsketch' &&
        node.type !== 'three-scene' &&
        node.type !== 'three-model' &&
        node.type !== 'vtk-model')
    ) {
      return;
    }
    event.preventDefault();
    if (node.type === 'pm') this.openPmNodeDetails(id);
    else if (
      node.type === 'three-scene' ||
      node.type === 'three-model' ||
      node.type === 'vtk-model'
    ) {
      this.openEditEditor(node);
    } else if (node.type === 'jsketch') this.openJsketcherNodeById(id);
    else this.openSketchNodeById(id);
  };

  // ---------- workspace persistence ----------

  private workspaceStorage(): WorkspaceStorage {
    return createWorkspaceStorage(this.filebrowserSession);
  }

  private joinWorkspacePath(directory: string, name: string): string {
    return directory ? `${directory}/${name}` : name;
  }

  private openSaveToWorkspace(nodes: TreeNode[]): void {
    if (!this.ready || this.isMutationBlocked()) return;
    const storage = this.workspaceStorage();
    this.workspaceDialog.open({
      mode: 'save',
      storage,
      onConfirm: async ({ directory }: WorkspaceDialogResult) => {
        await this.saveNodesToWorkspace(nodes, directory, storage);
      },
    });
  }

  private async saveNodesToWorkspace(
    nodes: TreeNode[],
    directory: string,
    storage: WorkspaceStorage,
  ): Promise<void> {
    let saved = 0;
    let skipped = 0;
    try {
      const listing = await storage.list(directory);
      const existing = new Set(listing.entries.map((entry) => entry.name));
      for (const node of nodes) {
        if (node.type === 'reference') {
          skipped += 1;
          continue;
        }
        if (node.type === 'folder') {
          const result = await this.writeWorkspaceFolderNode(
            node,
            directory,
            storage,
            existing,
          );
          saved += result.count;
        } else {
          const entry = await this.writeWorkspaceNodeFile(
            node,
            directory,
            storage,
            existing,
          );
          if (entry) saved += 1;
          else skipped += 1;
        }
      }
    } catch (error) {
      this.logPanel.fail('export', error, 'Geometry-tree workspace save failed');
      throw error;
    }
    this.logPanel.info(
      'export',
      `Saved ${saved} geometry-tree item(s) to ${storage.mode}:${
        directory || '/'
      }${skipped ? `; skipped ${skipped} reference node(s)` : ''}`,
    );
    this.showToast(
      t('toast.workspaceSaved', {
        count: saved,
        skipped,
      }),
    );
  }

  private async writeWorkspaceNodeFile(
    node: TreeNode,
    directory: string,
    storage: WorkspaceStorage,
    existing: Set<string>,
  ): Promise<string | null> {
    const document = toWorkspaceNodeDocument(node);
    if (!document) return null;
    const fileName = uniqueWorkspaceName(existing, node.name, '.json');
    const result = await storage.write(
      this.joinWorkspacePath(directory, fileName),
      JSON.stringify(document, null, 2),
      'application/json',
    );
    existing.add(result.name);
    return result.name;
  }

  private async writeWorkspaceFolderNode(
    node: TreeNode,
    directory: string,
    storage: WorkspaceStorage,
    existing: Set<string>,
  ): Promise<{ entry: string; count: number }> {
    if (node.type !== 'folder') {
      throw new Error('Only folders can be written as workspace folders');
    }
    const dirName = uniqueWorkspaceName(existing, node.name);
    existing.add(dirName);
    const folderPath = this.joinWorkspacePath(directory, dirName);
    await storage.mkdir(folderPath);
    const childNames = new Set<string>();
    const children: WorkspaceFolderChild[] = [];
    let count = 1;
    for (const child of this.tree.children(node.id)) {
      if (child.type === 'reference') continue;
      if (child.type === 'folder') {
        const result = await this.writeWorkspaceFolderNode(
          child,
          folderPath,
          storage,
          childNames,
        );
        children.push({
          name: child.name,
          entry: result.entry,
          kind: 'folder',
        });
        count += result.count;
      } else {
        const entry = await this.writeWorkspaceNodeFile(
          child,
          folderPath,
          storage,
          childNames,
        );
        if (!entry) continue;
        children.push({ name: child.name, entry, kind: 'node' });
        count += 1;
      }
    }
    const manifest: WorkspaceFolderManifest = {
      format: WORKSPACE_TREE_FORMAT,
      version: WORKSPACE_TREE_VERSION,
      kind: 'folder',
      name: node.name,
      visible: node.visible,
      expanded: node.expanded,
      children,
    };
    const manifestResult = await storage.write(
      this.joinWorkspacePath(folderPath, WORKSPACE_FOLDER_MANIFEST),
      JSON.stringify(manifest, null, 2),
      'application/json',
    );
    if (manifestResult.name !== WORKSPACE_FOLDER_MANIFEST) {
      throw new Error(
        `Could not store ${WORKSPACE_FOLDER_MANIFEST}; the workspace returned "${manifestResult.name}"`,
      );
    }
    return { entry: dirName, count };
  }

  private openLoadFromWorkspace(): void {
    if (!this.ready || this.isMutationBlocked() || this.editor.isOpen) return;
    const selected = this.selectedNodeId
      ? this.tree.get(this.selectedNodeId)
      : null;
    const parentId = selected?.type === 'folder' ? selected.id : null;
    const storage = this.workspaceStorage();
    this.workspaceDialog.open({
      mode: 'load',
      storage,
      onConfirm: async ({ selection }: WorkspaceDialogResult) => {
        await this.loadWorkspaceSelection(selection, parentId, storage);
      },
    });
  }

  private async readWorkspaceNodeFile(
    entry: WorkspaceEntry,
    storage: WorkspaceStorage,
  ): Promise<LoadedWorkspaceNode> {
    const blob = await storage.read(entry.path);
    const fallbackName = entry.name.replace(/\.json$/i, '');
    return {
      kind: 'node',
      document: parseWorkspaceNodeDocument(await blob.text(), fallbackName),
    };
  }

  private async readWorkspaceFolder(
    directory: string,
    fallbackName: string,
    storage: WorkspaceStorage,
  ): Promise<LoadedWorkspaceNode> {
    try {
      const manifestBlob = await storage.read(
        this.joinWorkspacePath(directory, WORKSPACE_FOLDER_MANIFEST),
      );
      const manifest = parseWorkspaceFolderManifest(
        await manifestBlob.text(),
        fallbackName,
      );
      const children: LoadedWorkspaceNode[] = [];
      for (const child of manifest.children) {
        const childPath = this.joinWorkspacePath(directory, child.entry);
        if (child.kind === 'folder') {
          children.push(await this.readWorkspaceFolder(childPath, child.name, storage));
          continue;
        }
        const blob = await storage.read(childPath);
        children.push({
          kind: 'node',
          document: parseWorkspaceNodeDocument(
            await blob.text(),
            child.name.replace(/\.json$/i, ''),
          ),
        });
      }
      return {
        kind: 'folder',
        name: manifest.name,
        visible: manifest.visible,
        expanded: manifest.expanded,
        children,
      };
    } catch {
      // A normal workspace directory (for example a folder where several node
      // files were saved independently) has no manifest. Treat its JSON files
      // and subdirectories as a folder; unrelated JSON files are skipped.
      const listing = await storage.list(directory);
      const children: LoadedWorkspaceNode[] = [];
      for (const entry of listing.entries) {
        if (entry.type === 'directory') {
          children.push(await this.readWorkspaceFolder(entry.path, entry.name, storage));
          continue;
        }
        if (entry.type !== 'file' || entry.extension.toLowerCase() !== 'json') {
          continue;
        }
        try {
          children.push(await this.readWorkspaceNodeFile(entry, storage));
        } catch (readError) {
          this.logPanel.debug(
            'workspace',
            `Skipped "${entry.path}" while loading a folder: ${
              readError instanceof Error ? readError.message : String(readError)
            }`,
          );
        }
      }
      return {
        kind: 'folder',
        name: fallbackName,
        visible: true,
        expanded: true,
        children,
      };
    }
  }

  private async loadWorkspaceSelection(
    selection: WorkspaceEntry[],
    parentId: string | null,
    storage: WorkspaceStorage,
  ): Promise<void> {
    if (selection.length === 0) return;
    const loaded: LoadedWorkspaceNode[] = [];
    for (const entry of selection) {
      if (entry.type === 'directory') {
        loaded.push(await this.readWorkspaceFolder(entry.path, entry.name, storage));
      } else if (entry.type === 'file') {
        loaded.push(await this.readWorkspaceNodeFile(entry, storage));
      }
    }
    if (loaded.length === 0) return;
    const parent = parentId ? this.tree.get(parentId) : null;
    const mountId = parent?.type === 'folder' ? parent.id : null;
    this.busy = true;
    this.updateHistoryUI();
    try {
      const before = this.captureSnapshot();
      const pmIds: string[] = [];
      const created: string[] = [];
      for (const node of loaded) {
        const id = await this.createLoadedWorkspaceNode(node, mountId, pmIds);
        if (id) created.push(id);
      }
      if (mountId) this.tree.expandAncestors(mountId);
      this.applyNodeSelection(created);
      this.clearSubSelections();
      this.syncScene(true);
      this.renderPanels();
      this.updateEmptyState();
      this.commitHistory(before);
      this.logPanel.info(
        'import',
        `Loaded ${created.length} geometry-tree item(s) from ${storage.mode}`,
      );
      this.showToast(t('toast.workspaceLoaded', { count: created.length }));
      if (this.bodies.size > 0) requestAnimationFrame(() => this.viewer.fit(true));
      if (pmIds.length > 0) void this.rebuildPmBodies(pmIds, 'import');
    } catch (error) {
      this.logPanel.fail('import', error, 'Geometry-tree workspace load failed');
      throw error;
    } finally {
      this.busy = false;
      this.updateHistoryUI();
    }
  }

  private async createLoadedWorkspaceNode(
    loaded: LoadedWorkspaceNode,
    parentId: string | null,
    pmIds: string[],
  ): Promise<string | null> {
    if (loaded.kind === 'folder') {
      const folder = this.tree.createFolder(loaded.name, parentId);
      folder.visible = loaded.visible;
      folder.expanded = loaded.expanded;
      for (const child of loaded.children) {
        await this.createLoadedWorkspaceNode(child, folder.id, pmIds);
      }
      return folder.id;
    }
    const document = loaded.document;
    if (document.kind === 'pm') {
      const node = this.tree.createPm(
        document.name,
        parentId,
        document.script,
        [],
        document.color,
        document.pmServiceUrl ?? null,
      );
      node.opacity = document.opacity;
      node.visible = document.visible;
      node.primitiveColors = { ...(document.primitiveColors ?? {}) };
      pmIds.push(node.id);
      return node.id;
    }
    if (document.kind === 'three-scene') {
      const node = this.tree.createThreeScene(
        document.name,
        parentId,
        document.script,
        document.color,
        document.threeScale ?? 1,
        document.threeUpAxis ?? 'y',
      );
      node.opacity = document.opacity;
      node.visible = document.visible;
      node.primitiveColors = { ...(document.primitiveColors ?? {}) };
      // syncScene() builds the reference group from the imported script.
      return node.id;
    }
    if (document.kind === 'three-model') {
      const node = this.tree.createThreeModel(
        document.name,
        parentId,
        document.script,
        document.color,
      );
      node.opacity = document.opacity;
      node.visible = document.visible;
      node.primitiveColors = { ...(document.primitiveColors ?? {}) };
      // syncScene() starts the asynchronous model-file load.
      return node.id;
    }
    if (document.kind === 'vtk-model') {
      const node = this.tree.createVtkModel(
        document.name,
        parentId,
        document.script,
        document.color,
      );
      node.opacity = document.opacity;
      node.visible = document.visible;
      node.primitiveColors = { ...(document.primitiveColors ?? {}) };
      // syncScene() builds the VTK reference group from the script.
      return node.id;
    }
    let bodyIds: string[] = [];
    try {
      const evaluated = await this.evaluateNodeScript(
        document.kind,
        document.script,
        undefined,
        undefined,
        document.name,
      );
      bodyIds = await this.registerEvaluatedBodies(document.kind, evaluated);
    } catch (error) {
      this.logPanel.warn(
        'import',
        `Loaded ${document.kind} node "${document.name}" without bodies: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
    const node =
      document.kind === 'jsketch'
        ? this.tree.createJsketcher(
            document.name,
            parentId,
            document.script,
            bodyIds,
            document.color,
          )
        : document.kind === 'sketch'
          ? this.tree.createSketch(
              document.name,
              parentId,
              document.script,
              bodyIds,
              document.color,
            )
          : this.tree.createGeometry(
            document.name,
            parentId,
            document.script,
            bodyIds,
            document.color,
          );
    node.opacity = document.opacity;
    node.visible = document.visible;
    node.primitiveColors = { ...(document.primitiveColors ?? {}) };
    return node.id;
  }

  private onTreeContextMenu = (event: MouseEvent): void => {
    const target = event.target as HTMLElement;
    const row = target.closest<HTMLElement>('[data-node-id]');
    const id = row?.dataset.nodeId;
    if (!id) return;
    const rowNode = this.tree.get(id);
    if (!rowNode) return;

    event.preventDefault();
    event.stopPropagation();
    // Right-clicking an unselected row selects it; right-clicking inside an
    // existing multi-selection keeps that selection. Single-target actions use
    // the first selected node.
    if (!this.selectedNodeIds.includes(id)) {
      this.selectNode(id);
    } else {
      this.selectedNodeId = this.selectedNodeIds[0] ?? null;
      this.renderPanels();
    }

    const primary = this.tree.get(this.selectedNodeId);
    const pmNode = primary?.type === 'pm' ? primary : null;
    const count = this.selectedNodeIds.length;
    const badge = count > 1 ? String(count) : undefined;
    const savableNodes = this.topLevelNodeIds(this.selectedNodeIds)
      .map((selectedId) => this.tree.get(selectedId))
      .filter(
        (node): node is TreeNode =>
          node !== null && node.type !== 'reference',
      );
    const items: ContextMenuItem[] = [];

    if (pmNode) {
      items.push(
        {
          id: 'expand-pm-node',
          label: t('tree.pmExpand'),
          icon: 'chevronDown',
          disabled: this.busy,
          action: () => this.openFeatureTreeFor(pmNode.id),
        },
        {
          id: 'execute-pm-node',
          label: t('tree.pmExecute'),
          icon: 'play',
          badge: 'PM',
          disabled: this.isMutationBlocked() || !this.ready,
          action: () => void this.executePmNode(pmNode),
        },
        {
          id: 'show-pm-results',
          label: t('tree.pmResults'),
          icon: 'layers',
          disabled: this.busy,
          action: () => this.showPmResults(pmNode.id),
        },
      );
      if (pmCreatorTypeFromScript(pmNode.script) === 'PlanegcsScript') {
        items.push({
          id: 'edit-pm-sketch',
          label: t('tree.pmSketchEdit'),
          icon: 'sketch',
          badge: 'SKETCH',
          disabled: this.isMutationBlocked() || !this.ready,
          action: () => this.openPlanegcsSketch(pmNode),
        });
      }
    }

    if (count === 1 && primary && primary.type !== 'folder') {
      const scriptNode = primary;
      items.push({
        id: 'clip-node',
        label: this.nodeClipPlanes.has(scriptNode.id)
          ? t('tree.clipNodeOff')
          : t('tree.clipNode'),
        icon: 'clip',
        disabled: !this.ready || this.busy,
        action: () => this.toggleNodeClipping(scriptNode),
      });
    }

    if (primary?.type === 'reference') {
      const referenceNode = primary;
      items.push({
        id: 'replace-reference-model',
        label: t('tree.referenceReplace'),
        icon: 'upload',
        badge: 'CAD',
        disabled: this.isMutationBlocked() || !this.ready,
        action: () => this.pickReferenceFile(referenceNode),
      });
    }

    if (primary?.type === 'three-model') {
      const modelNode = primary;
      items.push({
        id: 'replace-three-model',
        label: t('tree.threeModelReplace'),
        icon: 'upload',
        badge: '3D',
        disabled: this.isMutationBlocked() || !this.ready,
        action: () => this.pickThreeModelFile(modelNode),
      });
    }

    if (primary?.type === 'vtk-model') {
      const modelNode = primary;
      items.push({
        id: 'replace-vtk-model',
        label: t('tree.vtkModelReplace'),
        icon: 'upload',
        badge: 'VTK',
        disabled: this.isMutationBlocked() || !this.ready,
        action: () => this.pickVtkModelFile(modelNode),
      });
    }

    if (primary?.type === 'sketch') {
      const sketchNode = primary;
      items.push(
        {
          id: 'edit-sketch',
          label: t('tree.sketchEdit'),
          icon: 'sketch',
          disabled: this.isMutationBlocked(),
          action: () => this.openSketchNodeById(sketchNode.id),
        },
        {
          id: 'edit-sketch-script',
          label: t('tree.sketchScript'),
          icon: 'edit',
          disabled: this.isMutationBlocked(),
          action: () => this.openEditEditor(sketchNode),
        },
        {
          id: 'sketch-generate-pm',
          label: t('tree.sketchGeneratePm'),
          icon: 'pm',
          badge: 'PM',
          disabled: this.isMutationBlocked() || !this.ready,
          action: () => void this.generatePmFromSketch(sketchNode),
        },
      );
    }

    if (primary?.type === 'jsketch') {
      const jsketchNode = primary;
      items.push(
        {
          id: 'edit-jsketch',
          label: t('tree.jsketchEdit'),
          icon: 'sketch',
          disabled: this.isMutationBlocked(),
          action: () => this.openJsketcherNodeById(jsketchNode.id),
        },
        {
          id: 'edit-jsketch-script',
          label: t('tree.sketchScript'),
          icon: 'edit',
          disabled: this.isMutationBlocked(),
          action: () => this.openEditEditor(jsketchNode),
        },
        {
          id: 'jsketch-generate-pm',
          label: t('tree.jsketchGeneratePm'),
          icon: 'pm',
          badge: 'PM',
          disabled: this.isMutationBlocked() || !this.ready,
          action: () => void this.generatePmFromJsketcher(jsketchNode),
        },
      );
    }

    if (savableNodes.length > 0) {
      items.push({
        id: 'save-to-workspace',
        label: t('tree.saveWorkspace'),
        icon: 'save',
        badge:
          savableNodes.length > 1 ? String(savableNodes.length) : undefined,
        separatorBefore: items.length > 0,
        disabled: this.isMutationBlocked() || !this.ready,
        action: () => this.openSaveToWorkspace(savableNodes),
      });
    }

    items.push(
      {
        id: 'copy-nodes',
        label: t('tree.copy'),
        icon: 'copy',
        badge,
        separatorBefore: items.length > 0,
        action: () => this.copySelectedNodes(),
      },
      {
        id: 'cut-nodes',
        label: t('tree.cut'),
        icon: 'cut',
        disabled: this.isMutationBlocked(),
        action: () => this.cutSelectedNodes(),
      },
      {
        id: 'paste-nodes',
        label: t('tree.paste'),
        icon: 'clipboard',
        badge: this.nodeClipboard ? String(this.nodeClipboard.items.length) : undefined,
        disabled: this.isMutationBlocked() || !this.nodeClipboard,
        action: () => this.pasteNodes(),
      },
      {
        id: 'toggle-node-visibility',
        label: t('tree.toggleSelected'),
        icon: 'eye',
        badge,
        separatorBefore: true,
        disabled: this.isMutationBlocked(),
        action: () => this.toggleSelectedNodesVisibility(),
      },
      {
        id: 'delete-nodes',
        label: t('tree.deleteNodes'),
        icon: 'trash',
        badge,
        danger: true,
        disabled: this.isMutationBlocked(),
        action: () => this.deleteNodes([...this.selectedNodeIds]),
      },
    );

    const anchor = this.treeHost.querySelector<HTMLElement>(
      `[data-node-id="${id}"]`,
    );
    this.pmNodeMenu.open(event.clientX, event.clientY, items, { anchor });
  };

  private onTreeColorInput = (event: Event): void => {
    const input = event.target as HTMLElement | null;
    if (!(input instanceof HTMLInputElement) || input.dataset.action !== 'color') return;
    if (this.isMutationBlocked()) return;
    const row = input.closest<HTMLElement>('[data-node-id]');
    const id = row?.dataset.nodeId;
    if (!id) return;
    const node = this.tree.getScriptNode(id);
    if (!node) return;
    this.beginAppearanceSession(node);
    node.color = input.value;
    if (node.type === 'pm' && getPmColorMode() === 'primitive') {
      // In per-primitive mode the node colour is inactive until edited. Once
      // it is edited every current primitive adopts it; later per-row edits
      // can still override individual primitives.
      node.primitiveColors = Object.fromEntries(
        node.bodyIds.map((_, index) => [String(index), input.value]),
      );
    } else {
      // Node-unified mode (and every non-PM node) uses the node colour.
      node.primitiveColors = {};
    }
    this.refreshBodyAppearance();
    this.renderPrimitiveList();
    this.renderInspector();
  };

  private onTreeOpacityInput = (event: Event): void => {
    const input = event.target as HTMLElement | null;
    if (!(input instanceof HTMLInputElement) || input.dataset.action !== 'opacity') return;
    if (this.isMutationBlocked()) return;
    const row = input.closest<HTMLElement>('[data-node-id]');
    const id = row?.dataset.nodeId;
    if (!id) return;
    const node = this.tree.getScriptNode(id);
    if (!node) return;
    this.beginAppearanceSession(node);
    const percent = Number(input.value);
    node.opacity = Number.isFinite(percent)
      ? Math.min(1, Math.max(0, percent / 100))
      : 1;
    const value = row.querySelector<HTMLElement>('.tree-appearance-value');
    if (value) value.textContent = `${Math.round(node.opacity * 100)}%`;
    this.refreshBodyAppearance();
    this.renderPrimitiveList();
    this.renderInspector();
  };

  private onTreeOpacityCommit = (event: Event): void => {
    const input = event.target as HTMLElement | null;
    if (!(input instanceof HTMLInputElement) || input.dataset.action !== 'opacity') return;
    this.flushAppearanceSession();
    this.renderTree();
  };

  private onTreeColorCommit = (event: Event): void => {
    const input = event.target as HTMLElement | null;
    if (!(input instanceof HTMLInputElement) || input.dataset.action !== 'color') return;
    this.flushAppearanceSession();
    this.renderTree();
  };

  private onPrimitiveClick = (event: MouseEvent): void => {
    const target = event.target as HTMLElement;
    const row = target.closest<HTMLElement>('[data-body-id]');
    const bodyId = row?.dataset.bodyId;
    if (!bodyId) return;
    // The colour swatch is an <input type="color">; its own input/change
    // handlers edit the colour and must not also change the row selection.
    if (target.closest('[data-action="primitive-color"]')) return;
    if (target.closest('[data-action="toggle-primitive"]')) {
      this.togglePrimitiveVisibility(bodyId);
      return;
    }
    if (event.shiftKey) {
      this.selectPrimitiveRange(bodyId);
      return;
    }
    this.selectPrimitive(bodyId, event.ctrlKey || event.metaKey);
  };

  private primitiveColorTarget(event: Event): {
    input: HTMLInputElement;
    node: ScriptNode;
    index: number;
  } | null {
    const input = (event.target as HTMLElement | null)?.closest<HTMLInputElement>(
      'input[data-action="primitive-color"]',
    );
    const bodyId = input?.closest<HTMLElement>('[data-body-id]')?.dataset.bodyId;
    if (!input || !bodyId) return null;
    const node = this.tree.nodeForBody(bodyId);
    if (!node) return null;
    const index = node.bodyIds.indexOf(bodyId);
    return index >= 0 ? { input, node, index } : null;
  }

  private onPrimitiveColorInput = (event: Event): void => {
    if (this.isMutationBlocked()) return;
    const target = this.primitiveColorTarget(event);
    if (!target) return;
    this.beginAppearanceSession(target.node);
    target.node.primitiveColors[String(target.index)] = target.input.value;
    this.refreshBodyAppearance();
  };

  private onPrimitiveColorCommit = (event: Event): void => {
    if (!this.primitiveColorTarget(event)) return;
    this.flushAppearanceSession();
    this.renderPrimitiveList();
  };

  private onPrimitiveContextMenu = (event: MouseEvent): void => {
    const target = event.target as HTMLElement | null;
    const row = target?.closest<HTMLElement>('[data-body-id]');
    const bodyId = row?.dataset.bodyId;
    if (!row || !bodyId || !this.bodies.has(bodyId)) return;
    event.preventDefault();
    event.stopPropagation();
    if (!this.selectedPrimitiveIds.includes(bodyId)) {
      this.selectPrimitive(bodyId);
    }
    const ids = [...this.selectedPrimitiveIds];
    if (ids.length === 0) return;
    const node = this.tree.getScriptNode(this.selectedNodeId);
    const items: ContextMenuItem[] = [
      {
        id: 'primitive-export',
        label: t('primitive.export'),
        icon: 'download',
        badge: String(ids.length),
        action: () => this.choosePrimitiveExportFormat(ids, 'separate', node),
      },
      {
        id: 'primitive-export-compound',
        label: t('primitive.exportCompound'),
        icon: 'box',
        badge: String(ids.length),
        disabled: ids.length < 2,
        action: () => this.choosePrimitiveExportFormat(ids, 'compound', node),
      },
    ];
    this.primitiveMenu.open(event.clientX, event.clientY, items, { anchor: row });
  };

  private choosePrimitiveExportFormat(
    ids: string[],
    mode: 'separate' | 'compound',
    node: ScriptNode | null,
  ): void {
    const count = ids.length;
    this.exportFormatDialog.open({
      titleKey:
        mode === 'compound'
          ? 'primitive.exportCompoundTitle'
          : 'primitive.exportTitle',
      hintKey:
        mode === 'compound'
          ? 'primitive.exportCompoundHint'
          : 'primitive.exportHint',
      params: { count },
      onChoose: (format) => {
        if (mode === 'compound') this.exportPrimitivesCompound(ids, format, node);
        else this.exportPrimitiveFiles(ids, format, node);
      },
    });
  }

  /** One download per selected primitive. */
  private exportPrimitiveFiles(
    ids: string[],
    format: ExportFormat,
    node: ScriptNode | null,
  ): void {
    const meta = EXPORT_META[format];
    const used = new Set<string>();
    let success = 0;
    for (const bodyId of ids) {
      const body = this.bodies.get(bodyId);
      if (!body) continue;
      const base = safeFileName(body.info.name || 'primitive') || 'primitive';
      let file = `${base}.${meta.extension}`;
      let suffix = 2;
      while (used.has(file.toLowerCase())) {
        file = `${base}-${suffix}.${meta.extension}`;
        suffix += 1;
      }
      used.add(file.toLowerCase());
      try {
        const data = this.client.exportBodies([bodyId], format);
        this.downloadBlob(data, file, meta.mime);
        success += 1;
        this.logPanel.info(
          'export',
          `Exported primitive "${body.info.name}"${node ? ` from "${node.name}"` : ''} to ${file.toUpperCase()} (${data.length} bytes)`,
        );
      } catch (error) {
        this.logPanel.fail(
          'export',
          error,
          `${meta.badge} export of primitive "${body.info.name}" failed`,
        );
        this.showToast(
          t('toast.exportFailed', { message: this.client.describeError(error) }),
          'error',
        );
      }
    }
    if (success > 0) {
      if (success === 1 && ids.length === 1) {
        const body = this.bodies.get(ids[0]);
        const base = safeFileName(body?.info.name || 'primitive') || 'primitive';
        this.showToast(
          t('toast.exported', { file: `${base}.${meta.extension}` }),
        );
      } else {
        this.showToast(t('toast.exportedCount', { count: success }));
      }
    }
  }

  /** One compound download for the whole primitive selection. */
  private exportPrimitivesCompound(
    ids: string[],
    format: ExportFormat,
    node: ScriptNode | null,
  ): void {
    if (ids.length < 2) return;
    const meta = EXPORT_META[format];
    const base = safeFileName(node?.name || 'compound') || 'compound';
    const file = `${base}-compound.${meta.extension}`;
    try {
      const data = this.client.exportBodies(ids, format);
      this.downloadBlob(data, file, meta.mime);
      this.logPanel.info(
        'export',
        `Exported ${ids.length} primitive(s)${node ? ` from "${node.name}"` : ''} as one compound to ${file.toUpperCase()} (${data.length} bytes)`,
      );
      this.showToast(t('toast.exported', { file }));
    } catch (error) {
      this.logPanel.fail(
        'export',
        error,
        `${meta.badge} compound export of ${ids.length} primitive(s) failed`,
      );
      this.showToast(
        t('toast.exportFailed', { message: this.client.describeError(error) }),
        'error',
      );
    }
  }

  // ---------- pick tree ----------

  private onPickTreeClick = (event: MouseEvent): void => {
    const target = event.target as HTMLElement;
    const category = target.closest<HTMLElement>('[data-category]');
    if (category) {
      const mode = category.dataset.category as PickCategory | undefined;
      if (!mode) return;
      if (this.expandedCategories.has(mode)) this.expandedCategories.delete(mode);
      else this.expandedCategories.add(mode);
      // A category selection stands for every pick in the group; the advanced
      // PM settings dialog reads it that way when adding vertices.
      this.selectedPickCategory = mode;
      this.selectedPickIds = [];
      this.selectedPickId = null;
      this.viewer.setSelections(
        this.picks
          .filter((entry) => entry.pick.mode === mode)
          .map((entry) => entry.pick),
      );
      this.renderPanels();
      return;
    }

    const row = target.closest<HTMLElement>('[data-pick-id]');
    const pickId = row?.dataset.pickId;
    if (!pickId) return;
    const entry = this.picks.find((candidate) => candidate.id === pickId);
    if (!entry) return;

    if (event.ctrlKey || event.metaKey) {
      this.selectedPickIds = this.selectedPickIds.includes(entry.id)
        ? this.selectedPickIds.filter((id) => id !== entry.id)
        : [...this.selectedPickIds, entry.id];
    } else {
      this.selectedPickIds = [entry.id];
    }
    this.selectedPickId = this.selectedPickIds[0] ?? null;
    this.selectedPickCategory = null;
    this.expandedCategories.add(entry.pick.mode);
    const owner = this.tree.nodeForBody(entry.pick.bodyId);
    if (owner) {
      this.applyNodeSelection([owner.id]);
      this.selectedPrimitiveId = entry.pick.bodyId;
      this.selectedPrimitiveIds = [entry.pick.bodyId];
      this.tree.expandAncestors(owner.id);
    }
    this.viewer.setSelections(
      this.selectedPickIds
        .map((id) => this.picks.find((candidate) => candidate.id === id)?.pick)
        .filter((pick): pick is PickResult => Boolean(pick)),
    );
    this.observeSketchPlanePicks();
    this.observeClipPlanePicks();
    this.renderPanels();
  };

  /**
   * Pick-tree context menu. Right-clicking an unselected row selects it first
   * (like a normal click), then offers the Brep-loader shortcut for the
   * current pick selection or selected pick category.
   */
  private onPickTreeContextMenu = (event: MouseEvent): void => {
    const target = event.target as HTMLElement;
    const row = target.closest<HTMLElement>('[data-pick-id]');
    const category = target.closest<HTMLElement>('[data-category]');
    if (!row && !category) return;
    event.preventDefault();

    if (row) {
      const pickId = row.dataset.pickId ?? '';
      const entry = this.picks.find((candidate) => candidate.id === pickId);
      if (!entry) return;
      if (!this.selectedPickIds.includes(entry.id)) {
        this.selectedPickIds = [entry.id];
        this.selectedPickId = entry.id;
        this.selectedPickCategory = null;
        this.expandedCategories.add(entry.pick.mode);
        const owner = this.tree.nodeForBody(entry.pick.bodyId);
        if (owner) {
          this.applyNodeSelection([owner.id]);
          this.selectedPrimitiveId = entry.pick.bodyId;
          this.selectedPrimitiveIds = [entry.pick.bodyId];
          this.tree.expandAncestors(owner.id);
        }
        this.viewer.setSelections([entry.pick]);
        this.renderPanels();
      }
    } else if (category) {
      const mode = category.dataset.category as PickCategory | undefined;
      if (!mode) return;
      if (this.selectedPickCategory !== mode || this.selectedPickIds.length > 0) {
        this.selectedPickCategory = mode;
        this.selectedPickIds = [];
        this.selectedPickId = null;
        this.viewer.setSelections(
          this.picks
            .filter((entry) => entry.pick.mode === mode)
            .map((entry) => entry.pick),
        );
        this.renderPanels();
      }
    }

    const refs = this.collectPickShapes();
    const blocked = !this.ready || this.isMutationBlocked() || this.editor.isOpen;
    this.pickTreeMenu.open(
      event.clientX,
      event.clientY,
      [
        {
          id: 'pick-create-pm-brep',
          label: t('pick.createBrepPm'),
          icon: 'box',
          disabled: blocked || refs.length === 0,
          action: () => void this.createBrepPmFromPicks(refs),
        },
      ],
      { anchor: row ?? category },
    );
  };

  /**
   * Shortcut for "Add PM" → Brep loader → add the picked shapes → confirm:
   * writes every picked shape to a BREP file and creates one loader node per
   * shape through the normal commit path.
   */
  private async createBrepPmFromPicks(refs: readonly PmShapeRef[]): Promise<void> {
    if (!this.ready || this.isMutationBlocked() || this.editor.isOpen) return;
    try {
      const definitions = await this.loadPmDefinitionsForUi();
      const creators = definitions.groups.flatMap((group) => group.creators);
      const loader =
        creators.find(
          (creator) =>
            creator.group === 'loader' && creator.key.toLowerCase() === 'brep',
        ) ??
        creators.find(
          (creator) =>
            creator.group === 'loader' &&
            loaderShapeWriterFormat(creator.define) === 'brep',
        );
      if (!loader) {
        this.showToast(t('toast.pmNoBrepLoader'), 'error');
        return;
      }
      const selection: PmModelSelection = {
        creator_key: loader.key,
        creator_group: loader.group,
        creator_home: loader.home,
        creator_define: loader.define,
        serviceUrl: loader.serviceUrl,
        serviceName: loader.serviceName,
      };
      this.logPanel.info(
        'pm',
        `Creating Brep loader node(s) from ${refs.length} pick-tree shape(s)`,
      );
      const init = await initPmCreator(selection);
      const base = buildPmSettingsResult(init.editorInit, init.fc, loader.label);
      await this.createLoaderNodesFromShapes(
        init,
        base,
        [...refs],
        selection,
        this.tree.creationParent(this.selectedNodeId),
      );
    } catch (error) {
      this.logPanel.fail(
        'pm',
        error,
        'Creating a Brep loader PM node from the pick tree failed',
      );
      this.showToast(this.pmErrorMessage(error), 'error');
    }
  }

  private clearPicks(): void {
    if (this.picks.length === 0) return;
    this.logPanel.debug('viewer', `Cleared ${this.picks.length} picked object(s)`);
    this.picks = [];
    this.selectedPickId = null;
    this.selectedPickIds = [];
    this.selectedPickCategory = null;
    this.viewer.clearSelection();
    this.renderPanels();
    this.showToast(t('toast.pickCleared'));
  }

  private removePick(entryId: string): void {
    this.picks = this.picks.filter((entry) => entry.id !== entryId);
    this.selectedPickIds = this.selectedPickIds.filter((id) => id !== entryId);
    this.selectedPickId = this.selectedPickIds[0] ?? null;
    if (
      this.selectedPickCategory &&
      !this.picks.some((entry) => entry.pick.mode === this.selectedPickCategory)
    ) {
      this.selectedPickCategory = null;
    }
    const remaining = this.picks.map((entry) => entry.pick);
    this.viewer.setSelections(remaining);
    this.renderPanels();
  }

  // ---------- viewer callbacks ----------

  private onHover = (pick: PickResult | null): void => {
    this.hover = pick;
    if (!this.selectedPickId && !this.selectedNodeId) {
      this.renderInspector();
      this.updateInspectorStatus();
    }
  };

  private onSelect = (selections: PickResult[], origin: SelectionOrigin): void => {
    if (origin !== 'user') return;
    // A sketch plane was requested: the next face pick becomes the plane and
    // does not enter the pick tree.
    if (this.sketchPlanePicking) {
      this.observeSketchPlaneSelection(selections);
    }
    if (this.clipPlanePicking) {
      this.observeClipPlaneSelection(selections);
    }

    const known = new Set(this.picks.map((entry) => entry.id));
    let firstNew: string | null = null;
    for (const pick of selections) {
      const key = pickKey(pick);
      if (known.has(key)) continue;
      known.add(key);
      this.picks.push({ id: key, pick });
      if (!firstNew) firstNew = key;
    }

    this.selectedPickIds = selections.map((pick) => pickKey(pick));
    this.selectedPickCategory = null;
    if (firstNew) {
      this.selectedPickId = firstNew;
    } else if (selections.length > 0) {
      this.selectedPickId = pickKey(selections[selections.length - 1]);
    } else {
      this.selectedPickId = null;
    }

    if (this.selectedPickId) {
      const entry = this.picks.find((candidate) => candidate.id === this.selectedPickId);
      if (entry) {
        this.expandedCategories.add(entry.pick.mode);
        const owner = this.tree.nodeForBody(entry.pick.bodyId);
        if (owner) {
          this.applyNodeSelection([owner.id]);
          this.selectedPrimitiveId = entry.pick.bodyId;
          this.selectedPrimitiveIds = [entry.pick.bodyId];
          this.tree.expandAncestors(owner.id);
        }
      }
    } else {
      this.selectedPrimitiveIds = [];
    }

    this.renderPanels();
  };

  private onViewChange = (view: ViewName | null): void => {
    this.activeView = view;
    this.updateViewUI();
  };

  /**
   * Viewport context menu. "Fit view" is built in; `registerViewerContextMenuItem`
   * appends future viewport actions at runtime.
   */
  private onViewerContextMenu = (x: number, y: number): void => {
    const items: ContextMenuItem[] = [
      {
        id: 'viewer-fit',
        label: t('viewer.contextFit'),
        icon: 'fit',
        action: () => {
          this.logPanel.debug('viewer', 'Fit view (viewport context menu)');
          this.viewer.fit(true);
        },
      },
      {
        id: 'viewer-appearance',
        label: t('viewer.editAppearance'),
        icon: 'palette',
        separatorBefore: true,
        disabled: this.viewer.getSelections().length === 0,
        action: () => this.openElementAppearance(),
      },
    ];
    for (const extra of this.viewerMenuItems) {
      items.push({
        id: extra.id,
        label: t(extra.labelKey),
        icon: extra.icon,
        separatorBefore: extra.separatorBefore ?? false,
        disabled: extra.disabled?.(),
        action: extra.action,
      });
    }
    this.viewerMenu.open(x, y, items);
  };

  private onLanguageChanged = (): void => {
    this.featureMenu.close();
    this.pmNodeMenu.close();
    this.pmResultMenu.close();
    this.viewerMenu.close();
    this.updateHint();
    this.updateModeUI();
    this.updateViewUI();
    this.updateRenderUI();
    this.refreshTopbarToggle();
    this.renderPanels();
    this.pmServicesPanel.refreshLanguage();
    this.renderSketchEngineSetting();
    this.renderPmSettingsMode();
    this.renderPmColorMode();
    this.updatePmTimeoutHint();
    this.updateKernelMemoryHint();
    this.updateKernelMemoryStatus();
    this.updatePmProgressUI();
    this.logPanel.refreshLanguage();
    this.viewer.setLanguage();
    this.editor.refreshLanguage();
    this.nameDialog.refreshLanguage();
    this.confirmDialog.refreshLanguage();
    this.resultViewer.refreshLanguage();
    this.pmModelDialog.refreshLanguage();
    this.pmSettingsDialog.refreshLanguage();
    this.jsonValueDialog.refreshLanguage();
    this.pmQuickEdit.refreshLanguage();
    this.vtkVisualizationPanel.refreshLanguage();
    this.fillPmQuickPanels();
    this.vtkViewer.refreshLanguage();
    this.sketchEditor.refreshLanguage();
    this.jsketcherEditor.refreshLanguage();
    this.sketchPlaneDialog.refreshLanguage();
    this.clipPlaneDialog.refreshLanguage();
    this.elementAppearanceDialog.refreshLanguage();
    this.modelReferenceDialog.refreshLanguage();
    this.workspaceReferenceDialog.refreshLanguage();
    this.drawingDialog.refreshLanguage();
    this.exportFormatDialog.refreshLanguage();
    this.workspaceDialog.refreshLanguage();
    this.assistantSettingsPanel?.refreshLanguage();
    this.workspacePanel?.refreshLanguage();
    this.assistantMount?.refreshLanguage();
  };

  // ---------- scene ----------

  private syncScene(fit: boolean): void {
    const scene = this.client.getScene();
    this.bodies.clear();
    for (const body of scene) this.bodies.set(body.info.id, body);
    this.viewer.syncBodies(scene);
    this.reconcileReferenceScenes();
    this.refreshBodyAppearance();
    // Body ids may have changed (PM re-evaluation, undo, paste); reattach
    // node-level section planes to the current primitives.
    this.applyAllNodeClipping();

    this.picks = this.picks.filter((entry) => this.bodies.has(entry.pick.bodyId));
    const knownPickIds = new Set(this.picks.map((entry) => entry.id));
    this.selectedPickIds = this.selectedPickIds.filter((id) => knownPickIds.has(id));
    this.selectedPickId = this.selectedPickIds[0] ?? null;
    if (
      this.selectedPickCategory &&
      !this.picks.some((entry) => entry.pick.mode === this.selectedPickCategory)
    ) {
      this.selectedPickCategory = null;
    }
    this.selectedPrimitiveIds = this.selectedPrimitiveIds.filter((id) =>
      this.bodies.has(id),
    );
    this.selectedPrimitiveId = this.selectedPrimitiveIds[0] ?? null;
    if (this.hover && !this.bodies.has(this.hover.bodyId)) this.hover = null;

    this.updateStats();
    this.updateEmptyState();
    this.renderPanels();
    if (fit) this.viewer.fit(true);
  }

  // ---------- rendering ----------

  private renderPanels(): void {
    this.renderTree();
    this.renderPrimitiveList();
    this.renderPickTree();
    this.renderFeatureTree();
    this.renderPmResults();
    this.renderInspector();
    this.pmQuickEdit.setTarget(this.quickEditTarget());
    this.vtkVisualizationPanel.setTarget(this.vtkVisualizationTarget());
    this.updateInspectorStatus();
    this.updateFileMenu();
    this.updateClipUI();
    this.scheduleTreePersist();
  }

  /** The quick-edit panel follows exactly one selected PM node. */
  private quickEditTarget(): PmQuickEditTarget | null {
    if (this.selectedNodeIds.length !== 1) return null;
    const node = this.tree.getScriptNode(this.selectedNodeIds[0]);
    if (!node || node.type !== 'pm') return null;
    return { id: node.id, name: node.name, script: node.script };
  }

  /** The visualization panel follows exactly one selected VTK reference model. */
  private vtkVisualizationTarget(): VtkVisualizationTarget | null {
    if (this.selectedNodeIds.length !== 1) return null;
    const node = this.tree.getScriptNode(this.selectedNodeIds[0]);
    if (!node || node.type !== 'vtk-model') return null;
    const reference = this.viewer.getReferenceScene(node.id);
    const info = reference ? getVtkModelInfo(reference) : null;
    if (!info) return null;
    let config: VtkVisualizationConfig | null = null;
    let meshMode: VtkMeshMode = 'surface';
    try {
      const document = parseVtkModelScript(node.script);
      config = document.visualization;
      meshMode = document.meshMode;
    } catch {
      config = null;
    }
    return { nodeId: node.id, nodeName: node.name, info, config, meshMode };
  }

  /**
   * Switch a VTK reference model between surface-only display (the default,
   * applying the ExtractSurface-style boundary filter while parsing) and the
   * full volume mesh. The choice is stored in the node script and the model
   * is re-parsed so the live scene and metadata reflect the selected scope.
   */
  private applyVtkModelMeshMode(
    nodeId: string,
    meshMode: VtkMeshMode,
  ): void {
    if (!this.ready) return;
    if (this.isMutationBlocked() || this.editor.isOpen) {
      this.showToast(t('toast.quickAddBusy'), 'error');
      return;
    }
    const node = this.tree.getScriptNode(nodeId);
    if (!node || node.type !== 'vtk-model') return;
    const source = withVtkModelMeshMode(node.script, meshMode);
    if (source === node.script) return;
    this.flushAppearanceSession();
    const before = this.captureSnapshot();
    node.script = source;
    this.syncScene(false);
    this.commitHistory(before);
    this.scheduleTreePersist();
    this.logPanel.info(
      'vtk',
      meshMode === 'volume'
        ? `Switched VTK model "${node.name}" to full volume mesh display`
        : `Switched VTK model "${node.name}" to surface-only display`,
    );
  }

  /**
   * Apply a visualization-panel colour configuration to the selected VTK
   * model. The config is stored in the node script (so undo/redo, reload,
   * workspace and scene archives preserve it) while the live Three.js scene
   * is recoloured without reparsing the file.
   */
  private async applyVtkVisualizationConfig(
    nodeId: string,
    config: VtkVisualizationConfig | null,
  ): Promise<void> {
    if (!this.ready) return;
    if (this.isMutationBlocked() || this.editor.isOpen) {
      this.showToast(t('toast.quickAddBusy'), 'error');
      return;
    }
    const node = this.tree.getScriptNode(nodeId);
    if (!node || node.type !== 'vtk-model') return;
    const reference = this.viewer.getReferenceScene(nodeId);
    if (!reference) {
      this.showToast(t('vtkVis.noScene'), 'error');
      return;
    }
    const info = getVtkModelInfo(reference);
    if (!info) {
      this.showToast(t('vtkVis.noScene'), 'error');
      return;
    }
    let normalized: VtkVisualizationConfig | null = null;
    if (config) {
      try {
        normalized = normalizeVtkVisualizationConfig(info, config);
      } catch (error) {
        this.showToast(
          t('vtkVis.configInvalid', {
            message: error instanceof Error ? error.message : String(error),
          }),
          'error',
        );
        return;
      }
    }
    this.flushAppearanceSession();
    const before = this.captureSnapshot();
    const source = withVtkModelVisualization(node.script, normalized);
    if (source === node.script) {
      applyVtkVisualization(reference, normalized);
      return;
    }
    node.script = source;
    // Keep the existing parsed scene; only the stored visualisation changed.
    reference.group.userData.mclModelSource = source;
    applyVtkVisualization(reference, normalized);
    this.commitHistory(before);
    this.scheduleTreePersist();
    this.logPanel.info(
      'viewer',
      normalized
        ? `Applied VTK colouring to "${node.name}" (${normalized.association} ${normalized.array})`
        : `Cleared VTK colouring on "${node.name}"`,
    );
  }

  /**
   * Apply the quick-edit document through the shared PM feature-edit path, so
   * validation, auto-execute, history and error handling match the model tree.
   */
  private async applyPmQuickEdit(
    nodeId: string,
    document: PmFeatureCollection,
  ): Promise<void> {
    const node = this.tree.getScriptNode(nodeId);
    if (!node || node.type !== 'pm') {
      this.showToast(t('pmQuickEdit.nodeMissing'), 'error');
      return;
    }
    if (this.isMutationBlocked() || this.editor.isOpen) {
      this.showToast(t('toast.quickAddBusy'), 'error');
      return;
    }
    this.logPanel.debug('pm', `Quick edit applied to PM node "${node.name}"`);
    await this.applyFeatureDocument(node, document, null, 'toast.pmQuickEditApplied');
  }

  private renderTree(): void {
    const rows: string[] = [];
    const visit = (nodes: TreeNode[], depth: number): void => {
      for (const node of nodes) {
        rows.push(this.treeNodeMarkup(node, depth));
        // Appearance editing sits in its own row below the selected node so it
        // cannot interfere with double-clicking the node row itself.
        if (
          node.type !== 'folder' &&
          this.selectedNodeIds.length === 1 &&
          node.id === this.selectedNodeId
        ) {
          rows.push(this.treeAppearanceMarkup(node, depth));
        }
        if (node.type === 'folder' && node.expanded) {
          visit(this.tree.children(node.id), depth + 1);
        }
      }
    };
    visit(this.tree.roots(), 0);

    this.treeHost.innerHTML =
      rows.length > 0
        ? rows.join('')
        : `<div class="panel-empty small">
             <span class="panel-empty-title">${t('tree.empty')}</span>
             <span class="panel-empty-hint">${t('tree.emptyHint')}</span>
           </div>`;
  }

  private treeNodeMarkup(node: TreeNode, depth: number): string {
    const active = this.selectedNodeIds.includes(node.id) ? ' is-active' : '';
    const hidden = node.visible ? '' : ' is-hidden-node';
    const isFolder = node.type === 'folder';
    const effectiveHidden = this.tree.effectivelyVisible(node) ? '' : ' is-effectively-hidden';
    const count = isFolder
      ? this.tree.scriptNodes(node).length
      : node.type === 'three-scene' ||
          node.type === 'three-model' ||
          node.type === 'vtk-model'
        ? (this.viewer.getReferenceScene(node.id)?.stats.objectCount ?? 0)
        : node.bodyIds.length;
    const toggle = isFolder
      ? `<button class="tree-toggle${node.expanded ? ' is-open' : ''}" type="button" data-action="toggle" aria-label="${node.expanded ? t('tree.collapse') : t('tree.expand')}"><span class="icon">${icon('chevron')}</span></button>`
      : '<span class="tree-toggle tree-toggle-empty"></span>';
    const color =
      isFolder ||
      node.type === 'three-scene' ||
      node.type === 'three-model'
        ? ''
        : `<input class="tree-color" type="color" data-action="color" value="${node.color}" aria-label="${t('tree.color')}" title="${t('tree.color')}" />`;
    const editTitle =
      node.type === 'reference'
        ? t('tree.referenceReplace')
        : node.type === 'three-scene'
          ? t('tree.threeSceneEdit')
          : node.type === 'three-model'
            ? t('tree.threeModelReplace')
            : node.type === 'vtk-model'
              ? t('tree.vtkModelReplace')
              : t('tree.edit');
    const edit = isFolder
      ? ''
      : `<button class="row-icon" type="button" data-action="edit" title="${editTitle}" aria-label="${editTitle}"><span class="icon">${icon('edit')}</span></button>`;
    const eye = `<button class="row-icon" type="button" data-action="visible" title="${t('tree.toggleVisible')}" aria-label="${t('tree.toggleVisible')}"><span class="icon">${icon(node.visible ? 'eye' : 'eyeOff')}</span></button>`;
    const remove = `<button class="row-icon danger" type="button" data-action="delete" title="${t('tree.delete')}" aria-label="${t('tree.delete')}"><span class="icon">${icon('trash')}</span></button>`;

    return `
      <div class="tree-row${active}${hidden}${effectiveHidden}" data-node-id="${node.id}" style="padding-left:${6 + depth * 14}px">
        ${toggle}
        <span class="tree-type-icon">${
          isFolder
            ? icon(node.expanded ? 'folderOpen' : 'folder')
            : node.type === 'pm'
              ? renderPmIcon(
                  resolvePmIconName(pmCreatorTypeFromScript(node.script)),
                  'pm',
                  resolvePmIconService(pmCreatorTypeFromScript(node.script)),
                )
              : node.type === 'reference'
                ? icon('file')
                : node.type === 'three-scene'
                  ? icon('layers')
                  : node.type === 'three-model' || node.type === 'vtk-model'
                    ? icon('cubeOpen')
                    : icon(
                        node.type === 'sketch' || node.type === 'jsketch'
                          ? 'sketch'
                          : 'script',
                      )
        }</span>
        <span class="tree-name">${escapeHtml(node.name)}</span>
        <span class="tree-badge">${count}</span>
        ${color}
        ${eye}
        ${edit}
        ${remove}
      </div>`;
  }

  /** Inline opacity editor for the single selected script node. */
  private treeAppearanceMarkup(node: ScriptNode, depth: number): string {
    const percent = Math.round(node.opacity * 100);
    return `
      <div class="tree-appearance" data-node-id="${node.id}" style="padding-left:${6 + depth * 14 + 17 + 3}px">
        <span class="tree-appearance-label">${t('tree.opacity')}</span>
        <input class="tree-opacity" type="range" min="0" max="100" step="1" data-action="opacity" value="${percent}" aria-label="${t('tree.opacity')}" />
        <span class="tree-appearance-value">${percent}%</span>
      </div>`;
  }

  /**
   * The parametric tree follows the PM node opened by double-click or the PM
   * context menu, not the current geometry selection. Selection changes and
   * background re-renders leave the open tree and its tab alone.
   */
  private renderFeatureTree(): void {
    if (!this.featureStartupSettled) {
      this.featureStartupSettled = true;
      if (this.docks.getActivePanel('right')?.id === 'features') {
        this.docks.activatePanel('inspector');
      }
    }

    const node = this.tree.getScriptNode(this.featureNodeId);
    const pmNode = node?.type === 'pm' ? node : null;

    if (!pmNode) {
      const hadFeatureNode = this.featureNodeId !== null;
      this.featureNodeId = null;
      this.featureMenu.close();
      this.featureTree = null;
      this.featureTreeError = null;
      this.featureTreeKey = null;
      this.featureView.setModel(null, null, null);
      this.featureCount.textContent = '';
      this.docks.setPanelBadge('features', '');
      if (
        hadFeatureNode &&
        this.docks.getActivePanel('right')?.id === 'features'
      ) {
        this.docks.activatePanel('inspector');
      }
      return;
    }

    const key = `${pmNode.id}\u0000${pmNode.name}\u0000${pmNode.script}`;
    if (key !== this.featureTreeKey) {
      this.featureTreeKey = key;
      this.featureMenu.close();
      try {
        this.featureTree = parsePmFeatureTree(pmNode.script, pmNode.id, pmNode.name);
        this.featureTreeError = null;
      } catch (error) {
        this.featureTree = null;
        this.featureTreeError = error;
      }
    }

    this.featureView.setModel(
      this.featureTree,
      this.featureTreeError ? this.featureTreeErrorMessage(this.featureTreeError) : null,
      key,
    );
    this.featureCount.textContent = this.featureTree
      ? t('featureTree.count', { count: this.featureTree.featureCount })
      : '';
    this.docks.setPanelBadge(
      'features',
      this.featureTree ? String(this.featureTree.featureCount) : '',
    );
  }

  private featureTreeErrorMessage(error: unknown): string {
    if (!(error instanceof PmFeatureError)) {
      return this.client.describeError(error);
    }
    switch (error.code) {
      case 'json':
        return t('featureTree.errorJson', { message: error.message });
      case 'collection':
        return t('featureTree.errorCollection', { message: error.message });
      case 'feature':
        return t('featureTree.errorFeature', { message: error.message });
      default:
        return error.message;
    }
  }

  // ---------- PM execution results ----------

  /**
   * Render the captured raw `primitives[]` objects. Rows are independent of the
   * geometry selection and keep the objects exactly as the service returned
   * them; the only action is a read-only JSON viewer.
   */
  private renderPmResults(): void {
    const active = new Set(this.selectedPmResultIds);
    const rows = this.pmResultItems
      .map((item, index) => {
        const name = this.pmResultDisplayName(item, index);
        const domainId =
          typeof item.value.domain_id === 'string' ? item.value.domain_id.trim() : '';
        const domainType =
          typeof item.value.domain_type === 'string'
            ? item.value.domain_type.trim()
            : '';
        const domainText = [domainId, domainType].filter(Boolean).join(' · ');
        const hasBrep =
          typeof item.value.brep === 'string' && item.value.brep.trim().length > 0;
        const isActive = active.has(item.id);
        return `
          <div class="pm-result-row${isActive ? ' is-active' : ''}" role="option" aria-selected="${isActive}"
            data-result-id="${escapeHtml(item.id)}" data-node-id="${escapeHtml(item.nodeId)}"
            data-result-name="${escapeHtml(name)}" data-domain-id="${escapeHtml(domainId)}"
            data-domain-type="${escapeHtml(domainType)}" data-has-brep="${hasBrep}">
            <span class="pm-result-main">
              <span class="pm-result-name">${escapeHtml(name)}</span>
              <span class="pm-result-node">${escapeHtml(item.nodeName)}</span>
            </span>
            <span class="pm-result-meta">
              <span class="pm-result-domain${domainText ? '' : ' is-empty'}">${
                domainText ? escapeHtml(domainText) : t('pmResult.noDomain')
              }</span>
              <span class="pm-result-brep${hasBrep ? ' has-brep' : ' no-brep'}">${t(
                hasBrep ? 'pmResult.hasBrep' : 'pmResult.noBrep',
              )}</span>
            </span>
          </div>`;
      })
      .join('');

    this.pmResultHost.innerHTML =
      rows ||
      `<div class="panel-empty small">
         <span class="panel-empty-title">${t('pmResult.empty')}</span>
         <span class="panel-empty-hint">${t('pmResult.emptyHint')}</span>
       </div>`;
    const count = this.pmResultItems.length;
    this.pmResultCount.textContent = count > 0 ? String(count) : '';
    this.docks.setPanelBadge('pm-results', count > 0 ? String(count) : '');
  }

  private pmResultDisplayName(item: PmResultItem, index: number): string {
    const name = item.value.name;
    if (typeof name === 'string' && name.trim()) return name.trim();
    return `${item.nodeName} #${index + 1}`;
  }

  private onPmResultClick = (event: MouseEvent): void => {
    const target = event.target as HTMLElement;
    const row = target.closest<HTMLElement>('[data-result-id]');
    const id = row?.dataset.resultId;
    if (!id) return;
    const order = this.pmResultItems.map((item) => item.id);
    if (!order.includes(id)) return;

    if (event.shiftKey) {
      const anchor = this.pmResultAnchorId ?? this.selectedPmResultIds[0] ?? id;
      const from = order.indexOf(anchor);
      const to = order.indexOf(id);
      if (from >= 0 && to >= 0) {
        this.selectedPmResultIds = order.slice(
          Math.min(from, to),
          Math.max(from, to) + 1,
        );
        this.pmResultAnchorId = anchor;
      } else {
        this.selectedPmResultIds = [id];
        this.pmResultAnchorId = id;
      }
    } else if (event.ctrlKey || event.metaKey) {
      const anchor = this.pmResultAnchorId;
      this.selectedPmResultIds = this.selectedPmResultIds.includes(id)
        ? this.selectedPmResultIds.filter((candidate) => candidate !== id)
        : [...this.selectedPmResultIds, id];
      this.pmResultAnchorId =
        anchor && this.selectedPmResultIds.includes(anchor)
          ? anchor
          : (this.selectedPmResultIds[0] ?? null);
    } else {
      this.selectedPmResultIds = [id];
      this.pmResultAnchorId = id;
    }
    this.renderPmResults();
  };

  private onPmResultContextMenu = (event: MouseEvent): void => {
    const target = event.target as HTMLElement;
    const row = target.closest<HTMLElement>('[data-result-id]');
    const id = row?.dataset.resultId;
    if (!id) return;
    const item = this.pmResultItems.find((candidate) => candidate.id === id);
    if (!item) return;

    event.preventDefault();
    event.stopPropagation();
    // Right-clicking an unselected row selects it; right-clicking inside a
    // multi-selection keeps the selection for future batch actions.
    if (!this.selectedPmResultIds.includes(id)) {
      this.selectedPmResultIds = [id];
      this.pmResultAnchorId = id;
    }
    this.renderPmResults();

    const count = this.selectedPmResultIds.length;
    const selectedItems = this.selectedPmResults().map((entry) =>
      this.extractableResult(entry),
    );
    const extractable = this.resultExtractors.extractable(selectedItems);
    const blocked = !this.ready || this.isMutationBlocked() || this.editor.isOpen;
    this.featureMenu.close();
    this.pmNodeMenu.close();
    this.pmResultMenu.open(
      event.clientX,
      event.clientY,
      [
        {
          id: 'view-pm-result',
          label: t('pmResult.view'),
          icon: 'file',
          badge: count > 1 ? String(count) : undefined,
          action: () => this.viewPmResult(item),
        },
        {
          id: 'extract-pm-result-model',
          label: t('pmResult.extractModel'),
          icon: 'cubeOpen',
          badge: extractable.length > 1 ? String(extractable.length) : undefined,
          disabled: blocked || extractable.length === 0,
          action: () => void this.extractPmResults(item),
        },
      ],
      { anchor: row },
    );
  };

  private selectedPmResults(): PmResultItem[] {
    return this.selectedPmResultIds
      .map((id) => this.pmResultItems.find((candidate) => candidate.id === id))
      .filter((entry): entry is PmResultItem => Boolean(entry));
  }

  private extractableResult(item: PmResultItem): {
    id: string;
    name: string;
    nodeName: string;
    value: Record<string, unknown>;
    domainId: string;
    domainType: string;
  } {
    const index = this.pmResultItems.indexOf(item);
    return {
      id: item.id,
      name: this.pmResultDisplayName(item, index < 0 ? 0 : index),
      nodeName: item.nodeName,
      value: item.value,
      domainId:
        typeof item.value.domain_id === 'string' ? item.value.domain_id.trim() : '',
      domainType:
        typeof item.value.domain_type === 'string'
          ? item.value.domain_type.trim()
          : '',
    };
  }

  /**
   * Extract the selected execution results through their bound converters
   * (currently VTK results become new `vtk-model` tree nodes).
   */
  private async extractPmResults(fallback: PmResultItem): Promise<void> {
    if (!this.ready || this.isMutationBlocked() || this.editor.isOpen) {
      this.showToast(t('toast.quickAddBusy'), 'error');
      return;
    }
    const selected = this.selectedPmResults();
    const items = selected.length > 0 ? selected : [fallback];
    this.pmResultMenu.close();
    const parentId = this.tree.creationParent(this.selectedNodeId);
    let success = 0;
    let lastError: string | null = null;
    for (const item of items) {
      const extractable = this.extractableResult(item);
      const extractor = this.resultExtractors.resolve(
        extractable.domainId,
        extractable.domainType,
      );
      if (!extractor) continue;
      try {
        const extracted = await extractor.extract(extractable);
        const nodes = Array.isArray(extracted) ? extracted : [extracted];
        for (const node of nodes) {
          if (node.type !== 'vtk-model') {
            throw new Error(`Unsupported extracted node type "${node.type}".`);
          }
          await this.commitScriptNode(
            null,
            'vtk-model',
            node.name,
            node.script,
            parentId,
          );
          success += 1;
          this.logPanel.info(
            'pm',
            `Extracted ${extractable.domainType} result "${extractable.name}" as VTK reference model "${node.name}"`,
          );
        }
      } catch (error) {
        lastError = this.client.describeError(error);
        this.logPanel.fail(
          'pm',
          error,
          `Extracting result "${extractable.name}" as a reference model failed`,
        );
      }
    }
    if (success > 0) {
      this.showToast(t('toast.pmResultExtracted', { count: success }));
    } else {
      this.showToast(
        t('toast.pmResultExtractFailed', {
          message: lastError ?? t('toast.pmResultNoExtractor'),
        }),
        'error',
      );
    }
  }

  /** Bind or unbind the VTK viewer according to the local settings switch. */
  private syncVtkViewerBinding(): void {
    if (getVtkViewerEnabled()) {
      this.resultViewers.register(
        this.vtkViewer,
        VTK_VIEWER_DOMAIN_ID,
        VTK_RESULT_DOMAIN_TYPES,
      );
      return;
    }
    this.resultViewers.unregister(this.vtkViewer.viewerId);
  }

  /**
   * Dispatch the selected execution results to their bound viewers.
   *
   * Items sharing a viewer are handed over as one batch (the VTK viewer appends
   * them to the same scene). Items with a complete domain pair but no binding
   * open the generic JSON viewer; items missing either field are ignored.
   */
  private viewPmResult(fallback: PmResultItem): void {
    const selected = this.selectedPmResultIds
      .map((id) => this.pmResultItems.find((candidate) => candidate.id === id))
      .filter((item): item is PmResultItem => Boolean(item));
    const items = selected.length > 0 ? selected : [fallback];

    const viewable: ViewableResult[] = items.map((item) => {
      const index = this.pmResultItems.indexOf(item);
      return {
        id: item.id,
        name: this.pmResultDisplayName(item, index < 0 ? 0 : index),
        value: item.value,
        domainId:
          typeof item.value.domain_id === 'string' ? item.value.domain_id.trim() : '',
        domainType:
          typeof item.value.domain_type === 'string'
            ? item.value.domain_type.trim()
            : '',
      };
    });
    this.pmResultMenu.close();
    const groups = this.resultViewers.partition(viewable);
    for (const group of groups.bound) group.viewer.open(group.items);
    // Bound viewers receive every item in their group (the VTK viewer appends
    // them to one scene). The JSON fallback is a single modal, so it shows the
    // first unbound item and keeps the app-wide "primary selection" rule.
    const [primaryUnbound] = groups.unbound;
    if (primaryUnbound) {
      this.resultViewer.open(primaryUnbound.value, primaryUnbound.name);
    }
  }

  private openFeatureContextMenu(node: PmFeatureNode, event: MouseEvent): void {
    const anchor = this.featureTreeHost.querySelector<HTMLElement>(
      `[data-feature-path="${node.path}"]`,
    );
    const active = Boolean(this.activeFeatureDocument());
    const sourceReady = Boolean(this.selectedPmRootFeature());
    const blocked = this.isMutationBlocked() || !active;
    const sourceBlocked = blocked || !sourceReady;
    const rootNode = node.indices.length < 2;

    const items: ContextMenuItem[] = [
      {
        id: 'edit-feature',
        label: t('featureTree.editFeature'),
        icon: 'edit',
        disabled: blocked,
        action: () => this.openFeatureJsonEditor(node),
      },
      {
        id: 'add-child-feature',
        label: t('featureTree.addChildFeature'),
        icon: 'plus',
        disabled: sourceBlocked,
        action: () => void this.addChildFeature(node),
      },
      {
        id: 'add-sibling-feature',
        label: t('featureTree.addSiblingFeature'),
        icon: 'layers',
        disabled: sourceBlocked || rootNode,
        action: () => void this.addSiblingFeature(node),
      },
      {
        id: 'replace-feature',
        label: t('featureTree.replaceFeature'),
        icon: 'redo',
        disabled: sourceBlocked,
        action: () => void this.replaceFeature(node),
      },
      {
        id: 'extract-feature',
        label: t('featureTree.extractFeature'),
        icon: 'download',
        disabled: blocked,
        action: () => void this.extractFeature(node),
      },
      {
        id: 'copy-feature-json',
        label: t('featureTree.copyJson'),
        icon: 'file',
        badge: 'JSON',
        separatorBefore: true,
        action: () => this.copyFeatureJson(node),
      },
      {
        id: 'expand-feature-subtree',
        label: t('featureTree.expandSubtree'),
        icon: 'chevronDown',
        disabled: node.children.length === 0,
        separatorBefore: true,
        action: () => this.featureView.expandSubtree(node.path),
      },
      {
        id: 'collapse-feature-subtree',
        label: t('featureTree.collapseSubtree'),
        icon: 'chevron',
        disabled: node.children.length === 0,
        action: () => this.featureView.collapseSubtree(node.path),
      },
    ];

    for (const item of this.featureMenuItems) {
      items.push({
        id: item.id,
        label: t(item.labelKey),
        icon: item.icon,
        badge: item.badge,
        disabled: item.disabled?.(node) ?? false,
        separatorBefore: item.separatorBefore,
        action: () => item.action(node),
      });
    }

    items.push({
      id: 'delete-feature',
      label: t('featureTree.deleteFeature'),
      icon: 'trash',
      danger: true,
      separatorBefore: true,
      disabled: blocked || rootNode,
      action: () => void this.deleteFeature(node),
    });

    this.featureMenu.open(event.clientX, event.clientY, items, { anchor });
  }

  /** Copy the row's own feature JSON; children stay as separate rows. */
  private copyFeatureJson(node: PmFeatureNode): void {
    const text = JSON.stringify(node.feature, null, 2);
    if (!navigator.clipboard?.writeText) {
      this.showToast(t('toast.copyFailed'), 'error');
      return;
    }
    void navigator.clipboard.writeText(text).then(
      () => this.showToast(t('toast.featureCopied')),
      () => this.showToast(t('toast.copyFailed'), 'error'),
    );
  }

  private renderPrimitiveList(): void {
    const node = this.tree.getScriptNode(this.selectedNodeId);
    if (!node) {
      this.selectedPrimitiveId = null;
      this.selectedPrimitiveIds = [];
      this.primitiveHost.innerHTML = `<div class="panel-empty small">
        <span class="panel-empty-title">${t('primitive.empty')}</span>
        <span class="panel-empty-hint">${t('primitive.emptyHint')}</span>
      </div>`;
      this.primitiveCount.textContent = t('primitive.count', { count: 0 });
      this.docks.setPanelBadge('primitives', '');
      return;
    }

    const colorMode = getPmColorMode();
    const availableIds = new Set(
      node.bodyIds.filter((bodyId) => this.bodies.has(bodyId)),
    );
    this.selectedPrimitiveIds = this.selectedPrimitiveIds.filter((id) =>
      availableIds.has(id),
    );
    this.selectedPrimitiveId = this.selectedPrimitiveIds[0] ?? null;

    const rows = node.bodyIds
      .map((bodyId, index) => {
        const body = this.bodies.get(bodyId);
        if (!body) return '';
        const visible = this.tree.visiblePrimitive(node, bodyId);
        const active = this.selectedPrimitiveIds.includes(bodyId) ? ' is-active' : '';
        const hidden = visible ? '' : ' is-hidden-node';
        const color = this.primitiveColorFor(node, index, colorMode);
        return `
          <div class="primitive-row${active}${hidden}" data-body-id="${bodyId}">
            <input class="tree-color primitive-color" type="color" data-action="primitive-color" data-body-id="${bodyId}" value="${color}" aria-label="${t('primitive.color')}" title="${t('primitive.color')}" />
            <span class="primitive-main">
              <span class="primitive-name">${escapeHtml(body.info.name)}</span>
              <span class="primitive-meta">${t('primitive.withFaces', {
                faces: body.info.faceCount,
                edges: body.info.edgeCount,
              })}</span>
            </span>
            <button class="row-icon" type="button" data-action="toggle-primitive" title="${t('primitive.visible')}" aria-label="${t('primitive.visible')}" aria-pressed="${visible}"><span class="icon">${icon(visible ? 'eye' : 'eyeOff')}</span></button>
          </div>`;
      })
      .join('');

    this.primitiveHost.innerHTML =
      rows ||
      `<div class="panel-empty small">
         <span class="panel-empty-title">${t('insp.nodeEmpty')}</span>
       </div>`;
    this.primitiveCount.textContent = t('primitive.count', { count: node.bodyIds.length });
    this.docks.setPanelBadge('primitives', String(node.bodyIds.length));
  }

  private renderPickTree(): void {
    const known = new Set(this.picks.map((entry) => entry.id));
    this.selectedPickIds = this.selectedPickIds.filter((id) => known.has(id));
    this.selectedPickId = this.selectedPickIds[0] ?? null;
    if (
      this.selectedPickCategory &&
      !this.picks.some((entry) => entry.pick.mode === this.selectedPickCategory)
    ) {
      this.selectedPickCategory = null;
    }

    const groups = PICK_CATEGORIES.map((mode) => {
      const entries = this.picks.filter((entry) => entry.pick.mode === mode);
      const expanded = this.expandedCategories.has(mode);
      const children = expanded
        ? entries.map((entry) => this.pickEntryMarkup(entry)).join('')
        : '';
      const active = this.selectedPickCategory === mode ? ' is-active' : '';
      return `
        <div class="pick-cat-group">
          <button class="pick-cat${expanded ? ' is-open' : ''}${active}" type="button" data-category="${mode}" aria-expanded="${expanded}" aria-pressed="${this.selectedPickCategory === mode}">
            <span class="pick-cat-chevron"><span class="icon">${icon('chevron')}</span></span>
            <span class="pick-cat-icon"><span class="icon">${icon(mode)}</span></span>
            <span class="pick-cat-label">${t(PICK_CATEGORY_KEY[mode])}</span>
            <span class="pick-cat-en">${modeMeta(mode).english}</span>
            <span class="pick-cat-count">${entries.length}</span>
          </button>
          <div class="pick-cat-children">${children}</div>
        </div>`;
    }).join('');

    const hint =
      this.picks.length === 0
        ? `<div class="panel-empty small">
             <span class="panel-empty-title">${t('pickTree.empty')}</span>
             <span class="panel-empty-hint">${t('pickTree.emptyHint')}</span>
           </div>`
        : '';

    this.pickTreeHost.innerHTML = hint + groups;
    this.clearPicksButton.disabled = this.picks.length === 0;
    this.docks.setPanelBadge(
      'picks',
      this.picks.length > 0 ? String(this.picks.length) : '',
    );
  }

  private pickEntryMarkup(entry: PickEntry): string {
    const pick = entry.pick;
    const body = this.bodies.get(pick.bodyId);
    const bodyName = body ? body.info.name : pick.bodyId;
    let label: string;
    if (pick.mode === 'body') {
      label = t(PICK_CATEGORY_KEY.body);
    } else {
      label = `${t(PICK_CATEGORY_KEY[pick.mode])} #${pick.info.id}`;
    }
    const active = this.selectedPickIds.includes(entry.id) ? ' is-active' : '';
    return `
      <button class="pick-row${active}" type="button" data-pick-id="${entry.id}" aria-pressed="${this.selectedPickIds.includes(entry.id)}">
        <span class="pick-row-dot"></span>
        <span class="pick-row-label">${escapeHtml(label)}</span>
        <span class="pick-row-body">${escapeHtml(bodyName)}</span>
      </button>`;
  }

  private renderInspector(): void {
    const inspected = this.selectedPickEntry();
    const pick = inspected?.pick ?? (this.selectedNodeId ? null : this.hover);
    const preview = !inspected && !this.selectedNodeId && Boolean(this.hover);
    const body = pick ? (this.bodies.get(pick.bodyId)?.info ?? null) : null;

    renderInspector(this.inspector, {
      pick,
      body,
      preview,
      occ: this.getOccHandle(pick),
      node: pick ? null : this.nodeState(),
    });
    this.ensureAnimationInspectorTimer();
  }

  private nodeState(): InspectorNodeState | null {
    const node = this.tree.get(this.selectedNodeId);
    if (!node) return null;
    const primitives =
      node.type !== 'folder'
        ? node.bodyIds
            .map((bodyId) => this.bodies.get(bodyId)?.info)
            .filter((info): info is NonNullable<typeof info> => Boolean(info))
        : [];
    const modelDocument =
      node.type === 'three-model' ? tryParseThreeModelScript(node.script) : null;
    const vtkDocument =
      node.type === 'vtk-model' ? tryParseVtkModelScript(node.script) : null;
    return {
      node,
      visible: this.tree.effectivelyVisible(node),
      primitives,
      selectedBodyId:
        node.type !== 'folder' &&
        this.selectedPrimitiveId !== null &&
        node.bodyIds.includes(this.selectedPrimitiveId)
          ? this.selectedPrimitiveId
          : null,
      childCount: node.type === 'folder' ? this.tree.children(node.id).length : 0,
      threeScene:
        node.type === 'three-scene'
          ? {
              scale: node.threeScale,
              upAxis: node.threeUpAxis,
              stats: this.viewer.getReferenceScene(node.id)?.stats ?? null,
            }
          : node.type === 'three-model'
            ? {
                scale: modelDocument?.scale ?? 1,
                upAxis: modelDocument?.upAxis ?? 'y',
                stats: this.viewer.getReferenceScene(node.id)?.stats ?? null,
              }
            : node.type === 'vtk-model'
              ? {
                  scale: vtkDocument?.scale ?? 1,
                  upAxis: vtkDocument?.upAxis ?? 'z',
                  stats: this.viewer.getReferenceScene(node.id)?.stats ?? null,
                }
              : null,
      threeModel:
        node.type === 'three-model' && modelDocument
          ? {
              format: modelDocument.format,
              fileName: modelDocument.fileName,
              size: modelDocument.size,
            }
          : node.type === 'vtk-model' && vtkDocument
            ? {
                format: vtkDocument.format,
                fileName: vtkDocument.fileName,
                size: vtkDocument.size,
              }
            : null,
      animation:
        node.type === 'three-model'
          ? (this.viewer.getReferenceScene(node.id)?.getAnimationState() ?? null)
          : null,
    };
  }

  private selectedPickEntry(): PickEntry | null {
    if (!this.selectedPickId) return null;
    return this.picks.find((entry) => entry.id === this.selectedPickId) ?? null;
  }

  private inspectedPick(): PickResult | null {
    return this.selectedPickEntry()?.pick ?? null;
  }

  private updateInspectorStatus(): void {
    const entry = this.selectedPickEntry();
    const count = this.viewer.getSelections().length;
    const nodeCount = this.selectedNodeIds.length;
    const status = count > 1
      ? t('status.multiSelected', { count })
      : entry
        ? t('status.selected', { kind: modeMeta(entry.pick.mode).label })
        : nodeCount > 1
          ? t('status.nodesSelected', { count: nodeCount })
          : this.selectedNodeId
            ? t('status.nodeSelected')
            : this.hover
              ? t('status.hover')
              : t('status.ready');
    this.inspectorStatus.textContent = status;
    this.inspectorStatus.classList.toggle(
      'is-active',
      Boolean(entry || this.selectedNodeId),
    );
  }

  private updateStats(): void {
    let faces = 0;
    let edges = 0;
    let vertices = 0;
    for (const body of this.bodies.values()) {
      faces += body.info.faceCount;
      edges += body.info.edgeCount;
      vertices += body.info.vertexCount;
    }
    this.statsBodies.textContent = String(this.bodies.size);
    this.statsFaces.textContent = String(faces);
    this.statsEdges.textContent = String(edges);
    this.statsVertices.textContent = String(vertices);
  }

  private updateEmptyState(): void {
    const hasVisibleScene = this.allScriptNodes().some(
      (node) =>
        (node.type === 'three-scene' ||
          node.type === 'three-model' ||
          node.type === 'vtk-model') &&
        this.tree.effectivelyVisible(node) &&
        Boolean(this.viewer.getReferenceScene(node.id)),
    );
    this.emptyState.classList.toggle('is-hidden', this.bodies.size > 0 || hasVisibleScene);
  }

  // ---------- toolbar state ----------

  private setMode(mode: PickMode): void {
    if (mode === this.mode) return;
    this.mode = mode;
    this.updateModeUI();
    this.updateHint();
    this.viewer.setPickMode(mode);
    this.logPanel.debug('viewer', `Pick mode changed to ${mode}`);
  }

  private setRenderMode(mode: RenderMode): void {
    if (mode === this.renderMode) return;
    this.renderMode = mode;
    this.updateRenderUI();
    this.viewer.setRenderMode(mode);
    this.logPanel.debug('viewer', `Display mode changed to ${mode}`);
  }

  private setGridVisible(visible: boolean): void {
    if (visible === this.gridVisible) return;
    this.gridVisible = visible;
    this.updateGridUI();
    this.viewer.setGridVisible(visible);
    this.logPanel.debug('viewer', `Grid ${visible ? 'shown' : 'hidden'}`);
  }

  private setViewCubeVisible(visible: boolean): void {
    if (visible === this.viewCubeVisible) return;
    this.viewCubeVisible = visible;
    try {
      localStorage.setItem(VIEW_CUBE_KEY, visible ? '1' : '0');
    } catch {
      // Ignore storage failures.
    }
    this.updateGizmoUI();
  }

  private updateGizmoUI(): void {
    this.viewCubeContainer.classList.toggle('is-hidden', !this.viewCubeVisible);
    this.axisGizmoContainer.classList.toggle('is-hidden', this.viewCubeVisible);
    this.cubeButton.classList.toggle('is-active', this.viewCubeVisible);
    this.cubeButton.setAttribute('aria-pressed', String(this.viewCubeVisible));
    this.viewer.setViewCubeVisible(this.viewCubeVisible);
  }

  private onKeyDown = (event: KeyboardEvent): void => {
    const target = event.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable)
    ) {
      return;
    }
    if (this.editor.isOpen) return;
    // The sketch editor owns every key while it is open (its handler runs in
    // the capture phase); only plane-face picking is cancelled here.
    if (this.sketchPlaneDialog.isOpen) return;
    if (this.sketchEditor.isOpen()) return;
    if (this.jsketcherEditor.isOpen) return;
    // The confirm dialog owns Escape/Enter while it is open and must not let
    // a stray Escape clear the geometry-tree selection behind it.
    if (this.confirmDialog.isOpen) return;
    // The assistant question/permission panels own their keys (Escape cancels).
    if (this.assistantQuestionDialog.isOpen) return;
    if (this.assistantPermissionDialog.isOpen) return;
    if (this.modelReferenceDialog.isOpen) return;
    if (this.workspaceReferenceDialog.isOpen) return;
    if (this.drawingDialog.isOpen || this.drawingPreviewDialog.isOpen) return;
    if (this.clipPlaneDialog.isOpen || this.elementAppearanceDialog.isOpen) return;
    // The result viewers are non-modal tool windows: the editor behind them
    // keeps its shortcuts, while keys pressed inside a viewer belong to it.
    if (target?.closest('.floating-modal')) return;

    const key = event.key.toLowerCase();
    if (
      key === 'escape' &&
      (this.featureMenu.isOpen || this.pmNodeMenu.isOpen || this.pmResultMenu.isOpen)
    ) {
      event.preventDefault();
      this.featureMenu.close(true);
      this.pmNodeMenu.close(true);
      this.pmResultMenu.close(true);
      return;
    }
    const primaryModifier = event.metaKey || event.ctrlKey;
    if (primaryModifier && !event.altKey && (key === 'z' || key === 'y')) {
      event.preventDefault();
      if (key === 'y' || event.shiftKey) this.redo();
      else this.undo();
      return;
    }
    if (primaryModifier && !event.altKey && (key === 'c' || key === 'x' || key === 'v')) {
      event.preventDefault();
      if (key === 'c') this.copySelectedNodes();
      else if (key === 'x') this.cutSelectedNodes();
      else this.pasteNodes();
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey) return;

    if (key === '1') {
      this.setMode('vertex');
    } else if (key === '2') {
      this.setMode('edge');
    } else if (key === '3') {
      this.setMode('face');
    } else if (key === '4') {
      this.setMode('body');
    } else if (key === '5') {
      this.setMode('mixed');
    } else if (key === '6') {
      this.setMode('wire');
    } else if (key === '7') {
      this.setMode('shell');
    } else if (key === 'g') {
      this.setGridVisible(!this.gridVisible);
    } else if (key === '0') {
      this.viewer.setView('iso');
    } else if (key === 'f') {
      this.viewer.fit(true);
    } else if (key === 'z') {
      this.viewer.setZoomWindowMode(!this.viewer.isZoomWindowMode());
    } else if (key === 'escape' && this.viewer.isZoomWindowMode()) {
      this.viewer.setZoomWindowMode(false);
    } else if (key === 'escape') {
      this.selectedPmResultIds = [];
      this.pmResultAnchorId = null;
      this.applyNodeSelection([]);
      this.clearSubSelections();
      this.viewer.clearSelection();
      this.renderPanels();
    } else if (key === 'delete' || key === 'backspace') {
      if (this.selectedPickId) {
        event.preventDefault();
        this.removePick(this.selectedPickId);
      } else if (this.selectedNodeIds.length > 0) {
        event.preventDefault();
        this.deleteNodes([...this.selectedNodeIds]);
      }
    }
  };

  private updateModeUI(): void {
    for (const button of this.modeButtons) {
      const active = button.dataset.mode === this.mode;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-checked', String(active));
    }
    // The dropdown trigger mirrors the active mode's icon and label.
    this.pickModeLabel.textContent = modeMeta(this.mode).label;
    this.pickModeIcon.innerHTML = icon(this.mode);
  }

  // ---------- pick-mode dropdown ----------

  isPickMenuOpen(): boolean {
    return !this.pickMenu.hasAttribute('hidden');
  }

  private togglePickMenu(): void {
    this.setPickMenuOpen(!this.isPickMenuOpen());
  }

  private setPickMenuOpen(open: boolean, focus: 'first' | 'last' | 'none' = 'none'): void {
    if (this.isPickMenuOpen() === open) {
      if (open && focus !== 'none') this.focusPickMenuItem(focus);
      return;
    }
    this.pickMenu.toggleAttribute('hidden', !open);
    this.pickTrigger.setAttribute('aria-expanded', String(open));
    this.pickTrigger.classList.toggle('is-open', open);
    if (!open) {
      if (document.activeElement && this.pickMenu.contains(document.activeElement)) {
        this.pickTrigger.focus();
      }
      return;
    }
    if (focus !== 'none') this.focusPickMenuItem(focus);
  }

  private focusPickMenuItem(focus: 'first' | 'last'): void {
    const items = this.pickMenuItems();
    const target =
      focus === 'last'
        ? items[items.length - 1]
        : (items.find((item) => item.getAttribute('aria-checked') === 'true') ??
          items[0]);
    target?.focus();
  }

  private pickMenuItems(): HTMLButtonElement[] {
    return [...this.pickMenu.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')];
  }

  private onPickTriggerKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      event.stopPropagation();
      this.setPickMenuOpen(true, event.key === 'ArrowUp' ? 'last' : 'first');
    } else if (event.key === 'Escape' && this.isPickMenuOpen()) {
      event.preventDefault();
      event.stopPropagation();
      this.setPickMenuOpen(false);
    }
  };

  private onPickMenuItemClick = (event: Event): void => {
    const target = event.target as HTMLElement | null;
    const button = target?.closest<HTMLButtonElement>('[data-mode]');
    if (!button) return;
    const mode = button.dataset.mode as PickMode | undefined;
    if (mode) this.setMode(mode);
    this.setPickMenuOpen(false);
  };

  private onPickMenuKeyDown = (event: KeyboardEvent): void => {
    const items = this.pickMenuItems();
    if (items.length === 0) return;
    if (['ArrowDown', 'ArrowUp', 'Home', 'End', 'Escape', 'Tab'].includes(event.key)) {
      event.stopPropagation();
    }
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      const next = (index + step + items.length) % items.length;
      items[next].focus();
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      items[event.key === 'Home' ? 0 : items.length - 1].focus();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      this.setPickMenuOpen(false);
    } else if (event.key === 'Tab') {
      this.setPickMenuOpen(false);
    }
  };

  private onDocumentPointerDown = (event: PointerEvent): void => {
    const target = event.target as HTMLElement | null;
    if (this.isPickMenuOpen()) {
      if (!target?.closest('#pick-dropdown')) this.setPickMenuOpen(false);
    }
    if (this.isViewMenuOpen()) {
      if (!target?.closest('#view-dropdown')) this.setViewMenuOpen(false);
    }
    if (this.isRenderMenuOpen()) {
      if (!target?.closest('#render-dropdown')) this.setRenderMenuOpen(false);
    }
    if (this.isOutputMenuOpen()) {
      if (!target?.closest('#output-dropdown')) this.setOutputMenuOpen(false);
    }
  };

  // ---------- snapshot / drawing output dropdown ----------

  isOutputMenuOpen(): boolean {
    return !this.outputMenu.hasAttribute('hidden');
  }

  private toggleOutputMenu(): void {
    this.setOutputMenuOpen(!this.isOutputMenuOpen());
  }

  private setOutputMenuOpen(
    open: boolean,
    focus: 'first' | 'last' | 'none' = 'none',
  ): void {
    if (this.isOutputMenuOpen() === open) {
      if (open && focus !== 'none') this.focusOutputMenuItem(focus);
      return;
    }
    this.outputMenu.toggleAttribute('hidden', !open);
    this.outputTrigger.setAttribute('aria-expanded', String(open));
    this.outputTrigger.classList.toggle('is-open', open);
    if (!open) {
      if (document.activeElement && this.outputMenu.contains(document.activeElement)) {
        this.outputTrigger.focus();
      }
      return;
    }
    if (focus !== 'none') this.focusOutputMenuItem(focus);
  }

  private outputMenuItems(): HTMLButtonElement[] {
    return [
      ...this.outputMenu.querySelectorAll<HTMLButtonElement>(
        '[role="menuitem"]:not(:disabled)',
      ),
    ];
  }

  private focusOutputMenuItem(focus: 'first' | 'last'): void {
    const items = this.outputMenuItems();
    if (items.length === 0) return;
    (focus === 'last' ? items[items.length - 1] : items[0]).focus();
  }

  private onOutputTriggerKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      event.stopPropagation();
      this.setOutputMenuOpen(true, event.key === 'ArrowUp' ? 'last' : 'first');
    } else if (event.key === 'Escape' && this.isOutputMenuOpen()) {
      event.preventDefault();
      event.stopPropagation();
      this.setOutputMenuOpen(false);
    }
  };

  private onOutputMenuKeyDown = (event: KeyboardEvent): void => {
    const items = this.outputMenuItems();
    if (items.length === 0) return;
    if (['ArrowDown', 'ArrowUp', 'Home', 'End', 'Escape', 'Tab'].includes(event.key)) {
      event.stopPropagation();
    }
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      const next = (index + step + items.length) % items.length;
      items[next].focus();
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      items[event.key === 'Home' ? 0 : items.length - 1].focus();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      this.setOutputMenuOpen(false);
    } else if (event.key === 'Tab') {
      this.setOutputMenuOpen(false);
    }
  };

  // ---------- top toolbar collapse ----------

  private setupTopbarToggle(): void {
    let stored: string | null = null;
    try {
      stored = localStorage.getItem('mcl_web_topbar_open');
    } catch {
      stored = null;
    }
    this.applyTopbarOpen(stored !== '0');
    this.topbarToggle.addEventListener('click', () => {
      this.applyTopbarOpen(!this.topbarOpen);
      try {
        localStorage.setItem('mcl_web_topbar_open', this.topbarOpen ? '1' : '0');
      } catch {
        // Private mode or a full quota: collapsing still works for this session.
      }
    });
  }

  isTopbarOpen(): boolean {
    return this.topbarOpen;
  }

  private applyTopbarOpen(open: boolean): void {
    this.topbarOpen = open;
    this.topbar.classList.toggle('is-collapsed', !open);
    this.topbar.inert = !open;
    this.topbar.setAttribute('aria-hidden', String(!open));
    document.documentElement.dataset.topbar = open ? 'open' : 'closed';
    this.topbarToggle.setAttribute('aria-expanded', String(open));
    this.refreshTopbarToggle();
    if (!open) {
      this.setPickMenuOpen(false);
      this.setViewMenuOpen(false);
      this.setRenderMenuOpen(false);
      this.setOutputMenuOpen(false);
    }
  }

  private refreshTopbarToggle(): void {
    const key: MessageKey = this.topbarOpen ? 'topbar.collapse' : 'topbar.expand';
    this.topbarToggle.dataset.tip = t(key);
    this.topbarToggle.setAttribute('aria-label', t(key));
  }

  /** Sketch mode reuses the top bar even when the CAD toolbar is collapsed. */
  private setTopbarSketchMode(active: boolean): void {
    if (active) {
      this.topbar.inert = false;
      this.topbar.removeAttribute('aria-hidden');
    } else {
      this.topbar.inert = !this.topbarOpen;
      this.topbar.setAttribute('aria-hidden', String(!this.topbarOpen));
    }
  }

  // ---------- standard-view dropdown ----------

  isViewMenuOpen(): boolean {
    return !this.viewMenu.hasAttribute('hidden');
  }

  private toggleViewMenu(): void {
    this.setViewMenuOpen(!this.isViewMenuOpen());
  }

  private setViewMenuOpen(
    open: boolean,
    focus: 'first' | 'last' | 'none' = 'none',
  ): void {
    if (this.isViewMenuOpen() === open) {
      if (open && focus !== 'none') this.focusViewMenuItem(focus);
      return;
    }
    this.viewMenu.toggleAttribute('hidden', !open);
    this.viewTrigger.setAttribute('aria-expanded', String(open));
    this.viewTrigger.classList.toggle('is-open', open);
    if (!open) {
      if (
        document.activeElement &&
        this.viewMenu.contains(document.activeElement)
      ) {
        this.viewTrigger.focus();
      }
      return;
    }
    if (focus !== 'none') this.focusViewMenuItem(focus);
  }

  private focusViewMenuItem(focus: 'first' | 'last'): void {
    const items = this.viewMenuItems();
    const target =
      focus === 'last'
        ? items[items.length - 1]
        : (items.find((item) => item.getAttribute('aria-checked') === 'true') ??
          items[0]);
    target?.focus();
  }

  private viewMenuItems(): HTMLButtonElement[] {
    return [...this.viewMenu.querySelectorAll<HTMLButtonElement>('[data-view]')];
  }

  private onViewTriggerKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      event.stopPropagation();
      this.setViewMenuOpen(true, event.key === 'ArrowUp' ? 'last' : 'first');
    } else if (event.key === 'Escape' && this.isViewMenuOpen()) {
      event.preventDefault();
      event.stopPropagation();
      this.setViewMenuOpen(false);
    }
  };

  private onViewMenuItemClick = (event: Event): void => {
    const target = event.target as HTMLElement | null;
    const button = target?.closest<HTMLButtonElement>('[data-view]');
    if (!button) return;
    const view = button.dataset.view as ViewName | undefined;
    if (view && VIEW_KEYS.includes(view)) this.viewer.setView(view);
    this.setViewMenuOpen(false);
  };

  private onViewMenuKeyDown = (event: KeyboardEvent): void => {
    const items = this.viewMenuItems();
    if (items.length === 0) return;
    if (['ArrowDown', 'ArrowUp', 'Home', 'End', 'Escape', 'Tab'].includes(event.key)) {
      event.stopPropagation();
    }
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      const next = (index + step + items.length) % items.length;
      items[next].focus();
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      items[event.key === 'Home' ? 0 : items.length - 1].focus();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      this.setViewMenuOpen(false);
    } else if (event.key === 'Tab') {
      this.setViewMenuOpen(false);
    }
  };

  // ---------- display-mode dropdown ----------

  isRenderMenuOpen(): boolean {
    return !this.renderMenu.hasAttribute('hidden');
  }

  private toggleRenderMenu(): void {
    this.setRenderMenuOpen(!this.isRenderMenuOpen());
  }

  private setRenderMenuOpen(
    open: boolean,
    focus: 'first' | 'last' | 'none' = 'none',
  ): void {
    if (this.isRenderMenuOpen() === open) {
      if (open && focus !== 'none') this.focusRenderMenuItem(focus);
      return;
    }
    this.renderMenu.toggleAttribute('hidden', !open);
    this.renderTrigger.setAttribute('aria-expanded', String(open));
    this.renderTrigger.classList.toggle('is-open', open);
    if (!open) {
      if (
        document.activeElement &&
        this.renderMenu.contains(document.activeElement)
      ) {
        this.renderTrigger.focus();
      }
      return;
    }
    if (focus !== 'none') this.focusRenderMenuItem(focus);
  }

  private focusRenderMenuItem(focus: 'first' | 'last'): void {
    const items = this.renderMenuItems();
    const target =
      focus === 'last'
        ? items[items.length - 1]
        : (items.find((item) => item.getAttribute('aria-checked') === 'true') ??
          items[0]);
    target?.focus();
  }

  private renderMenuItems(): HTMLButtonElement[] {
    return [
      ...this.renderMenu.querySelectorAll<HTMLButtonElement>(
        '[role="menuitemradio"]',
      ),
    ];
  }

  private onRenderTriggerKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      event.stopPropagation();
      this.setRenderMenuOpen(true, event.key === 'ArrowUp' ? 'last' : 'first');
    } else if (event.key === 'Escape' && this.isRenderMenuOpen()) {
      event.preventDefault();
      event.stopPropagation();
      this.setRenderMenuOpen(false);
    }
  };

  private onRenderMenuItemClick = (event: Event): void => {
    const target = event.target as HTMLElement | null;
    const button = target?.closest<HTMLButtonElement>('[data-render]');
    if (!button) return;
    const mode = button.dataset.render as RenderMode | undefined;
    if (mode && RENDER_MODES.includes(mode)) this.setRenderMode(mode);
    this.setRenderMenuOpen(false);
  };

  private onRenderMenuKeyDown = (event: KeyboardEvent): void => {
    const items = this.renderMenuItems();
    if (items.length === 0) return;
    if (['ArrowDown', 'ArrowUp', 'Home', 'End', 'Escape', 'Tab'].includes(event.key)) {
      event.stopPropagation();
    }
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      const next = (index + step + items.length) % items.length;
      items[next].focus();
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      items[event.key === 'Home' ? 0 : items.length - 1].focus();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      this.setRenderMenuOpen(false);
    } else if (event.key === 'Tab') {
      this.setRenderMenuOpen(false);
    }
  };

  private onZoomWindowChange = (active: boolean): void => {
    this.zoomWindowButton.classList.toggle('is-active', active);
    this.zoomWindowButton.setAttribute('aria-pressed', String(active));
    this.logPanel.debug(
      'viewer',
      active ? 'Zoom-window mode armed' : 'Zoom-window mode cleared',
    );
  };

  private updateViewUI(): void {
    for (const button of this.viewButtons) {
      const active = this.activeView !== null && button.dataset.view === this.activeView;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-checked', String(active));
    }
    const meta = this.activeView ? VIEW_META[this.activeView] : null;
    this.viewModeLabel.textContent = meta ? t(meta.labelKey) : t('view.group');
    this.viewModeIcon.innerHTML = icon(meta?.icon ?? 'iso');
  }

  private updateRenderUI(): void {
    for (const button of this.renderButtons) {
      const active = button.dataset.render === this.renderMode;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-checked', String(active));
    }
    // The dropdown trigger mirrors the active mode's icon and label.
    const meta = RENDER_META[this.renderMode];
    this.renderModeLabel.textContent = t(meta.labelKey);
    this.renderModeIcon.innerHTML = icon(meta.icon);
  }

  private updateGridUI(): void {
    this.gridButton.classList.toggle('is-active', this.gridVisible);
    this.gridButton.setAttribute('aria-pressed', String(this.gridVisible));
  }

  private updateThemeUI(): void {
    for (const button of this.themeButtons) {
      const active = button.dataset.themeMode === this.theme.mode;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', String(active));
    }
  }

  private updateHint(): void {
    this.hintMode.textContent = modeMeta(this.mode).hint;
  }

  private setCreateEnabled(enabled: boolean): void {
    this.newGeometryButton.disabled = !enabled;
    this.newPmButton.disabled = !enabled;
    this.addPmButton.disabled = !enabled;
    this.newSketchButton.disabled = !enabled;
    this.newFolderButton.disabled = !enabled;
    this.loadWorkspaceButton.disabled = !enabled;
    this.loaderImportButton.disabled = !enabled || this.loaderImportBusy;
    this.drawingButton.disabled = !enabled || this.drawingBusy;
  }

  private hideLoading(): void {
    if (!this.loading.isConnected || this.loading.classList.contains('is-ready')) return;
    // The boot CSS keeps the raw application hidden until this point so the
    // first paint only shows the styled loading card.
    document.documentElement.dataset.appReady = '1';
    // The engine animation hands over to the MCL wordmark before the overlay
    // fades out, so startup ends with the system logo rather than a spinner.
    this.loading.classList.add('is-ready');
    this.loading.setAttribute('aria-busy', 'false');
    this.loadingStatus.textContent = t('loading.ready');
    window.setTimeout(() => {
      this.loading.classList.add('is-hidden');
      window.setTimeout(() => this.loading.remove(), 650);
    }, 700);
  }

  private showLoadingError(error: unknown): void {
    this.logPanel.fail('kernel', error, 'Kernel initialization failed');
    const message = this.client.describeError(error);
    this.loading.classList.add('is-error');
    this.loadingStatus.textContent = t('loading.error');
    this.loadingError.hidden = false;
    this.loadingError.textContent = message;
    this.reloadButton.hidden = false;
    this.setCreateEnabled(false);
  }

  private showToast(message: string, kind: 'info' | 'error' = 'info'): void {
    const toast = document.createElement('div');
    toast.className = `toast${kind === 'error' ? ' is-error' : ''}`;
    toast.textContent = message;
    this.toastHost.append(toast);
    requestAnimationFrame(() => toast.classList.add('is-visible'));
    window.setTimeout(() => {
      toast.classList.remove('is-visible');
      window.setTimeout(() => toast.remove(), 350);
    }, 2800);
  }
}