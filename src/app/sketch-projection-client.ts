/**
 * Main-thread client for the background SMLib sketch projection worker.
 */
import type { SketchPlane } from '../cad/sketch';
import type {
  SketchProjection,
  SketchProjectionLine,
} from '../ui/sketch-editor';
import type {
  SketchProjectionPlanePayload,
  SketchProjectionWorkerFailure,
  SketchProjectionWorkerRequest,
  SketchProjectionWorkerSuccess,
} from '../cad/sketch-projection-worker';

export interface SketchProjectionRequest {
  data: Uint8Array | ArrayBuffer;
  plane: SketchPlane;
  maxSegments?: number;
  timeoutMs?: number;
}

interface PendingRequest {
  resolve: (projection: SketchProjection) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const DEFAULT_TIMEOUT_MS = 120_000;

function planePayload(plane: SketchPlane): SketchProjectionPlanePayload {
  return {
    origin: [...plane.origin] as [number, number, number],
    normal: [...plane.normal] as [number, number, number],
    xAxis: [...plane.xAxis] as [number, number, number],
    yAxis: [...plane.yAxis] as [number, number, number],
  };
}

export class SketchProjectionClient {
  private worker: Worker | null = null;
  private sequence = 0;
  private pending = new Map<number, PendingRequest>();
  private queue: Promise<void> = Promise.resolve();

  project(options: SketchProjectionRequest): Promise<SketchProjection> {
    const run = (): Promise<SketchProjection> => this.request(options);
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
    this.rejectAll(new Error('The sketch projection worker was closed.'));
  }

  private request(options: SketchProjectionRequest): Promise<SketchProjection> {
    return new Promise((resolve, reject) => {
      const worker = this.ensureWorker();
      if (!worker) {
        reject(new Error('The browser could not start the sketch projection worker.'));
        return;
      }
      const id = ++this.sequence;
      const bytes =
        options.data instanceof Uint8Array
          ? options.data.slice()
          : new Uint8Array(options.data.slice(0));
      const request: SketchProjectionWorkerRequest = {
        id,
        data: bytes.buffer,
        plane: planePayload(options.plane),
        maxSegments: options.maxSegments ?? 30000,
      };
      const timer = setTimeout(() => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        this.restart(
          new Error(
            `The sketch projection worker did not answer within ${Math.round(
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
        new URL('../cad/sketch-projection-worker.ts', import.meta.url),
        { type: 'module', name: 'mcl-sketch-projection-worker' },
      );
      worker.onmessage = (
        event: MessageEvent<SketchProjectionWorkerSuccess | SketchProjectionWorkerFailure>,
      ) => {
        const response = event.data;
        const pending = this.pending.get(response.id);
        if (!pending) return;
        this.pending.delete(response.id);
        clearTimeout(pending.timer);
        if (response.ok) {
          const lines: SketchProjectionLine[] = response.lines.map((line, index) => ({
            id: `ref-${index}`,
            points: line.points,
            hidden: line.hidden || undefined,
          }));
          pending.resolve({
            lines,
            points: response.points,
            truncated: response.truncated,
            source: 'smlib',
          });
        } else {
          const error = new Error(response.error) as Error & { stage?: string };
          error.stage = response.stage;
          pending.reject(error);
          if (response.stage === 'load') this.restart(null);
        }
      };
      worker.onerror = (event) => {
        this.restart(
          new Error(event.message || 'The sketch projection worker failed to start.'),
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
    this.rejectAll(error ?? new Error('The sketch projection worker was restarted.'));
  }

  private rejectAll(error: Error): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }
}