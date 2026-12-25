#!/usr/bin/env node
/**
 * mcl-web assistant bridge.
 *
 * A deliberately small HTTP/SSE adapter between assistant-ui's legacy
 * `data-stream` protocol and a DeepSeek Harness (DSH) SDK runtime.
 *
 * The bridge never re-implements DSH behaviour: it spawns the stock
 * `dsh --profile sdk` process through the official SDK client, subscribes to
 * the documented `session.event` / `subagent.*` notifications, and translates
 * them into the public data-stream chunks understood by
 * `@assistant-ui/react-data-stream`. DSH upgrades that keep that protocol
 * therefore need no bridge changes.
 *
 * Usage:
 *   node server/assistant_bridge.mjs [--port 8030] [--mock]
 *
 * See `node server/assistant_bridge.mjs --help` for every option.
 */
import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import YAML from 'yaml';
import {
  deleteWorkspaceEntry,
  describeWorkspace,
  ensureWorkspaceDirectory,
  listWorkspace,
  MAX_UPLOAD_BYTES,
  renameWorkspaceFile,
  resolveWorkspaceFile,
  resolveWorkspacePath,
  saveWorkspaceUpload,
  writeWorkspaceFile,
} from './workspace.mjs';
import { deployPmSkills } from './skills.mjs';

const VERSION = '0.1.0';
const MAX_BODY_BYTES = 2 * 1024 * 1024;
// Skill deployment carries base64 archives in a JSON envelope. The bridge
// still enforces per-archive and uncompressed-size limits in skills.mjs.
const MAX_SKILLS_BODY_BYTES = 64 * 1024 * 1024;
const MAX_TOOL_TEXT = 200_000;

const BACKEND_IDS = ['dsh', 'claude'];
const CLAUDE_PROVIDER = 'anthropic';
// `default` means "do not pass --model": Claude Code uses its own configured
// default model, which also works with custom Anthropic-compatible gateways.
const CLAUDE_DEFAULT_MODEL = 'default';
const CLAUDE_MODELS = [
  { id: 'default', label: 'Claude Code default' },
  { id: 'claude-opus-5-6', label: 'Claude Opus 5.6' },
  { id: 'claude-sonnet-5-6', label: 'Claude Sonnet 5.6' },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5' },
  { id: 'claude-fable-5-2', label: 'Claude Fable 5.2' },
];
const CLAUDE_PERMISSION_MODES = new Set([
  'default',
  'acceptEdits',
  'auto',
  'bypassPermissions',
  'manual',
  'dontAsk',
  'plan',
]);

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

const HELP = `mcl-web assistant bridge ${VERSION}

Bridges the browser assistant-ui chat panel to a selectable coding-agent backend:
DeepSeek Harness (dsh) or Claude Code (claude CLI). The backend can be chosen
per request (chat body backend / models?backend= / config?backend=) so the web
settings can switch between installed backends without restarting the bridge.

Usage:
  node server/assistant_bridge.mjs [options]

Options:
  --host <address>          Bind address (default 127.0.0.1)
  --port <number>           HTTP port (default 8030)
  --backend <id>            Default backend: dsh or claude (default: dsh)
  --mock                    Serve a deterministic mock agent (no backend/model)
  --provider <name>         Default DSH provider route (default: DSH's own config)
  --model <name>            Default model (dsh: DSH config; claude: Claude model id)
  --max-tokens <number>     Optional output token cap (DSH)
  --workspace <name>        Workspace below ./workspaces used as the agent's
                            working directory (default: default; nested allowed)
  --cwd <dir>               Legacy alias for an absolute workspace directory
                            (must also stay inside ./workspaces)
  --dsh-command <command>   DSH executable (default: local @deepseek-ai/dsh)
  --dsh-args <json>         Extra JSON array of arguments appended to the DSH command
  --claude-command <cmd>    Claude Code executable path (default: bundled Claude
                            Agent SDK executable)
  --claude-args <json>      Extra JSON array of CLI arguments (permission flags
                            such as --allowedTools/--permission-mode are folded
                            into the SDK options; others pass through)
  --claude-permission-mode <mode>
                            Claude permission mode (default: bypassPermissions;
                            choices: default, acceptEdits, auto,
                            bypassPermissions, manual/dontAsk, plan)
  --claude-allowed-tools <list>
                            Comma-separated or JSON list of pre-authorized tools
                            (e.g. "Read,Write,Edit,Glob,Grep")
  --claude-disallowed-tools <list>
                            Comma-separated or JSON list of denied tools
  --claude-permission-prompts <host|none>
                            Interactive permission prompts: host (default,
                            Web UI approval via canUseTool for non-bypass
                            modes) or none (auto-deny); bypassPermissions
                            never prompts
  --permission-timeout-ms <ms>
                            Deny an unanswered Web permission request after this
                            long (default 300000)
  --filebrowser-root <dir>  File Browser data root; enables per-user scopes
  --internal-token <token>  Shared secret required when File Browser mode is on
  --token <token>           Require "Authorization: Bearer <token>" on /api routes
  --allow-origin <list>     Comma-separated origins, or * (default *)
  --turn-timeout-ms <ms>    Abort an idle HTTP stream after this long (default 1800000)
  --quiet                   Only log warnings and errors
  --help                    Show this help

Environment:
  MCL_ASSISTANT_HOST, MCL_ASSISTANT_PORT, MCL_ASSISTANT_MOCK,
  MCL_ASSISTANT_BACKEND, MCL_ASSISTANT_PROVIDER, MCL_ASSISTANT_MODEL,
  MCL_ASSISTANT_MAX_TOKENS, MCL_ASSISTANT_WORKSPACE, MCL_ASSISTANT_CWD,
  MCL_ASSISTANT_TOKEN, MCL_ASSISTANT_FILEBROWSER_ROOT,
  MCL_ASSISTANT_INTERNAL_TOKEN, MCL_ASSISTANT_ALLOW_ORIGINS,
  MCL_ASSISTANT_TURN_TIMEOUT_MS, MCL_ASSISTANT_PERMISSION_TIMEOUT_MS,
  DSH_COMMAND, DSH_ARGS, CLAUDE_COMMAND, CLAUDE_ARGS,
  MCL_ASSISTANT_CLAUDE_COMMAND, MCL_ASSISTANT_CLAUDE_ARGS,
  MCL_ASSISTANT_CLAUDE_PERMISSION_MODE,
  MCL_ASSISTANT_CLAUDE_ALLOWED_TOOLS, MCL_ASSISTANT_CLAUDE_DISALLOWED_TOOLS,
  MCL_ASSISTANT_CLAUDE_PERMISSION_PROMPTS

Endpoints:
  GET  /health                     unauthenticated liveness + harness state (?backend=)
  GET  /api/assistant/health       same as /health (same-origin proxy friendly)
  GET  /api/assistant/config       effective bridge configuration (?backend=)
  GET  /api/assistant/models       backend model catalog (?backend=&refresh=1)
  GET  /api/assistant/workspace    list one workspace directory (?path=)
  GET  /api/assistant/workspace/file  read one workspace file (?path=)
  POST /api/assistant/workspace/write write one workspace file (?path=&unique=1)
  POST /api/assistant/workspace/mkdir create one workspace directory (?path=)
  POST /api/assistant/workspace/delete delete one workspace file or folder
  POST /api/assistant/workspace/rename rename one workspace file (?path=, ?name=)
  POST /api/assistant/skills/deploy   deploy PM skill archives (?backend=dsh|claude or ?directory=.dsh/skills|.claude/skills; dsh -> .dsh/skills, claude -> .claude/skills)
  POST /api/assistant/uploads      store an uploaded chat attachment
  GET  /api/assistant/permissions  list pending Claude tool permission requests
  POST /api/assistant/permissions/answer  allow/allow_session/deny a request
  POST /api/assistant/permissions/cancel  deny/cancel a pending permission request
  POST /api/assistant/chat         SSE data-stream chat (assistant-ui; body backend)
`;

function parseArguments(argv) {
  const values = new Map();
  const flags = new Set();
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const eq = token.indexOf('=');
    if (eq >= 0) {
      values.set(token.slice(2, eq), token.slice(eq + 1));
      continue;
    }
    const name = token.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      values.set(name, next);
      i += 1;
    } else {
      flags.add(name);
    }
  }
  return {
    value: (name) => values.get(name),
    flag: (name) => flags.has(name),
  };
}

function parseNumber(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function parseBoolean(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const normalised = String(value).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(normalised)) return true;
  if (['0', 'false', 'no', 'off'].includes(normalised)) return false;
  return fallback;
}

function readConfiguration(argv) {
  const args = parseArguments(argv);
  if (args.flag('help') || args.flag('h')) {
    process.stdout.write(HELP);
    process.exit(0);
  }

  const env = process.env;
  // The service directory is the repository root: `server/..`.
  const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  // `--workspace` names a directory below ./workspaces. The old `--cwd` flag
  // is accepted as a legacy absolute-directory spelling, but it must also
  // resolve inside ./workspaces; DSH's own profile lookup is independent of
  // the process cwd, so moving the session into a workspace is safe.
  const workspaceValue =
    args.value('workspace') ??
    env.MCL_ASSISTANT_WORKSPACE ??
    args.value('cwd') ??
    env.MCL_ASSISTANT_CWD ??
    '';
  const workspace = resolveWorkspacePath(projectRoot, workspaceValue);
  const filebrowserRootValue =
    args.value('filebrowser-root') ??
    env.MCL_ASSISTANT_FILEBROWSER_ROOT ??
    '';
  const filebrowserRoot = String(filebrowserRootValue).trim()
    ? path.resolve(String(filebrowserRootValue).trim())
    : null;
  const internalToken = String(
    args.value('internal-token') ??
      env.MCL_ASSISTANT_INTERNAL_TOKEN ??
      '',
  ).trim();
  const port = Math.round(
    parseNumber(args.value('port') ?? env.MCL_ASSISTANT_PORT, 8030),
  );
  const maxTokensRaw =
    args.value('max-tokens') ?? env.MCL_ASSISTANT_MAX_TOKENS ?? '';
  const maxTokens = maxTokensRaw === '' ? undefined : Number(maxTokensRaw);
  const backendRaw = String(
    args.value('backend') ?? env.MCL_ASSISTANT_BACKEND ?? '',
  ).trim();
  const backendId = normaliseBackendId(backendRaw);
  if (backendRaw && !backendId) {
    throw new Error(
      `Unknown assistant backend "${backendRaw}". Supported backends: ${BACKEND_IDS.join(', ')}.`,
    );
  }
  const claudePermissionMode = String(
    args.value('claude-permission-mode') ??
      env.MCL_ASSISTANT_CLAUDE_PERMISSION_MODE ??
      'bypassPermissions',
  ).trim() || 'bypassPermissions';
  if (!CLAUDE_PERMISSION_MODES.has(claudePermissionMode)) {
    throw new Error(
      `Unknown Claude permission mode "${claudePermissionMode}". Supported modes: ${[...CLAUDE_PERMISSION_MODES].join(', ')}.`,
    );
  }
  const claudePermissionPrompts = String(
    args.value('claude-permission-prompts') ??
      env.MCL_ASSISTANT_CLAUDE_PERMISSION_PROMPTS ??
      'host',
  ).trim() || 'host';
  if (!['host', 'none'].includes(claudePermissionPrompts)) {
    throw new Error(
      `Unknown Claude permission prompt target "${claudePermissionPrompts}". Use "host" or "none".`,
    );
  }
  const mock = args.flag('mock') || parseBoolean(env.MCL_ASSISTANT_MOCK, false);

  return {
    host: args.value('host') ?? env.MCL_ASSISTANT_HOST ?? '127.0.0.1',
    port: Number.isFinite(port) ? port : 8030,
    mock: mock || backendId === 'mock',
    backend: backendId === 'mock' || mock ? 'mock' : backendId || 'dsh',
    // Empty means "use the route configured in DSH's own profile"; the
    // catalog service fills it in from `dsh-agent-default-model` (or the first
    // configured provider when that entry is absent).
    provider: String(args.value('provider') ?? env.MCL_ASSISTANT_PROVIDER ?? '').trim(),
    model: String(args.value('model') ?? env.MCL_ASSISTANT_MODEL ?? '').trim(),
    maxTokens:
      maxTokens !== undefined && Number.isFinite(maxTokens) && maxTokens > 0
        ? Math.round(maxTokens)
        : undefined,
    cwd: workspace.root,
    workspace,
    filebrowserRoot,
    filebrowserMode: Boolean(filebrowserRoot),
    internalToken,
    dshCommand: args.value('dsh-command') ?? env.DSH_COMMAND ?? '',
    dshArgs: parseArgsList(args.value('dsh-args') ?? env.DSH_ARGS ?? ''),
    claudeCommand: String(
      args.value('claude-command') ??
        env.MCL_ASSISTANT_CLAUDE_COMMAND ??
        env.CLAUDE_COMMAND ??
        '',
    ).trim(),
    claudeArgs: parseArgsList(
      args.value('claude-args') ??
        env.MCL_ASSISTANT_CLAUDE_ARGS ??
        env.CLAUDE_ARGS ??
        '',
    ),
    claudePermissionMode,
    claudePermissionPrompts,
    claudeAllowedTools: parseToolList(
      args.value('claude-allowed-tools') ??
        env.MCL_ASSISTANT_CLAUDE_ALLOWED_TOOLS ??
        '',
    ),
    claudeDisallowedTools: parseToolList(
      args.value('claude-disallowed-tools') ??
        env.MCL_ASSISTANT_CLAUDE_DISALLOWED_TOOLS ??
        '',
    ),
    permissionTimeoutMs: Math.max(
      5000,
      parseNumber(
        args.value('permission-timeout-ms') ??
          env.MCL_ASSISTANT_PERMISSION_TIMEOUT_MS,
        300_000,
      ),
    ),
    token: args.value('token') ?? env.MCL_ASSISTANT_TOKEN ?? '',
    allowOrigins: String(
      args.value('allow-origin') ??
        env.MCL_ASSISTANT_ALLOW_ORIGINS ??
        '*',
    ),
    turnTimeoutMs: Math.max(
      15_000,
      parseNumber(
        args.value('turn-timeout-ms') ?? env.MCL_ASSISTANT_TURN_TIMEOUT_MS,
        30 * 60 * 1000,
      ),
    ),
    quiet: args.flag('quiet') || parseBoolean(env.MCL_ASSISTANT_QUIET, false),
  };
}

function normaliseBackendId(value) {
  const raw = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (!raw) return '';
  if (['dsh', 'deepseek', 'deepseek-harness', 'deepseek_harness'].includes(raw)) {
    return 'dsh';
  }
  if (['claude', 'claude-code', 'claude_code', 'anthropic'].includes(raw)) {
    return 'claude';
  }
  if (raw === 'mock') return 'mock';
  return '';
}

