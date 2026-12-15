/**
 * End-to-end smoke test for the CAD MCP endpoint (`/mcp`).
 *
 * Starts Vite (the MCP server is a Vite plugin), opens the app in headless
 * Edge, connects a real MCP client over Streamable HTTP, and verifies:
 *
 * - `tools/list` exposes `run_pm_script`, `pm_snapshot`,
 *   `load_ref_cad_file`, `run_occt_script` and `run_smlib_script` with their
 *   documented arguments;
 * - a successful call creates and selects a PM node in the browser;
 * - `pm_snapshot` renders inline PNGs without changing the tree and can write
 *   PNG files to a server-local directory;
 * - reference CAD content (BREP, STEP, IGES, STL; raw text and base64) creates
 *   reference nodes;
 * - OCCT and SMLib JS scripts create geometry nodes;
 * - a lite PM JSON is converted into a FeatureCollection;
 * - `highlight: true` hides other script nodes, while `highlight: false`
 *   leaves their visibility unchanged;
 * - a malformed PM JSON payload is reported as a tool error and creates
 *   nothing;
 * - a call without a connected app tab is reported as a tool error.
 *
 * The PM service is stubbed with a legal empty-primitives envelope, so this
 * suite does not need Python.
 */
import { chromium } from 'playwright-core';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createServer } from 'vite';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';

const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const OUT = 'screenshots';
const PORT = 5202;
const BASE = `http://127.0.0.1:${PORT}`;

let viteServer = null;
let browser = null;
let client = null;
let exitCode = 0;
const errors = [];

const assert = (condition, message) => {
  if (!condition) throw new Error(message);
};

