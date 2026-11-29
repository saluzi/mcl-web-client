/**
 * Non-modal PM model picker.
 *
 * The dialog mirrors `/api/v1/pm/definitions`: level 1 is `creator_name`,
 * level 2 groups creators by `creator_group` (loader / creator / operator /
 * writer) and level 3 is the selectable `creator_key`. Only a level-3 row is a
 * valid choice; the upper levels are structural. Confirming returns
 * `{ creator_key, creator_group, creator_home, creator_define }`, the input of
 * `/api/v1/pm/init`.
 *
 * It is a tool window (`.floating-modal`), so the rest of the app stays
 * interactive while it is open. `FloatingDialog` provides dragging/resizing.
 */
import {
  PM_CREATOR_GROUPS,
  type PmCreatorEntry,
  type PmCreatorGroup,
  type PmDefinitionSet,
  type PmModelSelection,
} from '../cad/pm-definitions';
import { FloatingDialog } from './floating-dialog';
import { t, type MessageKey } from './i18n';
import { icon } from './icons';
import { pmIconNameForEntry, renderPmIcon, subscribePmIcons } from './pm-icons';

const PM_MODEL_TREE_MIN = 160;
const PM_MODEL_INFO_MIN = 220;
const PM_MODEL_TREE_DEFAULT = 250;
const PM_MODEL_TREE_STORAGE = 'mcl_web_pm_model_tree_width';

function storedTreeWidth(): number {
  try {
    const value = Number(window.localStorage.getItem(PM_MODEL_TREE_STORAGE));
    if (Number.isFinite(value) && value >= PM_MODEL_TREE_MIN) return value;
  } catch {
    // Storage can be unavailable in private contexts.
  }
  return PM_MODEL_TREE_DEFAULT;
}

export interface PmModelDialogOptions {
  loadDefinitions: () => Promise<PmDefinitionSet>;
  onConfirm: (selection: PmModelSelection) => void;
  /**
   * Show only creators in this group. The file-import flow passes `loader`;
   * the Add PM flow leaves it unset and shows every category.
   */
  groupFilter?: PmCreatorGroup;
}

const GROUP_KEYS: Record<PmCreatorGroup, MessageKey> = {
  loader: 'pmModel.group.loader',
  creator: 'pmModel.group.creator',
  operator: 'pmModel.group.operator',
  writer: 'pmModel.group.writer',
};

const GROUP_ICONS: Record<PmCreatorGroup, string> = {
  loader: 'download',
  creator: 'box',
  operator: 'layers',
  writer: 'upload',
};

const INFORMATION_FIELDS = [
  'py_file',
  'class',
  'icon_name',
  'is_operator',
  'show_in_toolbar',
  'need_assist_shapes',
  'file_load_filter',
  'file_ext_name',
  'support_shp_writer',
  'multi_files',
  'need_editor_to_config',
  'edit_helper_file',
  'default_feature_properties',
  'default_model_properties',
  'label_trans',
];

const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

interface TreeRow {
  id: string;
  level: 1 | 2 | 3;
  depth: number;
  groupIndex: number;
  label: string;
  meta?: string;
  icon: string;
  count?: number;
  expanded?: boolean;
  parentId: string | null;
  group?: PmCreatorGroup;
  creator?: { groupIndex: number; entry: PmCreatorEntry };
  /** Service label shown on creator rows when more than one service is active. */
  serviceLabel?: string;
}

interface SelectedCreator {
  groupIndex: number;
  entry: PmCreatorEntry;
}

