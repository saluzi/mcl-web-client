/**
 * Small fixed-position context menu used by the parametric feature tree.
 *
 * Items are plain data so callers can rebuild a menu on every open. The menu
 * handles viewport clamping, outside-click/Escape dismissal and roving focus;
 * actions run after the menu closes.
 */
import { icon } from './icons';

export interface ContextMenuItem {
  id: string;
  label: string;
  icon?: string;
  badge?: string;
  disabled?: boolean;
  separatorBefore?: boolean;
  /** Render destructive actions in the danger colour. */
  danger?: boolean;
  action: () => void;
}

export interface ContextMenuOpenOptions {
  /** Element that receives focus when the menu closes. */
  anchor?: HTMLElement | null;
}

export class ContextMenu {
  private readonly element: HTMLElement;
  private readonly buttons: HTMLButtonElement[] = [];
  private openFlag = false;
  private anchor: HTMLElement | null = null;

  constructor() {
    this.element = document.createElement('div');
    this.element.className = 'context-menu';
    this.element.hidden = true;
    this.element.setAttribute('role', 'menu');
    document.body.append(this.element);

    this.element.addEventListener('keydown', this.onKeyDown);
    document.addEventListener('pointerdown', this.onPointerDown, true);
    document.addEventListener('scroll', this.onScroll, true);
    window.addEventListener('blur', this.onWindowBlur);
    window.addEventListener('resize', this.onWindowBlur);
  }

  get isOpen(): boolean {
    return this.openFlag;
  }

  open(x: number, y: number, items: ContextMenuItem[], options: ContextMenuOpenOptions = {}): void {
    this.close(false);
    if (items.length === 0) return;

    this.anchor = options.anchor ?? null;
    this.openFlag = true;
    this.buttons.length = 0;
    this.element.replaceChildren();

    items.forEach((item) => {
      if (item.separatorBefore && this.element.childElementCount > 0) {
        const separator = document.createElement('div');
        separator.className = 'context-menu-separator';
        separator.setAttribute('role', 'separator');
        this.element.append(separator);
      }

      const button = document.createElement('button');
      button.type = 'button';
      button.className = `context-menu-item${item.danger ? ' is-danger' : ''}`;
      button.dataset.contextItem = item.id;
      button.setAttribute('role', 'menuitem');
      button.disabled = Boolean(item.disabled);
      button.tabIndex = -1;

      if (item.icon) {
        const glyph = document.createElement('span');
        glyph.className = 'context-menu-icon icon';
        glyph.innerHTML = icon(item.icon);
        button.append(glyph);
      }

      const label = document.createElement('span');
      label.className = 'context-menu-label';
      label.textContent = item.label;
      button.append(label);

      if (item.badge) {
        const badge = document.createElement('span');
        badge.className = 'context-menu-badge';
        badge.textContent = item.badge;
        button.append(badge);
      }

      button.addEventListener('click', () => {
        if (button.disabled) return;
        this.close(true);
        item.action();
      });
      button.addEventListener('pointermove', () => button.focus());

      this.element.append(button);
      this.buttons.push(button);
    });

    // Render off-screen first so the viewport clamp can use the real size.
    this.element.hidden = false;
    this.element.style.left = '-9999px';
    this.element.style.top = '-9999px';
    const rect = this.element.getBoundingClientRect();
    const margin = 8;
    const left = Math.max(
      margin,
      Math.min(x, window.innerWidth - rect.width - margin),
    );
    const top = Math.max(
      margin,
      Math.min(y, window.innerHeight - rect.height - margin),
    );
    this.element.style.left = `${Math.round(left)}px`;
    this.element.style.top = `${Math.round(top)}px`;

    this.focusButton(this.firstEnabledIndex());
  }

  close(restoreFocus = false): void {
    if (!this.openFlag) return;
    this.openFlag = false;
    this.element.hidden = true;
    this.element.replaceChildren();
    this.buttons.length = 0;
    const anchor = this.anchor;
    this.anchor = null;
    if (restoreFocus && anchor && anchor.isConnected) anchor.focus();
  }

  dispose(): void {
    this.close(false);
    document.removeEventListener('pointerdown', this.onPointerDown, true);
    document.removeEventListener('scroll', this.onScroll, true);
    window.removeEventListener('blur', this.onWindowBlur);
    window.removeEventListener('resize', this.onWindowBlur);
    this.element.remove();
  }

  private onPointerDown = (event: PointerEvent): void => {
    if (!this.openFlag) return;
    if (event.target instanceof Node && this.element.contains(event.target)) return;
    this.close(false);
  };

  private onScroll = (): void => {
    this.close(false);
  };

  private onWindowBlur = (): void => {
    this.close(false);
  };

  private onKeyDown = (event: KeyboardEvent): void => {
    if (!this.openFlag) return;
    const active = document.activeElement;
    const index = this.buttons.findIndex((button) => button === active);

    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      this.close(true);
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      event.stopPropagation();
      this.focusButton(this.nextEnabledIndex(index, 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      event.stopPropagation();
      this.focusButton(this.nextEnabledIndex(index, -1));
    } else if (event.key === 'Home') {
      event.preventDefault();
      event.stopPropagation();
      this.focusButton(this.firstEnabledIndex());
    } else if (event.key === 'End') {
      event.preventDefault();
      event.stopPropagation();
      this.focusButton(this.lastEnabledIndex());
    } else if (event.key === 'Tab') {
      // Keep focus inside the menu while it is open.
      event.preventDefault();
      event.stopPropagation();
      this.focusButton(
        this.nextEnabledIndex(index, event.shiftKey ? -1 : 1),
      );
    }
  };

  private firstEnabledIndex(): number {
    return this.buttons.findIndex((button) => !button.disabled);
  }

  private lastEnabledIndex(): number {
    for (let index = this.buttons.length - 1; index >= 0; index -= 1) {
      if (!this.buttons[index].disabled) return index;
    }
    return -1;
  }

  private nextEnabledIndex(from: number, step: 1 | -1): number {
    if (this.buttons.length === 0) return -1;
    let index = from;
    for (let count = 0; count < this.buttons.length; count += 1) {
      index = (index + step + this.buttons.length) % this.buttons.length;
      if (!this.buttons[index].disabled) return index;
    }
    return -1;
  }

  private focusButton(index: number): void {
    if (index < 0 || index >= this.buttons.length) return;
    for (const button of this.buttons) button.tabIndex = -1;
    const button = this.buttons[index];
    button.tabIndex = 0;
    button.focus();
  }
}