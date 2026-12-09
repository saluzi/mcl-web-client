/**
 * HTTP MCP endpoint for the running CAD client (`/mcp` on the Vite origin).
 *
 * The MCP server itself is stateless: it exposes tools and forwards a tool
 * call to the browser tab that owns the scene. A tiny SSE channel
 * (`/api/mcp/events`) delivers commands to the page, and the page posts the
 * outcome back to `/api/mcp/result`. This keeps CAD mutations in the browser,
 * where the OCCT kernel and the geometry tree live, while the agent only sees
 * a normal MCP server.
 *
 * Mounted by `vite.config.ts` in both dev and preview. The tools create PM
 * nodes, reference CAD nodes, OCCT JS script nodes and SMLib JS script nodes.
 */
import { randomUUID } from 'node:crypto';
import {
  McpServer,
  createMcpHandler,
  localhostAllowedHostnames,
  localhostAllowedOrigins,
  validateHostHeader,
  validateOriginHeader,
} from '@modelcontextprotocol/server';
import { z } from 'zod';

export const MCP_PATH = '/mcp';
export const MCP_EVENTS_PATH = '/api/mcp/events';
export const MCP_RESULT_PATH = '/api/mcp/result';

const SERVER_INFO = { name: 'mcl-web-cad', version: '0.2.0' };
const BODY_LIMIT = 64 * 1024 * 1024;
// PM evaluations may include BREP files and base64 PNG snapshots.
const RESULT_BODY_LIMIT = 64 * 1024 * 1024;
const DEFAULT_TOOL_TIMEOUT_MS = 55_000;
const KEEPALIVE_MS = 15_000;

const PM_PRIMITIVE_SCHEMA = z
  .object({
    name: z.string().optional().describe('Primitive/body name.'),
    properties: z
      .record(z.string(), z.any())
      .nullable()
      .optional()
      .describe('Service-defined primitive metadata.'),
    bytes: z
      .number()
      .nullable()
      .optional()
      .describe('BREP payload size in bytes when supplied.'),
    format: z
      .string()
      .nullable()
      .optional()
      .describe('Shape payload format. BREP primitives use "brep"; a missing value also means BREP.'),
    brep: z
      .string()
      .nullable()
      .optional()
      .describe(
        'The BREP file content as UTF-8 text (not a path and not base64). Save it verbatim as a .brep file for OCCT BRepTools::Read or another OCCT-compatible reader. An absent or empty string means this primitive creates no body.',
      ),
    domain_id: z
      .string()
      .nullable()
      .optional()
      .describe(
        'Optional domain id. Must be paired with domain_type and domain_obj. Snapshot primitives use "param_model_common_data".',
      ),
    domain_type: z
      .string()
      .nullable()
      .optional()
      .describe(
        'Optional domain type. Snapshot primitives use "param_model_common_snapshot".',
      ),
    domain_obj: z
      .record(z.string(), z.any())
      .nullable()
      .optional()
      .describe(
        'Optional service-defined domain payload. For domain_type "param_model_common_snapshot", it contains a nested "param_model_common_snapshot" object; that object maps view names (front, back, left, right, top, bottom, iso, iso_*_top) to base64-encoded PNG file contents.',
      ),
  })
  .passthrough();

const PM_SERVICE_RESULT_SCHEMA = z
  .object({
    ok: z.boolean().optional().describe('Service success flag.'),
    format: z.string().optional().describe('Shape payload format, normally "brep".'),
    unit: z.string().nullable().optional().describe('Model unit when reported.'),
    requestId: z.string().nullable().optional().describe('PM service request id.'),
    elapsedMs: z.number().nullable().optional().describe('Service execution time.'),
    primitives: z
      .array(PM_PRIMITIVE_SCHEMA)
      .optional()
      .describe(
        'The exact primitive objects returned by POST /api/v1/pm/evaluate. Includes BREP primitives and primitives without BREP (VTK/snapshot/domain data).',
      ),
  })
  .passthrough()
  .describe('The verbatim JSON response from POST /api/v1/pm/evaluate.');

