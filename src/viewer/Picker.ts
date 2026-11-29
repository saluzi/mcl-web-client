import * as THREE from 'three';
import type { EdgeInfo, MeshEdge } from '../cad/types';
import { pickKey, type BodyView, type PickMode, type PickResult } from './pick-types';

const EDGE_TOLERANCE_PX = 9;
const WIRE_TOLERANCE_PX = 10;
const VERTEX_TOLERANCE_PX = 11;

interface ProjectedPoint {
  x: number;
  y: number;
  z: number;
}

interface EdgeCandidate {
  body: BodyView;
  edgeIndex: number;
  info: EdgeInfo;
  screenDistance: number;
  point: THREE.Vector3;
  depth: number;
}

interface WireCandidate {
  body: BodyView;
  wireIndex: number;
  screenDistance: number;
  point: THREE.Vector3;
  depth: number;
}

interface VertexCandidate {
  body: BodyView;
  vertexIndex: number;
  screenDistance: number;
  point: THREE.Vector3;
  depth: number;
}

interface FaceRange {
  start: number;
  count: number;
  index: number;
}

type ProjectToScreen = (x: number, y: number, z: number) => ProjectedPoint | null;

export interface PickRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const pointInRect = (x: number, y: number, rect: PickRect): boolean =>
  x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;

function segmentIntersectsRect(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  rect: PickRect,
): boolean {
  if (pointInRect(x0, y0, rect) || pointInRect(x1, y1, rect)) return true;
  const crosses = (
    ax: number,
    ay: number,
    bx: number,
    by: number,
    cx: number,
    cy: number,
    dx: number,
    dy: number,
  ): boolean => {
    const cross = (ox: number, oy: number, px: number, py: number, qx: number, qy: number) =>
      (px - ox) * (qy - oy) - (py - oy) * (qx - ox);
    const d1 = cross(ax, ay, bx, by, cx, cy);
    const d2 = cross(ax, ay, bx, by, dx, dy);
    const d3 = cross(cx, cy, dx, dy, ax, ay);
    const d4 = cross(cx, cy, dx, dy, bx, by);
    return d1 * d2 <= 0 && d3 * d4 <= 0;
  };
  return (
    crosses(x0, y0, x1, y1, rect.left, rect.top, rect.right, rect.top) ||
    crosses(x0, y0, x1, y1, rect.right, rect.top, rect.right, rect.bottom) ||
    crosses(x0, y0, x1, y1, rect.right, rect.bottom, rect.left, rect.bottom) ||
    crosses(x0, y0, x1, y1, rect.left, rect.bottom, rect.left, rect.top)
  );
}

function project(ndcPoint: THREE.Vector3, camera: THREE.Camera): ProjectedPoint | null {
  const projected = ndcPoint.clone().project(camera);
  if (projected.z < -1.05 || projected.z > 1.05) return null;
  return {
    x: (projected.x * 0.5 + 0.5) * 1,
    y: (-projected.y * 0.5 + 0.5) * 1,
    z: projected.z,
  };
}

function closestOnSegment2D(
  px: number,
  py: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): { t: number; distance: number } {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const lengthSquared = dx * dx + dy * dy;
  if (lengthSquared < 1e-12) {
    return { t: 0, distance: Math.hypot(px - x0, py - y0) };
  }
  let t = ((px - x0) * dx + (py - y0) * dy) / lengthSquared;
  t = Math.max(0, Math.min(1, t));
  const cx = x0 + dx * t;
  const cy = y0 + dy * t;
  return { t, distance: Math.hypot(px - cx, py - cy) };
}

function findFaceIndex(ranges: FaceRange[], triangleIndex: number): number {
  let low = 0;
  let high = ranges.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const range = ranges[mid];
    if (triangleIndex < range.start) high = mid - 1;
    else if (triangleIndex >= range.start + range.count) low = mid + 1;
    else return range.index;
  }
  return -1;
}

export class Picker {
  constructor(
    private readonly camera: THREE.OrthographicCamera,
    private readonly canvas: HTMLCanvasElement,
  ) {}

