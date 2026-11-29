/**
 * `assist_shapes_id_list` generation for operator / writer PM nodes.
 *
 * The list records the topology kind and ordinal of the shapes selected in the
 * advanced settings dialog. It mirrors the reference implementation:
 *
 * 1. `assist_shapes_has_parent_shape`: the first list item is the parent; every
 *    later item must be one of its sub-shapes and is recorded with its kind and
 *    0-based position among the parent's shapes of that kind.
 * 2. otherwise `assist_shapes_have_no_parent`: every item is independent and
 *    gets `shape_type: null, index: null`.
 * 3. otherwise the items are matched against the result-shape list of the
 *    scene-tree object at `assist_shapes_parent_scene_tree_item_index`; the
 *    index is the 0-based position in that list (as in the reference code).
 *
 * The module is the only new code that reaches into OCCT for this feature; the
 * live `oc` module is supplied by the caller.
 */
import type { OccShapeKind } from './types';

export interface AssistShapeSource {
  /** Live `TopoDS_*` object, or null when the kernel could not resolve it. */
  shape: any;
  kind: OccShapeKind;
  /** Name written to the entry; the reference implementation uses the row name. */
  name: string | null;
}

export interface AssistShapesIdEntry {
  shape_type: string | null;
  index: number | null;
  name: string | null;
}

export interface AssistShapesOptions {
  hasParentShape: boolean;
  haveNoParent: boolean;
  /** Result shapes of the selected scene-tree object (third branch only). */
  sceneTreeShapes: readonly any[];
}

/** `TopAbs_ShapeEnum` member name for each kind the UI can collect. */
const SHAPE_ENUM: Record<OccShapeKind, string> = {
  vertex: 'TopAbs_VERTEX',
  edge: 'TopAbs_EDGE',
  wire: 'TopAbs_WIRE',
  face: 'TopAbs_FACE',
  shell: 'TopAbs_SHELL',
  solid: 'TopAbs_SOLID',
};

const SHAPE_TYPE: Record<OccShapeKind, string> = {
  vertex: 'TopAbs_VERTEX',
  edge: 'TopAbs_EDGE',
  wire: 'TopAbs_WIRE',
  face: 'TopAbs_FACE',
  shell: 'TopAbs_SHELL',
  solid: 'TopAbs_SOLID',
};

/** Explore every sub-shape of `kind` below `shape`, in OCCT order. */
function explore(oc: any, shape: any, kind: OccShapeKind): any[] {
  const result: any[] = [];
  try {
    const explorer = new oc.TopExp_Explorer();
    explorer.Init(
      shape,
      oc.TopAbs_ShapeEnum[SHAPE_ENUM[kind]],
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE,
    );
    while (explorer.More()) {
      result.push(explorer.Current());
      explorer.Next();
    }
    explorer.delete();
  } catch {
    // Unsupported topology/kind: the item simply cannot match.
  }
  return result;
}

/** OCCT shape equality with a graceful fallback for partial bindings. */
function sameShape(left: any, right: any): boolean {
  if (!left || !right) return false;
  if (left === right) return true;
  try {
    if (typeof left.IsEqual === 'function' && left.IsEqual(right)) return true;
  } catch {
    // Try the looser check below.
  }
  try {
    if (typeof left.IsSame === 'function' && left.IsSame(right)) return true;
  } catch {
    // No usable comparison.
  }
  return false;
}

export function buildAssistShapesIdList(
  oc: any,
  items: readonly AssistShapeSource[],
  options: AssistShapesOptions,
): AssistShapesIdEntry[] {
  if (options.hasParentShape) {
    const parent = items[0]?.shape;
    if (!parent || items.length < 2) return [];
    const explored = new Map<OccShapeKind, any[]>();
    const result: AssistShapesIdEntry[] = [];
    for (const item of items.slice(1)) {
      if (!item.shape) continue;
      let candidates = explored.get(item.kind);
      if (!candidates) {
        candidates = explore(oc, parent, item.kind);
        explored.set(item.kind, candidates);
      }
      const position = candidates.findIndex((candidate) =>
        sameShape(candidate, item.shape),
      );
      if (position < 0) continue;
      // Indices are 0-based, matching the scene-tree branch below.
      result.push({
        shape_type: SHAPE_TYPE[item.kind],
        index: position,
        name: item.name,
      });
    }
    return result;
  }

  if (options.haveNoParent) {
    return items.map((item) => ({
      shape_type: null,
      index: null,
      name: item.name,
    }));
  }

  const sceneShapes = options.sceneTreeShapes;
  const result: AssistShapesIdEntry[] = [];
  for (const item of items) {
    if (!item.shape) continue;
    const position = sceneShapes.findIndex((candidate) =>
      sameShape(candidate, item.shape),
    );
    if (position < 0) continue;
    result.push({ shape_type: null, index: position, name: item.name });
  }
  return result;
}