import type { TreeNode } from '../app/tree';
import { tryParseReferenceScript } from '../cad/reference-model';
import type { BodyInfo, OccHandle, Vec3 } from '../cad/types';
import type { PickResult } from '../viewer/pick-types';
import { getLanguage, t } from './i18n';
import { icon } from './icons';
import { curveLabel, modeMeta, surfaceLabel } from './labels';
import {
  pmCreatorTypeFromScript,
  renderPmIcon,
  resolvePmIconName,
  resolvePmIconService,
} from './pm-icons';

export interface InspectorNodeState {
  node: TreeNode;
  /** Effective visibility (node + ancestor folders + primitive switch). */
  visible: boolean;
  primitives: BodyInfo[];
  selectedBodyId: string | null;
  childCount: number;
}

export interface InspectorState {
  pick: PickResult | null;
  body: BodyInfo | null;
  preview: boolean;
  occ: OccHandle | null;
  node: InspectorNodeState | null;
}

const TOP_ABS_LABELS: Record<number, string> = {
  0: 'TopAbs_COMPOUND',
  1: 'TopAbs_COMPSOLID',
  2: 'TopAbs_SOLID',
  3: 'TopAbs_SHELL',
  4: 'TopAbs_FACE',
  5: 'TopAbs_WIRE',
  6: 'TopAbs_EDGE',
  7: 'TopAbs_VERTEX',
  8: 'TopAbs_SHAPE',
};

const TOP_ABS_ORIENTATION: Record<number, string> = {
  0: 'FORWARD',
  1: 'REVERSED',
  2: 'INTERNAL',
  3: 'EXTERNAL',
};

const numberFormat = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });

const fmt = (value: number): string => numberFormat.format(value);

const vec = (value: Vec3): string =>
  `${fmt(value[0])}, ${fmt(value[1])}, ${fmt(value[2])}`;

const row = (label: string, value: string, mono = true): string =>
  `<div class="prop"><span class="prop-k">${label}</span><span class="prop-v${mono ? ' mono' : ''}">${value}</span></div>`;

const withUnit = (value: string, unit: string): string => `${value}<i>${unit}</i>`;

const formatBytes = (bytes: number): string => {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
};

const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

// OCCT tolerances are often ~1e-7 mm, which would round to "0" with the
// regular 2-decimal formatter.
const fmtTolerance = (value: number): string =>
  value !== 0 && Math.abs(value) < 0.001 ? value.toExponential(1) : fmt(value);

const yesNo = (value: boolean): string => (value ? t('common.yes') : t('common.no'));

const bodyMeta = (body: BodyInfo): string =>
  t('insp.nodePrimitiveMeta', {
    faces: body.faceCount,
    edges: body.edgeCount,
    vertices: body.vertexCount,
  });

function occSubsection(occ: OccHandle, preview: boolean): string {
  const access = preview ? 'getOccHover()' : 'getOccSelection()';
  const shapeType = TOP_ABS_LABELS[occ.shapeType] ?? '—';
  const orientation = TOP_ABS_ORIENTATION[occ.orientation] ?? '—';
  return `
    <div class="insp-section">
      <div class="insp-section-head">${t('insp.occ')}</div>
      <div class="prop-list">
        ${row(t('insp.handle'), occ.className, false)}
        ${row('ShapeType', `${shapeType} (${occ.shapeType})`)}
        ${row('Orientation', `${orientation} (${occ.orientation})`)}
        ${occ.tolerance !== null ? row('Tolerance', withUnit(fmtTolerance(occ.tolerance), 'mm')) : ''}
        ${row(t('insp.arrayIndex'), `${occ.index}`, false)}
      </div>
      <div class="occ-access">
        <span class="occ-access-k">${t('insp.direct')}</span>
        <code>window.mcl_web.${access}.shape</code>
      </div>
    </div>`;
}

