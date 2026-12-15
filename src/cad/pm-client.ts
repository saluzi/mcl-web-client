/**
 * Client for the remote PM evaluation service.
 *
 * PM nodes store a JSON script. Unlike geometry-node scripts (which run in the
 * browser with the live OCCT module), a PM script is evaluated by an external
 * HTTP service that returns serialised BREP primitives. The script is sent to
 * the service verbatim - JSON syntax is the service's responsibility - and this
 * module validates and normalises the response shape; decoding BREP into live
 * TopoDS shapes happens in the kernel.
 */
import { normalizePmColor, type PmRgbColor } from './pm-color';

export interface PmDomain {
  id: string;
  type: string;
  obj: Record<string, unknown>;
}

export interface PmPrimitive {
  name: string;
  brep: string;
  properties: Record<string, unknown>;
  bytes: number | null;
  domain: PmDomain | null;
  /**
   * Optional service-provided RGB colour (each component 0..1). Invalid or
   * missing values are `null`; the primitive still renders with the node
   * colour.
   */
  color: PmRgbColor | null;
}

export interface PmEvaluateResult {
  ok: boolean;
  format: 'brep';
  unit: string | null;
  primitives: PmPrimitive[];
  /**
   * Every primitive object from the response, including entries that carry no
   * BREP (or no `brep` field at all). The app's execution-results panel shows
   * these raw objects; BREP decoding still uses `primitives`, which contains
   * the entries with a non-empty BREP only.
   */
  rawPrimitives: Record<string, unknown>[];
  /** The `/api/v1/pm/evaluate` response object, preserved verbatim. */
  rawResponse: Record<string, unknown>;
  requestId: string | null;
  elapsedMs: number | null;
}

export type PmErrorCode =
  | 'network'
  | 'timeout'
  | 'http'
  | 'service'
  | 'invalid-response'
  | 'decode'
  | 'cancelled';

export class PmClientError extends Error {
  readonly code: PmErrorCode;
  readonly status: number | null;

  constructor(code: PmErrorCode, message: string, status: number | null = null) {
    super(message);
    this.name = 'PmClientError';
    this.code = code;
    this.status = status;
  }
}

/** True when a PM operation was stopped by the user, not by a failure. */
export function isPmCancelledError(error: unknown): boolean {
  return error instanceof PmClientError && error.code === 'cancelled';
}

const configuredEndpoint = (
  import.meta.env.VITE_PM_API_URL as string | undefined
)?.trim();
const configuredTimeout = Number(import.meta.env.VITE_PM_TIMEOUT_MS);

/** Environment/default address used when the user has not overridden it. */
export const DEFAULT_PM_SERVICE_URL = (
  configuredEndpoint || 'http://127.0.0.1:8000'
).replace(/\/+$/, '');
export const PM_EVALUATE_PATH = '/api/v1/pm/evaluate';
const PM_KNOWN_ENDPOINT_PATHS = [
  PM_EVALUATE_PATH,
  '/api/v1/pm/definitions',
  '/api/v1/pm/init',
  '/api/v1/pm/upload',
  '/api/v1/pm/skills',
];
export const PM_TIMEOUT_MS =
  Number.isFinite(configuredTimeout) && configuredTimeout > 0 ? configuredTimeout : 20_000;
/** Build-time timeout expressed in seconds (the Settings unit). */
export const DEFAULT_PM_TIMEOUT_S = PM_TIMEOUT_MS / 1000;
export const PM_TIMEOUT_MIN_S = 1;
export const PM_TIMEOUT_MAX_S = 3600;

/** Browser-local override. Settings are not synced to any server yet. */
const PM_SERVICE_STORAGE_KEY = 'mcl_web_pm_url';
const PM_TIMEOUT_STORAGE_KEY = 'mcl_web_pm_timeout_s';

/**
 * Normalise a user-entered service address. Bare hosts get an `http://`
 * scheme, trailing slashes and an accidentally pasted evaluate path are
 * removed, and only http(s) URLs are accepted.
 */