const RUN_PM_SCRIPT = {
  name: 'run_pm_script',
  title: 'Create PM node',
  description: `Create a PM (parametric model) node in the running mcl-web-client CAD application. Pass the PM node JSON document itself as a string — the file content, not a file path. The document is evaluated by the configured PM service; on success the node is added to the geometry tree and selected. The browser tab of this application must be open.

Two JSON script formats are accepted. A full PM script has "type": "FeatureCollection" and is sent unchanged. A lightweight (lite) PM script has no FeatureCollection wrapper: its root is a feature node with "type" (creator type), "features" (child nodes), "group" ("creator" or "operator"), "coordinates", "parameters", and optional "name", root-only "model_global_param" and "color". Lite documents are converted automatically into a FeatureCollection (root feature tree, global parameters, colour, default metadata) before evaluation, so agents may submit either form.

The optional "highlight" flag controls what remains visible after the node is created. When true, only the new node's primitives are shown and every other script node is hidden — use this for incremental, stage-by-stage model construction (each import builds on the previous model) or for presenting the final model in isolation. When false (the default), the new node is shown while every existing node keeps its current visibility — use this when importing independent parts that together assemble a larger model.

Return value. Besides nodeId, name and bodyCount, the structured result contains pmResult: the exact JSON response from POST /api/v1/pm/evaluate. pmResult normally has ok, format, unit, requestId, elapsedMs and primitives. Each primitives[] item carries name, properties, bytes, format and brep.

BREP FORMAT: primitives[].brep is the BREP file content as UTF-8 text, not a path and not base64. Save it verbatim as a .brep file; OCCT BRepTools::Read (or any OCCT-compatible BREP reader) can read it. The text contains the OCCT ASCII topology; services may emit a V1 or V3 header. bytes is the payload size when supplied, and format is "brep" (a missing format also means BREP). A primitive with no brep or an empty/whitespace brep is legal: it creates no CAD body but is still present in pmResult for inspection.

DOMAIN DATA: a primitive may also carry the optional domain_id, domain_type and domain_obj triple. These are passed through verbatim.

SNAPSHOT RESULT (important): when a primitive has domain_id "param_model_common_data" and domain_type "param_model_common_snapshot", its domain_obj contains a nested object at domain_obj.param_model_common_snapshot. That nested object maps view names to base64-encoded PNG file contents. Supported keys are front, back, left, right, top, bottom, iso, iso_front_right_top, iso_front_left_top, iso_back_right_top and iso_back_left_top. One or more keys may be present; omitted keys have no image. Decode each value from base64 and write it as a .png file to obtain model snapshots. Snapshot primitives normally have an empty brep and create no body, but they remain in pmResult.primitives so callers can retrieve the images from domain_obj.param_model_common_snapshot.`,
  inputSchema: z
    .object({
      script: z
        .string()
        .min(1)
        .describe(
          `PM node JSON document content (not a file path). Either a full PM script with "type": "FeatureCollection", or a lite PM script whose root node has "type", "features", "group", "coordinates" and "parameters". Lite documents are converted automatically. Example (lite): {"type":"Box","group":"creator","features":[],"coordinates":[],"parameters":{"x_size":10,"y_size":20,"z_size":30}}.`,
        ),
      highlight: z
        .boolean()
        .optional()
        .default(false)
        .describe(
          `Visibility behaviour after creation. true = highlight the new PM node: show its primitives and hide every other script node (incremental/staged model assembly or final-model presentation). false (default) = show the new node while leaving the other nodes' visibility unchanged (importing independent parts of an assembly).`,
        ),
    })
    .strict(),
  outputSchema: z
    .object({
      nodeId: z.string(),
      name: z.string(),
      bodyCount: z.number(),
      pmResult: PM_SERVICE_RESULT_SCHEMA,
    })
    .strict(),
};

const NODE_TOOL_OUTPUT_SCHEMA = z
  .object({
    nodeId: z.string(),
    name: z.string(),
    bodyCount: z.number(),
    format: z.string().optional(),
  })
  .strict();

