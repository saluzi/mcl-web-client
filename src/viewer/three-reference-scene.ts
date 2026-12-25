/**
 * Display-only reference scene created from a three.js `THREE.Scene`.
 *
 * The MCP tool `load_three_scene` runs a caller-supplied `createScene()`
 * function with the app's own `THREE` namespace, moves the scene's children
 * into a reference `Group` and hands that group to the main Viewer. The group
 * shares the Viewer's camera, controls, renderer and depth buffer with the
 * OCCT bodies; it is not registered as a CAD body and never enters the OCCT
 * body table or export pipeline. The Viewer can still raycast the group to
 * select the owning geometry-tree node as a whole reference object.
 */
import * as THREE from 'three';

export interface ThreeReferenceSceneOptions {
  /** Uniform scale applied to the reference root (default 1 = millimetres). */
  scale?: number;
  /** Source up axis: 'y' rotates Y-up to the CAD Z-up space, 'z' keeps it. */
  upAxis?: 'y' | 'z';
  /** Animation clips loaded from the model (for example glTF/GLB animations). */
  animationClips?: readonly THREE.AnimationClip[];
  /** Initial playback configuration for those clips. */
  animation?: ThreeReferenceAnimationOptions;
}

export interface ThreeReferenceAnimationOptions {
  /** Clip name to play; empty selects the first clip. */
  clip?: string;
  /** Zero-based clip index; handles unnamed or duplicate glTF clips. */
  clipIndex?: number;
  /** Start playing immediately (default true). */
  autoplay?: boolean;
  /** Repeat the clip when it reaches the end (default true). */
  loop?: boolean;
  /** Playback speed multiplier (default 1). */
  speed?: number;
}

export interface ThreeReferenceAnimationClipInfo {
  name: string;
  duration: number;
  tracks: number;
}

export interface ThreeReferenceAnimationState {
  hasAnimations: boolean;
  clips: ThreeReferenceAnimationClipInfo[];
  activeClipIndex: number;
  activeClipName: string;
  duration: number;
  currentTime: number;
  playing: boolean;
  speed: number;
  loop: boolean;
}

export interface ThreeReferenceSceneStats {
  objectCount: number;
  meshCount: number;
  lightCount: number;
  ignoredCameraCount: number;
  ignoredBackground: boolean;
  ignoredFog: boolean;
  ignoredEnvironment: boolean;
  warnings: string[];
}

interface UpdateCallback {
  fn: (delta: number, elapsed: number) => void;
}

type MixerLike = {
  update?: (delta: number) => void;
  stopAllAction?: () => void;
  uncacheRoot?: (root: object) => void;
  getRoot?: () => object;
};

type AnimationActionLike = {
  getClip?: () => unknown;
  time?: number;
  paused?: boolean;
  enabled?: boolean;
  weight?: number;
  timeScale?: number;
  loop?: number;
  repetitions?: number;
  clampWhenFinished?: boolean;
  zeroSlopeAtStart?: boolean;
  zeroSlopeAtEnd?: boolean;
  isRunning?: () => boolean;
  play?: () => void;
};

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * A mixer constructed with the source Scene resolves track names from that
 * root. After its children move into the reference Group, rebind the mixer to
 * the Group while keeping active clips, times and playback settings.
 */
function rebindMixerRoot(mixer: MixerLike, oldRoot: object, newRoot: object): void {
  try {
    if (mixer.getRoot?.() !== oldRoot) return;
    const anyMixer = mixer as MixerLike & {
      _root?: object;
      _actions?: AnimationActionLike[];
      clipAction?: (clip: unknown) => AnimationActionLike | null;
    };
    if (typeof anyMixer.clipAction !== 'function') return;
    const actions = Array.isArray(anyMixer._actions) ? [...anyMixer._actions] : [];
    const states = actions.map((action) => ({
      clip: action.getClip?.(),
      time: action.time ?? 0,
      paused: action.paused ?? false,
      enabled: action.enabled ?? true,
      weight: action.weight ?? 1,
      timeScale: action.timeScale ?? 1,
      loop: action.loop,
      repetitions: action.repetitions,
      clampWhenFinished: action.clampWhenFinished,
      zeroSlopeAtStart: action.zeroSlopeAtStart,
      zeroSlopeAtEnd: action.zeroSlopeAtEnd,
      running: action.isRunning?.() ?? false,
    }));
    mixer.stopAllAction?.();
    mixer.uncacheRoot?.(oldRoot);
    anyMixer._root = newRoot;
    for (const state of states) {
      if (!state.clip) continue;
      const action = anyMixer.clipAction(state.clip);
      if (!action) continue;
      action.enabled = state.enabled;
      action.time = state.time;
      action.paused = state.paused;
      action.weight = state.weight;
      action.timeScale = state.timeScale;
      if (state.loop !== undefined) action.loop = state.loop;
      if (state.repetitions !== undefined) action.repetitions = state.repetitions;
      if (state.clampWhenFinished !== undefined) {
        action.clampWhenFinished = state.clampWhenFinished;
      }
      if (state.zeroSlopeAtStart !== undefined) {
        action.zeroSlopeAtStart = state.zeroSlopeAtStart;
      }
      if (state.zeroSlopeAtEnd !== undefined) action.zeroSlopeAtEnd = state.zeroSlopeAtEnd;
      if (state.running) action.play?.();
    }
    mixer.update?.(0);
  } catch {
    // Keep the mixer attached as-is; a generator hook must not break loading.
  }
}


