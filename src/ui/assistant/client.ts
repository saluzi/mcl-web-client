/**
 * Small HTTP helpers for the optional assistant bridge.
 *
 * The bridge exposes two descriptive endpoints (`/health` and
 * `/api/assistant/config`) next to the SSE chat endpoint. Nothing here depends
 * on the CAD kernel, the PM service or the DSH runtime itself; the bridge owns
 * that integration.
 */
import {
  assistantAuthHeaders,
  assistantConfigUrl,
  assistantHealthUrl,
  assistantModelsUrl,
  assistantSkillsDeployUrl,
  assistantUploadUrl,
  assistantWorkspaceFileUrl,
  assistantWorkspaceDeleteUrl,
  assistantWorkspaceMkdirUrl,
  assistantWorkspaceRenameUrl,
  assistantWorkspaceUrl,
  assistantWorkspaceWriteUrl,
  type AssistantSettings,
} from './settings';
import type {
  AssistantBackendInfo,
  AssistantCatalog,
  AssistantModel,
  AssistantProvider,
} from './types';

export interface AssistantHealth {
  ok: boolean;
  service: string | null;
  version: string | null;
  mock: boolean;
  provider: string | null;
  model: string | null;
  backend: string | null;
  backends: AssistantBackendInfo[];
}

export interface AssistantConfig extends AssistantHealth {
  maxTokens: number | null;
  cwd: string | null;
  protocol: string | null;
  workspace: AssistantWorkspaceInfo | null;
  features: Record<string, unknown> | null;
  harness: Record<string, unknown> | null;
}

/** Public description of the workspace selected by the bridge (`--workspace`). */
export interface AssistantWorkspaceInfo {
  name: string;
  relativePath: string;
  uploads: string;
}

export type WorkspaceEntryType = 'directory' | 'file' | 'symlink' | 'other';

export interface WorkspaceEntry {
  name: string;
  path: string;
  type: WorkspaceEntryType;
  kind: string;
  size: number;
  modifiedMs: number | null;
  extension: string;
}

export interface WorkspaceListing {
  workspace: AssistantWorkspaceInfo | null;
  path: string;
  entries: WorkspaceEntry[];
  truncated: boolean;
}

export interface WorkspaceUpload {
  name: string;
  storedName: string;
  path: string;
  size: number;
  mimeType: string;
  kind: string;
}

function readString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function readWorkspaceInfo(value: unknown): AssistantWorkspaceInfo | null {
  const record = value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
  const name = readString(record?.name);
  if (!name) return null;
  return {
    name,
    relativePath: readString(record?.relativePath) ?? `workspaces/${name}`,
    uploads: readString(record?.uploads) ?? 'uploads',
  };
}

function readWorkspaceEntry(value: unknown): WorkspaceEntry | null {
  const record = value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
  const name = readString(record?.name);
  const entryPath = readString(record?.path);
  if (!name || !entryPath) return null;
  const type = record?.type;
  return {
    name,
    path: entryPath,
    type:
      type === 'directory' || type === 'symlink' || type === 'other'
        ? type
        : 'file',
    kind: readString(record?.kind) ?? 'file',
    size: typeof record?.size === 'number' && Number.isFinite(record.size) ? record.size : 0,
    modifiedMs:
      typeof record?.modifiedMs === 'number' && Number.isFinite(record.modifiedMs)
        ? record.modifiedMs
        : null,
    extension: readString(record?.extension) ?? '',
  };
}

function responseError(status: number, body: unknown): Error {
  const message =
    body && typeof body === 'object' && typeof (body as { error?: unknown }).error === 'string'
      ? (body as { error: string }).error
      : `HTTP ${status}`;
  return new Error(message);
}

/** Probe the bridge. Throws with the service message when it is unreachable. */
export async function fetchAssistantHealth(
  settings: AssistantSettings,
  signal?: AbortSignal,
): Promise<AssistantHealth> {
  const response = await fetch(assistantHealthUrl(settings), {
    headers: assistantAuthHeaders(settings),
    signal,
  });
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    // Leave the body null; the status still tells the caller what happened.
  }
  if (!response.ok) throw responseError(response.status, body);
  const record = (body ?? {}) as Record<string, unknown>;
  if (record.ok !== true) throw new Error('The assistant bridge returned an unexpected reply');
  return {
    ok: true,
    service: readString(record.service),
    version: readString(record.version),
    mock: record.mock === true,
    provider: readString(record.provider),
    model: readString(record.model),
    backend: readString(record.backend),
    backends: readBackends(record.backends),
  };
}

