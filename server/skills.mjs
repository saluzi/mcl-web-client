/**
 * PM service skill deployment.
 *
 * Skills are delivered by each PM service as a ZIP or tar.gz archive whose
 * contents live below one directory named after the skill. The assistant
 * bridge unpacks them into the backend-specific skills directory:
 *   dsh    -> `<workspace>/.dsh/skills/<name>`
 *   claude -> `<workspace>/.claude/skills/<name>`
 * Claude Code skills additionally need a `SKILL.md` with YAML frontmatter
 * carrying non-empty `name` and `description`; for the Claude target missing
 * or incomplete metadata is adapted during deployment (other targets keep the
 * archive verbatim).
 *
 * Archives are untrusted input from a remote service. Every entry path is
 * validated against the declared skill directory, links and devices are
 * rejected, and file count / total uncompressed size are capped. A broken or
 * malicious package only fails that skill; previously deployed skills are kept.
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { unzipSync } from 'fflate';
import YAML from 'yaml';

export const SKILLS_DIRECTORIES = Object.freeze({
  dsh: path.join('.dsh', 'skills'),
  claude: path.join('.claude', 'skills'),
});
export const SKILLS_DIRECTORY = SKILLS_DIRECTORIES.dsh;
export const MAX_SKILL_ARCHIVE_BYTES = 32 * 1024 * 1024;
export const MAX_SKILLS_PER_DEPLOY = 200;
const MAX_SKILL_FILES = 5000;
const MAX_SKILL_UNCOMPRESSED_BYTES = 128 * 1024 * 1024;
const MAX_TAR_BYTES = MAX_SKILL_UNCOMPRESSED_BYTES + 16 * 1024 * 1024;
const MAX_PATH_LENGTH = 4096;
const WINDOWS_RESERVED_NAMES =
  /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;

export class SkillDeployError extends Error {
  constructor(code, message, statusCode = 400) {
    super(message);
    this.name = 'SkillDeployError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

function isInside(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

/** Normalise an assistant backend id to a skills target backend. */
export function normaliseSkillBackend(value) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') {
    throw new SkillDeployError(
      'invalid-backend',
      `Unsupported skills backend: ${String(value)}. Supported backends: ${Object.keys(SKILLS_DIRECTORIES).join(', ')}.`,
    );
  }
  const raw = value.trim().toLowerCase();
  if (!raw) return '';
  if (['dsh', 'deepseek', 'deepseek-harness', 'deepseek_harness'].includes(raw)) {
    return 'dsh';
  }
  if (['claude', 'claude-code', 'claude_code', 'anthropic'].includes(raw)) {
    return 'claude';
  }
  throw new SkillDeployError(
    'invalid-backend',
    `Unsupported skills backend "${value.trim()}". Supported backends: ${Object.keys(SKILLS_DIRECTORIES).join(', ')}.`,
  );
}

function posixPath(value) {
  return String(value).split(path.sep).join('/');
}

function normaliseSkillsDirectory(value) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') {
    throw new SkillDeployError('invalid-directory', 'The skills directory must be a string.');
  }
  let text = value.replace(/\\/g, '/').trim();
  while (text.startsWith('./')) text = text.slice(2);
  text = text.replace(/\/+$/, '');
  if (!text || text.startsWith('/') || /^[A-Za-z]:/.test(text)) {
    throw new SkillDeployError(
      'invalid-directory',
      `Unsupported skills directory "${value}".`,
    );
  }
  const segments = text.split('/');
  if (
    segments.some(
      (segment) =>
        !segment ||
        segment === '.' ||
        segment === '..' ||
        /[\u0000-\u001f\u007f]/.test(segment),
    )
  ) {
    throw new SkillDeployError(
      'invalid-directory',
      `Unsupported skills directory "${value}".`,
    );
  }
  return segments.join('/');
}

/**
 * Resolve the target skills root from an optional backend and/or explicit
 * directory. Only the known backend roots (`.dsh/skills`, `.claude/skills`) are
 * accepted; an explicit directory must match the backend when both are given.
 */
