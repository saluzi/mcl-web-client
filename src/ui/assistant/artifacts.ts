/**
 * Workspace artifact detection for assistant messages.
 *
 * DSH tools and the model itself save generated images/documents below the
 * assistant workspace. Messages usually mention them as Markdown links/images
 * or as plain relative paths (for example `artifacts/preview.png`). These
 * helpers turn such references into paths the authenticated workspace file
 * endpoint can serve.
 */

export type WorkspaceArtifactKind = 'image' | 'file';

export interface WorkspaceArtifact {
  path: string;
  name: string;
  kind: WorkspaceArtifactKind;
}

const IMAGE_EXTENSIONS = new Set([
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'bmp',
  'svg',
  'tif',
  'tiff',
]);

const FILE_EXTENSIONS = new Set([
  'step',
  'stp',
  'brep',
  'iges',
  'igs',
  'stl',
  'obj',
  'glb',
  'gltf',
  'dxf',
  'pdf',
  'zip',
  'json',
  'txt',
  'csv',
  'md',
]);

const ARTIFACT_EXTENSIONS = new Set([...IMAGE_EXTENSIONS, ...FILE_EXTENSIONS]);

const EXTENSION_SOURCE = [...ARTIFACT_EXTENSIONS].join('|');

const TOKEN_PATTERN = new RegExp(
  `(?:^|[\\s"'\`(<\\[{=,:;])((?:\\.\\/)?(?:[A-Za-z0-9_.-]+\\/)*[A-Za-z0-9_.-]+\\.(?:${EXTENSION_SOURCE}))(?=$|[\\s"'\`)>\\]}=,;:.])`,
  'gi',
);

const extensionOf = (path: string): string => {
  const dot = path.lastIndexOf('.');
  return dot >= 0 ? path.slice(dot + 1).toLowerCase() : '';
};

/**
 * Normalise a Markdown/link/image target into a workspace-relative path, or
 * return null for URLs, absolute paths and unsafe traversal.
 */
export function workspacePathFromHref(href: string | null | undefined): string | null {
  if (typeof href !== 'string') return null;
  let value = href.trim();
  if (!value || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(value)) return null;
  value = value.split('#')[0].split('?')[0];
  try {
    value = decodeURIComponent(value);
  } catch {
    // Keep the raw value when it is not percent-encoded.
  }
  value = value.replace(/\\/g, '/').replace(/^\.\//, '');
  if (!value || value.startsWith('/') || /^[A-Za-z]:\//.test(value)) return null;
  const segments = value.split('/');
  if (segments.some((segment) => segment === '..')) return null;
  if (!ARTIFACT_EXTENSIONS.has(extensionOf(value))) return null;
  return value;
}

function classify(path: string): WorkspaceArtifact {
  return {
    path,
    name: path.split('/').pop() ?? path,
    kind: IMAGE_EXTENSIONS.has(extensionOf(path)) ? 'image' : 'file',
  };
}

const stripMarkdownTargets = (text: string): string =>
  text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[[^\]]*\]\([^)]*\)/g, ' ');

/**
 * Extract unique workspace artifacts mentioned in plain text or tool output.
 * Markdown links/images are ignored here because they are rendered through the
 * Markdown component overrides.
 */
export function extractWorkspaceArtifacts(text: string): WorkspaceArtifact[] {
  if (typeof text !== 'string' || !text.trim()) return [];
  const normalized = text.replace(/\\\\/g, '/');
  const bare = stripMarkdownTargets(normalized);
  const result: WorkspaceArtifact[] = [];
  const seen = new Set<string>();
  for (const match of bare.matchAll(TOKEN_PATTERN)) {
    const path = workspacePathFromHref(match[1]);
    if (!path || seen.has(path)) continue;
    seen.add(path);
    result.push(classify(path));
    if (result.length >= 12) break;
  }
  return result;
}