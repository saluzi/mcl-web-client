/**
 * File Browser integration broker.
 *
 * File Browser runs as a separate process and owns accounts, permissions and
 * the served data tree. This module adds the browser-facing pieces on the app
 * origin:
 *
 *   - login/session endpoints backed by File Browser's `/api/login`
 *   - a small authenticated file API for the workspace panel and uploads
 *   - a reverse proxy for the native File Browser UI at `/fb`
 *   - a reverse proxy for the assistant bridge when same-origin mode is used
 *
 * File Browser itself is never exposed to the browser directly. Sessions are
 * HttpOnly and hold the File Browser JWT only on the server.
 */
import { execFileSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { basename, dirname, join, parse as pathName, resolve, sep } from 'node:path';
import { randomBytes } from 'node:crypto';

export const FILEBROWSER_BASE_PATH = '/fb';
export const FILEBROWSER_COOKIE = 'mcl_fb_session';
const SESSION_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const MAX_JSON_BYTES = 64 * 1024;
const MAX_UPLOAD_BYTES = 64 * 1024 * 1024;
const MAX_DIRECTORY_NODES = 1000;

function logDefault(level, message) {
  const logger = level === 'error' ? console.error : console.log;
  logger(`[filebrowser] ${message}`);
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseCookies(req) {
  const header = req.headers.cookie;
  if (!header) return {};
  const cookies = {};
  for (const part of String(header).split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (name) {
      try {
        cookies[name] = decodeURIComponent(value);
      } catch {
        cookies[name] = value;
      }
    }
  }
  return cookies;
}

function setSessionCookie(res, token, maxAgeSeconds) {
  res.setHeader(
    'Set-Cookie',
    `${FILEBROWSER_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.max(
      0,
      Math.floor(maxAgeSeconds),
    )}`,
  );
}

function clearSessionCookie(res) {
  res.setHeader(
    'Set-Cookie',
    `${FILEBROWSER_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`,
  );
}

async function readBody(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) {
      const error = new Error(`Request body exceeds ${limit} bytes`);
      error.statusCode = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJsonBody(req) {
  const buffer = await readBody(req, MAX_JSON_BYTES);
  if (buffer.length === 0) return {};
  try {
    return JSON.parse(buffer.toString('utf8'));
  } catch {
    const error = new Error('Invalid JSON request body');
    error.statusCode = 400;
    throw error;
  }
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Length', Buffer.byteLength(body));
  res.end(body);
}

function sendError(res, status, message, code = null) {
  sendJson(res, status, { ok: false, ...(code ? { code } : {}), error: message });
}

function isInside(root, candidate) {
  const relative = resolve(candidate).slice(resolve(root).length);
  return (
    resolve(candidate) === resolve(root) ||
    (relative.startsWith(sep) && !relative.includes(`..${sep}`) && relative !== '..')
  );
}

function normaliseRelativePath(value) {
  const raw = typeof value === 'string' ? value : '';
  const text = raw.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!text) return '';
  const parts = text.split('/');
  const output = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      const error = new Error('Path escapes the user workspace');
      error.statusCode = 400;
      throw error;
    }
    output.push(part);
  }
  return output.join('/');
}

function relativeScope(scope) {
  const raw = typeof scope === 'string' ? scope : '';
  const text = raw.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
  if (!text || text === '.') return '';
  return normaliseRelativePath(text);
}

function encodePath(relativePath) {
  return normaliseRelativePath(relativePath)
    .split('/')
    .filter(Boolean)
    .map((part) => encodeURIComponent(part))
    .join('/');
}

function decodeJwt(token) {
  const part = String(token).split('.')[1];
  if (!part) throw new Error('File Browser returned a malformed token');
  return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
}

function expiryMs(claims, fallbackMs) {
  return typeof claims?.exp === 'number' && Number.isFinite(claims.exp)
    ? claims.exp * 1000
    : fallbackMs;
}

function sanitiseUserName(value) {
  return String(value ?? '')
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .slice(0, 80);
}

/**
 * Start one File Browser process. A missing database initialises the admin
 * account with the supplied password (File Browser expects a bcrypt hash on
 * quick setup, so it is generated with the binary's own `hash` command).
 */
