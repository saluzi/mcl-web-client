/**
 * Drawer-style, resizable side docks (left, right and bottom).
 *
 * Each dock renders one glass card containing one or more side-by-side groups
 * (the bottom dock splits into `main` and `secondary`); each group has its own
 * horizontal tab strip and panel host. Panels inside a group are tab pages, so
 * a dock can grow to any number of panels without stacking them vertically.
 * The manager measures the
 * dock, adds a drag handle on the inner edge and persists user-resized
 * widths/heights under `mcl_web_docks`. An edge button slides the whole card
 * out of view and back (`mcl_web_docks_open`). The active tab per dock is
 * persisted under `mcl_web_dock_tabs`.
 *
 * Two extension paths:
 *
 * 1. Declarative markup — add a `<section class="dock-panel" data-panel-id="…"
 *    data-tab-label="…">` with a `.dock-panel-head` and `.dock-panel-body`
 *    inside the dock's `.dock-stack`; the manager hydrates it.
 * 2. Runtime registration — `app.registerDockPanel({ id, side, titleKey, … })`
 *    (see `DockManager.registerPanel`) builds the shell and returns a handle
 *    whose `body` can host arbitrary content. It is appended as a new tab.
 */
import { applyStaticTranslations, t, type MessageKey } from './i18n';
import { hydrateIcons, icon } from './icons';

export type DockSide = 'left' | 'right' | 'bottom';

export interface DockPanelConfig {
  /** Unique id, also used to look the panel up later. */
  id: string;
  side: DockSide;
  /**
   * Sub-column of a split dock (see `data-dock-group`). Docks without
   * declarative groups expose a single implicit `main` group.
   */
  group?: string;
  /** Fallback title when no i18n key is supplied. */
  title?: string;
  titleKey?: MessageKey;
  /** Short label for the tab; defaults to the panel title. */
  tabLabelKey?: MessageKey;
  kicker?: string;
  /** Kept for API compatibility; only the active tab is visible. */
  grow?: number;
  /** Optional pre-built panel section instead of an auto-generated shell. */
  element?: HTMLElement;
  /** Optional controls appended to the panel header. */
  actions?: HTMLElement;
  /**
   * Insert the new tab before this panel id instead of appending it. The
   * anchor must already be registered in the same dock group; otherwise the
   * panel is appended as usual.
   */
  before?: string;
}

export interface DockResizeEvent {
  side: DockSide;
  size: number;
}

export interface DockPanelHandle {
  readonly id: string;
  readonly side: DockSide;
  /** Sub-column of the dock that owns this panel. */
  readonly group: string;
  readonly element: HTMLElement;
  readonly header: HTMLElement;
  readonly body: HTMLElement;
  readonly actions: HTMLElement;
  /** Tab button that switches this panel into view. */
  readonly tab: HTMLButtonElement;
  setTitle(title: string, titleKey?: MessageKey): void;
  /** Switch this panel's dock to this tab. */
  activate(options?: { focus?: boolean }): void;
  /** Set or clear the small count badge on the tab. */
  setBadge(badge: string): void;
  remove(): void;
}

export interface DockPanelActivateEvent {
  panelId: string;
  side: DockSide;
  group: string;
}

export interface DockActivateOptions {
  /** Move keyboard focus to the selected tab. */
  focus?: boolean;
  /** Persist the active tab (defaults to true). */
  persist?: boolean;
}

/** Screen-space geometry of a detached (floating) dock panel. */
export interface DockFloatGeometry {
  left: number;
  top: number;
  width: number;
  height: number;
}

const STORAGE_KEY = 'mcl_web_docks';
const OPEN_STORAGE_KEY = 'mcl_web_docks_open';
const TAB_STORAGE_KEY = 'mcl_web_dock_tabs';
const SPLIT_STORAGE_KEY = 'mcl_web_dock_split';
const FLOAT_STORAGE_KEY = 'mcl_web_dock_floats';
const SPLIT_DEFAULT = 0.5;
const SPLIT_MIN = 0.15;
const SPLIT_MAX = 0.85;
const SIDES: DockSide[] = ['left', 'right', 'bottom'];
const FLOAT_MIN_WIDTH = 260;
const FLOAT_MIN_HEIGHT = 180;

const SIZE_VARIABLE: Record<DockSide, string> = {
  left: '--dock-left-w',
  right: '--dock-right-w',
  bottom: '--dock-bottom-h',
};

const MIN_SIZE: Record<DockSide, number> = {
  left: 200,
  right: 220,
  bottom: 64,
};

const MAX_SIZE: Record<DockSide, number> = {
  left: 640,
  right: 680,
  bottom: 560,
};

const RESIZE_LABEL: Record<DockSide, MessageKey> = {
  left: 'docks.resizeLeft',
  right: 'docks.resizeRight',
  bottom: 'docks.resizeBottom',
};

const TOGGLE_LABEL: Record<
  DockSide,
  { open: MessageKey; closed: MessageKey }
> = {
  left: { open: 'docks.collapseLeft', closed: 'docks.expandLeft' },
  right: { open: 'docks.collapseRight', closed: 'docks.expandRight' },
  bottom: { open: 'docks.collapseBottom', closed: 'docks.expandBottom' },
};

const LAYOUT_ATTRIBUTE: Record<
  DockSide,
  'dockLeft' | 'dockRight' | 'dockBottom'
> = {
  left: 'dockLeft',
  right: 'dockRight',
  bottom: 'dockBottom',
};

const EDGE: Record<DockSide, 'left' | 'right' | 'top'> = {
  left: 'right',
  right: 'left',
  bottom: 'top',
};

/**
 * A dock can be split into several side-by-side sub-docks (currently the
 * bottom one: activity log on the left, a reserved extension area on the
 * right). Every group owns its own tab strip and panel host.
 */
interface DockGroupRecord {
  id: string;
  /** `.dock-group` element, or the stack itself for a single-group dock. */
  element: HTMLElement;
  tabs: HTMLElement;
  panelsHost: HTMLElement;
  /** Panel id whose tab is selected, or null for an empty group. */
  activeId: string | null;
}

interface DockRecord {
  side: DockSide;
  element: HTMLElement;
  stack: HTMLElement;
  groups: Map<string, DockGroupRecord>;
  /** Group used when a caller does not name one (the first declared group). */
  defaultGroup: string;
  resizer: HTMLElement;
  toggle: HTMLButtonElement;
  /** Horizontal drag bar between the first two groups (bottom dock only). */
  groupResizer: HTMLElement | null;
  /** Element whose `--dock-split` custom property drives the group widths. */
  groupsContainer: HTMLElement | null;
  /** Share of the dock width given to the first group (0–1). */
  split: number;
  /** Size the user asked for; may exceed the viewport after a window resize. */
  desired: number;
  /** Size currently applied. */
  size: number;
  /** Whether a user/stored size overrides the stylesheet default. */
  custom: boolean;
  /** Whether the drawer is currently slid into view. */
  open: boolean;
}

