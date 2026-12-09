/**
 * Tree view for a PM node's FeatureCollection.
 *
 * The view is deliberately dumb: `setModel` receives an already validated
 * `PmFeatureTree`, rows render each feature's own JSON through `node.feature`,
 * and selection/context-menu events are handed back to App. Expansion and
 * selection are UI state and are not persisted.
 */
import type { PmFeatureNode, PmFeatureTree } from '../cad/feature-model';
import { t } from './i18n';
import { icon } from './icons';
import {
  renderPmIcon,
  resolvePmIconName,
  resolvePmIconService,
  subscribePmIcons,
} from './pm-icons';

export interface FeatureTreeHandlers {
  onSelect?: (node: PmFeatureNode) => void;
  onContextMenu?: (node: PmFeatureNode, event: MouseEvent) => void;
}

const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

function featureIcon(node: PmFeatureNode): string {
  switch (node.creatorGroup) {
    case 'operator':
      return 'layers';
    case 'loader':
      return 'download';
    case 'writer':
      return 'upload';
    default:
      break;
  }
  const type = node.creatorType.toLowerCase();
  if (type.includes('box')) return 'box';
  if (type.includes('cyl')) return 'cylinder';
  if (type.includes('sphere') || type.includes('ball')) return 'sphere';
  return 'pm';
}

export class FeatureTreeView {
  private readonly host: HTMLElement;
  private readonly handlers: FeatureTreeHandlers;
  private readonly expanded = new Set<string>();
  private readonly nodesByPath = new Map<string, PmFeatureNode>();
  private model: PmFeatureTree | null = null;
  private error: string | null = null;
  private stateKey: string | null = null;
  private selectedPath: string | null = null;
  private focusPath: string | null = null;
  private rovingPath: string | null = null;

  constructor(host: HTMLElement, handlers: FeatureTreeHandlers = {}) {
    this.host = host;
    this.handlers = handlers;
    this.host.addEventListener('click', this.onClick);
    this.host.addEventListener('contextmenu', this.onContextMenu);
    this.host.addEventListener('keydown', this.onKeyDown);
    this.host.addEventListener('focusin', this.onFocusIn);
    subscribePmIcons(() => this.refresh());
  }

  /**
   * Show a tree, an error, or the "no open PM node" state. `stateKey` changes when
   * the selected node or its script changes; only then are expansion and
   * selection reset, so background panel renders keep the user's place.
   */
  setModel(
    model: PmFeatureTree | null,
    error: string | null,
    stateKey: string | null,
  ): void {
    if (stateKey !== this.stateKey) {
      this.stateKey = stateKey;
      this.selectedPath = null;
      this.focusPath = null;
      this.expanded.clear();
      this.nodesByPath.clear();
      if (model) this.indexAndExpand(model.roots);
    } else if (model && this.nodesByPath.size === 0) {
      this.indexAndExpand(model.roots);
    }
    this.model = model;
    this.error = error;
    this.render();
  }

  getSelectedNode(): PmFeatureNode | null {
    return this.selectedPath
      ? this.nodesByPath.get(this.selectedPath) ?? null
      : null;
  }

  clearSelection(): void {
    this.selectedPath = null;
    this.render();
  }

  /** Re-select a row after the model was rebuilt by an edit. */
  selectPath(path: string | null, focus = false): void {
    if (!path || !this.nodesByPath.has(path)) return;
    this.selectedPath = path;
    if (focus) this.focusPath = path;
    this.render();
  }

  expandSubtree(path: string): void {
    const node = this.nodesByPath.get(path);
    if (!node) return;
    const visit = (current: PmFeatureNode): void => {
      if (current.children.length > 0) this.expanded.add(current.path);
      current.children.forEach(visit);
    };
    visit(node);
    this.focusPath = path;
    this.render();
  }

  collapseSubtree(path: string): void {
    const node = this.nodesByPath.get(path);
    if (!node) return;
    const visit = (current: PmFeatureNode): void => {
      this.expanded.delete(current.path);
      current.children.forEach(visit);
    };
    visit(node);
    this.focusPath = path;
    this.render();
  }

  refresh(): void {
    this.render();
  }

