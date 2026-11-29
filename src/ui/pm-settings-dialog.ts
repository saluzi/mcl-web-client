/**
 * PM node settings dialog.
 *
 * The Add PM flow resolves a creator through the model picker, calls
 * `/api/v1/pm/init` and then opens this window with the returned
 * `editor_init`. The dialog is a visual JSON editor:
 *
 * - "可视化" mode edits the document tree,
 * - "源码" mode edits the same document as JSON text,
 *
 * and both modes write to the same value, so switching never loses an edit.
 * Confirming validates the root object and hands the edited `editor_init` back
 * to `App`, which applies it to the initial FeatureCollection and creates the
 * PM node.
 *
 * The advanced layouts are chosen from the creator group and, for loaders,
 * from the definition:
 *
 * - `loader` creators with `support_shp_writer` show the shape list (no
 *   reference panel). Confirming with a non-empty list writes every listed
 *   OCC shape to a file of the loader's type and creates one loader node per
 *   shape; an empty list keeps the regular single-node flow. Loaders without
 *   `support_shp_writer` hide the side panel entirely.
 * - `creator` creators keep the vertex list on the left. When
 *   `use_vertexs_coordinates` is `true` and the list is not empty, the effective
 *   `coordinates` field is replaced by the collected vertex points.
 * - `operator` / `writer` creators use a three-column layout: a shape list, a
 *   PM node reference list and the same JSON editor. The shape list accepts
 *   every OCC topology kind, supplies the vertex subset for `coordinates` and,
 *   when `auto_create_assist_shapes_id_list` is `true`, generates
 *   `assist_shapes_id_list` through the injected kernel-aware builder. The
 *   reference list appends each referenced document's features and merges its
 *   `model_global_param` in list order.
 */
import type { Content, JsonEditor } from 'vanilla-jsoneditor';
import 'vanilla-jsoneditor/themes/jse-theme-dark.css';
import {
  buildPmSettingsResult,
  type PmInitResult,
  type PmReferenceDocument,
  type PmSettingsResult,
} from '../cad/pm-init';
import { loaderShapeWriterFormat } from '../cad/pm-loader';
import type { PmModelSelection } from '../cad/pm-definitions';
import { isPmCancelledError } from '../cad/pm-client';
import type {
  AssistShapeSource,
  AssistShapesIdEntry,
  AssistShapesOptions,
} from '../cad/assist-shapes';
import { FloatingDialog } from './floating-dialog';
import { t, type MessageKey } from './i18n';
import { icon } from './icons';
import {
  PmShapeList,
  type PmShapeItem,
  type PmShapeRef,
  type PmShapeSource,
} from './pm-shape-list';
import {
  PmReferenceList,
  type PmReferenceItem,
  type PmReferenceSource,
} from './pm-reference-list';
import {
  PmVertexList,
  type PmVertexItem,
  type PmVertexRef,
  type PmVertexSource,
} from './pm-vertex-list';

export type PmSettingsView = 'visual' | 'source';
export type PmSettingsVariant = 'basic' | 'advanced';
/**
 * Which advanced side panels the dialog renders (chosen from the creator
 * group and the loader definition):
 *
 * - `vertex`: creator/loader vertex list (coordinates substitution),
 * - `collection`: operator/writer shape + PM reference lists,
 * - `shapes`: loaders with `support_shp_writer` — one exported file per shape,
 * - `basic`: no side panel (also used by loaders without shape writing).
 */
export type PmSettingsLayout = 'basic' | 'vertex' | 'collection' | 'shapes';

/** Vertex getters backed by the geometry tree / primitive list / pick tree. */
export interface PmSettingsVertexSources {
  geometry: () => PmVertexRef[];
  primitive: () => PmVertexRef[];
  pick: () => PmVertexRef[];
}

/** Shape getters for the operator / writer advanced layout. */
export interface PmSettingsShapeSources {
  geometry: () => PmShapeRef[];
  primitive: () => PmShapeRef[];
  pick: () => PmShapeRef[];
}

/** PM reference getters for the operator / writer advanced layout. */
export interface PmSettingsReferenceSource {
  /** Referenced PM nodes, in selection order. */
  nodes: () => PmReferenceSource[];
  /**
   * Result shapes of the scene-tree item at a 0-based index; used by the
   * no-parent, no-independent-flag branch of `assist_shapes_id_list`.
   */
  sceneTreeShapes: (index: number) => any[];
}

/**
 * Kernel-aware builder injected by `App`. The dialog extracts the flags and
 * ordered shapes; the builder traverses the live OCCT shapes.
 */
export type PmSettingsAssistBuilder = (
  items: readonly AssistShapeSource[],
  options: AssistShapesOptions,
) => AssistShapesIdEntry[];

/**
 * Chrome strings for a dialog reuse. The loader import opens this dialog to
 * configure the parameters shared by a batch of loader nodes; overriding the
 * title/hint/confirm keeps that flow from reading like node creation.
 */