function readModels(value: unknown): AssistantModel[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const models: AssistantModel[] = [];
  for (const entry of value) {
    const record = entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : null;
    const id = readString(record?.id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    models.push({
      id,
      label: readString(record?.label) ?? readString(record?.name) ?? id,
    });
  }
  return models;
}

function readProviders(value: unknown): AssistantProvider[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const providers: AssistantProvider[] = [];
  for (const entry of value) {
    const record = entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : null;
    const id = readString(record?.id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    providers.push({
      id,
      label: readString(record?.label) ?? id,
      models: readModels(record?.models),
    });
  }
  return providers;
}

function readBackends(value: unknown): AssistantBackendInfo[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const backends: AssistantBackendInfo[] = [];
  for (const entry of value) {
    const record = entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : null;
    const id = readString(record?.id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    backends.push({
      id,
      label: readString(record?.label) ?? id,
      ...(readString(record?.description)
        ? { description: readString(record?.description) as string }
        : {}),
    });
  }
  return backends;
}

/**
 * Read the provider routes and models configured in DSH's own profile.
 *
 * The bridge never returns credentials or endpoints — only route ids, display
 * labels and model ids — so this is safe to render directly.
 */
export async function fetchAssistantModels(
  settings: AssistantSettings,
  signal?: AbortSignal,
  refresh = false,
): Promise<AssistantCatalog> {
  const response = await fetch(assistantModelsUrl(settings, refresh), {
    headers: assistantAuthHeaders(settings),
    signal,
  });
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    // Fall through to the status-based error below.
  }
  if (!response.ok) throw responseError(response.status, body);
  const record = (body ?? {}) as Record<string, unknown>;
  if (record.ok !== true) throw new Error('The assistant bridge returned an unexpected reply');
  const providers = readProviders(record.providers);
  const fallback = record.default as Record<string, unknown> | undefined;
  const defaultProvider = readString(fallback?.provider) ?? providers[0]?.id ?? '';
  const entry = providers.find((provider) => provider.id === defaultProvider);
  const defaultModel =
    readString(fallback?.model) ?? entry?.models[0]?.id ?? '';
  return {
    providers,
    default: { provider: defaultProvider, model: defaultModel },
    source: readString(record.source) ?? 'unknown',
    error: readString(record.error),
    backend: readString(record.backend) ?? '',
    backends: readBackends(record.backends),
  };
}

/** Read the effective bridge configuration (model, provider, protocol, features). */
export async function fetchAssistantConfig(
  settings: AssistantSettings,
  signal?: AbortSignal,
): Promise<AssistantConfig> {
  const response = await fetch(assistantConfigUrl(settings), {
    headers: assistantAuthHeaders(settings),
    signal,
  });
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    // Fall through to the status-based error below.
  }
  if (!response.ok) throw responseError(response.status, body);
  const record = (body ?? {}) as Record<string, unknown>;
  if (record.ok !== true) throw new Error('The assistant bridge returned an unexpected reply');
  return {
    ok: true,
    service: 'mcl-assistant-bridge',
    version: readString(record.version),
    mock: record.mock === true,
    provider: readString(record.provider),
    model: readString(record.model),
    backend: readString(record.backend),
    backends: readBackends(record.backends),
    maxTokens: typeof record.maxTokens === 'number' ? record.maxTokens : null,
    cwd: readString(record.cwd),
    protocol: readString(record.protocol),
    workspace: readWorkspaceInfo(record.workspace),
    features:
      record.features && typeof record.features === 'object'
        ? (record.features as Record<string, unknown>)
        : null,
    harness:
      record.harness && typeof record.harness === 'object'
        ? (record.harness as Record<string, unknown>)
        : null,
  };
}

/** List one directory level of the bridge's workspace. */
export async function fetchWorkspaceListing(
  settings: AssistantSettings,
  directory = '',
  signal?: AbortSignal,
): Promise<WorkspaceListing> {
  const response = await fetch(assistantWorkspaceUrl(settings, directory), {
    headers: assistantAuthHeaders(settings),
    signal,
    cache: 'no-store',
  });
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    // Fall through to the status-based error below.
  }
  if (!response.ok) throw responseError(response.status, body);
  const record = (body ?? {}) as Record<string, unknown>;
  if (record.ok !== true) throw new Error('The assistant bridge returned an unexpected reply');
  const entries = Array.isArray(record.entries)
    ? record.entries
        .map(readWorkspaceEntry)
        .filter((entry): entry is WorkspaceEntry => entry !== null)
    : [];
  return {
    workspace: readWorkspaceInfo(record.workspace),
    path: readString(record.path) ?? '',
    entries,
    truncated: record.truncated === true,
  };
}

