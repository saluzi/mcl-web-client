/**
 * Geometry-tree workspace save/load smoke test for the default (assistant
 * bridge) workspace mode, as opposed to the File Browser mode covered by
 * `test:filebrowser`.
 */
import { spawn } from 'node:child_process';
import { rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const BRIDGE_PORT = 8037;
const VITE_PORT = 5209;
const WORKSPACE = 'workspace-save-smoke';
const WORKSPACE_DIR = join(root, 'workspaces', WORKSPACE);
const BRIDGE_URL = `http://127.0.0.1:${BRIDGE_PORT}`;

const errors = [];
const children = [];
let bridge = null;
let server = null;
let browser = null;

async function waitFor(url, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // Still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function cleanup() {
  await browser?.close().catch(() => {});
  await server?.close().catch(() => {});
  if (bridge && !bridge.killed) bridge.kill();
  for (const child of children) if (!child.killed) child.kill();
  await rm(WORKSPACE_DIR, { recursive: true, force: true });
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

try {
  await rm(WORKSPACE_DIR, { recursive: true, force: true });
  bridge = spawn(
    process.execPath,
    [
      'server/assistant_bridge.mjs',
      '--mock',
      '--port',
      String(BRIDGE_PORT),
      '--workspace',
      WORKSPACE,
    ],
    { cwd: root, stdio: 'ignore', windowsHide: true },
  );
  children.push(bridge);
  await waitFor(`${BRIDGE_URL}/health`);

  process.env.VITE_ASSISTANT_URL = BRIDGE_URL;
  server = await createServer({
    server: { host: '127.0.0.1', port: VITE_PORT, strictPort: true },
    logLevel: 'error',
  });
  await server.listen();
  const url = `http://127.0.0.1:${VITE_PORT}/`;

  browser = await chromium.launch({
    executablePath: EDGE,
    headless: true,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`[console] ${message.text()}`);
  });
  page.on('pageerror', (error) => errors.push(`[pageerror] ${error.message}`));
  page.on('requestfailed', (request) => {
    if (request.url().includes('favicon')) return;
    errors.push(`[requestfailed] ${request.url()} :: ${request.failure()?.errorText}`);
  });
  await page.route('**/api/v1/pm/definitions', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ all_creator_define: [] }),
    }),
  );
  const pmCors = {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'POST, OPTIONS',
    'access-control-allow-headers': 'content-type',
  };
  await page.route('**/api/v1/pm/skills', async (route) => {
    if (route.request().method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: pmCors });
      return;
    }
    await route.fulfill({
      status: 200,
      headers: { ...pmCors, 'content-type': 'application/json' },
      body: '[]',
    });
  });

  const step = async (name, fn) => {
    const started = Date.now();
    try {
      await fn();
      console.log(`PASS ${name} (${Date.now() - started} ms)`);
    } catch (error) {
      console.log(`FAIL ${name}: ${error.message}`);
      errors.push(`[step:${name}] ${error.message}`);
    }
  };

  const treeList = () =>
    page.evaluate(() => {
      const model = window.mcl_web.getTreeModel();
      const out = [];
      const visit = (list, depth = 0) => {
        for (const node of list) {
          out.push({
            id: node.id,
            depth,
            name: node.name,
            type: node.type,
            bodies: node.bodyIds?.length ?? 0,
          });
          if (node.type === 'folder') visit(model.children(node.id), depth + 1);
        }
      };
      visit(model.roots());
      return out;
    });

  const createGeometry = async (name, primitive) => {
    await page.click('#btn-new-node');
    await page.fill('#script-name', name);
    await page.fill(
      '#script-source',
      `return [{ name: '${primitive}', shape: mcl.box(10, 10, 10) }];`,
    );
    await page.click('#script-confirm');
    await page.waitForFunction(
      (nodeName) =>
        !document.querySelector('#script-modal')?.classList.contains('is-open') &&
        (() => {
          const model = window.mcl_web.getTreeModel();
          const visit = (list) => {
            for (const node of list) {
              if (node.name === nodeName && node.bodyIds.length > 0) return true;
              if (node.type === 'folder' && visit(model.children(node.id))) return true;
            }
            return false;
          };
          return visit(model.roots());
        })(),
      name,
      { timeout: 30000 },
    );
    await wait(150);
  };

  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(
    () =>
      !document.querySelector('#loading') ||
      document.querySelector('#loading').classList.contains('is-hidden'),
    null,
    { timeout: 120000 },
  );
  await wait(300);

  await step('tree actions are icon-only and include workspace loading', async () => {
    const buttons = await page.evaluate(() =>
      [...document.querySelectorAll('.tree-actions button')].map((button) => ({
        id: button.id,
        text: button.innerText.trim(),
        tip: button.dataset.tip,
      })),
    );
    console.log('  actions:', buttons);
    if (
      buttons.map((button) => button.id).join() !==
      'btn-new-folder,btn-new-node,btn-new-pm,btn-add-pm,btn-new-sketch,btn-load-workspace'
    ) {
      throw new Error('geometry tree action buttons are not in the expected order');
    }
    if (buttons.some((button) => button.text !== '' || !button.tip)) {
      throw new Error('tree actions still show labels or lost their tooltips');
    }
  });

  await step('a folder and files save to the default workspace', async () => {
    await page.click('#btn-new-folder');
    await page.fill('#name-dialog-input', 'SaveRoot');
    await page.click('#name-dialog-confirm');
    await wait(150);
    await createGeometry('NodeA', 'BodyA');
    await createGeometry('NodeB', 'BodyB');

    const folder = (await treeList()).find(
      (node) => node.type === 'folder' && node.name === 'SaveRoot',
    );
    if (!folder) throw new Error('SaveRoot folder is missing');
    await page.locator(`.tree-row[data-node-id="${folder.id}"]`).click({ button: 'right' });
    await page.click('[data-context-item="save-to-workspace"]');
    await page.waitForFunction(
      () =>
        document.querySelector('#workspace-dialog-modal')?.classList.contains('is-open') &&
        document.querySelector('#workspace-dialog-confirm')?.disabled === false,
      null,
      { timeout: 10000 },
    );
    const label = await page.locator('#workspace-dialog-path').textContent();
    if (!label?.trim()) {
      throw new Error('save dialog does not show a workspace root label');
    }
    await page.click('#workspace-dialog-confirm');
    await page.waitForFunction(
      () => !document.querySelector('#workspace-dialog-modal')?.classList.contains('is-open'),
      null,
      { timeout: 30000 },
    );

    const listing = await (
      await fetch(`${BRIDGE_URL}/api/assistant/workspace?path=SaveRoot`)
    ).json();
    const names = (listing.entries ?? []).map((entry) => entry.name);
    if (
      !names.includes('folder.json') ||
      !names.includes('NodeA.json') ||
      !names.includes('NodeB.json')
    ) {
      throw new Error(`saved folder is incomplete: ${names.join(', ')}`);
    }
    const manifest = await (
      await fetch(`${BRIDGE_URL}/api/assistant/workspace/file?path=SaveRoot/folder.json`)
    ).json();
    if (
      manifest.format !== 'mcl-web-geometry-tree' ||
      manifest.kind !== 'folder' ||
      manifest.children?.length !== 2
    ) {
      throw new Error('folder manifest is malformed');
    }

    const nodeB = (await treeList()).find(
      (node) => node.name === 'NodeB' && node.type === 'geometry',
    );
    if (!nodeB) throw new Error('NodeB is missing');
    await page.locator(`.tree-row[data-node-id="${nodeB.id}"]`).click({ button: 'right' });
    await page.click('[data-context-item="save-to-workspace"]');
    await page.waitForFunction(
      () =>
        document.querySelector('#workspace-dialog-modal')?.classList.contains('is-open') &&
        document.querySelector('#workspace-dialog-confirm')?.disabled === false,
      null,
      { timeout: 10000 },
    );
    await page.click('#workspace-dialog-confirm');
    await page.waitForFunction(
      () => !document.querySelector('#workspace-dialog-modal')?.classList.contains('is-open'),
      null,
      { timeout: 30000 },
    );
    const rootListing = await (
      await fetch(`${BRIDGE_URL}/api/assistant/workspace?path=`)
    ).json();
    if (!(rootListing.entries ?? []).some((entry) => entry.name === 'NodeB.json')) {
      throw new Error('single-node save did not create NodeB.json');
    }
  });

  await step('load mounts into the selected folder and rebuilds bodies', async () => {
    await page.keyboard.press('Escape');
    await page.click('#btn-new-folder');
    await page.fill('#name-dialog-input', 'MountHere');
    await page.click('#name-dialog-confirm');
    await wait(200);
    const mount = (await treeList()).find(
      (node) => node.type === 'folder' && node.name === 'MountHere',
    );
    if (!mount) throw new Error('MountHere folder is missing');
    await page.locator(`.tree-row[data-node-id="${mount.id}"]`).click();
    await page.click('#btn-load-workspace');
    await page.waitForFunction(
      () => document.querySelector('#workspace-dialog-modal')?.classList.contains('is-open'),
      null,
      { timeout: 10000 },
    );
    await page.waitForFunction(
      () =>
        Boolean(
          document.querySelector(
            '#workspace-dialog-list [data-workspace-path="NodeB.json"]',
          ),
        ),
      null,
      { timeout: 15000 },
    );
    await page.click('#workspace-dialog-list [data-workspace-path="NodeB.json"]');
    await page.click('#workspace-dialog-confirm');
    await page.waitForFunction(
      () => !document.querySelector('#workspace-dialog-modal')?.classList.contains('is-open'),
      null,
      { timeout: 30000 },
    );
    await page.waitForFunction(
      (mountId) => {
        const model = window.mcl_web.getTreeModel();
        return model
          .children(mountId)
          .some((node) => node.name === 'NodeB' && node.bodyIds.length > 0);
      },
      mount.id,
      { timeout: 30000 },
    );
    const nested = await treeList();
    const mounted = nested.find((node) => node.name === 'NodeB' && node.depth === 1);
    if (!mounted) {
      throw new Error(`loaded node did not mount inside the selected folder: ${JSON.stringify(nested)}`);
    }

    await page.keyboard.press('Escape');
    await page.click('#btn-load-workspace');
    await page.waitForFunction(
      () => document.querySelector('#workspace-dialog-modal')?.classList.contains('is-open'),
      null,
      { timeout: 10000 },
    );
    await page.waitForFunction(
      () =>
        Boolean(
          document.querySelector(
            '#workspace-dialog-list [data-workspace-path="SaveRoot"]',
          ),
        ),
      null,
      { timeout: 15000 },
    );
    await page.click('#workspace-dialog-list [data-workspace-path="SaveRoot"]');
    await page.click('#workspace-dialog-confirm');
    await page.waitForFunction(
      () => !document.querySelector('#workspace-dialog-modal')?.classList.contains('is-open'),
      null,
      { timeout: 30000 },
    );
    await page.waitForFunction(
      () => {
        const model = window.mcl_web.getTreeModel();
        const folders = model
          .roots()
          .filter((node) => node.type === 'folder' && node.name === 'SaveRoot');
        if (folders.length < 2) return false;
        const folder = folders.at(-1);
        return model
          .children(folder.id)
          .some((node) => node.name === 'NodeA' && node.bodyIds.length > 0);
      },
      null,
      { timeout: 30000 },
    );
  });
} finally {
  console.log('\n=== CONSOLE / PAGE ERRORS ===');
  if (errors.length === 0) console.log('none');
  else for (const error of errors) console.log(error);
  await cleanup();
}

process.exit(errors.length ? 1 : 0);