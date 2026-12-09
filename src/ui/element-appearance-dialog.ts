/**
 * Colour/opacity override for the picked topology element(s).
 *
 * The override is display-only; it does not touch the body geometry, the node
 * script or history. A later geometry-tree colour or opacity change clears it.
 */
import type { PickResult } from '../viewer/pick-types';
import { t } from './i18n';

export interface ElementAppearanceOptions {
  picks: readonly PickResult[];
  color: string;
  opacity: number;
  onApply: (color: string, opacity: number) => void;
  /** Restore the node-level appearance for the same picks. */
  onReset: () => void;
}

export class ElementAppearanceDialog {
  private readonly modal = this.require<HTMLElement>('#element-appearance-modal');
  private readonly colorInput =
    this.require<HTMLInputElement>('#element-appearance-color');
  private readonly opacityInput =
    this.require<HTMLInputElement>('#element-appearance-opacity');
  private readonly opacityValue =
    this.require<HTMLElement>('#element-appearance-opacity-value');
  private readonly preview =
    this.require<HTMLElement>('#element-appearance-preview');
  private readonly summary =
    this.require<HTMLElement>('#element-appearance-summary');
  private readonly applyButton =
    this.require<HTMLButtonElement>('#element-appearance-apply');
  private readonly resetButton =
    this.require<HTMLButtonElement>('#element-appearance-reset');
  private readonly cancelButton =
    this.require<HTMLButtonElement>('#element-appearance-cancel');
  private readonly closeButton =
    this.require<HTMLButtonElement>('#element-appearance-close');

  private options: ElementAppearanceOptions | null = null;
  private returnFocus: HTMLElement | null = null;

  constructor() {
    this.colorInput.addEventListener('input', () => this.renderPreview());
    this.opacityInput.addEventListener('input', () => this.renderPreview());
    this.applyButton.addEventListener('click', () => this.apply());
    this.resetButton.addEventListener('click', () => this.reset());
    this.cancelButton.addEventListener('click', () => this.cancel());
    this.closeButton.addEventListener('click', () => this.cancel());
    this.modal.addEventListener('pointerdown', (event) => {
      if (event.target === this.modal) this.cancel();
    });
    document.addEventListener('keydown', this.onKeyDown);
  }

  get isOpen(): boolean {
    return this.modal.classList.contains('is-open');
  }

  getColor(): string {
    return this.colorInput.value;
  }

  getOpacity(): number {
    return Number(this.opacityInput.value) / 100;
  }

  open(options: ElementAppearanceOptions): void {
    this.options = options;
    this.returnFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.colorInput.value = normaliseColor(options.color);
    this.opacityInput.value = String(Math.round(options.opacity * 100));
    this.summary.textContent = t('elementAppearance.selected', {
      count: options.picks.length,
      kinds: describePicks(options.picks),
    });
    this.renderPreview();
    this.modal.classList.add('is-open');
    window.requestAnimationFrame(() => this.colorInput.focus());
  }

  close(): void {
    if (!this.isOpen) return;
    this.modal.classList.remove('is-open');
    this.options = null;
    const focus = this.returnFocus;
    this.returnFocus = null;
    if (focus?.isConnected) focus.focus();
  }

  refreshLanguage(): void {
    if (!this.isOpen || !this.options) return;
    this.summary.textContent = t('elementAppearance.selected', {
      count: this.options.picks.length,
      kinds: describePicks(this.options.picks),
    });
    this.renderPreview();
  }

  private apply(): void {
    if (!this.options) return;
    const options = this.options;
    const color = this.colorInput.value;
    const opacity = this.getOpacity();
    this.close();
    options.onApply(color, opacity);
  }

  private reset(): void {
    if (!this.options) return;
    const options = this.options;
    this.close();
    options.onReset();
  }

  private cancel(): void {
    this.close();
  }

  private renderPreview(): void {
    const color = this.colorInput.value;
    const opacity = this.getOpacity();
    this.preview.style.background = color;
    this.preview.style.opacity = String(opacity);
    this.opacityValue.textContent = `${Math.round(opacity * 100)}%`;
  }

  private onKeyDown = (event: KeyboardEvent): void => {
    if (!this.isOpen) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      this.cancel();
    }
  };

  private require<T extends Element>(selector: string): T {
    const element = document.querySelector<T>(selector);
    if (!element) throw new Error(`Missing element: ${selector}`);
    return element;
  }
}

function normaliseColor(value: string): string {
  const match = /^#([0-9a-f]{6})$/i.exec(value.trim());
  return match ? `#${match[1].toLowerCase()}` : '#8899aa';
}

function describePicks(picks: readonly PickResult[]): string {
  const labels = new Set(
    picks.map((pick) => {
      if (pick.mode === 'body') return t('pick.cat.body');
      return t(`pick.cat.${pick.mode}` as Parameters<typeof t>[0]);
    }),
  );
  return [...labels].join(' / ');
}