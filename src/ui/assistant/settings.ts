/**
 * Browser-local settings and session identity for the assistant panel.
 *
 * The assistant is deliberately independent from the CAD kernel and from the
 * PM service: everything here is a plain localStorage record, and the panel
 * can be switched off without touching the rest of the application.
 */

const KEYS = {
  enabled: 'mcl_web_assistant_enabled',
  url: 'mcl_web_assistant_url',
  token: 'mcl_web_assistant_token',
  instructions: 'mcl_web_assistant_instructions',
  showReasoning: 'mcl_web_assistant_show_reasoning',
  session: 'mcl_web_assistant_session',
  provider: 'mcl_web_assistant_provider',
  model: 'mcl_web_assistant_model',
  defaultProvider: 'mcl_web_assistant_default_provider',
  defaultModel: 'mcl_web_assistant_default_model',
  backend: 'mcl_web_assistant_backend',
  scanEnabled: 'mcl_web_assistant_scan_enabled',
  scanDirectory: 'mcl_web_assistant_scan_directory',
  scanInterval: 'mcl_web_assistant_scan_interval',
  scanAutoLoad: 'mcl_web_assistant_scan_autoload',
  workspace: 'mcl_web_assistant_workspace',
} as const;

export const ASSISTANT_HISTORY_PREFIX = 'mcl_web_assistant_history:';

const SAME_ORIGIN =
  (import.meta.env.VITE_ASSISTANT_SAME_ORIGIN as string | undefined) === '1';

const DEFAULT_URL = SAME_ORIGIN
  ? ''
  : (import.meta.env.VITE_ASSISTANT_URL as string | undefined)?.trim() ||
    'http://127.0.0.1:8030';

const FEATURE_DISABLED =
  (import.meta.env.VITE_ASSISTANT_DISABLED as string | undefined) === '1';

const DEFAULT_ENABLED = !FEATURE_DISABLED;

/**
 * False when the build opted out of the assistant entirely
 * (`VITE_ASSISTANT_DISABLED=1`). In that case no tab, no settings page and no
 * lazy chunk are registered, which keeps deployments without a bridge clean.
 */
export function isAssistantFeatureAvailable(): boolean {
  return !FEATURE_DISABLED;
}

/** True when the assistant API is proxied through the app origin. */
export function isAssistantSameOrigin(): boolean {
  return SAME_ORIGIN;
}

export interface AssistantSettings {
  enabled: boolean;
  serviceUrl: string;
  token: string;
  instructions: string;
  showReasoning: boolean;
  sessionId: string;
  /**
   * Provider route and model for the current conversation. Empty until the
   * user picks one, in which case the bridge's catalog default applies.
   * Provider routes themselves are configured only in DSH's own profile.
   */
  provider: string;
  model: string;
  /** Preferred route used by a new conversation; empty means catalog default. */
  defaultProvider: string;
  defaultModel: string;
  /**
   * Backend id (e.g. "dsh" or "claude"). Empty means "use the bridge's
   * configured default backend"; the bridge selects the backend per request.
   */
  backend: string;
  /** Periodic scan of one directory inside the workspace. */
  scanEnabled: boolean;
  scanDirectory: string;
  scanIntervalSeconds: number;
  scanAutoLoadPm: boolean;
  /** File Browser mode: directory under the user's scope used as DSH's cwd. */
  workspace: string;
}

type Listener = () => void;
const listeners = new Set<Listener>();
let workspaceScope = '';

/** File Browser mode: keep the assistant workspace selection per user. */
export function setAssistantWorkspaceScope(scope: string): void {
  const next = typeof scope === 'string' ? scope.trim() : '';
  if (next === workspaceScope) return;
  workspaceScope = next;
  notifyAssistantSettings();
}

function workspaceStorageKey(): string {
  return workspaceScope
    ? `${KEYS.workspace}:${encodeURIComponent(workspaceScope)}`
    : KEYS.workspace;
}

