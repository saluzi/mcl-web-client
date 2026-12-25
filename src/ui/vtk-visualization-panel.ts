/**
 * Right-dock "Visualization" panel for VTK reference models.
 *
 * Shows basic VTK dataset information and edits a physical-quantity colour
 * mapping configuration (point/cell arrays, scalar components or vector
 * magnitude, palette, range and inversion). The configuration can be
 * downloaded/uploaded as JSON; App applies it to the live Three.js scene and
 * stores it back into the vtk-model node script.
 */
import {
  VTK_COLOR_PALETTES,
  cloneVtkVisualizationConfig,
  parseVtkVisualizationConfigJson,
  resolveVtkColorRange,
  serializeVtkVisualizationConfig,
  vtkPaletteStops,
  vtkSummaryRange,
  type VtkDataArraySummary,
  type VtkDataAssociation,
  type VtkVisualizationConfig,
} from '../cad/vtk-coloring';
import {
  normalizeVtkVisualizationConfig,
  type VtkMeshMode,
  type VtkModelDatasetInfo,
  type VtkModelInfo,
} from '../cad/vtk-model';
import { icon } from './icons';
import { t, type MessageKey } from './i18n';

export interface VtkVisualizationTarget {
  nodeId: string;
  nodeName: string;
  info: VtkModelInfo;
  config: VtkVisualizationConfig | null;
  meshMode: VtkMeshMode;
}

export interface VtkVisualizationPanelOptions {
  onConfigChange: (
    nodeId: string,
    config: VtkVisualizationConfig | null,
  ) => void | Promise<void>;
  onMeshModeChange?: (
    nodeId: string,
    meshMode: VtkMeshMode,
  ) => void | Promise<void>;
  onToast?: (message: string, kind?: 'info' | 'error') => void;
  onLog?: (message: string, level?: 'info' | 'warn' | 'error') => void;
}

export interface VtkVisualizationPanelState {
  nodeId: string | null;
  nodeName: string;
  enabled: boolean;
  config: VtkVisualizationConfig | null;
  meshMode: VtkMeshMode;
  info: VtkModelInfo | null;
  error: string | null;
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

function numberFormat(value: number): string {
  if (!Number.isFinite(value)) return '—';
  const magnitude = Math.abs(value);
  if (magnitude !== 0 && (magnitude < 0.001 || magnitude >= 100000)) {
    return value.toExponential(3);
  }
  return String(Number(value.toFixed(4)));
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function safeFileName(value: string): string {
  const cleaned = value
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '_')
    .replace(/^[. ]+|[. ]+$/g, '')
    .trim()
    .slice(0, 80);
  return cleaned || 'vtk-model';
}

function componentLabel(components: number, index: number): string {
  if (components <= 4) return ['X', 'Y', 'Z', 'W'][index] ?? String(index + 1);
  return t('vtkVis.componentN', { n: index + 1 });
}

function defaultConfig(info: VtkModelInfo): VtkVisualizationConfig {
  const dataset = info.datasets[0];
  let association: VtkDataAssociation = 'point';
  let summaries: VtkDataArraySummary[] = dataset?.pointArrays ?? [];
  if (summaries.length === 0 && (dataset?.cellArrays.length ?? 0) > 0) {
    association = 'cell';
    summaries = dataset?.cellArrays ?? [];
  }
  const summary = summaries[0];
  const range = summary ? vtkSummaryRange(summary, 0) : { min: 0, max: 1 };
  return {
    version: 1,
    datasetIndex: 0,
    association,
    array: summary?.name ?? '',
    component: 0,
    autoRange: true,
    min: range.min,
    max: range.max,
    invert: false,
    palette: 'viridis',
    colorStops: vtkPaletteStops('viridis'),
  };
}

export class VtkVisualizationPanel {
  private target: VtkVisualizationTarget | null = null;
  private workingConfig: VtkVisualizationConfig | null = null;
  private enabled = false;
  private error: string | null = null;
  private signature: string | null = null;

  constructor(
    private readonly host: HTMLElement,
    private readonly options: VtkVisualizationPanelOptions,
  ) {}

