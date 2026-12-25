/**
 * Reference model files imported through the three.js loader ecosystem.
 *
 * Each node stores one self-contained model file as base64 inside a
 * `three-model` JSON script. Loading happens on demand with three.js addon
 * loaders (glTF/GLB, OBJ, PLY, 3MF, FBX, 3DM, USD/USDZ and Collada DAE); the
 * resulting object becomes a display-only `ThreeReferenceScene` group and
 * never enters the OCCT body table.
 */
import * as THREE from 'three';
import { base64ToBytes, bytesToBase64 } from './base64';
import {
  createThreeReferenceSceneFromObject,
  type ThreeReferenceScene,
} from '../viewer/three-reference-scene';

export const THREE_MODEL_SCRIPT_TYPE = 'three-model';
export const THREE_MODEL_SCRIPT_VERSION = 1;

export const THREE_MODEL_FORMATS = [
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
] as const;

export type ThreeModelFormat = (typeof THREE_MODEL_FORMATS)[number];

const EXTENSION_TO_FORMAT: Record<string, ThreeModelFormat> = {
  gltf: 'gltf',
  glb: 'glb',
  obj: 'obj',
  ply: 'ply',
  '3mf': '3mf',
  fbx: 'fbx',
  '3dm': '3dm',
  usd: 'usd',
  usda: 'usda',
  usdc: 'usdc',
  usdz: 'usdz',
  dae: 'dae',
};

export const THREE_MODEL_FILE_ACCEPT =
  '.gltf,.glb,.obj,.ply,.3mf,.fbx,.3dm,.usd,.usda,.usdc,.usdz,.dae';

export type ThreeModelErrorCode =
  | 'json'
  | 'type'
  | 'version'
  | 'format'
  | 'file'
  | 'data';

export class ThreeModelError extends Error {
  readonly code: ThreeModelErrorCode;

  constructor(code: ThreeModelErrorCode, message: string) {
    super(message);
    this.name = 'ThreeModelError';
    this.code = code;
  }
}

export interface ThreeModelAnimationConfig {
  /** Clip name to play; empty falls back to clipIndex or the first clip. */
  clip: string;
  /**
   * Zero-based clip index, kept alongside the name so unnamed or duplicate
   * glTF clips still round-trip. -1 means "resolve by clip name / first clip".
   */
  clipIndex: number;
  autoplay: boolean;
  loop: boolean;
  speed: number;
}

export const DEFAULT_THREE_MODEL_ANIMATION: ThreeModelAnimationConfig = Object.freeze({
  clip: '',
  clipIndex: -1,
  autoplay: true,
  loop: true,
  speed: 1,
});

export function normalizeThreeModelAnimation(
  value: unknown,
  fallback: ThreeModelAnimationConfig = DEFAULT_THREE_MODEL_ANIMATION,
): ThreeModelAnimationConfig {
  const record =
    value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  const rawClip =
    record && typeof record.clip === 'string'
      ? record.clip.trim().slice(0, 200)
      : fallback.clip;
  const fallbackIndex =
    Number.isInteger(fallback.clipIndex) && fallback.clipIndex >= 0
      ? fallback.clipIndex
      : -1;
  const rawIndex = record?.clipIndex;
  const parsedIndex =
    typeof rawIndex === 'number'
      ? Math.trunc(rawIndex)
      : typeof rawIndex === 'string' && rawIndex.trim()
        ? Math.trunc(Number(rawIndex))
        : Number.NaN;
  const clipIndex =
    Number.isFinite(parsedIndex) && parsedIndex >= 0
      ? Math.min(10000, parsedIndex)
      : fallbackIndex;
  const autoplay =
    record && typeof record.autoplay === 'boolean'
      ? record.autoplay
      : fallback.autoplay;
  const loop =
    record && typeof record.loop === 'boolean' ? record.loop : fallback.loop;
  const rawSpeed = record?.speed;
  const parsedSpeed =
    typeof rawSpeed === 'number' ? rawSpeed : Number(rawSpeed);
  const speed =
    Number.isFinite(parsedSpeed) && parsedSpeed > 0
      ? Math.min(10, Math.max(0.01, parsedSpeed))
      : fallback.speed;
  return { clip: rawClip, clipIndex, autoplay, loop, speed };
}

