import type { Content, JsonEditor } from 'vanilla-jsoneditor';
import 'vanilla-jsoneditor/themes/jse-theme-dark.css';
import { getPmEndpoint, isPmCancelledError } from '../cad/pm-client';
import { getDefaultPmService } from '../cad/pm-services';
import { t } from './i18n';
import type { JsonValueDialogRequest } from './json-value-dialog';
import { PmQuickFields, type PmQuickFieldSection } from './pm-quick-fields';

export type ScriptEditorMode = 'create' | 'edit';
export type ScriptEditorFormat = 'js' | 'json';
/** A whole node source, or one feature's JSON inside a PM model tree. */
export type ScriptEditorTarget = 'node' | 'feature';
/** JSON editor tab: the visual tree or the JSON source. */
export type ScriptEditorView = 'quick' | 'visual' | 'source';

export interface ScriptEditorValue {
  name: string;
  source: string;
}

export interface ScriptEditorOptions {
  mode: ScriptEditorMode;
  /** Script language used for highlighting and UI copy. */
  format?: ScriptEditorFormat;
  /** JSON dialect for titles/hints when `format: 'json'` (default `pm`). */
  jsonKind?: 'pm' | 'sketch';
  /** `feature` hides the node-name field and uses feature-specific copy. */
  target?: ScriptEditorTarget;
  name: string;
  source: string;
  /**
   * Resolve a node name from the source when the name field is left empty.
   * PM create mode uses the document's top-level `name` field.
   */
  resolveName?: (source: string) => string | null;
  /** Floating JSON editor used by the feature editor's quick-edit tab. */
  openJsonValue?: (request: JsonValueDialogRequest) => void;
  onConfirm: (value: ScriptEditorValue) => Promise<void> | void;
}

type EditorModule = typeof import('vanilla-jsoneditor');
type EditorMode = import('vanilla-jsoneditor').Mode;

/** The enum type is not string-compatible; the runtime values are. */
const editorMode = (mode: 'tree' | 'text'): EditorMode =>
  mode as unknown as EditorMode;

let editorModule: Promise<EditorModule> | null = null;

function loadEditorModule(): Promise<EditorModule> {
  editorModule ??= import('vanilla-jsoneditor').catch((error: unknown) => {
    // Do not cache a failed dynamic import: reopening the editor may retry.
    editorModule = null;
    throw error;
  });
  return editorModule;
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseJsonText(text: string): { value?: unknown; error?: string } {
  try {
    return { value: JSON.parse(text) as unknown };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

const KEYWORDS = new Set([
  'async',
  'await',
  'break',
  'case',
  'catch',
  'class',
  'const',
  'continue',
  'default',
  'delete',
  'do',
  'else',
  'extends',
  'false',
  'finally',
  'for',
  'function',
  'if',
  'in',
  'instanceof',
  'let',
  'new',
  'null',
  'of',
  'return',
  'switch',
  'this',
  'throw',
  'true',
  'try',
  'typeof',
  'undefined',
  'var',
  'void',
  'while',
  'yield',
]);

const TOKEN_RE =
  /(\/\/[^\n]*|\/\*[\s\S]*?\*\/|`(?:\\[\s\S]|[^\\`])*`|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\b\d+(?:\.\d+)?\b|\b[A-Za-z_$][\w$]*\b)/g;

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function highlight(source: string): string {
  let html = '';
  let lastIndex = 0;
  TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = TOKEN_RE.exec(source))) {
    html += escapeHtml(source.slice(lastIndex, match.index));
    const token = match[0];
    let className = '';
    if (token.startsWith('//') || token.startsWith('/*')) className = 'tok-comment';
    else if (/^['"`]/.test(token)) className = 'tok-string';
    else if (/^\d/.test(token)) className = 'tok-number';
    else if (token === 'oc') className = 'tok-oc';
    else if (token === 'mcl') className = 'tok-mcl';
    else if (token === 'smlib') className = 'tok-smlib';
    else if (KEYWORDS.has(token)) className = 'tok-keyword';
    html += className
      ? `<span class="${className}">${escapeHtml(token)}</span>`
      : escapeHtml(token);
    lastIndex = match.index + token.length;
  }
  html += escapeHtml(source.slice(lastIndex));
  return `${html}\n`;
}

