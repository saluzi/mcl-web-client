/**
 * Creator/feature icons served by the PM services.
 *
 * Every PM creator definition carries an `icon_name` such as `box.png`. The
 * matching endpoint is `/api/v1/pm/icons/<name-without-extension>` on the
 * service that published the creator. Icons are resolved through the
 * aggregated definitions catalogue, fetched lazily and cached as object URLs;
 * a missing or unreachable icon leaves the existing built-in SVG icon in
 * place.
 */
import { getPmServiceUrl } from '../cad/pm-client';
import type { PmCreatorEntry, PmDefinitionSet } from '../cad/pm-definitions';
import { getDefaultPmService } from '../cad/pm-services';
import { icon } from './icons';

interface IconCacheEntry {
  status: 'loading' | 'ready' | 'missing';
  url?: string;
}

interface CreatorIconInfo {
  name: string;
  serviceUrl: string;
}

const iconCache = new Map<string, IconCacheEntry>();
const listeners = new Set<() => void>();
let creatorIcons = new Map<string, CreatorIconInfo>();

const notify = (): void => {
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch {
      // A broken listener must not stop other views from refreshing.
    }
  }
};

export function subscribePmIcons(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Strip `.png` / `.svg` and reject unsafe path segments. */
export function normalizePmIconName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  let name = value.trim().split(/[\\/]/).pop() ?? '';
  name = name.replace(/\.(png|svg)$/i, '').trim();
  if (!name || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(name)) return null;
  return name;
}

const lookupKey = (value: string): string =>
  value.trim().toLowerCase().replace(/^smlib/, '');

/** Store the definitions catalogue so creator types can resolve their icons. */
export function setPmIconDefinitions(set: PmDefinitionSet | null): void {
  const next = new Map<string, CreatorIconInfo>();
  if (set) {
    for (const group of set.groups) {
      for (const entry of group.creators) {
        const iconName =
          normalizePmIconName(entry.define.icon_name) ??
          normalizePmIconName(entry.key);
        if (!iconName) continue;
        next.set(lookupKey(entry.key), {
          name: iconName,
          serviceUrl: entry.serviceUrl,
        });
      }
    }
  }
  if (next.size === creatorIcons.size) {
    let same = true;
    for (const [key, value] of next) {
      const current = creatorIcons.get(key);
      if (current?.name !== value.name || current?.serviceUrl !== value.serviceUrl) {
        same = false;
        break;
      }
    }
    if (same) return;
  }
  creatorIcons = next;
  notify();
}

/** Icon name for a creator definition entry (already without extension). */
export function pmIconNameForEntry(entry: PmCreatorEntry): string | null {
  return normalizePmIconName(entry.define.icon_name) ?? normalizePmIconName(entry.key);
}

function iconInfoForCreator(
  creatorType: string | null | undefined,
): CreatorIconInfo | null {
  if (typeof creatorType !== 'string' || !creatorType.trim()) return null;
  return creatorIcons.get(lookupKey(creatorType)) ?? null;
}

/** Resolve a feature's `creator_type` to a known definition icon. */
export function resolvePmIconName(creatorType: string | null | undefined): string | null {
  return iconInfoForCreator(creatorType)?.name ?? null;
}

/** Service that published the creator, for fetching its icon. */
export function resolvePmIconService(
  creatorType: string | null | undefined,
): string | null {
  return iconInfoForCreator(creatorType)?.serviceUrl ?? null;
}

/** Root feature `creator_type` of a PM node script, or null. */
export function pmCreatorTypeFromScript(script: string): string | null {
  try {
    const document = JSON.parse(script) as {
      features?: Array<{ geometry?: { creator_type?: unknown } }>;
    };
    const type = document?.features?.[0]?.geometry?.creator_type;
    return typeof type === 'string' && type.trim() ? type.trim() : null;
  } catch {
    return null;
  }
}

/** Cached object URL for an icon, starting a fetch on first use. */
export function getPmIconUrl(
  iconName: string | null,
  serviceUrl?: string | null,
): string | null {
  const name = normalizePmIconName(iconName);
  if (!name) return null;
  const base =
    serviceUrl?.trim() ||
    getDefaultPmService()?.url ||
    getPmServiceUrl();
  const key = `${base}|${name}`;
  const cached = iconCache.get(key);
  if (cached) return cached.status === 'ready' ? (cached.url ?? null) : null;

  const entry: IconCacheEntry = { status: 'loading' };
  iconCache.set(key, entry);
  const url = `${base}/api/v1/pm/icons/${encodeURIComponent(name)}`;
  void fetch(url, {
    headers: { Accept: 'image/svg+xml,image/png,image/*' },
  })
    .then(async (response) => {
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const blob = await response.blob();
      if (!blob.type.startsWith('image/')) throw new Error('not an image');
      entry.status = 'ready';
      entry.url = URL.createObjectURL(blob);
      notify();
    })
    .catch(() => {
      entry.status = 'missing';
      notify();
    });
  return null;
}

/** Markup for a PM icon: the fetched image, or the existing built-in icon. */
export function renderPmIcon(
  iconName: string | null,
  fallback: string,
  serviceUrl?: string | null,
): string {
  const url = getPmIconUrl(iconName, serviceUrl);
  if (url) {
    return `<img class="pm-icon-image" src="${url}" alt="" aria-hidden="true" />`;
  }
  return icon(fallback);
}