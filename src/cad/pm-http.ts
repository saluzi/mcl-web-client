/**
 * Shared JSON transport for the PM service's auxiliary endpoints.
 *
 * The evaluation endpoint has its own richer response contract
 * (`pm-client.ts`), while `/definitions`, `/init` and `/upload` exchange small
 * JSON documents or raw files. They take an explicit service base URL so the
 * same page can aggregate several PM services.
 */
import { getPmServiceUrl, getPmTimeoutSeconds, PmClientError } from './pm-client';

export function getPmServicePath(path: string, serviceUrl?: string | null): string {
  const base = serviceUrl?.trim() || getPmServiceUrl();
  return `${base}${path}`;
}

/**
 * POST `body` as JSON to `path` and return the parsed response payload.
 * Failures use the same `PmClientError` codes as the evaluation client.
 */
export async function postPmJson(
  path: string,
  body: unknown,
  serviceUrl?: string | null,
): Promise<unknown> {
  const endpoint = getPmServicePath(path, serviceUrl);
  const timeoutSeconds = getPmTimeoutSeconds();
  const controller = new AbortController();
  const timer = window.setTimeout(
    () => controller.abort(),
    Math.round(timeoutSeconds * 1000),
  );

  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'X-MCL-Client': 'mcl-web-client',
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (error) {
    window.clearTimeout(timer);
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw new PmClientError(
        'timeout',
        `The service did not answer within ${timeoutSeconds} s`,
      );
    }
    const detail = error instanceof Error ? error.message : String(error);
    throw new PmClientError('network', detail);
  }
  window.clearTimeout(timer);

  if (!response.ok) {
    let detail = response.statusText;
    try {
      const text = await response.text();
      if (text.trim()) detail = text.trim().slice(0, 300);
    } catch {
      // Keep the status text.
    }
    throw new PmClientError(
      'http',
      `The service answered ${response.status}: ${detail}`,
      response.status,
    );
  }

  try {
    return await response.json();
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new PmClientError('invalid-response', `Invalid JSON response: ${detail}`);
  }
}