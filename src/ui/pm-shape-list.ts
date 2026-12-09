/**
 * Shape list for the operator / writer advanced PM settings dialog.
 *
 * Unlike the creator vertex list this list accepts every OCC topology kind:
 * geometry-tree and primitive-list sources append each body's result shapes
 * classified by their actual topology (solids, faces, edges, vertices, …;
 * compound results are flattened), while the pick tree appends the picked
 * vertex/edge/wire/face/shell/body. Only vertex rows participate in the
 * `coordinates` substitution, but every row keeps the live `TopoDS_*` handle
 * so `assist_shapes_id_list` can be generated from the ordered list.
 *
 * The list only deals with UI state; the dialog owns the JSON document and
 * decides when the substitutions apply.
 */
import type { OccShapeKind, Vec3 } from '../cad/types';
import { t } from './i18n';
import { icon } from './icons';

export type PmShapeSource = 'geometry' | 'primitive' | 'pick';

/** One live shape offered by a source panel. */
export interface PmShapeRef {
  /** Source identity; duplicates are allowed, row ids stay unique. */
  key: string;
  bodyId: string;
  kind: OccShapeKind;
  /** 0-based index inside the body; 0 for the body/solid itself. */
  index: number;
  className: string;
  /** The actual Embind TopoDS object. */
  shape: any;
  /** Display name written into `assist_shapes_id_list`. */
  name: string;
  /** World point for vertex rows; null for every other kind. */
  point: Vec3 | null;
}

/** A row in the advanced dialog's shape list. */
export interface PmShapeItem extends PmShapeRef {
  /** Row id, unique even when the same shape is added twice. */
  id: string;
  source: PmShapeSource;
}

const KIND_LABEL: Record<OccShapeKind, Parameters<typeof t>[0]> = {
  vertex: 'pick.cat.vertex',
  edge: 'pick.cat.edge',
  wire: 'pick.cat.wire',
  face: 'pick.cat.face',
  shell: 'pick.cat.shell',
  solid: 'pick.cat.body',
};

const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

/** Compact display: trim float noise while keeping enough precision. */
function formatNumber(value: number): string {
  if (!Number.isFinite(value)) return '?';
  const rounded = Math.round(value * 10000) / 10000;
  return String(Object.is(rounded, -0) ? 0 : rounded);
}

function formatPoint(point: Vec3): string {
  return point.map(formatNumber).join(', ');
}

export class PmShapeList {
  private items: PmShapeItem[] = [];
  private selected = new Set<string>();
  private anchorId: string | null = null;
  private sequence = 0;
  private substitutionActive = false;
  /** Layout-specific hint replacing the default substitution explanation. */
  private hintOverride: string | null = null;

  constructor(
    private readonly host: HTMLElement,
    private readonly countHost: HTMLElement,
    private readonly hintHost: HTMLElement,
    private readonly onChange: () => void,
  ) {
    this.host.addEventListener('click', this.onClick);
  }

  get count(): number {
    return this.items.length;
  }

  isEmpty(): boolean {
    return this.items.length === 0;
  }

  getItems(): PmShapeItem[] {
    return this.items.map((item) => ({ ...item }));
  }

  /** Coordinates of the vertex rows, in list order; non-vertices are ignored. */
  getVertexPoints(): Vec3[] {
    return this.items
      .filter((item) => item.kind === 'vertex' && item.point)
      .map((item) => [...(item.point as Vec3)] as Vec3);
  }

  isSubstitutionActive(): boolean {
    return this.substitutionActive;
  }

  setSubstitutionActive(active: boolean): void {
    const next = active && this.getVertexPoints().length > 0;
    if (next === this.substitutionActive) return;
    this.substitutionActive = next;
    this.renderHint();
    this.host.classList.toggle('is-substituting', next);
  }

  /** Replace the default hint; pass `null` to restore it. */
  setHint(text: string | null): void {
    if (text === this.hintOverride) return;
    this.hintOverride = text;
    this.renderHint();
  }

  append(refs: readonly PmShapeRef[], source: PmShapeSource): number {
    if (refs.length === 0) return 0;
    for (const ref of refs) {
      this.items.push({
        ...ref,
        id: `shape-${++this.sequence}`,
        source,
      });
    }
    this.render();
    this.onChange();
    return refs.length;
  }

  clear(): void {
    if (this.items.length === 0) return;
    this.items = [];
    this.selected.clear();
    this.anchorId = null;
    this.substitutionActive = false;
    this.render();
    this.onChange();
  }

  /** Reset to an empty list; called whenever the dialog opens. */
  reset(): void {
    this.items = [];
    this.selected.clear();
    this.anchorId = null;
    this.sequence = 0;
    this.substitutionActive = false;
    this.render();
    this.onChange();
  }