function collectMaterialTextures(
  material: THREE.Material,
  textures: Set<THREE.Texture>,
): void {
  const visit = (value: unknown): void => {
    if (!value || typeof value !== 'object') return;
    if ((value as THREE.Texture).isTexture) {
      textures.add(value as THREE.Texture);
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
    }
  };
  for (const value of Object.values(material as unknown as Record<string, unknown>)) {
    visit(value);
  }
  const uniforms = (material as unknown as { uniforms?: Record<string, unknown> })
    .uniforms;
  if (uniforms) {
    for (const uniform of Object.values(uniforms)) {
      if (uniform && typeof uniform === 'object' && 'value' in uniform) {
        visit((uniform as { value?: unknown }).value);
      }
    }
  }
}

export type ThreeReferenceDisplayMode =
  | 'solid'
  | 'wireframe'
  | 'triangles'
  | 'no-edges';

export class ThreeReferenceScene {
  private readonly materials: Set<THREE.Material>;
  private readonly geometries: Set<THREE.BufferGeometry>;
  private readonly textures: Set<THREE.Texture>;
  private readonly updates: UpdateCallback[] = [];
  private readonly mixers: MixerLike[] = [];
  private readonly baseMaterialState = new Map<
    THREE.Material,
    { opacity: number; transparent: boolean; wireframe: boolean }
  >();
  private readonly triangleOverlays: Array<{
    mesh: THREE.Mesh;
    lines: THREE.LineSegments;
  }> = [];
  private readonly dynamicOverlays: Array<{
    mesh: THREE.Mesh;
    lines: THREE.LineSegments;
    sourceIndices: number[];
    positions: Float32Array;
    attribute: THREE.BufferAttribute;
  }> = [];
  private readonly deformableMeshes: THREE.Mesh[] = [];
  private animationClips: THREE.AnimationClip[] = [];
  private animationMixer: THREE.AnimationMixer | null = null;
  private animationActions = new Map<number, THREE.AnimationAction>();
  private activeAnimationIndex = -1;
  private animationPlaying = false;
  private animationSpeed = 1;
  private animationLoop = true;
  private readonly tempVertex = new THREE.Vector3();
  private triangleMaterial: THREE.LineBasicMaterial | null = null;
  private clippingPlanes: THREE.Plane[] | null = null;
  private edgeColor = 0x64748b;
  private edgeOpacity = 0.55;
  private displayMode: ThreeReferenceDisplayMode = 'solid';
  private opacity = 1;
  private disposed = false;

  constructor(
    readonly group: THREE.Group,
    readonly stats: ThreeReferenceSceneStats,
    resources: {
      materials: Set<THREE.Material>;
      geometries: Set<THREE.BufferGeometry>;
      textures: Set<THREE.Texture>;
    },
    updates: UpdateCallback[] = [],
    mixers: MixerLike[] = [],
  ) {
    this.materials = resources.materials;
    this.geometries = resources.geometries;
    this.textures = resources.textures;
    this.updates.push(...updates);
    this.mixers.push(...mixers);
    for (const material of resources.materials) {
      this.baseMaterialState.set(material, {
        opacity: material.opacity,
        transparent: material.transparent,
        wireframe: Boolean(
          (material as THREE.Material & { wireframe?: boolean }).wireframe,
        ),
      });
    }
    this.scanDeformableMeshes();
  }

  private isDeformableMesh(mesh: THREE.Mesh): boolean {
    if ((mesh as THREE.SkinnedMesh).isSkinnedMesh) return true;
    const morphInfluences = (mesh as THREE.Mesh & {
      morphTargetInfluences?: unknown[];
    }).morphTargetInfluences;
    if (Array.isArray(morphInfluences) && morphInfluences.length > 0) return true;
    const morphPositions = mesh.geometry?.morphAttributes?.position;
    return Array.isArray(morphPositions) && morphPositions.length > 0;
  }

  private scanDeformableMeshes(): void {
    this.deformableMeshes.length = 0;
    this.group.traverse((object) => {
      const mesh = object as THREE.Mesh;
      if (!mesh.isMesh || !this.isDeformableMesh(mesh)) return;
      this.deformableMeshes.push(mesh);
      // Skinned and morph-target geometry can move far from its bind-pose
      // bounding volume; avoid stale frustum culling.
      mesh.frustumCulled = false;
    });
  }

  /**
   * Attach animation clips loaded from a model file (e.g. GLB/glTF). The
   * mixer is rooted at the reference group so track names resolve after the
   * source scene has been migrated and transformed for the CAD viewport.
   */
  configureAnimations(
    clips: readonly THREE.AnimationClip[],
    options: ThreeReferenceAnimationOptions = {},
  ): void {
    if (this.disposed) return;
    this.stopModelAnimation();
    const usable = Array.isArray(clips)
      ? clips.filter(
          (clip): clip is THREE.AnimationClip =>
            Boolean(
              clip &&
                Array.isArray(clip.tracks) &&
                clip.tracks.length > 0 &&
                Number.isFinite(clip.duration) &&
                clip.duration >= 0,
            ),
        )
      : [];
    if (usable.length === 0) {
      this.refreshDeformableBounds();
      return;
    }
    this.animationClips = [...usable];
    this.animationMixer = new THREE.AnimationMixer(this.group);
    this.animationPlaying = options.autoplay !== false;
    this.animationLoop = options.loop !== false;
    this.animationSpeed = this.clampAnimationSpeed(options.speed);
    const requestedClip =
      typeof options.clip === 'string' ? options.clip.trim() : '';
    const rawIndex = options.clipIndex;
    const requestedIndex =
      typeof rawIndex === 'number' && Number.isFinite(rawIndex)
        ? Math.trunc(rawIndex)
        : -1;
    let initialIndex = -1;
    // Index wins while it still agrees with the stored name; an edited name
    // falls back to a name lookup (legacy scripts have no clipIndex).
    if (
      requestedIndex >= 0 &&
      requestedIndex < this.animationClips.length &&
      (requestedClip === '' ||
        this.animationClips[requestedIndex].name === requestedClip)
    ) {
      initialIndex = requestedIndex;
    }
    if (initialIndex < 0 && requestedClip) {
      initialIndex = this.animationClips.findIndex(
        (clip) => clip.name === requestedClip,
      );
    }
    if (
      initialIndex < 0 &&
      requestedIndex >= 0 &&
      requestedIndex < this.animationClips.length
    ) {
      initialIndex = requestedIndex;
    }
    if (initialIndex < 0) initialIndex = 0;
    this.activateAnimation(initialIndex, 0);
  }

