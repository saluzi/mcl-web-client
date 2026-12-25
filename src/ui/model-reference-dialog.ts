/**
 * “Model reference” chooser used from the assistant composer.
 *
 * The selected geometry-tree nodes are converted into files on the client
 * (images, scripts or CAD exports) and attached to the chat through the same
 * upload path as local attachments. This dialog only chooses the format and,
 * for images, the camera views.
 */
import { t } from './i18n';
import type { ViewName } from '../viewer/Viewer';
import type { DrawingProjection, DrawingViewName } from './drawing-dialog';

export type ModelReferenceMode =
  | 'image'
  | 'drawing'
  | 'script'
  | 'step'
  | 'brep'
  | 'stl'
  | 'iges';

export type ModelReferenceDrawingFormat = 'png' | 'dxf' | 'svg';

export interface ModelReferenceDrawingSettings {
  views: DrawingViewName[];
  projection: DrawingProjection;
  hidden: boolean;
  tangentEdges: boolean;
  /** `null` lets SMLib choose the automatic gap. */
  gap: number | null;
  format: ModelReferenceDrawingFormat;
}

export interface ModelReferenceChoice {
  mode: ModelReferenceMode;
  /** Camera views for the `image` mode, in presentation order. */
  views: ModelReferenceView[];
  /** Engineering-drawing settings for the `drawing` mode. */
  drawing?: ModelReferenceDrawingSettings;
}

export interface ModelReferenceView {
  view: ViewName;
  key: string;
}

export interface ModelReferenceOpenOptions {
  /** Node names shown in the summary line. */
  nodeNames: readonly string[];
}

const MODES: ModelReferenceMode[] = [
  'image',
  'drawing',
  'script',
  'step',
  'brep',
  'stl',
  'iges',
];

const DRAWING_VIEW_ORDER: DrawingViewName[] = [
  'front',
  'top',
  'left',
  'right',
  'back',
  'bottom',
];

const DEFAULT_DRAWING_VIEWS: DrawingViewName[] = ['front', 'top', 'left'];

const DEFAULT_VIEWS: ModelReferenceView[] = [
  { view: 'front', key: 'front' },
  { view: 'left', key: 'left' },
  { view: 'top', key: 'top' },
  { view: 'iso', key: 'iso' },
];

const VIEW_ORDER: ModelReferenceView[] = [
  { view: 'front', key: 'front' },
  { view: 'left', key: 'left' },
  { view: 'top', key: 'top' },
  { view: 'iso', key: 'iso' },
  { view: 'back', key: 'back' },
  { view: 'right', key: 'right' },
  { view: 'bottom', key: 'bottom' },
];

const VIEW_LABEL_KEYS = {
  front: 'modelRef.view.front',
  left: 'modelRef.view.left',
  top: 'modelRef.view.top',
  iso: 'modelRef.view.iso',
  back: 'modelRef.view.back',
  right: 'modelRef.view.right',
  bottom: 'modelRef.view.bottom',
} as const;

export class ModelReferenceDialog {
  private readonly modal = this.require<HTMLElement>('#model-reference-modal');
  private readonly summary = this.require<HTMLElement>('#model-reference-summary');
  private readonly modeHost = this.require<HTMLElement>('#model-reference-modes');
  private readonly viewHost = this.require<HTMLElement>('#model-reference-views');
  private readonly drawingHost = this.require<HTMLElement>('#model-reference-drawing');
  private readonly drawingProjection =
    this.require<HTMLSelectElement>('#model-reference-drawing-projection');
  private readonly drawingHidden =
    this.require<HTMLInputElement>('#model-reference-drawing-hidden');
  private readonly drawingTangent =
    this.require<HTMLInputElement>('#model-reference-drawing-tangent');
  private readonly drawingGap =
    this.require<HTMLInputElement>('#model-reference-drawing-gap');
  private readonly drawingFormat =
    this.require<HTMLSelectElement>('#model-reference-drawing-format');
  private readonly errorHost = this.require<HTMLElement>('#model-reference-error');
  private readonly confirmButton =
    this.require<HTMLButtonElement>('#model-reference-confirm');
  private readonly cancelButton =
    this.require<HTMLButtonElement>('#model-reference-cancel');
  private readonly closeButton =
    this.require<HTMLButtonElement>('#model-reference-close');

  private mode: ModelReferenceMode = 'image';
  private selectedViews = new Set<string>(DEFAULT_VIEWS.map((view) => view.key));
  private nodeNames: string[] = [];
  private resolveOpen: ((choice: ModelReferenceChoice | null) => void) | null = null;
  private returnFocus: HTMLElement | null = null;
  private errorText: string | null = null;