  getTargetNodeId(): string | null {
    return this.target?.nodeId ?? null;
  }

  getState(): VtkVisualizationPanelState {
    return {
      nodeId: this.target?.nodeId ?? null,
      nodeName: this.target?.nodeName ?? '',
      enabled: this.enabled,
      config:
        this.enabled && this.workingConfig
          ? cloneVtkVisualizationConfig(this.workingConfig)
          : null,
      meshMode: this.target?.meshMode ?? 'surface',
      info: this.target?.info ?? null,
      error: this.error,
    };
  }

  setTarget(target: VtkVisualizationTarget | null): void {
    const signature = target
      ? `${target.nodeId}\u0000${target.nodeName}\u0000${JSON.stringify(target.info)}\u0000${
          target.config ? JSON.stringify(target.config) : 'null'
        }\u0000${target.meshMode}`
      : null;
    if (signature === this.signature) return;
    this.signature = signature;
    this.target = target;
    this.error = null;
    if (!target) {
      this.workingConfig = null;
      this.enabled = false;
      this.render();
      return;
    }
    if (target.config) {
      try {
        this.workingConfig = normalizeVtkVisualizationConfig(
          target.info,
          target.config,
        );
        this.enabled = true;
      } catch (error) {
        this.workingConfig = defaultConfig(target.info);
        this.enabled = false;
        this.error = t('vtkVis.configInvalid', {
          message: error instanceof Error ? error.message : String(error),
        });
      }
    } else {
      this.workingConfig = defaultConfig(target.info);
      this.enabled = false;
    }
    this.render();
  }

  refreshLanguage(): void {
    this.render();
  }

  private selectedDataset(): VtkModelDatasetInfo | null {
    if (!this.target || !this.workingConfig) return null;
    return this.target.info.datasets[this.workingConfig.datasetIndex] ?? null;
  }

  private summariesFor(
    dataset: VtkModelDatasetInfo,
    association: VtkDataAssociation,
  ): VtkDataArraySummary[] {
    return association === 'point' ? dataset.pointArrays : dataset.cellArrays;
  }

  private selectedSummary(): VtkDataArraySummary | null {
    const dataset = this.selectedDataset();
    if (!dataset || !this.workingConfig) return null;
    return (
      this.summariesFor(dataset, this.workingConfig.association).find(
        (entry) => entry.name === this.workingConfig?.array,
      ) ?? null
    );
  }

  private updateAutoRange(): void {
    if (!this.workingConfig) return;
    const summary = this.selectedSummary();
    if (!summary) {
      this.workingConfig.min = 0;
      this.workingConfig.max = 1;
      return;
    }
    const range = vtkSummaryRange(summary, this.workingConfig.component);
    this.workingConfig.min = range.min;
    this.workingConfig.max = range.max;
  }

  /** Pick a valid dataset/association/array/component combination. */
  private syncSelection(): void {
    if (!this.target || !this.workingConfig) return;
    const info = this.target.info;
    if (!info.datasets[this.workingConfig.datasetIndex]) {
      this.workingConfig.datasetIndex = 0;
    }
    const dataset = info.datasets[this.workingConfig.datasetIndex];
    if (!dataset) {
      this.workingConfig.array = '';
      this.workingConfig.component = 0;
      return;
    }
    if (this.summariesFor(dataset, this.workingConfig.association).length === 0) {
      const other: VtkDataAssociation =
        this.workingConfig.association === 'point' ? 'cell' : 'point';
      if (this.summariesFor(dataset, other).length > 0) {
        this.workingConfig.association = other;
      }
    }
    const summaries = this.summariesFor(dataset, this.workingConfig.association);
    if (!summaries.some((entry) => entry.name === this.workingConfig?.array)) {
      this.workingConfig.array = summaries[0]?.name ?? '';
      this.workingConfig.component = 0;
    }
    const summary = this.selectedSummary();
    if (!summary) {
      this.workingConfig.component = 0;
    } else if (
      this.workingConfig.component !== 'magnitude' &&
      (this.workingConfig.component < 0 ||
        this.workingConfig.component >= summary.components)
    ) {
      this.workingConfig.component = 0;
    }
    if (this.workingConfig.autoRange) this.updateAutoRange();
  }

