/**
 * Right-dock quick editor for the selected PM node.
 *
 * The panel shows two key-value dictionaries from the node's FeatureCollection:
 * the root feature's `geometry.parameters` and the document's
 * `model_global_param`. Scalars get native controls (text, number, checkbox);
 * lists and dictionaries open a floating JSON editor. The Apply button writes
 * the whole edited document back through App's normal PM feature-edit path.
 */
import {
  clonePmData,
  parsePmFeatureTree,
  type PmFeatureCollection,
} from '../cad/feature-model';
import { icon } from './icons';
import { t, type MessageKey } from './i18n';

export interface PmQuickEditTarget {
  id: string;
  name: string;
  script: string;
}

export interface PmQuickEditJsonRequest {
  title: string;
  path: string;
  value: unknown;
  onApply: (value: unknown) => void | Promise<void>;
}

export interface PmQuickEditOptions {
  onApply: (nodeId: string, document: PmFeatureCollection) => Promise<void> | void;
  openJsonValue: (request: PmQuickEditJsonRequest) => void;
  closeJsonValue?: () => void;
}

export type PmQuickEditSection = 'parameters' | 'global';
export type PmQuickEditKind = 'number' | 'string' | 'boolean' | 'json';

export interface PmQuickEditEntry {
  key: string;
  kind: PmQuickEditKind;
  typeLabel: string;
  value: unknown;
}

export interface PmQuickEditState {
  nodeId: string | null;
  nodeName: string;
  dirty: boolean;
  applying: boolean;
  error: string | null;
  parameters: PmQuickEditEntry[];
  global: PmQuickEditEntry[];
}

