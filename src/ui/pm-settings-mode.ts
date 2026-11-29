/**
 * Which PM node settings dialog the Add PM flow should use.
 *
 * Both variants share the same input (`editor_init` + initial `fc`) and output
 * (`PmSettingsResult`); only their editing UI differs. The basic dialog exists
 * first, so the advanced choice is kept in storage but the Settings panel
 * currently disables it and the flow falls back to the basic dialog.
 */
export type PmSettingsMode = 'basic' | 'advanced';

const STORAGE_KEY = 'mcl_web_pm_settings_dialog';

export function getPmSettingsMode(): PmSettingsMode {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'advanced' ? 'advanced' : 'basic';
  } catch {
    return 'basic';
  }
}

export function setPmSettingsMode(mode: PmSettingsMode): void {
  try {
    localStorage.setItem(STORAGE_KEY, mode);
  } catch {
    // Storage may be unavailable in private contexts.
  }
}