  private emit(): void {
    if (!this.target || !this.workingConfig) return;
    if (!this.enabled) {
      void this.options.onConfigChange(this.target.nodeId, null);
      return;
    }
    try {
      const normalized = normalizeVtkVisualizationConfig(
        this.target.info,
        this.workingConfig,
      );
      // Keep the same config object identity: several controls capture the
      // config reference from render() and may update it without re-rendering.
      Object.assign(this.workingConfig, normalized);
      this.error = null;
      void this.options.onConfigChange(
        this.target.nodeId,
        cloneVtkVisualizationConfig(this.workingConfig),
      );
    } catch (error) {
      this.error = t('vtkVis.configInvalid', {
        message: error instanceof Error ? error.message : String(error),
      });
      this.render();
    }
  }

  private row(labelKey: MessageKey, keyClass = ''): {
    row: HTMLElement;
    control: HTMLElement;
  } {
    const row = element('div', 'pm-quick-edit-row');
    const key = element('div', `pm-quick-edit-key ${keyClass}`.trim());
    key.append(element('span', 'pm-quick-edit-key-name', t(labelKey)));
    const control = element('div', 'pm-quick-edit-control');
    row.append(key, control);
    return { row, control };
  }

  private infoRow(labelKey: MessageKey, value: string): HTMLElement {
    const row = element('div', 'vtk-vis-info-row');
    row.append(
      element('span', 'vtk-vis-info-key', t(labelKey)),
      element('span', 'vtk-vis-info-value', value),
    );
    return row;
  }

  private makeSelect(
    options: Array<{ value: string; label: string; disabled?: boolean }>,
    selected: string,
  ): HTMLSelectElement {
    const select = element('select', 'pm-quick-input vtk-vis-select');
    for (const option of options) {
      const entry = element('option', undefined, option.label);
      entry.value = option.value;
      entry.disabled = option.disabled === true;
      if (option.value === selected) entry.selected = true;
      select.append(entry);
    }
    return select;
  }

  private makeToggle(
    labelKey: MessageKey,
    checked: boolean,
    disabled = false,
  ): { label: HTMLLabelElement; input: HTMLInputElement } {
    const label = element('label', 'pm-quick-toggle');
    const input = element('input', 'pm-quick-checkbox');
    input.type = 'checkbox';
    input.checked = checked;
    input.disabled = disabled;
    const track = element('span', 'pm-quick-toggle-track');
    const text = element('span', 'pm-quick-toggle-text', t(labelKey));
    label.append(input, track, text);
    return { label, input };
  }

  private renderEmpty(): void {
    this.host.replaceChildren();
    const empty = element('div', 'panel-empty small');
    empty.append(
      element('span', 'panel-empty-title', t('vtkVis.emptyTitle')),
      element('span', 'panel-empty-hint', t('vtkVis.emptyHint')),
    );
    this.host.append(empty);
  }

