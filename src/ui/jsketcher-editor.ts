/**
 * Host for the embedded JSketcher editor.
 *
 * JSketcher runs unmodified inside a same-origin iframe. This class owns the
 * application chrome (finish/cancel/name/fit), seeds the sketch document in
 * localStorage under JSketcher's `TCAD.projects.<id>` convention, triggers its
 * own Save action to serialize the drawing, and returns the native
 * SketchFormat_V3 JSON to the normal geometry-node commit path.
 */
import {
  createEmptyJsketcherDocument,
  parseJsketcherSketch,
  serializeJsketcherDocument,
  type JsketcherSketch,
} from '../cad/jsketcher';
import type { SketchPlane } from '../cad/sketch';
import type { SketchProjection } from './sketch-editor';
import { t } from './i18n';

export interface JsketcherFinishResult {
  name: string;
  document: JsketcherSketch;
  script: string;
}

export interface JsketcherEditorOptions {
  mode: 'create' | 'edit';
  plane: SketchPlane;
  name: string;
  /** Existing document when editing. */
  document?: JsketcherSketch;
  /** Visible model geometry projected onto the plane, drawn as a reference. */
  projection?: SketchProjection;
  onFinish?: (result: JsketcherFinishResult) => Promise<void> | void;
  onClosed?: () => void;
  onLog?: (level: 'info' | 'warn' | 'error', message: string) => void;
}

export interface JsketcherEditorCallbacks {
  onFinish?: (result: JsketcherFinishResult) => Promise<void> | void;
  onClosed?: () => void;
  onLog?: (level: 'info' | 'warn' | 'error', message: string) => void;
}

interface MclJsketcherHostBridge {
  getConfig(): { name: string; planeLabel: string; language: string };
  /** Reference projection in sketch-plane coordinates, or null when empty. */
  getProjection(): SketchProjection | null;
  setName(name: string): void;
  finish(): void;
  cancel(): void;
}

export interface JsketcherEditorElements {
  layer: HTMLElement;
  frame: HTMLIFrameElement;
  toolbar: HTMLElement;
  nameInput: HTMLInputElement;
  finishButton: HTMLButtonElement;
  cancelButton: HTMLButtonElement;
  fitButton: HTMLButtonElement;
  status: HTMLElement;
  planeLabel: HTMLElement;
}

const STORAGE_PREFIX = 'TCAD.projects.';
const READY_TIMEOUT_MS = 15000;

const ZH_TOOLTIPS: Record<string, string> = {
  'Pan mode': '平移模式',
  'Sets reference point for commands': '设置参考点',
  'Add a point': '添加点',
  'Add a segment': '添加线段',
  'Multi line': '多段线',
  'Add a circle': '添加圆',
  'Add an arc': '添加圆弧',
  'Add an ellipse': '添加椭圆',
  'Add elliptical arc': '添加椭圆弧',
  'Add a bezier curve': '添加贝塞尔曲线',
  'Creates rectangle': '创建矩形',
  'point coincident constraint': '重合约束',
  'vertical constraint': '竖直约束',
  'horizontal constraint': '水平约束',
  'parallel constraint': '平行约束',
  'perpendicular constraint': '垂直约束',
  'distance between point and line': '点到直线距离',
  'distance between two points': '两点距离',
  'equal length or equal radius': '等长 / 等半径',
  'point on line': '点在线上',
  'tangent between different curves': '相切约束',
  'radius of a circle or arc': '圆 / 圆弧半径',
  'point on curve': '点在曲线上',
  'point in middle': '中点',
  symmetry: '对称',
  'angle between': '夹角',
  'angle of a line': '直线角度',
  'locks a point': '锁定点',
  'make a fillet': '圆角',
  'adds mirror generator': '镜像',
  'Measure distance between two points': '测量两点距离',
  'Measure horizontal distance between two points': '测量水平距离',
  'Measure vertical distance between two points': '测量竖直距离',
  'Measure circle diameter': '测量圆直径',
  'Measure angle between': '测量夹角',
  'Save sketch': '保存草图',
  'Create new sketch': '新建草图',
  'Clone sketch': '克隆草图',
  'Open sketch': '打开草图',
  'Export sketch to other formats': '导出草图',
  'Fit Sketch On Screen': '适应窗口',
};

