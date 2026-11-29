/**
 * PM node initialisation.
 *
 * The model picker returns the `/api/v1/pm/init` input. That endpoint produces
 * two things: `editor_init` (the per-creator settings the user can adjust) and
 * `fc` (the initial FeatureCollection, which is already a valid PM node
 * script). The settings dialog edits `editor_init` visually; on confirm the
 * edited fields are applied to `fc` and the result becomes the node script.
 */
import type { PmModelSelection } from './pm-definitions';
import { PmClientError } from './pm-client';
import { getDefaultPmService } from './pm-services';
import {
  parsePmFeatureCollection,
  type PmFeature,
  type PmFeatureCollection,
} from './feature-model';
import { postPmJson } from './pm-http';

export const PM_INIT_PATH = '/api/v1/pm/init';

export type PmEditorInit = Record<string, unknown>;

export interface PmInitResult {
  /** The creator-specific editor settings returned by `/api/v1/pm/init`. */
  editorInit: PmEditorInit;
  /** The initial PM node script returned by `/api/v1/pm/init`. */
  fc: PmFeatureCollection;
}

export interface PmSettingsResult {
  /** The edited editor_init object. */
  editorInit: PmEditorInit;
  /** The final FeatureCollection script, including the applied settings. */
  fc: PmFeatureCollection;
  /** Pretty-printed JSON stored on the PM node. */
  script: string;
  /** Node name derived from the model, used for the tree row. */
  name: string;
}

/** A PM node referenced by the operator / writer advanced settings dialog. */
export interface PmReferenceDocument {
  /** Display name of the referenced node, used in error messages. */
  name: string;
  /** The referenced node's stored JSON script. */
  script: string;
}

/** Raised when a referenced PM node's script cannot be used as a document. */
export class PmReferenceError extends Error {
  readonly referenceName: string;

  constructor(referenceName: string, message: string) {
    super(`Referenced PM node "${referenceName}": ${message}`);
    this.name = 'PmReferenceError';
    this.referenceName = referenceName;
  }
}

let initFetchCount = 0;