  pick(
    bodies: BodyView[],
    mode: PickMode,
    clientX: number,
    clientY: number,
  ): PickResult | null {
    const rect = this.canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    if (x < 0 || y < 0 || x > rect.width || y > rect.height) return null;

    const ndc = new THREE.Vector2((x / rect.width) * 2 - 1, -(y / rect.height) * 2 + 1);
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(ndc, this.camera);
    const meshes = bodies.map((body) => body.mesh);

    if (mode === 'face' || mode === 'shell' || mode === 'body') {
      return this.pickSurface(bodies, meshes, raycaster, mode);
    }

    const point = new THREE.Vector3();
    const projectToScreen: ProjectToScreen = (x3, y3, z3) => {
      point.set(x3, y3, z3);
      const p = project(point, this.camera);
      if (!p) return null;
      return { x: p.x * rect.width, y: p.y * rect.height, z: p.z };
    };

    if (mode === 'mixed') {
      // Most specific topology wins: a vertex handle, then a nearby edge,
      // otherwise the face under the cursor.
      return (
        this.pickVertex(bodies, meshes, raycaster, projectToScreen, x, y) ??
        this.pickEdge(bodies, meshes, raycaster, projectToScreen, x, y) ??
        this.pickSurface(bodies, meshes, raycaster, 'face')
      );
    }

    if (mode === 'wire') {
      return this.pickWire(bodies, meshes, raycaster, projectToScreen, x, y);
    }
    if (mode === 'edge') {
      return this.pickEdge(bodies, meshes, raycaster, projectToScreen, x, y);
    }
    return this.pickVertex(bodies, meshes, raycaster, projectToScreen, x, y);
  }

  /**
   * Rectangle selection. All topology whose projected geometry intersects the
   * rectangle is returned; mixed mode uses faces so a box gesture does not
   * flood the pick tree with every vertex and edge.
   */
  pickRect(bodies: BodyView[], mode: PickMode, rect: PickRect): PickResult[] {
    const normalized: PickRect = {
      left: Math.min(rect.left, rect.right),
      right: Math.max(rect.left, rect.right),
      top: Math.min(rect.top, rect.bottom),
      bottom: Math.max(rect.top, rect.bottom),
    };
    const effectiveMode = mode === 'mixed' ? 'face' : mode;
    const results: PickResult[] = [];
    const seen = new Set<string>();
    const push = (pick: PickResult): void => {
      const key = pickKey(pick);
      if (seen.has(key)) return;
      seen.add(key);
      results.push(pick);
    };

    const point = new THREE.Vector3();
    const projectToScreen: ProjectToScreen = (x3, y3, z3) => {
      point.set(x3, y3, z3);
      const p = project(point, this.camera);
      if (!p) return null;
      return { x: p.x * this.canvas.clientWidth, y: p.y * this.canvas.clientHeight, z: p.z };
    };

    if (effectiveMode === 'vertex') {
      for (const body of bodies) {
        body.data.vertices.forEach((vertex, vertexIndex) => {
          const projected = projectToScreen(vertex.point[0], vertex.point[1], vertex.point[2]);
          if (!projected || !pointInRect(projected.x, projected.y, normalized)) return;
          push({ mode: 'vertex', bodyId: body.id, vertexIndex, info: vertex });
        });
      }
      return results;
    }

    if (effectiveMode === 'edge' || effectiveMode === 'wire') {
      const edgeHits = new Set<string>();
      for (const body of bodies) {
        body.data.edges.forEach((edge, edgeIndex) => {
          const points = edge.points;
          let hit = false;
          let previous: ProjectedPoint | null = null;
          for (let i = 0; i < points.length / 3; i += 1) {
            const current = projectToScreen(
              points[i * 3],
              points[i * 3 + 1],
              points[i * 3 + 2],
            );
            if (previous && current && segmentIntersectsRect(
              previous.x,
              previous.y,
              current.x,
              current.y,
              normalized,
            )) {
              hit = true;
              break;
            }
            previous = current;
          }
          if (!hit) return;
          edgeHits.add(`${body.id}:${edgeIndex}`);
          if (effectiveMode === 'edge') {
            push({ mode: 'edge', bodyId: body.id, edgeIndex, info: edge.info });
          }
        });
      }

      if (effectiveMode === 'wire') {
        for (const body of bodies) {
          body.data.wires.forEach((wire, wireIndex) => {
            if (wire.edgeIndices.some((index) => edgeHits.has(`${body.id}:${index}`))) {
              push({ mode: 'wire', bodyId: body.id, wireIndex, info: wire.info });
            }
          });
        }
      }
      return results;
    }

    const cameraDirection = new THREE.Vector3();
    this.camera.getWorldDirection(cameraDirection);

    for (const body of bodies) {
      const hitFaces = new Set<number>();
      body.data.faces.forEach((face, faceIndex) => {
        if (face.info.normal) {
          const normal = face.info.normal;
          if (
            normal[0] * cameraDirection.x +
              normal[1] * cameraDirection.y +
              normal[2] * cameraDirection.z >
            0.02
          ) {
            return;
          }
        }
        for (let i = 0; i < face.indices.length; i += 3) {
          const a = face.indices[i];
          const b = face.indices[i + 1];
          const c = face.indices[i + 2];
          const cx =
            (face.positions[a * 3] + face.positions[b * 3] + face.positions[c * 3]) / 3;
          const cy =
            (face.positions[a * 3 + 1] + face.positions[b * 3 + 1] + face.positions[c * 3 + 1]) /
            3;
          const cz =
            (face.positions[a * 3 + 2] + face.positions[b * 3 + 2] + face.positions[c * 3 + 2]) /
            3;
          const projected = projectToScreen(cx, cy, cz);
          if (projected && pointInRect(projected.x, projected.y, normalized)) {
            hitFaces.add(faceIndex);
            break;
          }
        }
      });

      if (effectiveMode === 'face') {
        for (const faceIndex of hitFaces) {
          push({
            mode: 'face',
            bodyId: body.id,
            faceIndex,
            info: body.data.faces[faceIndex].info,
          });
        }
      } else if (effectiveMode === 'shell') {
        body.data.shells.forEach((shell, shellIndex) => {
          if (shell.faceIndices.some((index) => hitFaces.has(index))) {
            push({
              mode: 'shell',
              bodyId: body.id,
              shellIndex,
              info: shell.info,
            });
          }
        });
      } else if (hitFaces.size > 0) {
        push({ mode: 'body', bodyId: body.id });
      }
    }

    return results;
  }

