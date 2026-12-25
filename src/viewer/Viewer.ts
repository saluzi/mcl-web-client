import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import type { BodyMesh, MeshEdge, SceneStats, Vec3 } from '../cad/types';
import { AxisGizmo } from './AxisGizmo';
import { CadControls } from './CadControls';
import { Picker, type PickRect } from './Picker';
import { pickKey, type BodyView, type PickMode, type PickResult } from './pick-types';
import { PALETTES, type Palette, type ResolvedTheme } from './palette';
import { ViewCube } from './ViewCube';
import { ThreeReferenceScene } from './three-reference-scene';

export type ViewName = 'iso' | 'front' | 'back' | 'left' | 'right' | 'top' | 'bottom';
export type RenderMode = 'solid' | 'wireframe' | 'triangles' | 'no-edges';

/** One display-only section plane. The normal points at the kept half-space. */
export interface ClipPlaneSpec {
  id: string;
  label: string;
  origin: Vec3;
  normal: Vec3;
  /** Keep the opposite half-space (flips the normal at render time). */
  reversed: boolean;
}

/** Live display override for one picked topology element. */
export interface PickAppearance {
  color: string;
  opacity: number;
}

function clipPlanesOf(specs: readonly ClipPlaneSpec[]): THREE.Plane[] {
  const planes: THREE.Plane[] = [];
  for (const spec of specs) {
    // The spec normal points at the half-space the user wants to KEEP.
    // three.js discards fragments whose signed distance is negative, so a
    // plane with this normal keeps exactly the positive side. `reversed`
    // flips the normal (and therefore the kept side) first.
    const kept = new THREE.Vector3(...spec.normal).normalize();
    if (spec.reversed) kept.negate();
    const origin = new THREE.Vector3(...spec.origin);
    planes.push(new THREE.Plane(kept, -kept.dot(origin)));
  }
  return planes;
}

/** One view rendered for a model snapshot or an assistant model reference. */
export interface ModelViewImage {
  view: ViewName;
  label: string;
  /** PNG data URL of the square, UI-free render. */
  dataUrl: string;
}

export interface ModelCaptureOptions {
  /** Bodies to include; non-listed bodies are temporarily hidden. */
  bodyIds: readonly string[];
  /**
   * ThreeScene reference node ids to include. When omitted (and
   * `includeVisibleReferenceScenes` is not set), every reference scene is
   * hidden so OCCT-only captures stay unchanged.
   */
  referenceSceneIds?: readonly string[];
  /**
   * Include every currently visible ThreeScene reference node. Used by the
   * `load_three_scene` image feedback and full-scene captures.
   */
  includeVisibleReferenceScenes?: boolean;
  /** Views to render, in output order. */
  views: ReadonlyArray<{ view: ViewName; label: string }>;
  /** Square output size in pixels (default 1024). */
  size?: number;
  /** Solid background behind the transparent WebGL canvas. */
  background?: string;
  /** Draw the view label in the lower-left corner. */
  showLabels?: boolean;
  labelColor?: string;
  /**
   * Use one world-to-pixel zoom for every requested view (computed from the
   * largest projected extent), so a 2×2 comparison grid keeps proportions.
   */
  sharedScale?: boolean;
}

/** A body built outside the scene, used for one-shot PM snapshots. */
export interface DetachedBodyCapture {
  mesh: BodyMesh;
  color?: string;
  opacity?: number;
}

/** Camera pose captured when entering a modal view (e.g. the sketch editor). */
export interface CameraPose {
  position: Vec3;
  up: Vec3;
  target: Vec3;
  zoom: number;
}

const VIEW_DIRECTIONS: Record<ViewName, Vec3> = {
  iso: [1, -1, 0.82],
  front: [0, -1, 0],
  back: [0, 1, 0],
  left: [-1, 0, 0],
  right: [1, 0, 0],
  top: [0, 0, 1],
  bottom: [0, 0, -1],
};

const VIEW_UPS: Record<ViewName, Vec3> = {
  iso: [0, 0, 1],
  front: [0, 0, 1],
  back: [0, 0, 1],
  left: [0, 0, 1],
  right: [0, 0, 1],
  top: [0, 1, 0],
  bottom: [0, -1, 0],
};

const BASE_FRUSTUM_HEIGHT = 300;
const CAMERA_DISTANCE = 600;
const GRID_SIZE = 1000;
const GRID_DIVISIONS = 100;
const Z_UP = new THREE.Vector3(0, 0, 1);

/**
 * Quantised coordinate key used to recognise edge endpoints. Vertex and edge
 * polylines are produced by different OCCT traversals, so compare them with a
 * small tolerance instead of exact float equality.
 */
const endpointKey = (x: number, y: number, z: number): string =>
  `${Math.round(x * 1000)}|${Math.round(y * 1000)}|${Math.round(z * 1000)}`;

/** Round a grid extent up to a 1/2/5 × 10ⁿ value so the lines stay readable. */
function niceGridExtent(value: number): number {
  const target = Math.max(value, GRID_SIZE);
  const power = 10 ** Math.floor(Math.log10(target));
  for (const step of [1, 2, 5, 10]) {
    if (power * step >= target) return power * step;
  }
  return power * 10;
}

interface FaceRange {
  start: number;
  count: number;
  index: number;
}

interface BodyRecord extends BodyView {
  baseEdgeGeometry: LineSegmentsGeometry;
  /** B-Rep edge lines; hidden in the edge-free display modes. */
  baseEdges: LineSegments2;
  /** Triangle-edge overlay built lazily for the facet display mode. */
  triangleEdges: THREE.LineSegments | null;
  triangleMaterial: THREE.LineBasicMaterial | null;
  /** All vertices, shown as selection handles in vertex/mixed pick modes. */
  vertexPoints: THREE.Points;
  /** Isolated vertices (not edge endpoints), kept visible for point sketches. */
  standalonePoints: THREE.Points;
  material: THREE.MeshStandardMaterial;
  /** Per-face override materials (draw groups are rebuilt on demand). */
  faceOverrides: Map<number, THREE.MeshStandardMaterial>;
  /** Detached visuals for edge / wire / vertex / whole-body overrides. */
  appearanceVisuals: Map<string, Visual>;
  /** Container parented to this body's group; hidden with the body. */
  appearanceGroup: THREE.Group;
  /** Stencil/cap passes for the active section planes. */
  sectionGroup: THREE.Group;
  sectionCapMaterials: THREE.MeshStandardMaterial[];
  /** Unique render-order range so caps from different bodies never interleave. */
  sectionOrderBase: number;
  /** Per-body clone so transparency does not leak to other bodies. */
  edgeMaterial: LineMaterial;
  color: string;
  opacity: number;
  visible: boolean;
}

export type SelectionOrigin = 'user' | 'programmatic';

interface Visual {
  object: THREE.Object3D;
  dispose: () => void;
  /** Optional per-frame update (used by reference-scene highlight boxes). */
  update?: () => void;
}

interface CameraTween {
  start: number;
  duration: number;
  fromTarget: THREE.Vector3;
  toTarget: THREE.Vector3;
  fromZoom: number;
  toZoom: number;
  fromDir: THREE.Vector3;
  toDir: THREE.Vector3;
  fromQuat: THREE.Quaternion;
  toQuat: THREE.Quaternion;
  fromUp: THREE.Vector3;
  toUp: THREE.Vector3;
  distance: number;
}

export interface ViewerCallbacks {
  onHover: (pick: PickResult | null) => void;
  onSelect: (picks: PickResult[], origin: SelectionOrigin) => void;
  /** Viewport selection of display-only reference scenes (ThreeScene/ref model). */
  onReferenceSelect?: (nodeIds: string[], origin: SelectionOrigin) => void;
  onViewChange: (view: ViewName | null) => void;
  /** Right-click without a navigation drag; opens the viewport context menu. */
  onContextMenu: (x: number, y: number) => void;
  /** Zoom-window mode was armed or finished; keeps the toolbar button in sync. */
  onZoomWindowChange?: (active: boolean) => void;
}

const easeInOutCubic = (t: number): number =>
  t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