  private render(): void {
    this.host.replaceChildren();
    if (!this.target || !this.workingConfig) {
      this.renderEmpty();
      return;
    }
    this.syncSelection();
    const info = this.target.info;
    const config = this.workingConfig;
    const dataset = this.selectedDataset();
    const associationSummaries = dataset
      ? this.summariesFor(dataset, config.association)
      : [];
    const summary = this.selectedSummary();

    const nodeRow = element('div', 'pm-quick-edit-node');
    const nodeIcon = element('span', 'pm-quick-edit-node-icon');
    nodeIcon.innerHTML = icon('cubeOpen');
    nodeRow.append(
      nodeIcon,
      element('span', 'pm-quick-edit-node-name', this.target.nodeName),
      element('span', 'pm-quick-edit-node-type', 'VTK'),
    );
    const scroll = element('div', 'pm-quick-edit-scroll vtk-vis-scroll');

    // ---------- basic information ----------
    const infoSection = element('div', 'pm-quick-edit-section vtk-vis-section');
    const infoHead = element('div', 'pm-quick-edit-section-head');
    infoHead.append(
      element('span', 'pm-quick-edit-section-title', t('vtkVis.info')),
    );
    infoSection.append(infoHead);
    infoSection.append(
      this.infoRow('vtkVis.format', info.format.toUpperCase()),
      this.infoRow('vtkVis.fileName', info.fileName),
      this.infoRow('vtkVis.fileSize', formatBytes(info.fileSize)),
      this.infoRow('vtkVis.scale', numberFormat(info.scale)),
      this.infoRow('vtkVis.upAxis', info.upAxis.toUpperCase()),
      this.infoRow('vtkVis.datasetCount', String(info.datasets.length)),
    );
    if (dataset) {
      const size = dataset.bounds;
      const dims = `${numberFormat(size[3] - size[0])} × ${numberFormat(
        size[4] - size[1],
      )} × ${numberFormat(size[5] - size[2])}`;
      infoSection.append(
        this.infoRow(
          'vtkVis.dataset',
          `${dataset.index + 1}. ${dataset.name}`,
        ),
        this.infoRow('vtkVis.datasetType', `${dataset.format.toUpperCase()} · ${dataset.domainType}`),
        this.infoRow('vtkVis.pointCount', String(dataset.pointCount)),
        this.infoRow('vtkVis.cellCount', String(dataset.cellCount)),
        this.infoRow('vtkVis.bounds', dims),
        this.infoRow('vtkVis.pointArrays', String(dataset.pointArrays.length)),
        this.infoRow('vtkVis.cellArrays', String(dataset.cellArrays.length)),
      );
    }
    scroll.append(infoSection);

    // ---------- mesh display scope ----------
    const meshSection = element('div', 'pm-quick-edit-section vtk-vis-section');
    const meshHead = element('div', 'pm-quick-edit-section-head');
    meshHead.append(
      element('span', 'pm-quick-edit-section-title', t('vtkVis.meshDisplay')),
    );
    meshSection.append(meshHead);
    const meshRow = this.row('vtkVis.volumeMesh');
    const meshToggle = this.makeToggle(
      'vtkVis.volumeMesh',
      this.target.meshMode === 'volume',
    );
    meshToggle.input.dataset.vtkVisControl = 'mesh-mode';
    meshToggle.label.classList.add('vtk-vis-toggle');
    meshToggle.label.querySelector('.pm-quick-toggle-text')?.remove();
    meshToggle.input.addEventListener('change', () => {
      const mode: VtkMeshMode = meshToggle.input.checked ? 'volume' : 'surface';
      if (this.target) this.target = { ...this.target, meshMode: mode };
      void this.options.onMeshModeChange?.(this.target?.nodeId ?? '', mode);
      this.render();
    });
    meshRow.control.append(meshToggle.label);
    meshSection.append(meshRow.row);
    meshSection.append(
      element('div', 'insp-note vtk-vis-mesh-hint', t('vtkVis.meshModeHint')),
    );
    scroll.append(meshSection);

    // ---------- colouring controls ----------
    const colorSection = element('div', 'pm-quick-edit-section vtk-vis-section');
    const colorHead = element('div', 'pm-quick-edit-section-head');
    colorHead.append(
      element('span', 'pm-quick-edit-section-title', t('vtkVis.coloring')),
    );
    colorSection.append(colorHead);

    const hasArrays = Boolean(
      dataset &&
        (dataset.pointArrays.length + dataset.cellArrays.length > 0),
    );
    const enableRow = this.row('vtkVis.enable');
    const enableToggle = this.makeToggle('vtkVis.enable', this.enabled, !hasArrays);
    enableToggle.input.dataset.vtkVisControl = 'enable';
    enableToggle.label.classList.add('vtk-vis-toggle');
    enableToggle.label.querySelector('.pm-quick-toggle-text')?.remove();
    enableToggle.input.addEventListener('change', () => {
      if (enableToggle.input.checked && !summary) {
        enableToggle.input.checked = false;
        return;
      }
      this.enabled = enableToggle.input.checked;
      if (this.enabled) {
        this.updateAutoRange();
        this.emit();
      } else {
        this.emit();
      }
      this.render();
    });
    enableRow.control.append(enableToggle.label);
    colorSection.append(enableRow.row);

    if (!hasArrays) {
      colorSection.append(
        element('div', 'insp-note', t('vtkVis.noArrays')),
      );
    } else {
      if (info.datasets.length > 1) {
        const datasetRow = this.row('vtkVis.dataset');
        const select = this.makeSelect(
          info.datasets.map((entry) => ({
            value: String(entry.index),
            label: `${entry.index + 1}. ${entry.name} (${entry.format.toUpperCase()})`,
          })),
          String(config.datasetIndex),
        );
        select.dataset.vtkVisControl = 'dataset';
        select.addEventListener('change', () => {
          config.datasetIndex = Number(select.value);
          config.array = '';
          config.component = 0;
          this.syncSelection();
          if (config.autoRange) this.updateAutoRange();
          if (this.enabled && !this.selectedSummary()) {
            this.enabled = false;
          }
          this.emit();
          this.render();
        });
        datasetRow.control.append(select);
        colorSection.append(datasetRow.row);
      }

      const associationRow = this.row('vtkVis.association');
      const associationSelect = this.makeSelect(
        [
          {
            value: 'point',
            label: t('vtkVis.pointData'),
            disabled: (dataset?.pointArrays.length ?? 0) === 0,
          },
          {
            value: 'cell',
            label: t('vtkVis.cellData'),
            disabled: (dataset?.cellArrays.length ?? 0) === 0,
          },
        ],
        config.association,
      );
      associationSelect.dataset.vtkVisControl = 'association';
      associationSelect.addEventListener('change', () => {
        config.association =
          associationSelect.value === 'cell' ? 'cell' : 'point';
        config.array = '';
        config.component = 0;
        this.syncSelection();
        if (config.autoRange) this.updateAutoRange();
        if (this.enabled && !this.selectedSummary()) this.enabled = false;
        this.emit();
        this.render();
      });
      associationRow.control.append(associationSelect);
      colorSection.append(associationRow.row);

      const quantityRow = this.row('vtkVis.quantity');
      const quantitySelect = this.makeSelect(
        associationSummaries.length > 0
          ? associationSummaries.map((entry) => ({
              value: entry.name,
              label:
                entry.components > 1
                  ? t('vtkVis.vectorTag', {
                      name: entry.name,
                      components: entry.components,
                    })
                  : t('vtkVis.scalarTag', { name: entry.name }),
            }))
          : [{ value: '', label: t('vtkVis.noArrays'), disabled: true }],
        config.array,
      );
      quantitySelect.disabled = associationSummaries.length === 0;
      quantitySelect.dataset.vtkVisControl = 'quantity';
      quantitySelect.addEventListener('change', () => {
        config.array = quantitySelect.value;
        config.component = 0;
        if (config.autoRange) this.updateAutoRange();
        this.emit();
        this.render();
      });
      quantityRow.control.append(quantitySelect);
      colorSection.append(quantityRow.row);

      const componentRow = this.row('vtkVis.component');
      let componentSelect: HTMLSelectElement;
      if (!summary || summary.components <= 1) {
        componentSelect = this.makeSelect(
          [{ value: '0', label: t('vtkVis.scalar') }],
          '0',
        );
        componentSelect.disabled = true;
        config.component = 0;
      } else {
        const options: Array<{ value: string; label: string }> = [];
        for (let index = 0; index < summary.components; index += 1) {
          options.push({
            value: String(index),
            label: componentLabel(summary.components, index),
          });
        }
        options.push({ value: 'magnitude', label: t('vtkVis.magnitude') });
        componentSelect = this.makeSelect(
          options,
          String(config.component),
        );
      }
      componentSelect.dataset.vtkVisControl = 'component';
      componentSelect.addEventListener('change', () => {
        config.component =
          componentSelect.value === 'magnitude'
            ? 'magnitude'
            : Number(componentSelect.value);
        if (config.autoRange) this.updateAutoRange();
        this.emit();
        this.render();
      });
      componentRow.control.append(componentSelect);
      colorSection.append(componentRow.row);

      const paletteRow = this.row('vtkVis.palette');
      const knownPalette = VTK_COLOR_PALETTES.some(
        (entry) => entry.id === config.palette,
      );
      const paletteOptions = VTK_COLOR_PALETTES.map((entry) => ({
        value: entry.id,
        label: entry.id,
      }));
      if (!knownPalette) {
        paletteOptions.push({ value: config.palette, label: t('vtkVis.paletteCustom') });
      }
      const paletteSelect = this.makeSelect(paletteOptions, config.palette);
      paletteSelect.dataset.vtkVisControl = 'palette';
      paletteSelect.addEventListener('change', () => {
        config.palette = paletteSelect.value;
        if (VTK_COLOR_PALETTES.some((entry) => entry.id === config.palette)) {
          config.colorStops = vtkPaletteStops(config.palette);
        }
        this.emit();
        this.render();
      });
      paletteRow.control.append(paletteSelect);
      colorSection.append(paletteRow.row);

      const rampRow = element('div', 'vtk-vis-ramp-row');
      const displayStops = (config.invert
        ? config.colorStops.map((stop) => ({
            position: 1 - stop.position,
            color: stop.color,
          }))
        : config.colorStops
      ).slice().sort((a, b) => a.position - b.position);
      const ramp = element('div', 'vtk-vis-ramp');
      ramp.style.background = `linear-gradient(to right, ${displayStops
        .map((stop) => `${stop.color} ${Math.round(stop.position * 1000) / 10}%`)
        .join(', ')})`;
      const rampLabels = element('div', 'vtk-vis-ramp-labels');
      const effectiveRange = summary
        ? resolveVtkColorRange(summary, config)
        : { min: config.min, max: config.max };
      rampLabels.append(
        element('span', undefined, numberFormat(effectiveRange.min)),
        element('span', undefined, numberFormat(effectiveRange.max)),
      );
      rampRow.append(ramp, rampLabels);
      colorSection.append(rampRow);

      const rangeRow = this.row('vtkVis.autoRange');
      const rangeControls = element('div', 'vtk-vis-range-controls');
      const autoToggle = this.makeToggle('vtkVis.autoRange', config.autoRange);
      autoToggle.input.dataset.vtkVisControl = 'auto-range';
      const minInput = element('input', 'pm-quick-input vtk-vis-number');
      minInput.type = 'number';
      minInput.step = 'any';
      minInput.value = String(config.min);
      minInput.disabled = config.autoRange;
      minInput.dataset.vtkVisControl = 'min';
      minInput.setAttribute('aria-label', t('vtkVis.min'));
      const maxInput = element('input', 'pm-quick-input vtk-vis-number');
      maxInput.type = 'number';
      maxInput.step = 'any';
      maxInput.value = String(config.max);
      maxInput.disabled = config.autoRange;
      maxInput.dataset.vtkVisControl = 'max';
      maxInput.setAttribute('aria-label', t('vtkVis.max'));
      const commitRange = (): void => {
        const min = Number(minInput.value);
        const max = Number(maxInput.value);
        if (!Number.isFinite(min) || !Number.isFinite(max)) {
          this.error = t('vtkVis.configInvalid', { message: t('vtkVis.min') + ' / ' + t('vtkVis.max') });
          this.render();
          return;
        }
        if (!config.autoRange && !(max > min)) {
          this.error = t('vtkVis.configInvalid', {
            message: `${t('vtkVis.max')} ≤ ${t('vtkVis.min')}`,
          });
          this.render();
          return;
        }
        config.min = min;
        config.max = max;
        this.error = null;
        this.emit();
      };
      minInput.addEventListener('change', commitRange);
      maxInput.addEventListener('change', commitRange);
      autoToggle.input.addEventListener('change', () => {
        config.autoRange = autoToggle.input.checked;
        if (config.autoRange) this.updateAutoRange();
        this.error = null;
        this.emit();
        this.render();
      });
      const rangeInputs = element('div', 'vtk-vis-range-inputs');
      rangeInputs.append(minInput, maxInput);
      rangeControls.append(autoToggle.label, rangeInputs);
      rangeRow.control.append(rangeControls);
      colorSection.append(rangeRow.row);

      const invertRow = this.row('vtkVis.invert');
      const invertToggle = this.makeToggle('vtkVis.invert', config.invert);
      invertToggle.input.dataset.vtkVisControl = 'invert';
      invertToggle.label.querySelector('.pm-quick-toggle-text')?.remove();
      invertToggle.input.addEventListener('change', () => {
        config.invert = invertToggle.input.checked;
        this.emit();
        this.render();
      });
      invertRow.control.append(invertToggle.label);
      colorSection.append(invertRow.row);
    }

    const actions = element('div', 'vtk-vis-actions');
    const downloadButton = element(
      'button',
      'vtk-vis-btn',
      t('vtkVis.downloadConfig'),
    );
    downloadButton.type = 'button';
    downloadButton.dataset.vtkVisAction = 'download';
    downloadButton.disabled = !this.enabled || !summary;
    downloadButton.addEventListener('click', () => this.downloadConfig());
    const uploadButton = element(
      'button',
      'vtk-vis-btn',
      t('vtkVis.uploadConfig'),
    );
    uploadButton.type = 'button';
    uploadButton.dataset.vtkVisAction = 'upload';
    const fileInput = element('input', 'vtk-vis-file');
    fileInput.type = 'file';
    fileInput.accept = '.json,application/json';
    fileInput.hidden = true;
    fileInput.dataset.vtkVisControl = 'file';
    fileInput.addEventListener('change', () => {
      const file = fileInput.files?.[0] ?? null;
      fileInput.value = '';
      if (file) void this.uploadConfig(file);
    });
    uploadButton.addEventListener('click', () => fileInput.click());
    actions.append(downloadButton, uploadButton, fileInput);
    colorSection.append(actions);

    if (this.error) {
      colorSection.append(element('div', 'vtk-vis-error', this.error));
    }
    scroll.append(colorSection);
    this.host.append(nodeRow, scroll);
  }

