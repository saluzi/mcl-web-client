#!/usr/bin/env node
/**
 * Start three demo PM services and Vite for the multi-service UI.
 *
 *   npm run services:pm-demo
 *
 * The three Python services run on 8041/8042/8043 with the `demo-a` /
 * `demo-b` / `demo-c` catalogues. Vite receives `VITE_PM_API_URLS`, so a fresh
 * browser profile starts with all three services registered. Existing browser
 * storage wins; remove `mcl_web_pm_services` to re-seed the demo list.
 */
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const args = process.argv.slice(2);

function value(name, fallback) {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
}

const host = value('--host', '127.0.0.1');
const vitePort = value('--port', '5173');
const firstPort = Number(value('--pm-port', '8041'));
const profiles = ['demo-a', 'demo-b', 'demo-c'];
const pmUrls = profiles.map(
  (_profile, index) => `http://${host}:${firstPort + index}`,
);

const children = [];
const env = {
  ...process.env,
  VITE_PM_API_URLS: pmUrls.join(','),
};

function run(command, commandArgs, extraEnv = {}) {
  const child = spawn(command, commandArgs, {
    cwd: root,
    env: { ...env, ...extraEnv },
    stdio: 'inherit',
    windowsHide: true,
  });
  children.push(child);
  child.on('exit', (code) => {
    if (code !== 0) console.error(`[pm-demo] ${command} exited with code ${code}`);
  });
  return child;
}

profiles.forEach((profile, index) => {
  const port = firstPort + index;
  console.log(`[pm-demo] ${profile} on ${pmUrls[index]}`);
  run('python', [
    'server/pm_server.py',
    '--host',
    host,
    '--port',
    String(port),
    '--profile',
    profile,
  ]);
});

console.log(`[pm-demo] Vite on http://localhost:${vitePort}`);
console.log(`[pm-demo] services: ${pmUrls.join(' , ')}`);
run(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), '--port', vitePort]);

function shutdown() {
  for (const child of children) {
    if (!child.killed) child.kill();
  }
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);