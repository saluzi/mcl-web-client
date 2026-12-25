/**
 * PM execution-result extraction registry.
 *
 * A result identifies its payload through `(domain_id, domain_type)`. Each
 * binding converts matching results into new geometry-tree node scripts (for
 * example a VTK result into a `vtk-model` reference node). The registry is
 * independent from the viewers so additional extractors can be registered at
 * runtime.
 */
export interface ExtractableResult {
  id: string;
  name: string;
  value: Record<string, unknown>;
  domainId: string;
  domainType: string;
}

export interface ExtractedReferenceNode {
  /** Geometry-tree node type to create (currently `vtk-model`). */
  type: string;
  name: string;
  script: string;
}

export interface ResultExtractorBinding {
  /** Stable identifier used for unregistering/replacing the extractor. */
  readonly extractorId: string;
  extract(
    item: ExtractableResult,
  ):
    | ExtractedReferenceNode[]
    | ExtractedReferenceNode
    | Promise<ExtractedReferenceNode[] | ExtractedReferenceNode>;
}

export class ResultExtractorRegistry {
  private readonly bindings = new Map<string, ResultExtractorBinding>();

  private static key(domainId: string, domainType: string): string {
    return `${domainId}\u0000${domainType}`;
  }

  register(
    extractor: ResultExtractorBinding,
    domainId: string,
    domainTypes: readonly string[],
  ): void {
    const id = domainId.trim();
    if (!id) return;
    for (const type of domainTypes) {
      const value = type.trim();
      if (value) this.bindings.set(ResultExtractorRegistry.key(id, value), extractor);
    }
  }

  resolve(domainId: string, domainType: string): ResultExtractorBinding | undefined {
    return this.bindings.get(ResultExtractorRegistry.key(domainId.trim(), domainType.trim()));
  }

  unregister(extractorId: string): void {
    for (const [key, extractor] of [...this.bindings]) {
      if (extractor.extractorId === extractorId) this.bindings.delete(key);
    }
  }

  get size(): number {
    return this.bindings.size;
  }

  /** Results from the selection that have a registered extractor. */
  extractable(items: readonly ExtractableResult[]): ExtractableResult[] {
    return items.filter((item) =>
      Boolean(this.resolve(item.domainId, item.domainType)),
    );
  }
}