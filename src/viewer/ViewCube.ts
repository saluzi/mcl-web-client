import * as THREE from 'three';
import type { Vec3 } from '../cad/types';
import { t } from '../ui/i18n';
import type { ResolvedTheme } from './palette';
import type { ViewName } from './Viewer';

// This libcascade build contains the modeling kernel only (no AIS/V3d
// visualization classes), so the native `AIS_ViewCube` cannot be instantiated.
// The control below reproduces its face/edge/corner interaction with three.js
// and drives the same main camera as the top toolbar.

interface CubePalette {
  faceTop: string;
  faceBottom: string;
  text: string;
  border: string;
  edge: number;
  accent: number;
}

interface FaceDefinition {
  view: ViewName;
  label: string;
  normal: THREE.Vector3;
  up: THREE.Vector3;
}

type SignTriple = [number, number, number];

interface CubeFeature {
  key: string;
  view: ViewName | null;
  direction: Vec3 | null;
  /** Signs of the hit point: one for a face, two for an edge, three for a corner. */
  signs: SignTriple;
  /** Faces to light up: one for a face, two for an edge, three for a corner. */
  faces: number[];
  point: THREE.Vector3;
}

const CUBE_SIZE = 1.5;
const CUBE_HALF = CUBE_SIZE / 2;
// Central part of a face selects the orthographic view; the outer band becomes
// an edge zone, and where two bands meet the corner selects an isometric view.
const FEATURE_BAND = CUBE_HALF * 0.68;
// A pointer this close to a drawn cube corner / edge wins over the face zone,
// so the small visible handles are directly clickable.
const CORNER_HIT_PX = 12;
const EDGE_HIT_PX = 6;
const CORNER_NUDGE = 1.012;

// The cube uses one quad per face so the caption can be oriented exactly like
// the matching standard view. The normal order is +X, -X, +Y, -Y, +Z, -Z.
const FACES: FaceDefinition[] = [
  {
    view: 'right',
    label: 'RIGHT',
    normal: new THREE.Vector3(1, 0, 0),
    up: new THREE.Vector3(0, 0, 1),
  },
  {
    view: 'left',
    label: 'LEFT',
    normal: new THREE.Vector3(-1, 0, 0),
    up: new THREE.Vector3(0, 0, 1),
  },
  {
    view: 'back',
    label: 'BACK',
    normal: new THREE.Vector3(0, 1, 0),
    up: new THREE.Vector3(0, 0, 1),
  },
  {
    view: 'front',
    label: 'FRONT',
    normal: new THREE.Vector3(0, -1, 0),
    up: new THREE.Vector3(0, 0, 1),
  },
  {
    view: 'top',
    label: 'TOP',
    normal: new THREE.Vector3(0, 0, 1),
    up: new THREE.Vector3(0, 1, 0),
  },
  {
    view: 'bottom',
    label: 'BOTTOM',
    normal: new THREE.Vector3(0, 0, -1),
    up: new THREE.Vector3(0, -1, 0),
  },
];

const CUBE_PALETTES: Record<ResolvedTheme, CubePalette> = {
  light: {
    faceTop: '#f8fbff',
    faceBottom: '#e4ebf6',
    text: '#41526a',
    border: 'rgba(45, 65, 92, 0.2)',
    edge: 0x9cabc0,
    accent: 0x4a63f5,
  },
  dark: {
    faceTop: '#263449',
    faceBottom: '#172131',
    text: '#c9d7ea',
    border: 'rgba(214, 229, 255, 0.18)',
    edge: 0x4b5f7c,
    accent: 0x6d8cff,
  },
};

function faceTexture(label: string, palette: CubePalette): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext('2d')!;

  const gradient = context.createLinearGradient(0, 0, 0, size);
  gradient.addColorStop(0, palette.faceTop);
  gradient.addColorStop(1, palette.faceBottom);
  context.fillStyle = gradient;
  context.fillRect(0, 0, size, size);

  context.strokeStyle = palette.border;
  context.lineWidth = 6;
  context.strokeRect(10, 10, size - 20, size - 20);

  context.fillStyle = palette.text;
  context.font = '600 58px "Segoe UI", "Microsoft YaHei", sans-serif';
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.fillText(label, size / 2, size / 2 + 2);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

function axisSign(value: number): number {
  return Math.abs(value) >= FEATURE_BAND ? Math.sign(value) : 0;
}

