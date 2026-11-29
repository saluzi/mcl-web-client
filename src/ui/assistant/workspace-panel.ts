/**
 * Left-dock panel that lists the assistant workspace selected at startup.
 *
 * The bridge owns the directory (`--workspace`, always below `workspaces/`);
 * this panel only mirrors its contents. It is plain DOM so registering it does
 * not pull the React/assistant-ui chunk into the initial bundle.
 */
import { applyStaticTranslations, t, type MessageKey } from '../i18n';
import { hydrateIcons, icon } from '../icons';
import {
  fetchWorkspaceFileBlob,
  fetchWorkspaceListing,
  type AssistantWorkspaceInfo,
  type WorkspaceEntry,
  type WorkspaceListing,
} from './client';
import { getAssistantSettings, subscribeAssistantSettings } from './settings';

export type WorkspacePanelLogLevel = 'info' | 'warn' | 'error';

/** A workspace JSON file handed to the CAD side for PM node creation. */
export interface WorkspacePmArtifact {
  path: string;
  name: string;
  source: string;
  /** True when a periodic scan discovered the file (no failure toast). */
  auto: boolean;
}

export interface WorkspaceScanStatus {
  enabled: boolean;
  directory: string;
  intervalSeconds: number;
  autoLoadPm: boolean;
  scanning: boolean;
  lastScanAt: number | null;
  lastError: string | null;
}

export interface WorkspacePanelOptions {
  onLog?: (message: string, level?: WorkspacePanelLogLevel) => void;
  onToast?: (message: string, kind?: 'info' | 'error') => void;
  /**
   * Called after a JSON file was fetched and has a top-level `features`
   * field. Resolves true when a PM node was created, false when the app is
   * busy (the scan will retry); rejections mean the load itself failed.
   */
  onLoadPmSource?: (artifact: WorkspacePmArtifact) => Promise<boolean> | boolean;
  /**
   * Optional data source. The default uses the assistant bridge's workspace
   * API; File Browser mode supplies an adapter backed by the user's scope.
   */
  provider?: WorkspaceProvider;
  /** Copy under the path; File Browser mode uses a user-data wording. */
  hintKey?: MessageKey;
}

export interface WorkspaceProvider {
  /** Changes whenever the underlying user/service changes. */
  serviceKey(): string;
  list(directory: string): Promise<WorkspaceListing>;
  readFile(path: string): Promise<Blob>;
  /** Optional upload into the user's `uploads/` directory. */
  uploadFile?(file: File): Promise<{ name: string; path: string }>;
}

/** Persistent "already handled" index so a reload does not reimport artifacts. */
const SCAN_STATE_KEY = 'mcl_web_assistant_scan_loaded';
const SCAN_STATE_LIMIT = 500;

type ArtifactOutcome = 'loaded' | 'invalid' | 'failed' | 'deferred';

const PANEL_HTML = `
<div class="workspace-panel" data-workspace-panel>
  <div class="workspace-panel-head">
    <div class="workspace-panel-copy">
      <span class="workspace-panel-path" id="workspace-panel-path">workspaces/</span>
      <span class="workspace-panel-hint" data-i18n="workspace.hint"></span>
    </div>
    <div class="workspace-panel-actions">
      <button
        class="panel-action workspace-upload"
        id="btn-upload-workspace"
        type="button"
        hidden
        title=""
        data-i18n-aria="workspace.upload"
      >
        <span data-icon="upload" aria-hidden="true"></span>
      </button>
      <button
        class="panel-action workspace-refresh"
        id="btn-refresh-workspace"
        type="button"
        title=""
        data-i18n-aria="workspace.refresh"
      >
        <span data-icon="refresh" aria-hidden="true"></span>
      </button>
    </div>
  </div>
  <input id="workspace-upload-input" type="file" multiple hidden />
  <div
    class="workspace-tree"
    id="workspace-tree"
    role="tree"
    data-workspace-tree
    data-i18n-aria="workspace.treeAria"
  ></div>
  <p class="workspace-status" id="workspace-status" role="status" aria-live="polite"></p>
</div>
`;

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

