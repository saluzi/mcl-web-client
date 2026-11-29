import { t, type MessageKey } from './i18n';
import { icon } from './icons';

export interface MenuConfig {
  /** Unique menu id, also used for the trigger element id. */
  id: string;
  labelKey: MessageKey;
  tipKey?: MessageKey;
  /** Icon rendered before the label; defaults to the document icon. */
  icon?: string;
}

export interface MenuItemConfig {
  /** Unique item id, exposed as `data-menu-item`. */
  id: string;
  labelKey: MessageKey;
  icon?: string;
  badge?: string;
  disabled?: boolean;
  action: () => void;
}

interface MenuItemRecord extends MenuItemConfig {
  element: HTMLButtonElement;
}

interface MenuRecord {
  config: MenuConfig;
  root: HTMLElement;
  trigger: HTMLButtonElement;
  dropdown: HTMLElement;
}

const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

/**
 * Lightweight menubar living inside the top toolbar. Menus and items are
 * created at runtime so new features can be added without touching the static
 * markup:
 *
 *     app.getMenuBar().addItem('file', { id, labelKey, action });
 *
 * Item labels use `data-i18n`, so switching language updates them through the
 * normal i18n pass.
 */
export class MenuBar {
  private readonly menus = new Map<string, MenuRecord>();
  private readonly items = new Map<string, MenuItemRecord>();
  private openMenuId: string | null = null;

  constructor(private readonly host: HTMLElement) {
    document.addEventListener('pointerdown', this.onDocumentPointerDown, true);
    document.addEventListener('keydown', this.onDocumentKeyDown);
    window.addEventListener('blur', () => this.close());
  }

