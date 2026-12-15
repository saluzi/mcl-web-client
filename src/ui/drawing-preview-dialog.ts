/**
 * Non-editable preview of the SVG drawing produced by SMLib. The SVG is
 * rendered through a Blob URL so its internal styles cannot affect the app.
 */
export class DrawingPreviewDialog {
  private readonly modal = this.require<HTMLElement>('#drawing-preview-modal');
  private readonly title = this.require<HTMLElement>('#drawing-preview-title');
  private readonly canvas = this.require<HTMLElement>('#drawing-preview-canvas');
  private readonly image = this.require<HTMLImageElement>('#drawing-preview-image');
  private readonly empty = this.require<HTMLElement>('#drawing-preview-empty');
  private readonly zoomLabel = this.require<HTMLElement>('#drawing-preview-zoom');
  private readonly zoomInButton =
    this.require<HTMLButtonElement>('#drawing-preview-zoom-in');
  private readonly zoomOutButton =
    this.require<HTMLButtonElement>('#drawing-preview-zoom-out');
  private readonly fitButton = this.require<HTMLButtonElement>('#drawing-preview-fit');
  private readonly resetButton =
    this.require<HTMLButtonElement>('#drawing-preview-reset');
  private readonly closeButton =
    this.require<HTMLButtonElement>('#drawing-preview-close');

  private objectUrl: string | null = null;
  private scale = 1;
  private offsetX = 0;
  private offsetY = 0;
  private naturalWidth = 1;
  private naturalHeight = 1;
  private pan: {
    pointerId: number;
    startX: number;
    startY: number;
    offsetX: number;
    offsetY: number;
  } | null = null;

  constructor() {
    this.closeButton.addEventListener('click', () => this.close());
    this.zoomInButton.addEventListener('click', () => this.zoomBy(1.25));
    this.zoomOutButton.addEventListener('click', () => this.zoomBy(0.8));
    this.fitButton.addEventListener('click', () => this.fit());
    this.resetButton.addEventListener('click', () => this.resetZoom());
    this.canvas.addEventListener('wheel', this.onWheel, { passive: false });
    this.canvas.addEventListener('pointerdown', this.onPointerDown);
    this.canvas.addEventListener('pointermove', this.onPointerMove);
    this.canvas.addEventListener('pointerup', this.onPointerUp);
    this.canvas.addEventListener('pointercancel', this.onPointerUp);
    this.canvas.addEventListener('dblclick', () => this.fit());
    this.modal.addEventListener('pointerdown', (event) => {
      if (event.target === this.modal) this.close();
    });
    document.addEventListener('keydown', this.onKeyDown, true);
  }

  get isOpen(): boolean {
    return this.modal.classList.contains('is-open');
  }

  /** Current zoom in percent (1:1 = 100%). */
  getZoom(): number {
    return this.scale * 100;
  }

  open(svg: string, title: string): void {
    this.release();
    this.title.textContent = title;
    const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
    this.objectUrl = URL.createObjectURL(blob);
    this.scale = 1;
    this.offsetX = 0;
    this.offsetY = 0;
    this.naturalWidth = 1;
    this.naturalHeight = 1;
    this.image.onload = () => {
      this.naturalWidth = this.image.naturalWidth || this.image.width || 1000;
      this.naturalHeight = this.image.naturalHeight || this.image.height || 1000;
      this.fit();
    };
    this.image.onerror = () => {
      this.empty.hidden = false;
      this.empty.textContent = 'SVG preview failed to load';
    };
    this.image.draggable = false;
    this.image.src = this.objectUrl;
    this.image.hidden = false;
    this.empty.hidden = true;
    this.applyTransform();
    this.modal.classList.add('is-open');
    window.requestAnimationFrame(() => {
      this.fit();
      this.closeButton.focus();
    });
  }

  close(): void {
    if (!this.isOpen) return;
    this.modal.classList.remove('is-open');
    this.pan = null;
    this.image.onload = null;
    this.image.onerror = null;
    this.release();
    this.image.removeAttribute('src');
    this.image.hidden = true;
    this.empty.hidden = false;
    this.canvas.style.cursor = '';
  }

