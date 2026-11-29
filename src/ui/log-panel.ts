/**
 * Bottom-dock activity log.
 *
 * Every entry has four structured fields: a millisecond-precision local
 * timestamp with an explicit UTC offset, a level (`DEBUG`/`INFO`/`WARN`/
 * `ERROR`), a source tag and the message body. Levels drive both a coloured
 * pill and a left rule, but the level name and icon are always present so
 * colour is never the only signal.
 *
 * Messages wrap (`white-space: pre-wrap`) so stack traces are never truncated.
 * To keep very large logs responsive each row uses `content-visibility: auto`
 * with an intrinsic size estimate and the buffer is capped at `MAX_ENTRIES`,
 * dropping the oldest rows first.
 */
import { t } from './i18n';
import { icon } from './icons';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface LogEntry {
  id: number;
  /** Plain local timestamp including the UTC offset, e.g. `… .482 +08:00`. */
  time: string;
  /** ISO-8601 timestamp in UTC, for the `<time datetime>` attribute. */
  isoTimestamp: string;
  level: LogLevel;
  source: string;
  message: string;
}

interface StoredEntry extends LogEntry {
  date: Date;
  row: HTMLElement;
}

export interface LogPanelOptions {
  /** Called after a confirmed clear with the number of removed entries. */
  onCleared?: (count: number) => void;
}

const LEVEL_ORDER: Record<LogLevel, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
};

const LEVEL_LABEL: Record<LogLevel, string> = {
  debug: 'DEBUG',
  info: 'INFO',
  warn: 'WARN',
  error: 'ERROR',
};

const LEVEL_ICON: Record<LogLevel, string> = {
  debug: 'logDebug',
  info: 'logInfo',
  warn: 'logWarn',
  error: 'logError',
};

/** Oldest entries are dropped past this count. */
export const MAX_LOG_ENTRIES = 2000;

const pad = (value: number, width = 2): string => String(value).padStart(width, '0');

/**
 * `YYYY-MM-DD HH:mm:ss.SSS ±HH:MM` in the user's local time zone. The offset is
 * always printed so two machines (or a log exported from another zone) cannot
 * be confused about the wall-clock time.
 */