  addMenu(config: MenuConfig): void {
    if (this.menus.has(config.id)) return;
    const root = document.createElement('div');
    root.className = 'menu';
    root.dataset.menuId = config.id;
    root.innerHTML = `
      <button class="tool-btn menu-trigger" type="button" id="menu-trigger-${config.id}"
        aria-haspopup="menu" aria-expanded="false"
        aria-label="${escapeHtml(t(config.labelKey))}" data-i18n-aria="${config.labelKey}"
        ${config.tipKey ? `data-tip="${escapeHtml(t(config.tipKey))}" data-i18n-tip="${config.tipKey}"` : ''}>
        <span class="icon">${icon(config.icon ?? 'file')}</span>
        <span class="tool-label" data-i18n="${config.labelKey}">${escapeHtml(t(config.labelKey))}</span>
        <span class="icon menu-caret">${icon('chevronDown')}</span>
      </button>
      <div class="menu-dropdown" role="menu" aria-labelledby="menu-trigger-${config.id}" hidden></div>`;
    const trigger = root.querySelector<HTMLButtonElement>('.menu-trigger')!;
    const dropdown = root.querySelector<HTMLElement>('.menu-dropdown')!;
    trigger.addEventListener('click', () => this.toggle(config.id));
    trigger.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowDown') return;
      event.preventDefault();
      this.open(config.id);
      this.focusItem(dropdown, 0);
    });
    dropdown.addEventListener('keydown', (event) => this.onDropdownKeyDown(event, config.id));
    this.host.append(root);
    this.menus.set(config.id, { config, root, trigger, dropdown });
  }

  addItem(menuId: string, config: MenuItemConfig): void {
    const menu = this.menus.get(menuId);
    if (!menu || this.items.has(config.id)) return;
    const element = document.createElement('button');
    element.type = 'button';
    element.className = 'menu-item';
    element.dataset.menuItem = config.id;
    element.setAttribute('role', 'menuitem');
    element.disabled = Boolean(config.disabled);
    const iconMarkup = config.icon
      ? `<span class="menu-item-icon">${icon(config.icon)}</span>`
      : '<span class="menu-item-icon"></span>';
    const badgeMarkup = config.badge
      ? `<span class="menu-item-badge">${escapeHtml(config.badge)}</span>`
      : '';
    element.innerHTML = `${iconMarkup}<span class="menu-item-label" data-i18n="${config.labelKey}">${escapeHtml(t(config.labelKey))}</span>${badgeMarkup}`;
    element.addEventListener('click', () => {
      if (element.disabled) return;
      this.close();
      config.action();
    });
    menu.dropdown.append(element);
    this.items.set(config.id, { ...config, element });
  }

  addSeparator(menuId: string): void {
    const menu = this.menus.get(menuId);
    if (!menu) return;
    const separator = document.createElement('div');
    separator.className = 'menu-separator';
    separator.setAttribute('role', 'separator');
    menu.dropdown.append(separator);
  }

  addSection(menuId: string, labelKey: MessageKey): void {
    const menu = this.menus.get(menuId);
    if (!menu) return;
    const section = document.createElement('div');
    section.className = 'menu-section';
    section.dataset.i18n = labelKey;
    section.textContent = t(labelKey);
    menu.dropdown.append(section);
  }

  setItemEnabled(itemId: string, enabled: boolean): void {
    const item = this.items.get(itemId);
    if (!item) return;
    item.element.disabled = !enabled;
  }

  setItemBadge(itemId: string, badge: string): void {
    const item = this.items.get(itemId);
    if (!item) return;
    let element = item.element.querySelector<HTMLElement>('.menu-item-badge');
    if (!badge) {
      element?.remove();
      return;
    }
    if (!element) {
      element = document.createElement('span');
      element.className = 'menu-item-badge';
      item.element.append(element);
    }
    element.textContent = badge;
  }

  isOpen(menuId?: string): boolean {
    return menuId ? this.openMenuId === menuId : this.openMenuId !== null;
  }

  open(menuId: string): void {
    const menu = this.menus.get(menuId);
    if (!menu) return;
    if (this.openMenuId && this.openMenuId !== menuId) this.close();
    this.openMenuId = menuId;
    menu.root.classList.add('is-open');
    menu.trigger.classList.add('is-active');
    menu.trigger.setAttribute('aria-expanded', 'true');
    menu.dropdown.hidden = false;
  }

  close(): void {
    if (!this.openMenuId) return;
    const menu = this.menus.get(this.openMenuId);
    this.openMenuId = null;
    if (!menu) return;
    menu.root.classList.remove('is-open');
    menu.trigger.classList.remove('is-active');
    menu.trigger.setAttribute('aria-expanded', 'false');
    menu.dropdown.hidden = true;
  }

  toggle(menuId: string): void {
    if (this.openMenuId === menuId) this.close();
    else this.open(menuId);
  }

  private onDocumentPointerDown = (event: PointerEvent): void => {
    if (!this.openMenuId) return;
    const menu = this.menus.get(this.openMenuId);
    if (menu && !menu.root.contains(event.target as Node)) this.close();
  };

  private onDocumentKeyDown = (event: KeyboardEvent): void => {
    if (!this.openMenuId || event.key !== 'Escape') return;
    // Do not let the global shortcut handler also clear the selection.
    event.preventDefault();
    event.stopPropagation();
    const menu = this.menus.get(this.openMenuId);
    this.close();
    menu?.trigger.focus();
  };

  private onDropdownKeyDown(event: KeyboardEvent, menuId: string): void {
    const menu = this.menus.get(menuId);
    if (!menu) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      this.close();
      menu.trigger.focus();
      return;
    }
    if (event.key === 'Tab') {
      this.close();
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const items = this.focusableItems(menu.dropdown);
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    const step = event.key === 'ArrowDown' ? 1 : -1;
    const next = index < 0 ? 0 : (index + step + items.length) % items.length;
    items[next]?.focus();
  }

  private focusItem(dropdown: HTMLElement, index: number): void {
    this.focusableItems(dropdown)[index]?.focus();
  }

  private focusableItems(dropdown: HTMLElement): HTMLButtonElement[] {
    return [...dropdown.querySelectorAll<HTMLButtonElement>('.menu-item:not(:disabled)')];
  }
}