export interface ThreeModelDocument {
  type: typeof THREE_MODEL_SCRIPT_TYPE;
  version: typeof THREE_MODEL_SCRIPT_VERSION;
  format: ThreeModelFormat;
  fileName: string;
  size: number;
  /** Raw model file bytes, base64-encoded without a data-URL prefix. */
  data: string;
  scale: number;
  upAxis: 'y' | 'z';
  /** Playback configuration for GLB/glTF animation clips. */
  animation: ThreeModelAnimationConfig;
}

export function isThreeModelFormat(value: unknown): value is ThreeModelFormat {
  return (
    typeof value === 'string' &&
    (THREE_MODEL_FORMATS as readonly string[]).includes(value)
  );
}

export function threeModelFormatForFile(fileName: string): ThreeModelFormat | null {
  const extension = fileName.toLowerCase().match(/\.([^.]+)$/)?.[1] ?? '';
  return EXTENSION_TO_FORMAT[extension] ?? null;
}

/** Rhino 3DM files are Z-up; the other supported loaders produce Y-up output. */
export function threeModelDefaultUpAxis(format: ThreeModelFormat): 'y' | 'z' {
  return format === '3dm' ? 'z' : 'y';
}

export function threeModelFormatLabel(format: ThreeModelFormat): string {
  return format.toUpperCase();
}

export function buildThreeModelScript(
  fileName: string,
  format: ThreeModelFormat,
  bytes: Uint8Array,
  options: {
    scale?: number;
    upAxis?: 'y' | 'z';
    animation?: Partial<ThreeModelAnimationConfig>;
  } = {},
): string {
  const scale =
    typeof options.scale === 'number' &&
    Number.isFinite(options.scale) &&
    options.scale > 0
      ? options.scale
      : 1;
  const upAxis =
    options.upAxis === 'y' || options.upAxis === 'z'
      ? options.upAxis
      : threeModelDefaultUpAxis(format);
  const document: ThreeModelDocument = {
    type: THREE_MODEL_SCRIPT_TYPE,
    version: THREE_MODEL_SCRIPT_VERSION,
    format,
    fileName,
    size: bytes.length,
    data: bytesToBase64(bytes),
    scale,
    upAxis,
    animation: normalizeThreeModelAnimation(options.animation),
  };
  return JSON.stringify(document);
}