function closestOnSegment2D(
  px: number,
  py: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): number {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const lengthSquared = dx * dx + dy * dy;
  if (lengthSquared < 1e-9) return Math.hypot(px - x0, py - y0);
  let t = ((px - x0) * dx + (py - y0) * dy) / lengthSquared;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x0 + dx * t), py - (y0 + dy * t));
}

export class ViewCube {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.OrthographicCamera(-1.42, 1.42, 1.42, -1.42, 0.1, 20);
  private readonly raycaster = new THREE.Raycaster();
  private readonly pointer = new THREE.Vector2();
  private readonly faceMeshes: THREE.Mesh[] = [];
  private readonly materials: THREE.MeshStandardMaterial[] = [];
  private readonly edgeMaterial: THREE.LineBasicMaterial;
  private readonly edgeGeometry: THREE.EdgesGeometry;
  private readonly hoverMarker: THREE.Mesh;
  private readonly cornerGeometry: THREE.SphereGeometry;
  private readonly cornerMaterial: THREE.MeshBasicMaterial;
  private readonly cornerDots: THREE.Mesh[] = [];
  private readonly edgeHighlight: THREE.Mesh;
  private readonly edgeHighlightGeometry: THREE.CylinderGeometry;
  private readonly edgeHighlightMaterial: THREE.MeshBasicMaterial;
  private theme: ResolvedTheme = 'light';
  private hoveredKey = '';

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly onView: (view: ViewName | null, direction: Vec3 | null) => void,
  ) {
    const palette = CUBE_PALETTES[this.theme];

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: true,
      powerPreference: 'low-power',
      // Full-page snapshots copy this canvas through html2canvas.
      preserveDrawingBuffer: true,
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;

    const plane = new THREE.PlaneGeometry(CUBE_SIZE, CUBE_SIZE);
    FACES.forEach((definition, index) => {
      const material = new THREE.MeshStandardMaterial({
        map: faceTexture(definition.label, palette),
        roughness: 0.7,
        metalness: 0.04,
        emissive: 0x000000,
        emissiveIntensity: 0.75,
      });
      const mesh = new THREE.Mesh(plane, material);
      const xAxis = new THREE.Vector3().crossVectors(definition.up, definition.normal).normalize();
      const yAxis = new THREE.Vector3().crossVectors(definition.normal, xAxis).normalize();
      mesh.quaternion.setFromRotationMatrix(
        new THREE.Matrix4().makeBasis(xAxis, yAxis, definition.normal),
      );
      mesh.position.copy(definition.normal).multiplyScalar(CUBE_HALF);
      mesh.userData.view = definition.view;
      mesh.userData.index = index;
      this.scene.add(mesh);
      this.faceMeshes.push(mesh);
      this.materials.push(material);
    });

    const box = new THREE.BoxGeometry(CUBE_SIZE, CUBE_SIZE, CUBE_SIZE);
    this.edgeGeometry = new THREE.EdgesGeometry(box);
    box.dispose();
    this.edgeMaterial = new THREE.LineBasicMaterial({
      color: palette.edge,
      transparent: true,
      opacity: 0.9,
    });
    const edges = new THREE.LineSegments(this.edgeGeometry, this.edgeMaterial);
    edges.scale.setScalar(1.004);
    this.scene.add(edges);

    // Small corner handles make the axonometric targets discoverable.
    this.cornerGeometry = new THREE.SphereGeometry(0.036, 12, 12);
    this.cornerMaterial = new THREE.MeshBasicMaterial({
      color: palette.edge,
      transparent: true,
      opacity: 0.92,
      depthTest: true,
      depthWrite: false,
      toneMapped: false,
    });
    for (const sx of [-1, 1]) {
      for (const sy of [-1, 1]) {
        for (const sz of [-1, 1]) {
          const dot = new THREE.Mesh(this.cornerGeometry, this.cornerMaterial);
          dot.position.set(
            sx * CUBE_HALF * CORNER_NUDGE,
            sy * CUBE_HALF * CORNER_NUDGE,
            sz * CUBE_HALF * CORNER_NUDGE,
          );
          dot.renderOrder = 12;
          this.scene.add(dot);
          this.cornerDots.push(dot);
        }
      }
    }

    this.edgeHighlightGeometry = new THREE.CylinderGeometry(0.021, 0.021, 1, 10);
    this.edgeHighlightMaterial = new THREE.MeshBasicMaterial({
      color: palette.accent,
      transparent: true,
      opacity: 0.95,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    this.edgeHighlight = new THREE.Mesh(
      this.edgeHighlightGeometry,
      this.edgeHighlightMaterial,
    );
    this.edgeHighlight.visible = false;
    this.edgeHighlight.renderOrder = 16;
    this.scene.add(this.edgeHighlight);

    const markerGeometry = new THREE.SphereGeometry(0.055, 16, 16);
    this.hoverMarker = new THREE.Mesh(
      markerGeometry,
      new THREE.MeshBasicMaterial({
        color: palette.accent,
        depthTest: false,
        depthWrite: false,
        toneMapped: false,
      }),
    );
    this.hoverMarker.renderOrder = 20;
    this.hoverMarker.visible = false;
    this.scene.add(this.hoverMarker);

    this.scene.add(new THREE.AmbientLight(0xffffff, 1.15));
    const key = new THREE.DirectionalLight(0xffffff, 1.9);
    key.position.set(2.2, -3, 4);
    this.scene.add(key);
    const fill = new THREE.DirectionalLight(0xffffff, 0.55);
    fill.position.set(-3, 2, 2);
    this.scene.add(fill);

    this.canvas.title = t('viewCube.title');
    this.bindEvents();
    this.resize();
  }

  setTheme(theme: ResolvedTheme): void {
    if (theme === this.theme) return;
    this.theme = theme;
    const palette = CUBE_PALETTES[theme];
    this.clearHover();
    this.materials.forEach((material, index) => {
      material.map?.dispose();
      material.map = faceTexture(FACES[index].label, palette);
      material.needsUpdate = true;
    });
    this.edgeMaterial.color.setHex(palette.edge);
    this.cornerMaterial.color.setHex(palette.edge);
    this.edgeHighlightMaterial.color.setHex(palette.accent);
    (this.hoverMarker.material as THREE.MeshBasicMaterial).color.setHex(palette.accent);
  }

  refreshLanguage(): void {
    this.clearHover();
  }

  resize(): void {
    const width = this.canvas.clientWidth || 120;
    const height = this.canvas.clientHeight || 120;
    this.renderer.setSize(width, height, false);
    const aspect = width / height;
    this.camera.left = -1.42 * aspect;
    this.camera.right = 1.42 * aspect;
    this.camera.updateProjectionMatrix();
  }

  render(mainCamera: THREE.Camera): void {
    const forward = new THREE.Vector3();
    mainCamera.getWorldDirection(forward);
    this.camera.position.copy(forward).multiplyScalar(-6);
    this.camera.quaternion.copy(mainCamera.quaternion);
    this.camera.updateMatrixWorld();
    this.renderer.render(this.scene, this.camera);
  }

  dispose(): void {
    this.unbindEvents();
    for (const material of this.materials) {
      material.map?.dispose();
      material.dispose();
    }
    this.edgeMaterial.dispose();
    this.edgeGeometry.dispose();
    this.faceMeshes[0]?.geometry.dispose();
    this.cornerGeometry.dispose();
    this.cornerMaterial.dispose();
    this.edgeHighlightGeometry.dispose();
    this.edgeHighlightMaterial.dispose();
    this.hoverMarker.geometry.dispose();
    (this.hoverMarker.material as THREE.Material).dispose();
    this.renderer.dispose();
  }

  private bindEvents(): void {
    this.canvas.addEventListener('pointermove', this.onPointerMove);
    this.canvas.addEventListener('pointerleave', this.onPointerLeave);
    this.canvas.addEventListener('pointerup', this.onPointerUp);
  }

  private unbindEvents(): void {
    this.canvas.removeEventListener('pointermove', this.onPointerMove);
    this.canvas.removeEventListener('pointerleave', this.onPointerLeave);
    this.canvas.removeEventListener('pointerup', this.onPointerUp);
  }

  private featureFromSigns(
    sx: number,
    sy: number,
    sz: number,
    point: THREE.Vector3,
  ): CubeFeature | null {
    const signs: SignTriple = [sx, sy, sz];
    const count = signs.filter((value) => value !== 0).length;
    if (count === 0) return null;

    const faces = FACES.map((_definition, index) => index).filter((index) => {
      const normal = FACES[index].normal;
      return (
        (normal.x === 0 || normal.x === sx) &&
        (normal.y === 0 || normal.y === sy) &&
        (normal.z === 0 || normal.z === sz)
      );
    });
    const key = `${sx}:${sy}:${sz}`;

    if (count === 1) {
      const faceIndex = faces[0];
      return {
        key,
        view: FACES[faceIndex]?.view ?? null,
        direction: null,
        signs,
        faces,
        point,
      };
    }

    const direction = new THREE.Vector3(sx, sy, sz).normalize();
    return {
      key,
      view: null,
      direction: direction.toArray() as Vec3,
      signs,
      faces,
      point,
    };
  }

  /**
   * Exact screen-space handles: a click on a visible cube corner or on a drawn
   * cube edge maps to the 8 isometric and 12 45° views even when the cursor is
   * slightly outside the face plane. Falls back to the face raycast below.
   */
  private screenFeature(event: PointerEvent): CubeFeature | null {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    this.camera.updateMatrixWorld();

    const project = (point: THREE.Vector3): { x: number; y: number } => {
      const projected = point.clone().project(this.camera);
      return {
        x: (projected.x * 0.5 + 0.5) * rect.width,
        y: (-projected.y * 0.5 + 0.5) * rect.height,
      };
    };
    const cameraPosition = this.camera.position;

    let bestCorner: { point: THREE.Vector3; signs: SignTriple; distance: number } | null =
      null;
    for (const sx of [-1, 1]) {
      for (const sy of [-1, 1]) {
        for (const sz of [-1, 1]) {
          const point = new THREE.Vector3(
            sx * CUBE_HALF,
            sy * CUBE_HALF,
            sz * CUBE_HALF,
          );
          let visible = false;
          for (const axis of [0, 1, 2]) {
            const sign = [sx, sy, sz][axis];
            const normal = new THREE.Vector3();
            normal.setComponent(axis, sign);
            if (normal.dot(cameraPosition.clone().sub(point)) > 0) {
              visible = true;
              break;
            }
          }
          if (!visible) continue;
          const projected = project(point);
          const distance = Math.hypot(x - projected.x, y - projected.y);
          if (distance <= CORNER_HIT_PX && (!bestCorner || distance < bestCorner.distance)) {
            bestCorner = { point, signs: [sx, sy, sz], distance };
          }
        }
      }
    }
    if (bestCorner) {
      const [sx, sy, sz] = bestCorner.signs;
      return this.featureFromSigns(sx, sy, sz, bestCorner.point.clone());
    }

    let bestEdge: {
      midpoint: THREE.Vector3;
      signs: SignTriple;
      distance: number;
    } | null = null;
    for (let axis = 0; axis < 3; axis += 1) {
      const others = [0, 1, 2].filter((value) => value !== axis);
      for (const a of [-1, 1]) {
        for (const b of [-1, 1]) {
          const signs: SignTriple = [0, 0, 0];
          signs[others[0]] = a;
          signs[others[1]] = b;
          const start = new THREE.Vector3(
            signs[0] * CUBE_HALF,
            signs[1] * CUBE_HALF,
            signs[2] * CUBE_HALF,
          );
          start.setComponent(axis, -CUBE_HALF);
          const end = new THREE.Vector3(
            signs[0] * CUBE_HALF,
            signs[1] * CUBE_HALF,
            signs[2] * CUBE_HALF,
          );
          end.setComponent(axis, CUBE_HALF);
          const midpoint = start.clone().add(end).multiplyScalar(0.5);

          let visible = false;
          for (const other of others) {
            const normal = new THREE.Vector3();
            normal.setComponent(other, signs[other]);
            if (normal.dot(cameraPosition.clone().sub(midpoint)) > 0) {
              visible = true;
              break;
            }
          }
          if (!visible) continue;

          const pStart = project(start);
          const pEnd = project(end);
          const distance = closestOnSegment2D(
            x,
            y,
            pStart.x,
            pStart.y,
            pEnd.x,
            pEnd.y,
          );
          if (distance <= EDGE_HIT_PX && (!bestEdge || distance < bestEdge.distance)) {
            bestEdge = { midpoint, signs, distance };
          }
        }
      }
    }
    if (bestEdge) {
      const [sx, sy, sz] = bestEdge.signs;
      return this.featureFromSigns(sx, sy, sz, bestEdge.midpoint.clone());
    }
    return null;
  }

  /**
   * Classify the hit point on the cube into a face, edge or corner. A point in
   * the middle of a face maps to a standard view; a point near one edge maps
   * to a 45° view (two axis components); a point near a corner maps to an
   * isometric view (three axis components).
   */
  private featureAt(event: PointerEvent): CubeFeature | null {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    this.pointer.set(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.camera.updateMatrixWorld();
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const hit = this.raycaster.intersectObjects(this.faceMeshes, false)[0];
    if (!hit) return null;
    const point = hit.point.clone();
    return this.featureFromSigns(
      axisSign(point.x),
      axisSign(point.y),
      axisSign(point.z),
      point,
    );
  }

  private setHovered(feature: CubeFeature | null): void {
    const key = feature?.key ?? '';
    if (key === this.hoveredKey) return;
    this.hoveredKey = key;

    const palette = CUBE_PALETTES[this.theme];
    for (const material of this.materials) material.emissive.setHex(0x000000);
    for (const dot of this.cornerDots) dot.scale.setScalar(1);
    this.edgeHighlight.visible = false;

    if (!feature) {
      this.hoverMarker.visible = false;
      this.canvas.title = t('viewCube.title');
    } else {
      for (const index of feature.faces) {
        this.materials[index]?.emissive.setHex(palette.accent);
      }

      const count = feature.signs.filter((value) => value !== 0).length;
      if (count === 3) {
        const [sx, sy, sz] = feature.signs;
        for (const dot of this.cornerDots) {
          dot.updateWorldMatrix(false, false);
          if (
            dot.position.distanceToSquared(
              new THREE.Vector3(
                sx * CUBE_HALF * CORNER_NUDGE,
                sy * CUBE_HALF * CORNER_NUDGE,
                sz * CUBE_HALF * CORNER_NUDGE,
              ),
            ) < 1e-6
          ) {
            dot.scale.setScalar(1.85);
          }
        }
        this.hoverMarker.position.copy(feature.point);
        this.hoverMarker.visible = true;
      } else if (count === 2) {
        this.updateEdgeHighlight(feature.signs);
        this.hoverMarker.position.copy(feature.point);
        this.hoverMarker.visible = true;
      } else {
        this.hoverMarker.visible = false;
      }

      this.canvas.title = feature.view
        ? t('viewCube.hoverFace', {
            name: FACES.find((face) => face.view === feature.view)?.label ?? '',
          })
        : t('viewCube.hoverAxo');
    }
    this.canvas.classList.toggle('is-hovering', Boolean(feature));
  }

  private updateEdgeHighlight(signs: SignTriple): void {
    const fixed = signs
      .map((value, index) => (value !== 0 ? index : -1))
      .filter((index) => index >= 0);
    if (fixed.length !== 2) {
      this.edgeHighlight.visible = false;
      return;
    }
    const axis = 3 - fixed[0] - fixed[1];
    const start = new THREE.Vector3(
      signs[0] * CUBE_HALF,
      signs[1] * CUBE_HALF,
      signs[2] * CUBE_HALF,
    );
    start.setComponent(axis, -CUBE_HALF);
    const end = new THREE.Vector3(
      signs[0] * CUBE_HALF,
      signs[1] * CUBE_HALF,
      signs[2] * CUBE_HALF,
    );
    end.setComponent(axis, CUBE_HALF);
    const direction = end.clone().sub(start);
    const length = direction.length();
    if (length < 1e-6) {
      this.edgeHighlight.visible = false;
      return;
    }
    this.edgeHighlight.position.copy(start).add(end).multiplyScalar(0.5);
    this.edgeHighlight.quaternion.setFromUnitVectors(
      new THREE.Vector3(0, 1, 0),
      direction.normalize(),
    );
    this.edgeHighlight.scale.set(1, length, 1);
    this.edgeHighlight.visible = true;
  }

  private clearHover(): void {
    this.hoveredKey = '';
    for (const material of this.materials) material.emissive.setHex(0x000000);
    for (const dot of this.cornerDots) dot.scale.setScalar(1);
    this.edgeHighlight.visible = false;
    this.hoverMarker.visible = false;
    this.canvas.classList.remove('is-hovering');
    this.canvas.title = t('viewCube.title');
  }

  private onPointerMove = (event: PointerEvent): void => {
    this.setHovered(this.screenFeature(event) ?? this.featureAt(event));
  };

  private onPointerLeave = (): void => {
    this.clearHover();
  };

  private onPointerUp = (event: PointerEvent): void => {
    if (event.button !== 0) return;
    const feature = this.screenFeature(event) ?? this.featureAt(event);
    if (!feature) return;
    this.onView(feature.view, feature.direction);
  };
}