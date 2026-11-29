import * as THREE from 'three';
import { t } from '../ui/i18n';
import type { ResolvedTheme } from './palette';

interface AxisDefinition {
  label: string;
  color: string;
  direction: THREE.Vector3;
}

interface ProjectedAxis extends AxisDefinition {
  x: number;
  y: number;
  depth: number;
}

/**
 * The classic coloured X/Y/Z triad that is shown when the view cube is turned
 * off. It is drawn with 2D canvas projection from the main camera quaternion so
 * it follows every orbit without a second WebGL renderer.
 */
export class AxisGizmo {
  private readonly context: CanvasRenderingContext2D;
  private theme: ResolvedTheme = 'light';
  private dpr = 1;

  constructor(private readonly canvas: HTMLCanvasElement) {
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Unable to create the axis gizmo canvas');
    this.context = context;
    this.refreshLanguage();
  }

  setTheme(theme: ResolvedTheme): void {
    this.theme = theme;
  }

  refreshLanguage(): void {
    this.canvas.title = t('axis.title');
    this.canvas.setAttribute('aria-label', t('axis.aria'));
  }

  resize(): void {
    const width = this.canvas.clientWidth || 118;
    const height = this.canvas.clientHeight || 118;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const pixelWidth = Math.max(1, Math.round(width * dpr));
    const pixelHeight = Math.max(1, Math.round(height * dpr));
    if (this.canvas.width !== pixelWidth || this.canvas.height !== pixelHeight) {
      this.canvas.width = pixelWidth;
      this.canvas.height = pixelHeight;
    }
    this.dpr = dpr;
  }

  render(camera: THREE.Camera): void {
    this.resize();
    const width = this.canvas.width / this.dpr;
    const height = this.canvas.height / this.dpr;
    if (width === 0 || height === 0) return;

    const context = this.context;
    context.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    context.clearRect(0, 0, width, height);

    const centerX = width / 2;
    const centerY = height / 2;
    const radius = Math.min(width, height) * 0.3;
    const inverse = camera.quaternion.clone().invert();
    const colors =
      this.theme === 'dark'
        ? { x: '#ff7b7b', y: '#58d18e', z: '#7d9bff', dot: '#c9d7ea' }
        : { x: '#d24b4b', y: '#2f9e63', z: '#3f63e8', dot: '#41526a' };

    const axes: AxisDefinition[] = [
      { label: 'X', color: colors.x, direction: new THREE.Vector3(1, 0, 0) },
      { label: 'Y', color: colors.y, direction: new THREE.Vector3(0, 1, 0) },
      { label: 'Z', color: colors.z, direction: new THREE.Vector3(0, 0, 1) },
    ];

    const projected: ProjectedAxis[] = axes
      .map((axis) => {
        const vector = axis.direction.clone().applyQuaternion(inverse);
        return {
          ...axis,
          x: centerX + vector.x * radius,
          y: centerY - vector.y * radius,
          // Camera looks down -Z: positive values point towards the viewer.
          depth: vector.z,
        };
      })
      // Paint the axes that point away from the camera first.
      .sort((a, b) => a.depth - b.depth);

    context.lineCap = 'round';
    context.lineJoin = 'round';
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.font = '600 11px "Segoe UI", "Microsoft YaHei", sans-serif';

    for (const axis of projected) {
      const toward = axis.depth >= 0;
      context.globalAlpha = toward ? 1 : 0.42;
      context.strokeStyle = axis.color;
      context.fillStyle = axis.color;
      context.lineWidth = toward ? 2.2 : 1.6;

      context.beginPath();
      context.moveTo(centerX, centerY);
      context.lineTo(axis.x, axis.y);
      context.stroke();

      const angle = Math.atan2(axis.y - centerY, axis.x - centerX);
      const size = toward ? 5.8 : 4.6;
      context.beginPath();
      context.moveTo(axis.x, axis.y);
      context.lineTo(
        axis.x - Math.cos(angle - 0.42) * size,
        axis.y - Math.sin(angle - 0.42) * size,
      );
      context.lineTo(
        axis.x - Math.cos(angle + 0.42) * size,
        axis.y - Math.sin(angle + 0.42) * size,
      );
      context.closePath();
      context.fill();

      context.globalAlpha = toward ? 1 : 0.55;
      context.fillText(
        axis.label,
        centerX + (axis.x - centerX) * 1.24,
        centerY + (axis.y - centerY) * 1.24,
      );
    }

    context.globalAlpha = 1;
    context.fillStyle = colors.dot;
    context.beginPath();
    context.arc(centerX, centerY, 2.6, 0, Math.PI * 2);
    context.fill();
  }

  dispose(): void {
    // The 2D context has no resources to release.
  }
}