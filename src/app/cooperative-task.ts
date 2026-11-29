/**
 * Cooperative main-thread task used by PM evaluation.
 *
 * The external PM service is asynchronous, but BREP decoding, OCCT
 * tessellation and viewer preparation are synchronous and can block the page
 * for a long time. This task provides two tools for those stages:
 *
 * - `step()` yields to the event loop only when the current time slice is
 *   exhausted, so fast evaluations do not pay a frame per primitive;
 * - `yieldNow()` always yields, for points where the UI must paint (progress
 *   updates) or where the user must be able to cancel.
 *
 * Cancellation is cooperative: `cancel()` aborts the HTTP request and makes
 * the next checkpoint throw `PmClientError('cancelled')`.
 */
import { PmClientError } from '../cad/pm-client';

interface SchedulerLike {
  yield?: () => Promise<void>;
  postTask?: (
    callback: () => void,
    options?: { priority?: string },
  ) => Promise<unknown>;
}

let channel: MessageChannel | null = null;
let pending: Array<() => void> = [];

function scheduleMacrotask(resolve: () => void): void {
  if (typeof MessageChannel === 'undefined') {
    window.setTimeout(resolve, 0);
    return;
  }
  if (!channel) {
    channel = new MessageChannel();
    channel.port1.onmessage = () => {
      const callbacks = pending;
      pending = [];
      for (const callback of callbacks) callback();
    };
  }
  pending.push(resolve);
  channel.port2.postMessage(null);
}

/**
 * Yield to the browser so input, animation frames and paint can run. Prefer
 * the scheduler API when available and fall back to a MessageChannel task,
 * which is cheaper than repeated `setTimeout(0)` calls.
 */
export function yieldToMain(): Promise<void> {
  const scheduler = (globalThis as { scheduler?: SchedulerLike }).scheduler;
  if (scheduler?.yield) {
    return scheduler.yield().catch(() => undefined);
  }
  if (scheduler?.postTask) {
    return scheduler
      .postTask(() => undefined, { priority: 'user-visible' })
      .then(
        () => undefined,
        () => undefined,
      );
  }
  return new Promise((resolve) => scheduleMacrotask(resolve));
}

export class CooperativeTask {
  private readonly controller = new AbortController();
  private cancelled = false;
  private lastYield = performance.now();

  constructor(private readonly budgetMs = 8) {}

  /** Aborts the PM fetch when cancelled. */
  get signal(): AbortSignal {
    return this.controller.signal;
  }

  get isCancelled(): boolean {
    return this.cancelled;
  }

  cancel(): void {
    if (this.cancelled) return;
    this.cancelled = true;
    this.controller.abort();
  }

  throwIfCancelled(): void {
    if (this.cancelled) {
      throw new PmClientError('cancelled', 'The PM evaluation was cancelled');
    }
  }

  /** Always give the browser a chance to paint and handle input. */
  async yieldNow(): Promise<void> {
    this.throwIfCancelled();
    await yieldToMain();
    this.throwIfCancelled();
    this.lastYield = performance.now();
  }

  /** Yield when the current time slice is over (or when forced). */
  async step(force = false): Promise<void> {
    this.throwIfCancelled();
    if (force || performance.now() - this.lastYield >= this.budgetMs) {
      await this.yieldNow();
    }
  }
}