export class PmModelDialog {
  private readonly modal = this.require<HTMLElement>('#pm-model-modal');
  private readonly dialog = this.require<HTMLElement>('#pm-model-dialog');
  private readonly floating = new FloatingDialog({
    overlay: this.modal,
    dialog: this.dialog,
    handle: this.require<HTMLElement>('#pm-model-dialog .script-head'),
    minWidth: 620,
    minHeight: 380,
  });
  private readonly treeHost = this.require<HTMLElement>('#pm-model-tree');
  private readonly infoHost = this.require<HTMLElement>('#pm-model-info');
  private readonly selectionLabel = this.require<HTMLElement>('#pm-model-selection');
  private readonly confirmButton = this.require<HTMLButtonElement>('#pm-model-confirm');
  private readonly cancelButton = this.require<HTMLButtonElement>('#pm-model-cancel');
  private readonly closeButton = this.require<HTMLButtonElement>('#pm-model-close');
  private readonly searchInput = this.require<HTMLInputElement>('#pm-model-search');
  private readonly searchClear = this.require<HTMLButtonElement>('#pm-model-search-clear');
  private readonly body = this.require<HTMLElement>('#pm-model-dialog .pm-model-body');
  private readonly treeWrap = this.require<HTMLElement>('#pm-model-dialog .pm-model-tree-wrap');
  private readonly splitter = this.require<HTMLElement>('#pm-model-splitter');

  private options: PmModelDialogOptions | null = null;
  private definitions: PmDefinitionSet | null = null;
  private selected: SelectedCreator | null = null;
  private expanded = new Set<string>();
  private rowById = new Map<string, TreeRow>();
  private focusRowId: string | null = null;
  private loading = false;
  private error: string | null = null;
  private loadToken = 0;
  private returnFocus: HTMLElement | null = null;
  private groupFilter: PmCreatorGroup | null = null;
  private searchQuery = '';
  private treeWidth = storedTreeWidth();
  private splitDrag: {
    pointerId: number;
    startX: number;
    startWidth: number;
  } | null = null;
  private splitObserver: ResizeObserver | null = null;