  private pickSurface(
    bodies: BodyView[],
    meshes: THREE.Object3D[],
    raycaster: THREE.Raycaster,
    mode: 'face' | 'shell' | 'body',
  ): PickResult | null {
    const hits = raycaster.intersectObjects(meshes, false);
    if (hits.length === 0) return null;
    const hit = hits[0];
    const bodyId = hit.object.userData.bodyId as string | undefined;
    if (!bodyId) return null;
    if (mode === 'body') return { mode: 'body', bodyId };

    const body = bodies.find((candidate) => candidate.id === bodyId);
    if (!body) return null;
    const ranges = (hit.object.userData.faceRanges as FaceRange[] | undefined) ?? [];
    const faceIndex = findFaceIndex(ranges, hit.faceIndex ?? 0);
    if (faceIndex < 0 || !body.data.faces[faceIndex]) return null;

    if (mode === 'shell') {
      const shellIndex = body.data.shells.findIndex((shell) =>
        shell.faceIndices.includes(faceIndex),
      );
      if (shellIndex < 0) return null;
      return {
        mode: 'shell',
        bodyId,
        shellIndex,
        info: body.data.shells[shellIndex].info,
      };
    }

    return { mode: 'face', bodyId, faceIndex, info: body.data.faces[faceIndex].info };
  }

  private nearestOnEdge(
    edge: MeshEdge,
    x: number,
    y: number,
    projectToScreen: ProjectToScreen,
    tolerance: number,
  ): { distance: number; point: THREE.Vector3 } | null {
    const points = edge.points;
    let previous: ProjectedPoint | null = null;
    let best: { distance: number; point: THREE.Vector3 } | null = null;

    for (let i = 0; i < points.length / 3; i += 1) {
      const current = projectToScreen(points[i * 3], points[i * 3 + 1], points[i * 3 + 2]);
      if (previous && current) {
        const { t, distance } = closestOnSegment2D(
          x,
          y,
          previous.x,
          previous.y,
          current.x,
          current.y,
        );
        if (distance <= tolerance && (!best || distance < best.distance)) {
          const px = points[(i - 1) * 3] + (points[i * 3] - points[(i - 1) * 3]) * t;
          const py = points[(i - 1) * 3 + 1] + (points[i * 3 + 1] - points[(i - 1) * 3 + 1]) * t;
          const pz = points[(i - 1) * 3 + 2] + (points[i * 3 + 2] - points[(i - 1) * 3 + 2]) * t;
          best = { distance, point: new THREE.Vector3(px, py, pz) };
        }
      }
      previous = current;
    }
    return best;
  }

