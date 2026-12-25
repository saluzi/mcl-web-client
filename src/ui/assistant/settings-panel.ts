/**
 * Left-dock settings tab for the optional assistant.
 *
 * This module is plain DOM (no React) on purpose: it is registered at startup
 * whether or not the assistant panel has ever been opened, so it must not pull
 * the assistant-ui chunk into the initial bundle.
 */
import { applyStaticTranslations, t } from '../i18n';
import { hydrateIcons } from '../icons';
import { fetchAssistantConfig, fetchAssistantModels } from './client';
import {
  MAX_ASSISTANT_SCAN_INTERVAL_SECONDS,
  MIN_ASSISTANT_SCAN_INTERVAL_SECONDS,
  assistantConfigUrl,
  getAssistantSettings,
  getAssistantWorkspace,
  getDefaultAssistantServiceUrl,
  isAssistantSameOrigin,
  normalizeAssistantServiceUrl,
  resetAssistantServiceUrl,
  setAssistantBackend,
  setAssistantDefaultModel,
  setAssistantEnabled,
  setAssistantInstructions,
  setAssistantScanAutoLoadPm,
  setAssistantScanDirectory,
  setAssistantScanEnabled,
  setAssistantScanIntervalSeconds,
  setAssistantModel,
  setAssistantServiceUrl,
  setAssistantWorkspace,
  setAssistantShowReasoning,
  setAssistantToken,
  startNewAssistantSession,
  subscribeAssistantSettings,
} from './settings';
import { isFilebrowserEnabled, listFilebrowserDirectories } from '../../filebrowser/client';
import type { AssistantCatalog } from './types';

export type AssistantSettingsToastKind = 'info' | 'error';

export interface AssistantSettingsPanelOptions {
  /** Switch the right dock to the assistant tab. */
  openAssistant: () => void;
  /** Run one workspace scan immediately (optional). */
  onScanNow?: () => void;
  onToast?: (message: string, kind?: AssistantSettingsToastKind) => void;
  onLog?: (message: string, level?: 'info' | 'warn' | 'error') => void;
}

type ConnectionState =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'online'; mock: boolean; model: string | null; provider: string | null; version: string | null }
  | { kind: 'offline'; message: string };

