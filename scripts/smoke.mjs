import { chromium } from 'playwright-core';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'vite';

const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const OUT = 'screenshots';

await mkdir(OUT, { recursive: true });

// Without MCL_URL the script serves the app itself, so it can run standalone.
let server = null;
let url = process.env.MCL_URL;
if (!url) {
  server = await createServer({
    server: { port: 5199, strictPort: true },
    logLevel: 'error',
  });
  await server.listen();
  url = 'http://localhost:5199/';
}

const browser = await chromium.launch({
  executablePath: EDGE,
  headless: true,
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const page = await browser.newPage({
  viewport: { width: 1440, height: 900 },
  deviceScaleFactor: 1,
  colorScheme: 'light',
});

// Standard views live in one dropdown; open it before choosing an item.
const selectView = async (view) => {
  if (!(await page.locator('#view-menu').isVisible())) {
    await page.click('#btn-view-mode');
  }
  await page.click(`[data-view="${view}"]`);
};

// PlaneGCS constraints also live in a dropdown.
const applySketchConstraint = async (action) => {
  if (!(await page.locator('#sketch-constraint-menu').isVisible())) {
    await page.click('#btn-sketch-constraint');
  }
  await page.click(`[data-sketch-constraint="${action}"]`);
};

// This suite runs without the PM prototype service, but the app prefetches its
// creator definitions at startup. Answer that one request locally so an
// expected network failure does not fail the suite; `test:pm` exercises the
// real endpoint and the picker.
await page.addInitScript(() => {
  const originalFetch = window.fetch.bind(window);
  window.fetch = (input, init) => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof Request
          ? input.url
          : String(input);
    if (url.includes('/api/assistant/workspace')) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            entries: [],
            truncated: false,
            workspace: { name: 'smoke', relativePath: 'workspaces/smoke' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
    }
    if (url.includes('/api/v1/pm/evaluate')) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            ok: true,
            format: 'brep',
            unit: 'mm',
            requestId: 'smoke-stub',
            elapsedMs: 1,
            primitives: [],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
    }
    if (url.includes('/api/v1/pm/skills')) {
      return Promise.resolve(
        new Response('[]', {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    }
    if (!url.includes('/api/v1/pm/definitions')) return originalFetch(input, init);
    return Promise.resolve(
      new Response(JSON.stringify({ all_creator_define: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
  };
});

const errors = [];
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

const clearInspection = async () => {
  await page.keyboard.press('Escape');
  await wait(120);
};

/** Select a dock tab by its panel id. */
const activateDockTab = async (panelId) => {
  await page.click(`[data-dock-tab="${panelId}"]`);
  await wait(120);
};

const treeInfo = () =>
  page.evaluate(() => {
    const model = window.mcl_web.getTreeModel();
    const nodes = [];
    const visit = (list) => {
      for (const node of list) {
        nodes.push({
          id: node.id,
          type: node.type,
          name: node.name,
          parentId: node.parentId,
          visible: node.visible,
          expanded: node.type === 'folder' ? node.expanded : null,
          color: node.type !== 'folder' ? node.color : null,
          bodyIds: node.type !== 'folder' ? [...node.bodyIds] : [],
          script: node.type !== 'folder' ? node.script : null,
        });
        if (node.type === 'folder') visit(model.children(node.id));
      }
    };
    visit(model.roots());
    return nodes;
  });

const nodeIdByName = async (name) => {
  const nodes = await treeInfo();
  const node = nodes.find((candidate) => candidate.name === name);
  if (!node) throw new Error(`tree node "${name}" not found`);
  return node.id;
};

const nodeRow = (id) => page.locator(`.tree-row[data-node-id="${id}"]`);

/** The geometry-tree context menu is the second ContextMenu instance. */
const visibleContextMenu = () => page.locator('.context-menu:not([hidden])');
const contextItem = (itemId) =>
  visibleContextMenu().locator(`[data-context-item="${itemId}"]`);

const openNodeContextMenu = async (id) => {
  await nodeRow(id).click({ button: 'right' });
  await page.waitForFunction(
    () => [...document.querySelectorAll('.context-menu')].some((menu) => !menu.hidden),
    null,
    { timeout: 5000 },
  );
  await wait(100);
};

const downloadFromMenu = async (itemId) => {
  await page.click('#menu-trigger-file');
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 20000 }),
    page.click(`[data-menu-item="${itemId}"]`),
  ]);
  const path = await download.path();
  if (!path) throw new Error(`download "${itemId}" produced no file path`);
  return {
    name: download.suggestedFilename(),
    data: await readFile(path),
  };
};

const openCreateEditor = async (name, source) => {
  await page.click('#btn-new-node');
  await page.waitForFunction(
    () => document.querySelector('#script-modal')?.classList.contains('is-open'),
    null,
    { timeout: 5000 },
  );
  await page.fill('#script-name', name);
  await page.fill('#script-source', source);
  await page.click('#script-confirm');
  try {
    await page.waitForFunction(
      () => !document.querySelector('#script-modal')?.classList.contains('is-open'),
      null,
      { timeout: 30000 },
    );
  } catch {
    const error = (await page.locator('#script-error').textContent()) ?? '';
    throw new Error(`script editor did not close: ${error}`);
  }
  await wait(700);
};

console.log(`Opening ${url}`);
await page.goto(url, { waitUntil: 'domcontentloaded' });
console.log('DOM ready');

await step('kernel loads empty, then the suite seeds the sample script node', async () => {
  const loadingIntro = await page.evaluate(() => {
    const animation = document.querySelector('.loading-anim span');
    const logo = document.querySelector('.loading-logo');
    return {
      animation: Boolean(animation),
      animationName: animation ? getComputedStyle(animation).animationName : '',
      logo: Boolean(logo),
      logoSource: logo?.getAttribute('src') ?? '',
    };
  });
  console.log('  loading intro:', loadingIntro);
  if (
    !loadingIntro.animation ||
    loadingIntro.animationName !== 'loading-spin' ||
    !loadingIntro.logo ||
    !loadingIntro.logoSource.includes('logo.svg')
  ) {
    throw new Error('the loading overlay is missing its animation or logo');
  }
  const readyHandle = await page.waitForFunction(
    () => {
      const overlay = document.querySelector('#loading');
      if (!overlay?.classList.contains('is-ready')) return false;
      const logo = overlay.querySelector('.loading-logo');
      const visibility = logo ? getComputedStyle(logo).visibility : 'hidden';
      if (visibility !== 'visible') return false;
      return {
        ready: true,
        logoVisible: true,
        status: overlay.querySelector('#loading-status')?.textContent,
      };
    },
    null,
    { timeout: 120000, polling: 100 },
  );
  const loadingReady = await readyHandle.jsonValue();
  console.log('  loading ready:', loadingReady);
  if (
    !loadingReady.ready ||
    !['准备就绪', 'Ready'].includes(loadingReady.status ?? '')
  ) {
    throw new Error(`the loading logo was not revealed: ${JSON.stringify(loadingReady)}`);
  }
  await page.waitForFunction(
    () =>
      !document.querySelector('#loading') ||
      document.querySelector('#loading').classList.contains('is-hidden'),
    null,
    { timeout: 120000 },
  );
  console.log('  loading overlay hidden');
  const brand = await page.evaluate(() => {
    const image = document.querySelector('.topbar-brand img');
    return image
      ? {
          complete: image.complete,
          naturalWidth: image.naturalWidth,
          height: image.getBoundingClientRect().height,
        }
      : null;
  });
  if (!brand || !brand.complete || brand.naturalWidth === 0 || brand.height < 18) {
    throw new Error(`the toolbar logo is missing or failed to load: ${JSON.stringify(brand)}`);
  }
  await page.waitForFunction(
    () =>
      window.mcl_web.getTreeModel().roots().length === 0 &&
      document.querySelector('#stat-bodies')?.textContent === '0',
    null,
    { timeout: 20000 },
  );
  await wait(300);
  const emptyStart = await page.evaluate(() => ({
    nodes: window.mcl_web.getTreeModel().roots().length,
    bodies: document.querySelector('#stat-bodies')?.textContent,
    emptyHidden: document.querySelector('#empty-state')?.classList.contains('is-hidden'),
    emptyText: document.querySelector('#empty-state')?.innerText ?? '',
    pageText: document.body.innerText,
    decorativeKickers: [...document.querySelectorAll('.dock-panel-kicker')]
      .filter((element) => !element.id)
      .map((element) => element.textContent.trim()),
    aiIntro: Boolean(document.querySelector('.assistant-settings-intro')),
  }));
  console.log('  empty start:', {
    nodes: emptyStart.nodes,
    bodies: emptyStart.bodies,
    emptyHidden: emptyStart.emptyHidden,
    kickers: emptyStart.decorativeKickers,
    aiIntro: emptyStart.aiIntro,
  });
  if (emptyStart.nodes !== 0 || emptyStart.bodies !== '0' || emptyStart.emptyHidden) {
    throw new Error('startup should begin with an empty scene');
  }
  if (!emptyStart.emptyText.includes('从一段建模脚本开始')) {
    throw new Error(`unexpected empty state copy: ${emptyStart.emptyText}`);
  }
  if (/OCCT|OpenCascade|DeepSeek|DSH|VTK/i.test(emptyStart.pageText)) {
    throw new Error('product names are still visible in the interface');
  }
  if (emptyStart.decorativeKickers.length > 0) {
    throw new Error(`decorative panel kickers are still visible: ${emptyStart.decorativeKickers}`);
  }
  if (emptyStart.aiIntro) {
    throw new Error('the AI settings intro artwork is still present');
  }
  await page.evaluate(() => window.mcl_web.createSampleNode());
  await page.waitForFunction(
    () =>
      window.mcl_web.getTreeModel().roots().length === 1 &&
      document.querySelector('#stat-bodies')?.textContent === '1',
    null,
    { timeout: 20000 },
  );
  await wait(700);
  const state = await page.evaluate(() => ({
    bodies: document.querySelector('#stat-bodies')?.textContent,
    faces: document.querySelector('#stat-faces')?.textContent,
    treeRows: document.querySelectorAll('#geometry-tree .tree-row').length,
    primitiveRows: document.querySelectorAll('#primitive-list .primitive-row').length,
    treeText: document.querySelector('#geometry-tree')?.innerText ?? '',
    primitiveText: document.querySelector('#primitive-list')?.innerText ?? '',
    emptyHidden: document.querySelector('#empty-state')?.classList.contains('is-hidden'),
    error: document.querySelector('#loading-error')?.textContent ?? '',
    bodyNames: window.mcl_web.getBodies().map((body) => body.info.name),
  }));
  console.log('  scene:', state);
  if (state.error) throw new Error(`loading error: ${state.error}`);
  if (state.bodies !== '1') throw new Error('sample script node did not create one body');
  if (Number(state.faces) < 6) throw new Error('sample bracket topology is missing');
  if (state.treeRows !== 1) throw new Error('sample geometry node is missing from the tree');
  if (state.primitiveRows !== 1) throw new Error('primitive list did not show the sample body');
  if (!state.primitiveText.includes('Bracket')) throw new Error('sample primitive name is missing');
  if (!state.emptyHidden) throw new Error('empty state still visible');
  await page.screenshot({ path: `${OUT}/01-initial-light.png` });
});

await step('merged top toolbar and modeling panels', async () => {
  const state = await page.evaluate(() => ({
    topbar: Boolean(document.querySelector('.topbar')),
    legacyBrand: document.querySelectorAll('.brand, .brand-logo, .kernel-badge, .status-dot')
      .length,
    modes: [...document.querySelectorAll('.topbar [data-mode]')].map((el) => el.dataset.mode),
    views: [...document.querySelectorAll('.topbar [data-view]')].map((el) => el.dataset.view),
    renders: [...document.querySelectorAll('.topbar [data-render]')].map(
      (el) => el.dataset.render,
    ),
    grid: document.querySelectorAll('.topbar #btn-grid').length,
    cube: document.querySelectorAll('.topbar #btn-cube').length,
    lang: document.querySelectorAll('.topbar #btn-lang').length,
    themes: document.querySelectorAll('.topbar [data-theme-mode]').length,
    undo: document.querySelectorAll('.topbar #btn-undo').length,
    redo: document.querySelectorAll('.topbar #btn-redo').length,
    menuTrigger: document.querySelectorAll('.topbar #menu-trigger-file').length,
    uploadInput: document.querySelectorAll('#upload-source').length,
    menuItems: [...document.querySelectorAll('[data-menu-item]')].map(
      (element) => element.dataset.menuItem,
    ),
    menuDisabled: [...document.querySelectorAll('.menu-item')]
      .filter((element) => element.disabled)
      .map((element) => element.dataset.menuItem),
    historyDisabled:
      document.querySelector('#btn-undo')?.disabled === true &&
      document.querySelector('#btn-redo')?.disabled === true,
    treePanel: Boolean(document.querySelector('#geometry-tree')),
    primitivePanel: Boolean(document.querySelector('#primitive-list')),
    pickPanel: Boolean(document.querySelector('#pick-tree')),
    featurePanel: Boolean(document.querySelector('#feature-tree')),
    settingsPanel: Boolean(document.querySelector('#pm-service-list')),
    autoExecuteSwitch: Boolean(document.querySelector('#pm-auto-execute')),
    leftTabs: [...document.querySelectorAll('#dock-left [data-dock-tab]')].map(
      (element) => element.dataset.dockTab,
    ),
    rightTabs: [...document.querySelectorAll('#dock-right [data-dock-tab]')].map(
      (element) => element.dataset.dockTab,
    ),
    activeLeft: document.querySelector('#dock-left .dock-tab.is-active')?.dataset.dockTab,
    visibleLeft: [...document.querySelectorAll('#dock-left .dock-panel')]
      .filter((element) => !element.hidden)
      .map((element) => element.dataset.panelId),
    createPanel: document.querySelectorAll('#btn-box, #btn-cylinder, .create-grid').length,
    categories: [...document.querySelectorAll('#pick-tree [data-category]')].map((el) => [
      el.dataset.category,
      el.querySelector('.pick-cat-label')?.textContent,
    ]),
    buttonsOut: (() => {
      const bar = document.querySelector('.topbar');
      const bounds = bar.getBoundingClientRect();
      return [...bar.querySelectorAll('button')].filter((button) => {
        const rect = button.getBoundingClientRect();
        // Menu entries only exist inside a closed (hidden) dropdown.
        if (rect.width === 0 && rect.height === 0) return false;
        return rect.left < bounds.left || rect.right > bounds.right;
      }).length;
    })(),
  }));
  console.log('  toolbar:', state);
  if (!state.topbar) throw new Error('top toolbar is missing');
  if (state.legacyBrand) throw new Error('removed brand/status still present');
  if (state.modes.join() !== 'mixed,vertex,edge,wire,face,shell,body') {
    throw new Error('pick modes are missing from the toolbar');
  }
  if (state.views.join() !== 'iso,front,back,left,right,top,bottom') {
    throw new Error('view buttons are missing from the toolbar');
  }
  if (state.renders.join() !== 'solid,wireframe,triangles,no-edges') {
    throw new Error('display modes are missing from the toolbar');
  }
  if (state.grid !== 1) throw new Error('grid toggle is missing from the toolbar');
  if (state.cube !== 1) throw new Error('view cube toggle is missing from the toolbar');
  if (state.lang !== 1) throw new Error('language switch is missing from the toolbar');
  if (state.themes !== 3) throw new Error('theme switch is not inside the toolbar');
  if (state.undo !== 1 || state.redo !== 1) {
    throw new Error('undo/redo buttons are missing from the toolbar');
  }
  if (!state.historyDisabled) throw new Error('undo/redo should start disabled');
  if (state.menuTrigger !== 1) throw new Error('File menu is missing from the toolbar');
  if (state.uploadInput !== 1) throw new Error('hidden source upload input is missing');
  if (
    state.menuItems.join() !==
    'upload-source,upload-reference,upload-three-model,upload-vtk-model,upload-three-scene,download-source,export-step,export-brep,export-iges,export-stl,export-scene,import-scene,import-pm-tree,export-pm-folder,export-pm-all'
  ) {
    throw new Error(`unexpected File menu items: ${state.menuItems.join()}`);
  }
  if (state.menuDisabled.join() !== 'export-pm-folder') {
    throw new Error(`unexpected disabled File menu items: ${state.menuDisabled.join()}`);
  }
  if (!state.treePanel || !state.primitivePanel || !state.pickPanel) {
    throw new Error('geometry tree, primitive list or pick tree panel is missing');
  }
  if (!state.featurePanel) throw new Error('parametric model tree panel is missing');
  if (!state.settingsPanel) throw new Error('PM service settings panel is missing');
  if (!state.autoExecuteSwitch) throw new Error('PM auto-execute switch is missing');
  if (state.leftTabs.join() !== 'geometry,primitives,pm-services,workspace,settings,assistant-settings') {
    throw new Error(`unexpected left dock tabs: ${state.leftTabs.join()}`);
  }
  if (state.rightTabs.join() !== 'inspector,pm-quick-edit,features,vtk-visualization,assistant') {
    throw new Error(`unexpected right dock tabs: ${state.rightTabs.join()}`);
  }
  if (state.activeLeft !== 'geometry') throw new Error('left dock should start on the tree tab');
  if (state.visibleLeft.join() !== 'geometry') {
    throw new Error(`inactive dock panels are visible: ${state.visibleLeft.join()}`);
  }
  if (state.createPanel !== 0) throw new Error('legacy create-geometry panel is still present');
  if (state.categories.map(([mode]) => mode).join() !== 'vertex,edge,wire,face,shell,body') {
    throw new Error('pick tree categories are not in the expected order');
  }
  if (state.categories.map(([, label]) => label).join() !== '点,边,框,面,壳,体') {
    throw new Error('pick tree category labels are not Chinese');
  }
  if (state.buttonsOut) throw new Error('toolbar overflows the viewport at 1440 px');
});

await step('toolbar view dropdown and collapse handle', async () => {
  await page.click('#btn-view-mode');
  const openMenu = await page.evaluate(() => ({
    open: window.mcl_web.isViewMenuOpen(),
    expanded: document.querySelector('#btn-view-mode')?.getAttribute('aria-expanded'),
    items: [...document.querySelectorAll('#view-menu [data-view]')].map((item) => ({
      view: item.dataset.view,
      role: item.getAttribute('role'),
      checked: item.getAttribute('aria-checked'),
    })),
  }));
  if (!openMenu.open || openMenu.expanded !== 'true') {
    throw new Error('the view dropdown did not open');
  }
  if (openMenu.items.length !== 7 || openMenu.items.some((item) => item.role !== 'menuitemradio')) {
    throw new Error(`view menu entries are wrong: ${JSON.stringify(openMenu.items)}`);
  }
  await page.click('[data-view="front"]');
  await wait(620);
  const selected = await page.evaluate(() => ({
    open: window.mcl_web.isViewMenuOpen(),
    label: document.querySelector('#view-mode-label')?.textContent,
    active: [...document.querySelectorAll('#view-menu [data-view].is-active')].map(
      (item) => item.dataset.view,
    ),
    checked: document.querySelector('[data-view="front"]')?.getAttribute('aria-checked'),
  }));
  if (selected.open || selected.label !== '前' || selected.active.join() !== 'front') {
    throw new Error(`view dropdown selection is wrong: ${JSON.stringify(selected)}`);
  }
  if (selected.checked !== 'true') throw new Error('selected view is not marked checked');
  await selectView('iso');

  await page.click('#btn-topbar-toggle');
  await wait(420);
  const collapsed = await page.evaluate(() => {
    const topbar = document.querySelector('#topbar');
    return {
      open: window.mcl_web.isTopbarOpen(),
      collapsed: topbar?.classList.contains('is-collapsed'),
      inert: topbar?.inert,
      ariaHidden: topbar?.getAttribute('aria-hidden'),
      expanded: document.querySelector('#btn-topbar-toggle')?.getAttribute('aria-expanded'),
      stored: localStorage.getItem('mcl_web_topbar_open'),
      dataset: document.documentElement.dataset.topbar,
      opacity: getComputedStyle(topbar).opacity,
    };
  });
  console.log('  collapsed toolbar:', collapsed);
  if (
    collapsed.open ||
    !collapsed.collapsed ||
    !collapsed.inert ||
    collapsed.ariaHidden !== 'true' ||
    collapsed.expanded !== 'false' ||
    collapsed.stored !== '0' ||
    collapsed.dataset !== 'closed' ||
    Number(collapsed.opacity) > 0.01
  ) {
    throw new Error(`toolbar did not collapse: ${JSON.stringify(collapsed)}`);
  }
  await page.click('#btn-topbar-toggle');
  await wait(650);
  const expanded = await page.evaluate(() => ({
    open: window.mcl_web.isTopbarOpen(),
    collapsed: document.querySelector('#topbar')?.classList.contains('is-collapsed'),
    stored: localStorage.getItem('mcl_web_topbar_open'),
    opacity: getComputedStyle(document.querySelector('#topbar')).opacity,
  }));
  if (!expanded.open || expanded.collapsed || expanded.stored !== '1' || Number(expanded.opacity) < 0.9) {
    throw new Error(`toolbar did not expand: ${JSON.stringify(expanded)}`);
  }
});

await step('dock panels are tabs and the active tab is remembered', async () => {
  const tabState = () =>
    page.evaluate(() => {
      const active = document.querySelector('#dock-left .dock-tab.is-active');
      let stored = null;
      try {
        stored = JSON.parse(localStorage.getItem('mcl_web_dock_tabs') ?? 'null');
      } catch {
        stored = null;
      }
      return {
        active: active?.dataset.dockTab ?? null,
        selected: [...document.querySelectorAll('#dock-left [data-dock-tab]')].map((element) => [
          element.dataset.dockTab,
          element.getAttribute('aria-selected'),
        ]),
        visible: [...document.querySelectorAll('#dock-left .dock-panel')]
          .filter((element) => !element.hidden)
          .map((element) => element.dataset.panelId),
        stored,
      };
    });

  const initial = await tabState();
  console.log('  tabs:', initial);
  if (initial.active !== 'geometry') throw new Error('left dock does not start on the tree');
  if (initial.visible.join() !== 'geometry') {
    throw new Error(`only the active tab should be visible: ${initial.visible.join()}`);
  }

  const relocated = await page.evaluate(() => {
    const actions = document.querySelector('[data-panel-id="geometry"] .tree-actions');
    return {
      treeButtonIds: [...(actions?.querySelectorAll('button') ?? [])].map(
        (button) => button.id,
      ),
      treeButtonRows: [...(actions?.querySelectorAll('button') ?? [])].map((button) =>
        Math.round(button.getBoundingClientRect().top),
      ),
      addPmLabel:
        actions?.querySelector('#btn-add-pm')?.getAttribute('aria-label') ?? '',
      actionLabels: [...(actions?.querySelectorAll('button') ?? [])].map((button) =>
        button.textContent?.trim() ?? '',
      ),
      actionTips: [...(actions?.querySelectorAll('button') ?? [])].map(
        (button) => button.dataset.tip ?? '',
      ),
      addPmInTree: Boolean(actions?.querySelector('#btn-add-pm')),
      experimentalPanelGone: !document.querySelector('[data-panel-id="experimental"]'),
      experimentalButtonGone: !document.querySelector('#btn-experimental-add-pm'),
      sceneInBottomRight: Boolean(
        document.querySelector(
          '#dock-bottom [data-dock-group="secondary"] [data-panel-id="scene"]',
        ),
      ),
      logsInBottomRight: Boolean(
        document.querySelector(
          '#dock-bottom [data-dock-group="secondary"] [data-panel-id="logs"]',
        ),
      ),
      bottomLeftQuickPlaceholder: Boolean(
        document.querySelector(
          '#dock-bottom [data-dock-group="main"] [data-dock-empty]:not([hidden])',
        ),
      ),
      picksInBottomRight: Boolean(
        document.querySelector(
          '#dock-bottom [data-dock-group="secondary"] [data-panel-id="picks"]',
        ),
      ),
      resultsInBottomRight: Boolean(
        document.querySelector(
          '#dock-bottom [data-dock-group="secondary"] [data-panel-id="pm-results"]',
        ),
      ),
    };
  });
  console.log('  relocated panels:', relocated);
  if (
    relocated.treeButtonIds.join() !==
    'btn-new-folder,btn-new-node,btn-new-pm,btn-add-pm,btn-new-sketch,btn-load-workspace'
  ) {
    throw new Error(`unexpected geometry tree actions: ${relocated.treeButtonIds.join()}`);
  }
  const [folderRow, geometryRow, pmRow, addPmRow, sketchRow, loadRow] =
    relocated.treeButtonRows;
  if (
    folderRow !== geometryRow ||
    geometryRow !== pmRow ||
    addPmRow !== sketchRow ||
    sketchRow !== loadRow ||
    folderRow === addPmRow
  ) {
    throw new Error(
      `unexpected geometry tree action rows: ${relocated.treeButtonRows.join()}`,
    );
  }
  if (relocated.actionLabels.some((label) => label !== '')) {
    throw new Error('geometry tree actions should be icon-only');
  }
  if (relocated.actionTips.some((tip) => !tip.trim())) {
    throw new Error('geometry tree actions are missing tooltips');
  }
  if (!relocated.addPmInTree || !relocated.addPmLabel.includes('添加 PM')) {
    throw new Error('the Add PM button did not move into the geometry tree toolbar');
  }
  if (!relocated.experimentalPanelGone || !relocated.experimentalButtonGone) {
    throw new Error('the experimental panel should be removed after moving Add PM');
  }
  if (!relocated.sceneInBottomRight || !relocated.logsInBottomRight) {
    throw new Error('the log and scene panels did not move to the bottom-right group');
  }
  if (!relocated.picksInBottomRight || !relocated.resultsInBottomRight) {
    throw new Error('picks/results panels did not move to the bottom-right group');
  }
  if (!relocated.bottomLeftQuickPlaceholder) {
    throw new Error('the bottom-left PM quick-add placeholder is not visible');
  }

  await activateDockTab('primitives');
  let state = await tabState();
  if (state.active !== 'primitives' || state.visible.join() !== 'primitives') {
    throw new Error('clicking the primitives tab did not switch the left dock');
  }
  if (state.stored?.left !== 'primitives') throw new Error('active dock tab was not persisted');
  if (state.selected.some(([, selected]) => selected !== 'true' && selected !== 'false')) {
    throw new Error('dock tabs are missing aria-selected');
  }

  await activateDockTab('settings');
  state = await tabState();
  if (state.active !== 'settings' || state.visible.join() !== 'settings') {
    throw new Error('clicking the settings tab did not switch the left dock');
  }

  await page.focus('[data-dock-tab="settings"]');
  await page.keyboard.press('ArrowLeft');
  await wait(120);
  state = await tabState();
  if (state.active !== 'workspace') {
    throw new Error(`arrow keys did not move between tabs: ${state.active}`);
  }

  // Picks now live in the bottom-right group; activating them must not switch
  // the left dock.
  await activateDockTab('picks');
  await wait(120);
  const picksMoved = await page.evaluate(() => {
    let stored = null;
    try {
      stored = JSON.parse(localStorage.getItem('mcl_web_dock_tabs') ?? 'null');
    } catch {
      stored = null;
    }
    return {
      bottomActive:
        document.querySelector(
          '#dock-bottom [data-dock-group="secondary"] .dock-tab.is-active',
        )?.dataset.dockTab ?? null,
      secondary: window.mcl_web.getDocks().getActivePanel('bottom', 'secondary')?.id ?? null,
      storedSecondary: stored?.['bottom:secondary'] ?? null,
      leftActive:
        document.querySelector('#dock-left .dock-tab.is-active')?.dataset.dockTab ?? null,
    };
  });
  console.log('  picks dock:', picksMoved);
  if (picksMoved.bottomActive !== 'picks' || picksMoved.secondary !== 'picks') {
    throw new Error('picks tab did not activate in the bottom-right group');
  }
  if (picksMoved.storedSecondary !== 'picks') {
    throw new Error('bottom-right active tab was not persisted');
  }
  if (picksMoved.leftActive !== 'workspace') {
    throw new Error('activating picks moved the left dock');
  }

  await activateDockTab('geometry');
  state = await tabState();
  if (state.active !== 'geometry' || state.stored?.left !== 'geometry') {
    throw new Error('returning to the tree tab failed');
  }
});

await step('resizable left, right and bottom sidebars', async () => {
  const dockState = () =>
    page.evaluate(() => {
      const rect = (selector) => {
        const box = document.querySelector(selector).getBoundingClientRect();
        return {
          left: box.left,
          right: box.right,
          top: box.top,
          bottom: box.bottom,
          width: box.width,
          height: box.height,
        };
      };
      const parse = (key) => {
        try {
          return JSON.parse(localStorage.getItem(key) ?? 'null');
        } catch {
          return null;
        }
      };
      const side = (name) => document.querySelector(`#dock-${name}`);
      const stack = (name) => document.querySelector(`#dock-${name} .dock-stack`);
      const toggle = (name) => document.querySelector(`#dock-${name} .dock-toggle`);
      return {
        left: rect('#dock-left'),
        right: rect('#dock-right'),
        bottom: rect('#dock-bottom'),
        handles: document.querySelectorAll('.dock-resizer').length,
        toggles: document.querySelectorAll('.dock-toggle').length,
        bottomTabs: [...document.querySelectorAll('#dock-bottom [data-dock-tab]')].map(
          (element) => element.dataset.dockTab,
        ),
        bottomActive:
          document.querySelector('#dock-bottom .dock-tab.is-active')?.dataset.dockTab ??
          null,
        bottomGroups: [...document.querySelectorAll('#dock-bottom .dock-group')].map(
          (group) => ({
            id: group.dataset.dockGroup,
            width: group.getBoundingClientRect().width,
            tabs: [...group.querySelectorAll('[data-dock-tab]')].map(
              (element) => element.dataset.dockTab,
            ),
            active: group.querySelector('.dock-tab.is-active')?.dataset.dockTab ?? null,
            emptyVisible: Boolean(group.querySelector('[data-dock-empty]:not([hidden])')),
          }),
        ),
        groupResizers: document.querySelectorAll('#dock-bottom .dock-group-resizer').length,
        bottomSplit: window.mcl_web.getDocks().getGroupSplit('bottom'),
        storedSplit: Number(localStorage.getItem('mcl_web_dock_split')),
        collapsed: {
          left: side('left').classList.contains('is-collapsed'),
          right: side('right').classList.contains('is-collapsed'),
          bottom: side('bottom').classList.contains('is-collapsed'),
        },
        inert: {
          left: stack('left').hasAttribute('inert'),
          right: stack('right').hasAttribute('inert'),
          bottom: stack('bottom').hasAttribute('inert'),
        },
        expanded: {
          left: toggle('left').getAttribute('aria-expanded'),
          right: toggle('right').getAttribute('aria-expanded'),
          bottom: toggle('bottom').getAttribute('aria-expanded'),
        },
        leftStackOpacity: Number(getComputedStyle(stack('left')).opacity),
        viewport: { width: window.innerWidth, height: window.innerHeight },
        gizmoRight: rect('.gizmo-stack').right,
        leftBottom: rect('#dock-left').bottom,
        stored: parse('mcl_web_docks'),
        storedOpen: parse('mcl_web_docks_open'),
      };
    });
  const dragHandle = async (selector, dx, dy) => {
    const box = await page.locator(selector).boundingBox();
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 8 });
    await page.mouse.up();
    await wait(180);
  };

  const initial = await dockState();
  console.log('  docks:', initial);
  if (initial.handles !== 3) throw new Error('expected one resize handle per dock');
  if (initial.toggles !== 3) throw new Error('expected one drawer button per dock');
  if (!initial.bottomTabs.includes('logs')) {
    throw new Error(`bottom dock is missing the log panel: ${initial.bottomTabs.join()}`);
  }
  if (initial.bottomActive !== 'picks') {
    throw new Error(`unexpected bottom dock active tab: ${initial.bottomActive}`);
  }
  if (
    Math.abs(initial.bottom.left - 22) > 2 ||
    Math.abs(initial.bottom.right - (initial.viewport.width - 22)) > 2
  ) {
    throw new Error('bottom dock does not span the full window width');
  }
  if (initial.bottomGroups.length !== 2) {
    throw new Error(`bottom dock should split into two groups: ${initial.bottomGroups.length}`);
  }
  const quickGroup = initial.bottomGroups.find((group) => group.id === 'main');
  const dataGroup = initial.bottomGroups.find((group) => group.id === 'secondary');
  if (!quickGroup || quickGroup.tabs.length !== 0 || quickGroup.active !== null) {
    throw new Error(
      `the bottom-left group should start empty until PM definitions load: ${quickGroup?.tabs.join()}`,
    );
  }
  if (!quickGroup.emptyVisible) {
    throw new Error('the empty PM quick-add group should show its placeholder');
  }
  if (
    !dataGroup ||
    dataGroup.tabs.join() !== 'logs,scene,picks,pm-results' ||
    dataGroup.active !== 'picks'
  ) {
    throw new Error(
      `the bottom-right group should own logs, scene, picks and results: ${dataGroup?.tabs.join()}`,
    );
  }
  if (dataGroup.emptyVisible) {
    throw new Error('right bottom placeholder should be hidden once panels exist');
  }
  if (initial.left.width < 200 || initial.right.width < 200) {
    throw new Error('side docks are missing their default widths');
  }
  if (initial.collapsed.left || initial.collapsed.right || initial.collapsed.bottom) {
    throw new Error('sidebars should start expanded');
  }

  // Both bottom groups accept additional tabs at runtime.
  const splitGroups = await page.evaluate(() => {
    const docks = window.mcl_web.getDocks();
    const mainExtra = window.mcl_web.registerDockPanel({
      id: 'smoke-main-extra',
      side: 'bottom',
      group: 'main',
      title: '附加视图',
    });
    const mainTabs = [
      ...document.querySelectorAll('#dock-bottom [data-dock-group="main"] [data-dock-tab]'),
    ].map((element) => element.dataset.dockTab);
    const mainActive = docks.getActivePanel('bottom', 'main')?.id ?? null;
    const mainPlaceholderHidden = document.querySelector(
      '#dock-bottom [data-dock-group="main"] [data-dock-empty]',
    ).hidden;
    mainExtra.remove();
    const mainAfter = {
      active: docks.getActivePanel('bottom', 'main')?.id ?? null,
      placeholderVisible:
        !document.querySelector(
          '#dock-bottom [data-dock-group="main"] [data-dock-empty]',
        ).hidden,
    };

    const secondaryPanel = window.mcl_web.registerDockPanel({
      id: 'smoke-secondary',
      side: 'bottom',
      group: 'secondary',
      title: '扩展面板',
    });
    const secondary = {
      tabs: [
        ...document.querySelectorAll(
          '#dock-bottom [data-dock-group="secondary"] [data-dock-tab]',
        ),
      ].map((element) => element.dataset.dockTab),
      active: docks.getActivePanel('bottom', 'secondary')?.id ?? null,
      placeholderHidden: document.querySelector(
        '#dock-bottom [data-dock-group="secondary"] [data-dock-empty]',
      ).hidden,
    };
    secondaryPanel.remove();
    const after = {
      active: docks.getActivePanel('bottom', 'secondary')?.id ?? null,
      placeholderVisible:
        !document.querySelector(
          '#dock-bottom [data-dock-group="secondary"] [data-dock-empty]',
        ).hidden,
      mainActive: docks.getActivePanel('bottom', 'main')?.id ?? null,
    };
    return { mainTabs, mainActive, mainPlaceholderHidden, mainAfter, secondary, after };
  });
  console.log('  split groups:', splitGroups);
  if (splitGroups.mainTabs.join() !== 'smoke-main-extra') {
    throw new Error(`left bottom group did not accept another tab: ${splitGroups.mainTabs}`);
  }
  if (splitGroups.mainActive !== 'smoke-main-extra') {
    throw new Error('registering the first quick-add tab did not activate it');
  }
  if (!splitGroups.mainPlaceholderHidden) {
    throw new Error('left bottom placeholder did not hide behind the new tab');
  }
  if (splitGroups.mainAfter.active !== null || !splitGroups.mainAfter.placeholderVisible) {
    throw new Error('removing the only quick-add tab did not restore its placeholder');
  }
  if (
    splitGroups.secondary.tabs.join() !== 'logs,scene,picks,pm-results,smoke-secondary'
  ) {
    throw new Error(`right bottom group did not accept a tab: ${splitGroups.secondary.tabs}`);
  }
  if (splitGroups.secondary.active !== 'picks') {
    throw new Error('registering a tab beside picks changed the active tab');
  }
  if (!splitGroups.secondary.placeholderHidden) {
    throw new Error('right bottom placeholder did not stay hidden behind the panels');
  }
  if (splitGroups.after.active !== 'picks' || splitGroups.after.placeholderVisible) {
    throw new Error('removing the temporary tab did not restore the picks tab');
  }
  if (splitGroups.after.mainActive !== null) {
    throw new Error('the left bottom group should stay empty after the temporary tab');
  }

  // The bottom dock's two groups are separated by a draggable splitter that
  // changes their width ratio (and persists it).
  const mainGroup = initial.bottomGroups.find((group) => group.id === 'main');
  const secondaryGroup = initial.bottomGroups.find((group) => group.id === 'secondary');
  if (initial.groupResizers !== 1) {
    throw new Error('expected one splitter between the bottom dock groups');
  }
  if (Math.abs(mainGroup.width - secondaryGroup.width) > 24) {
    throw new Error('bottom groups should start evenly split');
  }
  if (Math.abs(initial.bottomSplit - 0.5) > 0.02) {
    throw new Error(`unexpected initial bottom split: ${initial.bottomSplit}`);
  }

  await dragHandle('#dock-bottom .dock-group-resizer', 120, 0);
  const splitState = await dockState();
  const splitMain = splitState.bottomGroups.find((group) => group.id === 'main');
  const splitSecondary = splitState.bottomGroups.find((group) => group.id === 'secondary');
  console.log('  bottom split:', {
    main: Math.round(splitMain.width),
    secondary: Math.round(splitSecondary.width),
    split: splitState.bottomSplit,
    stored: splitState.storedSplit,
  });
  if (splitMain.width < mainGroup.width + 80) {
    throw new Error('dragging the splitter did not widen the left bottom group');
  }
  if (splitSecondary.width > secondaryGroup.width - 80) {
    throw new Error('dragging the splitter did not shrink the right bottom group');
  }
  if (splitState.bottomSplit <= 0.55 || splitState.storedSplit !== splitState.bottomSplit) {
    throw new Error('the bottom split ratio was not persisted');
  }

  const splitterBox = await page.locator('#dock-bottom .dock-group-resizer').boundingBox();
  await page.mouse.dblclick(
    splitterBox.x + splitterBox.width / 2,
    splitterBox.y + splitterBox.height / 2,
  );
  await wait(180);
  const resetSplit = await dockState();
  if (Math.abs(resetSplit.bottomSplit - 0.5) > 0.02) {
    throw new Error('double-click did not reset the bottom splitter');
  }
  await page.focus('#dock-bottom .dock-group-resizer');
  await page.keyboard.press('ArrowRight');
  await wait(120);
  const keySplit = await dockState();
  if (keySplit.bottomSplit <= 0.5) {
    throw new Error('arrow keys did not move the bottom splitter');
  }
  if (keySplit.bottomGroups.find((group) => group.id === 'main').width <= mainGroup.width) {
    throw new Error('keyboard split adjustment did not resize the groups');
  }
  await page.evaluate(() => window.mcl_web.getDocks().resetGroupSplit('bottom'));
  await wait(120);

  await dragHandle('#dock-left .dock-resizer', 60, 0);
  let state = await dockState();
  if (state.left.width < initial.left.width + 40) {
    throw new Error('dragging the left handle did not widen the left sidebar');
  }
  if (state.stored?.left !== Math.round(state.left.width)) {
    throw new Error('left sidebar width was not persisted');
  }

  await dragHandle('#dock-right .dock-resizer', -50, 0);
  state = await dockState();
  if (state.right.width < initial.right.width + 30) {
    throw new Error('dragging the right handle did not widen the right sidebar');
  }
  if (state.stored?.right !== Math.round(state.right.width)) {
    throw new Error('right sidebar width was not persisted');
  }

  await dragHandle('#dock-bottom .dock-resizer', 0, -70);
  state = await dockState();
  if (state.bottom.height < initial.bottom.height + 40) {
    throw new Error('dragging the top handle did not raise the bottom sidebar');
  }
  if (state.stored?.bottom !== Math.round(state.bottom.height)) {
    throw new Error('bottom sidebar height was not persisted');
  }

  // Double-click resets a dock to the stylesheet default.
  const leftHandle = await page.locator('#dock-left .dock-resizer').boundingBox();
  await page.mouse.dblclick(
    leftHandle.x + leftHandle.width / 2,
    leftHandle.y + leftHandle.height / 2,
  );
  await wait(200);
  state = await dockState();
  if (Math.abs(state.left.width - initial.left.width) > 2) {
    throw new Error('double-click did not reset the left sidebar width');
  }

  await page.evaluate(() => {
    const docks = window.mcl_web.getDocks();
    for (const side of ['right', 'bottom']) docks.resetSize(side);
  });
  await wait(200);
  const reset = await dockState();
  if (Math.abs(reset.right.width - initial.right.width) > 2) {
    throw new Error('right sidebar did not reset to its default width');
  }
  if (Math.abs(reset.bottom.height - initial.bottom.height) > 2) {
    throw new Error('bottom sidebar did not reset to its default height');
  }
  if (reset.stored && Object.keys(reset.stored).length > 0) {
    throw new Error('reset sidebar sizes are still persisted');
  }

  // Edge buttons retract and restore each sidebar as a whole. Wait for the
  // CSS transition to settle instead of relying on wall-clock timing.
  const waitForDrawer = async (side, open) => {
    await page.waitForFunction(
      ({ side: name, open: shouldOpen }) => {
        const dock = document.querySelector(`#dock-${name}`);
        const stack = document.querySelector(`#dock-${name} .dock-stack`);
        const opacity = Number(getComputedStyle(stack).opacity);
        return (
          dock.classList.contains('is-collapsed') === !shouldOpen &&
          (shouldOpen ? opacity > 0.95 : opacity < 0.05)
        );
      },
      { side, open },
      { timeout: 5000 },
    );
  };

  try {
    await page.locator('#dock-left .dock-toggle').click();
    await waitForDrawer('left', false);
    state = await dockState();
    if (!state.collapsed.left) throw new Error('left drawer button did not retract the sidebar');
    if (!state.inert.left) throw new Error('retracted left sidebar is still focusable');
    if (state.expanded.left !== 'false') throw new Error('left drawer button did not update aria-expanded');
    if (state.storedOpen?.left !== false) throw new Error('left sidebar open state was not persisted');
    if (
      Math.abs(state.bottom.left - reset.bottom.left) > 2 ||
      Math.abs(state.bottom.right - reset.bottom.right) > 2
    ) {
      throw new Error('collapsing the left sidebar should not move the full-width bottom dock');
    }

    await page.locator('#dock-left .dock-toggle').click();
    await waitForDrawer('left', true);
    state = await dockState();
    if (state.collapsed.left) throw new Error('left drawer button did not restore the sidebar');
    if (state.inert.left) throw new Error('restored left sidebar is still inert');
    if (state.expanded.left !== 'true') throw new Error('left drawer button did not restore aria-expanded');
    if (Math.abs(state.bottom.left - reset.bottom.left) > 2) {
      throw new Error('bottom dock moved after the left sidebar reopened');
    }

    const gizmoRightOpen = state.gizmoRight;
    await page.locator('#dock-right .dock-toggle').click();
    await waitForDrawer('right', false);
    state = await dockState();
    if (!state.collapsed.right) throw new Error('right drawer button did not retract the sidebar');
    if (state.storedOpen?.right !== false) throw new Error('right sidebar open state was not persisted');
    if (Math.abs(state.gizmoRight - (state.viewport.width - 38)) > 2) {
      throw new Error('gizmo did not follow the retracted right sidebar');
    }

    await page.locator('#dock-right .dock-toggle').click();
    await waitForDrawer('right', true);
    state = await dockState();
    if (state.collapsed.right) throw new Error('right drawer button did not restore the sidebar');
    if (Math.abs(state.gizmoRight - gizmoRightOpen) > 2) {
      throw new Error('gizmo did not return with the right sidebar');
    }

    const leftBottomOpen = state.leftBottom;
    await page.locator('#dock-bottom .dock-toggle').click();
    await waitForDrawer('bottom', false);
    state = await dockState();
    if (!state.collapsed.bottom) throw new Error('bottom drawer button did not retract the sidebar');
    if (state.storedOpen?.bottom !== false) throw new Error('bottom sidebar open state was not persisted');
    if (Math.abs(state.leftBottom - (state.viewport.height - 18)) > 2) {
      throw new Error('side sidebars did not extend after the bottom sidebar retracted');
    }

    await page.locator('#dock-bottom .dock-toggle').click();
    await waitForDrawer('bottom', true);
    state = await dockState();
    if (state.collapsed.bottom) throw new Error('bottom drawer button did not restore the sidebar');
    if (Math.abs(state.leftBottom - leftBottomOpen) > 2) {
      throw new Error('side sidebars did not return with the bottom sidebar');
    }
  } finally {
    // A failing assertion must not leave later steps with a hidden sidebar.
    await page.evaluate(() => {
      const docks = window.mcl_web.getDocks();
      for (const side of ['left', 'right', 'bottom']) docks.setOpen(side, true);
    });
  }
});


await step('dock tabs detach into movable floating panels and dock back', async () => {
  await page.evaluate(() => window.mcl_web.getDocks().activatePanel('scene'));
  await wait(180);
  const tab = page.locator('#dock-bottom [data-dock-tab="scene"]');
  const tabBox = await tab.boundingBox();
  if (!tabBox) throw new Error('scene tab is not visible');
  await page.mouse.move(tabBox.x + tabBox.width / 2, tabBox.y + tabBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(
    tabBox.x + tabBox.width / 2 + 150,
    tabBox.y + tabBox.height / 2 - 80,
    { steps: 8 },
  );
  await page.mouse.up();
  await page.waitForFunction(
    () => window.mcl_web.getDocks().isPanelFloating('scene'),
    null,
    { timeout: 5000 },
  );
  const floated = await page.evaluate(() => {
    const host = document.querySelector('#dock-float-scene');
    const panel = window.mcl_web.getDocks().getPanel('scene');
    const rect = host?.getBoundingClientRect();
    return {
      floating: window.mcl_web.getDocks().isPanelFloating('scene'),
      tabInDock: Boolean(document.querySelector('#dock-bottom [data-dock-tab="scene"]')),
      host: Boolean(host),
      resize: host ? getComputedStyle(host).resize : '',
      title: host?.querySelector('.dock-float-title')?.textContent,
      panelInFloat: panel?.element.parentElement?.classList.contains('dock-float-body') ?? false,
      rect: rect ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height } : null,
      stored: localStorage.getItem('mcl_web_dock_floats') ?? '',
      active: window.mcl_web.getDocks().getActivePanel('bottom', 'secondary')?.id ?? null,
    };
  });
  console.log('  floating scene:', floated);
  if (
    !floated.floating ||
    floated.tabInDock ||
    !floated.host ||
    floated.resize !== 'both' ||
    floated.title !== '场景' ||
    !floated.panelInFloat ||
    !floated.stored.includes('"scene"') ||
    floated.active === 'scene'
  ) {
    throw new Error(`scene panel did not float correctly: ${JSON.stringify(floated)}`);
  }
  if (!floated.rect || floated.rect.width < 200 || floated.rect.height < 150) {
    throw new Error(`floating panel has no usable size: ${JSON.stringify(floated.rect)}`);
  }

  // The window header is a drag handle.
  const head = page.locator('#dock-float-scene .dock-float-head');
  const headBox = await head.boundingBox();
  if (!headBox) throw new Error('floating panel header is missing');
  await page.mouse.move(headBox.x + 28, headBox.y + headBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(headBox.x + 108, headBox.y + headBox.height / 2 + 55, {
    steps: 8,
  });
  await page.mouse.up();
  await wait(180);
  const moved = await page.evaluate(() => {
    const rect = document.querySelector('#dock-float-scene')?.getBoundingClientRect();
    return rect ? { left: rect.left, top: rect.top } : null;
  });
  if (
    !moved ||
    Math.abs(moved.left - floated.rect.left) < 30 ||
    Math.abs(moved.top - floated.rect.top) < 20
  ) {
    throw new Error(`floating panel did not move: ${JSON.stringify(moved)}`);
  }

  // The bottom-right corner is a native CSS resize grip.
  await page.evaluate(() =>
    window.mcl_web.getDocks().floatPanel('geometry', {
      left: 220,
      top: 150,
      width: 400,
      height: 300,
    }),
  );
  await page.waitForFunction(
    () => window.mcl_web.getDocks().isPanelFloating('geometry'),
    null,
    { timeout: 5000 },
  );
  const beforeResize = await page.evaluate(() => {
    const rect = document.querySelector('#dock-float-geometry')?.getBoundingClientRect();
    return rect ? { width: rect.width, height: rect.height } : null;
  });
  if (!beforeResize) throw new Error('geometry float window is missing');
  const geometryRect = await page
    .locator('#dock-float-geometry')
    .boundingBox();
  if (!geometryRect) throw new Error('geometry float geometry is unavailable');
  await page.mouse.move(
    geometryRect.x + geometryRect.width - 4,
    geometryRect.y + geometryRect.height - 4,
  );
  await page.mouse.down();
  await page.mouse.move(
    geometryRect.x + geometryRect.width + 56,
    geometryRect.y + geometryRect.height + 36,
    { steps: 8 },
  );
  await page.mouse.up();
  await wait(180);
  const afterResize = await page.evaluate(() => {
    const rect = document.querySelector('#dock-float-geometry')?.getBoundingClientRect();
    return rect ? { width: rect.width, height: rect.height } : null;
  });
  console.log('  float resize:', beforeResize, afterResize);
  if (
    !afterResize ||
    afterResize.width < beforeResize.width + 25 ||
    afterResize.height < beforeResize.height + 15
  ) {
    throw new Error(
      `floating panel did not resize: ${JSON.stringify({ beforeResize, afterResize })}`,
    );
  }
  await page.click('#dock-float-geometry .dock-float-dock');
  await page.waitForFunction(
    () => !window.mcl_web.getDocks().isPanelFloating('geometry'),
    null,
    { timeout: 5000 },
  );

  // Other sides use the same mechanism; float and dock them programmatically.
  for (const id of ['geometry', 'inspector']) {
    await page.evaluate((panelId) => window.mcl_web.getDocks().floatPanel(panelId), id);
    await page.waitForFunction(
      (panelId) => window.mcl_web.getDocks().isPanelFloating(panelId),
      id,
      { timeout: 5000 },
    );
    await page.click(`#dock-float-${id} .dock-float-dock`);
    await page.waitForFunction(
      (panelId) => !window.mcl_web.getDocks().isPanelFloating(panelId),
      id,
      { timeout: 5000 },
    );
  }

  await page.click('#dock-float-scene .dock-float-dock');
  await page.waitForFunction(
    () => !window.mcl_web.getDocks().isPanelFloating('scene'),
    null,
    { timeout: 5000 },
  );
  const restored = await page.evaluate(() => ({
    tabInDock: Boolean(document.querySelector('#dock-bottom [data-dock-tab="scene"]')),
    host: Boolean(document.querySelector('#dock-float-scene')),
    active: window.mcl_web.getDocks().getActivePanel('bottom', 'secondary')?.id ?? null,
    stored: localStorage.getItem('mcl_web_dock_floats') ?? '',
    docked: Boolean(document.querySelector('#dock-bottom .dock-panels [data-panel-id="scene"]')),
  }));
  if (
    !restored.tabInDock ||
    restored.host ||
    restored.active !== 'scene' ||
    restored.stored.includes('"scene"') ||
    !restored.docked
  ) {
    throw new Error(`panel did not return to the dock: ${JSON.stringify(restored)}`);
  }
});

await step('log panel shows structured entries, filters and clears with confirmation', async () => {
  const logState = () =>
    page.evaluate(() => {
      const panel = window.mcl_web.getLogPanel();
      const visibleRows = [...document.querySelectorAll('#log-list .log-row')].filter(
        (row) => !row.hidden,
      );
      return {
        entries: panel.getEntries(),
        visible: panel.getVisibleEntries(),
        count: document.querySelector('#log-count')?.textContent ?? '',
        badge:
          document.querySelector('[data-dock-tab="logs"] .dock-tab-badge')?.textContent ?? '',
        badgeHidden: Boolean(
          document.querySelector('[data-dock-tab="logs"] .dock-tab-badge')?.hidden,
        ),
        rows: visibleRows.map((row) => {
          const time = row.querySelector('.log-time');
          const level = row.querySelector('.log-level');
          const message = row.querySelector('.log-message');
          return {
            level: row.dataset.level,
            levelText: row.querySelector('.log-level-text')?.textContent,
            source: row.querySelector('.log-source')?.textContent,
            message: message?.textContent,
            time: time?.textContent,
            datetime: time?.getAttribute('datetime'),
            hasIcon: Boolean(row.querySelector('.log-level .icon svg')),
            timeFont: getComputedStyle(time).fontFamily,
            wrap: getComputedStyle(message).whiteSpace,
            levelColor: getComputedStyle(level).color,
          };
        }),
        emptyHidden: document.querySelector('#log-empty').hidden,
        emptyText: document.querySelector('#log-empty').textContent,
        confirmHidden: document.querySelector('#log-confirm').hidden,
        clearDisabled: document.querySelector('#btn-clear-logs').disabled,
      };
    });

  await activateDockTab('logs');
  await page.evaluate(() => {
    const panel = window.mcl_web.getLogPanel();
    panel.clear();
    panel.debug('test', 'debug message');
    panel.info('test', 'info message');
    panel.warn('test', 'warning message');
    panel.error('test', 'error message\n    at stackFrame (app.js:1:1)');
  });
  await wait(180);

  let state = await logState();
  console.log('  log:', { count: state.count, rows: state.rows.length });
  if (state.entries.length !== 4) throw new Error('log entries were not recorded');
  if (state.rows.length !== 4) {
    throw new Error(`expected 4 visible log rows, got ${state.rows.length}`);
  }
  if (state.count !== '4' || state.badge !== '4') {
    throw new Error(`log count/badge mismatch: ${state.count} / ${state.badge}`);
  }
  const timestampPattern = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3} [+-]\d{2}:\d{2}$/;
  for (const entry of state.entries) {
    if (!timestampPattern.test(entry.time)) {
      throw new Error(`timestamp is missing milliseconds or a zone offset: ${entry.time}`);
    }
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(entry.isoTimestamp)) {
      throw new Error(`invalid ISO timestamp: ${entry.isoTimestamp}`);
    }
    if (entry.source !== 'test') throw new Error('log source field was not kept');
    if (!['debug', 'info', 'warn', 'error'].includes(entry.level)) {
      throw new Error(`unexpected log level: ${entry.level}`);
    }
  }
  const [debugRow, infoRow, warnRow, errorRow] = state.rows;
  if (debugRow.level !== 'debug' || debugRow.levelText !== 'DEBUG') {
    throw new Error('debug row is missing its textual level label');
  }
  if (infoRow.levelText !== 'INFO' || warnRow.levelText !== 'WARN') {
    throw new Error('info/warn rows are missing their textual level labels');
  }
  if (errorRow.levelText !== 'ERROR' || !errorRow.message.includes('\n    at stackFrame')) {
    throw new Error('multi-line error message was truncated');
  }
  if (!state.rows.every((row) => row.hasIcon)) {
    throw new Error('every level should carry an icon as well as a text label');
  }
  if (!state.rows.every((row) => /mono|Consolas/i.test(row.timeFont))) {
    throw new Error('timestamps are not rendered in a monospace font');
  }
  if (state.rows.some((row) => row.wrap !== 'pre-wrap')) {
    throw new Error('log messages do not wrap');
  }
  const rowColors = new Set(state.rows.map((row) => row.levelColor));
  if (rowColors.size !== 4) throw new Error('log levels are not colour-coded');
  // Let the clear toast fade so the screenshot shows only the panel.
  await wait(2900);
  await page.screenshot({ path: `${OUT}/19-log-panel.png` });

  await page.selectOption('#log-level-filter', 'warn');
  await wait(140);
  state = await logState();
  if (state.visible.map((entry) => entry.level).join() !== 'warn,error') {
    throw new Error(`level filter did not hide debug/info: ${state.visible.map((e) => e.level)}`);
  }
  if (state.rows.length !== 2 || state.count !== '2/4') {
    throw new Error(`filtered count is wrong: ${state.count}`);
  }

  await page.fill('#log-filter-text', 'stackFrame');
  await wait(140);
  state = await logState();
  if (state.visible.length !== 1 || state.visible[0].level !== 'error') {
    throw new Error('text filter did not narrow the log to the matching entry');
  }
  await page.fill('#log-filter-text', 'no-such-entry');
  await wait(140);
  state = await logState();
  if (state.emptyHidden || !state.emptyText.includes('没有符合')) {
    throw new Error('filtered-empty state was not shown');
  }

  await page.fill('#log-filter-text', '');
  await page.selectOption('#log-level-filter', 'debug');
  await wait(140);
  state = await logState();
  const lightWarn = state.rows.find((row) => row.level === 'warn')?.levelColor;
  await page.click('[data-theme-mode="dark"]');
  await wait(300);
  const darkState = await logState();
  const darkWarn = darkState.rows.find((row) => row.level === 'warn')?.levelColor;
  if (!lightWarn || !darkWarn || lightWarn === darkWarn) {
    throw new Error('log colours do not adapt to the dark theme');
  }
  await page.screenshot({ path: `${OUT}/20-log-panel-dark.png` });
  await page.click('[data-theme-mode="light"]');
  await wait(300);

  await page.click('#btn-clear-logs');
  await wait(120);
  state = await logState();
  if (state.confirmHidden) throw new Error('clear did not ask for confirmation');
  if (state.entries.length !== 4) throw new Error('confirmation lost log entries');
  await page.click('#log-clear-cancel');
  await wait(120);
  state = await logState();
  if (!state.confirmHidden || state.entries.length !== 4) {
    throw new Error('cancelling the clear confirmation changed the log');
  }

  await page.click('#btn-clear-logs');
  await page.click('#log-clear-confirm');
  await wait(160);
  state = await logState();
  if (state.entries.length !== 0 || state.rows.length !== 0) {
    throw new Error('confirming the clear did not remove every entry');
  }
  if (state.emptyHidden || state.count !== '0' || !state.badgeHidden) {
    throw new Error('cleared log did not reset the empty state and badge');
  }
  if (!state.clearDisabled) throw new Error('clear button stays enabled on an empty log');
});