  private indexAndExpand(nodes: PmFeatureNode[]): void {
    for (const node of nodes) {
      this.nodesByPath.set(node.path, node);
      if (node.children.length > 0) this.expanded.add(node.path);
      this.indexAndExpand(node.children);
    }
  }

  private render(): void {
    if (!this.model) {
      this.host.innerHTML = this.error
        ? `<div class="feature-empty is-error">
             <span class="feature-empty-icon icon">${icon('pm')}</span>
             <span class="panel-empty-title">${t('featureTree.error')}</span>
             <span class="panel-empty-hint">${escapeHtml(this.error)}</span>
           </div>`
        : `<div class="feature-empty">
             <span class="feature-empty-icon icon">${icon('pm')}</span>
             <span class="panel-empty-title">${t('featureTree.empty')}</span>
             <span class="panel-empty-hint">${t('featureTree.emptyHint')}</span>
           </div>`;
      return;
    }

    if (this.model.featureCount === 0) {
      this.host.innerHTML = `<div class="feature-empty">
        <span class="feature-empty-icon icon">${icon('layers')}</span>
        <span class="panel-empty-title">${t('featureTree.emptyModel')}</span>
        <span class="panel-empty-hint">${t('featureTree.emptyModelHint')}</span>
      </div>`;
      return;
    }

    const visible: PmFeatureNode[] = [];
    const visit = (nodes: PmFeatureNode[]): void => {
      for (const node of nodes) {
        visible.push(node);
        if (node.children.length > 0 && this.expanded.has(node.path)) {
          visit(node.children);
        }
      }
    };
    visit(this.model.roots);
    this.rovingPath =
      this.selectedPath && visible.some((node) => node.path === this.selectedPath)
        ? this.selectedPath
        : visible[0]?.path ?? null;
    const rows = visible.map((node) => this.rowMarkup(node));

    const summary = `<div class="feature-summary">
      <span class="feature-summary-name">${escapeHtml(this.model.nodeName)}</span>
      <span class="feature-summary-count">${t('featureTree.count', {
        count: this.model.featureCount,
      })}</span>
    </div>`;
    this.host.innerHTML = summary + rows.join('');

    if (this.focusPath) {
      const target = this.host.querySelector<HTMLElement>(
        `[data-feature-path="${this.focusPath}"]`,
      );
      if (target) target.focus();
      else this.focusPath = null;
    }
  }

  private rowMarkup(node: PmFeatureNode): string {
    const active = node.path === this.selectedPath ? ' is-active' : '';
    const operator = node.isOperator ? ' is-operator' : '';
    const expanded = this.expanded.has(node.path);
    const branch = node.children.length > 0;
    const toggle = branch
      ? `<button class="feature-toggle${expanded ? ' is-open' : ''}" type="button" data-feature-action="toggle" aria-label="${expanded ? t('featureTree.collapse') : t('featureTree.expand')}"><span class="icon">${icon('chevron')}</span></button>`
      : '<span class="feature-toggle feature-toggle-empty"></span>';
    const children = branch
      ? `<span class="feature-child-count" title="${t('featureTree.children', {
          count: node.children.length,
        })}">${node.children.length}</span>`
      : '';
    const label = `${node.name} · ${node.creatorType} · ${node.creatorGroup}`;

    return `
      <div class="feature-row${active}${operator}"
        role="treeitem"
        tabindex="${node.path === this.rovingPath ? '0' : '-1'}"
        aria-level="${node.depth + 1}"
        aria-selected="${node.path === this.selectedPath}"
        ${branch ? `aria-expanded="${expanded}"` : ''}
        aria-label="${escapeHtml(label)}"
        data-feature-path="${node.path}"
        data-feature-depth="${node.depth}"
        style="padding-left:${6 + node.depth * 14}px">
        ${toggle}
        <span class="feature-type-icon">${renderPmIcon(
          resolvePmIconName(node.creatorType),
          featureIcon(node),
          resolvePmIconService(node.creatorType),
        )}</span>
        <span class="feature-name">${escapeHtml(node.name)}</span>
        ${children}
        <span class="feature-kind" data-group="${node.creatorGroup}">${escapeHtml(node.creatorType)}</span>
      </div>`;
  }

