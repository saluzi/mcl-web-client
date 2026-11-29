/**
 * Result-viewer binding registry.
 *
 * A PM execution result identifies its payload through the
 * `(domain_id, domain_type)` pair. A viewer can bind one `domain_id` with any
 * number of `domain_type` values; the pair resolves to at most one viewer.
 * Unbound pairs fall back to the generic JSON viewer in `App`.
 */
export interface ViewableResult {
  id: string;
  name: string;
  value: Record<string, unknown>;
  domainId: string;
  domainType: string;
}

export interface ResultViewerBinding {
  /** Stable identifier used to merge items that share the same viewer. */
  readonly viewerId: string;
  open(items: ViewableResult[]): void;
}

export interface ResultViewerGroups {
  /** Bound items, grouped by viewer id. Insertion order follows the selection. */
  bound: Array<{ viewer: ResultViewerBinding; items: ViewableResult[] }>;
  /** Items with a complete domain pair but no viewer binding. */
  unbound: ViewableResult[];
  /** Items missing `domain_id` or `domain_type`; the caller does nothing. */
  skipped: ViewableResult[];
}

const bindingKey = (domainId: string, domainType: string): string =>
  `${domainId}\u0000${domainType}`;

export class ResultViewerRegistry {
  private readonly bindings = new Map<string, ResultViewerBinding>();

  /**
   * Bind one viewer to a set of domain types. Re-registering the same pair
   * replaces the previous binding.
   */
  register(
    viewer: ResultViewerBinding,
    domainId: string,
    domainTypes: readonly string[],
  ): void {
    const id = domainId.trim();
    if (!id) return;
    for (const type of domainTypes) {
      const value = type.trim();
      if (value) this.bindings.set(bindingKey(id, value), viewer);
    }
  }

  resolve(domainId: string, domainType: string): ResultViewerBinding | undefined {
    return this.bindings.get(bindingKey(domainId.trim(), domainType.trim()));
  }

  /**
   * Drop every binding that points at one viewer. Used when a viewer is
   * disabled at runtime: its results then fall back to the JSON viewer.
   */
  unregister(viewerId: string): void {
    for (const [key, viewer] of [...this.bindings]) {
      if (viewer.viewerId === viewerId) this.bindings.delete(key);
    }
  }

  get size(): number {
    return this.bindings.size;
  }

  /**
   * Partition the selected results in selection order. Items whose domain pair
   * is incomplete are reported as skipped instead of silently falling back to
   * the JSON viewer.
   */
  partition(items: readonly ViewableResult[]): ResultViewerGroups {
    const groups = new Map<
      string,
      { viewer: ResultViewerBinding; items: ViewableResult[] }
    >();
    const unbound: ViewableResult[] = [];
    const skipped: ViewableResult[] = [];

    for (const item of items) {
      const domainId =
        typeof item.value.domain_id === 'string' ? item.value.domain_id.trim() : '';
      const domainType =
        typeof item.value.domain_type === 'string'
          ? item.value.domain_type.trim()
          : '';
      const normalized: ViewableResult = {
        ...item,
        domainId,
        domainType,
      };

      if (!domainId || !domainType) {
        skipped.push(normalized);
        continue;
      }

      const viewer = this.bindings.get(bindingKey(domainId, domainType));
      if (!viewer) {
        unbound.push(normalized);
        continue;
      }

      const group = groups.get(viewer.viewerId) ?? { viewer, items: [] };
      group.items.push(normalized);
      groups.set(viewer.viewerId, group);
    }

    return { bound: [...groups.values()], unbound, skipped };
  }
}