  private clampAnimationSpeed(speed: unknown): number {
    const parsed = typeof speed === 'number' ? speed : Number(speed);
    if (!Number.isFinite(parsed) || parsed <= 0) return 1;
    return Math.min(10, Math.max(0.01, parsed));
  }

  private activeAnimationAction(): THREE.AnimationAction | null {
    if (!this.animationMixer || this.activeAnimationIndex < 0) return null;
    return this.animationActions.get(this.activeAnimationIndex) ?? null;
  }

  private activateAnimation(index: number, time = 0): void {
    const mixer = this.animationMixer;
    const clip = this.animationClips[index];
    if (!mixer || !clip) return;
    const previousIndex = this.activeAnimationIndex;
    const previous = this.animationActions.get(previousIndex);
    if (previous && previousIndex !== index) {
      previous.stop();
      previous.enabled = false;
    }
    let action = this.animationActions.get(index);
    if (!action) {
      action = mixer.clipAction(clip);
      this.animationActions.set(index, action);
    }
    action.reset();
    action.enabled = true;
    action.setLoop(
      this.animationLoop ? THREE.LoopRepeat : THREE.LoopOnce,
      this.animationLoop ? Infinity : 1,
    );
    action.clampWhenFinished = !this.animationLoop;
    action.timeScale = this.animationSpeed;
    action.weight = 1;
    action.time = Math.min(Math.max(time, 0), clip.duration || 0);
    action.paused = !this.animationPlaying;
    action.play();
    this.activeAnimationIndex = index;
    mixer.update(0);
    this.refreshDeformableBounds();
    this.updateDynamicOverlays();
  }

  private stopModelAnimation(): void {
    for (const action of this.animationActions.values()) {
      try {
        action.stop();
      } catch {
        // Best effort.
      }
    }
    this.animationActions.clear();
    if (this.animationMixer) {
      try {
        this.animationMixer.stopAllAction();
        this.animationMixer.uncacheRoot(this.group);
      } catch {
        // Best effort.
      }
    }
    this.animationMixer = null;
    this.animationClips = [];
    this.activeAnimationIndex = -1;
    this.animationPlaying = false;
  }

  /**
   * Skinned vertices read `skeleton.boneMatrices`, which the renderer normally
   * refreshes during draw. Bounds, picking volumes and dynamic overlays are
   * computed before that draw (and after paused seeks), so update the world
   * matrices and each skeleton first to avoid a stale one-frame pose.
   */
  private syncDeformableTransforms(): void {
    if (this.disposed || this.deformableMeshes.length === 0) return;
    this.group.updateMatrixWorld(true);
    for (const mesh of this.deformableMeshes) {
      const skinned = mesh as THREE.SkinnedMesh;
      if (!skinned.isSkinnedMesh) continue;
      try {
        skinned.skeleton?.update();
      } catch {
        // Keep the previous bone matrices for a malformed skeleton.
      }
    }
  }

  private refreshDeformableBounds(): void {
    if (this.disposed) return;
    this.syncDeformableTransforms();
    for (const mesh of this.deformableMeshes) {
      if ((mesh as THREE.SkinnedMesh).isSkinnedMesh) {
        const skinned = mesh as THREE.SkinnedMesh;
        try {
          skinned.computeBoundingBox?.();
          skinned.computeBoundingSphere?.();
        } catch {
          // Keep the previous bounds if a malformed skeleton fails.
        }
        continue;
      }
      const geometry = mesh.geometry;
      const position = geometry?.getAttribute('position');
      if (!position) continue;
      const target = mesh as THREE.Mesh & { boundingBox?: THREE.Box3 | null };
      const box = target.boundingBox ?? new THREE.Box3();
      box.makeEmpty();
      for (let index = 0; index < position.count; index += 1) {
        mesh.getVertexPosition(index, this.tempVertex);
        box.expandByPoint(this.tempVertex);
      }
      target.boundingBox = box;
      // Mesh.raycast broad-phases through geometry.boundingSphere/BoundingBox;
      // refresh both for morph-target meshes so picking follows the pose.
      if (geometry) {
        geometry.boundingBox = box.clone();
        const size = box.isEmpty() ? 0 : box.getSize(new THREE.Vector3()).length() / 2;
        geometry.boundingSphere = box.isEmpty()
          ? new THREE.Sphere(new THREE.Vector3(), 0)
          : new THREE.Sphere(box.getCenter(new THREE.Vector3()), Math.max(size, 1e-6));
      }
    }
  }

