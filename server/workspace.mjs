/**
 * Workspace resolution and file-system helpers for the assistant bridge.
 *
 * A workspace is always a directory below `<project>/workspaces`. The bridge
 * runs DSH with that directory as its working directory, lists it for the left
 * dock panel and stores chat attachments inside `<workspace>/uploads`.
 *
 * Nothing here follows a path outside the workspace root: explicit `..`
 * segments, absolute paths and symlinks whose target escapes the root are all
 * rejected, so an upload or a listing request can never read arbitrary files.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

export const WORKSPACES_DIRNAME = 'workspaces';
export const DEFAULT_WORKSPACE_NAME = 'default';
export const UPLOAD_DIRNAME = 'uploads';
export const MAX_UPLOAD_BYTES = 32 * 1024 * 1024;
export const MAX_LISTING_ENTRIES = 1000;

const MIME_BY_EXTENSION = new Map(
  Object.entries({
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.bmp': 'image/bmp',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
    '.txt': 'text/plain; charset=utf-8',
    '.md': 'text/markdown; charset=utf-8',
    '.log': 'text/plain; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.yml': 'text/yaml; charset=utf-8',
    '.yaml': 'text/yaml; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.ts': 'text/typescript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.html': 'text/html; charset=utf-8',
    '.xml': 'application/xml; charset=utf-8',
    '.csv': 'text/csv; charset=utf-8',
    '.pdf': 'application/pdf',
    '.step': 'application/step',
    '.stp': 'application/step',
    '.brep': 'application/octet-stream',
    '.stl': 'model/stl',
    '.iges': 'model/iges',
    '.igs': 'model/iges',
    '.vtk': 'application/octet-stream',
    '.vtp': 'application/xml; charset=utf-8',
    '.vtu': 'application/xml; charset=utf-8',
    '.vts': 'application/xml; charset=utf-8',
    '.vtr': 'application/xml; charset=utf-8',
    '.vti': 'application/xml; charset=utf-8',
    '.zip': 'application/zip',
  }),
);

/** An invalid workspace or relative path. `code` is safe to return to clients. */
export class WorkspaceError extends Error {
  constructor(code, message, statusCode = 400) {
    super(message);
    this.name = 'WorkspaceError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

function isInside(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

/** POSIX-style relative path, which is what the HTTP API and the UI use. */
export function toPosixRelative(root, target) {
  return path.relative(root, target).split(path.sep).join('/');
}

/**
 * Resolve the `--workspace` value to a real directory below `workspaces`.
 *
 * Accepted forms: `demo`, `team/demo`, `workspaces/demo`, `./workspaces/demo`
 * or an absolute path that already points inside `<project>/workspaces`.
 * The directory is created when missing. The returned `name` is the POSIX
 * path relative to the workspaces root.
 */
export function resolveWorkspacePath(projectRoot, value) {
  const root = path.resolve(projectRoot);
  const workspacesRoot = path.join(root, WORKSPACES_DIRNAME);
  const raw = typeof value === 'string' && value.trim() ? value.trim() : DEFAULT_WORKSPACE_NAME;

  let candidate;
  if (path.isAbsolute(raw)) {
    candidate = path.resolve(raw);
  } else {
    const unified = raw.replace(/\\/g, '/').replace(/^\.\/+/, '');
    if (unified === WORKSPACES_DIRNAME || unified.startsWith(`${WORKSPACES_DIRNAME}/`)) {
      candidate = path.resolve(root, unified);
    } else {
      candidate = path.resolve(workspacesRoot, unified);
    }
  }

  if (!isInside(workspacesRoot, candidate)) {
    throw new WorkspaceError(
      'outside-workspaces',
      `Workspace "${raw}" must be a subdirectory of ${path.join(path.basename(root), WORKSPACES_DIRNAME)}.`,
    );
  }
  const name = toPosixRelative(workspacesRoot, candidate);
  for (const segment of name.split('/')) {
    if (!segment || segment === '.' || segment === '..' || /[\u0000-\u001f\u007f]/.test(segment)) {
      throw new WorkspaceError('invalid-workspace', `Workspace "${raw}" has an invalid path segment.`);
    }
  }

  try {
    fs.mkdirSync(workspacesRoot, { recursive: true });
    fs.mkdirSync(candidate, { recursive: true });
    const realWorkspaces = fs.realpathSync.native(workspacesRoot);
    const realCandidate = fs.realpathSync.native(candidate);
    if (!isInside(realWorkspaces, realCandidate)) {
      throw new WorkspaceError(
        'outside-workspaces',
        `Workspace "${raw}" resolves outside ${path.join(path.basename(root), WORKSPACES_DIRNAME)}.`,
      );
    }
    const stat = fs.statSync(realCandidate);
    if (!stat.isDirectory()) {
      throw new WorkspaceError('invalid-workspace', `Workspace "${raw}" is not a directory.`);
    }
    return {
      name,
      root: realCandidate,
      workspacesRoot: realWorkspaces,
      relativePath: `${WORKSPACES_DIRNAME}/${name}`,
      uploadsDir: path.join(realCandidate, UPLOAD_DIRNAME),
    };
  } catch (error) {
    if (error instanceof WorkspaceError) throw error;
    throw new WorkspaceError(
      'workspace-unavailable',
      `Workspace "${raw}" could not be created: ${error instanceof Error ? error.message : String(error)}`,
      500,
    );
  }
}

/** Normalise an HTTP-supplied relative path (listing directory or file). */
export function normaliseRelativePath(value) {
  if (typeof value !== 'string' || !value.trim()) return '';
  const unified = value.replace(/\\/g, '/').trim();
  if (unified.startsWith('/') || /^[A-Za-z]:/.test(unified)) {
    throw new WorkspaceError('invalid-path', 'Absolute paths are not allowed.');
  }
  const segments = [];
  for (const segment of unified.split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..' || /[\u0000-\u001f\u007f]/.test(segment)) {
      throw new WorkspaceError('invalid-path', 'The path must stay inside the workspace.');
    }
    segments.push(segment);
  }
  return segments.join('/');
}

function absoluteInside(root, relative) {
  const normalised = normaliseRelativePath(relative);
  const target = normalised ? path.resolve(root, ...normalised.split('/')) : path.resolve(root);
  if (target !== path.resolve(root) && !isInside(root, target)) {
    throw new WorkspaceError('invalid-path', 'The path must stay inside the workspace.');
  }
  return target;
}

function extensionOf(name) {
  const extension = path.extname(name).toLowerCase();
  return extension.startsWith('.') ? extension.slice(1) : extension;
}

function kindOf(name, type) {
  if (type === 'directory') return 'directory';
  if (type !== 'file') return type;
  const ext = extensionOf(name);
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'ico'].includes(ext)) return 'image';
  if (['txt', 'md', 'log', 'json', 'yml', 'yaml', 'js', 'mjs', 'ts', 'css', 'html', 'xml', 'csv', 'py', 'sh'].includes(ext)) {
    return 'text';
  }
  if (['step', 'stp', 'brep', 'stl', 'iges', 'igs', 'vtk', 'vtp', 'vtu', 'vts', 'vtr', 'vti'].includes(ext)) {
    return 'model';
  }
  if (['zip', '7z', 'tar', 'gz'].includes(ext)) return 'archive';
  return 'file';
}

