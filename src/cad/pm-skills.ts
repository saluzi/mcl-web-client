/**
 * PM service skill discovery.
 *
 * Each configured PM service may publish assistant skills at
 * `POST /api/v1/pm/skills`. The response is a list of
 * `{ name, version, compression, content }` objects where `content` is a
 * base64-encoded ZIP or tar.gz archive. Deployment and archive validation live
 * in the assistant bridge; this module only discovers and normalises the
 * catalogue, and treats a missing endpoint as "this service has no skills".
 */
import { getPmTimeoutSeconds } from './pm-client';

export const PM_SKILLS_PATH = '/api/v1/pm/skills';
const MAX_SKILLS_PER_SERVICE = 500;

export type PmSkillCompression = 'zip' | 'tar.gz';

export interface PmSkillPackage {
  name: string;
  version: string;
  compression: PmSkillCompression;
  /** Base64-encoded ZIP or tar.gz archive. */
  content: string;
  /** Base URL of the service that published the skill. */
  serviceUrl: string;
}

export interface PmSkillsFetchResult {
  serviceUrl: string;
  skills: PmSkillPackage[];
  /** The service answered 404/405/501: it does not implement the endpoint. */
  unsupported: boolean;
  error: string | null;
}

export interface FetchPmSkillsOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeCompression(value: unknown): PmSkillCompression {
  const text = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (text === 'zip') return 'zip';
  if (text === 'tar.gz' || text === 'tgz') return 'tar.gz';
  throw new Error(`Unsupported skill compression: ${text || '(missing)'}`);
}

export function parsePmSkillsPayload(
  payload: unknown,
  serviceUrl: string,
): PmSkillPackage[] {
  if (!Array.isArray(payload)) {
    throw new Error('The skills response is not a list');
  }
  if (payload.length > MAX_SKILLS_PER_SERVICE) {
    throw new Error(`The service returned more than ${MAX_SKILLS_PER_SERVICE} skills`);
  }
  const skills: PmSkillPackage[] = [];
  const seen = new Set<string>();
  payload.forEach((raw, index) => {
    if (!isRecord(raw)) {
      throw new Error(`Skill ${index + 1} is not an object`);
    }
    const name = typeof raw.name === 'string' ? raw.name.trim() : '';
    const version = typeof raw.version === 'string' ? raw.version.trim() : '';
    const content = typeof raw.content === 'string' ? raw.content.trim() : '';
    if (!name) throw new Error(`Skill ${index + 1} has no name`);
    if (!version) throw new Error(`Skill "${name}" has no version`);
    if (!content) throw new Error(`Skill "${name}" has no archive content`);
    const compression = normalizeCompression(raw.compression);
    // The contract asks services to use unique names. Keep the first entry so
    // duplicate names from one response cannot make deployment order-dependent.
    if (seen.has(name)) return;
    seen.add(name);
    skills.push({ name, version, compression, content, serviceUrl });
  });
  return skills;
}

/**
 * Ask one PM service for its skills. Failures are reported in the result so a
 * broken service cannot stop the other services from deploying theirs.
 */
export async function fetchPmSkillsFromService(
  serviceUrl: string,
  options: FetchPmSkillsOptions = {},
): Promise<PmSkillsFetchResult> {
  const base = serviceUrl.replace(/\/+$/, '');
  const endpoint = `${base}${PM_SKILLS_PATH}`;
  const timeoutSeconds = getPmTimeoutSeconds();
  const timeoutMs =
    typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs)
      ? Math.max(100, options.timeoutMs)
      : Math.round(timeoutSeconds * 1000);
  const controller = new AbortController();
  let callerAborted = false;
  const cancelFromCaller = (): void => {
    callerAborted = true;
    controller.abort();
  };
  if (options.signal?.aborted) {
    return { serviceUrl: base, skills: [], unsupported: false, error: 'cancelled' };
  }
  options.signal?.addEventListener('abort', cancelFromCaller, { once: true });
  const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);
  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'X-MCL-Client': 'mcl-web-client',
      },
      body: '{}',
      signal: controller.signal,
    });
  } catch (error) {
    globalThis.clearTimeout(timer);
    options.signal?.removeEventListener('abort', cancelFromCaller);
    if (callerAborted || options.signal?.aborted) {
      return { serviceUrl: base, skills: [], unsupported: false, error: 'cancelled' };
    }
    if (error instanceof DOMException && error.name === 'AbortError') {
      return {
        serviceUrl: base,
        skills: [],
        unsupported: false,
        error: `timeout after ${timeoutSeconds} s`,
      };
    }
    return {
      serviceUrl: base,
      skills: [],
      unsupported: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
  globalThis.clearTimeout(timer);
  options.signal?.removeEventListener('abort', cancelFromCaller);

  if (response.status === 404 || response.status === 405 || response.status === 501) {
    return { serviceUrl: base, skills: [], unsupported: true, error: null };
  }
  if (!response.ok) {
    let detail = response.statusText;
    try {
      const text = (await response.text()).trim();
      if (text) detail = text.slice(0, 300);
    } catch {
      // Keep the status text.
    }
    return {
      serviceUrl: base,
      skills: [],
      unsupported: false,
      error: `HTTP ${response.status}: ${detail}`,
    };
  }
  if (response.status === 204) {
    return { serviceUrl: base, skills: [], unsupported: false, error: null };
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch (error) {
    return {
      serviceUrl: base,
      skills: [],
      unsupported: false,
      error: `invalid JSON: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  try {
    return {
      serviceUrl: base,
      skills: parsePmSkillsPayload(payload, base),
      unsupported: false,
      error: null,
    };
  } catch (error) {
    return {
      serviceUrl: base,
      skills: [],
      unsupported: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}