export function formatLogTimestamp(date: Date): string {
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const absolute = Math.abs(offsetMinutes);
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.` +
    `${pad(date.getMilliseconds(), 3)} ${sign}${pad(Math.floor(absolute / 60))}:` +
    `${pad(absolute % 60)}`
  );
}

function toIsoTimestamp(date: Date): string {
  return date.toISOString();
}

function requireElement<T extends Element>(root: ParentNode, selector: string): T {
  const element = root.querySelector<T>(selector);
  if (!element) throw new Error(`Missing log panel element: ${selector}`);
  return element;
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.stack || error.message;
  return String(error);
}

export class LogPanel {
  private readonly root: HTMLElement;
  private readonly list: HTMLElement;
  private readonly empty: HTMLElement;
  private readonly count: HTMLElement;
  private readonly levelFilter: HTMLSelectElement;
  private readonly search: HTMLInputElement;
  private readonly clearButton: HTMLButtonElement;
  private readonly confirm: HTMLElement;
  private readonly confirmOk: HTMLButtonElement;
  private readonly confirmCancel: HTMLButtonElement;
  private readonly options: LogPanelOptions;
  private readonly entries: StoredEntry[] = [];
  private readonly observer: MutationObserver;
  private nextId = 0;
  private minLevel: LogLevel = 'debug';
  private query = '';
  private badgeSink: ((badge: string) => void) | null = null;

  constructor(root: HTMLElement, options: LogPanelOptions = {}) {
    this.root = root;
    this.options = options;
    this.list = requireElement<HTMLElement>(root, '#log-list');
    this.empty = requireElement<HTMLElement>(root, '#log-empty');
    this.count = requireElement<HTMLElement>(root, '#log-count');
    this.levelFilter = requireElement<HTMLSelectElement>(root, '#log-level-filter');
    this.search = requireElement<HTMLInputElement>(root, '#log-filter-text');
    this.clearButton = requireElement<HTMLButtonElement>(root, '#btn-clear-logs');
    this.confirm = requireElement<HTMLElement>(root, '#log-confirm');
    this.confirmOk = requireElement<HTMLButtonElement>(root, '#log-clear-confirm');
    this.confirmCancel = requireElement<HTMLButtonElement>(root, '#log-clear-cancel');

    this.clearButton.addEventListener('click', () => this.openConfirm());
    this.confirmCancel.addEventListener('click', () => this.closeConfirm());
    this.confirmOk.addEventListener('click', () => this.clear());
    this.confirm.addEventListener('click', (event) => {
      if (event.target === this.confirm) this.closeConfirm();
    });
    // The confirmation is modal for keyboard shortcuts: keep Delete, Ctrl+Z and
    // friends away from the app while it is open.
    this.confirm.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        this.closeConfirm();
        return;
      }
      event.stopPropagation();
    });

    this.levelFilter.addEventListener('change', () => {
      this.minLevel = this.parseLevel(this.levelFilter.value);
      this.applyFilters();
    });
    this.search.addEventListener('input', () => {
      this.query = this.search.value.trim().toLowerCase();
      this.applyFilters();
    });

    // The dock hides inactive panels with the `hidden` attribute; scroll to the
    // latest entry as soon as the log tab becomes visible.
    this.observer = new MutationObserver(() => {
      if (!this.root.hidden) this.scrollToBottom();
    });
    this.observer.observe(this.root, { attributes: true, attributeFilter: ['hidden'] });

    this.refreshLanguage();
    this.applyFilters();
    this.updateClearState();
  }

  /** Append one structured entry. */
  add(level: LogLevel, source: string, message: string): LogEntry {
    const date = new Date();
    const entry: StoredEntry = {
      id: ++this.nextId,
      date,
      time: formatLogTimestamp(date),
      isoTimestamp: toIsoTimestamp(date),
      level,
      source,
      message,
      row: document.createElement('div'),
    };
    entry.row = this.createRow(entry);

    const pinned = this.isPinnedToBottom();
    this.entries.push(entry);
    this.list.append(entry.row);

    while (this.entries.length > MAX_LOG_ENTRIES) {
      const dropped = this.entries.shift();
      dropped?.row.remove();
    }

    entry.row.hidden = !this.matches(entry);
    this.updateEmptyState();
    this.updateCounts();
    this.updateClearState();
    if (pinned || this.entries.length === 1) this.scrollToBottom();
    return this.snapshot(entry);
  }

  debug(source: string, message: string): LogEntry {
    return this.add('debug', source, message);
  }

  info(source: string, message: string): LogEntry {
    return this.add('info', source, message);
  }

  warn(source: string, message: string): LogEntry {
    return this.add('warn', source, message);
  }

  error(source: string, message: string): LogEntry {
    return this.add('error', source, message);
  }

  /** Log an exception, preserving its stack trace when the browser has one. */
  fail(source: string, error: unknown, context?: string): LogEntry {
    const detail = errorText(error);
    return this.add('error', source, context ? `${context}: ${detail}` : detail);
  }

  /** Snapshot of every stored entry (oldest first). */
  getEntries(): LogEntry[] {
    return this.entries.map((entry) => this.snapshot(entry));
  }

  /** Entries currently visible under the level/search filters. */
  getVisibleEntries(): LogEntry[] {
    return this.entries.filter((entry) => this.matches(entry)).map((entry) => this.snapshot(entry));
  }

  /** Clear every entry; callers usually go through the confirmation first. */
  clear(): void {
    const removed = this.entries.length;
    this.entries.length = 0;
    this.list.replaceChildren();
    this.closeConfirm();
    this.updateEmptyState();
    this.updateCounts();
    this.updateClearState();
    this.list.focus({ preventScroll: true });
    this.options.onCleared?.(removed);
  }

  /** Let the owning dock show the entry count on the tab. */
  setBadgeSink(sink: ((badge: string) => void) | null): void {
    this.badgeSink = sink;
    this.updateCounts();
  }

  /** Re-apply language-dependent text (used by `App.onLanguageChanged`). */
  refreshLanguage(): void {
    this.search.placeholder = t('log.searchPlaceholder');
    this.updateEmptyState();
  }

  private parseLevel(value: string): LogLevel {
    return value === 'info' || value === 'warn' || value === 'error' ? value : 'debug';
  }

  private matches(entry: LogEntry): boolean {
    if (LEVEL_ORDER[entry.level] < LEVEL_ORDER[this.minLevel]) return false;
    if (!this.query) return true;
    return `${entry.level} ${entry.source} ${entry.message}`.toLowerCase().includes(this.query);
  }

  private createRow(entry: StoredEntry): HTMLElement {
    const row = document.createElement('div');
    row.className = `log-row is-${entry.level}`;
    row.dataset.level = entry.level;
    row.dataset.source = entry.source;
    row.dataset.entryId = String(entry.id);

    const time = document.createElement('time');
    time.className = 'log-time';
    time.dateTime = entry.isoTimestamp;
    time.textContent = entry.time;

    const level = document.createElement('span');
    level.className = 'log-level';
    const levelIcon = document.createElement('span');
    levelIcon.className = 'icon';
    levelIcon.innerHTML = icon(LEVEL_ICON[entry.level]);
    const levelText = document.createElement('span');
    levelText.className = 'log-level-text';
    levelText.textContent = LEVEL_LABEL[entry.level];
    level.append(levelIcon, levelText);

    const source = document.createElement('span');
    source.className = 'log-source';
    source.textContent = entry.source;
    source.title = entry.source;

    const message = document.createElement('span');
    message.className = 'log-message';
    message.textContent = entry.message;

    row.append(time, level, source, message);
    return row;
  }

  private applyFilters(): void {
    let visible = 0;
    for (const entry of this.entries) {
      const shown = this.matches(entry);
      entry.row.hidden = !shown;
      if (shown) visible += 1;
    }
    this.updateEmptyState();
    this.updateCounts();
  }

  private updateEmptyState(): void {
    const visible = this.entries.filter((entry) => this.matches(entry)).length;
    const show = this.entries.length === 0 || visible === 0;
    this.empty.hidden = !show;
    if (show) {
      const filtered = this.entries.length > 0;
      this.empty.textContent = t(filtered ? 'log.emptyFiltered' : 'log.empty');
    }
  }

  private updateCounts(): void {
    const visible = this.entries.filter((entry) => this.matches(entry)).length;
    const total = this.entries.length;
    this.count.textContent = visible === total ? String(total) : `${visible}/${total}`;
    this.badgeSink?.(total > 0 ? String(total) : '');
  }

  private updateClearState(): void {
    this.clearButton.disabled = this.entries.length === 0;
  }

  private openConfirm(): void {
    if (this.entries.length === 0) return;
    this.confirm.hidden = false;
    this.confirmOk.focus();
  }

  private closeConfirm(): void {
    if (this.confirm.hidden) return;
    this.confirm.hidden = true;
    this.clearButton.focus({ preventScroll: true });
  }

  private isPinnedToBottom(): boolean {
    const { scrollTop, clientHeight, scrollHeight } = this.list;
    return scrollHeight - (scrollTop + clientHeight) <= 24;
  }

  private scrollToBottom(): void {
    this.list.scrollTop = this.list.scrollHeight;
  }

  private snapshot(entry: StoredEntry): LogEntry {
    return {
      id: entry.id,
      time: entry.time,
      isoTimestamp: entry.isoTimestamp,
      level: entry.level,
      source: entry.source,
      message: entry.message,
    };
  }
}