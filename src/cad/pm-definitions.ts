/**
 * PM model (creator) definitions.
 *
 * Every configured PM service publishes the creators it can instantiate through
 * `POST /api/v1/pm/definitions`. The app fetches each service once per page
 * load, attaches the owning service to every creator and merges the catalogues
 * into one tree for the picker and quick-add panels.
 *
 * Creator keys are assumed globally unique across services. The association is
 * what lets the app route `/init`, `/evaluate`, `/upload` and `/icons` back to
 * the service that published the creator.
 */
import type { PmService } from './pm-services';
import { PmClientError } from './pm-client';
import { getPmServicePath, postPmJson } from './pm-http';

export const PM_DEFINITIONS_PATH = '/api/v1/pm/definitions';
export const PM_CREATOR_GROUPS = ['loader', 'creator', 'operator', 'writer'] as const;

export type PmCreatorGroup = (typeof PM_CREATOR_GROUPS)[number];

/** One entry of a `creator_define` object, kept verbatim for `/pm/init`. */
export type PmCreatorDefine = Record<string, unknown>;

export interface PmCreatorEntry {
  /** `creator_key`: the unique identifier sent to `/api/v1/pm/init`. */
  key: string;
  group: PmCreatorGroup;
  /** The creator's JSON object exactly as returned by the service. */
  define: PmCreatorDefine;
  /** Display label (`define.label`, falling back to the key). */
  label: string;
  /** Service that published this creator. */
  serviceUrl: string;
  /** Optional service display name captured at fetch time. */
  serviceName: string;
  /** `creator_home` of the group that published this creator. */
  home: string;
  /** `creator_name` of the group that published this creator. */
  groupName: string;
}

export interface PmDefinitionGroup {
  /** `creator_name` from the service response, merged across services. */
  name: string;
  /** First `creator_home` seen for this group (creators carry their own home). */
  home: string;
  /** Every creator of this definition group, in service/response order. */
  creators: PmCreatorEntry[];
  /** Services that contributed at least one creator to this group. */
  serviceUrls: string[];
}

export interface PmDefinitionServiceSummary {
  url: string;
  name: string;
  creatorCount: number;
}

export interface PmDefinitionError {
  serviceUrl: string;
  serviceName: string;
  message: string;
}

export interface PmDefinitionSet {
  groups: PmDefinitionGroup[];
  creatorCount: number;
  /** Services included in this aggregate, including unavailable ones. */
  services: PmDefinitionServiceSummary[];
  /** Services whose definitions could not be loaded. */
  errors: PmDefinitionError[];
}

/** The payload a PM model picker returns, which is also `/pm/init`'s input. */
export interface PmModelSelection {
  creator_key: string;
  creator_group: PmCreatorGroup;
  creator_home: string;
  creator_define: PmCreatorDefine;
  /** Service that owns `creator_key`; used for init/evaluate/upload/icons. */
  serviceUrl?: string;
  /** Optional display name of that service. */
  serviceName?: string;
}