await step('script editor creates a geometry node', async () => {
  await page.click('#btn-new-node');
  await page.waitForFunction(
    () => document.querySelector('#script-modal')?.classList.contains('is-open'),
    null,
    { timeout: 5000 },
  );
  const editor = await page.evaluate(() => ({
    title: document.querySelector('#script-title')?.textContent,
    highlighted: document.querySelector('#script-highlight')?.textContent ?? '',
    hasTokens: document.querySelectorAll('#script-highlight .tok-keyword, #script-highlight .tok-mcl')
      .length,
    confirm: document.querySelector('#script-confirm-label')?.textContent,
  }));
  console.log('  editor:', editor);
  if (editor.title !== '新建几何节点') throw new Error('editor title is not localized');
  if (!editor.hasTokens) throw new Error('script syntax highlighting did not render');
  if (editor.confirm !== '创建节点') throw new Error('create button label is missing');

  await page.fill('#script-name', '测试块');
  await page.fill(
    '#script-source',
    [
      'const base = mcl.box(40, 40, 20);',
      'const cap = mcl.sphere(12);',
      "return [",
      "  { name: 'Block', shape: base },",
      "  { name: 'Dome', shape: cap },",
      "];",
      '',
    ].join('\n'),
  );
  await page.click('#script-confirm');
  await page.waitForFunction(
    () =>
      !document.querySelector('#script-modal')?.classList.contains('is-open') &&
      document.querySelector('#stat-bodies')?.textContent === '3',
    null,
    { timeout: 30000 },
  );
  await wait(700);

  const state = await page.evaluate(() => ({
    treeRows: document.querySelectorAll('#geometry-tree .tree-row').length,
    primitiveRows: document.querySelectorAll('#primitive-list .primitive-row').length,
    primitiveText: document.querySelector('#primitive-list')?.innerText ?? '',
    inspector: document.querySelector('#inspector')?.innerText ?? '',
    bodies: window.mcl_web.getBodies().map((body) => body.info.name),
  }));
  console.log('  created:', state);
  if (state.treeRows !== 2) throw new Error('new geometry node was not added to the tree');
  if (state.primitiveRows !== 2) throw new Error('primitive list did not show both primitives');
  if (!state.primitiveText.includes('Block') || !state.primitiveText.includes('Dome')) {
    throw new Error('primitive names are missing from the list');
  }
  if (!state.inspector.includes('测试块')) throw new Error('node info is not in the inspector');
  if (state.bodies.join() !== 'Bracket,Block,Dome') {
    throw new Error('script primitives were not registered in order');
  }

  await page.click('#btn-undo');
  await page.waitForFunction(
    () =>
      window.mcl_web.getBodies().map((body) => body.info.name).join() === 'Bracket' &&
      document.querySelectorAll('#geometry-tree .tree-row').length === 1,
    null,
    { timeout: 10000 },
  );
  const undone = await page.evaluate(() => ({
    history: window.mcl_web.getHistoryState(),
    bodies: window.mcl_web.getBodies().map((body) => body.info.name),
    treeText: document.querySelector('#geometry-tree')?.innerText ?? '',
  }));
  console.log('  creation undone:', undone);
  if (undone.history.canUndo || !undone.history.canRedo) {
    throw new Error('history state is wrong after undoing a node creation');
  }
  if (undone.treeText.includes('测试块')) throw new Error('undo did not remove the created node');

  await page.click('#btn-redo');
  await page.waitForFunction(
    () =>
      window.mcl_web.getBodies().map((body) => body.info.name).join() === 'Bracket,Block,Dome' &&
      document.querySelectorAll('#geometry-tree .tree-row').length === 2,
    null,
    { timeout: 10000 },
  );
  const redone = await page.evaluate(() => ({
    history: window.mcl_web.getHistoryState(),
    treeText: document.querySelector('#geometry-tree')?.innerText ?? '',
    primitiveRows: document.querySelectorAll('#primitive-list .primitive-row').length,
  }));
  console.log('  creation redone:', redone.history);
  if (!redone.history.canUndo || redone.history.canRedo) {
    throw new Error('history state is wrong after redoing a node creation');
  }
  if (!redone.treeText.includes('测试块')) throw new Error('redo did not restore the node');
  if (redone.primitiveRows !== 2) throw new Error('redo did not restore the primitive list');
  await page.screenshot({ path: `${OUT}/02-node-created.png` });
});

await step('primitive panel exports single, multiple and compound files', async () => {
  await page.evaluate(() => window.mcl_web.getDocks().activatePanel('primitives'));
  await wait(250);
  const rows = page.locator('#primitive-list .primitive-row');
  if ((await rows.count()) !== 2) throw new Error('expected two primitive rows');
  await rows.nth(0).click();
  await rows.nth(1).click({ modifiers: ['Control'] });
  const selected = await page.evaluate(
    () => document.querySelectorAll('#primitive-list .primitive-row.is-active').length,
  );
  if (selected !== 2) throw new Error('primitive multi-selection did not apply');

  await rows.nth(0).click({ button: 'right' });
  await page.waitForFunction(() => window.mcl_web.isPrimitiveMenuOpen(), null, {
    timeout: 5000,
  });
  const menu = await page.evaluate(() =>
    [...document.querySelectorAll('.context-menu [data-context-item]')].map((item) => ({
      id: item.dataset.contextItem,
      label: item.textContent?.trim(),
      disabled: item.disabled,
    })),
  );
  console.log('  primitive menu:', menu);
  if (
    menu.map((item) => item.id).join() !==
    'primitive-export,primitive-export-compound'
  ) {
    throw new Error(`unexpected primitive context menu: ${JSON.stringify(menu)}`);
  }
  if (menu.some((item) => item.disabled)) {
    throw new Error('both export actions should be enabled for a multi-selection');
  }

  const downloads = [];
  const onDownload = (download) => downloads.push(download);
  page.on('download', onDownload);

  await page.click('.context-menu [data-context-item="primitive-export"]');
  await page.waitForFunction(
    () => window.mcl_web.getExportFormatDialog().isOpen,
    null,
    { timeout: 5000 },
  );
  const formats = await page.evaluate(() =>
    [...document.querySelectorAll('#export-format-dialog [data-export-format]')].map(
      (button) => button.dataset.exportFormat,
    ),
  );
  if (formats.join() !== 'brep,step,iges,stl') {
    throw new Error(`format chooser is incomplete: ${formats.join()}`);
  }
  await page.click('#export-format-dialog [data-export-format="step"]');
  await page.waitForFunction(() => !window.mcl_web.getExportFormatDialog().isOpen, null, {
    timeout: 5000,
  });
  const deadline = Date.now() + 5000;
  while (downloads.length < 2 && Date.now() < deadline) await wait(100);
  if (downloads.length !== 2) {
    throw new Error(`separate export produced ${downloads.length} download(s)`);
  }
  const names = downloads.map((download) => download.suggestedFilename());
  console.log('  primitive downloads:', names);
  if (names.some((name) => !name.endsWith('.step'))) {
    throw new Error(`separate export names are wrong: ${names.join()}`);
  }

  await rows.nth(0).click({ button: 'right' });
  await page.waitForFunction(() => window.mcl_web.isPrimitiveMenuOpen(), null, {
    timeout: 5000,
  });
  await page.click('.context-menu [data-context-item="primitive-export-compound"]');
  await page.waitForFunction(
    () => window.mcl_web.getExportFormatDialog().isOpen,
    null,
    { timeout: 5000 },
  );
  await page.click('#export-format-dialog [data-export-format="brep"]');
  const compoundDeadline = Date.now() + 5000;
  while (downloads.length < 3 && Date.now() < compoundDeadline) await wait(100);
  if (downloads.length !== 3) {
    throw new Error(`compound export produced ${downloads.length - 2} download(s)`);
  }
  const compoundName = downloads[2].suggestedFilename();
  console.log('  compound download:', compoundName);
  if (!compoundName.includes('-compound.brep')) {
    throw new Error(`compound export file name is wrong: ${compoundName}`);
  }
  page.off('download', onDownload);
  await page.evaluate(() => window.mcl_web.getDocks().activatePanel('geometry'));
});

await step('editing a node script reloads its primitives', async () => {
  const id = await nodeIdByName('测试块');
  await nodeRow(id).locator('[data-action="edit"]').click();
  await page.waitForFunction(
    () => document.querySelector('#script-modal')?.classList.contains('is-open'),
    null,
    { timeout: 5000 },
  );
  const title = await page.locator('#script-title').textContent();
  if (title !== '编辑几何节点') throw new Error('edit mode title is missing');

  await page.fill('#script-name', '替换块');
  await page.fill('#script-source', "return [{ name: 'Solo', shape: mcl.box(30, 30, 30) }];\n");
  await page.click('#script-confirm');
  await page.waitForFunction(
    () =>
      !document.querySelector('#script-modal')?.classList.contains('is-open') &&
      document.querySelector('#stat-bodies')?.textContent === '2',
    null,
    { timeout: 30000 },
  );
  await wait(600);

  const state = await page.evaluate(() => ({
    bodies: window.mcl_web.getBodies().map((body) => body.info.name),
    primitiveRows: document.querySelectorAll('#primitive-list .primitive-row').length,
    treeText: document.querySelector('#geometry-tree')?.innerText ?? '',
  }));
  console.log('  edited:', state);
  if (state.bodies.join() !== 'Bracket,Solo') {
    throw new Error('old primitives were not replaced after the script edit');
  }
  if (state.primitiveRows !== 1) throw new Error('primitive list did not follow the edit');
  if (!state.treeText.includes('替换块')) throw new Error('node name was not updated');

  await page.click('#btn-undo');
  await page.waitForFunction(
    () => window.mcl_web.getBodies().map((body) => body.info.name).join() === 'Bracket,Block,Dome',
    null,
    { timeout: 10000 },
  );
  const undone = await page.evaluate((nodeId) => {
    const node = window.mcl_web.getTreeModel().get(nodeId);
    return {
      names: window.mcl_web.getBodies().map((body) => body.info.name),
      nodeName: node?.name ?? null,
      bodyIds: node ? [...node.bodyIds] : [],
      primitiveRows: document.querySelectorAll('#primitive-list .primitive-row').length,
    };
  }, id);
  console.log('  edit undone:', undone);
  if (undone.nodeName !== '测试块') throw new Error('undo did not restore the previous node name');
  if (undone.primitiveRows !== 2) throw new Error('undo did not restore the previous primitives');

  await page.click('#btn-redo');
  await page.waitForFunction(
    () => window.mcl_web.getBodies().map((body) => body.info.name).join() === 'Bracket,Solo',
    null,
    { timeout: 10000 },
  );
  const redone = await page.evaluate((nodeId) => {
    const node = window.mcl_web.getTreeModel().get(nodeId);
    return {
      nodeName: node?.name ?? null,
      bodyIds: node ? [...node.bodyIds] : [],
      primitiveRows: document.querySelectorAll('#primitive-list .primitive-row').length,
    };
  }, id);
  if (redone.nodeName !== '替换块') throw new Error('redo did not reapply the script edit');
  if (redone.bodyIds.length !== 1) throw new Error('redo left stale body references');
  if (redone.primitiveRows !== 1) throw new Error('redo did not restore the edited primitives');
});

await step('node colour, node visibility and primitive visibility', async () => {
  const id = await nodeIdByName('替换块');
  const originalColor = await page.evaluate(
    (nodeId) => window.mcl_web.getTreeModel().get(nodeId).color,
    id,
  );

  await page.evaluate((nodeId) => {
    const input = document.querySelector(
      `.tree-row[data-node-id="${nodeId}"] input[type="color"]`,
    );
    input.value = '#e0a458';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }, id);
  await wait(250);

  const colour = await page.evaluate((nodeId) => {
    const model = window.mcl_web.getTreeModel();
    const node = model.get(nodeId);
    return {
      node: node.color,
      viewer: node.bodyIds.map((bodyId) => window.mcl_web.viewer.getBodyColor(bodyId)),
    };
  }, id);
  console.log('  colour:', colour);
  if (colour.node !== '#e0a458') throw new Error('node colour was not stored');
  if (colour.viewer.some((value) => value !== '#e0a458')) {
    throw new Error('body material did not receive the node colour');
  }

  await page.click('#btn-undo');
  await page.waitForFunction(
    ({ nodeId, expected }) => window.mcl_web.getTreeModel().get(nodeId)?.color === expected,
    { nodeId: id, expected: originalColor },
    { timeout: 10000 },
  );
  const colourUndone = await page.evaluate((nodeId) => {
    const node = window.mcl_web.getTreeModel().get(nodeId);
    return node.bodyIds.map((bodyId) => window.mcl_web.viewer.getBodyColor(bodyId));
  }, id);
  if (colourUndone.some((value) => value !== originalColor)) {
    throw new Error('undo did not restore the previous node colour');
  }
  await page.click('#btn-redo');
  await page.waitForFunction(
    (nodeId) => window.mcl_web.getTreeModel().get(nodeId)?.color === '#e0a458',
    id,
    { timeout: 10000 },
  );

  // Opacity is edited from the active tree row and applied to the body surface.
  const setOpacity = (value) =>
    page.evaluate(
      ({ nodeId, next }) => {
        const input = document.querySelector(
          `.tree-appearance[data-node-id="${nodeId}"] input[data-action="opacity"]`,
        );
        if (!(input instanceof HTMLInputElement)) {
          throw new Error('opacity control is missing from the tree row');
        }
        input.value = String(next);
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
      },
      { nodeId: id, next: value },
    );
  const readOpacity = () =>
    page.evaluate((nodeId) => {
      const node = window.mcl_web.getTreeModel().get(nodeId);
      return {
        node: node.opacity,
        viewer: node.bodyIds.map((bodyId) =>
          window.mcl_web.viewer.getBodyOpacity(bodyId),
        ),
      };
    }, id);

  await setOpacity(40);
  await wait(250);
  const opacity = await readOpacity();
  console.log('  opacity:', opacity);
  if (Math.abs(opacity.node - 0.4) > 1e-6) {
    throw new Error(`node opacity was not stored: ${opacity.node}`);
  }
  if (
    opacity.viewer.some(
      (value) => value === null || Math.abs(value - 0.4) > 1e-6,
    )
  ) {
    throw new Error(`body materials did not receive the node opacity: ${opacity.viewer}`);
  }

  await page.click('#btn-undo');
  await page.waitForFunction(
    (nodeId) => window.mcl_web.getTreeModel().get(nodeId)?.opacity === 1,
    id,
    { timeout: 10000 },
  );
  const opacityUndone = await readOpacity();
  if (opacityUndone.viewer.some((value) => value !== 1)) {
    throw new Error('undo did not restore the previous node opacity');
  }
  await page.click('#btn-redo');
  await page.waitForFunction(
    (nodeId) =>
      Math.abs(window.mcl_web.getTreeModel().get(nodeId)?.opacity - 0.4) < 1e-6,
    id,
    { timeout: 10000 },
  );
  await setOpacity(100);
  await wait(250);

  await nodeRow(id).locator('[data-action="visible"]').click();
  await wait(250);
  let visibility = await page.evaluate((nodeId) => {
    const node = window.mcl_web.getTreeModel().get(nodeId);
    return node.bodyIds.map((bodyId) => window.mcl_web.viewer.getBodyVisible(bodyId));
  }, id);
  if (visibility.some(Boolean)) throw new Error('node visibility did not hide its primitives');

  await page.click('#btn-undo');
  await page.waitForFunction(
    (nodeId) =>
      window.mcl_web
        .getTreeModel()
        .get(nodeId)
        .bodyIds.every((bodyId) => window.mcl_web.viewer.getBodyVisible(bodyId)),
    id,
    { timeout: 10000 },
  );
  await page.click('#btn-redo');
  await page.waitForFunction(
    (nodeId) =>
      window.mcl_web
        .getTreeModel()
        .get(nodeId)
        .bodyIds.every((bodyId) => !window.mcl_web.viewer.getBodyVisible(bodyId)),
    id,
    { timeout: 10000 },
  );

  await nodeRow(id).locator('[data-action="visible"]').click();
  await wait(250);

  await page.click(`.tree-row[data-node-id="${id}"]`);
  await wait(150);
  await activateDockTab('primitives');
  await page.locator('#primitive-list [data-action="toggle-primitive"]').click();
  await wait(250);
  visibility = await page.evaluate((nodeId) => {
    const node = window.mcl_web.getTreeModel().get(nodeId);
    return node.bodyIds.map((bodyId) => window.mcl_web.viewer.getBodyVisible(bodyId));
  }, id);
  if (visibility.some(Boolean)) throw new Error('primitive visibility did not hide the body');

  await page.click('#btn-undo');
  await page.waitForFunction(
    (nodeId) => {
      const node = window.mcl_web.getTreeModel().get(nodeId);
      return window.mcl_web.viewer.getBodyVisible(node.bodyIds[0]);
    },
    id,
    { timeout: 10000 },
  );
  await page.click('#btn-redo');
  await page.waitForFunction(
    (nodeId) => {
      const node = window.mcl_web.getTreeModel().get(nodeId);
      return !window.mcl_web.viewer.getBodyVisible(node.bodyIds[0]);
    },
    id,
    { timeout: 10000 },
  );

  await activateDockTab('primitives');
  await page.locator('#primitive-list [data-action="toggle-primitive"]').click();
  await wait(250);
  visibility = await page.evaluate((nodeId) => {
    const node = window.mcl_web.getTreeModel().get(nodeId);
    return node.bodyIds.map((bodyId) => window.mcl_web.viewer.getBodyVisible(bodyId));
  }, id);
  if (visibility.some((value) => !value)) throw new Error('primitive visibility was not restored');
});