const PANEL_HTML = `
<div class="settings-form assistant-settings" data-assistant-settings>
  <div class="settings-toggle">
    <div class="settings-toggle-copy">
      <span class="settings-label" id="assistant-enabled-label" data-i18n="settings.assistantEnable">启用助手面板</span>
      <p class="settings-hint" data-i18n="settings.assistantEnableHint"></p>
    </div>
    <label class="settings-switch">
      <input id="assistant-enabled" type="checkbox" role="switch" aria-labelledby="assistant-enabled-label" />
      <span class="settings-switch-track" aria-hidden="true"></span>
    </label>
  </div>

  <label class="settings-label" for="assistant-backend" data-i18n="settings.assistantBackend">助手后端</label>
  <div class="settings-timeout-row">
    <select
      class="settings-input"
      id="assistant-backend"
      data-i18n-aria="settings.assistantBackend"
    ></select>
  </div>
  <p class="settings-hint" id="assistant-backend-hint" role="status" aria-live="polite"></p>

  <label class="settings-label" for="assistant-default-model" data-i18n="settings.assistantDefaultModel">默认模型</label>
  <div class="settings-timeout-row">
    <select
      class="settings-input"
      id="assistant-default-model"
      data-i18n-aria="settings.assistantDefaultModel"
    ></select>
    <button
      class="panel-action"
      id="btn-refresh-assistant-models"
      type="button"
      data-i18n="settings.assistantModelsRefresh"
    >刷新模型列表</button>
  </div>
  <p class="settings-hint" id="assistant-models-hint" role="status" aria-live="polite"></p>

  <div id="assistant-workspace-section" hidden>
    <label class="settings-label" for="assistant-workspace" data-i18n="settings.assistantWorkspace">助手工作目录</label>
    <div class="settings-timeout-row">
      <select
        class="settings-input"
        id="assistant-workspace"
        data-i18n-aria="settings.assistantWorkspace"
      ></select>
      <button
        class="panel-action"
        id="btn-refresh-assistant-workspace"
        type="button"
        data-i18n="settings.assistantWorkspaceRefresh"
      >刷新目录</button>
    </div>
    <p class="settings-hint" id="assistant-workspace-hint" role="status" aria-live="polite"></p>
  </div>

  <div data-assistant-remote-settings>
  <label class="settings-label" for="assistant-service-url" data-i18n="settings.assistantService">助手桥接服务地址</label>
  <input
    class="settings-input"
    id="assistant-service-url"
    type="text"
    inputmode="url"
    autocomplete="off"
    spellcheck="false"
    data-i18n-aria="settings.assistantService"
  />
  <div class="settings-actions">
    <button class="panel-action primary" id="btn-save-assistant-url" type="button" data-i18n="settings.save">保存</button>
    <button class="panel-action" id="btn-reset-assistant-url" type="button" data-i18n="settings.reset">恢复默认</button>
  </div>
  <p class="settings-hint" id="assistant-service-hint"></p>

  <label class="settings-label" for="assistant-token" data-i18n="settings.assistantToken">访问令牌（可选）</label>
  <div class="settings-timeout-row">
    <input
      class="settings-input"
      id="assistant-token"
      type="password"
      autocomplete="off"
      spellcheck="false"
      data-i18n-aria="settings.assistantToken"
    />
    <button class="panel-action primary" id="btn-save-assistant-token" type="button" data-i18n="settings.save">保存</button>
  </div>
  <p class="settings-hint" data-i18n="settings.assistantTokenHint"></p>
  </div>
  <p class="settings-hint" id="assistant-same-origin-hint" hidden data-i18n="settings.assistantSameOrigin"></p>

  <label class="settings-label" for="assistant-instructions" data-i18n="settings.assistantInstructions">附加指令</label>
  <textarea
    class="settings-input assistant-settings-textarea"
    id="assistant-instructions"
    rows="4"
    spellcheck="false"
    data-i18n-aria="settings.assistantInstructions"
  ></textarea>
  <div class="settings-actions">
    <button class="panel-action primary" id="btn-save-assistant-instructions" type="button" data-i18n="settings.save">保存</button>
  </div>
  <p class="settings-hint" data-i18n="settings.assistantInstructionsHint"></p>

  <div class="settings-toggle">
    <div class="settings-toggle-copy">
      <span class="settings-label" id="assistant-reasoning-label" data-i18n="settings.assistantShowReasoning">显示思考过程</span>
      <p class="settings-hint" data-i18n="settings.assistantShowReasoningHint"></p>
    </div>
    <label class="settings-switch">
      <input id="assistant-show-reasoning" type="checkbox" role="switch" aria-labelledby="assistant-reasoning-label" />
      <span class="settings-switch-track" aria-hidden="true"></span>
    </label>
  </div>

  <span class="settings-label" data-i18n="settings.assistantScan">工作区扫描</span>
  <p class="settings-hint" data-i18n="settings.assistantScanHint"></p>

  <div class="settings-toggle">
    <div class="settings-toggle-copy">
      <span class="settings-label" id="assistant-scan-enabled-label" data-i18n="settings.assistantScanEnable">启用定期扫描</span>
      <p class="settings-hint" data-i18n="settings.assistantScanEnableHint"></p>
    </div>
    <label class="settings-switch">
      <input id="assistant-scan-enabled" type="checkbox" role="switch" aria-labelledby="assistant-scan-enabled-label" />
      <span class="settings-switch-track" aria-hidden="true"></span>
    </label>
  </div>

  <label class="settings-label" for="assistant-scan-directory" data-i18n="settings.assistantScanDirectory">扫描目录</label>
  <div class="settings-timeout-row">
    <input
      class="settings-input"
      id="assistant-scan-directory"
      type="text"
      autocomplete="off"
      spellcheck="false"
      data-i18n-aria="settings.assistantScanDirectory"
    />
    <button class="panel-action primary" id="btn-save-assistant-scan" type="button" data-i18n="settings.save">保存</button>
  </div>

  <label class="settings-label" for="assistant-scan-interval" data-i18n="settings.assistantScanInterval">扫描间隔（秒）</label>
  <div class="settings-timeout-row">
    <input
      class="settings-input"
      id="assistant-scan-interval"
      type="number"
      min="5"
      max="3600"
      step="5"
      inputmode="numeric"
      data-i18n-aria="settings.assistantScanInterval"
    />
    <button class="panel-action" id="btn-scan-now" type="button" data-i18n="settings.assistantScanNow">立即扫描</button>
  </div>
  <p class="settings-hint" id="assistant-scan-hint" role="status" aria-live="polite"></p>

  <div class="settings-toggle">
    <div class="settings-toggle-copy">
      <span class="settings-label" id="assistant-scan-autoload-label" data-i18n="settings.assistantScanAutoLoad">自动加载 PM 节点</span>
      <p class="settings-hint" data-i18n="settings.assistantScanAutoLoadHint"></p>
    </div>
    <label class="settings-switch">
      <input id="assistant-scan-autoload" type="checkbox" role="switch" aria-labelledby="assistant-scan-autoload-label" />
      <span class="settings-switch-track" aria-hidden="true"></span>
    </label>
  </div>

  <div class="settings-actions assistant-settings-cta">
    <button class="panel-action primary" id="btn-test-assistant" type="button" data-i18n="settings.assistantTest">测试连接</button>
    <button class="panel-action" id="btn-open-assistant" type="button" data-i18n="settings.assistantOpen">打开助手面板</button>
    <button class="panel-action" id="btn-new-assistant-session" type="button" data-i18n="settings.assistantNewSession">开始新对话</button>
  </div>
  <p class="settings-hint" id="assistant-test-status" role="status" aria-live="polite"></p>

  <div class="assistant-settings-server">
    <span class="settings-label" data-i18n="settings.assistantServer">服务信息</span>
    <p class="settings-hint" id="assistant-server-line" data-i18n="settings.assistantServerUnavailable">尚未连接</p>
  </div>

  <p class="settings-note assistant-settings-note">
    <span class="settings-label" data-i18n="settings.assistantStartup">启动选项</span>
    <span data-i18n="settings.assistantStartupHint"></span>
  </p>
  <p class="settings-note" data-i18n="settings.assistantDshNote"></p>
  <p class="settings-note" data-i18n="settings.localNote"></p>
</div>
`;

