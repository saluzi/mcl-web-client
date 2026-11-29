/**
 * Convert an OCCT/libcascade failure into a readable message.
 *
 * libcascade uses native WebAssembly exceptions; `WebAssembly.Exception` is
 * not an Error, so the old `error.message` fallback would print
 * "[object WebAssembly.Exception]".
 */
export function formatOcctError(oc: any, error: unknown): string {
  if (
    typeof WebAssembly !== 'undefined' &&
    typeof WebAssembly.Exception !== 'undefined' &&
    error instanceof WebAssembly.Exception
  ) {
    try {
      const [type, message] = oc?.getExceptionMessage?.(error) ?? [
        'OCCT exception',
        String(error),
      ];
      try {
        oc?.decrementExceptionRefcount?.(error);
      } catch {
        // Releasing the reference is best-effort.
      }
      return `${type}: ${message}`;
    } catch {
      return 'OCCT exception';
    }
  }
  return error instanceof Error ? error.message : String(error);
}