function makeIcon(name: string): HTMLSpanElement {
  const span = document.createElement('span');
  span.className = 'workspace-row-icon';
  span.setAttribute('aria-hidden', 'true');
  span.innerHTML = icon(name);
  return span;
}

/**
 * PM artifacts are recognised by one field only: a JSON object with a
 * top-level `features` property. Deeper validation belongs to the PM service.
 */
function isPmArtifactSource(source: string): boolean {
  try {
    const value: unknown = JSON.parse(source);
    return (
      value !== null &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      Object.prototype.hasOwnProperty.call(value, 'features')
    );
  } catch {
    return false;
  }
}

function pmNodeName(fileName: string): string {
  return fileName.replace(/\.[^.]+$/, '').trim() || fileName;
}

function readScanState(): Record<string, string> {
  try {
    const raw = localStorage.getItem(SCAN_STATE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const state: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === 'string') state[key] = value;
    }
    return state;
  } catch {
    return {};
  }
}

function writeScanState(state: Record<string, string>): void {
  const keys = Object.keys(state);
  if (keys.length > SCAN_STATE_LIMIT) {
    for (const key of keys.slice(0, keys.length - SCAN_STATE_LIMIT)) delete state[key];
  }
  try {
    localStorage.setItem(SCAN_STATE_KEY, JSON.stringify(state));
  } catch {
    // Quota or private mode: dedupe then only lasts for this page session.
  }
}

function compareEntries(a: WorkspaceEntry, b: WorkspaceEntry): number {
  const aDir = a.type === 'directory' ? 0 : 1;
  const bDir = b.type === 'directory' ? 0 : 1;
  if (aDir !== bDir) return aDir - bDir;
  return a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true });
}

export class WorkspacePanel {
  private readonly options: WorkspacePanelOptions;
  private readonly provider: WorkspaceProvider;
  private root: HTMLElement | null = null;
  private treeEl!: HTMLElement;
  private statusEl!: HTMLElement;
  private pathEl!: HTMLElement;
  private refreshButton!: HTMLButtonElement;
  private uploadButton!: HTMLButtonElement;
  private uploadInput!: HTMLInputElement;
  private hintEl!: HTMLElement;

  private workspace: AssistantWorkspaceInfo | null = null;
  private readonly expanded = new Set<string>();
  private readonly listings = new Map<string, WorkspaceEntry[]>();
  private readonly loading = new Set<string>();
  private readonly errors = new Map<string, string>();
  private readonly truncated = new Set<string>();

  private requestToken = 0;
  private disposed = false;
  private loadingRoot = false;
  private visibleObserver: IntersectionObserver | null = null;
  private unsubscribeSettings: (() => void) | null = null;
  private lastServiceKey = '';
  private hasLoaded = false;

  private readonly pmLoading = new Set<string>();
  private scanSignature = '';
  private scanTimer: number | null = null;
  private scanInFlight = false;
  private scanToken = 0;
  private scanExpandedFor: string | null = null;
  private lastScanAt: number | null = null;
  private lastScanError: string | null = null;
  private scanPrevious: {
    enabled: boolean;
    directory: string;
    serviceKey: string;
    autoLoad: boolean;
  } | null = null;

  constructor(options: WorkspacePanelOptions = {}) {
    this.options = options;
    this.provider =
      options.provider ?? {
        serviceKey: () => {
          const settings = getAssistantSettings();
          return `${settings.serviceUrl}\u0000${settings.token}`;
        },
        list: (directory) => fetchWorkspaceListing(getAssistantSettings(), directory),
        readFile: (path) => fetchWorkspaceFileBlob(getAssistantSettings(), path),
      };
  }