/** Encode a provider/model pair as an option value. */
function encodeModelOption(provider: string, model: string): string {
  return `${encodeURIComponent(provider)}/${encodeURIComponent(model)}`;
}

function decodeModelOption(value: string): { provider: string; model: string } | null {
  const slash = value.indexOf('/');
  if (slash < 0) return null;
  try {
    const provider = decodeURIComponent(value.slice(0, slash));
    const model = decodeURIComponent(value.slice(slash + 1));
    return provider && model ? { provider, model } : null;
  } catch {
    return null;
  }
}

function requireElement<T extends Element>(root: ParentNode, selector: string): T {
  const element = root.querySelector<T>(selector);
  if (!element) throw new Error(`Missing assistant settings element: ${selector}`);
  return element;
}

export class AssistantSettingsPanel {
  private readonly options: AssistantSettingsPanelOptions;
  private root: HTMLElement | null = null;
  private connection: ConnectionState = { kind: 'idle' };
  private unsubscribeSettings: (() => void) | null = null;
  private testAbort: AbortController | null = null;
  private modelsAbort: AbortController | null = null;
  private visibilityObserver: IntersectionObserver | null = null;
  private catalog: AssistantCatalog | null = null;
  private catalogLoading = false;
  private catalogError: string | null = null;

  private enabledInput!: HTMLInputElement;
  private urlInput!: HTMLInputElement;
  private tokenInput!: HTMLInputElement;
  private instructionsInput!: HTMLTextAreaElement;
  private reasoningInput!: HTMLInputElement;
  private scanEnabledInput!: HTMLInputElement;
  private scanDirectoryInput!: HTMLInputElement;
  private scanIntervalInput!: HTMLInputElement;
  private scanAutoLoadInput!: HTMLInputElement;
  private scanHint!: HTMLElement;
  private defaultModelSelect!: HTMLSelectElement;
  private backendSelect!: HTMLSelectElement;
  private backendHint!: HTMLElement;
  private modelsHint!: HTMLElement;
  private refreshModelsButton!: HTMLButtonElement;
  private serviceHint!: HTMLElement;
  private testStatus!: HTMLElement;
  private serverLine!: HTMLElement;
  private workspaceSection!: HTMLElement;
  private workspaceSelect!: HTMLSelectElement;
  private workspaceRefresh!: HTMLButtonElement;
  private workspaceHint!: HTMLElement;
  private remoteSettings!: HTMLElement;
  private sameOriginHint!: HTMLElement;
  private workspaceLoading = false;
  private workspaceError: string | null = null;
  private workspaceDirectories: Array<{ path: string; name: string; depth: number }> = [];

  constructor(options: AssistantSettingsPanelOptions) {
    this.options = options;
  }

