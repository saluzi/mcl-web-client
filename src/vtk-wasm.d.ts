/**
 * Minimal typings for the runtime-only `@kitware/vtk-wasm` package.
 *
 * The published bundle ships generated JavaScript without `.d.ts` files, and
 * its objects are exposed through a dynamic proxy (methods resolve to
 * Promises), so the namespace is intentionally typed as a loose record.
 */
declare module '@kitware/vtk-wasm/vtk' {
  export type VtkLooseObject = { id: number; [key: string]: unknown };
  export type VtkLooseNamespace = Record<string, (...args: unknown[]) => unknown>;

  export class VtkWASMLoader {
    load(
      archiveOrModule: string,
      config?: Record<string, unknown>,
      moduleName?: string,
    ): Promise<unknown>;
    createNamespace(): Promise<VtkLooseNamespace>;
  }

  export function createNamespace(
    url?: string,
    config?: Record<string, unknown>,
    moduleName?: string,
  ): Promise<VtkLooseNamespace>;
}