/**
 * Decode the CAD payload of the MCP `load_ref_cad_file` tool.
 *
 * MCP arguments are strings, so the tool accepts either raw text (BREP, STEP,
 * IGES and ASCII STL) or base64 (binary files, especially binary STL). The
 * format is detected from the bytes; a supported extension on the model name
 * acts as a hint and is removed from the node name.
 */
import { base64ToBytes } from './base64';
import {
  referenceFileExtension,
  referenceFileStem,
  referenceFormatForFile,
  type ReferenceFormat,
} from './reference-model';

export interface McpReferenceFile {
  format: ReferenceFormat;
  /** File name stored on the reference node (canonical extension). */
  fileName: string;
  /** Geometry-tree node name. */
  nodeName: string;
  bytes: Uint8Array;
}

export class McpCadFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'McpCadFileError';
  }
}

const textDecoder = new TextDecoder('utf-8', { fatal: false });
const textEncoder = new TextEncoder();

function textHead(bytes: Uint8Array): string {
  return textDecoder
    .decode(bytes.subarray(0, Math.min(bytes.length, 16_384)))
    .replace(/^﻿/, '');
}

/**
 * Identify a supported CAD format from its bytes. The binary STL length check
 * comes first because a binary STL header may also start with "solid".
 */
export function detectCadFormat(bytes: Uint8Array): ReferenceFormat | null {
  if (bytes.length === 0) return null;

  if (bytes.length >= 84) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const triangles = view.getUint32(80, true);
    if (triangles > 0 && 84 + triangles * 50 === bytes.length) return 'stl';
  }

  const head = textHead(bytes);
  const trimmed = head.replace(/^\s+/, '');
  if (/ISO-10303-21\s*;/i.test(head)) return 'step';
  if (/DBRep_DrawableShape|CASCADE Topology V[0-9]/i.test(head.slice(0, 1024))) {
    return 'brep';
  }
  if (/^solid(?:\s|$)/i.test(trimmed) && /facet\s+normal/i.test(head)) {
    return 'stl';
  }
  // IGES uses fixed 80-column records with S/G/D/P/T in column 73.
  const lines = head.split(/\r?\n/).slice(0, 20);
  if (lines.some((line) => /^.{72}[SGDPT]\s*\d+\s*$/.test(line))) return 'iges';
  return null;
}

function readBase64(value: string): Uint8Array | null {
  let text = value.trim();
  const dataUrl = /^data:[^,]*;base64,([\s\S]*)$/i.exec(text);
  if (dataUrl) text = dataUrl[1];
  text = text.replace(/\s+/g, '');
  if (text.length < 8) return null;
  // Accept standard base64 and base64url. Missing padding is filled in below.
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(text)) return null;
  text = text.replace(/-/g, '+').replace(/_/g, '/');
  const padded = text.padEnd(Math.ceil(text.length / 4) * 4, '=');
  try {
    const bytes = base64ToBytes(padded);
    return bytes.length > 0 ? bytes : null;
  } catch {
    return null;
  }
}

/**
 * Turn the MCP tool's `name` + `content` into the bytes and metadata stored on
 * a reference-model node.
 */
export function decodeMcpCadFile(name: string, content: string): McpReferenceFile {
  const modelName = typeof name === 'string' ? name.trim() : '';
  if (!modelName) throw new McpCadFileError('The model name is empty.');
  if (typeof content !== 'string' || !content.trim()) {
    throw new McpCadFileError('The CAD file content is empty.');
  }

  const hint = referenceFormatForFile(modelName);
  const textBytes = textEncoder.encode(content);
  const textFormat = detectCadFormat(textBytes);

  let format = textFormat;
  let bytes: Uint8Array = textBytes;
  if (!format) {
    const decoded = readBase64(content);
    if (decoded) {
      const decodedFormat = detectCadFormat(decoded);
      if (decodedFormat) {
        format = decodedFormat;
        bytes = decoded;
      } else if (hint) {
        // Trust the explicit extension for a valid base64 payload whose magic
        // could not be identified (for example a minimal custom BREP writer).
        format = hint;
        bytes = decoded;
      }
    }
  }
  if (!format) format = hint;
  if (!format) {
    throw new McpCadFileError(
      'Unsupported CAD content. Pass BREP, STEP, IGES or STL, use base64 for binary files, or add a supported file extension to the model name.',
    );
  }

  const stem = (hint ? referenceFileStem(modelName) : modelName).trim();
  if (!stem) {
    throw new McpCadFileError('The model name must contain a name, not only a file extension.');
  }
  return {
    format,
    fileName: `${stem}.${referenceFileExtension(format)}`,
    nodeName: stem,
    bytes,
  };
}