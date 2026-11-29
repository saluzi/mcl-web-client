/**
 * PM parametric model document (`FeatureCollection`).
 *
 * A PM node's script is a nested FeatureCollection with exactly one root
 * feature. Each `Feature` describes one parametric feature (a creator or an
 * operator) and may contain child features. The tree UI stores only a feature's
 * *own* JSON on each row; the nested `features` structure is represented by the
 * tree's `children`, so the same information is never duplicated.
 *
 * The parser validates the structure needed to build that tree. Document-level
 * metadata (`name`, `time_stamp`, colours, model-wide parameters, …) is
 * preserved but not required; compatibility fields (`type`, `geometry.type`)
 * are checked when present.
 */

export const PM_FEATURE_GROUPS = ['creator', 'operator', 'loader', 'writer'] as const;
export type PmFeatureGroup = (typeof PM_FEATURE_GROUPS)[number];

export interface PmFeatureGeometry {
  type?: unknown;
  creator_type: string;
  is_operator?: boolean;
  creator_group?: PmFeatureGroup;
  coordinates?: unknown[];
  parameters?: Record<string, unknown>;
  [key: string]: unknown;
}

/** The full JSON of one feature. `features` holds its nested children. */
export interface PmFeature {
  type?: unknown;
  geometry: PmFeatureGeometry;
  properties?: Record<string, unknown>;
  features?: PmFeature[];
  [key: string]: unknown;
}

export interface PmFeatureCollection {
  type: 'FeatureCollection';
  /** A PM model has exactly one root feature. */
  features: PmFeature[];
  name?: string;
  data_type?: string;
  time_stamp?: number;
  properties_map?: Record<string, unknown>;
  color?: number[];
  global_color?: boolean;
  properties?: Record<string, unknown>;
  /** Model-wide parameter dictionary, freely extended by the user. */
  model_global_param?: Record<string, unknown>;
  /** Reserved input-feature list. */
  model_input_features?: unknown[];
  /** Reserved task context key. */
  task_context_key?: string | null;
  [key: string]: unknown;
}

export interface PmFeatureNode {
  /** Stable index path inside the document, e.g. "0.1". */
  path: string;
  /** Numeric index chain, e.g. [0, 1]. */
  indices: number[];
  depth: number;
  /** Display name, normally `properties.name`. */
  name: string;
  creatorType: string;
  creatorGroup: PmFeatureGroup;
  isOperator: boolean;
  /**
   * This feature's own JSON. Any nested children are represented by
   * `children`; a `features` key, when present, is kept as an empty array.
   */
  feature: PmFeature;
  children: PmFeatureNode[];
}

export interface PmFeatureTree {
  nodeId: string;
  nodeName: string;
  document: PmFeatureCollection;
  roots: PmFeatureNode[];
  featureCount: number;
}

export type PmFeatureErrorCode = 'json' | 'collection' | 'feature';

export class PmFeatureError extends Error {
  readonly code: PmFeatureErrorCode;