function storageAvailable(): boolean {
  try {
    const key = '__mcl_assistant_probe__';
    localStorage.setItem(key, '1');
    localStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

const HAS_STORAGE = storageAvailable();

function readRaw(key: string): string | null {
  if (!HAS_STORAGE) return null;
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeRaw(key: string, value: string | null): void {
  if (!HAS_STORAGE) return;
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Private contexts and full quota both leave the in-memory defaults.
  }
}

function readBoolean(key: string, fallback: boolean): boolean {
  const value = readRaw(key);
  if (value === null) return fallback;
  return value === '1' || value === 'true';
}

/** Add the scheme, drop a pasted chat/health path and trim trailing slashes. */
export function normalizeAssistantServiceUrl(raw: string): string {
  const value = raw.trim();
  if (!value) throw new Error('empty');
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(value)
    ? value
    : `http://${value}`;
  const url = new URL(withScheme);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('unsupported-protocol');
  }
  url.search = '';
  url.hash = '';
  let pathname = url.pathname.replace(/\/+$/, '');
  pathname = pathname.replace(/\/api\/assistant(?:\/.*)?$/i, '');
  pathname = pathname.replace(/\/health$/i, '');
  url.pathname = pathname || '/';
  return url.toString().replace(/\/+$/, '');
}

export function getDefaultAssistantServiceUrl(): string {
  return DEFAULT_URL;
}

function readServiceUrl(): string {
  if (SAME_ORIGIN) return '';
  const stored = readRaw(KEYS.url);
  if (stored) {
    try {
      return normalizeAssistantServiceUrl(stored);
    } catch {
      // Corrupt records fall back to the build-time default.
    }
  }
  try {
    return normalizeAssistantServiceUrl(DEFAULT_URL);
  } catch {
    return DEFAULT_URL;
  }
}

function validSessionId(value: string | null): string | null {
  return value && /^[A-Za-z0-9_-]{1,128}$/.test(value) ? value : null;
}

export function createAssistantSessionId(): string {
  const uuid =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  return `mcl-${uuid.replace(/[^A-Za-z0-9_-]/g, '')}`.slice(0, 128);
}

function readSessionId(): string {
  const stored = validSessionId(readRaw(KEYS.session));
  if (stored) return stored;
  const created = createAssistantSessionId();
  writeRaw(KEYS.session, created);
  return created;
}

export const DEFAULT_ASSISTANT_SCAN_DIRECTORY = 'artifacts';
export const DEFAULT_ASSISTANT_SCAN_INTERVAL_SECONDS = 30;
export const MIN_ASSISTANT_SCAN_INTERVAL_SECONDS = 5;
export const MAX_ASSISTANT_SCAN_INTERVAL_SECONDS = 3600;

/**
 * Normalise the scanned directory to a workspace-relative POSIX path.
 * Only one directory (possibly nested) is scanned; absolute paths and `..`
 * are rejected so the scan can never leave the workspace.
 */
export function normalizeAssistantScanDirectory(raw: string): string {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value) throw new Error('empty');
  const unified = value
    .replace(/\\/g, '/')
    .replace(/^\.\/+/, '')
    .replace(/\/+$/, '');
  if (!unified || unified.startsWith('/') || /^[A-Za-z]:/.test(unified)) {
    throw new Error('invalid-directory');
  }
  const segments = unified.split('/').filter((segment) => segment && segment !== '.');
  if (!segments.length) throw new Error('invalid-directory');
  for (const segment of segments) {
    if (segment === '..' || /[\u0000-\u001f\u007f]/.test(segment)) {
      throw new Error('invalid-directory');
    }
  }
  return segments.join('/');
}

/** Clamp the scan interval to 5–3600 whole seconds. */
export function normalizeAssistantScanIntervalSeconds(value: number | string): number {
  const parsed = typeof value === 'number' ? value : Number.parseFloat(value);
  if (!Number.isFinite(parsed) || parsed <= 0) throw new Error('invalid-interval');
  return Math.min(
    MAX_ASSISTANT_SCAN_INTERVAL_SECONDS,
    Math.max(MIN_ASSISTANT_SCAN_INTERVAL_SECONDS, Math.round(parsed)),
  );
}

function readScanDirectory(): string {
  const stored = readRaw(KEYS.scanDirectory);
  if (stored) {
    try {
      return normalizeAssistantScanDirectory(stored);
    } catch {
      // Corrupt records fall back to the default scan directory.
    }
  }
  return DEFAULT_ASSISTANT_SCAN_DIRECTORY;
}

function readScanIntervalSeconds(): number {
  const stored = readRaw(KEYS.scanInterval);
  if (stored) {
    try {
      return normalizeAssistantScanIntervalSeconds(stored);
    } catch {
      // Corrupt records fall back to the default interval.
    }
  }
  return DEFAULT_ASSISTANT_SCAN_INTERVAL_SECONDS;
}

