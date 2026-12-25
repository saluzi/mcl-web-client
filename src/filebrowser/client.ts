/**
 * Browser client for the optional File Browser integration.
 *
 * File Browser itself runs behind the same-origin broker (`/api/filebrowser`)
 * and the native UI is proxied at `/fb`. This module talks only to the
 * same-origin, session-authenticated endpoints; the File Browser JWT never
 * reaches application JavaScript.
 */
import type { WorkspaceEntry, WorkspaceListing } from '../ui/assistant/client';

const ENABLED = (import.meta.env.VITE_FILEBROWSER_ENABLED as string | undefined) === '1';

export interface FilebrowserUser {
  id: number | null;
  username: string;
  admin: boolean;
  permissions: Record<string, unknown>;
  scope: string;
}

export interface FilebrowserServiceInfo {
  basePath: string;
  filesUrl: string;
  usersUrl: string;
}

export interface FilebrowserSession {
  enabled: boolean;
  authenticated: boolean;
  user: FilebrowserUser | null;
  service: FilebrowserServiceInfo | null;
  assistantSameOrigin?: boolean;
}

export interface FilebrowserDirectory {
  path: string;
  entries: WorkspaceEntry[];
  truncated: boolean;
}

export interface FilebrowserUpload {
  name: string;
  path: string;
  size: number;
}

export function isFilebrowserEnabled(): boolean {
  return ENABLED;
}

function readRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readUser(value: unknown): FilebrowserUser | null {
  const record = readRecord(value);
  if (!record || typeof record.username !== 'string' || !record.username.trim()) {
    return null;
  }
  return {
    id: typeof record.id === 'number' ? record.id : null,
    username: record.username.trim(),
    admin: record.admin === true,
    permissions: readRecord(record.permissions) ?? {},
    scope: typeof record.scope === 'string' ? record.scope : '',
  };
}

function readService(value: unknown): FilebrowserServiceInfo | null {
  const record = readRecord(value);
  if (!record) return null;
  return {
    basePath: typeof record.basePath === 'string' ? record.basePath : '/fb',
    filesUrl: typeof record.filesUrl === 'string' ? record.filesUrl : '/fb/files/',
    usersUrl:
      typeof record.usersUrl === 'string' ? record.usersUrl : '/fb/settings/users',
  };
}

function readSession(value: unknown): FilebrowserSession {
  const record = readRecord(value) ?? {};
  return {
    enabled: record.enabled !== false,
    authenticated: record.authenticated === true,
    user: readUser(record.user),
    service: readService(record.service),
    assistantSameOrigin: record.assistantSameOrigin === true,
  };
}

async function requestJson(url: string, init?: RequestInit): Promise<Record<string, unknown>> {
  const response = await fetch(url, {
    ...init,
    headers: {
      Accept: 'application/json',
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
  });
  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    // The status still carries the failure.
  }
  const record = readRecord(payload) ?? {};
  if (!response.ok) {
    throw new Error(
      typeof record.error === 'string'
        ? record.error
        : `File Browser request failed (${response.status})`,
    );
  }
  return record;
}

export async function fetchFilebrowserSession(): Promise<FilebrowserSession> {
  return readSession(await requestJson('/api/filebrowser/me'));
}

export async function loginFilebrowser(
  username: string,
  password: string,
): Promise<FilebrowserSession> {
  return readSession(
    await requestJson('/api/filebrowser/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }),
  );
}

export async function logoutFilebrowser(): Promise<void> {
  await requestJson('/api/filebrowser/logout', { method: 'POST' });
}

/** Open the native File Browser UI in a new tab. */
export function openFilebrowserUi(target: 'files' | 'users' = 'files'): Window | null {
  return window.open(
    `/api/filebrowser/ui?target=${encodeURIComponent(target)}`,
    '_blank',
    'noopener',
  );
}

function normalisePath(value: string | null | undefined): string {
  return String(value ?? '')
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '');
}

function readEntry(value: unknown): WorkspaceEntry | null {
  const record = readRecord(value);
  const name = typeof record?.name === 'string' ? record.name : '';
  if (!record || !name) return null;
  const path = normalisePath(typeof record.path === 'string' ? record.path : '');
  return {
    name,
    path,
    type: record.type === 'directory' ? 'directory' : 'file',
    kind: typeof record.kind === 'string' ? record.kind : 'file',
    size: typeof record.size === 'number' && Number.isFinite(record.size) ? record.size : 0,
    modifiedMs:
      typeof record.modifiedMs === 'number' && Number.isFinite(record.modifiedMs)
        ? record.modifiedMs
        : null,
    extension:
      typeof record.extension === 'string'
        ? record.extension.replace(/^\./, '')
        : '',
  };
}