let storageSequence = 0;

export class JsketcherEditor {
  private readonly elements: JsketcherEditorElements;
  private readonly callbacks: Partial<JsketcherEditorCallbacks>;
  private options: JsketcherEditorOptions | null = null;
  private hostBridge: MclJsketcherHostBridge | null = null;
  private storageKey: string | null = null;
  private ready = false;
  private busy = false;
  private readyTimer: number | null = null;
  private readonly onMessage = (event: MessageEvent): void => {
    if (!this.options) return;
    if (event.source !== this.elements.frame.contentWindow) return;
    const data = event.data as { type?: unknown } | null;
    if (!data || data.type !== 'mcl-jsketcher-ready') return;
    this.markReady();
  };

  constructor(
    elements: JsketcherEditorElements,
    callbacks: Partial<JsketcherEditorCallbacks> = {},
  ) {
    this.elements = elements;
    this.callbacks = callbacks;
    window.addEventListener('message', this.onMessage);
    this.elements.frame.addEventListener('load', () => {
      if (!this.options) return;
      // The component posts a ready message once its React toolbar mounts;
      // this is only a fallback for browsers that race the postMessage.
      window.setTimeout(() => {
        if (this.options && !this.ready) this.markReady();
      }, 400);
    });
    this.elements.finishButton.addEventListener('click', () => void this.finish());
    this.elements.cancelButton.addEventListener('click', () => this.close());
    this.elements.fitButton.addEventListener('click', () => this.fit());
    window.addEventListener('pagehide', () => {
      if (!this.storageKey) return;
      try {
        localStorage.removeItem(this.storageKey);
      } catch {
        // The page is going away; nothing else to clean up.
      }
    });
    window.addEventListener('keydown', (event) => {
      if (!this.options || this.busy || event.key !== 'Escape') return;
      const target = event.target as HTMLElement | null;
      // Events inside the iframe never reach this document; ignore our own
      // layered chrome as well so the iframe keeps ownership of its keys.
      if (target?.closest('#jsketch-layer')) return;
      event.preventDefault();
      this.close();
    });
    this.elements.nameInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        void this.finish();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        this.close();
      }
    });
  }

  get isOpen(): boolean {
    return this.options !== null;
  }

  get isBusy(): boolean {
    return this.busy;
  }

  getFrame(): HTMLIFrameElement {
    return this.elements.frame;
  }

  getStorageKey(): string | null {
    return this.storageKey;
  }

  /** Read the current JSketcher document (triggering its Save action first). */
  readDocument(): JsketcherSketch {
    const doc = this.elements.frame.contentDocument;
    if (!doc) throw new Error(t('jsketch.frameUnavailable'));
    const save =
      doc.querySelector<HTMLButtonElement>(
        '#top-toolbar button[data-mcl-action="Save sketch"]',
      ) ??
      doc.querySelector<HTMLButtonElement>(
        '#top-toolbar button[data-mcl-original-title="Save sketch"]',
      ) ??
      doc.querySelector<HTMLButtonElement>('#top-toolbar button[title="Save sketch"]') ??
      doc.querySelector<HTMLButtonElement>('#top-toolbar button[title="保存草图"]');
    if (!save) throw new Error(t('jsketch.editorUnavailable'));
    save.click();
    if (!this.storageKey) throw new Error(t('jsketch.editorUnavailable'));
    const raw = localStorage.getItem(this.storageKey);
    if (!raw) throw new Error(t('jsketch.empty'));
    const sketch = parseJsketcherSketch(raw);
    if (sketch.objects.length === 0) {
      throw new Error(t('jsketch.empty'));
    }
    return sketch;
  }

  open(options: JsketcherEditorOptions): void {
    if (this.options) return;
    this.options = options;
    this.ready = false;
    this.busy = false;
    this.installHostBridge();
    storageSequence += 1;
    const id = `mcl-${Date.now().toString(36)}-${storageSequence}`;
    this.storageKey = `${STORAGE_PREFIX}${id}`;
    const sketchDocument =
      options.document ?? createEmptyJsketcherDocument(options.plane);
    localStorage.setItem(
      this.storageKey,
      serializeJsketcherDocument(sketchDocument, options.plane),
    );

    this.elements.layer.hidden = false;
    this.elements.toolbar.hidden = false;
    document.documentElement.dataset.jsketchMode = 'on';
    this.elements.nameInput.value = options.name;
    this.elements.planeLabel.textContent = planeLabel(options.plane);
    this.setStatus(t('jsketch.loading'), false);
    this.elements.finishButton.disabled = true;
    this.elements.fitButton.disabled = true;

    const url = new URL(
      `${import.meta.env.BASE_URL}jsketcher/embed.html`,
      window.location.href,
    );
    const theme =
      document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
    url.searchParams.set('theme', theme);
    url.searchParams.set(
      'lang',
      document.documentElement.dataset.language === 'en' ? 'en' : 'zh',
    );
    url.hash = id;
    this.elements.frame.src = url.toString();
    this.readyTimer = window.setTimeout(() => {
      if (this.options && !this.ready) {
        this.markReady();
        this.log('warn', 'JSketcher ready message timed out');
      }
    }, READY_TIMEOUT_MS);
    this.log(
      'info',
      `Opening JSketcher sketch "${options.name}" (${options.mode})`,
    );
  }

  async finish(): Promise<void> {
    const options = this.options;
    if (!options || this.busy) return;
    const name = this.elements.nameInput.value.trim() || options.name;
    if (!name) {
      this.setStatus(t('jsketch.nameRequired'), true);
      this.elements.nameInput.focus();
      return;
    }
    this.busy = true;
    this.elements.finishButton.disabled = true;
    this.elements.cancelButton.disabled = true;
    this.setStatus(t('jsketch.saving'), false);
    try {
      const sketch = this.readDocument();
      const script = serializeJsketcherDocument(sketch, options.plane);
      const onFinish = options.onFinish ?? this.callbacks.onFinish;
      if (!onFinish) throw new Error(t('jsketch.editorUnavailable'));
      await onFinish({ name, document: sketch, script });
      this.busy = false;
      this.close();
    } catch (error) {
      this.busy = false;
      this.elements.finishButton.disabled = false;
      this.elements.cancelButton.disabled = false;
      const message = error instanceof Error ? error.message : String(error);
      this.setStatus(message, true);
      this.log('error', `JSketcher sketch could not be saved: ${message}`);
    }
  }

  fit(): void {
    const doc = this.elements.frame.contentDocument;
    const button =
      doc?.querySelector<HTMLButtonElement>(
        '#top-toolbar button[data-mcl-action="Fit Sketch On Screen"]',
      ) ??
      doc?.querySelector<HTMLButtonElement>(
        '#top-toolbar button[data-mcl-original-title="Fit Sketch On Screen"]',
      ) ??
      doc?.querySelector<HTMLButtonElement>(
        '#top-toolbar button[title="Fit Sketch On Screen"]',
      ) ??
      doc?.querySelector<HTMLButtonElement>('#top-toolbar button[title="适应窗口"]');
    button?.click();
  }

  /**
   * Controls rendered inside the iframe call back through this same-origin
   * bridge. It lets the host merge Finish/Cancel/name/plane into the JSketcher
   * toolbar without duplicating the node state in two documents.
   */
  private installHostBridge(): void {
    const bridge: MclJsketcherHostBridge = {
      getConfig: () => ({
        name: this.elements.nameInput.value,
        planeLabel: this.elements.planeLabel.textContent ?? '',
        language:
          document.documentElement.dataset.language === 'en' ? 'en' : 'zh',
      }),
      getProjection: () => this.options?.projection ?? null,
      setName: (name: string) => {
        this.elements.nameInput.value = name;
      },
      finish: () => {
        void this.finish();
      },
      cancel: () => {
        if (!this.busy) this.close();
      },
    };
    this.hostBridge = bridge;
    (
      window as Window & { mclJsKetcherBridge?: MclJsketcherHostBridge }
    ).mclJsKetcherBridge = bridge;
  }

  private removeHostBridge(): void {
    this.hostBridge = null;
    const target = window as Window & {
      mclJsKetcherBridge?: MclJsketcherHostBridge;
    };
    if (target.mclJsKetcherBridge === this.hostBridge || target.mclJsKetcherBridge) {
      delete target.mclJsKetcherBridge;
    }
  }

  /** Re-localize the embedded toolbar after an application language switch. */
  refreshLanguage(): void {
    if (!this.options) return;
    const win = this.elements.frame.contentWindow as
      | (Window & { mclSetLanguage?: (language: string) => void })
      | null;
    win?.mclSetLanguage?.(
      document.documentElement.dataset.language === 'en' ? 'en' : 'zh',
    );
  }

  close(): void {
    if (!this.options) return;
    const onClosed = this.options.onClosed ?? this.callbacks.onClosed;
    this.options = null;
    this.removeHostBridge();
    this.ready = false;
    this.busy = false;
    if (this.readyTimer !== null) {
      window.clearTimeout(this.readyTimer);
      this.readyTimer = null;
    }
    if (this.storageKey) {
      try {
        localStorage.removeItem(this.storageKey);
      } catch {
        // Ignore storage failures.
      }
      this.storageKey = null;
    }
    this.elements.layer.hidden = true;
    this.elements.toolbar.hidden = true;
    delete document.documentElement.dataset.jsketchMode;
    this.elements.frame.src = 'about:blank';
    this.elements.finishButton.disabled = false;
    this.elements.cancelButton.disabled = false;
    this.elements.fitButton.disabled = false;
    this.setStatus('', false);
    onClosed?.();
  }

  private markReady(): void {
    if (!this.options || this.ready) return;
    this.ready = true;
    if (this.readyTimer !== null) {
      window.clearTimeout(this.readyTimer);
      this.readyTimer = null;
    }
    this.elements.finishButton.disabled = false;
    this.elements.fitButton.disabled = false;
    this.setStatus(t('jsketch.ready'), false);
    this.localizeFrame();
    this.fit();
  }

  private localizeFrame(): void {
    const language = document.documentElement.dataset.language;
    if (language === 'en') return;
    const doc = this.elements.frame.contentDocument;
    if (!doc) return;
    for (const element of doc.querySelectorAll<HTMLElement>('[title]')) {
      if (
        element.hasAttribute('data-mcl-action') ||
        element.hasAttribute('data-mcl-status')
      ) {
        continue;
      }
      const title = element.getAttribute('title');
      if (!title) continue;
      if (!element.dataset.mclOriginalTitle) {
        element.dataset.mclOriginalTitle = title;
      }
      const translated = ZH_TOOLTIPS[title];
      if (translated) element.setAttribute('title', translated);
    }
  }

  private log(level: 'info' | 'warn' | 'error', message: string): void {
    const callback = this.options?.onLog ?? this.callbacks.onLog;
    callback?.(level, message);
  }

  private setStatus(message: string, error: boolean): void {
    this.elements.status.textContent = message;
    this.elements.status.classList.toggle('is-error', error);
    const win = this.elements.frame.contentWindow as
      | (Window & { mclSetStatus?: (message: string, error: boolean) => void })
      | null;
    try {
      // The ready label is parent chrome; the iframe bar only needs status
      // text while saving or after an error.
      win?.mclSetStatus?.(
        message === t('jsketch.ready') ? '' : message,
        error,
      );
    } catch {
      // The iframe may be navigating or already closed.
    }
  }
}

function planeLabel(plane: SketchPlane): string {
  if (plane.type !== 'face') return plane.type;
  const n = plane.normal;
  return `面 · n(${n[0].toFixed(2)}, ${n[1].toFixed(2)}, ${n[2].toFixed(2)})`;
}