await step('folders organise geometry nodes', async () => {
  await activateDockTab('geometry');
  await page.click('#btn-new-folder');
  await page.waitForFunction(
    () => document.querySelector('#name-modal')?.classList.contains('is-open'),
    null,
    { timeout: 5000 },
  );
  const folderTitle = await page.locator('#name-dialog-title').textContent();
  if (folderTitle?.trim() !== '新建文件夹') {
    throw new Error(`folder dialog title is wrong: ${folderTitle}`);
  }
  await page.fill('#name-dialog-input', '');
  await page.click('#name-dialog-confirm');
  const folderError = await page.locator('#name-dialog-error').textContent();
  if (!folderError?.includes('名称')) {
    throw new Error('empty folder name was not rejected');
  }
  await page.fill('#name-dialog-input', '装配文件夹');
  await page.click('#name-dialog-confirm');
  await page.waitForFunction(
    () => !document.querySelector('#name-modal')?.classList.contains('is-open'),
    null,
    { timeout: 5000 },
  );
  await wait(250);
  let nodes = await treeInfo();
  const folder = nodes.find((node) => node.type === 'folder');
  if (!folder) throw new Error('folder node was not created');
  if (folder.name !== '装配文件夹') {
    throw new Error(`folder did not use the custom name: ${folder.name}`);
  }

  await page.click('#btn-undo');
  await page.waitForFunction(
    (folderId) => !document.querySelector(`.tree-row[data-node-id="${folderId}"]`),
    folder.id,
    { timeout: 10000 },
  );
  await page.click('#btn-redo');
  await page.waitForFunction(
    (folderId) => Boolean(document.querySelector(`.tree-row[data-node-id="${folderId}"]`)),
    folder.id,
    { timeout: 10000 },
  );
  const folderRestored = await page.evaluate((folderId) => ({
    name: window.mcl_web.getTreeModel().get(folderId)?.name ?? null,
    selected: window.mcl_web.getSelectedNode()?.id ?? null,
  }), folder.id);
  if (!folderRestored.name) throw new Error('redo did not restore the folder');
  if (folderRestored.selected !== folder.id) {
    throw new Error('redo did not restore the folder selection');
  }

  // Adaptive display range: a large model must widen the grid, the zoom range
  // and the clip planes so that it stays fully visible.
  const defaultRange = await page.evaluate(() => window.mcl_web.viewer.getDisplayRange());
  if (defaultRange.gridExtent !== 1000) {
    throw new Error(`unexpected default grid extent: ${defaultRange.gridExtent}`);
  }
  await openCreateEditor(
    '超大模型',
    "return [{ name: 'HugeBox', shape: mcl.box(20000, 20000, 20000) }];\n",
  );
  await page.waitForFunction(
    () => window.mcl_web.viewer.getDisplayRange().zoom < 0.03,
    null,
    { timeout: 10000 },
  );
  const largeRange = await page.evaluate(() => window.mcl_web.viewer.getDisplayRange());
  console.log('  adaptive range:', largeRange);
  if (largeRange.radius < 17000) {
    throw new Error(`display range did not follow the model size: ${largeRange.radius}`);
  }
  if (largeRange.gridExtent < 40000) {
    throw new Error(`grid did not grow with the model: ${largeRange.gridExtent}`);
  }
  if (largeRange.minZoom > 0.001) {
    throw new Error(`zoom-out limit was not relaxed: ${largeRange.minZoom}`);
  }
  if (!(largeRange.zoom < 0.03)) {
    throw new Error(`fit zoom did not shrink for the large model: ${largeRange.zoom}`);
  }
  if (largeRange.distance < 40000) {
    throw new Error(`camera distance was not adapted: ${largeRange.distance}`);
  }
  if (largeRange.far < 100000) {
    throw new Error(`far clip plane was not adapted: ${largeRange.far}`);
  }
  if (!(largeRange.near > 0)) {
    throw new Error(`near clip plane is invalid: ${largeRange.near}`);
  }
  await page.click('#btn-undo');
  await page.waitForFunction(
    () => window.mcl_web.viewer.getDisplayRange().gridExtent === 1000,
    null,
    { timeout: 10000 },
  );

  await openCreateEditor('球图元', "return [{ name: 'Ball', shape: mcl.sphere(16) }];\n");
  await page.waitForFunction(
    () => document.querySelector('#stat-bodies')?.textContent === '3',
    null,
    { timeout: 30000 },
  );

  nodes = await treeInfo();
  const sphere = nodes.find((node) => node.name === '球图元');
  console.log('  tree:', nodes.map((node) => `${node.type}:${node.name}@${node.parentId}`));
  if (!sphere) throw new Error('geometry node was not created inside the folder');
  if (sphere.parentId !== folder.id) throw new Error('geometry node is not a folder child');
  const rows = await page.evaluate(
    () => document.querySelectorAll('#geometry-tree .tree-row').length,
  );
  if (rows !== 4) throw new Error('nested tree rows were not rendered');

  await nodeRow(folder.id).locator('[data-action="visible"]').click();
  await wait(250);
  const hidden = await page.evaluate((bodyId) => window.mcl_web.viewer.getBodyVisible(bodyId), sphere.bodyIds[0]);
  if (hidden !== false) throw new Error('folder visibility did not hide child primitives');
  await nodeRow(folder.id).locator('[data-action="visible"]').click();
  await wait(250);
  await page.screenshot({ path: `${OUT}/03-tree-and-primitives.png` });
});

const pickAt = async (candidates) => {
  for (const candidate of candidates) {
    await page.mouse.move(candidate.x, candidate.y);
    await wait(70);
    const preview = await page.locator('#inspector .preview-flag').count();
    if (!preview) continue;
    await page.mouse.down();
    await page.mouse.up();
    await wait(140);
    const badge = await page.locator('#inspector .pick-badge').textContent().catch(() => '');
    const status = await page.locator('#inspector-status').textContent();
    if (badge) return { badge: badge.trim(), status, point: candidate, preview };
  }
  return null;
};

const screenCandidates = async (mode) =>
  page.evaluate((pickMode) => {
    const app = window.mcl_web;
    const viewer = app.viewer;
    const camera = viewer.camera;
    const rect = document.querySelector('#viewport').getBoundingClientRect();
    const toScreen = (point) => {
      const projected = camera.position.clone().set(point[0], point[1], point[2]).project(camera);
      return {
        x: (projected.x * 0.5 + 0.5) * rect.width + rect.left,
        y: (-projected.y * 0.5 + 0.5) * rect.height + rect.top,
        z: projected.z,
      };
    };
    const usable = (p) =>
      p.x > 330 && p.x < rect.width - 360 && p.y > 80 && p.y < rect.height - 120;
    const center = [];
    for (const body of app.getBodies()) {
      if (pickMode === 'vertex') {
        for (const vertex of body.vertices) {
          const p = toScreen(vertex.point);
          if (usable(p)) center.push({ ...p, label: `v${vertex.id}` });
        }
      } else if (pickMode === 'edge') {
        for (const edge of body.edges) {
          const count = edge.points.length / 3;
          if (count < 2) continue;
          for (const t of [0.5, 0.3, 0.7]) {
            // Sample between polyline points: a two-point line has no interior
            // vertex, and mixed mode would otherwise resolve the corner first.
            const position = t * (count - 1);
            const i = Math.max(0, Math.min(count - 2, Math.floor(position)));
            const f = position - i;
            const at = (offset) =>
              edge.points[i * 3 + offset] +
              (edge.points[(i + 1) * 3 + offset] - edge.points[i * 3 + offset]) * f;
            const p = toScreen([at(0), at(1), at(2)]);
            if (usable(p)) {
              center.push({ ...p, label: `e${edge.id}` });
              break;
            }
          }
        }
      } else if (pickMode === 'face') {
        for (const face of body.faces) {
          let best = null;
          for (let i = 0; i + 8 < face.positions.length; i += 9) {
            const p = toScreen([
              (face.positions[i] + face.positions[i + 3] + face.positions[i + 6]) / 3,
              (face.positions[i + 1] + face.positions[i + 4] + face.positions[i + 7]) / 3,
              (face.positions[i + 2] + face.positions[i + 5] + face.positions[i + 8]) / 3,
            ]);
            if (usable(p) && (!best || p.x < best.x)) best = p;
          }
          if (best) center.push({ ...best, label: `f${face.id}` });
        }
      } else {
        for (const face of body.faces) {
          const p = toScreen(face.info.center);
          if (usable(p)) center.push({ ...p, label: `b${body.info.index}` });
        }
      }
    }
    center.sort((a, b) => a.z - b.z);
    return center;
  }, mode);

// Pick modes live in one toolbar dropdown; open it before choosing an item.
const selectPickMode = async (mode) => {
  const open = await page.evaluate(() => window.mcl_web.isPickMenuOpen());
  if (!open) await page.click('#btn-pick-mode');
  await page.click(`#pick-menu [data-mode="${mode}"]`);
  await page.waitForFunction(
    (m) =>
      !window.mcl_web.isPickMenuOpen() &&
      Boolean(
        document
          .querySelector(`#pick-menu [data-mode="${m}"]`)
          ?.classList.contains('is-active'),
      ),
    mode,
    { timeout: 5000 },
  );
};

const exercisePick = async (mode, expected, candidatesMode = mode) => {
  await clearInspection();
  await selectPickMode(mode);
  await wait(180);
  const result = await pickAt(await screenCandidates(candidatesMode));
  console.log(`  ${mode} pick:`, result?.badge ?? 'none');
  if (!result || !result.badge.includes(expected)) {
    throw new Error(`${mode} mode did not pick ${expected}`);
  }
  return result;
};

const categoryCount = async (mode) =>
  Number(
    await page
      .locator(`#pick-tree [data-category="${mode}"] .pick-cat-count`)
      .textContent(),
  );

await step('picking every topology kind fills the pick tree', async () => {
  await exercisePick('face', '面');
  if ((await categoryCount('face')) < 1) throw new Error('face pick was not added to the pick tree');
  await exercisePick('edge', '边');
  if ((await categoryCount('edge')) < 1) throw new Error('edge pick was not added to the pick tree');
  await exercisePick('wire', '线环', 'edge');
  if ((await categoryCount('wire')) < 1) throw new Error('wire pick was not added to the pick tree');
  await exercisePick('shell', '壳体', 'face');
  if ((await categoryCount('shell')) < 1) throw new Error('shell pick was not added to the pick tree');
  await exercisePick('vertex', '顶点');
  if ((await categoryCount('vertex')) < 1) throw new Error('vertex pick was not added to the pick tree');
  await exercisePick('mixed', '面', 'face');
  await exercisePick('body', '实体', 'body');

  const pickStats = await page.evaluate(() => ({
    picks: window.mcl_web.getPickedObjects().length,
    badge: document.querySelector('[data-dock-tab="picks"] .dock-tab-badge')?.textContent ?? '',
  }));
  if (Number(pickStats.badge) !== pickStats.picks) {
    throw new Error(`picks tab badge is stale: ${pickStats.badge} vs ${pickStats.picks}`);
  }

  const panel = await page.locator('#inspector').innerText();
  if (!panel.includes('TopoDS_Solid')) throw new Error('body OCC handle is not exposed');

  // A pick-tree row re-inspects the stored pick and syncs the geometry node.
  await activateDockTab('picks');
  await page.screenshot({ path: `${OUT}/04-pick-tree.png` });
  const faceRow = page.locator('#pick-tree [data-pick-id]').first();
  await faceRow.click();
  await wait(200);
  const state = await page.evaluate(() => ({
    badge: document.querySelector('#inspector .pick-badge')?.innerText ?? '',
    selectedNode: window.mcl_web.getSelectedNode()?.name ?? '',
    primitiveRows: document.querySelectorAll('#primitive-list .primitive-row').length,
  }));
  console.log('  pick tree row:', state);
  if (!state.badge) throw new Error('pick tree row did not switch the inspector');
  if (!state.selectedNode) throw new Error('pick tree row did not select the owning node');
  if (state.primitiveRows < 1) throw new Error('pick tree row did not refresh the primitive list');
});

await step('shift drag box selection accumulates multiple faces', async () => {
  await clearInspection();
  await selectPickMode('face');
  await wait(150);
  const before = await page.evaluate(() => window.mcl_web.getPickedObjects().length);

  await page.mouse.move(600, 330);
  await page.keyboard.down('Shift');
  await page.mouse.down();
  await page.mouse.move(900, 620, { steps: 12 });
  await page.mouse.up();
  await page.keyboard.up('Shift');
  await wait(450);

  const state = await page.evaluate(() => ({
    selections: window.mcl_web.viewer.getSelections().length,
    picks: window.mcl_web.getPickedObjects().length,
    boxDisplay: getComputedStyle(document.querySelector('.box-select')).display,
    boxing: document.querySelector('#viewport').classList.contains('is-boxing'),
    status: document.querySelector('#inspector-status')?.innerText ?? '',
  }));
  console.log('  box select:', state);
  if (state.selections < 2) throw new Error('box selection did not select multiple faces');
  if (state.picks < before + 2) throw new Error('pick tree did not record every box pick');
  if (state.boxDisplay !== 'none' || state.boxing) {
    throw new Error('box selection overlay was not dismissed');
  }
  if (!/已选中 \d+ 个对象/.test(state.status)) {
    throw new Error(`multi-selection status is wrong: ${state.status}`);
  }
  await page.screenshot({ path: `${OUT}/05-box-select.png` });
  await clearInspection();
});

await step('live OCCT objects are exposed', async () => {
  await selectPickMode('body');
  await wait(120);
  const result = await pickAt(await screenCandidates('body'));
  if (!result) throw new Error('could not pick a body for the OCC check');
  await wait(200);

  const data = await page.evaluate(() => {
    const app = window.mcl_web;
    const solid = app.getOccSelection();
    if (!solid) return { error: 'nothing selected' };
    const objects = app.getOccObjects(solid.bodyId);
    const face = app.kernel.getOccHandle(solid.bodyId, 'face', 0);
    const edge = app.kernel.getOccHandle(solid.bodyId, 'edge', 0);
    const vertex = app.kernel.getOccHandle(solid.bodyId, 'vertex', 0);
    const wire = app.kernel.getOccHandle(solid.bodyId, 'wire', 0);
    const shell = app.kernel.getOccHandle(solid.bodyId, 'shell', 0);
    const record = app.viewer.bodies.get(solid.bodyId);
    const vertexPositions = record.vertexPoints.geometry.getAttribute('position');
    const firstVertex = record.data.vertices[0].point;
    const vertexOffset = Math.max(
      Math.abs(vertexPositions.getX(0) - firstVertex[0]),
      Math.abs(vertexPositions.getY(0) - firstVertex[1]),
      Math.abs(vertexPositions.getZ(0) - firstVertex[2]),
    );
    return {
      kind: solid.kind,
      className: solid.className,
      shapeType: solid.shapeType,
      nativeType: solid.shape.ShapeType(),
      isNull: solid.shape.IsNull(),
      orientation: solid.orientation,
      tolerance: solid.tolerance,
      counts: [objects.faces.length, objects.edges.length, objects.vertices.length],
      extraCounts: [objects.wires.length, objects.shells.length],
      hasSolid: Boolean(objects.solid),
      face: face && {
        className: face.className,
        nativeType: face.shape.ShapeType(),
        orientation: face.orientation,
        tolerance: face.tolerance,
      },
      edge: edge && {
        className: edge.className,
        nativeType: edge.shape.ShapeType(),
        orientation: edge.orientation,
        tolerance: edge.tolerance,
      },
      vertex: vertex && {
        className: vertex.className,
        nativeType: vertex.shape.ShapeType(),
        orientation: vertex.orientation,
        tolerance: vertex.tolerance,
      },
      wire: wire && {
        className: wire.className,
        nativeType: wire.shape.ShapeType(),
        orientation: wire.orientation,
      },
      shell: shell && {
        className: shell.className,
        nativeType: shell.shape.ShapeType(),
        orientation: shell.orientation,
      },
      occApi: typeof app.occ.BRep_Tool?.Tolerance,
      vertexOffset,
      vertexPointsVisible: record.vertexPoints.visible,
      standalonePointsVisible: record.standalonePoints.visible,
      panel: document.querySelector('#inspector .occ-access code')?.textContent ?? '',
      classRow: [...document.querySelectorAll('#inspector .prop-list')]
        .map((node) => node.textContent)
        .join('|'),
    };
  });
  console.log('  OCC:', data);
  if (data.error) throw new Error(data.error);
  if (data.kind !== 'solid' || data.className !== 'TopoDS_Solid') {
    throw new Error('solid handle is not a TopoDS_Solid');
  }
  if (data.shapeType !== 2 || data.nativeType !== 'TopAbs_SOLID' || data.isNull) {
    throw new Error('solid ShapeType is not TopAbs_SOLID');
  }
  if (data.orientation < 0) throw new Error('missing orientation');
  if (data.counts.some((count) => count < 1)) throw new Error('OCC arrays are empty');
  if (data.extraCounts.some((count) => count < 1)) throw new Error('OCC wire/shell arrays are empty');
  if (!data.hasSolid) throw new Error('missing solid handle');
  if (data.vertexOffset > 1e-6) {
    throw new Error(`vertex handles are offset from their topology points by ${data.vertexOffset}`);
  }
  if (data.vertexPointsVisible || data.standalonePointsVisible) {
    throw new Error('vertex markers are visible in body pick mode');
  }
  if (data.face?.className !== 'TopoDS_Face' || data.face.nativeType !== 'TopAbs_FACE') {
    throw new Error('face handle is not a TopoDS_Face');
  }
  if (data.edge?.className !== 'TopoDS_Edge' || data.edge.nativeType !== 'TopAbs_EDGE') {
    throw new Error('edge handle is not a TopoDS_Edge');
  }
  if (data.vertex?.className !== 'TopoDS_Vertex' || data.vertex.nativeType !== 'TopAbs_VERTEX') {
    throw new Error('vertex handle is not a TopoDS_Vertex');
  }
  if (data.wire?.className !== 'TopoDS_Wire' || data.wire.nativeType !== 'TopAbs_WIRE') {
    throw new Error('wire handle is not a TopoDS_Wire');
  }
  if (data.shell?.className !== 'TopoDS_Shell' || data.shell.nativeType !== 'TopAbs_SHELL') {
    throw new Error('shell handle is not a TopoDS_Shell');
  }
  for (const handle of [data.face, data.edge, data.vertex, data.wire, data.shell]) {
    if (!(handle.orientation >= 0)) throw new Error('missing sub-shape orientation');
  }
  for (const handle of [data.face, data.edge, data.vertex]) {
    if (!(handle.tolerance > 0)) throw new Error('missing sub-shape tolerance');
  }
  if (data.occApi !== 'function') throw new Error('OCCT module is not reachable');
  if (!data.panel.includes('getOccSelection')) throw new Error('OCC access hint missing');
  if (!data.classRow.includes('TopoDS_Solid')) throw new Error('OCC class row missing');
});

const cameraState = () =>
  page.evaluate(() => {
    const viewer = window.mcl_web.viewer;
    return {
      position: viewer.camera.position.toArray(),
      quaternion: viewer.camera.quaternion.toArray(),
      target: viewer.controls.target.toArray(),
      zoom: viewer.camera.zoom,
    };
  });

const maxDiff = (a, b) => Math.max(...a.map((value, index) => Math.abs(value - b[index])));

const settleCamera = async () => {
  let previous = await cameraState();
  for (let attempt = 0; attempt < 80; attempt += 1) {
    await wait(120);
    const current = await cameraState();
    if (
      maxDiff(previous.position, current.position) < 0.02 &&
      maxDiff(previous.quaternion, current.quaternion) < 5e-5 &&
      Math.abs(previous.zoom - current.zoom) < 1e-6
    ) {
      return;
    }
    previous = current;
  }
  throw new Error('camera did not settle after navigation');
};

await step('standard views and fit', async () => {
  await clearInspection();
  for (const view of ['front', 'top', 'right']) {
    await selectView(view);
    await wait(620);
    const active = await page.locator(`[data-view="${view}"]`).evaluate((el) =>
      el.classList.contains('is-active'),
    );
    if (!active) throw new Error(`view ${view} not marked active`);
  }
  const direction = await page.evaluate(() => {
    const viewer = window.mcl_web.viewer;
    const dir = viewer.camera.position.clone().sub(viewer.controls.target).normalize();
    return [dir.x, dir.y, dir.z].map((n) => Math.round(n * 1000) / 1000);
  });
  console.log('  right view direction:', direction);
  if (Math.abs(direction[0] - 1) > 0.01) throw new Error('camera not on +X');
  await selectView('iso');
  await wait(620);
  await page.click('#btn-fit');
  await wait(600);
  await page.screenshot({ path: `${OUT}/06-isometric-fit.png` });
});

await step('viewport context menu fits the view and accepts extensions', async () => {
  await clearInspection();
  const base = await cameraState();
  const bounds = await page.locator('#viewport').boundingBox();
  if (!bounds) throw new Error('viewport has no bounds');
  const x = Math.round(bounds.x + bounds.width / 2);
  const y = Math.round(bounds.y + bounds.height / 2);

  // Zoom in so the fit action has something measurable to restore.
  await page.mouse.move(x, y);
  await page.mouse.wheel(0, -360);
  await wait(250);
  const zoomed = await cameraState();
  if (Math.abs(zoomed.zoom - base.zoom) < 0.05) {
    throw new Error('wheel zoom did not change the camera before the menu test');
  }

  await page.mouse.click(x, y, { button: 'right' });
  await wait(250);
  const menu = await page.evaluate(() => {
    const open = [...document.querySelectorAll('.context-menu')].find(
      (candidate) => candidate.hidden === false,
    );
    return open
      ? {
          items: [...open.querySelectorAll('.context-menu-item')].map((item) => ({
            id: item.dataset.contextItem,
            label: item.querySelector('.context-menu-label')?.textContent ?? '',
          })),
        }
      : null;
  });
  console.log('  viewport menu:', menu);
  if (!menu) throw new Error('right-clicking the viewport did not open a context menu');
  const fitItem = menu.items.find((item) => item.id === 'viewer-fit');
  if (!fitItem) throw new Error('viewport context menu has no fit item');
  if (fitItem.label !== '适应视图') throw new Error('fit item label is wrong');
  await page.screenshot({ path: `${OUT}/06b-viewport-context-menu.png` });

  // Runtime extensions are listed after the built-in item.
  await page.click('[data-context-item="viewer-fit"]');
  await wait(650);
  const fitted = await cameraState();
  if (Math.abs(fitted.zoom - base.zoom) > 0.02) {
    throw new Error(
      `"Fit view" did not restore the camera zoom: ${zoomed.zoom} -> ${fitted.zoom}`,
    );
  }

  await page.evaluate(() => {
    window.__viewerMenuAction = false;
    window.__viewerMenuCleanup = window.mcl_web.registerViewerContextMenuItem({
      id: 'test-viewer-action',
      labelKey: 'viewer.contextFit',
      action: () => {
        window.__viewerMenuAction = true;
      },
    });
  });
  await page.mouse.click(x, y, { button: 'right' });
  await wait(200);
  const extended = await page.evaluate(() => {
    const open = [...document.querySelectorAll('.context-menu')].find(
      (candidate) => candidate.hidden === false,
    );
    return [...(open?.querySelectorAll('.context-menu-item') ?? [])].map(
      (item) => item.dataset.contextItem,
    );
  });
  if (!extended.includes('test-viewer-action')) {
    throw new Error(`registered viewport action is missing: ${extended.join()}`);
  }
  await page.click('[data-context-item="test-viewer-action"]');
  await wait(150);
  if (!(await page.evaluate(() => window.__viewerMenuAction === true))) {
    throw new Error('registered viewport action did not run');
  }
  await page.evaluate(() => {
    window.__viewerMenuCleanup?.();
    window.__viewerMenuCleanup = null;
  });
  await page.mouse.click(x, y, { button: 'right' });
  await wait(200);
  const afterUnregister = await page.evaluate(() => {
    const open = [...document.querySelectorAll('.context-menu')].find(
      (candidate) => candidate.hidden === false,
    );
    return [...(open?.querySelectorAll('.context-menu-item') ?? [])].map(
      (item) => item.dataset.contextItem,
    );
  });
  if (afterUnregister.includes('test-viewer-action')) {
    throw new Error('unregistered viewport action is still listed');
  }
  await clearInspection();
});

const displayState = () =>
  page.evaluate(() => {
    const viewer = window.mcl_web.viewer;
    const body = [...viewer.bodies.values()][0];
    return {
      wireframe: body.material.wireframe,
      visible: body.mesh.visible,
      groupVisible: body.group.visible,
      baseEdges: body.baseEdges?.visible ?? null,
      triangleEdges: body.triangleEdges?.visible ?? null,
      triangleVertices:
        body.triangleEdges?.geometry.getAttribute('position')?.count ?? 0,
      active: [...document.querySelectorAll('[data-render]')]
        .filter((el) => el.classList.contains('is-active'))
        .map((el) => el.dataset.render),
      activeLabel: document.querySelector('#render-mode-label')?.textContent,
      menuOpen: !document.querySelector('#render-menu')?.hasAttribute('hidden'),
    };
  });

const selectRenderMode = async (mode) => {
  const open = await page.evaluate(() => window.mcl_web.isRenderMenuOpen());
  if (!open) await page.click('#btn-render-mode');
  await page.click(`#render-menu [data-render="${mode}"]`);
  await page.waitForFunction(
    (m) =>
      !window.mcl_web.isRenderMenuOpen() &&
      document
        .querySelector(`#render-menu [data-render="${m}"]`)
        ?.classList.contains('is-active'),
    mode,
    { timeout: 5000 },
  );
  await wait(300);
};

await step('display modes', async () => {
  await page.click('#btn-render-mode');
  const openState = await displayState();
  if (!openState.menuOpen) throw new Error('display-mode dropdown did not open');
  await page.keyboard.press('Escape');

  await selectRenderMode('wireframe');
  let state = await displayState();
  console.log('  wireframe:', state);
  if (state.wireframe || state.visible) throw new Error('wireframe mode still draws surfaces');
  if (!state.baseEdges) throw new Error('wireframe mode hides the B-Rep edges');
  if (state.active.join() !== 'wireframe') throw new Error('wireframe button not active');
  if (state.activeLabel !== '线框') throw new Error('wireframe trigger label not updated');
  await clearInspection();
  await page.screenshot({ path: `${OUT}/12-wireframe.png` });

  await selectRenderMode('triangles');
  state = await displayState();
  console.log('  triangles:', state);
  if (state.wireframe || !state.visible) throw new Error('triangle mode did not draw surfaces');
  if (state.baseEdges) throw new Error('triangle mode still draws B-Rep edges');
  if (!state.triangleEdges || state.triangleVertices === 0) {
    throw new Error('triangle edge overlay is missing');
  }
  if (state.active.join() !== 'triangles') throw new Error('triangles button not active');
  await page.screenshot({ path: `${OUT}/13-triangles.png` });

  await selectRenderMode('no-edges');
  state = await displayState();
  console.log('  edge-free:', state);
  if (state.wireframe || !state.visible) throw new Error('edge-free mode did not draw surfaces');
  if (state.baseEdges || state.triangleEdges) {
    throw new Error('edge-free mode still draws edges');
  }
  if (state.active.join() !== 'no-edges') throw new Error('edge-free button not active');
  await page.screenshot({ path: `${OUT}/13b-edge-free.png` });

  // Surfaces are hidden in wireframe mode, but picking must still work.
  await selectRenderMode('wireframe');
  await selectPickMode('face');
  await wait(250);
  await clearInspection();
  const picked = await pickAt(await screenCandidates('face'));
  console.log('  wireframe face pick:', picked?.badge ?? 'none');
  if (!picked || !picked.badge.includes('面')) {
    throw new Error('face picking failed while surfaces are hidden');
  }

  // Hidden surfaces must not occlude the edges drawn through the body.
  await clearInspection();
  await selectPickMode('edge');
  await wait(120);
  const wireEdge = await pickAt(await screenCandidates('edge'));
  console.log('  wireframe edge pick:', wireEdge?.badge ?? 'none');
  if (!wireEdge || !wireEdge.badge.includes('边')) {
    throw new Error('edge picking failed while surfaces are hidden');
  }

  await selectRenderMode('solid');
  state = await displayState();
  if (state.wireframe || !state.visible || !state.baseEdges || state.active.join() !== 'solid') {
    throw new Error('solid mode was not restored');
  }
  await clearInspection();
});

const selectOutput = async (action) => {
  if (!(await page.evaluate(() => window.mcl_web.isOutputMenuOpen()))) {
    await page.click('#btn-output');
  }
  await page.click(`#output-menu [data-output="${action}"]`);
};

await step('snapshots', async () => {
  const selected = await page.evaluate(() => {
    const app = window.mcl_web;
    const root = app.getTreeModel().roots()[0];
    if (root) app.applyNodeSelection([root.id]);
    app.renderPanels();
    return { id: root?.id ?? null, bodies: app.getBodies().size };
  });
  if (!selected.id || selected.bodies === 0) {
    throw new Error('snapshot test needs a geometry node with bodies');
  }
  await wait(350);
  await page.click('#btn-output');
  if (!(await page.evaluate(() => window.mcl_web.isOutputMenuOpen()))) {
    throw new Error('snapshot/drawing output dropdown did not open');
  }
  await page.keyboard.press('Escape');

  const [modelDownload] = await Promise.all([
    page.waitForEvent('download', { timeout: 40000 }),
    selectOutput('model'),
  ]);
  const modelPath = await modelDownload.path();
  if (!modelPath) throw new Error('model snapshot produced no file');
  const modelData = await readFile(modelPath);
  if (modelData.subarray(1, 4).toString() !== 'PNG') {
    throw new Error('model snapshot is not a PNG');
  }
  const modelWidth = modelData.readUInt32BE(16);
  const modelHeight = modelData.readUInt32BE(20);
  console.log('  model snapshot:', modelDownload.suggestedFilename(), modelWidth, modelHeight);
  if (modelWidth < 2000 || modelHeight !== modelWidth) {
    throw new Error('model snapshot is not a square four-view grid');
  }
  if (!modelDownload.suggestedFilename().includes('-views-')) {
    throw new Error('model snapshot file name is not descriptive');
  }

  const [screenDownload] = await Promise.all([
    page.waitForEvent('download', { timeout: 60000 }),
    selectOutput('screen'),
  ]);
  const screenPath = await screenDownload.path();
  if (!screenPath) throw new Error('full-screen snapshot produced no file');
  const screenData = await readFile(screenPath);
  if (screenData.subarray(1, 4).toString() !== 'PNG') {
    throw new Error('full-screen snapshot is not a PNG');
  }
  console.log(
    '  full-screen snapshot:',
    screenDownload.suggestedFilename(),
    screenData.readUInt32BE(16),
    screenData.readUInt32BE(20),
  );
  if (screenData.length < 5000) throw new Error('full-screen snapshot is empty');
});

await step('engineering drawing generates SVG and DXF with an optional preview', async () => {
  const node = await page.evaluate(() => {
    const app = window.mcl_web;
    const info = app
      .getTreeModel()
      .roots()
      .find((candidate) => candidate.type === 'geometry');
    if (!info) throw new Error('no geometry node for the drawing test');
    app.applyNodeSelection([info.id]);
    app.renderPanels();
    return { id: info.id, name: info.name };
  });
  await wait(250);
  await selectOutput('drawing');
  await page.waitForFunction(
    () => window.mcl_web.getDrawingDialog().isOpen,
    null,
    { timeout: 10000 },
  );
  let state = await page.evaluate(() => ({
    stage: window.mcl_web.getDrawingDialog().getStage(),
    selected: window.mcl_web.getDrawingDialog().getSelectedNodeIds(),
  }));
  console.log('  drawing selection:', state);
  if (state.stage !== 'selection' || !state.selected.includes(node.id ?? '')) {
    throw new Error(`drawing dialog did not start with the selected node: ${JSON.stringify(state)}`) ;
  }
  await page.click('#drawing-select-none');
  if (!(await page.locator('#drawing-next').isDisabled())) {
    throw new Error('drawing Next stayed enabled with no nodes selected');
  }
  await page.check(`#drawing-node-list input[data-drawing-node="${node.id}"]`);
  if (await page.locator('#drawing-next').isDisabled()) {
    throw new Error('drawing Next stayed disabled after selecting a node');
  }
  await page.click('#drawing-next');
  await page.waitForFunction(
    () => window.mcl_web.getDrawingDialog().getStage() === 'settings',
    null,
    { timeout: 5000 },
  );
  await page.uncheck('#drawing-preview');
  await page.selectOption('#drawing-format', 'svg');
  let [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 120000 }),
    page.click('#drawing-generate'),
  ]);
  let path = await download.path();
  if (!path) throw new Error('SVG drawing download produced no file');
  let data = await readFile(path);
  console.log('  drawing SVG:', download.suggestedFilename(), data.length);
  if (!download.suggestedFilename().endsWith('.svg') || !data.toString().includes('<svg')) {
    throw new Error('the drawing SVG was not generated');
  }

  await selectOutput('drawing');
  await page.waitForFunction(
    () => window.mcl_web.getDrawingDialog().isOpen,
    null,
    { timeout: 10000 },
  );
  await page.click('#drawing-next');
  await page.selectOption('#drawing-format', 'dxf');
  await page.check('#drawing-preview');
  [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 120000 }),
    page.click('#drawing-generate'),
  ]);
  path = await download.path();
  if (!path) throw new Error('DXF drawing download produced no file');
  data = await readFile(path);
  console.log('  drawing DXF:', download.suggestedFilename(), data.length);
  if (!download.suggestedFilename().endsWith('.dxf') || !data.toString().includes('SECTION')) {
    throw new Error('the drawing DXF was not generated');
  }
  await page.waitForFunction(
    () => window.mcl_web.getDrawingPreviewDialog().isOpen,
    null,
    { timeout: 10000 },
  );
  await page.waitForFunction(
    () => {
      const image = document.querySelector('#drawing-preview-image');
      return Boolean(image && !image.hidden && image.naturalWidth > 0);
    },
    null,
    { timeout: 10000 },
  );
  await wait(250);
  const initialZoom = await page.evaluate(
    () => window.mcl_web.getDrawingPreviewDialog().getZoom(),
  );
  await page.click('#drawing-preview-zoom-in');
  await wait(120);
  const zoomedIn = await page.evaluate(
    () => window.mcl_web.getDrawingPreviewDialog().getZoom(),
  );
  if (!(zoomedIn > initialZoom)) {
    throw new Error(`drawing preview did not zoom in: ${initialZoom} -> ${zoomedIn}`);
  }
  await page.click('#drawing-preview-fit');
  await wait(120);
  const fitted = await page.evaluate(
    () => window.mcl_web.getDrawingPreviewDialog().getZoom(),
  );
  if (Math.abs(fitted - initialZoom) > 1) {
    throw new Error(`drawing preview fit did not restore the fitted zoom: ${initialZoom} -> ${fitted}`);
  }
  const beforePan = await page.evaluate(
    () => document.querySelector('#drawing-preview-image')?.style.transform,
  );
  const previewBox = await page.locator('#drawing-preview-canvas').boundingBox();
  if (!previewBox) throw new Error('the drawing preview canvas has no bounds');
  await page.mouse.move(previewBox.x + previewBox.width / 2, previewBox.y + previewBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(previewBox.x + previewBox.width / 2 + 40, previewBox.y + previewBox.height / 2 + 25);
  await page.mouse.up();
  const afterPan = await page.evaluate(
    () => document.querySelector('#drawing-preview-image')?.style.transform,
  );
  if (beforePan === afterPan) {
    throw new Error('dragging the drawing preview did not pan it');
  }
  await page.click('#drawing-preview-reset');
  await wait(120);
  const actualZoom = await page.evaluate(
    () => window.mcl_web.getDrawingPreviewDialog().getZoom(),
  );
  if (Math.abs(actualZoom - 100) > 1) {
    throw new Error(`drawing preview actual-size zoom is ${actualZoom}`);
  }
  await page.screenshot({ path: `${OUT}/drawing-preview.png` });
  await page.click('#drawing-preview-close');
  await page.waitForFunction(
    () => !window.mcl_web.getDrawingPreviewDialog().isOpen,
    null,
    { timeout: 5000 },
  );
});