  mount(container: HTMLElement): void {
    if (this.root) return;
    container.innerHTML = PANEL_HTML;
    const root = container.querySelector<HTMLElement>('[data-workspace-panel]');
    if (!root) throw new Error('Could not build the workspace panel');
    this.root = root;
    this.treeEl = root.querySelector<HTMLElement>('#workspace-tree')!;
    this.statusEl = root.querySelector<HTMLElement>('#workspace-status')!;
    this.pathEl = root.querySelector<HTMLElement>('#workspace-panel-path')!;
    this.refreshButton = root.querySelector<HTMLButtonElement>('#btn-refresh-workspace')!;
    this.uploadButton = root.querySelector<HTMLButtonElement>('#btn-upload-workspace')!;
    this.uploadInput = root.querySelector<HTMLInputElement>('#workspace-upload-input')!;
    this.hintEl = root.querySelector<HTMLElement>('.workspace-panel-hint')!;

    this.refreshButton.addEventListener('click', () => {
      this.refresh();
    });
    this.uploadButton.hidden = !this.provider.uploadFile;
    this.uploadButton.addEventListener('click', () => this.uploadInput.click());
    this.uploadInput.addEventListener('change', () => {
      const files = Array.from(this.uploadInput.files ?? []);
      this.uploadInput.value = '';
      void this.uploadFiles(files);
    });

    applyStaticTranslations(root);
    hydrateIcons(root);
    this.refreshButton.title = t('workspace.refresh');
    this.uploadButton.title = t('workspace.upload');
    this.hintEl.textContent = t(this.options.hintKey ?? 'workspace.hint');

    this.lastServiceKey = this.serviceKey();
    this.unsubscribeSettings = subscribeAssistantSettings(() => {
      const key = this.serviceKey();
      if (key !== this.lastServiceKey) {
        this.lastServiceKey = key;
        this.reset();
        void this.load('', true);
      }
      this.configureScanner();
    });
    this.configureScanner();

    // The bridge may be absent during a frontend-only dev session, so wait
    // until the tab is actually shown before asking for the listing.
    if (typeof IntersectionObserver !== 'undefined') {
      this.visibleObserver = new IntersectionObserver((entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        this.visibleObserver?.disconnect();
        this.visibleObserver = null;
        if (!this.hasLoaded) void this.load('', true);
      });
      this.visibleObserver.observe(root);
    } else {
      void this.load('', true);
    }

    this.render();
  }

  get element(): HTMLElement | null {
    return this.root;
  }

  /** Re-read the workspace root, collapsing previously expanded folders. */
  refresh(): void {
    this.expanded.clear();
    this.listings.clear();
    this.errors.clear();
    this.truncated.clear();
    this.loading.clear();
    this.requestToken += 1;
    this.render();
    void this.load('', true);
  }

  refreshLanguage(): void {
    if (!this.root) return;
    applyStaticTranslations(this.root);
    this.refreshButton.title = t('workspace.refresh');
    this.uploadButton.title = t('workspace.upload');
    this.hintEl.textContent = t(this.options.hintKey ?? 'workspace.hint');
    this.render();
  }

  /** Public description of the workspace as reported by the bridge. */
  getWorkspace(): AssistantWorkspaceInfo | null {
    return this.workspace;
  }

  /** Loaded entries of one directory (empty when it has not been opened). */
  getEntries(directory = ''): WorkspaceEntry[] {
    return this.listings.get(directory) ?? [];
  }

  getExpandedPaths(): string[] {
    return [...this.expanded];
  }

  isDirectoryLoading(directory: string): boolean {
    return this.loading.has(directory);
  }

  getError(directory = ''): string | null {
    return this.errors.get(directory) ?? null;
  }

  dispose(): void {
    this.disposed = true;
    this.requestToken += 1;
    this.scanToken += 1;
    this.stopScanTimer();
    this.visibleObserver?.disconnect();
    this.visibleObserver = null;
    this.unsubscribeSettings?.();
    this.unsubscribeSettings = null;
    this.root = null;
  }

  /** Run one scan now (used by the settings page and tests). */
  async scanNow(): Promise<void> {
    await this.scanOnce(true);
  }

  getScanStatus(): WorkspaceScanStatus {
    const settings = getAssistantSettings();
    return {
      enabled: settings.scanEnabled,
      directory: settings.scanDirectory,
      intervalSeconds: settings.scanIntervalSeconds,
      autoLoadPm: settings.scanAutoLoadPm,
      scanning: this.scanInFlight,
      lastScanAt: this.lastScanAt,
      lastError: this.lastScanError,
    };
  }

  private serviceKey(): string {
    return this.provider.serviceKey();
  }