export function getPmDefinitionsEndpoint(): string {
  return getPmServicePath(PM_DEFINITIONS_PATH);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isCreatorGroup(value: unknown): value is PmCreatorGroup {
  return (
    typeof value === 'string' &&
    (PM_CREATOR_GROUPS as readonly string[]).includes(value)
  );
}

function invalidResponse(message: string): PmClientError {
  return new PmClientError('invalid-response', message);
}

/**
 * Validate the documented definitions envelope. Structural problems are
 * reported as `invalid-response`; individual creator metadata is optional
 * because creator groups differ in which fields they publish.
 */
export function parsePmDefinitions(payload: unknown): PmDefinitionSet {
  if (!isRecord(payload)) {
    throw invalidResponse('The definitions response is not a JSON object');
  }
  const rawGroups = payload.all_creator_define;
  if (!Array.isArray(rawGroups)) {
    throw invalidResponse('The response has no "all_creator_define" array');
  }

  const groups: PmDefinitionGroup[] = [];
  let creatorCount = 0;

  rawGroups.forEach((rawGroup, groupIndex) => {
    if (!isRecord(rawGroup)) {
      throw invalidResponse(`Creator group ${groupIndex + 1} is not a JSON object`);
    }
    const name =
      typeof rawGroup.creator_name === 'string' ? rawGroup.creator_name.trim() : '';
    if (!name) {
      throw invalidResponse(`Creator group ${groupIndex + 1} has no "creator_name"`);
    }
    if (typeof rawGroup.creator_home !== 'string') {
      throw invalidResponse(`Creator group "${name}" has no "creator_home"`);
    }
    if (!isRecord(rawGroup.creator_define)) {
      throw invalidResponse(`Creator group "${name}" has no "creator_define" object`);
    }

    const creators: PmCreatorEntry[] = [];
    for (const [rawKey, rawDefine] of Object.entries(rawGroup.creator_define)) {
      const key = rawKey.trim();
      if (!key) continue;
      if (!isRecord(rawDefine)) {
        throw invalidResponse(`Creator "${key}" is not a JSON object`);
      }
      if (!isCreatorGroup(rawDefine.creator_group)) {
        throw invalidResponse(
          `Creator "${key}" has an unsupported creator_group: ${String(
            rawDefine.creator_group,
          )}`,
        );
      }
      const label =
        typeof rawDefine.label === 'string' && rawDefine.label.trim()
          ? rawDefine.label.trim()
          : key;
      creators.push({
        key,
        group: rawDefine.creator_group,
        define: rawDefine,
        label,
        serviceUrl: '',
        serviceName: '',
        home: rawGroup.creator_home,
        groupName: name,
      });
    }

    creatorCount += creators.length;
    groups.push({ name, home: rawGroup.creator_home, creators, serviceUrls: [] });
  });

  return {
    groups,
    creatorCount,
    services: [],
    errors: [],
  };
}

function withService(
  set: PmDefinitionSet,
  service: PmService,
): PmDefinitionSet {
  return {
    ...set,
    groups: set.groups.map((group) => ({
      ...group,
      serviceUrls: [service.url],
      creators: group.creators.map((entry) => ({
        ...entry,
        serviceUrl: service.url,
        serviceName: service.name.trim(),
        home: group.home,
        groupName: group.name,
      })),
    })),
    services: [
      {
        url: service.url,
        name: service.name.trim(),
        creatorCount: set.creatorCount,
      },
    ],
  };
}

function mergeDefinitionSets(
  parts: Array<{ service: PmService; set: PmDefinitionSet }>,
  errors: PmDefinitionError[],
  allServices: readonly PmService[],
): PmDefinitionSet {
  const groups = new Map<string, PmDefinitionGroup>();
  const seenCreators = new Set<string>();
  let creatorCount = 0;

  for (const { set } of parts) {
    for (const group of set.groups) {
      let target = groups.get(group.name);
      if (!target) {
        target = {
          name: group.name,
          home: group.home,
          creators: [],
          serviceUrls: [],
        };
        groups.set(group.name, target);
      }
      if (!target.serviceUrls.includes(group.serviceUrls[0] ?? '')) {
        for (const url of group.serviceUrls) {
          if (url && !target.serviceUrls.includes(url)) target.serviceUrls.push(url);
        }
      }
      for (const entry of group.creators) {
        // Creator keys are the aggregation key. A duplicate would make
        // evaluate/init routing ambiguous, so the first service wins.
        if (seenCreators.has(entry.key)) continue;
        seenCreators.add(entry.key);
        target.creators.push(entry);
        creatorCount += 1;
      }
    }
  }

  const services: PmDefinitionServiceSummary[] = allServices.map((service) => {
    const part = parts.find((candidate) => candidate.service.url === service.url);
    return {
      url: service.url,
      name: service.name.trim(),
      creatorCount: part?.set.creatorCount ?? 0,
    };
  });

  return {
    groups: [...groups.values()].filter((group) => group.creators.length > 0),
    creatorCount,
    services,
    errors,
  };
}

interface DefinitionsCacheEntry {
  serviceUrl: string;
  promise: Promise<PmDefinitionSet>;
  result: PmDefinitionSet | null;
}

const cache = new Map<string, DefinitionsCacheEntry>();
let fetchCount = 0;
let lastAggregate: PmDefinitionSet | null = null;

/** Last resolved aggregate definition set, or `null` while it is loading/failed. */
export function getCachedPmDefinitions(): PmDefinitionSet | null {
  return lastAggregate;
}

/** Number of definition requests issued by this page (diagnostics/tests). */
export function getPmDefinitionsFetchCount(): number {
  return fetchCount;
}

/** Force the next load to fetch again (all services, or one base URL). */
export function clearPmDefinitionsCache(serviceUrl?: string): void {
  if (serviceUrl) cache.delete(serviceUrl);
  else cache.clear();
  lastAggregate = null;
}

function requestDefinitions(service: PmService): Promise<PmDefinitionSet> {
  return postPmJson(PM_DEFINITIONS_PATH, {}, service.url).then((payload) =>
    withService(parsePmDefinitions(payload), service),
  );
}

/**
 * Load one service's definitions once. Concurrent calls share the request; a
 * successful result stays cached until the page reloads or the cache is
 * cleared for that service.
 */
export function loadPmDefinitionsForService(service: PmService): Promise<PmDefinitionSet> {
  const key = service.url;
  const cached = cache.get(key);
  if (cached?.result) return Promise.resolve(cached.result);
  if (cached) return cached.promise;

  fetchCount += 1;
  const entry: DefinitionsCacheEntry = {
    serviceUrl: key,
    result: null,
    promise: Promise.resolve({
      groups: [],
      creatorCount: 0,
      services: [],
      errors: [],
    }),
  };
  entry.promise = requestDefinitions(service)
    .then((result) => {
      entry.result = result;
      return result;
    })
    .catch((error: unknown) => {
      if (cache.get(key) === entry) cache.delete(key);
      throw error;
    });
  cache.set(key, entry);
  return entry.promise;
}

/**
 * Fetch every configured service and merge the catalogues. A single failing
 * service does not hide the rest; the aggregate records it in `errors`. When
 * every service fails, the first error is thrown so the picker can show its
 * retry state.
 */
export async function loadAggregatedPmDefinitions(
  services: readonly PmService[],
): Promise<PmDefinitionSet> {
  if (services.length === 0) {
    const empty: PmDefinitionSet = {
      groups: [],
      creatorCount: 0,
      services: [],
      errors: [],
    };
    lastAggregate = empty;
    return empty;
  }

  const settled = await Promise.allSettled(
    services.map(async (service) => ({
      service,
      set: await loadPmDefinitionsForService(service),
    })),
  );
  const parts: Array<{ service: PmService; set: PmDefinitionSet }> = [];
  const errors: PmDefinitionError[] = [];
  settled.forEach((result, index) => {
    if (result.status === 'fulfilled') {
      parts.push(result.value);
      return;
    }
    const service = services[index];
    errors.push({
      serviceUrl: service.url,
      serviceName: service.name.trim(),
      message:
        result.reason instanceof Error ? result.reason.message : String(result.reason),
    });
  });

  if (parts.length === 0) {
    const first = errors[0];
    if (first) {
      const reason = settled.find(
        (result): result is PromiseRejectedResult => result.status === 'rejected',
      )?.reason;
      if (reason instanceof PmClientError) {
        throw new PmClientError(
          reason.code,
          `No PM service could provide definitions (${first.serviceName || first.serviceUrl}: ${first.message})`,
          reason.status,
        );
      }
      throw new PmClientError(
        'network',
        `No PM service could provide definitions (${first.serviceName || first.serviceUrl}: ${first.message})`,
      );
    }
    const empty: PmDefinitionSet = {
      groups: [],
      creatorCount: 0,
      services: [],
      errors: [],
    };
    lastAggregate = empty;
    return empty;
  }

  const aggregate = mergeDefinitionSets(parts, errors, services);
  lastAggregate = aggregate;
  return aggregate;
}

/**
 * Legacy single-service loader. Kept for callers that still address one
 * service; the app uses `loadAggregatedPmDefinitions(getPmServices())`.
 */
export function loadPmDefinitions(): Promise<PmDefinitionSet> {
  const url = getPmServicePath(PM_DEFINITIONS_PATH);
  const service: PmService = {
    url: url.slice(0, -PM_DEFINITIONS_PATH.length),
    name: '',
  };
  return loadPmDefinitionsForService(service);
}