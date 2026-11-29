/**
 * Small modal confirmation dialog.
 *
 * Used by flows that need an explicit yes/no decision before continuing (for
 * example the loader import's "store a file link instead of base64" choice).
 * Like `NameDialog` it reuses the script modal chrome but stays deliberately
 * minimal: a title, a message and two buttons.
 */
import { t, type MessageKey } from './i18n';

export interface ConfirmDialogOptions {
  titleKey: MessageKey;
  kickerKey?: MessageKey;
  messageKey: MessageKey;
  /** Interpolation values for the localized title/message/buttons. */
  params?: Record<string, string | number>;
  confirmKey: MessageKey;
  cancelKey?: MessageKey;
  /** Style the confirm button as a destructive action. */
  danger?: boolean;
  onConfirm: () => void;
  /** The secondary button was chosen (a decision, not a dismissal). */
  onCancel?: () => void;
  /** The dialog was dismissed (close icon, backdrop or Escape). */
  onDismiss?: () => void;
}

export class ConfirmDialog {
  private readonly modal = this.require<HTMLElement>('#confirm-modal');
  private readonly title = this.require<HTMLElement>('#confirm-title');
  private readonly kicker = this.require<HTMLElement>('#confirm-kicker');
  private readonly message = this.require<HTMLElement>('#confirm-message');
  private readonly confirmButton = this.require<HTMLButtonElement>('#confirm-ok');
  private readonly cancelButton = this.require<HTMLButtonElement>('#confirm-cancel');
  private readonly closeButton = this.require<HTMLButtonElement>('#confirm-close');

  private options: ConfirmDialogOptions | null = null;
  private returnFocus: HTMLElement | null = null;

  constructor() {
    this.confirmButton.addEventListener('click', () => this.submit());
    this.cancelButton.addEventListener('click', () => this.chooseCancel());
    this.closeButton.addEventListener('click', () => this.cancel());
    this.modal.addEventListener('pointerdown', (event) => {
      if (event.target === this.modal) this.cancel();
    });
    document.addEventListener('keydown', this.onKeyDown);
  }

  get isOpen(): boolean {
    return this.modal.classList.contains('is-open');
  }

  open(options: ConfirmDialogOptions): void {
    this.options = options;
    this.returnFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.confirmButton.classList.toggle('is-danger', options.danger === true);
    this.renderTexts();
    this.modal.classList.add('is-open');
    window.requestAnimationFrame(() => this.confirmButton.focus());
  }

  close(): void {
    this.modal.classList.remove('is-open');
    this.options = null;
    const focus = this.returnFocus;
    this.returnFocus = null;
    if (focus?.isConnected) focus.focus();
  }

  /** Dismiss without choosing: backdrop, close icon or Escape. */
  cancel(): void {
    if (!this.isOpen) return;
    const onDismiss = this.options?.onDismiss;
    this.close();
    onDismiss?.();
  }

  /** The secondary decision button. */
  private chooseCancel(): void {
    if (!this.isOpen) return;
    const onCancel = this.options?.onCancel;
    this.close();
    onCancel?.();
  }

  refreshLanguage(): void {
    if (this.isOpen) this.renderTexts();
  }

  private submit(): void {
    if (!this.options) return;
    const { onConfirm } = this.options;
    this.close();
    onConfirm();
  }

  private onKeyDown = (event: KeyboardEvent): void => {
    if (!this.isOpen) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      this.cancel();
    } else if (event.key === 'Enter' && !this.isBusyControl(event.target)) {
      event.preventDefault();
      event.stopPropagation();
      this.submit();
    }
  };

  private isBusyControl(target: EventTarget | null): boolean {
    return (
      target instanceof HTMLElement &&
      Boolean(target.closest('button, input, textarea, select, a'))
    );
  }

  private renderTexts(): void {
    const options = this.options;
    if (!options) return;
    const params = options.params ?? {};
    this.title.textContent = t(options.titleKey, params);
    this.kicker.hidden = !options.kickerKey;
    this.kicker.textContent = options.kickerKey ? t(options.kickerKey, params) : '';
    this.message.textContent = t(options.messageKey, params);
    this.confirmButton.textContent = t(options.confirmKey, params);
    this.cancelButton.textContent = t(options.cancelKey ?? 'confirm.cancel', params);
  }

  private require<T extends Element>(selector: string): T {
    const element = document.querySelector<T>(selector);
    if (!element) throw new Error(`Missing element: ${selector}`);
    return element;
  }
}