const LOAD_REF_CAD_FILE = {
  name: 'load_ref_cad_file',
  title: 'Create reference CAD node',
  description: `Create a reference-model node in the running mcl-web-client CAD application from a CAD file. The content is passed unchanged to the browser, embedded in the node and decoded locally by the geometry kernel; it is never written to a server file or fetched from a path. Supports BREP, STEP, IGES and STL.

Pass raw text for BREP, STEP, IGES and ASCII STL. For binary content (notably binary STL), pass standard base64. A data:...;base64 URL is also accepted. The format is detected from the content; adding a .brep/.step/.stp/.iges/.igs/.stl extension to the model name makes the intent explicit and is stripped from the resulting node name. The browser tab of this application must be open.`,
  inputSchema: z
    .object({
      name: z
        .string()
        .min(1)
        .describe(
          'Model name (the geometry-tree node name). A supported CAD extension such as "Bracket.step" is used as a format hint and stripped from the node name; without one the format is detected from the content.',
        ),
      content: z
        .string()
        .min(1)
        .describe(
          'CAD file content: raw text for BREP/STEP/IGES/ASCII STL, or base64 for binary files. Not a file path.',
        ),
    })
    .strict(),
  outputSchema: NODE_TOOL_OUTPUT_SCHEMA,
};

const RUN_OCCT_SCRIPT = {
  name: 'run_occt_script',
  title: 'Create OCCT script node',
  description: `Create a geometry node in the running mcl-web-client CAD application from an OCCT JavaScript script. The script receives the live "oc" Embind module and the "mcl" helper object (box, cylinder, sphere, translate, rotate, fuse, cut, intersect) and must return [{ name, shape }] (a single { name, shape } is also accepted), where shape is a TopoDS_* object. The browser tab of this application must be open.`,
  inputSchema: z
    .object({
      name: z.string().min(1).describe('Geometry-tree node name.'),
      script: z
        .string()
        .min(1)
        .describe(
          'JavaScript executed with "oc" and "mcl" in scope. Return [{ name, shape }], for example: return [{ name: "Box", shape: mcl.box(10, 20, 30) }];',
        ),
    })
    .strict(),
  outputSchema: NODE_TOOL_OUTPUT_SCHEMA,
};

const RUN_SMLIB_SCRIPT = {
  name: 'run_smlib_script',
  title: 'Create SMLib script node',
  description: `Create a geometry node in the running mcl-web-client CAD application from an SMLib JavaScript script. The script receives the "smlib" namespace (Box, Cylinder, Sphere, Part.fuse/cut/intersect, sketches, fillets, exporters, …) alongside "oc" and "mcl", and must return [{ name, shape }] (a single { name, shape } is also accepted), where shape is an SMLib Part/Shell/Sketch/Face or an OCCT TopoDS_* object. SMLib results are converted to exact BREP and then follow the normal body pipeline. The browser tab of this application must be open.`,
  inputSchema: z
    .object({
      name: z.string().min(1).describe('Geometry-tree node name.'),
      script: z
        .string()
        .min(1)
        .describe(
          'JavaScript executed with "smlib", "oc" and "mcl" in scope. Return [{ name, shape }], for example: return [{ name: "Plate", shape: smlib.Box(80, 60, 10) }];',
        ),
    })
    .strict(),
  outputSchema: NODE_TOOL_OUTPUT_SCHEMA,
};

function toolTimeoutMs() {
  const raw = Number.parseInt(process.env.MCL_MCP_TOOL_TIMEOUT_MS ?? '', 10);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_TOOL_TIMEOUT_MS;
}

function allowedHosts() {
  const extra = (process.env.MCL_MCP_ALLOWED_HOSTS ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  return [...localhostAllowedHostnames(), ...extra];
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (chunk) => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > limit) {
        tooLarge = true;
        reject(Object.assign(new Error('Request body is too large.'), { statusCode: 413 }));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!tooLarge) resolve(Buffer.concat(chunks));
    });
    req.on('error', reject);
  });
}

function headersFromNode(headers) {
  const result = new Headers();
  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const item of value) result.append(key, item);
    } else {
      result.set(key, value);
    }
  }
  return result;
}

async function toWebRequest(req) {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
  const headers = headersFromNode(req.headers);
  const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
  const body = hasBody ? await readBody(req, BODY_LIMIT) : undefined;
  return new Request(url, { method: req.method, headers, body });
}

