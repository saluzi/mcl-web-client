/**
 * Display-only section-plane list.
 *
 * The window is non-modal so the user can keep adding planes by clicking
 * planar faces in the viewport or the pick tree. Standard XY / XZ / YZ planes
 * are placed through the visible model centre. Confirm resolves with the
 * ordered list; the caller applies it to the viewer (global or one node).
 */
import type { Vec3 } from '../cad/types';
import type { ClipPlaneSpec } from '../viewer/Viewer';
import { FloatingDialog } from './floating-dialog';
import { t } from './i18n';

const STANDARD_PLANES: Array<{ key: 'XY' | 'XZ' | 'YZ'; normal: Vec3 }> = [
  { key: 'XY', normal: [0, 0, 1] },
  { key: 'XZ', normal: [0, 1, 0] },
  { key: 'YZ', normal: [1, 0, 0] },
];

const formatVec = (value: readonly number[]): string =>
  value.map((item) => Math.round(item * 1000) / 1000).join(', ');

export interface ClipFacePlane {
  origin: Vec3;
  normal: Vec3;
  label: string;
}

export class ClipPlaneDialog {
  private readonly modal = this.require<HTMLElement>('#clip-plane-modal');
  private readonly dialog = this.require<HTMLElement>('#clip-plane-dialog');
  private readonly standardHost = this.require<HTMLElement>('#clip-plane-standard');
  private readonly listHost = this.require<HTMLElement>('#clip-plane-list');
  private readonly emptyHost = this.require<HTMLElement>('#clip-plane-empty');
  private readonly errorHost = this.require<HTMLElement>('#clip-plane-error');
  private readonly hintHost = this.require<HTMLElement>('#clip-plane-hint');
  private readonly confirmButton =
    this.require<HTMLButtonElement>('#clip-plane-confirm');
  private readonly cancelButton = this.require<HTMLButtonElement>('#clip-plane-cancel');
  private readonly closeButton = this.require<HTMLButtonElement>('#clip-plane-close');
  private readonly floating: FloatingDialog;

  private planes: ClipPlaneSpec[] = [];
  private center: Vec3 = [0, 0, 0];
  private sequence = 0;
  private errorText: string | null = null;
  private resolveOpen: ((planes: ClipPlaneSpec[] | null) => void) | null = null;

  constructor() {
    this.floating = new FloatingDialog({
      overlay: this.modal,
      dialog: this.dialog,
      handle: this.require<HTMLElement>('#clip-plane-head'),
      minWidth: 360,
      minHeight: 280,
    });
    this.standardHost.addEventListener('click', this.onStandardClick);
    this.listHost.addEventListener('click', this.onListClick);
    this.confirmButton.addEventListener('click', () => this.submit());
    this.cancelButton.addEventListener('click', () => this.dismiss());
    this.closeButton.addEventListener('click', () => this.dismiss());
    document.addEventListener('keydown', this.onKeyDown);
  }

  get isOpen(): boolean {
    return this.modal.classList.contains('is-open');
  }

  getPlanes(): ClipPlaneSpec[] {
    return this.planes.map((plane) => this.clonePlane(plane));
  }

  setError(message: string | null): void {
    this.errorText = message;
    this.renderError();
  }

  /** Resolves with the applied list, or `null` when dismissed. */
  open(initial: readonly ClipPlaneSpec[], center?: Vec3): Promise<ClipPlaneSpec[] | null> {
    if (this.isOpen) this.finish(null);
    this.center = center ? ([...center] as Vec3) : [0, 0, 0];
    this.planes = initial.map((plane) => this.clonePlane(plane));
    this.errorText = null;
    this.render();
    this.modal.classList.add('is-open');
    this.floating.attach();
    window.requestAnimationFrame(() => {
      this.standardHost.querySelector<HTMLElement>('button')?.focus();
    });
    return new Promise((resolve) => {
      this.resolveOpen = resolve;
    });
  }

  /** Append a plane derived from a planar model face. */
  addFacePlane(plane: ClipFacePlane): void {
    if (!this.isOpen) return;
    this.planes.push({
      id: `clip-${Date.now().toString(36)}-${++this.sequence}`,
      label: plane.label,
      origin: [...plane.origin] as Vec3,
      normal: [...plane.normal] as Vec3,
      reversed: false,
    });
    this.errorText = null;
    this.render();
  }

  close(): void {
    this.modal.classList.remove('is-open');
  }

  refreshLanguage(): void {
    if (!this.isOpen) return;
    this.render();
  }

  private clonePlane(plane: ClipPlaneSpec): ClipPlaneSpec {
    return {
      ...plane,
      origin: [...plane.origin] as Vec3,
      normal: [...plane.normal] as Vec3,
    };
  }

  private submit(): void {
    if (!this.isOpen || this.planes.length === 0) return;
    this.finish(this.getPlanes());
  }