  /** Build the settings form inside a dock panel body. */
  mount(container: HTMLElement): void {
    if (this.root) return;
    container.innerHTML = PANEL_HTML;
    const root = container.querySelector<HTMLElement>('[data-assistant-settings]');
    if (!root) throw new Error('Could not build the assistant settings panel');
    this.root = root;

    this.enabledInput = requireElement(root, '#assistant-enabled');
    this.urlInput = requireElement(root, '#assistant-service-url');
    this.tokenInput = requireElement(root, '#assistant-token');
    this.instructionsInput = requireElement(root, '#assistant-instructions');
    this.reasoningInput = requireElement(root, '#assistant-show-reasoning');
    this.scanEnabledInput = requireElement(root, '#assistant-scan-enabled');
    this.scanDirectoryInput = requireElement(root, '#assistant-scan-directory');
    this.scanIntervalInput = requireElement(root, '#assistant-scan-interval');
    this.scanAutoLoadInput = requireElement(root, '#assistant-scan-autoload');
    this.scanHint = requireElement(root, '#assistant-scan-hint');
    this.scanIntervalInput.min = String(MIN_ASSISTANT_SCAN_INTERVAL_SECONDS);
    this.scanIntervalInput.max = String(MAX_ASSISTANT_SCAN_INTERVAL_SECONDS);
    this.defaultModelSelect = requireElement(root, '#assistant-default-model');
    this.backendSelect = requireElement(root, '#assistant-backend');
    this.backendHint = requireElement(root, '#assistant-backend-hint');
    this.modelsHint = requireElement(root, '#assistant-models-hint');
    this.refreshModelsButton = requireElement(root, '#btn-refresh-assistant-models');
    this.serviceHint = requireElement(root, '#assistant-service-hint');
    this.testStatus = requireElement(root, '#assistant-test-status');
    this.serverLine = requireElement(root, '#assistant-server-line');
    this.workspaceSection = requireElement(root, '#assistant-workspace-section');
    this.workspaceSelect = requireElement(root, '#assistant-workspace');
    this.workspaceRefresh = requireElement(root, '#btn-refresh-assistant-workspace');
    this.workspaceHint = requireElement(root, '#assistant-workspace-hint');
    this.remoteSettings = requireElement(root, '[data-assistant-remote-settings]');
    this.sameOriginHint = requireElement(root, '#assistant-same-origin-hint');
    this.workspaceSection.hidden = !isFilebrowserEnabled();
    const sameOrigin = isAssistantSameOrigin();
    this.remoteSettings.hidden = sameOrigin;
    this.sameOriginHint.hidden = !sameOrigin;
    this.workspaceSelect.addEventListener('change', () => {
      try {
        const value = setAssistantWorkspace(this.workspaceSelect.value);
        this.options.onToast?.(t('toast.assistantWorkspaceSaved'));
        this.options.onLog?.(
          value ? `Assistant workspace set to "${value}"` : 'Assistant workspace reset to the user root',
        );
        this.renderWorkspaceHint();
      } catch (error) {
        this.options.onToast?.(
          t('toast.assistantWorkspaceInvalid', {
            message: error instanceof Error ? error.message : String(error),
          }),
          'error',
        );
      }
    });
    this.workspaceRefresh.addEventListener('click', () => {
      void this.loadWorkspaceDirectories(true);
    });

    this.bindEvents();
    this.refresh();
    applyStaticTranslations(root);
    hydrateIcons(root);

    this.unsubscribeSettings = subscribeAssistantSettings(() => this.refresh());

    // Read the provider list only once the settings tab is actually visible:
    // discovery asks DSH for its own composed profile, which is worth avoiding
    // for users who never open this page.
    if (typeof IntersectionObserver !== 'undefined') {
      this.visibilityObserver = new IntersectionObserver((entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        this.visibilityObserver?.disconnect();
        this.visibilityObserver = null;
        void this.loadModels(false);
      });
      this.visibilityObserver.observe(root);
    } else {
      void this.loadModels(false);
      if (isFilebrowserEnabled()) void this.loadWorkspaceDirectories(false);
    }
    if (isFilebrowserEnabled() && typeof IntersectionObserver !== 'undefined') {
      const observer = new IntersectionObserver((entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        void this.loadWorkspaceDirectories(false);
      });
      observer.observe(this.workspaceSection);
    } else if (isFilebrowserEnabled()) {
      void this.loadWorkspaceDirectories(false);
    }
  }

  /** The panel body element, once mounted. */
  get element(): HTMLElement | null {
    return this.root;
  }

  /** Re-apply translations after a language switch. */
  refreshLanguage(): void {
    if (!this.root) return;
    applyStaticTranslations(this.root);
    this.renderConnection();
    this.refreshServiceHint();
    this.refreshScanHint();
    this.renderBackendOptions();
    this.renderModelOptions();
    this.renderWorkspaceOptions();
  }

  /** Re-read every persisted value (settings changed in this or another tab). */
  refresh(): void {
    if (!this.root) return;
    const settings = getAssistantSettings();
    if (document.activeElement !== this.enabledInput) {
      this.enabledInput.checked = settings.enabled;
    }
    if (document.activeElement !== this.urlInput) {
      this.urlInput.value = settings.serviceUrl;
    }
    if (document.activeElement !== this.tokenInput) {
      this.tokenInput.value = settings.token;
    }
    if (document.activeElement !== this.instructionsInput) {
      this.instructionsInput.value = settings.instructions;
    }
    if (document.activeElement !== this.reasoningInput) {
      this.reasoningInput.checked = settings.showReasoning;
    }
    if (document.activeElement !== this.scanEnabledInput) {
      this.scanEnabledInput.checked = settings.scanEnabled;
    }
    if (document.activeElement !== this.scanDirectoryInput) {
      this.scanDirectoryInput.value = settings.scanDirectory;
    }
    if (document.activeElement !== this.scanIntervalInput) {
      this.scanIntervalInput.value = String(settings.scanIntervalSeconds);
    }
    if (document.activeElement !== this.scanAutoLoadInput) {
      this.scanAutoLoadInput.checked = settings.scanAutoLoadPm;
    }
    this.refreshScanHint();
    this.renderBackendOptions();
    this.renderModelOptions();
    this.refreshServiceHint();
    this.renderWorkspaceOptions();
  }