try {
  viteServer = await createServer({
    server: { port: PORT, strictPort: true, host: '127.0.0.1' },
    logLevel: 'error',
  });
  await viteServer.listen();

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

  const pmCors = {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'POST, OPTIONS',
    'access-control-allow-headers': 'content-type',
  };
  let richPmResponse = null;
  let snapshotPmResponse = null;
  await page.route('**/api/v1/pm/evaluate**', async (route) => {
    if (route.request().method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: pmCors });
      return;
    }
    let variant = null;
    try {
      const request = JSON.parse(route.request().postData() ?? '{}');
      if (request?.name === 'MCP Rich') variant = richPmResponse;
      else if (request?.name === 'MCP Snapshot') variant = snapshotPmResponse;
    } catch {
      // Not a named test script.
    }
    await route.fulfill({
      status: 200,
      headers: { ...pmCors, 'content-type': 'application/json' },
      body: JSON.stringify(
        variant ?? {
          ok: true,
          format: 'brep',
          unit: 'mm',
          requestId: 'mcp-smoke',
          elapsedMs: 1,
          primitives: [],
        },
      ),
    });
  });

  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    // No PM service in this suite: the startup definitions prefetch is refused.
    if (/ERR_CONNECTION_REFUSED/.test(message.text())) return;
    errors.push(`[console] ${message.text()}`);
  });
  page.on('pageerror', (error) => errors.push(`[pageerror] ${error.message}`));
  page.on('requestfailed', (request) => {
    if (request.url().includes('favicon')) return;
    if (request.url().includes('/api/v1/pm/')) return;
    if (
      request.url().includes('/api/mcp/events') &&
      request.failure()?.errorText?.includes('ERR_ABORTED')
    ) {
      return;
    }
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

  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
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
  const cadFiles = await page.evaluate(async () => {
    const app = window.mcl_web;
    const node =
      app.getSelectedNode() ??
      app.getTreeModel().roots().find((candidate) => candidate.type !== 'folder');
    if (!node || !Array.isArray(node.bodyIds) || node.bodyIds.length === 0) {
      throw new Error('The sample node has no bodies to export');
    }
    const encode = (bytes) => {
      let binary = '';
      const chunk = 0x8000;
      for (let offset = 0; offset < bytes.length; offset += chunk) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk));
      }
      return btoa(binary);
    };
    const result = {};
    for (const format of ['brep', 'step', 'iges', 'stl']) {
      result[format] = encode(app.client.exportBodies(node.bodyIds, format));
    }
    return result;
  });
  for (const [format, value] of Object.entries(cadFiles)) {
    if (typeof value !== 'string' || value.length < 16) {
      throw new Error(`The ${format} fixture was not exported`);
    }
  }
  const richBrep = Buffer.from(cadFiles.brep, 'base64').toString('utf8');
  const snapshotPng =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';
  richPmResponse = {
    ok: true,
    format: 'brep',
    unit: 'mm',
    requestId: 'mcp-rich',
    elapsedMs: 12.5,
    primitives: [
      {
        name: 'MCP_Rich_Body',
        properties: { source: 'mcp-smoke' },
        format: 'brep',
        bytes: Buffer.byteLength(richBrep),
        brep: richBrep,
      },
      {
        domain_id: 'param_model_common_data',
        domain_type: 'param_model_common_snapshot',
        domain_obj: {
          param_model_common_snapshot: {
            front: snapshotPng,
            iso: snapshotPng,
          },
        },
      },
    ],
  };
  snapshotPmResponse = {
    ok: true,
    format: 'brep',
    unit: 'mm',
    requestId: 'mcp-snapshot',
    elapsedMs: 8,
    primitives: [
      {
        name: 'MCP_Snapshot_Body',
        properties: { source: 'mcp-smoke' },
        format: 'brep',
        bytes: Buffer.byteLength(richBrep),
        brep: richBrep,
        color: [0.2, 0.6, 0.9],
      },
    ],
  };
  await page.waitForFunction(() => window.mcl_web?.getMcpBridge()?.isConnected() === true, null, {
    timeout: 20000,
  });

  client = new Client({ name: 'mcp-smoke', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`));
  await client.connect(transport);

  await step('MCP lists the PM, reference and script tools', async () => {
    const listed = await client.listTools();
    const byName = new Map(listed.tools.map((tool) => [tool.name, tool]));
    assert(byName.size === 5, `expected 5 tools, got ${byName.size}`);
    const pm = byName.get('run_pm_script');
    assert(pm, 'run_pm_script is missing');
    assert(
      JSON.stringify(pm.inputSchema.required) === JSON.stringify(['script']),
      `run_pm_script required is ${JSON.stringify(pm.inputSchema.required)}`,
    );
    assert(pm.inputSchema.properties?.script?.type === 'string', 'PM script is not a string');
    assert(
      pm.inputSchema.properties?.highlight?.type === 'boolean',
      'highlight is not declared as a boolean',
    );
    assert(
      pm.inputSchema.properties?.highlight?.default === false,
      'highlight does not default to false',
    );
    assert(
      /visibility|hide|highlight/i.test(pm.inputSchema.properties?.highlight?.description ?? ''),
      'highlight description does not explain visibility',
    );

    const snapshot = byName.get('pm_snapshot');
    assert(snapshot, 'pm_snapshot is missing');
    assert(
      JSON.stringify(snapshot.inputSchema.required) === JSON.stringify(['script']),
      `pm_snapshot required is ${JSON.stringify(snapshot.inputSchema.required)}`,
    );
    assert(
      snapshot.inputSchema.properties?.script?.type === 'string' &&
        snapshot.inputSchema.properties?.save_dir?.type === 'string' &&
        snapshot.inputSchema.properties?.views?.type === 'array' &&
        snapshot.inputSchema.properties?.size?.type === 'integer' &&
        snapshot.inputSchema.properties?.layout?.type === 'string' &&
        snapshot.inputSchema.properties?.snapshots?.type === 'boolean' &&
        snapshot.inputSchema.properties?.drawing?.type === 'object' &&
        snapshot.inputSchema.properties?.model_files?.type === 'array',
      'pm_snapshot input properties are incomplete',
    );
    assert(
      JSON.stringify(snapshot.inputSchema.properties?.layout?.enum) ===
        JSON.stringify(['views', 'quad']),
      'pm_snapshot layout enum is wrong',
    );
    assert(
      !snapshot.inputSchema.properties?.highlight,
      'pm_snapshot must not expose highlight',
    );
    const snapshotViews = JSON.stringify(
      snapshot.inputSchema.properties?.views?.items?.enum ?? [],
    );
    for (const view of ['front', 'back', 'left', 'right', 'top', 'bottom', 'iso']) {
      assert(snapshotViews.includes(`\"${view}\"`), `pm_snapshot view ${view} is missing`);
    }
    assert(
      /inline/i.test(snapshot.description ?? '') &&
        /save_dir/i.test(snapshot.description ?? '') &&
        /base64/i.test(snapshot.description ?? '') &&
        /without creating a node/i.test(snapshot.description ?? ''),
      'pm_snapshot description does not explain the output modes or no-node behaviour',
    );
    assert(
      snapshot.outputSchema?.properties?.images?.type === 'array' &&
        snapshot.outputSchema?.properties?.drawings?.type === 'array' &&
        snapshot.outputSchema?.properties?.files?.type === 'array',
      'pm_snapshot output schema has no images/drawings/files arrays',
    );

    const reference = byName.get('load_ref_cad_file');
    assert(reference, 'load_ref_cad_file is missing');
    assert(
      JSON.stringify(reference.inputSchema.required) === JSON.stringify(['name', 'content']),
      `load_ref_cad_file required is ${JSON.stringify(reference.inputSchema.required)}`,
    );
    assert(
      reference.inputSchema.properties?.name?.type === 'string' &&
        reference.inputSchema.properties?.content?.type === 'string',
      'load_ref_cad_file name/content are not strings',
    );
    assert(
      /brep/i.test(reference.description ?? '') &&
        /step/i.test(reference.description ?? '') &&
        /iges/i.test(reference.description ?? '') &&
        /stl/i.test(reference.description ?? ''),
      'load_ref_cad_file description does not list the supported formats',
    );
    assert(
      /base64/i.test(reference.inputSchema.properties?.content?.description ?? '') ||
        /base64/i.test(reference.description ?? ''),
      'load_ref_cad_file does not explain base64 content',
    );

    for (const toolName of ['run_occt_script', 'run_smlib_script']) {
      const tool = byName.get(toolName);
      assert(tool, `${toolName} is missing`);
      assert(
        JSON.stringify(tool.inputSchema.required) === JSON.stringify(['name', 'script']),
        `${toolName} required is ${JSON.stringify(tool.inputSchema.required)}`,
      );
      assert(
        tool.inputSchema.properties?.name?.type === 'string' &&
          tool.inputSchema.properties?.script?.type === 'string',
        `${toolName} name/script are not strings`,
      );
      assert(
        !tool.inputSchema.properties?.path,
        `${toolName} exposes a path argument`,
      );
    }
    assert(
      /smlib/i.test(byName.get('run_smlib_script').description ?? ''),
      'run_smlib_script description does not mention smlib',
    );
    for (const tool of listed.tools) {
      if (tool.name === 'pm_snapshot') continue;
      assert(
        tool.outputSchema?.properties?.nodeId?.type === 'string',
        `${tool.name} output has no nodeId`,
      );
    }
    assert(
      pm.outputSchema?.properties?.pmResult,
      'run_pm_script output schema does not expose pmResult',
    );
    const description = pm.description ?? '';
    assert(/pmResult/.test(description), 'PM return description does not mention pmResult');
    assert(/brep/i.test(description), 'PM return description does not explain BREP');
    assert(/base64/i.test(description), 'PM return description does not explain base64');
    assert(
      /param_model_common_snapshot/.test(description),
      'PM return description does not explain snapshot domain data',
    );
    assert(
      /iso_front_right_top/.test(description) &&
        /iso_back_left_top/.test(description),
      'PM return description does not list snapshot views',
    );
  });

  let created = null;
  await step('run_pm_script creates a PM node in the browser', async () => {
    const source = JSON.stringify({ name: 'Agent Part', type: 'FeatureCollection', features: [] });
    const result = await client.callTool({
      name: 'run_pm_script',
      arguments: { script: source },
    });
    assert(!result.isError, `tool returned an error: ${JSON.stringify(result.content)}`);
    created = result.structuredContent;
    assert(created && typeof created === 'object', 'missing structuredContent');
    assert(created.name === 'Agent Part', `structured name ${created.name}`);
    assert(typeof created.nodeId === 'string' && created.nodeId.length > 0, 'missing nodeId');
    assert(created.bodyCount === 0, `expected 0 bodies, got ${created.bodyCount}`);
    assert(
      JSON.stringify(result.content).includes('Agent Part'),
      'text content does not mention the node',
    );

    const state = await page.evaluate(() => {
      const app = window.mcl_web;
      const selected = app.getSelectedNode();
      return {
        selected: selected
          ? { id: selected.id, name: selected.name, type: selected.type, script: selected.script }
          : null,
        pmNodes: app
          .getTreeModel()
          .roots()
          .filter((node) => node.type === 'pm')
          .map((node) => ({ id: node.id, name: node.name, script: node.script })),
        commandCount: app.getMcpBridge()?.getCommandCount() ?? 0,
      };
    });
    assert(state.selected?.type === 'pm', 'the created node is not selected');
    assert(state.selected?.name === 'Agent Part', `selected name ${state.selected?.name}`);
    assert(
      state.selected?.script?.includes('"features"'),
      'the stored script is not the supplied JSON',
    );
    assert(state.pmNodes.length === 1, `expected 1 PM node, got ${state.pmNodes.length}`);
    assert(state.pmNodes[0].id === created.nodeId, 'reported nodeId does not match the tree');
    assert(state.commandCount === 1, `command count ${state.commandCount}`);
  });

  await step('run_pm_script returns BREP text and snapshot domain objects', async () => {
    const source = JSON.stringify({
      name: 'MCP Rich',
      type: 'FeatureCollection',
      features: [],
    });
    const result = await client.callTool({
      name: 'run_pm_script',
      arguments: { script: source },
    });
    assert(!result.isError, `rich PM call failed: ${JSON.stringify(result.content)}`);
    const rich = result.structuredContent;
    assert(rich && typeof rich === 'object', 'missing rich structuredContent');
    assert(rich.bodyCount === 1, `rich body count is ${rich.bodyCount}`);
    assert(rich.pmResult?.requestId === 'mcp-rich', 'pmResult requestId is wrong');
    const primitives = rich.pmResult?.primitives;
    assert(Array.isArray(primitives) && primitives.length === 2, 'pmResult primitives are wrong');
    assert(
      primitives[0].brep === richBrep && primitives[0].format === 'brep',
      'BREP text was not returned verbatim',
    );
    assert(
      primitives[1].domain_id === 'param_model_common_data' &&
        primitives[1].domain_type === 'param_model_common_snapshot',
      'snapshot domain metadata is missing',
    );
    assert(
      primitives[1].domain_obj?.param_model_common_snapshot?.front === snapshotPng &&
        primitives[1].domain_obj?.param_model_common_snapshot?.iso === snapshotPng,
      'snapshot PNG base64 was not returned in domain_obj.param_model_common_snapshot',
    );
    assert(
      /primitives\.brep|BREP/i.test(JSON.stringify(result.content)) &&
        /snapshot/i.test(JSON.stringify(result.content)),
      'text result does not explain the returned BREP/snapshot payload',
    );
  });

  await step('pm_snapshot returns inline PNGs without changing the tree', async () => {
    const source = JSON.stringify({
      name: 'MCP Snapshot',
      type: 'FeatureCollection',
      features: [],
    });
    const readState = () =>
      page.evaluate(() => {
        const app = window.mcl_web;
        return {
          nodes: app.getTreeModel().size,
          bodies: app.getBodies().length,
          selected: app.getSelectedNode()?.id ?? null,
          commands: app.getMcpBridge()?.getCommandCount() ?? 0,
          undoDepth: app.getHistoryState().undoDepth,
          redoDepth: app.getHistoryState().redoDepth,
          camera: JSON.stringify(app.viewer.getCameraPose()),
        };
      });
    // Let any view-fit tween started by the previous PM node creation finish.
    await new Promise((resolve) => setTimeout(resolve, 800));
    const before = await readState();
    const result = await client.callTool({
      name: 'pm_snapshot',
      arguments: {
        script: source,
        views: ['front', 'iso'],
        size: 384,
        name: 'agent-shot',
      },
    });
    assert(!result.isError, `inline snapshot failed: ${JSON.stringify(result.content)}`);
    const snapshot = result.structuredContent;
    console.log('  inline snapshot:', {
      mode: snapshot.mode,
      name: snapshot.name,
      views: snapshot.images.map((image) => image.view),
      bytes: snapshot.images.map((image) => image.data.length),
    });
    assert(snapshot && typeof snapshot === 'object', 'missing snapshot structuredContent');
    assert(snapshot.mode === 'inline', `snapshot mode is ${snapshot.mode}`);
    assert(snapshot.name === 'agent-shot', `snapshot name is ${snapshot.name}`);
    assert(snapshot.size === 384, `snapshot size is ${snapshot.size}`);
    assert(snapshot.bodyCount === 1, `snapshot body count is ${snapshot.bodyCount}`);
    assert(snapshot.primitiveCount === 1, `snapshot primitive count is ${snapshot.primitiveCount}`);
    assert(Array.isArray(snapshot.images) && snapshot.images.length === 2, 'expected 2 views');
    assert(
      snapshot.images.map((image) => image.view).join() === 'front,iso',
      `snapshot views are ${snapshot.images.map((image) => image.view).join()}`,
    );
    for (const image of snapshot.images) {
      assert(image.mimeType === 'image/png', `mimeType is ${image.mimeType}`);
      assert(image.encoding === 'base64', `encoding is ${image.encoding}`);
      assert(image.width === 384 && image.height === 384, 'snapshot dimensions are wrong');
      assert(image.name === `agent-shot-${image.view}.png`, `image name is ${image.name}`);
      const bytes = Buffer.from(image.data, 'base64');
      assert(
        bytes.length > 1000 &&
          bytes[0] === 0x89 &&
          bytes[1] === 0x50 &&
          bytes[2] === 0x4e &&
          bytes[3] === 0x47,
        'inline snapshot is not a PNG',
      );
    }
    const after = await readState();
    assert(after.nodes === before.nodes, 'pm_snapshot changed the geometry tree');
    assert(after.bodies === before.bodies, 'pm_snapshot changed the scene bodies');
    assert(after.selected === before.selected, 'pm_snapshot changed the selection');
    assert(after.commands === before.commands + 1, 'pm_snapshot command was not counted');
    assert(
      after.undoDepth === before.undoDepth && after.redoDepth === before.redoDepth,
      'pm_snapshot changed the undo/redo history',
    );
    const beforeCamera = JSON.parse(before.camera);
    const afterCamera = JSON.parse(after.camera);
    const sameCameraPose =
      ['position', 'up', 'target'].every((key) =>
        beforeCamera[key].every(
          (value, index) => Math.abs(value - afterCamera[key][index]) < 1e-6,
        ),
      ) && Math.abs(beforeCamera.zoom - afterCamera.zoom) < 1e-9;
    assert(
      sameCameraPose,
      `pm_snapshot changed the camera: before=${before.camera} after=${after.camera}`,
    );
    assert(
      /without creating a node/i.test(JSON.stringify(result.content)),
      'text result does not explain that no node was created',
    );
  });

  await step('pm_snapshot quad layout returns one shared-scale 2x2 PNG', async () => {
    const source = JSON.stringify({
      name: 'MCP Snapshot',
      type: 'FeatureCollection',
      features: [],
    });
    const before = await page.evaluate(() => ({
      nodes: window.mcl_web.getTreeModel().size,
      bodies: window.mcl_web.getBodies().length,
      undoDepth: window.mcl_web.getHistoryState().undoDepth,
    }));
    const result = await client.callTool({
      name: 'pm_snapshot',
      arguments: {
        script: source,
        layout: 'quad',
        size: 256,
        name: 'quad-shot',
      },
    });
    assert(!result.isError, `quad snapshot failed: ${JSON.stringify(result.content)}`);
    const snapshot = result.structuredContent;
    console.log('  quad snapshot:', {
      layout: snapshot.layout,
      name: snapshot.images[0]?.name,
      dimensions: [snapshot.images[0]?.width, snapshot.images[0]?.height],
    });
    assert(snapshot.layout === 'quad', `quad layout is ${snapshot.layout}`);
    assert(snapshot.images.length === 1, `quad returned ${snapshot.images.length} images`);
    const image = snapshot.images[0];
    assert(image.view === 'quad', `quad image view is ${image.view}`);
    assert(image.name === 'quad-shot-quad.png', `quad image name is ${image.name}`);
    assert(image.width > 500 && image.height === image.width, 'quad image is not a 2x2 grid');
    assert(image.width > 2 * snapshot.size, 'quad image does not contain two tiles across');
    const bytes = Buffer.from(image.data, 'base64');
    assert(
      bytes.length > 1000 &&
        bytes[0] === 0x89 &&
        bytes[1] === 0x50 &&
        bytes[2] === 0x4e &&
        bytes[3] === 0x47,
      'quad snapshot is not a PNG',
    );
    await writeFile(`${OUT}/mcp-03-snapshot-quad.png`, bytes);
    const after = await page.evaluate(() => ({
      nodes: window.mcl_web.getTreeModel().size,
      bodies: window.mcl_web.getBodies().length,
      undoDepth: window.mcl_web.getHistoryState().undoDepth,
    }));
    assert(after.nodes === before.nodes, 'quad snapshot changed the tree');
    assert(after.bodies === before.bodies, 'quad snapshot changed the scene');
    assert(after.undoDepth === before.undoDepth, 'quad snapshot changed history');
  });

  await step('pm_snapshot returns engineering drawings and model files', async () => {
    const source = JSON.stringify({
      name: 'MCP Snapshot',
      type: 'FeatureCollection',
      features: [],
    });
    const readTreeState = () =>
      page.evaluate(() => ({
        nodes: window.mcl_web.getTreeModel().size,
        bodies: window.mcl_web.getBodies().length,
      }));
    const before = await readTreeState();
    const drawingResult = await client.callTool({
      name: 'pm_snapshot',
      arguments: {
        script: source,
        snapshots: false,
        drawing: {
          formats: ['svg', 'dxf'],
          views: ['front', 'top', 'left'],
          projection: 'third-angle',
          hidden: false,
        },
        name: 'drawing-shot',
      },
    });
    assert(!drawingResult.isError, `drawing output failed: ${JSON.stringify(drawingResult.content)}`);
    const drawing = drawingResult.structuredContent;
    console.log('  drawing output:', {
      images: drawing.images.length,
      drawings: drawing.drawings.map((item) => [item.format, item.name, item.data.length]),
    });
    assert(drawing.images.length === 0, 'snapshots:false still returned PNG images');
    assert(drawing.drawings.length === 2, `expected 2 drawings, got ${drawing.drawings.length}`);
    const svgFile = drawing.drawings.find((item) => item.format === 'svg');
    const dxfFile = drawing.drawings.find((item) => item.format === 'dxf');
    assert(svgFile && dxfFile, 'the drawing formats are missing');
    assert(svgFile.name === 'drawing-shot-drawing.svg', `SVG name is ${svgFile.name}`);
    assert(dxfFile.name === 'drawing-shot-drawing.dxf', `DXF name is ${dxfFile.name}`);
    assert(
      Buffer.from(svgFile.data, 'base64').toString('utf8').includes('<svg'),
      'the drawing SVG is invalid',
    );
    assert(
      Buffer.from(dxfFile.data, 'base64').toString('utf8').includes('SECTION'),
      'the drawing DXF is invalid',
    );

    const filesResult = await client.callTool({
      name: 'pm_snapshot',
      arguments: {
        script: source,
        snapshots: false,
        model_files: ['brep', 'step', 'iges', 'stl'],
        name: 'files-shot',
      },
    });
    assert(!filesResult.isError, `model files failed: ${JSON.stringify(filesResult.content)}`);
    const outputFiles = filesResult.structuredContent.files;
    console.log('  model files:', outputFiles.map((item) => [item.format, item.name, item.data.length]));
    assert(outputFiles.length === 4, `expected 4 model files, got ${outputFiles.length}`);
    for (const item of outputFiles) {
      assert(item.name === `files-shot.${item.format === 'iges' ? 'igs' : item.format}`, `file name is ${item.name}`);
      assert(item.mimeType, `file ${item.format} has no mimeType`);
      assert(item.data.length > 100, `file ${item.format} is empty`);
    }
    const brepBytes = Buffer.from(outputFiles.find((item) => item.format === 'brep').data, 'base64');
    const stepBytes = Buffer.from(outputFiles.find((item) => item.format === 'step').data, 'base64');
    const stlBytes = Buffer.from(outputFiles.find((item) => item.format === 'stl').data, 'base64');
    assert(brepBytes.toString('utf8').includes('CASCADE Topology'), 'the BREP file is invalid');
    assert(stepBytes.toString('utf8').includes('ISO-10303-21'), 'the STEP file is invalid');
    assert(stlBytes.toString('utf8').includes('facet normal'), 'the STL file is invalid');
    const after = await readTreeState();
    assert(after.nodes === before.nodes && after.bodies === before.bodies, 'drawings/model files changed the tree');
  });

  await step('pm_snapshot writes drawings and model files to save_dir', async () => {
    const saveDir = 'workspaces/mcp-snapshot-smoke';
    const absolute = resolve(saveDir);
    await rm(absolute, { recursive: true, force: true });
    const source = JSON.stringify({
      name: 'MCP Snapshot',
      type: 'FeatureCollection',
      features: [],
    });
    const result = await client.callTool({
      name: 'pm_snapshot',
      arguments: {
        script: source,
        snapshots: false,
        drawing: { formats: ['svg'], views: ['front', 'top'] },
        model_files: ['brep', 'step'],
        name: 'saved-output',
        save_dir: saveDir,
      },
    });
    assert(!result.isError, `file output failed: ${JSON.stringify(result.content)}`);
    const output = result.structuredContent;
    console.log('  file outputs:', {
      mode: output.mode,
      drawings: output.drawings.map((item) => item.path),
      files: output.files.map((item) => item.path),
    });
    assert(output.mode === 'file', `output mode is ${output.mode}`);
    assert(output.images.length === 0, 'snapshots:false still wrote PNGs');
    assert(output.drawings.length === 1, `expected 1 drawing file, got ${output.drawings.length}`);
    assert(output.files.length === 2, `expected 2 model files, got ${output.files.length}`);
    for (const item of [...output.drawings, ...output.files]) {
      assert(item.data === undefined, `${item.format} still returned base64 data`);
      assert(item.path.startsWith(absolute), `file path is ${item.path}`);
      const bytes = await readFile(item.path);
      assert(bytes.length === item.bytes && bytes.length > 0, `file size is wrong for ${item.name}`);
    }
    assert(
      (await readFile(output.drawings[0].path)).toString('utf8').includes('<svg'),
      'the saved drawing SVG is invalid',
    );
    assert(
      (await readFile(output.files.find((item) => item.format === 'step').path))
        .toString('utf8')
        .includes('ISO-10303-21'),
      'the saved STEP file is invalid',
    );
  });

  await step('pm_snapshot writes PNGs to a server-local directory', async () => {
    const saveDir = 'workspaces/mcp-snapshot-smoke';
    const absolute = resolve(saveDir);
    await rm(absolute, { recursive: true, force: true });
    const views = ['front', 'back', 'left', 'right', 'top', 'bottom', 'iso'];
    const source = JSON.stringify({
      name: 'MCP Snapshot',
      type: 'FeatureCollection',
      features: [],
    });
    const result = await client.callTool({
      name: 'pm_snapshot',
      arguments: {
        script: source,
        views,
        size: 256,
        name: 'saved-shot',
        save_dir: saveDir,
      },
    });
    assert(!result.isError, `file snapshot failed: ${JSON.stringify(result.content)}`);
    const snapshot = result.structuredContent;
    console.log('  file snapshot:', {
      mode: snapshot.mode,
      directory: snapshot.directory,
      files: snapshot.images.map((image) => image.name),
    });
    assert(snapshot.mode === 'file', `snapshot mode is ${snapshot.mode}`);
    assert(snapshot.directory === absolute, `snapshot directory is ${snapshot.directory}`);
    assert(snapshot.images.length === 7, `expected 7 files, got ${snapshot.images.length}`);
    const names = new Set();
    for (const image of snapshot.images) {
      assert(image.data === undefined, 'file mode still returned base64 data');
      assert(image.mimeType === 'image/png', `mimeType is ${image.mimeType}`);
      assert(image.width === 256 && image.height === 256, 'file snapshot dimensions are wrong');
      assert(image.path.startsWith(absolute), `file path is ${image.path}`);
      assert(image.name.endsWith('.png'), `file name is ${image.name}`);
      assert(!names.has(image.name), `duplicate file name ${image.name}`);
      names.add(image.name);
      const bytes = await readFile(image.path);
      assert(bytes.length === image.bytes && bytes.length > 0, 'file size metadata is wrong');
      assert(
        bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47,
        `saved file ${image.name} is not a PNG`,
      );
    }
    assert(
      snapshot.images.map((image) => image.view).join() === views.join(),
      'file snapshot views do not match the request',
    );
    await writeFile(
      `${OUT}/mcp-02-snapshot.png`,
      await readFile(snapshot.images.find((image) => image.view === 'iso').path),
    );

    const firstFront = snapshot.images.find((image) => image.view === 'front').name;
    const repeated = await client.callTool({
      name: 'pm_snapshot',
      arguments: {
        script: source,
        views: ['front'],
        size: 256,
        name: 'saved-shot',
        save_dir: saveDir,
      },
    });
    assert(!repeated.isError, `repeated file snapshot failed: ${JSON.stringify(repeated.content)}`);
    const repeatedName = repeated.structuredContent.images[0]?.name;
    assert(repeatedName && repeatedName !== firstFront, 'file snapshot overwrote an existing file');
    await readFile(repeated.structuredContent.images[0].path);
  });

  await step('a malformed PM JSON payload returns a tool error', async () => {
    const before = await page.evaluate(
      () =>
        window.mcl_web
          .getTreeModel()
          .roots()
          .filter((node) => node.type === 'pm').length,
    );
    const result = await client.callTool({
      name: 'run_pm_script',
      arguments: { script: '{"features":' },
    });
    assert(result.isError === true, 'malformed JSON was not reported as a tool error');
    const text = JSON.stringify(result.content);
    assert(/not valid JSON/i.test(text), `unexpected error text: ${text}`);
    const count = await page.evaluate(
      () =>
        window.mcl_web
          .getTreeModel()
          .roots()
          .filter((node) => node.type === 'pm').length,
    );
    assert(count === before, `a malformed payload created a node (count ${count})`);
  });

  await step('a lite PM JSON is converted into a FeatureCollection', async () => {
    const lite = {
      type: 'Box',
      features: [
        {
          type: 'Box',
          features: [],
          group: 'creator',
          coordinates: [],
          parameters: { x_size: 2, y_size: 3, z_size: 4 },
          assist_ids: ['a1', 'a2'],
        },
      ],
      group: 'creator',
      coordinates: [[1, 2, 3]],
      parameters: { x_size: 10, y_size: 20, z_size: 30 },
      assist_ids: ['root-assist'],
      model_global_param: { width: 10 },
      color: [10, 20, 30, 0],
      name: 'Lite Bracket',
    };
    const result = await client.callTool({
      name: 'run_pm_script',
      arguments: { script: JSON.stringify(lite) },
    });
    assert(!result.isError, `tool returned an error: ${JSON.stringify(result.content)}`);
    const createdLite = result.structuredContent;
    assert(createdLite.name === 'Lite Bracket', `structured name ${createdLite.name}`);
    const state = await page.evaluate((nodeId) => {
      const node = window.mcl_web.getTreeModel().get(nodeId);
      const document = node ? JSON.parse(node.script) : null;
      return {
        visible: node?.visible,
        document,
        allScriptNodes: (() => {
          const tree = window.mcl_web.getTreeModel();
          const list = [];
          const visit = (items) => {
            for (const item of items) {
              if (item.type === 'folder') visit(tree.children(item.id));
              else list.push({ id: item.id, visible: item.visible });
            }
          };
          visit(tree.roots());
          return list;
        })(),
      };
    }, createdLite.nodeId);
    const document = state.document;
    assert(document?.type === 'FeatureCollection', 'lite JSON was not converted');
    assert(document.name === 'Lite Bracket', `converted name ${document.name}`);
    assert(document.data_type === 'param_model_data', 'missing param_model_data');
    assert(JSON.stringify(document.color) === '[10,20,30,0]', 'colour not carried over');
    assert(document.global_color === true, 'an explicit lite colour did not set global_color');
    assert(
      JSON.stringify(document.model_global_param) === '{"width":10}',
      'model_global_param not carried over',
    );
    assert(document.features?.length === 1, 'converted document needs one root feature');
    const root = document.features[0];
    assert(root.geometry?.creator_type === 'Box', 'root creator_type is wrong');
    assert(root.geometry?.creator_group === 'creator', 'root group is wrong');
    assert(root.geometry?.is_operator === false, 'root is_operator is wrong');
    assert(
      JSON.stringify(root.geometry?.parameters) ===
        JSON.stringify({ x_size: 10, y_size: 20, z_size: 30 }),
      'root parameters were not carried over',
    );
    assert(
      JSON.stringify(root.geometry?.coordinates) === '[[1,2,3]]',
      'root coordinates were not carried over',
    );
    assert(
      JSON.stringify(root.geometry?.assist_shapes_id_list) === '["root-assist"]',
      'lite assist_ids were not mapped to assist_shapes_id_list',
    );
    assert(root.properties?.name === 'Lite Bracket', 'root feature name is missing');
    assert(root.features?.length === 1, 'nested lite features were not converted');
    assert(root.features[0].geometry?.creator_type === 'Box', 'nested creator_type is wrong');
    assert(
      JSON.stringify(root.features[0].geometry?.assist_shapes_id_list) === '["a1","a2"]',
      'nested lite assist_ids were not mapped',
    );
    assert(state.visible === true, 'the converted node is not visible');
    assert(
      state.allScriptNodes.every((node) => node.visible),
      'a highlight=false import changed other node visibility',
    );
  });

  await step('highlight true isolates the new node and highlight false leaves visibility alone', async () => {
    const highlighted = await client.callTool({
      name: 'run_pm_script',
      arguments: {
        script: JSON.stringify({
          type: 'FeatureCollection',
          name: 'Highlighted Part',
          features: [],
        }),
        highlight: true,
      },
    });
    assert(!highlighted.isError, `highlight call failed: ${JSON.stringify(highlighted.content)}`);
    const highlightedId = highlighted.structuredContent.nodeId;
    const isolated = await page.evaluate((nodeId) => {
      const tree = window.mcl_web.getTreeModel();
      const list = [];
      const visit = (items) => {
        for (const item of items) {
          if (item.type === 'folder') visit(tree.children(item.id));
          else list.push({ id: item.id, name: item.name, visible: item.visible });
        }
      };
      visit(tree.roots());
      return {
        target: list.find((node) => node.id === nodeId),
        others: list.filter((node) => node.id !== nodeId),
      };
    }, highlightedId);
    assert(isolated.target?.visible === true, 'the highlighted node is not visible');
    assert(
      isolated.others.every((node) => node.visible === false),
      `highlight left other nodes visible: ${JSON.stringify(isolated.others)}`,
    );

    const normal = await client.callTool({
      name: 'run_pm_script',
      arguments: {
        script: JSON.stringify({
          type: 'FeatureCollection',
          name: 'Assembly Part',
          features: [],
        }),
        highlight: false,
      },
    });
    assert(!normal.isError, `non-highlight call failed: ${JSON.stringify(normal.content)}`);
    const normalId = normal.structuredContent.nodeId;
    const after = await page.evaluate(({ normalId: newId, highlightedId: oldId }) => {
      const tree = window.mcl_web.getTreeModel();
      const list = [];
      const visit = (items) => {
        for (const item of items) {
          if (item.type === 'folder') visit(tree.children(item.id));
          else list.push({ id: item.id, name: item.name, visible: item.visible });
        }
      };
      visit(tree.roots());
      return {
        newNode: list.find((node) => node.id === newId),
        previous: list.find((node) => node.id === oldId),
        hidden: list.filter((node) => node.id !== newId && node.id !== oldId && !node.visible),
      };
    }, { normalId, highlightedId });
    assert(after.newNode?.visible === true, 'the new node is not visible');
    assert(
      after.previous?.visible === true,
      'highlight=false changed the previously highlighted node visibility',
    );
    assert(after.hidden.length > 0, 'the previous isolated state was not preserved');
  });

  await step('load_ref_cad_file creates reference nodes for all four formats', async () => {
    const cases = [
      ['brep', 'McpBrep.brep'],
      ['step', 'McpStep.step'],
      ['iges', 'McpIges.iges'],
      ['stl', 'McpStl.stl'],
    ];
    for (const [format, name] of cases) {
      const bytes = Buffer.from(cadFiles[format], 'base64');
      const result = await client.callTool({
        name: 'load_ref_cad_file',
        arguments: { name, content: bytes.toString('utf8') },
      });
      assert(!result.isError, `${format} reference failed: ${JSON.stringify(result.content)}`);
      const created = result.structuredContent;
      const expectedName = name.replace(/\.[^.]+$/, '');
      assert(created.name === expectedName, `${format} name is ${created.name}`);
      assert(created.format === format, `${format} was detected as ${created.format}`);
      assert(created.bodyCount > 0, `${format} created no bodies`);
      const node = await page.evaluate((nodeId) => {
        const item = window.mcl_web.getTreeModel().get(nodeId);
        return item
          ? {
              type: item.type,
              name: item.name,
              bodyCount: item.bodyIds.length,
              script: JSON.parse(item.script),
            }
          : null;
      }, created.nodeId);
      assert(node?.type === 'reference', `${format} created a ${node?.type} node`);
      assert(node?.name === expectedName, `${format} tree name is ${node?.name}`);
      assert(node?.bodyCount > 0, `${format} tree node has no bodies`);
      assert(node?.script?.type === 'reference-model', `${format} script type is wrong`);
      assert(node?.script?.format === format, `${format} script format is wrong`);
      assert(
        node?.script?.fileName === `${expectedName}.${format === 'iges' ? 'iges' : format}`,
        `${format} file name is ${node?.script?.fileName}`,
      );
      const stored = Buffer.from(node?.script?.data ?? '', 'base64');
      assert(stored.equals(bytes), `${format} bytes changed during transport`);
    }
  });

  await step('load_ref_cad_file accepts base64 content without an extension', async () => {
    const result = await client.callTool({
      name: 'load_ref_cad_file',
      arguments: { name: 'McpBase64', content: cadFiles.stl },
    });
    assert(!result.isError, `base64 reference failed: ${JSON.stringify(result.content)}`);
    assert(result.structuredContent.format === 'stl', `detected ${result.structuredContent.format}`);
    assert(result.structuredContent.bodyCount > 0, 'base64 reference created no bodies');
    const node = await page.evaluate(
      (nodeId) => {
        const item = window.mcl_web.getTreeModel().get(nodeId);
        return item ? { name: item.name, type: item.type } : null;
      },
      result.structuredContent.nodeId,
    );
    assert(node?.name === 'McpBase64', `base64 node name is ${node?.name}`);
    assert(node?.type === 'reference', `base64 node type is ${node?.type}`);

    // A real binary STL: 80-byte header, triangle count and one triangle.
    const binary = Buffer.alloc(84 + 50);
    binary.writeUInt32LE(1, 80);
    let offset = 84;
    for (const value of [0, 0, 1]) {
      binary.writeFloatLE(value, offset);
      offset += 4;
    }
    for (const vertex of [[0, 0, 0], [10, 0, 0], [0, 10, 0]]) {
      for (const value of vertex) {
        binary.writeFloatLE(value, offset);
        offset += 4;
      }
    }
    binary.writeUInt16LE(0, offset);
    const binaryResult = await client.callTool({
      name: 'load_ref_cad_file',
      arguments: { name: 'McpBinaryStl', content: binary.toString('base64') },
    });
    assert(
      !binaryResult.isError,
      `binary STL failed: ${JSON.stringify(binaryResult.content)}`,
    );
    assert(
      binaryResult.structuredContent.format === 'stl',
      `binary STL detected as ${binaryResult.structuredContent.format}`,
    );
    assert(binaryResult.structuredContent.bodyCount > 0, 'binary STL created no bodies');
  });

  await step('run_occt_script creates a geometry node', async () => {
    const script = "return [{ name: 'McpOcctBox', shape: mcl.box(10, 20, 30) }];";
    const result = await client.callTool({
      name: 'run_occt_script',
      arguments: { name: 'MCP OCCT', script },
    });
    assert(!result.isError, `OCCT script failed: ${JSON.stringify(result.content)}`);
    const created = result.structuredContent;
    assert(created.name === 'MCP OCCT', `OCCT name is ${created.name}`);
    assert(created.bodyCount === 1, `OCCT body count is ${created.bodyCount}`);
    const node = await page.evaluate((nodeId) => {
      const item = window.mcl_web.getTreeModel().get(nodeId);
      return item ? { type: item.type, name: item.name, script: item.script } : null;
    }, created.nodeId);
    assert(node?.type === 'geometry', `OCCT node type is ${node?.type}`);
    assert(node?.name === 'MCP OCCT', `OCCT tree name is ${node?.name}`);
    assert(node?.script === script, 'OCCT script was not stored verbatim');
  });

  await step('run_smlib_script creates a geometry node', async () => {
    const script = "return [{ name: 'McpSmlibBox', shape: smlib.Box(20, 30, 40) }];";
    const result = await client.callTool({
      name: 'run_smlib_script',
      arguments: { name: 'MCP SMLib', script },
    });
    assert(!result.isError, `SMLib script failed: ${JSON.stringify(result.content)}`);
    const created = result.structuredContent;
    assert(created.name === 'MCP SMLib', `SMLib name is ${created.name}`);
    assert(created.bodyCount === 1, `SMLib body count is ${created.bodyCount}`);
    const node = await page.evaluate((nodeId) => {
      const item = window.mcl_web.getTreeModel().get(nodeId);
      return item ? { type: item.type, script: item.script } : null;
    }, created.nodeId);
    assert(node?.type === 'geometry', `SMLib node type is ${node?.type}`);
    assert(node?.script === script, 'SMLib script was not stored verbatim');
  });

  await step('invalid reference content is rejected without creating a node', async () => {
    const before = await page.evaluate(
      () => window.mcl_web.getTreeModel().roots().length,
    );
    const result = await client.callTool({
      name: 'load_ref_cad_file',
      arguments: { name: 'BadReference', content: 'this is not a CAD file' },
    });
    assert(result.isError === true, 'invalid CAD content was not reported as an error');
    const after = await page.evaluate(() => ({
      roots: window.mcl_web.getTreeModel().roots().length,
      names: window.mcl_web.getTreeModel().roots().map((node) => node.name),
    }));
    assert(after.roots === before, 'an invalid CAD payload created a node');
    assert(!after.names.includes('BadReference'), 'an invalid CAD payload created BadReference');
  });

  await page.screenshot({ path: `${OUT}/mcp-01-run-pm-script.png` });

  await step('a call without an app tab reports a clear error', async () => {
    await page.close();
    await new Promise((resolve) => setTimeout(resolve, 500));
    const result = await client.callTool({
      name: 'run_pm_script',
      arguments: { script: '{"name":"Orphan","features":[]}' },
    });
    assert(result.isError === true, 'missing browser was not reported as a tool error');
    const text = JSON.stringify(result.content);
    assert(/No CAD application tab is connected/i.test(text), `unexpected error text: ${text}`);
  });
} catch (error) {
  console.log(`FATAL ${error.stack ?? error.message}`);
  exitCode = 1;
} finally {
  try {
    await rm(resolve('workspaces/mcp-snapshot-smoke'), { recursive: true, force: true });
  } catch {
    // Temporary snapshot files may already be gone.
  }
  try {
    await client?.close();
  } catch {
    // Closing a failed connection is best effort.
  }
  try {
    await browser?.close();
  } catch {
    // Browser may already be closed.
  }
  try {
    await viteServer?.close();
  } catch {
    // Vite may already be closed.
  }
}

if (errors.length > 0) {
  console.log('\n=== CONSOLE / PAGE ERRORS ===');
  for (const error of errors) console.log(error);
  exitCode = 1;
} else {
  console.log('\n=== CONSOLE / PAGE ERRORS ===\nnone');
}

process.exit(exitCode);