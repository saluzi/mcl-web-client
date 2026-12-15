/**
 * Reusable quick-edit fields for a PM document.
 *
 * The right-dock quick editor owns one node and applies through App, while the
 * PM settings dialog and the feature editor edit a local JSON document. This
 * component only renders typed key/value rows for caller-supplied sections and
 * reports every edit through the section setters, so all three surfaces share
 * the same controls without sharing their save semantics.
 */
import { clonePmData } from '../cad/feature-model';
import { icon } from './icons';
import { t, type MessageKey } from './i18n';

export type PmQuickFieldKind = 'number' | 'string' | 'boolean' | 'json';

export interface PmQuickFieldJsonRequest {
  title: string;
  path: string;
  value: unknown;
  onApply: (value: unknown) => void;
  aboveModals?: boolean;
}

interface PmQuickFieldSectionBase {
  id: string;
  /** Localized label; when omitted, `label` or the raw key is shown. */
  labelKey?: MessageKey;
  label?: string;
  path: string;
}

/** A dictionary rendered as one row per key. */
export interface PmQuickFieldRecordSection extends PmQuickFieldSectionBase {
  kind: 'record';
  get: () => Record<string, unknown> | null;
  set: (key: string, value: unknown) => void;
}

/** A single JSON value (arrays, objects or scalars) edited in the JSON window. */
export interface PmQuickFieldValueSection extends PmQuickFieldSectionBase {
  kind: 'value';
  key: string;
  get: () => unknown;
  set: (value: unknown) => void;
}

export type PmQuickFieldSection =
  | PmQuickFieldRecordSection
  | PmQuickFieldValueSection;

export interface PmQuickFieldsOptions {
  openJsonValue: (request: PmQuickFieldJsonRequest) => void;
  onChange?: () => void;
  /** Called when numeric input makes the local document temporarily invalid. */
  onValidityChange?: (valid: boolean) => void;
}