  private downloadConfig(): void {
    if (!this.target || !this.workingConfig) return;
    try {
      this.workingConfig = normalizeVtkVisualizationConfig(
        this.target.info,
        this.workingConfig,
      );
    } catch (error) {
      this.error = t('vtkVis.configSaveFailed', {
        message: error instanceof Error ? error.message : String(error),
      });
      this.render();
      this.options.onToast?.(this.error, 'error');
      return;
    }
    const file = `${safeFileName(this.target.nodeName)}-vtk-coloring.json`;
    const blob = new Blob([serializeVtkVisualizationConfig(this.workingConfig)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = file;
    anchor.rel = 'noopener';
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    this.options.onLog?.(`Downloaded VTK colour config ${file}`, 'info');
    this.options.onToast?.(t('vtkVis.configDownloaded', { file }), 'info');
  }

  private async uploadConfig(file: File): Promise<void> {
    if (!this.target) return;
    try {
      const text = await file.text();
      const parsed = parseVtkVisualizationConfigJson(text);
      const normalized = normalizeVtkVisualizationConfig(this.target.info, parsed);
      this.workingConfig = normalized;
      this.enabled = true;
      this.error = null;
      this.emit();
      this.options.onLog?.(
        `Applied VTK colour config ${file.name} (${normalized.association} ${normalized.array})`,
        'info',
      );
      this.options.onToast?.(t('vtkVis.configApplied'), 'info');
      this.render();
    } catch (error) {
      this.error = t('vtkVis.configInvalid', {
        message: error instanceof Error ? error.message : String(error),
      });
      this.options.onLog?.(
        `VTK colour config ${file.name} rejected: ${
          error instanceof Error ? error.message : String(error)
        }`,
        'warn',
      );
      this.options.onToast?.(this.error, 'error');
      this.render();
    }
  }
}