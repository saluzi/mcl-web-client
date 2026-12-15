/**
 * Background SMLib drawing renderer.
 *
 * Loading the drawing kernel, importing the BREP and projecting all views can
 * take seconds on large assemblies. Running that in a module worker keeps the
 * CAD viewport responsive; the message contract is intentionally plain data.
 */
import type {
  DrawingFormat,
  DrawingProjection,
  DrawingViewName,
} from '../ui/drawing-dialog';

export interface DrawingWorkerRequest {
  id: number;
  source: 'brep' | 'step';
  data: ArrayBuffer;
  views: DrawingViewName[];
  projection: DrawingProjection;
  hidden: boolean;
  tangentEdges: boolean;
  gap: number | null;
  formats: DrawingFormat[];
  /** Generate SVG even when it is not one of `formats` (for the preview). */
  needSvg: boolean;
}

export interface DrawingWorkerSuccess {
  id: number;
  ok: true;
  svg?: string;
  dxf?: string;
}

export interface DrawingWorkerFailure {
  id: number;
  ok: false;
  error: string;
  stage: 'load' | 'import' | 'draw';
}

type SmlibModule = typeof import('@classcad/smlibwasm');

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<DrawingWorkerRequest>) => void) | null;
  postMessage: (message: DrawingWorkerSuccess | DrawingWorkerFailure) => void;
};

let smlibPromise: Promise<SmlibModule> | null = null;
let queue: Promise<void> = Promise.resolve();

function loadSmlib(): Promise<SmlibModule> {
  smlibPromise ??= import('@classcad/smlibwasm');
  return smlibPromise;
}

function disposeImported(imported: any, views: readonly any[]): void {
  for (const view of views) {
    for (const edge of [...(view?.visible ?? []), ...(view?.hidden ?? [])]) {
      try {
        edge?.dispose?.();
      } catch {
        // Best-effort disposal.
      }
    }
  }
  const disposeShape = (shape: any): void => {
    if (!shape) return;
    if (Array.isArray(shape)) {
      for (const item of shape) disposeShape(item);
      return;
    }
    try {
      shape.dispose?.();
    } catch {
      // Already disposed or owned by another shape.
    }
  };
  disposeShape(imported);
}

async function handle(request: DrawingWorkerRequest): Promise<void> {
  let stage: 'load' | 'import' | 'draw' = 'load';
  let imported: any = null;
  let views: any[] = [];
  try {
    const smlib = await loadSmlib();
    stage = 'import';
    const bytes = new Uint8Array(request.data);
    imported =
      request.source === 'step'
        ? smlib.fromStep(bytes)
        : smlib.fromBrep(bytes);
    stage = 'draw';
    views = smlib.drawingViews(imported as any, request.views, {
      projection: request.projection,
      hidden: request.hidden,
      tangentEdges: request.tangentEdges,
      gap: request.gap,
    });
    const wantsSvg =
      request.needSvg ||
      request.formats.includes('svg') ||
      !request.formats.includes('dxf');
    const svg = wantsSvg ? smlib.toSvg(views) : undefined;
    const dxf = request.formats.includes('dxf') ? smlib.toDxf(views) : undefined;
    scope.postMessage({ id: request.id, ok: true, svg, dxf });
  } catch (error) {
    scope.postMessage({
      id: request.id,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
      stage,
    });
  } finally {
    disposeImported(imported, views);
  }
}

scope.onmessage = (event) => {
  const request = event.data;
  queue = queue.then(() => handle(request));
};