export interface PmSettingsDialogLabels {
  titleKey?: MessageKey;
  kickerKey?: MessageKey;
  hintKey?: MessageKey;
  confirmKey?: MessageKey;
}

export interface PmSettingsDialogOptions {
  selection: PmModelSelection;
  init: PmInitResult;
  /** Basic JSON editor or an advanced editor with side panels. */
  variant?: PmSettingsVariant;
  /** Optional chrome overrides; default keys are restored on close. */
  labels?: PmSettingsDialogLabels;
  /** Required for the creator/loader variant's three vertex source buttons. */
  vertexSources?: PmSettingsVertexSources;
  /** Required for the operator/writer variant's three shape source buttons. */
  shapeSources?: PmSettingsShapeSources;
  /** Required for the operator/writer variant's PM reference list. */
  referenceSource?: PmSettingsReferenceSource;
  /** Required to generate `assist_shapes_id_list`; injected by `App`. */
  buildAssistShapes?: PmSettingsAssistBuilder;
  onVerticesAdded?: (source: PmVertexSource, count: number) => void;
  onShapesAdded?: (source: PmShapeSource, count: number) => void;
  onReferencesAdded?: (count: number) => void;
  onConfirm: (result: PmSettingsResult) => Promise<void> | void;
  /**
   * Loader shape-writing confirmation: called instead of `onConfirm` when the
   * shape list has rows. `base` is the edited document applied to the
   * `/pm/init` FeatureCollection; the callback serializes every listed shape,
   * creates one loader node per shape and reports failures.
   */
  onConfirmLoaderShapes?: (
    base: PmSettingsResult,
    shapes: PmShapeItem[],
  ) => Promise<void> | void;
  onCancel?: () => void;
}

type EditorModule = typeof import('vanilla-jsoneditor');
type EditorMode = import('vanilla-jsoneditor').Mode;

/** The enum type is not string-compatible; the runtime values are. */
const editorMode = (mode: 'tree' | 'text'): EditorMode =>
  mode as unknown as EditorMode;

let editorModule: Promise<EditorModule> | null = null;

