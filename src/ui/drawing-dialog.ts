/**
 * Engineering-drawing workflow: choose geometry-tree nodes, then configure the
 * SMLib drawing views/export. The actual SMLib projection and DXF/SVG writing
 * happen in `App`, which owns the scene and the lazy SMLib kernel.
 */
import { t, type MessageKey } from './i18n';

export type DrawingViewName =
  | 'front'
  | 'back'
  | 'top'
  | 'bottom'
  | 'left'
  | 'right';

export type DrawingProjection = 'first-angle' | 'third-angle';
export type DrawingFormat = 'dxf' | 'svg';

export interface DrawingSettings {
  views: DrawingViewName[];
  projection: DrawingProjection;
  hidden: boolean;
  tangentEdges: boolean;
  /** `null` lets SMLib use its automatic gap. */
  gap: number | null;
  format: DrawingFormat;
  preview: boolean;
}

export type DrawingNodeOption =
  | { kind: 'folder'; id: string; name: string; depth: number }
  | {
      kind: 'node';
      id: string;
      name: string;
      depth: number;
      type: 'geometry' | 'reference' | 'pm' | 'sketch' | 'jsketch';
      bodyCount: number;
    };

export interface DrawingDialogOptions {
  nodes: readonly DrawingNodeOption[];
  selectedIds: readonly string[];
}

export interface DrawingDialogResult {
  nodeIds: string[];
  settings: DrawingSettings;
}

export const DRAWING_VIEWS: DrawingViewName[] = [
  'front',
  'top',
  'left',
  'right',
  'back',
  'bottom',
];

const TYPE_LABEL: Record<string, MessageKey> = {
  geometry: 'tree.geometry',
  reference: 'tree.reference',
  pm: 'tree.pm',
  sketch: 'tree.sketch',
  jsketch: 'tree.jsketch',
};

const VIEW_LABEL: Record<DrawingViewName, MessageKey> = {
  front: 'drawing.view.front',
  back: 'drawing.view.back',
  top: 'drawing.view.top',
  bottom: 'drawing.view.bottom',
  left: 'drawing.view.left',
  right: 'drawing.view.right',
};

const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

export class DrawingDialog {
  private readonly modal = this.require<HTMLElement>('#drawing-modal');
  private readonly stageTitle = this.require<HTMLElement>('#drawing-stage-title');
  private readonly selectionStage = this.require<HTMLElement>('#drawing-selection-stage');
  private readonly settingsStage = this.require<HTMLElement>('#drawing-settings-stage');
  private readonly nodeHost = this.require<HTMLElement>('#drawing-node-list');
  private readonly nodeSummary = this.require<HTMLElement>('#drawing-node-summary');
  private readonly errorHost = this.require<HTMLElement>('#drawing-error');
  private readonly nextButton = this.require<HTMLButtonElement>('#drawing-next');
  private readonly backButton = this.require<HTMLButtonElement>('#drawing-back');
  private readonly generateButton =
    this.require<HTMLButtonElement>('#drawing-generate');
  private readonly cancelButton = this.require<HTMLButtonElement>('#drawing-cancel');
  private readonly closeButton = this.require<HTMLButtonElement>('#drawing-close');
  private readonly formatSelect = this.require<HTMLSelectElement>('#drawing-format');
  private readonly projectionSelect =
    this.require<HTMLSelectElement>('#drawing-projection');
  private readonly hiddenInput = this.require<HTMLInputElement>('#drawing-hidden');
  private readonly tangentInput = this.require<HTMLInputElement>('#drawing-tangent');
  private readonly gapInput = this.require<HTMLInputElement>('#drawing-gap');
  private readonly previewInput = this.require<HTMLInputElement>('#drawing-preview');

  private nodes: DrawingNodeOption[] = [];
  private selected = new Set<string>();
  private stage: 'selection' | 'settings' = 'selection';
  private resolveOpen: ((result: DrawingDialogResult | null) => void) | null = null;
  private returnFocus: HTMLElement | null = null;

