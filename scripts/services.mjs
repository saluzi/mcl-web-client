#!/usr/bin/env node
/**
 * Development launcher for the optional backend services.
 *
 * `npm run dev` only starts Vite. This script starts the pieces that need
 * Python/side processes, and lets a deployment choose whether the assistant is
 * part of the stack:
 *
 *   node scripts/services.mjs                 # PM service + assistant bridge + Vite
 *   node scripts/services.mjs --mock          # ... with the deterministic mock agent
 *   node scripts/services.mjs --no-assistant  # PM service + Vite only
 *   node scripts/services.mjs --no-pm         # assistant bridge + Vite only
 *   node scripts/services.mjs --filebrowser   # File Browser login/data mode
 *
 * `--workspace <name>` selects the assistant working directory below
 * `./workspaces` (default `default`); nested names such as `team/demo` are
 * allowed, but a path outside `./workspaces` is rejected by the bridge.
 *
 * `--backend dsh|claude` (or MCL_ASSISTANT_BACKEND) selects the default
 * assistant backend; `--claude-command` / `--claude-permission-mode` are
 * forwarded to the bridge for the Claude Code backend.
 *
 * `--no-assistant` also sets `VITE_ASSISTANT_DISABLED=1` for Vite, so the
 * frontend does not register the chat tab or download its chunk.
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { startFilebrowserService } from '../server/filebrowser-broker.mjs';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const argv = process.argv.slice(2);

function flag(name) {
  return argv.includes(name);
}

function value(name, fallback) {
  const index = argv.indexOf(name);
  return index >= 0 && argv[index + 1] ? argv[index + 1] : fallback;
}

const mock = flag('--mock');
const noAssistant = flag('--no-assistant');
const noPm = flag('--no-pm');
const pmPort = value('--pm-port', '8021');
const assistantPort = value('--assistant-port', '8030');
const assistantBackend = value(
  '--backend',
  process.env.MCL_ASSISTANT_BACKEND || '',
);
const claudeCommand = value('--claude-command', '');
const claudePermissionMode = value('--claude-permission-mode', '');
const claudeAllowedTools = value('--claude-allowed-tools', '');
const claudeDisallowedTools = value('--claude-disallowed-tools', '');
const claudePermissionPrompts = value('--claude-permission-prompts', '');
const claudeArgs = value('--claude-args', '');
const permissionTimeoutMs = value('--permission-timeout-ms', '');
const workspace = value('--workspace', '');
const vitePort = value('--port', '5173');
const bindHost = value(
  '--host',
  process.env.MCL_SERVICES_HOST || '127.0.0.1',
);
const publicHostValue = value(
  '--public-host',
  process.env.MCL_PUBLIC_HOST || '',
);
const filebrowserMode = flag('--filebrowser');
const filebrowserPort = value('--filebrowser-port', '8088');
const filebrowserRoot = value(
  '--filebrowser-root',
  join(root, 'filebrowser-data'),
);
const filebrowserDatabase = value(
  '--filebrowser-db',
  join(root, '.filebrowser', 'filebrowser.db'),
);
const filebrowserAdminUser = value(
  '--filebrowser-admin',
  process.env.MCL_FILEBROWSER_ADMIN_USER || 'admin',
);
const filebrowserAdminPassword = value(
  '--filebrowser-password',
  process.env.MCL_FILEBROWSER_ADMIN_PASSWORD || 'adminpassword123',
);

const loopbackHost =
  bindHost === '127.0.0.1' ||
  bindHost === 'localhost' ||
  bindHost === '::1' ||
  bindHost === '[::1]';

function firstLanAddress() {
  const candidates = [];
  for (const [name, entries] of Object.entries(os.networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family !== 'IPv4' || entry.internal) continue;
      candidates.push({ name, address: entry.address });
    }
  }
  // Prefer physical Wi-Fi/Ethernet adapters over Hyper-V, VMware, Docker and
  // VPN interfaces, which are often listed first and are not reachable from
  // another device.
  const virtual = /vmware|virtual|vethernet|hyper-?v|docker|wsl|tailscale|zerotier|loopback/i;
  const physical = /wi-?fi|wlan|wireless|ethernet|eth\d|en\d/i;
  return (
    candidates.find((entry) => physical.test(entry.name) && !virtual.test(entry.name))
      ?.address ??
    candidates.find((entry) => !virtual.test(entry.name))?.address ??
    candidates[0]?.address ??
    '127.0.0.1'
  );
}

// 0.0.0.0 is a bind address, not something a browser can navigate to. Use an
// explicit --public-host / MCL_PUBLIC_HOST for multi-NIC machines; otherwise
// pick the first non-loopback IPv4 address for the URLs printed and passed to
// Vite. Backend binding still uses bindHost.
const browserHost =
  publicHostValue ||
  (bindHost === '0.0.0.0' || bindHost === '::' ? firstLanAddress() : bindHost);
const urlHost =
  browserHost.includes(':') && !browserHost.startsWith('[')
    ? `[${browserHost}]`
    : browserHost;

if (!loopbackHost) {
  console.warn(
    `[services] WARNING: binding to ${bindHost} exposes the development stack to other machines. ` +
      'Use a trusted network, change the File Browser admin password, and do not expose it to the internet.',
  );
}

const env = { ...process.env };
const children = [];

function run(command, args, extraEnv = {}) {
  const child = spawn(command, args, {
    cwd: root,
    env: { ...env, ...extraEnv },
    stdio: 'inherit',
    windowsHide: true,
  });
  children.push(child);
  child.on('exit', (code) => {
    if (code !== 0) console.error(`[services] ${command} exited with code ${code}`);
  });
  return child;
}

if (filebrowserMode) {
  const binary = join(
    root,
    'filebrowser',
    process.platform === 'win32' ? 'filebrowser.exe' : 'filebrowser',
  );
  const database = filebrowserDatabase;
  const internalToken = randomBytes(24).toString('hex');
  const assistantToken = env.MCL_ASSISTANT_TOKEN || randomBytes(24).toString('hex');
  console.log(
    `[services] File Browser on http://127.0.0.1:${filebrowserPort} (root ${filebrowserRoot})`,
  );
  const filebrowser = await startFilebrowserService({
    binary,
    root: filebrowserRoot,
    database,
    host: '127.0.0.1',
    port: Number(filebrowserPort),
    adminUser: filebrowserAdminUser,
    adminPassword: filebrowserAdminPassword,
    cwd: root,
  });
  children.push(filebrowser.child);
  env.MCL_FILEBROWSER_URL = filebrowser.url;
  env.MCL_FILEBROWSER_ROOT = filebrowserRoot;
  env.MCL_FILEBROWSER_BASE_PATH = '/fb';
  env.MCL_FILEBROWSER_ADMIN_USER = filebrowserAdminUser;
  env.MCL_FILEBROWSER_ADMIN_PASSWORD = filebrowserAdminPassword;
  env.MCL_FILEBROWSER_INTERNAL_TOKEN = internalToken;
  env.VITE_FILEBROWSER_ENABLED = '1';
  if (!noAssistant) {
    env.MCL_ASSISTANT_FILEBROWSER_ROOT = filebrowserRoot;
    env.MCL_ASSISTANT_INTERNAL_TOKEN = internalToken;
    env.MCL_ASSISTANT_PROXY_TARGET = `http://127.0.0.1:${assistantPort}`;
    env.MCL_ASSISTANT_TOKEN = assistantToken;
    env.VITE_ASSISTANT_SAME_ORIGIN = '1';
  }
}

if (!noPm) {
  console.log(`[services] PM service on http://${urlHost}:${pmPort} (bind ${bindHost})`);
  run('python', ['server/pm_server.py', '--host', bindHost, '--port', pmPort]);
  env.VITE_PM_API_URL = `http://${urlHost}:${pmPort}`;
}

if (!noAssistant) {
  console.log(
    `[services] Assistant bridge on http://${urlHost}:${assistantPort}${mock ? ' (mock)' : ''} in workspaces/${workspace || 'default'}`,
  );
  const args = ['server/assistant_bridge.mjs', '--host', bindHost, '--port', assistantPort];
  if (mock) args.push('--mock');
  if (assistantBackend) args.push('--backend', assistantBackend);
  if (claudeCommand) args.push('--claude-command', claudeCommand);
  if (claudePermissionMode) {
    args.push('--claude-permission-mode', claudePermissionMode);
  }
  if (claudeAllowedTools) {
    args.push('--claude-allowed-tools', claudeAllowedTools);
  }
  if (claudeDisallowedTools) {
    args.push('--claude-disallowed-tools', claudeDisallowedTools);
  }
  if (claudePermissionPrompts) {
    args.push('--claude-permission-prompts', claudePermissionPrompts);
  }
  if (claudeArgs) args.push('--claude-args', claudeArgs);
  if (permissionTimeoutMs) {
    args.push('--permission-timeout-ms', permissionTimeoutMs);
  }
  if (workspace) args.push('--workspace', workspace);
  run(process.execPath, args);
  if (filebrowserMode) {
    env.VITE_ASSISTANT_SAME_ORIGIN = '1';
  } else {
    env.VITE_ASSISTANT_URL = `http://${urlHost}:${assistantPort}`;
  }
} else {
  env.VITE_ASSISTANT_DISABLED = '1';
}

console.log(
  `[services] Vite on http://${urlHost}:${vitePort} (bind ${bindHost})`,
);
run(
  process.execPath,
  [
    join(root, 'node_modules/vite/bin/vite.js'),
    '--port',
    vitePort,
    '--host',
    bindHost,
  ],
  env,
);

function shutdown() {
  for (const child of children) {
    if (!child.killed) child.kill();
  }
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);