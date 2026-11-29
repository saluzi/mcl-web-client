/**
 * PM "lite" JSON → full PM FeatureCollection conversion.
 *
 * A lite document is the compact tree produced by the smlibpy2json skill: its
 * root is a feature node itself (`type`, `features`, `group`, `coordinates`,
 * `parameters`, optional `name`, and root-only `model_global_param` / `color`)
 * with no FeatureCollection wrapper. A full PM script is recognised by
 * `"type": "FeatureCollection"`; everything else that is a JSON object with a
 * string `type` is treated as lite and wrapped here before it is sent to the
 * PM service.
 *
 * The conversion is pure and never throws for ordinary JSON values: callers
 * that receive unparsable or non-object input should keep the original source
 * and let the service report the error.
 */

export interface PmScriptNormalisation {
  /** Source to send to the PM service (converted when `converted` is true). */
  source: string;
  /** The parsed object; the converted FeatureCollection when converted. */
  document: Record<string, unknown> | null;
  /** True when a lite document was wrapped into a FeatureCollection. */
  converted: boolean;
}

type JsonRecord = Record<string, unknown>;

const DEFAULT_COLOR = [117, 152, 176, 0];

const isRecord = (value: unknown): value is JsonRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const text = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() ? value.trim() : null;

/**
 * True for a non-FeatureCollection JSON object with a usable node type. The
 * caller may still choose to keep unparsable input untouched.
 */
export function isLitePmDocument(value: unknown): value is JsonRecord {
  return isRecord(value) && value.type !== 'FeatureCollection' && Boolean(text(value.type));
}

function normalizeGroup(node: JsonRecord): string {
  const group = text(node.group);
  if (group === 'creator' || group === 'operator' || group === 'loader' || group === 'writer') {
    return group;
  }
  return node.is_operator === true ? 'operator' : 'creator';
}

function normalizeColor(value: unknown): number[] {
  if (
    Array.isArray(value) &&
    value.length === 4 &&
    value.every((entry) => typeof entry === 'number' && Number.isFinite(entry))
  ) {
    return [...value];
  }
  return [...DEFAULT_COLOR];
}

function featureProperties(node: JsonRecord, type: string): JsonRecord {
  const properties: JsonRecord = { TYPE: type };
  // The reference converter always writes a display name; fall back to the
  // creator type so feature-tree rows never lose their label.
  properties.name = text(node.name) ?? type;
  const description = text(node.description) ?? text(node.DESCRIPTION);
  if (description) properties.DESCRIPTION = description;
  if (isRecord(node.properties)) {
    Object.assign(properties, clone(node.properties));
  }
  return properties;
}

function convertNode(node: unknown): JsonRecord | null {
  if (!isRecord(node)) return null;
  const type = text(node.type);
  if (!type) return null;
  const group = normalizeGroup(node);
  const coordinates = Array.isArray(node.coordinates)
    ? clone(node.coordinates)
    : [];
  const parameters = isRecord(node.parameters) ? clone(node.parameters) : {};
  const assistIds = Array.isArray(node.assist_ids) ? clone(node.assist_ids) : null;
  const children = Array.isArray(node.features)
    ? node.features
        .map((child) => convertNode(child))
        .filter((child): child is JsonRecord => Boolean(child))
    : [];
  return {
    type: 'Feature',
    geometry: {
      type: 'MultiPoint',
      creator_type: type,
      is_operator:
        typeof node.is_operator === 'boolean'
          ? node.is_operator
          : group === 'operator',
      creator_group: group,
      coordinates,
      parameters,
      ...(assistIds ? { assist_shapes_id_list: assistIds } : {}),
    },
    properties: featureProperties(node, type),
    features: children,
  };
}

/**
 * Convert a lite document into a full PM FeatureCollection object.
 * Returns `null` when the value is not a usable lite document.
 */
export function convertLiteJsonToPmJson(lite: unknown): JsonRecord | null {
  if (!isLitePmDocument(lite)) return null;
  const root = convertNode(lite);
  if (!root) return null;
  const name = text(lite.name) ?? 'Model';
  return {
    type: 'FeatureCollection',
    features: [root],
    name,
    data_type: 'param_model_data',
    time_stamp: Math.floor(Date.now() / 1000),
    properties_map: isRecord(lite.properties_map) ? clone(lite.properties_map) : {},
    color: normalizeColor(lite.color),
    // The reference converter treats an explicit lite colour as a global one.
    global_color: Object.prototype.hasOwnProperty.call(lite, 'color'),
    properties: isRecord(lite.properties) ? clone(lite.properties) : {},
    model_global_param: isRecord(lite.model_global_param)
      ? clone(lite.model_global_param)
      : {},
  };
}

/**
 * Normalise a PM script either as-is (FeatureCollection) or by converting a
 * lite document. Invalid JSON / non-object input is returned unchanged with
 * `document: null` so existing validation and error messages still apply.
 */
export function normalizePmScriptSource(source: string): PmScriptNormalisation {
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch {
    return { source, document: null, converted: false };
  }
  if (!isRecord(parsed)) {
    return { source, document: null, converted: false };
  }
  if (parsed.type === 'FeatureCollection') {
    return { source, document: parsed, converted: false };
  }
  const converted = convertLiteJsonToPmJson(parsed);
  if (!converted) {
    return { source, document: parsed, converted: false };
  }
  return {
    source: JSON.stringify(converted, null, 2),
    document: converted,
    converted: true,
  };
}