  constructor() {
    this.nodeHost.addEventListener('change', (event) => {
      const input = (event.target as HTMLElement | null)?.closest<HTMLInputElement>(
        'input[data-drawing-node]',
      );
      if (!input) return;
      const id = input.dataset.drawingNode ?? '';
      if (input.checked) this.selected.add(id);
      else this.selected.delete(id);
      this.renderSummary();
    });
    this.require<HTMLButtonElement>('#drawing-select-all').addEventListener(
      'click',
      () => this.selectAll(true),
    );
    this.require<HTMLButtonElement>('#drawing-select-none').addEventListener(
      'click',
      () => this.selectAll(false),
    );
    this.nextButton.addEventListener('click', () => this.showSettings());
    this.backButton.addEventListener('click', () => this.showSelection());
    this.generateButton.addEventListener('click', () => this.submit());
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

  getStage(): 'selection' | 'settings' {
    return this.stage;
  }

  getSelectedNodeIds(): string[] {
    return [...this.selected];
  }

  getSettings(): DrawingSettings {
    return this.readSettings();
  }

  /** Test/debug override for the settings controls. */
  setSettings(settings: Partial<DrawingSettings>): void {
    if (settings.views) {
      for (const input of this.viewInputs()) {
        input.checked = settings.views.includes(
          input.dataset.drawingView as DrawingViewName,
        );
      }
    }
    if (settings.projection) this.projectionSelect.value = settings.projection;
    if (settings.hidden !== undefined) this.hiddenInput.checked = settings.hidden;
    if (settings.tangentEdges !== undefined) {
      this.tangentInput.checked = settings.tangentEdges;
    }
    if (settings.gap !== undefined) {
      this.gapInput.value = settings.gap === null ? '' : String(settings.gap);
    }
    if (settings.format) this.formatSelect.value = settings.format;
    if (settings.preview !== undefined) this.previewInput.checked = settings.preview;
  }

  open(options: DrawingDialogOptions): Promise<DrawingDialogResult | null> {
    if (this.isOpen) return Promise.resolve(null);
    this.nodes = [...options.nodes];
    this.selected = new Set(options.selectedIds);
    this.stage = 'selection';
    this.returnFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.resetSettings();
    this.renderNodes();
    this.renderStage();
    this.modal.classList.add('is-open');
    window.requestAnimationFrame(() => {
      this.nodeHost
        .querySelector<HTMLInputElement>('input[data-drawing-node]')
        ?.focus();
    });
    return new Promise((resolve) => {
      this.resolveOpen = resolve;
    });
  }

  refreshLanguage(): void {
    if (!this.isOpen) return;
    this.renderNodes();
    this.renderStage();
  }

  private resetSettings(): void {
    for (const input of this.viewInputs()) {
      input.checked = ['front', 'top', 'left'].includes(
        input.dataset.drawingView ?? '',
      );
    }
    this.projectionSelect.value = 'first-angle';
    this.hiddenInput.checked = true;
    this.tangentInput.checked = false;
    this.gapInput.value = '';
    this.formatSelect.value = 'dxf';
    this.previewInput.checked = true;
  }

  private viewInputs(): HTMLInputElement[] {
    return [
      ...this.settingsStage.querySelectorAll<HTMLInputElement>(
        'input[data-drawing-view]',
      ),
    ];
  }

  private renderNodes(): void {
    const rows = this.nodes.map((option) => {
      const indent = 10 + option.depth * 16;
      if (option.kind === 'folder') {
        return `<div class="drawing-node-folder" style="padding-left:${indent}px">${escapeHtml(
          option.name,
        )}</div>`;
      }
      const checked = this.selected.has(option.id) ? ' checked' : '';
      const type = t(TYPE_LABEL[option.type] ?? 'tree.geometry');
      return `<label class="drawing-node-row" style="padding-left:${indent}px">
        <input type="checkbox" data-drawing-node="${escapeHtml(option.id)}"${checked} />
        <span class="drawing-node-name">${escapeHtml(option.name)}</span>
        <span class="drawing-node-type">${escapeHtml(type)}</span>
        <span class="drawing-node-count">${t('drawing.nodeBodyCount', {
          count: option.bodyCount,
        })}</span>
      </label>`;
    });
    this.nodeHost.innerHTML =
      rows.length > 0
        ? rows.join('')
        : `<div class="panel-empty small">
             <span class="panel-empty-title">${t('drawing.noNodes')}</span>
           </div>`;
    this.renderSummary();
  }

  private selectAll(checked: boolean): void {
    this.selected.clear();
    if (checked) {
      for (const node of this.nodes) {
        if (node.kind === 'node') this.selected.add(node.id);
      }
    }
    for (const input of this.nodeHost.querySelectorAll<HTMLInputElement>(
      'input[data-drawing-node]',
    )) {
      input.checked = checked;
    }
    this.renderSummary();
  }

  private renderSummary(): void {
    this.nodeSummary.textContent = t('drawing.selectedNodes', {
      count: this.selected.size,
    });
    this.nextButton.disabled = this.selected.size === 0;
  }

  private showSettings(): void {
    if (this.selected.size === 0) {
      this.setError(t('drawing.noSelection'));
      return;
    }
    this.setError(null);
    this.stage = 'settings';
    this.renderStage();
  }

  private showSelection(): void {
    this.setError(null);
    this.stage = 'selection';
    this.renderStage();
  }

  private renderStage(): void {
    const settings = this.stage === 'settings';
    this.selectionStage.hidden = settings;
    this.settingsStage.hidden = !settings;
    this.stageTitle.textContent = t(
      settings ? 'drawing.settingsTitle' : 'drawing.selectTitle',
    );
    this.backButton.hidden = !settings;
    this.nextButton.hidden = settings;
    this.generateButton.hidden = !settings;
    this.nextButton.disabled = this.selected.size === 0;
    this.renderSummary();
  }

  private readSettings(): DrawingSettings {
    const views = this.viewInputs()
      .filter((input) => input.checked)
      .map((input) => input.dataset.drawingView as DrawingViewName);
    const gapText = this.gapInput.value.trim();
    const gap = gapText === '' ? null : Number(gapText);
    return {
      views,
      projection:
        this.projectionSelect.value === 'third-angle'
          ? 'third-angle'
          : 'first-angle',
      hidden: this.hiddenInput.checked,
      tangentEdges: this.tangentInput.checked,
      gap: gap !== null && Number.isFinite(gap) && gap >= 0 ? gap : null,
      format: this.formatSelect.value === 'svg' ? 'svg' : 'dxf',
      preview: this.previewInput.checked,
    };
  }

  private submit(): void {
    if (!this.isOpen) return;
    const settings = this.readSettings();
    if (settings.views.length === 0) {
      this.setError(t('drawing.noViews'));
      return;
    }
    if (this.gapInput.value.trim() !== '' && settings.gap === null) {
      this.setError(t('drawing.invalidGap'));
      return;
    }
    const result = {
      nodeIds: [...this.selected],
      settings,
    };
    this.finish(result);
  }

  private dismiss(): void {
    this.finish(null);
  }

  private setError(message: string | null): void {
    this.errorHost.textContent = message ?? '';
    this.errorHost.hidden = !message;
  }

  private finish(result: DrawingDialogResult | null): void {
    if (!this.isOpen) return;
    this.modal.classList.remove('is-open');
    this.setError(null);
    const resolve = this.resolveOpen;
    this.resolveOpen = null;
    const focus = this.returnFocus;
    this.returnFocus = null;
    if (focus?.isConnected) focus.focus();
    resolve?.(result);
  }

  private onKeyDown = (event: KeyboardEvent): void => {
    if (!this.isOpen || event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    this.dismiss();
  };

  private require<T extends Element>(selector: string): T {
    const element = document.querySelector<T>(selector);
    if (!element) throw new Error(`Missing element: ${selector}`);
    return element;
  }
}

export function drawingViewLabel(view: DrawingViewName): string {
  return t(VIEW_LABEL[view]);
}