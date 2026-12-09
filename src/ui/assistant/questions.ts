/**
 * Pending DSH user questions and their answers.
 *
 * DSH forwards `ask_user_question` through the SDK host request
 * `user-question/ask`; the bridge holds that request until the browser submits
 * an answer batch. These helpers are plain HTTP and independent of the CAD
 * kernel and of the assistant React panel.
 */
import {
  assistantAuthHeaders,
  assistantQuestionAnswerUrl,
  assistantQuestionsUrl,
  type AssistantSettings,
} from './settings';

export interface AssistantQuestionOption {
  label: string;
  description?: string;
}

export interface AssistantQuestion {
  id: string;
  question: string;
  header?: string;
  detail?: string;
  options?: AssistantQuestionOption[];
  multiSelect?: boolean;
  intent?: Record<string, unknown>;
}

export interface AssistantQuestionRequest {
  requestId: string;
  sessionId: string;
  questions: AssistantQuestion[];
  createdAt: number | null;
}

export interface AssistantQuestionAnswer {
  id: string;
  selected: string[];
  custom?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function readQuestion(value: unknown): AssistantQuestion | null {
  if (!isRecord(value)) return null;
  const id = readString(value.id);
  const question = readString(value.question);
  if (!id || !question) return null;
  const options: AssistantQuestionOption[] = [];
  if (Array.isArray(value.options)) {
    for (const option of value.options) {
      if (!isRecord(option)) continue;
      const label = readString(option.label);
      if (!label) continue;
      const description = readString(option.description);
      options.push(description ? { label, description } : { label });
    }
  }
  return {
    id,
    question,
    ...(readString(value.header) ? { header: readString(value.header) } : {}),
    ...(readString(value.detail) ? { detail: readString(value.detail) } : {}),
    ...(options.length > 0 ? { options } : {}),
    ...(value.multiSelect === true ? { multiSelect: true } : {}),
    ...(isRecord(value.intent) ? { intent: value.intent } : {}),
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

/** Pending questions for this browser's selected assistant workspace. */
export async function fetchAssistantQuestions(
  settings: AssistantSettings,
  signal?: AbortSignal,
): Promise<AssistantQuestionRequest[]> {
  const response = await fetch(assistantQuestionsUrl(settings), {
    headers: assistantAuthHeaders(settings),
    signal,
  });
  const body = await readResponse(response, 'reading questions');
  const list = isRecord(body) && Array.isArray(body.questions) ? body.questions : [];
  const requests: AssistantQuestionRequest[] = [];
  for (const entry of list) {
    if (!isRecord(entry)) continue;
    const requestId = readString(entry.requestId);
    if (!requestId) continue;
    const questions = Array.isArray(entry.questions)
      ? entry.questions
          .map((value) => readQuestion(value))
          .filter((value): value is AssistantQuestion => Boolean(value))
      : [];
    if (questions.length === 0) continue;
    requests.push({
      requestId,
      sessionId: readString(entry.sessionId),
      questions,
      createdAt:
        typeof entry.createdAt === 'number' && Number.isFinite(entry.createdAt)
          ? entry.createdAt
          : null,
    });
  }
  return requests;
}

async function postQuestionAnswer(
  settings: AssistantSettings,
  payload: Record<string, unknown>,
  action: string,
): Promise<void> {
  const response = await fetch(assistantQuestionAnswerUrl(settings), {
    method: 'POST',
    headers: {
      ...assistantAuthHeaders(settings),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });
  await readResponse(response, action);
}

export function submitAssistantQuestionAnswer(
  settings: AssistantSettings,
  requestId: string,
  answers: AssistantQuestionAnswer[],
): Promise<void> {
  return postQuestionAnswer(
    settings,
    {
      requestId,
      answers,
      ...(settings.workspace ? { workspace: settings.workspace } : {}),
    },
    'submitting the answer',
  );
}

export function cancelAssistantQuestion(
  settings: AssistantSettings,
  requestId: string,
): Promise<void> {
  return postQuestionAnswer(
    settings,
    {
      requestId,
      cancelled: true,
      ...(settings.workspace ? { workspace: settings.workspace } : {}),
    },
    'cancelling the question',
  );
}