  /** Provider routes and models as read from the bridge, or null. */
  getCatalog(): AssistantCatalog | null {
    return this.catalog;
  }

  dispose(): void {
    this.unsubscribeSettings?.();
    this.unsubscribeSettings = null;
    this.testAbort?.abort();
    this.testAbort = null;
    this.modelsAbort?.abort();
    this.modelsAbort = null;
    this.visibilityObserver?.disconnect();
    this.visibilityObserver = null;
    this.root = null;
  }

  private bindEvents(): void {
    this.enabledInput.addEventListener('change', () => {
      const enabled = this.enabledInput.checked;
      setAssistantEnabled(enabled);
      this.options.onToast?.(t(enabled ? 'toast.assistantEnabled' : 'toast.assistantDisabled'));
      this.options.onLog?.(
        `Assistant panel ${enabled ? 'enabled' : 'disabled'}`,
        enabled ? 'info' : 'warn',
      );
    });

    this.reasoningInput.addEventListener('change', () => {
      const enabled = this.reasoningInput.checked;
      setAssistantShowReasoning(enabled);
      this.options.onToast?.(
        t(enabled ? 'toast.assistantReasoningOn' : 'toast.assistantReasoningOff'),
      );
    });

    this.scanEnabledInput.addEventListener('change', () => {
      const enabled = this.scanEnabledInput.checked;
      setAssistantScanEnabled(enabled);
      this.options.onToast?.(
        t(enabled ? 'toast.assistantScanEnabled' : 'toast.assistantScanDisabled'),
      );
      this.options.onLog?.(`Workspace scanning ${enabled ? 'enabled' : 'disabled'}`);
    });

    this.scanAutoLoadInput.addEventListener('change', () => {
      const enabled = this.scanAutoLoadInput.checked;
      setAssistantScanAutoLoadPm(enabled);
      this.options.onToast?.(
        t(enabled ? 'toast.assistantScanAutoLoadOn' : 'toast.assistantScanAutoLoadOff'),
      );
      this.options.onLog?.(`Workspace scan auto-load ${enabled ? 'enabled' : 'disabled'}`);
    });

    requireElement(this.root!, '#btn-save-assistant-scan').addEventListener('click', () => {
      this.saveScanSettings();
    });
    for (const input of [this.scanDirectoryInput, this.scanIntervalInput]) {
      input.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        this.saveScanSettings();
      });
    }
    requireElement(this.root!, '#btn-scan-now').addEventListener('click', () => {
      if (!this.options.onScanNow) return;
      this.options.onScanNow();
      this.options.onToast?.(t('toast.assistantScanStarted'));
    });

    requireElement(this.root!, '#btn-save-assistant-url').addEventListener('click', () => {
      this.saveUrl();
    });
    this.urlInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        this.saveUrl();
      }
    });
    requireElement(this.root!, '#btn-reset-assistant-url').addEventListener('click', () => {
      const value = resetAssistantServiceUrl();
      this.urlInput.value = value;
      this.connection = { kind: 'idle' };
      this.renderConnection();
      this.refreshServiceHint();
      this.resetCatalog();
      this.options.onToast?.(t('toast.assistantUrlReset'));
      this.options.onLog?.(`Assistant service URL reset to ${value}`);
    });

    requireElement(this.root!, '#btn-save-assistant-token').addEventListener('click', () => {
      setAssistantToken(this.tokenInput.value);
      this.tokenInput.value = getAssistantSettings().token;
      this.resetCatalog();
      this.options.onToast?.(t('toast.assistantTokenSaved'));
      this.options.onLog?.('Assistant access token saved');
    });

    requireElement(this.root!, '#btn-save-assistant-instructions').addEventListener(
      'click',
      () => {
        setAssistantInstructions(this.instructionsInput.value);
        this.options.onToast?.(t('toast.assistantInstructionsSaved'));
        this.options.onLog?.('Assistant extra instructions saved');
      },
    );

    this.backendSelect.addEventListener('change', () => {
      const backend = this.backendSelect.value;
      const label =
        (backend &&
          this.catalog?.backends?.find((entry) => entry.id === backend)?.label) ||
        (backend || t('settings.assistantBackendAuto'));
      // Model/provider ids are backend-specific; clear the per-chat and
      // default selections when switching so the new backend starts cleanly.
      setAssistantDefaultModel('', '');
      setAssistantModel('', '');
      setAssistantBackend(backend);
      this.catalog = null;
      this.catalogError = null;
      this.catalogLoading = false;
      this.renderModelOptions();
      this.options.onToast?.(t('toast.assistantBackendSaved', { backend: label }));
      this.options.onLog?.(
        `Assistant backend set to ${backend || 'server default'}`,
      );
      void this.loadModels(true);
    });

    this.defaultModelSelect.addEventListener('change', () => {
      const selection = decodeModelOption(this.defaultModelSelect.value);
      if (!selection) {
        setAssistantDefaultModel('', '');
        this.options.onToast?.(t('toast.assistantDefaultModelSaved'));
        this.options.onLog?.('Assistant default model reset to the server default');
        return;
      }
      setAssistantDefaultModel(selection.provider, selection.model);
      this.options.onToast?.(t('toast.assistantDefaultModelSaved'));
      this.options.onLog?.(
        `Assistant default model set to ${selection.provider}/${selection.model}`,
      );
    });
    this.refreshModelsButton.addEventListener('click', () => {
      void this.loadModels(true);
    });

    requireElement(this.root!, '#btn-test-assistant').addEventListener('click', () => {
      void this.testConnection();
    });

    requireElement(this.root!, '#btn-open-assistant').addEventListener('click', () => {
      this.options.openAssistant();
    });

    requireElement(this.root!, '#btn-new-assistant-session').addEventListener('click', () => {
      startNewAssistantSession();
      this.options.onToast?.(t('toast.assistantSessionReset'));
      this.options.onLog?.('Started a new assistant conversation');
    });
  }

  /** Current assistant workspace selection (File Browser mode only). */
  getWorkspace(): string {
    return this.workspaceSelect?.value ?? getAssistantWorkspace();
  }

  private async loadWorkspaceDirectories(force: boolean): Promise<void> {
    if (!isFilebrowserEnabled() || this.workspaceLoading) return;
    if (!force && this.workspaceDirectories.length > 0) return;
    this.workspaceLoading = true;
    this.workspaceError = null;
    this.renderWorkspaceOptions();
    try {
      const listing = await listFilebrowserDirectories();
      this.workspaceDirectories = listing.directories;
    } catch (error) {
      this.workspaceError = error instanceof Error ? error.message : String(error);
    } finally {
      this.workspaceLoading = false;
      this.renderWorkspaceOptions();
    }
  }

  private renderWorkspaceOptions(): void {
    if (!this.root || !isFilebrowserEnabled()) return;
    const stored = getAssistantWorkspace();
    const fragment = document.createDocumentFragment();
    const rootOption = document.createElement('option');
    rootOption.value = '';
    rootOption.textContent = t('settings.assistantWorkspaceRoot');
    fragment.append(rootOption);
    let storedListed = stored === '';
    for (const directory of this.workspaceDirectories) {
      const option = document.createElement('option');
      option.value = directory.path;
      option.textContent = `${'— '.repeat(Math.max(0, directory.depth - 1))}${directory.name}`;
      fragment.append(option);
      if (directory.path === stored) storedListed = true;
    }
    if (stored && !storedListed) {
      const option = document.createElement('option');
      option.value = stored;
      option.textContent = stored;
      fragment.append(option);
    }
    this.workspaceSelect.replaceChildren(fragment);
    this.workspaceSelect.value = stored;
    this.workspaceSelect.disabled = this.workspaceLoading;
    this.workspaceRefresh.disabled = this.workspaceLoading;
    this.workspaceHint.textContent = this.workspaceLoading
      ? t('settings.assistantWorkspaceLoading')
      : this.workspaceError
        ? t('settings.assistantWorkspaceError', { message: this.workspaceError })
        : t('settings.assistantWorkspaceHint');
  }

  private renderWorkspaceHint(): void {
    this.renderWorkspaceOptions();
  }

  /**
 * Ask the bridge for the provider routes configured in DSH's profile. This is
 * a read-only discovery: the UI can switch between routes and models, but
 * adding, editing or removing them stays a manual `cordis.patch.yml` change.
 */
