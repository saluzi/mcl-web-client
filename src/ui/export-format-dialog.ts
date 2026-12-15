/**
 * Small format chooser used by the primitive panel's export actions.
 *
 * The dialog asks for one of the four CAD export formats and returns the
 * choice synchronously through `onChoose`; dismissing it calls `onDismiss`.
 */
import type { ExportFormat } from '../cad/kernel';
import { t, type MessageKey } from './i18n';

export interface ExportFormatDialogOptions {
  titleKey: MessageKey;
  hintKey: MessageKey;
  params?: Record<string, string | number>;
  onChoose: (format: ExportFormat) => void;
  onDismiss?: () => void;
}

const FORMATS: ExportFormat[] = ['brep', 'step', 'iges', 'stl'];

export class ExportFormatDialog {
  private readonly modal = this.require<HTMLElement>('#export-format-modal');
  private readonly dialog = this.require<HTMLElement>('#export-format-dialog');
  private readonly title = this.require<HTMLElement>('#export-format-title');
  private readonly hint = this.require<HTMLElement>('#export-format-hint');
  private readonly closeButton =
    this.require<HTMLButtonElement>('#export-format-close');
  private readonly cancelButton =
    this.require<HTMLButtonElement>('#export-format-cancel');
  private readonly formatButtons = [
    ...this.dialog.querySelectorAll<HTMLButtonElement>('[data-export-format]'),
  ];

  private options: ExportFormatDialogOptions | null = null;
  private returnFocus: HTMLElement | null = null;

  constructor() {
    this.closeButton.addEventListener('click', () => this.dismiss());
    this.cancelButton.addEventListener('click', () => this.dismiss());
    this.modal.addEventListener('pointerdown', (event) => {
      if (event.target === this.modal) this.dismiss();
    });
    for (const button of this.formatButtons) {
      button.addEventListener('click', () => {
        const format = button.dataset.exportFormat as ExportFormat | undefined;
        if (!format || !FORMATS.includes(format) || !this.options) return;
        const onChoose = this.options.onChoose;
        this.hide();
        onChoose(format);
      });
    }
    document.addEventListener(
      'keydown',
      (event) => {
        if (!this.isOpen || event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        this.dismiss();
      },
      true,
    );
  }

  get isOpen(): boolean {
    return this.modal.classList.contains('is-open');
  }

  open(options: ExportFormatDialogOptions): void {
    this.options = options;
    this.returnFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.renderTexts();
    this.modal.classList.add('is-open');
    window.requestAnimationFrame(() => this.formatButtons[0]?.focus());
  }

  refreshLanguage(): void {
    if (this.isOpen) this.renderTexts();
  }

  private dismiss(): void {
    if (!this.isOpen) return;
    const onDismiss = this.options?.onDismiss;
    this.hide();
    onDismiss?.();
  }

  private hide(): void {
    this.modal.classList.remove('is-open');
    this.options = null;
    const focus = this.returnFocus;
    this.returnFocus = null;
    if (focus?.isConnected) focus.focus();
  }

  private renderTexts(): void {
    if (!this.options) return;
    const params = this.options.params ?? {};
    this.title.textContent = t(this.options.titleKey, params);
    this.hint.textContent = t(this.options.hintKey, params);
    this.dialog.setAttribute('aria-label', this.title.textContent ?? '');
  }

  private require<T extends Element>(selector: string): T {
    const element = document.querySelector<T>(selector);
    if (!element) throw new Error(`Missing element: ${selector}`);
    return element;
  }
}