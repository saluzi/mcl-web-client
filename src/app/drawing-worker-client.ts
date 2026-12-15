/**
 * Main-thread client for the background drawing worker. Requests are
 * serialized because the SMLib kernel is not re-entrant; each render copies
 * its BREP/STEP bytes into the worker message.
 */
import type {
  DrawingFormat,
  DrawingProjection,
  DrawingViewName,
} from '../ui/drawing-dialog';
import type {
  DrawingWorkerFailure,
  DrawingWorkerRequest,
  DrawingWorkerSuccess,
} from '../cad/drawing-worker';

export interface DrawingWorkerRenderOptions {
  source: 'brep' | 'step';
  data: Uint8Array | ArrayBuffer;
  views: DrawingViewName[];
  projection: DrawingProjection;
  hidden: boolean;
  tangentEdges: boolean;
  gap: number | null;
  formats: DrawingFormat[];
  needSvg: boolean;
  timeoutMs?: number;
}

export interface DrawingWorkerResult {
  svg?: string;
  dxf?: string;
}

interface PendingRequest {
  resolve: (result: DrawingWorkerResult) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const DEFAULT_TIMEOUT_MS = 300_000;

export class DrawingWorkerClient {
  private worker: Worker | null = null;
  private sequence = 0;
  private pending = new Map<number, PendingRequest>();
  private queue: Promise<void> = Promise.resolve();

  render(options: DrawingWorkerRenderOptions): Promise<DrawingWorkerResult> {
    const run = (): Promise<DrawingWorkerResult> => this.request(options);
    const result = this.queue.then(run, run);
    this.queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  dispose(): void {
    this.worker?.terminate();
    this.worker = null;
    this.rejectAll(new Error('The drawing worker was closed.'));
  }

  private request(options: DrawingWorkerRenderOptions): Promise<DrawingWorkerResult> {
    return new Promise((resolve, reject) => {
      const worker = this.ensureWorker();
      if (!worker) {
        reject(new Error('The browser could not start the drawing worker.'));
        return;
      }
      const id = ++this.sequence;
      const bytes =
        options.data instanceof Uint8Array
          ? options.data.slice()
          : new Uint8Array(options.data.slice(0));
      const request: DrawingWorkerRequest = {
        id,
        source: options.source,
        data: bytes.buffer,
        views: options.views,
        projection: options.projection,
        hidden: options.hidden,
        tangentEdges: options.tangentEdges,
        gap: options.gap,
        formats: options.formats,
        needSvg: options.needSvg,
      };
      const timer = setTimeout(() => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        this.restart(
          new Error(
            `The drawing worker did not answer within ${Math.round(
              (options.timeoutMs ?? DEFAULT_TIMEOUT_MS) / 1000,
            )} s.`,
          ),
        );
      }, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer });
      try {
        worker.postMessage(request, [request.data]);
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  private ensureWorker(): Worker | null {
    if (this.worker) return this.worker;
    try {
      const worker = new Worker(
        new URL('../cad/drawing-worker.ts', import.meta.url),
        { type: 'module', name: 'mcl-drawing-worker' },
      );
      worker.onmessage = (
        event: MessageEvent<DrawingWorkerSuccess | DrawingWorkerFailure>,
      ) => {
        const response = event.data;
        const pending = this.pending.get(response.id);
        if (!pending) return;
        this.pending.delete(response.id);
        clearTimeout(pending.timer);
        if (response.ok) {
          pending.resolve({ svg: response.svg, dxf: response.dxf });
        } else {
          const error = new Error(response.error) as Error & { stage?: string };
          error.stage = response.stage;
          pending.reject(error);
          // The kernel may have failed while loading; recreate it next time.
          if (response.stage === 'load') this.restart(null);
        }
      };
      worker.onerror = (event) => {
        this.restart(
          new Error(event.message || 'The drawing worker failed to start.'),
        );
      };
      this.worker = worker;
      return worker;
    } catch {
      return null;
    }
  }

  private restart(error: Error | null): void {
    const worker = this.worker;
    this.worker = null;
    worker?.terminate();
    this.rejectAll(error ?? new Error('The drawing worker was restarted.'));
  }

  private rejectAll(error: Error): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }
}