private async loadModels(force: boolean): Promise<void> {
  if (!this.root) return;
  this.modelsAbort?.abort();
  const controller = new AbortController();
  this.modelsAbort = controller;
  this.catalogLoading = true;
  this.renderModelOptions();
  try {
    const catalog = await fetchAssistantModels(
      getAssistantSettings(),
      controller.signal,
      force,
    );
    if (controller.signal.aborted) return;
    this.catalog = catalog;
    this.catalogError = catalog.error;
  } catch (error) {
    if (controller.signal.aborted) return;
    this.catalog = null;
    this.catalogError = error instanceof Error ? error.message : String(error);
  } finally {
    if (this.modelsAbort === controller) {
      this.modelsAbort = null;
      this.catalogLoading = false;
      this.renderModelOptions();
    }
  }
}

/** Forget a catalog read from a previous bridge address or token. */
private resetCatalog(): void {
  this.modelsAbort?.abort();
  this.modelsAbort = null;
  this.catalog = null;
  this.catalogError = null;
  this.catalogLoading = false;
  this.renderModelOptions();
  void this.loadModels(false);
}

private renderBackendOptions(): void {
  if (!this.root) return;
  const settings = getAssistantSettings();
  const catalog = this.catalog;
  const backends =
    catalog?.backends && catalog.backends.length > 0
      ? catalog.backends
      : catalog?.backend
        ? [{ id: catalog.backend, label: catalog.backend }]
        : [];
  const serverDefault = catalog?.backend ?? '';
  const labelFor = (id: string): string =>
    backends.find((entry) => entry.id === id)?.label ?? id;
  const fragment = document.createDocumentFragment();
  const auto = document.createElement('option');
  auto.value = '';
  auto.textContent = serverDefault
    ? t('settings.assistantBackendAutoNamed', { backend: labelFor(serverDefault) })
    : t('settings.assistantBackendAuto');
  fragment.append(auto);
  for (const backend of backends) {
    const option = document.createElement('option');
    option.value = backend.id;
    option.textContent = backend.label;
    fragment.append(option);
  }
  const stored = settings.backend;
  if (stored && !backends.some((entry) => entry.id === stored)) {
    const option = document.createElement('option');
    option.value = stored;
    option.textContent = stored;
    fragment.append(option);
  }
  this.backendSelect.replaceChildren(fragment);
  this.backendSelect.value = stored;
  this.backendSelect.disabled = this.catalogLoading;
  if (this.catalogLoading) {
    this.backendHint.textContent = t('settings.assistantBackendLoading');
    return;
  }
  const effective = stored || serverDefault;
  this.backendHint.textContent = effective
    ? t('settings.assistantBackendCurrent', { backend: labelFor(effective) })
    : t('settings.assistantBackendHint');
}