  constructor() {
    this.modeHost.addEventListener('click', this.onModeClick);
    this.viewHost.addEventListener('change', this.onViewChange);
    this.drawingHost.addEventListener('change', this.onDrawingChange);
    this.drawingHost.addEventListener('input', this.onDrawingChange);
    this.confirmButton.addEventListener('click', () => this.submit());
    this.cancelButton.addEventListener('click', () => this.dismiss());
    this.closeButton.addEventListener('click', () => this.dismiss());
    this.modal.addEventListener('pointerdown', (event) => {
      if (event.target === this.modal) this.dismiss();
    });
    document.addEventListener('keydown', this.onKeyDown, true);
  }

  get isOpen(): boolean {
    return this.modal.classList.contains('is-open');
  }

  getMode(): ModelReferenceMode {
    return this.mode;
  }

  /** Selected camera-view keys, in the fixed presentation order. */
  getViews(): string[] {
    return VIEW_ORDER.filter((view) => this.selectedViews.has(view.key)).map(
      (view) => view.key,
    );
  }

  /** Current engineering-drawing settings (used by the `drawing` mode). */
  getDrawingSettings(): ModelReferenceDrawingSettings {
    const checked = new Set(
      [...this.drawingInputs()]
        .filter((input) => input.checked)
        .map((input) => input.dataset.modelRefDrawingView as DrawingViewName),
    );
    const views = DRAWING_VIEW_ORDER.filter((view) => checked.has(view));
    const gapText = this.drawingGap.value.trim();
    const gap = gapText === '' ? null : Number(gapText);
    return {
      views,
      projection:
        this.drawingProjection.value === 'third-angle'
          ? 'third-angle'
          : 'first-angle',
      hidden: this.drawingHidden.checked,
      tangentEdges: this.drawingTangent.checked,
      gap: gap !== null && Number.isFinite(gap) && gap >= 0 ? gap : null,
      format:
        this.drawingFormat.value === 'dxf'
          ? 'dxf'
          : this.drawingFormat.value === 'svg'
            ? 'svg'
            : 'png',
    };
  }

  /** Test/debug override for the engineering-drawing settings. */
  setDrawingSettings(settings: Partial<ModelReferenceDrawingSettings>): void {
    if (settings.views) {
      for (const input of this.drawingInputs()) {
        input.checked = settings.views.includes(
          input.dataset.modelRefDrawingView as DrawingViewName,
        );
      }
    }
    if (settings.projection) this.drawingProjection.value = settings.projection;
    if (settings.hidden !== undefined) this.drawingHidden.checked = settings.hidden;
    if (settings.tangentEdges !== undefined) {
      this.drawingTangent.checked = settings.tangentEdges;
    }
    if (settings.gap !== undefined) {
      this.drawingGap.value = settings.gap === null ? '' : String(settings.gap);
    }
    if (settings.format) this.drawingFormat.value = settings.format;
  }

  open(options: ModelReferenceOpenOptions): Promise<ModelReferenceChoice | null> {
    if (this.isOpen) return Promise.resolve(null);
    this.nodeNames = [...options.nodeNames];
    this.errorText = null;
    this.resetDrawingSettings();
    this.render();
    this.returnFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.modal.classList.add('is-open');
    window.requestAnimationFrame(() => {
      this.modeHost
        .querySelector<HTMLButtonElement>('[data-model-ref-mode].is-active')
        ?.focus();
    });
    return new Promise((resolve) => {
      this.resolveOpen = resolve;
    });
  }

  refreshLanguage(): void {
    if (!this.isOpen) return;
    this.render();
  }

  private onModeClick = (event: Event): void => {
    const target = event.target as HTMLElement | null;
    const button = target?.closest<HTMLButtonElement>('[data-model-ref-mode]');
    if (!button) return;
    const mode = button.dataset.modelRefMode as ModelReferenceMode | undefined;
    if (!mode || !MODES.includes(mode)) return;
    this.mode = mode;
    this.errorText = null;
    this.render();
    button.focus();
  };

  private onViewChange = (): void => {
    this.selectedViews = new Set(
      [...this.viewHost.querySelectorAll<HTMLInputElement>('[data-model-ref-view]')]
        .filter((input) => input.checked)
        .map((input) => input.dataset.modelRefView ?? '')
        .filter(Boolean),
    );
    this.errorText = null;
    this.render();
  };