const JSON_TOKEN_RE =
  /("(?:\\.|[^"\\])*")(\s*:)|("(?:\\.|[^"\\])*")|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|\b(true|false|null)\b/g;

function highlightJson(source: string): string {
  let html = '';
  let lastIndex = 0;
  JSON_TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = JSON_TOKEN_RE.exec(source))) {
    html += escapeHtml(source.slice(lastIndex, match.index));
    if (match[1] !== undefined) {
      html += `<span class="tok-property">${escapeHtml(match[1])}</span>`;
      html += escapeHtml(match[2] ?? '');
    } else if (match[3] !== undefined) {
      html += `<span class="tok-string">${escapeHtml(match[3])}</span>`;
    } else if (match[4] !== undefined) {
      html += `<span class="tok-number">${escapeHtml(match[4])}</span>`;
    } else {
      html += `<span class="tok-literal">${escapeHtml(match[0])}</span>`;
    }
    lastIndex = match.index + match[0].length;
  }
  html += escapeHtml(source.slice(lastIndex));
  return `${html}\n`;
}

export class ScriptEditor {
  private readonly modal = this.require<HTMLElement>('#script-modal');
  private readonly title = this.require<HTMLElement>('#script-title');
  private readonly kicker = this.require<HTMLElement>('#script-kicker');
  private readonly nameInput = this.require<HTMLInputElement>('#script-name');
  private readonly nameField = this.nameInput.closest<HTMLElement>('label');
  private readonly sourceInput = this.require<HTMLTextAreaElement>('#script-source');
  private readonly highlightLayer = this.require<HTMLElement>('#script-highlight');
  private readonly jsWrap = this.require<HTMLElement>('#script-js-editor');
  private readonly jsonToolbar = this.require<HTMLElement>('#script-json-toolbar');
  private readonly jsonWrap = this.require<HTMLElement>('#script-json-wrap');
  private readonly jsonHost = this.require<HTMLElement>('#script-json-editor');
  private readonly quickHost = this.require<HTMLElement>('#script-quick-fields');
  private readonly quickFields = new PmQuickFields(this.quickHost, {
    openJsonValue: (request) => this.options?.openJsonValue?.(request),
    onChange: () => this.onQuickChange(),
    onValidityChange: (valid) => {
      this.quickInvalid = !valid;
      this.renderJsonChrome();
    },
  });
  private readonly jsonLoading = this.require<HTMLElement>('#script-json-loading');
  private readonly jsonStatus = this.require<HTMLElement>('#script-json-status');
  private readonly quickButton =
    document.querySelector<HTMLButtonElement>('[data-script-view="quick"]');
  private readonly viewButtons = [
    ...document.querySelectorAll<HTMLButtonElement>('[data-script-view]'),
  ];
  private readonly hint = this.require<HTMLElement>('#script-hint');
  private readonly available = this.require<HTMLElement>('#script-available');
  private readonly errorBox = this.require<HTMLElement>('#script-error');
  private readonly confirmButton = this.require<HTMLButtonElement>('#script-confirm');
  private readonly confirmLabel = this.require<HTMLElement>('#script-confirm-label');
  private readonly cancelButton = this.require<HTMLButtonElement>('#script-cancel');
  private readonly closeButton = this.require<HTMLButtonElement>('#script-close');

  private options: ScriptEditorOptions | null = null;
  private format: ScriptEditorFormat = 'js';
  private jsonKind: 'pm' | 'sketch' = 'pm';
  private target: ScriptEditorTarget = 'node';
  private busy = false;

  private editor: JsonEditor | null = null;
  private editorReady = false;
  private editorFailed: string | null = null;
  private mountToken = 0;
  private view: ScriptEditorView = 'visual';
  private jsonValue: unknown = {};
  private jsonText = '';
  private jsonInvalid = false;
  private jsonError: string | null = null;
  private quickInvalid = false;
  /** Ignore editor onChange while we set the content ourselves. */
  private suppressChange = false;

