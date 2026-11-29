/**
 * Vertex reference list for the advanced PM settings dialog.
 *
 * The left panel of the advanced dialog collects live OCCT vertices from the
 * geometry tree, the primitive list or the pick tree. Each row keeps the real
 * `TopoDS_Vertex` (through `OccHandle.shape`) and its world coordinates; the
 * order of the rows is the order written to `editor_init.coordinates` when
 * `use_vertexs_coordinates` is enabled.
 *
 * The list only deals with UI state; the dialog owns the JSON document and
 * decides when the substitution applies.
 */
import type { OccHandle, Vec3 } from '../cad/types';
import { t } from './i18n';
import { icon } from './icons';

export type PmVertexSource = 'geometry' | 'primitive' | 'pick';

/** One live vertex offered by a source panel. */
export interface PmVertexRef {
  /** Source identity: body id + vertex index. Duplicates are allowed. */
  key: string;
  bodyId: string;
  vertexIndex: number;
  point: Vec3;
  bodyName: string;
  /** Live OCCT vertex handle; null only if the kernel could not resolve it. */
  handle: OccHandle | null;
}

/** A row in the advanced dialog's vertex list. */
export interface PmVertexItem extends PmVertexRef {
  /** Row id, unique even when the same vertex is added twice. */
  id: string;
  source: PmVertexSource;
}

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

export class PmVertexList {
  private items: PmVertexItem[] = [];
  private selected = new Set<string>();
  private anchorId: string | null = null;
  private sequence = 0;
  private substitutionActive = false;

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

  getItems(): PmVertexItem[] {
    return this.items.map((item) => ({ ...item }));
  }

  /** Coordinates in list order; the value substituted into `coordinates`. */
  getPoints(): Vec3[] {
    return this.items.map((item) => [...item.point] as Vec3);
  }

  isSubstitutionActive(): boolean {
    return this.substitutionActive;
  }

  setSubstitutionActive(active: boolean): void {
    const next = active && this.items.length > 0;
    if (next === this.substitutionActive) return;
    this.substitutionActive = next;
    this.renderHint();
    this.host.classList.toggle('is-substituting', next);
  }

  append(refs: readonly PmVertexRef[], source: PmVertexSource): number {
    if (refs.length === 0) return 0;
    for (const ref of refs) {
      this.items.push({
        ...ref,
        id: `vertex-${++this.sequence}`,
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

    // Moving down must process the bottom-most row first so two selected rows
    // keep their relative order.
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
      '[data-vertex-id]',
    );
    const id = row?.dataset.vertexId;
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
      ? t('pmSettings.vertexCount', { count: this.items.length })
      : '';
    this.renderHint();
    this.host.classList.toggle('is-substituting', this.substitutionActive);

    if (this.items.length === 0) {
      this.host.innerHTML = `<div class="panel-empty small">
        <span class="panel-empty-title">${t('pmSettings.vertexEmpty')}</span>
        <span class="panel-empty-hint">${t('pmSettings.vertexEmptyHint')}</span>
      </div>`;
      return;
    }

    this.host.innerHTML = this.items
      .map((item, index) => {
        const active = this.selected.has(item.id);
        return `
          <div class="pm-vertex-row${active ? ' is-active' : ''}" role="option"
               aria-selected="${active}" tabindex="${active ? 0 : -1}"
               data-vertex-id="${item.id}">
            <span class="pm-vertex-order">${index + 1}</span>
            <span class="pm-vertex-icon icon">${icon('vertex')}</span>
            <span class="pm-vertex-point">[${escapeHtml(formatPoint(item.point))}]</span>
            <span class="pm-vertex-body">${escapeHtml(item.bodyName)}</span>
          </div>`;
      })
      .join('');
  }

  private renderHint(): void {
    const active = this.substitutionActive && this.items.length > 0;
    this.hintHost.textContent = active
      ? t('pmSettings.vertexActive', { count: this.items.length })
      : t('pmSettings.vertexHint');
    this.hintHost.classList.toggle('is-active', active);
  }
}