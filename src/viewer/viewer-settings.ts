/**
 * Browser-local display preferences for the main 3D viewer.
 *
 * Back-face colour is off by default so a single-sided surface keeps the
 * existing CAD look (the front face is shaded, the reverse side shows only its
 * edges). Turning it on renders both sides with the same material.
 */
const BACKFACE_COLOR_STORAGE_KEY = 'mcl_web_backface_color';

export function getBackfaceColored(): boolean {
  try {
    return localStorage.getItem(BACKFACE_COLOR_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function setBackfaceColored(enabled: boolean): void {
  try {
    localStorage.setItem(BACKFACE_COLOR_STORAGE_KEY, enabled ? '1' : '0');
  } catch {
    // Storage may be unavailable in private contexts.
  }
}