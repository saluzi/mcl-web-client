/**
 * Floating-window behaviour for the execution-result viewers.
 *
 * The VTK viewer and the JSON result viewer are non-modal tool windows: the
 * editor stays interactive behind them, so they can be dragged by their header
 * and resized from the bottom-right grip. Position and size live in memory for
 * the lifetime of the app (the viewer objects are created once), so closing
 * and reopening a viewer restores where the user left it.
 *
 * The overlay that hosts a floating dialog keeps its full-screen fixed box but
 * is `pointer-events: none` (see `.floating-modal`), so only the dialog itself
 * receives pointer input.
 */

export interface FloatingDialogOptions {
  /** Full-screen host; only used to test whether the window is visible. */
  overlay: HTMLElement;
  dialog: HTMLElement;
  /** Drag handle, normally the dialog header. */
  handle: HTMLElement;
  minWidth?: number;
  minHeight?: number;
}

/** Gap kept between the window and the viewport edge when it is first shown. */
const VIEWPORT_MARGIN = 12;
/** Part of the window that must stay on screen while dragging. */
const KEEP_VISIBLE = 96;
/** Height of the header strip that always stays inside the viewport. */
const KEEP_VISIBLE_TOP = 48;

const clamp = (value: number, min: number, max: number): number =>
  Math.min(Math.max(value, min), Math.max(min, max));

export class FloatingDialog {
  private readonly dialog: HTMLElement;
  private readonly handle: HTMLElement;
  private readonly overlay: HTMLElement;
  private readonly minWidth: number;
  private readonly minHeight: number;
  private position: { left: number; top: number } | null = null;
  private size: { width: number; height: number } | null = null;

  constructor(options: FloatingDialogOptions) {
    this.dialog = options.dialog;
    this.handle = options.handle;
    this.overlay = options.overlay;
    this.minWidth = options.minWidth ?? 360;
    this.minHeight = options.minHeight ?? 240;

    this.handle.classList.add('floating-drag');
    this.handle.addEventListener('pointerdown', this.onHandlePointerDown);

    const grip = document.createElement('button');
    grip.type = 'button';
    grip.className = 'floating-resize';
    grip.dataset.floatingResize = '';
    grip.setAttribute('aria-label', '调整窗口大小');
    grip.setAttribute('data-i18n-aria', 'floating.resize');
    grip.setAttribute('title', '调整窗口大小');
    grip.setAttribute('data-i18n-title', 'floating.resize');
    grip.addEventListener('pointerdown', this.onGripPointerDown);
    this.dialog.append(grip);

    window.addEventListener('resize', this.syncViewport);
  }

  /**
   * Put the window back on screen. Call right before showing it: an unpositioned
   * window is centred on the viewport, a previously moved/resized one is
   * restored and clamped to the current viewport.
   */
  attach(): void {
    if (this.size) this.applySize(this.size.width, this.size.height);
    if (this.position) {
      this.setPosition(this.position.left, this.position.top);
      return;
    }
    this.center();
  }

  /**
   * Shift a restored window so its whole box stays inside the viewport.
   *
   * `setPosition` deliberately allows most of a dragged window to leave the
   * screen, but a window whose CSS size grew between openings (the PM settings
   * dialog switches between 920 / 1180 / 1420 px layouts) would otherwise keep
   * its old left offset and push its bottom-right controls out of reach.
   */
  ensureFullyVisible(): void {
    if (!this.position) return;
    const width = this.dialog.offsetWidth;
    const height = this.dialog.offsetHeight;
    const left = clamp(
      this.position.left,
      VIEWPORT_MARGIN,
      Math.max(VIEWPORT_MARGIN, window.innerWidth - width - VIEWPORT_MARGIN),
    );
    const top = clamp(
      this.position.top,
      0,
      Math.max(0, window.innerHeight - height - VIEWPORT_MARGIN),
    );
    // setPosition() re-clamps with the looser drag bounds; the values are
    // already inside them, but clearing first keeps its stored position exact.
    this.position = null;
    this.setPosition(left, top);
  }

  /** Keep the window inside the viewport after a browser resize. */
  syncViewport = (): void => {
    if (!this.overlay.classList.contains('is-open')) return;
    if (this.size) this.applySize(this.size.width, this.size.height);
    if (this.position) {
      this.setPosition(this.position.left, this.position.top);
    }
  };

  private center(): void {
    this.setPosition(
      (window.innerWidth - this.dialog.offsetWidth) / 2,
      (window.innerHeight - this.dialog.offsetHeight) / 2,
    );
  }

  private setPosition(left: number, top: number): void {
    const width = this.dialog.offsetWidth;
    const height = this.dialog.offsetHeight;
    const clampedLeft = clamp(
      left,
      KEEP_VISIBLE - width,
      window.innerWidth - KEEP_VISIBLE,
    );
    const clampedTop = clamp(
      top,
      0,
      window.innerHeight - Math.min(KEEP_VISIBLE_TOP, height),
    );
    this.position = { left: clampedLeft, top: clampedTop };
    this.dialog.style.left = `${Math.round(clampedLeft)}px`;
    this.dialog.style.top = `${Math.round(clampedTop)}px`;
  }

  private applySize(width: number, height: number): void {
    const left = this.position?.left ?? 0;
    const top = this.position?.top ?? 0;
    const clampedWidth = clamp(
      width,
      this.minWidth,
      window.innerWidth - Math.max(left, 0) - VIEWPORT_MARGIN,
    );
    const clampedHeight = clamp(
      height,
      this.minHeight,
      window.innerHeight - Math.max(top, 0) - VIEWPORT_MARGIN,
    );
    this.size = { width: clampedWidth, height: clampedHeight };
    this.dialog.style.width = `${Math.round(clampedWidth)}px`;
    this.dialog.style.height = `${Math.round(clampedHeight)}px`;
  }

  private drag(
    event: PointerEvent,
    target: HTMLElement,
    onMove: (pathX: number, pathY: number, rect: DOMRect) => void,
  ): void {
    event.preventDefault();
    const rect = this.dialog.getBoundingClientRect();
    const startX = event.clientX;
    const startY = event.clientY;
    this.dialog.classList.add('is-dragging');
    target.setPointerCapture(event.pointerId);

    const handleMove = (moveEvent: PointerEvent): void => {
      onMove(moveEvent.clientX - startX, moveEvent.clientY - startY, rect);
    };
    const finish = (): void => {
      this.dialog.classList.remove('is-dragging');
      target.removeEventListener('pointermove', handleMove);
      target.removeEventListener('pointerup', finish);
      target.removeEventListener('pointercancel', finish);
      if (target.hasPointerCapture(event.pointerId)) {
        target.releasePointerCapture(event.pointerId);
      }
    };

    target.addEventListener('pointermove', handleMove);
    target.addEventListener('pointerup', finish);
    target.addEventListener('pointercancel', finish);
  }

  private onHandlePointerDown = (event: PointerEvent): void => {
    if (event.button !== 0) return;
    const target = event.target as HTMLElement | null;
    // The header also hosts buttons (close, counters); those stay clickable.
    if (target?.closest('button, input, select, textarea, a, [role="button"]')) {
      return;
    }
    this.drag(event, this.handle, (dx, dy, rect) => {
      this.setPosition(rect.left + dx, rect.top + dy);
    });
  };

  private onGripPointerDown = (event: PointerEvent): void => {
    if (event.button !== 0) return;
    const grip = event.currentTarget as HTMLElement;
    this.drag(event, grip, (dx, dy, rect) => {
      this.applySize(rect.width + dx, rect.height + dy);
    });
  };
}