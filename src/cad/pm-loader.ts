/**
 * Loader PM node construction.
 *
 * Loader creators import an external file (BREP, STEP, …). The web client
 * cannot hand the service a local path, so it reads the chosen file in the
 * browser, base64-encodes it and stores that content in the node's
 * `geometry.parameters`. The file picker's filter and the expected extension
 * both come from the selected creator definition (`file_load_filter` /
 * `file_ext_name`).
 */
import type { PmFeatureCollection } from './feature-model';
import type { ExportFormat } from './kernel';

export { bytesToBase64 } from './base64';
import {
  applyEditorInitToFeatureCollection,
  type PmInitResult,
  type PmSettingsResult,
} from './pm-init';

/** Required parameters of every loader PM feature. */
export interface PmLoaderParameters {
  /** Full file name with extension, without any directory. */
  file_name: string;
  /** Extension the loader definition expects (e.g. `brep`, `step`). */
  ext_name: string;
  /** Full file content, base64-encoded without a data-URL prefix. */
  base64_str: string;
  /** True when `base64_str` carries a server path instead of file content. */
  only_store_file_link: boolean;
  /** Local path before upload when the runtime exposes it, else the name. */
  file_path: string;
  /** Actual extension of the uploaded file, preserving its case (`STP`). */
  file_ext_name: string;
  /** Reserved pre-read result; empty for now. */
  pre_load_result: Record<string, unknown>;
}

/** One uploaded file, already read and described. */
export interface PmLoaderFileInfo {
  fileName: string;
  filePath: string;
  base64: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeExtensions(value: unknown): string[] {
  const raw = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(/[\s,;*]+/)
      : [];
  const extensions: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const extension = item.trim().replace(/^\.+/, '');
    if (extension && !extensions.includes(extension)) extensions.push(extension);
  }
  return extensions;
}

/**
 * Extensions declared by a loader definition.
 *
 * `file_load_filter` is authoritative for the native file dialog. It may hold
 * several `;;`-separated filter groups (`"STL (*.stl);;OFF (*.off)"`); every
 * `*.ext` token is collected, while the desktop app's automatically appended
 * `All Files (*.*)` group contributes nothing. `file_ext_name` fills in
 * definitions whose filter has no usable tokens. Only glob tokens are read so
 * a version number in a description (`"STEP v1.0 files (*.step)"`) cannot
 * masquerade as an extension.
 */
export function loaderExtensions(define: Record<string, unknown>): string[] {
  const extensions: string[] = [];
  const add = (extension: string): void => {
    if (extension && !extensions.includes(extension)) extensions.push(extension);
  };
  const filter =
    typeof define.file_load_filter === 'string' ? define.file_load_filter : '';
  for (const match of filter.matchAll(/\*\.([A-Za-z0-9][A-Za-z0-9_+-]*)/g)) {
    add(match[1]);
  }
  for (const extension of normalizeExtensions(define.file_ext_name)) add(extension);
  return extensions;
}

/** True when the loader wants its non-mandatory parameters configured. */
export function loaderNeedsEditor(define: Record<string, unknown>): boolean {
  return define.need_editor_to_config === true;
}

/** True when the definition forces path links instead of inline base64. */
export function loaderForcesFileLink(define: Record<string, unknown>): boolean {
  return define.only_store_file_link === true;
}

/**
 * True when the loader can read a file written from a live web-side OCCT
 * shape. Only these loaders expose the shape list in the PM settings dialog:
 * every listed shape is serialized with the matching kernel writer and stored
 * as inline base64, producing one loader node per shape.
 */
export function loaderSupportsShapeWriter(define: Record<string, unknown>): boolean {
  return define.support_shp_writer === true;
}

const SHAPE_WRITER_EXTENSIONS: Record<
  Extract<ExportFormat, 'brep' | 'step' | 'iges' | 'stl'>,
  readonly string[]
> = {
  brep: ['brep'],
  step: ['step', 'stp'],
  iges: ['iges', 'igs'],
  stl: ['stl'],
};

/**
 * Kernel export format matching the loader's declared file type.
 *
 * `file_ext_name` and every `*.ext` token of `file_load_filter` are consulted,
 * so a STEP loader declaring `step`/`stp` maps to the STEP writer. Returns
 * `null` for loader types the web client cannot write.
 */
export function loaderShapeWriterFormat(
  define: Record<string, unknown>,
): ExportFormat | null {
  const candidates = [loaderExpectedExtension(define), ...loaderExtensions(define)];
  for (const extension of candidates) {
    const lower = extension.toLowerCase();
    for (const [format, extensions] of Object.entries(SHAPE_WRITER_EXTENSIONS)) {
      if (extensions.includes(lower)) return format as ExportFormat;
    }
  }
  return null;
}

/**
 * Generated file name for one exported shape (e.g. `Bracket.brep`).
 *
 * The extension comes from the loader definition, so the document's
 * `file_name` / `file_ext_name` match what the loader expects.
 */
export function loaderShapeFileName(
  shapeName: string,
  define: Record<string, unknown>,
): string {
  const format = loaderShapeWriterFormat(define);
  const extension = loaderExpectedExtension(define) || format || 'bin';
  const stem =
    shapeName
      .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
      .trim()
      .replace(/^\.+/, '') || 'shape';
  return `${stem}.${extension}`;
}