  private updateDynamicOverlays(): void {
    if (this.disposed || this.dynamicOverlays.length === 0) return;
    this.syncDeformableTransforms();
    for (const overlay of this.dynamicOverlays) {
      if (!overlay.mesh.geometry) continue;
      const position =
        overlay.mesh.geometry.getAttribute('position');
      if (!position) continue;
      const { sourceIndices, positions, attribute, mesh } = overlay;
      for (let slot = 0; slot < sourceIndices.length; slot += 1) {
        mesh.getVertexPosition(sourceIndices[slot], this.tempVertex);
        const target = slot * 3;
        positions[target] = this.tempVertex.x;
        positions[target + 1] = this.tempVertex.y;
        positions[target + 2] = this.tempVertex.z;
      }
      attribute.needsUpdate = true;
    }
  }

  /** All animation clips attached to this reference model. */
  getAnimationState(): ThreeReferenceAnimationState {
    const action = this.activeAnimationAction();
    const clip =
      this.activeAnimationIndex >= 0
        ? this.animationClips[this.activeAnimationIndex] ?? null
        : null;
    const duration = clip && Number.isFinite(clip.duration) ? clip.duration : 0;
    let currentTime = action ? action.time : 0;
    if (!Number.isFinite(currentTime) || currentTime < 0) currentTime = 0;
    if (duration > 0) currentTime = Math.min(currentTime, duration);
    const playing = Boolean(
      this.animationMixer &&
        action &&
        this.animationPlaying &&
        action.enabled !== false &&
        action.paused !== true,
    );
    return {
      hasAnimations: this.animationClips.length > 0,
      clips: this.animationClips.map((entry) => ({
        name: entry.name,
        duration: Number.isFinite(entry.duration) ? entry.duration : 0,
        tracks: entry.tracks.length,
      })),
      activeClipIndex: this.activeAnimationIndex,
      activeClipName: clip?.name ?? '',
      duration,
      currentTime,
      playing,
      speed: this.animationSpeed,
      loop: this.animationLoop,
    };
  }

  getAnimationClips(): ThreeReferenceAnimationClipInfo[] {
    return this.getAnimationState().clips;
  }

  setAnimationClip(index: number): ThreeReferenceAnimationState {
    const next = Number.isFinite(index) ? Math.trunc(index) : -1;
    if (!this.animationMixer || next < 0 || next >= this.animationClips.length) {
      return this.getAnimationState();
    }
    if (next === this.activeAnimationIndex) return this.getAnimationState();
    this.activateAnimation(next, 0);
    return this.getAnimationState();
  }

  setAnimationClipByName(name: string): ThreeReferenceAnimationState {
    const trimmed = typeof name === 'string' ? name.trim() : '';
    if (!trimmed) return this.setAnimationClip(0);
    const index = this.animationClips.findIndex((clip) => clip.name === trimmed);
    return index >= 0 ? this.setAnimationClip(index) : this.getAnimationState();
  }

  setAnimationPlaying(playing: boolean): ThreeReferenceAnimationState {
    const action = this.activeAnimationAction();
    if (!action || !this.animationMixer) return this.getAnimationState();
    const clip =
      this.animationClips[this.activeAnimationIndex] ?? null;
    if (playing) {
      const duration = clip?.duration ?? 0;
      if (!this.animationLoop && duration > 0 && action.time >= duration) {
        action.reset();
        action.enabled = true;
        action.setLoop(THREE.LoopOnce, 1);
        action.clampWhenFinished = true;
        action.timeScale = this.animationSpeed;
      }
      action.paused = false;
      action.enabled = true;
      action.play();
      this.animationPlaying = true;
      this.animationMixer.update(0);
      this.refreshDeformableBounds();
      this.updateDynamicOverlays();
    } else {
      action.paused = true;
      this.animationPlaying = false;
      this.refreshDeformableBounds();
      this.updateDynamicOverlays();
    }
    return this.getAnimationState();
  }

  playAnimation(): ThreeReferenceAnimationState {
    return this.setAnimationPlaying(true);
  }

  pauseAnimation(): ThreeReferenceAnimationState {
    return this.setAnimationPlaying(false);
  }

  toggleAnimation(): ThreeReferenceAnimationState {
    return this.setAnimationPlaying(!this.getAnimationState().playing);
  }

  restartAnimation(): ThreeReferenceAnimationState {
    const action = this.activeAnimationAction();
    if (!action || !this.animationMixer) return this.getAnimationState();
    action.reset();
    action.enabled = true;
    action.setLoop(
      this.animationLoop ? THREE.LoopRepeat : THREE.LoopOnce,
      this.animationLoop ? Infinity : 1,
    );
    action.clampWhenFinished = !this.animationLoop;
    action.timeScale = this.animationSpeed;
    action.paused = !this.animationPlaying;
    action.play();
    this.animationMixer.update(0);
    this.refreshDeformableBounds();
    this.updateDynamicOverlays();
    return this.getAnimationState();
  }

  setAnimationSpeed(speed: number): ThreeReferenceAnimationState {
    this.animationSpeed = this.clampAnimationSpeed(speed);
    const action = this.activeAnimationAction();
    if (action) {
      action.timeScale = this.animationSpeed;
      this.animationMixer?.update(0);
    }
    return this.getAnimationState();
  }