  hasSelection(): boolean {
    return this.selected.size > 0;
  }

  /** Remove every selected row; returns true when something changed. */
  removeSelected(): boolean {
    if (this.selected.size === 0) return false;
    this.items = this.items.filter((item) => !this.selected.has(item.id));
    this.selected.clear();
    this.anchorId = null;
    if (this.getVertexPoints().length === 0) this.substitutionActive = false;
    this.render();
    this.onChange();
    return true;
  }

  canMoveUp(): boolean {
    return this.canMove(-1);
  }

  canMoveDown(): boolean {
    return this.canMove(1);
  }

  /** Move every selected row one step in `delta` direction. */
  move(delta: -1 | 1): boolean {
    const indices = this.items
      .map((item, index) => (this.selected.has(item.id) ? index : -1))
      .filter((index) => index >= 0);
    if (indices.length === 0) return false;

    const ordered = delta < 0 ? indices : [...indices].reverse();
    let moved = false;
    for (const index of ordered) {
      const target = index + delta;
      if (target < 0 || target >= this.items.length) continue;
      if (this.selected.has(this.items[target].id)) continue;
      const [item] = this.items.splice(index, 1);
      this.items.splice(target, 0, item);
      moved = true;
    }
    if (moved) {
      this.render();
      this.onChange();
    }
    return moved;
  }

  refreshLanguage(): void {
    this.render();
  }

  private canMove(delta: -1 | 1): boolean {
    return this.items.some((item, index) => {
      if (!this.selected.has(item.id)) return false;
      const target = index + delta;
      return (
        target >= 0 &&
        target < this.items.length &&
        !this.selected.has(this.items[target].id)
      );
    });
  }

  private onClick = (event: MouseEvent): void => {
    const row = (event.target as HTMLElement).closest<HTMLElement>(
      '[data-shape-id]',
    );
    const id = row?.dataset.shapeId;
    if (!id) return;
    if (event.shiftKey) {
      const ids = this.items.map((item) => item.id);
      const anchor =
        this.anchorId && ids.includes(this.anchorId) ? this.anchorId : id;
      const from = ids.indexOf(anchor);
      const to = ids.indexOf(id);
      if (from >= 0 && to >= 0) {
        this.selected = new Set(ids.slice(Math.min(from, to), Math.max(from, to) + 1));
      }
    } else if (event.ctrlKey || event.metaKey) {
      if (this.selected.has(id)) this.selected.delete(id);
      else this.selected.add(id);
      this.anchorId = id;
    } else {
      this.selected = new Set([id]);
      this.anchorId = id;
    }
    this.render();
    this.onChange();
  };

  private render(): void {
    this.countHost.textContent = this.items.length
      ? t('pmSettings.shapeCount', { count: this.items.length })
      : '';
    this.renderHint();
    this.host.classList.toggle('is-substituting', this.substitutionActive);

    if (this.items.length === 0) {
      this.host.innerHTML = `<div class="panel-empty small">
        <span class="panel-empty-title">${t('pmSettings.shapeEmpty')}</span>
        <span class="panel-empty-hint">${t('pmSettings.shapeEmptyHint')}</span>
      </div>`;
      return;
    }

    this.host.innerHTML = this.items
      .map((item, index) => {
        const active = this.selected.has(item.id);
        const kindIcon = item.kind === 'solid' ? 'body' : item.kind;
        const primary =
          item.kind === 'vertex' && item.point
            ? `[${formatPoint(item.point)}]`
            : `${t(KIND_LABEL[item.kind])}${item.kind === 'solid' ? '' : ` ${item.index + 1}`}`;
        return `
          <div class="pm-vertex-row${active ? ' is-active' : ''}" role="option"
               aria-selected="${active}" tabindex="${active ? 0 : -1}"
               data-shape-id="${item.id}">
            <span class="pm-vertex-order">${index + 1}</span>
            <span class="pm-vertex-icon icon">${icon(kindIcon)}</span>
            <span class="pm-vertex-point">${escapeHtml(primary)}</span>
            <span class="pm-vertex-body">${escapeHtml(item.name)}</span>
          </div>`;
      })
      .join('');
  }

  private renderHint(): void {
    const active = this.substitutionActive && this.getVertexPoints().length > 0;
    const count = this.getVertexPoints().length;
    this.hintHost.textContent = active
      ? t('pmSettings.shapeActive', { count })
      : (this.hintOverride ?? t('pmSettings.shapeHint'));
    this.hintHost.classList.toggle('is-active', active);
  }
}