/** List one directory level inside the workspace. */
export async function listWorkspace(workspace, relativeDir = '') {
  const dir = absoluteInside(workspace.root, relativeDir);
  let stat;
  try {
    stat = await fsp.stat(dir);
  } catch {
    throw new WorkspaceError('not-found', 'The workspace directory does not exist.', 404);
  }
  if (!stat.isDirectory()) {
    throw new WorkspaceError('not-a-directory', 'The requested path is not a directory.');
  }

  let dirents;
  try {
    dirents = await fsp.readdir(dir, { withFileTypes: true });
  } catch (error) {
    throw new WorkspaceError(
      'unreadable',
      `The workspace directory could not be read: ${error instanceof Error ? error.message : String(error)}`,
      500,
    );
  }

  const entries = [];
  for (const dirent of dirents.slice(0, MAX_LISTING_ENTRIES)) {
    const absolute = path.join(dir, dirent.name);
    const rel = normaliseRelativePath(
      [normaliseRelativePath(relativeDir), dirent.name].filter(Boolean).join('/'),
    );
    let type = dirent.isSymbolicLink()
      ? 'symlink'
      : dirent.isDirectory()
        ? 'directory'
        : dirent.isFile()
          ? 'file'
          : 'other';
    let size = 0;
    let modifiedMs = null;
    try {
      const info = await fsp.lstat(absolute);
      size = info.size;
      modifiedMs = Math.round(info.mtimeMs);
    } catch {
      // A racing delete still leaves the row, without metadata.
    }
    entries.push({
      name: dirent.name,
      path: rel,
      type,
      kind: kindOf(dirent.name, type),
      size,
      modifiedMs,
      extension: extensionOf(dirent.name),
    });
  }

  entries.sort((a, b) => {
    const aDir = a.type === 'directory' ? 0 : 1;
    const bDir = b.type === 'directory' ? 0 : 1;
    if (aDir !== bDir) return aDir - bDir;
    return a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true });
  });

  return {
    path: normaliseRelativePath(relativeDir),
    entries,
    truncated: dirents.length > MAX_LISTING_ENTRIES,
  };
}