function parseArgsList(value) {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    if (Array.isArray(parsed) && parsed.every((item) => typeof item === 'string')) {
      return parsed;
    }
  } catch {
    // Fall through to the shell-like split below.
  }
  return String(value).match(/(?:[^\s"]+|"[^"]*")+/g)?.map((part) => part.replace(/^"|"$/g, '')) ?? [];
}

function parseToolList(value) {
  if (value === undefined || value === null) return [];
  if (Array.isArray(value)) {
    return value.map((item) => String(item).trim()).filter(Boolean);
  }
  const text = String(value).trim();
  if (!text) return [];
  try {
    const parsed = JSON.parse(text);
    if (Array.isArray(parsed)) {
      return parsed.map((item) => String(item).trim()).filter(Boolean);
    }
    if (typeof parsed === 'string' && parsed.trim()) return [parsed.trim()];
  } catch {
    // Comma/space separated list below.
  }
  return text
    .split(/[,\s]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

// ---------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------

function setCorsHeaders(config, req, res) {
  const origin = req.headers.origin;
  if (!origin) return;
  const allowed = config.allowOrigins
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  if (allowed.includes('*')) {
    res.setHeader('Access-Control-Allow-Origin', '*');
  } else if (allowed.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  } else {
    return;
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type, Authorization, X-MCL-Assistant-Session, X-MCL-Assistant-Backend, X-MCL-File-Name, X-MCL-File-Type',
  );
  res.setHeader(
    'Access-Control-Expose-Headers',
    'X-MCL-Assistant-Session, X-MCL-Assistant-Backend, X-Vercel-AI-Data-Stream',
  );
}

function sendJson(res, status, payload) {
  if (res.headersSent) {
    res.end();
    return;
  }
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function readJsonBody(req, limit = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(Object.assign(new Error('Request body is too large'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (size === 0) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Object.assign(new Error('Request body must be valid JSON'), { statusCode: 400 }));
      }
    });
    req.on('error', reject);
  });
}

/** Read a raw binary request body (chat attachment upload). */
function readRawBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(
          Object.assign(
            new Error(`The uploaded file is larger than ${Math.round(limit / (1024 * 1024))} MB.`),
            { statusCode: 413, code: 'upload-too-large' },
          ),
        );
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function headerText(req, name) {
  const value = req.headers[name];
  return Array.isArray(value) ? value[0] ?? '' : value ?? '';
}

function decodeHeaderText(value) {
  if (!value) return '';
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Collect the attachment metadata from the last user message. The browser
 * uploads files separately and stores the workspace-relative path in the
 * message part, so the chat body itself stays small; legacy inline data URLs
 * are still accepted and written to the workspace.
 */
async function prepareChatAttachments(workspace, messages) {
  if (!Array.isArray(messages)) return [];
  let lastUser = null;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]?.role === 'user') {
      lastUser = messages[i];
      break;
    }
  }
  if (!lastUser) return [];
  const parts = Array.isArray(lastUser.content)
    ? lastUser.content
    : Array.isArray(lastUser.parts)
      ? lastUser.parts
      : [];
  const attachments = [];
  const seen = new Set();
  for (const part of parts) {
    if (!part || typeof part !== 'object') continue;
    if (part.type !== 'file' && part.type !== 'image') continue;
    const payload =
      part.type === 'image'
        ? typeof part.image === 'string'
          ? part.image
          : ''
        : typeof part.data === 'string'
          ? part.data
          : '';
    const filename =
      typeof part.filename === 'string' && part.filename.trim()
        ? part.filename.trim()
        : 'attachment';
    const mimeType =
      typeof part.mimeType === 'string' && part.mimeType.trim()
        ? part.mimeType.trim()
        : typeof part.contentType === 'string'
          ? part.contentType
          : '';
    const dataUrl = /^data:([^;,]+)?(;base64)?,/i.exec(payload);
    if (dataUrl) {
      try {
        const header = dataUrl[0];
        const body = payload.slice(header.length);
        const buffer = dataUrl[2] ? Buffer.from(body, 'base64') : Buffer.from(decodeURIComponent(body));
        if (!buffer.length || buffer.length > MAX_UPLOAD_BYTES) continue;
        const saved = await saveWorkspaceUpload(workspace, {
          name: filename,
          data: buffer,
          mimeType: mimeType || dataUrl[1] || '',
        });
        if (!seen.has(saved.path)) {
          seen.add(saved.path);
          attachments.push(saved);
        }
      } catch {
        // A malformed inline payload is skipped; the text prompt still works.
      }
      continue;
    }
    // The normal path: an upload already stored in the workspace.
    if (!payload || /^[a-z][a-z0-9+.-]*:/i.test(payload)) continue;
    try {
      const file = await resolveWorkspaceFile(workspace, payload);
      if (seen.has(file.path)) continue;
      seen.add(file.path);
      attachments.push({
        name: filename,
        path: file.path,
        size: file.size,
        mimeType: mimeType || file.mimeType,
        kind: file.mimeType.startsWith('image/') ? 'image' : 'file',
      });
    } catch {
      // A missing or unsafe path is ignored instead of failing the whole turn.
    }
  }
  return attachments;
}

function attachmentPromptSection(attachments) {
  if (!attachments.length) return '';
  const lines = attachments.map(
    (entry) =>
      `- ${entry.path}${entry.mimeType ? ` (${entry.mimeType})` : ''}${
        entry.size ? `, ${entry.size} bytes` : ''
      }`,
  );
  return [
    'The user attached the following files to this message. They are stored in the current working directory; read them by their relative paths when useful.',
    ...lines,
  ].join('\n');
}

function constantTimeEqual(left, right) {
  const a = Buffer.from(String(left));
  const b = Buffer.from(String(right));
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a[i] ^ b[i];
  return diff === 0;
}

function isAuthorised(config, req) {
  if (!config.token) return true;
  const header = req.headers.authorization ?? '';
  const match = /^Bearer\s+(.+)$/i.exec(header);
  return Boolean(match && constantTimeEqual(match[1], config.token));
}

function requestPermission(req, name) {
  return headerText(req, `x-mcl-fb-perm-${name}`) === '1';
}

function isInternalAuthorised(config, req) {
  if (!config.filebrowserMode) return true;
  if (!config.internalToken) return false;
  return constantTimeEqual(
    headerText(req, 'x-mcl-internal-token'),
    config.internalToken,
  );
}

function isInsidePath(root, candidate) {
  const base = path.resolve(root);
  const target = path.resolve(candidate);
  return target === base || target.startsWith(`${base}${path.sep}`);
}

function normaliseWorkspaceRelative(value) {
  const text = String(value ?? '')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .replace(/\/+$/, '');
  if (!text) return '';
  const output = [];
  for (const part of text.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..' || /[\u0000-\u001f\u007f]/.test(part)) {
      const error = new Error('Path escapes the user workspace');
      error.statusCode = 400;
      throw error;
    }
    output.push(part);
  }
  return output.join('/');
}

/**
 * Resolve the working directory for one request. In File Browser mode the
 * proxy supplies the user's scope and the selected directory; the bridge never
 * trusts an absolute path from the browser.
 */
async function resolveRequestWorkspace(config, req, requested) {
  if (!config.filebrowserMode) return config.workspace;
  const rootHeader = req.headers['x-mcl-fb-root'];
  if (rootHeader === undefined) {
    const error = new Error('The File Browser user scope is missing');
    error.statusCode = 401;
    throw error;
  }
  const userScope = normaliseWorkspaceRelative(
    Array.isArray(rootHeader) ? rootHeader[0] : rootHeader,
  );
  const userRoot = path.resolve(config.filebrowserRoot, userScope);
  if (!isInsidePath(config.filebrowserRoot, userRoot)) {
    const error = new Error('The File Browser user scope escapes the data root');
    error.statusCode = 403;
    throw error;
  }
  const selected = normaliseWorkspaceRelative(requested);
  const root = path.resolve(userRoot, selected);
  if (!isInsidePath(userRoot, root)) {
    const error = new Error('The selected workspace escapes the user scope');
    error.statusCode = 400;
    throw error;
  }
  await mkdir(path.join(root, 'uploads'), { recursive: true });
  const relativePath =
    [userScope, selected].filter(Boolean).join('/') || userScope || '.';
  return {
    name: path.basename(root) || userScope || 'workspace',
    relativePath,
    root,
    uploads: 'uploads',
    uploadsDir: path.join(root, 'uploads'),
  };
}

// ---------------------------------------------------------------------------
// Data-stream encoding
// ---------------------------------------------------------------------------

class DataStreamEncoder {
  constructor(res) {
    this.res = res;
    this.closed = false;
  }

  start() {
    this.res.writeHead(200, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      'x-vercel-ai-data-stream': 'v1',
    });
    if (typeof this.res.flushHeaders === 'function') this.res.flushHeaders();
  }

  write(type, value) {
    if (this.closed || this.res.writableEnded || this.res.destroyed) {
      this.closed = true;
      return false;
    }
    try {
      this.res.write(`${type}:${JSON.stringify(value)}\n`);
      return true;
    } catch {
      this.closed = true;
      return false;
    }
  }

  end() {
    if (this.closed) return;
    this.closed = true;
    try {
      if (!this.res.writableEnded && !this.res.destroyed) this.res.end();
    } catch {
      // The peer is gone; nothing left to do.
    }
  }
}

const FINISH_REASONS = new Set([
  'stop',
  'length',
  'content-filter',
  'tool-calls',
  'error',
  'other',
  'unknown',
]);

function finishReasonFromTurn(reason) {
  const kind = typeof reason === 'string' ? reason : reason?.kind;
  switch (kind) {
    case 'completed':
      return 'stop';
    case 'max-tokens':
      return 'length';
    case 'error':
    case 'aborted':
      return 'error';
    case 'blocked':
    case 'content-filter':
      return 'content-filter';
    default:
      return 'stop';
  }
}

function failureMessage(error) {
  if (!error) return 'The turn failed.';
  if (typeof error === 'string') return error;
  if (typeof error.message === 'string' && error.message) return error.message;
  if (typeof error.code === 'string' && error.code) return error.code;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

function blocksToText(blocks) {
  if (typeof blocks === 'string') return blocks;
  if (!Array.isArray(blocks)) return '';
  const parts = [];
  for (const block of blocks) {
    if (!block || typeof block !== 'object') continue;
    if (block.type === 'text' || block.type === 'reasoning') {
      if (typeof block.text === 'string' && block.text) parts.push(block.text);
    } else if (block.type === 'image') {
      parts.push('[image]');
    } else if (block.type === 'tool-call') {
      parts.push(`[tool ${block.name ?? 'call'} ${block.id ?? ''}]`);
    }
  }
  return parts.join('\n\n').trim();
}

function truncateText(value) {
  if (typeof value !== 'string') return value;
  if (value.length <= MAX_TOOL_TEXT) return value;
  return `${value.slice(0, MAX_TOOL_TEXT)}\n… (truncated)`;
}

function safeJson(value, fallback = {}) {
  if (value && typeof value === 'object') return value;
  if (typeof value !== 'string' || !value.trim()) return fallback;
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function sessionSegment(value) {
  return String(value).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 96) || 'session';
}

function normaliseSessionId(raw) {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (/^[A-Za-z0-9_-]{1,128}$/.test(value)) return value;
  return `mcl-${randomUUID()}`;
}

function extractLastUserText(messages) {
  if (!Array.isArray(messages)) return '';
  const collect = (parts) =>
    Array.isArray(parts)
      ? parts
          .filter((part) => part && (part.type === 'text' || part.type === 'input_text'))
          .map((part) => (typeof part.text === 'string' ? part.text : ''))
          .filter(Boolean)
      : [];
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (!message || message.role !== 'user') continue;
    if (typeof message.content === 'string') return message.content.trim();
    // assistant-ui's data-stream runtime sends the AI SDK layout
    // (`content: [{ type: "text", text }]`); some callers use `parts` instead.
    const contentTexts = collect(message.content);
    if (contentTexts.length > 0) return contentTexts.join('\n').trim();
    const partsTexts = collect(message.parts);
    if (partsTexts.length > 0) return partsTexts.join('\n').trim();
  }
  return '';
}

// ---------------------------------------------------------------------------
// DSH -> data-stream event mapping
// ---------------------------------------------------------------------------

/**
 * Translates the documented DSH SDK notification stream into the legacy
 * Vercel AI data-stream chunks. Everything here only consumes the public SDK
 * contract, so a DSH upgrade that preserves that contract needs no changes.
 */
class StreamTurn {
  constructor({ encoder, rootSessionId }) {
    this.encoder = encoder;
    this.rootSessionId = rootSessionId;
    this.finished = false;
    this.finaliseTimer = null;
    this.onFinished = null;
    this.failure = null;
    this.finishReason = 'stop';
    this.usage = { inputTokens: 0, outputTokens: 0 };
    this.stepUsage = { inputTokens: 0, outputTokens: 0 };
    this.stepMessageId = null;
    this.stepIndex = -1;
    this.stepUsageFromChunks = false;
    this.chunkSteps = new Set();
    this.messageCounter = 0;
    this.agents = new Map();
    this.parentOf = new Map();
    this.callIds = new Map();
    this.streamedToolBlocks = new Map();
    this.receivedToolCalls = new Set();
  }

  write(type, value) {
    return this.encoder.write(type, value);
  }

  isRoot(sessionId) {
    return sessionId === this.rootSessionId;
  }

  pathFor(sessionId) {
    if (this.isRoot(sessionId)) return '';
    const segments = [];
    const seen = new Set();
    let cursor = sessionId;
    while (cursor && !this.isRoot(cursor) && !seen.has(cursor) && segments.length < 16) {
      seen.add(cursor);
      segments.unshift(sessionSegment(cursor));
      const parent = this.parentOf.get(cursor);
      if (!parent) break;
      cursor = parent;
    }
    return segments.join('/');
  }

  parentIdFor(sessionId) {
    if (this.isRoot(sessionId)) return undefined;
    const agentPath = this.pathFor(sessionId);
    return agentPath ? `agent:${agentPath}` : undefined;
  }

  ensureAgent(sessionId) {
    if (this.isRoot(sessionId) || this.agents.has(sessionId)) return this.agents.get(sessionId);
    const agentPath = this.pathFor(sessionId) || sessionSegment(sessionId);
    const toolCallId = `dsh-agent:${agentPath}`;
    const parentId = `agent:${agentPath}`;
    const parentSessionId = this.parentOf.get(sessionId);
    const agent = {
      sessionId,
      path: agentPath,
      toolCallId,
      parentId,
      parentSessionId: parentSessionId === this.rootSessionId ? null : parentSessionId ?? null,
      finished: false,
    };
    this.agents.set(sessionId, agent);
    this.write('b', { toolCallId, toolName: 'dsh_subagent', parentId });
    this.write('c', {
      toolCallId,
      argsTextDelta: JSON.stringify({
        childSessionId: sessionId,
        parentSessionId: agent.parentSessionId,
      }),
      isFinal: true,
    });
    return agent;
  }

  finishAgent(sessionId, { status, stopReason, output, agentId, provider } = {}) {
    const agent = this.ensureAgent(sessionId);
    if (!agent || agent.finished) return;
    agent.finished = true;
    this.write('a', {
      toolCallId: agent.toolCallId,
      isError: status === 'error',
      result: {
        status: status ?? 'ok',
        stopReason: stopReason ?? null,
        output: truncateText(blocksToText(output)) || '',
        agentId: agentId ?? sessionId,
        ...(provider ? { provider } : {}),
      },
    });
  }

  handleNotification(notification) {
    if (this.finished) return;
    const method = notification?.method;
    const params = notification?.params ?? {};
    switch (method) {
      case 'subagent.started': {
        if (typeof params.parentSessionId === 'string' && typeof params.childSessionId === 'string') {
          this.parentOf.set(params.childSessionId, params.parentSessionId);
          this.ensureAgent(params.childSessionId);
        }
        break;
      }
      case 'subagent.finished': {
        if (typeof params.parentSessionId === 'string' && typeof params.childSessionId === 'string') {
          this.parentOf.set(params.childSessionId, params.parentSessionId);
        }
        this.finishAgent(params.childSessionId, {
          status: params.status,
          stopReason: params.stopReason,
          output: params.lastAssistantMessage,
          agentId: params.agentId,
          provider: params.provider,
        });
        break;
      }
      case 'session.event': {
        if (typeof params.sessionId === 'string') {
          this.handleSessionEvent(params.sessionId, params.event);
        }
        break;
      }
      case 'session.status': {
        if (typeof params.sessionId === 'string' && this.isRoot(params.sessionId)) {
          if (params.status === 'idle') this.scheduleFinalise(250);
        }
        break;
      }
      default:
        break;
    }
  }

  handleSessionEvent(sessionId, event) {
    if (!event || typeof event !== 'object') return;
    if (!this.isRoot(sessionId)) this.ensureAgent(sessionId);
    const data = event.data ?? {};
    switch (event.type) {
      case 'turn/start':
        this.stepUsage = { inputTokens: 0, outputTokens: 0 };
        break;
      case 'step/start':
        if (this.isRoot(sessionId)) this.startStep();
        break;
      case 'step/end':
        if (this.isRoot(sessionId)) this.endStep();
        break;
      case 'assistant/chunk':
        this.handleAssistantChunk(sessionId, data.chunk, data.step);
        break;
      case 'assistant/message':
        this.handleAssistantMessage(sessionId, data);
        break;
      case 'tool/call':
        this.handleToolCall(sessionId, data);
        break;
      case 'tool/result':
        this.handleToolResult(sessionId, data);
        break;
      case 'turn/end': {
        if (this.isRoot(sessionId)) {
          this.finishReason = finishReasonFromTurn(data.reason);
          if (data.reason?.kind === 'error') {
            this.failure = failureMessage(data.reason.error);
          }
          this.scheduleFinalise(300);
        }
        break;
      }
      default:
        break;
    }
  }

  startStep() {
    this.stepIndex += 1;
    this.stepUsageFromChunks = false;
    this.stepUsage = { inputTokens: 0, outputTokens: 0 };
    this.stepMessageId = `assistant-${this.rootSessionId}-${++this.messageCounter}`;
    this.write('f', { messageId: this.stepMessageId });
  }

  endStep() {
    if (this.stepIndex < 0) return;
    this.write('e', {
      finishReason: this.finishReason === 'error' ? 'error' : 'stop',
      usage: { ...this.stepUsage },
      isContinued: false,
    });
    this.stepMessageId = null;
  }

