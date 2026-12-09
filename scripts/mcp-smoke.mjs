/**
 * End-to-end smoke test for the CAD MCP endpoint (`/mcp`).
 *
 * Starts Vite (the MCP server is a Vite plugin), opens the app in headless
 * Edge, connects a real MCP client over Streamable HTTP, and verifies:
 *
 * - `tools/list` exposes `run_pm_script`, `load_ref_cad_file`,
 *   `run_occt_script` and `run_smlib_script` with their documented arguments;
 * - a successful call creates and selects a PM node in the browser;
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
  await page.route('**/api/v1/pm/evaluate**', async (route) => {
    if (route.request().method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: pmCors });
      return;
    }
    let rich = false;
    try {
      const request = JSON.parse(route.request().postData() ?? '{}');
      rich = request?.name === 'MCP Rich';
    } catch {
      // Not a rich test script.
    }
    await route.fulfill({
      status: 200,
      headers: { ...pmCors, 'content-type': 'application/json' },
      body: JSON.stringify(
        rich && richPmResponse
          ? richPmResponse
          : {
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
  await page.waitForFunction(() => window.mcl_web?.getMcpBridge()?.isConnected() === true, null, {
    timeout: 20000,
  });

  client = new Client({ name: 'mcp-smoke', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`));
  await client.connect(transport);

  await step('MCP lists the PM, reference and script tools', async () => {
    const listed = await client.listTools();
    const byName = new Map(listed.tools.map((tool) => [tool.name, tool]));
    assert(byName.size === 4, `expected 4 tools, got ${byName.size}`);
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