private renderModelOptions(): void {
  if (!this.root) return;
  this.renderBackendOptions();
  const settings = getAssistantSettings();
  const catalog = this.catalog;
  const storedProvider = settings.defaultProvider;
  const storedModel = settings.defaultModel;
  let storedListed = !storedProvider || !storedModel;

  const fragment = document.createDocumentFragment();
  const auto = document.createElement('option');
  auto.value = '';
  auto.textContent = t('settings.assistantDefaultModelAuto');
  fragment.append(auto);

  for (const provider of catalog?.providers ?? []) {
    if (!provider.models.length) continue;
    const group = document.createElement('optgroup');
    group.label = provider.label;
    for (const model of provider.models) {
      const option = document.createElement('option');
      option.value = encodeModelOption(provider.id, model.id);
      option.textContent =
        model.label === model.id ? model.id : `${model.label} (${model.id})`;
      group.append(option);
      if (provider.id === storedProvider && model.id === storedModel) storedListed = true;
    }
    fragment.append(group);
  }

  // A model removed from the profile stays visible until the user picks
  // another one, instead of silently snapping back to "server default".
  if (storedProvider && storedModel && !storedListed) {
    const option = document.createElement('option');
    option.value = encodeModelOption(storedProvider, storedModel);
    option.textContent = `${storedProvider} / ${storedModel}`;
    fragment.append(option);
  }

  this.defaultModelSelect.replaceChildren(fragment);
  this.defaultModelSelect.value =
    storedProvider && storedModel ? encodeModelOption(storedProvider, storedModel) : '';

  const hasChoices = Boolean(
    catalog?.providers.some((provider) => provider.models.length > 0),
  );
  this.defaultModelSelect.disabled = this.catalogLoading || !hasChoices;
  this.refreshModelsButton.disabled = this.catalogLoading;

  if (this.catalogLoading) {
    this.modelsHint.textContent = t('settings.assistantModelsLoading');
    return;
  }
  if (this.catalogError) {
    this.modelsHint.textContent = t('settings.assistantModelsUnavailable', {
      message: this.catalogError,
    });
    return;
  }
  if (catalog && !hasChoices) {
    this.modelsHint.textContent = t('settings.assistantModelsEmpty');
    return;
  }
  const source =
    catalog?.source === 'mock'
      ? t('assistant.mock')
      : catalog?.source === 'dsh'
        ? 'server'
        : catalog?.source === 'claude'
          ? 'Claude Code'
          : catalog?.source;
  this.modelsHint.textContent = source
    ? `${t('settings.assistantModelsSource', { source })} · ${t('settings.assistantDefaultModelHint')}`
    : t('settings.assistantDefaultModelHint');
}

