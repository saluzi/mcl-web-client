/**
 * Browser-local memory configuration for the geometry kernel.
 *
 * libcascade's prebuilt WASM starts at a fixed heap size and grows on demand;
 * this value is a pre-allocation target applied after instantiation. Changing
 * it therefore takes effect on the next page load.
 */
export const DEFAULT_KERNEL_MEMORY_MB = 128;
export const MIN_KERNEL_MEMORY_MB = 128;
export const MAX_KERNEL_MEMORY_MB = 2048;

const KERNEL_MEMORY_STORAGE_KEY = 'mcl_web_kernel_memory_mb';

export function normalizeKernelMemoryMb(value: string | number): number {
  const mb = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isFinite(mb) || mb <= 0) {
    throw new Error(`Invalid kernel memory: ${value}`);
  }
  const wholeMb = Math.round(mb);
  if (wholeMb < MIN_KERNEL_MEMORY_MB || wholeMb > MAX_KERNEL_MEMORY_MB) {
    throw new Error(
      `Kernel memory must be between ${MIN_KERNEL_MEMORY_MB} and ${MAX_KERNEL_MEMORY_MB} MB`,
    );
  }
  return wholeMb;
}

/** Initial geometry-kernel heap size in megabytes. */
export function getKernelMemoryMb(): number {
  try {
    const stored = localStorage.getItem(KERNEL_MEMORY_STORAGE_KEY);
    if (stored) return normalizeKernelMemoryMb(stored);
  } catch {
    // Ignore unreadable or malformed storage.
  }
  return DEFAULT_KERNEL_MEMORY_MB;
}

/**
 * Persist a new initial heap size. Passing `null` or an empty string removes
 * the override and restores the default. Returns the effective value.
 */
export function setKernelMemoryMb(value: string | number | null): number {
  if (value === null || String(value).trim() === '') {
    try {
      localStorage.removeItem(KERNEL_MEMORY_STORAGE_KEY);
    } catch {
      // Storage may be unavailable in private contexts.
    }
    return DEFAULT_KERNEL_MEMORY_MB;
  }
  const normalized = normalizeKernelMemoryMb(value);
  try {
    localStorage.setItem(KERNEL_MEMORY_STORAGE_KEY, String(normalized));
  } catch {
    // Storage may be unavailable in private contexts.
  }
  return normalized;
}

export function kernelMemoryBytes(mb: number): number {
  return Math.max(1, Math.round(mb)) * 1024 * 1024;
}