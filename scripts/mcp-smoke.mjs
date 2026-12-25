/**
 * End-to-end smoke test for the CAD MCP endpoint (`/mcp`).
 *
 * Starts Vite (the MCP server is a Vite plugin), opens the app in headless
 * Edge, connects a real MCP client over Streamable HTTP, and verifies:
 *
 * - `tools/list` exposes `run_pm_script`, `pm_snapshot`,
 *   `load_ref_cad_file`, `load_ref_model`, `run_occt_script`,
 *   `run_smlib_script` and `load_three_scene` with their documented arguments;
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
import { makeAnimatedGlb } from './fixtures/animated-glb.mjs';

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

  await step('MCP lists the PM, reference, script and Three.js scene tools', async () => {
    const listed = await client.listTools();
    const byName = new Map(listed.tools.map((tool) => [tool.name, tool]));
    assert(byName.size === 13, `expected 13 tools, got ${byName.size}`);
    for (const toolName of [
      'run_pm_script',
      'pm_snapshot',
      'load_ref_cad_file',
      'load_ref_model',
      'load_vtk_model',
      'run_occt_script',
      'run_smlib_script',
      'load_three_scene',
      'get_tree_structure',
      'create_tree_folder',
      'update_tree_node',
      'delete_tree_nodes',
      'move_tree_node',
    ]) {
      assert(byName.has(toolName), `${toolName} is missing`);
    }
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
        /without creating a node/i.test(snapshot.description ?? '') &&
        /left top-right/i.test(snapshot.description ?? '') &&
        /top bottom-left/i.test(snapshot.description ?? ''),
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

    const threeScene = byName.get('load_three_scene');
    assert(threeScene, 'load_three_scene is missing');
    assert(
      JSON.stringify(threeScene.inputSchema.required) === JSON.stringify(['script']),
      `load_three_scene required is ${JSON.stringify(threeScene.inputSchema.required)}`,
    );
    assert(
      threeScene.inputSchema.properties?.script?.type === 'string' &&
        threeScene.inputSchema.properties?.scale?.type === 'number' &&
        threeScene.inputSchema.properties?.up_axis?.type === 'string' &&
        threeScene.inputSchema.properties?.snapshots?.type === 'boolean' &&
        threeScene.inputSchema.properties?.layout?.type === 'string' &&
        threeScene.inputSchema.properties?.views?.type === 'array' &&
        threeScene.inputSchema.properties?.size?.type === 'integer' &&
        threeScene.inputSchema.properties?.name?.type === 'string' &&
        threeScene.inputSchema.properties?.save_dir?.type === 'string',
      'load_three_scene input properties are incomplete',
    );
    assert(
      JSON.stringify(threeScene.inputSchema.properties?.up_axis?.enum) ===
        JSON.stringify(['y', 'z']),
      'load_three_scene up_axis enum is wrong',
    );
    assert(
      JSON.stringify(threeScene.inputSchema.properties?.layout?.enum) ===
        JSON.stringify(['views', 'quad']),
      'load_three_scene layout enum is wrong',
    );
    assert(
      threeScene.inputSchema.properties?.scale?.default === 1 &&
        threeScene.inputSchema.properties?.up_axis?.default === 'y' &&
        threeScene.inputSchema.properties?.snapshots?.default === true &&
        threeScene.inputSchema.properties?.layout?.default === 'views' &&
        threeScene.inputSchema.properties?.size?.default === 1024,
      'load_three_scene defaults are wrong',
    );
    const threeViews = JSON.stringify(
      threeScene.inputSchema.properties?.views?.items?.enum ?? [],
    );
    for (const view of ['front', 'back', 'left', 'right', 'top', 'bottom', 'iso']) {
      assert(threeViews.includes(`\"${view}\"`), `load_three_scene view ${view} is missing`);
    }
    const threeDescription = threeScene.description ?? '';
    assert(
      /createScene\(\)/.test(threeDescription) &&
        /THREE\.Scene/.test(threeDescription) &&
        /BoxGeometry/.test(threeDescription) &&
        /SphereGeometry/.test(threeDescription) &&
        /CylinderGeometry/.test(threeDescription) &&
        /MeshBasicMaterial/.test(threeDescription) &&
        /MeshStandardMaterial/.test(threeDescription) &&
        /AmbientLight/.test(threeDescription) &&
        /DirectionalLight/.test(threeDescription) &&
        /Group/.test(threeDescription) &&
        /scene\.background/.test(threeDescription) &&
        /fog/i.test(threeDescription),
      'load_three_scene description does not explain the scene-generator contract',
    );
    assert(
      /GLTF|OBJ/i.test(threeDescription) &&
        /render loop|requestAnimationFrame/i.test(threeDescription) &&
        /external/i.test(threeDescription),
      'load_three_scene description does not list the generator restrictions',
    );
    assert(
      /Z-up/i.test(threeDescription) &&
        /reference/i.test(threeDescription) &&
        /clippingPlanes|clipping/i.test(threeDescription) &&
        /dispos/i.test(threeDescription) &&
        /pick/i.test(threeDescription),
      'load_three_scene description does not explain migration and adaptation',
    );
    assert(
      /ThreeScene reference node/i.test(threeDescription) &&
        /geometry tree/i.test(threeDescription) &&
        /snapshots/i.test(threeDescription) &&
        /image content blocks/i.test(threeDescription) &&
        /save_dir/i.test(threeDescription) &&
        /quad/i.test(threeDescription) &&
        /left top-right/i.test(threeDescription) &&
        /top bottom-left/i.test(threeDescription),
      'load_three_scene description does not explain the tree node or image feedback',
    );
    assert(
      threeScene.outputSchema?.properties?.loaded &&
        threeScene.outputSchema?.properties?.nodeId?.type === 'string' &&
        threeScene.outputSchema?.properties?.name?.type === 'string' &&
        threeScene.outputSchema?.properties?.objectCount?.type === 'number' &&
        threeScene.outputSchema?.properties?.meshCount?.type === 'number' &&
        threeScene.outputSchema?.properties?.lightCount?.type === 'number' &&
        threeScene.outputSchema?.properties?.layout?.type === 'string' &&
        threeScene.outputSchema?.properties?.size?.type === 'number' &&
        threeScene.outputSchema?.properties?.mode?.type === 'string' &&
        threeScene.outputSchema?.properties?.images?.type === 'array' &&
        threeScene.outputSchema?.properties?.warnings?.type === 'array',
      'load_three_scene output schema is incomplete',
    );

    const refModel = byName.get('load_ref_model');
    assert(refModel, 'load_ref_model is missing');
    assert(
      JSON.stringify(refModel.inputSchema.required) === JSON.stringify(['name', 'content']),
      `load_ref_model required is ${JSON.stringify(refModel.inputSchema.required)}`,
    );
    assert(
      refModel.inputSchema.properties?.name?.type === 'string' &&
        refModel.inputSchema.properties?.content?.type === 'string' &&
        refModel.inputSchema.properties?.format?.type === 'string' &&
        refModel.inputSchema.properties?.scale?.type === 'number' &&
        refModel.inputSchema.properties?.up_axis?.type === 'string' &&
        refModel.inputSchema.properties?.snapshots?.type === 'boolean' &&
        refModel.inputSchema.properties?.layout?.type === 'string' &&
        refModel.inputSchema.properties?.views?.type === 'array' &&
        refModel.inputSchema.properties?.size?.type === 'integer' &&
        refModel.inputSchema.properties?.animation?.type === 'object' &&
        refModel.inputSchema.properties?.animation?.properties?.clip?.type === 'string' &&
        refModel.inputSchema.properties?.animation?.properties?.clipIndex?.type === 'integer' &&
        refModel.inputSchema.properties?.animation?.properties?.autoplay?.type === 'boolean' &&
        refModel.inputSchema.properties?.animation?.properties?.loop?.type === 'boolean' &&
        refModel.inputSchema.properties?.animation?.properties?.speed?.type === 'number' &&
        refModel.inputSchema.properties?.save_dir?.type === 'string',
      'load_ref_model input properties are incomplete',
    );
    for (const format of ['gltf', 'glb', 'obj', 'ply', '3mf', 'fbx', '3dm', 'usd', 'usda', 'usdc', 'usdz', 'dae']) {
      assert(
        refModel.inputSchema.properties?.format?.enum?.includes(format),
        `load_ref_model format ${format} is missing`,
      );
    }
    assert(
      !refModel.inputSchema.properties?.path,
      'load_ref_model exposes a path argument',
    );
    const refModelDescription = refModel.description ?? '';
    assert(
      /gltf/i.test(refModelDescription) &&
        /glb/i.test(refModelDescription) &&
        /obj/i.test(refModelDescription) &&
        /ply/i.test(refModelDescription) &&
        /3mf/i.test(refModelDescription) &&
        /fbx/i.test(refModelDescription) &&
        /3dm/i.test(refModelDescription) &&
        /usdz/i.test(refModelDescription) &&
        /collada|dae/i.test(refModelDescription),
      'load_ref_model description does not list the supported formats',
    );
    assert(
      /static/i.test(refModelDescription) &&
        /base64/i.test(refModelDescription) &&
        /reference model node/i.test(refModelDescription) &&
        /display-only/i.test(refModelDescription) &&
        /OCCT body/i.test(refModelDescription) &&
        /snapshots/i.test(refModelDescription) &&
        /animation/i.test(refModelDescription) &&
        /autoplay/i.test(refModelDescription) &&
        /image content blocks/i.test(refModelDescription) &&
        /save_dir/i.test(refModelDescription) &&
        /quad/i.test(refModelDescription),
      'load_ref_model description does not explain loading, static models or snapshots',
    );
    assert(
      refModel.outputSchema?.properties?.loaded &&
        refModel.outputSchema?.properties?.nodeId?.type === 'string' &&
        refModel.outputSchema?.properties?.name?.type === 'string' &&
        refModel.outputSchema?.properties?.format?.type === 'string' &&
        refModel.outputSchema?.properties?.fileName?.type === 'string' &&
        refModel.outputSchema?.properties?.fileSize?.type === 'number' &&
        refModel.outputSchema?.properties?.animation?.type === 'object' &&
        refModel.outputSchema?.properties?.animation?.properties?.hasAnimations?.type === 'boolean' &&
        refModel.outputSchema?.properties?.animation?.properties?.clips?.type === 'array' &&
        refModel.outputSchema?.properties?.animation?.properties?.activeClipName?.type === 'string' &&
        refModel.outputSchema?.properties?.animation?.properties?.playing?.type === 'boolean' &&
        refModel.outputSchema?.properties?.animation?.properties?.speed?.type === 'number' &&
        refModel.outputSchema?.properties?.objectCount?.type === 'number' &&
        refModel.outputSchema?.properties?.meshCount?.type === 'number' &&
        refModel.outputSchema?.properties?.layout?.type === 'string' &&
        refModel.outputSchema?.properties?.size?.type === 'number' &&
        refModel.outputSchema?.properties?.mode?.type === 'string' &&
        refModel.outputSchema?.properties?.images?.type === 'array' &&
        refModel.outputSchema?.properties?.warnings?.type === 'array',
      'load_ref_model output schema is incomplete',
    );
    const vtkModel = byName.get('load_vtk_model');
    assert(vtkModel, 'load_vtk_model is missing');
    assert(
      JSON.stringify(vtkModel.inputSchema.required) === JSON.stringify(['name', 'content']),
      `load_vtk_model required is ${JSON.stringify(vtkModel.inputSchema.required)}`,
    );
    assert(
      vtkModel.inputSchema.properties?.name?.type === 'string' &&
        vtkModel.inputSchema.properties?.content?.type === 'string' &&
        Boolean(vtkModel.inputSchema.properties?.format) &&
        vtkModel.inputSchema.properties?.resources?.type === 'array' &&
        vtkModel.inputSchema.properties?.scale?.type === 'number' &&
        Boolean(vtkModel.inputSchema.properties?.up_axis) &&
        vtkModel.inputSchema.properties?.snapshots?.type === 'boolean' &&
        Boolean(vtkModel.inputSchema.properties?.layout) &&
        vtkModel.inputSchema.properties?.views?.type === 'array' &&
        vtkModel.inputSchema.properties?.size?.type === 'integer' &&
        vtkModel.inputSchema.properties?.save_dir?.type === 'string' &&
        Boolean(vtkModel.inputSchema.properties?.parent_id) &&
        vtkModel.inputSchema.properties?.node_id?.type === 'string',
      'load_vtk_model input properties are incomplete',
    );
    const vtkDescription = vtkModel.description ?? '';
    for (const format of ['vtp', 'vtu', 'vts', 'vti', 'vtr', 'vtm']) {
      assert(
        new RegExp(format, 'i').test(vtkDescription),
        `load_vtk_model description does not list ${format}`,
      );
    }
    assert(
      /three\.js/i.test(vtkDescription) &&
        /VTK XML/i.test(vtkDescription) &&
        /display-only/i.test(vtkDescription) &&
        /OCCT body/i.test(vtkDescription) &&
        /resources/i.test(vtkDescription) &&
        /snapshots/i.test(vtkDescription) &&
        /save_dir/i.test(vtkDescription) &&
        /quad/i.test(vtkDescription),
      'load_vtk_model description does not explain parsing, resources or snapshots',
    );
    assert(
      vtkModel.outputSchema?.properties?.loaded &&
        vtkModel.outputSchema?.properties?.nodeId?.type === 'string' &&
        vtkModel.outputSchema?.properties?.name?.type === 'string' &&
        Boolean(vtkModel.outputSchema?.properties?.format) &&
        vtkModel.outputSchema?.properties?.fileName?.type === 'string' &&
        vtkModel.outputSchema?.properties?.fileSize?.type === 'number' &&
        vtkModel.outputSchema?.properties?.meshCount?.type === 'number' &&
        vtkModel.outputSchema?.properties?.layout?.type === 'string' &&
        vtkModel.outputSchema?.properties?.mode?.type === 'string' &&
        vtkModel.outputSchema?.properties?.images?.type === 'array',
      'load_vtk_model output schema is incomplete',
    );
    const treeTools = {
      get_tree_structure: byName.get('get_tree_structure'),
      create_tree_folder: byName.get('create_tree_folder'),
      update_tree_node: byName.get('update_tree_node'),
      delete_tree_nodes: byName.get('delete_tree_nodes'),
      move_tree_node: byName.get('move_tree_node'),
    };
    for (const [toolName, tool] of Object.entries(treeTools)) {
      assert(tool, `${toolName} is missing`);
    }
    assert(
      JSON.stringify(treeTools.get_tree_structure.inputSchema?.properties ?? {}) === '{}',
      'get_tree_structure should take no arguments',
    );
    assert(
      JSON.stringify(treeTools.create_tree_folder.inputSchema?.required) ===
        JSON.stringify(['name']) &&
        Boolean(treeTools.create_tree_folder.inputSchema?.properties?.parent_id),
      'create_tree_folder input schema is wrong',
    );
    assert(
      JSON.stringify(treeTools.update_tree_node.inputSchema?.required) ===
        JSON.stringify(['node_id']) &&
        treeTools.update_tree_node.inputSchema?.properties?.name?.type === 'string' &&
        treeTools.update_tree_node.inputSchema?.properties?.color?.type === 'string' &&
        treeTools.update_tree_node.inputSchema?.properties?.opacity?.type === 'number' &&
        treeTools.update_tree_node.inputSchema?.properties?.visible?.type === 'boolean' &&
        treeTools.update_tree_node.inputSchema?.properties?.expanded?.type === 'boolean',
      'update_tree_node input schema is wrong',
    );
    assert(
      JSON.stringify(treeTools.delete_tree_nodes.inputSchema?.required) ===
        JSON.stringify(['node_ids']) &&
        treeTools.delete_tree_nodes.inputSchema?.properties?.node_ids?.type === 'array',
      'delete_tree_nodes input schema is wrong',
    );
    assert(
      JSON.stringify(treeTools.move_tree_node.inputSchema?.required) ===
        JSON.stringify(['node_id', 'parent_id']),
      'move_tree_node input schema is wrong',
    );
    assert(
      /structure/i.test(treeTools.get_tree_structure.description ?? '') &&
        /does NOT expose|no scripts|without.*script/i.test(treeTools.get_tree_structure.description ?? ''),
      'get_tree_structure description does not explain structure-only output',
    );
    assert(
      treeTools.get_tree_structure.outputSchema?.properties?.isEmpty?.type === 'boolean' &&
        /empty/i.test(treeTools.get_tree_structure.description ?? '') &&
        /not an error|not a failed/i.test(treeTools.get_tree_structure.description ?? ''),
      'get_tree_structure description/schema does not clarify an empty valid tree',
    );
    for (const toolName of [
      'run_pm_script',
      'load_ref_cad_file',
      'load_ref_model',
      'load_vtk_model',
      'run_occt_script',
      'run_smlib_script',
      'load_three_scene',
      'create_tree_folder',
    ]) {
      const tool = byName.get(toolName);
      const parentDescription =
        tool?.inputSchema?.properties?.parent_id?.description ?? '';
      assert(
        /isEmpty: true/i.test(parentDescription) &&
          /not an error/i.test(parentDescription),
        `${toolName} parent_id description does not clarify the empty-tree case`,
      );
    }
    for (const tool of listed.tools) {
      if (
        tool.name === 'pm_snapshot' ||
        tool.name === 'load_three_scene' ||
        tool.name === 'get_tree_structure' ||
        tool.name === 'delete_tree_nodes'
      ) {
        continue;
      }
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

await step('load_three_scene creates a ThreeScene reference node with image feedback', async () => {
    const script = `
      function createScene() {
        const scene = new THREE.Scene();
        scene.background = new THREE.Color(0x101820);
        scene.fog = new THREE.Fog(0x101820, 100, 1000);
        scene.environment = new THREE.Color(0x223344);
        const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 100);
        camera.position.set(0, 0, 50);
        scene.add(camera);
        scene.add(new THREE.AmbientLight(0xffffff, 0.5));
        const sun = new THREE.DirectionalLight(0xffffff, 1);
        sun.position.set(10, 20, 30);
        scene.add(sun);
        const group = new THREE.Group();
        group.name = 'fixture-group';
        const box = new THREE.Mesh(new THREE.BoxGeometry(20, 20, 20), new THREE.MeshStandardMaterial({ color: 0xff8800 }));
        box.name = 'fixture-box';
        box.layers.set(3);
        const sphere = new THREE.Mesh(new THREE.SphereGeometry(8, 16, 12), new THREE.MeshBasicMaterial({ color: 0x00ff00 }));
        sphere.name = 'fixture-sphere';
        sphere.position.set(30, 0, 0);
        group.add(box, sphere);
        scene.add(group);
        const cylinder = new THREE.Mesh(new THREE.CylinderGeometry(6, 6, 25, 20), new THREE.MeshStandardMaterial({ color: 0x2266ff }));
        cylinder.name = 'fixture-cylinder';
        cylinder.position.set(0, 35, 0);
        scene.add(cylinder);
        return scene;
      }
    `;
    const before = await page.evaluate(() => ({
      roots: window.mcl_web.getTreeModel().roots().length,
      bodies: window.mcl_web.getBodies().length,
      history: window.mcl_web.getHistoryState(),
    }));
    const result = await client.callTool({
      name: 'load_three_scene',
      arguments: { script },
    });
    assert(!result.isError, `load_three_scene failed: ${JSON.stringify(result.content)}`);
    const info = result.structuredContent;
    assert(info.loaded === true, 'load_three_scene did not report loaded');
    assert(typeof info.nodeId === 'string' && info.nodeId.length > 0, 'missing nodeId');
    assert(typeof info.name === 'string' && info.name.length > 0, 'missing node name');
    assert(info.objectCount === 6, `objectCount is ${info.objectCount}`);
    assert(info.meshCount === 3, `meshCount is ${info.meshCount}`);
    assert(info.lightCount === 2, `lightCount is ${info.lightCount}`);
    assert(info.ignoredCameraCount === 1, `ignoredCameraCount is ${info.ignoredCameraCount}`);
    assert(info.ignoredBackground === true, 'background should be reported as ignored');
    assert(info.ignoredFog === true, 'fog should be reported as ignored');
    assert(info.ignoredEnvironment === true, 'environment should be reported as ignored');
    assert('replacedExisting' in info === false, 'replacedExisting should be removed');
    assert(info.scale === 1 && info.upAxis === 'y', `unexpected scale/upAxis ${info.scale}/${info.upAxis}`);
    assert(Array.isArray(info.warnings) && info.warnings.length >= 4, 'expected migration warnings');
    assert(info.mode === 'inline', `expected inline snapshot mode, got ${info.mode}`);
    assert(info.layout === 'views' && info.size === 1024, `unexpected layout/size ${info.layout}/${info.size}`);
    assert(Array.isArray(info.images) && info.images.length === 1, `expected 1 image, got ${info.images?.length}`);
    const image = info.images[0];
    assert(image.view === 'iso' && image.mimeType === 'image/png', 'snapshot view/mimeType is wrong');
    assert(image.width === 1024 && image.height === 1024, 'snapshot dimensions are wrong');
    assert(image.encoding === 'base64' && typeof image.data === 'string', 'snapshot data missing');
    const pngBytes = Buffer.from(image.data, 'base64');
    assert(
      pngBytes.length > 8 &&
        pngBytes[0] === 0x89 &&
        pngBytes[1] === 0x50 &&
        pngBytes[2] === 0x4e &&
        pngBytes[3] === 0x47,
      'snapshot image is not a PNG',
    );
    const imageBlock = Array.isArray(result.content)
      ? result.content.find((part) => part.type === 'image')
      : null;
    assert(
      imageBlock && imageBlock.mimeType === 'image/png' && imageBlock.data === image.data,
      'MCP content did not include the PNG image block',
    );

    const view = await page.evaluate((nodeId) => {
      const app = window.mcl_web;
      const node = app.getTreeModel().get(nodeId);
      const group = app.viewer.getReferenceScene(nodeId)?.group;
      const appInfo = app.getThreeReferenceSceneInfo(nodeId);
      if (!group) return { present: false, node, appInfo };
      const meshes = [];
      let visibleLayerObjects = 0;
      group.traverse((object) => {
        if (object === group) return;
        if (object.layers.mask === 1) visibleLayerObjects += 1;
        if (object.isMesh) meshes.push(object.name);
      });
      const box = group.getObjectByName('fixture-box');
      return {
        present: true,
        appInfo,
        nodeType: node?.type,
        nodeName: node?.name,
        nodeScript: node?.script,
        nodeBodyIds: node?.bodyIds,
        nodeScale: node?.threeScale,
        nodeUpAxis: node?.threeUpAxis,
        rotationX: group.rotation.x,
        scale: group.scale.x,
        meshes,
        visibleLayerObjects,
        boxLayer: box?.layers.mask,
        sphereParent: group.getObjectByName('fixture-sphere')?.parent?.name,
        groupParentIsRef: group.getObjectByName('fixture-group')?.parent === group,
        hasBackground: Boolean(group.background),
        hasFog: Boolean(group.fog),
        nodeIdOnGroup: group.userData.mclReferenceSceneNodeId,
        roots: app.getTreeModel().roots().length,
        bodies: app.getBodies().length,
        history: app.getHistoryState(),
        selectedId: app.getSelectedNode()?.id,
      };
    }, info.nodeId);
    assert(view.present === true, 'reference group missing from Viewer scene');
    assert(view.nodeType === 'three-scene', `tree node type is ${view.nodeType}`);
    assert(view.nodeName === info.name, `tree node name is ${view.nodeName}`);
    assert(view.nodeScript === script, 'ThreeScene node did not store the script verbatim');
    assert(Array.isArray(view.nodeBodyIds) && view.nodeBodyIds.length === 0, 'ThreeScene node owns bodies');
    assert(view.nodeScale === 1 && view.nodeUpAxis === 'y', 'node scale/upAxis not stored');
    assert(view.selectedId === info.nodeId, 'new ThreeScene node was not selected');
    assert(view.roots === before.roots + 1, 'ThreeScene node was not added to the tree');
    assert(view.bodies === before.bodies, 'ThreeScene node created OCCT bodies');
    assert(view.history.undoDepth === before.history.undoDepth + 1, 'history entry missing');
    assert(view.nodeIdOnGroup === info.nodeId, 'reference group is not keyed by node id');
    assert(Math.abs(view.rotationX - Math.PI / 2) < 1e-6, `Y-up rotation is ${view.rotationX}`);
    assert(view.scale === 1, `group scale is ${view.scale}`);
    assert(view.meshes.length === 3, `reference mesh count is ${view.meshes.length}`);
    assert(view.visibleLayerObjects === 6, `layer-0 objects: ${view.visibleLayerObjects}`);
    assert(view.sphereParent === 'fixture-group', 'nested Group hierarchy was not preserved');
    assert(view.groupParentIsRef === true, 'nested group did not move into the reference root');
    assert(view.hasBackground === false && view.hasFog === false, 'background/fog migrated onto the group');
    assert(
      view.appInfo && view.appInfo.meshCount === 3 && view.appInfo.lightCount === 2,
      'getThreeReferenceSceneInfo(nodeId) did not return scene stats',
    );

    const second = await client.callTool({
      name: 'load_three_scene',
      arguments: {
        name: 'Animated Scene',
        scale: 1000,
        up_axis: 'z',
        layout: 'quad',
        size: 256,
        script: `
          function createScene() {
            const scene = new THREE.Scene();
            const spinner = new THREE.Mesh(
              new THREE.BoxGeometry(0.01, 0.01, 0.01),
              new THREE.MeshStandardMaterial({ color: 0xffffff })
            );
            spinner.name = 'spinner';
            scene.add(spinner);
            scene.userData.update = (delta) => {
              spinner.rotation.y += delta * 4;
            };
            return scene;
          }
        `,
      },
    });
    assert(!second.isError, `second ThreeScene failed: ${JSON.stringify(second.content)}`);
    const secondInfo = second.structuredContent;
    assert(secondInfo.nodeId !== info.nodeId, 'second load reused the first node');
    assert(secondInfo.name === 'Animated Scene', `second node name is ${secondInfo.name}`);
    assert(secondInfo.scale === 1000 && secondInfo.upAxis === 'z', 'second options not echoed');
    assert(secondInfo.layout === 'quad' && secondInfo.size === 256, 'quad options not echoed');
    assert(secondInfo.images.length === 1, 'quad layout should return one image');
    assert(secondInfo.images[0].view === 'quad', 'quad image view is wrong');
    assert(secondInfo.images[0].width > 512 && secondInfo.images[0].height > 512, 'quad image is too small');
    const secondView = await page.evaluate((ids) => {
      const app = window.mcl_web;
      const groups = [...app.viewer.getReferenceScenes().entries()].map(([id, scene]) => ({
        id,
        rotationX: scene.group.rotation.x,
        scale: scene.group.scale.x,
        hasSpinner: Boolean(scene.group.getObjectByName('spinner')),
      }));
      const node = app.getTreeModel().get(ids.second);
      return {
        groups,
        nodeType: node?.type,
        nodeName: node?.name,
        roots: app.getTreeModel().roots().length,
      };
    }, { first: info.nodeId, second: secondInfo.nodeId });
    assert(secondView.groups.length === 2, `expected 2 reference groups, got ${secondView.groups.length}`);
    assert(secondView.nodeType === 'three-scene', 'second node is not a ThreeScene node');
    assert(secondView.nodeName === 'Animated Scene', 'second node name mismatch');
    assert(secondView.roots === before.roots + 2, 'second load should add another node');
    assert(
      secondView.groups.some((entry) => entry.id === info.nodeId),
      'first ThreeScene group was replaced by the second load',
    );
    const secondGroup = secondView.groups.find((entry) => entry.id === secondInfo.nodeId);
    assert(Math.abs(secondGroup.rotationX) < 1e-6, 'up_axis z should not rotate the group');
    assert(secondGroup.scale === 1000, `second group scale is ${secondGroup.scale}`);
    assert(secondGroup.hasSpinner, 'second group is missing its mesh');
    await new Promise((resolve) => setTimeout(resolve, 350));
    const spinLater = await page.evaluate((nodeId) => {
      const group = window.mcl_web.viewer.getReferenceScene(nodeId)?.group;
      return group?.getObjectByName('spinner')?.rotation.y ?? 0;
    }, secondInfo.nodeId);
    assert(spinLater > 0.2, `scene.userData.update was not driven by the render loop (${spinLater})`);

    const mixerLoad = await client.callTool({
      name: 'load_three_scene',
      arguments: {
        name: 'Mixer Scene',
        scale: 1,
        up_axis: 'z',
        snapshots: false,
        script: `
          function createScene() {
            const scene = new THREE.Scene();
            const spinner = new THREE.Mesh(
              new THREE.BoxGeometry(10, 10, 10),
              new THREE.MeshStandardMaterial({ color: 0x33aa66 })
            );
            spinner.name = 'spinner';
            scene.add(spinner);
            const mixer = new THREE.AnimationMixer(scene);
            const track = new THREE.NumberKeyframeTrack(
              'spinner.rotation[y]',
              [0, 1],
              [0, Math.PI * 2]
            );
            const clip = new THREE.AnimationClip('spin', 1, [track]);
            mixer.clipAction(clip).play();
            scene.userData.animationMixer = mixer;
            return scene;
          }
        `,
      },
    });
    assert(!mixerLoad.isError, `mixer scene failed: ${JSON.stringify(mixerLoad.content)}`);
    assert(mixerLoad.structuredContent.images.length === 0, 'snapshots:false still returned images');
    await new Promise((resolve) => setTimeout(resolve, 350));
    const mixerSpin = await page.evaluate((nodeId) => {
      const group = window.mcl_web.viewer.getReferenceScene(nodeId)?.group;
      return group?.getObjectByName('spinner')?.rotation.y ?? -1;
    }, mixerLoad.structuredContent.nodeId);
    assert(mixerSpin > 0.2, `AnimationMixer was not driven from the reference group (${mixerSpin})`);

    const beforeInvalid = await page.evaluate(() => ({
      roots: window.mcl_web.getTreeModel().roots().length,
      scenes: window.mcl_web.viewer.getReferenceScenes().size,
    }));
    const rejected = await client.callTool({
      name: 'load_three_scene',
      arguments: { script: 'function createScene() { return { notAScene: true }; }' },
    });
    assert(rejected.isError === true, 'non-Scene createScene() return was not rejected');
    const rejectedMissing = await client.callTool({
      name: 'load_three_scene',
      arguments: { script: 'const scene = new THREE.Scene();' },
    });
    assert(rejectedMissing.isError === true, 'script without createScene() was not rejected');
    const rejectedDom = await client.callTool({
      name: 'load_three_scene',
      arguments: { script: 'function createScene() { window.alert("x"); return new THREE.Scene(); }' },
    });
    assert(rejectedDom.isError === true, 'DOM access inside createScene() was not rejected');
    const rejectedTimer = await client.callTool({
      name: 'load_three_scene',
      arguments: { script: 'function createScene() { setTimeout(() => {}, 1); return new THREE.Scene(); }' },
    });
    assert(rejectedTimer.isError === true, 'timer access inside createScene() was not rejected');
    const afterInvalid = await page.evaluate(() => ({
      roots: window.mcl_web.getTreeModel().roots().length,
      scenes: window.mcl_web.viewer.getReferenceScenes().size,
    }));
    assert(afterInvalid.roots === beforeInvalid.roots, 'a rejected script created a tree node');
    assert(afterInvalid.scenes === beforeInvalid.scenes, 'a rejected script changed the reference scenes');

    // Removing a node detaches and disposes its geometries and materials.
    await page.evaluate((nodeId) => {
      const scene = window.mcl_web.viewer.getReferenceScene(nodeId);
      window.__mcpRefDisposed = { geometries: 0, materials: 0 };
      scene.group.traverse((object) => {
        if (object.geometry) {
          object.geometry.addEventListener('dispose', () => {
            window.__mcpRefDisposed.geometries += 1;
          });
        }
        if (object.material) {
          const mats = Array.isArray(object.material) ? object.material : [object.material];
          for (const material of mats) {
            material.addEventListener('dispose', () => {
              window.__mcpRefDisposed.materials += 1;
            });
          }
        }
      });
    }, info.nodeId);
    const cleared = await page.evaluate((nodeId) => window.mcl_web.clearThreeReferenceScene(nodeId), info.nodeId);
    assert(cleared === true, 'clearThreeReferenceScene(nodeId) returned false');
    const afterClear = await page.evaluate((nodeId) => ({
      disposed: window.__mcpRefDisposed,
      hasNode: Boolean(window.mcl_web.getTreeModel().get(nodeId)),
      hasScene: Boolean(window.mcl_web.viewer.getReferenceScene(nodeId)),
      scenes: window.mcl_web.viewer.getReferenceScenes().size,
      roots: window.mcl_web.getTreeModel().roots().length,
    }), info.nodeId);
    assert(afterClear.hasNode === false, 'deleted ThreeScene node is still in the tree');
    assert(afterClear.hasScene === false, 'deleted ThreeScene scene is still attached');
    assert(afterClear.scenes === 2, `expected 2 remaining scenes, got ${afterClear.scenes}`);
    assert(afterClear.roots === before.roots + 2, 'root count after delete is wrong');
    assert(
      afterClear.disposed.geometries >= 3 && afterClear.disposed.materials >= 3,
      `deleted scene resources were not disposed: ${JSON.stringify(afterClear.disposed)}`,
    );
    const clearedAgain = await page.evaluate((nodeId) => window.mcl_web.clearThreeReferenceScene(nodeId), info.nodeId);
    assert(clearedAgain === false, 'deleting an absent ThreeScene node should return false');

    // Undo restores the node and rebuilds its reference group.
    const restored = await page.evaluate((nodeId) => {
      window.mcl_web.undo();
      return {
        nodeType: window.mcl_web.getTreeModel().get(nodeId)?.type,
        hasScene: Boolean(window.mcl_web.viewer.getReferenceScene(nodeId)),
        scenes: window.mcl_web.viewer.getReferenceScenes().size,
      };
    }, info.nodeId);
    assert(restored.nodeType === 'three-scene', 'undo did not restore the ThreeScene node');
    assert(restored.hasScene === true, 'undo did not rebuild the ThreeScene reference group');
    assert(restored.scenes === 3, `undo should leave 3 reference scenes, got ${restored.scenes}`);
  });

  await step('File menu uploads a ThreeScene reference node from a .js file', async () => {
    const menuItem = await page.locator('[data-menu-item="upload-three-scene"]').count();
    assert(menuItem === 1, 'File menu is missing the upload-three-scene item');
    const uploadScript = `
      function createScene() {
        const scene = new THREE.Scene();
        const cube = new THREE.Mesh(
          new THREE.BoxGeometry(12, 12, 12),
          new THREE.MeshStandardMaterial({ color: 0x44aa88 })
        );
        cube.name = 'uploaded-cube';
        scene.add(cube);
        return scene;
      }
    `;
    await page.setInputFiles('#upload-three-scene', {
      name: 'UploadedScene.js',
      mimeType: 'text/javascript',
      buffer: Buffer.from(uploadScript, 'utf8'),
    });
    await page.waitForFunction(
      () => window.mcl_web.getTreeModel().roots().some((node) => node.name === 'UploadedScene'),
      null,
      { timeout: 15000 },
    );
    const uploaded = await page.evaluate(() => {
      const node = window.mcl_web
        .getTreeModel()
        .roots()
        .find((candidate) => candidate.name === 'UploadedScene');
      const scene = node ? window.mcl_web.viewer.getReferenceScene(node.id) : null;
      return {
        id: node?.id ?? null,
        type: node?.type,
        script: node?.script,
        bodyIds: node?.bodyIds,
        hasCube: Boolean(scene?.group.getObjectByName('uploaded-cube')),
        meshCount: scene?.stats.meshCount ?? 0,
      };
    });
    assert(uploaded.type === 'three-scene', `uploaded node type is ${uploaded.type}`);
    assert(uploaded.script === uploadScript, 'uploaded ThreeScene script was not stored verbatim');
    assert(Array.isArray(uploaded.bodyIds) && uploaded.bodyIds.length === 0, 'uploaded node owns bodies');
    assert(uploaded.hasCube && uploaded.meshCount === 1, 'uploaded ThreeScene group was not rendered');

    // Visibility toggle and folder cascade coordinate with the Viewer group.
    const visibility = await page.evaluate((nodeId) => {
      const app = window.mcl_web;
      const selector = `[data-node-id="${nodeId}"] [data-action="visible"]`;
      const s = app.viewer.getReferenceScene(nodeId);
      const before = s.group.visible;
      document.querySelector(selector).click();
      const hidden = s.group.visible;
      // The tree re-renders after the toggle, so query the fresh button.
      document.querySelector(selector).click();
      const shown = s.group.visible;
      return { before, hidden, shown };
    }, uploaded.id);
    assert(visibility.before === true && visibility.hidden === false, 'visibility toggle did not hide the group');
    assert(visibility.shown === true, 'visibility toggle did not show the group again');

    // Tree persistence and workspace documents round-trip the node metadata.
    const persisted = await page.evaluate(async (nodeId) => {
      const app = window.mcl_web;
      const tree = app.getTreeModel();
      const node = tree.get(nodeId);
      const storage = await import('/src/app/tree-storage.ts');
      const state = storage.createStoredTreeState(tree.snapshot(), {
        folderCounter: 0,
        selectedNodeIds: [],
      });
      const parsedState = storage.parseStoredTreeState(JSON.stringify(state));
      const restored = storage
        .storedTreeToSnapshot(parsedState)
        .nodes.find((candidate) => candidate.id === nodeId);
      const workspace = await import('/src/app/workspace-tree.ts');
      const document = workspace.toWorkspaceNodeDocument(node);
      const parsedDocument = workspace.parseWorkspaceNodeDocument(
        JSON.stringify(document),
        'fallback',
      );
      return {
        storedType: restored?.type,
        storedScale: restored?.threeScale,
        storedUpAxis: restored?.threeUpAxis,
        storedScript: restored?.script === node.script,
        workspaceKind: document?.kind,
        workspaceScale: document?.threeScale,
        workspaceUpAxis: document?.threeUpAxis,
        parsedKind: parsedDocument.kind,
        parsedScript: parsedDocument.script === node.script,
      };
    }, uploaded.id);
    assert(persisted.storedType === 'three-scene', 'tree storage lost the ThreeScene type');
    assert(persisted.storedScale === 1 && persisted.storedUpAxis === 'y', 'tree storage lost scale/upAxis');
    assert(persisted.storedScript === true, 'tree storage lost the ThreeScene script');
    assert(persisted.workspaceKind === 'three-scene' && persisted.parsedKind === 'three-scene', 'workspace kind is wrong');
    assert(persisted.workspaceScale === 1 && persisted.workspaceUpAxis === 'y', 'workspace lost scale/upAxis');
    assert(persisted.parsedScript === true, 'workspace lost the ThreeScene script');
  });

  await step('load_ref_model creates a three-model reference node with snapshots', async () => {
    const obj = 'o tri\nv 0 0 0\nv 10 0 0\nv 0 10 0\nf 1 2 3\n';
    const before = await page.evaluate(() => ({
      roots: window.mcl_web.getTreeModel().roots().length,
      bodies: window.mcl_web.getBodies().length,
    }));
    const result = await client.callTool({
      name: 'load_ref_model',
      arguments: { name: 'McpObj.obj', content: obj, views: ['iso'], size: 256 },
    });
    assert(!result.isError, `load_ref_model failed: ${JSON.stringify(result.content)}`);
    const info = result.structuredContent;
    assert(info.loaded === true, 'load_ref_model did not report loaded');
    assert(info.name === 'McpObj' && info.format === 'obj', `unexpected name/format ${info.name}/${info.format}`);
    assert(info.fileName === 'McpObj.obj' && info.fileSize === obj.length, 'file metadata is wrong');
    assert(info.meshCount === 1 && info.objectCount >= 1, 'reference model mesh stats are wrong');
    assert(
      info.animation?.hasAnimations === false && info.animation?.clips?.length === 0,
      'static reference model must report no animation clips',
    );
    assert(info.upAxis === 'y' && info.scale === 1, 'reference model scale/upAxis is wrong');
    assert(info.layout === 'views' && info.size === 256 && info.images.length === 1, 'reference model snapshot options are wrong');
    const image = info.images[0];
    assert(image.view === 'iso' && image.mimeType === 'image/png' && image.width === 256, 'reference model snapshot metadata is wrong');
    const png = Buffer.from(image.data, 'base64');
    assert(png.length > 8 && png[0] === 0x89 && png[1] === 0x50 && png[2] === 0x4e && png[3] === 0x47, 'reference model snapshot is not a PNG');
    assert(
      Array.isArray(result.content) &&
        result.content.some((part) => part.type === 'image' && part.data === image.data && part.mimeType === 'image/png'),
      'load_ref_model content is missing the PNG image block',
    );
    const view = await page.evaluate((nodeId) => {
      const app = window.mcl_web;
      const node = app.getTreeModel().get(nodeId);
      const scene = app.viewer.getReferenceScene(nodeId);
      return {
        type: node?.type,
        bodyIds: node?.bodyIds,
        selected: app.getSelectedNode()?.id,
        meshCount: scene?.stats.meshCount,
        source: scene?.group.userData.mclModelSource === node?.script,
        rotationX: scene?.group.rotation.x,
        referenceSelection: app.getReferenceSelection(),
        highlighted: app.viewer.scene.children.some(
          (object) =>
            object.userData?.mclReferenceHighlight === 'selection' &&
            object.userData?.mclReferenceNodeId === nodeId &&
            object.visible,
        ),
        roots: app.getTreeModel().roots().length,
        bodies: app.getBodies().length,
        logs: app.getLogs().filter((entry) => entry.source === 'mcp').map((entry) => entry.message),
      };
    }, info.nodeId);
    assert(view.type === 'three-model', `load_ref_model node type is ${view.type}`);
    assert(Array.isArray(view.bodyIds) && view.bodyIds.length === 0, 'three-model node owns OCCT bodies');
    assert(view.selected === info.nodeId, 'new three-model node was not selected');
    assert(view.meshCount === 1 && view.source === true, 'reference model group was not attached');
    assert(Math.abs(view.rotationX - Math.PI / 2) < 1e-6, 'reference model was not rotated from Y-up');
    assert(
      view.referenceSelection.includes(info.nodeId) && view.highlighted === true,
      'reference model node was not highlighted as selected',
    );
    assert(view.roots === before.roots + 1 && view.bodies === before.bodies, 'load_ref_model changed the wrong tree/body counts');
    assert(
      view.logs.some((message) => /Created reference model node "McpObj"/.test(message)),
      'load_ref_model did not log through the mcp source',
    );

    const quad = await client.callTool({
      name: 'load_ref_model',
      arguments: { name: 'McpQuad', format: 'obj', content: obj, layout: 'quad', size: 256, snapshots: true },
    });
    assert(!quad.isError, `load_ref_model quad failed: ${JSON.stringify(quad.content)}`);
    const quadInfo = quad.structuredContent;
    assert(quadInfo.name === 'McpQuad' && quadInfo.fileName === 'McpQuad.obj', 'explicit format/file name is wrong');
    assert(quadInfo.layout === 'quad' && quadInfo.images.length === 1 && quadInfo.images[0].view === 'quad', 'quad layout is wrong');
    assert(quadInfo.images[0].width > 512 && quadInfo.images[0].height === quadInfo.images[0].width, 'quad image is too small');

    const noSnapshots = await client.callTool({
      name: 'load_ref_model',
      arguments: { name: 'McpNoSnap.obj', content: obj, snapshots: false },
    });
    assert(!noSnapshots.isError, `load_ref_model snapshots:false failed: ${JSON.stringify(noSnapshots.content)}`);
    assert(noSnapshots.structuredContent.images.length === 0, 'snapshots:false still returned images');

    const rootsBeforeBad = await page.evaluate(() => window.mcl_web.getTreeModel().roots().length);
    const invalid = await client.callTool({
      name: 'load_ref_model',
      arguments: { name: 'McpBad.obj', content: 'not a valid base64 payload !!!' },
    });
    assert(invalid.isError === true, 'invalid reference model content was not rejected');
    const rootsAfterBad = await page.evaluate(() => window.mcl_web.getTreeModel().roots().length);
    assert(rootsAfterBad === rootsBeforeBad, 'invalid reference model content created a node');

    const glb = makeAnimatedGlb();
    const glbResult = await client.callTool({
      name: 'load_ref_model',
      arguments: {
        name: 'McpAnim.glb',
        content: glb.toString('base64'),
        views: ['iso'],
        size: 256,
        animation: { clip: 'Grow', clipIndex: 1, autoplay: false, loop: false, speed: 2 },
      },
    });
    assert(!glbResult.isError, `load_ref_model GLB failed: ${JSON.stringify(glbResult.content)}`);
    const glbInfo = glbResult.structuredContent;
    assert(glbInfo.format === 'glb' && glbInfo.animation?.hasAnimations === true, 'GLB animation was not detected');
    assert(
      glbInfo.animation.clips.length === 2 &&
        glbInfo.animation.clips[0].name === 'Move' &&
        glbInfo.animation.clips[1].name === 'Grow',
      `unexpected GLB clips ${JSON.stringify(glbInfo.animation.clips)}`,
    );
    assert(
      glbInfo.animation.activeClipIndex === 1 &&
        glbInfo.animation.activeClipName === 'Grow' &&
        glbInfo.animation.playing === false &&
        glbInfo.animation.loop === false &&
        glbInfo.animation.speed === 2,
      `unexpected GLB animation state ${JSON.stringify(glbInfo.animation)}`,
    );
    assert(glbInfo.images.length === 1 && glbInfo.images[0].mimeType === 'image/png', 'animated GLB snapshot missing');
    const glbPng = Buffer.from(glbInfo.images[0].data, 'base64');
    assert(glbPng.length > 8 && glbPng[0] === 0x89 && glbPng[1] === 0x50, 'animated GLB snapshot is not a PNG');
    const glbStored = await page.evaluate((nodeId) => {
      const node = window.mcl_web.getTreeModel().getScriptNode(nodeId);
      const state = window.mcl_web.getReferenceAnimationState(nodeId);
      return { script: JSON.parse(node.script).animation, state };
    }, glbInfo.nodeId);
    assert(
      glbStored.script.clip === 'Grow' &&
        glbStored.script.clipIndex === 1 &&
        glbStored.script.autoplay === false &&
        glbStored.script.loop === false &&
        glbStored.script.speed === 2,
      `GLB animation config was not stored: ${JSON.stringify(glbStored.script)}`,
    );
    assert(
      glbStored.state.activeClipName === 'Grow' &&
        glbStored.state.playing === false &&
        glbStored.state.speed === 2 &&
        glbStored.state.loop === false,
      `GLB runtime animation state is wrong: ${JSON.stringify(glbStored.state)}`,
    );
  });

  await step('reference scenes follow display modes and load_vtk_model creates VTK reference nodes', async () => {
    const vtp = `<?xml version="1.0"?>
<VTKFile type="PolyData" version="1.0" byte_order="LittleEndian"><PolyData><Piece NumberOfPoints="3" NumberOfPolys="1"><Points><DataArray type="Float32" NumberOfComponents="3" format="ascii">0 0 0 10 0 0 0 10 0</DataArray></Points><Polys><DataArray type="Int32" Name="connectivity" format="ascii">0 1 2</DataArray><DataArray type="Int32" Name="offsets" format="ascii">3</DataArray></Polys></Piece></PolyData></VTKFile>`;
    const vtu = vtp
      .replace('type="PolyData"', 'type="UnstructuredGrid"')
      .replace(/<PolyData>[\s\S]*<\/PolyData>/, '<UnstructuredGrid><Piece NumberOfPoints="4" NumberOfCells="1"><Points><DataArray type="Float32" NumberOfComponents="3" format="ascii">0 0 0 10 0 0 0 10 0 0 0 10</DataArray></Points><Cells><DataArray type="Int32" Name="connectivity" format="ascii">0 1 2 3</DataArray><DataArray type="Int32" Name="offsets" format="ascii">4</DataArray><DataArray type="UInt8" Name="types" format="ascii">10</DataArray></Cells></Piece></UnstructuredGrid>');
    const vtm = `<?xml version="1.0"?>
<VTKFile type="vtkMultiBlockDataSet" version="1.0" byte_order="LittleEndian"><vtkMultiBlockDataSet><Block index="0" name="Part"><DataSet index="0" file="part.vtp"/></Block></vtkMultiBlockDataSet></VTKFile>`;
    const rootsBefore = await page.evaluate(() => window.mcl_web.getTreeModel().roots().length);
    const bodiesBefore = await page.evaluate(() => window.mcl_web.getBodies().length);
    const result = await client.callTool({
      name: 'load_vtk_model',
      arguments: { name: 'McpVtp.vtp', content: vtp, snapshots: true, size: 256 },
    });
    assert(!result.isError, `load_vtk_model failed: ${JSON.stringify(result.content)}`);
    const info = result.structuredContent;
    assert(info.loaded === true && info.format === 'vtp' && info.fileName === 'McpVtp.vtp', 'VTK result metadata is wrong');
    assert(info.name === 'McpVtp' && info.meshCount === 1 && info.upAxis === 'z', 'VTK result stats are wrong');
    assert(info.layout === 'views' && info.images.length === 1, 'VTK snapshot missing');
    const png = Buffer.from(info.images[0].data, 'base64');
    assert(png.subarray(0, 4).toString('hex') === '89504e47', 'VTK snapshot is not a PNG');
    const view = await page.evaluate((nodeId) => {
      const app = window.mcl_web;
      const node = app.getTreeModel().get(nodeId);
      const scene = app.viewer.getReferenceScene(nodeId);
      let hasMesh = false;
      scene?.group.traverse((o) => { if (o.isMesh) hasMesh = true; });
      return {
        type: node?.type,
        bodyIds: node?.bodyIds,
        selected: app.getSelectedNode()?.id,
        meshCount: scene?.stats.meshCount,
        hasMesh,
        roots: app.getTreeModel().roots().length,
        bodies: app.getBodies().length,
        selection: app.getReferenceSelection(),
      };
    }, info.nodeId);
    assert(view.type === 'vtk-model' && view.bodyIds.length === 0, 'VTK node type/bodyIds is wrong');
    assert(view.selected === info.nodeId && view.selection.includes(info.nodeId), 'VTK node was not selected');
    assert(view.meshCount === 1 && view.hasMesh === true, 'VTK three.js mesh was not built');
    assert(view.roots === rootsBefore + 1 && view.bodies === bodiesBefore, 'VTK node changed the wrong tree/body counts');

    const vtmResult = await client.callTool({
      name: 'load_vtk_model',
      arguments: {
        name: 'McpMulti',
        format: 'vtm',
        content: vtm,
        resources: [{ name: 'part.vtp', content: vtp }],
        snapshots: false,
      },
    });
    assert(!vtmResult.isError, `load_vtk_model VTM failed: ${JSON.stringify(vtmResult.content)}`);
    assert(vtmResult.structuredContent.format === 'vtm' && vtmResult.structuredContent.meshCount === 1, 'VTM result is wrong');
    const updated = await client.callTool({
      name: 'load_vtk_model',
      arguments: { node_id: info.nodeId, name: 'McpVtu.vtu', content: vtu, snapshots: false },
    });
    assert(!updated.isError, `load_vtk_model node_id update failed: ${JSON.stringify(updated.content)}`);
    assert(
      updated.structuredContent.nodeId === info.nodeId &&
        updated.structuredContent.format === 'vtu' &&
        updated.structuredContent.name === 'McpVtu',
      'VTK node_id update is wrong',
    );
    const missing = await client.callTool({
      name: 'load_vtk_model',
      arguments: { name: 'Missing.vtm', content: vtm, snapshots: false },
    });
    assert(missing.isError === true, 'VTM without resources was not rejected');

    const ids = await page.evaluate((vtkNodeId) => {
      const app = window.mcl_web;
      const all = app.getTreeModel().roots().flatMap((root) => [root, ...app.getTreeModel().scriptNodes(root)]);
      return {
        vtk: vtkNodeId,
        model: all.find((n) => n.type === 'three-model' && n.name === 'McpObj')?.id,
        scene: all.find((n) => n.type === 'three-scene')?.id,
      };
    }, info.nodeId);
    for (const [label, nodeId] of Object.entries(ids)) {
      if (!nodeId) continue;
      const state = async (mode) => {
        await page.evaluate((value) => window.mcl_web.setRenderMode(value), mode);
        return page.evaluate((id) => {
          const scene = window.mcl_web.viewer.getReferenceScene(id);
          const meshes = [];
          const overlays = [];
          scene.group.traverse((o) => {
            if (o.isMesh && o.material) {
              const materials = Array.isArray(o.material) ? o.material : [o.material];
              meshes.push(materials.map((m) => Boolean(m.wireframe)));
            }
            if (o.userData?.mclReferenceOverlay) overlays.push(Boolean(o.visible));
          });
          return { meshes, overlays };
        }, nodeId);
      };
      const solid = await state('solid');
      const wireframe = await state('wireframe');
      const triangles = await state('triangles');
      const noEdges = await state('no-edges');
      assert(solid.meshes.length > 0 && solid.meshes.every((m) => !m.includes(true)), `${label} solid mode wrong`);
      assert(wireframe.meshes.every((m) => m.every(Boolean)), `${label} wireframe mode did not switch mesh materials`);
      assert(
        triangles.meshes.every((m) => !m.includes(true)) &&
          triangles.overlays.length > 0 &&
          triangles.overlays.some(Boolean),
        `${label} triangles mode did not show triangle overlays`,
      );
      assert(
        noEdges.meshes.every((m) => !m.includes(true)) &&
          noEdges.overlays.every((visible) => !visible),
        `${label} no-edges mode did not hide overlays`,
      );
    }
    await page.evaluate(() => window.mcl_web.setRenderMode('solid'));
  });

  await step('geometry-tree MCP tools create folders, inspect structure, edit, move and delete nodes', async () => {
    const findNode = (nodes, id) => {
      for (const node of nodes) {
        if (node.id === id) return node;
        const found = findNode(node.children, id);
        if (found) return found;
      }
      return null;
    };
    const folderResult = await client.callTool({
      name: 'create_tree_folder',
      arguments: { name: 'MCP Tree Folder' },
    });
    assert(!folderResult.isError, `create_tree_folder failed: ${JSON.stringify(folderResult.content)}`);
    const folder = folderResult.structuredContent;
    assert(folder.type === 'folder' && folder.parentId === null && folder.expanded === true, 'folder metadata is wrong');
    const subResult = await client.callTool({
      name: 'create_tree_folder',
      arguments: { name: 'MCP Sub Folder', parent_id: folder.nodeId },
    });
    assert(!subResult.isError, `nested create_tree_folder failed: ${JSON.stringify(subResult.content)}`);
    const sub = subResult.structuredContent;
    assert(sub.parentId === folder.nodeId, 'nested folder parent is wrong');

    const geoResult = await client.callTool({
      name: 'run_occt_script',
      arguments: {
        name: 'McpTreeBox',
        parent_id: sub.nodeId,
        script: 'return [{ name: "McpTreeBox", shape: mcl.box(5, 6, 7) }];',
      },
    });
    assert(!geoResult.isError, `parented run_occt_script failed: ${JSON.stringify(geoResult.content)}`);
    const geo = geoResult.structuredContent;
    assert(geo.bodyCount === 1, 'parented geometry node has no body');

    let treeResult = await client.callTool({ name: 'get_tree_structure', arguments: {} });
    assert(!treeResult.isError, `get_tree_structure failed: ${JSON.stringify(treeResult.content)}`);
    let tree = treeResult.structuredContent;
    const leaf = findNode(tree.roots, geo.nodeId);
    assert(leaf && leaf.parentId === sub.nodeId && leaf.name === 'McpTreeBox', 'created geometry is not in the nested folder');
    assert(leaf && !('script' in leaf) && !('bodyIds' in leaf) && !('color' in leaf), 'get_tree_structure exposed node contents');
    assert(findNode(tree.roots, sub.nodeId)?.parentId === folder.nodeId, 'nested folder is missing from structure');
    assert(tree.folderCount >= 2 && tree.scriptNodeCount >= 1, 'tree counts are wrong');

    const updated = await client.callTool({
      name: 'update_tree_node',
      arguments: {
        node_id: geo.nodeId,
        name: 'McpTreeBoxRenamed',
        color: '#f00',
        opacity: 0.5,
        visible: false,
      },
    });
    assert(!updated.isError, `update_tree_node failed: ${JSON.stringify(updated.content)}`);
    const updatedInfo = updated.structuredContent;
    assert(
      updatedInfo.name === 'McpTreeBoxRenamed' &&
        updatedInfo.color === '#ff0000' &&
        updatedInfo.opacity === 0.5 &&
        updatedInfo.visible === false &&
        ['name', 'color', 'opacity', 'visible'].every((name) => updatedInfo.changed.includes(name)),
      `update_tree_node result is wrong: ${JSON.stringify(updatedInfo)}`,
    );
    const editedState = await page.evaluate((id) => {
      const app = window.mcl_web;
      const node = app.getTreeModel().get(id);
      return {
        name: node?.name,
        color: node?.color,
        opacity: node?.opacity,
        visible: node?.visible,
        bodyColor: app.viewer.getBodyColor(node?.bodyIds[0]),
        bodyVisible: app.viewer.getBodyVisible(node?.bodyIds[0]),
      };
    }, geo.nodeId);
    assert(
      editedState.name === 'McpTreeBoxRenamed' &&
        editedState.color === '#ff0000' &&
        editedState.opacity === 0.5 &&
        editedState.bodyColor === '#ff0000' &&
        editedState.bodyVisible === false,
      `update_tree_node did not reach the node/viewer: ${JSON.stringify(editedState)}`,
    );

    const updatedScript = await client.callTool({
      name: 'run_occt_script',
      arguments: {
        node_id: geo.nodeId,
        name: 'McpTreeBoxScript',
        script: 'return [{ name: "McpTreeBoxScript", shape: mcl.box(9, 8, 7) }];',
      },
    });
    assert(!updatedScript.isError, `node_id run_occt_script failed: ${JSON.stringify(updatedScript.content)}`);
    assert(
      updatedScript.structuredContent.nodeId === geo.nodeId &&
        updatedScript.structuredContent.name === 'McpTreeBoxScript' &&
        updatedScript.structuredContent.bodyCount === 1,
      'node_id geometry update returned the wrong node',
    );

    const moved = await client.callTool({
      name: 'move_tree_node',
      arguments: { node_id: geo.nodeId, parent_id: folder.nodeId },
    });
    assert(!moved.isError, `move_tree_node failed: ${JSON.stringify(moved.content)}`);
    const movedInfo = moved.structuredContent;
    assert(movedInfo.moved === true && movedInfo.parentId === folder.nodeId, 'move_tree_node result is wrong');
    const cycle = await client.callTool({
      name: 'move_tree_node',
      arguments: { node_id: folder.nodeId, parent_id: sub.nodeId },
    });
    assert(cycle.isError === true, 'moving a folder into its descendant was not rejected');
    tree = (await client.callTool({ name: 'get_tree_structure', arguments: {} })).structuredContent;
    assert(findNode(tree.roots, geo.nodeId)?.parentId === folder.nodeId, 'moved geometry is not under the target folder');

    const deleted = await client.callTool({
      name: 'delete_tree_nodes',
      arguments: { node_ids: [folder.nodeId] },
    });
    assert(!deleted.isError, `delete_tree_nodes failed: ${JSON.stringify(deleted.content)}`);
    const deletedInfo = deleted.structuredContent;
    assert(
      deletedInfo.deletedCount === 3 &&
        [folder.nodeId, sub.nodeId, geo.nodeId].every((id) =>
          deletedInfo.deleted.some((node) => node.id === id),
        ),
      `delete_tree_nodes result is wrong: ${JSON.stringify(deletedInfo)}`,
    );
    tree = (await client.callTool({ name: 'get_tree_structure', arguments: {} })).structuredContent;
    assert(
      [folder.nodeId, sub.nodeId, geo.nodeId].every((id) => !findNode(tree.roots, id)),
      'deleted folder or descendants remain in the tree',
    );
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

  await step('get_tree_structure reports a valid empty tree without error', async () => {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 1,
      colorScheme: 'light',
    });
    const blankPage = await context.newPage();
    try {
      await blankPage.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
      await blankPage.waitForFunction(
        () =>
          !!window.mcl_web &&
          window.mcl_web.ready &&
          window.mcl_web.getMcpBridge()?.isConnected() === true,
        null,
        { timeout: 120000 },
      );
      const result = await client.callTool({
        name: 'get_tree_structure',
        arguments: {},
      });
      assert(
        !result.isError,
        `empty get_tree_structure failed: ${JSON.stringify(result.content)}`,
      );
      const tree = result.structuredContent;
      assert(tree && typeof tree === 'object', 'empty get_tree_structure has no structuredContent');
      assert(tree.isEmpty === true, `expected isEmpty true, got ${tree.isEmpty}`);
      assert(Array.isArray(tree.roots) && tree.roots.length === 0, 'empty roots is not []');
      assert(
        tree.totalNodes === 0 &&
          tree.folderCount === 0 &&
          tree.scriptNodeCount === 0 &&
          Array.isArray(tree.selectedNodeIds) &&
          tree.selectedNodeIds.length === 0,
        'empty tree counts/selection are wrong',
      );
      const text = JSON.stringify(result.content);
      assert(
        /empty/i.test(text) && /not an error/i.test(text),
        'empty get_tree_structure text does not clarify that this is a valid state',
      );
      // Creating the first folder with parent_id omitted must work on the
      // empty tree (valid empty result, not an error).
      const folder = await client.callTool({
        name: 'create_tree_folder',
        arguments: { name: 'First Root Folder' },
      });
      assert(
        !folder.isError &&
          folder.structuredContent?.parentId === null &&
          folder.structuredContent?.type === 'folder',
        `create_tree_folder on empty tree failed: ${JSON.stringify(folder.content)}`,
      );
      const after = await client.callTool({
        name: 'get_tree_structure',
        arguments: {},
      });
      assert(
        after.structuredContent?.isEmpty === false &&
          after.structuredContent?.roots?.length === 1,
        'get_tree_structure did not reflect the first root folder',
      );
    } finally {
      await blankPage.close();
      await context.close();
    }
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