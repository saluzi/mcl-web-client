/**
 * Interactive 2D sketch editor.
 *
 * The editor overlays the 3D viewport with a dedicated canvas that renders the
 * sketch in its plane coordinates: adaptive grid, axes, geometry, constraint
 * glyphs and driving dimensions. Geometry is stored as the exact
 * PlaneGCS primitives array from `src/cad/sketch.ts`, so what the editor solves
 * and saves is directly reusable by a `PlanegcsScript` PM operator.
 *
 * Interaction follows CAD conventions:
 * - left click selects / places points, left drag on empty space box-selects,
 * - middle drag (or Space + left drag) pans, the wheel zooms at the cursor,
 * - entities drag under temporary coincidence constraints solved by PlaneGCS,
 * - dimensions are driving constraints; double-click a value to edit it,
 * - Delete removes the selection, Ctrl+Z / Ctrl+Y are sketch-local history.
 */
import {
  angleInArc,
  arcSpan,
  circleCircleIntersections,
  ellipseFrame,
  ellipseParameterAt,
  ellipsePointAt,
  ellipsePolyline,
  lineCircleIntersections,
  lineEllipseIntersections,
  lineLineIntersection,
  normalizeAngle as normalizeGeometryAngle,
  type EllipseFrame,
  type Point2,
} from '../cad/sketch-geometry';
import { ContextMenu, type ContextMenuItem } from './context-menu';
import { t } from './i18n';
import {
  isConstraintType,
  serializeSketchDocument,
  type SketchDocument,
  type SketchPlane,
  type SketchPrimitive,
} from '../cad/sketch';
import { solveSketch, prepareSketchSolver, type SketchSolveResult } from './sketch-solver';

export type SketchTool =
  | 'select'
  | 'point'
  | 'line'
  | 'polyline'
  | 'rectangle'
  | 'polygon'
  | 'circle'
  | 'circle3'
  | 'arc'
  | 'ellipse'
  | 'ellipseArc'
  | 'trim'
  | 'extend';

export type SketchConstraintAction =
  | 'coincident'
  | 'horizontal'
  | 'vertical'
  | 'parallel'
  | 'perpendicular'
  | 'tangent'
  | 'equal'
  | 'concentric'
  | 'pointOn'
  | 'fix';

export type SketchDimensionAction = 'distance' | 'radius' | 'angle';

export interface SketchEditorFinish {
  name: string;
  document: SketchDocument;
}

export interface SketchEditorOptions {
  layer: HTMLElement;
  canvas: HTMLCanvasElement;
  toolbar: HTMLElement;
  onFinish: (result: SketchEditorFinish) => Promise<void> | void;
  onCancel: () => void;
  /** Called after the editor is hidden, for either finish or cancel. */
  onClosed?: () => void;
  onLog?: (
    level: 'debug' | 'info' | 'warn' | 'error',
    message: string,
  ) => void;
}

export interface SketchProjectionLine {
  id: string;
  /** Plane-local x/y pairs. */
  points: Float32Array;
  bodyId?: string;
  /** Hidden contour line (drawn dashed/dimmed like a drawing view). */
  hidden?: boolean;
}

export interface SketchProjectionPoint {
  x: number;
  y: number;
  bodyId?: string;
}

/** Visible model geometry projected onto the sketch plane as a reference. */
export interface SketchProjection {
  lines: SketchProjectionLine[];
  points: SketchProjectionPoint[];
  truncated: boolean;
  /** Which projection engine produced the reference (`smlib` or mesh fallback). */
  source?: 'mesh' | 'smlib';
}

export interface SketchOpenOptions {
  document?: SketchDocument;
  plane: SketchPlane;
  name: string;
  mode: 'create' | 'edit';
  projection?: SketchProjection;
}

interface ViewState {
  /** CSS pixels per sketch unit. */
  scale: number;
  /** Screen position (CSS pixels) of the plane origin. */
  originX: number;
  originY: number;
}

interface PendingPoint {
  x: number;
  y: number;
  /** Raw pointer position, used by axis inference before grid snapping. */
  rawX: number;
  rawY: number;
  /** Existing point primitive reused by snapping. */
  pointId: string | null;
}

type SnapKind =
  | 'point'
  | 'midpoint'
  | 'quadrant'
  | 'intersection'
  | 'reference'
  | 'grid'
  | 'free';

interface SnapState {
  x: number;
  y: number;
  rawX: number;
  rawY: number;
  pointId: string | null;
  grid: boolean;
  snap: SnapKind;
}

type DragState =
  | {
      kind: 'pan';
      startX: number;
      startY: number;
      originX: number;
      originY: number;
    }
  | {
      kind: 'box';
      start: { x: number; y: number };
      current: { x: number; y: number };
      additive: boolean;
      moved: boolean;
    }
  | {
      kind: 'entities';
      start: { x: number; y: number };
      last: { x: number; y: number };
      points: Array<{ id: string; x: number; y: number }>;
      radius: { id: string; center: { x: number; y: number }; start: number } | null;
      moved: boolean;
      snapshot: SketchPrimitive[];
    }
  | {
      kind: 'label';
      constraintId: string;
      offset: { x: number; y: number };
      start: { x: number; y: number };
      moved: boolean;
      snapshot: SketchPrimitive[];
    };

interface PointRecord {
  id: string;
  x: number;
  y: number;
}

const TAU = Math.PI * 2;
const HIT_TOLERANCE = 8;
const POINT_TOLERANCE = 10;
const GRID_MIN_PX = 14;
const MIN_SCALE = 0.02;
const MAX_SCALE = 400;
const MAX_HISTORY = 120;

const geometryTypes = new Set([
  'point',
  'line',
  'circle',
  'arc',
  'ellipse',
  'arc_of_ellipse',
]);

const isGeometry = (primitive: SketchPrimitive): boolean =>
  geometryTypes.has(primitive.type) && !isConstraintType(primitive.type);

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const formatNumber = (value: number): string => {
  const rounded = Math.round(value * 1000) / 1000;
  return String(Object.is(rounded, -0) ? 0 : rounded);
};

const normaliseAngle = (angle: number): number => {
  let value = angle % TAU;
  if (value < 0) value += TAU;
  return value;
};

/** Distance from a point to a segment, in sketch units. */
function distanceToSegment(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lengthSq = dx * dx + dy * dy;
  if (lengthSq < 1e-12) return Math.hypot(px - ax, py - ay);
  let t = ((px - ax) * dx + (py - ay) * dy) / lengthSq;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
}

function formatAngle(radians: number): string {
  return `${formatNumber((radians * 180) / Math.PI)}°`;
}

function uniqueSorted(values: number[], tolerance = 1e-4): number[] {
  const sorted = [...values].sort((left, right) => left - right);
  // Two line-circle hits collapse into one near a tangency; keeping both would
  // split the line into a sliver instead of trimming it to the contact point.
  return sorted.filter(
    (value, index) => index === 0 || value - sorted[index - 1] > tolerance,
  );
}

function uniqueAngles(values: number[], tolerance = 1e-6): number[] {
  const result: number[] = [];
  for (const value of values) {
    const angle = normalizeGeometryAngle(value);
    if (
      !result.some((existing) => {
        const distance = Math.abs(normalizeGeometryAngle(existing - angle));
        return Math.min(distance, Math.PI * 2 - distance) < tolerance;
      })
    ) {
      result.push(angle);
    }
  }
  return result.sort((left, right) => left - right);
}

export class SketchEditor {
  private readonly ctx: CanvasRenderingContext2D;
  private readonly nameInput: HTMLInputElement;
  private readonly finishButton: HTMLButtonElement;
  private readonly cancelButton: HTMLButtonElement;
  private readonly deleteButton: HTMLButtonElement;
  private readonly copyButton: HTMLButtonElement;
  private readonly mirrorButton: HTMLButtonElement;
  private readonly arrayRectButton: HTMLButtonElement;
  private readonly arrayCircleButton: HTMLButtonElement;
  private readonly arrayPanel: HTMLElement;
  private readonly arrayTitle: HTMLElement;
  private readonly arrayCloseButton: HTMLButtonElement;
  private readonly arrayCancelButton: HTMLButtonElement;
  private readonly arrayApplyButton: HTMLButtonElement;
  private readonly arrayColsInput: HTMLInputElement;
  private readonly arrayRowsInput: HTMLInputElement;
  private readonly arrayDxInput: HTMLInputElement;
  private readonly arrayDyInput: HTMLInputElement;
  private readonly arrayCountInput: HTMLInputElement;
  private readonly arrayAngleInput: HTMLInputElement;
  private readonly arrayCxInput: HTMLInputElement;
  private readonly arrayCyInput: HTMLInputElement;
  private readonly filletButton: HTMLButtonElement;
  private readonly chamferButton: HTMLButtonElement;
  private readonly polygonSidesInput: HTMLInputElement;
  private readonly filletRadiusInput: HTMLInputElement;
  private readonly undoButton: HTMLButtonElement;
  private readonly redoButton: HTMLButtonElement;
  private readonly gridButton: HTMLButtonElement;
  private readonly referencesButton: HTMLButtonElement;
  private readonly projectButton: HTMLButtonElement;
  private readonly constructionButton: HTMLButtonElement;
  private readonly fitButton: HTMLButtonElement;
  private readonly constraintDropdown: HTMLElement;
  private readonly constraintTrigger: HTMLButtonElement;
  private readonly constraintMenu: HTMLElement;
  private readonly statusHost: HTMLElement;
  private readonly hintHost: HTMLElement;

  private options: SketchEditorOptions | null = null;
  private openState: SketchOpenOptions | null = null;
  private plane: SketchPlane = {
    type: 'XY',
    origin: [0, 0, 0],
    normal: [0, 0, 1],
    xAxis: [1, 0, 0],
    yAxis: [0, 1, 0],
  };
  private primitives: SketchPrimitive[] = [];
  private selection = new Set<string>();
  private constraintSelection = new Set<string>();
  /** One-shot Copy / Mirror command waiting for its placement click. */
  private editCommand:
    | {
        kind: 'copy' | 'mirror';
        geometry: Set<string>;
        constraints: Set<string>;
        base: Point2 | null;
      }
    | null = null;
  private arrayCommand: {
    mode: 'rect' | 'circle';
    scope: { geometry: Set<string>; constraints: Set<string> };
  } | null = null;
  private tool: SketchTool = 'select';
  private construction = false;
  private gridSnap = true;
  private references: SketchProjectionLine[] = [];
  private referenceSource: 'mesh' | 'smlib' = 'mesh';
  private referencePoints: SketchProjectionPoint[] = [];
  private referenceSelection = new Set<string>();
  private showReferences = true;
  private hoverReferenceId: string | null = null;
  private hoverPrimitiveId: string | null = null;
  private pending: PendingPoint[] = [];
  private polylineStartId: string | null = null;
  private readonly menu = new ContextMenu();
  private cursor: { x: number; y: number } | null = null;
  private snap: SnapState | null = null;
  private drag: DragState | null = null;
  private spaceDown = false;
  private view: ViewState = { scale: 4, originX: 400, originY: 300 };
  private undoStack: SketchPrimitive[][] = [];
  private redoStack: SketchPrimitive[][] = [];
  private counters = { p: 0, l: 0, o: 0, a: 0, e: 0, k: 0 };
  private solving = false;
  private queuedSolve: SketchPrimitive[] | null = null;
  private dof: number | null = null;
  private solverStatus: 'idle' | 'loading' | 'ok' | 'conflict' | 'failed' = 'idle';
  private statusMessage: string | null = null;
  private conflictingConstraints = new Set<string>();
  private redundantConstraints = new Set<string>();
  private partiallyRedundantConstraints = new Set<string>();
  private hoverConstraint: string | null = null;
  private editingValue: { constraintId: string; value: number } | null = null;
  private frame = 0;
  private resizeObserver: ResizeObserver | null = null;
  private theme: Record<string, string> = {};

  constructor(options: SketchEditorOptions) {
    this.options = options;
    const ctx = options.canvas.getContext('2d');
    if (!ctx) throw new Error('Sketch canvas 2D context is unavailable');
    this.ctx = ctx;
    this.nameInput = this.require<HTMLInputElement>('#sketch-name', options.toolbar);
    this.finishButton = this.require<HTMLButtonElement>('#sketch-finish', options.toolbar);
    this.cancelButton = this.require<HTMLButtonElement>('#sketch-cancel', options.toolbar);
    this.deleteButton = this.require<HTMLButtonElement>('#sketch-delete', options.toolbar);
    this.copyButton = this.require<HTMLButtonElement>('#sketch-copy', options.toolbar);
    this.mirrorButton = this.require<HTMLButtonElement>('#sketch-mirror', options.toolbar);
    this.arrayRectButton =
      this.require<HTMLButtonElement>('#sketch-array-rect', options.toolbar);
    this.arrayCircleButton =
      this.require<HTMLButtonElement>('#sketch-array-circle', options.toolbar);
    this.arrayPanel = this.require<HTMLElement>('#sketch-array-panel', options.layer);
    this.arrayTitle = this.require<HTMLElement>('#sketch-array-title', options.layer);
    this.arrayCloseButton =
      this.require<HTMLButtonElement>('#sketch-array-close', options.layer);
    this.arrayCancelButton =
      this.require<HTMLButtonElement>('#sketch-array-cancel', options.layer);
    this.arrayApplyButton =
      this.require<HTMLButtonElement>('#sketch-array-apply', options.layer);
    this.arrayColsInput =
      this.require<HTMLInputElement>('#sketch-array-cols', options.layer);
    this.arrayRowsInput =
      this.require<HTMLInputElement>('#sketch-array-rows', options.layer);
    this.arrayDxInput =
      this.require<HTMLInputElement>('#sketch-array-dx', options.layer);
    this.arrayDyInput =
      this.require<HTMLInputElement>('#sketch-array-dy', options.layer);
    this.arrayCountInput =
      this.require<HTMLInputElement>('#sketch-array-count', options.layer);
    this.arrayAngleInput =
      this.require<HTMLInputElement>('#sketch-array-angle', options.layer);
    this.arrayCxInput =
      this.require<HTMLInputElement>('#sketch-array-cx', options.layer);
    this.arrayCyInput =
      this.require<HTMLInputElement>('#sketch-array-cy', options.layer);
    this.filletButton = this.require<HTMLButtonElement>('#sketch-fillet', options.toolbar);
    this.chamferButton = this.require<HTMLButtonElement>('#sketch-chamfer', options.toolbar);
    this.polygonSidesInput = this.require<HTMLInputElement>('#sketch-polygon-sides', options.toolbar);
    this.filletRadiusInput = this.require<HTMLInputElement>('#sketch-fillet-radius', options.toolbar);
    this.undoButton = this.require<HTMLButtonElement>('#sketch-undo', options.toolbar);
    this.redoButton = this.require<HTMLButtonElement>('#sketch-redo', options.toolbar);
    this.gridButton = this.require<HTMLButtonElement>('#sketch-grid', options.toolbar);
    this.referencesButton =
      this.require<HTMLButtonElement>('#sketch-references', options.toolbar);
    this.projectButton =
      this.require<HTMLButtonElement>('#sketch-project', options.toolbar);
    this.constructionButton =
      this.require<HTMLButtonElement>('#sketch-construction', options.toolbar);
    this.fitButton = this.require<HTMLButtonElement>('#sketch-fit', options.toolbar);
    this.constraintDropdown =
      this.require<HTMLElement>('#sketch-constraint-dropdown', options.toolbar);
    this.constraintTrigger =
      this.require<HTMLButtonElement>('#btn-sketch-constraint', options.toolbar);
    this.constraintMenu =
      this.require<HTMLElement>('#sketch-constraint-menu', options.toolbar);
    this.statusHost = this.require<HTMLElement>('#sketch-status', document);
    this.hintHost = this.require<HTMLElement>('#sketch-hint', document);

    this.bindToolbar();
    this.bindCanvas();
    this.bindKeyboard();
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(options.layer);
    this.resize();
  }

  isOpen(): boolean {
    return Boolean(this.options && !this.options.layer.hidden);
  }

  getDocument(): SketchDocument | null {
    if (!this.isOpen()) return null;
    return {
      type: 'sketch',
      version: 1,
      plane: clone(this.plane),
      primitives: clone(this.primitives),
    };
  }

  getScript(): string | null {
    const document = this.getDocument();
    return document ? serializeSketchDocument(document) : null;
  }

  getName(): string {
    return this.nameInput.value;
  }

  getTool(): SketchTool {
    return this.tool;
  }

  getSelectionIds(): string[] {
    return [...this.selection, ...this.constraintSelection];
  }

  getConstraintIds(): string[] {
    return [...this.constraintSelection];
  }

  /** Projected-reference state for tests and extensions. */
  getReferenceInfo(): {
    lines: number;
    hiddenLines: number;
    points: number;
    selected: string[];
    visible: boolean;
    source: 'mesh' | 'smlib';
  } {
    return {
      lines: this.references.length,
      hiddenLines: this.references.filter((reference) => reference.hidden).length,
      points: this.referencePoints.length,
      selected: [...this.referenceSelection],
      visible: this.showReferences,
      source: this.referenceSource,
    };
  }

  /** Turn the selected projected model edges into fixed construction geometry. */
  projectSelectedReferences(): void {
    if (!this.isOpen()) return;
    if (this.referenceSelection.size === 0) {
      this.fail('sketch.error.selectReferences');
      return;
    }
    this.prepareCommand();
    this.pushUndo();
    const pointFor = new Map<string, string>();
    const keyOf = (x: number, y: number): string =>
      `${Math.round(x * 1e6)}:${Math.round(y * 1e6)}`;
    const ensureFixedPoint = (x: number, y: number): string => {
      const key = keyOf(x, y);
      const existing = pointFor.get(key);
      if (existing) return existing;
      const id = this.nextId('p');
      this.primitives.push({ id, type: 'point', x, y, fixed: true });
      pointFor.set(key, id);
      return id;
    };
    const created: string[] = [];
    for (const reference of this.references) {
      if (!this.referenceSelection.has(reference.id)) continue;
      const points = reference.points;
      for (let index = 0; index + 3 < points.length; index += 2) {
        const x1 = points[index];
        const y1 = points[index + 1];
        const x2 = points[index + 2];
        const y2 = points[index + 3];
        if (Math.hypot(x2 - x1, y2 - y1) < 1e-6) continue;
        const p1 = ensureFixedPoint(x1, y1);
        const p2 = ensureFixedPoint(x2, y2);
        const id = this.nextId('l');
        this.primitives.push({
          id,
          type: 'line',
          p1_id: p1,
          p2_id: p2,
          construction: true,
        });
        created.push(id);
      }
    }
    if (created.length === 0) {
      this.undoStack.pop();
      this.updateToolbar();
      this.fail('sketch.error.projectEmpty');
      return;
    }
    this.referenceSelection.clear();
    this.selection = new Set(created);
    this.constraintSelection.clear();
    this.options?.onLog?.(
      'info',
      `Projected ${created.length} model edge segment(s) as fixed construction geometry`,
    );
    this.updateToolbar();
    void this.solveNow();
  }

  getDof(): number | null {
    return this.dof;
  }

  getSolverStatus(): string {
    return this.solverStatus;
  }

  /** Constraint ids currently flagged by the solver, for tests and tools. */
  getConstraintDiagnostics(): {
    conflicting: string[];
    redundant: string[];
    partiallyRedundant: string[];
  } {
    return {
      conflicting: [...this.conflictingConstraints],
      redundant: [...this.redundantConstraints],
      partiallyRedundant: [...this.partiallyRedundantConstraints],
    };
  }

  getStatusText(): string | null {
    return this.statusMessage;
  }

  /** Sketch coordinates → CSS pixel position inside the viewport. */
  sketchToScreen(x: number, y: number): { x: number; y: number } {
    return {
      x: this.view.originX + x * this.view.scale,
      y: this.view.originY - y * this.view.scale,
    };
  }

  /** CSS pixel position inside the viewport → sketch coordinates. */
  screenToSketch(x: number, y: number): { x: number; y: number } {
    return {
      x: (x - this.view.originX) / this.view.scale,
      y: (this.view.originY - y) / this.view.scale,
    };
  }

  getPlane(): SketchPlane {
    return clone(this.plane);
  }

  open(options: SketchOpenOptions): void {
    if (!this.options) return;
    this.closeArrayPanel(false);
    this.openState = options;
    this.plane = clone(options.plane);
    this.primitives = options.document ? clone(options.document.primitives) : [];
    this.references = options.projection ? [...options.projection.lines] : [];
    this.referencePoints = options.projection ? [...options.projection.points] : [];
    this.referenceSource = options.projection?.source ?? 'mesh';
    this.referenceSelection.clear();
    this.hoverReferenceId = null;
    this.showReferences = true;
    if (options.projection?.truncated) {
      this.options?.onLog?.(
        'warn',
        'The projected model reference was truncated to keep the sketch responsive',
      );
    }
    this.selection.clear();
    this.constraintSelection.clear();
    this.pending = [];
    this.tool = 'select';
    this.construction = false;
    this.undoStack = [];
    this.redoStack = [];
    this.dof = null;
    this.solverStatus = 'idle';
    this.statusMessage = null;
    this.conflictingConstraints.clear();
    this.redundantConstraints.clear();
    this.partiallyRedundantConstraints.clear();
    this.countersFromPrimitives();
    this.nameInput.value = options.name;
    this.options.layer.hidden = false;
    this.options.toolbar.hidden = false;
    document.documentElement.dataset.sketchMode = 'on';
    this.theme = this.readTheme();
    this.resize();
    this.fitView();
    this.updateToolbar();
    this.invalidate();
    this.options.canvas.focus();
    this.solverStatus = 'loading';
    void prepareSketchSolver()
      .then(() => {
        this.solverStatus = 'idle';
        if (this.isOpen()) {
          this.solveNow();
        }
      })
      .catch((error: unknown) => {
        this.solverStatus = 'failed';
        this.statusMessage = error instanceof Error ? error.message : String(error);
        this.updateToolbar();
        this.invalidate();
      });
  }

  close(): void {
    if (!this.options) return;
    this.closeArrayPanel(false);
    this.options.layer.hidden = true;
    this.options.toolbar.hidden = true;
    delete document.documentElement.dataset.sketchMode;
    this.pending = [];
    this.drag = null;
    this.editingValue = null;
    this.openState = null;
    this.setConstraintMenuOpen(false);
    this.options.onClosed?.();
    this.invalidate();
  }

  refreshLanguage(): void {
    if (!this.isOpen()) return;
    this.updateToolbar();
    this.invalidate();
  }

  refreshTheme(): void {
    if (!this.isOpen()) return;
    this.theme = this.readTheme();
    this.invalidate();
  }

  // ---------- toolbar ----------