  addUsage(usage) {
    if (!usage || typeof usage !== 'object') return;
    const input = Number(usage.inputTokens) || 0;
    const output = Number(usage.outputTokens) || 0;
    this.usage.inputTokens += input;
    this.usage.outputTokens += output;
    this.stepUsage.inputTokens += input;
    this.stepUsage.outputTokens += output;
  }

  handleAssistantChunk(sessionId, chunk, step) {
    if (!chunk || typeof chunk !== 'object') return;
    this.chunkSteps.add(`${sessionId}\u0000${step ?? ''}`);
    const parentId = this.parentIdFor(sessionId);
    switch (chunk.type) {
      case 'text-delta': {
        const text = typeof chunk.text === 'string' ? chunk.text : '';
        if (!text) return;
        if (parentId) this.write('aui-text-delta', { textDelta: text, parentId });
        else this.write('0', text);
        break;
      }
      case 'reasoning-delta': {
        const text = typeof chunk.text === 'string' ? chunk.text : '';
        if (!text) return;
        if (parentId) this.write('aui-reasoning-delta', { reasoningDelta: text, parentId });
        else this.write('g', text);
        break;
      }
      case 'tool-call-delta':
        this.handleToolCallDelta(sessionId, chunk, parentId);
        break;
      case 'block-end':
        this.handleToolBlockEnd(sessionId, chunk, parentId);
        break;
      case 'usage':
        this.stepUsageFromChunks = true;
        this.addUsage(chunk.usage);
        break;
      default:
        break;
    }
  }

  handleToolCallDelta(sessionId, chunk, parentId) {
    const index = Number(chunk.index);
    const block = this.streamedToolBlocks.get(index) ?? {
      id: typeof chunk.id === 'string' ? chunk.id : '',
      name: typeof chunk.name === 'string' ? chunk.name : '',
      args: '',
      started: false,
      parentId: parentId ?? undefined,
    };
    if (typeof chunk.id === 'string' && chunk.id) block.id = chunk.id;
    if (typeof chunk.name === 'string' && chunk.name) block.name = chunk.name;
    const delta = typeof chunk.argumentsDelta === 'string' ? chunk.argumentsDelta : '';
    block.args += delta;
    this.streamedToolBlocks.set(index, block);
    if (!block.id) return;
    if (!block.started && block.name) {
      block.started = true;
      this.receivedToolCalls.add(this.uiCallId(sessionId, block.id));
      this.write('b', {
        toolCallId: this.uiCallId(sessionId, block.id),
        toolName: block.name,
        ...(block.parentId ? { parentId: block.parentId } : {}),
      });
      if (block.args) {
        this.write('c', {
          toolCallId: this.uiCallId(sessionId, block.id),
          argsTextDelta: block.args,
          isFinal: false,
        });
      }
    } else if (block.started && delta) {
      this.write('c', {
        toolCallId: this.uiCallId(sessionId, block.id),
        argsTextDelta: delta,
        isFinal: false,
      });
    }
  }

  handleToolBlockEnd(sessionId, chunk, parentId) {
    const index = Number(chunk.index);
    const block = this.streamedToolBlocks.get(index);
    const endBlock = chunk.block;
    if (!endBlock || endBlock.type !== 'tool-call') return;
    const callId = block?.id || (typeof endBlock.id === 'string' ? endBlock.id : '');
    const name = block?.name || (typeof endBlock.name === 'string' ? endBlock.name : '') || 'tool';
    if (!callId) return;
    const args = block?.args || (typeof endBlock.arguments === 'string' ? endBlock.arguments : '');
    const uiId = this.uiCallId(sessionId, callId);
    this.receivedToolCalls.add(uiId);
    if (!block?.started) {
      this.write('b', {
        toolCallId: uiId,
        toolName: name,
        ...(parentId ? { parentId } : {}),
      });
      this.write('c', {
        toolCallId: uiId,
        argsTextDelta: args || '{}',
        isFinal: true,
      });
    } else {
      this.write('c', { toolCallId: uiId, argsTextDelta: '', isFinal: true });
    }
    this.streamedToolBlocks.delete(index);
  }

  handleAssistantMessage(sessionId, data) {
    const message = data?.message;
    const parentId = this.parentIdFor(sessionId);
    if (data?.usage && !this.stepUsageFromChunks) this.addUsage(data.usage);
    // Token chunks already produced the visible content for this step. Some
    // adapters do not stream chunks; then the assembled message is the only
    // source and is replayed here.
    if (!this.chunkSteps.has(`${sessionId}\u0000${data?.step ?? ''}`)) {
      const blocks = Array.isArray(message?.content) ? message.content : [];
      for (const block of blocks) {
        if (block?.type === 'reasoning' && block.text) {
          if (parentId) this.write('aui-reasoning-delta', { reasoningDelta: block.text, parentId });
          else this.write('g', block.text);
        } else if (block?.type === 'text' && block.text) {
          if (parentId) this.write('aui-text-delta', { textDelta: block.text, parentId });
          else this.write('0', block.text);
        }
      }
    }
  }

  handleToolCall(sessionId, data) {
    const callId = typeof data?.callId === 'string' ? data.callId : '';
    if (!callId) return;
    const uiId = this.uiCallId(sessionId, callId);
    if (this.receivedToolCalls.has(uiId)) return;
    this.receivedToolCalls.add(uiId);
    // A tool-call block that streamed already emitted its start + args.
    for (const block of this.streamedToolBlocks.values()) {
      if (block.id === callId && block.started) return;
    }
    const args = typeof data.arguments === 'string' && data.arguments ? data.arguments : '{}';
    const parsedArgs = safeJson(args, null);
    this.write('b', {
      toolCallId: uiId,
      toolName: typeof data.name === 'string' && data.name ? data.name : 'tool',
      ...(this.parentIdFor(sessionId) ? { parentId: this.parentIdFor(sessionId) } : {}),
    });
    this.write('c', {
      toolCallId: uiId,
      argsTextDelta: parsedArgs === null ? JSON.stringify({ raw: args }) : args,
      isFinal: true,
    });
  }

  handleToolResult(sessionId, data) {
    const message = data?.message;
    const resultBlock = Array.isArray(message?.content) ? message.content[0] : undefined;
    const callId = resultBlock?.toolCallId || message?.source?.callId;
    if (typeof callId !== 'string' || !callId) return;
    const uiId = this.uiCallId(sessionId, callId);
    const text = truncateText(blocksToText(resultBlock?.content));
    const isError = Boolean(resultBlock?.isError || data.error);
    const result = isError
      ? { error: text || (data.error ? failureMessage(data.error) : 'Tool call failed') }
      : { output: text };
    if (data.meta !== undefined) result.meta = data.meta;
    this.write('a', { toolCallId: uiId, result, isError });
  }

  uiCallId(sessionId, callId) {
    const key = `${sessionId}\u0000${callId}`;
    const existing = this.callIds.get(key);
    if (existing) return existing;
    const prefix = this.isRoot(sessionId) ? '' : `${this.pathFor(sessionId) || sessionSegment(sessionId)}:`;
    const value = `${prefix}${callId}`;
    this.callIds.set(key, value);
    return value;
  }

  scheduleFinalise(delay) {
    if (this.finished || this.finaliseTimer) return;
    this.finaliseTimer = setTimeout(() => {
      this.finaliseTimer = null;
      this.finish();
    }, delay);
    this.finaliseTimer.unref?.();
  }

  finish() {
    if (this.finished) return;
    this.finished = true;
    if (this.finaliseTimer) {
      clearTimeout(this.finaliseTimer);
      this.finaliseTimer = null;
    }
    for (const agent of this.agents.values()) {
      if (!agent.finished) {
        agent.finished = true;
        this.write('a', {
          toolCallId: agent.toolCallId,
          result: { status: 'unknown', output: '' },
        });
      }
    }
    if (this.failure) {
      this.write('3', { error: this.failure, code: 'turn-failed', severity: 'critical' });
    }
    const finishReason = FINISH_REASONS.has(this.finishReason) ? this.finishReason : 'stop';
    this.write('d', { finishReason, usage: { ...this.usage } });
    this.encoder.end();
    this.onFinished?.();
  }

  abort(message) {
    if (this.finished) return;
    if (message) this.write('3', { error: message, code: 'bridge', severity: 'critical' });
    this.failure = null;
    this.finish();
  }
}

// ---------------------------------------------------------------------------
// Mock agent (deterministic, exercises every mapping path)
// ---------------------------------------------------------------------------

let mockTurnCounter = 0;

function sleep(ms, signal) {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

function mockNotification(method, params) {
  return { method, params };
}

async function runMockTurn({
  turn,
  sessionId,
  prompt,
  signal,
  route,
  attachments = [],
  questionHub = null,
  workspaceRoot = '',
}) {
  let seq = 0;
  let step = 0;
  let callIndex = 0;
  const childSessionId = `mock-child-${++mockTurnCounter}`;
  const emit = (type, data) =>
    turn.handleNotification(
      mockNotification('session.event', {
        sessionId,
        event: { type, seq: ++seq, time: Date.now(), data },
      }),
    );
  const emitChild = (type, data) =>
    turn.handleNotification(
      mockNotification('session.event', {
        sessionId: childSessionId,
        event: { type, seq: ++seq, time: Date.now(), data },
      }),
    );
  const emitChunk = (session, chunk) =>
    (session === sessionId ? emit : emitChild)('assistant/chunk', {
      turn: 1,
      step,
      chunk,
    });
  const streamText = async (targetSession, text) => {
    for (const piece of text.match(/\s*\S+/g) ?? [text]) {
      emitChunk(targetSession, { type: 'text-delta', index: 0, text: piece });
      await sleep(18, signal);
    }
  };
  const streamReasoning = async (targetSession, text) => {
    for (const piece of text.match(/\s*\S+/g) ?? [text]) {
      emitChunk(targetSession, { type: 'reasoning-delta', index: 0, text: piece });
      await sleep(14, signal);
    }
  };
  const runTool = async (targetSession, name, args, output) => {
    callIndex += 1;
    const callId = `mock-call-${callIndex}`;
    const chunkIndex = callIndex;
    emitChunk(targetSession, {
      type: 'tool-call-delta',
      index: chunkIndex,
      id: callId,
      name,
      argumentsDelta: JSON.stringify(args),
    });
    emitChunk(targetSession, {
      type: 'block-end',
      index: chunkIndex,
      chunkIndex,
      block: { type: 'tool-call', id: callId, name, arguments: JSON.stringify(args) },
    });
    await sleep(90, signal);
    (targetSession === sessionId ? emit : emitChild)('tool/call', {
      turn: 1,
      step,
      callId,
      name,
      arguments: JSON.stringify(args),
    });
    await sleep(120, signal);
    (targetSession === sessionId ? emit : emitChild)('tool/result', {
      turn: 1,
      step,
      message: {
        id: `mock-result-${callId}`,
        role: 'user',
        content: [
          {
            type: 'tool-result',
            toolCallId: callId,
            content: [{ type: 'text', text: output }],
            isError: false,
          },
        ],
        source: { kind: 'tool', callId },
      },
    });
    await sleep(80, signal);
  };

  turn.handleNotification(mockNotification('session.status', { sessionId, status: 'running' }));
  emit('turn/start', { turn: 1 });
  emit('step/start', { turn: 1, step });

  if (prompt.includes('[mock:error]')) {
    await sleep(120, signal);
    turn.handleNotification(
      mockNotification('session.status', { sessionId, status: 'idle' }),
    );
    emit('turn/end', {
      turn: 1,
      reason: { kind: 'error', error: { message: 'Mock failure requested by the prompt.', code: 'MOCK_ERROR' } },
    });
    await sleep(60, signal);
    turn.finish();
    return turn;
  }

  await streamReasoning(sessionId, 'I should inspect the workspace and delegate the geometry check before answering.');
  await runTool(sessionId, 'bash', { command: 'ls' }, 'src\nserver\npackage.json');
  await streamText(sessionId, 'I will hand the detailed inspection to a helper agent.');

  turn.handleNotification(
    mockNotification('subagent.started', {
      parentSessionId: sessionId,
      childSessionId,
    }),
  );
  await streamReasoning(childSessionId, 'The helper checks the parametric model tree first.');
  await runTool(childSessionId, 'read_file', { path: 'src/cad/feature-model.ts' }, 'export function parsePmFeatureTree…');
  await streamText(childSessionId, 'The feature tree is valid and has a single Fuse root.');
  turn.handleNotification(
    mockNotification('subagent.finished', {
      provider: 'mock',
      agentId: childSessionId,
      parentSessionId: sessionId,
      childSessionId,
      status: 'ok',
      stopReason: 'completed',
      lastAssistantMessage: [
        { type: 'text', text: 'The feature tree is valid and has a single Fuse root.' },
      ],
    }),
  );

  await sleep(120, signal);
  emit('step/end', { turn: 1, step });
  step += 1;
  emit('step/start', { turn: 1, step });
  const generatedArtifacts = prompt.includes('[mock:image]')
    ? '\n\nGenerated preview: ![Generated preview](artifacts/preview.png)\n\n[STEP model](artifacts/model.step)'
    : '';
  let questionResult = '';
  if (prompt.includes('[mock:question]') && questionHub) {
    const answer = await questionHub.ask({
      owner: 'mock',
      workspaceRoot,
      sessionId,
      requestId: `mock-question-${Date.now()}-${++mockTurnCounter}`,
      questions: [
        {
          id: 'mock-choice',
          header: 'Mock question',
          question: '请选择一个选项，测试智能助手的提问与回答流程。',
          options: [
            { label: '选项 A', description: '第一个可选项。' },
            { label: '选项 B', description: '第二个可选项。' },
          ],
        },
      ],
      signal,
    });
    questionResult = `\n\nMock question answer: ${JSON.stringify(answer)}`;
  }
  await streamText(
    sessionId,
    `${prompt.includes('[mock:slow]') ? 'Slow mock reply. ' : ''}This is a mock assistant reply. The bridge, streaming, tool cards and sub-agent cards are working.\n\nMock model: ${route ? `${route.provider}/${route.model}` : 'mock/default'}${
      attachments.length
        ? `\n\nMock attachments: ${attachments.map((entry) => entry.path).join(', ')}`
        : ''
    }\n\nMock request: ${prompt.slice(0, 240)}${generatedArtifacts}${questionResult}`,
  );
  emit('step/end', { turn: 1, step });
  emit('turn/end', { turn: 1, reason: { kind: 'completed' } });
  turn.handleNotification(mockNotification('session.status', { sessionId, status: 'idle' }));
  await sleep(60, signal);
  turn.finish();
  return turn;
}

// ---------------------------------------------------------------------------
// Provider / model catalog
// ---------------------------------------------------------------------------

const CATALOG_TTL_MS = 10_000;
const DUMP_CONFIG_TIMEOUT_MS = 20_000;
const DUMP_CONFIG_MAX_BYTES = 32 * 1024 * 1024;
const OFFICIAL_PROVIDER = 'deepseek-official';
const OFFICIAL_MODELS = ['deepseek-flash', 'deepseek-v4-pro'];
const MOCK_MODELS = ['mock-fast', 'mock-smart'];

/**
 * The launch specification for the stock DSH executable. `dumpConfig` adds the
 * public `--dump-config` flag so the bridge can read the composed profile
 * (including third-party provider routes) without reimplementing DSH config.
 */
function dshLaunchSpec(config, { dumpConfig = false } = {}) {
  const extra = dumpConfig ? ['--dump-config'] : [];
  if (config.dshCommand) {
    return {
      command: config.dshCommand,
      args: ['--profile', 'sdk', ...extra, ...config.dshArgs],
    };
  }
  try {
    const require = createRequire(import.meta.url);
    const pkgPath = require.resolve('@deepseek-ai/dsh/package.json');
    const pkg = require(pkgPath);
    const binValue = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.dsh;
    if (typeof binValue === 'string' && binValue) {
      return {
        command: process.execPath,
        args: [
          path.join(path.dirname(pkgPath), binValue),
          '--profile',
          'sdk',
          ...extra,
          ...config.dshArgs,
        ],
      };
    }
  } catch {
    // The CLI is optional; fall back to PATH.
  }
  return {
    command: 'dsh',
    args: ['--profile', 'sdk', ...extra, ...config.dshArgs],
  };
}

function dedupeModels(models) {
  const seen = new Set();
  const out = [];
  for (const model of models) {
    if (!model || typeof model.id !== 'string' || !model.id) continue;
    if (seen.has(model.id)) continue;
    seen.add(model.id);
    out.push(model);
  }
  return out;
}

function extractModels(value) {
  const models = [];
  if (!Array.isArray(value)) return models;
  for (const entry of value) {
    if (typeof entry === 'string' && entry.trim()) {
      const id = entry.trim();
      models.push({ id, label: id });
      continue;
    }
    if (!entry || typeof entry !== 'object') continue;
    const id = typeof entry.id === 'string' ? entry.id.trim() : '';
    if (!id) continue;
    const label =
      typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim() : id;
    models.push({ id, label });
  }
  return dedupeModels(models);
}

function walkPluginEntries(node, visit, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 16) return;
  if (Array.isArray(node)) {
    for (const item of node) walkPluginEntries(item, visit, depth + 1);
    return;
  }
  visit(node);
  for (const [key, value] of Object.entries(node)) {
    // A plugin's `config` is inspected by the visitor; walking it would
    // mistake arbitrary nested objects for plugin entries.
    if (key === 'config') continue;
    walkPluginEntries(value, visit, depth + 1);
  }
}

