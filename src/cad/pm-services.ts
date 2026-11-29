/**
 * Registry of PM services.
 *
 * A PM service is identified by its base URL. The registry owns the list, an
 * optional default service (used when a script's root creator is unknown) and
 * the creator_key -> service association learned from `/definitions`.
 *
 * The list is browser-local and deliberately independent of the server list:
 * each deployment can point the same page at any number of PM services. The
 * creator association is cached too, so a persisted PM node can still be sent
 * to the service that owns its root creator after a reload, before the
 * definitions endpoints answered.
 */
import { DEFAULT_PM_SERVICE_URL, normalizePmServiceUrl } from './pm-client';
import type { PmDefinitionSet } from './pm-definitions';

export const PM_SERVICES_STORAGE_KEY = 'mcl_web_pm_services';
export const PM_CREATOR_SERVICES_STORAGE_KEY = 'mcl_web_pm_creator_services';
const STORAGE_VERSION = 1;
const LEGACY_SERVICE_STORAGE_KEY = 'mcl_web_pm_url';

export interface PmService {
  /** Normalised base URL (no trailing slash); also the identity of the service. */
  url: string;
  /** Optional display name. */
  name: string;
}

export type PmServiceChangeType = 'add' | 'update' | 'remove' | 'default';

export interface PmServiceChange {
  type: PmServiceChangeType;
  /** New (or affected) base URL. */
  url: string;
  /** Previous base URL for an update. */
  previousUrl?: string;
}

interface PmServiceState {
  services: PmService[];
  defaultUrl: string | null;
}

const listeners = new Set<(change: PmServiceChange) => void>();
let creatorServices = new Map<string, string>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Private mode / quota: keep the in-memory registry usable.
  }
}

function removeStorage(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    // Ignore unavailable storage.
  }
}

function normaliseUrlList(value: unknown): string[] {
  if (typeof value !== 'string') return [];
  const urls: string[] = [];
  for (const part of value.split(/[\n,;]+/)) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    try {
      const url = normalizePmServiceUrl(trimmed);
      if (!urls.includes(url)) urls.push(url);
    } catch {
      // Skip malformed deployment defaults.
    }
  }
  return urls;
}

/** Build the initial list when nothing was saved in this browser. */
function seedServices(): PmService[] {
  // Existing users keep the single URL they configured before this feature.
  let urls: string[] = [];
  const legacy = readStorage(LEGACY_SERVICE_STORAGE_KEY);
  if (legacy?.trim()) {
    try {
      urls = [normalizePmServiceUrl(legacy)];
    } catch {
      urls = [];
    }
  }
  if (urls.length === 0) {
    const env = import.meta.env as Record<string, string | undefined>;
    urls = normaliseUrlList(env.VITE_PM_API_URLS);
    if (urls.length === 0) urls = normaliseUrlList(env.VITE_PM_API_URL);
  }
  if (urls.length === 0) urls = [DEFAULT_PM_SERVICE_URL];
  return urls.map((url) => ({ url, name: '' }));
}

function sanitiseState(value: unknown): PmServiceState | null {
  if (!isRecord(value) || value.version !== STORAGE_VERSION) return null;
  if (!Array.isArray(value.services)) return null;
  const services: PmService[] = [];
  for (const raw of value.services) {
    if (!isRecord(raw) || typeof raw.url !== 'string') continue;
    let url: string;
    try {
      url = normalizePmServiceUrl(raw.url);
    } catch {
      continue;
    }
    if (services.some((service) => service.url === url)) continue;
    services.push({
      url,
      name: typeof raw.name === 'string' ? raw.name.trim() : '',
    });
  }
  let defaultUrl = typeof value.defaultUrl === 'string' ? value.defaultUrl.trim() : null;
  if (defaultUrl) {
    try {
      defaultUrl = normalizePmServiceUrl(defaultUrl);
    } catch {
      defaultUrl = null;
    }
  }
  if (!defaultUrl || !services.some((service) => service.url === defaultUrl)) {
    defaultUrl = services[0]?.url ?? null;
  }
  return { services, defaultUrl };
}

