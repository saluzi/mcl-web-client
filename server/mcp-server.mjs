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
 * nodes, reference CAD nodes, reference-file model nodes (`load_ref_model`),
 * OCCT JS script nodes, SMLib JS script nodes, selectable display-only
 * ThreeScene/reference-model/VTK reference nodes (`load_three_scene`,
 * `load_ref_model`, `load_vtk_model`), geometry-tree folder/structure/edit/
 * move/delete tools and display-only PM snapshots (`pm_snapshot`).
 */
import { randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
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

TREE PLACEMENT / EDITING: optional parent_id selects an existing folder (from get_tree_structure) that receives a newly created PM node; omit or pass null for the tree root (an empty get_tree_structure result with isEmpty: true / roots: [] is a valid empty tree, not an error — omit parent_id or pass null to create the first node at the root). Optional node_id targets an existing PM node and updates its script and bodies in place (the parent folder is preserved and parent_id is ignored); the target node is selected afterwards.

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
      parent_id: z
        .string()
        .min(1)
        .nullable()
        .optional()
        .describe(
          'Optional folder node id (from get_tree_structure) that receives a new PM node; null or omitted places it at the tree root (valid even when get_tree_structure returns isEmpty: true / roots: [], which is an empty tree, not an error). Ignored when node_id is supplied.',
        ),
      node_id: z
        .string()
        .min(1)
        .optional()
        .describe(
          'Optional existing PM node id to update in place (re-evaluating its script and replacing its bodies) instead of creating a new node.',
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

Pass raw text for BREP, STEP, IGES and ASCII STL. For binary content (notably binary STL), pass standard base64. A data:...;base64 URL is also accepted. The format is detected from the content; adding a .brep/.step/.stp/.iges/.igs/.stl extension to the model name makes the intent explicit and is stripped from the resulting node name. Optional parent_id places a new reference node inside an existing folder (omit/null = root); optional node_id replaces the file of an existing reference node in place and selects it. The browser tab of this application must be open.`,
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
      parent_id: z
        .string()
        .min(1)
        .nullable()
        .optional()
        .describe(
          'Optional folder node id (from get_tree_structure) that receives a new reference node; null or omitted places it at the tree root (valid even when get_tree_structure returns isEmpty: true / roots: [], which is an empty tree, not an error). Ignored when node_id is supplied.',
        ),
      node_id: z
        .string()
        .min(1)
        .optional()
        .describe(
          'Optional existing reference node id to update in place (replacing its file) instead of creating a new node.',
        ),
    })
    .strict(),
  outputSchema: NODE_TOOL_OUTPUT_SCHEMA,
};

const RUN_OCCT_SCRIPT = {
  name: 'run_occt_script',
  title: 'Create OCCT script node',
  description: `Create a geometry node in the running mcl-web-client CAD application from an OCCT JavaScript script. The script receives the live "oc" Embind module and the "mcl" helper object (box, cylinder, sphere, translate, rotate, fuse, cut, intersect) and must return [{ name, shape }] (a single { name, shape } is also accepted), where shape is a TopoDS_* object. Optional parent_id places a new node inside an existing folder (omit/null = root; an empty get_tree_structure result with isEmpty: true / roots: [] is valid, not an error, so simply omit parent_id or pass null to add at the root); optional node_id re-evaluates an existing geometry node's script in place and selects it. The browser tab of this application must be open.`,
  inputSchema: z
    .object({
      name: z.string().min(1).describe('Geometry-tree node name.'),
      script: z
        .string()
        .min(1)
        .describe(
          'JavaScript executed with "oc" and "mcl" in scope. Return [{ name, shape }], for example: return [{ name: "Box", shape: mcl.box(10, 20, 30) }];',
        ),
      parent_id: z
        .string()
        .min(1)
        .nullable()
        .optional()
        .describe(
          'Optional folder node id (from get_tree_structure) that receives a new geometry node; null or omitted places it at the tree root (valid even when get_tree_structure returns isEmpty: true / roots: [], which is an empty tree, not an error). Ignored when node_id is supplied.',
        ),
      node_id: z
        .string()
        .min(1)
        .optional()
        .describe(
          'Optional existing geometry node id to update in place (re-evaluating its script) instead of creating a new node.',
        ),
    })
    .strict(),
  outputSchema: NODE_TOOL_OUTPUT_SCHEMA,
};

const RUN_SMLIB_SCRIPT = {
  name: 'run_smlib_script',
  title: 'Create SMLib script node',
  description: `Create a geometry node in the running mcl-web-client CAD application from an SMLib JavaScript script. The script receives the "smlib" namespace (Box, Cylinder, Sphere, Part.fuse/cut/intersect, sketches, fillets, exporters, …) alongside "oc" and "mcl", and must return [{ name, shape }] (a single { name, shape } is also accepted), where shape is an SMLib Part/Shell/Sketch/Face or an OCCT TopoDS_* object. SMLib results are converted to exact BREP and then follow the normal body pipeline. Optional parent_id places a new node inside an existing folder (omit/null = root; an empty get_tree_structure result with isEmpty: true / roots: [] is valid, not an error, so simply omit parent_id or pass null to add at the root); optional node_id re-evaluates an existing geometry node's script in place and selects it. The browser tab of this application must be open.`,
  inputSchema: z
    .object({
      name: z.string().min(1).describe('Geometry-tree node name.'),
      script: z
        .string()
        .min(1)
        .describe(
          'JavaScript executed with "smlib", "oc" and "mcl" in scope. Return [{ name, shape }], for example: return [{ name: "Plate", shape: smlib.Box(80, 60, 10) }];',
        ),
      parent_id: z
        .string()
        .min(1)
        .nullable()
        .optional()
        .describe(
          'Optional folder node id (from get_tree_structure) that receives a new geometry node; null or omitted places it at the tree root (valid even when get_tree_structure returns isEmpty: true / roots: [], which is an empty tree, not an error). Ignored when node_id is supplied.',
        ),
      node_id: z
        .string()
        .min(1)
        .optional()
        .describe(
          'Optional existing geometry node id to update in place (re-evaluating its script) instead of creating a new node.',
        ),
    })
    .strict(),
  outputSchema: NODE_TOOL_OUTPUT_SCHEMA,
};

const THREE_SCENE_VIEW_NAMES = [
  'front',
  'back',
  'left',
  'right',
  'top',
  'bottom',
  'iso',
];
const THREE_SCENE_VIEW_SCHEMA = z.enum(THREE_SCENE_VIEW_NAMES);
const THREE_SCENE_OUTPUT_VIEW_NAMES = [...THREE_SCENE_VIEW_NAMES, 'quad'];

const THREE_SCENE_IMAGE_SCHEMA = z
  .object({
    view: z.enum(THREE_SCENE_OUTPUT_VIEW_NAMES),
    name: z.string(),
    mimeType: z.literal('image/png'),
    width: z.number(),
    height: z.number(),
    /** Inline mode */
    encoding: z.literal('base64').optional(),
    data: z.string().optional(),
    /** File mode */
    path: z.string().optional(),
    bytes: z.number().optional(),
  })
  .passthrough();

const LOAD_THREE_SCENE_OUTPUT_SCHEMA = z
  .object({
    loaded: z.literal(true),
    nodeId: z.string(),
    name: z.string(),
    objectCount: z.number(),
    meshCount: z.number(),
    lightCount: z.number(),
    ignoredCameraCount: z.number(),
    ignoredBackground: z.boolean(),
    ignoredFog: z.boolean(),
    ignoredEnvironment: z.boolean(),
    scale: z.number(),
    upAxis: z.enum(['y', 'z']),
    warnings: z.array(z.string()),
    layout: z.enum(['views', 'quad']),
    size: z.number(),
    mode: z.enum(['inline', 'file']),
    directory: z.string().optional(),
    images: z.array(THREE_SCENE_IMAGE_SCHEMA),
  })
  .strict();

const LOAD_THREE_SCENE = {
  name: 'load_three_scene',
  title: 'Create ThreeScene reference node',
  description: `Create a ThreeScene reference node in the running mcl-web-client CAD application from a three.js THREE.Scene generator. Pass the JavaScript source (file content, not a path) of a function named createScene() that builds and returns a THREE.Scene. The node stores your script verbatim in the geometry tree; the browser executes it with the application's own THREE namespace, moves the scene's children into a reference THREE.Group and renders that Group in the existing Viewer using the same camera, controls, WebGLRenderer and depth buffer as the OCCT models. The new node is selected and can be edited, copied, hidden, deleted, saved to the workspace or persisted across reloads like other tree nodes. Optional parent_id places a new node inside an existing folder (omit/null = root; an empty get_tree_structure result with isEmpty: true / roots: [] is valid, not an error, so simply omit parent_id or pass null to add at the root); optional node_id updates an existing ThreeScene node's script/scale/up-axis in place and selects it. The browser tab of this application must be open.

SCENE GENERATOR REQUIREMENTS (the code you pass is expected to be a Three.js scene generator and should follow these exactly):
- Define only one entry function createScene() that returns a THREE.Scene object (not a Mesh, Group, array or Promise).
- Use official built-in three.js objects only. Do not use GLTFLoader, OBJLoader or any external model/texture loader, do not import modules, and do not load external resources. Use only BoxGeometry, SphereGeometry, CylinderGeometry, MeshBasicMaterial / MeshStandardMaterial, AmbientLight and DirectionalLight for geometry, materials and lights; THREE.Group is allowed for hierarchies.
- Multiple objects and nested THREE.Group hierarchies are supported.
- You may set scene.background, scene.fog or scene.environment in the generator, but they are NOT transferred: the CAD viewport keeps its own background, environment lighting and has no fog.
- Do not write a render loop, do not call requestAnimationFrame/setTimeout/setInterval, do not write HTML or touch the DOM, and do not load external resources. The host Viewer drives rendering. For simple animation, attach a callback to scene.userData.update = (deltaSeconds, elapsedSeconds) => { ... } or an AnimationMixer to scene.userData.animationMixer; the Viewer calls it on every frame after migration.
- The code must be directly executable JavaScript with concise comments.

WHAT HAPPENS AFTER LOADING:
- The source Scene's children are removed from that Scene (an Object3D has one parent) and added to a reference THREE.Group inside the Viewer's three.js scene. Source cameras are skipped; the source background, fog, environment, cameras, controls and any external render loop do not transfer. The node stores the original script, scale and up-axis metadata.
- Coordinate adaptation: scenes are treated as Y-up by default; the reference root is rotated +90 degrees about X so source Y becomes CAD Z (Z-up). Pass up_axis: "z" to keep a Z-up scene. All coordinates are multiplied by scale (default 1, so 1 scene unit = 1 mm by convention); pass scale: 1000 for meter-based scenes or any factor needed to match the CAD units.
- Lights in the migrated children stay in the shared scene and also illuminate CAD bodies whose materials respond to lights. Reference materials receive the Viewer's PMREM environment, ACES tone mapping and global section clipping planes.
- Reference objects share orbit/pan/zoom, depth testing and occlusion with OCCT bodies, are forced onto layer 0 and participate in tree visibility/folder cascade, node opacity, node section clipping, selection, copy/paste, undo/redo, workspace save and local persistence. In the viewport the whole reference node can be hovered and selected (click, Ctrl/Shift-click to add/toggle, Shift-drag box selection) with a highlight box; the selection stays in sync with the geometry-tree node and the selected node can be deleted, hidden or edited like any other tree node. They are display-only for CAD: they are not OCCT bodies, do not appear in the primitive list, do not expose OCCT topology picking and do not participate in STEP/BREP/IGES/STL export or engineering drawings. Transparency, depthWrite and renderOrder stay as authored.
- A later load_three_scene call creates another ThreeScene reference node rather than replacing the previous one; each node can be hidden or deleted independently. Deleting a node disposes its geometries, materials and textures. Invalid scripts return an error and create no node; existing nodes stay intact.

IMAGE FEEDBACK:
- By default the tool returns PNG snapshots of the visible scene (the new reference scene together with currently visible CAD bodies) so you can inspect the result and iterate. "layout": "views" returns one PNG per requested view; "layout": "quad" returns one shared-scale 2x2 PNG (front top-left, left top-right, top bottom-left, isometric bottom-right). Views: front, back, left, right, top, bottom, iso; default ["iso"]; size 256-2048 (default 1024, per tile for quad). Set "snapshots": false to skip image capture.
- Inline mode (default) returns the PNGs in structuredContent.images as base64 "data" and also attaches them as MCP image content blocks. With "save_dir" the server writes uniquely named PNG files and returns file path/bytes metadata instead (only useful when caller and server share the filesystem). Optional "name" sets the node name and snapshot base name.

Example input script:
function createScene() {
  const scene = new THREE.Scene();
  const light = new THREE.DirectionalLight(0xffffff, 1);
  light.position.set(5, 10, 7);
  scene.add(light);
  scene.add(new THREE.AmbientLight(0x404040));
  const box = new THREE.Mesh(
    new THREE.BoxGeometry(2, 2, 2),
    new THREE.MeshStandardMaterial({ color: 0x3388ff })
  );
  box.position.set(0, 1, 0);
  scene.add(box);
  return scene;
}`,
  inputSchema: z
    .object({
      script: z
        .string()
        .min(1)
        .describe(
          'JavaScript source of function createScene() returning a THREE.Scene object. Pass the code itself, not a file path. Only official built-in three.js objects should be used (BoxGeometry, SphereGeometry, CylinderGeometry, MeshBasicMaterial/MeshStandardMaterial, AmbientLight, DirectionalLight, Group); no loaders, imports, DOM, external resources or render loops.',
        ),
      name: z
        .string()
        .min(1)
        .optional()
        .describe(
          'Optional ThreeScene reference node name (also the snapshot base name). Defaults to a localized "ThreeScene reference" name.',
        ),
      scale: z
        .number()
        .positive()
        .optional()
        .default(1)
        .describe(
          'Uniform scale for the reference root. Default 1 treats one scene unit as one millimetre; use 1000 for meter-based scenes.',
        ),
      up_axis: z
        .enum(['y', 'z'])
        .optional()
        .default('y')
        .describe(
          'Source up axis. "y" (default) rotates Y-up scenes onto the CAD Z-up world; "z" leaves a Z-up scene unrotated.',
        ),
      snapshots: z
        .boolean()
        .optional()
        .default(true)
        .describe('Return PNG snapshots of the visible scene. Default true.'),
      layout: z
        .enum(['views', 'quad'])
        .optional()
        .default('views')
        .describe(
          'Snapshot layout: views = one PNG per requested view; quad = one shared-scale 2x2 PNG (front top-left, left top-right, top bottom-left, iso bottom-right).',
        ),
      views: z
        .array(THREE_SCENE_VIEW_SCHEMA)
        .min(1)
        .max(THREE_SCENE_VIEW_NAMES.length)
        .optional()
        .default(['iso'])
        .describe(
          'Snapshot views in "views" layout: front, back, left, right, top, bottom, iso. Default ["iso"]. Ignored by "quad".',
        ),
      size: z
        .number()
        .int()
        .min(256)
        .max(2048)
        .optional()
        .default(1024)
        .describe('Snapshot PNG size in pixels (256-2048). Default 1024; per tile for quad.'),
      save_dir: z
        .string()
        .min(1)
        .optional()
        .describe(
          'Server-local output directory for snapshots. When set, PNG files are written there and only file metadata is returned. Relative paths resolve against the MCP server process working directory; generated files never overwrite existing files. Omit for inline base64 data and image content blocks.',
        ),
      parent_id: z
        .string()
        .min(1)
        .nullable()
        .optional()
        .describe(
          'Optional folder node id (from get_tree_structure) that receives a new ThreeScene node; null or omitted places it at the tree root (valid even when get_tree_structure returns isEmpty: true / roots: [], which is an empty tree, not an error). Ignored when node_id is supplied.',
        ),
      node_id: z
        .string()
        .min(1)
        .optional()
        .describe(
          'Optional existing ThreeScene node id to update in place (replacing its script/scale/up-axis) instead of creating a new node.',
        ),
    })
    .strict(),
  outputSchema: LOAD_THREE_SCENE_OUTPUT_SCHEMA,
};

const REF_MODEL_FORMATS = [
  'gltf',
  'glb',
  'obj',
  'ply',
  '3mf',
  'fbx',
  '3dm',
  'usd',
  'usda',
  'usdc',
  'usdz',
  'dae',
];

const REF_MODEL_ANIMATION_SCHEMA = z
  .object({
    hasAnimations: z.boolean(),
    clips: z.array(
      z.object({
        name: z.string(),
        duration: z.number(),
        tracks: z.number(),
      }),
    ),
    activeClipIndex: z.number(),
    activeClipName: z.string(),
    duration: z.number(),
    currentTime: z.number(),
    playing: z.boolean(),
    speed: z.number(),
    loop: z.boolean(),
  })
  .strict();

const LOAD_REF_MODEL_OUTPUT_SCHEMA = z
  .object({
    loaded: z.literal(true),
    nodeId: z.string(),
    name: z.string(),
    format: z.enum(REF_MODEL_FORMATS),
    fileName: z.string(),
    fileSize: z.number(),
    objectCount: z.number(),
    meshCount: z.number(),
    lightCount: z.number(),
    ignoredCameraCount: z.number(),
    ignoredBackground: z.boolean(),
    ignoredFog: z.boolean(),
    ignoredEnvironment: z.boolean(),
    scale: z.number(),
    upAxis: z.enum(['y', 'z']),
    animation: REF_MODEL_ANIMATION_SCHEMA,
    warnings: z.array(z.string()),
    layout: z.enum(['views', 'quad']),
    size: z.number(),
    mode: z.enum(['inline', 'file']),
    directory: z.string().optional(),
    images: z.array(THREE_SCENE_IMAGE_SCHEMA),
  })
  .strict();

const LOAD_REF_MODEL = {
  name: 'load_ref_model',
  title: 'Create reference model node',
  description: `Create a reference model node (three-model) in the running mcl-web-client CAD application from a static 3D model file, using the three.js loader ecosystem. The node stores the self-contained model file and renders it as a display-only THREE.Group in the existing Viewer; it never calls OCCT, never becomes an OCCT body and never enters the primitive list, OCCT topology picking, STEP/BREP/IGES/STL export or engineering drawings. Optional parent_id places a new node inside an existing folder (omit/null = root; an empty get_tree_structure result with isEmpty: true / roots: [] is valid, not an error, so simply omit parent_id or pass null to add at the root); optional node_id replaces an existing three-model node's file in place and selects it. The whole reference node can be hovered and selected in the viewport (click, Ctrl/Shift-click to add/toggle, Shift-drag box selection) with a highlight box, and the selection stays in sync with the geometry-tree node. The browser tab of this application must be open.

SUPPORTED FORMATS: glTF / GLB (.gltf, .glb), Wavefront OBJ (.obj), PLY (.ply), 3MF (.3mf), FBX (.fbx), Rhino 3DM (.3dm), Pixar USD / USDZ (.usd, .usda, .usdc, .usdz) and Collada DAE (.dae).

ANIMATIONS: GLB / glTF animation clips are fully supported and play automatically by default (first clip, loop on, speed 1). Pass the optional "animation" object ({ clip?, clipIndex?, autoplay?, loop?, speed? }) to select the initial clip by name or zero-based index (clipIndex also handles unnamed or duplicate clips), start paused (autoplay: false), disable looping or set speed 0.01-10. The inspector exposes clip selection, play/pause, restart, loop, speed and timeline controls; clip/clipIndex/loop/speed are persisted in the node script (undo/redo, workspace/scene save and reload), while play/pause and timeline position are view-only. Animated transforms, skinned meshes and morph targets update bounds, selection highlight, viewport picking, Fit View, dynamic triangle-mode overlays and snapshots at the current pose; animated models keep the normal reference-node behaviour for visibility, opacity, display modes, section clipping and disposal. Other formats (OBJ/PLY/3MF/FBX/3DM/USD/USDZ/DAE) are imported as static models; FBX and Collada animation clips are ignored.

INPUT: "name" is the model/file name; a recognised extension selects the format and is stripped from the geometry-tree node name. "content" is the file content itself (never a file path): pass raw UTF-8 text for text-based files (glTF JSON, OBJ, Collada DAE, ASCII PLY, USDA/USD text) or standard base64 for binary files (GLB, 3MF, FBX, 3DM, USDC, USDZ, binary PLY). A data:...;base64 URL is accepted, and base64 is also accepted for text formats. If "name" has no extension, pass the optional "format" argument or let the content be sniffed.

MODEL FILES SHOULD BE SELF-CONTAINED (GLB, USDZ, 3MF, or glTF/Collada with embedded resources). Missing external image textures are replaced by a transparent placeholder; other external dependencies such as a separate glTF .bin buffer are rejected with an error instead of being fetched from the network.

COORDINATES AND NODE BEHAVIOUR: sources are treated as Y-up by default and rotated +90 degrees about X onto the CAD Z-up world; 3DM files default to Z-up. Use "up_axis" ("y"|"z") to override and "scale" (default 1, 1 scene unit = 1 mm) to resize. The new node is selected and works like other reference nodes: viewport hover/selection of the whole node (with highlight box, synced to the geometry tree), visibility and folder cascade, opacity, node section clipping, copy/cut/paste, undo/redo, local persistence, workspace save/load, model snapshots and source download (original model file). A later call creates another node rather than replacing the previous one. Deleting or replacing a node disposes its geometries, materials and textures. Invalid content returns an error and creates no node.

IMAGE FEEDBACK: by default returns PNG snapshots of the visible scene (the new reference model together with currently visible CAD bodies and other reference scenes). "layout": "views" returns one PNG per requested view; "layout": "quad" returns one shared-scale 2x2 PNG (front top-left, left top-right, top bottom-left, isometric bottom-right). Views: front, back, left, right, top, bottom, iso; default ["iso"]; size 256-2048 (default 1024, per tile for quad). Set "snapshots": false to skip image capture. Inline mode returns the PNGs in structuredContent.images as base64 "data" and attaches them as MCP image content blocks; with "save_dir" the server writes uniquely named PNG files there and returns file path/bytes metadata instead (only useful when caller and server share the filesystem).`,
  inputSchema: z
    .object({
      name: z
        .string()
        .min(1)
        .describe(
          'Model/file name, used for the geometry-tree node name and as a format hint. A supported extension such as "part.glb" selects the format and is stripped from the node name; add an extension or pass "format" when the content is ambiguous.',
        ),
      content: z
        .string()
        .min(1)
        .describe(
          'Model file content, not a file path: raw text for glTF JSON/OBJ/DAE/ASCII PLY/USDA, or base64-encoded bytes for binary formats (GLB/3MF/FBX/3DM/USDC/USDZ/binary PLY). data:...;base64 URLs are accepted; base64 is accepted for any format.',
        ),
      format: z
        .enum(REF_MODEL_FORMATS)
        .optional()
        .describe(
          'Optional explicit model format when "name" has no supported extension: gltf, glb, obj, ply, 3mf, fbx, 3dm, usd, usda, usdc, usdz or dae.',
        ),
      scale: z
        .number()
        .positive()
        .optional()
        .default(1)
        .describe(
          'Uniform scale for the reference root. Default 1 treats one model unit as one millimetre.',
        ),
      up_axis: z
        .enum(['y', 'z'])
        .optional()
        .describe(
          'Source up axis. Omit to use the loader convention: "z" for 3dm files and "y" (rotated +90 degrees about X onto CAD Z-up) for other formats.',
        ),
      animation: z
        .object({
          clip: z
            .string()
            .optional()
            .describe('Clip name to start with; empty/omitted uses clipIndex or the first clip.'),
          clipIndex: z
            .number()
            .int()
            .min(0)
            .optional()
            .describe('Zero-based clip index (handles unnamed or duplicate glTF clip names).'),
          autoplay: z
            .boolean()
            .optional()
            .describe('Start playing immediately. Default true; pass false for a paused initial pose.'),
          loop: z
            .boolean()
            .optional()
            .describe('Repeat the active clip at the end. Default true.'),
          speed: z
            .number()
            .positive()
            .optional()
            .describe('Playback speed multiplier (clamped to 0.01-10). Default 1.'),
        })
        .strict()
        .optional()
        .describe(
          'Initial GLB/glTF animation playback settings. Ignored for formats without animation clips. Clip, loop and speed are stored in the node script; snapshots capture the current pose.',
        ),
      snapshots: z
        .boolean()
        .optional()
        .default(true)
        .describe('Return PNG snapshots of the visible scene. Default true.'),
      layout: z
        .enum(['views', 'quad'])
        .optional()
        .default('views')
        .describe(
          'Snapshot layout: views = one PNG per requested view; quad = one shared-scale 2x2 PNG (front top-left, left top-right, top bottom-left, iso bottom-right).',
        ),
      views: z
        .array(THREE_SCENE_VIEW_SCHEMA)
        .min(1)
        .max(THREE_SCENE_VIEW_NAMES.length)
        .optional()
        .default(['iso'])
        .describe(
          'Snapshot views in "views" layout: front, back, left, right, top, bottom, iso. Default ["iso"]. Ignored by "quad".',
        ),
      size: z
        .number()
        .int()
        .min(256)
        .max(2048)
        .optional()
        .default(1024)
        .describe('Snapshot PNG size in pixels (256-2048). Default 1024; per tile for quad.'),
      save_dir: z
        .string()
        .min(1)
        .optional()
        .describe(
          'Server-local output directory for snapshots. When set, PNG files are written there and only file metadata is returned. Relative paths resolve against the MCP server process working directory; generated files never overwrite existing files. Omit for inline base64 data and image content blocks.',
        ),
      parent_id: z
        .string()
        .min(1)
        .nullable()
        .optional()
        .describe(
          'Optional folder node id (from get_tree_structure) that receives a new reference model node; null or omitted places it at the tree root (valid even when get_tree_structure returns isEmpty: true / roots: [], which is an empty tree, not an error). Ignored when node_id is supplied.',
        ),
      node_id: z
        .string()
        .min(1)
        .optional()
        .describe(
          'Optional existing three-model node id to update in place (replacing its model file) instead of creating a new node.',
        ),
    })
    .strict(),
  outputSchema: LOAD_REF_MODEL_OUTPUT_SCHEMA,
};

const VTK_MODEL_FORMATS = ['vtp', 'vtu', 'vts', 'vti', 'vtr', 'vtm'];

const LOAD_VTK_MODEL_OUTPUT_SCHEMA = z
  .object({
    loaded: z.literal(true),
    nodeId: z.string(),
    name: z.string(),
    format: z.enum(VTK_MODEL_FORMATS),
    fileName: z.string(),
    fileSize: z.number(),
    objectCount: z.number(),
    meshCount: z.number(),
    lightCount: z.number(),
    ignoredCameraCount: z.number(),
    ignoredBackground: z.boolean(),
    ignoredFog: z.boolean(),
    ignoredEnvironment: z.boolean(),
    scale: z.number(),
    upAxis: z.enum(['y', 'z']),
    warnings: z.array(z.string()),
    layout: z.enum(['views', 'quad']),
    size: z.number(),
    mode: z.enum(['inline', 'file']),
    directory: z.string().optional(),
    images: z.array(THREE_SCENE_IMAGE_SCHEMA),
  })
  .strict();

const LOAD_VTK_MODEL = {
  name: 'load_vtk_model',
  title: 'Create VTK reference model node',
  description: `Create a VTK reference model node (vtk-model) in the running mcl-web-client CAD application from a VTK XML file. The file is parsed by the project's VTK XML parser (used alongside the VTK.wasm viewer) and converted into plain three.js geometry rendered as a display-only reference group in the existing Viewer; it never calls OCCT, never becomes an OCCT body and never enters the primitive list, OCCT topology picking, STEP/BREP/IGES/STL export or engineering drawings. The whole reference node can be hovered and selected in the viewport (click, Ctrl/Shift-click to add/toggle, Shift-drag box selection) with a highlight box, and supports the Viewer solid/wireframe/triangles/no-edges display modes.

SUPPORTED FORMATS: VTP (PolyData), VTU (UnstructuredGrid), VTS (StructuredGrid), VTI (ImageData), VTR (RectilinearGrid) and VTM (MultiBlockDataSet). VTK XML arrays must be ASCII (binary/base64-encoded arrays are rejected by the parser). A VTM file may contain inline datasets or reference companion files by relative/name attribute; pass those companion files through the optional "resources" array, each with name, content and optional format. The main file and every resource may be raw XML text or base64-encoded bytes; a data:...;base64 URL is accepted.

INPUT: "name" is the model/file name; a recognised .vtp/.vtu/.vts/.vti/.vtr/.vtm extension selects the format and is stripped from the geometry-tree node name. "content" is the file content itself (not a path). If "name" has no extension, pass "format" or let the <VTKFile type="..."> declaration be sniffed.

COORDINATES AND NODE BEHAVIOUR: VTK coordinates are kept unrotated by default (up_axis defaults to "z"); pass up_axis: "y" to rotate Y-up data +90 degrees about X onto CAD Z-up, and scale (default 1, 1 data unit = 1 mm) to resize. Optional parent_id places a new node inside an existing folder (omit/null = root; an empty get_tree_structure result with isEmpty: true / roots: [] is valid, not an error, so simply omit parent_id or pass null to add at the root); optional node_id replaces an existing vtk-model node's file in place and selects it. The node supports visibility/folder cascade, opacity, node section clipping, copy/cut/paste, undo/redo, local persistence, workspace/scene save-load, model snapshots and source download (original VTK file). Invalid files or missing VTM companion resources return an error and create no node.

IMAGE FEEDBACK: by default returns PNG snapshots of the visible scene in the same inline/file modes as load_ref_model: layout "views" (one PNG per requested view) or "quad" (one shared-scale 2x2 PNG: front top-left, left top-right, top bottom-left, isometric bottom-right); views default ["iso"]; size 256-2048 default 1024; snapshots: false skips image capture; save_dir writes uniquely named PNG files on the server and returns file metadata.`,
  inputSchema: z
    .object({
      name: z
        .string()
        .min(1)
        .describe(
          'Model/file name used for the geometry-tree node name and as a format hint. A supported extension such as "flow.vtp" selects the format and is stripped from the node name.',
        ),
      content: z
        .string()
        .min(1)
        .describe(
          'VTK XML file content, not a file path: raw XML text or base64-encoded file bytes; data:...;base64 URLs are accepted.',
        ),
      format: z
        .enum(VTK_MODEL_FORMATS)
        .optional()
        .describe('Optional explicit VTK format when "name" has no supported extension: vtp, vtu, vts, vti, vtr or vtm.'),
      resources: z
        .array(
          z
            .object({
              name: z
                .string()
                .min(1)
                .describe('Companion file name or relative path referenced by a VTM file.'),
              content: z
                .string()
                .min(1)
                .describe('Companion file content: raw XML text or base64-encoded bytes.'),
              format: z
                .enum(VTK_MODEL_FORMATS)
                .optional()
                .describe('Optional explicit companion format; inferred from the extension or XML declaration otherwise.'),
            })
            .strict(),
        )
        .optional()
        .describe(
          'Optional companion datasets for a VTM multiblock file (external .vtp/.vtu/.vts/.vti/.vtr/.vtm files); each entry is bundled into the node script.',
        ),
      scale: z
        .number()
        .positive()
        .optional()
        .default(1)
        .describe('Uniform scale for the reference root. Default 1 treats one VTK unit as one millimetre.'),
      up_axis: z
        .enum(['y', 'z'])
        .optional()
        .describe(
          'Source up axis. Defaults to "z" (VTK coordinates kept as-is); pass "y" to rotate Y-up data +90 degrees about X onto CAD Z-up.',
        ),
      snapshots: z
        .boolean()
        .optional()
        .default(true)
        .describe('Return PNG snapshots of the visible scene. Default true.'),
      layout: z
        .enum(['views', 'quad'])
        .optional()
        .default('views')
        .describe(
          'Snapshot layout: views = one PNG per requested view; quad = one shared-scale 2x2 PNG (front top-left, left top-right, top bottom-left, iso bottom-right).',
        ),
      views: z
        .array(THREE_SCENE_VIEW_SCHEMA)
        .min(1)
        .max(THREE_SCENE_VIEW_NAMES.length)
        .optional()
        .default(['iso'])
        .describe(
          'Snapshot views in "views" layout: front, back, left, right, top, bottom, iso. Default ["iso"]. Ignored by "quad".',
        ),
      size: z
        .number()
        .int()
        .min(256)
        .max(2048)
        .optional()
        .default(1024)
        .describe('Snapshot PNG size in pixels (256-2048). Default 1024; per tile for quad.'),
      save_dir: z
        .string()
        .min(1)
        .optional()
        .describe(
          'Server-local output directory for snapshots. When set, PNG files are written there and only file metadata is returned. Relative paths resolve against the MCP server process working directory; generated files never overwrite existing files. Omit for inline base64 data and image content blocks.',
        ),
      parent_id: z
        .string()
        .min(1)
        .nullable()
        .optional()
        .describe(
          'Optional folder node id (from get_tree_structure) that receives a new vtk-model node; null or omitted places it at the tree root (valid even when get_tree_structure returns isEmpty: true / roots: [], which is an empty tree, not an error). Ignored when node_id is supplied.',
        ),
      node_id: z
        .string()
        .min(1)
        .optional()
        .describe(
          'Optional existing vtk-model node id to update in place (replacing its VTK file) instead of creating a new node.',
        ),
    })
    .strict(),
  outputSchema: LOAD_VTK_MODEL_OUTPUT_SCHEMA,
};

const TREE_STRUCTURE_NODE_SCHEMA = z
  .object({
    id: z.string(),
    type: z.string(),
    name: z.string(),
    parentId: z.string().nullable(),
    visible: z.boolean(),
    expanded: z.boolean().optional(),
    children: z.array(z.record(z.string(), z.any())),
  })
  .strict();

const GET_TREE_STRUCTURE_OUTPUT_SCHEMA = z
  .object({
    isEmpty: z
      .boolean()
      .describe(
        'True when the geometry tree currently has no nodes at all. A true value is a valid, successful state — NOT an error and NOT a missing result. In that case roots is [] and all counts are 0.',
      ),
    roots: z
      .array(TREE_STRUCTURE_NODE_SCHEMA)
      .describe(
        'Top-level nodes in display order. This is ALWAYS an array: it is [] (empty array) when the geometry tree is empty or only contains nodes not relevant to this view. An empty roots array is valid and is not an error.',
      ),
    totalNodes: z
      .number()
      .describe(
        'Total number of tree nodes (folders plus script/reference nodes). 0 is a valid value for an empty geometry tree.',
      ),
    folderCount: z.number().describe('Number of folder nodes; 0 when the tree is empty.'),
    scriptNodeCount: z
      .number()
      .describe('Number of non-folder script/reference nodes; 0 when the tree is empty.'),
    selectedNodeIds: z
      .array(z.string())
      .describe('Currently selected node ids in order; [] when nothing is selected or the tree is empty.'),
  })
  .strict();

const GET_TREE_STRUCTURE = {
  name: 'get_tree_structure',
  title: 'Get geometry tree structure',
  description: `Return the overall structure of the geometry tree in the running mcl-web-client CAD application as a nested hierarchy. This is a read-only structural view: every node exposes only id, type (folder / geometry / reference / pm / sketch / jsketch / three-scene / three-model), name, parent_id, visible, folder expanded state and children, plus total/folder/script counts and the currently selected node ids. It deliberately does NOT expose node scripts, file/base64 contents, PM documents, BREP data, colours, opacities or body ids. Use the returned folder ids as parent_id when creating folders/nodes, and node ids as node_id/parent_id inputs to the tree and creation tools.

EMPTY TREE (IMPORTANT): an empty geometry tree is a normal, successful state and is NEVER an error. When the tree has no nodes, this tool returns { isEmpty: true, roots: [], totalNodes: 0, folderCount: 0, scriptNodeCount: 0, selectedNodeIds: [] }. roots is always an array (never an object/dictionary); [] and zero counts mean "nothing exists yet", not a failed call. In that situation do not treat the result as missing/error data: create the first item at the root with create_tree_folder or any creation tool using parent_id omitted or null. Only isError/error responses indicate an actual failure.`,
  inputSchema: z.object({}).strict(),
  outputSchema: GET_TREE_STRUCTURE_OUTPUT_SCHEMA,
};

const TREE_NODE_INFO_SCHEMA = z
  .object({
    nodeId: z.string(),
    name: z.string(),
    type: z.string(),
    parentId: z.string().nullable(),
    visible: z.boolean(),
    color: z.string().optional(),
    opacity: z.number().optional(),
    expanded: z.boolean().optional(),
    changed: z.array(z.string()).optional(),
  })
  .strict();

const CREATE_TREE_FOLDER = {
  name: 'create_tree_folder',
  title: 'Create geometry-tree folder',
  description: `Create a folder in the geometry-tree of the running mcl-web-client CAD application. Pass the folder name and optionally the id of an existing folder as parent_id (omit or pass null to create at the tree root). Use get_tree_structure to discover folder ids. If get_tree_structure returns isEmpty: true / roots: [] (a valid empty tree, not an error), omit parent_id or pass null to create the first folder at the root. The new folder is selected, revealed and recorded in undo history.`,
  inputSchema: z
    .object({
      name: z.string().min(1).describe('Folder display name.'),
      parent_id: z
        .string()
        .min(1)
        .nullable()
        .optional()
        .describe(
          'Parent folder node id from get_tree_structure; omit or null to create at the tree root. On an empty tree (isEmpty: true, roots: []) omit it or pass null — that is valid because an empty tree is not an error.',
        ),
    })
    .strict(),
  outputSchema: TREE_NODE_INFO_SCHEMA,
};

const UPDATE_TREE_NODE = {
  name: 'update_tree_node',
  title: 'Update geometry-tree node',
  description: `Edit metadata of an existing geometry-tree node without re-evaluating its script. Supply node_id (from get_tree_structure or a creation tool) and at least one of: name (rename), visible (show/hide; folder visibility cascades to descendants), color (#RRGGBB or #RGB hex, script nodes only), opacity (0..1, script nodes only) or expanded (folders only). The change is recorded in undo history and returns the resulting node metadata plus the changed field names. Empty-tree note: get_tree_structure returning isEmpty: true / roots: [] is a valid empty tree, not an error; there are simply no node ids to update until a folder or node is created at the root.`,
  inputSchema: z
    .object({
      node_id: z.string().min(1).describe('Geometry-tree node id to update.'),
      name: z.string().min(1).optional().describe('New display name.'),
      color: z
        .string()
        .min(1)
        .optional()
        .describe('New node colour as #RRGGBB or #RGB hex (script nodes only).'),
      opacity: z
        .number()
        .min(0)
        .max(1)
        .optional()
        .describe('New surface opacity 0..1 (script nodes only).'),
      visible: z.boolean().optional().describe('Node visibility; folders cascade to descendants.'),
      expanded: z.boolean().optional().describe('Folder expanded state (folders only).'),
    })
    .strict(),
  outputSchema: TREE_NODE_INFO_SCHEMA,
};

const DELETE_TREE_NODES = {
  name: 'delete_tree_nodes',
  title: 'Delete geometry-tree nodes',
  description: `Delete one or more geometry-tree nodes by id. Folders are deleted recursively with all descendants; script nodes remove their bodies/reference resources as usual. The deletion is recorded as one undo-history entry and reports every removed node (including descendants of deleted folders). Empty-tree note: get_tree_structure returning isEmpty: true / roots: [] is a valid empty tree, not an error; there is nothing to delete in that state.`,
  inputSchema: z
    .object({
      node_ids: z
        .array(z.string().min(1))
        .min(1)
        .describe('Ids of the nodes (or folders) to delete.'),
    })
    .strict(),
  outputSchema: z
    .object({
      deleted: z.array(
        z
          .object({ id: z.string(), name: z.string(), type: z.string() })
          .strict(),
      ),
      deletedCount: z.number(),
    })
    .strict(),
};

const MOVE_TREE_NODE = {
  name: 'move_tree_node',
  title: 'Move geometry-tree node',
  description: `Move an existing node or folder to another folder (or the tree root). Supply node_id and parent_id (null for the root). Rejects non-folder targets and moves of a folder into itself or one of its descendants. The move is recorded in undo history. Empty-tree note: get_tree_structure returning isEmpty: true / roots: [] is a valid empty tree, not an error; parent_id null (the tree root) is still a valid move target once a node or folder exists.`,
  inputSchema: z
    .object({
      node_id: z.string().min(1).describe('Node or folder id to move.'),
      parent_id: z
        .string()
        .min(1)
        .nullable()
        .describe('Target folder node id, or null for the tree root.'),
    })
    .strict(),
  outputSchema: z
    .object({
      nodeId: z.string(),
      parentId: z.string().nullable(),
      moved: z.boolean(),
    })
    .strict(),
};

const PM_SNAPSHOT_VIEW_NAMES = [
  'front',
  'back',
  'left',
  'right',
  'top',
  'bottom',
  'iso',
];
const PM_SNAPSHOT_VIEW_SCHEMA = z.enum(PM_SNAPSHOT_VIEW_NAMES);
const PM_SNAPSHOT_OUTPUT_VIEW_NAMES = [...PM_SNAPSHOT_VIEW_NAMES, 'quad'];
const PM_DRAWING_VIEW_NAMES = [
  'front',
  'back',
  'left',
  'right',
  'top',
  'bottom',
];
const PM_DRAWING_FORMATS = ['svg', 'dxf'];
const PM_MODEL_FILE_FORMATS = ['brep', 'step', 'iges', 'stl'];

const PM_SNAPSHOT_IMAGE_SCHEMA = z
  .object({
    view: z.enum(PM_SNAPSHOT_OUTPUT_VIEW_NAMES),
    name: z.string(),
    mimeType: z.literal('image/png'),
    width: z.number(),
    height: z.number(),
    /** Inline mode */
    encoding: z.literal('base64').optional(),
    data: z.string().optional(),
    /** File mode */
    path: z.string().optional(),
    bytes: z.number().optional(),
  })
  .passthrough();

const PM_OUTPUT_FILE_SCHEMA = z
  .object({
    format: z.string(),
    name: z.string(),
    mimeType: z.string(),
    /** Inline mode */
    encoding: z.literal('base64').optional(),
    data: z.string().optional(),
    /** File mode */
    path: z.string().optional(),
    bytes: z.number().optional(),
  })
  .passthrough();

const PM_DRAWING_SETTINGS_SCHEMA = z
  .object({
    formats: z
      .array(z.enum(PM_DRAWING_FORMATS))
      .min(1)
      .optional()
      .default(['svg'])
      .describe('Engineering-drawing output formats. Default ["svg"].'),
    views: z
      .array(z.enum(PM_DRAWING_VIEW_NAMES))
      .min(1)
      .optional()
      .default(['front', 'top', 'left'])
      .describe('Drawing views (front/back/left/right/top/bottom). Default front/top/left.'),
    projection: z
      .enum(['first-angle', 'third-angle'])
      .optional()
      .default('first-angle')
      .describe('First-angle (ISO) or third-angle (ASME) projection.'),
    hidden: z.boolean().optional().default(true).describe('Include hidden lines.'),
    tangentEdges: z
      .boolean()
      .optional()
      .default(false)
      .describe('Include tangent/fillet edges.'),
    gap: z
      .number()
      .min(0)
      .nullable()
      .optional()
      .describe('Space between views in model units; null/omitted lets SMLib decide.'),
  })
  .strict();

const PM_SNAPSHOT_OUTPUT_SCHEMA = z
  .object({
    name: z.string(),
    mode: z.enum(['inline', 'file']),
    layout: z.enum(['views', 'quad']),
    size: z.number(),
    bodyCount: z.number(),
    primitiveCount: z.number(),
    elapsedMs: z.number(),
    directory: z.string().optional(),
    images: z.array(PM_SNAPSHOT_IMAGE_SCHEMA),
    drawings: z.array(PM_OUTPUT_FILE_SCHEMA),
    files: z.array(PM_OUTPUT_FILE_SCHEMA),
  })
  .strict();

const PM_SNAPSHOT = {
  name: 'pm_snapshot',
  title: 'Render PM snapshots, drawings and model files',
  description: `Evaluate a PM (parametric model) JSON document without creating a node, body, selection or history entry, and return one or more of three output groups:

1. PNG SNAPSHOTS (default): UI-free renders of the evaluated primitives. "layout": "views" returns one PNG per requested view; "layout": "quad" returns one shared-scale 2×2 PNG (front top-left, left top-right, top bottom-left, isometric bottom-right). Views: front, back, left, right, top, bottom, iso; default ["iso"]; size 256–2048 (default 1024, per tile for quad).
2. ENGINEERING DRAWINGS (optional): set "drawing" to generate SMLib drawingViews output. Choose "formats" (["svg"] default, "dxf" or both), "views" (front/back/left/right/top/bottom, default front/top/left), "projection" (first-angle default or third-angle), "hidden" (default true), "tangentEdges" (default false) and optional "gap".
3. MODEL FILES (optional): set "model_files" to any of "brep", "step", "iges" and "stl". Each selected format is returned as one file of the evaluated model.

The "script" argument has the same accepted formats as run_pm_script: a full FeatureCollection document, or a lite PM document whose root node has type/features/group/coordinates/parameters. Lite documents are converted automatically.

Set "snapshots": false to omit PNG snapshots when only drawings/files are wanted. At least one of snapshots, drawing or model_files must be requested.

OUTPUT MODES:
- Inline (default): structuredContent.images / drawings / files carry the file bytes as base64 in "data" (no data: URL prefix), plus name, mimeType and format/view metadata. Decode each value and write it with its stated name.
- Server file: set "save_dir" (absolute, or relative to the MCP server process working directory). One uniquely named file per image/drawing/model file is written there without overwriting existing files; the response contains mode "file", the resolved "directory", and per-item path/bytes metadata instead of base64. This mode is only useful when caller and server share the filesystem.

Optional "name" sets the base file name; otherwise the PM document's top-level "name" or "pm-snapshot" is used. Service-provided primitive colors are used for snapshots.`,
  inputSchema: z
    .object({
      script: z
        .string()
        .min(1)
        .describe(
          'PM node JSON document content (not a file path): either a full FeatureCollection or a lite PM document. Evaluated once and never added to the geometry tree.',
        ),
      snapshots: z
        .boolean()
        .optional()
        .default(true)
        .describe('Return PNG snapshots. Default true.'),
      layout: z
        .enum(['views', 'quad'])
        .optional()
        .default('views')
        .describe(
          'Snapshot layout: views = one PNG per requested view; quad = one shared-scale 2×2 PNG (front top-left, left top-right, top bottom-left, iso bottom-right).',
        ),
      views: z
        .array(PM_SNAPSHOT_VIEW_SCHEMA)
        .min(1)
        .max(PM_SNAPSHOT_VIEW_NAMES.length)
        .optional()
        .default(['iso'])
        .describe(
          'Snapshot views in "views" layout: front, back, left, right, top, bottom, iso. Default ["iso"]. Ignored by "quad".',
        ),
      size: z
        .number()
        .int()
        .min(256)
        .max(2048)
        .optional()
        .default(1024)
        .describe('Snapshot PNG size in pixels (256–2048). Default 1024; per tile for quad.'),
      drawing: PM_DRAWING_SETTINGS_SCHEMA.optional().describe(
        'Generate engineering drawings (SVG and/or DXF) from the evaluated model.',
      ),
      model_files: z
        .array(z.enum(PM_MODEL_FILE_FORMATS))
        .min(1)
        .optional()
        .describe('Return model files in these formats: brep, step, iges, stl.'),
      name: z
        .string()
        .min(1)
        .optional()
        .describe(
          'Base file name for snapshots/drawings/model files. Defaults to the PM document name or "pm-snapshot".',
        ),
      save_dir: z
        .string()
        .min(1)
        .optional()
        .describe(
          'Server-local output directory. When set, files are written there and only file metadata is returned. Relative paths resolve against the MCP server process working directory; generated file names never overwrite existing files. Omit for inline base64 data.',
        ),
    })
    .strict(),
  outputSchema: PM_SNAPSHOT_OUTPUT_SCHEMA,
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

function sanitizeSnapshotName(value, fallback) {
  const base = String(value ?? '')
    .replace(/\.png$/i, '')
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '_')
    .replace(/^[. ]+|[. ]+$/g, '')
    .trim()
    .slice(0, 120);
  return base || fallback;
}

function sanitizeFileBase(value, fallback) {
  const base = String(value ?? '')
    .replace(/\.[^.]+$/, '')
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '_')
    .replace(/^[. ]+|[. ]+$/g, '')
    .trim()
    .slice(0, 120);
  return base || fallback;
}