  /** Fit the drawing into the visible preview area. */
  fit(): void {
    if (!this.isOpen) return;
    const width = this.canvas.clientWidth;
    const height = this.canvas.clientHeight;
    if (width <= 0 || height <= 0) return;
    const scale = Math.min(
      width / Math.max(this.naturalWidth, 1),
      height / Math.max(this.naturalHeight, 1),
    ) * 0.92;
    this.scale = this.clampScale(scale);
    this.offsetX = (width - this.naturalWidth * this.scale) / 2;
    this.offsetY = (height - this.naturalHeight * this.scale) / 2;
    this.applyTransform();
  }

  private resetZoom(): void {
    const width = this.canvas.clientWidth;
    const height = this.canvas.clientHeight;
    this.scale = 1;
    this.offsetX = (width - this.naturalWidth) / 2;
    this.offsetY = (height - this.naturalHeight) / 2;
    this.applyTransform();
  }

  private zoomBy(factor: number, anchor?: { x: number; y: number }): void {
    const next = this.clampScale(this.scale * factor);
    const width = this.canvas.clientWidth;
    const height = this.canvas.clientHeight;
    const px = anchor?.x ?? width / 2;
    const py = anchor?.y ?? height / 2;
    const ratio = next / this.scale;
    this.offsetX = px - (px - this.offsetX) * ratio;
    this.offsetY = py - (py - this.offsetY) * ratio;
    this.scale = next;
    this.applyTransform();
  }

  private clampScale(value: number): number {
    const fitMinimum = Math.min(
      this.canvas.clientWidth / Math.max(this.naturalWidth, 1),
      this.canvas.clientHeight / Math.max(this.naturalHeight, 1),
    ) * 0.05;
    return Math.min(50, Math.max(Math.min(0.02, fitMinimum), value));
  }

  private applyTransform(): void {
    this.image.style.transform = `translate(${this.offsetX}px, ${this.offsetY}px) scale(${this.scale})`;
    this.zoomLabel.textContent = `${Math.round(this.scale * 100)}%`;
  }

  private onWheel = (event: WheelEvent): void => {
    if (!this.isOpen) return;
    event.preventDefault();
    const rect = this.canvas.getBoundingClientRect();
    const factor = Math.exp(-event.deltaY * 0.0015);
    this.zoomBy(factor, {
      x: event.clientX - rect.left,
      y: event.clientY - rect.top,
    });
  };

  private onPointerDown = (event: PointerEvent): void => {
    if (!this.isOpen || event.button !== 0) return;
    this.pan = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      offsetX: this.offsetX,
      offsetY: this.offsetY,
    };
    this.canvas.setPointerCapture(event.pointerId);
    this.canvas.style.cursor = 'grabbing';
    event.preventDefault();
  };

  private onPointerMove = (event: PointerEvent): void => {
    if (!this.pan || this.pan.pointerId !== event.pointerId) return;
    this.offsetX = this.pan.offsetX + event.clientX - this.pan.startX;
    this.offsetY = this.pan.offsetY + event.clientY - this.pan.startY;
    this.applyTransform();
  };

  private onPointerUp = (event: PointerEvent): void => {
    if (!this.pan || this.pan.pointerId !== event.pointerId) return;
    this.pan = null;
    this.canvas.style.cursor = 'grab';
    try {
      this.canvas.releasePointerCapture(event.pointerId);
    } catch {
      // Pointer capture may already be gone.
    }
  };

  private release(): void {
    if (!this.objectUrl) return;
    URL.revokeObjectURL(this.objectUrl);
    this.objectUrl = null;
  }

  private onKeyDown = (event: KeyboardEvent): void => {
    if (!this.isOpen) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      this.close();
      return;
    }
    if (event.key === '+' || event.key === '=') {
      event.preventDefault();
      this.zoomBy(1.25);
    } else if (event.key === '-') {
      event.preventDefault();
      this.zoomBy(0.8);
    } else if (event.key === '0') {
      event.preventDefault();
      this.fit();
    }
  };

  private require<T extends Element>(selector: string): T {
    const element = document.querySelector<T>(selector);
    if (!element) throw new Error(`Missing element: ${selector}`);
    return element;
  }
}