function bodyRows(body: BodyInfo): string {
  return [
    row(t('insp.volume'), withUnit(fmt(body.volume), 'mm³')),
    row(t('insp.surfaceArea'), withUnit(fmt(body.area), 'mm²')),
    row(
      t('insp.size'),
      withUnit(`${fmt(body.bbox[0])} × ${fmt(body.bbox[1])} × ${fmt(body.bbox[2])}`, 'mm'),
    ),
    row(t('insp.center'), withUnit(vec(body.center), 'mm')),
    row(t('insp.topology'), bodyMeta(body), false),
  ].join('');
}

function ownerCard(body: BodyInfo): string {
  return `
    <div class="insp-section">
      <div class="insp-section-head">${t('insp.owner')}</div>
      <div class="entity-card">
        <div class="entity-name"><span class="entity-dot"></span>${escapeHtml(body.name)}</div>
        <div class="entity-meta">${t('insp.entityVolume', { volume: fmt(body.volume) })}</div>
        <div class="entity-meta">${fmt(body.bbox[0])} × ${fmt(body.bbox[1])} × ${fmt(body.bbox[2])} mm</div>
      </div>
    </div>`;
}

function emptyMarkup(): string {
  return `
    <div class="insp-empty">
      <div class="empty-orb"><span class="icon">${icon('cursor')}</span></div>
      <h3>${t('insp.emptyTitle')}</h3>
      <p>${t('insp.emptyBody')}</p>
    </div>
    <div class="insp-tip">
      ${t('insp.tipModes')}<br />
      <kbd>Esc</kbd> ${t('insp.tipClear')} · <kbd>F</kbd> ${t('insp.tipFit')}
    </div>`;
}

function pickInspector(
  pick: PickResult,
  body: BodyInfo | null,
  preview: boolean,
  occ: OccHandle | null,
): string {
  const meta = modeMeta(pick.mode);
  const bodyName = body ? escapeHtml(body.name) : t('insp.bodyFallback');
  const bodyId = body?.id ?? pick.bodyId;

  let subtitle = '';
  let rows = '';
  let footer = '';

  if (pick.mode === 'face') {
    const face = pick.info;
    subtitle = t('insp.faceTitle', { id: face.id });
    rows = [
      row(t('insp.surface'), surfaceLabel(face.surface), false),
      row(t('insp.area'), withUnit(fmt(face.area), 'mm²')),
      face.radius !== null ? row(t('insp.radius'), withUnit(fmt(face.radius), 'mm')) : '',
      row(t('insp.normal'), face.normal ? vec(face.normal) : '—'),
      row(t('insp.center'), withUnit(vec(face.center), 'mm')),
      row(t('insp.faceId'), `${face.id}`, false),
    ].join('');
  } else if (pick.mode === 'edge') {
    const edge = pick.info;
    subtitle = t('insp.edgeTitle', { id: edge.id });
    rows = [
      row(t('insp.curve'), curveLabel(edge.curve), false),
      row(t('insp.length'), withUnit(fmt(edge.length), 'mm')),
      edge.radius !== null ? row(t('insp.radius'), withUnit(fmt(edge.radius), 'mm')) : '',
      row(t('insp.start'), withUnit(vec(edge.start), 'mm')),
      row(t('insp.end'), withUnit(vec(edge.end), 'mm')),
      row(t('insp.edgeId'), `${edge.id}`, false),
    ].join('');
  } else if (pick.mode === 'wire') {
    const wire = pick.info;
    subtitle = t('insp.wireTitle', { id: wire.id });
    rows = [
      row(t('insp.edgeCount'), `${wire.edgeCount}`, false),
      row(t('insp.totalLength'), withUnit(fmt(wire.length), 'mm')),
      row(t('insp.closed'), yesNo(wire.closed), false),
    ].join('');
  } else if (pick.mode === 'shell') {
    const shell = pick.info;
    subtitle = t('insp.shellTitle', { id: shell.id });
    rows = [
      row(t('insp.faceCount'), `${shell.faceCount}`, false),
      row(t('insp.area'), withUnit(fmt(shell.area), 'mm²')),
      row(t('insp.closed'), yesNo(shell.closed), false),
    ].join('');
  } else if (pick.mode === 'vertex') {
    const vertex = pick.info;
    subtitle = t('insp.vertexTitle', { id: vertex.id });
    rows = [
      row('X', withUnit(fmt(vertex.point[0]), 'mm')),
      row('Y', withUnit(fmt(vertex.point[1]), 'mm')),
      row('Z', withUnit(fmt(vertex.point[2]), 'mm')),
      row(t('insp.vertexId'), `${vertex.id}`, false),
    ].join('');
  } else {
    subtitle = t('insp.wholeBody');
    rows = body ? bodyRows(body) : '';
  }

  if (body) footer = ownerCard(body);
  else footer = `<div class="entity-id mono">${escapeHtml(bodyId)}</div>`;

  return `
    <div class="pick-head">
      <span class="pick-badge">
        <span class="icon">${icon(pick.mode)}</span>${meta.label}
      </span>
      ${getLanguage() === 'zh' ? `<span class="pick-en">${meta.english}</span>` : ''}
      ${preview ? `<span class="preview-flag">${t('insp.hoverPreview')}</span>` : ''}
    </div>
    <h2 class="pick-title">${bodyName}<span>${subtitle ? ` / ${subtitle}` : ''}</span></h2>
    <div class="prop-list">${rows}</div>
    ${occ ? occSubsection(occ, preview) : ''}
    ${footer}
  `;
}

