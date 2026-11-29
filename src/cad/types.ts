export type Vec3 = [number, number, number];
export type Vec2 = [number, number];

export type BodyKind = 'solid';

export type SurfaceKind =
  | 'plane'
  | 'cylinder'
  | 'cone'
  | 'sphere'
  | 'torus'
  | 'bezier'
  | 'bspline'
  | 'revolution'
  | 'extrusion'
  | 'offset'
  | 'other';

export type CurveKind =
  | 'line'
  | 'circle'
  | 'ellipse'
  | 'hyperbola'
  | 'parabola'
  | 'bezier'
  | 'bspline'
  | 'offset'
  | 'other';

export interface FaceInfo {
  id: number;
  surface: SurfaceKind;
  area: number;
  normal: Vec3 | null;
  radius: number | null;
  center: Vec3;
}

export interface MeshFace {
  info: FaceInfo;
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
}

export interface EdgeInfo {
  id: number;
  curve: CurveKind;
  length: number;
  radius: number | null;
  start: Vec3;
  end: Vec3;
}

export interface MeshEdge {
  info: EdgeInfo;
  points: Float32Array;
}

export interface VertexInfo {
  id: number;
  point: Vec3;
}

export interface WireInfo {
  id: number;
  edgeCount: number;
  length: number;
  closed: boolean;
}

export interface MeshWire {
  info: WireInfo;
  /** Indices into BodyMesh.edges; a wire is a connected chain of edges. */
  edgeIndices: number[];
}

export interface ShellInfo {
  id: number;
  faceCount: number;
  area: number;
  closed: boolean;
}

export interface MeshShell {
  info: ShellInfo;
  /** Indices into BodyMesh.faces; a shell is a connected set of faces. */
  faceIndices: number[];
}

export interface BodyInfo {
  id: string;
  kind: BodyKind;
  /** Primitive name returned by the node script. */
  name: string;
  index: number;
  volume: number;
  area: number;
  bbox: Vec3;
  center: Vec3;
  min: Vec3;
  max: Vec3;
  faceCount: number;
  edgeCount: number;
  vertexCount: number;
  wireCount: number;
  shellCount: number;
}

export interface BodyMesh {
  info: BodyInfo;
  faces: MeshFace[];
  edges: MeshEdge[];
  vertices: VertexInfo[];
  wires: MeshWire[];
  shells: MeshShell[];
}

export interface SceneStats {
  bodies: number;
  faces: number;
  edges: number;
  vertices: number;
}

export type OccShapeKind = 'vertex' | 'edge' | 'wire' | 'face' | 'shell' | 'solid';

/**
 * A live Embind handle to an OCCT topology object. `shape` is the actual
 * TopoDS_Vertex / TopoDS_Edge / TopoDS_Wire / TopoDS_Face / TopoDS_Shell /
 * TopoDS_Solid instance and can be passed straight back into OpenCascade.js APIs.
 */
export interface OccHandle {
  kind: OccShapeKind;
  bodyId: string;
  /** 0-based array index inside the body; 0 for the solid itself. */
  index: number;
  /** 1-based id shown in the UI (body ordinal for a solid). */
  id: number;
  shape: any;
  className: string;
  shapeType: number;
  orientation: number;
  tolerance: number | null;
}