  private bindToolbar(): void {
    const toolbar = this.options?.toolbar;
    if (!toolbar) return;
    for (const button of toolbar.querySelectorAll<HTMLButtonElement>('[data-sketch-tool]')) {
      button.addEventListener('click', () => {
        const tool = button.dataset.sketchTool as SketchTool | undefined;
        if (tool) this.setTool(tool);
      });
    }
    for (const button of toolbar.querySelectorAll<HTMLButtonElement>(
      '[data-sketch-constraint]',
    )) {
      button.addEventListener('click', () => {
        const action = button.dataset.sketchConstraint as
          | SketchConstraintAction
          | undefined;
        if (action) void this.applyConstraint(action);
      });
    }
    this.constraintTrigger.addEventListener('click', () =>
      this.setConstraintMenuOpen(!this.isConstraintMenuOpen()),
    );
    this.constraintTrigger.addEventListener('keydown', this.onConstraintTriggerKeyDown);
    this.constraintMenu.addEventListener('click', (event) => {
      const target = event.target as Element | null;
      if (target?.closest('[data-sketch-constraint]')) {
        this.setConstraintMenuOpen(false);
      }
    });
    this.constraintMenu.addEventListener('keydown', this.onConstraintMenuKeyDown);
    document.addEventListener('pointerdown', (event) => {
      const target = event.target as Element | null;
      if (
        this.isConstraintMenuOpen() &&
        !(target && this.constraintDropdown.contains(target))
      ) {
        this.setConstraintMenuOpen(false);
      }
    });
    for (const button of toolbar.querySelectorAll<HTMLButtonElement>(
      '[data-sketch-dimension]',
    )) {
      button.addEventListener('click', () => {
        const action = button.dataset.sketchDimension as
          | SketchDimensionAction
          | undefined;
        if (action) void this.applyDimension(action);
      });
    }
    this.finishButton.addEventListener('click', () => void this.finish());
    this.cancelButton.addEventListener('click', () => this.cancel());
    this.deleteButton.addEventListener('click', () => this.deleteSelection());
    this.copyButton.addEventListener('click', () => this.startEditCommand('copy'));
    this.mirrorButton.addEventListener('click', () => this.startEditCommand('mirror'));
    this.arrayRectButton.addEventListener('click', () => this.startArray('rect'));
    this.arrayCircleButton.addEventListener('click', () => this.startArray('circle'));
    this.arrayCloseButton.addEventListener('click', () => this.closeArrayPanel());
    this.arrayCancelButton.addEventListener('click', () => this.closeArrayPanel());
    this.arrayApplyButton.addEventListener('click', () => this.applyArrayCommand());
    this.arrayPanel.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        this.closeArrayPanel();
      } else if (event.key === 'Enter') {
        event.preventDefault();
        event.stopPropagation();
        this.applyArrayCommand();
      }
    });
    this.filletButton.addEventListener('click', () => this.applyCornerModifier('fillet'));
    this.chamferButton.addEventListener('click', () => this.applyCornerModifier('chamfer'));
    this.undoButton.addEventListener('click', () => this.undo());
    this.redoButton.addEventListener('click', () => this.redo());
    this.gridButton.addEventListener('click', () => {
      this.gridSnap = !this.gridSnap;
      this.updateToolbar();
      this.invalidate();
    });
    this.referencesButton.addEventListener('click', () => {
      this.showReferences = !this.showReferences;
      this.updateToolbar();
      this.invalidate();
    });
    this.projectButton.addEventListener('click', () => this.projectSelectedReferences());
    this.constructionButton.addEventListener('click', () => {
      this.construction = !this.construction;
      this.updateToolbar();
    });
    this.fitButton.addEventListener('click', () => {
      this.fitView();
      this.invalidate();
    });
  }

  isConstraintMenuOpen(): boolean {
    return !this.constraintMenu.hasAttribute('hidden');
  }

  private setConstraintMenuOpen(
    open: boolean,
    focus: 'first' | 'last' | 'none' = 'none',
  ): void {
    if (this.isConstraintMenuOpen() === open) {
      if (open && focus !== 'none') this.focusConstraintMenuItem(focus);
      return;
    }
    this.constraintMenu.toggleAttribute('hidden', !open);
    this.constraintTrigger.setAttribute('aria-expanded', String(open));
    this.constraintTrigger.classList.toggle('is-open', open);
    if (!open) {
      if (
        document.activeElement &&
        this.constraintMenu.contains(document.activeElement)
      ) {
        this.constraintTrigger.focus();
      }
      return;
    }
    if (focus !== 'none') this.focusConstraintMenuItem(focus);
  }

  private focusConstraintMenuItem(focus: 'first' | 'last'): void {
    const items = this.constraintMenuItems();
    const target = focus === 'last' ? items[items.length - 1] : items[0];
    target?.focus();
  }

  /** Only enabled entries are keyboard-navigable, matching native menus. */
  private constraintMenuItems(): HTMLButtonElement[] {
    return [
      ...this.constraintMenu.querySelectorAll<HTMLButtonElement>(
        '[data-sketch-constraint]:not(:disabled)',
      ),
    ];
  }

  private onConstraintTriggerKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      event.stopPropagation();
      this.setConstraintMenuOpen(true, event.key === 'ArrowUp' ? 'last' : 'first');
    } else if (event.key === 'Escape' && this.isConstraintMenuOpen()) {
      event.preventDefault();
      event.stopPropagation();
      this.setConstraintMenuOpen(false);
    }
  };

  private onConstraintMenuKeyDown = (event: KeyboardEvent): void => {
    const items = this.constraintMenuItems();
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      this.setConstraintMenuOpen(false);
      return;
    }
    if (items.length === 0) return;
    if (['ArrowDown', 'ArrowUp', 'Home', 'End', 'Tab'].includes(event.key)) {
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
    } else if (event.key === 'Tab') {
      this.setConstraintMenuOpen(false);
    }
  };

  private updateToolbar(): void {
    if (!this.options) return;
    for (const button of this.options.toolbar.querySelectorAll<HTMLElement>(
      '[data-sketch-tool]',
    )) {
      const active = button.dataset.sketchTool === this.tool;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', String(active));
    }
    this.gridButton.classList.toggle('is-active', this.gridSnap);
    this.gridButton.setAttribute('aria-pressed', String(this.gridSnap));
    this.referencesButton.classList.toggle('is-active', this.showReferences);
    this.referencesButton.setAttribute('aria-pressed', String(this.showReferences));
    this.projectButton.disabled = this.referenceSelection.size === 0;
    this.constructionButton.classList.toggle('is-active', this.construction);
    this.constructionButton.setAttribute('aria-pressed', String(this.construction));
    this.deleteButton.disabled =
      this.selection.size === 0 && this.constraintSelection.size === 0;
    if (this.referenceSelection.size > 0 && this.selection.size === 0) {
      this.deleteButton.disabled = true;
    }
    const hasGeometrySelection = this.primitives.some(
      (primitive) =>
        this.selection.has(primitive.id) && !isConstraintType(primitive.type),
    );
    const hasLine = this.primitives.some((primitive) => primitive.type === 'line');
    this.copyButton.disabled =
      !hasGeometrySelection || this.editCommand !== null || this.arrayCommand !== null;
    this.mirrorButton.disabled =
      !hasGeometrySelection ||
      !hasLine ||
      this.editCommand !== null ||
      this.arrayCommand !== null;
    this.arrayRectButton.disabled = !hasGeometrySelection || this.editCommand !== null;
    this.arrayCircleButton.disabled = !hasGeometrySelection || this.editCommand !== null;
    const selectedLines = this.primitives.filter(
      (primitive) =>
        this.selection.has(primitive.id) && primitive.type === 'line',
    );
    const canCornerModify =
      selectedLines.length === 2 &&
      this.selection.size === 2 &&
      this.constraintSelection.size === 0 &&
      this.editCommand === null &&
      this.arrayCommand === null;
    this.filletButton.disabled = !canCornerModify;
    this.chamferButton.disabled = !canCornerModify;
    this.undoButton.disabled =
      this.undoStack.length === 0 ||
      this.editCommand !== null ||
      this.arrayCommand !== null;
    this.redoButton.disabled =
      this.redoStack.length === 0 ||
      this.editCommand !== null ||
      this.arrayCommand !== null;
    if (this.editCommand || this.arrayCommand) this.deleteButton.disabled = true;
    let constraintAvailable = false;
    for (const button of this.options.toolbar.querySelectorAll<HTMLButtonElement>(
      '[data-sketch-constraint]',
    )) {
      const action = button.dataset.sketchConstraint as SketchConstraintAction | undefined;
      const disabled = !action || !this.canApplyConstraint(action);
      button.disabled = disabled;
      if (!disabled) constraintAvailable = true;
    }
    this.constraintTrigger.disabled = !constraintAvailable;
    if (!constraintAvailable) this.setConstraintMenuOpen(false);
    for (const button of this.options.toolbar.querySelectorAll<HTMLButtonElement>(
      '[data-sketch-dimension]',
    )) {
      const action = button.dataset.sketchDimension as SketchDimensionAction | undefined;
      if (action) button.disabled = !this.canApplyDimension(action);
    }

    const dof =
      this.dof === null
        ? ''
        : this.dof === 0
          ? t('sketch.fullyConstrained')
          : t('sketch.dof', { count: this.dof });
    const solver = this.solverStatusText();
    const hint = this.statusMessage ?? (solver || dof);
    this.statusHost.textContent = hint;
    this.statusHost.title = [this.statusMessage, solver, dof]
      .filter((part, index, list): part is string => Boolean(part) && list.indexOf(part) === index)
      .join(' · ');
    this.statusHost.classList.toggle(
      'is-warning',
      Boolean(this.statusMessage) ||
        this.solverStatus === 'conflict' ||
        this.solverStatus === 'failed',
    );
    this.statusHost.classList.toggle(
      'is-ok',
      !this.statusMessage && this.dof === 0 && this.solverStatus === 'ok',
    );
    this.hintHost.textContent = this.toolHint();
    if (this.openState) this.nameInput.placeholder = t('sketch.namePlaceholder');
  }

  private toolHint(): string {
    if (this.arrayCommand) {
      return t(
        this.arrayCommand.mode === 'rect'
          ? 'sketch.hint.arrayRect'
          : 'sketch.hint.arrayCircle',
      );
    }
    if (this.editCommand) {
      if (this.editCommand.kind === 'copy') {
        return this.editCommand.base
          ? t('sketch.hint.copyTarget')
          : t('sketch.hint.copyBase');
      }
      return t('sketch.hint.mirrorLine');
    }
    if (this.tool === 'select') {
      if (this.constraintSelection.size > 0) {
        return t('sketch.hint.selectedConstraint');
      }
      if (this.selection.size > 0) {
        return t('sketch.hint.selectedObjects', { count: this.selection.size });
      }
    }
    switch (this.tool) {
      case 'point':
        return t('sketch.hint.point');
      case 'line':
        return t('sketch.hint.line');
      case 'polyline':
        return t('sketch.hint.polyline');
      case 'rectangle':
        return t('sketch.hint.rectangle');
      case 'polygon':
        return t('sketch.hint.polygon');
      case 'circle':
        return t('sketch.hint.circle');
      case 'circle3':
        return t('sketch.hint.circle3');
      case 'arc':
        return t('sketch.hint.arc');
      case 'ellipse':
        return t('sketch.hint.ellipse');
      case 'ellipseArc':
        return t('sketch.hint.ellipseArc');
      case 'trim':
        return t('sketch.hint.trim');
      case 'extend':
        return t('sketch.hint.extend');
      default:
        return this.pending.length > 0
          ? t('sketch.hint.pending')
          : t('sketch.hint.select');
    }
  }

  // ---------- canvas input ----------

  private bindCanvas(): void {
    const canvas = this.options?.canvas;
    if (!canvas) return;
    canvas.addEventListener('pointerdown', this.onPointerDown);
    canvas.addEventListener('pointermove', this.onPointerMove);
    canvas.addEventListener('pointerup', this.onPointerUp);
    canvas.addEventListener('pointercancel', this.onPointerUp);
    canvas.addEventListener('pointerleave', () => {
      this.cursor = null;
      this.snap = null;
      this.invalidate();
    });
    canvas.addEventListener('wheel', this.onWheel, { passive: false });
    canvas.addEventListener('dblclick', this.onDoubleClick);
    canvas.addEventListener('contextmenu', this.onContextMenu);
  }

  private localPoint(event: PointerEvent | MouseEvent): { x: number; y: number } {
    const canvas = this.options?.canvas;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    return {
      x: event.clientX - rect.left,
      y: event.clientY - rect.top,
    };
  }

  private onPointerDown = (event: PointerEvent): void => {
    if (!this.isOpen()) return;
    const canvas = this.options?.canvas;
    if (!canvas) return;
    const screen = this.localPoint(event);
    if (this.arrayCommand) {
      if (
        this.arrayCommand.mode === 'circle' &&
        event.button === 0 &&
        !this.spaceDown
      ) {
        const snap = this.resolveSnap(screen);
        const x = Number(snap.x.toFixed(3));
        const y = Number(snap.y.toFixed(3));
        this.arrayCxInput.value = String(x);
        this.arrayCyInput.value = String(y);
        this.statusMessage = t('sketch.array.centerPicked', { x, y });
        this.updateToolbar();
        this.invalidate();
        event.preventDefault();
        return;
      }
      this.closeArrayPanel();
      return;
    }
    const sketch = this.screenToSketch(screen.x, screen.y);
    canvas.setPointerCapture(event.pointerId);
    this.options?.canvas.focus();

    if (event.button === 1 || (event.button === 0 && this.spaceDown)) {
      event.preventDefault();
      this.drag = {
        kind: 'pan',
        startX: screen.x,
        startY: screen.y,
        originX: this.view.originX,
        originY: this.view.originY,
      };
      return;
    }
    if (event.button !== 0) return;

    if (this.editingValue) {
      this.commitValueEditor();
      // An invalid value keeps the editor open; do not let the same click
      // select or draw behind it.
      if (this.editingValue) return;
    }

    if (this.editCommand) {
      if (this.editCommand.kind === 'copy') {
        this.handleCopyClick(this.resolveSnap(screen));
      } else {
        this.handleMirrorClick(sketch);
      }
      return;
    }

    if (this.tool === 'select') {
      // Geometry wins over an overlapping badge; constraint badges are drawn
      // slightly off their geometry so both remain clickable.
      const hit = this.hitPrimitive(sketch);
      const reference = hit ? null : this.hitReference(sketch);
      const label = hit || reference ? null : this.hitConstraint(sketch);
      if (label) {
        this.selection.clear();
        this.referenceSelection.clear();
        this.constraintSelection = new Set([label.id]);
        this.drag = {
          kind: 'label',
          constraintId: label.id,
          offset: label.offset,
          start: sketch,
          moved: false,
          snapshot: clone(this.primitives),
        };
        this.updateToolbar();
        this.invalidate();
        return;
      }
      const additive = event.ctrlKey || event.metaKey || event.shiftKey;
      if (reference) {
        if (additive) {
          if (this.referenceSelection.has(reference.id)) {
            this.referenceSelection.delete(reference.id);
          } else {
            this.referenceSelection.add(reference.id);
          }
        } else {
          this.referenceSelection = new Set([reference.id]);
          this.selection.clear();
          this.constraintSelection.clear();
        }
        this.updateToolbar();
        this.invalidate();
        return;
      }
      if (hit) {
        if (additive) {
          if (this.selection.has(hit.id)) this.selection.delete(hit.id);
          else this.selection.add(hit.id);
        } else if (!this.selection.has(hit.id)) {
          this.selection = new Set([hit.id]);
        }
        if (!additive) this.referenceSelection.clear();
        this.constraintSelection.clear();
        const dragging = this.buildEntityDrag(sketch);
        if (dragging) this.drag = dragging;
      } else {
        if (!additive) this.referenceSelection.clear();
        this.drag = {
          kind: 'box',
          start: sketch,
          current: sketch,
          additive,
          moved: false,
        };
      }
      this.updateToolbar();
      this.invalidate();
      return;
    }

    if (this.tool === 'trim') {
      this.trimAt(sketch);
      return;
    }
    if (this.tool === 'extend') {
      this.extendAt(sketch);
      return;
    }

    // Placement tools work with a snapped position.
    const snapped = this.resolveSnap(screen);
    this.handlePlacementClick(snapped);
  };

  private onPointerMove = (event: PointerEvent): void => {
    if (!this.isOpen()) return;
    const screen = this.localPoint(event);
    const sketch = this.screenToSketch(screen.x, screen.y);
    this.cursor = sketch;

    const drag = this.drag;
    if (drag?.kind === 'pan') {
      this.view.originX = drag.originX + (screen.x - drag.startX);
      this.view.originY = drag.originY + (screen.y - drag.startY);
      this.invalidate();
      return;
    }
    if (drag?.kind === 'box') {
      drag.current = sketch;
      if (
        Math.abs(screen.x - this.sketchToScreen(drag.start.x, drag.start.y).x) > 3 ||
        Math.abs(screen.y - this.sketchToScreen(drag.start.x, drag.start.y).y) > 3
      ) {
        drag.moved = true;
      }
      this.invalidate();
      return;
    }
    if (drag?.kind === 'entities') {
      this.updateEntityDrag(drag, sketch);
      return;
    }
    if (drag?.kind === 'label') {
      const dx = sketch.x - drag.start.x;
      const dy = sketch.y - drag.start.y;
      if (Math.abs(dx) + Math.abs(dy) > 1e-6) drag.moved = true;
      const constraint = this.primitives.find((item) => item.id === drag.constraintId);
      if (constraint) {
        constraint.label_offset = {
          x: drag.offset.x + dx,
          y: drag.offset.y + dy,
        };
        this.invalidate();
      }
      return;
    }

    this.snap = this.resolveSnap(screen);
    this.hoverPrimitiveId = null;
    this.hoverReferenceId = null;
    this.hoverConstraint = null;
    if (this.editCommand?.kind === 'mirror') {
      const hit = this.hitPrimitive(sketch, true);
      this.hoverPrimitiveId = hit?.type === 'line' ? hit.id : null;
      this.updateCursor();
      this.invalidate();
      return;
    }
    if (this.tool === 'select' || this.tool === 'trim' || this.tool === 'extend') {
      const hit = this.tool === 'trim'
        ? this.hitPrimitive(sketch, true)
        : this.hitPrimitive(sketch);
      this.hoverPrimitiveId = hit?.id ?? null;
      if (!hit && this.tool === 'select') {
        const reference = this.hitReference(sketch);
        this.hoverReferenceId = reference?.id ?? null;
        if (!reference) this.hoverConstraint = this.hitConstraint(sketch)?.id ?? null;
      }
    }
    this.updateCursor();
    this.invalidate();
  };

  private updateCursor(): void {
    const canvas = this.options?.canvas;
    if (!canvas) return;
    if (this.tool !== 'select' || this.editCommand) {
      canvas.style.cursor = 'crosshair';
      return;
    }
    canvas.style.cursor = this.hoverPrimitiveId
      ? 'move'
      : this.hoverReferenceId
        ? 'pointer'
        : 'default';
  }

  private onPointerUp = (event: PointerEvent): void => {
    if (!this.isOpen()) return;
    const drag = this.drag;
    this.drag = null;
    if (!drag) return;
    if (drag.kind === 'box') {
      if (drag.moved) this.applyBoxSelection(drag);
      else if (!drag.additive) {
        this.selection.clear();
        this.constraintSelection.clear();
        this.updateToolbar();
      }
      this.invalidate();
      return;
    }
    if (drag.kind === 'entities') {
      if (drag.moved) {
        this.undoStack.push(drag.snapshot);
        if (this.undoStack.length > MAX_HISTORY) this.undoStack.shift();
        this.redoStack = [];
        // Refresh DOF/diagnostics without drag anchors once the gesture ends.
        void this.solveNow();
      }
      this.updateToolbar();
      this.invalidate();
      return;
    }
    if (drag.kind === 'label') {
      if (drag.moved) {
        this.undoStack.push(drag.snapshot);
        if (this.undoStack.length > MAX_HISTORY) this.undoStack.shift();
        this.redoStack = [];
      }
      this.updateToolbar();
      this.invalidate();
      return;
    }
    if (drag.kind === 'pan') {
      event.preventDefault();
      this.invalidate();
    }
  };

  private onWheel = (event: WheelEvent): void => {
    if (!this.isOpen()) return;
    event.preventDefault();
    const screen = this.localPoint(event);
    const before = this.screenToSketch(screen.x, screen.y);
    const factor = Math.exp(-event.deltaY * 0.0015);
    this.view.scale = Math.min(
      MAX_SCALE,
      Math.max(MIN_SCALE, this.view.scale * factor),
    );
    // Keep the point under the cursor fixed.
    this.view.originX = screen.x - before.x * this.view.scale;
    this.view.originY = screen.y + before.y * this.view.scale;
    this.invalidate();
  };

  private onContextMenu = (event: MouseEvent): void => {
    if (!this.isOpen()) return;
    event.preventDefault();
    event.stopPropagation();
    if (this.drag) return;
    const items: ContextMenuItem[] = [];
    if (this.tool === 'polyline' && this.pending.length > 0) {
      if (this.pending.length >= 2) {
        items.push({
          id: 'sketch-polyline-finish',
          label: t('sketch.menu.finishPolyline'),
          icon: 'check',
          action: () => this.finishPolyline(),
        });
      }
      if (this.pending.length >= 3 && this.polylineStartId) {
        items.push({
          id: 'sketch-polyline-close',
          label: t('sketch.menu.closePolyline'),
          icon: 'wire',
          action: () => this.closePolyline(),
        });
      }
      items.push({
        id: 'sketch-polyline-cancel',
        label: t('sketch.menu.cancelCommand'),
        icon: 'close',
        separatorBefore: true,
        action: () => this.cancelPending(),
      });
    } else if (this.pending.length > 0 || this.tool !== 'select') {
      items.push({
        id: 'sketch-cancel-command',
        label: t('sketch.menu.cancelCommand'),
        icon: 'close',
        action: () => this.setTool('select'),
      });
    }
    if (this.undoStack.length > 0) {
      items.push({
        id: 'sketch-menu-undo',
        label: t('sketch.menu.undo'),
        icon: 'undo',
        separatorBefore: items.length > 0,
        action: () => this.undo(),
      });
    }
    if (this.redoStack.length > 0) {
      items.push({
        id: 'sketch-menu-redo',
        label: t('sketch.menu.redo'),
        icon: 'redo',
        action: () => this.redo(),
      });
    }
    if (this.constraintSelection.size === 1) {
      const selectedConstraint = this.primitiveOf([...this.constraintSelection][0]);
      if (selectedConstraint && this.dimensionKey(selectedConstraint) !== null) {
        items.push({
          id: 'sketch-menu-edit-dimension',
          label: t('sketch.menu.editDimension'),
          icon: 'edit',
          action: () => this.beginValueEditor(selectedConstraint.id),
        });
      }
    }
    if (this.selection.size > 0 || this.constraintSelection.size > 0) {
      items.push({
        id: 'sketch-menu-delete',
        label: t('sketch.menu.delete'),
        icon: 'trash',
        danger: true,
        separatorBefore: items.length > 0,
        action: () => this.deleteSelection(),
      });
    }
    items.push({
      id: 'sketch-menu-finish',
      label: t('sketch.finish'),
      icon: 'check',
      separatorBefore: items.length > 0,
      action: () => void this.finish(),
    });
    this.menu.open(event.clientX, event.clientY, items);
  };

  private onDoubleClick = (event: MouseEvent): void => {
    if (!this.isOpen()) return;
    const screen = this.localPoint(event);
    const sketch = this.screenToSketch(screen.x, screen.y);
    const label = this.hitConstraint(sketch);
    if (label?.dimension) {
      this.beginValueEditor(label.id);
      return;
    }
    if (this.tool === 'polyline') this.finishPolyline();
  };

  private bindKeyboard(): void {
    document.addEventListener('keydown', this.onKeyDown, true);
    document.addEventListener('keyup', (event) => {
      if (event.code === 'Space') this.spaceDown = false;
    });
  }

  private onKeyDown = (event: KeyboardEvent): void => {
    if (!this.isOpen()) return;
    const target = event.target;
    if (
      target instanceof HTMLElement &&
      (target.matches('input, textarea, select') || target.isContentEditable)
    ) {
      if (event.key === 'Enter' && target.id === 'sketch-name') {
        event.preventDefault();
        void this.finish();
      }
      return;
    }
    if (this.editingValue) {
      if (event.key === 'Enter') {
        event.preventDefault();
        event.stopPropagation();
        this.commitValueEditor();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        this.cancelValueEditor();
      }
      return;
    }
    if (this.arrayCommand) {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        this.closeArrayPanel();
        return;
      }
      if (event.key === 'Enter') {
        event.preventDefault();
        event.stopPropagation();
        this.applyArrayCommand();
        return;
      }
    }
    if (event.code === 'Space') {
      this.spaceDown = true;
      event.preventDefault();
      return;
    }

    const key = event.key.toLowerCase();
    if ((event.ctrlKey || event.metaKey) && key === 'z') {
      event.preventDefault();
      event.stopPropagation();
      if (event.shiftKey) this.redo();
      else this.undo();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && key === 'y') {
      event.preventDefault();
      event.stopPropagation();
      this.redo();
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) return;

    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (this.editCommand) {
        this.editCommand = null;
        this.statusMessage = null;
        this.updateToolbar();
        this.invalidate();
        return;
      }
      if (this.pending.length > 0) {
        this.cancelPending();
      } else if (this.tool !== 'select') {
        this.setTool('select');
      } else {
        this.selection.clear();
        this.constraintSelection.clear();
        this.updateToolbar();
        this.invalidate();
      }
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      if (this.tool === 'polyline') {
        this.finishPolyline();
      } else if (this.pending.length > 0) {
        this.cancelPending();
      } else if (this.constraintSelection.size === 1) {
        const constraint = this.primitiveOf([...this.constraintSelection][0]);
        if (constraint && this.dimensionKey(constraint) !== null) {
          this.beginValueEditor(constraint.id);
        }
      }
      return;
    }
    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      event.stopPropagation();
      this.deleteSelection();
      return;
    }
    if (event.key === 'F2' || (key === 'f' && event.shiftKey)) {
      event.preventDefault();
      this.fitView();
      this.invalidate();
      return;
    }
    const shortcuts: Record<string, SketchTool> = {
      s: 'select',
      p: 'point',
      l: 'line',
      x: 'polyline',
      r: 'rectangle',
      c: 'circle',
      a: 'arc',
      k: 'trim',
      e: 'extend',
    };
    if (shortcuts[key]) {
      event.preventDefault();
      this.setTool(shortcuts[key]);
    }
  };

  private setTool(tool: SketchTool): void {
    if (this.editCommand) this.editCommand = null;
    if (tool !== 'polyline') this.cancelPending();
    if (tool !== this.tool) this.pending = [];
    this.tool = tool;
    this.statusMessage = null;
    this.updateToolbar();
    this.invalidate();
  }

  /** End any in-progress placement and return to selection for a toolbar action. */
  private prepareCommand(): void {
    this.editCommand = null;
    this.closeArrayPanel(false);
    this.cancelPending();
    this.pending = [];
    this.tool = 'select';
    this.statusMessage = null;
    this.updateToolbar();
    this.invalidate();
  }

  private cancelPending(): void {
    // A polyline's first point is not part of any entity yet; drop it.
    if (this.pending.length === 1 && this.tool === 'polyline') {
      const point = this.pending[0];
      if (point.pointId && !this.isReferenced(point.pointId)) {
        this.primitives = this.primitives.filter((item) => item.id !== point.pointId);
      }
    }
    this.pending = [];
    this.polylineStartId = null;
    this.invalidate();
  }

  // ---------- snapping and placement ----------

  private gridStep(): number {
    // Keep grid spacing readable at the current zoom: 1/2/5 × 10ⁿ.
    const target = GRID_MIN_PX / this.view.scale;
    const power = 10 ** Math.floor(Math.log10(Math.max(target, 1e-6)));
    for (const step of [1, 2, 5, 10]) {
      if (power * step >= target) return power * step;
    }
    return power * 10;
  }

  private resolveSnap(screen: { x: number; y: number }): SnapState {
    const sketch = this.screenToSketch(screen.x, screen.y);
    let best: { id: string; distance: number } | null = null;
    for (const point of this.points()) {
      const pos = this.sketchToScreen(point.x, point.y);
      const distance = Math.hypot(pos.x - screen.x, pos.y - screen.y);
      if (distance <= POINT_TOLERANCE && (!best || distance < best.distance)) {
        best = { id: point.id, distance };
      }
    }
    if (best) {
      const point = this.findPoint(best.id);
      if (point) {
        return {
          x: point.x,
          y: point.y,
          rawX: sketch.x,
          rawY: sketch.y,
          pointId: best.id,
          grid: false,
          snap: 'point',
        };
      }
    }

    // Useful construction points that have no point primitive of their own:
    // line midpoints and the four quadrant points of a circle.
    type SpecialSnap = 'midpoint' | 'quadrant' | 'intersection';
    const specials: Array<{
      x: number;
      y: number;
      snap: SpecialSnap;
      distance: number;
    }> = [];
    const considerSpecial = (
      x: number,
      y: number,
      snap: SpecialSnap,
    ): void => {
      const pos = this.sketchToScreen(x, y);
      const distance = Math.hypot(pos.x - screen.x, pos.y - screen.y);
      if (distance > POINT_TOLERANCE) return;
      specials.push({ x, y, snap, distance });
    };
    for (const primitive of this.primitives) {
      if (!isGeometry(primitive)) continue;
      if (primitive.type === 'line') {
        const a = this.findPoint(String((primitive as { p1_id: string }).p1_id));
        const b = this.findPoint(String((primitive as { p2_id: string }).p2_id));
        if (a && b) considerSpecial((a.x + b.x) / 2, (a.y + b.y) / 2, 'midpoint');
      } else if (primitive.type === 'circle' || primitive.type === 'arc') {
        const center = this.findPoint(String((primitive as { c_id: string }).c_id));
        if (!center) continue;
        const radius = (primitive as { radius: number }).radius;
        const start =
          primitive.type === 'arc'
            ? Number((primitive as { start_angle?: number }).start_angle)
            : null;
        const end =
          primitive.type === 'arc'
            ? Number((primitive as { end_angle?: number }).end_angle)
            : null;
        for (const angle of [0, Math.PI / 2, Math.PI, (Math.PI * 3) / 2]) {
          if (
            start !== null &&
            end !== null &&
            !angleInArc(angle, start, end)
          ) {
            continue;
          }
          considerSpecial(
            center.x + Math.cos(angle) * radius,
            center.y + Math.sin(angle) * radius,
            'quadrant',
          );
        }
      } else if (
        primitive.type === 'ellipse' ||
        primitive.type === 'arc_of_ellipse'
      ) {
        const frame = this.ellipseFrameFor(primitive);
        if (!frame) continue;
        const start =
          primitive.type === 'arc_of_ellipse'
            ? Number((primitive as { start_angle?: number }).start_angle)
            : null;
        const end =
          primitive.type === 'arc_of_ellipse'
            ? Number((primitive as { end_angle?: number }).end_angle)
            : null;
        for (const parameter of [0, Math.PI / 2, Math.PI, (Math.PI * 3) / 2]) {
          if (
            start !== null &&
            end !== null &&
            !angleInArc(parameter, start, end)
          ) {
            continue;
          }
          const point = ellipsePointAt(frame, parameter);
          considerSpecial(point.x, point.y, 'quadrant');
        }
      }
    }
    // Actual intersections between two nearby objects (line/line, line/circle,
    // line/arc, circle/circle and line/ellipse). Extensions are NOT snapped.
    for (const point of this.intersectionCandidatesNear(sketch)) {
      considerSpecial(point.x, point.y, 'intersection');
    }
    const special = specials.sort((left, right) => left.distance - right.distance)[0];
    if (special) {
      return {
        x: special.x,
        y: special.y,
        rawX: special.x,
        rawY: special.y,
        pointId: null,
        grid: false,
        snap: special.snap,
      };
    }

    const reference = this.snapToReference(screen, sketch);
    if (reference) {
      return {
        x: reference.x,
        y: reference.y,
        rawX: reference.x,
        rawY: reference.y,
        pointId: null,
        grid: false,
        snap: 'reference',
      };
    }
    let x = sketch.x;
    let y = sketch.y;
    let grid = false;
    if (this.gridSnap) {
      const step = this.gridStep();
      x = Math.round(sketch.x / step) * step;
      y = Math.round(sketch.y / step) * step;
      grid = true;
    }
    // Axis inference while drawing a chain: within three screen pixels of the
    // previous point's row/column the target locks onto that axis, so the
    // preview matches the horizontal/vertical constraint the segment gets.
    const anchor = this.pending[0];
    if (anchor && (this.tool === 'line' || this.tool === 'polyline')) {
      const dx = Math.abs(sketch.x - anchor.rawX) * this.view.scale;
      const dy = Math.abs(sketch.y - anchor.rawY) * this.view.scale;
      if (dy <= 4 && dx > 8) y = anchor.y;
      else if (dx <= 4 && dy > 8) x = anchor.x;
    }
    return {
      x,
      y,
      rawX: sketch.x,
      rawY: sketch.y,
      pointId: null,
      grid,
      snap: grid ? 'grid' : 'free',
    };
  }

  /**
   * Intersections of nearby sketch objects. Only actual intersections within
   * the finite line segments / arc spans are returned; infinite-line
   * extensions are deliberately excluded from snapping.
   */
  private intersectionCandidatesNear(sketch: Point2): Point2[] {
    type Curve =
      | { kind: 'line'; a: Point2; b: Point2 }
      | {
          kind: 'circle';
          center: Point2;
          radius: number;
          start: number | null;
          end: number | null;
        }
      | {
          kind: 'ellipse';
          frame: EllipseFrame;
          start: number;
          end: number;
          arc: boolean;
        };
    const margin = 24 / this.view.scale;
    const curves: Curve[] = [];
    for (const primitive of this.primitives) {
      if (!isGeometry(primitive)) continue;
      const bounds = this.primitiveBounds(primitive);
      if (
        bounds &&
        (sketch.x < bounds.minX - margin ||
          sketch.x > bounds.maxX + margin ||
          sketch.y < bounds.minY - margin ||
          sketch.y > bounds.maxY + margin)
      ) {
        continue;
      }
      if (primitive.type === 'line') {
        const a = this.findPoint(String((primitive as { p1_id: string }).p1_id));
        const b = this.findPoint(String((primitive as { p2_id: string }).p2_id));
        if (a && b) curves.push({ kind: 'line', a: { x: a.x, y: a.y }, b: { x: b.x, y: b.y } });
      } else if (primitive.type === 'circle' || primitive.type === 'arc') {
        const center = this.findPoint(String((primitive as { c_id: string }).c_id));
        if (!center) continue;
        curves.push({
          kind: 'circle',
          center: { x: center.x, y: center.y },
          radius: Number((primitive as { radius: number }).radius),
          start:
            primitive.type === 'arc'
              ? Number((primitive as { start_angle?: number }).start_angle)
              : null,
          end:
            primitive.type === 'arc'
              ? Number((primitive as { end_angle?: number }).end_angle)
              : null,
        });
      } else if (
        primitive.type === 'ellipse' ||
        primitive.type === 'arc_of_ellipse'
      ) {
        const frame = this.ellipseFrameFor(primitive);
        if (!frame) continue;
        curves.push({
          kind: 'ellipse',
          frame,
          start:
            primitive.type === 'arc_of_ellipse'
              ? Number((primitive as { start_angle?: number }).start_angle)
              : 0,
          end:
            primitive.type === 'arc_of_ellipse'
              ? Number((primitive as { end_angle?: number }).end_angle)
              : Math.PI * 2,
          arc: primitive.type === 'arc_of_ellipse',
        });
      }
    }
    const points: Point2[] = [];
    const add = (point: Point2): void => {
      if (
        !points.some(
          (candidate) =>
            Math.hypot(candidate.x - point.x, candidate.y - point.y) < 1e-6,
        )
      ) {
        points.push(point);
      }
    };
    const circleContains = (
      curve: Extract<Curve, { kind: 'circle' }>,
      point: Point2,
    ): boolean => {
      if (curve.start === null || curve.end === null) return true;
      const angle = Math.atan2(point.y - curve.center.y, point.x - curve.center.x);
      return angleInArc(angle, curve.start, curve.end);
    };
    const ellipseContains = (
      curve: Extract<Curve, { kind: 'ellipse' }>,
      point: Point2,
    ): boolean => {
      if (!curve.arc) return true;
      const parameter = ellipseParameterAt(curve.frame, point);
      return angleInArc(parameter, curve.start, curve.end);
    };

    for (let first = 0; first < curves.length; first += 1) {
      for (let second = first + 1; second < curves.length; second += 1) {
        const a = curves[first];
        const b = curves[second];
        if (a.kind === 'line' && b.kind === 'line') {
          const hit = lineLineIntersection(a.a, a.b, b.a, b.b);
          if (hit) add(hit.point);
        } else if (a.kind === 'line' && b.kind === 'circle') {
          for (const hit of lineCircleIntersections(a.a, a.b, b.center, b.radius)) {
            if (circleContains(b, hit.point)) add(hit.point);
          }
        } else if (a.kind === 'circle' && b.kind === 'line') {
          for (const hit of lineCircleIntersections(b.a, b.b, a.center, a.radius)) {
            if (circleContains(a, hit.point)) add(hit.point);
          }
        } else if (a.kind === 'line' && b.kind === 'ellipse') {
          for (const hit of lineEllipseIntersections(a.a, a.b, b.frame)) {
            if (ellipseContains(b, hit.point)) add(hit.point);
          }
        } else if (a.kind === 'ellipse' && b.kind === 'line') {
          for (const hit of lineEllipseIntersections(b.a, b.b, a.frame)) {
            if (ellipseContains(a, hit.point)) add(hit.point);
          }
        } else if (a.kind === 'circle' && b.kind === 'circle') {
          for (const point of circleCircleIntersections(
            a.center,
            a.radius,
            b.center,
            b.radius,
          )) {
            if (circleContains(a, point) && circleContains(b, point)) add(point);
          }
        }
      }
    }
    return points;
  }

  private handlePlacementClick(snap: SnapState): void {
    const pendingPoint: PendingPoint = {
      x: snap.x,
      y: snap.y,
      rawX: snap.rawX,
      rawY: snap.rawY,
      pointId: snap.pointId,
    };
    if (this.tool === 'point') {
      this.pushUndo();
      const id = this.ensurePoint(pendingPoint);
      this.selection = new Set([id]);
      this.constraintSelection.clear();
      void this.solveNow();
      return;
    }
    if (this.tool === 'line') {
      if (this.pending.length === 0) {
        this.pending = [pendingPoint];
      } else {
        this.pushUndo();
        const start = this.pending[0];
        const ids = this.createLine(start, pendingPoint);
        this.pending = [];
        if (ids) this.selection = new Set([ids.line]);
        this.constraintSelection.clear();
        void this.solveNow();
      }
      this.updateToolbar();
      this.invalidate();
      return;
    }
    if (this.tool === 'rectangle') {
      if (this.pending.length === 0) {
        this.pending = [pendingPoint];
      } else {
        this.pushUndo();
        this.createRectangle(this.pending[0], pendingPoint);
        this.pending = [];
        this.constraintSelection.clear();
        void this.solveNow();
      }
      this.updateToolbar();
      this.invalidate();
      return;
    }
    if (this.tool === 'circle') {
      if (this.pending.length === 0) {
        this.pending = [pendingPoint];
      } else {
        this.pushUndo();
        this.createCircle(this.pending[0], pendingPoint);
        this.pending = [];
        this.constraintSelection.clear();
        void this.solveNow();
      }
      this.updateToolbar();
      this.invalidate();
      return;
    }
    if (this.tool === 'arc') {
      this.pending.push(pendingPoint);
      if (this.pending.length === 3) {
        this.pushUndo();
        this.createArc(this.pending[0], this.pending[1], this.pending[2]);
        this.pending = [];
        this.constraintSelection.clear();
        void this.solveNow();
      }
      this.updateToolbar();
      this.invalidate();
      return;
    }
    if (this.tool === 'polygon') {
      if (this.pending.length === 0) {
        this.pending = [pendingPoint];
      } else {
        this.pushUndo();
        this.createPolygon(this.pending[0], pendingPoint);
        this.pending = [];
        this.constraintSelection.clear();
        void this.solveNow();
      }
      this.updateToolbar();
      this.invalidate();
      return;
    }
    if (this.tool === 'circle3') {
      this.pending.push(pendingPoint);
      if (this.pending.length === 3) {
        this.pushUndo();
        this.createCircleThrough(
          this.pending[0],
          this.pending[1],
          this.pending[2],
        );
        this.pending = [];
        this.constraintSelection.clear();
        void this.solveNow();
      }
      this.updateToolbar();
      this.invalidate();
      return;
    }
    if (this.tool === 'ellipse') {
      if (this.pending.length < 3) this.pending.push(pendingPoint);
      if (this.pending.length === 3) {
        this.pushUndo();
        this.createEllipse(
          this.pending[0],
          this.pending[1],
          this.pending[2],
        );
        this.pending = [];
        this.constraintSelection.clear();
        void this.solveNow();
      }
      this.updateToolbar();
      this.invalidate();
      return;
    }
    if (this.tool === 'ellipseArc') {
      this.pending.push(pendingPoint);
      if (this.pending.length === 5) {
        this.pushUndo();
        this.createEllipticalArc(
          this.pending[0],
          this.pending[1],
          this.pending[2],
          this.pending[3],
          this.pending[4],
        );
        this.pending = [];
        this.constraintSelection.clear();
        void this.solveNow();
      }
      this.updateToolbar();
      this.invalidate();
      return;
    }
    if (this.tool === 'polyline') {
      if (this.pending.length === 0) {
        this.pending = [pendingPoint];
        this.polylineStartId = pendingPoint.pointId;
      } else {
        this.pushUndo();
        const last = this.pending[this.pending.length - 1];
        const ids = this.createLine(last, pendingPoint);
        if (ids) {
          if (!this.polylineStartId) this.polylineStartId = ids.startId;
          last.pointId = ids.startId;
          pendingPoint.pointId = ids.endId;
          this.selection = new Set([ids.line]);
        }
        this.pending.push(pendingPoint);
        this.constraintSelection.clear();
        void this.solveNow();
      }
      this.updateToolbar();
      this.invalidate();
    }
  }

  private finishPolyline(): void {
    if (this.tool !== 'polyline') return;
    this.pending = [];
    this.polylineStartId = null;
    this.updateToolbar();
    this.invalidate();
  }

  /** Close the active polyline back to its first point. */
  private closePolyline(): void {
    if (this.tool !== 'polyline') return;
    const startId = this.polylineStartId;
    const last = this.pending[this.pending.length - 1];
    const endId = last?.pointId ?? null;
    if (!startId || !endId || this.pending.length < 3 || startId === endId) {
      this.finishPolyline();
      return;
    }
    const start = this.findPoint(startId);
    const end = this.findPoint(endId);
    if (!start || !end) {
      this.finishPolyline();
      return;
    }
    this.pushUndo();
    const id = this.nextId('l');
    this.primitives.push({
      id,
      type: 'line',
      p1_id: endId,
      p2_id: startId,
      ...(this.construction ? { construction: true } : {}),
    });
    this.selection = new Set([id]);
    this.pending = [];
    this.polylineStartId = null;
    this.constraintSelection.clear();
    this.updateToolbar();
    void this.solveNow();
  }

  private ensurePoint(pending: PendingPoint): string {
    if (pending.pointId) return pending.pointId;
    const id = this.nextId('p');
    this.primitives.push({
      id,
      type: 'point',
      x: pending.x,
      y: pending.y,
      fixed: false,
    });
    return id;
  }

  private createLine(
    start: PendingPoint,
    end: PendingPoint,
  ): { line: string; startId: string; endId: string } | null {
    const startId = this.ensurePoint(start);
    const endId = this.ensurePoint(end);
    if (Math.hypot(end.x - start.x, end.y - start.y) < 1e-6) return null;
    const id = this.nextId('l');
    this.primitives.push({
      id,
      type: 'line',
      p1_id: startId,
      p2_id: endId,
      ...(this.construction ? { construction: true } : {}),
    });
    this.addAutoAxis(id, start, end);
    return { line: id, startId, endId };
  }

  /** Add a horizontal/vertical constraint when a segment is drawn axis-aligned. */
  private addAutoAxis(lineId: string, start: { x: number; y: number }, end: { x: number; y: number }): void {
    const dx = Math.abs(end.x - start.x);
    const dy = Math.abs(end.y - start.y);
    if (dx < 1e-9 && dy < 1e-9) return;
    const angle = (Math.atan2(dy, dx) * 180) / Math.PI;
    if (angle <= 2.5) this.addConstraintPrimitive({ type: 'horizontal_l', l_id: lineId });
    else if (angle >= 87.5) this.addConstraintPrimitive({ type: 'vertical_l', l_id: lineId });
  }

  private createRectangle(a: PendingPoint, b: PendingPoint): void {
    const p1 = this.ensurePoint(a);
    const p3 = this.ensurePoint({ x: b.x, y: a.y, rawX: b.x, rawY: a.y, pointId: null });
    const p2 = this.ensurePoint(b);
    const p4 = this.ensurePoint({ x: a.x, y: b.y, rawX: a.x, rawY: b.y, pointId: null });
    if (Math.hypot(b.x - a.x, b.y - a.y) < 1e-6) return;
    const makeLine = (p: string, q: string): string => {
      const id = this.nextId('l');
      this.primitives.push({
        id,
        type: 'line',
        p1_id: p,
        p2_id: q,
        ...(this.construction ? { construction: true } : {}),
      });
      return id;
    };
    const bottom = makeLine(p1, p3);
    const right = makeLine(p3, p2);
    const top = makeLine(p2, p4);
    const left = makeLine(p4, p1);
    this.addConstraintPrimitive({ type: 'horizontal_l', l_id: bottom });
    this.addConstraintPrimitive({ type: 'horizontal_l', l_id: top });
    this.addConstraintPrimitive({ type: 'vertical_l', l_id: right });
    this.addConstraintPrimitive({ type: 'vertical_l', l_id: left });
    this.selection = new Set([bottom, right, top, left]);
  }

  private createCircle(center: PendingPoint, rim: PendingPoint): void {
    const radius = Math.hypot(rim.x - center.x, rim.y - center.y);
    if (radius < 1e-6) return;
    const centerId = this.ensurePoint(center);
    const id = this.nextId('o');
    this.primitives.push({
      id,
      type: 'circle',
      c_id: centerId,
      radius,
      ...(this.construction ? { construction: true } : {}),
    });
    this.selection = new Set([id]);
  }

  private createArc(center: PendingPoint, start: PendingPoint, end: PendingPoint): void {
    const radius = Math.hypot(start.x - center.x, start.y - center.y);
    if (radius < 1e-6 || Math.hypot(end.x - center.x, end.y - center.y) < 1e-6) return;
    const centerId = this.ensurePoint(center);
    const startId = this.ensurePoint(start);
    const endId = this.ensurePoint(end);
    const startAngle = normaliseAngle(Math.atan2(start.y - center.y, start.x - center.x));
    const endAngle = normaliseAngle(Math.atan2(end.y - center.y, end.x - center.x));
    const id = this.nextId('a');
    this.primitives.push({
      id,
      type: 'arc',
      c_id: centerId,
      radius,
      start_angle: startAngle,
      end_angle: endAngle,
      start_id: startId,
      end_id: endId,
      ...(this.construction ? { construction: true } : {}),
    });
    this.addConstraintPrimitive({ type: 'arc_rules', a_id: id });
    this.selection = new Set([id]);
  }

  private polygonSideCount(): number | null {
    const sides = Math.round(Number(this.polygonSidesInput.value));
    return Number.isFinite(sides) && sides >= 3 && sides <= 64 ? sides : null;
  }

  private createPolygon(center: PendingPoint, vertex: PendingPoint): boolean {
    const sides = this.polygonSideCount();
    const radius = Math.hypot(vertex.x - center.x, vertex.y - center.y);
    if (!sides || radius < 1e-6) {
      this.undoStack.pop();
      this.fail('sketch.error.polygon');
      return false;
    }
    const centerId = this.ensurePoint(center);
    const angle0 = Math.atan2(vertex.y - center.y, vertex.x - center.x);
    const points: string[] = [];
    for (let index = 0; index < sides; index += 1) {
      const angle = angle0 + (Math.PI * 2 * index) / sides;
      const x = center.x + Math.cos(angle) * radius;
      const y = center.y + Math.sin(angle) * radius;
      points.push(
        this.ensurePoint({ x, y, rawX: x, rawY: y, pointId: null }),
      );
    }
    const lines: string[] = [];
    for (let index = 0; index < sides; index += 1) {
      const id = this.nextId('l');
      const a = points[index];
      const b = points[(index + 1) % sides];
      this.primitives.push({
        id,
        type: 'line',
        p1_id: a,
        p2_id: b,
        ...(this.construction ? { construction: true } : {}),
      });
      lines.push(id);
      const pa = this.findPoint(a);
      const pb = this.findPoint(b);
      if (pa && pb) this.addAutoAxis(id, pa, pb);
    }
    for (let index = 0; index < sides - 1; index += 1) {
      this.addConstraintPrimitive({
        type: 'equal_length',
        l1_id: lines[index],
        l2_id: lines[index + 1],
      });
    }
    this.selection = new Set(lines);
    this.constraintSelection.clear();
    this.options?.onLog?.(
      'info',
      `Created a regular ${sides}-sided polygon around ${center.x},${center.y} (centre point ${centerId})`,
    );
    return true;
  }

  private circumcircle(
    a: PendingPoint,
    b: PendingPoint,
    c: PendingPoint,
  ): { x: number; y: number; radius: number } | null {
    const d = 2 * (a.x * (b.y - c.y) + b.x * (c.y - a.y) + c.x * (a.y - b.y));
    if (Math.abs(d) < 1e-9) return null;
    const a2 = a.x * a.x + a.y * a.y;
    const b2 = b.x * b.x + b.y * b.y;
    const c2 = c.x * c.x + c.y * c.y;
    const x = (a2 * (b.y - c.y) + b2 * (c.y - a.y) + c2 * (a.y - b.y)) / d;
    const y = (a2 * (c.x - b.x) + b2 * (a.x - c.x) + c2 * (b.x - a.x)) / d;
    const radius = Math.hypot(a.x - x, a.y - y);
    return radius > 1e-6 ? { x, y, radius } : null;
  }

  private createCircleThrough(
    a: PendingPoint,
    b: PendingPoint,
    c: PendingPoint,
  ): boolean {
    const circle = this.circumcircle(a, b, c);
    if (!circle) {
      this.undoStack.pop();
      this.fail('sketch.error.circle3');
      return false;
    }
    const centerId = this.addPoint(circle.x, circle.y);
    const id = this.nextId('o');
    this.primitives.push({
      id,
      type: 'circle',
      c_id: centerId,
      radius: circle.radius,
      ...(this.construction ? { construction: true } : {}),
    });
    this.selection = new Set([id]);
    this.constraintSelection.clear();
    return true;
  }

  /** Derive a PlaneGCS ellipse frame from centre, major-axis point and a point on the minor axis. */
  private ellipseDefinition(
    center: PendingPoint,
    major: PendingPoint,
    minor: PendingPoint,
  ): { frame: EllipseFrame; focus: Point2 } | null {
    const majorRadius = Math.hypot(major.x - center.x, major.y - center.y);
    if (majorRadius < 1e-6) return null;
    const ux = (major.x - center.x) / majorRadius;
    const uy = (major.y - center.y) / majorRadius;
    const dx = minor.x - center.x;
    const dy = minor.y - center.y;
    // Distance from the third click to the major axis.
    const minorRadius = Math.abs(dx * uy - dy * ux);
    if (minorRadius < 1e-6 || minorRadius >= majorRadius - 1e-6) return null;
    const focal = Math.sqrt(Math.max(0, majorRadius * majorRadius - minorRadius * minorRadius));
    return {
      frame: {
        center: { x: center.x, y: center.y },
        rx: majorRadius,
        ry: minorRadius,
        rotation: Math.atan2(uy, ux),
      },
      focus: { x: center.x + ux * focal, y: center.y + uy * focal },
    };
  }

  private createEllipse(
    center: PendingPoint,
    major: PendingPoint,
    minor: PendingPoint,
  ): boolean {
    const definition = this.ellipseDefinition(center, major, minor);
    if (!definition) {
      this.undoStack.pop();
      this.fail('sketch.error.ellipse');
      return false;
    }
    const centerId = this.ensurePoint(center);
    const focusId = this.addPoint(definition.focus.x, definition.focus.y);
    const id = this.nextId('e');
    this.primitives.push({
      id,
      type: 'ellipse',
      c_id: centerId,
      focus1_id: focusId,
      radmin: definition.frame.ry,
      ...(this.construction ? { construction: true } : {}),
    });
    this.selection = new Set([id]);
    this.constraintSelection.clear();
    return true;
  }

  private createEllipticalArc(
    center: PendingPoint,
    major: PendingPoint,
    minor: PendingPoint,
    start: PendingPoint,
    end: PendingPoint,
  ): boolean {
    const definition = this.ellipseDefinition(center, major, minor);
    if (!definition) {
      this.undoStack.pop();
      this.fail('sketch.error.ellipse');
      return false;
    }
    const startAngle = ellipseParameterAt(definition.frame, start);
    const endAngle = ellipseParameterAt(definition.frame, end);
    if (Math.abs(normaliseAngle(endAngle - startAngle)) < 1e-6) {
      this.undoStack.pop();
      this.fail('sketch.error.ellipseArc');
      return false;
    }
    const centerId = this.ensurePoint(center);
    const focusId = this.addPoint(definition.focus.x, definition.focus.y);
    const startPoint = ellipsePointAt(definition.frame, startAngle);
    const endPoint = ellipsePointAt(definition.frame, endAngle);
    const startId = this.addPoint(startPoint.x, startPoint.y);
    const endId = this.addPoint(endPoint.x, endPoint.y);
    const id = this.nextId('e');
    this.primitives.push({
      id,
      type: 'arc_of_ellipse',
      c_id: centerId,
      focus1_id: focusId,
      radmin: definition.frame.ry,
      start_angle: startAngle,
      end_angle: endAngle,
      start_id: startId,
      end_id: endId,
      ...(this.construction ? { construction: true } : {}),
    });
    this.addConstraintPrimitive({ type: 'arc_of_ellipse_rules', a_id: id });
    this.selection = new Set([id]);
    this.constraintSelection.clear();
    return true;
  }

  private ellipseFrameFor(primitive: SketchPrimitive): EllipseFrame | null {
    if (primitive.type !== 'ellipse' && primitive.type !== 'arc_of_ellipse') return null;
    const value = primitive as unknown as {
      c_id?: unknown;
      focus1_id?: unknown;
      radmin?: unknown;
    };
    const center = this.findPoint(String(value.c_id));
    const focus = this.findPoint(String(value.focus1_id));
    if (!center || !focus) return null;
    return ellipseFrame(
      { x: center.x, y: center.y },
      { x: focus.x, y: focus.y },
      Number(value.radmin),
    );
  }

  private ellipseSamples(
    primitive: SketchPrimitive,
    steps = 96,
  ): Point2[] | null {
    const frame = this.ellipseFrameFor(primitive);
    if (!frame) return null;
    if (primitive.type === 'ellipse') return ellipsePolyline(frame, 0, Math.PI * 2, steps);
    const start = Number((primitive as { start_angle?: number }).start_angle);
    const end = Number((primitive as { end_angle?: number }).end_angle);
    if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
    return ellipsePolyline(frame, start, start + arcSpan(start, end), steps);
  }

  private addConstraintPrimitive(
    constraint: Record<string, unknown>,
  ): string {
    const id = this.nextId('k');
    this.primitives.push({ ...(constraint as object), id } as SketchPrimitive);
    return id;
  }