  private reset(): void {
    this.requestToken += 1;
    this.scanToken += 1;
    this.scanInFlight = false;
    this.scanExpandedFor = null;
    this.expanded.clear();
    this.listings.clear();
    this.loading.clear();
    this.errors.clear();
    this.truncated.clear();
    this.workspace = null;
    this.render();
  }

  private async uploadFiles(files: File[]): Promise<void> {
    if (!this.provider.uploadFile || files.length === 0) return;
    let success = 0;
    for (const file of files) {
      try {
        const uploaded = await this.provider.uploadFile(file);
        success += 1;
        this.options.onLog?.(`Uploaded \"${uploaded.path}\" to the workspace`);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.options.onLog?.(`Workspace upload of \"${file.name}\" failed: ${message}`, 'error');
        this.options.onToast?.(
          t('workspace.uploadFailed', { name: file.name, message }),
          'error',
        );
      }
    }
    if (success > 0) {
      this.options.onToast?.(t('workspace.uploaded', { count: success }));
      this.expanded.clear();
      this.listings.clear();
      this.errors.clear();
      this.truncated.clear();
      await this.load('', true);
      this.expanded.add('uploads');
      await this.load('uploads');
    }
  }

  private async load(directory: string, root = false): Promise<void> {
    const token = ++this.requestToken;
    this.loading.add(directory);
    this.errors.delete(directory);
    if (root) this.loadingRoot = true;
    this.hasLoaded = true;
    this.render();
    try {
      const listing = await this.provider.list(directory);
      if (this.disposed || token !== this.requestToken) return;
      this.workspace = listing.workspace ?? this.workspace;
      this.listings.set(directory, listing.entries);
      if (listing.truncated) this.truncated.add(directory);
      else this.truncated.delete(directory);
      if (root) {
        this.options.onLog?.(
          `Workspace ${this.workspace?.relativePath ?? (directory || 'workspaces')} listed (${listing.entries.length} entries)`,
        );
      }
    } catch (error) {
      if (this.disposed || token !== this.requestToken) return;
      const message = error instanceof Error ? error.message : String(error);
      this.errors.set(directory, message);
      if (root) {
        this.options.onLog?.(`Workspace listing failed: ${message}`, 'warn');
      }
    } finally {
      if (token === this.requestToken) {
        this.loading.delete(directory);
        if (root) this.loadingRoot = false;
        this.render();
      }
    }
  }

  private stopScanTimer(): void {
    if (this.scanTimer !== null) {
      window.clearInterval(this.scanTimer);
      this.scanTimer = null;
    }
  }

  /**
   * (Re)schedule the periodic scan from the browser-local settings. Only one
   * directory is listed per interval, so the bridge never walks the whole
   * workspace. Enabling scanning, changing the directory or switching the
   * bridge scans once immediately.
   */
  private configureScanner(): void {
    if (!this.root || this.disposed) return;
    const settings = getAssistantSettings();
    const signature = [
      this.serviceKey(),
      settings.scanEnabled ? '1' : '0',
      settings.scanDirectory,
      String(settings.scanIntervalSeconds),
      settings.scanAutoLoadPm ? '1' : '0',
    ].join('\u0000');
    if (signature === this.scanSignature) return;
    const previous = this.scanPrevious;
    this.scanSignature = signature;
    this.scanPrevious = {
      enabled: settings.scanEnabled,
      directory: settings.scanDirectory,
      serviceKey: this.serviceKey(),
      autoLoad: settings.scanAutoLoadPm,
    };
    this.stopScanTimer();
    if (!settings.scanEnabled) return;
    this.scanTimer = window.setInterval(() => {
      void this.scanOnce(false);
    }, settings.scanIntervalSeconds * 1000);
    const immediate =
      !previous ||
      !previous.enabled ||
      previous.directory !== settings.scanDirectory ||
      previous.serviceKey !== this.serviceKey() ||
      (!previous.autoLoad && settings.scanAutoLoadPm);
    if (immediate) void this.scanOnce(false);
  }