export function resolveSkillsTarget(options = {}) {
  const requestedBackend = normaliseSkillBackend(options?.backend);
  const requestedDirectory = normaliseSkillsDirectory(options?.directory);
  const supportedDirectories = Object.values(SKILLS_DIRECTORIES).map(posixPath);
  let backend = requestedBackend;
  if (requestedDirectory) {
    const match = Object.entries(SKILLS_DIRECTORIES).find(
      ([, directory]) => posixPath(directory) === requestedDirectory,
    );
    if (!match) {
      throw new SkillDeployError(
        'invalid-directory',
        `Unsupported skills directory "${requestedDirectory}". Supported directories: ${supportedDirectories.join(', ')}.`,
      );
    }
    if (backend && backend !== match[0]) {
      throw new SkillDeployError(
        'invalid-target',
        `Backend "${backend}" does not match skills directory "${requestedDirectory}" (expected "${posixPath(SKILLS_DIRECTORIES[backend])}").`,
      );
    }
    backend = match[0];
  }
  if (!backend) backend = 'dsh';
  const relativePath = SKILLS_DIRECTORIES[backend];
  return {
    backend,
    relativePath,
    directory: posixPath(relativePath),
  };
}

function readSkillName(value) {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name) throw new SkillDeployError('invalid-skill', 'A skill has no name.');
  if (name.length > 100) {
    throw new SkillDeployError('invalid-skill', `Skill name is too long: ${name.slice(0, 40)}…`);
  }
  if (
    name === '.' ||
    name === '..' ||
    name.startsWith('.') ||
    /[\/\\\u0000-\u001f\u007f:*?"<>|]/.test(name) ||
    WINDOWS_RESERVED_NAMES.test(name)
  ) {
    throw new SkillDeployError('invalid-skill', `Unsafe skill name: ${name}`);
  }
  return name;
}

function readSkillVersion(value) {
  const version =
    typeof value === 'string' ? value.replace(/^﻿/, '').trim() : '';
  if (!version) {
    throw new SkillDeployError('invalid-version', 'A skill has no version.');
  }
  if (version.length > 200 || /[\u0000-\u001f\u007f]/.test(version)) {
    throw new SkillDeployError('invalid-version', 'The skill version is invalid.');
  }
  return version;
}

function normaliseArchivePath(value) {
  let text = String(value ?? '').replace(/\\/g, '/').trim();
  while (text.startsWith('./')) text = text.slice(2);
  if (!text) throw new SkillDeployError('invalid-archive', 'The archive contains an empty path.');
  if (text.length > MAX_PATH_LENGTH) {
    throw new SkillDeployError('invalid-archive', 'The archive contains an overly long path.');
  }
  if (text.startsWith('/') || /^[A-Za-z]:/.test(text)) {
    throw new SkillDeployError('invalid-archive', `Unsafe absolute archive path: ${text}`);
  }
  text = text.replace(/\/+$/, '');
  if (!text) throw new SkillDeployError('invalid-archive', 'The archive contains an empty path.');
  const segments = text.split('/');
  if (
    segments.some(
      (segment) =>
        !segment ||
        segment === '.' ||
        segment === '..' ||
        /[\u0000-\u001f\u007f]/.test(segment),
    )
  ) {
    throw new SkillDeployError('invalid-archive', `Unsafe archive path: ${text}`);
  }
  return segments.join('/');
}

function decodeText(bytes) {
  return Buffer.from(bytes).toString('utf8');
}

function readTarString(buffer, offset, length) {
  let end = offset;
  while (end < offset + length && buffer[end] !== 0) end += 1;
  return buffer.subarray(offset, end).toString('utf8').trim();
}

function readTarOctal(buffer, offset, length) {
  if (buffer[offset] & 0x80) {
    let value = 0;
    for (let index = 1; index < length; index += 1) {
      value = value * 256 + buffer[offset + index];
    }
    return value;
  }
  let text = '';
  for (let index = 0; index < length; index += 1) {
    const byte = buffer[offset + index];
    if (byte === 0 || byte === 0x20) break;
    text += String.fromCharCode(byte);
  }
  const value = Number.parseInt(text || '0', 8);
  return Number.isFinite(value) ? value : 0;
}