/** Route ids and model ids are opaque; reject control characters and blanks. */
function sanitizeRoutePart(value: string | null | undefined): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 200 || /[\u0000-\u001f\u007f]/.test(trimmed)) return '';
  return trimmed;
}

/** File Browser workspace paths are relative to the signed-in user's scope. */
export function normalizeAssistantWorkspace(raw: string): string {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value) return '';
  const unified = value.replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/\/+$/, '');
  if (!unified || unified.startsWith('/') || /^[A-Za-z]:/.test(unified)) {
    throw new Error('invalid-workspace');
  }
  const segments = unified.split('/').filter((segment) => segment && segment !== '.');
  if (!segments.length) return '';
  for (const segment of segments) {
    if (segment === '..' || /[\u0000-\u001f\u007f]/.test(segment)) {
      throw new Error('invalid-workspace');
    }
  }
  return segments.join('/');
}

function readAssistantWorkspace(): string {
  const stored = readRaw(workspaceStorageKey());
  if (!stored) return '';
  try {
    return normalizeAssistantWorkspace(stored);
  } catch {
    return '';
  }
}

export function getAssistantWorkspace(): string {
  return readAssistantWorkspace();
}

export function setAssistantWorkspace(value: string): string {
  const normalized = normalizeAssistantWorkspace(value);
  writeRaw(workspaceStorageKey(), normalized || null);
  notifyAssistantSettings();
  return normalized;
}

export function getAssistantSettings(): AssistantSettings {
  return {
    enabled: readBoolean(KEYS.enabled, DEFAULT_ENABLED),
    serviceUrl: readServiceUrl(),
    token: readRaw(KEYS.token) ?? '',
    instructions: readRaw(KEYS.instructions) ?? '',
    showReasoning: readBoolean(KEYS.showReasoning, true),
    sessionId: readSessionId(),
    provider: sanitizeRoutePart(readRaw(KEYS.provider)),
    model: sanitizeRoutePart(readRaw(KEYS.model)),
    defaultProvider: sanitizeRoutePart(readRaw(KEYS.defaultProvider)),
    defaultModel: sanitizeRoutePart(readRaw(KEYS.defaultModel)),
    backend: sanitizeRoutePart(readRaw(KEYS.backend)),
    scanEnabled: readBoolean(KEYS.scanEnabled, false),
    scanDirectory: readScanDirectory(),
    scanIntervalSeconds: readScanIntervalSeconds(),
    scanAutoLoadPm: readBoolean(KEYS.scanAutoLoad, true),
    workspace: readAssistantWorkspace(),
  };
}

