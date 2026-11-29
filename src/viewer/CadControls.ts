import * as THREE from 'three';

/**
 * CAD-style camera navigation for a Z-up orthographic view.
 *
 * Rotation is a screen-space trackball around the view target: horizontal
 * motion turns around the camera's current up vector, vertical motion tumbles
 * around its current right vector, and the up vector is rotated together with
 * the camera. That keeps the motion one-to-one with the pointer and allows a
 * full 360° tumble (including passing over the poles and below the model).
 *
 * Three.js OrbitControls cannot do this: it constrains the camera with a
 * spherical polar angle relative to `camera.up`, so it clamps at the poles and
 * changes behaviour whenever a standard view swaps the up vector.
 */
export class CadControls {
  readonly target = new THREE.Vector3();
  enabled = true;
  /** Kept for API compatibility with the previous OrbitControls-based viewer. */
  readonly enableDamping = false;
  rotateSpeed = 1;
  panSpeed = 1;
  zoomSpeed = 1;
  minZoom = 0.03;
  maxZoom = 90;

  private readonly offset = new THREE.Vector3();
  private readonly axis = new THREE.Vector3();
  private readonly right = new THREE.Vector3();
  private readonly up = new THREE.Vector3();
  private readonly yaw = new THREE.Quaternion();
  private readonly pitch = new THREE.Quaternion();
  private readonly cursorNdc = new THREE.Vector2();
  private readonly nearPoint = new THREE.Vector3();
  private readonly viewDirection = new THREE.Vector3();
  private readonly plane = new THREE.Plane();
  private readonly ray = new THREE.Ray();

  constructor(
    private readonly camera: THREE.OrthographicCamera,
    private readonly element: HTMLElement,
  ) {}

  /** Orbit by a pointer delta in CSS pixels. */
  orbit(deltaX: number, deltaY: number): void {
    if (!this.enabled || (deltaX === 0 && deltaY === 0)) return;

    this.camera.updateMatrixWorld();
    this.offset.copy(this.camera.position).sub(this.target);
    if (this.offset.lengthSq() === 0) return;

    // Screen axes of the current view. `camera.up` is the authored up vector,
    // while matrix column 1 is the actual rendered up; both agree after a
    // standard-view tween, but the matrix is authoritative for tumbled views.
    this.up.setFromMatrixColumn(this.camera.matrixWorld, 1).normalize();
    this.right.setFromMatrixColumn(this.camera.matrixWorld, 0).normalize();

    // 0.006 rad/px ≈ a full turn per 1050 px, close to CAD defaults.
    // Apply pitch first, then yaw around the up axis produced by that pitch,
    // so every pixel maps consistently even during large single deltas.
    const angleY = -deltaY * 0.006 * this.rotateSpeed;
    if (angleY !== 0) {
      this.pitch.setFromAxisAngle(this.right, angleY);
      this.offset.applyQuaternion(this.pitch);
      this.camera.up.applyQuaternion(this.pitch);
    }
    const angleX = -deltaX * 0.006 * this.rotateSpeed;
    if (angleX !== 0) {
      this.up.copy(this.camera.up).normalize();
      this.yaw.setFromAxisAngle(this.up, angleX);
      this.offset.applyQuaternion(this.yaw);
      this.camera.up.applyQuaternion(this.yaw);
    }

    // Re-orthonormalize `up` against the new view direction to avoid drift
    // accumulating over many drags.
    this.viewDirection.copy(this.offset).normalize();
    this.camera.up.addScaledVector(
      this.viewDirection,
      -this.camera.up.dot(this.viewDirection),
    );
    if (this.camera.up.lengthSq() < 1e-8) {
      this.camera.up.copy(this.up);
    }
    this.camera.up.normalize();

    this.camera.position.copy(this.target).add(this.offset);
    this.camera.lookAt(this.target);
    this.camera.updateMatrixWorld();
  }

  /** Pan by a pointer delta in CSS pixels, following the cursor. */
  pan(deltaX: number, deltaY: number): void {
    if (!this.enabled || (deltaX === 0 && deltaY === 0)) return;
    const rect = this.element.getBoundingClientRect();
    if (rect.height === 0) return;

    this.camera.updateMatrixWorld();
    const worldPerPixel =
      ((this.camera.top - this.camera.bottom) / this.camera.zoom / rect.height) *
      this.panSpeed;
    this.right
      .setFromMatrixColumn(this.camera.matrixWorld, 0)
      .normalize()
      .multiplyScalar(-deltaX * worldPerPixel);
    this.up
      .setFromMatrixColumn(this.camera.matrixWorld, 1)
      .normalize()
      .multiplyScalar(deltaY * worldPerPixel);
    this.axis.copy(this.right).add(this.up);

    this.camera.position.add(this.axis);
    this.target.add(this.axis);
    this.camera.updateMatrixWorld();
  }

  /** Zoom at the cursor, keeping the point under the pointer fixed. */
  zoomAt(deltaY: number, clientX: number, clientY: number): void {
    if (!this.enabled || deltaY === 0) return;

    const before = this.worldUnderPointer(clientX, clientY, new THREE.Vector3());
    const factor = Math.exp(-deltaY * 0.0015 * this.zoomSpeed);
    const nextZoom = THREE.MathUtils.clamp(
      this.camera.zoom * factor,
      this.minZoom,
      this.maxZoom,
    );
    if (nextZoom === this.camera.zoom) return;

    this.camera.zoom = nextZoom;
    this.camera.updateProjectionMatrix();

    const after = this.worldUnderPointer(clientX, clientY, new THREE.Vector3());
    if (before && after) {
      this.axis.copy(before).sub(after);
      this.camera.position.add(this.axis);
      this.target.add(this.axis);
    }
    this.camera.updateMatrixWorld();
  }

  /** OrbitControls compatibility hook; pointer handling lives in the Viewer. */
  update(): void {
    this.camera.updateMatrixWorld();
  }

  /**
   * World point under the cursor on the plane through the view target. For an
   * orthographic camera the pointer ray runs parallel to the view direction.
   * Public so the viewer can centre a zoom-window gesture on a screen point.
   */
  worldUnderPointer(
    clientX: number,
    clientY: number,
    out: THREE.Vector3,
  ): THREE.Vector3 | null {
    const rect = this.element.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    this.camera.updateMatrixWorld();

    this.cursorNdc.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.nearPoint.set(this.cursorNdc.x, this.cursorNdc.y, -1).unproject(this.camera);
    this.camera.getWorldDirection(this.viewDirection);
    this.plane.setFromNormalAndCoplanarPoint(this.viewDirection, this.target);
    this.ray.set(this.nearPoint, this.viewDirection);
    return this.ray.intersectPlane(this.plane, out) ?? null;
  }
}