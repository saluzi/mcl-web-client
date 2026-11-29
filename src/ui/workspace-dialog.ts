/**
 * Workspace navigation dialog used by the geometry tree's save/load actions.
 *
 * It is a non-modal floating window: "save" navigates a directory and returns
 * the chosen destination, while "load" lets the user select one or more files
 * and folders. The storage adapter hides whether the backend is File Browser
 * or the assistant bridge's default workspace.
 */
import type {
  WorkspaceStorage,
  WorkspaceStorageListing,
} from '../app/workspace-storage';
import type { WorkspaceEntry } from './assistant/client';
import { FloatingDialog } from './floating-dialog';
import { t } from './i18n';
import { hydrateIcons, icon } from './icons';

export type WorkspaceDialogMode = 'save' | 'load';

export interface WorkspaceDialogResult {
  mode: WorkspaceDialogMode;
  /** Save: destination directory ('' = workspace root). */
  directory: string;
  /** Load: selected files/folders. */
  selection: WorkspaceEntry[];
}

export interface WorkspaceDialogOptions {
  mode: WorkspaceDialogMode;
  storage: WorkspaceStorage;
  onConfirm: (result: WorkspaceDialogResult) => Promise<void> | void;
}

const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

function joinPath(directory: string, name: string): string {
  return directory ? `${directory}/${name}` : name;
}

function parentPath(directory: string): string {
  const index = directory.lastIndexOf('/');
  return index < 0 ? '' : directory.slice(0, index);
}

function isSelectableFile(entry: WorkspaceEntry): boolean {
  return entry.type === 'file' && entry.extension.toLowerCase() === 'json';
}

export class WorkspaceDialog {
  private readonly overlay = this.require<HTMLElement>('#workspace-dialog-modal');
  private readonly dialog = this.require<HTMLElement>('#workspace-dialog');
  private readonly floating = new FloatingDialog({
    overlay: this.overlay,
    dialog: this.dialog,
    handle: this.require<HTMLElement>('#workspace-dialog .script-head'),
    minWidth: 520,
    minHeight: 360,
  });
  private readonly kicker = this.require<HTMLElement>('#workspace-dialog-kicker');
  private readonly title = this.require<HTMLElement>('#workspace-dialog-title');
  private readonly pathEl = this.require<HTMLElement>('#workspace-dialog-path');
  private readonly listEl = this.require<HTMLElement>('#workspace-dialog-list');
  private readonly statusEl = this.require<HTMLElement>('#workspace-dialog-status');
  private readonly selectionEl = this.require<HTMLElement>('#workspace-dialog-selection');
  private readonly upButton = this.require<HTMLButtonElement>('#btn-workspace-up');
  private readonly refreshButton =
    this.require<HTMLButtonElement>('#btn-workspace-refresh');
  private readonly newFolderRow =
    this.require<HTMLElement>('#workspace-dialog-new-folder');
  private readonly newFolderInput =
    this.require<HTMLInputElement>('#workspace-dialog-new-folder-name');
  private readonly newFolderButton =
    this.require<HTMLButtonElement>('#btn-workspace-new-folder');
  private readonly confirmButton =
    this.require<HTMLButtonElement>('#workspace-dialog-confirm');
  private readonly cancelButton =
    this.require<HTMLButtonElement>('#workspace-dialog-cancel');
  private readonly closeButton =
    this.require<HTMLButtonElement>('#workspace-dialog-close');

  private options: WorkspaceDialogOptions | null = null;
  private mode: WorkspaceDialogMode = 'load';
  private path = '';
  private entries: WorkspaceEntry[] = [];
  private selected = new Map<string, WorkspaceEntry>();
  private loading = false;
  private busy = false;
  private error: string | null = null;
  private loadToken = 0;

