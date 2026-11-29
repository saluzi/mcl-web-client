import { chromium } from 'playwright-core';
import { createServer } from 'vite';

const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PORT = Number(process.env.MCL_SMLIB_TEST_PORT ?? 5204);

let server = null;
let url = process.env.MCL_URL;
if (!url) {
  server = await createServer({
    server: { host: '127.0.0.1', port: PORT, strictPort: true },
    logLevel: 'error',
  });
  await server.listen();
  url = `http://127.0.0.1:${PORT}/`;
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

// The app prefetches PM definitions at startup. This suite runs without the
// PM service, so answer that one request locally instead of failing on it.
await page.addInitScript(() => {
  const originalFetch = window.fetch.bind(window);
  window.fetch = (input, init) => {
    const requestUrl =
      typeof input === 'string'
        ? input
        : input instanceof Request
          ? input.url
          : String(input);
    if (requestUrl.includes('/api/v1/pm/skills')) {
      return Promise.resolve(
        new Response('[]', {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    }
    if (!requestUrl.includes('/api/v1/pm/definitions')) {
      return originalFetch(input, init);
    }
    return Promise.resolve(
      new Response(JSON.stringify({ all_creator_define: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
  };
});

const errors = [];
const requests = [];
page.on('console', (message) => {
  if (message.type() === 'error') errors.push(`[console] ${message.text()}`);
});
page.on('pageerror', (error) => errors.push(`[pageerror] ${error.message}`));
page.on('requestfailed', (request) => {
  if (request.url().includes('favicon')) return;
  errors.push(`[requestfailed] ${request.url()} :: ${request.failure()?.errorText}`);
});
page.on('request', (request) => requests.push(request.url()));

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

const smlibRequests = () => requests.filter((request) => /smlibwasm/i.test(request));

const waitForReady = async () => {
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

const createNode = async (name, source, expectedBodies) => {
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
      (count) =>
        !document.querySelector('#script-modal')?.classList.contains('is-open') &&
        window.mcl_web.getBodies().length === count,
      expectedBodies,
      { timeout: 120000 },
    );
  } catch (error) {
    const message = (await page.locator('#script-error').textContent()) ?? '';
    throw new Error(`${error.message}; editor error: ${message}`);
  }
  await page.waitForTimeout(300);
};

console.log(`Opening ${url}`);
await page.goto(url, { waitUntil: 'domcontentloaded' });

await step('the SMLib runtime is absent until a script uses it', async () => {
  await waitForReady();
  const initial = await page.evaluate(() => ({
    nodes: window.mcl_web.getTreeModel().roots().length,
    bodies: window.mcl_web.getBodies().length,
    hint: document.querySelector('#script-hint')?.textContent ?? '',
  }));
  if (initial.nodes !== 0 || initial.bodies !== 0) {
    throw new Error('the page did not start with an empty scene');
  }
  if (!initial.hint.includes('smlib')) {
    throw new Error('the geometry editor does not mention the SMLib runtime');
  }

  await createNode(
    'OcctOnly',
    "return [{ name: 'OcctBox', shape: mcl.box(20, 20, 20) }];\n",
    1,
  );
  if (smlibRequests().length !== 0) {
    throw new Error('an OCCT-only script loaded the SMLib kernel');
  }
});

await step('a geometry script can return OCCT and SMLib shapes together', async () => {
  const source = [
    "const occtBox = mcl.box(30, 20, 10);",
    "const plate = smlib.Box(80, 60, 10);",
    "const bore = smlib.Cylinder(8, 20);",
    "const smlibPart = plate.cut(bore);",
    "return [",
    "  { name: 'OcctBox', shape: occtBox },",
    "  { name: 'SmlibPlate', shape: smlibPart },",
    "];",
    '',
  ].join('\n');

  await createNode('DualKernel', source, 3);

  const state = await page.evaluate(() => {
    const node = window.mcl_web
      .getTreeModel()
      .roots()
      .find((candidate) => candidate.name === 'DualKernel');
    return {
      bodies: window.mcl_web.getBodies().map((body) => ({
        name: body.info.name,
        bbox: body.info.bbox,
        volume: body.info.volume,
        faces: body.info.faceCount,
        edges: body.info.edgeCount,
        vertices: body.info.vertexCount,
      })),
      nodeScript: node?.script ?? null,
      nodeBodyIds: node ? [...node.bodyIds] : [],
      primitiveNames: [...document.querySelectorAll('#primitive-list .primitive-row')].map(
        (row) => row.textContent,
      ),
    };
  });
  console.log('  bodies:', state.bodies);

  if (smlibRequests().length === 0) {
    throw new Error('the script did not load the SMLib kernel');
  }
  if (state.bodies.map((body) => body.name).join() !== 'OcctBox,OcctBox,SmlibPlate') {
    throw new Error(`unexpected body order: ${state.bodies.map((body) => body.name)}`);
  }
  const smlibBody = state.bodies.find((body) => body.name === 'SmlibPlate');
  if (!smlibBody) throw new Error('the SMLib primitive was not registered');
  if (smlibBody.faces < 7) {
    throw new Error(`the SMLib BREP lost its faces: ${smlibBody.faces}`);
  }
  if (smlibBody.edges < 12 || smlibBody.vertices < 8) {
    throw new Error('the SMLib BREP lost its topology');
  }
  const [bx, by, bz] = smlibBody.bbox;
  if (Math.abs(bx - 80) > 0.1 || Math.abs(by - 60) > 0.1 || Math.abs(bz - 10) > 0.1) {
    throw new Error(`the SMLib body has the wrong bounds: ${smlibBody.bbox}`);
  }
  const expectedVolume = 80 * 60 * 10 - Math.PI * 8 * 8 * 10;
  if (Math.abs(smlibBody.volume - expectedVolume) > expectedVolume * 0.01) {
    throw new Error(
      `the SMLib body volume is ${smlibBody.volume}; expected about ${expectedVolume}`,
    );
  }
  if (!state.nodeScript?.includes('smlib.Box')) {
    throw new Error('the SMLib script was not stored on the node');
  }
  if (state.nodeBodyIds.length !== 2) {
    throw new Error('the node does not own both returned bodies');
  }
  if (!state.primitiveNames.some((name) => name?.includes('SmlibPlate'))) {
    throw new Error('the primitive list does not show the SMLib body');
  }

  await page.click('#btn-undo');
  await page.waitForFunction(
    () =>
      window.mcl_web.getBodies().length === 1 &&
      window.mcl_web.getTreeModel().roots().length === 1,
    null,
    { timeout: 10000 },
  );
  await page.click('#btn-redo');
  await page.waitForFunction(
    () =>
      window.mcl_web.getBodies().length === 3 &&
      window.mcl_web.getTreeModel().roots().length === 2,
    null,
    { timeout: 10000 },
  );
});

await step('a saved SMLib node rebuilds its bodies after a reload', async () => {
  await page.reload({ waitUntil: 'domcontentloaded' });
  await waitForReady();
  await page.waitForFunction(
    () =>
      window.mcl_web.getBodies().length === 3 &&
      window.mcl_web.getTreeModel().roots().length === 2,
    null,
    { timeout: 120000 },
  );
  const restored = await page.evaluate(() => {
    const node = window.mcl_web
      .getTreeModel()
      .roots()
      .find((candidate) => candidate.name === 'DualKernel');
    return {
      bodies: window.mcl_web.getBodies().map((body) => body.info.name),
      bodyIds: node ? [...node.bodyIds] : [],
      script: node?.script ?? null,
      logs: window.mcl_web.getLogs().map((entry) => entry.message),
    };
  });
  if (restored.bodies.join() !== 'OcctBox,OcctBox,SmlibPlate') {
    throw new Error(`saved bodies were not rebuilt: ${restored.bodies}`);
  }
  if (restored.bodyIds.length !== 2) {
    throw new Error('the restored SMLib node lost its body ids');
  }
  if (!restored.script?.includes('smlib.Box')) {
    throw new Error('the restored node lost its SMLib script');
  }
  if (!restored.logs.some((message) => message.includes('Restored 2 saved node(s)'))) {
    throw new Error('the saved tree was not restored through localStorage');
  }
});

console.log('\n=== CONSOLE / PAGE ERRORS ===');
if (errors.length === 0) console.log('none');
else for (const error of errors) console.log(error);

await browser.close();
if (server) await server.close();
process.exit(errors.length ? 1 : 0);