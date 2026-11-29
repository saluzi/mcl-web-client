/**
 * Browser-local reference models.
 *
 * A reference node stores the uploaded CAD file as base64 inside its script,
 * so the authored tree (including undo/redo and localStorage persistence) can
 * rebuild the OCCT bodies without any server round-trip. No upload ever leaves
 * the browser.
 */
import { base64ToBytes, bytesToBase64 } from './base64';

export type ReferenceFormat = 'brep' | 'step' | 'iges' | 'stl';

export interface ReferenceFormatInfo {
  format: ReferenceFormat;
  extensions: readonly string[];
  mime: string;
}

export const REFERENCE_FORMAT_INFO: Record<ReferenceFormat, ReferenceFormatInfo> = {
  brep: {
    format: 'brep',
    extensions: ['brep'],
    mime: 'application/octet-stream',
  },
  step: {
    format: 'step',
    extensions: ['step', 'stp'],
    mime: 'model/step',
  },
  iges: {
    format: 'iges',
    extensions: ['iges', 'igs'],
    mime: 'model/iges',
  },
  stl: {
    format: 'stl',
    extensions: ['stl'],
    mime: 'model/stl',
  },
};

export const REFERENCE_FILE_ACCEPT = '.brep,.step,.stp,.iges,.igs,.stl';
export const REFERENCE_SCRIPT_TYPE = 'reference-model';
export const REFERENCE_SCRIPT_VERSION = 1;

export type ReferenceErrorCode = 'json' | 'type' | 'format' | 'file' | 'data';

export class ReferenceModelError extends Error {
  readonly code: ReferenceErrorCode;

  constructor(code: ReferenceErrorCode, message: string) {
    super(message);
    this.name = 'ReferenceModelError';
    this.code = code;
  }
}

export interface ReferenceDocument {
  type: typeof REFERENCE_SCRIPT_TYPE;
  version: typeof REFERENCE_SCRIPT_VERSION;
  format: ReferenceFormat;
  fileName: string;
  size: number;
  /** Raw file bytes, base64-encoded without a data-URL prefix. */
  data: string;
}

export function referenceFormatForFile(fileName: string): ReferenceFormat | null {
  const extension = fileName.toLowerCase().match(/\.([^.]+)$/)?.[1] ?? '';
  for (const info of Object.values(REFERENCE_FORMAT_INFO)) {
    if (info.extensions.includes(extension)) return info.format;
  }
  return null;
}

export function referenceFileExtension(format: ReferenceFormat): string {
  return REFERENCE_FORMAT_INFO[format].extensions[0];
}

export function referenceMimeType(format: ReferenceFormat): string {
  return REFERENCE_FORMAT_INFO[format].mime;
}

export function referenceFileStem(fileName: string): string {
  return fileName.replace(/\.[^.]+$/, '').trim();
}

/** Serialize uploaded bytes into the node's persistent JSON script. */
export function buildReferenceScript(
  fileName: string,
  format: ReferenceFormat,
  bytes: Uint8Array,
): string {
  const document: ReferenceDocument = {
    type: REFERENCE_SCRIPT_TYPE,
    version: REFERENCE_SCRIPT_VERSION,
    format,
    fileName,
    size: bytes.length,
    data: bytesToBase64(bytes),
  };
  return JSON.stringify(document, null, 2);
}

export function parseReferenceScript(source: string): ReferenceDocument {
  let parsed: unknown;
  try {
    parsed = JSON.parse(source) as unknown;
  } catch (error) {
    throw new ReferenceModelError(
      'json',
      `Reference model JSON is invalid: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new ReferenceModelError('type', 'Reference model script must be a JSON object');
  }
  const record = parsed as Record<string, unknown>;
  if (record.type !== REFERENCE_SCRIPT_TYPE) {
    throw new ReferenceModelError('type', 'Unsupported reference model document');
  }
  const format = record.format;
  if (
    format !== 'brep' &&
    format !== 'step' &&
    format !== 'iges' &&
    format !== 'stl'
  ) {
    throw new ReferenceModelError('format', 'Unsupported reference model format');
  }
  if (typeof record.fileName !== 'string' || !record.fileName.trim()) {
    throw new ReferenceModelError('file', 'Reference model file name is missing');
  }
  if (typeof record.data !== 'string' || !record.data.trim()) {
    throw new ReferenceModelError('data', 'Reference model file data is empty');
  }
  const size =
    typeof record.size === 'number' && Number.isFinite(record.size)
      ? Math.max(0, Math.round(record.size))
      : 0;
  return {
    type: REFERENCE_SCRIPT_TYPE,
    version: REFERENCE_SCRIPT_VERSION,
    format,
    fileName: record.fileName.trim(),
    size,
    data: record.data,
  };
}

export function decodeReferenceData(document: ReferenceDocument): Uint8Array {
  try {
    const bytes = base64ToBytes(document.data);
    if (bytes.length === 0) {
      throw new ReferenceModelError('data', 'Reference model file data is empty');
    }
    return bytes;
  } catch (error) {
    if (error instanceof ReferenceModelError) throw error;
    throw new ReferenceModelError(
      'data',
      `Reference model data could not be decoded: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}

/** Non-throwing metadata helper for the inspector and menu badges. */
export function tryParseReferenceScript(source: string): ReferenceDocument | null {
  try {
    return parseReferenceScript(source);
  } catch {
    return null;
  }
}