function outputExtension(kind, item) {
  if (kind === 'images') return 'png';
  const format = String(item?.format ?? '').toLowerCase();
  const extensions = {
    brep: 'brep',
    step: 'step',
    stp: 'step',
    iges: 'igs',
    igs: 'igs',
    stl: 'stl',
    svg: 'svg',
    dxf: 'dxf',
  };
  if (extensions[format]) return extensions[format];
  const match = /\.([a-z0-9]{1,8})$/i.exec(String(item?.name ?? ''));
  return match ? match[1].toLowerCase() : 'bin';
}

function outputMime(format) {
  const value = String(format ?? '').toLowerCase();
  if (value === 'svg') return 'image/svg+xml';
  if (value === 'dxf') return 'application/dxf';
  if (value === 'step' || value === 'stp') return 'application/step';
  if (value === 'iges' || value === 'igs') return 'model/iges';
  if (value === 'stl') return 'model/stl';
  return 'application/octet-stream';
}

function outputFileExtension(format) {
  const value = String(format ?? '').toLowerCase();
  if (value === 'stp') return 'step';
  if (value === 'igs') return 'igs';
  return outputExtension('files', { format: value });
}

function decodeSnapshotPng(image, index) {
  const data = typeof image?.data === 'string' ? image.data.trim() : '';
  if (!data) {
    throw new Error(`Snapshot image ${index + 1} has no base64 data.`);
  }
  const bytes = Buffer.from(data, 'base64');
  if (
    bytes.length < 8 ||
    bytes[0] !== 0x89 ||
    bytes[1] !== 0x50 ||
    bytes[2] !== 0x4e ||
    bytes[3] !== 0x47
  ) {
    throw new Error(`Snapshot image ${index + 1} is not a valid PNG.`);
  }
  return bytes;
}