  private nodeFromEvent(event: Event): PmFeatureNode | null {
    const target = event.target;
    // SVG icons inside the toggle/row are `SVGElement`, not `HTMLElement`.
    // Accept any Element so the entire chevron and row stay clickable, like
    // the geometry tree.
    if (!(target instanceof Element)) return null;
    const row = target.closest<HTMLElement>('[data-feature-path]');
    if (!row || !this.host.contains(row)) return null;
    const path = row.dataset.featurePath;
    return path ? this.nodesByPath.get(path) ?? null : null;
  }

  private selectNode(node: PmFeatureNode, focus = false): void {
    this.selectedPath = node.path;
    this.focusPath = focus ? node.path : this.focusPath;
    this.render();
    this.handlers.onSelect?.(node);
  }

  private toggleNode(node: PmFeatureNode): void {
    if (node.children.length === 0) return;
    if (this.expanded.has(node.path)) this.expanded.delete(node.path);
    else this.expanded.add(node.path);
    this.focusPath = node.path;
    this.render();
  }

  private onClick = (event: MouseEvent): void => {
    const node = this.nodeFromEvent(event);
    if (!node) return;
    const target = event.target as Element;
    if (target.closest('[data-feature-action="toggle"]')) {
      this.selectedPath = node.path;
      this.toggleNode(node);
      this.handlers.onSelect?.(node);
      return;
    }
    this.selectNode(node, true);
  };

  private onContextMenu = (event: MouseEvent): void => {
    const node = this.nodeFromEvent(event);
    if (!node) return;
    event.preventDefault();
    event.stopPropagation();
    this.selectedPath = node.path;
    this.focusPath = node.path;
    this.render();
    this.handlers.onSelect?.(node);
    const row = this.host.querySelector<HTMLElement>(
      `[data-feature-path="${node.path}"]`,
    );
    // Focus the anchor before App opens the menu so Escape can return here.
    row?.focus();
    this.handlers.onContextMenu?.(node, event);
  };

  private onFocusIn = (event: FocusEvent): void => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    const row = target.closest<HTMLElement>('[data-feature-path]');
    if (!row) return;
    this.focusPath = row.dataset.featurePath ?? null;
    for (const candidate of this.host.querySelectorAll<HTMLElement>(
      '[data-feature-path]',
    )) {
      candidate.tabIndex = candidate === row ? 0 : -1;
    }
  };

  private onKeyDown = (event: KeyboardEvent): void => {
    const node = this.nodeFromEvent(event);
    if (!node) return;

    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      this.selectNode(node, true);
      return;
    }

    if (event.key === 'ArrowRight') {
      event.preventDefault();
      this.focusPath = node.path;
      if (node.children.length === 0) return;
      if (!this.expanded.has(node.path)) {
        this.expanded.add(node.path);
        this.render();
      } else {
        const child = this.host.querySelector<HTMLElement>(
          `[data-feature-path="${node.children[0].path}"]`,
        );
        this.focusPath = node.children[0].path;
        child?.focus();
      }
      return;
    }

    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      this.focusPath = node.path;
      if (node.children.length > 0 && this.expanded.has(node.path)) {
        this.expanded.delete(node.path);
        this.render();
      } else if (node.indices.length > 1) {
        const parentPath = node.indices.slice(0, -1).join('.');
        this.focusPath = parentPath;
        this.host
          .querySelector<HTMLElement>(`[data-feature-path="${parentPath}"]`)
          ?.focus();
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
      const rows = [
        ...this.host.querySelectorAll<HTMLElement>('[data-feature-path]'),
      ];
      if (rows.length === 0) return;
      let index = rows.indexOf(
        (event.target as HTMLElement).closest<HTMLElement>('[data-feature-path]') as HTMLElement,
      );
      if (index < 0) index = 0;
      if (event.key === 'ArrowDown') index = Math.min(rows.length - 1, index + 1);
      else if (event.key === 'ArrowUp') index = Math.max(0, index - 1);
      else if (event.key === 'Home') index = 0;
      else index = rows.length - 1;
      rows[index].focus();
      this.focusPath = rows[index].dataset.featurePath ?? null;
    }
  };
}