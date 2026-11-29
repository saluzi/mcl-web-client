/**
 * Server-side upload of loader source files.
 *
 * Loading a large model base64-encoded into the PM script makes the JSON
 * enormous. Instead the browser can upload the file to the PM service, which
 * stores it below `<project>/workspaces/<workspace>/uploads`, and the loader
 * feature records that absolute path (`only_store_file_link: true`).
 *
 * The evaluation service must be able to read the returned path, so this
 * assumes the web client and the PM service share a filesystem. Remote
 * deployments will need a different file-transport strategy.
 */
import { getPmServiceUrl, PmClientError } from './pm-client';

export const PM_UPLOAD_PATH = '/api/v1/pm/upload';

export interface PmUploadResult {
  /** Workspace directory the file was stored in. */
  workspace: string;
  /** Stored file name, renamed to avoid collisions. */
  name: string;
  /** Sanitised original file name, when the server echoes it. */
  originalName: string | null;
  /** Absolute server-side path, written into `base64_str`. */
  path: string;
  /** `<workspace>/uploads/<name>` relative path, for display. */
  relativePath: string | null;
  /** Stored byte count. */
  size: number;
}

/** Full upload URL for a PM service (falls back to the legacy setting). */
export function getPmUploadEndpoint(
  workspace?: string,
  serviceUrl?: string | null,
): string {
  const base = serviceUrl?.trim() || getPmServiceUrl();
  const url = new URL(`${base}${PM_UPLOAD_PATH}`);
  if (workspace) url.searchParams.set('workspace', workspace);
  return url.toString();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Upload one file to the PM service.
 *
 * `name` travels as a query parameter, so non-ASCII file names are safe.
 * Network and HTTP failures are reported as `PmClientError` so callers can
 * reuse the PM error messages.
 */
export async function uploadPmFile(
  file: File,
  options: { workspace?: string; signal?: AbortSignal; serviceUrl?: string } = {},
): Promise<PmUploadResult> {
  const url = new URL(getPmUploadEndpoint(options.workspace, options.serviceUrl));
  url.searchParams.set('name', file.name);

  let response: Response;
  try {
    response = await fetch(url.toString(), {
      method: 'POST',
      headers: { 'Content-Type': file.type || 'application/octet-stream' },
      body: file,
      signal: options.signal,
    });
  } catch (error) {
    if (options.signal?.aborted) {
      throw new PmClientError('cancelled', 'The file upload was cancelled');
    }
    const message = error instanceof Error ? error.message : String(error);
    throw new PmClientError('network', `Could not reach the PM service: ${message}`);
  }

  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    // Handled below as an invalid response.
  }

  if (!response.ok) {
    const details =
      isRecord(payload) && isRecord(payload.error) && typeof payload.error.message === 'string'
        ? payload.error.message
        : `${response.status} ${response.statusText}`;
    throw new PmClientError('http', `File upload failed: ${details}`, response.status);
  }

  if (
    !isRecord(payload) ||
    typeof payload.path !== 'string' ||
    !payload.path.trim() ||
    typeof payload.name !== 'string'
  ) {
    throw new PmClientError(
      'invalid-response',
      'The upload response did not contain a server file path',
      response.status,
    );
  }

  return {
    workspace: typeof payload.workspace === 'string' ? payload.workspace : '',
    name: payload.name,
    originalName: typeof payload.originalName === 'string' ? payload.originalName : null,
    path: payload.path,
    relativePath: typeof payload.relativePath === 'string' ? payload.relativePath : null,
    size: typeof payload.size === 'number' ? payload.size : file.size,
  };
}