interface DetachedPanelRecord {
  host: HTMLElement;
  body: HTMLElement;
  title: HTMLElement;
  /** Position among the original group's tabs, restored on re-docking. */
  tabIndex: number;
  resizeObserver: ResizeObserver | null;
}

interface PanelRecord {
  id: string;
  side: DockSide;
  group: string;
  element: HTMLElement;
  header: HTMLElement;
  body: HTMLElement;
  actions: HTMLElement;
  title: HTMLElement | null;
  kicker: HTMLElement | null;
  tab: HTMLButtonElement;
  /** Non-null while the panel is a floating tool window. */
  detached: DetachedPanelRecord | null;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

function readStoredSizes(): Partial<Record<DockSide, number>> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    const sizes: Partial<Record<DockSide, number>> = {};
    for (const side of SIDES) {
      const value = (parsed as Record<string, unknown>)[side];
      if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
        sizes[side] = value;
      }
    }
    return sizes;
  } catch {
    return {};
  }
}

function writeStoredSizes(sizes: Partial<Record<DockSide, number>>): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(sizes));
  } catch {
    // Storage may be unavailable in private contexts.
  }
}

function readStoredOpen(): Partial<Record<DockSide, boolean>> {
  try {
    const raw = localStorage.getItem(OPEN_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    const open: Partial<Record<DockSide, boolean>> = {};
    for (const side of SIDES) {
      const value = (parsed as Record<string, unknown>)[side];
      if (typeof value === 'boolean') open[side] = value;
    }
    return open;
  } catch {
    return {};
  }
}

function writeStoredOpen(open: Partial<Record<DockSide, boolean>>): void {
  try {
    localStorage.setItem(OPEN_STORAGE_KEY, JSON.stringify(open));
  } catch {
    // Storage may be unavailable in private contexts.
  }
}

function readStoredSplit(): number {
  try {
    const raw = localStorage.getItem(SPLIT_STORAGE_KEY);
    if (!raw) return SPLIT_DEFAULT;
    const value = Number(raw);
    return Number.isFinite(value) && value > 0 && value < 1
      ? clamp(value, SPLIT_MIN, SPLIT_MAX)
      : SPLIT_DEFAULT;
  } catch {
    return SPLIT_DEFAULT;
  }
}

function writeStoredSplit(split: number): void {
  try {
    localStorage.setItem(SPLIT_STORAGE_KEY, String(split));
  } catch {
    // Storage may be unavailable in private contexts.
  }
}

/** Keys are a dock side for the main group, `side:group` for extra groups. */
function readStoredTabs(): Record<string, string> {
  try {
    const raw = localStorage.getItem(TAB_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    const tabs: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === 'string' && value) tabs[key] = value;
    }
    return tabs;
  } catch {
    return {};
  }
}

function writeStoredTabs(tabs: Record<string, string>): void {
  try {
    localStorage.setItem(TAB_STORAGE_KEY, JSON.stringify(tabs));
  } catch {
    // Storage may be unavailable in private contexts.
  }
}

function numberOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function readStoredFloats(): Record<string, DockFloatGeometry> {
  try {
    const raw = localStorage.getItem(FLOAT_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    const floats: Record<string, DockFloatGeometry> = {};
    for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!value || typeof value !== 'object') continue;
      const record = value as Record<string, unknown>;
      floats[id] = {
        left: numberOr(record.left, 80),
        top: numberOr(record.top, 80),
        width: numberOr(record.width, 420),
        height: numberOr(record.height, 480),
      };
    }
    return floats;
  } catch {
    return {};
  }
}

function writeStoredFloats(floats: Record<string, DockFloatGeometry>): void {
  try {
    localStorage.setItem(FLOAT_STORAGE_KEY, JSON.stringify(floats));
  } catch {
    // Storage may be unavailable in private contexts.
  }
}

export class DockManager {
  private readonly docks = new Map<DockSide, DockRecord>();
  private readonly panels = new Map<string, PanelRecord>();
  private readonly listeners = new Set<(event: DockResizeEvent) => void>();
  private readonly activateListeners = new Set<(event: DockPanelActivateEvent) => void>();
  private readonly stored = readStoredSizes();
  private readonly storedOpen = readStoredOpen();
  private readonly storedTabs = readStoredTabs();
  private readonly storedSplit = readStoredSplit();
  private readonly storedFloats = readStoredFloats();
  private readonly onWindowResize = (): void => this.reclamp();

  constructor() {
    document.querySelectorAll<HTMLElement>('[data-dock-side]').forEach((element) => {
      const side = element.dataset.dockSide;
      if (side !== 'left' && side !== 'right' && side !== 'bottom') return;
      this.adoptDock(element, side);
    });

    document.querySelectorAll<HTMLElement>('[data-panel-id]').forEach((element) => {
      const side = this.sideOfPanel(element);
      if (side) this.adoptPanel(element, side, this.groupOfPanel(element));
    });

    this.restoreActiveTabs();
    this.restoreFloatingPanels();
    this.reclamp();
    window.addEventListener('resize', this.onWindowResize);
  }

  /** Register a new panel tab (or return the existing one with the same id). */
  registerPanel(config: DockPanelConfig): DockPanelHandle {
    const existing = this.panels.get(config.id);
    if (existing) return this.handle(existing);

    const dock = this.docks.get(config.side);
    if (!dock) {
      throw new Error(`Missing dock for side "${config.side}"`);
    }
    const groupId = config.group ?? dock.defaultGroup;
    const group = dock.groups.get(groupId);
    if (!group) {
      throw new Error(`Missing dock group "${groupId}" for side "${config.side}"`);
    }

    const element = config.element ?? this.buildPanel(config);
    element.dataset.panelId = config.id;
    if (config.grow !== undefined) element.dataset.panelGrow = String(config.grow);
    // The tab is created while adopting the panel, so make the label available
    // before the panel enters the dock.
    const labelKey = config.tabLabelKey ?? config.titleKey;
    if (labelKey) element.dataset.tabLabel = labelKey;
    else if (config.title) element.dataset.tabLabelText = config.title;

    const anchor = config.before ? this.panels.get(config.before) : undefined;
    const insertBefore =
      anchor && anchor.group === groupId && anchor.side === config.side
        ? anchor
        : undefined;
    if (insertBefore) group.panelsHost.insertBefore(element, insertBefore.element);
    else group.panelsHost.append(element);
    const record = this.adoptPanel(element, config.side, groupId);
    if (!record) throw new Error(`Could not register panel "${config.id}"`);
    if (insertBefore && insertBefore.tab.parentElement === group.tabs) {
      group.tabs.insertBefore(record.tab, insertBefore.tab);
    }
    this.showEmptyPlaceholder(config.side, groupId, false);

    if (record.title && !record.title.textContent?.trim()) {
      if (config.titleKey) {
        record.title.dataset.i18n = config.titleKey;
        applyStaticTranslations(record.element);
      } else if (config.title) {
        record.title.textContent = config.title;
      }
    }
    if (config.kicker && !record.kicker) {
      const kicker = document.createElement('span');
      kicker.className = 'dock-panel-kicker';
      kicker.textContent = config.kicker;
      record.header.append(kicker);
    }
    if (config.actions) record.actions.append(config.actions);
    this.refreshHead(record);

    if (this.storedTabs[this.tabKey(config.side, groupId)] === record.id) {
      // This panel was the active tab before the page reloaded, but it is
      // registered at runtime and did not exist during `restoreActiveTabs`.
      this.activatePanel(record.id, { persist: false });
    } else if (!group.activeId) {
      this.activatePanel(record.id);
    }
    if (this.storedFloats[record.id]) {
      this.detachPanel(record, this.storedFloats[record.id], false);
    }
    return this.handle(record);
  }

