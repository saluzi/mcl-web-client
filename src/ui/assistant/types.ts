/**
 * Shared, framework-free types for the optional assistant panel.
 *
 * `App` imports only this module, so the React/assistant-ui code (and its CSS)
 * stays in a lazily loaded chunk that is fetched the first time the assistant
 * tab becomes visible.
 */
import type { AssistantSettings } from './settings';

export type AssistantConnectionStatus = 'idle' | 'checking' | 'online' | 'offline';

/** One selectable model on a provider route. */
export interface AssistantModel {
  id: string;
  label: string;
}

/** A provider route configured in DSH's own profile. */
export interface AssistantProvider {
  id: string;
  label: string;
  models: AssistantModel[];
}

/** One selectable assistant backend (e.g. DSH or Claude Code). */
export interface AssistantBackendInfo {
  id: string;
  label: string;
  description?: string;
}

export interface AssistantCatalog {
  providers: AssistantProvider[];
  default: { provider: string; model: string };
  /** `dsh`/`claude` when read from the backend, `mock`/`fallback` otherwise. */
  source: string;
  error: string | null;
  /** Backend this catalog belongs to (e.g. "dsh", "claude", "mock"). */
  backend: string;
  /** All backends the bridge can serve. */
  backends: AssistantBackendInfo[];
}

export interface AssistantRoute {
  provider: string;
  model: string;
}

/** Resolve the route a request should use from settings and the catalog. */
export function resolveAssistantRoute(
  settings: AssistantSettings,
  catalog: AssistantCatalog | null,
): AssistantRoute | null {
  const known = catalog
    ? (provider: string) => catalog.providers.some((entry) => entry.id === provider)
    : null;
  if (settings.provider && settings.model) {
    // A route removed from the profile falls back to the catalog default
    // rather than being sent to the bridge only to fail there.
    if (!known || known(settings.provider)) {
      return { provider: settings.provider, model: settings.model };
    }
  }
  if (settings.defaultProvider && settings.defaultModel) {
    if (!known || known(settings.defaultProvider)) {
      return { provider: settings.defaultProvider, model: settings.defaultModel };
    }
  }
  if (catalog && catalog.default.provider && catalog.default.model) {
    return { ...catalog.default };
  }
  return null;
}

export interface AssistantRuntimeState {
  /** The React panel has been created (its chunk loaded). */
  mounted: boolean;
  enabled: boolean;
  sessionId: string;
  connection: AssistantConnectionStatus;
  model: string | null;
  provider: string | null;
  mock: boolean;
  /** Last transport/stream error surfaced by the runtime, if any. */
  error: string | null;
  isRunning: boolean;
  messageCount: number;
  userMessageCount: number;
  assistantMessageCount: number;
  toolCallCount: number;
  agentCount: number;
  lastAssistantText: string;
}

export type AssistantUiEvent =
  | {
      type: 'status';
      connection: AssistantConnectionStatus;
      detail: string;
      model: string | null;
      provider: string | null;
      mock: boolean;
    }
  | { type: 'error'; message: string }
  | { type: 'session'; sessionId: string };

/** One existing workspace file chosen for chat context (no upload). */
export interface WorkspaceReferenceSelection {
  path: string;
  name: string;
  size?: number;
  extension?: string;
  kind?: string;
}

export interface AssistantPanelOptions {
  /** Diagnostics forwarded to the activity log. */
  onEvent?: (event: AssistantUiEvent) => void;
  /** Latest runtime snapshot, published on every meaningful change. */
  onStateChange?: (state: AssistantRuntimeState) => void;
  /** Called after "New chat" rotated the local session. */
  onNewSession?: (settings: AssistantSettings) => void;
  /**
   * Opens the model-reference chooser, generates the selected files and
   * returns them. The panel then attaches them through the normal upload
   * adapter. An empty array means the user cancelled.
   */
  selectModelReferences?: () => Promise<File[]>;
  /**
   * Opens the workspace file chooser and returns existing server-side files
   * to reference in the conversation. No upload happens for these files.
   */
  selectWorkspaceReferences?: () => Promise<WorkspaceReferenceSelection[]>;
}

export interface AssistantPanelHandle {
  readonly mounted: boolean;
  /** Create (or recreate) the React root inside the host element. */
  mount(): void;
  unmount(): void;
  /** Re-render for a UI language change without losing the conversation. */
  refreshLanguage(): void;
  getRuntimeState(): AssistantRuntimeState;
}

export function emptyAssistantState(
  settings: AssistantSettings,
  mounted: boolean,
  connection: AssistantConnectionStatus = 'idle',
): AssistantRuntimeState {
  return {
    mounted,
    enabled: settings.enabled,
    sessionId: settings.sessionId,
    connection,
    model: null,
    provider: null,
    mock: false,
    error: null,
    isRunning: false,
    messageCount: 0,
    userMessageCount: 0,
    assistantMessageCount: 0,
    toolCallCount: 0,
    agentCount: 0,
    lastAssistantText: '',
  };
}