  /**
   * List the configured directory once. This intentionally bypasses the
   * panel's shared request token so a background scan never cancels an
   * expansion the user started; a scan token discards stale replies instead.
   */
  private async scanOnce(force: boolean): Promise<void> {
    if (this.disposed) return;
    const settings = getAssistantSettings();
    if (!force && !settings.scanEnabled) return;
    if (this.scanInFlight) return;
    const directory = settings.scanDirectory;
    const serviceKey = this.serviceKey();
    const token = ++this.scanToken;
    this.scanInFlight = true;
    try {
      const listing = await this.provider.list(directory);
      if (this.disposed || token !== this.scanToken || serviceKey !== this.serviceKey()) return;

      const beforeDirectory = this.listingSignature(directory);
      const beforeRoot = this.listingSignature('');
      const wasExpanded = this.expanded.has(directory);
      this.workspace = listing.workspace ?? this.workspace;
      this.listings.set(directory, listing.entries);
      if (listing.truncated) this.truncated.add(directory);
      else this.truncated.delete(directory);
      this.errors.delete(directory);
      this.lastScanAt = Date.now();
      this.lastScanError = null;

      this.ensureScannedDirectory(directory);
      if (this.scanExpandedFor !== directory) {
        this.scanExpandedFor = directory;
        this.expanded.add(directory);
      }
      const visible =
        wasExpanded !== this.expanded.has(directory) ||
        beforeDirectory !== this.listingSignature(directory) ||
        beforeRoot !== this.listingSignature('');
      if (visible && this.hasLoaded) this.render();

      await this.autoLoadArtifacts(listing.entries);
    } catch (error) {
      if (this.disposed || token !== this.scanToken || serviceKey !== this.serviceKey()) return;
      const message = error instanceof Error ? error.message : String(error);
      if (message !== this.lastScanError) {
        this.options.onLog?.(`Workspace scan of "${directory}/" failed: ${message}`, 'warn');
      }
      this.lastScanError = message;
    } finally {
      if (token === this.scanToken) this.scanInFlight = false;
    }
  }

  private listingSignature(directory: string): string {
    const entries = this.listings.get(directory);
    if (!entries) return '';
    return entries
      .map(
        (entry) =>
          `${entry.path}\u0000${entry.type}\u0000${entry.size}\u0000${entry.modifiedMs ?? ''}`,
      )
      .join('\u0001');
  }

  /**
   * A scanned directory may have been created after the root listing was
   * read. Add a placeholder row without another request; a later manual
   * refresh replaces it with the real metadata.
   */
  private ensureScannedDirectory(directory: string): void {
    if (!this.hasLoaded || directory.includes('/')) return;
    const entries = this.listings.get('');
    if (!entries || entries.some((entry) => entry.path === directory)) return;
    const placeholder: WorkspaceEntry = {
      name: directory,
      path: directory,
      type: 'directory',
      kind: 'directory',
      size: 0,
      modifiedMs: null,
      extension: '',
    };
    this.listings.set('', [...entries, placeholder].sort(compareEntries));
  }

  private async autoLoadArtifacts(entries: WorkspaceEntry[]): Promise<void> {
    if (!this.options.onLoadPmSource) return;
    const settings = getAssistantSettings();
    if (!settings.scanAutoLoadPm) return;
    const token = this.scanToken;
    const state = readScanState();
    let changed = false;
    for (const entry of entries) {
      if (this.disposed || token !== this.scanToken) break;
      if (entry.type !== 'file' || entry.extension.toLowerCase() !== 'json') continue;
      const key = this.artifactStateKey(entry);
      const signature = this.artifactSignature(entry);
      if (state[key] === signature) continue;
      const outcome = await this.loadPmArtifact(entry, true);
      // A busy app is retried by the next scan; every other outcome is
      // remembered, including failed files, so a broken artifact is not
      // re-fetched every interval.
      if (outcome === 'deferred') continue;
      state[key] = signature;
      changed = true;
    }
    if (changed) writeScanState(state);
  }

  private artifactStateKey(entry: WorkspaceEntry): string {
    return [this.serviceKey(), this.workspace?.relativePath ?? '', entry.path].join('\u0000');
  }