/**
 * Upload one attachment into `<workspace>/uploads` and return its workspace
 * path. The file never travels inside the chat body, so a large screenshot
 * does not inflate the SSE request or the stored conversation.
 */
export async function uploadWorkspaceFile(
  settings: AssistantSettings,
  file: File,
  signal?: AbortSignal,
): Promise<WorkspaceUpload> {
  const headers: Record<string, string> = {
    ...assistantAuthHeaders(settings),
    'Content-Type': 'application/octet-stream',
    'X-MCL-File-Name': encodeURIComponent(file.name || 'file'),
    'X-MCL-File-Type': file.type || 'application/octet-stream',
  };
  const response = await fetch(assistantUploadUrl(settings), {
    method: 'POST',
    headers,
    body: file,
    signal,
  });
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    // Fall through to the status-based error below.
  }
  if (!response.ok) throw responseError(response.status, body);
  const record = (body ?? {}) as Record<string, unknown>;
  if (record.ok !== true) throw new Error('The assistant bridge returned an unexpected reply');
  const upload = record.file && typeof record.file === 'object'
    ? (record.file as Record<string, unknown>)
    : null;
  const storedPath = readString(upload?.path);
  if (!storedPath) throw new Error('The assistant bridge did not return an upload path');
  return {
    name: readString(upload?.name) ?? file.name,
    storedName: readString(upload?.storedName) ?? storedPath.split('/').pop() ?? file.name,
    path: storedPath,
    size: typeof upload?.size === 'number' ? upload.size : file.size,
    mimeType: readString(upload?.mimeType) ?? (file.type || 'application/octet-stream'),
    kind: readString(upload?.kind) ?? 'file',
  };
}

/** Download a workspace file as a Blob (used for image previews). */
export interface WorkspaceWriteResult {
  path: string;
  name: string;
  size: number;
}

/** Write a JSON/text file at a workspace-relative path. */
export async function writeAssistantWorkspaceFile(
  settings: AssistantSettings,
  filePath: string,
  data: string | Blob,
  mimeType = 'application/json',
  unique = false,
  signal?: AbortSignal,
): Promise<WorkspaceWriteResult> {
  const response = await fetch(assistantWorkspaceWriteUrl(settings, filePath, unique), {
    method: 'POST',
    headers: {
      ...assistantAuthHeaders(settings),
      'Content-Type': mimeType,
    },
    body: data,
    signal,
  });
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    // Handled below.
  }
  if (!response.ok) throw responseError(response.status, body);
  const record = (body ?? {}) as Record<string, unknown>;
  const file = record.file && typeof record.file === 'object'
    ? (record.file as Record<string, unknown>)
    : null;
  const storedPath = readString(file?.path);
  const name = readString(file?.name);
  if (!storedPath || !name) {
    throw new Error('The assistant bridge did not return a workspace path');
  }
  return {
    path: storedPath,
    name,
    size: typeof file?.size === 'number' ? file.size : 0,
  };
}

export interface AssistantSkillPackage {
  name: string;
  version: string;
  compression: string;
  /** Base64-encoded ZIP or tar.gz archive. */
  content: string;
  serviceUrl?: string;
}

export type AssistantSkillDeployStatus =
  | 'installed'
  | 'updated'
  | 'unchanged'
  | 'failed';

export interface AssistantSkillDeployResult {
  name: string | null;
  version: string | null;
  status: AssistantSkillDeployStatus;
  files: number;
  serviceUrl: string | null;
  error?: string;
  code?: string;
}

export interface AssistantSkillDeployCounts {
  total: number;
  installed: number;
  updated: number;
  unchanged: number;
  failed: number;
}

export interface AssistantSkillDeployResponse {
  workspace: AssistantWorkspaceInfo | null;
  backend: string;
  directory: string;
  counts: AssistantSkillDeployCounts;
  results: AssistantSkillDeployResult[];
}

function readSkillDeployResult(value: unknown): AssistantSkillDeployResult | null {
  const record = value && typeof value === 'object'
    ? (value as Record<string, unknown>)
    : null;
  if (!record) return null;
  const status = record.status;
  if (
    status !== 'installed' &&
    status !== 'updated' &&
    status !== 'unchanged' &&
    status !== 'failed'
  ) {
    return null;
  }
  return {
    name: readString(record.name),
    version: readString(record.version),
    status,
    files: typeof record.files === 'number' ? record.files : 0,
    serviceUrl: readString(record.serviceUrl),
    ...(readString(record.error) ? { error: readString(record.error)! } : {}),
    ...(readString(record.code) ? { code: readString(record.code)! } : {}),
  };
}