// ---------- copy / mirror ----------

  private startEditCommand(kind: 'copy' | 'mirror'): void {
    if (!this.isOpen()) return;
    this.prepareCommand();
    const scope = this.commandScope();
    if (!scope || scope.geometry.size === 0) {
      this.fail('sketch.error.selection');
      return;
    }
    if (
      kind === 'mirror' &&
      !this.primitives.some((primitive) => primitive.type === 'line')
    ) {
      this.fail('sketch.error.mirrorLine');
      return;
    }
    this.editCommand = { kind, ...scope, base: null };
    this.statusMessage = null;
    this.updateToolbar();
    this.invalidate();
  }

  // ---------- rectangular / circular arrays ----------

  private startArray(mode: 'rect' | 'circle'): void {
    if (!this.isOpen()) return;
    if (this.arrayCommand?.mode === mode) {
      this.closeArrayPanel();
      return;
    }
    this.prepareCommand();
    const scope = this.commandScope();
    if (!scope || scope.geometry.size === 0) {
      this.fail('sketch.error.selection');
      return;
    }
    this.arrayCommand = { mode, scope };
    this.configureArrayPanel(mode, scope);
    this.arrayPanel.dataset.mode = mode;
    const titleKey = mode === 'rect' ? 'sketch.array.rectTitle' : 'sketch.array.circleTitle';
    this.arrayTitle.dataset.i18n = titleKey;
    this.arrayTitle.textContent = t(titleKey);
    this.arrayPanel.hidden = false;
    this.statusMessage = null;
    this.updateToolbar();
    this.invalidate();
    // Focus synchronously: a deferred focus could steal the caret from an
    // input the user (or an automated test) already started editing.
    const input = mode === 'rect' ? this.arrayColsInput : this.arrayCountInput;
    input.focus();
    input.select();
  }

  private closeArrayPanel(focus = true): void {
    if (!this.arrayCommand) {
      this.arrayPanel.hidden = true;
      return;
    }
    this.arrayCommand = null;
    this.arrayPanel.hidden = true;
    this.updateToolbar();
    this.invalidate();
    if (focus) this.options?.canvas.focus();
  }

  private configureArrayPanel(
    mode: 'rect' | 'circle',
    scope: { geometry: Set<string>; constraints: Set<string> },
  ): void {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const primitive of this.primitives) {
      if (!scope.geometry.has(primitive.id) || primitive.type !== 'point') continue;
      const point = primitive as unknown as { x: number; y: number };
      minX = Math.min(minX, point.x);
      minY = Math.min(minY, point.y);
      maxX = Math.max(maxX, point.x);
      maxY = Math.max(maxY, point.y);
    }
    if (!Number.isFinite(minX)) {
      minX = minY = maxX = maxY = 0;
    }
    const width = maxX - minX;
    const height = maxY - minY;
    const tidy = (value: number): number => Number(value.toFixed(3));
    if (mode === 'rect') {
      this.arrayColsInput.value = '2';
      this.arrayRowsInput.value = '2';
      this.arrayDxInput.value = String(
        tidy(width > 1e-6 ? Math.max(width * 1.25, 1) : 20),
      );
      this.arrayDyInput.value = String(
        tidy(height > 1e-6 ? Math.max(height * 1.25, 1) : 20),
      );
    } else {
      this.arrayCountInput.value = '4';
      this.arrayAngleInput.value = '360';
      this.arrayCxInput.value = String(tidy((minX + maxX) / 2));
      this.arrayCyInput.value = String(tidy((minY + maxY) / 2));
    }
  }

  private arrayNumber(input: HTMLInputElement): number {
    const raw = input.value.trim();
    return raw ? Number(raw) : Number.NaN;
  }

  private applyArrayCommand(): void {
    const command = this.arrayCommand;
    if (!command) return;
    const { scope, mode } = command;
    let created: string[] = [];
    let statusKey: Parameters<typeof t>[0] = 'sketch.array.rectApplied';

    if (mode === 'rect') {
      const cols = this.arrayNumber(this.arrayColsInput);
      const rows = this.arrayNumber(this.arrayRowsInput);
      const dx = this.arrayNumber(this.arrayDxInput);
      const dy = this.arrayNumber(this.arrayDyInput);
      if (
        !Number.isInteger(cols) ||
        !Number.isInteger(rows) ||
        cols < 1 ||
        rows < 1 ||
        cols > 100 ||
        rows > 100 ||
        cols * rows > 201 ||
        cols * rows < 2 ||
        !Number.isFinite(dx) ||
        !Number.isFinite(dy) ||
        (dx === 0 && dy === 0)
      ) {
        this.fail('sketch.error.arrayParams');
        return;
      }
      this.pushUndo();
      for (let row = 0; row < rows; row += 1) {
        for (let col = 0; col < cols; col += 1) {
          if (row === 0 && col === 0) continue;
          const ox = col * dx;
          const oy = row * dy;
          created.push(
            ...this.appendCommandScopeCopy(
              scope,
              (x, y) => ({ x: x + ox, y: y + oy }),
              null,
              false,
              true,
              'keep',
            ),
          );
        }
      }
      statusKey = 'sketch.array.rectApplied';
    } else {
      const count = this.arrayNumber(this.arrayCountInput);
      const angle = this.arrayNumber(this.arrayAngleInput);
      const cx = this.arrayNumber(this.arrayCxInput);
      const cy = this.arrayNumber(this.arrayCyInput);
      if (
        !Number.isInteger(count) ||
        count < 2 ||
        count > 200 ||
        !Number.isFinite(angle) ||
        angle === 0 ||
        !Number.isFinite(cx) ||
        !Number.isFinite(cy)
      ) {
        this.fail('sketch.error.arrayParams');
        return;
      }
      const fullCircle = Math.abs(angle) >= 359.999999;
      const totalRadians = (angle * Math.PI) / 180;
      const step = fullCircle
        ? ((Math.sign(angle) || 1) * TAU) / count
        : totalRadians / (count - 1);
      if (Math.abs(step) < 1e-9) {
        this.fail('sketch.error.arrayParams');
        return;
      }
      this.pushUndo();
      for (let index = 1; index < count; index += 1) {
        const theta = step * index;
        const cos = Math.cos(theta);
        const sin = Math.sin(theta);
        const quarterTurns = theta / (Math.PI / 2);
        const roundedQuarter = Math.round(quarterTurns);
        const orientation: 'keep' | 'swap' | 'drop' =
          Math.abs(quarterTurns - roundedQuarter) < 1e-6
            ? Math.abs(roundedQuarter) % 2 === 1
              ? 'swap'
              : 'keep'
            : 'drop';
        created.push(
          ...this.appendCommandScopeCopy(
            scope,
            (x, y) => {
              const dx = x - cx;
              const dy = y - cy;
              return {
                x: cx + dx * cos - dy * sin,
                y: cy + dx * sin + dy * cos,
              };
            },
            (angleValue) => normaliseAngle(angleValue + theta),
            false,
            true,
            orientation,
          ),
        );
      }
      statusKey = 'sketch.array.circleApplied';
    }

    if (created.length === 0) {
      this.undoStack.pop();
      this.updateToolbar();
      this.invalidate();
      this.fail('sketch.error.arrayParams');
      return;
    }
    this.selection = new Set(created);
    this.constraintSelection.clear();
    this.referenceSelection.clear();
    this.closeArrayPanel(false);
    this.finishEditCommand(statusKey, created.length);
  }

  /**
   * Selected geometry plus the points it references, and every constraint whose
   * referenced ids are all inside that closed set. Constraints that also
   * reference geometry outside the selection are not copied.
   */
  private commandScope(): { geometry: Set<string>; constraints: Set<string> } | null {
    const byId = new Map(
      this.primitives.map((primitive) => [primitive.id, primitive]),
    );
    const geometry = new Set<string>();
    const queue = [...this.selection].filter((id) => {
      const primitive = byId.get(id);
      return Boolean(primitive && !isConstraintType(primitive.type));
    });
    while (queue.length > 0) {
      const id = queue.pop()!;
      if (geometry.has(id)) continue;
      const primitive = byId.get(id);
      if (!primitive) continue;
      geometry.add(id);
      for (const ref of this.primitiveReferences(primitive)) {
        if (byId.has(ref)) queue.push(ref);
      }
    }
    if (geometry.size === 0) return null;
    const constraints = new Set<string>();
    for (const primitive of this.primitives) {
      if (!isConstraintType(primitive.type)) continue;
      const refs = this.primitiveReferences(primitive);
      if (refs.length > 0 && refs.every((ref) => geometry.has(ref))) {
        constraints.add(primitive.id);
      }
    }
    return { geometry, constraints };
  }

  /** String ids referenced by `*_id` fields (single values or arrays). */
  private primitiveReferences(primitive: SketchPrimitive): string[] {
    const refs: string[] = [];
    for (const [key, value] of Object.entries(primitive)) {
      if (!key.endsWith('_id')) continue;
      if (typeof value === 'string') refs.push(value);
      else if (Array.isArray(value)) {
        for (const item of value) {
          if (typeof item === 'string') refs.push(item);
        }
      }
    }
    return refs;
  }

  private remapPrimitiveReferences(
    target: SketchPrimitive,
    idMap: Map<string, string>,
  ): void {
    const record = target as unknown as Record<string, unknown>;
    for (const [key, value] of Object.entries(record)) {
      if (!key.endsWith('_id')) continue;
      if (typeof value === 'string') {
        const mapped = idMap.get(value);
        if (mapped) record[key] = mapped;
      } else if (Array.isArray(value)) {
        record[key] = value.map((item) =>
          typeof item === 'string' ? idMap.get(item) ?? item : item,
        );
      }
    }
  }

  private handleCopyClick(snap: SnapState): void {
    const command = this.editCommand;
    if (!command || command.kind !== 'copy') return;
    if (!command.base) {
      command.base = { x: snap.x, y: snap.y };
      this.updateToolbar();
      this.invalidate();
      return;
    }
    const dx = snap.x - command.base.x;
    const dy = snap.y - command.base.y;
    if (Math.hypot(dx, dy) < 1e-9) {
      this.fail('sketch.error.copyPoint');
      return;
    }
    const count = this.duplicateCommandScope(
      command,
      (x, y) => ({ x: x + dx, y: y + dy }),
      null,
      false,
      true,
    );
    this.finishEditCommand('sketch.copied', count);
  }

  private handleMirrorClick(point: Point2): void {
    const command = this.editCommand;
    if (!command || command.kind !== 'mirror') return;
    const hit = this.hitPrimitive(point, true);
    const axisLine = hit ? this.primitiveOf(hit.id) : null;
    if (!hit || hit.type !== 'line' || !axisLine) {
      this.fail('sketch.error.mirrorLine');
      return;
    }
    const p1 = this.findPoint(
      String((axisLine as { p1_id?: unknown }).p1_id ?? ''),
    );
    const p2 = this.findPoint(
      String((axisLine as { p2_id?: unknown }).p2_id ?? ''),
    );
    if (!p1 || !p2) {
      this.fail('sketch.error.mirrorLine');
      return;
    }
    const length = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    if (length < 1e-9) {
      this.fail('sketch.error.mirrorLine');
      return;
    }
    const ux = (p2.x - p1.x) / length;
    const uy = (p2.y - p1.y) / length;
    const axisAngle = Math.atan2(uy, ux);
    const axisAligned = Math.abs(Math.sin(axisAngle * 2)) < 1e-6;
    // The mirror axis itself is not duplicated.
    const geometry = new Set(command.geometry);
    geometry.delete(hit.id);
    if (geometry.size === 0) {
      this.fail('sketch.error.selection');
      return;
    }
    const byId = new Map(
      this.primitives.map((primitive) => [primitive.id, primitive]),
    );
    const constraints = new Set<string>();
    for (const id of command.constraints) {
      const primitive = byId.get(id);
      if (!primitive) continue;
      const refs = this.primitiveReferences(primitive);
      if (refs.every((ref) => geometry.has(ref))) constraints.add(id);
    }
    const scope = { geometry, constraints };
    const count = this.duplicateCommandScope(
      scope,
      (x, y) => {
        const dx = x - p1.x;
        const dy = y - p1.y;
        const projection = dx * ux + dy * uy;
        return {
          x: p1.x + 2 * projection * ux - dx,
          y: p1.y + 2 * projection * uy - dy,
        };
      },
      (angle) => normaliseAngle(2 * axisAngle - angle),
      true,
      axisAligned,
    );
    this.finishEditCommand('sketch.mirrored', count);
  }

  private duplicateCommandScope(
    scope: { geometry: Set<string>; constraints: Set<string> },
    transformPoint: (x: number, y: number) => Point2,
    transformAngle: ((angle: number) => number) | null,
    mirror: boolean,
    axisAligned: boolean,
  ): number {
    if (!this.editCommand) return 0;
    this.pushUndo();
    const createdGeometry = this.appendCommandScopeCopy(
      scope,
      transformPoint,
      transformAngle,
      mirror,
      axisAligned,
    );
    this.selection = new Set(createdGeometry);
    this.constraintSelection.clear();
    this.referenceSelection.clear();
    return createdGeometry.length;
  }

  /**
   * Duplicate one command scope without touching undo or selection. Array
   * commands call this repeatedly to create every copy under one undo entry.
   */
  private appendCommandScopeCopy(
    scope: { geometry: Set<string>; constraints: Set<string> },
    transformPoint: (x: number, y: number) => Point2,
    transformAngle: ((angle: number) => number) | null,
    mirror: boolean,
    axisAligned: boolean,
    orientation: 'keep' | 'swap' | 'drop' = 'keep',
  ): string[] {
    const geometry = this.primitives.filter((primitive) =>
      scope.geometry.has(primitive.id),
    );
    const idMap = new Map<string, string>();
    for (const primitive of geometry) {
      const prefix =
        primitive.type === 'point'
          ? 'p'
          : primitive.type === 'line'
            ? 'l'
            : primitive.type === 'circle'
              ? 'o'
              : primitive.type === 'arc'
                ? 'a'
                : primitive.type === 'ellipse' || primitive.type === 'arc_of_ellipse'
                  ? 'e'
                  : 'k';
      idMap.set(primitive.id, this.nextId(prefix));
    }

    const copied: SketchPrimitive[] = [];
    const transformedPoints = new Map<string, Point2>();
    // Points first: arc mirroring needs their reflected coordinates.
    for (const primitive of geometry) {
      if (primitive.type !== 'point') continue;
      const x = Number((primitive as { x: number }).x);
      const y = Number((primitive as { y: number }).y);
      const point = transformPoint(x, y);
      transformedPoints.set(primitive.id, point);
      const copy = clone(primitive) as unknown as Record<string, unknown>;
      copy.id = idMap.get(primitive.id)!;
      copy.x = point.x;
      copy.y = point.y;
      copy.fixed = false;
      copied.push(copy as unknown as SketchPrimitive);
    }

    for (const primitive of geometry) {
      if (primitive.type === 'point') continue;
      const newId = idMap.get(primitive.id)!;
      if (mirror && primitive.type === 'arc') {
        const arc = clone(primitive) as unknown as Record<string, unknown>;
        const original = primitive as unknown as {
          start_id?: string;
          end_id?: string;
          c_id?: string;
          start_angle?: number;
          end_angle?: number;
        };
        const startId = typeof original.start_id === 'string' ? original.start_id : '';
        const endId = typeof original.end_id === 'string' ? original.end_id : '';
        const centerId = typeof original.c_id === 'string' ? original.c_id : '';
        arc.id = newId;
        this.remapPrimitiveReferences(arc as unknown as SketchPrimitive, idMap);
        const center = transformedPoints.get(centerId);
        if (startId && endId && idMap.has(startId) && idMap.has(endId)) {
          // A reflection reverses the traversal; swap the endpoints so the
          // mirrored arc keeps the same physical span when parameterised CCW.
          arc.start_id = idMap.get(endId)!;
          arc.end_id = idMap.get(startId)!;
          const reflectedStart = transformedPoints.get(endId);
          const reflectedEnd = transformedPoints.get(startId);
          if (center && reflectedStart && reflectedEnd) {
            const start = Math.atan2(
              reflectedStart.y - center.y,
              reflectedStart.x - center.x,
            );
            let end = Math.atan2(
              reflectedEnd.y - center.y,
              reflectedEnd.x - center.x,
            );
            while (end <= start + 1e-12) end += TAU;
            arc.start_angle = normaliseAngle(start);
            arc.end_angle = end;
          }
        } else if (transformAngle) {
          if (typeof original.end_angle === 'number') {
            arc.start_angle = transformAngle(original.end_angle);
          }
          if (typeof original.start_angle === 'number') {
            const start = Number(arc.start_angle ?? 0);
            let end = transformAngle(original.start_angle);
            while (end <= start + 1e-12) end += TAU;
            arc.end_angle = end;
          }
        }
        copied.push(arc as unknown as SketchPrimitive);
      } else if (primitive.type === 'arc' && transformAngle) {
        const arc = clone(primitive) as unknown as Record<string, unknown>;
        const original = primitive as unknown as {
          start_angle?: number;
          end_angle?: number;
        };
        arc.id = newId;
        this.remapPrimitiveReferences(arc as unknown as SketchPrimitive, idMap);
        if (typeof original.start_angle === 'number') {
          arc.start_angle = normaliseAngle(transformAngle(original.start_angle));
        }
        if (typeof original.end_angle === 'number') {
          arc.end_angle = normaliseAngle(transformAngle(original.end_angle));
        }
        copied.push(arc as unknown as SketchPrimitive);
      } else {
        const copy = clone(primitive) as unknown as Record<string, unknown>;
        copy.id = newId;
        this.remapPrimitiveReferences(copy as unknown as SketchPrimitive, idMap);
        copied.push(copy as unknown as SketchPrimitive);
      }
    }

    for (const primitive of this.primitives) {
      if (!scope.constraints.has(primitive.id)) continue;
      if (primitive.type === 'horizontal_l' || primitive.type === 'vertical_l') {
        if ((mirror && !axisAligned) || orientation === 'drop') continue;
      }
      const copy = clone(primitive) as unknown as Record<string, unknown>;
      copy.id = this.nextId('k');
      if (
        orientation === 'swap' &&
        (primitive.type === 'horizontal_l' || primitive.type === 'vertical_l')
      ) {
        copy.type = primitive.type === 'horizontal_l' ? 'vertical_l' : 'horizontal_l';
      }
      this.remapPrimitiveReferences(copy as unknown as SketchPrimitive, idMap);
      const label = copy.label_offset as { x?: unknown; y?: unknown } | undefined;
      if (label && typeof label.x === 'number' && typeof label.y === 'number') {
        const moved = transformPoint(label.x, label.y);
        copy.label_offset = { x: moved.x, y: moved.y };
      }
      copied.push(copy as unknown as SketchPrimitive);
    }

    this.primitives.push(...copied);
    return copied
      .filter((primitive) => !isConstraintType(primitive.type))
      .map((primitive) => primitive.id);
  }

  private finishEditCommand(statusKey: Parameters<typeof t>[0], count: number): void {
    this.editCommand = null;
    this.tool = 'select';
    this.pending = [];
    this.updateToolbar();
    this.invalidate();
    // The solver clears statusMessage while publishing DOF; show the success
    // message only after it has settled.
    void this.solveNow().then((result) => {
      if (!this.isOpen() || !result?.ok) return;
      this.statusMessage = t(statusKey, { count });
      this.updateToolbar();
    });
  }

  /** True when a point is used by geometry other than `exceptId`. */
  private pointUsedByOtherGeometry(pointId: string, exceptId: string): boolean {
    for (const primitive of this.primitives) {
      if (primitive.id === exceptId || !isGeometry(primitive)) continue;
      if (primitive.type === 'line') {
        if (primitive.p1_id === pointId || primitive.p2_id === pointId) return true;
      } else if (primitive.type === 'circle') {
        if (primitive.c_id === pointId) return true;
      } else if (primitive.type === 'arc') {
        if (
          primitive.c_id === pointId ||
          primitive.start_id === pointId ||
          primitive.end_id === pointId
        ) {
          return true;
        }
      } else if (
        primitive.type === 'ellipse' ||
        primitive.type === 'arc_of_ellipse'
      ) {
        const ellipse = primitive as unknown as {
          c_id?: string;
          focus1_id?: string;
          start_id?: string;
          end_id?: string;
        };
        if (
          ellipse.c_id === pointId ||
          ellipse.focus1_id === pointId ||
          ellipse.start_id === pointId ||
          ellipse.end_id === pointId
        ) {
          return true;
        }
      }
    }
    return false;
  }

  private removeOrphanPoint(pointId: string): void {
    const primitive = this.findPoint(pointId);
    if (!primitive) return;
    if (this.isReferenced(pointId)) return;
    this.primitives = this.primitives.filter((item) => item.id !== pointId);
  }

  /**
   * Move the line endpoint nearest to `corner` to `point`. A point shared with
   * other geometry is not moved (that would drag the neighbouring entity too);
   * the trimmed line gets a fresh point instead.
   */
  private replaceLineEndpointNearCorner(
    line: SketchPrimitive,
    corner: Point2,
    point: Point2,
  ): string | null {
    if (line.type !== 'line') return null;
    const start = this.findPoint(String(line.p1_id));
    const end = this.findPoint(String(line.p2_id));
    if (!start || !end) return null;
    const useStart =
      Math.hypot(start.x - corner.x, start.y - corner.y) <=
      Math.hypot(end.x - corner.x, end.y - corner.y);
    const key = useStart ? 'p1_id' : 'p2_id';
    const oldId = String((line as unknown as Record<string, unknown>)[key]);
    if (this.pointUsedByOtherGeometry(oldId, line.id)) {
      const newId = this.addPoint(point.x, point.y);
      (line as unknown as Record<string, unknown>)[key] = newId;
      this.removeOrphanPoint(oldId);
      return newId;
    }
    const oldPoint = this.primitiveOf(oldId);
    if (!oldPoint || oldPoint.type !== 'point') return null;
    oldPoint.x = point.x;
    oldPoint.y = point.y;
    this.removeOrphanPoint(oldId);
    return oldId;
  }

  /** Move an arc endpoint without dragging a shared neighbouring point. */
  private replaceArcEndpoint(
    arc: SketchPrimitive,
    key: 'start_id' | 'end_id',
    point: Point2,
  ): string | null {
    const value = arc as unknown as Record<string, unknown>;
    const oldId = typeof value[key] === 'string' ? String(value[key]) : '';
    if (!oldId) return null;
    if (this.pointUsedByOtherGeometry(oldId, arc.id)) {
      const newId = this.addPoint(point.x, point.y);
      value[key] = newId;
      this.removeOrphanPoint(oldId);
      return newId;
    }
    const oldPoint = this.primitiveOf(oldId);
    if (!oldPoint || oldPoint.type !== 'point') return null;
    oldPoint.x = point.x;
    oldPoint.y = point.y;
    this.removeOrphanPoint(oldId);
    return oldId;
  }

  /**
   * Chamfer or round two adjacent/sketch-intersecting lines at their corner.
   * The corner is the infinite-line intersection nearest the selected lines'
   * endpoints. Geometry is edited directly (no solver movement) and the
   * diagnostics are refreshed without applying the solution.
   */
  private applyCornerModifier(kind: 'fillet' | 'chamfer'): void {
    if (!this.isOpen()) return;
    const selected = this.selectedPrimitives();
    if (
      selected.length !== 2 ||
      selected.some((primitive) => primitive.type !== 'line') ||
      this.constraintSelection.size > 0
    ) {
      this.fail('sketch.error.cornerSelection');
      return;
    }
    const [lineA, lineB] = selected;
    const a1 = this.findPoint(String((lineA as { p1_id: string }).p1_id));
    const a2 = this.findPoint(String((lineA as { p2_id: string }).p2_id));
    const b1 = this.findPoint(String((lineB as { p1_id: string }).p1_id));
    const b2 = this.findPoint(String((lineB as { p2_id: string }).p2_id));
    if (!a1 || !a2 || !b1 || !b2) return;
    const hit = lineLineIntersection(
      { x: a1.x, y: a1.y },
      { x: a2.x, y: a2.y },
      { x: b1.x, y: b1.y },
      { x: b2.x, y: b2.y },
      { infiniteA: true, infiniteB: true },
    );
    if (!hit) {
      this.fail('sketch.error.cornerParallel');
      return;
    }
    const corner = { x: hit.point.x, y: hit.point.y };
    const nearA = Math.hypot(a1.x - corner.x, a1.y - corner.y) <= Math.hypot(a2.x - corner.x, a2.y - corner.y) ? a1 : a2;
    const farA = nearA === a1 ? a2 : a1;
    const nearB = Math.hypot(b1.x - corner.x, b1.y - corner.y) <= Math.hypot(b2.x - corner.x, b2.y - corner.y) ? b1 : b2;
    const farB = nearB === b1 ? b2 : b1;
    const lengthA = Math.hypot(farA.x - corner.x, farA.y - corner.y);
    const lengthB = Math.hypot(farB.x - corner.x, farB.y - corner.y);
    if (lengthA < 1e-6 || lengthB < 1e-6) {
      this.fail('sketch.error.cornerSelection');
      return;
    }
    const ua = { x: (farA.x - corner.x) / lengthA, y: (farA.y - corner.y) / lengthA };
    const ub = { x: (farB.x - corner.x) / lengthB, y: (farB.y - corner.y) / lengthB };
    const dot = Math.max(-1, Math.min(1, ua.x * ub.x + ua.y * ub.y));
    const angle = Math.acos(dot);
    if (angle < 1e-3 || angle > Math.PI - 1e-3) {
      this.fail('sketch.error.cornerParallel');
      return;
    }
    const value = Number(this.filletRadiusInput.value);
    if (!Number.isFinite(value) || value <= 1e-6) {
      this.fail('sketch.error.cornerValue');
      return;
    }
    let pointA: Point2;
    let pointB: Point2;
    let center: Point2 | null = null;
    let tangentDistance = value;
    if (kind === 'fillet') {
      tangentDistance = value / Math.tan(angle / 2);
      if (
        tangentDistance > lengthA - 1e-6 ||
        tangentDistance > lengthB - 1e-6
      ) {
        this.fail('sketch.error.cornerTooLarge');
        return;
      }
      const bx = ua.x + ub.x;
      const by = ua.y + ub.y;
      const blen = Math.hypot(bx, by);
      if (blen < 1e-6) {
        this.fail('sketch.error.cornerParallel');
        return;
      }
      center = {
        x: corner.x + (bx / blen) * (value / Math.sin(angle / 2)),
        y: corner.y + (by / blen) * (value / Math.sin(angle / 2)),
      };
    } else if (
      value > lengthA - 1e-6 ||
      value > lengthB - 1e-6
    ) {
      this.fail('sketch.error.cornerTooLarge');
      return;
    }
    pointA = { x: corner.x + ua.x * tangentDistance, y: corner.y + ua.y * tangentDistance };
    pointB = { x: corner.x + ub.x * tangentDistance, y: corner.y + ub.y * tangentDistance };

    this.prepareCommand();
    this.pushUndo();
    const construction = lineA.construction ? { construction: true } : {};
    const pointAId = this.replaceLineEndpointNearCorner(lineA, corner, pointA);
    const pointBId = this.replaceLineEndpointNearCorner(lineB, corner, pointB);
    if (!pointAId || !pointBId) {
      this.undoStack.pop();
      this.fail('sketch.error.cornerSelection');
      return;
    }
    let createdId = '';
    if (kind === 'fillet' && center) {
      const centerId = this.addPoint(center.x, center.y);
      const rawStart = Math.atan2(pointA.y - center.y, pointA.x - center.x);
      const rawEnd = Math.atan2(pointB.y - center.y, pointB.x - center.x);
      let start = normaliseAngle(rawStart);
      let end = normaliseAngle(rawEnd);
      if (arcSpan(start, end) > Math.PI + 1e-6) {
        [start, end] = [end, start];
      }
      createdId = this.nextId('a');
      this.primitives.push({
        id: createdId,
        type: 'arc',
        c_id: centerId,
        radius: value,
        start_angle: start,
        end_angle: end,
        start_id: pointAId,
        end_id: pointBId,
        ...construction,
      });
      this.addConstraintPrimitive({ type: 'arc_rules', a_id: createdId });
    } else {
      createdId = this.nextId('l');
      this.primitives.push({
        id: createdId,
        type: 'line',
        p1_id: pointAId,
        p2_id: pointBId,
        ...construction,
      });
    }
    this.selection = new Set([createdId]);
    this.constraintSelection.clear();
    this.statusMessage = t(
      kind === 'fillet' ? 'sketch.filletApplied' : 'sketch.chamferApplied',
    );
    this.updateToolbar();
    this.invalidate();
    this.options?.onLog?.(
      'info',
      `${kind === 'fillet' ? 'Filleted' : 'Chamfered'} corner ${lineA.id}/${lineB.id}`,
    );
    void this.refreshSolverDiagnostics();
  }

  // ---------- constraints and dimensions ----------

  private selectedPrimitives(): SketchPrimitive[] {
    return this.primitives.filter((primitive) => this.selection.has(primitive.id));
  }

  /**
   * Temporary fixed anchors that keep existing sketch geometry exactly where
   * the user drew it while a new constraint is checked/applied. When `freeIds`
   * names the entities involved in the new constraint, unrelated geometry is
   * anchored while those entities may move to satisfy it.
   */
  private preservationAnchors(freeIds: Set<string> = new Set()): SketchPrimitive[] {
    const temporary: SketchPrimitive[] = [];
    this.primitives.forEach((item, index) => {
      if (item.type === 'point') {
        if (item.fixed || freeIds.has(item.id)) return;
        const anchorId = `__preserve_point_${index}`;
        temporary.push({
          id: anchorId,
          type: 'point',
          x: item.x,
          y: item.y,
          fixed: true,
        });
        temporary.push({
          id: `__preserve_coincident_${index}`,
          type: 'p2p_coincident',
          p1_id: item.id,
          p2_id: anchorId,
          temporary: true,
        });
      } else if (item.type === 'circle') {
        if (freeIds.has(item.id)) return;
        temporary.push({
          id: `__preserve_circle_radius_${index}`,
          type: 'circle_radius',
          c_id: item.id,
          radius: item.radius,
          temporary: true,
        });
      } else if (item.type === 'arc') {
        if (freeIds.has(item.id)) return;
        temporary.push({
          id: `__preserve_arc_radius_${index}`,
          type: 'arc_radius',
          a_id: item.id,
          radius: item.radius,
          temporary: true,
        });
      }
    });
    return temporary;
  }

  /** True when the current geometry already satisfies the new constraint. */
  private async constraintPreservesGeometry(
    constraint: SketchPrimitive,
    freeIds: Set<string>,
  ): Promise<boolean> {
    try {
      const result = await solveSketch(
        [...this.primitives, constraint],
        this.preservationAnchors(freeIds),
      );
      // Anchored constraints commonly look redundant; only a real conflict or
      // a numerical failure means the current geometry must change.
      return result.status !== 'failed' && result.conflicting === 0;
    } catch {
      return false;
    }
  }

  /** Selected entities plus the point dependencies they own. */
  private constraintFreeIds(items: SketchPrimitive[]): Set<string> {
    const free = new Set(items.map((item) => item.id));
    for (const item of items) {
      if (item.type === 'line') {
        free.add(String((item as { p1_id: string }).p1_id));
        free.add(String((item as { p2_id: string }).p2_id));
      } else if (item.type === 'circle' || item.type === 'arc') {
        free.add(String((item as { c_id: string }).c_id));
      }
    }
    return free;
  }

  /** Entities a dimension is allowed to move when its value is edited. */
  private dimensionFreeIds(constraint: SketchPrimitive): Set<string> {
    const free = new Set<string>([constraint.id]);
    const addPoint = (id: unknown): void => {
      if (typeof id === 'string') free.add(id);
    };
    const addLine = (id: unknown): void => {
      if (typeof id !== 'string') return;
      free.add(id);
      const line = this.primitives.find((item) => item.id === id);
      if (line?.type === 'line') {
        addPoint((line as { p1_id: string }).p1_id);
        addPoint((line as { p2_id: string }).p2_id);
      }
    };
    const addRound = (id: unknown): void => {
      if (typeof id !== 'string') return;
      free.add(id);
      const round = this.primitives.find((item) => item.id === id);
      if (round?.type === 'circle' || round?.type === 'arc') {
        addPoint((round as { c_id: string }).c_id);
      }
      if (round?.type === 'arc') {
        addPoint((round as { start_id: string }).start_id);
        addPoint((round as { end_id: string }).end_id);
      }
    };
    const record = constraint as unknown as Record<string, unknown>;
    switch (constraint.type) {
      case 'p2p_distance':
        addPoint(record.p1_id);
        addPoint(record.p2_id);
        break;
      case 'p2l_distance':
        addPoint(record.p_id);
        addLine(record.l_id);
        break;
      case 'circle_radius':
        addRound(record.c_id);
        break;
      case 'arc_radius':
        addRound(record.a_id);
        break;
      case 'l2l_angle_ll':
        addLine(record.l1_id);
        addLine(record.l2_id);
        break;
      default:
        break;
    }
    return free;
  }

  /**
   * Apply an edited dimension value. Unrelated geometry stays anchored; if the
   * constrained entities cannot satisfy the new value with everything else
   * held still, fall back to a normal solve so the dimension still drives the
   * sketch through its constraint chain.
   */
  private async solveEditedDimension(constraint: SketchPrimitive): Promise<void> {
    const result = await this.solveNow(
      this.preservationAnchors(this.dimensionFreeIds(constraint)),
    );
    // Redundant diagnostics caused by the anchors are harmless; only a real
    // conflict or a failed solve needs the whole system to be released.
    if (result && (result.status === 'failed' || result.conflicting > 0)) {
      await this.solveNow();
    } else {
      await this.refreshSolverDiagnostics();
    }
  }

  private async applyConstraint(action: SketchConstraintAction): Promise<void> {
    // A constraint action edits the current selection: leave any half-finished
    // placement tool so the next click selects instead of drawing.
    this.prepareCommand();
    if (!this.canApplyConstraint(action)) {
      this.fail('sketch.error.selection');
      return;
    }
    const items = this.selectedPrimitives();
    const points = items.filter((primitive) => primitive.type === 'point');
    const lines = items.filter((primitive) => primitive.type === 'line');
    const circles = items.filter((primitive) => primitive.type === 'circle');
    const arcs = items.filter((primitive) => primitive.type === 'arc');

    if (action === 'fix') {
      const targets: SketchPrimitive[] = points.length > 0 ? [...points] : [];
      if (targets.length === 0 && lines.length > 0) {
        for (const line of lines) {
          const start = this.findPoint(String(line.p1_id));
          const end = this.findPoint(String(line.p2_id));
          const startPrimitive = start ? this.primitiveOf(start.id) : null;
          const endPrimitive = end ? this.primitiveOf(end.id) : null;
          if (startPrimitive) targets.push(startPrimitive);
          if (endPrimitive) targets.push(endPrimitive);
        }
      }
      if (targets.length === 0) return this.fail('sketch.error.fixSelection');
      this.pushUndo();
      const fixed = targets.every((item) => (item as { fixed?: boolean }).fixed);
      for (const item of targets) (item as { fixed?: boolean }).fixed = !fixed;
      // Fixing/unfixing is a selection state change, not a request to move the
      // rest of the sketch; keep every other solved coordinate in place.
      await this.solveNow(this.preservationAnchors());
      await this.refreshSolverDiagnostics();
      return;
    }

    let constraint: Record<string, unknown> | null = null;
    let required = 2;
    if (action === 'coincident') {
      if (points.length === 2) {
        constraint = { type: 'p2p_coincident', p1_id: points[0].id, p2_id: points[1].id };
      }
    } else if (action === 'horizontal' || action === 'vertical') {
      required = 1;
      if (lines.length === 1) {
        constraint = {
          type: action === 'horizontal' ? 'horizontal_l' : 'vertical_l',
          l_id: lines[0].id,
        };
      } else if (points.length === 2) {
        constraint = {
          type: action === 'horizontal' ? 'horizontal_pp' : 'vertical_pp',
          p1_id: points[0].id,
          p2_id: points[1].id,
        };
      }
    } else if (action === 'parallel' || action === 'perpendicular') {
      if (lines.length === 2) {
        constraint = {
          type: action === 'parallel' ? 'parallel' : 'perpendicular_ll',
          l1_id: lines[0].id,
          l2_id: lines[1].id,
        };
      }
    } else if (action === 'equal') {
      if (lines.length === 2) {
        constraint = { type: 'equal_length', l1_id: lines[0].id, l2_id: lines[1].id };
      } else if (circles.length === 2) {
        constraint = {
          type: 'equal_radius_cc',
          c1_id: circles[0].id,
          c2_id: circles[1].id,
        };
      } else if (arcs.length === 2) {
        constraint = {
          type: 'equal_radius_aa',
          a1_id: arcs[0].id,
          a2_id: arcs[1].id,
        };
      } else if (circles.length === 1 && arcs.length === 1) {
        constraint = {
          type: 'equal_radius_ca',
          c1_id: circles[0].id,
          a2_id: arcs[0].id,
        };
      }
    } else if (action === 'tangent') {
      if (lines.length === 1 && circles.length === 1) {
        constraint = { type: 'tangent_lc', l_id: lines[0].id, c_id: circles[0].id };
      } else if (lines.length === 1 && arcs.length === 1) {
        constraint = { type: 'tangent_la', l_id: lines[0].id, a_id: arcs[0].id };
      } else if (circles.length === 2) {
        constraint = {
          type: 'tangent_cc',
          c1_id: circles[0].id,
          c2_id: circles[1].id,
        };
      } else if (arcs.length === 2) {
        constraint = { type: 'tangent_aa', a1_id: arcs[0].id, a2_id: arcs[1].id };
      } else if (circles.length === 1 && arcs.length === 1) {
        constraint = { type: 'tangent_ca', c_id: circles[0].id, a_id: arcs[0].id };
      }
    } else if (action === 'concentric') {
      const round = [...circles, ...arcs];
      if (round.length === 2) {
        const c1 = this.findPoint(String((round[0] as { c_id: string }).c_id));
        const c2 = this.findPoint(String((round[1] as { c_id: string }).c_id));
        if (c1 && c2) {
          constraint = { type: 'p2p_coincident', p1_id: c1.id, p2_id: c2.id };
        }
      }
    } else if (action === 'pointOn') {
      if (points.length === 1) {
        if (lines.length === 1) {
          constraint = {
            type: 'point_on_line_pl',
            p_id: points[0].id,
            l_id: lines[0].id,
          };
        } else if (circles.length === 1) {
          constraint = {
            type: 'point_on_circle',
            p_id: points[0].id,
            c_id: circles[0].id,
          };
        } else if (arcs.length === 1) {
          constraint = { type: 'point_on_arc', p_id: points[0].id, a_id: arcs[0].id };
        }
      }
    }

    if (!constraint || items.length < required) {
      this.fail('sketch.error.selection');
      return;
    }

    const before = clone(this.primitives);
    const redo = this.redoStack;
    this.pushUndo();
    const id = this.addConstraintPrimitive(constraint);
    const newConstraint = this.primitives.find((item) => item.id === id);
    if (!newConstraint) return;

    // First ask whether the current drawing already satisfies the constraint.
    // If it does, keep every drawn coordinate exactly as-is. Only a genuinely
    // violated constraint is allowed to move the involved geometry.
    if (await this.constraintPreservesGeometry(newConstraint, new Set())) {
      const diagnostics = await this.refreshSolverDiagnostics();
      if (!diagnostics || !diagnostics.ok) {
        this.rejectConstraint(diagnostics, before, action, redo);
        return;
      }
      this.constraintSelection = new Set([id]);
      this.selection.clear();
      this.statusMessage = null;
      this.updateToolbar();
      this.invalidate();
      return;
    }

    const withConstraint = clone(this.primitives);
    // Point-on-object moves the point, not the target. Concentric moves the
    // centres but keeps the radii; other constraints free every selected
    // entity (including the parameters they actually constrain).
    const freeIds =
      action === 'pointOn' && points.length === 1
        ? new Set([points[0].id])
        : action === 'concentric'
          ? new Set(
              [...circles, ...arcs]
                .map((round) => String((round as { c_id: string }).c_id))
                .filter(Boolean),
            )
          : action === 'equal' && lines.length === 0 && circles.length + arcs.length === 2
            ? new Set([...circles, ...arcs].map((round) => round.id))
            : this.constraintFreeIds(items);
    const anchors = this.preservationAnchors(freeIds);
    let result = await this.solveNow(anchors);
    if (result && (result.status === 'failed' || result.conflicting > 0)) {
      // Even the partial solve could not satisfy the constraint without
      // disturbing unrelated geometry; release the anchors and solve normally.
      // Redundancy alone is expected from the temporary anchors and is not a
      // reason to let unrelated geometry move.
      this.primitives = clone(withConstraint);
      result = await this.solveNow();
    }
    if (result && !result.ok) {
      this.rejectConstraint(result, before, action, redo);
      return;
    }
    const diagnostics = await this.refreshSolverDiagnostics();
    if (!diagnostics || !diagnostics.ok) {
      this.rejectConstraint(diagnostics ?? result, before, action, redo);
      return;
    }
    if (this.hasDegenerateGeometry()) {
      this.rejectDegenerate(before, action, redo);
      return;
    }
    this.constraintSelection = new Set([id]);
    this.selection.clear();
    this.statusMessage = null;
    this.updateToolbar();
    this.invalidate();
  }

  private async applyDimension(action: SketchDimensionAction): Promise<void> {
    this.prepareCommand();
    if (!this.canApplyDimension(action)) {
      this.fail('sketch.error.selection');
      return;
    }
    const items = this.selectedPrimitives();
    const points = items.filter((primitive) => primitive.type === 'point');
    const circles = items.filter((primitive) => primitive.type === 'circle');
    const arcs = items.filter((primitive) => primitive.type === 'arc');
    const lines = items.filter((primitive) => primitive.type === 'line');
    const totalSelection = items.length;

    let constraint: Record<string, unknown> | null = null;
    if (action === 'distance' && lines.length === 1 && totalSelection === 1) {
      const line = lines[0] as unknown as { p1_id?: string; p2_id?: string };
      const start = this.findPoint(String(line.p1_id ?? ''));
      const end = this.findPoint(String(line.p2_id ?? ''));
      if (start && end) {
        const distance = Math.hypot(start.x - end.x, start.y - end.y);
        if (distance > 1e-9) {
          constraint = {
            type: 'p2p_distance',
            p1_id: line.p1_id,
            p2_id: line.p2_id,
            distance,
          };
        }
      }
    } else if (action === 'distance' && points.length === 2) {
      const distance = Math.hypot(
        (points[0] as { x: number }).x - (points[1] as { x: number }).x,
        (points[0] as { y: number }).y - (points[1] as { y: number }).y,
      );
      constraint = {
        type: 'p2p_distance',
        p1_id: points[0].id,
        p2_id: points[1].id,
        distance,
      };
    } else if (action === 'distance' && points.length === 1 && lines.length === 1) {
      const distance = this.pointLineDistance(points[0], lines[0]);
      if (distance !== null && distance > 1e-9) {
        constraint = {
          type: 'p2l_distance',
          p_id: points[0].id,
          l_id: lines[0].id,
          distance,
        };
      }
    } else if (action === 'radius' && circles.length === 1) {
      constraint = {
        type: 'circle_radius',
        c_id: circles[0].id,
        radius: (circles[0] as { radius: number }).radius,
      };
    } else if (action === 'radius' && arcs.length === 1) {
      constraint = {
        type: 'arc_radius',
        a_id: arcs[0].id,
        radius: (arcs[0] as { radius: number }).radius,
      };
    } else if (action === 'angle' && lines.length === 2) {
      const angle = this.lineAngle(lines[0], lines[1]);
      constraint = {
        type: 'l2l_angle_ll',
        l1_id: lines[0].id,
        l2_id: lines[1].id,
        angle,
      };
    }

    if (!constraint) {
      this.fail('sketch.error.selection');
      return;
    }
    // Dimensions are created from the measured current value. Adding one must
    // not move the drawing; the solver runs when the user edits the value.
    const before = clone(this.primitives);
    const redo = this.redoStack;
    this.pushUndo();
    const id = this.addConstraintPrimitive(constraint);
    const diagnostics = await this.refreshSolverDiagnostics();
    if (!diagnostics || !diagnostics.ok) {
      this.rejectConstraint(diagnostics, before, action, redo);
      return;
    }
    this.constraintSelection = new Set([id]);
    this.selection.clear();
    this.statusMessage = null;
    this.updateToolbar();
    this.invalidate();
    // SolidWorks/Onshape-style flow: the value field opens immediately with
    // the measured value selected, so the user can type a driving value.
    this.beginValueEditor(id);
  }

  private lineAngle(a: SketchPrimitive, b: SketchPrimitive): number {
    const a1 = this.findPoint(String((a as { p1_id: string }).p1_id));
    const a2 = this.findPoint(String((a as { p2_id: string }).p2_id));
    const b1 = this.findPoint(String((b as { p1_id: string }).p1_id));
    const b2 = this.findPoint(String((b as { p2_id: string }).p2_id));
    if (!a1 || !a2 || !b1 || !b2) return 0;
    const angleA = Math.atan2(a2.y - a1.y, a2.x - a1.x);
    const angleB = Math.atan2(b2.y - b1.y, b2.x - b1.x);
    // The angle between two lines is defined on [0, π); obtuse angles must not
    // be folded onto their acute complement.
    return Math.abs(angleA - angleB) % Math.PI;
  }

  /** Perpendicular distance from a point primitive to a line primitive. */
  private pointLineDistance(
    point: SketchPrimitive,
    line: SketchPrimitive,
  ): number | null {
    const start = this.findPoint(String((line as { p1_id: string }).p1_id));
    const end = this.findPoint(String((line as { p2_id: string }).p2_id));
    if (!start || !end || point.type !== 'point') return null;
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const length = Math.hypot(dx, dy);
    if (length < 1e-9) return null;
    // PlaneGCS constrains the distance to the infinite line; use the same
    // perpendicular distance as the initial value.
    return Math.abs((point.x - start.x) * dy - (point.y - start.y) * dx) / length;
  }