  private artifactSignature(entry: WorkspaceEntry): string {
    return `${entry.size}\u0000${entry.modifiedMs ?? ''}`;
  }

  private markArtifact(entry: WorkspaceEntry): void {
    const state = readScanState();
    state[this.artifactStateKey(entry)] = this.artifactSignature(entry);
    writeScanState(state);
  }

  /**
   * Fetch one JSON file, check the single PM marker (`features`) and hand it
   * to the CAD side. This panel never imports PM code: node creation is the
   * injected `onLoadPmSource` callback.
   */
  private async loadPmArtifact(
    entry: WorkspaceEntry,
    auto: boolean,
  ): Promise<ArtifactOutcome> {
    if (this.pmLoading.has(entry.path)) return 'deferred';
    this.pmLoading.add(entry.path);
    this.setLoadButtonBusy(entry.path, true);
    try {
      const blob = await this.provider.readFile(entry.path);
      const source = await blob.text();
      if (!isPmArtifactSource(source)) {
        this.options.onLog?.(`Workspace file "${entry.path}" is not a PM artifact`, 'info');
        if (!auto) {
          this.options.onToast?.(t('workspace.notPmArtifact', { name: entry.name }), 'error');
        }
        return 'invalid';
      }
      if (!this.options.onLoadPmSource) return 'failed';
      try {
        const created = await this.options.onLoadPmSource({
          path: entry.path,
          name: pmNodeName(entry.name),
          source,
          auto,
        });
        if (!created) return 'deferred';
        this.options.onLog?.(
          `${auto ? 'Auto-loaded' : 'Loaded'} PM artifact "${entry.path}"`,
        );
        return 'loaded';
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.options.onLog?.(
          `PM artifact "${entry.path}" failed to load: ${message}`,
          'warn',
        );
        if (!auto) {
          this.options.onToast?.(t('workspace.loadPmFailed', { message }), 'error');
        }
        return 'failed';
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.options.onLog?.(
        `Workspace file "${entry.path}" could not be read: ${message}`,
        'warn',
      );
      if (!auto) {
        this.options.onToast?.(t('workspace.loadPmReadFailed', { message }), 'error');
      }
      return 'failed';
    } finally {
      this.pmLoading.delete(entry.path);
      this.setLoadButtonBusy(entry.path, false);
    }
  }

  private setLoadButtonBusy(path: string, busy: boolean): void {
    for (const button of this.treeEl.querySelectorAll<HTMLButtonElement>(
      '[data-workspace-load-pm]',
    )) {
      if (button.dataset.workspaceLoadPm !== path) continue;
      button.disabled = busy;
      button.setAttribute('aria-busy', busy ? 'true' : 'false');
      button.classList.toggle('is-busy', busy);
    }
  }

  private createPmLoadButton(entry: WorkspaceEntry): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'workspace-load-pm';
    button.dataset.workspaceLoadPm = entry.path;
    button.title = t('workspace.loadPm');
    button.setAttribute('aria-label', t('workspace.loadPmName', { name: entry.name }));
    button.disabled = this.pmLoading.has(entry.path);
    const glyph = document.createElement('span');
    glyph.className = 'workspace-load-pm-icon';
    glyph.setAttribute('aria-hidden', 'true');
    glyph.innerHTML = icon('pm');
    button.append(glyph);
    const label = document.createElement('span');
    label.textContent = t('workspace.loadPmLabel');
    button.append(label);
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      void (async () => {
        const outcome = await this.loadPmArtifact(entry, false);
        if (outcome !== 'deferred') this.markArtifact(entry);
      })();
    });
    return button;
  }

  private toggleDirectory(entry: WorkspaceEntry): void {
    if (this.expanded.has(entry.path)) {
      this.expanded.delete(entry.path);
      this.render();
      return;
    }
    this.expanded.add(entry.path);
    this.render();
    if (!this.listings.has(entry.path)) void this.load(entry.path);
  }

  private render(): void {
    if (!this.root) return;
    this.pathEl.textContent = this.workspace?.relativePath ?? 'workspaces/';
    const scrollTop = this.treeEl.scrollTop;
    this.treeEl.replaceChildren(this.renderDirectory('', 1));
    this.treeEl.scrollTop = scrollTop;

    const error = this.errors.get('');
    if (this.loadingRoot) {
      this.statusEl.textContent = t('workspace.loading');
      this.statusEl.dataset.kind = 'loading';
    } else if (error) {
      this.statusEl.textContent = t('workspace.error', { message: error });
      this.statusEl.dataset.kind = 'error';
    } else if (!this.listings.has('')) {
      this.statusEl.textContent = '';
      delete this.statusEl.dataset.kind;
    } else if ((this.listings.get('') ?? []).length === 0) {
      this.statusEl.textContent = t('workspace.empty');
      this.statusEl.dataset.kind = 'empty';
    } else if (this.truncated.has('')) {
      this.statusEl.textContent = t('workspace.truncated');
      this.statusEl.dataset.kind = 'warning';
    } else {
      this.statusEl.textContent = '';
      delete this.statusEl.dataset.kind;
    }
    this.refreshButton.disabled = this.loading.has('');
    this.refreshButton.setAttribute('aria-busy', this.loading.has('') ? 'true' : 'false');
  }

  private renderDirectory(directory: string, level: number): DocumentFragment {
    const fragment = document.createDocumentFragment();
    const entries = this.listings.get(directory);
    const error = this.errors.get(directory);
    if (!entries) {
      if (this.loading.has(directory)) {
        fragment.append(this.renderStatusRow(level, t('workspace.loading')));
      } else if (error) {
        fragment.append(this.renderStatusRow(level, t('workspace.error', { message: error })));
      }
      return fragment;
    }

    for (const entry of entries) {
      const isDirectory = entry.type === 'directory';
      const expanded = isDirectory && this.expanded.has(entry.path);
      const row = document.createElement(isDirectory ? 'button' : 'div');
      row.className = `workspace-row${isDirectory ? ' is-directory' : ''}${
        expanded ? ' is-expanded' : ''
      }`;
      row.dataset.workspacePath = entry.path;
      row.dataset.workspaceKind = entry.kind;
      row.dataset.workspaceType = entry.type;
      row.setAttribute('role', 'treeitem');
      row.setAttribute('aria-level', String(level));
      if (isDirectory) {
        (row as HTMLButtonElement).type = 'button';
        row.setAttribute('aria-expanded', expanded ? 'true' : 'false');
        row.title = t(expanded ? 'workspace.collapseFolder' : 'workspace.expandFolder', {
          name: entry.name,
        });
        row.addEventListener('click', () => this.toggleDirectory(entry));
      } else {
        row.tabIndex = -1;
        row.title = entry.name;
      }

      const caret = document.createElement('span');
      caret.className = 'workspace-row-caret';
      caret.setAttribute('aria-hidden', 'true');
      if (isDirectory) caret.innerHTML = icon('chevron');
      row.append(caret);
      row.append(makeIcon(isDirectory ? (expanded ? 'folderOpen' : 'folder') : 'file'));

      const name = document.createElement('span');
      name.className = 'workspace-row-name';
      name.textContent = entry.name;
      row.append(name);

      const meta = document.createElement('span');
      meta.className = 'workspace-row-meta';
      if (!isDirectory) {
        meta.textContent = formatBytes(entry.size);
        if (entry.modifiedMs) {
          row.title = `${entry.name} · ${new Date(entry.modifiedMs).toLocaleString()}`;
        }
      }
      row.append(meta);
      if (!isDirectory && entry.extension.toLowerCase() === 'json') {
        row.append(this.createPmLoadButton(entry));
      }
      fragment.append(row);

      if (expanded) {
        const group = document.createElement('div');
        group.className = 'workspace-children';
        group.setAttribute('role', 'group');
        group.append(this.renderDirectory(entry.path, level + 1));
        fragment.append(group);
      }
    }
    return fragment;
  }

  private renderStatusRow(level: number, message: string): HTMLElement {
    const row = document.createElement('div');
    row.className = 'workspace-status-row';
    row.setAttribute('role', 'treeitem');
    row.setAttribute('aria-level', String(level));
    row.textContent = message;
    return row;
  }
}