await step('professional shading and grid toggle', async () => {
  const shading = await page.evaluate(() => {
    const viewer = window.mcl_web.viewer;
    return {
      shadowMap: viewer.renderer.shadowMap.enabled,
      shadowMaterial: viewer.scene.children.some(
        (object) => object.material?.type === 'ShadowMaterial',
      ),
      casts: [...viewer.bodies.values()].some((body) => body.mesh.castShadow),
    };
  });
  console.log('  shadows:', shading);
  if (shading.shadowMap || shading.shadowMaterial || shading.casts) {
    throw new Error('model shadows are still enabled');
  }

  const gridState = () =>
    page.evaluate(() => ({
      visible: window.mcl_web.viewer.grid.visible,
      pressed: document.querySelector('#btn-grid')?.getAttribute('aria-pressed'),
      active: document.querySelector('#btn-grid')?.classList.contains('is-active'),
    }));
  let state = await gridState();
  if (!state.visible || state.pressed !== 'true' || !state.active) {
    throw new Error('grid is not visible and active by default');
  }
  await page.click('#btn-grid');
  await wait(150);
  state = await gridState();
  console.log('  grid hidden:', state);
  if (state.visible || state.pressed !== 'false' || state.active) {
    throw new Error('grid toggle did not hide the ground grid');
  }
  await page.keyboard.press('g');
  await wait(150);
  state = await gridState();
  if (!state.visible || state.pressed !== 'true') {
    throw new Error('G shortcut did not restore the ground grid');
  }
});

const viewCubeFaces = () =>
  page.evaluate(() => {
    const viewer = window.mcl_web.viewer;
    const cube = viewer.viewCube;
    const canvas = document.querySelector('#gizmo-canvas');
    const rect = canvas.getBoundingClientRect();
    cube.camera.updateMatrixWorld();
    const faces = {};
    for (const mesh of cube.faceMeshes) {
      const center = mesh.position.clone();
      mesh.getWorldPosition(center);
      const normal = mesh.position.clone().set(0, 0, 1).applyQuaternion(mesh.quaternion);
      const toCamera = cube.camera.position.clone().sub(center).normalize();
      if (normal.dot(toCamera) < 0.2) continue;
      const projected = center.clone().project(cube.camera);
      faces[mesh.userData.view] = {
        x: rect.left + (projected.x * 0.5 + 0.5) * rect.width,
        y: rect.top + (-projected.y * 0.5 + 0.5) * rect.height,
      };
    }
    return faces;
  });

const waitForViewSettled = (view) =>
  page.waitForFunction(
    (name) => {
      const viewer = window.mcl_web.viewer;
      return (
        viewer.tween === null &&
        Boolean(document.querySelector(`[data-view="${name}"].is-active`))
      );
    },
    view,
    { timeout: 8000 },
  );

const waitForCameraSettled = () =>
  page.waitForFunction(() => window.mcl_web.viewer.tween === null, null, { timeout: 8000 });

const viewCubeFeaturePoint = (view, localX, localY) =>
  page.evaluate(
    ({ viewName, x, y }) => {
      const cube = window.mcl_web.viewer.viewCube;
      const canvas = document.querySelector('#gizmo-canvas');
      const rect = canvas.getBoundingClientRect();
      const mesh = cube.faceMeshes.find((face) => face.userData.view === viewName);
      if (!mesh) return null;
      mesh.updateWorldMatrix(true, false);
      cube.camera.updateMatrixWorld();
      const local = mesh.position.clone().set(x, y, 0.01);
      const world = mesh.localToWorld(local);
      const projected = world.clone().project(cube.camera);
      return {
        x: rect.left + (projected.x * 0.5 + 0.5) * rect.width,
        y: rect.top + (-projected.y * 0.5 + 0.5) * rect.height,
      };
    },
    { viewName: view, x: localX, y: localY },
  );

const cameraDirection = () =>
  page.evaluate(() => {
    const viewer = window.mcl_web.viewer;
    return viewer.camera.position.clone().sub(viewer.controls.target).normalize().toArray();
  });

await step('view cube switches standard views', async () => {
  await selectView('iso');
  await waitForViewSettled('iso');
  let faces = await viewCubeFaces();
  console.log('  visible cube faces:', Object.keys(faces));
  if (!faces.front || !faces.top || !faces.right) {
    throw new Error('view cube does not expose the expected iso faces');
  }

  await page.mouse.move(faces.front.x, faces.front.y);
  await wait(180);
  const hovering = await page.locator('#gizmo-canvas').evaluate((el) =>
    el.classList.contains('is-hovering'),
  );
  if (!hovering) throw new Error('view cube hover highlight did not activate');
  await page.screenshot({ path: `${OUT}/14-view-cube-hover.png` });

  await page.mouse.click(faces.front.x, faces.front.y);
  await waitForViewSettled('front');
  const front = await page.evaluate(() => {
    const viewer = window.mcl_web.viewer;
    const direction = viewer.camera.position.clone().sub(viewer.controls.target).normalize();
    return {
      active: Boolean(document.querySelector('[data-view="front"].is-active')),
      direction: direction.toArray().map((value) => Math.round(value * 1000) / 1000),
    };
  });
  console.log('  cube -> front:', front);
  if (!front.active || Math.abs(front.direction[1] + 1) > 0.02) {
    throw new Error('clicking the FRONT face did not select the front view');
  }

  await selectView('iso');
  await waitForViewSettled('iso');
  faces = await viewCubeFaces();
  await page.mouse.click(faces.top.x, faces.top.y);
  await waitForViewSettled('top');
  const top = await page.evaluate(() => {
    const viewer = window.mcl_web.viewer;
    const direction = viewer.camera.position.clone().sub(viewer.controls.target).normalize();
    return {
      active: Boolean(document.querySelector('[data-view="top"].is-active')),
      direction: direction.toArray().map((value) => Math.round(value * 1000) / 1000),
    };
  });
  console.log('  cube -> top:', top);
  if (!top.active || Math.abs(top.direction[2] - 1) > 0.02) {
    throw new Error('clicking the TOP face did not select the top view');
  }

  await selectView('iso');
  await waitForViewSettled('iso');
  await page.click('#btn-fit');
  await wait(500);
});

await step('view cube edge and corner axonometric views', async () => {
  await selectView('iso');
  await waitForViewSettled('iso');
  const corner = await viewCubeFeaturePoint('front', 0.55, 0.55);
  if (!corner) throw new Error('could not locate the front-top-right cube corner');
  await page.mouse.move(corner.x, corner.y);
  await wait(180);
  const marker = await page.evaluate(
    () => window.mcl_web.viewer.viewCube.hoverMarker.visible,
  );
  if (!marker) throw new Error('cube corner hover did not expose the target marker');
  await page.screenshot({ path: `${OUT}/15-view-cube-corner.png` });

  await page.mouse.click(corner.x, corner.y);
  await waitForCameraSettled();
  let direction = await cameraDirection();
  let active = await page.evaluate(
    () => document.querySelectorAll('[data-view].is-active').length,
  );
  const cornerExpected = [1, -1, 1].map((value) => value / Math.sqrt(3));
  let dot = direction.reduce((sum, value, index) => sum + value * cornerExpected[index], 0);
  console.log('  cube corner ->', direction, 'named view active:', active);
  if (active !== 0) throw new Error('corner click kept a named view active');
  if (Math.abs(dot - 1) > 0.005) throw new Error('corner click did not reach the isometric view');

  await selectView('iso');
  await waitForViewSettled('iso');
  const edge = await viewCubeFeaturePoint('front', 0, 0.55);
  if (!edge) throw new Error('could not locate the front-top cube edge');
  await page.mouse.click(edge.x, edge.y);
  await waitForCameraSettled();
  direction = await cameraDirection();
  active = await page.evaluate(
    () => document.querySelectorAll('[data-view].is-active').length,
  );
  const edgeExpected = [0, -1, 1].map((value) => value / Math.SQRT2);
  dot = direction.reduce((sum, value, index) => sum + value * edgeExpected[index], 0);
  console.log('  cube edge ->', direction, 'named view active:', active);
  if (active !== 0) throw new Error('edge click kept a named view active');
  if (Math.abs(dot - 1) > 0.005) {
    throw new Error('edge click did not reach the 45-degree axonometric view');
  }

  await selectView('iso');
  await waitForViewSettled('iso');
  await page.click('#btn-fit');
  await wait(500);
});

await step('quarter-turn view rotation buttons', async () => {
  const frame = () =>
    page.evaluate(() => {
      const viewer = window.mcl_web.viewer;
      viewer.camera.updateMatrixWorld();
      const elements = viewer.camera.matrixWorld.elements;
      return {
        direction: viewer.camera.position
          .clone()
          .sub(viewer.controls.target)
          .normalize()
          .toArray(),
        // The rendered up axis, i.e. matrixWorld column 1.
        up: [elements[4], elements[5], elements[6]],
      };
    });
  const dot = (a, b) =>
    a.reduce((sum, value, index) => sum + value * b[index], 0);
  const cross = (a, b) => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
  // Positive means the up vector turned counter-clockwise around the axis
  // pointing out of the screen (i.e. towards the viewer).
  const roll = (before, after) =>
    dot(cross(before.up, after.up), before.direction);

  await selectView('front');
  await waitForViewSettled('front');
  const before = await frame();

  await page.click('#btn-rotate-right');
  await waitForCameraSettled();
  const right = await frame();
  const rightDirectionDot = dot(before.direction, right.direction);
  const rightUpDot = dot(before.up, right.up);
  const rightRoll = roll(before, right);
  console.log(
    '  toolbar right -> direction dot',
    rightDirectionDot,
    'up dot',
    rightUpDot,
    'roll',
    rightRoll,
  );
  if (rightDirectionDot < 0.999) {
    throw new Error('right rotation changed the view direction');
  }
  if (Math.abs(rightUpDot) > 0.02) {
    throw new Error(`right rotation did not roll 90 degrees (dot ${rightUpDot})`);
  }
  if (rightRoll > -0.02) {
    throw new Error(`right rotation did not turn clockwise (roll ${rightRoll})`);
  }

  await page.click('#btn-rotate-left');
  await waitForCameraSettled();
  const restored = await frame();
  if (dot(before.up, restored.up) < 0.999) {
    throw new Error('left rotation did not undo the right rotation');
  }

  await page.click('#btn-cube-rotate-left');
  await waitForCameraSettled();
  const cubeLeft = await frame();
  const cubeDirectionDot = dot(before.direction, cubeLeft.direction);
  const cubeUpDot = dot(before.up, cubeLeft.up);
  const cubeRoll = roll(before, cubeLeft);
  console.log(
    '  cube left -> direction dot',
    cubeDirectionDot,
    'up dot',
    cubeUpDot,
    'roll',
    cubeRoll,
  );
  if (cubeDirectionDot < 0.999) {
    throw new Error('cube left rotation changed the view direction');
  }
  if (Math.abs(cubeUpDot) > 0.02) {
    throw new Error(`cube left rotation did not roll 90 degrees (dot ${cubeUpDot})`);
  }
  if (cubeRoll < 0.02) {
    throw new Error(`cube left rotation did not turn counter-clockwise (roll ${cubeRoll})`);
  }

  await page.click('#btn-cube-rotate-right');
  await waitForCameraSettled();
  const cubeRestored = await frame();
  if (dot(before.up, cubeRestored.up) < 0.999) {
    throw new Error('cube right rotation did not undo the left rotation');
  }

  await selectView('iso');
  await waitForViewSettled('iso');
  await page.click('#btn-fit');
  await wait(400);
});

