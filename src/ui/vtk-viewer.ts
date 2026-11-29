/**
 * VTK execution-result viewer.
 *
 * One singleton instance owns a VTK.wasm render window and a list of imported
 * datasets. Opening it again appends to the same scene, so several PM results
 * can be inspected together. The VTK.wasm runtime bundle is loaded lazily on
 * the first open; the npm package only ships the JavaScript wrapper.
 */
import {
  parseVtkDataset,
  VtkDataError,
  type VtkPointArray,
  type VtkPolyGeometry,
} from '../cad/vtk-dataset';
import { ContextMenu, type ContextMenuItem } from './context-menu';
import { FloatingDialog } from './floating-dialog';
import { icon } from './icons';
import { t, type MessageKey } from './i18n';
import type { ResultViewerBinding, ViewableResult } from './result-viewer-registry';

/* The generated vtk-wasm typings are not published with the runtime-only npm
 * package, so the proxy surface stays deliberately loose here. */
interface VtkObject {
  readonly id: number;
  readonly state?: Record<string, unknown>;
  [key: string]: unknown;
}

type VtkNamespace = Record<string, (...args: unknown[]) => unknown>;

type ProjectionMode = 'parallel' | 'perspective';
type DisplayMode = 'surface' | 'surface-edges' | 'wireframe' | 'points';
type StandardView = 'iso' | 'front' | 'back' | 'left' | 'right' | 'top' | 'bottom';

interface VtkColoring {
  arrayIndex: number;
  /** Component index inside the point array; 0 for scalars. */
  component: number;
}

interface VtkDatasetEntry {
  id: string;
  name: string;
  domainType: string;
  sourceId: string;
  visible: boolean;
  actor: VtkObject;
  property: VtkObject;
  mapper: VtkObject;
  data: VtkObject;
  bounds: VtkPolyGeometry['bounds'];
  color: readonly [number, number, number];
  arrays: VtkPointArray[];
  coloring: VtkColoring | null;
  coloringRange: [number, number] | null;
}

type Vec3 = [number, number, number];

interface CameraStateSnapshot {
  position: Vec3;
  focal: Vec3;
  up: Vec3;
  parallelScale: number;
  viewAngle: number;
}

interface DragState {
  pointerId: number;
  mode: 'orbit' | 'pan';
  lastX: number;
  lastY: number;
}

const VTK_BACKGROUND_STORAGE_KEY = 'mcl_web_vtk_background';
const DEFAULT_VTK_BACKGROUND = '#0b0e13';
const COMPONENT_LABELS = ['X', 'Y', 'Z', 'W'];

function readStoredBackground(): string {
  try {
    const value = localStorage.getItem(VTK_BACKGROUND_STORAGE_KEY);
    if (value && /^#[0-9a-f]{6}$/i.test(value)) return value.toLowerCase();
  } catch {
    // Storage may be unavailable in private contexts.
  }
  return DEFAULT_VTK_BACKGROUND;
}

function hexToRgb(hex: string): Vec3 | null {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) return null;
  return [
    parseInt(hex.slice(1, 3), 16) / 255,
    parseInt(hex.slice(3, 5), 16) / 255,
    parseInt(hex.slice(5, 7), 16) / 255,
  ];
}

function formatScalar(value: number): string {
  if (!Number.isFinite(value)) return '—';
  const magnitude = Math.abs(value);
  if (magnitude !== 0 && (magnitude < 0.01 || magnitude >= 10000)) {
    return value.toExponential(2);
  }
  return String(Number(value.toFixed(3)));
}

function componentLabel(components: number, component: number): string {
  if (components <= 4) return COMPONENT_LABELS[component] ?? String(component + 1);
  return `C${component + 1}`;
}

// ---------- small vector helpers ----------

function addVec(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function subVec(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function scaleVec(a: Vec3, factor: number): Vec3 {
  return [a[0] * factor, a[1] * factor, a[2] * factor];
}

function dotVec(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function crossVec(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function lengthVec(a: Vec3): number {
  return Math.hypot(a[0], a[1], a[2]);
}

function normalizeVec(a: Vec3): Vec3 {
  const length = lengthVec(a);
  if (length < 1e-12) return [0, 0, 0];
  return scaleVec(a, 1 / length);
}

/** Rotate `vector` around the unit `axis` using Rodrigues' formula. */
function rotateVec(vector: Vec3, axis: Vec3, angle: number): Vec3 {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const cross = crossVec(axis, vector);
  const projection = scaleVec(axis, dotVec(axis, vector) * (1 - cos));
  return [
    vector[0] * cos + cross[0] * sin + projection[0],
    vector[1] * cos + cross[1] * sin + projection[1],
    vector[2] * cos + cross[2] * sin + projection[2],
  ];
}

function toVec3(value: unknown): Vec3 | null {
  if (Array.isArray(value) || ArrayBuffer.isView(value)) {
    const array = value as ArrayLike<number>;
    if (array.length >= 3) {
      return [Number(array[0]), Number(array[1]), Number(array[2])];
    }
  }
  return null;
}

/**
 * Browser-local switch for the VTK result viewer. When disabled, the viewer's
 * `(domain_id, domain_type)` bindings are removed from the registry, so VTK
 * results fall back to the generic read-only JSON viewer.
 */
const VTK_VIEWER_STORAGE_KEY = 'mcl_web_vtk_viewer';

export function getVtkViewerEnabled(): boolean {
  try {
    return localStorage.getItem(VTK_VIEWER_STORAGE_KEY) !== '0';
  } catch {
    return true;
  }
}

export function setVtkViewerEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(VTK_VIEWER_STORAGE_KEY, enabled ? '1' : '0');
  } catch {
    // Storage may be unavailable in private contexts.
  }
}

const DATASET_COLORS: ReadonlyArray<readonly [number, number, number]> = [
  [0.32, 0.64, 0.96],
  [0.95, 0.58, 0.26],
  [0.42, 0.82, 0.52],
  [0.87, 0.38, 0.48],
  [0.66, 0.52, 0.94],
  [0.93, 0.78, 0.32],
  [0.30, 0.82, 0.82],
  [0.86, 0.48, 0.78],
];

const VIEW_OFFSETS: Record<StandardView, readonly [number, number, number]> = {
  iso: [1, -1, 0.82],
  front: [0, -1, 0],
  back: [0, 1, 0],
  left: [-1, 0, 0],
  right: [1, 0, 0],
  top: [0, 0, 1],
  bottom: [0, 0, -1],
};

const VIEW_UPS: Record<StandardView, readonly [number, number, number]> = {
  iso: [0, 0, 1],
  front: [0, 0, 1],
  back: [0, 0, 1],
  left: [0, 0, 1],
  right: [0, 0, 1],
  top: [0, 1, 0],
  bottom: [0, -1, 0],
};

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function requireElement<T extends Element>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`Missing element: ${selector}`);
  return element as T;
}

