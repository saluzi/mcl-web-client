/**
 * Decode the VTK payload of the MCP `load_vtk_model` tool.
 *
 * The main file and optional VTM companion resources may be raw ASCII XML text
 * or base64-encoded file bytes. Formats are taken from an explicit `format`,
 * the file extension, or the `<VTKFile type="...">` declaration.
 */
import { base64ToBytes } from './base64';
import {
  decodeVtkModelText,
  vtkModelFormatForContent,
  vtkModelFormatForFile,
  type VtkModelFormat,
} from './vtk-model';

export interface McpVtkModelResourceInput {
  name: string;
  content: string;
  format?: string;
}

export interface McpVtkModelResource {
  path: string;
  format: VtkModelFormat;
  bytes: Uint8Array;
}

export interface McpVtkModelFile {
  format: VtkModelFormat;
  fileName: string;
  nodeName: string;
  bytes: Uint8Array;
  resources: McpVtkModelResource[];
}

export class McpVtkModelError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'McpVtkModelError';
  }
}

function isVtkFormat(value: string): value is VtkModelFormat {
  return (
    value === 'vtp' ||
    value === 'vtu' ||
    value === 'vts' ||
    value === 'vti' ||
    value === 'vtr' ||
    value === 'vtm'
  );
}

function readBase64(value: string): Uint8Array | null {
  let text = value.trim();
  if (/^data:[^,]*;base64,/i.test(text)) {
    text = text.replace(/^data:[^,]*;base64,/i, '');
  }
  text = text.replace(/\s+/g, '');
  if (text.length === 0 || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(text)) return null;
  text = text.replace(/-/g, '+').replace(/_/g, '/');
  text = text.padEnd(Math.ceil(text.length / 4) * 4, '=');
  try {
    const bytes = base64ToBytes(text);
    return bytes.length > 0 ? bytes : null;
  } catch {
    return null;
  }
}

function sniffFormatFromContent(content: string): VtkModelFormat | null {
  const trimmed = content.trim();
  if (trimmed.startsWith('<')) return vtkModelFormatForContent(trimmed);
  const decoded = readBase64(trimmed);
  if (!decoded) return null;
  try {
    return vtkModelFormatForContent(new TextDecoder('utf-8').decode(decoded));
  } catch {
    return null;
  }
}

function resolveFormat(
  hint: VtkModelFormat | null,
  explicit: string | undefined,
  content: string,
  label: string,
): VtkModelFormat {
  let explicitFormat: VtkModelFormat | undefined;
  if (typeof explicit === 'string' && explicit.trim()) {
    const normalized = explicit.trim().toLowerCase();
    if (!isVtkFormat(normalized)) {
      throw new McpVtkModelError(`Unsupported VTK format "${explicit}" for ${label}.`);
    }
    explicitFormat = normalized;
  }
  const format = explicitFormat ?? hint ?? sniffFormatFromContent(content);
  if (!format) {
    throw new McpVtkModelError(
      `Unsupported VTK content for ${label}. Supported formats are VTP, VTU, VTS, VTI, VTR and VTM; add a matching file extension or pass "format".`,
    );
  }
  return format;
}

export function decodeMcpVtkModelFile(
  name: string,
  content: string,
  options: {
    format?: string;
    resources?: ReadonlyArray<McpVtkModelResourceInput>;
  } = {},
): McpVtkModelFile {
  const modelName = typeof name === 'string' ? name.trim() : '';
  if (!modelName) throw new McpVtkModelError('The VTK model name is empty.');
  if (typeof content !== 'string' || !content.trim()) {
    throw new McpVtkModelError('The VTK file content is empty.');
  }
  const hint = vtkModelFormatForFile(modelName);
  const format = resolveFormat(hint, options.format, content, 'the VTK file');
  const bytes = decodeVtkModelText(content, format);
  const resources: McpVtkModelResource[] = [];
  for (const [index, raw] of (options.resources ?? []).entries()) {
    const resourceName = typeof raw?.name === 'string' ? raw.name.trim() : '';
    if (!resourceName) {
      throw new McpVtkModelError(`VTK resource ${index + 1} has no name.`);
    }
    if (typeof raw.content !== 'string' || !raw.content.trim()) {
      throw new McpVtkModelError(`VTK resource "${resourceName}" has no content.`);
    }
    const resourceHint = vtkModelFormatForFile(resourceName);
    const resourceFormat = resolveFormat(
      resourceHint,
      raw.format,
      raw.content,
      `resource "${resourceName}"`,
    );
    resources.push({
      path: resourceName,
      format: resourceFormat,
      bytes: decodeVtkModelText(raw.content, resourceFormat),
    });
  }
  const stem = (hint ? modelName.replace(/\.[^.]+$/, '') : modelName).trim();
  if (!stem) {
    throw new McpVtkModelError(
      'The model name must contain a name, not only a file extension.',
    );
  }
  return {
    format,
    fileName: hint ? modelName : `${stem}.${format}`,
    nodeName: stem,
    bytes,
    resources,
  };
}