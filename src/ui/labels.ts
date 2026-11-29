import type { CurveKind, SurfaceKind } from '../cad/types';
import type { PickMode } from '../viewer/pick-types';
import { getLanguage, type Language } from './i18n';

const SURFACE_LABELS: Record<Language, Record<SurfaceKind, string>> = {
  zh: {
    plane: '平面',
    cylinder: '圆柱面',
    cone: '圆锥面',
    sphere: '球面',
    torus: '圆环面',
    bezier: '贝塞尔曲面',
    bspline: 'B 样条曲面',
    revolution: '旋转面',
    extrusion: '拉伸面',
    offset: '偏移曲面',
    other: '其他曲面',
  },
  en: {
    plane: 'Plane',
    cylinder: 'Cylindrical surface',
    cone: 'Conical surface',
    sphere: 'Spherical surface',
    torus: 'Toroidal surface',
    bezier: 'Bézier surface',
    bspline: 'B-spline surface',
    revolution: 'Surface of revolution',
    extrusion: 'Extruded surface',
    offset: 'Offset surface',
    other: 'Other surface',
  },
};

const CURVE_LABELS: Record<Language, Record<CurveKind, string>> = {
  zh: {
    line: '直线',
    circle: '圆',
    ellipse: '椭圆',
    hyperbola: '双曲线',
    parabola: '抛物线',
    bezier: '贝塞尔曲线',
    bspline: 'B 样条曲线',
    offset: '偏移曲线',
    other: '其他曲线',
  },
  en: {
    line: 'Line',
    circle: 'Circle',
    ellipse: 'Ellipse',
    hyperbola: 'Hyperbola',
    parabola: 'Parabola',
    bezier: 'Bézier curve',
    bspline: 'B-spline curve',
    offset: 'Offset curve',
    other: 'Other curve',
  },
};

export interface ModeMeta {
  label: string;
  english: string;
  hint: string;
}

const MODE_META: Record<Language, Record<PickMode, ModeMeta>> = {
  zh: {
    mixed: { label: '混合', english: 'MIXED', hint: '顶点 / 边 / 面混合拾取' },
    vertex: { label: '顶点', english: 'VERTEX', hint: '顶点拾取' },
    edge: { label: '边', english: 'EDGE', hint: '边拾取' },
    wire: { label: '线环', english: 'WIRE', hint: '线环拾取' },
    face: { label: '面', english: 'FACE', hint: '面拾取' },
    shell: { label: '壳体', english: 'SHELL', hint: '壳体拾取' },
    body: { label: '实体', english: 'BODY', hint: '实体拾取' },
  },
  en: {
    mixed: {
      label: 'Mixed',
      english: 'MIXED',
      hint: 'Vertex / edge / face picking',
    },
    vertex: { label: 'Vertex', english: 'VERTEX', hint: 'Vertex picking' },
    edge: { label: 'Edge', english: 'EDGE', hint: 'Edge picking' },
    wire: { label: 'Wire', english: 'WIRE', hint: 'Wire picking' },
    face: { label: 'Face', english: 'FACE', hint: 'Face picking' },
    shell: { label: 'Shell', english: 'SHELL', hint: 'Shell picking' },
    body: { label: 'Body', english: 'BODY', hint: 'Body picking' },
  },
};

export const surfaceLabel = (kind: SurfaceKind): string =>
  SURFACE_LABELS[getLanguage()][kind];

export const curveLabel = (kind: CurveKind): string =>
  CURVE_LABELS[getLanguage()][kind];

export const modeMeta = (mode: PickMode): ModeMeta => MODE_META[getLanguage()][mode];