  constructor(code: PmFeatureErrorCode, message: string) {
    super(message);
    this.name = 'PmFeatureError';
    this.code = code;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFeatureGroup(value: unknown): value is PmFeatureGroup {
  return (
    typeof value === 'string' &&
    (PM_FEATURE_GROUPS as readonly string[]).includes(value)
  );
}

function featureError(path: string, message: string): PmFeatureError {
  return new PmFeatureError('feature', `Feature ${path}: ${message}`);
}

function stringProperty(
  properties: Record<string, unknown> | undefined,
  key: string,
): string | null {
  const value = properties?.[key];
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/**
 * Parse and validate the tree-bearing parts of a FeatureCollection.
 *
 * Throws `PmFeatureError` with code `json` for unparsable input, `collection`
 * when the root is not a FeatureCollection, and `feature` for a malformed
 * feature (the message names its index path).
 */
export function parsePmFeatureCollection(source: string): PmFeatureCollection {
  if (!source.trim()) {
    throw new PmFeatureError('collection', 'The PM script is empty');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new PmFeatureError('json', detail);
  }

  if (!isRecord(parsed)) {
    throw new PmFeatureError('collection', 'The document root must be a JSON object');
  }
  if (parsed.type !== 'FeatureCollection') {
    throw new PmFeatureError(
      'collection',
      'The document "type" must be "FeatureCollection"',
    );
  }
  if (!Array.isArray(parsed.features)) {
    throw new PmFeatureError('collection', 'The document must contain a "features" array');
  }
  if (parsed.features.length !== 1) {
    throw new PmFeatureError(
      'collection',
      'A PM document must contain exactly one root feature',
    );
  }
  if (parsed.data_type !== undefined && parsed.data_type !== 'param_model_data') {
    throw new PmFeatureError(
      'collection',
      'The document "data_type" must be "param_model_data"',
    );
  }
  if (parsed.name !== undefined && typeof parsed.name !== 'string') {
    throw new PmFeatureError('collection', 'The document "name" must be a string');
  }
  if (parsed.time_stamp !== undefined && typeof parsed.time_stamp !== 'number') {
    throw new PmFeatureError('collection', 'The document "time_stamp" must be a number');
  }
  if (parsed.properties_map !== undefined && !isRecord(parsed.properties_map)) {
    throw new PmFeatureError('collection', 'The document "properties_map" must be an object');
  }
  if (parsed.properties !== undefined && !isRecord(parsed.properties)) {
    throw new PmFeatureError('collection', 'The document "properties" must be an object');
  }
  if (parsed.global_color !== undefined && typeof parsed.global_color !== 'boolean') {
    throw new PmFeatureError('collection', 'The document "global_color" must be a boolean');
  }
  if (
    parsed.color !== undefined &&
    (!Array.isArray(parsed.color) ||
      !parsed.color.every((channel) => typeof channel === 'number'))
  ) {
    throw new PmFeatureError('collection', 'The document "color" must be a number array');
  }
  if (parsed.model_global_param !== undefined && !isRecord(parsed.model_global_param)) {
    throw new PmFeatureError(
      'collection',
      'The document "model_global_param" must be an object',
    );
  }
  if (
    parsed.model_input_features !== undefined &&
    !Array.isArray(parsed.model_input_features)
  ) {
    throw new PmFeatureError(
      'collection',
      'The document "model_input_features" must be an array',
    );
  }
  if (
    parsed.task_context_key !== undefined &&
    parsed.task_context_key !== null &&
    typeof parsed.task_context_key !== 'string'
  ) {
    throw new PmFeatureError(
      'collection',
      'The document "task_context_key" must be a string or null',
    );
  }

  // Validate every feature before returning so callers never draw a partial
  // tree. The original objects are returned untouched.
  parsed.features.forEach((feature, index) => {
    validateFeature(feature, String(index), 0);
  });

  return parsed as unknown as PmFeatureCollection;
}

function validateFeature(value: unknown, path: string, depth: number): void {
  if (depth > 64) {
    throw featureError(path, 'the feature nesting is too deep');
  }
  if (!isRecord(value)) {
    throw featureError(path, 'expected a JSON object');
  }
  if (value.type !== undefined && value.type !== 'Feature') {
    throw featureError(path, '"type" must be "Feature"');
  }
  if (value.properties !== undefined && !isRecord(value.properties)) {
    throw featureError(path, '"properties" must be an object');
  }

  const geometry = value.geometry;
  if (!isRecord(geometry)) {
    throw featureError(path, '"geometry" must be an object');
  }
  if (geometry.type !== undefined && geometry.type !== 'MultiPoint') {
    throw featureError(path, '"geometry.type" must be "MultiPoint"');
  }
  if (typeof geometry.creator_type !== 'string' || !geometry.creator_type.trim()) {
    throw featureError(path, '"geometry.creator_type" must be a non-empty string');
  }
  if (geometry.is_operator !== undefined && typeof geometry.is_operator !== 'boolean') {
    throw featureError(path, '"geometry.is_operator" must be a boolean');
  }
  if (geometry.creator_group !== undefined && !isFeatureGroup(geometry.creator_group)) {
    throw featureError(
      path,
      `"geometry.creator_group" must be one of ${PM_FEATURE_GROUPS.join(', ')}`,
    );
  }
  if (geometry.coordinates !== undefined && !Array.isArray(geometry.coordinates)) {
    throw featureError(path, '"geometry.coordinates" must be an array');
  }
  if (geometry.parameters !== undefined && !isRecord(geometry.parameters)) {
    throw featureError(path, '"geometry.parameters" must be an object');
  }
  if (value.features !== undefined && !Array.isArray(value.features)) {
    throw featureError(path, '"features" must be an array');
  }

  if (Array.isArray(value.features)) {
    value.features.forEach((child, index) => {
      validateFeature(child, `${path}.${index}`, depth + 1);
    });
  }
}

/**
 * Return a shallow copy of a feature that keeps only its own fields. When the
 * original had a `features` array, the copy keeps it as an empty array so the
 * row JSON still shows the expected shape without duplicating the tree.
 */
export function ownFeatureJson(feature: PmFeature): PmFeature {
  const own: PmFeature = { ...feature };
  if ('features' in own) own.features = [];
  return own;
}

/** Deep copy for JSON-shaped data (documents, features, parameter values). */
export function clonePmData<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** Parse and validate one feature's own JSON (children are tree-managed). */
export function parsePmFeatureJson(source: string): PmFeature {
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new PmFeatureError('json', detail);
  }
  validateFeature(parsed, '0', 0);
  const feature = parsed as PmFeature;
  if (Array.isArray(feature.features) && feature.features.length > 0) {
    throw featureError(
      '0',
      '"features" is managed by the tree and cannot be edited here',
    );
  }
  return feature;
}

/** Serialise a document in the same 2-space style used by the PM editor. */
export function serializePmFeatureCollection(
  document: PmFeatureCollection,
): string {
  return JSON.stringify(document, null, 2);
}

/** Resolve a numeric index path to the live feature object in a document. */
export function featureAtPath(
  document: PmFeatureCollection,
  indices: readonly number[],
): PmFeature | null {
  if (indices.length === 0) return null;
  let list: PmFeature[] | undefined = document.features;
  let feature: PmFeature | null = null;
  for (const index of indices) {
    if (!list || index < 0 || index >= list.length) return null;
    feature = list[index];
    list = feature.features;
  }
  return feature;
}

/**
 * The sibling array that owns a feature. The root features live on the
 * document; deeper features live in their parent's `features` array.
 */
export function featureSiblingList(
  document: PmFeatureCollection,
  indices: readonly number[],
): PmFeature[] | null {
  if (indices.length === 0) return null;
  if (indices.length === 1) return document.features;
  const parent = featureAtPath(document, indices.slice(0, -1));
  return parent && Array.isArray(parent.features) ? parent.features : null;
}

/**
 * Default document used by feature extraction. Values that the feature itself
 * cannot supply (document name, timestamps, global dictionaries) are filled in.
 */
export function createPmFeatureCollection(
  root: PmFeature,
  name: string,
): PmFeatureCollection {
  return {
    type: 'FeatureCollection',
    features: [clonePmData(root)],
    name,
    data_type: 'param_model_data',
    time_stamp: Math.floor(Date.now() / 1000),
    properties_map: {},
    color: [0.32, 0.58, 0.92, 1],
    global_color: false,
    properties: {},
    model_global_param: {},
    model_input_features: [],
    task_context_key: null,
  };
}

/** Build the UI-tree representation; each row keeps only its own JSON. */
export function parsePmFeatureTree(
  source: string,
  nodeId: string,
  nodeName: string,
): PmFeatureTree {
  const document = parsePmFeatureCollection(source);
  let featureCount = 0;

  const build = (
    feature: PmFeature,
    indices: number[],
    depth: number,
  ): PmFeatureNode => {
    featureCount += 1;
    const path = indices.join('.');
    const geometry = feature.geometry;
    const creatorType = geometry.creator_type.trim();
    const isOperator = geometry.is_operator === true;
    const creatorGroup: PmFeatureGroup =
      geometry.creator_group ?? (isOperator ? 'operator' : 'creator');
    const grouped = isOperator || creatorGroup === 'operator';
    const children = (feature.features ?? []).map((child, index) =>
      build(child, [...indices, index], depth + 1),
    );

    return {
      path,
      indices,
      depth,
      name:
        stringProperty(feature.properties, 'name') ??
        `${creatorType} ${path}`,
      creatorType,
      creatorGroup,
      isOperator: grouped,
      feature: ownFeatureJson(feature),
      children,
    };
  };

  const roots = document.features.map((feature, index) =>
    build(feature, [index], 0),
  );

  return {
    nodeId,
    nodeName,
    document,
    roots,
    featureCount,
  };
}