private saveUrl(): void {
    try {
      const normalized = setAssistantServiceUrl(this.urlInput.value);
      this.urlInput.value = normalized;
      this.connection = { kind: 'idle' };
      this.renderConnection();
      this.refreshServiceHint();
      this.resetCatalog();
      this.options.onToast?.(t('toast.assistantUrlSaved'));
      this.options.onLog?.(`Assistant service URL saved: ${normalized}`);
    } catch (error) {
      this.options.onToast?.(
        t('settings.assistantOffline', { message: error instanceof Error ? error.message : String(error) }),
        'error',
      );
      this.options.onLog?.(
        `Rejected assistant service URL: ${error instanceof Error ? error.message : String(error)}`,
        'warn',
      );
    }
  }

  private saveScanSettings(): void {
    try {
      // Read both fields before the first notify: persisting the directory
      // re-renders this form and would otherwise overwrite the interval.
      const directoryValue = this.scanDirectoryInput.value;
      const intervalValue = this.scanIntervalInput.value;
      const directory = setAssistantScanDirectory(directoryValue);
      const seconds = setAssistantScanIntervalSeconds(intervalValue);
      this.scanDirectoryInput.value = directory;
      this.scanIntervalInput.value = String(seconds);
      this.refreshScanHint();
      this.options.onToast?.(t('toast.assistantScanSaved', { directory, seconds }));
      this.options.onLog?.(`Workspace scan set to "${directory}/" every ${seconds}s`);
    } catch (error) {
      this.refresh();
      this.options.onToast?.(t('toast.assistantScanInvalid'), 'error');
      this.options.onLog?.(
        `Rejected workspace scan settings: ${error instanceof Error ? error.message : String(error)}`,
        'warn',
      );
    }
  }

  private refreshScanHint(): void {
    if (!this.root) return;
    const settings = getAssistantSettings();
    this.scanHint.textContent = t(
      settings.scanEnabled ? 'settings.assistantScanCurrent' : 'settings.assistantScanOff',
      {
        directory: settings.scanDirectory,
        seconds: settings.scanIntervalSeconds,
        min: MIN_ASSISTANT_SCAN_INTERVAL_SECONDS,
        max: MAX_ASSISTANT_SCAN_INTERVAL_SECONDS,
      },
    );
  }

  private refreshServiceHint(): void {
    if (!this.root) return;
    const settings = getAssistantSettings();
    this.serviceHint.textContent = t('settings.assistantCurrentEndpoint', {
      endpoint: assistantConfigUrl(settings),
    });
    const fallback = getDefaultAssistantServiceUrl();
    this.urlInput.placeholder = fallback;
    this.urlInput.title = settings.serviceUrl;
  }

  private async testConnection(): Promise<void> {
    this.testAbort?.abort();
    const controller = new AbortController();
    this.testAbort = controller;
    this.connection = { kind: 'checking' };
    this.renderConnection();
    try {
      const config = await fetchAssistantConfig(getAssistantSettings(), controller.signal);
      if (controller.signal.aborted) return;
      this.connection = {
        kind: 'online',
        mock: config.mock,
        model: config.model,
        provider: config.provider,
        version: config.version,
      };
      this.renderConnection();
      this.options.onToast?.(t('toast.assistantTestOk'));
      this.options.onLog?.(
        `Assistant bridge online (${config.mock ? 'mock' : config.model ?? 'unknown model'})`,
      );
    } catch (error) {
      if (controller.signal.aborted) return;
      const message = error instanceof Error ? error.message : String(error);
      this.connection = { kind: 'offline', message };
      this.renderConnection();
      this.options.onToast?.(
        t('settings.assistantOffline', { message }),
        'error',
      );
      this.options.onLog?.(`Assistant bridge unreachable: ${message}`, 'warn');
    } finally {
      if (this.testAbort === controller) this.testAbort = null;
    }
  }

  private renderConnection(): void {
    if (!this.root) return;
    const state = this.connection;
    let statusText = '';
    let serverText = t('settings.assistantServerUnavailable');
    this.testStatus.dataset.state = state.kind;

    if (state.kind === 'checking') {
      statusText = t('settings.assistantChecking');
      this.serverLine.textContent = serverText;
      this.testStatus.textContent = statusText;
      return;
    }
    if (state.kind === 'online') {
      statusText = state.mock
        ? t('settings.assistantOnlineMock')
        : t('settings.assistantOnline', {
            model: state.model ?? '—',
            provider: state.provider ?? '—',
          });
      serverText = t('settings.assistantServerLine', {
        service: 'mcl-assistant-bridge',
        version: state.version ?? '—',
        model: state.model ?? '—',
        mode: state.mock
          ? t('settings.assistantServerMock')
          : t('settings.assistantServerLive'),
      });
    } else if (state.kind === 'offline') {
      statusText = t('settings.assistantOffline', { message: state.message });
    }

    this.serverLine.textContent = serverText;
    this.testStatus.textContent = statusText;
  }
}

/** Exposed for tests: the URL the panel would normalise a value to. */
export function normalizeAssistantUrlForSettings(value: string): string {
  return normalizeAssistantServiceUrl(value);
}