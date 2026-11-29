import type * as THREE from 'three';
import type {
  BodyMesh,
  EdgeInfo,
  FaceInfo,
  ShellInfo,
  VertexInfo,
  WireInfo,
} from '../cad/types';

export type PickMode = 'vertex' | 'edge' | 'wire' | 'face' | 'shell' | 'body' | 'mixed';

/** A mixed-mode pick always resolves to one concrete topology kind. */
export type PickKind = Exclude<PickMode, 'mixed'>;

export type PickResult =
  | { mode: 'vertex'; bodyId: string; vertexIndex: number; info: VertexInfo }
  | { mode: 'edge'; bodyId: string; edgeIndex: number; info: EdgeInfo }
  | { mode: 'wire'; bodyId: string; wireIndex: number; info: WireInfo }
  | { mode: 'face'; bodyId: string; faceIndex: number; info: FaceInfo }
  | { mode: 'shell'; bodyId: string; shellIndex: number; info: ShellInfo }
  | { mode: 'body'; bodyId: string };

export interface BodyView {
  id: string;
  data: BodyMesh;
  group: THREE.Group;
  mesh: THREE.Mesh;
}

export type PickVisual = PickResult | null;

export const pickKey = (pick: PickVisual): string => {
  if (!pick) return 'none';
  if (pick.mode === 'body') return `body:${pick.bodyId}`;
  if (pick.mode === 'face') return `face:${pick.bodyId}:${pick.faceIndex}`;
  if (pick.mode === 'shell') return `shell:${pick.bodyId}:${pick.shellIndex}`;
  if (pick.mode === 'edge') return `edge:${pick.bodyId}:${pick.edgeIndex}`;
  if (pick.mode === 'wire') return `wire:${pick.bodyId}:${pick.wireIndex}`;
  return `vertex:${pick.bodyId}:${pick.vertexIndex}`;
};