await step('display section planes and per-element appearance', async () => {
  const sampleId = await page.evaluate(() => {
    const node = window.mcl_web
      .getTreeModel()
      .roots()
      .find((entry) => entry.type === 'geometry' && entry.bodyIds.length > 0);
    return node?.id ?? null;
  });
  if (!sampleId) throw new Error('no sample geometry node for the section test');
  const clipState = () =>
    page.evaluate(() => {
      const state = window.mcl_web.getClipState();
      const body = window.mcl_web.getBodies()[0];
      const record = body ? window.mcl_web.viewer.bodies.get(body.info.id) : null;
      return {
        active: state.active,
        planes: state.planes.map((plane) => ({
          label: plane.label,
          reversed: plane.reversed,
        })),
        nodePlanes: Object.keys(state.nodePlanes),
        materialPlanes: record?.material.clippingPlanes?.length ?? null,
        planeNormal: record?.material.clippingPlanes?.[0]?.normal?.toArray() ?? null,
        capPasses: record?.sectionGroup?.children?.length ?? 0,
        capStencil: Boolean(
          record?.sectionGroup?.children?.some(
            (child) => child.material?.stencilWrite === true,
          ),
        ),
        capsVisible: record?.sectionGroup?.visible ?? null,
        pressed: document.querySelector('#btn-clip')?.getAttribute('aria-pressed'),
      };
    });

  // Global section: add an XY plane, reverse it, apply, then toggle off.
  await page.click('#btn-clip');
  await page.waitForFunction(
    () => document.querySelector('#clip-plane-modal')?.classList.contains('is-open'),
    null,
    { timeout: 5000 },
  );
  await page.click('[data-clip-plane="XY"]');
  await wait(120);
  await page.click('.clip-plane-row [data-clip-action="reverse"]');
  const reversedPressed = await page.evaluate(
    () => document.querySelector('.clip-plane-row [data-clip-action="reverse"]')?.getAttribute('aria-pressed'),
  );
  if (reversedPressed !== 'true') throw new Error('section plane reverse did not toggle');
  await page.click('#clip-plane-confirm');
  await page.waitForFunction(
    () => !document.querySelector('#clip-plane-modal')?.classList.contains('is-open'),
    null,
    { timeout: 5000 },
  );
  await wait(150);
  let clip = await clipState();
  console.log('  global section:', clip);
  if (
    !clip.active ||
    clip.planes.length !== 1 ||
    !clip.planes[0].reversed ||
    clip.materialPlanes !== 1 ||
    clip.pressed !== 'true' ||
    !clip.planeNormal ||
    clip.planeNormal[2] >= 0 ||
    clip.capPasses !== 3 ||
    !clip.capStencil
  ) {
    throw new Error(`global section was not applied: ${JSON.stringify(clip)}`);
  }
  // The section-cap switch hides the stencil caps without removing the cut.
  await page.evaluate(() => window.mcl_web.getDocks().activatePanel('settings'));
  await page.waitForSelector('#section-caps-enabled', { state: 'visible' });
  if (!(await page.isChecked('#section-caps-enabled'))) {
    throw new Error('section caps should be enabled by default');
  }
  await page.uncheck('#section-caps-enabled');
  await wait(150);
  clip = await clipState();
  if (clip.capsVisible !== false || clip.capPasses !== 3) {
    throw new Error(`section caps were not hidden: ${JSON.stringify(clip)}`);
  }
  await page.check('#section-caps-enabled');
  await wait(150);
  clip = await clipState();
  if (clip.capsVisible !== true) {
    throw new Error(`section caps were not restored: ${JSON.stringify(clip)}`);
  }
  await page.evaluate(() => window.mcl_web.getDocks().activatePanel('geometry'));

  await page.click('#btn-clip');
  await wait(200);
  clip = await clipState();
  if (clip.active || clip.materialPlanes !== null || clip.pressed !== 'false') {
    throw new Error(`global section was not cleared: ${JSON.stringify(clip)}`);
  }

  // Node section through the geometry-tree context menu.
  const row = page.locator(`.tree-row[data-node-id="${sampleId}"]`);
  await row.click({ button: 'right' });
  await page.waitForSelector('[data-context-item="clip-node"]', { timeout: 5000 });
  const clipLabel = await page.locator('[data-context-item="clip-node"]').textContent();
  if (!clipLabel?.includes('剖切')) throw new Error(`unexpected node clip label: ${clipLabel}`);
  await page.click('[data-context-item="clip-node"]');
  await page.waitForFunction(
    () => document.querySelector('#clip-plane-modal')?.classList.contains('is-open'),
    null,
    { timeout: 5000 },
  );
  await page.click('[data-clip-plane="XZ"]');
  await page.click('#clip-plane-confirm');
  await page.waitForFunction(
    () => !document.querySelector('#clip-plane-modal')?.classList.contains('is-open'),
    null,
    { timeout: 5000 },
  );
  await wait(150);
  clip = await clipState();
  console.log('  node section:', clip);
  if (
    !clip.nodePlanes.includes(sampleId) ||
    clip.materialPlanes !== 1 ||
    clip.capPasses !== 3
  ) {
    throw new Error(`node section was not applied: ${JSON.stringify(clip)}`);
  }
  await row.click({ button: 'right' });
  await page.waitForSelector('[data-context-item="clip-node"]', { timeout: 5000 });
  await page.click('[data-context-item="clip-node"]');
  await wait(150);
  clip = await clipState();
  if (
    clip.nodePlanes.includes(sampleId) ||
    clip.materialPlanes !== null ||
    clip.capPasses !== 0
  ) {
    throw new Error(`node section was not cleared: ${JSON.stringify(clip)}`);
  }

  // Per-face appearance: select a face, open the viewport menu, apply red 40%.
  const face = await page.evaluate(() => {
    const app = window.mcl_web;
    const body = app.getBodies().find((candidate) => candidate.faces.length > 0);
    if (!body) return null;
    const pick = {
      mode: 'face',
      bodyId: body.info.id,
      faceIndex: 0,
      info: body.faces[0].info,
    };
    app.viewer.setSelections([pick], true);
    return { bodyId: body.info.id, faceIndex: 0 };
  });
  if (!face) throw new Error('no face available for the appearance test');
  const viewport = await page.locator('#viewport').boundingBox();
  await page.mouse.click(
    viewport.x + viewport.width / 2,
    viewport.y + viewport.height / 2,
    { button: 'right' },
  );
  await page.waitForSelector('[data-context-item="viewer-appearance"]', { timeout: 5000 });
  const appearanceDisabled = await page.locator('[data-context-item="viewer-appearance"]').isDisabled();
  if (appearanceDisabled) throw new Error('appearance menu item is disabled with a face selected');
  await page.click('[data-context-item="viewer-appearance"]');
  await page.waitForFunction(
    () => document.querySelector('#element-appearance-modal')?.classList.contains('is-open'),
    null,
    { timeout: 5000 },
  );
  await page.evaluate(() => {
    const color = document.querySelector('#element-appearance-color');
    color.value = '#ff0000';
    color.dispatchEvent(new Event('input', { bubbles: true }));
    const opacity = document.querySelector('#element-appearance-opacity');
    opacity.value = '40';
    opacity.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.click('#element-appearance-apply');
  await wait(200);
  const appearance = await page.evaluate((bodyId) => {
    const record = window.mcl_web.viewer.bodies.get(bodyId);
    return {
      entries: window.mcl_web.viewer.getPickAppearances().map((entry) => ({
        mode: entry.pick.mode,
        color: entry.color,
        opacity: entry.opacity,
      })),
      materials: Array.isArray(record?.mesh.material) ? record.mesh.material.length : 1,
      group: record?.mesh.geometry.groups?.[0]?.materialIndex ?? null,
    };
  }, face.bodyId);
  console.log('  element appearance:', appearance);
  if (
    appearance.entries.length !== 1 ||
    appearance.entries[0].color !== '#ff0000' ||
    Math.abs(appearance.entries[0].opacity - 0.4) > 0.001 ||
    appearance.materials !== 2 ||
    appearance.group !== 1
  ) {
    throw new Error(`element appearance was not applied: ${JSON.stringify(appearance)}`);
  }

  // A node-level colour edit takes priority and drops the per-face override.
  const originalColor = await page.evaluate(
    (nodeId) => window.mcl_web.getTreeModel().get(nodeId)?.color ?? '#ffffff',
    sampleId,
  );
  await page.evaluate((nodeId) => {
    const node = window.mcl_web.getTreeModel().get(nodeId);
    node.color = '#00ff00';
    window.mcl_web.refreshBodyAppearance();
  }, sampleId);
  await wait(200);
  const afterNodeColor = await page.evaluate((bodyId) => {
    const record = window.mcl_web.viewer.bodies.get(bodyId);
    return {
      entries: window.mcl_web.viewer.getPickAppearances().length,
      materials: Array.isArray(record?.mesh.material) ? record.mesh.material.length : 1,
    };
  }, face.bodyId);
  if (afterNodeColor.entries !== 0 || afterNodeColor.materials !== 1) {
    throw new Error(`node colour did not clear the element override: ${JSON.stringify(afterNodeColor)}`);
  }
  await page.evaluate(({ nodeId, color }) => {
    const node = window.mcl_web.getTreeModel().get(nodeId);
    node.color = color;
    window.mcl_web.refreshBodyAppearance();
  }, { nodeId: sampleId, color: originalColor });

  // Reference planes and origin triad, with their Settings switches.
  await page.evaluate(() => window.mcl_web.getDocks().activatePanel('settings'));
  await page.waitForSelector('#reference-planes-enabled', { state: 'visible' });
  const referenceState = () =>
    page.evaluate(() => ({
      planes: window.mcl_web.viewer.isReferencePlanesVisible(),
      axes: window.mcl_web.viewer.isOriginAxesVisible(),
      planeChildren: window.mcl_web.viewer.referencePlanes.children.length,
      axisChildren: window.mcl_web.viewer.originAxes.children.length,
      labels: window.mcl_web.viewer.referenceLabels.children.length,
      planesChecked: document.querySelector('#reference-planes-enabled')?.checked,
      axesChecked: document.querySelector('#origin-axes-enabled')?.checked,
      planesStored: localStorage.getItem('mcl_web_reference_planes'),
      axesStored: localStorage.getItem('mcl_web_origin_axes'),
    }));
  let refs = await referenceState();
  console.log('  reference helpers:', refs);
  if (
    !refs.planes ||
    !refs.axes ||
    refs.planeChildren !== 6 ||
    refs.axisChildren !== 3 ||
    refs.labels !== 3 ||
    !refs.planesChecked ||
    !refs.axesChecked
  ) {
    throw new Error(`reference helpers are not shown by default: ${JSON.stringify(refs)}`);
  }
  await page.uncheck('#reference-planes-enabled');
  await wait(150);
  refs = await referenceState();
  if (refs.planes || refs.planesStored !== '0') {
    throw new Error(`reference planes were not hidden: ${JSON.stringify(refs)}`);
  }
  await page.check('#reference-planes-enabled');
  await page.uncheck('#origin-axes-enabled');
  await wait(150);
  refs = await referenceState();
  if (refs.axes || refs.axesStored !== '0') {
    throw new Error(`origin axes were not hidden: ${JSON.stringify(refs)}`);
  }
  await page.check('#origin-axes-enabled');
  await wait(150);
  refs = await referenceState();
  if (!refs.planes || !refs.axes) {
    throw new Error(`reference helpers were not restored: ${JSON.stringify(refs)}`);
  }
  await page.evaluate(() => window.mcl_web.getDocks().activatePanel('geometry'));
});

await step('view cube toggle and axis triad', async () => {
  const gizmoState = () =>
    page.evaluate(() => {
      const axis = document.querySelector('#axis-gizmo');
      const canvas = document.querySelector('#axis-canvas');
      const context = canvas.getContext('2d');
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
      let painted = 0;
      for (let i = 3; i < pixels.length; i += 4) {
        if (pixels[i] > 0) painted += 1;
      }
      return {
        cubeVisible: window.mcl_web.viewer.viewCubeVisible,
        cubeHidden: document.querySelector('#view-cube').classList.contains('is-hidden'),
        axisHidden: axis.classList.contains('is-hidden'),
        axisWidth: axis.getBoundingClientRect().width,
        painted,
        pressed: document.querySelector('#btn-cube').getAttribute('aria-pressed'),
        stored: localStorage.getItem('mcl_web_viewcube'),
      };
    });

  let state = await gizmoState();
  console.log('  cube on:', state);
  if (!state.cubeVisible || state.cubeHidden || !state.axisHidden) {
    throw new Error('view cube should be visible and the axis triad hidden by default');
  }

  await page.click('#btn-cube');
  await wait(400);
  state = await gizmoState();
  console.log('  cube off:', state);
  if (state.cubeVisible || !state.cubeHidden || state.axisHidden) {
    throw new Error('cube toggle did not reveal the axis triad');
  }
  if (state.axisWidth < 100 || state.painted < 200) {
    throw new Error('axis triad canvas was not rendered');
  }
  if (state.pressed !== 'false' || state.stored !== '0') {
    throw new Error('cube toggle state was not reflected in the UI or storage');
  }
  await page.screenshot({ path: `${OUT}/16-axis-gizmo.png` });

  await page.click('#btn-cube');
  await wait(400);
  state = await gizmoState();
  if (!state.cubeVisible || state.cubeHidden || !state.axisHidden) {
    throw new Error('cube toggle did not restore the view cube');
  }
  if (state.pressed !== 'true' || state.stored !== '1') {
    throw new Error('restored cube state was not persisted');
  }
});

await step('CAD mouse navigation', async () => {
  const damping = await page.evaluate(() => window.mcl_web.viewer.controls.enableDamping);
  if (damping) throw new Error('camera damping still adds inertia to the mouse');

  // A left click selects without moving the camera. Aim at empty space so the
  // click cannot open a pick tree entry that the later steps would miss.
  await clearInspection();
  let before = await cameraState();
  await page.mouse.move(340, 200);
  await page.mouse.down({ button: 'left' });
  await page.mouse.up({ button: 'left' });
  await settleCamera();
  let after = await cameraState();
  if (maxDiff(before.position, after.position) > 1e-4) {
    throw new Error('left click moved the camera');
  }

  // Left drag restores direct-manipulation orbit.
  before = after;
  await page.mouse.move(700, 450);
  await page.mouse.down({ button: 'left' });
  await page.mouse.move(800, 520, { steps: 8 });
  const leftOrbiting = await page.evaluate(() =>
    document.querySelector('#viewport').classList.contains('is-orbiting'),
  );
  await page.mouse.up({ button: 'left' });
  await settleCamera();
  after = await cameraState();
  if (!leftOrbiting) throw new Error('left drag did not set the orbit cursor');
  if (maxDiff(before.position, after.position) < 1) {
    throw new Error('left drag did not orbit the camera');
  }

  // Middle drag also orbits.
  before = after;
  await page.mouse.move(700, 450);
  await page.mouse.down({ button: 'middle' });
  const orbiting = await page.evaluate(() =>
    document.querySelector('#viewport').classList.contains('is-orbiting'),
  );
  await page.mouse.move(790, 450, { steps: 10 });
  await page.mouse.up({ button: 'middle' });
  await settleCamera();
  after = await cameraState();
  if (!orbiting) throw new Error('middle drag did not set the orbit cursor');
  let dot = before.quaternion.reduce(
    (sum, value, index) => sum + value * after.quaternion[index],
    0,
  );
  if (Math.abs(dot) > 0.9999) throw new Error('middle drag did not orbit the camera');

  // Right drag pans the target without rotating.
  before = after;
  await page.mouse.move(700, 450);
  await page.mouse.down({ button: 'right' });
  const panning = await page.evaluate(() =>
    document.querySelector('#viewport').classList.contains('is-panning'),
  );
  await page.mouse.move(760, 500, { steps: 8 });
  await page.mouse.up({ button: 'right' });
  await settleCamera();
  after = await cameraState();
  if (!panning) throw new Error('right drag did not set the pan cursor');
  if (maxDiff(before.target, after.target) < 1) {
    throw new Error('right drag did not pan the camera');
  }
  dot = before.quaternion.reduce(
    (sum, value, index) => sum + value * after.quaternion[index],
    0,
  );
  if (Math.abs(dot) < 0.9999) throw new Error('right drag rotated instead of panning');
  const menuAfterPan = await page.evaluate(() => {
    const open = [...document.querySelectorAll('.context-menu')].find(
      (candidate) => candidate.hidden === false,
    );
    return Boolean(open?.querySelector('[data-context-item="viewer-fit"]'));
  });
  if (menuAfterPan) {
    throw new Error('right drag opened the viewport context menu');
  }

  // Shift + left drag is reserved for box selection, so it must not orbit.
  const boxBefore = await cameraState();
  await page.mouse.move(400, 240);
  await page.keyboard.down('Shift');
  await page.mouse.down({ button: 'left' });
  await page.mouse.move(520, 320, { steps: 6 });
  const boxing = await page.evaluate(() =>
    document.querySelector('#viewport').classList.contains('is-boxing'),
  );
  await page.mouse.up({ button: 'left' });
  await page.keyboard.up('Shift');
  await settleCamera();
  const boxAfter = await cameraState();
  if (!boxing) throw new Error('Shift + left drag did not start box selection');
  if (maxDiff(boxBefore.position, boxAfter.position) > 1e-4) {
    throw new Error('Shift + left drag orbited instead of box-selecting');
  }
  await clearInspection();

  // Wheel zooms towards the pointer.
  before = await cameraState();
  await page.mouse.move(700, 450);
  await page.mouse.wheel(0, -240);
  await settleCamera();
  after = await cameraState();
  console.log('  zoom:', before.zoom.toFixed(3), '->', after.zoom.toFixed(3));
  if (after.zoom <= before.zoom * 1.02) throw new Error('wheel did not zoom in');

  // Trackball rotation must keep moving past the poles; OrbitControls used to
  // clamp after the first vertical drag and then stop responding.
  await selectView('iso');
  await wait(620);
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    before = await cameraState();
    await page.mouse.move(760, 430);
    await page.mouse.down({ button: 'middle' });
    await page.mouse.move(760, 190, { steps: 12 });
    await page.mouse.up({ button: 'middle' });
    await settleCamera();
    after = await cameraState();
    if (maxDiff(before.position, after.position) < 1) {
      throw new Error(`vertical drag ${attempt} clamped at the pole`);
    }
  }
  const upState = await page.evaluate(() => {
    const up = window.mcl_web.viewer.camera.up;
    return {
      length: up.length(),
      finite: [up.x, up.y, up.z].every(Number.isFinite),
    };
  });
  if (!upState.finite || Math.abs(upState.length - 1) > 1e-3) {
    throw new Error('camera up vector drifted after repeated tumbles');
  }

  // A standard top view swaps camera.up to +Y; horizontal dragging must still
  // orbit instead of being cancelled by the up-vector change.
  await selectView('top');
  await wait(650);
  before = await cameraState();
  await page.mouse.move(760, 430);
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(940, 430, { steps: 12 });
  await page.mouse.up({ button: 'middle' });
  await settleCamera();
  after = await cameraState();
  if (maxDiff(before.position, after.position) < 1) {
    throw new Error('top view could not orbit horizontally');
  }

  // Restore a known view for the screenshots that follow.
  await selectView('iso');
  await wait(600);
  await page.click('#btn-fit');
  await wait(500);
});

await step('theme switching', async () => {
  await page.click('[data-theme-mode="dark"]');
  await wait(500);
  const dark = await page.evaluate(() => {
    const scrollTargets = [
      '#dock-left .settings-body',
      '#dock-left .pm-services-body',
      '#dock-bottom .log-list',
      '#dock-right .inspector-body',
    ];
    return {
      theme: document.documentElement.dataset.theme,
      mode: document.documentElement.dataset.themeMode,
      colorScheme: getComputedStyle(document.documentElement).colorScheme,
      scrollbars: scrollTargets.map((selector) => ({
        selector,
        color: getComputedStyle(document.querySelector(selector)).scrollbarColor,
      })),
    };
  });
  console.log('  dark scrollbars:', dark.colorScheme, dark.scrollbars);
  if (dark.theme !== 'dark') throw new Error('dark theme not applied');
  if (dark.colorScheme !== 'dark') {
    throw new Error(`dark color-scheme not applied: ${dark.colorScheme}`);
  }
  if (dark.scrollbars.some((entry) => !entry.color || entry.color.startsWith('auto'))) {
    throw new Error(`scrollbars are not themed in dark mode: ${JSON.stringify(dark.scrollbars)}`);
  }
  await page.mouse.move(720, 60);
  await wait(250);
  await page.screenshot({ path: `${OUT}/08-dark.png` });

  await page.click('[data-theme-mode="light"]');
  await wait(450);
  if ((await page.evaluate(() => document.documentElement.dataset.theme)) !== 'light') {
    throw new Error('light theme not applied');
  }
  await page.mouse.move(720, 60);
  await wait(250);
  await page.screenshot({ path: `${OUT}/09-light.png` });

  await page.emulateMedia({ colorScheme: 'dark' });
  await page.click('[data-theme-mode="system"]');
  await page.waitForFunction(
    () => document.documentElement.dataset.theme === 'dark',
    null,
    { timeout: 5000 },
  );
  const system = await page.evaluate(() => ({
    theme: document.documentElement.dataset.theme,
    mode: document.documentElement.dataset.themeMode,
    stored: localStorage.getItem('mcl_web_theme'),
  }));
  console.log('  system theme:', system);
  if (system.theme !== 'dark' || system.mode !== 'system') {
    throw new Error('system theme did not follow prefers-color-scheme');
  }
  await page.mouse.move(720, 60);
  await wait(250);
  await page.screenshot({ path: `${OUT}/10-system-dark.png` });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.waitForFunction(
    () => document.documentElement.dataset.theme === 'light',
    null,
    { timeout: 5000 },
  );
  await page.click('[data-theme-mode="dark"]');
  await wait(400);
});

await step('English / Chinese interface switch', async () => {
  const languageState = () =>
    page.evaluate(() => ({
      lang: document.documentElement.lang,
      dataset: document.documentElement.dataset.language,
      stored: localStorage.getItem('mcl_web_lang'),
      langCode: document.querySelector('#lang-code')?.textContent,
      modeLabel: document.querySelector('[data-mode="wire"] .tool-label')?.textContent,
      triggerLabel: document.querySelector('#pick-mode-label')?.textContent,
      renderTriggerLabel: document.querySelector('#render-mode-label')?.textContent,
      snapshotLabel: document.querySelector('#btn-output-model .tool-label')?.textContent,
      viewLabel: document.querySelector('[data-view="iso"] .tool-label')?.textContent,
      menuLabel: document.querySelector('#menu-trigger-file .tool-label')?.textContent,
      uploadLabel: document.querySelector('[data-menu-item="upload-source"] .menu-item-label')
        ?.textContent,
      treeHeading: document.querySelector('[data-i18n="tree.heading"]')?.textContent,
      primitiveHeading: document.querySelector('[data-i18n="primitive.heading"]')?.textContent,
      inspectorHeading: document.querySelector('[data-i18n="inspector.heading"]')?.textContent,
      treeAdd: document.querySelector('#btn-new-node')?.getAttribute('aria-label'),
      category: document.querySelector('#pick-tree [data-category="face"] .pick-cat-label')
        ?.textContent,
      tabLabels: [...document.querySelectorAll('#dock-left .dock-tab-label')].map(
        (element) => element.textContent,
      ),
      tip: document.querySelector('[data-mode="face"]')?.dataset.tip,
      hint: document.querySelector('#hint-mode')?.textContent,
      cubeTitle: document.querySelector('#view-cube')?.getAttribute('title'),
      settingsTimeoutHint: document.querySelector('#pm-timeout-hint')?.textContent ?? '',
      settingsMemoryHint: document.querySelector('#kernel-memory-hint')?.textContent ?? '',
    }));

  if ((await languageState()).dataset !== 'zh') throw new Error('Chinese is not the default');
  await page.click('#btn-lang');
  await wait(350);
  const english = await languageState();
  console.log('  English:', english);
  if (english.lang !== 'en' || english.dataset !== 'en' || english.stored !== 'en') {
    throw new Error('English language was not applied or persisted');
  }
  if (english.langCode !== '中文') throw new Error('language switch label did not flip to 中文');
  if (english.modeLabel !== 'Wire' || english.viewLabel !== 'Iso') {
    throw new Error('toolbar labels were not translated');
  }
  // The dropdown trigger follows the active mode's localized label.
  if (english.triggerLabel !== 'Edge') {
    throw new Error(`pick trigger label was not translated: ${english.triggerLabel}`);
  }
  if (english.renderTriggerLabel !== 'Solid' || english.snapshotLabel !== 'Model four views') {
    throw new Error(
      `display/snapshot labels were not translated: ${JSON.stringify({
        render: english.renderTriggerLabel,
        snapshot: english.snapshotLabel,
      })}`,
    );
  }
  if (english.menuLabel !== 'File' || english.uploadLabel !== 'Upload source…') {
    throw new Error('File menu labels were not translated');
  }
  if (
    english.treeHeading !== 'Geometry tree' ||
    english.primitiveHeading !== 'Primitives' ||
    english.inspectorHeading !== 'Properties'
  ) {
    throw new Error('panel labels were not translated');
  }
  if (english.treeAdd !== 'New geometry') throw new Error('tree button was not translated');
  if (english.tabLabels.join() !== 'Tree,Primitives,PM services,Workspace,Settings,AI settings') {
    throw new Error(`dock tab labels were not translated: ${english.tabLabels.join()}`);
  }
  if (english.category !== 'Face') throw new Error('pick tree categories were not translated');
  if (english.tip !== 'Face picking' || english.hint !== 'Edge picking') {
    throw new Error('tooltips or pick hint were not translated');
  }
  if (!english.cubeTitle?.startsWith('View cube:')) {
    throw new Error('view cube title was not translated');
  }
  if (
    !english.settingsTimeoutHint.includes('Current response timeout') ||
    !english.settingsMemoryHint.includes('Current pre-allocation target')
  ) {
    throw new Error(
      `dynamic settings hints were not translated: ${JSON.stringify({
        timeout: english.settingsTimeoutHint,
        memory: english.settingsMemoryHint,
      })}`,
    );
  }
  await page.mouse.move(700, 450);
  await wait(250);
  await page.screenshot({ path: `${OUT}/17-english.png` });

  await page.click('#btn-lang');
  await wait(350);
  const chinese = await languageState();
  if (chinese.lang !== 'zh-CN' || chinese.dataset !== 'zh' || chinese.stored !== 'zh') {
    throw new Error('switching back to Chinese failed');
  }
  if (
    chinese.modeLabel !== '线环' ||
    chinese.renderTriggerLabel !== '实体' ||
    chinese.snapshotLabel !== '模型四视图' ||
    chinese.inspectorHeading !== '属性'
  ) {
    throw new Error('Chinese labels were not restored');
  }
  if (
    !chinese.settingsTimeoutHint.includes('当前响应超时') ||
    !chinese.settingsMemoryHint.includes('当前预分配目标')
  ) {
    throw new Error('Chinese dynamic settings hints were not restored');
  }
});

await step('settings tab edits the PM service address and auto-execute switch', async () => {
  const readSettings = () =>
    page.evaluate(() => ({
      stored: localStorage.getItem('mcl_web_pm_url'),
      value: document.querySelector('#pm-service-url')?.value ?? '',
      hint: document.querySelector('#pm-service-hint')?.textContent ?? '',
      services: window.mcl_web.getPmServices(),
      servicesStored: localStorage.getItem('mcl_web_pm_services'),
      settings: window.mcl_web.getPmSettings(),
      autoChecked: document.querySelector('#pm-auto-execute')?.checked ?? null,
      autoStored: localStorage.getItem('mcl_web_pm_auto_execute'),
      batchChecked: document.querySelector('#pm-batch-evaluate')?.checked ?? null,
      batchStored: localStorage.getItem('mcl_web_pm_batch_evaluate'),
      timeoutValue: document.querySelector('#pm-timeout-seconds')?.value ?? '',
      timeoutHint: document.querySelector('#pm-timeout-hint')?.textContent ?? '',
      timeoutStored: localStorage.getItem('mcl_web_pm_timeout_s'),
      kernelMemoryValue: document.querySelector('#kernel-memory-mb')?.value ?? '',
      kernelMemoryHint:
        document.querySelector('#kernel-memory-hint')?.textContent ?? '',
      kernelMemoryStatus:
        document.querySelector('#kernel-memory-status')?.textContent ?? '',
      kernelMemoryStored: localStorage.getItem('mcl_web_kernel_memory_mb'),
      kernelMemorySettings: window.mcl_web.getKernelMemorySettings(),
      backfaceChecked:
        document.querySelector('#backface-color-enabled')?.checked ?? null,
      backfaceStored: localStorage.getItem('mcl_web_backface_color'),
      backfaceSides: [...window.mcl_web.viewer.bodies.values()].map(
        (record) => record.material.side,
      ),
      sketchProjectionChecked:
        document.querySelector('#sketch-high-precision-projection')?.checked ?? null,
      sketchProjectionStored: localStorage.getItem(
        'mcl_web_sketch_high_precision_projection',
      ),
      sketchProjectionMode: window.mcl_web.getSketchProjectionMode(),
    }));

  await activateDockTab('settings');
  if ((await page.evaluate(() => window.mcl_web.getBodies().length)) === 0) {
    await page.evaluate(() => window.mcl_web.createSampleNode());
    await wait(500);
  }
  const initial = await readSettings();
  console.log('  settings:', initial);
  if (initial.stored !== null) throw new Error('legacy PM service override should start empty');
  if (initial.value !== '') {
    throw new Error('the old single-service address input is still in Settings');
  }
  if (initial.services.length !== 1) {
    throw new Error(`expected one seeded PM service: ${JSON.stringify(initial.services)}`);
  }
  if (
    initial.services[0].url !== initial.settings.defaultServiceUrl ||
    initial.settings.serviceUrl !== initial.settings.defaultServiceUrl
  ) {
    throw new Error('the seeded PM service is not the default');
  }
  if (
    !(await page.locator('#btn-open-pm-services').count()) ||
    !(await page.locator('#pm-service-list').count())
  ) {
    throw new Error('PM service management is not integrated in the left panel');
  }
  if (!initial.settings.autoExecute || !initial.autoChecked || initial.autoStored !== null) {
    throw new Error('auto-execute should default to on without a stored override');
  }
  if (!initial.settings.batchEvaluate || !initial.batchChecked || initial.batchStored !== null) {
    throw new Error('batch PM import should default to on without a stored override');
  }
  if (
    initial.settings.backfaceColored ||
    initial.backfaceChecked ||
    initial.backfaceStored !== null
  ) {
    throw new Error('back-face colour should default to off without a stored override');
  }
  if (
    !initial.sketchProjectionChecked ||
    initial.sketchProjectionStored !== null ||
    initial.sketchProjectionMode !== 'smlib'
  ) {
    throw new Error(
      `high-precision sketch projection should default to on: ${JSON.stringify(initial)}`,
    );
  }
  if (
    initial.backfaceSides.length === 0 ||
    initial.backfaceSides.some((side) => side !== 0)
  ) {
    throw new Error(
      `body materials should start front-sided: ${JSON.stringify(initial.backfaceSides)}`,
    );
  }
  if (
    initial.timeoutStored !== null ||
    Number(initial.timeoutValue) !== initial.settings.timeoutSeconds ||
    initial.settings.timeoutSeconds !== initial.settings.defaultTimeoutSeconds
  ) {
    throw new Error(`timeout setting does not start at the default: ${JSON.stringify(initial)}`);
  }
  if (!initial.timeoutHint.includes(String(initial.settings.timeoutSeconds))) {
    throw new Error('timeout hint does not show the current seconds value');
  }
  if (
    initial.kernelMemoryStored !== null ||
    Number(initial.kernelMemoryValue) !== 128 ||
    initial.kernelMemorySettings.memoryMb !== 128 ||
    initial.kernelMemorySettings.appliedMemoryMb < 128 ||
    !initial.kernelMemoryHint.includes('128') ||
    !initial.kernelMemoryStatus.includes('128')
  ) {
    throw new Error(
      `kernel memory does not start at the default: ${JSON.stringify(initial)}`,
    );
  }

  // Service addresses are managed in the dedicated left panel now.
  await page.click('#btn-open-pm-services');
  await page.waitForFunction(
    () => document.querySelector('[data-dock-tab="pm-services"]')?.getAttribute('aria-selected') === 'true',
    null,
    { timeout: 3000 },
  );
  const servicePanel = () =>
    page.evaluate(() => ({
      services: window.mcl_web.getPmServices(),
      defaultUrl: window.mcl_web.getPmSettings().serviceUrl,
      stored: localStorage.getItem('mcl_web_pm_services'),
      legacy: localStorage.getItem('mcl_web_pm_url'),
      text: document.querySelector('#pm-service-list')?.innerText ?? '',
      error: document.querySelector('#pm-service-add-hint')?.textContent ?? '',
    }));

  await page.fill('#pm-service-name', 'Local service');
  await page.fill('#pm-service-url-new', '127.0.0.1:9123/');
  await page.click('#btn-add-pm-service');
  await page.waitForFunction(() => window.mcl_web.getPmServices().length === 2, null, {
    timeout: 5000,
  });
  const added = await servicePanel();
  console.log('  added PM service:', added);
  if (
    !added.services.some(
      (service) =>
        service.url === 'http://127.0.0.1:9123' && service.name === 'Local service',
    )
  ) {
    throw new Error('PM service was not added with its normalised address and name');
  }
  if (!added.stored || JSON.parse(added.stored).services.length !== 2) {
    throw new Error('PM service registry was not persisted');
  }

  await page.click(
    '[data-pm-service-url="http://127.0.0.1:9123"] [data-pm-service-action="default"]',
  );
  await page.waitForFunction(
    () => window.mcl_web.getPmSettings().serviceUrl === 'http://127.0.0.1:9123',
    null,
    { timeout: 3000 },
  );
  const defaulted = await servicePanel();
  if (defaulted.legacy !== 'http://127.0.0.1:9123') {
    throw new Error('the default service was not mirrored for legacy readers');
  }

  // The PM editor must use the default service's runtime endpoint.
  await activateDockTab('geometry');
  await page.click('#btn-new-pm');
  await page.waitForFunction(
    () => document.querySelector('#script-modal')?.classList.contains('is-open'),
    null,
    { timeout: 5000 },
  );
  const editorEndpoint = await page.locator('#script-available').textContent();
  if (!editorEndpoint?.includes('http://127.0.0.1:9123/api/v1/pm/evaluate')) {
    throw new Error(`PM editor shows a stale endpoint: ${editorEndpoint}`);
  }
  await page.click('#script-cancel');
  await page.waitForFunction(
    () => !document.querySelector('#script-modal')?.classList.contains('is-open'),
    null,
    { timeout: 5000 },
  );

  await page.evaluate(() => window.mcl_web.getDocks().activatePanel('pm-services'));
  await wait(150);

  // Edit the optional display name.
  await page.click(
    '[data-pm-service-url="http://127.0.0.1:9123"] [data-pm-service-action="edit"]',
  );
  await page.fill('[data-pm-service-edit-name]', 'Renamed service');
  await page.click('[data-pm-service-edit-url]');
  await page.click(
    '[data-pm-service-url="http://127.0.0.1:9123"] [data-pm-service-action="save"]',
  );
  await page.waitForFunction(
    () =>
      window.mcl_web.getPmServices().some(
        (service) =>
          service.url === 'http://127.0.0.1:9123' &&
          service.name === 'Renamed service',
      ),
    null,
    { timeout: 3000 },
  );

  // Invalid and duplicate addresses are rejected without changing the list.
  await page.fill('#pm-service-name', '');
  await page.fill('#pm-service-url-new', 'ftp://invalid.example');
  await page.click('#btn-add-pm-service');
  await page.waitForFunction(
    () => (document.querySelector('#pm-service-add-hint')?.textContent ?? '').includes('无效'),
    null,
    { timeout: 3000 },
  );
  await page.fill('#pm-service-url-new', 'http://127.0.0.1:8000');
  await page.click('#btn-add-pm-service');
  await page.waitForFunction(
    () => (document.querySelector('#pm-service-add-hint')?.textContent ?? '').includes('已存在'),
    null,
    { timeout: 3000 },
  );
  if ((await servicePanel()).services.length !== 2) {
    throw new Error('rejected addresses changed the PM service list');
  }

  // Editing the URL follows through to the default and existing routing.
  await page.click(
    '[data-pm-service-url="http://127.0.0.1:9123"] [data-pm-service-action="edit"]',
  );
  await page.fill('[data-pm-service-edit-url]', '127.0.0.1:9124/');
  await page.click(
    '[data-pm-service-url="http://127.0.0.1:9123"] [data-pm-service-action="save"]',
  );
  await page.waitForFunction(
    () =>
      window.mcl_web.getPmServices().some(
        (service) => service.url === 'http://127.0.0.1:9124',
      ) && window.mcl_web.getPmSettings().serviceUrl === 'http://127.0.0.1:9124',
    null,
    { timeout: 3000 },
  );

  // Deleting it restores the seeded service as the default.
  await page.click(
    '[data-pm-service-url="http://127.0.0.1:9124"] [data-pm-service-action="delete"]',
  );
  await page.click(
    '[data-pm-service-url="http://127.0.0.1:9124"] [data-pm-service-action="delete-confirm"]',
  );
  await page.waitForFunction(
    () => window.mcl_web.getPmServices().length === 1,
    null,
    { timeout: 3000 },
  );
  const reset = await servicePanel();
  console.log('  PM service reset:', reset);
  if (reset.defaultUrl !== reset.services[0].url) {
    throw new Error('deleting the default service did not promote another one');
  }
  if (reset.legacy !== null && reset.services[0].url === 'http://127.0.0.1:8000') {
    throw new Error('legacy override was not cleared when the default became the seed');
  }

  // Response timeout is configured in seconds and used by the next request.
  await activateDockTab('settings');
  await page.fill('#pm-timeout-seconds', '7.5');
  await page.click('#btn-save-pm-timeout');
  await wait(200);
  const timeoutSaved = await readSettings();
  if (
    timeoutSaved.timeoutStored !== '7.5' ||
    timeoutSaved.settings.timeoutSeconds !== 7.5 ||
    Number(timeoutSaved.timeoutValue) !== 7.5 ||
    !timeoutSaved.timeoutHint.includes('7.5')
  ) {
    throw new Error(`timeout setting was not saved: ${JSON.stringify(timeoutSaved)}`);
  }

  // An invalid timeout leaves the stored value untouched.
  await page.fill('#pm-timeout-seconds', '0');
  await page.click('#btn-save-pm-timeout');
  await wait(200);
  const timeoutInvalid = await readSettings();
  if (
    timeoutInvalid.settings.timeoutSeconds !== 7.5 ||
    timeoutInvalid.timeoutStored !== '7.5' ||
    Number(timeoutInvalid.timeoutValue) !== 7.5
  ) {
    throw new Error(`invalid timeout replaced the saved value: ${JSON.stringify(timeoutInvalid)}`);
  }

  await page.click('#btn-reset-pm-timeout');
  await wait(200);
  const timeoutReset = await readSettings();
  if (
    timeoutReset.timeoutStored !== null ||
    timeoutReset.settings.timeoutSeconds !== timeoutReset.settings.defaultTimeoutSeconds
  ) {
    throw new Error(`timeout reset did not restore the default: ${JSON.stringify(timeoutReset)}`);
  }

  await page.fill('#kernel-memory-mb', '256');
  await page.click('#btn-save-kernel-memory');
  await wait(200);
  const kernelSaved = await readSettings();
  if (
    kernelSaved.kernelMemoryStored !== '256' ||
    Number(kernelSaved.kernelMemoryValue) !== 256 ||
    kernelSaved.kernelMemorySettings.memoryMb !== 256 ||
    !kernelSaved.kernelMemoryHint.includes('256') ||
    !kernelSaved.kernelMemoryStatus.includes('256')
  ) {
    throw new Error(`kernel memory was not saved: ${JSON.stringify(kernelSaved)}`);
  }

  await page.fill('#kernel-memory-mb', '0');
  await page.click('#btn-save-kernel-memory');
  await wait(200);
  const kernelInvalid = await readSettings();
  if (
    kernelInvalid.kernelMemoryStored !== '256' ||
    Number(kernelInvalid.kernelMemoryValue) !== 256 ||
    kernelInvalid.kernelMemorySettings.memoryMb !== 256
  ) {
    throw new Error(
      `invalid kernel memory replaced the saved value: ${JSON.stringify(kernelInvalid)}`,
    );
  }

  await page.click('#btn-reset-kernel-memory');
  await wait(200);
  const kernelReset = await readSettings();
  if (
    kernelReset.kernelMemoryStored !== null ||
    Number(kernelReset.kernelMemoryValue) !== 128 ||
    kernelReset.kernelMemorySettings.memoryMb !== 128 ||
    !kernelReset.kernelMemoryStatus.includes('128')
  ) {
    throw new Error(
      `kernel memory reset did not restore the default: ${JSON.stringify(kernelReset)}`,
    );
  }

  await page.uncheck('#pm-auto-execute');
  await wait(200);
  const autoOff = await readSettings();
  if (autoOff.settings.autoExecute || autoOff.autoChecked || autoOff.autoStored !== '0') {
    throw new Error(`auto-execute switch did not turn off: ${JSON.stringify(autoOff)}`);
  }
  await page.check('#pm-auto-execute');
  await wait(200);
  const autoOn = await readSettings();
  if (!autoOn.settings.autoExecute || !autoOn.autoChecked || autoOn.autoStored !== '1') {
    throw new Error(`auto-execute switch did not turn back on: ${JSON.stringify(autoOn)}`);
  }
  await page.uncheck('#pm-batch-evaluate');
  await wait(200);
  const batchOff = await readSettings();
  if (batchOff.settings.batchEvaluate || batchOff.batchChecked || batchOff.batchStored !== '0') {
    throw new Error(`batch PM import switch did not turn off: ${JSON.stringify(batchOff)}`);
  }
  await page.check('#pm-batch-evaluate');
  await wait(200);
  const batchOn = await readSettings();
  if (!batchOn.settings.batchEvaluate || !batchOn.batchChecked || batchOn.batchStored !== '1') {
    throw new Error(`batch PM import switch did not turn back on: ${JSON.stringify(batchOn)}`);
  }

  const readBrepVersion = () =>
    page.evaluate(() => ({
      settings: window.mcl_web.getPmSettings().brepVersion,
      select: document.querySelector('#brep-write-version')?.value ?? null,
      stored: localStorage.getItem('mcl_web_brep_write_version'),
    }));
  const brepDefault = await readBrepVersion();
  console.log('  BREP version default:', brepDefault);
  if (brepDefault.settings !== 'v3' || brepDefault.select !== 'v3' || brepDefault.stored !== null) {
    throw new Error(`unexpected default BREP version: ${JSON.stringify(brepDefault)}`);
  }
  await page.selectOption('#brep-write-version', 'v1');
  await wait(200);
  const brepV1 = await readBrepVersion();
  if (brepV1.settings !== 'v1' || brepV1.select !== 'v1' || brepV1.stored !== 'v1') {
    throw new Error(`BREP version did not switch to V1: ${JSON.stringify(brepV1)}`);
  }
  await page.selectOption('#brep-write-version', 'v3');
  await wait(200);

  await page.check('#backface-color-enabled');
  await wait(250);
  const backfaceOn = await readSettings();
  console.log('  back-face colour on:', backfaceOn);
  if (
    !backfaceOn.settings.backfaceColored ||
    !backfaceOn.backfaceChecked ||
    backfaceOn.backfaceStored !== '1' ||
    !(await page.evaluate(() => window.mcl_web.viewer.getBackfaceColored())) ||
    backfaceOn.backfaceSides.some((side) => side !== 2)
  ) {
    throw new Error(`back-face colour was not enabled: ${JSON.stringify(backfaceOn)}`);
  }
  await page.uncheck('#backface-color-enabled');
  await wait(250);
  const backfaceOff = await readSettings();
  if (
    backfaceOff.settings.backfaceColored ||
    backfaceOff.backfaceChecked ||
    backfaceOff.backfaceStored !== '0' ||
    backfaceOff.backfaceSides.some((side) => side !== 0)
  ) {
    throw new Error(`back-face colour did not turn off: ${JSON.stringify(backfaceOff)}`);
  }

  await page.uncheck('#sketch-high-precision-projection');
  await wait(200);
  const projectionOff = await readSettings();
  if (
    projectionOff.sketchProjectionChecked ||
    projectionOff.sketchProjectionStored !== '0' ||
    projectionOff.sketchProjectionMode !== 'mesh'
  ) {
    throw new Error(
      `high-precision sketch projection did not turn off: ${JSON.stringify(projectionOff)}`,
    );
  }
  await page.check('#sketch-high-precision-projection');
  await wait(200);
  const projectionOn = await readSettings();
  if (
    !projectionOn.sketchProjectionChecked ||
    projectionOn.sketchProjectionStored !== '1' ||
    projectionOn.sketchProjectionMode !== 'smlib'
  ) {
    throw new Error(
      `high-precision sketch projection did not turn back on: ${JSON.stringify(projectionOn)}`,
    );
  }
  await activateDockTab('geometry');
});

await step('File menu downloads sources, exports geometry and uploads a node', async () => {
  const nodes = await treeInfo();
  const geometry = nodes.find((node) => node.type === 'geometry' && node.bodyIds.length > 0);
  if (!geometry) throw new Error('no geometry node is available for export');
  await nodeRow(geometry.id).click();
  await wait(250);

  await page.click('#menu-trigger-file');
  const menu = await page.evaluate(() => ({
    expanded: document.querySelector('#menu-trigger-file')?.getAttribute('aria-expanded'),
    dropdownHidden: document.querySelector('.menu-dropdown')?.hidden,
    labels: [...document.querySelectorAll('.menu-item-label')].map(
      (element) => element.textContent,
    ),
    disabled: [...document.querySelectorAll('.menu-item')]
      .filter((element) => element.disabled)
      .map((element) => element.dataset.menuItem),
    sourceBadge: document.querySelector(
      '[data-menu-item="download-source"] .menu-item-badge',
    )?.textContent,
    stepBadge: document.querySelector('[data-menu-item="export-step"] .menu-item-badge')
      ?.textContent,
  }));
  console.log('  menu:', menu);
  if (menu.expanded !== 'true' || menu.dropdownHidden) {
    throw new Error('File menu did not open');
  }
  if (
    menu.labels.join() !==
    '上传源码…,参考模型上传…,下载源码,导出 STEP,导出 BREP,导出 IGES,导出 STL,导入 PM 节点树…,导出选中文件夹…,导出全部 PM 节点…'
  ) {
    throw new Error(`unexpected File menu labels: ${menu.labels.join()}`);
  }
  const unexpectedDisabled = menu.disabled.filter((id) => id !== 'export-pm-folder');
  if (unexpectedDisabled.length) {
    throw new Error(`selected-node actions are disabled: ${unexpectedDisabled.join()}`);
  }
  if (menu.sourceBadge !== 'JS') {
    throw new Error('source badge does not reflect the selected geometry node');
  }
  if (menu.stepBadge !== 'STEP') throw new Error('export format badge is missing');
  // Let the settings toasts fade and the dropdown paint before the docs shot.
  await wait(3300);
  await page.screenshot({ path: `${OUT}/18-file-menu.png` });
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.querySelector('.menu-dropdown')?.hidden === true);

  const source = await downloadFromMenu('download-source');
  const sourceText = source.data.toString('utf8');
  if (source.name !== `${geometry.name}.js`) {
    throw new Error(`unexpected source file name: ${source.name}`);
  }
  if (!sourceText.includes('return') || !sourceText.includes('mcl.')) {
    throw new Error('downloaded JS source does not contain the node script');
  }

  const stepFile = await downloadFromMenu('export-step');
  const stepText = stepFile.data.toString('utf8');
  if (stepFile.name !== `${geometry.name}.step`) {
    throw new Error(`unexpected STEP file name: ${stepFile.name}`);
  }
  if (!stepText.startsWith('ISO-10303-21;')) {
    throw new Error('STEP export is not an ISO-10303-21 document');
  }

  const brepFile = await downloadFromMenu('export-brep');
  const brepText = brepFile.data.toString('utf8');
  if (!brepFile.name.endsWith('.brep') || !brepText.includes('CASCADE Topology')) {
    throw new Error('BREP export is not a CASCADE topology document');
  }

  const igesFile = await downloadFromMenu('export-iges');
  const igesLines = igesFile.data
    .toString('utf8')
    .split(/\r?\n/)
    .filter((line) => line.length > 0);
  if (!igesFile.name.endsWith('.igs')) {
    throw new Error(`unexpected IGES file name: ${igesFile.name}`);
  }
  for (const section of ['S', 'G', 'D', 'T']) {
    if (!igesLines.some((line) => line[72] === section)) {
      throw new Error(`IGES export is missing the ${section} section`);
    }
  }

  const stlFile = await downloadFromMenu('export-stl');
  const stlText = stlFile.data.toString('utf8');
  if (!stlFile.name.endsWith('.stl')) {
    throw new Error(`unexpected STL file name: ${stlFile.name}`);
  }
  if (
    !stlText.startsWith('solid mcl-web-client') ||
    !stlText.includes('facet normal') ||
    !stlText.trimEnd().endsWith('endsolid mcl-web-client')
  ) {
    throw new Error('STL export is not a valid ASCII STL document');
  }
  console.log('  exports:', {
    source: source.name,
    step: stepFile.data.length,
    brep: brepFile.data.length,
    iges: igesFile.data.length,
    stl: stlFile.data.length,
  });

  const dir = await mkdtemp(join(tmpdir(), 'mcl-web-upload-'));
  const uploadPath = join(dir, 'Uploaded Box.js');
  await writeFile(
    uploadPath,
    "// uploaded by the smoke test\nreturn [{ name: 'Uploaded', shape: mcl.box(12, 12, 12) }];\n",
  );
  const before = await page.evaluate(() => ({
    bodies: window.mcl_web.getBodies().length,
    names: window.mcl_web.getBodies().map((body) => body.info.name),
  }));
  await page.setInputFiles('#upload-source', uploadPath);
  await page.waitForFunction(
    (count) => window.mcl_web.getBodies().length === count + 1,
    before.bodies,
    { timeout: 30000 },
  );
  await wait(300);
  const uploaded = await page.evaluate(() => {
    const node = window.mcl_web
      .getTreeModel()
      .roots()
      .flatMap(function flat(entry) {
        return [entry, ...(entry.type === 'folder'
          ? window.mcl_web.getTreeModel().children(entry.id).flatMap(flat)
          : [])];
      })
      .find((candidate) => candidate.name === 'Uploaded Box');
    return {
      type: node?.type ?? null,
      bodyIds: node ? [...node.bodyIds] : [],
      bodies: window.mcl_web.getBodies().map((body) => body.info.name),
      history: window.mcl_web.getHistoryState(),
    };
  });
  console.log('  uploaded:', uploaded);
  if (uploaded.type !== 'geometry') throw new Error('uploaded .js did not create a geometry node');
  if (uploaded.bodyIds.length !== 1) throw new Error('uploaded node did not own one body');
  if (!uploaded.bodies.includes('Uploaded')) {
    throw new Error(`uploaded primitive is missing: ${uploaded.bodies.join()}`);
  }
  if (!uploaded.history.canUndo) throw new Error('upload did not create an undo entry');

  await page.click('#btn-undo');
  await page.waitForFunction(
    (count) => window.mcl_web.getBodies().length === count,
    before.bodies,
    { timeout: 10000 },
  );
  const undone = await page.evaluate(() => ({
    nodes: window.mcl_web
      .getTreeModel()
      .roots()
      .map((node) => node.name),
    bodies: window.mcl_web.getBodies().map((body) => body.info.name),
  }));
  if (undone.nodes.includes('Uploaded Box')) {
    throw new Error('undo did not remove the uploaded node');
  }
  if (undone.bodies.join() !== before.names.join()) {
    throw new Error('undo did not restore the bodies before upload');
  }
});

await step('clear the pick tree', async () => {
  const before = await page.evaluate(() => window.mcl_web.getPickedObjects().length);
  if (before === 0) throw new Error('pick tree was expected to contain picks');
  await activateDockTab('picks');
  const panelLayout = await page.evaluate(() => {
    const panel = document.querySelector('[data-panel-id="picks"]');
    const body = panel.querySelector('.dock-panel-body');
    const tree = panel.querySelector('#pick-tree');
    const button = panel.querySelector('#btn-clear-picks');
    const head = panel.querySelector('.dock-panel-head');
    return {
      hasHead: Boolean(head) && getComputedStyle(head).display !== 'none',
      buttonInBody: Boolean(body?.querySelector('#btn-clear-picks')),
      buttonPosition: getComputedStyle(button).position,
      treeOffset: tree.getBoundingClientRect().top - body.getBoundingClientRect().top,
    };
  });
  console.log('  pick panel layout:', panelLayout);
  if (panelLayout.hasHead || !panelLayout.buttonInBody) {
    throw new Error('the pick panel still has a separate header row');
  }
  if (panelLayout.buttonPosition !== 'absolute') {
    throw new Error('the pick clear action is not floating over the tree');
  }
  if (panelLayout.treeOffset > 12) {
    throw new Error(`the pick tree wastes ${panelLayout.treeOffset}px above the list`);
  }
  await page.click('#btn-clear-picks');
  await wait(250);
  const after = await page.evaluate(() => ({
    picks: window.mcl_web.getPickedObjects().length,
    selections: window.mcl_web.viewer.getSelections().length,
    empty: Boolean(document.querySelector('#pick-tree .panel-empty')),
    disabled: document.querySelector('#btn-clear-picks').disabled,
    badge: document.querySelector('[data-dock-tab="picks"] .dock-tab-badge')?.textContent ?? '',
  }));
  console.log('  cleared:', after);
  if (after.picks !== 0 || after.selections !== 0) throw new Error('pick tree was not cleared');
  if (!after.empty || !after.disabled) throw new Error('pick tree empty state is missing');
  if (after.badge !== '') throw new Error('picks tab badge was not cleared');
});

