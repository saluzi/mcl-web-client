/**
 * localStorage-backed conversation history for the assistant panel.
 *
 * assistant-ui hands us an `ExportedMessageRepository` (a parent-linked list
 * of ThreadMessage objects). We retain the latest portion of that list under a
 * key derived from the session id so a page reload keeps the conversation,
 * while "New chat" can start from a clean key.
 */
import type {
  ExportedMessageRepository,
  ExportedMessageRepositoryItem,
  ThreadHistoryAdapter,
  ThreadMessage,
} from '@assistant-ui/core';

import { assistantHistoryStorageKey } from './settings';

/** Keep the dock usable when a long agent run produces very large messages. */
const MAX_STORED_MESSAGES = 200;
const MAX_STORED_CHARS = 3_500_000;

function readRepository(key: string): ExportedMessageRepository | null {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(key);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    return sanitizeRepository(JSON.parse(raw));
  } catch {
    return null;
  }
}

function sanitizeStatus(value: unknown, role: 'assistant' | 'user' | 'system'): unknown {
  if (!value || typeof value !== 'object') {
    return role === 'assistant'
      ? { type: 'incomplete', reason: 'cancelled' }
      : { type: 'complete', reason: 'unknown' };
  }
  const status = value as { type?: unknown; [key: string]: unknown };
  if (status.type === 'running') {
    return role === 'assistant'
      ? { type: 'incomplete', reason: 'cancelled' }
      : { type: 'complete', reason: 'unknown' };
  }
  if (status.type === 'requires-action') {
    return { type: 'incomplete', reason: 'tool-calls' };
  }
  return value;
}

function sanitizePart(part: unknown): unknown {
  if (!part || typeof part !== 'object') return part;
  const record = part as { type?: unknown; status?: unknown; [key: string]: unknown };
  if (!record.status || typeof record.status !== 'object') return part;
  const status = record.status as { type?: unknown };
  if (status.type !== 'running') return part;
  if (record.type === 'tool-call') {
    return { ...record, status: { type: 'incomplete', reason: 'tool-calls' } };
  }
  return { ...record, status: { type: 'complete' } };
}

function sanitizeMessage(raw: unknown): ThreadMessage | null {
  if (!raw || typeof raw !== 'object') return null;
  const message = raw as ThreadMessage;
  if (typeof message.id !== 'string' || !message.id) return null;
  if (message.role !== 'user' && message.role !== 'assistant' && message.role !== 'system') {
    return null;
  }
  const createdAt =
    message.createdAt instanceof Date
      ? message.createdAt
      : new Date(
          typeof message.createdAt === 'string' || typeof message.createdAt === 'number'
            ? message.createdAt
            : Date.now(),
        );
  const content = Array.isArray(message.content)
    ? message.content.map(sanitizePart)
    : [];
  const metadata =
    message.metadata && typeof message.metadata === 'object'
      ? { ...message.metadata, isOptimistic: false }
      : message.metadata;
  return {
    ...message,
    createdAt: Number.isNaN(createdAt.getTime()) ? new Date() : createdAt,
    content,
    metadata,
    status: sanitizeStatus(message.status, message.role) as ThreadMessage['status'],
  } as ThreadMessage;
}

function sanitizeRepository(raw: unknown): ExportedMessageRepository | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as { headId?: unknown; messages?: unknown };
  if (!Array.isArray(record.messages)) return null;
  const seen = new Set<string>();
  const items: ExportedMessageRepository['messages'] = [];
  for (const item of record.messages) {
    if (!item || typeof item !== 'object') continue;
    const entry = item as ExportedMessageRepositoryItem;
    const message = sanitizeMessage(entry.message);
    if (!message || seen.has(message.id)) continue;
    seen.add(message.id);
    items.push({
      message,
      parentId: typeof entry.parentId === 'string' ? entry.parentId : null,
      ...(entry.runConfig ? { runConfig: entry.runConfig } : {}),
    });
  }
  // Drop links to messages we trimmed or that never made it to storage.
  const ids = new Set(items.map((item) => item.message.id));
  for (const item of items) {
    if (item.parentId && !ids.has(item.parentId)) item.parentId = null;
  }
  const headId =
    typeof record.headId === 'string' && ids.has(record.headId)
      ? record.headId
      : items.at(-1)?.message.id ?? null;
  return { headId, messages: items };
}

function persist(key: string, repository: ExportedMessageRepository): void {
  if (typeof localStorage === 'undefined') return;
  let items = repository.messages.slice(-MAX_STORED_MESSAGES);
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const candidate: ExportedMessageRepository = {
      headId: items.at(-1)?.message.id ?? null,
      messages: items,
    };
    try {
      const encoded = JSON.stringify(candidate);
      if (encoded.length > MAX_STORED_CHARS && items.length > 8) {
        items = items.slice(-Math.max(8, Math.floor(items.length / 2)));
        continue;
      }
      localStorage.setItem(key, encoded);
      return;
    } catch {
      if (items.length <= 4) {
        try {
          localStorage.removeItem(key);
        } catch {
          // Nothing more we can do.
        }
        return;
      }
      items = items.slice(-Math.max(4, Math.floor(items.length / 2)));
    }
  }
}

function upsertItem(
  items: ExportedMessageRepository['messages'],
  item: ExportedMessageRepositoryItem,
): ExportedMessageRepository['messages'] {
  const message = sanitizeMessage(item.message);
  if (!message) return items;
  const next: ExportedMessageRepository['messages'] = [
    ...items.filter((entry) => entry.message.id !== message.id),
    {
      message,
      parentId: typeof item.parentId === 'string' ? item.parentId : null,
      ...(item.runConfig ? { runConfig: item.runConfig } : {}),
    },
  ];
  return next;
}

export function createAssistantHistory(sessionId: string): ThreadHistoryAdapter {
  const key = assistantHistoryStorageKey(sessionId);
  let repository: ExportedMessageRepository = readRepository(key) ?? {
    headId: null,
    messages: [],
  };

  return {
    scopeId: sessionId,
    async load() {
      const loaded = readRepository(key);
      repository = loaded ?? { headId: null, messages: [] };
      return {
        headId: repository.headId ?? null,
        messages: repository.messages,
      };
    },
    async append(item: ExportedMessageRepositoryItem) {
      repository.messages = upsertItem(repository.messages, item);
      repository.headId = repository.messages.at(-1)?.message.id ?? null;
      persist(key, repository);
    },
    async update(item: ExportedMessageRepositoryItem) {
      repository.messages = upsertItem(repository.messages, item);
      repository.headId = repository.messages.at(-1)?.message.id ?? null;
      persist(key, repository);
    },
    async delete(items: ExportedMessageRepositoryItem[]) {
      const removed = new Set(items.map((item) => item.message.id));
      if (removed.size === 0) return;
      const next: ExportedMessageRepository['messages'] = [];
      for (const item of repository.messages) {
        if (removed.has(item.message.id)) continue;
        const parentId =
          item.parentId && removed.has(item.parentId)
            ? repository.messages.find((entry) => entry.message.id === item.parentId)
                ?.parentId ?? null
            : item.parentId;
        next.push({ ...item, parentId });
      }
      repository.messages = next;
      repository.headId = next.at(-1)?.message.id ?? null;
      persist(key, repository);
    },
  };
}

/** Number of stored messages for diagnostics/tests. */
export function getStoredAssistantMessageCount(sessionId: string): number {
  return readRepository(assistantHistoryStorageKey(sessionId))?.messages.length ?? 0;
}