export function normalizePmServiceUrl(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) throw new Error('The service address is empty');
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)
    ? trimmed
    : `http://${trimmed}`;

  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    throw new Error(`Invalid service address: ${value}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`Unsupported protocol: ${url.protocol}`);
  }

  let path = url.pathname.replace(/\/+$/, '');
  for (const known of PM_KNOWN_ENDPOINT_PATHS) {
    if (path.endsWith(known)) {
      path = path.slice(0, -known.length).replace(/\/+$/, '');
      break;
    }
  }
  return `${url.origin}${path}`;
}

export function getDefaultPmServiceUrl(): string {
  return DEFAULT_PM_SERVICE_URL;
}

/** Current service base address (stored override or the build default). */
export function getPmServiceUrl(): string {
  try {
    const stored = localStorage.getItem(PM_SERVICE_STORAGE_KEY);
    if (stored) return normalizePmServiceUrl(stored);
  } catch {
    // Ignore unreadable or malformed storage.
  }
  return DEFAULT_PM_SERVICE_URL;
}

/**
 * Persist a new service base address. Passing `null` (or an empty string)
 * removes the override and restores the build default. Returns the effective
 * address so callers can reflect normalisation in the UI.
 */
export function setPmServiceUrl(value: string | null): string {
  if (value === null || !value.trim()) {
    try {
      localStorage.removeItem(PM_SERVICE_STORAGE_KEY);
    } catch {
      // Storage may be unavailable in private contexts.
    }
    return DEFAULT_PM_SERVICE_URL;
  }
  const normalized = normalizePmServiceUrl(value);
  try {
    localStorage.setItem(PM_SERVICE_STORAGE_KEY, normalized);
  } catch {
    // Storage may be unavailable in private contexts.
  }
  return normalized;
}

/** Full evaluate URL. `serviceUrl` overrides the legacy single-service setting. */
export function getPmEndpoint(serviceUrl?: string | null): string {
  return `${serviceUrl?.trim() || getPmServiceUrl()}${PM_EVALUATE_PATH}`;
}

/**
 * Validate a timeout entered in seconds. Zero/negative and non-numeric
 * values are rejected; out-of-range values are clamped so a typo cannot
 * produce a request that aborts immediately or hangs for hours.
 */
export function normalizePmTimeoutSeconds(value: string | number): number {
  const seconds = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isFinite(seconds) || seconds <= 0) {
    throw new Error(`Invalid timeout: ${value}`);
  }
  const clamped = Math.min(PM_TIMEOUT_MAX_S, Math.max(PM_TIMEOUT_MIN_S, seconds));
  return Math.round(clamped * 10) / 10;
}

/** Response timeout for the next evaluate call, in seconds. */
export function getPmTimeoutSeconds(): number {
  try {
    const stored = localStorage.getItem(PM_TIMEOUT_STORAGE_KEY);
    if (stored) return normalizePmTimeoutSeconds(stored);
  } catch {
    // Ignore unreadable or malformed storage.
  }
  return DEFAULT_PM_TIMEOUT_S;
}

/**
 * Persist a new response timeout in seconds. Passing `null` (or an empty
 * string) removes the override and restores the build-time default. Returns
 * the effective, normalised value so callers can reflect it in the UI.
 */
export function setPmTimeoutSeconds(value: string | number | null): number {
  if (value === null || String(value).trim() === '') {
    try {
      localStorage.removeItem(PM_TIMEOUT_STORAGE_KEY);
    } catch {
      // Storage may be unavailable in private contexts.
    }
    return DEFAULT_PM_TIMEOUT_S;
  }
  const normalized = normalizePmTimeoutSeconds(value);
  try {
    localStorage.setItem(PM_TIMEOUT_STORAGE_KEY, String(normalized));
  } catch {
    // Storage may be unavailable in private contexts.
  }
  return normalized;
}

/** Browser-local switch for evaluating PM nodes right after an edit. */
const PM_AUTO_EXECUTE_STORAGE_KEY = 'mcl_web_pm_auto_execute';

export function getPmAutoExecute(): boolean {
  try {
    return localStorage.getItem(PM_AUTO_EXECUTE_STORAGE_KEY) !== '0';
  } catch {
    return true;
  }
}

export function setPmAutoExecute(enabled: boolean): void {
  try {
    localStorage.setItem(PM_AUTO_EXECUTE_STORAGE_KEY, enabled ? '1' : '0');
  } catch {
    // Storage may be unavailable in private contexts.
  }
}


/** Browser-local switch for batching PM imports into one evaluate request. */
const PM_BATCH_EVALUATE_STORAGE_KEY = 'mcl_web_pm_batch_evaluate';

export function getPmBatchEvaluate(): boolean {
  try {
    return localStorage.getItem(PM_BATCH_EVALUATE_STORAGE_KEY) !== '0';
  } catch {
    return true;
  }
}

export function setPmBatchEvaluate(enabled: boolean): void {
  try {
    localStorage.setItem(PM_BATCH_EVALUATE_STORAGE_KEY, enabled ? '1' : '0');
  } catch {
    // Storage may be unavailable in private contexts.
  }
}

/** Starting point for the PM script editor. The grammar is owned by the
 * service; the prototype ignores the document body. */
export const SAMPLE_PM_SCRIPT = `{
  "type": "FeatureCollection",
  "features": [
    {
      "type": "Feature",
      "geometry": {
        "type": "MultiPoint",
        "creator_type": "Fuse",
        "is_operator": true,
        "creator_group": "operator",
        "coordinates": [],
        "parameters": {},
        "color": [0.32, 0.58, 0.92, 1],
        "context": { "invoker_id": null },
        "assist_shapes_id_list": []
      },
      "properties": { "name": "Fuse_Root" },
      "features": [
        {
          "type": "Feature",
          "geometry": {
            "type": "MultiPoint",
            "creator_type": "Cylinder",
            "is_operator": false,
            "creator_group": "creator",
            "coordinates": [[0, 0, 0]],
            "parameters": { "radius": 10, "height": 36 }
          },
          "properties": { "name": "Cylinder_1" },
          "features": []
        },
        {
          "type": "Feature",
          "geometry": {
            "type": "MultiPoint",
            "creator_type": "Sphere",
            "is_operator": false,
            "creator_group": "creator",
            "coordinates": [[0, 0, 36]],
            "parameters": { "radius": 12 }
          },
          "properties": { "name": "Sphere_1" },
          "features": []
        }
      ]
    }
  ],
  "name": "fuse_cylinder_sphere",
  "data_type": "param_model_data",
  "time_stamp": 1735689600,
  "properties_map": {},
  "color": [0.32, 0.58, 0.92, 1],
  "global_color": false,
  "properties": {},
  "model_global_param": {},
  "model_input_features": [],
  "task_context_key": null
}
`;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function invalidResponse(message: string): PmClientError {
  return new PmClientError('invalid-response', message);
}

/**
 * Validate and normalise a PM evaluation response.
 *
 * The service contract is deliberately small: a primitive may carry a BREP
 * document, a domain payload, or both. A primitive without a non-empty `brep`
 * is legal - it simply contributes no OCC shape - so a PM node may evaluate to
 * zero bodies (for example a pure VTK result). Such entries stay in
 * `rawPrimitives` and are omitted from `primitives`. `properties`, `bytes` and
 * the optional domain triple
 * (`domain_id` / `domain_type` / `domain_obj`) are carried through for callers
 * that need them. The domain fields must be either all present or all absent.
 */
export function parsePmResponse(payload: unknown): PmEvaluateResult {
  if (!isRecord(payload)) {
    throw invalidResponse('The response is not a JSON object');
  }

  if (payload.ok !== undefined) {
    if (typeof payload.ok !== 'boolean') {
      throw invalidResponse('The response field "ok" must be a boolean');
    }
    if (!payload.ok) {
      const errorRecord = isRecord(payload.error) ? payload.error : null;
      const message =
        errorRecord && typeof errorRecord.message === 'string'
          ? errorRecord.message.trim()
          : '';
      throw new PmClientError(
        'service',
        message || 'The PM service reported a failure',
      );
    }
  }

  if (payload.format !== undefined) {
    if (
      typeof payload.format !== 'string' ||
      payload.format.toLowerCase() !== 'brep'
    ) {
      throw invalidResponse(`Unsupported response format: ${String(payload.format)}`);
    }
  }
  if (payload.unit !== undefined && typeof payload.unit !== 'string') {
    throw invalidResponse('The response field "unit" must be a string');
  }
  if (payload.requestId !== undefined && typeof payload.requestId !== 'string') {
    throw invalidResponse('The response field "requestId" must be a string');
  }
  if (
    payload.elapsedMs !== undefined &&
    (typeof payload.elapsedMs !== 'number' || !Number.isFinite(payload.elapsedMs))
  ) {
    throw invalidResponse('The response field "elapsedMs" must be a number');
  }

  const list = payload.primitives;
  if (!Array.isArray(list)) {
    throw invalidResponse('The response has no "primitives" array');
  }

  const primitives: PmPrimitive[] = [];
  const rawPrimitives: Record<string, unknown>[] = [];
  list.forEach((entry, index) => {
    if (!isRecord(entry)) {
      throw invalidResponse(`Primitive ${index + 1} is not a JSON object`);
    }
    rawPrimitives.push(entry);

    const format = entry.format === undefined ? 'brep' : entry.format;
    if (typeof format !== 'string' || format.toLowerCase() !== 'brep') {
      throw invalidResponse(
        `Primitive ${index + 1} uses unsupported format: ${String(format)}`,
      );
    }
    // A primitive without a BREP document is legal: it carries no OCC shape
    // (for example a VTK dataset). A missing, null or whitespace-only value
    // all mean "no BREP"; only a non-string payload is malformed.
    const brep = entry.brep;
    if (brep !== undefined && brep !== null && typeof brep !== 'string') {
      throw invalidResponse(`Primitive ${index + 1} has a non-string "brep"`);
    }
    if (typeof brep !== 'string' || !brep.trim()) return;

    const name = typeof entry.name === 'string' ? entry.name.trim() : '';
    if (!name) {
      throw invalidResponse(`Primitive ${index + 1} has no name`);
    }

    let properties: Record<string, unknown> = {};
    if (entry.properties !== undefined) {
      if (!isRecord(entry.properties)) {
        throw invalidResponse(`Primitive "${name}" has invalid "properties"`);
      }
      properties = entry.properties;
    }

    let bytes: number | null = null;
    if (entry.bytes !== undefined) {
      if (
        typeof entry.bytes !== 'number' ||
        !Number.isFinite(entry.bytes) ||
        entry.bytes < 0
      ) {
        throw invalidResponse(`Primitive "${name}" has invalid "bytes"`);
      }
      bytes = entry.bytes;
    }

    let domain: PmDomain | null = null;
    const hasDomainId = 'domain_id' in entry;
    const hasDomainType = 'domain_type' in entry;
    const hasDomainObj = 'domain_obj' in entry;
    if (hasDomainId || hasDomainType || hasDomainObj) {
      if (!hasDomainId || !hasDomainType || !hasDomainObj) {
        throw invalidResponse(
          `Primitive "${name}" must provide domain_id, domain_type and domain_obj together`,
        );
      }
      if (typeof entry.domain_id !== 'string') {
        throw invalidResponse(`Primitive "${name}" has a non-string domain_id`);
      }
      if (typeof entry.domain_type !== 'string') {
        throw invalidResponse(`Primitive "${name}" has a non-string domain_type`);
      }
      if (!isRecord(entry.domain_obj)) {
        throw invalidResponse(`Primitive "${name}" has a non-object domain_obj`);
      }
      domain = {
        id: entry.domain_id,
        type: entry.domain_type,
        obj: entry.domain_obj,
      };
    }

    primitives.push({
      name,
      brep,
      properties,
      bytes,
      domain,
      color: normalizePmColor(entry.color),
    });
  });

  // Zero usable primitives is not an error: the PM node may legitimately own
  // no OCC bodies, for example when the service only returns VTK datasets.
  return {
    ok: true,
    format: 'brep',
    unit: typeof payload.unit === 'string' ? payload.unit : null,
    primitives,
    rawPrimitives,
    rawResponse: payload,
    requestId: typeof payload.requestId === 'string' ? payload.requestId : null,
    elapsedMs: typeof payload.elapsedMs === 'number' ? payload.elapsedMs : null,
  };
}

/**
 * Ask the PM service to evaluate the script. The script is sent verbatim:
 * syntax and semantic validation belong to the service, so the client performs
 * no local JSON parsing. Network failures, timeouts, non-2xx responses and
 * malformed payloads surface as PmClientError so the UI can localise them.
 */
export interface RunPmScriptOptions {
  /** Cooperative cancellation from the UI (aborts the HTTP request). */
  signal?: AbortSignal;
  /** Base URL of the PM service that owns the script. */
  serviceUrl?: string;
}

export type PmBatchResult =
  | { ok: true; result: PmEvaluateResult }
  | { ok: false; error: PmClientError };

/**
 * POST a JSON body to the PM service and return its parsed JSON payload.
 * Request lifecycle, timeout, cancellation and HTTP error handling are shared
 * by the single-script and batch endpoints.
 */
async function postPmRequest(
  body: string,
  options: RunPmScriptOptions = {},
): Promise<unknown> {
  const endpoint = getPmEndpoint(options.serviceUrl);
  const timeoutSeconds = getPmTimeoutSeconds();
  const timeoutMs = Math.round(timeoutSeconds * 1000);
  const controller = new AbortController();
  const cancelFromCaller = (): void => controller.abort();
  if (options.signal?.aborted) {
    throw new PmClientError('cancelled', 'The PM evaluation was cancelled');
  }
  options.signal?.addEventListener('abort', cancelFromCaller, { once: true });
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'X-MCL-Client': 'mcl-web-client',
      },
      body,
      signal: controller.signal,
    });
  } catch (error) {
    window.clearTimeout(timer);
    options.signal?.removeEventListener('abort', cancelFromCaller);
    if (options.signal?.aborted) {
      throw new PmClientError('cancelled', 'The PM evaluation was cancelled');
    }
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw new PmClientError(
        'timeout',
        `The service did not answer within ${timeoutSeconds} s`,
      );
    }
    const detail = error instanceof Error ? error.message : String(error);
    throw new PmClientError('network', detail);
  }
  window.clearTimeout(timer);
  options.signal?.removeEventListener('abort', cancelFromCaller);

  if (!response.ok) {
    let detail = response.statusText;
    try {
      const text = await response.text();
      if (text.trim()) {
        try {
          const body = JSON.parse(text) as Record<string, unknown>;
          const serviceError = isRecord(body.error) ? body.error.message : body.message;
          if (typeof serviceError === 'string' && serviceError.trim()) {
            detail = serviceError.trim();
          } else {
            detail = text.trim().slice(0, 300);
          }
        } catch {
          detail = text.trim().slice(0, 300);
        }
      }
    } catch {
      // Keep the status text.
    }
    throw new PmClientError(
      'http',
      `The service answered ${response.status}: ${detail}`,
      response.status,
    );
  }

  try {
    return await response.json();
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new PmClientError('invalid-response', `Invalid JSON response: ${detail}`);
  }
}

/**
 * Ask the PM service to evaluate one script. The script is sent verbatim:
 * syntax and semantic validation belong to the service, so the client performs
 * no local JSON parsing.
 */
export async function runPmScript(
  source: string,
  options: RunPmScriptOptions = {},
): Promise<PmEvaluateResult> {
  return parsePmResponse(await postPmRequest(source, options));
}

/**
 * Evaluate several PM scripts in one request. The service receives a JSON
 * array and returns one result envelope per item, in the same form used by the
 * single-script endpoint. Local parse or per-item service failures are
 * reported in the corresponding result slot so one bad script does not discard
 * the rest of the batch.
 */
export async function runPmScripts(
  sources: readonly string[],
  options: RunPmScriptOptions = {},
): Promise<PmBatchResult[]> {
  if (sources.length === 0) return [];
  const results: Array<PmBatchResult | null> = new Array(sources.length).fill(null);
  const documents: unknown[] = [];
  const sourceIndexes: number[] = [];
  sources.forEach((source, index) => {
    try {
      documents.push(JSON.parse(source.replace(/^﻿/, '')));
      sourceIndexes.push(index);
    } catch (error) {
      results[index] = {
        ok: false,
        error: new PmClientError(
          'invalid-response',
          `Invalid PM script JSON: ${
            error instanceof Error ? error.message : String(error)
          }`,
        ),
      };
    }
  });
  if (documents.length === 0) {
    return results.map(
      (entry) =>
        entry ?? {
          ok: false,
          error: new PmClientError('invalid-response', 'No valid PM scripts in batch'),
        },
    );
  }

  const payload = await postPmRequest(JSON.stringify(documents), options);
  if (!Array.isArray(payload)) {
    throw new PmClientError('invalid-response', 'Batch response is not a JSON array');
  }
  if (payload.length !== documents.length) {
    throw new PmClientError(
      'invalid-response',
      `Batch response has ${payload.length} item(s); expected ${documents.length}`,
    );
  }
  payload.forEach((entry, index) => {
    const sourceIndex = sourceIndexes[index];
    if (sourceIndex === undefined) return;
    try {
      results[sourceIndex] = { ok: true, result: parsePmResponse(entry) };
    } catch (error) {
      results[sourceIndex] = {
        ok: false,
        error:
          error instanceof PmClientError
            ? error
            : new PmClientError(
                'invalid-response',
                error instanceof Error ? error.message : String(error),
              ),
      };
    }
  });
  return results.map(
    (entry) =>
      entry ?? {
        ok: false,
        error: new PmClientError('invalid-response', 'Batch response item is missing'),
      },
  );
}