  private onDrawingChange = (): void => {
    if (!this.errorText) return;
    this.errorText = null;
    this.render();
  };

  private drawingInputs(): HTMLInputElement[] {
    return [
      ...this.drawingHost.querySelectorAll<HTMLInputElement>(
        'input[data-model-ref-drawing-view]',
      ),
    ];
  }

  private resetDrawingSettings(): void {
    for (const input of this.drawingInputs()) {
      input.checked = DEFAULT_DRAWING_VIEWS.includes(
        input.dataset.modelRefDrawingView as DrawingViewName,
      );
    }
    this.drawingProjection.value = 'first-angle';
    this.drawingHidden.checked = true;
    this.drawingTangent.checked = false;
    this.drawingGap.value = '';
    this.drawingFormat.value = 'png';
  }

  private onKeyDown = (event: KeyboardEvent): void => {
    if (!this.isOpen) return;
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    this.dismiss();
  };

  private submit(): void {
    if (!this.isOpen) return;
    if (this.mode === 'image' && this.selectedViews.size === 0) {
      this.errorText = t('modelRef.noViews');
      this.render();
      return;
    }
    const views = VIEW_ORDER.filter((view) => this.selectedViews.has(view.key));
    const choice: ModelReferenceChoice = {
      mode: this.mode,
      views: views.length > 0 ? views : DEFAULT_VIEWS,
    };
    if (this.mode === 'drawing') {
      const settings = this.getDrawingSettings();
      if (settings.views.length === 0) {
        this.errorText = t('drawing.noViews');
        this.render();
        return;
      }
      if (this.drawingGap.value.trim() !== '' && settings.gap === null) {
        this.errorText = t('drawing.invalidGap');
        this.render();
        return;
      }
      choice.drawing = settings;
    }
    this.finish(choice);
  }

  private dismiss(): void {
    this.finish(null);
  }

  private finish(choice: ModelReferenceChoice | null): void {
    if (!this.isOpen) return;
    this.modal.classList.remove('is-open');
    this.errorText = null;
    this.viewHost.toggleAttribute('hidden', true);
    this.drawingHost.toggleAttribute('hidden', true);
    const resolve = this.resolveOpen;
    this.resolveOpen = null;
    const focus = this.returnFocus;
    this.returnFocus = null;
    if (focus?.isConnected) focus.focus();
    resolve?.(choice);
  }

  private render(): void {
    for (const button of this.modeHost.querySelectorAll<HTMLButtonElement>(
      '[data-model-ref-mode]',
    )) {
      const active = button.dataset.modelRefMode === this.mode;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-checked', String(active));
      button.tabIndex = active ? 0 : -1;
    }
    this.viewHost.toggleAttribute('hidden', this.mode !== 'image');
    this.drawingHost.toggleAttribute('hidden', this.mode !== 'drawing');
    const nameList = this.nodeNames.slice(0, 4).join('、');
    const more = this.nodeNames.length > 4 ? '…' : '';
    this.summary.textContent =
      this.nodeNames.length > 0
        ? t('modelRef.summary', {
            count: this.nodeNames.length,
            names: `${nameList}${more}`,
          })
        : t('modelRef.summaryEmpty');
    this.summary.classList.toggle('is-empty', this.nodeNames.length === 0);
    this.confirmButton.disabled = this.nodeNames.length === 0;
    this.errorHost.textContent = this.errorText ?? '';
    this.errorHost.hidden = !this.errorText;
    for (const input of this.viewHost.querySelectorAll<HTMLInputElement>(
      '[data-model-ref-view]',
    )) {
      input.checked = this.selectedViews.has(input.dataset.modelRefView ?? '');
    }
    for (const label of this.modal.querySelectorAll<HTMLElement>(
      '[data-i18n]',
    )) {
      const key = label.dataset.i18n;
      if (key) label.textContent = t(key as Parameters<typeof t>[0]);
    }
  }

  private require<T extends Element>(selector: string): T {
    const element = document.querySelector<T>(selector);
    if (!element) throw new Error(`Missing element: ${selector}`);
    return element;
  }
}

/** Ordered view descriptors used when generating reference images. */
export function modelReferenceViewList(
  keys: readonly string[],
): ModelReferenceView[] {
  const selected = new Set(keys);
  return VIEW_ORDER.filter((view) => selected.has(view.key));
}

export function modelReferenceViewLabel(key: string): string {
  const labelKey = VIEW_LABEL_KEYS[key as keyof typeof VIEW_LABEL_KEYS];
  return labelKey ? t(labelKey) : key;
}