function decodeOutputFile(item, index, label) {
  const data = typeof item?.data === 'string' ? item.data.trim() : '';
  if (!data) throw new Error(`${label} ${index + 1} has no base64 data.`);
  const bytes = Buffer.from(data, 'base64');
  if (bytes.length === 0) throw new Error(`${label} ${index + 1} is empty.`);
  return bytes;
}

async function writeUniqueOutput(directory, base, extension, bytes) {
  for (let attempt = 0; attempt < 1000; attempt += 1) {
    const name =
      attempt === 0
        ? `${base}.${extension}`
        : `${base}-${attempt}.${extension}`;
    const candidate = join(directory, name);
    try {
      await writeFile(candidate, bytes, { flag: 'wx' });
      return { name, path: candidate, bytes: bytes.length };
    } catch (error) {
      if (error?.code === 'EEXIST') continue;
      throw error;
    }
  }
  throw new Error(`Could not choose a unique file name for "${base}".`);
}

async function writeOutputFiles(saveDir, output) {
  const directory = resolve(process.cwd(), saveDir);
  await mkdir(directory, { recursive: true });
  const result = { images: [], drawings: [], files: [] };
  const created = [];
  try {
    for (const kind of ['images', 'drawings', 'files']) {
      const items = Array.isArray(output?.[kind]) ? output[kind] : [];
      for (const [index, item] of items.entries()) {
        const isImage = kind === 'images';
        const bytes = isImage
          ? decodeSnapshotPng(item, index)
          : decodeOutputFile(
              item,
              index,
              kind === 'drawings' ? 'Drawing' : 'Model file',
            );
        const extension = outputExtension(kind, item);
        const base = sanitizeFileBase(
          item?.name,
          `${output?.name ?? 'pm-snapshot'}-${kind}-${index + 1}`,
        );
        const target = await writeUniqueOutput(
          directory,
          base,
          extension,
          bytes,
        );
        created.push(target.path);
        if (isImage) {
          result.images.push({
            view: item.view,
            name: target.name,
            mimeType: 'image/png',
            width: item.width,
            height: item.height,
            path: target.path,
            bytes: target.bytes,
          });
        } else {
          result[kind].push({
            format: String(item.format || extension),
            name: target.name,
            mimeType: String(item.mimeType || 'application/octet-stream'),
            path: target.path,
            bytes: target.bytes,
          });
        }
      }
    }
    return { directory, ...result };
  } catch (error) {
    await Promise.all(
      created.map((path) => rm(path, { force: true }).catch(() => {})),
    );
    throw error;
  }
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
        async ({ script, highlight = false, parent_id, node_id }) => {
          try {
            const result = await dispatchToBrowser('run_pm_script', {
              script,
              highlight,
              ...(parent_id !== undefined ? { parent_id } : {}),
              ...(node_id !== undefined ? { node_id } : {}),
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
                    `${node_id ? 'Updated' : 'Created'} PM node "${result.name}" (${result.nodeId}, ${result.bodyCount} bodies). ` +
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
        PM_SNAPSHOT.name,
        {
          title: PM_SNAPSHOT.title,
          description: PM_SNAPSHOT.description,
          inputSchema: PM_SNAPSHOT.inputSchema,
          outputSchema: PM_SNAPSHOT.outputSchema,
          annotations: {
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: false,
            openWorldHint: false,
          },
        },
        async ({
          script,
          snapshots = true,
          layout = 'views',
          views = ['iso'],
          size = 1024,
          drawing,
          model_files,
          name,
          save_dir,
        }) => {
          try {
            if (!snapshots && !drawing && !(model_files && model_files.length)) {
              throw new Error('Request at least one of snapshots, drawing or model_files.');
            }
            const result = await dispatchToBrowser('pm_snapshot', {
              script,
              snapshots,
              layout,
              views,
              size,
              ...(drawing ? { drawing } : {}),
              ...(model_files ? { model_files } : {}),
              ...(name ? { name } : {}),
            });
            const images = Array.isArray(result?.images) ? result.images : [];
            const drawings = Array.isArray(result?.drawings) ? result.drawings : [];
            const files = Array.isArray(result?.files) ? result.files : [];
            if (snapshots && images.length === 0) {
              throw new Error('The CAD application returned no snapshot images.');
            }
            if (drawing && drawings.length === 0) {
              throw new Error('The CAD application returned no engineering drawings.');
            }
            if (model_files && model_files.length > 0 && files.length === 0) {
              throw new Error('The CAD application returned no model files.');
            }
            const snapshot = {
              name: sanitizeSnapshotName(result?.name ?? name, 'pm-snapshot'),
              layout: result?.layout === 'quad' ? 'quad' : layout,
              size:
                typeof result?.size === 'number' && Number.isFinite(result.size)
                  ? result.size
                  : size,
              bodyCount:
                typeof result?.bodyCount === 'number' ? result.bodyCount : 0,
              primitiveCount:
                typeof result?.primitiveCount === 'number'
                  ? result.primitiveCount
                  : 0,
              elapsedMs:
                typeof result?.elapsedMs === 'number' ? result.elapsedMs : 0,
              images,
              drawings,
              files,
            };

            if (save_dir) {
              const saved = await writeOutputFiles(save_dir, snapshot);
              const structured = {
                ...snapshot,
                mode: 'file',
                directory: saved.directory,
                images: saved.images,
                drawings: saved.drawings,
                files: saved.files,
              };
              const savedCount = `${saved.images.length} PNG, ${saved.drawings.length} drawing, ${saved.files.length} model file`;
              return {
                content: [
                  {
                    type: 'text',
                    text:
                      `Rendered PM output "${snapshot.name}" (${snapshot.bodyCount} bodies) without creating a node. ` +
                      `Saved ${savedCount}(s) to ${saved.directory}.`,
                  },
                ],
                structuredContent: structured,
              };
            }

            for (const [index, image] of images.entries()) {
              if (!PM_SNAPSHOT_OUTPUT_VIEW_NAMES.includes(image.view)) {
                throw new Error(
                  `Snapshot image ${index + 1} has unsupported view "${image.view}".`,
                );
              }
              decodeSnapshotPng(image, index);
            }
            const inlineImages = images.map((image) => ({
              view: image.view,
              name: String(image.name || `${snapshot.name}-${image.view}.png`),
              mimeType: 'image/png',
              width: Number(image.width) || snapshot.size,
              height: Number(image.height) || snapshot.size,
              encoding: 'base64',
              data: image.data,
            }));

            const inlineOutputFiles = (items, allowedFormats, label) =>
              items.map((item, index) => {
                const format = String(item?.format ?? '').toLowerCase();
                if (!allowedFormats.includes(format)) {
                  throw new Error(
                    `${label} ${index + 1} has unsupported format "${format}".`,
                  );
                }
                decodeOutputFile(item, index, label);
                return {
                  format,
                  name: String(
                    item.name ||
                      `${snapshot.name}-${label.toLowerCase().replace(/\s+/g, '-')}-${index + 1}.${outputFileExtension(format)}`,
                  ),
                  mimeType: String(item.mimeType || outputMime(format)),
                  encoding: 'base64',
                  data: item.data,
                };
              });
            const inlineDrawings = inlineOutputFiles(
              drawings,
              PM_DRAWING_FORMATS,
              'Drawing',
            );
            const inlineFiles = inlineOutputFiles(
              files,
              PM_MODEL_FILE_FORMATS,
              'Model file',
            );
            const structured = {
              ...snapshot,
              mode: 'inline',
              images: inlineImages,
              drawings: inlineDrawings,
              files: inlineFiles,
            };
            return {
              content: [
                {
                  type: 'text',
                  text:
                    `Rendered PM output "${snapshot.name}" (${snapshot.bodyCount} bodies) without creating a node: ` +
                    `${inlineImages.length} PNG, ${inlineDrawings.length} drawing, ${inlineFiles.length} model file(s). ` +
                    'Decode each data field from base64 according to its declared format/name.',
                },
              ],
              structuredContent: structured,
            };
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            return {
              content: [{ type: 'text', text: `pm_snapshot failed: ${message}` }],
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
        async ({ name, content, parent_id, node_id }) => {
          try {
            const result = await dispatchToBrowser('load_ref_cad_file', {
              name,
              content,
              ...(parent_id !== undefined ? { parent_id } : {}),
              ...(node_id !== undefined ? { node_id } : {}),
            });
            const format = typeof result.format === 'string' ? `, ${result.format}` : '';
            return {
              content: [
                {
                  type: 'text',
                  text: `${node_id ? 'Updated' : 'Created'} reference node "${result.name}" (${result.nodeId}, ${result.bodyCount} bodies${format}).`,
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
        async ({ name, script, parent_id, node_id }) => {
          try {
            const result = await dispatchToBrowser('run_occt_script', {
              name,
              script,
              ...(parent_id !== undefined ? { parent_id } : {}),
              ...(node_id !== undefined ? { node_id } : {}),
            });
            return {
              content: [
                {
                  type: 'text',
                  text: `${node_id ? 'Updated' : 'Created'} OCCT script node "${result.name}" (${result.nodeId}, ${result.bodyCount} bodies).`,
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
        async ({ name, script, parent_id, node_id }) => {
          try {
            const result = await dispatchToBrowser('run_smlib_script', {
              name,
              script,
              ...(parent_id !== undefined ? { parent_id } : {}),
              ...(node_id !== undefined ? { node_id } : {}),
            });
            return {
              content: [
                {
                  type: 'text',
                  text: `${node_id ? 'Updated' : 'Created'} SMLib script node "${result.name}" (${result.nodeId}, ${result.bodyCount} bodies).`,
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

      server.registerTool(
        LOAD_THREE_SCENE.name,
        {
          title: LOAD_THREE_SCENE.title,
          description: LOAD_THREE_SCENE.description,
          inputSchema: LOAD_THREE_SCENE.inputSchema,
          outputSchema: LOAD_THREE_SCENE.outputSchema,
          annotations: {
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: false,
            openWorldHint: false,
          },
        },
        async ({
          script,
          name,
          scale = 1,
          up_axis = 'y',
          snapshots = true,
          layout = 'views',
          views = ['iso'],
          size = 1024,
          save_dir,
          parent_id,
          node_id,
        }) => {
          try {
            const result = await dispatchToBrowser('load_three_scene', {
              script,
              ...(name ? { name } : {}),
              scale,
              up_axis,
              snapshots,
              layout,
              views,
              size,
              ...(parent_id !== undefined ? { parent_id } : {}),
              ...(node_id !== undefined ? { node_id } : {}),
            });
            if (!result || typeof result !== 'object') {
              throw new Error('The CAD application returned no ThreeScene result.');
            }
            const images = Array.isArray(result.images) ? result.images : [];
            const warnings = Array.isArray(result.warnings)
              ? result.warnings.map((warning) => String(warning))
              : [];
            const snapshot = {
              loaded: true,
              nodeId: String(result.nodeId ?? ''),
              name: sanitizeSnapshotName(result.name ?? name, 'three-scene'),
              objectCount: Number(result.objectCount) || 0,
              meshCount: Number(result.meshCount) || 0,
              lightCount: Number(result.lightCount) || 0,
              ignoredCameraCount: Number(result.ignoredCameraCount) || 0,
              ignoredBackground: result.ignoredBackground === true,
              ignoredFog: result.ignoredFog === true,
              ignoredEnvironment: result.ignoredEnvironment === true,
              scale: Number(result.scale) || scale,
              upAxis: result.upAxis === 'z' ? 'z' : 'y',
              warnings,
              layout: result.layout === 'quad' ? 'quad' : layout,
              size:
                typeof result.size === 'number' && Number.isFinite(result.size)
                  ? result.size
                  : size,
              images,
            };
            const summary =
              `${node_id ? 'Updated' : 'Created'} ThreeScene reference node "${snapshot.name}" (${snapshot.nodeId}): ` +
              `${snapshot.objectCount} object(s), ${snapshot.meshCount} mesh(es), ${snapshot.lightCount} light(s), ` +
              `${snapshot.ignoredCameraCount} skipped camera(s), scale ${snapshot.scale}, up axis ${snapshot.upAxis}. ` +
              'The node stores the script and renders display-only; no OCCT body or geometry primitive is created.';
            const warningText =
              warnings.length > 0 ? ` Warnings: ${warnings.join(' ')}` : '';

            if (save_dir) {
              const saved = await writeOutputFiles(save_dir, snapshot);
              const structured = {
                ...snapshot,
                mode: 'file',
                directory: saved.directory,
                images: saved.images,
              };
              return {
                content: [
                  {
                    type: 'text',
                    text:
                      `${summary} Saved ${saved.images.length} PNG snapshot(s) to ${saved.directory}.${warningText}`,
                  },
                ],
                structuredContent: structured,
              };
            }

            for (const [index, image] of images.entries()) {
              if (!THREE_SCENE_OUTPUT_VIEW_NAMES.includes(image.view)) {
                throw new Error(
                  `Snapshot image ${index + 1} has unsupported view "${image.view}".`,
                );
              }
              decodeSnapshotPng(image, index);
            }
            const inlineImages = images.map((image) => ({
              view: image.view,
              name: String(image.name || `${snapshot.name}-${image.view}.png`),
              mimeType: 'image/png',
              width: Number(image.width) || snapshot.size,
              height: Number(image.height) || snapshot.size,
              encoding: 'base64',
              data: image.data,
            }));
            const structured = {
              ...snapshot,
              mode: 'inline',
              images: inlineImages,
            };
            return {
              content: [
                {
                  type: 'text',
                  text:
                    `${summary} Returned ${inlineImages.length} PNG snapshot(s).${warningText}`,
                },
                ...inlineImages.map((image) => ({
                  type: 'image',
                  data: image.data,
                  mimeType: 'image/png',
                })),
              ],
              structuredContent: structured,
            };
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            return {
              content: [{ type: 'text', text: `load_three_scene failed: ${message}` }],
              isError: true,
            };
          }
        },
      );

      server.registerTool(
        LOAD_REF_MODEL.name,
        {
          title: LOAD_REF_MODEL.title,
          description: LOAD_REF_MODEL.description,
          inputSchema: LOAD_REF_MODEL.inputSchema,
          outputSchema: LOAD_REF_MODEL.outputSchema,
          annotations: {
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: false,
            openWorldHint: false,
          },
        },
        async ({
          name,
          content,
          format,
          scale = 1,
          up_axis,
          animation,
          snapshots = true,
          layout = 'views',
          views = ['iso'],
          size = 1024,
          save_dir,
          parent_id,
          node_id,
        }) => {
          try {
            const result = await dispatchToBrowser('load_ref_model', {
              name,
              content,
              ...(format ? { format } : {}),
              scale,
              ...(up_axis ? { up_axis } : {}),
              ...(animation ? { animation } : {}),
              snapshots,
              layout,
              views,
              size,
              ...(parent_id !== undefined ? { parent_id } : {}),
              ...(node_id !== undefined ? { node_id } : {}),
            });
            if (!result || typeof result !== 'object') {
              throw new Error('The CAD application returned no reference model result.');
            }
            const rawFormat = String(result.format ?? format ?? '').toLowerCase();
            if (!REF_MODEL_FORMATS.includes(rawFormat)) {
              throw new Error(
                `The CAD application returned an unsupported reference model format "${rawFormat}".`,
              );
            }
            const images = Array.isArray(result.images) ? result.images : [];
            const warnings = Array.isArray(result.warnings)
              ? result.warnings.map((warning) => String(warning))
              : [];
            const rawAnimation =
              result.animation && typeof result.animation === 'object'
                ? result.animation
                : {};
            const animationInfo = {
              hasAnimations: rawAnimation.hasAnimations === true,
              clips: Array.isArray(rawAnimation.clips)
                ? rawAnimation.clips.map((clip) => ({
                    name: String(clip?.name ?? ''),
                    duration: Number(clip?.duration) || 0,
                    tracks: Number(clip?.tracks) || 0,
                  }))
                : [],
              activeClipIndex:
                typeof rawAnimation.activeClipIndex === 'number'
                  ? rawAnimation.activeClipIndex
                  : -1,
              activeClipName: String(rawAnimation.activeClipName ?? ''),
              duration: Number(rawAnimation.duration) || 0,
              currentTime: Number(rawAnimation.currentTime) || 0,
              playing: rawAnimation.playing === true,
              speed: Number(rawAnimation.speed) || 1,
              loop: rawAnimation.loop !== false,
            };
            const fallbackName =
              String(name ?? '').replace(/\.[^.]+$/, '').trim() || 'reference-model';
            const snapshot = {
              loaded: true,
              nodeId: String(result.nodeId ?? ''),
              name: sanitizeSnapshotName(result.name ?? fallbackName, 'reference-model'),
              format: rawFormat,
              fileName: String(result.fileName ?? name ?? ''),
              fileSize: Number(result.fileSize) || 0,
              objectCount: Number(result.objectCount) || 0,
              meshCount: Number(result.meshCount) || 0,
              lightCount: Number(result.lightCount) || 0,
              ignoredCameraCount: Number(result.ignoredCameraCount) || 0,
              ignoredBackground: result.ignoredBackground === true,
              ignoredFog: result.ignoredFog === true,
              ignoredEnvironment: result.ignoredEnvironment === true,
              scale: Number(result.scale) || scale,
              upAxis: result.upAxis === 'z' ? 'z' : 'y',
              animation: animationInfo,
              warnings,
              layout: result.layout === 'quad' ? 'quad' : layout,
              size:
                typeof result.size === 'number' && Number.isFinite(result.size)
                  ? result.size
                  : size,
              images,
            };
            const animationSummary = animationInfo.hasAnimations
              ? ` ${animationInfo.clips.length} animation clip(s), active "${animationInfo.activeClipName || animationInfo.activeClipIndex + 1}", ` +
                `autoplay ${animationInfo.playing ? 'on' : 'off'}, loop ${animationInfo.loop ? 'on' : 'off'}, speed ${animationInfo.speed}x.`
              : '';
            const summary =
              `${node_id ? 'Updated' : 'Created'} reference model node "${snapshot.name}" (${snapshot.nodeId}): ` +
              `${snapshot.format.toUpperCase()} "${snapshot.fileName}" (${snapshot.fileSize} bytes), ` +
              `${snapshot.objectCount} object(s), ${snapshot.meshCount} mesh(es), ${snapshot.lightCount} light(s), ` +
              `${snapshot.ignoredCameraCount} skipped camera(s), scale ${snapshot.scale}, up axis ${snapshot.upAxis}.${animationSummary} ` +
              'The node renders display-only; no OCCT body or geometry primitive is created.';
            const warningText =
              warnings.length > 0 ? ` Warnings: ${warnings.join(' ')}` : '';

            if (save_dir) {
              const saved = await writeOutputFiles(save_dir, snapshot);
              const structured = {
                ...snapshot,
                mode: 'file',
                directory: saved.directory,
                images: saved.images,
              };
              return {
                content: [
                  {
                    type: 'text',
                    text:
                      `${summary} Saved ${saved.images.length} PNG snapshot(s) to ${saved.directory}.${warningText}`,
                  },
                ],
                structuredContent: structured,
              };
            }

            for (const [index, image] of images.entries()) {
              if (!THREE_SCENE_OUTPUT_VIEW_NAMES.includes(image.view)) {
                throw new Error(
                  `Snapshot image ${index + 1} has unsupported view "${image.view}".`,
                );
              }
              decodeSnapshotPng(image, index);
            }
            const inlineImages = images.map((image) => ({
              view: image.view,
              name: String(image.name || `${snapshot.name}-${image.view}.png`),
              mimeType: 'image/png',
              width: Number(image.width) || snapshot.size,
              height: Number(image.height) || snapshot.size,
              encoding: 'base64',
              data: image.data,
            }));
            const structured = {
              ...snapshot,
              mode: 'inline',
              images: inlineImages,
            };
            return {
              content: [
                {
                  type: 'text',
                  text:
                    `${summary} Returned ${inlineImages.length} PNG snapshot(s).${warningText}`,
                },
                ...inlineImages.map((image) => ({
                  type: 'image',
                  data: image.data,
                  mimeType: 'image/png',
                })),
              ],
              structuredContent: structured,
            };
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            return {
              content: [{ type: 'text', text: `load_ref_model failed: ${message}` }],
              isError: true,
            };
          }
        },
      );

      server.registerTool(
        LOAD_VTK_MODEL.name,
        {
          title: LOAD_VTK_MODEL.title,
          description: LOAD_VTK_MODEL.description,
          inputSchema: LOAD_VTK_MODEL.inputSchema,
          outputSchema: LOAD_VTK_MODEL.outputSchema,
          annotations: {
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: false,
            openWorldHint: false,
          },
        },
        async ({
          name,
          content,
          format,
          resources,
          scale = 1,
          up_axis,
          snapshots = true,
          layout = 'views',
          views = ['iso'],
          size = 1024,
          save_dir,
          parent_id,
          node_id,
        }) => {
          try {
            const result = await dispatchToBrowser('load_vtk_model', {
              name,
              content,
              ...(format ? { format } : {}),
              ...(resources ? { resources } : {}),
              scale,
              ...(up_axis ? { up_axis } : {}),
              snapshots,
              layout,
              views,
              size,
              ...(parent_id !== undefined ? { parent_id } : {}),
              ...(node_id !== undefined ? { node_id } : {}),
            });
            if (!result || typeof result !== 'object') {
              throw new Error('The CAD application returned no VTK reference model result.');
            }
            const rawFormat = String(result.format ?? format ?? '').toLowerCase();
            if (!VTK_MODEL_FORMATS.includes(rawFormat)) {
              throw new Error(
                `The CAD application returned an unsupported VTK format "${rawFormat}".`,
              );
            }
            const images = Array.isArray(result.images) ? result.images : [];
            const warnings = Array.isArray(result.warnings)
              ? result.warnings.map((warning) => String(warning))
              : [];
            const fallbackName =
              String(name ?? '').replace(/\.[^.]+$/, '').trim() || 'vtk-reference-model';
            const snapshot = {
              loaded: true,
              nodeId: String(result.nodeId ?? ''),
              name: sanitizeSnapshotName(result.name ?? fallbackName, 'vtk-reference-model'),
              format: rawFormat,
              fileName: String(result.fileName ?? name ?? ''),
              fileSize: Number(result.fileSize) || 0,
              objectCount: Number(result.objectCount) || 0,
              meshCount: Number(result.meshCount) || 0,
              lightCount: Number(result.lightCount) || 0,
              ignoredCameraCount: Number(result.ignoredCameraCount) || 0,
              ignoredBackground: result.ignoredBackground === true,
              ignoredFog: result.ignoredFog === true,
              ignoredEnvironment: result.ignoredEnvironment === true,
              scale: Number(result.scale) || scale,
              upAxis: result.upAxis === 'z' ? 'z' : 'y',
              warnings,
              layout: result.layout === 'quad' ? 'quad' : layout,
              size:
                typeof result.size === 'number' && Number.isFinite(result.size)
                  ? result.size
                  : size,
              images,
            };
            const summary =
              `${node_id ? 'Updated' : 'Created'} VTK reference model node "${snapshot.name}" (${snapshot.nodeId}): ` +
              `${snapshot.format.toUpperCase()} "${snapshot.fileName}" (${snapshot.fileSize} bytes), ` +
              `${snapshot.objectCount} object(s), ${snapshot.meshCount} mesh(es), ${snapshot.lightCount} light(s), ` +
              `scale ${snapshot.scale}, up axis ${snapshot.upAxis}. ` +
              'The node renders display-only with three.js; no OCCT body or geometry primitive is created.';
            const warningText =
              warnings.length > 0 ? ` Warnings: ${warnings.join(' ')}` : '';

            if (save_dir) {
              const saved = await writeOutputFiles(save_dir, snapshot);
              const structured = {
                ...snapshot,
                mode: 'file',
                directory: saved.directory,
                images: saved.images,
              };
              return {
                content: [
                  {
                    type: 'text',
                    text:
                      `${summary} Saved ${saved.images.length} PNG snapshot(s) to ${saved.directory}.${warningText}`,
                  },
                ],
                structuredContent: structured,
              };
            }

            for (const [index, image] of images.entries()) {
              if (!THREE_SCENE_OUTPUT_VIEW_NAMES.includes(image.view)) {
                throw new Error(
                  `Snapshot image ${index + 1} has unsupported view "${image.view}".`,
                );
              }
              decodeSnapshotPng(image, index);
            }
            const inlineImages = images.map((image) => ({
              view: image.view,
              name: String(image.name || `${snapshot.name}-${image.view}.png`),
              mimeType: 'image/png',
              width: Number(image.width) || snapshot.size,
              height: Number(image.height) || snapshot.size,
              encoding: 'base64',
              data: image.data,
            }));
            const structured = {
              ...snapshot,
              mode: 'inline',
              images: inlineImages,
            };
            return {
              content: [
                {
                  type: 'text',
                  text:
                    `${summary} Returned ${inlineImages.length} PNG snapshot(s).${warningText}`,
                },
                ...inlineImages.map((image) => ({
                  type: 'image',
                  data: image.data,
                  mimeType: 'image/png',
                })),
              ],
              structuredContent: structured,
            };
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            return {
              content: [{ type: 'text', text: `load_vtk_model failed: ${message}` }],
              isError: true,
            };
          }
        },
      );

      server.registerTool(
        GET_TREE_STRUCTURE.name,
        {
          title: GET_TREE_STRUCTURE.title,
          description: GET_TREE_STRUCTURE.description,
          inputSchema: GET_TREE_STRUCTURE.inputSchema,
          outputSchema: GET_TREE_STRUCTURE.outputSchema,
          annotations: {
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
          },
        },
        async () => {
          try {
            const result = await dispatchToBrowser('get_tree_structure', {});
            const summary = result.isEmpty
              ? 'The geometry tree is currently empty (isEmpty: true, roots: []). This is a valid empty-tree state, NOT an error. To add items, call create_tree_folder or a node-creation tool with parent_id omitted or null so the first item is placed at the tree root.'
              : `Geometry tree has ${result.totalNodes} node(s): ` +
                `${result.folderCount} folder(s), ${result.scriptNodeCount} script/reference node(s), ` +
                `${result.roots.length} root item(s). Structure only (no scripts or file contents) is in structuredContent.roots.`;
            return {
              content: [{ type: 'text', text: summary }],
              structuredContent: result,
            };
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            return {
              content: [{ type: 'text', text: `get_tree_structure failed: ${message}` }],
              isError: true,
            };
          }
        },
      );

      server.registerTool(
        CREATE_TREE_FOLDER.name,
        {
          title: CREATE_TREE_FOLDER.title,
          description: CREATE_TREE_FOLDER.description,
          inputSchema: CREATE_TREE_FOLDER.inputSchema,
          outputSchema: CREATE_TREE_FOLDER.outputSchema,
          annotations: {
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: false,
            openWorldHint: false,
          },
        },
        async ({ name, parent_id }) => {
          try {
            const result = await dispatchToBrowser('create_tree_folder', {
              name,
              parent_id: parent_id ?? null,
            });
            return {
              content: [
                {
                  type: 'text',
                  text:
                    `Created folder "${result.name}" (${result.nodeId}, ` +
                    `parent ${result.parentId ?? 'root'}).`,
                },
              ],
              structuredContent: result,
            };
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            return {
              content: [{ type: 'text', text: `create_tree_folder failed: ${message}` }],
              isError: true,
            };
          }
        },
      );

      server.registerTool(
        UPDATE_TREE_NODE.name,
        {
          title: UPDATE_TREE_NODE.title,
          description: UPDATE_TREE_NODE.description,
          inputSchema: UPDATE_TREE_NODE.inputSchema,
          outputSchema: UPDATE_TREE_NODE.outputSchema,
          annotations: {
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: false,
            openWorldHint: false,
          },
        },
        async ({ node_id, name, color, opacity, visible, expanded }) => {
          try {
            const result = await dispatchToBrowser('update_tree_node', {
              node_id,
              ...(name !== undefined ? { name } : {}),
              ...(color !== undefined ? { color } : {}),
              ...(opacity !== undefined ? { opacity } : {}),
              ...(visible !== undefined ? { visible } : {}),
              ...(expanded !== undefined ? { expanded } : {}),
            });
            const changed =
              Array.isArray(result.changed) && result.changed.length > 0
                ? ` Changed: ${result.changed.join(', ')}.`
                : '';
            return {
              content: [
                {
                  type: 'text',
                  text: `Updated tree node "${result.name}" (${result.nodeId}, ${result.type}).${changed}`,
                },
              ],
              structuredContent: result,
            };
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            return {
              content: [{ type: 'text', text: `update_tree_node failed: ${message}` }],
              isError: true,
            };
          }
        },
      );

      server.registerTool(
        DELETE_TREE_NODES.name,
        {
          title: DELETE_TREE_NODES.title,
          description: DELETE_TREE_NODES.description,
          inputSchema: DELETE_TREE_NODES.inputSchema,
          outputSchema: DELETE_TREE_NODES.outputSchema,
          annotations: {
            readOnlyHint: false,
            destructiveHint: true,
            idempotentHint: false,
            openWorldHint: false,
          },
        },
        async ({ node_ids }) => {
          try {
            const result = await dispatchToBrowser('delete_tree_nodes', {
              node_ids,
            });
            return {
              content: [
                {
                  type: 'text',
                  text: `Deleted ${result.deletedCount} geometry-tree node(s).`,
                },
              ],
              structuredContent: result,
            };
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            return {
              content: [{ type: 'text', text: `delete_tree_nodes failed: ${message}` }],
              isError: true,
            };
          }
        },
      );

      server.registerTool(
        MOVE_TREE_NODE.name,
        {
          title: MOVE_TREE_NODE.title,
          description: MOVE_TREE_NODE.description,
          inputSchema: MOVE_TREE_NODE.inputSchema,
          outputSchema: MOVE_TREE_NODE.outputSchema,
          annotations: {
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: false,
            openWorldHint: false,
          },
        },
        async ({ node_id, parent_id }) => {
          try {
            const result = await dispatchToBrowser('move_tree_node', {
              node_id,
              parent_id,
            });
            return {
              content: [
                {
                  type: 'text',
                  text: result.moved
                    ? `Moved tree node ${result.nodeId} to ${result.parentId ?? 'the tree root'}.`
                    : `Tree node ${result.nodeId} is already under ${result.parentId ?? 'the tree root'}.`,
                },
              ],
              structuredContent: result,
            };
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            return {
              content: [{ type: 'text', text: `move_tree_node failed: ${message}` }],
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