  constructor() {
    this.confirmButton.addEventListener('click', () => this.confirm());
    this.cancelButton.addEventListener('click', () => this.close());
    this.closeButton.addEventListener('click', () => this.close());
    this.treeHost.addEventListener('click', this.onClick);
    this.treeHost.addEventListener('dblclick', this.onDoubleClick);
    this.treeHost.addEventListener('keydown', this.onKeyDown);
    this.treeHost.addEventListener('focusin', this.onFocusIn);
    this.searchInput.addEventListener('input', this.onSearchInput);
    this.searchInput.addEventListener('keydown', this.onSearchKeyDown);
    this.searchClear.addEventListener('click', () => this.clearSearch(true));
    this.splitter.addEventListener('pointerdown', this.onSplitterPointerDown);
    this.splitter.addEventListener('keydown', this.onSplitterKeyDown);
    this.splitter.addEventListener('dblclick', () => this.setTreeWidth(PM_MODEL_TREE_DEFAULT, true));
    this.splitObserver = new ResizeObserver(() => this.applyTreeWidth(this.treeWidth));
    this.splitObserver.observe(this.body);
    subscribePmIcons(() => {
      if (this.isOpen) this.render();
    });
    document.addEventListener('keydown', (event) => {
      if (!this.isOpen || event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      if (this.searchQuery) {
        this.clearSearch(true);
        return;
      }
      this.close();
    });
  }

  get isOpen(): boolean {
    return this.modal.classList.contains('is-open');
  }

  /** Definitions currently shown, or `null` while loading / after an error. */
  getDefinitions(): PmDefinitionSet | null {
    return this.definitions;
  }

  getSelectedKey(): string | null {
    return this.selected?.entry.key ?? null;
  }

  /** Active creator-group filter, or `null` when every group is shown. */
  getGroupFilter(): PmCreatorGroup | null {
    return this.groupFilter;
  }

  getSearchQuery(): string {
    return this.searchQuery;
  }

  /** Set the search box from code (tests / extensions). */
  setSearchQuery(query: string): void {
    this.applySearchQuery(query);
  }

  /** The `/pm/init` payload for the current selection, or `null`. */
  getSelection(): PmModelSelection | null {
    if (!this.selected || !this.definitions) return null;
    const group = this.definitions.groups[this.selected.groupIndex];
    if (!group) return null;
    return {
      creator_key: this.selected.entry.key,
      creator_group: this.selected.entry.group,
      creator_home: this.selected.entry.home || group.home,
      creator_define: this.selected.entry.define,
      serviceUrl: this.selected.entry.serviceUrl,
      serviceName: this.selected.entry.serviceName,
    };
  }

  open(options: PmModelDialogOptions): void {
    this.options = options;
    this.groupFilter = options.groupFilter ?? null;
    this.returnFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.definitions = null;
    this.selected = null;
    this.expanded.clear();
    this.rowById.clear();
    this.focusRowId = null;
    this.error = null;
    this.loading = true;
    this.searchQuery = '';
    this.searchInput.value = '';
    this.searchClear.hidden = true;
    this.render();
    this.floating.attach();
    this.modal.classList.add('is-open');
    window.requestAnimationFrame(() => {
      this.applyTreeWidth(this.treeWidth);
      this.focusFirstRow();
    });
    void this.load();
  }

  close(): void {
    if (!this.isOpen) return;
    this.modal.classList.remove('is-open');
    this.dialog.classList.remove('is-split-dragging');
    this.splitDrag = null;
    this.loadToken += 1;
    this.options = null;
    const focus = this.returnFocus;
    this.returnFocus = null;
    if (focus?.isConnected) focus.focus();
  }

  private setTreeWidth(width: number, persist = false): void {
    this.applyTreeWidth(width);
    if (persist) {
      try {
        window.localStorage.setItem(
          PM_MODEL_TREE_STORAGE,
          String(Math.round(this.treeWidth)),
        );
      } catch {
        // Storage can be unavailable in private contexts.
      }
    }
  }

  private applyTreeWidth(width: number): void {
    const splitterWidth = this.splitter.offsetWidth || 14;
    const available = this.body.clientWidth;
    if (available <= 0) return;
    const maxWidth = Math.max(
      PM_MODEL_TREE_MIN,
      available - PM_MODEL_INFO_MIN - splitterWidth,
    );
    this.treeWidth = Math.min(Math.max(width, PM_MODEL_TREE_MIN), maxWidth);
    this.body.style.setProperty(
      '--pm-model-tree-width',
      `${Math.round(this.treeWidth)}px`,
    );
    this.splitter.setAttribute('aria-valuemin', String(PM_MODEL_TREE_MIN));
    this.splitter.setAttribute('aria-valuemax', String(Math.round(maxWidth)));
    this.splitter.setAttribute('aria-valuenow', String(Math.round(this.treeWidth)));
  }

  private onSplitterPointerDown = (event: PointerEvent): void => {
    if (event.button !== 0) return;
    event.preventDefault();
    this.splitDrag = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startWidth: this.treeWrap.getBoundingClientRect().width,
    };
    this.dialog.classList.add('is-split-dragging');
    this.splitter.setPointerCapture(event.pointerId);
    this.splitter.addEventListener('pointermove', this.onSplitterPointerMove);
    this.splitter.addEventListener('pointerup', this.onSplitterPointerUp);
    this.splitter.addEventListener('pointercancel', this.onSplitterPointerUp);
  };

  private onSplitterPointerMove = (event: PointerEvent): void => {
    if (!this.splitDrag || event.pointerId !== this.splitDrag.pointerId) return;
    event.preventDefault();
    this.applyTreeWidth(
      this.splitDrag.startWidth + event.clientX - this.splitDrag.startX,
    );
  };

  private onSplitterPointerUp = (event: PointerEvent): void => {
    if (!this.splitDrag || event.pointerId !== this.splitDrag.pointerId) return;
    this.splitDrag = null;
    this.dialog.classList.remove('is-split-dragging');
    this.splitter.removeEventListener('pointermove', this.onSplitterPointerMove);
    this.splitter.removeEventListener('pointerup', this.onSplitterPointerUp);
    this.splitter.removeEventListener('pointercancel', this.onSplitterPointerUp);
    if (this.splitter.hasPointerCapture(event.pointerId)) {
      this.splitter.releasePointerCapture(event.pointerId);
    }
    this.setTreeWidth(this.treeWidth, true);
  };