function upsertProvider(map, id, label, models) {
  if (!id) return;
  const existing = map.get(id);
  if (existing) {
    if (label) existing.label = label;
    existing.models = dedupeModels([...existing.models, ...models]);
    return;
  }
  map.set(id, { id, label: label || id, models: dedupeModels(models) });
}

/**
 * Read every configured provider route from a composed DSH profile tree.
 *
 * `providers` is the whole configuration surface of `dsh-llm-pi-ai`; the
 * built-in `dsh-llm-deepseek` plugin supplies the official route. The
 * `dsh-agent-default-model` plugin holds the profile's default route. Only
 * route ids, display labels and model ids are returned — credentials, endpoint
 * headers and every other config value stay inside this process.
 */
export function buildCatalogFromConfigDocument(document, config = {}) {
  const providers = new Map();
  let configuredDefault = { provider: '', model: '' };
  let officialSeen = false;

  walkPluginEntries(document, (node) => {
    const name =
      typeof node.name === 'string'
        ? node.name
        : typeof node.id === 'string'
          ? node.id
          : '';
    if (!name) return;
    const cfg =
      node.config && typeof node.config === 'object' && !Array.isArray(node.config)
        ? node.config
        : {};

    if (/(?:^|\/)dsh-agent-default-model$/.test(name)) {
      if (typeof cfg.provider === 'string' && cfg.provider.trim()) {
        configuredDefault = {
          provider: cfg.provider.trim(),
          model: typeof cfg.model === 'string' ? cfg.model.trim() : '',
        };
      }
      return;
    }

    if (/(?:^|\/)dsh-llm-deepseek$/.test(name)) {
      officialSeen = true;
      const models = extractModels(cfg.models);
      upsertProvider(
        providers,
        OFFICIAL_PROVIDER,
        'DeepSeek',
        models.length
          ? models
          : OFFICIAL_MODELS.map((id) => ({ id, label: id })),
      );
      return;
    }

    if (/(?:^|\/)dsh-llm-pi-ai$/.test(name)) {
      const routes =
        cfg.providers && typeof cfg.providers === 'object' && !Array.isArray(cfg.providers)
          ? cfg.providers
          : null;
      if (!routes) return;
      for (const [routeId, profile] of Object.entries(routes)) {
        if (!profile || typeof profile !== 'object' || Array.isArray(profile)) continue;
        const label =
          typeof profile.displayName === 'string' && profile.displayName.trim()
            ? profile.displayName.trim()
            : routeId;
        const models = extractModels(profile.models);
        if (
          profile.modelOverrides &&
          typeof profile.modelOverrides === 'object' &&
          !Array.isArray(profile.modelOverrides)
        ) {
          for (const id of Object.keys(profile.modelOverrides)) {
            if (id.trim()) models.push({ id: id.trim(), label: id.trim() });
          }
        }
        upsertProvider(providers, routeId, label, models);
      }
    }
  });

  if (!officialSeen && providers.size === 0) {
    upsertProvider(
      providers,
      OFFICIAL_PROVIDER,
      'DeepSeek',
      OFFICIAL_MODELS.map((id) => ({ id, label: id })),
    );
  }

  let defaultProvider = config.provider || configuredDefault.provider;
  let defaultModel = config.model || configuredDefault.model;
  if (!defaultProvider) defaultProvider = [...providers.keys()][0] ?? OFFICIAL_PROVIDER;
  if (!providers.has(defaultProvider)) {
    upsertProvider(providers, defaultProvider, defaultProvider, []);
  }
  const primary = providers.get(defaultProvider);
  if (!defaultModel) defaultModel = primary.models[0]?.id ?? '';
  if (defaultModel && !primary.models.some((model) => model.id === defaultModel)) {
    primary.models.unshift({ id: defaultModel, label: defaultModel });
  }

  return {
    providers: [...providers.values()],
    default: { provider: defaultProvider, model: defaultModel },
    source: 'dsh',
    error: null,
  };
}

function fallbackCatalog(config, error = null) {
  const providerId = config.provider || OFFICIAL_PROVIDER;
  const model = config.model || (providerId === OFFICIAL_PROVIDER ? 'deepseek-flash' : '');
  return {
    providers: [
      {
        id: providerId,
        label: providerId,
        models: model ? [{ id: model, label: model }] : [],
      },
    ],
    default: { provider: providerId, model },
    source: 'fallback',
    error,
  };
}

function mockCatalog(config) {
  const ids = dedupeModels([
    ...MOCK_MODELS.map((id) => ({ id, label: id === 'mock-fast' ? 'Mock Fast' : 'Mock Smart' })),
    ...(config.model ? [{ id: config.model, label: config.model }] : []),
  ]);
  const model = config.model && ids.some((entry) => entry.id === config.model)
    ? config.model
    : ids[0].id;
  return {
    providers: [{ id: 'mock', label: 'Mock agent', models: ids }],
    default: { provider: 'mock', model },
    source: 'mock',
    error: null,
  };
}

function claudeDefaultModel(config) {
  // `--model` is backend-specific: only use it as a Claude model when the
  // bridge was started with the Claude backend, so a DSH model id never leaks
  // into the Claude catalog.
  return config.backend === 'claude' && config.model
    ? config.model
    : CLAUDE_DEFAULT_MODEL;
}

function claudeCatalog(config) {
  const defaultModel = claudeDefaultModel(config);
  const extras = CLAUDE_MODELS.some((model) => model.id === defaultModel)
    ? CLAUDE_MODELS
    : [{ id: defaultModel, label: defaultModel }, ...CLAUDE_MODELS];
  return {
    providers: [
      {
        id: CLAUDE_PROVIDER,
        label: 'Claude Code',
        models: dedupeModels(extras),
      },
    ],
    default: { provider: CLAUDE_PROVIDER, model: defaultModel },
    source: 'claude',
    error: null,
  };
}

function assistantBackendList(config) {
  if (config.mock) {
    return [
      {
        id: 'mock',
        label: 'Mock agent',
        description: 'Deterministic local mock assistant',
      },
    ];
  }
  return [
    {
      id: 'dsh',
      label: 'DeepSeek Harness',
      description: 'DeepSeek Harness (dsh --profile sdk)',
    },
    {
      id: 'claude',
      label: 'Claude Code',
      description: 'Claude Code CLI (claude -p --output-format stream-json)',
    },
  ];
}

/** Resolve an optional requested backend id (query/body) against the config. */
function resolveBackendId(config, raw) {
  if (config.mock) return 'mock';
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value) {
    return BACKEND_IDS.includes(config.backend) ? config.backend : 'dsh';
  }
  const id = normaliseBackendId(value);
  if (!id || id === 'mock') {
    const error = new Error(
      `Unknown assistant backend "${value}". Available backends: ${BACKEND_IDS.join(', ')}.`,
    );
    error.statusCode = 400;
    error.code = 'unknown-backend';
    throw error;
  }
  return id;
}

function createStaticCatalogService(catalog) {
  return {
    async get() {
      return catalog;
    },
    peek() {
      return catalog;
    },
  };
}

/** Run the stock CLI's documented `--dump-config` and parse the profile tree. */
function discoverCatalog(config) {
  if (config.mock) return Promise.resolve(mockCatalog(config));
  const launch = dshLaunchSpec(config, { dumpConfig: true });
  return new Promise((resolve) => {
    let stdout = '';
    let stderrBytes = 0;
    let settled = false;
    let timer = null;

    const finish = (catalog) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(catalog);
    };

    let child;
    try {
      child = spawn(launch.command, launch.args, {
        cwd: config.cwd,
        env: { ...process.env },
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      finish(
        fallbackCatalog(
          config,
          `DSH config could not be read: ${error instanceof Error ? error.message : String(error)}`,
        ),
      );
      return;
    }

    timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        // Already gone.
      }
      finish(fallbackCatalog(config, 'DSH config read timed out.'));
    }, DUMP_CONFIG_TIMEOUT_MS);
    timer.unref?.();

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
      if (stdout.length > DUMP_CONFIG_MAX_BYTES) {
        try {
          child.kill();
        } catch {
          // Already gone.
        }
        finish(fallbackCatalog(config, 'DSH config is too large to read.'));
      }
    });
    // DSH may print YAML warnings to stderr; discard them so no config value
    // can ever reach a log line.
    child.stderr.on('data', (chunk) => {
      stderrBytes += chunk.length;
    });
    child.on('error', (error) => {
      finish(fallbackCatalog(config, `DSH could not be started: ${error.message}`));
    });
    child.on('close', (code) => {
      if (settled) return;
      if (code !== 0 || !stdout.trim()) {
        finish(
          fallbackCatalog(
            config,
            `DSH --dump-config exited with code ${code ?? 'unknown'}${
              stderrBytes ? ' (its diagnostics were discarded)' : ''
            }.`,
          ),
        );
        return;
      }
      try {
        const document = YAML.parse(stdout, { logLevel: 'silent' });
        const catalog = buildCatalogFromConfigDocument(document, config);
        if (!catalog.providers.length || !catalog.default.provider) {
          finish(fallbackCatalog(config, 'DSH config lists no usable provider.'));
          return;
        }
        finish(catalog);
      } catch (error) {
        // Never include the document in the error: it may hold credentials.
        finish(
          fallbackCatalog(
            config,
            `DSH config could not be parsed: ${error instanceof Error ? error.message : 'unknown error'}`,
          ),
        );
      }
    });
  });
}

function createCatalogService(config) {
  let cache = null;
  let cachedAt = 0;
  let pending = null;

  return {
    async get(force = false) {
      if (!force && cache && Date.now() - cachedAt < CATALOG_TTL_MS) return cache;
      if (pending) return pending;
      pending = discoverCatalog(config)
        .then((catalog) => {
          cache = catalog;
          cachedAt = Date.now();
          return catalog;
        })
        .finally(() => {
          pending = null;
        });
      return pending;
    },
    peek() {
      return cache;
    },
  };
}

function routeKey(route) {
  return route ? `${route.provider}\u0000${route.model}` : '';
}

function providerExists(catalog, provider) {
  return catalog.providers.some((entry) => entry.id === provider);
}

/**
 * Resolve a requested route against the catalog. A listed provider accepts an
 * unlisted model on purpose: the official DeepSeek route passes new model ids
 * through, so rejecting them would be stricter than DSH itself.
 */
function resolveRoute(body, catalog) {
  const provider =
    typeof body.provider === 'string' ? body.provider.trim() : '';
  const model = typeof body.model === 'string' ? body.model.trim() : '';
  const selectedProvider = provider || catalog.default.provider;
  if (!selectedProvider || !providerExists(catalog, selectedProvider)) return null;
  if (!provider && !model) {
    return catalog.default.model
      ? { provider: selectedProvider, model: catalog.default.model }
      : null;
  }
  let selectedModel = model;
  if (!selectedModel) {
    const entry = catalog.providers.find((item) => item.id === selectedProvider);
    selectedModel = entry?.models[0]?.id ?? '';
  }
  if (!selectedModel) return null;
  return { provider: selectedProvider, model: selectedModel };
}

// ---------------------------------------------------------------------------
// User questions (DSH `user-questions/request` -> browser answer panel)
// ---------------------------------------------------------------------------

const MAX_QUESTION_COUNT = 20;
const MAX_QUESTION_OPTIONS = 50;

function questionText(value, limit) {
  return typeof value === 'string' ? value.slice(0, limit) : '';
}

/** Validate the public DSH question shape before it reaches the browser. */
function normaliseUserQuestions(value) {
  if (!Array.isArray(value) || value.length === 0) return null;
  if (value.length > MAX_QUESTION_COUNT) return null;
  const questions = [];
  const ids = new Set();
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
    const id = questionText(entry.id, 200).trim();
    const question = questionText(entry.question, 4000).trim();
    if (!id || !question || ids.has(id)) return null;
    ids.add(id);
    const options = [];
    if (Array.isArray(entry.options)) {
      for (const option of entry.options.slice(0, MAX_QUESTION_OPTIONS)) {
        if (!option || typeof option !== 'object' || Array.isArray(option)) continue;
        const label = questionText(option.label, 500).trim();
        if (!label) continue;
        const description = questionText(option.description, 2000).trim();
        options.push(description ? { label, description } : { label });
      }
    }
    questions.push({
      id,
      question,
      ...(questionText(entry.header, 200).trim()
        ? { header: questionText(entry.header, 200).trim() }
        : {}),
      ...(questionText(entry.detail, 8000).trim()
        ? { detail: questionText(entry.detail, 8000).trim() }
        : {}),
      ...(options.length ? { options } : {}),
      ...(entry.multiSelect === true ? { multiSelect: true } : {}),
      ...(entry.intent && typeof entry.intent === 'object' && !Array.isArray(entry.intent)
        ? { intent: entry.intent }
        : {}),
    });
  }
  return questions;
}

/**
 * Pending DSH user questions. The runtime blocks inside `user-question/ask`
 * until the browser submits an answer or cancels; both the answerer bridge and
 * the deterministic mock agent use this hub.
 */
class QuestionHub {
  constructor(log) {
    this.log = log;
    this.pending = new Map();
    this.serial = 0;
  }

  ask({ owner, workspaceRoot, sessionId, requestId, questions, signal }) {
    const normalised = normaliseUserQuestions(questions);
    if (!normalised) {
      return Promise.reject(new Error('The assistant sent an invalid user question'));
    }
    const id =
      typeof requestId === 'string' && requestId.trim()
        ? requestId.trim()
        : `question-${++this.serial}`;
    if (this.pending.has(id)) {
      return Promise.reject(new Error(`Duplicate assistant question ${id}`));
    }
    const entry = {
      requestId: id,
      sessionId: typeof sessionId === 'string' ? sessionId : '',
      workspaceRoot: path.resolve(workspaceRoot || process.cwd()),
      questions: normalised,
      createdAt: Date.now(),
      owner,
      resolve: null,
    };
    return new Promise((resolve) => {
      entry.resolve = resolve;
      this.pending.set(id, entry);
      this.log.info(
        `assistant question ${id} is waiting for an answer (${normalised.length} question(s))`,
      );
      if (signal) {
        const cancel = () => this.cancelRequest(id);
        if (signal.aborted) cancel();
        else signal.addEventListener('abort', cancel, { once: true });
      }
    });
  }

  /** Pending questions visible to one workspace, oldest first. */
  list(workspaceRoot) {
    const root = workspaceRoot ? path.resolve(workspaceRoot) : null;
    return [...this.pending.values()]
      .filter((entry) => !root || entry.workspaceRoot === root)
      .sort((left, right) => left.createdAt - right.createdAt)
      .map((entry) => ({
        requestId: entry.requestId,
        sessionId: entry.sessionId,
        questions: entry.questions,
        createdAt: entry.createdAt,
      }));
  }