export async function listFilebrowserDirectory(
  directory = '',
): Promise<FilebrowserDirectory> {
  const path = normalisePath(directory);
  const record = await requestJson(
    `/api/filebrowser/fs?path=${encodeURIComponent(path)}`,
  );
  const entries = Array.isArray(record.entries)
    ? record.entries.map(readEntry).filter((entry): entry is WorkspaceEntry => Boolean(entry))
    : [];
  return {
    path,
    entries,
    truncated: record.truncated === true,
  };
}

export async function fetchFilebrowserFileBlob(path: string): Promise<Blob> {
  const response = await fetch(
    `/api/filebrowser/fs/file?path=${encodeURIComponent(normalisePath(path))}`,
  );
  if (!response.ok) {
    throw new Error(`File Browser file read failed (${response.status})`);
  }
  return response.blob();
}

export async function uploadFilebrowserFile(
  file: File,
  directory = 'uploads',
): Promise<FilebrowserUpload> {
  const path = normalisePath(directory);
  const response = await fetch(
    `/api/filebrowser/fs/upload?path=${encodeURIComponent(path)}&name=${encodeURIComponent(
      file.name,
    )}`,
    {
      method: 'POST',
      headers: { 'Content-Type': file.type || 'application/octet-stream' },
      body: file,
    },
  );
  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    // Handled below.
  }
  const record = readRecord(payload) ?? {};
  if (!response.ok) {
    throw new Error(
      typeof record.error === 'string'
        ? record.error
        : `File Browser upload failed (${response.status})`,
    );
  }
  return {
    name: typeof record.name === 'string' ? record.name : file.name,
    path: typeof record.path === 'string' ? record.path : file.name,
    size: typeof record.size === 'number' ? record.size : file.size,
  };
}

export async function deleteFilebrowserEntry(path: string): Promise<void> {
  await requestJson(
    `/api/filebrowser/fs?path=${encodeURIComponent(normalisePath(path))}`,
    { method: 'DELETE' },
  );
}

export async function renameFilebrowserEntry(
  path: string,
  newName: string,
): Promise<{ name: string; path: string }> {
  const record = await requestJson(
    `/api/filebrowser/fs/rename?path=${encodeURIComponent(normalisePath(path))}&name=${encodeURIComponent(newName)}`,
    { method: 'POST' },
  );
  return {
    name: typeof record.name === 'string' ? record.name : newName,
    path: typeof record.path === 'string' ? record.path : normalisePath(path),
  };
}

export async function createFilebrowserDirectory(path: string): Promise<void> {
  await requestJson(
    `/api/filebrowser/fs/mkdir?path=${encodeURIComponent(normalisePath(path))}`,
    { method: 'POST' },
  );
}

export interface FilebrowserDirectoryOption {
  path: string;
  name: string;
  depth: number;
}

export async function listFilebrowserDirectories(
  path = '',
): Promise<{ directories: FilebrowserDirectoryOption[]; truncated: boolean }> {
  const record = await requestJson(
    `/api/filebrowser/fs/directories?path=${encodeURIComponent(normalisePath(path))}`,
  );
  const directories = Array.isArray(record.directories)
    ? record.directories
        .map((value) => {
          const entry = readRecord(value);
          const entryPath = normalisePath(
            typeof entry?.path === 'string' ? entry.path : '',
          );
          if (!entry || !entryPath) return null;
          return {
            path: entryPath,
            name:
              typeof entry.name === 'string' && entry.name.trim()
                ? entry.name.trim()
                : entryPath,
            depth:
              typeof entry.depth === 'number' && Number.isFinite(entry.depth)
                ? entry.depth
                : 1,
          };
        })
        .filter((entry): entry is FilebrowserDirectoryOption => Boolean(entry))
    : [];
  return { directories, truncated: record.truncated === true };
}

/** Adapter used by the existing left workspace panel in File Browser mode. */
export function createFilebrowserWorkspaceProvider(session: FilebrowserSession) {
  const label = session.user?.username ?? 'File Browser';
  return {
    serviceKey: `filebrowser:${label}:${session.user?.scope ?? ''}`,
    async list(directory: string): Promise<WorkspaceListing> {
      const listing = await listFilebrowserDirectory(directory);
      return {
        workspace: {
          name: label,
          relativePath: session.user?.scope || label,
          uploads: 'uploads',
        },
        path: listing.path,
        entries: listing.entries,
        truncated: listing.truncated,
      };
    },
    readFile(path: string): Promise<Blob> {
      return fetchFilebrowserFileBlob(path);
    },
    uploadFile(file: File, directory = 'uploads') {
      return uploadFilebrowserFile(file, directory);
    },
    deleteEntry(path: string) {
      return deleteFilebrowserEntry(path);
    },
    mkdir(path: string) {
      return createFilebrowserDirectory(path);
    },
    renameEntry(path: string, newName: string) {
      return renameFilebrowserEntry(path, newName);
    },
  };
}