function parsePaxExtended(data) {
  const text = decodeText(data);
  const result = {};
  let cursor = 0;
  while (cursor < text.length) {
    const space = text.indexOf(' ', cursor);
    if (space < 0) break;
    const length = Number.parseInt(text.slice(cursor, space), 10);
    if (!Number.isFinite(length) || length <= 0) break;
    const record = text.slice(space + 1, cursor + length).replace(/\n$/, '');
    const equals = record.indexOf('=');
    if (equals > 0) result[record.slice(0, equals)] = record.slice(equals + 1);
    cursor += length;
  }
  return result;
}

/** Minimal USTAR / GNU / PAX tar reader. Links and device nodes are rejected. */
function parseTar(bytes) {
  const buffer = Buffer.from(bytes);
  const files = new Map();
  let offset = 0;
  let pendingPath = null;
  let pendingSize = null;
  let total = 0;
  while (offset + 512 <= buffer.length) {
    const header = buffer.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const name = readTarString(header, 0, 100);
    const prefix = readTarString(header, 345, 155);
    const type = String.fromCharCode(header[156] || 0);
    const size = pendingSize ?? readTarOctal(header, 124, 12);
    const dataStart = offset + 512;
    const dataEnd = dataStart + size;
    if (!Number.isFinite(size) || size < 0 || dataEnd > buffer.length) {
      throw new SkillDeployError('invalid-archive', 'The tar archive is truncated.');
    }
    const data = buffer.subarray(dataStart, dataEnd);

    if (type === 'L' || type === 'K') {
      throw new SkillDeployError('invalid-archive', 'Long-link tar entries are not supported.');
    }
    if (type === 'x' || type === 'g') {
      if (type === 'x') {
        const pax = parsePaxExtended(data);
        if (pax.path) pendingPath = pax.path;
        if (pax.size && Number.isFinite(Number(pax.size))) pendingSize = Number(pax.size);
      }
      offset = dataStart + Math.ceil(size / 512) * 512;
      continue;
    }
    if (type === '1' || type === '2') {
      throw new SkillDeployError('invalid-archive', 'Links are not allowed in skill archives.');
    }
    if (type !== '0' && type !== '\0' && type !== '5') {
      throw new SkillDeployError(
        'invalid-archive',
        'Only regular files and directories are allowed in skill archives.',
      );
    }
    if (type === '0' || type === '\0') {
      const rawPath = pendingPath ?? (prefix ? `${prefix}/${name}` : name);
      const archivePath = normaliseArchivePath(rawPath);
      if (files.has(archivePath)) {
        throw new SkillDeployError(
          'invalid-archive',
          `The archive contains the same path twice: ${archivePath}`,
        );
      }
      total += data.length;
      if (total > MAX_SKILL_UNCOMPRESSED_BYTES) {
        throw new SkillDeployError(
          'archive-too-large',
          'The uncompressed skill exceeds the size limit.',
        );
      }
      if (files.size >= MAX_SKILL_FILES) {
        throw new SkillDeployError('archive-too-large', 'The skill contains too many files.');
      }
      files.set(archivePath, data);
    }
    pendingPath = null;
    pendingSize = null;
    offset = dataStart + Math.ceil(size / 512) * 512;
  }
  return files;
}

/**
 * Inspect a ZIP central directory before decompressing so a small archive
 * cannot force a huge allocation. ZIP64 entries are rejected because the
 * skill limits are far below the 4 GB ZIP64 threshold.
 */
