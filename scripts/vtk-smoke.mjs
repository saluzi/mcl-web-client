/**
 * End-to-end smoke test for the execution-result viewer dispatch and the VTK
 * result viewer.
 *
 * Starts the prototype PM evaluation service with a VTK test payload and a Vite
 * dev server, creates a PM node whose script requests one BREP primitive plus
 * two VTK datasets, then checks:
 *   - the "(domain_id, domain_type)" registry routes bound rows to the VTK
 *     viewer, unbound rows to the JSON viewer and ignores rows without a pair;
 *   - the VTK viewer is a single global instance that appends datasets;
 *   - the dataset list show/hide/delete controls, its context menu, the
 *     physical-quantity colour mapping (scalar and vector component) with its
 *     legend, and the delete-all confirmation;
 *   - CAD-style mouse navigation (LMB orbit, RMB pan, wheel zoom), the
 *     background colour picker, clear view and the toolbar projection/display
 *     modes, fit and standard views.
 */
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { createServer } from 'vite';

const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const OUT = 'screenshots';
const PM_PORT = 8023;
const VITE_PORT = 5195;
const PM_URL = `http://127.0.0.1:${PM_PORT}`;

const VTK_SCRIPT = JSON.stringify(
  {
    vtk: ['Poly_Data', 'Unstructured_Grid'],
    count: 1,
    seed: 5,
  },
  null,
  2,
);

await mkdir(OUT, { recursive: true });
process.env.VITE_PM_API_URL = PM_URL;

