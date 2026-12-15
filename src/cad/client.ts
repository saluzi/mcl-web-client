import {
  CadKernel,
  type BodyCheckpoint,
  type BuiltBody,
  type ExportFormat,
  type KernelMemoryStatus,
  type KernelSnapshot,
} from './kernel';
import type { BrepWriteVersion } from './brep-settings';
import type { ReferenceFormat } from './reference-model';
import type { SketchDocument } from './sketch';
import type { BodyMesh, OccHandle, OccShapeKind } from './types';

/**
 * Thin facade over the OCCT kernel. The kernel lives on the main thread so
 * that live Embind TopoDS handles can be handed to the UI and to app code
 * (TopoDS_* objects are not structured-cloneable and cannot cross a Worker).
 */
export class CadClient {
  readonly kernel = new CadKernel();

  async init(): Promise<void> {
    await this.kernel.init();
  }

  getKernelMemoryMb(): number {
    return this.kernel.getMemoryMb();
  }

  getKernelMemoryTargetMb(): number {
    return this.kernel.getMemoryTargetMb();
  }

  getKernelMemoryStatus(): KernelMemoryStatus {
    return this.kernel.getMemoryStatus();
  }

  describeError(error: unknown): string {
    return this.kernel.getErrorMessage(error);
  }

  /** Register one OCCT shape produced by a node script. */
  createBody(shape: any, name: string): BodyMesh {
    return this.kernel.createBody(shape, name);
  }

  /** Build a PM body cooperatively without publishing it yet. */
  createBodyAsync(
    shape: any,
    name: string,
    checkpoint?: BodyCheckpoint,
  ): Promise<BuiltBody> {
    return this.kernel.createBodyAsync(shape, name, checkpoint);
  }

  /** Publish a completed set of PM bodies atomically. */
  commitBodies(built: Iterable<BuiltBody>): string[] {
    return this.kernel.commitBodies(built);
  }

  /** Decode a BREP document returned by the PM service into an OCCT shape. */
  readBrep(brep: string): any {
    return this.kernel.readBrep(brep);
  }

  /** Decode a locally uploaded BREP/STEP/IGES/STL file into a live shape. */
  readReferenceModel(bytes: Uint8Array, format: ReferenceFormat): any {
    return this.kernel.readReferenceModel(bytes, format);
  }

  remove(bodyId: string): BodyMesh[] {
    this.kernel.remove(bodyId);
    return this.kernel.getScene();
  }

  /** Detached body-table copy for app-level undo/redo. */
  snapshotBodies(): KernelSnapshot {
    return this.kernel.snapshot();
  }

  restoreBodies(snapshot: KernelSnapshot): void {
    this.kernel.restore(snapshot);
  }

  /** Serialize node bodies as STEP / BREP / IGES / STL bytes. */
  exportBodies(bodyIds: string[], format: ExportFormat): Uint8Array {
    return this.kernel.exportBodies(bodyIds, format);
  }

  /** Serialize several detached OCCT shapes as one file (compound if needed). */
  exportShapes(
    shapes: any[],
    format: ExportFormat,
    options: { brepVersion?: BrepWriteVersion } = {},
  ): Uint8Array {
    return this.kernel.exportShapes(shapes, format, options);
  }

  /** Serialize one detached OCCT shape (face, edge, vertex, …) as a file. */
  exportShape(
    shape: any,
    format: ExportFormat,
    options: { brepVersion?: BrepWriteVersion } = {},
  ): Uint8Array {
    return this.kernel.exportShape(shape, format, options);
  }

  /** Convert a sketch document's 2D primitives into world-space OCCT wires. */
  buildSketchShape(document: SketchDocument): any {
    return this.kernel.buildSketchShape(document);
  }

  getScene(): BodyMesh[] {
    return this.kernel.getScene();
  }

  get occ(): any {
    return this.kernel.occ;
  }

  getOccObjects(bodyId: string) {
    return this.kernel.getOccObjects(bodyId);
  }

  getOccHandle(bodyId: string, kind: OccShapeKind, index: number): OccHandle | null {
    return this.kernel.getOccHandle(bodyId, kind, index);
  }
}