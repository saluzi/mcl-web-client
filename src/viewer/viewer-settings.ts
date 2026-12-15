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
const SECTION_CAPS_STORAGE_KEY = 'mcl_web_section_caps';
const REFERENCE_PLANES_STORAGE_KEY = 'mcl_web_reference_planes';
const ORIGIN_AXES_STORAGE_KEY = 'mcl_web_origin_axes';

/** Section caps are on unless the user explicitly turned them off. */
export function getSectionCapsVisible(): boolean {
  try {
    return localStorage.getItem(SECTION_CAPS_STORAGE_KEY) !== '0';
  } catch {
    return true;
  }
}

export function setSectionCapsVisible(enabled: boolean): void {
  try {
    localStorage.setItem(SECTION_CAPS_STORAGE_KEY, enabled ? '1' : '0');
  } catch {
    // Storage may be unavailable in private contexts.
  }
}

/** The origin reference planes are visible by default. */
export function getReferencePlanesVisible(): boolean {
  try {
    return localStorage.getItem(REFERENCE_PLANES_STORAGE_KEY) !== '0';
  } catch {
    return true;
  }
}

export function setReferencePlanesVisible(enabled: boolean): void {
  try {
    localStorage.setItem(REFERENCE_PLANES_STORAGE_KEY, enabled ? '1' : '0');
  } catch {
    // Storage may be unavailable in private contexts.
  }
}

/** The origin coordinate triad is visible by default. */
export function getOriginAxesVisible(): boolean {
  try {
    return localStorage.getItem(ORIGIN_AXES_STORAGE_KEY) !== '0';
  } catch {
    return true;
  }
}

export function setOriginAxesVisible(enabled: boolean): void {
  try {
    localStorage.setItem(ORIGIN_AXES_STORAGE_KEY, enabled ? '1' : '0');
  } catch {
    // Storage may be unavailable in private contexts.
  }
}