export function subscribeAssistantSettings(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function notifyAssistantSettings(): void {
  for (const listener of listeners) listener();
}

export function setAssistantEnabled(enabled: boolean): void {
  writeRaw(KEYS.enabled, enabled ? '1' : '0');
  notifyAssistantSettings();
}

/** Persist a normalised URL; throws for values that are not http(s). */
export function setAssistantServiceUrl(value: string): string {
  const normalized = normalizeAssistantServiceUrl(value);
  writeRaw(KEYS.url, normalized);
  notifyAssistantSettings();
  return normalized;
}

export function resetAssistantServiceUrl(): string {
  writeRaw(KEYS.url, null);
  notifyAssistantSettings();
  return getDefaultAssistantServiceUrl();
}

export function setAssistantToken(value: string): void {
  writeRaw(KEYS.token, value.trim() || null);
  notifyAssistantSettings();
}

export function setAssistantInstructions(value: string): void {
  writeRaw(KEYS.instructions, value.trim() ? value : null);
  notifyAssistantSettings();
}

export function setAssistantShowReasoning(enabled: boolean): void {
  writeRaw(KEYS.showReasoning, enabled ? '1' : '0');
  notifyAssistantSettings();
}

/** Pick the model for the current conversation (empty clears back to default). */
export function setAssistantModel(provider: string, model: string): void {
  const nextProvider = sanitizeRoutePart(provider);
  const nextModel = sanitizeRoutePart(model);
  writeRaw(KEYS.provider, nextProvider || null);
  writeRaw(KEYS.model, nextModel || null);
  notifyAssistantSettings();
}

export function setAssistantScanEnabled(enabled: boolean): void {
  writeRaw(KEYS.scanEnabled, enabled ? '1' : '0');
  notifyAssistantSettings();
}

/** Persist a normalised scan directory; throws for empty or escaping values. */
export function setAssistantScanDirectory(value: string): string {
  const normalized = normalizeAssistantScanDirectory(value);
  writeRaw(KEYS.scanDirectory, normalized);
  notifyAssistantSettings();
  return normalized;
}

/** Persist a clamped scan interval and return the effective value. */
export function setAssistantScanIntervalSeconds(value: number | string): number {
  const normalized = normalizeAssistantScanIntervalSeconds(value);
  writeRaw(KEYS.scanInterval, String(normalized));
  notifyAssistantSettings();
  return normalized;
}

export function setAssistantScanAutoLoadPm(enabled: boolean): void {
  writeRaw(KEYS.scanAutoLoad, enabled ? '1' : '0');
  notifyAssistantSettings();
}

/** Pick the model a new conversation starts with; never edits DSH's config. */
export function setAssistantDefaultModel(provider: string, model: string): void {
  const nextProvider = sanitizeRoutePart(provider);
  const nextModel = sanitizeRoutePart(model);
  writeRaw(KEYS.defaultProvider, nextProvider || null);
  writeRaw(KEYS.defaultModel, nextModel || null);
  notifyAssistantSettings();
}

/**
 * Pick the assistant backend (for example "dsh" or "claude"). An empty value
 * means "follow the bridge's configured default backend".
 */
export function setAssistantBackend(backend: string): void {
  const next = sanitizeRoutePart(backend);
  writeRaw(KEYS.backend, next || null);
  notifyAssistantSettings();
}

/**
 * Rotate the chat session and forget the previous conversation. The current
 * model selection is cleared, so the new conversation starts on the default
 * route (the one chosen in AI settings, or the bridge's catalog default).
 */
export function startNewAssistantSession(): string {
  const previous = validSessionId(readRaw(KEYS.session));
  if (previous) writeRaw(assistantHistoryStorageKey(previous), null);
  const next = createAssistantSessionId();
  writeRaw(KEYS.session, next);
  writeRaw(KEYS.provider, null);
  writeRaw(KEYS.model, null);
  notifyAssistantSettings();
  return next;
}

export function assistantHistoryStorageKey(sessionId: string): string {
  return `${ASSISTANT_HISTORY_PREFIX}${sessionId}`;
}

export function assistantBaseUrl(settings = getAssistantSettings()): string {
  return settings.serviceUrl;
}

function assistantBackendQuery(settings: AssistantSettings): string {
  return settings.backend
    ? `backend=${encodeURIComponent(settings.backend)}`
    : '';
}

function appendQuery(base: string, params: string[]): string {
  const query = params.filter(Boolean).join('&');
  return query ? `${base}?${query}` : base;
}

export function assistantHealthUrl(settings = getAssistantSettings()): string {
  return appendQuery(
    `${settings.serviceUrl.replace(/\/+$/, '')}/api/assistant/health`,
    [assistantBackendQuery(settings)],
  );
}

export function assistantConfigUrl(settings = getAssistantSettings()): string {
  return appendQuery(
    `${settings.serviceUrl.replace(/\/+$/, '')}/api/assistant/config`,
    [assistantBackendQuery(settings)],
  );
}

export function assistantChatUrl(settings = getAssistantSettings()): string {
  return `${settings.serviceUrl.replace(/\/+$/, '')}/api/assistant/chat`;
}

/** Pending DSH user questions for the selected workspace. */
export function assistantQuestionsUrl(
  settings = getAssistantSettings(),
): string {
  const base = `${settings.serviceUrl.replace(/\/+$/, '')}/api/assistant/questions`;
  const query = workspaceQuery(settings);
  return query ? `${base}?${query}` : base;
}

/** Answer/cancel endpoint for one pending DSH user question. */
export function assistantQuestionAnswerUrl(
  settings = getAssistantSettings(),
): string {
  return `${settings.serviceUrl.replace(/\/+$/, '')}/api/assistant/questions/answer`;
}

/** Pending Claude Code tool permission requests for the selected workspace. */
export function assistantPermissionsUrl(
  settings = getAssistantSettings(),
): string {
  const base = `${settings.serviceUrl.replace(/\/+$/, '')}/api/assistant/permissions`;
  const query = workspaceQuery(settings);
  return query ? `${base}?${query}` : base;
}

/** Answer one pending Claude Code permission request. */
export function assistantPermissionAnswerUrl(
  settings = getAssistantSettings(),
): string {
  return `${settings.serviceUrl.replace(/\/+$/, '')}/api/assistant/permissions/answer`;
}

/** Cancel/deny one pending Claude Code permission request. */
export function assistantPermissionCancelUrl(
  settings = getAssistantSettings(),
): string {
  return `${settings.serviceUrl.replace(/\/+$/, '')}/api/assistant/permissions/cancel`;
}

export function assistantModelsUrl(
  settings = getAssistantSettings(),
  refresh = false,
): string {
  const base = `${settings.serviceUrl.replace(/\/+$/, '')}/api/assistant/models`;
  return appendQuery(base, [
    refresh ? 'refresh=1' : '',
    assistantBackendQuery(settings),
  ]);
}

/** Maximum attachment size the bridge accepts (32 MB). */
export const ASSISTANT_MAX_UPLOAD_BYTES = 32 * 1024 * 1024;

/** Listing endpoint; `directory` is a workspace-relative POSIX path. */
function workspaceQuery(settings: AssistantSettings): string {
  return settings.workspace
    ? `workspace=${encodeURIComponent(settings.workspace)}`
    : '';
}

export function assistantWorkspaceUrl(
  settings = getAssistantSettings(),
  directory = '',
): string {
  const base = `${settings.serviceUrl.replace(/\/+$/, '')}/api/assistant/workspace`;
  const path = typeof directory === 'string' ? directory.replace(/^\/+|\/+$/g, '') : '';
  const params = [path ? `path=${encodeURIComponent(path)}` : '', workspaceQuery(settings)]
    .filter(Boolean)
    .join('&');
  return params ? `${base}?${params}` : base;
}

export function assistantWorkspaceFileUrl(
  settings = getAssistantSettings(),
  filePath = '',
): string {
  const params = [`path=${encodeURIComponent(filePath)}`, workspaceQuery(settings)]
    .filter(Boolean)
    .join('&');
  return `${settings.serviceUrl.replace(/\/+$/, '')}/api/assistant/workspace/file?${params}`;
}

export function assistantWorkspaceWriteUrl(
  settings = getAssistantSettings(),
  filePath = '',
  unique = false,
): string {
  const params = [
    `path=${encodeURIComponent(filePath)}`,
    workspaceQuery(settings),
    unique ? 'unique=1' : '',
  ]
    .filter(Boolean)
    .join('&');
  return `${settings.serviceUrl.replace(/\/+$/, '')}/api/assistant/workspace/write?${params}`;
}

export function assistantWorkspaceMkdirUrl(
  settings = getAssistantSettings(),
  directory = '',
): string {
  const params = [`path=${encodeURIComponent(directory)}`, workspaceQuery(settings)]
    .filter(Boolean)
    .join('&');
  return `${settings.serviceUrl.replace(/\/+$/, '')}/api/assistant/workspace/mkdir?${params}`;
}

/** Deploy PM service skills into the selected backend's skills directory. */
export function assistantWorkspaceDeleteUrl(
  settings = getAssistantSettings(),
): string {
  const base = `${settings.serviceUrl.replace(/\/+$/, '')}/api/assistant/workspace/delete`;
  const query = workspaceQuery(settings);
  return query ? `${base}?${query}` : base;
}

export function assistantWorkspaceRenameUrl(
  settings = getAssistantSettings(),
): string {
  const base = `${settings.serviceUrl.replace(/\/+$/, '')}/api/assistant/workspace/rename`;
  const query = workspaceQuery(settings);
  return query ? `${base}?${query}` : base;
}

export function assistantSkillsDeployUrl(
  settings = getAssistantSettings(),
): string {
  const base = `${settings.serviceUrl.replace(/\/+$/, '')}/api/assistant/skills/deploy`;
  const query = [workspaceQuery(settings), assistantBackendQuery(settings)]
    .filter(Boolean)
    .join('&');
  return query ? `${base}?${query}` : base;
}

export function assistantUploadUrl(settings = getAssistantSettings()): string {
  const base = `${settings.serviceUrl.replace(/\/+$/, '')}/api/assistant/uploads`;
  const query = workspaceQuery(settings);
  return query ? `${base}?${query}` : base;
}

export function assistantAuthHeaders(
  settings = getAssistantSettings(),
): Record<string, string> {
  return settings.token
    ? { Authorization: `Bearer ${settings.token}` }
    : {};
}

// Settings are shared across tabs; keep an open assistant in sync when the
// user edits the connection from another window.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key && (Object.values(KEYS) as string[]).includes(event.key)) {
      notifyAssistantSettings();
    }
  });
}