/** Strip separators and characters Windows cannot store in a file name. */
export function sanitiseFileName(value) {
  const raw = typeof value === 'string' ? value : '';
  const base = raw.replace(/\\/g, '/').split('/').pop() ?? '';
  const cleaned = base
    .replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '_')
    .replace(/^[. ]+|[. ]+$/g, '')
    .slice(0, 120);
  return cleaned || 'file';
}

async function uniqueUploadPath(uploadsDir, fileName) {
  const extension = path.extname(fileName);
  const stem = extension ? fileName.slice(0, -extension.length) : fileName;
  for (let counter = 0; counter < 1000; counter += 1) {
    const candidate = counter === 0 ? fileName : `${stem}-${counter}${extension}`;
    const absolute = path.join(uploadsDir, candidate);
    try {
      await fsp.access(absolute);
    } catch {
      return { absolute, name: candidate };
    }
  }
  throw new WorkspaceError('upload-unavailable', 'No free upload file name could be found.', 500);
}

/** Persist a chat attachment under `<workspace>/uploads` and describe it. */
export async function saveWorkspaceUpload(workspace, { name, data, mimeType }) {
  if (!Buffer.isBuffer(data) || data.length === 0) {
    throw new WorkspaceError('empty-upload', 'The uploaded file is empty.');
  }
  if (data.length > MAX_UPLOAD_BYTES) {
    throw new WorkspaceError(
      'upload-too-large',
      `The uploaded file is larger than ${Math.round(MAX_UPLOAD_BYTES / (1024 * 1024))} MB.`,
      413,
    );
  }
  const safeName = sanitiseFileName(name);
  await fsp.mkdir(workspace.uploadsDir, { recursive: true });
  const { absolute, name: storedName } = await uniqueUploadPath(workspace.uploadsDir, safeName);
  try {
    await fsp.writeFile(absolute, data, { flag: 'wx' });
  } catch (error) {
    throw new WorkspaceError(
      'upload-failed',
      `The uploaded file could not be written: ${error instanceof Error ? error.message : String(error)}`,
      500,
    );
  }
  const info = await fsp.stat(absolute);
  return {
    name: safeName,
    storedName,
    path: `${UPLOAD_DIRNAME}/${storedName}`,
    size: info.size,
    mimeType: typeof mimeType === 'string' && mimeType.trim() ? mimeType.trim() : mimeTypeForName(storedName),
    kind: kindOf(storedName, 'file'),
  };
}

/** MIME type by extension, used when the client did not send one. */
export function mimeTypeForName(name) {
  return MIME_BY_EXTENSION.get(path.extname(name).toLowerCase()) ?? 'application/octet-stream';
}

/** Resolve a file for download/preview, rejecting symlink escapes. */
export async function resolveWorkspaceFile(workspace, relativePath) {
  const normalised = normaliseRelativePath(relativePath);
  if (!normalised) {
    throw new WorkspaceError('invalid-path', 'A file path is required.');
  }
  const candidate = absoluteInside(workspace.root, normalised);
  let real;
  try {
    real = await fsp.realpath(candidate);
  } catch {
    throw new WorkspaceError('not-found', 'The requested file does not exist.', 404);
  }
  const realRoot = await fsp.realpath(workspace.root);
  if (!isInside(realRoot, real)) {
    throw new WorkspaceError('invalid-path', 'The requested file is outside the workspace.');
  }
  const stat = await fsp.stat(real);
  if (!stat.isFile()) {
    throw new WorkspaceError('not-a-file', 'The requested path is not a file.');
  }
  return {
    path: normalised,
    absolute: real,
    size: stat.size,
    mimeType: mimeTypeForName(real),
    name: path.basename(real),
  };
}

/** Public description of the workspace (never an absolute host path). */
export function describeWorkspace(workspace) {
  return {
    name: workspace.name,
    relativePath: workspace.relativePath,
    uploads: UPLOAD_DIRNAME,
  };
}
/** Delete one file or directory (recursively) inside the workspace. */
export async function deleteWorkspaceEntry(workspace, relativePath) {
  const normalised = normaliseRelativePath(relativePath);
  if (!normalised) {
    throw new WorkspaceError('invalid-path', 'A workspace path is required.');
  }
  const absolute = absoluteInside(workspace.root, normalised);
  if (absolute === path.resolve(workspace.root)) {
    throw new WorkspaceError('invalid-path', 'The workspace root cannot be deleted.');
  }
  try {
    await fsp.lstat(absolute);
  } catch {
    throw new WorkspaceError('not-found', 'The requested workspace entry does not exist.', 404);
  }
  try {
    await fsp.rm(absolute, { recursive: true, force: false });
  } catch (error) {
    throw new WorkspaceError(
      'delete-failed',
      `The workspace entry could not be deleted: ${
        error instanceof Error ? error.message : String(error)
      }`,
      500,
    );
  }
  return { path: normalised };
}