function dotTexture(): THREE.CanvasTexture {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext('2d')!;
  const gradient = context.createRadialGradient(
    size / 2,
    size / 2,
    0,
    size / 2,
    size / 2,
    size / 2,
  );
  gradient.addColorStop(0, 'rgba(255,255,255,1)');
  gradient.addColorStop(0.55, 'rgba(255,255,255,1)');
  gradient.addColorStop(0.78, 'rgba(255,255,255,0.55)');
  gradient.addColorStop(1, 'rgba(255,255,255,0)');
  context.fillStyle = gradient;
  context.fillRect(0, 0, size, size);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function polylineSegments(points: Float32Array): number[] {
  const segments: number[] = [];
  const count = points.length / 3;
  for (let i = 0; i < count - 1; i += 1) {
    segments.push(
      points[i * 3],
      points[i * 3 + 1],
      points[i * 3 + 2],
      points[(i + 1) * 3],
      points[(i + 1) * 3 + 1],
      points[(i + 1) * 3 + 2],
    );
  }
  return segments;
}

export class Viewer {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera: THREE.OrthographicCamera;
  private readonly controls: CadControls;
  private readonly picker: Picker;
  private readonly viewCube: ViewCube;
  private readonly axisGizmo: AxisGizmo;
  private readonly bodies = new Map<string, BodyRecord>();
  private readonly lineMaterials = new Set<LineMaterial>();
  /** Global section planes, display-only and applied to every body. */
  private globalClipSpecs: ClipPlaneSpec[] = [];
  /** Per-body section planes (from a geometry-tree node). */
  private readonly bodyClipSpecs = new Map<string, ClipPlaneSpec[]>();
  /** Display-only colour/opacity overrides keyed by pick. */
  private readonly pickAppearances = new Map<
    string,
    PickAppearance & { bodyId: string; pick: PickResult }
  >();
  private bodySequence = 0;
  private readonly referencePlanes = new THREE.Group();
  private readonly originAxes = new THREE.Group();
  private readonly referenceLabels = new THREE.Group();
  private readonly axisLabelSprites: Array<{
    sprite: THREE.Sprite;
    direction: THREE.Vector3;
  }> = [];
  private referencePlanesVisible = true;
  private originAxesVisible = true;
  private sectionCapsVisible = true;
  private readonly selectionBox: HTMLDivElement;

  private readonly edgeMaterial: LineMaterial;
  private readonly vertexMaterial: THREE.PointsMaterial;
  private readonly hoverFaceMaterial: THREE.MeshBasicMaterial;
  private readonly selectionFaceMaterial: THREE.MeshBasicMaterial;
  private readonly hoverBodyMaterial: THREE.MeshBasicMaterial;
  private readonly selectionBodyMaterial: THREE.MeshBasicMaterial;
  private readonly hoverEdgeMaterial: LineMaterial;
  private readonly selectionEdgeMaterial: LineMaterial;
  private readonly hoverBodyEdgeMaterial: LineMaterial;
  private readonly selectionBodyEdgeMaterial: LineMaterial;
  private readonly hoverMarkerMaterial: THREE.PointsMaterial;
  private readonly selectionMarkerMaterial: THREE.PointsMaterial;
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly keyLight: THREE.DirectionalLight;
  private readonly fillLight: THREE.DirectionalLight;
  private readonly dot = dotTexture();

  private grid: THREE.GridHelper | null = null;
  private gridVisible = true;
  private gridExtent = GRID_SIZE;
  private gridCenter = new THREE.Vector3();
  /** Half-diagonal of the current scene, used for clip planes and zoom limits. */
  private sceneRadius = 0;
  /** Display-only ThreeScene reference nodes, keyed by geometry-tree node id. */
  private readonly referenceScenes = new Map<string, ThreeReferenceScene>();
  /** Per-reference-node section planes combined with the global list. */
  private readonly referenceClipSpecs = new Map<string, ClipPlaneSpec[]>();
  /** Selected display-only reference nodes (whole-node selection). */
  private referenceSelection: string[] = [];
  private animationRangeClock = 0;
  private readonly referenceSelectionVisuals = new Map<string, Visual>();
  private referenceHoverId: string | null = null;
  private referenceHoverVisual: Visual | null = null;
  private readonly referenceBoxGeometry: THREE.BufferGeometry;
  private readonly referenceSelectionMaterial: THREE.LineBasicMaterial;
  private readonly referenceHoverMaterial: THREE.LineBasicMaterial;
  private lastFrameTime = performance.now();
  private elapsedTime = 0;
  private viewCubeVisible = true;
  private palette: Palette = PALETTES.light;
  private pickMode: PickMode = 'face';
  private renderMode: RenderMode = 'solid';
  private backfaceColored = false;
  private hover: PickResult | null = null;
  private selections: PickResult[] = [];
  private readonly selectionVisuals = new Map<string, Visual>();
  private hoverVisual: Visual | null = null;
  private tween: CameraTween | null = null;
  private frameId = 0;
  private resizeObserver: ResizeObserver;
  private hoverRaf = 0;
  private pendingPointer: { x: number; y: number } | null = null;
  private pointerDown: {
    x: number;
    y: number;
    lastX: number;
    lastY: number;
    moved: boolean;
  } | null = null;
  private navDown: {
    x: number;
    y: number;
    lastX: number;
    lastY: number;
  } | null = null;
  private viewDragNotified = false;
  private navButton: number | null = null;
  private boxSelect: {
    pointerId: number;
    startX: number;
    startY: number;
    currentX: number;
    currentY: number;
    moved: boolean;
    /** `select` is the Shift+drag box selection; `zoom` is the zoom window. */
    mode: 'select' | 'zoom';
  } | null = null;
  /** One-shot zoom-window gesture armed from the toolbar. */
  private zoomWindowMode = false;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    gizmoCanvas: HTMLCanvasElement,
    axisCanvas: HTMLCanvasElement,
    private readonly callbacks: ViewerCallbacks,
  ) {
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: true,
      powerPreference: 'high-performance',
      // Section caps use a stencil mask built from the clipped solid.
      stencil: true,
      // Snapshots read the WebGL canvas back after rendering; without this the
      // drawing buffer may already be cleared when the browser paints.
      preserveDrawingBuffer: true,
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    // Material-level clipping planes power the display-only section feature.
    this.renderer.localClippingEnabled = true;

    this.camera = new THREE.OrthographicCamera(-150, 150, 150, -150, 0.1, 5000);
    this.camera.up.copy(Z_UP);

    const iso = new THREE.Vector3(...VIEW_DIRECTIONS.iso).normalize();
    // CAD navigation: left click selects, left drag orbits, middle drag orbits
    // (Shift+middle pans), right drag pans (Shift+right orbits) and the wheel
    // zooms to the cursor. The orbit is a screen-space trackball, so the model
    // can tumble a full 360° in every direction without pole clamping.
    this.controls = new CadControls(this.camera, canvas);
    this.controls.target.set(0, 0, 25);
    this.camera.position.copy(this.controls.target).addScaledVector(iso, CAMERA_DISTANCE);
    this.camera.lookAt(this.controls.target);
    this.controls.update();

    this.picker = new Picker(this.camera, canvas);
    this.viewCube = new ViewCube(gizmoCanvas, (view, direction) => {
      if (view) this.setView(view);
      else if (direction) this.setViewDirection(direction);
    });
    this.axisGizmo = new AxisGizmo(axisCanvas);

    this.selectionBox = document.createElement('div');
    this.selectionBox.className = 'box-select';
    document.body.append(this.selectionBox);

    const p = this.palette;
    this.edgeMaterial = new LineMaterial({
      color: p.edge,
      linewidth: 1.35,
      transparent: true,
      opacity: p.edgeOpacity,
      depthTest: true,
      depthWrite: false,
    });
    this.trackLineMaterial(this.edgeMaterial);

    this.vertexMaterial = new THREE.PointsMaterial({
      color: p.vertex,
      size: 6.5,
      sizeAttenuation: false,
      map: this.dot,
      transparent: true,
      opacity: 0.9,
      depthTest: true,
      depthWrite: false,
      alphaTest: 0.02,
      toneMapped: false,
    });

    this.hoverFaceMaterial = new THREE.MeshBasicMaterial({
      color: p.hover,
      transparent: true,
      opacity: 0.18,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
      toneMapped: false,
    });
    this.selectionFaceMaterial = new THREE.MeshBasicMaterial({
      color: p.accent,
      transparent: true,
      opacity: 0.34,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
      toneMapped: false,
    });
    this.hoverBodyMaterial = new THREE.MeshBasicMaterial({
      color: p.hover,
      transparent: true,
      opacity: 0.07,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
      toneMapped: false,
    });
    this.selectionBodyMaterial = new THREE.MeshBasicMaterial({
      color: p.accent,
      transparent: true,
      opacity: 0.15,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
      toneMapped: false,
    });
    this.hoverEdgeMaterial = new LineMaterial({
      color: p.hover,
      linewidth: 3.4,
      transparent: true,
      opacity: 0.95,
      depthTest: false,
      depthWrite: false,
    });
    this.selectionEdgeMaterial = new LineMaterial({
      color: p.accent,
      linewidth: 4.2,
      transparent: true,
      opacity: 1,
      depthTest: false,
      depthWrite: false,
    });
    this.hoverBodyEdgeMaterial = new LineMaterial({
      color: p.hover,
      linewidth: 2,
      transparent: true,
      opacity: 0.65,
      depthTest: false,
      depthWrite: false,
    });
    this.selectionBodyEdgeMaterial = new LineMaterial({
      color: p.accent,
      linewidth: 2.6,
      transparent: true,
      opacity: 0.9,
      depthTest: false,
      depthWrite: false,
    });
    [
      this.hoverEdgeMaterial,
      this.selectionEdgeMaterial,
      this.hoverBodyEdgeMaterial,
      this.selectionBodyEdgeMaterial,
    ].forEach((material) => this.trackLineMaterial(material));

    this.hoverMarkerMaterial = new THREE.PointsMaterial({
      color: p.hover,
      size: 13,
      sizeAttenuation: false,
      map: this.dot,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      alphaTest: 0.02,
      toneMapped: false,
    });
    this.referenceBoxGeometry = new THREE.EdgesGeometry(
      new THREE.BoxGeometry(1, 1, 1),
    );
    this.referenceSelectionMaterial = new THREE.LineBasicMaterial({
      color: p.accent,
      transparent: true,
      opacity: 0.95,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    this.referenceHoverMaterial = new THREE.LineBasicMaterial({
      color: p.hover,
      transparent: true,
      opacity: 0.72,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    this.selectionMarkerMaterial = new THREE.PointsMaterial({
      color: p.accent,
      size: 17,
      sizeAttenuation: false,
      map: this.dot,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      alphaTest: 0.02,
      toneMapped: false,
    });

    this.hemiLight = new THREE.HemisphereLight(p.hemiSky, p.hemiGround, p.hemiIntensity);
    this.scene.add(this.hemiLight);

    this.keyLight = new THREE.DirectionalLight(0xffffff, p.keyIntensity);
    this.keyLight.position.set(180, -220, 320);
    this.scene.add(this.keyLight);

    this.fillLight = new THREE.DirectionalLight(0xbfd4ff, p.fillIntensity);
    this.fillLight.position.set(-260, 140, 220);
    this.scene.add(this.fillLight);

    const rimLight = new THREE.DirectionalLight(0xffffff, 0.45);
    rimLight.position.set(60, 280, -220);
    this.scene.add(rimLight);

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environment = environment;
    this.scene.environmentIntensity = p.environmentIntensity;
    pmrem.dispose();

    this.buildGrid();
    this.buildReferenceHelpers();
    this.resize();
    this.bindEvents();

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(canvas);
    this.renderLoop();
  }

  setTheme(theme: ResolvedTheme): void {
    const p = PALETTES[theme];
    this.palette = p;

    // Node colours are user data, so a theme change only refreshes the
    // material response and leaves each body's colour untouched.
    for (const body of this.bodies.values()) {
      body.material.roughness = p.bodyRoughness;
      body.material.metalness = p.bodyMetalness;
      body.edgeMaterial.color.setHex(p.edge);
      body.edgeMaterial.opacity = p.edgeOpacity * body.opacity;
      if (body.triangleMaterial) {
        body.triangleMaterial.color.setHex(p.edge);
        body.triangleMaterial.opacity = p.edgeOpacity * body.opacity * 0.8;
      }
      for (const capMaterial of body.sectionCapMaterials) {
        capMaterial.roughness = p.bodyRoughness;
        capMaterial.metalness = p.bodyMetalness;
        capMaterial.needsUpdate = true;
      }
    }

    this.edgeMaterial.color.setHex(p.edge);
    this.edgeMaterial.opacity = p.edgeOpacity;
    this.vertexMaterial.color.setHex(p.vertex);

    this.hoverFaceMaterial.color.setHex(p.hover);
    this.selectionFaceMaterial.color.setHex(p.accent);
    this.hoverBodyMaterial.color.setHex(p.hover);
    this.selectionBodyMaterial.color.setHex(p.accent);
    this.hoverEdgeMaterial.color.setHex(p.hover);
    this.selectionEdgeMaterial.color.setHex(p.accent);
    this.hoverBodyEdgeMaterial.color.setHex(p.hover);
    this.selectionBodyEdgeMaterial.color.setHex(p.accent);
    this.hoverMarkerMaterial.color.setHex(p.hover);
    this.selectionMarkerMaterial.color.setHex(p.accent);
    this.referenceSelectionMaterial.color.setHex(p.accent);
    this.referenceHoverMaterial.color.setHex(p.hover);

    this.hemiLight.color.setHex(p.hemiSky);
    this.hemiLight.groundColor.setHex(p.hemiGround);
    this.hemiLight.intensity = p.hemiIntensity;
    this.keyLight.intensity = p.keyIntensity;
    this.fillLight.intensity = p.fillIntensity;
    this.scene.environmentIntensity = p.environmentIntensity;
    this.renderer.toneMappingExposure = p.exposure;

    this.viewCube.setTheme(theme);
    this.axisGizmo.setTheme(theme);
    for (const reference of this.referenceScenes.values()) {
      reference.setEdgeAppearance(p.edge, p.edgeOpacity);
    }
    this.buildGrid();
  }

  /** Re-read the localized tooltips after the interface language changes. */
  setLanguage(): void {
    this.viewCube.refreshLanguage();
    this.axisGizmo.refreshLanguage();
  }

  /**
   * The view cube and the coloured axis triad are mutually exclusive in the
   * bottom-right corner: turning the cube off brings the triad back.
   */
  setViewCubeVisible(visible: boolean): void {
    this.viewCubeVisible = visible;
    if (!visible) this.axisGizmo.resize();
  }

  syncBodies(bodies: BodyMesh[]): void {
    const incoming = new Set(bodies.map((body) => body.info.id));
    for (const body of bodies) {
      if (!this.bodies.has(body.info.id)) this.addBody(body);
    }
    for (const id of [...this.bodies.keys()]) {
      if (!incoming.has(id)) this.removeBody(id, false);
    }
    this.updateVertexVisibility();
    this.refreshRange();
  }

  setPickMode(mode: PickMode): void {
    this.pickMode = mode;
    this.updateVertexVisibility();
    this.clearHover(true);
    this.setReferenceHover(null);
    this.setSelections([], true);
  }

  setRenderMode(mode: RenderMode): void {
    if (mode === this.renderMode) return;
    this.renderMode = mode;
    this.applyRenderMode();
  }

  /**
   * Replace the selection. Multiple features are supported for box selection;
   * visuals are reconciled per pick key. `emit` is used for changes initiated
   * by the app (mode switches/hidden bodies), never for app-driven selection
   * updates, which would loop back into the pick tree.
   */
  setSelections(picks: PickResult[], emit = false): void {
    const next = new Map<string, PickResult>();
    for (const pick of picks) next.set(pickKey(pick), pick);

    for (const [key, visual] of [...this.selectionVisuals]) {
      if (!next.has(key)) {
        visual.dispose();
        this.selectionVisuals.delete(key);
      }
    }
    for (const [key, pick] of next) {
      if (!this.selectionVisuals.has(key)) {
        const visual = this.createVisual(pick, 'selection');
        if (visual) this.selectionVisuals.set(key, visual);
      }
    }

    this.selections = [...next.values()];
    this.canvas.classList.toggle('has-selection', this.selections.length > 0);
    if (this.hover && this.selectionVisuals.has(pickKey(this.hover))) this.clearHover(true);
    if (emit) this.callbacks.onSelect(this.selections, 'programmatic');
    // Keep the reference highlight in sync when the CAD selection changes.
  }

  setSelection(pick: PickResult | null, emit = false): void {
    this.setSelections(pick ? [pick] : [], emit);
  }

  clearSelection(emit = false): void {
    this.setSelections([], emit);
  }

  getSelections(): PickResult[] {
    return [...this.selections];
  }

  /** Clear the transient hover preview (used when history restores state). */
  clearHoverVisual(): void {
    this.clearHover(false);
  }

  /** Per-body display colour (a CSS colour string). */
  setBodyColor(bodyId: string, color: string): void {
    const body = this.bodies.get(bodyId);
    if (!body) return;
    // A real node-level colour change supersedes per-element appearances.
    if (body.color !== color) this.clearBodyAppearance(body);
    body.color = color;
    body.material.color.set(color);
    for (const capMaterial of body.sectionCapMaterials) {
      capMaterial.color.set(color);
      capMaterial.needsUpdate = true;
    }
    // Edge-only bodies (sketches) have no surface, so the wire itself carries
    // the node colour.
    if (body.data.faces.length === 0) body.edgeMaterial.color.set(color);
  }

  getBodyColor(bodyId: string): string | null {
    return this.bodies.get(bodyId)?.color ?? null;
  }

  /**
 * Per-body surface opacity in [0, 1]. The mesh switches to transparent
 * blending below 1; the body's edge lines fade with it so hidden surfaces do
 * not leave opaque outlines behind.
 */
  setBodyOpacity(bodyId: string, opacity: number): void {
    const body = this.bodies.get(bodyId);
    if (!body) return;
    const value = Math.min(1, Math.max(0, opacity));
    // A node-level opacity change also supersedes per-element appearances.
    if (body.opacity !== value) this.clearBodyAppearance(body);
    body.opacity = value;
    body.material.opacity = value;
    body.material.transparent = value < 1;
    body.material.depthWrite = value >= 1;
    body.material.needsUpdate = true;
    body.edgeMaterial.opacity = this.palette.edgeOpacity * value;
    if (body.triangleMaterial) {
      body.triangleMaterial.opacity = this.palette.edgeOpacity * value * 0.8;
    }
  }

  getBodyOpacity(bodyId: string): number | null {
    return this.bodies.get(bodyId)?.opacity ?? null;
  }

  setBodyVisible(bodyId: string, visible: boolean): void {
    const body = this.bodies.get(bodyId);
    if (!body) return;
    body.visible = visible;
    body.group.visible = visible;
    if (!visible) {
      if (this.hover?.bodyId === bodyId) this.clearHover(true);
      if (this.selections.some((pick) => pick.bodyId === bodyId)) {
        this.setSelections(
          this.selections.filter((pick) => pick.bodyId !== bodyId),
          true,
        );
      }
    }
  }

  getBodyVisible(bodyId: string): boolean | null {
    return this.bodies.get(bodyId)?.visible ?? null;
  }

  // ---------- display-only section planes ----------

  /** Apply (or clear, with `null`/empty) the global section planes. */
  setGlobalClipping(specs: ClipPlaneSpec[] | null): void {
    this.globalClipSpecs = (specs ?? []).map((spec) => ({
      ...spec,
      origin: [...spec.origin] as Vec3,
      normal: [...spec.normal] as Vec3,
    }));
    this.applyClipping();
    this.rebuildAllSectionCaps();
  }

  getGlobalClipping(): ClipPlaneSpec[] {
    return this.globalClipSpecs.map((spec) => ({
      ...spec,
      origin: [...spec.origin] as Vec3,
      normal: [...spec.normal] as Vec3,
    }));
  }

  // ---------- display-only Three.js reference scene ----------

  /** Currently selected display-only reference nodes (ordered). */
  getReferenceSelection(): string[] {
    return [...this.referenceSelection];
  }

  /** Reference node under the pointer, or null. */
  getReferenceHover(): string | null {
    return this.referenceHoverId;
  }

  /**
   * Replace the reference-scene selection. Reference models are whole-node
   * display-only objects, so their selection is a list of tree node ids.
   * Unknown ids are kept so a node selected while its model is still loading
   * is highlighted as soon as the group is attached.
   */
  setReferenceSelection(ids: readonly string[], emit = false): void {
    const unique = [...new Set(ids.filter((id) => typeof id === 'string' && id))];
    const same =
      unique.length === this.referenceSelection.length &&
      unique.every((id, index) => id === this.referenceSelection[index]);
    if (!same) {
      this.referenceSelection = unique;
      this.reconcileReferenceVisuals();
      if (emit) {
        this.callbacks.onReferenceSelect?.([...this.referenceSelection], 'programmatic');
      }
    } else {
      this.reconcileReferenceVisuals();
    }
  }

  private createReferenceVisual(nodeId: string, kind: 'selection' | 'hover'): Visual | null {
    if (!this.referenceScenes.has(nodeId)) return null;
    const lines = new THREE.LineSegments(
      this.referenceBoxGeometry,
      kind === 'selection' ? this.referenceSelectionMaterial : this.referenceHoverMaterial,
    );
    lines.renderOrder = 7;
    lines.frustumCulled = false;
    lines.userData.mclReferenceHighlight = kind;
    lines.userData.mclReferenceNodeId = nodeId;
    this.scene.add(lines);
    const update = (): void => {
      const reference = this.referenceScenes.get(nodeId);
      if (!reference || !reference.group.visible) {
        lines.visible = false;
        return;
      }
      const bounds = reference.computeBounds();
      if (!bounds) {
        lines.visible = false;
        return;
      }
      lines.visible = true;
      lines.position.copy(bounds.min).add(bounds.max).multiplyScalar(0.5);
      lines.scale.set(
        Math.max(bounds.max.x - bounds.min.x, 1e-3),
        Math.max(bounds.max.y - bounds.min.y, 1e-3),
        Math.max(bounds.max.z - bounds.min.z, 1e-3),
      );
    };
    update();
    return {
      object: lines,
      dispose: () => {
        this.scene.remove(lines);
      },
      update,
    };
  }

  private disposeReferenceHoverVisual(): void {
    if (!this.referenceHoverVisual) return;
    this.referenceHoverVisual.dispose();
    this.referenceHoverVisual = null;
  }

  private reconcileReferenceVisuals(): void {
    const selected = new Set(this.referenceSelection);
    for (const [id, visual] of [...this.referenceSelectionVisuals]) {
      if (selected.has(id) && this.referenceScenes.has(id)) continue;
      visual.dispose();
      this.referenceSelectionVisuals.delete(id);
    }
    for (const id of selected) {
      if (!this.referenceScenes.has(id) || this.referenceSelectionVisuals.has(id)) continue;
      const visual = this.createReferenceVisual(id, 'selection');
      if (visual) this.referenceSelectionVisuals.set(id, visual);
    }
    const hoverId = this.referenceHoverId;
    const hoverValid = Boolean(
      hoverId &&
        !selected.has(hoverId) &&
        this.referenceScenes.get(hoverId)?.group.visible,
    );
    if (!hoverValid) {
      this.disposeReferenceHoverVisual();
    } else if (!this.referenceHoverVisual) {
      this.referenceHoverVisual = this.createReferenceVisual(hoverId!, 'hover');
    }
  }

  private setReferenceHover(nodeId: string | null): void {
    if (this.referenceHoverId === nodeId) return;
    this.disposeReferenceHoverVisual();
    this.referenceHoverId = nodeId;
    if (
      nodeId &&
      !this.referenceSelection.includes(nodeId) &&
      this.referenceScenes.has(nodeId)
    ) {
      this.referenceHoverVisual = this.createReferenceVisual(nodeId, 'hover');
    }
    this.canvas.classList.toggle('is-pickable', Boolean(nodeId || this.hover));
  }

  private clearReferenceSelectionFromUser(): void {
    if (this.referenceSelection.length === 0) return;
    this.setSelections([]);
    this.setReferenceSelection([]);
    this.callbacks.onReferenceSelect?.([], 'user');
  }

  /** Attached ThreeScene reference for one node id (or the first one). */
  getReferenceScene(id?: string): ThreeReferenceScene | null {
    if (id !== undefined) return this.referenceScenes.get(id) ?? null;
    return this.referenceScenes.values().next().value ?? null;
  }

  /** Snapshot of all attached reference scenes keyed by node id. */
  getReferenceScenes(): Map<string, ThreeReferenceScene> {
    return new Map(this.referenceScenes);
  }

  hasReferenceScene(): boolean {
    return this.referenceScenes.size > 0;
  }

  /**
   * Attach or replace one node's reference scene group in the shared three.js
   * scene. The previous group for that node id is detached (not disposed) and
   * returned so undo history can keep it alive.
   */
  attachReferenceScene(id: string, reference: ThreeReferenceScene): ThreeReferenceScene | null {
    const previous = this.referenceScenes.get(id) ?? null;
    if (previous) this.scene.remove(previous.group);
    const previousVisual = this.referenceSelectionVisuals.get(id);
    if (previousVisual) {
      previousVisual.dispose();
      this.referenceSelectionVisuals.delete(id);
    }
    if (this.referenceHoverId === id) this.disposeReferenceHoverVisual();
    reference.group.userData.mclReferenceScene = true;
    reference.group.userData.mclReferenceSceneNodeId = id;
    reference.setEdgeAppearance(this.palette.edge, this.palette.edgeOpacity);
    reference.setDisplayMode(this.renderMode);
    this.referenceScenes.set(id, reference);
    this.scene.add(reference.group);
    this.applyReferenceClipRange(id);
    this.reconcileReferenceVisuals();
    this.refreshRange();
    return previous;
  }

  /** Remove one node's reference group from the scene without disposing it. */
  detachReferenceScene(id: string): ThreeReferenceScene | null {
    const existing = this.referenceScenes.get(id);
    if (!existing) return null;
    this.referenceScenes.delete(id);
    this.referenceClipSpecs.delete(id);
    const visual = this.referenceSelectionVisuals.get(id);
    if (visual) {
      visual.dispose();
      this.referenceSelectionVisuals.delete(id);
    }
    if (this.referenceHoverId === id) {
      this.referenceHoverId = null;
      this.disposeReferenceHoverVisual();
    }
    this.scene.remove(existing.group);
    this.refreshRange();
    return existing;
  }

  /** Detach every reference scene without disposing it. */
  detachAllReferenceScenes(): ThreeReferenceScene[] {
    const detached: ThreeReferenceScene[] = [];
    for (const id of [...this.referenceScenes.keys()]) {
      const scene = this.detachReferenceScene(id);
      if (scene) detached.push(scene);
    }
    return detached;
  }

  setReferenceSceneVisible(id: string, visible: boolean): void {
    const reference = this.referenceScenes.get(id);
    if (!reference || reference.group.visible === visible) return;
    reference.group.visible = visible;
    if (!visible && this.referenceHoverId === id) this.setReferenceHover(null);
    this.reconcileReferenceVisuals();
    this.refreshRange();
  }

  setReferenceSceneOpacity(id: string, opacity: number): void {
    this.referenceScenes.get(id)?.setOpacity(opacity);
  }

  /** Per-reference-node section planes (combined with the global list). */
  setReferenceSceneClipping(id: string, specs: ClipPlaneSpec[] | null): void {
    if (specs && specs.length > 0) {
      this.referenceClipSpecs.set(
        id,
        specs.map((spec) => ({
          ...spec,
          origin: [...spec.origin] as Vec3,
          normal: [...spec.normal] as Vec3,
        })),
      );
    } else {
      this.referenceClipSpecs.delete(id);
    }
    this.applyReferenceClipRange(id);
  }

  private applyReferenceClipRange(id: string): void {
    const reference = this.referenceScenes.get(id);
    if (!reference) return;
    const specs = [
      ...this.globalClipSpecs,
      ...(this.referenceClipSpecs.get(id) ?? []),
    ];
    reference.setClippingPlanes(specs.length > 0 ? clipPlanesOf(specs) : null);
  }

  /** Section planes that apply only to the given bodies (a node's primitives). */
  setBodyClipping(
    bodyIds: readonly string[],
    specs: ClipPlaneSpec[] | null,
  ): void {
    for (const bodyId of bodyIds) {
      if (specs && specs.length > 0) {
        this.bodyClipSpecs.set(
          bodyId,
          specs.map((spec) => ({
            ...spec,
            origin: [...spec.origin] as Vec3,
            normal: [...spec.normal] as Vec3,
          })),
        );
      } else {
        this.bodyClipSpecs.delete(bodyId);
      }
      this.applyClippingToBody(bodyId);
      const body = this.bodies.get(bodyId);
      if (body) this.rebuildSectionCaps(body);
    }
  }

  getBodyClipping(bodyId: string): ClipPlaneSpec[] | null {
    const specs = this.bodyClipSpecs.get(bodyId);
    if (!specs) return null;
    return specs.map((spec) => ({
      ...spec,
      origin: [...spec.origin] as Vec3,
      normal: [...spec.normal] as Vec3,
    }));
  }

  // ---------- per-element display appearance ----------

  getPickAppearance(pick: PickResult): PickAppearance | null {
    const entry = this.pickAppearances.get(pickKey(pick));
    return entry ? { color: entry.color, opacity: entry.opacity } : null;
  }

  getPickAppearances(): Array<{ pick: PickResult; color: string; opacity: number }> {
    return [...this.pickAppearances.values()].map((entry) => ({
      pick: entry.pick,
      color: entry.color,
      opacity: entry.opacity,
    }));
  }

  /**
   * Colour/opacity override for one picked element (vertex, edge, wire, face,
   * shell or whole body). Purely visual; the kernel topology is untouched.
   * Returns false when the body is missing.
   */
  setPickAppearance(pick: PickResult, color: string, opacity: number): boolean {
    const body = this.bodies.get(pick.bodyId);
    if (!body) return false;
    const value = Math.min(1, Math.max(0, opacity));
    const key = pickKey(pick);
    this.pickAppearances.set(key, {
      pick,
      bodyId: pick.bodyId,
      color,
      opacity: value,
    });

    if (pick.mode === 'face') {
      this.applyFaceAppearance(body, [pick.faceIndex], color, value);
    } else if (pick.mode === 'shell') {
      const shell = body.data.shells[pick.shellIndex];
      if (shell) this.applyFaceAppearance(body, shell.faceIndices, color, value);
    } else if (pick.mode === 'body') {
      const faces = body.data.faces.map((_, index) => index);
      this.applyFaceAppearance(body, faces, color, value);
      // A body override also recolours its wireframe so the silhouette follows.
      body.edgeMaterial.color.set(color);
      body.edgeMaterial.opacity = this.palette.edgeOpacity * value;
    } else if (pick.mode === 'edge') {
      this.applyLineAppearance(body, [pick.edgeIndex], color, value, key);
    } else if (pick.mode === 'wire') {
      const wire = body.data.wires[pick.wireIndex];
      if (wire) this.applyLineAppearance(body, wire.edgeIndices, color, value, key);
    } else if (pick.mode === 'vertex') {
      this.applyVertexAppearance(body, pick.vertexIndex, color, value, key);
    }
    return true;
  }

  /** Remove one pick's override, restoring the node-level appearance. */
  clearPickAppearance(pick: PickResult): void {
    const key = pickKey(pick);
    if (!this.pickAppearances.delete(key)) return;
    const body = this.bodies.get(pick.bodyId);
    if (!body) return;
    if (pick.mode === 'face' || pick.mode === 'shell' || pick.mode === 'body') {
      // Overrides on one face are independent; clearing a shell/body override
      // restores every face that was changed by it. Re-applying the node colour
      // for the whole body keeps the operation predictable.
      if (pick.mode === 'body') {
        this.clearFaceAppearance(body);
        this.resetBodyEdgeAppearance(body);
      } else if (pick.mode === 'face') {
        this.clearFaceAppearance(body, [pick.faceIndex]);
      } else {
        const shell = body.data.shells[pick.shellIndex];
        if (shell) this.clearFaceAppearance(body, shell.faceIndices);
      }
    } else {
      const visual = body.appearanceVisuals.get(key);
      if (visual) {
        visual.dispose();
        body.appearanceVisuals.delete(key);
      }
    }
  }

  /** Remove every per-element override (e.g. before restoring a snapshot). */
  clearAllPickAppearances(): void {
    for (const bodyId of [...this.bodies.keys()]) {
      const body = this.bodies.get(bodyId);
      if (body) this.clearBodyAppearance(body);
    }
    this.pickAppearances.clear();
  }

  private createFaceOverrideMaterial(
    body: BodyRecord,
    color: string,
    opacity: number,
  ): THREE.MeshStandardMaterial {
    const material = body.material.clone() as THREE.MeshStandardMaterial;
    material.color.set(color);
    material.opacity = opacity;
    material.transparent = opacity < 1;
    material.depthWrite = opacity >= 1;
    // Facet display overlays triangle lines instead of switching the mesh to
    // wireframe, so override materials always keep their surface.
    material.wireframe = false;
    material.clippingPlanes = this.clipPlanesForBody(body.id);
    return material;
  }

  private applyFaceAppearance(
    body: BodyRecord,
    faceIndices: readonly number[],
    color: string,
    opacity: number,
  ): void {
    let changed = false;
    for (const faceIndex of faceIndices) {
      if (faceIndex < 0 || faceIndex >= body.data.faces.length) continue;
      let material = body.faceOverrides.get(faceIndex);
      if (material) {
        material.color.set(color);
        material.opacity = opacity;
        material.transparent = opacity < 1;
        material.depthWrite = opacity >= 1;
        material.needsUpdate = true;
      } else {
        material = this.createFaceOverrideMaterial(body, color, opacity);
        body.faceOverrides.set(faceIndex, material);
      }
      changed = true;
    }
    if (changed) this.rebuildFaceGroups(body);
  }

  private clearFaceAppearance(body: BodyRecord, faceIndices?: readonly number[]): void {
    const targets = faceIndices ?? [...body.faceOverrides.keys()];
    let changed = false;
    for (const faceIndex of targets) {
      const material = body.faceOverrides.get(faceIndex);
      if (!material) continue;
      material.dispose();
      body.faceOverrides.delete(faceIndex);
      changed = true;
    }
    if (changed) this.rebuildFaceGroups(body);
  }

  /**
   * Rebuild the mesh draw groups around the overridden faces.
   *
   * No groups exist until the first override, so an ordinary body keeps one
   * draw call. Overrides split the index buffer into contiguous base runs plus
   * one group per overridden face, giving the material array its materialIndex.
   */
  private rebuildFaceGroups(body: BodyRecord): void {
    const geometry = body.mesh.geometry;
    geometry.clearGroups();
    if (body.faceOverrides.size === 0) {
      body.mesh.material = body.material;
      (geometry as THREE.BufferGeometry & { groupsNeedUpdate?: boolean }).groupsNeedUpdate =
        true;
      return;
    }
    const faceIndices = [...body.faceOverrides.keys()].sort((a, b) => a - b);
    const materials: THREE.Material[] = [body.material];
    const slots = new Map<number, number>();
    for (const faceIndex of faceIndices) {
      slots.set(faceIndex, materials.length);
      materials.push(body.faceOverrides.get(faceIndex)!);
    }
    const ranges = body.mesh.userData.faceRanges as FaceRange[] | undefined;
    if (ranges) {
      let runStart = -1;
      let runCount = 0;
      const flush = (): void => {
        if (runCount > 0) geometry.addGroup(runStart, runCount, 0);
        runStart = -1;
        runCount = 0;
      };
      ranges.forEach((range, faceIndex) => {
        const slot = slots.get(faceIndex);
        if (slot !== undefined) {
          flush();
          geometry.addGroup(range.start * 3, range.count * 3, slot);
        } else {
          if (runStart < 0) runStart = range.start * 3;
          runCount += range.count * 3;
        }
      });
      flush();
    }
    body.mesh.material = materials;
    (geometry as THREE.BufferGeometry & { groupsNeedUpdate?: boolean }).groupsNeedUpdate =
      true;
  }

  private applyLineAppearance(
    body: BodyRecord,
    edgeIndices: readonly number[],
    color: string,
    opacity: number,
    key: string,
  ): void {
    const existing = body.appearanceVisuals.get(key);
    if (existing) {
      existing.dispose();
      body.appearanceVisuals.delete(key);
    }
    const segments: number[] = [];
    for (const edgeIndex of edgeIndices) {
      const edge = body.data.edges[edgeIndex];
      if (edge) segments.push(...polylineSegments(edge.points));
    }
    if (segments.length === 0) return;
    const geometry = new LineSegmentsGeometry();
    geometry.setPositions(segments);
    const material = body.edgeMaterial.clone();
    material.color.set(color);
    material.opacity = this.palette.edgeOpacity * opacity;
    material.transparent = material.opacity < 1;
    material.clippingPlanes = this.clipPlanesForBody(body.id);
    const lines = new LineSegments2(geometry, material);
    lines.renderOrder = 4;
    body.appearanceGroup.add(lines);
    body.appearanceVisuals.set(key, {
      object: lines,
      dispose: () => {
        body.appearanceGroup.remove(lines);
        geometry.dispose();
        material.dispose();
      },
    });
  }

  private applyVertexAppearance(
    body: BodyRecord,
    vertexIndex: number,
    color: string,
    opacity: number,
    key: string,
  ): void {
    const existing = body.appearanceVisuals.get(key);
    if (existing) {
      existing.dispose();
      body.appearanceVisuals.delete(key);
    }
    const vertex = body.data.vertices[vertexIndex];
    if (!vertex) return;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array(vertex.point), 3),
    );
    const material = this.vertexMaterial.clone();
    material.color.set(color);
    material.opacity = opacity;
    material.transparent = opacity < 1;
    material.clippingPlanes = this.clipPlanesForBody(body.id);
    const points = new THREE.Points(geometry, material);
    points.renderOrder = 4;
    body.appearanceGroup.add(points);
    body.appearanceVisuals.set(key, {
      object: points,
      dispose: () => {
        body.appearanceGroup.remove(points);
        geometry.dispose();
        material.dispose();
      },
    });
  }

  /** Drop every per-element override of one body (node appearance wins). */
  private clearBodyAppearance(body: BodyRecord): void {
    this.clearFaceAppearance(body);
    for (const visual of body.appearanceVisuals.values()) visual.dispose();
    body.appearanceVisuals.clear();
    for (const [key, entry] of [...this.pickAppearances]) {
      if (entry.bodyId === body.id) this.pickAppearances.delete(key);
    }
    this.resetBodyEdgeAppearance(body);
  }

  /** Restore the node/palette edge look after a body override is dropped. */
  private resetBodyEdgeAppearance(body: BodyRecord): void {
    const color =
      body.data.faces.length === 0
        ? body.color
        : `#${this.palette.edge.toString(16).padStart(6, '0')}`;
    body.edgeMaterial.color.set(color);
    body.edgeMaterial.opacity = this.palette.edgeOpacity * body.opacity;
  }

  /** Centre of the currently visible model, used to place standard planes. */
  getSceneCenter(): Vec3 {
    const bounds = this.computeBounds(true);
    if (!bounds) return [0, 0, 0];
    return [bounds.center.x, bounds.center.y, bounds.center.z];
  }

  private applyClipping(): void {
    for (const bodyId of this.bodies.keys()) this.applyClippingToBody(bodyId);
    // Shared hover/selection/marker materials have no per-body copy; apply
    // the global planes so outlines and handles do not survive the cut.
    const globalPlanes =
      this.globalClipSpecs.length > 0 ? clipPlanesOf(this.globalClipSpecs) : null;
    for (const material of [
      this.vertexMaterial,
      this.hoverFaceMaterial,
      this.selectionFaceMaterial,
      this.hoverBodyMaterial,
      this.selectionBodyMaterial,
      this.hoverEdgeMaterial,
      this.selectionEdgeMaterial,
      this.hoverBodyEdgeMaterial,
      this.selectionBodyEdgeMaterial,
    ]) {
      material.clippingPlanes = globalPlanes;
      material.needsUpdate = true;
    }
    for (const id of this.referenceScenes.keys()) this.applyReferenceClipRange(id);
  }

  /**
   * Rebuild the material clipping planes of one body. Global and node planes
   * are both half-space cuts; three.js discards the negative side of each
   * plane, so reversing a spec flips its normal.
   */
  private clipPlanesForBody(bodyId: string): THREE.Plane[] | null {
    const specs = [
      ...this.globalClipSpecs,
      ...(this.bodyClipSpecs.get(bodyId) ?? []),
    ];
    return specs.length > 0 ? clipPlanesOf(specs) : null;
  }

  private applyClippingToBody(bodyId: string): void {
    const body = this.bodies.get(bodyId);
    if (!body) return;
    const planes = this.clipPlanesForBody(bodyId);
    const apply = (material: THREE.Material | THREE.Material[] | undefined): void => {
      if (!material) return;
      if (Array.isArray(material)) {
        material.forEach(apply);
        return;
      }
      const target = material as THREE.Material & {
        clippingPlanes?: THREE.Plane[] | null;
      };
      target.clippingPlanes = planes;
      target.needsUpdate = true;
    };
    apply(body.material);
    apply(body.edgeMaterial);
    if (body.triangleMaterial) apply(body.triangleMaterial);
    for (const material of body.faceOverrides.values()) apply(material);
    body.appearanceGroup.traverse((object) => {
      const material = (object as THREE.Mesh).material;
      if (material) apply(material);
    });
  }

  // ---------- stencil section caps ----------

  private rebuildAllSectionCaps(): void {
    for (const body of this.bodies.values()) this.rebuildSectionCaps(body);
  }

  private clearSectionCaps(body: BodyRecord): void {
    for (const child of [...body.sectionGroup.children]) {
      body.sectionGroup.remove(child);
      if (child instanceof THREE.Mesh) {
        if (child.geometry !== body.mesh.geometry) child.geometry.dispose();
        const material = child.material;
        if (Array.isArray(material)) material.forEach((entry) => entry.dispose());
        else material.dispose();
      }
    }
    body.sectionCapMaterials = [];
  }

  /**
   * Rebuild the stencil/cap pass for a body.
   *
   * A clipped solid otherwise looks hollow because clipping only discards
   * fragments. For every active half-space plane the body's clipped back and
   * front faces are counted into the stencil, then a large quad lying on the
   * plane is drawn where the stencil is non-zero. The quad is itself clipped by
   * the other planes, so multi-plane cuts get overlapping caps. Each cap clears
   * the stencil after rendering; per-body render-order ranges keep passes from
   * interleaving.
   */
  private rebuildSectionCaps(body: BodyRecord): void {
    this.clearSectionCaps(body);
    if (body.data.faces.length === 0) return;
    const specs = [
      ...this.globalClipSpecs,
      ...(this.bodyClipSpecs.get(body.id) ?? []),
    ];
    if (specs.length === 0) return;
    const planes = clipPlanesOf(specs);
    const size = Math.max(
      1,
      Math.hypot(
        body.data.info.max[0] - body.data.info.min[0],
        body.data.info.max[1] - body.data.info.min[1],
        body.data.info.max[2] - body.data.info.min[2],
      ) * 1.8,
    );
    const bodyCenter = new THREE.Vector3(...body.data.info.center);
    const capColor = body.color;
    specs.forEach((spec, index) => {
      const plane = planes[index];
      const keptNormal = new THREE.Vector3(...spec.normal).normalize();
      if (spec.reversed) keptNormal.negate();
      const origin = new THREE.Vector3(...spec.origin);
      const offset = keptNormal.dot(bodyCenter.clone().sub(origin));
      const capCenter = bodyCenter.clone().addScaledVector(keptNormal, -offset);
      const order = body.sectionOrderBase + index * 3;

      const stencilBase = {
        colorWrite: false,
        depthWrite: false,
        depthTest: false,
        stencilWrite: true,
        stencilFunc: THREE.AlwaysStencilFunc,
        clippingPlanes: planes,
      };
      const backMaterial = new THREE.MeshBasicMaterial({
        ...stencilBase,
        side: THREE.BackSide,
        stencilFail: THREE.IncrementWrapStencilOp,
        stencilZFail: THREE.IncrementWrapStencilOp,
        stencilZPass: THREE.IncrementWrapStencilOp,
      });
      const frontMaterial = new THREE.MeshBasicMaterial({
        ...stencilBase,
        side: THREE.FrontSide,
        stencilFail: THREE.DecrementWrapStencilOp,
        stencilZFail: THREE.DecrementWrapStencilOp,
        stencilZPass: THREE.DecrementWrapStencilOp,
      });
      const backFaces = new THREE.Mesh(body.mesh.geometry, backMaterial);
      backFaces.renderOrder = order;
      const frontFaces = new THREE.Mesh(body.mesh.geometry, frontMaterial);
      frontFaces.renderOrder = order + 1;

      const capGeometry = new THREE.PlaneGeometry(size, size);
      const capMaterial = new THREE.MeshStandardMaterial({
        color: capColor,
        roughness: this.palette.bodyRoughness,
        metalness: this.palette.bodyMetalness,
        side: THREE.DoubleSide,
        clippingPlanes: planes.filter((candidate) => candidate !== plane),
        stencilWrite: true,
        stencilRef: 0,
        stencilFunc: THREE.NotEqualStencilFunc,
        stencilFail: THREE.ReplaceStencilOp,
        stencilZFail: THREE.ReplaceStencilOp,
        stencilZPass: THREE.ReplaceStencilOp,
      });
      const cap = new THREE.Mesh(capGeometry, capMaterial);
      cap.position.copy(capCenter);
      cap.quaternion.setFromUnitVectors(
        new THREE.Vector3(0, 0, 1),
        keptNormal,
      );
      cap.renderOrder = order + 2;
      cap.onAfterRender = (renderer) => {
        renderer.clearStencil();
      };

      body.sectionGroup.add(backFaces, frontFaces, cap);
      body.sectionCapMaterials.push(capMaterial);
    });
  }

  /**
   * Arm the one-shot zoom-window gesture: the next left drag draws a rectangle
   * and zooms the camera so that rectangle fills the view. Arming again while
   * active cancels it; finishing a zoom also disarms it.
   */
  setZoomWindowMode(active: boolean): void {
    if (this.zoomWindowMode === active) return;
    this.zoomWindowMode = active;
    this.canvas.classList.toggle('is-zoom-window', active);
    if (active) this.clearHover(true);
    else this.cancelBoxSelect();
    this.callbacks.onZoomWindowChange?.(active);
  }

  isZoomWindowMode(): boolean {
    return this.zoomWindowMode;
  }

  setView(name: ViewName): void {
    const direction = new THREE.Vector3(...VIEW_DIRECTIONS[name]).normalize();
    const up = new THREE.Vector3(...VIEW_UPS[name]);
    this.startTween(this.controls.target.clone(), this.camera.zoom, direction, up, 440);
    this.callbacks.onViewChange(name);
  }

  /**
   * Roll the current view ±90° around the axis pointing out of the screen.
   *
   * The camera keeps its position (and therefore the view direction and
   * zoom); only the up vector turns. `direction = -1` rotates counter-clockwise
   * as seen by the viewer (left), `+1` clockwise (right). For the FRONT view
   * this rotates around the FRONT plane's normal exactly as expected.
   */
  rotateViewQuarter(direction: 1 | -1): void {
    const outward = this.camera.position
      .clone()
      .sub(this.controls.target)
      .normalize();
    const up = new THREE.Vector3()
      .setFromMatrixColumn(this.camera.matrixWorld, 1)
      .normalize();
    if (up.lengthSq() < 1e-8) up.copy(this.camera.up).normalize();
    // Positive rotation around the outward axis appears counter-clockwise
    // from the viewer, hence the sign flip for the left button (-1).
    const rotation = new THREE.Quaternion().setFromAxisAngle(
      outward,
      (-direction * Math.PI) / 2,
    );
    const toUp = up.applyQuaternion(rotation).normalize();
    this.startTween(
      this.controls.target.clone(),
      this.camera.zoom,
      outward,
      toUp,
      320,
    );
    this.callbacks.onViewChange(null);
  }

  /** Aim at any direction, including the 45° edge and corner axonometric views. */
  setViewDirection(direction: Vec3, up?: Vec3): void {
    const dir = new THREE.Vector3(...direction).normalize();
    const upVector = up
      ? new THREE.Vector3(...up).normalize()
      : Math.abs(dir.z) > 0.999
        ? new THREE.Vector3(0, dir.z > 0 ? 1 : -1, 0)
        : new THREE.Vector3(0, 0, 1);
    this.startTween(this.controls.target.clone(), this.camera.zoom, dir, upVector, 440);
    this.callbacks.onViewChange(null);
  }

  setGridVisible(visible: boolean): void {
    this.gridVisible = visible;
    if (this.grid) this.grid.visible = visible;
  }

  /**
   * Render the reverse side of a surface with the same material as the front.
   * Off (the default) keeps front-face culling, so an open shell reads as a
   * shaded face from one side and only its edge lines from the other.
   */
  setBackfaceColored(enabled: boolean): void {
    this.backfaceColored = enabled;
    const side = enabled ? THREE.DoubleSide : THREE.FrontSide;
    for (const record of this.bodies.values()) {
      record.material.side = side;
      record.material.needsUpdate = true;
      for (const material of record.faceOverrides.values()) {
        material.side = side;
        material.needsUpdate = true;
      }
    }
  }

  getBackfaceColored(): boolean {
    return this.backfaceColored;
  }

  /** Capture the exact camera pose (used before entering the sketch view). */
  getCameraPose(): CameraPose {
    return {
      position: [this.camera.position.x, this.camera.position.y, this.camera.position.z],
      up: [this.camera.up.x, this.camera.up.y, this.camera.up.z],
      target: [this.controls.target.x, this.controls.target.y, this.controls.target.z],
      zoom: this.camera.zoom,
    };
  }

  /** Restore a pose captured with `getCameraPose()`, cancelling any tween. */
  setCameraPose(pose: CameraPose): void {
    // A view tween started when entering a modal view (e.g. sketch mode) keeps
    // the navigation controls disabled; restoring a pose must cancel it and
    // re-enable interaction.
    this.cancelTween();
    this.tween = null;
    this.controls.enabled = true;
    this.camera.position.set(...pose.position);
    this.camera.up.set(...pose.up);
    this.controls.target.set(...pose.target);
    this.camera.zoom = pose.zoom;
    this.camera.lookAt(this.controls.target);
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();
    this.callbacks.onViewChange(null);
  }

  /**
   * Adaptive display range for the current scene: the grid extent, the
   * allowable zoom range, the camera distance used by fitting and the clip
   * planes all follow the model size, so very large models stay fully visible.
   */
  getDisplayRange(): {
    radius: number;
    gridExtent: number;
    gridDivisions: number;
    minZoom: number;
    maxZoom: number;
    near: number;
    far: number;
    distance: number;
    zoom: number;
  } {
    return {
      radius: this.sceneRadius,
      gridExtent: this.gridExtent,
      gridDivisions: GRID_DIVISIONS,
      minZoom: this.controls.minZoom,
      maxZoom: this.controls.maxZoom,
      near: this.camera.near,
      far: this.camera.far,
      distance: this.camera.position.distanceTo(this.controls.target),
      zoom: this.camera.zoom,
    };
  }

  /**
   * Render detached body meshes without touching the CAD client or the tree.
   *
   * The meshes are added to the viewer for the synchronous capture, then
   * removed and the normal scene is rendered again. This is how `pm_snapshot`
   * produces images without creating a geometry-tree node.
   */
  captureDetachedBodies(
    bodies: readonly DetachedBodyCapture[],
    options: ModelCaptureOptions,
  ): ModelViewImage[] | null {
    const added: string[] = [];
    try {
      for (const item of bodies) {
        let mesh = item.mesh;
        if (this.bodies.has(mesh.info.id)) {
          let attempt = 0;
          let id = mesh.info.id;
          do {
            attempt += 1;
            id = `${mesh.info.id}-detached-${attempt}`;
          } while (this.bodies.has(id));
          mesh = { ...mesh, info: { ...mesh.info, id } };
        }
        this.addBody(mesh);
        added.push(mesh.info.id);
        if (item.color) this.setBodyColor(mesh.info.id, item.color);
        if (item.opacity !== undefined) {
          this.setBodyOpacity(mesh.info.id, item.opacity);
        }
      }
      return this.captureModelViews({ ...options, bodyIds: added });
    } finally {
      for (const id of added) this.removeBody(id, false);
      // `captureModelViews` restores and renders the full scene including
      // these temporary bodies; render once more after removing them so a
      // preserved drawing buffer cannot flash them after the call returns.
      this.renderer.render(this.scene, this.camera);
    }
  }

  /**
   * Render UI-free square images of a subset of bodies from several views.
   *
   * Used by the snapshot toolbar and the assistant's model-reference images.
   * The main viewport, camera, display mode, helper visibility and node
   * visibility are captured and restored synchronously, so the user never sees
   * an intermediate frame. Geometry is always rendered shaded with B-Rep edges
   * regardless of the current display mode, matching an offline render.
   */
  captureModelViews(options: ModelCaptureOptions): ModelViewImage[] | null {
    const wanted = new Set(options.bodyIds);
    const included = [...this.bodies.values()].filter(
      (body) =>
        wanted.has(body.id) &&
        body.data.faces.length + body.data.edges.length + body.data.vertices.length > 0,
    );
    const explicitReferenceIds =
      options.referenceSceneIds !== undefined
        ? new Set(options.referenceSceneIds)
        : null;
    const includedReferences: Array<{
      id: string;
      scene: ThreeReferenceScene;
      bounds: { min: THREE.Vector3; max: THREE.Vector3 };
    }> = [];
    for (const [id, scene] of this.referenceScenes) {
      const include = explicitReferenceIds
        ? explicitReferenceIds.has(id)
        : options.includeVisibleReferenceScenes === true && scene.group.visible;
      if (!include) continue;
      const bounds = scene.computeBounds();
      if (bounds) includedReferences.push({ id, scene, bounds });
    }
    if (included.length === 0 && includedReferences.length === 0) return null;
    const includedReferenceIds = new Set(includedReferences.map((entry) => entry.id));

    const size = Math.max(128, Math.round(options.size ?? 1024));
    const background = options.background ?? '#f2f5fa';
    const labelColor = options.labelColor ?? '#475569';
    const camera = this.camera;
    const controls = this.controls;
    const renderer = this.renderer;
    const canvas = renderer.domElement;
    const clientWidth = canvas.clientWidth || size;
    const clientHeight = canvas.clientHeight || size;

    const savedCamera = {
      position: camera.position.clone(),
      quaternion: camera.quaternion.clone(),
      up: camera.up.clone(),
      zoom: camera.zoom,
      near: camera.near,
      far: camera.far,
      left: camera.left,
      right: camera.right,
      top: camera.top,
      bottom: camera.bottom,
      target: controls.target.clone(),
      controlsEnabled: controls.enabled,
    };
    const savedMode = this.renderMode;
    const savedGroupVisibility = new Map<string, boolean>();
    for (const body of this.bodies.values()) {
      savedGroupVisibility.set(body.id, body.group.visible);
    }
    const savedSelectionVisibility = [...this.selectionVisuals.values()].map(
      (visual) => [visual, visual.object.visible] as const,
    );
    const savedReferenceSelectionVisibility = [
      ...this.referenceSelectionVisuals.values(),
    ].map((visual) => [visual, visual.object.visible] as const);
    const hoverVisible = this.hoverVisual?.object.visible ?? false;
    const referenceHoverVisible = this.referenceHoverVisual?.object.visible ?? false;
    const savedGrid = this.grid?.visible ?? false;
    const savedReferencePlanes = this.referencePlanes.visible;
    const savedOriginAxes = this.originAxes.visible;
    const savedReferenceLabels = this.referenceLabels.visible;
    const savedReferenceVisibility = new Map<string, boolean>();
    for (const [id, scene] of this.referenceScenes) {
      savedReferenceVisibility.set(id, scene.group.visible);
    }

    const min = new THREE.Vector3(Infinity, Infinity, Infinity);
    const max = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
    for (const body of included) {
      min.min(new THREE.Vector3(...body.data.info.min));
      max.max(new THREE.Vector3(...body.data.info.max));
    }
    for (const entry of includedReferences) {
      min.min(entry.bounds.min);
      max.max(entry.bounds.max);
    }
    const center = min.clone().add(max).multiplyScalar(0.5);
    const radius = Math.max(max.clone().sub(min).length() / 2, 1e-3);
    const distance = Math.max(CAMERA_DISTANCE, radius * 2.5 + 100);
    const halfFrustum = BASE_FRUSTUM_HEIGHT / 2;
    const corners = [
      min,
      new THREE.Vector3(min.x, min.y, max.z),
      new THREE.Vector3(min.x, max.y, min.z),
      new THREE.Vector3(min.x, max.y, max.z),
      new THREE.Vector3(max.x, min.y, min.z),
      new THREE.Vector3(max.x, min.y, max.z),
      new THREE.Vector3(max.x, max.y, min.z),
      max,
    ];
    const viewFrames = options.views.map((entry) => {
      const direction = new THREE.Vector3(...VIEW_DIRECTIONS[entry.view]).normalize();
      const up = new THREE.Vector3(...VIEW_UPS[entry.view]);
      const forward = direction.clone().negate();
      const right = new THREE.Vector3().crossVectors(forward, up).normalize();
      const viewUp = new THREE.Vector3().crossVectors(right, forward).normalize();
      let maxX = 0;
      let maxY = 0;
      for (const corner of corners) {
        const offset = corner.clone().sub(center);
        maxX = Math.max(maxX, Math.abs(offset.dot(right)));
        maxY = Math.max(maxY, Math.abs(offset.dot(viewUp)));
      }
      return {
        entry,
        direction,
        up,
        extent: Math.max(maxX, maxY, 1e-6),
      };
    });
    // A comparison grid uses the largest projected extent of all views for
    // every tile, so a front view and a top view share one scale.
    const sharedFitHalf =
      Math.max(0, ...viewFrames.map((frame) => frame.extent)) * 1.12;

    const results: ModelViewImage[] = [];
    try {
      this.renderMode = 'solid';
      this.applyRenderMode();
      for (const body of this.bodies.values()) {
        body.group.visible = wanted.has(body.id);
      }
      for (const visual of this.selectionVisuals.values()) visual.object.visible = false;
      if (this.hoverVisual) this.hoverVisual.object.visible = false;
      for (const visual of this.referenceSelectionVisuals.values()) {
        visual.object.visible = false;
      }
      if (this.referenceHoverVisual) this.referenceHoverVisual.object.visible = false;
      if (this.grid) this.grid.visible = false;
      this.referencePlanes.visible = false;
      this.originAxes.visible = false;
      this.referenceLabels.visible = false;
      for (const [id, scene] of this.referenceScenes) {
        scene.group.visible = includedReferenceIds.has(id);
      }
      // Vertex handles are picking overlays, not part of the rendered model. A
// body made only of isolated points has no other representation, so keep its
// standalone point markers visible.
      for (const body of this.bodies.values()) {
        body.vertexPoints.visible = false;
        body.standalonePoints.visible =
          body.data.faces.length === 0 &&
          body.data.edges.length === 0 &&
          body.data.vertices.length > 0;
      }

      renderer.setSize(size, size, false);
      for (const material of this.lineMaterials) material.resolution.set(size, size);
      camera.left = -halfFrustum;
      camera.right = halfFrustum;
      camera.top = halfFrustum;
      camera.bottom = -halfFrustum;
      camera.near = Math.max(0.05, distance - radius * 2.5);
      camera.far = Math.max(camera.near + radius * 2, distance + radius * 3 + GRID_SIZE);
      controls.target.copy(center);
      camera.updateProjectionMatrix();
      camera.updateMatrixWorld();

      for (const frame of viewFrames) {
        const { entry, direction, up } = frame;
        // Fit the projected bounding box of this view instead of the 3D
        // bounding sphere: a flat plate seen from the front fills its tile
        // instead of leaving the depth direction as wasted margin. With
        // `sharedScale`, every view uses the largest projected extent so all
        // tiles keep the same zoom for size comparison.
        const fitHalf = options.sharedScale
          ? Math.max(sharedFitHalf, 1e-6)
          : frame.extent * 1.12;
        camera.up.copy(up);
        camera.position.copy(center).addScaledVector(direction, distance);
        camera.zoom = halfFrustum / fitHalf;
        camera.lookAt(center);
        camera.updateProjectionMatrix();
        camera.updateMatrixWorld();
        renderer.render(this.scene, camera);

        const tile = document.createElement('canvas');
        tile.width = size;
        tile.height = size;
        const context = tile.getContext('2d');
        if (!context) continue;
        context.fillStyle = background;
        context.fillRect(0, 0, size, size);
        context.drawImage(
          canvas,
          0,
          0,
          canvas.width,
          canvas.height,
          0,
          0,
          size,
          size,
        );
        if (options.showLabels && entry.label) {
          const font = Math.max(14, Math.round(size * 0.028));
          context.font = `600 ${font}px system-ui, -apple-system, "Segoe UI", sans-serif`;
          context.textBaseline = 'bottom';
          context.fillStyle = labelColor;
          context.globalAlpha = 0.82;
          context.fillText(entry.label, Math.round(size * 0.035), size - Math.round(size * 0.03));
        }
        results.push({
          view: entry.view,
          label: entry.label,
          dataUrl: tile.toDataURL('image/png'),
        });
      }
    } finally {
      renderer.setSize(clientWidth, clientHeight, false);
      this.renderMode = savedMode;
      this.applyRenderMode();
      for (const body of this.bodies.values()) {
        const visible = savedGroupVisibility.get(body.id);
        if (visible !== undefined) body.group.visible = visible;
      }
      for (const [visual, visible] of savedSelectionVisibility) {
        visual.object.visible = visible;
      }
      for (const [visual, visible] of savedReferenceSelectionVisibility) {
        visual.object.visible = visible;
      }
      if (this.hoverVisual) this.hoverVisual.object.visible = hoverVisible;
      if (this.referenceHoverVisual) {
        this.referenceHoverVisual.object.visible = referenceHoverVisible;
      }
      if (this.grid) this.grid.visible = savedGrid;
      this.referencePlanes.visible = savedReferencePlanes;
      this.originAxes.visible = savedOriginAxes;
      this.referenceLabels.visible = savedReferenceLabels;
      for (const [id, scene] of this.referenceScenes) {
        const visible = savedReferenceVisibility.get(id);
        if (visible !== undefined) scene.group.visible = visible;
      }
      this.updateVertexVisibility();
      camera.position.copy(savedCamera.position);
      camera.quaternion.copy(savedCamera.quaternion);
      camera.up.copy(savedCamera.up);
      camera.zoom = savedCamera.zoom;
      camera.near = savedCamera.near;
      camera.far = savedCamera.far;
      camera.left = savedCamera.left;
      camera.right = savedCamera.right;
      camera.top = savedCamera.top;
      camera.bottom = savedCamera.bottom;
      controls.target.copy(savedCamera.target);
      controls.enabled = savedCamera.controlsEnabled;
      camera.updateProjectionMatrix();
      camera.updateMatrixWorld();
      for (const material of this.lineMaterials) {
        material.resolution.set(clientWidth, clientHeight);
      }
      renderer.render(this.scene, camera);
    }
    return results.length > 0 ? results : null;
  }

  /**
   * Recompute the adaptive display range from the current bodies without
   * changing the camera direction or target. Called after the scene changes
   * and by `fit()`.
   */
  refreshRange(): void {
    const bounds = this.computeBounds() ?? {
      center: new THREE.Vector3(0, 0, 25),
      size: new THREE.Vector3(110, 110, 50),
    };
    const radius = Math.max(bounds.size.length() / 2, 1);
    this.sceneRadius = radius;
    this.updateGrid(radius, bounds.center);
    this.updateReferenceScale(radius);
    this.controls.minZoom = Math.min(0.03, BASE_FRUSTUM_HEIGHT / (radius * 40));
    // Tiny models (for example normalised assemblies under 1 unit) need a far
    // deeper zoom than the fixed range allowed. Base the limit on what is
    // visible so hiding a large part lets a small one zoom in properly, and
    // keep at least 60x past the zoom Fit View would choose.
    const visible = this.computeBounds(true) ?? bounds;
    const zoomRadius = Math.max(visible.size.length() / 2, 1e-3);
    const fitZoom = BASE_FRUSTUM_HEIGHT / (zoomRadius * 2 * 1.3);
    this.controls.maxZoom = Math.max(90, fitZoom * 60);
    this.applyClipRange(this.camera.position.distanceTo(this.controls.target), radius);
  }

  /**
   * Frame the scene. Only visible bodies are considered, so hidden objects no
   * longer pull the model out of frame; when every body is hidden the camera
   * stays put.
   */
  fit(animate = true): void {
    this.refreshRange();
    const bounds = this.computeBounds(true);
    if (!bounds) return;
    const aspect =
      (this.camera.right - this.camera.left) / (this.camera.top - this.camera.bottom);
    const radius = Math.max(bounds.size.length() / 2, 1e-3);
    const desiredHeight = Math.max((radius * 2 * 1.3) / aspect, radius * 2 * 1.3);
    const zoom = clamp(
      BASE_FRUSTUM_HEIGHT / desiredHeight,
      this.controls.minZoom,
      this.controls.maxZoom,
    );
    const distance = this.cameraDistance(radius);
    const direction = this.camera.position
      .clone()
      .sub(this.controls.target)
      .normalize();
    const up = this.camera.up.clone();
    this.applyClipRange(distance, this.sceneRadius);

    if (!animate) {
      this.controls.target.copy(bounds.center);
      this.camera.zoom = zoom;
      this.camera.position.copy(bounds.center).addScaledVector(direction, distance);
      this.camera.lookAt(bounds.center);
      this.camera.updateProjectionMatrix();
      this.controls.update();
      return;
    }
    this.startTween(bounds.center, zoom, direction, up, 400, distance);
  }

  getStats(): SceneStats {
    let faces = 0;
    let edges = 0;
    let vertices = 0;
    for (const body of this.bodies.values()) {
      faces += body.data.faces.length;
      edges += body.data.edges.length;
      vertices += body.data.vertices.length;
    }
    return { bodies: this.bodies.size, faces, edges, vertices };
  }

  getBodyInfo(bodyId: string) {
    return this.bodies.get(bodyId)?.data.info ?? null;
  }

  dispose(): void {
    cancelAnimationFrame(this.frameId);
    this.resizeObserver.disconnect();
    this.unbindEvents();
    this.cancelBoxSelect();
    this.selectionBox.remove();
    for (const visual of this.referenceSelectionVisuals.values()) visual.dispose();
    this.referenceSelectionVisuals.clear();
    this.disposeReferenceHoverVisual();
    this.referenceBoxGeometry.dispose();
    this.referenceSelectionMaterial.dispose();
    this.referenceHoverMaterial.dispose();
    for (const reference of this.referenceScenes.values()) reference.dispose();
    this.referenceScenes.clear();
    this.referenceClipSpecs.clear();
    this.viewCube.dispose();
    this.axisGizmo.dispose();
    this.renderer.dispose();
  }

  /** Choose a grid extent that stays proportional to the model size. */
  private updateGrid(radius: number, center: THREE.Vector3): void {
    this.gridCenter.copy(center);
    const extent = niceGridExtent(radius * 2.5);
    if (this.grid && extent === this.gridExtent) {
      this.grid.position.set(center.x, center.y, -0.01);
      return;
    }
    this.gridExtent = extent;
    this.buildGrid();
  }

  private applyClipRange(distance: number, radius: number): void {
    const near = Math.max(0.05, Math.min(distance - radius * 2.5, distance * 0.25));
    const far = Math.max(
      distance + radius * 3 + this.gridExtent * 2,
      near + radius * 2,
    );
    if (this.camera.near === near && this.camera.far === far) return;
    this.camera.near = near;
    this.camera.far = far;
    this.camera.updateProjectionMatrix();
  }

  private cameraDistance(radius: number): number {
    return Math.max(CAMERA_DISTANCE, radius * 2.5 + 100);
  }

  private buildGrid(): void {
    if (this.grid) {
      this.scene.remove(this.grid);
      this.grid.geometry.dispose();
      const material = this.grid.material as THREE.Material;
      material.dispose();
    }
    const p = this.palette;
    const grid = new THREE.GridHelper(
      this.gridExtent,
      GRID_DIVISIONS,
      p.gridCenter,
      p.grid,
    );
    grid.rotation.x = Math.PI / 2;
    grid.position.set(this.gridCenter.x, this.gridCenter.y, -0.01);
    const material = grid.material as THREE.LineBasicMaterial;
    material.transparent = true;
    material.opacity = p.gridOpacity;
    material.depthWrite = false;
    grid.renderOrder = -1;
    grid.visible = this.gridVisible;
    this.grid = grid;
    this.scene.add(grid);
  }

  // ---------- reference planes and origin triad ----------

  private buildReferenceHelpers(): void {
    const planes: Array<{
      name: string;
      color: number;
      rotation: THREE.Euler;
    }> = [
      { name: 'XY', color: 0x4a7bd9, rotation: new THREE.Euler(0, 0, 0) },
      { name: 'XZ', color: 0x4caf50, rotation: new THREE.Euler(-Math.PI / 2, 0, 0) },
      { name: 'YZ', color: 0xd94a4a, rotation: new THREE.Euler(0, Math.PI / 2, 0) },
    ];
    for (const plane of planes) {
      const geometry = new THREE.PlaneGeometry(1, 1);
      const mesh = new THREE.Mesh(
        geometry,
        new THREE.MeshBasicMaterial({
          color: plane.color,
          transparent: true,
          opacity: 0.055,
          side: THREE.DoubleSide,
          depthWrite: false,
        }),
      );
      mesh.rotation.copy(plane.rotation);
      mesh.renderOrder = -2;
      const edges = new THREE.LineSegments(
        new THREE.EdgesGeometry(geometry),
        new THREE.LineBasicMaterial({
          color: plane.color,
          transparent: true,
          opacity: 0.26,
          depthWrite: false,
        }),
      );
      edges.rotation.copy(plane.rotation);
      edges.renderOrder = -2;
      this.referencePlanes.add(mesh, edges);
    }
    this.referencePlanes.visible = this.referencePlanesVisible;
    this.scene.add(this.referencePlanes);

    const axes: Array<{ label: string; direction: THREE.Vector3; color: number }> = [
      { label: 'X', direction: new THREE.Vector3(1, 0, 0), color: 0xd94a4a },
      { label: 'Y', direction: new THREE.Vector3(0, 1, 0), color: 0x4caf50 },
      { label: 'Z', direction: new THREE.Vector3(0, 0, 1), color: 0x4a7bd9 },
    ];
    for (const axis of axes) {
      const arrow = new THREE.ArrowHelper(
        axis.direction.clone(),
        new THREE.Vector3(0, 0, 0),
        60,
        axis.color,
        12,
        6,
      );
      this.originAxes.add(arrow);
      const sprite = this.textSprite(axis.label, axis.color);
      this.referenceLabels.add(sprite);
      this.axisLabelSprites.push({ sprite, direction: axis.direction });
    }
    this.originAxes.visible = this.originAxesVisible;
    this.scene.add(this.originAxes);
    this.scene.add(this.referenceLabels);
    this.updateReferenceScale(90);
  }

  private textSprite(text: string, color: number): THREE.Sprite {
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 128;
    const context = canvas.getContext('2d');
    if (context) {
      context.font = 'bold 68px system-ui, sans-serif';
      context.textAlign = 'center';
      context.textBaseline = 'middle';
      context.fillStyle = `#${color.toString(16).padStart(6, '0')}`;
      context.fillText(text, 64, 66);
    }
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    return new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: texture,
        transparent: true,
        depthTest: false,
        depthWrite: false,
      }),
    );
  }

  private updateReferenceScale(radius: number): void {
    const size = Math.min(6000, Math.max(80, radius * 1.8));
    this.referencePlanes.scale.setScalar(size);
    const axisScale = size / 120;
    this.originAxes.scale.setScalar(axisScale);
    const labelSize = Math.max(7, Math.min(30, size * 0.04));
    for (const entry of this.axisLabelSprites) {
      entry.sprite.position.copy(
        entry.direction.clone().multiplyScalar(60 * axisScale + labelSize * 0.7),
      );
      entry.sprite.scale.set(labelSize, labelSize, 1);
      entry.sprite.visible = this.originAxesVisible;
    }
  }

  setReferencePlanesVisible(visible: boolean): void {
    this.referencePlanesVisible = visible;
    this.referencePlanes.visible = visible;
  }

  isReferencePlanesVisible(): boolean {
    return this.referencePlanesVisible;
  }

  setOriginAxesVisible(visible: boolean): void {
    this.originAxesVisible = visible;
    this.originAxes.visible = visible;
    for (const entry of this.axisLabelSprites) entry.sprite.visible = visible;
  }

  isOriginAxesVisible(): boolean {
    return this.originAxesVisible;
  }

  setSectionCapsVisible(visible: boolean): void {
    this.sectionCapsVisible = visible;
    for (const body of this.bodies.values()) {
      const showSurface =
        body.data.faces.length > 0 && this.renderMode !== 'wireframe';
      body.sectionGroup.visible = visible && showSurface;
    }
  }

  isSectionCapsVisible(): boolean {
    return this.sectionCapsVisible;
  }

  private trackLineMaterial(material: LineMaterial): void {
    material.resolution.set(this.canvas.clientWidth || 1, this.canvas.clientHeight || 1);
    this.lineMaterials.add(material);
  }

  private addBody(body: BodyMesh): void {
    const bodyId = body.info.id;

    let vertexCount = 0;
    let triangleCount = 0;
    for (const face of body.faces) {
      vertexCount += face.positions.length / 3;
      triangleCount += face.indices.length / 3;
    }

    const positions = new Float32Array(vertexCount * 3);
    const normals = new Float32Array(vertexCount * 3);
    const indices = new Uint32Array(triangleCount * 3);
    const faceRanges: FaceRange[] = [];

    let vertexOffset = 0;
    let indexOffset = 0;
    let triangleOffset = 0;
    body.faces.forEach((face, faceIndex) => {
      positions.set(face.positions, vertexOffset * 3);
      normals.set(face.normals, vertexOffset * 3);
      for (let i = 0; i < face.indices.length; i += 1) {
        indices[indexOffset + i] = face.indices[i] + vertexOffset;
      }
      const faceTriangles = face.indices.length / 3;
      faceRanges.push({ start: triangleOffset, count: faceTriangles, index: faceIndex });
      vertexOffset += face.positions.length / 3;
      indexOffset += face.indices.length;
      triangleOffset += faceTriangles;
    });

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    geometry.setIndex(new THREE.BufferAttribute(indices, 1));
    const hasFaces = triangleCount > 0;
    if (hasFaces) {
      geometry.computeBoundingSphere();
      geometry.computeBoundingBox();
    } else {
      // Sketch bodies are wires: an empty position attribute would produce an
      // invalid bounding volume, so anchor it on the body centre instead.
      const center = new THREE.Vector3(...body.info.center);
      geometry.boundingSphere = new THREE.Sphere(center, 1);
      geometry.boundingBox = new THREE.Box3(
        center.clone().subScalar(1),
        center.clone().addScalar(1),
      );
    }

    const material = new THREE.MeshStandardMaterial({
      color: this.palette.body,
      roughness: this.palette.bodyRoughness,
      metalness: this.palette.bodyMetalness,
      envMapIntensity: 0.85,
      side: this.backfaceColored ? THREE.DoubleSide : THREE.FrontSide,
      // Push the shaded surface a hair behind the edge lines to avoid
      // z-fighting where edges lie exactly on the surface.
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
    });

    const mesh = new THREE.Mesh(geometry, material);
    mesh.visible = hasFaces && this.renderMode !== 'wireframe';
    mesh.userData.bodyId = bodyId;
    mesh.userData.faceRanges = faceRanges;

    const segments: number[] = [];
    for (const edge of body.edges) {
      segments.push(...polylineSegments(edge.points));
    }
    const baseEdgeGeometry = new LineSegmentsGeometry();
    baseEdgeGeometry.setPositions(segments);
    const edgeMaterial = this.edgeMaterial.clone();
    this.trackLineMaterial(edgeMaterial);
    const baseEdges = new LineSegments2(baseEdgeGeometry, edgeMaterial);
    baseEdges.renderOrder = 1;

    const vertexPositions = new Float32Array(body.vertices.length * 3);
    body.vertices.forEach((vertex, index) => {
      // Keep handles exactly on the topology point. The previous outward nudge
      // made them visibly miss line/point endpoints.
      vertexPositions[index * 3] = vertex.point[0];
      vertexPositions[index * 3 + 1] = vertex.point[1];
      vertexPositions[index * 3 + 2] = vertex.point[2];
    });
    const vertexGeometry = new THREE.BufferGeometry();
    vertexGeometry.setAttribute('position', new THREE.BufferAttribute(vertexPositions, 3));
    const vertexPoints = new THREE.Points(vertexGeometry, this.vertexMaterial);
    vertexPoints.renderOrder = 2;

    // Line endpoints already read as vertices; only isolated vertices need a
    // persistent marker so point-only sketches remain visible in face mode.
    const edgeEndpoints = new Set<string>();
    for (const edge of body.edges) {
      const start = edge.info.start;
      const end = edge.info.end;
      edgeEndpoints.add(endpointKey(start[0], start[1], start[2]));
      edgeEndpoints.add(endpointKey(end[0], end[1], end[2]));
    }
    const standalonePositions: number[] = [];
    for (const vertex of body.vertices) {
      if (
        edgeEndpoints.has(
          endpointKey(vertex.point[0], vertex.point[1], vertex.point[2]),
        )
      ) {
        continue;
      }
      standalonePositions.push(...vertex.point);
    }
    const standaloneGeometry = new THREE.BufferGeometry();
    standaloneGeometry.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array(standalonePositions), 3),
    );
    const standalonePoints = new THREE.Points(standaloneGeometry, this.vertexMaterial);
    standalonePoints.renderOrder = 2;

    const showVertices = this.pickMode === 'vertex' || this.pickMode === 'mixed';
    vertexPoints.visible = showVertices;
    standalonePoints.visible = !showVertices && standalonePositions.length > 0;

    const appearanceGroup = new THREE.Group();
    appearanceGroup.renderOrder = 3;
    const sectionGroup = new THREE.Group();

    const group = new THREE.Group();
    group.add(
      mesh,
      baseEdges,
      vertexPoints,
      standalonePoints,
      appearanceGroup,
      sectionGroup,
    );
    this.scene.add(group);

    this.bodySequence += 1;
    const record: BodyRecord = {
      id: bodyId,
      data: body,
      group,
      mesh,
      baseEdgeGeometry,
      baseEdges,
      triangleEdges: null,
      triangleMaterial: null,
      vertexPoints,
      standalonePoints,
      material,
      faceOverrides: new Map(),
      appearanceVisuals: new Map(),
      appearanceGroup,
      sectionGroup,
      sectionCapMaterials: [],
      sectionOrderBase: 1000 + this.bodySequence * 1000,
      edgeMaterial,
      color: `#${this.palette.body.toString(16).padStart(6, '0')}`,
      opacity: 1,
      visible: true,
    };
    this.bodies.set(bodyId, record);
    this.applyBodyRenderMode(record);
    this.applyClippingToBody(bodyId);
    this.rebuildSectionCaps(record);
  }

  /**
   * Per-body visibility for the active display mode.
   *
   * - `solid`     shaded surface + B-Rep edges
   * - `wireframe` B-Rep edges only
   * - `triangles` shaded surface + triangle edges, no B-Rep edges
   * - `no-edges`  shaded surface only (STL-like edge-free rendering)
   *
   * Bodies without faces (sketch wires and points) always keep their B-Rep
   * edges; hiding them would make the sketch disappear entirely.
   */
  private applyBodyRenderMode(body: BodyRecord): void {
    const hasFaces = body.data.faces.length > 0;
    body.material.wireframe = false;
    for (const material of body.faceOverrides.values()) material.wireframe = false;
    const showSurface = hasFaces && this.renderMode !== 'wireframe';
    body.mesh.visible = showSurface;
    const showTriangles = hasFaces && this.renderMode === 'triangles';
    if (showTriangles) {
      this.ensureTriangleEdges(body);
    }
    if (body.triangleEdges) body.triangleEdges.visible = showTriangles;
    body.baseEdges.visible =
      !hasFaces ||
      (this.renderMode !== 'triangles' && this.renderMode !== 'no-edges');
    body.sectionGroup.visible = this.sectionCapsVisible && showSurface;
  }

  /** Build (once) the triangle-edge overlay for a body. */
  private ensureTriangleEdges(body: BodyRecord): THREE.LineSegments {
    if (body.triangleEdges) return body.triangleEdges;
    const geometry = new THREE.WireframeGeometry(body.mesh.geometry);
    const material = new THREE.LineBasicMaterial({
      color: this.palette.edge,
      transparent: true,
      opacity: this.palette.edgeOpacity * body.opacity * 0.8,
      depthWrite: false,
    });
    material.clippingPlanes = this.clipPlanesForBody(body.id);
    const lines = new THREE.LineSegments(geometry, material);
    lines.renderOrder = 1;
    body.group.add(lines);
    body.triangleEdges = lines;
    body.triangleMaterial = material;
    return lines;
  }

  private removeBody(bodyId: string, emit = true): void {
    const body = this.bodies.get(bodyId);
    if (!body) return;

    if (this.hover?.bodyId === bodyId) this.clearHover(emit);
    const selectedKeys = this.selections
      .filter((pick) => pick.bodyId === bodyId)
      .map((pick) => pickKey(pick));
    if (selectedKeys.length > 0) {
      for (const key of selectedKeys) {
        this.selectionVisuals.get(key)?.dispose();
        this.selectionVisuals.delete(key);
      }
      this.selections = this.selections.filter((pick) => pick.bodyId !== bodyId);
      this.canvas.classList.toggle('has-selection', this.selections.length > 0);
      if (emit) this.callbacks.onSelect(this.selections, 'programmatic');
    }

    this.clearSectionCaps(body);
    this.scene.remove(body.group);
    body.mesh.geometry.dispose();
    body.material.dispose();
    for (const material of body.faceOverrides.values()) material.dispose();
    body.faceOverrides.clear();
    for (const visual of body.appearanceVisuals.values()) visual.dispose();
    body.appearanceVisuals.clear();
    body.baseEdgeGeometry.dispose();
    body.edgeMaterial.dispose();
    this.lineMaterials.delete(body.edgeMaterial);
    body.triangleEdges?.geometry.dispose();
    body.triangleMaterial?.dispose();
    body.vertexPoints.geometry.dispose();
    body.standalonePoints.geometry.dispose();
    this.bodies.delete(bodyId);
    this.bodyClipSpecs.delete(bodyId);
  }

  private updateVertexVisibility(): void {
    const showVertices = this.pickMode === 'vertex' || this.pickMode === 'mixed';
    for (const body of this.bodies.values()) {
      const standalone = body.standalonePoints.geometry.getAttribute('position');
      body.vertexPoints.visible = showVertices;
      body.standalonePoints.visible =
        !showVertices && Boolean(standalone && standalone.count > 0);
    }
  }

  private applyRenderMode(): void {
    for (const body of this.bodies.values()) this.applyBodyRenderMode(body);
    for (const reference of this.referenceScenes.values()) {
      reference.setDisplayMode(this.renderMode);
    }
  }

  /** Combined overlay geometry for a subset of a body's faces (used by shells). */
  private faceOverlayGeometry(
    body: BodyRecord,
    faceIndices: number[],
  ): THREE.BufferGeometry | null {
    let vertexCount = 0;
    let indexCount = 0;
    for (const faceIndex of faceIndices) {
      const face = body.data.faces[faceIndex];
      if (!face) continue;
      vertexCount += face.positions.length / 3;
      indexCount += face.indices.length;
    }
    if (vertexCount === 0 || indexCount === 0) return null;

    const positions = new Float32Array(vertexCount * 3);
    const indices = new Uint32Array(indexCount);
    let vertexOffset = 0;
    let indexOffset = 0;
    for (const faceIndex of faceIndices) {
      const face = body.data.faces[faceIndex];
      if (!face) continue;
      positions.set(face.positions, vertexOffset * 3);
      for (let i = 0; i < face.indices.length; i += 1) {
        indices[indexOffset + i] = face.indices[i] + vertexOffset;
      }
      vertexOffset += face.positions.length / 3;
      indexOffset += face.indices.length;
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setIndex(new THREE.BufferAttribute(indices, 1));
    geometry.computeBoundingSphere();
    return geometry;
  }

  private createVisual(pick: PickResult, kind: 'hover' | 'selection'): Visual | null {
    const body = this.bodies.get(pick.bodyId);
    if (!body) return null;
    const selection = kind === 'selection';

    if (pick.mode === 'face') {
      const face = body.data.faces[pick.faceIndex];
      if (!face) return null;
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(face.positions, 3));
      geometry.setAttribute('normal', new THREE.BufferAttribute(face.normals, 3));
      geometry.setIndex(new THREE.BufferAttribute(face.indices, 1));
      const mesh = new THREE.Mesh(
        geometry,
        selection ? this.selectionFaceMaterial : this.hoverFaceMaterial,
      );
      mesh.renderOrder = 4;
      this.scene.add(mesh);
      return {
        object: mesh,
        dispose: () => {
          this.scene.remove(mesh);
          geometry.dispose();
        },
      };
    }

    if (pick.mode === 'edge') {
      const edge: MeshEdge | undefined = body.data.edges[pick.edgeIndex];
      if (!edge) return null;
      const geometry = new LineSegmentsGeometry();
      geometry.setPositions(polylineSegments(edge.points));
      const line = new LineSegments2(
        geometry,
        selection ? this.selectionEdgeMaterial : this.hoverEdgeMaterial,
      );
      line.renderOrder = 6;
      this.scene.add(line);
      return {
        object: line,
        dispose: () => {
          this.scene.remove(line);
          geometry.dispose();
        },
      };
    }

    if (pick.mode === 'wire') {
      const wire = body.data.wires[pick.wireIndex];
      if (!wire) return null;
      const segments: number[] = [];
      for (const edgeIndex of wire.edgeIndices) {
        const edge = body.data.edges[edgeIndex];
        if (edge) segments.push(...polylineSegments(edge.points));
      }
      if (segments.length === 0) return null;
      const geometry = new LineSegmentsGeometry();
      geometry.setPositions(segments);
      const line = new LineSegments2(
        geometry,
        selection ? this.selectionEdgeMaterial : this.hoverEdgeMaterial,
      );
      line.renderOrder = 6;
      this.scene.add(line);
      return {
        object: line,
        dispose: () => {
          this.scene.remove(line);
          geometry.dispose();
        },
      };
    }

    if (pick.mode === 'shell') {
      const shell = body.data.shells[pick.shellIndex];
      if (!shell) return null;
      const geometry = this.faceOverlayGeometry(body, shell.faceIndices);
      if (!geometry) return null;
      const mesh = new THREE.Mesh(
        geometry,
        selection ? this.selectionFaceMaterial : this.hoverFaceMaterial,
      );
      mesh.renderOrder = 4;
      this.scene.add(mesh);
      return {
        object: mesh,
        dispose: () => {
          this.scene.remove(mesh);
          geometry.dispose();
        },
      };
    }

    if (pick.mode === 'vertex') {
      const info = body.data.vertices[pick.vertexIndex];
      if (!info) return null;
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute(
        'position',
        new THREE.BufferAttribute(new Float32Array(info.point), 3),
      );
      const points = new THREE.Points(
        geometry,
        selection ? this.selectionMarkerMaterial : this.hoverMarkerMaterial,
      );
      points.renderOrder = 8;
      this.scene.add(points);
      return {
        object: points,
        dispose: () => {
          this.scene.remove(points);
          geometry.dispose();
        },
      };
    }

    const group = new THREE.Group();
    const overlay = new THREE.Mesh(
      body.mesh.geometry,
      selection ? this.selectionBodyMaterial : this.hoverBodyMaterial,
    );
    overlay.renderOrder = 3;
    const edges = new LineSegments2(
      body.baseEdgeGeometry,
      selection ? this.selectionBodyEdgeMaterial : this.hoverBodyEdgeMaterial,
    );
    edges.renderOrder = 5;
    group.add(overlay, edges);
    this.scene.add(group);
    return {
      object: group,
      dispose: () => {
        this.scene.remove(group);
      },
    };
  }

  private setHover(pick: PickResult | null): void {
    if (pick && this.referenceHoverId !== null) {
      this.disposeReferenceHoverVisual();
      this.referenceHoverId = null;
    }
    const nextKey = pickKey(pick);
    const currentKey = pickKey(this.hover);
    if (nextKey === currentKey) return;

    if (this.hoverVisual) {
      this.hoverVisual.dispose();
      this.hoverVisual = null;
    }
    this.hover = pick;
    const sameAsSelection = pick && this.selectionVisuals.has(nextKey);
    if (pick && !sameAsSelection) this.hoverVisual = this.createVisual(pick, 'hover');

    this.canvas.classList.toggle('is-pickable', Boolean(pick || this.referenceHoverId));
    this.callbacks.onHover(pick);
  }

  private clearHover(emit = false): void {
    if (this.hoverVisual) {
      this.hoverVisual.dispose();
      this.hoverVisual = null;
    }
    const hadHover = this.hover !== null;
    this.hover = null;
    this.canvas.classList.toggle('is-pickable', Boolean(this.referenceHoverId));
    if (emit && hadHover) this.callbacks.onHover(null);
  }

  private startTween(
    target: THREE.Vector3,
    zoom: number,
    direction: THREE.Vector3,
    up: THREE.Vector3,
    duration: number,
    distanceOverride?: number,
  ): void {
    const fromTarget = this.controls.target.clone();
    const fromDir = this.camera.position.clone().sub(fromTarget).normalize();
    const distance =
      distanceOverride ??
      (this.camera.position.distanceTo(fromTarget) || CAMERA_DISTANCE);
    const toTarget = target.clone();
    const toDir = direction.clone().normalize();
    const toUp = up.clone().normalize();
    const toPosition = toTarget.clone().addScaledVector(toDir, distance);
    const toQuat = new THREE.Quaternion().setFromRotationMatrix(
      new THREE.Matrix4().lookAt(toPosition, toTarget, toUp),
    );

    this.tween = {
      start: performance.now(),
      duration,
      fromTarget,
      toTarget,
      fromZoom: this.camera.zoom,
      toZoom: clamp(zoom, this.controls.minZoom, this.controls.maxZoom),
      fromDir,
      toDir,
      fromQuat: this.camera.quaternion.clone(),
      toQuat,
      fromUp: this.camera.up.clone(),
      toUp,
      distance,
    };
    this.applyClipRange(distance, this.sceneRadius);
    this.controls.enabled = false;
  }

  private stepTween(): void {
    const tween = this.tween;
    if (!tween) return;
    const t = clamp((performance.now() - tween.start) / tween.duration, 0, 1);
    const e = easeInOutCubic(t);

    this.controls.target.lerpVectors(tween.fromTarget, tween.toTarget, e);
    this.camera.zoom = THREE.MathUtils.lerp(tween.fromZoom, tween.toZoom, e);
    this.camera.updateProjectionMatrix();

    const rotation = new THREE.Quaternion().setFromUnitVectors(tween.fromDir, tween.toDir);
    const step = new THREE.Quaternion().slerp(rotation, e);
    const direction = tween.fromDir.clone().applyQuaternion(step);
    this.camera.position.copy(this.controls.target).addScaledVector(direction, tween.distance);
    this.camera.quaternion.slerpQuaternions(tween.fromQuat, tween.toQuat, e);

    if (t >= 1) {
      this.camera.up.copy(tween.toUp);
      this.camera.quaternion.copy(tween.toQuat);
      this.camera.position.copy(tween.toTarget).addScaledVector(tween.toDir, tween.distance);
      this.controls.target.copy(tween.toTarget);
      this.tween = null;
      this.controls.enabled = true;
      this.controls.update();
    }
  }

  /**
   * Axis-aligned bounds of the scene's bodies. With `visibleOnly`, hidden
   * bodies are ignored and `null` is returned when nothing is visible, which
   * lets Fit View frame only what the user can actually see.
   */
  private computeBounds(
    visibleOnly = false,
  ): { center: THREE.Vector3; size: THREE.Vector3 } | null {
    let count = 0;
    const min = new THREE.Vector3(Infinity, Infinity, Infinity);
    const max = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
    for (const body of this.bodies.values()) {
      if (visibleOnly && !body.visible) continue;
      count += 1;
      const info = body.data.info;
      min.min(new THREE.Vector3(...info.min));
      max.max(new THREE.Vector3(...info.max));
    }
    for (const reference of this.referenceScenes.values()) {
      if (visibleOnly && !reference.group.visible) continue;
      const referenceBounds = reference.computeBounds();
      if (!referenceBounds) continue;
      count += 1;
      min.min(referenceBounds.min);
      max.max(referenceBounds.max);
    }
    if (count === 0) {
      if (visibleOnly) return null;
      return {
        center: new THREE.Vector3(0, 0, 25),
        size: new THREE.Vector3(110, 110, 50),
      };
    }
    return {
      center: min.clone().add(max).multiplyScalar(0.5),
      size: max.clone().sub(min),
    };
  }

  private resize(): void {
    const width = this.canvas.clientWidth;
    const height = this.canvas.clientHeight;
    if (width === 0 || height === 0) return;
    this.renderer.setSize(width, height, false);
    const aspect = width / height;
    const halfHeight = BASE_FRUSTUM_HEIGHT / 2;
    this.camera.left = -halfHeight * aspect;
    this.camera.right = halfHeight * aspect;
    this.camera.top = halfHeight;
    this.camera.bottom = -halfHeight;
    this.camera.updateProjectionMatrix();
    for (const material of this.lineMaterials) material.resolution.set(width, height);
    this.viewCube.resize();
    this.axisGizmo.resize();
  }

  private bindEvents(): void {
    this.canvas.addEventListener('pointermove', this.onPointerMove);
    // Capture so Shift+LMB box selection can claim the gesture before the
    // bubble-phase orbit handler starts a rotation.
    this.canvas.addEventListener('pointerdown', this.onBoxPointerDown, true);
    this.canvas.addEventListener('pointerdown', this.onPointerDown);
    this.canvas.addEventListener('pointerup', this.onPointerUp);
    this.canvas.addEventListener('pointercancel', this.onPointerCancel);
    this.canvas.addEventListener('pointerleave', this.onPointerLeave);
    this.canvas.addEventListener('contextmenu', this.onContextMenu);
    this.canvas.addEventListener('auxclick', this.onAuxClick);
    this.canvas.addEventListener('wheel', this.onWheel, { passive: false });
    window.addEventListener('keydown', this.onModifierChange);
    window.addEventListener('keyup', this.onModifierChange);
  }

  private unbindEvents(): void {
    this.canvas.removeEventListener('pointermove', this.onPointerMove);
    this.canvas.removeEventListener('pointerdown', this.onBoxPointerDown, true);
    this.canvas.removeEventListener('pointerdown', this.onPointerDown);
    this.canvas.removeEventListener('pointerup', this.onPointerUp);
    this.canvas.removeEventListener('pointercancel', this.onPointerCancel);
    this.canvas.removeEventListener('pointerleave', this.onPointerLeave);
    this.canvas.removeEventListener('contextmenu', this.onContextMenu);
    this.canvas.removeEventListener('auxclick', this.onAuxClick);
    this.canvas.removeEventListener('wheel', this.onWheel);
    window.removeEventListener('keydown', this.onModifierChange);
    window.removeEventListener('keyup', this.onModifierChange);
  }

  private cancelTween(): void {
    if (!this.tween) return;
    this.tween = null;
    this.controls.enabled = true;
  }

  private releasePointer(pointerId: number): void {
    try {
      if (this.canvas.hasPointerCapture(pointerId)) {
        this.canvas.releasePointerCapture(pointerId);
      }
    } catch {
      // Pointer capture is best-effort in some embedded browsers.
    }
  }

  private onWheel = (event: WheelEvent): void => {
    if (this.boxSelect) return;
    event.preventDefault();
    this.cancelTween();
    this.controls.zoomAt(event.deltaY, event.clientX, event.clientY);
  };

  private onContextMenu = (event: Event): void => {
    event.preventDefault();
  };

  private onAuxClick = (event: MouseEvent): void => {
    if (event.button === 1) event.preventDefault();
  };

  private pickableBodies(): BodyView[] {
    return [...this.bodies.values()].filter((body) => body.visible);
  }

  private raycastReferenceScene(
    raycaster: THREE.Raycaster,
  ): { nodeId: string; distance: number } | null {
    let best: { nodeId: string; distance: number } | null = null;
    for (const [nodeId, scene] of this.referenceScenes) {
      if (!scene.group.visible) continue;
      scene.group.updateMatrixWorld(true);
      const candidates: THREE.Object3D[] = [];
      scene.group.traverseVisible((object) => {
        if (object === scene.group || object.userData?.mclReferenceOverlay) return;
        const candidate = object as THREE.Object3D & {
          isMesh?: boolean;
          isPoints?: boolean;
          isLine?: boolean;
          isSprite?: boolean;
        };
        if (
          candidate.isMesh ||
          candidate.isPoints ||
          candidate.isLine ||
          candidate.isSprite
        ) {
          candidates.push(object);
        }
      });
      if (candidates.length === 0) continue;
      const hits = raycaster.intersectObjects(candidates, false);
      if (hits.length === 0) continue;
      if (!best || hits[0].distance < best.distance) {
        best = { nodeId, distance: hits[0].distance };
      }
    }
    return best;
  }

  private raycastCadSurfaceDistance(raycaster: THREE.Raycaster): number | null {
    const meshes = this.pickableBodies().map((body) => body.mesh);
    if (meshes.length === 0) return null;
    const hits = raycaster.intersectObjects(meshes, false);
    return hits.length > 0 ? hits[0].distance : null;
  }

  /**
   * Resolve what is under the pointer: an OCCT body/topology pick or a
   * display-only reference scene. A reference scene only wins when it is in
   * front of the nearest CAD surface, so CAD models stay selectable through a
   * reference scene behind them and vice versa.
   */
  private pickTargetAt(
    clientX: number,
    clientY: number,
  ): { kind: 'reference'; nodeId: string } | { kind: 'cad'; pick: PickResult | null } {
    const rect = this.canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    if (x < 0 || y < 0 || x > rect.width || y > rect.height) {
      return { kind: 'cad', pick: null };
    }
    const ndc = new THREE.Vector2(
      (x / rect.width) * 2 - 1,
      -(y / rect.height) * 2 + 1,
    );
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(ndc, this.camera);
    const pick = this.picker.pick(
      this.pickableBodies(),
      this.pickMode,
      clientX,
      clientY,
    );
    const referenceHit = this.raycastReferenceScene(raycaster);
    if (!referenceHit) return { kind: 'cad', pick };
    const cadDistance = this.raycastCadSurfaceDistance(raycaster);
    if (pick && cadDistance === null) return { kind: 'cad', pick };
    if (cadDistance !== null && referenceHit.distance >= cadDistance - 1e-3) {
      return { kind: 'cad', pick };
    }
    return { kind: 'reference', nodeId: referenceHit.nodeId };
  }

  /** Reference nodes whose projected world bounds intersect a canvas rectangle. */
  private referencesInCanvasRect(rect: PickRect): string[] {
    const results: string[] = [];
    const widths = this.canvas.clientWidth;
    const heights = this.canvas.clientHeight;
    const corner = new THREE.Vector3();
    for (const [nodeId, scene] of this.referenceScenes) {
      if (!scene.group.visible) continue;
      const bounds = scene.computeBounds();
      if (!bounds) continue;
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const px of [bounds.min.x, bounds.max.x]) {
        for (const py of [bounds.min.y, bounds.max.y]) {
          for (const pz of [bounds.min.z, bounds.max.z]) {
            corner.set(px, py, pz).project(this.camera);
            const sx = (corner.x * 0.5 + 0.5) * widths;
            const sy = (-corner.y * 0.5 + 0.5) * heights;
            minX = Math.min(minX, sx);
            maxX = Math.max(maxX, sx);
            minY = Math.min(minY, sy);
            maxY = Math.max(maxY, sy);
          }
        }
      }
      if (
        maxX < rect.left ||
        minX > rect.right ||
        maxY < rect.top ||
        minY > rect.bottom
      ) {
        continue;
      }
      results.push(nodeId);
    }
    return results;
  }

  private onBoxPointerDown = (event: PointerEvent): void => {
    if (event.button !== 0) return;
    const zoom = this.zoomWindowMode;
    // The armed zoom-window gesture takes the next left drag; otherwise only
    // Shift+drag starts a box selection, and a running tween keeps its gesture.
    if (!zoom && (!event.shiftKey || this.tween)) return;
    event.preventDefault();
    event.stopPropagation();
    if (zoom) this.cancelTween();
    this.boxSelect = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      currentX: event.clientX,
      currentY: event.clientY,
      moved: false,
      mode: zoom ? 'zoom' : 'select',
    };
    this.controls.enabled = false;
    this.canvas.classList.add('is-boxing');
    this.selectionBox.style.display = 'none';
    this.clearHover(true);
    try {
      this.canvas.setPointerCapture(event.pointerId);
    } catch {
      // Pointer capture is best-effort in some embedded browsers.
    }
  };

  private updateBoxSelect(event: PointerEvent): void {
    const state = this.boxSelect;
    if (!state || event.pointerId !== state.pointerId) return;
    state.currentX = event.clientX;
    state.currentY = event.clientY;
    if (
      Math.hypot(state.currentX - state.startX, state.currentY - state.startY) > 4
    ) {
      state.moved = true;
    }
    if (!state.moved) return;
    this.selectionBox.style.display = 'block';
    this.selectionBox.style.left = `${Math.min(state.startX, state.currentX)}px`;
    this.selectionBox.style.top = `${Math.min(state.startY, state.currentY)}px`;
    this.selectionBox.style.width = `${Math.abs(state.currentX - state.startX)}px`;
    this.selectionBox.style.height = `${Math.abs(state.currentY - state.startY)}px`;
  }

  private finishBoxSelect(event: PointerEvent): void {
    const state = this.boxSelect;
    if (!state || event.pointerId !== state.pointerId) return;
    this.boxSelect = null;
    this.controls.enabled = true;
    this.canvas.classList.remove('is-boxing');
    this.selectionBox.style.display = 'none';
    try {
      this.canvas.releasePointerCapture(event.pointerId);
    } catch {
      // Ignore a pointer capture that was never acquired.
    }

    if (state.mode === 'zoom') {
      // One-shot: disarming also notifies the toolbar and clears the
      // crosshair cursor, even when the drag was too small to zoom.
      this.setZoomWindowMode(false);
      if (state.moved) this.zoomToRect(state);
      return;
    }

    const bodies = this.pickableBodies();
    if (!state.moved) {
      const target = this.pickTargetAt(event.clientX, event.clientY);
      if (target.kind === 'reference') {
        const nextRef = this.referenceSelection.includes(target.nodeId)
          ? this.referenceSelection.filter((id) => id !== target.nodeId)
          : [...this.referenceSelection, target.nodeId];
        this.setSelections([]);
        this.setReferenceSelection(nextRef);
        this.callbacks.onReferenceSelect?.(this.getReferenceSelection(), 'user');
        return;
      }
      const pick = target.pick;
      if (pick && this.referenceSelection.length > 0) {
        this.setReferenceSelection([]);
      }
      const next = new Map(this.selections.map((item) => [pickKey(item), item]));
      if (pick) {
        const key = pickKey(pick);
        if (next.has(key)) next.delete(key);
        else next.set(key, pick);
      }
      this.setSelections([...next.values()]);
      this.callbacks.onSelect(this.selections, 'user');
      return;
    }

    const canvasRect = this.canvas.getBoundingClientRect();
    const rect = {
      left: Math.min(state.startX, state.currentX) - canvasRect.left,
      top: Math.min(state.startY, state.currentY) - canvasRect.top,
      right: Math.max(state.startX, state.currentX) - canvasRect.left,
      bottom: Math.max(state.startY, state.currentY) - canvasRect.top,
    };
    const picks = this.picker.pickRect(bodies, this.pickMode, rect);
    if (picks.length === 0) {
      const referenceIds = this.referencesInCanvasRect(rect);
      if (referenceIds.length === 0) return;
      const mergedReferences = [
        ...new Set([...this.referenceSelection, ...referenceIds]),
      ];
      this.setSelections([]);
      this.setReferenceSelection(mergedReferences);
      this.callbacks.onReferenceSelect?.(this.getReferenceSelection(), 'user');
      return;
    }
    if (this.referenceSelection.length > 0) this.setReferenceSelection([]);
    const merged = new Map(this.selections.map((item) => [pickKey(item), item]));
    for (const pick of picks) merged.set(pickKey(pick), pick);
    this.setSelections([...merged.values()]);
    this.callbacks.onSelect(this.selections, 'user');
  }

  /**
   * Zoom so the drawn rectangle fills the viewport, keeping the point under
   * the rectangle's centre fixed (orthographic zoom is uniform, so the smaller
   * screen ratio wins to make sure the whole rectangle becomes visible).
   */
  private zoomToRect(state: {
    startX: number;
    startY: number;
    currentX: number;
    currentY: number;
  }): void {
    const canvasRect = this.canvas.getBoundingClientRect();
    const width = Math.abs(state.currentX - state.startX);
    const height = Math.abs(state.currentY - state.startY);
    if (
      canvasRect.width === 0 ||
      canvasRect.height === 0 ||
      width < 4 ||
      height < 4
    ) {
      return;
    }
    const factor =
      Math.min(canvasRect.width / width, canvasRect.height / height) * 0.9;
    const zoom = clamp(
      this.camera.zoom * factor,
      this.controls.minZoom,
      this.controls.maxZoom,
    );
    const centerX = (state.startX + state.currentX) / 2;
    const centerY = (state.startY + state.currentY) / 2;
    const target =
      this.controls.worldUnderPointer(centerX, centerY, new THREE.Vector3()) ??
      this.controls.target.clone();
    const direction = this.camera.position
      .clone()
      .sub(this.controls.target)
      .normalize();
    const up = this.camera.up.clone();
    this.startTween(target, zoom, direction, up, 260);
  }

  private cancelBoxSelect(): void {
    if (!this.boxSelect) return;
    const pointerId = this.boxSelect.pointerId;
    this.boxSelect = null;
    this.controls.enabled = true;
    this.canvas.classList.remove('is-boxing');
    this.selectionBox.style.display = 'none';
    try {
      this.canvas.releasePointerCapture(pointerId);
    } catch {
      // Ignore.
    }
  }

  private onPointerCancel = (event: PointerEvent): void => {
    this.cancelBoxSelect();
    this.pointerDown = null;
    this.navDown = null;
    this.navButton = null;
    this.clearNavCursor();
    this.releasePointer(event.pointerId);
  };

  private onPointerDown = (event: PointerEvent): void => {
    if (this.boxSelect) return;
    // A navigation gesture always takes over from an unfinished view tween.
    this.cancelTween();
    if (event.button === 1 || event.button === 2) {
      // Keep the browser from starting middle-click autoscroll / paste or a
      // native context menu; the gesture belongs to the CAD navigation.
      event.preventDefault();
      this.navButton = event.button;
      this.navDown = {
        x: event.clientX,
        y: event.clientY,
        lastX: event.clientX,
        lastY: event.clientY,
      };
      this.viewDragNotified = false;
      this.updateNavCursor(event.button, event.shiftKey);
      try {
        this.canvas.setPointerCapture(event.pointerId);
      } catch {
        // Best effort; pointerup still ends the gesture.
      }
      return;
    }
    if (event.button !== 0) return;
    this.pointerDown = {
      x: event.clientX,
      y: event.clientY,
      lastX: event.clientX,
      lastY: event.clientY,
      moved: false,
    };
    this.viewDragNotified = false;
    try {
      this.canvas.setPointerCapture(event.pointerId);
    } catch {
      // Best effort; pointerup still ends the gesture.
    }
  };

  /** Middle orbits, Shift+middle pans; right pans, Shift+right orbits. */
  private isOrbitGesture(button: number, shift: boolean): boolean {
    return button === 1 ? !shift : shift;
  }

  private updateNavCursor(button: number, shift: boolean): void {
    const orbiting = this.isOrbitGesture(button, shift);
    this.canvas.classList.toggle('is-orbiting', orbiting);
    this.canvas.classList.toggle('is-panning', !orbiting);
  }

  private clearNavCursor(): void {
    this.canvas.classList.remove('is-orbiting', 'is-panning');
  }

  private onModifierChange = (event: KeyboardEvent): void => {
    if (this.navButton === null) return;
    if (event.key !== 'Shift') return;
    this.updateNavCursor(this.navButton, event.shiftKey);
  };

  private onPointerMove = (event: PointerEvent): void => {
    if (this.boxSelect) {
      this.updateBoxSelect(event);
      return;
    }

    // Middle/right navigation: follow the pointer delta one-to-one.
    if (this.navButton !== null && this.navDown) {
      const nav = this.navDown;
      const dx = event.clientX - nav.lastX;
      const dy = event.clientY - nav.lastY;
      nav.lastX = event.clientX;
      nav.lastY = event.clientY;
      if (dx !== 0 || dy !== 0) {
        if (this.isOrbitGesture(this.navButton, event.shiftKey)) {
          this.controls.orbit(dx, dy);
        } else {
          this.controls.pan(dx, dy);
        }
      }
    } else if (this.pointerDown) {
      const down = this.pointerDown;
      if (!down.moved) {
        const distance = Math.hypot(
          event.clientX - down.x,
          event.clientY - down.y,
        );
        if (distance > 5) {
          down.moved = true;
          // Start from the current position so the first overlapping pixel
          // does not make the model jump.
          down.lastX = event.clientX;
          down.lastY = event.clientY;
          // Left-drag orbits; a click without movement still selects.
          this.canvas.classList.add('is-orbiting');
        }
      } else {
        const dx = event.clientX - down.lastX;
        const dy = event.clientY - down.lastY;
        down.lastX = event.clientX;
        down.lastY = event.clientY;
        if (dx !== 0 || dy !== 0) this.controls.orbit(dx, dy);
      }
    }

    if (event.buttons !== 0 && !this.viewDragNotified) {
      const origin = this.pointerDown ?? this.navDown;
      if (
        origin &&
        Math.hypot(event.clientX - origin.x, event.clientY - origin.y) > 3
      ) {
        this.viewDragNotified = true;
        this.callbacks.onViewChange(null);
      }
    }
    if (event.buttons !== 0 || this.tween) return;
    // While the zoom window is armed the pointer draws a zoom rectangle, so
    // hover highlights would only get in the way.
    if (this.zoomWindowMode) return;

    this.pendingPointer = { x: event.clientX, y: event.clientY };
    if (this.hoverRaf) return;
    this.hoverRaf = requestAnimationFrame(() => {
      this.hoverRaf = 0;
      const pointer = this.pendingPointer;
      if (!pointer) return;
      const target = this.pickTargetAt(pointer.x, pointer.y);
      if (target.kind === 'reference') {
        this.setHover(null);
        this.setReferenceHover(target.nodeId);
      } else {
        this.setReferenceHover(null);
        this.setHover(target.pick);
      }
    });
  };

  private onPointerUp = (event: PointerEvent): void => {
    if (this.boxSelect) {
      if (event.button === 0) event.preventDefault();
      this.finishBoxSelect(event);
      return;
    }
    if (event.button === 1 || event.button === 2) {
      const nav = this.navDown;
      this.navButton = null;
      this.navDown = null;
      this.clearNavCursor();
      this.releasePointer(event.pointerId);
      // Right-drag pans, so the context menu only opens for a click that did
      // not turn into a navigation gesture.
      if (
        event.button === 2 &&
        nav &&
        Math.hypot(event.clientX - nav.x, event.clientY - nav.y) <= 5
      ) {
        this.callbacks.onContextMenu(event.clientX, event.clientY);
      }
      return;
    }
    if (event.button !== 0) return;
    const down = this.pointerDown;
    this.pointerDown = null;
    this.canvas.classList.remove('is-orbiting');
    this.releasePointer(event.pointerId);
    if (!down || down.moved) return;
    const target = this.pickTargetAt(event.clientX, event.clientY);
    if (target.kind === 'reference') {
      const additive = event.ctrlKey || event.metaKey || event.shiftKey;
      const next = additive
        ? this.referenceSelection.includes(target.nodeId)
          ? this.referenceSelection.filter((id) => id !== target.nodeId)
          : [...this.referenceSelection, target.nodeId]
        : [target.nodeId];
      this.setSelections([]);
      this.setReferenceSelection(next);
      this.callbacks.onReferenceSelect?.(this.getReferenceSelection(), 'user');
      return;
    }
    const pick = target.pick;
    if (!pick && this.referenceSelection.length > 0) {
      this.clearReferenceSelectionFromUser();
      return;
    }
    if (pick && this.referenceSelection.length > 0) {
      this.setReferenceSelection([]);
    }
    this.setSelection(pick);
    this.callbacks.onSelect(this.selections, 'user');
  };

  private onPointerLeave = (event: PointerEvent): void => {
    if (this.boxSelect) return;
    // With pointer capture a drag keeps its state until pointerup, even when
    // the cursor leaves the canvas.
    if (event.buttons === 0) {
      this.pointerDown = null;
      this.navDown = null;
      this.navButton = null;
      this.clearNavCursor();
    }
    this.clearHover(true);
    this.setReferenceHover(null);
  };

  private renderLoop = (): void => {
    this.frameId = requestAnimationFrame(this.renderLoop);
    if (this.tween) this.stepTween();
    else this.controls.update();
    const now = performance.now();
    const delta = Math.min(0.1, Math.max(0, (now - this.lastFrameTime) / 1000));
    this.lastFrameTime = now;
    this.elapsedTime += delta;
    let referenceAnimationPlaying = false;
    for (const reference of this.referenceScenes.values()) {
      reference.update(delta, this.elapsedTime);
      if (reference.isAnimationPlaying()) referenceAnimationPlaying = true;
    }
    // Animated reference models move and deform; keep grid extent, camera
    // near/far planes and fit limits aligned with their current bounds without
    // recomputing them every frame.
    if (referenceAnimationPlaying) {
      this.animationRangeClock += delta;
      if (this.animationRangeClock >= 0.25) {
        this.animationRangeClock = 0;
        this.refreshRange();
      }
    } else {
      this.animationRangeClock = 0;
    }
    for (const visual of this.referenceSelectionVisuals.values()) visual.update?.();
    this.referenceHoverVisual?.update?.();
    this.renderer.render(this.scene, this.camera);
    if (this.viewCubeVisible) this.viewCube.render(this.camera);
    else this.axisGizmo.render(this.camera);
  };
}