  constructor() {
    this.sourceInput.addEventListener('input', () => {
      this.renderHighlight();
      this.clearError();
    });
    this.sourceInput.addEventListener('scroll', () => this.syncScroll());
    this.sourceInput.addEventListener('keydown', (event) => this.onKeyDown(event));
    this.nameInput.addEventListener('input', () => this.clearError());
    this.confirmButton.addEventListener('click', () => void this.submit());
    this.cancelButton.addEventListener('click', () => this.close());
    this.closeButton.addEventListener('click', () => this.close());
    this.modal.addEventListener('pointerdown', (event) => {
      if (event.target === this.modal) this.close();
    });
    for (const button of this.viewButtons) {
      button.addEventListener('click', () => {
        const view = button.dataset.scriptView;
        if (view === 'quick' || view === 'visual' || view === 'source') {
          this.setView(view);
        }
      });
    }
    // The JSON editor owns the keyboard while focused; close/confirm shortcuts
    // still work through a capture-phase listener.
    document.addEventListener(
      'keydown',
      (event) => {
        if (!this.isOpen || !this.isJsonMode) return;
        if (event.key === 'Escape') {
          if (document.querySelector('#json-value-modal.is-open')) return;
          event.preventDefault();
          event.stopPropagation();
          this.close();
          return;
        }
        if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          event.stopPropagation();
          void this.submit();
        }
      },
      true,
    );
  }

  get isOpen(): boolean {
    return this.modal.classList.contains('is-open');
  }

  /** Every JSON document (PM, sketch and feature) uses the visual editor. */
  get isJsonMode(): boolean {
    return this.format === 'json';
  }

  getFormat(): ScriptEditorFormat {
    return this.format;
  }

  getTarget(): ScriptEditorTarget {
    return this.target;
  }

  /** Current JSON editor tab (visual tree or source text). */
  getView(): ScriptEditorView {
    return this.view;
  }

  /** The document currently held by the JSON editor, or null when invalid. */
  getJsonValue(): unknown | null {
    const read = this.readJsonValue();
    return read.error ? null : read.value;
  }

  /** Current source: serialized JSON in PM node mode, textarea otherwise. */
  getSource(): string {
    if (!this.isJsonMode) return this.sourceInput.value;
    const read = this.readJsonValue();
    return read.error ? this.sourceInput.value : JSON.stringify(read.value, null, 2);
  }

  open(options: ScriptEditorOptions): void {
    this.options = options;
    this.format = options.format ?? 'js';
    this.jsonKind = options.jsonKind ?? 'pm';
    this.target = options.target ?? 'node';
    this.busy = false;
    this.nameInput.value = options.name;
    this.sourceInput.value = options.source;
    this.errorBox.hidden = true;
    this.errorBox.textContent = '';
    this.editorFailed = null;

    if (this.isJsonMode) {
      const parsed = parseJsonText(options.source);
      this.jsonInvalid = Boolean(parsed.error);
      this.jsonError = parsed.error ?? null;
      this.jsonValue = parsed.error ? {} : parsed.value;
      this.jsonText = options.source;
      this.quickInvalid = false;
      this.view = !parsed.error && this.isQuickAvailable()
        ? 'quick'
        : parsed.error
          ? 'source'
          : 'visual';
      this.mountToken += 1;
      this.editorReady = Boolean(this.editor);
      void this.mountEditor();
    } else {
      this.jsonInvalid = false;
      this.jsonError = null;
      this.jsonText = options.source;
      this.jsonValue = {};
      this.quickInvalid = false;
      this.view = 'visual';
    }

    this.updateLabels();
    this.renderJsonChrome();
    if (this.view === 'quick') this.renderQuickView();
    this.renderHighlight();
    this.refreshTheme();
    this.modal.classList.add('is-open');
    window.requestAnimationFrame(() => {
      if (this.view === 'quick') {
        this.quickHost
          .querySelector<HTMLElement>('input, button:not([disabled])')
          ?.focus();
      } else if (this.isJsonMode) {
        this.editor?.focus();
      } else {
        this.sourceInput.focus();
        this.sourceInput.setSelectionRange(0, 0);
        this.sourceInput.scrollTop = 0;
        this.syncScroll();
      }
    });
  }

  close(): void {
    if (this.busy) return;
    this.modal.classList.remove('is-open');
    this.mountToken += 1;
    this.options = null;
  }

  refreshLanguage(): void {
    if (!this.isOpen) return;
    this.updateLabels();
    this.quickFields.refreshLanguage();
    this.renderJsonChrome();
  }

  /** Keep the embedded editor on the app palette in both themes. */
  refreshTheme(theme?: string): void {
    const resolved =
      theme ??
      (document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');
    this.jsonHost.classList.toggle('jse-theme-dark', resolved === 'dark');
  }

  /** Switch the JSON editor between the quick, visual-tree and source tabs. */
  setView(view: ScriptEditorView): void {
    if (
      !this.isJsonMode ||
      this.view === view ||
      this.busy ||
      (view === 'quick' && !this.isQuickAvailable())
    ) {
      return;
    }
    const read = this.readJsonValue();
    if (read.error) {
      this.jsonInvalid = true;
      this.jsonError = read.error;
      this.renderJsonChrome();
      return;
    }
    this.jsonValue = read.value;
    this.jsonText = JSON.stringify(this.jsonValue, null, 2);
    this.view = view;
    this.jsonInvalid = false;
    this.jsonError = null;
    this.quickInvalid = false;
    this.renderJsonChrome();
    if (view === 'quick') this.renderQuickView();
    if (this.editor) {
      this.suppressChange = true;
      this.editor.updateProps({
        mode: editorMode(view === 'source' ? 'text' : 'tree'),
        content: { json: this.jsonValue } as Content,
      });
      this.suppressChange = false;
    }
    if (view === 'quick') {
      this.quickHost
        .querySelector<HTMLElement>('input, button:not([disabled])')
        ?.focus();
    } else {
      this.editor?.focus();
    }
  }

  /**
   * Quick editing applies to one feature's local JSON and to an existing PM
   * node's full FeatureCollection. PM creation keeps the visual editor.
   */
  private isQuickAvailable(): boolean {
    return this.isJsonMode && (
      this.target === 'feature' ||
      (this.target === 'node' &&
        this.jsonKind === 'pm' &&
        this.options?.mode === 'edit')
    );
  }

  private renderQuickView(): void {
    this.quickHost.hidden = this.view !== 'quick';
    if (this.view !== 'quick') return;
    this.quickFields.setSections(this.quickSections());
  }

  private quickSections(): PmQuickFieldSection[] {
    return this.target === 'feature'
      ? this.featureQuickSections()
      : this.pmNodeQuickSections();
  }

  private featureQuickSections(): PmQuickFieldSection[] {
    const geometry = this.featureGeometry();
    return [
      {
        id: 'coordinates',
        labelKey: 'pmQuickEdit.rootCoordinates',
        path: 'geometry.coordinates',
        kind: 'value',
        key: 'coordinates',
        get: () => JSON.parse(JSON.stringify(geometry.coordinates ?? [])),
        set: (value) => {
          geometry.coordinates = JSON.parse(JSON.stringify(value));
        },
      },
      {
        id: 'parameters',
        labelKey: 'pmQuickEdit.parameters',
        path: 'geometry.parameters',
        kind: 'record',
        get: () =>
          typeof geometry.parameters === 'object' &&
          geometry.parameters !== null &&
          !Array.isArray(geometry.parameters)
            ? (geometry.parameters as Record<string, unknown>)
            : null,
        set: (key, value) => {
          const parameters =
            typeof geometry.parameters === 'object' &&
            geometry.parameters !== null &&
            !Array.isArray(geometry.parameters)
              ? (geometry.parameters as Record<string, unknown>)
              : (geometry.parameters = {});
          parameters[key] = JSON.parse(JSON.stringify(value));
        },
      },
    ];
  }

  private pmNodeQuickSections(): PmQuickFieldSection[] {
    const { document, geometry } = this.pmNodeParts();
    return [
      {
        id: 'coordinates',
        labelKey: 'pmQuickEdit.rootCoordinates',
        path: 'features[0].geometry.coordinates',
        kind: 'value',
        key: 'coordinates',
        get: () => JSON.parse(JSON.stringify(geometry.coordinates ?? [])),
        set: (value) => {
          geometry.coordinates = JSON.parse(JSON.stringify(value));
        },
      },
      {
        id: 'parameters',
        labelKey: 'pmQuickEdit.parameters',
        path: 'features[0].geometry.parameters',
        kind: 'record',
        get: () =>
          typeof geometry.parameters === 'object' &&
          geometry.parameters !== null &&
          !Array.isArray(geometry.parameters)
            ? (geometry.parameters as Record<string, unknown>)
            : null,
        set: (key, value) => {
          const parameters =
            typeof geometry.parameters === 'object' &&
            geometry.parameters !== null &&
            !Array.isArray(geometry.parameters)
              ? (geometry.parameters as Record<string, unknown>)
              : (geometry.parameters = {});
          parameters[key] = JSON.parse(JSON.stringify(value));
        },
      },
      {
        id: 'global',
        labelKey: 'pmQuickEdit.global',
        path: 'model_global_param',
        kind: 'record',
        get: () =>
          isJsonObject(document.model_global_param)
            ? document.model_global_param
            : null,
        set: (key, value) => {
          const global = isJsonObject(document.model_global_param)
            ? document.model_global_param
            : (document.model_global_param = {});
          global[key] = JSON.parse(JSON.stringify(value));
        },
      },
    ];
  }

  /** Ensure the quick tabs can address the PM root feature and geometry. */
  private pmNodeParts(): {
    document: Record<string, unknown>;
    geometry: Record<string, unknown>;
  } {
    if (!isJsonObject(this.jsonValue)) this.jsonValue = {};
    const document = this.jsonValue as Record<string, unknown>;
    if (!Array.isArray(document.features)) document.features = [];
    const features = document.features as unknown[];
    if (!isJsonObject(features[0])) {
      features[0] = {
        type: 'Feature',
        geometry: {},
        properties: {},
        features: [],
      };
    }
    const root = features[0] as Record<string, unknown>;
    if (!isJsonObject(root.geometry)) root.geometry = {};
    return {
      document,
      geometry: root.geometry as Record<string, unknown>,
    };
  }

  private featureGeometry(): Record<string, unknown> {
    if (
      typeof this.jsonValue !== 'object' ||
      this.jsonValue === null ||
      Array.isArray(this.jsonValue)
    ) {
      this.jsonValue = {};
    }
    const feature = this.jsonValue as Record<string, unknown>;
    if (
      typeof feature.geometry !== 'object' ||
      feature.geometry === null ||
      Array.isArray(feature.geometry)
    ) {
      feature.geometry = {};
    }
    return feature.geometry as Record<string, unknown>;
  }

  private onQuickChange(): void {
    this.jsonInvalid = false;
    this.jsonError = null;
    this.jsonText = JSON.stringify(this.jsonValue, null, 2);
    this.sourceInput.value = this.jsonText;
    this.clearError();
    this.renderJsonChrome();
  }

  /** Test/runtime helper: replace the PM document from JSON source text. */
  setJsonSource(source: string): void {
    if (!this.isJsonMode) {
      this.sourceInput.value = source;
      this.renderHighlight();
      return;
    }
    const parsed = parseJsonText(source);
    this.sourceInput.value = source;
    this.jsonText = source;
    if (parsed.error) {
      this.jsonInvalid = true;
      this.jsonError = parsed.error;
      this.view = 'source';
    } else {
      this.jsonInvalid = false;
      this.jsonError = null;
      this.jsonValue = parsed.value;
      this.jsonText = JSON.stringify(this.jsonValue, null, 2);
      this.sourceInput.value = this.jsonText;
    }
    this.renderJsonChrome();
    if (this.view === 'quick') this.renderQuickView();
    if (this.editor) {
      this.applyJsonContent();
      this.applyJsonMode();
    }
  }

  private updateLabels(): void {
    if (!this.options) return;
    const isJson = this.isJsonMode;
    this.jsonToolbar.hidden = !isJson;
    this.jsonWrap.hidden = !isJson;
    this.jsWrap.hidden = isJson;

    const isFeature = this.target === 'feature';
    if (this.quickButton) this.quickButton.hidden = !this.isQuickAvailable();
    const isJsonScript = this.format === 'json';
    const isSketch = isJsonScript && this.jsonKind === 'sketch';
    if (this.nameField) this.nameField.hidden = isFeature;

    if (isFeature) {
      this.title.textContent = t('featureTree.editJsonTitle');
      this.confirmLabel.textContent = t('featureTree.editJsonSave');
      this.kicker.textContent = t('featureTree.editJsonKicker');
      this.hint.textContent = t('featureTree.editJsonHint');
      this.available.textContent = t('featureTree.editJsonAvailable');
      this.sourceInput.setAttribute('aria-label', t('featureTree.editJsonAria'));
      return;
    }

    this.title.textContent = isSketch
      ? this.options.mode === 'create'
        ? t('editor.createSketchTitle')
        : t('editor.editSketchTitle')
      : isJsonScript
        ? this.options.mode === 'create'
          ? t('editor.createPmTitle')
          : t('editor.editPmTitle')
        : this.options.mode === 'create'
          ? t('editor.createTitle')
          : t('editor.editTitle');
    this.confirmLabel.textContent =
      this.options.mode === 'create' ? t('editor.create') : t('editor.save');
    this.kicker.textContent = isSketch
      ? t('editor.sketchKicker')
      : isJsonScript
        ? t('editor.pmKicker')
        : t('editor.kicker');
    this.hint.textContent = isSketch
      ? t('editor.sketchHint')
      : isJsonScript
        ? t('editor.pmHint')
        : t('editor.hint');
    this.available.textContent = isSketch
      ? t('editor.sketchAvailable')
      : isJsonScript
        ? t('editor.pmAvailable', {
            endpoint:
              (getDefaultPmService()
                ? getPmEndpoint(getDefaultPmService()?.url)
                : '') || '—',
          })
        : t('editor.available');
    this.nameInput.placeholder = isSketch
      ? t('editor.sketchNamePlaceholder')
      : isJsonScript
        ? t('editor.pmNamePlaceholder')
        : t('editor.namePlaceholder');
    this.sourceInput.setAttribute(
      'aria-label',
      isSketch ? t('editor.sketchScript') : isJsonScript ? t('editor.pmScript') : t('editor.script'),
    );
  }

  private renderHighlight(): void {
    this.highlightLayer.innerHTML =
      this.format === 'json'
        ? highlightJson(this.sourceInput.value || '')
        : highlight(this.sourceInput.value || '');
    this.syncScroll();
  }

  private syncScroll(): void {
    this.highlightLayer.scrollTop = this.sourceInput.scrollTop;
    this.highlightLayer.scrollLeft = this.sourceInput.scrollLeft;
  }

  private clearError(): void {
    this.errorBox.hidden = true;
    this.errorBox.textContent = '';
  }

  private showError(message: string): void {
    this.errorBox.hidden = false;
    const label =
      this.target === 'feature'
        ? t('featureTree.editJsonError')
        : this.format === 'json'
          ? this.jsonKind === 'sketch'
            ? t('editor.sketchError')
            : t('editor.pmError')
          : t('editor.error');
    this.errorBox.textContent = `${label}: ${message}`;
  }

  private onKeyDown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      this.close();
      return;
    }
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      void this.submit();
      return;
    }
    if (event.key !== 'Tab') return;
    event.preventDefault();
    const start = this.sourceInput.selectionStart;
    const end = this.sourceInput.selectionEnd;
    const value = this.sourceInput.value;
    this.sourceInput.value = `${value.slice(0, start)}  ${value.slice(end)}`;
    this.sourceInput.selectionStart = this.sourceInput.selectionEnd = start + 2;
    this.renderHighlight();
  }

  // ---------- JSON editor lifecycle ----------

  private renderJsonChrome(): void {
    for (const button of this.viewButtons) {
      const active = button.dataset.scriptView === this.view;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-selected', String(active));
      button.tabIndex = active ? 0 : -1;
    }
    if (this.quickButton) this.quickButton.hidden = !this.isQuickAvailable();
    this.quickHost.hidden = this.view !== 'quick';
    this.jsonHost.inert = this.view === 'quick';
    this.jsonWrap.classList.toggle('is-quick', this.view === 'quick');
    if (this.view === 'quick') {
      this.jsonStatus.textContent = this.quickInvalid
        ? t('pmSettings.quickInvalid')
        : t('pmSettings.quickStatus');
      this.jsonStatus.classList.toggle('is-error', this.quickInvalid);
      return;
    }
    if (this.editorFailed) {
      this.jsonStatus.textContent = t('pmSettings.editorUnavailable');
      this.jsonStatus.classList.add('is-error');
      return;
    }
    if (!this.editorReady) {
      this.jsonStatus.textContent = t('pmSettings.loadingEditor');
      this.jsonStatus.classList.remove('is-error');
      return;
    }
    if (this.jsonInvalid) {
      this.jsonStatus.textContent = this.jsonError
        ? t('pmSettings.invalidJson', { message: this.jsonError })
        : t('pmSettings.invalidJsonShort');
      this.jsonStatus.classList.add('is-error');
      return;
    }
    this.jsonStatus.textContent = '';
    this.jsonStatus.classList.remove('is-error');
  }

  private async mountEditor(): Promise<void> {
    if (!this.isJsonMode) return;
    if (this.editor) {
      this.editorReady = true;
      this.applyJsonContent();
      this.applyJsonMode();
      this.renderJsonChrome();
      return;
    }
    const token = ++this.mountToken;
    this.jsonLoading.hidden = false;
    this.renderJsonChrome();
    try {
      const module = await loadEditorModule();
      if (token !== this.mountToken || !this.isOpen) return;
      if (!this.editor) {
        this.editor = module.createJSONEditor({
          target: this.jsonHost,
          props: {
            content: { json: this.jsonValue } as Content,
            mode: editorMode('tree'),
            mainMenuBar: true,
            navigationBar: true,
            statusBar: true,
            indentation: 2,
            askToFormat: true,
            ariaLabel: t('editor.pmScript'),
            // The modal owns the visual/source switch; drop the editor's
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
            ) => this.onJsonChange(content, status.contentErrors),
            onChangeMode: (mode: string) => {
              if (this.suppressChange) return;
              if (mode === 'text') this.setView('source');
              else this.setView('visual');
            },
            onError: (error: Error) => {
              this.jsonInvalid = true;
              this.jsonError = error.message;
              this.renderJsonChrome();
            },
          },
        });
      }
      this.editorReady = true;
      this.editorFailed = null;
      this.applyJsonContent();
      this.applyJsonMode();
      this.refreshTheme();
    } catch (error) {
      this.editorReady = false;
      this.editorFailed = error instanceof Error ? error.message : String(error);
    } finally {
      this.jsonLoading.hidden = true;
      if (token === this.mountToken) this.renderJsonChrome();
    }
  }

  private applyJsonContent(): void {
    if (!this.editor) return;
    this.suppressChange = true;
    const content: Content = this.jsonInvalid
      ? ({ text: this.jsonText } as Content)
      : ({ json: this.jsonValue } as Content);
    this.editor.updateProps({ content });
    this.suppressChange = false;
  }

  private applyJsonMode(): void {
    if (!this.editor) return;
    this.suppressChange = true;
    this.editor.updateProps({
      mode: editorMode(this.view === 'source' ? 'text' : 'tree'),
    });
    this.suppressChange = false;
  }

  private onJsonChange(content: Content, contentErrors: unknown): void {
    if (this.suppressChange) return;
    if (contentErrors) {
      this.jsonInvalid = true;
      this.jsonError = this.describeContentErrors(contentErrors);
      this.renderJsonChrome();
      return;
    }
    const parsed = this.parseEditorContent(content);
    if (parsed.error) {
      this.jsonInvalid = true;
      this.jsonError = parsed.error;
      this.renderJsonChrome();
      return;
    }
    this.jsonValue = parsed.value;
    this.jsonText = JSON.stringify(this.jsonValue, null, 2);
    this.sourceInput.value = this.jsonText;
    this.jsonInvalid = false;
    this.jsonError = null;
    this.clearError();
    this.renderJsonChrome();
  }

  private describeContentErrors(contentErrors: unknown): string {
    if (
      typeof contentErrors === 'object' &&
      contentErrors !== null &&
      'parseError' in contentErrors
    ) {
      const parseError = (contentErrors as { parseError?: unknown }).parseError;
      if (
        typeof parseError === 'object' &&
        parseError !== null &&
        typeof (parseError as { message?: unknown }).message === 'string'
      ) {
        return ((parseError as { message: string }).message ?? '').trim();
      }
    }
    return t('pmSettings.invalidJsonShort');
  }

  /**
   * Extract the document from a vanilla-jsoneditor `Content` value. Version
   * 3.13 may return both keys after an inline tree edit, so the active view
   * decides which representation is authoritative.
   */
  private parseEditorContent(content: Content): { value?: unknown; error?: string } {
    const text =
      'text' in content && typeof content.text === 'string' ? content.text : null;
    const json = 'json' in content ? content.json : undefined;
    const useText = this.view === 'source' ? text !== null : json === undefined;
    if (useText) {
      if (text === null) return { error: t('pmSettings.invalidJsonShort') };
      return parseJsonText(text);
    }
    if (json === undefined) return { error: t('pmSettings.invalidJsonShort') };
    return { value: json };
  }

  private readJsonValue(): { value?: unknown; error?: string } {
    if (this.view === 'quick') return { value: this.jsonValue };
    if (!this.editor) {
      if (this.jsonInvalid) {
        return { error: this.jsonError ?? t('pmSettings.invalidJsonShort') };
      }
      return { value: this.jsonValue };
    }
    const parsed = this.parseEditorContent(this.editor.get());
    if (parsed.error) return parsed;
    return { value: parsed.value };
  }

  private async submit(): Promise<void> {
    if (!this.options || this.busy) return;
    if (this.view === 'quick' && this.quickInvalid) {
      this.showError(t('pmQuickEdit.invalid'));
      return;
    }
    let source: string;
    if (this.isJsonMode) {
      const read = this.readJsonValue();
      if (read.error) {
        this.showError(read.error);
        return;
      }
      this.jsonValue = read.value;
      this.jsonText = JSON.stringify(this.jsonValue, null, 2);
      this.sourceInput.value = this.jsonText;
      source = this.jsonText;
    } else {
      source = this.sourceInput.value;
    }

    let name = this.nameInput.value.trim();
    if (this.target !== 'feature' && !name) {
      try {
        name = this.options.resolveName?.(source)?.trim() ?? '';
      } catch {
        name = '';
      }
    }
    if (this.target !== 'feature' && !name) {
      this.showError(t('editor.nameRequired'));
      this.nameInput.focus();
      return;
    }

    this.busy = true;
    this.confirmButton.disabled = true;
    const previousLabel = this.confirmLabel.textContent ?? '';
    this.confirmLabel.textContent =
      this.target === 'feature'
        ? t('featureTree.editJsonSaving')
        : this.format === 'json'
          ? this.jsonKind === 'sketch'
            ? t('editor.sketchSaving')
            : t('editor.pmSaving')
          : t('editor.saving');
    this.clearError();
    try {
      await this.options.onConfirm({ name, source });
      this.busy = false;
      this.close();
    } catch (error) {
      // The user aborted the PM evaluation: close quietly instead of showing
      // the cancellation as a script error.
      if (isPmCancelledError(error)) {
        this.busy = false;
        this.close();
      } else {
        const message = error instanceof Error ? error.message : String(error);
        this.showError(message);
      }
    } finally {
      this.busy = false;
      this.confirmButton.disabled = false;
      this.confirmLabel.textContent = previousLabel || this.confirmLabel.textContent;
    }
  }

  private require<T extends Element>(selector: string): T {
    const element = document.querySelector<T>(selector);
    if (!element) throw new Error(`Missing element: ${selector}`);
    return element;
  }
}