function asObject(value: unknown): VtkObject {
  return value as VtkObject;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function errorKey(error: VtkDataError): MessageKey {
  switch (error.code) {
    case 'xml':
      return 'vtk.error.xml';
    case 'type':
      return 'vtk.error.type';
    case 'empty':
      return 'vtk.error.empty';
    case 'unsupported':
      return 'vtk.error.unsupported';
    case 'too-large':
      return 'vtk.error.tooLarge';
    case 'malformed':
    default:
      return 'vtk.error.malformed';
  }
}

export class VtkViewer implements ResultViewerBinding {
  readonly viewerId = 'vtk';

  private readonly modal = requireElement<HTMLElement>('#vtk-modal');
  private readonly dialog = requireElement<HTMLElement>('#vtk-dialog');
  private readonly floating = new FloatingDialog({
    overlay: this.modal,
    dialog: this.dialog,
    handle: requireElement<HTMLElement>('#vtk-dialog .vtk-head'),
    minWidth: 520,
    minHeight: 360,
  });
  private readonly closeButton = requireElement<HTMLButtonElement>('#vtk-close');
  private readonly fitButton = requireElement<HTMLButtonElement>('#vtk-fit');
  private readonly clearButton = requireElement<HTMLButtonElement>('#vtk-clear');
  private readonly backgroundInput =
    requireElement<HTMLInputElement>('#vtk-background');
  private readonly viewport = requireElement<HTMLElement>('#vtk-viewport');
  private readonly canvas = requireElement<HTMLCanvasElement>('#vtk-canvas');
  private readonly datasetHost = requireElement<HTMLElement>('#vtk-dataset-list');
  private readonly viewportEmpty = requireElement<HTMLElement>('#vtk-viewport-empty');
  private readonly datasetCount = requireElement<HTMLElement>('#vtk-dataset-count');
  private readonly loading = requireElement<HTMLElement>('#vtk-loading');
  private readonly legend = requireElement<HTMLElement>('#vtk-legend');
  private readonly legendTitle = requireElement<HTMLElement>('#vtk-legend-title');
  private readonly legendMin = requireElement<HTMLElement>('#vtk-legend-min');
  private readonly legendMax = requireElement<HTMLElement>('#vtk-legend-max');
  private readonly status = requireElement<HTMLElement>('#vtk-status');
  private readonly confirm = requireElement<HTMLElement>('#vtk-confirm');
  private readonly confirmMessage = requireElement<HTMLElement>('#vtk-confirm-message');
  private readonly confirmCancel =
    requireElement<HTMLButtonElement>('#vtk-confirm-cancel');
  private readonly confirmOk = requireElement<HTMLButtonElement>('#vtk-confirm-ok');
  private readonly menu = new ContextMenu();

  private vtk: VtkNamespace | null = null;
  private renderWindow: VtkObject | null = null;
  private renderer: VtkObject | null = null;
  private interactor: VtkObject | null = null;
  private readyPromise: Promise<VtkNamespace> | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private resizeHandle: number | null = null;
  private lastWidth = 0;
  private lastHeight = 0;
  private appendQueue: Promise<void> = Promise.resolve();
  private datasets: VtkDatasetEntry[] = [];
  private nextDatasetId = 1;
  private nextColor = 0;
  private selectedDatasetId: string | null = null;
  private projection: ProjectionMode = 'parallel';
  private displayMode: DisplayMode = 'surface';
  private returnFocus: HTMLElement | null = null;
  private confirmAction: (() => void) | null = null;
  private statusTimer: number | null = null;
  private background = readStoredBackground();
  private lut: VtkObject | null = null;
  private cameraState: CameraStateSnapshot | null = null;
  private cameraFrame: number | null = null;
  private drag: DragState | null = null;

  constructor() {
    this.closeButton.addEventListener('click', () => this.close());
    this.fitButton.addEventListener('click', () => {
      void this.fitScene();
    });
    this.clearButton.addEventListener('click', () => {
      void this.clearScene();
    });
    this.backgroundInput.value = this.background;
    this.backgroundInput.addEventListener('input', this.onBackgroundInput);
    this.backgroundInput.addEventListener('change', this.onBackgroundChange);
    this.canvas.addEventListener('pointerdown', this.onCanvasPointerDown);
    this.canvas.addEventListener('pointermove', this.onCanvasPointerMove);
    this.canvas.addEventListener('pointerup', this.onCanvasPointerUp);
    this.canvas.addEventListener('pointercancel', this.onCanvasPointerUp);
    this.canvas.addEventListener('wheel', this.onCanvasWheel, { passive: false });
    this.canvas.addEventListener('contextmenu', (event) => event.preventDefault());
    this.modal.addEventListener('click', this.onToolbarClick);
    this.datasetHost.addEventListener('click', this.onDatasetClick);
    this.datasetHost.addEventListener('contextmenu', this.onDatasetContextMenu);
    // Only repaint selection here: rebuilding the list on pointerdown would
    // detach the show/hide/delete buttons before their click fires.
    this.datasetHost.addEventListener('pointerdown', (event) => {
      const row = (event.target as HTMLElement).closest<HTMLElement>(
        '[data-vtk-dataset-id]',
      );
      if (!row) return;
      this.selectedDatasetId = row.dataset.vtkDatasetId ?? null;
      this.updateDatasetSelection();
    });

    this.confirmCancel.addEventListener('click', () => this.hideConfirm());
    this.confirmOk.addEventListener('click', () => {
      const action = this.confirmAction;
      this.hideConfirm();
      action?.();
    });

    document.addEventListener('keydown', this.onKeyDown, true);
  }

  get isOpen(): boolean {
    return this.modal.classList.contains('is-open');
  }

  get boundaryViewerId(): string {
    return this.viewerId;
  }

  open(items: ViewableResult[]): void {
    this.show();
    this.appendQueue = this.appendQueue
      .then(() => this.appendItems(items))
      .catch((error: unknown) => {
        this.reportError(error);
      });
  }

  close(): void {
    this.drag = null;
    this.canvas.classList.remove('is-navigating');
    this.modal.classList.remove('is-open');
    this.menu.close();
    this.hideConfirm();
    this.clearStatus();
    const focus = this.returnFocus;
    this.returnFocus = null;
    if (focus?.isConnected) focus.focus();
  }

  refreshLanguage(): void {
    this.renderDatasetList();
    this.clearStatus();
  }

  getDatasets(): Array<{
    id: string;
    name: string;
    domainType: string;
    visible: boolean;
    sourceId: string;
    arrays: Array<{ name: string; components: number }>;
    coloring: {
      name: string;
      component: number;
      range: [number, number] | null;
    } | null;
  }> {
    return this.datasets.map((entry) => {
      const coloring = entry.coloring
        ? {
            name: entry.arrays[entry.coloring.arrayIndex]?.name ?? '',
            component: entry.coloring.component,
            range: entry.coloringRange ? ([...entry.coloringRange] as [number, number]) : null,
          }
        : null;
      return {
        id: entry.id,
        name: entry.name,
        domainType: entry.domainType,
        visible: entry.visible,
        sourceId: entry.sourceId,
        arrays: entry.arrays.map((array) => ({
          name: array.name,
          components: array.components,
        })),
        coloring,
      };
    });
  }

  /** Current viewer background as a `#rrggbb` string. */
  getBackground(): string {
    return this.background;
  }

  /** Latest camera pose in viewer space, or null before the runtime exists. */
  getCameraState(): CameraStateSnapshot | null {
    if (!this.cameraState) return null;
    return {
      position: [...this.cameraState.position] as Vec3,
      focal: [...this.cameraState.focal] as Vec3,
      up: [...this.cameraState.up] as Vec3,
      parallelScale: this.cameraState.parallelScale,
      viewAngle: this.cameraState.viewAngle,
    };
  }

  getProjection(): ProjectionMode {
    return this.projection;
  }

  getDisplayMode(): DisplayMode {
    return this.displayMode;
  }

  getSelectedDatasetId(): string | null {
    return this.selectedDatasetId;
  }

  isRuntimeReady(): boolean {
    return this.vtk !== null;
  }

  /**
   * Live VTK interactor proxy. Kept referenced explicitly so the wasm object
   * stays alive for the lifetime of the app; returned for test introspection.
   */
  getInteractor(): VtkObject | null {
    return this.interactor;
  }

  // ---------- modal lifecycle ----------

  private show(): void {
    if (!this.isOpen) {
      this.returnFocus =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
    }
    // Restore the floating window's position/size before it becomes visible.
    this.floating.attach();
    this.modal.classList.add('is-open');
    this.hideConfirm();
    this.renderDatasetList();
    this.updateEmptyState();
    this.updateToolbarState();
    this.queueResize();
    window.requestAnimationFrame(() => this.closeButton.focus());
  }

  private onKeyDown = (event: KeyboardEvent): void => {
    if (!this.isOpen) return;
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    if (!this.confirm.hidden) {
      this.hideConfirm();
      return;
    }
    if (this.menu.isOpen) {
      this.menu.close(true);
      return;
    }
    this.close();
  };

  // ---------- dataset import ----------

  private async appendItems(items: readonly ViewableResult[]): Promise<void> {
    if (!this.isOpen || items.length === 0) return;
    // The overlay is only meaningful while the wasm runtime is still loading;
    // later appends are fast enough that flashing it would just be noise.
    if (!this.vtk) this.setLoading(true);
    this.clearStatus();
    const startedEmpty = this.datasets.length === 0;
    let imported = 0;
    let failed = 0;
    try {
      const vtk = await this.ensureReady();
      for (const item of items) {
        if (!this.isOpen) return;
        try {
          await this.appendItem(vtk, item);
          imported += 1;
        } catch (error) {
          failed += 1;
          this.reportItemError(item, error);
        }
      }
      if (imported > 0) {
        // The first batch opens on the CAD isometric view; later appends re-fit
        // so newly added datasets are guaranteed to be in frame.
        if (startedEmpty) await this.setStandardView('iso');
        else await this.fitScene();
        if (failed === 0) {
          this.setStatus(t('vtk.imported', { count: imported }), 'info');
        }
      }
    } catch (error) {
      this.reportError(error);
    } finally {
      this.setLoading(false);
      this.updateEmptyState();
    }
  }

  private async appendItem(vtk: VtkNamespace, item: ViewableResult): Promise<void> {
    if (!this.renderer) throw new Error('Data renderer is not ready');
    const domainObj = item.value.domain_obj;
    if (!isRecord(domainObj) || typeof domainObj.data !== 'string') {
      throw new VtkDataError(
        'malformed',
        'domain_obj must contain a string "data" field',
      );
    }
    const data = domainObj.data.trim();
    if (!data) throw new VtkDataError('empty', 'domain_obj.data is empty');

    const geometry = parseVtkDataset(item.domainType, data);
    const color = DATASET_COLORS[this.nextColor % DATASET_COLORS.length];
    this.nextColor += 1;

    const polyData = await this.buildPolyData(vtk, geometry);
    const mapper = asObject(vtk.vtkPolyDataMapper());
    await this.invoke(mapper, 'setInputData', polyData);
    const actor = asObject(vtk.vtkActor());
    await this.invoke(actor, 'setMapper', mapper);
    const property = asObject(await this.invoke(actor, 'getProperty'));
    await this.invoke(property, 'setColor', color[0], color[1], color[2]);
    await this.invoke(property, 'setAmbient', 0.18);
    await this.invoke(property, 'setDiffuse', 0.88);
    await this.applyPropertyMode(property);
    await this.invoke(actor, 'setVisibility', 1);
    await this.invoke(this.renderer, 'addActor', actor);

    this.datasets.push({
      id: `vtk-dataset-${this.nextDatasetId}`,
      name: item.name,
      domainType: item.domainType,
      sourceId: item.id,
      visible: true,
      actor,
      property,
      mapper,
      data: polyData,
      bounds: geometry.bounds,
      color,
      arrays: geometry.pointArrays,
      coloring: null,
      coloringRange: null,
    });
    this.nextDatasetId += 1;
    this.renderDatasetList();
    this.updateEmptyState();
    await this.render();
  }

  private async buildPolyData(
    vtk: VtkNamespace,
    geometry: VtkPolyGeometry,
  ): Promise<VtkObject> {
    const points = asObject(vtk.vtkPoints());
    const pointOps: Array<Promise<unknown>> = [];
    for (let index = 0; index < geometry.points.length; index += 3) {
      pointOps.push(
        this.invoke(
          points,
          'insertNextPoint',
          geometry.points[index],
          geometry.points[index + 1],
          geometry.points[index + 2],
        ) as Promise<unknown>,
      );
    }
    await Promise.all(pointOps);

    const polyData = asObject(vtk.vtkPolyData());
    await this.invoke(polyData, 'setPoints', points);
    await this.setCellSection(vtk, polyData, 'setVerts', geometry.verts);
    await this.setCellSection(vtk, polyData, 'setLines', geometry.lines);
    await this.setCellSection(vtk, polyData, 'setPolys', geometry.polys);
    await this.setCellSection(vtk, polyData, 'setStrips', geometry.strips);
    return polyData;
  }

  private async setCellSection(
    vtk: VtkNamespace,
    polyData: VtkObject,
    setter: string,
    cells: readonly number[][],
  ): Promise<void> {
    if (cells.length === 0) return;
    const cellArray = asObject(vtk.vtkCellArray());
    const ops: Array<Promise<unknown>> = [];
    for (const cell of cells) {
      ops.push(this.invoke(cellArray, 'insertNextCell', cell.length) as Promise<unknown>);
      for (const id of cell) {
        ops.push(this.invoke(cellArray, 'insertCellPoint', id) as Promise<unknown>);
      }
    }
    await Promise.all(ops);
    await this.invoke(polyData, setter, cellArray);
  }

  // ---------- VTK runtime ----------

  private async ensureReady(): Promise<VtkNamespace> {
    if (this.vtk) return this.vtk;
    if (!this.readyPromise) {
      this.readyPromise = this.createRuntime().catch((error: unknown) => {
        this.readyPromise = null;
        throw error;
      });
    }
    return this.readyPromise;
  }

  private async createRuntime(): Promise<VtkNamespace> {
    const module = await import('@kitware/vtk-wasm/vtk');
    const base = import.meta.env.BASE_URL.endsWith('/')
      ? import.meta.env.BASE_URL
      : `${import.meta.env.BASE_URL}/`;
    const vtk = (await module.createNamespace(
      `${base}vtk/vtk-wasm32-emscripten.tar.gz`,
      {
        print: () => undefined,
        printErr: (text: string) => {
          if (import.meta.env.DEV && text.trim()) console.debug(`[vtk] ${text.trim()}`);
        },
      },
    )) as VtkNamespace;

    this.canvas.width = Math.max(1, Math.round(this.canvas.clientWidth));
    this.canvas.height = Math.max(1, Math.round(this.canvas.clientHeight));

    const renderWindow = asObject(
      vtk.vtkRenderWindow({ canvasSelector: '#vtk-canvas' }),
    );
    const background = hexToRgb(this.background) ?? [0.045, 0.055, 0.075];
    const renderer = asObject(
      vtk.vtkRenderer({ background, backgroundAlpha: 1 }),
    );
    await this.invoke(renderWindow, 'addRenderer', renderer);
    const interactor = asObject(
      vtk.vtkRenderWindowInteractor({ canvasSelector: '#vtk-canvas' }),
    );
    await this.invoke(interactor, 'setRenderWindow', renderWindow);
    try {
      // CAD-like navigation is implemented on the canvas (see onCanvasPointer*),
      // so the built-in trackball style must not also process mouse drags.
      const style = asObject(vtk.vtkInteractorStyleTrackballCamera());
      await this.invoke(style, 'setEnabled', 0);
      await this.invoke(interactor, 'setInteractorStyle', style);
    } catch {
      // The default style is still usable if this build omits the class.
    }
    await this.invoke(
      renderWindow,
      'setSize',
      Math.max(1, Math.round(this.canvas.clientWidth)),
      Math.max(1, Math.round(this.canvas.clientHeight)),
    );
    await this.invoke(interactor, 'initialize');

    this.vtk = vtk;
    this.renderWindow = renderWindow;
    this.renderer = renderer;
    this.interactor = interactor;
    this.lastWidth = Math.max(1, Math.round(this.canvas.clientWidth));
    this.lastHeight = Math.max(1, Math.round(this.canvas.clientHeight));
    await this.applyProjection(false);
    await this.render();

    this.resizeObserver?.disconnect();
    this.resizeObserver = new ResizeObserver(() => this.queueResize());
    this.resizeObserver.observe(this.viewport);
    return vtk;
  }

  private queueResize(): void {
    if (this.resizeHandle !== null) return;
    this.resizeHandle = window.requestAnimationFrame(() => {
      this.resizeHandle = null;
      void this.resize();
    });
  }

  private async resize(): Promise<void> {
    if (!this.isOpen || !this.renderWindow) return;
    const rect = this.viewport.getBoundingClientRect();
    const width = Math.max(1, Math.round(rect.width));
    const height = Math.max(1, Math.round(rect.height));
    if (width === this.lastWidth && height === this.lastHeight) return;
    this.lastWidth = width;
    this.lastHeight = height;
    await this.invoke(this.renderWindow, 'setSize', width, height);
    await this.render();
  }

  private async render(): Promise<void> {
    if (!this.renderWindow) return;
    await this.invoke(this.renderWindow, 'render');
  }

  private async invoke(
    target: VtkObject,
    method: string,
    ...args: unknown[]
  ): Promise<unknown> {
    const fn = target[method];
    if (typeof fn !== 'function') {
      throw new Error(`Data object has no ${method}()`);
    }
    return await (fn as (...params: unknown[]) => unknown).apply(target, args);
  }

  // ---------- CAD-like navigation ----------

  /** Read the live VTK camera into the local animation cache. */
  private async syncCamera(): Promise<void> {
    if (!this.renderer) return;
    const camera = asObject(await this.invoke(this.renderer, 'getActiveCamera'));
    const position = toVec3(await this.invoke(camera, 'getPosition'));
    const focal = toVec3(await this.invoke(camera, 'getFocalPoint'));
    const up = toVec3(await this.invoke(camera, 'getViewUp'));
    if (!position || !focal || !up) return;
    const parallelScale = Number(await this.invoke(camera, 'getParallelScale'));
    const viewAngle = Number(await this.invoke(camera, 'getViewAngle'));
    this.cameraState = {
      position,
      focal,
      up: normalizeVec(up),
      parallelScale: Number.isFinite(parallelScale) && parallelScale > 0 ? parallelScale : 1,
      viewAngle: Number.isFinite(viewAngle) && viewAngle > 0 ? viewAngle : 30,
    };
  }

  private scheduleCameraApply(): void {
    if (this.cameraFrame !== null) return;
    this.cameraFrame = window.requestAnimationFrame(() => {
      this.cameraFrame = null;
      void this.applyCameraState();
    });
  }

  private async applyCameraState(): Promise<void> {
    const state = this.cameraState;
    if (!state || !this.renderer) return;
    const camera = asObject(await this.invoke(this.renderer, 'getActiveCamera'));
    await this.invoke(camera, 'setPosition', state.position[0], state.position[1], state.position[2]);
    await this.invoke(camera, 'setFocalPoint', state.focal[0], state.focal[1], state.focal[2]);
    await this.invoke(camera, 'setViewUp', state.up[0], state.up[1], state.up[2]);
    if (this.projection === 'parallel') {
      await this.invoke(camera, 'setParallelScale', state.parallelScale);
    }
    await this.invoke(this.renderer, 'resetCameraClippingRange');
    await this.render();
  }

  private cameraAxes(): { forward: Vec3; right: Vec3; up: Vec3 } | null {
    const state = this.cameraState;
    if (!state) return null;
    const forward = normalizeVec(subVec(state.focal, state.position));
    if (lengthVec(forward) === 0) return null;
    let up = normalizeVec(state.up);
    if (lengthVec(crossVec(forward, up)) < 1e-8) {
      // Degenerate up: pick any perpendicular direction instead of failing.
      up = Math.abs(forward[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    }
    const right = normalizeVec(crossVec(forward, up));
    up = normalizeVec(crossVec(right, forward));
    return { forward, right, up };
  }

  private orbit(deltaX: number, deltaY: number): void {
    const state = this.cameraState;
    const axes = this.cameraAxes();
    if (!state || !axes || (deltaX === 0 && deltaY === 0)) return;

    let offset = subVec(state.position, state.focal);
    if (lengthVec(offset) < 1e-9) return;
    let up = axes.up;

    // Pitch first, then yaw around the pitched-up axis: every pixel maps
    // consistently, matching the main CAD viewport's trackball (CadControls).
    const pitch = -deltaY * 0.006;
    if (pitch !== 0) {
      offset = rotateVec(offset, axes.right, pitch);
      up = rotateVec(up, axes.right, pitch);
    }
    const yaw = -deltaX * 0.006;
    if (yaw !== 0) {
      offset = rotateVec(offset, normalizeVec(up), yaw);
    }

    // Re-orthonormalise up against the new view direction to avoid drift.
    const forward = normalizeVec(scaleVec(offset, -1));
    up = normalizeVec(subVec(up, scaleVec(forward, dotVec(up, forward))));
    if (lengthVec(up) < 1e-8) up = axes.up;

    state.position = addVec(state.focal, offset);
    state.up = up;
  }

  private pan(deltaX: number, deltaY: number): void {
    const state = this.cameraState;
    const axes = this.cameraAxes();
    if (!state || !axes) return;
    const rect = this.viewport.getBoundingClientRect();
    if (rect.height <= 0) return;

    let worldPerPixel: number;
    if (this.projection === 'parallel') {
      worldPerPixel = (2 * state.parallelScale) / rect.height;
    } else {
      const distance = lengthVec(subVec(state.focal, state.position));
      const viewAngle = (state.viewAngle * Math.PI) / 180;
      worldPerPixel = (2 * distance * Math.tan(viewAngle / 2)) / rect.height;
    }
    const move = addVec(
      scaleVec(axes.right, -deltaX * worldPerPixel),
      scaleVec(axes.up, deltaY * worldPerPixel),
    );
    state.position = addVec(state.position, move);
    state.focal = addVec(state.focal, move);
  }

  /** World point under the cursor on the plane through the focal point. */
  private worldUnderPointer(clientX: number, clientY: number): Vec3 | null {
    const state = this.cameraState;
    const axes = this.cameraAxes();
    if (!state || !axes) return null;
    const rect = this.viewport.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;

    const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ndcY = -((clientY - rect.top) / rect.height) * 2 + 1;
    const aspect = rect.width / rect.height;
    let halfHeight: number;
    if (this.projection === 'parallel') {
      halfHeight = state.parallelScale;
    } else {
      const distance = lengthVec(subVec(state.focal, state.position));
      const viewAngle = (state.viewAngle * Math.PI) / 180;
      halfHeight = distance * Math.tan(viewAngle / 2);
    }
    const halfWidth = halfHeight * aspect;
    return addVec(
      state.focal,
      addVec(scaleVec(axes.right, ndcX * halfWidth), scaleVec(axes.up, ndcY * halfHeight)),
    );
  }

  private zoomAt(deltaY: number, clientX: number, clientY: number): void {
    const state = this.cameraState;
    if (!state || deltaY === 0) return;
    const before = this.worldUnderPointer(clientX, clientY);
    // `factor` is the zoom-in multiplier, mirroring CadControls.zoomAt(): a
    // negative wheel delta (wheel up) magnifies the view.
    const factor = Math.exp(-deltaY * 0.0015);

    if (this.projection === 'parallel') {
      const next = Math.min(1e9, Math.max(1e-6, state.parallelScale / factor));
      if (next === state.parallelScale) return;
      state.parallelScale = next;
    } else {
      const offset = subVec(state.position, state.focal);
      const distance = Math.min(1e9, Math.max(1e-6, lengthVec(offset) / factor));
      state.position = addVec(state.focal, scaleVec(normalizeVec(offset), distance));
    }

    const after = this.worldUnderPointer(clientX, clientY);
    if (before && after) {
      const shift = subVec(before, after);
      state.position = addVec(state.position, shift);
      state.focal = addVec(state.focal, shift);
    }
  }

  private onCanvasPointerDown = (event: PointerEvent): void => {
    if (!this.isOpen || !this.vtk || !this.cameraState) return;
    if (event.button > 2) return;
    let mode: 'orbit' | 'pan';
    if (event.button === 0) mode = 'orbit';
    else if (event.button === 1) mode = event.shiftKey ? 'pan' : 'orbit';
    else mode = event.shiftKey ? 'orbit' : 'pan';

    this.drag = {
      pointerId: event.pointerId,
      mode,
      lastX: event.clientX,
      lastY: event.clientY,
    };
    this.canvas.setPointerCapture(event.pointerId);
    this.canvas.classList.add('is-navigating');
    this.canvas.focus({ preventScroll: true });
    event.preventDefault();
  };

  private onCanvasPointerMove = (event: PointerEvent): void => {
    const drag = this.drag;
    if (!drag || event.pointerId !== drag.pointerId) return;
    const deltaX = event.clientX - drag.lastX;
    const deltaY = event.clientY - drag.lastY;
    drag.lastX = event.clientX;
    drag.lastY = event.clientY;
    if (deltaX === 0 && deltaY === 0) return;
    if (drag.mode === 'pan') this.pan(deltaX, deltaY);
    else this.orbit(deltaX, deltaY);
    this.scheduleCameraApply();
    event.preventDefault();
  };

  private onCanvasPointerUp = (event: PointerEvent): void => {
    const drag = this.drag;
    if (!drag || event.pointerId !== drag.pointerId) return;
    this.drag = null;
    this.canvas.classList.remove('is-navigating');
    if (this.canvas.hasPointerCapture(event.pointerId)) {
      this.canvas.releasePointerCapture(event.pointerId);
    }
  };

  private onCanvasWheel = (event: WheelEvent): void => {
    if (!this.isOpen || !this.cameraState) return;
    event.preventDefault();
    if (event.deltaY === 0) return;
    this.zoomAt(event.deltaY, event.clientX, event.clientY);
    this.scheduleCameraApply();
  };

  // ---------- background ----------

  private onBackgroundInput = (event: Event): void => {
    const value = (event.target as HTMLInputElement).value;
    if (!/^#[0-9a-f]{6}$/i.test(value)) return;
    this.background = value.toLowerCase();
    void this.applyBackground();
  };

  private onBackgroundChange = (): void => {
    try {
      localStorage.setItem(VTK_BACKGROUND_STORAGE_KEY, this.background);
    } catch {
      // Storage may be unavailable in private contexts.
    }
  };

  private async applyBackground(): Promise<void> {
    if (!this.renderer) return;
    const color = hexToRgb(this.background);
    if (!color) return;
    await this.invoke(this.renderer, 'setBackground', color[0], color[1], color[2]);
    await this.render();
  }

  private async clearScene(): Promise<void> {
    const count = this.datasets.length;
    if (count === 0) return;
    this.hideConfirm();
    await this.deleteAll();
    this.setStatus(t('vtk.cleared', { count }), 'info');
  }

  // ---------- toolbar ----------

  private onToolbarClick = (event: MouseEvent): void => {
    const target = event.target as HTMLElement;
    const projection = target.closest<HTMLElement>('[data-vtk-projection]');
    if (projection) {
      const mode = projection.dataset.vtkProjection as ProjectionMode | undefined;
      if (mode === 'parallel' || mode === 'perspective') void this.setProjection(mode);
      return;
    }
    const display = target.closest<HTMLElement>('[data-vtk-display]');
    if (display) {
      const mode = display.dataset.vtkDisplay as DisplayMode | undefined;
      if (
        mode === 'surface' ||
        mode === 'surface-edges' ||
        mode === 'wireframe' ||
        mode === 'points'
      ) {
        void this.setDisplayMode(mode);
      }
      return;
    }
    const view = target.closest<HTMLElement>('[data-vtk-view]');
    if (view) {
      const name = view.dataset.vtkView as StandardView | undefined;
      if (name && name in VIEW_OFFSETS) void this.setStandardView(name);
    }
  };

  private updateToolbarState(): void {
    for (const button of this.modal.querySelectorAll<HTMLElement>(
      '[data-vtk-projection]',
    )) {
      const active = button.dataset.vtkProjection === this.projection;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', String(active));
    }
    for (const button of this.modal.querySelectorAll<HTMLElement>(
      '[data-vtk-display]',
    )) {
      const active = button.dataset.vtkDisplay === this.displayMode;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', String(active));
    }
  }

  private async setProjection(mode: ProjectionMode): Promise<void> {
    this.projection = mode;
    this.updateToolbarState();
    if (!this.renderer) return;
    await this.applyProjection(true);
  }

  private async applyProjection(render: boolean): Promise<void> {
    if (!this.renderer || !this.renderWindow) return;
    const camera = asObject(await this.invoke(this.renderer, 'getActiveCamera'));
    await this.invoke(camera, 'setParallelProjection', this.projection === 'parallel' ? 1 : 0);
    await this.invoke(this.renderer, 'resetCamera');
    await this.invoke(this.renderer, 'resetCameraClippingRange');
    await this.syncCamera();
    if (render) await this.render();
  }

  private async setDisplayMode(mode: DisplayMode): Promise<void> {
    this.displayMode = mode;
    this.updateToolbarState();
    for (const entry of this.datasets) {
      await this.applyPropertyMode(entry.property);
    }
    await this.render();
  }

  private async applyPropertyMode(property: VtkObject): Promise<void> {
    switch (this.displayMode) {
      case 'surface':
        await this.invoke(property, 'setRepresentationToSurface');
        await this.invoke(property, 'setEdgeVisibility', 0);
        break;
      case 'surface-edges':
        await this.invoke(property, 'setRepresentationToSurface');
        await this.invoke(property, 'setEdgeVisibility', 1);
        break;
      case 'wireframe':
        await this.invoke(property, 'setRepresentationToWireframe');
        await this.invoke(property, 'setEdgeVisibility', 0);
        break;
      case 'points':
        await this.invoke(property, 'setRepresentationToPoints');
        await this.invoke(property, 'setPointSize', 5);
        await this.invoke(property, 'setEdgeVisibility', 0);
        break;
    }
  }

  private async fitScene(): Promise<void> {
    if (!this.renderer || !this.renderWindow) return;
    await this.invoke(this.renderer, 'resetCamera');
    await this.invoke(this.renderer, 'resetCameraClippingRange');
    await this.syncCamera();
    await this.render();
  }

  private async setStandardView(view: StandardView): Promise<void> {
    if (!this.renderer || !this.renderWindow) return;
    const bounds = this.visibleBounds();
    if (!bounds) return;
    const [minX, minY, minZ, maxX, maxY, maxZ] = bounds;
    const centerX = (minX + maxX) / 2;
    const centerY = (minY + maxY) / 2;
    const centerZ = (minZ + maxZ) / 2;
    const dx = maxX - minX;
    const dy = maxY - minY;
    const dz = maxZ - minZ;
    const radius = Math.max(Math.hypot(dx, dy, dz) / 2, 1e-6);
    const offset = VIEW_OFFSETS[view];
    const length = Math.hypot(offset[0], offset[1], offset[2]) || 1;
    const distance = radius * 3;
    const up = VIEW_UPS[view];

    const camera = asObject(await this.invoke(this.renderer, 'getActiveCamera'));
    await this.invoke(
      camera,
      'setPosition',
      centerX + (offset[0] / length) * distance,
      centerY + (offset[1] / length) * distance,
      centerZ + (offset[2] / length) * distance,
    );
    await this.invoke(camera, 'setFocalPoint', centerX, centerY, centerZ);
    await this.invoke(camera, 'setViewUp', up[0], up[1], up[2]);
    await this.invoke(
      camera,
      'setParallelProjection',
      this.projection === 'parallel' ? 1 : 0,
    );
    await this.invoke(this.renderer, 'resetCamera');
    await this.invoke(this.renderer, 'resetCameraClippingRange');
    await this.syncCamera();
    await this.render();
  }

  private visibleBounds(): VtkPolyGeometry['bounds'] | null {
    const visible = this.datasets.filter((entry) => entry.visible);
    const entries = visible.length > 0 ? visible : this.datasets;
    if (entries.length === 0) return null;
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;
    for (const entry of entries) {
      const [a, b, c, d, e, f] = entry.bounds;
      minX = Math.min(minX, a);
      minY = Math.min(minY, b);
      minZ = Math.min(minZ, c);
      maxX = Math.max(maxX, d);
      maxY = Math.max(maxY, e);
      maxZ = Math.max(maxZ, f);
    }
    if (!Number.isFinite(minX)) return null;
    return [minX, minY, minZ, maxX, maxY, maxZ];
  }

  // ---------- dataset list ----------

  private onDatasetClick = (event: MouseEvent): void => {
    const target = event.target as HTMLElement;
    const action = target.closest<HTMLElement>('[data-vtk-action]');
    const row = target.closest<HTMLElement>('[data-vtk-dataset-id]');
    const id = row?.dataset.vtkDatasetId;
    if (!action || !id) return;
    if (action.dataset.vtkAction === 'visibility') {
      void this.toggleDataset(id);
    } else if (action.dataset.vtkAction === 'delete') {
      void this.deleteDataset(id);
    }
  };

  private onDatasetContextMenu = (event: MouseEvent): void => {
    if (!this.isOpen) return;
    const target = event.target as HTMLElement;
    const row = target.closest<HTMLElement>('[data-vtk-dataset-id]');
    const id = row?.dataset.vtkDatasetId ?? null;
    if (id) {
      this.selectedDatasetId = id;
      this.renderDatasetList();
    }
    event.preventDefault();
    event.stopPropagation();
    const dataset = id ? this.datasets.find((entry) => entry.id === id) : undefined;
    const items: ContextMenuItem[] = [];
    if (dataset) {
      items.push({
        id: 'vtk-color-header',
        label: t('vtk.colorBy'),
        disabled: true,
        action: () => undefined,
      });
      items.push({
        id: 'vtk-color-none',
        label: t('vtk.colorNone'),
        badge: dataset.coloring ? undefined : '✓',
        action: () => {
          void this.applyColoring(dataset.id, null);
        },
      });
      if (dataset.arrays.length === 0) {
        items.push({
          id: 'vtk-color-empty',
          label: t('vtk.noArrays'),
          disabled: true,
          action: () => undefined,
        });
      } else {
        dataset.arrays.forEach((array, arrayIndex) => {
          const components = Math.max(1, array.components);
          for (let component = 0; component < components; component += 1) {
            const active =
              dataset.coloring?.arrayIndex === arrayIndex &&
              dataset.coloring.component === component;
            const label = this.arrayLabel(array, component);
            items.push({
              id: `vtk-color-${arrayIndex}-${component}`,
              label,
              badge: active ? '✓' : undefined,
              action: () => {
                void this.applyColoring(dataset.id, { arrayIndex, component });
              },
            });
          }
        });
      }
      items.push({
        id: 'vtk-delete-dataset',
        label: t('vtk.deleteDataset'),
        icon: 'trash',
        danger: true,
        separatorBefore: true,
        action: () => {
          void this.deleteDataset(dataset.id);
        },
      });
    }
    const empty = this.datasets.length === 0;
    items.push({
      id: 'vtk-hide-all',
      label: t('vtk.hideAll'),
      icon: 'eyeOff',
      disabled: empty,
      separatorBefore: true,
      action: () => {
        void this.setAllVisible(false);
      },
    });
    items.push({
      id: 'vtk-show-all',
      label: t('vtk.showAll'),
      icon: 'eye',
      disabled: empty,
      action: () => {
        void this.setAllVisible(true);
      },
    });
    items.push({
      id: 'vtk-delete-all',
      label: t('vtk.deleteAll'),
      icon: 'trash',
      danger: true,
      disabled: empty,
      separatorBefore: true,
      action: () => this.confirmDeleteAll(),
    });
    const anchor = id
      ? this.datasetHost.querySelector<HTMLElement>(
          `[data-vtk-dataset-id="${window.CSS.escape(id)}"]`,
        )
      : null;
    this.menu.open(event.clientX, event.clientY, items, { anchor });
  };

  private arrayLabel(array: VtkPointArray, component: number): string {
    if (array.components <= 1) return array.name;
    return `${array.name} · ${componentLabel(array.components, component)}`;
  }

  private async ensureLut(): Promise<VtkObject> {
    if (this.lut) return this.lut;
    if (!this.vtk) throw new Error('Data runtime is not ready');
    const lut = asObject(this.vtk.vtkLookupTable());
    await this.invoke(lut, 'setNumberOfTableValues', 64);
    await this.invoke(lut, 'setHueRange', 0.667, 0);
    await this.invoke(lut, 'build');
    this.lut = lut;
    return lut;
  }

  /**
   * Colour a dataset from one point-data scalar or vector component. `null`
   * restores the dataset's flat colour by disabling mapper scalar visibility.
   */
  private async applyColoring(
    id: string,
    selection: VtkColoring | null,
  ): Promise<void> {
    const entry = this.datasets.find((candidate) => candidate.id === id);
    if (!entry) return;

    if (!selection) {
      entry.coloring = null;
      entry.coloringRange = null;
      await this.invoke(entry.mapper, 'setScalarVisibility', 0);
      this.renderDatasetList();
      await this.render();
      return;
    }

    const array = entry.arrays[selection.arrayIndex];
    if (!array) return;
    const components = Math.max(1, array.components);
    if (selection.component < 0 || selection.component >= components) return;

    const values: number[] = [];
    let min = Infinity;
    let max = -Infinity;
    for (
      let index = selection.component;
      index < array.values.length;
      index += components
    ) {
      const raw = array.values[index];
      const value = Number.isFinite(raw) ? raw : 0;
      values.push(value);
      if (Number.isFinite(raw)) {
        min = Math.min(min, raw);
        max = Math.max(max, raw);
      }
    }
    if (values.length === 0 || !Number.isFinite(min) || !Number.isFinite(max)) {
      return;
    }
    if (min === max) {
      min -= 0.5;
      max += 0.5;
    }
    if (!this.vtk) return;

    // This VTK.wasm build ignores setValue/insertNextValue; `insertNextTuple1`
    // with a zeroed tuple count is the working way to fill a data array.
    const scalar = asObject(this.vtk.vtkFloatArray());
    await this.invoke(scalar, 'setName', this.arrayLabel(array, selection.component));
    await this.invoke(scalar, 'setNumberOfComponents', 1);
    await this.invoke(scalar, 'setNumberOfTuples', 0);
    await Promise.all(
      values.map(
        (value) => this.invoke(scalar, 'insertNextTuple1', value) as Promise<unknown>,
      ),
    );
    const pointData = asObject(await this.invoke(entry.data, 'getPointData'));
    await this.invoke(pointData, 'setScalars', scalar);
    const lut = await this.ensureLut();
    await this.invoke(entry.mapper, 'setLookupTable', lut);
    await this.invoke(entry.mapper, 'setScalarRange', min, max);
    await this.invoke(entry.mapper, 'setScalarVisibility', 1);

    entry.coloring = selection;
    entry.coloringRange = [min, max];
    this.setStatus(
      t('vtk.colored', { name: this.arrayLabel(array, selection.component) }),
      'info',
    );
    this.renderDatasetList();
    await this.render();
  }

  private updateLegend(): void {
    const colored = this.datasets.filter(
      (entry) => entry.coloring !== null && entry.coloringRange !== null,
    );
    if (colored.length === 0) {
      this.legend.hidden = true;
      return;
    }
    const selected =
      colored.find((entry) => entry.id === this.selectedDatasetId) ?? colored[0];
    const coloring = selected.coloring;
    const range = selected.coloringRange;
    const array = coloring ? selected.arrays[coloring.arrayIndex] : undefined;
    if (!coloring || !range || !array) {
      this.legend.hidden = true;
      return;
    }
    this.legendTitle.textContent = `${selected.name} · ${this.arrayLabel(
      array,
      coloring.component,
    )}`;
    this.legendMin.textContent = formatScalar(range[0]);
    this.legendMax.textContent = formatScalar(range[1]);
    this.legend.hidden = false;
  }

  private renderDatasetList(): void {
    if (this.datasets.length === 0) {
      this.datasetHost.innerHTML = `<div class="vtk-dataset-empty" data-i18n="vtk.noDatasets">${t('vtk.noDatasets')}</div>`;
    } else {
      this.datasetHost.innerHTML = this.datasets
        .map((entry) => {
          const active = entry.id === this.selectedDatasetId;
          const color = `rgb(${Math.round(entry.color[0] * 255)}, ${Math.round(
            entry.color[1] * 255,
          )}, ${Math.round(entry.color[2] * 255)})`;
          const coloredArray = entry.coloring
            ? entry.arrays[entry.coloring.arrayIndex]
            : undefined;
          const typeText = coloredArray
            ? `${entry.domainType} · ${coloredArray.name}`
            : entry.domainType;
          return `
            <div class="vtk-dataset-row${active ? ' is-active' : ''}${
              entry.visible ? '' : ' is-hidden'
            }" data-vtk-dataset-id="${escapeHtml(entry.id)}"
              data-visible="${entry.visible}" data-domain-type="${escapeHtml(entry.domainType)}"
              role="option" aria-selected="${active}">
              <button class="vtk-dataset-toggle" type="button" data-vtk-action="visibility"
                aria-pressed="${entry.visible}" title="${escapeHtml(
                  entry.visible ? t('vtk.hide') : t('vtk.show'),
                )}" aria-label="${escapeHtml(entry.visible ? t('vtk.hide') : t('vtk.show'))}">
                <span class="icon" data-icon="${entry.visible ? 'eye' : 'eyeOff'}"></span>
              </button>
              <span class="vtk-dataset-swatch" style="--vtk-color: ${color}"></span>
              <span class="vtk-dataset-main">
                <span class="vtk-dataset-name">${escapeHtml(entry.name)}</span>
                <span class="vtk-dataset-type">${escapeHtml(typeText)}</span>
              </span>
              <button class="vtk-dataset-delete" type="button" data-vtk-action="delete"
                title="${escapeHtml(t('vtk.deleteDataset'))}"
                aria-label="${escapeHtml(t('vtk.deleteDataset'))}">
                <span class="icon" data-icon="trash"></span>
              </button>
            </div>`;
        })
        .join('');
    }
    for (const glyph of this.datasetHost.querySelectorAll<HTMLElement>('[data-icon]')) {
      glyph.innerHTML = icon(glyph.dataset.icon ?? '');
    }
    this.datasetCount.textContent = String(this.datasets.length);
    this.updateEmptyState();
    this.updateLegend();
  }

  private updateDatasetSelection(): void {
    for (const row of this.datasetHost.querySelectorAll<HTMLElement>(
      '[data-vtk-dataset-id]',
    )) {
      const active = row.dataset.vtkDatasetId === this.selectedDatasetId;
      row.classList.toggle('is-active', active);
      row.setAttribute('aria-selected', String(active));
    }
    this.updateLegend();
  }

  private updateEmptyState(): void {
    const empty = this.datasets.length === 0;
    this.viewportEmpty.hidden = !empty;
    this.datasetCount.textContent = String(this.datasets.length);
  }

  private async toggleDataset(id: string): Promise<void> {
    const entry = this.datasets.find((candidate) => candidate.id === id);
    if (!entry) return;
    entry.visible = !entry.visible;
    await this.invoke(entry.actor, 'setVisibility', entry.visible ? 1 : 0);
    this.renderDatasetList();
    await this.render();
  }

  private async setAllVisible(visible: boolean): Promise<void> {
    if (this.datasets.length === 0) return;
    for (const entry of this.datasets) {
      entry.visible = visible;
      await this.invoke(entry.actor, 'setVisibility', visible ? 1 : 0);
    }
    this.renderDatasetList();
    await this.render();
  }

  private async deleteDataset(id: string): Promise<void> {
    const entry = this.datasets.find((candidate) => candidate.id === id);
    if (!entry) return;
    this.datasets = this.datasets.filter((candidate) => candidate.id !== id);
    if (this.selectedDatasetId === id) this.selectedDatasetId = null;
    if (this.renderer) {
      await this.invoke(this.renderer, 'removeActor', entry.actor);
    }
    this.disposeEntry(entry);
    this.renderDatasetList();
    await this.render();
  }

  private async deleteAll(): Promise<void> {
    const entries = this.datasets;
    this.datasets = [];
    this.selectedDatasetId = null;
    for (const entry of entries) {
      if (this.renderer) {
        await this.invoke(this.renderer, 'removeActor', entry.actor);
      }
      this.disposeEntry(entry);
    }
    this.renderDatasetList();
    await this.render();
  }

  private disposeEntry(entry: VtkDatasetEntry): void {
    for (const object of [entry.actor, entry.mapper, entry.data]) {
      try {
        const destroy = object.delete;
        if (typeof destroy === 'function') (destroy as () => unknown).call(object);
      } catch {
        // Objects may already be owned by the renderer teardown.
      }
    }
  }

  private confirmDeleteAll(): void {
    if (this.datasets.length === 0) return;
    this.confirmMessage.textContent = t('vtk.confirmDeleteAll', {
      count: this.datasets.length,
    });
    this.confirmAction = () => {
      void this.deleteAll();
    };
    this.confirm.hidden = false;
    this.confirmOk.focus();
  }

  private hideConfirm(): void {
    this.confirm.hidden = true;
    this.confirmAction = null;
  }

  // ---------- status ----------

  private setLoading(loading: boolean): void {
    this.loading.hidden = !loading;
  }

  private setStatus(message: string, kind: 'info' | 'error'): void {
    this.clearStatus();
    this.status.textContent = message;
    this.status.dataset.kind = kind;
    this.status.classList.toggle('is-error', kind === 'error');
    this.statusTimer = window.setTimeout(
      () => this.clearStatus(),
      kind === 'error' ? 9000 : 3500,
    );
  }

  private clearStatus(): void {
    if (this.statusTimer !== null) {
      window.clearTimeout(this.statusTimer);
      this.statusTimer = null;
    }
    this.status.textContent = '';
    this.status.classList.remove('is-error');
    delete this.status.dataset.kind;
  }

  private reportItemError(item: ViewableResult, error: unknown): void {
    const message =
      error instanceof VtkDataError
        ? t(errorKey(error), { message: error.message })
        : t('vtk.error.data', {
            message: error instanceof Error ? error.message : String(error),
          });
    this.setStatus(`${item.name}: ${message}`, 'error');
  }

  private reportError(error: unknown): void {
    const message =
      error instanceof VtkDataError
        ? t(errorKey(error), { message: error.message })
        : t('vtk.error.data', {
            message: error instanceof Error ? error.message : String(error),
          });
    this.setStatus(message, 'error');
    this.setLoading(false);
  }
}