const TYPE_KEYS: Record<PmQuickFieldKind, MessageKey> = {
  number: 'pmQuickEdit.type.number',
  string: 'pmQuickEdit.type.string',
  boolean: 'pmQuickEdit.type.boolean',
  json: 'pmQuickEdit.type.json',
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function kindOf(value: unknown): PmQuickFieldKind {
  if (typeof value === 'boolean') return 'boolean';
  if (typeof value === 'number') return 'number';
  if (typeof value === 'string') return 'string';
  return 'json';
}

function typeLabel(value: unknown): string {
  if (Array.isArray(value)) return t('pmQuickEdit.type.array');
  if (value === null) return t('pmQuickEdit.type.null');
  if (isRecord(value)) return t('pmQuickEdit.type.object');
  return t(TYPE_KEYS[kindOf(value)]);
}

function jsonSummary(value: unknown): string {
  if (Array.isArray(value)) {
    return t('pmQuickEdit.summaryArray', { count: value.length });
  }
  if (value === null) return 'null';
  if (isRecord(value)) {
    return t('pmQuickEdit.summaryObject', { count: Object.keys(value).length });
  }
  return String(value);
}

const element = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

export class PmQuickFields {
  private sections: PmQuickFieldSection[] = [];
  private readonly invalidRows = new Set<string>();

  constructor(
    private readonly host: HTMLElement,
    private readonly options: PmQuickFieldsOptions,
  ) {}

  setSections(sections: PmQuickFieldSection[]): void {
    this.sections = sections;
    this.invalidRows.clear();
    this.render();
  }

  refreshLanguage(): void {
    this.render();
  }

  hasErrors(): boolean {
    return this.invalidRows.size > 0;
  }

  render(): void {
    this.host.replaceChildren();
    const scroll = element('div', 'pm-quick-edit-scroll');
    for (const section of this.sections) {
      scroll.append(this.renderSection(section));
    }
    this.host.append(scroll);
    this.reportValidity();
  }

  private renderSection(section: PmQuickFieldSection): HTMLElement {
    const wrapper = element('section', 'pm-quick-edit-section');
    wrapper.dataset.pmQuickSection = section.id;
    const head = element('div', 'pm-quick-edit-section-head');
    head.append(
      element(
        'span',
        'pm-quick-edit-section-title',
        section.label ?? (section.labelKey ? t(section.labelKey) : section.id),
      ),
      element('code', 'pm-quick-edit-section-path', section.path),
    );
    wrapper.append(head);

    if (section.kind === 'value') {
      const row = this.renderValueRow(
        section.id,
        section.key,
        section.get(),
        (value) => section.set(value),
      );
      wrapper.append(row);
      return wrapper;
    }

    const values = section.get();
    const keys = values ? Object.keys(values) : [];
    if (!values || keys.length === 0) {
      wrapper.append(
        element('div', 'pm-quick-edit-section-empty', t('pmQuickEdit.emptyDict')),
      );
      return wrapper;
    }

    const rows = element('div', 'pm-quick-edit-rows');
    for (const key of keys) {
      rows.append(this.renderRecordRow(section, key, values[key]));
    }
    wrapper.append(rows);
    return wrapper;
  }

  private renderRecordRow(
    section: PmQuickFieldRecordSection,
    key: string,
    value: unknown,
  ): HTMLElement {
    return this.renderValueRow(section.id, key, value, (next) =>
      section.set(key, next),
    );
  }

  private renderValueRow(
    sectionId: string,
    key: string,
    value: unknown,
    setValue: (value: unknown) => void,
  ): HTMLElement {
    const kind = kindOf(value);
    if (kind === 'json') {
      return this.renderJsonControl(sectionId, key, value, setValue);
    }

    const invalidKey = `${sectionId}:${key}`;
    const row = this.rowShell(invalidKey, key, typeLabel(value));
    row.dataset.pmQuickKind = kind;
    const control = row.querySelector<HTMLElement>('.pm-quick-edit-control');
    const error = row.querySelector<HTMLElement>('.pm-quick-edit-row-error');
    if (!control || !error) return row;

    if (kind === 'boolean') {
      const toggle = element('label', 'pm-quick-toggle');
      const input = element('input', 'pm-quick-checkbox');
      input.type = 'checkbox';
      input.checked = value === true;
      input.dataset.pmQuickControl = 'boolean';
      input.setAttribute('role', 'switch');
      const track = element('span', 'pm-quick-toggle-track');
      const text = element('span', 'pm-quick-toggle-text', input.checked ? 'true' : 'false');
      toggle.append(input, track, text);
      input.addEventListener('change', () => {
        setValue(input.checked);
        text.textContent = input.checked ? 'true' : 'false';
        this.options.onChange?.();
      });
      control.prepend(toggle);
      return row;
    }

    const input = element('input', 'pm-quick-input');
    input.dataset.pmQuickControl = kind;
    if (kind === 'string') {
      input.type = 'text';
      input.value = String(value);
      input.spellcheck = false;
      input.addEventListener('input', () => {
        this.clearInvalid(invalidKey, row, error);
        setValue(input.value);
        this.options.onChange?.();
      });
    } else {
      input.type = 'number';
      input.step = 'any';
      input.value = String(value);
      input.addEventListener('input', () => {
        const raw = input.value.trim();
        const numeric = Number(raw);
        if (raw.length === 0 || !Number.isFinite(numeric)) {
          this.markInvalid(
            invalidKey,
            row,
            error,
            t('pmQuickEdit.invalid'),
          );
          return;
        }
        this.clearInvalid(invalidKey, row, error);
        setValue(numeric);
        this.options.onChange?.();
      });
    }
    control.prepend(input);
    return row;
  }

  private renderJsonControl(
    sectionId: string,
    key: string,
    value: unknown,
    apply: (value: unknown) => void,
  ): HTMLElement {
    const row = this.rowShell(`${sectionId}:${key}`, key, typeLabel(value));
    row.dataset.pmQuickKind = 'json';
    const control = row.querySelector<HTMLElement>('.pm-quick-edit-control');
    if (!control) return row;

    const isArray = Array.isArray(value);
    const button = element('button', 'pm-quick-json-btn');
    button.type = 'button';
    button.dataset.pmQuickJson = '';
    const summary = element('span', 'pm-quick-json-summary', jsonSummary(value));
    summary.dataset.pmQuickJsonSummary = '';
    const type = element(
      'span',
      'pm-quick-json-type',
      isArray
        ? t('pmQuickEdit.type.array')
        : value === null
          ? t('pmQuickEdit.type.null')
          : t('pmQuickEdit.type.object'),
    );
    const editIcon = element('span', 'icon pm-quick-json-icon');
    editIcon.innerHTML = icon('edit');
    button.append(summary, type, editIcon);
    button.title = t('pmQuickEdit.editJson');
    button.setAttribute('aria-label', `${t('pmQuickEdit.editJson')}: ${key}`);
    button.addEventListener('click', () => {
      const section = this.sections.find((item) => item.id === sectionId);
      const label = section
        ? (section.label ?? (section.labelKey ? t(section.labelKey) : section.id))
        : sectionId;
      this.options.openJsonValue({
        title: t('pmQuickEdit.jsonTitle', { key }),
        path: `${label} · ${key}`,
        value: clonePmData(value),
        aboveModals: true,
        onApply: (next) => {
          apply(next);
          this.render();
          this.options.onChange?.();
        },
      });
    });
    control.append(button);
    return row;
  }

  private rowShell(invalidKey: string, key: string, type?: string): HTMLElement {
    const row = element('div', 'pm-quick-edit-row');
    row.dataset.pmQuickRow = '';
    row.dataset.pmQuickKey = key;
    row.dataset.pmQuickInvalidKey = invalidKey;
    const keyColumn = element('div', 'pm-quick-edit-key');
    keyColumn.append(element('span', 'pm-quick-edit-key-name', key));
    if (type) keyColumn.append(element('span', 'pm-quick-edit-type', type));
    const control = element('div', 'pm-quick-edit-control');
    const error = element('span', 'pm-quick-edit-row-error');
    error.hidden = true;
    control.append(error);
    row.append(keyColumn, control);
    return row;
  }

  private markInvalid(
    invalidKey: string,
    row: HTMLElement,
    error: HTMLElement,
    message: string,
  ): void {
    this.invalidRows.add(invalidKey);
    row.classList.add('is-invalid');
    error.hidden = false;
    error.textContent = message;
    this.reportValidity();
  }

  private clearInvalid(
    invalidKey: string,
    row: HTMLElement,
    error: HTMLElement,
  ): void {
    this.invalidRows.delete(invalidKey);
    row.classList.remove('is-invalid');
    error.hidden = true;
    error.textContent = '';
    this.reportValidity();
  }

  private reportValidity(): void {
    this.options.onValidityChange?.(this.invalidRows.size === 0);
  }
}