/** Deploy PM service skill archives into the selected backend's skills root. */
export async function deployAssistantSkills(
  settings: AssistantSettings,
  skills: AssistantSkillPackage[],
  signal?: AbortSignal,
): Promise<AssistantSkillDeployResponse> {
  const response = await fetch(assistantSkillsDeployUrl(settings), {
    method: 'POST',
    headers: {
      ...assistantAuthHeaders(settings),
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      skills,
      ...(settings.backend ? { backend: settings.backend } : {}),
    }),
    signal,
  });
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    // Handled below.
  }
  if (!response.ok) throw responseError(response.status, body);
  const record = (body ?? {}) as Record<string, unknown>;
  if (record.ok !== true) {
    throw new Error('The assistant bridge returned an unexpected reply');
  }
  const countsRecord =
    record.counts && typeof record.counts === 'object'
      ? (record.counts as Record<string, unknown>)
      : {};
  const number = (value: unknown): number =>
    typeof value === 'number' && Number.isFinite(value) ? value : 0;
  const results = Array.isArray(record.results)
    ? record.results
        .map(readSkillDeployResult)
        .filter((result): result is AssistantSkillDeployResult => result !== null)
    : [];
  return {
    workspace: readWorkspaceInfo(record.workspace),
    backend: readString(record.backend) ?? '',
    directory: readString(record.directory) ?? '.dsh/skills',
    counts: {
      total: number(countsRecord.total),
      installed: number(countsRecord.installed),
      updated: number(countsRecord.updated),
      unchanged: number(countsRecord.unchanged),
      failed: number(countsRecord.failed),
    },
    results,
  };
}

/** Create one directory inside the assistant workspace. */
export async function createAssistantWorkspaceDirectory(
  settings: AssistantSettings,
  directory: string,
  signal?: AbortSignal,
): Promise<void> {
  const response = await fetch(assistantWorkspaceMkdirUrl(settings, directory), {
    method: 'POST',
    headers: assistantAuthHeaders(settings),
    signal,
  });
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    // Handled below.
  }
  if (!response.ok) throw responseError(response.status, body);
}

/** Delete one file or directory inside the assistant workspace. */
export async function deleteAssistantWorkspaceEntry(
  settings: AssistantSettings,
  entryPath: string,
  signal?: AbortSignal,
): Promise<void> {
  const base = assistantWorkspaceDeleteUrl(settings);
  const url = `${base}${base.includes('?') ? '&' : '?'}path=${encodeURIComponent(entryPath)}`;
  const response = await fetch(url, {
    method: 'POST',
    headers: assistantAuthHeaders(settings),
    signal,
  });
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    // Handled below.
  }
  if (!response.ok) throw responseError(response.status, body);
}

/** Rename one file inside the assistant workspace (same directory). */
export async function renameAssistantWorkspaceFile(
  settings: AssistantSettings,
  filePath: string,
  newName: string,
  signal?: AbortSignal,
): Promise<{ path: string; name: string }> {
  const base = assistantWorkspaceRenameUrl(settings);
  const separator = base.includes('?') ? '&' : '?';
  const url = `${base}${separator}path=${encodeURIComponent(filePath)}&name=${encodeURIComponent(newName)}`;
  const response = await fetch(url, {
    method: 'POST',
    headers: assistantAuthHeaders(settings),
    signal,
  });
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    // Handled below.
  }
  if (!response.ok) throw responseError(response.status, body);
  const record = (body ?? {}) as Record<string, unknown>;
  const file = record.file && typeof record.file === 'object'
    ? (record.file as Record<string, unknown>)
    : null;
  return {
    path: readString(file?.path) ?? filePath,
    name: readString(file?.name) ?? newName,
  };
}

export async function fetchWorkspaceFileBlob(
  settings: AssistantSettings,
  filePath: string,
  signal?: AbortSignal,
): Promise<Blob> {
  const response = await fetch(assistantWorkspaceFileUrl(settings, filePath), {
    headers: assistantAuthHeaders(settings),
    signal,
  });
  if (!response.ok) {
    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      // The status alone has to carry the error.
    }
    throw responseError(response.status, body);
  }
  return response.blob();
}