function loadState(): PmServiceState {
  const raw = readStorage(PM_SERVICES_STORAGE_KEY);
  if (raw) {
    try {
      const parsed = sanitiseState(JSON.parse(raw) as unknown);
      if (parsed) return parsed;
    } catch {
      // Fall through to the migration/default list.
    }
  }
  const services = seedServices();
  return { services, defaultUrl: services[0]?.url ?? null };
}

let state: PmServiceState = loadState();

function mirrorLegacyDefault(): void {
  // Keep the old single-service key meaningful for code paths that still read
  // it (and for a downgrade). The registry remains the source of truth.
  if (state.defaultUrl && state.defaultUrl !== DEFAULT_PM_SERVICE_URL) {
    writeStorage(LEGACY_SERVICE_STORAGE_KEY, state.defaultUrl);
  } else {
    removeStorage(LEGACY_SERVICE_STORAGE_KEY);
  }
}

function persist(): void {
  writeStorage(
    PM_SERVICES_STORAGE_KEY,
    JSON.stringify({
      version: STORAGE_VERSION,
      defaultUrl: state.defaultUrl,
      services: state.services,
    }),
  );
  mirrorLegacyDefault();
}


function notify(change: PmServiceChange): void {
  for (const listener of [...listeners]) {
    try {
      listener(change);
    } catch {
      // A broken listener must not prevent the registry from updating.
    }
  }
}

export function subscribePmServices(
  listener: (change: PmServiceChange) => void,
): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getPmServices(): PmService[] {
  return state.services.map((service) => ({ ...service }));
}

export function getPmServiceByUrl(url: string | null | undefined): PmService | null {
  if (!url) return null;
  const service = state.services.find((candidate) => candidate.url === url);
  return service ? { ...service } : null;
}

export function getDefaultPmService(): PmService | null {
  const url = state.defaultUrl;
  if (!url) return null;
  const service = state.services.find((candidate) => candidate.url === url);
  return service ? { ...service } : null;
}

export function getPmServiceLabel(service: PmService | null | undefined): string {
  if (!service) return '';
  return service.name.trim() || service.url;
}

export function getPmServiceEndpoint(url: string, path: string): string {
  return `${url}${path}`;
}

/** Add a service; the URL must be new after normalisation. */
export function addPmService(input: { url: string; name?: string }): PmService {
  const url = normalizePmServiceUrl(input.url);
  if (state.services.some((service) => service.url === url)) {
    throw new Error(`PM service already exists: ${url}`);
  }
  const service: PmService = { url, name: (input.name ?? '').trim() };
  state.services.push(service);
  if (!state.defaultUrl) state.defaultUrl = url;
  persist();
  notify({ type: 'add', url });
  return { ...service };
}

/**
 * Change a service's optional name and/or base URL. When the URL changes, all
 * PM nodes created by the caller should follow it; the change event carries the
 * previous URL so the app can update persisted node metadata.
 */
export function updatePmService(
  previousUrl: string,
  input: { url: string; name?: string },
): PmService {
  const index = state.services.findIndex((service) => service.url === previousUrl);
  if (index < 0) throw new Error(`Unknown PM service: ${previousUrl}`);
  const url = normalizePmServiceUrl(input.url);
  if (state.services.some((service) => service.url === url && service.url !== previousUrl)) {
    throw new Error(`PM service already exists: ${url}`);
  }
  const service: PmService = {
    url,
    name:
      input.name === undefined
        ? state.services[index].name
        : input.name.trim(),
  };
  state.services[index] = service;
  if (state.defaultUrl === previousUrl) state.defaultUrl = url;
  if (previousUrl !== url) {
    for (const [key, value] of creatorServices) {
      if (value === previousUrl) creatorServices.set(key, url);
    }
    persistCreatorServices();
  }
  persist();
  notify({ type: 'update', url, previousUrl });
  return { ...service };
}

