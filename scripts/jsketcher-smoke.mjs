/**
 * JSketcher sketch engine smoke test.
 *
 * Verifies the Settings engine selector, the embedded JSketcher editor host
 * (same-origin iframe, native SketchFormat_V3 round-trip and Save bridge),
 * `jsketch` node creation/editing/undo, workspace-free persistence across a
 * reload, the deferred PM-conversion context item, curve conversion (arc,
 * ellipse, elliptical arc, Bezier) and the unchanged Planegcs path.
 */
import { spawn } from 'node:child_process';
import { rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PORT = Number(process.env.MCL_JSKETCHER_TEST_PORT) || 5321;
const BRIDGE_PORT = Number(process.env.MCL_JSKETCHER_BRIDGE_PORT) || 8039;
const WORKSPACE = 'jsketcher-smoke';
const WORKSPACE_DIR = join(root, 'workspaces', WORKSPACE);
const BRIDGE_URL = `http://127.0.0.1:${BRIDGE_PORT}`;
const PLANE = {
  type: 'XY',
  origin: [0, 0, 0],
  normal: [0, 0, 1],
  xAxis: [1, 0, 0],
  yAxis: [0, 1, 0],
};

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

await rm(WORKSPACE_DIR, { recursive: true, force: true });
const bridge = spawn(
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
await waitFor(`${BRIDGE_URL}/health`);
process.env.VITE_ASSISTANT_URL = BRIDGE_URL;

const browser = await chromium.launch({
  executablePath: EDGE,
  headless: true,
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const server = await createServer({
  server: { port: PORT, strictPort: true, host: '127.0.0.1' },
  logLevel: 'error',
});
await server.listen();
const page = await browser.newPage({ viewport: { width: 1500, height: 940 } });
const errors = [];

await page.addInitScript(() => {
  const originalFetch = window.fetch.bind(window);
  window.fetch = (input, init) => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof Request
          ? input.url
          : String(input);
    if (url.includes('/api/v1/pm/definitions')) {
      return Promise.resolve(
        new Response(JSON.stringify({ all_creator_define: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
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
    if (url.includes('/api/v1/pm/evaluate')) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            ok: true,
            format: 'brep',
            unit: 'mm',
            requestId: 'jsketch-smoke',
            elapsedMs: 1,
            primitives: [],
          }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          },
        ),
      );
    }
    return originalFetch(input, init);
  };
});
page.on('console', (message) => {
  if (message.type() !== 'error') return;
  if (/ERR_CONNECTION_REFUSED/.test(message.text())) return;
  errors.push(`[console] ${message.text()}`);
});
page.on('pageerror', (error) => errors.push(`[pageerror] ${error.message}`));
page.on('requestfailed', (request) => {
  if (request.url().includes('favicon')) return;
  if (request.url().includes('/api/v1/pm/')) return;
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
const assert = (condition, message) => {
  if (!condition) throw new Error(message);
};
const wait = (ms) => page.waitForTimeout(ms);
const activateSettings = async () => {
  await page.click('[data-dock-tab="settings"]');
  await page.waitForSelector('#sketch-engine', { state: 'visible', timeout: 5000 });
};

const ready = async () => {
  await page.waitForFunction(
    () => !document.querySelector('#btn-new-node')?.disabled,
    null,
    { timeout: 120000 },
  );
};

await page.emulateMedia({ colorScheme: 'light' });
await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'domcontentloaded' });
await ready();
await page.evaluate(() => {
  localStorage.removeItem('mcl_web_tree_state');
  localStorage.removeItem('mcl_web_sketch_engine');
});
await page.reload({ waitUntil: 'domcontentloaded' });
await ready();

const sketchDocument = (objects) => ({
  version: 3,
  objects,
  dimensions: [],
  labels: [],
  stages: [],
  constants: '',
  metadata: {},
});
const segments = (count) =>
  Array.from({ length: count }, (_, index) => ({
    id: `seg${index + 1}`,
    type: 'Segment',
    role: null,
    stage: 0,
    data: {
      a: { x: index * 24, y: 0 },
      b: { x: index * 24 + 18, y: 12 },
    },
  }));

const openSketch = async () => {
  await page.click('[data-dock-tab="geometry"]');
  await page.waitForSelector('#btn-new-sketch', { state: 'visible', timeout: 5000 });
  await page.click('#btn-new-sketch');
  await page.waitForFunction(
    () => document.querySelector('#sketch-plane-modal')?.classList.contains('is-open'),
    null,
    { timeout: 10000 },
  );
  await page.click('#sketch-plane-confirm');
  await page.waitForFunction(
    () => {
      const frame = window.mcl_web.getJsketcherEditor().getFrame();
      const finish = frame.contentDocument?.querySelector('#mcl-jsketch-finish');
      return Boolean(window.mcl_web.getJsketcherEditor().isOpen && finish && !finish.disabled);
    },
    null,
    { timeout: 30000 },
  );
  await page.waitForFunction(
    () =>
      window.mcl_web
        .getJsketcherEditor()
        .getFrame()
        .contentDocument?.querySelectorAll('#right-toolbar button').length > 10,
    null,
    { timeout: 20000 },
  );
  await page.waitForFunction(
    () => {
      const frame = window.mcl_web.getJsketcherEditor().getFrame();
      const grid = frame.contentDocument?.querySelector('#mcl-sketch-grid');
      if (!grid || !grid.width || !grid.height) return false;
      const data = grid.getContext('2d').getImageData(0, 0, grid.width, grid.height).data;
      for (let index = 3; index < data.length; index += 4) {
        if (data[index] > 0) return true;
      }
      return false;
    },
    null,
    { timeout: 8000 },
  );
  await wait(300);
};

const seedEditor = async (document) => {
  await page.evaluate(
    (data) =>
      new Promise((resolve) => {
        const editor = window.mcl_web.getJsketcherEditor();
        localStorage.setItem(editor.getStorageKey(), JSON.stringify(data));
        const frame = editor.getFrame();
        const onLoad = () => {
          frame.removeEventListener('load', onLoad);
          resolve();
        };
        frame.addEventListener('load', onLoad);
        frame.contentWindow.location.reload();
      }),
    document,
  );
  await page.waitForFunction(
    () => {
      const frame = window.mcl_web.getJsketcherEditor().getFrame();
      const doc = frame.contentDocument;
      return Boolean(
        doc &&
          doc.readyState === 'complete' &&
          doc.querySelector('#viewer') &&
          doc.querySelectorAll('#right-toolbar button').length > 10,
      );
    },
    null,
    { timeout: 20000 },
  );
  await wait(350);
};

const finishEditor = async (name) => {
  await page.evaluate((value) => {
    const doc = window.mcl_web.getJsketcherEditor().getFrame().contentDocument;
    const input = doc.querySelector('#mcl-jsketch-name');
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    doc.querySelector('#mcl-jsketch-finish').click();
  }, name);
  await page.waitForFunction(() => !window.mcl_web.getJsketcherEditor().isOpen, null, {
    timeout: 30000,
  });
};

const nodeInfo = () =>
  page.evaluate(() => {
    const node = window.mcl_web
      .getTreeModel()
      .roots()
      .find((entry) => entry.type === 'jsketch');
    if (!node) return null;
    const body = window.mcl_web
      .getBodies()
      .find((entry) => entry.info?.id === node.bodyIds[0]);
    return {
      id: node.id,
      name: node.name,
      bodies: node.bodyIds.length,
      edges: body?.edges?.length ?? 0,
      script: JSON.parse(node.script),
    };
  });

await step('settings: engine selector defaults to Planegcs and persists', async () => {
  await activateSettings();
  const initial = await page.evaluate(() => ({
    select: document.querySelector('#sketch-engine')?.value,
    engine: window.mcl_web.getSketchEngineSetting(),
    hint: document.querySelector('#sketch-engine-hint')?.textContent,
  }));
  assert(initial.select === 'planegcs', `unexpected initial select: ${initial.select}`);
  assert(initial.engine === 'planegcs', `unexpected initial engine: ${initial.engine}`);
  assert(initial.hint?.includes('Planegcs'), 'engine hint should name Planegcs');
  await page.selectOption('#sketch-engine', 'jsketcher');
  const changed = await page.evaluate(() => ({
    stored: localStorage.getItem('mcl_web_sketch_engine'),
    engine: window.mcl_web.getSketchEngineSetting(),
    settings: window.mcl_web.getPmSettings().sketchEngine,
    hint: document.querySelector('#sketch-engine-hint')?.textContent,
  }));
  assert(changed.stored === 'jsketcher', 'engine choice was not stored');
  assert(changed.engine === 'jsketcher', 'engine accessor did not change');
  assert(changed.settings === 'jsketcher', 'getPmSettings did not expose the engine');
  assert(changed.hint?.includes('JSketcher'), 'engine hint should name JSketcher');
});

await step('editor: new sketch opens the embedded JSketcher UI', async () => {
  await openSketch();
  const state = await page.evaluate(() => {
    const editor = window.mcl_web.getJsketcherEditor();
    const doc = editor.getFrame().contentDocument;
    return {
      layer: !document.querySelector('#jsketch-layer').hidden,
      topbarHidden: getComputedStyle(document.querySelector('.topbar')).display === 'none',
      toolbar: Boolean(doc.querySelector('#mcl-jsketch-host-bar')),
      mode: document.documentElement.dataset.jsketchMode,
      status: doc.querySelector('#mcl-jsketch-status')?.textContent,
      engineChip: doc.querySelector('.mcl-engine-chip')?.textContent,
      planeChip: doc.querySelector('#mcl-jsketch-plane')?.textContent,
      hostControls: (() => {
        const name = doc.querySelector('#mcl-jsketch-name');
        return {
          finish: doc.querySelector('#mcl-jsketch-finish')?.textContent.trim(),
          cancel: doc.querySelector('#mcl-jsketch-cancel')?.textContent.trim(),
          fit: Boolean(doc.querySelector('#mcl-jsketch-fit')),
          name: name?.value,
          namePlaceholder: name?.placeholder,
        };
      })(),
      topButtons: doc.querySelectorAll('#top-toolbar button').length,
      rightButtons: doc.querySelectorAll('#right-toolbar button').length,
      dockNodes: doc.querySelectorAll('#dock .dock-node').length,
      statusButtons: doc.querySelectorAll('#status .button-group .dock-btn').length,
      savedTitle: doc
        .querySelector('#top-toolbar button[data-mcl-action="Save sketch"]')
        ?.getAttribute('data-tip'),
      background: getComputedStyle(doc.querySelector('#viewer-container')).backgroundColor,
      headerRect: doc
        .querySelector('#jsketcher-root > div > div:nth-child(2)')
        ?.getBoundingClientRect()
        .toJSON(),
      headerStyle: (() => {
        const header = doc.querySelector('#jsketcher-root > div > div:nth-child(2)');
        if (!header) return null;
        const style = getComputedStyle(header);
        return {
          background: style.backgroundColor,
          radius: style.borderRadius,
          border: style.borderTopWidth,
          zIndex: style.zIndex,
        };
      })(),
      rightRect: doc.querySelector('#right-toolbar')?.getBoundingClientRect().toJSON(),
      rightStyle: (() => {
        const right = doc.querySelector('#right-toolbar');
        if (!right) return null;
        const style = getComputedStyle(right);
        return {
          background: style.backgroundColor,
          radius: style.borderRadius,
          width: style.width,
          zIndex: style.zIndex,
        };
      })(),
      toolbarIcons: (() => {
        const buttons = [...doc.querySelectorAll('#top-toolbar button, #right-toolbar button')]
          .filter(
            (button) =>
              button.dataset.mclAction !== 'Save sketch' &&
              button.getBoundingClientRect().width > 10,
          );
        return {
          count: buttons.length,
          decorated: buttons.filter(
            (button) =>
              button.dataset.mclIcon &&
              button.style.getPropertyValue('--mcl-icon-image'),
          ).length,
          nativeTitles: buttons.filter((button) => button.hasAttribute('title')).length,
          icons: buttons.map((button) => button.dataset.mclIcon),
        };
      })(),
      grid: (() => {
        const canvas = doc.querySelector('#mcl-sketch-grid');
        if (!canvas) return null;
        const data = canvas
          .getContext('2d')
          .getImageData(0, 0, canvas.width, canvas.height).data;
        let pixels = 0;
        for (let index = 3; index < data.length; index += 4) {
          if (data[index] > 0) pixels += 1;
        }
        const viewer = doc.querySelector('#viewer');
        return {
          width: canvas.width,
          height: canvas.height,
          viewerWidth: viewer.width,
          viewerHeight: viewer.height,
          pixels,
          zIndex: getComputedStyle(canvas).zIndex,
        };
      })(),
      constraintTitle: (() => {
        const title = doc.querySelector('#dock .x-ConstraintExplorer-titleBar');
        if (!title) return null;
        const style = getComputedStyle(title);
        return { background: style.backgroundColor, color: style.color, text: title.textContent.trim() };
      })(),
      statusLabels: [...doc.querySelectorAll('#status .dock-btn')].map(
        (button) => button.textContent.trim(),
      ),
    };
  });
  assert(state.layer, 'jsketch layer is hidden');
  assert(state.topbarHidden, 'the application topbar is still visible in sketch mode');
  assert(state.toolbar, 'combined JSketcher host toolbar is missing');
  assert(state.mode === 'on', 'jsketch mode flag missing');
  assert(!state.status, `unexpected status text: ${state.status}`);
  assert(state.engineChip === 'JSketcher', 'engine chip is missing');
  assert(state.planeChip === 'XY', `unexpected plane chip: ${state.planeChip}`);
  assert(state.hostControls.finish?.includes('完成'), 'Finish is missing from the combined toolbar');
  assert(state.hostControls.cancel?.includes('取消'), 'Cancel is missing from the combined toolbar');
  assert(state.hostControls.fit, 'Fit is missing from the combined toolbar');
  assert(state.hostControls.name === '草图 1', `unexpected name: ${state.hostControls.name}`);
  assert(state.hostControls.namePlaceholder === '草图名称', 'name placeholder was not localized');
  assert(state.topButtons > 10 && state.rightButtons > 10, 'toolbars did not mount');
  assert(state.dockNodes === 3, `expected 3 dock panels, got ${state.dockNodes}`);
  assert(state.statusButtons === 4, `expected 4 status buttons, got ${state.statusButtons}`);
  assert(state.savedTitle === '保存草图', 'tooltips were not localized');
  assert(!/rgb\(255, 255, 255\)/.test(state.background), 'canvas should not be pure white');
  assert(state.headerRect, 'toolbar header is missing');
  assert(
    state.headerRect.left >= 8 && state.headerRect.right <= 1500,
    'toolbar card overflows the frame',
  );
  assert(
    parseFloat(state.headerStyle.radius) >= 10 &&
      state.headerStyle.background !== 'rgba(0, 0, 0, 0)' &&
      parseFloat(state.headerStyle.border) >= 1,
    'toolbar card is not using the application card style',
  );
  assert(state.headerStyle.zIndex === '30', 'toolbar card is not above the canvas');
  assert(state.rightStyle.zIndex === '30', 'right toolbar is not above the canvas');
  assert(state.rightRect && state.rightRect.width <= 60, 'right toolbar is not compact');
  assert(
    parseFloat(state.rightStyle.radius) >= 10 &&
      state.rightStyle.background !== 'rgba(0, 0, 0, 0)',
    'right toolbar card is not themed',
  );
  assert(state.toolbarIcons.count > 25, 'expected both toolbars to expose their buttons');
  assert(
    state.toolbarIcons.decorated === state.toolbarIcons.count,
    'not every toolbar button has a custom icon',
  );
  assert(state.toolbarIcons.nativeTitles === 0, 'native title tooltips are still present');
  for (const action of ['Add a segment', 'Add a circle', 'point coincident constraint', 'locks a point']) {
    assert(state.toolbarIcons.icons.includes(action), `missing icon for ${action}`);
  }
  assert(state.grid, 'CAD grid canvas is missing');
  assert(
    state.grid.width === state.grid.viewerWidth && state.grid.height === state.grid.viewerHeight,
    'grid canvas is not aligned with the sketch canvas',
  );
  assert(state.grid.pixels > 1000, `grid painted only ${state.grid.pixels} pixels`);
  assert(state.grid.zIndex === '0', 'grid should sit behind the sketch canvas');
  assert(state.constraintTitle, 'constraint title bar is missing');
  assert(
    /^rgb\(\d+,\s*\d+,\s*\d+\)$/.test(state.constraintTitle.background) &&
      state.constraintTitle.background !== 'rgb(0, 0, 0)' &&
      state.constraintTitle.background !== 'rgba(0, 0, 0, 0.7)',
    `constraint title bar is still dark: ${state.constraintTitle.background}`,
  );
  assert(state.constraintTitle.text === '阶段', 'dock heading was not localized');
  assert(
    state.statusLabels.join() === '尺寸,属性,约束,命令',
    'status bar labels were not themed/localized',
  );
});

await step('editor chrome: themed export dialog', async () => {
  await page.evaluate(() => {
    const doc = window.mcl_web.getJsketcherEditor().getFrame().contentDocument;
    doc
      .querySelector('#top-toolbar button[data-mcl-action="Export sketch to other formats"]')
      .click();
  });
  await page.waitForFunction(
    () =>
      window.mcl_web
        .getJsketcherEditor()
        .getFrame()
        .contentDocument?.querySelector('#global-windows .x-Window'),
    null,
    { timeout: 5000 },
  );
  const state = await page.evaluate(() => {
    const doc = window.mcl_web.getJsketcherEditor().getFrame().contentDocument;
    const win = doc.querySelector('#global-windows .x-Window');
    const bar = win?.querySelector('.x-Window-bar');
    const content = win?.querySelector('.x-Window-content');
    const item = win?.querySelector('.icon-button');
    const close = win?.querySelector('.x-Window-button');
    const style = (element) => (element ? getComputedStyle(element) : null);
    return {
      windowBackground: style(win)?.backgroundColor,
      barBackground: style(bar)?.backgroundColor,
      contentBackground: style(content)?.backgroundColor,
      itemText: item?.textContent?.trim(),
      itemIcon: Boolean(
        item?.dataset.mclIcon &&
          item.style.getPropertyValue('--mcl-icon-image'),
      ),
      closeIcon: Boolean(close?.querySelector('svg')),
      title: win?.querySelector('.x-Window-title')?.textContent?.trim(),
      radius: style(win)?.borderRadius,
    };
  });
  assert(
    state.windowBackground && !/rgb\(0, 0, 0\)/.test(state.windowBackground),
    'export window is still dark',
  );
  assert(
    state.barBackground && !/rgb\(0, 0, 0\)/.test(state.barBackground),
    'export title bar is still dark',
  );
  assert(
    state.contentBackground && !/rgb\(0, 0, 0\)/.test(state.contentBackground),
    'export content is still dark',
  );
  assert(state.itemText?.includes('导出 SVG'), `export item was not localized: ${state.itemText}`);
  assert(state.itemIcon && state.closeIcon, 'export dialog icons were not redrawn');
  assert(state.title === '导出格式', `export title was not localized: ${state.title}`);
  assert(parseFloat(state.radius) >= 10, 'export window does not use the application card radius');
  await page.evaluate(() => {
    const doc = window.mcl_web.getJsketcherEditor().getFrame().contentDocument;
    doc.querySelector('#global-windows .x-Window-button')?.click();
  });
  await page.waitForFunction(
    () =>
      !window.mcl_web
        .getJsketcherEditor()
        .getFrame()
        .contentDocument?.querySelector('#global-windows .x-Window'),
    null,
    { timeout: 5000 },
  );
});

await step('editor chrome: object properties and constraint rows are themed', async () => {
  await seedEditor(
    sketchDocument([
      {
        id: '1',
        type: 'Circle',
        role: null,
        stage: 0,
        data: { c: { x: 0, y: 0 }, r: 40 },
      },
      {
        id: '2',
        type: 'Segment',
        role: null,
        stage: 0,
        data: { a: { x: -80, y: 0 }, b: { x: 80, y: 50 } },
      },
    ]),
  );
  const selected = await page.evaluate(() => {
    const doc = window.mcl_web.getJsketcherEditor().getFrame().contentDocument;
    const canvas = doc.querySelector('#viewer');
    const key = Object.keys(canvas).find((name) =>
      name.startsWith('__reactInternalInstance'),
    );
    let fiber = key ? canvas[key] : null;
    let context = null;
    for (let index = 0; fiber && index < 20; index += 1, fiber = fiber.return) {
      if (
        fiber.tag === 0 &&
        fiber.memoizedState?.memoizedState?.viewer
      ) {
        context = fiber.memoizedState.memoizedState;
        break;
      }
    }
    if (!context) return false;
    const viewer = context.viewer;
    const circle = viewer
      .findLayerByName('sketch')
      .objects.find((object) => object.TYPE === 'Circle');
    if (!circle) return false;
    viewer.deselectAll?.();
    viewer.select([circle]);
    viewer.fullHeavyUIRefresh?.();
    return true;
  });
  assert(selected, 'could not select the JSketcher circle for the property probe');
  await page.waitForFunction(
    () =>
      window.mcl_web
        .getJsketcherEditor()
        .getFrame()
        .contentDocument?.querySelector('.x-ContextualControls'),
    null,
    { timeout: 5000 },
  );
  const popup = await page.evaluate(() => {
    const doc = window.mcl_web.getJsketcherEditor().getFrame().contentDocument;
    const element = doc.querySelector('.x-ContextualControls');
    const header = doc.querySelector('#jsketcher-root > div > div:nth-child(2)');
    const right = doc.querySelector('#right-toolbar');
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    const headerRect = header.getBoundingClientRect();
    const rightRect = right.getBoundingClientRect();
    const tag = element.querySelector('.x-ContextualControls-objectTag');
    const buttons = [...element.querySelectorAll('.icon-button')];
    const brightness = (value) => {
      const match = value.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
      return match
        ? (Number(match[1]) + Number(match[2]) + Number(match[3])) / 3
        : null;
    };
    return {
      background: style.backgroundColor,
      color: style.color,
      zIndex: style.zIndex,
      top: rect.top,
      right: rect.right,
      headerBottom: headerRect.bottom,
      rightToolbarLeft: rightRect.left,
      tagBackground: tag ? getComputedStyle(tag).backgroundColor : null,
      objectIconBackground: element.querySelector('.x-ContextualControls-objectIcon')
        ? getComputedStyle(element.querySelector('.x-ContextualControls-objectIcon'))
            .backgroundColor
        : null,
      tagText: tag?.textContent?.trim(),
      actions: buttons.map((button) => ({
        text: button.textContent.trim(),
        icon: Boolean(
          button.dataset.mclIcon &&
            button.style.getPropertyValue('--mcl-icon-image'),
        ),
      })),
      backgroundBrightness: brightness(style.backgroundColor),
    };
  });
  assert(popup.backgroundBrightness !== null && popup.backgroundBrightness > 180, 'object property popup is still dark');
  assert(popup.zIndex === '60', 'object property popup is not above the toolbar');
  assert(popup.top >= popup.headerBottom - 1, 'object property popup is still under the toolbar');
  assert(popup.right <= popup.rightToolbarLeft - 4, 'object property popup overlaps the constraint toolbar');
  assert(popup.tagText?.includes('Circle'), 'object tag is not shown');
  assert(
    popup.objectIconBackground === 'rgba(0, 0, 0, 0)',
    `object icon background is still dark: ${popup.objectIconBackground}`,
  );
  assert(
    popup.actions.some((action) => action.text.includes('半径长度')) &&
      popup.actions.some((action) => action.text.includes('添加标签')),
    'contextual actions were not localized',
  );
  assert(popup.actions.every((action) => action.icon), 'contextual action icons were not redrawn');

  await page.evaluate(() => {
    const doc = window.mcl_web.getJsketcherEditor().getFrame().contentDocument;
    const button = [...doc.querySelectorAll('.x-ContextualControls .icon-button')].find(
      (candidate) => candidate.textContent.includes('半径长度'),
    );
    button.click();
  });
  await page.waitForFunction(
    () => {
      const doc = window.mcl_web.getJsketcherEditor().getFrame().contentDocument;
      const title = doc.querySelector('.x-Window .x-Window-title');
      return title && title.textContent.includes('半径长度');
    },
    null,
    { timeout: 5000 },
  );
  const wizard = await page.evaluate(() => {
    const doc = window.mcl_web.getJsketcherEditor().getFrame().contentDocument;
    const win = doc.querySelector('.x-Window');
    const header = doc.querySelector('#jsketcher-root > div > div:nth-child(2)');
    const input = win.querySelector('.x-Field input');
    const style = getComputedStyle(win);
    const inputStyle = getComputedStyle(input);
    const brightness = (value) => {
      const match = value.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
      return match
        ? (Number(match[1]) + Number(match[2]) + Number(match[3])) / 3
        : null;
    };
    const rect = win.getBoundingClientRect();
    return {
      top: rect.top,
      headerBottom: header.getBoundingClientRect().bottom,
      backgroundBrightness: brightness(style.backgroundColor),
      inputBackgroundBrightness: brightness(inputStyle.backgroundColor),
      buttons: [...win.querySelectorAll('.x-ButtonGroup button')].map((button) =>
        button.textContent.trim(),
      ),
    };
  });
  assert(
    wizard.top >= wizard.headerBottom - 1,
    'constraint wizard is still hidden under the toolbar',
  );
  assert(
    wizard.backgroundBrightness > 180,
    'constraint wizard still has a dark background',
  );
  assert(
    wizard.inputBackgroundBrightness > 180,
    'constraint wizard input still has a dark background',
  );
  assert(
    wizard.buttons.includes('取消') && wizard.buttons.includes('应用'),
    `constraint wizard buttons were not localized: ${wizard.buttons.join()}`,
  );
  await page.evaluate(() => {
    const doc = window.mcl_web.getJsketcherEditor().getFrame().contentDocument;
    doc.querySelector('.x-Window .x-Field input')?.focus();
  });
  await page.keyboard.type('40');
  await wait(150);
  const activeField = await page.evaluate(() => {
    const doc = window.mcl_web.getJsketcherEditor().getFrame().contentDocument;
    const field = doc.querySelector('.x-Window .x-Field');
    const input = field?.querySelector('input');
    const style = getComputedStyle(field);
    const inputStyle = getComputedStyle(input);
    const brightness = (value) => {
      const match = value.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
      return match
        ? (Number(match[1]) + Number(match[2]) + Number(match[3])) / 3
        : null;
    };
    return {
      active: field?.classList.contains('x-Field-active'),
      backgroundBrightness: brightness(style.backgroundColor),
      inputBackgroundBrightness: brightness(inputStyle.backgroundColor),
    };
  });
  assert(
    activeField.inputBackgroundBrightness > 180 &&
      (!activeField.active || activeField.backgroundBrightness > 180),
    `constraint editor field became dark on focus: ${JSON.stringify(activeField)}`,
  );
  await page.evaluate(() => {
    const doc = window.mcl_web.getJsketcherEditor().getFrame().contentDocument;
    doc.querySelector('.x-Window .x-Window-button')?.click();
  });
  await page.waitForFunction(
    () => !window.mcl_web.getJsketcherEditor().getFrame().contentDocument?.querySelector('.x-Window'),
    null,
    { timeout: 5000 },
  );

  const row = await page.evaluate(async () => {
    const doc = window.mcl_web.getJsketcherEditor().getFrame().contentDocument;
    const canvas = doc.querySelector('#viewer');
    const key = Object.keys(canvas).find((name) =>
      name.startsWith('__reactInternalInstance'),
    );
    let fiber = key ? canvas[key] : null;
    let context = null;
    for (let index = 0; fiber && index < 20; index += 1, fiber = fiber.return) {
      if (fiber.tag === 0 && fiber.memoizedState?.memoizedState?.viewer) {
        context = fiber.memoizedState.memoizedState;
        break;
      }
    }
    if (!context) return null;
    const viewer = context.viewer;
    const segment = viewer
      .findLayerByName('sketch')
      .objects.find((object) => object.TYPE === 'Segment');
    if (!segment) return null;
    viewer.deselectAll?.();
    viewer.select([segment]);
    viewer.fullHeavyUIRefresh?.();
    await new Promise((resolve) => setTimeout(resolve, 250));
    doc
      .querySelector('#right-toolbar button[data-mcl-action="horizontal constraint"]')
      .click();
    await new Promise((resolve) => setTimeout(resolve, 600));
    const element = doc.querySelector('#constraint-list .x-ConstraintExplorer-objectItem');
    if (!element) return null;
    const style = getComputedStyle(element);
    const match = style.backgroundColor.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
    return {
      background: style.backgroundColor,
      color: style.color,
      brightness: match
        ? (Number(match[1]) + Number(match[2]) + Number(match[3])) / 3
        : null,
      text: element.textContent.trim(),
    };
  });
  assert(row, 'could not create a constraint row for the theme probe');
  assert(row.brightness !== null && row.brightness > 180, `constraint row is still dark: ${row.background}`);
  assert(row.text.includes('Line Horizontality'), 'constraint row text is missing');
});

await step('editor chrome: Add Label input stays light while typing', async () => {
  await seedEditor(
    sketchDocument([
      {
        id: '1',
        type: 'Segment',
        role: null,
        stage: 0,
        data: { a: { x: -80, y: 0 }, b: { x: 80, y: 50 } },
      },
    ]),
  );
  const selected = await page.evaluate(() => {
    const doc = window.mcl_web.getJsketcherEditor().getFrame().contentDocument;
    const canvas = doc.querySelector('#viewer');
    const key = Object.keys(canvas).find((name) =>
      name.startsWith('__reactInternalInstance'),
    );
    let fiber = key ? canvas[key] : null;
    let context = null;
    for (let index = 0; fiber && index < 20; index += 1, fiber = fiber.return) {
      if (fiber.tag === 0 && fiber.memoizedState?.memoizedState?.viewer) {
        context = fiber.memoizedState.memoizedState;
        break;
      }
    }
    if (!context) return false;
    const viewer = context.viewer;
    const segment = viewer
      .findLayerByName('sketch')
      .objects.find((object) => object.TYPE === 'Segment');
    if (!segment) return false;
    viewer.deselectAll?.();
    viewer.select([segment]);
    viewer.fullHeavyUIRefresh?.();
    return true;
  });
  assert(selected, 'could not select the segment for the Add Label probe');
  await page.waitForFunction(
    () =>
      window.mcl_web
        .getJsketcherEditor()
        .getFrame()
        .contentDocument?.querySelector('.x-ContextualControls'),
    null,
    { timeout: 5000 },
  );
  await page.evaluate(() => {
    const doc = window.mcl_web.getJsketcherEditor().getFrame().contentDocument;
    const button = [...doc.querySelectorAll('.x-ContextualControls .icon-button')].find(
      (candidate) => candidate.textContent.includes('添加标签'),
    );
    button.click();
  });
  await page.waitForFunction(
    () => {
      const doc = window.mcl_web.getJsketcherEditor().getFrame().contentDocument;
      const title = doc.querySelector('.x-Window .x-Window-title');
      return title && title.textContent.includes('标签文字');
    },
    null,
    { timeout: 5000 },
  );
  await page.evaluate(() => {
    const doc = window.mcl_web.getJsketcherEditor().getFrame().contentDocument;
    doc.querySelector('.x-Window .x-Field input')?.focus();
  });
  await page.keyboard.type('Label text');
  await wait(150);
  const state = await page.evaluate(() => {
    const doc = window.mcl_web.getJsketcherEditor().getFrame().contentDocument;
    const win = doc.querySelector('.x-Window');
    const field = win.querySelector('.x-Field');
    const input = field.querySelector('input');
    const header = doc.querySelector('#jsketcher-root > div > div:nth-child(2)');
    const brightness = (value) => {
      const match = value.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
      return match
        ? (Number(match[1]) + Number(match[2]) + Number(match[3])) / 3
        : null;
    };
    return {
      active: field.classList.contains('x-Field-active'),
      fieldBrightness: brightness(getComputedStyle(field).backgroundColor),
      inputBrightness: brightness(getComputedStyle(input).backgroundColor),
      windowBrightness: brightness(getComputedStyle(win).backgroundColor),
      top: win.getBoundingClientRect().top,
      headerBottom: header.getBoundingClientRect().bottom,
      value: input.value,
    };
  });
  assert(state.active, 'Add Label input focus did not mark the field active');
  assert(
    state.fieldBrightness > 180 && state.inputBrightness > 180 && state.windowBrightness > 180,
    `Add Label input became dark on focus: ${JSON.stringify(state)}`,
  );
  assert(state.top >= state.headerBottom - 1, 'Add Label window is under the toolbar');
  assert(state.value.includes('Label text'), 'Add Label input did not receive typing');
  await page.evaluate(() => {
    const doc = window.mcl_web.getJsketcherEditor().getFrame().contentDocument;
    doc.querySelector('.x-Window .x-Window-button')?.click();
  });
  await page.waitForFunction(
    () => !window.mcl_web.getJsketcherEditor().getFrame().contentDocument?.querySelector('.x-Window'),
    null,
    { timeout: 5000 },
  );
});

await step('editor chrome: drawing tools and command terminal stay stable', async () => {
  await seedEditor(
    sketchDocument([
      {
        id: '1',
        type: 'Circle',
        role: null,
        stage: 0,
        data: { c: { x: 0, y: 0 }, r: 30 },
      },
    ]),
  );
  const canvasPixels = () =>
    page.evaluate(() => {
      const doc = window.mcl_web.getJsketcherEditor().getFrame().contentDocument;
      const canvas = doc.querySelector('#viewer');
      const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
      let pixels = 0;
      for (let index = 3; index < data.length; index += 4) {
        if (data[index] > 0) pixels += 1;
      }
      return pixels;
    });
  const releaseTool = () =>
    page.evaluate(() => {
      const doc = window.mcl_web.getJsketcherEditor().getFrame().contentDocument;
      const canvas = doc.querySelector('#viewer');
      const key = Object.keys(canvas).find((name) =>
        name.startsWith('__reactInternalInstance'),
      );
      let fiber = key ? canvas[key] : null;
      let context = null;
      for (let index = 0; fiber && index < 20; index += 1, fiber = fiber.return) {
        if (fiber.tag === 0 && fiber.memoizedState?.memoizedState?.viewer) {
          context = fiber.memoizedState.memoizedState;
          break;
        }
      }
      context?.viewer.toolManager.releaseControl();
      context?.viewer.refresh();
    });
  const box = await page.evaluate(() => {
    const frame = window.mcl_web.getJsketcherEditor().getFrame();
    const frameRect = frame.getBoundingClientRect();
    const viewer = frame.contentDocument.querySelector('#viewer').getBoundingClientRect();
    return {
      x: frameRect.left + viewer.left,
      y: frameRect.top + viewer.top,
      width: viewer.width,
      height: viewer.height,
    };
  });
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;

  await page.evaluate(() => {
    const doc = window.mcl_web.getJsketcherEditor().getFrame().contentDocument;
    doc.querySelector('#top-toolbar button[data-mcl-action="Add an ellipse"]').click();
  });
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.up();
  await wait(180);
  assert((await canvasPixels()) > 1000, 'ellipse centre click blanked the sketch');
  await page.mouse.move(cx + 110, cy);
  await wait(150);
  await page.mouse.down();
  await page.mouse.up();
  await wait(220);
  assert((await canvasPixels()) > 1000, 'ellipse major-radius click blanked the sketch');
  await page.mouse.move(cx + 110, cy - 60);
  await wait(150);
  await page.mouse.down();
  await page.mouse.up();
  await wait(220);
  assert((await canvasPixels()) > 1000, 'ellipse minor-radius click blanked the sketch');
  await releaseTool();

  await page.evaluate(() => {
    const doc = window.mcl_web.getJsketcherEditor().getFrame().contentDocument;
    doc.querySelector('#top-toolbar button[data-mcl-action="Add an arc"]').click();
  });
  await page.mouse.move(cx - 80, cy + 60);
  await page.mouse.down();
  await page.mouse.up();
  await wait(180);
  assert((await canvasPixels()) > 1000, 'arc centre click blanked the sketch');
  await page.mouse.move(cx + 80, cy + 60);
  await page.mouse.down();
  await page.mouse.up();
  await wait(220);
  assert((await canvasPixels()) > 1000, 'arc start click blanked the sketch');
  await page.mouse.move(cx + 80, cy - 40);
  await page.mouse.down();
  await page.mouse.up();
  await wait(220);
  assert((await canvasPixels()) > 1000, 'arc end click blanked the sketch');
  await releaseTool();

  await page.evaluate(() => {
    const doc = window.mcl_web.getJsketcherEditor().getFrame().contentDocument;
    doc.querySelector('#status .dock-btn[data-mcl-status="Commands"]').click();
  });
  await page.waitForFunction(
    () => {
      const doc = window.mcl_web.getJsketcherEditor().getFrame().contentDocument;
      return [...doc.querySelectorAll('.x-Window')].some((windowElement) => {
        const title = windowElement.querySelector('.x-Window-title')?.textContent ?? '';
        return /COMMANDS|命令/.test(title) && getComputedStyle(windowElement).display !== 'none';
      });
    },
    null,
    { timeout: 5000 },
  );
  const terminal = await page.evaluate(() => {
    const doc = window.mcl_web.getJsketcherEditor().getFrame().contentDocument;
    const win = [...doc.querySelectorAll('.x-Window')].find((windowElement) =>
      /COMMANDS|命令/.test(
        windowElement.querySelector('.x-Window-title')?.textContent ?? '',
      ),
    );
    const style = getComputedStyle(win);
    const brightness = (value) => {
      const match = value.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
      return match
        ? (Number(match[1]) + Number(match[2]) + Number(match[3])) / 3
        : null;
    };
    return {
      backgroundBrightness: brightness(style.backgroundColor),
      selected: doc
        .querySelector('#status .dock-btn[data-mcl-status="Commands"]')
        ?.classList.contains('selected'),
    };
  });
  assert(terminal.backgroundBrightness > 180, 'command terminal is still dark');
  assert(terminal.selected, 'command status button did not show its active state');
  await page.evaluate(() => {
    const doc = window.mcl_web.getJsketcherEditor().getFrame().contentDocument;
    const win = [...doc.querySelectorAll('.x-Window')].find((windowElement) =>
      /COMMANDS|命令/.test(
        windowElement.querySelector('.x-Window-title')?.textContent ?? '',
      ),
    );
    win.querySelector('.x-Window-button')?.click();
  });
  await page.waitForFunction(
    () => {
      const doc = window.mcl_web.getJsketcherEditor().getFrame().contentDocument;
      return ![...doc.querySelectorAll('.x-Window')].some((windowElement) => {
        const title = windowElement.querySelector('.x-Window-title')?.textContent ?? '';
        return /COMMANDS|命令/.test(title) && getComputedStyle(windowElement).display !== 'none';
      });
    },
    null,
    { timeout: 5000 },
  );
});

await step('node: Finish stores the native sketch JSON and builds edges', async () => {
  await seedEditor(sketchDocument(segments(2)));
  await finishEditor('JSketcher node');
  await page.waitForFunction(
    () => window.mcl_web.getTreeModel().roots().some((node) => node.type === 'jsketch'),
    null,
    { timeout: 30000 },
  );
  const info = await nodeInfo();
  assert(info, 'jsketch node was not created');
  assert(info.name === 'JSketcher node', `unexpected name: ${info.name}`);
  assert(info.bodies === 1, `expected one body, got ${info.bodies}`);
  assert(info.edges === 2, `expected two edges, got ${info.edges}`);
  assert(info.script.version === 3, 'script is not SketchFormat_V3');
  assert(info.script.objects.length === 2, 'script did not keep both segments');
  assert(typeof info.script.constants === 'string', 'constants should be a string');
  assert(info.script.metadata?.mclPlane?.type === 'XY', 'plane was not preserved in metadata');
  const ui = await page.evaluate(() => ({
    selectedType: window.mcl_web.getSelectedNode()?.type,
    inspector: document.querySelector('#inspector')?.textContent,
    rowType: document.querySelector('.tree-row .tree-type-icon svg') !== null,
  }));
  assert(ui.selectedType === 'jsketch', 'new node is not selected');
  assert(ui.inspector?.includes('JSketcher'), 'inspector should identify the JSketcher node');
  assert(ui.rowType, 'tree row icon is missing');
});

await step('edit: double-click reopens, Finish updates, undo/redo restore bodies', async () => {
  const id = (await nodeInfo()).id;
  await page.dblclick(`.tree-row[data-node-id="${id}"]`);
  await page.waitForFunction(
    () => {
      const frame = window.mcl_web.getJsketcherEditor().getFrame();
      const finish = frame.contentDocument?.querySelector('#mcl-jsketch-finish');
      return Boolean(window.mcl_web.getJsketcherEditor().isOpen && finish && !finish.disabled);
    },
    null,
    { timeout: 20000 },
  );
  await seedEditor(sketchDocument(segments(3)));
  await finishEditor('JSketcher edited');
  await page.waitForFunction(
    () =>
      window.mcl_web
        .getTreeModel()
        .roots()
        .some((node) => node.type === 'jsketch' && node.name === 'JSketcher edited'),
    null,
    { timeout: 30000 },
  );
  let info = await nodeInfo();
  assert(info.id === id, 'editing created a new node');
  assert(info.edges === 3, `expected three edges after edit, got ${info.edges}`);
  assert(info.script.objects.length === 3, 'edited script was not stored');
  await page.evaluate(() => window.mcl_web.undo());
  info = await nodeInfo();
  assert(info.name === 'JSketcher node', `undo did not restore the name: ${info.name}`);
  assert(info.edges === 2, `undo did not restore two edges: ${info.edges}`);
  await page.evaluate(() => window.mcl_web.redo());
  info = await nodeInfo();
  assert(info.edges === 3, `redo did not restore three edges: ${info.edges}`);
});

await step('context menu: converts a jsketch node to a JsketcherScript PM operator', async () => {
  const id = (await nodeInfo()).id;
  await page.click(`.tree-row[data-node-id="${id}"]`, { button: 'right' });
  await page.waitForSelector('[data-context-item="jsketch-generate-pm"]', {
    timeout: 5000,
  });
  const before = await page.evaluate(() => ({
    roots: window.mcl_web.getTreeModel().roots().length,
    history: window.mcl_web.getHistoryState(),
  }));
  await page.click('[data-context-item="jsketch-generate-pm"]');
  await page.waitForFunction(
    () =>
      window.mcl_web
        .getTreeModel()
        .roots()
        .some((node) => node.type === 'pm' && node.name === 'JSketcher edited PM'),
    null,
    { timeout: 15000 },
  );
  const after = await page.evaluate(() => {
    const node = window.mcl_web
      .getTreeModel()
      .roots()
      .find((entry) => entry.type === 'pm' && entry.name === 'JSketcher edited PM');
    const pmDocument = JSON.parse(node.script);
    const root = pmDocument.features[0];
    const scriptValue = root.geometry.parameters.script;
    const sketch =
      typeof scriptValue === 'string' ? JSON.parse(scriptValue) : scriptValue;
    return {
      roots: window.mcl_web.getTreeModel().roots().length,
      pmName: node.name,
      bodies: node.bodyIds.length,
      documentName: pmDocument.name,
      creatorType: root.geometry.creator_type,
      creatorGroup: root.geometry.creator_group,
      coordinates: root.geometry.coordinates,
      rootProperties: root.geometry.properties,
      parameters: root.geometry.parameters,
      scriptIsObject: Boolean(
        scriptValue && typeof scriptValue === 'object' && !Array.isArray(scriptValue),
      ),
      sketchVersion: sketch.version,
      sketchObjects: sketch.objects.length,
      sketchPlane: sketch.metadata?.mclPlane,
      toast: [...document.querySelectorAll('.toast')]
        .map((toast) => toast.textContent)
        .join(' | '),
      history: window.mcl_web.getHistoryState(),
    };
  });
  assert(after.roots === before.roots + 1, 'PM conversion did not create one node');
  assert(after.pmName === 'JSketcher edited PM', `unexpected PM node name: ${after.pmName}`);
  assert(after.bodies === 0, 'the empty PM stub response should create no bodies');
  assert(after.documentName === 'JSketcher edited PM', 'PM document name is missing');
  assert(after.creatorType === 'JsketcherScript', `unexpected creator_type: ${after.creatorType}`);
  assert(after.creatorGroup === 'operator', `unexpected creator_group: ${after.creatorGroup}`);
  assert(Array.isArray(after.coordinates) && after.coordinates.length === 0, 'PM coordinates should be empty');
  assert(after.rootProperties?.name === 'JSketcher edited PM', 'PM root properties.name is missing');
  assert(after.parameters.return_points === false, 'return_points default is wrong');
  assert(after.parameters.return_edges === true, 'return_edges default is wrong');
  assert(after.parameters.return_wires === true, 'return_wires default is wrong');
  assert(
    after.parameters.return_closed_wires === false,
    'return_closed_wires default is wrong',
  );
  assert(after.parameters.return_faces === false, 'return_faces default is wrong');
  assert(after.parameters.tolerance === 0.000001, 'tolerance default is wrong');
  assert(after.scriptIsObject, 'JsketcherScript script should be a JSON object');
  assert(after.sketchVersion === 3, 'embedded script is not JSketcher SketchFormat_V3');
  assert(after.sketchObjects === 3, `embedded script kept ${after.sketchObjects} objects instead of 3`);
  assert(after.sketchPlane?.type === 'XY', 'embedded script lost the sketch plane');
  assert(
    after.toast.includes('PM 节点“JSketcher edited PM”'),
    `unexpected toast: ${after.toast}`,
  );
  assert(
    after.history.undoDepth >= before.history.undoDepth + 1,
    'PM conversion did not add one history entry',
  );
  await page.evaluate(() => window.mcl_web.undo());
  assert(
    await page.evaluate(
      () => !window.mcl_web.getTreeModel().roots().some((node) => node.type === 'pm'),
    ),
    'undo did not remove the generated PM node',
  );
  await page.evaluate(() => window.mcl_web.redo());
  assert(
    await page.evaluate(
      () =>
        window.mcl_web
          .getTreeModel()
          .roots()
          .some((node) => node.type === 'pm' && node.name === 'JSketcher edited PM'),
    ),
    'redo did not restore the generated PM node',
  );
});

await step('workspace: save/load round-trips a jsketch node', async () => {
  const id = (await nodeInfo()).id;
  await page.evaluate(() => {
    window.mcl_web.openSaveToWorkspace(
      window.mcl_web.getTreeModel().roots().filter((node) => node.type === 'jsketch'),
    );
  });
  await page.waitForFunction(() => window.mcl_web.getWorkspaceDialog().isOpen, null, {
    timeout: 5000,
  });
  await page.click('#workspace-dialog-confirm');
  await page.waitForFunction(() => !window.mcl_web.getWorkspaceDialog().isOpen, null, {
    timeout: 10000,
  });
  await wait(400);
  const saved = await page.evaluate(() => window.mcl_web.getWorkspacePanel?.());
  // The generic save dialog wrote through the workspace storage API; deleting
  // the node and loading it back verifies the document kind and body rebuild.
  await page.evaluate((nodeId) => window.mcl_web.deleteNode(nodeId), id);
  await page.waitForFunction(
    () => !window.mcl_web.getTreeModel().roots().some((node) => node.type === 'jsketch'),
    null,
    { timeout: 5000 },
  );
  await page.evaluate(() => window.mcl_web.openLoadFromWorkspace());
  await page.waitForFunction(() => window.mcl_web.getWorkspaceDialog().isOpen, null, {
    timeout: 5000,
  });
  await page.waitForSelector('[data-workspace-path$=".json"]', { timeout: 10000 });
  await page.click('[data-workspace-path$=".json"]');
  await page.click('#workspace-dialog-confirm');
  await page.waitForFunction(
    () => window.mcl_web.getTreeModel().roots().some((node) => node.type === 'jsketch'),
    null,
    { timeout: 20000 },
  );
  const loaded = await nodeInfo();
  assert(loaded, 'jsketch node was not restored from the workspace');
  assert(loaded.edges === 3, `loaded node has ${loaded.edges} edges instead of 3`);
  void saved;
});

await step('reload: the jsketch node and its bodies are restored', async () => {
  await wait(300);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await ready();
  const info = await nodeInfo();
  assert(info, 'jsketch node was not restored after reload');
  assert(info.script.version === 3, 'restored script is not SketchFormat_V3');
  assert(info.edges === 3, `restored node has ${info.edges} edges instead of 3`);
  assert(
    await page.evaluate(() => window.mcl_web.getSketchEngineSetting() === 'jsketcher'),
    'engine choice did not survive the reload',
  );
});

await step('geometry: arc, ellipse, elliptical arc and Bezier convert to edges', async () => {
  const geometry = sketchDocument([
    {
      id: 'arc1',
      type: 'Arc',
      role: null,
      stage: 0,
      data: { a: { x: 10, y: 0 }, b: { x: 0, y: 10 }, c: { x: 0, y: 0 } },
    },
    {
      id: 'ell1',
      type: 'Ellipse',
      role: null,
      stage: 0,
      data: { c: { x: 50, y: 50 }, rx: 20, ry: 10, rot: 0.3 },
    },
    {
      id: 'earc1',
      type: 'EllipticalArc',
      role: null,
      stage: 0,
      data: {
        c: { x: 100, y: 50 },
        rx: 20,
        ry: 10,
        rot: 0,
        a: { x: 120, y: 50 },
        b: { x: 100, y: 60 },
      },
    },
    {
      id: 'bez1',
      type: 'BezierCurve',
      role: null,
      stage: 0,
      data: {
        cp1: { x: 0, y: 100 },
        cp2: { x: 20, y: 130 },
        cp3: { x: 80, y: 130 },
        cp4: { x: 100, y: 100 },
      },
    },
  ]);
  const result = await page.evaluate(async (script) => {
    await window.mcl_web.commitScriptNode(
      null,
      'jsketch',
      'Curve probe',
      JSON.stringify(script),
      null,
    );
    const node = window.mcl_web
      .getTreeModel()
      .roots()
      .find((entry) => entry.name === 'Curve probe');
    const body = window.mcl_web
      .getBodies()
      .find((entry) => entry.info?.id === node?.bodyIds[0]);
    return { bodies: node?.bodyIds.length, edges: body?.edges?.length };
  }, geometry);
  assert(result.bodies === 1, `curve probe created ${result.bodies} bodies`);
  assert(result.edges === 4, `curve probe built ${result.edges} edges instead of 4`);
});

await step('jsketcher: visible model geometry is projected as a reference', async () => {
  await activateSettings();
  await page.selectOption('#sketch-engine', 'jsketcher');
  await page.click('[data-dock-tab="geometry"]');
  await page.waitForSelector('#btn-new-sketch', { state: 'visible', timeout: 5000 });
  await page.click('#btn-new-sketch');
  await page.waitForFunction(
    () => document.querySelector('#sketch-plane-modal')?.classList.contains('is-open'),
    null,
    { timeout: 10000 },
  );
  await page.click('#sketch-plane-confirm');
  await page.waitForFunction(
    () => {
      const frame = window.mcl_web.getJsketcherEditor().getFrame();
      const finish = frame.contentDocument?.querySelector('#mcl-jsketch-finish');
      return Boolean(window.mcl_web.getJsketcherEditor().isOpen && finish && !finish.disabled);
    },
    null,
    { timeout: 30000 },
  );
  const projection = await page.evaluate(() => {
    const data = window.mclJsKetcherBridge?.getProjection?.();
    return data
      ? {
          lines: data.lines.length,
          points: data.points.length,
          truncated: Boolean(data.truncated),
        }
      : null;
  });
  console.log('  reference projection:', projection);
  assert(projection, 'the JSketcher bridge exposes no projection');
  assert(projection.lines > 0, 'no projected model edges reached the sketch');
  assert(projection.points > 0, 'no projected model vertices reached the sketch');
  await page.evaluate(() => window.mcl_web.getJsketcherEditor().close());
  await page.waitForFunction(
    () => !window.mcl_web.getJsketcherEditor().isOpen,
    null,
    { timeout: 5000 },
  );
});

await step('planegcs: switching the engine back keeps the original editor', async () => {
  await activateSettings();
  await page.selectOption('#sketch-engine', 'planegcs');
  assert(
    await page.evaluate(() => window.mcl_web.getSketchEngineSetting() === 'planegcs'),
    'engine did not switch back',
  );
  await page.click('[data-dock-tab="geometry"]');
  await page.waitForSelector('#btn-new-sketch', { state: 'visible', timeout: 5000 });
  await page.click('#btn-new-sketch');
  await page.waitForFunction(
    () => document.querySelector('#sketch-plane-modal')?.classList.contains('is-open'),
    null,
    { timeout: 10000 },
  );
  await page.click('#sketch-plane-confirm');
  await page.waitForFunction(
    () => window.mcl_web.getSketchEditor().isOpen(),
    null,
    { timeout: 20000 },
  );
  const state = await page.evaluate(() => ({
    jsketch: window.mcl_web.getJsketcherEditor().isOpen,
    planegcs: window.mcl_web.getSketchEditor().isOpen(),
  }));
  assert(!state.jsketch, 'JSketcher editor opened for the Planegcs engine');
  assert(state.planegcs, 'Planegcs editor did not open');
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.mcl_web.getSketchEditor().close?.());
  await page.waitForFunction(
    () => !window.mcl_web.getSketchEditor().isOpen(),
    null,
    { timeout: 5000 },
  );
});

console.log('\n=== CONSOLE / PAGE ERRORS ===');
console.log(errors.length ? errors.join('\n') : 'none');
await page.screenshot({ path: 'screenshots/jsketcher-smoke.png' });
await browser.close();
await server.close();
if (bridge && !bridge.killed) bridge.kill();
await rm(WORKSPACE_DIR, { recursive: true, force: true });
if (errors.length > 0) process.exitCode = 1;