export async function startFilebrowserService(options) {
  const binary = options.binary;
  if (!binary || !existsSync(binary)) {
    throw new Error(
      `File Browser binary not found: ${binary ?? '(unset)'}. Expected filebrowser/filebrowser${process.platform === 'win32' ? '.exe' : ''}.`,
    );
  }
  const root = resolve(options.root);
  const database = resolve(options.database);
  const host = options.host ?? '127.0.0.1';
  const port = Number(options.port ?? 8088);
  const basePath = options.basePath ?? FILEBROWSER_BASE_PATH;
  const adminUser = options.adminUser ?? 'admin';
  const adminPassword = options.adminPassword ?? 'adminpassword123';
  await mkdir(root, { recursive: true });
  await mkdir(dirname(database), { recursive: true });

  const args = [
    '--address',
    host,
    '--port',
    String(port),
    '--root',
    root,
    '--database',
    database,
    '--baseURL',
    basePath,
    '--log',
    'stdout',
    '--tokenExpirationTime',
    options.tokenExpirationTime ?? '24h',
  ];
  if (!existsSync(database)) {
    const hash = execFileSync(binary, ['hash', adminPassword], {
      encoding: 'utf8',
      windowsHide: true,
    }).trim();
    args.push('--username', adminUser, '--password', hash);
  }

  const child = spawn(binary, args, {
    cwd: options.cwd ?? process.cwd(),
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  const prefix = (chunk) => {
    const text = chunk.toString().trimEnd();
    if (!text) return;
    for (const line of text.split(/\r?\n/)) console.log(`[filebrowser] ${line}`);
  };
  child.stdout.on('data', prefix);
  child.stderr.on('data', prefix);

  const url = `http://${host}:${port}`;
  const deadline = Date.now() + 30000;
  for (;;) {
    if (Date.now() > deadline) {
      try {
        child.kill();
      } catch {
        // Ignore.
      }
      throw new Error(`File Browser did not start on ${url}`);
    }
    try {
      const response = await fetch(`${url}/health`);
      if (response.ok) break;
    } catch {
      // Still starting.
    }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 250));
  }

  // New users created in the native admin UI get their own /users/<name>
  // scope (and that directory), so the default data-isolation policy applies
  // without asking the administrator to set a scope by hand. Existing user
  // scopes are never rewritten.
  try {
    const serviceUrl = `${url}${basePath}`;
    const login = await fetch(`${serviceUrl}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: adminUser, password: adminPassword }),
    });
    if (login.ok) {
      const token = (await login.text()).trim();
      const settingsResponse = await fetch(`${serviceUrl}/api/settings`, {
        headers: { 'X-Auth': token },
      });
      if (settingsResponse.ok) {
        const settings = await settingsResponse.json();
        if (settings?.createUserDir !== true) {
          settings.createUserDir = true;
          const update = await fetch(`${serviceUrl}/api/settings`, {
            method: 'PUT',
            headers: {
              'X-Auth': token,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify(settings),
          });
          if (!update.ok) {
            console.warn(
              `[filebrowser] could not enable createUserDir (${update.status})`,
            );
          }
        }
      }
    } else {
      console.warn(
        `[filebrowser] admin login failed (${login.status}); user-directory defaults were not checked`,
      );
    }
  } catch (error) {
    console.warn(`[filebrowser] user-directory defaults were not checked: ${error.message}`);
  }

  return {
    child,
    url,
    root,
    database,
    adminUser,
    adminPassword,
    basePath,
    async close() {
      // Wait for the process to actually exit: on Windows the SQLite database
      // stays locked for a moment after the termination signal, which makes an
      // immediate cleanup of a temporary test root fail with EBUSY.
      if (child.exitCode === null && child.signalCode === null) child.kill();
      await new Promise((resolvePromise) => {
        if (child.exitCode !== null || child.signalCode !== null) {
          resolvePromise();
          return;
        }
        const timer = setTimeout(() => {
          try {
            child.kill('SIGKILL');
          } catch {
            // Already gone.
          }
          resolvePromise();
        }, 4000);
        child.once('exit', () => {
          clearTimeout(timer);
          resolvePromise();
        });
      });
    },
  };
}

/**
 * Create the app-origin middleware. `next` receives every request this broker
 * does not own, so it composes with Vite's own middlewares.
 */
export function createFilebrowserBroker(options) {
  const filebrowserUrl = String(options.filebrowserUrl ?? '').replace(/\/+$/, '');
  if (!filebrowserUrl) throw new Error('filebrowserUrl is required');
  const root = resolve(options.root);
  const basePath = options.basePath ?? FILEBROWSER_BASE_PATH;
  const adminUser = options.adminUser ?? 'admin';
  const adminPassword = options.adminPassword ?? '';
  const internalToken = options.internalToken ?? '';
  const assistantTarget = options.assistantTarget
    ? String(options.assistantTarget).replace(/\/+$/, '')
    : '';
  const assistantToken = options.assistantToken ?? '';
  const log = options.log ?? logDefault;

  /** @type {Map<string, any>} */
  const sessions = new Map();
  let adminCache = null;
  let usersCache = null;
  let usersCacheAt = 0;

  async function loginFilebrowser(username, password) {
    const response = await fetch(`${filebrowserUrl}${basePath}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    const text = await response.text();
    if (!response.ok) {
      const error = new Error(text.trim() || `File Browser login failed (${response.status})`);
      error.statusCode = response.status === 403 ? 401 : response.status;
      throw error;
    }
    return text.trim();
  }

  async function getAdminToken() {
    if (adminCache && adminCache.expiresAt > Date.now() + 30_000) {
      return adminCache.token;
    }
    if (!adminPassword) return null;
    const token = await loginFilebrowser(adminUser, adminPassword);
    const claims = decodeJwt(token);
    adminCache = {
      token,
      expiresAt: expiryMs(claims, Date.now() + 10 * 60 * 1000),
    };
    return token;
  }

  async function getUsers() {
    if (usersCache && Date.now() - usersCacheAt < 5000) return usersCache;
    const token = await getAdminToken();
    if (!token) throw new Error('No File Browser admin credentials are configured');
    const response = await fetch(`${filebrowserUrl}${basePath}/api/users`, {
      headers: { 'X-Auth': token },
    });
    if (!response.ok) {
      throw new Error(`File Browser users request failed (${response.status})`);
    }
    const users = await response.json();
    usersCache = Array.isArray(users) ? users : [];
    usersCacheAt = Date.now();
    return usersCache;
  }

  async function scopeForUser(username) {
    try {
      const users = await getUsers();
      const match = users.find((user) => user?.username === username);
      if (match) return relativeScope(match.scope);
    } catch (error) {
      log('warn', `scope lookup failed for ${username}: ${error.message}`);
    }
    return username === adminUser
      ? ''
      : `users/${sanitiseUserName(username)}`;
  }

  async function createSession(username, password) {
    const jwt = await loginFilebrowser(username, password);
    const claims = decodeJwt(jwt);
    const user = claims?.user;
    if (!isRecord(user) || typeof user.username !== 'string') {
      throw new Error('File Browser token does not contain a user');
    }
    const scope = await scopeForUser(user.username);
    const hostRoot = resolve(root, scope);
    if (!isInside(root, hostRoot)) {
      throw new Error('File Browser scope escapes the configured root');
    }
    await mkdir(join(hostRoot, 'uploads'), { recursive: true });
    const id = randomBytes(32).toString('hex');
    const expiresAt = expiryMs(claims, Date.now() + SESSION_MAX_AGE_MS);
    const session = {
      id,
      jwt,
      expiresAt,
      user: {
        id: typeof user.id === 'number' ? user.id : null,
        username: user.username,
        admin: user.perm?.admin === true,
        permissions: isRecord(user.perm) ? user.perm : {},
      },
      scope,
      hostRoot,
    };
    sessions.set(id, session);
    return session;
  }

  function getSession(req) {
    const token = parseCookies(req)[FILEBROWSER_COOKIE];
    if (!token) return null;
    const session = sessions.get(token);
    if (!session) return null;
    if (session.expiresAt <= Date.now()) {
      sessions.delete(token);
      return null;
    }
    return session;
  }

  function publicSession(session) {
    return {
      authenticated: true,
      user: {
        ...session.user,
        scope: session.scope,
      },
      service: {
        basePath,
        filesUrl: `${basePath}/files/`,
        usersUrl: `${basePath}/settings/users`,
      },
      assistantSameOrigin: Boolean(assistantTarget),
    };
  }

  function requireSession(req, res) {
    const session = getSession(req);
    if (!session) {
      sendError(res, 401, 'Please sign in first.', 'unauthenticated');
      return null;
    }
    return session;
  }

  async function filebrowserFetch(session, path, init = {}) {
    const headers = { ...(init.headers ?? {}), 'X-Auth': session.jwt };
    const response = await fetch(`${filebrowserUrl}${basePath}${path}`, {
      ...init,
      headers,
    });
    return response;
  }

  function resourceUrl(relativePath, suffix = '') {
    const encoded = encodePath(relativePath);
    return `/api/resources/${encoded}${suffix}`;
  }

  async function listResources(session, relativePath) {
    const response = await filebrowserFetch(
      session,
      resourceUrl(relativePath),
    );
    if (!response.ok) {
      const text = await response.text();
      throw Object.assign(
        new Error(text.trim() || `File Browser listing failed (${response.status})`),
        { statusCode: response.status },
      );
    }
    return response.json();
  }

  async function handleLogin(req, res) {
    if (req.method !== 'POST') {
      sendError(res, 405, 'Method not allowed');
      return;
    }
    try {
      const body = await readJsonBody(req);
      const username = typeof body.username === 'string' ? body.username.trim() : '';
      const password = typeof body.password === 'string' ? body.password : '';
      if (!username || !password) {
        sendError(res, 400, 'Username and password are required.', 'missing-credentials');
        return;
      }
      const session = await createSession(username, password);
      const maxAge = Math.max(0, Math.floor((session.expiresAt - Date.now()) / 1000));
      setSessionCookie(res, session.id, maxAge);
      log('info', `signed in ${session.user.username} (${session.user.admin ? 'admin' : 'user'}, scope ${session.scope || '.'})`);
      sendJson(res, 200, { ok: true, ...publicSession(session) });
    } catch (error) {
      sendError(res, error.statusCode ?? 500, error.message, 'login-failed');
    }
  }

  function handleMe(req, res) {
    const session = getSession(req);
    if (!session) {
      sendJson(res, 200, {
        ok: true,
        enabled: true,
        authenticated: false,
        user: null,
        service: {
          basePath,
          filesUrl: `${basePath}/files/`,
          usersUrl: `${basePath}/settings/users`,
        },
      });
      return;
    }
    sendJson(res, 200, { ok: true, enabled: true, ...publicSession(session) });
  }

  function handleLogout(req, res) {
    const token = parseCookies(req)[FILEBROWSER_COOKIE];
    if (token) sessions.delete(token);
    clearSessionCookie(res);
    sendJson(res, 200, { ok: true });
  }

  function handleUi(req, res, url) {
    const session = requireSession(req, res);
    if (!session) return;
    const target = url.searchParams.get('target') === 'users' ? 'users' : 'files';
    if (target === 'users' && !session.user.admin) {
      sendError(res, 403, 'Administrator access is required.', 'forbidden');
      return;
    }
    const destination =
      target === 'users'
        ? `${basePath}/settings/users`
        : `${basePath}/files/`;
    const tokenJson = JSON.stringify(session.jwt).replace(/</g, '\\u003c');
    const destinationJson = JSON.stringify(destination);
    const html = `<!doctype html>
<html><head><meta charset="utf-8"><title>File Browser</title></head>
<body><p>Opening File Browser…</p>
<script>
try {
  localStorage.setItem('jwt', ${tokenJson});
  document.cookie = 'auth=' + encodeURIComponent(${tokenJson}) + '; Path=/; SameSite=Strict';
} finally {
  location.replace(${destinationJson});
}
</script></body></html>`;
    res.statusCode = 200;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.end(html);
  }

  function handleConfig(req, res) {
    const session = getSession(req);
    sendJson(res, 200, {
      ok: true,
      enabled: true,
      authenticated: Boolean(session),
      user: session ? publicSession(session).user : null,
      service: {
        basePath,
        filesUrl: `${basePath}/files/`,
        usersUrl: `${basePath}/settings/users`,
      },
      assistantSameOrigin: Boolean(assistantTarget),
    });
  }

  async function handleFs(req, res, url, action) {
    const session = requireSession(req, res);
    if (!session) return;
    try {
      if (action === 'list') {
        const pathValue = normaliseRelativePath(url.searchParams.get('path'));
        const listing = await listResources(session, pathValue);
        const items = Array.isArray(listing.items) ? listing.items : [];
        sendJson(res, 200, {
          ok: true,
          path: pathValue,
          entries: items.map((item) => ({
            name: typeof item.name === 'string' ? item.name : '',
            path: normaliseRelativePath(String(item.path ?? '')),
            type: item.isDir ? 'directory' : 'file',
            kind: typeof item.type === 'string' ? item.type : item.isDir ? 'directory' : 'file',
            size: typeof item.size === 'number' ? item.size : 0,
            modifiedMs:
              typeof item.modified === 'string' && !Number.isNaN(Date.parse(item.modified))
                ? Date.parse(item.modified)
                : null,
            extension: typeof item.extension === 'string' ? item.extension : '',
          })),
          truncated: false,
        });
        return;
      }

      if (action === 'file') {
        const pathValue = normaliseRelativePath(url.searchParams.get('path'));
        if (!pathValue) {
          sendError(res, 400, 'A file path is required.');
          return;
        }
        const upstream = await filebrowserFetch(
          session,
          `/api/raw/${encodePath(pathValue)}`,
        );
        if (!upstream.ok) {
          sendError(res, upstream.status, `File download failed (${upstream.status})`);
          return;
        }
        res.statusCode = 200;
        res.setHeader(
          'Content-Type',
          upstream.headers.get('content-type') || 'application/octet-stream',
        );
        const length = upstream.headers.get('content-length');
        if (length) res.setHeader('Content-Length', length);
        res.setHeader('Cache-Control', 'no-store');
        if (upstream.body) {
          for await (const chunk of upstream.body) res.write(chunk);
        }
        res.end();
        return;
      }

      if (action === 'upload') {
        if (req.method !== 'POST') {
          sendError(res, 405, 'Method not allowed');
          return;
        }
        if (session.user.permissions.create !== true) {
          sendError(res, 403, 'The File Browser account does not have create permission.', 'forbidden');
          return;
        }
        const directory = normaliseRelativePath(url.searchParams.get('path'));
        const rawName = url.searchParams.get('name') ?? '';
        const name = normaliseRelativePath(basename(rawName));
        if (!name) {
          sendError(res, 400, 'A file name is required.');
          return;
        }
        const hostDir = resolve(session.hostRoot, directory);
        if (!isInside(session.hostRoot, hostDir)) {
          sendError(res, 400, 'Path escapes the user workspace.');
          return;
        }
        const body = await readBody(req, MAX_UPLOAD_BYTES);
        let storedName = name;
        try {
          const existing = await listResources(session, directory);
          const used = new Set(
            (Array.isArray(existing.items) ? existing.items : [])
              .map((item) => item?.name)
              .filter((value) => typeof value === 'string'),
          );
          if (used.has(storedName)) {
            const parsed = pathName.parse(storedName);
            let counter = 1;
            do {
              storedName = `${parsed.name}-${counter}${parsed.ext}`;
              counter += 1;
            } while (used.has(storedName));
          }
        } catch {
          // A missing directory is created by the upload below; a listing
          // failure should not prevent the attempt.
        }
        const target = directory ? `${directory}/${storedName}` : storedName;
        const response = await filebrowserFetch(
          session,
          resourceUrl(target, '?override=true'),
          {
            method: 'POST',
            headers: {
              'Content-Type':
                req.headers['content-type'] || 'application/octet-stream',
            },
            body,
          },
        );
        if (!response.ok) {
          const text = await response.text();
          sendError(res, response.status, text.trim() || 'Upload failed');
          return;
        }
        sendJson(res, 200, {
          ok: true,
          name: storedName,
          path: target,
          size: body.length,
        });
        return;
      }

      if (action === 'delete') {
        if (req.method !== 'DELETE') {
          sendError(res, 405, 'Method not allowed');
          return;
        }
        if (session.user.permissions.delete !== true) {
          sendError(res, 403, 'The File Browser account does not have delete permission.', 'forbidden');
          return;
        }
        const pathValue = normaliseRelativePath(url.searchParams.get('path'));
        if (!pathValue) {
          sendError(res, 400, 'A path is required.');
          return;
        }
        const response = await filebrowserFetch(session, resourceUrl(pathValue), {
          method: 'DELETE',
        });
        if (!response.ok) {
          sendError(res, response.status, `Delete failed (${response.status})`);
          return;
        }
        sendJson(res, 200, { ok: true });
        return;
      }

      if (action === 'mkdir') {
        if (req.method !== 'POST') {
          sendError(res, 405, 'Method not allowed');
          return;
        }
        if (session.user.permissions.create !== true) {
          sendError(res, 403, 'The File Browser account does not have create permission.', 'forbidden');
          return;
        }
        const pathValue = normaliseRelativePath(url.searchParams.get('path'));
        if (!pathValue) {
          sendError(res, 400, 'A path is required.');
          return;
        }
        const hostDir = resolve(session.hostRoot, pathValue);
        if (!isInside(session.hostRoot, hostDir)) {
          sendError(res, 400, 'Path escapes the user workspace.');
          return;
        }
        await mkdir(hostDir, { recursive: true });
        sendJson(res, 200, { ok: true, path: pathValue });
        return;
      }

      if (action === 'rename') {
        if (req.method !== 'POST' && req.method !== 'PATCH') {
          sendError(res, 405, 'Method not allowed');
          return;
        }
        if (session.user.permissions.rename !== true) {
          sendError(res, 403, 'The File Browser account does not have rename permission.', 'forbidden');
          return;
        }
        const pathValue = normaliseRelativePath(url.searchParams.get('path'));
        const newName = String(url.searchParams.get('name') ?? '').trim();
        if (!pathValue) {
          sendError(res, 400, 'A file path is required.');
          return;
        }
        if (
          !newName ||
          newName === '.' ||
          newName === '..' ||
          newName.length > 255 ||
          /[\\/:*?"<>|\u0000-\u001f\u007f]/.test(newName)
        ) {
          sendError(res, 400, 'The new name must be a single valid file name.');
          return;
        }
        const slash = pathValue.lastIndexOf('/');
        const directory = slash < 0 ? '' : pathValue.slice(0, slash);
        const targetPath = directory ? `${directory}/${newName}` : newName;
        const destination = `/${targetPath}`;
        const response = await filebrowserFetch(
          session,
          `${resourceUrl(pathValue)}?action=rename&destination=${encodeURIComponent(destination)}`,
          { method: 'PATCH' },
        );
        if (!response.ok) {
          const text = await response.text();
          sendError(
            res,
            response.status === 409 ? 409 : response.status,
            text.trim() || `Rename failed (${response.status})`,
          );
          return;
        }
        sendJson(res, 200, { ok: true, name: newName, path: targetPath });
        return;
      }

      if (action === 'directories') {
        const start = normaliseRelativePath(url.searchParams.get('path'));
        const directories = [];
        const queue = [{ path: start, depth: 0 }];
        while (queue.length > 0 && directories.length < MAX_DIRECTORY_NODES) {
          const current = queue.shift();
          const listing = await listResources(session, current.path);
          for (const item of Array.isArray(listing.items) ? listing.items : []) {
            if (!item?.isDir || directories.length >= MAX_DIRECTORY_NODES) continue;
            const pathValue = normaliseRelativePath(String(item.path ?? ''));
            directories.push({ path: pathValue, name: item.name ?? pathValue, depth: current.depth + 1 });
            if (current.depth < 8) {
              queue.push({ path: pathValue, depth: current.depth + 1 });
            }
          }
        }
        sendJson(res, 200, {
          ok: true,
          directories,
          truncated: directories.length >= MAX_DIRECTORY_NODES,
        });
        return;
      }

      sendError(res, 404, 'Unknown file operation');
    } catch (error) {
      sendError(res, error.statusCode ?? 500, error.message);
    }
  }

  function proxyRequest(req, res, target, extraHeaders = {}, stripCookie = false) {
    let targetUrl;
    try {
      targetUrl = new URL(req.url ?? '/', target);
    } catch {
      sendError(res, 502, 'Invalid proxy target');
      return;
    }
    const headers = { ...req.headers, host: targetUrl.host };
    if (stripCookie) delete headers.cookie;
    delete headers['x-mcl-internal-token'];
    delete headers['x-mcl-fb-user'];
    delete headers['x-mcl-fb-root'];
    Object.assign(headers, extraHeaders);
    const transport = targetUrl.protocol === 'https:' ? httpsRequest : httpRequest;
    const upstream = transport(
      targetUrl,
      { method: req.method, headers },
      (upstreamRes) => {
        res.statusCode = upstreamRes.statusCode ?? 502;
        for (const [key, value] of Object.entries(upstreamRes.headers)) {
          if (value !== undefined) res.setHeader(key, value);
        }
        upstreamRes.pipe(res);
      },
    );
    upstream.on('error', (error) => {
      if (!res.headersSent) sendError(res, 502, `Proxy request failed: ${error.message}`);
      else res.destroy(error);
    });
    req.pipe(upstream);
  }

  async function middleware(req, res, next) {
    let url;
    try {
      url = new URL(req.url ?? '/', 'http://localhost');
    } catch {
      next();
      return;
    }

    if (url.pathname === '/api/filebrowser/login') {
      await handleLogin(req, res);
      return;
    }
    if (url.pathname === '/api/filebrowser/logout') {
      handleLogout(req, res);
      return;
    }
    if (url.pathname === '/api/filebrowser/me') {
      handleMe(req, res);
      return;
    }
    if (url.pathname === '/api/filebrowser/config') {
      handleConfig(req, res);
      return;
    }
    if (url.pathname === '/api/filebrowser/ui') {
      handleUi(req, res, url);
      return;
    }
    if (url.pathname.startsWith('/api/filebrowser/fs')) {
      const action = url.pathname.slice('/api/filebrowser/fs'.length).replace(/^\/+/, '') || 'list';
      await handleFs(req, res, url, action);
      return;
    }

    if (url.pathname === '/fb' || url.pathname === '/fb/') {
      res.statusCode = 302;
      res.setHeader('Location', `${basePath}/files/`);
      res.end();
      return;
    }
    if (url.pathname.startsWith(`${basePath}/`)) {
      proxyRequest(req, res, filebrowserUrl);
      return;
    }

    if (assistantTarget && url.pathname.startsWith('/api/assistant/')) {
      const session = requireSession(req, res);
      if (!session) return;
      if (
        (url.pathname === '/api/assistant/chat' ||
          url.pathname.startsWith('/api/assistant/questions') ||
          url.pathname.startsWith('/api/assistant/permissions')) &&
        session.user.permissions.download !== true
      ) {
        sendError(
          res,
          403,
          'The File Browser account does not have download permission for assistant file access.',
          'forbidden',
        );
        return;
      }
      proxyRequest(
        req,
        res,
        assistantTarget,
        {
          'x-mcl-internal-token': internalToken,
          'x-mcl-fb-user': session.user.username,
          'x-mcl-fb-root': session.scope,
          'x-mcl-fb-perm-create': session.user.permissions.create === true ? '1' : '0',
          'x-mcl-fb-perm-delete': session.user.permissions.delete === true ? '1' : '0',
          'x-mcl-fb-perm-rename': session.user.permissions.rename === true ? '1' : '0',
          'x-mcl-fb-perm-download':
            session.user.permissions.download === true ? '1' : '0',
          ...(assistantToken
            ? { authorization: `Bearer ${assistantToken}` }
            : {}),
        },
        true,
      );
      return;
    }

    next();
  }

  return {
    middleware,
    /** Test/debug helper. */
    getSession(req) {
      return getSession(req);
    },
    close() {
      sessions.clear();
    },
  };
}
