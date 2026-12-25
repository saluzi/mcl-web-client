/**
 * Pending Claude Code tool permission requests and their decisions.
 *
 * The bridge's ClaudeRuntime uses the Agent SDK `canUseTool` callback to hold
 * each tool call in PermissionHub; the browser polls this endpoint, shows the
 * approval modal and posts allow / allow_session / deny decisions. Plain HTTP
 * helpers, independent of the CAD kernel and of the assistant React chunk.
 */
import {
  assistantAuthHeaders,
  assistantPermissionAnswerUrl,
  assistantPermissionCancelUrl,
  assistantPermissionsUrl,
  type AssistantSettings,
} from './settings';

export type AssistantPermissionDecision = 'allow' | 'allow_session' | 'deny';
export type AssistantPermissionRisk = 'low' | 'medium' | 'high';

export interface AssistantPermissionRequest {
  requestId: string;
  sessionId: string;
  toolName: string;
  toolUseID: string;
  agentID: string;
  input: Record<string, unknown>;
  cwd: string;
  title: string;
  displayName: string;
  description: string;
  decisionReason: string;
  blockedPath: string;
  risk: AssistantPermissionRisk;
  riskReason: string;
  allowSessionAllowed: boolean;
  defaultToNo: boolean;
  createdAt: number | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function readRequest(value: unknown): AssistantPermissionRequest | null {
  if (!isRecord(value)) return null;
  const requestId = readString(value.requestId);
  const toolName = readString(value.toolName);
  if (!requestId || !toolName) return null;
  const risk = value.risk === 'low' || value.risk === 'high' ? value.risk : 'medium';
  return {
    requestId,
    sessionId: readString(value.sessionId),
    toolName,
    toolUseID: readString(value.toolUseID),
    agentID: readString(value.agentID),
    input: isRecord(value.input) ? value.input : {},
    cwd: readString(value.cwd),
    title: readString(value.title),
    displayName: readString(value.displayName),
    description: readString(value.description),
    decisionReason: readString(value.decisionReason),
    blockedPath: readString(value.blockedPath),
    risk,
    riskReason: readString(value.riskReason) || 'tool',
    allowSessionAllowed: value.allowSessionAllowed === true,
    defaultToNo: value.defaultToNo === true,
    createdAt:
      typeof value.createdAt === 'number' && Number.isFinite(value.createdAt)
        ? value.createdAt
        : null,
  };
}

async function readResponse(response: Response, action: string): Promise<unknown> {
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    // The status still tells the caller what happened.
  }
  if (!response.ok) {
    const message =
      isRecord(body) && typeof body.error === 'string' && body.error.trim()
        ? body.error
        : `HTTP ${response.status}`;
    throw new Error(message);
  }
  if (!isRecord(body) || body.ok !== true) {
    throw new Error(`The assistant bridge returned an unexpected reply while ${action}`);
  }
  return body;
}

/** Pending permission requests for this browser's selected assistant workspace. */
export async function fetchAssistantPermissions(
  settings: AssistantSettings,
  signal?: AbortSignal,
): Promise<AssistantPermissionRequest[]> {
  const response = await fetch(assistantPermissionsUrl(settings), {
    headers: assistantAuthHeaders(settings),
    signal,
    cache: 'no-store',
  });
  const body = await readResponse(response, 'reading permissions');
  const list = isRecord(body) && Array.isArray(body.permissions) ? body.permissions : [];
  const requests: AssistantPermissionRequest[] = [];
  for (const entry of list) {
    const parsed = readRequest(entry);
    if (parsed) requests.push(parsed);
  }
  return requests;
}

export async function submitAssistantPermissionDecision(
  settings: AssistantSettings,
  requestId: string,
  decision: AssistantPermissionDecision,
  message?: string,
): Promise<void> {
  const response = await fetch(assistantPermissionAnswerUrl(settings), {
    method: 'POST',
    headers: {
      ...assistantAuthHeaders(settings),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      requestId,
      decision,
      ...(message ? { message } : {}),
      ...(settings.workspace ? { workspace: settings.workspace } : {}),
    }),
  });
  await readResponse(response, 'submitting the permission decision');
}

export async function cancelAssistantPermission(
  settings: AssistantSettings,
  requestId: string,
  message?: string,
): Promise<void> {
  const response = await fetch(assistantPermissionCancelUrl(settings), {
    method: 'POST',
    headers: {
      ...assistantAuthHeaders(settings),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      requestId,
      ...(message ? { message } : {}),
      ...(settings.workspace ? { workspace: settings.workspace } : {}),
    }),
  });
  await readResponse(response, 'cancelling the permission request');
}