  constructor() {
    hydrateIcons(this.dialog);
    this.upButton.addEventListener('click', () => {
      if (this.path) void this.navigate(parentPath(this.path));
    });
    this.refreshButton.addEventListener('click', () => void this.load());
    this.confirmButton.addEventListener('click', () => void this.submit());
    this.cancelButton.addEventListener('click', () => this.close());
    this.closeButton.addEventListener('click', () => this.close());
    this.newFolderButton.addEventListener('click', () => void this.createFolder());
    this.newFolderInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        void this.createFolder();
      }
    });
    this.overlay.addEventListener('pointerdown', (event) => {
      if (event.target === this.overlay) this.close();
    });
    document.addEventListener(
      'keydown',
      (event) => {
        if (!this.isOpen || event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        this.close();
      },
      true,
    );
  }

  get isOpen(): boolean {
    return this.overlay.classList.contains('is-open');
  }

  getMode(): WorkspaceDialogMode {
    return this.mode;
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

  getStorage(): WorkspaceStorage | null {
    return this.options?.storage ?? null;
  }

  open(options: WorkspaceDialogOptions): void {
    this.options = options;
    this.mode = options.mode;
    this.path = '';
    this.entries = [];
    this.selected.clear();
    this.loading = false;
    this.busy = false;
    this.error = null;
    this.newFolderRow.hidden = options.mode !== 'save';
    this.floating.attach();
    this.overlay.classList.add('is-open');
    this.overlay.hidden = false;
    this.updateChrome();
    this.render();
    window.requestAnimationFrame(() => this.floating.ensureFullyVisible());
    void this.load();
  }

  close(): void {
    if (this.busy) return;
    this.overlay.classList.remove('is-open');
    this.overlay.hidden = true;
    this.loadToken += 1;
    this.options = null;
    this.selected.clear();
  }

  refreshLanguage(): void {
    if (this.isOpen) {
      this.updateChrome();
      this.render();
    }
  }

  /** Test/runtime helper: enter a directory directly. */
  async navigate(path: string): Promise<void> {
    if (this.busy) return;
    this.path = path.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    this.selected.clear();
    await this.load();
  }

  /** Test/runtime helper: toggle one entry's selection by its relative path. */
  selectPath(path: string): boolean {
    const entry = this.entries.find((candidate) => candidate.path === path);
    if (!entry) return false;
    if (entry.type !== 'directory' && !isSelectableFile(entry)) return false;
    if (this.selected.has(entry.path)) this.selected.delete(entry.path);
    else this.selected.set(entry.path, entry);
    this.render();
    return true;
  }

  private require<T extends Element>(selector: string): T {
    const element = document.querySelector<T>(selector);
    if (!element) throw new Error(`Missing element: ${selector}`);
    return element;
  }

  private async load(): Promise<void> {
    if (!this.options) return;
    const token = ++this.loadToken;
    this.loading = true;
    this.error = null;
    this.render();
    try {
      const listing: WorkspaceStorageListing = await this.options.storage.list(this.path);
      if (token !== this.loadToken || !this.isOpen) return;
      this.entries = listing.entries;
      if (this.mode === 'load') {
        for (const path of this.selected.keys()) {
          if (!listing.entries.some((entry) => entry.path === path)) {
            this.selected.delete(path);
          }
        }
      }
    } catch (error) {
      if (token !== this.loadToken || !this.isOpen) return;
      this.error = error instanceof Error ? error.message : String(error);
      this.entries = [];
    } finally {
      if (token === this.loadToken) {
        this.loading = false;
        this.render();
      }
    }
  }

  private async createFolder(): Promise<void> {
    if (!this.options || this.busy) return;
    const name = this.newFolderInput.value.trim();
    if (!name) {
      this.error = t('workspace.dialogFolderRequired');
      this.render();
      return;
    }
    this.busy = true;
    this.error = null;
    this.render();
    try {
      const target = joinPath(this.path, name);
      await this.options.storage.mkdir(target);
      this.newFolderInput.value = '';
      this.path = target;
      this.selected.clear();
      await this.load();
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error);
    } finally {
      this.busy = false;
      this.render();
    }
  }

  private async submit(): Promise<void> {
    if (!this.options || this.busy) return;
    if (this.mode === 'load' && this.selected.size === 0) {
      this.error = t('workspace.dialogSelectRequired');
      this.render();
      return;
    }
    this.busy = true;
    this.error = null;
    this.render();
    const result: WorkspaceDialogResult = {
      mode: this.mode,
      directory: this.path,
      selection: [...this.selected.values()],
    };
    try {
      await this.options.onConfirm(result);
      this.busy = false;
      this.close();
    } catch (error) {
      this.busy = false;
      this.error = error instanceof Error ? error.message : String(error);
      this.render();
    }
  }

  private updateChrome(): void {
    const save = this.mode === 'save';
    this.kicker.textContent = t(save ? 'workspace.dialogSaveKicker' : 'workspace.dialogLoadKicker');
    this.title.textContent = t(save ? 'workspace.dialogSaveTitle' : 'workspace.dialogLoadTitle');
    this.confirmButton.textContent = t(
      save ? 'workspace.dialogSaveConfirm' : 'workspace.dialogLoadConfirm',
    );
    this.newFolderInput.placeholder = t('workspace.dialogNewFolder');
  }

  private render(): void {
    this.pathEl.textContent = this.path
      ? `${this.options?.storage.label ?? ''}/${this.path}`
      : this.options?.storage.label ?? '';
    this.upButton.disabled = !this.path || this.busy;
    this.refreshButton.disabled = this.loading || this.busy;
    this.newFolderButton.disabled = this.busy;
    this.newFolderInput.disabled = this.busy;
    this.confirmButton.disabled =
      this.loading ||
      this.busy ||
      (this.mode === 'load' && this.selected.size === 0);
    this.cancelButton.disabled = this.busy;
    this.closeButton.disabled = this.busy;

    if (this.loading) {
      this.listEl.innerHTML = `<div class="workspace-dialog-state"><span class="pm-model-spinner" aria-hidden="true"></span><span>${escapeHtml(
        t('workspace.dialogLoading'),
      )}</span></div>`;
      this.statusEl.textContent = '';
      return;
    }
    if (this.error) {
      this.statusEl.textContent = this.error;
      this.statusEl.classList.add('is-error');
    } else {
      this.statusEl.textContent = '';
      this.statusEl.classList.remove('is-error');
    }

    const visible =
      this.mode === 'save'
        ? this.entries.filter((entry) => entry.type === 'directory')
        : this.entries.filter(
            (entry) => entry.type === 'directory' || isSelectableFile(entry),
          );
    if (visible.length === 0) {
      this.listEl.innerHTML = `<div class="workspace-dialog-state">${escapeHtml(
        t(this.mode === 'save' ? 'workspace.dialogNoFolders' : 'workspace.dialogNoFiles'),
      )}</div>`;
    } else {
      this.listEl.innerHTML = visible
        .map((entry) => {
          const selected = this.selected.has(entry.path);
          const directory = entry.type === 'directory';
          const check =
            this.mode === 'load'
              ? `<span class="workspace-dialog-check${selected ? ' is-checked' : ''}" aria-hidden="true">${
                  selected ? icon('check') : ''
                }</span>`
              : '';
          return `<div class="workspace-dialog-row${selected ? ' is-selected' : ''}"
            role="option"
            aria-selected="${selected}"
            tabindex="0"
            data-workspace-path="${escapeHtml(entry.path)}"
            data-workspace-type="${entry.type}">
            ${check}
            <span class="workspace-dialog-row-icon icon">${icon(
              directory ? 'folder' : 'file',
            )}</span>
            <span class="workspace-dialog-row-name">${escapeHtml(entry.name)}</span>
            ${
              directory
                ? `<span class="workspace-dialog-row-meta">${escapeHtml(
                    t('workspace.dialogFolder'),
                  )}</span>`
                : `<span class="workspace-dialog-row-meta">${escapeHtml(
                    entry.extension || 'json',
                  )}</span>`
            }
            ${directory ? `<span class="workspace-dialog-open icon">${icon('chevron')}</span>` : ''}
          </div>`;
        })
        .join('');
      this.bindRows();
    }

    if (this.mode === 'save') {
      this.selectionEl.textContent = t('workspace.dialogCurrentDirectory', {
        path: this.path || t('workspace.dialogRoot'),
      });
    } else {
      this.selectionEl.textContent = t('workspace.dialogSelected', {
        count: this.selected.size,
      });
    }
  }

  private bindRows(): void {
    for (const row of this.listEl.querySelectorAll<HTMLElement>('[data-workspace-path]')) {
      const path = row.dataset.workspacePath ?? '';
      const directory = row.dataset.workspaceType === 'directory';
      const entry = this.entries.find((candidate) => candidate.path === path);
      row.addEventListener('click', () => {
        if (this.busy) return;
        if (directory) {
          if (this.mode === 'save') {
            void this.navigate(path);
            return;
          }
          if (this.selected.has(path)) this.selected.delete(path);
          else if (entry) this.selected.set(path, entry);
          this.render();
          return;
        }
        if (this.mode !== 'load') return;
        if (this.selected.has(path)) this.selected.delete(path);
        else if (entry) this.selected.set(path, entry);
        this.render();
      });
      row.addEventListener('dblclick', () => {
        if (directory && !this.busy) void this.navigate(path);
      });
      row.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        row.click();
      });
    }
  }
}