await step('geometry tree multi-select, batch actions and clipboard', async () => {
  await activateDockTab('geometry');
  await clearInspection();

  let nodes = await treeInfo();
  const folder = nodes.find((node) => node.type === 'folder');
  const bracket = nodes.find((node) => node.name === '示例支架');
  const solo = nodes.find((node) => node.name === '替换块');
  const sphere = nodes.find((node) => node.name === '球图元');
  if (!folder || !bracket || !solo || !sphere) {
    throw new Error('multi-select test needs the folder, sphere and both geometry nodes');
  }
  if (sphere.parentId !== folder.id) throw new Error('sphere is not inside the folder');

  // Shift-click selects the visible range from the anchor to the clicked row.
  await nodeRow(folder.id).click();
  await wait(120);
  await nodeRow(solo.id).click({ modifiers: ['Shift'] });
  await wait(200);
  const expectedRange = await page.evaluate(
    ({ anchorId, targetId }) => {
      const model = window.mcl_web.getTreeModel();
      const order = [];
      const visit = (list) => {
        for (const node of list) {
          order.push(node.id);
          if (node.type === 'folder' && node.expanded) visit(model.children(node.id));
        }
      };
      visit(model.roots());
      const from = order.indexOf(anchorId);
      const to = order.indexOf(targetId);
      if (from < 0 || to < 0) return [];
      return order.slice(Math.min(from, to), Math.max(from, to) + 1);
    },
    { anchorId: folder.id, targetId: solo.id },
  );
  let selected = await page.evaluate(() =>
    window.mcl_web.getSelectedNodes().map((node) => node.id),
  );
  if (selected.join() !== expectedRange.join()) {
    throw new Error(`shift-click selection is wrong: ${selected.join()}`);
  }
  if (!selected.includes(folder.id) || !selected.includes(solo.id) || selected.length < 2) {
    throw new Error('shift-click did not select a range between the two rows');
  }

  // Ctrl-click toggles one row without clearing the rest.
  await nodeRow(folder.id).click({ modifiers: ['Control'] });
  await wait(200);
  selected = await page.evaluate(() =>
    window.mcl_web.getSelectedNodes().map((node) => node.id),
  );
  if (selected.join() !== expectedRange.filter((id) => id !== folder.id).join()) {
    throw new Error(`ctrl-click selection is wrong: ${selected.join()}`);
  }
  const activeRows = await page.locator('#geometry-tree .tree-row.is-active').count();
  if (activeRows !== expectedRange.length - 1) {
    throw new Error('selected rows are not highlighted');
  }

  // Batch visibility: both selected bodies hide, then show again.
  await nodeRow(bracket.id).click();
  await nodeRow(solo.id).click({ modifiers: ['Control'] });
  await wait(200);
  await openNodeContextMenu(bracket.id);
  const menuItems = await page.evaluate(() => {
    const menu = [...document.querySelectorAll('.context-menu')].find((entry) => !entry.hidden);
    return [...(menu?.querySelectorAll('[data-context-item]') ?? [])].map((entry) => ({
      id: entry.dataset.contextItem,
      label: entry.querySelector('.context-menu-label')?.textContent ?? '',
      badge: entry.querySelector('.context-menu-badge')?.textContent ?? '',
      disabled: entry.disabled,
    }));
  });
  const itemIds = menuItems.map((item) => item.id);
  for (const expected of [
    'copy-nodes',
    'cut-nodes',
    'paste-nodes',
    'toggle-node-visibility',
    'delete-nodes',
  ]) {
    if (!itemIds.includes(expected)) throw new Error(`context menu is missing ${expected}`);
  }
  const deleteItem = menuItems.find((item) => item.id === 'delete-nodes');
  if (deleteItem?.badge !== '2') throw new Error('delete action did not show the selection count');
  const toggleItem = menuItems.find((item) => item.id === 'toggle-node-visibility');
  if (toggleItem?.badge !== '2') throw new Error('visibility action did not show the count');
  await contextItem('toggle-node-visibility').click();
  const hiddenIds = [...bracket.bodyIds, ...solo.bodyIds];
  await page.waitForFunction(
    (ids) => ids.every((id) => !window.mcl_web.viewer.getBodyVisible(id)),
    hiddenIds,
    { timeout: 10000 },
  );
  const sphereVisible = await page.evaluate(
    (bodyId) => window.mcl_web.viewer.getBodyVisible(bodyId),
    sphere.bodyIds[0],
  );
  if (!sphereVisible) throw new Error('unselected bodies were hidden by the batch action');

  await openNodeContextMenu(bracket.id);
  await contextItem('toggle-node-visibility').click();
  await page.waitForFunction(
    (ids) => ids.every((id) => window.mcl_web.viewer.getBodyVisible(id)),
    hiddenIds,
    { timeout: 10000 },
  );

  // Batch delete removes both selected subtrees in one history entry.
  await openNodeContextMenu(solo.id);
  await contextItem('delete-nodes').click();
  await page.waitForFunction(
    () =>
      window.mcl_web.getBodies().length === 1 &&
      document.querySelectorAll('#geometry-tree .tree-row').length === 2,
    null,
    { timeout: 10000 },
  );
  let remaining = await page.evaluate(() =>
    [...document.querySelectorAll('#geometry-tree .tree-name')].map((node) => node.textContent),
  );
  if (remaining.includes('示例支架') || remaining.includes('替换块')) {
    throw new Error('batch delete left selected nodes behind');
  }
  await page.click('#btn-undo');
  await page.waitForFunction(
    () =>
      window.mcl_web.getBodies().length === 3 &&
      document.querySelectorAll('#geometry-tree .tree-row').length === 4,
    null,
    { timeout: 10000 },
  );
  remaining = await page.evaluate(() =>
    window.mcl_web.getSelectedNodes().map((node) => node.name),
  );
  if (remaining.join() !== [bracket.name, solo.name].join()) {
    throw new Error(`undo did not restore the batch selection: ${remaining.join()}`);
  }

  // Copy two nodes, paste them inside the folder, then undo/redo the paste.
  await nodeRow(bracket.id).click();
  await nodeRow(solo.id).click({ modifiers: ['Control'] });
  await wait(150);
  await openNodeContextMenu(solo.id);
  await contextItem('copy-nodes').click();
  await wait(200);
  await nodeRow(folder.id).click();
  await wait(150);
  await openNodeContextMenu(folder.id);
  const pasteBadge = await contextItem('paste-nodes')
    .locator('.context-menu-badge')
    .textContent();
  if (pasteBadge !== '2') throw new Error(`paste badge is wrong: ${pasteBadge}`);
  await contextItem('paste-nodes').click();
  await page.waitForFunction(
    () =>
      window.mcl_web.getBodies().length === 5 &&
      document.querySelectorAll('#geometry-tree .tree-row').length === 6,
    null,
    { timeout: 15000 },
  );

  const cloned = await page.evaluate((folderId) => {
    const model = window.mcl_web.getTreeModel();
    return model.children(folderId).map((node) => ({
      id: node.id,
      name: node.name,
      type: node.type,
      parentId: node.parentId,
      bodyIds: [...node.bodyIds],
      script: node.script,
      color: node.color,
      visible: node.visible,
    }));
  }, folder.id);
  const pasted = cloned.filter(
    (node) => node.id !== sphere.id && node.type === 'geometry',
  );
  if (pasted.length !== 2) throw new Error('pasted nodes did not land inside the folder');
  for (const source of [bracket, solo]) {
    const copy = pasted.find((node) => node.name === source.name);
    if (!copy) throw new Error(`pasted copy of ${source.name} is missing`);
    if (copy.parentId !== folder.id) throw new Error('pasted node has the wrong parent');
    if (copy.script !== source.script) throw new Error('pasted node script changed');
    if (copy.color !== source.color) throw new Error('pasted node colour changed');
    if (copy.bodyIds.some((id) => source.bodyIds.includes(id))) {
      throw new Error('pasted node reused the original body id');
    }
    if (!copy.visible) throw new Error('pasted node lost its visibility');
  }
  const pastedBodyIds = pasted.flatMap((node) => node.bodyIds);
  if (new Set(pastedBodyIds).size !== pastedBodyIds.length) {
    throw new Error('pasted bodies share ids');
  }

  await page.click('#btn-undo');
  await page.waitForFunction(
    () =>
      window.mcl_web.getBodies().length === 3 &&
      document.querySelectorAll('#geometry-tree .tree-row').length === 4,
    null,
    { timeout: 10000 },
  );
  await page.click('#btn-redo');
  await page.waitForFunction(
    () =>
      window.mcl_web.getBodies().length === 5 &&
      document.querySelectorAll('#geometry-tree .tree-row').length === 6,
    null,
    { timeout: 10000 },
  );
  await page.click('#btn-undo');
  await page.waitForFunction(
    () =>
      window.mcl_web.getBodies().length === 3 &&
      document.querySelectorAll('#geometry-tree .tree-row').length === 4,
    null,
    { timeout: 10000 },
  );

  // Cut the nested sphere, then paste at the root. Both steps are undoable.
  nodes = await treeInfo();
  const cutSphere = nodes.find((node) => node.name === '球图元');
  const originalBodyId = cutSphere.bodyIds[0];
  const originalScript = cutSphere.script;
  await nodeRow(cutSphere.id).click();
  await wait(120);
  await openNodeContextMenu(cutSphere.id);
  await contextItem('cut-nodes').click();
  await page.waitForFunction(
    () =>
      window.mcl_web.getBodies().length === 2 &&
      document.querySelectorAll('#geometry-tree .tree-row').length === 3,
    null,
    { timeout: 10000 },
  );
  await page.keyboard.press('Escape');
  await wait(150);
  const cleared = await page.evaluate(() => window.mcl_web.getSelectedNodes().length);
  if (cleared !== 0) throw new Error('Escape did not clear the geometry-tree selection');

  await page.keyboard.press('Control+v');
  await page.waitForFunction(
    () =>
      window.mcl_web.getBodies().length === 3 &&
      document.querySelectorAll('#geometry-tree .tree-row').length === 4,
    null,
    { timeout: 10000 },
  );
  const moved = await page.evaluate(() => {
    const model = window.mcl_web.getTreeModel();
    const all = [];
    const visit = (list) => {
      for (const node of list) {
        all.push(node);
        if (node.type === 'folder') visit(model.children(node.id));
      }
    };
    visit(model.roots());
    const node = all.find((candidate) => candidate.name === '球图元');
    return node
      ? {
          parentId: node.parentId,
          bodyIds: [...node.bodyIds],
          script: node.script,
          visible: window.mcl_web.viewer.getBodyVisible(node.bodyIds[0]),
        }
      : null;
  });
  if (!moved) throw new Error('pasted sphere is missing from the tree');
  if (moved.parentId !== null) throw new Error('cut-and-paste did not move the node to the root');
  if (moved.bodyIds[0] === originalBodyId) throw new Error('cut-and-paste reused the original body');
  if (moved.script !== originalScript) throw new Error('cut-and-paste changed the script');
  if (!moved.visible) throw new Error('cut-and-paste lost body visibility');

  await page.click('#btn-undo');
  await page.waitForFunction(
    () =>
      window.mcl_web.getBodies().length === 2 &&
      document.querySelectorAll('#geometry-tree .tree-row').length === 3,
    null,
    { timeout: 10000 },
  );
  await page.click('#btn-undo');
  await page.waitForFunction(
    () =>
      window.mcl_web.getBodies().length === 3 &&
      document.querySelectorAll('#geometry-tree .tree-row').length === 4,
    null,
    { timeout: 10000 },
  );
  const restoredSphere = await page.evaluate((folderId) => {
    const model = window.mcl_web.getTreeModel();
    const node = model.children(folderId).find((candidate) => candidate.name === '球图元');
    return node ? { parentId: node.parentId, bodyIds: [...node.bodyIds] } : null;
  }, folder.id);
  if (!restoredSphere) throw new Error('undo did not restore the cut sphere');
  if (restoredSphere.parentId !== folder.id) {
    throw new Error('undo did not restore the sphere to its folder');
  }

  await page.screenshot({ path: `${OUT}/03b-tree-multiselect.png` });
});

await step('delete a folder with its child node', async () => {
  await activateDockTab('geometry');
  await clearInspection();
  const nodes = await treeInfo();
  const folder = nodes.find((node) => node.type === 'folder');
  if (!folder) throw new Error('folder node was not found');
  const before = await page.evaluate(() => window.mcl_web.getBodies().length);

  await nodeRow(folder.id).click();
  await wait(150);
  const inspector = await page.locator('#inspector').innerText();
  if (!inspector.includes(folder.name)) throw new Error('folder info is not in the inspector');

  await nodeRow(folder.id).locator('[data-action="delete"]').click();
  await wait(500);
  const state = await page.evaluate(() => ({
    bodies: window.mcl_web.getBodies().length,
    treeRows: document.querySelectorAll('#geometry-tree .tree-row').length,
    treeNames: [...document.querySelectorAll('#geometry-tree .tree-name')].map(
      (node) => node.textContent,
    ),
    inspectorEmpty: document.querySelectorAll('#inspector .insp-empty').length,
  }));
  console.log('  after delete:', state);
  if (state.bodies !== before - 1) throw new Error('folder delete did not remove its child body');
  if (state.treeRows !== 2) throw new Error('folder and child rows were not removed');
  if (state.treeNames.includes(folder.name)) throw new Error('folder row is still in the tree');
  if (state.inspectorEmpty !== 1) throw new Error('inspector did not return to the empty state');

  await page.click('#btn-undo');
  await page.waitForFunction(
    (expected) =>
      window.mcl_web.getBodies().length === expected &&
      document.querySelectorAll('#geometry-tree .tree-row').length === 4,
    before,
    { timeout: 10000 },
  );
  const restored = await page.evaluate((folderId) => ({
    folder: window.mcl_web.getTreeModel().get(folderId)?.name ?? null,
    selected: window.mcl_web.getSelectedNode()?.id ?? null,
    inspector: document.querySelector('#inspector')?.innerText ?? '',
    bodies: window.mcl_web.getBodies().map((body) => body.info.name),
  }), folder.id);
  console.log('  after undo delete:', restored);
  if (!restored.folder) throw new Error('undo did not restore the deleted folder');
  if (restored.selected !== folder.id) throw new Error('undo did not restore the folder selection');
  if (!restored.inspector.includes(folder.name)) {
    throw new Error('undo did not restore the folder inspector entry');
  }
  if (restored.bodies.join() !== 'Bracket,Solo,Ball') {
    throw new Error('undo did not restore the deleted child body');
  }

  await page.click('#btn-redo');
  await page.waitForFunction(
    (expected) =>
      window.mcl_web.getBodies().length === expected - 1 &&
      document.querySelectorAll('#geometry-tree .tree-row').length === 2,
    before,
    { timeout: 10000 },
  );
});

await step('keyboard shortcuts', async () => {
  await page.keyboard.press('Control+z');
  await page.waitForFunction(
    () =>
      window.mcl_web.getBodies().length === 3 &&
      document.querySelectorAll('#geometry-tree .tree-row').length === 4,
    null,
    { timeout: 10000 },
  );
  await page.keyboard.press('Control+Shift+z');
  await page.waitForFunction(
    () =>
      window.mcl_web.getBodies().length === 2 &&
      document.querySelectorAll('#geometry-tree .tree-row').length === 2,
    null,
    { timeout: 10000 },
  );
  await page.keyboard.press('Control+z');
  await page.waitForFunction(
    () => window.mcl_web.getBodies().length === 3,
    null,
    { timeout: 10000 },
  );
  await page.keyboard.press('Control+y');
  await page.waitForFunction(
    () => window.mcl_web.getBodies().length === 2,
    null,
    { timeout: 10000 },
  );

  await page.keyboard.press('5');
  if (!(await page.locator('[data-mode="mixed"]').evaluate((el) => el.classList.contains('is-active')))) {
    throw new Error('keyboard 5 did not switch to mixed mode');
  }
  await page.keyboard.press('6');
  if (!(await page.locator('[data-mode="wire"]').evaluate((el) => el.classList.contains('is-active')))) {
    throw new Error('keyboard 6 did not switch to wire mode');
  }
  await page.keyboard.press('7');
  if (!(await page.locator('[data-mode="shell"]').evaluate((el) => el.classList.contains('is-active')))) {
    throw new Error('keyboard 7 did not switch to shell mode');
  }
  await page.keyboard.press('3');
  if (!(await page.locator('[data-mode="face"]').evaluate((el) => el.classList.contains('is-active')))) {
    throw new Error('keyboard 3 did not switch to face mode');
  }
  await page.keyboard.press('f');
  await wait(500);
});

await step('fit view follows visible bodies, tiny models zoom, box zoom', async () => {
  await activateDockTab('geometry');
  await openCreateEditor(
    '远置方块',
    "return [{ name: 'FarBox', shape: mcl.translate(mcl.box(20, 20, 20), 4000, 0, 0) }];\n",
  );
  const farId = await nodeIdByName('远置方块');
  await openCreateEditor(
    '微型方块',
    "return [{ name: 'TinyBox', shape: mcl.box(0.6, 0.6, 0.6) }];\n",
  );
  const tinyId = await nodeIdByName('微型方块');

  const setVisible = async (id, visible) => {
    const node = (await treeInfo()).find((entry) => entry.id === id);
    if (!node || node.visible === visible) return;
    await nodeRow(id).locator('[data-action="visible"]').click();
    await wait(120);
  };
  const hideEverythingExcept = async (keepIds) => {
    for (const node of await treeInfo()) {
      if (node.type === 'folder') continue;
      await setVisible(node.id, keepIds.includes(node.id));
    }
  };

  // Only the far box is visible: Fit must frame it, not the hidden origins.
  await hideEverythingExcept([farId]);
  await page.evaluate(() => window.mcl_web.viewer.fit(false));
  const farFit = await page.evaluate(() => ({
    ...window.mcl_web.viewer.getDisplayRange(),
    target: window.mcl_web.viewer.controls.target.toArray(),
  }));
  console.log('  fit with only the far box visible:', farFit);
  if (Math.abs(farFit.target[0] - 4000) > 400) {
    throw new Error(`fit did not follow the visible object: ${farFit.target[0]}`);
  }
  if (!(farFit.zoom > 4)) {
    throw new Error(`fit did not zoom in on the small visible object: ${farFit.zoom}`);
  }

  // A normalised (sub-unit) model must zoom far past the old fixed limit.
  await hideEverythingExcept([tinyId]);
  await page.evaluate(() => window.mcl_web.viewer.fit(false));
  const tinyFit = await page.evaluate(() => window.mcl_web.viewer.getDisplayRange());
  console.log('  fit on a 0.6-unit box:', tinyFit);
  if (!(tinyFit.zoom > 100)) {
    throw new Error(`tiny model fit zoom is too shallow: ${tinyFit.zoom}`);
  }
  if (!(tinyFit.maxZoom > tinyFit.zoom * 10)) {
    throw new Error(`tiny model zoom range is too narrow: ${tinyFit.maxZoom}`);
  }

  // Box zoom: arm the toolbar button, drag a rectangle, zoom must increase.
  await hideEverythingExcept([farId]);
  await page.evaluate(() => window.mcl_web.viewer.fit(false));
  const beforeZoom = await page.evaluate(() => window.mcl_web.viewer.getDisplayRange().zoom);
  await page.click('#btn-zoom-window');
  const armed = await page.evaluate(() => ({
    mode: window.mcl_web.viewer.isZoomWindowMode(),
    pressed: document.querySelector('#btn-zoom-window')?.getAttribute('aria-pressed'),
  }));
  if (!armed.mode || armed.pressed !== 'true') {
    throw new Error('zoom-window mode was not armed');
  }
  const viewport = await page.locator('#viewport').boundingBox();
  if (!viewport) throw new Error('viewport is not measurable');
  const cx = viewport.x + viewport.width / 2;
  const cy = viewport.y + viewport.height / 2;
  await page.mouse.move(cx - 90, cy - 70);
  await page.mouse.down();
  await page.mouse.move(cx - 30, cy - 20, { steps: 5 });
  await page.mouse.move(cx + 90, cy + 70, { steps: 5 });
  await page.mouse.up();
  await wait(500);
  const boxZoom = await page.evaluate(() => ({
    zoom: window.mcl_web.viewer.getDisplayRange().zoom,
    mode: window.mcl_web.viewer.isZoomWindowMode(),
    pressed: document.querySelector('#btn-zoom-window')?.getAttribute('aria-pressed'),
  }));
  console.log('  box zoom:', { beforeZoom, after: boxZoom });
  if (!(boxZoom.zoom > beforeZoom * 1.5)) {
    throw new Error(`box zoom did not magnify: ${beforeZoom} -> ${boxZoom.zoom}`);
  }
  if (boxZoom.mode || boxZoom.pressed !== 'false') {
    throw new Error('zoom-window mode did not reset after the drag');
  }

  // Escape cancels an armed zoom window.
  await page.click('#btn-zoom-window');
  await page.keyboard.press('Escape');
  await wait(150);
  if (await page.evaluate(() => window.mcl_web.viewer.isZoomWindowMode())) {
    throw new Error('Escape did not cancel zoom-window mode');
  }

  // Clean up the temporary nodes and restore visibility.
  for (const node of await treeInfo()) {
    if (node.type !== 'folder') await setVisible(node.id, true);
  }
  await page.evaluate((ids) => window.mcl_web.deleteNodes(ids), [farId, tinyId]);
  await wait(400);
  const cleanup = await page.evaluate(() => ({
    names: [...document.querySelectorAll('#geometry-tree .tree-name')].map(
      (node) => node.textContent,
    ),
  }));
  if (cleanup.names.includes('远置方块') || cleanup.names.includes('微型方块')) {
    throw new Error('temporary fit/zoom nodes were not removed');
  }
});

await step('sketch mode draws constrained geometry and saves a sketch node', async () => {
  await page.evaluate(() => window.mcl_web.getDocks().activatePanel('geometry'));
  await page.click('#btn-new-sketch');
  await page.waitForFunction(
    () => document.querySelector('#sketch-plane-modal')?.classList.contains('is-open'),
    null,
    { timeout: 5000 },
  );
  const planes = await page.evaluate(() =>
    [...document.querySelectorAll('#sketch-plane-options [data-plane]')].map(
      (card) => card.dataset.plane,
    ),
  );
  if (planes.join() !== 'XY,YZ,XZ,face') {
    throw new Error(`unexpected sketch planes: ${planes.join()}`);
  }
  await page.click('#sketch-plane-confirm');
  await page.waitForFunction(() => window.mcl_web.getSketchEditor().isOpen(), null, {
    timeout: 10000,
  });
  const mode = await page.evaluate(() => ({
    toolbar: !document.querySelector('#sketch-toolbar').hidden,
    layer: !document.querySelector('#sketch-layer').hidden,
    mode: document.documentElement.dataset.sketchMode,
    hintbar: getComputedStyle(document.querySelector('.hintbar')).display,
    status: document.querySelector('#sketch-status')?.textContent ?? '',
    name: window.mcl_web.getSketchEditor().getName(),
    references: window.mcl_web.getSketchEditor().getReferenceInfo(),
  }));
  console.log('  sketch mode:', mode);
  if (
    !mode.toolbar ||
    !mode.layer ||
    mode.mode !== 'on' ||
    mode.hintbar !== 'none' ||
    !mode.name ||
    mode.references.lines === 0
  ) {
    throw new Error(`sketch mode UI is not active: ${JSON.stringify(mode)}`);
  }

  const rect = await page.evaluate(() => {
    const r = document.querySelector('#sketch-canvas').getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  });

  // Rectangle (auto horizontal/vertical constraints).
  await page.click('[data-sketch-tool="rectangle"]');
  await page.mouse.click(rect.x + rect.width / 2 - 160, rect.y + rect.height / 2 - 110);
  await page.mouse.click(rect.x + rect.width / 2 + 160, rect.y + rect.height / 2 + 110);
  await page.waitForTimeout(600);

  // Circle + driving radius dimension.
  await page.click('[data-sketch-tool="circle"]');
  await page.mouse.click(rect.x + rect.width / 2, rect.y + rect.height / 2);
  await page.mouse.click(rect.x + rect.width / 2 + 70, rect.y + rect.height / 2);
  await page.waitForTimeout(400);
  await page.click('[data-sketch-tool="select"]');
  const rim = await page.evaluate(() => {
    const editor = window.mcl_web.getSketchEditor();
    const doc = JSON.parse(editor.getScript());
    const circle = doc.primitives.find((primitive) => primitive.type === 'circle');
    const center = doc.primitives.find((primitive) => primitive.id === circle.c_id);
    return editor.sketchToScreen(center.x + circle.radius, center.y);
  });
  await page.mouse.click(rect.x + rim.x, rect.y + rim.y);
  await page.waitForTimeout(150);
  await page.click('[data-sketch-dimension="radius"]');
  await page.waitForTimeout(600);

  const drawn = await page.evaluate(() => {
    const editor = window.mcl_web.getSketchEditor();
    const doc = JSON.parse(editor.getScript());
    return {
      types: doc.primitives.map((primitive) => primitive.type),
      dof: editor.getDof(),
      status: editor.getSolverStatus(),
      plane: doc.plane.type,
    };
  });
  console.log('  drawn sketch:', drawn);
  const counts = drawn.types.reduce((map, type) => {
    map[type] = (map[type] ?? 0) + 1;
    return map;
  }, {});
  if (
    counts.point !== 5 ||
    counts.line !== 4 ||
    counts.circle !== 1 ||
    counts.horizontal_l !== 2 ||
    counts.vertical_l !== 2 ||
    counts.circle_radius !== 1 ||
    drawn.status !== 'ok' ||
    drawn.plane !== 'XY' ||
    !Number.isFinite(drawn.dof)
  ) {
    throw new Error(`the sketch geometry is wrong: ${JSON.stringify(drawn)}`);
  }

  await page.click('#sketch-finish');
  await page.waitForFunction(() => !window.mcl_web.getSketchEditor().isOpen(), null, {
    timeout: 20000,
  });
  await page.waitForFunction(
    () => window.mcl_web.getTreeModel().roots().some((node) => node.type === 'sketch'),
    null,
    { timeout: 10000 },
  );
  const created = await page.evaluate(() => {
    const node = window.mcl_web.getTreeModel().roots().find((item) => item.type === 'sketch');
    const doc = JSON.parse(node.script);
    const body = window.mcl_web.getBodies().find((item) => item.info.id === node.bodyIds[0]);
    return {
      id: node.id,
      name: node.name,
      type: node.type,
      plane: doc.plane.type,
      primitives: doc.primitives.length,
      bodyIds: node.bodyIds,
      faces: body?.info.faceCount,
      edges: body?.info.edgeCount,
      selected: window.mcl_web.getSelectedNode()?.id,
    };
  });
  console.log('  sketch node:', created);
  if (
    created.type !== 'sketch' ||
    created.plane !== 'XY' ||
    created.bodyIds.length !== 1 ||
    created.faces !== 0 ||
    created.edges < 5 ||
    created.selected !== created.id
  ) {
    throw new Error(`the sketch node is wrong: ${JSON.stringify(created)}`);
  }
  globalThis.__sketchNodeId = created.id;
});

await step('sketch script JSON editing rebuilds the sketch node', async () => {
  const id = globalThis.__sketchNodeId;
  await page.evaluate((nodeId) => {
    document
      .querySelector(`.tree-row[data-node-id="${nodeId}"] [data-action="edit"]`)
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
  }, id);
  await page.waitForFunction(
    () => document.querySelector('#script-modal')?.classList.contains('is-open'),
    null,
    { timeout: 5000 },
  );
  await page.waitForFunction(
    () => window.mcl_web.getScriptEditor().getFormat() === 'json',
    null,
    { timeout: 5000 },
  );
  await page.waitForFunction(
    () => document.querySelector('#script-json-editor .jse-main') !== null,
    null,
    { timeout: 15000 },
  );
  const labels = await page.evaluate(() => ({
    title: document.querySelector('#script-title')?.textContent,
    kicker: document.querySelector('#script-kicker')?.textContent,
    format: window.mcl_web.getScriptEditor().getFormat(),
  }));
  console.log('  sketch script editor:', labels);
  if (
    labels.title !== '编辑草图脚本' ||
    labels.kicker !== 'SKETCH JSON' ||
    labels.format !== 'json'
  ) {
    throw new Error(`the sketch script editor copy is wrong: ${JSON.stringify(labels)}`);
  }
  const before = await page.evaluate((nodeId) => {
    const node = window.mcl_web.getTreeModel().get(nodeId);
    return JSON.parse(node.script);
  }, id);
  before.primitives.push({ id: 'p99', type: 'point', x: 12, y: 8, fixed: false });
  await page.evaluate(
    (source) => window.mcl_web.getScriptEditor().setJsonSource(source),
    JSON.stringify(before, null, 2),
  );
  await page.click('#script-confirm');
  await page.waitForFunction(
    () => !document.querySelector('#script-modal')?.classList.contains('is-open'),
    null,
    { timeout: 20000 },
  );
  const rebuilt = await page.evaluate((nodeId) => {
    const node = window.mcl_web.getTreeModel().get(nodeId);
    const doc = JSON.parse(node.script);
    return {
      last: doc.primitives[doc.primitives.length - 1],
      bodyIds: node.bodyIds,
      edgeBodies: window.mcl_web
        .getBodies()
        .filter((body) => node.bodyIds.includes(body.info.id))
        .map((body) => body.info.edgeCount),
    };
  }, id);
  if (
    rebuilt.last?.id !== 'p99' ||
    rebuilt.bodyIds.length !== 1 ||
    rebuilt.edgeBodies[0] < 5
  ) {
    throw new Error(`the edited sketch script was not rebuilt: ${JSON.stringify(rebuilt)}`);
  }
});

await step('sketch nodes reopen interactively and generate PlanegcsScript PM nodes', async () => {
  const id = globalThis.__sketchNodeId;
  await page.evaluate((nodeId) => {
    document
      .querySelector(`.tree-row[data-node-id="${nodeId}"]`)
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
  }, id);
  await page.waitForTimeout(120);
  await page.evaluate((nodeId) => {
    document
      .querySelector(`.tree-row[data-node-id="${nodeId}"]`)
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 2 }));
  }, id);
  await page.waitForFunction(() => window.mcl_web.getSketchEditor().isOpen(), null, {
    timeout: 10000,
  });
  const reopened = await page.evaluate(() => {
    const editor = window.mcl_web.getSketchEditor();
    return JSON.parse(editor.getScript()).primitives.length;
  });
  if (reopened < 10) throw new Error('the sketch editor did not load the saved primitives');
  await page.click('#sketch-cancel');
  await page.waitForFunction(() => !window.mcl_web.getSketchEditor().isOpen(), null, {
    timeout: 5000,
  });

  await page.evaluate((nodeId) => {
    const row = document.querySelector(`.tree-row[data-node-id="${nodeId}"]`);
    const bounds = row.getBoundingClientRect();
    row.dispatchEvent(
      new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        clientX: bounds.x + 30,
        clientY: bounds.y + 10,
      }),
    );
  }, id);
  await page.waitForTimeout(200);
  const menuLabels = await page.evaluate(() =>
    [...document.querySelectorAll('.context-menu:not([hidden]) .context-menu-item')].map(
      (item) => item.textContent.trim(),
    ),
  );
  if (
    !menuLabels.some((label) => label.includes('编辑草图')) ||
    !menuLabels.some((label) => label.includes('生成 PM 节点'))
  ) {
    throw new Error(`sketch context menu is missing entries: ${menuLabels.join(' | ')}`);
  }
  const clicked = await page.evaluate(() => {
    const item = document.querySelector(
      '.context-menu:not([hidden]) [data-context-item="sketch-generate-pm"]',
    );
    item?.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    return Boolean(item);
  });
  if (!clicked) throw new Error('the generate-PM menu item could not be clicked');
  await page.waitForFunction(
    () => window.mcl_web.getTreeModel().roots().some((node) => node.type === 'pm'),
    null,
    { timeout: 15000 },
  );
  const pm = await page.evaluate((sketchId) => {
    const tree = window.mcl_web.getTreeModel();
    const sketch = tree.get(sketchId);
    const node = tree.roots().find((item) => item.type === 'pm' && item.name.endsWith(' PM'));
    if (!node) return null;
    const script = JSON.parse(node.script);
    const geometry = script.features?.[0]?.geometry;
    const document = JSON.parse(sketch.script);
    const scriptValue = geometry?.parameters?.script;
    let embedded = null;
    if (typeof scriptValue === 'string') {
      try {
        embedded = JSON.parse(scriptValue);
      } catch {
        embedded = null;
      }
    } else if (scriptValue && typeof scriptValue === 'object') {
      embedded = scriptValue;
    }
    return {
      id: node.id,
      name: node.name,
      creator: geometry?.creator_type,
      group: geometry?.creator_group,
      same:
        Boolean(embedded) &&
        embedded.type === 'sketch' &&
        embedded.version === 1 &&
        JSON.stringify(embedded.plane) === JSON.stringify(document.plane) &&
        JSON.stringify(embedded.primitives) === JSON.stringify(document.primitives),
      count: embedded?.primitives?.length ?? -1,
      expected: document.primitives.length,
      hasPlane: Boolean(embedded?.plane),
      isArray: Array.isArray(embedded),
      scriptIsObject: Boolean(
        scriptValue && typeof scriptValue === 'object' && !Array.isArray(scriptValue),
      ),
      returnPoints: geometry?.parameters?.return_points,
      returnEdges: geometry?.parameters?.return_edges,
      returnWires: geometry?.parameters?.return_wires,
      returnClosedWires: geometry?.parameters?.return_closed_wires,
      returnFaces: geometry?.parameters?.return_faces,
      tolerance: geometry?.parameters?.tolerance,
    };
  }, id);
  console.log('  generated PM node:', pm);
  if (
    !pm ||
    pm.creator !== 'PlanegcsScript' ||
    pm.group !== 'operator' ||
    !pm.same ||
    !pm.hasPlane ||
    pm.isArray ||
    !pm.scriptIsObject ||
    pm.returnPoints !== false ||
    pm.returnEdges !== true ||
    pm.returnWires !== true ||
    pm.returnClosedWires !== false ||
    pm.returnFaces !== false ||
    pm.tolerance !== 0.000001 ||
    pm.count !== pm.expected
  ) {
    throw new Error(`the PlanegcsScript PM node is wrong: ${JSON.stringify(pm)}`);
  }

  // A PlanegcsScript PM node exposes the embedded sketch editor. Finish must
  // synchronize the edited sketch back into the PM node parameters.script.
  await page.evaluate((nodeId) => {
    const row = document.querySelector(`.tree-row[data-node-id="${nodeId}"]`);
    const bounds = row.getBoundingClientRect();
    row.dispatchEvent(
      new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        clientX: bounds.x + 30,
        clientY: bounds.y + 10,
      }),
    );
  }, pm.id);
  await page.waitForTimeout(200);
  const pmMenu = await page.evaluate(() =>
    [...document.querySelectorAll('.context-menu:not([hidden]) [data-context-item]')].map(
      (item) => item.dataset.contextItem,
    ),
  );
  if (!pmMenu.includes('edit-pm-sketch')) {
    throw new Error(`PlanegcsScript PM menu is missing the sketch editor: ${pmMenu.join()}`);
  }
  await page.click('[data-context-item="edit-pm-sketch"]');
  await page.waitForFunction(() => window.mcl_web.getSketchEditor().isOpen(), null, {
    timeout: 10000,
  });
  const beforeEdit = await page.evaluate(
    () => window.mcl_web.getSketchEditor().getDocument()?.primitives.length ?? -1,
  );
  const sketchCanvas = await page.locator('#sketch-canvas').boundingBox();
  if (!sketchCanvas) throw new Error('embedded sketch canvas has no bounds');
  await page.click('[data-sketch-tool="point"]');
  await page.mouse.click(
    sketchCanvas.x + sketchCanvas.width * 0.72,
    sketchCanvas.y + sketchCanvas.height * 0.28,
  );
  await page.click('[data-sketch-tool="select"]');
  const afterEdit = await page.evaluate(
    () => window.mcl_web.getSketchEditor().getDocument()?.primitives.length ?? -1,
  );
  if (afterEdit <= beforeEdit) {
    throw new Error(`the embedded sketch did not accept a new point: ${beforeEdit} -> ${afterEdit}`);
  }
  await page.click('#sketch-finish');
  try {
    await page.waitForFunction(() => !window.mcl_web.getSketchEditor().isOpen(), null, {
      timeout: 10000,
    });
  } catch {
    const failure = await page.evaluate(() => ({
      status: window.mcl_web.getSketchEditor().getStatusText(),
      logs: window.mcl_web
        .getLogs()
        .slice(-8)
        .map((entry) => `${entry.level}:${entry.source}:${entry.message}`),
    }));
    throw new Error(`embedded sketch finish did not close: ${JSON.stringify(failure)}`);
  }
  try {
    await page.waitForFunction(
      ([nodeId, count]) => {
        const node = window.mcl_web.getTreeModel().get(nodeId);
        if (!node || node.type !== 'pm') return false;
        try {
          const script = JSON.parse(node.script);
          const value = script.features?.[0]?.geometry?.parameters?.script;
          const embedded = typeof value === 'string' ? JSON.parse(value) : value;
          return embedded?.primitives?.length === count;
        } catch {
          return false;
        }
      },
      [pm.id, afterEdit],
      { timeout: 10000 },
    );
  } catch {
    const failure = await page.evaluate((nodeId) => {
      const node = window.mcl_web.getTreeModel().get(nodeId);
      let length = null;
      try {
        const script = JSON.parse(node.script);
        const value = script.features?.[0]?.geometry?.parameters?.script;
        const embedded = typeof value === 'string' ? JSON.parse(value) : value;
        length = embedded?.primitives?.length;
      } catch {
        length = null;
      }
      return {
        length,
        logs: window.mcl_web
          .getLogs()
          .slice(-10)
          .map((entry) => `${entry.level}:${entry.source}:${entry.message}`),
      };
    }, pm.id);
    throw new Error(
      `embedded sketch sync failed (expected ${afterEdit}): ${JSON.stringify(failure)}`,
    );
  }
  const synced = await page.evaluate((nodeId) => {
    const node = window.mcl_web.getTreeModel().get(nodeId);
    const script = JSON.parse(node.script);
    const value = script.features?.[0]?.geometry?.parameters?.script;
    const embedded = typeof value === 'string' ? JSON.parse(value) : value;
    return {
      type: node.type,
      name: node.name,
      primitives: embedded?.primitives?.length,
    };
  }, pm.id);
  console.log('  Planegcs sketch sync:', synced);
  if (synced.type !== 'pm' || synced.name !== pm.name || synced.primitives !== afterEdit) {
    throw new Error(`embedded sketch did not sync back to the PM node: ${JSON.stringify(synced)}`);
  }

  // Clean up both nodes; later steps only use the sample geometry.
  await page.evaluate((ids) => window.mcl_web.deleteNodes(ids), [pm.id, id]);
  await page.waitForFunction(
    (ids) => ids.every((nodeId) => !window.mcl_web.getTreeModel().get(nodeId)),
    [pm.id, id],
    { timeout: 10000 },
  );
});