  private dismiss(): void {
    if (!this.isOpen) return;
    this.finish(null);
  }

  private finish(result: ClipPlaneSpec[] | null): void {
    this.close();
    const resolve = this.resolveOpen;
    this.resolveOpen = null;
    resolve?.(result);
  }

  private onStandardClick = (event: MouseEvent): void => {
    const button = (event.target as Element).closest<HTMLElement>('[data-clip-plane]');
    const key = button?.dataset.clipPlane as 'XY' | 'XZ' | 'YZ' | undefined;
    const standard = STANDARD_PLANES.find((plane) => plane.key === key);
    if (!standard) return;
    this.planes.push({
      id: `clip-${Date.now().toString(36)}-${++this.sequence}`,
      label: `${standard.key} ${t('clip.planeSuffix')}`.trim(),
      origin: [...this.center] as Vec3,
      normal: [...standard.normal] as Vec3,
      reversed: false,
    });
    this.errorText = null;
    this.render();
  };

  private onListClick = (event: MouseEvent): void => {
    const button = (event.target as Element).closest<HTMLElement>('[data-clip-action]');
    const row = button?.closest<HTMLElement>('[data-clip-id]');
    const id = row?.dataset.clipId;
    if (!button || !id) return;
    const index = this.planes.findIndex((plane) => plane.id === id);
    if (index < 0) return;
    const action = button.dataset.clipAction;
    if (action === 'reverse') {
      this.planes[index] = {
        ...this.planes[index],
        reversed: !this.planes[index].reversed,
      };
    } else if (action === 'remove') {
      this.planes.splice(index, 1);
    } else if (action === 'up' && index > 0) {
      [this.planes[index - 1], this.planes[index]] = [
        this.planes[index],
        this.planes[index - 1],
      ];
    } else if (action === 'down' && index < this.planes.length - 1) {
      [this.planes[index + 1], this.planes[index]] = [
        this.planes[index],
        this.planes[index + 1],
      ];
    } else {
      return;
    }
    this.render();
  };

  private onKeyDown = (event: KeyboardEvent): void => {
    if (!this.isOpen) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      this.dismiss();
    }
  };

  private render(): void {
    this.hintHost.textContent = t('clip.hint');
    this.confirmButton.textContent = t('clip.confirm');
    this.cancelButton.textContent = t('clip.cancel');
    this.confirmButton.disabled = this.planes.length === 0;
    this.emptyHost.hidden = this.planes.length > 0;
    this.listHost.replaceChildren();
    this.planes.forEach((plane, index) => {
      this.listHost.append(this.renderRow(plane, index));
    });
    this.renderError();
  }

  private renderRow(plane: ClipPlaneSpec, index: number): HTMLElement {
    const row = document.createElement('div');
    row.className = 'clip-plane-row';
    row.dataset.clipId = plane.id;

    const order = document.createElement('span');
    order.className = 'clip-plane-order';
    order.textContent = String(index + 1);

    const copy = document.createElement('div');
    copy.className = 'clip-plane-copy';
    const label = document.createElement('span');
    label.className = 'clip-plane-label';
    label.textContent = plane.label;
    const detail = document.createElement('span');
    detail.className = 'clip-plane-detail';
    detail.textContent = t('clip.detail', {
      origin: formatVec(plane.origin),
      normal: formatVec(plane.reversed ? plane.normal.map((v) => -v) : plane.normal),
    });
    copy.append(label, detail);

    const actions = document.createElement('div');
    actions.className = 'clip-plane-actions';
    const action = (
      name: string,
      labelKey: Parameters<typeof t>[0],
      text: string,
      pressed?: boolean,
    ): HTMLButtonElement => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'clip-plane-action';
      button.dataset.clipAction = name;
      button.title = t(labelKey);
      button.setAttribute('aria-label', t(labelKey));
      if (pressed !== undefined) button.setAttribute('aria-pressed', String(pressed));
      button.textContent = text;
      return button;
    };
    actions.append(
      action('reverse', 'clip.reverse', '⇄', plane.reversed),
      action('up', 'clip.moveUp', '↑'),
      action('down', 'clip.moveDown', '↓'),
      action('remove', 'clip.remove', '×'),
    );
    if (index === 0) actions.querySelector<HTMLButtonElement>('[data-clip-action="up"]')!.disabled = true;
    if (index === this.planes.length - 1) {
      actions.querySelector<HTMLButtonElement>('[data-clip-action="down"]')!.disabled = true;
    }

    row.append(order, copy, actions);
    return row;
  }

  private renderError(): void {
    this.errorHost.hidden = !this.errorText;
    this.errorHost.textContent = this.errorText ?? '';
  }

  private require<T extends Element>(selector: string): T {
    const element = document.querySelector<T>(selector);
    if (!element) throw new Error(`Missing element: ${selector}`);
    return element;
  }
}