const pmServer = spawn(
  'python',
  ['server/pm_server.py', '--host', '127.0.0.1', '--port', String(PM_PORT)],
  { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
);
let pmLog = '';
pmServer.stdout.on('data', (chunk) => {
  pmLog += chunk.toString();
});
pmServer.stderr.on('data', (chunk) => {
  pmLog += chunk.toString();
});

const healthDeadline = Date.now() + 30_000;
for (;;) {
  try {
    const response = await fetch(`${PM_URL}/health`);
    if (response.ok) break;
  } catch {
    // Not listening yet.
  }
  if (Date.now() > healthDeadline) {
    pmServer.kill();
    throw new Error(`PM prototype did not start:\n${pmLog}`);
  }
  await new Promise((resolve) => setTimeout(resolve, 300));
}

let viteServer = null;
let browser = null;
let exitCode = 0;
const errors = [];

try {
  viteServer = await createServer({
    server: { port: VITE_PORT, strictPort: true },
    logLevel: 'error',
  });
  await viteServer.listen();
  const url = `http://localhost:${VITE_PORT}/`;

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

  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`[console] ${message.text()}`);
  });
  page.on('pageerror', (error) => errors.push(`[pageerror] ${error.message}`));
  page.on('requestfailed', (request) => {
    if (request.url().includes('favicon')) return;
    errors.push(`[requestfailed] ${request.url()} :: ${request.failure()?.errorText}`);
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
  const wait = (ms) => page.waitForTimeout(ms);
  const modalClosed = (timeout = 30_000) =>
    page.waitForFunction(
      () => !document.querySelector('#script-modal')?.classList.contains('is-open'),
      null,
      { timeout },
    );
  const nodeRow = (id) => page.locator(`.tree-row[data-node-id="${id}"]`);
  const contextItems = () =>
    page.evaluate(() => {
      const open = [...document.querySelectorAll('.context-menu')].find(
        (candidate) => candidate.hidden === false,
      );
      return [...(open?.querySelectorAll('.context-menu-item') ?? [])].map((item) => ({
        id: item.dataset.contextItem,
        label: item.querySelector('.context-menu-label')?.textContent ?? '',
        disabled: item.disabled,
      }));
    });

  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(
    () =>
      !document.querySelector('#loading') ||
      document.querySelector('#loading').classList.contains('is-hidden'),
    null,
    { timeout: 120000 },
  );
  // Startup is intentionally empty; seed the legacy sample used by this suite.
  await page.evaluate(() => window.mcl_web.createSampleNode());
  await page.waitForFunction(
    () => document.querySelector('#stat-bodies')?.textContent === '1',
    null,
    { timeout: 20000 },
  );
  await wait(400);

  await step('viewer registry partitions results by domain pair', async () => {
    const report = await page.evaluate(() => {
      const registry = window.mcl_web.getResultViewerRegistry();
      const groups = registry.partition([
        {
          id: 'a',
          name: 'bound',
          value: { domain_id: 'vtk_viewer_data', domain_type: 'Poly_Data' },
          domainId: 'vtk_viewer_data',
          domainType: 'Poly_Data',
        },
        {
          id: 'b',
          name: 'also-bound',
          value: { domain_id: 'vtk_viewer_data', domain_type: 'Image_Data' },
          domainId: 'vtk_viewer_data',
          domainType: 'Image_Data',
        },
        {
          id: 'c',
          name: 'unbound',
          value: { domain_id: 'some_service', domain_type: 'box' },
          domainId: 'some_service',
          domainType: 'box',
        },
        {
          id: 'd',
          name: 'no-domain',
          value: {},
          domainId: '',
          domainType: '',
        },
        {
          id: 'e',
          name: 'half-domain',
          value: { domain_id: 'vtk_viewer_data' },
          domainId: 'vtk_viewer_data',
          domainType: '',
        },
      ]);
      return {
        size: registry.size,
        bound: groups.bound.map((group) => ({
          viewerId: group.viewer.viewerId,
          ids: group.items.map((item) => item.id),
        })),
        unbound: groups.unbound.map((item) => item.id),
        skipped: groups.skipped.map((item) => item.id),
        resolvesVtk: registry.resolve('vtk_viewer_data', 'Structured_Grid')?.viewerId,
        resolvesUnknown: registry.resolve('vtk_viewer_data', 'nope') ?? null,
      };
    });
    console.log('  registry:', report);
    if (report.size !== 5) throw new Error(`expected 5 bindings, got ${report.size}`);
    if (report.bound.length !== 1 || report.bound[0].viewerId !== 'vtk') {
      throw new Error(`bound results did not group into the VTK viewer: ${JSON.stringify(report.bound)}`);
    }
    if (report.bound[0].ids.join() !== 'a,b') {
      throw new Error(`bound results lost selection order: ${report.bound[0].ids.join()}`);
    }
    if (report.unbound.join() !== 'c') throw new Error(`unbound routing is wrong: ${report.unbound}`);
    if (report.skipped.join() !== 'd,e') {
      throw new Error(`rows without a full domain pair must be skipped: ${report.skipped}`);
    }
    if (report.resolvesVtk !== 'vtk' || report.resolvesUnknown !== null) {
      throw new Error('registry resolution is wrong');
    }
  });

  await step('create a PM node with VTK test data', async () => {
    await page.click('#btn-new-pm');
    await page.waitForFunction(
      () => document.querySelector('#script-modal')?.classList.contains('is-open'),
      null,
      { timeout: 5000 },
    );
    await page.fill('#script-name', 'VTK 测试');
    await page.waitForFunction(
      () => document.querySelector('#script-json-editor .jse-main') !== null,
      null,
      { timeout: 15000 },
    );
    await page.evaluate(
      (source) => window.mcl_web.getScriptEditor().setJsonSource(source),
      VTK_SCRIPT,
    );
    await page.click('#script-confirm');
    await modalClosed();
    await page.waitForFunction(
      () => document.querySelector('#stat-bodies')?.textContent === '2',
      null,
      { timeout: 30000 },
    );
    await wait(400);
    const node = await page.evaluate(() =>
      window.mcl_web
        .getTreeModel()
        .roots()
        .find((candidate) => candidate.name === 'VTK 测试'),
    );
    if (!node) throw new Error('VTK PM node was not created');
    if (node.type !== 'pm' || node.bodyIds.length !== 1) {
      throw new Error(`VTK PM node has unexpected bodies: ${JSON.stringify(node.bodyIds)}`);
    }
    await nodeRow(node.id).dblclick();
    await wait(400);
  });

  await step('result rows keep the VTK domain metadata', async () => {
    await page.click('[data-dock-tab="pm-results"]');
    await wait(150);
    const state = await page.evaluate(() => ({
      items: window.mcl_web.getPmResultItems().map((item) => ({
        id: item.id,
        name: item.value.name,
        domainId: item.value.domain_id,
        domainType: item.value.domain_type,
        hasData: typeof item.value.domain_obj?.data === 'string',
        brepLength: typeof item.value.brep === 'string' ? item.value.brep.length : -1,
      })),
      rows: document.querySelectorAll('#pm-result-list .pm-result-row').length,
      badge: document.querySelector('[data-dock-tab="pm-results"] .dock-tab-badge')?.textContent,
    }));
    console.log('  results:', JSON.stringify(state.items));
    if (state.items.length !== 3 || state.rows !== 3) {
      throw new Error(`expected 3 result rows, got ${state.rows}`);
    }
    const [brep, poly, unstructured] = state.items;
    if (brep.domainType !== 'box' || brep.brepLength <= 0) {
      throw new Error('BREP primitive metadata is wrong');
    }
    if (
      poly.domainId !== 'vtk_viewer_data' ||
      poly.domainType !== 'Poly_Data' ||
      !poly.hasData ||
      poly.brepLength !== 0
    ) {
      throw new Error(`VTP primitive metadata is wrong: ${JSON.stringify(poly)}`);
    }
    if (unstructured.domainType !== 'Unstructured_Grid') {
      throw new Error(`VTU primitive metadata is wrong: ${JSON.stringify(unstructured)}`);
    }
    if (state.badge !== '3') throw new Error(`results badge is wrong: ${state.badge}`);
  });

  await step('unbound results fall back to the JSON viewer', async () => {
    const rows = page.locator('#pm-result-list .pm-result-row');
    await rows.nth(0).click();
    await wait(100);
    await rows.nth(0).click({ button: 'right' });
    await wait(150);
    const items = await contextItems();
    const viewItem = items.find((item) => item.id === 'view-pm-result');
    const extractItem = items.find((item) => item.id === 'extract-pm-result-model');
    if (
      items.length !== 2 ||
      !viewItem ||
      viewItem.disabled ||
      !extractItem ||
      !extractItem.disabled
    ) {
      throw new Error(`result context menu is wrong: ${JSON.stringify(items)}`);
    }
    await page.click('[data-context-item="view-pm-result"]');
    await wait(300);
    const state = await page.evaluate(() => {
      const json = JSON.parse(document.querySelector('#result-json')?.textContent ?? 'null');
      return {
        jsonOpen: document.querySelector('#result-modal')?.classList.contains('is-open'),
        vtkOpen: document.querySelector('#vtk-modal')?.classList.contains('is-open'),
        name: json?.name ?? null,
      };
    });
    if (!state.jsonOpen || state.vtkOpen) {
      throw new Error(`unbound result did not open the JSON viewer: ${JSON.stringify(state)}`);
    }
    if (!String(state.name ?? '').startsWith('PM_Box')) {
      throw new Error(`JSON viewer shows the wrong result: ${state.name}`);
    }
    await page.click('#result-dismiss');
    await wait(150);
  });

  await step('bound results open the VTK viewer and append datasets', async () => {
    const rows = page.locator('#pm-result-list .pm-result-row');
    await rows.nth(1).click();
    await wait(100);
    await rows.nth(2).click({ modifiers: ['Control'] });
    await wait(100);
    const selection = await page.evaluate(() => window.mcl_web.getSelectedPmResultIds());
    if (selection.length !== 2) throw new Error('VTK rows were not multi-selected');

    await rows.nth(2).click({ button: 'right' });
    await wait(150);
    await page.click('[data-context-item="view-pm-result"]');
    await page.waitForFunction(
      () =>
        document.querySelector('#vtk-modal')?.classList.contains('is-open') &&
        window.mcl_web.getVtkViewer().getDatasets().length === 2,
      null,
      { timeout: 180000 },
    );
    await wait(500);
    const state = await page.evaluate(() => ({
      datasets: window.mcl_web.getVtkViewer().getDatasets(),
      rows: document.querySelectorAll('#vtk-dataset-list [data-vtk-dataset-id]').length,
      count: document.querySelector('#vtk-dataset-count')?.textContent,
      projection: window.mcl_web.getVtkViewer().getProjection(),
      displayMode: window.mcl_web.getVtkViewer().getDisplayMode(),
      empty: document.querySelector('#vtk-viewport-empty')?.hidden,
      jsonOpen: document.querySelector('#result-modal')?.classList.contains('is-open'),
      canvas: {
        width: document.querySelector('#vtk-canvas')?.clientWidth,
        height: document.querySelector('#vtk-canvas')?.clientHeight,
      },
      status: document.querySelector('#vtk-status')?.textContent ?? '',
    }));
    console.log('  vtk:', JSON.stringify(state.datasets), state.canvas);
    if (state.datasets.length !== 2 || state.rows !== 2 || state.count !== '2') {
      throw new Error('VTK datasets were not appended to the list');
    }
    const types = state.datasets.map((entry) => entry.domainType);
    if (types.join() !== 'Poly_Data,Unstructured_Grid') {
      throw new Error(`VTK dataset types are wrong: ${types.join()}`);
    }
    if (state.projection !== 'parallel' || state.displayMode !== 'surface') {
      throw new Error('VTK viewer default state is wrong');
    }
    if (state.empty !== true) throw new Error('empty overlay is still visible');
    if (state.jsonOpen) throw new Error('VTK dispatch must not open the JSON viewer');
    if (!state.canvas.width || !state.canvas.height) {
      throw new Error('VTK canvas has no layout size');
    }
    if (!state.status.includes('2')) throw new Error(`VTK import status is wrong: ${state.status}`);
    await page.screenshot({ path: `${OUT}/vtk-01-viewer.png` });
  });

  await step('VTK viewer is a non-modal window that drags and resizes', async () => {
    const before = await page.evaluate(() => {
      const dialog = document.querySelector('#vtk-dialog');
      const rect = dialog.getBoundingClientRect();
      return {
        rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
        overlayEvents: getComputedStyle(document.querySelector('#vtk-modal')).pointerEvents,
        dialogEvents: getComputedStyle(dialog).pointerEvents,
        ariaModal: dialog.getAttribute('aria-modal'),
        grip: Boolean(dialog.querySelector('.floating-resize')),
      };
    });
    if (before.overlayEvents !== 'none' || before.dialogEvents !== 'auto') {
      throw new Error(
        `viewer must not block the app behind it: ${before.overlayEvents}/${before.dialogEvents}`,
      );
    }
    if (before.ariaModal !== null) throw new Error('viewer dialog is still marked modal');
    if (!before.grip) throw new Error('viewer window has no resize grip');

    const head = await page.locator('#vtk-dialog .vtk-head').boundingBox();
    await page.mouse.move(head.x + 70, head.y + 18);
    await page.mouse.down();
    await page.mouse.move(head.x + 70 + 130, head.y + 18 + 90, { steps: 12 });
    await page.mouse.up();
    await wait(150);
    const moved = await page.evaluate(() => {
      const rect = document.querySelector('#vtk-dialog').getBoundingClientRect();
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    });
    if (
      Math.abs(moved.x - before.rect.x - 130) > 4 ||
      Math.abs(moved.y - before.rect.y - 90) > 4
    ) {
      throw new Error(
        `dragging the header did not move the window: ${JSON.stringify({ before: before.rect, moved })}`,
      );
    }

    const grip = await page.locator('#vtk-dialog .floating-resize').boundingBox();
    const gripX = grip.x + grip.width / 2;
    const gripY = grip.y + grip.height / 2;
    await page.mouse.move(gripX, gripY);
    await page.mouse.down();
    await page.mouse.move(gripX - 120, gripY - 90, { steps: 12 });
    await page.mouse.up();
    await wait(150);
    const resized = await page.evaluate(() => {
      const rect = document.querySelector('#vtk-dialog').getBoundingClientRect();
      const canvas = document.querySelector('#vtk-canvas');
      return {
        width: rect.width,
        height: rect.height,
        canvasWidth: canvas.clientWidth,
      };
    });
    if (
      Math.abs(resized.width - (moved.width - 120)) > 4 ||
      Math.abs(resized.height - (moved.height - 90)) > 4
    ) {
      throw new Error(`resizing the window failed: ${JSON.stringify({ moved, resized })}`);
    }
    if (!resized.canvasWidth || resized.canvasWidth > resized.width) {
      throw new Error('the VTK canvas did not follow the window resize');
    }

    // The window no longer blocks the app: selecting a geometry node behind it
    // must work while the viewer stays open.
    const target = await page.evaluate(() => {
      const roots = window.mcl_web.getTreeModel().roots();
      const geometry = roots.find((node) => node.type === 'geometry');
      return geometry ? { id: geometry.id, previous: window.mcl_web.getSelectedNode()?.id } : null;
    });
    if (!target) throw new Error('no geometry node to click behind the viewer');
    await nodeRow(target.id).click();
    await wait(200);
    const behind = await page.evaluate(() => ({
      selected: window.mcl_web.getSelectedNode()?.id,
      vtkOpen: document.querySelector('#vtk-modal')?.classList.contains('is-open'),
    }));
    if (behind.selected !== target.id || !behind.vtkOpen) {
      throw new Error(`the app is not interactive behind the viewer: ${JSON.stringify(behind)}`);
    }

    // Restore the PM node selection and the results tab for the later steps.
    const pmNode = await page.evaluate(() =>
      window.mcl_web.getTreeModel().roots().find((node) => node.name === 'VTK 测试')?.id,
    );
    await nodeRow(pmNode).click();
    await wait(150);
    // The bottom-right dock sits under the floating viewer window, so activate
    // the tab through the API instead of clicking through the window.
    await page.evaluate(() => window.mcl_web.getDocks().activatePanel('pm-results'));
    await wait(150);
    await page.screenshot({ path: `${OUT}/vtk-04-floating.png` });
  });

  await step('VTK toolbar switches projection, display mode and views', async () => {
    const report = await page.evaluate(async () => {
      const viewer = window.mcl_web.getVtkViewer();
      const click = (selector) => {
        const element = document.querySelector(selector);
        if (!element) throw new Error(`missing ${selector}`);
        element.click();
      };
      click('[data-vtk-projection="perspective"]');
      click('[data-vtk-display="surface-edges"]');
      await new Promise((resolve) => setTimeout(resolve, 500));
      const afterEdges = {
        projection: viewer.getProjection(),
        displayMode: viewer.getDisplayMode(),
        pressed: [...document.querySelectorAll('[data-vtk-projection]')].map((button) => ({
          value: button.dataset.vtkProjection,
          active: button.classList.contains('is-active'),
        })),
      };
      click('[data-vtk-display="wireframe"]');
      await new Promise((resolve) => setTimeout(resolve, 300));
      const wireframe = viewer.getDisplayMode();
      click('[data-vtk-display="points"]');
      await new Promise((resolve) => setTimeout(resolve, 300));
      const points = viewer.getDisplayMode();
      click('[data-vtk-display="surface"]');
      click('[data-vtk-projection="parallel"]');
      click('#vtk-fit');
      await new Promise((resolve) => setTimeout(resolve, 300));
      click('[data-vtk-view="top"]');
      await new Promise((resolve) => setTimeout(resolve, 400));
      click('[data-vtk-view="iso"]');
      await new Promise((resolve) => setTimeout(resolve, 400));
      return {
        afterEdges,
        wireframe,
        points,
        final: { projection: viewer.getProjection(), displayMode: viewer.getDisplayMode() },
      };
    });
    console.log('  toolbar:', JSON.stringify(report));
    if (report.afterEdges.projection !== 'perspective') {
      throw new Error('projection toggle did not stick');
    }
    if (report.afterEdges.displayMode !== 'surface-edges') {
      throw new Error('display mode toggle did not stick');
    }
    const pressed = report.afterEdges.pressed.find((entry) => entry.active);
    if (!pressed || pressed.value !== 'perspective') {
      throw new Error(`projection button state is wrong: ${JSON.stringify(report.afterEdges.pressed)}`);
    }
    if (report.wireframe !== 'wireframe' || report.points !== 'points') {
      throw new Error('display mode cycling is wrong');
    }
    if (report.final.projection !== 'parallel' || report.final.displayMode !== 'surface') {
      throw new Error(`toolbar did not return to the defaults: ${JSON.stringify(report.final)}`);
    }
    await page.screenshot({ path: `${OUT}/vtk-02-toolbar.png` });
  });

  await step('the VTK viewport navigates with CAD-style mouse controls', async () => {
    const box = await page.locator('#vtk-canvas').boundingBox();
    if (!box || box.width < 100 || box.height < 100) {
      throw new Error(`VTK canvas has no usable box: ${JSON.stringify(box)}`);
    }
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    const readCamera = () => page.evaluate(() => window.mcl_web.getVtkViewer().getCameraState());
    const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

    const before = await readCamera();
    if (!before) throw new Error('the VTK camera state is not exposed');

    // LMB drag orbits around the focal point and rotates the up vector.
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await page.mouse.move(cx + 90, cy + 40, { steps: 12 });
    await page.mouse.up();
    await wait(400);
    const orbited = await readCamera();
    if (distance(orbited.position, before.position) < 1) {
      throw new Error(`LMB drag did not orbit the camera: ${JSON.stringify({ before, orbited })}`);
    }
    if (distance(orbited.focal, before.focal) > 0.01) {
      throw new Error('orbiting moved the focal point');
    }
    if (distance(orbited.up, before.up) < 0.005) {
      throw new Error('orbiting did not rotate the up vector');
    }

    // RMB drag pans: both the eye and the focal point translate.
    const beforePan = await readCamera();
    await page.mouse.move(cx, cy);
    await page.mouse.down({ button: 'right' });
    await page.mouse.move(cx + 70, cy - 40, { steps: 10 });
    await page.mouse.up({ button: 'right' });
    await wait(400);
    const panned = await readCamera();
    if (distance(panned.focal, beforePan.focal) < 0.5) {
      throw new Error(`RMB drag did not pan the camera: ${JSON.stringify({ beforePan, panned })}`);
    }
    if (distance(panned.position, panned.focal) < 0.5) {
      throw new Error('panning collapsed the camera position onto the focal point');
    }

    // Wheel zoom is anchored at the cursor and magnifies on wheel-up.
    const beforeZoom = await readCamera();
    await page.mouse.move(cx + 60, cy + 30);
    await page.mouse.wheel(0, -240);
    await wait(400);
    const zoomed = await readCamera();
    if (!(zoomed.parallelScale < beforeZoom.parallelScale * 0.9)) {
      throw new Error(
        `wheel-up did not zoom in: ${JSON.stringify({
          before: beforeZoom.parallelScale,
          after: zoomed.parallelScale,
        })}`,
      );
    }

    // No context menu may appear when panning with the right button.
    const menuOpen = await page.evaluate(
      () => document.querySelectorAll('.context-menu:not([hidden])').length,
    );
    if (menuOpen !== 0) throw new Error('the right-drag pan opened the context menu');

    await page.click('#vtk-fit');
    await wait(300);
    await page.click('[data-vtk-view="iso"]');
    await wait(400);
    await page.screenshot({ path: `${OUT}/vtk-05-navigation.png` });
  });

  await step('the toolbar sets the viewer background colour', async () => {
    const initial = await page.evaluate(() => window.mcl_web.getVtkViewer().getBackground());
    if (!/^#[0-9a-f]{6}$/.test(initial)) {
      throw new Error(`the VTK background is not a colour: ${initial}`);
    }
    await page.evaluate(() => {
      const input = document.querySelector('#vtk-background');
      input.value = '#1a3355';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await wait(400);
    const applied = await page.evaluate(async () => {
      const viewer = window.mcl_web.getVtkViewer();
      const rendererColor = viewer.renderer
        ? await viewer.renderer.getBackground()
        : null;
      return {
        state: viewer.getBackground(),
        input: document.querySelector('#vtk-background')?.value,
        rendererColor,
      };
    });
    if (applied.state !== '#1a3355' || applied.input !== '#1a3355') {
      throw new Error(`the background setting did not stick: ${JSON.stringify(applied)}`);
    }
    const rgb = applied.rendererColor;
    if (
      !rgb ||
      Math.abs(Number(rgb[0]) * 255 - 0x1a) > 2 ||
      Math.abs(Number(rgb[1]) * 255 - 0x33) > 2 ||
      Math.abs(Number(rgb[2]) * 255 - 0x55) > 2
    ) {
      throw new Error(`the VTK renderer kept another background: ${JSON.stringify(rgb)}`);
    }
    await page.screenshot({ path: `${OUT}/vtk-06-background.png` });
    // Restore the default so later screenshots stay consistent.
    await page.evaluate(() => {
      const input = document.querySelector('#vtk-background');
      input.value = '#0b0e13';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await wait(300);
  });

  await step('dataset menu colours by scalar and vector components', async () => {
    const rows = page.locator('#vtk-dataset-list [data-vtk-dataset-id]');
    await rows.nth(0).click();
    await wait(100);
    await rows.nth(0).click({ button: 'right' });
    await wait(200);
    const items = await contextItems();
    console.log('  colour menu:', items.map((item) => item.id));
    const byId = new Map(items.map((item) => [item.id, item]));
    for (const expected of [
      'vtk-color-header',
      'vtk-color-none',
      'vtk-color-0-0',
      'vtk-color-1-0',
      'vtk-color-1-1',
      'vtk-color-1-2',
    ]) {
      if (!byId.has(expected)) throw new Error(`colour menu is missing ${expected}`);
    }
    if (!byId.get('vtk-color-header').disabled) {
      throw new Error('the physical-quantity header must not be clickable');
    }
    if (byId.get('vtk-color-0-0').label !== 'Pressure') {
      throw new Error(`scalar array label is wrong: ${byId.get('vtk-color-0-0').label}`);
    }
    const components = ['X', 'Y', 'Z'].map(
      (component) => byId.get(`vtk-color-1-${'XYZ'.indexOf(component)}`).label,
    );
    if (!components.every((label) => label.startsWith('Velocity · '))) {
      throw new Error(`vector component labels are wrong: ${components.join(', ')}`);
    }
    if (!components[1].endsWith('Y')) {
      throw new Error(`vector component Y is mislabelled: ${components[1]}`);
    }

    await page.click('[data-context-item="vtk-color-0-0"]');
    await wait(900);
    const pressure = await page.evaluate(() => ({
      dataset: window.mcl_web.getVtkViewer().getDatasets()[0],
      legendHidden: document.querySelector('#vtk-legend')?.hidden,
      legendTitle: document.querySelector('#vtk-legend-title')?.textContent ?? '',
      rangeMin: document.querySelector('#vtk-legend-min')?.textContent ?? '',
      rangeMax: document.querySelector('#vtk-legend-max')?.textContent ?? '',
    }));
    if (pressure.dataset.coloring?.name !== 'Pressure') {
      throw new Error(`scalar colouring was not applied: ${JSON.stringify(pressure.dataset)}`);
    }
    const range = pressure.dataset.coloring.range;
    if (!Array.isArray(range) || !(range[1] > range[0])) {
      throw new Error(`scalar colour range is invalid: ${JSON.stringify(range)}`);
    }
    if (pressure.legendHidden || !pressure.legendTitle.includes('Pressure')) {
      throw new Error(`the colour legend is wrong: ${JSON.stringify(pressure)}`);
    }

    await rows.nth(0).click({ button: 'right' });
    await wait(200);
    const activeBadge = await page.evaluate(
      () =>
        document.querySelector(
          '[data-context-item="vtk-color-0-0"] .context-menu-badge',
        )?.textContent ?? '',
    );
    if (activeBadge !== '✓') {
      throw new Error(`the active quantity is not marked: "${activeBadge}"`);
    }
    await page.click('[data-context-item="vtk-color-1-1"]');
    await wait(900);
    const velocity = await page.evaluate(() => ({
      dataset: window.mcl_web.getVtkViewer().getDatasets()[0],
      legendTitle: document.querySelector('#vtk-legend-title')?.textContent ?? '',
    }));
    if (
      velocity.dataset.coloring?.name !== 'Velocity' ||
      velocity.dataset.coloring.component !== 1
    ) {
      throw new Error(`vector component colouring is wrong: ${JSON.stringify(velocity)}`);
    }
    if (!velocity.legendTitle.includes('Velocity') || !velocity.legendTitle.includes('Y')) {
      throw new Error(`the vector legend title is wrong: ${velocity.legendTitle}`);
    }
    await page.screenshot({ path: `${OUT}/vtk-07-colouring.png` });

    await rows.nth(0).click({ button: 'right' });
    await wait(200);
    await page.click('[data-context-item="vtk-color-none"]');
    await wait(500);
    const restored = await page.evaluate(() => ({
      coloring: window.mcl_web.getVtkViewer().getDatasets()[0].coloring,
      legendHidden: document.querySelector('#vtk-legend')?.hidden,
    }));
    if (restored.coloring !== null || restored.legendHidden !== true) {
      throw new Error(`clearing the colouring failed: ${JSON.stringify(restored)}`);
    }
  });

  await step('dataset rows toggle visibility and delete single datasets', async () => {
    const rows = page.locator('#vtk-dataset-list [data-vtk-dataset-id]');
    await rows.nth(0).locator('[data-vtk-action="visibility"]').click();
    await wait(300);
    let state = await page.evaluate(() => window.mcl_web.getVtkViewer().getDatasets());
    if (state[0].visible !== false || state[1].visible !== true) {
      throw new Error(`single-dataset hide is wrong: ${JSON.stringify(state)}`);
    }
    await rows.nth(0).locator('[data-vtk-action="visibility"]').click();
    await wait(300);
    state = await page.evaluate(() => window.mcl_web.getVtkViewer().getDatasets());
    if (!state[0].visible) throw new Error('single-dataset show is wrong');

    await rows.nth(1).locator('[data-vtk-action="delete"]').click();
    await wait(400);
    const afterDelete = await page.evaluate(() => ({
      datasets: window.mcl_web.getVtkViewer().getDatasets(),
      rows: document.querySelectorAll('#vtk-dataset-list [data-vtk-dataset-id]').length,
      count: document.querySelector('#vtk-dataset-count')?.textContent,
    }));
    if (afterDelete.datasets.length !== 1 || afterDelete.rows !== 1 || afterDelete.count !== '1') {
      throw new Error(`single-dataset delete is wrong: ${JSON.stringify(afterDelete)}`);
    }
  });

  await step('dataset context menu hides, shows and deletes all', async () => {
    const rows = page.locator('#vtk-dataset-list [data-vtk-dataset-id]');
    await rows.nth(0).click({ button: 'right' });
    await wait(200);
    const items = await contextItems();
    console.log('  dataset menu:', items.map((item) => item.id));
    const ids = items.map((item) => item.id);
    for (const expected of [
      'vtk-delete-dataset',
      'vtk-hide-all',
      'vtk-show-all',
      'vtk-delete-all',
    ]) {
      if (!ids.includes(expected)) throw new Error(`dataset menu is missing ${expected}`);
    }

    await page.click('[data-context-item="vtk-hide-all"]');
    await wait(300);
    let visible = await page.evaluate(() =>
      window.mcl_web.getVtkViewer().getDatasets().map((entry) => entry.visible),
    );
    if (visible.some(Boolean)) throw new Error('hide all did not hide every dataset');

    await rows.nth(0).click({ button: 'right' });
    await wait(200);
    await page.click('[data-context-item="vtk-show-all"]');
    await wait(300);
    visible = await page.evaluate(() =>
      window.mcl_web.getVtkViewer().getDatasets().map((entry) => entry.visible),
    );
    if (visible.some((value) => !value)) throw new Error('show all did not show every dataset');

    await rows.nth(0).click({ button: 'right' });
    await wait(200);
    await page.click('[data-context-item="vtk-delete-all"]');
    await wait(200);
    let confirm = await page.evaluate(() => ({
      hidden: document.querySelector('#vtk-confirm')?.hidden,
      message: document.querySelector('#vtk-confirm-message')?.textContent ?? '',
      datasets: window.mcl_web.getVtkViewer().getDatasets().length,
    }));
    if (confirm.hidden || confirm.datasets !== 1) {
      throw new Error(`delete-all confirmation did not open: ${JSON.stringify(confirm)}`);
    }
    if (!confirm.message.includes('1')) {
      throw new Error(`confirmation message does not mention the count: ${confirm.message}`);
    }
    await page.click('#vtk-confirm-cancel');
    await wait(150);
    const cancelled = await page.evaluate(() => ({
      hidden: document.querySelector('#vtk-confirm')?.hidden,
      datasets: window.mcl_web.getVtkViewer().getDatasets().length,
    }));
    if (!cancelled.hidden || cancelled.datasets !== 1) {
      throw new Error(`cancelling delete-all changed the datasets: ${JSON.stringify(cancelled)}`);
    }

    await rows.nth(0).click({ button: 'right' });
    await wait(200);
    await page.click('[data-context-item="vtk-delete-all"]');
    await wait(200);
    await page.click('#vtk-confirm-ok');
    await wait(400);
    const cleared = await page.evaluate(() => ({
      datasets: window.mcl_web.getVtkViewer().getDatasets().length,
      rows: document.querySelectorAll('#vtk-dataset-list [data-vtk-dataset-id]').length,
      emptyVisible: document.querySelector('#vtk-viewport-empty')?.hidden === false,
      count: document.querySelector('#vtk-dataset-count')?.textContent,
    }));
    if (cleared.datasets !== 0 || cleared.rows !== 0 || cleared.count !== '0') {
      throw new Error(`delete all did not clear the list: ${JSON.stringify(cleared)}`);
    }
    if (!cleared.emptyVisible) throw new Error('empty overlay did not return');
  });

  await step('the close button hides the viewer and keeps its datasets', async () => {
    await page.click('#vtk-close');
    await wait(300);
    const state = await page.evaluate(() => ({
      open: document.querySelector('#vtk-modal')?.classList.contains('is-open'),
      datasets: window.mcl_web.getVtkViewer().getDatasets().length,
    }));
    if (state.open) throw new Error('the close button did not hide the VTK viewer');
    if (state.datasets !== 0) throw new Error('closing the viewer dropped deleted datasets');
  });

  await step('reopening appends to the same VTK viewer instance', async () => {
    const before = await page.evaluate(() => {
      window.__vtkTestModal = document.querySelector('#vtk-modal');
      return window.mcl_web.getVtkViewer().getDatasets().length;
    });
    if (before !== 0) throw new Error('viewer should be empty before the append test');
    const rows = page.locator('#pm-result-list .pm-result-row');
    await rows.nth(1).click();
    await wait(100);
    await rows.nth(1).click({ button: 'right' });
    await wait(150);
    await page.click('[data-context-item="view-pm-result"]');
    await page.waitForFunction(
      () => window.mcl_web.getVtkViewer().getDatasets().length === 1,
      null,
      { timeout: 180000 },
    );
    const state = await page.evaluate(() => ({
      sameInstance: window.__vtkTestModal === document.querySelector('#vtk-modal'),
      modals: document.querySelectorAll('#vtk-modal').length,
      datasets: window.mcl_web.getVtkViewer().getDatasets().length,
    }));
    if (!state.sameInstance || state.modals !== 1 || state.datasets !== 1) {
      throw new Error(`VTK viewer was not reused: ${JSON.stringify(state)}`);
    }

    // Viewing another result later appends a second dataset to the same viewer
    // instead of opening a second modal.
    await page.click('#vtk-close');
    await wait(300);
    await rows.nth(2).click();
    await wait(100);
    await rows.nth(2).click({ button: 'right' });
    await wait(150);
    await page.click('[data-context-item="view-pm-result"]');
    await page.waitForFunction(
      () => window.mcl_web.getVtkViewer().getDatasets().length === 2,
      null,
      { timeout: 180000 },
    );
    const appended = await page.evaluate(() => ({
      datasets: window.mcl_web.getVtkViewer().getDatasets().map((entry) => entry.domainType),
      modals: document.querySelectorAll('#vtk-modal').length,
    }));
    if (appended.datasets.length !== 2 || appended.modals !== 1) {
      throw new Error(`append semantics are wrong: ${JSON.stringify(appended)}`);
    }
  });

  await step('the toolbar clear button empties the viewer', async () => {
    const before = await page.evaluate(() => window.mcl_web.getVtkViewer().getDatasets().length);
    if (before !== 2) throw new Error(`expected two datasets before clearing, found ${before}`);
    await page.click('#vtk-clear');
    await page.waitForFunction(
      () => window.mcl_web.getVtkViewer().getDatasets().length === 0,
      null,
      { timeout: 20000 },
    );
    await wait(300);
    const state = await page.evaluate(() => ({
      datasets: window.mcl_web.getVtkViewer().getDatasets().length,
      rows: document.querySelectorAll('#vtk-dataset-list [data-vtk-dataset-id]').length,
      count: document.querySelector('#vtk-dataset-count')?.textContent,
      emptyVisible: document.querySelector('#vtk-viewport-empty')?.hidden === false,
      legendHidden: document.querySelector('#vtk-legend')?.hidden,
      status: document.querySelector('#vtk-status')?.textContent ?? '',
    }));
    if (state.datasets !== 0 || state.rows !== 0 || state.count !== '0') {
      throw new Error(`clear did not empty the viewer: ${JSON.stringify(state)}`);
    }
    if (!state.emptyVisible) throw new Error('the empty overlay did not return after clear');
    if (state.legendHidden !== true) throw new Error('the colour legend survived clear');
    if (!state.status.includes('2')) {
      throw new Error(`clear status does not mention the count: ${state.status}`);
    }
  });

  await step('Escape closes the VTK viewer', async () => {
    await page.locator('#vtk-canvas').click({ position: { x: 40, y: 40 } });
    await page.keyboard.press('Escape');
    await wait(300);
    const state = await page.evaluate(() => ({
      open: document.querySelector('#vtk-modal')?.classList.contains('is-open'),
      datasets: window.mcl_web.getVtkViewer().getDatasets().length,
      selected: window.mcl_web.getSelectedPmResultIds().length,
    }));
    if (state.open) throw new Error('Escape did not close the VTK viewer');
    if (state.datasets !== 0) throw new Error('clearing the viewer was not preserved on close');
    if (state.selected !== 1) throw new Error('closing the VTK viewer cleared the result selection');
    await page.screenshot({ path: `${OUT}/vtk-03-closed.png` });
  });

  await step('a response without BREP is legal and creates a body-less PM node', async () => {
    const bodiesBefore = await page.evaluate(() => window.mcl_web.getBodies().length);
    await page.click('#btn-new-pm');
    await page.waitForFunction(
      () => document.querySelector('#script-modal')?.classList.contains('is-open'),
      null,
      { timeout: 5000 },
    );
    await page.fill('#script-name', 'VTK 仅数据');
    // No `count`, so the prototype returns the VTK dataset and no BREP.
    await page.waitForFunction(
      () => document.querySelector('#script-json-editor .jse-main') !== null,
      null,
      { timeout: 15000 },
    );
    await page.evaluate(
      (source) => window.mcl_web.getScriptEditor().setJsonSource(source),
      JSON.stringify({ vtk: 'Poly_Data', seed: 9 }),
    );
    await page.click('#script-confirm');
    await modalClosed();
    await page.waitForFunction(
      () =>
        window.mcl_web
          .getTreeModel()
          .roots()
          .some((candidate) => candidate.name === 'VTK 仅数据'),
      null,
      { timeout: 30000 },
    );
    await wait(300);
    const state = await page.evaluate(() => {
      const node = window.mcl_web
        .getTreeModel()
        .roots()
        .find((candidate) => candidate.name === 'VTK 仅数据');
      return {
        type: node.type,
        bodies: node.bodyIds.length,
        totalBodies: window.mcl_web.getBodies().length,
        nodeId: node.id,
      };
    });
    if (state.type !== 'pm' || state.bodies !== 0) {
      throw new Error(`BREP-less PM node should own no bodies: ${JSON.stringify(state)}`);
    }
    if (state.totalBodies !== bodiesBefore) {
      throw new Error('a BREP-less evaluation changed the scene bodies');
    }

    await nodeRow(state.nodeId).dblclick();
    await wait(400);
    // Double-clicking a node *replaces* the results panel: the other PM node's
    // three rows must be gone rather than appended to.
    const results = await page.evaluate((nodeId) => ({
      items: window.mcl_web.getPmResultItems().map((item) => ({
        nodeId: item.nodeId,
        domainType: item.value.domain_type,
        brepLength:
          typeof item.value.brep === 'string' ? item.value.brep.length : -1,
      })),
      rows: document.querySelectorAll('#pm-result-list .pm-result-row').length,
      nodeId,
    }), state.nodeId);
    if (results.items.length !== 1 || results.rows !== 1) {
      throw new Error(
        `double-click must replace the results panel: ${JSON.stringify(results)}`,
      );
    }
    if (results.items[0].nodeId !== results.nodeId) {
      throw new Error(`results panel still shows another node: ${JSON.stringify(results)}`);
    }
    if (results.items[0].domainType !== 'Poly_Data' || results.items[0].brepLength !== 0) {
      throw new Error(`the VTK row should have no BREP: ${JSON.stringify(results.items[0])}`);
    }
  });

  await step('disabling the VTK viewer routes VTK results to the JSON viewer', async () => {
    await page.click('[data-dock-tab="settings"]');
    await wait(150);
    await page.uncheck('#vtk-viewer-enabled');
    await wait(200);
    const disabled = await page.evaluate(() => ({
      setting: window.mcl_web.getPmSettings().vtkViewer,
      checked: document.querySelector('#vtk-viewer-enabled')?.checked,
      size: window.mcl_web.getResultViewerRegistry().size,
      resolves:
        window.mcl_web.getResultViewerRegistry().resolve('vtk_viewer_data', 'Poly_Data')
          ?.viewerId ?? null,
      vtkOpen: document.querySelector('#vtk-modal')?.classList.contains('is-open'),
    }));
    if (disabled.setting !== false || disabled.checked !== false) {
      throw new Error(`the VTK switch was not saved: ${JSON.stringify(disabled)}`);
    }
    if (disabled.size !== 0 || disabled.resolves !== null) {
      throw new Error(`VTK bindings were not removed: ${JSON.stringify(disabled)}`);
    }
    if (disabled.vtkOpen) throw new Error('disabling the VTK viewer left its window open');

    await page.click('[data-dock-tab="pm-results"]');
    await wait(150);
    const row = page.locator('#pm-result-list .pm-result-row').first();
    await row.click();
    await wait(100);
    await row.click({ button: 'right' });
    await wait(150);
    await page.click('[data-context-item="view-pm-result"]');
    await wait(400);
    const fallback = await page.evaluate(() => {
      const json = JSON.parse(document.querySelector('#result-json')?.textContent ?? 'null');
      return {
        jsonOpen: document.querySelector('#result-modal')?.classList.contains('is-open'),
        vtkOpen: document.querySelector('#vtk-modal')?.classList.contains('is-open'),
        domainType: json?.domain_type ?? null,
      };
    });
    if (!fallback.jsonOpen || fallback.vtkOpen || fallback.domainType !== 'Poly_Data') {
      throw new Error(`VTK results must fall back to JSON: ${JSON.stringify(fallback)}`);
    }
    await page.click('#result-dismiss');
    await wait(150);

    // Turning the switch back on restores the binding and the VTK viewer.
    await page.click('[data-dock-tab="settings"]');
    await wait(150);
    await page.check('#vtk-viewer-enabled');
    await wait(200);
    const enabled = await page.evaluate(() => ({
      setting: window.mcl_web.getPmSettings().vtkViewer,
      size: window.mcl_web.getResultViewerRegistry().size,
      resolves:
        window.mcl_web.getResultViewerRegistry().resolve('vtk_viewer_data', 'Poly_Data')
          ?.viewerId ?? null,
    }));
    if (
      enabled.setting !== true ||
      enabled.size !== 5 ||
      enabled.resolves !== 'vtk'
    ) {
      throw new Error(`enabling the VTK viewer did not restore bindings: ${JSON.stringify(enabled)}`);
    }

    await page.click('[data-dock-tab="pm-results"]');
    await wait(150);
    await row.click();
    await wait(100);
    await row.click({ button: 'right' });
    await wait(150);
    await page.click('[data-context-item="view-pm-result"]');
    await page.waitForFunction(
      () => document.querySelector('#vtk-modal')?.classList.contains('is-open'),
      null,
      { timeout: 30000 },
    );
    await wait(400);
    const reopened = await page.evaluate(() => ({
      jsonOpen: document.querySelector('#result-modal')?.classList.contains('is-open'),
      datasets: window.mcl_web.getVtkViewer().getDatasets().length,
    }));
    if (reopened.jsonOpen || reopened.datasets < 1) {
      throw new Error(`VTK viewer did not take the result back: ${JSON.stringify(reopened)}`);
    }
    await page.click('#vtk-close');
    await wait(200);
  });
} finally {
  if (browser) {
    await Promise.race([
      browser.close(),
      new Promise((resolve) => setTimeout(resolve, 8000)),
    ]);
  }
  if (viteServer) await viteServer.close();
  pmServer.kill();
  await new Promise((resolve) => setTimeout(resolve, 500));
}

console.log('\n=== CONSOLE / PAGE ERRORS ===');
if (errors.length === 0) console.log('none');
else for (const error of errors) console.log(error);
if (errors.length) exitCode = 1;
process.exit(exitCode);