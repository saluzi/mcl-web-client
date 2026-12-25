/**
 * Workspace file chooser used by the assistant composer's "workspace file"
 * button. It lists the server-side workspace and returns selected existing
 * files; nothing is uploaded or copied.
 */
import type { WorkspaceStorage } from '../app/workspace-storage';
import type { WorkspaceEntry } from './assistant/client';
import { t } from './i18n';
import { hydrateIcons, icon } from './icons';

const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

function formatBytes(size: number): string {
  if (!Number.isFinite(size) || size <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = size;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const digits = unit === 0 || value >= 10 ? 0 : 1;
  return `${value.toFixed(digits)} ${units[unit]}`;
}

function parentPath(path: string): string {
  const index = path.lastIndexOf('/');
  return index < 0 ? '' : path.slice(0, index);
}

export class WorkspaceReferenceDialog {
  private readonly modal: HTMLDivElement;
  private readonly titleEl: HTMLElement;
  private readonly kickerEl: HTMLElement;
  private readonly pathEl: HTMLElement;
  private readonly listEl: HTMLElement;
  private readonly statusEl: HTMLElement;
  private readonly selectionEl: HTMLElement;
  private readonly upButton: HTMLButtonElement;
  private readonly refreshButton: HTMLButtonElement;
  private readonly confirmButton: HTMLButtonElement;
  private readonly cancelButton: HTMLButtonElement;
  private readonly closeButton: HTMLButtonElement;

  private storage: WorkspaceStorage | null = null;
  private path = '';
  private entries: WorkspaceEntry[] = [];
  private readonly selected = new Map<string, WorkspaceEntry>();
  private loading = false;
  private busy = false;
  private error: string | null = null;
  private token = 0;
  private resolveOpen: ((value: WorkspaceEntry[] | null) => void) | null = null;
  private returnFocus: HTMLElement | null = null;

  constructor() {
    this.modal = document.createElement('div');
    this.modal.className = 'script-modal workspace-reference-dialog-modal';
    this.modal.innerHTML = `
      <div class="script-dialog workspace-dialog workspace-reference-dialog" role="dialog" aria-modal="true">
        <div class="workspace-dialog-head script-head">
          <div class="workspace-dialog-heading">
            <span class="workspace-dialog-kicker"></span>
            <h3></h3>
          </div>
          <button class="script-close" type="button" data-workspace-ref-close>
            <span class="icon" data-icon="close"></span>
          </button>
        </div>
        <p class="workspace-reference-hint"></p>
        <div class="workspace-dialog-body">
          <div class="workspace-dialog-toolbar">
            <button class="panel-action workspace-ref-up" type="button" data-workspace-ref-up>
              <span class="icon" data-icon="chevronDown"></span>
            </button>
            <span class="workspace-dialog-path"></span>
            <button class="panel-action" type="button" data-workspace-ref-refresh>
              <span class="icon" data-icon="refresh"></span>
            </button>
          </div>
          <div class="workspace-dialog-list" role="listbox" aria-multiselectable="true"></div>
          <p class="workspace-dialog-status" role="status" aria-live="polite"></p>
        </div>
        <div class="workspace-dialog-footer">
          <span class="workspace-dialog-selection"></span>
          <div class="workspace-dialog-actions">
            <button class="script-btn" type="button" data-workspace-ref-cancel></button>
            <button class="script-btn primary" type="button" data-workspace-ref-confirm></button>
          </div>
        </div>
      </div>`;
    document.body.append(this.modal);
    this.kickerEl = this.modal.querySelector<HTMLElement>('.workspace-dialog-kicker')!;
    this.titleEl = this.modal.querySelector<HTMLElement>('.workspace-dialog-heading h3')!;
    this.pathEl = this.modal.querySelector<HTMLElement>('.workspace-dialog-path')!;
    this.listEl = this.modal.querySelector<HTMLElement>('.workspace-dialog-list')!;
    this.statusEl = this.modal.querySelector<HTMLElement>('.workspace-dialog-status')!;
    this.selectionEl = this.modal.querySelector<HTMLElement>('.workspace-dialog-selection')!;
    this.upButton = this.modal.querySelector<HTMLButtonElement>('[data-workspace-ref-up]')!;
    this.refreshButton = this.modal.querySelector<HTMLButtonElement>(
      '[data-workspace-ref-refresh]',
    )!;
    this.confirmButton = this.modal.querySelector<HTMLButtonElement>(
      '[data-workspace-ref-confirm]',
    )!;
    this.cancelButton = this.modal.querySelector<HTMLButtonElement>(
      '[data-workspace-ref-cancel]',
    )!;
    this.closeButton = this.modal.querySelector<HTMLButtonElement>(
      '[data-workspace-ref-close]',
    )!;
    hydrateIcons(this.modal);
    this.upButton.addEventListener('click', () => {
      if (this.path) void this.load(parentPath(this.path));
    });
    this.refreshButton.addEventListener('click', () => void this.load(this.path));
    this.confirmButton.addEventListener('click', () => this.submit());
    this.cancelButton.addEventListener('click', () => this.finish(null));
    this.closeButton.addEventListener('click', () => this.finish(null));
    this.modal.addEventListener('pointerdown', (event) => {
      if (event.target === this.modal) this.finish(null);
    });
    document.addEventListener(
      'keydown',
      (event) => {
        if (!this.isOpen || event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        this.finish(null);
      },
      true,
    );
  }

  get isOpen(): boolean {
    return this.modal.classList.contains('is-open');
  }

  getPath(): string {
    return this.path;
  }

  getSelection(): WorkspaceEntry[] {
    return [...this.selected.values()];
  }

  getError(): string | null {
    return this.error;
  }

  open(storage: WorkspaceStorage): Promise<WorkspaceEntry[] | null> {
    if (this.isOpen) return Promise.resolve(null);
    this.storage = storage;
    this.path = '';
    this.entries = [];
    this.selected.clear();
    this.loading = false;
    this.busy = false;
    this.error = null;
    this.returnFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.applyChrome();
    this.render();
    this.modal.classList.add('is-open');
    void this.load('');
    return new Promise((resolve) => {
      this.resolveOpen = resolve;
    });
  }

  close(): void {
    if (this.isOpen) this.finish(null);
  }

  refreshLanguage(): void {
    if (!this.isOpen) return;
    this.applyChrome();
    this.render();
  }

  private applyChrome(): void {
    this.kickerEl.textContent = t('workspaceRef.kicker');
    this.titleEl.textContent = t('workspaceRef.title');
    this.modal.querySelector<HTMLElement>('.workspace-reference-hint')!.textContent =
      t('workspaceRef.hint');
    this.upButton.title = t('workspaceRef.up');
    this.upButton.setAttribute('aria-label', t('workspaceRef.up'));
    this.refreshButton.title = t('workspaceRef.refresh');
    this.refreshButton.setAttribute('aria-label', t('workspaceRef.refresh'));
    this.closeButton.setAttribute('aria-label', t('workspace.dialogClose'));
    this.cancelButton.textContent = t('workspace.dialogCancel');
    this.confirmButton.textContent = t('workspaceRef.confirm');
  }

  private async load(path: string): Promise<void> {
    if (!this.storage) return;
    const token = ++this.token;
    this.path = path;
    this.loading = true;
    this.error = null;
    this.render();
    try {
      const listing = await this.storage.list(path);
      if (token !== this.token || !this.isOpen) return;
      this.entries = listing.entries;
    } catch (error) {
      if (token !== this.token || !this.isOpen) return;
      this.entries = [];
      this.error = error instanceof Error ? error.message : String(error);
    } finally {
      if (token === this.token) {
        this.loading = false;
        this.render();
      }
    }
  }

  private render(): void {
    if (!this.isOpen && !this.storage) return;
    this.pathEl.textContent = this.path
      ? `${this.storage?.label ?? ''}/${this.path}`
      : this.storage?.label ?? '';
    this.upButton.disabled = !this.path || this.busy;
    this.refreshButton.disabled = this.loading || this.busy;
    this.confirmButton.disabled = this.loading || this.busy || this.selected.size === 0;
    this.cancelButton.disabled = this.busy;
    this.closeButton.disabled = this.busy;
    this.selectionEl.textContent = t('workspaceRef.selected', {
      count: this.selected.size,
    });

    if (this.loading) {
      this.listEl.innerHTML = `<div class="workspace-dialog-state"><span class="pm-model-spinner" aria-hidden="true"></span><span>${escapeHtml(
        t('workspaceRef.loading'),
      )}</span></div>`;
      this.statusEl.textContent = '';
      return;
    }
    if (this.error) {
      this.statusEl.textContent = t('workspaceRef.error', { message: this.error });
      this.statusEl.classList.add('is-error');
    } else {
      this.statusEl.textContent = '';
      this.statusEl.classList.remove('is-error');
    }

    if (this.entries.length === 0) {
      this.listEl.innerHTML = `<div class="workspace-dialog-state">${escapeHtml(
        t('workspaceRef.empty'),
      )}</div>`;
      return;
    }
    this.listEl.innerHTML = this.entries
      .map((entry) => {
        const directory = entry.type === 'directory';
        const selected = !directory && this.selected.has(entry.path);
        const check = directory
          ? `<span class="workspace-dialog-row-icon icon">${icon('folder')}</span>`
          : `<span class="workspace-dialog-check${selected ? ' is-checked' : ''}" aria-hidden="true">${
              selected ? icon('check') : ''
            }</span><span class="workspace-dialog-row-icon icon">${icon('file')}</span>`;
        const meta = directory
          ? t('workspaceRef.folder')
          : entry.extension
            ? entry.extension
            : formatBytes(entry.size);
        return `<div class="workspace-dialog-row${selected ? ' is-selected' : ''}"
          role="option"
          aria-selected="${selected}"
          tabindex="0"
          data-workspace-ref-path="${escapeHtml(entry.path)}"
          data-workspace-ref-type="${entry.type}">
          ${check}
          <span class="workspace-dialog-row-name">${escapeHtml(entry.name)}</span>
          <span class="workspace-dialog-row-meta">${escapeHtml(meta)}</span>
          ${directory ? `<span class="workspace-dialog-open icon">${icon('chevron')}</span>` : ''}
        </div>`;
      })
      .join('');
    this.bindRows();
  }

  private bindRows(): void {
    for (const row of this.listEl.querySelectorAll<HTMLElement>(
      '[data-workspace-ref-path]',
    )) {
      const path = row.dataset.workspaceRefPath ?? '';
      const directory = row.dataset.workspaceRefType === 'directory';
      const entry = this.entries.find((candidate) => candidate.path === path);
      row.addEventListener('click', () => {
        if (this.busy) return;
        if (directory) {
          void this.load(path);
          return;
        }
        if (this.selected.has(path)) this.selected.delete(path);
        else if (entry) this.selected.set(path, entry);
        this.render();
      });
      row.addEventListener('dblclick', () => {
        if (!directory && !this.busy) this.submit();
      });
      row.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        row.click();
      });
    }
  }

  private submit(): void {
    if (!this.isOpen || this.loading || this.busy || this.selected.size === 0) return;
    this.finish([...this.selected.values()]);
  }

  private finish(result: WorkspaceEntry[] | null): void {
    if (!this.isOpen) return;
    this.modal.classList.remove('is-open');
    this.token += 1;
    this.storage = null;
    this.entries = [];
    this.selected.clear();
    this.loading = false;
    this.busy = false;
    this.error = null;
    const resolve = this.resolveOpen;
    this.resolveOpen = null;
    const focus = this.returnFocus;
    this.returnFocus = null;
    if (focus?.isConnected) focus.focus();
    resolve?.(result);
  }
}