function checkZipLimits(bytes) {
  const buffer = Buffer.from(bytes);
  const earliest = Math.max(0, buffer.length - 22 - 0xffff);
  let eocd = -1;
  for (let index = buffer.length - 22; index >= earliest; index -= 1) {
    if (buffer.readUInt32LE(index) !== 0x06054b50) continue;
    // Reject a signature that only appears inside the archive comment.
    const commentLength = buffer.readUInt16LE(index + 20);
    if (index + 22 + commentLength === buffer.length) {
      eocd = index;
      break;
    }
  }
  if (eocd < 0) throw new SkillDeployError('invalid-archive', 'The ZIP archive is truncated.');
  const count = buffer.readUInt16LE(eocd + 10);
  const directorySize = buffer.readUInt32LE(eocd + 12);
  const directoryOffset = buffer.readUInt32LE(eocd + 16);
  if (count > MAX_SKILL_FILES) {
    throw new SkillDeployError('archive-too-large', 'The skill contains too many files.');
  }
  if (directoryOffset + directorySize > buffer.length) {
    throw new SkillDeployError('invalid-archive', 'The ZIP central directory is truncated.');
  }
  let offset = directoryOffset;
  let total = 0;
  for (let index = 0; index < count; index += 1) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== 0x02014b50) {
      throw new SkillDeployError('invalid-archive', 'The ZIP central directory is malformed.');
    }
    const flags = buffer.readUInt16LE(offset + 8);
    const uncompressed = buffer.readUInt32LE(offset + 24);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    if (flags & 0x1) {
      throw new SkillDeployError('invalid-archive', 'Encrypted ZIP entries are not supported.');
    }
    if (uncompressed === 0xffffffff) {
      throw new SkillDeployError('archive-too-large', 'ZIP64 skill archives are not supported.');
    }
    total += uncompressed;
    if (total > MAX_SKILL_UNCOMPRESSED_BYTES) {
      throw new SkillDeployError(
        'archive-too-large',
        'The uncompressed skill exceeds the size limit.',
      );
    }
    offset += 46 + nameLength + extraLength + commentLength;
  }
}

function readCompression(value) {
  const compression = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (compression === 'zip') return 'zip';
  if (compression === 'tar.gz' || compression === 'tgz') return 'tar.gz';
  throw new SkillDeployError(
    'unsupported-compression',
    `Unsupported skill compression: ${compression || '(missing)'}`,
  );
}