  setAnimationLoop(loop: boolean): ThreeReferenceAnimationState {
    this.animationLoop = loop !== false;
    const action = this.activeAnimationAction();
    if (action) {
      action.setLoop(
        this.animationLoop ? THREE.LoopRepeat : THREE.LoopOnce,
        this.animationLoop ? Infinity : 1,
      );
      action.clampWhenFinished = !this.animationLoop;
      // A LoopOnce clip that already finished disables its action; turning
      // looping back on must re-enable it so the next frame keeps playing.
      if (this.animationLoop && this.animationPlaying) {
        action.enabled = true;
        action.paused = false;
        action.play();
      }
      this.animationMixer?.update(0);
      this.refreshDeformableBounds();
      this.updateDynamicOverlays();
    }
    return this.getAnimationState();
  }

  /** True while the attached model animation is actively advancing. */
  isAnimationPlaying(): boolean {
    return this.getAnimationState().playing;
  }

  setAnimationAutoplay(autoplay: boolean): ThreeReferenceAnimationState {
    return this.setAnimationPlaying(autoplay !== false);
  }

  seekAnimation(seconds: number): ThreeReferenceAnimationState {
    const action = this.activeAnimationAction();
    if (!action || !this.animationMixer) return this.getAnimationState();
    const clip =
      this.animationClips[this.activeAnimationIndex] ?? null;
    const duration = clip?.duration ?? 0;
    const parsed = Number(seconds);
    const time = Number.isFinite(parsed)
      ? Math.min(Math.max(parsed, 0), duration)
      : 0;
    action.time = time;
    action.enabled = true;
    this.animationMixer.update(0);
    this.refreshDeformableBounds();
    this.updateDynamicOverlays();
    return this.getAnimationState();
  }

  /**
   * Match the Viewer display-mode dropdown: solid keeps the authored surface,
   * wireframe switches mesh materials to wireframe, triangles overlays
   * triangle edges on the shaded surface, and no-edges keeps only the surface.
   */
  setDisplayMode(mode: ThreeReferenceDisplayMode): void {
    if (this.disposed) return;
    this.displayMode = mode;
    const wireframe = mode === 'wireframe';
    for (const [material, base] of this.baseMaterialState) {
      const target = material as THREE.Material & { wireframe?: boolean };
      const next = wireframe ? true : base.wireframe;
      if (target.wireframe !== next) {
        target.wireframe = next;
        material.needsUpdate = true;
      }
    }
    const showTriangles = mode === 'triangles';
    if (showTriangles) this.ensureTriangleOverlays();
    for (const overlay of this.triangleOverlays) {
      overlay.lines.visible = showTriangles;
    }
    if (showTriangles) this.updateDynamicOverlays();
  }

  getDisplayMode(): ThreeReferenceDisplayMode {
    return this.displayMode;
  }

  /** Keep the triangle-edge overlay colour in sync with the Viewer palette. */
  setEdgeAppearance(color: number, opacity: number): void {
    this.edgeColor = color;
    this.edgeOpacity = Math.min(1, Math.max(0, opacity));
    if (this.triangleMaterial) {
      this.triangleMaterial.color.setHex(color);
      this.triangleMaterial.opacity = this.edgeOpacity * this.opacity;
      const base = this.baseMaterialState.get(this.triangleMaterial);
      if (base) base.opacity = this.edgeOpacity;
    }
  }

  private ensureTriangleOverlays(): void {
    if (!this.triangleMaterial) {
      this.triangleMaterial = new THREE.LineBasicMaterial({
        color: this.edgeColor,
        transparent: true,
        opacity: this.edgeOpacity * this.opacity,
        depthWrite: false,
      });
      this.triangleMaterial.clippingPlanes = this.clippingPlanes;
      this.materials.add(this.triangleMaterial);
      this.baseMaterialState.set(this.triangleMaterial, {
        opacity: this.edgeOpacity,
        transparent: true,
        wireframe: false,
      });
    }
    if (this.triangleOverlays.length > 0) return;
    const meshes: THREE.Mesh[] = [];
    this.group.traverse((object) => {
      if (object.userData?.mclReferenceOverlay) return;
      const mesh = object as THREE.Mesh;
      if (mesh.isMesh && mesh.geometry?.getAttribute('position')) {
        meshes.push(mesh);
      }
    });
    for (const mesh of meshes) {
      if (this.isDeformableMesh(mesh)) {
        this.createDynamicTriangleOverlay(mesh);
        continue;
      }
      const geometry = new THREE.WireframeGeometry(mesh.geometry);
      const lines = new THREE.LineSegments(geometry, this.triangleMaterial);
      lines.userData.mclReferenceOverlay = true;
      lines.renderOrder = 1;
      lines.visible = false;
      lines.frustumCulled = mesh.frustumCulled;
      mesh.add(lines);
      this.triangleOverlays.push({ mesh, lines });
      this.geometries.add(geometry);
    }
    this.updateDynamicOverlays();
  }