// ---------- trim / extend ----------

  private cuttersFor(
    excludeId: string,
  ): {
    segments: Array<{ a: Point2; b: Point2 }>;
    circles: Array<{
      center: Point2;
      radius: number;
      start: number | null;
      end: number | null;
    }>;
  } {
    const segments: Array<{ a: Point2; b: Point2 }> = [];
    const circles: Array<{
      center: Point2;
      radius: number;
      start: number | null;
      end: number | null;
    }> = [];
    for (const primitive of this.primitives) {
      if (primitive.id === excludeId || !isGeometry(primitive)) continue;
      if (primitive.type === 'line') {
        const a = this.findPoint(String(primitive.p1_id));
        const b = this.findPoint(String(primitive.p2_id));
        if (a && b) segments.push({ a: { x: a.x, y: a.y }, b: { x: b.x, y: b.y } });
      } else if (primitive.type === 'circle') {
        const center = this.findPoint(String(primitive.c_id));
        if (center) {
          circles.push({
            center: { x: center.x, y: center.y },
            radius: primitive.radius,
            start: null,
            end: null,
          });
        }
      } else if (primitive.type === 'arc') {
        const center = this.findPoint(String(primitive.c_id));
        if (center) {
          circles.push({
            center: { x: center.x, y: center.y },
            radius: primitive.radius,
            start: Number(primitive.start_angle),
            end: Number(primitive.end_angle),
          });
        }
      }
    }
    // Projected model edges are valid boundaries too; they are not modified.
    if (this.showReferences) {
      for (const reference of this.references) {
        const points = reference.points;
        for (let index = 0; index + 3 < points.length; index += 2) {
          segments.push({
            a: { x: points[index], y: points[index + 1] },
            b: { x: points[index + 2], y: points[index + 3] },
          });
        }
      }
    }
    return { segments, circles };
  }

  private lineCutParameters(
    a: Point2,
    b: Point2,
    cutters: ReturnType<SketchEditor['cuttersFor']>,
  ): number[] {
    const result: number[] = [];
    for (const segment of cutters.segments) {
      const hit = lineLineIntersection(a, b, segment.a, segment.b);
      if (hit && hit.t > 1e-5 && hit.t < 1 - 1e-5) result.push(hit.t);
    }
    for (const circle of cutters.circles) {
      for (const hit of lineCircleIntersections(a, b, circle.center, circle.radius)) {
        if (hit.t <= 1e-5 || hit.t >= 1 - 1e-5) continue;
        if (circle.start !== null && circle.end !== null) {
          const angle = Math.atan2(
            hit.point.y - circle.center.y,
            hit.point.x - circle.center.x,
          );
          if (!angleInArc(angle, circle.start, circle.end)) continue;
        }
        result.push(hit.t);
      }
    }
    return uniqueSorted(result);
  }

  private roundCutAngles(
    center: Point2,
    radius: number,
    targetStart: number | null,
    targetEnd: number | null,
    cutters: ReturnType<SketchEditor['cuttersFor']>,
  ): number[] {
    const angles: number[] = [];
    const accept = (point: Point2): void => {
      const angle = Math.atan2(point.y - center.y, point.x - center.x);
      if (
        targetStart !== null &&
        targetEnd !== null &&
        !angleInArc(angle, targetStart, targetEnd)
      ) {
        return;
      }
      angles.push(normaliseAngle(angle));
    };
    for (const circle of cutters.circles) {
      const points = circleCircleIntersections(
        center,
        radius,
        circle.center,
        circle.radius,
      );
      for (const point of points) {
        if (circle.start !== null && circle.end !== null) {
          const angle = Math.atan2(
            point.y - circle.center.y,
            point.x - circle.center.x,
          );
          if (!angleInArc(angle, circle.start, circle.end)) continue;
        }
        accept(point);
      }
    }
    for (const segment of cutters.segments) {
      for (const hit of lineCircleIntersections(
        segment.a,
        segment.b,
        center,
        radius,
      )) {
        accept(hit.point);
      }
    }
    // Near-tangent intersections can come back as two numerically distinct
    // angles. Collapse them to one contact so trim treats it as a tangency.
    return uniqueAngles(angles, 1e-3);
  }

  private trimAt(sketch: Point2): void {
    const hit = this.hitPrimitive(sketch, true);
    if (!hit) {
      this.fail('sketch.error.trimMiss');
      return;
    }
    const primitive = this.primitiveOf(hit.id);
    if (!primitive) return;
    if (primitive.type === 'line') {
      this.trimLine(primitive, sketch);
    } else if (primitive.type === 'circle' || primitive.type === 'arc') {
      this.trimRound(primitive, sketch);
    }
  }

  private trimLine(line: SketchPrimitive, click: Point2): void {
    const start = this.findPoint(String((line as { p1_id: string }).p1_id));
    const end = this.findPoint(String((line as { p2_id: string }).p2_id));
    if (!start || !end) return;
    const a = { x: start.x, y: start.y };
    const b = { x: end.x, y: end.y };
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lengthSq = dx * dx + dy * dy;
    if (lengthSq < 1e-12) return;
    let clickT = ((click.x - a.x) * dx + (click.y - a.y) * dy) / lengthSq;
    clickT = Math.max(0, Math.min(1, clickT));
    const cuts = this.lineCutParameters(
      a,
      b,
      this.cuttersFor(line.id),
    );
    this.pushUndo();
    if (cuts.length === 0) {
      // Nothing crosses the line, so trimming removes the whole entity.
      this.removeEntities([line.id]);
      this.selection.clear();
      this.constraintSelection.clear();
      this.updateToolbar();
      void this.refreshSolverDiagnostics();
      return;
    }
    let index = 0;
    while (index < cuts.length && cuts[index] < clickT) index += 1;
    const left = index > 0 ? cuts[index - 1] : null;
    const right = index < cuts.length ? cuts[index] : null;
    const pointAt = (t: number): Point2 => ({
      x: a.x + dx * t,
      y: a.y + dy * t,
    });
    if (left === null && right !== null) {
      this.replaceLineEndpointNearCorner(line, a, pointAt(right));
    } else if (left !== null && right === null) {
      this.replaceLineEndpointNearCorner(line, b, pointAt(left));
    } else if (left !== null && right !== null) {
      const cutLeft = this.addPoint(pointAt(left).x, pointAt(left).y);
      const cutRight = this.addPoint(pointAt(right).x, pointAt(right).y);
      const firstId = this.nextId('l');
      const secondId = this.nextId('l');
      const construction = (line as { construction?: boolean }).construction
        ? { construction: true }
        : {};
      this.primitives.push({
        id: firstId,
        type: 'line',
        p1_id: String((line as { p1_id: string }).p1_id),
        p2_id: cutLeft,
        ...construction,
      });
      this.primitives.push({
        id: secondId,
        type: 'line',
        p1_id: cutRight,
        p2_id: String((line as { p2_id: string }).p2_id),
        ...construction,
      });
      this.removeEntities([line.id]);
      this.selection = new Set([firstId, secondId]);
    }
    this.constraintSelection.clear();
    this.statusMessage = null;
    this.updateToolbar();
    void this.refreshSolverDiagnostics();
  }

  private trimRound(primitive: SketchPrimitive, click: Point2): void {
    const center = this.findPoint(String((primitive as { c_id: string }).c_id));
    if (!center) return;
    const targetCenter = { x: center.x, y: center.y };
    const radius = (primitive as { radius: number }).radius;
    const isArc = primitive.type === 'arc';
    const startAngle = isArc ? Number((primitive as { start_angle: number }).start_angle) : null;
    const endAngle = isArc ? Number((primitive as { end_angle: number }).end_angle) : null;
    const clickAngle = normaliseAngle(
      Math.atan2(click.y - center.y, click.x - center.x),
    );
    const cutters = this.cuttersFor(primitive.id);
    let angles = this.roundCutAngles(
      targetCenter,
      radius,
      startAngle,
      endAngle,
      cutters,
    );
    if (isArc && startAngle !== null && endAngle !== null) {
      const span = arcSpan(startAngle, endAngle);
      angles = angles
        .map((angle) => ({
          angle,
          u: normaliseAngle(angle - startAngle),
        }))
        .filter((entry) => entry.u > 1e-6 && entry.u < span - 1e-6)
        .map((entry) => entry.angle);
    }
    this.pushUndo();
    if (angles.length === 0) {
      this.removeEntities([primitive.id]);
      this.selection.clear();
      this.constraintSelection.clear();
      this.updateToolbar();
      void this.refreshSolverDiagnostics();
      return;
    }
    const pointOn = (angle: number): Point2 => ({
      x: center.x + Math.cos(angle) * radius,
      y: center.y + Math.sin(angle) * radius,
    });

    if (!isArc && angles.length === 1) {
      // A tangent line touches a full circle at one point. Treat the clicked
      // position as the second seam so the circle becomes an arc instead of
      // being deleted (the previous behaviour when no cut was detected).
      const cut = angles[0];
      const delta = normaliseAngle(clickAngle - cut);
      const removedSpan = Math.min(delta, Math.PI * 2 - delta);
      if (removedSpan < 1e-6) {
        this.undoStack.pop();
        this.fail('sketch.error.trimBoundary');
        return;
      }
      const start = delta <= Math.PI ? clickAngle : cut;
      const end = start + Math.PI * 2 - removedSpan;
      const startPoint = this.addPoint(pointOn(start).x, pointOn(start).y);
      const endPoint = this.addPoint(pointOn(end).x, pointOn(end).y);
      const arcId = this.nextId('a');
      this.primitives.push({
        id: arcId,
        type: 'arc',
        c_id: String((primitive as { c_id: string }).c_id),
        radius,
        start_angle: start,
        end_angle: end,
        start_id: startPoint,
        end_id: endPoint,
        ...((primitive as { construction?: boolean }).construction
          ? { construction: true }
          : {}),
      });
      this.addConstraintPrimitive({ type: 'arc_rules', a_id: arcId });
      this.removeEntities([primitive.id]);
      this.selection = new Set([arcId]);
      this.constraintSelection.clear();
      this.statusMessage = null;
      this.updateToolbar();
      void this.refreshSolverDiagnostics();
      return;
    }

    if (!isArc && angles.length < 2) {
      this.undoStack.pop();
      this.fail('sketch.error.trimBoundary');
      return;
    }

    if (!isArc) {
      const sorted = [...angles].sort((left, right) => left - right);
      let index = 0;
      while (index < sorted.length && sorted[index] < clickAngle) index += 1;
      const next = sorted[index % sorted.length];
      const previous = sorted[(index - 1 + sorted.length) % sorted.length];
      const end = previous <= next ? previous + Math.PI * 2 : previous;
      const startPoint = this.addPoint(pointOn(next).x, pointOn(next).y);
      const endPoint = this.addPoint(pointOn(end).x, pointOn(end).y);
      const arcId = this.nextId('a');
      this.primitives.push({
        id: arcId,
        type: 'arc',
        c_id: String((primitive as { c_id: string }).c_id),
        radius,
        start_angle: next,
        end_angle: end,
        start_id: startPoint,
        end_id: endPoint,
        ...((primitive as { construction?: boolean }).construction
          ? { construction: true }
          : {}),
      });
      this.addConstraintPrimitive({ type: 'arc_rules', a_id: arcId });
      this.removeEntities([primitive.id]);
      this.selection = new Set([arcId]);
      this.constraintSelection.clear();
      this.statusMessage = null;
      this.updateToolbar();
      void this.refreshSolverDiagnostics();
      return;
    }

    if (startAngle === null || endAngle === null) return;
    const span = arcSpan(startAngle, endAngle);
    const clickU = normaliseAngle(clickAngle - startAngle);
    const sorted = [...angles].sort((left, right) => left - right);
    let index = 0;
    while (index < sorted.length && sorted[index] < clickAngle) index += 1;
    const left = index > 0 ? sorted[index - 1] : null;
    const right = index < sorted.length ? sorted[index] : null;
    const leftU = left === null ? null : normaliseAngle(left - startAngle);
    const rightU = right === null ? null : normaliseAngle(right - startAngle);
    const inMiddle =
      leftU !== null &&
      rightU !== null &&
      leftU < clickU &&
      clickU < rightU &&
      rightU < span;

    const moveStart = (angle: number): void => {
      this.replaceArcEndpoint(primitive, 'start_id', pointOn(angle));
      (primitive as unknown as Record<string, unknown>).start_angle = angle;
      (primitive as unknown as Record<string, unknown>).end_angle =
        endAngle <= angle ? endAngle + Math.PI * 2 : endAngle;
    };
    const moveEnd = (angle: number): void => {
      this.replaceArcEndpoint(primitive, 'end_id', pointOn(angle));
      (primitive as unknown as Record<string, unknown>).end_angle =
        angle <= startAngle ? angle + Math.PI * 2 : angle;
    };

    if (inMiddle) {
      const cutLeft = left as number;
      const cutRight = right as number;
      moveEnd(cutLeft);
      const startPoint = this.addPoint(pointOn(cutRight).x, pointOn(cutRight).y);
      const endPoint = this.addPoint(pointOn(endAngle).x, pointOn(endAngle).y);
      const newId = this.nextId('a');
      this.primitives.push({
        id: newId,
        type: 'arc',
        c_id: String((primitive as { c_id: string }).c_id),
        radius,
        start_angle: cutRight,
        end_angle: endAngle <= cutRight ? endAngle + Math.PI * 2 : endAngle,
        start_id: startPoint,
        end_id: endPoint,
        ...((primitive as { construction?: boolean }).construction
          ? { construction: true }
          : {}),
      });
      this.addConstraintPrimitive({ type: 'arc_rules', a_id: newId });
      this.selection = new Set([newId]);
    } else if (left === null && right !== null) {
      moveStart(right);
    } else if (left !== null && right === null) {
      moveEnd(left);
    } else if (left !== null && right !== null) {
      // Click outside the arc span: remove the nearest end portion.
      if (clickU < leftU!) moveStart(left);
      else moveEnd(right);
    }
    this.constraintSelection.clear();
    this.statusMessage = null;
    this.updateToolbar();
    void this.refreshSolverDiagnostics();
  }

  private extendAt(sketch: Point2): void {
    const hit = this.hitPrimitive(sketch);
    let primitive =
      hit && (hit.type === 'line' || hit.type === 'arc')
        ? this.primitiveOf(hit.id)
        : null;
    if (!primitive) {
      // Clicking just outside the end of a line/arc still picks that endpoint,
      // which is how CAD users expect Extend to work.
      primitive = this.nearestExtendableEndpoint(sketch);
    }
    if (!primitive) {
      this.fail('sketch.error.extendMiss');
      return;
    }
    if (primitive.type === 'line') {
      this.extendLine(primitive, sketch);
    } else if (primitive.type === 'arc') {
      this.extendArc(primitive, sketch);
    } else {
      this.fail('sketch.error.extendUnsupported');
    }
  }

  private nearestExtendableEndpoint(sketch: Point2): SketchPrimitive | null {
    const clickScreen = this.sketchToScreen(sketch.x, sketch.y);
    let best: { primitive: SketchPrimitive; distance: number } | null = null;
    for (const primitive of this.primitives) {
      const points: Array<{ x: number; y: number }> = [];
      if (primitive.type === 'line') {
        const start = this.findPoint(String(primitive.p1_id));
        const end = this.findPoint(String(primitive.p2_id));
        if (start) points.push({ x: start.x, y: start.y });
        if (end) points.push({ x: end.x, y: end.y });
      } else if (primitive.type === 'arc') {
        const center = this.findPoint(String(primitive.c_id));
        if (!center) continue;
        for (const angle of [
          Number(primitive.start_angle),
          Number(primitive.end_angle),
        ]) {
          points.push({
            x: center.x + Math.cos(angle) * primitive.radius,
            y: center.y + Math.sin(angle) * primitive.radius,
          });
        }
      } else {
        continue;
      }
      for (const point of points) {
        const screen = this.sketchToScreen(point.x, point.y);
        const distance = Math.hypot(
          screen.x - clickScreen.x,
          screen.y - clickScreen.y,
        );
        if (distance > 16) continue;
        if (!best || distance < best.distance) {
          best = { primitive, distance };
        }
      }
    }
    return best?.primitive ?? null;
  }

  private extendLine(line: SketchPrimitive, click: Point2): void {
    const start = this.findPoint(String((line as { p1_id: string }).p1_id));
    const end = this.findPoint(String((line as { p2_id: string }).p2_id));
    if (!start || !end) return;
    const startScreen = this.sketchToScreen(start.x, start.y);
    const endScreen = this.sketchToScreen(end.x, end.y);
    const clickScreen = this.sketchToScreen(click.x, click.y);
    const startDistance = Math.hypot(
      clickScreen.x - startScreen.x,
      clickScreen.y - startScreen.y,
    );
    const endDistance = Math.hypot(
      clickScreen.x - endScreen.x,
      clickScreen.y - endScreen.y,
    );
    const extendEnd = endDistance <= startDistance;
    if (Math.min(startDistance, endDistance) > 14) {
      this.fail('sketch.error.extendEndpoint');
      return;
    }
    const endpoint = extendEnd ? end : start;
    const other = extendEnd ? start : end;
    const dx = endpoint.x - other.x;
    const dy = endpoint.y - other.y;
    const length = Math.hypot(dx, dy);
    if (length < 1e-9) return;
    const direction = { x: dx / length, y: dy / length };
    const rayEnd = { x: endpoint.x + direction.x, y: endpoint.y + direction.y };
    const cutters = this.cuttersFor(line.id);
    let best: number | null = null;
    const consider = (t: number): void => {
      // Ignore boundaries that already touch the endpoint (projected model
      // edges often pass exactly through it); the user wants a real extension.
      if (t <= 1e-6 || t * this.view.scale < 4) return;
      if (best === null || t < best) best = t;
    };
    for (const segment of cutters.segments) {
      const hit = lineLineIntersection(
        { x: endpoint.x, y: endpoint.y },
        rayEnd,
        segment.a,
        segment.b,
        { infiniteA: true },
      );
      if (hit) consider(hit.t);
    }
    for (const circle of cutters.circles) {
      for (const hit of lineCircleIntersections(
        { x: endpoint.x, y: endpoint.y },
        rayEnd,
        circle.center,
        circle.radius,
        { infinite: true },
      )) {
        if (
          circle.start !== null &&
          circle.end !== null &&
          !angleInArc(
            Math.atan2(
              hit.point.y - circle.center.y,
              hit.point.x - circle.center.x,
            ),
            circle.start,
            circle.end,
          )
        ) {
          continue;
        }
        consider(hit.t);
      }
    }
    this.options?.onLog?.(
      'debug',
      `Extend ${line.id}: ${extendEnd ? 'end' : 'start'} endpoint, nearest boundary ${best ?? 'none'}`,
    );
    if (best === null) {
      this.fail('sketch.error.extendNone');
      return;
    }
    this.pushUndo();
    const pointX = endpoint.x + direction.x * best;
    const pointY = endpoint.y + direction.y * best;
    const target = this.primitiveOf(
      String(
        extendEnd
          ? (line as { p2_id: string }).p2_id
          : (line as { p1_id: string }).p1_id,
      ),
    );
    if (target?.type === 'point') {
      target.x = pointX;
      target.y = pointY;
    }
    this.options?.onLog?.(
      'debug',
      `Extended ${line.id} ${extendEnd ? 'end' : 'start'} to (${pointX.toFixed(3)}, ${pointY.toFixed(3)})`,
    );
    this.statusMessage = null;
    this.updateToolbar();
    void this.solveNow();
  }

  private extendArc(arc: SketchPrimitive, click: Point2): void {
    const center = this.findPoint(String((arc as { c_id: string }).c_id));
    if (!center) return;
    const startAngle = Number((arc as { start_angle: number }).start_angle);
    const endAngle = Number((arc as { end_angle: number }).end_angle);
    const radius = (arc as { radius: number }).radius;
    const pointOn = (angle: number): Point2 => ({
      x: center.x + Math.cos(angle) * radius,
      y: center.y + Math.sin(angle) * radius,
    });
    const startPoint = pointOn(startAngle);
    const endPoint = pointOn(endAngle);
    const startScreen = this.sketchToScreen(startPoint.x, startPoint.y);
    const endScreen = this.sketchToScreen(endPoint.x, endPoint.y);
    const clickScreen = this.sketchToScreen(click.x, click.y);
    const startDistance = Math.hypot(
      clickScreen.x - startScreen.x,
      clickScreen.y - startScreen.y,
    );
    const endDistance = Math.hypot(
      clickScreen.x - endScreen.x,
      clickScreen.y - endScreen.y,
    );
    if (Math.min(startDistance, endDistance) > 14) {
      this.fail('sketch.error.extendEndpoint');
      return;
    }
    const extendEnd = endDistance <= startDistance;
    const cutters = this.cuttersFor(arc.id);
    const angles = this.roundCutAngles(
      { x: center.x, y: center.y },
      radius,
      null,
      null,
      cutters,
    );
    let best: { angle: number; delta: number } | null = null;
    for (const angle of angles) {
      const delta = extendEnd
        ? normaliseAngle(angle - endAngle)
        : normaliseAngle(startAngle - angle);
      if (delta <= 1e-6 || delta * radius * this.view.scale < 4) continue;
      if (!best || delta < best.delta) best = { angle, delta };
    }
    if (!best) {
      this.fail('sketch.error.extendNone');
      return;
    }
    this.pushUndo();
    const point = pointOn(best.angle);
    (arc as unknown as Record<string, unknown>)[
      extendEnd ? 'end_angle' : 'start_angle'
    ] = extendEnd
      ? best.angle <= startAngle
        ? best.angle + Math.PI * 2
        : best.angle
      : best.angle;
    // Keep the arc direction consistent after extending the start backwards.
    if (!extendEnd && Number((arc as { end_angle: number }).end_angle) <= best.angle) {
      (arc as unknown as Record<string, unknown>).end_angle =
        Number((arc as { end_angle: number }).end_angle) + Math.PI * 2;
    }
    const endpoint = this.primitiveOf(
      String(
        extendEnd
          ? (arc as { end_id: string }).end_id
          : (arc as { start_id: string }).start_id,
      ),
    );
    if (endpoint?.type === 'point') {
      endpoint.x = point.x;
      endpoint.y = point.y;
    }
    this.statusMessage = null;
    this.updateToolbar();
    void this.solveNow();
  }

  // ---------- value editing ----------

  private beginValueEditor(constraintId: string): void {
    const constraint = this.primitives.find((item) => item.id === constraintId);
    if (!constraint) return;
    const key = this.dimensionKey(constraint);
    if (!key) return;
    const value = Number((constraint as unknown as Record<string, unknown>)[key]);
    if (!Number.isFinite(value)) return;
    // Angles are stored in radians (PlaneGCS) but edited in degrees.
    this.editingValue = {
      constraintId,
      value: key === 'angle' ? (value * 180) / Math.PI : value,
    };
    this.renderValueEditor();
    this.invalidate();
  }

  private renderValueEditor(): void {
    const editor = this.editingValue;
    const options = this.options;
    if (!editor || !options) return;
    let host = options.layer.querySelector<HTMLElement>('#sketch-value-editor');
    if (!host) {
      host = document.createElement('div');
      host.id = 'sketch-value-editor';
      host.className = 'sketch-value-editor';
      const input = document.createElement('input');
      input.type = 'number';
      input.step = 'any';
      input.id = 'sketch-value-input';
      input.setAttribute('aria-label', t('sketch.value'));
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          this.commitValueEditor();
        } else if (event.key === 'Escape') {
          event.preventDefault();
          this.cancelValueEditor();
        }
      });
      host.append(input);
      options.layer.append(host);
    }
    const anchor = this.constraintAnchor(
      this.primitives.find((item) => item.id === editor.constraintId) ?? null,
    );
    if (anchor) {
      const screen = this.sketchToScreen(anchor.x, anchor.y);
      host.style.left = `${Math.round(screen.x + 12)}px`;
      host.style.top = `${Math.round(screen.y - 12)}px`;
    }
    const input = host.querySelector('input');
    if (input) {
      const constraint = this.primitives.find(
        (item) => item.id === editor.constraintId,
      );
      const angle = constraint ? this.dimensionKey(constraint) === 'angle' : false;
      input.step = angle ? '1' : 'any';
      input.setAttribute('aria-label', angle ? t('sketch.valueAngle') : t('sketch.value'));
      input.value = formatNumber(editor.value);
      input.focus();
      input.select();
    }
    host.hidden = false;
  }

  private commitValueEditor(): void {
    const editor = this.editingValue;
    if (!editor) return;
    const host = this.options?.layer.querySelector<HTMLElement>('#sketch-value-editor');
    const input = host?.querySelector('input');
    const value = input ? Number(input.value) : Number.NaN;
    if (!Number.isFinite(value) || Math.abs(value) < 1e-9) {
      this.statusMessage = t('sketch.error.value');
      this.updateToolbar();
      input?.focus();
      input?.select();
      return;
    }
    const constraint = this.primitives.find((item) => item.id === editor.constraintId);
    const key = constraint ? this.dimensionKey(constraint) : null;
    if (constraint && key) {
      const record = constraint as unknown as Record<string, unknown>;
      const next = key === 'angle' ? (value * Math.PI) / 180 : value;
      const current = Number(record[key]);
      // Accepting the measured value should not create a no-op undo step.
      if (Number.isFinite(current) && Math.abs(current - next) < 1e-12) {
        this.editingValue = null;
        if (host) host.hidden = true;
        this.options?.canvas.focus();
        this.statusMessage = null;
        this.updateToolbar();
        this.invalidate();
        return;
      }
      this.pushUndo();
      record[key] = next;
      void this.solveEditedDimension(constraint);
      this.statusMessage = null;
    }
    this.editingValue = null;
    if (host) host.hidden = true;
    this.options?.canvas.focus();
    this.invalidate();
  }

  private cancelValueEditor(): void {
    this.editingValue = null;
    const host = this.options?.layer.querySelector<HTMLElement>('#sketch-value-editor');
    if (host) host.hidden = true;
    this.options?.canvas.focus();
    this.invalidate();
  }

  private dimensionKey(constraint: SketchPrimitive): string | null {
    switch (constraint.type) {
      case 'p2p_distance':
      case 'p2l_distance':
        return 'distance';
      case 'circle_radius':
      case 'arc_radius':
        return 'radius';
      case 'l2l_angle_ll':
        return 'angle';
      default:
        return null;
    }
  }

  // ---------- selection, dragging, deletion ----------

  private hitPrimitive(
    pos: { x: number; y: number },
    skipPoints = false,
  ): { id: string; type: string } | null {
    let best: { id: string; type: string; distance: number } | null = null;
    const consider = (id: string, type: string, distanceSketch: number): void => {
      const pixels = distanceSketch * this.view.scale;
      if (pixels > HIT_TOLERANCE) return;
      if (!best || pixels < best.distance) best = { id, type, distance: pixels };
    };
    if (!skipPoints) {
      for (const primitive of this.primitives) {
        if (primitive.type === 'point') {
          consider(
            primitive.id,
            'point',
            Math.hypot(primitive.x - pos.x, primitive.y - pos.y),
          );
        }
      }
    }
    // Points always win near an endpoint: a line under the cursor must not
    // replace the point that sits exactly on it.
    if (best) return best;
    for (const primitive of this.primitives) {
      if (primitive.type === 'line') {
        const start = this.findPoint(String(primitive.p1_id));
        const end = this.findPoint(String(primitive.p2_id));
        if (!start || !end) continue;
        consider(
          primitive.id,
          'line',
          distanceToSegment(pos.x, pos.y, start.x, start.y, end.x, end.y),
        );
      } else if (primitive.type === 'circle') {
        const center = this.findPoint(String(primitive.c_id));
        if (!center) continue;
        consider(
          primitive.id,
          'circle',
          Math.abs(Math.hypot(pos.x - center.x, pos.y - center.y) - primitive.radius),
        );
      } else if (primitive.type === 'arc') {
        const center = this.findPoint(String(primitive.c_id));
        if (!center) continue;
        const angle = normaliseAngle(Math.atan2(pos.y - center.y, pos.x - center.x));
        const start = normaliseAngle(Number(primitive.start_angle));
        const end = normaliseAngle(Number(primitive.end_angle));
        const inside =
          end >= start ? angle >= start && angle <= end : angle >= start || angle <= end;
        if (!inside) continue;
        consider(
          primitive.id,
          'arc',
          Math.abs(Math.hypot(pos.x - center.x, pos.y - center.y) - primitive.radius),
        );
      } else if (
        primitive.type === 'ellipse' ||
        primitive.type === 'arc_of_ellipse'
      ) {
        const samples = this.ellipseSamples(primitive);
        if (!samples || samples.length < 2) continue;
        let distance = Infinity;
        for (let index = 0; index + 1 < samples.length; index += 1) {
          const a = samples[index];
          const b = samples[index + 1];
          distance = Math.min(
            distance,
            distanceToSegment(pos.x, pos.y, a.x, a.y, b.x, b.y),
          );
        }
        consider(primitive.id, primitive.type, distance);
      }
    }
    return best;
  }

  private hitConstraint(
    pos: { x: number; y: number },
  ): { id: string; offset: { x: number; y: number }; dimension: boolean } | null {
    let best: {
      id: string;
      offset: { x: number; y: number };
      dimension: boolean;
      distance: number;
    } | null = null;
    const pxPerChar = 7;
    for (const primitive of this.primitives) {
      if (
        !isConstraintType(primitive.type) ||
        primitive.type === 'arc_rules' ||
        primitive.type === 'arc_of_ellipse_rules'
      ) {
        continue;
      }
      const anchor = this.constraintAnchor(primitive);
      if (!anchor) continue;
      const dimension = this.dimensionKey(primitive) !== null;
      const label = dimension
        ? this.dimensionLabel(primitive)
        : this.constraintGlyph(primitive);
      const screen = this.sketchToScreen(anchor.x, anchor.y);
      const width = Math.max(16, label.length * pxPerChar);
      const dx = Math.abs(screen.x - (this.view.originX + pos.x * this.view.scale));
      const dy = Math.abs(screen.y - (this.view.originY - pos.y * this.view.scale));
      if (dx <= width / 2 + 4 && dy <= 10) {
        const score = dx + dy;
        if (!best || score < best.distance) {
          best = {
            id: primitive.id,
            offset: primitive.label_offset ?? { x: 0, y: 0 },
            dimension,
            distance: score,
          };
        }
      }
    }
    return best;
  }

  private buildEntityDrag(
    pos: { x: number; y: number },
  ): Extract<DragState, { kind: 'entities' }> | null {
    // Points move first; when a line/circle/arc body is grabbed its defining
    // points translate together.
    const points: Array<{ id: string; x: number; y: number }> = [];
    const dragged = new Set<string>();
    let radius: Extract<DragState, { kind: 'entities' }>['radius'] = null;
    for (const primitive of this.selectedPrimitives()) {
      if (primitive.type === 'point') {
        if (!dragged.has(primitive.id)) {
          dragged.add(primitive.id);
          points.push({ id: primitive.id, x: primitive.x, y: primitive.y });
        }
      } else if (primitive.type === 'line') {
        for (const pointId of [primitive.p1_id, primitive.p2_id]) {
          const point = this.findPoint(String(pointId));
          if (point && !dragged.has(point.id)) {
            dragged.add(point.id);
            points.push({ id: point.id, x: point.x, y: point.y });
          }
        }
      } else if (primitive.type === 'circle') {
        const center = this.findPoint(String(primitive.c_id));
        if (center && !dragged.has(center.id)) {
          dragged.add(center.id);
          points.push({ id: center.id, x: center.x, y: center.y });
        }
      } else if (primitive.type === 'arc') {
        for (const pointId of [primitive.c_id, primitive.start_id, primitive.end_id]) {
          const point = this.findPoint(String(pointId));
          if (point && !dragged.has(point.id)) {
            dragged.add(point.id);
            points.push({ id: point.id, x: point.x, y: point.y });
          }
        }
      } else if (
        primitive.type === 'ellipse' ||
        primitive.type === 'arc_of_ellipse'
      ) {
        const ellipse = primitive as unknown as {
          c_id?: string;
          focus1_id?: string;
          start_id?: string;
          end_id?: string;
        };
        for (const pointId of [
          ellipse.c_id,
          ellipse.focus1_id,
          primitive.type === 'arc_of_ellipse' ? ellipse.start_id : null,
          primitive.type === 'arc_of_ellipse' ? ellipse.end_id : null,
        ]) {
          if (!pointId) continue;
          const point = this.findPoint(String(pointId));
          if (point && !dragged.has(point.id)) {
            dragged.add(point.id);
            points.push({ id: point.id, x: point.x, y: point.y });
          }
        }
      }
    }
    if (points.length === 0) return null;

    // Grabbing the rim of a single selected circle changes its radius.
    if (this.selection.size === 1) {
      const only = this.selectedPrimitives()[0];
      if (only?.type === 'circle') {
        const center = this.findPoint(String(only.c_id));
        if (center) {
          const centerScreen = this.sketchToScreen(center.x, center.y);
          const pointer = this.sketchToScreen(pos.x, pos.y);
          const distance = Math.hypot(pointer.x - centerScreen.x, pointer.y - centerScreen.y);
          if (Math.abs(distance - only.radius * this.view.scale) <= HIT_TOLERANCE * 2) {
            radius = {
              id: only.id,
              center: { x: center.x, y: center.y },
              start: distance,
            };
          }
        }
      }
    }
    return {
      kind: 'entities',
      start: pos,
      last: pos,
      points,
      radius,
      moved: false,
      snapshot: clone(this.primitives),
    };
  }

  private updateEntityDrag(
    drag: Extract<DragState, { kind: 'entities' }>,
    sketch: { x: number; y: number },
  ): void {
    drag.moved = true;
    const dx = sketch.x - drag.last.x;
    const dy = sketch.y - drag.last.y;
    drag.last = sketch;
    if (drag.radius) {
      const circle = this.primitives.find((item) => item.id === drag.radius?.id);
      if (circle && circle.type === 'circle') {
        const radius = Math.hypot(
          sketch.x - drag.radius.center.x,
          sketch.y - drag.radius.center.y,
        );
        if (radius > 1e-6) circle.radius = radius;
      }
      void this.solveNow();
      return;
    }
    // Drag through temporary coincidence constraints: the solver keeps every
// driving constraint (and fixed points) satisfied instead of writing the raw
// pointer position into the model.
const temporary: SketchPrimitive[] = [];
    drag.points.forEach((entry, index) => {
      entry.x += dx;
      entry.y += dy;
      const point = this.primitives.find((item) => item.id === entry.id);
      if (!point || point.type !== 'point' || point.fixed) return;
      const anchorId = `__drag_point_${index}`;
      temporary.push({
        id: anchorId,
        type: 'point',
        x: entry.x,
        y: entry.y,
        fixed: true,
      });
      temporary.push({
        id: `__drag_coincident_${index}`,
        type: 'p2p_coincident',
        p1_id: entry.id,
        p2_id: anchorId,
        temporary: true,
      });
    });
    void this.solveNow(temporary);
  }

  private applyBoxSelection(drag: Extract<DragState, { kind: 'box' }>): void {
    const minX = Math.min(drag.start.x, drag.current.x);
    const maxX = Math.max(drag.start.x, drag.current.x);
    const minY = Math.min(drag.start.y, drag.current.y);
    const maxY = Math.max(drag.start.y, drag.current.y);
    if (!drag.additive) this.selection.clear();
    for (const primitive of this.primitives) {
      const inside =
        primitive.type === 'point'
          ? primitive.x >= minX &&
            primitive.x <= maxX &&
            primitive.y >= minY &&
            primitive.y <= maxY
          : this.primitiveBounds(primitive)
            ? this.boundsInside(this.primitiveBounds(primitive)!, minX, maxX, minY, maxY)
            : false;
      if (inside) this.selection.add(primitive.id);
    }
    if (!drag.additive) this.constraintSelection.clear();
    if (this.showReferences) {
      for (const reference of this.references) {
        const points = reference.points;
        let inside = points.length >= 2;
        for (let index = 0; index + 1 < points.length; index += 2) {
          const x = points[index];
          const y = points[index + 1];
          if (x < minX || x > maxX || y < minY || y > maxY) {
            inside = false;
            break;
          }
        }
        if (inside) this.referenceSelection.add(reference.id);
      }
    }
    this.updateToolbar();
  }

  private primitiveBounds(
    primitive: SketchPrimitive,
  ): { minX: number; maxX: number; minY: number; maxY: number } | null {
    if (primitive.type === 'point') {
      return {
        minX: primitive.x,
        maxX: primitive.x,
        minY: primitive.y,
        maxY: primitive.y,
      };
    }
    if (primitive.type === 'line') {
      const start = this.findPoint(String(primitive.p1_id));
      const end = this.findPoint(String(primitive.p2_id));
      if (!start || !end) return null;
      return {
        minX: Math.min(start.x, end.x),
        maxX: Math.max(start.x, end.x),
        minY: Math.min(start.y, end.y),
        maxY: Math.max(start.y, end.y),
      };
    }
    if (primitive.type === 'circle' || primitive.type === 'arc') {
      const center = this.findPoint(String(primitive.c_id));
      if (!center) return null;
      return {
        minX: center.x - primitive.radius,
        maxX: center.x + primitive.radius,
        minY: center.y - primitive.radius,
        maxY: center.y + primitive.radius,
      };
    }
    if (primitive.type === 'ellipse' || primitive.type === 'arc_of_ellipse') {
      const samples = this.ellipseSamples(primitive);
      if (!samples || samples.length === 0) return null;
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const point of samples) {
        minX = Math.min(minX, point.x);
        maxX = Math.max(maxX, point.x);
        minY = Math.min(minY, point.y);
        maxY = Math.max(maxY, point.y);
      }
      return { minX, maxX, minY, maxY };
    }
    return null;
  }

  private boundsInside(
    bounds: { minX: number; maxX: number; minY: number; maxY: number },
    minX: number,
    maxX: number,
    minY: number,
    maxY: number,
  ): boolean {
    return (
      bounds.minX >= minX &&
      bounds.maxX <= maxX &&
      bounds.minY >= minY &&
      bounds.maxY <= maxY
    );
  }

  private deleteSelection(): void {
    if (!this.isOpen()) return;
    if (this.editCommand) {
      this.editCommand = null;
      this.statusMessage = null;
      this.updateToolbar();
      this.invalidate();
      return;
    }
    if (this.selection.size === 0 && this.constraintSelection.size === 0) {
      if (this.referenceSelection.size > 0) {
        this.referenceSelection.clear();
        this.updateToolbar();
        this.invalidate();
      }
      return;
    }
    this.pushUndo();
    this.removeEntities(this.selection, this.constraintSelection);
    this.selection.clear();
    this.constraintSelection.clear();
    this.statusMessage = null;
    this.updateToolbar();
    void this.solveNow();
  }

  /**
   * Remove geometry and constraints, dropping constraints that referenced the
   * removed ids and points that become orphaned.
   */
  private removeEntities(
    removedInput: Iterable<string>,
    removedConstraintsInput: Iterable<string> = [],
  ): void {
    const removed = new Set(removedInput);
    const removedConstraints = new Set(removedConstraintsInput);
    if (removed.size === 0 && removedConstraints.size === 0) return;
    const affectedPoints = new Set<string>();
    for (const primitive of this.primitives) {
      if (!removed.has(primitive.id)) continue;
      if (primitive.type === 'line') {
        affectedPoints.add(String(primitive.p1_id));
        affectedPoints.add(String(primitive.p2_id));
      } else if (primitive.type === 'circle') {
        affectedPoints.add(String(primitive.c_id));
      } else if (primitive.type === 'arc') {
        affectedPoints.add(String(primitive.c_id));
        affectedPoints.add(String(primitive.start_id));
        affectedPoints.add(String(primitive.end_id));
      } else if (
        primitive.type === 'ellipse' ||
        primitive.type === 'arc_of_ellipse'
      ) {
        const ellipse = primitive as unknown as {
          c_id?: string;
          focus1_id?: string;
          start_id?: string;
          end_id?: string;
        };
        if (ellipse.c_id) affectedPoints.add(ellipse.c_id);
        if (ellipse.focus1_id) affectedPoints.add(ellipse.focus1_id);
        if (ellipse.start_id) affectedPoints.add(ellipse.start_id);
        if (ellipse.end_id) affectedPoints.add(ellipse.end_id);
      }
    }
    this.primitives = this.primitives.filter((primitive) => {
      if (removed.has(primitive.id) || removedConstraints.has(primitive.id)) {
        return false;
      }
      if (!isConstraintType(primitive.type)) return true;
      return !this.referencesAny(primitive, removed);
    });
    for (const pointId of affectedPoints) {
      if (!this.isReferenced(pointId)) {
        this.primitives = this.primitives.filter((item) => item.id !== pointId);
      }
    }
  }

  private referencesAny(primitive: SketchPrimitive, ids: Set<string>): boolean {
    for (const [key, value] of Object.entries(primitive as unknown as Record<string, unknown>)) {
      if (value === undefined) continue;
      if (key.endsWith('_id') && typeof value === 'string' && ids.has(value)) return true;
      if (
        key.endsWith('_ids') &&
        Array.isArray(value) &&
        value.some((item) => typeof item === 'string' && ids.has(item))
      ) {
        return true;
      }
    }
    return false;
  }

  private isReferenced(id: string): boolean {
    for (const primitive of this.primitives) {
      if (primitive.id === id) continue;
      if (this.referencesAny(primitive, new Set([id]))) return true;
    }
    return false;
  }

  private pushUndo(): void {
    this.undoStack.push(clone(this.primitives));
    if (this.undoStack.length > MAX_HISTORY) this.undoStack.shift();
    this.redoStack = [];
    this.statusMessage = null;
    this.updateToolbar();
  }

  private undo(): void {
    if (this.editCommand) this.editCommand = null;
    const previous = this.undoStack.pop();
    if (!previous) return;
    this.redoStack.push(clone(this.primitives));
    this.restorePrimitives(previous);
  }

  private redo(): void {
    if (this.editCommand) this.editCommand = null;
    const next = this.redoStack.pop();
    if (!next) return;
    this.undoStack.push(clone(this.primitives));
    this.restorePrimitives(next);
  }

  private restorePrimitives(primitives: SketchPrimitive[]): void {
    this.primitives = clone(primitives);
    const ids = new Set(this.primitives.map((item) => item.id));
    this.selection = new Set([...this.selection].filter((id) => ids.has(id)));
    this.constraintSelection = new Set(
      [...this.constraintSelection].filter((id) => ids.has(id)),
    );
    this.pending = [];
    this.countersFromPrimitives();
    this.updateToolbar();
    void this.solveNow();
  }