export function removePmService(url: string): void {
  const index = state.services.findIndex((service) => service.url === url);
  if (index < 0) throw new Error(`Unknown PM service: ${url}`);
  state.services.splice(index, 1);
  if (state.defaultUrl === url) {
    state.defaultUrl = state.services[0]?.url ?? null;
  }
  for (const [key, value] of creatorServices) {
    if (value === url) creatorServices.delete(key);
  }
  persistCreatorServices();
  persist();
  notify({ type: 'remove', url });
}

export function setDefaultPmService(url: string): void {
  if (!state.services.some((service) => service.url === url)) {
    throw new Error(`Unknown PM service: ${url}`);
  }
  if (state.defaultUrl === url) return;
  state.defaultUrl = url;
  persist();
  notify({ type: 'default', url });
}

// ---------- creator_key -> service association ----------

function readCreatorServices(): void {
  const raw = readStorage(PM_CREATOR_SERVICES_STORAGE_KEY);
  if (!raw) return;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!isRecord(parsed) || !isRecord(parsed.services)) return;
    const known = new Set(state.services.map((service) => service.url));
    for (const [key, value] of Object.entries(parsed.services)) {
      if (typeof value === 'string' && known.has(value)) {
        creatorServices.set(key, value);
      }
    }
  } catch {
    // A malformed cache only costs one extra definitions lookup.
  }
}

function persistCreatorServices(): void {
  writeStorage(
    PM_CREATOR_SERVICES_STORAGE_KEY,
    JSON.stringify({
      version: STORAGE_VERSION,
      services: Object.fromEntries(creatorServices),
    }),
  );
}

/** Refresh the creator association from an aggregated definitions set. */
export function registerPmCreatorServices(definitions: PmDefinitionSet): void {
  for (const group of definitions.groups) {
    for (const entry of group.creators) {
      if (entry.serviceUrl && entry.key) {
        creatorServices.set(entry.key, entry.serviceUrl);
      }
    }
  }
  const known = new Set(state.services.map((service) => service.url));
  for (const [key, value] of creatorServices) {
    if (!known.has(value)) creatorServices.delete(key);
  }
  persistCreatorServices();
}

export function getPmCreatorServiceUrl(creatorKey: string | null | undefined): string | null {
  if (!creatorKey) return null;
  return creatorServices.get(creatorKey) ?? null;
}

/** The root feature's `creator_type`, or null for malformed/non-PM scripts. */
export function pmRootCreatorType(source: string): string | null {
  try {
    const document = JSON.parse(source) as {
      features?: Array<{ geometry?: { creator_type?: unknown } }>;
    };
    const type = document?.features?.[0]?.geometry?.creator_type;
    return typeof type === 'string' && type.trim() ? type.trim() : null;
  } catch {
    return null;
  }
}

export function resolvePmServiceForCreator(
  creatorKey: string | null | undefined,
): PmService | null {
  const url = getPmCreatorServiceUrl(creatorKey);
  if (url) {
    const service = getPmServiceByUrl(url);
    if (service) return service;
    creatorServices.delete(creatorKey as string);
    persistCreatorServices();
  }
  return null;
}

/**
 * Resolve the service for one PM script. A node's remembered service wins;
 * otherwise the root creator's registered service, then the default service,
 * then the first configured service. This keeps legacy/imported nodes usable
 * before their definitions have been fetched.
 */
export function resolvePmServiceForScript(
  source: string,
  preferredUrl?: string | null,
): PmService | null {
  // The creator association is the authoritative routing (the same key is
  // assumed unique across services). A node's remembered URL is the fallback
  // when its creator is unknown, e.g. before definitions were fetched.
  const creator = pmRootCreatorType(source);
  const byCreator = resolvePmServiceForCreator(creator);
  if (byCreator) return byCreator;
  const preferred = getPmServiceByUrl(preferredUrl);
  if (preferred) return preferred;
  return getDefaultPmService() ?? getPmServiceByUrl(state.services[0]?.url ?? null);
}

readCreatorServices();