export function parseThreeModelScript(source: string): ThreeModelDocument {
  let parsed: unknown;
  try {
    parsed = JSON.parse(source) as unknown;
  } catch (error) {
    throw new ThreeModelError(
      'json',
      `Reference model JSON is invalid: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new ThreeModelError('type', 'Reference model script must be a JSON object');
  }
  const record = parsed as Record<string, unknown>;
  if (record.type !== THREE_MODEL_SCRIPT_TYPE) {
    throw new ThreeModelError('type', 'Unsupported reference model document');
  }
  if (
    record.version !== undefined &&
    record.version !== THREE_MODEL_SCRIPT_VERSION
  ) {
    throw new ThreeModelError(
      'version',
      `Unsupported reference model version: ${String(record.version)}`,
    );
  }
  if (!isThreeModelFormat(record.format)) {
    throw new ThreeModelError(
      'format',
      `Unsupported reference model format: ${String(record.format)}`,
    );
  }
  if (typeof record.fileName !== 'string' || !record.fileName.trim()) {
    throw new ThreeModelError('file', 'Reference model file name is missing');
  }
  if (typeof record.data !== 'string' || !record.data.trim()) {
    throw new ThreeModelError('data', 'Reference model file data is empty');
  }
  const size =
    typeof record.size === 'number' && Number.isFinite(record.size)
      ? Math.max(0, Math.round(record.size))
      : 0;
  const scale =
    typeof record.scale === 'number' &&
    Number.isFinite(record.scale) &&
    record.scale > 0
      ? record.scale
      : 1;
  const upAxis: 'y' | 'z' =
    record.upAxis === 'z' || record.upAxis === 'y'
      ? record.upAxis
      : threeModelDefaultUpAxis(record.format);
  return {
    type: THREE_MODEL_SCRIPT_TYPE,
    version: THREE_MODEL_SCRIPT_VERSION,
    format: record.format,
    fileName: record.fileName.trim(),
    size,
    data: record.data,
    scale,
    upAxis,
    animation: normalizeThreeModelAnimation(record.animation),
  };
}

/** Replace animation playback settings in a stored three-model script. */
export function withThreeModelAnimation(
  source: string,
  patch: Partial<ThreeModelAnimationConfig>,
): string {
  const document = parseThreeModelScript(source);
  let next = normalizeThreeModelAnimation(
    { ...document.animation, ...patch },
    document.animation,
  );
  const clipPatched = Object.prototype.hasOwnProperty.call(patch, 'clip');
  const indexPatched = Object.prototype.hasOwnProperty.call(patch, 'clipIndex');
  // Patching only one of the two clip identifiers invalidates the stale other
  // half so name-only and index-only callers both resolve unambiguously.
  if (clipPatched && !indexPatched) next = { ...next, clipIndex: -1 };
  if (indexPatched && !clipPatched) next = { ...next, clip: '' };
  if (
    next.clip === document.animation.clip &&
    next.clipIndex === document.animation.clipIndex &&
    next.autoplay === document.animation.autoplay &&
    next.loop === document.animation.loop &&
    next.speed === document.animation.speed
  ) {
    return source;
  }
  const updated: ThreeModelDocument = { ...document, animation: next };
  return JSON.stringify(updated);
}

const parsedDocumentCache = new Map<string, ThreeModelDocument | null>();

export function tryParseThreeModelScript(source: string): ThreeModelDocument | null {
  const cached = parsedDocumentCache.get(source);
  if (cached !== undefined) return cached;
  let document: ThreeModelDocument | null = null;
  try {
    document = parseThreeModelScript(source);
  } catch {
    document = null;
  }
  parsedDocumentCache.set(source, document);
  if (parsedDocumentCache.size > 8) {
    const oldest = parsedDocumentCache.keys().next().value;
    if (oldest !== undefined) parsedDocumentCache.delete(oldest);
  }
  return document;
}

export function decodeThreeModelData(document: ThreeModelDocument): Uint8Array {
  try {
    const bytes = base64ToBytes(document.data);
    if (bytes.length === 0) {
      throw new ThreeModelError('data', 'Reference model file data is empty');
    }
    return bytes;
  } catch (error) {
    if (error instanceof ThreeModelError) throw error;
    throw new ThreeModelError(
      'data',
      `Reference model data could not be decoded: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}

/** 1×1 transparent GIF used when a model references an unavailable texture. */
const MISSING_IMAGE_DATA_URL =
  'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==';

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  if (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength) {
    return bytes.buffer as ArrayBuffer;
  }
  return bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer;
}

/**
 * Loading manager that keeps parsing local: embedded data/blob resources are
 * allowed, missing external textures fall back to a transparent image, and
 * other external dependencies (such as an external glTF .bin buffer) fail with
 * a clear explanation instead of fetching from the network.
 */
function createModelLoadingManager(): THREE.LoadingManager {
  const manager = new THREE.LoadingManager();
  manager.setURLModifier((url) => {
    const trimmed = String(url ?? '').trim();
    if (!trimmed) return url;
    if (
      trimmed.startsWith('data:') ||
      trimmed.startsWith('blob:') ||
      trimmed.includes('/rhino3dm/')
    ) {
      return url;
    }
    const pathPart = trimmed.toLowerCase().split(/[?#]/)[0];
    if (/\.(png|jpe?g|gif|webp|bmp|tga|dds|ktx2?|basis)$/.test(pathPart)) {
      return MISSING_IMAGE_DATA_URL;
    }
    throw new Error(
      `The model references an external resource "${trimmed}" that is not part of this file. Use a self-contained file (for example GLB, USDZ, 3MF, FBX, or a glTF/Collada file with embedded resources).`,
    );
  });
  return manager;
}

let rhinoLoader: import('three/addons/loaders/3DMLoader.js').Rhino3dmLoader | null =
  null;

async function getRhinoLoader(): Promise<
  import('three/addons/loaders/3DMLoader.js').Rhino3dmLoader
> {
  if (rhinoLoader) return rhinoLoader;
  const { Rhino3dmLoader } = await import('three/addons/loaders/3DMLoader.js');
  const loader = new Rhino3dmLoader(createModelLoadingManager());
  const libraryPath = new URL(
    `${import.meta.env.BASE_URL}rhino3dm/`,
    window.location.href,
  ).toString();
  loader.setLibraryPath(libraryPath);
  loader.setWorkerLimit(2);
  rhinoLoader = loader;
  return loader;
}

async function parsePlyModel(
  bytes: Uint8Array,
  fileName: string,
): Promise<THREE.Object3D> {
  const { PLYLoader } = await import('three/addons/loaders/PLYLoader.js');
  const geometry = new PLYLoader(createModelLoadingManager()).parse(
    toArrayBuffer(bytes),
  );
  if (!geometry.attributes.position || geometry.attributes.position.count === 0) {
    throw new Error('The PLY file contains no vertices.');
  }
  if (!geometry.attributes.normal) geometry.computeVertexNormals();
  const vertexColors = Boolean(geometry.attributes.color);
  const material = new THREE.MeshStandardMaterial({
    color: vertexColors ? 0xffffff : 0xa8b4c4,
    roughness: 0.72,
    metalness: 0.08,
    vertexColors,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = fileName;
  return mesh;
}

async function parseUsdModel(bytes: Uint8Array): Promise<THREE.Object3D> {
  const { USDLoader } = await import('three/addons/loaders/USDLoader.js');
  const loader = new USDLoader(createModelLoadingManager());
  const arrayBuffer = toArrayBuffer(bytes);
  return new Promise<THREE.Object3D>((resolve, reject) => {
    try {
      loader.parse(
        arrayBuffer,
        '',
        (group) => resolve(group),
        (error) =>
          reject(error instanceof Error ? error : new Error(String(error))),
      );
    } catch (error) {
      reject(error instanceof Error ? error : new Error(String(error)));
    }
  });
}

async function loadModelObject(
  document: ThreeModelDocument,
  bytes: Uint8Array,
): Promise<{ object: THREE.Object3D; animations: THREE.AnimationClip[] }> {
  const format = document.format;
  const fileName = document.fileName;
  const decoder = new TextDecoder();
  const manager = createModelLoadingManager();
  const staticModel = (object: THREE.Object3D) => ({ object, animations: [] });
  switch (format) {
    case 'gltf':
    case 'glb': {
      const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js');
      const loader = new GLTFLoader(manager);
      const data =
        format === 'gltf' ? decoder.decode(bytes) : toArrayBuffer(bytes);
      const gltf = await loader.parseAsync(data, '');
      const scene = gltf.scene ?? gltf.scenes?.[0];
      if (!scene) throw new Error('The glTF file contains no scene.');
      return {
        object: scene,
        animations: Array.isArray(gltf.animations) ? gltf.animations : [],
      };
    }
    case 'obj': {
      const { OBJLoader } = await import('three/addons/loaders/OBJLoader.js');
      const group = new OBJLoader(manager).parse(decoder.decode(bytes));
      if (!group) throw new Error('The OBJ file could not be parsed.');
      return staticModel(group);
    }
    case 'ply':
      return staticModel(await parsePlyModel(bytes, fileName));
    case '3mf': {
      const { ThreeMFLoader } = await import('three/addons/loaders/3MFLoader.js');
      const group = new ThreeMFLoader(manager).parse(toArrayBuffer(bytes));
      if (!group) throw new Error('The 3MF file could not be parsed.');
      return staticModel(group);
    }
    case 'fbx': {
      const { FBXLoader } = await import('three/addons/loaders/FBXLoader.js');
      const group = new FBXLoader(manager).parse(toArrayBuffer(bytes), '');
      if (!group) throw new Error('The FBX file could not be parsed.');
      // Animation clips are intentionally ignored: reference models are static.
      group.animations = [];
      return staticModel(group);
    }
    case 'dae': {
      const { ColladaLoader } =
        await import('three/addons/loaders/ColladaLoader.js');
      const result = new ColladaLoader(manager).parse(decoder.decode(bytes), '');
      if (!result?.scene) throw new Error('The Collada file could not be parsed.');
      return staticModel(result.scene);
    }
    case 'usd':
    case 'usda':
    case 'usdc':
    case 'usdz':
      return staticModel(await parseUsdModel(bytes));
    case '3dm': {
      const loader = await getRhinoLoader();
      const object = await loader.parseAsync(toArrayBuffer(bytes));
      if (!object) throw new Error('The 3DM file could not be parsed.');
      return staticModel(object);
    }
    default:
      throw new Error(`Unsupported reference model format "${String(format)}".`);
  }
}

/** Parse and load one `three-model` node script into a reference scene. */
export async function loadThreeModelReference(
  source: string,
): Promise<ThreeReferenceScene> {
  const document = parseThreeModelScript(source);
  const bytes = decodeThreeModelData(document);
  const loaded = await loadModelObject(document, bytes);
  return createThreeReferenceSceneFromObject(
    loaded.object,
    {
      scale: document.scale,
      upAxis: document.upAxis,
      animationClips: loaded.animations,
      animation: document.animation,
    },
    [],
  );
}