/** Parameters the client always fills from the selected file. */
export const LOADER_MANDATORY_PARAMETER_KEYS = [
  'file_name',
  'ext_name',
  'base64_str',
  'only_store_file_link',
  'file_path',
  'file_ext_name',
  'pre_load_result',
] as const;

/** HTML `accept` value for the loader's native file dialog. */
export function loaderFileFilter(define: Record<string, unknown>): string {
  return loaderExtensions(define)
    .map((extension) => `.${extension}`)
    .join(',');
}

/** Extension the definition says these files should have (e.g. `step`). */
export function loaderExpectedExtension(define: Record<string, unknown>): string {
  const declared = normalizeExtensions(define.file_ext_name);
  if (declared.length > 0) return declared[0];
  const parsed = loaderExtensions(define);
  return parsed[0] ?? '';
}

/** Actual extension of a file name, preserving its case; empty when absent. */
export function fileExtensionOf(fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  return dot > 0 && dot < fileName.length - 1 ? fileName.slice(dot + 1) : '';
}

/** Node/document name derived from the uploaded file (the stem). */
export function loaderNodeName(fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  const stem = dot > 0 ? fileName.slice(0, dot) : fileName;
  return stem.trim() || fileName.trim() || 'Loader';
}

/**
 * Local path recorded in `file_path`.
 *
 * Browsers deliberately hide the pre-upload path from `File` objects. Electron
 * and some embedded webviews expose it as a non-standard `file.path`; when it
 * is unavailable the file name is the only safe fallback.
 */
export function loaderFilePathOf(file: File): string {
  const candidate = (file as File & { path?: unknown }).path;
  return typeof candidate === 'string' && candidate.trim()
    ? candidate
    : file.name;
}

/** Read a file as base64 without the `data:*;base64,` prefix. */
export function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => {
      reject(reader.error ?? new Error(`Could not read file "${file.name}"`));
    };
    reader.readAsDataURL(file);
  });
}

/**
 * Build the mandatory loader parameter fields for one file.
 *
 * `options.storeFileLink` puts the server-side path returned by the upload
 * endpoint into `base64_str` (instead of the file content) and flips
 * `only_store_file_link` to true.
 */
export function buildLoaderParameters(
  define: Record<string, unknown>,
  file: PmLoaderFileInfo,
  options: { storeFileLink?: boolean } = {},
): PmLoaderParameters {
  const storeFileLink = options.storeFileLink === true;
  return {
    file_name: file.fileName,
    ext_name: loaderExpectedExtension(define),
    base64_str: file.base64,
    only_store_file_link: storeFileLink,
    file_path: file.filePath,
    file_ext_name: fileExtensionOf(file.fileName),
    pre_load_result: {},
  };
}

/**
 * The editable, definition-specific parameters of a loader feature.
 *
 * Mandatory file parameters are excluded; everything else (the values shown in
 * the loader configuration editor) is returned.
 */
export function loaderCustomParameters(
  fc: PmFeatureCollection,
): Record<string, unknown> {
  const root = Array.isArray(fc.features) ? fc.features[0] : undefined;
  const geometry = isRecord(root) ? root.geometry : undefined;
  if (!isRecord(geometry) || !isRecord(geometry.parameters)) return {};
  const custom: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(geometry.parameters)) {
    if ((LOADER_MANDATORY_PARAMETER_KEYS as readonly string[]).includes(key)) continue;
    custom[key] = value;
  }
  return custom;
}

/**
 * Write the loader parameters and document name onto a FeatureCollection.
 *
 * The input is cloned, so the same template can seed every file in a batch
 * without one file's parameters leaking into the next.
 */
export function buildLoaderFeatureCollection(
  fc: PmFeatureCollection,
  parameters: PmLoaderParameters,
  nodeName: string,
): PmFeatureCollection {
  const document = JSON.parse(JSON.stringify(fc)) as PmFeatureCollection;
  const root = Array.isArray(document.features) ? document.features[0] : undefined;
  if (!root || !isRecord(root) || !isRecord(root.geometry)) {
    throw new Error('The loader FeatureCollection has no root feature geometry');
  }
  const geometry = root.geometry as Record<string, unknown>;
  geometry.parameters = {
    ...(isRecord(geometry.parameters) ? geometry.parameters : {}),
    ...parameters,
  };
  document.name = nodeName;
  return document;
}

/**
 * Build one loader node's script from the `/pm/init` template.
 *
 * The template already carries the creator, colours, properties and default
 * parameters; this only fills the mandatory file parameters and names the
 * document after the uploaded file. `baseFeatureCollection` lets the batch
 * reuse a document edited in the loader configuration dialog.
 */
export function buildLoaderSettingsResult(
  init: PmInitResult,
  parameters: PmLoaderParameters,
  nodeName: string,
  baseFeatureCollection?: PmFeatureCollection,
): PmSettingsResult {
  const base =
    baseFeatureCollection ??
    (applyEditorInitToFeatureCollection(init.editorInit, init.fc) as PmFeatureCollection);
  const fc = buildLoaderFeatureCollection(base, parameters, nodeName);
  return {
    editorInit: init.editorInit,
    fc,
    script: JSON.stringify(fc, null, 2),
    name: nodeName,
  };
}