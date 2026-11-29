/**
 * Small single-field dialog used for naming new folders. The editor modal is
 * reserved for scripts; this keeps the folder flow light while still allowing
 * a custom name before the node is created.
 */
import { t } from './i18n';

export interface NameDialogOptions {
  value: string;
  onConfirm: (name: string) => void;
}

export class NameDialog {
  private readonly modal = this.require<HTMLElement>('#name-modal');
  private readonly input = this.require<HTMLInputElement>('#name-dialog-input');
  private readonly errorBox = this.require<HTMLElement>('#name-dialog-error');
  private readonly confirmButton = this.require<HTMLButtonElement>('#name-dialog-confirm');
  private readonly cancelButton = this.require<HTMLButtonElement>('#name-dialog-cancel');
  private readonly closeButton = this.require<HTMLButtonElement>('#name-dialog-close');

  private options: NameDialogOptions | null = null;

  constructor() {
    this.confirmButton.addEventListener('click', () => this.submit());
    this.cancelButton.addEventListener('click', () => this.close());
    this.closeButton.addEventListener('click', () => this.close());
    this.input.addEventListener('input', () => this.clearError());
    this.input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        this.submit();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        this.close();
      }
    });
    this.modal.addEventListener('pointerdown', (event) => {
      if (event.target === this.modal) this.close();
    });
  }

  get isOpen(): boolean {
    return this.modal.classList.contains('is-open');
  }

  open(options: NameDialogOptions): void {
    this.options = options;
    this.input.value = options.value;
    this.input.placeholder = t('folder.namePlaceholder');
    this.clearError();
    this.modal.classList.add('is-open');
    window.requestAnimationFrame(() => {
      this.input.focus();
      this.input.select();
    });
  }

  close(): void {
    this.modal.classList.remove('is-open');
    this.options = null;
  }

  refreshLanguage(): void {
    if (this.isOpen) this.input.placeholder = t('folder.namePlaceholder');
  }

  private submit(): void {
    if (!this.options) return;
    const name = this.input.value.trim();
    if (!name) {
      this.errorBox.hidden = false;
      this.errorBox.textContent = t('folder.nameRequired');
      this.input.focus();
      return;
    }
    const { onConfirm } = this.options;
    this.close();
    onConfirm(name);
  }

  private clearError(): void {
    this.errorBox.hidden = true;
    this.errorBox.textContent = '';
  }

  private require<T extends Element>(selector: string): T {
    const element = document.querySelector<T>(selector);
    if (!element) throw new Error(`Missing element: ${selector}`);
    return element;
  }
}