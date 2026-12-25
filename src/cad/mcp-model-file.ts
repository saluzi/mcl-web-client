/**
 * Decode the model-file payload of the MCP `load_ref_model` tool.
 *
 * MCP arguments are strings, so the tool accepts raw text for text-based
 * formats (glTF JSON, OBJ, Collada DAE, ASCII PLY, USDA/USD text) and base64
 * for binary files (GLB, 3MF, FBX, 3DM, USDC, USDZ, binary PLY). A
 * `data:...;base64,...` URL is accepted, and base64 is also accepted for text
 * formats. The format comes from an optional explicit `format` argument, a
 * recognised extension on `name`, or content sniffing; the extension is
 * stripped from the resulting node name.
 */
import { base64ToBytes } from './base64';
import {
  isThreeModelFormat,
  threeModelFormatForFile,
  type ThreeModelFormat,
} from './three-model';

export interface McpModelFile {
  format: ThreeModelFormat;
  /** File name stored on the three-model node (with a supported extension). */
  fileName: string;
  /** Geometry-tree node name. */
  nodeName: string;
  bytes: Uint8Array;
}

export class McpModelFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'McpModelFileError';
  }
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: false });

function readBase64(value: string): Uint8Array | null {
  let text = value.trim();
  const dataUrl = /^data:[^,]*;base64,([\s\S]*)$/i.exec(text);
  if (dataUrl) text = dataUrl[1];
  text = text.replace(/\s+/g, '');
  if (text.length === 0) return null;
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

function objTextLines(text: string): boolean {
  const lines = text.split(/\r?\n/).filter((line) => line.trim().length > 0);
  let recognized = 0;
  for (const line of lines.slice(0, 80)) {
    if (/^(v|vt|vn|vp|f|l|p|o|g|s|mtllib|usemtl)\b/.test(line.trim())) {
      recognized += 1;
    }
  }
  return recognized > 0;
}

function looksLikeRawText(format: ThreeModelFormat, content: string): boolean {
  const trimmed = content.replace(/^\uFEFF/, '').trimStart();
  switch (format) {
    case 'gltf':
      return trimmed.startsWith('{');
    case 'dae':
      return trimmed.startsWith('<');
    case 'usd':
    case 'usda':
      return trimmed.startsWith('#usda') || trimmed.startsWith('<');
    case 'ply':
      return /^ply\b/i.test(trimmed);
    case 'obj':
      return objTextLines(trimmed);
    default:
      return false;
  }
}

function sniffBytes(bytes: Uint8Array): ThreeModelFormat | null {
  if (bytes.length === 0) return null;
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x67 &&
    bytes[1] === 0x6c &&
    bytes[2] === 0x54 &&
    bytes[3] === 0x46
  ) {
    return 'glb';
  }
  const head = textDecoder
    .decode(bytes.subarray(0, Math.min(bytes.length, 32_768)))
    .replace(/^\uFEFF/, '');
  const trimmed = head.trimStart();
  if (trimmed.startsWith('3D Geometry File Format')) return '3dm';
  if (trimmed.startsWith('Kaydara FBX Binary')) return 'fbx';
  if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b) {
    const probe = textDecoder.decode(bytes.subarray(0, Math.min(bytes.length, 65_536)));
    if (/3dmodel\.model|\[Content_Types\]\.xml/i.test(probe)) return '3mf';
    if (/\.usd[cz]?\b/i.test(probe) || /PXR-USDC/.test(probe)) return 'usdz';
    return null;
  }
  if (trimmed.startsWith('{')) return 'gltf';
  if (/^<\?xml\b/i.test(trimmed) || /<COLLADA\b/i.test(trimmed)) return 'dae';
  if (/^ply\b/i.test(trimmed)) return 'ply';
  if (trimmed.startsWith('#usda')) return 'usda';
  if (objTextLines(trimmed)) return 'obj';
  return null;
}

function sniffContent(content: string): ThreeModelFormat | null {
  const trimmed = content.replace(/^\uFEFF/, '').trimStart();
  if (trimmed.startsWith('{')) return 'gltf';
  if (/^<\?xml\b/i.test(trimmed) || /<COLLADA\b/i.test(trimmed)) return 'dae';
  if (/^ply\b/i.test(trimmed)) return 'ply';
  if (trimmed.startsWith('#usda')) return 'usda';
  if (objTextLines(trimmed)) return 'obj';
  const decoded = readBase64(content);
  return decoded ? sniffBytes(decoded) : null;
}

/**
 * Turn the MCP tool's `name` + `content` (+ optional `format`) into the bytes
 * and metadata stored on a three-model reference node.
 */
export function decodeMcpModelFile(
  name: string,
  content: string,
  format?: string,
): McpModelFile {
  const modelName = typeof name === 'string' ? name.trim() : '';
  if (!modelName) throw new McpModelFileError('The model name is empty.');
  if (typeof content !== 'string' || !content.trim()) {
    throw new McpModelFileError('The reference model content is empty.');
  }

  let explicit: ThreeModelFormat | null = null;
  if (typeof format === 'string' && format.trim()) {
    const normalized = format.trim().toLowerCase();
    if (!isThreeModelFormat(normalized)) {
      throw new McpModelFileError(`Unsupported reference model format "${format}".`);
    }
    explicit = normalized;
  }
  const hint = threeModelFormatForFile(modelName);
  const resolved = explicit ?? hint ?? sniffContent(content);
  if (!resolved) {
    throw new McpModelFileError(
      'Unsupported reference model content. Supported formats: glTF/GLB, OBJ, PLY, 3MF, FBX, 3DM, USD/USDA/USDC/USDZ and Collada DAE. Add a supported file extension to the model name or pass "format".',
    );
  }

  let bytes: Uint8Array;
  if (looksLikeRawText(resolved, content)) {
    bytes = textEncoder.encode(content);
  } else {
    const decoded = readBase64(content);
    if (!decoded) {
      throw new McpModelFileError(
        `The ${resolved.toUpperCase()} content is neither readable raw text nor valid base64. Pass raw text for text formats or base64-encoded file bytes for binary formats.`,
      );
    }
    bytes = decoded;
  }

  const stem = (hint ? modelName.replace(/\.[^.]+$/, '') : modelName).trim();
  if (!stem) {
    throw new McpModelFileError(
      'The model name must contain a name, not only a file extension.',
    );
  }
  return {
    format: resolved,
    fileName: hint ? modelName : `${stem}.${resolved}`,
    nodeName: stem,
    bytes,
  };
}