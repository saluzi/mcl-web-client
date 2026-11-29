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
      return {
        id: nextAttachmentId(),
        type: isImageFile(file) ? 'image' : 'file',
        name: file.name,
        contentType: file.type || 'application/octet-stream',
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