/** Number of `/pm/init` requests issued by this page (tests/diagnostics). */
export function getPmInitFetchCount(): number {
  return initFetchCount;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function isColor(value: unknown): value is number[] {
  return (
    Array.isArray(value) &&
    value.length === 4 &&
    value.every((channel) => typeof channel === 'number' && Number.isFinite(channel))
  );
}

/**
 * Fetch the editor settings and initial FeatureCollection for one creator.
 *
 * The response is validated here: both objects must exist, and `fc` must parse
 * as a PM FeatureCollection so the settings dialog never starts from a script
 * the node itself would reject. Failures use `PmClientError` so the existing
 * `pmErrorMessage()` localisation applies.
 */
export async function initPmCreator(
  selection: PmModelSelection,
): Promise<PmInitResult> {
  initFetchCount += 1;
  const serviceUrl = selection.serviceUrl ?? getDefaultPmService()?.url ?? null;
  const payload = await postPmJson(
    PM_INIT_PATH,
    {
      creator_key: selection.creator_key,
      creator_group: selection.creator_group,
      creator_home: selection.creator_home,
      creator_define: selection.creator_define,
    },
    serviceUrl,
  );
  if (!isRecord(payload)) {
    throw new PmClientError(
      'invalid-response',
      'The PM init response is not a JSON object',
    );
  }
  const editorInit = payload.editor_init;
  if (!isRecord(editorInit)) {
    throw new PmClientError(
      'invalid-response',
      'The PM init response has no "editor_init" object',
    );
  }
  const fc = payload.fc;
  if (!isRecord(fc)) {
    throw new PmClientError('invalid-response', 'The PM init response has no "fc" object');
  }
  try {
    parsePmFeatureCollection(JSON.stringify(fc));
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new PmClientError(
      'invalid-response',
      `The PM init "fc" is not a valid FeatureCollection: ${detail}`,
    );
  }
  return {
    editorInit: cloneJson(editorInit),
    fc: cloneJson(fc) as PmFeatureCollection,
  };
}

/**
 * Apply the edited `editor_init` fields to the initial FeatureCollection.
 *
 * The service's init contract has no published field-by-field mapping, so the
 * known common fields are written to their natural FeatureCollection slots
 * (`name`, `coordinates`, `parameters`, `context`, colours, feature/model
 * properties, `model_global_param` and the generated `assist_shapes_id_list`).
 * `editor_init` itself is a dialog-only template: once its values are applied
 * it is dropped, so the PM node script never carries the creator settings a
 * second time.
 */
export function applyEditorInitToFeatureCollection(
  editorInit: PmEditorInit,
  baseFc: PmFeatureCollection,
): PmFeatureCollection {
  const document = cloneJson(baseFc) as PmFeatureCollection & Record<string, unknown>;
  const root = Array.isArray(document.features) ? document.features[0] : undefined;
  if (!root || !isRecord(root) || !isRecord(root.geometry)) {
    throw new Error('The initial FeatureCollection has no root feature geometry');
  }
  const geometry = root.geometry as Record<string, unknown>;

  const name = readString(editorInit.name);
  if (name) document.name = name;

  if (Array.isArray(editorInit.coordinates)) {
    geometry.coordinates = cloneJson(editorInit.coordinates);
  }
  if (isRecord(editorInit.parameters)) {
    geometry.parameters = cloneJson(editorInit.parameters);
  }
  if (isRecord(editorInit.context)) {
    geometry.context = cloneJson(editorInit.context);
  }
  if (isColor(editorInit.color)) {
    geometry.color = cloneJson(editorInit.color);
    document.color = cloneJson(editorInit.color);
  }
  if (isRecord(editorInit.feature_properties)) {
    root.properties = cloneJson(editorInit.feature_properties);
  }
  if (isRecord(editorInit.model_properties)) {
    document.properties = cloneJson(editorInit.model_properties);
  }
  if (isRecord(editorInit.model_global_param)) {
    document.model_global_param = cloneJson(editorInit.model_global_param);
  }
  // Operator / writer creators build `assist_shapes_id_list` from the shapes
  // collected in the advanced dialog; the list lives on the root geometry.
  if (Array.isArray(editorInit.assist_shapes_id_list)) {
    geometry.assist_shapes_id_list = cloneJson(editorInit.assist_shapes_id_list);
  }

  // `editor_init` is intentionally not copied onto the document: it only seeds
  // the settings dialog, and its values are already applied above.

  return document as PmFeatureCollection;
}

/**
 * Merge referenced PM documents into an operator / writer document.
 *
 * For every reference, in list order:
 * - its top-level `features` are appended as children of the root feature, so
 *   the operator owns the referenced models as inputs;
 * - its `model_global_param` is merged onto the document's dictionary with
 *   update semantics, so later references win on duplicate keys.
 *
 * Every referenced script is validated with the normal FeatureCollection parser
 * first; an unusable reference raises `PmReferenceError` so the dialog can name
 * the offending node instead of failing with a generic parse error.
 */
export function applyPmReferenceFeatures(
  document: PmFeatureCollection,
  references: readonly PmReferenceDocument[],
): PmFeatureCollection {
  if (references.length === 0) return document;
  const root = Array.isArray(document.features) ? document.features[0] : undefined;
  if (!root || !isRecord(root)) {
    throw new Error('The FeatureCollection has no root feature');
  }
  if (!Array.isArray(root.features)) root.features = [];

  for (const reference of references) {
    let referenceDocument: PmFeatureCollection;
    try {
      referenceDocument = parsePmFeatureCollection(reference.script);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new PmReferenceError(reference.name, detail);
    }
    for (const feature of referenceDocument.features ?? []) {
      (root.features as PmFeature[]).push(cloneJson(feature));
    }
    if (isRecord(referenceDocument.model_global_param)) {
      const current = isRecord(document.model_global_param)
        ? document.model_global_param
        : {};
      document.model_global_param = {
        ...current,
        ...cloneJson(referenceDocument.model_global_param),
      };
    }
  }
  return document;
}

/**
 * Build the final PM node script from an edited `editor_init` object.
 * References are only supplied by the operator / writer advanced dialog; they
 * are merged after the edited settings so the references' `model_global_param`
 * can override the base dictionary. The node name prefers the model name, then
 * the FeatureCollection name, then the creator key so a node can always be
 * created.
 */
export function buildPmSettingsResult(
  editorInit: PmEditorInit,
  baseFc: PmFeatureCollection,
  fallbackName: string,
  references: readonly PmReferenceDocument[] = [],
): PmSettingsResult {
  const fc = applyPmReferenceFeatures(
    applyEditorInitToFeatureCollection(editorInit, baseFc),
    references,
  );
  const name =
    readString(editorInit.name) ||
    readString(fc.name) ||
    readString(fallbackName) ||
    'PM';
  return {
    editorInit: cloneJson(editorInit),
    fc,
    script: JSON.stringify(fc, null, 2),
    name,
  };
}