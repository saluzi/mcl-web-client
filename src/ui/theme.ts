import type { ResolvedTheme } from '../viewer/palette';

export type ThemeMode = 'light' | 'dark' | 'system';

const STORAGE_KEY = 'mcl_web_theme';

export class ThemeManager {
  private readonly media = window.matchMedia('(prefers-color-scheme: dark)');
  private readonly listeners = new Set<(theme: ResolvedTheme) => void>();
  private modeValue: ThemeMode;
  private resolvedValue: ResolvedTheme;

  constructor() {
    this.modeValue = this.readStoredMode();
    this.resolvedValue = this.resolve(this.modeValue);
    this.apply();
    this.media.addEventListener('change', this.onMediaChange);
  }

  get mode(): ThemeMode {
    return this.modeValue;
  }

  get resolved(): ResolvedTheme {
    return this.resolvedValue;
  }

  setMode(mode: ThemeMode): void {
    if (mode === this.modeValue) return;
    this.modeValue = mode;
    this.persist(mode);
    this.resolvedValue = this.resolve(mode);
    this.apply();
    this.emit();
  }

  subscribe(listener: (theme: ResolvedTheme) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private onMediaChange = (): void => {
    if (this.modeValue !== 'system') return;
    this.resolvedValue = this.resolve('system');
    this.apply();
    this.emit();
  };

  private resolve(mode: ThemeMode): ResolvedTheme {
    if (mode === 'system') return this.media.matches ? 'dark' : 'light';
    return mode;
  }

  private readStoredMode(): ThemeMode {
    try {
      const stored = localStorage.getItem(STORAGE_KEY);
      if (stored === 'light' || stored === 'dark' || stored === 'system') return stored;
    } catch {
      // Storage may be unavailable in private contexts.
    }
    return 'system';
  }

  private persist(mode: ThemeMode): void {
    try {
      localStorage.setItem(STORAGE_KEY, mode);
    } catch {
      // Ignore storage failures.
    }
  }

  private apply(): void {
    document.documentElement.dataset.theme = this.resolvedValue;
    document.documentElement.dataset.themeMode = this.modeValue;
    const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (meta) {
      meta.content = this.resolvedValue === 'dark' ? '#070a10' : '#eef2f8';
    }
  }

  private emit(): void {
    for (const listener of this.listeners) listener(this.resolvedValue);
  }
}