  /**
   * Resolve one pending question. Returns `{ status, error? }` so the HTTP
   * route can answer 400/404 without leaking other workspaces' questions.
   */
  answer(requestId, payload, workspaceRoot) {
    const entry = this.pending.get(requestId);
    if (!entry) return { status: 404, error: 'The question is no longer pending' };
    if (
      workspaceRoot &&
      path.resolve(workspaceRoot) !== entry.workspaceRoot
    ) {
      return { status: 404, error: 'The question is no longer pending' };
    }
    if (payload && payload.cancelled === true) {
      this.pending.delete(requestId);
      entry.resolve({ cancelled: true });
      this.log.info(`assistant question ${requestId} was cancelled by the user`);
      return { status: 200 };
    }
    const answers = payload && Array.isArray(payload.answers) ? payload.answers : null;
    if (!answers) {
      return { status: 400, error: 'The answer must contain an "answers" array' };
    }
    const expected = entry.questions.map((question) => question.id);
    const byId = new Map();
    for (const answer of answers) {
      if (!answer || typeof answer !== 'object' || Array.isArray(answer)) {
        return { status: 400, error: 'Invalid answer item' };
      }
      const id = typeof answer.id === 'string' ? answer.id : '';
      if (!expected.includes(id) || byId.has(id)) {
        return { status: 400, error: 'Every question id must be answered exactly once' };
      }
      if (
        !Array.isArray(answer.selected) ||
        answer.selected.some((label) => typeof label !== 'string')
      ) {
        return { status: 400, error: 'Each answer needs a string "selected" array' };
      }
      if (answer.custom !== undefined && typeof answer.custom !== 'string') {
        return { status: 400, error: 'The custom answer must be a string' };
      }
      byId.set(id, {
        id,
        selected: [...answer.selected],
        ...(answer.custom !== undefined ? { custom: answer.custom } : {}),
      });
    }
    if (byId.size !== expected.length) {
      return { status: 400, error: 'Every question id must be answered exactly once' };
    }
    this.pending.delete(requestId);
    entry.resolve({ answers: expected.map((id) => byId.get(id)) });
    this.log.info(`assistant question ${requestId} was answered`);
    return { status: 200 };
  }

  /** The runtime withdrew or timed out a question; just forget it. */
  cancelRequest(requestId) {
    const entry = this.pending.get(requestId);
    if (!entry) return false;
    this.pending.delete(requestId);
    entry.resolve({ cancelled: true });
    this.log.info(`assistant question ${requestId} was cancelled by the runtime`);
    return true;
  }

  /** A runtime generation is going away; release every question it owns. */
  cancelOwner(owner) {
    for (const entry of [...this.pending.values()]) {
      if (entry.owner === owner) this.cancelRequest(entry.requestId);
    }
  }
}

// ---------------------------------------------------------------------------
// Claude Code tool permissions (canUseTool -> browser approval panel)
// ---------------------------------------------------------------------------

function permissionPathInside(candidate, workspaceRoot) {
  if (typeof candidate !== 'string' || !candidate.trim()) return true;
  const value = candidate.trim();
  if (value.startsWith('~')) return false;
  const resolved = path.isAbsolute(value)
    ? path.resolve(value)
    : path.resolve(workspaceRoot, value);
  const relative = path.relative(workspaceRoot, resolved);
  return (
    relative === '' ||
    (!relative.startsWith('..') && !path.isAbsolute(relative))
  );
}

function permissionInputPaths(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return [];
  const paths = [];
  for (const [key, value] of Object.entries(input)) {
    if (typeof value !== 'string' || !value.trim()) continue;
    if (!/path|file|directory|dir$/i.test(key)) continue;
    if (key === 'command' || key === 'content' || key === 'prompt') continue;
    paths.push(value);
  }
  return paths;
}

export function classifyClaudePermission(toolName, input, cwd, blockedPath) {
  const name = String(toolName ?? '');
  const lower = name.toLowerCase();
  const root = path.resolve(cwd || process.cwd());
  if (/^(bash|powershell|terminal|shell)$/.test(lower)) {
    return { risk: 'high', riskReason: 'command' };
  }
  if (blockedPath && !permissionPathInside(blockedPath, root)) {
    return { risk: 'high', riskReason: 'outside-workspace' };
  }
  const writes =
    /(write|edit|multiedit|notebookedit|delete|remove|move|rename|patch|apply|create|mkdir|rmdir)/i.test(
      name,
    );
  const paths = permissionInputPaths(input);
  if (writes && paths.some((candidate) => !permissionPathInside(candidate, root))) {
    return { risk: 'high', riskReason: 'outside-workspace-write' };
  }
  if (writes) return { risk: 'medium', riskReason: 'workspace-write' };
  if (/^(webfetch|websearch)$/i.test(lower)) {
    return { risk: 'medium', riskReason: 'network' };
  }
  if (/^(read|glob|grep|ls|list|find|search|task|todowrite|todoread)$/i.test(lower)) {
    return { risk: 'low', riskReason: 'read' };
  }
  if (lower.startsWith('mcp__')) {
    return { risk: 'medium', riskReason: 'mcp' };
  }
  return { risk: 'medium', riskReason: 'tool' };
}

/**
 * Pending Claude Code tool permission requests. `canUseTool` blocks inside
 * `ask()` while the browser shows the approval panel; timeout, turn abort,
 * owner shutdown and client disconnect all resolve the request as a denial so
 * the Claude turn can never hang forever.
 */
export class PermissionHub {
  constructor(log, timeoutMs = 300_000) {
    this.log = log;
    this.timeoutMs =
      Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 300_000;
    this.pending = new Map();
    this.serial = 0;
  }

