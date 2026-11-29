/**
 * File Browser integration smoke test.
 *
 * Starts File Browser, a mock assistant bridge and Vite with the same-origin
 * broker, then checks the login gate, signed-in identity, native data/user
 * windows, workspace isolation, workspace uploads, the AI working-directory
 * selector and same-origin assistant streaming.
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';
import { strToU8, zipSync } from 'fflate';
import { startFilebrowserService } from '../server/filebrowser-broker.mjs';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const FB_PORT = 8093;
const BRIDGE_PORT = 8034;
const VITE_PORT = 5208;
const DATA_ROOT = join(root, '.tmp', 'filebrowser-smoke');
const DATABASE = join(root, '.tmp', 'filebrowser-smoke-db', 'filebrowser.db');
const ADMIN_USER = 'admin';
const ADMIN_PASSWORD = 'adminpassword123';
const ALICE_PASSWORD = 'alicepassword123';
const internalToken = randomBytes(24).toString('hex');
const bridgeToken = randomBytes(24).toString('hex');

// One skill published by the stubbed PM service. Every signed-in user (and
// their selected assistant workspace) must receive its own copy.
const SKILL_ARCHIVE = Buffer.from(
  zipSync({
    'fb-helper/version': strToU8('1.0\n'),
    'fb-helper/SKILL.md': strToU8('# File Browser skill\n'),
  }),
).toString('base64');

const children = [];
const errors = [];
let filebrowser = null;
let bridge = null;
let server = null;
let browser = null;

async function waitForHttp(url, timeoutMs = 30000) {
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

async function createAlice() {
  const base = `${filebrowser.url}/fb`;
  const login = await fetch(`${base}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: ADMIN_USER, password: ADMIN_PASSWORD }),
  });
  if (!login.ok) throw new Error(`Admin login failed: ${login.status}`);
  const adminToken = (await login.text()).trim();
  const settings = await (
    await fetch(`${base}/api/settings`, { headers: { 'X-Auth': adminToken } })
  ).json();
  if (settings.createUserDir !== true) {
    throw new Error('File Browser createUserDir was not enabled');
  }
  const created = await fetch(`${base}/api/users`, {
    method: 'POST',
    headers: {
      'X-Auth': adminToken,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      what: 'user',
      which: [],
      current_password: ADMIN_PASSWORD,
      data: {
        username: 'alice',
        password: ALICE_PASSWORD,
        locale: 'en',
        perm: {
          admin: false,
          execute: true,
          create: true,
          rename: true,
          modify: true,
          delete: true,
          share: true,
          download: true,
        },
      },
    }),
  });
  if (created.status !== 201) {
    throw new Error(`Could not create alice: ${created.status} ${await created.text()}`);
  }
  const users = await (
    await fetch(`${base}/api/users`, { headers: { 'X-Auth': adminToken } })
  ).json();
  const alice = users.find((user) => user?.username === 'alice');
  if (!alice || alice.scope !== '/users/alice') {
    throw new Error(`Alice did not get an isolated scope: ${JSON.stringify(alice)}`);
  }
  await mkdir(join(DATA_ROOT, 'users', 'alice'), { recursive: true });
  await writeFile(join(DATA_ROOT, 'users', 'alice', 'seed.txt'), 'alice seed');
}

async function removeTemporary(path) {
  // File Browser releases its SQLite handles a little after process exit on
  // Windows; retry briefly instead of failing an otherwise green run.
  let lastError = null;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      await rm(path, { recursive: true, force: true });
      return;
    } catch (error) {
      lastError = error;
      if (error?.code !== 'EBUSY' && error?.code !== 'EPERM') throw error;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
  throw lastError;
}

async function cleanup() {
  await browser?.close().catch(() => {});
  await server?.close().catch(() => {});
  if (bridge && !bridge.killed) bridge.kill();
  for (const child of children) if (!child.killed) child.kill();
  await filebrowser?.close().catch(() => {});
  await removeTemporary(DATA_ROOT);
  await removeTemporary(dirname(DATABASE));
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForFile(path, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      return await readFile(path, 'utf8');
    } catch {
      await wait(150);
    }
  }
  throw new Error(`Timed out waiting for ${path}`);
}

try {
  await rm(DATA_ROOT, { recursive: true, force: true });
  await rm(dirname(DATABASE), { recursive: true, force: true });
  filebrowser = await startFilebrowserService({
    binary: join(root, 'filebrowser', process.platform === 'win32' ? 'filebrowser.exe' : 'filebrowser'),
    root: DATA_ROOT,
    database: DATABASE,
    host: '127.0.0.1',
    port: FB_PORT,
    adminUser: ADMIN_USER,
    adminPassword: ADMIN_PASSWORD,
    cwd: root,
  });
  await createAlice();

  bridge = spawn(
    process.execPath,
    ['server/assistant_bridge.mjs', '--mock', '--port', String(BRIDGE_PORT)],
    {
      cwd: root,
      env: {
        ...process.env,
        MCL_ASSISTANT_FILEBROWSER_ROOT: DATA_ROOT,
        MCL_ASSISTANT_INTERNAL_TOKEN: internalToken,
        MCL_ASSISTANT_TOKEN: bridgeToken,
      },
      stdio: 'ignore',
      windowsHide: true,
    },
  );
  children.push(bridge);
  await waitForHttp(`http://127.0.0.1:${BRIDGE_PORT}/health`);

  process.env.MCL_FILEBROWSER_URL = filebrowser.url;
  process.env.MCL_FILEBROWSER_ROOT = DATA_ROOT;
  process.env.MCL_FILEBROWSER_BASE_PATH = '/fb';
  process.env.MCL_FILEBROWSER_ADMIN_USER = ADMIN_USER;
  process.env.MCL_FILEBROWSER_ADMIN_PASSWORD = ADMIN_PASSWORD;
  process.env.MCL_FILEBROWSER_INTERNAL_TOKEN = internalToken;
  process.env.MCL_ASSISTANT_PROXY_TARGET = `http://127.0.0.1:${BRIDGE_PORT}`;
  process.env.MCL_ASSISTANT_TOKEN = bridgeToken;
  process.env.VITE_FILEBROWSER_ENABLED = '1';
  process.env.VITE_ASSISTANT_SAME_ORIGIN = '1';
  if (!process.env.VITE_ASSISTANT_URL) {
    process.env.VITE_ASSISTANT_URL = '';
  }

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
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
    colorScheme: 'light',
  });
  const requests = [];
  page.on('request', (request) => {
    if (request.url().includes('/api/assistant/chat')) {
      requests.push({ url: request.url(), body: request.postData() });
    }
  });
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    // The intentional wrong-password check produces one 401 in the browser
    // console; it is the expected result of that assertion.
    if (/40[13] \((Unauthorized|Forbidden)\)/.test(message.text())) return;
    errors.push(`[console] ${message.text()}`);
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
      body: JSON.stringify([
        {
          name: 'fb-helper',
          version: '1.0',
          compression: 'zip',
          content: SKILL_ARCHIVE,
        },
      ]),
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

  const waitForApp = async () => {
    await page.waitForFunction(
      () =>
        !document.querySelector('#loading') ||
        document.querySelector('#loading').classList.contains('is-hidden'),
      null,
      { timeout: 120000 },
    );
    await page.waitForFunction(() => Boolean(window.mcl_web?.getTreeModel), null, {
      timeout: 20000,
    });
  };

  await page.goto(url, { waitUntil: 'domcontentloaded' });

  await step('the login gate appears before the CAD workspace', async () => {
    await page.waitForFunction(
      () => {
        const login = document.querySelector('#filebrowser-login');
        return login && !login.hidden;
      },
      null,
      { timeout: 20000 },
    );
    const state = await page.evaluate(() => ({
      loading: document.querySelector('#loading-status')?.textContent,
      userHidden: document.querySelector('#filebrowser-user')?.hidden,
      dataHidden: document.querySelector('#btn-data-manager')?.hidden,
      adminHidden: document.querySelector('#btn-user-manager')?.hidden,
    }));
    if (state.userHidden !== true || state.dataHidden !== true || state.adminHidden !== true) {
      throw new Error('File Browser controls are visible before login');
    }
    await page.fill('#filebrowser-username', ADMIN_USER);
    await page.fill('#filebrowser-password', 'not-the-password');
    await page.click('#btn-filebrowser-login');
    await page.waitForFunction(
      () => (document.querySelector('#filebrowser-login-error')?.textContent ?? '').trim().length > 0,
      null,
      { timeout: 10000 },
    );
    await page.fill('#filebrowser-password', ADMIN_PASSWORD);
    await page.click('#btn-filebrowser-login');
    await waitForApp();
    const signedIn = await page.evaluate(() => ({
      session: window.mcl_web.getFilebrowserSession(),
      user: document.querySelector('#filebrowser-user')?.innerText,
      dataHidden: document.querySelector('#btn-data-manager')?.hidden,
      adminHidden: document.querySelector('#btn-user-manager')?.hidden,
    }));
    console.log('  admin session:', signedIn.session?.user);
    if (!signedIn.session?.authenticated || !signedIn.session.user?.admin) {
      throw new Error('admin login did not establish an admin session');
    }
    if (!signedIn.user?.includes(ADMIN_USER) || signedIn.dataHidden || signedIn.adminHidden) {
      throw new Error('signed-in identity or admin controls were not shown');
    }
    await page.evaluate(() => {
      window.mcl_web.getDocks().activatePanel('workspace');
      window.mcl_web.getWorkspacePanel()?.refresh();
    });
    await page.waitForFunction(
      () => (window.mcl_web.getWorkspacePanel()?.getEntries('').length ?? 0) > 0,
      null,
      { timeout: 15000 },
    );
  });

  await step('native data and user management windows open with the session', async () => {
    const [data] = await Promise.all([
      page.waitForEvent('popup', { timeout: 10000 }),
      page.click('#btn-data-manager'),
    ]);
    await data.waitForLoadState('domcontentloaded');
    await data.waitForTimeout(600);
    if (!data.url().includes('/fb/files/')) {
      throw new Error(`data window opened ${data.url()}`);
    }
    if (!(await data.title()).includes('File Browser')) {
      throw new Error('data window did not load the native File Browser UI');
    }
    await data.close();

    const [users] = await Promise.all([
      page.waitForEvent('popup', { timeout: 10000 }),
      page.click('#btn-user-manager'),
    ]);
    await users.waitForLoadState('domcontentloaded');
    await users.waitForTimeout(600);
    if (!users.url().includes('/fb/settings/users')) {
      throw new Error(`user window opened ${users.url()}`);
    }
    if (!(await users.evaluate(() => document.body.innerText.length > 0))) {
      throw new Error('user management window is empty');
    }
    await users.close();
  });

  await step('a non-admin user is isolated and can use the workspace and assistant', async () => {
    await page.click('#btn-filebrowser-logout');
    await page.waitForFunction(
      () => {
        const login = document.querySelector('#filebrowser-login');
        return login && !login.hidden;
      },
      null,
      { timeout: 30000 },
    );
    await page.fill('#filebrowser-username', 'alice');
    await page.fill('#filebrowser-password', ALICE_PASSWORD);
    await page.click('#btn-filebrowser-login');
    await waitForApp();
    await page.waitForFunction(
      () => window.mcl_web.getFilebrowserSession()?.user?.username === 'alice',
      null,
      { timeout: 20000 },
    );
    const state = await page.evaluate(() => ({
      adminHidden: document.querySelector('#btn-user-manager')?.hidden,
      dataHidden: document.querySelector('#btn-data-manager')?.hidden,
      session: window.mcl_web.getFilebrowserSession(),
      root: window.mcl_web.getWorkspacePanel()?.getEntries('').map((entry) => entry.name),
    }));
    console.log('  alice:', state);
    if (!state.adminHidden || state.dataHidden) {
      throw new Error('non-admin controls are wrong');
    }
    if (state.session?.user?.scope !== 'users/alice') {
      throw new Error(`alice scope is ${state.session?.user?.scope}`);
    }
    const deployedVersion = await waitForFile(
      join(DATA_ROOT, 'users', 'alice', '.dsh', 'skills', 'fb-helper', 'version'),
    );
    if (deployedVersion.trim() !== '1.0') {
      throw new Error(`alice received skill version ${deployedVersion.trim()}`);
    }
    await page.evaluate(() => {
      window.mcl_web.getDocks().activatePanel('workspace');
      window.mcl_web.getWorkspacePanel()?.refresh();
    });
    await page.waitForFunction(
      () =>
        (window.mcl_web.getWorkspacePanel()?.getEntries('').some((entry) => entry.name === 'seed.txt') ?? false),
      null,
      { timeout: 15000 },
    );
    if (state.root?.includes('users')) {
      throw new Error('alice can see the shared users directory');
    }
    const forbidden = await page.evaluate(async () => {
      const response = await fetch('/api/filebrowser/ui?target=users');
      return response.status;
    });
    if (forbidden !== 403) {
      throw new Error(`non-admin user management returned ${forbidden}`);
    }
  });

  await step('workspace uploads land in the user directory', async () => {
    await page.setInputFiles('#workspace-upload-input', {
      name: 'uploaded.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('uploaded from the workspace panel'),
    });
    await page.waitForFunction(
      () =>
        window.mcl_web
          .getWorkspacePanel()
          ?.getEntries('uploads')
          .some((entry) => entry.name === 'uploaded.txt') ?? false,
      null,
      { timeout: 15000 },
    );
    const listing = await page.evaluate(async () => {
      const response = await fetch('/api/filebrowser/fs?path=uploads');
      return response.json();
    });
    if (
      !Array.isArray(listing.entries) ||
      !listing.entries.some((entry) => entry.name === 'uploaded.txt')
    ) {
      throw new Error('workspace upload is not in the File Browser listing');
    }
  });

  await step('CAD source uploads are archived in the user directory', async () => {
    await page.setInputFiles('#upload-source', {
      name: 'archive-check.js',
      mimeType: 'text/javascript',
      buffer: Buffer.from(
        "return [{ name: 'ArchiveCheck', shape: mcl.box(10, 10, 10) }];",
      ),
    });
    await page.waitForFunction(
      () =>
        window.mcl_web
          .getTreeModel()
          .roots()
          .some((node) => node.name === 'archive-check'),
      null,
      { timeout: 30000 },
    );
    await page.waitForFunction(
      async () => {
        const response = await fetch('/api/filebrowser/fs?path=uploads');
        if (!response.ok) return false;
        const listing = await response.json();
        return Array.isArray(listing.entries) &&
          listing.entries.some((entry) => entry.name === 'archive-check.js');
      },
      null,
      { timeout: 15000 },
    );
  });

  await step('geometry tree saves a folder and single node to the user workspace', async () => {
    await page.evaluate(() => window.mcl_web.getDocks().activatePanel('geometry'));
    await page.waitForTimeout(200);
    const createGeometry = async (name, primitive) => {
      await page.click('#btn-new-node');
      await page.fill('#script-name', name);
      await page.fill(
        '#script-source',
        `return [{ name: '${primitive}', shape: mcl.box(10, 10, 10) }];`,
      );
      await page.click('#script-confirm');
      await page.waitForFunction(
        (nodeName) => {
          const model = window.mcl_web.getTreeModel();
          const visit = (list) => {
            for (const node of list) {
              if (node.name === nodeName && node.bodyIds.length > 0) return true;
              if (node.type === 'folder' && visit(model.children(node.id))) return true;
            }
            return false;
          };
          return visit(model.roots()) && !document.querySelector('#script-modal')?.classList.contains('is-open');
        },
        name,
        { timeout: 30000 },
      );
      await page.waitForTimeout(200);
    };

    await page.click('#btn-new-folder');
    await page.fill('#name-dialog-input', 'SavedTree');
    await page.click('#name-dialog-confirm');
    await page.waitForTimeout(200);
    await createGeometry('SavedNodeA', 'SavedBodyA');
    await createGeometry('SavedNodeB', 'SavedBodyB');

    const folderId = await page.evaluate(() =>
      window.mcl_web
        .getTreeModel()
        .roots()
        .find((node) => node.type === 'folder' && node.name === 'SavedTree')?.id,
    );
    if (!folderId) throw new Error('the saved folder was not created');
    await page.locator(`.tree-row[data-node-id="${folderId}"]`).click({ button: 'right' });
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
    const folderListing = await page.evaluate(async () => {
      const response = await fetch('/api/filebrowser/fs?path=SavedTree');
      return response.json();
    });
    const names = (folderListing.entries ?? []).map((entry) => entry.name);
    if (
      !names.includes('folder.json') ||
      !names.includes('SavedNodeA.json') ||
      !names.includes('SavedNodeB.json')
    ) {
      throw new Error(`saved folder is incomplete: ${names.join(', ')}`);
    }
    const manifest = await page.evaluate(async () => {
      const response = await fetch('/api/filebrowser/fs/file?path=SavedTree/folder.json');
      return response.json();
    });
    if (
      manifest.format !== 'mcl-web-geometry-tree' ||
      manifest.kind !== 'folder' ||
      manifest.children?.length !== 2
    ) {
      throw new Error('saved folder manifest is malformed');
    }

    const nodeBId = await page.evaluate(() =>
      window.mcl_web
        .getTreeModel()
        .roots()
        .find((node) => node.name === 'SavedTree')
        ? window.mcl_web
            .getTreeModel()
            .children(window.mcl_web.getTreeModel().roots().find((node) => node.name === 'SavedTree').id)
            .find((node) => node.name === 'SavedNodeB')?.id
        : null,
    );
    if (!nodeBId) throw new Error('SavedNodeB was not found');
    await page.locator(`.tree-row[data-node-id="${nodeBId}"]`).click({ button: 'right' });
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
    const rootListing = await page.evaluate(async () => {
      const response = await fetch('/api/filebrowser/fs?path=');
      return response.json();
    });
    if (!(rootListing.entries ?? []).some((entry) => entry.name === 'SavedNodeB.json')) {
      throw new Error('single node save did not create SavedNodeB.json');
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
        document.querySelectorAll(
          '#workspace-dialog-list [data-workspace-path="SavedTree"], #workspace-dialog-list [data-workspace-path="SavedNodeB.json"]',
        ).length === 2,
      null,
      { timeout: 15000 },
    );
    await page.click('#workspace-dialog-list [data-workspace-path="SavedTree"]');
    await page.click('#workspace-dialog-list [data-workspace-path="SavedNodeB.json"]');
    await page.click('#workspace-dialog-confirm');
    await page.waitForFunction(
      () => !document.querySelector('#workspace-dialog-modal')?.classList.contains('is-open'),
      null,
      { timeout: 30000 },
    );
    await page.waitForFunction(
      () => {
        const model = window.mcl_web.getTreeModel();
        const roots = model.roots();
        const folders = roots.filter(
          (node) => node.type === 'folder' && node.name === 'SavedTree',
        );
        const loadedNode = roots.find(
          (node) => node.type === 'geometry' && node.name === 'SavedNodeB' && node.bodyIds.length > 0,
        );
        return folders.length >= 2 && Boolean(loadedNode);
      },
      null,
      { timeout: 30000 },
    );
    const loaded = await page.evaluate(() => {
      const model = window.mcl_web.getTreeModel();
      const folders = model
        .roots()
        .filter((node) => node.type === 'folder' && node.name === 'SavedTree');
      const folder = folders.at(-1);
      return model
        .children(folder.id)
        .map((node) => ({ name: node.name, bodies: node.bodyIds.length }));
    });
    if (!loaded.some((node) => node.name === 'SavedNodeA' && node.bodies > 0)) {
      throw new Error(`loaded folder did not rebuild its child bodies: ${JSON.stringify(loaded)}`);
    }
  });

  await step('the assistant workspace selector drives chat and uploads', async () => {
    await page.evaluate(() => window.mcl_web.openAssistantSettings());
    await page.waitForFunction(
      () => document.querySelector('#assistant-workspace-section')?.hidden === false,
      null,
      { timeout: 10000 },
    );
    await page.waitForFunction(
      () => document.querySelectorAll('#assistant-workspace option').length > 1,
      null,
      { timeout: 15000 },
    );
    const options = await page.evaluate(() =>
      [...document.querySelectorAll('#assistant-workspace option')].map((option) => ({
        value: option.value,
        text: option.textContent,
      })),
    );
    console.log('  assistant workspaces:', options);
    if (!options.some((option) => option.value === '')) {
      throw new Error('the user root is not offered as an assistant workspace');
    }
    await page.selectOption('#assistant-workspace', 'uploads');
    await page.waitForFunction(
      () => window.mcl_web.getAssistantSettings().workspace === 'uploads',
      null,
      { timeout: 5000 },
    );
    const switchedSkill = await waitForFile(
      join(DATA_ROOT, 'users', 'alice', 'uploads', '.dsh', 'skills', 'fb-helper', 'version'),
    );
    if (switchedSkill.trim() !== '1.0') {
      throw new Error(`workspace switch deployed skill version ${switchedSkill.trim()}`);
    }
    await page.evaluate(() => window.mcl_web.openAssistantPanel());
    await page.waitForTimeout(1200);
    const composer = page
      .locator('.assistant-root textarea, .assistant-root [contenteditable="true"]')
      .first();
    await composer.waitFor({ timeout: 15000 });
    await composer.click();
    await composer.fill('hello from filebrowser');
    await composer.press('Enter');
    await page.waitForFunction(
      () => /hello from filebrowser/i.test(document.querySelector('.assistant-root')?.innerText ?? ''),
      null,
      { timeout: 30000 },
    );
    await page.waitForTimeout(500);
    const chat = requests.at(-1);
    if (!chat?.body) throw new Error('no assistant chat request was captured');
    const body = JSON.parse(chat.body);
    if (body.workspace !== 'uploads') {
      throw new Error(`chat workspace is ${String(body.workspace)}`);
    }

    await page.evaluate(() => window.mcl_web.openAssistantSettings());
    await page.waitForTimeout(300);
    await page.selectOption('#assistant-workspace', '');
    await page.waitForFunction(
      () => window.mcl_web.getAssistantSettings().workspace === '',
      null,
      { timeout: 5000 },
    );
    const uploaded = await page.evaluate(async () => {
      const response = await fetch('/api/assistant/uploads', {
        method: 'POST',
        headers: {
          'X-MCL-File-Name': 'attachment.txt',
          'X-MCL-File-Type': 'text/plain',
        },
        body: 'assistant attachment',
      });
      return { status: response.status, payload: await response.json() };
    });
    if (uploaded.status !== 200) {
      throw new Error(`assistant upload failed: ${JSON.stringify(uploaded)}`);
    }
    const listing = await page.evaluate(async () => {
      const response = await fetch('/api/filebrowser/fs?path=uploads');
      return response.json();
    });
    if (
      !Array.isArray(listing.entries) ||
      !listing.entries.some((entry) => entry.name === 'attachment.txt')
    ) {
      throw new Error('assistant upload is not in the user directory');
    }
  });
} finally {
  console.log('\n=== CONSOLE / PAGE ERRORS ===');
  if (errors.length === 0) console.log('none');
  else for (const error of errors) console.log(error);
  await cleanup();
}

process.exit(errors.length ? 1 : 0);