/** Rename one file inside the workspace without moving it to another folder. */
export async function renameWorkspaceFile(workspace, relativePath, newName) {
  const normalised = normaliseRelativePath(relativePath);
  if (!normalised) {
    throw new WorkspaceError('invalid-path', 'A file path is required.');
  }
  const targetName = typeof newName === 'string' ? newName.trim() : '';
  if (
    !targetName ||
    targetName === '.' ||
    targetName === '..' ||
    targetName.length > 255 ||
    /[\\/:*?"<>|\u0000-\u001f\u007f]/.test(targetName)
  ) {
    throw new WorkspaceError(
      'invalid-name',
      'The new name must be a single valid file name without path separators.',
    );
  }
  const source = absoluteInside(workspace.root, normalised);
  let info;
  try {
    info = await fsp.lstat(source);
  } catch {
    throw new WorkspaceError('not-found', 'The requested file does not exist.', 404);
  }
  if (!info.isFile()) {
    throw new WorkspaceError('not-a-file', 'Only files can be renamed.');
  }
  const target = path.join(path.dirname(source), targetName);
  if (!isInside(path.resolve(workspace.root), target)) {
    throw new WorkspaceError('invalid-path', 'The path must stay inside the workspace.');
  }
  if (target !== source) {
    try {
      await fsp.lstat(target);
      throw new WorkspaceError('conflict', 'A file with that name already exists.', 409);
    } catch (error) {
      if (error instanceof WorkspaceError) throw error;
      // The target does not exist, which is what rename needs.
    }
    try {
      await fsp.rename(source, target);
    } catch (error) {
      throw new WorkspaceError(
        'rename-failed',
        `The file could not be renamed: ${
          error instanceof Error ? error.message : String(error)
        }`,
        500,
      );
    }
  }
  return {
    path: toPosixRelative(workspace.root, target),
    name: targetName,
  };
}

/** Create one directory inside the workspace and return its relative path. */
export async function ensureWorkspaceDirectory(workspace, relativePath) {
  const normalised = normaliseRelativePath(relativePath);
  if (!normalised) {
    throw new WorkspaceError('invalid-path', 'A directory path is required.');
  }
  const absolute = absoluteInside(workspace.root, normalised);
  try {
    await fsp.mkdir(absolute, { recursive: true });
  } catch (error) {
    throw new WorkspaceError(
      'mkdir-failed',
      `The workspace directory could not be created: ${
        error instanceof Error ? error.message : String(error)
      }`,
      500,
    );
  }
  return { path: normalised, name: path.basename(absolute) };
}

/**
 * Write a file at a workspace-relative path. Parent directories are created.
 * With `unique`, an existing file is never overwritten; a numeric suffix is
 * added and the actual stored name is returned.
 */
export async function writeWorkspaceFile(workspace, relativePath, data, options = {}) {
  const normalised = normaliseRelativePath(relativePath);
  if (!normalised) {
    throw new WorkspaceError('invalid-path', 'A file path is required.');
  }
  if (!Buffer.isBuffer(data)) {
    throw new WorkspaceError('invalid-data', 'File data must be a Buffer.');
  }
  if (data.length > MAX_UPLOAD_BYTES) {
    throw new WorkspaceError(
      'file-too-large',
      `The file is larger than ${Math.round(MAX_UPLOAD_BYTES / (1024 * 1024))} MB.`,
      413,
    );
  }
  const absolute = absoluteInside(workspace.root, normalised);
  const parent = path.dirname(absolute);
  await fsp.mkdir(parent, { recursive: true });
  let target = absolute;
  let storedName = path.basename(absolute);
  if (options.unique) {
    target = await uniqueUploadPath(parent, storedName).then(({ absolute: next }) => next);
    storedName = path.basename(target);
  }
  try {
    await fsp.writeFile(target, data, options.unique ? { flag: 'wx' } : undefined);
  } catch (error) {
    throw new WorkspaceError(
      'write-failed',
      `The workspace file could not be written: ${
        error instanceof Error ? error.message : String(error)
      }`,
      500,
    );
  }
  const info = await fsp.stat(target);
  const storedRelative = toPosixRelative(workspace.root, target);
  return {
    path: storedRelative,
    name: storedName,
    size: info.size,
    mimeType: mimeTypeForName(storedName),
  };
}