  ask({
    owner,
    workspaceRoot,
    sessionId = '',
    requestId = '',
    toolName,
    input = {},
    cwd = '',
    toolUseID = '',
    agentID = '',
    title = '',
    displayName = '',
    description = '',
    decisionReason = '',
    blockedPath = '',
    risk = 'medium',
    riskReason = 'tool',
    allowSessionAllowed = true,
    defaultToNo = false,
    signal,
  }) {
    if (typeof toolName !== 'string' || !toolName.trim()) {
      return Promise.reject(new Error('The assistant sent an invalid permission request'));
    }
    const id =
      typeof requestId === 'string' && requestId.trim()
        ? requestId.trim()
        : `permission-${++this.serial}`;
    if (this.pending.has(id)) {
      return Promise.reject(new Error(`Duplicate permission request ${id}`));
    }
    const root = path.resolve(workspaceRoot || process.cwd());
    const entry = {
      requestId: id,
      sessionId: typeof sessionId === 'string' ? sessionId : '',
      workspaceRoot: root,
      toolName: toolName.trim(),
      toolUseID: typeof toolUseID === 'string' ? toolUseID : '',
      agentID: typeof agentID === 'string' ? agentID : '',
      input:
        input && typeof input === 'object' && !Array.isArray(input)
          ? input
          : {},
      cwd: typeof cwd === 'string' && cwd.trim() ? cwd : root,
      title: typeof title === 'string' ? title.slice(0, 2000) : '',
      displayName: typeof displayName === 'string' ? displayName.slice(0, 500) : '',
      description: typeof description === 'string' ? description.slice(0, 4000) : '',
      decisionReason:
        typeof decisionReason === 'string' ? decisionReason.slice(0, 2000) : '',
      blockedPath: typeof blockedPath === 'string' ? blockedPath : '',
      risk: ['low', 'medium', 'high'].includes(risk) ? risk : 'medium',
      riskReason: typeof riskReason === 'string' ? riskReason : 'tool',
      allowSessionAllowed: allowSessionAllowed === true,
      defaultToNo: defaultToNo === true,
      createdAt: Date.now(),
      owner,
      settle: null,
    };
    return new Promise((resolve) => {
      let settled = false;
      let timer = null;
      const onAbort = () => {
        this.cancelRequest(id, null, 'The assistant turn was cancelled.');
      };
      const cleanup = () => {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        if (signal) signal.removeEventListener('abort', onAbort);
      };
      const settle = (result) => {
        if (settled) return;
        settled = true;
        this.pending.delete(id);
        cleanup();
        resolve(result);
      };
      entry.settle = settle;
      this.pending.set(id, entry);
      timer = setTimeout(() => {
        this.log.warn(
          `assistant permission ${id} (${entry.toolName}) timed out waiting for the user; denying`,
        );
        settle({
          decision: 'deny',
          message: 'Timed out waiting for user permission approval.',
        });
      }, this.timeoutMs);
      timer.unref?.();
      if (signal) {
        if (signal.aborted) {
          settle({
            decision: 'deny',
            message: 'The assistant turn was cancelled.',
          });
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
      }
      this.log.info(
        `assistant permission ${id} for ${entry.toolName} (${entry.risk}) is waiting for the user`,
      );
    });
  }

  list(workspaceRoot) {
    const root = workspaceRoot ? path.resolve(workspaceRoot) : null;
    return [...this.pending.values()]
      .filter((entry) => !root || entry.workspaceRoot === root)
      .sort((left, right) => left.createdAt - right.createdAt)
      .map((entry) => ({
        requestId: entry.requestId,
        sessionId: entry.sessionId,
        toolName: entry.toolName,
        toolUseID: entry.toolUseID,
        agentID: entry.agentID,
        input: entry.input,
        cwd: entry.cwd,
        title: entry.title,
        displayName: entry.displayName,
        description: entry.description,
        decisionReason: entry.decisionReason,
        blockedPath: entry.blockedPath,
        risk: entry.risk,
        riskReason: entry.riskReason,
        allowSessionAllowed: entry.allowSessionAllowed,
        defaultToNo: entry.defaultToNo,
        createdAt: entry.createdAt,
      }));
  }

  answer(requestId, payload, workspaceRoot) {
    const entry = this.pending.get(requestId);
    if (!entry) return { status: 404, error: 'The permission request is no longer pending' };
    if (
      workspaceRoot &&
      path.resolve(workspaceRoot) !== entry.workspaceRoot
    ) {
      return { status: 404, error: 'The permission request is no longer pending' };
    }
    const decision =
      typeof payload?.decision === 'string' ? payload.decision.trim() : '';
    if (!['allow', 'deny', 'allow_session'].includes(decision)) {
      return {
        status: 400,
        error: 'decision must be "allow", "allow_session" or "deny"',
      };
    }
    if (decision === 'allow_session' && !entry.allowSessionAllowed) {
      return {
        status: 400,
        error: 'This high-risk permission request must be approved individually',
      };
    }
    if (payload?.message !== undefined && typeof payload.message !== 'string') {
      return { status: 400, error: 'message must be a string when provided' };
    }
    const message =
      typeof payload?.message === 'string'
        ? payload.message.slice(0, 2000)
        : '';
    entry.settle({
      decision,
      ...(decision === 'deny'
        ? { message: message.trim() || 'The user denied this tool call.' }
        : message.trim()
          ? { message: message.trim() }
          : {}),
    });
    this.log.info(
      `assistant permission ${requestId} for ${entry.toolName} answered: ${decision}`,
    );
    return { status: 200 };
  }

  cancelRequest(requestId, workspaceRoot, message = '') {
    const entry = this.pending.get(requestId);
    if (!entry) return false;
    if (
      workspaceRoot &&
      path.resolve(workspaceRoot) !== entry.workspaceRoot
    ) {
      return false;
    }
    entry.settle({
      decision: 'deny',
      message:
        typeof message === 'string' && message.trim()
          ? message.slice(0, 2000)
          : 'The user cancelled the permission request.',
    });
    this.log.info(
      `assistant permission ${requestId} for ${entry.toolName} was cancelled`,
    );
    return true;
  }

  cancelOwner(owner, message = 'The assistant turn ended before permission was granted.') {
    for (const entry of [...this.pending.values()]) {
      if (entry.owner === owner) {
        this.cancelRequest(entry.requestId, null, message);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// DSH runtime wrapper
// ---------------------------------------------------------------------------

class DshRuntime {
  constructor(config, log, questionHub) {
    this.config = config;
    this.log = log;
    this.questionHub = questionHub;
    this.client = null;
    this.readyPromise = null;
    this.readyInfo = null;
    this.lastError = null;
    this.route = null;
    this.cwd = config.cwd;
    this.generation = 0;
    // Tracks which runtime generation last prompted a session, so switching
    // models can restart DSH and resume the same session before prompting.
    this.sessionGenerations = new Map();
  }

  async ensure(route, cwd = this.config.cwd) {
    const target = {
      provider: (route?.provider || this.config.provider || '').trim(),
      model: (route?.model || this.config.model || '').trim(),
    };
    const wanted = `${routeKey(target)}\u0000${path.resolve(cwd)}`;
    const previous = this.readyPromise
      ? this.readyPromise.then(
          () => this,
          () => this,
        )
      : Promise.resolve(this);
    this.readyPromise = previous.then(async () => {
      if (
        this.client &&
        this.readyInfo &&
        `${routeKey(this.route)}\u0000${path.resolve(this.cwd)}` === wanted
      ) {
        return this;
      }
      await this.stopClient();
      await this.startClient(target, cwd);
      return this;
    });
    return this.readyPromise;
  }

  async startClient(target, cwd = this.config.cwd) {
    const { HarnessClient } = await import('@deepseek-ai/dsh-sdk-client');
    const launch = dshLaunchSpec(this.config);
    this.log.info(
      `starting DeepSeek Harness: ${launch.command} ${launch.args.join(' ')}` +
        ` (route ${target.provider || 'default'}/${target.model || 'default'})`,
    );
    const client = new HarnessClient({
      command: launch.command,
      args: launch.args,
      cwd,
      env: { ...process.env },
      requestTimeoutMs: 120_000,
    });
    this.client = client;
    const thisGeneration = ++this.generation;
    try {
      client.start();
      this.attachQuestionHandler(client, path.resolve(cwd));
      const result = await client.initialize({
        cwd,
        ...(target.provider ? { provider: target.provider } : {}),
        ...(target.model ? { model: target.model } : {}),
        ...(this.config.maxTokens ? { maxTokens: this.config.maxTokens } : {}),
        // Enables the SDK's user-question bridge; without this the runtime
        // never forwards `ask_user_question` to the host.
        capabilities: { userQuestions: true },
      });
      if (this.client !== client) {
        // A newer route replaced this client while it was starting.
        throw new Error('The assistant runtime was replaced while starting');
      }
      this.readyInfo = result?.serverInfo ?? null;
      this.route = target;
      this.cwd = cwd;
      this.lastError = null;
      this.log.info(
        `DeepSeek Harness ready (${this.readyInfo?.name ?? 'unknown'} ${this.readyInfo?.version ?? ''}) route ${target.provider}/${target.model}`.trim(),
      );
      return { client, generation: thisGeneration };
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error);
      if (this.client === client) this.client = null;
      try {
        await client.close();
      } catch {
        // Best effort.
      }
      throw new Error(`The assistant runtime failed to start: ${this.lastError}`);
    }
  }

  /**
   * The SDK transport exposes incoming server requests through `onRequest`.
   * Advertised `capabilities.userQuestions` makes DSH send `user-question/ask`
   * here; the returned promise resolves with the browser's answer batch.
   */
  attachQuestionHandler(client, workspaceRoot) {
    const transport = client.transport;
    if (!transport || typeof transport.onRequest !== 'function') {
      this.log.warn(
        'the installed DSH SDK client cannot carry user questions; assistant prompts will not wait for the user',
      );
      return;
    }
    transport.onRequest(async (method, params) => {
      if (method === 'user-question/ask') {
        return this.questionHub.ask({
          owner: this,
          workspaceRoot,
          sessionId: params?.sessionId,
          requestId: params?.requestId,
          questions: params?.questions,
        });
      }
      throw new Error(`Unsupported assistant request: ${method}`);
    });
    // A timed DSH question may be withdrawn before the user answers; drop it
    // so the browser panel closes on its next poll.
    try {
      const subscription = client.subscribe(
        (notification) => notification.method === 'user-question.cancelled',
      );
      void (async () => {
        try {
          for await (const notification of subscription) {
            const requestId = notification.params?.requestId;
            if (typeof requestId === 'string') {
              this.questionHub.cancelRequest(requestId);
            }
          }
        } catch {
          // The runtime closed; its pending questions were cancelled by owner.
        }
      })();
    } catch {
      // Older clients may not expose subscribe; questions still work.
    }
  }

  async stopClient() {
    const client = this.client;
    this.questionHub.cancelOwner(this);
    this.client = null;
    this.readyInfo = null;
    this.route = null;
    if (!client) return;
    try {
      await client.close();
    } catch {
      // Best effort.
    }
  }

  /**
   * `initialize` pins the provider/model for the whole DSH process, so a
   * session prompted under a previous generation has to be resumed before it
   * can continue on the new route. DSH restores the persisted transcript; the
   * session id itself is unchanged.
   */
  async prepareSession(sessionId) {
    if (!this.client) throw new Error('The assistant runtime is not running');
    const previous = this.sessionGenerations.get(sessionId);
    if (previous === undefined || previous === this.generation) {
      this.rememberSession(sessionId);
      return;
    }
    try {
      await this.client.request('session/resume', { sessionId });
      this.log.info(`resumed assistant session ${sessionId} on the new model route`);
    } catch (error) {
      // A brand-new session has nothing to resume; prompting creates it.
      this.log.warn(
        `could not resume assistant session ${sessionId}: ${failureMessage(error)}`,
      );
    }
    this.rememberSession(sessionId);
  }

  rememberSession(sessionId) {
    this.sessionGenerations.delete(sessionId);
    this.sessionGenerations.set(sessionId, this.generation);
    if (this.sessionGenerations.size > 500) {
      const oldest = this.sessionGenerations.keys().next().value;
      if (oldest !== undefined) this.sessionGenerations.delete(oldest);
    }
  }

  async prompt(sessionId, text) {
    if (!this.client) throw new Error('The assistant runtime is not running');
    return this.client.prompt(sessionId, [{ type: 'text', text }]);
  }

  subscribeTree(sessionId) {
    if (!this.client) throw new Error('The assistant runtime is not running');
    return this.client.subscribeSessionTree(sessionId);
  }

  state() {
    return {
      started: Boolean(this.client),
      ready: Boolean(this.readyInfo),
      serverInfo: this.readyInfo,
      lastError: this.lastError,
      provider: this.route?.provider ?? null,
      model: this.route?.model ?? null,
      cwd: this.cwd,
      generation: this.generation,
    };
  }

  async close() {
    this.readyPromise = null;
    await this.stopClient();
  }
}

// ---------------------------------------------------------------------------
// Claude Code runtime wrapper (Claude Agent SDK + Web permission approval)
// ---------------------------------------------------------------------------

function toolResultContent(value) {
  if (typeof value === 'string') return [{ type: 'text', text: value }];
  if (Array.isArray(value)) {
    return value
      .filter((block) => block && typeof block === 'object')
      .map((block) => {
        if (block.type === 'text' && typeof block.text === 'string') {
          return { type: 'text', text: block.text };
        }
        if (block.type === 'image') return { type: 'image' };
        return { type: 'text', text: typeof block.text === 'string' ? block.text : '' };
      })
      .filter((block) => block.type !== 'text' || block.text);
  }
  if (value === undefined || value === null) return [];
  return [{ type: 'text', text: String(value) }];
}

function claudeArgsToExtraArgs(args) {
  const extra = {};
  const list = Array.isArray(args) ? args : [];
  for (let index = 0; index < list.length; index += 1) {
    const token = String(list[index] ?? '').trim();
    if (!token.startsWith('--')) continue;
    const body = token.slice(2);
    const equals = body.indexOf('=');
    if (equals > 0) {
      extra[body.slice(0, equals)] = body.slice(equals + 1);
      continue;
    }
    const next = list[index + 1];
    if (next !== undefined && !String(next).startsWith('--')) {
      extra[body] = String(next);
      index += 1;
    } else {
      extra[body] = null;
    }
  }
  return extra;
}

function dedupeStrings(values) {
  const seen = new Set();
  const result = [];
  for (const value of values) {
    const text = String(value ?? '').trim();
    if (!text || seen.has(text)) continue;
    seen.add(text);
    result.push(text);
  }
  return result;
}

export function claudeSdkLaunchOptions(config) {
  const extraArgs = claudeArgsToExtraArgs(config.claudeArgs);
  let permissionMode = String(config.claudePermissionMode || 'bypassPermissions').trim() || 'bypassPermissions';
  if (typeof extraArgs['permission-mode'] === 'string' && extraArgs['permission-mode'].trim()) {
    permissionMode = extraArgs['permission-mode'].trim();
  }
  delete extraArgs['permission-mode'];
  if (permissionMode === 'manual') permissionMode = 'default';
  const validModes = new Set([
    'default',
    'acceptEdits',
    'auto',
    'bypassPermissions',
    'plan',
    'dontAsk',
  ]);
  if (!validModes.has(permissionMode)) {
    throw new Error(
      `Unsupported Claude permission mode "${permissionMode}". Supported modes: default, acceptEdits, auto, bypassPermissions, dontAsk, plan.`,
    );
  }

  let permissionPrompts = String(config.claudePermissionPrompts || 'host').trim() || 'host';
  if (
    typeof extraArgs['permission-prompts'] === 'string' &&
    extraArgs['permission-prompts'].trim()
  ) {
    permissionPrompts = extraArgs['permission-prompts'].trim();
  }
  delete extraArgs['permission-prompts'];
  if (!['host', 'none'].includes(permissionPrompts)) {
    throw new Error(`Unsupported Claude permission prompts target "${permissionPrompts}".`);
  }

  let allowedTools = Array.isArray(config.claudeAllowedTools)
    ? [...config.claudeAllowedTools]
    : [];
  for (const key of ['allowedTools', 'allowed-tools']) {
    if (extraArgs[key] === undefined) continue;
    const value = extraArgs[key];
    delete extraArgs[key];
    if (typeof value === 'string') allowedTools.push(...parseToolList(value));
  }
  allowedTools = dedupeStrings(allowedTools);

  let disallowedTools = Array.isArray(config.claudeDisallowedTools)
    ? [...config.claudeDisallowedTools]
    : [];
  for (const key of ['disallowedTools', 'disallowed-tools']) {
    if (extraArgs[key] === undefined) continue;
    const value = extraArgs[key];
    delete extraArgs[key];
    if (typeof value === 'string') disallowedTools.push(...parseToolList(value));
  }
  disallowedTools = dedupeStrings(disallowedTools);

  let allowDangerouslySkipPermissions = permissionMode === 'bypassPermissions';
  if (extraArgs['dangerously-skip-permissions'] !== undefined) {
    delete extraArgs['dangerously-skip-permissions'];
    permissionMode = 'bypassPermissions';
    allowDangerouslySkipPermissions = true;
  }
  if (extraArgs['allow-dangerously-skip-permissions'] !== undefined) {
    delete extraArgs['allow-dangerously-skip-permissions'];
    allowDangerouslySkipPermissions = true;
  }

  return {
    permissionMode,
    permissionPrompts,
    allowedTools,
    disallowedTools,
    extraArgs,
    allowDangerouslySkipPermissions,
  };
}

/**
 * Runs one Claude Code turn through the official Claude Agent SDK `query()`.
 * `canUseTool` forwards each tool permission check to the Web UI through
 * PermissionHub and blocks the turn until the user allows once, allows for the
 * session (when safe) or denies; session ids are mapped so later turns resume
 * the same Claude Code conversation.
 */
class ClaudeRuntime {
  constructor(config, log, questionHub, permissionHub) {
    this.config = config;
    this.log = log;
    this.questionHub = questionHub;
    this.permissionHub = permissionHub;
    this.lastError = null;
    this.route = null;
    this.cwd = config.cwd;
    this.generation = 0;
    this.readyInfo = null;
    this.sessions = new Map();
    this.sessionGrants = new Map();
    this.activeTurns = new Set();
    this.activeControllers = new Set();
  }

  hasSessionPermission(sessionId, toolName) {
    const grants = this.sessionGrants.get(sessionId);
    return Boolean(grants && grants.has(toolName));
  }

  grantSessionPermission(sessionId, toolName) {
    if (!sessionId || !toolName) return;
    let grants = this.sessionGrants.get(sessionId);
    if (!grants) {
      grants = new Set();
      this.sessionGrants.set(sessionId, grants);
    }
    grants.add(toolName);
    if (grants.size > 100) {
      const oldest = grants.values().next().value;
      if (oldest !== undefined) grants.delete(oldest);
    }
    if (this.sessionGrants.size > 500) {
      const oldest = this.sessionGrants.keys().next().value;
      if (oldest !== undefined) this.sessionGrants.delete(oldest);
    }
  }

  async ensure(route, cwd = this.config.cwd) {
    const target = {
      provider: (route?.provider || CLAUDE_PROVIDER).trim(),
      model: (route?.model || claudeDefaultModel(this.config)).trim(),
    };
    this.route = target;
    this.cwd = cwd;
    this.lastError = null;
    this.readyInfo = { name: 'Claude Code', version: '' };
    this.generation += 1;
    return this;
  }

  rememberSession(sessionId, claudeSessionId) {
    if (!sessionId || !claudeSessionId) return;
    this.sessions.delete(sessionId);
    this.sessions.set(sessionId, claudeSessionId);
    if (this.sessions.size > 500) {
      const oldest = this.sessions.keys().next().value;
      if (oldest !== undefined) this.sessions.delete(oldest);
    }
  }

  async runTurn({
    turn,
    sessionId,
    prompt,
    route,
    workspaceRoot,
    abortController,
  }) {
    if (turn.finished) return;
    const target = route?.model
      ? route
      : this.route ?? {
          provider: CLAUDE_PROVIDER,
          model: claudeDefaultModel(this.config),
        };
    const model = (target.model || claudeDefaultModel(this.config)).trim();
    let launch;
    try {
      launch = claudeSdkLaunchOptions(this.config);
    } catch (error) {
      turn.abort(failureMessage(error));
      return;
    }
    const knownSession = this.sessions.get(sessionId) || '';
    const claudeSessionId = knownSession || randomUUID();
    const controller =
      abortController instanceof AbortController
        ? abortController
        : new AbortController();
    const turnOwner = { sessionId, createdAt: Date.now() };
    this.activeTurns.add(turnOwner);
    this.activeControllers.add(controller);

    let settled = false;
    let stepStarted = false;
    let streamedText = false;
    let streamedThinking = false;
    let sawResult = false;
    let sawInit = false;
    let resultFailure = null;
    let toolCounter = 0;
    let sdkQuery = null;

    const previousOnFinished = turn.onFinished;
    const complete = () => {
      if (settled) return;
      settled = true;
      this.activeTurns.delete(turnOwner);
      this.activeControllers.delete(controller);
      this.permissionHub?.cancelOwner(
        turnOwner,
        'The assistant turn ended before permission was granted.',
      );
      if (!controller.signal.aborted) {
        try {
          controller.abort();
        } catch {
          // Already aborted.
        }
      }
      try {
        previousOnFinished?.();
      } catch {
        // Cleanup errors must not hide the turn result.
      }
    };
    turn.onFinished = complete;

    const recordSession = (value) => {
      if (typeof value === 'string' && value.trim()) {
        this.rememberSession(sessionId, value.trim());
      }
    };

    const finishOnce = (failure = null) => {
      if (turn.finished) {
        complete();
        return;
      }
      if (failure) {
        turn.failure = failure;
        turn.finishReason = 'error';
        this.lastError = failure;
        if (knownSession) this.sessions.delete(sessionId);
      }
      if (stepStarted) {
        stepStarted = false;
        turn.endStep();
      }
      turn.finish();
      complete();
    };

    const handleEvent = (event) => {
      if (!event || typeof event !== 'object' || turn.finished) return;
      switch (event.type) {
        case 'system': {
          if (event.subtype === 'init') {
            sawInit = true;
            recordSession(event.session_id);
            this.log.info(
              `Claude Code ready (${event.model ?? model}${
                event.session_id ? `, session ${event.session_id}` : ''
              }, permission mode ${event.permissionMode ?? launch.permissionMode})`,
            );
          }
          break;
        }
        case 'stream_event': {
          const inner = event.event;
          if (!inner || typeof inner !== 'object') break;
          if (inner.type === 'message_start') {
            streamedText = false;
            streamedThinking = false;
          } else if (inner.type === 'content_block_delta') {
            const delta = inner.delta;
            if (
              delta?.type === 'text_delta' &&
              typeof delta.text === 'string' &&
              delta.text
            ) {
              streamedText = true;
              turn.write('0', delta.text);
            } else if (
              delta?.type === 'thinking_delta' &&
              typeof delta.thinking === 'string' &&
              delta.thinking
            ) {
              streamedThinking = true;
              turn.write('g', delta.thinking);
            }
          } else if (inner.type === 'error') {
            resultFailure =
              inner.error?.message ||
              inner.message ||
              'Claude Code stream error';
          }
          break;
        }
        case 'assistant': {
          recordSession(event.session_id);
          const content = Array.isArray(event.message?.content)
            ? event.message.content
            : [];
          for (const block of content) {
            if (!block || typeof block !== 'object') continue;
            if (block.type === 'tool_use') {
              toolCounter += 1;
              turn.handleToolCall(sessionId, {
                callId:
                  typeof block.id === 'string' && block.id
                    ? block.id
                    : `claude-tool-${toolCounter}`,
                name:
                  typeof block.name === 'string' && block.name
                    ? block.name
                    : 'tool',
                arguments: JSON.stringify(block.input ?? {}),
              });
            } else if (block.type === 'text') {
              if (!streamedText && typeof block.text === 'string' && block.text) {
                turn.write('0', block.text);
              }
            } else if (block.type === 'thinking') {
              if (
                !streamedThinking &&
                typeof block.thinking === 'string' &&
                block.thinking
              ) {
                turn.write('g', block.thinking);
              }
            }
          }
          // Each assistant event closes one streamed model message.
          streamedText = false;
          streamedThinking = false;
          break;
        }
        case 'user': {
          const content = Array.isArray(event.message?.content)
            ? event.message.content
            : [];
          for (const block of content) {
            if (!block || block.type !== 'tool_result') continue;
            const callId =
              typeof block.tool_use_id === 'string' ? block.tool_use_id : '';
            if (!callId) continue;
            turn.handleToolResult(sessionId, {
              message: {
                content: [
                  {
                    toolCallId: callId,
                    content: toolResultContent(block.content),
                    isError: block.is_error === true,
                  },
                ],
                source: { callId },
              },
            });
          }
          break;
        }
        case 'result': {
          sawResult = true;
          recordSession(event.session_id);
          const usage = event.usage;
          if (usage && typeof usage === 'object') {
            turn.addUsage({
              inputTokens: Number(usage.input_tokens) || 0,
              outputTokens: Number(usage.output_tokens) || 0,
            });
          }
          if (
            event.is_error === true ||
            (typeof event.subtype === 'string' &&
              event.subtype.startsWith('error'))
          ) {
            const detail =
              typeof event.result === 'string' && event.result.trim()
                ? event.result.trim()
                : Array.isArray(event.errors) && event.errors.length
                  ? event.errors
                      .map((entry) =>
                        typeof entry === 'string'
                          ? entry
                          : entry?.message || JSON.stringify(entry),
                      )
                      .join('; ')
                  : event.subtype || 'Claude Code reported an error';
            resultFailure = detail;
          }
          break;
        }
        case 'error': {
          resultFailure =
            event.error?.message ||
            event.message ||
            'Claude Code reported an error';
          break;
        }
        default:
          break;
      }
    };

    try {
      const { query } = await import('@anthropic-ai/claude-agent-sdk');
      const childEnv = { ...process.env };
      // Allow launching from inside a Claude Code session without making the
      // child CLI refuse to start as nested.
      delete childEnv.CLAUDECODE;
      delete childEnv.CLAUDE_CODE_ENTRYPOINT;
      // bypassPermissions explicitly skips every approval; do not install the
      // host approval callback in that mode so the default experience never
      // blocks on a Web permission prompt.
      const canUseTool =
        launch.permissionPrompts === 'host' &&
        launch.permissionMode !== 'bypassPermissions'
          ? async (toolName, input, options = {}) => {
              const classified = classifyClaudePermission(
                toolName,
                input,
                workspaceRoot,
                options?.blockedPath,
              );
              const allowSessionAllowed =
                options?.suppressAlwaysAllowRule !== true &&
                options?.defaultToNo !== true &&
                classified.risk !== 'high';
              // Claude Code runs one CLI process per query, so a session grant
              // is also remembered bridge-side: the same tool is auto-allowed
              // for the rest of this bridge session while the call stays
              // non-high-risk (outside-workspace writes and shell commands
              // still ask every time).
              if (
                allowSessionAllowed &&
                this.hasSessionPermission(sessionId, toolName)
              ) {
                return {
                  behavior: 'allow',
                  decisionClassification: 'user_permanent',
                };
              }
              const requestId =
                typeof options?.requestId === 'string' && options.requestId
                  ? options.requestId
                  : `permission-${randomUUID()}`;
              const decision = await this.permissionHub.ask({
                owner: turnOwner,
                workspaceRoot,
                sessionId,
                requestId,
                toolName,
                input,
                cwd: workspaceRoot,
                toolUseID: options?.toolUseID || '',
                agentID: options?.agentID || '',
                title: options?.title || '',
                displayName: options?.displayName || '',
                description: options?.description || '',
                decisionReason: options?.decisionReason || '',
                blockedPath: options?.blockedPath || '',
                risk: classified.risk,
                riskReason: classified.riskReason,
                allowSessionAllowed,
                defaultToNo: options?.defaultToNo === true,
                signal: options?.signal,
              });
              if (decision.decision === 'allow') {
                return {
                  behavior: 'allow',
                  decisionClassification: 'user_temporary',
                };
              }
              if (decision.decision === 'allow_session') {
                this.grantSessionPermission(sessionId, toolName);
                const suggestions = Array.isArray(options?.suggestions)
                  ? options.suggestions
                  : [];
                const updatedPermissions = suggestions.length
                  ? suggestions
                  : [
                      {
                        type: 'addRules',
                        rules: [{ toolName }],
                        behavior: 'allow',
                        destination: 'session',
                      },
                    ];
                return {
                  behavior: 'allow',
                  updatedPermissions,
                  decisionClassification: 'user_permanent',
                };
              }
              return {
                behavior: 'deny',
                message:
                  decision.message || 'The user denied this tool call.',
                decisionClassification: 'user_reject',
              };
            }
          : undefined;
      const options = {
        cwd: workspaceRoot || this.cwd || this.config.cwd,
        env: childEnv,
        includePartialMessages: true,
        permissionMode: launch.permissionMode,
        permissionPrompts: launch.permissionPrompts,
        ...(launch.allowedTools.length
          ? { allowedTools: launch.allowedTools }
          : {}),
        ...(launch.disallowedTools.length
          ? { disallowedTools: launch.disallowedTools }
          : {}),
        ...(Object.keys(launch.extraArgs).length
          ? { extraArgs: launch.extraArgs }
          : {}),
        ...(model && model !== CLAUDE_DEFAULT_MODEL ? { model } : {}),
        ...(knownSession
          ? { resume: knownSession }
          : { sessionId: claudeSessionId }),
        abortController: controller,
        ...(this.config.claudeCommand
          ? { pathToClaudeCodeExecutable: this.config.claudeCommand }
          : {}),
        ...(launch.allowDangerouslySkipPermissions
          ? { allowDangerouslySkipPermissions: true }
          : {}),
        ...(canUseTool ? { canUseTool } : {}),
      };
      this.log.info(
        `starting Claude Code via Agent SDK (model ${model}, ${
          knownSession ? `resuming session ${knownSession}` : 'new session'
        }, permissionMode ${launch.permissionMode}, permissionPrompts ${launch.permissionPrompts})`,
      );
      stepStarted = true;
      turn.startStep();
      sdkQuery = query({ prompt, options });
      for await (const message of sdkQuery) {
        if (turn.finished) break;
        handleEvent(message);
      }
      if (!turn.finished) {
        let failure = resultFailure;
        if (!failure && !sawResult) {
          failure = sawInit
            ? 'Claude Code ended without returning a result.'
            : 'Claude Code failed to start.';
        }
        finishOnce(failure);
      }
    } catch (error) {
      if (!turn.finished) finishOnce(failureMessage(error));
      else complete();
    } finally {
      this.permissionHub?.cancelOwner(
        turnOwner,
        'The assistant turn ended before permission was granted.',
      );
      this.activeTurns.delete(turnOwner);
      this.activeControllers.delete(controller);
      if (!settled) complete();
      try {
        sdkQuery?.close?.();
      } catch {
        // Best effort.
      }
    }
  }

  state() {
    return {
      started: Boolean(this.route),
      ready: Boolean(this.route && this.readyInfo),
      serverInfo: this.readyInfo,
      lastError: this.lastError,
      provider: this.route?.provider ?? null,
      model: this.route?.model ?? null,
      cwd: this.cwd,
      generation: this.generation,
      backend: 'claude',
    };
  }

  async close() {
    for (const controller of [...this.activeControllers]) {
      try {
        controller.abort();
      } catch {
        // Best effort.
      }
    }
    for (const owner of [...this.activeTurns]) {
      this.permissionHub?.cancelOwner(owner, 'The assistant runtime is shutting down.');
    }
    this.activeControllers.clear();
    this.activeTurns.clear();
    this.sessionGrants.clear();
    this.route = null;
    this.readyInfo = null;
  }
}// ---------------------------------------------------------------------------
// Server
// ---------------------------------------------------------------------------

function createLogger(config) {
  const stamp = () => new Date().toISOString();
  return {
    info(message) {
      if (!config.quiet) console.log(`[${stamp()}] INFO  ${message}`);
    },
    warn(message) {
      console.warn(`[${stamp()}] WARN  ${message}`);
    },
    error(message) {
      console.error(`[${stamp()}] ERROR ${message}`);
    },
  };
}

export function startAssistantBridge(config) {
  const log = createLogger(config);
  const questionHub = new QuestionHub(log);
  const permissionHub = new PermissionHub(log, config.permissionTimeoutMs ?? 300_000);
  const dshRuntime = new DshRuntime(config, log, questionHub);
  const claudeRuntime = new ClaudeRuntime(config, log, questionHub, permissionHub);
  const dshCatalogService = createCatalogService({
    ...config,
    mock: false,
    backend: 'dsh',
    provider: config.backend === 'dsh' ? config.provider : '',
    model: config.backend === 'dsh' ? config.model : '',
  });
  const catalogServices = {
    dsh: dshCatalogService,
    claude: createStaticCatalogService(claudeCatalog(config)),
    mock: createStaticCatalogService(mockCatalog(config)),
  };
  const catalogServiceFor = (backendId) =>
    catalogServices[backendId] ?? dshCatalogService;
  const runtimeFor = (backendId) =>
    backendId === 'claude' ? claudeRuntime : dshRuntime;
  // sessionId -> backendId; a session id cannot run two turns at once.
  const activeTurns = new Map();
  const activeTurnsFor = (backendId) => {
    let count = 0;
    for (const value of activeTurns.values()) {
      if (value === backendId) count += 1;
    }
    return count;
  };
  const defaultProviderFor = (backendId, catalog) => {
    if (catalog?.default?.provider) return catalog.default.provider;
    if (backendId === 'claude') return CLAUDE_PROVIDER;
    if (backendId === 'mock') return 'mock';
    return config.provider;
  };
  const defaultModelFor = (backendId, catalog) => {
    if (catalog?.default?.model) return catalog.default.model;
    if (backendId === 'claude') return claudeDefaultModel(config);
    if (backendId === 'mock') return config.model || MOCK_MODELS[0];
    return config.model;
  };
  const harnessStateFor = (backendId) => {
    if (config.mock) return { started: false, ready: true, mock: true };
    if (backendId === 'claude') return claudeRuntime.state();
    return dshRuntime.state();
  };
  const startedAt = Date.now();

  const server = createServer(async (req, res) => {
    setCorsHeaders(config, req, res);

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    let url;
    try {
      url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    } catch {
      sendJson(res, 400, { ok: false, error: 'Invalid request URL' });
      return;
    }

    if (url.pathname === '/health' || url.pathname === '/api/assistant/health') {
      let backendId = config.backend;
      try {
        backendId = resolveBackendId(config, url.searchParams.get('backend'));
      } catch (error) {
        sendJson(res, error.statusCode ?? 400, {
          ok: false,
          code: error.code ?? 'unknown-backend',
          error: error instanceof Error ? error.message : String(error),
        });
        return;
      }
      const catalog = catalogServiceFor(backendId).peek();
      sendJson(res, 200, {
        ok: true,
        service: 'mcl-assistant-bridge',
        version: VERSION,
        mock: config.mock,
        backend: backendId,
        backends: assistantBackendList(config),
        uptimeMs: Date.now() - startedAt,
        provider: defaultProviderFor(backendId, catalog),
        model: defaultModelFor(backendId, catalog),
        workspace: describeWorkspace(config.workspace),
        filebrowser: config.filebrowserMode,
        harness: harnessStateFor(backendId),
      });
      return;
    }

    if (!url.pathname.startsWith('/api/')) {
      sendJson(res, 404, { ok: false, error: 'Not found' });
      return;
    }

    if (!isInternalAuthorised(config, req) || !isAuthorised(config, req)) {
      res.setHeader('WWW-Authenticate', 'Bearer');
      sendJson(res, 401, { ok: false, error: 'Unauthorized' });
      return;
    }

    if (url.pathname === '/api/assistant/config') {
      if (req.method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed' });
        return;
      }
      let backendId = config.backend;
      try {
        backendId = resolveBackendId(config, url.searchParams.get('backend'));
      } catch (error) {
        sendJson(res, error.statusCode ?? 400, {
          ok: false,
          code: error.code ?? 'unknown-backend',
          error: error instanceof Error ? error.message : String(error),
        });
        return;
      }
      const catalog = catalogServiceFor(backendId).peek();
      sendJson(res, 200, {
        ok: true,
        version: VERSION,
        mock: config.mock,
        backend: backendId,
        backends: assistantBackendList(config),
        provider: defaultProviderFor(backendId, catalog),
        model: defaultModelFor(backendId, catalog),
        maxTokens: config.maxTokens ?? null,
        cwd: config.cwd,
        workspace: describeWorkspace(config.workspace),
        protocol: 'data-stream-v1',
        features: {
          reasoning: true,
          toolCalls: true,
          subagents: true,
          streaming: true,
          cancel: false,
          modelSelection: true,
          backendSelection: true,
          workspace: true,
          uploads: true,
          skills: true,
          questions: true,
          permissions: true,
        },
      });
      return;
    }

    if (url.pathname === '/api/assistant/questions') {
      if (req.method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed' });
        return;
      }
      try {
        const workspace = await resolveRequestWorkspace(
          config,
          req,
          url.searchParams.get('workspace') ?? '',
        );
        sendJson(res, 200, {
          ok: true,
          questions: questionHub.list(workspace.root),
        });
      } catch (error) {
        sendJson(res, error.statusCode ?? 400, {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        });
      }
      return;
    }

    if (url.pathname === '/api/assistant/questions/answer') {
      if (req.method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed' });
        return;
      }
      let body;
      try {
        body = await readJsonBody(req);
      } catch (error) {
        sendJson(res, error.statusCode ?? 400, {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        });
        return;
      }
      const requestId = typeof body.requestId === 'string' ? body.requestId : '';
      if (!requestId) {
        sendJson(res, 400, { ok: false, error: 'Missing question requestId' });
        return;
      }
      let workspace;
      try {
        workspace = await resolveRequestWorkspace(
          config,
          req,
          typeof body.workspace === 'string' ? body.workspace : '',
        );
      } catch (error) {
        sendJson(res, error.statusCode ?? 400, {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        });
        return;
      }
      const result = questionHub.answer(requestId, body, workspace.root);
      if (result.status >= 400) {
        sendJson(res, result.status, {
          ok: false,
          error: result.error ?? 'The question could not be answered',
        });
        return;
      }
      sendJson(res, 200, { ok: true });
      return;
    }

    if (url.pathname === '/api/assistant/permissions') {
      if (req.method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed' });
        return;
      }
      try {
        const workspace = await resolveRequestWorkspace(
          config,
          req,
          url.searchParams.get('workspace') ?? '',
        );
        sendJson(res, 200, {
          ok: true,
          permissions: permissionHub.list(workspace.root),
        });
      } catch (error) {
        sendJson(res, error.statusCode ?? 400, {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        });
      }
      return;
    }

    if (url.pathname === '/api/assistant/permissions/answer') {
      if (req.method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed' });
        return;
      }
      let body;
      try {
        body = await readJsonBody(req);
      } catch (error) {
        sendJson(res, error.statusCode ?? 400, {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        });
        return;
      }
      const requestId = typeof body.requestId === 'string' ? body.requestId : '';
      if (!requestId) {
        sendJson(res, 400, { ok: false, error: 'Missing permission requestId' });
        return;
      }
      let workspace;
      try {
        workspace = await resolveRequestWorkspace(
          config,
          req,
          typeof body.workspace === 'string' ? body.workspace : '',
        );
      } catch (error) {
        sendJson(res, error.statusCode ?? 400, {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        });
        return;
      }
      const result = permissionHub.answer(requestId, body, workspace.root);
      if (result.status >= 400) {
        sendJson(res, result.status, {
          ok: false,
          error: result.error ?? 'The permission request could not be answered',
        });
        return;
      }
      sendJson(res, 200, { ok: true });
      return;
    }

    if (url.pathname === '/api/assistant/permissions/cancel') {
      if (req.method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed' });
        return;
      }
      let body;
      try {
        body = await readJsonBody(req);
      } catch (error) {
        sendJson(res, error.statusCode ?? 400, {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        });
        return;
      }
      const requestId = typeof body.requestId === 'string' ? body.requestId : '';
      if (!requestId) {
        sendJson(res, 400, { ok: false, error: 'Missing permission requestId' });
        return;
      }
      let workspace;
      try {
        workspace = await resolveRequestWorkspace(
          config,
          req,
          typeof body.workspace === 'string' ? body.workspace : '',
        );
      } catch (error) {
        sendJson(res, error.statusCode ?? 400, {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        });
        return;
      }
      const cancelled = permissionHub.cancelRequest(
        requestId,
        workspace.root,
        typeof body.message === 'string' ? body.message : undefined,
      );
      sendJson(res, 200, { ok: true, cancelled });
      return;
    }

    if (url.pathname === '/api/assistant/models') {
      if (req.method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed' });
        return;
      }
      let backendId = config.backend;
      try {
        backendId = resolveBackendId(config, url.searchParams.get('backend'));
      } catch (error) {
        sendJson(res, error.statusCode ?? 400, {
          ok: false,
          code: error.code ?? 'unknown-backend',
          error: error instanceof Error ? error.message : String(error),
        });
        return;
      }
      const refresh = url.searchParams.get('refresh');
      const catalog = await catalogServiceFor(backendId).get(
        refresh === '1' || refresh === 'true',
      );
      sendJson(res, 200, {
        ok: true,
        mock: config.mock,
        backend: backendId,
        backends: assistantBackendList(config),
        source: catalog.source,
        providers: catalog.providers,
        default: catalog.default,
        error: catalog.error,
      });
      return;
    }

    if (url.pathname === '/api/assistant/workspace') {
      if (req.method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed' });
        return;
      }
      try {
        const dir = url.searchParams.get('path') ?? '';
        const workspace = await resolveRequestWorkspace(
          config,
          req,
          url.searchParams.get('workspace') ?? '',
        );
        const listing = await listWorkspace(workspace, dir);
        sendJson(res, 200, {
          ok: true,
          workspace: describeWorkspace(workspace),
          path: listing.path,
          entries: listing.entries,
          truncated: listing.truncated,
        });
      } catch (error) {
        sendJson(res, error.statusCode ?? 400, {
          ok: false,
          code: error.code ?? 'workspace-error',
          error: error instanceof Error ? error.message : String(error),
        });
      }
      return;
    }

    if (url.pathname === '/api/assistant/workspace/write') {
      if (req.method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed' });
        return;
      }
      if (config.filebrowserMode && !requestPermission(req, 'create')) {
        sendJson(res, 403, {
          ok: false,
          code: 'forbidden',
          error: 'The File Browser account does not have write permission.',
        });
        return;
      }
      try {
        const directory = url.searchParams.get('path') ?? '';
        const workspace = await resolveRequestWorkspace(
          config,
          req,
          url.searchParams.get('workspace') ?? '',
        );
        const data = await readRawBody(req, MAX_UPLOAD_BYTES);
        const file = await writeWorkspaceFile(workspace, directory, data, {
          unique: url.searchParams.get('unique') === '1',
        });
        sendJson(res, 200, { ok: true, workspace: describeWorkspace(workspace), file });
      } catch (error) {
        sendJson(res, error.statusCode ?? 400, {
          ok: false,
          code: error.code ?? 'write-failed',
          error: error instanceof Error ? error.message : String(error),
        });
      }
      return;
    }

    if (url.pathname === '/api/assistant/workspace/mkdir') {
      if (req.method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed' });
        return;
      }
      if (config.filebrowserMode && !requestPermission(req, 'create')) {
        sendJson(res, 403, {
          ok: false,
          code: 'forbidden',
          error: 'The File Browser account does not have create permission.',
        });
        return;
      }
      try {
        const workspace = await resolveRequestWorkspace(
          config,
          req,
          url.searchParams.get('workspace') ?? '',
        );
        const directory = await ensureWorkspaceDirectory(
          workspace,
          url.searchParams.get('path') ?? '',
        );
        sendJson(res, 200, { ok: true, workspace: describeWorkspace(workspace), directory });
      } catch (error) {
        sendJson(res, error.statusCode ?? 400, {
          ok: false,
          code: error.code ?? 'mkdir-failed',
          error: error instanceof Error ? error.message : String(error),
        });
      }
      return;
    }

    if (url.pathname === '/api/assistant/workspace/delete') {
      if (req.method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed' });
        return;
      }
      if (config.filebrowserMode && !requestPermission(req, 'delete')) {
        sendJson(res, 403, {
          ok: false,
          code: 'forbidden',
          error: 'The File Browser account does not have delete permission.',
        });
        return;
      }
      try {
        const workspace = await resolveRequestWorkspace(
          config,
          req,
          url.searchParams.get('workspace') ?? '',
        );
        const deleted = await deleteWorkspaceEntry(
          workspace,
          url.searchParams.get('path') ?? '',
        );
        sendJson(res, 200, {
          ok: true,
          workspace: describeWorkspace(workspace),
          deleted,
        });
      } catch (error) {
        sendJson(res, error.statusCode ?? 400, {
          ok: false,
          code: error.code ?? 'delete-failed',
          error: error instanceof Error ? error.message : String(error),
        });
      }
      return;
    }

    if (url.pathname === '/api/assistant/workspace/rename') {
      if (req.method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed' });
        return;
      }
      if (config.filebrowserMode && !requestPermission(req, 'rename')) {
        sendJson(res, 403, {
          ok: false,
          code: 'forbidden',
          error: 'The File Browser account does not have rename permission.',
        });
        return;
      }
      try {
        const workspace = await resolveRequestWorkspace(
          config,
          req,
          url.searchParams.get('workspace') ?? '',
        );
        const renamed = await renameWorkspaceFile(
          workspace,
          url.searchParams.get('path') ?? '',
          url.searchParams.get('name') ?? '',
        );
        sendJson(res, 200, {
          ok: true,
          workspace: describeWorkspace(workspace),
          file: renamed,
        });
      } catch (error) {
        sendJson(res, error.statusCode ?? 400, {
          ok: false,
          code: error.code ?? 'rename-failed',
          error: error instanceof Error ? error.message : String(error),
        });
      }
      return;
    }

    if (url.pathname === '/api/assistant/skills/deploy') {
      if (req.method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed' });
        return;
      }
      if (config.filebrowserMode && !requestPermission(req, 'create')) {
        sendJson(res, 403, {
          ok: false,
          code: 'forbidden',
          error: 'The File Browser account does not have create permission.',
        });
        return;
      }
      try {
        const workspace = await resolveRequestWorkspace(
          config,
          req,
          url.searchParams.get('workspace') ?? '',
        );
        const body = await readJsonBody(req, MAX_SKILLS_BODY_BYTES);
        if (!Array.isArray(body?.skills)) {
          sendJson(res, 400, {
            ok: false,
            code: 'invalid-skills',
            error: 'The request body must contain a skills array.',
          });
          return;
        }
        // Target selection: ?backend= / body.backend (dsh -> .dsh/skills,
        // claude -> .claude/skills) and an optional explicit ?directory= /
        // body.directory that must name one of the supported skill roots.
        const queryBackend = url.searchParams.get('backend');
        const rawBackend =
          queryBackend !== null ? queryBackend : body?.backend;
        const queryDirectory = url.searchParams.get('directory');
        const rawDirectory =
          queryDirectory !== null ? queryDirectory : body?.directory;
        let defaultBackend = 'dsh';
        if (config.mock) defaultBackend = 'dsh';
        else if (config.backend === 'claude') defaultBackend = 'claude';
        const hasRawBackend =
          !(rawBackend === undefined || rawBackend === null || rawBackend === '');
        const hasRawDirectory =
          !(rawDirectory === undefined || rawDirectory === null || rawDirectory === '');
        let targetBackend;
        if (hasRawBackend) {
          targetBackend = rawBackend;
        } else if (hasRawDirectory) {
          // An explicit directory selects the target on its own; do not let
          // the bridge's default backend conflict with `.claude/skills`, etc.
          targetBackend = undefined;
        } else {
          targetBackend = defaultBackend;
        }
        const effectiveBackend =
          config.mock &&
          typeof targetBackend === 'string' &&
          targetBackend.trim().toLowerCase() === 'mock'
            ? 'dsh'
            : targetBackend;
        const deployed = await deployPmSkills(workspace, body.skills, {
          backend: effectiveBackend,
          directory: rawDirectory,
        });
        const { counts } = deployed;
        log.info(
          `skills deployment (${deployed.backend}) in ${workspace.relativePath}/${deployed.directory}: ` +
            `${counts.installed} installed, ${counts.updated} updated, ` +
            `${counts.unchanged} unchanged, ${counts.failed} failed`,
        );
        for (const result of deployed.results) {
          if (result.status === 'failed') {
            log.warn(
              `skill "${result.name ?? '?'}" from ${result.serviceUrl ?? 'unknown service'} failed: ${result.error}`,
            );
          }
        }
        sendJson(res, 200, {
          ok: true,
          workspace: describeWorkspace(workspace),
          backend: deployed.backend,
          directory: deployed.directory,
          counts: deployed.counts,
          results: deployed.results,
        });
      } catch (error) {
        sendJson(res, error.statusCode ?? 400, {
          ok: false,
          code: error.code ?? 'skill-deploy-failed',
          error: error instanceof Error ? error.message : String(error),
        });
      }
      return;
    }

    if (url.pathname === '/api/assistant/workspace/file') {
      if (req.method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed' });
        return;
      }
      try {
        if (config.filebrowserMode && !requestPermission(req, 'download')) {
          const error = new Error('The File Browser account does not have download permission.');
          error.statusCode = 403;
          throw error;
        }
        const workspace = await resolveRequestWorkspace(
          config,
          req,
          url.searchParams.get('workspace') ?? '',
        );
        const file = await resolveWorkspaceFile(
          workspace,
          url.searchParams.get('path') ?? '',
        );
        res.writeHead(200, {
          'Content-Type': file.mimeType,
          'Content-Length': file.size,
          'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(file.name)}`,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        createReadStream(file.absolute).on('error', () => res.destroy()).pipe(res);
      } catch (error) {
        sendJson(res, error.statusCode ?? 400, {
          ok: false,
          code: error.code ?? 'workspace-error',
          error: error instanceof Error ? error.message : String(error),
        });
      }
      return;
    }

    if (url.pathname === '/api/assistant/uploads') {
      if (req.method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed' });
        return;
      }
      if (config.filebrowserMode && !requestPermission(req, 'create')) {
        sendJson(res, 403, {
          ok: false,
          code: 'forbidden',
          error: 'The File Browser account does not have upload permission.',
        });
        return;
      }
      const name = decodeHeaderText(headerText(req, 'x-mcl-file-name'));
      if (!name.trim()) {
        sendJson(res, 400, {
          ok: false,
          code: 'missing-file-name',
          error: 'The X-MCL-File-Name header is required.',
        });
        return;
      }
      let buffer;
      try {
        buffer = await readRawBody(req, MAX_UPLOAD_BYTES);
      } catch (error) {
        sendJson(res, error.statusCode ?? 400, {
          ok: false,
          code: error.code ?? 'upload-failed',
          error: error instanceof Error ? error.message : String(error),
        });
        return;
      }
      try {
        const workspace = await resolveRequestWorkspace(
          config,
          req,
          url.searchParams.get('workspace') ?? '',
        );
        const file = await saveWorkspaceUpload(workspace, {
          name,
          data: buffer,
          mimeType: decodeHeaderText(headerText(req, 'x-mcl-file-type')),
        });
        log.info(
          `workspace upload: ${file.path} (${file.size} bytes, ${file.mimeType})`,
        );
        sendJson(res, 200, {
          ok: true,
          workspace: describeWorkspace(workspace),
          file,
        });
      } catch (error) {
        sendJson(res, error.statusCode ?? 400, {
          ok: false,
          code: error.code ?? 'upload-failed',
          error: error instanceof Error ? error.message : String(error),
        });
      }
      return;
    }

    if (url.pathname === '/api/assistant/chat') {
      if (req.method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed' });
        return;
      }

      let body;
      try {
        body = await readJsonBody(req);
      } catch (error) {
        sendJson(res, error.statusCode ?? 400, {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        });
        return;
      }

      // The backend is selected per request (defaults to --backend). The
      // provider/model route is chosen in the chat header and resolved against
      // that backend's catalog (DSH profile routes or the Claude model list).
      const headerBackend = req.headers['x-mcl-assistant-backend'];
      let backendId = config.backend;
      try {
        backendId = resolveBackendId(
          config,
          typeof body.backend === 'string' && body.backend.trim()
            ? body.backend
            : Array.isArray(headerBackend)
              ? headerBackend[0]
              : headerBackend ?? '',
        );
      } catch (error) {
        sendJson(res, error.statusCode ?? 400, {
          ok: false,
          code: error.code ?? 'unknown-backend',
          error: error instanceof Error ? error.message : String(error),
        });
        return;
      }
      const catalogService = catalogServiceFor(backendId);
      let catalog = await catalogService.get();
      let route = resolveRoute(body, catalog);
      const requestedProvider =
        typeof body.provider === 'string' ? body.provider.trim() : '';
      if (!route && requestedProvider) {
        catalog = await catalogService.get(true);
        route = resolveRoute(body, catalog);
      }
      if (!route) {
        const available = catalog.providers.map((entry) => entry.id).join(', ');
        sendJson(res, 400, {
          ok: false,
          code: 'unknown-model-route',
          error: requestedProvider
            ? `Provider "${requestedProvider}" is not configured for backend "${backendId}". Available providers: ${available || 'none'}.`
            : `No model route is configured for backend "${backendId}".`,
          backend: backendId,
          providers: catalog.providers.map((entry) => entry.id),
        });
        return;
      }

      const headerSession = req.headers['x-mcl-assistant-session'];
      const sessionId = normaliseSessionId(
        Array.isArray(headerSession) ? headerSession[0] : headerSession ?? body.sessionId,
      );
      let requestWorkspace;
      try {
        requestWorkspace = await resolveRequestWorkspace(
          config,
          req,
          typeof body.workspace === 'string' ? body.workspace : '',
        );
      } catch (error) {
        sendJson(res, error.statusCode ?? 400, {
          ok: false,
          code: error.code ?? 'workspace-error',
          error: error instanceof Error ? error.message : String(error),
        });
        return;
      }
      const attachments = await prepareChatAttachments(requestWorkspace, body.messages);
      let userText = extractLastUserText(body.messages);
      if (!userText && !attachments.length) {
        sendJson(res, 400, { ok: false, error: 'The request contains no user message.' });
        return;
      }
      if (!userText) {
        userText = 'Please review the attached files.';
      }
      // Optional per-request guidance entered in the left settings tab. It is
      // applied to this prompt only; DSH's own configuration is never touched.
      const instructions =
        typeof body.instructions === 'string' ? body.instructions.trim() : '';
      const attachmentSection = attachmentPromptSection(attachments);
      const promptText = [instructions, attachmentSection, userText]
        .filter(Boolean)
        .join('\n\n---\n\n');
      if (activeTurns.has(sessionId)) {
        sendJson(res, 409, {
          ok: false,
          error: 'This assistant session is still running. Wait for it to finish or start a new chat.',
        });
        return;
      }
      // Restarting DSH to change the route or working directory aborts every
      // running DSH turn, so both switches wait until that backend is idle.
      // Claude Code spawns an independent process per turn, so it does not
      // share this restriction.
      if (!config.mock && backendId === 'dsh') {
        const activeRoute = dshRuntime.route;
        if (
          activeTurnsFor('dsh') > 0 &&
          activeRoute &&
          routeKey(activeRoute) !== routeKey(route)
        ) {
          sendJson(res, 409, {
            ok: false,
            code: 'model-route-busy',
            error: `Another assistant session is running with ${activeRoute.provider}/${activeRoute.model}. Wait for it to finish before switching models.`,
          });
          return;
        }
        if (
          activeTurnsFor('dsh') > 0 &&
          dshRuntime.client &&
          path.resolve(dshRuntime.cwd ?? config.cwd) !==
            path.resolve(requestWorkspace.root)
        ) {
          sendJson(res, 409, {
            ok: false,
            code: 'workspace-busy',
            error: 'Another assistant session is running in a different workspace. Wait for it to finish before switching directories.',
          });
          return;
        }
      }

      res.setHeader('X-MCL-Assistant-Session', sessionId);
      res.setHeader('X-MCL-Assistant-Backend', backendId);
      res.setHeader('X-MCL-Assistant-Provider', route.provider);
      res.setHeader('X-MCL-Assistant-Model', route.model);
      const encoder = new DataStreamEncoder(res);
      activeTurns.set(sessionId, backendId);
      encoder.start();

      const turn = new StreamTurn({ encoder, rootSessionId: sessionId });
      let cleaned = false;
      const cleanup = () => {
        if (cleaned) return;
        cleaned = true;
        activeTurns.delete(sessionId);
        clearTimeout(timeoutTimer);
      };
      turn.onFinished = cleanup;
      const timeoutTimer = setTimeout(() => {
        turn.abort('The assistant turn timed out.');
        cleanup();
      }, config.turnTimeoutMs);
      timeoutTimer.unref?.();

      let claudeAbortController = null;
      res.on('close', () => {
        // The browser aborted (or finished). Stop forwarding; for Claude Code
        // a client disconnect aborts the turn (and denies pending permissions).
        encoder.closed = true;
        if (!turn.finished && claudeAbortController) {
          try {
            claudeAbortController.abort();
          } catch {
            // Already aborted.
          }
        }
      });

      try {
        if (config.mock) {
          await runMockTurn({
            turn,
            sessionId,
            prompt: promptText,
            route,
            attachments,
            questionHub,
            workspaceRoot: requestWorkspace.root,
          });
        } else if (backendId === 'claude') {
          const ready = await claudeRuntime.ensure(route, requestWorkspace.root);
          claudeAbortController = new AbortController();
          await ready.runTurn({
            turn,
            sessionId,
            prompt: promptText,
            route,
            workspaceRoot: requestWorkspace.root,
            abortController: claudeAbortController,
          });
        } else {
          const ready = await dshRuntime.ensure(route, requestWorkspace.root);
          await ready.prepareSession(sessionId);
          const subscription = ready.subscribeTree(sessionId);
          const pump = (async () => {
            try {
              for await (const notification of subscription) {
                turn.handleNotification(notification);
                if (turn.finished) break;
              }
            } catch (error) {
              if (!turn.finished) turn.abort(failureMessage(error));
            } finally {
              subscription.unsubscribe?.();
              cleanup();
            }
          })();
          await ready.prompt(sessionId, promptText);
          // The pump finishes the turn on `session.status: idle`. When the
          // subscription fails early we surface that error immediately.
          await Promise.race([
            new Promise((resolve) => {
              const check = () => (turn.finished ? resolve() : setTimeout(check, 120));
              check();
            }),
            new Promise((resolve) => {
              res.on('close', resolve);
            }),
          ]);
          if (!turn.finished) {
            // The client went away; leave the pump running so the session
            // becomes idle and can be reused, but do not wait on it.
            pump.catch(() => {});
          }
        }
      } catch (error) {
        turn.abort(failureMessage(error));
        cleanup();
      }

      if (!turn.finished) {
        // Mock/Claude turns finish themselves; this guards future early returns.
        turn.abort('The assistant stream ended unexpectedly.');
      }
      return;
    }

    sendJson(res, 404, { ok: false, error: 'Not found' });
  });

  server.on('error', (error) => {
    log.error(
      `Assistant bridge server error: ${error instanceof Error ? error.message : String(error)}`,
    );
  });

  const address = server.listen(config.port, config.host, () => {
    const shownHost = config.host === '0.0.0.0' ? 'localhost' : config.host;
    log.info(
      `MCL assistant bridge listening on http://${shownHost}:${config.port} (${
        config.mock
          ? 'mock'
          : config.backend === 'claude'
            ? `claude (${config.model || CLAUDE_DEFAULT_MODEL})`
            : config.provider
              ? `${config.provider}/${config.model || 'default'}`
              : 'dsh (provider/model from DSH config)'
      }, workspace ${config.workspace.relativePath})`,
    );
    if (config.host !== '127.0.0.1' && config.host !== 'localhost' && !config.token) {
      log.warn(
        'The bridge is reachable from the network without an access token. Pass --token or bind 127.0.0.1.',
      );
    }
  });

  const shutdown = async (signal) => {
    log.info(`received ${signal}; shutting down`);
    server.close();
    await dshRuntime.close();
    await claudeRuntime.close();
    process.exit(0);
  };
  process.once('SIGINT', () => void shutdown('SIGINT'));
  process.once('SIGTERM', () => void shutdown('SIGTERM'));

  return {
    server,
    runtime: dshRuntime,
    claudeRuntime,
    backends: catalogServices,
    catalog: dshCatalogService,
    config,
    close: async () => {
      server.close();
      await dshRuntime.close();
      await claudeRuntime.close();
    },
  };
}

const isMain =
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
  try {
    startAssistantBridge(readConfiguration(process.argv.slice(2)));
  } catch (error) {
    console.error(
      `[mcl-assistant] ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exit(1);
  }
}