  private pickEdge(
    bodies: BodyView[],
    meshes: THREE.Object3D[],
    raycaster: THREE.Raycaster,
    projectToScreen: ProjectToScreen,
    x: number,
    y: number,
  ): PickResult | null {
    const bestByEdge = new Map<string, EdgeCandidate>();

    for (const body of bodies) {
      body.data.edges.forEach((edge, edgeIndex) => {
        const nearest = this.nearestOnEdge(
          edge,
          x,
          y,
          projectToScreen,
          EDGE_TOLERANCE_PX,
        );
        if (!nearest) return;
        const depth = raycaster.ray.direction.dot(
          nearest.point.clone().sub(raycaster.ray.origin),
        );
        bestByEdge.set(`${body.id}:${edgeIndex}`, {
          body,
          edgeIndex,
          info: edge.info,
          screenDistance: nearest.distance,
          point: nearest.point,
          depth,
        });
      });
    }

    const candidates = [...bestByEdge.values()].sort(
      (a, b) => a.screenDistance - b.screenDistance,
    );
    const tolerance = 0.6;
    for (const candidate of candidates.slice(0, 24)) {
      if (!this.isOccluded(raycaster, meshes, candidate.depth, tolerance)) {
        return {
          mode: 'edge',
          bodyId: candidate.body.id,
          edgeIndex: candidate.edgeIndex,
          info: candidate.info,
        };
      }
    }
    return null;
  }

  private pickWire(
    bodies: BodyView[],
    meshes: THREE.Object3D[],
    raycaster: THREE.Raycaster,
    projectToScreen: ProjectToScreen,
    x: number,
    y: number,
  ): PickResult | null {
    const bestByWire = new Map<string, WireCandidate>();

    for (const body of bodies) {
      body.data.wires.forEach((wire, wireIndex) => {
        let best: { distance: number; point: THREE.Vector3 } | null = null;
        for (const edgeIndex of wire.edgeIndices) {
          const edge = body.data.edges[edgeIndex];
          if (!edge) continue;
          const nearest = this.nearestOnEdge(
            edge,
            x,
            y,
            projectToScreen,
            WIRE_TOLERANCE_PX,
          );
          if (nearest && (!best || nearest.distance < best.distance)) best = nearest;
        }
        if (!best) return;
        const depth = raycaster.ray.direction.dot(best.point.clone().sub(raycaster.ray.origin));
        bestByWire.set(`${body.id}:${wireIndex}`, {
          body,
          wireIndex,
          screenDistance: best.distance,
          point: best.point,
          depth,
        });
      });
    }

    const candidates = [...bestByWire.values()].sort(
      (a, b) => a.screenDistance - b.screenDistance,
    );
    const tolerance = 0.6;
    for (const candidate of candidates.slice(0, 24)) {
      if (!this.isOccluded(raycaster, meshes, candidate.depth, tolerance)) {
        const wire = candidate.body.data.wires[candidate.wireIndex];
        return {
          mode: 'wire',
          bodyId: candidate.body.id,
          wireIndex: candidate.wireIndex,
          info: wire.info,
        };
      }
    }
    return null;
  }

  private pickVertex(
    bodies: BodyView[],
    meshes: THREE.Object3D[],
    raycaster: THREE.Raycaster,
    projectToScreen: ProjectToScreen,
    x: number,
    y: number,
  ): PickResult | null {
    const candidates: VertexCandidate[] = [];

    for (const body of bodies) {
      body.data.vertices.forEach((vertex, vertexIndex) => {
        const projected = projectToScreen(vertex.point[0], vertex.point[1], vertex.point[2]);
        if (!projected) return;
        const distance = Math.hypot(x - projected.x, y - projected.y);
        if (distance > VERTEX_TOLERANCE_PX) return;
        const point = new THREE.Vector3(vertex.point[0], vertex.point[1], vertex.point[2]);
        const depth = raycaster.ray.direction.dot(point.clone().sub(raycaster.ray.origin));
        candidates.push({ body, vertexIndex, screenDistance: distance, point, depth });
      });
    }

    candidates.sort(
      (a, b) => a.screenDistance - b.screenDistance || a.depth - b.depth,
    );
    const tolerance = 0.6;
    for (const candidate of candidates.slice(0, 24)) {
      if (!this.isOccluded(raycaster, meshes, candidate.depth, tolerance)) {
        const info = candidate.body.data.vertices[candidate.vertexIndex];
        return {
          mode: 'vertex',
          bodyId: candidate.body.id,
          vertexIndex: candidate.vertexIndex,
          info,
        };
      }
    }
    return null;
  }

  private isOccluded(
    raycaster: THREE.Raycaster,
    meshes: THREE.Object3D[],
    depth: number,
    tolerance: number,
  ): boolean {
    // Wireframe display hides the shaded surfaces, so they must not occlude
    // the back edges and vertices that are now visible through the body.
    const surfaces = meshes.filter((mesh) => mesh.visible);
    if (surfaces.length === 0) return false;
    const hits = raycaster.intersectObjects(surfaces, false);
    if (hits.length === 0) return false;
    // Edge and vertex picks allow a pixel tolerance, so compare depths rather
    // than requiring an exact ray hit; silhouette edges remain visible.
    return hits[0].distance < depth - tolerance;
  }
}