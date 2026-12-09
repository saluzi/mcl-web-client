/**
 * Which 2D sketch engine the geometry toolbar creates.
 *
 * `planegcs` is the built-in sketch editor backed by @salusoft89/planegcs.
 * `jsketcher` opens the embedded JSketcher editor and stores its native
 * SketchFormat_V3 JSON in the node script.
 */
export type SketchEngine = 'planegcs' | 'jsketcher';

const STORAGE_KEY = 'mcl_web_sketch_engine';

export function getSketchEngine(): SketchEngine {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'jsketcher'
      ? 'jsketcher'
      : 'planegcs';
  } catch {
    return 'planegcs';
  }
}

export function setSketchEngine(engine: SketchEngine): void {
  try {
    localStorage.setItem(STORAGE_KEY, engine);
  } catch {
    // Storage may be unavailable in private contexts.
  }
}