  getPanel(id: string): DockPanelHandle | null {
    const record = this.panels.get(id);
    return record ? this.handle(record) : null;
  }

  /** Panel body element, handy when filling it at runtime. */
  getBody(id: string): HTMLElement | null {
    return this.panels.get(id)?.body ?? null;
  }

  /** Whether a panel currently floats outside its dock. */
  isPanelFloating(id: string): boolean {
    return Boolean(this.panels.get(id)?.detached);
  }

  /** Pop a panel out into a movable/resizable tool window. */
  floatPanel(id: string, geometry?: DockFloatGeometry): boolean {
    const record = this.panels.get(id);
    if (!record || record.detached) return false;
    this.detachPanel(record, geometry);
    return true;
  }

  /** Return a floating panel to its original dock group and tab strip. */
  dockPanel(id: string): boolean {
    const record = this.panels.get(id);
    if (!record?.detached) return false;
    this.restorePanel(record);
    return true;
  }

  /**
   * Id of the visible tab of a dock group, or null when that group is empty.
   * `group` defaults to the dock's first group (`main` for single-group docks).
   */
  getActivePanel(side: DockSide, group?: string): DockPanelHandle | null {
    const dock = this.docks.get(side);
    if (!dock) return null;
    const groupRecord = dock.groups.get(group ?? dock.defaultGroup);
    const id = groupRecord?.activeId;
    const record = id ? this.panels.get(id) : null;
    return record ? this.handle(record) : null;
  }