  private onSplitterKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      this.setTreeWidth(
        this.treeWidth + (event.key === 'ArrowRight' ? 20 : -20),
        true,
      );
      return;
    }
    if (event.key === 'Home') {
      event.preventDefault();
      this.setTreeWidth(PM_MODEL_TREE_DEFAULT, true);
    }
  };

  refreshLanguage(): void {
    if (this.isOpen) this.render();
  }

  /** Reload the aggregate catalogue while the picker is open. */
  refreshDefinitions(): void {
    if (this.isOpen) void this.load();
  }

  /**
   * Select a creator by key (the first match wins), expanding its ancestors.
   * Returns false when the key is not part of the current definitions.
   */
  selectCreator(key: string): boolean {
    if (!this.definitions) return false;
    for (const [groupIndex, group] of this.definitions.groups.entries()) {
      const entry = group.creators.find(
        (candidate) =>
          candidate.key === key &&
          (!this.groupFilter || candidate.group === this.groupFilter),
      );
      if (!entry) continue;
      this.expandAncestors(groupIndex, entry.group);
      this.selected = { groupIndex, entry };
      this.focusRowId = this.leafRowId(groupIndex, entry.group, entry);
      this.render();
      this.focusVisibleRow(this.focusRowId);
      return true;
    }
    return false;
  }

  private async load(): Promise<void> {
    const token = ++this.loadToken;
    this.loading = true;
    this.error = null;
    this.render();
    try {
      const set = await this.options?.loadDefinitions();
      if (token !== this.loadToken || !this.isOpen || !set) return;
      this.definitions = set;
      this.expanded.clear();
      set.groups.forEach((group, groupIndex) => {
        const visible = this.groupFilter
          ? group.creators.filter((entry) => entry.group === this.groupFilter)
          : group.creators;
        if (visible.length === 0) return;
        this.expanded.add(`g${groupIndex}`);
        for (const groupType of PM_CREATOR_GROUPS) {
          if (
            (!this.groupFilter || groupType === this.groupFilter) &&
            group.creators.some((entry) => entry.group === groupType)
          ) {
            this.expanded.add(`g${groupIndex}:${groupType}`);
          }
        }
      });
      this.loading = false;
      this.render();
      this.focusFirstRow();
    } catch (error) {
      if (token !== this.loadToken || !this.isOpen) return;
      this.loading = false;
      this.error = error instanceof Error ? error.message : String(error);
      this.render();
    }
  }

  // ---------- rendering ----------

  private render(): void {
    this.renderTree();
    this.renderInfo();
    this.renderFooter();
  }

  private renderTree(): void {
    if (this.loading) {
      this.treeHost.innerHTML = `<div class="pm-model-state">
        <span class="pm-model-spinner" aria-hidden="true"></span>
        <span>${escapeHtml(t('pmModel.loading'))}</span>
      </div>`;
      this.rowById.clear();
      return;
    }
    if (this.error) {
      this.treeHost.innerHTML = `<div class="pm-model-state is-error">
        <span class="icon pm-model-state-icon">${icon('pm')}</span>
        <span class="pm-model-state-title">${escapeHtml(t('pmModel.loadFailed'))}</span>
        <span class="pm-model-state-detail">${escapeHtml(this.error)}</span>
        <button class="script-btn" type="button" data-pm-action="retry">
          ${escapeHtml(t('pmModel.retry'))}
        </button>
      </div>`;
      this.rowById.clear();
      return;
    }
    if (!this.definitions || this.definitions.groups.length === 0) {
      this.treeHost.innerHTML = `<div class="pm-model-state">
        <span class="icon pm-model-state-icon">${icon('pm')}</span>
        <span class="pm-model-state-title">${escapeHtml(t('pmModel.emptyTree'))}</span>
      </div>`;
      this.rowById.clear();
      return;
    }

    const rows = this.buildRows();
    if (rows.length === 0) {
      this.treeHost.innerHTML = `<div class="pm-model-state">
        <span class="icon pm-model-state-icon">${icon(this.searchQuery ? 'search' : 'pm')}</span>
        <span class="pm-model-state-title">${escapeHtml(
          this.searchQuery
            ? t('pmModel.noMatches', { query: this.searchQuery })
            : this.groupFilter === 'loader'
              ? t('pmModel.emptyLoader')
              : t('pmModel.emptyTree'),
        )}</span>
      </div>`;
      this.rowById.clear();
      return;
    }
    this.rowById = new Map(rows.map((row) => [row.id, row]));
    const warning =
      this.definitions?.errors.length
        ? `<div class="pm-model-warning" role="status">${escapeHtml(
            t('pmModel.partialError', {
              services: this.definitions.errors
                .map((error) => error.serviceName || error.serviceUrl)
                .join(', '),
            }),
          )}</div>`
        : '';
    this.treeHost.innerHTML =
      warning + rows.map((row) => this.rowMarkup(row)).join('');
    this.updateRovingTabIndex();
    if (this.focusRowId && document.activeElement !== this.searchInput) {
      this.focusVisibleRow(this.focusRowId);
    }
  }

  private matchesSearch(
    entry: PmCreatorEntry,
    groupName: string,
    groupType: PmCreatorGroup,
  ): boolean {
    const query = this.searchQuery.trim().toLowerCase();
    if (!query) return true;
    const define = entry.define;
    const haystack = [
      entry.key,
      entry.label,
      groupName,
      entry.serviceName,
      entry.serviceUrl,
      t(GROUP_KEYS[groupType]),
      typeof define.label === 'string' ? define.label : '',
      typeof define.icon_name === 'string' ? define.icon_name : '',
      typeof define.label_trans === 'string' ? define.label_trans : '',
      JSON.stringify(define),
    ]
      .join(' ')
      .toLowerCase();
    return haystack.includes(query);
  }

  private buildRows(): TreeRow[] {
    const rows: TreeRow[] = [];
    const searching = this.searchQuery.trim().length > 0;
    this.definitions?.groups.forEach((group, groupIndex) => {
      const visibleCount = group.creators.filter(
        (entry) =>
          (!this.groupFilter || entry.group === this.groupFilter) &&
          this.matchesSearch(entry, group.name, entry.group),
      ).length;
      if (visibleCount === 0) return;
      const groupId = `g${groupIndex}`;
      const groupExpanded = searching || this.expanded.has(groupId);
      rows.push({
        id: groupId,
        level: 1,
        depth: 0,
        groupIndex,
        label: group.name,
        meta: group.home,
        icon: 'folder',
        count: visibleCount,
        expanded: groupExpanded,
        parentId: null,
      });
      if (!groupExpanded) return;

      for (const groupType of PM_CREATOR_GROUPS) {
        if (this.groupFilter && groupType !== this.groupFilter) continue;
        const entries = group.creators.filter(
          (entry) =>
            entry.group === groupType &&
            this.matchesSearch(entry, group.name, entry.group),
        );
        if (entries.length === 0) continue;
        const categoryId = `${groupId}:${groupType}`;
        const categoryExpanded = searching || this.expanded.has(categoryId);
        rows.push({
          id: categoryId,
          level: 2,
          depth: 1,
          groupIndex,
          label: t(GROUP_KEYS[groupType]),
          meta: groupType,
          icon: GROUP_ICONS[groupType],
          count: entries.length,
          expanded: categoryExpanded,
          parentId: groupId,
          group: groupType,
        });
        if (!categoryExpanded) continue;
        for (const entry of entries) {
          const multiService =
            (this.definitions?.services?.length ?? 0) > 1 ||
            (group.serviceUrls?.length ?? 0) > 1;
          rows.push({
            id: this.leafRowId(groupIndex, groupType, entry),
            level: 3,
            depth: 2,
            groupIndex,
            label: entry.label,
            meta: entry.key,
            icon: GROUP_ICONS[groupType],
            parentId: categoryId,
            group: groupType,
            creator: { groupIndex, entry },
            serviceLabel: multiService
              ? entry.serviceName || entry.serviceUrl
              : undefined,
          });
        }
      }
    });
    return rows;
  }

  private leafRowId(
    groupIndex: number,
    groupType: PmCreatorGroup,
    entry: PmCreatorEntry,
  ): string {
    return `g${groupIndex}:${groupType}:${entry.key}`;
  }

  private rowMarkup(row: TreeRow): string {
    const selected = row.creator
      ? this.selected?.groupIndex === row.creator.groupIndex &&
        this.selected.entry.key === row.creator.entry.key &&
        this.selected.entry.group === row.creator.entry.group
      : false;
    const branch = row.level < 3;
    const tabIndex = row.id === this.focusRowId || (!this.focusRowId && row.depth === 0)
      ? '0'
      : '-1';
    const toggle =
      branch && row.expanded !== undefined
        ? `<span class="pm-model-chevron${row.expanded ? ' is-open' : ''}">${icon('chevron')}</span>`
        : '<span class="pm-model-chevron pm-model-chevron-empty"></span>';
    const count =
      row.count !== undefined
        ? `<span class="pm-model-count">${row.count}</span>`
        : '';
    const rowIcon = row.creator
      ? renderPmIcon(
          pmIconNameForEntry(row.creator.entry),
          row.icon,
          row.creator.entry.serviceUrl,
        )
      : icon(row.icon);
    return `<div class="pm-model-row pm-model-level-${row.level}${selected ? ' is-selected' : ''}"
      role="treeitem"
      tabindex="${tabIndex}"
      aria-level="${row.level}"
      aria-selected="${selected}"
      ${branch ? `aria-expanded="${row.expanded === true}"` : ''}
      aria-label="${escapeHtml(`${row.label} ${row.meta ?? ''}`.trim())}"
      data-pm-row-id="${escapeHtml(row.id)}"
      data-pm-level="${row.level}"
      ${row.parentId ? `data-pm-parent-id="${escapeHtml(row.parentId)}"` : ''}
      ${row.creator ? `data-pm-creator-key="${escapeHtml(row.creator.entry.key)}"` : ''}
      ${row.group ? `data-pm-group="${row.group}"` : ''}
      style="padding-left:${6 + row.depth * 16}px">
      ${toggle}
      <span class="pm-model-row-icon icon">${rowIcon}</span>
      <span class="pm-model-row-label">${escapeHtml(row.label)}</span>
      ${row.meta ? `<span class="pm-model-row-meta">${escapeHtml(row.meta)}</span>` : ''}
      ${
        row.serviceLabel
          ? `<span class="pm-model-row-service" title="${escapeHtml(
              row.creator?.entry.serviceUrl ?? row.serviceLabel,
            )}">${escapeHtml(row.serviceLabel)}</span>`
          : ''
      }
      ${count}
    </div>`;
  }

  private renderInfo(): void {
    const selection = this.getSelection();
    if (!selection || !this.selected) {
      this.infoHost.innerHTML = `<div class="pm-model-info-empty">
        <span class="icon pm-model-info-empty-icon">${icon('flask')}</span>
        <span>${escapeHtml(t('pmModel.emptyInfo'))}</span>
      </div>`;
      return;
    }

    const group = this.definitions?.groups[this.selected.groupIndex];
    const groupLabel = t(GROUP_KEYS[selection.creator_group]);
    const fields: Array<[string, unknown]> = [
      ['creator_key', selection.creator_key],
      ['creator_group', selection.creator_group],
      ['creator_home', selection.creator_home],
      ['creator_name', group?.name ?? ''],
    ];
    if (selection.serviceUrl) {
      fields.push(['service', selection.serviceName || selection.serviceUrl]);
      if (selection.serviceName) fields.push(['service_url', selection.serviceUrl]);
    }
    const handled = new Set(['label', 'creator_group', ...INFORMATION_FIELDS]);
    for (const field of INFORMATION_FIELDS) {
      if (field in selection.creator_define) {
        fields.push([field, selection.creator_define[field]]);
      }
    }
    for (const key of Object.keys(selection.creator_define).sort()) {
      if (!handled.has(key)) fields.push([key, selection.creator_define[key]]);
    }

    const rows = fields
      .map(
        ([key, value]) => `<div class="pm-model-field">
          <span class="pm-model-field-key">${escapeHtml(key)}</span>
          <span class="pm-model-field-value">${escapeHtml(
            this.formatValue(value),
          )}</span>
        </div>`,
      )
      .join('');

    this.infoHost.innerHTML = `<div class="pm-model-info-head">
      <span class="pm-model-info-icon icon">${renderPmIcon(
        pmIconNameForEntry(this.selected.entry),
        GROUP_ICONS[selection.creator_group],
        this.selected.entry.serviceUrl,
      )}</span>
      <span class="pm-model-info-title">
        <span class="pm-model-info-name">${escapeHtml(
          typeof selection.creator_define.label === 'string'
            ? selection.creator_define.label
            : selection.creator_key,
        )}</span>
        <span class="pm-model-info-key">${escapeHtml(selection.creator_key)}</span>
      </span>
      <span class="pm-model-group-chip" data-group="${selection.creator_group}">${escapeHtml(
        groupLabel,
      )}</span>
    </div>
    <div class="pm-model-fields">${rows}</div>
    <details class="pm-model-raw">
      <summary>${escapeHtml(t('pmModel.rawJson'))}</summary>
      <pre>${escapeHtml(JSON.stringify(selection.creator_define, null, 2))}</pre>
    </details>`;
  }

  private renderFooter(): void {
    const selection = this.getSelection();
    this.confirmButton.disabled = !selection;
    if (selection) {
      this.selectionLabel.textContent = t('pmModel.selected', {
        key: selection.creator_key,
        group: t(GROUP_KEYS[selection.creator_group]),
      });
    } else {
      this.selectionLabel.textContent = '';
    }
  }

  private formatValue(value: unknown): string {
    if (value === null || value === undefined) return '—';
    if (typeof value === 'boolean') return value ? t('common.yes') : t('common.no');
    if (typeof value === 'string') return value === '' ? '—' : value;
    return JSON.stringify(value);
  }

  private updateRovingTabIndex(): void {
    const rows = [...this.treeHost.querySelectorAll<HTMLElement>('[data-pm-row-id]')];
    const active = rows.find((row) => row.dataset.pmRowId === this.focusRowId);
    for (const row of rows) {
      row.tabIndex = row === (active ?? rows[0]) ? 0 : -1;
    }
  }

  private focusFirstRow(): void {
    const first = this.treeHost.querySelector<HTMLElement>('[data-pm-row-id]');
    if (!first) {
      this.confirmButton.focus();
      return;
    }
    this.focusRowId = first.dataset.pmRowId ?? null;
    this.updateRovingTabIndex();
    first.focus();
  }

  private focusVisibleRow(id: string | null): void {
    if (!id) return;
    for (const row of this.treeHost.querySelectorAll<HTMLElement>('[data-pm-row-id]')) {
      if (row.dataset.pmRowId === id) {
        row.focus();
        return;
      }
    }
  }

  private expandAncestors(groupIndex: number, groupType: PmCreatorGroup): void {
    this.expanded.add(`g${groupIndex}`);
    this.expanded.add(`g${groupIndex}:${groupType}`);
  }

  // ---------- search ----------

  private applySearchQuery(query: string): void {
    this.searchQuery = query;
    if (this.searchInput.value !== query) this.searchInput.value = query;
    this.searchClear.hidden = !query.trim();
    this.render();
    if (this.searchQuery.trim()) {
      const firstCreator = [...this.rowById.values()].find((row) => row.creator);
      this.focusRowId = firstCreator?.id ?? this.focusRowId;
    }
    this.updateRovingTabIndex();
  }

  private onSearchInput = (): void => {
    this.applySearchQuery(this.searchInput.value);
  };

  private onSearchKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'ArrowDown') {
      const firstCreator = [...this.rowById.values()].find((row) => row.creator);
      if (firstCreator) {
        event.preventDefault();
        this.focusVisibleRow(firstCreator.id);
      }
      return;
    }
    if (event.key === 'Enter') {
      const firstCreator = [...this.rowById.values()].find((row) => row.creator);
      if (firstCreator) {
        event.preventDefault();
        this.selectRow(firstCreator);
      }
    }
  };

  private clearSearch(focusInput = false): void {
    this.applySearchQuery('');
    if (focusInput) this.searchInput.focus();
  }

  // ---------- interaction ----------

  private confirm(): void {
    const selection = this.getSelection();
    if (!selection || !this.options) return;
    const onConfirm = this.options.onConfirm;
    this.close();
    onConfirm(selection);
  }

  private selectRow(row: TreeRow, confirm = false): void {
    if (!row.creator) return;
    this.selected = row.creator;
    this.focusRowId = row.id;
    this.render();
    this.focusVisibleRow(row.id);
    if (confirm) this.confirm();
  }

  private toggleRow(row: TreeRow): void {
    if (row.level === 3) return;
    if (this.expanded.has(row.id)) this.expanded.delete(row.id);
    else this.expanded.add(row.id);
    this.focusRowId = row.id;
    this.render();
    this.focusVisibleRow(row.id);
  }

  private rowFromEvent(event: Event): TreeRow | null {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return null;
    const element = target.closest<HTMLElement>('[data-pm-row-id]');
    if (!element || !this.treeHost.contains(element)) return null;
    return this.rowById.get(element.dataset.pmRowId ?? '') ?? null;
  }

  private onClick = (event: MouseEvent): void => {
    const target = event.target as HTMLElement | null;
    if (target?.closest('[data-pm-action="retry"]')) {
      void this.load();
      return;
    }
    const row = this.rowFromEvent(event);
    if (!row) return;
    this.focusRowId = row.id;
    if (row.level === 3) this.selectRow(row);
    else this.toggleRow(row);
  };

  private onDoubleClick = (event: MouseEvent): void => {
    const row = this.rowFromEvent(event);
    if (!row || row.level !== 3) return;
    event.preventDefault();
    this.selectRow(row, true);
  };

  private onFocusIn = (event: FocusEvent): void => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    const row = target.closest<HTMLElement>('[data-pm-row-id]');
    if (!row) return;
    this.focusRowId = row.dataset.pmRowId ?? null;
    this.updateRovingTabIndex();
  };

  private onKeyDown = (event: KeyboardEvent): void => {
    const row = this.rowFromEvent(event);
    if (!row) return;
    const visible = [
      ...this.treeHost.querySelectorAll<HTMLElement>('[data-pm-row-id]'),
    ];
    const current = (event.target as HTMLElement).closest<HTMLElement>(
      '[data-pm-row-id]',
    );
    const index = current ? visible.indexOf(current) : -1;

    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (row.level === 3) this.selectRow(row);
      else this.toggleRow(row);
      return;
    }

    if (event.key === 'ArrowRight') {
      event.preventDefault();
      if (row.level === 3) return;
      if (!this.expanded.has(row.id)) {
        this.toggleRow(row);
        return;
      }
      const child = visible.find(
        (element) => element.dataset.pmParentId === row.id,
      );
      if (child) {
        this.focusRowId = child.dataset.pmRowId ?? null;
        this.updateRovingTabIndex();
        child.focus();
      }
      return;
    }

    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      if (row.level !== 3 && this.expanded.has(row.id)) {
        this.toggleRow(row);
        return;
      }
      const parentId = row.parentId;
      if (!parentId) return;
      const parent = visible.find(
        (element) => element.dataset.pmRowId === parentId,
      );
      if (parent) {
        this.focusRowId = parentId;
        this.updateRovingTabIndex();
        parent.focus();
      }
      return;
    }

    if (
      event.key === 'ArrowDown' ||
      event.key === 'ArrowUp' ||
      event.key === 'Home' ||
      event.key === 'End'
    ) {
      event.preventDefault();
      if (visible.length === 0) return;
      let next = index;
      if (event.key === 'ArrowDown') next = Math.min(visible.length - 1, index + 1);
      else if (event.key === 'ArrowUp') next = Math.max(0, index - 1);
      else if (event.key === 'Home') next = 0;
      else next = visible.length - 1;
      const target = visible[Math.max(0, next)];
      if (!target) return;
      this.focusRowId = target.dataset.pmRowId ?? null;
      this.updateRovingTabIndex();
      target.focus();
    }
  };

  private require<T extends Element>(selector: string): T {
    const element = document.querySelector<T>(selector);
    if (!element) throw new Error(`Missing element: ${selector}`);
    return element;
  }
}