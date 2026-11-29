/**
 * PM node reference list for the operator / writer advanced settings dialog.
 *
 * The middle panel collects PM nodes from the geometry tree. When the dialog is
 * confirmed, each referenced node's `features` are appended (in list order) to
 * the root feature's children and its `model_global_param` is merged onto the
 * created document with update semantics.
 *
 * The list only deals with UI state; the dialog owns the JSON document.
 */
import { t } from './i18n';
import { icon } from './icons';

export interface PmReferenceSource {
  id: string;
  name: string;
  /** The PM node's stored JSON script, copied so later edits do not leak in. */
  script: string;
}

export interface PmReferenceItem extends PmReferenceSource {
  /** Row id, unique even when the same node is added twice. */
  rowId: string;
}

const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

export class PmReferenceList {
  private items: PmReferenceItem[] = [];
  private selected = new Set<string>();
  private anchorRowId: string | null = null;
  private sequence = 0;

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

  getItems(): PmReferenceItem[] {
    return this.items.map((item) => ({ ...item }));
  }

  /** Node ids of the referenced PM nodes, in list order (duplicates kept). */
  getNodeIds(): string[] {
    return this.items.map((item) => item.id);
  }

  /**
   * Append references in order. Referencing the same node twice is legal — the
   * document merge simply happens twice — but every row still gets its own id.
   */
  append(refs: readonly PmReferenceSource[]): number {
    if (refs.length === 0) return 0;
    for (const ref of refs) {
      this.items.push({ ...ref, rowId: `reference-${++this.sequence}` });
    }
    this.render();
    this.onChange();
    return refs.length;
  }

  clear(): void {
    if (this.items.length === 0) return;
    this.items = [];
    this.selected.clear();
    this.anchorRowId = null;
    this.render();
    this.onChange();
  }

  /** Reset to an empty list; called whenever the dialog opens. */
  reset(): void {
    this.items = [];
    this.selected.clear();
    this.anchorRowId = null;
    this.sequence = 0;
    this.render();
    this.onChange();
  }

  hasSelection(): boolean {
    return this.selected.size > 0;
  }

  /** Remove every selected row; returns true when something changed. */
  removeSelected(): boolean {
    if (this.selected.size === 0) return false;
    this.items = this.items.filter((item) => !this.selected.has(item.rowId));
    this.selected.clear();
    this.anchorRowId = null;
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
      .map((item, index) => (this.selected.has(item.rowId) ? index : -1))
      .filter((index) => index >= 0);
    if (indices.length === 0) return false;

    const ordered = delta < 0 ? indices : [...indices].reverse();
    let moved = false;
    for (const index of ordered) {
      const target = index + delta;
      if (target < 0 || target >= this.items.length) continue;
      if (this.selected.has(this.items[target].rowId)) continue;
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
      if (!this.selected.has(item.rowId)) return false;
      const target = index + delta;
      return (
        target >= 0 &&
        target < this.items.length &&
        !this.selected.has(this.items[target].rowId)
      );
    });
  }

  private onClick = (event: MouseEvent): void => {
    const row = (event.target as HTMLElement).closest<HTMLElement>(
      '[data-reference-id]',
    );
    const id = row?.dataset.referenceId;
    if (!id) return;
    if (event.shiftKey) {
      const ids = this.items.map((item) => item.rowId);
      const anchor =
        this.anchorRowId && ids.includes(this.anchorRowId)
          ? this.anchorRowId
          : id;
      const from = ids.indexOf(anchor);
      const to = ids.indexOf(id);
      if (from >= 0 && to >= 0) {
        this.selected = new Set(
          ids.slice(Math.min(from, to), Math.max(from, to) + 1),
        );
      }
    } else if (event.ctrlKey || event.metaKey) {
      if (this.selected.has(id)) this.selected.delete(id);
      else this.selected.add(id);
      this.anchorRowId = id;
    } else {
      this.selected = new Set([id]);
      this.anchorRowId = id;
    }
    this.render();
    this.onChange();
  };

  private render(): void {
    this.countHost.textContent = this.items.length
      ? t('pmSettings.referenceCount', { count: this.items.length })
      : '';
    this.hintHost.textContent = t('pmSettings.referenceHint');

    if (this.items.length === 0) {
      this.host.innerHTML = `<div class="panel-empty small">
        <span class="panel-empty-title">${t('pmSettings.referenceEmpty')}</span>
        <span class="panel-empty-hint">${t('pmSettings.referenceEmptyHint')}</span>
      </div>`;
      return;
    }

    this.host.innerHTML = this.items
      .map((item, index) => {
        const active = this.selected.has(item.rowId);
        return `
          <div class="pm-vertex-row${active ? ' is-active' : ''}" role="option"
               aria-selected="${active}" tabindex="${active ? 0 : -1}"
               data-reference-id="${item.rowId}">
            <span class="pm-vertex-order">${index + 1}</span>
            <span class="pm-vertex-icon icon">${icon('pm')}</span>
            <span class="pm-vertex-point">${escapeHtml(item.name)}</span>
            <span class="pm-vertex-body">${escapeHtml(item.id)}</span>
          </div>`;
      })
      .join('');
  }
}