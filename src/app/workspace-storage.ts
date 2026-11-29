/**
 * Small filesystem abstraction for the workspace navigation dialog.
 *
 * It is backed either by the File Browser broker (per-user scope) or by the
 * assistant bridge's default workspace, so the geometry-tree save/load flows
 * work in both startup modes without knowing about their transports.
 */
import {
  createFilebrowserDirectory,
  fetchFilebrowserFileBlob,
  isFilebrowserEnabled,
  listFilebrowserDirectory,
  uploadFilebrowserFile,
  type FilebrowserSession,
} from '../filebrowser/client';
import {
  createAssistantWorkspaceDirectory,
  fetchWorkspaceFileBlob,
  fetchWorkspaceListing,
  writeAssistantWorkspaceFile,
  type WorkspaceEntry,
} from '../ui/assistant/client';
import { getAssistantSettings } from '../ui/assistant/settings';

export interface WorkspaceStorageListing {
  path: string;
  entries: WorkspaceEntry[];
  truncated: boolean;
}

export interface WorkspaceWriteResult {
  path: string;
  name: string;
}

export interface WorkspaceStorage {
  readonly mode: 'filebrowser' | 'assistant';
  readonly label: string;
  list(path: string): Promise<WorkspaceStorageListing>;
  read(path: string): Promise<Blob>;
  write(path: string, data: string | Blob, mimeType?: string): Promise<WorkspaceWriteResult>;
  mkdir(path: string): Promise<void>;
}

function splitPath(path: string): { directory: string; name: string } {
  const normalised = String(path)
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '');
  const slash = normalised.lastIndexOf('/');
  return slash < 0
    ? { directory: '', name: normalised }
    : {
        directory: normalised.slice(0, slash),
        name: normalised.slice(slash + 1),
      };
}

function toFile(data: string | Blob, name: string, mimeType?: string): File {
  if (data instanceof Blob) {
    return new File([data], name, {
      type: data.type || mimeType || 'application/octet-stream',
    });
  }
  return new File([data], name, { type: mimeType ?? 'application/octet-stream' });
}

/** Build the storage used by the geometry-tree save/load dialog. */
export function createWorkspaceStorage(
  filebrowserSession: FilebrowserSession | null,
): WorkspaceStorage {
  if (isFilebrowserEnabled() && !filebrowserSession?.authenticated) {
    throw new Error('Sign in to the File Browser service first');
  }
  if (filebrowserSession?.authenticated) {
    const user = filebrowserSession.user;
    return {
      mode: 'filebrowser',
      label: user?.username ?? 'File Browser',
      async list(path) {
        const listing = await listFilebrowserDirectory(path);
        return {
          path: listing.path,
          entries: listing.entries,
          truncated: listing.truncated,
        };
      },
      async read(path) {
        return fetchFilebrowserFileBlob(path);
      },
      async write(path, data, mimeType) {
        const { directory, name } = splitPath(path);
        if (!name) throw new Error('A file name is required');
        const uploaded = await uploadFilebrowserFile(
          toFile(data, name, mimeType),
          directory,
        );
        return { path: uploaded.path, name: uploaded.name };
      },
      async mkdir(path) {
        await createFilebrowserDirectory(path);
      },
    };
  }

  const settings = getAssistantSettings();
  return {
    mode: 'assistant',
    label: settings.workspace || 'workspace',
    async list(path) {
      const listing = await fetchWorkspaceListing(settings, path);
      return {
        path: listing.path,
        entries: listing.entries,
        truncated: listing.truncated,
      };
    },
    async read(path) {
      return fetchWorkspaceFileBlob(settings, path);
    },
    async write(path, data, mimeType) {
      const result = await writeAssistantWorkspaceFile(
        settings,
        path,
        data,
        mimeType ?? 'application/octet-stream',
        true,
      );
      return { path: result.path, name: result.name };
    },
    async mkdir(path) {
      await createAssistantWorkspaceDirectory(settings, path);
    },
  };
}