  /**
   * Skinned and morph-target meshes deform in their shader/vertex pipeline;
   * a static WireframeGeometry would stay at the bind pose. Build an overlay
   * whose positions are refreshed from mesh.getVertexPosition() each frame.
   */
  private createDynamicTriangleOverlay(mesh: THREE.Mesh): void {
    if (!this.triangleMaterial) return;
    const geometry = mesh.geometry;
    const position = geometry?.getAttribute('position');
    if (!position) return;
    const index = geometry.getIndex();
    const sourceIndices: number[] = [];
    const pointCount = position.count;
    const valid = (id: number): boolean =>
      Number.isInteger(id) && id >= 0 && id < pointCount;
    const pushTriangle = (a: number, b: number, c: number): void => {
      if (!valid(a) || !valid(b) || !valid(c)) return;
      sourceIndices.push(a, b, b, c, c, a);
    };
    if (index) {
      for (let i = 0; i + 2 < index.count; i += 3) {
        pushTriangle(
          Number(index.getX(i)),
          Number(index.getX(i + 1)),
          Number(index.getX(i + 2)),
        );
      }
    } else {
      for (let i = 0; i + 2 < pointCount; i += 3) {
        pushTriangle(i, i + 1, i + 2);
      }
    }
    if (sourceIndices.length === 0) return;
    const positions = new Float32Array(sourceIndices.length * 3);
    const attribute = new THREE.BufferAttribute(positions, 3);
    const overlayGeometry = new THREE.BufferGeometry();
    overlayGeometry.setAttribute('position', attribute);
    const lines = new THREE.LineSegments(overlayGeometry, this.triangleMaterial);
    lines.userData.mclReferenceOverlay = true;
    lines.renderOrder = 1;
    lines.visible = false;
    lines.frustumCulled = false;
    mesh.add(lines);
    this.triangleOverlays.push({ mesh, lines });
    this.geometries.add(overlayGeometry);
    this.dynamicOverlays.push({
      mesh,
      lines,
      sourceIndices,
      positions,
      attribute,
    });
  }

  /**
   * Scale the opacity of every material by the node opacity while preserving
   * each material's authored opacity and transparency when the node is opaque.
   */
  setOpacity(opacity: number): void {
    const factor = Number.isFinite(opacity) ? Math.min(1, Math.max(0, opacity)) : 1;
    if (factor === this.opacity) return;
    this.opacity = factor;
    for (const [material, base] of this.baseMaterialState) {
      material.opacity = base.opacity * factor;
      material.transparent = base.transparent || factor < 1;
      material.needsUpdate = true;
    }
  }

  /** Drive optional per-frame hooks (no requestAnimationFrame inside code). */
  update(delta: number, elapsed: number): void {
    if (this.disposed) return;
    let modelAnimationAdvanced = false;
    if (this.animationMixer && this.animationPlaying) {
      const action = this.activeAnimationAction();
      if (action && action.paused !== true && action.enabled !== false) {
        try {
          this.animationMixer.update(delta);
          modelAnimationAdvanced = true;
        } catch {
          // A malformed animation must not stop the CAD render loop.
        }
      }
    }
    for (const mixer of this.mixers) {
      try {
        mixer.update?.(delta);
      } catch {
        // A generator's animation update must not stop the CAD render loop.
      }
    }
    for (const entry of this.updates) {
      try {
        entry.fn(delta, elapsed);
      } catch {
        // Keep rendering the rest of the scene if a hook throws.
      }
    }
    if (modelAnimationAdvanced) {
      this.refreshDeformableBounds();
      this.updateDynamicOverlays();
    }
  }

  /** Apply the Viewer's global section planes to every reference material. */
  setClippingPlanes(planes: THREE.Plane[] | null): void {
    this.clippingPlanes = planes;
    for (const material of this.materials) {
      const target = material as THREE.Material & {
        clippingPlanes?: THREE.Plane[] | null;
      };
      target.clippingPlanes = planes;
      target.needsUpdate = true;
    }
    if (this.triangleMaterial) {
      this.triangleMaterial.clippingPlanes = planes;
      this.triangleMaterial.needsUpdate = true;
    }
  }

  /** World-space bounds of the transformed reference group, or null when empty. */
  computeBounds(): { min: THREE.Vector3; max: THREE.Vector3 } | null {
    if (this.disposed) return null;
    this.group.updateMatrixWorld(true);
    // Deformable mesh bounds are refreshed from getVertexPosition() while
    // animating; Box3.expandByObject uses those object-level bounds.
    const box = new THREE.Box3().setFromObject(this.group);
    if (box.isEmpty()) return null;
    return { min: box.min.clone(), max: box.max.clone() };
  }

