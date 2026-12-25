/**
 * Chat attachments for the assistant panel.
 *
 * Files are uploaded to the bridge first and the message only carries their
 * workspace-relative path, so a large screenshot never inflates the chat body
 * or the stored conversation. The bridge resolves the path and tells DSH where
 * the file lives, which is what lets the agent read it with its own tools.
 */
import type {
  AttachmentAdapter,
  CompleteAttachment,
  PendingAttachment,
} from '@assistant-ui/react';
import { t } from '../i18n';
import { ASSISTANT_MAX_UPLOAD_BYTES, getAssistantSettings } from './settings';
import { uploadWorkspaceFile } from './client';
import type { WorkspaceReferenceSelection } from './types';

const MIME_BY_EXTENSION: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  svg: 'image/svg+xml',
  ico: 'image/x-icon',
  txt: 'text/plain',
  md: 'text/markdown',
  log: 'text/plain',
  json: 'application/json',
  yml: 'text/yaml',
  yaml: 'text/yaml',
  js: 'text/javascript',
  mjs: 'text/javascript',
  ts: 'text/typescript',
  css: 'text/css',
  html: 'text/html',
  xml: 'application/xml',
  csv: 'text/csv',
  pdf: 'application/pdf',
  step: 'application/step',
  stp: 'application/step',
  brep: 'application/octet-stream',
  stl: 'model/stl',
  iges: 'model/iges',
  igs: 'model/iges',
  dxf: 'application/dxf',
  zip: 'application/zip',
};

function mimeTypeForName(name: string): string {
  const ext = name.toLowerCase().match(/\.([^.]+)$/)?.[1] ?? '';
  return MIME_BY_EXTENSION[ext] ?? 'application/octet-stream';
}

type MarkedFile = File & { mclWorkspaceReference?: WorkspaceReferenceSelection };
const workspaceReferenceFiles = new WeakMap<File, WorkspaceReferenceSelection>();

/** Build an attachment File that references an existing workspace file. */
export function createWorkspaceReferenceFile(
  selection: WorkspaceReferenceSelection,
): File {
  const name = selection.name || selection.path.split('/').pop() || 'file';
  // The synthetic file has no bytes; use an accepted token MIME type so
  // assistant-ui's attachment accept check lets ANY workspace path through.
  // The actual MIME type is derived from the file name in add()/send().
  const file = new File([], name, {
    type: 'application/json',
  }) as MarkedFile;
  file.mclWorkspaceReference = selection;
  workspaceReferenceFiles.set(file, selection);
  return file;
}

function workspaceReferenceForFile(file: File | undefined): WorkspaceReferenceSelection | undefined {
  if (!file) return undefined;
  return workspaceReferenceFiles.get(file) ?? (file as MarkedFile).mclWorkspaceReference;
}

/** File picker filter: images, documents and the CAD formats the app exports. */
export const ASSISTANT_ATTACHMENT_ACCEPT = [
  'image/*',
  'text/*',
  'application/pdf',
  'application/json',
  'application/zip',
  '.md',
  '.csv',
  '.log',
  '.step',
  '.stp',
  '.brep',
  '.stl',
  '.iges',
  '.igs',
  '.dxf',
  '.svg',
  '.vtk',
  '.vtp',
  '.vtu',
  '.vts',
  '.vtr',
  '.vti',
].join(',');

export function isImageFile(file: { type?: string; name?: string }): boolean {
  if (typeof file.type === 'string' && file.type.startsWith('image/')) return true;
  return /\.(png|jpe?g|gif|webp|bmp|svg|ico)$/i.test(file.name ?? '');
}

let attachmentCounter = 0;

function nextAttachmentId(): string {
  attachmentCounter += 1;
  return `att-${Date.now().toString(36)}-${attachmentCounter}`;
}

/**
 * Uploads the file when the message is sent rather than when it is picked, so
 * a cancelled message leaves nothing behind in `uploads/`.
 */
export function createWorkspaceAttachmentAdapter(): AttachmentAdapter {
  return {
    accept: ASSISTANT_ATTACHMENT_ACCEPT,
    async add({ file }: { file: File }): Promise<PendingAttachment> {
      if (file.size > ASSISTANT_MAX_UPLOAD_BYTES) {
        throw new Error(
          t('assistant.attachTooLarge', {
            size: Math.round(ASSISTANT_MAX_UPLOAD_BYTES / (1024 * 1024)),
          }),
        );
      }
      const workspaceReference = workspaceReferenceForFile(file);
      return {
        id: nextAttachmentId(),
        type: isImageFile(file) ? 'image' : 'file',
        name: workspaceReference?.name ?? file.name,
        contentType: workspaceReference
          ? mimeTypeForName(workspaceReference.name)
          : file.type || 'application/octet-stream',
        file,
        status: { type: 'requires-action', reason: 'composer-send' },
      };
    },
    async remove(): Promise<void> {
      // The upload (if any) stays in the workspace on purpose: DSH may already
      // have read it, and the history keeps pointing at the same path.
    },
    async send(
      attachment: PendingAttachment,
      options?: { signal?: AbortSignal },
    ): Promise<CompleteAttachment> {
      // A workspace reference already exists on the server: mention its
      // workspace-relative path directly instead of uploading anything.
      const workspaceReference = workspaceReferenceForFile(attachment.file);
      if (workspaceReference) {
        const contentType = mimeTypeForName(workspaceReference.name);
        const content =
          attachment.type === 'image'
            ? [
                {
                  type: 'image' as const,
                  image: workspaceReference.path,
                  filename: workspaceReference.name,
                },
              ]
            : [
                {
                  type: 'file' as const,
                  filename: workspaceReference.name,
                  data: workspaceReference.path,
                  mimeType: contentType,
                },
              ];
        return {
          id: attachment.id,
          type: attachment.type,
          name: workspaceReference.name,
          contentType,
          status: { type: 'complete' },
          content,
        };
      }
      const settings = getAssistantSettings();
      const upload = await uploadWorkspaceFile(
        settings,
        attachment.file,
        options?.signal,
      );
      const content =
        attachment.type === 'image'
          ? [
              {
                type: 'image' as const,
                image: upload.path,
                filename: upload.name,
              },
            ]
          : [
              {
                type: 'file' as const,
                filename: upload.name,
                data: upload.path,
                mimeType: upload.mimeType,
              },
            ];
      return {
        id: attachment.id,
        type: attachment.type,
        name: upload.name || attachment.name,
        contentType: upload.mimeType,
        status: { type: 'complete' },
        content,
      };
    },
  };
}