await step('the non-modal plane dialog picks faces from the viewport and pick tree', async () => {
  await page.evaluate(() => window.mcl_web.getDocks().activatePanel('geometry'));
  const sample = await page.evaluate(() =>
    window.mcl_web
      .getTreeModel()
      .roots()
      .find((node) => node.type === 'geometry' && node.bodyIds.length > 0),
  );
  if (!sample) throw new Error('no geometry body is available for face picking');
  await page.click('#btn-new-sketch');
  await page.waitForFunction(
    () => document.querySelector('#sketch-plane-modal')?.classList.contains('is-open'),
    null,
    { timeout: 5000 },
  );
  const initial = await page.evaluate(() => {
    const modal = document.querySelector('#sketch-plane-modal');
    const dialog = document.querySelector('#sketch-plane-dialog');
    return {
      floating: modal.classList.contains('floating-modal'),
      dialogFloating: dialog.classList.contains('floating-dialog'),
      pointerEvents: getComputedStyle(modal).pointerEvents,
      source: document.querySelector('#sketch-plane-source')?.textContent,
      details: document.querySelector('#sketch-plane-details')?.textContent,
      hint: !document.querySelector('#sketch-face-hint').hidden,
    };
  });
  console.log('  plane dialog:', initial);
  if (
    !initial.floating ||
    !initial.dialogFloating ||
    initial.pointerEvents !== 'none' ||
    !initial.details.includes('0, 0, 1') ||
    !initial.hint
  ) {
    throw new Error(`the plane dialog is not a non-modal tool window: ${JSON.stringify(initial)}`);
  }

  // Standard-plane cards update the summary.
  await page.click('#sketch-plane-options [data-plane="YZ"]');
  const yz = await page.evaluate(
    () => document.querySelector('#sketch-plane-details')?.textContent ?? '',
  );
  if (!yz.includes('1, 0, 0')) {
    throw new Error(`the YZ plane summary is wrong: ${yz}`);
  }
  await page.click('#sketch-plane-options [data-plane="XY"]');

  // Click a planar model face while the dialog is open.
  await page.evaluate((nodeId) => {
    const node = window.mcl_web.getTreeModel().get(nodeId);
    const body = window.mcl_web.getBodies().find((item) => item.info.id === node.bodyIds[0]);
    const pick = {
      mode: 'face',
      bodyId: body.info.id,
      faceIndex: 0,
      info: body.faces[0].info,
    };
    window.mcl_web.viewer.callbacks.onSelect([pick], 'user');
  }, sample.id);
  await page.waitForFunction(
    () => document.querySelector('#sketch-plane-source')?.textContent?.includes('模型面'),
    null,
    { timeout: 5000 },
  );
  const faceState = await page.evaluate(() => ({
    dialog: document.querySelector('#sketch-plane-modal')?.classList.contains('is-open'),
    editor: window.mcl_web.getSketchEditor().isOpen(),
    source: document.querySelector('#sketch-plane-source')?.textContent,
    details: document.querySelector('#sketch-plane-details')?.textContent,
    picks: [...document.querySelectorAll('#pick-tree [data-pick-id]')].map(
      (row) => row.dataset.pickId,
    ),
  }));
  console.log('  face selected in viewport:', {
    source: faceState.source,
    details: faceState.details,
  });
  if (
    !faceState.dialog ||
    faceState.editor ||
    !faceState.source.includes('模型面') ||
    !faceState.details.includes('法向') ||
    !faceState.picks.some((id) => id.startsWith('face:'))
  ) {
    throw new Error(`selecting a face did not update the dialog: ${JSON.stringify(faceState)}`);
  }

  await page.click('#sketch-plane-confirm');
  await page.waitForFunction(() => window.mcl_web.getSketchEditor().isOpen(), null, {
    timeout: 10000,
  });
  const face = await page.evaluate(() => {
    const editor = window.mcl_web.getSketchEditor();
    const plane = editor.getPlane();
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    return {
      type: plane.type,
      dotNX: dot(plane.normal, plane.xAxis),
      dotNY: dot(plane.normal, plane.yAxis),
      dotXY: dot(plane.xAxis, plane.yAxis),
      lengthX: Math.hypot(...plane.xAxis),
      lengthY: Math.hypot(...plane.yAxis),
    };
  });
  console.log('  face sketch plane:', face);
  if (
    face.type !== 'face' ||
    Math.abs(face.dotNX) > 1e-6 ||
    Math.abs(face.dotNY) > 1e-6 ||
    Math.abs(face.dotXY) > 1e-6 ||
    Math.abs(face.lengthX - 1) > 1e-6 ||
    Math.abs(face.lengthY - 1) > 1e-6
  ) {
    throw new Error(`the face sketch plane is not orthonormal: ${JSON.stringify(face)}`);
  }
  await page.click('#sketch-cancel');
  await page.waitForFunction(() => !window.mcl_web.getSketchEditor().isOpen(), null, {
    timeout: 5000,
  });

  // Pick the same face from the pick tree while the dialog is open.
  await page.click('#btn-new-sketch');
  await page.waitForFunction(
    () => document.querySelector('#sketch-plane-modal')?.classList.contains('is-open'),
    null,
    { timeout: 5000 },
  );
  const pickClicked = await page.evaluate(() => {
    const row = document.querySelector('#pick-tree [data-pick-id^="face:"]');
    row?.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    return Boolean(row);
  });
  if (!pickClicked) throw new Error('the picked face did not appear in the pick tree');
  await page.waitForFunction(
    () => document.querySelector('#sketch-plane-source')?.textContent?.includes('模型面'),
    null,
    { timeout: 5000 },
  );
  const treeState = await page.evaluate(() => ({
    dialog: document.querySelector('#sketch-plane-modal')?.classList.contains('is-open'),
    editor: window.mcl_web.getSketchEditor().isOpen(),
    source: document.querySelector('#sketch-plane-source')?.textContent,
  }));
  if (!treeState.dialog || treeState.editor || !treeState.source.includes('模型面')) {
    throw new Error(`pick-tree selection did not drive the dialog: ${JSON.stringify(treeState)}`);
  }

  // Escape dismisses the dialog and restores the interaction state.
  await page.keyboard.press('Escape');
  await page.waitForFunction(
    () => !document.querySelector('#sketch-plane-modal')?.classList.contains('is-open'),
    null,
    { timeout: 5000 },
  );
  await page.waitForTimeout(150);
  const closed = await page.evaluate(() => ({
    hint: document.querySelector('#sketch-face-hint').hidden,
    editor: window.mcl_web.getSketchEditor().isOpen(),
  }));
  if (!closed.hint || closed.editor) {
    throw new Error(`the plane dialog did not close cleanly: ${JSON.stringify(closed)}`);
  }
});

const closeSketchEditor = async () => {
  if (!(await page.evaluate(() => window.mcl_web.getSketchEditor().isOpen()))) return;
  await page.click('#sketch-cancel');
  await page.waitForFunction(() => !window.mcl_web.getSketchEditor().isOpen(), null, {
    timeout: 5000,
  });
};

await step('projected model edges can be selected and projected into fixed geometry', async () => {
  await closeSketchEditor();
  await page.evaluate(() => window.mcl_web.getDocks().activatePanel('geometry'));
  await page.click('#btn-new-sketch');
  await page.waitForFunction(
    () => document.querySelector('#sketch-plane-modal')?.classList.contains('is-open'),
    null,
    { timeout: 5000 },
  );
  await page.click('#sketch-plane-confirm');
  await page.waitForFunction(() => window.mcl_web.getSketchEditor().isOpen(), null, {
    timeout: 10000,
  });
  const projection = await page.evaluate(() => {
    const editor = window.mcl_web.getSketchEditor();
    const info = editor.getReferenceInfo();
    const canvas = document.querySelector('#sketch-canvas');
    const rect = canvas.getBoundingClientRect();
    let screen = null;
    for (const reference of editor['references']) {
      const points = reference.points;
      for (let index = 0; index + 3 < points.length; index += 2) {
        const mid = editor.sketchToScreen(
          (points[index] + points[index + 2]) / 2,
          (points[index + 1] + points[index + 3]) / 2,
        );
        if (
          mid.x < rect.x + 320 ||
          mid.x > rect.x + rect.width - 380 ||
          mid.y < rect.y + 110 ||
          mid.y > rect.y + rect.height - 260
        ) {
          continue;
        }
        if (document.elementFromPoint(mid.x, mid.y) !== canvas) continue;
        screen = mid;
        break;
      }
      if (screen) break;
    }
    return { info, screen, count: info.lines };
  });
  console.log('  projection:', projection);
  if (
    !projection.info.lines ||
    !projection.info.points ||
    !projection.screen ||
    projection.info.source !== 'smlib'
  ) {
    throw new Error(`the model was not projected into the sketch: ${JSON.stringify(projection)}`);
  }
  await page.click('[data-sketch-tool="select"]');
  await page.mouse.click(projection.screen.x, projection.screen.y);
  await page.waitForTimeout(200);
  const selected = await page.evaluate(
    () => window.mcl_web.getSketchEditor().getReferenceInfo(),
  );
  if (selected.selected.length !== 1) {
    throw new Error(`projected reference was not selectable: ${JSON.stringify(selected)}`);
  }
  await page.click('#sketch-project');
  await page.waitForTimeout(700);
  const projected = await page.evaluate(() => {
    const editor = window.mcl_web.getSketchEditor();
    const doc = JSON.parse(editor.getScript());
    return {
      constructionLines: doc.primitives.filter(
        (primitive) => primitive.type === 'line' && primitive.construction,
      ).length,
      fixedPoints: doc.primitives.filter(
        (primitive) => primitive.type === 'point' && primitive.fixed,
      ).length,
      selected: editor.getReferenceInfo().selected,
      status: editor.getStatusText(),
    };
  });
  console.log('  projected geometry:', projected);
  if (
    projected.constructionLines === 0 ||
    projected.fixedPoints < 2 ||
    projected.selected.length !== 0
  ) {
    throw new Error(`projecting the reference failed: ${JSON.stringify(projected)}`);
  }
  await page.click('#sketch-cancel');
  await page.waitForFunction(() => !window.mcl_web.getSketchEditor().isOpen(), null, {
    timeout: 5000,
  });
});

await step('polyline right-click menu finishes and closes the chain', async () => {
  await closeSketchEditor();
  await page.click('#btn-new-sketch');
  await page.waitForFunction(
    () => document.querySelector('#sketch-plane-modal')?.classList.contains('is-open'),
    null,
    { timeout: 5000 },
  );
  await page.click('#sketch-plane-confirm');
  await page.waitForFunction(() => window.mcl_web.getSketchEditor().isOpen(), null, {
    timeout: 10000,
  });
  await page.click('[data-sketch-tool="polyline"]');
  for (const [x, y] of [
    [500, 400],
    [620, 430],
    [680, 520],
  ]) {
    await page.mouse.click(x, y);
    await page.waitForTimeout(120);
  }
  await page.mouse.click(680, 520, { button: 'right' });
  await page.waitForTimeout(250);
  const menu = await page.evaluate(() =>
    [...document.querySelectorAll('.context-menu:not([hidden]) .context-menu-item')].map(
      (item) => item.textContent.trim(),
    ),
  );
  console.log('  polyline context menu:', menu);
  if (
    !menu.some((label) => label.includes('结束折线')) ||
    !menu.some((label) => label.includes('闭合折线'))
  ) {
    throw new Error(`the polyline context menu is missing entries: ${menu.join(' | ')}`);
  }
  const closed = await page.evaluate(() => {
    const item = [
      ...document.querySelectorAll('.context-menu:not([hidden]) .context-menu-item'),
    ].find((candidate) => candidate.textContent.includes('闭合折线'));
    item?.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    return Boolean(item);
  });
  if (!closed) throw new Error('the close-polyline menu item could not be clicked');
  await page.waitForTimeout(600);
  const polyline = await page.evaluate(() => {
    const doc = JSON.parse(window.mcl_web.getSketchEditor().getScript());
    return {
      lines: doc.primitives.filter((primitive) => primitive.type === 'line').length,
      points: doc.primitives.filter((primitive) => primitive.type === 'point').length,
    };
  });
  console.log('  closed polyline:', polyline);
  if (polyline.lines !== 3 || polyline.points !== 3) {
    throw new Error(`closing the polyline did not add the closing segment: ${JSON.stringify(polyline)}`);
  }
  await page.click('#sketch-cancel');
  await page.waitForFunction(() => !window.mcl_web.getSketchEditor().isOpen(), null, {
    timeout: 5000,
  });
});

await step('sketch trim and extend snap geometry to boundaries', async () => {
  await closeSketchEditor();
  await page.click('#btn-new-sketch');
  await page.waitForFunction(
    () => document.querySelector('#sketch-plane-modal')?.classList.contains('is-open'),
    null,
    { timeout: 5000 },
  );
  await page.click('#sketch-plane-confirm');
  await page.waitForFunction(() => window.mcl_web.getSketchEditor().isOpen(), null, {
    timeout: 10000,
  });
  const drawLine = async (x1, y1, x2, y2) => {
    await page.click('[data-sketch-tool="line"]');
    await page.mouse.click(x1, y1);
    await page.mouse.click(x2, y2);
    await page.waitForTimeout(450);
  };
  await drawLine(500, 450, 900, 450);
  await drawLine(700, 380, 700, 620);

  // Trim the vertical line above the horizontal one.
  const beforeTrim = await page.evaluate(() => {
    const doc = JSON.parse(window.mcl_web.getSketchEditor().getScript());
    const lines = doc.primitives.filter((primitive) => primitive.type === 'line');
    const line = lines[1];
    const horizontal = lines[0];
    const boundary = doc.primitives.find((point) => point.id === horizontal.p1_id);
    const a = doc.primitives.find((point) => point.id === line.p1_id);
    const b = doc.primitives.find((point) => point.id === line.p2_id);
    return { id: line.id, a, b, boundaryY: boundary.y };
  });
  await page.click('[data-sketch-tool="trim"]');
  await page.mouse.click(700, 410);
  await page.waitForTimeout(700);
  const trimmed = await page.evaluate((lineId) => {
    const editor = window.mcl_web.getSketchEditor();
    const doc = JSON.parse(editor.getScript());
    const line = doc.primitives.find((primitive) => primitive.id === lineId);
    const a = line && doc.primitives.find((point) => point.id === line.p1_id);
    const b = line && doc.primitives.find((point) => point.id === line.p2_id);
    return { a, b, status: editor.getStatusText() };
  }, beforeTrim.id);
  console.log('  trim:', beforeTrim, '->', trimmed);
  if (
    !trimmed.a ||
    Math.abs(trimmed.a.y - beforeTrim.boundaryY) > 1e-3 ||
    Math.abs(trimmed.b.y - beforeTrim.b.y) > 1e-3
  ) {
    throw new Error(`trimming did not shorten the line to the boundary: ${JSON.stringify(trimmed)}`);
  }

  // Extend a short vertical line down to the horizontal boundary. Projected
  // model edges would also be valid boundaries, so hide them for determinism.
  await page.click('#sketch-references');
  await page.waitForTimeout(150);
  await drawLine(800, 300, 800, 350);
  const extendBefore = await page.evaluate(() => {
    const doc = JSON.parse(window.mcl_web.getSketchEditor().getScript());
    const line = doc.primitives.filter((primitive) => primitive.type === 'line').at(-1);
    const a = doc.primitives.find((point) => point.id === line.p1_id);
    const b = doc.primitives.find((point) => point.id === line.p2_id);
    return {
      a,
      b,
      screen: window.mcl_web.getSketchEditor().sketchToScreen(b.x, b.y),
    };
  });
  await page.click('[data-sketch-tool="extend"]');
  await page.mouse.click(extendBefore.screen.x, extendBefore.screen.y);
  await page.waitForTimeout(700);
  const extended = await page.evaluate(() => {
    const editor = window.mcl_web.getSketchEditor();
    const doc = JSON.parse(editor.getScript());
    const line = doc.primitives.filter((primitive) => primitive.type === 'line').at(-1);
    const a = doc.primitives.find((point) => point.id === line.p1_id);
    const b = doc.primitives.find((point) => point.id === line.p2_id);
    return { a, b, status: editor.getStatusText() };
  });
  console.log('  extend:', extendBefore, '->', extended);
  if (
    !extended.a ||
    !extended.b ||
    Math.abs(extended.b.y - beforeTrim.boundaryY) > 1e-3 ||
    Math.abs(extended.a.y - extendBefore.a.y) > 1e-3
  ) {
    throw new Error(`extend did not reach the boundary: ${JSON.stringify(extended)}`);
  }
  await page.click('#sketch-cancel');
  await page.waitForFunction(() => !window.mcl_web.getSketchEditor().isOpen(), null, {
    timeout: 5000,
  });
});

await step('distance and angle dimensions drive geometry and edit in degrees', async () => {
  await closeSketchEditor();
  await page.click('#btn-new-sketch');
  await page.waitForFunction(
    () => document.querySelector('#sketch-plane-modal')?.classList.contains('is-open'),
    null,
    { timeout: 5000 },
  );
  await page.click('#sketch-plane-confirm');
  await page.waitForFunction(() => window.mcl_web.getSketchEditor().isOpen(), null, {
    timeout: 10000,
  });
  await page.click('[data-sketch-tool="line"]');
  await page.mouse.click(500, 450);
  await page.mouse.click(900, 450);
  await page.waitForTimeout(450);
  await page.click('[data-sketch-tool="select"]');
  const points = await page.evaluate(() => {
    const editor = window.mcl_web.getSketchEditor();
    const doc = JSON.parse(editor.getScript());
    return doc.primitives
      .filter((primitive) => primitive.type === 'point')
      .slice(0, 2)
      .map((point) => ({
        ...point,
        screen: editor.sketchToScreen(point.x, point.y),
      }));
  });
  await page.mouse.click(points[0].screen.x, points[0].screen.y);
  await page.keyboard.down('Control');
  await page.mouse.click(points[1].screen.x, points[1].screen.y);
  await page.keyboard.up('Control');
  await page.click('[data-sketch-dimension="distance"]');
  await page.waitForTimeout(600);
  const distance = await page.evaluate(() => {
    const editor = window.mcl_web.getSketchEditor();
    const doc = JSON.parse(editor.getScript());
    const constraint = doc.primitives.find(
      (primitive) => primitive.type === 'p2p_distance',
    );
    const a = constraint && doc.primitives.find((point) => point.id === constraint.p1_id);
    const b = constraint && doc.primitives.find((point) => point.id === constraint.p2_id);
    const anchor = constraint
      ? editor.sketchToScreen((a.x + b.x) / 2, (a.y + b.y) / 2)
      : null;
    return { constraint, measured: a && b ? Math.hypot(a.x - b.x, a.y - b.y) : null, anchor };
  });
  console.log('  distance dimension:', distance);
  if (!distance.constraint || !distance.anchor) {
    throw new Error('the distance dimension was not created');
  }
  const distanceEditorOpen = await page.evaluate(() => {
    const host = document.querySelector('#sketch-value-editor');
    return host ? !host.hidden : false;
  });
  if (!distanceEditorOpen) {
    await page.mouse.dblclick(distance.anchor.x, distance.anchor.y);
    await page.waitForTimeout(250);
  }
  await page.fill('#sketch-value-input', '60');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(800);
  const valueEditor = await page.evaluate(() => {
    const host = document.querySelector('#sketch-value-editor');
    return {
      hidden: host?.hidden ?? null,
      display: host ? getComputedStyle(host).display : null,
      focused: document.activeElement?.id ?? null,
    };
  });
  if (!valueEditor.hidden || valueEditor.display !== 'none') {
    throw new Error(`the dimension editor stayed visible after Enter: ${JSON.stringify(valueEditor)}`);
  }
  if (valueEditor.focused === 'sketch-value-input') {
    throw new Error('the dimension editor input kept keyboard focus after Enter');
  }
  const afterDistance = await page.evaluate(() => {
    const doc = JSON.parse(window.mcl_web.getSketchEditor().getScript());
    const constraint = doc.primitives.find(
      (primitive) => primitive.type === 'p2p_distance',
    );
    const a = doc.primitives.find((point) => point.id === constraint.p1_id);
    const b = doc.primitives.find((point) => point.id === constraint.p2_id);
    return {
      value: constraint.distance,
      measured: Math.hypot(a.x - b.x, a.y - b.y),
    };
  });
  console.log('  distance after edit:', afterDistance);
  if (
    Math.abs(afterDistance.value - 60) > 1e-6 ||
    Math.abs(afterDistance.measured - 60) > 1e-3
  ) {
    throw new Error(`the distance dimension did not drive the geometry: ${JSON.stringify(afterDistance)}`);
  }

  // Angle: two lines, edit the dimension in degrees.
  await page.click('[data-sketch-tool="line"]');
  await page.mouse.click(500, 450);
  await page.mouse.click(750, 550);
  await page.waitForTimeout(450);
  await page.click('[data-sketch-tool="select"]');
  const lines = await page.evaluate(() => {
    const editor = window.mcl_web.getSketchEditor();
    const doc = JSON.parse(editor.getScript());
    return doc.primitives
      .filter((primitive) => primitive.type === 'line')
      .map((line) => {
        const a = doc.primitives.find((point) => point.id === line.p1_id);
        const b = doc.primitives.find((point) => point.id === line.p2_id);
        return { id: line.id, screen: editor.sketchToScreen((a.x + b.x) / 2, (a.y + b.y) / 2) };
      });
  });
  await page.mouse.click(lines[0].screen.x, lines[0].screen.y);
  await page.keyboard.down('Control');
  await page.mouse.click(lines[1].screen.x, lines[1].screen.y);
  await page.keyboard.up('Control');
  const angleBefore = await page.evaluate(() => {
    const doc = JSON.parse(window.mcl_web.getSketchEditor().getScript());
    return doc.primitives
      .filter((primitive) => primitive.type === 'line')
      .map((line) => ({
        id: line.id,
        a: doc.primitives.find((point) => point.id === line.p1_id),
        b: doc.primitives.find((point) => point.id === line.p2_id),
      }));
  });
  await page.click('[data-sketch-dimension="angle"]');
  await page.waitForTimeout(700);
  const angleAfter = await page.evaluate(() => {
    const doc = JSON.parse(window.mcl_web.getSketchEditor().getScript());
    return doc.primitives
      .filter((primitive) => primitive.type === 'line')
      .map((line) => ({
        id: line.id,
        a: doc.primitives.find((point) => point.id === line.p1_id),
        b: doc.primitives.find((point) => point.id === line.p2_id),
      }));
  });
  const angleMoved = angleBefore.some((beforeLine, index) => {
    const afterLine = angleAfter[index];
    if (!afterLine) return true;
    return (
      Math.abs(beforeLine.a.x - afterLine.a.x) > 1e-9 ||
      Math.abs(beforeLine.a.y - afterLine.a.y) > 1e-9 ||
      Math.abs(beforeLine.b.x - afterLine.b.x) > 1e-9 ||
      Math.abs(beforeLine.b.y - afterLine.b.y) > 1e-9
    );
  });
  if (angleMoved) {
    throw new Error('adding an angle dimension moved the lines before its value was edited');
  }
  const angle = await page.evaluate(() => {
    const editor = window.mcl_web.getSketchEditor();
    const doc = JSON.parse(editor.getScript());
    const constraint = doc.primitives.find(
      (primitive) => primitive.type === 'l2l_angle_ll',
    );
    const anchor = constraint ? editor['constraintAnchor'](constraint) : null;
    return {
      constraint,
      anchor: anchor ? editor.sketchToScreen(anchor.x, anchor.y) : null,
    };
  });
  console.log('  angle dimension:', angle);
  if (!angle.constraint || !angle.anchor) {
    throw new Error('the angle dimension was not created');
  }
  const angleEditorOpen = await page.evaluate(() => {
    const host = document.querySelector('#sketch-value-editor');
    return host ? !host.hidden : false;
  });
  if (!angleEditorOpen) {
    await page.mouse.dblclick(angle.anchor.x, angle.anchor.y);
    await page.waitForTimeout(250);
  }
  await page.fill('#sketch-value-input', '120');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(900);
  const afterAngle = await page.evaluate(() => {
    const editor = window.mcl_web.getSketchEditor();
    const doc = JSON.parse(editor.getScript());
    const constraint = doc.primitives.filter(
      (primitive) => primitive.type === 'l2l_angle_ll',
    ).at(-1);
    const lineA = doc.primitives.find((primitive) => primitive.id === constraint.l1_id);
    const lineB = doc.primitives.find((primitive) => primitive.id === constraint.l2_id);
    const a1 = doc.primitives.find((point) => point.id === lineA.p1_id);
    const a2 = doc.primitives.find((point) => point.id === lineA.p2_id);
    const b1 = doc.primitives.find((point) => point.id === lineB.p1_id);
    const b2 = doc.primitives.find((point) => point.id === lineB.p2_id);
    const angleA = Math.atan2(a2.y - a1.y, a2.x - a1.x);
    const angleB = Math.atan2(b2.y - b1.y, b2.x - b1.x);
    let measured = Math.abs(angleA - angleB) % Math.PI;
    return {
      radians: constraint.angle,
      degrees: (constraint.angle * 180) / Math.PI,
      measuredDegrees: (measured * 180) / Math.PI,
      status: editor.getStatusText(),
    };
  });
  console.log('  angle after edit:', afterAngle);
  if (
    Math.abs(afterAngle.radians - (120 * Math.PI) / 180) > 1e-6 ||
    Math.abs(afterAngle.measuredDegrees - 120) > 0.5
  ) {
    throw new Error(`the angle dimension did not drive the geometry: ${JSON.stringify(afterAngle)}`);
  }
  await page.click('#sketch-cancel');
  await page.waitForFunction(() => !window.mcl_web.getSketchEditor().isOpen(), null, {
    timeout: 5000,
  });
});

await step('constraint actions preserve already-valid geometry', async () => {
  await closeSketchEditor();
  await page.click('#btn-new-sketch');
  await page.waitForFunction(
    () => document.querySelector('#sketch-plane-modal')?.classList.contains('is-open'),
    null,
    { timeout: 5000 },
  );
  await page.click('#sketch-plane-confirm');
  await page.waitForFunction(() => window.mcl_web.getSketchEditor().isOpen(), null, {
    timeout: 10000,
  });
  const drawLine = async (x1, y1, x2, y2) => {
    await page.click('[data-sketch-tool="line"]');
    await page.mouse.click(x1, y1);
    await page.mouse.click(x2, y2);
    await page.waitForTimeout(420);
  };
  await drawLine(500, 390, 620, 450);
  await drawLine(500, 500, 620, 560);
  await page.click('[data-sketch-tool="select"]');
  const before = await page.evaluate(() => {
    const editor = window.mcl_web.getSketchEditor();
    const doc = JSON.parse(editor.getScript());
    return doc.primitives
      .filter((primitive) => primitive.type === 'line')
      .map((line) => {
        const a = doc.primitives.find((point) => point.id === line.p1_id);
        const b = doc.primitives.find((point) => point.id === line.p2_id);
        return {
          id: line.id,
          a: { x: a.x, y: a.y },
          b: { x: b.x, y: b.y },
          screen: editor.sketchToScreen((a.x + b.x) / 2, (a.y + b.y) / 2),
        };
      });
  });
  await page.mouse.click(before[0].screen.x, before[0].screen.y);
  await page.keyboard.down('Control');
  await page.mouse.click(before[1].screen.x, before[1].screen.y);
  await page.keyboard.up('Control');
  await applySketchConstraint('parallel');
  await page.waitForTimeout(800);
  const after = await page.evaluate(() => {
    const editor = window.mcl_web.getSketchEditor();
    const doc = JSON.parse(editor.getScript());
    return {
      lines: doc.primitives
        .filter((primitive) => primitive.type === 'line')
        .map((line) => {
          const a = doc.primitives.find((point) => point.id === line.p1_id);
          const b = doc.primitives.find((point) => point.id === line.p2_id);
          return { id: line.id, a: { x: a.x, y: a.y }, b: { x: b.x, y: b.y } };
        }),
      parallel: doc.primitives.some((primitive) => primitive.type === 'parallel'),
      status: editor.getStatusText(),
    };
  });
  console.log('  parallel preservation:', { before, after });
  if (!after.parallel) throw new Error('the parallel constraint was not created');
  const moved = before.some((line, index) => {
    const next = after.lines[index];
    return (
      !next ||
      Math.abs(line.a.x - next.a.x) > 1e-9 ||
      Math.abs(line.a.y - next.a.y) > 1e-9 ||
      Math.abs(line.b.x - next.b.x) > 1e-9 ||
      Math.abs(line.b.y - next.b.y) > 1e-9
    );
  });
  if (moved) {
    throw new Error('adding an already-satisfied parallel constraint moved the lines');
  }

  // Fixing a point is also a constraint action: toggling it must not shift any
  // other point in the sketch.
  const point = await page.evaluate(() => {
    const editor = window.mcl_web.getSketchEditor();
    const doc = JSON.parse(editor.getScript());
    const target = doc.primitives.find((primitive) => primitive.type === 'point');
    return {
      id: target.id,
      screen: editor.sketchToScreen(target.x, target.y),
      points: doc.primitives
        .filter((primitive) => primitive.type === 'point')
        .map((item) => ({ id: item.id, x: item.x, y: item.y })),
    };
  });
  await page.mouse.click(point.screen.x, point.screen.y);
  await applySketchConstraint('fix');
  await page.waitForTimeout(800);
  const fixed = await page.evaluate((targetId) => {
    const doc = JSON.parse(window.mcl_web.getSketchEditor().getScript());
    return {
      target: doc.primitives.find((primitive) => primitive.id === targetId),
      points: doc.primitives
        .filter((primitive) => primitive.type === 'point')
        .map((item) => ({ id: item.id, x: item.x, y: item.y })),
    };
  }, point.id);
  if (!fixed.target?.fixed) throw new Error('the fix constraint did not mark the point');
  const fixMoved = point.points.some((beforePoint) => {
    const next = fixed.points.find((item) => item.id === beforePoint.id);
    return (
      !next ||
      Math.abs(beforePoint.x - next.x) > 1e-9 ||
      Math.abs(beforePoint.y - next.y) > 1e-9
    );
  });
  if (fixMoved) {
    throw new Error('adding a fix constraint moved unrelated sketch points');
  }
  await page.click('#sketch-cancel');
  await page.waitForFunction(() => !window.mcl_web.getSketchEditor().isOpen(), null, {
    timeout: 5000,
  });
});

await step('sketch snapping finds line midpoints and circle quadrants', async () => {
  await closeSketchEditor();
  await page.click('#btn-new-sketch');
  await page.waitForFunction(
    () => document.querySelector('#sketch-plane-modal')?.classList.contains('is-open'),
    null,
    { timeout: 5000 },
  );
  await page.click('#sketch-plane-confirm');
  await page.waitForFunction(() => window.mcl_web.getSketchEditor().isOpen(), null, {
    timeout: 10000,
  });
  await page.click('[data-sketch-tool="line"]');
  await page.mouse.click(520, 360);
  await page.mouse.click(720, 460);
  await page.waitForTimeout(450);
  const line = await page.evaluate(() => {
    const editor = window.mcl_web.getSketchEditor();
    const doc = JSON.parse(editor.getScript());
    const entity = doc.primitives.find((primitive) => primitive.type === 'line');
    const a = doc.primitives.find((point) => point.id === entity.p1_id);
    const b = doc.primitives.find((point) => point.id === entity.p2_id);
    return {
      midpoint: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
      screen: editor.sketchToScreen((a.x + b.x) / 2, (a.y + b.y) / 2),
      count: doc.primitives.filter((primitive) => primitive.type === 'point').length,
    };
  });
  await page.click('[data-sketch-tool="point"]');
  await page.mouse.click(line.screen.x + 2, line.screen.y + 1);
  await page.waitForTimeout(450);
  const midpointPoint = await page.evaluate(() => {
    const doc = JSON.parse(window.mcl_web.getSketchEditor().getScript());
    return doc.primitives.filter((primitive) => primitive.type === 'point').at(-1);
  });
  if (
    !midpointPoint ||
    Math.abs(midpointPoint.x - line.midpoint.x) > 1e-6 ||
    Math.abs(midpointPoint.y - line.midpoint.y) > 1e-6
  ) {
    throw new Error(`line midpoint snapping failed: ${JSON.stringify({ line, midpointPoint })}`);
  }

  await page.click('[data-sketch-tool="circle"]');
  await page.mouse.click(850, 420);
  await page.mouse.click(900, 420);
  await page.waitForTimeout(500);
  const circle = await page.evaluate(() => {
    const editor = window.mcl_web.getSketchEditor();
    const doc = JSON.parse(editor.getScript());
    const entity = doc.primitives.find((primitive) => primitive.type === 'circle');
    const center = doc.primitives.find((point) => point.id === entity.c_id);
    const quadrant = { x: center.x + entity.radius, y: center.y };
    return {
      center,
      radius: entity.radius,
      quadrant,
      screen: editor.sketchToScreen(quadrant.x, quadrant.y),
    };
  });
  await page.click('[data-sketch-tool="point"]');
  await page.mouse.click(circle.screen.x - 1, circle.screen.y + 2);
  await page.waitForTimeout(450);
  const quadrantPoint = await page.evaluate(() => {
    const doc = JSON.parse(window.mcl_web.getSketchEditor().getScript());
    return doc.primitives.filter((primitive) => primitive.type === 'point').at(-1);
  });
  console.log('  snap points:', { midpoint: line.midpoint, midpointPoint, quadrant: circle.quadrant, quadrantPoint });
  if (
    !quadrantPoint ||
    Math.abs(quadrantPoint.x - circle.quadrant.x) > 1e-6 ||
    Math.abs(quadrantPoint.y - circle.quadrant.y) > 1e-6
  ) {
    throw new Error(`circle quadrant snapping failed: ${JSON.stringify({ circle, quadrantPoint })}`);
  }

  // Arc quadrants use the same 0°/90°/180°/270° points, filtered by the arc span.
  await page.click('[data-sketch-tool="arc"]');
  await page.mouse.click(350, 250);
  await page.mouse.click(400, 300);
  await page.mouse.click(400, 200);
  await page.waitForTimeout(500);
  const arc = await page.evaluate(() => {
    const editor = window.mcl_web.getSketchEditor();
    const doc = JSON.parse(editor.getScript());
    const entity = doc.primitives.find((primitive) => primitive.type === 'arc');
    const center = doc.primitives.find((point) => point.id === entity.c_id);
    const quadrant = { x: center.x + entity.radius, y: center.y };
    return {
      start: entity.start_angle,
      end: entity.end_angle,
      quadrant,
      screen: editor.sketchToScreen(quadrant.x, quadrant.y),
    };
  });
  await page.click('[data-sketch-tool="point"]');
  await page.mouse.click(arc.screen.x - 2, arc.screen.y + 1);
  await page.waitForTimeout(450);
  const arcQuadrantPoint = await page.evaluate(() => {
    const doc = JSON.parse(window.mcl_web.getSketchEditor().getScript());
    return doc.primitives.filter((primitive) => primitive.type === 'point').at(-1);
  });
  console.log('  arc quadrant snap:', { arc, arcQuadrantPoint });
  if (
    !arcQuadrantPoint ||
    Math.abs(arcQuadrantPoint.x - arc.quadrant.x) > 1e-6 ||
    Math.abs(arcQuadrantPoint.y - arc.quadrant.y) > 1e-6
  ) {
    throw new Error(`arc quadrant snapping failed: ${JSON.stringify({ arc, arcQuadrantPoint })}`);
  }
  await page.click('#sketch-cancel');
  await page.waitForFunction(() => !window.mcl_web.getSketchEditor().isOpen(), null, {
    timeout: 5000,
  });
});

await step('trim recognises a tangent circle contact and leaves an arc', async () => {
  await closeSketchEditor();
  await page.click('#btn-new-sketch');
  await page.waitForFunction(
    () => document.querySelector('#sketch-plane-modal')?.classList.contains('is-open'),
    null,
    { timeout: 5000 },
  );
  await page.click('#sketch-plane-confirm');
  await page.waitForFunction(() => window.mcl_web.getSketchEditor().isOpen(), null, {
    timeout: 10000,
  });
  await page.click('[data-sketch-tool="circle"]');
  await page.mouse.click(760, 500);
  await page.mouse.click(760, 440);
  await page.waitForTimeout(500);
  const circleInfo = await page.evaluate(() => {
    const editor = window.mcl_web.getSketchEditor();
    const doc = JSON.parse(editor.getScript());
    const circle = doc.primitives.find((primitive) => primitive.type === 'circle');
    const center = doc.primitives.find((point) => point.id === circle.c_id);
    const top = editor.sketchToScreen(center.x, center.y + circle.radius);
    return {
      center,
      radius: circle.radius,
      top,
      left: editor.sketchToScreen(center.x - circle.radius, center.y),
    };
  });
  // Make the tangent line exact: turn off grid snap for its endpoints and hide
  // model references so neither can perturb the contact point.
  for (const selector of ['#sketch-grid', '#sketch-references']) {
    const button = page.locator(selector);
    if ((await button.getAttribute('aria-pressed')) === 'true') await button.click();
  }
  await page.click('[data-sketch-tool="line"]');
  await page.mouse.click(circleInfo.top.x - 100, circleInfo.top.y);
  await page.mouse.click(circleInfo.top.x + 100, circleInfo.top.y);
  await page.waitForTimeout(500);
  const tangent = await page.evaluate(() => {
    const editor = window.mcl_web.getSketchEditor();
    const doc = JSON.parse(editor.getScript());
    const circle = doc.primitives.find((primitive) => primitive.type === 'circle');
    const center = doc.primitives.find((point) => point.id === circle.c_id);
    const line = doc.primitives.find((primitive) => primitive.type === 'line');
    const a = doc.primitives.find((point) => point.id === line.p1_id);
    const b = doc.primitives.find((point) => point.id === line.p2_id);
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    const distance =
      length > 1e-9
        ? Math.abs(
            (b.x - a.x) * (center.y - a.y) - (b.y - a.y) * (center.x - a.x),
          ) / length
        : null;
    return {
      radius: circle.radius,
      center,
      lineDistance: distance,
      click: editor.sketchToScreen(center.x - circle.radius, center.y),
    };
  });
  console.log('  tangent setup:', { circleInfo, tangent });
  if (
    tangent.lineDistance === null ||
    Math.abs(tangent.lineDistance - tangent.radius) > 1e-4
  ) {
    throw new Error(`the test line is not tangent: ${JSON.stringify(tangent)}`);
  }
  await page.click('[data-sketch-tool="trim"]');
  await page.mouse.click(tangent.click.x, tangent.click.y);
  await page.waitForTimeout(900);
  const trimmed = await page.evaluate(() => {
    const editor = window.mcl_web.getSketchEditor();
    const doc = JSON.parse(editor.getScript());
    const arc = doc.primitives.find((primitive) => primitive.type === 'arc');
    const circle = doc.primitives.find((primitive) => primitive.type === 'circle');
    const line = doc.primitives.find((primitive) => primitive.type === 'line');
    const span = arc
      ? ((arc.end_angle - arc.start_angle) % (Math.PI * 2) + Math.PI * 2) %
        (Math.PI * 2)
      : null;
    return {
      arc: arc
        ? { radius: arc.radius, start: arc.start_angle, end: arc.end_angle, span }
        : null,
      circle: Boolean(circle),
      line: Boolean(line),
      status: editor.getStatusText(),
    };
  });
  console.log('  tangent trim:', trimmed);
  if (trimmed.circle || !trimmed.arc || !trimmed.line) {
    throw new Error(`tangent trim did not leave an arc: ${JSON.stringify(trimmed)}`);
  }
  if (Math.abs(trimmed.arc.radius - tangent.radius) > 1e-6) {
    throw new Error(`the trimmed arc changed radius: ${JSON.stringify(trimmed)}`);
  }
  if (trimmed.arc.span < Math.PI * 1.5 - 0.2 || trimmed.arc.span > Math.PI * 1.5 + 0.2) {
    throw new Error(`the tangent trim removed the wrong arc span: ${trimmed.arc.span}`);
  }
  await page.click('#sketch-cancel');
  await page.waitForFunction(() => !window.mcl_web.getSketchEditor().isOpen(), null, {
    timeout: 5000,
  });
});

