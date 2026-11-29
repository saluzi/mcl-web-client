import { spawn } from 'node:child_process';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PM_PORTS = [8041, 8042, 8043];
const EXTRA_PORT = 8044;
const VITE_PORT = 5205;
const pmUrls = PM_PORTS.map((port) => `http://127.0.0.1:${port}`);

process.env.VITE_PM_API_URLS = [...pmUrls, `http://127.0.0.1:${EXTRA_PORT}`]
  .slice(0, 3)
  .join(',');

const children = [];
const errors = [];
let server = null;
let browser = null;

function startPm(port, profile) {
  const child = spawn(
    'python',
    [
      'server/pm_server.py',
      '--host',
      '127.0.0.1',
      '--port',
      String(port),
      '--profile',
      profile,
      '--log-level',
      'warning',
    ],
    { cwd: root, stdio: 'ignore', windowsHide: true },
  );
  children.push(child);
  return child;
}

async function waitFor(url, timeoutMs = 30000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // The server is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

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

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function cleanup() {
  await browser?.close().catch(() => {});
  await server?.close().catch(() => {});
  for (const child of children) {
    if (!child.killed) child.kill();
  }
}

try {
  for (const [index, port] of PM_PORTS.entries()) {
    startPm(port, `demo-${String.fromCharCode(97 + index)}`);
  }
  startPm(EXTRA_PORT, 'standard');
  await Promise.all([
    ...PM_PORTS.map((port) => waitFor(`http://127.0.0.1:${port}/health`)),
    waitFor(`http://127.0.0.1:${EXTRA_PORT}/health`),
  ]);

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
  page.on('request', (request) => requests.push(request.url()));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`[console] ${message.text()}`);
  });
  page.on('pageerror', (error) => errors.push(`[pageerror] ${error.message}`));
  page.on('requestfailed', (request) => {
    if (request.url().includes('favicon')) return;
    errors.push(`[requestfailed] ${request.url()} :: ${request.failure()?.errorText}`);
  });

  const pmRequests = () =>
    requests.filter((request) => request.includes('/api/v1/pm/'));

  await page.goto(url, { waitUntil: 'domcontentloaded' });

  await step('three PM services are seeded and their catalogues aggregate', async () => {
    await page.waitForFunction(
      () =>
        !document.querySelector('#loading') ||
        document.querySelector('#loading').classList.contains('is-hidden'),
      null,
      { timeout: 120000 },
    );
    await page.waitForFunction(
      () => (window.mcl_web.getPmDefinitions()?.creatorCount ?? 0) === 12,
      null,
      { timeout: 30000 },
    );
    const state = await page.evaluate(() => ({
      services: window.mcl_web.getPmServices(),
      definitions: window.mcl_web.getPmDefinitions(),
      settings: window.mcl_web.getPmSettings(),
      tabs: [...document.querySelectorAll('#dock-left [data-dock-tab]')].map(
        (tab) => tab.dataset.dockTab,
      ),
      panelText: document.querySelector('#pm-service-list')?.innerText ?? '',
      quickTabs: [
        ...document.querySelectorAll(
          '#dock-bottom [data-dock-group="main"] [data-dock-tab]',
        ),
      ].map((tab) => tab.textContent.trim()),
    }));
    console.log('  aggregate:', {
      services: state.services,
      groups: state.definitions?.groups.map((group) => group.name),
      creators: state.definitions?.creatorCount,
      quickTabs: state.quickTabs,
    });
    if (state.services.length !== 3) {
      throw new Error(`expected three seeded services: ${JSON.stringify(state.services)}`);
    }
    if (state.services.some((service) => service.name !== '')) {
      throw new Error('seeded services should have optional empty names');
    }
    if (
      state.definitions.creatorCount !== 12 ||
      state.definitions.groups.length !== 3 ||
      state.definitions.errors.length !== 0
    ) {
      throw new Error('the three demo catalogues were not merged');
    }
    if (state.settings.services.length !== 3 || !state.settings.services[0].default) {
      throw new Error('the default service is not reflected in settings');
    }
    if (!state.tabs.includes('pm-services')) {
      throw new Error('the PM service panel is missing from the left dock');
    }
    if (!state.panelText.includes('http://127.0.0.1:8042')) {
      throw new Error('the PM service panel does not list the configured services');
    }
    if (state.quickTabs.join() !== '示例服务 A,示例服务 B,示例服务 C') {
      throw new Error(`unexpected quick-add tabs: ${state.quickTabs.join()}`);
    }
  });

  await step('the picker shows every service and routes init/evaluate by creator', async () => {
    await page.evaluate(() => window.mcl_web.getDocks().activatePanel('geometry'));
    await page.click('#btn-add-pm');
    await page.waitForFunction(
      () =>
        document.querySelector('#pm-model-modal')?.classList.contains('is-open') &&
        document.querySelectorAll('#pm-model-tree [data-pm-creator-key]').length === 12,
      null,
      { timeout: 10000 },
    );
    const picker = await page.evaluate(() => ({
      keys: [...document.querySelectorAll('#pm-model-tree [data-pm-creator-key]')].map(
        (row) => row.dataset.pmCreatorKey,
      ),
      services: [
        ...document.querySelectorAll('#pm-model-tree [data-pm-creator-key]'),
      ]
        .map((row) => row.querySelector('.pm-model-row-service')?.textContent ?? '')
        .filter(Boolean),
    }));
    console.log('  picker:', picker);
    for (const key of ['DemoBoxA', 'DemoConeB', 'DemoSphereC']) {
      if (!picker.keys.includes(key)) throw new Error(`picker is missing ${key}`);
    }
    if (!picker.services.some((label) => label.includes('8041'))) {
      throw new Error('picker rows do not identify their PM service');
    }

    await page.click('#pm-model-tree [data-pm-creator-key="DemoBoxA"]');
    await page.click('#pm-model-confirm');
    await page.waitForFunction(
      () => document.querySelector('#pm-settings-modal')?.classList.contains('is-open'),
      null,
      { timeout: 15000 },
    );
    await page.waitForFunction(
      () => document.querySelector('#pm-settings-confirm')?.disabled === false,
      null,
      { timeout: 15000 },
    );
    const selection = await page.evaluate(() => window.mcl_web.getLastPmModelSelection());
    if (
      selection?.creator_key !== 'DemoBoxA' ||
      selection?.serviceUrl !== 'http://127.0.0.1:8041'
    ) {
      throw new Error(`picker lost the creator service: ${JSON.stringify(selection)}`);
    }
    await page.click('#pm-settings-confirm');
    await page.waitForFunction(
      () =>
        !document.querySelector('#pm-settings-modal')?.classList.contains('is-open') &&
        window.mcl_web.getBodies().length > 0,
      null,
      { timeout: 120000 },
    );
    const node = await page.evaluate(() =>
      window.mcl_web
        .getTreeModel()
        .roots()
        .find((candidate) => candidate.type === 'pm'),
    );
    if (node?.serviceUrl !== 'http://127.0.0.1:8041') {
      throw new Error(`PM node lost its service: ${node?.serviceUrl}`);
    }
    const routed = pmRequests();
    if (
      !routed.includes('http://127.0.0.1:8041/api/v1/pm/init') ||
      !routed.includes('http://127.0.0.1:8041/api/v1/pm/evaluate')
    ) {
      throw new Error(`init/evaluate did not use service A: ${routed.join(', ')}`);
    }
  });

  await step('quick add uses the other services and the panel edits the registry', async () => {
    await page.evaluate(() => window.mcl_web.getDocks().activatePanel('pm-quick-1'));
    await wait(150);
    await page.click(
      '#dock-bottom [data-pm-quick-panel="1"] [data-pm-quick-key="DemoConeB"]',
    );
    await page.waitForFunction(
      () => document.querySelector('#pm-settings-modal')?.classList.contains('is-open'),
      null,
      { timeout: 15000 },
    );
    await page.waitForFunction(
      () => document.querySelector('#pm-settings-confirm')?.disabled === false,
      null,
      { timeout: 15000 },
    );
    const quickSelection = await page.evaluate(() =>
      window.mcl_web.getLastPmModelSelection(),
    );
    if (quickSelection?.serviceUrl !== 'http://127.0.0.1:8042') {
      throw new Error('quick add did not keep service B');
    }
    await page.click('#pm-settings-confirm');
    await page.waitForFunction(
      () =>
        !document.querySelector('#pm-settings-modal')?.classList.contains('is-open') &&
        window.mcl_web
          .getTreeModel()
          .roots()
          .filter((node) => node.type === 'pm').length === 2,
      null,
      { timeout: 120000 },
    );
    const routed = pmRequests();
    if (
      !routed.includes('http://127.0.0.1:8042/api/v1/pm/init') ||
      !routed.includes('http://127.0.0.1:8042/api/v1/pm/evaluate')
    ) {
      throw new Error('quick add did not route init/evaluate to service B');
    }

    // Add a fourth service through the panel (standard catalogue, unique keys).
    await page.evaluate(() => window.mcl_web.getDocks().activatePanel('pm-services'));
    await page.fill('#pm-service-name', 'Extra standard');
    await page.fill('#pm-service-url-new', `127.0.0.1:${EXTRA_PORT}/`);
    await page.click('#btn-add-pm-service');
    await page.waitForFunction(
      () => window.mcl_web.getPmServices().length === 4,
      null,
      { timeout: 10000 },
    );
    await page.waitForFunction(
      () =>
        window.mcl_web
          .getPmDefinitions()
          ?.services.some(
            (service) =>
              service.url === 'http://127.0.0.1:8044' &&
              service.creatorCount === 11,
          ),
      null,
      { timeout: 30000 },
    );
    const added = await page.evaluate(() => ({
      services: window.mcl_web.getPmServices(),
      defs: window.mcl_web.getPmDefinitions(),
    }));
    if (
      !added.services.some(
        (service) =>
          service.url === 'http://127.0.0.1:8044' &&
          service.name === 'Extra standard',
      )
    ) {
      throw new Error('the service panel did not add the fourth service');
    }
    if (added.defs.creatorCount !== 23 || added.defs.groups.length !== 5) {
      throw new Error('the fourth catalogue was not merged');
    }

    // A duplicate URL is rejected.
    await page.fill('#pm-service-url-new', 'http://127.0.0.1:8044');
    await page.click('#btn-add-pm-service');
    await page.waitForFunction(
      () => (document.querySelector('#pm-service-add-hint')?.textContent ?? '').includes('已存在'),
      null,
      { timeout: 3000 },
    );

    // Rename, then delete it; the three demo services remain.
    await page.click(
      '[data-pm-service-url="http://127.0.0.1:8044"] [data-pm-service-action="edit"]',
    );
    await page.fill('[data-pm-service-edit-name]', 'Extra renamed');
    await page.click(
      '[data-pm-service-url="http://127.0.0.1:8044"] [data-pm-service-action="save"]',
    );
    await page.waitForFunction(
      () =>
        window.mcl_web
          .getPmServices()
          .some(
            (service) =>
              service.url === 'http://127.0.0.1:8044' &&
              service.name === 'Extra renamed',
          ),
      null,
      { timeout: 5000 },
    );
    await page.click(
      '[data-pm-service-url="http://127.0.0.1:8044"] [data-pm-service-action="delete"]',
    );
    await page.click(
      '[data-pm-service-url="http://127.0.0.1:8044"] [data-pm-service-action="delete-confirm"]',
    );
    await page.waitForFunction(
      () => window.mcl_web.getPmServices().length === 3,
      null,
      { timeout: 10000 },
    );
  });

  await step('PM nodes keep their service across a reload', async () => {
    const before = await page.evaluate(() =>
      window.mcl_web
        .getTreeModel()
        .roots()
        .filter((node) => node.type === 'pm')
        .map((node) => ({ name: node.name, serviceUrl: node.serviceUrl })),
    );
    if (before.length !== 2) throw new Error('the reload test needs two PM nodes');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
      () =>
        !document.querySelector('#loading') ||
        document.querySelector('#loading').classList.contains('is-hidden'),
      null,
      { timeout: 120000 },
    );
    await page.waitForFunction(
      () => {
        const nodes = window.mcl_web
          .getTreeModel()
          .roots()
          .filter((node) => node.type === 'pm');
        return (
          nodes.length === 2 &&
          nodes.every((node) => node.bodyIds.length > 0) &&
          window.mcl_web.getBodies().length > 0
        );
      },
      null,
      { timeout: 120000 },
    );
    const after = await page.evaluate(() =>
      window.mcl_web
        .getTreeModel()
        .roots()
        .filter((node) => node.type === 'pm')
        .map((node) => ({
          name: node.name,
          serviceUrl: node.serviceUrl,
          bodies: node.bodyIds.length,
        })),
    );
    if (JSON.stringify(after.map(({ name, serviceUrl }) => ({ name, serviceUrl }))) !== JSON.stringify(before)) {
      throw new Error('PM node service routing changed after reload');
    }
    if (after.some((node) => node.bodies === 0)) {
      throw new Error('a restored PM node has no bodies');
    }
  });
} finally {
  console.log('\n=== CONSOLE / PAGE ERRORS ===');
  if (errors.length === 0) console.log('none');
  else for (const error of errors) console.log(error);
  await cleanup();
}

process.exit(errors.length ? 1 : 0);