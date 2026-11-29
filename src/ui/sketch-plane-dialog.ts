/**
 * Non-modal sketch plane chooser.
 *
 * The window stays open while the user works in the model: selecting a planar
 * face in the viewport or in the pick tree updates the chosen plane and the
 * summary shown here. Confirming resolves with the plane (standard or picked
 * face) and the caller enters sketch mode.
 */
import { createStandardPlane, type SketchPlane } from '../cad/sketch';
import { FloatingDialog } from './floating-dialog';
import { t } from './i18n';

export type SketchPlaneChoiceType = 'XY' | 'YZ' | 'XZ' | 'face';

export interface SketchPlaneChoice {
  plane: SketchPlane;
  source: SketchPlaneChoiceType;
  /** Human-readable source, e.g. "body-3 · face #2". */
  detail: string | null;
}

const STANDARD: SketchPlaneChoiceType[] = ['XY', 'YZ', 'XZ'];

const formatVec = (value: readonly number[]): string =>
  value.map((item) => Math.round(item * 1000) / 1000).join(', ');

export class SketchPlaneDialog {
  private readonly modal = this.require<HTMLElement>('#sketch-plane-modal');
  private readonly dialog = this.require<HTMLElement>('#sketch-plane-dialog');
  private readonly optionsHost = this.require<HTMLElement>('#sketch-plane-options');
  private readonly details = this.require<HTMLElement>('#sketch-plane-details');
  private readonly sourceHost = this.require<HTMLElement>('#sketch-plane-source');
  private readonly confirmButton =
    this.require<HTMLButtonElement>('#sketch-plane-confirm');
  private readonly closeButton = this.require<HTMLButtonElement>('#sketch-plane-close');
  private readonly cancelButton =
    this.require<HTMLButtonElement>('#sketch-plane-cancel');
  private readonly floating: FloatingDialog;

  private plane: SketchPlane | null = null;
  private facePlane: SketchPlane | null = null;
  private faceDetail: string | null = null;
  private source: SketchPlaneChoiceType = 'XY';
  private detail: string | null = null;
  private errorText: string | null = null;
  private resolveOpen: ((choice: SketchPlaneChoice | null) => void) | null = null;

  constructor() {
    this.floating = new FloatingDialog({
      overlay: this.modal,
      dialog: this.dialog,
      handle: this.require<HTMLElement>('#sketch-plane-head'),
      minWidth: 320,
      minHeight: 220,
    });
    this.optionsHost.addEventListener('click', this.onOptionClick);
    this.optionsHost.addEventListener('keydown', this.onOptionsKeyDown);
    this.confirmButton.addEventListener('click', () => this.submit());
    this.cancelButton.addEventListener('click', () => this.dismiss());
    this.closeButton.addEventListener('click', () => this.dismiss());
    document.addEventListener('keydown', this.onKeyDown);
    this.renderSelection();
  }

  get isOpen(): boolean {
    return this.modal.classList.contains('is-open');
  }

  getChoice(): SketchPlaneChoiceType | null {
    return this.source;
  }

  getPlane(): SketchPlane | null {
    return this.plane ? JSON.parse(JSON.stringify(this.plane)) as SketchPlane : null;
  }

  getDetail(): string | null {
    return this.detail;
  }

  getDetailsText(): string {
    return this.details.textContent ?? '';
  }

  /** Resolves with the chosen plane, or `null` when dismissed. */
  open(initial: SketchPlaneChoiceType = 'XY'): Promise<SketchPlaneChoice | null> {
    if (this.isOpen) this.finish(null);
    this.errorText = null;
    this.detail = null;
    this.facePlane = null;
    this.faceDetail = null;
    if (STANDARD.includes(initial)) {
      this.setStandard(initial);
    } else {
      this.plane = null;
      this.source = 'face';
    }
    this.renderSelection();
    this.modal.classList.add('is-open');
    this.floating.attach();
    window.requestAnimationFrame(() => {
      const selected =
        this.optionsHost.querySelector<HTMLElement>('.sketch-plane-card.is-active') ??
        this.optionsHost.querySelector<HTMLElement>('.sketch-plane-card');
      selected?.focus();
    });
    return new Promise((resolve) => {
      this.resolveOpen = resolve;
    });
  }

  /** Update the choice from a planar model face selected in the viewport/tree. */
  setFacePlane(plane: SketchPlane, detail: string): void {
    this.plane = plane;
    this.facePlane = plane;
    this.faceDetail = detail;
    this.source = 'face';
    this.detail = detail;
    this.errorText = null;
    this.renderSelection();
  }

  /** Report a rejected face without discarding the previous valid plane. */
  setFaceError(message: string): void {
    this.errorText = message;
    this.renderSelection();
  }

  close(): void {
    this.modal.classList.remove('is-open');
  }