private selectionCounts(): {
    points: SketchPrimitive[];
    lines: SketchPrimitive[];
    circles: SketchPrimitive[];
    arcs: SketchPrimitive[];
    total: number;
  } {
    const items = this.selectedPrimitives();
    return {
      points: items.filter((item) => item.type === 'point'),
      lines: items.filter((item) => item.type === 'line'),
      circles: items.filter((item) => item.type === 'circle'),
      arcs: items.filter((item) => item.type === 'arc'),
      total: items.length,
    };
  }

  private canApplyConstraint(action: SketchConstraintAction): boolean {
    if (this.selection.size === 0 || this.constraintSelection.size > 0) return false;
    const { points, lines, circles, arcs, total } = this.selectionCounts();
    const rounds = circles.length + arcs.length;
    switch (action) {
      case 'coincident':
        return points.length === 2 && total === 2;
      case 'horizontal':
      case 'vertical':
        return (lines.length === 1 && total === 1) || (points.length === 2 && total === 2);
      case 'parallel':
      case 'perpendicular':
        return lines.length === 2 && total === 2;
      case 'equal':
        return (lines.length === 2 && total === 2) || (rounds === 2 && total === 2);
      case 'tangent':
        return (
          total === 2 &&
          ((lines.length === 1 && rounds === 1) ||
            (lines.length === 0 && rounds === 2))
        );
      case 'concentric':
        return rounds === 2 && total === 2;
      case 'pointOn':
        return total === 2 && points.length === 1 && lines.length + rounds === 1;
      case 'fix':
        return (
          (points.length > 0 && total === points.length) ||
          (points.length === 0 && lines.length > 0 && total === lines.length)
        );
      default:
        return false;
    }
  }

  private canApplyDimension(action: SketchDimensionAction): boolean {
    if (this.selection.size === 0 || this.constraintSelection.size > 0) return false;
    const { points, lines, circles, arcs, total } = this.selectionCounts();
    if (action === 'distance') {
      return (
        (lines.length === 1 && total === 1) ||
        (points.length === 2 && total === 2) ||
        (points.length === 1 && lines.length === 1 && total === 2)
      );
    }
    if (action === 'radius') {
      return circles.length + arcs.length === 1 && total === 1;
    }
    if (action === 'angle') {
      return lines.length === 2 && total === 2;
    }
    return false;
  }

  private solverStatusText(): string {
    if (this.solverStatus === 'conflict') {
      const conflicts = this.conflictingConstraints.size;
      const redundant =
        this.redundantConstraints.size + this.partiallyRedundantConstraints.size;
      const parts: string[] = [];
      if (conflicts > 0) parts.push(t('sketch.conflictDetail', { count: conflicts }));
      if (redundant > 0) parts.push(t('sketch.overConstrained', { count: redundant }));
      return parts.join(' · ') || t('sketch.statusConflict');
    }
    if (this.solverStatus === 'failed') return t('sketch.statusFailed');
    if (this.solverStatus === 'loading') return t('sketch.statusLoading');
    return '';
  }

  private applySolverState(result: SketchSolveResult): void {
    const constraintIds = new Set(
      this.primitives
        .filter((primitive) => isConstraintType(primitive.type))
        .map((primitive) => primitive.id),
    );
    const existing = (ids: readonly string[]): Set<string> =>
      new Set(ids.filter((id) => constraintIds.has(id)));
    this.conflictingConstraints = existing(result.conflictingIds);
    this.redundantConstraints = existing(result.redundantIds);
    this.partiallyRedundantConstraints = existing(result.partiallyRedundantIds);
    this.dof = this.primitives.some((primitive) => isGeometry(primitive))
      ? result.dof
      : null;
    this.solverStatus = result.status;
    if (result.status !== 'failed') this.statusMessage = null;
  }

  /** Re-run the solver for diagnostics only; geometry is not moved. */
  private async refreshSolverDiagnostics(): Promise<SketchSolveResult | null> {
    if (!this.isOpen() || this.solving) return null;
    this.solving = true;
    try {
      const result = await solveSketch(this.primitives, [], { applySolution: false });
      if (!this.isOpen()) return null;
      this.applySolverState(result);
      this.updateToolbar();
      this.invalidate();
      return result;
    } catch (error) {
      this.solverStatus = 'failed';
      this.conflictingConstraints.clear();
      this.redundantConstraints.clear();
      this.partiallyRedundantConstraints.clear();
      this.statusMessage = error instanceof Error ? error.message : String(error);
      this.options?.onLog?.('error', `Sketch solver failed: ${this.statusMessage}`);
      this.updateToolbar();
      this.invalidate();
      return null;
    } finally {
      this.solving = false;
      const queued = this.queuedSolve;
      this.queuedSolve = null;
      if (queued) void this.solveNow(queued);
    }
  }

  private hasDegenerateGeometry(): boolean {
    for (const primitive of this.primitives) {
      if (primitive.type === 'line') {
        const start = this.findPoint(String(primitive.p1_id));
        const end = this.findPoint(String(primitive.p2_id));
        if (!start || !end) continue;
        if (Math.hypot(end.x - start.x, end.y - start.y) <= 1e-7) return true;
      } else if (primitive.type === 'circle' || primitive.type === 'arc') {
        if (Number(primitive.radius) <= 1e-9) return true;
      } else if (
        primitive.type === 'ellipse' ||
        primitive.type === 'arc_of_ellipse'
      ) {
        const frame = this.ellipseFrameFor(primitive);
        if (!frame || frame.ry <= 1e-9 || frame.rx <= frame.ry + 1e-9) return true;
      }
    }
    return false;
  }

  private rejectDegenerate(
    before: SketchPrimitive[],
    action: string,
    redo: SketchPrimitive[][],
  ): void {
    this.undoStack.pop();
    this.redoStack = redo;
    this.primitives = clone(before);
    this.selection.clear();
    this.constraintSelection.clear();
    void this.solveNow().then(() => {
      this.statusMessage = t('sketch.error.degenerate');
      this.updateToolbar();
      this.invalidate();
    });
    this.options?.onLog?.(
      'warn',
      `Sketch ${action} rejected because it would collapse geometry`,
    );
  }

  private rejectConstraint(
    result: SketchSolveResult | null,
    before: SketchPrimitive[],
    action: string,
    redo: SketchPrimitive[][],
  ): void {
    this.undoStack.pop();
    this.redoStack = redo;
    const existingIds = new Set(before.map((primitive) => primitive.id));
    const conflicts = (result?.conflictingIds ?? []).filter((id) => existingIds.has(id));
    const redundant = [
      ...(result?.redundantIds ?? []),
      ...(result?.partiallyRedundantIds ?? []),
    ].filter((id) => existingIds.has(id));
    this.primitives = clone(before);
    this.selection.clear();
    this.constraintSelection.clear();
    void this.solveNow().then(() => {
      this.conflictingConstraints = new Set(conflicts);
      this.redundantConstraints = new Set(redundant);
      this.partiallyRedundantConstraints.clear();
      const conflictCount = result?.conflicting ?? 0;
      const redundantCount =
        (result?.redundant ?? 0) + (result?.partiallyRedundant ?? 0);
      this.statusMessage = result
        ? t(
            conflictCount > 0 ? 'sketch.error.conflict' : 'sketch.error.redundant',
            { count: conflictCount > 0 ? conflictCount : redundantCount },
          )
        : t('sketch.error.solver');
      this.updateToolbar();
      this.invalidate();
    });
    this.options?.onLog?.(
      'warn',
      `Sketch ${action} rejected (conflicting ${result?.conflicting ?? 0}, redundant ${
        (result?.redundant ?? 0) + (result?.partiallyRedundant ?? 0)
      })`,
    );
  }

  // ---------- solving ----------

  private async solveNow(
    temporary: SketchPrimitive[] = [],
  ): Promise<SketchSolveResult | null> {
    if (!this.isOpen()) return null;
    if (this.solving) {
      this.queuedSolve = temporary;
      return null;
    }
    this.solving = true;
    try {
      const result = await solveSketch(this.primitives, temporary);
      if (!this.isOpen()) return null;
      // Preserve this editor's primitive objects (editor metadata, order) and
      // only copy solved geometry values back.
      const solved = new Map(result.primitives.map((item) => [item.id, item]));
      this.primitives = this.primitives.map((item) => {
        const next = solved.get(item.id);
        if (!next || !isGeometry(item)) return item;
        const merged = clone(item);
        if (merged.type === 'point' && next.type === 'point') {
          merged.x = next.x;
          merged.y = next.y;
        } else if (merged.type === 'circle' && next.type === 'circle') {
          merged.radius = next.radius;
        } else if (merged.type === 'arc' && next.type === 'arc') {
          merged.radius = next.radius;
          merged.start_angle = next.start_angle;
          merged.end_angle = next.end_angle;
        }
        return merged;
      });
      // A temporary drag/constraint solve adds anchors that change the DOF and
      // can make a consistent system look redundant. Never publish those
      // diagnostics; a final unanchored solve follows when the interaction ends.
      if (temporary.length === 0) this.applySolverState(result);
      this.updateToolbar();
      this.invalidate();
      return result;
    } catch (error) {
      if (temporary.length === 0) {
        this.solverStatus = 'failed';
        this.statusMessage = error instanceof Error ? error.message : String(error);
        this.options?.onLog?.('error', `Sketch solver failed: ${this.statusMessage}`);
      }
      this.updateToolbar();
      this.invalidate();
      return null;
    } finally {
      this.solving = false;
      const queued = this.queuedSolve;
      this.queuedSolve = null;
      if (queued) void this.solveNow(queued);
    }
  }

  // ---------- finishing ----------

  private async finish(): Promise<void> {
    const options = this.options;
    const state = this.openState;
    if (!options || !state) return;
    const name = this.nameInput.value.trim();
    if (!name) {
      this.statusMessage = t('sketch.error.name');
      this.updateToolbar();
      this.nameInput.focus();
      return;
    }
    this.finishButton.disabled = true;
    this.statusMessage = null;
    try {
      await options.onFinish({
        name,
        document: {
          type: 'sketch',
          version: 1,
          plane: clone(this.plane),
          primitives: clone(this.primitives),
        },
      });
      options.onLog?.(
        'info',
        `Sketch "${name}" ${state.mode === 'create' ? 'created' : 'updated'} (${this.primitives.length} primitives)`,
      );
      this.close();
    } catch (error) {
      this.statusMessage = error instanceof Error ? error.message : String(error);
      options.onLog?.('error', `Sketch "${name}" could not be saved: ${this.statusMessage}`);
      this.updateToolbar();
      this.invalidate();
    } finally {
      this.finishButton.disabled = false;
    }
  }

  private cancel(): void {
    if (!this.isOpen()) return;
    this.options?.onCancel();
    this.close();
  }

  private fail(key: Parameters<typeof t>[0]): void {
    this.statusMessage = t(key);
    this.updateToolbar();
    this.invalidate();
  }

  // ---------- rendering ----------

  private resize(): void {
    if (!this.options) return;
    const canvas = this.options.canvas;
    const rect = canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const width = Math.max(1, Math.round(rect.width * dpr));
    const height = Math.max(1, Math.round(rect.height * dpr));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    this.invalidate();
  }

  private readTheme(): Record<string, string> {
    const style = getComputedStyle(document.documentElement);
    return {
      bg: style.getPropertyValue('--sketch-bg').trim() || '#10141c',
      grid: style.getPropertyValue('--sketch-grid').trim() || 'rgba(120,140,175,0.18)',
      gridMajor:
        style.getPropertyValue('--sketch-grid-major').trim() || 'rgba(120,140,175,0.32)',
      axis: style.getPropertyValue('--sketch-axis').trim() || 'rgba(120,140,175,0.7)',
      geometry: style.getPropertyValue('--sketch-geometry').trim() || '#8fb2ff',
      construction:
        style.getPropertyValue('--sketch-construction').trim() || '#7c8aa8',
      selection: style.getPropertyValue('--sketch-selection').trim() || '#ffb252',
      constraint: style.getPropertyValue('--sketch-constraint').trim() || '#5fd0a8',
      dimension: style.getPropertyValue('--sketch-dimension').trim() || '#ffd166',
      preview: style.getPropertyValue('--sketch-preview').trim() || 'rgba(160,180,215,0.9)',
      reference: style.getPropertyValue('--sketch-reference').trim() || '#7c8aa8',
      conflict: style.getPropertyValue('--sketch-conflict').trim() || '#ff5f6d',
      redundant: style.getPropertyValue('--sketch-redundant').trim() || '#e4a13a',
      text: style.getPropertyValue('--sketch-text').trim() || '#dbe4f5',
    };
  }

  private fitView(): void {
    if (!this.options) return;
    const rect = this.options.canvas.getBoundingClientRect();
    const width = rect.width || 800;
    const height = rect.height || 600;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const primitive of this.primitives) {
      const bounds = this.primitiveBounds(primitive);
      if (!bounds) continue;
      minX = Math.min(minX, bounds.minX);
      minY = Math.min(minY, bounds.minY);
      maxX = Math.max(maxX, bounds.maxX);
      maxY = Math.max(maxY, bounds.maxY);
    }
    if (!Number.isFinite(minX)) {
      // A new sketch has no geometry yet: fit the projected model reference so
      // the user can see the context they are drawing against.
      for (const reference of this.references) {
        const points = reference.points;
        for (let index = 0; index + 1 < points.length; index += 2) {
          minX = Math.min(minX, points[index]);
          maxX = Math.max(maxX, points[index]);
          minY = Math.min(minY, points[index + 1]);
          maxY = Math.max(maxY, points[index + 1]);
        }
      }
      for (const point of this.referencePoints) {
        minX = Math.min(minX, point.x);
        maxX = Math.max(maxX, point.x);
        minY = Math.min(minY, point.y);
        maxY = Math.max(maxY, point.y);
      }
    }
    if (!Number.isFinite(minX)) {
      this.view = { scale: 4, originX: width / 2, originY: height / 2 };
      return;
    }
    const spanX = Math.max(maxX - minX, 1);
    const spanY = Math.max(maxY - minY, 1);
    const scale = Math.min(
      (width * 0.72) / spanX,
      (height * 0.72) / spanY,
      MAX_SCALE,
    );
    this.view = {
      scale: Math.max(MIN_SCALE, scale),
      originX: width / 2 - ((minX + maxX) / 2) * scale,
      originY: height / 2 + ((minY + maxY) / 2) * scale,
    };
  }

  private invalidate(): void {
    if (this.frame) return;
    this.frame = window.requestAnimationFrame(() => {
      this.frame = 0;
      this.render();
    });
  }

  private render(): void {
    const options = this.options;
    if (!options || options.layer.hidden) return;
    const canvas = options.canvas;
    const ctx = this.ctx;
    const dpr = window.devicePixelRatio || 1;
    const width = canvas.width / dpr;
    const height = canvas.height / dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = this.theme.bg;
    ctx.fillRect(0, 0, width, height);

    this.drawGrid(ctx, width, height);
    if (this.showReferences) this.drawReferences(ctx);
    this.drawPreview(ctx);
    for (const primitive of this.primitives) {
      if (!isGeometry(primitive)) continue;
      this.drawPrimitive(ctx, primitive);
    }
    for (const primitive of this.primitives) {
      if (!isConstraintType(primitive.type)) continue;
      this.drawConstraint(ctx, primitive);
    }
    this.drawSnap(ctx);
    if (this.drag?.kind === 'box') this.drawBoxSelection(ctx, this.drag);
  }

  private drawGrid(ctx: CanvasRenderingContext2D, width: number, height: number): void {
    const step = this.gridStep();
    const minor = step * this.view.scale;
    const origin = { x: this.view.originX, y: this.view.originY };
    ctx.lineWidth = 1;
    ctx.strokeStyle = this.theme.grid;
    ctx.beginPath();
    const startX = origin.x - Math.ceil(origin.x / minor) * minor;
    for (let x = startX; x <= width; x += minor) {
      const px = Math.round(x) + 0.5;
      ctx.moveTo(px, 0);
      ctx.lineTo(px, height);
    }
    const startY = origin.y - Math.ceil(origin.y / minor) * minor;
    for (let y = startY; y <= height; y += minor) {
      const py = Math.round(y) + 0.5;
      ctx.moveTo(0, py);
      ctx.lineTo(width, py);
    }
    ctx.stroke();

    // Major lines every five minor steps.
    ctx.strokeStyle = this.theme.gridMajor;
    ctx.beginPath();
    const major = minor * 5;
    const majorStartX = origin.x - Math.ceil(origin.x / major) * major;
    for (let x = majorStartX; x <= width; x += major) {
      const px = Math.round(x) + 0.5;
      ctx.moveTo(px, 0);
      ctx.lineTo(px, height);
    }
    const majorStartY = origin.y - Math.ceil(origin.y / major) * major;
    for (let y = majorStartY; y <= height; y += major) {
      const py = Math.round(y) + 0.5;
      ctx.moveTo(0, py);
      ctx.lineTo(width, py);
    }
    ctx.stroke();

    // Axes.
    ctx.strokeStyle = this.theme.axis;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(0, Math.round(origin.y) + 0.5);
    ctx.lineTo(width, Math.round(origin.y) + 0.5);
    ctx.moveTo(Math.round(origin.x) + 0.5, 0);
    ctx.lineTo(Math.round(origin.x) + 0.5, height);
    ctx.stroke();
  }

  private drawReferences(ctx: CanvasRenderingContext2D): void {
    ctx.save();
    ctx.lineWidth = 1.2;
    ctx.setLineDash([]);
    for (const reference of this.references) {
      const active =
        this.referenceSelection.has(reference.id) ||
        this.hoverReferenceId === reference.id;
      ctx.strokeStyle = active ? this.theme.selection : this.theme.reference;
      ctx.setLineDash(reference.hidden ? [5, 4] : []);
      ctx.globalAlpha = active ? 1 : reference.hidden ? 0.5 : 0.78;
      ctx.beginPath();
      const points = reference.points;
      for (let index = 0; index + 1 < points.length; index += 2) {
        const screen = this.sketchToScreen(points[index], points[index + 1]);
        if (index === 0) ctx.moveTo(screen.x, screen.y);
        else ctx.lineTo(screen.x, screen.y);
      }
      ctx.stroke();
    }
    // Vertex markers help snapping and orientation; skip them on very dense
    // models to keep the canvas readable.
    if (this.referencePoints.length <= 1500) {
      ctx.globalAlpha = 0.65;
      ctx.fillStyle = this.theme.reference;
      for (const point of this.referencePoints) {
        const screen = this.sketchToScreen(point.x, point.y);
        ctx.fillRect(screen.x - 1, screen.y - 1, 2, 2);
      }
    }
    ctx.restore();
  }

  private hitReference(
    pos: { x: number; y: number },
  ): { id: string; distance: number } | null {
    if (!this.showReferences) return null;
    let best: { id: string; distance: number } | null = null;
    for (const reference of this.references) {
      const points = reference.points;
      for (let index = 0; index + 3 < points.length; index += 2) {
        const distance = distanceToSegment(
          pos.x,
          pos.y,
          points[index],
          points[index + 1],
          points[index + 2],
          points[index + 3],
        );
        const pixels = distance * this.view.scale;
        if (pixels > HIT_TOLERANCE) continue;
        if (!best || pixels < best.distance) {
          best = { id: reference.id, distance: pixels };
        }
      }
    }
    return best;
  }

  /** Closest point on a projected reference segment, in sketch coordinates. */
  private snapToReference(
    screen: { x: number; y: number },
    sketch: { x: number; y: number },
  ): { x: number; y: number; id: string } | null {
    if (!this.showReferences) return null;
    let bestPoint: { x: number; y: number; distance: number } | null = null;
    for (const point of this.referencePoints) {
      const position = this.sketchToScreen(point.x, point.y);
      const distance = Math.hypot(position.x - screen.x, position.y - screen.y);
      if (distance <= HIT_TOLERANCE && (!bestPoint || distance < bestPoint.distance)) {
        bestPoint = { x: point.x, y: point.y, distance };
      }
    }
    if (bestPoint) {
      return { x: bestPoint.x, y: bestPoint.y, id: '__reference_point__' };
    }
    let best:
      | { x: number; y: number; id: string; distance: number }
      | null = null;
    for (const reference of this.references) {
      const points = reference.points;
      for (let index = 0; index + 3 < points.length; index += 2) {
        const ax = points[index];
        const ay = points[index + 1];
        const bx = points[index + 2];
        const by = points[index + 3];
        const dx = bx - ax;
        const dy = by - ay;
        const lengthSq = dx * dx + dy * dy;
        if (lengthSq < 1e-12) continue;
        let t = ((sketch.x - ax) * dx + (sketch.y - ay) * dy) / lengthSq;
        t = Math.max(0, Math.min(1, t));
        const x = ax + dx * t;
        const y = ay + dy * t;
        const position = this.sketchToScreen(x, y);
        const distance = Math.hypot(position.x - screen.x, position.y - screen.y);
        if (distance > HIT_TOLERANCE * 0.8) continue;
        if (!best || distance < best.distance) {
          best = { x, y, id: reference.id, distance };
        }
      }
    }
    return best ? { x: best.x, y: best.y, id: best.id } : null;
  }

  private drawPrimitive(ctx: CanvasRenderingContext2D, primitive: SketchPrimitive): void {
    const selected = this.selection.has(primitive.id);
    const hovered = this.hoverPrimitiveId === primitive.id;
    const color = selected
      ? this.theme.selection
      : hovered
        ? this.theme.preview
        : primitive.construction
          ? this.theme.construction
          : this.theme.geometry;
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = selected ? 2.4 : hovered ? 2.2 : 1.6;
    ctx.setLineDash(primitive.construction ? [6, 4] : []);
    ctx.beginPath();
    if (primitive.type === 'point') {
      const screen = this.sketchToScreen(primitive.x, primitive.y);
      ctx.arc(screen.x, screen.y, selected ? 4.5 : 3.2, 0, TAU);
      ctx.fill();
      if (primitive.fixed) {
        ctx.strokeStyle = this.theme.dimension;
        ctx.lineWidth = 1.4;
        ctx.strokeRect(screen.x - 6, screen.y - 6, 12, 12);
      }
    } else if (primitive.type === 'line') {
      const start = this.findPoint(String(primitive.p1_id));
      const end = this.findPoint(String(primitive.p2_id));
      if (start && end) {
        const a = this.sketchToScreen(start.x, start.y);
        const b = this.sketchToScreen(end.x, end.y);
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
    } else if (primitive.type === 'circle') {
      const center = this.findPoint(String(primitive.c_id));
      if (center) {
        const screen = this.sketchToScreen(center.x, center.y);
        ctx.arc(screen.x, screen.y, primitive.radius * this.view.scale, 0, TAU);
        ctx.stroke();
      }
    } else if (primitive.type === 'arc') {
      const center = this.findPoint(String(primitive.c_id));
      if (center) {
        const screen = this.sketchToScreen(center.x, center.y);
        const start = Number(primitive.start_angle);
        const end = Number(primitive.end_angle);
        // Canvas Y is flipped: a positive sketch angle is negative on screen.
        ctx.arc(
          screen.x,
          screen.y,
          primitive.radius * this.view.scale,
          -end,
          -start,
        );
        ctx.stroke();
      }
    } else if (
      primitive.type === 'ellipse' ||
      primitive.type === 'arc_of_ellipse'
    ) {
      const samples = this.ellipseSamples(primitive);
      if (samples && samples.length > 1) {
        const first = this.sketchToScreen(samples[0].x, samples[0].y);
        ctx.moveTo(first.x, first.y);
        for (let index = 1; index < samples.length; index += 1) {
          const point = this.sketchToScreen(samples[index].x, samples[index].y);
          ctx.lineTo(point.x, point.y);
        }
        ctx.stroke();
      }
    }
    ctx.setLineDash([]);
  }

  private drawConstraint(
    ctx: CanvasRenderingContext2D,
    primitive: SketchPrimitive,
  ): void {
    if (primitive.type === 'arc_rules' || primitive.type === 'arc_of_ellipse_rules') return;
    const anchor = this.constraintAnchor(primitive);
    if (!anchor) return;
    const screen = this.sketchToScreen(anchor.x, anchor.y);
    const dimension = this.dimensionKey(primitive) !== null;
    const selected = this.constraintSelection.has(primitive.id);
    const hovered = this.hoverConstraint === primitive.id;
    const conflicting = this.conflictingConstraints.has(primitive.id);
    const redundant =
      this.redundantConstraints.has(primitive.id) ||
      this.partiallyRedundantConstraints.has(primitive.id);
    const warning = conflicting
      ? this.theme.conflict
      : redundant
        ? this.theme.redundant
        : null;
    const text = dimension ? this.dimensionLabel(primitive) : this.constraintGlyph(primitive);
    ctx.font = `${dimension ? 12 : 11}px ui-sans-serif, system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const width = ctx.measureText(text).width + 10;
    const height = 18;
    ctx.fillStyle = hovered
      ? 'rgba(255,255,255,0.16)'
      : 'rgba(12,16,24,0.72)';
    ctx.strokeStyle = selected
      ? this.theme.selection
      : warning ??
        (dimension ? this.theme.dimension : this.theme.constraint);
    ctx.lineWidth = selected ? 1.8 : warning ? 1.7 : 1;
    const x = screen.x - width / 2;
    const y = screen.y - height / 2;
    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') {
      ctx.roundRect(x, y, width, height, 5);
    } else {
      ctx.rect(x, y, width, height);
    }
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle =
      warning ?? (dimension ? this.theme.dimension : this.theme.constraint);
    ctx.fillText(text, screen.x, screen.y + 0.5);
  }

  private drawPreview(ctx: CanvasRenderingContext2D): void {
    if (!this.cursor || !this.snap) return;
    if (this.tool === 'select' || this.pending.length === 0) return;
    const target = this.snap;
    const first = this.pending[0];
    ctx.strokeStyle = this.theme.preview;
    ctx.lineWidth = 1.3;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    if (this.tool === 'line' || this.tool === 'polyline') {
      const a = this.sketchToScreen(first.x, first.y);
      const b = this.sketchToScreen(target.x, target.y);
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    } else if (this.tool === 'rectangle') {
      const a = this.sketchToScreen(first.x, first.y);
      const b = this.sketchToScreen(target.x, target.y);
      ctx.rect(a.x, a.y, b.x - a.x, b.y - a.y);
      ctx.stroke();
    } else if (this.tool === 'circle') {
      const a = this.sketchToScreen(first.x, first.y);
      const radius =
        Math.hypot(target.x - first.x, target.y - first.y) * this.view.scale;
      ctx.arc(a.x, a.y, radius, 0, TAU);
      ctx.stroke();
    } else if (this.tool === 'arc') {
      if (this.pending.length === 1) {
        const a = this.sketchToScreen(first.x, first.y);
        const b = this.sketchToScreen(target.x, target.y);
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      } else {
        const center = this.pending[0];
        const start = this.pending[1];
        const centerScreen = this.sketchToScreen(center.x, center.y);
        const radius = Math.hypot(start.x - center.x, start.y - center.y);
        const startAngle = Math.atan2(start.y - center.y, start.x - center.x);
        const endAngle = Math.atan2(target.y - center.y, target.x - center.x);
        ctx.arc(
          centerScreen.x,
          centerScreen.y,
          radius * this.view.scale,
          -endAngle,
          -startAngle,
        );
        ctx.stroke();
      }
    } else if (this.tool === 'polygon') {
      const sides = this.polygonSideCount() ?? 6;
      const radius = Math.hypot(target.x - first.x, target.y - first.y);
      const angle0 = Math.atan2(target.y - first.y, target.x - first.x);
      for (let index = 0; index <= sides; index += 1) {
        const angle = angle0 + (Math.PI * 2 * index) / sides;
        const point = this.sketchToScreen(
          first.x + Math.cos(angle) * radius,
          first.y + Math.sin(angle) * radius,
        );
        if (index === 0) ctx.moveTo(point.x, point.y);
        else ctx.lineTo(point.x, point.y);
      }
      ctx.stroke();
    } else if (this.tool === 'circle3') {
      const second = this.pending[1];
      if (!second) {
        const a = this.sketchToScreen(first.x, first.y);
        const b = this.sketchToScreen(target.x, target.y);
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      } else {
        const frame = this.circumcircle(first, second, target);
        if (frame) {
          const center = this.sketchToScreen(frame.x, frame.y);
          ctx.arc(center.x, center.y, frame.radius * this.view.scale, 0, TAU);
          ctx.stroke();
        }
      }
    } else if (this.tool === 'ellipse' || this.tool === 'ellipseArc') {
      const second = this.pending[1];
      const third = this.pending[2];
      if (!second) {
        const a = this.sketchToScreen(first.x, first.y);
        const b = this.sketchToScreen(target.x, target.y);
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      } else {
        const definition = third
          ? this.ellipseDefinition(first, second, third)
          : this.ellipseDefinition(first, second, target);
        if (definition) {
          if (this.tool === 'ellipseArc' && third && this.pending[3]) {
            const start = ellipseParameterAt(definition.frame, this.pending[3]);
            const end = ellipseParameterAt(definition.frame, target);
            const samples = ellipsePolyline(
              definition.frame,
              start,
              start + arcSpan(start, end),
              72,
            );
            const firstPoint = this.sketchToScreen(samples[0].x, samples[0].y);
            ctx.moveTo(firstPoint.x, firstPoint.y);
            for (let index = 1; index < samples.length; index += 1) {
              const point = this.sketchToScreen(samples[index].x, samples[index].y);
              ctx.lineTo(point.x, point.y);
            }
            ctx.stroke();
          } else {
            const samples = ellipsePolyline(definition.frame, 0, Math.PI * 2, 72);
            const firstPoint = this.sketchToScreen(samples[0].x, samples[0].y);
            ctx.moveTo(firstPoint.x, firstPoint.y);
            for (let index = 1; index < samples.length; index += 1) {
              const point = this.sketchToScreen(samples[index].x, samples[index].y);
              ctx.lineTo(point.x, point.y);
            }
            ctx.stroke();
          }
        }
      }
    }
    ctx.setLineDash([]);
  }

  private drawSnap(ctx: CanvasRenderingContext2D): void {
    const snap = this.snap;
    if (!snap || !this.cursor) return;
    const screen = this.sketchToScreen(snap.x, snap.y);
    const special =
      snap.snap === 'midpoint' ||
      snap.snap === 'quadrant' ||
      snap.snap === 'intersection';
    ctx.strokeStyle = snap.snap === 'point'
      ? this.theme.selection
      : special
        ? this.theme.dimension
        : this.theme.axis;
    ctx.lineWidth = snap.snap === 'point' || special ? 1.6 : 1;
    if (snap.snap === 'intersection') {
      ctx.beginPath();
      ctx.moveTo(screen.x - 6, screen.y - 6);
      ctx.lineTo(screen.x + 6, screen.y + 6);
      ctx.moveTo(screen.x + 6, screen.y - 6);
      ctx.lineTo(screen.x - 6, screen.y + 6);
      ctx.stroke();
      return;
    }
    if (snap.snap === 'midpoint') {
      ctx.beginPath();
      ctx.moveTo(screen.x, screen.y - 6);
      ctx.lineTo(screen.x + 6, screen.y);
      ctx.lineTo(screen.x, screen.y + 6);
      ctx.lineTo(screen.x - 6, screen.y);
      ctx.closePath();
      ctx.stroke();
      return;
    }
    if (snap.snap === 'quadrant') {
      ctx.beginPath();
      ctx.arc(screen.x, screen.y, 6, 0, TAU);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(screen.x - 8, screen.y);
      ctx.lineTo(screen.x + 8, screen.y);
      ctx.moveTo(screen.x, screen.y - 8);
      ctx.lineTo(screen.x, screen.y + 8);
      ctx.stroke();
      return;
    }
    ctx.strokeRect(screen.x - 4, screen.y - 4, 8, 8);
    if (snap.snap === 'point') {
      ctx.beginPath();
      ctx.arc(screen.x, screen.y, 6.5, 0, TAU);
      ctx.stroke();
    }
  }

  private drawBoxSelection(
    ctx: CanvasRenderingContext2D,
    drag: Extract<DragState, { kind: 'box' }>,
  ): void {
    const a = this.sketchToScreen(drag.start.x, drag.start.y);
    const b = this.sketchToScreen(drag.current.x, drag.current.y);
    ctx.fillStyle = 'rgba(111,140,255,0.14)';
    ctx.strokeStyle = this.theme.geometry;
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 3]);
    ctx.fillRect(a.x, a.y, b.x - a.x, b.y - a.y);
    ctx.strokeRect(a.x, a.y, b.x - a.x, b.y - a.y);
    ctx.setLineDash([]);
  }

  // ---------- constraint geometry helpers ----------

  private points(): PointRecord[] {
    return this.primitives
      .filter((primitive) => primitive.type === 'point')
      .map((primitive) => ({
        id: primitive.id,
        x: (primitive as { x: number }).x,
        y: (primitive as { y: number }).y,
      }));
  }

  private findPoint(id: string): PointRecord | null {
    const primitive = this.primitives.find((item) => item.id === id);
    if (!primitive || primitive.type !== 'point') return null;
    return { id: primitive.id, x: primitive.x, y: primitive.y };
  }

  private primitiveOf(id: string): SketchPrimitive | null {
    return this.primitives.find((item) => item.id === id) ?? null;
  }

  private constraintAnchor(
    primitive: SketchPrimitive | null,
  ): { x: number; y: number } | null {
    if (!primitive) return null;
    const offset = primitive.label_offset ?? { x: 0, y: 0 };
    const dimension = this.dimensionKey(primitive) !== null;
    const withOffset = (point: { x: number; y: number }): { x: number; y: number } => ({
      x: point.x + offset.x,
      // Badges sit a few pixels off the curve so clicking the line still
      // selects the line. Dimension labels get a slightly larger default
      // offset, which also keeps them clickable when they annotate a line.
      y:
        point.y +
        offset.y +
        (dimension ? (primitive.label_offset ? 0 : 16) : 14) / this.view.scale,
    });
    const value = primitive as unknown as Record<string, unknown>;
    const midpoint = (
      a: { x: number; y: number } | null,
      b: { x: number; y: number } | null,
    ) => (a && b ? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } : null);
    const lineMid = (id: unknown): { x: number; y: number } | null => {
      const line = this.primitives.find((item) => item.id === String(id));
      if (!line || line.type !== 'line') return null;
      const start = this.findPoint(String(line.p1_id));
      const end = this.findPoint(String(line.p2_id));
      return midpoint(start, end);
    };
    if (
      primitive.type === 'p2p_distance' ||
      primitive.type === 'p2p_coincident' ||
      primitive.type === 'p2p_angle'
    ) {
      const point = midpoint(
        this.findPoint(String(value.p1_id)),
        this.findPoint(String(value.p2_id)),
      );
      return point ? withOffset(point) : null;
    }
    if (primitive.type === 'p2l_distance') {
      const target = this.findPoint(String(value.p_id));
      const line = lineMid(value.l_id);
      const point = midpoint(target, line);
      return point ? withOffset(point) : null;
    }
    if (primitive.type === 'horizontal_l' || primitive.type === 'vertical_l') {
      const point = lineMid(value.l_id);
      return point ? withOffset({ x: point.x, y: point.y }) : null;
    }
    if (primitive.type === 'parallel' || primitive.type === 'perpendicular_ll' || primitive.type === 'l2l_angle_ll') {
      const a = lineMid(value.l1_id);
      const b = lineMid(value.l2_id);
      const point = midpoint(a, b);
      return point ? withOffset(point) : null;
    }
    if (primitive.type === 'equal_length' || primitive.type === 'equal_radius_cc' || primitive.type === 'equal_radius_aa' || primitive.type === 'equal_radius_ca' || primitive.type === 'tangent_cc' || primitive.type === 'tangent_aa' || primitive.type === 'tangent_ca') {
      const ids = [value.l1_id, value.l2_id, value.c1_id, value.c2_id, value.a1_id, value.a2_id, value.c_id, value.a_id].filter(Boolean);
      let sum = { x: 0, y: 0 };
      let count = 0;
      for (const id of ids) {
        const point = this.constraintTargetCenter(String(id));
        if (point) {
          sum = { x: sum.x + point.x, y: sum.y + point.y };
          count += 1;
        }
      }
      return count > 0 ? withOffset({ x: sum.x / count, y: sum.y / count }) : null;
    }
    if (primitive.type === 'tangent_lc' || primitive.type === 'tangent_la') {
      const line = lineMid(value.l_id);
      const target = this.constraintTargetCenter(String(value.c_id ?? value.a_id));
      const point = midpoint(line, target);
      return point ? withOffset(point) : null;
    }
    if (primitive.type === 'circle_radius' || primitive.type === 'arc_radius' || primitive.type === 'circle_diameter' || primitive.type === 'arc_diameter') {
      const target = this.constraintTargetCenter(String(value.c_id ?? value.a_id));
      if (!target) return null;
      return withOffset({ x: target.x + 0.7 * target.radius, y: target.y + 0.7 * target.radius });
    }
    if (primitive.type === 'point_on_line_pl' || primitive.type === 'point_on_circle' || primitive.type === 'point_on_arc') {
      const point = this.findPoint(String(value.p_id));
      return point ? withOffset({ x: point.x, y: point.y }) : null;
    }
    const ids = [value.l_id, value.c_id, value.a_id, value.e_id].filter(
      (item): item is string => typeof item === 'string',
    );
    for (const id of ids) {
      const point = this.constraintTargetCenter(id);
      if (point) return withOffset({ x: point.x, y: point.y });
    }
    return null;
  }

  private constraintTargetCenter(
    id: string,
  ): { x: number; y: number; radius: number } | null {
    const primitive = this.primitives.find((item) => item.id === id);
    if (!primitive) return null;
    if (primitive.type === 'line') {
      const start = this.findPoint(String(primitive.p1_id));
      const end = this.findPoint(String(primitive.p2_id));
      if (!start || !end) return null;
      return {
        x: (start.x + end.x) / 2,
        y: (start.y + end.y) / 2,
        radius: Math.hypot(end.x - start.x, end.y - start.y) / 2,
      };
    }
    if (primitive.type === 'circle' || primitive.type === 'arc') {
      const center = this.findPoint(String(primitive.c_id));
      if (!center) return null;
      return { x: center.x, y: center.y, radius: primitive.radius };
    }
    if (primitive.type === 'point') {
      return { x: primitive.x, y: primitive.y, radius: 0 };
    }
    return null;
  }

  private constraintGlyph(primitive: SketchPrimitive): string {
    switch (primitive.type) {
      case 'horizontal_l':
      case 'horizontal_pp':
        return 'H';
      case 'vertical_l':
      case 'vertical_pp':
        return 'V';
      case 'parallel':
        return '∥';
      case 'perpendicular_ll':
        return '⊥';
      case 'p2p_coincident':
        return '◎';
      case 'equal_length':
      case 'equal_radius_cc':
      case 'equal_radius_aa':
      case 'equal_radius_ca':
        return '=';
      case 'tangent_lc':
      case 'tangent_la':
      case 'tangent_cc':
      case 'tangent_aa':
      case 'tangent_ca':
        return 'T';
      case 'point_on_line_pl':
      case 'point_on_circle':
      case 'point_on_arc':
        return '⌖';
      default:
        return '·';
    }
  }

  private dimensionLabel(primitive: SketchPrimitive): string {
    const value = primitive as unknown as Record<string, unknown>;
    if (primitive.type === 'p2p_distance' || primitive.type === 'p2l_distance') {
      return formatNumber(Number(value.distance));
    }
    if (primitive.type === 'circle_radius' || primitive.type === 'arc_radius') {
      return `R${formatNumber(Number(value.radius))}`;
    }
    if (primitive.type === 'p2p_angle' || primitive.type === 'l2l_angle_ll') {
      return formatAngle(Number(value.angle));
    }
    return '?';
  }

  private countersFromPrimitives(): void {
    const maxOf = (prefix: string): number => {
      let max = 0;
      for (const primitive of this.primitives) {
        if (!primitive.id.startsWith(prefix)) continue;
        const value = Number(primitive.id.slice(prefix.length));
        if (Number.isFinite(value)) max = Math.max(max, value);
      }
      return max;
    };
    this.counters = {
      p: maxOf('p'),
      l: maxOf('l'),
      o: maxOf('o'),
      a: maxOf('a'),
      e: maxOf('e'),
      k: maxOf('k'),
    };
  }

  private addPoint(x: number, y: number): string {
    const id = this.nextId('p');
    this.primitives.push({ id, type: 'point', x, y, fixed: false });
    return id;
  }

  private nextId(prefix: 'p' | 'l' | 'o' | 'a' | 'e' | 'k'): string {
    let id: string;
    do {
      this.counters[prefix] += 1;
      id = `${prefix}${this.counters[prefix]}`;
    } while (this.primitives.some((primitive) => primitive.id === id));
    return id;
  }

  private require<T extends Element>(selector: string, root: ParentNode): T {
    const element = root.querySelector<T>(selector);
    if (!element) throw new Error(`Missing sketch control: ${selector}`);
    return element;
  }
}