  /** Switch a dock to the tab owning `panelId`. */
  activatePanel(panelId: string, options: DockActivateOptions = {}): void {
    const record = this.panels.get(panelId);
    if (!record) return;
    if (record.detached) {
      record.detached.host.classList.add('is-focused');
      if (options.focus) record.detached.host.focus();
      this.emitActivate(record);
      return;
    }
    const dock = this.docks.get(record.side);
    const group = dock?.groups.get(record.group);
    if (!dock || !group) return;
    this.applyActive(dock, group, panelId, options.persist !== false);
    if (options.focus) record.tab.focus();
    record.tab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  /**
   * Observe tab changes. Runtime extensions use this to lazily mount heavy
   * panel content (for example the assistant's React tree) only once its tab
   * becomes visible. Returns an unsubscribe function.
   */
  onPanelActivate(listener: (event: DockPanelActivateEvent) => void): () => void {
    this.activateListeners.add(listener);
    return () => this.activateListeners.delete(listener);
  }

  /** Show or clear the number badge on a tab. */
  setPanelBadge(panelId: string, badge: string): void {
    const record = this.panels.get(panelId);
    if (!record) return;
    const element = record.tab.querySelector<HTMLElement>('.dock-tab-badge');
    if (!element) return;
    element.textContent = badge;
    element.hidden = badge === '';
  }

  /** Current applied size of a dock in CSS pixels. */
  getSize(side: DockSide): number {
    return this.docks.get(side)?.size ?? 0;
  }

  /** Resize a dock programmatically; persisted by default. */
  setSize(side: DockSide, size: number, persist = true): void {
    const record = this.docks.get(side);
    if (!record) return;
    record.custom = true;
    record.desired = Math.max(0, size);
    this.applySize(record, persist);
  }

  /** Return a dock to the size defined by the stylesheet. */
  resetSize(side: DockSide): void {
    const record = this.docks.get(side);
    if (!record) return;
    record.custom = false;
    delete this.stored[side];
    writeStoredSizes(this.stored);
    // `applySize` removes the inline variable, so the measurement below sees
    // the current media-query default.
    this.applySize(record, false);
  }

  /**
   * Share of the dock width owned by its first group (bottom dock only).
   * Returns 0.5 for docks without an inner split.
   */
  getGroupSplit(side: DockSide): number {
    return this.docks.get(side)?.split ?? SPLIT_DEFAULT;
  }

  /** Set the first-group share (0–1) of a split dock; persisted by default. */
  setGroupSplit(side: DockSide, fraction: number, persist = true): void {
    const record = this.docks.get(side);
    if (!record) return;
    record.split = clamp(fraction, SPLIT_MIN, SPLIT_MAX);
    this.applySplit(record, persist);
  }

  /** Return the inner split to 50/50. */
  resetGroupSplit(side: DockSide): void {
    this.setGroupSplit(side, SPLIT_DEFAULT);
  }

  /** Whether the drawer is currently slid into view. */
  isOpen(side: DockSide): boolean {
    return this.docks.get(side)?.open ?? false;
  }

  /** Slide a whole drawer in or out; persisted by default. */
  setOpen(side: DockSide, open: boolean, persist = true): void {
    const record = this.docks.get(side);
    if (record) this.applyOpen(record, open, persist);
  }

  /** Toggle a drawer. */
  toggle(side: DockSide): void {
    this.setOpen(side, !this.isOpen(side));
  }

  /** Subscribe to resize changes; returns an unsubscribe function. */
  onResize(listener: (event: DockResizeEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  dispose(): void {
    window.removeEventListener('resize', this.onWindowResize);
    this.listeners.clear();
  }

  // ---------- floating (detached) panels ----------

  /** Drag a tab beyond a small threshold to pop its panel out. */
  private startTabDrag(record: PanelRecord, event: PointerEvent): void {
    if (event.button !== 0 || record.detached) return;
    const pointerId = event.pointerId;
    const startX = event.clientX;
    const startY = event.clientY;
    let finished = false;

    const cleanup = (): void => {
      if (finished) return;
      finished = true;
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerup', onEnd);
      document.removeEventListener('pointercancel', onEnd);
      document.body.classList.remove('is-dock-tab-dragging');
    };
    const onMove = (move: PointerEvent): void => {
      if (move.pointerId !== pointerId) return;
      if (Math.hypot(move.clientX - startX, move.clientY - startY) < 8) return;
      cleanup();
      this.detachPanel(
        record,
        this.defaultFloatGeometry(record.side, move.clientX, move.clientY),
      );
    };
    const onEnd = (end: PointerEvent): void => {
      if (end.pointerId !== pointerId) return;
      cleanup();
    };

    document.addEventListener('pointermove', onMove);
    document.addEventListener('pointerup', onEnd);
    document.addEventListener('pointercancel', onEnd);
  }

  private restoreFloatingPanels(): void {
    for (const [id, geometry] of Object.entries(this.storedFloats)) {
      const record = this.panels.get(id);
      if (record && !record.detached) this.detachPanel(record, geometry, false);
    }
  }

  private defaultFloatGeometry(
    side: DockSide,
    clientX?: number,
    clientY?: number,
  ): DockFloatGeometry {
    const width = Math.min(440, Math.max(FLOAT_MIN_WIDTH, window.innerWidth * 0.32));
    const height = Math.min(520, Math.max(FLOAT_MIN_HEIGHT, window.innerHeight * 0.55));
    if (clientX !== undefined && clientY !== undefined) {
      return this.clampFloatGeometry({
        left: clientX - width / 2,
        // A bottom-dock tab sits near the screen edge; open the window above
        // the pointer so it has room to move.
        top: side === 'bottom' ? clientY - height - 20 : clientY - 24,
        width,
        height,
      });
    }
    const left =
      side === 'right'
        ? window.innerWidth - width - 340
        : side === 'bottom'
          ? (window.innerWidth - width) / 2
          : 320;
    const top = side === 'bottom' ? window.innerHeight * 0.2 : 150;
    return this.clampFloatGeometry({ left, top, width, height });
  }

  private clampFloatGeometry(geometry: DockFloatGeometry): DockFloatGeometry {
    const maxWidth = Math.max(180, window.innerWidth - 16);
    const maxHeight = Math.max(140, window.innerHeight - 16);
    const width = Math.round(clamp(geometry.width, Math.min(FLOAT_MIN_WIDTH, maxWidth), maxWidth));
    const height = Math.round(clamp(geometry.height, Math.min(FLOAT_MIN_HEIGHT, maxHeight), maxHeight));
    return {
      left: Math.round(clamp(geometry.left, 8, Math.max(8, window.innerWidth - width - 8))),
      top: Math.round(clamp(geometry.top, 8, Math.max(8, window.innerHeight - height - 8))),
      width,
      height,
    };
  }

  private applyFloatGeometry(host: HTMLElement, geometry: DockFloatGeometry): void {
    const next = this.clampFloatGeometry(geometry);
    host.style.left = `${next.left}px`;
    host.style.top = `${next.top}px`;
    host.style.width = `${next.width}px`;
    host.style.height = `${next.height}px`;
  }

  private geometryFromHost(host: HTMLElement): DockFloatGeometry {
    const rect = host.getBoundingClientRect();
    return {
      left: Math.round(rect.left),
      top: Math.round(rect.top),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    };
  }

  private persistFloatGeometry(id: string, geometry: DockFloatGeometry): void {
    this.storedFloats[id] = geometry;
    writeStoredFloats(this.storedFloats);
  }

  private startFloatDrag(record: PanelRecord, event: PointerEvent): void {
    const detached = record.detached;
    if (!detached || event.button !== 0) return;
    const target = event.target as Element | null;
    if (target?.closest('[data-dock-float-dock]')) return;
    event.preventDefault();
    const host = detached.host;
    const rect = host.getBoundingClientRect();
    const startX = event.clientX;
    const startY = event.clientY;
    const pointerId = event.pointerId;
    host.classList.add('is-dragging');
    document.body.classList.add('is-dock-float-dragging');

    const onMove = (move: PointerEvent): void => {
      if (move.pointerId !== pointerId) return;
      this.applyFloatGeometry(host, {
        left: rect.left + (move.clientX - startX),
        top: rect.top + (move.clientY - startY),
        width: rect.width,
        height: rect.height,
      });
    };
    const onEnd = (end: PointerEvent): void => {
      if (end.pointerId !== pointerId) return;
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerup', onEnd);
      document.removeEventListener('pointercancel', onEnd);
      host.classList.remove('is-dragging');
      document.body.classList.remove('is-dock-float-dragging');
      this.persistFloatGeometry(record.id, this.geometryFromHost(host));
    };

    document.addEventListener('pointermove', onMove);
    document.addEventListener('pointerup', onEnd);
    document.addEventListener('pointercancel', onEnd);
  }

  private detachPanel(
    record: PanelRecord,
    geometry?: DockFloatGeometry,
    persist = true,
  ): void {
    const dock = this.docks.get(record.side);
    const group = dock?.groups.get(record.group);
    if (!dock || !group || record.detached) return;

    const wasActive = group.activeId === record.id;
    const tabIndex = [...group.tabs.children].indexOf(record.tab);
    const nextGeometry = this.clampFloatGeometry(
      geometry ?? this.defaultFloatGeometry(record.side),
    );

    const host = document.createElement('div');
    host.className = 'dock-float';
    host.id = `dock-float-${record.id}`;
    host.dataset.dockFloat = record.id;
    host.tabIndex = -1;

    const head = document.createElement('div');
    head.className = 'dock-float-head';
    const iconSource = record.tab.querySelector<HTMLElement>('.dock-tab-icon');
    if (iconSource) head.append(iconSource.cloneNode(true));
    const title = document.createElement('span');
    title.className = 'dock-float-title';
    const tabLabel = record.tab.querySelector<HTMLElement>('.dock-tab-label');
    title.textContent = tabLabel?.textContent?.trim() || record.title?.textContent?.trim() || record.id;
    if (tabLabel?.dataset.i18n) title.dataset.i18n = tabLabel.dataset.i18n;
    const dockButton = document.createElement('button');
    dockButton.type = 'button';
    dockButton.className = 'dock-float-dock';
    dockButton.dataset.dockFloatDock = record.id;
    dockButton.dataset.i18n = 'docks.floatRestore';
    dockButton.dataset.i18nTitle = 'docks.floatRestore';
    dockButton.textContent = t('docks.floatRestore');
    head.append(title, dockButton);
    head.addEventListener('pointerdown', (event) => this.startFloatDrag(record, event));

    const body = document.createElement('div');
    body.className = 'dock-float-body';
    host.append(head, body);
    document.body.append(host);
    this.applyFloatGeometry(host, nextGeometry);

    record.detached = {
      host,
      body,
      title,
      tabIndex: tabIndex >= 0 ? tabIndex : group.tabs.childElementCount,
      resizeObserver: null,
    };
    record.tab.remove();
    record.element.hidden = false;
    record.element.classList.add('is-dock-floating');
    record.element.setAttribute('aria-label', title.textContent ?? record.id);
    body.append(record.element);

    dockButton.addEventListener('click', () => this.dockPanel(record.id));

    const observer = new ResizeObserver(() => {
      if (!record.detached) return;
      this.persistFloatGeometry(record.id, this.geometryFromHost(host));
    });
    observer.observe(host);
    record.detached.resizeObserver = observer;

    if (wasActive) {
      group.activeId = null;
      const remaining = this.panelIds(record.side, group.id);
      if (remaining.length > 0) {
        const next = remaining[Math.min(tabIndex, remaining.length - 1)] ?? remaining[0];
        this.applyActive(dock, group, next, true);
      } else {
        delete this.storedTabs[this.tabKey(record.side, group.id)];
        writeStoredTabs(this.storedTabs);
      }
    }
    this.showEmptyPlaceholder(
      record.side,
      record.group,
      this.panelIds(record.side, record.group).length === 0,
    );
    if (persist) this.persistFloatGeometry(record.id, nextGeometry);
    this.emitActivate(record);
  }

  private restorePanel(record: PanelRecord): void {
    const detached = record.detached;
    const dock = this.docks.get(record.side);
    const group = dock?.groups.get(record.group);
    if (!detached || !dock || !group) return;

    detached.resizeObserver?.disconnect();
    detached.host.remove();
    record.detached = null;
    record.element.classList.remove('is-dock-floating');
    detached.host.classList.remove('is-focused');
    record.element.removeAttribute('aria-label');
    record.element.hidden = true;
    group.panelsHost.append(record.element);
    const tabs = group.tabs;
    const index = Math.min(detached.tabIndex, tabs.childElementCount);
    tabs.insertBefore(record.tab, tabs.children[index] ?? null);
    this.showEmptyPlaceholder(record.side, record.group, false);
    delete this.storedFloats[record.id];
    writeStoredFloats(this.storedFloats);
    this.activatePanel(record.id);
  }

  private emitActivate(record: PanelRecord): void {
    for (const listener of this.activateListeners) {
      listener({
        panelId: record.id,
        side: record.side,
        group: record.group,
      });
    }
  }

  private adoptDock(element: HTMLElement, side: DockSide): void {
    const stack = this.ensureStack(element, side);
    const groups = this.ensureGroups(stack, side);
    const defaultGroup = groups.keys().next().value;
    if (defaultGroup === undefined) {
      throw new Error(`Dock "${side}" has no panel group`);
    }

    const resizer = document.createElement('div');
    resizer.className = 'dock-resizer';
    resizer.dataset.dockEdge = EDGE[side];
    resizer.setAttribute('role', 'separator');
    resizer.setAttribute('aria-orientation', side === 'bottom' ? 'horizontal' : 'vertical');
    resizer.dataset.i18nAria = RESIZE_LABEL[side];
    resizer.tabIndex = 0;
    element.append(resizer);

    const toggle = this.createToggle(element, stack, side);
    const { groupResizer, groupsContainer } = this.ensureGroupResizer(side, groups);

    const measured = this.measure(side, element);
    const stored = this.stored[side];
    const custom = typeof stored === 'number';
    const record: DockRecord = {
      side,
      element,
      stack,
      groups,
      defaultGroup,
      resizer,
      toggle,
      groupResizer,
      groupsContainer,
      split: this.storedSplit,
      desired: custom ? stored : measured,
      size: measured,
      custom,
      open: this.storedOpen[side] ?? true,
    };
    this.docks.set(side, record);

    resizer.addEventListener('pointerdown', (event) => this.startResize(record, event));
    resizer.addEventListener('dblclick', () => this.resetSize(side));
    resizer.addEventListener('keydown', (event) => this.onResizerKey(record, event));
    if (groupResizer) {
      groupResizer.addEventListener('pointerdown', (event) =>
        this.startSplitResize(record, event),
      );
      groupResizer.addEventListener('dblclick', () =>
        this.setGroupSplit(side, SPLIT_DEFAULT),
      );
      groupResizer.addEventListener('keydown', (event) =>
        this.onSplitKey(record, event),
      );
    }
    toggle.addEventListener('click', () => this.setOpen(side, !record.open));
    applyStaticTranslations(element);
    this.applySplit(record, false);
    this.applySize(record, false);
    this.applyOpen(record, record.open, false);
  }

  /**
   * Add the horizontal drag bar that splits the bottom dock's two groups.
   * Single-group docks and the side drawers have no inner split.
   */
  private ensureGroupResizer(
    side: DockSide,
    groups: Map<string, DockGroupRecord>,
  ): { groupResizer: HTMLElement | null; groupsContainer: HTMLElement | null } {
    if (side !== 'bottom' || groups.size < 2) {
      return { groupResizer: null, groupsContainer: null };
    }
    const first = [...groups.values()][0]?.element;
    const container = first?.parentElement ?? null;
    if (!first || !container) return { groupResizer: null, groupsContainer: null };
    let groupResizer = container.querySelector<HTMLElement>(
      ':scope > .dock-group-resizer',
    );
    if (!groupResizer) {
      groupResizer = document.createElement('div');
      groupResizer.className = 'dock-group-resizer';
      groupResizer.dataset.dockGroupResizer = '';
      groupResizer.setAttribute('role', 'separator');
      groupResizer.setAttribute('aria-orientation', 'vertical');
      groupResizer.dataset.i18nAria = 'docks.splitAria';
      groupResizer.tabIndex = 0;
      first.after(groupResizer);
    }
    return { groupResizer, groupsContainer: container };
  }

  /**
   * The stack is the part that slides. It is a separate element so the edge
   * toggle can stay in place when the drawer is retracted.
   */
  private ensureStack(element: HTMLElement, side: DockSide): HTMLElement {
    let stack = element.querySelector<HTMLElement>(':scope > .dock-stack');
    if (!stack) {
      stack = document.createElement('div');
      stack.className = 'dock-stack';
      for (const child of [...element.children]) {
        if (
          child.classList.contains('dock-panel') ||
          child.classList.contains('dock-empty')
        ) {
          stack.append(child);
        }
      }
      element.prepend(stack);
    }
    stack.id = stack.id || `dock-stack-${side}`;
    return stack;
  }

  /**
   * Docks may declare side-by-side groups with `.dock-group[data-dock-group]`
   * (the bottom dock uses `main` + `secondary`). A dock without groups is a
   * single implicit `main` group hosted directly by the stack.
   */
  private ensureGroups(stack: HTMLElement, side: DockSide): Map<string, DockGroupRecord> {
    const groups = new Map<string, DockGroupRecord>();
    const declared = [
      ...stack.querySelectorAll<HTMLElement>(
        ':scope > .dock-group, :scope > .dock-groups > .dock-group',
      ),
    ];
    const containers: Array<{ id: string; element: HTMLElement }> =
      declared.length > 0
        ? declared.map((element) => ({
            id: element.dataset.dockGroup?.trim() || 'main',
            element,
          }))
        : [{ id: 'main', element: stack }];

    for (const { id, element } of containers) {
      const { tabs, panelsHost } = this.ensureTabbedLayout(element, side, id);
      groups.set(id, { id, element, tabs, panelsHost, activeId: null });
    }
    return groups;
  }

  /**
   * Every group is one tab strip followed by the panel host. Declarative
   * `.dock-panel` / `.dock-empty` children are moved into the host so the
   * markup stays simple.
   */
  private ensureTabbedLayout(
    container: HTMLElement,
    side: DockSide,
    groupId: string,
  ): { tabs: HTMLElement; panelsHost: HTMLElement } {
    let tabs = container.querySelector<HTMLElement>(':scope > .dock-tabs');
    if (!tabs) {
      tabs = document.createElement('div');
      tabs.className = 'dock-tabs';
      tabs.setAttribute('role', 'tablist');
      tabs.dataset.i18nAria = 'docks.tabsAria';
      container.prepend(tabs);
    }
    tabs.dataset.dockTabs = side;
    tabs.dataset.dockGroup = groupId;

    let panelsHost = container.querySelector<HTMLElement>(':scope > .dock-panels');
    if (!panelsHost) {
      panelsHost = document.createElement('div');
      panelsHost.className = 'dock-panels';
      container.append(panelsHost);
    }

    for (const child of [...container.children]) {
      if (child === tabs || child === panelsHost) continue;
      if (
        child.classList.contains('dock-panel') ||
        child.classList.contains('dock-empty')
      ) {
        panelsHost.append(child);
      }
    }
    return { tabs, panelsHost };
  }

  private createToggle(
    element: HTMLElement,
    stack: HTMLElement,
    side: DockSide,
  ): HTMLButtonElement {
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'dock-toggle';
    toggle.dataset.dockToggle = side;
    toggle.setAttribute('aria-controls', stack.id);
    toggle.innerHTML = '<span class="icon" data-icon="chevron"></span>';
    hydrateIcons(toggle);
    element.append(toggle);
    return toggle;
  }

  private applyOpen(record: DockRecord, open: boolean, persist: boolean): void {
    record.open = open;
    record.element.classList.toggle('is-collapsed', !open);
    record.stack.toggleAttribute('inert', !open);
    if (open) record.stack.removeAttribute('aria-hidden');
    else record.stack.setAttribute('aria-hidden', 'true');

    const key = TOGGLE_LABEL[record.side][open ? 'open' : 'closed'];
    record.toggle.dataset.i18nAria = key;
    record.toggle.dataset.i18nTitle = key;
    const label = t(key);
    record.toggle.setAttribute('aria-label', label);
    record.toggle.setAttribute('title', label);
    record.toggle.setAttribute('aria-expanded', String(open));

    // Let the hint bar, gizmo and bottom drawer reclaim the freed space.
    document.documentElement.dataset[LAYOUT_ATTRIBUTE[record.side]] = open
      ? 'open'
      : 'closed';

    if (persist) {
      this.storedOpen[record.side] = open;
      writeStoredOpen(this.storedOpen);
    }
  }

  private measure(side: DockSide, element: HTMLElement): number {
    const rect = element.getBoundingClientRect();
    const value = side === 'bottom' ? rect.height : rect.width;
    if (value > 0) return Math.round(value);
    const fallback = side === 'bottom' ? 132 : side === 'left' ? 278 : 320;
    return fallback;
  }

  private maxSize(side: DockSide): number {
    if (side === 'bottom') {
      // Keep at least ~160 px for the side docks above the bottom sidebar.
      const sideRoom = window.innerHeight - 88 - 18 - 16 - 160;
      return Math.max(
        MIN_SIZE.bottom,
        Math.min(MAX_SIZE.bottom, window.innerHeight * 0.55, sideRoom),
      );
    }
    const other =
      side === 'left'
        ? (this.docks.get('right')?.size ?? 0)
        : (this.docks.get('left')?.size ?? 0);
    // Keep a usable viewport strip between the docks and the view cube.
    const available = window.innerWidth - other - 44 - 200;
    return Math.max(MIN_SIZE[side], Math.min(MAX_SIZE[side], available));
  }

  private applySize(record: DockRecord, persist: boolean): void {
    let size: number;
    if (record.custom) {
      size = Math.round(
        clamp(record.desired, MIN_SIZE[record.side], this.maxSize(record.side)),
      );
      document.documentElement.style.setProperty(
        SIZE_VARIABLE[record.side],
        `${size}px`,
      );
    } else {
      document.documentElement.style.removeProperty(SIZE_VARIABLE[record.side]);
      size = this.measure(record.side, record.element);
    }
    record.size = size;
    record.resizer.setAttribute('aria-valuenow', String(size));
    record.resizer.setAttribute('aria-valuemin', String(MIN_SIZE[record.side]));
    record.resizer.setAttribute('aria-valuemax', String(this.maxSize(record.side)));
    if (persist) {
      this.stored[record.side] = record.desired;
      writeStoredSizes(this.stored);
    }
    for (const listener of this.listeners) {
      listener({ side: record.side, size });
    }
  }

  private applySplit(record: DockRecord, persist: boolean): void {
    if (!record.groupResizer || !record.groupsContainer) return;
    record.split = clamp(record.split, SPLIT_MIN, SPLIT_MAX);
    record.groupsContainer.style.setProperty('--dock-split', String(record.split));
    const percent = Math.round(record.split * 100);
    record.groupResizer.setAttribute('aria-valuenow', String(percent));
    record.groupResizer.setAttribute('aria-valuemin', String(Math.round(SPLIT_MIN * 100)));
    record.groupResizer.setAttribute('aria-valuemax', String(Math.round(SPLIT_MAX * 100)));
    if (persist) writeStoredSplit(record.split);
  }

  private startSplitResize(record: DockRecord, event: PointerEvent): void {
    if (event.button !== 0 || !record.groupsContainer || !record.groupResizer) return;
    event.preventDefault();
    event.stopPropagation();

    const total = Math.max(1, record.groupsContainer.getBoundingClientRect().width);
    const startX = event.clientX;
    const startSplit = record.split;
    const pointerId = event.pointerId;
    record.groupResizer.classList.add('is-active');
    document.body.classList.add('is-dock-resizing');

    const onMove = (move: PointerEvent): void => {
      if (move.pointerId !== pointerId) return;
      record.split = clamp(
        startSplit + (move.clientX - startX) / total,
        SPLIT_MIN,
        SPLIT_MAX,
      );
      this.applySplit(record, false);
    };
    const onEnd = (end: PointerEvent): void => {
      if (end.pointerId !== pointerId) return;
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerup', onEnd);
      document.removeEventListener('pointercancel', onEnd);
      record.groupResizer?.classList.remove('is-active');
      document.body.classList.remove('is-dock-resizing');
      this.applySplit(record, true);
    };

    document.addEventListener('pointermove', onMove);
    document.addEventListener('pointerup', onEnd);
    document.addEventListener('pointercancel', onEnd);
  }

  private onSplitKey(record: DockRecord, event: KeyboardEvent): void {
    if (event.key === 'Home') {
      event.preventDefault();
      record.split = SPLIT_DEFAULT;
      this.applySplit(record, true);
      return;
    }
    const step = event.shiftKey ? 0.1 : 0.02;
    let delta = 0;
    if (event.key === 'ArrowLeft') delta = -step;
    else if (event.key === 'ArrowRight') delta = step;
    if (delta === 0) return;
    event.preventDefault();
    record.split = clamp(record.split + delta, SPLIT_MIN, SPLIT_MAX);
    this.applySplit(record, true);
  }

  private reclamp(): void {
    for (const record of this.docks.values()) {
      this.applySplit(record, false);
      this.applySize(record, false);
    }
    for (const panel of this.panels.values()) {
      if (panel.detached) {
        this.applyFloatGeometry(
          panel.detached.host,
          this.geometryFromHost(panel.detached.host),
        );
      }
    }
  }

  private startResize(record: DockRecord, event: PointerEvent): void {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();

    const startX = event.clientX;
    const startY = event.clientY;
    const startSize = record.size;
    const pointerId = event.pointerId;
    record.custom = true;
    record.desired = startSize;
    record.resizer.classList.add('is-active');
    document.body.classList.add('is-dock-resizing');
    document.body.dataset.dockResizeSide = record.side;

    const onMove = (move: PointerEvent): void => {
      if (move.pointerId !== pointerId) return;
      let next = startSize;
      if (record.side === 'left') next = startSize + (move.clientX - startX);
      else if (record.side === 'right') next = startSize - (move.clientX - startX);
      else next = startSize - (move.clientY - startY);
      record.desired = next;
      this.applySize(record, false);
    };

    const onEnd = (end: PointerEvent): void => {
      if (end.pointerId !== pointerId) return;
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerup', onEnd);
      document.removeEventListener('pointercancel', onEnd);
      record.resizer.classList.remove('is-active');
      document.body.classList.remove('is-dock-resizing');
      delete document.body.dataset.dockResizeSide;
      this.stored[record.side] = record.desired;
      writeStoredSizes(this.stored);
    };

    document.addEventListener('pointermove', onMove);
    document.addEventListener('pointerup', onEnd);
    document.addEventListener('pointercancel', onEnd);
  }

  private onResizerKey(record: DockRecord, event: KeyboardEvent): void {
    const step = event.shiftKey ? 64 : 16;
    let delta = 0;
    if (record.side === 'bottom') {
      if (event.key === 'ArrowUp') delta = step;
      else if (event.key === 'ArrowDown') delta = -step;
    } else if (record.side === 'left') {
      if (event.key === 'ArrowRight') delta = step;
      else if (event.key === 'ArrowLeft') delta = -step;
    } else {
      if (event.key === 'ArrowLeft') delta = step;
      else if (event.key === 'ArrowRight') delta = -step;
    }
    if (event.key === 'Home') {
      event.preventDefault();
      this.resetSize(record.side);
      return;
    }
    if (delta === 0) return;
    event.preventDefault();
    record.desired = record.size + delta;
    this.applySize(record, true);
  }

  private sideOfPanel(element: HTMLElement): DockSide | null {
    const container = element.closest<HTMLElement>('[data-dock-side]');
    const side = container?.dataset.dockSide;
    return side === 'left' || side === 'right' || side === 'bottom' ? side : null;
  }

  private groupOfPanel(element: HTMLElement): string {
    const container = element.closest<HTMLElement>('[data-dock-group]');
    return container?.dataset.dockGroup?.trim() || 'main';
  }

  private adoptPanel(
    element: HTMLElement,
    side: DockSide,
    groupId: string,
  ): PanelRecord | null {
    const id = element.dataset.panelId;
    if (!id || this.panels.has(id)) return this.panels.get(id ?? '') ?? null;

    const dock = this.docks.get(side);
    const group = dock?.groups.get(groupId) ?? dock?.groups.get(dock.defaultGroup);
    if (!group) return null;

    let header = element.querySelector<HTMLElement>(':scope > .dock-panel-head');
    if (!header) {
      header = document.createElement('div');
      header.className = 'dock-panel-head';
      element.prepend(header);
    }
    let title = header.querySelector<HTMLElement>('.dock-panel-title');
    if (!title) {
      title = document.createElement('span');
      title.className = 'dock-panel-title';
      header.prepend(title);
    }
    let actions = header.querySelector<HTMLElement>('.dock-panel-actions');
    if (!actions) {
      actions = document.createElement('div');
      actions.className = 'dock-panel-actions';
      header.append(actions);
    }

    const body = element.querySelector<HTMLElement>(':scope > .dock-panel-body');
    if (!body) return null;
    body.id = body.id || `dock-panel-body-${id}`;

    element.id = element.id || `dock-panel-${side}-${id}`;
    element.setAttribute('role', 'tabpanel');
    element.setAttribute('aria-labelledby', `dock-tab-${side}-${id}`);
    element.hidden = true;

    const record: PanelRecord = {
      id,
      side,
      group: group.id,
      element,
      header,
      body,
      actions,
      title,
      kicker: header.querySelector<HTMLElement>('.dock-panel-kicker'),
      tab: null as unknown as HTMLButtonElement,
      detached: null,
    };
    record.tab = this.createTab(record);

    group.tabs.append(record.tab);

    hydrateIcons(element);
    this.panels.set(id, record);
    this.refreshHead(record);
    this.showEmptyPlaceholder(side, group.id, false);
    return record;
  }

  private createTab(record: PanelRecord): HTMLButtonElement {
    const tab = document.createElement('button');
    tab.type = 'button';
    tab.className = 'dock-tab';
    tab.id = `dock-tab-${record.side}-${record.id}`;
    tab.dataset.dockTab = record.id;
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-controls', record.element.id);
    tab.setAttribute('aria-selected', 'false');
    tab.tabIndex = -1;

    const labelKey = this.tabLabelKey(record);
    const label = labelKey
      ? t(labelKey)
      : record.element.dataset.tabLabelText ||
        record.title?.textContent?.trim() ||
        record.id;
    const iconName = record.element.dataset.tabIcon;
    const iconMarkup = iconName
      ? `<span class="icon dock-tab-icon">${icon(iconName)}</span>`
      : '';
    tab.innerHTML = `${iconMarkup}<span class="dock-tab-label"${
      labelKey ? ` data-i18n="${labelKey}"` : ''
    }>${escapeHtml(label)}</span><span class="dock-tab-badge" hidden></span>`;

    tab.addEventListener('click', () => this.activatePanel(record.id, { focus: true }));
    tab.addEventListener('keydown', (event) => this.onTabKeyDown(event, record));
    tab.addEventListener('pointerdown', (event) => this.startTabDrag(record, event));
    tab.dataset.i18nTitle = 'docks.detachHint';
    tab.title = t('docks.detachHint');
    return tab;
  }

  private tabLabelKey(record: PanelRecord): MessageKey | null {
    const explicit = record.element.dataset.tabLabel as MessageKey | undefined;
    if (explicit) return explicit;
    const titleKey = record.title?.dataset.i18n as MessageKey | undefined;
    return titleKey ?? null;
  }

  /**
   * The tab bar replaces the usual panel title; the header is kept for its
   * contextual kicker/actions and hidden entirely when it has neither.
   */
  private refreshHead(record: PanelRecord): void {
    const hasContent = [...record.header.children].some(
      (child) =>
        !child.classList.contains('dock-panel-title') &&
        !(child as HTMLElement).hidden &&
        Boolean(child.textContent?.trim()),
    );
    record.element.classList.toggle('has-panel-head', hasContent);
  }

  private onTabKeyDown(event: KeyboardEvent, record: PanelRecord): void {
    const tabs = this.tabsFor(record.side, record.group);
    const index = tabs.indexOf(record.tab);
    let next = -1;
    if (event.key === 'ArrowRight') next = (index + 1) % tabs.length;
    else if (event.key === 'ArrowLeft') next = (index - 1 + tabs.length) % tabs.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = tabs.length - 1;
    if (next < 0 || tabs.length === 0) return;
    event.preventDefault();
    const id = tabs[next]?.dataset.dockTab;
    if (id) this.activatePanel(id, { focus: true });
  }

  private tabsFor(side: DockSide, groupId: string): HTMLButtonElement[] {
    const group = this.docks.get(side)?.groups.get(groupId);
    if (!group) return [];
    return [...group.tabs.querySelectorAll<HTMLButtonElement>('.dock-tab')];
  }

  private panelIds(side: DockSide, groupId: string): string[] {
    return [...this.panels.values()]
      .filter(
        (panel) =>
          panel.side === side && panel.group === groupId && !panel.detached,
      )
      .map((panel) => panel.id);
  }

  private tabKey(side: DockSide, groupId: string): string {
    return groupId === 'main' ? side : `${side}:${groupId}`;
  }

  private restoreActiveTabs(): void {
    for (const side of SIDES) {
      const dock = this.docks.get(side);
      if (!dock) continue;
      for (const group of dock.groups.values()) {
        const ids = this.panelIds(side, group.id);
        if (ids.length === 0) {
          group.activeId = null;
          continue;
        }
        const key = this.tabKey(side, group.id);
        const stored = this.storedTabs[key];
        const active = stored && ids.includes(stored) ? stored : ids[0];
        this.applyActive(dock, group, active, false);
        // A runtime panel may be registered after this restore pass; keep its
        // stored id so `registerPanel` can switch back to it.
        if (!stored) this.storedTabs[key] = active;
      }
    }
    writeStoredTabs(this.storedTabs);
  }

  private applyActive(
    dock: DockRecord,
    group: DockGroupRecord,
    panelId: string,
    persist: boolean,
  ): void {
    for (const panel of this.panels.values()) {
      if (panel.side !== dock.side || panel.group !== group.id || panel.detached) {
        continue;
      }
      const active = panel.id === panelId;
      panel.element.hidden = !active;
      panel.tab.classList.toggle('is-active', active);
      panel.tab.setAttribute('aria-selected', String(active));
      panel.tab.tabIndex = active ? 0 : -1;
    }
    group.activeId = panelId;
    if (persist) {
      this.storedTabs[this.tabKey(dock.side, group.id)] = panelId;
      writeStoredTabs(this.storedTabs);
    }
    for (const listener of this.activateListeners) {
      listener({ panelId, side: dock.side, group: group.id });
    }
  }

  private showEmptyPlaceholder(side: DockSide, groupId: string, show: boolean): void {
    const placeholder = this.docks
      .get(side)
      ?.groups.get(groupId)
      ?.panelsHost.querySelector<HTMLElement>('[data-dock-empty]');
    if (placeholder) placeholder.hidden = !show;
  }

  private buildPanel(config: DockPanelConfig): HTMLElement {
    const section = document.createElement('section');
    section.className = 'dock-panel';
    section.dataset.panelId = config.id;
    section.dataset.panelGrow = String(config.grow ?? 1);
    if (config.tabLabelKey) section.dataset.tabLabel = config.tabLabelKey;

    const header = document.createElement('div');
    header.className = 'dock-panel-head';

    const title = document.createElement('span');
    title.className = 'dock-panel-title';
    if (config.titleKey) title.dataset.i18n = config.titleKey;
    else if (config.title) title.textContent = config.title;
    header.append(title);

    if (config.kicker) {
      const kicker = document.createElement('span');
      kicker.className = 'dock-panel-kicker';
      kicker.textContent = config.kicker;
      header.append(kicker);
    }

    const actions = document.createElement('div');
    actions.className = 'dock-panel-actions';
    header.append(actions);

    const body = document.createElement('div');
    body.className = 'dock-panel-body';

    section.append(header, body);
    hydrateIcons(section);
    applyStaticTranslations(section);
    return section;
  }

  private handle(record: PanelRecord): DockPanelHandle {
    return {
      id: record.id,
      side: record.side,
      group: record.group,
      element: record.element,
      header: record.header,
      body: record.body,
      actions: record.actions,
      tab: record.tab,
      setTitle: (title: string, titleKey?: MessageKey) => {
        const label = record.tab.querySelector<HTMLElement>('.dock-tab-label');
        if (titleKey) {
          if (record.title) {
            record.title.dataset.i18n = titleKey;
            applyStaticTranslations(record.element);
          }
          if (label) {
            label.dataset.i18n = titleKey;
            applyStaticTranslations(record.tab);
          }
          if (record.detached) {
            record.detached.title.dataset.i18n = titleKey;
            applyStaticTranslations(record.detached.host);
          }
          return;
        }
        if (record.title) {
          delete record.title.dataset.i18n;
          record.title.textContent = title;
        }
        if (label) {
          delete label.dataset.i18n;
          label.textContent = title;
        }
        if (record.detached) {
          delete record.detached.title.dataset.i18n;
          record.detached.title.textContent = title;
        }
      },
      activate: (options?: { focus?: boolean }) => {
        this.activatePanel(record.id, options);
      },
      setBadge: (badge: string) => this.setPanelBadge(record.id, badge),
      remove: () => this.remove(record),
    };
  }

  private remove(record: PanelRecord): void {
    if (record.detached) {
      record.detached.resizeObserver?.disconnect();
      record.detached.host.remove();
      record.detached = null;
      delete this.storedFloats[record.id];
      writeStoredFloats(this.storedFloats);
    }
    record.tab.remove();
    record.element.remove();
    this.panels.delete(record.id);

    const dock = this.docks.get(record.side);
    const group = dock?.groups.get(record.group);
    if (dock && group && group.activeId === record.id) {
      group.activeId = null;
      const remaining = this.panelIds(record.side, record.group);
      if (remaining.length > 0) this.applyActive(dock, group, remaining[0], true);
      else {
        delete this.storedTabs[this.tabKey(record.side, record.group)];
        writeStoredTabs(this.storedTabs);
      }
    }
    this.showEmptyPlaceholder(
      record.side,
      record.group,
      this.panelIds(record.side, record.group).length === 0,
    );
  }
}