await step('sketch new drawing tools create polygons, three-point circles, ellipses and arcs', async () => {
  await closeSketchEditor();
  await page.click('#btn-new-sketch');
  await page.waitForFunction(
    () => document.querySelector('#sketch-plane-modal')?.classList.contains('is-open'),
    null,
    { timeout: 5000 },
  );
  await page.click('#sketch-plane-confirm');
  await page.waitForFunction(() => window.mcl_web.getSketchEditor().isOpen(), null, {
    timeout: 10000,
  });
  const click = async (x, y) => {
    await page.mouse.click(x, y);
    await page.waitForTimeout(150);
  };

  await page.click('[data-sketch-tool="polygon"]');
  await page.fill('#sketch-polygon-sides', '6');
  await click(450, 250);
  await click(520, 250);
  await page.waitForTimeout(500);

  await page.click('[data-sketch-tool="circle3"]');
  await click(750, 220);
  await click(850, 220);
  await click(800, 310);
  await page.waitForTimeout(500);

  await page.click('[data-sketch-tool="ellipse"]');
  await click(950, 420);
  await click(1050, 420);
  await click(950, 370);
  await page.waitForTimeout(500);

  await page.click('[data-sketch-tool="ellipseArc"]');
  await click(550, 470);
  await click(650, 470);
  await click(550, 420);
  await click(650, 470);
  await click(550, 520);
  await page.waitForTimeout(700);

  const state = await page.evaluate(() => {
    const editor = window.mcl_web.getSketchEditor();
    const document = JSON.parse(editor.getScript());
    const primitives = document.primitives;
    const ellipse = primitives.find((primitive) => primitive.type === 'ellipse');
    const ellipseArc = primitives.find((primitive) => primitive.type === 'arc_of_ellipse');
    return {
      lines: primitives.filter((primitive) => primitive.type === 'line').length,
      circles: primitives.filter((primitive) => primitive.type === 'circle').length,
      ellipse,
      ellipseArc,
      equalLength: primitives.filter((primitive) => primitive.type === 'equal_length').length,
      solver: editor.getSolverStatus(),
      status: editor.getStatusText(),
    };
  });
  console.log('  new sketch tools:', {
    lines: state.lines,
    circles: state.circles,
    ellipse: state.ellipse && {
      radmin: state.ellipse.radmin,
      c: state.ellipse.c_id,
      focus: state.ellipse.focus1_id,
    },
    ellipseArc: state.ellipseArc && {
      radmin: state.ellipseArc.radmin,
      start: state.ellipseArc.start_angle,
      end: state.ellipseArc.end_angle,
    },
    equalLength: state.equalLength,
    solver: state.solver,
  });
  if (state.lines < 6 || state.equalLength < 5) {
    throw new Error('the regular polygon was not created with six equal sides');
  }
  if (state.circles < 1) throw new Error('the three-point circle was not created');
  if (!state.ellipse || !state.ellipse.c_id || !state.ellipse.focus1_id || state.ellipse.radmin <= 0) {
    throw new Error(`the ellipse is incomplete: ${JSON.stringify(state.ellipse)}`);
  }
  if (
    !state.ellipseArc ||
    !Number.isFinite(state.ellipseArc.start_angle) ||
    !Number.isFinite(state.ellipseArc.end_angle)
  ) {
    throw new Error(`the elliptical arc is incomplete: ${JSON.stringify(state.ellipseArc)}`);
  }
  if (state.solver !== 'ok' || state.status) {
    throw new Error(`new drawing tools did not solve cleanly: ${JSON.stringify(state)}`);
  }
  await page.screenshot({ path: `${OUT}/sketch-new-tools.png` });

  await page.click('#sketch-finish');
  await page.waitForFunction(() => !window.mcl_web.getSketchEditor().isOpen(), null, {
    timeout: 30000,
  });
  await page.waitForFunction(
    () => window.mcl_web.getTreeModel().roots().some((node) => node.type === 'sketch'),
    null,
    { timeout: 10000 },
  );
  const built = await page.evaluate(() => {
    const node = window.mcl_web.getTreeModel().roots().find((item) => item.type === 'sketch');
    const body = node?.bodyIds?.[0] ? window.mcl_web.getBodies().find((item) => item.info.id === node.bodyIds[0]) : null;
    return {
      bodyIds: node?.bodyIds ?? [],
      edges: body?.info.edgeCount ?? 0,
      faces: body?.info.faceCount ?? 0,
    };
  });
  console.log('  new sketch body:', built);
  if (built.bodyIds.length !== 1 || built.edges < 8 || built.faces !== 0) {
    throw new Error(`new sketch geometry did not build a wire body: ${JSON.stringify(built)}`);
  }
});

await step('sketch fillet and chamfer trim two selected lines', async () => {
  await closeSketchEditor();
  await page.click('#btn-new-sketch');
  await page.waitForFunction(
    () => document.querySelector('#sketch-plane-modal')?.classList.contains('is-open'),
    null,
    { timeout: 5000 },
  );
  await page.click('#sketch-plane-confirm');
  await page.waitForFunction(() => window.mcl_web.getSketchEditor().isOpen(), null, {
    timeout: 10000,
  });
  const click = async (x, y) => {
    await page.mouse.click(x, y);
    await page.waitForTimeout(150);
  };
  const drawCorner = async (x, y) => {
    await page.click('[data-sketch-tool="line"]');
    await click(x, y);
    await click(x + 250, y);
    await page.click('[data-sketch-tool="line"]');
    await click(x, y);
    await click(x, y + 250);
    await page.waitForTimeout(450);
  };
  const selectLastTwoLines = async () => {
    const screens = await page.evaluate(() => {
      const editor = window.mcl_web.getSketchEditor();
      const document = JSON.parse(editor.getScript());
      return document.primitives
        .filter((primitive) => primitive.type === 'line')
        .slice(-2)
        .map((line) => {
          const a = document.primitives.find((item) => item.id === line.p1_id);
          const b = document.primitives.find((item) => item.id === line.p2_id);
          return editor.sketchToScreen((a.x + b.x) / 2, (a.y + b.y) / 2);
        });
    });
    await page.click('[data-sketch-tool="select"]');
    await click(screens[0].x, screens[0].y);
    await page.keyboard.down('Control');
    await click(screens[1].x, screens[1].y);
    await page.keyboard.up('Control');
    await page.waitForFunction(
      () => window.mcl_web.getSketchEditor().getSelectionIds().length === 2,
      null,
      { timeout: 5000 },
    );
  };

  await drawCorner(400, 300);
  const filletRadius = await page.evaluate(() => {
    const document = JSON.parse(window.mcl_web.getSketchEditor().getScript());
    const lines = document.primitives.filter((primitive) => primitive.type === 'line').slice(-2);
    const lengths = lines.map((line) => {
      const a = document.primitives.find((point) => point.id === line.p1_id);
      const b = document.primitives.find((point) => point.id === line.p2_id);
      return Math.hypot(b.x - a.x, b.y - a.y);
    });
    return Math.max(0.5, Math.min(25, Math.min(...lengths) * 0.2));
  });
  await selectLastTwoLines();
  await page.fill('#sketch-fillet-radius', String(filletRadius));
  await page.click('#sketch-fillet');
  await page.waitForTimeout(900);
  let state = await page.evaluate(() => {
    const editor = window.mcl_web.getSketchEditor();
    const document = JSON.parse(editor.getScript());
    const arc = document.primitives.find((primitive) => primitive.type === 'arc');
    return {
      arc: arc ? { radius: arc.radius, start: arc.start_angle, end: arc.end_angle } : null,
      solver: editor.getSolverStatus(),
      status: editor.getStatusText(),
      diagnostics: editor.getConstraintDiagnostics(),
    };
  });
  console.log('  fillet:', state);
  if (!state.arc || Math.abs(state.arc.radius - filletRadius) > 1e-6) {
    throw new Error(`the fillet arc is missing or has the wrong radius: ${JSON.stringify(state)}`);
  }
  if (state.solver !== 'ok' || state.status) {
    throw new Error(`the fillet created a solver conflict: ${JSON.stringify(state)}`);
  }

  await drawCorner(760, 300);
  const chamferDistance = await page.evaluate(() => {
    const document = JSON.parse(window.mcl_web.getSketchEditor().getScript());
    const lines = document.primitives.filter((primitive) => primitive.type === 'line').slice(-2);
    const lengths = lines.map((line) => {
      const a = document.primitives.find((point) => point.id === line.p1_id);
      const b = document.primitives.find((point) => point.id === line.p2_id);
      return Math.hypot(b.x - a.x, b.y - a.y);
    });
    return Math.max(0.5, Math.min(25, Math.min(...lengths) * 0.2));
  });
  await selectLastTwoLines();
  await page.fill('#sketch-fillet-radius', String(chamferDistance));
  const linesBefore = await page.evaluate(
    () => JSON.parse(window.mcl_web.getSketchEditor().getScript()).primitives.filter((primitive) => primitive.type === 'line').length,
  );
  await page.click('#sketch-chamfer');
  await page.waitForTimeout(900);
  state = await page.evaluate(() => {
    const editor = window.mcl_web.getSketchEditor();
    const document = JSON.parse(editor.getScript());
    return {
      lines: document.primitives.filter((primitive) => primitive.type === 'line').length,
      solver: editor.getSolverStatus(),
      status: editor.getStatusText(),
    };
  });
  console.log('  chamfer:', state, 'lines before', linesBefore);
  if (state.lines !== linesBefore + 1) {
    throw new Error(`the chamfer did not add one line: ${JSON.stringify(state)}`);
  }
  if (state.solver !== 'ok' || state.status) {
    throw new Error(`the chamfer created a solver conflict: ${JSON.stringify(state)}`);
  }
  await page.screenshot({ path: `${OUT}/sketch-fillet-chamfer.png` });
  await closeSketchEditor();
});

await step('trimming a constrained corner keeps the visible result', async () => {
  await closeSketchEditor();
  await page.click('#btn-new-sketch');
  await page.waitForFunction(
    () => document.querySelector('#sketch-plane-modal')?.classList.contains('is-open'),
    null,
    { timeout: 5000 },
  );
  await page.click('#sketch-plane-confirm');
  await page.waitForFunction(() => window.mcl_web.getSketchEditor().isOpen(), null, {
    timeout: 10000,
  });
  await page.click('[data-sketch-tool="rectangle"]');
  await page.mouse.click(500, 300);
  await page.mouse.click(850, 600);
  await page.waitForTimeout(600);
  const fixture = await page.evaluate(() => {
    const editor = window.mcl_web.getSketchEditor();
    const document = JSON.parse(editor.getScript());
    const points = document.primitives.filter((primitive) => primitive.type === 'point');
    const xs = points.map((point) => point.x);
    const ys = points.map((point) => point.y);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    const r = Math.min(maxX - minX, maxY - minY) / 4;
    return {
      maxX,
      maxY,
      r,
      center: editor.sketchToScreen(maxX - r, maxY - r),
      rim: editor.sketchToScreen(maxX, maxY - r),
      topTrim: editor.sketchToScreen(maxX - r / 2, maxY),
      rightTrim: editor.sketchToScreen(maxX, maxY - r / 2),
    };
  });
  await page.click('[data-sketch-tool="circle"]');
  await page.mouse.click(fixture.center.x, fixture.center.y);
  await page.mouse.click(fixture.rim.x, fixture.rim.y);
  await page.waitForTimeout(600);
  await page.click('[data-sketch-tool="trim"]');
  await page.mouse.click(fixture.topTrim.x, fixture.topTrim.y);
  await page.waitForTimeout(700);
  await page.mouse.click(fixture.rightTrim.x, fixture.rightTrim.y);
  await page.waitForTimeout(900);
  const result = await page.evaluate((corner) => {
    const editor = window.mcl_web.getSketchEditor();
    const document = JSON.parse(editor.getScript());
    const lines = document.primitives.filter((primitive) => primitive.type === 'line');
    const endpoints = [];
    for (const line of lines) {
      const a = document.primitives.find((point) => point.id === line.p1_id);
      const b = document.primitives.find((point) => point.id === line.p2_id);
      endpoints.push({ line: line.id, a: { x: a.x, y: a.y }, b: { x: b.x, y: b.y } });
    }
    return {
      endpoints,
      solver: editor.getSolverStatus(),
      status: editor.getStatusText(),
      diagnostics: editor.getConstraintDiagnostics(),
      corner,
    };
  }, { x: fixture.maxX, y: fixture.maxY, r: fixture.r });
  console.log('  constrained corner trim:', JSON.stringify(result.endpoints));
  const atCorner = result.endpoints.filter(
    ({ a, b }) =>
      (Math.abs(a.x - result.corner.x) < 1e-6 && Math.abs(a.y - result.corner.y) < 1e-6) ||
      (Math.abs(b.x - result.corner.x) < 1e-6 && Math.abs(b.y - result.corner.y) < 1e-6),
  );
  if (atCorner.length > 0) {
    throw new Error(`the trimmed corner is still referenced by a line: ${JSON.stringify(atCorner)}`);
  }
  const topLine = result.endpoints.find(
    ({ a, b }) =>
      Math.abs(a.y - result.corner.y) < 1e-6 || Math.abs(b.y - result.corner.y) < 1e-6,
  );
  const rightLine = result.endpoints.find(
    ({ a, b }) =>
      Math.abs(a.x - result.corner.x) < 1e-6 || Math.abs(b.x - result.corner.x) < 1e-6,
  );
  if (!topLine || !rightLine) {
    throw new Error(`the rectangle edges disappeared after trimming: ${JSON.stringify(result.endpoints)}`);
  }
  if (result.solver === 'conflict' || result.status) {
    throw new Error(`trimming the corner left a solver conflict: ${JSON.stringify(result)}`);
  }
  await page.screenshot({ path: `${OUT}/sketch-trim-constrained-corner.png` });
  await closeSketchEditor();
});

await step('intersection snapping locks a line start to two crossing entities', async () => {
  await closeSketchEditor();
  await page.click('#btn-new-sketch');
  await page.waitForFunction(
    () => document.querySelector('#sketch-plane-modal')?.classList.contains('is-open'),
    null,
    { timeout: 5000 },
  );
  await page.click('#sketch-plane-confirm');
  await page.waitForFunction(() => window.mcl_web.getSketchEditor().isOpen(), null, {
    timeout: 10000,
  });
  const click = async (x, y) => {
    await page.mouse.click(x, y);
    await page.waitForTimeout(150);
  };
  await page.click('[data-sketch-tool="line"]');
  await click(500, 350);
  await click(850, 350);
  await page.click('[data-sketch-tool="line"]');
  await click(680, 220);
  await click(680, 500);
  await page.waitForTimeout(500);
  const crossing = await page.evaluate(() => {
    const editor = window.mcl_web.getSketchEditor();
    const document = JSON.parse(editor.getScript());
    const lines = document.primitives.filter((primitive) => primitive.type === 'line');
    const horizontal = lines.find((line) => {
      const a = document.primitives.find((point) => point.id === line.p1_id);
      const b = document.primitives.find((point) => point.id === line.p2_id);
      return Math.abs(a.y - b.y) < 1e-6;
    });
    const vertical = lines.find((line) => {
      const a = document.primitives.find((point) => point.id === line.p1_id);
      const b = document.primitives.find((point) => point.id === line.p2_id);
      return Math.abs(a.x - b.x) < 1e-6;
    });
    const ha = document.primitives.find((point) => point.id === horizontal.p1_id);
    const va = document.primitives.find((point) => point.id === vertical.p1_id);
    const x = va.x;
    const y = ha.y;
    return { x, y, screen: editor.sketchToScreen(x, y) };
  });
  await page.click('[data-sketch-tool="line"]');
  await page.mouse.click(crossing.screen.x + 4, crossing.screen.y + 4);
  await page.mouse.click(crossing.screen.x + 150, crossing.screen.y + 80);
  await page.waitForTimeout(700);
  const snapped = await page.evaluate((expected) => {
    const document = JSON.parse(window.mcl_web.getSketchEditor().getScript());
    const lines = document.primitives.filter((primitive) => primitive.type === 'line');
    const line = lines.at(-1);
    const start = document.primitives.find((point) => point.id === line.p1_id);
    return { start, expected };
  }, { x: crossing.x, y: crossing.y });
  console.log('  intersection snap:', snapped);
  if (
    !snapped.start ||
    Math.abs(snapped.start.x - snapped.expected.x) > 1e-6 ||
    Math.abs(snapped.start.y - snapped.expected.y) > 1e-6
  ) {
    throw new Error(`the line start did not snap to the intersection: ${JSON.stringify(snapped)}`);
  }
  await closeSketchEditor();
});

await step('closing a sketch early restores camera navigation', async () => {
  await closeSketchEditor();
  await page.click('#btn-new-sketch');
  await page.waitForFunction(
    () => document.querySelector('#sketch-plane-modal')?.classList.contains('is-open'),
    null,
    { timeout: 5000 },
  );
  await page.click('#sketch-plane-confirm');
  await page.waitForFunction(() => window.mcl_web.getSketchEditor().isOpen(), null, {
    timeout: 10000,
  });
  // Close immediately, while the camera tween into the sketch view is still
  // running; restoring the pose must re-enable the navigation controls.
  await page.click('#sketch-cancel');
  await page.waitForFunction(() => !window.mcl_web.getSketchEditor().isOpen(), null, {
    timeout: 5000,
  });
  await page.waitForTimeout(100);
  const before = await page.evaluate(() => {
    const camera = window.mcl_web.viewer.camera;
    return {
      enabled: window.mcl_web.viewer.controls?.enabled,
      quaternion: [camera.quaternion.x, camera.quaternion.y, camera.quaternion.z, camera.quaternion.w],
      sketchLayer: document.querySelector('#sketch-layer')?.hidden,
    };
  });
  console.log('  viewport after early sketch close:', before);
  if (!before.enabled || !before.sketchLayer) {
    throw new Error(`the viewport stayed locked after closing the sketch: ${JSON.stringify(before)}`);
  }
  await page.mouse.move(700, 450);
  await page.mouse.down();
  await page.mouse.move(820, 520, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(250);
  const after = await page.evaluate(() => {
    const camera = window.mcl_web.viewer.camera;
    return [camera.quaternion.x, camera.quaternion.y, camera.quaternion.z, camera.quaternion.w];
  });
  const moved = after.some((value, index) => Math.abs(value - before.quaternion[index]) > 1e-4);
  if (!moved) {
    throw new Error(`the camera did not rotate after the sketch closed: ${JSON.stringify({ before: before.quaternion, after })}`);
  }
});

await step('uploading a lite PM JSON creates a converted PM node', async () => {
  await closeSketchEditor();
  const dir = await mkdtemp(join(tmpdir(), 'mcl-web-lite-'));
  const file = join(dir, 'Lite Upload.json');
  await writeFile(
    file,
    JSON.stringify({
      type: 'Box',
      features: [
        {
          type: 'Box',
          features: [],
          group: 'creator',
          coordinates: [],
          parameters: { x_size: 1, y_size: 2, z_size: 3 },
          assist_ids: ['child-assist'],
        },
      ],
      group: 'creator',
      coordinates: [[0, 0, 0]],
      parameters: { x_size: 10, y_size: 20, z_size: 30 },
      assist_ids: ['root-assist'],
      model_global_param: { height: 30 },
      color: [1, 2, 3, 0],
      name: 'Lite Upload Source',
    }),
  );
  await page.setInputFiles('#upload-source', file);
  await page.waitForFunction(
    () =>
      window.mcl_web
        .getTreeModel()
        .roots()
        .some((node) => node.type === 'pm' && node.name === 'Lite Upload'),
    null,
    { timeout: 30000 },
  );
  const converted = await page.evaluate(() => {
    const node = window.mcl_web
      .getTreeModel()
      .roots()
      .find((candidate) => candidate.type === 'pm' && candidate.name === 'Lite Upload');
    const document = node ? JSON.parse(node.script) : null;
    return {
      id: node?.id ?? null,
      document,
      log: window.mcl_web
        .getLogs()
        .filter((entry) => entry.source === 'import')
        .map((entry) => entry.message),
    };
  });
  console.log('  lite upload:', {
    type: converted.document?.type,
    name: converted.document?.name,
    creator: converted.document?.features?.[0]?.geometry?.creator_type,
  });
  const document = converted.document;
  if (
    !converted.id ||
    document?.type !== 'FeatureCollection' ||
    document.features?.length !== 1 ||
    document.features[0].geometry?.creator_type !== 'Box' ||
    document.features[0].features?.length !== 1 ||
    document.global_color !== true ||
    JSON.stringify(document.features[0].geometry?.assist_shapes_id_list) !==
      '["root-assist"]' ||
    JSON.stringify(document.model_global_param) !== '{"height":30}'
  ) {
    throw new Error(`the uploaded lite JSON was not converted: ${JSON.stringify(document)}`);
  }
  if (!converted.log.some((message) => message.includes('Converted lite PM JSON'))) {
    throw new Error('the conversion was not logged');
  }
  await page.evaluate((ids) => window.mcl_web.deleteNodes(ids), [converted.id]);
});

await step('PM lite helper converts nested nodes and recognises full scripts', async () => {
  const result = await page.evaluate(async () => {
    const lite = await import('/src/cad/pm-lite.ts');
    const liteDocument = {
      type: 'SmlibFillet',
      features: [
        {
          type: 'SmlibBox',
          features: [],
          group: 'creator',
          coordinates: [],
          parameters: { length: 10, width: 20, height: 30, return_shape: false },
          assist_ids: ['a1'],
          name: 'Base box',
        },
      ],
      group: 'operator',
      coordinates: [],
      parameters: { radius: 2, return_shape: true },
      model_global_param: { radius: 2 },
      color: [9, 8, 7, 0],
      name: 'Lite Fillet',
    };
    const liteSource = JSON.stringify(liteDocument);
    const normalised = lite.normalizePmScriptSource(liteSource);
    const fullSource = JSON.stringify({
      type: 'FeatureCollection',
      features: [{ type: 'Feature', geometry: { creator_type: 'Box' } }],
      name: 'Full',
    });
    const full = lite.normalizePmScriptSource(fullSource);
    const malformed = lite.normalizePmScriptSource('{"type":');
    return {
      detected: lite.isLitePmDocument(liteDocument),
      notFull: !lite.isLitePmDocument(JSON.parse(fullSource)),
      converted: normalised.converted,
      documentType: normalised.document?.type,
      name: normalised.document?.name,
      rootType: normalised.document?.features?.[0]?.geometry?.creator_type,
      rootOperator: normalised.document?.features?.[0]?.geometry?.is_operator,
      nested: normalised.document?.features?.[0]?.features?.length,
      nestedName: normalised.document?.features?.[0]?.features?.[0]?.properties?.name,
      nestedAssist:
        normalised.document?.features?.[0]?.features?.[0]?.geometry
          ?.assist_shapes_id_list,
      globalColor: normalised.document?.global_color,
      fullConverted: full.converted,
      fullUnchanged: full.source === fullSource,
      malformedConverted: malformed.converted,
      malformedDocument: malformed.document,
    };
  });
  console.log('  PM lite helper:', {
    detected: result.detected,
    converted: result.converted,
    documentType: result.documentType,
    rootType: result.rootType,
  });
  if (
    !result.detected ||
    !result.notFull ||
    !result.converted ||
    result.documentType !== 'FeatureCollection' ||
    result.name !== 'Lite Fillet' ||
    result.rootType !== 'SmlibFillet' ||
    result.rootOperator !== true ||
    result.nested !== 1 ||
    result.nestedName !== 'Base box' ||
    JSON.stringify(result.nestedAssist) !== '["a1"]' ||
    result.globalColor !== true ||
    result.fullConverted ||
    !result.fullUnchanged ||
    result.malformedConverted ||
    result.malformedDocument !== null
  ) {
    throw new Error(`PM lite helper output is wrong: ${JSON.stringify(result)}`);
  }
});

await step('sketch pure helpers parse documents and build PlanegcsScript payloads', async () => {
  const pure = await page.evaluate(async () => {
    const sketch = await import('/src/cad/sketch.ts');
    const xy = sketch.createStandardPlane('XY');
    const xz = sketch.createStandardPlane('XZ');
    let errorCode = null;
    try {
      sketch.parseSketchScript('{}');
    } catch (error) {
      errorCode = error.code;
    }
    const document = {
      type: 'sketch',
      version: 1,
      plane: xy,
      primitives: [{ id: 'p1', type: 'point', x: 0, y: 0, fixed: false }],
    };
    const pm = JSON.parse(sketch.buildPlanegcsOperatorDocument('Demo', document));
    const feature = pm.features[0].geometry;
    const scriptValue = feature.parameters.script;
    const embedded =
      typeof scriptValue === 'string' ? JSON.parse(scriptValue) : scriptValue;
    return {
      normal: xy.normal,
      xzNormal: xz.normal,
      xzY: xz.yAxis,
      errorCode,
      parsed: sketch.parseSketchScript(JSON.stringify(document)).primitives.length,
      creator: feature.creator_type,
      group: feature.creator_group,
      script: feature.parameters.script,
      scriptIsObject: Boolean(
        scriptValue && typeof scriptValue === 'object' && !Array.isArray(scriptValue),
      ),
      scriptJson: JSON.stringify(scriptValue),
      serialized: sketch.serializeSketchDocument(document),
      scriptType: embedded.type,
      scriptVersion: embedded.version,
      scriptPlane: embedded.plane.type,
      scriptPrimitives: embedded.primitives.length,
      scriptIsArray: Array.isArray(embedded),
      returnPoints: feature.parameters.return_points,
      returnEdges: feature.parameters.return_edges,
      returnWires: feature.parameters.return_wires,
      returnClosedWires: feature.parameters.return_closed_wires,
      returnFaces: feature.parameters.return_faces,
      tolerance: feature.parameters.tolerance,
      type: pm.type,
      roots: pm.features.length,
    };
  });
  console.log('  sketch helpers:', {
    normal: pure.normal,
    xzNormal: pure.xzNormal,
    errorCode: pure.errorCode,
    creator: pure.creator,
  });
  if (
    pure.normal.join() !== '0,0,1' ||
    pure.xzNormal.join() !== '0,-1,0' ||
    pure.xzY.join() !== '0,0,1' ||
    pure.errorCode !== 'plane' ||
    pure.parsed !== 1 ||
    pure.creator !== 'PlanegcsScript' ||
    pure.group !== 'operator' ||
    !pure.scriptIsObject ||
    pure.scriptJson !== JSON.stringify(JSON.parse(pure.serialized)) ||
    pure.scriptType !== 'sketch' ||
    pure.scriptVersion !== 1 ||
    pure.scriptPlane !== 'XY' ||
    pure.scriptPrimitives !== 1 ||
    pure.scriptIsArray ||
    pure.returnPoints !== false ||
    pure.returnEdges !== true ||
    pure.returnWires !== true ||
    pure.returnClosedWires !== false ||
    pure.returnFaces !== false ||
    pure.tolerance !== 0.000001 ||
    pure.type !== 'FeatureCollection' ||
    pure.roots !== 1
  ) {
    throw new Error(`sketch helper output is wrong: ${JSON.stringify(pure)}`);
  }
});
await step('reference models upload as local geometry nodes in all four formats', async () => {
  const encoded = await page.evaluate(() => {
    const bodyId = window.mcl_web.getBodies()[0].info.id;
    const toBase64 = (bytes) => {
      let binary = '';
      for (let offset = 0; offset < bytes.length; offset += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
      }
      return btoa(binary);
    };
    return {
      brep: toBase64(window.mcl_web.client.exportBodies([bodyId], 'brep')),
      step: toBase64(window.mcl_web.client.exportBodies([bodyId], 'step')),
      iges: toBase64(window.mcl_web.client.exportBodies([bodyId], 'iges')),
      stl: toBase64(window.mcl_web.client.exportBodies([bodyId], 'stl')),
    };
  });
  const uploads = [
    { format: 'brep', name: 'smoke-reference.brep', mime: 'application/octet-stream' },
    { format: 'step', name: 'smoke-reference.stp', mime: 'model/step' },
    { format: 'iges', name: 'smoke-reference.igs', mime: 'model/iges' },
    { format: 'stl', name: 'smoke-reference.stl', mime: 'model/stl' },
  ];
  const beforeBodies = await page.evaluate(() => window.mcl_web.getBodies().length);
  const uploadFile = (upload) => ({
    name: upload.name,
    mimeType: upload.mime,
    buffer: Buffer.from(encoded[upload.format], 'base64'),
  });
  await page.click('#menu-trigger-file');
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.click('[data-menu-item="upload-reference"]'),
  ]);
  await chooser.setFiles(uploadFile(uploads[0]));
  for (const upload of uploads) {
    if (upload !== uploads[0]) {
      await page.setInputFiles('#upload-reference', uploadFile(upload));
    }
    await page.waitForFunction(
      (format) => {
        const model = window.mcl_web.getTreeModel();
        const visit = (nodes) =>
          nodes.some(
            (node) =>
              (node.type === 'reference' &&
                JSON.parse(node.script).format === format &&
                node.bodyIds.length > 0) ||
              (node.type === 'folder' && visit(model.children(node.id))),
          );
        return visit(model.roots());
      },
      upload.format,
      { timeout: 30000 },
    );
  }
  const state = await page.evaluate(() => {
    const model = window.mcl_web.getTreeModel();
    const references = [];
    const visit = (nodes) => {
      for (const node of nodes) {
        if (node.type === 'folder') {
          visit(model.children(node.id));
          continue;
        }
        if (node.type !== 'reference') continue;
        const document = JSON.parse(node.script);
        references.push({
          id: node.id,
          name: node.name,
          type: node.type,
          format: document.format,
          fileName: document.fileName,
          size: document.size,
          dataPrefix: document.data.slice(0, 60),
          bodyIds: [...node.bodyIds],
        });
      }
    };
    visit(model.roots());
    return {
      references,
      bodies: window.mcl_web.getBodies().length,
    };
  });
  console.log('  reference nodes:', {
    count: state.references.length,
    formats: state.references.map((reference) => reference.format),
    bodies: state.bodies,
  });
  const expectedFormats = ['brep', 'step', 'iges', 'stl'];
  if (
    state.references.length !== 4 ||
    !expectedFormats.every((format) =>
      state.references.some((reference) => reference.format === format),
    ) ||
    state.references.some(
      (reference) =>
        reference.type !== 'reference' ||
        reference.size <= 0 ||
        reference.bodyIds.length !== 1,
    ) ||
    state.bodies !== beforeBodies + 4
  ) {
    throw new Error(`reference models were not imported: ${JSON.stringify(state)}`);
  }
  await page.click(`[data-node-id="${state.references[0].id}"] .tree-name`);
  await wait(200);
  const inspector = await page.evaluate(() => ({
    text: document.querySelector('#inspector')?.innerText ?? '',
    selected: window.mcl_web.getSelectedNode()?.type ?? null,
  }));
  if (
    inspector.selected !== 'reference' ||
    !inspector.text.includes('参考模型文件') ||
    !inspector.text.includes(state.references[0].fileName) ||
    inspector.text.includes(state.references[0].dataPrefix)
  ) {
    throw new Error(`the reference inspector is wrong: ${JSON.stringify(inspector)}`);
  }
  await page.click('#menu-trigger-file');
  await wait(100);
  const referenceBadge = await page.evaluate(
    () =>
      document.querySelector('[data-menu-item="download-source"] .menu-item-badge')
        ?.textContent ?? '',
  );
  await page.keyboard.press('Escape');
  if (referenceBadge.trim() !== state.references[0].format.toUpperCase()) {
    throw new Error(`the reference download badge is wrong: ${referenceBadge}`);
  }
  await activateDockTab('geometry');
});

await step('geometry tree nodes persist across a reload through localStorage', async () => {
  const readTree = () =>
    page.evaluate(() => {
      const model = window.mcl_web.getTreeModel();
      const nodes = [];
      const visit = (list) => {
        for (const node of list) {
          nodes.push({
            id: node.id,
            type: node.type,
            name: node.name,
            parentId: node.parentId,
            script: node.type === 'folder' ? null : node.script,
            color: node.type === 'folder' ? null : node.color,
            opacity: node.type === 'folder' ? null : node.opacity,
            visible: node.visible,
            expanded: node.type === 'folder' ? node.expanded : null,
          });
          if (node.type === 'folder') visit(model.children(node.id));
        }
      };
      visit(model.roots());
      let stored = null;
      try {
        stored = JSON.parse(localStorage.getItem('mcl_web_tree_state') ?? 'null');
      } catch {
        stored = null;
      }
      return {
        nodes,
        selected: window.mcl_web.getSelectedNodes().map((node) => node.id),
        bodies: window.mcl_web.getBodies().length,
        storedNodes: stored?.nodes?.length ?? 0,
        storedVersion: stored?.version ?? null,
        pageText: document.body.innerText,
      };
    });

  // Build a small known tree so the reload covers folders, geometry and a PM
  // node regardless of what earlier steps left behind.
  await page.evaluate(() => {
    const model = window.mcl_web.getTreeModel();
    model.createFolder('持久化文件夹', null);
    window.mcl_web.renderPanels();
  });
  await page.evaluate(async () => {
    const document = {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          geometry: {
            type: 'MultiPoint',
            creator_type: 'Box',
            creator_group: 'creator',
            coordinates: [],
            parameters: { size: 5 },
          },
          properties: { name: 'Persisted_PM' },
          features: [],
        },
      ],
      name: 'persisted-pm',
      model_global_param: { depth: 2 },
      model_input_features: [],
      task_context_key: null,
      seed: 9,
      count: 1,
      types: ['box'],
    };
    await window.mcl_web.runPmScriptFromMcp(JSON.stringify(document));
  });
  await wait(400);
  const saved = await readTree();
  console.log('  persisted tree:', {
    nodes: saved.nodes.length,
    stored: saved.storedNodes,
    version: saved.storedVersion,
    selected: saved.selected,
    bodies: saved.bodies,
  });
  if (saved.nodes.length < 3) {
    throw new Error('the persistence test needs a non-trivial geometry tree');
  }
  if (saved.storedVersion !== 1 || saved.storedNodes !== saved.nodes.length) {
    throw new Error('the geometry tree was not written to localStorage');
  }
  if (saved.nodes.some((node) => node.type === 'folder' && !node.name)) {
    throw new Error('a saved folder lost its name');
  }
  if (!saved.nodes.some((node) => node.type === 'pm')) {
    throw new Error('the persistence test needs a PM node');
  }
  if (/OCCT|OpenCascade|DeepSeek|\bDSH\b|\bVTK\b/i.test(saved.pageText)) {
    throw new Error('product names are visible in the interface');
  }

  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(
    () =>
      !document.querySelector('#loading') ||
      document.querySelector('#loading').classList.contains('is-hidden'),
    null,
    { timeout: 120000 },
  );
  await page.waitForFunction(
    (count) => {
      const model = window.mcl_web.getTreeModel();
      let total = 0;
      const visit = (list) => {
        for (const node of list) {
          total += 1;
          if (node.type === 'folder') visit(model.children(node.id));
        }
      };
      visit(model.roots());
      return total === count;
    },
    saved.nodes.length,
    { timeout: 30000 },
  );
  await wait(500);

  const restored = await readTree();
  const simplified = (entry) => ({
    type: entry.type,
    name: entry.name,
    parentId: entry.parentId,
    script: entry.script,
    color: entry.color,
    opacity: entry.opacity,
    visible: entry.visible,
    expanded: entry.expanded,
  });
  if (
    JSON.stringify(restored.nodes.map(simplified)) !==
    JSON.stringify(saved.nodes.map(simplified))
  ) {
    throw new Error('the restored geometry tree differs from the saved tree');
  }
  if (restored.selected.join() !== saved.selected.join()) {
    throw new Error('the selected node was not restored');
  }
  if (restored.nodes.length !== saved.nodes.length) {
    throw new Error('reloading duplicated or dropped geometry nodes');
  }
  if (restored.bodies !== saved.bodies) {
    throw new Error(
      `restored ${restored.bodies} bodies instead of ${saved.bodies}`,
    );
  }
  if (restored.nodes.some((node) => node.type === 'folder' && !node.name)) {
    throw new Error('a restored folder lost its name');
  }
  await page.screenshot({ path: `${OUT}/99-restored-tree.png` });
});

console.log('\n=== CONSOLE / PAGE ERRORS ===');
if (errors.length === 0) console.log('none');
else for (const error of errors) console.log(error);

await browser.close();
if (server) await server.close();
process.exit(errors.length ? 1 : 0);