  refreshLanguage(): void {
    if (!this.isOpen) return;
    this.renderSelection();
  }

  private setStandard(type: SketchPlaneChoiceType): void {
    this.plane = createStandardPlane(type as Exclude<SketchPlaneChoiceType, 'face'>);
    this.source = type;
    this.detail = null;
    this.errorText = null;
  }

  private dismiss(): void {
    if (!this.isOpen) return;
    this.finish(null);
  }

  private submit(): void {
    if (!this.isOpen) return;
    const plane = this.plane;
    this.finish(
      plane
        ? {
            plane,
            source: this.source,
            detail: this.detail,
          }
        : null,
    );
  }

  private finish(result: SketchPlaneChoice | null): void {
    this.close();
    const resolve = this.resolveOpen;
    this.resolveOpen = null;
    resolve?.(result);
  }

  private onOptionClick = (event: MouseEvent): void => {
    const card = (event.target as HTMLElement).closest<HTMLElement>('[data-plane]');
    const value = card?.dataset.plane as SketchPlaneChoiceType | undefined;
    if (!value) return;
    if (value === 'face') {
      // Keep the last picked face if there is one; otherwise confirm stays
      // disabled until the user clicks a planar face in the viewport or tree.
      this.source = 'face';
      this.plane = this.facePlane;
      this.detail = this.faceDetail;
      this.errorText = null;
      this.renderSelection();
      return;
    }
    if (this.source === value && event.detail >= 2) {
      this.setStandard(value);
      this.submit();
      return;
    }
    this.setStandard(value);
    this.renderSelection();
  };

  private onOptionsKeyDown = (event: KeyboardEvent): void => {
    const cards = [
      ...this.optionsHost.querySelectorAll<HTMLElement>('[data-plane]'),
    ];
    if (cards.length === 0) return;
    const index = cards.findIndex((card) => card.dataset.plane === this.source);
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      event.preventDefault();
      const next = cards[(index + 1 + cards.length) % cards.length];
      const value = next.dataset.plane as SketchPlaneChoiceType;
      if (value === 'face') this.source = 'face';
      else this.setStandard(value);
      this.renderSelection();
      next.focus();
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      event.preventDefault();
      const next = cards[(index - 1 + cards.length) % cards.length];
      const value = next.dataset.plane as SketchPlaneChoiceType;
      if (value === 'face') this.source = 'face';
      else this.setStandard(value);
      this.renderSelection();
      next.focus();
    }
  };

  private onKeyDown = (event: KeyboardEvent): void => {
    if (!this.isOpen) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      this.dismiss();
    }
  };

  private renderSelection(): void {
    for (const card of this.optionsHost.querySelectorAll<HTMLElement>('[data-plane]')) {
      const active = card.dataset.plane === this.source;
      card.classList.toggle('is-active', active);
      card.setAttribute('aria-checked', String(active));
      card.tabIndex = active ? 0 : -1;
    }
    this.confirmButton.disabled = !this.plane;
    this.confirmButton.textContent = t('sketchPlane.confirm');
    const plane = this.plane;
    if (plane) {
      this.sourceHost.textContent =
        this.source === 'face'
          ? t('sketchPlane.sourceFace')
          : t('sketchPlane.sourceStandard');
      this.details.innerHTML = `
        <span class="sketch-plane-detail-row"><span>${t('sketchPlane.origin')}</span><code>${formatVec(plane.origin)}</code></span>
        <span class="sketch-plane-detail-row"><span>${t('sketchPlane.normal')}</span><code>${formatVec(plane.normal)}</code></span>
        <span class="sketch-plane-detail-row"><span>${t('sketchPlane.axes')}</span><code>${formatVec(plane.xAxis)} · ${formatVec(plane.yAxis)}</code></span>
        ${
          this.detail
            ? `<span class="sketch-plane-detail-row sketch-plane-detail-face"><span>${t('sketchPlane.faceLabel')}</span><code>${escapeHtml(this.detail)}</code></span>`
            : ''
        }
        ${
          this.errorText
            ? `<span class="sketch-plane-error">${escapeHtml(this.errorText)}</span>`
            : ''
        }
      `;
      this.details.classList.remove('is-empty');
    } else {
      this.sourceHost.textContent = t('sketchPlane.noneSource');
      this.details.textContent = this.errorText ?? t('sketchPlane.none');
      this.details.classList.add('is-empty');
    }
    this.details.classList.toggle('is-error', Boolean(this.errorText));
    if (this.errorText) {
      this.sourceHost.textContent = t('sketchPlane.invalidSource');
    }
  }

  private require<T extends Element>(selector: string): T {
    const element = document.querySelector<T>(selector);
    if (!element) throw new Error(`Missing element: ${selector}`);
    return element;
  }
}

const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');