async function writeWebResponse(res, response) {
  res.statusCode = response.status;
  response.headers.forEach((value, key) => {
    if (key.toLowerCase() === 'set-cookie') return;
    res.setHeader(key, value);
  });
  if (!response.body) {
    res.end();
    return;
  }
  const reader = response.body.getReader();
  res.on('close', () => {
    void reader.cancel().catch(() => {});
  });
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      res.write(Buffer.from(value));
    }
    res.end();
  } catch {
    res.destroy();
  }
}

function sendJson(res, status, payload) {
  if (res.writableEnded) return;
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.end(JSON.stringify(payload));
}

/**
 * @param {{ log?: (message: string) => void }} [options]
 */
export function createCadMcpMiddleware(options = {}) {
  const log = options.log ?? (() => {});
  const hosts = allowedHosts();
  const origins = [...localhostAllowedOrigins(), ...hosts.slice(localhostAllowedHostnames().length)];
  const timeoutMs = toolTimeoutMs();

  /** @type {Map<string, { id: string, res: import('node:http').ServerResponse, connectedAt: number }>} */
  const clients = new Map();
  /** @type {Map<string, { resolve: (value: unknown) => void, reject: (error: Error) => void, timer: NodeJS.Timeout, clientId: string }>} */
  const pending = new Map();
  const mcpHandler = createMcpHandler(
    () => {
      const server = new McpServer(SERVER_INFO, {
        instructions:
          'Tools for the running mcl-web-client CAD application. The web application ' +
          'must be open in a browser tab; tool calls act on the most recently connected tab.',
      });
      server.registerTool(
        RUN_PM_SCRIPT.name,
        {
          title: RUN_PM_SCRIPT.title,
          description: RUN_PM_SCRIPT.description,
          inputSchema: RUN_PM_SCRIPT.inputSchema,
          outputSchema: RUN_PM_SCRIPT.outputSchema,
          annotations: {
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: false,
            openWorldHint: false,
          },
        },
        async ({ script, highlight = false }) => {
          try {
            const result = await dispatchToBrowser('run_pm_script', {
              script,
              highlight,
            });
            const primitives = Array.isArray(result.pmResult?.primitives)
              ? result.pmResult.primitives
              : [];
            const brepCount = primitives.filter(
              (primitive) =>
                primitive &&
                typeof primitive === 'object' &&
                typeof primitive.brep === 'string' &&
                primitive.brep.trim(),
            ).length;
            const snapshotCount = primitives.filter(
              (primitive) =>
                primitive &&
                typeof primitive === 'object' &&
                primitive.domain_id === 'param_model_common_data' &&
                primitive.domain_type === 'param_model_common_snapshot',
            ).length;
            return {
              content: [
                {
                  type: 'text',
                  text:
                    `Created PM node "${result.name}" (${result.nodeId}, ${result.bodyCount} bodies). ` +
                    `The PM service returned ${primitives.length} primitive(s): ${brepCount} with BREP and ` +
                    `${snapshotCount} snapshot primitive(s). The full /api/v1/pm/evaluate response, including ` +
                    `primitives[].brep text and snapshot PNG base64 in domain_obj.param_model_common_snapshot, is in structuredContent.pmResult.`,
                },
              ],
              structuredContent: result,
            };
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            return {
              content: [{ type: 'text', text: `run_pm_script failed: ${message}` }],
              isError: true,
            };
          }
        },
      );
      server.registerTool(
        LOAD_REF_CAD_FILE.name,
        {
          title: LOAD_REF_CAD_FILE.title,
          description: LOAD_REF_CAD_FILE.description,
          inputSchema: LOAD_REF_CAD_FILE.inputSchema,
          outputSchema: LOAD_REF_CAD_FILE.outputSchema,
          annotations: {
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: false,
            openWorldHint: false,
          },
        },
        async ({ name, content }) => {
          try {
            const result = await dispatchToBrowser('load_ref_cad_file', {
              name,
              content,
            });
            const format = typeof result.format === 'string' ? `, ${result.format}` : '';
            return {
              content: [
                {
                  type: 'text',
                  text: `Created reference node "${result.name}" (${result.nodeId}, ${result.bodyCount} bodies${format}).`,
                },
              ],
              structuredContent: result,
            };
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            return {
              content: [{ type: 'text', text: `load_ref_cad_file failed: ${message}` }],
              isError: true,
            };
          }
        },
      );

      server.registerTool(
        RUN_OCCT_SCRIPT.name,
        {
          title: RUN_OCCT_SCRIPT.title,
          description: RUN_OCCT_SCRIPT.description,
          inputSchema: RUN_OCCT_SCRIPT.inputSchema,
          outputSchema: RUN_OCCT_SCRIPT.outputSchema,
          annotations: {
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: false,
            openWorldHint: false,
          },
        },
        async ({ name, script }) => {
          try {
            const result = await dispatchToBrowser('run_occt_script', { name, script });
            return {
              content: [
                {
                  type: 'text',
                  text: `Created OCCT script node "${result.name}" (${result.nodeId}, ${result.bodyCount} bodies).`,
                },
              ],
              structuredContent: result,
            };
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            return {
              content: [{ type: 'text', text: `run_occt_script failed: ${message}` }],
              isError: true,
            };
          }
        },
      );

      server.registerTool(
        RUN_SMLIB_SCRIPT.name,
        {
          title: RUN_SMLIB_SCRIPT.title,
          description: RUN_SMLIB_SCRIPT.description,
          inputSchema: RUN_SMLIB_SCRIPT.inputSchema,
          outputSchema: RUN_SMLIB_SCRIPT.outputSchema,
          annotations: {
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: false,
            openWorldHint: false,
          },
        },
        async ({ name, script }) => {
          try {
            const result = await dispatchToBrowser('run_smlib_script', { name, script });
            return {
              content: [
                {
                  type: 'text',
                  text: `Created SMLib script node "${result.name}" (${result.nodeId}, ${result.bodyCount} bodies).`,
                },
              ],
              structuredContent: result,
            };
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            return {
              content: [{ type: 'text', text: `run_smlib_script failed: ${message}` }],
              isError: true,
            };
          }
        },
      );

      return server;
    },
    {
      legacy: 'stateless',
      maxRequestBodySize: BODY_LIMIT,
      onerror: (error) => log(`MCP request failed: ${error.message}`),
    },
  );

  function rejectInvalidHost(req, res) {
    const hostCheck = validateHostHeader(req.headers.host ?? '', hosts);
    if (!hostCheck.ok) {
      sendJson(res, 403, {
        jsonrpc: '2.0',
        error: { code: -32000, message: hostCheck.message },
        id: null,
      });
      return true;
    }
    const originCheck = validateOriginHeader(req.headers.origin ?? null, origins);
    if (!originCheck.ok) {
      sendJson(res, 403, {
        jsonrpc: '2.0',
        error: { code: -32000, message: originCheck.message },
        id: null,
      });
      return true;
    }
    return false;
  }

  function latestClient() {
    let latest = null;
    for (const client of clients.values()) {
      if (!latest || client.connectedAt >= latest.connectedAt) latest = client;
    }
    return latest;
  }

  function settlePending(clientId, reason) {
    for (const [id, entry] of pending) {
      if (entry.clientId !== clientId) continue;
      clearTimeout(entry.timer);
      pending.delete(id);
      entry.reject(new Error(reason));
    }
  }

  function dispatchToBrowser(tool, args) {
    return new Promise((resolve, reject) => {
      const client = latestClient();
      if (!client) {
        reject(
          new Error(
            'No CAD application tab is connected. Open the mcl-web-client page ' +
              'and wait until the scene has loaded, then retry.',
          ),
        );
        return;
      }
      const id = randomUUID();
      const timer = setTimeout(() => {
        if (!pending.has(id)) return;
        pending.delete(id);
        reject(new Error(`The CAD application did not answer within ${Math.round(timeoutMs / 1000)} s.`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer, clientId: client.id });
      const payload = JSON.stringify({ id, tool, ...args });
      log(`-> browser ${client.id}: ${tool}`);
      client.res.write(`event: command\nid: ${id}\ndata: ${payload}\n\n`);
    });
  }

  function handleEvents(req, res) {
    if (rejectInvalidHost(req, res)) return;
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    res.flushHeaders?.();
    const id = randomUUID().slice(0, 8);
    const client = { id, res, connectedAt: Date.now() };
    clients.set(id, client);
    log(`browser connected: ${id} (${clients.size} total)`);
    res.write(`retry: 3000\n\nevent: ready\ndata: ${JSON.stringify({ clientId: id })}\n\n`);
    const keepAlive = setInterval(() => {
      res.write(': keepalive\n\n');
    }, KEEPALIVE_MS);
    let closed = false;
    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearInterval(keepAlive);
      clients.delete(id);
      settlePending(id, `The CAD application tab (${id}) disconnected before answering.`);
      log(`browser disconnected: ${id} (${clients.size} total)`);
    };
    req.on('close', cleanup);
    res.on('close', cleanup);
  }

  async function handleResult(req, res) {
    if (rejectInvalidHost(req, res)) return;
    if (req.method !== 'POST') {
      res.setHeader('allow', 'POST');
      sendJson(res, 405, { ok: false, error: 'Use POST.' });
      return;
    }
    let payload;
    try {
      payload = JSON.parse((await readBody(req, RESULT_BODY_LIMIT)).toString('utf8'));
    } catch (error) {
      sendJson(res, 400, {
        ok: false,
        error: error?.statusCode === 413 ? 'Result body is too large.' : 'Invalid JSON result.',
      });
      return;
    }
    if (!payload || typeof payload !== 'object' || typeof payload.id !== 'string') {
      sendJson(res, 400, { ok: false, error: 'A string "id" is required.' });
      return;
    }
    const entry = pending.get(payload.id);
    if (!entry) {
      sendJson(res, 404, { ok: false, error: 'Unknown or expired command id.' });
      return;
    }
    pending.delete(payload.id);
    clearTimeout(entry.timer);
    if (payload.ok && payload.result && typeof payload.result === 'object') {
      entry.resolve(payload.result);
      log(`<- browser ${entry.clientId}: ${payload.result.name ?? 'ok'}`);
    } else {
      const message =
        typeof payload.error === 'string' && payload.error.trim()
          ? payload.error
          : 'The CAD application rejected the command.';
      entry.reject(new Error(message));
      log(`<- browser ${entry.clientId}: failed (${message})`);
    }
    sendJson(res, 200, { ok: true });
  }

  const middleware = async (req, res, next) => {
    const pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
    try {
      if (pathname === MCP_EVENTS_PATH) {
        handleEvents(req, res);
        return;
      }
      if (pathname === MCP_RESULT_PATH) {
        await handleResult(req, res);
        return;
      }
      if (pathname !== MCP_PATH) {
        next();
        return;
      }
      const hostCheck = validateHostHeader(req.headers.host ?? '', hosts);
      if (!hostCheck.ok) {
        sendJson(res, 403, {
          jsonrpc: '2.0',
          error: { code: -32000, message: hostCheck.message },
          id: null,
        });
        return;
      }
      const originCheck = validateOriginHeader(req.headers.origin ?? null, origins);
      if (!originCheck.ok) {
        sendJson(res, 403, {
          jsonrpc: '2.0',
          error: { code: -32000, message: originCheck.message },
          id: null,
        });
        return;
      }
      const response = await mcpHandler.fetch(await toWebRequest(req));
      await writeWebResponse(res, response);
    } catch (error) {
      const status = error?.statusCode === 413 ? 413 : 500;
      if (!res.headersSent) {
        sendJson(res, status, {
          jsonrpc: '2.0',
          error: { code: -32603, message: error instanceof Error ? error.message : String(error) },
          id: null,
        });
      } else {
        res.destroy();
      }
    }
  };

  return {
    middleware,
    /** Close browser channels and fail in-flight calls (server shutdown). */
    async close() {
      for (const [id, entry] of pending) {
        clearTimeout(entry.timer);
        pending.delete(id);
        entry.reject(new Error('The MCP server is shutting down.'));
      }
      for (const client of clients.values()) {
        client.res.end();
      }
      clients.clear();
      await mcpHandler.close();
    },
  };
}