function loadEditorModule(): Promise<EditorModule> {
  editorModule ??= import('vanilla-jsoneditor').catch((error: unknown) => {
    // Do not cache a failed dynamic import: reopening the dialog may retry.
    editorModule = null;
    throw error;
  });
  return editorModule;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function modelLabel(selection: PmModelSelection): string {
  const label = selection.creator_define.label;
  return typeof label === 'string' && label.trim() ? label.trim() : selection.creator_key;
}

const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

export class PmSettingsDialog {
  private readonly modal = this.require<HTMLElement>('#pm-settings-modal');
  private readonly dialog = this.require<HTMLElement>('#pm-settings-dialog');
  private readonly floating = new FloatingDialog({
    overlay: this.modal,
    dialog: this.dialog,
    handle: this.require<HTMLElement>('#pm-settings-dialog .script-head'),
    minWidth: 320,
    minHeight: 280,
  });
  private readonly titleHost = this.require<HTMLElement>('#pm-settings-title');
  private readonly kickerHost = this.require<HTMLElement>('#pm-settings-kicker');
  private readonly hintHost = this.require<HTMLElement>('#pm-settings-hint');
  private readonly editorHost = this.require<HTMLElement>('#pm-settings-editor');
  private readonly modelHost = this.require<HTMLElement>('#pm-settings-model');
  private readonly statusHost = this.require<HTMLElement>('#pm-settings-status');
  private readonly errorHost = this.require<HTMLElement>('#pm-settings-error');
  private readonly loadingHost = this.require<HTMLElement>('#pm-settings-loading');
  private readonly confirmButton = this.require<HTMLButtonElement>('#pm-settings-confirm');
  private readonly cancelButton = this.require<HTMLButtonElement>('#pm-settings-cancel');
  private readonly closeButton = this.require<HTMLButtonElement>('#pm-settings-close');
  private readonly viewButtons = [
    ...document.querySelectorAll<HTMLButtonElement>('[data-pm-settings-view]'),
  ];
  private readonly vertexPanel = this.require<HTMLElement>('#pm-vertex-panel');
  private readonly vertexCountHost = this.require<HTMLElement>('#pm-vertex-count');
  private readonly vertexHintHost = this.require<HTMLElement>('#pm-vertex-hint');
  private readonly vertexUpButton = this.require<HTMLButtonElement>('#pm-vertex-up');
  private readonly vertexDownButton = this.require<HTMLButtonElement>('#pm-vertex-down');
  private readonly vertexClearButton =
    this.require<HTMLButtonElement>('#pm-vertex-clear');
  private readonly vertexSourceButtons = [
    ...document.querySelectorAll<HTMLButtonElement>('[data-pm-vertex-source]'),
  ];
  private readonly vertexList = new PmVertexList(
    this.require<HTMLElement>('#pm-vertex-list'),
    this.vertexCountHost,
    this.vertexHintHost,
    () => {
      this.renderVertexActions();
      this.refreshSubstitutions();
    },
  );

  private readonly shapePanel = this.require<HTMLElement>('#pm-shape-panel');
  private readonly shapeCountHost = this.require<HTMLElement>('#pm-shape-count');
  private readonly shapeHintHost = this.require<HTMLElement>('#pm-shape-hint');
  private readonly shapeUpButton = this.require<HTMLButtonElement>('#pm-shape-up');
  private readonly shapeDownButton = this.require<HTMLButtonElement>('#pm-shape-down');
  private readonly shapeClearButton = this.require<HTMLButtonElement>('#pm-shape-clear');
  private readonly shapeDeleteButton = this.require<HTMLButtonElement>('#pm-shape-delete');
  private readonly shapeSourceButtons = [
    ...document.querySelectorAll<HTMLButtonElement>('[data-pm-shape-source]'),
  ];
  private readonly shapeList = new PmShapeList(
    this.require<HTMLElement>('#pm-shape-list'),
    this.shapeCountHost,
    this.shapeHintHost,
    () => {
      this.renderShapeActions();
      this.refreshSubstitutions();
    },
  );

  private readonly referencePanel = this.require<HTMLElement>('#pm-reference-panel');
  private readonly referenceCountHost = this.require<HTMLElement>('#pm-reference-count');
  private readonly referenceHintHost = this.require<HTMLElement>('#pm-reference-hint');
  private readonly referenceUpButton =
    this.require<HTMLButtonElement>('#pm-reference-up');
  private readonly referenceDownButton =
    this.require<HTMLButtonElement>('#pm-reference-down');
  private readonly referenceClearButton =
    this.require<HTMLButtonElement>('#pm-reference-clear');
  private readonly referenceDeleteButton =
    this.require<HTMLButtonElement>('#pm-reference-delete');
  private readonly referenceSourceButtons = [
    ...document.querySelectorAll<HTMLButtonElement>('[data-pm-reference-source]'),
  ];
  private readonly referenceList = new PmReferenceList(
    this.require<HTMLElement>('#pm-reference-list'),
    this.referenceCountHost,
    this.referenceHintHost,
    () => this.renderReferenceActions(),
  );

  private options: PmSettingsDialogOptions | null = null;
  private variant: PmSettingsVariant = 'basic';
  private labels: PmSettingsDialogLabels = {};
  private layout: PmSettingsLayout = 'basic';
  private editor: JsonEditor | null = null;
  private editorReady = false;
  private editorFailed: string | null = null;
  private mountToken = 0;
  private view: PmSettingsView = 'visual';
  private value: Record<string, unknown> = {};
  private contentError: string | null = null;
  private invalidJson = false;
  private busy = false;
  private error: string | null = null;
  private returnFocus: HTMLElement | null = null;
  /** Ignore editor onChange while we set the content ourselves. */
  private suppressChange = false;

  constructor() {
    this.confirmButton.addEventListener('click', () => void this.confirm());
    this.cancelButton.addEventListener('click', () => this.cancel());
    this.closeButton.addEventListener('click', () => this.cancel());
    for (const button of this.viewButtons) {
      button.addEventListener('click', () => {
        const view = button.dataset.pmSettingsView;
        if (view === 'visual' || view === 'source') this.setView(view);
      });
    }
    for (const button of this.vertexSourceButtons) {
      button.addEventListener('click', () => {
        const source = button.dataset.pmVertexSource as PmVertexSource | undefined;
        if (source === 'geometry' || source === 'primitive' || source === 'pick') {
          this.addVertices(source);
        }
      });
    }
    this.vertexUpButton.addEventListener('click', () => {
      this.vertexList.move(-1);
    });
    this.vertexDownButton.addEventListener('click', () => {
      this.vertexList.move(1);
    });
    this.vertexClearButton.addEventListener('click', () => {
      this.vertexList.clear();
    });
    for (const button of this.shapeSourceButtons) {
      button.addEventListener('click', () => {
        const source = button.dataset.pmShapeSource as PmShapeSource | undefined;
        if (source === 'geometry' || source === 'primitive' || source === 'pick') {
          this.addShapes(source);
        }
      });
    }
    this.shapeUpButton.addEventListener('click', () => {
      this.shapeList.move(-1);
    });
    this.shapeDownButton.addEventListener('click', () => {
      this.shapeList.move(1);
    });
    this.shapeClearButton.addEventListener('click', () => {
      this.shapeList.clear();
    });
    this.shapeDeleteButton.addEventListener('click', () => {
      this.shapeList.removeSelected();
    });
    for (const button of this.referenceSourceButtons) {
      button.addEventListener('click', () => this.addReferences());
    }
    this.referenceUpButton.addEventListener('click', () => {
      this.referenceList.move(-1);
    });
    this.referenceDownButton.addEventListener('click', () => {
      this.referenceList.move(1);
    });
    this.referenceClearButton.addEventListener('click', () => {
      this.referenceList.clear();
    });
    this.referenceDeleteButton.addEventListener('click', () => {
      this.referenceList.removeSelected();
    });
    document.addEventListener(
      'keydown',
      (event) => {
        if (!this.isOpen || event.key !== 'Escape' || this.busy) return;
        event.preventDefault();
        event.stopPropagation();
        this.cancel();
      },
      true,
    );
  }

  get isOpen(): boolean {
    return this.modal.classList.contains('is-open');
  }

  /** Current editor tab: the visual tree or the JSON source. */
  getView(): PmSettingsView {
    return this.view;
  }

  /** Latest edited document, or `null` when the JSON source does not parse. */
  getValue(): Record<string, unknown> | null {
    const read = this.readEditorValue();
    return read.error ? null : (read.value as Record<string, unknown>);
  }

  /** `basic` or `advanced`; the advanced variant owns the vertex list. */
  getVariant(): PmSettingsVariant {
    return this.variant;
  }

  /** Rows currently held by the advanced dialog's vertex list, in order. */
  getVertexItems(): PmVertexItem[] {
    return this.vertexList.getItems();
  }

  /** Side-panel layout currently rendered. */
  getLayout(): PmSettingsLayout {
    return this.layout;
  }

  /** Rows currently held by the operator/writer shape list, in order. */
  getShapeItems(): PmShapeItem[] {
    return this.shapeList.getItems();
  }

  /** PM nodes currently referenced by the operator/writer dialog, in order. */
  getReferenceItems(): PmReferenceItem[] {
    return this.referenceList.getItems();
  }

  /** True when the active shape/vertex list replaces `coordinates`. */
  isVertexSubstitutionActive(): boolean {
    if (this.layout === 'vertex') return this.vertexList.isSubstitutionActive();
    if (this.layout === 'collection') return this.shapeList.isSubstitutionActive();
    return false;
  }

  /** The creator selection this dialog was opened with. */
  getSelection(): PmModelSelection | null {
    return this.options?.selection ?? null;
  }

  /** Initial creator settings this dialog was opened with. */
  getInit(): PmInitResult | null {
    return this.options?.init ?? null;
  }

  getError(): string | null {
    return this.error;
  }

  getConfirmLabel(): string {
    return this.busy
      ? t('pmSettings.creating')
      : t(this.labels.confirmKey ?? 'pmSettings.confirm');
  }

  open(options: PmSettingsDialogOptions): void {
    this.options = options;
    this.labels = options.labels ?? {};
    this.variant = options.variant === 'advanced' ? 'advanced' : 'basic';
    this.applyChromeLabels();
    this.value = cloneJson(options.init.editorInit);
    this.view = 'visual';
    this.contentError = null;
    this.invalidJson = false;
    this.busy = false;
    this.error = null;
    this.editorFailed = null;
    this.layout = this.resolveLayout(options);
    this.applyShapeHint();
    this.vertexList.reset();
    this.shapeList.reset();
    this.referenceList.reset();
    this.returnFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.renderChrome();
    this.floating.attach();
    this.modal.classList.add('is-open');
    this.floating.ensureFullyVisible();
    this.refreshTheme();
    this.applyEditorContent();
    this.refreshSubstitutions();
    void this.mountEditor();
    window.requestAnimationFrame(() => this.confirmButton.focus());
  }

  cancel(): void {
    if (!this.isOpen || this.busy) return;
    const onCancel = this.options?.onCancel;
    this.close();
    onCancel?.();
  }

  close(): void {
    if (!this.isOpen) return;
    this.modal.classList.remove('is-open');
    this.mountToken += 1;
    this.options = null;
    this.labels = {};
    this.applyChromeLabels();
    const focus = this.returnFocus;
    this.returnFocus = null;
    if (focus?.isConnected) focus.focus();
  }

  /** Programmatic value update, used by tests and future advanced variants. */
  setValue(value: Record<string, unknown>): void {
    this.value = cloneJson(value);
    this.invalidJson = false;
    this.contentError = null;
    this.error = null;
    this.applyEditorContent();
    this.renderChrome();
    this.refreshSubstitutions();
  }

  setView(view: PmSettingsView): void {
    if (!this.isOpen || this.view === view || this.busy) return;
    // Carry the edited document across views without baking in the vertex
    // substitution: the list only replaces `coordinates` on output, so the
    // user's own field value survives a visual/source round-trip.
    const read = this.readEditorValue(false);
    if (read.error) {
      this.invalidJson = true;
      this.contentError = read.error;
      this.renderStatus();
      return;
    }
    this.value = (read.value ?? {}) as Record<string, unknown>;
    this.view = view;
    this.invalidJson = false;
    this.contentError = null;
    this.error = null;
    this.renderChrome();
    if (this.editor) {
      this.suppressChange = true;
      this.editor.updateProps({
        mode: editorMode(view === 'source' ? 'text' : 'tree'),
        content: { json: this.value },
      });
      this.suppressChange = false;
    }
    this.applyEditorMode();
    this.refreshSubstitutions();
    if (this.editor) window.requestAnimationFrame(() => this.editor?.focus());
  }

  refreshLanguage(): void {
    if (!this.isOpen) return;
    this.applyShapeHint();
    this.vertexList.refreshLanguage();
    this.shapeList.refreshLanguage();
    this.referenceList.refreshLanguage();
    this.applyChromeLabels();
    this.renderChrome();
  }

  // ---------- advanced side panels ----------

  /**
   * `creator` creators keep the vertex-only advanced panel; `operator` /
   * `writer` get the shape + reference collection layout. Loaders depend on
   * their definition: `support_shp_writer` loaders expose the shape list so
   * every row can be written to a file, while every other loader hides the
   * panel entirely (it has no use). All layouts share the same editor.
   */
  private resolveLayout(options: PmSettingsDialogOptions): PmSettingsLayout {
    const group = options.selection.creator_group;
    // Loader layouts are driven by the definition, not by the basic/advanced
    // preference: the shape list *is* the loader's payload when the definition
    // supports writing shapes, and is useless otherwise.
    if (group === 'loader') {
      return options.selection.creator_define.support_shp_writer === true
        ? 'shapes'
        : 'basic';
    }
    if (options.variant !== 'advanced') return 'basic';
    return group === 'operator' || group === 'writer' ? 'collection' : 'vertex';
  }

  private addVertices(source: PmVertexSource): void {
    if (this.layout !== 'vertex') return;
    const getter = this.options?.vertexSources?.[source];
    const refs = getter ? getter() : [];
    const added = this.vertexList.append(refs, source);
    this.options?.onVerticesAdded?.(source, added);
    this.refreshSubstitutions();
  }

  private addShapes(source: PmShapeSource): void {
    if (this.layout !== 'collection' && this.layout !== 'shapes') return;
    const getter = this.options?.shapeSources?.[source];
    const refs = getter ? getter() : [];
    const added = this.shapeList.append(refs, source);
    this.options?.onShapesAdded?.(source, added);
    this.refreshSubstitutions();
  }

  private addReferences(): void {
    if (this.layout !== 'collection') return;
    const refs = this.options?.referenceSource?.nodes() ?? [];
    const added = this.referenceList.append(refs);
    this.options?.onReferencesAdded?.(added);
  }

  /**
   * Read-time list substitution.
   *
   * - `coordinates` is replaced only when `use_vertexs_coordinates` is `true`
   *   and the active list has at least one vertex row, so the user's own field
   *   value survives while the list cannot contribute points.
   * - `assist_shapes_id_list` is generated only in the collection layout, only
   *   when `auto_create_assist_shapes_id_list` is `true`, and only while a
   *   builder is injected; an empty shape list therefore clears the field.
   */
  private applyAdvancedLists(value: unknown): unknown {
    // The loader shape list describes files to write, not substitutions for
    // the shared document, so it never rewrites `coordinates` or the assist
    // list. `basic` has no list at all.
    if (this.layout === 'basic' || this.layout === 'shapes' || !isRecord(value)) {
      return value;
    }

    if (this.layout === 'vertex') {
      if (value.use_vertexs_coordinates !== true) return value;
      const points = this.vertexList.getPoints();
      if (points.length === 0) return value;
      return { ...value, coordinates: points };
    }

    let next = value;
    if (value.use_vertexs_coordinates === true) {
      const points = this.shapeList.getVertexPoints();
      if (points.length > 0) next = { ...next, coordinates: points };
    }
    if (value.auto_create_assist_shapes_id_list === true) {
      next = { ...next, assist_shapes_id_list: this.buildAssistShapeEntries(value) };
    }
    return next;
  }

  private buildAssistShapeEntries(
    value: Record<string, unknown>,
  ): AssistShapesIdEntry[] {
    const builder = this.options?.buildAssistShapes;
    if (!builder) {
      return Array.isArray(value.assist_shapes_id_list)
        ? cloneJson(value.assist_shapes_id_list) as AssistShapesIdEntry[]
        : [];
    }
    // The reference implementation defaults `assist_shapes_has_parent_shape` to
    // true; `assist_shapes_have_no_parent` must be explicitly on. The
    // scene-tree branch is only consulted when both are off.
    const hasParentShape = value.assist_shapes_has_parent_shape !== false;
    const haveNoParent = value.assist_shapes_have_no_parent === true;
    const rawIndex = value.assist_shapes_parent_scene_tree_item_index;
    const parentIndex =
      typeof rawIndex === 'number' && Number.isInteger(rawIndex) && rawIndex >= 0
        ? rawIndex
        : 0;
    const sceneTreeShapes =
      hasParentShape || haveNoParent
        ? []
        : (this.options?.referenceSource?.sceneTreeShapes(parentIndex) ?? []);
    const items: AssistShapeSource[] = this.shapeList
      .getItems()
      .filter((item) => Boolean(item.shape))
      .map((item) => ({
        shape: item.shape,
        kind: item.kind,
        name: item.name || null,
      }));
    return builder(items, { hasParentShape, haveNoParent, sceneTreeShapes });
  }

  private refreshSubstitutions(): void {
    if (this.layout === 'basic') return;
    const read = this.readEditorValue(false);
    const flag =
      !read.error && isRecord(read.value) && read.value.use_vertexs_coordinates === true;
    if (this.layout === 'vertex') {
      this.vertexList.setSubstitutionActive(Boolean(flag));
    } else if (this.layout === 'shapes') {
      this.shapeList.setSubstitutionActive(false);
    } else {
      this.shapeList.setSubstitutionActive(Boolean(flag));
    }
    this.renderPanels();
  }

  private renderPanels(): void {
    const advanced = this.layout !== 'basic';
    const collection = this.layout === 'collection';
    const shapes = this.layout === 'shapes';
    this.vertexPanel.hidden = this.layout !== 'vertex';
    this.shapePanel.hidden = !(collection || shapes);
    this.referencePanel.hidden = !collection;
    this.dialog.classList.toggle('is-advanced', advanced);
    this.dialog.classList.toggle('is-collection', collection);
    this.dialog.classList.toggle('is-shapes', shapes);
    for (const button of this.vertexSourceButtons) {
      button.disabled = this.layout !== 'vertex' || !this.options?.vertexSources;
    }
    for (const button of this.shapeSourceButtons) {
      button.disabled = !(collection || shapes) || !this.options?.shapeSources;
    }
    for (const button of this.referenceSourceButtons) {
      button.disabled = !collection || !this.options?.referenceSource;
    }
    this.renderVertexActions();
    this.renderShapeActions();
    this.renderReferenceActions();
  }

  /**
   * Point the shape list at the loader's target file type. In the collection
   * layout it keeps the substitution hint; loader shape writing explains that
   * every row becomes its own file and node.
   */
  private applyShapeHint(): void {
    const selection = this.options?.selection;
    const format =
      this.layout === 'shapes' && selection
        ? loaderShapeWriterFormat(selection.creator_define)
        : null;
    this.shapeList.setHint(
      this.layout === 'shapes'
        ? format
          ? t('pmSettings.loaderShapeHint', { format: format.toUpperCase() })
          : t('pmSettings.loaderShapeHintUnknown')
        : null,
    );
  }

  private renderVertexActions(): void {
    this.vertexUpButton.disabled = !this.vertexList.canMoveUp();
    this.vertexDownButton.disabled = !this.vertexList.canMoveDown();
    this.vertexClearButton.disabled = this.vertexList.isEmpty();
  }

  private renderShapeActions(): void {
    this.shapeUpButton.disabled = !this.shapeList.canMoveUp();
    this.shapeDownButton.disabled = !this.shapeList.canMoveDown();
    this.shapeClearButton.disabled = this.shapeList.isEmpty();
    this.shapeDeleteButton.disabled = !this.shapeList.hasSelection();
  }

  private renderReferenceActions(): void {
    this.referenceUpButton.disabled = !this.referenceList.canMoveUp();
    this.referenceDownButton.disabled = !this.referenceList.canMoveDown();
    this.referenceClearButton.disabled = this.referenceList.isEmpty();
    this.referenceDeleteButton.disabled = !this.referenceList.hasSelection();
  }

  /** Follow the app theme for the embedded editor colours. */
  refreshTheme(theme?: string): void {
    const resolved =
      theme ??
      (document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');
    this.editorHost.classList.toggle('jse-theme-dark', resolved === 'dark');
  }

  // ---------- editor lifecycle ----------

  private async mountEditor(): Promise<void> {
    if (this.editor) {
      this.editorReady = true;
      this.applyEditorContent();
      this.applyEditorMode();
      this.renderChrome();
      return;
    }
    const token = ++this.mountToken;
    this.loadingHost.hidden = false;
    this.renderChrome();
    try {
      const module = await loadEditorModule();
      if (token !== this.mountToken) return;
      if (!this.editor) {
        this.editor = module.createJSONEditor({
          target: this.editorHost,
          props: {
            content: { json: this.value },
            mode: editorMode('tree'),
            mainMenuBar: true,
            navigationBar: true,
            statusBar: true,
            indentation: 2,
            askToFormat: true,
            ariaLabel: t('pmSettings.editorAria'),
            // The dialog owns the visual/source switch; drop the editor's
            // duplicate text/tree/table menu so there is only one control.
            onRenderMenu: (items: Array<{ type: string; text?: string }>) =>
              items.filter(
                (item) =>
                  !(
                    item.type === 'button' &&
                    (item.text === 'text' ||
                      item.text === 'tree' ||
                      item.text === 'table')
                  ),
              ),
            onChange: (
              content: Content,
              _previous: Content,
              status: { contentErrors: unknown },
            ) => this.onEditorChange(content, status.contentErrors),
            onChangeMode: (mode: string) => {
              if (this.suppressChange) return;
              if (mode === 'text') this.setView('source');
              else this.setView('visual');
            },
            onError: (error: Error) => {
              this.invalidJson = true;
              this.contentError = error.message;
              this.renderChrome();
            },
          },
        });
      }
      this.editorReady = true;
      this.editorFailed = null;
      this.applyEditorMode();
    } catch (error) {
      this.editorReady = false;
      this.editorFailed = error instanceof Error ? error.message : String(error);
      this.error = t('pmSettings.editorFailed', { message: this.editorFailed });
    } finally {
      this.loadingHost.hidden = true;
      if (token === this.mountToken) this.renderChrome();
    }
  }

  private applyEditorContent(): void {
    if (!this.editor) return;
    this.suppressChange = true;
    this.editor.updateProps({ content: { json: this.value } });
    this.suppressChange = false;
  }

  private applyEditorMode(): void {
    if (!this.editor) return;
    this.suppressChange = true;
    this.editor.updateProps({
      mode: editorMode(this.view === 'source' ? 'text' : 'tree'),
    });
    this.suppressChange = false;
  }

  private onEditorChange(content: Content, contentErrors: unknown): void {
    if (this.suppressChange) return;
    if (contentErrors) {
      this.invalidJson = true;
      this.contentError = this.describeContentErrors(contentErrors);
      this.renderStatus();
      this.refreshSubstitutions();
      return;
    }
    const parsed = this.parseEditorContent(content);
    if (parsed.error || !isRecord(parsed.value)) {
      this.invalidJson = true;
      this.contentError = parsed.error ?? t('pmSettings.invalidRoot');
      this.renderStatus();
      this.refreshSubstitutions();
      return;
    }
    this.value = parsed.value as Record<string, unknown>;
    this.invalidJson = false;
    this.contentError = null;
    // A previous confirm error is stale once the document parses again.
    this.error = null;
    this.renderStatus();
    this.renderError();
    this.updateConfirmState();
    this.refreshSubstitutions();
  }

  private describeContentErrors(contentErrors: unknown): string {
    if (isRecord(contentErrors) && isRecord(contentErrors.parseError)) {
      const message = contentErrors.parseError.message;
      if (typeof message === 'string' && message.trim()) return message.trim();
    }
    return t('pmSettings.invalidJson');
  }

  /**
   * Extract the document from a vanilla-jsoneditor `Content` value.
   *
   * Version 3.13 can return *both* keys after an inline tree edit
   * (`{ json: <document>, text: undefined }`), so key presence alone is not a
   * reliable discriminator. Prefer the representation that belongs to the
   * active view, and only treat `text` as source when it is actually a string.
   */
  private parseEditorContent(content: Content): { value?: unknown; error?: string } {
    const text =
      'text' in content && typeof content.text === 'string' ? content.text : null;
    const json = 'json' in content ? content.json : undefined;
    const useText = this.view === 'source' ? text !== null : json === undefined;
    if (useText) {
      if (text === null) return { error: t('pmSettings.invalidRoot') };
      try {
        const parsed = JSON.parse(text) as unknown;
        if (!isRecord(parsed)) return { error: t('pmSettings.invalidRoot') };
        return { value: parsed };
      } catch (error) {
        return { error: error instanceof Error ? error.message : String(error) };
      }
    }
    if (json === undefined) return { error: t('pmSettings.invalidRoot') };
    return { value: json };
  }

  /**
   * Read the current document from the editor (parsing source mode).
   *
   * `applyLists` defaults to true: reads used for output see the side-list
   * substitutions, while UI queries (`refreshSubstitutions`) read the raw
   * document so the flags themselves stay visible.
   */
  private readEditorValue(applyLists = true): { value?: unknown; error?: string } {
    if (!this.editor) {
      return { value: applyLists ? this.applyAdvancedLists(this.value) : this.value };
    }
    const parsed = this.parseEditorContent(this.editor.get());
    if (parsed.error) return parsed;
    return {
      value: applyLists ? this.applyAdvancedLists(parsed.value) : parsed.value,
    };
  }

  // ---------- rendering ----------

  private renderChrome(): void {
    this.renderViewButtons();
    this.renderModel();
    this.renderPanels();
    this.renderStatus();
    this.renderError();
    this.updateConfirmState();
  }

  private renderViewButtons(): void {
    for (const button of this.viewButtons) {
      const active = button.dataset.pmSettingsView === this.view;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-selected', String(active));
      button.tabIndex = active ? 0 : -1;
    }
    this.editorHost.classList.toggle('is-source', this.view === 'source');
  }

  private renderModel(): void {
    const selection = this.options?.selection;
    if (!selection) {
      this.modelHost.textContent = '';
      return;
    }
    this.modelHost.innerHTML = `<span class="pm-settings-model-icon icon">${icon(
      'pm',
    )}</span><span class="pm-settings-model-name">${escapeHtml(
      modelLabel(selection),
    )}</span><span class="pm-settings-model-key">${escapeHtml(
      selection.creator_key,
    )}</span>`;
  }

  private renderStatus(): void {
    if (this.editorFailed) {
      this.statusHost.textContent = t('pmSettings.editorUnavailable');
      this.statusHost.classList.add('is-error');
      return;
    }
    if (!this.editorReady) {
      this.statusHost.textContent = t('pmSettings.loadingEditor');
      this.statusHost.classList.remove('is-error');
      return;
    }
    if (this.invalidJson) {
      this.statusHost.textContent = this.contentError
        ? t('pmSettings.invalidJson', { message: this.contentError })
        : t('pmSettings.invalidJsonShort');
      this.statusHost.classList.add('is-error');
      return;
    }
    this.statusHost.textContent = t('pmSettings.validJson');
    this.statusHost.classList.remove('is-error');
  }

  private renderError(): void {
    if (!this.error) {
      this.errorHost.hidden = true;
      this.errorHost.textContent = '';
      return;
    }
    this.errorHost.hidden = false;
    this.errorHost.textContent = this.error;
  }

  private updateConfirmState(): void {
    this.confirmButton.disabled =
      !this.isOpen || !this.editorReady || this.busy || Boolean(this.editorFailed);
    this.confirmButton.textContent = this.getConfirmLabel();
  }

  /**
   * Apply the active label overrides (or the defaults). The `data-i18n`
   * attribute is rewritten too, so a later language switch keeps the override.
   */
  private applyChromeLabels(): void {
    this.setChromeText(this.titleHost, this.labels.titleKey ?? 'pmSettings.title');
    this.setChromeText(this.kickerHost, this.labels.kickerKey ?? 'pmSettings.kicker');
    this.setChromeText(this.hintHost, this.labels.hintKey ?? 'pmSettings.hint');
    this.confirmButton.textContent = this.getConfirmLabel();
  }

  private setChromeText(element: HTMLElement, key: MessageKey): void {
    element.dataset.i18n = key;
    element.textContent = t(key);
  }

  // ---------- confirmation ----------

  private async confirm(): Promise<void> {
    if (!this.isOpen || this.busy || !this.options) return;
    const options = this.options;
    const read = this.readEditorValue();
    if (read.error) {
      this.invalidJson = true;
      this.contentError = read.error;
      this.error = t('pmSettings.invalidRoot');
      this.renderChrome();
      return;
    }
    if (!isRecord(read.value)) {
      this.error = t('pmSettings.invalidRoot');
      this.renderError();
      return;
    }

    this.error = null;
    this.renderError();
    this.busy = true;
    this.updateConfirmState();
    try {
      // Loaders with shape writing invert the normal flow: the shape list is
      // the payload, so the dialog only supplies the edited document as a
      // template and the app writes one file + loader node per row. An empty
      // list falls back to the regular single-node creation.
      if (this.layout === 'shapes' && !this.shapeList.isEmpty()) {
        const handler = options.onConfirmLoaderShapes;
        if (!handler) {
          throw new Error('The loader shape writer is not configured');
        }
        const base = buildPmSettingsResult(
          read.value,
          options.init.fc,
          modelLabel(options.selection),
        );
        await handler(base, this.shapeList.getItems());
        this.busy = false;
        this.close();
        return;
      }

      const references: PmReferenceDocument[] =
        this.layout === 'collection'
          ? this.referenceList
              .getItems()
              .map((item) => ({ name: item.name, script: item.script }))
          : [];
      const result = buildPmSettingsResult(
        read.value,
        options.init.fc,
        modelLabel(options.selection),
        references,
      );
      await options.onConfirm(result);
      this.busy = false;
      this.close();
    } catch (error) {
      this.busy = false;
      // A user cancellation is not a failure: leave the dialog open so the
      // settings can be adjusted or confirmed again.
      if (isPmCancelledError(error)) {
        this.error = null;
        this.renderError();
        this.updateConfirmState();
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      this.error = t('pmSettings.createFailed', { message });
      this.renderError();
      this.updateConfirmState();
    }
  }

  private require<T extends Element>(selector: string): T {
    const element = document.querySelector<T>(selector);
    if (!element) throw new Error(`Missing element: ${selector}`);
    return element;
  }
}