  /** Remove the group and release geometries, materials, textures and mixers. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stopModelAnimation();
    this.dynamicOverlays.length = 0;
    this.deformableMeshes.length = 0;
    for (const mixer of this.mixers) {
      try {
        mixer.stopAllAction?.();
        mixer.uncacheRoot?.(this.group);
      } catch {
        // Best-effort cleanup.
      }
    }
    // Loaded model formats may attach textures asynchronously after the scene
    // was created; collect everything currently reachable before clearing.
    this.group.traverse((object) => {
      const renderable = object as THREE.Mesh;
      if (renderable.geometry) this.geometries.add(renderable.geometry);
      const material = renderable.material;
      if (Array.isArray(material)) {
        for (const entry of material) {
          if (!entry) continue;
          this.materials.add(entry);
          collectMaterialTextures(entry, this.textures);
        }
      } else if (material) {
        this.materials.add(material);
        collectMaterialTextures(material, this.textures);
      }
    });
    this.group.removeFromParent();
    this.group.clear();
    for (const geometry of this.geometries) {
      try {
        geometry.dispose();
      } catch {
        // Already disposed or shared.
      }
    }
    for (const material of this.materials) {
      try {
        material.dispose();
      } catch {
        // Already disposed or shared.
      }
    }
    for (const texture of this.textures) {
      try {
        texture.dispose();
      } catch {
        // Already disposed or shared.
      }
    }
    this.geometries.clear();
    this.materials.clear();
    this.textures.clear();
    this.baseMaterialState.clear();
    this.updates.length = 0;
    this.mixers.length = 0;
  }
}

/**
 * Wrap an already-built Three.js object (for example a model loaded by one of
 * the three.js format loaders) in a display-only reference scene. Cameras are
 * dropped, the root is rotated/scaled for the CAD view and all geometries,
 * materials and textures are collected for disposal.
 */
export function createThreeReferenceSceneFromObject(
  object: THREE.Object3D,
  options: ThreeReferenceSceneOptions = {},
  extraWarnings: readonly string[] = [],
): ThreeReferenceScene {
  if (!object || typeof object !== 'object' || !(object as THREE.Object3D).isObject3D) {
    throw new Error('The loaded model did not produce a Three.js object.');
  }
  const scale = options.scale ?? 1;
  if (!Number.isFinite(scale) || scale <= 0) {
    throw new Error('scale must be a positive finite number.');
  }
  const upAxis = options.upAxis === 'z' ? 'z' : 'y';

  const group = new THREE.Group();
  group.name = 'mcl-three-reference-model';
  group.userData.mclReferenceScene = true;
  if (upAxis === 'y') group.rotation.x = Math.PI / 2;
  group.scale.setScalar(scale);

  // Models may contain camera nodes; they are ignored like scene cameras.
  let ignoredCameraCount = 0;
  if ((object as THREE.Camera).isCamera) {
    ignoredCameraCount += 1;
  } else {
    const pruneCameras = (parent: THREE.Object3D): void => {
      for (const child of [...parent.children]) {
        if ((child as THREE.Camera).isCamera) {
          parent.remove(child);
          ignoredCameraCount += 1;
        } else {
          pruneCameras(child);
        }
      }
    };
    pruneCameras(object);
    object.removeFromParent();
    group.add(object);
  }

  const warnings = [...extraWarnings];
  if (ignoredCameraCount > 0) {
    warnings.push(
      `${ignoredCameraCount} camera object(s) were skipped; the CAD viewport camera is used.`,
    );
  }

  let objectCount = 0;
  let meshCount = 0;
  let lightCount = 0;
  const materials = new Set<THREE.Material>();
  const geometries = new Set<THREE.BufferGeometry>();
  const textures = new Set<THREE.Texture>();
  const collectMaterial = (value: THREE.Material | THREE.Material[] | undefined): void => {
    if (!value) return;
    if (Array.isArray(value)) {
      for (const material of value) collectMaterial(material);
      return;
    }
    if (materials.has(value)) return;
    materials.add(value);
    collectMaterialTextures(value, textures);
  };

  group.traverse((child) => {
    if (child === group) return;
    objectCount += 1;
    child.layers.set(0);
    const renderable = child as THREE.Mesh;
    if ((child as THREE.Mesh).isMesh) meshCount += 1;
    if ((child as THREE.Light).isLight) lightCount += 1;
    if (renderable.geometry) geometries.add(renderable.geometry);
    if (renderable.material) collectMaterial(renderable.material);
  });

  group.updateMatrixWorld(true);
  const reference = new ThreeReferenceScene(
    group,
    {
      objectCount,
      meshCount,
      lightCount,
      ignoredCameraCount,
      ignoredBackground: false,
      ignoredFog: false,
      ignoredEnvironment: false,
      warnings,
    },
    { materials, geometries, textures },
  );
  if (options.animationClips && options.animationClips.length > 0) {
    reference.configureAnimations(options.animationClips, options.animation);
  }
  return reference;
}

/**
 * Execute a caller-supplied `createScene()` function and migrate its scene.
 *
 * The script receives the application's `THREE` namespace and must define
 * `function createScene()` returning a `THREE.Scene`. The source scene's
 * background, fog, environment and cameras stay behind; its children move
 * into a reference group rotated/scaled for the CAD view.
 */
export function createThreeReferenceScene(
  script: string,
  options: ThreeReferenceSceneOptions = {},
): ThreeReferenceScene {
  if (typeof script !== 'string' || !script.trim()) {
    throw new Error('The scene script is empty.');
  }
  const scale = options.scale ?? 1;
  if (!Number.isFinite(scale) || scale <= 0) {
    throw new Error('scale must be a positive finite number.');
  }
  const upAxis = options.upAxis === 'z' ? 'z' : 'y';

  const denied = (name: string) => (): never => {
    throw new Error(
      `createScene() must not use ${name}; it may only build and return a THREE.Scene.`,
    );
  };
  const deniedGlobal = new Proxy(
    {},
    {
      get(_target, property) {
        throw new Error(
          `createScene() must not access window/document (${String(property)}). Build only a THREE.Scene.`,
        );
      },
    },
  ) as unknown as typeof window;

  // Track mixers the generator constructs so they can be re-rooted after the
  // source Scene's children move into the reference Group.
  const trackedMixers: MixerLike[] = [];
  class TrackedAnimationMixer extends THREE.AnimationMixer {
    constructor(root: THREE.Object3D) {
      super(root);
      trackedMixers.push(this as unknown as MixerLike);
    }
  }
  const threeForScript = new Proxy(THREE, {
    get(target, property) {
      if (property === 'AnimationMixer') return TrackedAnimationMixer;
      return Reflect.get(target, property, target);
    },
  });

  let factory: (...args: unknown[]) => unknown;
  try {
    factory = new Function(
      'THREE',
      'window',
      'document',
      'self',
      'globalThis',
      'requestAnimationFrame',
      'cancelAnimationFrame',
      'setTimeout',
      'setInterval',
      'fetch',
      'XMLHttpRequest',
      `"use strict";
${script}
if (typeof createScene !== "function") {
  throw new Error("The script must define function createScene() returning a THREE.Scene.");
}
return createScene();`,
    ) as (...args: unknown[]) => unknown;
  } catch (error) {
    throw new Error(`The scene script could not be parsed: ${formatError(error)}`);
  }

  let rawScene: unknown;
  try {
    rawScene = factory(
      threeForScript,
      deniedGlobal,
      deniedGlobal,
      deniedGlobal,
      deniedGlobal,
      denied('requestAnimationFrame'),
      denied('cancelAnimationFrame'),
      denied('setTimeout'),
      denied('setInterval'),
      denied('fetch'),
      denied('XMLHttpRequest'),
    );
  } catch (error) {
    throw new Error(`createScene() failed: ${formatError(error)}`);
  }
  if (
    rawScene &&
    typeof rawScene === 'object' &&
    typeof (rawScene as { then?: unknown }).then === 'function'
  ) {
    throw new Error(
      'createScene() must return a THREE.Scene synchronously, not a Promise.',
    );
  }
  if (!rawScene || (rawScene as { isScene?: boolean }).isScene !== true) {
    throw new Error('createScene() must return a THREE.Scene object.');
  }
  const sourceScene = rawScene as THREE.Scene;

  const ignoredBackground = Boolean(sourceScene.background);
  const ignoredFog = Boolean(sourceScene.fog);
  const ignoredEnvironment = Boolean(sourceScene.environment);
  const warnings: string[] = [];
  if (ignoredBackground) {
    warnings.push('scene.background is ignored; the CAD viewport keeps its own background.');
  }
  if (ignoredFog) {
    warnings.push('scene.fog is ignored; the CAD viewport has no fog.');
  }
  if (ignoredEnvironment) {
    warnings.push(
      'scene.environment is ignored; migrated materials use the CAD viewer environment.',
    );
  }

  const group = new THREE.Group();
  group.name = 'mcp-three-reference-scene';
  group.userData.mclReferenceScene = true;
  // Y-up three.js scenes roll onto the CAD Z-up world (source Y → CAD Z).
  if (upAxis === 'y') group.rotation.x = Math.PI / 2;
  group.scale.setScalar(scale);

  let objectCount = 0;
  let meshCount = 0;
  let lightCount = 0;
  let ignoredCameraCount = 0;
  const updateCallbacks: UpdateCallback[] = [];
  const mixers: MixerLike[] = [];

  // Capture optional animation hooks before the source Scene goes away.
  const userData = sourceScene.userData as Record<string, unknown>;
  for (const key of ['update', 'onFrame', 'animate', 'tick']) {
    const value = userData[key];
    if (typeof value === 'function') {
      updateCallbacks.push({
        fn: value as (delta: number, elapsed: number) => void,
      });
    }
  }
  const mixerCandidate = userData.animationMixer ?? userData.mixer;
  if (
    mixerCandidate &&
    typeof mixerCandidate === 'object' &&
    typeof (mixerCandidate as MixerLike).update === 'function' &&
    !trackedMixers.includes(mixerCandidate as MixerLike)
  ) {
    mixers.push(mixerCandidate as MixerLike);
  }
  for (const mixer of trackedMixers) {
    if (!mixers.includes(mixer)) mixers.push(mixer);
  }

  for (const child of [...sourceScene.children]) {
    sourceScene.remove(child);
    if ((child as THREE.Camera).isCamera) {
      ignoredCameraCount += 1;
      continue;
    }
    group.add(child);
  }
  // Background, fog, environment and cameras are intentionally not migrated.
  sourceScene.background = null;
  sourceScene.environment = null;
  sourceScene.fog = null;
  sourceScene.clear();
  if (ignoredCameraCount > 0) {
    warnings.push(
      `${ignoredCameraCount} camera object(s) were skipped; the CAD viewport camera is used.`,
    );
  }

  const materials = new Set<THREE.Material>();
  const geometries = new Set<THREE.BufferGeometry>();
  const textures = new Set<THREE.Texture>();
  const collectMaterial = (value: THREE.Material | THREE.Material[] | undefined): void => {
    if (!value) return;
    if (Array.isArray(value)) {
      for (const material of value) collectMaterial(material);
      return;
    }
    if (materials.has(value)) return;
    materials.add(value);
    collectMaterialTextures(value, textures);
  };

  group.traverse((object) => {
    if (object === group) return;
    objectCount += 1;
    // Guarantee visibility on the default layer used by the CAD camera.
    object.layers.set(0);
    const renderable = object as THREE.Mesh;
    if ((renderable as THREE.Mesh).isMesh) meshCount += 1;
    if ((object as THREE.Light).isLight) lightCount += 1;
    if (renderable.geometry) {
      geometries.add(renderable.geometry);
    }
    if (renderable.material) {
      collectMaterial(renderable.material);
    }
  });

  group.updateMatrixWorld(true);
  for (const mixer of mixers) rebindMixerRoot(mixer, sourceScene, group);
  return new ThreeReferenceScene(
    group,
    {
      objectCount,
      meshCount,
      lightCount,
      ignoredCameraCount,
      ignoredBackground,
      ignoredFog,
      ignoredEnvironment,
      warnings,
    },
    { materials, geometries, textures },
    updateCallbacks,
    mixers,
  );
}