function primitiveRows(state: InspectorNodeState): string {
  if (state.primitives.length === 0) {
    return `<div class="insp-note">${t('insp.nodeEmpty')}</div>`;
  }
  const node = state.node;
  if (node.type === 'folder') return '';
  return state.primitives
    .map((body) => {
      const active = body.id === state.selectedBodyId ? ' is-active' : '';
      const hidden = node.primitiveVisible[body.id] === false ? ' is-hidden' : '';
      return `
        <button class="node-body-row${active}${hidden}" type="button" data-action="select-body" data-body-id="${body.id}">
          <span class="node-body-dot"></span>
          <span class="node-body-main">
            <span class="node-body-name">${escapeHtml(body.name)}</span>
            <span class="node-body-meta">${bodyMeta(body)}</span>
          </span>
          <span class="node-body-index mono">#${body.index}</span>
        </button>`;
    })
    .join('');
}

function nodeInspector(state: InspectorNodeState): string {
  const { node, primitives, visible } = state;
  const isFolder = node.type === 'folder';
  const isPm = node.type === 'pm';
  const isJsketch = node.type === 'jsketch';
  const isSketch = node.type === 'sketch' || isJsketch;
  const isReference = node.type === 'reference';
  const reference = isReference ? tryParseReferenceScript(node.script) : null;
  const typeLabel = isFolder
    ? t('tree.folder')
    : isPm
      ? t('tree.pm')
      : isJsketch
        ? t('tree.jsketch')
        : isSketch
          ? t('tree.sketch')
          : isReference
          ? t('tree.reference')
          : t('tree.geometry');
  const titleLabel = isFolder
    ? t('insp.folderTitle')
    : isPm
      ? t('insp.pmTitle')
      : isJsketch
        ? t('insp.jsketchTitle')
        : isSketch
          ? t('insp.sketchTitle')
          : isReference
          ? t('insp.referenceTitle')
          : t('insp.nodeTitle');
  const totalFaces = primitives.reduce((sum, body) => sum + body.faceCount, 0);
  const totalEdges = primitives.reduce((sum, body) => sum + body.edgeCount, 0);
  const totalVertices = primitives.reduce((sum, body) => sum + body.vertexCount, 0);
  const selected = state.selectedBodyId
    ? (primitives.find((body) => body.id === state.selectedBodyId) ?? null)
    : null;

  const rows = [
    row(t('insp.nodeType'), typeLabel, false),
    row(t('insp.nodeVisible'), yesNo(visible), false),
    isFolder
      ? row(t('insp.nodeChildren'), String(state.childCount), false)
      : row(t('insp.nodePrimitives'), String(primitives.length), false),
  ];

  if (!isFolder) {
    rows.push(
      row(
        t('insp.nodeColor'),
        `<span class="color-chip" style="background:${node.color}"></span> ${node.color}`,
        false,
      ),
      row(t('insp.nodeOpacity'), `${Math.round(node.opacity * 100)}%`, false),
    );
    rows.push(row(t('insp.nodeTopology'), t('insp.nodePrimitiveMeta', {
      faces: totalFaces,
      edges: totalEdges,
      vertices: totalVertices,
    }), false));
  }

  const primitiveSection = isFolder
    ? `
      <div class="insp-section">
        <div class="insp-section-head">${t('insp.folderTitle')}</div>
        <div class="insp-note">${t('insp.folderHint')}</div>
      </div>`
    : `
      <div class="insp-section">
        <div class="insp-section-head">${t('insp.nodePrimitiveList')}</div>
        <div class="node-body-list">${primitiveRows(state)}</div>
        <div class="insp-tip compact">${t('insp.nodePickHint')}</div>
        ${
          selected
            ? `<div class="primitive-detail">
                 <div class="insp-section-head">${t('insp.bodyPrimitiveTitle')}</div>
                 <div class="prop-list">${bodyRows(selected)}</div>
               </div>`
            : ''
        }
      </div>`;

  const scriptSection = isFolder
    ? ''
    : isReference
      ? `
      <div class="insp-section">
        <div class="insp-section-head">${t('insp.referenceFile')}</div>
        <div class="prop-list">
          ${row(t('insp.referenceName'), reference ? escapeHtml(reference.fileName) : '—')}
          ${row(
            t('insp.referenceFormat'),
            reference ? reference.format.toUpperCase() : '—',
            false,
          )}
          ${row(
            t('insp.referenceSize'),
            reference ? formatBytes(reference.size) : '—',
            false,
          )}
        </div>
        <div class="insp-tip compact">${
          reference ? t('insp.referenceHint') : t('insp.referenceInvalid')
        }</div>
      </div>`
      : `
      <div class="insp-section">
        <div class="insp-section-head">${isPm ? t('insp.pmScript') : t('insp.nodeScript')}</div>
        <pre class="insp-script">${escapeHtml(node.script)}</pre>
        <div class="insp-tip compact">${isPm ? t('insp.pmScriptHint') : t('insp.nodeScriptHint')}</div>
      </div>`;

  return `
    <div class="pick-head">
      <span class="pick-badge">
        <span class="icon">${
          node.type === 'pm'
            ? renderPmIcon(
                resolvePmIconName(pmCreatorTypeFromScript(node.script)),
                'pm',
                resolvePmIconService(pmCreatorTypeFromScript(node.script)),
              )
            : icon(
                isFolder
                  ? 'folder'
                  : isSketch
                    ? 'sketch'
                    : isReference
                      ? 'file'
                      : 'script',
              )
        }</span>
        ${typeLabel}
      </span>
      <span class="pick-en">${
        isFolder ? 'FOLDER' : isPm ? 'PM' : isReference ? 'REFERENCE' : 'SCRIPT'
      }</span>
    </div>
    <h2 class="pick-title">${escapeHtml(node.name)}<span> / ${titleLabel}</span></h2>
    <div class="prop-list">${rows.join('')}</div>
    ${primitiveSection}
    ${scriptSection}
  `;
}

export function renderInspector(element: HTMLElement, state: InspectorState): void {
  if (state.pick) {
    element.innerHTML = pickInspector(state.pick, state.body, state.preview, state.occ);
    return;
  }
  if (state.node) {
    element.innerHTML = nodeInspector(state.node);
    return;
  }
  element.innerHTML = emptyMarkup();
}