const TYPE_KEYS: Record<PmQuickEditKind, MessageKey> = {
  number: 'pmQuickEdit.type.number',
  string: 'pmQuickEdit.type.string',
  boolean: 'pmQuickEdit.type.boolean',
  json: 'pmQuickEdit.type.json',
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function kindOf(value: unknown): PmQuickEditKind {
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
  if (Array.isArray(value)) return t('pmQuickEdit.summaryArray', { count: value.length });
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

export class PmQuickEditPanel {
  private document: PmFeatureCollection | null = null;
  private nodeId: string | null = null;
  private nodeName = '';
  private creatorType = '';
  private loadedSignature: string | null | undefined = undefined;
  private dirty = false;
  private applying = false;
  private error: string | null = null;
  private applyError: string | null = null;
  private readonly invalidRows = new Set<string>();

  constructor(
    private readonly host: HTMLElement,
    private readonly options: PmQuickEditOptions,
  ) {}

  get isDirty(): boolean {
    return this.dirty;
  }

  getTargetNodeId(): string | null {
    return this.nodeId;
  }

  /** Serializable state for tests and runtime extensions. */
  getState(): PmQuickEditState {
    return {
      nodeId: this.nodeId,
      nodeName: this.nodeName,
      dirty: this.dirty,
      applying: this.applying,
      error: this.error,
      parameters: this.entries('parameters'),
      global: this.entries('global'),
    };
  }

  /**
   * Point the panel at the selected PM node. Re-rendering with the same node
   * and script keeps unsaved edits intact; a different node/script reloads.
   */
  setTarget(target: PmQuickEditTarget | null): void {
    const signature = target ? `${target.id}\u0000${target.script}` : null;
    if (signature === this.loadedSignature) return;
    this.options.closeJsonValue?.();
    this.loadedSignature = signature;
    this.nodeId = target?.id ?? null;
    this.nodeName = target?.name ?? '';
    this.creatorType = '';
    this.document = null;
    this.error = null;
    this.applyError = null;
    this.dirty = false;
    this.applying = false;
    this.invalidRows.clear();

    if (target) {
      try {
        const tree = parsePmFeatureTree(target.script, target.id, target.name);
        this.document = clonePmData(tree.document);
        this.creatorType = tree.roots[0]?.creatorType ?? '';
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.error = t('pmQuickEdit.parseError', { message });
      }
    }
    this.render();
  }

  refreshLanguage(): void {
    this.render();
  }

  private sectionValues(section: PmQuickEditSection): Record<string, unknown> | null {
    if (!this.document) return null;
    if (section === 'global') {
      const value = this.document.model_global_param;
      return isRecord(value) ? value : null;
    }
    const parameters = this.document.features[0]?.geometry?.parameters;
    return isRecord(parameters) ? parameters : null;
  }

  private entries(section: PmQuickEditSection): PmQuickEditEntry[] {
    const values = this.sectionValues(section);
    if (!values) return [];
    return Object.entries(values).map(([key, value]) => ({
      key,
      kind: kindOf(value),
      typeLabel: typeLabel(value),
      value: clonePmData(value),
    }));
  }

  private updateValue(
    section: PmQuickEditSection,
    key: string,
    value: unknown,
  ): void {
    const values = this.sectionValues(section);
    if (!values) return;
    values[key] = value;
    this.dirty = true;
    this.applyError = null;
  }

  private render(): void {
    this.host.replaceChildren();
    this.host.classList.toggle('is-dirty', this.dirty);

    if (!this.nodeId) {
      this.renderEmpty();
      return;
    }
    if (!this.document) {
      this.renderError();
      return;
    }

    const header = element('div', 'pm-quick-edit-node');
    const nodeIcon = element('span', 'pm-quick-edit-node-icon');
    nodeIcon.innerHTML = icon('pm');
    const nodeName = element('span', 'pm-quick-edit-node-name', this.nodeName);
    nodeName.dataset.pmQuickNode = '';
    const nodeType = element('span', 'pm-quick-edit-node-type', this.creatorType);
    const state = element('span', 'pm-quick-edit-state');
    state.dataset.pmQuickState = '';
    header.append(nodeIcon, nodeName, nodeType, state);

    const scroll = element('div', 'pm-quick-edit-scroll');
    scroll.append(
      this.renderSection(
        'parameters',
        t('pmQuickEdit.parameters'),
        'features[0].geometry.parameters',
      ),
      this.renderSection(
        'global',
        t('pmQuickEdit.global'),
        'model_global_param',
      ),
    );

    const footer = element('div', 'pm-quick-edit-footer');
    const status = element('span', 'pm-quick-edit-status');
    status.dataset.pmQuickStatus = '';
    const apply = element('button', 'script-btn primary pm-quick-apply');
    apply.type = 'button';
    apply.dataset.pmQuickApply = '';
    apply.textContent = this.applying ? t('pmQuickEdit.applying') : t('pmQuickEdit.apply');
    apply.disabled =
      this.applying || !this.dirty || this.invalidRows.size > 0;
    apply.addEventListener('click', () => void this.apply());
    footer.append(status, apply);

    this.host.append(header, scroll, footer);
    this.updateChrome();
  }

  private renderEmpty(): void {
    const empty = element('div', 'pm-quick-edit-empty');
    const iconWrap = element('span', 'pm-quick-edit-empty-icon');
    iconWrap.innerHTML = icon('edit');
    const copy = element('div', 'pm-quick-edit-empty-copy');
    copy.append(
      element('div', 'pm-quick-edit-empty-title', t('pmQuickEdit.emptyTitle')),
      element('div', 'pm-quick-edit-empty-hint', t('pmQuickEdit.emptyHint')),
    );
    empty.append(iconWrap, copy);
    this.host.append(empty);
  }

  private renderError(): void {
    const error = element('div', 'pm-quick-edit-empty is-error');
    const iconWrap = element('span', 'pm-quick-edit-empty-icon');
    iconWrap.innerHTML = icon('alert');
    const copy = element('div', 'pm-quick-edit-empty-copy');
    copy.append(
      element('div', 'pm-quick-edit-empty-title', t('pmQuickEdit.errorTitle')),
      element('div', 'pm-quick-edit-empty-hint', this.error ?? ''),
    );
    error.append(iconWrap, copy);
    this.host.append(error);
  }

  private renderSection(
    section: PmQuickEditSection,
    title: string,
    path: string,
  ): HTMLElement {
    const wrapper = element('section', 'pm-quick-edit-section');
    wrapper.dataset.pmQuickSection = section;
    const head = element('div', 'pm-quick-edit-section-head');
    const titleElement = element('span', 'pm-quick-edit-section-title', title);
    const pathElement = element('code', 'pm-quick-edit-section-path', path);
    head.append(titleElement, pathElement);
    wrapper.append(head);

    const values = this.sectionValues(section);
    const keys = values ? Object.keys(values) : [];
    if (!values || keys.length === 0) {
      wrapper.append(
        element(
          'div',
          'pm-quick-edit-section-empty',
          t('pmQuickEdit.emptyDict'),
        ),
      );
      return wrapper;
    }

    const rows = element('div', 'pm-quick-edit-rows');
    for (const key of keys) {
      rows.append(this.renderRow(section, key, values[key]));
    }
    wrapper.append(rows);
    return wrapper;
  }

  private renderRow(
    section: PmQuickEditSection,
    key: string,
    value: unknown,
  ): HTMLElement {
    const kind = kindOf(value);
    const row = element('div', 'pm-quick-edit-row');
    row.dataset.pmQuickRow = '';
    row.dataset.pmQuickKey = key;
    row.dataset.pmQuickKind = kind;

    const keyColumn = element('div', 'pm-quick-edit-key');
    const name = element('span', 'pm-quick-edit-key-name', key);
    const badge = element('span', 'pm-quick-edit-type', typeLabel(value));
    keyColumn.append(name, badge);

    const control = element('div', 'pm-quick-edit-control');
    const error = element('span', 'pm-quick-edit-row-error');
    error.hidden = true;
    const invalidKey = `${section}:${key}`;

    if (kind === 'boolean') {
      const toggle = element('label', 'pm-quick-toggle');
      const input = element('input', 'pm-quick-checkbox');
      input.type = 'checkbox';
      input.checked = value === true;
      input.dataset.pmQuickControl = 'boolean';
      input.setAttribute('role', 'switch');
      const track = element('span', 'pm-quick-toggle-track');
      const text = element(
        'span',
        'pm-quick-toggle-text',
        input.checked ? 'true' : 'false',
      );
      toggle.append(input, track, text);
      input.addEventListener('change', () => {
        this.updateValue(section, key, input.checked);
        text.textContent = input.checked ? 'true' : 'false';
        this.updateChrome();
      });
      control.append(toggle);
    } else if (kind === 'json') {
      const isArray = Array.isArray(value);
      const button = element('button', 'pm-quick-json-btn');
      button.type = 'button';
      button.dataset.pmQuickJson = '';
      const summary = element('span', 'pm-quick-json-summary', jsonSummary(value));
      const type = element(
        'span',
        'pm-quick-json-type',
        isArray ? t('pmQuickEdit.type.array') : value === null
          ? t('pmQuickEdit.type.null')
          : t('pmQuickEdit.type.object'),
      );
      const editIcon = element('span', 'icon pm-quick-json-icon');
      editIcon.innerHTML = icon('edit');
      button.append(summary, type, editIcon);
      button.title = t('pmQuickEdit.editJson');
      button.setAttribute('aria-label', `${t('pmQuickEdit.editJson')}: ${key}`);
      button.addEventListener('click', () =>
        this.openJsonValue(section, key, value),
      );
      control.append(button);
    } else {
      const input = element('input', 'pm-quick-input');
      input.dataset.pmQuickControl = kind;
      if (kind === 'string') {
        input.type = 'text';
        input.value = String(value);
        input.spellcheck = false;
        input.addEventListener('input', () => {
          this.clearInvalid(invalidKey, row, error);
          this.updateValue(section, key, input.value);
          this.updateChrome();
        });
      } else {
        input.type = 'number';
        input.step = 'any';
        input.value = String(value);
        input.addEventListener('input', () => {
          const raw = input.value.trim();
          const numeric = Number(raw);
          const valid = raw.length > 0 && Number.isFinite(numeric);
          if (!valid) {
            this.markInvalid(
              invalidKey,
              row,
              error,
              t('pmQuickEdit.invalid'),
            );
            this.updateChrome();
            return;
          }
          this.clearInvalid(invalidKey, row, error);
          this.updateValue(section, key, numeric);
          this.updateChrome();
        });
      }
      control.append(input);
    }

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
  }

  private updateChrome(): void {
    this.host.classList.toggle('is-dirty', this.dirty);
    const state = this.host.querySelector<HTMLElement>('[data-pm-quick-state]');
    if (state) {
      state.textContent = this.applying
        ? t('pmQuickEdit.applying')
        : this.invalidRows.size > 0
          ? t('pmQuickEdit.invalid')
          : this.applyError
            ? this.applyError
            : this.dirty
              ? t('pmQuickEdit.dirty')
              : t('pmQuickEdit.clean');
      state.classList.toggle('is-dirty', this.dirty);
      state.classList.toggle('is-error', this.invalidRows.size > 0 || Boolean(this.applyError));
    }
    const status = this.host.querySelector<HTMLElement>('[data-pm-quick-status]');
    if (status) {
      status.textContent = this.applying
        ? t('pmQuickEdit.applying')
        : this.invalidRows.size > 0
          ? t('pmQuickEdit.invalid')
          : this.applyError
            ? this.applyError
            : this.dirty
              ? t('pmQuickEdit.dirty')
              : t('pmQuickEdit.clean');
      status.classList.toggle('is-error', this.invalidRows.size > 0 || Boolean(this.applyError));
      status.classList.toggle('is-dirty', this.dirty);
    }
    const apply = this.host.querySelector<HTMLButtonElement>('[data-pm-quick-apply]');
    if (apply) {
      apply.disabled =
        this.applying || !this.dirty || this.invalidRows.size > 0;
      apply.textContent = this.applying
        ? t('pmQuickEdit.applying')
        : t('pmQuickEdit.apply');
    }
  }

  private openJsonValue(
    section: PmQuickEditSection,
    key: string,
    value: unknown,
  ): void {
    const sectionLabel =
      section === 'parameters'
        ? t('pmQuickEdit.parameters')
        : t('pmQuickEdit.global');
    this.options.openJsonValue({
      title: t('pmQuickEdit.jsonTitle', { key }),
      path: `${sectionLabel} · ${key}`,
      value: clonePmData(value),
      onApply: (next) => {
        if (this.nodeId === null) return;
        this.updateValue(section, key, next);
        this.render();
      },
    });
  }

  private async apply(): Promise<void> {
    if (
      !this.document ||
      !this.nodeId ||
      this.applying ||
      !this.dirty ||
      this.invalidRows.size > 0
    ) {
      return;
    }
    this.applying = true;
    this.updateChrome();
    const nodeId = this.nodeId;
    const document = clonePmData(this.document);
    try {
      await this.options.onApply(nodeId, document);
    } catch (error) {
      this.applyError = error instanceof Error ? error.message : String(error);
    } finally {
      this.applying = false;
      this.updateChrome();
    }
  }
}