function decodeArchive(entry) {
  const rawContent = typeof entry.content === 'string' ? entry.content.trim() : '';
  if (!rawContent) {
    throw new SkillDeployError('invalid-archive', 'The skill archive is empty.');
  }
  if (!/^[A-Za-z0-9+/=\s]+$/.test(rawContent)) {
    throw new SkillDeployError('invalid-archive', 'The skill archive is not valid base64.');
  }
  let bytes;
  try {
    bytes = Buffer.from(rawContent, 'base64');
  } catch {
    throw new SkillDeployError('invalid-archive', 'The skill archive is not valid base64.');
  }
  if (bytes.length === 0) {
    throw new SkillDeployError('invalid-archive', 'The skill archive is empty.');
  }
  if (bytes.length > MAX_SKILL_ARCHIVE_BYTES) {
    throw new SkillDeployError('archive-too-large', 'The skill archive exceeds the size limit.');
  }
  const compression = readCompression(entry.compression);
  if (compression === 'zip') {
    if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
      throw new SkillDeployError('invalid-archive', 'The skill is not a ZIP archive.');
    }
    checkZipLimits(bytes);
    try {
      const entries = unzipSync(new Uint8Array(bytes));
      let total = 0;
      let count = 0;
      for (const data of Object.values(entries)) {
        total += data.length;
        count += 1;
        if (total > MAX_SKILL_UNCOMPRESSED_BYTES || count > MAX_SKILL_FILES) {
          throw new SkillDeployError(
            'archive-too-large',
            'The uncompressed skill exceeds the size limit.',
          );
        }
      }
      return new Map(Object.entries(entries));
    } catch (error) {
      if (error instanceof SkillDeployError) throw error;
      throw new SkillDeployError(
        'invalid-archive',
        `Could not read the ZIP archive: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) {
    throw new SkillDeployError('invalid-archive', 'The skill is not a gzip archive.');
  }
  let tar;
  try {
    tar = gunzipSync(bytes, { maxOutputLength: MAX_TAR_BYTES });
  } catch (error) {
    const tooLarge = error?.code === 'ERR_BUFFER_TOO_LARGE';
    throw new SkillDeployError(
      tooLarge ? 'archive-too-large' : 'invalid-archive',
      `Could not decompress the tar.gz archive: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  if (tar.length > MAX_TAR_BYTES) {
    throw new SkillDeployError('archive-too-large', 'The uncompressed skill exceeds the size limit.');
  }
  return parseTar(tar);
}

/**
 * Decode one archive and return its files relative to the skill directory.
 * The archive must contain `version` and every entry must sit below `<name>/`.
 */
function readSkillFiles(entry, name, version) {
  const files = decodeArchive(entry);
  const prefix = `${name}/`;
  const relativeFiles = new Map();
  for (const [rawPath, data] of files) {
    const directoryEntry = /[\\/]$/.test(String(rawPath));
    const archivePath = normaliseArchivePath(rawPath);
    if (!archivePath.startsWith(prefix)) {
      // A ZIP normally stores its top-level directory as "name/". Ignore those
      // explicit directory entries, but reject anything outside the skill.
      if (directoryEntry && archivePath === name) continue;
      throw new SkillDeployError(
        'invalid-archive',
        `Archive entry "${archivePath}" is not inside the "${name}" directory.`,
      );
    }
    if (directoryEntry) continue;
    const relative = archivePath.slice(prefix.length);
    if (!relative) continue;
    if (relativeFiles.has(relative)) {
      throw new SkillDeployError(
        'invalid-archive',
        `The archive contains the same path twice: ${relative}`,
      );
    }
    if (relativeFiles.size >= MAX_SKILL_FILES) {
      throw new SkillDeployError('archive-too-large', 'The skill contains too many files.');
    }
    relativeFiles.set(relative, data);
  }
  const versionFile = relativeFiles.get('version');
  if (!versionFile) {
    throw new SkillDeployError('invalid-archive', `The "${name}" archive has no version file.`);
  }
  const fileVersion = decodeText(versionFile).replace(/^﻿/, '').trim();
  if (!fileVersion) {
    throw new SkillDeployError('invalid-version', 'The version file is empty.');
  }
  if (fileVersion !== version) {
    throw new SkillDeployError(
      'version-mismatch',
      `The service version "${version}" does not match the archive version "${fileVersion}".`,
    );
  }
  return relativeFiles;
}

async function lstatOrNull(target) {
  try {
    return await fsp.lstat(target);
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Windows can briefly refuse a directory rename while a scanner holds it. */
async function renameWithRetry(source, target) {
  let lastError = null;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      await fsp.rename(source, target);
      return;
    } catch (error) {
      lastError = error;
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(error?.code)) throw error;
      await delay(100);
    }
  }
  throw lastError;
}

async function ensureSkillsRoot(workspaceRoot, relativePath) {
  const directory = posixPath(relativePath || SKILLS_DIRECTORIES.dsh);
  const segments = directory.split('/');
  let current = workspaceRoot;
  for (const [index, segment] of segments.entries()) {
    const next = path.join(current, segment);
    const existing = await lstatOrNull(next);
    if (existing) {
      if (existing.isSymbolicLink() || !existing.isDirectory()) {
        throw new SkillDeployError(
          'unsafe-workspace',
          `The ${segments.slice(0, index + 1).join('/')} path is not a plain directory.`,
        );
      }
    } else {
      await fsp.mkdir(next, { recursive: false });
    }
    current = next;
  }
  return current;
}

async function readInstalledVersion(skillsRoot, name) {
  const target = path.join(skillsRoot, name);
  const stat = await lstatOrNull(target);
  if (!stat) return { exists: false, version: null };
  if (stat.isSymbolicLink()) {
    throw new SkillDeployError('unsafe-workspace', `The deployed skill "${name}" is a symlink.`);
  }
  if (!stat.isDirectory()) return { exists: true, version: null };
  try {
    const value = await fsp.readFile(path.join(target, 'version'), 'utf8');
    return { exists: true, version: value.replace(/^﻿/, '').trim() || null };
  } catch (error) {
    if (error?.code === 'ENOENT') return { exists: true, version: null };
    throw error;
  }
}

async function writeFilesInto(directory, files) {
  await fsp.mkdir(directory, { recursive: true });
  for (const [relative, data] of files) {
    const destination = path.join(directory, ...relative.split('/'));
    if (!isInside(directory, destination)) {
      throw new SkillDeployError(
        'invalid-archive',
        `Archive entry "${relative}" escapes the skill directory.`,
      );
    }
    await fsp.mkdir(path.dirname(destination), { recursive: true });
    await fsp.writeFile(destination, data, { flag: 'wx' });
  }
}

/**
 * Last-resort replacement for Windows environments that hold the directory
 * handle and refuse rename(). File removal inside the directory usually still
 * works; the new archive was fully validated before this point.
 */
async function replaceDirectoryInPlace(target, files) {
  const stat = await lstatOrNull(target);
  if (stat?.isSymbolicLink()) {
    throw new SkillDeployError('unsafe-workspace', 'The deployed skill is a symlink.');
  }
  if (stat && !stat.isDirectory()) {
    await fsp.rm(target, { force: true, maxRetries: 5, retryDelay: 100 });
  } else if (stat) {
    for (const entry of await fsp.readdir(target)) {
      await fsp.rm(path.join(target, entry), {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      });
    }
  }
  await writeFilesInto(target, files);
}

function cleanClaudeSkillDescription(value) {
  const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  if (!text) return '';
  return text.length > 1000 ? `${text.slice(0, 997)}...` : text;
}

function deriveClaudeSkillDescription(body, name) {
  for (const rawLine of String(body ?? '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith('#') || line.startsWith('```') || line.startsWith('|')) continue;
    const cleaned = cleanClaudeSkillDescription(
      line.replace(/^[-*+]\s+/, '').replace(/[*_`]/g, ''),
    );
    if (cleaned) return cleaned;
  }
  return `PM service skill "${name}".`;
}

function splitSkillMarkdown(text) {
  const source = String(text ?? '').replace(/^\uFEFF/, '');
  const match = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(source);
  if (!match) {
    return { data: null, body: source };
  }
  let data = null;
  try {
    const parsed = YAML.parse(match[1]);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      data = parsed;
    }
  } catch {
    // Broken frontmatter is rebuilt below while keeping the document body.
  }
  return { data, body: source.slice(match[0].length) };
}

/**
 * Claude Code requires every `.claude/skills/<name>/SKILL.md` to carry YAML
 * frontmatter with non-empty `name` and `description` fields. PM service
 * archives may omit SKILL.md or ship plain Markdown; adapt those packages for
 * the Claude target while leaving already valid metadata untouched.
 */
function adaptClaudeSkillFiles(files, name, entry) {
  const existing = files.get('SKILL.md');
  const text = existing ? decodeText(existing) : '';
  const parsed = splitSkillMarkdown(text);
  const data = parsed.data ? { ...parsed.data } : {};
  let changed = !parsed.data;
  const existingName = typeof data.name === 'string' ? data.name.trim() : '';
  if (!existingName) {
    data.name = name;
    changed = true;
  }
  const existingDescription =
    typeof data.description === 'string' ? data.description.trim() : '';
  if (!existingDescription) {
    const provided = cleanClaudeSkillDescription(entry?.description);
    data.description = provided || deriveClaudeSkillDescription(parsed.body, name);
    changed = true;
  }
  if (!changed) return files;
  let body = existing
    ? parsed.body
    : `# ${name}\n\n${data.description}\n`;
  body = body.replace(/^\r?\n+/, '');
  const frontmatter = YAML.stringify(data).trimEnd();
  const content = `---\n${frontmatter}\n---\n\n${body}${
    body.endsWith('\n') || !body ? '' : '\n'
  }`;
  const adapted = new Map(files);
  adapted.set('SKILL.md', Buffer.from(content, 'utf8'));
  return adapted;
}

async function deployOne(skillsRoot, entry, skillsTarget) {
  const name = readSkillName(entry?.name);
  const version = readSkillVersion(entry?.version);
  const target = path.join(skillsRoot, name);
  const current = await readInstalledVersion(skillsRoot, name);
  if (current.version === version) {
    return { name, version, status: 'unchanged', files: 0 };
  }

  // Decode before touching the live directory so a bad package cannot erase a
  // working installation.
  let files = readSkillFiles(entry, name, version);
  if (skillsTarget.backend === 'claude') {
    files = adaptClaudeSkillFiles(files, name, entry);
  }
  // Stage next to `skills/` rather than inside it so the agent never sees a
  // half-written skill, even transiently.
  const tempDir = path.join(path.dirname(skillsRoot), `.deploy-${randomUUID()}`);
  await fsp.mkdir(tempDir, { recursive: false });
  try {
    await writeFilesInto(tempDir, files);

    let backup = null;
    try {
      if (current.exists) {
        backup = path.join(path.dirname(skillsRoot), `.backup-${randomUUID()}`);
        await renameWithRetry(target, backup);
      }
      try {
        await renameWithRetry(tempDir, target);
      } catch (error) {
        if (backup) {
          await renameWithRetry(backup, target).catch(() => {});
          backup = null;
        }
        throw error;
      }
    } catch (error) {
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(error?.code)) {
        if (backup) await renameWithRetry(backup, target).catch(() => {});
        throw error;
      }
      // The live directory could not be renamed (common on Windows while a
      // scanner or watcher holds it). Replace its contents in place.
      if (backup) {
        await renameWithRetry(backup, target).catch(() => {});
        backup = null;
      }
      await replaceDirectoryInPlace(target, files);
    }
    if (backup) {
      await fsp.rm(backup, {
        recursive: true,
        force: true,
        maxRetries: 3,
        retryDelay: 100,
      });
    }
    return {
      name,
      version,
      status: current.exists ? 'updated' : 'installed',
      files: files.size,
    };
  } finally {
    await fsp
      .rm(tempDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
      .catch(() => {});
  }
}

/**
 * Deploy a list of `{name, version, compression, content}` skill packages.
 * Each skill is independent: failures are reported in its result slot and do
 * not stop the others.
 */
export async function deployPmSkills(workspace, entries, options = {}) {
  const rawRoot = typeof workspace === 'string' ? workspace : workspace?.root;
  if (typeof rawRoot !== 'string' || !rawRoot.trim()) {
    throw new SkillDeployError('invalid-workspace', 'A workspace is required.');
  }
  const workspaceRoot = path.resolve(rawRoot);
  if (!Array.isArray(entries)) {
    throw new SkillDeployError('invalid-skills', 'skills must be an array.');
  }
  if (entries.length > MAX_SKILLS_PER_DEPLOY) {
    throw new SkillDeployError('too-many-skills', 'Too many skills in one deployment.');
  }
  const target = resolveSkillsTarget(options);
  const skillsRoot = await ensureSkillsRoot(workspaceRoot, target.relativePath);

  const results = [];
  const seen = new Set();
  for (const entry of entries) {
    let name = '';
    try {
      name = readSkillName(entry?.name);
      if (seen.has(name)) {
        throw new SkillDeployError(
          'duplicate-skill',
          `The deployment contains the skill "${name}" more than once.`,
        );
      }
      seen.add(name);
      const result = await deployOne(skillsRoot, entry, target);
      results.push({ ...result, serviceUrl: entry?.serviceUrl ?? null });
    } catch (error) {
      results.push({
        name: name || null,
        version: typeof entry?.version === 'string' ? entry.version : null,
        status: 'failed',
        files: 0,
        serviceUrl: entry?.serviceUrl ?? null,
        error: error instanceof Error ? error.message : String(error),
        code: error?.code ?? 'skill-failed',
      });
    }
  }
  const counts = {
    total: results.length,
    installed: results.filter((result) => result.status === 'installed').length,
    updated: results.filter((result) => result.status === 'updated').length,
    unchanged: results.filter((result) => result.status === 'unchanged').length,
    failed: results.filter((result) => result.status === 'failed').length,
  };
  return {
    backend: target.backend,
    directory: target.directory,
    results,
    counts,
  };
}