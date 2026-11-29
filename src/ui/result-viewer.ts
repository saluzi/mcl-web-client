/**
 * Read-only JSON viewer for one PM execution result. The dialog intentionally
 * has no editable control: context-menu "View" must never modify the stored
 * primitive object.
 */
import { FloatingDialog } from './floating-dialog';
import { t } from './i18n';

export class ResultViewer {
  private readonly modal = this.require<HTMLElement>('#result-modal');
  private readonly dialog = this.require<HTMLElement>('#result-dialog');
  private readonly floating = new FloatingDialog({
    overlay: this.modal,
    dialog: this.dialog,
    handle: this.require<HTMLElement>('#result-dialog .script-head'),
    minWidth: 360,
    minHeight: 240,
  });
  private readonly title = this.require<HTMLElement>('#result-title');
  private readonly kicker = this.require<HTMLElement>('#result-kicker');
  private readonly output = this.require<HTMLElement>('#result-json');
  private readonly closeButton = this.require<HTMLButtonElement>('#result-close');
  private readonly dismissButton = this.require<HTMLButtonElement>('#result-dismiss');

  private name = '';
  private returnFocus: HTMLElement | null = null;

  constructor() {
    this.closeButton.addEventListener('click', () => this.close());
    this.dismissButton.addEventListener('click', () => this.close());
    document.addEventListener('keydown', (event) => {
      if (!this.isOpen || event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      this.close();
    });
  }

  get isOpen(): boolean {
    return this.modal.classList.contains('is-open');
  }

  open(value: unknown, name: string): void {
    this.name = name.trim();
    this.returnFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.renderLabels();
    this.output.textContent = JSON.stringify(value, null, 2) ?? String(value);
    this.output.scrollTop = 0;
    this.output.scrollLeft = 0;
    this.floating.attach();
    this.modal.classList.add('is-open');
    window.requestAnimationFrame(() => this.closeButton.focus());
  }

  close(): void {
    this.modal.classList.remove('is-open');
    this.name = '';
    const focus = this.returnFocus;
    this.returnFocus = null;
    if (focus?.isConnected) focus.focus();
  }

  refreshLanguage(): void {
    if (this.isOpen) this.renderLabels();
  }

  private renderLabels(): void {
    this.title.textContent = this.name
      ? `${t('pmResult.viewerTitle')} · ${this.name}`
      : t('pmResult.viewerTitle');
    this.kicker.textContent = t('pmResult.viewerKicker');
  }

  private require<T extends Element>(selector: string): T {
    const element = document.querySelector<T>(selector);
    if (!element) throw new Error(`Missing element: ${selector}`);
    return element;
  }
}